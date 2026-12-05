'use strict';

/**
 * #7 验收：站内消息、订阅模板授权与健康提醒调度（虚构数据）
 *
 * 覆盖派单要求：
 *  - 事件去重：同一次状态变化重复触发，只留一条站内消息；
 *  - 无可用微信订阅授权时，站内仍可查，且不向微信发送（不产生 sent 投递记录）；
 *  - 订阅模板授权与消耗：一次授权换一次发送，配额用完不再发；
 *  - 到期前 7 天、1 天各一条，重复扫描幂等；
 *  - 修改到期日后旧任务不再触发；
 *  - 发送时点按 Asia/Shanghai 09:00 判定，覆盖 08:59:59 与 09:00:00 边界；
 *  - 消息中心的分类筛选、未读计数、跳转与标记已读。
 */

const test = require('node:test');
const assert = require('node:assert');
const { startServer, api, loginAs } = require('../helpers');

const T0 = Date.parse('2026-12-05T08:00:00+08:00'); // 上海 12-05 08:00
const DAY = 24 * 60 * 60 * 1000;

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
    body: { name, species: 'dog', sex: 'female', visibility: 'private' }
  });
  assert.equal(res.status, 201, JSON.stringify(res.body));
  return res.body.pet;
}

async function setHealth(ctx, token, petId, patch) {
  const res = await api(ctx, 'PATCH', `/api/pets/${petId}/health`, { token, body: patch });
  assert.equal(res.status, 200, JSON.stringify(res.body));
  return res.body.health;
}

