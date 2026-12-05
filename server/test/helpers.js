'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createApp } = require('../src/app');

/**
 * 启动一个只监听回环地址、使用临时数据目录的服务实例。
 * 每个测试独立数据目录，互不影响；传入 dataDir 可复用同一份数据（用于模拟进程重启）。
 */
async function startServer(overrides = {}) {
  const reuseDir = overrides.dataDir || null;
  const dataDir = reuseDir || fs.mkdtempSync(path.join(os.tmpdir(), 'pp-test-'));
  const app = createApp({
    dataDir,
    nodeEnv: 'test',
    authMode: 'mock',
    allowMockAuth: true,
    ...overrides
  });

  await new Promise((resolve) => app.server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${app.server.address().port}`;

  return {
    app,
    base,
    dataDir,
    server: app.server,
    db: app.db,
    config: app.config,
    sweep: () => app.sweep(),
    sweepReport: () => app.sweepReport(),
    count(table) {
      return app.db.prepare(`SELECT COUNT(*) AS c FROM ${table}`).get().c;
    },
    async stop() {
      await new Promise((resolve) => app.server.close(resolve));
      app.close();
      if (!reuseDir) fs.rmSync(dataDir, { recursive: true, force: true });
    }
  };
}

async function api(ctx, method, pathname, { token, body, raw } = {}) {
  const headers = {};
  if (body !== undefined) headers['content-type'] = 'application/json';
  if (token) headers.authorization = `Bearer ${token}`;

  const res = await fetch(ctx.base + pathname, {
    method,
    headers,
    body: body !== undefined ? JSON.stringify(body) : raw
  });

  const text = await res.text();
  let json = null;
  try { json = JSON.parse(text); } catch { /* 非 JSON（如静态文件） */ }
  return { status: res.status, body: json, text, headers: res.headers };
}

const PNG_1X1 =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';

async function loginAs(ctx, openid) {
  const res = await api(ctx, 'POST', '/api/auth/login', { body: { code: `mock:${openid}` } });
  if (res.status !== 200) throw new Error(`登录失败: ${res.status} ${res.text}`);
  return res.body;
}

module.exports = { startServer, api, loginAs, PNG_1X1 };
