'use strict';

/**
 * DEV04 页面级行为：筛选切换时旧响应不得覆盖新结果（#2 的 R1 教训）。
 * 只覆盖业务行为；布局与控件外观仍需开发者工具或真机验证。
 */

const test = require('node:test');
const assert = require('node:assert');
const { createHarness, flush } = require('./harness');

const ALL = { statusCode: 200, data: { items: [{ id: 'rq_all', serviceLabel: '遛狗' }], nextCursor: null } };
const FEED = { statusCode: 200, data: { items: [{ id: 'rq_feed', serviceLabel: '上门喂食' }], nextCursor: null } };

test('D04-C1 切筛选后，先发后到的旧响应不覆盖当前结果', async () => {
  const h = createHarness({
    user: { id: 'u1' },
    routes: {
      'GET /api/services/requests?limit=20': () => ({ hold: true }),
      'GET /api/services/requests?limit=20&type=cat_feeding': () => ({ hold: true })
    }
  });
  const page = h.load('pages/services/index.js');
  page.onShow();
  page.onType({ detail: { value: '2' } });
  assert.equal(page.data.typeIndex, 2);

  await h.release('type=cat_feeding', FEED);
  await h.release('limit=20', ALL);
  await flush();

  assert.equal(page.data.items.length, 1);
  assert.equal(page.data.items[0].id, 'rq_feed', '旧响应不得把「全部」结果盖回来');
  assert.equal(page.data.loading, false);
});

test('D04-C2 未登录点发布先去登录，不直接进表单', async () => {
  const h = createHarness({ user: null, routes: {} });
  const page = h.load('pages/services/index.js');
  page.goPublish();
  assert.equal(h.calls.navigateTo.length, 1);
  assert.ok(h.calls.navigateTo[0].startsWith('/pages/login/index'));
});
