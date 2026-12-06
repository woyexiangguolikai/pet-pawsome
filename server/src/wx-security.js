'use strict';

/**
 * 微信内容安全适配器（DEV10 follow-up）。
 *
 * 覆盖两条真实链路：
 *  - 文本：`POST /wxa/msg_sec_check`（version=2，需 openid 与 scene）
 *  - 图片：`POST /wxa/img_sec_check`（multipart 上传原始字节）
 *
 * 设计约束：
 *  1. 凭据只从环境变量注入（WX_APPID / WX_SECRET），本模块不落盘、不打印、不回传。
 *     换取 access_token 用 `cgi-bin/stable_token`（secret 在请求体里，不进 URL、不进日志）。
 *  2. 所有网络调用都带超时；超时与不可达一律抛错，由 safety 的状态机转成「不发布 + 重试」，
 *     即 **fail-closed**：宁可延迟发布，也不能把未检测内容放出去。
 *  3. 判定只认官方语义：`result.suggest` = pass / review / risky。
 *     `review` 视为不通过（首期没有人工复核队列，不能默认放行）。
 *  4. 测试只注入 fetchImpl，绝不在测试里连真实微信。
 *
 * 未联调（不计入通过）：真实 AppID 的权限集、`msg_sec_check` 返回码分布、
 * 图片接口对 1MB 以上与 WebP 的处理。见 docs/验收-DEV10-内容安全与日志.md。
 */

const API_BASE = 'https://api.weixin.qq.com';
const IMAGE_MAX_BYTES = 1024 * 1024; // img_sec_check 单图上限 1MB
const IMAGE_TYPES = new Set(['image/png', 'image/jpeg']);

class WxSecurityError extends Error {
  constructor(code, message, extra = {}) {
    super(message);
    this.name = 'WxSecurityError';
    this.code = code;
    this.extra = extra;
  }
}

/** 官方 label → 用户可见原因类别（与 safety.js 的四类口径一致） */
const LABEL_REASONS = {
  10001: '站外引流', // 广告
  10002: '其他',
  20001: '违法违规', // 时政
  20002: '隐私泄露', // 色情
  20003: '骚扰', // 辱骂
  20006: '违法违规', // 违法犯罪
  20008: '其他', // 欺诈
  20012: '骚扰', // 低俗
  20013: '其他' // 版权
};

function reasonForLabel(label) {
  return LABEL_REASONS[Number(label)] || '其他';
}

