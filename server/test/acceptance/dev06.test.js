'use strict';

/**
 * D06-01～18 验收执行（虚构数据，不依赖微信凭据）
 *
 * 语义对照：PRD 5.3.5 / 5.3.6 / 5.3.7、6.2 状态机、6.3 评价流程、8 权限矩阵；
 * 原型验收索引 T10-1～T10-5、T11-1～T11-5。
 *
 * 不覆盖：支付/担保/轨迹（本单不做）、会话与地址（#5）、
 * 真实订阅消息与运营申诉处理台（#10）。
 */

const test = require('node:test');
const assert = require('node:assert');
const { startServer, api, loginAs } = require('../helpers');

const T0 = Date.parse('2026-12-04T10:00:00+08:00');
const DAY = 24 * 60 * 60 * 1000;

async function withServer(fn, overrides = {}) {
  const clock = { ms: T0 };
  const ctx = await startServer({ now: () => clock.ms, ...overrides });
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

async function publish(ctx, token, petId, over = {}) {
  return api(ctx, 'POST', '/api/requests', {
    token,
    body: {
      serviceType: 'dog_walking',
      petId,
      serviceDate: '2026-12-10',
      startTime: '10:00',
      endTime: '11:00',
      district: '青秀区',
      areaText: '青秀山北门',
      address: '南宁市青秀区凤岭南路 12 号 3 栋 501',
      price: '52',
      notes: '狗胆小，请轻声',
      dogSize: '中型',
      leashNote: '需短牵引',
      ...over
    }
  });
}

/** 建一条已确认订单：owner 发布 → provider 申请 → owner 选人 */
async function confirmedOrder(ctx, ownerToken, providerToken, over = {}) {
  const pet = await newPet(ctx, ownerToken, over.petName || '布丁');
  const pub = await publish(ctx, ownerToken, pet.id, over);
  assert.equal(pub.status, 201, JSON.stringify(pub.body));
  const request = pub.body.request;

  const app = await api(ctx, 'POST', `/api/requests/${request.id}/applications`, {
    token: providerToken,
    body: { message: '住附近，可以上门' }
  });
  assert.equal(app.status, 201, JSON.stringify(app.body));

  const pick = await api(ctx, 'POST', `/api/requests/${request.id}/select`, {
    token: ownerToken,
    body: { applicationId: app.body.application.id }
  });
  assert.equal(pick.status, 200, JSON.stringify(pick.body));

  return { id: request.id, request: pick.body.request, applicationId: app.body.application.id };
}

function notifyTypes(ctx, token) {
  return api(ctx, 'GET', '/api/notifications', { token }).then((r) => r.body.items.map((n) => n.type));
}

/* ------------------------------ 状态流转 ------------------------------ */

test('D06-01 已确认可开始履约：任一方发起即进入履约中，重复开始 409，非参与人 403', async () => {
  await withServer(async (ctx) => {
    const owner = await loginAs(ctx, 'xiaoman');
    const ayou = await loginAs(ctx, 'ayou');
    const zhou = await loginAs(ctx, 'laozhou');
    const { id } = await confirmedOrder(ctx, owner.token, ayou.token);

    const detail = await api(ctx, 'GET', `/api/orders/${id}`, { token: ayou.token });
    assert.equal(detail.status, 200);
    assert.equal(detail.body.order.status, 'confirmed');
    assert.equal(detail.body.order.viewer, 'provider');
    assert.equal(detail.body.order.flow.canStart, true);

    const start = await api(ctx, 'POST', `/api/orders/${id}/start`, { token: ayou.token, body: {} });
    assert.equal(start.status, 200, JSON.stringify(start.body));
    assert.equal(start.body.order.status, 'in_progress');
    assert.equal(start.body.order.statusLabel, '履约中');

    const again = await api(ctx, 'POST', `/api/orders/${id}/start`, { token: owner.token, body: {} });
    assert.equal(again.status, 409);
    assert.equal(again.body.error.code, 'ORDER_STATE_CHANGED');

    const row = ctx.db.prepare('SELECT status, in_progress_at FROM requests WHERE id = ?').get(id);
    assert.equal(row.status, 'in_progress');
    assert.ok(row.in_progress_at);

    const outsider = await api(ctx, 'GET', `/api/orders/${id}`, { token: zhou.token });
    assert.equal(outsider.status, 403);
    assert.equal(outsider.body.error.code, 'FORBIDDEN');
  });
});

test('D06-02 完成需对方确认：申请后状态不变，确认后已完成并写终态与镜像', async () => {
  await withServer(async (ctx) => {
    const owner = await loginAs(ctx, 'xiaoman');
    const ayou = await loginAs(ctx, 'ayou');
    const { id } = await confirmedOrder(ctx, owner.token, ayou.token);

    const req = await api(ctx, 'POST', `/api/orders/${id}/complete`, { token: ayou.token, body: {} });
    assert.equal(req.status, 200);
    assert.equal(req.body.order.status, 'confirmed', '申请完成不改状态');
    assert.equal(req.body.order.flow.completion.byMe, true);

    const self = await api(ctx, 'POST', `/api/orders/${id}/complete/confirm`, { token: ayou.token, body: {} });
    assert.equal(self.status, 409);
    assert.equal(self.body.error.code, 'SELF_CONFIRM');

    const ownerView = await api(ctx, 'GET', `/api/orders/${id}`, { token: owner.token });
    assert.equal(ownerView.body.order.flow.completion.byMe, false);
    assert.equal(ownerView.body.order.flow.canConfirm, true);
    assert.equal(ownerView.body.order.flow.canObject, true);

    const done = await api(ctx, 'POST', `/api/orders/${id}/complete/confirm`, { token: owner.token, body: {} });
    assert.equal(done.status, 200, JSON.stringify(done.body));
    assert.equal(done.body.order.status, 'completed');
    assert.equal(done.body.order.terminal, true);
    assert.ok(done.body.order.terminalAt);
    assert.equal(done.body.order.rules.readOnly, true);

    const row = ctx.db.prepare('SELECT status, terminal_at FROM requests WHERE id = ?').get(id);
    assert.equal(row.status, 'completed');
    assert.ok(row.terminal_at);
    const mirror = ctx.db.prepare('SELECT * FROM orders WHERE id = ?').get(id);
    assert.ok(mirror, '应写入 orders 镜像供照护摘要到期判定');
    assert.equal(mirror.status, 'completed');
    assert.equal(mirror.terminal_at, row.terminal_at);
    assert.equal(mirror.provider_id, ayou.user.id);

    const types = await notifyTypes(ctx, ayou.token);
    assert.ok(types.includes('order_completed'), '双方应收到完成通知');

    const closed = await api(ctx, 'POST', `/api/orders/${id}/start`, { token: owner.token, body: {} });
    assert.equal(closed.status, 409, '终态后不能再开始');
  });
});

test('D06-03 完成异议保持原状态并记录原因，异议后可重新申请完成', async () => {
  await withServer(async (ctx) => {
    const owner = await loginAs(ctx, 'xiaoman');
    const ayou = await loginAs(ctx, 'ayou');
    const { id } = await confirmedOrder(ctx, owner.token, ayou.token);

    await api(ctx, 'POST', `/api/orders/${id}/start`, { token: ayou.token, body: {} });
    await api(ctx, 'POST', `/api/orders/${id}/complete`, { token: ayou.token, body: {} });

    const obj = await api(ctx, 'POST', `/api/orders/${id}/complete/object`, {
      token: owner.token,
      body: { reason: '没有看到遛狗照片，先核对一下' }
    });
    assert.equal(obj.status, 200, JSON.stringify(obj.body));
    assert.equal(obj.body.order.status, 'in_progress', '异议后保持履约中');
    assert.equal(obj.body.order.flow.completion, null);
    assert.equal(obj.body.order.flow.canComplete, true);

    const flow = ctx.db.prepare('SELECT * FROM order_flows WHERE order_id = ?').get(id);
    assert.equal(flow.objection_reason, '没有看到遛狗照片，先核对一下');
    assert.ok(flow.objected_at);
    assert.equal(flow.completion_requester_id, null);

    const types = await notifyTypes(ctx, ayou.token);
    assert.ok(types.includes('completion_objected'));

    const again = await api(ctx, 'POST', `/api/orders/${id}/complete`, { token: owner.token, body: {} });
    assert.equal(again.status, 200, '异议后允许重新发起完成');

    const empty = await api(ctx, 'POST', `/api/orders/${id}/complete/object`, {
      token: ayou.token,
      body: { reason: '' }
    });
    assert.equal(empty.status, 400);
    assert.ok(empty.body.error.fields.reason);
  });
});

test('D06-04 完成申请 24 小时无异议自动完成，边界按服务端时钟判定', async () => {
  await withServer(async (ctx) => {
    const owner = await loginAs(ctx, 'xiaoman');
    const ayou = await loginAs(ctx, 'ayou');
    const { id } = await confirmedOrder(ctx, owner.token, ayou.token);

    await api(ctx, 'POST', `/api/orders/${id}/complete`, { token: ayou.token, body: {} });

    ctx.clock.ms = T0 + DAY - 1;
    const before = await api(ctx, 'GET', `/api/orders/${id}`, { token: owner.token });
    assert.equal(before.body.order.status, 'confirmed', '未满 24 小时不自动完成');

    ctx.clock.ms = T0 + DAY + 1;
    const after = await api(ctx, 'GET', `/api/orders/${id}`, { token: owner.token });
    assert.equal(after.body.order.status, 'completed');
    assert.ok(after.body.order.terminalAt);

    const row = ctx.db.prepare('SELECT status, terminal_at FROM requests WHERE id = ?').get(id);
    assert.equal(row.status, 'completed');
    assert.equal(row.terminal_at, new Date(T0 + DAY + 1).toISOString());

    const types = await notifyTypes(ctx, owner.token);
    assert.ok(types.includes('order_completed'));
  });
});

/* ------------------------------ 取消协商 ------------------------------ */

test('D06-05 取消需对方同意：未同意前状态与终态时间都不变，且不能开始履约', async () => {
  await withServer(async (ctx) => {
    const owner = await loginAs(ctx, 'xiaoman');
    const ayou = await loginAs(ctx, 'ayou');
    const zhou = await loginAs(ctx, 'laozhou');
    const { id } = await confirmedOrder(ctx, owner.token, ayou.token);

    const ask = await api(ctx, 'POST', `/api/orders/${id}/cancel`, {
      token: owner.token,
      body: { reason: '临时出差，时间对不上' }
    });
    assert.equal(ask.status, 200, JSON.stringify(ask.body));
    assert.equal(ask.body.order.status, 'confirmed', '未同意前保持已确认');
    assert.equal(ask.body.order.flow.cancel.byMe, true);
    assert.equal(ask.body.order.flow.cancel.reason, '临时出差，时间对不上');

    const peer = await api(ctx, 'GET', `/api/orders/${id}`, { token: ayou.token });
    assert.equal(peer.body.order.status, 'confirmed');
    assert.equal(peer.body.order.flow.cancel.byMe, false);
    assert.equal(peer.body.order.flow.canConsent, true);
    assert.equal(peer.body.order.flow.canRefuse, true);

    const row = ctx.db.prepare('SELECT status, terminal_at FROM requests WHERE id = ?').get(id);
    assert.equal(row.status, 'confirmed');
    assert.equal(row.terminal_at, null, '未同意前不得写终态时间');
    const mirror = ctx.db.prepare('SELECT * FROM orders WHERE id = ?').get(id);
    assert.equal(mirror.terminal_at, null, '镜像也不得提前写终态');

    const start = await api(ctx, 'POST', `/api/orders/${id}/start`, { token: owner.token, body: {} });
    assert.equal(start.status, 409);
    assert.equal(start.body.error.code, 'CANCEL_PENDING');

    const outsider = await api(ctx, 'POST', `/api/orders/${id}/cancel`, {
      token: zhou.token,
      body: { reason: '我来取消' }
    });
    assert.equal(outsider.status, 403);

    const again = await api(ctx, 'POST', `/api/orders/${id}/cancel`, {
      token: owner.token,
      body: { reason: '再发一次' }
    });
    assert.equal(again.status, 200, '同一方重复发起按幂等处理');
    const flow = ctx.db.prepare('SELECT * FROM order_flows WHERE order_id = ?').get(id);
    assert.equal(flow.cancel_reason, '再发一次');
  });
});

test('D06-06 同意取消即终态：双方可互评，自己不能同意自己的取消', async () => {
  await withServer(async (ctx) => {
    const owner = await loginAs(ctx, 'xiaoman');
    const ayou = await loginAs(ctx, 'ayou');
    const { id } = await confirmedOrder(ctx, owner.token, ayou.token);

    await api(ctx, 'POST', `/api/orders/${id}/cancel`, { token: owner.token, body: { reason: '计划有变' } });

    const self = await api(ctx, 'POST', `/api/orders/${id}/cancel/consent`, { token: owner.token, body: {} });
    assert.equal(self.status, 409);
    assert.equal(self.body.error.code, 'SELF_CONSENT');

    const done = await api(ctx, 'POST', `/api/orders/${id}/cancel/consent`, { token: ayou.token, body: {} });
    assert.equal(done.status, 200, JSON.stringify(done.body));
    assert.equal(done.body.order.status, 'cancelled');
    assert.equal(done.body.order.review.open, true);
    assert.equal(done.body.order.review.outcome, 'cancelled');

    const row = ctx.db.prepare('SELECT status, terminal_at FROM requests WHERE id = ?').get(id);
    assert.equal(row.status, 'cancelled');
    assert.ok(row.terminal_at);
    assert.equal(ctx.db.prepare('SELECT terminal_at FROM orders WHERE id = ?').get(id).terminal_at, row.terminal_at);

    const types = await notifyTypes(ctx, owner.token);
    assert.ok(types.includes('order_cancelled'));
  });
});

test('D06-07 拒绝取消：状态不变、记录拒绝时间，发起方可再次协商', async () => {
  await withServer(async (ctx) => {
    const owner = await loginAs(ctx, 'xiaoman');
    const ayou = await loginAs(ctx, 'ayou');
    const { id } = await confirmedOrder(ctx, owner.token, ayou.token);

    await api(ctx, 'POST', `/api/orders/${id}/start`, { token: ayou.token, body: {} });
    await api(ctx, 'POST', `/api/orders/${id}/cancel`, { token: owner.token, body: { reason: '想改约' } });

    const refuse = await api(ctx, 'POST', `/api/orders/${id}/cancel/refuse`, { token: ayou.token, body: {} });
    assert.equal(refuse.status, 200);
    assert.equal(refuse.body.order.status, 'in_progress', '拒绝后保持履约中');
    assert.equal(refuse.body.order.flow.cancel, null);
    assert.ok(refuse.body.order.flow.cancelRefusedAt);

    const flow = ctx.db.prepare('SELECT * FROM order_flows WHERE order_id = ?').get(id);
    assert.equal(flow.cancel_refused_by, ayou.user.id);
    assert.equal(flow.cancel_agreed_at, null);

    const types = await notifyTypes(ctx, owner.token);
    assert.ok(types.includes('cancel_refused'));

    const retry = await api(ctx, 'POST', `/api/orders/${id}/cancel`, { token: owner.token, body: { reason: '还是想取消' } });
    assert.equal(retry.status, 200, '拒绝后可再次发起');
    assert.equal(retry.body.order.status, 'in_progress');
  });
});

test('D06-08 待接单关闭为已取消但不开互评；已失效同样不开互评', async () => {
  await withServer(async (ctx) => {
    const owner = await loginAs(ctx, 'xiaoman');
    const ayou = await loginAs(ctx, 'ayou');
    const pet = await newPet(ctx, owner.token);
    const pub = await publish(ctx, owner.token, pet.id);
    const id = pub.body.request.id;

    const closed = await api(ctx, 'POST', `/api/requests/${id}/close`, { token: owner.token, body: {} });
    assert.equal(closed.status, 200);
    assert.equal(closed.body.request.status, 'cancelled');

    const win = await api(ctx, 'GET', `/api/orders/${id}/reviews`, { token: owner.token });
    assert.equal(win.status, 200);
    assert.equal(win.body.state.open, false);
    assert.equal(win.body.state.code, 'REVIEW_NOT_AVAILABLE');

    const review = await api(ctx, 'POST', `/api/orders/${id}/reviews`, {
      token: owner.token,
      body: { scores: { punctuality: 5 } }
    });
    assert.equal(review.status, 409, '未匹配关闭不得评价');
    assert.equal(review.body.error.code, 'REVIEW_NOT_AVAILABLE');

    // 已失效：发布后将时钟推过服务开始时间
    const pet2 = await newPet(ctx, owner.token, '橘子');
    const pub2 = await publish(ctx, owner.token, pet2.id, { serviceDate: '2026-12-06' });
    const id2 = pub2.body.request.id;
    ctx.clock.ms = Date.parse('2026-12-06T10:00:01+08:00');
    const exp = await api(ctx, 'GET', `/api/orders/${id2}`, { token: owner.token });
    assert.equal(exp.body.order.status, 'expired');
    assert.equal(exp.body.order.review.open, false);
    assert.equal(exp.body.order.review.code, 'REVIEW_NOT_AVAILABLE');
    assert.equal(ctx.db.prepare('SELECT status FROM requests WHERE id = ?').get(id2).status, 'expired');
  });
});

/* ------------------------------ 评价 ------------------------------ */

test('D06-09 评价窗口 7 天：截止前可评，到点即关闭且不可补评', async () => {
  await withServer(async (ctx) => {
    const owner = await loginAs(ctx, 'xiaoman');
    const ayou = await loginAs(ctx, 'ayou');
    const { id } = await confirmedOrder(ctx, owner.token, ayou.token);
    await api(ctx, 'POST', `/api/orders/${id}/complete`, { token: ayou.token, body: {} });
    await api(ctx, 'POST', `/api/orders/${id}/complete/confirm`, { token: owner.token, body: {} });

    ctx.clock.ms = T0 + 7 * DAY - 1;
    const open = await api(ctx, 'GET', `/api/orders/${id}/reviews`, { token: owner.token });
    assert.equal(open.body.state.open, true);
    assert.equal(open.body.state.deadline, new Date(T0 + 7 * DAY).toISOString());

    ctx.clock.ms = T0 + 7 * DAY + 1;
    const closed = await api(ctx, 'GET', `/api/orders/${id}/reviews`, { token: owner.token });
    assert.equal(closed.body.state.open, false);
    assert.equal(closed.body.state.code, 'REVIEW_EXPIRED');

    const late = await api(ctx, 'POST', `/api/orders/${id}/reviews`, {
      token: owner.token,
      body: { scores: { punctuality: 5 } }
    });
    assert.equal(late.status, 409);
    assert.equal(late.body.error.code, 'REVIEW_EXPIRED');
    const count = ctx.db.prepare('SELECT COUNT(*) AS c FROM order_reviews WHERE order_id = ?').get(id).c;
    assert.equal(count, 0);
  });
});

test('D06-10 每单每方向 1 条：重复提交与修改均拒绝，非参与人 403', async () => {
  await withServer(async (ctx) => {
    const owner = await loginAs(ctx, 'xiaoman');
    const ayou = await loginAs(ctx, 'ayou');
    const zhou = await loginAs(ctx, 'laozhou');
    const { id } = await confirmedOrder(ctx, owner.token, ayou.token);
    await api(ctx, 'POST', `/api/orders/${id}/complete`, { token: ayou.token, body: {} });
    await api(ctx, 'POST', `/api/orders/${id}/complete/confirm`, { token: owner.token, body: {} });

    const mine = await api(ctx, 'POST', `/api/orders/${id}/reviews`, {
      token: owner.token,
      body: { scores: { punctuality: 5, execution: 4 }, text: '很准时，狗也开心' }
    });
    assert.equal(mine.status, 201, JSON.stringify(mine.body));
    assert.equal(mine.body.review.overall, 4.5);
    assert.deepEqual(mine.body.review.dimensions.map((d) => d.label), ['守时', '沟通', '照护执行']);

    const dup = await api(ctx, 'POST', `/api/orders/${id}/reviews`, {
      token: owner.token,
      body: { scores: { punctuality: 1 } }
    });
    assert.equal(dup.status, 409);
    assert.equal(dup.body.error.code, 'REVIEW_EXISTS');

    const peer = await api(ctx, 'POST', `/api/orders/${id}/reviews`, {
      token: ayou.token,
      body: { scores: { description: 5 }, text: '需求写得很清楚' }
    });
    assert.equal(peer.status, 201);
    assert.deepEqual(peer.body.review.dimensions.map((d) => d.label), ['需求描述', '沟通', '现场配合']);

    const outsider = await api(ctx, 'POST', `/api/orders/${id}/reviews`, {
      token: zhou.token,
      body: { scores: { punctuality: 5 } }
    });
    assert.equal(outsider.status, 403);

    assert.equal(ctx.db.prepare('SELECT COUNT(*) AS c FROM order_reviews WHERE order_id = ?').get(id).c, 2);
  });
});

test('D06-11 评价双盲：一方提交后对方不可见，双方提交后同时公开', async () => {
  await withServer(async (ctx) => {
    const owner = await loginAs(ctx, 'xiaoman');
    const ayou = await loginAs(ctx, 'ayou');
    const { id } = await confirmedOrder(ctx, owner.token, ayou.token);
    await api(ctx, 'POST', `/api/orders/${id}/complete`, { token: ayou.token, body: {} });
    await api(ctx, 'POST', `/api/orders/${id}/complete/confirm`, { token: owner.token, body: {} });

    await api(ctx, 'POST', `/api/orders/${id}/reviews`, {
      token: owner.token,
      body: { scores: { punctuality: 4 }, text: '第二次来得稍晚' }
    });

    const providerView = await api(ctx, 'GET', `/api/orders/${id}/reviews`, { token: ayou.token });
    assert.equal(providerView.body.peer, null, '对方评价暂不可见');
    assert.equal(providerView.body.pendingReveal, true);
    assert.equal(JSON.stringify(providerView.body).includes('第二次来得稍晚'), false);

    await api(ctx, 'POST', `/api/orders/${id}/reviews`, {
      token: ayou.token,
      body: { scores: { description: 5 }, text: '沟通顺利' }
    });

    const ownerView = await api(ctx, 'GET', `/api/orders/${id}/reviews`, { token: owner.token });
    assert.ok(ownerView.body.peer, '双方提交后互相可见');
    assert.equal(ownerView.body.peer.text, '沟通顺利');
    assert.equal(ownerView.body.pendingReveal, false);

    const providerAfter = await api(ctx, 'GET', `/api/orders/${id}/reviews`, { token: ayou.token });
    assert.equal(providerAfter.body.peer.text, '第二次来得稍晚');
  });
});

test('D06-12 取消后评价单独计口径：不计入完成率与好评率，只计取消后评价', async () => {
  await withServer(async (ctx) => {
    const owner = await loginAs(ctx, 'xiaoman');
    const ayou = await loginAs(ctx, 'ayou');
    const { id } = await confirmedOrder(ctx, owner.token, ayou.token);
    await api(ctx, 'POST', `/api/orders/${id}/cancel`, { token: owner.token, body: { reason: '临时有事' } });
    await api(ctx, 'POST', `/api/orders/${id}/cancel/consent`, { token: ayou.token, body: {} });

    const a = await api(ctx, 'POST', `/api/orders/${id}/reviews`, {
      token: owner.token,
      body: { scores: { communication: 5 }, text: '取消也说清楚了' }
    });
    assert.equal(a.status, 201, JSON.stringify(a.body));
    assert.equal(a.body.review.outcome, 'cancelled');
    await api(ctx, 'POST', `/api/orders/${id}/reviews`, {
      token: ayou.token,
      body: { scores: { cooperation: 4 }, text: '理解临时变动' }
    });

    const credit = await api(ctx, 'GET', `/api/users/${ayou.user.id}/credit`, { token: owner.token });
    assert.equal(credit.status, 200);
    assert.equal(credit.body.credit.cancelledCount, 1);
    assert.equal(credit.body.credit.completedCount, 0);
    assert.equal(credit.body.credit.goodRate, null, '取消评价不计入服务好评率');
    assert.equal(credit.body.credit.reviewCount, 0);
    assert.equal(credit.body.credit.cancelledReviewCount, 1);
    assert.equal(credit.body.credit.labels.goodRate, '暂无记录');
  });
});

test('D06-13 评分校验：至少一项、1–5 整数、文字上限，聚合分按已评维度平均', async () => {
  await withServer(async (ctx) => {
    const owner = await loginAs(ctx, 'xiaoman');
    const ayou = await loginAs(ctx, 'ayou');
    const { id } = await confirmedOrder(ctx, owner.token, ayou.token);
    await api(ctx, 'POST', `/api/orders/${id}/complete`, { token: ayou.token, body: {} });
    await api(ctx, 'POST', `/api/orders/${id}/complete/confirm`, { token: owner.token, body: {} });

    const none = await api(ctx, 'POST', `/api/orders/${id}/reviews`, { token: owner.token, body: { scores: {} } });
    assert.equal(none.status, 400);
    assert.ok(none.body.error.fields.scores);

    const bad = await api(ctx, 'POST', `/api/orders/${id}/reviews`, {
      token: owner.token,
      body: { scores: { punctuality: 6, communication: 2.5 } }
    });
    assert.equal(bad.status, 400);
    assert.ok(bad.body.error.fields.punctuality);
    assert.ok(bad.body.error.fields.communication);

    const long = await api(ctx, 'POST', `/api/orders/${id}/reviews`, {
      token: owner.token,
      body: { scores: { punctuality: 5 }, text: '好'.repeat(301) }
    });
    assert.equal(long.status, 400);
    assert.ok(long.body.error.fields.text);

    const ok = await api(ctx, 'POST', `/api/orders/${id}/reviews`, {
      token: owner.token,
      body: { scores: { punctuality: 5, communication: 4, execution: 4 }, tags: ['准时', '照护细心'] }
    });
    assert.equal(ok.status, 201);
    assert.equal(ok.body.review.overall, 4.3);
  });
});

test('D06-14 信用汇总：完成率、好评率、样本提示与 90 天口径', async () => {
  await withServer(async (ctx) => {
    const owner = await loginAs(ctx, 'xiaoman');
    const ayou = await loginAs(ctx, 'ayou');
    const zhou = await loginAs(ctx, 'laozhou');

    // 两单完成（5 星 / 3 星）+ 一单取消
    for (let i = 0; i < 2; i += 1) {
      const { id } = await confirmedOrder(ctx, owner.token, ayou.token, { petName: `狗${i}` });
      await api(ctx, 'POST', `/api/orders/${id}/complete`, { token: ayou.token, body: {} });
      await api(ctx, 'POST', `/api/orders/${id}/complete/confirm`, { token: owner.token, body: {} });
      await api(ctx, 'POST', `/api/orders/${id}/reviews`, {
        token: owner.token,
        body: { scores: { punctuality: i === 0 ? 5 : 3 } }
      });
      await api(ctx, 'POST', `/api/orders/${id}/reviews`, {
        token: ayou.token,
        body: { scores: { description: 4 } }
      });
    }
    const cancelled = await confirmedOrder(ctx, owner.token, ayou.token, { petName: '橘子' });
    await api(ctx, 'POST', `/api/orders/${cancelled.id}/cancel`, { token: owner.token, body: { reason: '改期' } });
    await api(ctx, 'POST', `/api/orders/${cancelled.id}/cancel/consent`, { token: ayou.token, body: {} });

    const credit = (await api(ctx, 'GET', `/api/users/${ayou.user.id}/credit`, { token: zhou.token })).body.credit;
    assert.equal(credit.completedCount, 2);
    assert.equal(credit.cancelledCount, 1, '协商取消单独展示');
    assert.equal(credit.completionRate, undefined, '首版个人卡不再展示完成率');
    assert.equal(credit.goodRate, 50, '5 星 1 条 / 2 条有效 = 50%');
    assert.equal(credit.reviewCount, 2);
    assert.equal(credit.sample, 'small', '少于 5 条标注样本较少');
    assert.equal(credit.labels.sample, '样本较少');
    assert.equal(credit.window.days, 90);
    assert.equal(credit.window.timezone, 'Asia/Shanghai');
    assert.equal(credit.hasData, true);

    const nobody = await api(ctx, 'GET', `/api/users/${zhou.user.id}/credit`, { token: owner.token });
    assert.equal(nobody.body.credit.goodRate, null);
    assert.equal(nobody.body.credit.labels.goodRate, '暂无记录');
    assert.equal(nobody.body.credit.completedCount, 0);
    assert.equal(nobody.body.credit.cancelledCount, 0);
    assert.equal(nobody.body.credit.hasData, false);
  });
});

test('D06-15 信用只展示不排序：查看信用前后大厅顺序不变', async () => {
  await withServer(async (ctx) => {
    const owner = await loginAs(ctx, 'xiaoman');
    const ayou = await loginAs(ctx, 'ayou');
    const zhou = await loginAs(ctx, 'laozhou');
    const pet = await newPet(ctx, owner.token);
    const one = (await publish(ctx, owner.token, pet.id)).body.request;
    ctx.clock.ms = T0 + 1000;
    const two = (await publish(ctx, owner.token, pet.id, { notes: '第二条' })).body.request;

    const before = await api(ctx, 'GET', '/api/services/requests');
    await api(ctx, 'GET', `/api/users/${ayou.user.id}/credit`, { token: zhou.token });
    const after = await api(ctx, 'GET', '/api/services/requests');
    assert.deepEqual(before.body.items.map((x) => x.id), after.body.items.map((x) => x.id));
    assert.deepEqual(after.body.items.map((x) => x.id), [two.id, one.id], '仍按发布时间倒序');
  });
});

test('D06-16 评价申诉：被评价人 7 天内可申诉一次，申诉不删除评价', async () => {
  await withServer(async (ctx) => {
    const owner = await loginAs(ctx, 'xiaoman');
    const ayou = await loginAs(ctx, 'ayou');
    const zhou = await loginAs(ctx, 'laozhou');
    const { id } = await confirmedOrder(ctx, owner.token, ayou.token);
    await api(ctx, 'POST', `/api/orders/${id}/complete`, { token: ayou.token, body: {} });
    await api(ctx, 'POST', `/api/orders/${id}/complete/confirm`, { token: owner.token, body: {} });

    const review = await api(ctx, 'POST', `/api/orders/${id}/reviews`, {
      token: owner.token,
      body: { scores: { punctuality: 2 }, text: '迟到了半小时' }
    });
    const reviewId = review.body.review.id;

    const notTarget = await api(ctx, 'POST', `/api/reviews/${reviewId}/appeal`, {
      token: zhou.token,
      body: { reason: '我也要申诉' }
    });
    assert.equal(notTarget.status, 403);

    const short = await api(ctx, 'POST', `/api/reviews/${reviewId}/appeal`, {
      token: ayou.token,
      body: { reason: '短' }
    });
    assert.equal(short.status, 400);

    const ok = await api(ctx, 'POST', `/api/reviews/${reviewId}/appeal`, {
      token: ayou.token,
      body: { reason: '当天路况管制，已提前说明' }
    });
    assert.equal(ok.status, 201, JSON.stringify(ok.body));
    assert.equal(ok.body.appealStatus, 'submitted');

    const dup = await api(ctx, 'POST', `/api/reviews/${reviewId}/appeal`, {
      token: ayou.token,
      body: { reason: '再申诉一次' }
    });
    assert.equal(dup.status, 409);

    const still = await api(ctx, 'GET', `/api/orders/${id}/reviews`, { token: owner.token });
    assert.ok(still.body.mine, '申诉不删除评价');
    assert.equal(still.body.mine.appealStatus, 'submitted');
    assert.equal(ctx.db.prepare('SELECT COUNT(*) AS c FROM order_reviews WHERE order_id = ?').get(id).c, 1);
  });
});

/* ------------------------------ 终态与失效 ------------------------------ */

test('D06-17 终态后所有状态操作拒绝，未中选申请人全程不可操作', async () => {
  await withServer(async (ctx) => {
    const owner = await loginAs(ctx, 'xiaoman');
    const ayou = await loginAs(ctx, 'ayou');
    const zhou = await loginAs(ctx, 'laozhou');
    const { id } = await confirmedOrder(ctx, owner.token, ayou.token);

    // 老周申请但未中选
    const app = await api(ctx, 'POST', `/api/requests/${id}/applications`, { token: zhou.token, body: { message: '也来' } });
    assert.equal(app.status, 409, '已确认后不能再申请');

    await api(ctx, 'POST', `/api/orders/${id}/cancel`, { token: owner.token, body: { reason: '不做了' } });
    await api(ctx, 'POST', `/api/orders/${id}/cancel/consent`, { token: ayou.token, body: {} });

    for (const [path, body] of [
      ['/start', {}],
      ['/complete', {}],
      ['/complete/confirm', {}],
      ['/complete/object', { reason: '有异议' }],
      ['/cancel', { reason: '再来' }],
      ['/cancel/consent', {}],
      ['/cancel/refuse', {}]
    ]) {
      const res = await api(ctx, 'POST', `/api/orders/${id}${path}`, { token: owner.token, body });
      assert.equal(res.status, 409, `${path} 应拒绝，实际 ${res.status}`);
    }

    // 地址关闭的具体 code 由 #5 决定（#5 R1 起为 ADDRESS_CLOSED），本单只断言拒绝
    const addr = await api(ctx, 'GET', `/api/requests/${id}/address`, { token: ayou.token });
    assert.equal(addr.status, 403, '终态后接单方不能再读地址');
    assert.equal(JSON.stringify(addr.body).includes('凤岭南路'), false);

    const outsider = await api(ctx, 'GET', `/api/orders/${id}`, { token: zhou.token });
    assert.equal(outsider.status, 403, '未中选者看不到订单详情');
  });
});

test('D06-18 超过服务开始时间仍待接单自动失效，通知双方且不能再申请/选人', async () => {
  await withServer(async (ctx) => {
    const owner = await loginAs(ctx, 'xiaoman');
    const ayou = await loginAs(ctx, 'ayou');
    const pet = await newPet(ctx, owner.token);
    const pub = await publish(ctx, owner.token, pet.id, { serviceDate: '2026-12-06' });
    const id = pub.body.request.id;

    const app = await api(ctx, 'POST', `/api/requests/${id}/applications`, { token: ayou.token, body: { message: '可以' } });
    assert.equal(app.status, 201);

    ctx.clock.ms = Date.parse('2026-12-06T10:00:00+08:00') + 1;
    const mine = await api(ctx, 'GET', '/api/my/orders', { token: owner.token });
    const hit = mine.body.items.find((x) => x.id === id);
    assert.ok(hit, '我的订单应包含该单');
    assert.equal(hit.status, 'expired');

    const row = ctx.db.prepare('SELECT status, terminal_at FROM requests WHERE id = ?').get(id);
    assert.equal(row.status, 'expired');
    assert.ok(row.terminal_at);

    const deny = await api(ctx, 'POST', `/api/requests/${id}/applications`, { token: ayou.token, body: { message: '补一个' } });
    assert.equal(deny.status, 409);
    assert.equal(deny.body.error.code, 'REQUEST_STATE_CHANGED');

    const ownerNotes = await notifyTypes(ctx, owner.token);
    assert.ok(ownerNotes.includes('order_expired'));
    const providerNotes = await notifyTypes(ctx, ayou.token);
    assert.ok(providerNotes.includes('order_expired'), '申请人也应收到失效通知');

    const openList = await api(ctx, 'GET', '/api/services/requests');
    assert.equal(openList.body.items.some((x) => x.id === id), false, '失效后不进入大厅');
  });
});
