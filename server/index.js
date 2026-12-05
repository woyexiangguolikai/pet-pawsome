'use strict';

const { createApp } = require('./src/app');
const { createScheduler } = require('./src/scheduler');

const app = createApp();
const { port, host, authMode, sweepIntervalMs } = app.config;

const server = app.server.listen(port, host, () => {
  const base = `http://${host}:${server.address().port}`;
  console.log(`[api] listening ${base}  authMode=${authMode}`);
  if (authMode === 'wx' && !(app.config.wxAppId && app.config.wxSecret)) {
    console.log('[api] 提示：未配置 WX_APPID / WX_SECRET，登录接口将返回 503（WX_NOT_CONFIGURED）。');
    console.log('      本地自测可设置 AUTH_MODE=mock ALLOW_MOCK_AUTH=1 启动。');
  }
});

// 主动扫描：提醒到点、订单时限与内容重试，默认每分钟一拍（SWEEP_INTERVAL_MS 可调）。
// 也可以不在这里跑，改用 node server/worker.js 单独部署——两条路径共用同一份认领逻辑。
const scheduler = createScheduler({
  sweep: () => app.sweepReport(),
  intervalMs: sweepIntervalMs,
  label: 'scheduler'
});
scheduler.start();

async function shutdown(signal) {
  console.log(`[api] ${signal} 收到，正在关闭`);
  await scheduler.stop();
  server.close(() => {
    app.close();
    process.exit(0);
  });
}

process.on('SIGINT', () => { void shutdown('SIGINT'); });
process.on('SIGTERM', () => { void shutdown('SIGTERM'); });
