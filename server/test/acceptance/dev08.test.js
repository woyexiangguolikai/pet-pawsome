'use strict';

/**
 * D08-01～17 验收执行（虚构数据，不依赖微信凭据与真实检测服务）
 *
 * 语义对照：《DEV08 产品裁定》Q1–Q9 + 六个补充边界；入口见 output/prototype/验收索引.md T05/T09/T13。
 *
 * 时间参数按比例压缩（仅测试值，生产默认见 server/src/config.js）：
 *   检测超时 10s → 50ms；重试 1/5/30 分钟 → 100/500/3000ms。
 * 检测服务为本地规则适配器（未接入微信内容安全服务），因此「真实检测服务联调」不在通过项内。
 */

const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const { startServer, api, loginAs, uploadImage, uploadImages } = require('../helpers');
const { localCheck } = require('../../src/safety');

const T0 = Date.parse('2026-12-07T16:00:00+08:00'); // 周一 16:00（D08-09 基准）

const FAST = {
  timeoutMs: 50,
  retryPlanMs: [100, 500, 3000],
  provider: null
};

function passProvider() {
  return { name: 'always-pass', check: async () => ({ verdict: 'pass' }) };
}

function timeoutProvider(times = 99) {
  let calls = 0;
  return {
    name: 'always-timeout',
    get calls() { return calls; },
    check: async () => {
      calls += 1;
      const err = new Error('provider timeout');
      err.code = 'TIMEOUT';
      throw err;
    },
    // 供 D08-04 断言
    _times: times
  };
}

function countingRulesProvider() {
  let calls = 0;
  let imgCalls = 0;
  return {
    name: 'rules-count',
    get calls() { return calls; },
    get imgCalls() { return imgCalls; },
    check: async (input) => { calls += 1; return localCheck(input); },
    // DEV12：图片改在上传阶段判定，这里与本地规则保持同源（文件名含 qr 即拦）
    checkImage: async ({ filename = '' }) => {
      imgCalls += 1;
      return /qr|qrcode/i.test(String(filename)) ? { verdict: 'block', reason: '隐私泄露' } : { verdict: 'pass' };
    }
  };
}

async function withServer(opts, fn) {
  const clock = { ms: opts && opts.start ? opts.start : T0 };
  const ctx = await startServer({
    now: () => clock.ms,
    moderation: { ...FAST, provider: (opts && opts.provider) || null }
  });
  ctx.clock = clock;
  try {
    return await fn(ctx);
  } finally {
    await ctx.stop();
  }
}

function seedOps(ctx, userId, role = 'safety') {
  ctx.db.prepare('INSERT OR REPLACE INTO ops_members (user_id, role) VALUES (?, ?)').run(userId, role);
}

function seedOrder(ctx, { id, ownerId, providerId, status = 'confirmed' }) {
  ctx.db.prepare('INSERT INTO safety_orders (id, owner_id, provider_id, status) VALUES (?, ?, ?, ?)')
    .run(id, ownerId, providerId, status);
}

/* ------------------------------ 用例 ------------------------------ */

test('D08-01 合规图文发布成功，无审核中标记', async () => {
  await withServer({}, async (ctx) => {
    const { token } = await loginAs(ctx, 'xiaoman');
    const pics = await uploadImages(ctx, token, 1);
    const res = await api(ctx, 'POST', '/api/content', { token, body: { kind: 'post', text: '今天带布丁去南湖公园', images: pics } });
    assert.equal(res.status, 201);
    assert.equal(res.body.item.status, 'published');
    assert.ok(res.body.item.publishedAt);
    assert.equal(res.body.item.label, '', '不应出现审核中标记');

    const feed = await api(ctx, 'GET', `/api/content/${res.body.item.id}`);
    assert.equal(feed.status, 200);
    assert.equal(feed.body.item.text, '今天带布丁去南湖公园');
  });
});

