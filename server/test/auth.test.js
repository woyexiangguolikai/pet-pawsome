'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { startServer, api, loginAs } = require('./helpers');

test('登录与权限', async (t) => {
  const ctx = await startServer();
  t.after(() => ctx.stop());

  await t.test('未登录访问受保护接口返回 401 且不产生任何写入', async () => {
    const res = await api(ctx, 'GET', '/api/me');
    assert.equal(res.status, 401);
    assert.equal(res.body.error.code, 'UNAUTHORIZED');
    assert.equal(ctx.count('users'), 0);
    assert.equal(ctx.count('sessions'), 0);
  });

  await t.test('缺 code 被拒（400），不创建用户', async () => {
    const res = await api(ctx, 'POST', '/api/auth/login', { body: {} });
    assert.equal(res.status, 400);
    assert.equal(res.body.error.code, 'CODE_REQUIRED');
    assert.equal(ctx.count('users'), 0);
  });

  await t.test('微信登录失败（拒绝/失效）返回 401，连续两次也不落库', async () => {
    for (let i = 0; i < 2; i += 1) {
      const res = await api(ctx, 'POST', '/api/auth/login', { body: { code: 'fail:denied' } });
      assert.equal(res.status, 401);
      assert.equal(res.body.error.code, 'WX_LOGIN_FAILED');
    }
    assert.equal(ctx.count('users'), 0);
    assert.equal(ctx.count('sessions'), 0);
  });

  await t.test('超长 code 视为非法凭证，不落库', async () => {
    const res = await api(ctx, 'POST', '/api/auth/login', { body: { code: 'x'.repeat(300) } });
    assert.equal(res.status, 400);
    assert.equal(ctx.count('users'), 0);
  });

  let session;

  await t.test('首次登录创建用户与会话，默认昵称带随机位', async () => {
    session = await loginAs(ctx, 'alice');
    assert.equal(session.isNew, true);
    assert.match(session.user.nickname, /^宠爪用户\d{4}$/);
    assert.equal(session.user.profileCompleted, false);
    assert.equal(session.user.bio, '');
    assert.ok(session.token.length >= 64);
    assert.equal(ctx.count('users'), 1);
    assert.equal(ctx.count('sessions'), 1);
  });

  await t.test('同一 openid 再次登录复用用户，不重复建档', async () => {
    const again = await loginAs(ctx, 'alice');
    assert.equal(again.isNew, false);
    assert.equal(again.user.id, session.user.id);
    assert.equal(ctx.count('users'), 1);
    assert.equal(ctx.count('sessions'), 2);
  });

  await t.test('有效 token 可读取会话与本人资料', async () => {
    const s = await api(ctx, 'GET', '/api/session', { token: session.token });
    assert.equal(s.status, 200);
    assert.equal(s.body.user.id, session.user.id);

    const me = await api(ctx, 'GET', '/api/me', { token: session.token });
    assert.equal(me.status, 200);
    assert.equal(me.body.user.id, session.user.id);
    assert.deepEqual(me.body.stats, { pets: 0, requests: 0, posts: 0 });
  });

  await t.test('伪造或缺失 token 一律 401', async () => {
    const fake = await api(ctx, 'GET', '/api/session', { token: 'a'.repeat(64) });
    assert.equal(fake.status, 401);

    const none = await api(ctx, 'GET', '/api/session');
    assert.equal(none.status, 401);

    const bad = await fetch(`${ctx.base}/api/me`, { headers: { authorization: 'Bearer' } });
    assert.equal(bad.status, 401);
  });

  await t.test('退出登录后该 token 立即失效，其它会话不受影响', async () => {
    const other = await loginAs(ctx, 'alice');

    const out = await api(ctx, 'POST', '/api/auth/logout', { token: session.token });
    assert.equal(out.status, 200);

    const after = await api(ctx, 'GET', '/api/me', { token: session.token });
    assert.equal(after.status, 401);

    const stillOk = await api(ctx, 'GET', '/api/me', { token: other.token });
    assert.equal(stillOk.status, 200);
  });
});

test('模拟登录的安全闸门', async (t) => {
  await t.test('生产环境禁止 mock 登录（启动即失败）', async () => {
    assert.throws(
      () => require('../src/config').loadConfig({ NODE_ENV: 'production', AUTH_MODE: 'mock', ALLOW_MOCK_AUTH: '1' }),
      /生产环境/
    );
  });

  await t.test('mock 未显式开启时拒绝启动', async () => {
    assert.throws(
      () => require('../src/config').loadConfig({ NODE_ENV: 'development', AUTH_MODE: 'mock' }),
      /ALLOW_MOCK_AUTH/
    );
  });

  await t.test('wx 模式缺凭据时登录返回 503，且不写入', async () => {
    const ctx = await startServer({ authMode: 'wx', allowMockAuth: false, wxAppId: '', wxSecret: '' });
    try {
      const res = await api(ctx, 'POST', '/api/auth/login', { body: { code: 'any' } });
      assert.equal(res.status, 503);
      assert.equal(res.body.error.code, 'WX_NOT_CONFIGURED');
      assert.deepEqual(res.body.error.fields.required, ['WX_APPID', 'WX_SECRET']);
      assert.equal(ctx.count('users'), 0);
    } finally {
      await ctx.stop();
    }
  });
});

test('健康检查', async (t) => {
  const ctx = await startServer();
  t.after(() => ctx.stop());

  const res = await api(ctx, 'GET', '/health');
  assert.equal(res.status, 200);
  assert.equal(res.body.ok, true);
  assert.equal(res.body.authMode, 'mock');
  assert.equal(res.body.schemaVersion, 1);

  const missing = await api(ctx, 'GET', '/api/nope');
  assert.equal(missing.status, 404);
});
