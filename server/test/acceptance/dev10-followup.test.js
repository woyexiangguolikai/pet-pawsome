'use strict';

/**
 * DEV10 follow-up 验收：真实内容安全适配器（mock 契约）与日志脱敏/告警。
 *
 * 覆盖：
 *  - 文本：pass / risky / review / 超时 / 提供方错误 / token 失效后重取
 *  - 图片：真实字节机审（帖子与头像）、违规拦截、不可验证图片不发布、格式不支持
 *  - 旁路：外部 avatarUrl、头像落盘前机审、简介/评价/消息/需求说明走同一检测
 *  - 日志：结构化字段、键级与值级脱敏、告警落盘、webhook 失败不影响调用
 *
 * 边界：全部用注入的 fetchImpl 模拟微信返回，**测试从不连接真实微信、不需要凭据**。
 * 真实 AppID 的权限集、返回码分布与图片接口限制未联调，见 docs/验收-DEV10-内容安全与日志.md。
 */

const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { startServer, api, loginAs, uploadImage, uploadImages, PNG_1X1 } = require('../helpers');
const { redact, createLogger, createAlertSink } = require('../../src/logger');

const T0 = Date.parse('2026-12-07T10:00:00+08:00');
const RETRY = [40, 40, 40];
const PNG = Buffer.from(PNG_1X1, 'base64');

function wxResponse(data) {
  return { ok: true, status: 200, json: async () => data };
}

/**
 * 假微信接口：只回答 stable_token / msg_sec_check / img_sec_check 三条路径。
 * routes.text(body) 与 routes.image() 返回官方响应体；routes.hang 为真时永不返回。
 */
function fakeWx(routes = {}) {
  const calls = [];
  const fn = async (url, init = {}) => {
    const pathname = new URL(url).pathname;
    calls.push({ pathname, init, url });

    if (pathname === '/cgi-bin/stable_token') {
      if (routes.tokenFail) return wxResponse({ errcode: 40001, errmsg: 'invalid credential' });
      const body = JSON.parse(init.body);
      calls[calls.length - 1].tokenForce = body.force_refresh;
      return wxResponse({ access_token: 'tok_test_session', expires_in: 7200 });
    }
    if (pathname === '/wxa/msg_sec_check') {
      if (routes.hang) return new Promise(() => {});
      const body = JSON.parse(init.body);
      calls[calls.length - 1].payload = body;
      return wxResponse(routes.text ? routes.text(body) : { errcode: 0, result: { suggest: 'pass', label: 100 } });
    }
    if (pathname === '/wxa/img_sec_check') {
      if (routes.hang) return new Promise(() => {});
      calls[calls.length - 1].media = init.body && init.body.get ? init.body.get('media') : null;
      return wxResponse(routes.image ? routes.image() : { errcode: 0 });
    }
    return wxResponse({ errcode: -1, errmsg: 'unexpected' });
  };
  fn.calls = calls;
  fn.textCalls = () => calls.filter((c) => c.pathname === '/wxa/msg_sec_check');
  fn.imageCalls = () => calls.filter((c) => c.pathname === '/wxa/img_sec_check');
  fn.tokenCalls = () => calls.filter((c) => c.pathname === '/cgi-bin/stable_token');
  return fn;
}

async function withWx(wxOrRoutes, fn) {
  const clock = { ms: T0 };
  const wx = typeof wxOrRoutes === 'function' && wxOrRoutes.calls ? wxOrRoutes : fakeWx(wxOrRoutes);
  const ctx = await startServer({
    now: () => clock.ms,
    moderationMode: 'wechat',
    wxAppId: 'wx_test_appid',
    wxSecret: 'test_secret_value',
    moderationTimeoutMs: 60,
    moderation: { timeoutMs: 60, retryPlanMs: RETRY, fetchImpl: wx }
  });
  ctx.clock = clock;
  ctx.wx = wx;
  try {
    return await fn(ctx);
  } finally {
    await ctx.stop();
  }
}

async function advance(ctx, ms) {
  ctx.clock.ms += ms;
}