test('D08-02 含站外引流拦截，原因仅枚举，不暴露阈值', async () => {
  await withServer({}, async (ctx) => {
    const { token } = await loginAs(ctx, 'xiaoman');
    const res = await api(ctx, 'POST', '/api/content', { token, body: { kind: 'post', text: '想约的直接加微信聊' } });
    assert.equal(res.status, 422);
    assert.equal(res.body.error.code, 'MODERATION_BLOCKED');
    assert.equal(res.body.error.fields.reason, '站外引流');
    assert.match(res.body.error.fields.label, /发布未通过/);
    assert.equal(res.body.error.fields.appeal, true);
    const text = JSON.stringify(res.body);
    for (const leak of ['threshold', '密词', '规则', 'score']) {
      assert.equal(text.includes(leak), false, `不展示 ${leak}`);
    }
  });
});

test('D08-03 图片先审后发：违规图在上传阶段拦截，编辑换图重新检测', async () => {
  const provider = countingRulesProvider();
  await withServer({ provider }, async (ctx) => {
    const { token } = await loginAs(ctx, 'xiaoman');

    // DEV12：图片在进入帖子之前就要过机审，命中即拒绝落盘，不会产生半截帖子
    const bad = await uploadImage(ctx, token, { name: 'qr-code.png' });
    assert.equal(bad.status, 422, JSON.stringify(bad.body));
    assert.equal(bad.body.error.code, 'MODERATION_BLOCKED');
    assert.equal(bad.body.error.fields.reason, '隐私泄露');
    assert.equal(ctx.count('content_items'), 0, '整帖未创建');
    assert.deepEqual(fs.readdirSync(path.join(ctx.dataDir, 'uploads')), [], '被拒的图片不落盘');

    const [a] = await uploadImages(ctx, token, 1);
    const [b] = await uploadImages(ctx, token, 1);
    assert.equal(provider.imgCalls, 3, '三次上传各判一次');

    const res = await api(ctx, 'POST', '/api/content', {
      token, body: { kind: 'post', text: '领养信息', images: [a] }
    });
    assert.equal(res.status, 201, JSON.stringify(res.body));
    assert.equal(res.body.item.status, 'published');

    // 换图：旧图解绑、新图占用，整帖重新走一遍文本检测
    const before = provider.calls;
    const fixed = await api(ctx, 'PATCH', `/api/content/${res.body.item.id}`, {
      token, body: { text: '领养信息', images: [b] }
    });
    assert.equal(fixed.status, 200, JSON.stringify(fixed.body));
    assert.equal(fixed.body.item.status, 'published');
    assert.equal(provider.calls, before + 1, '换图后重新检测整帖');
  });
});

test('D08-04 检测超时即隔离，仅作者可见，版本去重', async () => {
  const provider = timeoutProvider();
  await withServer({ provider }, async (ctx) => {
    const { token } = await loginAs(ctx, 'xiaoman');
    const other = await loginAs(ctx, 'laozhou');
    const res = await api(ctx, 'POST', '/api/content', { token, body: { kind: 'post', text: '慢网下发布' } });
    assert.equal(res.status, 201);
    assert.equal(res.body.item.status, 'pending');

    const author = await api(ctx, 'GET', `/api/content/${res.body.item.id}`, { token });
    assert.equal(author.status, 200);
    assert.equal(author.body.isolated, true);

    const stranger = await api(ctx, 'GET', `/api/content/${res.body.item.id}`, { token: other.token });
    assert.equal(stranger.status, 404, '隔离态对外不存在');

    // 编辑后旧版本不得发布：新版本通过则只发布新内容
    const pass = countingRulesProvider();
    const job = ctx.db.prepare('SELECT * FROM moderation_jobs').get();
    assert.equal(job.attempts, 1);
    assert.ok(job.next_at, '首次失败后安排重试');

    // 直接替换适配器模拟服务恢复
    ctx.config.moderation.provider = pass;
    const edited = await api(ctx, 'PATCH', `/api/content/${res.body.item.id}`, { token, body: { text: '改过的正文' } });
    assert.equal(edited.body.item.status, 'published');
    assert.equal(edited.body.item.text, '改过的正文');
    assert.equal(ctx.count('moderation_jobs'), 1, '旧版本任务被去重清掉');
  });
});

