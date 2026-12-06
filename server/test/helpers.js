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

async function api(ctx, method, pathname, { token, body, raw, headers: extra } = {}) {
  const headers = { ...(extra || {}) };
  if (body !== undefined && !headers['content-type']) headers['content-type'] = 'application/json';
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

/** 走一次真实上传（DEV12）。返回原始响应，便于断言失败码 */
function uploadImage(ctx, token, { base64, name } = {}) {
  return api(ctx, 'POST', '/api/uploads/images', {
    token,
    body: { data: base64 === undefined ? PNG_1X1 : base64, ...(name ? { name } : {}) }
  });
}

/** 连传 n 张，返回可直接放进帖子 images 的对象数组 */
async function uploadImages(ctx, token, count = 1, opts = {}) {
  const out = [];
  for (let i = 0; i < count; i += 1) {
    const res = await uploadImage(ctx, token, opts);
    if (res.status !== 201) throw new Error(`上传失败: ${res.status} ${res.text}`);
    out.push({ url: res.body.upload.url, width: 1080, height: 1080 });
  }
  return out;
}

module.exports = { startServer, api, loginAs, uploadImage, uploadImages, PNG_1X1 };