/** 反复扫描直到任务不再 pending，返回最终任务行 */
async function settle(ctx, itemId) {
  for (let i = 0; i < 6; i += 1) {
    const job = ctx.db.prepare('SELECT * FROM moderation_jobs WHERE content_id = ?').get(itemId);
    if (!job || job.state !== 'pending') return job;
    await advance(ctx, 60);
    await ctx.sweepReport();
  }
  return ctx.db.prepare('SELECT * FROM moderation_jobs WHERE content_id = ?').get(itemId);
}

async function post(ctx, token, over = {}) {
  return api(ctx, 'POST', '/api/community/posts', {
    token,
    body: { text: '周末带狗去青秀山', images: [], ...over }
  });
}

function alertsOf(ctx) {
  const file = ctx.config.alertFile;
  if (!fs.existsSync(file)) return [];
  return fs.readFileSync(file, 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l));
}

/* ------------------------------ 文本契约 ------------------------------ */

test('D10F-01 文本通过：按 v2 契约调用，发布成功', async () => {
  await withWx({}, async (ctx) => {
    const me = await loginAs(ctx, 'u_writer');
    const res = await post(ctx, me.token);
    assert.equal(res.status, 201, JSON.stringify(res.body));
    assert.equal(res.body.post.status, 'published');
    assert.equal(res.body.review, null);

    const [call] = ctx.wx.textCalls();
    assert.ok(call, '调用了 msg_sec_check');
    assert.equal(call.payload.version, 2);
    assert.equal(call.payload.scene, 3);
    assert.equal(call.payload.content, '周末带狗去青秀山');
    assert.ok(call.payload.openid.startsWith('mock_'), '带上作者 openid');
    assert.ok(!call.url.includes('test_secret_value'), 'secret 不出现在请求 URL');
  });
});

test('D10F-02 文本 risky：422 拦截、不入信息流、原因落到内容记录', async () => {
  await withWx({ text: () => ({ errcode: 0, result: { suggest: 'risky', label: 20003 } }) }, async (ctx) => {
    const me = await loginAs(ctx, 'u_risky');
    const res = await post(ctx, me.token, { text: '这条会被判定为辱骂' });
    assert.equal(res.status, 422, JSON.stringify(res.body));
    assert.equal(res.body.error.code, 'MODERATION_BLOCKED');
    assert.equal(res.body.error.fields.reason, '骚扰');
    assert.equal(res.body.error.fields.appeal, true);

    const row = ctx.db.prepare('SELECT * FROM content_items ORDER BY created_at DESC').get();
    assert.equal(row.status, 'blocked');
    assert.equal(row.block_reason, '骚扰');

    const feed = await api(ctx, 'GET', '/api/community/feed');
    assert.equal(feed.body.items.length, 0, '未通过内容不进入信息流');
    assert.equal(ctx.wx.textCalls().length, 1, '违规不重试');
  });
});

test('D10F-03 文本 review：按不通过处理，不默认放行', async () => {
  await withWx({ text: () => ({ errcode: 0, result: { suggest: 'review', label: 20012 } }) }, async (ctx) => {
    const me = await loginAs(ctx, 'u_review');
    const res = await post(ctx, me.token, { text: '待人工复核的内容' });
    assert.equal(res.status, 422, JSON.stringify(res.body));
    assert.equal(res.body.error.fields.reason, '待人工复核');
    const row = ctx.db.prepare('SELECT * FROM content_items ORDER BY created_at DESC').get();
    assert.equal(row.status, 'blocked');
    const feed = await api(ctx, 'GET', '/api/community/feed');
    assert.equal(feed.body.items.length, 0);
  });
});

