'use strict';

/**
 * DEV12 验收：社区图片受管上传与机审发布闭环（#26）。
 *
 * 覆盖：上传鉴权、魔数/大小/数量、机审通过/拒绝/超时、外链与未登记路径拒绝、
 * 归属校验、重复引用、幂等重放、并发抢图、删除解绑、孤儿清理不伤引用、未审核文件不可访问。
 *
 * 边界：所有微信接口都用注入的 fetchImpl 模拟，**不连真实微信、不读任何凭据**。
 * 真实 imgSecCheck 的限流、格式支持与配额分布未联调，见 docs/验收-DEV12.md。
 */

const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const { startServer, api, loginAs, uploadImage, uploadImages, PNG_1X1 } = require('../helpers');

const T0 = Date.parse('2026-12-08T10:00:00+08:00');
const PNG = Buffer.from(PNG_1X1, 'base64');

function wxResponse(data) {
  return { ok: true, status: 200, json: async () => data };
}

/** 假微信：只回答 stable_token 与 img_sec_check；routes.hang 为真时永不作答 */
function fakeWx(routes = {}) {
  const calls = [];
  const fn = async (url, init = {}) => {
    const pathname = new URL(url).pathname;
    calls.push({ pathname, init });
    if (pathname === '/cgi-bin/stable_token') {
      return wxResponse({ access_token: 'tok_test', expires_in: 7200 });
    }
    if (pathname === '/wxa/msg_sec_check') {
      return wxResponse({ errcode: 0, result: { suggest: 'pass', label: 100 } });
    }
    if (pathname === '/wxa/img_sec_check') {
      if (routes.hang) return new Promise(() => {});
      calls[calls.length - 1].media = init.body && init.body.get ? init.body.get('media') : null;
      return wxResponse(routes.image ? routes.image() : { errcode: 0 });
    }
    return wxResponse({ errcode: -1 });
  };
  fn.calls = calls;
  fn.imageCalls = () => calls.filter((c) => c.pathname === '/wxa/img_sec_check');
  return fn;
}

async function withApp(overrides, fn) {
  const clock = { ms: T0 };
  const ctx = await startServer({ now: () => clock.ms, ...overrides });
  ctx.clock = clock;
  try {
    return await fn(ctx);
  } finally {
    await ctx.stop();
  }
}

function withWx(routes, fn, extra = {}) {
  const wx = fakeWx(routes);
  return withApp({
    moderationMode: 'wechat',
    wxAppId: 'wx_test_appid',
    wxSecret: 'test_secret',
    moderationTimeoutMs: 60,
    moderation: { timeoutMs: 60, retryPlanMs: [40, 40, 40], fetchImpl: wx },
    ...extra
  }, (ctx) => {
    ctx.wx = wx;
    return fn(ctx);
  });
}

function uploadsDir(ctx) {
  return path.join(ctx.dataDir, 'uploads');
}

function files(ctx) {
  return fs.existsSync(uploadsDir(ctx)) ? fs.readdirSync(uploadsDir(ctx)) : [];
}

function post(ctx, token, over = {}, headers) {
  return api(ctx, 'POST', '/api/community/posts', {
    token,
    headers,
    body: { text: '带图帖子', images: [], ...over }
  });
}

/* ------------------------------ 上传鉴权与格式 ------------------------------ */

test('D12-01 上传必须登录：未带令牌 401，且不落盘', async () => {
  await withApp({}, async (ctx) => {
    const res = await api(ctx, 'POST', '/api/uploads/images', { body: { data: PNG_1X1 } });
    assert.equal(res.status, 401, JSON.stringify(res.body));
    assert.deepEqual(files(ctx), []);
    assert.equal(ctx.count('upload_assets'), 0);
  });
});

test('D12-02 空数据与伪造图片：400 / 415，不落盘', async () => {
  await withApp({}, async (ctx) => {
    const me = await loginAs(ctx, 'u_fmt');

    const empty = await uploadImage(ctx, me.token, { base64: '' });
    assert.equal(empty.status, 400);
    assert.equal(empty.body.error.code, 'IMAGE_EMPTY');

    const fake = await uploadImage(ctx, me.token, { base64: Buffer.from('not an image').toString('base64') });
    assert.equal(fake.status, 415);
    assert.equal(fake.body.error.code, 'IMAGE_UNSUPPORTED');

    assert.deepEqual(files(ctx), [], '两种失败都不写文件');
    assert.equal(ctx.count('upload_assets'), 0);
  });
});

