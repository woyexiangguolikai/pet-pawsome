'use strict';

/**
 * #5 × #6 联验（J01–J06）：订单状态与访问权限在真实流转下是否同步收紧
 *
 * 该文件只存在于同时具备两个功能的集成提交（verify/dev05-06-joint）。
 * 单分支不引用另一分支才有的模块，避免「未合入模块」被单分支用例引用。
 */

const test = require('node:test');
const assert = require('node:assert');
const { startServer, api, loginAs } = require('../helpers');

const T0 = Date.parse('2026-12-04T10:00:00+08:00');
const DAY = 24 * 60 * 60 * 1000;
const ADDRESS = '南宁市青秀区凤岭南路 12 号 3 栋 501';
const DOOR = '凤岭南路';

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

async function confirmedOrder(ctx, ownerToken, providerToken, over = {}, extraApplicantToken = null) {
  const pet = await newPet(ctx, ownerToken, over.petName || '布丁');
  const pub = await api(ctx, 'POST', '/api/requests', {
    token: ownerToken,
    body: {
      serviceType: 'dog_walking',
      petId: pet.id,
      serviceDate: '2026-12-10',
      startTime: '10:00',
      endTime: '11:00',
      district: '青秀区',
      areaText: '青秀山北门',
      address: ADDRESS,
      price: '52',
      dogSize: '中型',
      leashNote: '需短牵引',
      ...over
    }
  });
  assert.equal(pub.status, 201, JSON.stringify(pub.body));
  const id = pub.body.request.id;
  const app = await api(ctx, 'POST', `/api/requests/${id}/applications`, {
    token: providerToken,
    body: { message: '住附近' }
  });
  assert.equal(app.status, 201, JSON.stringify(app.body));

  if (extraApplicantToken) {
    const extra = await api(ctx, 'POST', `/api/requests/${id}/applications`, {
      token: extraApplicantToken,
      body: { message: '也想接' }
    });
    assert.equal(extra.status, 201, JSON.stringify(extra.body));
  }

  const pick = await api(ctx, 'POST', `/api/requests/${id}/select`, {
    token: ownerToken,
    body: { applicationId: app.body.application.id }
  });
  assert.equal(pick.status, 200, JSON.stringify(pick.body));
  return id;
}

async function complete(ctx, id, ownerToken, providerToken) {
  const a = await api(ctx, 'POST', `/api/orders/${id}/complete`, { token: providerToken, body: {} });
  assert.equal(a.status, 200, JSON.stringify(a.body));
  const b = await api(ctx, 'POST', `/api/orders/${id}/complete/confirm`, { token: ownerToken, body: {} });
  assert.equal(b.status, 200, JSON.stringify(b.body));
}

async function cancel(ctx, id, ownerToken, providerToken) {
  const a = await api(ctx, 'POST', `/api/orders/${id}/cancel`, { token: ownerToken, body: { reason: '临时有事' } });
  assert.equal(a.status, 200, JSON.stringify(a.body));
  const b = await api(ctx, 'POST', `/api/orders/${id}/cancel/consent`, { token: providerToken, body: {} });
  assert.equal(b.status, 200, JSON.stringify(b.body));
}

test('J01 取消待同意不收紧；同意后会话只读、地址立即关闭、历史卡无门牌、互评开放', async () => {
  await withServer(async (ctx) => {
    const owner = await loginAs(ctx, 'xiaoman');
    const ayou = await loginAs(ctx, 'ayou');
    const id = await confirmedOrder(ctx, owner.token, ayou.token);
    await api(ctx, 'POST', `/api/orders/${id}/address-share`, { token: owner.token, body: { level: 'detail' } });

    // 待同意：仍可发消息、地址可读、状态不变
    const ask = await api(ctx, 'POST', `/api/orders/${id}/cancel`, { token: owner.token, body: { reason: '临时有事' } });
    assert.equal(ask.status, 200, JSON.stringify(ask.body));
    const pending = await api(ctx, 'GET', `/api/orders/${id}/session`, { token: ayou.token });
    assert.equal(pending.body.session.canSend, true);
    assert.equal(pending.body.address.canRead, true);
    assert.equal(pending.body.order.status, 'confirmed');

    // 同意取消：三处同时收紧
    await api(ctx, 'POST', `/api/orders/${id}/cancel/consent`, { token: ayou.token, body: {} });
    const session = await api(ctx, 'GET', `/api/orders/${id}/session`, { token: ayou.token });
    assert.equal(session.body.session.readOnly, true);
    assert.equal(session.body.session.code, 'SESSION_READ_ONLY');
    assert.equal(session.body.address.canRead, false);
    assert.equal(session.body.address.code, 'ADDRESS_CLOSED');
    const card = session.body.messages.find((m) => m.kind === 'address');
    assert.equal(card.address.closed, true);
    assert.equal(card.address.text, '');
    assert.equal(JSON.stringify(session.body).includes(DOOR), false);

    const send = await api(ctx, 'POST', `/api/orders/${id}/messages`, { token: ayou.token, body: { text: '还能发吗' } });
    assert.equal(send.status, 409);
    assert.equal(send.body.error.code, 'SESSION_READ_ONLY');

    const addr = await api(ctx, 'GET', `/api/requests/${id}/address`, { token: ayou.token });
    assert.equal(addr.status, 403);
    assert.equal(addr.body.error.code, 'ADDRESS_CLOSED');

    const review = await api(ctx, 'GET', `/api/orders/${id}/reviews`, { token: ayou.token });
    assert.equal(review.body.state.open, true, '取消后 7 天仍可互评');
    assert.equal(review.body.state.outcome, 'cancelled');
  });
});

