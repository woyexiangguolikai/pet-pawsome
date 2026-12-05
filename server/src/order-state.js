'use strict';

/**
 * DEV05 / DEV06 共享订单状态与访问规则（单一事实来源）
 *
 * 本文件由 #5（订单会话与私密信息）与 #6（履约状态与互评）共同引用，
 * 两个分支上的内容保持逐字节一致；合并时同内容新增不会产生冲突。
 *
 * 口径来源：PRD 5.3.3–5.3.7、6.2、6.3、8 权限矩阵；原型验收索引 T09–T11。
 *
 * 约定：
 *  - 订单主键 = 需求主键（order_id = request_id），状态以 requests.status 为准；
 *  - orders 表（#2 建表）只做履约镜像，用于照护摘要 24 小时授权到期判定；
 *  - 「终态」= completed / cancelled / expired，进入终态即写 terminal_at（只写一次）；
 *  - 「进行中」= confirmed / in_progress，只有这两个状态允许会话收发与地址卡；
 *  - 终态后的收紧是单向的：会话只读 → 30 天后归档；地址立即关闭；健康摘要保留 24 小时。
 */

const STATUS = Object.freeze({
  OPEN: 'open',
  CONFIRMED: 'confirmed',
  IN_PROGRESS: 'in_progress',
  COMPLETED: 'completed',
  CANCELLED: 'cancelled',
  EXPIRED: 'expired'
});

/** 兼容枚举：PRD 保留但当前版本不进入，实现中不得要求接单方二次确认 */
const RESERVED = Object.freeze(['pending_confirm']);

const STATUS_LABEL = Object.freeze({
  open: '待接单',
  confirmed: '已确认',
  in_progress: '履约中',
  completed: '已完成',
  cancelled: '已取消',
  expired: '已失效'
});

const ACTIVE_STATUSES = Object.freeze([STATUS.CONFIRMED, STATUS.IN_PROGRESS]);
const TERMINAL_STATUSES = Object.freeze([STATUS.COMPLETED, STATUS.CANCELLED, STATUS.EXPIRED]);

const MINUTE_MS = 60 * 1000;
const HOUR_MS = 60 * MINUTE_MS;
const DAY_MS = 24 * HOUR_MS;

/** 终态后会话保留只读 30 天，再归档（PRD 5.3.4 假设） */
const SESSION_ARCHIVE_MS = 30 * DAY_MS;
/** 取消 / 完成后的互评窗口（PRD 5.3.6） */
const REVIEW_WINDOW_MS = 7 * DAY_MS;
/** 终态后健康摘要的兜底可读期（PRD 5.2 / #2 已实现口径） */
const HEALTH_GRACE_MS = 24 * HOUR_MS;
/** 完成申请后对方无异议自动完成的时限（PRD 5.3.5 假设） */
const AUTO_COMPLETE_MS = 24 * HOUR_MS;

function isTerminal(status) {
  return TERMINAL_STATUSES.includes(status);
}

function isActive(status) {
  return ACTIVE_STATUSES.includes(status);
}

function isReserved(status) {
  return RESERVED.includes(status);
}

function labelOf(status) {
  return STATUS_LABEL[status] || status;
}

/**
 * 状态流转表：key 为动作，value 为「允许的起始状态 → 目标状态」。
 * 只表达合法性，谁有权执行由路由层判定。
 */
const TRANSITIONS = Object.freeze({
  select: { from: [STATUS.OPEN], to: STATUS.CONFIRMED },
  close: { from: [STATUS.OPEN], to: STATUS.CANCELLED },
  expire: { from: [STATUS.OPEN], to: STATUS.EXPIRED },
  start: { from: [STATUS.CONFIRMED], to: STATUS.IN_PROGRESS },
  complete_request: { from: ACTIVE_STATUSES, to: null },
  complete_confirm: { from: ACTIVE_STATUSES, to: STATUS.COMPLETED },
  complete_auto: { from: ACTIVE_STATUSES, to: STATUS.COMPLETED },
  cancel_request: { from: ACTIVE_STATUSES, to: null },
  cancel_consent: { from: ACTIVE_STATUSES, to: STATUS.CANCELLED },
  cancel_refuse: { from: ACTIVE_STATUSES, to: null }
});

function canTransition(action, from) {
  const rule = TRANSITIONS[action];
  return Boolean(rule && rule.from.includes(from));
}

/* ------------------------------ 会话 ------------------------------ */

/**
 * 会话访问判定。
 * @param {{status:string, role:'owner'|'provider'|null, terminalAt?:string|null, nowMs:number}} input
 * @returns {{allowed:boolean, readOnly:boolean, code:string, canSend:boolean}}
 */
function evaluateSession({ status, role, terminalAt, nowMs }) {
  if (!role) return { allowed: false, readOnly: false, canSend: false, code: 'NOT_PARTICIPANT' };

  if (status === STATUS.OPEN) {
    return { allowed: false, readOnly: false, canSend: false, code: 'SESSION_NOT_OPEN' };
  }

  if (isActive(status)) {
    return { allowed: true, readOnly: false, canSend: true, code: 'ACTIVE' };
  }

  if (!isTerminal(status)) {
    return { allowed: false, readOnly: false, canSend: false, code: 'SESSION_NOT_OPEN' };
  }

  const end = terminalAt ? Date.parse(terminalAt) : null;
  if (end && Number.isFinite(end) && nowMs >= end + SESSION_ARCHIVE_MS) {
    return { allowed: false, readOnly: true, canSend: false, code: 'SESSION_ARCHIVED' };
  }
  return { allowed: true, readOnly: true, canSend: false, code: 'READ_ONLY' };
}

/* ------------------------------ 地址 ------------------------------ */

