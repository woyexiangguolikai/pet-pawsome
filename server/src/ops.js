'use strict';

/**
 * DEV09 · 运营处置后台与审计（#9）
 *
 * 只做信息撮合与秩序维护：不实现支付、担保、轨迹追踪，也不裁定线下费用与赔偿。
 *
 * 四条边界，写死在实现里：
 *  1. 运营身份独立于微信登录：工号 + 密码换取普通会话，只对 ops_staff 生效；
 *     管理员（admin）与审核员（reviewer）两级，发布规则与指派他人仅管理员可做。
 *  2. 一切处置先有工单：举报、评价申诉、履约争议、异常订单统一进 ops_cases；
 *     没有工单或未认领，不返回任何私密字段，拒绝也写审计。
 *  3. 每条处置必须写理由，一次写定不可撤回；结果同步通知当事人并留痕。
 *  4. 规则版本只增不改；命中数按近 30 天统计，仅作观察，不参与自动判定。
 */

const crypto = require('node:crypto');
const { HttpError, sendJson, readBody } = require('./http');
const { authenticate, hashToken, revokeSession } = require('./auth');

const DAY_MS = 24 * 60 * 60 * 1000;
const OPS_SESSION_TTL_MS = 12 * 60 * 60 * 1000; // 运营会话 12 小时
const LOGIN_MAX_FAILS = 5;
const LOGIN_LOCK_MS = 10 * 60 * 1000;
const RULE_WINDOW_MS = 30 * DAY_MS;
const REASON_MIN = 5;
const REASON_MAX = 300;

const KINDS = {
  report: '举报',
  appeal: '评价申诉',
  dispute: '履约争议',
  abnormal_order: '异常订单'
};

const ACTIONS = {
  report: {
    block_content: '屏蔽内容并提醒作者',
    keep_content: '维持内容，不处置',
    warn_author: '警告作者',
    restrict_author: '限制作者发布 7 天',
    ban_author: '封禁作者'
  },
  appeal: {
    hide_review: '隐藏评价内容，保留星级',
    uphold_review: '维持原评价'
  },
  dispute: {
    record_only: '记录并建议线下协商'
  },
  abnormal_order: {
    record_only: '记录并提醒双方'
  }
};

const MONEY_FIELDS = ['amount', 'compensation', 'refund', '赔偿', '退款', '金额'];

// 健康资料的可信关联条件：工单本身是订单的履约争议/异常单，且订单已进入实际照护
const CARE_KINDS = ['dispute', 'abnormal_order'];
const CARE_STATUSES = ['in_progress', 'completed'];
// 照护核实只需过敏史，其余健康字段一律不下发
const NECESSARY_HEALTH_FIELDS = ['allergyHistory'];

// 运营身份标记表与 safety.js 共用：谁算运营只在这一处定义，两处执行都幂等
const OPS_MEMBERS_DDL = `CREATE TABLE IF NOT EXISTS ops_members (
  user_id TEXT PRIMARY KEY,
  role    TEXT NOT NULL
)`;

const SCHEMA = `
${OPS_MEMBERS_DDL};

CREATE TABLE IF NOT EXISTS ops_staff (
  id            TEXT PRIMARY KEY,
  user_id       TEXT NOT NULL UNIQUE,
  login         TEXT NOT NULL UNIQUE,
  name          TEXT NOT NULL,
  role          TEXT NOT NULL DEFAULT 'reviewer',
  salt          TEXT NOT NULL,
  password_hash TEXT NOT NULL,
  active        INTEGER NOT NULL DEFAULT 1,
  created_at    TEXT NOT NULL,
  last_login_at TEXT
);

CREATE TABLE IF NOT EXISTS ops_cases (
  id          TEXT PRIMARY KEY,
  kind        TEXT NOT NULL,
  ref_id      TEXT NOT NULL,
  title       TEXT NOT NULL,
  subject_id  TEXT,
  priority    TEXT NOT NULL DEFAULT 'normal',
  status      TEXT NOT NULL DEFAULT 'open',
  assignee_id TEXT,
  note        TEXT NOT NULL DEFAULT '',
  created_at  TEXT NOT NULL,
  updated_at  TEXT NOT NULL,
  resolved_at TEXT,
  UNIQUE(kind, ref_id)
);
CREATE INDEX IF NOT EXISTS idx_cases_status ON ops_cases(status, created_at);

CREATE TABLE IF NOT EXISTS ops_case_events (
  id       TEXT PRIMARY KEY,
  case_id  TEXT NOT NULL,
  actor_id TEXT,
  type     TEXT NOT NULL,
  note     TEXT NOT NULL DEFAULT '',
  at       TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_case_events ON ops_case_events(case_id, at);

CREATE TABLE IF NOT EXISTS ops_decisions (
  id         TEXT PRIMARY KEY,
  case_id    TEXT NOT NULL UNIQUE,
  action     TEXT NOT NULL,
  reason     TEXT NOT NULL,
  actor_id   TEXT NOT NULL,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS ops_access_log (
  id           TEXT PRIMARY KEY,
  actor_id     TEXT NOT NULL,
  case_id      TEXT,
  subject_type TEXT NOT NULL,
  subject_id   TEXT NOT NULL,
  field        TEXT NOT NULL,
  purpose      TEXT NOT NULL DEFAULT '',
  result       TEXT NOT NULL,
  reason       TEXT,
  at           TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_access_at ON ops_access_log(at);

CREATE TABLE IF NOT EXISTS ops_audit_log (
  id          TEXT PRIMARY KEY,
  actor_id    TEXT NOT NULL,
  action      TEXT NOT NULL,
  case_id     TEXT,
  target_type TEXT,
  target_id   TEXT,
  result      TEXT NOT NULL DEFAULT 'ok',
  detail      TEXT NOT NULL DEFAULT '',
  at          TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_audit_at ON ops_audit_log(at);

CREATE TABLE IF NOT EXISTS rule_versions (
  id           TEXT PRIMARY KEY,
  version      TEXT NOT NULL UNIQUE,
  effective_at TEXT NOT NULL,
  published_by TEXT NOT NULL,
  changes      TEXT NOT NULL DEFAULT '',
  created_at   TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS rule_items (
  id        TEXT PRIMARY KEY,
  version_id TEXT NOT NULL,
  rule_no   TEXT NOT NULL,
  label     TEXT NOT NULL,
  level     TEXT NOT NULL,
  action    TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_rule_items ON rule_items(version_id);
`;

const SEED_RULES = [
  { no: 'R-01', label: '站外引流', level: '高', action: '屏蔽内容' },
  { no: 'R-02', label: '骚扰', level: '高', action: '屏蔽并提醒作者' },
  { no: 'R-03', label: '隐私泄露', level: '高', action: '屏蔽内容' },
  { no: 'R-04', label: '违法违规', level: '高', action: '屏蔽内容' },
  { no: 'R-05', label: '其他', level: '中', action: '提醒作者' }
];

const SEED_VERSIONS = [
  { version: 'v1.2', changes: '补充隐私泄露命中项，手机号与证件号纳入强制屏蔽' },
  { version: 'v1.3', changes: '新增站外引流判定，头像二维码一并拦截' },
  { version: 'v1.4', changes: '骚扰词表调整；命中后保留原帖供申诉复核' }
];

