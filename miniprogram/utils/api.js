const config = require('../config');
const session = require('./session');

class ApiError extends Error {
  constructor(status, payload) {
    super((payload && payload.message) || '请求失败');
    this.name = 'ApiError';
    this.status = status || 0;
    this.code = (payload && payload.code) || 'UNKNOWN';
    this.fields = (payload && payload.fields) || null;
  }
}

const NETWORK_ERROR = {
  code: 'NETWORK',
  message: '连不上本地服务，请确认已运行 npm run dev'
};

function request(path, options = {}) {
  const { method = 'GET', data, auth = true, headers: extra } = options;
  const header = Object.assign({ 'content-type': 'application/json' }, extra || {});
  const token = session.getToken();
  if (auth && token) header.authorization = `Bearer ${token}`;

  return new Promise((resolve, reject) => {
    wx.request({
      url: config.apiBase + path,
      method,
      data,
      header,
      timeout: 12000,
      success(res) {
        const body = res.data;
        if (res.statusCode >= 200 && res.statusCode < 300) {
          resolve(body);
          return;
        }
        const err = new ApiError(res.statusCode, body && body.error);
        // token 失效：本地立即收敛，避免页面带着坏凭证继续请求
        if (res.statusCode === 401 && auth) {
          session.clear();
          const app = getApp();
          if (app && app.setUser) app.setUser(null);
        }
        reject(err);
      },
      fail() {
        reject(new ApiError(0, NETWORK_ERROR));
      }
    });
  });
}

module.exports = {
  ApiError,
  request,
  get: (path, options) => request(path, { ...options, method: 'GET' }),
  post: (path, data, options) => request(path, { ...options, method: 'POST', data }),
  patch: (path, data, options) => request(path, { ...options, method: 'PATCH', data }),
  del: (path, options) => request(path, { ...options, method: 'DELETE' })
};
