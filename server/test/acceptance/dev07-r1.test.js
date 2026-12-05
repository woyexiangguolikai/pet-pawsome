'use strict';

/**
 * #7 R1 验收：可独立启动的后台调度（虚构数据）
 *
 * 本轮要证明的不是「访问时才判定」，而是没人访问也有人扫：
 *  - 无页面访问、无测试代码手动调用 sweep，到了上海 09:00，一个节拍内生成站内提醒；
 *  - 未授权时发送器调用 0 次，站内消息照常可查；
 *  - 授权时一拍只花一次配额、只发一次，后续节拍不再发；
 *  - 改期/清空后旧节点不再发（R2 拆成三例：首节点前改期并清空、7 天节点已发后清空、清空后改回同一日期）；
 *  - 页面访问与后台节拍同时扫描、两个进程同时扫描、停掉重启后再扫，都不重复通知、不重复扣配额、不重复发送；
 *  - 上一拍未结束时跳过本拍；stop() 等到在途的一拍结束。
 */

const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { DatabaseSync } = require('node:sqlite');
const { startServer, api, loginAs } = require('../helpers');
const { createScheduler, normalizeInterval, DEFAULT_INTERVAL_MS } = require('../../src/scheduler');
const { loadConfig } = require('../../src/config');

const ROOT = path.resolve(__dirname, '..', '..', '..');
const T0 = Date.parse('2026-12-05T08:59:40+08:00');
const FIRE0 = Date.parse('2026-12-05T09:00:00+08:00'); // 7 天节点的 fire_at
const FIRE = FIRE0 + 2000;                            // 到点后再过两秒，留出时钟推进的现实间隔

function captureLogger() {
  const lines = [];
  const push = (line) => lines.push(String(line));
  return { lines, log: push, error: push };
}