test('D12-03 超过单张硬上限：413；wechat 模式超过 1MB 无法送审：422', async () => {
  await withApp({ maxImageBytes: 4096 }, async (ctx) => {
    const me = await loginAs(ctx, 'u_big');
    const big = Buffer.concat([PNG, Buffer.alloc(8192)]);
    const res = await uploadImage(ctx, me.token, { base64: big.toString('base64') });
    assert.equal(res.status, 413, JSON.stringify(res.body));
    assert.equal(res.body.error.code, 'IMAGE_TOO_LARGE');
    assert.deepEqual(files(ctx), []);
  });

  await withWx({}, async (ctx) => {
    const me = await loginAs(ctx, 'u_big2');
    const over1mb = Buffer.concat([PNG, Buffer.alloc(1024 * 1024 + 16)]);
    const res = await uploadImage(ctx, me.token, { base64: over1mb.toString('base64') });
    assert.equal(res.status, 422, JSON.stringify(res.body));
    assert.equal(res.body.error.code, 'IMAGE_TOO_LARGE');
    assert.ok(res.body.error.message.includes('1MB'), '文案给出明确数值');
    assert.deepEqual(files(ctx), [], '不可送审的图不落盘');
    assert.equal(ctx.wx.imageCalls().length, 0, '没到接口就被拦下');
  });
});

test('D12-04 上传通过：落盘、登记 passed、可公开访问', async () => {
  await withApp({}, async (ctx) => {
    const me = await loginAs(ctx, 'u_ok');
    const res = await uploadImage(ctx, me.token);
    assert.equal(res.status, 201, JSON.stringify(res.body));
    const { url, bytes } = res.body.upload;
    assert.match(url, /^\/uploads\/u-[0-9a-f]+\.png$/);
    assert.equal(bytes, PNG.length);
    assert.equal(res.body.limits.maxPerPost, 9);
    assert.equal(res.body.limits.maxBytes, 10 * 1024 * 1024);

    const name = path.basename(url);
    assert.ok(fs.existsSync(path.join(uploadsDir(ctx), name)), '文件已落盘');

    const row = ctx.db.prepare('SELECT * FROM upload_assets WHERE url = ?').get(url);
    assert.equal(row.status, 'passed');
    assert.equal(row.owner_id, me.user.id);
    assert.equal(row.bytes, PNG.length);
    assert.equal(row.sha256.length, 64);

    const served = await api(ctx, 'GET', url);
    assert.equal(served.status, 200);
    assert.equal(served.headers.get('content-type'), 'image/png');
  });
});

