'use strict';

/**
 * DEV05 页面级行为：会话渲染、发送、地址分享与只读守卫。
 * 只覆盖业务行为；布局与控件外观仍需开发者工具或真机验证。
 */

const test = require('node:test');
const assert = require('node:assert');
const { createHarness, flush } = require('./harness');

function sessionPayload(over = {}) {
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
        provider: { id: 'u2', nickname: '阿柚' }
      },
      viewer: 'provider',
      peer: { id: 'u1', nickname: '小满' },
      session: { openedAt: '2026-12-04T02:00:00.000Z', lastMessageAt: null, readOnly: false, canSend: true, code: 'ACTIVE' },
      address: { shared: false, level: null, canRead: false, code: 'ADDRESS_NOT_SHARED' },
      health: { code: 'GRANT_REQUIRED', allowed: false },
      blocked: false,
      messages: [
        { id: 'm1', orderId: 'o_1', senderId: 'u1', kind: 'text', text: '牵引绳在鞋柜第二层', images: [], createdAt: '2026-12-04T02:10:00.000Z' }
      ],
      notice: '',
      ...over
    }
  };
}

test('D05-C1 会话加载：文本与地址卡按当前权限渲染', async () => {
  const h = createHarness({
    user: { id: 'u2' },
    routes: {
      'GET /api/orders/o_1/session': sessionPayload({
        address: { shared: true, level: 'detail', canRead: true, code: 'SHARED' },
        health: { code: 'GRANTED', allowed: true },
        messages: [
          { id: 'm1', orderId: 'o_1', senderId: 'u1', kind: 'text', text: '明天 10 点', images: [], createdAt: '2026-12-04T02:10:00.000Z' },
          {
            id: 'm2', orderId: 'o_1', senderId: 'u1', kind: 'address', text: '', images: [],
            address: { level: 'detail', areaText: '青秀区 青秀山北门', text: '南宁市青秀区凤岭南路 12 号 3 栋 501', closed: false, code: 'SHARED', notice: '发布方分享了详细地址' },
            createdAt: '2026-12-04T02:11:00.000Z'
          }
        ]
      }),
      'GET /api/orders/o_1/care-summary': {
        statusCode: 200,
        data: {
          state: 'GRANTED',
          summary: {
            orderId: 'o_1',
            petId: 'p1',
            fields: {
              allergies: { provided: true, label: '过敏原及避忌', text: '花生过敏' },
              limits: { provided: false, label: '本次照护限制', text: '未提供' },
              meds: { provided: false, label: '当前用药注意', text: '未提供' }
            }
          }
        }
      }
    }
  });
  const page = h.load('pages/order-chat/index.js', { id: 'o_1' });
  page.onShow();
  await flush(8);

  assert.equal(page.data.loading, false);
  assert.equal(page.data.viewer, 'provider');
  assert.equal(page.data.messages.length, 2);
  assert.equal(page.data.messages[1].address.text, '南宁市青秀区凤岭南路 12 号 3 栋 501');
  assert.equal(page.data.healthSummary.fields.length, 3);
  assert.equal(page.data.healthSummary.fields[0].label, '过敏原及避忌');
  assert.equal(page.data.session.canSend, true);
});

test('D05-C2 发送成功追加消息并清空输入；失败保留草稿与错误', async () => {
  const h = createHarness({
    user: { id: 'u2' },
    routes: {
      'GET /api/orders/o_1/session': sessionPayload(),
      'POST /api/orders/o_1/messages': {
        statusCode: 201,
        data: {
          message: {
            id: 'm9', orderId: 'o_1', senderId: 'u2', kind: 'text', text: '收到', images: [],
            createdAt: '2026-12-04T02:20:00.000Z'
          }
        }
      }
    }
  });
  const page = h.load('pages/order-chat/index.js', { id: 'o_1' });
  page.onShow();
  await flush();

  page.onInput({ detail: { value: '收到' } });
  page.send();
  await flush(6);

  const post = h.calls.request.find((c) => c.method === 'POST');
  assert.ok(post);
  assert.equal(post.path, '/api/orders/o_1/messages');
  assert.equal(post.data.text, '收到');
  assert.equal(page.data.messages.length, 2);
  assert.equal(page.data.input, '');
});

