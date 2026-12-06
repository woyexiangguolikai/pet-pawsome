'use strict';

/**
 * DEV10 · 关键埋点（PRD 12.1 / 12.2）
 *
 * 设计口径：
 *  - 只落服务端能观察到的事实。事件名与属性都来自白名单，客户端不能自造事件、也不能塞任意字段。
 *  - 通用字段（page_id / source / app_version / device_os / city_code / anon_id）从请求头取，缺失留空，
 *    不从业务数据里推断，避免把地址、健康文本带进来。
 *  - 值层面兜底：手机号、门牌地址、令牌形态、超长自由文本一律替换为 [redacted]，并计数。
 *  - 不记录私信正文、健康原文、详细地址、openid；业务对象只记类型与 ID。
 *
 * 两条客户端入口事件（post_publish_start / request_publish_start）发生在页面进入时，
 * 服务端看不到；本期没有客户端 SDK，未接入，已在验收文档「未测」中单列。
 */

const crypto = require('node:crypto');
const { HttpError, sendJson } = require('./http');
const { authenticate } = require('./auth');

const SCHEMA = `
CREATE TABLE IF NOT EXISTS analytics_events (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  event_id     TEXT NOT NULL UNIQUE,
  event_name   TEXT NOT NULL,
  user_id      TEXT,
  anon_id      TEXT,
  session_id   TEXT,
  event_time   TEXT NOT NULL,
  page_id      TEXT,
  source       TEXT,
  app_version  TEXT,
  device_os    TEXT,
  city_code    TEXT,
  object_type  TEXT,
  object_id    TEXT,
  props        TEXT NOT NULL DEFAULT '{}',
  redactions   INTEGER NOT NULL DEFAULT 0,
  created_at   TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_analytics_name_time ON analytics_events(event_name, event_time);
CREATE INDEX IF NOT EXISTS idx_analytics_user_time ON analytics_events(user_id, event_time);
`;

/** 事件白名单：键为 PRD 12.2 的事件名，值为允许的属性键 */
const EVENTS = {
  login_success: ['login_method', 'is_new'],
  pet_create_success: ['species', 'field_completeness'],
  pet_visibility_change: ['from_visibility', 'to_visibility'],
  reminder_authorize_result: ['reminder_type', 'result'],
  reminder_send_result: ['reminder_type', 'node', 'result_code', 'channel'],
  feed_view: ['feed_type', 'item_count'],
  post_publish_start: ['image_count', 'topic_count'],
  post_publish_success: ['image_count', 'topic_count', 'review_state'],
  post_publish_fail: ['image_count', 'topic_count', 'fail_code', 'review_result'],
  post_interaction: ['interaction_type', 'target_type'],
  report_submit: ['target_type', 'reason_code'],
  request_publish_start: ['service_type'],
  request_publish_success: ['service_type', 'district', 'price_band'],
  request_publish_fail: ['service_type', 'fail_code'],
  request_detail_view: ['service_type', 'source', 'request_state'],
  application_submit_success: ['response_seconds'],
  provider_select_success: ['application_count', 'publish_seconds'],
  request_state_change: ['from_state', 'to_state', 'actor_role', 'reason_code'],
  conversation_message_send: ['message_type', 'result'],
  review_submit_success: ['rating', 'dimensions', 'cancelled'],
  review_appeal_submit: ['reason_type']
};

/** 这些属性名一律不收，即使某个事件误把它们加进白名单 */
const FORBIDDEN_KEY = /(^|_)(address|detail|door|phone|mobile|contact|wechat|openid|token|secret|password|allergy|medical|health|history|content|body|text|message|note)($|_)/i;

const PHONE_RE = /(?:\+?86)?1[3-9]\d{9}/;
const ADDRESS_RE = /(?:路|街|巷|大道|小区|花园|苑|栋|幢|单元|号楼|室)\s*\d/;
const TOKEN_RE = /^(?:ey[A-Za-z0-9._-]{12,}|[A-Za-z0-9_-]{32,})$/;
const MAX_TEXT = 40;
const MAX_ID = 64;

function cleanContextValue(v) {
  if (v === undefined || v === null) return '';
  const s = String(v).trim();
  if (!s || s.length > 64) return '';
  return /[^\w.:+/-]/.test(s) ? '' : s;
}

/** 值级脱敏：命中即整值替换，不做半截截断，避免残片仍可还原 */
function sanitizeValue(value) {
  if (value === null || value === undefined) return { value: null, redacted: 0 };
  if (typeof value === 'number' || typeof value === 'boolean') return { value, redacted: 0 };
  const s = String(value).replace(/[\u0000-\u001f\u007f]/g, ' ').trim();
  if (!s) return { value: '', redacted: 0 };
  if (s.length > MAX_TEXT) return { value: '[redacted]', redacted: 1 };
  if (PHONE_RE.test(s) || ADDRESS_RE.test(s) || TOKEN_RE.test(s)) return { value: '[redacted]', redacted: 1 };
  return { value: s, redacted: 0 };
}

