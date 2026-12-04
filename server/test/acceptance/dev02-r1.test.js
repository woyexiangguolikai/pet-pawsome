'use strict';

/**
 * DEV02 合并前补验 R1（PR #12 @ f34a09c）
 *
 * 仅覆盖 R1 派单中「D02-07 仅有关联帖子、无服务单时只能归档；私密或归档后旧帖不再返回头像」。
 * D02-01～17 的原断言保留在 dev02.test.js，本文件不重复已通过的结论。
 *
 * 背景：pet_post_refs 由 #3 的发布流程写入；本单在其缺失时按「无关联」处理，
 * 因此这里直接建引用行，模拟「只有帖子、没有需求单和订单」的最小事态。
 */

const test = require('node:test');
const assert = require('node:assert');
const { startServer, api, loginAs } = require('../helpers');

const T0 = Date.parse('2026-12-04T10:00:00+08:00');

async function withServer(fn) {
  const clock = { ms: T0 };
  const ctx = await startServer({ now: () => clock.ms });
  ctx.clock = clock;
  try {
    return await fn(ctx);
  } finally {
    await ctx.stop();
  }
}

function seedPostRef(ctx, { postId, petId, authorId, body, snapshot }) {
  ctx.db.prepare('INSERT INTO pet_post_refs (post_id, pet_id, author_id, body, snapshot, created_at) VALUES (?, ?, ?, ?, ?, ?)')
    .run(postId, petId, authorId, body, JSON.stringify(snapshot), new Date(T0).toISOString());
}

async function newPet(ctx, token, body = {}) {
  const res = await api(ctx, 'POST', '/api/pets', {
    token,
    body: { name: '布丁', species: 'cat', sex: 'female', visibility: 'community', ...body }
  });
  assert.equal(res.status, 201, JSON.stringify(res.body));
  return res.body.pet;
}

/** 头像走 PATCH（创建接口不接受 avatarUrl），返回带新版本号的档案 */
async function withAvatar(ctx, token, pet, avatarUrl = '/uploads/buding.png') {
  const res = await api(ctx, 'PATCH', `/api/pets/${pet.id}`, {
    token,
    body: { version: pet.version, avatarUrl }
  });
  assert.equal(res.status, 200, JSON.stringify(res.body));
  return res.body.pet;
}

/* --------------------------- R1-07a 仅帖子关联 --------------------------- */

test('R1-07a 只有关联帖子、无服务单时只能归档', async () => {
  await withServer(async (ctx) => {
    const { token, user } = await loginAs(ctx, 'xiaoman');
    const pet = await newPet(ctx, token);
    seedPostRef(ctx, {
      postId: 'po_only',
      petId: pet.id,
      authorId: user.id,
      body: '布丁晒太阳',
      snapshot: { name: '布丁', species: 'cat', breed: '英短', sex: 'female', avatarUrl: '/uploads/buding.png' }
    });

    const del = await api(ctx, 'DELETE', `/api/pets/${pet.id}`, { token });
    assert.equal(del.status, 409, '仅有帖子关联也不得删除');
    assert.equal(del.body.error.code, 'PET_LINKED');
    assert.deepEqual(del.body.error.fields.links, { requests: 0, orders: 0, posts: 1, linked: true });

    const still = await api(ctx, 'GET', `/api/pets/${pet.id}`, { token });
    assert.equal(still.status, 200, '拒绝删除不得产生副作用');

    const archived = await api(ctx, 'POST', `/api/pets/${pet.id}/archive`, { token });
    assert.equal(archived.status, 200);
    assert.equal(archived.body.pet.state, 'archived');
    assert.equal(archived.body.links.posts, 1, '归档后关联计数仍保留');

    const list = await api(ctx, 'GET', '/api/pets?state=archived', { token });
    assert.deepEqual(list.body.items.map((p) => p.id), [pet.id]);
    const active = await api(ctx, 'GET', '/api/pets?state=active', { token });
    assert.equal(active.body.items.length, 0, '归档不占在养列表');
  });
});

/* --------------------------- R1-07b 旧帖头像 --------------------------- */

test('R1-07b 归档后旧帖不再返回头像', async () => {
  await withServer(async (ctx) => {
    const { token, user } = await loginAs(ctx, 'xiaoman');
    const pet = await withAvatar(ctx, token, await newPet(ctx, token));
    seedPostRef(ctx, {
      postId: 'po_arch',
      petId: pet.id,
      authorId: user.id,
      body: '布丁晒太阳',
      snapshot: { name: '布丁', species: 'cat', breed: '英短', sex: 'female', avatarUrl: '/uploads/buding.png' }
    });

    const open = await api(ctx, 'GET', '/api/community/posts/po_arch/pet-card');
    assert.equal(open.status, 200);
    assert.equal(open.body.card.hidden, false, '公开态先返回可用卡片（对照，避免过度脱敏）');
    assert.equal(open.body.card.avatarUrl, '/uploads/buding.png');

    await api(ctx, 'POST', `/api/pets/${pet.id}/archive`, { token });

    const hidden = await api(ctx, 'GET', '/api/community/posts/po_arch/pet-card');
    assert.equal(hidden.status, 200, '旧帖本身仍可访问');
    assert.equal(hidden.body.card.hidden, true, '归档后卡片转隐藏');
    assert.ok(!('avatarUrl' in hidden.body.card), '隐藏卡不带头像字段');
    assert.equal(hidden.body.snapshot.avatarUrl, '', '冻结快照不得继续返回头像');
    assert.equal(hidden.body.snapshot.avatarHidden, true, '显式标注头像已隐藏');
    assert.equal(hidden.body.snapshot.name, '布丁', '历史正文语义保留，不因头像隐藏而丢失');
  });
});

test('R1-07c 转私密后旧帖不再返回头像，转回公开可恢复', async () => {
  await withServer(async (ctx) => {
    const { token, user } = await loginAs(ctx, 'xiaoman');
    const pet = await withAvatar(ctx, token, await newPet(ctx, token));
    seedPostRef(ctx, {
      postId: 'po_priv',
      petId: pet.id,
      authorId: user.id,
      body: '布丁晒太阳',
      snapshot: { name: '布丁', species: 'cat', breed: '英短', sex: 'female', avatarUrl: '/uploads/buding.png' }
    });

    const off = await api(ctx, 'PATCH', `/api/pets/${pet.id}`, {
      token,
      body: { version: pet.version, visibility: 'private' }
    });
    assert.equal(off.status, 200, JSON.stringify(off.body));

    const hidden = await api(ctx, 'GET', '/api/community/posts/po_priv/pet-card');
    assert.equal(hidden.body.card.hidden, true);
    assert.equal(hidden.body.snapshot.avatarUrl, '', '私密后不再回头像');
    assert.equal(hidden.body.snapshot.avatarHidden, true);

    await api(ctx, 'PATCH', `/api/pets/${pet.id}`, {
      token,
      body: { version: off.body.pet.version, visibility: 'community' }
    });

    const back = await api(ctx, 'GET', '/api/community/posts/po_priv/pet-card');
    assert.equal(back.body.card.hidden, false);
    assert.equal(back.body.card.avatarUrl, '/uploads/buding.png', '恢复公开后原头像可再展示');
    assert.equal(back.body.snapshot.avatarUrl, '/uploads/buding.png');
    assert.equal(back.body.snapshot.avatarHidden, false);
  });
});