test('D08-05 四次均超时转「检测暂不可用」，停止重试且无到时放行', async () => {
  const provider = timeoutProvider();
  await withServer({ provider }, async (ctx) => {
    const { token } = await loginAs(ctx, 'xiaoman');
    const other = await loginAs(ctx, 'laozhou');
    const res = await api(ctx, 'POST', '/api/content', { token, body: { kind: 'post', text: '反复超时' } });
    const id = res.body.item.id;

    for (const step of [100, 500, 3000]) {
      ctx.clock.ms += step;
      await ctx.sweep();
    }

    const job = ctx.db.prepare('SELECT * FROM moderation_jobs').get();
    assert.equal(job.attempts, 4, '首次 + 1/5/30 分钟各一次');
    assert.equal(job.state, 'exhausted');
    assert.equal(job.next_at, null, '停止后台重试');

    const author = await api(ctx, 'GET', `/api/content/${id}`, { token });
    assert.equal(author.body.item.status, 'unavailable');
    assert.equal(author.body.item.label, '检测暂不可用，未发布');
    assert.equal(author.body.item.canRetry, true);
    assert.equal(author.body.item.canDelete, true);

    ctx.clock.ms += 24 * 3600 * 1000;
    await ctx.sweep();
    const later = await api(ctx, 'GET', `/api/content/${id}`, { token });
    assert.equal(later.body.item.status, 'unavailable', '无到时放行');
    assert.equal((await api(ctx, 'GET', `/api/content/${id}`, { token: other.token })).status, 404);
  });
});

test('D08-06 评论违规只拦本条，不计数、不连带父帖', async () => {
  await withServer({}, async (ctx) => {
    const { token } = await loginAs(ctx, 'xiaoman');
    const post = (await api(ctx, 'POST', '/api/content', { token, body: { kind: 'post', text: '南湖公园遛狗' } })).body.item;

    const bad = await api(ctx, 'POST', `/api/content/${post.id}/comments`, { token, body: { text: '你这个蠢货' } });
    assert.equal(bad.status, 422);
    assert.equal(bad.body.error.fields.reason, '骚扰');

    const ok = await api(ctx, 'POST', `/api/content/${post.id}/comments`, { token, body: { text: '同去同去' } });
    assert.equal(ok.status, 201);

    const list = await api(ctx, 'GET', `/api/content/${post.id}/comments`, { token });
    assert.equal(list.body.total, 1, '违规评论不计入可见条数');
    const parent = await api(ctx, 'GET', `/api/content/${post.id}`, { token });
    assert.equal(parent.body.item.status, 'published', '不连带屏蔽父帖');
  });
});

test('D08-07 昵称含联系方式保存失败，保留上一合规版本', async () => {
  await withServer({}, async (ctx) => {
    const { token, user } = await loginAs(ctx, 'xiaoman');
    await api(ctx, 'PATCH', '/api/me', { token, body: { nickname: '小满' } });

    const bad = await api(ctx, 'PATCH', '/api/me', { token, body: { nickname: '加微信13800138000' } });
    assert.equal(bad.status, 422);
    assert.equal(bad.body.error.code, 'MODERATION_BLOCKED');
    assert.ok(bad.body.error.fields.nickname);
    assert.equal(bad.body.error.fields.effectiveNickname, '小满', '保留上一合规版本');

    const row = ctx.db.prepare('SELECT nickname FROM users WHERE id = ?').get(user.id);
    assert.equal(row.nickname, '小满', '旧值不被覆盖');

    // 原值本身也已被处置 → 前台显示系统默认值
    ctx.db.prepare('UPDATE users SET nickname = ? WHERE id = ?').run('加微信999', user.id);
    const again = await api(ctx, 'PATCH', '/api/me', { token, body: { nickname: '扫码加vx' } });
    assert.equal(again.status, 422);
    assert.match(again.body.error.fields.effectiveNickname, /^宠爪用户/);
  });
});