async function waitFor(predicate, { timeout = 3000, step = 10 } = {}) {
  const started = Date.now();
  for (;;) {
    if (predicate()) return true;
    if (Date.now() - started > timeout) return false;
    await new Promise((resolve) => setTimeout(resolve, step));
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

function reminderNotes(ctx, petId) {
  return ctx.db.prepare(
    "SELECT * FROM notifications WHERE related_id = ? AND type LIKE 'reminder_%'"
  ).all(petId);
}

/** 提醒任务按计划日期 + 节点核对，不依赖插入顺序或总数 */
function tasksOf(ctx, petId) {
  return ctx.db.prepare(
    'SELECT * FROM reminder_tasks WHERE pet_id = ? ORDER BY due_date ASC, node DESC'
  ).all(petId);
}

function taskOf(ctx, petId, dueDate, node) {
  return tasksOf(ctx, petId).find((t) => t.due_date === dueDate && t.node === node) || null;
}

/**
 * 等后台真的用新时钟跑过一拍，再对结果下断言。
 *
 * 只认「至少完成两拍，且最后一拍的时钟等于目标时刻」：改时钟的那一刻可能有一拍照旧按旧时钟判定，
 * 必须等它结束之后的那一拍，才不会把某次 sleep 的先后当成业务顺序。
 */
async function tickBarrier(scheduler, iso, rounds = 2) {
  const base = scheduler.status().ticks;
  const ok = await waitFor(
    () => scheduler.status().ticks >= base + rounds && scheduler.status().lastTickAt === iso,
    { timeout: 5000 }
  );
  assert.ok(ok, `后台应完成至少 ${rounds} 拍，且最后一拍时钟为 ${iso}`);
}

function outboxOf(ctx, userId) {
  return ctx.db.prepare('SELECT * FROM notification_outbox WHERE user_id = ? ORDER BY created_at').all(userId);
}

function deliveries(ctx, userId, outcome) {
  return ctx.db.prepare(
    'SELECT * FROM notification_deliveries WHERE user_id = ? AND outcome = ?'
  ).all(userId, outcome);
}

function quotaOf(ctx, userId, templateKey = 'health_reminder') {
  return ctx.db.prepare(
    "SELECT COALESCE(SUM(quota), 0) AS q FROM subscription_grants WHERE user_id = ? AND template_key = ? AND status = 'accepted'"
  ).get(userId, templateKey).q;
}

/** 记录调用次数与参数，模拟发送成功（本地模拟，不代表真实触达） */
function spySender() {
  const calls = [];
  const send = async (args) => { calls.push(args); return { ok: true, simulated: true }; };
  return { calls, send };
}

async function grant(ctx, token, templateKey = 'health_reminder') {
  const res = await api(ctx, 'POST', '/api/subscriptions/grant', {
    token,
    body: { templateKey, result: 'accept', source: 'pet-edit' }
  });
  assert.equal(res.status, 200, JSON.stringify(res.body));
  assert.equal(res.body.quota, 1);
}

test('D07-R1-01 无页面访问：后台节拍到点后一拍内生成站内提醒', async () => {
  const clock = { ms: T0 };
  const spy = spySender();
  const logger = captureLogger();
  const ctx = await startServer({ now: () => clock.ms, wechatSend: spy.send });
  const scheduler = createScheduler({
    sweep: () => ctx.app.sweepReport(),
    intervalMs: 20,
    logger,
    now: () => new Date(clock.ms)
  });

  try {
    const owner = await loginAs(ctx, 'xiaoman');
    const pet = await newPet(ctx, owner.token);
    // 到期日 12-12：7 天节点落在上海 12-05 09:00
    await setHealth(ctx, owner.token, pet.id, { nextVaccineAt: '2026-12-12' });

    scheduler.start();
    await new Promise((resolve) => setTimeout(resolve, 100));
    assert.equal(reminderNotes(ctx, pet.id).length, 0, '未到 09:00 不得生成提醒');

    // 推进到 09:00:02 之后不再打开任何页面，也不手动调用 sweep，只等后台节拍
    clock.ms = FIRE;
    const ok = await waitFor(() => reminderNotes(ctx, pet.id).length === 1);
    assert.ok(ok, '后台节拍应在到达时点后的一个周期内生成站内提醒');

    const note = reminderNotes(ctx, pet.id)[0];
    assert.equal(note.type, 'reminder_vaccine');
    assert.equal(JSON.parse(note.payload).dueDate, '2026-12-12');
    assert.ok(scheduler.status().ticks >= 2, '应至少跑过两拍');

    // 未授权：发送器一次都不调，只留一条 skipped/no_grant
    assert.equal(spy.calls.length, 0);
    assert.equal(deliveries(ctx, owner.user.id, 'sent').length, 0);
    assert.equal(outboxOf(ctx, owner.user.id)[0].reason, 'no_grant');

    // 日志脱敏：只有节拍与条数，没有宠物名、openid 或用户标识
    const text = logger.lines.join('\n');
    assert.ok(text.includes('[scheduler] tick'), '应留下节拍日志');
    assert.equal(text.includes('布丁'), false);
    assert.equal(text.includes('mock:xiaoman'), false);
    assert.equal(text.includes(owner.user.id), false);
  } finally {
    await scheduler.stop();
    await ctx.stop();
  }
});

test('D07-R1-02 未授权：站内消息照常可查，发送器调用 0 次', async () => {
  const clock = { ms: T0 };
  const spy = spySender();
  const ctx = await startServer({ now: () => clock.ms, wechatSend: spy.send });
  const scheduler = createScheduler({ sweep: () => ctx.app.sweepReport(), intervalMs: 20, logger: captureLogger(), now: () => new Date(clock.ms) });

  try {
    const owner = await loginAs(ctx, 'xiaoman');
    const pet = await newPet(ctx, owner.token);
    await setHealth(ctx, owner.token, pet.id, { nextDewormAt: '2026-12-12' });

    clock.ms = FIRE;
    scheduler.start();
    assert.ok(await waitFor(() => reminderNotes(ctx, pet.id).length === 1), '应生成站内提醒');

    const list = await api(ctx, 'GET', '/api/notifications?category=reminder', { token: owner.token });
    assert.equal(list.status, 200);
    assert.equal(list.body.items.length, 1);
    assert.equal(list.body.items[0].type, 'reminder_deworm');
    assert.equal(list.body.items[0].link, `/pages/pet-edit/index?id=${pet.id}`);
    assert.equal(spy.calls.length, 0, '没有可用授权时不得调用发送器');
    assert.equal(quotaOf(ctx, owner.user.id), 0);
  } finally {
    await scheduler.stop();
    await ctx.stop();
  }
});

test('D07-R1-03 授权时：一拍只发一次、只扣一次配额，后续节拍不再发', async () => {
  const clock = { ms: T0 };
  const spy = spySender();
  const ctx = await startServer({ now: () => clock.ms, wechatSend: spy.send });
  const scheduler = createScheduler({ sweep: () => ctx.app.sweepReport(), intervalMs: 20, logger: captureLogger(), now: () => new Date(clock.ms) });

  try {
    const owner = await loginAs(ctx, 'xiaoman');
    const pet = await newPet(ctx, owner.token);
    await grant(ctx, owner.token);
    await setHealth(ctx, owner.token, pet.id, { nextVaccineAt: '2026-12-12' });

    scheduler.start();
    clock.ms = FIRE;
    assert.ok(await waitFor(() => deliveries(ctx, owner.user.id, 'sent').length === 1), '到点后应发一次');
    assert.equal(spy.calls.length, 1);
    assert.equal(spy.calls[0].templateKey, 'health_reminder');
    assert.equal(quotaOf(ctx, owner.user.id), 0, '一次发送只消耗一次授权');

    // 再多跑若干拍：不新增发送、不新增消息、配额不会被扣成负数
    clock.ms = FIRE + 5 * 60 * 1000;
    await new Promise((resolve) => setTimeout(resolve, 120));
    assert.equal(deliveries(ctx, owner.user.id, 'sent').length, 1);
    assert.equal(spy.calls.length, 1);
    assert.equal(quotaOf(ctx, owner.user.id), 0);
    assert.equal(reminderNotes(ctx, pet.id).length, 1);
  } finally {
    await scheduler.stop();
    await ctx.stop();
  }
});

test('D07-R1-04A 首个节点前改期再清空：旧节点零提醒，全部任务作废', async () => {
  const clock = { ms: T0 };
  const spy = spySender();
  const ctx = await startServer({ now: () => clock.ms, wechatSend: spy.send });
  const scheduler = createScheduler({ sweep: () => ctx.app.sweepReport(), intervalMs: 20, logger: captureLogger(), now: () => new Date(clock.ms) });

  try {
    const owner = await loginAs(ctx, 'xiaoman');
    const pet = await newPet(ctx, owner.token);
    await setHealth(ctx, owner.token, pet.id, { nextVaccineAt: '2026-12-12' });
    assert.equal(taskOf(ctx, pet.id, '2026-12-12', 7).status, 'pending');
    assert.equal(taskOf(ctx, pet.id, '2026-12-12', 1).status, 'pending');

    scheduler.start();

    // 仍在 09:00 之前：改成 12-20，12-12 的两个节点作废，12-20 按 7/1 天重新排期
    clock.ms = T0 + 5 * 1000;
    await setHealth(ctx, owner.token, pet.id, { nextVaccineAt: '2026-12-20' });
    assert.equal(taskOf(ctx, pet.id, '2026-12-12', 7).status, 'cancelled');
    assert.equal(taskOf(ctx, pet.id, '2026-12-12', 1).status, 'cancelled');
    assert.equal(taskOf(ctx, pet.id, '2026-12-20', 7).status, 'pending');
    assert.equal(taskOf(ctx, pet.id, '2026-12-20', 1).status, 'pending');

    // 仍在 09:00 之前：清空日期，12-20 的两个节点也作废，且不新建任何任务
    clock.ms = T0 + 10 * 1000;
    const beforeClear = tasksOf(ctx, pet.id).length;
    await setHealth(ctx, owner.token, pet.id, { nextVaccineAt: null });
    assert.equal(tasksOf(ctx, pet.id).length, beforeClear, '清空不得新建任务');
    assert.equal(taskOf(ctx, pet.id, '2026-12-20', 7).status, 'cancelled');
    assert.equal(taskOf(ctx, pet.id, '2026-12-20', 1).status, 'cancelled');

    // 越过原定发送时点，只靠后台节拍确认零提醒（不打开页面、不手动调用 sweep）
    clock.ms = FIRE;
    await tickBarrier(scheduler, new Date(FIRE).toISOString());
    assert.equal(reminderNotes(ctx, pet.id).length, 0, '改期与清空后原节点不得补发');
    assert.equal(spy.calls.length, 0);
  } finally {
    await scheduler.stop();
    await ctx.stop();
  }
});

test('D07-R1-04B 7 天节点已生成后清空：历史保留，1 天节点不新增', async () => {
  const clock = { ms: T0 };
  const spy = spySender();
  const ctx = await startServer({ now: () => clock.ms, wechatSend: spy.send });
  const scheduler = createScheduler({ sweep: () => ctx.app.sweepReport(), intervalMs: 20, logger: captureLogger(), now: () => new Date(clock.ms) });

  try {
    const owner = await loginAs(ctx, 'xiaoman');
    const pet = await newPet(ctx, owner.token);
    await setHealth(ctx, owner.token, pet.id, { nextVaccineAt: '2026-12-12' });

    clock.ms = FIRE;
    scheduler.start();
    assert.ok(await waitFor(() => reminderNotes(ctx, pet.id).length === 1), '7 天节点应先生成一条');
    const first = reminderNotes(ctx, pet.id)[0];
    assert.equal(JSON.parse(first.payload).dueDate, '2026-12-12');
    assert.equal(JSON.parse(first.payload).node, 7);
    assert.equal(taskOf(ctx, pet.id, '2026-12-12', 7).status, 'sent');

    // 已发出后清空：只作废未发的 1 天节点，已发任务与消息都不动
    await setHealth(ctx, owner.token, pet.id, { nextVaccineAt: null });
    assert.equal(taskOf(ctx, pet.id, '2026-12-12', 7).status, 'sent', '已发任务不得被改写');
    assert.equal(taskOf(ctx, pet.id, '2026-12-12', 1).status, 'cancelled');

    // 越过 1 天节点：不得新增第二条，保留的仍是原来那条
    const ONE_DAY = Date.parse('2026-12-11T09:00:05+08:00');
    clock.ms = ONE_DAY;
    await tickBarrier(scheduler, new Date(ONE_DAY).toISOString());
    const notes = reminderNotes(ctx, pet.id);
    assert.equal(notes.length, 1, '清空后不得再新增提醒');
    assert.equal(notes[0].id, first.id, '保留的应是已发出的那条');
    assert.equal(spy.calls.length, 0);
  } finally {
    await scheduler.stop();
    await ctx.stop();
  }
});

test('D07-R1-04C 清空后再填回同一日期：重新排期，不因作废行丢提醒', async () => {
  const clock = { ms: T0 };
  const spy = spySender();
  const ctx = await startServer({ now: () => clock.ms, wechatSend: spy.send });
  const scheduler = createScheduler({ sweep: () => ctx.app.sweepReport(), intervalMs: 20, logger: captureLogger(), now: () => new Date(clock.ms) });

  try {
    const owner = await loginAs(ctx, 'xiaoman');
    const pet = await newPet(ctx, owner.token);
    await setHealth(ctx, owner.token, pet.id, { nextVaccineAt: '2026-12-12' });
    scheduler.start();

    clock.ms = T0 + 5 * 1000;
    await setHealth(ctx, owner.token, pet.id, { nextVaccineAt: null });
    assert.equal(taskOf(ctx, pet.id, '2026-12-12', 7).status, 'cancelled');

    // 同一日期再填回来：复用原任务行重新排期（唯一键不允许重复插入）
    clock.ms = T0 + 10 * 1000;
    await setHealth(ctx, owner.token, pet.id, { nextVaccineAt: '2026-12-12' });
    const again = taskOf(ctx, pet.id, '2026-12-12', 7);
    assert.equal(again.status, 'pending', '改回同一日期应重新排期');
    assert.equal(again.fire_at, new Date(FIRE0).toISOString());

    clock.ms = FIRE;
    await tickBarrier(scheduler, new Date(FIRE).toISOString());
    const notes = reminderNotes(ctx, pet.id);
    assert.equal(notes.length, 1, '重新排期后到点应正好发一条');
    assert.equal(JSON.parse(notes[0].payload).node, 7);

    // 已发节点再改回同一日期：不得重发，已发记录不得被改写
    clock.ms = FIRE + 60 * 1000;
    await setHealth(ctx, owner.token, pet.id, { nextVaccineAt: null });
    await setHealth(ctx, owner.token, pet.id, { nextVaccineAt: '2026-12-12' });
    assert.equal(taskOf(ctx, pet.id, '2026-12-12', 7).status, 'sent');
    await tickBarrier(scheduler, new Date(FIRE + 60 * 1000).toISOString());
    assert.equal(reminderNotes(ctx, pet.id).length, 1, '已发节点不得因改回日期重发');
    assert.equal(spy.calls.length, 0);
  } finally {
    await scheduler.stop();
    await ctx.stop();
  }
});

test('D07-R1-05 页面访问与后台节拍同时扫描：只留一条、只发一次、只扣一次', async () => {
  const clock = { ms: T0 };
  const spy = spySender();
  let inflight = 0;
  let maxInflight = 0;
  const ctx = await startServer({
    now: () => clock.ms,
    // 拉长发送耗时，制造「页面扫描与后台节拍重叠」的窗口
    wechatSend: async (args) => {
      inflight += 1;
      maxInflight = Math.max(maxInflight, inflight);
      await new Promise((resolve) => setTimeout(resolve, 40));
      inflight -= 1;
      return spy.send(args);
    }
  });
  const scheduler = createScheduler({ sweep: () => ctx.app.sweepReport(), intervalMs: 15, logger: captureLogger(), now: () => new Date(clock.ms) });

  try {
    const owner = await loginAs(ctx, 'xiaoman');
    const pet = await newPet(ctx, owner.token);
    await grant(ctx, owner.token);
    await setHealth(ctx, owner.token, pet.id, { nextVaccineAt: '2026-12-12' });

    clock.ms = FIRE;
    scheduler.start();
    const [page] = await Promise.all([
      api(ctx, 'GET', '/api/notifications', { token: owner.token }),
      api(ctx, 'GET', '/api/reminders', { token: owner.token })
    ]);
    assert.equal(page.status, 200);

    await waitFor(() => deliveries(ctx, owner.user.id, 'sent').length >= 1);
    await new Promise((resolve) => setTimeout(resolve, 100));

    assert.equal(reminderNotes(ctx, pet.id).length, 1, '两条扫描路径只应留下一条消息');
    assert.equal(deliveries(ctx, owner.user.id, 'sent').length, 1, '只应发送一次');
    assert.equal(spy.calls.length, 1);
    assert.equal(quotaOf(ctx, owner.user.id), 0);
    assert.equal(maxInflight, 1, '同一时刻不应有两个发送在跑');
  } finally {
    await scheduler.stop();
    await ctx.stop();
  }
});

test('D07-R1-06 两个进程同时扫描 + 停掉重启：不重复通知、不重复扣配额、不重复发送', async () => {
  const clock = { ms: T0 };
  const spy = spySender();
  const first = await startServer({ now: () => clock.ms, wechatSend: spy.send });
  const logA = captureLogger();
  const logB = captureLogger();
  const schedA = createScheduler({ sweep: () => first.app.sweepReport(), intervalMs: 15, logger: logA, now: () => new Date(clock.ms) });

  let second = null;
  let schedB = null;
  let third = null;
  let schedC = null;

  try {
    const owner = await loginAs(first, 'xiaoman');
    const pet = await newPet(first, owner.token);
    await grant(first, owner.token);
    await setHealth(first, owner.token, pet.id, { nextVaccineAt: '2026-12-12' });

    // 第二个进程连同一个数据库文件（模拟 API 与独立 worker 同时在线）
    second = await startServer({ now: () => clock.ms, wechatSend: spy.send, dataDir: first.dataDir });
    schedB = createScheduler({ sweep: () => second.app.sweepReport(), intervalMs: 15, logger: logB, now: () => new Date(clock.ms) });

    clock.ms = FIRE;
    schedA.start();
    schedB.start();
    assert.ok(await waitFor(() => deliveries(first, owner.user.id, 'sent').length === 1), '应交由其中一个进程发出');
    await new Promise((resolve) => setTimeout(resolve, 120));

    assert.equal(reminderNotes(first, pet.id).length, 1, '两个进程共享同一份去重结果');
    assert.equal(spy.calls.length, 1, '只发送一次');
    assert.equal(deliveries(first, owner.user.id, 'sent').length, 1);
    assert.equal(quotaOf(first, owner.user.id), 0);

    // 全部停掉，再用同一份数据重新拉起：重启补扫不得重复
    await schedA.stop();
    await schedB.stop();
    await second.stop();
    second = null;

    third = await startServer({ now: () => clock.ms, wechatSend: spy.send, dataDir: first.dataDir });
    schedC = createScheduler({ sweep: () => third.app.sweepReport(), intervalMs: 15, logger: captureLogger(), now: () => new Date(clock.ms) });
    schedC.start();
    await new Promise((resolve) => setTimeout(resolve, 120));

    assert.equal(reminderNotes(third, pet.id).length, 1, '重启后不得补发第二条');
    assert.equal(spy.calls.length, 1);
    assert.equal(deliveries(third, owner.user.id, 'sent').length, 1);
    assert.equal(quotaOf(third, owner.user.id), 0, '配额不得被重复扣减');
  } finally {
    if (schedC) await schedC.stop();
    if (schedA) await schedA.stop();
    if (schedB) await schedB.stop();
    if (third) await third.stop();
    if (second) await second.stop();
    await first.stop();
  }
});

test('D07-R1-07 单飞与停止：上一拍未结束就跳过，stop 等到在途结束', async () => {
  const logger = captureLogger();
  let concurrent = 0;
  let maxConcurrent = 0;
  let finished = 0;
  const scheduler = createScheduler({
    intervalMs: 10,
    logger,
    sweep: async () => {
      concurrent += 1;
      maxConcurrent = Math.max(maxConcurrent, concurrent);
      await new Promise((resolve) => setTimeout(resolve, 45));
      concurrent -= 1;
      finished += 1;
      return { moderation: 0, orders: 0, reminders: { scanned: 0, sent: 0, outbox: { scanned: 0, sent: 0, skipped: 0, failed: 0 } } };
    }
  });

  scheduler.start();
  await new Promise((resolve) => setTimeout(resolve, 120));
  const during = scheduler.status();
  assert.equal(maxConcurrent, 1, '同一时刻只允许一拍在跑');
  assert.ok(during.skipped >= 1, '重叠的节拍应被跳过');
  assert.ok(during.ticks >= 2);

  await scheduler.stop();
  assert.equal(scheduler.status().running, false);
  const settled = finished;
  await new Promise((resolve) => setTimeout(resolve, 60));
  assert.equal(finished, settled, 'stop 之后不再开新拍');
  assert.equal(concurrent, 0, 'stop 应等在途的一拍结束');
  assert.ok(logger.lines.some((line) => line.includes('stop ticks=')));
});

test('D07-R1-08 节拍配置：默认 60 秒，可调，低于 1 秒按 1 秒处理', () => {
  assert.equal(loadConfig({}).sweepIntervalMs, 60000);
  assert.equal(loadConfig({ SWEEP_INTERVAL_MS: '90000' }).sweepIntervalMs, 90000);
  assert.equal(loadConfig({ SWEEP_INTERVAL_MS: '500' }).sweepIntervalMs, 1000);
  assert.equal(loadConfig({ SWEEP_INTERVAL_MS: 'abc' }).sweepIntervalMs, 60000);
  assert.equal(normalizeInterval(0), DEFAULT_INTERVAL_MS);
  assert.equal(normalizeInterval(undefined), DEFAULT_INTERVAL_MS);
  assert.equal(normalizeInterval(250), 250);
});

test('D07-R1-09 独立进程：node server/worker.js 可单独启动并完成一拍', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pp-worker-'));
  try {
    // 真实时钟建数据，再把 fire_at 拨到过去，模拟「已到点但没有任何人访问」
    const seed = await startServer({ dataDir: dir });
    const owner = await loginAs(seed, 'xiaoman');
    const pet = await newPet(seed, owner.token);
    await setHealth(seed, owner.token, pet.id, { nextVaccineAt: '2026-12-12' });
    // 真实时钟下 09:00 可能刚过（会被记为 missed），这里显式拨回待发状态
    seed.db.prepare(
      "UPDATE reminder_tasks SET fire_at = '2026-12-05T01:00:00.000Z', status = 'pending' WHERE pet_id = ? AND node = 7"
    ).run(pet.id);
    await seed.stop();

    const first = await runWorkerOnce(dir);
    assert.equal(first.code, 0, first.stdout + first.stderr);
    assert.match(first.stdout, /\[worker\] tick /);
    assert.match(first.stdout, /\[worker\] stop ticks=1/);
    assert.equal(first.stdout.includes('布丁'), false, '日志不得出现宠物名');
    assert.equal(first.stdout.includes(owner.user.id), false, '日志不得出现用户标识');

    // 再跑一次：同一份数据不重复通知、不重复扣配额
    const second = await runWorkerOnce(dir);
    assert.equal(second.code, 0, second.stdout + second.stderr);

    const db = new DatabaseSync(path.join(dir, 'app.db'));
    try {
      assert.equal(
        db.prepare("SELECT COUNT(*) AS c FROM notifications WHERE related_id = ? AND type = 'reminder_vaccine'").get(pet.id).c,
        1
      );
      assert.equal(
        db.prepare("SELECT COUNT(*) AS c FROM notification_deliveries WHERE user_id = ? AND outcome = 'sent'").get(owner.user.id).c,
        0,
        '未授权时发送器不得被调用'
      );
      assert.equal(
        db.prepare("SELECT COUNT(*) AS c FROM reminder_tasks WHERE pet_id = ? AND status = 'sent'").get(pet.id).c,
        1
      );
    } finally {
      db.close();
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

/** 以独立进程跑一拍：不监听端口，只连同一份 SQLite */
function runWorkerOnce(dataDir) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, ['--no-warnings', 'server/worker.js', '--once'], {
      cwd: ROOT,
      env: {
        ...process.env,
        NODE_ENV: 'test',
        AUTH_MODE: 'mock',
        ALLOW_MOCK_AUTH: '1',
        DATA_DIR: dataDir
      }
    });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (chunk) => { stdout += chunk.toString(); });
    child.stderr.on('data', (chunk) => { stderr += chunk.toString(); });
    child.on('error', reject);
    child.on('close', (code) => resolve({ code, stdout, stderr }));
  });
}