test('D10F-04 文本超时：保持未发布，4 次后转「检测暂不可用」并告警', async () => {
  await withWx({ hang: true }, async (ctx) => {
    const me = await loginAs(ctx, 'u_timeout');
    const res = await post(ctx, me.token, { text: '超时场景' });
    assert.equal(res.status, 201, JSON.stringify(res.body));
    assert.equal(res.body.review.state, 'pending', '首次超时不发布');

    const job = await settle(ctx, res.body.post.id);
    assert.equal(job.attempts, 4, '首次 + 1/5/30 分钟各一次');
    assert.equal(job.state, 'exhausted');

    const item = await api(ctx, 'GET', `/api/content/${res.body.post.id}`, { token: me.token });
    assert.equal(item.body.item.status, 'unavailable');

    await ctx.app.logger.flush();
    const alerts = alertsOf(ctx).filter((a) => a.code === 'MODERATION_EXHAUSTED');
    assert.equal(alerts.length, 1, '告警落盘');
    assert.equal(alerts[0].context.contentId, res.body.post.id);
    assert.ok(!JSON.stringify(alerts[0]).includes('超时场景'), '告警不携带正文');

    const feed = await api(ctx, 'GET', '/api/community/feed');
    assert.equal(feed.body.items.length, 0);
    assert.equal(ctx.wx.textCalls().length, 4);
  });
});

test('D10F-05 提供方错误（48001 未授权）：不发布；恢复后按重试计划发布', async () => {
  let denied = true;
  await withWx({ text: () => (denied ? { errcode: 48001, errmsg: 'api unauthorized' } : { errcode: 0, result: { suggest: 'pass' } }) }, async (ctx) => {
    const me = await loginAs(ctx, 'u_denied');
    const res = await post(ctx, me.token, { text: '接口未授权' });
    assert.equal(res.body.review.state, 'pending');

    denied = false;
    await settle(ctx, res.body.post.id);
    const item = ctx.db.prepare('SELECT * FROM content_items WHERE id = ?').get(res.body.post.id);
    assert.equal(item.status, 'published', '恢复后按重试计划发布');
  });
});

test('D10F-06 token 失效一次：强制换 token 后重试，内容不重复提交', async () => {
  let expired = true;
  await withWx({
    text: () => {
      if (expired) { expired = false; return { errcode: 40001, errmsg: 'access_token expired' }; }
      return { errcode: 0, result: { suggest: 'pass' } };
    }
  }, async (ctx) => {
    const me = await loginAs(ctx, 'u_token');
    const res = await post(ctx, me.token, { text: '换 token 场景' });
    assert.equal(res.status, 201, JSON.stringify(res.body));
    const item = ctx.db.prepare('SELECT * FROM content_items WHERE id = ?').get(res.body.post.id);
    assert.equal(item.status, 'published');

    const tokens = ctx.wx.tokenCalls();
    assert.equal(tokens.length, 2, '第二次为强制刷新');
    assert.equal(tokens[1].tokenForce, true);
    assert.equal(ctx.wx.textCalls().length, 2);
  });
});

/* ------------------------------ 图片契约 ------------------------------ */

test('D10F-07 帖子图片：上传时读取真实字节送检，发布直接引用不重复送审', async () => {
  await withWx({}, async (ctx) => {
    const me = await loginAs(ctx, 'u_img');
    const up = await uploadImage(ctx, me.token);
    assert.equal(up.status, 201, JSON.stringify(up.body));

    const [call] = ctx.wx.imageCalls();
    assert.ok(call, '上传即调用 img_sec_check');
    assert.equal(call.media.size, PNG.length, '送检的是真实字节');

    const res = await post(ctx, me.token, { text: '', images: [{ url: up.body.upload.url }] });
    assert.equal(res.status, 201, JSON.stringify(res.body));
    assert.equal(res.body.post.status, 'published');
    assert.equal(ctx.wx.imageCalls().length, 1, '发布不重复送审，省一次配额');
  });
});

test('D10F-08 头像违规：422 拦截且不落盘，旧头像保留', async () => {
  await withWx({ image: () => ({ errcode: 87014, errmsg: 'risky content' }) }, async (ctx) => {
    const me = await loginAs(ctx, 'u_avatar');
    const before = await api(ctx, 'GET', '/api/me', { token: me.token });
    assert.equal(before.body.user.avatarUrl, '');

    const res = await api(ctx, 'POST', '/api/me/avatar', { token: me.token, body: { data: PNG_1X1 } });
    assert.equal(res.status, 422, JSON.stringify(res.body));
    assert.equal(res.body.error.code, 'MODERATION_BLOCKED');
    assert.equal(res.body.error.fields.reason, '违法违规');

    const after = await api(ctx, 'GET', '/api/me', { token: me.token });
    assert.equal(after.body.user.avatarUrl, '', '未写入头像地址');
    assert.deepEqual(fs.readdirSync(path.join(ctx.dataDir, 'uploads')), [], '未落盘任何文件');
  });
});

