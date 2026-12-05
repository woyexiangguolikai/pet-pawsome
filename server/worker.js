'use strict';

/**
 * 独立调度进程（DEV07 R1）。
 *
 * 与 API 进程共用同一个 SQLite 文件，只做一件事：按固定节拍跑 app.sweepReport()。
 * 不监听端口，因此可以单独部署、单独重启，不需要把 API 一起拉起。
 * 到期判定与发送仍在 notifications.js，本文件只负责节拍、启动/停止与脱敏日志。
 *
 * 用法：
 *   node server/worker.js            常驻，默认 60 秒一拍
 *   node server/worker.js --once     跑一拍就退出（用于巡检与冒烟）
 *   SWEEP_INTERVAL_MS=30000          调整节拍
 */

const { createApp } = require('./src/app');
const { createScheduler } = require('./src/scheduler');

const once = process.argv.includes('--once');
const app = createApp();
const scheduler = createScheduler({
  sweep: () => app.sweepReport(),
  intervalMs: app.config.sweepIntervalMs,
  label: 'worker'
});

async function shutdown(signal) {
  console.log(`[worker] ${signal} 收到，正在停止`);
  await scheduler.stop();
  app.close();
  process.exitCode = 0;
}

async function main() {
  if (once) {
    const result = await scheduler.runOnce('once');
    await scheduler.stop();
    app.close();
    process.exitCode = result ? 0 : 1;
    return;
  }

  scheduler.start();
  console.log(`[worker] 独立调度已启动 dataDir 已就绪 authMode=${app.config.authMode}`);
  process.on('SIGINT', () => { void shutdown('SIGINT'); });
  process.on('SIGTERM', () => { void shutdown('SIGTERM'); });
}

main().catch((err) => {
  console.error(`[worker] 启动失败 err=${(err && err.name) || 'Error'}`);
  process.exitCode = 1;
});
