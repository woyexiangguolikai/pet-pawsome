'use strict';

const { createApp } = require('./src/app');

const app = createApp();
const { port, host, authMode } = app.config;

const server = app.server.listen(port, host, () => {
  const base = `http://${host}:${server.address().port}`;
  console.log(`[api] listening ${base}  authMode=${authMode}`);
  if (authMode === 'wx' && !(app.config.wxAppId && app.config.wxSecret)) {
    console.log('[api] 提示：未配置 WX_APPID / WX_SECRET，登录接口将返回 503（WX_NOT_CONFIGURED）。');
    console.log('      本地自测可设置 AUTH_MODE=mock ALLOW_MOCK_AUTH=1 启动。');
  }
});

// 内容检测重试调度：第 1/5/30 分钟由 jobs.next_at 决定是否到期，这里只负责唤醒
const sweeper = setInterval(() => {
  app.sweep().catch((err) => console.error('[api] sweep failed:', err && err.message));
}, 30000);
if (sweeper.unref) sweeper.unref();

function shutdown(signal) {
  console.log(`[api] ${signal} 收到，正在关闭`);
  server.close(() => {
    app.close();
    process.exit(0);
  });
}

process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));