test('J02 完成后同样只读；健康摘要读到终态 +24h', async () => {
  await withServer(async (ctx) => {
    const owner = await loginAs(ctx, 'xiaoman');
    const ayou = await loginAs(ctx, 'ayou');
    const id = await confirmedOrder(ctx, owner.token, ayou.token);
    await api(ctx, 'GET', `/api/orders/${id}/session`, { token: owner.token });
    await api(ctx, 'POST', `/api/orders/${id}/address-share`, { token: owner.token, body: { level: 'detail' } });
    await api(ctx, 'POST', `/api/orders/${id}/care-summary`, {
      token: owner.token,
      body: { allergies: '花生过敏', flags: { allergies: true }, confirmed: true }
    });

    await complete(ctx, id, owner.token, ayou.token);

    const session = await api(ctx, 'GET', `/api/orders/${id}/session`, { token: ayou.token });
    assert.equal(session.body.session.readOnly, true);
    assert.equal(session.body.address.code, 'ADDRESS_CLOSED');
    assert.equal(session.body.health.code, 'GRANTED', '24 小时内仍可读');

    ctx.clock.ms = T0 + DAY - 1;
    const before = await api(ctx, 'GET', `/api/orders/${id}/care-summary`, { token: ayou.token });
    assert.equal(before.status, 200);

    ctx.clock.ms = T0 + DAY + 1;
    const after = await api(ctx, 'GET', `/api/orders/${id}/care-summary`, { token: ayou.token });
    assert.equal(after.status, 403);
    assert.equal(after.body.error.code, 'GRANT_EXPIRED');
  });
});

test('J03 未中选者全程拒绝：会话/地址/详情都不含门牌', async () => {
  await withServer(async (ctx) => {
    const owner = await loginAs(ctx, 'xiaoman');
    const ayou = await loginAs(ctx, 'ayou');
    const zhou = await loginAs(ctx, 'laozhou');
    const id = await confirmedOrder(ctx, owner.token, ayou.token, {}, zhou.token);
    await api(ctx, 'POST', `/api/orders/${id}/address-share`, { token: owner.token, body: { level: 'detail' } });

    const session = await api(ctx, 'GET', `/api/orders/${id}/session`, { token: zhou.token });
    assert.equal(session.status, 409);
    assert.equal(session.body.error.code, 'SESSION_NOT_OPEN');

    const order = await api(ctx, 'GET', `/api/orders/${id}`, { token: zhou.token });
    assert.equal(order.status, 403);

    const legacy = await api(ctx, 'GET', `/api/requests/${id}/address`, { token: zhou.token });
    assert.equal(legacy.status, 403);

    const detail = await api(ctx, 'GET', `/api/services/requests/${id}`, { token: zhou.token });
    assert.equal(detail.status, 200);
    assert.equal(detail.body.address, undefined);
    assert.equal(JSON.stringify(detail.body).includes(DOOR), false);
  });
});

