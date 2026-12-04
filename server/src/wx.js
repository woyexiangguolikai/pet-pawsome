'use strict';

const crypto = require('node:crypto');

/**
 * 微信登录凭证校验。
 *
 * 两种模式：
 *  - wx   ：调用官方 jscode2session，需要 WX_APPID / WX_SECRET
 *  - mock ：仅开发态，openid 由 code 派生，供本地自测；启动时由 config 断言拦截生产环境
 *
 * 约定：本模块只负责「换 openid」，任何失败都抛 WxAuthError，
 * 调用方必须在拿到结果之后才开始写库，从而保证「拒绝/失败不产生写入」。
 */

class WxAuthError extends Error {
  constructor(code, message, extra = {}) {
    super(message);
    this.name = 'WxAuthError';
    this.code = code;
    this.extra = extra;
  }
}

function createWxClient(cfg) {
  const mode = cfg.authMode;
  const configured = mode === 'mock' ? true : Boolean(cfg.wxAppId && cfg.wxSecret);

  async function exchangeCode(code) {
    const raw = typeof code === 'string' ? code.trim() : '';
    if (!raw) throw new WxAuthError('CODE_REQUIRED', '缺少登录凭证 code');
    if (raw.length > 256) throw new WxAuthError('CODE_INVALID', '登录凭证格式不正确');

    if (mode === 'mock') return mockExchange(raw);

    if (!configured) {
      throw new WxAuthError(
        'WX_NOT_CONFIGURED',
        '服务端未配置 WX_APPID / WX_SECRET，无法调用微信登录',
        { required: ['WX_APPID', 'WX_SECRET'] }
      );
    }
    return realExchange(raw);
  }

  function mockExchange(code) {
    // 允许 mock:<openid> 指定身份，便于多账号自测；否则按 code 派生稳定 openid
    if (code.startsWith('mock:')) {
      const openid = code.slice(5).trim();
      if (!/^[a-zA-Z0-9_-]{4,64}$/.test(openid)) {
        throw new WxAuthError('CODE_INVALID', '模拟 openid 只允许字母数字与 _-，长度 4–64');
      }
      return { openid: `mock_${openid}`, mode: 'mock' };
    }
    if (code.startsWith('fail:')) {
      // 显式失败分支，供自测「登录失败不落库」
      throw new WxAuthError('WX_LOGIN_FAILED', '模拟登录失败（fail: 前缀）');
    }
    const digest = crypto.createHash('sha256').update(code).digest('hex').slice(0, 20);
    return { openid: `mock_${digest}`, mode: 'mock' };
  }

  async function realExchange(code) {
    const url = new URL('https://api.weixin.qq.com/sns/jscode2session');
    url.searchParams.set('appid', cfg.wxAppId);
    url.searchParams.set('secret', cfg.wxSecret);
    url.searchParams.set('js_code', code);
    url.searchParams.set('grant_type', 'authorization_code');

    let res;
    try {
      res = await fetch(url, {
        method: 'GET',
        signal: AbortSignal.timeout(cfg.requestTimeoutMs || 8000)
      });
    } catch (err) {
      // 网络失败：不记录 secret，不透传原始错误体
      throw new WxAuthError('WX_UNREACHABLE', '微信登录服务不可达，请稍后重试', {
        cause: err && err.name
      });
    }

    if (!res.ok) {
      throw new WxAuthError('WX_UNREACHABLE', '微信登录服务返回异常状态', { status: res.status });
    }

    let data;
    try {
      data = await res.json();
    } catch {
      throw new WxAuthError('WX_BAD_RESPONSE', '微信登录服务返回内容无法解析');
    }

    if (data.errcode) {
      throw new WxAuthError('WX_LOGIN_FAILED', '微信登录失败，请重试', {
        errcode: data.errcode,
        errmsg: data.errmsg
      });
    }
    if (!data.openid) {
      throw new WxAuthError('WX_BAD_RESPONSE', '微信登录未返回 openid');
    }
    return { openid: data.openid, mode: 'wx' };
  }

  return { mode, configured, exchangeCode };
}

module.exports = { createWxClient, WxAuthError };
