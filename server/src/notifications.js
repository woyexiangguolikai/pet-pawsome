'use strict';

/**
 * DEV07：站内消息、订阅模板授权与健康提醒调度。
 *
 * 三条边界，写死在实现里：
 *  1. 站内消息是主链路：任何事件都先落库，微信订阅只是附加通道，未授权不影响站内可查。
 *  2. 订阅消息受「用户主动授权 + 配额」双重约束：一次授权只换一次发送，配额用完不再发。
 *  3. 到点判定可以被动也可以主动：页面访问照样会触发一次扫描，后台节拍（scheduler.js / worker.js）
 *     每分钟再主动跑一遍，所以没人打开小程序时提醒照样到点。两条路径共用同一份数据与同一套认领，
 *     同一宠物、同一项、同一计划日期、同一节点最多一条（dedupe_key 唯一索引），改期即作废旧任务。
 */

const crypto = require('node:crypto');
const { HttpError, sendJson, readBody } = require('./http');
const { authenticate } = require('./auth');

const DAY_MS = 24 * 60 * 60 * 1000;
const TZ_OFFSET_MS = 8 * 60 * 60 * 1000;
const REMIND_HOUR = 9; // 【假设】PRD 5.1.4：到期当天节点按 Asia/Shanghai 09:00 发送
const NODES = [7, 1];
// 认领后超过这个时间仍是 sending，视为上一次进程异常退出（正常一次发送不超过数秒）
const STALE_CLAIM_MS = 5 * 60 * 1000;

/* --------------------------- 消息类型登记表 --------------------------- */

/**
 * 类型 → [分类, 标题, 正文, 跳转]。跳转由服务端给出，客户端不硬编码页面路径，
 * 这样页面改名只需改这一处，历史消息也不会指向已删除的路径。
 */
const TYPES = {
  application_received: ['order', '收到新的接单申请', '有用户申请了你的需求，可在需求详情里查看。', (p) => `/pages/request-detail/index?id=${p.requestId}`],
  application_selected: ['order', '你被选中了', '发布方选择了你，请到订单详情查看服务安排。', (p) => `/pages/order-detail/index?id=${p.orderId || p.requestId}`],
  application_not_selected: ['order', '本次未被选中', '发布方选择了其他申请人，可以继续看看其他需求。', (p) => `/pages/request-detail/index?id=${p.requestId}`],
  order_started: ['order', '服务已开始', '对方标记服务已开始，可到订单详情确认进度。', (p) => `/pages/order-detail/index?id=${p.orderId}`],
  completion_requested: ['order', '对方请求确认完成', '请核对服务内容；有异议可在 24 小时内提出。', (p) => `/pages/order-detail/index?id=${p.orderId}`],
  completion_objected: ['order', '对方提出了异议', '订单进入待核实，状态暂不变化。', (p) => `/pages/order-detail/index?id=${p.orderId}`],
  order_completed: ['order', '订单已完成', '本次服务已结束，可在 7 天内评价。', (p) => `/pages/order-detail/index?id=${p.orderId}`],
  cancel_requested: ['order', '对方申请取消', '请在会话中同意或拒绝，未处理前订单状态不变。', (p) => `/pages/order-chat/index?id=${p.orderId}`],
  cancel_refused: ['order', '取消申请被拒绝', '订单按原计划继续，可到会话里沟通。', (p) => `/pages/order-chat/index?id=${p.orderId}`],
  order_cancelled: ['order', '订单已取消', '订单已结束，双方仍可在 7 天内评价。', (p) => `/pages/order-detail/index?id=${p.orderId}`],
  order_expired: ['order', '需求已失效', '待接单需求已到期关闭。', (p) => `/pages/request-detail/index?id=${p.requestId || p.orderId}`],
  address_shared: ['order', '对方分享了地址', '可在订单会话中查看当面地点。', (p) => `/pages/order-chat/index?id=${p.orderId}`],
  address_revoked: ['order', '对方撤回了地址', '地址已不可查看，如需上门请在会话里重新确认。', (p) => `/pages/order-chat/index?id=${p.orderId}`],
  message_received: ['interaction', '收到新消息', '订单会话有新消息。', (p) => `/pages/order-chat/index?id=${p.orderId}`],
  review_received: ['interaction', '收到新评价', '对方已提交评价，可在个人主页查看。', () => '/pages/me/index'],
  // DEV09：运营处置结果只告知状态与说明，不披露举报人或内部备注
  report_resolved: ['interaction', '举报已处理', '你提交的举报已有处理结果，可在原内容页查看。', (p) => (p.targetType === 'post' ? `/pages/post-detail/index?id=${p.targetId}` : '')],
  appeal_resolved: ['interaction', '评价申诉已处理', '申诉已有处理结果，可在订单详情查看。', (p) => `/pages/order-detail/index?id=${p.orderId}`],
  account_sanction: ['interaction', '账号处置通知', '你的账号收到一条处置或解除通知，可在设置页查看说明。', () => '/pages/settings/index'],
  dispute_recorded: ['order', '争议已记录', '平台已记录本次争议，建议双方线下协商；平台不裁定费用与赔偿。', (p) => `/pages/order-detail/index?id=${p.orderId}`],
  reminder_vaccine: ['reminder', '疫苗计划临近', '宠物的疫苗计划日期临近，可在健康档案查看或修改日期。', (p) => `/pages/pet-edit/index?id=${p.petId}`],
  reminder_deworm: ['reminder', '驱虫计划临近', '宠物的驱虫计划日期临近，可在健康档案查看或修改日期。', (p) => `/pages/pet-edit/index?id=${p.petId}`]
};