test('D08-08 未结举报跨 24h 仍不新建，可补证并触发安全提醒', async () => {
  await withServer({}, async (ctx) => {
    const { token } = await loginAs(ctx, 'xiaoman');
    const first = await api(ctx, 'POST', '/api/reports', { token, body: { targetType: 'post', targetId: 'po_5', reason: '骚扰', note: '评论区辱骂' } });
    assert.equal(first.status, 201);

    ctx.clock.ms += 25 * 3600 * 1000;
    const again = await api(ctx, 'POST', '/api/reports', { token, body: { targetType: 'post', targetId: 'po_5', reason: '隐私泄露' } });
    assert.equal(again.status, 200);
    assert.equal(again.body.deduped, true, '未结单即使超过 24h 也只允许补证');
    assert.equal(again.body.report.id, first.body.report.id);
    assert.equal(again.body.allowEvidence, true);

    const ev = await api(ctx, 'POST', `/api/reports/${first.body.report.id}/evidence`, {
      token, body: { evidence: [{ url: '/uploads/e1.png' }] }
    });
    assert.equal(ev.status, 200);
    assert.equal(ev.body.safetyAlert, true);
    assert.equal(ctx.count('reports'), 1, '去重键与原因无关');
  });
});

test('D08-09 已结 24h 连续判定：15:59 不可新建、16:00 可新建', async () => {
  await withServer({ start: Date.parse('2026-12-07T16:00:00+08:00') }, async (ctx) => {
    const { token } = await loginAs(ctx, 'xiaoman');
    const ops = await loginAs(ctx, 'ops_li');
    seedOps(ctx, ops.user.id);

    const first = await api(ctx, 'POST', '/api/reports', { token, body: { targetType: 'post', targetId: 'po_9', reason: '违法违规' } });
    assert.equal(first.status, 201);

    ctx.clock.ms += 3600 * 1000; // 周一 17:00 结案
    const closed = await api(ctx, 'POST', `/api/reports/${first.body.report.id}/close`, { token: ops.token });
    assert.equal(closed.status, 200);

    ctx.clock.ms = Date.parse('2026-12-08T15:59:00+08:00');
    const before = await api(ctx, 'POST', '/api/reports', { token, body: { targetType: 'post', targetId: 'po_9', reason: '骚扰' } });
    assert.equal(before.body.deduped, true, '连续 24h 未满不新建');
    assert.equal(before.body.canRequestReview, true);

    ctx.clock.ms = Date.parse('2026-12-08T16:00:00+08:00');
    const after = await api(ctx, 'POST', '/api/reports', { token, body: { targetType: 'post', targetId: 'po_9', reason: '骚扰' } });
    assert.equal(after.status, 201, '满 24h 可新报');
    assert.equal(ctx.count('reports'), 2);
  });
});

test('D08-10 被举报人与未分派运营看不到举报内容', async () => {
  await withServer({}, async (ctx) => {
    const { token } = await loginAs(ctx, 'xiaoman');
    const ayou = await loginAs(ctx, 'ayou');
    const ops = await loginAs(ctx, 'ops_li');
    seedOps(ctx, ops.user.id);

    const rp = await api(ctx, 'POST', '/api/reports', {
      token, body: { targetType: 'post', targetId: 'po_1', reason: '骚扰', note: '私信辱骂', evidence: [{ url: '/uploads/x.png' }] }
    });

    const respondent = await api(ctx, 'GET', `/api/reports/${rp.body.report.id}`, { token: ayou.token });
    assert.equal(respondent.status, 403);
    assert.equal(respondent.body.error.message, '无法查看该举报');
    const text = JSON.stringify(respondent.body);
    for (const leak of ['私信辱骂', 'x.png', 'xiaoman']) {
      assert.equal(text.includes(leak), false, `不披露 ${leak}`);
    }

    const unassigned = await api(ctx, 'GET', `/api/reports/${rp.body.report.id}`, { token: ops.token });
    assert.equal(unassigned.status, 403, '未分派不放行');

    await api(ctx, 'POST', `/api/reports/${rp.body.report.id}/assign`, { token: ops.token, body: { assigneeId: ops.user.id } });
    const assigned = await api(ctx, 'GET', `/api/reports/${rp.body.report.id}`, { token: ops.token });
    assert.equal(assigned.status, 200);
    assert.equal(assigned.body.report.assignedView, true);
  });
});

