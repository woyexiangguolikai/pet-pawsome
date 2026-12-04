const TOKEN_KEY = 'cz.token';

let cache = null;

function getToken() {
  if (cache !== null) return cache;
  try {
    cache = wx.getStorageSync(TOKEN_KEY) || '';
  } catch (e) {
    cache = '';
  }
  return cache;
}

function setToken(token) {
  cache = token || '';
  try {
    if (cache) wx.setStorageSync(TOKEN_KEY, cache);
    else wx.removeStorageSync(TOKEN_KEY);
  } catch (e) {
    /* 存储异常不阻断登录流程 */
  }
}

function clear() {
  setToken('');
}

function hasToken() {
  return Boolean(getToken());
}

/**
 * 拉起登录页。用户点「暂不授权」时 reject 一个 cancelled，调用方据此提示，
 * 且不会发生任何请求或写入。
 */
function login(options = {}) {
  const { reason = '', redirect = '' } = options;
  const query = [];
  if (reason) query.push(`reason=${encodeURIComponent(reason)}`);
  if (redirect) query.push(`redirect=${encodeURIComponent(redirect)}`);

  return new Promise((resolve, reject) => {
    wx.navigateTo({
      url: `/pages/login/index${query.length ? `?${query.join('&')}` : ''}`,
      events: {
        loggedIn: (payload) => resolve(payload && payload.user),
        cancelled: () => {
          const err = new Error('cancelled');
          err.cancelled = true;
          reject(err);
        }
      }
    });
  });
}

/** 已登录直接放行；未登录则走登录页 */
function ensureLogin(options = {}) {
  if (hasToken()) return Promise.resolve(null);
  return login(options);
}

module.exports = { TOKEN_KEY, getToken, setToken, clear, hasToken, login, ensureLogin };
