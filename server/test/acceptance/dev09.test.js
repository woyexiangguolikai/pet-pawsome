'use strict';

/**
 * #9 验收：运营处置后台与审计（虚构数据）
 *
 * 覆盖范围：运营鉴权与两级角色、统一工单队列、无工单不可调阅、处置理由与留痕、
 * 举报/申诉/争议/异常单四类处置、账号限制与到期恢复、规则版本、审计查询。
 *
 * 不覆盖：真实微信触达与真机界面（#10）、支付/担保/轨迹（本单不做）、
 * 线下费用与赔偿（明确不裁定，见 D09-08）。
 */

const test = require('node:test');
const assert = require('node:assert');
const { startServer, api, loginAs } = require('../helpers');
const { createStaffAccount } = require('../../src/ops');

const T0 = Date.parse('2026-12-04T10:00:00+08:00');
const DAY = 24 * 60 * 60 * 1000;
const OPS_PASSWORD = 'ops2026pass';

async function withServer(fn, overrides = {}) {
  const clock = { ms: T0 };
  const ctx = await startServer({ now: () => clock.ms, opsSensitiveAccess: true, ...overrides });
  ctx.clock = clock;
  try {
    return await fn(ctx);
  } finally {
    await ctx.stop();
  }
}

function seedStaff(ctx, login, role = 'reviewer', name = '林可') {
  return createStaffAccount(ctx.db, { login, password: OPS_PASSWORD, name, role });
}