test('D08-11 拉黑后不能申请、未中选申请停止参与选择、解除不恢复', async () => {
  await withServer({}, async (ctx) => {
    // 跨单契约：requests / request_apps 属 #2。这里在临时库重建为最小同构表，
    // 使断言语义在「#2 未合入 / 已合入」两种状态下一致（仅测试库，不影响生产 schema）。
    ctx.db.exec(`
      DROP TABLE IF EXISTS request_apps;
      DROP TABLE IF EXISTS requests;
      CREATE TABLE requests (id TEXT PRIMARY KEY, owner_id TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'open');
      CREATE TABLE request_apps (id TEXT PRIMARY KEY, request_id TEXT NOT NULL, applicant_id TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'pending');
    `);
    const { token, user } = await loginAs(ctx, 'xiaoman');
    const ayou = await loginAs(ctx, 'ayou');
    ctx.db.prepare('INSERT INTO requests (id, owner_id, status) VALUES (?, ?, ?)').run('r_2', user.id, 'open');
    ctx.db.prepare('INSERT INTO request_apps (id, request_id, applicant_id, status) VALUES (?, ?, ?, ?)').run('ap_2', 'r_2', ayou.user.id, 'pending');

    const blocked = await api(ctx, 'POST', `/api/blocks/${ayou.user.id}`, { token });
    assert.equal(blocked.status, 200);
    assert.equal(blocked.body.stoppedApplications, 1, '未中选申请停止参与选择');

    const caps = await api(ctx, 'GET', `/api/capabilities?peerId=${user.id}`, { token: ayou.token });
    assert.equal(caps.body.capabilities.apply, false);
    assert.equal(caps.body.capabilities.newSession, false);

    const appRow = ctx.db.prepare('SELECT status FROM request_apps WHERE id = ?').get('ap_2');
    assert.equal(appRow.status, 'stopped');

    const unblocked = await api(ctx, 'DELETE', `/api/blocks/${ayou.user.id}`, { token });
    assert.equal(unblocked.body.restoredApplications, 0);
    assert.equal(ctx.db.prepare('SELECT status FROM request_apps WHERE id = ?').get('ap_2').status, 'stopped', '解除拉黑不自动恢复');
  });
});

test('D08-12 拉黑期间内容互不可见、不能新建会话', async () => {
  await withServer({}, async (ctx) => {
    const { token, user } = await loginAs(ctx, 'xiaoman');
    const ayou = await loginAs(ctx, 'ayou');
    const post = (await api(ctx, 'POST', '/api/content', { token, body: { kind: 'post', text: '布丁找玩伴' } })).body.item;

    await api(ctx, 'POST', `/api/blocks/${ayou.user.id}`, { token });

    const hidden = await api(ctx, 'GET', `/api/content/${post.id}`, { token: ayou.token });
    assert.equal(hidden.status, 404, '拉黑期间内容不可见');

    const caps = await api(ctx, 'GET', `/api/capabilities?peerId=${user.id}`, { token: ayou.token });
    assert.equal(caps.body.capabilities.newSession, false);
    assert.equal(caps.body.capabilities.freeText, false);

    const authorView = await api(ctx, 'GET', '/api/blocks', { token });
    assert.equal(authorView.body.items.length, 1, '拉黑关系记录在案，赞/藏关系不清除（属 #3）');
  });
});

test('D08-13 履约中互黑：仅预设短语与结构化操作，地址卡健康卡立即停展', async () => {
  await withServer({}, async (ctx) => {
    const { token, user } = await loginAs(ctx, 'xiaoman');
    const ayou = await loginAs(ctx, 'ayou');
    seedOrder(ctx, { id: 'r_3', ownerId: user.id, providerId: ayou.user.id, status: 'confirmed' });

    await api(ctx, 'POST', `/api/blocks/${ayou.user.id}`, { token });
    await api(ctx, 'POST', `/api/blocks/${user.id}`, { token: ayou.token });

    const caps = await api(ctx, 'GET', `/api/capabilities?peerId=${user.id}&orderId=r_3`, { token: ayou.token });
    const c = caps.body.capabilities;
    assert.equal(c.freeText, false, '自由文本不可用');
    assert.equal(c.images, false, '发图不可用');
    assert.equal(c.newAddress, false, '新地址/联系方式不可用');
    assert.equal(c.addressCard, false, '地址卡立即停展');
    assert.equal(c.healthCard, false, '健康卡立即停展');
    assert.equal(c.presetPhrases, true, '预设短语可用');
    assert.equal(c.structuredOps, true, '结构化操作可用');
    assert.equal(c.requestCancel, true, '申请取消可用');
    assert.equal(c.readOnly, false, '履约中不是只读');
  });
});

