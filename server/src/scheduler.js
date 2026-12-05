'use strict';

/**
 * 后台扫描器（DEV07 R1）。
 *
 * 提醒、订单时限与内容重试原先只在有人访问接口或运维手动调用时判定，没人访问就没有主动提醒。
 * 这里补一个固定节拍：每一拍只调用 app.sweep()，到期判定、去重与事务边界仍由被调用的模块负责，
 * 调度器不碰业务表、不碰发送逻辑，也不改写任何状态。
 *
 * 三条约束：
 *  1. 单飞 —— 上一拍没结束时跳过本拍，避免同进程两拍并发写库。
 *  2. 可停 —— stop() 清定时器并等在途的一拍结束，用于平滑重启。
 *  3. 脱敏 —— 日志只写条数与耗时，不写用户、宠物、openid、地址或模板 ID。
 */

const DEFAULT_INTERVAL_MS = 60 * 1000;
// 运行期下限只防 0 和负值自旋；运维配置的下限（1 秒）在 config.js 里收口
const MIN_INTERVAL_MS = 5;

function normalizeInterval(ms) {
  const n = Number(ms);
  if (!Number.isFinite(n) || n <= 0) return DEFAULT_INTERVAL_MS;
  return Math.max(MIN_INTERVAL_MS, Math.floor(n));
}

/** 把 sweep 的返回值压成一行 key=value，缺字段按 0 处理，避免日志里出现 undefined */
function summarize(result) {
  const r = result && typeof result === 'object' ? result : {};
  const reminders = r.reminders && typeof r.reminders === 'object' ? r.reminders : {};
  const outbox = reminders.outbox && typeof reminders.outbox === 'object' ? reminders.outbox : {};
  const n = (v) => (Number.isFinite(Number(v)) ? Number(v) : 0);
  return [
    `moderation=${n(r.moderation)}`,
    `orders=${n(r.orders)}`,
    `reminders=${n(reminders.scanned)}/${n(reminders.sent)}`,
    `outbox=${n(outbox.scanned)}/${n(outbox.sent)}/${n(outbox.skipped)}/${n(outbox.failed)}`,
    `ms=${n(r.elapsedMs)}`
  ].join(' ');
}

function createScheduler({
  sweep,
  intervalMs = DEFAULT_INTERVAL_MS,
  logger = console,
  label = 'scheduler',
  now = () => new Date(),
  unref = false
} = {}) {
  if (typeof sweep !== 'function') throw new Error('createScheduler 需要 sweep 函数');

  const every = normalizeInterval(intervalMs);
  let timer = null;
  let inflight = null;
  let seq = 0;

  const state = {
    intervalMs: every,
    running: false,
    startedAt: null,
    ticks: 0,
    skipped: 0,
    errors: 0,
    lastTickAt: null,
    lastResult: null,
    lastError: null
  };

  function stamp() {
    const d = now();
    return (d instanceof Date ? d : new Date(d)).toISOString();
  }

  /**
   * 跑一拍。返回该拍的 sweep 结果；正在跑时返回 null 并记一次 skip。
   * 调用方不需要 await，内部已兜住异常。
   */
  async function runOnce(reason = 'tick') {
    if (inflight) {
      state.skipped += 1;
      logger.log(`[${label}] skip reason=busy`);
      return null;
    }
    const startedAt = Date.now();
    inflight = (async () => {
      try {
        const result = await sweep();
        const payload = { ...(result && typeof result === 'object' ? result : { moderation: result }) };
        payload.elapsedMs = Date.now() - startedAt;
        seq += 1;
        state.ticks = seq;
        state.lastTickAt = stamp();
        state.lastResult = payload;
        logger.log(`[${label}] tick at=${state.lastTickAt} n=${seq} ${summarize(payload)}`);
        return payload;
      } catch (err) {
        state.errors += 1;
        state.lastError = (err && err.name) || 'Error';
        logger.error(`[${label}] fail at=${stamp()} err=${state.lastError} ms=${Date.now() - startedAt}`);
        return null;
      } finally {
        inflight = null;
      }
    })();
    return inflight;
  }

  function start() {
    if (timer) return status();
    state.running = true;
    state.startedAt = stamp();
    logger.log(`[${label}] start intervalMs=${every} at=${state.startedAt}`);
    timer = setInterval(() => { void runOnce('tick'); }, every);
    if (unref && timer.unref) timer.unref();
    // 启动即补一拍：进程重启时不必等满一个周期才处理停机期间到点的任务
    void runOnce('start');
    return status();
  }

  async function stop() {
    if (timer) {
      clearInterval(timer);
      timer = null;
    }
    state.running = false;
    if (inflight) await inflight;
    logger.log(`[${label}] stop ticks=${state.ticks} errors=${state.errors}`);
    return status();
  }

  function status() {
    return {
      intervalMs: state.intervalMs,
      running: state.running,
      startedAt: state.startedAt,
      ticks: state.ticks,
      skipped: state.skipped,
      errors: state.errors,
      lastTickAt: state.lastTickAt,
      lastResult: state.lastResult,
      lastError: state.lastError
    };
  }

  return { start, stop, runOnce, status };
}

module.exports = { createScheduler, DEFAULT_INTERVAL_MS, MIN_INTERVAL_MS, normalizeInterval };
