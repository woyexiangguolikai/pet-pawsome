'use strict';

/**
 * DEV02 合并前补验 R1：D02-05 客户端乱序响应（PR #12 @ f34a09c）
 *
 * 派单口径：人为延迟两个宠物的读取响应并反序返回，验证旧响应不覆盖新页面，
 * 且保存归属正确的 pet_id。409 并发编辑属原 D02-05 断言，本文件不重复。
 *
 * 用真实页面代码 + 可控返回顺序，断言的是页面状态机与最终请求目标。
 */

const test = require('node:test');
const assert = require('node:assert');
const { createHarness, flush } = require('./harness');

const USER = { id: 'u_1', nickname: '小满', profileCompleted: true };

const PET_BUDING = {
  id: 'p_buding',
  name: '布丁',
  species: 'cat',
  breed: '英短',
  sex: 'female',
  birthday: '2023-03-02',
  age: { label: '3岁9个月', months: 45 },
  weightKg: 4.2,
  avatarUrl: '/uploads/buding.png',
  visibility: 'community',
  state: 'active',
  version: 4
};

const PET_JUZI = {
  id: 'p_juzi',
  name: '橘子',
  species: 'cat',
  breed: '中华田园',
  sex: 'male',
  birthday: '2021-06-10',
  age: { label: '5岁5个月', months: 65 },
  weightKg: 5.1,
  avatarUrl: '',
  visibility: 'private',
  state: 'archived',
  version: 2
};

/* ------------------ D02-05a 列表页：反序响应不覆盖当前 Tab ------------------ */

test('D02-05a 列表页反序响应：慢的旧请求不得覆盖已切换的 Tab', async () => {
  const h = createHarness({
    user: USER,
    routes: {
      'GET /api/pets?state=active': { hold: true },
      'GET /api/pets?state=archived': { hold: true }
    }
  });

  const page = h.load('pages/pets/index.js');
  page.onShow();
  await flush(3);

  // 切到「已归档」，此时 active 的慢请求仍未返回
  page.onTab({ currentTarget: { dataset: { tab: 'archived' } } });
  await flush(3);
  assert.equal(h.held.length, 2, '两个 Tab 的读取都应处于挂起状态');

  // 新请求先返回
  await h.release('state=archived', { data: { items: [PET_JUZI], activeCount: 1, limit: 20 } });
  assert.equal(page.data.tab, 'archived');
  assert.deepEqual(page.data.items.map((p) => p.id), ['p_juzi']);
  assert.equal(page.data.loading, false);

  // 旧请求后返回：不得覆盖
  await h.release('state=active', { data: { items: [PET_BUDING], activeCount: 1, limit: 20 } });

  assert.deepEqual(
    page.data.items.map((p) => p.id),
    ['p_juzi'],
    '反序返回后仍应显示「已归档」列表，不能被在养的旧响应覆盖'
  );
  assert.equal(page.data.tab, 'archived', '当前 Tab 不得被旧响应改写');
  assert.equal(page.data.loading, false);
});

/* ------------------ D02-05b 列表页：旧响应不得提前结束加载态 ------------------ */

test('D02-05b 旧响应先到时不得提前结束加载态', async () => {
  const h = createHarness({
    user: USER,
    routes: {
      'GET /api/pets?state=active': { hold: true },
      'GET /api/pets?state=archived': { hold: true }
    }
  });

  const page = h.load('pages/pets/index.js');
  page.onShow();
  await flush(3);
  page.onTab({ currentTarget: { dataset: { tab: 'archived' } } });
  await flush(3);

  await h.release('state=active', { data: { items: [PET_BUDING], activeCount: 1, limit: 20 } });
  assert.equal(page.data.loading, true, '当前 Tab 的请求未回，加载态不应被旧响应结束');
  assert.deepEqual(page.data.items, [], '旧响应的数据不得写入');

  await h.release('state=archived', { data: { items: [PET_JUZI], activeCount: 1, limit: 20 } });
  assert.equal(page.data.loading, false);
  assert.deepEqual(page.data.items.map((p) => p.id), ['p_juzi']);
});

/* ------------------ D02-05c 编辑页：反序响应下表单与保存归属 ------------------ */

test('D02-05c 编辑页反序响应：表单归属后进入的宠物，保存打到正确 pet_id', async () => {
  const h = createHarness({
    user: USER,
    routes: {
      'GET /api/pets/p_juzi': { hold: true },
      'GET /api/pets/p_buding': { hold: true },
      'PATCH /api/pets/p_buding': {
        data: { pet: { ...PET_BUDING, name: '布丁丁', version: 5 } }
      }
    }
  });

  const page = h.load('pages/pet-edit/index.js', { id: 'p_juzi' });
  await flush(3);

  // 模拟同一实例被再次进入（先看橘子，未等返回就切到布丁）
  page.onLoad({ id: 'p_buding' });
  await flush(3);
  assert.equal(h.held.length, 2, '两只宠物的读取都应处于挂起状态');

  // 后进入的宠物先返回
  await h.release('GET /api/pets/p_buding', { data: { pet: PET_BUDING } });
  assert.equal(page.data.id, 'p_buding');
  assert.equal(page.data.name, '布丁');
  assert.equal(page.data.version, 4);
  assert.equal(page.data.ageLabel, '3岁9个月');

  // 先进入的宠物后返回：不得改写表单
  await h.release('GET /api/pets/p_juzi', { data: { pet: PET_JUZI } });
  assert.equal(page.data.id, 'p_buding', '旧响应不得改写页面归属');
  assert.equal(page.data.name, '布丁', '旧响应不得覆盖表单字段');
  assert.equal(page.data.version, 4, '版本号必须与当前宠物一致，否则保存会误判冲突');
  assert.equal(page.data.breed, '英短');

  page.onName({ detail: { value: '布丁丁' } });
  page.onSave();
  await flush(4);

  const patches = h.calls.request.filter((r) => r.method === 'PATCH');
  assert.equal(patches.length, 1, '只应发一次保存请求');
  assert.equal(patches[0].path, '/api/pets/p_buding', '保存必须打到当前表单对应的宠物');
  assert.equal(patches[0].data.name, '布丁丁');
  assert.equal(patches[0].data.version, 4, '保存必须带当前宠物的版本号');

  const wrong = h.calls.request.filter((r) => r.method === 'PATCH' && r.path.includes('p_juzi'));
  assert.equal(wrong.length, 0, '不得把表单内容写到另一只宠物');
});

/* ------------------ D02-05d 编辑页：加载未完成不得保存 ------------------ */

test('D02-05d 编辑页加载未完成时保存不应发出请求', async () => {
  const h = createHarness({
    user: USER,
    routes: { 'GET /api/pets/p_juzi': { hold: true } }
  });

  const page = h.load('pages/pet-edit/index.js', { id: 'p_juzi' });
  await flush(3);
  assert.equal(page.data.loading, true);

  page.onSave();
  await flush(3);

  const writes = h.calls.request.filter((r) => r.method === 'PATCH' || r.method === 'POST');
  assert.equal(writes.length, 0, '档案尚未加载完成时不得提交，避免用空表单覆盖服务端数据');

  await h.release('GET /api/pets/p_juzi', { data: { pet: PET_JUZI } });
  assert.equal(page.data.loading, false);
  assert.equal(page.data.name, '橘子');
});
