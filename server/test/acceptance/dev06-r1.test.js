'use strict';

/**
 * #6 R1 返修验收：个人信用改为「近 90 天三项指标」（虚构数据）
 *
 * 覆盖派单要求：
 *  - 个人卡只展示近 90 天已完成单数、协商取消单数、服务好评率，移除完成率；
 *  - 订单按终态日期归属、评价按提交时间归属，覆盖 90 天与 Asia/Shanghai 日界；
 *  - 无人接单而失效的需求不归入任何接单方；隐藏/删除评价不计入；
 *  - 验收样例：10 条有效服务评价 8 条好评 + 1 条取消后差评 → 80%；
 *  - 个人主页一次取齐资料、信用与最近评价。
 */

const test = require('node:test');
const assert = require('node:assert');
const { startServer, api, loginAs } = require('../helpers');

const T0 = Date.parse('2026-12-04T10:00:00+08:00');
const DAY = 24 * 60 * 60 * 1000;
const TZ = 8 * 60 * 60 * 1000;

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
      address: '南宁市青秀区凤岭南路 12 号 3 栋 501',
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
    body: { message: '住附近，可以上门' }
  });
  assert.equal(app.status, 201, JSON.stringify(app.body));
  const pick = await api(ctx, 'POST', `/api/requests/${id}/select`, {
    token: ownerToken,
    body: { applicationId: app.body.application.id }
  });
  assert.equal(pick.status, 200, JSON.stringify(pick.body));
  return id;
}

/** 建一单并走到终态，双方各提交一条评价 */
async function reviewedOrder(ctx, ownerToken, providerToken, { score, outcome = 'completed', petName } = {}) {
  const id = await confirmedOrder(ctx, ownerToken, providerToken, { petName });
  if (outcome === 'completed') {
    await api(ctx, 'POST', `/api/orders/${id}/complete`, { token: providerToken, body: {} });
    await api(ctx, 'POST', `/api/orders/${id}/complete/confirm`, { token: ownerToken, body: {} });
  } else {
    await api(ctx, 'POST', `/api/orders/${id}/cancel`, { token: ownerToken, body: { reason: '临时有事' } });
    await api(ctx, 'POST', `/api/orders/${id}/cancel/consent`, { token: providerToken, body: {} });
  }
  const a = await api(ctx, 'POST', `/api/orders/${id}/reviews`, {
    token: ownerToken,
    body: { scores: { punctuality: score }, text: '虚构评价' }
  });
  assert.equal(a.status, 201, JSON.stringify(a.body));
  const b = await api(ctx, 'POST', `/api/orders/${id}/reviews`, {
    token: providerToken,
    body: { scores: { description: 5 } }
  });
  assert.equal(b.status, 201, JSON.stringify(b.body));
  return id;
}

async function creditOf(ctx, userId, token) {
  const res = await api(ctx, 'GET', `/api/users/${userId}/credit`, { token });
  assert.equal(res.status, 200, JSON.stringify(res.body));
  return res.body.credit;
}

/** 与实现同源的窗口起点，用于边界取样（先验证窗口字段再测边界） */
function expectedWindowStart(now) {
  const local = now + TZ;
  const todayStart = Math.floor(local / DAY) * DAY - TZ;
  return todayStart - 89 * DAY;
}

test('R1-01 验收样例：10 条服务评价 8 条好评 + 1 条取消后差评 → 好评率仍 80%', async () => {
  await withServer(async (ctx) => {
    const owner = await loginAs(ctx, 'xiaoman');
    const ayou = await loginAs(ctx, 'ayou');

    for (let i = 0; i < 10; i += 1) {
      await reviewedOrder(ctx, owner.token, ayou.token, {
        score: i < 8 ? 5 : 2,
        petName: `狗${i}`
      });
    }
    await reviewedOrder(ctx, owner.token, ayou.token, {
      score: 1,
      outcome: 'cancelled',
      petName: '橘子'
    });

    const credit = await creditOf(ctx, ayou.user.id, owner.token);
    assert.equal(credit.completedCount, 10);
    assert.equal(credit.cancelledCount, 1, '协商取消单独计数');
    assert.equal(credit.reviewCount, 10, '取消后评价不进服务评价分母');
    assert.equal(credit.goodCount, 8);
    assert.equal(credit.goodRate, 80);
    assert.equal(credit.cancelledReviewCount, 1);
    assert.equal(credit.sample, 'ok');
    assert.equal(credit.labels.goodRate, '80%');
    assert.equal(credit.completionRate, undefined, '个人卡不展示完成率');
    assert.equal(credit.expiredCount, undefined, '失效单不进个人信用');
  });
});

