'use strict';

/**
 * D02-01～17 验收执行（虚构数据，不依赖微信凭据）
 *
 * 语义对照：《DEV02 产品裁定》Q1–Q8 + 补充条款；入口见 output/prototype/验收索引.md T02/T03。
 * 与 #7 的分工：本单只验计划与订阅状态，不计消息送达。
 */

const test = require('node:test');
const assert = require('node:assert');
const { startServer, api, loginAs } = require('../helpers');

const T0 = Date.parse('2026-12-04T10:00:00+08:00');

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

function seedRequest(ctx, { id, ownerId, petId, species = 'dog', serviceType = '遛狗', dogSize = '中型', leash = '需短牵引', address = '青秀区某小区 3 栋 501' }) {
  ctx.db.prepare(
    `INSERT INTO requests (id, owner_id, pet_id, species, service_type, dog_size, leash_note, address, status, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'open', ?)`
  ).run(id, ownerId, petId, species, serviceType, dogSize, leash, address, new Date(T0).toISOString());
}

function seedApp(ctx, { id, requestId, applicantId, status = 'pending' }) {
  ctx.db.prepare('INSERT INTO request_apps (id, request_id, applicant_id, status, created_at) VALUES (?, ?, ?, ?, ?)')
    .run(id, requestId, applicantId, status, new Date(T0).toISOString());
}

