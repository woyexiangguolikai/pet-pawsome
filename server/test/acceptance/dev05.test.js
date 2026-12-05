'use strict';

/**
 * D05-01～16 验收执行（虚构数据，不依赖微信凭据）
 *
 * 语义对照：PRD 5.3.3 / 5.3.4、5.2 健康授权、5.4.4 拉黑、6.2 状态机、8 权限矩阵；
 * 原型验收索引 T09-1～T09-4。
 *
 * 终态模拟：本单不含 #6 的状态操作，用例直接写 requests.status + orders.terminal_at
 * 模拟「完成/取消」落库结果；真实取消路径在 #6 与 06 联验分支覆盖。
 */

const test = require('node:test');
const assert = require('node:assert');
const { startServer, api, loginAs } = require('../helpers');

const T0 = Date.parse('2026-12-04T10:00:00+08:00');
const DAY = 24 * 60 * 60 * 1000;
const ADDRESS = '南宁市青秀区凤岭南路 12 号 3 栋 501';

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

async function confirmedOrder(ctx, ownerToken, providerToken, over = {}) {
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
      notes: '狗胆小，请轻声',
      dogSize: '中型',
      leashNote: '需短牵引',
      ...over
    }
  });
  assert.equal(pub.status, 201, JSON.stringify(pub.body));
  const id = pub.body.request.id;

  const app = await api(ctx, 'POST', `/api/requests/${id}/applications`, {
    token: providerToken,
    body: { message: '住附近，可以上门' }
  });
  assert.equal(app.status, 201, JSON.stringify(app.body));

  const pick = await api(ctx, 'POST', `/api/requests/${id}/select`, {
    token: ownerToken,
    body: { applicationId: app.body.application.id }
  });
  assert.equal(pick.status, 200, JSON.stringify(pick.body));
  return { id, applicationId: app.body.application.id };
}