test('R1-02 90 天窗口与 Asia/Shanghai 日界：边界内计入，边界外剔除', async () => {
  await withServer(async (ctx) => {
    const owner = await loginAs(ctx, 'xiaoman');
    const ayou = await loginAs(ctx, 'ayou');
    const id = await reviewedOrder(ctx, owner.token, ayou.token, { score: 5 });

    const now = ctx.clock.ms;
    const from = expectedWindowStart(now);
    let credit = await creditOf(ctx, ayou.user.id, owner.token);
    assert.equal(Date.parse(credit.window.from), from, '窗口起点为 90 个自然日前的本地零点');
    assert.equal(credit.window.days, 90);
    assert.equal(credit.window.timezone, 'Asia/Shanghai');
    assert.equal(credit.completedCount, 1, '刚完成且在窗口内');

    const setAt = (ms) => {
      const iso = new Date(ms).toISOString();
      ctx.db.prepare('UPDATE requests SET terminal_at = ? WHERE id = ?').run(iso, id);
      ctx.db.prepare("UPDATE order_reviews SET created_at = ? WHERE order_id = ?").run(iso, id);
    };

    setAt(from);
    credit = await creditOf(ctx, ayou.user.id, owner.token);
    assert.equal(credit.completedCount, 1, '起点零点计入');
    assert.equal(credit.reviewCount, 1);

    setAt(from - 1);
    credit = await creditOf(ctx, ayou.user.id, owner.token);
    assert.equal(credit.completedCount, 0, '早 1ms 即出窗');
    assert.equal(credit.cancelledCount, 0);
    assert.equal(credit.reviewCount, 0);
    assert.equal(credit.goodRate, null);
    assert.equal(credit.labels.goodRate, '暂无记录');

    // 上海日界：本地 00:00 计入，前一秒不计
    ctx.clock.ms = Date.parse('2026-12-05T00:30:00+08:00');
    const from2 = expectedWindowStart(ctx.clock.ms);
    setAt(from2);
    credit = await creditOf(ctx, ayou.user.id, owner.token);
    assert.equal(credit.completedCount, 1, '上海本地零点计入');
    setAt(from2 - 1000);
    credit = await creditOf(ctx, ayou.user.id, owner.token);
    assert.equal(credit.completedCount, 0, '上海前一秒不计');
  });
});

test('R1-03 无人接单而失效的需求不归入任何接单方', async () => {
  await withServer(async (ctx) => {
    const owner = await loginAs(ctx, 'xiaoman');
    const ayou = await loginAs(ctx, 'ayou');

    const id = await reviewedOrder(ctx, owner.token, ayou.token, { score: 5 });
    const before = await creditOf(ctx, ayou.user.id, owner.token);

    // 另发一单，不选人，等 start_at 过去后由接口触发惰性失效
    const pet = await newPet(ctx, owner.token, '团子');
    const pub = await api(ctx, 'POST', '/api/requests', {
      token: owner.token,
      body: {
        serviceType: 'dog_walking', petId: pet.id, serviceDate: '2026-12-10',
        startTime: '10:00', endTime: '11:00', district: '青秀区',
        areaText: '南湖公园', address: '南宁市青秀区双拥路 8 号', price: '40',
        dogSize: '小型', leashNote: '普通牵引'
      }
    });
    const openId = pub.body.request.id;
    ctx.clock.ms = Date.parse('2026-12-11T09:00:00+08:00');
    const list = await api(ctx, 'GET', '/api/my/orders', { token: owner.token });
    assert.equal(list.status, 200);
    const row = ctx.db.prepare('SELECT status, selected_provider_id FROM requests WHERE id = ?').get(openId);
    assert.equal(row.status, 'expired');
    assert.equal(row.selected_provider_id, null);

    const after = await creditOf(ctx, ayou.user.id, owner.token);
    assert.equal(after.completedCount, before.completedCount);
    assert.equal(after.cancelledCount, before.cancelledCount);
    assert.equal(after.reviewCount, before.reviewCount);
    assert.equal(after.goodRate, before.goodRate);

    // 全站也没有任何接单方因这单增加计数
    const other = await creditOf(ctx, (await loginAs(ctx, 'laozhou')).user.id, owner.token);
    assert.equal(other.completedCount, 0);
    assert.equal(other.cancelledCount, 0);
    assert.equal(other.reviewCount, 0);
  });
});

