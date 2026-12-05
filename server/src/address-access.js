'use strict';

/**
 * 地址可见性的单一出口（#5 R1）
 *
 * 规则：中选只建立「可分享对象」，不产生门牌读取权。
 * 所有读地址的入口（旧 /api/requests/:id/address、需求详情、会话摘要、历史地址卡）
 * 都必须调用本模块，避免同一个字段在不同入口返回不同结果。
 *
 * 判定顺序（接单方）：
 *   终态 closed → 拉黑 blocked → 平台暂停 suspended → 未进行中 → 分享精度（detail / area / 未分享）
 * 发布方始终可读自己的地址（管理权不因拉黑或终态收回）。
 */

const { HttpError } = require('./http');
const { evaluateAddress, isTerminal } = require('./order-state');

/** 关闭态：接口一律 403，且不回传任何门牌 */
const CLOSED_CODES = new Set([
  'ADDRESS_CLOSED',
  'ADDRESS_BLOCKED',
  'ADDRESS_SUSPENDED',
  'ADDRESS_NOT_AVAILABLE',
  'ADDRESS_REVOKED'
]);

const NOTICE = {
  OWNER: '只有你与对方能看到，请勿转发。',
  SHARED_DETAIL: '发布方已分享详细地址，请勿转发。',
  SHARED_AREA: '发布方只分享到小区/地标。',
  ADDRESS_NOT_SHARED: '对方还没有分享门牌。',
  ADDRESS_CLOSED: '订单已结束，详细地址已关闭。',
  ADDRESS_BLOCKED: '你们之间存在拉黑关系，地址不再展示。',
  ADDRESS_SUSPENDED: '地址卡已被平台暂停展示。',
  ADDRESS_NOT_AVAILABLE: '订单确认后才能读取地址。',
  ADDRESS_REVOKED: '发布方已撤回地址，后续不可查看。',
  ADDRESS_FORBIDDEN: '无法查看该地址。'
};

/**
 * 拉黑期间的预设短语：服务端按 key 取文案，客户端不能自带自由文本。
 * 只保留完成本单所必需的信息，不承载地址与联系方式。
 */
const PRESET_PHRASES = Object.freeze([
  { key: 'on_the_way', text: '我在路上了，会按约定时间到达。' },
  { key: 'arrived', text: '我已到达约定地点。' },
  { key: 'late', text: '我可能晚到一会儿，请稍等。' },
  { key: 'done', text: '本次服务已完成，请确认。' },
  { key: 'dispute', text: '有争议，请联系平台处理。' }
]);

const PRESET_BY_KEY = new Map(PRESET_PHRASES.map((p) => [p.key, p.text]));

function presetText(key) {
  return PRESET_BY_KEY.get(String(key || '')) || null;
}