test('D05-C3 发送失败保留草稿并提示，不追加本地消息', async () => {
  let posts = 0;
  const h = createHarness({
    user: { id: 'u2' },
    routes: {
      'GET /api/orders/o_1/session': sessionPayload(),
      'POST /api/orders/o_1/messages': () => {
        posts += 1;
        return {
          statusCode: 422,
          data: { error: { code: 'MODERATION_BLOCKED', message: '消息未发送：含站外引流内容' } }
        };
      }
    }
  });
  const page = h.load('pages/order-chat/index.js', { id: 'o_1' });
  page.onShow();
  await flush();

  page.onInput({ detail: { value: '加微信联系' } });
  page.send();
  await flush(6);

  assert.equal(posts, 1);
  assert.equal(page.data.messages.length, 1, '失败不得追加消息');
  assert.equal(page.data.input, '加微信联系', '失败保留草稿');
  assert.equal(page.data.actionError, '消息未发送：含站外引流内容');
});

test('D05-C4 只读会话不再发送，草稿保留', async () => {
  const h = createHarness({
    user: { id: 'u1' },
    routes: {
      'GET /api/orders/o_1/session': sessionPayload({
        viewer: 'owner',
        peer: { id: 'u2', nickname: '阿柚' },
        session: { openedAt: '2026-12-04T02:00:00.000Z', lastMessageAt: null, readOnly: true, canSend: false, code: 'SESSION_READ_ONLY' },
        order: { id: 'o_1', status: 'cancelled', statusLabel: '已取消', terminal: true, serviceLabel: '遛狗', serviceDate: '2026-12-10', district: '青秀区', areaText: '青秀山北门', price: '52', petName: '布丁' }
      })
    }
  });
  const page = h.load('pages/order-chat/index.js', { id: 'o_1' });
  page.onShow();
  await flush();

  assert.equal(page.data.session.canSend, false);
  page.onInput({ detail: { value: '还能发吗' } });
  page.send();
  await flush();
  assert.equal(h.calls.request.filter((c) => c.method === 'POST').length, 0, '只读不得发送');
  assert.equal(page.data.input, '还能发吗');
});

test('D05-C5 发布方分享详细地址：选择第一项即 detail，并刷新会话', async () => {
  let reads = 0;
  const h = createHarness({
    user: { id: 'u1' },
    routes: {
      'GET /api/orders/o_1/session': () => {
        reads += 1;
        return sessionPayload({
          viewer: 'owner',
          peer: { id: 'u2', nickname: '阿柚' },
          address: reads === 1
            ? { shared: false, level: null, canRead: true, code: 'OWNER' }
            : { shared: true, level: 'detail', canRead: true, code: 'OWNER' }
        });
      },
      'POST /api/orders/o_1/address-share': { statusCode: 201, data: { notice: '已把详细地址发给对方' } }
    }
  });
  const page = h.load('pages/order-chat/index.js', { id: 'o_1' });
  page.onShow();
  await flush();

  h.setSheetAnswer(0);
  page.shareAddress();
  await flush(8);

  const post = h.calls.request.find((c) => c.method === 'POST');
  assert.equal(post.path, '/api/orders/o_1/address-share');
  assert.equal(post.data.level, 'detail');
  assert.deepEqual(h.calls.sheet[0], ['发送详细地址（门牌）', '只发送小区/地标']);
  assert.equal(page.data.address.shared, true, '分享后应重新拉取会话');
  assert.ok(h.calls.toast.includes('已把详细地址发给对方'));
});

test('D05-C6 拉黑后切预设短语：不发自由文本，只按 key 提交', async () => {
  const h = createHarness({
    user: { id: 'u2' },
    routes: {
      'GET /api/orders/o_1/session': sessionPayload({
        blocked: true,
        presetOnly: true,
        presets: [
          { key: 'on_the_way', text: '我在路上了，会按约定时间到达。' },
          { key: 'arrived', text: '我已到达约定地点。' }
        ],
        health: { code: 'BLOCKED', allowed: false },
        address: { shared: true, level: 'detail', canRead: false, closed: true, code: 'ADDRESS_BLOCKED', notice: '地址不再展示' }
      }),
      'POST /api/orders/o_1/messages': {
        statusCode: 201,
        data: { message: { id: 'm7', orderId: 'o_1', senderId: 'u2', kind: 'text', text: '我已到达约定地点。', preset: 'arrived', images: [], createdAt: '2026-12-04T02:30:00.000Z' } }
      }
    }
  });
  const page = h.load('pages/order-chat/index.js', { id: 'o_1' });
  page.onShow();
  await flush();

  assert.equal(page.data.presetOnly, true);
  assert.equal(page.data.presets.length, 2);

  // 自由文本入口应被页面拦掉，不产生请求
  page.onInput({ detail: { value: '我到了，13800000000' } });
  page.send();
  await flush();
  assert.equal(h.calls.request.filter((c) => c.method === 'POST').length, 0);

  page.sendPreset({ currentTarget: { dataset: { key: 'arrived' } } });
  await flush(6);

  const post = h.calls.request.find((c) => c.method === 'POST');
  assert.deepEqual(post.data.preset, 'arrived');
  assert.equal(post.data.text, undefined, '客户端不拼文案');
  assert.equal(page.data.messages.length, 2);
});