async function publishSelected(ctx, ownerToken, providerToken, over = {}) {
  const pet = await newPet(ctx, ownerToken, over.petName || '布丁');
  const pub = await api(ctx, 'POST', '/api/requests', {
    token: ownerToken,
    body: {
      serviceType: 'dog_walking',
      petId: pet.id,
      serviceDate: '2026-12-20',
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
  return { requestId: id, applicationId: app.body.application.id };
}

async function notes(ctx, token, query = '') {
  const res = await api(ctx, 'GET', `/api/notifications${query}`, { token });
  assert.equal(res.status, 200, JSON.stringify(res.body));
  return res.body;
}

function deliveries(ctx, userId, outcome) {
  return ctx.db.prepare(
    'SELECT * FROM notification_deliveries WHERE user_id = ? AND outcome = ? ORDER BY created_at'
  ).all(userId, outcome);
}

test('D07-01 事件去重：选中事件重复触发只留一条站内消息', async () => {
  await withServer(async (ctx) => {
    const owner = await loginAs(ctx, 'xiaoman');
    const ayou = await loginAs(ctx, 'ayou');
    const { requestId } = await publishSelected(ctx, owner.token, ayou.token);

    const first = await notes(ctx, ayou.token);
    const selected = first.items.filter((n) => n.type === 'application_selected');
    assert.equal(selected.length, 1, '被选中者应收到一条选中通知');

    // 幂等重放：同一申请再选一次不改变业务状态，也不应产生第二条通知
    const again = await api(ctx, 'POST', `/api/requests/${requestId}/select`, {
      token: owner.token,
      body: { applicationId: selected[0].payload.applicationId }
    });
    assert.ok([200, 409].includes(again.status), String(again.status));

    const after = await notes(ctx, ayou.token);
    assert.equal(after.items.filter((n) => n.type === 'application_selected').length, 1);
    assert.equal(
      ctx.db.prepare("SELECT COUNT(*) AS c FROM notifications WHERE recipient_id = ? AND type = 'application_selected'")
        .get(ayou.user.id).c,
      1
    );
  });
});

test('D07-02 无订阅授权：站内仍可查，且不向微信发送', async () => {
  await withServer(async (ctx) => {
    const owner = await loginAs(ctx, 'xiaoman');
    const ayou = await loginAs(ctx, 'ayou');
    await publishSelected(ctx, owner.token, ayou.token);

    // 未授权时订阅状态为 none
    const subs = await api(ctx, 'GET', '/api/subscriptions', { token: ayou.token });
    assert.equal(subs.status, 200);
    assert.equal(subs.body.items.find((t) => t.key === 'order_status').status, 'none');

    // 冲刷一次 outbox：应当只记 skipped/no_grant，没有任何 sent
    await ctx.sweep();
    const box = ctx.db.prepare(
      "SELECT * FROM notification_outbox WHERE user_id = ? AND template_key = 'order_status'"
    ).all(ayou.user.id);
    assert.equal(box.length, 1, '选中事件应排入一次微信投递');
    assert.equal(box[0].status, 'skipped');
    assert.equal(box[0].reason, 'no_grant');
    assert.equal(deliveries(ctx, ayou.user.id, 'sent').length, 0, '未授权不得产生已发送记录');

    // 站内消息仍然可查，且带跳转
    const list = await notes(ctx, ayou.token);
    const hit = list.items.find((n) => n.type === 'application_selected');
    assert.ok(hit, '未授权也要能在站内看到');
    assert.equal(hit.link, `/pages/order-detail/index?id=${hit.relatedId}`);
  });
});

test('D07-03 订阅授权与消耗：一次授权只换一次发送，配额用完不再发', async () => {
  await withServer(async (ctx) => {
    const owner = await loginAs(ctx, 'xiaoman');
    const ayou = await loginAs(ctx, 'ayou');

    const grant = await api(ctx, 'POST', '/api/subscriptions/grant', {
      token: ayou.token,
      body: { templateKey: 'order_status', result: 'accept', source: 'order-detail' }
    });
    assert.equal(grant.status, 200, JSON.stringify(grant.body));
    assert.equal(grant.body.quota, 1);

    await publishSelected(ctx, owner.token, ayou.token);
    await ctx.sweep();

    const sent = deliveries(ctx, ayou.user.id, 'sent');
    assert.equal(sent.length, 1, '有授权时应尝试一次发送');
    assert.equal(sent[0].simulated, 1, '本地为模拟发送，不代表真实触达');
    const after = await api(ctx, 'GET', '/api/subscriptions', { token: ayou.token });
    assert.equal(after.body.items.find((t) => t.key === 'order_status').quota, 0, '配额应被消耗');

    // 第二个事件（同一模板）没有配额：只发站内，微信跳过
    const owner2 = await loginAs(ctx, 'another_owner');
    await publishSelected(ctx, owner2.token, ayou.token, { petName: '橘子' });
    await ctx.sweep();
    assert.equal(deliveries(ctx, ayou.user.id, 'sent').length, 1, '配额用完后不得再发');
    const skipped = ctx.db.prepare(
      "SELECT * FROM notification_outbox WHERE user_id = ? AND status = 'skipped' ORDER BY created_at DESC"
    ).all(ayou.user.id);
    assert.ok(skipped.some((row) => row.reason === 'no_quota'), '应记录 no_quota 跳过原因');
  });
});

test('D07-04 提醒节点：到期前 7 天、1 天各一条，重复扫描幂等', async () => {
  await withServer(async (ctx) => {
    const owner = await loginAs(ctx, 'xiaoman');
    const pet = await newPet(ctx, owner.token);
    ctx.clock.ms = Date.parse('2026-12-05T08:00:00+08:00');
    await setHealth(ctx, owner.token, pet.id, { nextVaccineAt: '2026-12-12' });

    const tasks = ctx.db.prepare('SELECT * FROM reminder_tasks WHERE pet_id = ? ORDER BY node DESC').all(pet.id);
    assert.equal(tasks.length, 2, '7 天与 1 天各排一条');
    assert.equal(tasks[0].fire_at, '2026-12-05T01:00:00.000Z', '7 天节点应在上海 12-05 09:00');
    assert.equal(tasks[1].fire_at, '2026-12-11T01:00:00.000Z', '1 天节点应在上海 12-11 09:00');

    // 08:00 尚未到点
    await ctx.sweep();
    assert.equal((await notes(ctx, owner.token)).items.filter((n) => n.type === 'reminder_vaccine').length, 0);

    // 09:00 到点，发一条
    ctx.clock.ms = Date.parse('2026-12-05T09:00:00+08:00');
    await ctx.sweep();
    let list = await notes(ctx, owner.token);
    assert.equal(list.items.filter((n) => n.type === 'reminder_vaccine').length, 1);

    // 重复扫描不产生第二条，任务也不再是 pending
    await ctx.sweep();
    await ctx.sweep();
    list = await notes(ctx, owner.token);
    assert.equal(list.items.filter((n) => n.type === 'reminder_vaccine').length, 1);
    const sentTasks = ctx.db.prepare("SELECT * FROM reminder_tasks WHERE pet_id = ? AND status = 'sent'").all(pet.id);
    assert.equal(sentTasks.length, 1);
  });
});

test('D07-05 改期后旧任务不触发，新日期按新排期重建', async () => {
  await withServer(async (ctx) => {
    const owner = await loginAs(ctx, 'xiaoman');
    const pet = await newPet(ctx, owner.token);
    await setHealth(ctx, owner.token, pet.id, { nextVaccineAt: '2026-12-12' });

    // 改到 12-20：旧的 12-12 两个节点作废
    await setHealth(ctx, owner.token, pet.id, { nextVaccineAt: '2026-12-20' });
    const rows = ctx.db.prepare('SELECT * FROM reminder_tasks WHERE pet_id = ? ORDER BY due_date, node').all(pet.id);
    const oldOnes = rows.filter((r) => r.due_date === '2026-12-12');
    assert.equal(oldOnes.length, 2);
    assert.ok(oldOnes.every((r) => r.status === 'cancelled'), '旧日期任务应全部作废');

    const newOnes = rows.filter((r) => r.due_date === '2026-12-20');
    assert.equal(newOnes.length, 2);
    assert.deepEqual(newOnes.map((r) => r.node).sort((a, b) => a - b), [1, 7]);
    assert.ok(newOnes.every((r) => r.status === 'pending'));

    // 推进到旧日期之后：不得出现以旧日期为内容的提醒
    ctx.clock.ms = Date.parse('2026-12-12T10:00:00+08:00');
    await ctx.sweep();
    const list = await notes(ctx, owner.token);
    const stale = list.items.filter((n) => n.type === 'reminder_vaccine' && n.payload.dueDate === '2026-12-12');
    assert.equal(stale.length, 0, '改期后旧任务不能再触发');
  });
});

test('D07-06 发送时点边界：上海 08:59:59 不发，09:00:00 发', async () => {
  await withServer(async (ctx) => {
    const owner = await loginAs(ctx, 'xiaoman');
    const pet = await newPet(ctx, owner.token);
    await setHealth(ctx, owner.token, pet.id, { nextDewormAt: '2026-12-12' });

    ctx.clock.ms = Date.parse('2026-12-05T08:59:59+08:00');
    await ctx.sweep();
    assert.equal((await notes(ctx, owner.token)).items.filter((n) => n.type === 'reminder_deworm').length, 0);

    ctx.clock.ms = Date.parse('2026-12-05T09:00:00+08:00');
    await ctx.sweep();
    const list = await notes(ctx, owner.token);
    const hit = list.items.find((n) => n.type === 'reminder_deworm');
    assert.ok(hit, '09:00 应发出驱虫提醒');
    assert.equal(hit.link, `/pages/pet-edit/index?id=${pet.id}`);
    // 文案不含病史等敏感字段
    assert.equal(JSON.stringify(hit).includes('过敏'), false);
  });
});

test('D07-07 消息中心：分类、未读计数、跳转与标记已读', async () => {
  await withServer(async (ctx) => {
    const owner = await loginAs(ctx, 'xiaoman');
    const ayou = await loginAs(ctx, 'ayou');
    const pet = await newPet(ctx, owner.token);
    await setHealth(ctx, owner.token, pet.id, { nextVaccineAt: '2026-12-12' });
    await publishSelected(ctx, owner.token, ayou.token);

    ctx.clock.ms = Date.parse('2026-12-05T09:00:00+08:00');
    await ctx.sweep();

    const all = await notes(ctx, owner.token);
    assert.equal(all.unread, all.items.filter((n) => !n.readAt).length);
    assert.ok(all.items.some((n) => n.category === 'reminder'));
    assert.ok(all.items.some((n) => n.category === 'order'));

    const onlyReminder = await notes(ctx, owner.token, '?category=reminder');
    assert.ok(onlyReminder.items.every((n) => n.category === 'reminder'));
    // 未读数按分类统计的是全局未读，不随筛选变化，便于在入口处直接显示角标
    assert.ok(onlyReminder.unreadByCategory.reminder >= 1);
    assert.equal(onlyReminder.unreadByCategory.order, all.unreadByCategory.order);

    const bad = await api(ctx, 'GET', '/api/notifications?category=nope', { token: owner.token });
    assert.equal(bad.status, 400);

    const target = all.items.find((n) => n.category === 'order');
    const read = await api(ctx, 'POST', '/api/notifications/read', { token: owner.token, body: { ids: [target.id] } });
    assert.equal(read.status, 200);
    assert.equal(read.body.unread, all.unread - 1);

    const after = await notes(ctx, owner.token);
    assert.ok(after.items.find((n) => n.id === target.id).readAt, '已读时间应写回');
  });
});

test('D07-08 拒绝授权：记录状态、不产生配额，站内仍可查', async () => {
  await withServer(async (ctx) => {
    const owner = await loginAs(ctx, 'xiaoman');
    const ayou = await loginAs(ctx, 'ayou');

    const reject = await api(ctx, 'POST', '/api/subscriptions/grant', {
      token: ayou.token,
      body: { templateKey: 'health_reminder', result: 'reject' }
    });
    assert.equal(reject.status, 200);
    assert.equal(reject.body.status, 'rejected');
    assert.equal(reject.body.quota, 0);

    const subs = await api(ctx, 'GET', '/api/subscriptions', { token: ayou.token });
    assert.equal(subs.body.items.find((t) => t.key === 'health_reminder').status, 'rejected');

    await publishSelected(ctx, owner.token, ayou.token);
    await ctx.sweep();
    const list = await notes(ctx, ayou.token);
    assert.ok(list.items.some((n) => n.type === 'application_selected'), '拒绝授权不影响站内消息');
    assert.equal(deliveries(ctx, ayou.user.id, 'sent').length, 0);
  });
});
