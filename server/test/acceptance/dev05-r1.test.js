'use strict';

/**
 * #5 R1 返修验收：地址可见性统一与拉黑收紧（虚构数据）
 *
 * 覆盖派单要求：
 *  - 旧 /api/requests/:id/address、需求详情、会话摘要、历史地址卡同一裁决；
 *  - 中选不等于可读门牌；只分享小区时最多返回小区；
 *  - 撤回 / 拉黑 / 终态后旧接口与历史卡片均无私密地址；
 *  - 拉黑期间只保留结构化操作与预设短语，健康卡停止展示。
 *
 * 终态仍由用例直接写库模拟（#6 的真实流转在联验分支覆盖）。
 */

const test = require('node:test');
const assert = require('node:assert');
const { startServer, api, loginAs } = require('../helpers');

const T0 = Date.parse('2026-12-04T10:00:00+08:00');
const ADDRESS = '南宁市青秀区凤岭南路 12 号 3 栋 501';
const DOOR = '凤岭南路';
const AREA = '青秀山北门';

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

async function newPet(ctx, token, name = '布丁') {
  const res = await api(ctx, 'POST', '/api/pets', {
    token,
    body: { name, species: 'dog', sex: 'female', visibility: 'community' }
  });
  assert.equal(res.status, 201, JSON.stringify(res.body));
  return res.body.pet;
}

async function confirmedOrder(ctx, ownerToken, providerToken) {
  const pet = await newPet(ctx, ownerToken);
  const pub = await api(ctx, 'POST', '/api/requests', {
    token: ownerToken,
    body: {
      serviceType: 'dog_walking',
      petId: pet.id,
      serviceDate: '2026-12-10',
      startTime: '10:00',
      endTime: '11:00',
      district: '青秀区',
      areaText: AREA,
      address: ADDRESS,
      price: '52',
      dogSize: '中型',
      leashNote: '需短牵引'
    }
  });
  assert.equal(pub.status, 201, JSON.stringify(pub.body));
  const id = pub.body.request.id;
  const app = await api(ctx, 'POST', `/api/requests/${id}/applications`, {
    token: providerToken,
    body: { message: '住附近' }
  });
  assert.equal(app.status, 201, JSON.stringify(app.body));
  const pick = await api(ctx, 'POST', `/api/requests/${id}/select`, {
    token: ownerToken,
    body: { applicationId: app.body.application.id }
  });
  assert.equal(pick.status, 200, JSON.stringify(pick.body));
  return { id, applicationId: app.body.application.id };
}

/** 一次读取三个入口，返回统一的可比较字段 */
async function readAll(ctx, id, token) {
  const order = await api(ctx, 'GET', `/api/orders/${id}/address`, { token });
  const legacy = await api(ctx, 'GET', `/api/requests/${id}/address`, { token });
  const detail = await api(ctx, 'GET', `/api/services/requests/${id}`, { token });
  return {
    order: {
      status: order.status,
      address: order.body.address,
      code: order.body.code || (order.body.error && order.body.error.code),
      level: order.body.level,
      canRead: order.body.canRead
    },
    legacy: {
      status: legacy.status,
      address: legacy.body.address,
      code: legacy.body.code || (legacy.body.error && legacy.body.error.code),
      level: legacy.body.level,
      canRead: legacy.body.canRead
    },
    detail: {
      status: detail.status,
      address: detail.body.address ? detail.body.address.address : undefined,
      code: detail.body.address ? detail.body.address.code : undefined,
      level: detail.body.address ? detail.body.address.level : undefined,
      canRead: Boolean(detail.body.address && detail.body.address.canRead)
    },
    raw: JSON.stringify([order.body, legacy.body, detail.body])
  };
}

function simulateTerminal(ctx, id, status) {
  const at = new Date(ctx.clock.ms).toISOString();
  const cols = ctx.db.prepare('PRAGMA table_info(requests)').all().map((c) => c.name);
  if (cols.includes('terminal_at')) {
    ctx.db.prepare('UPDATE requests SET status = ?, terminal_at = ?, updated_at = ? WHERE id = ?')
      .run(status, at, at, id);
  } else {
    ctx.db.prepare('UPDATE requests SET status = ?, updated_at = ? WHERE id = ?').run(status, at, id);
  }
  ctx.db.prepare('UPDATE orders SET status = ?, terminal_at = ? WHERE id = ?').run(status, at, id);
}

