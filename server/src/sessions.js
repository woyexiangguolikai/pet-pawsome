'use strict';

/**
 * DEV05 · 订单临时会话与私密信息分享（#5）
 *
 * 只做信息撮合：不实现支付、担保、轨迹追踪。
 * 状态与访问口径见 `order-state.js` 与 `docs/订单状态与访问权限规则.md`。
 *
 * 关键口径：
 *  - 会话只属于「发布方 + 被选中的接单方」，未中选者与游客一律拒绝且不暴露是否存在；
 *  - 详细地址默认不发：发布方主动分享后才对接单方可见，且只在进行中有效；
 *  - 终态（完成 / 取消 / 失效）后会话立即只读、地址立即关闭，30 天后归档；
 *  - 健康摘要不复制数据，只读 #2 的 care_grants 判定，内容仍走 #2 的接口；
 *  - 拉黑不阻断既有订单会话（PRD 5.4.4），只在会话头部提示并提供举报入口。
 */

const crypto = require('node:crypto');
const { HttpError, sendJson, readBody } = require('./http');
const { authenticate } = require('./auth');
const { localCheck } = require('./safety');
const { readSealedAddress } = require('./requests');
const { createAddressAccess, PRESET_PHRASES, presetText } = require('./address-access');
const {
  isActive,
  isTerminal,
  labelOf,
  evaluateSession,
  evaluateHealth,
  syncOrderMirror
} = require('./order-state');

const SERVICE_LABELS = { dog_walking: '遛狗', cat_feeding: '上门喂食' };
const MAX_TEXT = 1000;
const MAX_IMAGES = 5;

const SCHEMA = `
CREATE TABLE IF NOT EXISTS order_sessions (
  order_id        TEXT PRIMARY KEY,
  opened_at       TEXT NOT NULL,
  last_message_at TEXT,
  archived_at     TEXT
);

CREATE TABLE IF NOT EXISTS order_messages (
  id         TEXT PRIMARY KEY,
  order_id   TEXT NOT NULL,
  sender_id  TEXT NOT NULL,
  kind       TEXT NOT NULL DEFAULT 'text',
  text       TEXT NOT NULL DEFAULT '',
  images     TEXT NOT NULL DEFAULT '[]',
  meta       TEXT NOT NULL DEFAULT '{}',
  idem_key   TEXT,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_msg_order ON order_messages(order_id, created_at);
CREATE UNIQUE INDEX IF NOT EXISTS idx_msg_idem
  ON order_messages(order_id, idem_key) WHERE idem_key IS NOT NULL;

CREATE TABLE IF NOT EXISTS order_address_shares (
  id             TEXT PRIMARY KEY,
  order_id       TEXT NOT NULL,
  owner_id       TEXT NOT NULL,
  shared_to      TEXT,
  level          TEXT NOT NULL DEFAULT 'detail',
  address_sealed TEXT NOT NULL DEFAULT '',
  created_at     TEXT NOT NULL,
  revoked_at     TEXT
);
CREATE INDEX IF NOT EXISTS idx_share_order ON order_address_shares(order_id, created_at);
`;