/**
 * 事件类型 → 订阅模板。没有映射的只发站内消息，不碰微信通道。
 * 微信发送不走业务事务：事件先落 outbox，由 sweep 统一冲刷，避免网络调用卡住写库。
 */
const TYPE_TEMPLATE = {
  application_selected: 'order_status',
  order_started: 'order_status',
  completion_requested: 'order_status',
  order_completed: 'order_status',
  order_cancelled: 'order_status',
  cancel_requested: 'order_status',
  review_received: 'review_invite',
  reminder_vaccine: 'health_reminder',
  reminder_deworm: 'health_reminder'
};

const TEMPLATES = [
  { key: 'health_reminder', label: '健康计划提醒', desc: '疫苗、驱虫计划到期前提醒' },
  { key: 'order_status', label: '订单状态提醒', desc: '被选中、开始、完成、取消等状态变化' },
  { key: 'review_invite', label: '评价邀请', desc: '订单结束后邀请评价' }
];

function typeMeta(type) {
  const hit = TYPES[type];
  if (!hit) return { category: 'order', title: '平台通知', body: '', link: '' };
  const [category, title, body, link] = hit;
  return { category, title, body, link: typeof link === 'function' ? link : () => '' };
}

/* ------------------------------- 表结构 ------------------------------- */