test('R1-01 中选但未分享：三个入口一致，均无门牌', async () => {
  await withServer(async (ctx) => {
    const owner = await loginAs(ctx, 'xiaoman');
    const ayou = await loginAs(ctx, 'ayou');
    const { id } = await confirmedOrder(ctx, owner.token, ayou.token);

    const r = await readAll(ctx, id, ayou.token);
    for (const key of ['order', 'legacy', 'detail']) {
      assert.equal(r[key].status, 200, `${key} 应为 200（可读区县）`);
      assert.equal(r[key].address, '', `${key} 不得返回门牌`);
      assert.equal(r[key].code, 'ADDRESS_NOT_SHARED');
      assert.equal(r[key].canRead, false);
    }
    assert.equal(r.raw.includes(DOOR), false);
    assert.equal(r.raw.includes(AREA), true, '模糊地点仍可见');
  });
});

test('R1-02 精度由服务端裁决：只分享小区不超过小区，明确分享后才出街号', async () => {
  await withServer(async (ctx) => {
    const owner = await loginAs(ctx, 'xiaoman');
    const ayou = await loginAs(ctx, 'ayou');
    const { id } = await confirmedOrder(ctx, owner.token, ayou.token);

    await api(ctx, 'POST', `/api/orders/${id}/address-share`, { token: owner.token, body: { level: 'area' } });
    let r = await readAll(ctx, id, ayou.token);
    for (const key of ['order', 'legacy', 'detail']) {
      assert.equal(r[key].level, 'area', `${key} 精度应为小区`);
      assert.equal(r[key].address, '', `${key} 不得越级返回门牌`);
      assert.equal(r[key].code, 'SHARED_AREA');
    }
    assert.equal(r.raw.includes(DOOR), false);

    await api(ctx, 'POST', `/api/orders/${id}/address-share`, { token: owner.token, body: { level: 'detail' } });
    r = await readAll(ctx, id, ayou.token);
    for (const key of ['order', 'legacy', 'detail']) {
      assert.equal(r[key].level, 'detail');
      assert.equal(r[key].address, ADDRESS, `${key} 分享详细地址后可读`);
      assert.equal(r[key].code, 'SHARED_DETAIL');
    }
  });
});

test('R1-03 撤回后三个入口同时关闭，历史卡片不再回显门牌', async () => {
  await withServer(async (ctx) => {
    const owner = await loginAs(ctx, 'xiaoman');
    const ayou = await loginAs(ctx, 'ayou');
    const { id } = await confirmedOrder(ctx, owner.token, ayou.token);
    await api(ctx, 'POST', `/api/orders/${id}/address-share`, { token: owner.token, body: { level: 'detail' } });

    const before = await readAll(ctx, id, ayou.token);
    assert.equal(before.order.address, ADDRESS);

    await api(ctx, 'POST', `/api/orders/${id}/address-share/revoke`, { token: owner.token, body: {} });

    const r = await readAll(ctx, id, ayou.token);
    for (const key of ['order', 'legacy']) {
      assert.equal(r[key].status, 403, `${key} 撤回后应拒绝`);
      assert.equal(r[key].code, 'ADDRESS_REVOKED');
      assert.ok(!r[key].address, '拒绝响应不带门牌');
    }
    assert.equal(r.detail.canRead, false);
    assert.ok(!r.detail.address, '详情视图不带门牌');
    assert.equal(r.raw.includes(DOOR), false);

    const session = await api(ctx, 'GET', `/api/orders/${id}/session`, { token: ayou.token });
    const card = session.body.messages.find((m) => m.kind === 'address');
    assert.equal(card.address.closed, true);
    assert.equal(card.address.text, '');
    assert.equal(card.address.code, 'ADDRESS_REVOKED');
    assert.equal(JSON.stringify(session.body).includes(DOOR), false);

    // 发布方管理权保留
    const ownerRead = await api(ctx, 'GET', `/api/orders/${id}/address`, { token: owner.token });
    assert.equal(ownerRead.status, 200);
    assert.equal(ownerRead.body.address, ADDRESS);
  });
});

