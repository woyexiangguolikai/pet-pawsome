/**
 * 头像地址解析。
 *
 * 真机上 <image> 直接加载 http 远程地址会被安全策略拦截：节点有尺寸但一个像素都不渲染，
 * 且不会触发任何错误回调。wx.downloadFile 走的是另一条放行通道，因此统一先取到本地
 * 临时文件再交给组件；下载失败时回退远程地址，保证任何环境下都能显示（或至少不白屏）。
 */
const config = require('../config');

const cache = Object.create(null);

/** 把服务端返回的相对路径补成绝对地址；已是绝对地址或本地文件则原样返回。 */
function toUrl(url) {
  if (!url) return '';
  if (/^(https?:|wxfile:)/.test(url)) return url;
  return config.apiBase + url;
}

function isRemote(src) {
  return /^https?:/.test(src);
}

/**
 * 解析为可直接渲染的 src。返回 Promise<string>，永不 reject。
 */
function resolve(url) {
  const src = toUrl(url);
  if (!src || !isRemote(src)) return Promise.resolve(src);
  if (cache[src]) return Promise.resolve(cache[src]);
  if (typeof wx === 'undefined' || typeof wx.downloadFile !== 'function') return Promise.resolve(src);

  return new Promise((done) => {
    wx.downloadFile({
      url: src,
      success(res) {
        if (res.statusCode === 200 && res.tempFilePath) {
          cache[src] = res.tempFilePath;
          done(res.tempFilePath);
          return;
        }
        done(src);
      },
      fail() {
        done(src);
      }
    });
  });
}

module.exports = { toUrl, resolve };
