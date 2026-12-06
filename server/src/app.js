'use strict';

const { registerSafety } = require('./safety');
const { registerSessions } = require('./sessions');
const { registerCommunity } = require('./community');
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

const { loadConfig } = require('./config');
const { openDb, tx, SCHEMA_VERSION } = require('./db');
const { createWxClient, WxAuthError } = require('./wx');
const { createAlertSink, createLogger, sanitizeRoute } = require('./logger');
const { createWechatModerationProvider } = require('./wx-security');
const {
  HttpError, sendJson, sendError, readBody, createRouter, parseUrl
} = require('./http');
const {
  issueSession, authenticate, revokeSession, toPublicUser, newUserId
} = require('./auth');
const { validateProfile, charLength } = require('./validate');
const { registerPets } = require('./pets');
const { registerRequests } = require('./requests');
const { registerFulfillment } = require('./fulfillment');
const { registerNotifications } = require('./notifications');
const { registerOps } = require('./ops');
const { registerAnalyticsRoutes, createAnalytics } = require('./analytics');
const { createUploadStore, registerUploadRoutes, IMAGE_SIGNATURES } = require('./uploads');

const WX_ERROR_STATUS = {
  CODE_REQUIRED: 400,
  CODE_INVALID: 400,
  WX_LOGIN_FAILED: 401,
  WX_NOT_CONFIGURED: 503,
  WX_UNREACHABLE: 502,
  WX_BAD_RESPONSE: 502
};

