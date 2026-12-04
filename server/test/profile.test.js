'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { startServer, api, loginAs, PNG_1X1 } = require('./helpers');

test('个人资料', async (t) => {
  const ctx = await startServer();
  t.after(() => ctx.stop());

  const { token, user } = await loginAs(ctx, 'bobby');

  await t.test('未登录不能修改资料', async () => {
    const res = await api(ctx, 'PATCH', '/api/me', { body: { nickname: '小满' } });
    assert.equal(res.status, 401);
  });

  await t.test('昵称 1 个字被拒，原值不变', async () => {
    const res = await api(ctx, 'PATCH', '/api/me', { token, body: { nickname: '满' } });
    assert.equal(res.status, 400);
    assert.equal(res.body.error.code, 'VALIDATION_FAILED');
    assert.equal(res.body.error.fields.nickname, '昵称至少 2 个字');

    const me = await api(ctx, 'GET', '/api/me', { token });
    assert.equal(me.body.user.nickname, user.nickname);
  });

  await t.test('简介超过 60 字被拒，且不写入昵称（同批校验原子）', async () => {
    const res = await api(ctx, 'PATCH', '/api/me', {
      token,
      body: { nickname: '小满', bio: '猫'.repeat(61) }
    });
    assert.equal(res.status, 400);
    assert.equal(res.body.error.fields.bio, '简介最多 60 个字');

    const me = await api(ctx, 'GET', '/api/me', { token });
    assert.equal(me.body.user.nickname, user.nickname);
    assert.equal(me.body.user.bio, '');
  });

  await t.test('空补丁被拒', async () => {
    const res = await api(ctx, 'PATCH', '/api/me', { token, body: {} });
    assert.equal(res.status, 400);
  });

  await t.test('合法昵称与简介保存成功并置为资料完整', async () => {
    const res = await api(ctx, 'PATCH', '/api/me', {
      token,
      body: { nickname: '小满', bio: '住在青秀区，养了三只猫' }
    });
    assert.equal(res.status, 200);
    assert.equal(res.body.user.nickname, '小满');
    assert.equal(res.body.user.bio, '住在青秀区，养了三只猫');
    assert.equal(res.body.user.profileCompleted, true);

    const me = await api(ctx, 'GET', '/api/me', { token });
    assert.equal(me.body.user.nickname, '小满');
  });

  await t.test('昵称两端空格被裁剪后保存', async () => {
    const res = await api(ctx, 'PATCH', '/api/me', { token, body: { nickname: '  小满  ' } });
    assert.equal(res.status, 200);
    assert.equal(res.body.user.nickname, '小满');
  });

  await t.test('非图片数据被拒（415），不写入 avatarUrl', async () => {
    const res = await api(ctx, 'POST', '/api/me/avatar', {
      token,
      body: { data: Buffer.from('not an image').toString('base64') }
    });
    assert.equal(res.status, 415);
    assert.equal(res.body.error.code, 'AVATAR_TYPE');

    const me = await api(ctx, 'GET', '/api/me', { token });
    assert.equal(me.body.user.avatarUrl, '');
  });

  await t.test('空头像数据被拒（400）', async () => {
    const res = await api(ctx, 'POST', '/api/me/avatar', { token, body: { data: '' } });
    assert.equal(res.status, 400);
    assert.equal(res.body.error.code, 'AVATAR_EMPTY');
  });

  await t.test('超过 2MB 被拒（413）', async () => {
    const big = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47]), Buffer.alloc(2 * 1024 * 1024 + 10)]);
    const res = await api(ctx, 'POST', '/api/me/avatar', {
      token,
      body: { data: big.toString('base64') }
    });
    assert.equal(res.status, 413);
    assert.equal(res.body.error.code, 'AVATAR_TOO_LARGE');
  });

  await t.test('PNG 上传成功，可访问且资料已更新', async () => {
    const res = await api(ctx, 'POST', '/api/me/avatar', {
      token,
      body: { data: `data:image/png;base64,${PNG_1X1}` }
    });
    assert.equal(res.status, 200);
    assert.match(res.body.url, /^\/uploads\/u_[a-f0-9]+-\d+-[a-f0-9]{8}\.png$/);
    assert.equal(res.body.user.avatarUrl, res.body.url);

    const file = await fetch(ctx.base + res.body.url);
    assert.equal(file.status, 200);
    assert.equal(file.headers.get('content-type'), 'image/png');
    const bytes = Buffer.from(await file.arrayBuffer());
    assert.equal(bytes[1], 0x50);

    const me = await api(ctx, 'GET', '/api/me', { token });
    assert.equal(me.body.user.avatarUrl, res.body.url);
  });

  await t.test('重复上传替换旧文件，不堆积', async () => {
    const first = await api(ctx, 'POST', '/api/me/avatar', {
      token, body: { data: PNG_1X1 }
    });
    const second = await api(ctx, 'POST', '/api/me/avatar', {
      token, body: { data: PNG_1X1 }
    });
    assert.notEqual(first.body.url, second.body.url);

    const files = fs.readdirSync(path.join(ctx.dataDir, 'uploads')).filter((f) => f.endsWith('.png'));
    assert.equal(files.length, 1, `uploads 目录应只保留一张头像，实际 ${files.join(',')}`);
  });

  await t.test('头像文件名不可越权读取', async () => {
    const traversal = await fetch(`${ctx.base}/uploads/..%2F..%2Fapp.db`);
    assert.equal(traversal.status, 404);
  });

  await t.test('宠物档案接口需要登录，新用户为空集合', async () => {
    const anon = await api(ctx, 'GET', '/api/pets');
    assert.equal(anon.status, 401);

    const res = await api(ctx, 'GET', '/api/pets', { token });
    assert.equal(res.status, 200);
    assert.deepEqual(res.body.items, []);
    assert.equal(res.body.activeCount, 0);
    assert.equal(res.body.limit, 20);
  });
});
