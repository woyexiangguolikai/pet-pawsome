'use strict';

/**
 * 结构化日志与告警接收端（DEV10 follow-up）。
 *
 * 目标：日志能被采集、能被检索、能触发告警，且**不会把敏感字段写出去**。
 *
 * 三条约定：
 *  1. 一行一条 JSON（JSONL），字段固定为 ts / level / service / event + 业务字段，
 *     采集端按 event 建索引即可，不需要解析自然语言。
 *  2. 脱敏在写之前完成，分三层：键名命中密钥类一律整体替换；身份类与地址类按掩码；
 *     值里出现的手机号、身份证、令牌形态再做一次兜底替换。超长文本截断。
 *  3. 告警接收端失败只记账，不抛异常、不回传业务请求 —— 日志/告警挂了不能拖垮接口。
 */

const fs = require('node:fs');
const path = require('node:path');

const LEVELS = { debug: 10, info: 20, warn: 30, error: 40, critical: 50 };
const MAX_DEPTH = 4;
const MAX_ARRAY = 20;
const MAX_TEXT = 200;
const REDACTED = '[redacted]';

/** 键名命中即整体替换：凭据、密钥、会话、密码一类 */
const SECRET_KEY = /(secret|token|passwd|password|pwd|credential|api[_-]?key|app[_-]?key|access[_-]?key|session[_-]?key|cookie|authorization)/i;
/** 键名命中整体替换：地址与门牌属于最高敏感级别 */
const ADDRESS_KEY = /(address|addr|door|doorplate|room|门牌|地址)/i;
/** 正文类字段只记长度，不记内容 */
const BODY_KEY = /^(text|content|note|bio|reason_detail|message_body)$/i;

function maskPhone(s) {
  return s.replace(/(?<!\d)(1[3-9]\d{9})(?!\d)/g, (m) => `${m.slice(0, 3)}****${m.slice(7)}`);
}

function maskIdCard(s) {
  return s.replace(/(?<!\d)(\d{6})\d{8}(\d{3}[\dXx])(?!\d)/g, '$1********$2');
}

function maskOpenid(s) {
  return s.replace(/\b(o[0-9A-Za-z_-]{20,})\b/g, (m) => `${m.slice(0, 3)}***${m.slice(-4)}`);
}

/** 令牌形态兜底：微信 access_token、各类平台 key、JWT */
function maskTokenLike(s) {
  return s
    .replace(/\b(sk-[A-Za-z0-9_-]{8,}|gh[pousr]_[A-Za-z0-9]{16,})\b/g, REDACTED)
    .replace(/\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{4,}\b/g, REDACTED)
    .replace(/\b[A-Za-z0-9_-]{43,}\b/g, (m) => (/^\d+$/.test(m) ? m : REDACTED));
}

function maskText(value) {
  let s = String(value);
  s = maskPhone(s);
  s = maskIdCard(s);
  s = maskOpenid(s);
  s = maskTokenLike(s);
  if (s.length > MAX_TEXT) s = `${s.slice(0, MAX_TEXT)}…(${s.length})`;
  return s;
}

/**
 * 递归脱敏。返回新对象，不修改入参。
 * 循环引用、函数、Symbol 一律降级为字符串，避免采集端序列化失败。
 */
function redact(value, key = '', depth = 0) {
  if (value === null || value === undefined) return null;
  if (typeof value === 'function' || typeof value === 'symbol') return String(value);
  if (typeof value === 'string') {
    if (SECRET_KEY.test(key) || ADDRESS_KEY.test(key)) return REDACTED;
    if (BODY_KEY.test(key)) return `[text:${value.length}]`;
    return maskText(value);
  }
  if (typeof value === 'number' || typeof value === 'boolean' || typeof value === 'bigint') {
    if (SECRET_KEY.test(key) || ADDRESS_KEY.test(key)) return REDACTED;
    return value;
  }
  if (Array.isArray(value)) {
    if (depth >= MAX_DEPTH) return `[array:${value.length}]`;
    return value.slice(0, MAX_ARRAY).map((item) => redact(item, key, depth + 1));
  }
  if (typeof value === 'object') {
    if (depth >= MAX_DEPTH) return '[object]';
    if (value instanceof Error) return { name: value.name, code: value.code || '', message: maskText(value.message || '') };
    const out = {};
    for (const [k, v] of Object.entries(value)) {
      out[k] = redact(v, k, depth + 1);
    }
    return out;
  }
  return maskText(String(value));
}