function registerSessions(router, { db, config, nowMs, nowIso, notifications, safety }) {
  db.exec(SCHEMA);

  const addressAccess = createAddressAccess({
    db,
    openSealed: (sealed) => readSealedAddress(config, sealed)
  });

  function hasTable(name) {
    return Boolean(db.prepare("SELECT 1 AS x FROM sqlite_master WHERE type='table' AND name = ?").get(name));
  }

  function loadOrder(id) {
    const row = db.prepare(
      `SELECT r.*, p.name AS pet_name FROM requests r LEFT JOIN pets p ON p.id = r.pet_id WHERE r.id = ?`
    ).get(id);
    if (!row) throw new HttpError(404, 'ORDER_NOT_FOUND', '订单不存在');
    return row;
  }

  function roleOf(row, userId) {
    if (row.owner_id === userId) return 'owner';
    if (row.selected_provider_id && row.selected_provider_id === userId) return 'provider';
    return null;
  }

  function assertParticipant(row, userId) {
    const role = roleOf(row, userId);
    // 非参与者：不区分「不存在」与「无权限」，避免枚举订单
    if (!role) throw new HttpError(403, 'FORBIDDEN', '无法访问该会话');
    return role;
  }

  function userBrief(id) {
    if (!id) return null;
    const u = db.prepare('SELECT id, nickname, avatar_url FROM users WHERE id = ?').get(id);
    return u ? { id: u.id, nickname: u.nickname, avatarUrl: u.avatar_url || '' } : { id, nickname: '邻居', avatarUrl: '' };
  }

  function blockedPair(a, b) {
    return addressAccess.blockedPair(a, b);
  }

  function blockedOrder(order) {
    return addressAccess.blockedOrder(order);
  }

  function terminalAtOf(row) {
    return row.terminal_at || (isTerminal(row.status) ? row.updated_at || null : null);
  }

  function sessionRow(orderId) {
    return db.prepare('SELECT * FROM order_sessions WHERE order_id = ?').get(orderId) || null;
  }

  function ensureSession(orderId) {
    const row = sessionRow(orderId);
    if (row) return row;
    db.prepare('INSERT INTO order_sessions (order_id, opened_at) VALUES (?, ?)').run(orderId, nowIso());
    return sessionRow(orderId);
  }

  function latestShare(orderId) {
    return addressAccess.latestShare(orderId);
  }

  function shareView(row) {
    if (!row) return { shared: false, level: null, sharedAt: null, revokedAt: null };
    return {
      id: row.id,
      shared: !row.revoked_at,
      level: row.level,
      sharedAt: row.created_at,
      revokedAt: row.revoked_at || null
    };
  }

  function healthState(order, userId) {
    const role = roleOf(order, userId);
    // 拉黑期间停止向接单方展示健康卡（发布方自身仍可管理授权）
    if (role === 'provider' && blockedOrder(order)) {
      return { allowed: false, code: 'BLOCKED' };
    }
    const grant = hasTable('care_grants')
      ? db.prepare('SELECT * FROM care_grants WHERE order_id = ?').get(order.id)
      : null;
    return evaluateHealth({
      role,
      hasGrant: Boolean(grant),
      revokedAt: grant ? grant.revoked_at : null,
      terminalAt: terminalAtOf(order),
      status: order.status,
      nowMs: nowMs()
    });
  }

  function accessOf(order, role) {
    const session = evaluateSession({
      status: order.status,
      role,
      terminalAt: terminalAtOf(order),
      nowMs: nowMs()
    });
    const share = latestShare(order.id);
    const address = addressAccess.view(order, role, { share });
    return { session, address, share };
  }

  function notify(recipientId, type, orderId, payload, dedupeKey) {
    if (!notifications) return;
    notifications.createNotification({
      recipientId,
      type,
      relatedType: 'order',
      relatedId: orderId,
      payload,
      dedupeKey
    });
  }

  /**
   * 地址消息渲染：不在消息表存明文，读时按当前状态与分享记录决定回显级别。
   * 终态后即使历史消息里有地址卡，也只回显已关闭，避免「取消后继续上门」。
   */
  function renderMessage(m, order, role) {
    let meta = {};
    try { meta = JSON.parse(m.meta || '{}'); } catch { meta = {}; }
    const base = {
      id: m.id,
      orderId: m.order_id,
      senderId: m.sender_id,
      kind: m.kind,
      text: m.text,
      preset: meta.preset || null,
      images: JSON.parse(m.images || '[]'),
      createdAt: m.created_at
    };
    if (m.kind !== 'address') return base;

    // 按「这张卡对应的分享记录」重新裁决：撤回后该卡片立即失效，不依赖写入时的快照
    const share = addressAccess.shareById(meta.shareId);
    const v = addressAccess.view(order, role, { share });

    if (!v.canRead) {
      return {
        ...base,
        kind: 'address',
        address: {
          level: v.level,
          areaText: `${order.district || ''} ${order.area_text || ''}`.trim(),
          text: '',
          closed: true,
          code: v.code,
          notice: v.notice
        }
      };
    }

    return {
      ...base,
      kind: 'address',
      address: {
        level: v.level,
        areaText: `${order.district || ''} ${order.area_text || ''}`.trim(),
        text: v.address,
        closed: false,
        code: v.code,
        notice: v.notice
      }
    };
  }

  function messagesOf(order, role, { limit = 50, before } = {}) {
    const args = [order.id];
    let where = 'order_id = ?';
    if (before) {
      where += ' AND created_at < ?';
      args.push(before);
    }
    const rows = db.prepare(
      `SELECT * FROM order_messages WHERE ${where} ORDER BY created_at DESC, id DESC LIMIT ?`
    ).all(...args, Math.min(Number(limit) || 50, 100));
    return rows.reverse().map((m) => renderMessage(m, order, role));
  }

  function throwAccess(decision) {
    const code = decision.code === 'READ_ONLY' ? 'SESSION_READ_ONLY' : decision.code;
    const map = {
      NOT_PARTICIPANT: 403,
      SESSION_NOT_OPEN: 409,
      SESSION_READ_ONLY: 409,
      SESSION_ARCHIVED: 410
    };
    throw new HttpError(map[code] || 409, code, code === 'SESSION_ARCHIVED'
      ? '会话已归档，仅可查看历史记录'
      : code === 'SESSION_NOT_OPEN'
        ? '订单确认后才会开启会话'
        : code === 'SESSION_READ_ONLY'
          ? '订单已结束，会话只读'
          : '无法访问该会话');
  }

  /* ---------------------------- 会话主体 ---------------------------- */

  router.add('GET', '/api/orders/:id/session', async (ctx) => {
    const { user } = authenticate(db, ctx.req);
    const order = loadOrder(ctx.params.id);
    const role = roleOf(order, user.id);
    if (!role) {
      // 已申请但未中选：给出「确认后开启」而不是通用禁止；其他人仍是 403，避免枚举订单
      const applied = db.prepare('SELECT 1 AS x FROM request_apps WHERE request_id = ? AND applicant_id = ?')
        .get(order.id, user.id);
      if (applied) throw new HttpError(409, 'SESSION_NOT_OPEN', '订单确认后才会开启会话');
      throw new HttpError(403, 'FORBIDDEN', '无法访问该会话');
    }
    // 未匹配关闭的需求没有接单方，不建立会话（与「未匹配关闭不开互评」同口径）
    if (!order.selected_provider_id) {
      throw new HttpError(409, 'SESSION_NOT_OPEN', '订单确认后才会开启会话');
    }
    const access = accessOf(order, role);
    if (!access.session.allowed) throwAccess(access.session);

    const session = ensureSession(order.id);
    syncOrderMirror(db, order, nowIso());

    const peerId = role === 'owner' ? order.selected_provider_id : order.owner_id;
    const health = healthState(order, user.id);
    const blocked = blockedOrder(order);

    sendJson(ctx.res, 200, {
      order: {
        id: order.id,
        status: order.status,
        statusLabel: labelOf(order.status),
        terminal: isTerminal(order.status),
        terminalAt: terminalAtOf(order),
        serviceLabel: SERVICE_LABELS[order.service_type] || order.service_type,
        serviceDate: order.service_date || '',
        startAt: order.start_at || '',
        price: order.price_cents === null || order.price_cents === undefined ? '' : String(order.price_cents / 100),
        district: order.district || '',
        areaText: order.area_text || '',
        petName: order.pet_name || '',
        owner: userBrief(order.owner_id),
        provider: userBrief(order.selected_provider_id)
      },
      viewer: role,
      peer: userBrief(peerId),
      session: {
        openedAt: session.opened_at,
        lastMessageAt: session.last_message_at || null,
        readOnly: access.session.readOnly,
        canSend: access.session.canSend,
        code: access.session.code === 'READ_ONLY' ? 'SESSION_READ_ONLY' : access.session.code
      },
      // 会话摘要只给状态与精度，不内联门牌：文本统一走地址接口或历史卡片
      address: {
        level: access.address.level,
        district: access.address.district,
        areaText: access.address.areaText,
        canRead: access.address.canRead,
        closed: access.address.closed,
        code: access.address.code,
        notice: access.address.notice,
        shared: access.address.shared,
        sharedAt: access.address.sharedAt,
        revokedAt: access.address.revokedAt
      },
      presets: blocked ? PRESET_PHRASES : [],
      presetOnly: blocked,
      health: { code: health.code, allowed: health.allowed },
      blocked,
      messages: messagesOf(order, role),
      notice: blocked
        ? '你们之间存在拉黑关系：本单只保留预设短语与结构化操作，地址与健康卡不再展示。'
        : access.session.readOnly
          ? '订单已结束：会话只读，详细地址已关闭；健康摘要按「终态 + 24 小时」到期。'
          : '平台不收款、不担保。地址请只发给本单对方，勿转发。'
    }, { 'cache-control': 'no-store' });
  });

  /* ---------------------------- 消息 ---------------------------- */

  router.add('GET', '/api/orders/:id/messages', async (ctx) => {
    const { user } = authenticate(db, ctx.req);
    const order = loadOrder(ctx.params.id);
    const role = assertParticipant(order, user.id);
    const access = accessOf(order, role);
    if (!access.session.allowed) throwAccess(access.session);

    const limit = Math.min(Number(ctx.query.get('limit') || 50) || 50, 100);
    const before = ctx.query.get('before') || null;
    const items = messagesOf(order, role, { limit, before });
    sendJson(ctx.res, 200, {
      items,
      nextBefore: items.length === limit ? items[0].createdAt : null,
      readOnly: access.session.readOnly
    }, { 'cache-control': 'no-store' });
  });

  router.add('POST', '/api/orders/:id/messages', async (ctx) => {
    const { user } = authenticate(db, ctx.req);
    const body = await readBody(ctx.req);
    const order = loadOrder(ctx.params.id);
    const role = assertParticipant(order, user.id);
    const access = accessOf(order, role);
    if (!access.session.allowed || !access.session.canSend) throwAccess(access.session);

    const blocked = blockedOrder(order);
    let text = typeof body.text === 'string' ? body.text.trim() : '';
    let rawImages = Array.isArray(body.images) ? body.images.slice(0, MAX_IMAGES + 1) : [];
    let meta = {};

    if (blocked) {
      // 拉黑期间只允许服务端预设短语与结构化操作，禁止自由文本、图片与新地址/联系方式
      if (rawImages.length) {
        throw new HttpError(409, 'BLOCKED_MEDIA', '你们之间存在拉黑关系，暂时不能发送图片');
      }
      const preset = presetText(body.preset);
      if (!preset) {
        throw new HttpError(409, 'BLOCKED_TEXT_ONLY', '你们之间存在拉黑关系，只能发送预设短语');
      }
      text = preset;
      rawImages = [];
      meta = { preset: String(body.preset) };
    }

    if (!text && !rawImages.length) {
      throw new HttpError(400, 'CONTENT_EMPTY', '请先输入内容');
    }
    if (Array.from(text).length > MAX_TEXT) {
      throw new HttpError(400, 'CONTENT_TOO_LONG', `消息最多 ${MAX_TEXT} 字`);
    }
    if (rawImages.length > MAX_IMAGES) {
      throw new HttpError(400, 'TOO_MANY_IMAGES', `每条消息最多 ${MAX_IMAGES} 张图片`);
    }
    const images = rawImages
      .map((x) => (typeof x === 'string' ? { url: x } : x))
      .filter((x) => x && typeof x.url === 'string' && x.url);

    const idemKey = typeof body.idemKey === 'string' && body.idemKey.trim()
      ? body.idemKey.trim().slice(0, 64)
      : null;
    if (idemKey) {
      const seen = db.prepare('SELECT * FROM order_messages WHERE order_id = ? AND idem_key = ?').get(order.id, idemKey);
      if (seen) {
        sendJson(ctx.res, 200, { message: renderMessage(seen, order, role), replayed: true });
        return;
      }
    }

    // 文本走统一检测（MODERATION_MODE=wechat 即 msgSecCheck）；检测不可用时不发送
    const verdict = await safety.checkText({ text, userId: user.id, kind: 'message' });
    if (verdict.blocked) {
      throw new HttpError(422, 'MODERATION_BLOCKED', `消息未发送：含${verdict.reason}内容`, {
        reason: verdict.reason,
        imageIndex: null
      });
    }

    // 图片：私聊不进入公开面，本轮仍按本地启发式拦二维码/外链，字节级机审留待公开面上传链路统一接入
    const imageVerdict = localCheck({ kind: 'comment', text: '', images });
    if (imageVerdict.verdict === 'block') {
      throw new HttpError(422, 'MODERATION_BLOCKED', `消息未发送：含${imageVerdict.reason}内容`, {
        reason: imageVerdict.reason,
        imageIndex: imageVerdict.imageIndex || null
      });
    }

    const id = `om_${crypto.randomBytes(6).toString('hex')}`;
    const at = nowIso();
    db.prepare(
      `INSERT INTO order_messages (id, order_id, sender_id, kind, text, images, meta, idem_key, created_at)
       VALUES (?, ?, ?, 'text', ?, ?, ?, ?, ?)`
    ).run(id, order.id, user.id, text, JSON.stringify(images), JSON.stringify(meta), idemKey, at);
    db.prepare('UPDATE order_sessions SET last_message_at = ? WHERE order_id = ?').run(at, order.id);

    const peerId = role === 'owner' ? order.selected_provider_id : order.owner_id;
    notify(peerId, 'message_received', order.id, { orderId: order.id, messageId: id }, `msg:${id}:${peerId}`);

    const row = db.prepare('SELECT * FROM order_messages WHERE id = ?').get(id);
    // DEV10：只记消息形态与结果，不记正文与图片地址
    ctx.track('conversation_message_send', {
      message_type: images.length ? (text ? 'mixed' : 'image') : 'text',
      result: blocked ? 'preset_blocked_pair' : 'sent'
    }, { userId: user.id, objectType: 'order', objectId: order.id });
    sendJson(ctx.res, 201, { message: renderMessage(row, order, role), replayed: false });
  });

  /* ---------------------------- 地址 ---------------------------- */

  router.add('GET', '/api/orders/:id/address', async (ctx) => {
    const { user } = authenticate(db, ctx.req);
    const order = loadOrder(ctx.params.id);
    const role = assertParticipant(order, user.id);
    // 与需求详情、历史地址卡共用同一裁决；关闭态 403，未分享/仅小区 200 + 空 address
    const view = addressAccess.read(order, role);
    sendJson(ctx.res, 200, view, { 'cache-control': 'no-store' });
  });

  router.add('POST', '/api/orders/:id/address-share', async (ctx) => {
    const { user } = authenticate(db, ctx.req);
    const body = await readBody(ctx.req);
    const order = loadOrder(ctx.params.id);
    if (order.owner_id !== user.id) {
      throw new HttpError(403, 'FORBIDDEN', '只有发布方可以分享地址');
    }
    // 拉黑期间不新增地址/联系方式，既有卡片按读取时的授权关闭
    if (blockedOrder(order)) {
      throw new HttpError(409, 'ADDRESS_BLOCKED', '你们之间存在拉黑关系，暂不能分享新地址');
    }
    if (isTerminal(order.status)) {
      throw new HttpError(409, 'ADDRESS_CLOSED', '订单已结束，不能再分享地址');
    }
    if (!isActive(order.status)) {
      throw new HttpError(409, 'ORDER_NOT_CONFIRMED', '订单确认后才能分享地址');
    }

    const level = body.level === 'area' ? 'area' : 'detail';
    const id = `as_${crypto.randomBytes(6).toString('hex')}`;
    const at = nowIso();

    // 分享时快照当前密文，后续改地址不影响已发送的地址卡
    db.prepare(
      `INSERT INTO order_address_shares (id, order_id, owner_id, shared_to, level, address_sealed, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)`
    ).run(id, order.id, user.id, order.selected_provider_id || null, level, order.address_sealed || '', at);

    const msgId = `om_${crypto.randomBytes(6).toString('hex')}`;
    db.prepare(
      `INSERT INTO order_messages (id, order_id, sender_id, kind, text, images, meta, idem_key, created_at)
       VALUES (?, ?, ?, 'address', '', '[]', ?, NULL, ?)`
    ).run(msgId, order.id, user.id, JSON.stringify({ shareId: id, level }), at);
    db.prepare('UPDATE order_sessions SET last_message_at = ? WHERE order_id = ?').run(at, order.id);
    ensureSession(order.id);

    notify(order.selected_provider_id, 'address_shared', order.id, { orderId: order.id, level }, `share:${id}`);

    const share = db.prepare('SELECT * FROM order_address_shares WHERE id = ?').get(id);
    const msg = db.prepare('SELECT * FROM order_messages WHERE id = ?').get(msgId);
    sendJson(ctx.res, 201, {
      share: shareView(share),
      message: renderMessage(msg, order, 'owner'),
      notice: level === 'detail' ? '已把详细地址发给对方' : '已把小区/地标发给对方'
    });
  });

  router.add('POST', '/api/orders/:id/address-share/revoke', async (ctx) => {
    const { user } = authenticate(db, ctx.req);
    const order = loadOrder(ctx.params.id);
    if (order.owner_id !== user.id) {
      throw new HttpError(403, 'FORBIDDEN', '只有发布方可以撤回地址');
    }
    const share = latestShare(order.id);
    if (!share) throw new HttpError(409, 'NO_ACTIVE_SHARE', '还没有可撤回的地址分享');

    db.prepare('UPDATE order_address_shares SET revoked_at = ? WHERE id = ?').run(nowIso(), share.id);
    notify(order.selected_provider_id, 'address_revoked', order.id, { orderId: order.id }, `share:${share.id}:revoked`);
    sendJson(ctx.res, 200, {
      ok: true,
      share: shareView(db.prepare('SELECT * FROM order_address_shares WHERE id = ?').get(share.id)),
      notice: '已撤回，对方后续不能再查看；已读信息无法收回'
    });
  });

  return { messagesOf, latestShare };
}

module.exports = { registerSessions };