function createAddressAccess({ db, openSealed }) {
  function hasTable(name) {
    return Boolean(db.prepare("SELECT 1 AS x FROM sqlite_master WHERE type='table' AND name = ?").get(name));
  }

  function latestShare(orderId) {
    if (!hasTable('order_address_shares')) return null;
    return db.prepare(
      `SELECT * FROM order_address_shares WHERE order_id = ? AND revoked_at IS NULL
        ORDER BY created_at DESC LIMIT 1`
    ).get(orderId) || null;
  }

  function anyShare(orderId) {
    if (!hasTable('order_address_shares')) return null;
    return db.prepare(
      'SELECT * FROM order_address_shares WHERE order_id = ? ORDER BY created_at DESC LIMIT 1'
    ).get(orderId) || null;
  }

  function shareById(id) {
    if (!id || !hasTable('order_address_shares')) return null;
    return db.prepare('SELECT * FROM order_address_shares WHERE id = ?').get(id) || null;
  }

  function suspendedOf(orderId) {
    if (!hasTable('safety_orders')) return false;
    const row = db.prepare('SELECT address_suspended_at FROM safety_orders WHERE id = ?').get(orderId);
    return Boolean(row && row.address_suspended_at);
  }

  function blockedPair(a, b) {
    if (!hasTable('blocks') || !a || !b) return false;
    return Boolean(db.prepare(
      `SELECT 1 AS x FROM blocks
        WHERE (blocker_id = ? AND blocked_id = ?) OR (blocker_id = ? AND blocked_id = ?)`
    ).get(a, b, b, a));
  }

  function blockedOrder(order) {
    return blockedPair(order.owner_id, order.selected_provider_id);
  }

  function closed(code) {
    return { allowed: false, level: null, code, share: null };
  }

  /**
   * @param {object} order requests 行
   * @param {'owner'|'provider'|null} role
   * @param {object|null|undefined} share 指定分享记录（历史地址卡）；undefined 表示取最新有效分享
   */
  function decide(order, role, share) {
    if (!role) return closed('ADDRESS_FORBIDDEN');
    if (role === 'owner') return { allowed: true, level: 'detail', code: 'OWNER', share: null };

    if (isTerminal(order.status)) return closed('ADDRESS_CLOSED');
    if (blockedOrder(order)) return closed('ADDRESS_BLOCKED');
    if (suspendedOf(order.id)) return closed('ADDRESS_SUSPENDED');

    const row = share === undefined ? latestShare(order.id) : share;
    if (row && row.revoked_at) return closed('ADDRESS_REVOKED');
    if (share === undefined && !row && anyShare(order.id)) return closed('ADDRESS_REVOKED');

    const level = row && !row.revoked_at ? row.level : null;
    const base = evaluateAddress({
      status: order.status,
      role,
      sharedLevel: level,
      suspended: false
    });

    if (base.allowed) return { allowed: true, level: 'detail', code: 'SHARED_DETAIL', share: row };
    if (level === 'area') return { allowed: false, level: 'area', code: 'SHARED_AREA', share: row };
    if (base.code === 'ADDRESS_NOT_AVAILABLE') return closed('ADDRESS_NOT_AVAILABLE');
    return { allowed: false, level: 'area', code: 'ADDRESS_NOT_SHARED', share: row };
  }

  /**
   * 统一视图：canRead 为假时 address 必为空字符串。
   * 精度由服务端裁决，客户端不得自行拼接门牌。
   */
  function view(order, role, opts = {}) {
    const passed = opts.share;
    const share = passed === undefined ? latestShare(order.id) : passed;
    const d = decide(order, role, role === 'provider' ? passed : undefined);

    let address = '';
    if (d.allowed) {
      const sealed = role === 'owner'
        ? order.address_sealed || ''
        : (share && share.address_sealed) || order.address_sealed || '';
      address = openSealed(sealed) || '';
    }

    return {
      orderId: order.id,
      level: d.level || 'area',
      district: order.district || '',
      areaText: order.area_text || '',
      address,
      canRead: Boolean(d.allowed && address),
      closed: CLOSED_CODES.has(d.code),
      code: d.code,
      notice: NOTICE[d.code] || '',
      shared: Boolean(share && !share.revoked_at),
      sharedAt: share ? share.created_at : null,
      revokedAt: share ? share.revoked_at || null : null
    };
  }

  /**
   * 供接口直接使用：可读返回视图；关闭态抛 403（code 与视图一致）；
   * 「未分享 / 只分享到小区」返回 200 + 空 address，让页面做渐进式提示而不是报错。
   */
  function read(order, role, opts = {}) {
    const v = view(order, role, opts);
    if (v.canRead) return v;
    if (CLOSED_CODES.has(v.code)) {
      throw new HttpError(403, v.code, v.notice || NOTICE.ADDRESS_FORBIDDEN);
    }
    if (v.code === 'ADDRESS_FORBIDDEN') {
      throw new HttpError(403, 'ADDRESS_FORBIDDEN', NOTICE.ADDRESS_FORBIDDEN);
    }
    return v;
  }

  return {
    latestShare,
    shareById,
    suspendedOf,
    blockedPair,
    blockedOrder,
    decide,
    view,
    read,
    PRESET_PHRASES,
    presetText
  };
}

module.exports = { createAddressAccess, PRESET_PHRASES, presetText, CLOSED_CODES, NOTICE };