async function staffLogin(ctx, login) {
  const res = await api(ctx, 'POST', '/api/ops/sessions', { body: { login, password: OPS_PASSWORD } });
  assert.equal(res.status, 200, JSON.stringify(res.body));
  return { token: res.body.token, staff: res.body.staff };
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

async function confirmedOrder(ctx, ownerToken, providerToken, over = {}) {
  const pet = await newPet(ctx, ownerToken, over.petName || '布丁');
  const pub = await publish(ctx, ownerToken, pet.id, over);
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
  return { id, petId: pet.id, request: pick.body.request };
}

async function postContent(ctx, token, text = '今天带狗去了江边，风很大') {
  const res = await api(ctx, 'POST', '/api/content', { token, body: { kind: 'post', text, images: [] } });
  assert.equal(res.status, 201, JSON.stringify(res.body));
  return res.body.item;
}

async function report(ctx, token, { targetType, targetId, reason = '骚扰', note = '' }) {
  const res = await api(ctx, 'POST', '/api/reports', {
    token,
    body: { targetType, targetId, reason, note }
  });
  assert.ok([200, 201].includes(res.status), JSON.stringify(res.body));
  return res.body.report.id;
}

function caseOf(ctx, kind, refId) {
  return ctx.db.prepare('SELECT * FROM ops_cases WHERE kind = ? AND ref_id = ?').get(kind, refId);
}

function notificationsOf(ctx, token) {
  return api(ctx, 'GET', '/api/notifications?limit=50', { token }).then((r) => r.body.items);
}

/* ------------------------------ 鉴权 ------------------------------ */

test('D09-01 运营独立登录：错误密码拒绝，普通会话不可访问后台', async () => {
  await withServer(async (ctx) => {
    seedStaff(ctx, 'linke', 'admin', '林可');
    const user = await loginAs(ctx, 'xiaoman');

    const anon = await api(ctx, 'GET', '/api/ops/queue', {});
    assert.equal(anon.status, 401);

    const asUser = await api(ctx, 'GET', '/api/ops/queue', { token: user.token });
    assert.equal(asUser.status, 403);
    assert.equal(asUser.body.error.code, 'OPS_REQUIRED');

    const wrong = await api(ctx, 'POST', '/api/ops/sessions', { body: { login: 'linke', password: 'wrong-pass' } });
    assert.equal(wrong.status, 401);
    assert.equal(wrong.body.error.code, 'OPS_LOGIN_FAILED');

    const login = await staffLogin(ctx, 'linke');
    assert.equal(login.staff.role, 'admin');
    assert.equal(login.staff.name, '林可');

    const me = await api(ctx, 'GET', '/api/ops/me', { token: login.token });
    assert.equal(me.status, 200);
    assert.equal(me.body.staff.login, 'linke');

    // 登录与失败都写审计，不记录密码
    const actions = ctx.db.prepare("SELECT action, result FROM ops_audit_log ORDER BY at").all();
    assert.ok(actions.some((a) => a.action === 'login' && a.result === 'ok'));
    assert.ok(actions.some((a) => a.action === 'login' && a.result === 'failed'));
  });
});

test('D09-02 两级角色：审核员不能发规则或指派他人，管理员可以', async () => {
  await withServer(async (ctx) => {
    const reviewer = seedStaff(ctx, 'shenhe', 'reviewer', '沈禾');
    const admin = seedStaff(ctx, 'guanli', 'admin', '林可');
    const reviewerSession = await staffLogin(ctx, 'shenhe');
    const adminSession = await staffLogin(ctx, 'guanli');

    const user = await loginAs(ctx, 'ayou');
    const reportId = await report(ctx, user.token, { targetType: 'user', targetId: user.user.id });
    const caseRow = caseOf(ctx, 'report', reportId);
    assert.ok(caseRow, '举报应生成工单');

    const ruleAsReviewer = await api(ctx, 'POST', '/api/ops/rules/versions', {
      token: reviewerSession.token,
      body: { changes: '调整骚扰词表' }
    });
    assert.equal(ruleAsReviewer.status, 403);
    assert.equal(ruleAsReviewer.body.error.code, 'ADMIN_REQUIRED');

    const assignAsReviewer = await api(ctx, 'POST', `/api/ops/cases/${caseRow.id}/assign`, {
      token: reviewerSession.token,
      body: { staffId: admin.userId }
    });
    assert.equal(assignAsReviewer.status, 403);
    assert.equal(assignAsReviewer.body.error.code, 'ADMIN_REQUIRED');

    const assignAsAdmin = await api(ctx, 'POST', `/api/ops/cases/${caseRow.id}/assign`, {
      token: adminSession.token,
      body: { staffId: reviewer.userId }
    });
    assert.equal(assignAsAdmin.status, 200);
    assert.equal(assignAsAdmin.body.case.assigneeId, reviewer.userId);
  });
});

/* ------------------------------ 工单与调阅 ------------------------------ */

test('D09-03 举报进队列：一条举报一张工单，重复举报不新增', async () => {
  await withServer(async (ctx) => {
    const author = await loginAs(ctx, 'xiaoman');
    const reporter = await loginAs(ctx, 'ayou');
    seedStaff(ctx, 'linke', 'reviewer');
    const ops = await staffLogin(ctx, 'linke');

    const post = await postContent(ctx, author.token);
    const first = await report(ctx, reporter.token, { targetType: 'post', targetId: post.id, reason: '骚扰' });
    const again = await report(ctx, reporter.token, { targetType: 'post', targetId: post.id, reason: '骚扰' });
    assert.equal(again, first, '24 小时内重复举报命中同一条');

    const queue = await api(ctx, 'GET', '/api/ops/queue', { token: ops.token });
    assert.equal(queue.status, 200);
    assert.equal(queue.body.items.length, 1);
    assert.equal(queue.body.items[0].kind, 'report');
    assert.equal(queue.body.items[0].subjectId, author.user.id, '工单对象应是帖子作者');
    assert.equal(queue.body.counts.report, 1);
    assert.equal(ctx.db.prepare("SELECT COUNT(*) AS c FROM ops_cases WHERE kind = 'report'").get().c, 1);
  });
});

test('D09-04 无工单不可调阅：直接查账号敏感字段被拒并写审计', async () => {
  await withServer(async (ctx) => {
    const user = await loginAs(ctx, 'xiaoman');
    await newPet(ctx, user.token);
    seedStaff(ctx, 'linke', 'reviewer');
    const ops = await staffLogin(ctx, 'linke');

    const denied = await api(ctx, 'GET', `/api/ops/accounts/${user.user.id}/sensitive?field=health`, { token: ops.token });
    assert.equal(denied.status, 403);
    assert.equal(denied.body.error.code, 'CASE_REQUIRED');

    const audit = await api(ctx, 'GET', '/api/ops/audit?tab=access', { token: ops.token });
    assert.equal(audit.status, 200);
    const row = audit.body.items[0];
    assert.equal(row.result, 'denied');
    assert.equal(row.reason, 'NO_CASE');
    assert.equal(row.operator, '林可');
    assert.equal(row.subjectId, user.user.id);
  });
});

test('D09-05 工单授权：未认领拒绝，认领后按本单照护需要放行且逐次留痕', async () => {
  await withServer(async (ctx) => {
    const subject = await loginAs(ctx, 'xiaoman');
    const provider = await loginAs(ctx, 'ayou');
    seedStaff(ctx, 'linke', 'reviewer', '林可');
    const ops = await staffLogin(ctx, 'linke');

    // 健康资料只在「工单确有照护核实需要」时放行，因此正例必须挂在已履约的订单争议上
    const order = await confirmedOrder(ctx, subject.token, provider.token);
    const health = await api(ctx, 'PATCH', `/api/pets/${order.petId}/health`, {
      token: subject.token,
      body: { allergyHistory: '鸡肉过敏', nextVaccineAt: '2026-12-20' }
    });
    assert.equal(health.status, 200, JSON.stringify(health.body));
    await api(ctx, 'POST', `/api/orders/${order.id}/start`, { token: provider.token, body: {} });

    const made = await api(ctx, 'POST', '/api/ops/cases', {
      token: ops.token,
      body: { kind: 'dispute', orderId: order.id, note: '服务方称狗有护食行为，需核对照护注意事项' }
    });
    assert.equal(made.status, 201, JSON.stringify(made.body));
    const caseRow = made.body.case;
    const healthUrl = `/api/ops/cases/${caseRow.id}/subject?field=health&petId=${order.petId}&orderId=${order.id}`;

    const beforeClaim = await api(ctx, 'GET', healthUrl, { token: ops.token });
    assert.equal(beforeClaim.status, 403);
    assert.equal(beforeClaim.body.error.code, 'CASE_NOT_ASSIGNED');

    const assigned = await api(ctx, 'POST', `/api/ops/cases/${caseRow.id}/assign`, { token: ops.token, body: {} });
    assert.equal(assigned.status, 200);

    const allowed = await api(ctx, 'GET', healthUrl, { token: ops.token });
    assert.equal(allowed.status, 200, JSON.stringify(allowed.body));
    assert.equal(allowed.body.value.allergyHistory, '鸡肉过敏');
    assert.deepEqual(allowed.body.fields, ['allergyHistory'], '只下发必要字段');
    assert.equal(allowed.body.value.nextVaccineAt, undefined, '疫苗日期不属照护核实范围');
    assert.equal(allowed.body.auditLogged, true);

    const audit = await api(ctx, 'GET', '/api/ops/audit?tab=access&limit=10', { token: ops.token });
    const results = audit.body.items.map((i) => `${i.result}:${i.reason || 'ok'}`);
    assert.ok(results.includes('denied:CASE_NOT_ASSIGNED'));
    assert.ok(results.includes('allowed:ok'));
  });
});

/* ------------------------------ 处置 ------------------------------ */

test('D09-06 举报处置：屏蔽内容、双方回执、理由必填、不可重复处置', async () => {
  await withServer(async (ctx) => {
    const author = await loginAs(ctx, 'xiaoman');
    const reporter = await loginAs(ctx, 'ayou');
    seedStaff(ctx, 'linke', 'reviewer', '林可');
    const ops = await staffLogin(ctx, 'linke');

    const post = await postContent(ctx, author.token);
    const reportId = await report(ctx, reporter.token, { targetType: 'post', targetId: post.id, reason: '骚扰' });
    const caseRow = caseOf(ctx, 'report', reportId);

    const noReason = await api(ctx, 'POST', `/api/ops/cases/${caseRow.id}/decision`, {
      token: ops.token,
      body: { action: 'block_content', reason: '太短' }
    });
    assert.equal(noReason.status, 400);
    assert.ok(noReason.body.error.fields.reason);

    const done = await api(ctx, 'POST', `/api/ops/cases/${caseRow.id}/decision`, {
      token: ops.token,
      body: { action: 'block_content', reason: '内容含辱骂，按规则屏蔽' }
    });
    assert.equal(done.status, 200, JSON.stringify(done.body));
    assert.equal(done.body.case.status, 'resolved');
    assert.equal(done.body.case.decision.actionLabel, '屏蔽内容并提醒作者');
    assert.equal(ctx.db.prepare('SELECT status FROM content_items WHERE id = ?').get(post.id).status, 'blocked');

    const again = await api(ctx, 'POST', `/api/ops/cases/${caseRow.id}/decision`, {
      token: ops.token,
      body: { action: 'keep_content', reason: '再看一次' }
    });
    assert.equal(again.status, 409);
    assert.equal(again.body.error.code, 'CASE_CLOSED');

    // 当事人回执：举报人看到结论、理由、处理人；不披露举报人身份
    const view = await api(ctx, 'GET', `/api/reports/${reportId}`, { token: reporter.token });
    assert.equal(view.status, 200);
    assert.equal(view.body.report.status, 'closed');
    assert.equal(view.body.report.decision.label, '屏蔽内容并提醒作者');
    assert.equal(view.body.report.decision.operator, '林可');
    assert.equal(view.body.report.decision.reason, '内容含辱骂，按规则屏蔽');

    const reportNotices = (await notificationsOf(ctx, reporter.token)).filter((n) => n.type === 'report_resolved');
    const authorNotices = (await notificationsOf(ctx, author.token)).filter((n) => n.type === 'report_resolved');
    assert.equal(reportNotices.length, 1);
    assert.equal(authorNotices.length, 1, '作者应收到处置说明，但不含举报人');
  });
});

test('D09-07 评价申诉：隐藏内容保留星级，当事人可查结果', async () => {
  await withServer(async (ctx) => {
    const owner = await loginAs(ctx, 'xiaoman');
    const provider = await loginAs(ctx, 'ayou');
    seedStaff(ctx, 'linke', 'reviewer', '林可');
    const ops = await staffLogin(ctx, 'linke');

    const { id } = await confirmedOrder(ctx, owner.token, provider.token);
    await api(ctx, 'POST', `/api/orders/${id}/start`, { token: provider.token, body: {} });
    await api(ctx, 'POST', `/api/orders/${id}/complete`, { token: provider.token, body: {} });
    const done = await api(ctx, 'POST', `/api/orders/${id}/complete/confirm`, { token: owner.token, body: {} });
    assert.equal(done.status, 200, JSON.stringify(done.body));

    const review = await api(ctx, 'POST', `/api/orders/${id}/reviews`, {
      token: owner.token,
      body: { scores: { punctuality: 1, communication: 1, execution: 1 }, text: '迟到很久，联系不上' }
    });
    assert.equal(review.status, 201, JSON.stringify(review.body));
    const reviewId = review.body.review.id;

    const appeal = await api(ctx, 'POST', `/api/reviews/${reviewId}/appeal`, {
      token: provider.token,
      body: { reason: '当天暴雨，已提前说明并补做' }
    });
    assert.equal(appeal.status, 201, JSON.stringify(appeal.body));

    const caseRow = ctx.db.prepare("SELECT * FROM ops_cases WHERE kind = 'appeal'").get();
    assert.ok(caseRow, '申诉应生成工单');

    const resolved = await api(ctx, 'POST', `/api/ops/cases/${caseRow.id}/decision`, {
      token: ops.token,
      body: { action: 'hide_review', reason: '天气原因已说明，隐藏文字保留星级' }
    });
    assert.equal(resolved.status, 200, JSON.stringify(resolved.body));

    const stored = ctx.db.prepare('SELECT status, appeal_status FROM order_reviews WHERE id = ?').get(reviewId);
    assert.equal(stored.status, 'hidden');
    assert.equal(stored.appeal_status, 'resolved');

    const receipt = await api(ctx, 'GET', `/api/reviews/${reviewId}/appeal`, { token: provider.token });
    assert.equal(receipt.status, 200);
    assert.equal(receipt.body.appeal.status, 'resolved');
    assert.equal(receipt.body.appeal.label, '隐藏评价内容，保留星级');
    assert.equal(receipt.body.appeal.operator, '林可');

    const notices = (await notificationsOf(ctx, provider.token)).filter((n) => n.type === 'appeal_resolved');
    assert.equal(notices.length, 1);
  });
});

test('D09-08 履约争议：不裁定费用，带金额字段被拒，记录后双方收到说明', async () => {
  await withServer(async (ctx) => {
    const owner = await loginAs(ctx, 'xiaoman');
    const provider = await loginAs(ctx, 'ayou');
    seedStaff(ctx, 'linke', 'reviewer', '林可');
    const ops = await staffLogin(ctx, 'linke');

    const { id } = await confirmedOrder(ctx, owner.token, provider.token);
    const made = await api(ctx, 'POST', '/api/ops/cases', {
      token: ops.token,
      body: { kind: 'dispute', orderId: id, note: '双方对是否迟到各执一词' }
    });
    assert.equal(made.status, 201, JSON.stringify(made.body));
    const caseId = made.body.case.id;

    const withMoney = await api(ctx, 'POST', `/api/ops/cases/${caseId}/decision`, {
      token: ops.token,
      body: { action: 'record_only', reason: '希望平台判赔一半', compensation: 50 }
    });
    assert.equal(withMoney.status, 422);
    assert.equal(withMoney.body.error.code, 'POLICY_NO_COMPENSATION');
    assert.equal(ctx.db.prepare('SELECT status FROM ops_cases WHERE id = ?').get(caseId).status, 'open');

    const recorded = await api(ctx, 'POST', `/api/ops/cases/${caseId}/decision`, {
      token: ops.token,
      body: { action: 'record_only', reason: '记录双方陈述，建议线下协商' }
    });
    assert.equal(recorded.status, 200, JSON.stringify(recorded.body));
    assert.ok(recorded.body.effects.notified >= 2);

    const detail = await api(ctx, 'GET', `/api/ops/cases/${caseId}`, { token: ops.token });
    assert.equal(detail.body.source.compensation, false);
    assert.equal(detail.body.case.decision.action, 'record_only');

    const ownerNotices = (await notificationsOf(ctx, owner.token)).filter((n) => n.type === 'dispute_recorded');
    const providerNotices = (await notificationsOf(ctx, provider.token)).filter((n) => n.type === 'dispute_recorded');
    assert.equal(ownerNotices.length, 1);
    assert.equal(providerNotices.length, 1);
  });
});

/* ------------------------------ 账号治理 ------------------------------ */

test('D09-09 限制发布 7 天：服务端拦截、到期自动恢复、解除需理由', async () => {
  await withServer(async (ctx) => {
    const user = await loginAs(ctx, 'xiaoman');
    const pet = await newPet(ctx, user.token);
    seedStaff(ctx, 'linke', 'reviewer', '林可');
    const ops = await staffLogin(ctx, 'linke');

    const noReason = await api(ctx, 'POST', `/api/ops/users/${user.user.id}/sanctions`, {
      token: ops.token,
      body: { type: 'restrict', days: 7, reason: '' }
    });
    assert.equal(noReason.status, 400);

    const applied = await api(ctx, 'POST', `/api/ops/users/${user.user.id}/sanctions`, {
      token: ops.token,
      body: { type: 'restrict', days: 7, reason: '连续发布广告' }
    });
    assert.equal(applied.status, 200, JSON.stringify(applied.body));
    assert.ok(applied.body.sanction.expiresAt);

    const blockedPost = await api(ctx, 'POST', '/api/content', { token: user.token, body: { kind: 'post', text: '再发一条', images: [] } });
    assert.equal(blockedPost.status, 403);
    assert.equal(blockedPost.body.error.code, 'ACCOUNT_RESTRICTED');

    const blockedRequest = await publish(ctx, user.token, pet.id);
    assert.equal(blockedRequest.status, 403);
    assert.equal(blockedRequest.body.error.code, 'ACCOUNT_RESTRICTED');

    const caps = await api(ctx, 'GET', '/api/capabilities', { token: user.token });
    assert.equal(caps.body.capabilities.communityPost, false);
    assert.equal(caps.body.capabilities.publishRequest, false);
    assert.equal(caps.body.sanction.until, applied.body.sanction.expiresAt);

    // 到期自动恢复：不靠定时任务，时间比较即可
    ctx.clock.ms += 8 * DAY;
    const after = await api(ctx, 'GET', '/api/capabilities', { token: user.token });
    assert.equal(after.body.capabilities.communityPost, true);
    const post = await postContent(ctx, user.token);
    assert.equal(post.status, 'published');

    // 解除也写审计
    const muted = await api(ctx, 'POST', `/api/ops/users/${user.user.id}/sanctions`, {
      token: ops.token,
      body: { type: 'mute', reason: '会话内辱骂' }
    });
    assert.equal(muted.status, 200);
    const lift = await api(ctx, 'POST', `/api/ops/users/${user.user.id}/sanctions/lift`, {
      token: ops.token,
      body: { reason: '已沟通并道歉' }
    });
    assert.equal(lift.status, 200, JSON.stringify(lift.body));
    const audit = await api(ctx, 'GET', '/api/ops/audit?tab=actions&limit=20', { token: ops.token });
    assert.ok(audit.body.items.some((i) => i.action === 'sanction_lift'));
  });
});

/* ------------------------------ 规则与异常单 ------------------------------ */

test('D09-10 规则版本：当前版本与历史可查，发布只增不改', async () => {
  await withServer(async (ctx) => {
    seedStaff(ctx, 'linke', 'admin', '林可');
    const ops = await staffLogin(ctx, 'linke');

    const rules = await api(ctx, 'GET', '/api/ops/rules', { token: ops.token });
    assert.equal(rules.status, 200);
    assert.equal(rules.body.current.version, 'v1.4');
    assert.equal(rules.body.current.items.length, 5);
    assert.equal(typeof rules.body.current.items[0].hits30d, 'number');
    assert.deepEqual(rules.body.history.map((h) => h.version), ['v1.4', 'v1.3', 'v1.2']);

    const published = await api(ctx, 'POST', '/api/ops/rules/versions', {
      token: ops.token,
      body: { changes: '新增广告刷屏判定，命中先提醒' }
    });
    assert.equal(published.status, 201, JSON.stringify(published.body));
    assert.equal(published.body.current.version, 'v1.5');

    const after = await api(ctx, 'GET', '/api/ops/rules', { token: ops.token });
    assert.equal(after.body.current.version, 'v1.5');
    assert.equal(after.body.history.length, 4);
    // 旧版本仍在，条目未被改写
    assert.equal(ctx.db.prepare("SELECT COUNT(*) AS c FROM rule_versions WHERE version = 'v1.4'").get().c, 1);
  });
});

test('D09-11 异常订单：开始后 24 小时无状态变化进队列，重复扫描不新增', async () => {
  await withServer(async (ctx) => {
    const owner = await loginAs(ctx, 'xiaoman');
    const provider = await loginAs(ctx, 'ayou');
    seedStaff(ctx, 'linke', 'reviewer', '林可');
    const ops = await staffLogin(ctx, 'linke');

    const { id } = await confirmedOrder(ctx, owner.token, provider.token);

    // 未到 24 小时：不进队列
    ctx.clock.ms = Date.parse('2026-12-11T08:00:00+08:00');
    await ctx.app.sweepReport();
    assert.equal(ctx.db.prepare("SELECT COUNT(*) AS c FROM ops_cases WHERE kind = 'abnormal_order'").get().c, 0);

    // 开始后超过 24 小时：进队列并通知双方
    ctx.clock.ms = Date.parse('2026-12-11T12:00:00+08:00');
    const sweep = await ctx.app.sweepReport();
    assert.equal(sweep.abnormalOrders, 1);
    const caseRow = caseOf(ctx, 'abnormal_order', id);
    assert.ok(caseRow);
    assert.equal(caseRow.priority, 'high');

    const ownerNotices = (await notificationsOf(ctx, owner.token)).filter((n) => n.type === 'dispute_recorded');
    const providerNotices = (await notificationsOf(ctx, provider.token)).filter((n) => n.type === 'dispute_recorded');
    assert.equal(ownerNotices.length, 1);
    assert.equal(providerNotices.length, 1);

    const again = await ctx.app.sweepReport();
    assert.equal(again.abnormalOrders, 0);
    assert.equal(ctx.db.prepare("SELECT COUNT(*) AS c FROM ops_cases WHERE kind = 'abnormal_order'").get().c, 1);

    const queue = await api(ctx, 'GET', '/api/ops/queue?kind=abnormal_order', { token: ops.token });
    assert.equal(queue.body.items.length, 1);
    assert.equal(queue.body.items[0].id, caseRow.id);
  });
});

test('D09-12 审计：访问与操作分栏可查，含操作者、结果与理由', async () => {
  await withServer(async (ctx) => {
    const subject = await loginAs(ctx, 'xiaoman');
    const reporter = await loginAs(ctx, 'ayou');
    seedStaff(ctx, 'linke', 'reviewer', '林可');
    const ops = await staffLogin(ctx, 'linke');

    const reportId = await report(ctx, reporter.token, { targetType: 'user', targetId: subject.user.id });
    const caseRow = caseOf(ctx, 'report', reportId);
    await api(ctx, 'POST', `/api/ops/cases/${caseRow.id}/decision`, {
      token: ops.token,
      body: { action: 'warn_author', reason: '首次违规，先警告' }
    });

    const access = await api(ctx, 'GET', '/api/ops/audit?tab=access', { token: ops.token });
    assert.equal(access.status, 200);
    assert.equal(access.body.tab, 'access');

    const actions = await api(ctx, 'GET', '/api/ops/audit?tab=actions&limit=20', { token: ops.token });
    const decision = actions.body.items.find((i) => i.action === 'case_decision');
    assert.ok(decision);
    assert.equal(decision.operator, '林可');
    assert.equal(decision.caseId, caseRow.id);
    assert.match(decision.detail, /warn_author/);

    const login = actions.body.items.find((i) => i.action === 'login');
    assert.ok(login);
    assert.equal(login.result, 'ok');
  });
});

/* ------------------------------ 部署引导 ------------------------------ */

test('D09-13 首次部署引导：仅空库建管理员，重启不覆盖已有账号', async () => {
  const fs = require('node:fs');
  const os = require('node:os');
  const path = require('node:path');
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pp-boot-'));
  try {
    const first = await startServer({ dataDir, opsBootstrapLogin: 'boot', opsBootstrapPassword: OPS_PASSWORD, opsBootstrapName: '引导管理员' });
    try {
      const staff = first.db.prepare('SELECT login, name, role, user_id FROM ops_staff').all();
      assert.equal(staff.length, 1);
      assert.equal(staff[0].login, 'boot');
      assert.equal(staff[0].role, 'admin');
      // 运营身份表必须同步：用户侧判定「谁算运营」依赖它，漏了就等于引导账号不算运营
      const member = first.db.prepare('SELECT role FROM ops_members WHERE user_id = ?').get(staff[0].user_id);
      assert.ok(member, '引导账号应写入 ops_members');
      assert.equal(member.role, 'admin');

      const login = await api(first, 'POST', '/api/ops/sessions', { body: { login: 'boot', password: OPS_PASSWORD } });
      assert.equal(login.status, 200, JSON.stringify(login.body));
      assert.equal(login.body.staff.role, 'admin');
    } finally {
      await first.stop();
    }

    // 重启时给了不同的引导口令：已有账号不被覆盖，原口令仍可用
    const second = await startServer({ dataDir, opsBootstrapLogin: 'boot', opsBootstrapPassword: 'another-pass-9', opsBootstrapName: '引导管理员' });
    try {
      assert.equal(second.db.prepare('SELECT COUNT(*) AS c FROM ops_staff').get().c, 1);
      const oldPass = await api(second, 'POST', '/api/ops/sessions', { body: { login: 'boot', password: OPS_PASSWORD } });
      assert.equal(oldPass.status, 200, '引导只在空库生效，不得重置既有口令');
      const newPass = await api(second, 'POST', '/api/ops/sessions', { body: { login: 'boot', password: 'another-pass-9' } });
      assert.equal(newPass.status, 401);
    } finally {
      await second.stop();
    }
  } finally {
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});

/* ------------------------------ R1：调阅授权与并发处置 ------------------------------ */

test('D09-14 调阅一律先认领：管理员、他人、改派、结案逐项核对', async () => {
  await withServer(async (ctx) => {
    const subject = await loginAs(ctx, 'xiaoman');
    const provider = await loginAs(ctx, 'ayou');
    const order = await confirmedOrder(ctx, subject.token, provider.token);
    const pet = { id: order.petId };
    // 同一主人的另一只宠物：不在本单，用于范围核对
    const otherPet = await newPet(ctx, subject.token, '可乐');
    const saved = await api(ctx, 'PATCH', `/api/pets/${pet.id}/health`, {
      token: subject.token,
      body: { allergyHistory: '鸡肉过敏', nextVaccineAt: '2026-12-20' }
    });
    assert.equal(saved.status, 200, JSON.stringify(saved.body));
    await api(ctx, 'POST', `/api/orders/${order.id}/start`, { token: provider.token, body: {} });

    seedStaff(ctx, 'linke', 'admin', '林可');
    const shen = seedStaff(ctx, 'shenhe', 'reviewer', '沈禾');
    const zhou = seedStaff(ctx, 'zhoumu', 'reviewer', '周牧');
    const admin = await staffLogin(ctx, 'linke');
    const shenSession = await staffLogin(ctx, 'shenhe');
    const zhouSession = await staffLogin(ctx, 'zhoumu');

    const made = await api(ctx, 'POST', '/api/ops/cases', {
      token: admin.token,
      body: { kind: 'dispute', orderId: order.id, note: '双方对遛狗时长与照护细节有分歧' }
    });
    assert.equal(made.status, 201, JSON.stringify(made.body));
    const caseRow = made.body.case;
    const healthUrl = `/api/ops/cases/${caseRow.id}/subject?field=health&petId=${pet.id}&orderId=${order.id}`;

    // 1. 管理员未认领：角色不构成授权
    const asAdmin = await api(ctx, 'GET', healthUrl, { token: admin.token });
    assert.equal(asAdmin.status, 403);
    assert.equal(asAdmin.body.error.code, 'CASE_NOT_ASSIGNED');

    // 2. 审核员未认领
    const asReviewer = await api(ctx, 'GET', healthUrl, { token: shenSession.token });
    assert.equal(asReviewer.status, 403);
    assert.equal(asReviewer.body.error.code, 'CASE_NOT_ASSIGNED');

    // 3. 沈禾认领后本人放行（仅必要字段）
    const claim = await api(ctx, 'POST', `/api/ops/cases/${caseRow.id}/assign`, { token: shenSession.token, body: {} });
    assert.equal(claim.status, 200);
    const own = await api(ctx, 'GET', healthUrl, { token: shenSession.token });
    assert.equal(own.status, 200, JSON.stringify(own.body));
    assert.equal(own.body.value.allergyHistory, '鸡肉过敏');
    assert.equal(own.body.value.nextVaccineAt, undefined);

    // 4. 他人认领：另一位审核员与管理员都不可读，审核员也不能抢
    for (const token of [zhouSession.token, admin.token]) {
      const denied = await api(ctx, 'GET', healthUrl, { token });
      assert.equal(denied.status, 403);
      assert.equal(denied.body.error.code, 'CASE_NOT_ASSIGNED');
    }
    const steal = await api(ctx, 'POST', `/api/ops/cases/${caseRow.id}/assign`, { token: zhouSession.token, body: {} });
    assert.equal(steal.status, 409);
    assert.equal(steal.body.error.code, 'CASE_ASSIGNED');

    // 5. 管理员改派给周牧：原指派者立即失效，新指派者可用
    const reassign = await api(ctx, 'POST', `/api/ops/cases/${caseRow.id}/assign`, {
      token: admin.token,
      body: { staffId: zhou.userId }
    });
    assert.equal(reassign.status, 200, JSON.stringify(reassign.body));
    assert.equal(reassign.body.case.assigneeId, zhou.userId);
    const stale = await api(ctx, 'GET', healthUrl, { token: shenSession.token });
    assert.equal(stale.status, 403);
    assert.equal(stale.body.error.code, 'CASE_NOT_ASSIGNED');
    const handed = await api(ctx, 'GET', healthUrl, { token: zhouSession.token });
    assert.equal(handed.status, 200);

    // 6. 越范围：同主人但不在本单的宠物、与本工单无关的订单地址
    const wrongPet = await api(ctx, 'GET', `/api/ops/cases/${caseRow.id}/subject?field=health&petId=${otherPet.id}&orderId=${order.id}`, { token: zhouSession.token });
    assert.equal(wrongPet.status, 403);
    assert.equal(wrongPet.body.error.code, 'SUBJECT_MISMATCH');
    assert.equal(wrongPet.body.value, undefined, '拒绝时不得返回任何字段值');
    const another = await confirmedOrder(ctx, subject.token, provider.token, { petName: '豆豆' });
    const wrongOrder = await api(ctx, 'GET', `/api/ops/cases/${caseRow.id}/subject?field=address&orderId=${another.id}`, { token: zhouSession.token });
    assert.equal(wrongOrder.status, 403);
    assert.equal(wrongOrder.body.error.code, 'SCOPE_MISMATCH');
    assert.equal(wrongOrder.body.value, undefined, '拒绝时不得返回任何字段值');

    // 7. 结案后授权失效
    const resolved = await api(ctx, 'POST', `/api/ops/cases/${caseRow.id}/decision`, {
      token: zhouSession.token,
      body: { action: 'record_only', reason: '记录双方陈述，建议按原约定完成' }
    });
    assert.equal(resolved.status, 200, JSON.stringify(resolved.body));
    const afterClose = await api(ctx, 'GET', healthUrl, { token: zhouSession.token });
    assert.equal(afterClose.status, 403);
    assert.equal(afterClose.body.error.code, 'CASE_CLOSED');

    // 8. 允许与拒绝成对留痕，且审计不落字段原值
    const access = await api(ctx, 'GET', '/api/ops/audit?tab=access&limit=50', { token: admin.token });
    const codes = access.body.items.map((i) => `${i.result}:${i.reason || 'ok'}`);
    assert.ok(codes.includes('allowed:ok'));
    assert.ok(codes.includes('denied:CASE_NOT_ASSIGNED'));
    assert.ok(codes.includes('denied:SUBJECT_MISMATCH'));
    assert.ok(codes.includes('denied:SCOPE_MISMATCH'));
    assert.ok(codes.includes('denied:CASE_CLOSED'));
    assert.ok(!JSON.stringify(access.body).includes('鸡肉过敏'), '审计响应不得含字段原值');
    const logRows = ctx.db.prepare('SELECT * FROM ops_access_log').all();
    assert.ok(logRows.length >= 8);
    assert.ok(!JSON.stringify(logRows).includes('鸡肉过敏'), '审计表不得逐字保存健康字段');

    // 9. 队列脱敏摘要不要求认领
    const queue = await api(ctx, 'GET', '/api/ops/queue', { token: admin.token });
    assert.equal(queue.status, 200);
    assert.ok(!JSON.stringify(queue.body).includes('鸡肉过敏'));
    assert.ok(!JSON.stringify(queue.body).includes('allergyHistory'));
  });
});

test('D09-15 同一工单并发处置：恰一次成功，结论与回执都不重复', async () => {
  const fs = require('node:fs');
  const os = require('node:os');
  const path = require('node:path');
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pp-race-'));
  const clock = { ms: T0 };
  const first = await startServer({ dataDir, now: () => clock.ms, opsSensitiveAccess: true });
  let second = null;
  try {
    const author = await loginAs(first, 'xiaoman');
    const reporter = await loginAs(first, 'ayou');
    seedStaff(first, 'linke', 'reviewer', '林可');
    seedStaff(first, 'shenhe', 'reviewer', '沈禾');
    const post = await postContent(first, author.token);
    const reportId = await report(first, reporter.token, { targetType: 'post', targetId: post.id, reason: '骚扰' });
    const caseRow = caseOf(first, 'report', reportId);
    const a = await staffLogin(first, 'linke');
    const b = await staffLogin(first, 'shenhe');

    // 两个进程连同一个数据库文件，各发一次处置
    second = await startServer({ dataDir, now: () => clock.ms, opsSensitiveAccess: true });
    const results = await Promise.all([
      api(first, 'POST', `/api/ops/cases/${caseRow.id}/decision`, {
        token: a.token,
        body: { action: 'block_content', reason: '内容含辱骂，按规则屏蔽' }
      }),
      api(second, 'POST', `/api/ops/cases/${caseRow.id}/decision`, {
        token: b.token,
        body: { action: 'keep_content', reason: '通话后确认是正常交流，保留原文' }
      })
    ]);

    const ok = results.filter((r) => r.status === 200);
    const clash = results.filter((r) => r.status === 409);
    assert.equal(ok.length, 1, '只允许一次成功：' + JSON.stringify(results.map((r) => r.status)));
    assert.equal(clash.length, 1, '另一次必须冲突');
    assert.ok(['CASE_CLOSED', 'CASE_DECIDED'].includes(clash[0].body.error.code), JSON.stringify(clash[0].body));

    // 结论只有一条，工单只结案一次
    assert.equal(first.db.prepare('SELECT COUNT(*) AS c FROM ops_decisions WHERE case_id = ?').get(caseRow.id).c, 1);
    assert.equal(first.db.prepare("SELECT COUNT(*) AS c FROM ops_case_events WHERE case_id = ? AND type = 'decision'").get(caseRow.id).c, 1);
    assert.equal(first.db.prepare('SELECT status FROM ops_cases WHERE id = ?').get(caseRow.id).status, 'resolved');

    // 业务变更只发生一次：内容要么被屏蔽要么保持已发布，不会两边都算
    const stored = first.db.prepare('SELECT status FROM content_items WHERE id = ?').get(post.id).status;
    const winner = ok[0].body.case.decision.action;
    assert.equal(stored, winner === 'block_content' ? 'blocked' : 'published');
    assert.equal(ok[0].body.effects.contentChanged > 0, winner === 'block_content');

    // 每位当事人最多一条回执：举报人必有，被举报人只在内容被处置时收到
    const reporterNotices = (await notificationsOf(first, reporter.token)).filter((n) => n.type === 'report_resolved');
    const authorNotices = (await notificationsOf(first, author.token)).filter((n) => n.type === 'report_resolved');
    assert.equal(reporterNotices.length, 1);
    assert.equal(authorNotices.length, winner === 'block_content' ? 1 : 0);

    // 队列里只出现一次结案
    const queue = await api(first, 'GET', '/api/ops/queue?status=done', { token: a.token });
    assert.equal(queue.body.items.filter((i) => i.id === caseRow.id).length, 1);

    // 第二例：同一人双击提交（同一进程、同一会话），同样只允许一次成功
    const post2 = await postContent(first, author.token);
    const report2 = await report(first, reporter.token, { targetType: 'post', targetId: post2.id, reason: '站外引流' });
    const case2 = caseOf(first, 'report', report2);
    const twice = await Promise.all([
      api(first, 'POST', `/api/ops/cases/${case2.id}/decision`, {
        token: a.token,
        body: { action: 'keep_content', reason: '核对后确认只是普通闲聊，不处置' }
      }),
      api(first, 'POST', `/api/ops/cases/${case2.id}/decision`, {
        token: a.token,
        body: { action: 'keep_content', reason: '核对后确认只是普通闲聊，不处置' }
      })
    ]);
    assert.equal(twice.filter((r) => r.status === 200).length, 1, JSON.stringify(twice.map((r) => r.status)));
    assert.equal(twice.filter((r) => r.status === 409).length, 1);
    assert.equal(first.db.prepare('SELECT COUNT(*) AS c FROM ops_decisions WHERE case_id = ?').get(case2.id).c, 1);
    const keepNotices = (await notificationsOf(first, reporter.token)).filter((n) => n.type === 'report_resolved');
    assert.equal(keepNotices.length, 2, '两例各一条回执，不因双击重复');
  } finally {
    if (second) await second.stop();
    await first.stop();
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});

/* ------------------------------ R2：健康资料调阅范围 ------------------------------ */

test('D09-16 健康资料只按本单照护需要放行：举报/申诉/未开始/非涉单宠物逐项拒绝', async () => {
  await withServer(async (ctx) => {
    const owner = await loginAs(ctx, 'xiaoman');
    const provider = await loginAs(ctx, 'ayou');
    seedStaff(ctx, 'linke', 'reviewer', '林可');
    const ops = await staffLogin(ctx, 'linke');

    const order = await confirmedOrder(ctx, owner.token, provider.token);
    const started = await api(ctx, 'POST', `/api/orders/${order.id}/start`, { token: provider.token, body: {} });
    assert.equal(started.status, 200, JSON.stringify(started.body));
    const careHealth = await api(ctx, 'PATCH', `/api/pets/${order.petId}/health`, {
      token: owner.token,
      body: { allergyHistory: '鸡肉过敏', nextVaccineAt: '2026-12-20', nextDewormAt: '2026-12-15' }
    });
    assert.equal(careHealth.status, 200, JSON.stringify(careHealth.body));
    // 同一主人的另一只宠物（不在本单），健康内容不同，用于确认不串字段
    const otherPet = await newPet(ctx, owner.token, '可乐');
    await api(ctx, 'PATCH', `/api/pets/${otherPet.id}/health`, {
      token: owner.token,
      body: { allergyHistory: '牛肉过敏', nextVaccineAt: '2026-12-25' }
    });
    // 第二单：已确认但尚未进入履约
    const notStarted = await confirmedOrder(ctx, owner.token, provider.token, {
      petName: '豆豆',
      serviceDate: '2026-12-12'
    });

    const claimOf = async (caseId) => {
      const res = await api(ctx, 'POST', `/api/ops/cases/${caseId}/assign`, { token: ops.token, body: {} });
      assert.equal(res.status, 200, JSON.stringify(res.body));
    };
    const healthOf = (caseId, petId, orderId) =>
      api(ctx, 'GET', `/api/ops/cases/${caseId}/subject?field=health&petId=${petId}${orderId ? `&orderId=${orderId}` : ''}`, { token: ops.token });

    // 1. 普通举报：宠物属于被举报人、经办人已认领，都不构成授权
    const reportId = await report(ctx, provider.token, { targetType: 'user', targetId: owner.user.id });
    const reportCase = caseOf(ctx, 'report', reportId);
    await claimOf(reportCase.id);
    const asReport = await healthOf(reportCase.id, order.petId, order.id);
    assert.equal(asReport.status, 403);
    assert.equal(asReport.body.error.code, 'NO_CARE_LINK');
    assert.equal(asReport.body.value, undefined, '拒绝时不得返回任何字段值');

    // 2. 评价申诉：同样不可查健康
    await api(ctx, 'POST', `/api/orders/${order.id}/complete`, { token: provider.token, body: {} });
    await api(ctx, 'POST', `/api/orders/${order.id}/complete/confirm`, { token: owner.token, body: {} });
    const review = await api(ctx, 'POST', `/api/orders/${order.id}/reviews`, {
      token: owner.token,
      body: { scores: { punctuality: 1, communication: 1, execution: 1 }, text: '迟到很久，联系不上' }
    });
    assert.equal(review.status, 201, JSON.stringify(review.body));
    const appeal = await api(ctx, 'POST', `/api/reviews/${review.body.review.id}/appeal`, {
      token: provider.token,
      body: { reason: '当天暴雨，已提前说明并补做' }
    });
    assert.equal(appeal.status, 201, JSON.stringify(appeal.body));
    const appealCase = ctx.db.prepare("SELECT * FROM ops_cases WHERE kind = 'appeal'").get();
    await claimOf(appealCase.id);
    const asAppeal = await healthOf(appealCase.id, order.petId, order.id);
    assert.equal(asAppeal.status, 403);
    assert.equal(asAppeal.body.error.code, 'NO_CARE_LINK');

    // 3. 履约争议但订单还未开始：无法判定照护核实需要
    const pending = await api(ctx, 'POST', '/api/ops/cases', {
      token: ops.token,
      body: { kind: 'dispute', orderId: notStarted.id, note: '服务方临时要求改期' }
    });
    assert.equal(pending.status, 201, JSON.stringify(pending.body));
    await claimOf(pending.body.case.id);
    const beforeStart = await healthOf(pending.body.case.id, notStarted.petId, notStarted.id);
    assert.equal(beforeStart.status, 403);
    assert.equal(beforeStart.body.error.code, 'CARE_NOT_STARTED');

    // 4. 争议已进入履约：只有本单宠物可读，且只给必要字段
    const made = await api(ctx, 'POST', '/api/ops/cases', {
      token: ops.token,
      body: { kind: 'dispute', orderId: order.id, note: '服务方称狗有护食行为' }
    });
    assert.equal(made.status, 201, JSON.stringify(made.body));
    const careCase = made.body.case;
    await claimOf(careCase.id);

    const sameOwnerOtherPet = await healthOf(careCase.id, otherPet.id, order.id);
    assert.equal(sameOwnerOtherPet.status, 403);
    assert.equal(sameOwnerOtherPet.body.error.code, 'SUBJECT_MISMATCH');

    const noOrder = await healthOf(careCase.id, order.petId, '');
    assert.equal(noOrder.status, 403);
    assert.equal(noOrder.body.error.code, 'SCOPE_MISMATCH');

    const wrongOrder = await healthOf(careCase.id, order.petId, notStarted.id);
    assert.equal(wrongOrder.status, 403);
    assert.equal(wrongOrder.body.error.code, 'SCOPE_MISMATCH');

    const allowed = await healthOf(careCase.id, order.petId, order.id);
    assert.equal(allowed.status, 200, JSON.stringify(allowed.body));
    assert.deepEqual(Object.keys(allowed.body.value), ['allergyHistory'], '只下发必要字段');
    assert.equal(allowed.body.value.allergyHistory, '鸡肉过敏');
    assert.deepEqual(allowed.body.fields, ['allergyHistory']);
    assert.ok(allowed.body.necessity, '应说明必要性范围');
    assert.ok(!JSON.stringify(allowed.body).includes('2026-12-20'), '疫苗日期不得下发');
    assert.ok(!JSON.stringify(allowed.body).includes('2026-12-15'), '驱虫日期不得下发');

    // 5. 允许与各类拒绝都留痕，且审计不落字段原值、不落非本单宠物的健康内容
    const access = await api(ctx, 'GET', '/api/ops/audit?tab=access&limit=50', { token: ops.token });
    const codes = access.body.items.map((i) => `${i.result}:${i.reason || 'ok'}`);
    for (const code of ['allowed:ok', 'denied:NO_CARE_LINK', 'denied:CARE_NOT_STARTED', 'denied:SUBJECT_MISMATCH', 'denied:SCOPE_MISMATCH']) {
      assert.ok(codes.includes(code), `审计应含 ${code}，实得 ${codes.join(',')}`);
    }
    const auditText = JSON.stringify(access.body);
    assert.ok(!auditText.includes('鸡肉过敏'));
    assert.ok(!auditText.includes('牛肉过敏'));
    const logText = JSON.stringify(ctx.db.prepare('SELECT * FROM ops_access_log').all());
    assert.ok(!logText.includes('鸡肉过敏'), '审计表不得逐字保存健康字段');
    assert.ok(!logText.includes('牛肉过敏'));

    // 6. 队列与详情摘要仍不含健康字段
    const queue = await api(ctx, 'GET', '/api/ops/queue?limit=50', { token: ops.token });
    assert.ok(!JSON.stringify(queue.body).includes('allergyHistory'));
    const detail = await api(ctx, 'GET', `/api/ops/cases/${careCase.id}`, { token: ops.token });
    assert.ok(!JSON.stringify(detail.body).includes('allergyHistory'));
  });
});
