'use strict';

/**
 * DEV07 消息中心与提醒授权：只覆盖业务行为（请求、状态、跳转），
 * 视觉与 375px 布局见 docs/screenshots。
 *
 * 文案、分类、跳转路径全部由服务端给出，页面不硬编码；用例按此断言。
 */

const test = require('node:test');
const assert = require('node:assert');
const { createHarness, flush } = require('./harness');

function listPayload(over = {}) {
  return {
    statusCode: 200,
    data: {
      items: [
        {
          id: 'n1',
          type: 'application_selected',
          category: 'order',
          title: '你被选中了',
          body: '发布方选择了你，请到订单详情查看服务安排。',
          link: '/pages/order-detail/index?id=o1',
          relatedType: 'order',
          relatedId: 'o1',
          payload: { orderId: 'o1' },
          readAt: null,
          createdAt: '2026-12-05T01:00:00.000Z'
        },
        {
          id: 'n2',
          type: 'reminder_vaccine',
          category: 'reminder',
          title: '疫苗计划临近',
          body: '宠物的疫苗计划日期临近，可在健康档案查看或修改日期。',
          link: '/pages/pet-edit/index?id=p1',
          relatedType: 'pet',
          relatedId: 'p1',
          payload: { petId: 'p1' },
          readAt: '2026-12-04T02:00:00.000Z',
          createdAt: '2026-12-04T01:00:00.000Z'
        }
      ],
      unread: 1,
      unreadByCategory: { all: 1, order: 1, interaction: 0, reminder: 0 },
      nextBefore: null,
      category: 'all',
      ...over
    }
  };
}

test('D07-C1 消息中心：服务端文案与跳转、未读标记、分类角标', async () => {
  const h = createHarness({
    user: { id: 'u1' },
    routes: { 'GET /api/notifications?category=all&limit=20': listPayload() }
  });
  const page = h.load('pages/messages/index.js', {});
  page.onShow();
  await flush(6);

  assert.equal(page.data.loading, false);
  assert.equal(page.data.items.length, 2);
  assert.equal(page.data.items[0].title, '你被选中了');
  assert.equal(page.data.items[0].unread, true);
  assert.equal(page.data.items[1].unread, false);
  assert.equal(page.data.items[1].timeText, '12月4日 09:00');
  assert.equal(page.data.unread, 1);
  assert.equal(page.data.tabs.find((t) => t.key === 'order').unread, 1);
  assert.equal(page.data.hasMore, false);
});

test('D07-C2 点击消息：先本地标已读再跳服务端给的路径，并上报 ids', async () => {
  const h = createHarness({
    user: { id: 'u1' },
    routes: {
      'GET /api/notifications?category=all&limit=20': listPayload(),
      'POST /api/notifications/read': { statusCode: 200, data: { ok: true, unread: 0 } }
    }
  });
  const page = h.load('pages/messages/index.js', {});
  page.onShow();
  await flush(6);

  page.onOpen({ currentTarget: { dataset: { index: 0 } } });
  await flush(4);

  assert.equal(h.calls.navigateTo[0], '/pages/order-detail/index?id=o1');
  const post = h.calls.request.find((c) => c.method === 'POST');
  assert.deepEqual(post.data, { ids: ['n1'] });
  assert.equal(page.data.items[0].unread, false);
  assert.equal(page.data.unread, 0);

  // 已读的条目再点一次不重复上报
  const before = h.calls.request.filter((c) => c.method === 'POST').length;
  page.onOpen({ currentTarget: { dataset: { index: 0 } } });
  await flush(4);
  assert.equal(h.calls.request.filter((c) => c.method === 'POST').length, before);
});

test('D07-C3 全部已读：一次请求清空未读，角标归零', async () => {
  const h = createHarness({
    user: { id: 'u1' },
    routes: {
      'GET /api/notifications?category=all&limit=20': listPayload(),
      'POST /api/notifications/read': { statusCode: 200, data: { ok: true, unread: 0 } }
    }
  });
  const page = h.load('pages/messages/index.js', {});
  page.onShow();
  await flush(6);

  page.onReadAll();
  await flush(4);

  const post = h.calls.request.find((c) => c.method === 'POST');
  assert.deepEqual(post.data, { ids: [] });
  assert.equal(page.data.unread, 0);
  assert.ok(page.data.items.every((it) => it.unread === false));
  assert.ok(page.data.tabs.every((t) => t.unread === 0));
});