function createWechatSecurity({
  appId = '',
  secret = '',
  fetchImpl = null,
  timeoutMs = 3000,
  scene = 3,
  now = () => Date.now()
} = {}) {
  const doFetch = fetchImpl || ((...args) => globalThis.fetch(...args));
  const configured = Boolean(appId && secret);
  let cache = { token: '', expiresAt: 0 };
  let inflight = null;

  function signal() {
    return typeof AbortSignal !== 'undefined' && AbortSignal.timeout ? AbortSignal.timeout(timeoutMs) : undefined;
  }

  /** errcode → 是否属于「换 token 后重试一次」：token 失效/过期/不合法 */
  const TOKEN_ERRCODES = new Set([40001, 42001, 40014]);

  function errcodeError(data) {
    const code = Number(data.errcode);
    const extra = { errcode: code, errmsg: String(data.errmsg || '').slice(0, 120) };
    if (TOKEN_ERRCODES.has(code)) return new WxSecurityError('TOKEN_INVALID', '微信内容安全 access_token 失效', extra);
    if (code === 45009 || code === 45011) return new WxSecurityError('RATE_LIMITED', '微信内容安全调用过于频繁', extra);
    if (code === 48001) return new WxSecurityError('UNAUTHORIZED', '小程序未获内容安全接口权限', extra);
    return new WxSecurityError('PROVIDER_ERROR', '微信内容安全返回错误', extra);
  }

  async function acquireToken(force = false) {
    if (!configured) {
      throw new WxSecurityError('NOT_CONFIGURED', '未配置 WX_APPID / WX_SECRET', { required: ['WX_APPID', 'WX_SECRET'] });
    }
    if (!force && cache.token && cache.expiresAt > now() + 60 * 1000) return cache.token;
    if (inflight) return inflight;

    inflight = (async () => {
      let res;
      try {
        res = await doFetch(`${API_BASE}/cgi-bin/stable_token`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ grant_type: 'client_credential', appid: appId, secret, force_refresh: Boolean(force) }),
          signal: signal()
        });
      } catch (err) {
        throw new WxSecurityError('UNREACHABLE', '微信接口不可达', { cause: err && err.name });
      }
      if (!res || res.ok === false) {
        throw new WxSecurityError('UNREACHABLE', '微信接口返回异常状态', { status: res && res.status });
      }
      let data;
      try {
        data = await res.json();
      } catch {
        throw new WxSecurityError('BAD_RESPONSE', '微信接口返回内容无法解析');
      }
      if (!data || !data.access_token) throw errcodeError(data || {});
      const ttl = Number(data.expires_in || 7200);
      cache = { token: data.access_token, expiresAt: now() + Math.max(60, ttl) * 1000 };
      return cache.token;
    })().finally(() => { inflight = null; });

    return inflight;
  }

  /** 统一请求：token 失效时强制换一次再试，其他错误直接上抛 */
  async function callWithToken(pathname, init, retried = false) {
    const token = await acquireToken(retried);
    const sep = pathname.includes('?') ? '&' : '?';
    let res;
    try {
      res = await doFetch(`${API_BASE}${pathname}${sep}access_token=${encodeURIComponent(token)}`, { ...init, signal: signal() });
    } catch (err) {
      throw new WxSecurityError('UNREACHABLE', '微信内容安全接口不可达', { cause: err && err.name });
    }
    if (!res || res.ok === false) {
      throw new WxSecurityError('UNREACHABLE', '微信内容安全接口返回异常状态', { status: res && res.status });
    }
    let data;
    try {
      data = await res.json();
    } catch {
      throw new WxSecurityError('BAD_RESPONSE', '微信内容安全返回内容无法解析');
    }
    if (data && data.errcode && TOKEN_ERRCODES.has(Number(data.errcode)) && !retried) {
      cache = { token: '', expiresAt: 0 };
      return callWithToken(pathname, init, true);
    }
    if (data && data.errcode) throw errcodeError(data);
    return data || {};
  }

  /**
   * 文本检测。
   * @returns {Promise<{verdict:'pass'|'block', reason?:string, label?:number, needsReview?:boolean}>}
   */
  async function checkText({ content = '', openid = '', scene: sceneOverride } = {}) {
    const text = String(content || '').trim();
    if (!text) return { verdict: 'pass' };
    if (!openid) throw new WxSecurityError('OPENID_REQUIRED', '文本检测需要作者 openid');

    const data = await callWithToken('/wxa/msg_sec_check', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ content: text.slice(0, 2500), version: 2, scene: sceneOverride || scene, openid })
    }).catch((err) => {
      // 旧版口径用 87014 表示「含违法违规内容」，新版走 result.suggest；两种都要认
      if (err instanceof WxSecurityError && err.extra && Number(err.extra.errcode) === 87014) {
        return { result: { suggest: 'risky', label: 20006 } };
      }
      throw err;
    });

    const result = data.result || {};
    if (result.suggest === 'pass') return { verdict: 'pass' };
    if (result.suggest === 'risky') {
      return { verdict: 'block', reason: reasonForLabel(result.label), label: Number(result.label) || 0 };
    }
    if (result.suggest === 'review') {
      // 首期没有人工复核队列：复核态按不通过处理，避免默认放行
      return { verdict: 'block', reason: '待人工复核', label: Number(result.label) || 0, needsReview: true };
    }
    throw new WxSecurityError('BAD_RESPONSE', '文本检测结果缺少 suggest 字段');
  }

  /**
   * 图片检测（原始字节）。
   * 只接受 PNG/JPG 且 ≤1MB：这两种是官方同步接口支持的范围；
   * WebP 与超限图片一律报错，由调用方按 fail-closed 处理，不做静默降级。
   */
  async function checkImage({ buffer, contentType = 'image/png', filename = 'image.png' } = {}) {
    if (!Buffer.isBuffer(buffer) || !buffer.length) {
      throw new WxSecurityError('IMAGE_EMPTY', '图片内容为空');
    }
    if (!IMAGE_TYPES.has(String(contentType))) {
      throw new WxSecurityError('IMAGE_UNSUPPORTED', '图片格式暂不支持机审', { contentType: String(contentType) });
    }
    if (buffer.length > IMAGE_MAX_BYTES) {
      throw new WxSecurityError('IMAGE_TOO_LARGE', '图片超过 1MB，暂不支持机审', { bytes: buffer.length });
    }

    const form = new FormData();
    form.append('media', new Blob([buffer], { type: contentType }), filename);

    try {
      await callWithToken('/wxa/img_sec_check', { method: 'POST', body: form });
    } catch (err) {
      // 同步图片接口用 87014 表示违规；mapper 会把它归入 PROVIDER_ERROR，这里还原为拦截
      if (err instanceof WxSecurityError && err.extra && Number(err.extra.errcode) === 87014) {
        return { verdict: 'block', reason: '违法违规', label: 87014 };
      }
      throw err;
    }
    return { verdict: 'pass' };
  }

  return { configured, checkText, checkImage, mode: 'wechat' };
}

/**
 * 适配 safety.js 的 provider 契约。
 * `readImage(url)` 由调用方注入，只读本地上传目录；读不到就报错（不可验证 = 不发布）。
 */
function createWechatModerationProvider(opts = {}) {
  const { readImage, logger } = opts;
  const client = createWechatSecurity(opts);
  const provider = {
    name: 'wechat-content-security',
    async check({ kind = 'post', text = '', images = [], openid = '' } = {}) {
      if (text) {
        const verdict = await client.checkText({ content: text, openid });
        if (verdict.verdict !== 'pass') return verdict;
      }
      const list = Array.isArray(images) ? images : [];
      for (let i = 0; i < list.length; i += 1) {
        const url = list[i] && (list[i].url || list[i]);
        const file = typeof readImage === 'function' ? readImage(url) : null;
        if (!file) {
          throw new WxSecurityError('IMAGE_UNVERIFIABLE', '图片不在本机上传目录，无法机审', { index: i + 1, kind });
        }
        const verdict = await client.checkImage({
          buffer: file.buffer,
          contentType: file.contentType,
          filename: file.name || 'image.png'
        });
        if (verdict.verdict !== 'pass') return { ...verdict, imageIndex: i + 1 };
      }
      return { verdict: 'pass' };
    },
    async checkImage({ buffer, contentType, filename, kind = 'avatar' } = {}) {
      const verdict = await client.checkImage({ buffer, contentType, filename });
      if (verdict.verdict !== 'pass') return verdict;
      return { verdict: 'pass' };
    },
    _client: client
  };
  if (logger) {
    logger.info('moderation_provider_ready', { provider: provider.name, configured: client.configured });
  }
  return provider;
}

module.exports = {
  API_BASE,
  IMAGE_MAX_BYTES,
  WxSecurityError,
  createWechatSecurity,
  createWechatModerationProvider,
  reasonForLabel
};