/* ------------------------------ 基础工具 ------------------------------ */

function hashPassword(password, salt) {
  return crypto.scryptSync(String(password), salt, 32).toString('hex');
}

function safeEqual(a, b) {
  const ba = Buffer.from(String(a), 'hex');
  const bb = Buffer.from(String(b), 'hex');
  if (ba.length !== bb.length) return false;
  return crypto.timingSafeEqual(ba, bb);
}

function limitText(value, max) {
  const s = typeof value === 'string' ? value.trim() : '';
  return Array.from(s).length > max ? Array.from(s).slice(0, max).join('') : s;
}

/**
 * 创建/重置运营账号。复用用户表：运营也是用户，但不走微信登录，openid 用 `ops:` 前缀区分。
 * 生产由部署脚本调用，测试直接拿来造身份。
 */
function createStaffAccount(db, { login, password, name, role = 'reviewer', nowIso = () => new Date().toISOString() }) {
  const account = String(login || '').trim().toLowerCase();
  if (!/^[a-z0-9._-]{3,40}$/.test(account)) throw new Error('工号只能包含字母、数字、点、下划线或连字符');
  if (String(password || '').length < 8) throw new Error('运营密码至少 8 位');
  if (!['admin', 'reviewer'].includes(role)) throw new Error('未知角色');

  const openid = `ops:${account}`;
  const displayName = limitText(name || account, 20);
  let user = db.prepare('SELECT * FROM users WHERE openid = ?').get(openid);
  if (!user) {
    const id = `u_${crypto.randomBytes(6).toString('hex')}`;
    db.prepare(
      `INSERT INTO users (id, openid, nickname, avatar_url, bio, profile_completed, created_at, updated_at, last_login_at)
       VALUES (?, ?, ?, '', '', 0, ?, ?, NULL)`
    ).run(id, openid, displayName, nowIso(), nowIso());
    user = db.prepare('SELECT * FROM users WHERE id = ?').get(id);
  }

  const salt = crypto.randomBytes(8).toString('hex');
  const hash = hashPassword(password, salt);
  db.prepare(
    `INSERT INTO ops_staff (id, user_id, login, name, role, salt, password_hash, active, created_at, last_login_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, 1, ?, NULL)
     ON CONFLICT(login) DO UPDATE SET user_id = excluded.user_id, name = excluded.name, role = excluded.role,
       salt = excluded.salt, password_hash = excluded.password_hash, active = 1`
  ).run(`st_${crypto.randomBytes(6).toString('hex')}`, user.id, account, displayName, role, salt, hash, nowIso());
  db.prepare('INSERT OR REPLACE INTO ops_members (user_id, role) VALUES (?, ?)').run(user.id, role);
  return { userId: user.id, login: account, name: displayName, role };
}

/* ------------------------------ 注册 ------------------------------ */