const SCHEMA = `
CREATE TABLE IF NOT EXISTS notifications (
  id           TEXT PRIMARY KEY,
  recipient_id TEXT NOT NULL,
  type         TEXT NOT NULL,
  related_type TEXT,
  related_id   TEXT,
  payload      TEXT NOT NULL DEFAULT '{}',
  read_at      TEXT,
  created_at   TEXT NOT NULL,
  dedupe_key   TEXT
);
CREATE INDEX IF NOT EXISTS idx_notify_recipient ON notifications(recipient_id, created_at);

CREATE TABLE IF NOT EXISTS subscription_grants (
  id           TEXT NOT NULL,
  user_id      TEXT NOT NULL,
  template_key TEXT NOT NULL,
  source       TEXT NOT NULL DEFAULT '',
  status       TEXT NOT NULL DEFAULT 'accepted',
  quota        INTEGER NOT NULL DEFAULT 0,
  granted_at   TEXT NOT NULL,
  updated_at   TEXT NOT NULL,
  PRIMARY KEY (id)
);
CREATE INDEX IF NOT EXISTS idx_grant_user ON subscription_grants(user_id, template_key);

CREATE TABLE IF NOT EXISTS notification_deliveries (
  id           TEXT PRIMARY KEY,
  user_id      TEXT NOT NULL,
  template_key TEXT NOT NULL,
  channel      TEXT NOT NULL,
  outcome      TEXT NOT NULL,
  reason       TEXT,
  simulated    INTEGER NOT NULL DEFAULT 0,
  dedupe_key   TEXT,
  related_id   TEXT,
  created_at   TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_delivery_user ON notification_deliveries(user_id, created_at);

CREATE TABLE IF NOT EXISTS notification_outbox (
  id              TEXT PRIMARY KEY,
  notification_id TEXT NOT NULL,
  user_id         TEXT NOT NULL,
  template_key    TEXT NOT NULL,
  related_id      TEXT,
  dedupe_key      TEXT NOT NULL,
  status          TEXT NOT NULL DEFAULT 'pending',
  reason          TEXT,
  created_at      TEXT NOT NULL,
  updated_at      TEXT NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_outbox_dedupe ON notification_outbox(dedupe_key);
CREATE INDEX IF NOT EXISTS idx_outbox_status ON notification_outbox(status, created_at);

CREATE TABLE IF NOT EXISTS reminder_tasks (
  id         TEXT PRIMARY KEY,
  user_id    TEXT NOT NULL,
  pet_id     TEXT NOT NULL,
  kind       TEXT NOT NULL,
  due_date   TEXT NOT NULL,
  node       INTEGER NOT NULL,
  fire_at    TEXT NOT NULL,
  status     TEXT NOT NULL DEFAULT 'pending',
  sent_at    TEXT,
  dedupe_key TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_reminder_dedupe ON reminder_tasks(dedupe_key);
CREATE INDEX IF NOT EXISTS idx_reminder_due ON reminder_tasks(status, fire_at);
`;

const KINDS = {
  vaccine: { column: 'next_vaccine_at', label: '疫苗', type: 'reminder_vaccine' },
  deworm: { column: 'next_deworm_at', label: '驱虫', type: 'reminder_deworm' }
};

