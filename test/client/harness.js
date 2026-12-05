'use strict';

/**
 * 小程序页面逻辑测试支架。
 *
 * 不依赖微信开发者工具：用最小 wx / Page / getApp 桩，加载真实页面代码，
 * 驱动 onLoad / onShow / 事件处理函数，断言真实发出的请求与界面状态。
 * 覆盖的是「业务行为」，布局与渲染仍需开发者工具或真机验证。
 */

const path = require('node:path');

const MP = path.resolve(__dirname, '..', '..', 'miniprogram');

function setByPath(target, key, value) {
  if (!key.includes('.')) {
    target[key] = value;
    return;
  }
  const parts = key.split('.');
  let cur = target;
  for (let i = 0; i < parts.length - 1; i += 1) {
    const k = parts[i];
    if (typeof cur[k] !== 'object' || cur[k] === null) cur[k] = {};
    cur = cur[k];
  }
  cur[parts[parts.length - 1]] = value;
}

function createHarness(options = {}) {
  const routes = options.routes || {};
  const storage = { ...(options.storage || {}) };
  let modalAnswer = options.modalAnswer !== false;
  let sheetAnswer = options.sheetAnswer === undefined ? 0 : options.sheetAnswer;
  let loginCode = options.loginCode || 'mock:alice';
  let subscribeAnswer = options.subscribeAnswer || 'accept';

  const calls = {
    request: [],
    navigateTo: [],
    navigateBack: 0,
    redirectTo: [],
    switchTab: [],
    toast: [],
    modal: [],
    sheet: [],
    login: 0,
    loading: 0,
    stopPullDown: 0,
    subscribe: []
  };

  const emitted = [];
  const held = [];

  const wx = {
    getStorageSync: (k) => (k in storage ? storage[k] : ''),
    setStorageSync: (k, v) => { storage[k] = v; },
    removeStorageSync: (k) => { delete storage[k]; },
    getStorageInfoSync: () => ({ keys: Object.keys(storage) }),

    getWindowInfo: () => ({ statusBarHeight: 24, screenHeight: 812, windowHeight: 720, safeArea: { bottom: 778 } }),

    request(opts) {
      const p = opts.url.replace(/^https?:\/\/[^/]+/, '');
      calls.request.push({ method: opts.method || 'GET', path: p, data: opts.data, header: opts.header });
      const key = `${opts.method || 'GET'} ${p}`;
      const hit = routes[key];
      const res = typeof hit === 'function' ? hit(opts) : hit;
      const payload = res || { statusCode: 200, data: {} };
      // routes 返回 { hold: true } 时不自动返回，由用例决定返回顺序（用于验证乱序响应）
      if (payload.hold) {
        held.push({ key, opts });
        return;
      }
      setImmediate(() => {
        if (payload.fail) {
          if (opts.fail) opts.fail({ errMsg: 'request:fail' });
          return;
        }
        if (opts.success) opts.success({ statusCode: payload.statusCode || 200, data: payload.data, header: {} });
      });
    },

    login(opts) {
      calls.login += 1;
      setImmediate(() => {
        if (loginCode === null) {
          if (opts.fail) opts.fail({ errMsg: 'login:fail' });
        } else if (opts.success) {
          opts.success({ code: loginCode });
        }
      });
    },

    navigateTo(opts) {
      calls.navigateTo.push(opts.url);
      if (opts.events && typeof opts.success === 'function') opts.success({});
      if (opts.success) opts.success({});
    },

    navigateBack() { calls.navigateBack += 1; },
    redirectTo(opts) { calls.redirectTo.push(opts.url); if (opts.success) opts.success({}); },
    switchTab(opts) { calls.switchTab.push(opts.url); if (opts.success) opts.success({}); },
    reLaunch(opts) { calls.switchTab.push(opts.url); },
    showToast(opts) { calls.toast.push(opts.title); },
    stopPullDownRefresh() { calls.stopPullDown += 1; },
    showLoading() { calls.loading += 1; },
    hideLoading() { calls.loading -= 1; },
    showModal(opts) {
      calls.modal.push(opts.title);
      setImmediate(() => { if (opts.success) opts.success({ confirm: modalAnswer, cancel: !modalAnswer }); });
    },
    showActionSheet(opts) {
      calls.sheet.push(opts.itemList || []);
      setImmediate(() => {
        if (sheetAnswer < 0) {
          if (opts.fail) opts.fail({ errMsg: 'showActionSheet:fail cancel' });
        } else if (opts.success) {
          opts.success({ tapIndex: sheetAnswer });
        }
      });
    },
    // 订阅消息授权：默认全部 accept，用例可改为 'reject' / 'fail'
    requestSubscribeMessage(opts) {
      const ids = opts.tmplIds || [];
      calls.subscribe.push(ids);
      setImmediate(() => {
        if (subscribeAnswer === 'fail') {
          if (opts.fail) opts.fail({ errMsg: 'requestSubscribeMessage:fail cancel' });
          return;
        }
        const res = { errMsg: 'requestSubscribeMessage:ok' };
        ids.forEach((id) => { res[id] = subscribeAnswer === 'reject' ? 'reject' : 'accept'; });
        if (opts.success) opts.success(res);
      });
    },

    getFileSystemManager() {
      return {
        readFile: (opts) => setImmediate(() => opts.success({ data: 'aGVsbG8=' }))
      };
    }
  };

  const app = {
    globalData: {
      statusBarHeight: 24,
      safeBottom: 34,
      user: options.user || null,
      booted: true
    },
    ready: () => Promise.resolve(app.globalData.user),
    setUser(u) { app.globalData.user = u || null; return app.globalData.user; }
  };

  global.wx = wx;
  global.getApp = () => app;

  let captured = null;
  global.Page = (cfg) => { captured = cfg; };
  global.Component = (cfg) => { captured = cfg; };

  const pages = {
    getCurrentPages: () => [{}, {}]
  };
  global.getCurrentPages = options.currentPages || pages.getCurrentPages;

  function purge() {
    // 页面与会话模块都有模块级缓存，逐用例重载，避免 token 在用例间串味
    Object.keys(require.cache).forEach((k) => {
      if (k.startsWith(MP)) delete require.cache[k];
    });
  }

  function load(pagePath, query = {}) {
    purge();
    const abs = path.join(MP, pagePath);
    captured = null;
    require(abs);
    if (!captured) throw new Error(`${pagePath} 未调用 Page()`);

    const page = Object.assign({}, captured);
    page.data = JSON.parse(JSON.stringify(captured.data || {}));
    page.setData = function setData(patch, cb) {
      Object.entries(patch).forEach(([k, v]) => setByPath(this.data, k, v));
      if (cb) cb();
    };
    page.getTabBar = () => null;
    page.getOpenerEventChannel = () => ({
      emit: (name, payload) => emitted.push({ name, payload })
    });

    if (typeof page.onLoad === 'function') page.onLoad(query);
    return page;
  }

  /**
   * 放行一个被 hold 的请求，按用例指定顺序返回。
   * @param {string} match 请求 key 片段，如 'GET /api/pets?state=active'
   */
  async function release(match, payload = { statusCode: 200, data: {} }) {
    const idx = held.findIndex((h) => h.key.includes(match));
    if (idx < 0) throw new Error(`没有挂起的请求：${match}（已挂起 ${held.map((h) => h.key).join(' / ')}）`);
    const [h] = held.splice(idx, 1);
    setImmediate(() => {
      if (payload.fail) {
        if (h.opts.fail) h.opts.fail({ errMsg: 'request:fail' });
        return;
      }
      if (h.opts.success) h.opts.success({ statusCode: payload.statusCode || 200, data: payload.data, header: {} });
    });
    return flush(3);
  }

  return { load, wx, app, calls, storage, emitted, held, release, mp: MP, setModalAnswer: (v) => { modalAnswer = v; }, setSheetAnswer: (v) => { sheetAnswer = v; }, setLoginCode: (v) => { loginCode = v; }, setSubscribeAnswer: (v) => { subscribeAnswer = v; } };
}

/** 等待若干轮 microtask/宏任务，让 setImmediate 链路跑完 */
function flush(times = 4) {
  return new Promise((resolve) => {
    let n = 0;
    const step = () => {
      n += 1;
      if (n >= times) return resolve();
      setImmediate(step);
    };
    setImmediate(step);
  });
}

module.exports = { createHarness, flush };