test('R1-04 重新分享后新卡片可读，已撤回的旧卡片保持关闭（按分享记录裁决）', async () => {
  await withServer(async (ctx) => {
    const owner = await loginAs(ctx, 'xiaoman');
    const ayou = await loginAs(ctx, 'ayou');
    const { id } = await confirmedOrder(ctx, owner.token, ayou.token);

    await api(ctx, 'POST', `/api/orders/${id}/address-share`, { token: owner.token, body: { level: 'detail' } });
    await api(ctx, 'POST', `/api/orders/${id}/address-share/revoke`, { token: owner.token, body: {} });
    await api(ctx, 'POST', `/api/orders/${id}/address-share`, { token: owner.token, body: { level: 'detail' } });

    const session = await api(ctx, 'GET', `/api/orders/${id}/session`, { token: ayou.token });
    const cards = session.body.messages.filter((m) => m.kind === 'address');
    assert.equal(cards.length, 2);
    // 注入时钟下两条卡的 created_at 相同，按 id 排序不稳定：按 closed 区分而不是按位置
    const closedCards = cards.filter((m) => m.address.closed);
    const openCards = cards.filter((m) => !m.address.closed);
    assert.equal(closedCards.length, 1, '已撤回的卡片不因新分享而复活');
    assert.equal(closedCards[0].address.text, '');
    assert.equal(closedCards[0].address.code, 'ADDRESS_REVOKED');
    assert.equal(openCards.length, 1, '新卡可读');
    assert.equal(openCards[0].address.text, ADDRESS);
  });
});

test('R1-05 拉黑期间：地址与健康卡关闭，只保留预设短语与结构化操作', async () => {
  await withServer(async (ctx) => {
    const owner = await loginAs(ctx, 'xiaoman');
    const ayou = await loginAs(ctx, 'ayou');
    const { id } = await confirmedOrder(ctx, owner.token, ayou.token);
    await api(ctx, 'GET', `/api/orders/${id}/session`, { token: owner.token });
    await api(ctx, 'POST', `/api/orders/${id}/address-share`, { token: owner.token, body: { level: 'detail' } });
    await api(ctx, 'POST', `/api/orders/${id}/care-summary`, {
      token: owner.token,
      body: { allergies: '花生过敏', flags: { allergies: true }, confirmed: true }
    });

    await api(ctx, 'POST', `/api/blocks/${owner.user.id}`, { token: ayou.token, body: {} });

    const r = await readAll(ctx, id, ayou.token);
    for (const key of ['order', 'legacy']) {
      assert.equal(r[key].status, 403);
      assert.equal(r[key].code, 'ADDRESS_BLOCKED');
    }
    assert.equal(r.detail.canRead, false);
    assert.equal(r.raw.includes(DOOR), false);

    const session = await api(ctx, 'GET', `/api/orders/${id}/session`, { token: ayou.token });
    assert.equal(session.body.blocked, true);
    assert.equal(session.body.presetOnly, true);
    assert.equal(session.body.health.code, 'BLOCKED');
    const card = session.body.messages.find((m) => m.kind === 'address');
    assert.equal(card.address.closed, true);
    assert.equal(card.address.text, '');

    const free = await api(ctx, 'POST', `/api/orders/${id}/messages`, { token: ayou.token, body: { text: '我到了' } });
    assert.equal(free.status, 409);
    assert.equal(free.body.error.code, 'BLOCKED_TEXT_ONLY');

    const media = await api(ctx, 'POST', `/api/orders/${id}/messages`, {
      token: ayou.token,
      body: { images: ['https://example.com/a.png'] }
    });
    assert.equal(media.status, 409);
    assert.equal(media.body.error.code, 'BLOCKED_MEDIA');

    const preset = await api(ctx, 'POST', `/api/orders/${id}/messages`, {
      token: ayou.token,
      body: { preset: 'on_the_way', text: '我手机 13800000000' }
    });
    assert.equal(preset.status, 201);
    assert.equal(preset.body.message.text, '我在路上了，会按约定时间到达。', '文案由服务端决定，忽略客户端文本');
    assert.equal(preset.body.message.preset, 'on_the_way');

    // 解除拉黑后恢复：自由文本与地址重新可用
    await api(ctx, 'DELETE', `/api/blocks/${owner.user.id}`, { token: ayou.token });
    const after = await api(ctx, 'GET', `/api/orders/${id}/session`, { token: ayou.token });
    assert.equal(after.body.blocked, false);
    assert.equal(after.body.presetOnly, false);
    assert.equal(after.body.health.code, 'GRANTED');
    assert.equal(after.body.address.canRead, true);

    const free2 = await api(ctx, 'POST', `/api/orders/${id}/messages`, { token: ayou.token, body: { text: '我到了' } });
    assert.equal(free2.status, 201);
  });
});