/** 模拟 #6 的终态落库（状态 + 终态时间 + orders 镜像） */
function simulateTerminal(ctx, id, status = 'cancelled') {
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

/* ------------------------------ 会话准入 ------------------------------ */

test('D05-01 待接单不建立会话：发布方与申请人都是 409', async () => {
  await withServer(async (ctx) => {
    const owner = await loginAs(ctx, 'xiaoman');
    const ayou = await loginAs(ctx, 'ayou');
    const pet = await newPet(ctx, owner.token);
    const pub = await api(ctx, 'POST', '/api/requests', {
      token: owner.token,
      body: {
        serviceType: 'dog_walking', petId: pet.id, serviceDate: '2026-12-10',
        startTime: '10:00', endTime: '11:00', district: '青秀区',
        areaText: '青秀山北门', address: ADDRESS, price: '52',
        dogSize: '中型', leashNote: '需短牵引'
      }
    });
    const id = pub.body.request.id;
    await api(ctx, 'POST', `/api/requests/${id}/applications`, { token: ayou.token, body: { message: '在' } });

    for (const token of [owner.token, ayou.token]) {
      const res = await api(ctx, 'GET', `/api/orders/${id}/session`, { token });
      assert.equal(res.status, 409);
      assert.equal(res.body.error.code, 'SESSION_NOT_OPEN');
    }
    const send = await api(ctx, 'POST', `/api/orders/${id}/messages`, { token: owner.token, body: { text: '你好' } });
    assert.equal(send.status, 409);
  });
});

test('D05-02 未中选者与游客被拒绝，且不暴露会话是否存在', async () => {
  await withServer(async (ctx) => {
    const owner = await loginAs(ctx, 'xiaoman');
    const ayou = await loginAs(ctx, 'ayou');
    const zhou = await loginAs(ctx, 'laozhou');
    const { id } = await confirmedOrder(ctx, owner.token, ayou.token);
    await api(ctx, 'POST', `/api/requests/${id}/applications`, { token: zhou.token, body: { message: '也来' } });

    const loser = await api(ctx, 'GET', `/api/orders/${id}/session`, { token: zhou.token });
    assert.equal(loser.status, 403);
    assert.equal(loser.body.error.code, 'FORBIDDEN');

    const guest = await api(ctx, 'GET', `/api/orders/${id}/session`);
    assert.equal(guest.status, 401);

    const loserSend = await api(ctx, 'POST', `/api/orders/${id}/messages`, { token: zhou.token, body: { text: '插一句' } });
    assert.equal(loserSend.status, 403);

    const missing = await api(ctx, 'GET', '/api/orders/rq_not_exist/session', { token: zhou.token });
    assert.equal(missing.status, 404);
  });
});

test('D05-03 已确认双方可进入会话，头部含本单摘要与对方信息', async () => {
  await withServer(async (ctx) => {
    const owner = await loginAs(ctx, 'xiaoman');
    const ayou = await loginAs(ctx, 'ayou');
    const { id } = await confirmedOrder(ctx, owner.token, ayou.token);

    const o = await api(ctx, 'GET', `/api/orders/${id}/session`, { token: owner.token });
    assert.equal(o.status, 200, JSON.stringify(o.body));
    assert.equal(o.body.viewer, 'owner');
    assert.equal(o.body.order.status, 'confirmed');
    assert.equal(o.body.order.serviceLabel, '遛狗');
    assert.equal(o.body.order.petName, '布丁');
    assert.equal(o.body.order.price, '52');
    assert.equal(o.body.peer.id, ayou.user.id);
    assert.equal(o.body.session.canSend, true);
    assert.ok(o.body.session.openedAt);
    assert.equal(o.body.address.canRead, true, '发布方始终可读自己的地址');
    assert.equal(o.body.address.code, 'OWNER');
    assert.equal(JSON.stringify(o.body.messages), '[]');
    assert.equal(JSON.stringify(o.body).includes('凤岭南路'), false, '会话头部不带门牌');
    assert.equal(o.headers.get('cache-control'), 'no-store');

    const p = await api(ctx, 'GET', `/api/orders/${id}/session`, { token: ayou.token });
    assert.equal(p.status, 200);
    assert.equal(p.body.viewer, 'provider');
    assert.equal(p.body.peer.id, owner.user.id);
  });
});

/* ------------------------------ 消息 ------------------------------ */

test('D05-04 文本消息双方可见且按时间顺序，空内容与超长被拒', async () => {
  await withServer(async (ctx) => {
    const owner = await loginAs(ctx, 'xiaoman');
    const ayou = await loginAs(ctx, 'ayou');
    const { id } = await confirmedOrder(ctx, owner.token, ayou.token);

    const empty = await api(ctx, 'POST', `/api/orders/${id}/messages`, { token: owner.token, body: { text: '   ' } });
    assert.equal(empty.status, 400);
    assert.equal(empty.body.error.code, 'CONTENT_EMPTY');

    const long = await api(ctx, 'POST', `/api/orders/${id}/messages`, { token: owner.token, body: { text: '好'.repeat(1001) } });
    assert.equal(long.status, 400);
    assert.equal(long.body.error.code, 'CONTENT_TOO_LONG');

    ctx.clock.ms = T0 + 1000;
    const one = await api(ctx, 'POST', `/api/orders/${id}/messages`, {
      token: owner.token,
      body: { text: '牵引绳在门口鞋柜第二层' }
    });
    assert.equal(one.status, 201, JSON.stringify(one.body));
    assert.equal(one.body.message.senderId, owner.user.id);

    ctx.clock.ms = T0 + 2000;
    const two = await api(ctx, 'POST', `/api/orders/${id}/messages`, {
      token: ayou.token,
      body: { text: '收到，我 10 点前到' }
    });
    assert.equal(two.status, 201);

    const list = await api(ctx, 'GET', `/api/orders/${id}/messages`, { token: ayou.token });
    assert.equal(list.status, 200);
    assert.deepEqual(list.body.items.map((m) => m.text), ['牵引绳在门口鞋柜第二层', '收到，我 10 点前到']);
    assert.equal(list.body.readOnly, false);
  });
});

test('D05-05 消息命中内容规则即拒绝且不落库（站外引流 / 隐私泄露）', async () => {
  await withServer(async (ctx) => {
    const owner = await loginAs(ctx, 'xiaoman');
    const ayou = await loginAs(ctx, 'ayou');
    const { id } = await confirmedOrder(ctx, owner.token, ayou.token);

    const wx = await api(ctx, 'POST', `/api/orders/${id}/messages`, {
      token: owner.token,
      body: { text: '加微信联系，价格好说' }
    });
    assert.equal(wx.status, 422);
    assert.equal(wx.body.error.code, 'MODERATION_BLOCKED');
    assert.equal(wx.body.error.fields.reason, '站外引流');

    const phone = await api(ctx, 'POST', `/api/orders/${id}/messages`, {
      token: ayou.token,
      body: { text: '我的手机 13800138000' }
    });
    assert.equal(phone.status, 422);
    assert.equal(phone.body.error.fields.reason, '隐私泄露');

    const count = ctx.db.prepare('SELECT COUNT(*) AS c FROM order_messages WHERE order_id = ?').get(id).c;
    assert.equal(count, 0, '被拦截的消息不得落库');
  });
});

test('D05-06 重复提交同一 idemKey 只产生一条消息', async () => {
  await withServer(async (ctx) => {
    const owner = await loginAs(ctx, 'xiaoman');
    const ayou = await loginAs(ctx, 'ayou');
    const { id } = await confirmedOrder(ctx, owner.token, ayou.token);

    const first = await api(ctx, 'POST', `/api/orders/${id}/messages`, {
      token: owner.token,
      body: { text: '我到了', idemKey: 'msg-1' }
    });
    assert.equal(first.status, 201);
    const second = await api(ctx, 'POST', `/api/orders/${id}/messages`, {
      token: owner.token,
      body: { text: '我到了', idemKey: 'msg-1' }
    });
    assert.equal(second.status, 200);
    assert.equal(second.body.replayed, true);
    assert.equal(second.body.message.id, first.body.message.id);
    assert.equal(ctx.db.prepare('SELECT COUNT(*) AS c FROM order_messages WHERE order_id = ?').get(id).c, 1);
  });
});

/* ------------------------------ 地址 ------------------------------ */

test('D05-07 未分享地址：接单方读不到门牌，地址卡只有区县与模糊地点', async () => {
  await withServer(async (ctx) => {
    const owner = await loginAs(ctx, 'xiaoman');
    const ayou = await loginAs(ctx, 'ayou');
    const zhou = await loginAs(ctx, 'laozhou');
    const { id } = await confirmedOrder(ctx, owner.token, ayou.token);

    const res = await api(ctx, 'GET', `/api/orders/${id}/address`, { token: ayou.token });
    assert.equal(res.status, 200, '中选但未分享：可读区县，不可读门牌');
    assert.equal(res.body.address, '');
    assert.equal(res.body.canRead, false);
    assert.equal(res.body.code, 'ADDRESS_NOT_SHARED');
    assert.equal(res.body.district, '青秀区');

    const session = await api(ctx, 'GET', `/api/orders/${id}/session`, { token: ayou.token });
    assert.equal(session.body.address.canRead, false);
    assert.equal(session.body.address.shared, false);
    assert.equal(JSON.stringify(session.body).includes('凤岭南路'), false);

    // #4 遗留入口与详情页同口径：都是 200 + 无门牌
    const legacy = await api(ctx, 'GET', `/api/requests/${id}/address`, { token: ayou.token });
    assert.equal(legacy.status, 200);
    assert.equal(legacy.body.address, '');
    assert.equal(legacy.body.code, 'ADDRESS_NOT_SHARED');

    const detail = await api(ctx, 'GET', `/api/services/requests/${id}`, { token: ayou.token });
    assert.equal(detail.status, 200);
    assert.equal(detail.body.address.canRead, false);
    assert.equal(JSON.stringify(detail.body).includes('凤岭南路'), false);

    const outsider = await api(ctx, 'GET', `/api/orders/${id}/address`, { token: zhou.token });
    assert.equal(outsider.status, 403);
  });
});

test('D05-08 发布方主动分享详细地址后，仅本单接单方可读全文', async () => {
  await withServer(async (ctx) => {
    const owner = await loginAs(ctx, 'xiaoman');
    const ayou = await loginAs(ctx, 'ayou');
    const zhou = await loginAs(ctx, 'laozhou');
    const { id } = await confirmedOrder(ctx, owner.token, ayou.token);
    await api(ctx, 'GET', `/api/orders/${id}/session`, { token: owner.token });

    const share = await api(ctx, 'POST', `/api/orders/${id}/address-share`, {
      token: owner.token,
      body: { level: 'detail' }
    });
    assert.equal(share.status, 201, JSON.stringify(share.body));
    assert.equal(share.body.share.level, 'detail');
    assert.equal(share.body.message.kind, 'address');

    const read = await api(ctx, 'GET', `/api/orders/${id}/address`, { token: ayou.token });
    assert.equal(read.status, 200);
    assert.equal(read.body.address, ADDRESS);
    assert.equal(read.headers.get('cache-control'), 'no-store');

    const messages = await api(ctx, 'GET', `/api/orders/${id}/messages`, { token: ayou.token });
    const card = messages.body.items.find((m) => m.kind === 'address');
    assert.ok(card, '会话里应有地址卡');
    assert.equal(card.address.text, ADDRESS);
    assert.equal(card.address.closed, false);

    const outsider = await api(ctx, 'GET', `/api/orders/${id}/address`, { token: zhou.token });
    assert.equal(outsider.status, 403);

    const provider = await api(ctx, 'POST', `/api/orders/${id}/address-share`, { token: ayou.token, body: {} });
    assert.equal(provider.status, 403, '只有发布方可以分享');
  });
});

test('D05-09 只分享到小区：接单方拿到区县与模糊地点，仍无门牌', async () => {
  await withServer(async (ctx) => {
    const owner = await loginAs(ctx, 'xiaoman');
    const ayou = await loginAs(ctx, 'ayou');
    const { id } = await confirmedOrder(ctx, owner.token, ayou.token);
    await api(ctx, 'GET', `/api/orders/${id}/session`, { token: owner.token });

    const share = await api(ctx, 'POST', `/api/orders/${id}/address-share`, {
      token: owner.token,
      body: { level: 'area' }
    });
    assert.equal(share.status, 201);
    assert.equal(share.body.share.level, 'area');

    const read = await api(ctx, 'GET', `/api/orders/${id}/address`, { token: ayou.token });
    assert.equal(read.status, 200);
    assert.equal(read.body.level, 'area');
    assert.equal(read.body.address, '', '只分享到小区时不返回门牌');
    assert.equal(read.body.canRead, false);
    assert.equal(read.body.code, 'SHARED_AREA');
    assert.equal(read.body.areaText, '青秀山北门');

    // 旧接口与详情页同口径
    const legacy = await api(ctx, 'GET', `/api/requests/${id}/address`, { token: ayou.token });
    assert.equal(legacy.status, 200);
    assert.equal(legacy.body.address, '');
    assert.equal(legacy.body.code, 'SHARED_AREA');

    const session = await api(ctx, 'GET', `/api/orders/${id}/session`, { token: ayou.token });
    assert.equal(session.body.address.level, 'area');
    assert.equal(session.body.address.canRead, false);
    const card = session.body.messages.find((m) => m.kind === 'address');
    assert.ok(card);
    assert.equal(card.address.text, '');
    assert.equal(card.address.areaText, '青秀区 青秀山北门');
    assert.equal(JSON.stringify(session.body).includes('凤岭南路'), false);
  });
});

test('D05-10 撤回地址分享后立即失效，历史地址卡不再回显门牌', async () => {
  await withServer(async (ctx) => {
    const owner = await loginAs(ctx, 'xiaoman');
    const ayou = await loginAs(ctx, 'ayou');
    const { id } = await confirmedOrder(ctx, owner.token, ayou.token);
    await api(ctx, 'GET', `/api/orders/${id}/session`, { token: owner.token });
    await api(ctx, 'POST', `/api/orders/${id}/address-share`, { token: owner.token, body: { level: 'detail' } });

    const revoke = await api(ctx, 'POST', `/api/orders/${id}/address-share/revoke`, { token: owner.token, body: {} });
    assert.equal(revoke.status, 200);
    assert.equal(revoke.body.share.shared, false);
    assert.ok(revoke.body.share.revokedAt);

    const read = await api(ctx, 'GET', `/api/orders/${id}/address`, { token: ayou.token });
    assert.equal(read.status, 403);
    assert.equal(read.body.error.code, 'ADDRESS_REVOKED');

    const legacy = await api(ctx, 'GET', `/api/requests/${id}/address`, { token: ayou.token });
    assert.equal(legacy.status, 403);
    assert.equal(legacy.body.error.code, 'ADDRESS_REVOKED');

    const session = await api(ctx, 'GET', `/api/orders/${id}/session`, { token: ayou.token });
    const card = session.body.messages.find((m) => m.kind === 'address');
    assert.equal(card.address.closed, true);
    assert.equal(card.address.text, '');
    assert.equal(JSON.stringify(session.body).includes('凤岭南路'), false);
  });
});

/* ------------------------------ 健康摘要 ------------------------------ */

test('D05-11 健康摘要按单授权：未授权 403、授权后仅授权字段、撤销后立即失效', async () => {
  await withServer(async (ctx) => {
    const owner = await loginAs(ctx, 'xiaoman');
    const ayou = await loginAs(ctx, 'ayou');
    const { id } = await confirmedOrder(ctx, owner.token, ayou.token);
    await api(ctx, 'GET', `/api/orders/${id}/session`, { token: owner.token });

    const before = await api(ctx, 'GET', `/api/orders/${id}/care-summary`, { token: ayou.token });
    assert.equal(before.status, 403);
    assert.equal(before.body.error.code, 'GRANT_REQUIRED');

    const grant = await api(ctx, 'POST', `/api/orders/${id}/care-summary`, {
      token: owner.token,
      body: { allergies: '花生过敏', limits: '不进卧室', meds: '', flags: { allergies: true, limits: true }, confirmed: true }
    });
    assert.equal(grant.status, 200, JSON.stringify(grant.body));

    const view = await api(ctx, 'GET', `/api/orders/${id}/care-summary`, { token: ayou.token });
    assert.equal(view.status, 200);
    assert.equal(view.body.summary.fields.allergies.text, '花生过敏');
    assert.equal(view.body.summary.fields.limits.text, '不进卧室');
    assert.equal(view.body.summary.fields.meds.provided, false, '未授权字段不返回内容');

    const session = await api(ctx, 'GET', `/api/orders/${id}/session`, { token: ayou.token });
    assert.equal(session.body.health.code, 'GRANTED');

    await api(ctx, 'POST', `/api/orders/${id}/care-summary/revoke`, { token: owner.token, body: {} });
    const revoked = await api(ctx, 'GET', `/api/orders/${id}/care-summary`, { token: ayou.token });
    assert.equal(revoked.status, 403);
    assert.equal(revoked.body.error.code, 'GRANT_REVOKED');
  });
});

/* ------------------------------ 终态收紧 ------------------------------ */

test('D05-12 终态后会话只读：可读历史但不能发送', async () => {
  await withServer(async (ctx) => {
    const owner = await loginAs(ctx, 'xiaoman');
    const ayou = await loginAs(ctx, 'ayou');
    const { id } = await confirmedOrder(ctx, owner.token, ayou.token);
    await api(ctx, 'POST', `/api/orders/${id}/messages`, { token: owner.token, body: { text: '明天见' } });

    simulateTerminal(ctx, id, 'cancelled');

    const session = await api(ctx, 'GET', `/api/orders/${id}/session`, { token: ayou.token });
    assert.equal(session.status, 200, '终态后仍可查看历史');
    assert.equal(session.body.session.readOnly, true);
    assert.equal(session.body.session.canSend, false);
    assert.equal(session.body.session.code, 'SESSION_READ_ONLY');
    assert.ok(session.body.order.terminal);
    assert.equal(session.body.messages.length, 1, '历史消息仍可读');

    const send = await api(ctx, 'POST', `/api/orders/${id}/messages`, { token: ayou.token, body: { text: '还能发吗' } });
    assert.equal(send.status, 409);
    assert.equal(send.body.error.code, 'SESSION_READ_ONLY');
    assert.equal(ctx.db.prepare('SELECT COUNT(*) AS c FROM order_messages WHERE order_id = ?').get(id).c, 1);

    const share = await api(ctx, 'POST', `/api/orders/${id}/address-share`, { token: owner.token, body: {} });
    assert.equal(share.status, 409, '终态后不能再分享地址');
    assert.equal(share.body.error.code, 'ADDRESS_CLOSED');
  });
});

test('D05-13 终态后地址立即关闭：接口 403、历史地址卡不再回显门牌', async () => {
  await withServer(async (ctx) => {
    const owner = await loginAs(ctx, 'xiaoman');
    const ayou = await loginAs(ctx, 'ayou');
    const { id } = await confirmedOrder(ctx, owner.token, ayou.token);
    await api(ctx, 'GET', `/api/orders/${id}/session`, { token: owner.token });
    await api(ctx, 'POST', `/api/orders/${id}/address-share`, { token: owner.token, body: { level: 'detail' } });

    const ok = await api(ctx, 'GET', `/api/orders/${id}/address`, { token: ayou.token });
    assert.equal(ok.status, 200);

    simulateTerminal(ctx, id, 'completed');

    const closed = await api(ctx, 'GET', `/api/orders/${id}/address`, { token: ayou.token });
    assert.equal(closed.status, 403);
    assert.equal(closed.body.error.code, 'ADDRESS_CLOSED');
    assert.equal(JSON.stringify(closed.body).includes('凤岭南路'), false);

    // #4 遗留接口同样拒绝（已确认之外的状态）
    const legacy = await api(ctx, 'GET', `/api/requests/${id}/address`, { token: ayou.token });
    assert.equal(legacy.status, 403);

    const session = await api(ctx, 'GET', `/api/orders/${id}/session`, { token: ayou.token });
    const card = session.body.messages.find((m) => m.kind === 'address');
    assert.equal(card.address.closed, true);
    assert.equal(card.address.text, '');
    assert.equal(card.address.code, 'ADDRESS_CLOSED');
    assert.equal(JSON.stringify(session.body).includes('凤岭南路'), false);

    const ownerRead = await api(ctx, 'GET', `/api/orders/${id}/address`, { token: owner.token });
    assert.equal(ownerRead.status, 200, '发布方仍可读自己的地址');
    assert.equal(ownerRead.body.address, ADDRESS);
  });
});

test('D05-14 终态 30 天后会话归档，接口不再返回消息', async () => {
  await withServer(async (ctx) => {
    const owner = await loginAs(ctx, 'xiaoman');
    const ayou = await loginAs(ctx, 'ayou');
    const { id } = await confirmedOrder(ctx, owner.token, ayou.token);
    await api(ctx, 'POST', `/api/orders/${id}/messages`, { token: owner.token, body: { text: '留个记录' } });
    simulateTerminal(ctx, id, 'cancelled');

    ctx.clock.ms = T0 + 30 * DAY - 1;
    const before = await api(ctx, 'GET', `/api/orders/${id}/session`, { token: owner.token });
    assert.equal(before.status, 200, '30 天内仍可读');

    ctx.clock.ms = T0 + 30 * DAY + 1;
    const after = await api(ctx, 'GET', `/api/orders/${id}/session`, { token: owner.token });
    assert.equal(after.status, 410);
    assert.equal(after.body.error.code, 'SESSION_ARCHIVED');

    const messages = await api(ctx, 'GET', `/api/orders/${id}/messages`, { token: owner.token });
    assert.equal(messages.status, 410);
  });
});

test('D05-15 取消与完成同样收紧；未匹配关闭不建立会话', async () => {
  await withServer(async (ctx) => {
    const owner = await loginAs(ctx, 'xiaoman');
    const ayou = await loginAs(ctx, 'ayou');

    for (const status of ['cancelled', 'completed', 'expired']) {
      const { id } = await confirmedOrder(ctx, owner.token, ayou.token, { petName: `狗-${status}` });
      await api(ctx, 'GET', `/api/orders/${id}/session`, { token: owner.token });
      simulateTerminal(ctx, id, status);
      const s = await api(ctx, 'GET', `/api/orders/${id}/session`, { token: ayou.token });
      assert.equal(s.body.session.readOnly, true, `${status} 应只读`);
      const addr = await api(ctx, 'GET', `/api/orders/${id}/address`, { token: ayou.token });
      assert.equal(addr.body.error.code, 'ADDRESS_CLOSED', `${status} 地址应关闭`);
    }

    // 未匹配关闭：发布方直接关闭，不产生会话
    const pet = await newPet(ctx, owner.token, '橘子');
    const pub = await api(ctx, 'POST', '/api/requests', {
      token: owner.token,
      body: {
        serviceType: 'dog_walking', petId: pet.id, serviceDate: '2026-12-11',
        startTime: '10:00', endTime: '11:00', district: '青秀区',
        areaText: '南湖公园', address: ADDRESS, price: '40',
        dogSize: '小型', leashNote: '普通牵引'
      }
    });
    const openId = pub.body.request.id;
    await api(ctx, 'POST', `/api/requests/${openId}/close`, { token: owner.token, body: {} });
    const closed = await api(ctx, 'GET', `/api/orders/${openId}/session`, { token: owner.token });
    assert.equal(closed.status, 409);
    assert.equal(closed.body.error.code, 'SESSION_NOT_OPEN');
  });
});

test('D05-16 拉黑期间仅预设短语：自由文本与图片被拒，地址与健康卡不再展示', async () => {
  await withServer(async (ctx) => {
    const owner = await loginAs(ctx, 'xiaoman');
    const ayou = await loginAs(ctx, 'ayou');
    const { id } = await confirmedOrder(ctx, owner.token, ayou.token);
    await api(ctx, 'POST', `/api/orders/${id}/address-share`, { token: owner.token, body: { level: 'detail' } });
    await api(ctx, 'POST', `/api/orders/${id}/care-summary`, {
      token: owner.token,
      body: { allergies: '花生过敏', flags: { allergies: true }, confirmed: true }
    });

    const block = await api(ctx, 'POST', `/api/blocks/${owner.user.id}`, { token: ayou.token, body: {} });
    assert.equal(block.status, 200, JSON.stringify(block.body));

    const session = await api(ctx, 'GET', `/api/orders/${id}/session`, { token: ayou.token });
    assert.equal(session.status, 200, '既有订单仍可进入');
    assert.equal(session.body.blocked, true);
    assert.equal(session.body.presetOnly, true);
    assert.ok(session.body.presets.length >= 3, '拉黑期间给出预设短语');
    assert.equal(session.body.health.code, 'BLOCKED', '健康卡停止展示');
    assert.equal(session.body.address.canRead, false);
    assert.equal(session.body.address.code, 'ADDRESS_BLOCKED');
    assert.equal(JSON.stringify(session.body).includes('凤岭南路'), false);

    const send = await api(ctx, 'POST', `/api/orders/${id}/messages`, { token: ayou.token, body: { text: '按原计划进行' } });
    assert.equal(send.status, 409);
    assert.equal(send.body.error.code, 'BLOCKED_TEXT_ONLY');

    const image = await api(ctx, 'POST', `/api/orders/${id}/messages`, {
      token: ayou.token,
      body: { images: ['https://example.com/a.png'] }
    });
    assert.equal(image.status, 409);
    assert.equal(image.body.error.code, 'BLOCKED_MEDIA');

    const preset = await api(ctx, 'POST', `/api/orders/${id}/messages`, {
      token: ayou.token,
      body: { preset: 'arrived' }
    });
    assert.equal(preset.status, 201, '预设短语仍可发送');
    assert.equal(preset.body.message.text, '我已到达约定地点。');
    assert.equal(preset.body.message.preset, 'arrived');

    // 拉黑期间不新增地址
    const share = await api(ctx, 'POST', `/api/orders/${id}/address-share`, { token: owner.token, body: { level: 'detail' } });
    assert.equal(share.status, 409);
    assert.equal(share.body.error.code, 'ADDRESS_BLOCKED');

    const read = await api(ctx, 'GET', `/api/orders/${id}/address`, { token: ayou.token });
    assert.equal(read.status, 403);
    assert.equal(read.body.error.code, 'ADDRESS_BLOCKED');

    const caps = await api(ctx, 'GET', `/api/capabilities?peerId=${owner.user.id}`, { token: ayou.token });
    assert.equal(caps.body.capabilities.newSession, false, '新会话仍被阻止');
  });
});