test('R1-04 隐藏/删除评价不计入统计', async () => {
  await withServer(async (ctx) => {
    const owner = await loginAs(ctx, 'xiaoman');
    const ayou = await loginAs(ctx, 'ayou');

    const good = await reviewedOrder(ctx, owner.token, ayou.token, { score: 5, petName: '布丁' });
    await reviewedOrder(ctx, owner.token, ayou.token, { score: 3, petName: '橘子' });

    let credit = await creditOf(ctx, ayou.user.id, owner.token);
    assert.equal(credit.reviewCount, 2);
    assert.equal(credit.goodRate, 50);

    // 运营隐藏差评：该条不参与任何统计
    ctx.db.prepare("UPDATE order_reviews SET status = 'hidden' WHERE order_id = ? AND reviewee_id = ?")
      .run(good, ayou.user.id);
    credit = await creditOf(ctx, ayou.user.id, owner.token);
    assert.equal(credit.reviewCount, 1, '隐藏后只剩 1 条');
    assert.equal(credit.goodRate, 0, '剩下的 3 星不算好评');
    assert.equal(credit.sample, 'small');
  });
});

test('R1-05 未终态订单不计入：已确认与履约中都不进完成数', async () => {
  await withServer(async (ctx) => {
    const owner = await loginAs(ctx, 'xiaoman');
    const ayou = await loginAs(ctx, 'ayou');

    await confirmedOrder(ctx, owner.token, ayou.token);
    let credit = await creditOf(ctx, ayou.user.id, owner.token);
    assert.equal(credit.completedCount, 0);
    assert.equal(credit.cancelledCount, 0);
    assert.equal(credit.completionRate, undefined);

    const id = await confirmedOrder(ctx, owner.token, ayou.token, { petName: '橘子' });
    await api(ctx, 'POST', `/api/orders/${id}/start`, { token: ayou.token, body: {} });
    credit = await creditOf(ctx, ayou.user.id, owner.token);
    assert.equal(credit.completedCount, 0, '履约中仍不是完成单');
  });
});

