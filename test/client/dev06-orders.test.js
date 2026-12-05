'use strict';

/**
 * DEV06 页面级行为：订单详情的状态操作与评价页的提交/只读分支。
 * 只覆盖业务行为；布局与控件外观仍需开发者工具或真机验证。
 */

const test = require('node:test');
const assert = require('node:assert');
const { createHarness, flush } = require('./harness');

function orderPayload(over = {}) {
  return {
    statusCode: 200,
    data: {
      order: {
        id: 'o_1',
        status: 'confirmed',
        statusLabel: '已确认',
        terminal: false,
        serviceLabel: '遛狗',
        serviceDate: '2026-12-10',
        district: '青秀区',
        areaText: '青秀山北门',
        price: '52',
        petName: '布丁',
        owner: { id: 'u1', nickname: '小满' },
        provider: { id: 'u2', nickname: '阿柚' },
        viewer: 'owner',
        flow: {
          startedAt: null,
          cancel: null,
          cancelRefusedAt: null,
          objection: null,
          completion: null,
          canStart: false,
          canCancel: true,
          canConsent: false,
          canRefuse: false,
          canComplete: true,
          canConfirm: false,
          canObject: false
        },
        review: { open: false, code: 'REVIEW_NOT_AVAILABLE', deadline: null, mySubmitted: false, peerSubmitted: false },
        rules: { readOnly: false, note: '平台只做信息撮合。' },
        ...over
      }
    }
  };
}

test('D06-C1 订单详情加载后展示状态；申请完成调用正确接口并刷新', async () => {
  let reads = 0;
  const after = orderPayload({
    flow: {
      startedAt: null, cancel: null, cancelRefusedAt: null, objection: null,
      completion: { byMe: true }, canStart: false, canCancel: true,
      canConsent: false, canRefuse: false, canComplete: false, canConfirm: false, canObject: false
    }
  });
  const h = createHarness({
    user: { id: 'u1' },
    routes: {
      'GET /api/orders/o_1': () => { reads += 1; return reads === 1 ? orderPayload() : after; },
      'POST /api/orders/o_1/complete': after
    }
  });
  const page = h.load('pages/order-detail/index.js', { id: 'o_1' });
  page.onShow();
  await flush();

  assert.equal(page.data.loading, false);
  assert.equal(page.data.order.statusLabel, '已确认');
  assert.equal(page.data.order.flow.canComplete, true);

  page.complete();
  await flush(6);

  const posts = h.calls.request.filter((c) => c.method === 'POST');
  assert.equal(posts.length, 1);
  assert.equal(posts[0].path, '/api/orders/o_1/complete');
  assert.ok(h.calls.toast.includes('已申请完成'));
  assert.equal(page.data.order.flow.completion.byMe, true, '提交后应重新拉取详情');
});

test('D06-C2 操作失败保留页面并提示，不误报成功', async () => {
  const h = createHarness({
    user: { id: 'u1' },
    routes: {
      'GET /api/orders/o_1': orderPayload(),
      'POST /api/orders/o_1/cancel': { statusCode: 409, data: { error: { code: 'CANCEL_PENDING', message: '对方已发起取消，请同意或拒绝' } } }
    }
  });
  const page = h.load('pages/order-detail/index.js', { id: 'o_1' });
  page.onShow();
  await flush();

  page.onCancelReason({ detail: { value: '时间对不上' } });
  page.submitCancel();
  await flush(6);

  assert.equal(h.calls.toast.includes('已发起取消'), false);
  assert.equal(page.data.actionError, '对方已发起取消，请同意或拒绝');
  assert.equal(page.data.busy, false, '失败后按钮应可再点');
});