test('D07-C4 切分类：请求带 category，旧列表清空后按新分类重取', async () => {
  const h = createHarness({
    user: { id: 'u1' },
    routes: {
      'GET /api/notifications?category=all&limit=20': listPayload(),
      'GET /api/notifications?category=reminder&limit=20': listPayload({
        items: [
          {
            id: 'n2',
            type: 'reminder_vaccine',
            category: 'reminder',
            title: '疫苗计划临近',
            body: '宠物的疫苗计划日期临近，可在健康档案查看或修改日期。',
            link: '/pages/pet-edit/index?id=p1',
            readAt: null,
            createdAt: '2026-12-04T01:00:00.000Z'
          }
        ],
        unread: 1,
        unreadByCategory: { all: 1, order: 0, interaction: 0, reminder: 1 },
        category: 'reminder'
      })
    }
  });
  const page = h.load('pages/messages/index.js', {});
  page.onShow();
  await flush(6);

  page.onTab({ currentTarget: { dataset: { key: 'reminder' } } });
  await flush(6);

  assert.equal(page.data.tab, 'reminder');
  assert.equal(page.data.items.length, 1);
  assert.equal(page.data.items[0].category, 'reminder');
  assert.ok(h.calls.request.some((c) => c.path === '/api/notifications?category=reminder&limit=20'));
});

test('D07-C5 未登录：不请求消息接口，给出登录入口', async () => {
  const h = createHarness({ user: null, routes: {} });
  const page = h.load('pages/messages/index.js', {});
  page.onShow();
  await flush(4);

  assert.equal(page.data.guest, true);
  assert.equal(page.data.loading, false);
  assert.equal(h.calls.request.length, 0);
});

test('D07-C6 我的页：消息入口带未读角标，未读数来自消息接口', async () => {
  const h = createHarness({
    user: { id: 'u1', nickname: '小满', avatarUrl: '', joinedAt: '2026-11-01T02:00:00.000Z', profileCompleted: true },
    routes: { 'GET /api/notifications?limit=1': listPayload({ items: [], unread: 3 }) }
  });
  const page = h.load('pages/me/index.js', {});
  page.onShow();
  await flush(6);

  assert.equal(page.data.msgUnread, 3);
  page.goMessages();
  assert.equal(h.calls.navigateTo[0], '/pages/messages/index');
});

test('D07-C7 健康计划：选日期即提交健康接口，失败回拉服务端日期', async () => {
  const pet = {
    statusCode: 200,
    data: { pet: { id: 'p1', name: '布丁', species: 'dog', sex: 'female', visibility: 'private', version: 2 } }
  };
  const health = {
    statusCode: 200,
    data: { health: { petId: 'p1', nextVaccineAt: '', nextDewormAt: '', version: 4 }, meds: [] }
  };
  const h = createHarness({
    user: { id: 'u1' },
    routes: {
      'GET /api/pets/p1': pet,
      'GET /api/pets/p1/health': health,
      'GET /api/subscriptions': { statusCode: 200, data: { items: [], mode: 'mock' } },
      'PATCH /api/pets/p1/health': { statusCode: 200, data: { health: { petId: 'p1', nextVaccineAt: '2026-12-20', nextDewormAt: '', version: 5 } } }
    }
  });
  const page = h.load('pages/pet-edit/index.js', { id: 'p1' });
  await flush(6);

  assert.equal(page.data.healthVersion, 4);
  page.onVaccineDate({ detail: { value: '2026-12-20' } });
  await flush(6);

  const patch = h.calls.request.find((c) => c.method === 'PATCH');
  assert.equal(patch.path, '/api/pets/p1/health');
  assert.deepEqual(patch.data, { version: 4, nextVaccineAt: '2026-12-20' });
  assert.equal(page.data.healthVersion, 5);

  // 清除日期：提交 null，表示取消后续提醒
  page.onClearDate({ currentTarget: { dataset: { kind: 'vaccine' } } });
  await flush(6);
  const last = h.calls.request.filter((c) => c.method === 'PATCH').pop();
  assert.deepEqual(last.data, { version: 5, nextVaccineAt: null });
});