function seedOrder(ctx, { id, ownerId, providerId, petId, status = 'confirmed', terminalAt = null, serviceType = '遛狗', address = '青秀区某小区 3 栋 501' }) {
  ctx.db.prepare(
    `INSERT INTO orders (id, request_id, owner_id, provider_id, pet_id, service_type, address, status, terminal_at, created_at)
     VALUES (?, NULL, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(id, ownerId, providerId, petId, serviceType, address, status, terminalAt, new Date(T0).toISOString());
}

function seedPostRef(ctx, { postId, petId, authorId, body, snapshot }) {
  ctx.db.prepare('INSERT INTO pet_post_refs (post_id, pet_id, author_id, body, snapshot, created_at) VALUES (?, ?, ?, ?, ?, ?)')
    .run(postId, petId, authorId, body, JSON.stringify(snapshot), new Date(T0).toISOString());
}

function seedTicket(ctx, { id, petId, field, assigneeId, purpose = '处理宠物走失工单', status = 'open' }) {
  ctx.db.prepare('INSERT INTO ops_tickets (id, pet_id, assignee_id, field, purpose, status, expires_at, created_at) VALUES (?, ?, ?, ?, ?, ?, NULL, ?)')
    .run(id, petId, assigneeId, field, purpose, status, new Date(T0).toISOString());
}

/* ------------------------------ 用例 ------------------------------ */

test('D02-01 名称长度 1 / 20 / 21 字', async () => {
  await withServer({}, async (ctx) => {
    const { token } = await loginAs(ctx, 'xiaoman');
    for (const name of ['猫', '一'.repeat(20)]) {
      const res = await api(ctx, 'POST', '/api/pets', { token, body: { name, species: 'cat' } });
      assert.equal(res.status, 201, `${name.length} 字应成功`);
    }
    const bad = await api(ctx, 'POST', '/api/pets', { token, body: { name: '一'.repeat(21), species: 'cat' } });
    assert.equal(bad.status, 400);
    assert.equal(bad.body.error.code, 'VALIDATION_FAILED');
    assert.ok(bad.body.error.fields.name, '应定位到 name 字段');
  });
});

test('D02-02 生日未来日期、上海本地年龄、不足 1 月、月末边界', async () => {
  await withServer({}, async (ctx) => {
    const { token } = await loginAs(ctx, 'xiaoman');
    const future = await api(ctx, 'POST', '/api/pets', { token, body: { name: '布丁', birthday: '2026-12-05' } });
    assert.equal(future.status, 400);
    assert.ok(future.body.error.fields.birthday);

    const normal = await api(ctx, 'POST', '/api/pets', { token, body: { name: '橘子', birthday: '2024-03-02' } });
    assert.equal(normal.status, 201);
    assert.equal(normal.body.pet.age.label, '2岁9个月');

    const infant = await api(ctx, 'POST', '/api/pets', { token, body: { name: '奶泡', birthday: '2026-11-20' } });
    assert.equal(infant.body.pet.age.label, '不足1个月');

    const monthEnd = await api(ctx, 'POST', '/api/pets', { token, body: { name: '大熊', birthday: '2024-01-31' } });
    assert.equal(monthEnd.body.pet.age.label, '2岁10个月', '月末生日以当月末日为月界');
  });
});

test('D02-03 体重两位小数直接拒绝、区间边界', async () => {
  await withServer({}, async (ctx) => {
    const { token } = await loginAs(ctx, 'xiaoman');
    for (const kg of [0.01, 500]) {
      const res = await api(ctx, 'POST', '/api/pets', { token, body: { name: '布丁', weightKg: kg } });
      assert.equal(res.status, 201, `${kg} 应在区间内`);
    }
    const over = await api(ctx, 'POST', '/api/pets', { token, body: { name: '布丁', weightKg: 500.01 } });
    assert.equal(over.status, 400);
    assert.ok(over.body.error.fields.weightKg);
    const three = await api(ctx, 'POST', '/api/pets', { token, body: { name: '布丁', weightKg: 12.345 } });
    assert.equal(three.status, 400);
    assert.match(three.body.error.fields.weightKg, /两位小数/);
  });
});

test('D02-04 多宠用药不串档', async () => {
  await withServer({}, async (ctx) => {
    const { token } = await loginAs(ctx, 'xiaoman');
    const buding = (await api(ctx, 'POST', '/api/pets', { token, body: { name: '布丁' } })).body.pet;
    const juzi = (await api(ctx, 'POST', '/api/pets', { token, body: { name: '橘子' } })).body.pet;

    const med = await api(ctx, 'POST', `/api/pets/${buding.id}/meds`, { token, body: { name: '泼尼松 5mg' } });
    assert.equal(med.status, 201);
    assert.equal(med.body.petId, buding.id, '写入必须绑定当前宠物');

    const juziMeds = await api(ctx, 'GET', `/api/pets/${juzi.id}/health`, { token });
    assert.equal(juziMeds.body.meds.length, 0, '切到橘子不应看到布丁的用药');

    const back = await api(ctx, 'GET', `/api/pets/${buding.id}/health`, { token });
    assert.equal(back.body.meds.length, 1);
    assert.equal(back.body.meds[0].pet_id, buding.id);
  });
});

test('D02-05 版本冲突 409、保存绑定当前宠物、返回 petId 供慢网过滤', async () => {
  await withServer({}, async (ctx) => {
    const { token } = await loginAs(ctx, 'xiaoman');
    const buding = (await api(ctx, 'POST', '/api/pets', { token, body: { name: '布丁' } })).body.pet;
    const juzi = (await api(ctx, 'POST', '/api/pets', { token, body: { name: '橘子' } })).body.pet;

    const first = await api(ctx, 'PATCH', `/api/pets/${buding.id}`, { token, body: { version: buding.version, breed: '英短' } });
    assert.equal(first.status, 200);
    assert.equal(first.body.pet.id, buding.id);
    assert.equal(first.body.pet.version, buding.version + 1);

    const stale = await api(ctx, 'PATCH', `/api/pets/${buding.id}`, { token, body: { version: buding.version, breed: '美短' } });
    assert.equal(stale.status, 409);
    assert.equal(stale.body.error.code, 'VERSION_CONFLICT');
    assert.equal(stale.body.error.fields.currentVersion, buding.version + 1, '返回可对照的当前版本');
    assert.equal(stale.body.error.fields.current.breed, '英短', '不自动覆盖，返回服务端现值');

    const afterRefresh = await api(ctx, 'PATCH', `/api/pets/${buding.id}`, { token, body: { version: stale.body.error.fields.currentVersion, breed: '美短' } });
    assert.equal(afterRefresh.status, 200, '刷新对照后允许重新提交');

    const crossPet = await api(ctx, 'PATCH', `/api/pets/${juzi.id}`, { token, body: { version: juzi.version, name: '橘子改名' } });
    assert.equal(crossPet.status, 200);
    assert.equal(crossPet.body.pet.id, juzi.id, '写入必须落在请求的宠物上');

    const budingAfter = await api(ctx, 'GET', `/api/pets/${buding.id}`, { token });
    assert.equal(budingAfter.body.pet.name, '布丁', '另一只宠物不被打扰');
    assert.equal(budingAfter.body.pet.version, 3, '版本不被串改');
  });
});

test('D02-06 只填下次计划、上次/下次分列、过去日期拦截', async () => {
  await withServer({}, async (ctx) => {
    const { token } = await loginAs(ctx, 'xiaoman');
    const pet = (await api(ctx, 'POST', '/api/pets', { token, body: { name: '布丁' } })).body.pet;

    const onlyNext = await api(ctx, 'PATCH', `/api/pets/${pet.id}/health`, { token, body: { nextVaccineAt: '2027-05-20' } });
    assert.equal(onlyNext.status, 200, '允许只填下次计划');
    assert.equal(onlyNext.body.health.nextVaccineAt, '2027-05-20');
    assert.equal(onlyNext.body.health.lastVaccineAt, null, '两段分列，不互相填充');

    const both = await api(ctx, 'PATCH', `/api/pets/${pet.id}/health`, { token, body: { lastVaccineAt: '2026-05-20' } });
    assert.equal(both.status, 200);
    assert.equal(both.body.health.lastVaccineAt, '2026-05-20');
    assert.equal(both.body.health.nextVaccineAt, '2027-05-20');

    const past = await api(ctx, 'PATCH', `/api/pets/${pet.id}/health`, { token, body: { nextVaccineAt: '2026-12-03' } });
    assert.equal(past.status, 400);
    assert.ok(past.body.error.fields.nextVaccineAt);
  });
});

test('D02-07 有关联只能归档；草稿引用不计入关联；归档后进已归档列表', async () => {
  await withServer({}, async (ctx) => {
    const { token, user } = await loginAs(ctx, 'xiaoman');
    const daxiong = (await api(ctx, 'POST', '/api/pets', { token, body: { name: '大熊' } })).body.pet;

    for (let i = 1; i <= 5; i += 1) {
      seedOrder(ctx, { id: `o_big_${i}`, ownerId: user.id, providerId: null, petId: daxiong.id, status: 'completed', terminalAt: new Date(T0).toISOString() });
    }
    ctx.db.prepare('INSERT INTO drafts (id, owner_id, pet_id, body, updated_at) VALUES (?, ?, ?, ?, ?)')
      .run('d_1', user.id, daxiong.id, '草稿正文', new Date(T0).toISOString());

    const del = await api(ctx, 'DELETE', `/api/pets/${daxiong.id}`, { token });
    assert.equal(del.status, 409);
    assert.equal(del.body.error.code, 'PET_LINKED');
    assert.equal(del.body.error.fields.links.orders, 5);

    const archived = await api(ctx, 'POST', `/api/pets/${daxiong.id}/archive`, { token });
    assert.equal(archived.status, 200);
    assert.equal(archived.body.pet.state, 'archived');

    const list = await api(ctx, 'GET', '/api/pets?state=archived', { token });
    assert.equal(list.body.items.length, 1);

    // 只有草稿引用的档案：关联为 0，可删
    const draftOnly = (await api(ctx, 'POST', '/api/pets', { token, body: { name: '小米' } })).body.pet;
    ctx.db.prepare('INSERT INTO drafts (id, owner_id, pet_id, body, updated_at) VALUES (?, ?, ?, ?, ?)')
      .run('d_2', user.id, draftOnly.id, '草稿正文', new Date(T0).toISOString());
    const info = await api(ctx, 'GET', `/api/pets/${draftOnly.id}`, { token });
    assert.equal(info.body.links.linked, false, '草稿不计入关联');
  });
});

test('D02-08 无关联可删除、前台不可恢复、草稿引用清空', async () => {
  await withServer({}, async (ctx) => {
    const { token, user } = await loginAs(ctx, 'xiaoman');
    const juzi = (await api(ctx, 'POST', '/api/pets', { token, body: { name: '橘子' } })).body.pet;
    ctx.db.prepare('INSERT INTO drafts (id, owner_id, pet_id, body, updated_at) VALUES (?, ?, ?, ?, ?)')
      .run('d_juzi', user.id, juzi.id, '带宠物引用的草稿', new Date(T0).toISOString());

    const del = await api(ctx, 'DELETE', `/api/pets/${juzi.id}`, { token });
    assert.equal(del.status, 200);
    assert.equal(del.body.draftsCleared, true);

    const again = await api(ctx, 'GET', `/api/pets/${juzi.id}`, { token });
    assert.equal(again.status, 404, '删除后前台不可恢复');

    const draft = ctx.db.prepare('SELECT * FROM drafts WHERE id = ?').get('d_juzi');
    assert.equal(draft.pet_id, null, '草稿引用被清空');
    assert.equal(draft.body, '带宠物引用的草稿', '草稿正文保留');
  });
});

test('D02-09 历史快照不随改名改头像重写；历史单不含健康卡', async () => {
  await withServer({}, async (ctx) => {
    const { token, user } = await loginAs(ctx, 'xiaoman');
    const active = (await api(ctx, 'POST', '/api/pets', { token, body: { name: '布丁', species: 'cat', breed: '英短', sex: 'female', visibility: 'community' } })).body.pet;
    const archived = (await api(ctx, 'POST', '/api/pets', { token, body: { name: '小米' } })).body.pet;
    await api(ctx, 'POST', `/api/pets/${archived.id}/archive`, { token });

    seedPostRef(ctx, {
      postId: 'po_old', petId: archived.id, authorId: user.id, body: '小米第一次去公园',
      snapshot: { name: '小米', species: 'dog', breed: '柯基', sex: 'male', avatarUrl: '/uploads/old.png' }
    });
    seedPostRef(ctx, {
      postId: 'po_new', petId: active.id, authorId: user.id, body: '布丁晒太阳',
      snapshot: { name: '布丁', species: 'cat', breed: '英短', sex: 'female', avatarUrl: '' }
    });
    seedOrder(ctx, { id: 'o_old', ownerId: user.id, providerId: null, petId: archived.id, status: 'cancelled', terminalAt: new Date(T0).toISOString() });

    const oldPost = await api(ctx, 'GET', '/api/community/posts/po_old/pet-card');
    assert.equal(oldPost.body.body, '小米第一次去公园', '正文保留');
    assert.equal(oldPost.body.card.hidden, true);
    assert.equal(oldPost.body.card.label, '宠物资料已隐藏');
    assert.equal(oldPost.body.card.avatarUrl, undefined, '不返回旧头像 URL');

    await api(ctx, 'PATCH', `/api/pets/${active.id}`, { token, body: { version: active.version, name: '布丁丁' } });

    const newPost = await api(ctx, 'GET', '/api/community/posts/po_new/pet-card');
    assert.equal(newPost.body.snapshot.name, '布丁', '快照不随改名重写');
    assert.equal(newPost.body.card.name, '布丁丁', '当前卡按最新档案展示');

    const order = await api(ctx, 'GET', '/api/orders/o_old/summary', { token });
    assert.equal(order.status, 200);
    assert.equal(order.body.order.status, 'cancelled');
    const asText = JSON.stringify(order.body);
    for (const key of ['weightKg', 'allergyHistory', 'medicalHistory', 'nextVaccineAt']) {
      assert.equal(asText.includes(key), false, `历史单不含 ${key}`);
    }
  });
});

test('D02-10 转私密后卡片消失、关闭展示提示剩余授权并可立即撤回', async () => {
  await withServer({}, async (ctx) => {
    const { token, user } = await loginAs(ctx, 'xiaoman');
    const ayou = await loginAs(ctx, 'ayou');
    const buding = (await api(ctx, 'POST', '/api/pets', { token, body: { name: '布丁', visibility: 'community' } })).body.pet;
    seedPostRef(ctx, { postId: 'po_1', petId: buding.id, authorId: user.id, body: '布丁晒太阳', snapshot: { name: '布丁' } });
    seedOrder(ctx, { id: 'o_active', ownerId: user.id, providerId: ayou.user.id, petId: buding.id, status: 'confirmed' });
    await api(ctx, 'POST', '/api/orders/o_active/care-summary', {
      token, body: { allergies: '鸡肉过敏', flags: { allergies: true }, confirmed: true }
    });

    const before = await api(ctx, 'GET', '/api/community/posts/po_1/pet-card');
    assert.equal(before.body.card.hidden, false);

    const close = await api(ctx, 'POST', `/api/pets/${buding.id}/visibility`, { token, body: { visibility: 'private' } });
    assert.equal(close.status, 200);
    assert.equal(close.body.activeGrants.length, 1, '提示仍有生效授权');
    assert.equal(close.body.canRevokeNow, true);

    const after = await api(ctx, 'GET', '/api/community/posts/po_1/pet-card');
    assert.equal(after.body.card.hidden, true);
    assert.equal(after.body.card.avatarUrl, undefined);

    const revoke = await api(ctx, 'POST', '/api/orders/o_active/care-summary/revoke', { token });
    assert.equal(revoke.status, 200);
    const denied = await api(ctx, 'GET', '/api/orders/o_active/care-summary', { token: ayou.token });
    assert.equal(denied.status, 403);
    assert.equal(denied.body.error.code, 'GRANT_REVOKED');
  });
});

test('D02-11 公开卡仅固定四项 + 1 张头像，无相册', async () => {
  await withServer({}, async (ctx) => {
    const { token, user } = await loginAs(ctx, 'xiaoman');
    const pet = (await api(ctx, 'POST', '/api/pets', { token, body: { name: '布丁', species: 'cat', breed: '英短', sex: 'female', visibility: 'community' } })).body.pet;
    seedPostRef(ctx, { postId: 'po_pub', petId: pet.id, authorId: user.id, body: '晒太阳', snapshot: { name: '布丁' } });

    const card = await api(ctx, 'GET', '/api/community/posts/po_pub/pet-card');
    assert.deepEqual(Object.keys(card.body.card).sort(), ['avatarUrl', 'breed', 'hidden', 'name', 'sex', 'species']);
    assert.equal(card.body.card.avatarUrl, '/assets/pet-default.png', '无头像用默认图');
    assert.equal('album' in card.body.card, false);
    assert.equal('birthday' in card.body.card, false, '公开卡不含年龄');
  });
});

test('D02-12 未中选申请人可见服务口径，不见年龄体重健康与地址', async () => {
  await withServer({}, async (ctx) => {
    const { token, user } = await loginAs(ctx, 'xiaoman');
    const zhou = await loginAs(ctx, 'laozhou');
    const pet = (await api(ctx, 'POST', '/api/pets', { token, body: { name: '布丁', species: 'dog', birthday: '2023-01-10', weightKg: 12.5 } })).body.pet;
    seedRequest(ctx, { id: 'r_2', ownerId: user.id, petId: pet.id });
    seedApp(ctx, { id: 'ap_2', requestId: 'r_2', applicantId: zhou.user.id, status: 'not_selected' });

    const view = await api(ctx, 'GET', '/api/requests/r_2', { token: zhou.token });
    assert.equal(view.status, 200);
    assert.equal(view.body.request.species, 'dog');
    assert.equal(view.body.request.serviceType, '遛狗');
    assert.equal(view.body.request.dogSize, '中型');
    assert.equal(view.body.request.leashNote, '需短牵引');
    const text = JSON.stringify(view.body);
    for (const key of ['birthday', 'weightKg', 'allergyHistory', 'address', 'nextVaccineAt']) {
      assert.equal(text.includes(key), false, `未中选者不可见 ${key}`);
    }

    const outsider = await loginAs(ctx, 'stranger');
    const denied = await api(ctx, 'GET', '/api/requests/r_2', { token: outsider.token });
    assert.equal(denied.status, 403);
  });
});

test('D02-13 照护摘要只返回勾选项、未填显示未提供、不含病史与体重', async () => {
  await withServer({}, async (ctx) => {
    const { token, user } = await loginAs(ctx, 'xiaoman');
    const ayou = await loginAs(ctx, 'ayou');
    const pet = (await api(ctx, 'POST', '/api/pets', { token, body: { name: '布丁', weightKg: 4.2 } })).body.pet;
    await api(ctx, 'PATCH', `/api/pets/${pet.id}/health`, {
      token, body: { allergyHistory: '曾对海鲜轻度呕吐', medicalHistory: '2024 年绝育', nextVaccineAt: '2027-05-20' }
    });
    seedOrder(ctx, { id: 'r_4', ownerId: user.id, providerId: ayou.user.id, petId: pet.id, status: 'confirmed' });

    const put = await api(ctx, 'POST', '/api/orders/r_4/care-summary', {
      token,
      body: { allergies: '鸡肉过敏，请只喂自备粮', limits: '', meds: '', flags: { allergies: true }, confirmed: true }
    });
    assert.equal(put.status, 200);

    const view = await api(ctx, 'GET', '/api/orders/r_4/care-summary', { token: ayou.token });
    assert.equal(view.status, 200);
    assert.equal(view.body.summary.fields.allergies.text, '鸡肉过敏，请只喂自备粮');
    assert.equal(view.body.summary.fields.limits.text, '未提供');
    assert.equal(view.body.summary.fields.meds.text, '未提供');

    const text = JSON.stringify(view.body);
    for (const key of ['weightKg', 'nextVaccineAt', 'medicalHistory', '海鲜']) {
      assert.equal(text.includes(key), false, `摘要不含 ${key}`);
    }
    assert.equal(view.headers.get('cache-control'), 'no-store', '不得持久缓存');

    const noConfirm = await api(ctx, 'POST', '/api/orders/r_4/care-summary', {
      token, body: { allergies: '改内容', flags: { allergies: true } }
    });
    assert.equal(noConfirm.status, 400, '修改需主人再次确认');
    assert.ok(noConfirm.body.error.fields.confirmed);
  });
});

test('D02-14 撤销后立即 403 GRANT_REVOKED 且不缓存旧摘要', async () => {
  await withServer({}, async (ctx) => {
    const { token, user } = await loginAs(ctx, 'xiaoman');
    const ayou = await loginAs(ctx, 'ayou');
    const pet = (await api(ctx, 'POST', '/api/pets', { token, body: { name: '布丁' } })).body.pet;
    seedOrder(ctx, { id: 'o_rev', ownerId: user.id, providerId: ayou.user.id, petId: pet.id });
    await api(ctx, 'POST', '/api/orders/o_rev/care-summary', { token, body: { meds: '每日一次护肝片', flags: { meds: true }, confirmed: true } });

    const ok = await api(ctx, 'GET', '/api/orders/o_rev/care-summary', { token: ayou.token });
    assert.equal(ok.status, 200);

    const revoke = await api(ctx, 'POST', '/api/orders/o_rev/care-summary/revoke', { token });
    assert.equal(revoke.status, 200);
    assert.match(revoke.body.notice, /后续不可查看，已读信息无法收回/);

    for (let i = 0; i < 2; i += 1) {
      const denied = await api(ctx, 'GET', '/api/orders/o_rev/care-summary', { token: ayou.token });
      assert.equal(denied.status, 403);
      assert.equal(denied.body.error.code, 'GRANT_REVOKED');
      assert.equal(JSON.stringify(denied.body).includes('护肝片'), false, '响应体不得回带旧内容');
    }
  });
});

test('D02-15 终态 +24h 到点失效；未授权与过期分离；非参与者统一无权', async () => {
  await withServer({}, async (ctx) => {
    const { token, user } = await loginAs(ctx, 'xiaoman');
    const ayou = await loginAs(ctx, 'ayou');
    const zhou = await loginAs(ctx, 'laozhou');
    const pet = (await api(ctx, 'POST', '/api/pets', { token, body: { name: '布丁' } })).body.pet;

    const terminal = new Date(T0 - 25 * 3600 * 1000).toISOString();
    seedOrder(ctx, { id: 'o_done', ownerId: user.id, providerId: ayou.user.id, petId: pet.id, status: 'completed', terminalAt: terminal });
    await api(ctx, 'POST', '/api/orders/o_done/care-summary', { token, body: { allergies: '牛奶不耐受', flags: { allergies: true }, confirmed: true } });

    const expired = await api(ctx, 'GET', '/api/orders/o_done/care-summary', { token: ayou.token });
    assert.equal(expired.status, 403);
    assert.equal(expired.body.error.code, 'GRANT_EXPIRED');

    seedOrder(ctx, { id: 'o_nogrant', ownerId: user.id, providerId: ayou.user.id, petId: pet.id });
    const required = await api(ctx, 'GET', '/api/orders/o_nogrant/care-summary', { token: ayou.token });
    assert.equal(required.status, 403);
    assert.equal(required.body.error.code, 'GRANT_REQUIRED');

    const outsider = await api(ctx, 'GET', '/api/orders/o_done/care-summary', { token: zhou.token });
    assert.equal(outsider.status, 403);
    assert.equal(outsider.body.error.code, 'FORBIDDEN');
    assert.equal(outsider.body.error.message, '无法访问该内容', '不暴露授权是否存在');
  });
});

test('D02-16 运营不得整档浏览；按工单字段可读；审计不记正文；未签核不开放', async () => {
  await withServer({}, async (ctx) => {
    const { token, user } = await loginAs(ctx, 'xiaoman');
    const ops = await loginAs(ctx, 'ops_li');
    const pet = (await api(ctx, 'POST', '/api/pets', { token, body: { name: '布丁' } })).body.pet;
    await api(ctx, 'PATCH', `/api/pets/${pet.id}/health`, { token, body: { allergyHistory: '鸡肉过敏，只喂自备粮' } });
    seedTicket(ctx, { id: 'tk_1', petId: pet.id, field: 'allergy_history', assigneeId: ops.user.id });

    const closed = await api(ctx, 'GET', `/api/ops/pets/${pet.id}`, { token: ops.token });
    assert.equal(closed.status, 403);
    assert.equal(closed.body.error.code, 'OPS_BULK_FORBIDDEN');

    const notOpen = await api(ctx, 'GET', `/api/ops/pets/${pet.id}/field?field=allergy_history&ticketId=tk_1`, { token: ops.token });
    assert.equal(notOpen.status, 403);
    assert.equal(notOpen.body.error.code, 'OPS_NOT_OPEN', '未签核环境不开放敏感访问');
  });

  await withServer({ opsSensitiveAccess: true }, async (ctx) => {
    const { token, user } = await loginAs(ctx, 'xiaoman');
    const ops = await loginAs(ctx, 'ops_li');
    const pet = (await api(ctx, 'POST', '/api/pets', { token, body: { name: '布丁' } })).body.pet;
    await api(ctx, 'PATCH', `/api/pets/${pet.id}/health`, { token, body: { allergyHistory: '鸡肉过敏，只喂自备粮' } });
    seedTicket(ctx, { id: 'tk_1', petId: pet.id, field: 'allergy_history', assigneeId: ops.user.id });

    const ok = await api(ctx, 'GET', `/api/ops/pets/${pet.id}/field?field=allergy_history&ticketId=tk_1&reason=核实走失喂食禁忌`, { token: ops.token });
    assert.equal(ok.status, 200);
    assert.equal(ok.body.value, '鸡肉过敏，只喂自备粮');
    assert.equal(ok.body.auditLogged, true);

    const audit = ctx.db.prepare('SELECT * FROM ops_audit').all();
    assert.equal(audit.length, 1);
    assert.equal(audit[0].field, 'allergy_history');
    assert.equal(audit[0].ticket_id, 'tk_1');
    assert.equal(audit[0].purpose, '处理宠物走失工单');
    assert.equal(JSON.stringify(audit[0]).includes('鸡肉'), false, '审计不记正文');

    const otherField = await api(ctx, 'GET', `/api/ops/pets/${pet.id}/field?field=next_vaccine_at&ticketId=tk_1`, { token: ops.token });
    assert.equal(otherField.status, 403);
    assert.equal(otherField.body.error.code, 'FIELD_NOT_GRANTED');
  });
});

test('D02-17 在养 20 只上限，归档不计额度', async () => {
  await withServer({}, async (ctx) => {
    const { token } = await loginAs(ctx, 'xiaoman');
    for (let i = 0; i < 19; i += 1) {
      const res = await api(ctx, 'POST', '/api/pets', { token, body: { name: `在养${i}` } });
      assert.equal(res.status, 201);
    }
    for (let i = 0; i < 3; i += 1) {
      const res = await api(ctx, 'POST', '/api/pets', { token, body: { name: `归档${i}` } });
      await api(ctx, 'POST', `/api/pets/${res.body.pet.id}/archive`, { token });
    }

    const twentieth = await api(ctx, 'POST', '/api/pets', { token, body: { name: '第二十只' } });
    assert.equal(twentieth.status, 201);
    assert.equal(twentieth.body.activeCount, 20);

    const extra = await api(ctx, 'POST', '/api/pets', { token, body: { name: '超限' } });
    assert.equal(extra.status, 409);
    assert.equal(extra.body.error.code, 'PET_LIMIT_REACHED');

    const list = await api(ctx, 'GET', '/api/pets', { token });
    assert.equal(list.body.items.length, 20, '归档 3 只不占额度');
  });
});