test('D08-14 解除拉黑不恢复授权，履约终态只读', async () => {
  await withServer({}, async (ctx) => {
    const { token, user } = await loginAs(ctx, 'xiaoman');
    const ayou = await loginAs(ctx, 'ayou');
    seedOrder(ctx, { id: 'r_4', ownerId: user.id, providerId: ayou.user.id, status: 'confirmed' });
    await api(ctx, 'POST', `/api/blocks/${ayou.user.id}`, { token });

    const during = await api(ctx, 'GET', `/api/capabilities?peerId=${user.id}&orderId=r_4`, { token: ayou.token });
    assert.equal(during.body.capabilities.healthCard, false);

    await api(ctx, 'DELETE', `/api/blocks/${ayou.user.id}`, { token });

    const after = await api(ctx, 'GET', `/api/capabilities?peerId=${user.id}&orderId=r_4`, { token: ayou.token });
    assert.equal(after.body.capabilities.healthCard, false, '解除拉黑不恢复授权');
    assert.equal(after.body.capabilities.freeText, true, '自由文本随拉黑解除恢复');
    const order = ctx.db.prepare('SELECT * FROM safety_orders WHERE id = ?').get('r_4');
    assert.ok(order.address_suspended_at, '停展状态保留');

    ctx.db.prepare("UPDATE safety_orders SET status = 'completed' WHERE id = ?").run('r_4');
    const terminal = await api(ctx, 'GET', `/api/capabilities?orderId=r_4`, { token: ayou.token });
    assert.equal(terminal.body.capabilities.readOnly, true, '终态会话只读');
    assert.equal(terminal.body.capabilities.report, true);
    assert.equal(terminal.body.capabilities.appeal, true);
  });
});

test('D08-15 注销回执≠删除：撤销会话、隐藏主页、禁新业务、未结走受限入口', async () => {
  await withServer({}, async (ctx) => {
    const { token, user } = await loginAs(ctx, 'xiaoman');
    await api(ctx, 'POST', '/api/reports', { token, body: { targetType: 'post', targetId: 'po_2', reason: '骚扰' } });

    const res = await api(ctx, 'POST', '/api/account/deletion', { token });
    assert.equal(res.status, 202);
    const receipt = res.body.receipt;
    assert.ok(receipt.immediate.sessionsRevoked >= 1);
    assert.equal(receipt.immediate.profileHidden, true);
    assert.equal(receipt.immediate.newBusinessBlocked, true);
    assert.equal(receipt.openItems.reports, 1);
    assert.ok(receipt.openItems.restrictedEntry);
    assert.match(receipt.note, /不是删除/);

    const afterToken = await api(ctx, 'GET', '/api/pets', { token });
    assert.equal(afterToken.status, 401, '会话立即失效');

    const row = ctx.db.prepare('SELECT hidden_at FROM users WHERE id = ?').get(user.id);
    assert.ok(row.hidden_at, '主页隐藏');
    assert.equal(ctx.count('users'), 1, '回执不等于删除，账号数据仍在');
  });
});

