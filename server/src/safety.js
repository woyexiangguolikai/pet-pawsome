'use strict';

/**
 * DEV08 · 内容安全、用户举报与隐私控制（#8）
 *
 * 范围：文本/图片机审流水线（超时隔离、1/5/30 重试、版本去重）、举报去重与证据、
 *       拉黑与禁言/封禁的效果、注销回执与受限收尾入口。
 *
 * 边界：
 *  - 检测服务为可注入适配器（默认本地规则引擎）。本单**未接入微信内容安全服务**，
 *    因此「真实检测服务联调」不在本单通过项内。
 *  - 会话消息（#5）、运营后台页面与数据删除执行（#9）不在本单；本单只交付接口与用户可见状态。
 *  - 不实现支付、担保、轨迹追踪。
 */

const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { HttpError, sendJson, readBody } = require('./http');
const { authenticate } = require('./auth');
const { OPS_MEMBERS_DDL } = require('./ops');

const REASONS = ['违法违规', '骚扰', '隐私泄露', '站外引流', '其他'];
const RETRY_PLAN = [60 * 1000, 5 * 60 * 1000, 30 * 60 * 1000];
const MAX_ATTEMPTS = 4; // 首次 + 第 1/5/30 分钟
const REPORT_WINDOW_MS = 24 * 60 * 60 * 1000;
const DEFAULT_NICKNAME = '宠爪用户';
/** 举报处置结果文案：与运营端 ACTIONS.report 保持一致，当事人只看到结果与说明 */
const REPORT_ACTION_LABELS = {
  block_content: '屏蔽内容并提醒作者',
  keep_content: '维持内容，不处置',
  warn_author: '警告作者',
  restrict_author: '限制作者发布 7 天',
  ban_author: '封禁作者'
};

const SCHEMA = `
CREATE TABLE IF NOT EXISTS content_items (
  id            TEXT PRIMARY KEY,
  author_id     TEXT NOT NULL,
  kind          TEXT NOT NULL,
  text          TEXT NOT NULL DEFAULT '',
  images        TEXT NOT NULL DEFAULT '[]',
  status        TEXT NOT NULL DEFAULT 'pending',
  version       INTEGER NOT NULL DEFAULT 1,
  block_reason  TEXT,
  block_index   INTEGER,
  parent_id     TEXT,
  created_at    TEXT NOT NULL,
  published_at  TEXT,
  deleted_at    TEXT
);
CREATE INDEX IF NOT EXISTS idx_content_parent ON content_items(parent_id);

CREATE TABLE IF NOT EXISTS moderation_jobs (
  id              TEXT PRIMARY KEY,
  content_id      TEXT NOT NULL,
  content_version INTEGER NOT NULL,
  attempts        INTEGER NOT NULL DEFAULT 0,
  state           TEXT NOT NULL DEFAULT 'pending',
  first_failed_at TEXT,
  next_at         TEXT,
  last_error      TEXT,
  created_at      TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_jobs_due ON moderation_jobs(state, next_at);

CREATE TABLE IF NOT EXISTS reports (
  id           TEXT PRIMARY KEY,
  reporter_id  TEXT NOT NULL,
  target_type  TEXT NOT NULL,
  target_id    TEXT NOT NULL,
  reason       TEXT NOT NULL,
  note         TEXT NOT NULL DEFAULT '',
  evidence     TEXT NOT NULL DEFAULT '[]',
  status       TEXT NOT NULL DEFAULT 'open',
  assignee_id  TEXT,
  created_at   TEXT NOT NULL,
  closed_at    TEXT
);
CREATE INDEX IF NOT EXISTS idx_reports_dedupe ON reports(reporter_id, target_type, target_id);

CREATE TABLE IF NOT EXISTS blocks (
  blocker_id TEXT NOT NULL,
  blocked_id TEXT NOT NULL,
  created_at TEXT NOT NULL,
  PRIMARY KEY (blocker_id, blocked_id)
);

CREATE TABLE IF NOT EXISTS sanctions (
  id         TEXT PRIMARY KEY,
  user_id    TEXT NOT NULL,
  type       TEXT NOT NULL,
  reason     TEXT NOT NULL,
  actor_id   TEXT,
  created_at TEXT NOT NULL,
  lifted_at  TEXT,
  expires_at TEXT,
  case_id    TEXT,
  lifted_by  TEXT
);

CREATE TABLE IF NOT EXISTS safety_orders (
  id           TEXT PRIMARY KEY,
  owner_id     TEXT NOT NULL,
  provider_id  TEXT,
  status       TEXT NOT NULL DEFAULT 'confirmed',
  address_suspended_at TEXT,
  frozen_at    TEXT
);

CREATE TABLE IF NOT EXISTS safety_tickets (
  id         TEXT PRIMARY KEY,
  user_id    TEXT NOT NULL,
  order_id   TEXT,
  status     TEXT NOT NULL DEFAULT 'open',
  notice     TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS profile_versions (
  id         TEXT PRIMARY KEY,
  user_id    TEXT NOT NULL,
  field      TEXT NOT NULL,
  value      TEXT NOT NULL,
  status     TEXT NOT NULL,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS account_deletions (
  id            TEXT PRIMARY KEY,
  user_id       TEXT NOT NULL,
  status        TEXT NOT NULL DEFAULT 'received',
  receipt       TEXT NOT NULL,
  created_at    TEXT NOT NULL
);
`;

/* ------------------------------ 检测适配器 ------------------------------ */

const TEXT_RULES = [
  { reason: '站外引流', test: (t) => /(加|扫)[^，。]{0,3}(微信|vx|VX|威信)|微信联系|加\s*[Vv]|站外|私聊下单/.test(t) },
  { reason: '骚扰', test: (t) => /(傻[逼比瓜]|蠢货|滚开|去死|废物)/.test(t) },
  { reason: '隐私泄露', test: (t) => /(身份证\s*\d|银行卡|1[3-9]\d{9})/.test(t) },
  { reason: '违法违规', test: (t) => /(代开发票|办证|博彩|赌博)/.test(t) }
];