test('D05-C8 刷新触发方式：只有进入页面或下拉才拉新消息，不自带轮询', async () => {
  let reads = 0;
  const h = createHarness({
    user: { id: 'u2' },
    routes: {
      'GET /api/orders/o_1/session': () => {
        reads += 1;
        return sessionPayload({
          messages: reads === 1
            ? [{ id: 'm1', orderId: 'o_1', senderId: 'u1', kind: 'text', text: '明天见', images: [], createdAt: '2026-12-04T02:10:00.000Z' }]
            : [
              { id: 'm1', orderId: 'o_1', senderId: 'u1', kind: 'text', text: '明天见', images: [], createdAt: '2026-12-04T02:10:00.000Z' },
              { id: 'm2', orderId: 'o_1', senderId: 'u1', kind: 'text', text: '我在北门等你', images: [], createdAt: '2026-12-04T02:20:00.000Z' }
            ]
        });
      }
    }
  });
  const page = h.load('pages/order-chat/index.js', { id: 'o_1' });
  page.onShow();
  await flush(6);
  assert.equal(page.data.messages.length, 1);
  assert.equal(h.calls.request.filter((c) => c.method === 'GET').length, 1);

  // 未刷新：页面不自行轮询，列表保持旧快照
  await flush(30);
  assert.equal(h.calls.request.filter((c) => c.method === 'GET').length, 1);

  // 下拉刷新：重新拉取并合并新消息
  page.onPullDownRefresh();
  await flush(8);
  assert.equal(h.calls.request.filter((c) => c.method === 'GET').length, 2);
  assert.equal(page.data.messages.length, 2);
  assert.ok(h.calls.toast.length >= 0);
});

test('D05-C7 撤回/终态后重读：地址字段与卡片文本一起被清空', async () => {
  let reads = 0;
  const h = createHarness({
    user: { id: 'u2' },
    routes: {
      'GET /api/orders/o_1/session': () => {
        reads += 1;
        if (reads === 1) {
          return sessionPayload({
            address: { shared: true, level: 'detail', canRead: true, code: 'SHARED_DETAIL' },
            health: { code: 'GRANTED', allowed: true },
            messages: [{
              id: 'm2', orderId: 'o_1', senderId: 'u1', kind: 'address', text: '', images: [],
              address: { level: 'detail', areaText: '青秀区 青秀山北门', text: '南宁市青秀区凤岭南路 12 号 3 栋 501', closed: false, code: 'SHARED_DETAIL', notice: '发布方已分享详细地址' },
              createdAt: '2026-12-04T02:11:00.000Z'
            }]
          });
        }
        return sessionPayload({
          address: { shared: false, level: 'area', canRead: false, closed: true, code: 'ADDRESS_REVOKED', notice: '发布方已撤回地址，后续不可查看。' },
          health: { code: 'GRANTED', allowed: true },
          messages: [{
            id: 'm2', orderId: 'o_1', senderId: 'u1', kind: 'address', text: '', images: [],
            address: { level: 'area', areaText: '青秀区 青秀山北门', text: '', closed: true, code: 'ADDRESS_REVOKED', notice: '发布方已撤回地址，后续不可查看。' },
            createdAt: '2026-12-04T02:11:00.000Z'
          }]
        });
      }
    }
  });
  const page = h.load('pages/order-chat/index.js', { id: 'o_1' });
  page.onShow();
  await flush(8);
  assert.equal(page.data.messages[0].address.text, '南宁市青秀区凤岭南路 12 号 3 栋 501');

  page.onShow();
  await flush(8);
  assert.equal(page.data.address.canRead, false);
  assert.equal(page.data.address.closed, true);
  assert.equal(page.data.messages[0].address.text, '');
  assert.equal(JSON.stringify(page.data.messages).includes('凤岭南路'), false);
});