test('D10F-09 头像通过：先机审再写文件，随后可访问', async () => {
  await withWx({}, async (ctx) => {
    const me = await loginAs(ctx, 'u_avatar_ok');
    const res = await api(ctx, 'POST', '/api/me/avatar', { token: me.token, body: { data: PNG_1X1 } });
    assert.equal(res.status, 200, JSON.stringify(res.body));
    assert.ok(res.body.url.startsWith('/uploads/'));

    const file = fs.readFileSync(path.join(ctx.dataDir, 'uploads', res.body.url.slice('/uploads/'.length)));
    assert.equal(file.length, PNG.length, '落盘内容与上传字节一致');

    const fetched = await api(ctx, 'GET', res.body.url);
    assert.equal(fetched.status, 200);
  });
});

test('D10F-10 图片不可验证：临时路径与丢失文件都不发布，且不产生内容记录', async () => {
  await withWx({}, async (ctx) => {
    const me = await loginAs(ctx, 'u_temp');

    // 客户端临时路径直接发布：挡在路径校验上，比「送审读不到字节」更早
    const temp = await post(ctx, me.token, { text: '带临时图片', images: [{ url: 'http://tmp/abc.jpg' }] });
    assert.equal(temp.status, 400, JSON.stringify(temp.body));
    assert.equal(temp.body.error.code, 'IMAGE_PATH_INVALID');

    // 登记过但磁盘上的文件没了（模拟清理误删）：发布前完整性预检就拒
    const up = await uploadImage(ctx, me.token);
    fs.rmSync(path.join(ctx.dataDir, 'uploads', path.basename(up.body.upload.url)));

    const res = await post(ctx, me.token, { text: '图片丢了', images: [{ url: up.body.upload.url }] });
    assert.equal(res.status, 400, JSON.stringify(res.body));
    assert.equal(res.body.error.code, 'IMAGE_NOT_READY');
    assert.ok(res.body.error.fields.images.includes('第1张'));

    assert.equal(ctx.count('content_items'), 0, '两个请求都没留下内容记录');
    assert.equal(ctx.wx.imageCalls().length, 1, '只有上传那一次送审');
  });
});

test('D10F-11 头像 WebP：机审不支持时明确拒绝，不静默放行', async () => {
  await withWx({}, async (ctx) => {
    const me = await loginAs(ctx, 'u_webp');
    const webp = Buffer.concat([Buffer.from('RIFF'), Buffer.alloc(4), Buffer.from('WEBP'), Buffer.alloc(8)]);
    const res = await api(ctx, 'POST', '/api/me/avatar', { token: me.token, body: { data: webp.toString('base64') } });
    assert.equal(res.status, 422, JSON.stringify(res.body));
    assert.equal(res.body.error.code, 'IMAGE_UNSUPPORTED');
    assert.deepEqual(fs.readdirSync(path.join(ctx.dataDir, 'uploads')), []);
  });
});

/* ------------------------------ 旁路与共用链 ------------------------------ */

test('D10F-12 旁路封堵：外部 avatarUrl 一律拒绝（资料与宠物）', async () => {
  await withWx({}, async (ctx) => {
    const me = await loginAs(ctx, 'u_bypass');
    const profile = await api(ctx, 'PATCH', '/api/me', { token: me.token, body: { avatarUrl: 'https://evil.example/x.png' } });
    assert.equal(profile.status, 400, JSON.stringify(profile.body));
    assert.equal(profile.body.error.fields.avatarUrl, '头像需先上传再引用');

    const pet = await api(ctx, 'POST', '/api/pets', {
      token: me.token,
      body: { name: '布丁', species: 'cat', breed: '英短', sex: 'female', birthday: '2024-06-01', weightKg: 4.2 }
    });
    assert.equal(pet.status, 201, JSON.stringify(pet.body));

    const patched = await api(ctx, 'PATCH', `/api/pets/${pet.body.pet.id}`, {
      token: me.token,
      body: { version: pet.body.pet.version, avatarUrl: 'http://tmp/pet.jpg' }
    });
    assert.equal(patched.status, 400, JSON.stringify(patched.body));
    assert.equal(patched.body.error.fields.avatarUrl, '头像需先上传再引用');

    const managed = await api(ctx, 'PATCH', `/api/pets/${pet.body.pet.id}`, {
      token: me.token,
      body: { version: pet.body.pet.version, avatarUrl: '/uploads/pet-later.png' }
    });
    assert.equal(managed.status, 200, JSON.stringify(managed.body), '受管路径可写入');
  });
});