test('D08-16 禁言与封禁效果：服务不自动取消、订单转安全工单且不自动完成', async () => {
  await withServer({}, async (ctx) => {
    const { token, user } = await loginAs(ctx, 'xiaoman');
    const ayou = await loginAs(ctx, 'ayou');
    const ops = await loginAs(ctx, 'ops_li');
    seedOps(ctx, ops.user.id);
    seedOrder(ctx, { id: 'r_5', ownerId: user.id, providerId: ayou.user.id, status: 'confirmed' });

    const mute = await api(ctx, 'POST', '/api/ops/sanctions', { token: ops.token, body: { userId: user.id, type: 'mute', reason: '社区辱骂' } });
    assert.equal(mute.status, 200);

    const mutedCaps = await api(ctx, 'GET', '/api/capabilities?orderId=r_5', { token });
    assert.equal(mutedCaps.body.capabilities.communityPost, false, '禁言禁发言');
    assert.equal(mutedCaps.body.capabilities.freeText, false, '禁言禁自由聊天');
    assert.equal(mutedCaps.body.capabilities.structuredOps, true, '服务不自动取消');
    assert.equal(ctx.db.prepare('SELECT status FROM safety_orders WHERE id = ?').get('r_5').status, 'confirmed');

    const ban = await api(ctx, 'POST', '/api/ops/sanctions', { token: ops.token, body: { userId: user.id, type: 'ban', reason: '多次违规' } });
    assert.equal(ban.status, 200);
    assert.equal(ban.body.tickets, 1, '既有订单转安全工单');

    const ticket = ctx.db.prepare('SELECT * FROM safety_tickets WHERE order_id = ?').get('r_5');
    assert.equal(ticket.notice, '暂停交接');

    const bannedCaps = await api(ctx, 'GET', '/api/capabilities?orderId=r_5', { token });
    assert.equal(bannedCaps.body.capabilities.structuredOps, false);
    assert.equal(bannedCaps.body.capabilities.report, true, '仍可求助与举证');
    assert.equal(bannedCaps.body.capabilities.appeal, true);
    assert.equal(ctx.db.prepare('SELECT status FROM safety_orders WHERE id = ?').get('r_5').status, 'confirmed', '不自动完成、不推定违约');
  });
});

test('D08-17 举报原图仅举报人与获分派者可读；参数边界', async () => {
  await withServer({}, async (ctx) => {
    const { token } = await loginAs(ctx, 'xiaoman');
    const ayou = await loginAs(ctx, 'ayou');
    const ops = await loginAs(ctx, 'ops_li');
    seedOps(ctx, ops.user.id);

    const bad = await api(ctx, 'POST', '/api/reports', { token, body: { targetType: 'post', targetId: 'po_1' } });
    assert.equal(bad.status, 400);
    assert.ok(bad.body.error.fields.reason, '原因必选');

    const longNote = await api(ctx, 'POST', '/api/reports', { token, body: { targetType: 'post', targetId: 'po_1', reason: '骚扰', note: '一'.repeat(301) } });
    assert.equal(longNote.status, 400);
    assert.ok(longNote.body.error.fields.note);

    const tooMany = await api(ctx, 'POST', '/api/reports', {
      token, body: { targetType: 'post', targetId: 'po_1', reason: '骚扰', evidence: [1, 2, 3, 4].map((i) => ({ url: `/uploads/${i}.png` })) }
    });
    assert.equal(tooMany.status, 400);
    assert.ok(tooMany.body.error.fields.evidence);

    const rp = await api(ctx, 'POST', '/api/reports', {
      token,
      body: { targetType: 'post', targetId: 'po_1', reason: '隐私泄露', note: '第 2 张有门牌', evidence: [1, 2, 3].map((i) => ({ url: `/uploads/${i}.png` })) }
    });
    assert.equal(rp.status, 201);

    const respondent = await api(ctx, 'GET', `/api/reports/${rp.body.report.id}`, { token: ayou.token });
    assert.equal(respondent.status, 403);
    assert.equal(JSON.stringify(respondent.body).includes('uploads'), false, '被举报人拿不到原图与链接');

    const unassigned = await api(ctx, 'GET', `/api/reports/${rp.body.report.id}`, { token: ops.token });
    assert.equal(unassigned.status, 403);

    await api(ctx, 'POST', `/api/reports/${rp.body.report.id}/assign`, { token: ops.token, body: { assigneeId: ops.user.id } });
    const assigned = await api(ctx, 'GET', `/api/reports/${rp.body.report.id}`, { token: ops.token });
    assert.equal(assigned.status, 200);
    assert.equal(assigned.body.report.evidence.length, 3);
  });
});