function registerOps(router, deps) {
  const { db, config, nowMs, nowIso, notifications } = deps;
  db.exec(SCHEMA);
  ensureColumn('sanctions', 'expires_at', 'expires_at TEXT');
  ensureColumn('sanctions', 'case_id', 'case_id TEXT');
  ensureColumn('sanctions', 'lifted_by', 'lifted_by TEXT');

  const loginFails = new Map();

  function ensureColumn(table, column, ddl) {
    const exists = db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name = ?").get(table);
    if (!exists) return; // 旧库升级由对应模块建表后再补列
    const cols = db.prepare(`PRAGMA table_info(${table})`).all().map((c) => c.name);
    if (!cols.includes(column)) db.exec(`ALTER TABLE ${table} ADD COLUMN ${ddl}`);
  }

  function audit(actorId, action, { caseId = null, targetType = null, targetId = null, result = 'ok', detail = '' } = {}) {
    db.prepare(
      `INSERT INTO ops_audit_log (id, actor_id, action, case_id, target_type, target_id, result, detail, at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(`au_${crypto.randomBytes(6).toString('hex')}`, actorId || 'anon', action, caseId, targetType, targetId, result, limitText(detail, 500), nowIso());
  }

  function caseEvent(caseId, actorId, type, note = '') {
    db.prepare('INSERT INTO ops_case_events (id, case_id, actor_id, type, note, at) VALUES (?, ?, ?, ?, ?, ?)')
      .run(`ce_${crypto.randomBytes(6).toString('hex')}`, caseId, actorId || null, type, limitText(note, 500), nowIso());
  }

  function staffOf(userId) {
    return db.prepare('SELECT * FROM ops_staff WHERE user_id = ? AND active = 1').get(userId) || null;
  }

  /** 运营接口统一入口：先登录，再校验运营身份 */
  function requireStaff(req) {
    const { user, token } = authenticate(db, req);
    const staff = staffOf(user.id);
    if (!staff) throw new HttpError(403, 'OPS_REQUIRED', '仅运营可访问');
    return { user, staff, token };
  }

  function requireAdmin(staff) {
    if (staff.role !== 'admin') throw new HttpError(403, 'ADMIN_REQUIRED', '需要管理员权限');
  }

  function staffName(userId) {
    if (!userId) return '';
    const row = db.prepare('SELECT name FROM ops_staff WHERE user_id = ?').get(userId);
    if (row) return row.name;
    const user = db.prepare('SELECT nickname FROM users WHERE id = ?').get(userId);
    return user ? user.nickname : '';
  }

  function issueOpsSession(userId) {
    const token = crypto.randomBytes(32).toString('hex');
    // 会话过期按真实墙钟计算：注入时钟只用于业务判定，不参与登录有效期
    const expiresAt = new Date(Date.now() + OPS_SESSION_TTL_MS).toISOString();
    db.prepare('INSERT INTO sessions (token_hash, user_id, created_at, expires_at, revoked_at) VALUES (?, ?, ?, ?, NULL)')
      .run(hashToken(token), userId, nowIso(), expiresAt);
    return { token, expiresAt };
  }

  /* ------------------------------ 员工账号 ------------------------------ */

  const createStaff = (opts) => createStaffAccount(db, { ...opts, nowIso });

  // 首次部署引导：仅当没有任何运营账号且显式给了工号与密码时创建，避免默认口令进生产
  if (config.opsBootstrapLogin && config.opsBootstrapPassword && !db.prepare('SELECT 1 AS x FROM ops_staff').get()) {
    createStaff({
      login: config.opsBootstrapLogin,
      password: config.opsBootstrapPassword,
      name: config.opsBootstrapName || '运营',
      role: 'admin'
    });
  }

  router.add('POST', '/api/ops/sessions', async (ctx) => {
    const body = await readBody(ctx.req);
    const login = limitText(body.login, 40).toLowerCase();
    const password = typeof body.password === 'string' ? body.password : '';
    if (!login || !password) {
      throw new HttpError(400, 'VALIDATION_FAILED', '请输入工号与密码', { login: '请输入工号', password: '请输入密码' });
    }

    const lock = loginFails.get(login);
    if (lock && lock.until > nowMs()) {
      const minutes = Math.ceil((lock.until - nowMs()) / 60000);
      throw new HttpError(429, 'LOGIN_LOCKED', `尝试次数过多，请 ${minutes} 分钟后再试`);
    }

    const staff = db.prepare('SELECT * FROM ops_staff WHERE login = ? AND active = 1').get(login);
    const ok = Boolean(staff) && safeEqual(hashPassword(password, staff.salt), staff.password_hash);
    if (!ok) {
      const next = { count: ((lock && lock.count) || 0) + 1, until: 0 };
      if (next.count >= LOGIN_MAX_FAILS) next.until = nowMs() + LOGIN_LOCK_MS;
      loginFails.set(login, next);
      if (staff) audit(staff.user_id, 'login', { result: 'failed', detail: '密码不正确' });
      throw new HttpError(401, 'OPS_LOGIN_FAILED', '工号或密码不正确');
    }

    loginFails.delete(login);
    db.prepare('UPDATE ops_staff SET last_login_at = ? WHERE id = ?').run(nowIso(), staff.id);
    const session = issueOpsSession(staff.user_id);
    audit(staff.user_id, 'login', { result: 'ok' });
    sendJson(ctx.res, 200, {
      token: session.token,
      expiresAt: session.expiresAt,
      staff: { id: staff.user_id, name: staff.name, role: staff.role, login: staff.login }
    });
  });

  router.add('DELETE', '/api/ops/sessions', async (ctx) => {
    const { user, token } = requireStaff(ctx.req);
    revokeSession(db, token);
    audit(user.id, 'logout');
    sendJson(ctx.res, 200, { ok: true });
  });

  router.add('GET', '/api/ops/me', async (ctx) => {
    const { staff } = requireStaff(ctx.req);
    sendJson(ctx.res, 200, { staff: { id: staff.user_id, name: staff.name, role: staff.role, login: staff.login } });
  });

  /* ------------------------------ 工单 ------------------------------ */

  function ensureCase({ kind, refId, subjectId = null, title = '', priority = 'normal', note = '' }) {
    if (!KINDS[kind]) throw new Error(`未知工单类型：${kind}`);
    const existing = db.prepare('SELECT * FROM ops_cases WHERE kind = ? AND ref_id = ?').get(kind, refId);
    if (existing) return { row: existing, created: false };

    const id = `cs_${crypto.randomBytes(6).toString('hex')}`;
    try {
      db.prepare(
        `INSERT INTO ops_cases (id, kind, ref_id, title, subject_id, priority, status, assignee_id, note, created_at, updated_at, resolved_at)
         VALUES (?, ?, ?, ?, ?, ?, 'open', NULL, ?, ?, ?, NULL)`
      ).run(id, kind, refId, limitText(title || KINDS[kind], 80), subjectId, priority, limitText(note, 500), nowIso(), nowIso());
    } catch (err) {
      if (/UNIQUE constraint failed/.test(String(err && err.message))) {
        return { row: db.prepare('SELECT * FROM ops_cases WHERE kind = ? AND ref_id = ?').get(kind, refId), created: false };
      }
      throw err;
    }
    caseEvent(id, null, 'created', KINDS[kind]);
    return { row: db.prepare('SELECT * FROM ops_cases WHERE id = ?').get(id), created: true };
  }

  function caseOrThrow(id) {
    const row = db.prepare('SELECT * FROM ops_cases WHERE id = ?').get(id);
    if (!row) throw new HttpError(404, 'CASE_NOT_FOUND', '工单不存在');
    return row;
  }

  function decisionOf(caseId) {
    return db.prepare('SELECT * FROM ops_decisions WHERE case_id = ?').get(caseId) || null;
  }

  function caseView(row) {
    const decision = decisionOf(row.id);
    return {
      id: row.id,
      kind: row.kind,
      kindLabel: KINDS[row.kind] || row.kind,
      refId: row.ref_id,
      title: row.title,
      status: row.status,
      priority: row.priority,
      subjectId: row.subject_id,
      subjectName: staffName(row.subject_id),
      assigneeId: row.assignee_id,
      assigneeName: staffName(row.assignee_id),
      note: row.note,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
      resolvedAt: row.resolved_at,
      decision: decision ? {
        action: decision.action,
        actionLabel: (ACTIONS[row.kind] || {})[decision.action] || decision.action,
        reason: decision.reason,
        operator: staffName(decision.actor_id),
        at: decision.created_at
      } : null
    };
  }

  router.add('GET', '/api/ops/queue', async (ctx) => {
    requireStaff(ctx.req);
    const status = ctx.query.get('status') === 'done' ? 'resolved' : 'open';
    const kind = ctx.query.get('kind') || '';
    const params = [status];
    let where = 'status = ?';
    if (kind) {
      if (!KINDS[kind]) throw new HttpError(400, 'BAD_KIND', '工单类型不存在');
      where += ' AND kind = ?';
      params.push(kind);
    }
    const rows = db.prepare(
      `SELECT * FROM ops_cases WHERE ${where}
        ORDER BY CASE priority WHEN 'high' THEN 0 ELSE 1 END, created_at ASC LIMIT 200`
    ).all(...params);

    const counts = { all: 0, report: 0, appeal: 0, dispute: 0, abnormal_order: 0 };
    for (const r of db.prepare("SELECT kind, COUNT(*) AS c FROM ops_cases WHERE status = 'open' GROUP BY kind").all()) {
      counts[r.kind] = r.c;
      counts.all += r.c;
    }
    sendJson(ctx.res, 200, { status, kind: kind || 'all', counts, items: rows.map(caseView) });
  });

  /** 举报/申诉入库时由对应模块调用；重复调用不会产生第二张工单 */
  function caseFromReport(report) {
    let subjectId = report.target_id;
    if (['post', 'comment'].includes(report.target_type)) {
      const item = db.prepare('SELECT author_id FROM content_items WHERE id = ?').get(report.target_id);
      if (item) subjectId = item.author_id;
    }
    return ensureCase({
      kind: 'report',
      refId: report.id,
      subjectId,
      title: `举报 · ${report.reason}`,
      priority: 'normal'
    });
  }

  function caseFromAppeal({ appealId, reviewId, appellantId }) {
    const caseRow = ensureCase({
      kind: 'appeal',
      refId: appealId,
      subjectId: appellantId,
      title: '评价申诉'
    });
    return caseRow;
  }

  /* ---------------------------- 工单详情 ---------------------------- */

  function reportSource(report) {
    const target = ['post', 'comment'].includes(report.target_type)
      ? db.prepare('SELECT id, author_id, kind, text, status, images FROM content_items WHERE id = ?').get(report.target_id)
      : null;
    return {
      reportId: report.id,
      reason: report.reason,
      note: report.note,
      evidence: JSON.parse(report.evidence || '[]'),
      reporterId: report.reporter_id,
      reporterName: staffName(report.reporter_id),
      targetType: report.target_type,
      targetId: report.target_id,
      target: target ? { kind: target.kind, text: target.text, status: target.status, images: JSON.parse(target.images || '[]') } : null
    };
  }

  function appealSource(appeal) {
    const review = db.prepare('SELECT * FROM order_reviews WHERE id = ?').get(appeal.review_id) || {};
    return {
      appealId: appeal.id,
      reason: appeal.reason,
      appellantId: appeal.appellant_id,
      createdAt: appeal.created_at,
      review: {
        id: review.id,
        orderId: review.order_id,
        overall: review.overall,
        scores: JSON.parse(review.scores || '{}'),
        text: review.text,
        tags: JSON.parse(review.tags || '[]'),
        status: review.status,
        appealStatus: review.appeal_status
      }
    };
  }

  function orderBrief(orderId) {
    const row = db.prepare('SELECT * FROM requests WHERE id = ?').get(orderId);
    if (!row) return null;
    const pet = db.prepare('SELECT name, species FROM pets WHERE id = ?').get(row.pet_id);
    return {
      orderId: row.id,
      status: row.status,
      serviceType: row.service_type,
      serviceDate: row.service_date || '',
      startAt: row.start_at || '',
      district: row.district || '',
      areaText: row.area_text || '',
      priceCents: row.price_cents || 0,
      ownerId: row.owner_id,
      ownerName: staffName(row.owner_id),
      petId: row.pet_id || '',
      petName: pet ? pet.name : ''
    };
  }

  router.add('GET', '/api/ops/cases/:id', async (ctx) => {
    requireStaff(ctx.req);
    const row = caseOrThrow(ctx.params.id);
    let source = null;
    if (row.kind === 'report') {
      const report = db.prepare('SELECT * FROM reports WHERE id = ?').get(row.ref_id);
      if (report) source = reportSource(report);
    } else if (row.kind === 'appeal') {
      const appeal = db.prepare('SELECT * FROM review_appeals WHERE id = ?').get(row.ref_id);
      if (appeal) source = appealSource(appeal);
    } else if (row.kind === 'dispute' || row.kind === 'abnormal_order') {
      source = { order: orderBrief(row.ref_id), note: row.note, compensation: false };
    }

    const events = db.prepare('SELECT * FROM ops_case_events WHERE case_id = ? ORDER BY at ASC').all(row.id)
      .map((e) => ({ type: e.type, note: e.note, at: e.at, actor: staffName(e.actor_id) }));

    sendJson(ctx.res, 200, {
      case: caseView(row),
      source,
      events,
      allowedActions: Object.entries(ACTIONS[row.kind] || {}).map(([key, label]) => ({ key, label })),
      subject: subjectBrief(row.subject_id),
      // 仅给宠物 id 与名字；健康字段必须逐次按工单调阅
      subjectPets: row.subject_id
        ? db.prepare('SELECT id, name FROM pets WHERE owner_id = ? AND deleted_at IS NULL').all(row.subject_id)
        : []
    });
  });

  /** 争议工单由运营从订单发起；异常订单由扫描自动生成 */
  router.add('POST', '/api/ops/cases', async (ctx) => {
    const { user, staff } = requireStaff(ctx.req);
    const body = await readBody(ctx.req);
    if (body.kind !== 'dispute') throw new HttpError(400, 'BAD_KIND', '仅支持发起履约争议');
    const orderId = typeof body.orderId === 'string' ? body.orderId : '';
    const order = orderId ? db.prepare('SELECT * FROM requests WHERE id = ?').get(orderId) : null;
    if (!order) throw new HttpError(404, 'ORDER_NOT_FOUND', '订单不存在');
    if (!['confirmed', 'in_progress', 'completed', 'cancelled'].includes(order.status)) {
      throw new HttpError(409, 'ORDER_STATE', '该订单还未进入履约，无法发起争议');
    }
    const note = limitText(body.note, 500);
    const created = ensureCase({
      kind: 'dispute',
      refId: order.id,
      subjectId: order.owner_id,
      title: `履约争议 · ${order.service_type === 'dog_walking' ? '遛狗' : '上门喂食'}`,
      note
    });
    if (created.created) audit(user.id, 'case_create', { caseId: created.row.id, targetType: 'order', targetId: order.id });
    sendJson(ctx.res, created.created ? 201 : 200, { case: caseView(created.row), created: created.created });
  });

  router.add('POST', '/api/ops/cases/:id/assign', async (ctx) => {
    const { user, staff } = requireStaff(ctx.req);
    const body = await readBody(ctx.req);
    const row = caseOrThrow(ctx.params.id);
    if (row.status !== 'open') throw new HttpError(409, 'CASE_CLOSED', '工单已处理');
    const targetId = typeof body.staffId === 'string' && body.staffId ? body.staffId : user.id;
    if (targetId !== user.id) {
      requireAdmin(staff);
      if (!staffOf(targetId)) throw new HttpError(400, 'NOT_STAFF', '只能指派给运营成员');
    }
    // 认领是排他的：审核员不能抢别人已认领的工单，接管由管理员改派
    if (targetId === user.id && row.assignee_id && row.assignee_id !== user.id && staff.role !== 'admin') {
      throw new HttpError(409, 'CASE_ASSIGNED', '该工单已由他人认领，需管理员改派');
    }
    db.prepare('UPDATE ops_cases SET assignee_id = ?, updated_at = ? WHERE id = ?').run(targetId, nowIso(), row.id);
    caseEvent(row.id, user.id, 'assigned', staffName(targetId));
    audit(user.id, 'case_assign', { caseId: row.id, targetType: 'staff', targetId });
    sendJson(ctx.res, 200, { case: caseView(caseOrThrow(row.id)) });
  });

  /* ---------------------------- 处置执行 ---------------------------- */

  function setContentBlocked(targetType, targetId) {
    if (!['post', 'comment'].includes(targetType)) return 0;
    const info = db.prepare(
      "UPDATE content_items SET status = 'blocked', block_reason = COALESCE(NULLIF(block_reason, ''), '运营处置') WHERE id = ? AND status = 'published'"
    ).run(targetId);
    return Number(info.changes || 0);
  }

  function applySanction({ userId, type, reason, actorId, caseId, days }) {
    db.prepare('UPDATE sanctions SET lifted_at = ? WHERE user_id = ? AND lifted_at IS NULL').run(nowIso(), userId);
    const expiresAt = type === 'restrict' && days ? new Date(nowMs() + days * DAY_MS).toISOString() : null;
    db.prepare(
      `INSERT INTO sanctions (id, user_id, type, reason, actor_id, created_at, lifted_at, expires_at, case_id)
       VALUES (?, ?, ?, ?, ?, ?, NULL, ?, ?)`
    ).run(`sn_${crypto.randomBytes(6).toString('hex')}`, userId, type, limitText(reason, 300), actorId, nowIso(), expiresAt, caseId || null);
    return { type, expiresAt };
  }

  function notifySafe(args) {
    if (notifications && typeof notifications.createNotification === 'function') {
      notifications.createNotification(args);
    }
  }

  function partiesOf(orderId) {
    const row = db.prepare('SELECT owner_id FROM requests WHERE id = ?').get(orderId);
    if (!row) return [];
    const ids = new Set([row.owner_id]);
    const mirror = db.prepare('SELECT provider_id FROM orders WHERE id = ?').get(orderId);
    if (mirror && mirror.provider_id) ids.add(mirror.provider_id);
    // 订单镜像可能尚未生成：直接读选人结果，避免少通知一方
    const selected = db.prepare("SELECT applicant_id FROM request_apps WHERE request_id = ? AND status = 'selected'").get(orderId);
    if (selected && selected.applicant_id) ids.add(selected.applicant_id);
    return [...ids];
  }

  function effectsOf(row, decision, staff, reason) {
    const out = { contentChanged: 0, sanction: null, notified: 0 };
    if (row.kind === 'report') {
      const report = db.prepare('SELECT * FROM reports WHERE id = ?').get(row.ref_id);
      if (!report) return out;
      const authorId = row.subject_id;
      if (decision.action === 'block_content') {
        out.contentChanged = setContentBlocked(report.target_type, report.target_id);
      }
      if (['warn_author', 'restrict_author', 'ban_author'].includes(decision.action) && authorId) {
        const type = decision.action === 'warn_author' ? 'warn' : decision.action === 'restrict_author' ? 'restrict' : 'ban';
        out.sanction = applySanction({
          userId: authorId, type, reason, actorId: staff.user_id, caseId: row.id,
          days: type === 'restrict' ? 7 : 0
        });
        notifySafe({
          recipientId: authorId,
          type: 'account_sanction',
          relatedType: 'user',
          relatedId: authorId,
          payload: { caseId: row.id, sanction: type },
          dedupeKey: `case:${row.id}:sanction:${authorId}`
        });
        out.notified += 1;
      }
      // 举报人收到结果；被举报人仅在内容被处置时收到说明，不披露举报人
      notifySafe({
        recipientId: report.reporter_id,
        type: 'report_resolved',
        relatedType: 'report',
        relatedId: report.id,
        payload: { caseId: row.id, reportId: report.id, targetType: report.target_type, targetId: report.target_id, action: decision.action },
        dedupeKey: `case:${row.id}:report:${report.reporter_id}`
      });
      out.notified += 1;
      if (authorId && decision.action === 'block_content') {
        notifySafe({
          recipientId: authorId,
          type: 'report_resolved',
          relatedType: 'report',
          relatedId: report.id,
          payload: { caseId: row.id, reportId: report.id, targetType: report.target_type, targetId: report.target_id, action: decision.action },
          dedupeKey: `case:${row.id}:report:${authorId}`
        });
        out.notified += 1;
      }
      db.prepare("UPDATE reports SET status = 'closed', closed_at = ? WHERE id = ?").run(nowIso(), report.id);
    }

    if (row.kind === 'appeal') {
      const appeal = db.prepare('SELECT * FROM review_appeals WHERE id = ?').get(row.ref_id);
      const review = appeal ? db.prepare('SELECT * FROM order_reviews WHERE id = ?').get(appeal.review_id) : null;
      if (review) {
        const status = decision.action === 'hide_review' ? 'hidden' : review.status;
        db.prepare("UPDATE order_reviews SET status = ?, appeal_status = 'resolved' WHERE id = ?").run(status, review.id);
        notifySafe({
          recipientId: appeal.appellant_id,
          type: 'appeal_resolved',
          relatedType: 'review',
          relatedId: review.id,
          payload: { caseId: row.id, reviewId: review.id, orderId: review.order_id, action: decision.action },
          dedupeKey: `case:${row.id}:appeal:${appeal.appellant_id}`
        });
        out.notified += 1;
      }
    }

    if (row.kind === 'dispute' || row.kind === 'abnormal_order') {
      const order = db.prepare('SELECT * FROM requests WHERE id = ?').get(row.ref_id);
      if (order) {
        for (const userId of partiesOf(order.id)) {
          notifySafe({
            recipientId: userId,
            type: 'dispute_recorded',
            relatedType: 'order',
            relatedId: order.id,
            payload: { caseId: row.id, orderId: order.id, action: decision.action },
            dedupeKey: `case:${row.id}:order:${userId}`
          });
          out.notified += 1;
        }
      }
    }
    return out;
  }

  function validateDecision(row, body) {
    const fields = {};
    const action = typeof body.action === 'string' ? body.action : '';
    const allowed = ACTIONS[row.kind] || {};
    if (!allowed[action]) fields.action = '请选择处置方式';
    const reason = typeof body.reason === 'string' ? body.reason.trim() : '';
    const len = Array.from(reason).length;
    if (len < REASON_MIN) fields.reason = `请填写至少 ${REASON_MIN} 个字的理由`;
    if (len > REASON_MAX) fields.reason = `理由最多 ${REASON_MAX} 个字`;
    if (Object.keys(fields).length) throw new HttpError(400, 'VALIDATION_FAILED', '处置信息不完整', fields);

    for (const key of MONEY_FIELDS) {
      if (body[key] !== undefined && body[key] !== null && body[key] !== '') {
        throw new HttpError(422, 'POLICY_NO_COMPENSATION', '平台不裁定线下费用与赔偿，请只记录事实与建议');
      }
    }
    return { action, reason };
  }

  router.add('POST', '/api/ops/cases/:id/decision', async (ctx) => {
    const { user, staff } = requireStaff(ctx.req);
    const row = caseOrThrow(ctx.params.id);
    const body = await readBody(ctx.req);
    if (row.status !== 'open') throw new HttpError(409, 'CASE_CLOSED', '工单已处理，不可重复处置');
    if (decisionOf(row.id)) throw new HttpError(409, 'CASE_DECIDED', '该工单已有处置结论');
    const { action, reason } = validateDecision(row, body);

    let effects;
    // 事务内只写库；通知与审计在提交后写，避免外部失败回滚处置。
    // BEGIN IMMEDIATE 先拿写锁，再在锁内复核状态：两个进程同时提交时，后到者读到 resolved 直接 409。
    db.exec('BEGIN IMMEDIATE');
    try {
      const fresh = db.prepare('SELECT * FROM ops_cases WHERE id = ?').get(row.id);
      if (!fresh || fresh.status !== 'open') throw new HttpError(409, 'CASE_CLOSED', '工单已被他人处置');
      if (decisionOf(row.id)) throw new HttpError(409, 'CASE_DECIDED', '该工单已有处置结论');
      const moved = db.prepare(
        `UPDATE ops_cases SET status = 'resolved', resolved_at = ?, updated_at = ?, assignee_id = COALESCE(assignee_id, ?)
          WHERE id = ? AND status = 'open'`
      ).run(nowIso(), nowIso(), user.id, row.id);
      if (Number(moved.changes) !== 1) throw new HttpError(409, 'CASE_CLOSED', '工单已被他人处置');
      db.prepare('INSERT INTO ops_decisions (id, case_id, action, reason, actor_id, created_at) VALUES (?, ?, ?, ?, ?, ?)')
        .run(`dc_${crypto.randomBytes(6).toString('hex')}`, row.id, action, reason, user.id, nowIso());
      effects = effectsOf(fresh, { action }, staff, reason);
      db.exec('COMMIT');
    } catch (err) {
      db.exec('ROLLBACK');
      throw err;
    }

    caseEvent(row.id, user.id, 'decision', action);
    audit(user.id, 'case_decision', {
      caseId: row.id,
      targetType: row.kind,
      targetId: row.ref_id,
      detail: `${action}：${reason}`
    });
    const fresh = caseOrThrow(row.id);
    sendJson(ctx.res, 200, { case: caseView(fresh), effects });
  });

  /* ---------------------------- 账号与处置 ---------------------------- */

  function sanctionView(row) {
    if (!row) return null;
    const expired = row.expires_at ? Date.parse(row.expires_at) <= nowMs() : false;
    return {
      id: row.id,
      type: row.type,
      reason: row.reason,
      operator: staffName(row.actor_id),
      createdAt: row.created_at,
      expiresAt: row.expires_at || null,
      expired
    };
  }

  function activeSanctionOf(userId) {
    const row = db.prepare(
      'SELECT * FROM sanctions WHERE user_id = ? AND lifted_at IS NULL ORDER BY created_at DESC LIMIT 1'
    ).get(userId);
    if (!row) return null;
    if (row.expires_at && Date.parse(row.expires_at) <= nowMs()) return null;
    return row;
  }

  router.add('GET', '/api/ops/accounts', async (ctx) => {
    requireStaff(ctx.req);
    const keyword = limitText(ctx.query.get('q'), 40);
    const params = [];
    let where = 'NOT EXISTS (SELECT 1 FROM ops_staff s WHERE s.user_id = u.id)';
    if (keyword) {
      where += ' AND u.nickname LIKE ?';
      params.push(`%${keyword}%`);
    }
    const rows = db.prepare(
      `SELECT u.*,
              (SELECT COUNT(*) FROM content_items c WHERE c.author_id = u.id AND c.kind = 'post' AND c.deleted_at IS NULL) AS post_count,
              (SELECT COUNT(*) FROM requests r WHERE r.owner_id = u.id) AS request_count
         FROM users u WHERE ${where}
        ORDER BY u.created_at DESC LIMIT 100`
    ).all(...params);

    sendJson(ctx.res, 200, {
      items: rows.map((u) => {
        const sanction = activeSanctionOf(u.id);
        return {
          id: u.id,
          nickname: u.nickname,
          joinedAt: u.created_at,
          postCount: u.post_count,
          requestCount: u.request_count,
          status: sanction ? sanction.type : 'normal',
          sanction: sanctionView(sanction)
        };
      })
    });
  });

  function subjectBrief(userId) {
    if (!userId) return null;
    const user = db.prepare('SELECT * FROM users WHERE id = ?').get(userId);
    if (!user) return null;
    const sanction = activeSanctionOf(user.id);
    return {
      id: user.id,
      nickname: user.nickname,
      joinedAt: user.created_at,
      status: sanction ? sanction.type : 'normal',
      sanction: sanctionView(sanction),
      // 默认只给占位：没有工单就不返回私密值，读取动作本身要留审计
      sensitive: { health: '需绑定工单后调阅', address: '需绑定工单后调阅' }
    };
  }

  router.add('GET', '/api/ops/accounts/:id', async (ctx) => {
    requireStaff(ctx.req);
    const user = db.prepare('SELECT * FROM users WHERE id = ?').get(ctx.params.id);
    if (!user) throw new HttpError(404, 'USER_NOT_FOUND', '用户不存在');
    const cases = db.prepare('SELECT * FROM ops_cases WHERE subject_id = ? ORDER BY created_at DESC LIMIT 10').all(user.id);
    sendJson(ctx.res, 200, {
      account: subjectBrief(user.id),
      pets: db.prepare('SELECT id, name FROM pets WHERE owner_id = ? AND deleted_at IS NULL').all(user.id),
      cases: cases.map(caseView),
      counts: {
        posts: db.prepare("SELECT COUNT(*) AS c FROM content_items WHERE author_id = ? AND kind = 'post' AND deleted_at IS NULL").get(user.id).c,
        reportsAgainst: db.prepare('SELECT COUNT(*) AS c FROM reports WHERE target_id IN (SELECT id FROM content_items WHERE author_id = ?)').get(user.id).c
      }
    });
  });

  /** 没有绑定工单时的调阅尝试：一律拒绝并留审计，用于证明「无工单不能调阅」 */
  router.add('GET', '/api/ops/accounts/:id/sensitive', async (ctx) => {
    const { staff } = requireStaff(ctx.req);
    const field = ctx.query.get('field') || 'health';
    const user = db.prepare('SELECT id FROM users WHERE id = ?').get(ctx.params.id);
    if (!user) throw new HttpError(404, 'USER_NOT_FOUND', '用户不存在');
    logAccess(staff, {
      caseId: null,
      subjectType: 'user',
      subjectId: user.id,
      field,
      purpose: '账号页直接调阅',
      result: 'denied',
      reason: 'NO_CASE'
    });
    throw new HttpError(403, 'CASE_REQUIRED', '请先在工单内认领后再调阅');
  });

  router.add('POST', '/api/ops/users/:id/sanctions', async (ctx) => {
    const { user, staff } = requireStaff(ctx.req);
    const body = await readBody(ctx.req);
    const targetId = ctx.params.id;
    const target = db.prepare('SELECT * FROM users WHERE id = ?').get(targetId);
    if (!target) throw new HttpError(404, 'USER_NOT_FOUND', '用户不存在');
    if (staffOf(targetId)) throw new HttpError(400, 'TARGET_IS_STAFF', '不能处置运营账号');

    const type = body.type;
    if (!['warn', 'restrict', 'mute', 'ban'].includes(type)) {
      throw new HttpError(400, 'VALIDATION_FAILED', '处置类型不正确', { type: '请选择处置方式' });
    }
    const reason = typeof body.reason === 'string' ? body.reason.trim() : '';
    if (Array.from(reason).length < REASON_MIN) {
      throw new HttpError(400, 'VALIDATION_FAILED', '请填写处置理由', { reason: `至少 ${REASON_MIN} 个字` });
    }
    if (type === 'ban') requireAdmin(staff);

    const caseId = typeof body.caseId === 'string' && body.caseId ? body.caseId : null;
    if (caseId) caseOrThrow(caseId);
    const days = type === 'restrict' ? Math.min(Math.max(Number(body.days) || 7, 1), 30) : 0;
    const result = applySanction({ userId: targetId, type, reason, actorId: user.id, caseId, days });

    notifySafe({
      recipientId: targetId,
      type: 'account_sanction',
      relatedType: 'user',
      relatedId: targetId,
      payload: { caseId, sanction: type },
      dedupeKey: `sanction:${targetId}:${nowMs()}`
    });
    audit(user.id, 'sanction', {
      caseId,
      targetType: 'user',
      targetId,
      detail: `${type}${result.expiresAt ? ` 至 ${result.expiresAt}` : ''}：${reason}`
    });
    sendJson(ctx.res, 200, { ok: true, sanction: { type, expiresAt: result.expiresAt } });
  });

  router.add('POST', '/api/ops/users/:id/sanctions/lift', async (ctx) => {
    const { user } = requireStaff(ctx.req);
    const body = await readBody(ctx.req);
    const targetId = ctx.params.id;
    const reason = typeof body.reason === 'string' ? body.reason.trim() : '';
    if (Array.from(reason).length < REASON_MIN) {
      throw new HttpError(400, 'VALIDATION_FAILED', '请填写解除理由', { reason: `至少 ${REASON_MIN} 个字` });
    }
    const active = db.prepare('SELECT * FROM sanctions WHERE user_id = ? AND lifted_at IS NULL ORDER BY created_at DESC LIMIT 1').get(targetId);
    if (!active) throw new HttpError(404, 'NO_SANCTION', '没有生效中的处置');
    const info = db.prepare('UPDATE sanctions SET lifted_at = ?, lifted_by = ? WHERE id = ? AND lifted_at IS NULL')
      .run(nowIso(), user.id, active.id);
    if (Number(info.changes || 0) !== 1) throw new HttpError(409, 'SANCTION_CHANGED', '处置状态已变化，请刷新');
    audit(user.id, 'sanction_lift', { targetType: 'user', targetId, detail: reason });
    notifySafe({
      recipientId: targetId,
      type: 'account_sanction',
      relatedType: 'user',
      relatedId: targetId,
      payload: { sanction: 'lifted' },
      dedupeKey: `sanction:${targetId}:lifted:${active.id}`
    });
    sendJson(ctx.res, 200, { ok: true, lifted: active.id });
  });

  /* --------------------------- 敏感字段调阅 --------------------------- */

  function logAccess(staff, { caseId, subjectType, subjectId, field, purpose, result, reason }) {
    db.prepare(
      `INSERT INTO ops_access_log (id, actor_id, case_id, subject_type, subject_id, field, purpose, result, reason, at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(`al_${crypto.randomBytes(6).toString('hex')}`, staff.user_id, caseId || null, subjectType, subjectId, field, limitText(purpose, 120), result, reason || null, nowIso());
  }

  /** 拒绝也要落审计：工单缺失、未认领、已结束、字段不匹配都记 deny */
  router.add('GET', '/api/ops/cases/:id/subject', async (ctx) => {
    const { staff } = requireStaff(ctx.req);
    const caseRow = caseOrThrow(ctx.params.id);
    const field = ctx.query.get('field') || '';
    const petId = ctx.query.get('petId') || '';
    const orderId = ctx.query.get('orderId') || '';
    const subjectId = caseRow.subject_id || '';
    const subjectType = field === 'health' ? 'pet' : 'order';
    const targetId = field === 'health' ? petId : orderId;
    const purpose = caseRow.title;

    const deny = (reason, message, status = 403) => {
      logAccess(staff, { caseId: caseRow.id, subjectType, subjectId: targetId || subjectId, field: field || 'unknown', purpose, result: 'denied', reason });
      throw new HttpError(status, reason, message);
    };

    if (!['health', 'address'].includes(field)) deny('FIELD_UNKNOWN', '不支持的字段', 400);
    if (!config.opsSensitiveAccess) deny('OPS_NOT_OPEN', '数据分类未签核，敏感字段访问未开放');
    if (caseRow.status !== 'open') deny('CASE_CLOSED', '工单已结束，授权已失效');
    // 角色本身不构成调阅授权：管理员同样要先认领；改派后原指派者立即失去权限
    if (caseRow.assignee_id !== staff.user_id) {
      deny(
        'CASE_NOT_ASSIGNED',
        caseRow.assignee_id ? `该工单已由 ${staffName(caseRow.assignee_id)} 认领，需管理员改派` : '请先认领工单再调阅'
      );
    }
    if (field === 'health') {
      // 健康资料只在「本工单确有照护核实需要，且能从服务端关联到具体订单与本单宠物」时放行。
      // 宠物属于当事人、经办人已认领，都不构成授权：普通举报/评价申诉即使认领也不可查健康。
      if (!CARE_KINDS.includes(caseRow.kind)) {
        deny('NO_CARE_LINK', '本工单不涉及照护核实，健康资料不可调阅');
      }
      // 关联必须来自工单自身（ref_id 即订单），不能由调用方随便指定一单
      if (!orderId || orderId !== caseRow.ref_id) {
        deny('SCOPE_MISMATCH', '健康资料只能按本工单对应的订单调阅');
      }
      const care = db.prepare('SELECT * FROM requests WHERE id = ?').get(orderId);
      if (!care) deny('CARE_LINK_MISSING', '工单对应的订单不存在，无法确认照护关系');
      if (!CARE_STATUSES.includes(care.status)) {
        deny('CARE_NOT_STARTED', '订单尚未进入履约，无法确认照护核实需要');
      }
      if (!petId || care.pet_id !== petId) deny('SUBJECT_MISMATCH', '该宠物不在本工单订单内');
      const pet = db.prepare('SELECT * FROM pets WHERE id = ?').get(petId);
      if (!pet || pet.deleted_at || pet.owner_id !== care.owner_id) {
        deny('SUBJECT_MISMATCH', '工单与调阅对象不匹配');
      }
      // 必要字段只有过敏史：照护安全判定需要它，疫苗与驱虫日期与本次履约无关，不下发
      const health = db.prepare('SELECT allergy_history FROM pet_health WHERE pet_id = ?').get(petId) || {};
      logAccess(staff, { caseId: caseRow.id, subjectType, subjectId: petId, field, purpose, result: 'allowed' });
      sendJson(ctx.res, 200, {
        field,
        petId,
        fields: NECESSARY_HEALTH_FIELDS,
        value: { allergyHistory: health.allergy_history || '' },
        necessity: '仅过敏史随本单履约核实下发；疫苗、驱虫等其余健康字段不在调阅范围',
        purpose,
        auditLogged: true
      });
      return;
    }

    // 地址只在「本工单就是这单的争议/异常」时成立：举报工单不能借道查订单地址
    const aboutThisOrder = ['dispute', 'abnormal_order'].includes(caseRow.kind) && caseRow.ref_id === orderId;
    if (!aboutThisOrder) deny('SCOPE_MISMATCH', '本工单事项与该订单无关，不能调阅地址');
    const order = orderId ? db.prepare('SELECT * FROM requests WHERE id = ?').get(orderId) : null;
    if (!order || (order.owner_id !== subjectId && db.prepare('SELECT provider_id FROM orders WHERE id = ?').get(orderId)?.provider_id !== subjectId)) {
      deny('SUBJECT_MISMATCH', '工单与调阅对象不匹配');
    }
    logAccess(staff, { caseId: caseRow.id, subjectType, subjectId: orderId, field, purpose, result: 'allowed' });
    sendJson(ctx.res, 200, {
      field,
      orderId,
      // 地址经保险箱加密，后台只给模糊区域与用户填写的小区；门牌解密不在本轮范围
      value: { district: order.district || '', areaText: order.area_text || '', sealed: true },
      purpose,
      auditLogged: true
    });
  });

  /* ---------------------------- 规则版本 ---------------------------- */

  function seedRules() {
    if (db.prepare('SELECT 1 AS x FROM rule_versions').get()) return;
    SEED_VERSIONS.forEach((v, index) => {
      const id = `rv_${crypto.randomBytes(5).toString('hex')}`;
      // 生效时间按版本顺序倒排，保证「当前版本」不依赖随机 id
      const effectiveAt = new Date(nowMs() - (SEED_VERSIONS.length - 1 - index) * DAY_MS).toISOString();
      db.prepare('INSERT INTO rule_versions (id, version, effective_at, published_by, changes, created_at) VALUES (?, ?, ?, ?, ?, ?)')
        .run(id, v.version, effectiveAt, '平台运营', v.changes, effectiveAt);
      for (const r of SEED_RULES) {
        db.prepare('INSERT INTO rule_items (id, version_id, rule_no, label, level, action) VALUES (?, ?, ?, ?, ?, ?)')
          .run(`ri_${crypto.randomBytes(5).toString('hex')}`, id, r.no, r.label, r.level, r.action);
      }
    });
  }
  seedRules();

  function latestVersion() {
    return db.prepare('SELECT * FROM rule_versions ORDER BY effective_at DESC, version DESC LIMIT 1').get();
  }

  function versionView(row) {
    const from = new Date(nowMs() - RULE_WINDOW_MS).toISOString();
    const items = db.prepare('SELECT * FROM rule_items WHERE version_id = ? ORDER BY rule_no ASC').all(row.id)
      .map((r) => ({
        ruleNo: r.rule_no,
        label: r.label,
        level: r.level,
        action: r.action,
        hits30d: db.prepare('SELECT COUNT(*) AS c FROM content_items WHERE block_reason = ? AND created_at >= ?').get(r.label, from).c
      }));
    return {
      version: row.version,
      effectiveAt: row.effective_at,
      publisher: row.published_by,
      changes: row.changes,
      items
    };
  }

  router.add('GET', '/api/ops/rules', async (ctx) => {
    requireStaff(ctx.req);
    const versions = db.prepare('SELECT * FROM rule_versions ORDER BY effective_at DESC, version DESC').all();
    sendJson(ctx.res, 200, {
      current: versions.length ? versionView(versions[0]) : null,
      history: versions.map((v) => ({ version: v.version, effectiveAt: v.effective_at, publisher: v.published_by, changes: v.changes })),
      note: '规则只增不改；命中数按近 30 天统计，仅作观察'
    });
  });

  router.add('POST', '/api/ops/rules/versions', async (ctx) => {
    const { user, staff } = requireStaff(ctx.req);
    requireAdmin(staff);
    const body = await readBody(ctx.req);
    const changes = typeof body.changes === 'string' ? body.changes.trim() : '';
    if (Array.from(changes).length < REASON_MIN) {
      throw new HttpError(400, 'VALIDATION_FAILED', '请填写本次变更说明', { changes: `至少 ${REASON_MIN} 个字` });
    }
    const current = latestVersion();
    const [major, minor] = (current ? current.version.replace(/^v/, '') : '1.0').split('.').map(Number);
    const version = `v${major}.${minor + 1}`;
    const id = `rv_${crypto.randomBytes(5).toString('hex')}`;
    db.prepare('INSERT INTO rule_versions (id, version, effective_at, published_by, changes, created_at) VALUES (?, ?, ?, ?, ?, ?)')
      .run(id, version, nowIso(), staff.name, changes, nowIso());
    const items = current ? db.prepare('SELECT * FROM rule_items WHERE version_id = ?').all(current.id) : [];
    for (const r of items) {
      db.prepare('INSERT INTO rule_items (id, version_id, rule_no, label, level, action) VALUES (?, ?, ?, ?, ?, ?)')
        .run(`ri_${crypto.randomBytes(5).toString('hex')}`, id, r.rule_no, r.label, r.level, r.action);
    }
    audit(user.id, 'rule_publish', { targetType: 'rule', targetId: id, detail: `${version}：${changes}` });
    sendJson(ctx.res, 201, { current: versionView(db.prepare('SELECT * FROM rule_versions WHERE id = ?').get(id)) });
  });

  /* ---------------------------- 异常订单 ---------------------------- */

  /** 已确认、预约开始 24 小时后仍无状态变化：进运营异常队列，只记录不判定违约 */
  function sweepAbnormalOrders() {
    const cutoff = new Date(nowMs() - DAY_MS).toISOString();
    const rows = db.prepare(
      `SELECT r.* FROM requests r
        WHERE r.status = 'confirmed' AND r.start_at <> '' AND r.start_at <= ?
          AND NOT EXISTS (SELECT 1 FROM ops_cases c WHERE c.kind = 'abnormal_order' AND c.ref_id = r.id)`
    ).all(cutoff);

    let created = 0;
    for (const row of rows) {
      const made = ensureCase({
        kind: 'abnormal_order',
        refId: row.id,
        subjectId: row.owner_id,
        title: '异常订单 · 开始后 24 小时无状态更新',
        priority: 'high'
      });
      if (!made.created) continue;
      created += 1;
      for (const userId of partiesOf(row.id)) {
        notifySafe({
          recipientId: userId,
          type: 'dispute_recorded',
          relatedType: 'order',
          relatedId: row.id,
          payload: { caseId: made.row.id, orderId: row.id, action: 'abnormal_open' },
          dedupeKey: `case:${made.row.id}:open:${userId}`
        });
      }
      caseEvent(made.row.id, null, 'auto', '开始后 24 小时无状态更新');
    }
    return created;
  }

  /* ------------------------------ 审计 ------------------------------ */

  router.add('GET', '/api/ops/audit', async (ctx) => {
    requireStaff(ctx.req);
    const tab = ctx.query.get('tab') === 'actions' ? 'actions' : 'access';
    const limit = Math.min(Math.max(Number(ctx.query.get('limit')) || 30, 1), 100);
    if (tab === 'access') {
      const rows = db.prepare('SELECT * FROM ops_access_log ORDER BY at DESC, id DESC LIMIT ?').all(limit + 1);
      sendJson(ctx.res, 200, {
        tab,
        items: rows.slice(0, limit).map((r) => ({
          id: r.id,
          operator: staffName(r.actor_id),
          caseId: r.case_id,
          subjectType: r.subject_type,
          subjectId: r.subject_id,
          field: r.field,
          purpose: r.purpose,
          result: r.result,
          reason: r.reason,
          at: r.at
        })),
        hasMore: rows.length > limit
      });
      return;
    }
    const rows = db.prepare('SELECT * FROM ops_audit_log ORDER BY at DESC, id DESC LIMIT ?').all(limit + 1);
    sendJson(ctx.res, 200, {
      tab,
      items: rows.slice(0, limit).map((r) => ({
        id: r.id,
        operator: staffName(r.actor_id),
        action: r.action,
        caseId: r.case_id,
        targetType: r.target_type,
        targetId: r.target_id,
        result: r.result,
        detail: r.detail,
        at: r.at
      })),
      hasMore: rows.length > limit
    });
  });

  return {
    ensureCase,
    caseFromReport,
    caseFromAppeal,
    sweepAbnormalOrders,
    activeSanctionOf,
    staffOf,
    createStaffAccount: createStaff,
    ACTIONS,
    KINDS
  };
}

module.exports = { registerOps, createStaffAccount, hashPassword, KINDS, ACTIONS, OPS_MEMBERS_DDL };
