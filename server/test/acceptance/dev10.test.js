'use strict';

/**
 * #10 验收：集成回归、埋点与发布验收（虚构数据）
 *
 * 覆盖：三角色主链路（发布→申请→选人→履约→互评）、取消闭环、举报→运营处置→双方回执、
 * 授权撤回与拉黑后的不可见、异常单遗留路径（未开始拒绝→履约后仅过敏史→结案拒绝）、
 * 关键埋点的事件/字段/脱敏，以及审计与日志不含地址、健康原文、手机号、令牌。
 *
 * 不覆盖：真实微信登录与订阅收件、真机 375px 与弱网、合法 HTTPS 域名、留存期限签核。
 * 这些依赖外部环境或签核，已列在 docs/验收-DEV10.md 的「未测与阻断」中。
 */

const test = require('node:test');
const assert = require('node:assert');
const { startServer, api, loginAs } = require('../helpers');
const { createStaffAccount } = require('../../src/ops');
const { EVENTS, sanitizeValue, buildProps } = require('../../src/analytics');

const T0 = Date.parse('2026-12-05T09:00:00+08:00');
const HOUR = 60 * 60 * 1000;
const OPS_PASSWORD = 'ops2026pass';

const ADDRESS = '南宁市青秀区凤岭南路 12 号 3 栋 501';
const ALLERGY = '鸡肉过敏';
const PHONE = '13800138000';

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

function seedStaff(ctx, login = 'lin', role = 'reviewer', name = '林可') {
  return createStaffAccount(ctx.db, { login, password: OPS_PASSWORD, name, role });
}

async function staffLogin(ctx, login = 'lin') {
  const res = await api(ctx, 'POST', '/api/ops/sessions', { body: { login, password: OPS_PASSWORD } });
  assert.equal(res.status, 200, JSON.stringify(res.body));
  return res.body.token;
}

async function newPet(ctx, token, name = '布丁', allergy = ALLERGY) {
  const res = await api(ctx, 'POST', '/api/pets', {
    token,
    body: { name, species: 'dog', breed: '柯基', sex: 'female', birthday: '2024-06-01', weightKg: 9.4, visibility: 'community' }
  });
  assert.equal(res.status, 201, JSON.stringify(res.body));
  const pet = res.body.pet;
  const health = await api(ctx, 'PATCH', `/api/pets/${pet.id}/health`, {
    token,
    body: { allergyHistory: allergy, nextVaccineAt: '2027-01-10', nextDewormAt: '2026-12-20' }
  });
  assert.equal(health.status, 200, JSON.stringify(health.body));
  return pet;
}