test('D07-C8 订阅授权：模板已配置时调微信授权并记录配额；未配置时不伪造授权', async () => {
  const h = createHarness({
    user: { id: 'u1' },
    routes: {
      'GET /api/pets/p1': { statusCode: 200, data: { pet: { id: 'p1', name: '布丁', species: 'dog', sex: 'female', visibility: 'private', version: 1 } } },
      'GET /api/pets/p1/health': { statusCode: 200, data: { health: { petId: 'p1', version: 1 }, meds: [] } },
      'GET /api/subscriptions': { statusCode: 200, data: { items: [], mode: 'mock' } },
      'POST /api/subscriptions/grant': { statusCode: 200, data: { ok: true, templateKey: 'health_reminder', status: 'accepted', quota: 1 } }
    }
  });
  h.app.globalData.subscribeTmplIds = ['tmpl_health'];
  const page = h.load('pages/pet-edit/index.js', { id: 'p1' });
  await flush(6);

  page.onSubscribe();
  await flush(8);

  assert.deepEqual(h.calls.subscribe[0], ['tmpl_health']);
  const post = h.calls.request.find((c) => c.method === 'POST');
  assert.equal(post.path, '/api/subscriptions/grant');
  assert.equal(post.data.templateKey, 'health_reminder');
  assert.equal(post.data.result, 'accept');
  assert.equal(page.data.subscribeText, '已开启 · 剩 1 次');

  // 用户拒绝：记录 reject，不产生配额，界面回到未开启
  const rejected = createHarness({
    user: { id: 'u1' },
    subscribeAnswer: 'reject',
    routes: {
      'GET /api/pets/p1': { statusCode: 200, data: { pet: { id: 'p1', name: '布丁', species: 'dog', sex: 'female', visibility: 'private', version: 1 } } },
      'GET /api/pets/p1/health': { statusCode: 200, data: { health: { petId: 'p1', version: 1 }, meds: [] } },
      'GET /api/subscriptions': { statusCode: 200, data: { items: [], mode: 'mock' } },
      'POST /api/subscriptions/grant': { statusCode: 200, data: { ok: true, templateKey: 'health_reminder', status: 'rejected', quota: 0 } }
    }
  });
  rejected.app.globalData.subscribeTmplIds = ['tmpl_health'];
  const rejectedPage = rejected.load('pages/pet-edit/index.js', { id: 'p1' });
  await flush(6);
  rejectedPage.onSubscribe();
  await flush(8);
  assert.equal(rejected.calls.request.find((c) => c.method === 'POST').data.result, 'reject');
  assert.equal(rejectedPage.data.subscribeText, '开启提醒');

  // 模板未配置：不调微信授权，不发授权记录，只提示站内消息
  const bare = createHarness({
    user: { id: 'u1' },
    routes: {
      'GET /api/pets/p1': { statusCode: 200, data: { pet: { id: 'p1', name: '布丁', species: 'dog', sex: 'female', visibility: 'private', version: 1 } } },
      'GET /api/pets/p1/health': { statusCode: 200, data: { health: { petId: 'p1', version: 1 }, meds: [] } },
      'GET /api/subscriptions': { statusCode: 200, data: { items: [], mode: 'mock' } }
    }
  });
  const barePage = bare.load('pages/pet-edit/index.js', { id: 'p1' });
  await flush(6);
  barePage.onSubscribe();
  await flush(6);
  assert.equal(bare.calls.subscribe.length, 0);
  assert.equal(bare.calls.request.filter((c) => c.method === 'POST').length, 0);
  assert.ok(bare.calls.toast.includes('当前只发送站内消息'));
});
