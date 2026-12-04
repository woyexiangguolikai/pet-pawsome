'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { createHarness, flush } = require('./harness');

const USER = {
  id: 'u_abc123',
  nickname: '小满',
  avatarUrl: '',
  bio: '住在青秀区',
  profileCompleted: false,
  joinedAt: '2026-12-01T02:00:00.000Z'
};

test('游客从首页发起写操作 → 先登录且不产生请求', async () => {
  const h = createHarness({ user: null });
  const page = h.load('pages/home/index.js');

  page.onPrimary();
  await flush();

  assert.equal(h.calls.request.length, 0, '未登录时不能发出任何请求');
  assert.equal(h.calls.navigateTo.length, 1);
  const url = h.calls.navigateTo[0];
  assert.ok(url.startsWith('/pages/login/index?'), `实际跳转：${url}`);
  assert.ok(url.includes('redirect=%2Fpages%2Fprofile-edit'), '必须带回跳参数');
  assert.ok(url.includes('reason='), '需要说明本次登录的用途');
});

test('已登录从首页进入资料页，不再走登录', async () => {
  const h = createHarness({ user: { ...USER, profileCompleted: true } });
  const page = h.load('pages/home/index.js');

  page.onPrimary();
  await flush();

  assert.equal(h.calls.navigateTo.length, 1);
  assert.equal(h.calls.navigateTo[0], '/pages/profile-edit/index?from=home');
  assert.equal(h.calls.login, 0);
});

test('登录页拒绝授权：回退且不发请求、不写本地 token', async () => {
  const h = createHarness({ user: null });
  const page = h.load('pages/login/index.js', { reason: '保存资料' });

  page.onCancel();
  await flush();

  assert.equal(h.calls.request.length, 0, '拒绝授权不能发出登录请求');
  assert.equal(h.storage['cz.token'], undefined, '拒绝授权不能写入 token');
  assert.equal(h.calls.navigateBack, 1);
  assert.deepEqual(h.emitted.map((e) => e.name), ['cancelled']);
});

test('登录页授权成功：写入 token、通知调用方并落到原入口', async () => {
  const h = createHarness({
    user: null,
    routes: {
      'POST /api/auth/login': {
        statusCode: 200,
        data: { token: 't'.repeat(64), expiresAt: '2027-01-03T00:00:00.000Z', isNew: true, user: USER }
      }
    }
  });

  const page = h.load('pages/login/index.js', {
    reason: encodeURIComponent('保存资料'),
    redirect: encodeURIComponent('/pages/profile-edit/index?from=home')
  });

  page.onLogin();
  await flush(8);

  assert.equal(h.calls.request.length, 1);
  assert.equal(h.calls.request[0].path, '/api/auth/login');
  assert.equal(h.storage['cz.token'], 't'.repeat(64));
  assert.equal(h.app.globalData.user.id, 'u_abc123');
  assert.deepEqual(h.emitted.map((e) => e.name), ['loggedIn']);
  assert.equal(h.calls.redirectTo[0], '/pages/profile-edit/index?from=home');
  assert.equal(page.data.error, '');
});

test('登录失败：展示原因、不落 token、允许重试', async () => {
  const h = createHarness({
    user: null,
    routes: {
      'POST /api/auth/login': {
        statusCode: 401,
        data: { error: { code: 'WX_LOGIN_FAILED', message: '微信登录失败，请重试' } }
      }
    }
  });

  const page = h.load('pages/login/index.js');
  page.onLogin();
  await flush(8);

  assert.equal(page.data.error, '微信登录失败，请重试');
  assert.equal(page.data.loading, false);
  assert.equal(h.storage['cz.token'], undefined);
  assert.equal(h.calls.navigateBack, 0, '失败后停留在登录页');
});

test('服务端未配置微信凭据时不对用户暴露变量名，只给排查提示', async () => {
  const h = createHarness({
    user: null,
    routes: {
      'POST /api/auth/login': {
        statusCode: 503,
        data: { error: { code: 'WX_NOT_CONFIGURED', message: '服务端未配置 WX_APPID / WX_SECRET，无法调用微信登录' } }
      }
    }
  });

  const page = h.load('pages/login/index.js');
  page.onLogin();
  await flush(8);

  assert.equal(page.data.error, '登录服务暂不可用，请稍后重试');
  assert.doesNotMatch(page.data.error + page.data.hint, /WX_APPID|WX_SECRET/);
  assert.match(page.data.hint, /微信登录凭据/);
});

test('未登录访问我的页面写操作同样先登录', async () => {
  const h = createHarness({ user: null });
  const page = h.load('pages/me/index.js');

  page.goSettings();
  await flush();

  assert.equal(h.calls.request.length, 0);
  assert.ok(h.calls.navigateTo[0].startsWith('/pages/login/index'));
});