test('D12-05 本地规则：文件名含 qr 的上传被拒，只留审计记录', async () => {
  await withApp({}, async (ctx) => {
    const me = await loginAs(ctx, 'u_qr');
    const res = await uploadImage(ctx, me.token, { name: 'qr-code.png' });
    assert.equal(res.status, 422, JSON.stringify(res.body));
    assert.equal(res.body.error.code, 'MODERATION_BLOCKED');
    assert.equal(res.body.error.fields.reason, '隐私泄露');

    assert.deepEqual(files(ctx), [], '不落盘');
    const row = ctx.db.prepare('SELECT * FROM upload_assets').get();
    assert.equal(row.status, 'blocked');
    assert.equal(row.reason, '隐私泄露');
    assert.match(row.url, /^x:\/\//, '被拒记录不占用真实路径');
  });
});

/* ------------------------------ 机审结果矩阵 ------------------------------ */

test('D12-06 wechat 模式图片违规：422、不落盘、只送检一次', async () => {
  await withWx({ image: () => ({ errcode: 87014, errmsg: 'risky content' }) }, async (ctx) => {
    const me = await loginAs(ctx, 'u_risky');
    const res = await uploadImage(ctx, me.token);
    assert.equal(res.status, 422, JSON.stringify(res.body));
    assert.equal(res.body.error.code, 'MODERATION_BLOCKED');
    assert.equal(res.body.error.fields.reason, '违法违规');
    assert.deepEqual(files(ctx), []);
    assert.equal(ctx.wx.imageCalls().length, 1);
    assert.equal(ctx.db.prepare('SELECT * FROM upload_assets').get().status, 'blocked');
  });
});

test('D12-07 wechat 模式检测超时：503、不落盘、登记 failed', async () => {
  await withWx({ hang: true }, async (ctx) => {
    const me = await loginAs(ctx, 'u_timeout');
    const res = await uploadImage(ctx, me.token);
    assert.equal(res.status, 503, JSON.stringify(res.body));
    assert.equal(res.body.error.code, 'MODERATION_UNAVAILABLE');
    assert.deepEqual(files(ctx), []);
    const row = ctx.db.prepare('SELECT * FROM upload_assets').get();
    assert.equal(row.status, 'failed');
    assert.equal(row.reason, 'MODERATION_UNAVAILABLE');
  });
});

test('D12-08 发布只能引用本人已通过的资源', async () => {
  await withApp({}, async (ctx) => {
    const a = await loginAs(ctx, 'u_owner');
    const b = await loginAs(ctx, 'u_other');
    const [pic] = await uploadImages(ctx, a.token, 1);

    const other = await post(ctx, b.token, { images: [pic] });
    assert.equal(other.status, 400, JSON.stringify(other.body));
    assert.equal(other.body.error.code, 'IMAGE_NOT_READY');
    assert.ok(other.body.error.fields.images.includes('第1张'));

    const ghost = await post(ctx, b.token, { images: [{ url: '/uploads/nobody.png' }] });
    assert.equal(ghost.status, 400);
    assert.equal(ghost.body.error.code, 'IMAGE_NOT_READY');
  });
});

test('D12-09 外链与临时路径：发布阶段直接拒绝', async () => {
  await withApp({}, async (ctx) => {
    const me = await loginAs(ctx, 'u_link');
    for (const url of ['https://cdn.example.com/a.png', 'http://tmp/abc.jpg', 'wxfile://tmp_1.png', 'data:image/png;base64,AAAA']) {
      const res = await post(ctx, me.token, { images: [{ url }] });
      assert.equal(res.status, 400, `${url} 应被拒`);
      assert.equal(res.body.error.code, 'IMAGE_PATH_INVALID');
    }
    assert.equal(ctx.count('content_items'), 0);
  });
});

/* ------------------------------ 发布闭环 ------------------------------ */

test('D12-10 图文帖：上传 → 发布 → 信息流引用同一受管地址', async () => {
  await withApp({}, async (ctx) => {
    const me = await loginAs(ctx, 'u_flow');
    const pics = await uploadImages(ctx, me.token, 2);
    const res = await post(ctx, me.token, { text: '布丁的新窝', images: pics });
    assert.equal(res.status, 201, JSON.stringify(res.body));
    assert.equal(res.body.post.status, 'published');
    assert.deepEqual(res.body.post.images.map((i) => i.url), pics.map((p) => p.url));

    const feed = await api(ctx, 'GET', '/api/community/feed');
    const mine = feed.body.items.find((p) => p.id === res.body.post.id);
    assert.deepEqual(mine.images.map((i) => i.url), pics.map((p) => p.url));

    for (const p of pics) {
      const got = await api(ctx, 'GET', p.url);
      assert.equal(got.status, 200);
    }

    const rows = ctx.db.prepare('SELECT * FROM upload_assets').all();
    assert.equal(rows.length, 2);
    assert.ok(rows.every((r) => r.ref_id === res.body.post.id), '两张图都绑定到该帖');
  });
});

test('D12-11 同一张图不能同时属于两条帖子', async () => {
  await withApp({}, async (ctx) => {
    const me = await loginAs(ctx, 'u_dup');
    const [pic] = await uploadImages(ctx, me.token, 1);
    const first = await post(ctx, me.token, { text: '第一帖', images: [pic] });
    assert.equal(first.status, 201);

    const second = await post(ctx, me.token, { text: '第二帖', images: [pic] });
    assert.equal(second.status, 400, JSON.stringify(second.body));
    assert.equal(second.body.error.code, 'IMAGE_NOT_READY');
    assert.ok(second.body.error.fields.images.includes('已在其它帖子中使用'));

    assert.equal(ctx.count('content_items'), 1, '第二条没有落库');
  });
});

test('D12-12 同一 Idempotency-Key 重放：返回原帖，不产生第二条', async () => {
  await withApp({}, async (ctx) => {
    const me = await loginAs(ctx, 'u_idem');
    const pics = await uploadImages(ctx, me.token, 1);
    const key = 'post-key-0001';

    const first = await post(ctx, me.token, { text: '只发一次', images: pics }, { 'idempotency-key': key });
    assert.equal(first.status, 201, JSON.stringify(first.body));

    const again = await post(ctx, me.token, { text: '只发一次', images: pics }, { 'idempotency-key': key });
    assert.equal(again.status, 200, JSON.stringify(again.body));
    assert.equal(again.body.replay, true);
    assert.equal(again.body.post.id, first.body.post.id);

    assert.equal(ctx.count('content_items'), 1, '重放不写第二条');
    const bound = ctx.db.prepare('SELECT * FROM upload_assets').all();
    assert.ok(bound.every((r) => r.ref_id === first.body.post.id), '图片没有被第二次抢走');
  });
});

test('D12-13 并发发两帖抢同一张图：一成一败，图片只属于成功那条', async () => {
  await withApp({}, async (ctx) => {
    const me = await loginAs(ctx, 'u_race');
    const [pic] = await uploadImages(ctx, me.token, 1);

    const [a, b] = await Promise.all([
      post(ctx, me.token, { text: '并发 A', images: [pic] }),
      post(ctx, me.token, { text: '并发 B', images: [pic] })
    ]);
    const statuses = [a.status, b.status].sort();
    assert.deepEqual(statuses, [201, 400], `${a.status}/${b.status}`);

    const ok = a.status === 201 ? a : b;
    const rows = ctx.db.prepare('SELECT * FROM upload_assets').all();
    assert.ok(rows.every((r) => r.ref_id === ok.body.post.id));
    assert.equal(ctx.count('content_items'), 1);
  });
});

/* ------------------------------ 编辑、删除与清理 ------------------------------ */

test('D12-14 编辑换图：新图占用、旧图释放，可再被别的帖子引用', async () => {
  await withApp({}, async (ctx) => {
    const me = await loginAs(ctx, 'u_edit');
    const [oldPic] = await uploadImages(ctx, me.token, 1);
    const [newPic] = await uploadImages(ctx, me.token, 1);

    const created = await post(ctx, me.token, { text: '待改', images: [oldPic] });
    assert.equal(created.status, 201);
    const id = created.body.post.id;

    const patched = await api(ctx, 'PATCH', `/api/content/${id}`, {
      token: me.token, body: { text: '改好了', images: [newPic] }
    });
    assert.equal(patched.status, 200, JSON.stringify(patched.body));
    assert.equal(patched.body.item.status, 'published');
    assert.deepEqual(patched.body.item.images.map((i) => i.url), [newPic.url]);

    const rows = Object.fromEntries(ctx.db.prepare('SELECT * FROM upload_assets').all().map((r) => [r.url, r]));
    assert.equal(rows[newPic.url].ref_id, id, '新图绑定到帖子');
    assert.equal(rows[oldPic.url].ref_id, '', '旧图已释放');

    const reused = await post(ctx, me.token, { text: '复用旧图', images: [oldPic] });
    assert.equal(reused.status, 201, '释放后的图可以再被引用');
  });
});

test('D12-15 删除帖子后图片解绑，过了保留期才清理；被引用的永不清', async () => {
  await withApp({}, async (ctx) => {
    const me = await loginAs(ctx, 'u_del');
    const [picA] = await uploadImages(ctx, me.token, 1);
    const [picB] = await uploadImages(ctx, me.token, 1);

    const postA = await post(ctx, me.token, { text: '会被删', images: [picA] });
    const postB = await post(ctx, me.token, { text: '留着', images: [picB] });
    assert.equal(postA.status, 201);
    assert.equal(postB.status, 201);

    const del = await api(ctx, 'DELETE', `/api/content/${postA.body.post.id}`, { token: me.token });
    assert.equal(del.status, 200);

    const nameA = path.basename(picA.url);
    const nameB = path.basename(picB.url);

    // 未到保留期：不删文件
    await ctx.sweepReport();
    assert.ok(fs.existsSync(path.join(uploadsDir(ctx), nameA)), '刚删帖不立刻删文件');

    // 超过 24 小时：孤儿清理只删没人用的那张
    ctx.clock.ms += 25 * 3600 * 1000;
    const report = await ctx.sweepReport();
    assert.equal(report.orphanUploads.files, 1, '只清掉一张');

    assert.equal(fs.existsSync(path.join(uploadsDir(ctx), nameA)), false, '无引用的图被清理');
    assert.equal(fs.existsSync(path.join(uploadsDir(ctx), nameB)), true, '仍被帖子引用的图保留');

    const left = ctx.db.prepare('SELECT * FROM upload_assets').all();
    assert.equal(left.length, 1);
    assert.equal(left[0].ref_id, postB.body.post.id);

    const served = await api(ctx, 'GET', picB.url);
    assert.equal(served.status, 200, '在用的图还能正常显示');
  });
});

test('D12-16 提交了没发布的上传：过期后连同文件一起清掉', async () => {
  await withApp({}, async (ctx) => {
    const me = await loginAs(ctx, 'u_orphan');
    const [pic] = await uploadImages(ctx, me.token, 1);
    const name = path.basename(pic.url);

    ctx.clock.ms += 25 * 3600 * 1000;
    const report = await ctx.sweepReport();
    assert.equal(report.orphanUploads.removed, 1);
    assert.equal(fs.existsSync(path.join(uploadsDir(ctx), name)), false);
    assert.equal(ctx.count('upload_assets'), 0);
  });
});

test('D12-17 未审核的登记资源不可公开访问', async () => {
  await withApp({}, async (ctx) => {
    const me = await loginAs(ctx, 'u_guard');
    const name = 'u-unaudited.png';
    fs.writeFileSync(path.join(uploadsDir(ctx), name), PNG);
    ctx.db.prepare(
      `INSERT INTO upload_assets (id, owner_id, name, url, mime, bytes, sha256, status, reason, created_at)
       VALUES ('up_manual', ?, ?, ?, 'image/png', ?, 'x', 'pending', '', ?)`
    ).run(me.user.id, name, `/uploads/${name}`, PNG.length, new Date(T0).toISOString());

    const res = await api(ctx, 'GET', `/uploads/${name}`);
    assert.equal(res.status, 404, '没有 passed 就不对外');
  });
});

test('D12-19 超过 9 张：IMAGE_LIMIT，帖子不落库，图片不被占走', async () => {
  await withApp({}, async (ctx) => {
    const me = await loginAs(ctx, 'u_ten');
    const pics = await uploadImages(ctx, me.token, 10);
    const res = await post(ctx, me.token, { images: pics });
    assert.equal(res.status, 400, JSON.stringify(res.body));
    assert.equal(res.body.error.code, 'IMAGE_LIMIT');
    assert.ok(res.body.error.fields.images.includes('10'));
    assert.equal(ctx.count('content_items'), 0);

    // 被拒的请求没有占用任何一张图，减到 9 张可以正常发
    const ok = await post(ctx, me.token, { images: pics.slice(0, 9) });
    assert.equal(ok.status, 201, JSON.stringify(ok.body));
  });
});

test('D12-20 告警与日志不带图片字节或正文', async () => {
  await withWx({ hang: true }, async (ctx) => {
    const me = await loginAs(ctx, 'u_log');
    await uploadImage(ctx, me.token);

    await ctx.app.logger.flush();
    const alertFile = ctx.config.alertFile;
    const body = fs.existsSync(alertFile) ? fs.readFileSync(alertFile, 'utf8') : '';
    assert.equal(body.includes(PNG_1X1.slice(20, 60)), false, '告警里没有图片内容');
    assert.equal(body.includes(Buffer.from(PNG).toString('hex').slice(0, 40)), false);
  });
});