function localCheck(input) {
  const text = String(input.text || '');
  for (const rule of TEXT_RULES) {
    if (rule.test(text)) return { verdict: 'block', reason: rule.reason };
  }
  const images = Array.isArray(input.images) ? input.images : [];
  for (let i = 0; i < images.length; i += 1) {
    const img = images[i] || {};
    if (img.qrcode || /qr|qrcode/i.test(String(img.url || ''))) {
      return { verdict: 'block', reason: '隐私泄露', imageIndex: i + 1 };
    }
  }
  return { verdict: 'pass' };
}

function createLocalProvider() {
  return {
    name: 'local-rules',
    check: async (input) => localCheck(input),
    /**
     * 本地开发没有字节级能力，只能拿原始文件名做一次廉价拦截（与 check 的图片规则同源）。
     * 真正的像素级检测只在 MODERATION_MODE=wechat 时生效，验收文档里写明了这一差别。
     */
    checkImage: async ({ filename = '' } = {}) => (
      /qr|qrcode/i.test(String(filename)) ? { verdict: 'block', reason: '隐私泄露' } : { verdict: 'pass' }
    )
  };
}

/**
 * 受管上传路径：只有本机上传目录里的图片才能被机审读取，
 * 也只有这种形态允许写进 avatar_url。外部 URL、临时文件路径、data: 一律不接受，
 * 否则「换一张图」就能绕过机审把内容放出去。
 *
 * 判定口径与 DEV12 的上传资源模块共用一份（uploads.js），避免两条正则漂移。
 */
const { MANAGED_UPLOAD, isManagedUpload: isManagedUploadUrl, imageProblem } = require('./uploads');

function withTimeout(promise, ms) {
  let timer;
  const guard = new Promise((_, reject) => {
    timer = setTimeout(() => {
      const err = new Error('moderation timeout');
      err.code = 'TIMEOUT';
      reject(err);
    }, ms);
    if (timer.unref) timer.unref();
  });
  return Promise.race([promise, guard]).finally(() => clearTimeout(timer));
}

/* ------------------------------ 注册 ------------------------------ */