test('D06-C3 评价页按维度打分并提交，未打分时不发请求', async () => {
  const h = createHarness({
    user: { id: 'u1' },
    routes: {
      'GET /api/orders/o_1/reviews': {
        statusCode: 200,
        data: {
          order: { id: 'o_1', status: 'completed', statusLabel: '已完成', serviceLabel: '遛狗', serviceDate: '2026-12-10', petName: '布丁' },
          state: { open: true, code: 'REVIEW_OPEN', deadline: '2026-12-17T02:00:00.000Z', mySubmitted: false, peerSubmitted: false, outcome: 'completed' },
          mine: null,
          peer: null,
          dimensions: [
            { key: 'punctuality', label: '守时' },
            { key: 'communication', label: '沟通' },
            { key: 'execution', label: '照护执行' }
          ],
          tags: ['准时', '照护细心'],
          note: ''
        }
      },
      'POST /api/orders/o_1/reviews': { statusCode: 201, data: { review: { id: 'rv_1' } } }
    }
  });
  const page = h.load('pages/review/index.js', { id: 'o_1' });
  page.onShow();
  await flush();

  assert.equal(page.data.dimensions.length, 3);
  page.submit();
  await flush();
  assert.equal(h.calls.request.filter((c) => c.method === 'POST').length, 0, '未打分不得提交');
  assert.equal(page.data.actionError, '至少给一项打分');

  page.setScore({ currentTarget: { dataset: { key: 'punctuality', value: 5 } } });
  page.setScore({ currentTarget: { dataset: { key: 'execution', value: 4 } } });
  page.toggleTag({ currentTarget: { dataset: { tag: '准时' } } });
  page.submit();
  await flush(6);

  const post = h.calls.request.find((c) => c.method === 'POST');
  assert.ok(post);
  assert.equal(post.path, '/api/orders/o_1/reviews');
  assert.deepEqual(post.data.scores, { punctuality: 5, execution: 4 }, '未评维度不上送');
  assert.deepEqual(post.data.tags, ['准时']);
});

test('D06-C4 已提交评价只读展示；被评价人可申诉且只发一次', async () => {
  const reviews = {
    statusCode: 200,
    data: {
      order: { id: 'o_1', status: 'completed', statusLabel: '已完成', serviceLabel: '遛狗', serviceDate: '2026-12-10', petName: '布丁' },
      state: { open: false, code: 'SUBMITTED', deadline: '2026-12-17T02:00:00.000Z', mySubmitted: true, peerSubmitted: false, outcome: 'completed' },
      mine: {
        id: 'rv_1',
        direction: 'provider_to_owner',
        outcome: 'completed',
        overall: 4.5,
        text: '需求写得很清楚',
        tags: ['需求清楚'],
        appealStatus: 'none',
        canAppeal: true,
        dimensions: [
          { key: 'description', label: '需求描述', score: 5 },
          { key: 'communication', label: '沟通', score: 4 },
          { key: 'cooperation', label: '现场配合', score: null }
        ]
      },
      peer: null,
      dimensions: [{ key: 'description', label: '需求描述' }],
      tags: []
    }
  };
  const h = createHarness({
    user: { id: 'u2' },
    routes: {
      'GET /api/orders/o_1/reviews': reviews,
      'POST /api/reviews/rv_1/appeal': { statusCode: 201, data: { ok: true, appealStatus: 'submitted' } }
    }
  });
  const page = h.load('pages/review/index.js', { id: 'o_1' });
  page.onShow();
  await flush();

  assert.ok(page.data.mine);
  assert.equal(page.data.mine.canAppeal, true);
  assert.equal(page.data.state.open, false);

  page.toggleAppeal();
  assert.equal(page.data.appealOpen, true);
  page.onAppeal({ detail: { value: '当天路况管制，已提前说明' } });
  page.submitAppeal();
  await flush(6);

  const post = h.calls.request.find((c) => c.method === 'POST');
  assert.equal(post.path, '/api/reviews/rv_1/appeal');
  assert.equal(post.data.reason, '当天路况管制，已提前说明');
  assert.ok(h.calls.toast.includes('申诉已提交'));
});