test('R1-07 时限任务：无访问不执行、访问时惰性触发、重复处理幂等', async () => {
  await withServer(async (ctx) => {
    const owner = await loginAs(ctx, 'xiaoman');
    const ayou = await loginAs(ctx, 'ayou');

    /* --- 到期失效（无人接单的待接单需求） --- */
    const pet = await newPet(ctx, owner.token, '奶糖');
    const pub = await api(ctx, 'POST', '/api/requests', {
      token: owner.token,
      body: {
        serviceType: 'dog_walking', petId: pet.id, serviceDate: '2026-12-10',
        startTime: '10:00', endTime: '11:00', district: '青秀区',
        areaText: '南湖公园', address: '南宁市青秀区双拥路 8 号', price: '40',
        dogSize: '小型', leashNote: '普通牵引'
      }
    });
    const openId = pub.body.request.id;

    // 1) 无用户访问：只推进时钟，不发任何请求
    ctx.clock.ms = Date.parse('2026-12-11T09:00:00+08:00');
    let row = ctx.db.prepare('SELECT status FROM requests WHERE id = ?').get(openId);
    assert.equal(row.status, 'open', '无访问时不执行任何到期动作');
    const expiredBefore = ctx.db.prepare("SELECT COUNT(*) AS c FROM order_events WHERE type = 'expired'").get().c;
    assert.equal(expiredBefore, 0);

    // 2) 访问触发：GET /api/my/orders 走惰性判定
    await api(ctx, 'GET', '/api/my/orders', { token: owner.token });
    row = ctx.db.prepare('SELECT status, terminal_at FROM requests WHERE id = ?').get(openId);
    assert.equal(row.status, 'expired');
    assert.ok(row.terminal_at);
    const expiredNotices = () => ctx.db.prepare(
      "SELECT COUNT(*) AS c FROM notifications WHERE related_id = ? AND type = 'order_expired'"
    ).get(openId).c;
    assert.equal(expiredNotices(), 1);

    // 3) 重复处理：再访问一次 + 显式 sweep，计数与事件都不重复
    await api(ctx, 'GET', '/api/my/orders', { token: owner.token });
    await ctx.sweep();
    assert.equal(expiredNotices(), 1, '重复执行不重复通知');
    assert.equal(
      ctx.db.prepare("SELECT COUNT(*) AS c FROM order_events WHERE order_id = ? AND type = 'expired'").get(openId).c,
      1,
      '只留一条失效事件'
    );

    /* --- 24 小时自动完成 --- */
    const id = await confirmedOrder(ctx, owner.token, ayou.token, {
      petName: '橘子',
      serviceDate: '2026-12-20'
    });
    await api(ctx, 'POST', `/api/orders/${id}/complete`, { token: ayou.token, body: {} });
    ctx.clock.ms = Date.parse('2026-12-12T10:00:00+08:00');

    row = ctx.db.prepare('SELECT status FROM requests WHERE id = ?').get(id);
    assert.equal(row.status, 'confirmed', '无访问时不自动完成');

    await api(ctx, 'GET', `/api/orders/${id}`, { token: owner.token });
    row = ctx.db.prepare('SELECT status FROM requests WHERE id = ?').get(id);
    assert.equal(row.status, 'completed');
    const autoEvents = () => ctx.db.prepare(
      "SELECT COUNT(*) AS c FROM order_events WHERE order_id = ? AND type = 'completed_auto'"
    ).get(id).c;
    assert.equal(autoEvents(), 1);

    await api(ctx, 'GET', `/api/orders/${id}`, { token: owner.token });
    await ctx.sweep();
    assert.equal(autoEvents(), 1, '重复执行只留一条自动完成事件');
    assert.equal(
      ctx.db.prepare("SELECT COUNT(*) AS c FROM notifications WHERE related_id = ? AND type = 'order_completed'").get(id).c,
      2,
      '双方各一条完成通知，不因重跑增加'
    );
  });
});

test('R1-06 个人主页：一次取齐资料、信用与最近评价，含关注/拉黑状态', async () => {
  await withServer(async (ctx) => {
    const owner = await loginAs(ctx, 'xiaoman');
    const ayou = await loginAs(ctx, 'ayou');
    const zhou = await loginAs(ctx, 'laozhou');

    await reviewedOrder(ctx, owner.token, ayou.token, { score: 5 });

    const profile = await api(ctx, 'GET', `/api/users/${ayou.user.id}/profile`, { token: zhou.token });
    assert.equal(profile.status, 200, JSON.stringify(profile.body));
    assert.equal(profile.body.user.id, ayou.user.id);
    assert.equal(profile.body.user.nickname, ayou.user.nickname);
    assert.equal(profile.body.isSelf, false);
    assert.equal(profile.body.following, false);
    assert.equal(profile.body.blocked, false);
    assert.equal(profile.body.credit.completedCount, 1);
    assert.equal(profile.body.credit.goodRate, 100);
    assert.equal(profile.body.reviews.length, 1);
    assert.equal(profile.body.reviews[0].outcome, 'completed');
    assert.ok(Array.isArray(profile.body.reviews[0].dimensions));
    assert.equal(JSON.stringify(profile.body).includes('凤岭南路'), false, '主页不出现服务地址');

    await api(ctx, 'POST', `/api/community/users/${ayou.user.id}/follow`, { token: zhou.token, body: {} });
    const followed = await api(ctx, 'GET', `/api/users/${ayou.user.id}/profile`, { token: zhou.token });
    assert.equal(followed.body.following, true);

    await api(ctx, 'POST', `/api/blocks/${ayou.user.id}`, { token: zhou.token, body: {} });
    const blocked = await api(ctx, 'GET', `/api/users/${ayou.user.id}/profile`, { token: zhou.token });
    assert.equal(blocked.body.blocked, true);

    const guest = await api(ctx, 'GET', `/api/users/${ayou.user.id}/profile`);
    assert.equal(guest.status, 200, '未登录也能看公开主页');
    assert.equal(guest.body.isSelf, false);
    assert.equal(guest.body.following, false);

    const missing = await api(ctx, 'GET', '/api/users/u_not_exist/profile', { token: zhou.token });
    assert.equal(missing.status, 404);
  });
});
