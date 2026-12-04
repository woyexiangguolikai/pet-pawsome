'use strict';

/**
 * DEV08 合并前补验 R1（PR #13 @ 36f0e5f）
 *
 * 派单口径：
 *   1) 用可控时钟逐步推进「首检超时 + 第 1/5/30 分钟重试」，验证最多 4 次、耗尽仍不公开、
 *      旧版本回调不会误发布。与 D08-04/05 的压缩时钟（100/500/3000ms）不同，本轮使用
 *      生产默认间隔（60s / 300s / 1800s）与注入时钟，验证的是真实时长语义。
 *   2) 举报同对象：已结 23:59 / 已结 24:00 / 未结超过 24 小时。
 *
 * 边界：检测适配器仍为本地规则引擎，未调用微信内容安全服务；本轮不改变这一点，
 * 结论只覆盖「失败重试与隔离」的状态机，不代表真实服务可用性。
 */

const test = require('node:test');
const assert = require('node:assert');
const { startServer, api, loginAs } = require('../helpers');

const T0 = Date.parse('2026-12-08T10:00:00+08:00');
const MIN = 60 * 1000;
const HOUR = 60 * MIN;

// 生产默认重试间隔；超时压到 40ms 只为让「超时」分支快速进入
const REAL_PLAN = { timeoutMs: 40, retryPlanMs: [1 * MIN, 5 * MIN, 30 * MIN], provider: null };

const iso = (ms) => new Date(ms).toISOString();

function timeoutProvider() {
  let calls = 0;
  return {
    name: 'always-timeout',
    get calls() { return calls; },
    check: async () => {
      calls += 1;
      const err = new Error('provider timeout');
      err.code = 'TIMEOUT';
      throw err;
    }
  };
}

/** 每次都挂起，由用例决定何时、以什么结论回调（用于验证旧版本回调） */
function scriptedProvider() {
  const pending = [];
  return {
    name: 'scripted',
    pending,
    get calls() { return pending.length; },
    check() {
      let resolve;
      const promise = new Promise((r) => { resolve = r; });
      pending.push({ resolve });
      return promise;
    }
  };
}

async function withServer(opts, fn) {
  const clock = { ms: T0 };
  const ctx = await startServer({
    now: () => clock.ms,
    moderation: { ...REAL_PLAN, ...(opts.moderation || {}), provider: opts.provider || null }
  });
  ctx.clock = clock;
  try {
    return await fn(ctx);
  } finally {
    await ctx.stop();
  }
}

const jobOf = (ctx, contentId) => ctx.db.prepare('SELECT * FROM moderation_jobs WHERE content_id = ?').get(contentId);
const itemOf = (ctx, contentId) => ctx.db.prepare('SELECT * FROM content_items WHERE id = ?').get(contentId);

/* ------------- R1-08a 真实 1/5/30 分钟推进：最多 4 次、耗尽不公开 ------------- */