function buildProps(name, props) {
  const allowed = EVENTS[name] || [];
  const out = {};
  let redacted = 0;
  for (const key of allowed) {
    if (!(key in (props || {}))) continue;
    if (FORBIDDEN_KEY.test(key)) continue;
    const r = sanitizeValue(props[key]);
    redacted += r.redacted;
    out[key] = r.value;
  }
  return { props: out, redacted };
}

function createAnalytics({ db, nowIso }) {
  function record(name, props, meta = {}) {
    if (!EVENTS[name]) {
      // 未登记的事件不落库，避免新代码绕过白名单把自由文本写进来
      return null;
    }
    const built = buildProps(name, props);
    const id = `ev_${crypto.randomBytes(8).toString('hex')}`;
    const headers = meta.headers || {};
    const ctxOf = (key) => cleanContextValue(headers[key]);
    db.prepare(
      `INSERT INTO analytics_events (
         event_id, event_name, user_id, anon_id, session_id, event_time,
         page_id, source, app_version, device_os, city_code,
         object_type, object_id, props, redactions, created_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(
      id,
      name,
      meta.userId || null,
      ctxOf('x-anon-id') || null,
      meta.sessionId || null,
      nowIso(),
      ctxOf('x-page-id') || null,
      ctxOf('x-source') || null,
      ctxOf('x-app-version') || null,
      ctxOf('x-device-os') || null,
      ctxOf('x-city-code') || null,
      meta.objectType ? String(meta.objectType).slice(0, 32) : null,
      meta.objectId ? String(meta.objectId).slice(0, MAX_ID) : null,
      JSON.stringify(built.props),
      built.redacted,
      nowIso()
    );
    return { eventId: id, eventName: name, props: built.props, redactions: built.redacted };
  }

  /** 路由上下文里的入口：ctx.track('event_name', { ... }, { userId, objectId }) */
  function track(req, name, props, meta = {}) {
    try {
      return record(name, props, { ...meta, headers: (req && req.headers) || {} });
    } catch {
      // 埋点失败不能影响业务主流程
      return null;
    }
  }

  function summary(days) {
    const since = new Date(Date.now() - days * 24 * 60 * 60 * 1000).toISOString();
    const rows = db.prepare(
      `SELECT event_name, COUNT(*) AS c, MAX(event_time) AS last_at, SUM(redactions) AS redactions
         FROM analytics_events WHERE event_time >= ? GROUP BY event_name ORDER BY c DESC, event_name`
    ).all(since);
    return {
      days,
      since,
      total: rows.reduce((n, r) => n + r.c, 0),
      items: rows.map((r) => ({
        eventName: r.event_name,
        count: r.c,
        lastAt: r.last_at,
        redactions: r.redactions || 0
      }))
    };
  }

  return { record, track, summary, SCHEMA, EVENTS };
}

/**
 * 运营侧查询：只读，且必须运营身份。
 * @param {object} deps staffOf 由 ops.js 提供，避免这里重复判定运营成员
 */
function registerAnalyticsRoutes(router, { db, analytics, staffOf }) {
  db.exec(SCHEMA);
  function requireStaff(req) {
    const { user } = authenticate(db, req);
    if (!staffOf || !staffOf(user.id)) throw new HttpError(403, 'OPS_REQUIRED', '仅运营可访问');
    return user;
  }

  router.add('GET', '/api/ops/analytics/summary', async (ctx) => {
    requireStaff(ctx.req);
    const days = Math.min(Math.max(Number(ctx.query.get('days') || 7) || 7, 1), 90);
    sendJson(ctx.res, 200, analytics.summary(days));
  });

  router.add('GET', '/api/ops/analytics/events', async (ctx) => {
    requireStaff(ctx.req);
    const name = ctx.query.get('name') || '';
    const limit = Math.min(Math.max(Number(ctx.query.get('limit') || 50) || 50, 1), 200);
    const rows = name
      ? db.prepare('SELECT * FROM analytics_events WHERE event_name = ? ORDER BY id DESC LIMIT ?').all(name, limit)
      : db.prepare('SELECT * FROM analytics_events ORDER BY id DESC LIMIT ?').all(limit);
    sendJson(ctx.res, 200, {
      items: rows.map((r) => ({
        eventId: r.event_id,
        eventName: r.event_name,
        userId: r.user_id,
        anonId: r.anon_id,
        eventTime: r.event_time,
        pageId: r.page_id,
        source: r.source,
        appVersion: r.app_version,
        deviceOs: r.device_os,
        cityCode: r.city_code,
        objectType: r.object_type,
        objectId: r.object_id,
        props: JSON.parse(r.props || '{}'),
        redactions: r.redactions
      })),
      hasMore: rows.length === limit
    });
  });

  return analytics;
}

module.exports = { registerAnalyticsRoutes, createAnalytics, EVENTS, SCHEMA, sanitizeValue, buildProps };