function createApp(overrides = {}) {
  const config = loadConfig(process.env, overrides);
  const db = openDb(config.dbPath);
  const wx = createWxClient(config);
  const router = createRouter();
  fs.mkdirSync(config.uploadDir, { recursive: true });

  const clock = typeof overrides.now === 'function' ? overrides.now : () => Date.now();

  /** 健康档案保存后的钩子：由 pets.js 调用，按新日期重排提醒（旧任务由 planReminders 作废） */
  const onHealthSaved = (pet) => {
    if (!pet) return;
    notifications.planReminders(pet);
  };
  const nowMs = () => clock();
  const nowIso = () => new Date(nowMs()).toISOString();

  // DEV12：受管上传资源仓库（状态、归属、引用），上传路由在 safety 就绪后再挂
  const uploads = createUploadStore({ db, config, nowIso });

  // DEV10：关键埋点实例。路由入口在派发处注入 ctx.track，内部任务用 analytics.record
  const analytics = createAnalytics({ db, nowIso });

  // DEV10 follow-up：结构化日志与告警。日志写 stdout（JSONL），告警写文件并可选 webhook
  const alertSink = createAlertSink({
    file: config.alertFile,
    webhookUrl: config.alertWebhookUrl,
    timeoutMs: config.alertWebhookTimeoutMs
  });
  const logger = createLogger({ service: 'api', alertSink, level: config.logLevel });

  /* ----------------------------- 路由 ----------------------------- */

  router.add('GET', '/health', async (ctx) => {
    sendJson(ctx.res, 200, {
      ok: true,
      schemaVersion: SCHEMA_VERSION,
      authMode: config.authMode,
      wxConfigured: Boolean(config.wxAppId && config.wxSecret),
      moderationMode: config.moderationMode,
      time: nowIso()
    });
  });

  // 登录：先换 openid，成功后才写入。失败一律不落库。
  router.add('POST', '/api/auth/login', async (ctx) => {
    const body = await readBody(ctx.req);
    const code = typeof body.code === 'string' ? body.code : '';

    let identity;
    try {
      identity = await wx.exchangeCode(code);
    } catch (err) {
      if (err instanceof WxAuthError) {
        const status = WX_ERROR_STATUS[err.code] || 400;
        throw new HttpError(status, err.code, err.message, err.extra);
      }
      throw err;
    }

    const result = tx(db, () => {
      const existing = db.prepare('SELECT * FROM users WHERE openid = ?').get(identity.openid);
      const at = nowIso();

      if (existing) {
        db.prepare('UPDATE users SET last_login_at = ? WHERE id = ?').run(at, existing.id);
        const session = issueSession(db, existing.id, config.sessionTtlDays);
        return { isNew: false, user: existing, session };
      }

      const id = newUserId();
      const nickname = `宠爪用户${String(crypto.randomInt(1000, 9999))}`;
      db.prepare(
        `INSERT INTO users (id, openid, nickname, avatar_url, bio, profile_completed, created_at, updated_at, last_login_at)
         VALUES (?, ?, ?, '', '', 0, ?, ?, ?)`
      ).run(id, identity.openid, nickname, at, at, at);
      const user = db.prepare('SELECT * FROM users WHERE id = ?').get(id);
      const session = issueSession(db, id, config.sessionTtlDays);
      return { isNew: true, user, session };
    });

    ctx.track('login_success', {
      login_method: config.authMode === 'mock' ? 'mock' : 'wechat',
      is_new: result.isNew
    }, { userId: result.user.id });

    sendJson(ctx.res, 200, {
      token: result.session.token,
      expiresAt: result.session.expiresAt,
      isNew: result.isNew,
      user: toPublicUser(result.user)
    });
  });

  router.add('POST', '/api/auth/logout', async (ctx) => {
    const { token } = authenticate(db, ctx.req);
    revokeSession(db, token);
    sendJson(ctx.res, 200, { ok: true });
  });

  router.add('GET', '/api/session', async (ctx) => {
    const { user } = authenticate(db, ctx.req);
    sendJson(ctx.res, 200, { user });
  });

  // DEV07：站内消息、订阅模板授权与健康提醒（表结构、去重与到点扫描见 notifications.js）
  const notifications = registerNotifications(router, {
    db,
    config,
    nowMs,
    nowIso,
    analytics,
    // 测试与本地取证可注入发送器，默认走微信适配器（mock 模式只模拟，不触网）
    wechatSend: typeof overrides.wechatSend === 'function' ? overrides.wechatSend : createWechatSender(config, db)
  });

  // DEV09：运营鉴权、统一工单、处置回执与审计（表结构与路由见 ops.js）
  const ops = registerOps(router, { db, config, nowMs, nowIso, notifications });

  // DEV10：关键埋点（PRD 12.1/12.2）。事件名与属性走白名单，值级脱敏，见 analytics.js
  registerAnalyticsRoutes(router, { db, analytics, staffOf: ops.staffOf });

  // DEV08：内容安全、举报、拉黑与注销（路由与表结构见 safety.js）
  const safety = registerSafety(router, { db, config, nowMs, nowIso, ops, logger, uploads });

  // DEV10 follow-up：MODERATION_MODE=wechat 时把真实微信内容安全接到同一条流水线。
  // 凭据缺失不阻止启动（读请求仍可用），但所有发布都会 fail-closed 地停在「未发布」。
  if (config.moderationMode === 'wechat') {
    const provider = createWechatModerationProvider({
      appId: config.wxAppId,
      secret: config.wxSecret,
      timeoutMs: config.moderationTimeoutMs,
      scene: config.moderationScene,
      fetchImpl: (config.moderation && config.moderation.fetchImpl) || null,
      readImage: safety.readUpload,
      logger
    });
    config.moderation = { ...(config.moderation || {}), provider };
    if (!config.wxAppId || !config.wxSecret) {
      logger.alert('critical', 'MODERATION_NOT_CONFIGURED', '已选择微信内容安全但缺少 WX_APPID / WX_SECRET，发布将保持未发布', {
        required: ['WX_APPID', 'WX_SECRET']
      });
    }
  }

  // DEV12：社区图片受管上传。机审在落盘之前，未通过的图不写磁盘（路由见 uploads.js）
  registerUploadRoutes(router, { db, store: uploads, checkImage: safety.checkImage, config, logger });

  // DEV03：社区发布、信息流与互动（路由与表结构见 community.js）
  const community = registerCommunity(router, { db, config, nowMs, nowIso, safety, uploads });

  // DEV05：订单临时会话、地址主动分享与健康摘要联动（状态口径见 order-state.js）
  registerSessions(router, { db, config, nowMs, nowIso, notifications, safety });

  router.add('GET', '/api/me', async (ctx) => {
    const { user } = authenticate(db, ctx.req);
    sendJson(ctx.res, 200, { user, stats: { pets: 0, requests: 0, posts: 0 } });
  });

  router.add('PATCH', '/api/me', async (ctx) => {
    const { user } = authenticate(db, ctx.req);
    const body = await readBody(ctx.req);
    const parsed = validateProfile(body);
    if (!parsed.ok) {
      throw new HttpError(400, 'VALIDATION_FAILED', '资料填写有误，请检查后重试', parsed.fields);
    }

    // 内容安全闸门：命中即拒绝写入，旧值天然保留（产品决定 Q3）
    const guard = await safety.guardProfile(user, parsed.patch);
    if (guard) {
      throw new HttpError(guard.status, guard.code, guard.message, {
        ...guard.fields,
        effectiveNickname: guard.effectiveNickname
      });
    }

    const sets = [];
    const values = [];
    if ('nickname' in parsed.patch) { sets.push('nickname = ?'); values.push(parsed.patch.nickname); }
    if ('bio' in parsed.patch) { sets.push('bio = ?'); values.push(parsed.patch.bio); }
    if ('avatarUrl' in parsed.patch) { sets.push('avatar_url = ?'); values.push(parsed.patch.avatarUrl); }
    sets.push('profile_completed = ?');
    values.push(1);
    sets.push('updated_at = ?');
    values.push(nowIso());

    db.prepare(`UPDATE users SET ${sets.join(', ')} WHERE id = ?`).run(...values, user.id);
    const row = db.prepare('SELECT * FROM users WHERE id = ?').get(user.id);
    sendJson(ctx.res, 200, { user: toPublicUser(row) });
  });

  // 头像：客户端 chooseAvatar 得到临时文件 → base64 上传 → 落盘并更新资料
  router.add('POST', '/api/me/avatar', async (ctx) => {
    const { user } = authenticate(db, ctx.req);
    const body = await readBody(ctx.req, 6 * 1024 * 1024);
    const raw = typeof body.data === 'string' ? body.data : '';
    const base64 = raw.startsWith('data:') ? raw.slice(raw.indexOf(',') + 1) : raw;
    if (!base64) throw new HttpError(400, 'AVATAR_EMPTY', '未收到头像数据');

    let buf;
    try {
      buf = Buffer.from(base64, 'base64');
    } catch {
      throw new HttpError(400, 'AVATAR_INVALID', '头像数据无法解析');
    }
    if (!buf.length) throw new HttpError(400, 'AVATAR_INVALID', '头像数据为空');
    if (buf.length > config.maxAvatarBytes) {
      throw new HttpError(413, 'AVATAR_TOO_LARGE', '头像不能超过 2MB');
    }

    const sig = IMAGE_SIGNATURES.find((s) => s.test(buf));
    if (!sig) throw new HttpError(415, 'AVATAR_TYPE', '只支持 PNG / JPG / WebP 图片');

    // 机审在落盘之前：不通过或检测不可用都不写文件，旧头像原样保留（fail-closed）
    const verdict = await safety.checkImage({
      buffer: buf,
      contentType: sig.mime,
      filename: `${user.id}.${sig.ext}`,
      userId: user.id,
      kind: 'avatar'
    });
    if (verdict.blocked) {
      throw new HttpError(422, 'MODERATION_BLOCKED', '头像未通过审核，请更换图片', {
        reason: verdict.reason,
        appeal: true
      });
    }

    const name = `${user.id}-${Date.now()}-${crypto.randomBytes(4).toString('hex')}.${sig.ext}`;
    fs.writeFileSync(path.join(config.uploadDir, name), buf);

    const oldUrl = user.avatarUrl || '';
    const url = `/uploads/${name}`;
    db.prepare('UPDATE users SET avatar_url = ?, updated_at = ? WHERE id = ?').run(url, nowIso(), user.id);
    removeUpload(config.uploadDir, oldUrl);

    const row = db.prepare('SELECT * FROM users WHERE id = ?').get(user.id);
    sendJson(ctx.res, 200, { user: toPublicUser(row), url });
  });

  // DEV02：多宠档案、健康资料与按单授权（路由与表结构见 pets.js）
  registerPets(router, { db, tx, config, nowMs, nowIso, onHealthSaved });

  // DEV04：需求发布、申请与原子选人（路由与表结构见 requests.js）
  registerRequests(router, { db, tx, config, nowMs, nowIso, notifications, safety });

  // DEV06：履约状态、协商取消与互评信用（状态口径见 order-state.js）
  const fulfillment = registerFulfillment(router, { db, tx, config, nowMs, nowIso, notifications, ops, safety });


  /* ----------------------------- 静态头像 ----------------------------- */

  async function serveUpload(ctx) {
    const name = ctx.params.name;
    if (!/^[A-Za-z0-9._-]+\.(png|jpg|webp)$/.test(name)) {
      throw new HttpError(404, 'NOT_FOUND', '文件不存在');
    }
    // DEV12：登记过但未通过机审的资源一律不可访问（未登记的是历史头像，保持兼容）
    if (!uploads.isPubliclyReadable(name)) {
      throw new HttpError(404, 'NOT_FOUND', '文件不存在');
    }
    const file = path.join(config.uploadDir, name);
    if (!file.startsWith(config.uploadDir) || !fs.existsSync(file)) {
      throw new HttpError(404, 'NOT_FOUND', '文件不存在');
    }
    const ext = path.extname(name).slice(1);
    const type = ext === 'png' ? 'image/png' : ext === 'webp' ? 'image/webp' : 'image/jpeg';
    const stat = fs.statSync(file);
    ctx.res.writeHead(200, {
      'content-type': type,
      'content-length': stat.size,
      'cache-control': 'public, max-age=86400'
    });
    fs.createReadStream(file).pipe(ctx.res);
  }

  /* --------------------------- 运营后台静态页 --------------------------- */

  const OPS_DIR = path.resolve(__dirname, '..', '..', 'ops');
  const OPS_TYPES = {
    '.html': 'text/html; charset=utf-8',
    '.js': 'application/javascript; charset=utf-8',
    '.css': 'text/css; charset=utf-8',
    '.svg': 'image/svg+xml'
  };

  async function serveOps(pathname, res) {
    const rel = pathname.replace(/^\/ops\/?/, '') || 'index.html';
    if (!/^[A-Za-z0-9._/-]+$/.test(rel) || rel.includes('..')) {
      throw new HttpError(404, 'NOT_FOUND', '文件不存在');
    }
    const file = path.join(OPS_DIR, rel);
    if (!file.startsWith(OPS_DIR) || !fs.existsSync(file) || !fs.statSync(file).isFile()) {
      throw new HttpError(404, 'NOT_FOUND', '文件不存在');
    }
    const stat = fs.statSync(file);
    ctxResWrite(res, file, stat);
  }

  function ctxResWrite(res, file, stat) {
    const ext = path.extname(file);
    res.writeHead(200, {
      'content-type': OPS_TYPES[ext] || 'text/plain; charset=utf-8',
      'content-length': stat.size,
      'cache-control': 'no-store',
      'x-frame-options': 'DENY',
      'referrer-policy': 'no-referrer'
    });
    fs.createReadStream(file).pipe(res);
  }

  /* ----------------------------- 派发 ----------------------------- */

  const server = http.createServer(async (req, res) => {
    const url = parseUrl(req);
    const pathname = url.pathname;

    try {
      if (req.method === 'GET' && (pathname === '/ops' || pathname.startsWith('/ops/'))) {
        await serveOps(pathname, res);
        return;
      }
      if (req.method === 'GET' && pathname.startsWith('/uploads/')) {
        const params = { name: pathname.slice('/uploads/'.length) };
        await serveUpload({ req, res, params });
        return;
      }

      const hit = router.find(req.method, pathname);
      if (!hit) {
        if (req.method === 'GET' && (pathname === '/' || pathname === '/api')) {
          sendJson(res, 200, { service: 'pet-pawsome-api', schemaVersion: SCHEMA_VERSION });
          return;
        }
        throw new HttpError(404, 'NOT_FOUND', '接口不存在');
      }

      await hit.handler({
        req,
        res,
        params: hit.params,
        query: url.searchParams,
        // 埋点入口：事件名与属性都过白名单，失败不影响主流程
        track: (name, props, meta) => analytics.track(req, name, props, meta)
      });
    } catch (err) {
      if (!(err instanceof HttpError) && !(err instanceof WxAuthError)) {
        // 只记方法、模板化路由与错误名/码：不打印请求体，也不打印 err.message（可能含用户输入）
        logger.error('request_failed', {
          method: req.method,
          route: sanitizeRoute(pathname),
          errorName: (err && err.name) || 'Error',
          errorCode: (err && err.code) || ''
        });
      } else if (err instanceof HttpError && err.status >= 500) {
        logger.warn('request_failed', {
          method: req.method,
          route: sanitizeRoute(pathname),
          status: err.status,
          errorCode: err.code
        });
      }
      if (!res.headersSent) sendError(res, err);
    }
  });

  server.requestTimeout = 15000;

  /**
   * 一次完整扫描：内容重试、订单时限、提醒到点。
   * 三个子任务各自带条件更新，重复执行与并发执行都不会产生第二条结果。
   */
  async function runSweep() {
    const moderation = await safety.sweep();
    const orders = fulfillment.sweepOrderTimeouts();
    const reminders = await notifications.sweepReminders();
    // 异常订单：已确认、开始后 24 小时无状态变化，进运营队列（不自动判定违约）
    const abnormalOrders = ops.sweepAbnormalOrders();
    // DEV12：清理没被任何帖子引用的过期图片（提交了没发、上传后换图、删帖后过期）
    const orphanUploads = uploads.cleanupOrphans();
    // 幂等槽按 7 天过期，避免每张帖子留一条永久记录
    const idempotency = community.sweepIdempotency();
    return { moderation, orders, reminders, abnormalOrders, orphanUploads, idempotency };
  }

  return {
    config,
    db,
    server,
    logger,
    alertSink,
    uploads,
    // 兼容既有调用与断言：返回值仍是本轮重试的内容条数
    sweep: async () => (await runSweep()).moderation,
    sweepReport: runSweep,
    notifications,
    close() {
      try { db.close(); } catch { /* 已关闭 */ }
    }
  };
}

