'use strict';

/**
 * DEV06 · 履约状态、协商取消、互评与信用（#6）
 *
 * 只做信息撮合：不实现支付、担保、轨迹追踪。
 * 状态与访问口径见 `order-state.js` 与 `docs/订单状态与访问权限规则.md`。
 *
 * 关键口径：
 *  - 订单主键 = 需求主键；状态只写 requests.status，orders 表仅做照护摘要镜像；
 *  - 取消/完成申请不改状态，对方同意后才进入终态；拒绝后可在协商中重新发起；
 *  - 完成申请 24 小时无异议自动完成（惰性判定，不依赖定时任务）；
 *  - 每单每方向 1 条评价，7 天窗口，双盲到双方提交或窗口结束；
 *  - 取消单评价单独口径，不计入完成率与履约好评率；
 *  - 信用指标只展示、不影响需求列表与申请排序。
 */

const crypto = require('node:crypto');
const { HttpError, sendJson, readBody } = require('./http');
const { authenticate } = require('./auth');
const {
  STATUS,
  labelOf,
  isActive,
  isTerminal,
  canTransition,
  evaluateReviewWindow,
  isReviewPublic,
  syncOrderMirror,
  REVIEW_WINDOW_MS,
  AUTO_COMPLETE_MS,
  DAY_MS
} = require('./order-state');

const SERVICE_LABELS = { dog_walking: '遛狗', cat_feeding: '上门喂食' };

/** 信用窗口：Asia/Shanghai 近 90 个自然日（含今天） */
const TZ_OFFSET_MS = 8 * 60 * 60 * 1000;
const CREDIT_WINDOW_DAYS = 90;

const DIMENSIONS = {
  owner_to_provider: [
    { key: 'punctuality', label: '守时' },
    { key: 'communication', label: '沟通' },
    { key: 'execution', label: '照护执行' }
  ],
  provider_to_owner: [
    { key: 'description', label: '需求描述' },
    { key: 'communication', label: '沟通' },
    { key: 'cooperation', label: '现场配合' }
  ]
};

const TAGS = [
  '准时', '沟通顺畅', '照护细心', '需求清楚', '交接顺利', '响应及时',
  '迟到', '沟通不畅', '描述不清', '临时改约'
];

const SCHEMA = `
CREATE TABLE IF NOT EXISTS order_flows (
  order_id                TEXT PRIMARY KEY,
  cancel_requester_id     TEXT,
  cancel_reason           TEXT NOT NULL DEFAULT '',
  cancel_requested_at     TEXT,
  cancel_refused_at       TEXT,
  cancel_refused_by       TEXT,
  cancel_agreed_by        TEXT,
  cancel_agreed_at        TEXT,
  completion_requester_id TEXT,
  completion_requested_at TEXT,
  completion_confirmed_by TEXT,
  completion_confirmed_at TEXT,
  objection_reason        TEXT NOT NULL DEFAULT '',
  objected_at             TEXT,
  expire_at               TEXT,
  updated_at              TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS order_events (
  id         TEXT PRIMARY KEY,
  order_id   TEXT NOT NULL,
  type       TEXT NOT NULL,
  actor_id   TEXT,
  idem_key   TEXT,
  payload    TEXT NOT NULL DEFAULT '{}',
  created_at TEXT NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_order_event_idem
  ON order_events(order_id, idem_key) WHERE idem_key IS NOT NULL;

CREATE TABLE IF NOT EXISTS order_reviews (
  id            TEXT PRIMARY KEY,
  order_id      TEXT NOT NULL,
  reviewer_id   TEXT NOT NULL,
  reviewee_id   TEXT NOT NULL,
  direction     TEXT NOT NULL,
  outcome       TEXT NOT NULL,
  scores        TEXT NOT NULL DEFAULT '{}',
  overall       REAL NOT NULL,
  text          TEXT NOT NULL DEFAULT '',
  tags          TEXT NOT NULL DEFAULT '[]',
  status        TEXT NOT NULL DEFAULT 'published',
  appeal_status TEXT NOT NULL DEFAULT 'none',
  created_at    TEXT NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_review_once ON order_reviews(order_id, reviewer_id);

CREATE TABLE IF NOT EXISTS review_appeals (
  id          TEXT PRIMARY KEY,
  review_id   TEXT NOT NULL,
  appellant_id TEXT NOT NULL,
  reason      TEXT NOT NULL,
  status      TEXT NOT NULL DEFAULT 'submitted',
  created_at  TEXT NOT NULL,
  resolved_at TEXT,
  resolution  TEXT
);
CREATE INDEX IF NOT EXISTS idx_appeal_review ON review_appeals(review_id);
`;

function round1(n) {
  return Math.round(n * 10) / 10;
}