/** 路由模板化：不把内容 ID、订单 ID 等写进日志键 */
function sanitizeRoute(pathname) {
  return String(pathname || '/')
    .split('?')[0]
    .replace(/\/([a-z]{1,4}_[0-9a-f]{6,})/gi, '/:id')
    .replace(/\/\d{3,}/g, '/:n');
}

/**
 * 告警接收端：本地 JSONL 文件 + 可选 webhook。
 * 两者都失败也不抛错，只在 stats 里计数，便于用测试或巡检脚本核对。
 */
function createAlertSink({ file = '', webhookUrl = '', fetchImpl = null, timeoutMs = 3000, now = () => new Date() } = {}) {
  const stats = { sent: 0, fileWrites: 0, fileFailures: 0, webhookSent: 0, webhookFailures: 0, webhookSkipped: 0 };
  const doFetch = fetchImpl || ((...args) => globalThis.fetch(...args));

  async function send({ level = 'error', code = '', message = '', context = {} } = {}) {
    const record = {
      ts: (now() instanceof Date ? now() : new Date(now())).toISOString(),
      level,
      code: String(code || ''),
      message: maskText(message || ''),
      context: redact(context)
    };
    stats.sent += 1;

    if (file) {
      try {
        fs.mkdirSync(path.dirname(file), { recursive: true });
        fs.appendFileSync(file, `${JSON.stringify(record)}\n`, 'utf8');
        stats.fileWrites += 1;
      } catch {
        stats.fileFailures += 1;
      }
    }

    if (webhookUrl) {
      try {
        const res = await doFetch(webhookUrl, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify(record),
          signal: typeof AbortSignal !== 'undefined' && AbortSignal.timeout
            ? AbortSignal.timeout(timeoutMs)
            : undefined
        });
        if (res && res.ok === false) stats.webhookFailures += 1;
        else stats.webhookSent += 1;
      } catch {
        stats.webhookFailures += 1;
      }
    } else {
      stats.webhookSkipped += 1;
    }
    return record;
  }

  return { send, stats };
}

/**
 * 结构化日志器。
 * @param {object} opts
 * @param {string} opts.service 服务名（api / worker / ops-script）
 * @param {function} [opts.sink] 接收一行 JSON 的回调，默认写 stdout
 * @param {object} [opts.alertSink] createAlertSink 的返回值
 */
function createLogger({ service = 'api', sink = null, alertSink = null, level = 'info', now = () => new Date() } = {}) {
  const minLevel = LEVELS[level] || LEVELS.info;
  const pending = new Set();
  const write = sink || ((line) => { process.stdout.write(`${line}\n`); });

  function emit(lvl, event, fields = {}) {
    if ((LEVELS[lvl] || LEVELS.info) < minLevel) return null;
    const record = {
      ts: (now() instanceof Date ? now() : new Date(now())).toISOString(),
      level: lvl,
      service,
      event: String(event || 'event'),
      ...redact(fields)
    };
    try {
      write(JSON.stringify(record));
    } catch {
      // 采集端异常不影响业务
    }
    return record;
  }

  function alert(lvl, code, message, context = {}) {
    emit(lvl, 'alert', { code, message: maskText(message || '') });
    if (!alertSink) return null;
    const task = Promise.resolve()
      .then(() => alertSink.send({ level: lvl, code, message, context }))
      .catch(() => null)
      .finally(() => pending.delete(task));
    pending.add(task);
    return task;
  }

  /** 测试与关机前等待告警落盘 */
  async function flush() {
    if (pending.size) await Promise.allSettled([...pending]);
  }

  return {
    level,
    debug: (event, fields) => emit('debug', event, fields),
    info: (event, fields) => emit('info', event, fields),
    warn: (event, fields) => emit('warn', event, fields),
    error: (event, fields) => emit('error', event, fields),
    alert,
    flush
  };
}

/** 静默日志器：脚本与测试里占位，不产生任何输出 */
function createNullLogger() {
  const noop = () => null;
  return { debug: noop, info: noop, warn: noop, error: noop, alert: noop, flush: async () => {}, child() { return this; } };
}

module.exports = {
  LEVELS,
  redact,
  maskText,
  sanitizeRoute,
  createAlertSink,
  createLogger,
  createNullLogger
};
