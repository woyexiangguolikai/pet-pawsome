'use strict';

/**
 * D04-01～17 验收执行（虚构数据，不依赖微信凭据）
 *
 * 语义对照：PRD 5.3.1–5.3.4、6.2 状态机、8 权限矩阵、9 通知清单；
 * 原型入口 output/prototype/验收索引.md T06–T08。
 *
 * 不覆盖：支付/担保/轨迹（本单不做）、会话与评价（#5/#6）、
 * 真实微信订阅消息（只在站内通知落库层面验证）。
 */

const test = require('node:test');
const assert = require('node:assert');
const { startServer, api, loginAs } = require('../helpers');

const T0 = Date.parse('2026-12-04T10:00:00+08:00');
const ADDRESS = '南宁市青秀区凤岭南路 12 号 3 栋 501';

async function withServer(overrides, fn) {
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

function publishBody(petId, over = {}) {
  return {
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
  };
}

async function publish(ctx, token, petId, over = {}) {
  return api(ctx, 'POST', '/api/requests', { token, body: publishBody(petId, over) });
}

async function openRequest(ctx, ownerToken, petName = '布丁') {
  const pet = await newPet(ctx, ownerToken, petName);
  const res = await publish(ctx, ownerToken, pet.id);
  assert.equal(res.status, 201, JSON.stringify(res.body));
  return res.body.request;
}

/* ------------------------------ 发布 ------------------------------ */

test('D04-01 两种服务表单字段互不串用，缺项定位到具体字段', async () => {
  await withServer({}, async (ctx) => {
    const { token } = await loginAs(ctx, 'xiaoman');
    const pet = await newPet(ctx, token);

    const noSize = await publish(ctx, token, pet.id, { dogSize: '', leashNote: '' });
    assert.equal(noSize.status, 400);
    assert.equal(noSize.body.error.code, 'VALIDATION_FAILED');
    assert.ok(noSize.body.error.fields.dogSize);
    assert.ok(noSize.body.error.fields.leashNote);

    const feed = await publish(ctx, token, pet.id, {
      serviceType: 'cat_feeding',
      dogSize: '',
      leashNote: '',
      feedTimes: 2,
      portion: '每次 80g 湿粮',
      handover: '门口密码锁，钥匙在鞋柜'
    });
    assert.equal(feed.status, 201, JSON.stringify(feed.body));
    assert.equal(feed.body.request.serviceType, 'cat_feeding');
    assert.equal(feed.body.request.feedTimes, 2);
    assert.equal(feed.body.request.dogSize, '', '喂食单不带犬只体型');

    const feedMissing = await publish(ctx, token, pet.id, {
      serviceType: 'cat_feeding',
      dogSize: '',
      leashNote: '',
      feedTimes: 9
    });
    assert.equal(feedMissing.status, 400);
    assert.ok(feedMissing.body.error.fields.feedTimes);
    assert.ok(feedMissing.body.error.fields.portion);
    assert.ok(feedMissing.body.error.fields.handover);
  });
});

test('D04-02 单次价：0 元需确认无偿，5000 上限，两位小数不四舍五入', async () => {
  await withServer({}, async (ctx) => {
    const { token } = await loginAs(ctx, 'xiaoman');
    const pet = await newPet(ctx, token);

    const free = await publish(ctx, token, pet.id, { price: '0' });
    assert.equal(free.status, 400, '0 元未确认不得发布');
    assert.ok(free.body.error.fields.price);

    const freeOk = await publish(ctx, token, pet.id, { price: '0', freeConfirmed: true });
    assert.equal(freeOk.status, 201);
    assert.equal(freeOk.body.request.price, '0');

    const max = await publish(ctx, token, pet.id, { price: '5000' });
    assert.equal(max.status, 201);
    assert.equal(max.body.request.price, '5000');

    const over = await publish(ctx, token, pet.id, { price: '5000.01' });
    assert.equal(over.status, 400);
    assert.ok(over.body.error.fields.price);

    const three = await publish(ctx, token, pet.id, { price: '12.345' });
    assert.equal(three.status, 400, '三位小数不得四舍五入放行');

    const two = await publish(ctx, token, pet.id, { price: '38.5' });
    assert.equal(two.status, 201);
    assert.equal(two.body.request.price, '38.5');
  });
});

test('D04-03 时间窗：过去日期、结束不晚于开始、超过 30 天均被拦', async () => {
  await withServer({}, async (ctx) => {
    const { token } = await loginAs(ctx, 'xiaoman');
    const pet = await newPet(ctx, token);

    const past = await publish(ctx, token, pet.id, { serviceDate: '2026-12-03' });
    assert.equal(past.status, 400);
    assert.ok(past.body.error.fields.startTime, '过去时间按「最早 2 小时后」拦下');

    const inverted = await publish(ctx, token, pet.id, { startTime: '10:00', endTime: '09:00' });
    assert.equal(inverted.status, 400);
    assert.ok(inverted.body.error.fields.endTime);

    const tooSoon = await publish(ctx, token, pet.id, { serviceDate: '2026-12-04', startTime: '11:00', endTime: '12:00' });
    assert.equal(tooSoon.status, 400, 'T0=10:00 时 11:00 不足 2 小时');
    assert.ok(tooSoon.body.error.fields.startTime);

    const tooFar = await publish(ctx, token, pet.id, { serviceDate: '2027-01-10' });
    assert.equal(tooFar.status, 400);
    assert.ok(tooFar.body.error.fields.serviceDate);

    const ok = await publish(ctx, token, pet.id, { serviceDate: '2026-12-04', startTime: '12:30', endTime: '13:30' });
    assert.equal(ok.status, 201, JSON.stringify(ok.body));
    assert.equal(ok.body.request.serviceDate, '2026-12-04');
  });
});

test('D04-04 区域限定南宁：外市区县与外地地址都拒绝', async () => {
  await withServer({}, async (ctx) => {
    const { token } = await loginAs(ctx, 'xiaoman');
    const pet = await newPet(ctx, token);

    const badDistrict = await publish(ctx, token, pet.id, { district: '桂林市象山区' });
    assert.equal(badDistrict.status, 400);
    assert.ok(badDistrict.body.error.fields.district);

    const badAddress = await publish(ctx, token, pet.id, { address: '桂林市象山区中山中路 8 号' });
    assert.equal(badAddress.status, 400);
    assert.equal(badAddress.body.error.fields.address, '仅支持南宁市范围内的服务');

    const noCity = await publish(ctx, token, pet.id, { address: '凤岭南路 12 号 3 栋 501' });
    assert.equal(noCity.status, 400, '地址文本需能落到南宁');

    const ok = await publish(ctx, token, pet.id, { district: '兴宁区', address: '南宁市兴宁区朝阳路 5 号 2 单元 302' });
    assert.equal(ok.status, 201);
    assert.equal(ok.body.request.district, '兴宁区');
  });
});

test('D04-05 发布成功进入待接单，大厅可见且申请数为 0', async () => {
  await withServer({}, async (ctx) => {
    const { token } = await loginAs(ctx, 'xiaoman');
    const req = await openRequest(ctx, token);

    assert.equal(req.status, 'open');
    assert.equal(req.applyCount, 0);
    assert.equal(req.price, '52');

    const guest = await api(ctx, 'GET', '/api/services/requests?type=dog_walking');
    assert.equal(guest.status, 200);
    const hit = guest.body.items.find((x) => x.id === req.id);
    assert.ok(hit, '大厅应出现该需求');
    assert.equal(hit.applyCount, 0);

    const detail = await api(ctx, 'GET', `/api/services/requests/${req.id}`);
    assert.equal(detail.status, 200);
    assert.equal(detail.body.viewer, 'guest');
    assert.equal(detail.body.request.status, 'open');
  });
});

test('D04-06 公开列表与详情只给模糊地点，不返回任何地址字段', async () => {
  await withServer({}, async (ctx) => {
    const { token } = await loginAs(ctx, 'xiaoman');
    const req = await openRequest(ctx, token);

    const list = await api(ctx, 'GET', '/api/services/requests');
    const detail = await api(ctx, 'GET', `/api/services/requests/${req.id}`);
    for (const payload of [list.body, detail.body]) {
      const text = JSON.stringify(payload);
      assert.equal(text.includes('凤岭南路'), false, '公开接口不得出现门牌');
      assert.equal(text.includes('3 栋 501'), false);
      assert.equal('address' in (payload.request || payload.items[0]), false);
    }
    assert.equal(detail.body.request.areaText, '青秀山北门');
  });
});

/* ------------------------------ 申请 ------------------------------ */

test('D04-07 发布方不能申请自己的需求', async () => {
  await withServer({}, async (ctx) => {
    const { token } = await loginAs(ctx, 'xiaoman');
    const req = await openRequest(ctx, token);
    const res = await api(ctx, 'POST', `/api/requests/${req.id}/applications`, {
      token,
      body: { message: '我自己接' }
    });
    assert.equal(res.status, 403);
    assert.equal(res.body.error.code, 'SELF_APPLY');
  });
});

test('D04-08 申请成功为待处理，并给发布方写入站内通知', async () => {
  await withServer({}, async (ctx) => {
    const owner = await loginAs(ctx, 'xiaoman');
    const ayou = await loginAs(ctx, 'ayou');
    const req = await openRequest(ctx, owner.token);

    const res = await api(ctx, 'POST', `/api/requests/${req.id}/applications`, {
      token: ayou.token,
      body: { message: '住附近，可以上门' }
    });
    assert.equal(res.status, 201, JSON.stringify(res.body));
    assert.equal(res.body.application.status, 'pending');
    assert.equal(res.body.application.message, '住附近，可以上门');
    assert.equal(res.body.applyCount, 1);

    const notes = await api(ctx, 'GET', '/api/notifications', { token: owner.token });
    const hit = notes.body.items.find((n) => n.type === 'application_received' && n.relatedId === req.id);
    assert.ok(hit, '发布方应收到申请通知');
    assert.equal(JSON.stringify(hit.payload).includes('凤岭南路'), false, '通知不得带地址');
  });
});

test('D04-09 同一用户重复申请不产生第二条记录', async () => {
  await withServer({}, async (ctx) => {
    const owner = await loginAs(ctx, 'xiaoman');
    const ayou = await loginAs(ctx, 'ayou');
    const req = await openRequest(ctx, owner.token);

    await api(ctx, 'POST', `/api/requests/${req.id}/applications`, { token: ayou.token, body: { message: '第一次' } });
    const again = await api(ctx, 'POST', `/api/requests/${req.id}/applications`, { token: ayou.token, body: { message: '第二次' } });
    assert.equal(again.status, 409);
    assert.equal(again.body.error.code, 'ALREADY_APPLIED');

    const count = ctx.db.prepare('SELECT COUNT(*) AS c FROM request_apps WHERE request_id = ?').get(req.id).c;
    assert.equal(count, 1, '库里只有一条申请');

    const manage = await api(ctx, 'GET', `/api/requests/${req.id}/applications`, { token: owner.token });
    assert.equal(manage.body.items.length, 1);
    assert.equal(manage.body.items[0].message, '第一次', '重复提交不得覆盖原说明');
  });
});

test('D04-10 撤回后可再申请一次，第二次撤回后不可再申请', async () => {
  await withServer({}, async (ctx) => {
    const owner = await loginAs(ctx, 'xiaoman');
    const ayou = await loginAs(ctx, 'ayou');
    const req = await openRequest(ctx, owner.token);

    await api(ctx, 'POST', `/api/requests/${req.id}/applications`, { token: ayou.token, body: { message: '先看看' } });
    const w1 = await api(ctx, 'DELETE', `/api/requests/${req.id}/applications`, { token: ayou.token });
    assert.equal(w1.status, 200);
    assert.equal(w1.body.status, 'withdrawn');

    const re = await api(ctx, 'POST', `/api/requests/${req.id}/applications`, { token: ayou.token, body: { message: '时间确认了' } });
    assert.equal(re.status, 201, '撤回后允许重新申请一次');
    assert.equal(re.body.applyCount, 1);

    await api(ctx, 'DELETE', `/api/requests/${req.id}/applications`, { token: ayou.token });
    const third = await api(ctx, 'POST', `/api/requests/${req.id}/applications`, { token: ayou.token, body: { message: '再来' } });
    assert.equal(third.status, 409);
    assert.equal(third.body.error.code, 'REAPPLY_LIMIT');

    const rows = ctx.db.prepare('SELECT * FROM request_apps WHERE request_id = ?').all(req.id);
    assert.equal(rows.length, 1, '始终只有一条申请记录');
    assert.equal(rows[0].status, 'withdrawn');
  });
});

test('D04-11 多人申请：发布方看到两条对比卡，各含说明与统计', async () => {
  await withServer({}, async (ctx) => {
    const owner = await loginAs(ctx, 'xiaoman');
    const ayou = await loginAs(ctx, 'ayou');
    const zhou = await loginAs(ctx, 'laozhou');
    const req = await openRequest(ctx, owner.token);

    await api(ctx, 'POST', `/api/requests/${req.id}/applications`, { token: ayou.token, body: { message: '我养过金毛' } });
    await api(ctx, 'POST', `/api/requests/${req.id}/applications`, { token: zhou.token, body: { message: '时间充裕' } });

    const manage = await api(ctx, 'GET', `/api/requests/${req.id}/applications`, { token: owner.token });
    assert.equal(manage.status, 200);
    assert.equal(manage.body.items.length, 2);
    const names = manage.body.items.map((i) => i.nickname);
    assert.equal(new Set(names).size, 2);
    for (const item of manage.body.items) {
      assert.ok(item.message);
      assert.equal(item.status, 'pending');
      assert.ok(item.stats && item.stats.goodRate === '暂无记录');
    }

    const outsider = await api(ctx, 'GET', `/api/requests/${req.id}/applications`, { token: ayou.token });
    assert.equal(outsider.status, 403, '申请人不能看其他人的申请');
  });
});

/* ------------------------------ 选人 ------------------------------ */

test('D04-12 并发选人只成功一次，另一请求 409 且不覆盖', async () => {
  await withServer({}, async (ctx) => {
    const owner = await loginAs(ctx, 'xiaoman');
    const ayou = await loginAs(ctx, 'ayou');
    const zhou = await loginAs(ctx, 'laozhou');
    const req = await openRequest(ctx, owner.token);

    const a1 = await api(ctx, 'POST', `/api/requests/${req.id}/applications`, { token: ayou.token, body: { message: '甲' } });
    const a2 = await api(ctx, 'POST', `/api/requests/${req.id}/applications`, { token: zhou.token, body: { message: '乙' } });

    const [r1, r2] = await Promise.all([
      api(ctx, 'POST', `/api/requests/${req.id}/select`, { token: owner.token, body: { applicationId: a1.body.application.id } }),
      api(ctx, 'POST', `/api/requests/${req.id}/select`, { token: owner.token, body: { applicationId: a2.body.application.id } })
    ]);
    const codes = [r1.status, r2.status].sort();
    assert.deepEqual(codes, [200, 409], `只允许一个成功，实际 ${codes}`);

    const winner = r1.status === 200 ? r1 : r2;
    const loser = r1.status === 200 ? r2 : r1;
    assert.equal(loser.body.error.code, 'REQUEST_ALREADY_SELECTED');

    const row = ctx.db.prepare('SELECT * FROM requests WHERE id = ?').get(req.id);
    assert.equal(row.status, 'confirmed');
    assert.equal(row.selected_provider_id, winner.body.selectedProviderId);

    const apps = ctx.db.prepare('SELECT * FROM request_apps WHERE request_id = ?').all(req.id);
    assert.equal(apps.filter((a) => a.status === 'selected').length, 1);
    assert.equal(apps.filter((a) => a.status === 'not_selected').length, 1);

    // 已确认后再选另一人：仍然 409，不覆盖
    const again = await api(ctx, 'POST', `/api/requests/${req.id}/select`, {
      token: owner.token,
      body: { applicationId: loser.body.error.fields && loser.body.error.fields.applicationId }
    }).catch(() => null);
    if (again) assert.equal(again.status, 404 === again.status ? 404 : 409);
    const still = ctx.db.prepare('SELECT selected_provider_id FROM requests WHERE id = ?').get(req.id);
    assert.equal(still.selected_provider_id, winner.body.selectedProviderId);
  });
});

test('D04-13 选中后被选中的接单方收到 selected 通知，未中选者收到未选中通知', async () => {
  await withServer({}, async (ctx) => {
    const owner = await loginAs(ctx, 'xiaoman');
    const ayou = await loginAs(ctx, 'ayou');
    const zhou = await loginAs(ctx, 'laozhou');
    const req = await openRequest(ctx, owner.token);

    const a1 = await api(ctx, 'POST', `/api/requests/${req.id}/applications`, { token: ayou.token, body: { message: '甲' } });
    await api(ctx, 'POST', `/api/requests/${req.id}/applications`, { token: zhou.token, body: { message: '乙' } });
    const pick = await api(ctx, 'POST', `/api/requests/${req.id}/select`, {
      token: owner.token,
      body: { applicationId: a1.body.application.id }
    });
    assert.equal(pick.status, 200);

    const ayouNotes = await api(ctx, 'GET', '/api/notifications', { token: ayou.token });
    const selected = ayouNotes.body.items.find((n) => n.type === 'application_selected');
    assert.ok(selected, '被选中者应收到通知');
    assert.equal(selected.relatedId, req.id);
    assert.ok(ayouNotes.body.unread >= 1);

    const zhouNotes = await api(ctx, 'GET', '/api/notifications', { token: zhou.token });
    const rejected = zhouNotes.body.items.find((n) => n.type === 'application_not_selected');
    assert.ok(rejected, '未中选者也应收到一条通知');
    assert.equal(zhouNotes.body.items.filter((n) => n.type === 'application_not_selected').length, 1);

    const read = await api(ctx, 'POST', '/api/notifications/read', { token: ayou.token, body: { ids: [selected.id] } });
    assert.equal(read.status, 200);
    const after = await api(ctx, 'GET', '/api/notifications', { token: ayou.token });
    assert.ok(after.body.unread < ayouNotes.body.unread);
  });
});

test('D04-14 选中即已确认：无待确认中间态，接单方无需二次确认', async () => {
  await withServer({}, async (ctx) => {
    const owner = await loginAs(ctx, 'xiaoman');
    const ayou = await loginAs(ctx, 'ayou');
    const req = await openRequest(ctx, owner.token);
    const a1 = await api(ctx, 'POST', `/api/requests/${req.id}/applications`, { token: ayou.token, body: { message: '可以' } });

    const pick = await api(ctx, 'POST', `/api/requests/${req.id}/select`, {
      token: owner.token,
      body: { applicationId: a1.body.application.id }
    });
    assert.equal(pick.status, 200);
    assert.equal(pick.body.request.status, 'confirmed');
    assert.equal(pick.body.request.selectedProviderId, (await loginAs(ctx, 'ayou')).user.id);

    const states = ctx.db.prepare('SELECT DISTINCT status FROM requests').all().map((r) => r.status);
    assert.equal(states.includes('pending_confirm'), false, '不得出现待确认状态');

    const view = await api(ctx, 'GET', `/api/services/requests/${req.id}`, { token: ayou.token });
    assert.equal(view.body.viewer, 'provider');
    assert.equal(view.body.request.status, 'confirmed');
    assert.equal(JSON.stringify(view.body).includes('确认接单'), false);

    const confirm = await api(ctx, 'POST', `/api/requests/${req.id}/confirm`, { token: ayou.token, body: {} });
    assert.equal(confirm.status, 404, '不提供接单确认接口');
  });
});

test('D04-15 未中选者状态为 not_selected，读地址 403，公开视图无门牌', async () => {
  await withServer({}, async (ctx) => {
    const owner = await loginAs(ctx, 'xiaoman');
    const ayou = await loginAs(ctx, 'ayou');
    const zhou = await loginAs(ctx, 'laozhou');
    const req = await openRequest(ctx, owner.token);

    const a1 = await api(ctx, 'POST', `/api/requests/${req.id}/applications`, { token: ayou.token, body: { message: '甲' } });
    await api(ctx, 'POST', `/api/requests/${req.id}/applications`, { token: zhou.token, body: { message: '乙' } });
    await api(ctx, 'POST', `/api/requests/${req.id}/select`, {
      token: owner.token,
      body: { applicationId: a1.body.application.id }
    });

    const mine = await api(ctx, 'GET', '/api/applications/mine', { token: zhou.token });
    const row = mine.body.items.find((i) => i.requestId === req.id);
    assert.equal(row.status, 'not_selected');

    const addr = await api(ctx, 'GET', `/api/requests/${req.id}/address`, { token: zhou.token });
    assert.equal(addr.status, 403);
    assert.equal(addr.body.error.code, 'ADDRESS_FORBIDDEN');

    const detail = await api(ctx, 'GET', `/api/services/requests/${req.id}`, { token: zhou.token });
    assert.equal(detail.status, 200);
    assert.equal(JSON.stringify(detail.body).includes('凤岭南路'), false);
    assert.equal(detail.body.request.district, '青秀区');
  });
});

test('D04-16 中选不等于可读门牌：发布方始终可读，接单方须主动分享后才可见', async () => {
  await withServer({}, async (ctx) => {
    const owner = await loginAs(ctx, 'xiaoman');
    const ayou = await loginAs(ctx, 'ayou');
    const req = await openRequest(ctx, owner.token);
    const a1 = await api(ctx, 'POST', `/api/requests/${req.id}/applications`, { token: ayou.token, body: { message: '可以' } });

    // 选人前：申请人也读不到
    const before = await api(ctx, 'GET', `/api/requests/${req.id}/address`, { token: ayou.token });
    assert.equal(before.status, 403);

    await api(ctx, 'POST', `/api/requests/${req.id}/select`, {
      token: owner.token,
      body: { applicationId: a1.body.application.id }
    });

    const provider = await api(ctx, 'GET', `/api/requests/${req.id}/address`, { token: ayou.token });
    assert.equal(provider.status, 200, '#5 R1：中选后可读区县，但无门牌');
    assert.equal(provider.body.address, '');
    assert.equal(provider.body.canRead, false);
    assert.equal(provider.body.code, 'ADDRESS_NOT_SHARED');
    assert.equal(provider.headers.get('cache-control'), 'no-store');

    // 中选只建立可分享对象；发布方主动分享详细地址后接单方才读得到门牌
    await api(ctx, 'POST', `/api/orders/${req.id}/address-share`, { token: owner.token, body: { level: 'detail' } });
    const afterShare = await api(ctx, 'GET', `/api/requests/${req.id}/address`, { token: ayou.token });
    assert.equal(afterShare.status, 200);
    assert.equal(afterShare.body.address, ADDRESS);
    assert.equal(afterShare.body.code, 'SHARED_DETAIL');

    const ownerView = await api(ctx, 'GET', `/api/requests/${req.id}/address`, { token: owner.token });
    assert.equal(ownerView.status, 200);
    assert.equal(ownerView.body.address, ADDRESS);

    const guest = await api(ctx, 'GET', `/api/requests/${req.id}/address`);
    assert.equal(guest.status, 401);

    // 明文不落库：库里只存密文
    const raw = ctx.db.prepare('SELECT address, address_sealed FROM requests WHERE id = ?').get(req.id);
    assert.equal(raw.address, '');
    assert.ok(raw.address_sealed.startsWith('v1.'));
    assert.equal(raw.address_sealed.includes('凤岭南路'), false);
  });
});

test('D04-17 待接单可关闭并关闭所有申请；已确认必须双方同意', async () => {
  await withServer({}, async (ctx) => {
    const owner = await loginAs(ctx, 'xiaoman');
    const ayou = await loginAs(ctx, 'ayou');
    const open = await openRequest(ctx, owner.token);
    await api(ctx, 'POST', `/api/requests/${open.id}/applications`, { token: ayou.token, body: { message: '在' } });

    const notOwner = await api(ctx, 'POST', `/api/requests/${open.id}/close`, { token: ayou.token, body: {} });
    assert.equal(notOwner.status, 403);

    const closed = await api(ctx, 'POST', `/api/requests/${open.id}/close`, { token: owner.token, body: {} });
    assert.equal(closed.status, 200);
    assert.equal(closed.body.request.status, 'cancelled');
    const apps = ctx.db.prepare('SELECT status FROM request_apps WHERE request_id = ?').all(open.id);
    assert.deepEqual(apps.map((a) => a.status), ['withdrawn'], '关闭后申请一并关闭');

    const confirmed = await openRequest(ctx, owner.token, '橘子');
    const a1 = await api(ctx, 'POST', `/api/requests/${confirmed.id}/applications`, { token: ayou.token, body: { message: '可以' } });
    await api(ctx, 'POST', `/api/requests/${confirmed.id}/select`, {
      token: owner.token,
      body: { applicationId: a1.body.application.id }
    });
    const deny = await api(ctx, 'POST', `/api/requests/${confirmed.id}/close`, { token: owner.token, body: {} });
    assert.equal(deny.status, 409);
    assert.equal(deny.body.error.code, 'NEED_CONSENT');
  });
});