test('R1-08a 首检超时后按 1/5/30 分钟重试，最多 4 次且耗尽不公开', async () => {
  const provider = timeoutProvider();
  await withServer({ provider }, async (ctx) => {
    const { token } = await loginAs(ctx, 'xiaoman');

    const created = await api(ctx, 'POST', '/api/content', {
      token,
      body: { kind: 'post', text: '今天带布丁去南湖公园' }
    });
    assert.equal(created.status, 201);
    const id = created.body.item.id;

    // 首检：立即失败，进入待重试
    assert.equal(provider.calls, 1, '创建时应只做 1 次首检');
    assert.equal(created.body.item.status, 'pending');
    let job = jobOf(ctx, id);
    assert.equal(job.attempts, 1);
    assert.equal(job.state, 'pending');
    assert.equal(job.next_at, iso(T0 + 1 * MIN), '首次重试应在第 1 分钟');

    // 第 0:59.999 —— 不得到点
    ctx.clock.ms = T0 + 1 * MIN - 1;
    assert.equal(await ctx.sweep(), 0, '未到 1 分钟不应重试');
    assert.equal(provider.calls, 1);

    // 第 1:00 —— 第 2 次
    ctx.clock.ms = T0 + 1 * MIN;
    assert.equal(await ctx.sweep(), 1);
    assert.equal(provider.calls, 2);
    job = jobOf(ctx, id);
    assert.equal(job.attempts, 2);
    assert.equal(job.next_at, iso(T0 + 5 * MIN), '第二次重试应在第 5 分钟');

    // 第 4:59.999 —— 不得到点
    ctx.clock.ms = T0 + 5 * MIN - 1;
    assert.equal(await ctx.sweep(), 0);
    assert.equal(provider.calls, 2);

    // 第 5:00 —— 第 3 次
    ctx.clock.ms = T0 + 5 * MIN;
    assert.equal(await ctx.sweep(), 1);
    assert.equal(provider.calls, 3);
    job = jobOf(ctx, id);
    assert.equal(job.attempts, 3);
    assert.equal(job.next_at, iso(T0 + 30 * MIN), '第三次重试应在第 30 分钟');

    // 第 29:59.999 —— 不得到点
    ctx.clock.ms = T0 + 30 * MIN - 1;
    assert.equal(await ctx.sweep(), 0);
    assert.equal(provider.calls, 3);

    // 第 30:00 —— 第 4 次，达到上限，转不可用
    ctx.clock.ms = T0 + 30 * MIN;
    assert.equal(await ctx.sweep(), 1);
    assert.equal(provider.calls, 4, '总计 4 次：首次 + 1/5/30 分钟各一次');
    job = jobOf(ctx, id);
    assert.equal(job.state, 'exhausted');
    assert.equal(job.next_at, null, '耗尽后不再排期');
    assert.equal(itemOf(ctx, id).status, 'unavailable');

    // 再推进 24 小时：不得自动重试，也不得放行
    ctx.clock.ms = T0 + 30 * MIN + 24 * HOUR;
    assert.equal(await ctx.sweep(), 0, '耗尽后不再自动重试');
    assert.equal(provider.calls, 4);
    assert.equal(itemOf(ctx, id).status, 'unavailable', '耗尽内容不得自动公开');
    assert.equal(itemOf(ctx, id).published_at, null);

    // 对外不可见，仅作者可见隔离态
    const anon = await api(ctx, 'GET', `/api/content/${id}`);
    assert.equal(anon.status, 404, '不可用内容对外一律 404');
    const author = await api(ctx, 'GET', `/api/content/${id}`, { token });
    assert.equal(author.status, 200);
    assert.equal(author.body.item.status, 'unavailable');
    assert.equal(author.body.item.label, '检测暂不可用，未发布');
    assert.equal(author.body.item.canRetry, true);
  });
});

/* ------------- R1-08b 旧版本回调不得发布新版本 ------------- */

test('R1-08b 旧版本回调（pass）不得误发布新版本内容', async () => {
  const provider = scriptedProvider();
  await withServer({ provider, moderation: { timeoutMs: 5000 } }, async (ctx) => {
    const { token } = await loginAs(ctx, 'xiaoman');

    // v1：首检挂起
    const creating = api(ctx, 'POST', '/api/content', {
      token,
      body: { kind: 'post', text: '第一次写的内容' }
    });
    await new Promise((r) => setTimeout(r, 20));
    assert.equal(provider.calls, 1, 'v1 首检应在等待中');
    const id = ctx.db.prepare('SELECT id FROM content_items ORDER BY created_at DESC LIMIT 1').get().id;

    // 编辑为 v2：版本 +1，旧 job 作废，新 job 挂起
    ctx.clock.ms = T0 + 1000;
    const editing = api(ctx, 'PATCH', `/api/content/${id}`, {
      token,
      body: { text: '第二次改过的内容' }
    });
    await new Promise((r) => setTimeout(r, 20));
    assert.equal(provider.calls, 2, 'v2 首检也应在等待中');
    assert.equal(itemOf(ctx, id).version, 2);
    assert.equal(jobOf(ctx, id).content_version, 2, '只有 v2 的 job 生效');

    // 旧版本回调先到，且结论是「通过」——不得发布
    provider.pending[0].resolve({ verdict: 'pass' });
    await new Promise((r) => setTimeout(r, 20));
    assert.equal(itemOf(ctx, id).status, 'pending', '旧版本结论不得把新版内容置为已发布');
    assert.equal(itemOf(ctx, id).published_at, null);
    const anonEarly = await api(ctx, 'GET', `/api/content/${id}`);
    assert.equal(anonEarly.status, 404, '未完成前对外不可见');

    // 新版本回调「通过」——才允许发布
    provider.pending[1].resolve({ verdict: 'pass' });
    const edited = await editing;
    assert.equal(edited.status, 200);
    assert.equal(edited.body.item.status, 'published');
    assert.equal(edited.body.item.text, '第二次改过的内容', '发布的是新版本正文');

    const created = await creating;
    assert.equal(created.status, 201, 'v1 请求本身按创建结果返回');
    assert.equal(itemOf(ctx, id).status, 'published');
    assert.equal(itemOf(ctx, id).published_at, iso(T0 + 1000));
    const anon = await api(ctx, 'GET', `/api/content/${id}`);
    assert.equal(anon.status, 200, '发布后对外可见');
  });
});

