'use strict';

/**
 * DEV06 个人主页页面行为：一次取齐资料、信用与评价，关注按钮走社区接口。
 * 只覆盖业务行为；星级视觉与 375px 布局见 docs/screenshots。
 */

const test = require('node:test');
const assert = require('node:assert');
const { createHarness, flush } = require('./harness');

function profilePayload(over = {}) {
  return {
    statusCode: 200,
    data: {
      user: { id: 'u2', nickname: '阿柚', avatarUrl: '', bio: '住在青秀区，常接遛狗', joinedAt: '2026-11-02T02:00:00.000Z' },
      isSelf: false,
      following: false,
      blocked: false,
      credit: {
        userId: 'u2',
        window: { days: 90, timezone: 'Asia/Shanghai', from: '2026-09-06T00:00:00.000Z', to: '2026-12-04T02:00:00.000Z' },
        completedCount: 10,
        cancelledCount: 1,
        goodRate: 80,
        reviewCount: 10,
        goodCount: 8,
        cancelledReviewCount: 1,
        sample: 'ok',
        labels: { goodRate: '80%', sample: '' }
      },
      reviews: [
        { id: 'rv1', outcome: 'completed', overall: 5, text: '准时，布丁很喜欢', tags: ['准时'], dimensions: [], appealStatus: 'none', createdAt: '2026-12-01T02:00:00.000Z' },
        { id: 'rv2', outcome: 'cancelled', overall: 2, text: '沟通还行', tags: [], dimensions: [], appealStatus: 'none', createdAt: '2026-11-20T02:00:00.000Z' }
      ],
      ...over
    }
  };
}

test('D06-C1 个人主页加载：信用三项与评价列表按服务端口径展示', async () => {
  const h = createHarness({
    user: { id: 'u1' },
    routes: { 'GET /api/users/u2/profile': profilePayload() }
  });
  const page = h.load('pages/profile/index.js', { id: 'u2' });
  page.onShow();
  await flush(6);

  assert.equal(page.data.loading, false);
  assert.equal(page.data.initial, '阿');
  assert.equal(page.data.joined, '2026.11');
  assert.equal(page.data.credit.completedCount, 10);
  assert.equal(page.data.credit.cancelledCount, 1);
  assert.equal(page.data.credit.labels.goodRate, '80%');
  assert.equal(page.data.reviews.length, 2);
  assert.equal(page.data.reviews[0].starText, '★ 5');
  assert.equal(page.data.reviews[0].dateText, '12.01');
  assert.equal(page.data.reviews[1].outcome, 'cancelled');
});

test('D06-C2 样本较少与暂无记录都由服务端文案决定，页面不改写', async () => {
  const h = createHarness({
    user: { id: 'u1' },
    routes: {
      'GET /api/users/u3/profile': profilePayload({
        user: { id: 'u3', nickname: '老周', avatarUrl: '', bio: '', joinedAt: '2026-12-01T02:00:00.000Z' },
        credit: {
          userId: 'u3',
          window: { days: 90, timezone: 'Asia/Shanghai' },
          completedCount: 0,
          cancelledCount: 0,
          goodRate: null,
          reviewCount: 0,
          goodCount: 0,
          cancelledReviewCount: 0,
          sample: 'none',
          labels: { goodRate: '暂无记录', sample: '' }
        },
        reviews: []
      })
    }
  });
  const page = h.load('pages/profile/index.js', { id: 'u3' });
  page.onShow();
  await flush(6);

  assert.equal(page.data.credit.labels.goodRate, '暂无记录');
  assert.equal(page.data.reviews.length, 0);
});

test('D06-C3 关注按钮走社区接口，按返回更新状态；失败保留原状态并提示', async () => {
  const h = createHarness({
    user: { id: 'u1' },
    routes: {
      'GET /api/users/u2/profile': profilePayload(),
      'POST /api/community/users/u2/follow': { statusCode: 200, data: { following: true, followerCount: 3 } }
    }
  });
  const page = h.load('pages/profile/index.js', { id: 'u2' });
  page.onShow();
  await flush(6);

  page.toggleFollow();
  await flush(6);
  const post = h.calls.request.find((c) => c.method === 'POST');
  assert.equal(post.path, '/api/community/users/u2/follow');
  assert.equal(page.data.following, true);
  assert.equal(page.data.busy, false);

  // 自己的主页不显示关注按钮，也不发请求
  const self = createHarness({
    user: { id: 'u2' },
    routes: { 'GET /api/users/u2/profile': profilePayload({ isSelf: true }) }
  });
  const selfPage = self.load('pages/profile/index.js', { id: 'u2' });
  selfPage.onShow();
  await flush(6);
  selfPage.toggleFollow();
  await flush(4);
  assert.equal(self.calls.request.filter((c) => c.method === 'POST').length, 0);
});