test('J04 拒绝取消 / 完成异议后恢复：状态未变则可继续发送与读地址', async () => {
  await withServer(async (ctx) => {
    const owner = await loginAs(ctx, 'xiaoman');
    const ayou = await loginAs(ctx, 'ayou');
    const id = await confirmedOrder(ctx, owner.token, ayou.token);
    await api(ctx, 'POST', `/api/orders/${id}/address-share`, { token: owner.token, body: { level: 'detail' } });

    await api(ctx, 'POST', `/api/orders/${id}/cancel`, { token: owner.token, body: { reason: '改期' } });
    await api(ctx, 'POST', `/api/orders/${id}/cancel/refuse`, { token: ayou.token, body: {} });
    let session = await api(ctx, 'GET', `/api/orders/${id}/session`, { token: ayou.token });
    assert.equal(session.body.session.canSend, true);
    assert.equal(session.body.address.canRead, true);

    await api(ctx, 'POST', `/api/orders/${id}/complete`, { token: ayou.token, body: {} });
    await api(ctx, 'POST', `/api/orders/${id}/complete/object`, { token: owner.token, body: { reason: '照片还没发' } });
    session = await api(ctx, 'GET', `/api/orders/${id}/session`, { token: ayou.token });
    assert.equal(session.body.session.canSend, true);
    assert.equal(session.body.order.status, 'confirmed');
    assert.equal(session.body.address.canRead, true);
  });
});

test('J05 终态 30 天后：会话归档 410、地址关闭、评价到期三者一致', async () => {
  await withServer(async (ctx) => {
    const owner = await loginAs(ctx, 'xiaoman');
    const ayou = await loginAs(ctx, 'ayou');
    const id = await confirmedOrder(ctx, owner.token, ayou.token);
    await cancel(ctx, id, owner.token, ayou.token);

    ctx.clock.ms = T0 + 30 * DAY + 1;
    const session = await api(ctx, 'GET', `/api/orders/${id}/session`, { token: ayou.token });
    assert.equal(session.status, 410);
    assert.equal(session.body.error.code, 'SESSION_ARCHIVED');

    const addr = await api(ctx, 'GET', `/api/orders/${id}/address`, { token: ayou.token });
    assert.equal(addr.status, 403);
    assert.equal(addr.body.error.code, 'ADDRESS_CLOSED');

    const review = await api(ctx, 'GET', `/api/orders/${id}/reviews`, { token: ayou.token });
    assert.equal(review.body.state.code, 'REVIEW_EXPIRED');
  });
});

test('J06 拉黑跨单：#6 订单状态仍可读，会话只留预设短语，地址与健康卡关闭', async () => {
  await withServer(async (ctx) => {
    const owner = await loginAs(ctx, 'xiaoman');
    const ayou = await loginAs(ctx, 'ayou');
    const id = await confirmedOrder(ctx, owner.token, ayou.token);
    await api(ctx, 'GET', `/api/orders/${id}/session`, { token: owner.token });
    await api(ctx, 'POST', `/api/orders/${id}/address-share`, { token: owner.token, body: { level: 'detail' } });
    await api(ctx, 'POST', `/api/orders/${id}/care-summary`, {
      token: owner.token,
      body: { allergies: '花生过敏', flags: { allergies: true }, confirmed: true }
    });
    await api(ctx, 'POST', `/api/blocks/${owner.user.id}`, { token: ayou.token, body: {} });

    // 订单状态与履约操作不受拉黑影响，避免用拉黑阻断已确认的履约
    const order = await api(ctx, 'GET', `/api/orders/${id}`, { token: ayou.token });
    assert.equal(order.status, 200);
    assert.equal(order.body.order.status, 'confirmed');
    const start = await api(ctx, 'POST', `/api/orders/${id}/start`, { token: ayou.token, body: {} });
    assert.equal(start.status, 200);

    const session = await api(ctx, 'GET', `/api/orders/${id}/session`, { token: ayou.token });
    assert.equal(session.body.presetOnly, true);
    assert.equal(session.body.health.code, 'BLOCKED');
    assert.equal(session.body.address.code, 'ADDRESS_BLOCKED');

    const free = await api(ctx, 'POST', `/api/orders/${id}/messages`, { token: ayou.token, body: { text: '到了' } });
    assert.equal(free.status, 409);
    assert.equal(free.body.error.code, 'BLOCKED_TEXT_ONLY');
    const preset = await api(ctx, 'POST', `/api/orders/${id}/messages`, { token: ayou.token, body: { preset: 'arrived' } });
    assert.equal(preset.status, 201);

    // 互评入口不受影响：拉黑不能阻止对已发生服务的评价
    await complete(ctx, id, owner.token, ayou.token);
    const review = await api(ctx, 'GET', `/api/orders/${id}/reviews`, { token: ayou.token });
    assert.equal(review.body.state.open, true);
  });
});
