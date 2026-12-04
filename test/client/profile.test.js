'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { createHarness, flush } = require('./harness');

const USER = {
  id: 'u_abc123',
  nickname: '小满',
  avatarUrl: '',
  bio: '',
  profileCompleted: false,
  joinedAt: '2026-12-01T02:00:00.000Z'
};

const TOKEN = { 'cz.token': 't'.repeat(64) };

test('昵称不足 2 字时前端拦截，不发保存请求', async () => {
  const h = createHarness({ user: USER, storage: { ...TOKEN } });
  const page = h.load('pages/profile-edit/index.js');
  page.onShow();
  await flush();

  page.onNickname({ detail: { value: '满' } });
  page.onSave();
  await flush();

  assert.equal(page.data.errors.nickname, '昵称至少 2 个字');
  assert.equal(h.calls.request.length, 0, '校验失败不应触达服务端');
});

test('简介超过 60 字时前端拦截', async () => {
  const h = createHarness({ user: USER, storage: { ...TOKEN } });
  const page = h.load('pages/profile-edit/index.js');
  page.onShow();
  await flush();

  page.onNickname({ detail: { value: '小满' } });
  page.onBio({ detail: { value: '猫'.repeat(61) } });
  page.onSave();
  await flush();

  assert.equal(page.data.errors.bio, '简介最多 60 个字');
  assert.equal(h.calls.request.length, 0);
});

test('合法资料提交成功后更新全局用户并返回', async () => {
  const h = createHarness({
    user: USER,
    storage: { ...TOKEN },
    routes: {
      'PATCH /api/me': {
        statusCode: 200,
        data: { user: { ...USER, nickname: '小满', bio: '住在青秀区', profileCompleted: true } }
      }
    }
  });

  const page = h.load('pages/profile-edit/index.js');
  page.onShow();
  await flush();

  page.onNickname({ detail: { value: '小满' } });
  page.onBio({ detail: { value: '住在青秀区' } });
  page.onSave();
  await flush(6);

  assert.equal(h.calls.request.length, 1);
  assert.equal(h.calls.request[0].method, 'PATCH');
  assert.equal(h.calls.request[0].path, '/api/me');
  assert.deepEqual(h.calls.request[0].data, { nickname: '小满', bio: '住在青秀区' });
  assert.equal(h.calls.request[0].header.authorization, `Bearer ${'t'.repeat(64)}`);
  assert.equal(h.app.globalData.user.profileCompleted, true);
  assert.ok(h.calls.toast.includes('已保存'));
});

test('服务端字段校验失败时把错误落到对应输入项', async () => {
  const h = createHarness({
    user: USER,
    storage: { ...TOKEN },
    routes: {
      'PATCH /api/me': {
        statusCode: 400,
        data: { error: { code: 'VALIDATION_FAILED', message: '资料填写有误，请检查后重试', fields: { nickname: '昵称最多 20 个字' } } }
      }
    }
  });

  const page = h.load('pages/profile-edit/index.js');
  page.onShow();
  await flush();

  page.onNickname({ detail: { value: '小满' } });
  page.onSave();
  await flush(6);

  assert.equal(page.data.errors.nickname, '昵称最多 20 个字');
  assert.equal(h.calls.navigateBack, 0, '保存失败应留在当前页');
});

test('头像上传成功后用服务端地址替换临时路径', async () => {
  const h = createHarness({
    user: USER,
    storage: { ...TOKEN },
    routes: {
      'POST /api/me/avatar': {
        statusCode: 200,
        data: { url: '/uploads/u_abc123-1-aabbccdd.png', user: { ...USER, avatarUrl: '/uploads/u_abc123-1-aabbccdd.png' } }
      }
    }
  });

  const page = h.load('pages/profile-edit/index.js');
  page.onShow();
  await flush();

  page.onChooseAvatar({ detail: { avatarUrl: 'wxfile://tmp_1.png' } });
  await flush(6);

  assert.equal(h.calls.request.length, 1);
  assert.equal(h.calls.request[0].path, '/api/me/avatar');
  assert.ok(page.data.avatarUrl.endsWith('/uploads/u_abc123-1-aabbccdd.png'), `实际：${page.data.avatarUrl}`);
});

test('有未保存修改时返回需二次确认', async () => {
  const h = createHarness({ user: USER, storage: { ...TOKEN } });
  const page = h.load('pages/profile-edit/index.js');
  page.onShow();
  await flush();

  page.onNickname({ detail: { value: '小满呀' } });
  page.onBackTap();
  await flush();

  assert.equal(h.calls.modal.length, 1);
  assert.equal(h.calls.navigateBack, 1);

  h.setModalAnswer(false);
  page.onBackTap();
  await flush();
  assert.equal(h.calls.navigateBack, 1, '选择继续编辑时不应返回');
});

test('退出登录会撤销服务端会话并清掉本地 token', async () => {
  const h = createHarness({
    user: { ...USER, profileCompleted: true },
    storage: { ...TOKEN },
    routes: { 'POST /api/auth/logout': { statusCode: 200, data: { ok: true } } }
  });

  const page = h.load('pages/settings/index.js');
  page.onShow();
  await flush();

  page.onLogout();
  await flush(8);

  assert.equal(h.calls.request[0].path, '/api/auth/logout');
  assert.equal(h.storage['cz.token'], undefined);
  assert.equal(h.app.globalData.user, null);
  assert.equal(h.calls.switchTab[0], '/pages/home/index');
});

test('退出登录时服务端失败也要清理本地登录态', async () => {
  const h = createHarness({
    user: USER,
    storage: { ...TOKEN },
    routes: { 'POST /api/auth/logout': { fail: true } }
  });

  const page = h.load('pages/settings/index.js');
  page.onShow();
  await flush();

  page.doLogout();
  await flush(8);

  assert.equal(h.storage['cz.token'], undefined, '不能卡在失效 token 上');
  assert.equal(h.calls.switchTab[0], '/pages/home/index');
});