function registerNotifications(router, { db, config, nowMs, nowIso, wechatSend, analytics }) {
  db.exec(SCHEMA);
  ensureColumn('notifications', 'dedupe_key', 'dedupe_key TEXT');
  db.exec('CREATE UNIQUE INDEX IF NOT EXISTS idx_notify_dedupe ON notifications(dedupe_key) WHERE dedupe_key IS NOT NULL');

  function ensureColumn(table, column, ddl) {
    const cols = db.prepare(`PRAGMA table_info(${table})`).all().map((c) => c.name);
    if (!cols.includes(column)) db.exec(`ALTER TABLE ${table} ADD COLUMN ${ddl}`);
  }

  /* ------------------------------ 写入 ------------------------------ */

  /**
   * 站内消息入库。dedupeKey 非空时由唯一索引保证同一事件只落一条；
   * 返回 created=false 表示这条事件之前已经通知过。
   */
  function createNotification({ recipientId, type, relatedType, relatedId, payload, dedupeKey }) {
    if (!recipientId) return { id: null, created: false };
    if (dedupeKey) {
      const existed = db.prepare('SELECT id FROM notifications WHERE dedupe_key = ?').get(dedupeKey);
      if (existed) return { id: existed.id, created: false };
    }
    const id = `nt_${crypto.randomBytes(6).toString('hex')}`;
    try {
      db.prepare(
        `INSERT INTO notifications (id, recipient_id, type, related_type, related_id, payload, read_at, created_at, dedupe_key)
         VALUES (?, ?, ?, ?, ?, ?, NULL, ?, ?)`
      ).run(id, recipientId, type, relatedType || null, relatedId || null, JSON.stringify(payload || {}), nowIso(), dedupeKey || null);
    } catch (err) {
      if (dedupeKey) {
        const existed = db.prepare('SELECT id FROM notifications WHERE dedupe_key = ?').get(dedupeKey);
        if (existed) return { id: existed.id, created: false };
      }
      throw err;
    }
    enqueue({
      notificationId: id,
      userId: recipientId,
      type,
      relatedId: relatedId || (payload && payload.orderId) || null,
      dedupeKey: dedupeKey ? `outbox:${dedupeKey}` : `outbox:${id}`
    });
    return { id, created: true };
  }

  /** 把「需要微信通道」的事件排进 outbox；真正发送由 flushOutbox 统一做 */
  function enqueue({ notificationId, userId, type, relatedId, dedupeKey }) {
    const templateKey = TYPE_TEMPLATE[type];
    if (!templateKey || !userId) return null;
    const id = `ob_${crypto.randomBytes(6).toString('hex')}`;
    try {
      db.prepare(
        `INSERT INTO notification_outbox (id, notification_id, user_id, template_key, related_id, dedupe_key, status, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, 'pending', ?, ?)`
      ).run(id, notificationId || '', userId, templateKey, relatedId || null, dedupeKey || `nt:${notificationId}`, nowIso(), nowIso());
      return id;
    } catch (err) {
      if (/UNIQUE constraint failed/.test(String(err && err.message))) return null;
      throw err;
    }
  }

  function recordDelivery({ userId, templateKey, channel, outcome, reason, simulated, dedupeKey, relatedId }) {
    db.prepare(
      `INSERT INTO notification_deliveries (id, user_id, template_key, channel, outcome, reason, simulated, dedupe_key, related_id, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(
      `dl_${crypto.randomBytes(6).toString('hex')}`,
      userId,
      templateKey,
      channel,
      outcome,
      reason || null,
      simulated ? 1 : 0,
      dedupeKey || null,
      relatedId || null,
      nowIso()
    );

    // DEV10：真实/模拟通道的发送结果都留一条事件；不记模板内容与接收人 openid
    if (analytics && channel === 'wechat') {
      analytics.record('reminder_send_result', {
        reminder_type: templateKey,
        result_code: simulated ? 'sent_simulated' : (outcome === 'sent' ? 'sent' : `${outcome}_${reason || 'unknown'}`),
        channel: 'wechat'
      }, { userId, objectType: 'notification', objectId: relatedId || null });
    }
  }

  function grantsOf(userId, templateKey) {
    return db.prepare(
      `SELECT * FROM subscription_grants
        WHERE user_id = ? AND template_key = ? AND status = 'accepted'
        ORDER BY granted_at ASC`
    ).all(userId, templateKey);
  }

  /**
   * 微信通道：先看授权与配额，再决定是否真的调用。
   * 配额不足或未授权时只记录一条 skipped，绝不「先发后记账」。
   */
  async function tryWechat({ userId, templateKey, relatedId, dedupeKey }) {
    const accepted = grantsOf(userId, templateKey);
    const withQuota = accepted.filter((g) => Number(g.quota) > 0);
    if (!withQuota.length) {
      recordDelivery({
        userId,
        templateKey,
        channel: 'wechat',
        outcome: 'skipped',
        reason: accepted.length ? 'no_quota' : 'no_grant',
        dedupeKey,
        relatedId
      });
      return { sent: false, reason: accepted.length ? 'no_quota' : 'no_grant' };
    }

    const grant = withQuota[0];
    const result = await wechatSend({ userId, templateKey, relatedId });
    if (!result.ok) {
      // 未配置或接口失败都不消耗配额，也不补发（PRD 9：不重试超出授权约束）
      recordDelivery({
        userId,
        templateKey,
        channel: 'wechat',
        outcome: result.reason === 'not_configured' ? 'skipped' : 'failed',
        reason: result.reason,
        dedupeKey,
        relatedId
      });
      return { sent: false, reason: result.reason };
    }

    db.prepare('UPDATE subscription_grants SET quota = quota - 1, updated_at = ? WHERE id = ?').run(nowIso(), grant.id);
    recordDelivery({
      userId,
      templateKey,
      channel: 'wechat',
      outcome: 'sent',
      simulated: result.simulated,
      dedupeKey,
      relatedId
    });
    return { sent: true, simulated: Boolean(result.simulated) };
  }

  /* ---------------------------- 提醒排期 ---------------------------- */

  function localDateOf(ms) {
    const d = new Date(ms + TZ_OFFSET_MS);
    const p = (n) => String(n).padStart(2, '0');
    return `${d.getUTCFullYear()}-${p(d.getUTCMonth() + 1)}-${p(d.getUTCDate())}`;
  }

  /** 计划日期前 node 天的 09:00（Asia/Shanghai） */
  function fireAtOf(dueDate, node) {
    const base = Date.parse(`${dueDate}T0${REMIND_HOUR}:00:00+08:00`);
    return new Date(base - node * DAY_MS).toISOString();
  }

  function reminderKey(petId, kind, dueDate, node) {
    return `reminder:${petId}:${kind}:${dueDate}:${node}`;
  }

  /**
   * 按健康档案当前日期重排任务：
   *  - 日期被修改或清空 → 旧日期未发送的任务全部 cancelled（改期后旧任务不再触发）；
   *  - 新日期 → 7 天、1 天各一条 pending，已存在的（同 key）不重复建。
   */
  function planReminders(pet) {
    const health = db.prepare('SELECT * FROM pet_health WHERE pet_id = ?').get(pet.id) || {};
    const created = [];
    const cancelled = [];

    for (const [kind, meta] of Object.entries(KINDS)) {
      const due = health[meta.column] || null;
      const pending = db.prepare(
        "SELECT * FROM reminder_tasks WHERE pet_id = ? AND kind = ? AND status = 'pending'"
      ).all(pet.id, kind);

      for (const task of pending) {
        if (!due || task.due_date !== due) {
          db.prepare("UPDATE reminder_tasks SET status = 'cancelled', updated_at = ? WHERE id = ?").run(nowIso(), task.id);
          cancelled.push(task.id);
        }
      }
      if (!due) continue;

      for (const node of NODES) {
        const key = reminderKey(pet.id, kind, due, node);
        const fireAt = fireAtOf(due, node);
        // 仍在发送时点之前才算「可发」，过点的不补发（PRD 9）
        const inTime = fireAt > nowIso();
        const row = db.prepare('SELECT * FROM reminder_tasks WHERE dedupe_key = ?').get(key);

        // 待发、发送中、已发：保持原状，不改写已发出的记录
        if (row && (row.status === 'pending' || row.status === 'sending' || row.status === 'sent')) continue;

        if (row) {
          // 作废/错过之后又把日期改回同一天：复用原行重新排期。
          // 不重建是因为 dedupe_key 唯一索引会挡住插入，否则这条计划将永久不再提醒。
          db.prepare(
            'UPDATE reminder_tasks SET status = ?, fire_at = ?, sent_at = NULL, updated_at = ? WHERE id = ?'
          ).run(inTime ? 'pending' : 'missed', fireAt, nowIso(), row.id);
          if (inTime) created.push(key);
          continue;
        }

        // 建任务时就已过发送时点的节点记为 missed：不补发，档案页仍展示计划日期
        db.prepare(
          `INSERT INTO reminder_tasks (id, user_id, pet_id, kind, due_date, node, fire_at, status, sent_at, dedupe_key, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, NULL, ?, ?, ?)`
        ).run(
          `rt_${crypto.randomBytes(6).toString('hex')}`,
          pet.owner_id,
          pet.id,
          kind,
          due,
          node,
          fireAt,
          inTime ? 'pending' : 'missed',
          key,
          nowIso(),
          nowIso()
        );
        created.push(key);
      }
    }
    return { created, cancelled };
  }

  function cancelRemindersOfPet(petId) {
    const rows = db.prepare("SELECT id FROM reminder_tasks WHERE pet_id = ? AND status = 'pending'").all(petId);
    for (const r of rows) {
      db.prepare("UPDATE reminder_tasks SET status = 'cancelled', updated_at = ? WHERE id = ?").run(nowIso(), r.id);
    }
    return rows.length;
  }

  /**
   * 认领一行再处理：UPDATE 带 status 条件，只有把 pending 改成 sending 的那一次算赢。
   * 页面访问、后台节拍、独立进程同时扫描时，同一行只有一个赢家，
   * 因此不会重复建消息、重复扣配额或重复发送。
   */
  function claim(table, id) {
    const info = db.prepare(
      `UPDATE ${table} SET status = 'sending', updated_at = ? WHERE id = ? AND status = 'pending'`
    ).run(nowIso(), id);
    return Number(info.changes || 0) === 1;
  }

  /**
   * 处理上一次异常退出留下的 sending：
   *  - 提醒任务退回 pending —— 站内消息有 dedupe_key 唯一索引，重试不会多出第二条；
   *  - 微信投递记 unknown 且不再重试 —— 消息可能已经发出，宁可少发一次也不重复扣配额。
   */
  function reapStaleClaims() {
    const cutoff = new Date(nowMs() - STALE_CLAIM_MS).toISOString();
    const tasks = db.prepare(
      "UPDATE reminder_tasks SET status = 'pending', updated_at = ? WHERE status = 'sending' AND updated_at < ?"
    ).run(nowIso(), cutoff);
    const boxes = db.prepare(
      "UPDATE notification_outbox SET status = 'unknown', reason = COALESCE(reason, 'stale_claim'), updated_at = ? WHERE status = 'sending' AND updated_at < ?"
    ).run(nowIso(), cutoff);
    return { tasks: Number(tasks.changes || 0), outbox: Number(boxes.changes || 0) };
  }

  /**
   * 冲刷 outbox：事件已经写进站内消息，这里只决定微信通道发不发。
   * 未授权 / 配额不足 / 未配置模板都记为 skipped，业务与站内消息不受影响。
   */
  async function flushOutbox(limit = 100) {
    const rows = db.prepare(
      "SELECT id FROM notification_outbox WHERE status = 'pending' ORDER BY created_at ASC LIMIT ?"
    ).all(limit);
    const out = { scanned: rows.length, sent: 0, skipped: 0, failed: 0, busy: 0 };
    for (const row of rows) {
      if (!claim('notification_outbox', row.id)) {
        out.busy += 1;
        continue;
      }
      const item = db.prepare('SELECT * FROM notification_outbox WHERE id = ?').get(row.id);
      let r;
      try {
        r = await tryWechat({
          userId: item.user_id,
          templateKey: item.template_key,
          relatedId: item.related_id,
          dedupeKey: item.dedupe_key
        });
      } catch (err) {
        // 发送器异常按失败记账：不重试、不补发，也不把配额留着假装成功
        r = { sent: false, reason: (err && err.name) || 'exception' };
      }
      const status = r.sent ? 'sent' : (r.reason === 'not_configured' || r.reason === 'no_grant' || r.reason === 'no_quota' ? 'skipped' : 'failed');
      db.prepare('UPDATE notification_outbox SET status = ?, reason = ?, updated_at = ? WHERE id = ?')
        .run(status, r.reason || null, nowIso(), row.id);
      out[status] += 1;
    }
    return out;
  }

  /**
   * 把已到发送时点的 pending 任务逐条处理。
   * 站内消息先按 dedupe_key 落库（重复触发不新增），微信由 outbox 冲刷。
   * 幂等来自两处：任务认领 + 消息去重键，所以页面与后台同时扫描、进程重启后补扫都只发一次。
   */
  async function sweepReminders() {
    const reaped = reapStaleClaims();
    const now = nowIso();
    const due = db.prepare(
      "SELECT id FROM reminder_tasks WHERE status = 'pending' AND fire_at <= ? ORDER BY fire_at ASC"
    ).all(now);

    const result = { scanned: due.length, sent: 0, failed: 0, cancelled: 0, reaped, outbox: null };
    for (const row of due) {
      if (!claim('reminder_tasks', row.id)) continue;
      const task = db.prepare('SELECT * FROM reminder_tasks WHERE id = ?').get(row.id);
      const meta = KINDS[task.kind];
      if (!meta) {
        db.prepare("UPDATE reminder_tasks SET status = 'cancelled', updated_at = ? WHERE id = ?").run(now, task.id);
        result.cancelled += 1;
        continue;
      }
      const note = createNotification({
        recipientId: task.user_id,
        type: meta.type,
        relatedType: 'pet',
        relatedId: task.pet_id,
        payload: { petId: task.pet_id, kind: task.kind, dueDate: task.due_date, node: task.node },
        dedupeKey: task.dedupe_key
      });
      // note.id 存在即为已落库（含此前已存在的同键消息），此时任务不应再是 pending
      const status = note.id ? 'sent' : 'failed';
      db.prepare('UPDATE reminder_tasks SET status = ?, sent_at = ?, updated_at = ? WHERE id = ?')
        .run(status, now, now, task.id);
      if (status === 'sent') result.sent += 1; else result.failed += 1;
      // DEV10：站内提醒的到点处理结果（节点 7/1 天、任务类型），与微信通道结果分开记
      if (analytics) {
        analytics.record('reminder_send_result', {
          reminder_type: task.kind,
          node: String(task.node),
          result_code: status,
          channel: 'inapp'
        }, { userId: task.user_id, objectType: 'pet', objectId: task.pet_id });
      }
    }

    result.outbox = await flushOutbox();
    return result;
  }

  /* ------------------------------ 读模型 ------------------------------ */

  function viewOf(row) {
    const meta = typeMeta(row.type);
    const payload = JSON.parse(row.payload || '{}');
    const link = typeof meta.link === 'function' ? meta.link(payload) : '';
    return {
      id: row.id,
      type: row.type,
      category: meta.category,
      title: meta.title,
      body: meta.body,
      // 历史事件的 payload 可能缺字段：算不出目标就返回空串，避免跳到带 undefined 的页面
      link: link.includes('undefined') ? '' : link,
      relatedType: row.related_type,
      relatedId: row.related_id,
      payload,
      readAt: row.read_at,
      createdAt: row.created_at
    };
  }

  function remindersOf(userId) {
    return db.prepare(
      `SELECT t.*, p.name AS pet_name FROM reminder_tasks t
        LEFT JOIN pets p ON p.id = t.pet_id
        WHERE t.user_id = ? AND t.status IN ('pending', 'sent')
        ORDER BY t.fire_at ASC`
    ).all(userId).map((t) => ({
      id: t.id,
      petId: t.pet_id,
      petName: t.pet_name || '',
      kind: t.kind,
      label: (KINDS[t.kind] || {}).label || t.kind,
      dueDate: t.due_date,
      node: t.node,
      fireAt: t.fire_at,
      status: t.status
    }));
  }

  /* ------------------------------- 路由 ------------------------------- */

  // 消息中心：分类筛选 + 游标分页；每条带服务端生成的跳转与文案
  router.add('GET', '/api/notifications', async (ctx) => {
    const { user } = authenticate(db, ctx.req);
    await sweepReminders();

    const category = ctx.query.get('category') || 'all';
    const limit = Math.min(Math.max(Number(ctx.query.get('limit')) || 20, 1), 50);
    const before = ctx.query.get('before') || null;

    const params = [user.id];
    let where = 'recipient_id = ?';
    if (category !== 'all') {
      const types = Object.keys(TYPES).filter((t) => TYPES[t][0] === category);
      if (!types.length) throw new HttpError(400, 'BAD_CATEGORY', '分类不存在');
      where += ` AND type IN (${types.map(() => '?').join(',')})`;
      params.push(...types);
    }
    if (before) {
      where += ' AND created_at < ?';
      params.push(before);
    }

    const rows = db.prepare(
      `SELECT * FROM notifications WHERE ${where} ORDER BY created_at DESC, id DESC LIMIT ?`
    ).all(...params, limit + 1);

    const page = rows.slice(0, limit).map(viewOf);
    const counts = db.prepare(
      'SELECT type, COUNT(*) AS c FROM notifications WHERE recipient_id = ? AND read_at IS NULL GROUP BY type'
    ).all(user.id);
    const unreadByCategory = { all: 0, order: 0, interaction: 0, reminder: 0 };
    for (const row of counts) {
      const meta = typeMeta(row.type);
      unreadByCategory[meta.category] = (unreadByCategory[meta.category] || 0) + row.c;
      unreadByCategory.all += row.c;
    }

    sendJson(ctx.res, 200, {
      items: page,
      unread: unreadByCategory.all,
      unreadByCategory,
      nextBefore: rows.length > limit ? rows[limit - 1].created_at : null,
      category
    });
  });

  router.add('POST', '/api/notifications/read', async (ctx) => {
    const { user } = authenticate(db, ctx.req);
    const body = await readBody(ctx.req);
    const ids = Array.isArray(body.ids) ? body.ids.filter((x) => typeof x === 'string') : [];
    if (!ids.length) {
      db.prepare('UPDATE notifications SET read_at = ? WHERE recipient_id = ? AND read_at IS NULL').run(nowIso(), user.id);
    } else {
      const stmt = db.prepare('UPDATE notifications SET read_at = ? WHERE id = ? AND recipient_id = ?');
      for (const id of ids) stmt.run(nowIso(), id, user.id);
    }
    const unread = db.prepare(
      'SELECT COUNT(*) AS c FROM notifications WHERE recipient_id = ? AND read_at IS NULL'
    ).get(user.id).c;
    sendJson(ctx.res, 200, { ok: true, unread });
  });

  // 订阅模板：只回显授权状态与剩余次数，不暴露模板 ID
  router.add('GET', '/api/subscriptions', async (ctx) => {
    const { user } = authenticate(db, ctx.req);
    const rows = db.prepare('SELECT * FROM subscription_grants WHERE user_id = ?').all(user.id);
    const items = TEMPLATES.map((t) => {
      const mine = rows.filter((r) => r.template_key === t.key);
      const quota = mine.reduce((n, r) => n + (r.status === 'accepted' ? Number(r.quota) : 0), 0);
      const last = mine.sort((a, b) => String(b.granted_at).localeCompare(String(a.granted_at)))[0] || null;
      return {
        key: t.key,
        label: t.label,
        desc: t.desc,
        quota,
        status: quota > 0 ? 'available' : (last ? last.status : 'none'),
        grantedAt: last ? last.granted_at : null
      };
    });
    sendJson(ctx.res, 200, { items, mode: config.authMode });
  });

  // 记录用户主动授权结果：一次授权换一次发送配额；拒绝也记录，用于不再打扰
  router.add('POST', '/api/subscriptions/grant', async (ctx) => {
    const { user } = authenticate(db, ctx.req);
    const body = await readBody(ctx.req);
    const key = typeof body.templateKey === 'string' ? body.templateKey : '';
    const result = body.result === 'reject' ? 'reject' : 'accept';
    if (!TEMPLATES.some((t) => t.key === key)) {
      throw new HttpError(400, 'TEMPLATE_UNKNOWN', '未知的订阅模板');
    }
    const id = `sg_${crypto.randomBytes(6).toString('hex')}`;
    const accepted = result === 'accept';
    db.prepare(
      `INSERT INTO subscription_grants (id, user_id, template_key, source, status, quota, granted_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(id, user.id, key, typeof body.source === 'string' ? body.source.slice(0, 40) : '', accepted ? 'accepted' : 'rejected', accepted ? 1 : 0, nowIso(), nowIso());
    const quota = db.prepare(
      "SELECT COALESCE(SUM(quota), 0) AS q FROM subscription_grants WHERE user_id = ? AND template_key = ? AND status = 'accepted'"
    ).get(user.id, key).q;
    ctx.track('reminder_authorize_result', {
      reminder_type: key,
      result: accepted ? 'accept' : 'reject'
    }, { userId: user.id, objectType: 'subscription', objectId: key });
    sendJson(ctx.res, 200, { ok: true, templateKey: key, status: accepted ? 'accepted' : 'rejected', quota });
  });

  router.add('GET', '/api/reminders', async (ctx) => {
    const { user } = authenticate(db, ctx.req);
    await sweepReminders();
    sendJson(ctx.res, 200, { items: remindersOf(user.id), tz: 'Asia/Shanghai', today: localDateOf(nowMs()), nodes: NODES });
  });

  return {
    createNotification,
    flushOutbox,
    planReminders,
    cancelRemindersOfPet,
    sweepReminders,
    recordDelivery,
    TYPES,
    TEMPLATES
  };
}

module.exports = { registerNotifications, TYPES, TEMPLATES };