function registerFulfillment(router, { db, tx, config, nowMs, nowIso, notifications, ops, safety }) {
  db.exec(SCHEMA);

  function hasTable(name) {
    return Boolean(db.prepare("SELECT 1 AS x FROM sqlite_master WHERE type='table' AND name = ?").get(name));
  }

  function ensureColumn(table, column, ddl) {
    const cols = db.prepare(`PRAGMA table_info(${table})`).all().map((c) => c.name);
    if (!cols.includes(column)) db.exec(`ALTER TABLE ${table} ADD COLUMN ${ddl}`);
  }

  ensureColumn('requests', 'terminal_at', 'terminal_at TEXT');
  ensureColumn('requests', 'in_progress_at', 'in_progress_at TEXT');

  db.exec('CREATE INDEX IF NOT EXISTS idx_req_status_start ON requests(status, start_at)');
  db.exec('CREATE INDEX IF NOT EXISTS idx_req_provider ON requests(selected_provider_id, status)');

  /* ---------------------------- 读模型 ---------------------------- */

  function loadOrder(id) {
    const row = db.prepare('SELECT * FROM requests WHERE id = ?').get(id);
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
    if (!role) throw new HttpError(403, 'FORBIDDEN', '无法访问该订单');
    return role;
  }

  function userBrief(id) {
    if (!id) return null;
    const u = db.prepare('SELECT id, nickname, avatar_url FROM users WHERE id = ?').get(id);
    return u ? { id: u.id, nickname: u.nickname, avatarUrl: u.avatar_url || '' } : { id, nickname: '邻居', avatarUrl: '' };
  }

  function flowOf(orderId) {
    return db.prepare('SELECT * FROM order_flows WHERE order_id = ?').get(orderId) || null;
  }

  function ensureFlow(orderId) {
    const row = flowOf(orderId);
    if (row) return row;
    db.prepare(
      `INSERT INTO order_flows (order_id, updated_at) VALUES (?, ?)`
    ).run(orderId, nowIso());
    return flowOf(orderId);
  }

  function recordEvent(orderId, type, actorId, idemKey, payload) {
    db.prepare(
      `INSERT INTO order_events (id, order_id, type, actor_id, idem_key, payload, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)`
    ).run(
      `oe_${crypto.randomBytes(6).toString('hex')}`,
      orderId,
      type,
      actorId || null,
      idemKey || null,
      JSON.stringify(payload || {}),
      nowIso()
    );
  }

  function idemKeyOf(body, suffix) {
    const raw = body && typeof body.idemKey === 'string' ? body.idemKey.trim() : '';
    return raw ? `${suffix}:${raw.slice(0, 64)}` : null;
  }

  /**
   * 站内消息写入。dedupeKey 保证「同一次状态变化」重复处理时不产生第二条通知
   * （时限任务在访问时惰性执行，同一秒内多次访问也不能重复打扰）。
   */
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

  function priceLabel(cents) {
    if (cents === null || cents === undefined) return '';
    return String(cents / 100);
  }

  /* ------------------------- 终态写入与镜像 ------------------------- */

  /**
   * 进入终态：状态 + terminal_at 一次写完，并同步 orders 镜像（照护摘要 24h 依据）。
   * 条件更新保证只有一个请求真正完成终态迁移。
   */
  function enterTerminal(orderId, status, fromStatus) {
    const at = nowIso();
    const info = db.prepare(
      `UPDATE requests
          SET status = ?, terminal_at = COALESCE(terminal_at, ?), version = version + 1, updated_at = ?
        WHERE id = ? AND status = ?`
    ).run(status, at, at, orderId, fromStatus);
    if (Number(info.changes || 0) !== 1) {
      throw new HttpError(409, 'ORDER_STATE_CHANGED', '订单状态已变化，请刷新后重试');
    }
    const row = loadOrder(orderId);
    syncOrderMirror(db, row, at);
    return row;
  }

  /* --------------------------- 惰性到期 --------------------------- */

  /**
   * 到期失效与 24 小时自动完成：进入接口时判定，不依赖外部定时器。
   * @returns {{expired:number, completed:number}}
   */
  function sweepOrderTimeouts() {
    const now = nowMs();
    let expired = 0;
    let completed = 0;

    const overdue = db.prepare(
      "SELECT * FROM requests WHERE status = 'open' AND start_at <> '' AND start_at <= ?"
    ).all(new Date(now).toISOString());

    for (const row of overdue) {
      const at = nowIso();
      const info = db.prepare(
        `UPDATE requests
            SET status = 'expired', terminal_at = COALESCE(terminal_at, ?), version = version + 1, updated_at = ?
          WHERE id = ? AND status = 'open'`
      ).run(at, at, row.id);
      if (Number(info.changes || 0) !== 1) continue;
      expired += 1;
      const fresh = loadOrder(row.id);
      syncOrderMirror(db, fresh, at);
      ensureFlow(row.id);
      db.prepare('UPDATE order_flows SET expire_at = ?, updated_at = ? WHERE order_id = ?').run(at, at, row.id);
      notify(row.owner_id, 'order_expired', row.id, { orderId: row.id, requestId: row.id }, `order:${row.id}:expired`);
      const apps = db.prepare(
        "SELECT DISTINCT applicant_id FROM request_apps WHERE request_id = ? AND status IN ('pending','selected','not_selected')"
      ).all(row.id);
      for (const app of apps) notify(app.applicant_id, 'order_expired', row.id, { orderId: row.id, requestId: row.id }, `order:${row.id}:expired:${app.applicant_id}`);
      recordEvent(row.id, 'expired', null, null, { reason: 'start_at_passed' });
    }

    const pending = db.prepare(
      "SELECT f.* FROM order_flows f JOIN requests r ON r.id = f.order_id WHERE r.status IN ('confirmed','in_progress') AND f.completion_requested_at IS NOT NULL"
    ).all();
    for (const flow of pending) {
      const requested = Date.parse(flow.completion_requested_at);
      if (!Number.isFinite(requested) || now < requested + AUTO_COMPLETE_MS) continue;
      const row = loadOrder(flow.order_id);
      if (!isActive(row.status)) continue;
      const at = nowIso();
      const info = db.prepare(
        `UPDATE requests
            SET status = 'completed', terminal_at = COALESCE(terminal_at, ?), version = version + 1, updated_at = ?
          WHERE id = ? AND status IN ('confirmed','in_progress')`
      ).run(at, at, row.id);
      if (Number(info.changes || 0) !== 1) continue;
      completed += 1;
      const fresh = loadOrder(row.id);
      syncOrderMirror(db, fresh, at);
      db.prepare(
        `UPDATE order_flows SET completion_confirmed_by = NULL, completion_confirmed_at = ?, updated_at = ? WHERE order_id = ?`
      ).run(at, at, row.id);
      recordEvent(row.id, 'completed_auto', null, null, { hours: 24 });
      notify(fresh.owner_id, 'order_completed', row.id, { orderId: row.id, auto: true }, `order:${row.id}:completed:${fresh.owner_id}`);
      if (fresh.selected_provider_id) notify(fresh.selected_provider_id, 'order_completed', row.id, { orderId: row.id, auto: true }, `order:${row.id}:completed:${fresh.selected_provider_id}`);
    }

    return { expired, completed };
  }

  /* --------------------------- 订单详情 --------------------------- */

  function pendingCancel(flow, userId) {
    if (!flow || !flow.cancel_requester_id) return null;
    return {
      requesterId: flow.cancel_requester_id,
      requesterName: (userBrief(flow.cancel_requester_id) || {}).nickname || '对方',
      byMe: flow.cancel_requester_id === userId,
      reason: flow.cancel_reason,
      requestedAt: flow.cancel_requested_at,
      refusedAt: flow.cancel_refused_at || null
    };
  }

  function pendingCompletion(flow, userId) {
    if (!flow || !flow.completion_requester_id) return null;
    return {
      requesterId: flow.completion_requester_id,
      requesterName: (userBrief(flow.completion_requester_id) || {}).nickname || '对方',
      byMe: flow.completion_requester_id === userId,
      requestedAt: flow.completion_requested_at,
      objectedAt: flow.objected_at || null,
      objectionReason: flow.objection_reason || ''
    };
  }

  function reviewState(row, userId) {
    const win = evaluateReviewWindow({ status: row.status, terminalAt: row.terminal_at, nowMs: nowMs() });
    const reviews = db.prepare('SELECT * FROM order_reviews WHERE order_id = ?').all(row.id);
    const mine = reviews.find((r) => r.reviewer_id === userId) || null;
    const peer = reviews.find((r) => r.reviewer_id !== userId) || null;
    const both = Boolean(mine && peer);
    const now = nowMs();
    const deadline = win.deadline ? Date.parse(win.deadline) : null;
    const windowClosed = !win.open && Boolean(deadline && now >= deadline);
    return {
      open: win.open && !mine,
      code: mine ? 'SUBMITTED' : win.code,
      deadline: win.deadline,
      mySubmitted: Boolean(mine),
      peerSubmitted: Boolean(peer),
      peerVisible: Boolean(peer && isReviewPublic({ bothSubmitted: both, windowClosed })),
      outcome: row.status === STATUS.CANCELLED ? 'cancelled' : row.status === STATUS.COMPLETED ? 'completed' : null
    };
  }

  function orderView(row, userId) {
    const role = roleOf(row, userId);
    const flow = flowOf(row.id);
    const active = isActive(row.status);
    const cancel = pendingCancel(flow, userId);
    const completion = pendingCompletion(flow, userId);
    const canCancel = active && !cancel;
    const canConsent = Boolean(cancel && !cancel.byMe);
    const canRefuse = Boolean(cancel && !cancel.byMe);
    const canComplete = active && !completion;
    const canConfirm = Boolean(completion && !completion.byMe);
    const canObject = Boolean(completion && !completion.byMe);
    const review = reviewState(row, userId);

    return {
      id: row.id,
      status: row.status,
      statusLabel: labelOf(row.status),
      terminal: isTerminal(row.status),
      terminalAt: row.terminal_at || null,
      serviceType: row.service_type,
      serviceLabel: SERVICE_LABELS[row.service_type] || row.service_type,
      serviceDate: row.service_date || '',
      startAt: row.start_at || '',
      endAt: row.end_at || '',
      district: row.district || '',
      areaText: row.area_text || '',
      price: priceLabel(row.price_cents),
      petName: row.pet_name || '',
      owner: userBrief(row.owner_id),
      provider: userBrief(row.selected_provider_id),
      viewer: role,
      flow: {
        startedAt: row.in_progress_at || null,
        cancel,
        cancelRefusedAt: flow ? flow.cancel_refused_at || null : null,
        objection: flow && flow.objected_at
          ? { reason: flow.objection_reason || '', at: flow.objected_at }
          : null,
        completion,
        canStart: row.status === STATUS.CONFIRMED && !cancel,
        canCancel,
        canConsent,
        canRefuse,
        canComplete,
        canConfirm,
        canObject
      },
      review,
      rules: {
        readOnly: isTerminal(row.status),
        note: isTerminal(row.status)
          ? '订单已结束：会话只读，详细地址已关闭，健康摘要按规则到期。'
          : '平台只做信息撮合：费用与交接请线下完成，勿在会话中发送支付凭证。'
      }
    };
  }

  router.add('GET', '/api/orders/:id', async (ctx) => {
    const { user } = authenticate(db, ctx.req);
    sweepOrderTimeouts();
    const row = loadOrder(ctx.params.id);
    assertParticipant(row, user.id);
    const fresh = db.prepare(
      `SELECT r.*, p.name AS pet_name FROM requests r LEFT JOIN pets p ON p.id = r.pet_id WHERE r.id = ?`
    ).get(row.id);
    syncOrderMirror(db, fresh, nowIso());
    sendJson(ctx.res, 200, { order: orderView(fresh, user.id) });
  });

  router.add('GET', '/api/my/orders', async (ctx) => {
    const { user } = authenticate(db, ctx.req);
    sweepOrderTimeouts();
    const rows = db.prepare(
      `SELECT r.*, p.name AS pet_name FROM requests r
         LEFT JOIN pets p ON p.id = r.pet_id
        WHERE r.owner_id = ? OR r.selected_provider_id = ?
        ORDER BY r.created_at DESC`
    ).all(user.id, user.id);

    sendJson(ctx.res, 200, {
      items: rows.map((r) => {
        const v = orderView(r, user.id);
        return {
          id: v.id,
          status: v.status,
          statusLabel: v.statusLabel,
          serviceLabel: v.serviceLabel,
          serviceDate: v.serviceDate,
          district: v.district,
          areaText: v.areaText,
          price: v.price,
          petName: v.petName,
          viewer: v.viewer,
          peer: v.viewer === 'owner' ? v.provider : v.owner,
          needsMyAction: Boolean(
            (v.flow.cancel && !v.flow.cancel.byMe) ||
            (v.flow.completion && !v.flow.completion.byMe) ||
            v.review.open
          ),
          reviewOpen: v.review.open
        };
      })
    });
  });

  /* ------------------------- 状态操作 ------------------------- */

  router.add('POST', '/api/orders/:id/start', async (ctx) => {
    const { user } = authenticate(db, ctx.req);
    const body = await readBody(ctx.req);
    const row = loadOrder(ctx.params.id);
    assertParticipant(row, user.id);

    const idemKey = idemKeyOf(body, 'start');
    if (idemKey) {
      const seen = db.prepare('SELECT * FROM order_events WHERE order_id = ? AND idem_key = ?').get(row.id, idemKey);
      if (seen) {
        const fresh = loadOrder(row.id);
        sendJson(ctx.res, 200, { order: orderView(fresh, user.id), replayed: true });
        return;
      }
    }

    tx(db, () => {
      const current = loadOrder(row.id);
      if (!canTransition('start', current.status)) {
        throw new HttpError(409, 'ORDER_STATE_CHANGED', '当前状态不能开始履约', { status: current.status });
      }
      const flow = ensureFlow(current.id);
      if (flow.cancel_requester_id) {
        throw new HttpError(409, 'CANCEL_PENDING', '取消协商中，暂不能开始履约');
      }
      const at = nowIso();
      db.prepare(
        `UPDATE requests SET status = 'in_progress', in_progress_at = ?, version = version + 1, updated_at = ?
          WHERE id = ? AND status = 'confirmed'`
      ).run(at, at, current.id);
      db.prepare('UPDATE order_flows SET updated_at = ? WHERE order_id = ?').run(at, current.id);
      syncOrderMirror(db, loadOrder(current.id), at);
      recordEvent(current.id, 'started', user.id, idemKey, {});
      const other = current.owner_id === user.id ? current.selected_provider_id : current.owner_id;
      notify(other, 'order_started', current.id, { orderId: current.id }, `order:${current.id}:started:${other}`);
    });

    ctx.track('request_state_change', {
      from_state: 'confirmed', to_state: 'in_progress',
      actor_role: row.owner_id === user.id ? 'owner' : 'provider'
    }, { userId: user.id, objectType: 'order', objectId: row.id });
    sendJson(ctx.res, 200, { order: orderView(loadOrder(row.id), user.id), replayed: false });
  });

  function requireActive(row, action) {
    if (!canTransition(action, row.status)) {
      throw new HttpError(409, 'ORDER_STATE_CHANGED', '当前状态不能执行该操作', { status: row.status });
    }
  }

  /* 申请完成 */
  router.add('POST', '/api/orders/:id/complete', async (ctx) => {
    const { user } = authenticate(db, ctx.req);
    const body = await readBody(ctx.req);
    const row = loadOrder(ctx.params.id);
    assertParticipant(row, user.id);
    const idemKey = idemKeyOf(body, 'complete');

    tx(db, () => {
      const current = loadOrder(row.id);
      requireActive(current, 'complete_request');
      const flow = ensureFlow(current.id);
      if (flow.completion_requester_id && flow.completion_requester_id !== user.id) {
        throw new HttpError(409, 'COMPLETION_ALREADY_REQUESTED', '对方已申请完成，请确认或提出异议');
      }
      if (flow.completion_requester_id === user.id) return;
      const at = nowIso();
      db.prepare(
        `UPDATE order_flows
            SET completion_requester_id = ?, completion_requested_at = ?, objection_reason = '', objected_at = NULL,
                completion_confirmed_by = NULL, completion_confirmed_at = NULL, updated_at = ?
          WHERE order_id = ?`
      ).run(user.id, at, at, current.id);
      recordEvent(current.id, 'completion_requested', user.id, idemKey, {});
      const other = current.owner_id === user.id ? current.selected_provider_id : current.owner_id;
      notify(other, 'completion_requested', current.id, { orderId: current.id }, `order:${current.id}:completion_requested:${other}`);
    });

    sendJson(ctx.res, 200, { order: orderView(loadOrder(row.id), user.id) });
  });

  /* 确认完成 */
  router.add('POST', '/api/orders/:id/complete/confirm', async (ctx) => {
    const { user } = authenticate(db, ctx.req);
    const body = await readBody(ctx.req);
    const row = loadOrder(ctx.params.id);
    assertParticipant(row, user.id);
    const idemKey = idemKeyOf(body, 'complete_confirm');

    const done = tx(db, () => {
      const current = loadOrder(row.id);
      requireActive(current, 'complete_confirm');
      const flow = ensureFlow(current.id);
      if (!flow.completion_requester_id) {
        throw new HttpError(409, 'COMPLETION_NOT_REQUESTED', '还没有人申请完成');
      }
      if (flow.completion_requester_id === user.id) {
        throw new HttpError(409, 'SELF_CONFIRM', '需要对方确认完成，不能自己确认');
      }
      const fresh = enterTerminal(current.id, STATUS.COMPLETED, current.status);
      db.prepare(
        `UPDATE order_flows SET completion_confirmed_by = ?, completion_confirmed_at = ?, updated_at = ? WHERE order_id = ?`
      ).run(user.id, nowIso(), nowIso(), current.id);
      recordEvent(current.id, 'completed', user.id, idemKey, { requesterId: flow.completion_requester_id });
      notify(fresh.owner_id, 'order_completed', current.id, { orderId: current.id }, `order:${current.id}:completed:${fresh.owner_id}`);
      if (fresh.selected_provider_id) notify(fresh.selected_provider_id, 'order_completed', current.id, { orderId: current.id }, `order:${current.id}:completed:${fresh.selected_provider_id}`);
      return fresh;
    });

    ctx.track('request_state_change', {
      from_state: 'in_progress', to_state: 'completed',
      actor_role: done.owner_id === user.id ? 'owner' : 'provider'
    }, { userId: user.id, objectType: 'order', objectId: done.id });
    sendJson(ctx.res, 200, { order: orderView(done, user.id) });
  });

  /* 完成异议 */
  router.add('POST', '/api/orders/:id/complete/object', async (ctx) => {
    const { user } = authenticate(db, ctx.req);
    const body = await readBody(ctx.req);
    const row = loadOrder(ctx.params.id);
    assertParticipant(row, user.id);

    const reason = typeof body.reason === 'string' ? body.reason.trim() : '';
    if (Array.from(reason).length < 2) {
      throw new HttpError(400, 'VALIDATION_FAILED', '请填写异议原因', { reason: '请填写异议原因' });
    }
    if (Array.from(reason).length > 300) {
      throw new HttpError(400, 'VALIDATION_FAILED', '异议原因最多 300 个字', { reason: '异议原因最多 300 个字' });
    }

    tx(db, () => {
      const current = loadOrder(row.id);
      requireActive(current, 'complete_request');
      const flow = ensureFlow(current.id);
      if (!flow.completion_requester_id) {
        throw new HttpError(409, 'COMPLETION_NOT_REQUESTED', '还没有人申请完成');
      }
      if (flow.completion_requester_id === user.id) {
        throw new HttpError(409, 'SELF_OBJECT', '不能对自己的完成申请提出异议');
      }
      const at = nowIso();
      // 保持原状态，记录异议；允许双方随后重新发起完成申请
      db.prepare(
        `UPDATE order_flows
            SET completion_requester_id = NULL, completion_requested_at = NULL,
                objection_reason = ?, objected_at = ?, updated_at = ?
          WHERE order_id = ?`
      ).run(reason, at, at, current.id);
      recordEvent(current.id, 'completion_objected', user.id, null, { reason });
      const other = current.owner_id === user.id ? current.selected_provider_id : current.owner_id;
      notify(other, 'completion_objected', current.id, { orderId: current.id }, `order:${current.id}:completion_objected:${other}`);
    });

    sendJson(ctx.res, 200, { order: orderView(loadOrder(row.id), user.id) });
  });

  /* 发起取消 */
  router.add('POST', '/api/orders/:id/cancel', async (ctx) => {
    const { user } = authenticate(db, ctx.req);
    const body = await readBody(ctx.req);
    const row = loadOrder(ctx.params.id);
    assertParticipant(row, user.id);

    const reason = typeof body.reason === 'string' ? body.reason.trim() : '';
    if (!reason) throw new HttpError(400, 'VALIDATION_FAILED', '请填写取消原因', { reason: '请填写取消原因' });
    if (Array.from(reason).length > 300) {
      throw new HttpError(400, 'VALIDATION_FAILED', '取消原因最多 300 个字', { reason: '取消原因最多 300 个字' });
    }
    const idemKey = idemKeyOf(body, 'cancel');

    tx(db, () => {
      const current = loadOrder(row.id);
      requireActive(current, 'cancel_request');
      const flow = ensureFlow(current.id);
      if (flow.cancel_requester_id && flow.cancel_requester_id !== user.id) {
        throw new HttpError(409, 'CANCEL_PENDING', '对方已发起取消，请同意或拒绝');
      }
      const at = nowIso();
      db.prepare(
        `UPDATE order_flows
            SET cancel_requester_id = ?, cancel_reason = ?, cancel_requested_at = ?,
                cancel_refused_at = NULL, cancel_refused_by = NULL, updated_at = ?
          WHERE order_id = ?`
      ).run(user.id, reason, at, at, current.id);
      recordEvent(current.id, 'cancel_requested', user.id, idemKey, { reason });
      const other = current.owner_id === user.id ? current.selected_provider_id : current.owner_id;
      notify(other, 'cancel_requested', current.id, { orderId: current.id });
    });

    sendJson(ctx.res, 200, { order: orderView(loadOrder(row.id), user.id) });
  });

  /* 同意取消 */
  router.add('POST', '/api/orders/:id/cancel/consent', async (ctx) => {
    const { user } = authenticate(db, ctx.req);
    const body = await readBody(ctx.req);
    const row = loadOrder(ctx.params.id);
    assertParticipant(row, user.id);
    const idemKey = idemKeyOf(body, 'cancel_consent');

    const done = tx(db, () => {
      const current = loadOrder(row.id);
      requireActive(current, 'cancel_consent');
      const flow = ensureFlow(current.id);
      if (!flow.cancel_requester_id) throw new HttpError(409, 'CANCEL_NOT_REQUESTED', '还没有人发起取消');
      if (flow.cancel_requester_id === user.id) {
        throw new HttpError(409, 'SELF_CONSENT', '需要对方同意取消，不能自己同意');
      }
      const fresh = enterTerminal(current.id, STATUS.CANCELLED, current.status);
      db.prepare(
        `UPDATE order_flows SET cancel_agreed_by = ?, cancel_agreed_at = ?, updated_at = ? WHERE order_id = ?`
      ).run(user.id, nowIso(), nowIso(), current.id);
      recordEvent(current.id, 'cancelled', user.id, idemKey, { requesterId: flow.cancel_requester_id });
      notify(fresh.owner_id, 'order_cancelled', current.id, { orderId: current.id }, `order:${current.id}:cancelled:${fresh.owner_id}`);
      if (fresh.selected_provider_id) notify(fresh.selected_provider_id, 'order_cancelled', current.id, { orderId: current.id }, `order:${current.id}:cancelled:${fresh.selected_provider_id}`);
      return fresh;
    });
    ctx.track('request_state_change', {
      from_state: row.status, to_state: 'cancelled',
      actor_role: row.owner_id === user.id ? 'owner' : 'provider',
      reason_code: 'mutual_consent'
    }, { userId: user.id, objectType: 'order', objectId: done.id });
    sendJson(ctx.res, 200, { order: orderView(done, user.id) });
  });

  /* 拒绝取消：原状态不变 */
  router.add('POST', '/api/orders/:id/cancel/refuse', async (ctx) => {
    const { user } = authenticate(db, ctx.req);
    const body = await readBody(ctx.req);
    const row = loadOrder(ctx.params.id);
    assertParticipant(row, user.id);

    tx(db, () => {
      const current = loadOrder(row.id);
      requireActive(current, 'cancel_refuse');
      const flow = ensureFlow(current.id);
      if (!flow.cancel_requester_id) throw new HttpError(409, 'CANCEL_NOT_REQUESTED', '还没有人发起取消');
      if (flow.cancel_requester_id === user.id) {
        throw new HttpError(409, 'SELF_REFUSE', '不能拒绝自己发起的取消');
      }
      const at = nowIso();
      // 保留状态与取消申请记录，写入拒绝时间；发起方可再次发起协商
      db.prepare(
        `UPDATE order_flows
            SET cancel_refused_at = ?, cancel_refused_by = ?, cancel_requester_id = NULL,
                cancel_requested_at = NULL, updated_at = ?
          WHERE order_id = ?`
      ).run(at, user.id, at, current.id);
      recordEvent(current.id, 'cancel_refused', user.id, null, {});
      const other = current.owner_id === user.id ? current.selected_provider_id : current.owner_id;
      notify(other, 'cancel_refused', current.id, { orderId: current.id });
    });

    sendJson(ctx.res, 200, { order: orderView(loadOrder(row.id), user.id) });
  });

  /* ----------------------------- 评价 ----------------------------- */

  function directionOf(row, userId) {
    return row.owner_id === userId ? 'owner_to_provider' : 'provider_to_owner';
  }

  function dimensionsOf(direction) {
    return DIMENSIONS[direction];
  }

  function validateReview(body, direction) {
    const fields = {};
    const scores = {};
    const allowed = dimensionsOf(direction).map((d) => d.key);
    const input = body.scores && typeof body.scores === 'object' ? body.scores : {};
    for (const key of allowed) {
      if (input[key] === undefined || input[key] === null || input[key] === '') continue;
      const n = Number(input[key]);
      if (!Number.isInteger(n) || n < 1 || n > 5) fields[key] = '评分为 1–5 星';
      else scores[key] = n;
    }
    if (!Object.keys(scores).length) fields.scores = '至少评一项';

    const text = typeof body.text === 'string' ? body.text.trim() : '';
    if (Array.from(text).length > 300) fields.text = '评价最多 300 个字';

    const tags = Array.isArray(body.tags) ? body.tags.filter((t) => typeof t === 'string') : [];
    if (tags.length > 5) fields.tags = '标签最多 5 个';
    if (tags.some((t) => !TAGS.includes(t))) fields.tags = '标签不在可选范围内';

    if (Object.keys(fields).length) return { fields };
    const values = Object.values(scores);
    return {
      fields: null,
      value: {
        scores,
        text,
        tags,
        overall: round1(values.reduce((a, b) => a + b, 0) / values.length)
      }
    };
  }

  router.add('POST', '/api/orders/:id/reviews', async (ctx) => {
    const { user } = authenticate(db, ctx.req);
    const body = await readBody(ctx.req);
    const row = loadOrder(ctx.params.id);
    assertParticipant(row, user.id);

    const win = evaluateReviewWindow({ status: row.status, terminalAt: row.terminal_at, nowMs: nowMs() });
    if (!win.open) {
      throw new HttpError(409, win.code, win.code === 'REVIEW_EXPIRED'
        ? '评价期已过，不能补评'
        : '当前订单还不能评价', { deadline: win.deadline });
    }

    const direction = directionOf(row, user.id);
    const parsed = validateReview(body, direction);
    if (parsed.fields) {
      throw new HttpError(400, 'VALIDATION_FAILED', '评价填写有误', parsed.fields);
    }

    const existing = db.prepare('SELECT * FROM order_reviews WHERE order_id = ? AND reviewer_id = ?')
      .get(row.id, user.id);
    if (existing) throw new HttpError(409, 'REVIEW_EXISTS', '已提交过评价，不能修改');

    if (parsed.value.text) {
      // 评价会公开在服务者主页，走与帖子同一条检测链；检测不可用时不写评价
      const verdict = await safety.checkText({ text: parsed.value.text, userId: user.id, kind: 'review' });
      if (verdict.blocked) {
        throw new HttpError(422, 'MODERATION_BLOCKED', '评价未通过审核', {
          reason: verdict.reason,
          text: `评价含${verdict.reason}内容`
        });
      }
    }

    const revieweeId = row.owner_id === user.id ? row.selected_provider_id : row.owner_id;
    const outcome = row.status === STATUS.CANCELLED ? 'cancelled' : 'completed';
    const id = `rv_${crypto.randomBytes(6).toString('hex')}`;

    tx(db, () => {
      db.prepare(
        `INSERT INTO order_reviews (id, order_id, reviewer_id, reviewee_id, direction, outcome, scores, overall, text, tags, status, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'published', ?)`
      ).run(
        id, row.id, user.id, revieweeId, direction, outcome,
        JSON.stringify(parsed.value.scores), parsed.value.overall,
        parsed.value.text, JSON.stringify(parsed.value.tags), nowIso()
      );
      recordEvent(row.id, 'review_submitted', user.id, null, { reviewId: id, outcome });
      notify(revieweeId, 'review_received', row.id, { orderId: row.id, reviewId: id }, `review:${id}:received`);
    });

    ctx.track('review_submit_success', {
      rating: parsed.value.overall,
      dimensions: Array.isArray(parsed.value.scores) ? parsed.value.scores.length : 0,
      cancelled: outcome === 'cancelled'
    }, { userId: user.id, objectType: 'order', objectId: row.id });
    sendJson(ctx.res, 201, { review: reviewView(db.prepare('SELECT * FROM order_reviews WHERE id = ?').get(id), user.id), reviewState: reviewState(row, user.id) });
  });

  const APPEAL_ACTION_LABELS = { hide_review: '隐藏评价内容，保留星级', uphold_review: '维持原评价' };

  /** 当事人回执：申诉状态 + 处置结果、理由、处理人与时间；未处理时只有状态 */
  function appealResultOf(reviewId) {
    const appeal = db.prepare('SELECT * FROM review_appeals WHERE review_id = ? ORDER BY created_at DESC LIMIT 1').get(reviewId);
    if (!appeal) return null;
    const caseRow = hasTable('ops_cases')
      ? db.prepare("SELECT * FROM ops_cases WHERE kind = 'appeal' AND ref_id = ?").get(appeal.id)
      : null;
    const decision = caseRow ? db.prepare('SELECT * FROM ops_decisions WHERE case_id = ?').get(caseRow.id) : null;
    if (!decision) return { status: 'submitted', submittedAt: appeal.created_at };
    const operator = db.prepare('SELECT name FROM ops_staff WHERE user_id = ?').get(decision.actor_id);
    return {
      status: 'resolved',
      action: decision.action,
      label: APPEAL_ACTION_LABELS[decision.action] || decision.action,
      reason: decision.reason,
      operator: operator ? operator.name : '',
      at: decision.created_at
    };
  }

  function reviewView(row, viewerId) {
    const scores = JSON.parse(row.scores || '{}');
    return {      id: row.id,
      orderId: row.order_id,
      direction: row.direction,
      outcome: row.outcome,
      reviewerId: row.reviewer_id,
      revieweeId: row.reviewee_id,
      mine: row.reviewer_id === viewerId,
      scores,
      overall: Number(row.overall),
      text: row.text,
      tags: JSON.parse(row.tags || '[]'),
      dimensions: dimensionsOf(row.direction).map((d) => ({
        key: d.key,
        label: d.label,
        score: scores[d.key] === undefined ? null : scores[d.key]
      })),
      appealStatus: row.appeal_status,
      appealResult: appealResultOf(row.id),
      canAppeal: row.reviewee_id === viewerId && row.appeal_status === 'none' &&
        nowMs() < Date.parse(row.created_at) + REVIEW_WINDOW_MS,
      createdAt: row.created_at
    };
  }

  router.add('GET', '/api/orders/:id/reviews', async (ctx) => {
    const { user } = authenticate(db, ctx.req);
    const row = loadOrder(ctx.params.id);
    assertParticipant(row, user.id);

    const reviews = db.prepare('SELECT * FROM order_reviews WHERE order_id = ?').all(row.id);
    const mine = reviews.find((r) => r.reviewer_id === user.id) || null;
    const peer = reviews.find((r) => r.reviewer_id !== user.id) || null;
    const win = evaluateReviewWindow({ status: row.status, terminalAt: row.terminal_at, nowMs: nowMs() });
    const deadline = win.deadline ? Date.parse(win.deadline) : null;
    const windowClosed = !win.open && Boolean(deadline && nowMs() >= deadline);
    const peerVisible = Boolean(peer && isReviewPublic({ bothSubmitted: Boolean(mine && peer), windowClosed }));

    sendJson(ctx.res, 200, {
      order: {
        id: row.id,
        status: row.status,
        statusLabel: labelOf(row.status),
        serviceLabel: SERVICE_LABELS[row.service_type] || row.service_type,
        serviceDate: row.service_date || '',
        petName: (db.prepare('SELECT name FROM pets WHERE id = ?').get(row.pet_id) || {}).name || ''
      },
      state: reviewState(row, user.id),
      mine: mine ? reviewView(mine, user.id) : null,
      peer: peerVisible ? reviewView(peer, user.id) : null,
      pendingReveal: Boolean(peer && !peerVisible),
      dimensions: DIMENSIONS[directionOf(row, user.id)],
      tags: TAGS,
      note: row.status === STATUS.CANCELLED
        ? '取消后评价单独统计，不计入履约完成率与好评率。'
        : '双方都提交或评价期结束后公开，避免先评影响后评。'
    });
  });

  router.add('POST', '/api/reviews/:id/appeal', async (ctx) => {
    const { user } = authenticate(db, ctx.req);
    const body = await readBody(ctx.req);
    const review = db.prepare('SELECT * FROM order_reviews WHERE id = ?').get(ctx.params.id);
    if (!review) throw new HttpError(404, 'REVIEW_NOT_FOUND', '评价不存在');
    if (review.reviewee_id !== user.id) throw new HttpError(403, 'FORBIDDEN', '只有被评价人可以申诉');

    const reason = typeof body.reason === 'string' ? body.reason.trim() : '';
    if (Array.from(reason).length < 5) {
      throw new HttpError(400, 'VALIDATION_FAILED', '请填写至少 5 个字的申诉说明', { reason: '请填写申诉说明' });
    }
    if (Array.from(reason).length > 300) {
      throw new HttpError(400, 'VALIDATION_FAILED', '申诉说明最多 300 个字', { reason: '申诉说明最多 300 个字' });
    }
    if (review.appeal_status !== 'none') {
      throw new HttpError(409, 'APPEAL_EXISTS', '该评价已提交过申诉');
    }

    const appealId = `ap_${crypto.randomBytes(6).toString('hex')}`;
    tx(db, () => {
      db.prepare(
        `INSERT INTO review_appeals (id, review_id, appellant_id, reason, created_at)
         VALUES (?, ?, ?, ?, ?)`
      ).run(appealId, review.id, user.id, reason, nowIso());
      db.prepare("UPDATE order_reviews SET appeal_status = 'submitted' WHERE id = ?").run(review.id);
      recordEvent(review.order_id, 'review_appealed', user.id, appealId, { reviewId: review.id });
    });

    // 进运营队列：一条申诉一张工单；重复提交在事务前已被 409 挡住
    if (ops) ops.caseFromAppeal({ appealId, reviewId: review.id, appellantId: user.id });
    // 申诉说明不落事件：只记「自由文本」这一类型，正文留在申诉单里按工单权限读取
    ctx.track('review_appeal_submit', { reason_type: 'free_text' }, { userId: user.id, objectType: 'review', objectId: review.id });

    sendJson(ctx.res, 201, {
      ok: true,
      appealStatus: 'submitted',
      notice: '申诉已提交，处理中；申诉不会删除评价。'
    });
  });

  /** 当事人查询申诉结果：只给状态、结论、说明与时间 */
  router.add('GET', '/api/reviews/:id/appeal', async (ctx) => {
    const { user } = authenticate(db, ctx.req);
    const review = db.prepare('SELECT * FROM order_reviews WHERE id = ?').get(ctx.params.id);
    if (!review) throw new HttpError(404, 'REVIEW_NOT_FOUND', '评价不存在');
    if (review.reviewee_id !== user.id) throw new HttpError(403, 'FORBIDDEN', '只有被评价人可查看申诉');
    const result = appealResultOf(review.id);
    if (!result) throw new HttpError(404, 'APPEAL_NOT_FOUND', '没有申诉记录');
    sendJson(ctx.res, 200, { appeal: result });
  });

  /* ---------------------------- 信用汇总 ---------------------------- */

  function isPublicReview(review, peerExists, now) {
    if (peerExists) return true;
    const order = db.prepare('SELECT terminal_at FROM requests WHERE id = ?').get(review.order_id);
    if (!order || !order.terminal_at) return false;
    return now >= Date.parse(order.terminal_at) + REVIEW_WINDOW_MS;
  }

  /**
   * 近 90 个自然日窗口（含今天），按 Asia/Shanghai 零点切日。
   * 订单按终态发生日期归属，评价按提交时间归属；两者都对外写明，避免口径漂移。
   */
  function creditWindow(now) {
    const local = now + TZ_OFFSET_MS;
    const todayStart = Math.floor(local / DAY_MS) * DAY_MS - TZ_OFFSET_MS;
    const from = todayStart - (CREDIT_WINDOW_DAYS - 1) * DAY_MS;
    return { from, to: now, fromIso: new Date(from).toISOString(), toIso: new Date(now).toISOString() };
  }

  function publicReviewsOf(userId, now) {
    const all = db.prepare(
      "SELECT * FROM order_reviews WHERE reviewee_id = ? AND status = 'published' ORDER BY created_at DESC"
    ).all(userId);
    return all.filter((r) => {
      const peer = db.prepare('SELECT 1 AS x FROM order_reviews WHERE order_id = ? AND reviewer_id <> ?')
        .get(r.order_id, r.reviewer_id);
      return isPublicReview(r, Boolean(peer), now);
    });
  }

  /**
   * 个人信用：只展示近 90 天已完成单数、协商取消单数与服务好评率。
   * 首版不展示完成率，也不新增取消率；无人接单而失效的需求不归入任何接单方。
   */
  function creditOf(userId) {
    const now = nowMs();
    const win = creditWindow(now);

    const orders = db.prepare(
      "SELECT * FROM requests WHERE selected_provider_id = ? AND status IN ('completed','cancelled')"
    ).all(userId);
    const inWindow = orders.filter((r) => {
      const at = Date.parse(r.terminal_at || '');
      return Number.isFinite(at) && at >= win.from && at <= win.to;
    });
    const completedCount = inWindow.filter((r) => r.status === STATUS.COMPLETED).length;
    const cancelledCount = inWindow.filter((r) => r.status === STATUS.CANCELLED).length;

    const reviews = publicReviewsOf(userId, now).filter((r) => {
      const at = Date.parse(r.created_at || '');
      return Number.isFinite(at) && at >= win.from && at <= win.to;
    });
    const serviceReviews = reviews.filter((r) => r.outcome === 'completed');
    const cancelledReviews = reviews.filter((r) => r.outcome === 'cancelled');
    const goodCount = serviceReviews.filter((r) => Number(r.overall) >= 4).length;
    const goodRate = serviceReviews.length ? Math.round((goodCount / serviceReviews.length) * 100) : null;

    return {
      userId,
      window: {
        days: CREDIT_WINDOW_DAYS,
        from: win.fromIso,
        to: win.toIso,
        timezone: 'Asia/Shanghai',
        attribution: '订单按终态日（requests.terminal_at）、评价按提交时间（order_reviews.created_at）'
      },
      completedCount,
      cancelledCount,
      goodRate,
      reviewCount: serviceReviews.length,
      goodCount,
      cancelledReviewCount: cancelledReviews.length,
      sample: serviceReviews.length === 0 ? 'none' : (serviceReviews.length < 5 ? 'small' : 'ok'),
      hasData: completedCount + cancelledCount > 0 || serviceReviews.length > 0 || cancelledReviews.length > 0,
      labels: {
        goodRate: goodRate === null ? '暂无记录' : `${goodRate}%`,
        sample: serviceReviews.length > 0 && serviceReviews.length < 5 ? '样本较少' : ''
      },
      note: '近 90 个自然日（含今天，Asia/Shanghai）；信用指标不参与需求列表与申请排序。'
    };
  }

  function reviewListOf(userId, now, limit = 30) {
    return publicReviewsOf(userId, now).slice(0, limit).map((r) => ({
      id: r.id,
      outcome: r.outcome,
      overall: Number(r.overall),
      text: r.text,
      tags: JSON.parse(r.tags || '[]'),
      dimensions: dimensionsOf(r.direction).map((d) => ({
        label: d.label,
        score: JSON.parse(r.scores || '{}')[d.key] === undefined ? null : JSON.parse(r.scores || '{}')[d.key]
      })),
      appealStatus: r.appeal_status,
      createdAt: r.created_at
    }));
  }

  router.add('GET', '/api/users/:id/credit', async (ctx) => {
    const target = ctx.params.id;
    const exists = db.prepare('SELECT 1 AS x FROM users WHERE id = ?').get(target);
    if (!exists) throw new HttpError(404, 'USER_NOT_FOUND', '用户不存在');
    sendJson(ctx.res, 200, { credit: creditOf(target) });
  });

  router.add('GET', '/api/users/:id/reviews', async (ctx) => {
    const target = ctx.params.id;
    const exists = db.prepare('SELECT 1 AS x FROM users WHERE id = ?').get(target);
    if (!exists) throw new HttpError(404, 'USER_NOT_FOUND', '用户不存在');
    sendJson(ctx.res, 200, { items: reviewListOf(target, nowMs()), credit: creditOf(target) });
  });

  /** 个人主页一次取齐：公开资料 + 信用 + 最近评价 + 关注/拉黑状态 */
  router.add('GET', '/api/users/:id/profile', async (ctx) => {
    const target = ctx.params.id;
    const user = db.prepare(
      'SELECT id, nickname, avatar_url, bio, created_at FROM users WHERE id = ?'
    ).get(target);
    if (!user) throw new HttpError(404, 'USER_NOT_FOUND', '用户不存在');

    let viewer = null;
    try { viewer = authenticate(db, ctx.req).user; } catch { viewer = null; }

    const following = viewer && hasTable('follows')
      ? Boolean(db.prepare('SELECT 1 AS x FROM follows WHERE follower_id = ? AND followee_id = ?').get(viewer.id, target))
      : false;
    const blocked = viewer && hasTable('blocks')
      ? Boolean(db.prepare(
        `SELECT 1 AS x FROM blocks
          WHERE (blocker_id = ? AND blocked_id = ?) OR (blocker_id = ? AND blocked_id = ?)`
      ).get(viewer.id, target, target, viewer.id))
      : false;

    sendJson(ctx.res, 200, {
      user: {
        id: user.id,
        nickname: user.nickname,
        avatarUrl: user.avatar_url || '',
        bio: user.bio || '',
        joinedAt: user.created_at
      },
      isSelf: Boolean(viewer && viewer.id === target),
      following,
      blocked,
      credit: creditOf(target),
      reviews: reviewListOf(target, nowMs(), 10)
    });
  });

  return { sweepOrderTimeouts, creditOf };
}

module.exports = { registerFulfillment, DIMENSIONS, TAGS };