test('R1-06 三种终态：地址三入口关闭，卡片关闭，发布方仍可读', async () => {
  await withServer(async (ctx) => {
    const owner = await loginAs(ctx, 'xiaoman');
    const ayou = await loginAs(ctx, 'ayou');

    for (const status of ['completed', 'cancelled', 'expired']) {
      const { id } = await confirmedOrder(ctx, owner.token, ayou.token);
      await api(ctx, 'POST', `/api/orders/${id}/address-share`, { token: owner.token, body: { level: 'detail' } });
      simulateTerminal(ctx, id, status);

      const r = await readAll(ctx, id, ayou.token);
      for (const key of ['order', 'legacy']) {
        assert.equal(r[key].status, 403, `${status} ${key} 应关闭`);
        assert.equal(r[key].code, 'ADDRESS_CLOSED');
      }
      assert.equal(r.detail.canRead, false);
      assert.equal(r.raw.includes(DOOR), false);

      const session = await api(ctx, 'GET', `/api/orders/${id}/session`, { token: ayou.token });
      const card = session.body.messages.find((m) => m.kind === 'address');
      assert.equal(card.address.closed, true);
      assert.equal(card.address.text, '');

      const ownerRead = await api(ctx, 'GET', `/api/orders/${id}/address`, { token: owner.token });
      assert.equal(ownerRead.status, 200);
      assert.equal(ownerRead.body.address, ADDRESS);
    }
  });
});

test('R1-07 未中选者与游客：三入口均拒绝且不含门牌', async () => {
  await withServer(async (ctx) => {
    const owner = await loginAs(ctx, 'xiaoman');
    const ayou = await loginAs(ctx, 'ayou');
    const zhou = await loginAs(ctx, 'laozhou');
    const { id } = await confirmedOrder(ctx, owner.token, ayou.token);
    await api(ctx, 'POST', `/api/requests/${id}/applications`, { token: zhou.token, body: { message: '也想接' } });

    for (const token of [zhou.token, undefined]) {
      const order = await api(ctx, 'GET', `/api/orders/${id}/address`, { token });
      const legacy = await api(ctx, 'GET', `/api/requests/${id}/address`, { token });
      const detail = await api(ctx, 'GET', `/api/services/requests/${id}`, { token });
      assert.equal(order.status, token ? 403 : 401);
      assert.equal(legacy.status, token ? 403 : 401, '未登录先被认证拦截');
      assert.ok(!legacy.body.address, '拒绝响应不带门牌');
      assert.equal(detail.status, 200);
      assert.equal(detail.body.address, undefined, '非参与者详情不返回地址视图');
      assert.equal(JSON.stringify(detail.body).includes(DOOR), false);
    }
  });
});

test('R1-08 会话摘要不内联门牌，只有地址卡按权限渲染文本', async () => {
  await withServer(async (ctx) => {
    const owner = await loginAs(ctx, 'xiaoman');
    const ayou = await loginAs(ctx, 'ayou');
    const { id } = await confirmedOrder(ctx, owner.token, ayou.token);
    await api(ctx, 'POST', `/api/orders/${id}/address-share`, { token: owner.token, body: { level: 'detail' } });

    const session = await api(ctx, 'GET', `/api/orders/${id}/session`, { token: ayou.token });
    assert.equal(session.body.address.canRead, true);
    assert.equal(session.body.address.address, undefined, '摘要只给状态，不给门牌');
    const card = session.body.messages.find((m) => m.kind === 'address');
    assert.equal(card.address.text, ADDRESS, '卡片按授权渲染文本');

    const list = await api(ctx, 'GET', `/api/orders/${id}/messages`, { token: ayou.token });
    assert.equal(list.body.items[0].address.text, ADDRESS);

    // 未中选者读消息列表直接 403，不返回任何消息体
    const zhou = await loginAs(ctx, 'laozhou');
    const denied = await api(ctx, 'GET', `/api/orders/${id}/messages`, { token: zhou.token });
    assert.equal(denied.status, 403);
    assert.equal(JSON.stringify(denied.body).includes(DOOR), false);
  });
});