/**
 * 详细地址访问判定。
 * 发布方始终可读自己的地址；接单方必须同时满足：进行中 + 发布方已主动分享门牌。
 * 终态后对接单方立即关闭，不留只读窗口。
 * @param {{status:string, role:'owner'|'provider'|null, sharedLevel?:'area'|'detail'|null,
 *          suspended?:boolean, nowMs:number}} input
 */
function evaluateAddress({ status, role, sharedLevel, suspended }) {
  if (!role) return { allowed: false, level: null, code: 'NOT_PARTICIPANT' };

  if (role === 'owner') {
    return { allowed: true, level: 'detail', code: 'OWNER' };
  }

  if (isTerminal(status)) return { allowed: false, level: null, code: 'ADDRESS_CLOSED' };
  if (!isActive(status)) return { allowed: false, level: null, code: 'ADDRESS_NOT_AVAILABLE' };
  if (suspended) return { allowed: false, level: null, code: 'ADDRESS_SUSPENDED' };
  if (sharedLevel === 'detail') return { allowed: true, level: 'detail', code: 'SHARED' };

  return { allowed: false, level: 'area', code: 'ADDRESS_NOT_SHARED' };
}

/* ---------------------------- 健康摘要 ---------------------------- */

/**
 * 按单健康摘要（照护摘要）访问判定，与 #2 的 care_grants、orders.terminal_at 对齐。
 * @param {{role:'owner'|'provider'|null, hasGrant:boolean, revokedAt?:string|null,
 *          terminalAt?:string|null, status:string, nowMs:number}} input
 */
function evaluateHealth({ role, hasGrant, revokedAt, terminalAt, status, nowMs }) {
  if (!role) return { allowed: false, code: 'NOT_PARTICIPANT' };
  if (role === 'owner') return { allowed: Boolean(hasGrant), code: hasGrant ? 'OWNER' : 'EMPTY' };
  if (!hasGrant) return { allowed: false, code: 'GRANT_REQUIRED' };
  if (revokedAt) return { allowed: false, code: 'GRANT_REVOKED' };

  if (isTerminal(status)) {
    const end = terminalAt ? Date.parse(terminalAt) : null;
    if (end && Number.isFinite(end) && nowMs >= end + HEALTH_GRACE_MS) {
      return { allowed: false, code: 'GRANT_EXPIRED' };
    }
  }
  return { allowed: true, code: 'GRANTED' };
}

/** 评价入口：已完成，或双方同意取消；且距终态不足 7 天 */
function evaluateReviewWindow({ status, terminalAt, nowMs }) {
  if (![STATUS.COMPLETED, STATUS.CANCELLED].includes(status)) {
    return { open: false, code: 'REVIEW_NOT_AVAILABLE', deadline: null };
  }
  if (!terminalAt) return { open: false, code: 'REVIEW_NOT_AVAILABLE', deadline: null };
  const end = Date.parse(terminalAt);
  const deadline = end + REVIEW_WINDOW_MS;
  if (!Number.isFinite(end) || nowMs >= deadline) {
    return { open: false, code: 'REVIEW_EXPIRED', deadline: deadline ? new Date(deadline).toISOString() : null };
  }
  return { open: true, code: 'REVIEW_OPEN', deadline: new Date(deadline).toISOString() };
}

/** 评价公开条件：双方都提交，或评价期已结束（双盲） */
function isReviewPublic({ bothSubmitted, windowClosed }) {
  return Boolean(bothSubmitted || windowClosed);
}

/* ---------------------------- 订单镜像 ---------------------------- */

function hasTable(db, name) {
  return Boolean(db.prepare("SELECT 1 AS x FROM sqlite_master WHERE type='table' AND name = ?").get(name));
}

/**
 * 维护 #2 的 orders 镜像行，保证照护摘要能读到 owner/provider/pet/terminal_at。
 * 幂等：已存在则只补齐会变化的列，terminal_at 只写第一次。
 */
function syncOrderMirror(db, request, at) {
  if (!hasTable(db, 'orders')) return null;
  if (!request || !request.id) return null;

  const terminalAt = isTerminal(request.status) ? (request.terminal_at || at) : null;
  const row = db.prepare('SELECT * FROM orders WHERE id = ?').get(request.id);

  if (!row) {
    db.prepare(
      `INSERT INTO orders (id, request_id, owner_id, provider_id, pet_id, service_type, address, status, terminal_at, created_at)
       VALUES (?, ?, ?, ?, ?, ?, '', ?, ?, ?)`
    ).run(
      request.id,
      request.id,
      request.owner_id,
      request.selected_provider_id || null,
      request.pet_id,
      request.service_type || '',
      request.status,
      terminalAt,
      request.created_at || at
    );
    return db.prepare('SELECT * FROM orders WHERE id = ?').get(request.id);
  }

  db.prepare(
    `UPDATE orders
        SET provider_id = ?, status = ?, terminal_at = COALESCE(terminal_at, ?)
      WHERE id = ?`
  ).run(request.selected_provider_id || row.provider_id || null, request.status, terminalAt, request.id);
  return db.prepare('SELECT * FROM orders WHERE id = ?').get(request.id);
}

module.exports = {
  STATUS,
  RESERVED,
  STATUS_LABEL,
  ACTIVE_STATUSES,
  TERMINAL_STATUSES,
  MINUTE_MS,
  HOUR_MS,
  DAY_MS,
  SESSION_ARCHIVE_MS,
  REVIEW_WINDOW_MS,
  HEALTH_GRACE_MS,
  AUTO_COMPLETE_MS,
  isTerminal,
  isActive,
  isReserved,
  labelOf,
  TRANSITIONS,
  canTransition,
  evaluateSession,
  evaluateAddress,
  evaluateHealth,
  evaluateReviewWindow,
  isReviewPublic,
  syncOrderMirror
};