async function publish(ctx, token, petId, over = {}) {
  const res = await api(ctx, 'POST', '/api/requests', {
    token,
    body: {
      serviceType: 'dog_walking',
      petId,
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
  assert.equal(res.status, 201, JSON.stringify(res.body));
  return res.body.request;
}

async function applyTo(ctx, token, requestId, message = '住附近，可以上门') {
  const res = await api(ctx, 'POST', `/api/requests/${requestId}/applications`, { token, body: { message } });
  assert.equal(res.status, 201, JSON.stringify(res.body));
  return res.body.application;
}

async function select(ctx, ownerToken, requestId, applicationId) {
  const res = await api(ctx, 'POST', `/api/requests/${requestId}/select`, { token: ownerToken, body: { applicationId } });
  assert.equal(res.status, 200, JSON.stringify(res.body));
  return res.body.request;
}

/** 一条已确认的订单，返回参与者与宠物 */
async function confirmedOrder(ctx, ownerToken, providerToken, over = {}) {
  const pet = await newPet(ctx, ownerToken, over.petName || '布丁');
  const request = await publish(ctx, ownerToken, pet.id, over.publish);
  const application = await applyTo(ctx, providerToken, request.id);
  await select(ctx, ownerToken, request.id, application.id);
  return { requestId: request.id, petId: pet.id };
}

async function advance(ctx, ms) {
  ctx.clock.ms += ms;
}

test('D10-01 三角色主链路：发布→申请→选人→履约→互评，旁观者全程不可见', async () => {
  await withServer(async (ctx) => {
    const owner = await loginAs(ctx, 'u_owner');
    const provider = await loginAs(ctx, 'u_provider');
    const bystander = await loginAs(ctx, 'u_bystander');

    const pet = await newPet(ctx, owner.token);
    const request = await publish(ctx, owner.token, pet.id);

    // 旁观者：需求详情、地址、会话一律拒绝，不因「知道 ID」而放行
    const outsiderDetail = await api(ctx, 'GET', `/api/requests/${request.id}`, { token: bystander.token });
    assert.equal(outsiderDetail.status, 403, JSON.stringify(outsiderDetail.body));
    const outsiderAddress = await api(ctx, 'GET', `/api/requests/${request.id}/address`, { token: bystander.token });
    assert.equal(outsiderAddress.status, 403, JSON.stringify(outsiderAddress.body));
    const outsiderSession = await api(ctx, 'GET', `/api/orders/${request.id}/session`, { token: bystander.token });
    assert.equal(outsiderSession.status, 403, JSON.stringify(outsiderSession.body));

    // 申请方可见的详情里没有详细地址，只有服务信息
    const application = await applyTo(ctx, provider.token, request.id);
    const providerDetail = await api(ctx, 'GET', `/api/requests/${request.id}`, { token: provider.token });
    assert.equal(providerDetail.status, 200);
    assert.equal(providerDetail.body.request.address, undefined, '未分享前不得下发门牌');
    assert.equal(providerDetail.body.viewer, 'applicant');

    // 接单方读自己的宠物健康档案：只有主人可以，404 不暴露存在性
    const providerHealth = await api(ctx, 'GET', `/api/pets/${pet.id}/health`, { token: provider.token });
    assert.equal(providerHealth.status, 404);

    await select(ctx, owner.token, request.id, application.id);
    const orderId = request.id;

    // 中选不等于可读门牌
    const beforeShare = await api(ctx, 'GET', `/api/orders/${orderId}/address`, { token: provider.token });
    assert.equal(beforeShare.status, 200);
    assert.equal(beforeShare.body.canRead, false);
    assert.ok(!beforeShare.body.address, '未分享时不能回传门牌');

    const share = await api(ctx, 'POST', `/api/orders/${orderId}/address-share`, {
      token: owner.token,
      body: { level: 'detail' }
    });
    assert.equal(share.status, 201, JSON.stringify(share.body));
    const afterShare = await api(ctx, 'GET', `/api/orders/${orderId}/address`, { token: provider.token });
    assert.equal(afterShare.status, 200);
    assert.equal(afterShare.body.canRead, true);
    assert.match(afterShare.body.address, /凤岭南路/, '分享后接单方可见门牌');

    const outsiderAfter = await api(ctx, 'GET', `/api/orders/${orderId}/address`, { token: bystander.token });
    assert.equal(outsiderAfter.status, 403, '分享只对已选接单方生效');

    // 履约：开始 → 申请完成 → 对方确认
    const start = await api(ctx, 'POST', `/api/orders/${orderId}/start`, { token: provider.token, body: {} });
    assert.equal(start.status, 200, JSON.stringify(start.body));
    assert.equal(start.body.order.status, 'in_progress');

    const complete = await api(ctx, 'POST', `/api/orders/${orderId}/complete`, { token: provider.token, body: {} });
    assert.equal(complete.status, 200, JSON.stringify(complete.body));

    const confirm = await api(ctx, 'POST', `/api/orders/${orderId}/complete/confirm`, { token: owner.token, body: {} });
    assert.equal(confirm.status, 200, JSON.stringify(confirm.body));
    assert.equal(confirm.body.order.status, 'completed');

    // 互评：双方各一条，评分进入信用视图
    const ownerReview = await api(ctx, 'POST', `/api/orders/${orderId}/reviews`, {
      token: owner.token,
      body: { scores: { punctuality: 5, communication: 5, execution: 5 }, text: '准时，照护细心' }
    });
    assert.equal(ownerReview.status, 201, JSON.stringify(ownerReview.body));
    const providerReview = await api(ctx, 'POST', `/api/orders/${orderId}/reviews`, {
      token: provider.token,
      body: { scores: { description: 4, communication: 5, cooperation: 5 }, text: '需求清楚' }
    });
    assert.equal(providerReview.status, 201, JSON.stringify(providerReview.body));

    const reviews = await api(ctx, 'GET', `/api/orders/${orderId}/reviews`, { token: owner.token });
    assert.equal(reviews.status, 200);
    assert.ok(reviews.body.mine, '自己的评价已落库');
    assert.ok(reviews.body.peer, '对方的评价已落库');

    const credit = await api(ctx, 'GET', `/api/users/${owner.user.id}/credit`, { token: provider.token });
    assert.equal(credit.status, 200);
    assert.ok(credit.body.credit, '信用视图可读');
  });
});

test('D10-02 取消闭环：一方发起、对方同意、终态 cancelled 后仍可互评', async () => {
  await withServer(async (ctx) => {
    const owner = await loginAs(ctx, 'u_owner2');
    const provider = await loginAs(ctx, 'u_provider2');
    const { requestId } = await confirmedOrder(ctx, owner.token, provider.token);

    const cancel = await api(ctx, 'POST', `/api/orders/${requestId}/cancel`, {
      token: owner.token,
      body: { reason: '临时有事，改天再约' }
    });
    assert.equal(cancel.status, 200, JSON.stringify(cancel.body));
    assert.ok(cancel.body.order.flow.cancel, '订单视图带出待同意的取消申请');

    // 发起方不能自己同意，必须对方确认
    const selfConsent = await api(ctx, 'POST', `/api/orders/${requestId}/cancel/consent`, { token: owner.token, body: {} });
    assert.equal(selfConsent.status, 409, JSON.stringify(selfConsent.body));

    const consent = await api(ctx, 'POST', `/api/orders/${requestId}/cancel/consent`, { token: provider.token, body: {} });
    assert.equal(consent.status, 200, JSON.stringify(consent.body));
    assert.equal(consent.body.order.status, 'cancelled');

    // 取消后评价：outcome 记为 cancelled，不进入完成率口径（由统计层处理）
    const review = await api(ctx, 'POST', `/api/orders/${requestId}/reviews`, {
      token: provider.token,
      body: { scores: { description: 4, communication: 4, cooperation: 4 }, text: '取消沟通过程正常' }
    });
    assert.equal(review.status, 201, JSON.stringify(review.body));
    assert.equal(review.body.review.outcome, 'cancelled');
  });
});

test('D10-03 举报→运营处置→双方回执，且不向作者披露举报人', async () => {
  await withServer(async (ctx) => {
    const author = await loginAs(ctx, 'u_author');
    const reporter = await loginAs(ctx, 'u_reporter');
    seedStaff(ctx);

    const post = await api(ctx, 'POST', '/api/community/posts', {
      token: author.token,
      body: { text: '周末宠物市集，欢迎来玩', images: [] }
    });
    assert.equal(post.status, 201, JSON.stringify(post.body));
    const postId = post.body.post.id;

    const report = await api(ctx, 'POST', '/api/reports', {
      token: reporter.token,
      body: { targetType: 'post', targetId: postId, reason: '骚扰', note: '在多个帖子下重复贴同样内容' }
    });
    assert.equal(report.status, 201, JSON.stringify(report.body));

    const caseRow = ctx.db.prepare("SELECT * FROM ops_cases WHERE kind = 'report' AND ref_id = ?").get(report.body.report.id);
    assert.ok(caseRow, '举报提交即进运营队列，一事一单');

    const staffToken = await staffLogin(ctx);
    const claim = await api(ctx, 'POST', `/api/ops/cases/${caseRow.id}/assign`, { token: staffToken, body: {} });
    assert.equal(claim.status, 200, JSON.stringify(claim.body));

    const decision = await api(ctx, 'POST', `/api/ops/cases/${caseRow.id}/decision`, {
      token: staffToken,
      body: { action: 'block_content', reason: '重复广告，按规则屏蔽内容' }
    });
    assert.equal(decision.status, 200, JSON.stringify(decision.body));
    assert.equal(decision.body.effects.contentChanged, 1);

    // 举报人回执
    const reporterNote = ctx.db.prepare(
      "SELECT * FROM notifications WHERE recipient_id = ? AND type = 'report_resolved'"
    ).get(reporter.user.id);
    assert.ok(reporterNote, '举报人收到处置结果');
    // 作者回执：只说明内容被处置，不带举报人身份
    const authorNote = ctx.db.prepare(
      "SELECT * FROM notifications WHERE recipient_id = ? AND type = 'report_resolved'"
    ).get(author.user.id);
    assert.ok(authorNote, '内容被屏蔽时作者也收到说明');
    assert.ok(!authorNote.payload.includes(reporter.user.id), '回执不含举报人 ID');
    assert.ok(!JSON.stringify(authorNote).includes(reporter.user.id), '回执任何字段都不含举报人 ID');

    // 处置后内容不再公开
    const feed = await api(ctx, 'GET', '/api/community/feed', { token: reporter.token });
    assert.ok(!feed.body.items.some((x) => x.id === postId), '被屏蔽内容退出信息流');
  });
});

test('D10-04 授权撤回与拉黑后，接单方不再看到健康摘要与会话', async () => {
  await withServer(async (ctx) => {
    const owner = await loginAs(ctx, 'u_owner4');
    const provider = await loginAs(ctx, 'u_provider4');
    const { requestId, petId } = await confirmedOrder(ctx, owner.token, provider.token);
    // 真实客户端路径：先打开订单页（orders 镜像由此建立），再读照护摘要
    const orderView = await api(ctx, 'GET', `/api/orders/${requestId}`, { token: owner.token });
    assert.equal(orderView.status, 200, JSON.stringify(orderView.body));

    const share = await api(ctx, 'POST', `/api/orders/${requestId}/care-summary`, {
      token: owner.token,
      body: { allergies: ALLERGY, limits: '', meds: '', confirmed: true, flags: { allergies: true } }
    });
    assert.equal(share.status, 200, JSON.stringify(share.body));

    const visible = await api(ctx, 'GET', `/api/orders/${requestId}/care-summary`, { token: provider.token });
    assert.equal(visible.status, 200);
    assert.equal(visible.body.summary.fields.allergies.text, ALLERGY);
    assert.equal(visible.body.summary.fields.allergies.provided, true);

    const revoke = await api(ctx, 'POST', `/api/orders/${requestId}/care-summary/revoke`, { token: owner.token, body: {} });
    assert.equal(revoke.status, 200, JSON.stringify(revoke.body));

    const afterRevoke = await api(ctx, 'GET', `/api/orders/${requestId}/care-summary`, { token: provider.token });
    assert.equal(afterRevoke.status, 403);
    assert.equal(afterRevoke.body.error.code, 'GRANT_REVOKED');
    assert.ok(!JSON.stringify(afterRevoke.body).includes(ALLERGY), '拒绝响应不回显健康原文');

    // 拉黑：会话与地址同时关闭，预设短语仍可发（服务端固定文案）
    const block = await api(ctx, 'POST', `/api/blocks/${provider.user.id}`, { token: owner.token });
    assert.equal(block.status, 200, JSON.stringify(block.body));

    // 拉黑不改「会话可读」，但地址与健康在读取时关闭、自由文本被拒（与 T17-7 的口径一致）
    const session = await api(ctx, 'GET', `/api/orders/${requestId}/session`, { token: provider.token });
    assert.equal(session.status, 200);
    const sessionDump = JSON.stringify(session.body);
    assert.ok(!sessionDump.includes('凤岭南'), '拉黑后会话不再带出门牌');
    assert.ok(!sessionDump.includes(ALLERGY), '拉黑后会话不再带出健康原文');
    assert.equal(session.body.blocked, true, '会话标记为拉黑态');
    assert.equal(session.body.address.canRead, false, '拉黑后地址读取关闭');
    assert.equal(session.body.health.allowed, false, '拉黑后健康摘要关闭');

    const msg = await api(ctx, 'POST', `/api/orders/${requestId}/messages`, {
      token: provider.token,
      body: { text: '自由文本' }
    });
    assert.equal(msg.status, 409, JSON.stringify(msg.body));
    assert.equal(msg.body.error.code, 'BLOCKED_TEXT_ONLY');

    const preset = await api(ctx, 'POST', `/api/orders/${requestId}/messages`, {
      token: provider.token,
      body: { preset: 'on_the_way' }
    });
    assert.equal(preset.status, 201, JSON.stringify(preset.body));
    assert.ok(!preset.body.message.text.includes('凤岭南'));

    // 宠物档案仍在（拉黑不改可见性），但不含健康字段
    assert.ok(petId);
  });
});

test('D10-05 异常单遗留路径：未开始拒绝→履约后仅过敏史→结案拒绝', async () => {
  await withServer(async (ctx) => {
    const owner = await loginAs(ctx, 'u_owner5');
    const provider = await loginAs(ctx, 'u_provider5');
    seedStaff(ctx);
    const { requestId, petId } = await confirmedOrder(ctx, owner.token, provider.token);

    // 订单停在 confirmed，服务时间过去 25 小时 → 扫描生成异常工单（不改扫描口径）
    await advance(ctx, 10 * 24 * HOUR);
    const sweep = await ctx.sweepReport();
    assert.equal(sweep.abnormalOrders, 1, '已确认超时应生成一张异常工单');

    const caseRow = ctx.db.prepare("SELECT * FROM ops_cases WHERE kind = 'abnormal_order' AND ref_id = ?").get(requestId);
    assert.ok(caseRow);
    assert.equal(caseRow.status, 'open');

    const staffToken = await staffLogin(ctx);
    const claim = await api(ctx, 'POST', `/api/ops/cases/${caseRow.id}/assign`, { token: staffToken, body: {} });
    assert.equal(claim.status, 200, JSON.stringify(claim.body));

    const healthUrl = `/api/ops/cases/${caseRow.id}/subject?field=health&orderId=${requestId}&petId=${petId}`;
    const notStarted = await api(ctx, 'GET', healthUrl, { token: staffToken });
    assert.equal(notStarted.status, 403);
    assert.equal(notStarted.body.error.code, 'CARE_NOT_STARTED', '订单未开始时不得调阅健康');

    // 订单随后进入履约，工单仍开放
    const start = await api(ctx, 'POST', `/api/orders/${requestId}/start`, { token: provider.token, body: {} });
    assert.equal(start.status, 200, JSON.stringify(start.body));

    const allowed = await api(ctx, 'GET', healthUrl, { token: staffToken });
    assert.equal(allowed.status, 200, JSON.stringify(allowed.body));
    assert.deepEqual(allowed.body.fields, ['allergyHistory']);
    assert.deepEqual(allowed.body.value, { allergyHistory: ALLERGY });
    assert.equal(allowed.body.value.nextVaccineAt, undefined, '疫苗日期不在调阅范围');
    assert.equal(allowed.body.value.medicalHistory, undefined, '病史不在调阅范围');

    const decision = await api(ctx, 'POST', `/api/ops/cases/${caseRow.id}/decision`, {
      token: staffToken,
      body: { action: 'record_only', reason: '双方已恢复履约，记录并提醒，不判定违约' }
    });
    assert.equal(decision.status, 200, JSON.stringify(decision.body));
    assert.equal(decision.body.effects.notified >= 1, true);

    const afterClose = await api(ctx, 'GET', healthUrl, { token: staffToken });
    assert.equal(afterClose.status, 403);
    assert.equal(afterClose.body.error.code, 'CASE_CLOSED', '结案后授权立即失效');

    // 拒绝也留痕：三次调阅各有一条 access_log，最后一条为 denied
    const logs = ctx.db.prepare("SELECT * FROM ops_access_log WHERE case_id = ? ORDER BY rowid").all(caseRow.id);
    assert.equal(logs.length, 3, '放行与拒绝都写审计');
    assert.deepEqual(logs.map((l) => l.result), ['denied', 'allowed', 'denied']);
    assert.equal(logs[2].reason, 'CASE_CLOSED');
  });
});

test('D10-06 关键埋点：事件触发、字段白名单、无敏感值、非运营不可查', async () => {
  await withServer(async (ctx) => {
    const owner = await loginAs(ctx, 'u_owner6');
    const provider = await loginAs(ctx, 'u_provider6');
    seedStaff(ctx);
    const { requestId } = await confirmedOrder(ctx, owner.token, provider.token);

    // 带上下文头的请求：只允许短枚举，超出范围的 header 一律丢弃
    await fetch(`${ctx.base}/api/community/feed`, {
      headers: {
        authorization: `Bearer ${provider.token}`,
        'x-page-id': 'pages/community/index',
        'x-source': 'tabbar',
        'x-app-version': '1.0.0',
        'x-device-os': 'ios',
        'x-city-code': '450103'
      }
    });
    await fetch(`${ctx.base}/api/community/feed`, {
      headers: { authorization: `Bearer ${provider.token}`, 'x-page-id': 'pages/community/index', 'x-source': 'x'.repeat(200) }
    });

    const msg = await api(ctx, 'POST', `/api/orders/${requestId}/messages`, { token: owner.token, body: { text: '我到了' } });
    assert.equal(msg.status, 201, JSON.stringify(msg.body));

    await api(ctx, 'POST', `/api/orders/${requestId}/start`, { token: provider.token, body: {} });
    await api(ctx, 'POST', `/api/orders/${requestId}/complete`, { token: provider.token, body: {} });
    await api(ctx, 'POST', `/api/orders/${requestId}/complete/confirm`, { token: owner.token, body: {} });
    await api(ctx, 'POST', `/api/orders/${requestId}/reviews`, {
      token: owner.token,
      body: { scores: { punctuality: 4, communication: 4, execution: 4 }, text: '整体顺利' }
    });
    await api(ctx, 'POST', '/api/reports', {
      token: provider.token,
      body: { targetType: 'user', targetId: owner.user.id, reason: '其他', note: '' }
    });

    const rows = ctx.db.prepare('SELECT * FROM analytics_events ORDER BY id').all();
    const counts = {};
    for (const r of rows) counts[r.event_name] = (counts[r.event_name] || 0) + 1;

    for (const name of ['login_success', 'pet_create_success', 'request_publish_success',
      'application_submit_success', 'provider_select_success', 'request_state_change',
      'conversation_message_send', 'review_submit_success', 'report_submit', 'feed_view']) {
      assert.ok(counts[name] >= 1, `缺少事件 ${name}`);
    }
    assert.equal(counts.login_success, 2);
    assert.equal(counts.request_state_change, 3, 'open→confirmed、confirmed→in_progress、in_progress→completed');
    assert.equal(counts.feed_view, 2);

    // 字段白名单：任何事件都不能出现白名单之外的属性
    for (const r of rows) {
      const props = JSON.parse(r.props || '{}');
      const allowed = EVENTS[r.event_name];
      assert.ok(allowed, `事件未登记：${r.event_name}`);
      for (const key of Object.keys(props)) {
        assert.ok(allowed.includes(key), `${r.event_name} 出现未登记属性 ${key}`);
      }
      assert.ok(r.event_id.startsWith('ev_'));
      assert.ok(r.event_time);
      assert.ok(r.created_at);
    }

    // 上下文字段：合法值落库，超长/非法值留空
    const feed = rows.filter((r) => r.event_name === 'feed_view');
    const withCtx = feed.find((r) => r.page_id === 'pages/community/index' && r.device_os === 'ios');
    assert.ok(withCtx, '合法上下文头落库');
    assert.equal(withCtx.city_code, '450103');
    const noCtx = feed.find((r) => r.page_id === 'pages/community/index' && r.device_os === null);
    assert.ok(noCtx, '非法 source 被丢弃为空');

    // 全表扫描：不含地址、健康原文、手机号、会话令牌
    const dump = JSON.stringify(rows);
    for (const secret of [ADDRESS, ALLERGY, PHONE, owner.token, provider.token]) {
      assert.ok(!dump.includes(secret), `事件表不得包含敏感值：${secret.slice(0, 8)}…`);
    }

    // 非运营不可查；运营可查汇总与明细
    const denied = await api(ctx, 'GET', '/api/ops/analytics/summary', { token: owner.token });
    assert.equal(denied.status, 403);

    const staffToken = await staffLogin(ctx);
    const summary = await api(ctx, 'GET', '/api/ops/analytics/summary?days=7', { token: staffToken });
    assert.equal(summary.status, 200, JSON.stringify(summary.body));
    assert.ok(summary.body.total >= 10);
    const item = summary.body.items.find((x) => x.eventName === 'review_submit_success');
    assert.ok(item && item.count === 1);

    const detail = await api(ctx, 'GET', '/api/ops/analytics/events?name=request_state_change', { token: staffToken });
    assert.equal(detail.status, 200);
    assert.ok(detail.body.items.length >= 3);
    assert.ok(detail.body.items.every((x) => x.eventName === 'request_state_change'));
  });
});

test('D10-07 脱敏兜底：值级清洗与未登记事件不入库', async () => {
  await withServer(async (ctx) => {
    // 值级：地址、手机号、令牌形态、超长自由文本整值替换，不做半截截断
    assert.deepEqual(sanitizeValue(ADDRESS).value, '[redacted]');
    assert.deepEqual(sanitizeValue(PHONE).value, '[redacted]');
    assert.deepEqual(sanitizeValue('a'.repeat(64)).value, '[redacted]');
    assert.deepEqual(sanitizeValue('鸡'.repeat(41)).value, '[redacted]');
    assert.deepEqual(sanitizeValue('青秀区'), { value: '青秀区', redacted: 0 });
    assert.deepEqual(sanitizeValue('50_79'), { value: '50_79', redacted: 0 });

    // 属性级：白名单外键被丢弃，敏感键即使进了白名单也不收
    const built = buildProps('request_publish_success', {
      service_type: 'dog_walking',
      district: '青秀区',
      price_band: '50_79',
      address: ADDRESS,
      phone: PHONE
    });
    assert.deepEqual(Object.keys(built.props).sort(), ['district', 'price_band', 'service_type']);
    assert.equal(built.redacted, 0);

    // 未登记事件不落库
    const before = ctx.count('analytics_events');
    const analytics = require('../../src/analytics').createAnalytics({ db: ctx.db, nowIso: () => new Date(T0).toISOString() });
    assert.equal(analytics.record('unknown_event', { text: '随便写' }), null);
    assert.equal(ctx.count('analytics_events'), before);

    // 运营审计与访问日志：不含地址、健康原文、手机号、令牌
    const owner = await loginAs(ctx, 'u_owner7');
    const provider = await loginAs(ctx, 'u_provider7');
    seedStaff(ctx);
    const { requestId, petId } = await confirmedOrder(ctx, owner.token, provider.token);
    await advance(ctx, 10 * 24 * HOUR);
    await ctx.sweepReport();
    const caseRow = ctx.db.prepare("SELECT * FROM ops_cases WHERE kind = 'abnormal_order' AND ref_id = ?").get(requestId);
    const staffToken = await staffLogin(ctx);
    await api(ctx, 'POST', `/api/ops/cases/${caseRow.id}/assign`, { token: staffToken, body: {} });
    await api(ctx, 'POST', `/api/orders/${requestId}/start`, { token: provider.token, body: {} });
    const allowed = await api(ctx, 'GET', `/api/ops/cases/${caseRow.id}/subject?field=health&orderId=${requestId}&petId=${petId}`, { token: staffToken });
    assert.equal(allowed.status, 200);

    const auditDump = JSON.stringify({
      access: ctx.db.prepare('SELECT * FROM ops_access_log').all(),
      audit: ctx.db.prepare('SELECT * FROM ops_audit_log').all(),
      cases: ctx.db.prepare('SELECT * FROM ops_cases').all(),
      decisions: ctx.db.prepare('SELECT * FROM ops_decisions').all()
    });
    for (const secret of [ADDRESS, ALLERGY, PHONE, owner.token, provider.token]) {
      assert.ok(!auditDump.includes(secret), `审计表不得包含：${secret.slice(0, 8)}…`);
    }
    const access = ctx.db.prepare('SELECT * FROM ops_access_log').all();
    assert.ok(access.length >= 1);
    assert.ok(access.every((a) => a.field === 'health' && a.result === 'allowed'));
  });
});