function registerSafety(router, deps) {
  const { db, config, nowMs, nowIso, ops, logger, uploads } = deps;
  db.exec(SCHEMA);
  db.exec(OPS_MEMBERS_DDL); // 与 ops.js 同一份定义，幂等；单独注册本模块时也能用

  const cfg = {
    timeoutMs: (config.moderation && config.moderation.timeoutMs) || 10000,
    retryPlanMs: (config.moderation && config.moderation.retryPlanMs) || RETRY_PLAN
  };
  const localProvider = createLocalProvider();
  // 适配器在调用时解析，便于运行期替换（服务恢复/降级）
  const provider = () => (config.moderation && config.moderation.provider) || localProvider;

  const uploadDir = config.uploadDir || path.join(config.dataDir || '', 'uploads');

  /** 只认上传目录里的直接子文件，读不到就返回 null：不可验证的图片不发布 */
  function readUpload(url) {
    if (!isManagedUploadUrl(url)) return null;
    const name = url.slice('/uploads/'.length);
    const file = path.join(uploadDir, name);
    if (!file.startsWith(uploadDir) || !fs.existsSync(file) || !fs.statSync(file).isFile()) return null;
    const ext = path.extname(name).slice(1).toLowerCase();
    const contentType = ext === 'png' ? 'image/png' : ext === 'webp' ? 'image/webp' : 'image/jpeg';
    return { buffer: fs.readFileSync(file), contentType, name };
  }

  /** 微信 v2 文本检测必带 openid；本地规则适配器会忽略它 */
  function openidOf(userId) {
    if (!userId) return '';
    try {
      const row = db.prepare('SELECT openid FROM users WHERE id = ?').get(userId);
      return (row && row.openid) || '';
    } catch {
      return '';
    }
  }

  function alertIfPresent(level, code, message, context) {
    if (logger && typeof logger.alert === 'function') logger.alert(level, code, message, context);
  }

  /** 适配器调用统一入口：加超时、补 openid，异常原样上抛由调用方决定降级 */
  function runProvider(kind, { text = '', images = [], userId = null } = {}) {
    return withTimeout(
      Promise.resolve().then(() => provider().check({
        kind, text, images, openid: openidOf(userId)
      })),
      cfg.timeoutMs
    );
  }

  function toVerdict(verdict) {
    if (verdict && verdict.verdict === 'pass') return { blocked: false };
    return {
      blocked: true,
      reason: (verdict && verdict.reason) || '其他',
      label: (verdict && verdict.label) || null,
      needsReview: Boolean(verdict && verdict.needsReview),
      imageIndex: (verdict && verdict.imageIndex) || null
    };
  }

  /**
   * 文本检测（供除帖子/评论之外的入口复用：评价、会话消息、昵称）。
   * 检测不可用一律 503，不静默放行 —— 未检测内容不进入公开面。
   */
  async function checkText({ text = '', userId = null, kind = 'comment' } = {}) {
    if (!String(text || '').trim()) return { blocked: false };
    try {
      return toVerdict(await runProvider(kind, { text, userId }));
    } catch (err) {
      alertIfPresent('error', 'MODERATION_UNAVAILABLE', '文本检测不可用，已拒绝写入', {
        kind, code: (err && err.code) || 'FAILED'
      });
      throw new HttpError(503, 'MODERATION_UNAVAILABLE', '内容检测暂不可用，请稍后重试');
    }
  }

  /**
   * 图片检测（原始字节）。本地规则适配器没有字节级能力，返回 pass；
   * 一旦切到微信适配器，检测失败即 503，调用方必须在落盘/发布之前调用。
   */
  async function checkImage({ buffer, contentType, filename, userId = null, kind = 'avatar' } = {}) {
    const active = provider();
    if (typeof active.checkImage !== 'function') return { blocked: false };
    try {
      const verdict = await withTimeout(
        Promise.resolve().then(() => active.checkImage({ buffer, contentType, filename, kind, openid: openidOf(userId) })),
        cfg.timeoutMs
      );
      return toVerdict(verdict);
    } catch (err) {
      // 格式/体积不在机审支持范围内：明确告诉用户换图，而不是笼统报「服务不可用」
      if (err && (err.code === 'IMAGE_UNSUPPORTED' || err.code === 'IMAGE_TOO_LARGE')) {
        throw new HttpError(422, 'IMAGE_UNSUPPORTED', '请上传 1MB 以内的 JPG 或 PNG 图片', {
          reason: err.code === 'IMAGE_TOO_LARGE' ? '图片过大' : '图片格式不支持'
        });
      }
      alertIfPresent('error', 'MODERATION_UNAVAILABLE', '图片检测不可用，已拒绝写入', {
        kind, code: (err && err.code) || 'FAILED'
      });
      throw new HttpError(503, 'MODERATION_UNAVAILABLE', '图片检测暂不可用，请稍后重试');
    }
  }

  // users 表加隐藏标记（注销回执不是删除，但要对他人不可见）
  const userCols = db.prepare("PRAGMA table_info('users')").all().map((c) => c.name);
  if (!userCols.includes('hidden_at')) db.exec('ALTER TABLE users ADD COLUMN hidden_at TEXT');

  const hasTable = (name) => Boolean(db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name=?").get(name));

  function isOps(userId) {
    return Boolean(db.prepare('SELECT 1 AS x FROM ops_members WHERE user_id = ?').get(userId));
  }

  function assertOps(userId) {
    if (!isOps(userId)) throw new HttpError(403, 'OPS_REQUIRED', '仅运营可执行该操作');
  }

  /**
   * 发布闸门：禁言/限制/封禁在服务端生效，不依赖客户端按钮。
   * 限制到期由时间比较自动解除，不需要定时任务。
   */
  function assertPublishAllowed(userId) {
    const sanction = activeSanction(userId);
    if (!sanction) return;
    if (sanction.type === 'mute') throw new HttpError(403, 'ACCOUNT_MUTED', '账号当前被限制发言，可在设置页查看说明');
    if (sanction.type === 'ban') throw new HttpError(403, 'ACCOUNT_BANNED', '账号已被封禁，不能发布内容');
    if (sanction.type === 'restrict') {
      const until = sanction.expires_at ? String(sanction.expires_at).slice(0, 10) : '';
      throw new HttpError(403, 'ACCOUNT_RESTRICTED', `账号发布受限${until ? `至 ${until}` : ''}，可在设置页查看说明`);
    }
  }

  function parseImages(raw) {
    try { return JSON.parse(raw || '[]'); } catch { return []; }
  }

  function labelFor(item) {
    if (item.status === 'blocked') {
      if (item.block_index) return `第${item.block_index}张：${item.block_reason}`;
      return `发布未通过：${item.block_reason}`;
    }
    if (item.status === 'unavailable') return '检测暂不可用，未发布';
    if (item.status === 'pending') return '检测中';
    return '';
  }

  function toItem(item, { author = false } = {}) {
    const out = {
      id: item.id,
      kind: item.kind,
      status: item.status,
      text: item.status === 'blocked' ? '' : item.text,
      images: item.status === 'blocked' ? [] : parseImages(item.images),
      createdAt: item.created_at,
      publishedAt: item.published_at
    };
    if (author) {
      out.label = labelFor(item);
      out.blockReason = item.block_reason;
      out.blockIndex = item.block_index;
      out.canRetry = item.status === 'unavailable' || item.status === 'pending';
      out.canDelete = item.status !== 'deleted';
      out.version = item.version;
    }
    return out;
  }

  /* --------------------------- 审核流水线 --------------------------- */

  function openJob(item) {
    db.prepare('DELETE FROM moderation_jobs WHERE content_id = ?').run(item.id);
    db.prepare(
      'INSERT INTO moderation_jobs (id, content_id, content_version, attempts, state, created_at) VALUES (?, ?, ?, 0, ?, ?)'
    ).run(`job_${crypto.randomBytes(5).toString('hex')}`, item.id, item.version, 'pending', nowIso());
  }

  /**
   * DEV12：受管上传环节已经对图片字节做过机审，发布时不再重复送审（微信按次计配额，
   * 9 张图重复审一次等于一天额度用掉两倍）。只把「没有登记或未通过」的图片交给适配器，
   * 并保留原下标，命中时仍能报「第几张」。
   */
  function pendingImages(raw, authorId) {
    const list = Array.isArray(raw) ? raw : [];
    const out = [];
    list.forEach((img, i) => {
      const url = img && typeof img === 'object' ? img.url : img;
      // 登记过、文件还在、大小对得上、属于作者本人：说明上传环节已经审过同一份字节
      const check = uploads && typeof url === 'string' ? uploads.verify(url) : { ok: false };
      const verified = Boolean(check.ok && check.row && check.row.owner_id === authorId);
      if (!verified) out.push({ img, index: i });
    });
    return out;
  }

  async function runAttempt(item, job) {
    job.attempts += 1;
    let verdict;
    try {
      const pending = pendingImages(parseImages(item.images), item.author_id);
      verdict = await runProvider(item.kind, {
        text: item.text,
        images: pending.map((p) => p.img),
        userId: item.author_id
      });
      // 适配器报的是子列表下标，换回原图序号，避免「第1张」指错
      if (verdict && verdict.imageIndex) {
        const mapped = pending[verdict.imageIndex - 1];
        verdict.imageIndex = mapped ? mapped.index + 1 : verdict.imageIndex;
      }
    } catch (err) {
      // 版本已变：旧结果作废，不发布旧内容
      const fresh = db.prepare('SELECT * FROM content_items WHERE id = ?').get(item.id);
      if (!fresh || fresh.version !== job.content_version) {
        db.prepare('DELETE FROM moderation_jobs WHERE id = ?').run(job.id);
        return 'stale';
      }
      const firstFailed = job.first_failed_at || nowIso();
      const exhausted = job.attempts >= MAX_ATTEMPTS;
      db.prepare(
        'UPDATE moderation_jobs SET attempts = ?, first_failed_at = ?, last_error = ?, state = ?, next_at = ? WHERE id = ?'
      ).run(
        job.attempts,
        firstFailed,
        err.code || 'FAILED',
        exhausted ? 'exhausted' : 'pending',
        exhausted ? null : new Date(Date.parse(firstFailed) + cfg.retryPlanMs[job.attempts - 1]).toISOString(),
        job.id
      );
      db.prepare("UPDATE content_items SET status = ? WHERE id = ? AND version = ?")
        .run(exhausted ? 'unavailable' : 'pending', item.id, job.content_version);
      if (exhausted) {
        // 告警只带内容 ID 与错误码，不带正文、不带图片地址
        alertIfPresent('error', 'MODERATION_EXHAUSTED', '内容检测连续失败，内容保持未发布', {
          contentId: item.id,
          kind: item.kind,
          attempts: job.attempts,
          errorCode: err.code || 'FAILED'
        });
      }
      return exhausted ? 'exhausted' : 'retry';
    }

    const fresh = db.prepare('SELECT * FROM content_items WHERE id = ?').get(item.id);
    if (!fresh || fresh.version !== job.content_version) {
      db.prepare('DELETE FROM moderation_jobs WHERE id = ?').run(job.id);
      return 'stale';
    }

    if (verdict && verdict.verdict === 'pass') {
      db.prepare("UPDATE content_items SET status = 'published', published_at = ?, block_reason = NULL, block_index = NULL WHERE id = ?")
        .run(nowIso(), item.id);
      db.prepare("UPDATE moderation_jobs SET state = 'succeeded', attempts = ?, next_at = NULL WHERE id = ?")
        .run(job.attempts, job.id);
      return 'published';
    }

    db.prepare("UPDATE content_items SET status = 'blocked', block_reason = ?, block_index = ? WHERE id = ?")
      .run((verdict && verdict.reason) || '其他', verdict && verdict.imageIndex ? verdict.imageIndex : null, item.id);
    db.prepare("UPDATE moderation_jobs SET state = 'blocked', attempts = ?, next_at = NULL WHERE id = ?")
      .run(job.attempts, job.id);
    return 'blocked';
  }

  async function processItem(item) {
    let job = db.prepare('SELECT * FROM moderation_jobs WHERE content_id = ? AND state = ?').get(item.id, 'pending');
    if (!job) {
      openJob(item);
      job = db.prepare('SELECT * FROM moderation_jobs WHERE content_id = ?').get(item.id);
    }
    return runAttempt(item, job);
  }

  async function sweep() {
    const due = db.prepare("SELECT * FROM moderation_jobs WHERE state = 'pending' AND next_at IS NOT NULL AND next_at <= ?").all(nowIso());
    let n = 0;
    for (const job of due) {
      const item = db.prepare('SELECT * FROM content_items WHERE id = ?').get(job.content_id);
      if (!item) { db.prepare('DELETE FROM moderation_jobs WHERE id = ?').run(job.id); continue; }
      await runAttempt(item, job);
      n += 1;
    }
    return n;
  }

  async function createContent(userId, body) {
    assertPublishAllowed(userId);
    const kind = ['post', 'comment'].includes(body.kind) ? body.kind : 'post';
    const text = typeof body.text === 'string' ? body.text.trim() : '';
    const images = Array.isArray(body.images) ? body.images.slice(0, 9) : [];
    if (!text && !images.length) {
      throw new HttpError(400, 'CONTENT_EMPTY', '请填写内容');
    }
    if (Array.from(text).length > 2000) throw new HttpError(400, 'CONTENT_TOO_LONG', '正文最多 2000 字');

    // DEV12：任何入口的图片都必须是本人已上传并机审通过的资源（/api/content 也不能绕过）
    if (uploads && images.length) {
      for (let i = 0; i < images.length; i += 1) {
        const url = typeof images[i] === 'string' ? images[i] : (images[i] && images[i].url);
        const check = uploads.verify(url);
        if (!check.ok || check.row.owner_id !== userId) {
          throw new HttpError(400, 'IMAGE_NOT_READY', '图片不可用，请重新上传', {
            images: imageProblem({ index: i + 1, reason: check.ok ? 'NOT_OWNER' : check.reason })
          });
        }
      }
    }

    if (kind === 'comment') {
      const parent = db.prepare('SELECT * FROM content_items WHERE id = ?').get(body.parentId);
      if (!parent || parent.status !== 'published') throw new HttpError(404, 'POST_NOT_FOUND', '内容不存在');
    }

    const at = nowIso();
    const id = `ct_${crypto.randomBytes(6).toString('hex')}`;
    db.prepare(
      `INSERT INTO content_items (id, author_id, kind, text, images, status, version, parent_id, created_at)
       VALUES (?, ?, ?, ?, ?, 'pending', 1, ?, ?)`
    ).run(id, userId, kind, text, JSON.stringify(images), kind === 'comment' ? body.parentId : null, at);

    const item = db.prepare('SELECT * FROM content_items WHERE id = ?').get(id);
    await processItem(item);
    return db.prepare('SELECT * FROM content_items WHERE id = ?').get(id);
  }

  /* --------------------------- 内容接口 --------------------------- */

  router.add('POST', '/api/content', async (ctx) => {
    const { user } = authenticate(db, ctx.req);
    const body = await readBody(ctx.req);
    const item = await createContent(user.id, body);

    if (item.status === 'blocked') {
      throw new HttpError(422, 'MODERATION_BLOCKED', '发布未通过', {
        reason: item.block_reason,
        imageIndex: item.block_index,
        label: labelFor(item),
        appeal: true,
        id: item.id
      });
    }
    sendJson(ctx.res, 201, { item: toItem(item, { author: true }) });
  });

  router.add('GET', '/api/content/:id', async (ctx) => {
    const item = db.prepare('SELECT * FROM content_items WHERE id = ?').get(ctx.params.id);
    if (!item) throw new HttpError(404, 'CONTENT_NOT_FOUND', '内容不存在');

    let viewer = null;
    try { viewer = authenticate(db, ctx.req).user; } catch { viewer = null; }

    const isAuthor = Boolean(viewer && viewer.id === item.author_id);
    if (item.status === 'published') {
      if (viewer) {
        const blocked = db.prepare(
          `SELECT 1 AS x FROM blocks
            WHERE (blocker_id = ? AND blocked_id = ?) OR (blocker_id = ? AND blocked_id = ?)`
        ).get(item.author_id, viewer.id, viewer.id, item.author_id);
        if (blocked && !isAuthor) throw new HttpError(404, 'CONTENT_NOT_FOUND', '内容不存在');
      }
      sendJson(ctx.res, 200, { item: toItem(item, { author: isAuthor }) });
      return;
    }
    // 隔离态只对作者可见；对外一律 404，避免暴露隔离存在
    if (!isAuthor) throw new HttpError(404, 'CONTENT_NOT_FOUND', '内容不存在');
    sendJson(ctx.res, 200, { item: toItem(item, { author: true }), isolated: item.status === 'pending' || item.status === 'unavailable' });
  });

  router.add('PATCH', '/api/content/:id', async (ctx) => {
    const { user } = authenticate(db, ctx.req);
    const item = db.prepare('SELECT * FROM content_items WHERE id = ?').get(ctx.params.id);
    if (!item || item.deleted_at) throw new HttpError(404, 'CONTENT_NOT_FOUND', '内容不存在');
    if (item.author_id !== user.id) throw new HttpError(403, 'FORBIDDEN', '无法编辑该内容');

    const body = await readBody(ctx.req);
    const text = typeof body.text === 'string' ? body.text.trim() : item.text;

    // DEV12：换图同样只能引用「本人已上传并机审通过」的资源。
    // 先占用新图再写正文；占用失败直接 400，帖子保持原样（旧图仍在原位）。
    let images = parseImages(item.images);
    if (Array.isArray(body.images)) {
      const normalized = uploads ? uploads.normalizeImages(body.images) : { images: body.images };
      if (normalized.error) {
        throw new HttpError(400, normalized.error.code, normalized.error.message, normalized.error.fields);
      }
      images = normalized.images;
      if (uploads) {
        const claimed = uploads.swap(user.id, item.id, images.map((i) => i.url));
        if (!claimed.ok) {
          throw new HttpError(400, 'IMAGE_NOT_READY', '图片不可用，请重新上传', {
            images: imageProblem(claimed)
          });
        }
      }
    }

    db.prepare("UPDATE content_items SET text = ?, images = ?, version = version + 1, status = 'pending', block_reason = NULL, block_index = NULL WHERE id = ?")
      .run(text, JSON.stringify(images), item.id);

    const fresh = db.prepare('SELECT * FROM content_items WHERE id = ?').get(item.id);
    db.prepare('DELETE FROM moderation_jobs WHERE content_id = ?').run(item.id);
    await processItem(fresh);
    const result = db.prepare('SELECT * FROM content_items WHERE id = ?').get(item.id);
    sendJson(ctx.res, 200, { item: toItem(result, { author: true }) });
  });

  router.add('POST', '/api/content/:id/retry', async (ctx) => {
    const { user } = authenticate(db, ctx.req);
    const item = db.prepare('SELECT * FROM content_items WHERE id = ?').get(ctx.params.id);
    if (!item) throw new HttpError(404, 'CONTENT_NOT_FOUND', '内容不存在');
    if (item.author_id !== user.id) throw new HttpError(403, 'FORBIDDEN', '无法操作该内容');
    if (item.status === 'published') {
      sendJson(ctx.res, 200, { item: toItem(item, { author: true }), alreadyPublished: true });
      return;
    }
    db.prepare("UPDATE content_items SET status = 'pending' WHERE id = ?").run(item.id);
    db.prepare('DELETE FROM moderation_jobs WHERE content_id = ?').run(item.id);
    await processItem(db.prepare('SELECT * FROM content_items WHERE id = ?').get(item.id));
    const result = db.prepare('SELECT * FROM content_items WHERE id = ?').get(item.id);
    sendJson(ctx.res, 200, { item: toItem(result, { author: true }) });
  });

  router.add('DELETE', '/api/content/:id', async (ctx) => {
    const { user } = authenticate(db, ctx.req);
    const item = db.prepare('SELECT * FROM content_items WHERE id = ?').get(ctx.params.id);
    if (!item) throw new HttpError(404, 'CONTENT_NOT_FOUND', '内容不存在');
    if (item.author_id !== user.id) throw new HttpError(403, 'FORBIDDEN', '无法删除该内容');
    db.prepare('UPDATE content_items SET deleted_at = ?, status = ? WHERE id = ?').run(nowIso(), 'deleted', item.id);
    db.prepare('DELETE FROM moderation_jobs WHERE content_id = ?').run(item.id);
    // DEV12：解绑图片。文件本身留给孤儿清理，按 TTL 再删，避免删帖瞬间误删仍被引用的资源
    if (uploads) uploads.unbindRef(item.id);
    sendJson(ctx.res, 200, { ok: true });
  });

  router.add('POST', '/api/content/:id/comments', async (ctx) => {
    const { user } = authenticate(db, ctx.req);
    const parent = db.prepare('SELECT * FROM content_items WHERE id = ?').get(ctx.params.id);
    if (!parent || parent.status !== 'published') throw new HttpError(404, 'POST_NOT_FOUND', '内容不存在');
    const body = await readBody(ctx.req);
    const item = await createContent(user.id, { kind: 'comment', text: body.text, parentId: parent.id });
    if (item.status === 'blocked') {
      // 只拦本条：不计数、不通知、不连带父帖
      throw new HttpError(422, 'MODERATION_BLOCKED', '评论未通过', { reason: item.block_reason, appeal: true });
    }
    sendJson(ctx.res, 201, { item: toItem(item, { author: true }) });
  });

  router.add('GET', '/api/content/:id/comments', async (ctx) => {
    const parent = db.prepare('SELECT * FROM content_items WHERE id = ?').get(ctx.params.id);
    if (!parent) throw new HttpError(404, 'POST_NOT_FOUND', '内容不存在');
    const rows = db.prepare(
      "SELECT * FROM content_items WHERE parent_id = ? AND status = 'published' AND deleted_at IS NULL ORDER BY created_at"
    ).all(parent.id);
    sendJson(ctx.res, 200, { items: rows.map((r) => toItem(r)), total: rows.length });
  });

  /* ---------------------------- 举报 ---------------------------- */

  function validateReport(body) {
    const fields = {};
    if (!REASONS.includes(body.reason)) fields.reason = '请选择举报原因';
    const note = typeof body.note === 'string' ? body.note.trim() : '';
    if (Array.from(note).length > 300) fields.note = '补充说明最多 300 字';
    const evidence = Array.isArray(body.evidence) ? body.evidence : [];
    if (evidence.length > 3) fields.evidence = '证据最多 3 张';
    if (!body.targetType) fields.targetType = '缺少举报对象类型';
    if (!body.targetId) fields.targetId = '缺少举报对象';
    if (Object.keys(fields).length) {
      throw new HttpError(400, 'VALIDATION_FAILED', '举报信息不完整', fields);
    }
    return { note, evidence };
  }

  router.add('POST', '/api/reports', async (ctx) => {
    const { user } = authenticate(db, ctx.req);
    const body = await readBody(ctx.req);
    const { note, evidence } = validateReport(body);

    const last = db.prepare(
      'SELECT * FROM reports WHERE reporter_id = ? AND target_type = ? AND target_id = ? ORDER BY created_at DESC LIMIT 1'
    ).get(user.id, body.targetType, body.targetId);

    if (last) {
      const elapsed = nowMs() - Date.parse(last.created_at);
      const expired = last.status === 'closed' && elapsed >= REPORT_WINDOW_MS;
      if (!expired) {
        if (ops) ops.caseFromReport(last);
        sendJson(ctx.res, 200, {
          deduped: true,
          report: {
            id: last.id, status: last.status, reason: last.reason, createdAt: last.created_at,
            open: last.status === 'open'
          },
          allowEvidence: true,
          canRequestReview: last.status === 'closed'
        });
        return;
      }
    }

    const id = `rp_${crypto.randomBytes(6).toString('hex')}`;
    db.prepare(
      `INSERT INTO reports (id, reporter_id, target_type, target_id, reason, note, evidence, status, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, 'open', ?)`
    ).run(id, user.id, body.targetType, body.targetId, body.reason, note, JSON.stringify(evidence), nowIso());

    // 进运营队列：举报与工单一对一，重复补证不会新建工单
    if (ops) ops.caseFromReport({ id, reporter_id: user.id, target_type: body.targetType, target_id: body.targetId, reason: body.reason });
    // DEV10：只记对象类型与原因码；举报说明属于自由文本，留在举报单内按权限读取
    ctx.track('report_submit', {
      target_type: body.targetType,
      reason_code: body.reason
    }, { userId: user.id, objectType: body.targetType, objectId: body.targetId });

    sendJson(ctx.res, 201, {
      deduped: false,
      report: { id, status: 'open', reason: body.reason, createdAt: nowIso() }
    });
  });

  function reportOrThrow(id) {
    const row = db.prepare('SELECT * FROM reports WHERE id = ?').get(id);
    if (!row) throw new HttpError(404, 'NOT_FOUND', '举报不存在');
    return row;
  }

  function assertReportReader(report, userId) {
    const isReporter = report.reporter_id === userId;
    const isAssigned = report.assignee_id === userId && isOps(userId);
    if (!isReporter && !isAssigned) {
      // 不向被举报人（及未获分派者）披露举报人身份、正文与证据
      throw new HttpError(403, 'REPORT_FORBIDDEN', '无法查看该举报');
    }
    return { isReporter, isAssigned };
  }

  router.add('GET', '/api/reports/:id', async (ctx) => {
    const { user } = authenticate(db, ctx.req);
    const report = reportOrThrow(ctx.params.id);
    const { isReporter, isAssigned } = assertReportReader(report, user.id);
    const payload = {
      id: report.id,
      status: report.status,
      reason: report.reason,
      createdAt: report.created_at,
      closedAt: report.closed_at
    };
    if (isReporter || isAssigned) {
      payload.note = report.note;
      payload.evidence = parseImages(report.evidence);
      // 当事人回执：只给处置结果、理由、处理人与时间，不披露举报人
      const caseRow = db.prepare("SELECT * FROM ops_cases WHERE kind = 'report' AND ref_id = ?").get(report.id);
      const decision = caseRow ? db.prepare('SELECT * FROM ops_decisions WHERE case_id = ?').get(caseRow.id) : null;
      if (decision) {
        const operator = db.prepare('SELECT name FROM ops_staff WHERE user_id = ?').get(decision.actor_id);
        payload.decision = {
          action: decision.action,
          label: REPORT_ACTION_LABELS[decision.action] || decision.action,
          reason: decision.reason,
          operator: operator ? operator.name : '',
          at: decision.created_at
        };
      } else if (caseRow) {
        payload.pending = true;
      }
    }
    if (isReporter) payload.reporterView = true;
    if (isAssigned) payload.assignedView = true;
    sendJson(ctx.res, 200, { report: payload });
  });

  router.add('POST', '/api/reports/:id/evidence', async (ctx) => {
    const { user } = authenticate(db, ctx.req);
    const report = reportOrThrow(ctx.params.id);
    if (report.reporter_id !== user.id) throw new HttpError(403, 'REPORT_FORBIDDEN', '无法查看该举报');
    const body = await readBody(ctx.req);
    const evidence = Array.isArray(body.evidence) ? body.evidence : [];
    if (!evidence.length) throw new HttpError(400, 'VALIDATION_FAILED', '请选择证据', { evidence: '请选择证据' });
    const merged = parseImages(report.evidence);
    const room = 3 - merged.length;
    if (room <= 0) throw new HttpError(409, 'EVIDENCE_FULL', '证据已满 3 张');
    const added = evidence.slice(0, room);
    db.prepare('UPDATE reports SET evidence = ? WHERE id = ?')
      .run(JSON.stringify(merged.concat(added)), report.id);
    // 新紧急情况可随时补证，并触发安全提醒；不因去重丢弃
    sendJson(ctx.res, 200, {
      report: { id: report.id, status: report.status },
      added: added.length,
      safetyAlert: true
    });
  });

  router.add('POST', '/api/reports/:id/assign', async (ctx) => {
    const { user } = authenticate(db, ctx.req);
    assertOps(user.id);
    const report = reportOrThrow(ctx.params.id);
    const body = await readBody(ctx.req);
    const assignee = typeof body.assigneeId === 'string' ? body.assigneeId : user.id;
    db.prepare('UPDATE reports SET assignee_id = ? WHERE id = ?').run(assignee, report.id);
    sendJson(ctx.res, 200, { report: { id: report.id, assigneeId: assignee } });
  });

  router.add('POST', '/api/reports/:id/close', async (ctx) => {
    const { user } = authenticate(db, ctx.req);
    assertOps(user.id);
    const report = reportOrThrow(ctx.params.id);
    db.prepare("UPDATE reports SET status = 'closed', closed_at = ? WHERE id = ?").run(nowIso(), report.id);
    sendJson(ctx.res, 200, { report: { id: report.id, status: 'closed', closedAt: nowIso() } });
  });

  /* ---------------------------- 拉黑与能力 ---------------------------- */

  router.add('GET', '/api/blocks', async (ctx) => {
    const { user } = authenticate(db, ctx.req);
    const rows = db.prepare('SELECT blocked_id, created_at FROM blocks WHERE blocker_id = ?').all(user.id);
    sendJson(ctx.res, 200, { items: rows });
  });

  router.add('POST', '/api/blocks/:userId', async (ctx) => {
    const { user } = authenticate(db, ctx.req);
    const blockedId = ctx.params.userId;
    if (blockedId === user.id) throw new HttpError(400, 'BLOCK_SELF', '不能拉黑自己');
    db.prepare('INSERT OR IGNORE INTO blocks (blocker_id, blocked_id, created_at) VALUES (?, ?, ?)')
      .run(user.id, blockedId, nowIso());

    // 其未中选申请停止参与选择（申请数据归 #2；表不存在时跳过，合并后自动生效）
    let stopped = 0;
    if (hasTable('request_apps')) {
      const info = db.prepare(
        `UPDATE request_apps SET status = 'stopped'
          WHERE applicant_id = ? AND status IN ('pending','not_selected')
            AND request_id IN (SELECT id FROM requests WHERE owner_id = ?)`
      ).run(blockedId, user.id);
      stopped = Number(info.changes || 0);
    }

    // 已确认/履约中的订单：立即停展地址卡与健康卡（解除拉黑也不恢复）
    let suspended = 0;
    if (hasTable('safety_orders')) {
      const info = db.prepare(
        `UPDATE safety_orders SET address_suspended_at = ?
          WHERE status IN ('confirmed','in_progress')
            AND ((owner_id = ? AND provider_id = ?) OR (owner_id = ? AND provider_id = ?))`
      ).run(nowIso(), user.id, blockedId, blockedId, user.id);
      suspended = Number(info.changes || 0);
    }

    sendJson(ctx.res, 200, { ok: true, stoppedApplications: stopped, suspendedCards: suspended });
  });

  router.add('DELETE', '/api/blocks/:userId', async (ctx) => {
    const { user } = authenticate(db, ctx.req);
    const info = db.prepare('DELETE FROM blocks WHERE blocker_id = ? AND blocked_id = ?').run(user.id, ctx.params.userId);
    // 解除拉黑不恢复被停止的申请，也不恢复地址卡/健康卡授权
    sendJson(ctx.res, 200, { ok: true, removed: Number(info.changes || 0), restoredApplications: 0, restoredGrants: 0 });
  });

  /** 生效中的处置：已解除或已到期都不算；到期靠时间比较，不需要定时任务 */
  function activeSanction(userId) {
    const row = db.prepare('SELECT * FROM sanctions WHERE user_id = ? AND lifted_at IS NULL ORDER BY created_at DESC').get(userId);
    if (!row) return null;
    if (row.expires_at && Date.parse(row.expires_at) <= nowMs()) return null;
    return row;
  }

  function blockedPair(a, b) {
    return Boolean(db.prepare(
      `SELECT 1 AS x FROM blocks
        WHERE (blocker_id = ? AND blocked_id = ?) OR (blocker_id = ? AND blocked_id = ?)`
    ).get(a, b, b, a));
  }

  router.add('GET', '/api/capabilities', async (ctx) => {
    const { user } = authenticate(db, ctx.req);
    const peerId = ctx.query.get('peerId') || '';
    const orderId = ctx.query.get('orderId') || '';
    const sanction = activeSanction(user.id);
    const muted = Boolean(sanction && sanction.type === 'mute');
    const banned = Boolean(sanction && sanction.type === 'ban');
    const restricted = Boolean(sanction && sanction.type === 'restrict');
    const blocked = peerId ? blockedPair(user.id, peerId) : false;

    const order = orderId && hasTable('safety_orders')
      ? db.prepare('SELECT * FROM safety_orders WHERE id = ?').get(orderId)
      : null;
    const terminal = Boolean(order && ['completed', 'cancelled', 'expired'].includes(order.status));
    const activeOrder = Boolean(order && ['confirmed', 'in_progress'].includes(order.status));

    const caps = {
      communityPost: !(muted || banned || restricted),
      freeText: !(muted || banned || blocked),
      images: !(banned || blocked),
      newAddress: !(banned || blocked),
      apply: !(blocked || banned),
      newSession: !(blocked || banned),
      addressCard: !(banned || blocked) && !(order && order.address_suspended_at),
      healthCard: !(banned || blocked) && !(order && order.address_suspended_at),
      presetPhrases: blocked || banned || muted,
      structuredOps: activeOrder && !banned,
      requestCancel: Boolean(activeOrder || terminal) && !banned,
      // 限制发布同时作用于社区发帖与发布需求（原型 T15-4）
      publishRequest: !(muted || banned || restricted),
      report: true,
      appeal: true,
      readOnly: terminal
    };
    if (banned) caps.structuredOps = false;

    sendJson(ctx.res, 200, {
      capabilities: caps,
      sanction: sanction ? { type: sanction.type, reason: sanction.reason, until: sanction.expires_at || null } : null,
      blocked
    });
  });

  /* ---------------------------- 运营处置 ---------------------------- */

  router.add('POST', '/api/ops/sanctions', async (ctx) => {
    const { user } = authenticate(db, ctx.req);
    assertOps(user.id);
    const body = await readBody(ctx.req);
    if (!['mute', 'ban'].includes(body.type)) throw new HttpError(400, 'VALIDATION_FAILED', '处置类型不正确', { type: '请选择禁言或封禁' });
    if (!body.userId) throw new HttpError(400, 'VALIDATION_FAILED', '缺少对象', { userId: '缺少对象' });

    // 同一用户只保留一条生效处置：新处置生效即撤销上一条，避免「禁言后再封禁」被旧记录覆盖
    db.prepare('UPDATE sanctions SET lifted_at = ? WHERE user_id = ? AND lifted_at IS NULL').run(nowIso(), body.userId);
    db.prepare('INSERT INTO sanctions (id, user_id, type, reason, actor_id, created_at) VALUES (?, ?, ?, ?, ?, ?)')
      .run(`sn_${crypto.randomBytes(5).toString('hex')}`, body.userId, body.type, body.reason || '', user.id, nowIso());

    let tickets = 0;
    if (body.type === 'ban' && hasTable('safety_orders')) {
      const orders = db.prepare(
        "SELECT * FROM safety_orders WHERE (owner_id = ? OR provider_id = ?) AND status IN ('confirmed','in_progress')"
      ).all(body.userId, body.userId);
      for (const o of orders) {
        db.prepare('INSERT INTO safety_tickets (id, user_id, order_id, status, notice, created_at) VALUES (?, ?, ?, ?, ?, ?)')
          .run(`st_${crypto.randomBytes(5).toString('hex')}`, body.userId, o.id, 'open', '暂停交接', nowIso());
        tickets += 1;
      }
    }
    sendJson(ctx.res, 200, { ok: true, type: body.type, tickets });
  });

  /* ---------------------------- 注销 ---------------------------- */

  router.add('POST', '/api/account/deletion', async (ctx) => {
    const { user } = authenticate(db, ctx.req);

    const revoked = db.prepare('UPDATE sessions SET revoked_at = ? WHERE user_id = ? AND revoked_at IS NULL')
      .run(nowIso(), user.id);
    db.prepare('UPDATE users SET hidden_at = ? WHERE id = ?').run(nowIso(), user.id);

    // 授权随 #2 表存在时立即撤销；本分支未合并 #2 时跳过，不伪造计数
    let grantsRevoked = 0;
    if (hasTable('care_grants')) {
      const info = db.prepare('UPDATE care_grants SET revoked_at = ? WHERE owner_id = ? AND revoked_at IS NULL')
        .run(nowIso(), user.id);
      grantsRevoked = Number(info.changes || 0);
    }

    const openReports = db.prepare("SELECT id FROM reports WHERE reporter_id = ? AND status = 'open'").all(user.id);
    const openTickets = db.prepare("SELECT id FROM safety_tickets WHERE user_id = ? AND status = 'open'").all(user.id);

    const receiptId = `del_${crypto.randomBytes(6).toString('hex')}`;
    const receipt = {
      receiptId,
      status: 'received',
      immediate: {
        sessionsRevoked: Number(revoked.changes || 0),
        grantsRevoked,
        profileHidden: true,
        newBusinessBlocked: true
      },
      openItems: { reports: openReports.length, tickets: openTickets.length, restrictedEntry: '/pages/settings/support' },
      note: '回执不是删除：删除或匿名的执行由 #9 按签核后的数据分类表完成'
    };
    db.prepare('INSERT INTO account_deletions (id, user_id, status, receipt, created_at) VALUES (?, ?, ?, ?, ?)')
      .run(receiptId, user.id, 'received', JSON.stringify(receipt), nowIso());

    sendJson(ctx.res, 202, { receipt });
  });

  router.add('GET', '/api/account/deletion', async (ctx) => {
    const { user } = authenticate(db, ctx.req);
    const row = db.prepare('SELECT * FROM account_deletions WHERE user_id = ? ORDER BY created_at DESC LIMIT 1').get(user.id);
    if (!row) throw new HttpError(404, 'NOT_FOUND', '没有注销申请');
    sendJson(ctx.res, 200, { receipt: JSON.parse(row.receipt) });
  });

  /* ---------------------------- 资料合规闸门 ---------------------------- */

  /**
   * 资料保存前调用：命中即拒绝写入（旧值天然保留），并记录处置状态。
   * 昵称与简介都会公开展示，两者都必须过同一条检测；检测不可用则不保存。
   */
  const GUARDED_PROFILE_FIELDS = { nickname: '昵称', bio: '个人简介' };

  async function guardProfile(user, patch) {
    const targets = Object.keys(GUARDED_PROFILE_FIELDS).filter(
      (field) => field in patch && String(patch[field] || '').trim()
    );
    if (!targets.length) return null;

    for (const field of targets) {
      const value = String(patch[field] || '').trim();
      const label = GUARDED_PROFILE_FIELDS[field];
      let verdict;
      try {
        verdict = await runProvider('profile', { text: value, userId: user.id });
      } catch (err) {
        alertIfPresent('error', 'MODERATION_UNAVAILABLE', '资料检测不可用，已拒绝写入', {
          kind: 'profile', field, code: (err && err.code) || 'FAILED'
        });
        throw new HttpError(503, 'MODERATION_UNAVAILABLE', `${label}检测暂不可用，请稍后重试`);
      }

      const passed = Boolean(verdict && verdict.verdict === 'pass');
      db.prepare('INSERT INTO profile_versions (id, user_id, field, value, status, created_at) VALUES (?, ?, ?, ?, ?, ?)')
        .run(`pv_${crypto.randomBytes(5).toString('hex')}`, user.id, field, value, passed ? 'compliant' : 'violation', nowIso());
      if (passed) continue;

      const reason = (verdict && verdict.reason) || '其他';
      const out = {
        status: 422,
        code: 'MODERATION_BLOCKED',
        message: `${label}未通过审核，已保留上一版本`,
        fields: { [field]: `${label}含${reason}内容` }
      };
      if (field === 'nickname') {
        // 旧昵称只用于「显示兜底」，不再打一次远端：它若已被处置，前台显示系统默认值
        const stored = db.prepare('SELECT nickname FROM users WHERE id = ?').get(user.id).nickname || '';
        const storedBad = localCheck({ kind: 'profile', text: stored, images: [] }).verdict === 'block';
        out.effectiveNickname = storedBad ? DEFAULT_NICKNAME : stored;
      }
      return out;
    }
    return null;
  }

  // createContent 供 #3 的社区模块复用同一条检测流水线（帖子/评论）
  return {
    sweep,
    guardProfile,
    isOps,
    assertPublishAllowed,
    createContent,
    checkText,
    checkImage,
    readUpload
  };
}

module.exports = {
  registerSafety,
  createLocalProvider,
  localCheck,
  isManagedUploadUrl,
  MANAGED_UPLOAD,
  REASONS,
  RETRY_PLAN,
  MAX_ATTEMPTS
};