/**
 * 微信订阅消息发送适配器。
 *
 * 三种结果：
 *  - mock：本地模拟，只返回 simulated=true，由 notifications.js 记录「模拟已发送」，不触网；
 *  - 未配置 WX_APPID / WX_SECRET / 模板 ID：返回 not_configured，不消耗用户授权配额；
 *  - 已配置：按官方 subscribe/send 形态调用，失败只记 failed，不重试、不补发。
 *
 * 真实分支未与微信联调（无小程序资质），线上启用前需按真实模板 ID 复核字段。
 */
function createWechatSender(cfg, db) {
  let cache = { token: '', expiresAt: 0 };
  const TEMPLATE_ENV = {
    health_reminder: cfg.wxTemplateHealth,
    order_status: cfg.wxTemplateOrder,
    review_invite: cfg.wxTemplateReview
  };

  async function accessToken() {
    if (cache.token && cache.expiresAt > Date.now() + 60 * 1000) return cache.token;
    const url = `https://api.weixin.qq.com/cgi-bin/token?grant_type=client_credential&appid=${encodeURIComponent(cfg.wxAppId)}&secret=${encodeURIComponent(cfg.wxSecret)}`;
    const res = await fetch(url);
    const body = await res.json();
    if (!body || !body.access_token) throw new Error('WX_TOKEN_FAILED');
    cache = { token: body.access_token, expiresAt: Date.now() + Number(body.expires_in || 7200) * 1000 };
    return cache.token;
  }

  return async function wechatSend({ userId, templateKey, relatedId }) {
    if (cfg.authMode === 'mock') return { ok: true, simulated: true };
    if (!cfg.wxAppId || !cfg.wxSecret) return { ok: false, reason: 'not_configured' };
    const templateId = TEMPLATE_ENV[templateKey];
    if (!templateId) return { ok: false, reason: 'not_configured' };

    const row = db.prepare('SELECT openid FROM users WHERE id = ?').get(userId);
    if (!row || !row.openid) return { ok: false, reason: 'no_openid' };

    try {
      const token = await accessToken();
      const res = await fetch(`https://api.weixin.qq.com/cgi-bin/message/subscribe/send?access_token=${encodeURIComponent(token)}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          touser: row.openid,
          template_id: templateId,
          page: 'pages/messages/index',
          data: { thing1: { value: '平台提醒' }, thing2: { value: String(relatedId || '') } }
        })
      });
      const body = await res.json();
      if (!body || body.errcode !== 0) return { ok: false, reason: `wx_${body && body.errcode}` };
      return { ok: true, simulated: false };
    } catch {
      return { ok: false, reason: 'wx_unreachable' };
    }
  };
}

function removeUpload(dir, url) {
  if (!url || !url.startsWith('/uploads/')) return;
  const name = url.slice('/uploads/'.length);
  if (!/^[A-Za-z0-9._-]+$/.test(name)) return;
  try { fs.unlinkSync(path.join(dir, name)); } catch { /* 文件可能已不存在 */ }
}

module.exports = { createApp };