/* ------------- R1-08c 举报同对象 24 小时边界 ------------- */

function seedReport(ctx, { id, reporterId, targetId, status, createdAt, closedAt }) {
  ctx.db.prepare(
    `INSERT INTO reports (id, reporter_id, target_type, target_id, reason, note, evidence, status, created_at, closed_at)
     VALUES (?, ?, 'user', ?, '骚扰', '', '[]', ?, ?, ?)`
  ).run(id, reporterId, targetId, status, iso(createdAt), closedAt ? iso(closedAt) : null);
}

test('R1-08c 举报同对象：已结 23:59 去重、已结 24:00 可新建、未结超 24h 仍去重', async () => {
  await withServer({ provider: null }, async (ctx) => {
    const { token, user } = await loginAs(ctx, 'xiaoman');
    const total = () => ctx.db.prepare('SELECT COUNT(*) AS c FROM reports').get().c;

    // 已结 23:59（对象 A）
    seedReport(ctx, { id: 'rp_a', reporterId: user.id, targetId: 'u_a', status: 'closed', createdAt: T0 - 24 * HOUR + MIN, closedAt: T0 - HOUR });
    const a = await api(ctx, 'POST', '/api/reports', {
      token,
      body: { targetType: 'user', targetId: 'u_a', reason: '骚扰', note: '又来了' }
    });
    assert.equal(a.status, 200);
    assert.equal(a.body.deduped, true, '距上次举报未满 24 小时应去重');
    assert.equal(a.body.report.id, 'rp_a');
    assert.equal(a.body.report.status, 'closed');
    assert.equal(a.body.canRequestReview, true, '已结单可申请复核，不是新建');
    assert.equal(total(), 1, '不得新建工单');

    // 已结 24:00 整点（对象 B）
    seedReport(ctx, { id: 'rp_b', reporterId: user.id, targetId: 'u_b', status: 'closed', createdAt: T0 - 24 * HOUR, closedAt: T0 - HOUR });
    const b = await api(ctx, 'POST', '/api/reports', {
      token,
      body: { targetType: 'user', targetId: 'u_b', reason: '骚扰', note: '满 24 小时' }
    });
    assert.equal(b.status, 201, '满 24 小时应允许新建');
    assert.equal(b.body.deduped, false);
    assert.notEqual(b.body.report.id, 'rp_b');
    assert.equal(total(), 3);

    // 未结且已超 24 小时（对象 C）
    seedReport(ctx, { id: 'rp_c', reporterId: user.id, targetId: 'u_c', status: 'open', createdAt: T0 - 30 * HOUR });
    const c = await api(ctx, 'POST', '/api/reports', {
      token,
      body: { targetType: 'user', targetId: 'u_c', reason: '骚扰', note: '还没处理' }
    });
    assert.equal(c.status, 200);
    assert.equal(c.body.deduped, true, '未结单跨 24 小时仍不新建');
    assert.equal(c.body.report.id, 'rp_c', '续在原单补充证据');
    assert.equal(c.body.report.open, true);
    assert.equal(total(), 4, '未结单不得重复建单');

    // 不同对象不受影响
    const other = await api(ctx, 'POST', '/api/reports', {
      token,
      body: { targetType: 'content', targetId: 'ct_other', reason: '骚扰', note: '' }
    });
    assert.equal(other.status, 201, '换对象应正常新建');
    assert.equal(other.body.deduped, false);
  });
});
