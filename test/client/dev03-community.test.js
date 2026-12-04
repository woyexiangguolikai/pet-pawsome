'use strict';

/**
 * DEV03 页面级行为：切换推荐/关注时旧响应不得覆盖新结果；未登录互动先去登录。
 */

const test = require('node:test');
const assert = require('node:assert');
const { createHarness, flush } = require('./harness');

const RECO = { statusCode: 200, data: { items: [{ id: 'ct_reco', text: '推荐里的' }], nextCursor: null } };
const FOLLOW = { statusCode: 200, data: { items: [{ id: 'ct_follow', text: '关注里的' }], nextCursor: null } };

test('D03-C1 切到关注流后，推荐流的慢响应不覆盖关注结果', async () => {
  const h = createHarness({
    user: { id: 'u1' },
    routes: {
      'GET /api/community/feed?tab=recommend&limit=20': () => ({ hold: true }),
      'GET /api/community/feed?tab=follow&limit=20': () => ({ hold: true })
    }
  });
  const page = h.load('pages/community/index.js');
  page.onShow();
  page.onTab({ currentTarget: { dataset: { tab: 'follow' } } });
  assert.equal(page.data.tab, 'follow');

  await h.release('tab=follow', FOLLOW);
  await h.release('tab=recommend', RECO);
  await flush();

  assert.equal(page.data.items.length, 1);
  assert.equal(page.data.items[0].id, 'ct_follow');
  assert.equal(page.data.loading, false);
});

test('D03-C2 未登录点赞先去登录，不发请求', async () => {
  const h = createHarness({ user: null, routes: {} });
  const page = h.load('pages/post-detail/index.js', { id: 'ct_1' });
  page.toggleLike();
  assert.equal(h.calls.request.length, 0);
  assert.equal(h.calls.navigateTo.length, 1);
  assert.ok(h.calls.navigateTo[0].startsWith('/pages/login/index'));
});