test('D10F-13 简介/消息/评价：与帖子同一条检测链，违规即拒', async () => {
  const isRisky = (body) => (String(body.content).includes('违规')
    ? { errcode: 0, result: { suggest: 'risky', label: 20003 } }
    : { errcode: 0, result: { suggest: 'pass' } });

  await withWx({ text: isRisky }, async (ctx) => {
    const owner = await loginAs(ctx, 'u_owner2');
    const provider = await loginAs(ctx, 'u_provider2');

    const bio = await api(ctx, 'PATCH', '/api/me', { token: owner.token, body: { bio: '这里有违规内容' } });
    assert.equal(bio.status, 422, JSON.stringify(bio.body));
    assert.ok(bio.body.error.fields.bio.includes('骚扰'));

    const pet = await api(ctx, 'POST', '/api/pets', {
      token: owner.token,
      body: { name: '布丁', species: 'dog', breed: '柯基', sex: 'female', birthday: '2024-06-01', weightKg: 9.4, visibility: 'community' }
    });
    const request = await api(ctx, 'POST', '/api/requests', {
      token: owner.token,
      body: {
        serviceType: 'dog_walking', petId: pet.body.pet.id, serviceDate: '2026-12-10',
        startTime: '10:00', endTime: '11:00', district: '青秀区', areaText: '青秀山北门',
        address: '南宁市青秀区凤岭南路 12 号 3 栋 501', price: '52', notes: '狗胆小，请轻声',
        dogSize: '中型', leashNote: '需短牵引'
      }
    });
    assert.equal(request.status, 201, JSON.stringify(request.body));
    const orderId = request.body.request.id;

    const applied = await api(ctx, 'POST', `/api/requests/${orderId}/applications`, {
      token: provider.token, body: { message: '住附近，可以上门' }
    });
    assert.equal(applied.status, 201, JSON.stringify(applied.body));
    const selected = await api(ctx, 'POST', `/api/requests/${orderId}/select`, {
      token: owner.token, body: { applicationId: applied.body.application.id }
    });
    assert.equal(selected.status, 200, JSON.stringify(selected.body));

    const msg = await api(ctx, 'POST', `/api/orders/${orderId}/messages`, { token: owner.token, body: { text: '这条消息违规' } });
    assert.equal(msg.status, 422, JSON.stringify(msg.body));
    assert.ok(msg.body.error.message.includes('骚扰'));

    const done = await api(ctx, 'POST', `/api/orders/${orderId}/complete`, { token: provider.token, body: {} });
    assert.equal(done.status, 200, JSON.stringify(done.body));
    const confirmed = await api(ctx, 'POST', `/api/orders/${orderId}/complete/confirm`, { token: owner.token, body: {} });
    assert.equal(confirmed.status, 200, JSON.stringify(confirmed.body));

    const review = await api(ctx, 'POST', `/api/orders/${orderId}/reviews`, {
      token: owner.token, body: { scores: { punctuality: 5, care: 5, communication: 5 }, text: '这条评价违规' }
    });
    assert.equal(review.status, 422, JSON.stringify(review.body));
    assert.equal(review.body.error.code, 'MODERATION_BLOCKED');

    const okReview = await api(ctx, 'POST', `/api/orders/${orderId}/reviews`, {
      token: owner.token, body: { scores: { punctuality: 5, care: 5, communication: 5 }, text: '很准时，照顾得很好' }
    });
    assert.equal(okReview.status, 201, JSON.stringify(okReview.body));
  });
});

test('D10F-14 本地模式：需求说明同样过闸门，违规即拒', async () => {
  const ctx = await startServer({ now: () => T0 });
  try {
    const owner = await loginAs(ctx, 'u_local');
    const pet = await api(ctx, 'POST', '/api/pets', {
      token: owner.token,
      body: { name: '布丁', species: 'dog', breed: '柯基', sex: 'female', birthday: '2024-06-01', weightKg: 9.4 }
    });
    const res = await api(ctx, 'POST', '/api/requests', {
      token: owner.token,
      body: {
        serviceType: 'dog_walking', petId: pet.body.pet.id, serviceDate: '2026-12-10',
        startTime: '10:00', endTime: '11:00', district: '青秀区', areaText: '青秀山北门',
        address: '南宁市青秀区凤岭南路 12 号 3 栋 501', price: '52', notes: '可以加微信联系我',
        dogSize: '中型', leashNote: '需短牵引'
      }
    });
    assert.equal(res.status, 422, JSON.stringify(res.body));
    assert.equal(res.body.error.code, 'MODERATION_BLOCKED');
  } finally {
    await ctx.stop();
  }
});

/* ------------------------------ 日志与告警 ------------------------------ */

test('D10F-15 日志脱敏：手机号/地址/令牌/正文不落盘，告警 webhook 失败不抛错', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pp-log-'));
  const file = path.join(dir, 'logs', 'alerts.jsonl');
  const lines = [];
  let webhookCalls = 0;
  const sink = createAlertSink({
    file,
    webhookUrl: 'https://hooks.example.invalid/alert',
    fetchImpl: async () => { webhookCalls += 1; throw new Error('down'); }
  });
  const logger = createLogger({ service: 'test', sink: (line) => lines.push(JSON.parse(line)), alertSink: sink, now: () => new Date(T0) });

  logger.info('probe', {
    phone: '13800138000',
    address: '南宁市青秀区凤岭南路 12 号 3 栋 501',
    token: 'abc123token',
    text: '正文不该出现',
    openid: 'oABCDEFGHIJKLMNOPQRSTUVWXYZ1234',
    route: '/api/content/ct_0123456789'
  });
  await logger.alert('error', 'MODERATION_EXHAUSTED', '内容检测连续失败 13800138000', {
    contentId: 'ct_0123456789',
    address: '南宁市青秀区凤岭南路 12 号 3 栋 501'
  });
  await logger.flush();

  const record = lines[0];
  assert.equal(record.service, 'test');
  assert.equal(record.event, 'probe');
  assert.equal(record.phone, '138****8000');
  assert.equal(record.address, '[redacted]');
  assert.equal(record.token, '[redacted]');
  assert.equal(record.text, '[text:6]');
  assert.equal(record.openid, 'oAB***1234');
  assert.ok(!JSON.stringify(record).includes('13800138000'));

  const alerts = fs.readFileSync(file, 'utf8').trim().split('\n').map((l) => JSON.parse(l));
  assert.equal(alerts.length, 1);
  assert.equal(alerts[0].code, 'MODERATION_EXHAUSTED');
  assert.equal(alerts[0].context.address, '[redacted]');
  assert.ok(!alerts[0].message.includes('13800138000'));
  assert.equal(webhookCalls, 1);
  assert.equal(sink.stats.webhookFailures, 1, 'webhook 失败只记账，不抛出');
  assert.equal(sink.stats.fileWrites, 1);

  fs.rmSync(dir, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 });
});

test('D10F-16 脱敏纯函数：嵌套对象、数组与超长文本都有上限', () => {
  const out = redact({
    user: { phone: '13900139000', idCard: '110101199001011234', nested: { deeper: { secret: 'sk-abcdef123456' } } },
    list: Array.from({ length: 30 }, (_, i) => ({ i, phone: '13800138000' })),
    long: '说'.repeat(300)
  });
  assert.equal(out.user.phone, '139****9000');
  assert.equal(out.user.idCard, '110101********1234');
  assert.equal(out.user.nested.deeper.secret, '[redacted]');
  assert.equal(out.list.length, 20, '数组截断');
  assert.equal(out.list[0].phone, '138****8000');
  assert.ok(out.long.endsWith('…(300)'), '超长文本标注原长度');
});
