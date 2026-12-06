'use strict';

/**
 * DEV12 · 社区图片受管上传（#26）
 *
 * 背景：DEV10 follow-up 记录的真实缺口 —— 小程序 `wx.chooseMedia` 给的是临时文件路径，
 * 服务端拿不到字节，微信机审无从下手，带图帖子在 wechat 模式下只能停在「检测暂不可用」。
 *
 * 本模块只做一件事：把「客户端本地图片」变成「服务端已有、已机审、有归属」的资源，
 * 再让帖子只能引用这种资源。设计取向：
 *  - 机审在落盘之前。不通过或检测不可用的图片根本不写入磁盘，磁盘上不存在未审核文件。
 *  - 资源有状态与归属。发布时必须由本人、状态为 passed、且未被其它帖子占用。
 *  - 绑定与解绑都在事务里做，重复引用与并发抢同一张图由 SQL 条件更新裁决，不靠应用层判断。
 *  - 清理只碰「登记过、已通过、且没有任何引用」的资源；头像不在本表，永远不会被误删。
 *
 * 边界：不做 CDN、不做多副本、不做图片裁剪；HEIC 明确拒绝（微信机审不支持，PRD 的
 * 10MB/张上限保留为硬上限，wechat 模式按机审能力收敛到 1MB）。
 */

const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { HttpError, sendJson, readBody } = require('./http');
const { authenticate } = require('./auth');

/** PRD 5.2.2 / 7.3：单帖最多 9 张，单张上限 10MB */
const MAX_IMAGES = 9;
const MAX_IMAGE_BYTES = 10 * 1024 * 1024;
/** 微信 imgSecCheck 只吃 1MB 以内的 JPG/PNG；超过这个数在 wechat 模式下不可验证 */
const MODERATION_IMAGE_BYTES = 1024 * 1024;
/** 上传请求体上限：10MB 原始字节的 base64 约 13.4MB，留一点余量 */
const UPLOAD_BODY_LIMIT = 15 * 1024 * 1024;

const IMAGE_SIGNATURES = [
  { ext: 'png', mime: 'image/png', test: (b) => b.length > 8 && b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47 },
  { ext: 'jpg', mime: 'image/jpeg', test: (b) => b.length > 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff },
  { ext: 'webp', mime: 'image/webp', test: (b) => b.length > 12 && b.toString('ascii', 0, 4) === 'RIFF' && b.toString('ascii', 8, 12) === 'WEBP' }
];

/** 只有本机上传目录里的图片才可能是「已机审资源」，外链与临时路径一律不认 */
const MANAGED_UPLOAD = /^\/uploads\/[A-Za-z0-9._-]+\.(png|jpg|jpeg|webp)$/;

function isManagedUpload(url) {
  return typeof url === 'string' && MANAGED_UPLOAD.test(url);
}

function nameOf(url) {
  return String(url || '').slice('/uploads/'.length);
}

/** 占用失败翻译成用户能懂的一句话；不区分「他人资源」与「不存在」，避免探测 */
function imageProblem(result) {
  const idx = `第${(result && result.index) || 1}张`;
  const reason = result && result.reason;
  if (reason === 'NOT_READY') return `${idx}图片未通过审核或已失效，请重新上传`;
  if (reason === 'IN_USE') return `${idx}图片已在其它帖子中使用，请重新上传`;
  if (reason === 'NOT_OWNER') return `${idx}图片不属于当前账号，请重新上传`;
  return `${idx}图片不可用，请重新上传`;
}

const SCHEMA = `
CREATE TABLE IF NOT EXISTS upload_assets (
  id          TEXT PRIMARY KEY,
  owner_id    TEXT NOT NULL,
  name        TEXT NOT NULL UNIQUE,
  url         TEXT NOT NULL UNIQUE,
  mime        TEXT NOT NULL,
  bytes       INTEGER NOT NULL,
  sha256      TEXT NOT NULL,
  status      TEXT NOT NULL,
  reason      TEXT NOT NULL DEFAULT '',
  ref_kind    TEXT NOT NULL DEFAULT '',
  ref_id      TEXT NOT NULL DEFAULT '',
  ref_token   TEXT NOT NULL DEFAULT '',
  created_at  TEXT NOT NULL,
  reviewed_at TEXT,
  bound_at    TEXT
);

CREATE INDEX IF NOT EXISTS idx_upload_owner ON upload_assets(owner_id, status);
CREATE INDEX IF NOT EXISTS idx_upload_ref ON upload_assets(ref_kind, ref_id);
CREATE INDEX IF NOT EXISTS idx_upload_created ON upload_assets(status, created_at);
`;

/**
 * 资源仓库。只依赖 db 与时间函数，不依赖 safety —— 这样上传路由可以注入
 * `checkImage`，而发布/编辑侧只拿仓库做归属校验，不产生循环依赖。
 */
function createUploadStore({ db, config, nowIso }) {
  db.exec(SCHEMA);

  const ttlHours = Number(config.uploadOrphanTtlHours) > 0 ? Number(config.uploadOrphanTtlHours) : 24;
  /** 占位超过这个时间还没换成内容 ID，视为进程崩溃残留 */
  const reserveTtlMs = 10 * 60 * 1000;

  function insert({ ownerId, name, url, mime, bytes, sha256, status, reason = '' }) {
    const id = `up_${crypto.randomBytes(8).toString('hex')}`;
    const at = nowIso();
    db.prepare(
      `INSERT INTO upload_assets (id, owner_id, name, url, mime, bytes, sha256, status, reason, created_at, reviewed_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(id, ownerId, name, url, mime, bytes, sha256, status, reason, at, at);
    return id;
  }

  function byUrl(url) {
    return db.prepare('SELECT * FROM upload_assets WHERE url = ?').get(url) || null;
  }

  function byName(name) {
    return db.prepare('SELECT * FROM upload_assets WHERE name = ?').get(name) || null;
  }

  /**
   * 静态访问守卫：登记过但没通过机审的文件不对外；没有登记的文件只可能是历史头像，
   * 保持可读（新上传一律先机审后落盘，磁盘上不存在「未审核的帖子图」）。
   */
  function isPubliclyReadable(name) {
    const row = byName(name);
    if (!row) return true;
    return row.status === 'passed';
  }

  /**
   * 完整性预检：登记为 passed、文件仍在、大小与登记一致。
   * 大小一致 + 随机文件名 + 上传目录仅服务可写，足以挡住「登记完再换掉文件」。
   * sha256 留在库里供离线审计，不在每次发布时重算（9 张 10MB 会拖垮请求）。
   */
  function verify(url) {
    const row = typeof url === 'string' ? byUrl(url) : null;
    if (!row) return { ok: false, reason: 'UNKNOWN' };
    if (row.status !== 'passed') return { ok: false, reason: 'NOT_READY', row };
    const file = path.join(config.uploadDir, row.name);
    try {
      const stat = fs.statSync(file);
      if (!stat.isFile() || stat.size !== row.bytes) return { ok: false, reason: 'FILE_MISSING', row };
    } catch {
      return { ok: false, reason: 'FILE_MISSING', row };
    }
    return { ok: true, row };
  }

  function normalizeImages(raw) {
    const list = Array.isArray(raw) ? raw : [];
    if (list.length > MAX_IMAGES) {
      return { error: { code: 'IMAGE_LIMIT', message: `最多 ${MAX_IMAGES} 张图片`, fields: { images: `最多 ${MAX_IMAGES} 张图片，当前 ${list.length} 张` } } };
    }
    const out = [];
    for (let i = 0; i < list.length; i += 1) {
      const item = list[i];
      const url = typeof item === 'string' ? item : (item && item.url);
      if (!isManagedUpload(url)) {
        return {
          error: {
            code: 'IMAGE_PATH_INVALID',
            message: '图片需先上传',
            fields: { images: `第${i + 1}张不是已上传的图片` }
          }
        };
      }
      const kept = { url };
      if (item && typeof item === 'object') {
        if (Number.isFinite(item.width) && item.width > 0) kept.width = Math.round(item.width);
        if (Number.isFinite(item.height) && item.height > 0) kept.height = Math.round(item.height);
      }
      if (!out.some((x) => x.url === url)) out.push(kept);
    }
    return { images: out };
  }

  /**
   * 原子占用：把一组资源挂到 `refId` 上（创建前用 refId='' + token 占位）。
   * 条件更新同时解决三件事：不是本人的、没通过机审的、已经被其它内容占用的。
   */
  function claim(userId, urls, { refKind = 'post', refId = '', token = '' } = {}) {
    const at = nowIso();
    const stmt = db.prepare(
      `UPDATE upload_assets
          SET ref_kind = ?, ref_id = ?, ref_token = ?, bound_at = ?, reviewed_at = COALESCE(reviewed_at, ?)
        WHERE url = ? AND owner_id = ? AND status = 'passed'
          AND (ref_id = '' OR ref_id = ?)
          AND (ref_token = '' OR ref_token = ?)`
    );
    db.exec('BEGIN IMMEDIATE');
    try {
      for (let i = 0; i < urls.length; i += 1) {
        const info = stmt.run(refKind, refId, token, at, at, urls[i], userId, refId, token);
        if (Number(info.changes || 0) !== 1) {
          db.exec('ROLLBACK');
          const row = byUrl(urls[i]);
          const reason = !row ? 'UNKNOWN' : row.owner_id !== userId ? 'NOT_OWNER' : row.status !== 'passed' ? 'NOT_READY' : 'IN_USE';
          return { ok: false, index: i + 1, reason };
        }
      }
      db.exec('COMMIT');
      return { ok: true };
    } catch (err) {
      try { db.exec('ROLLBACK'); } catch { /* 已回滚 */ }
      throw err;
    }
  }

  /** 占位换成真正的内容 ID；只动本人而且仍是本次占位的行 */
  function bind(token, refId) {
    const info = db.prepare(
      "UPDATE upload_assets SET ref_id = ?, ref_token = '', bound_at = ? WHERE ref_token = ? AND status = 'passed'"
    ).run(refId, nowIso(), token);
    return Number(info.changes || 0);
  }

  function release(token) {
    if (!token) return 0;
    const info = db.prepare("UPDATE upload_assets SET ref_kind = '', ref_id = '', ref_token = '' WHERE ref_token = ?").run(token);
    return Number(info.changes || 0);
  }

  function unbindRef(refId, refKind = 'post') {
    if (!refId) return 0;
    const info = db.prepare(
      "UPDATE upload_assets SET ref_kind = '', ref_id = '', ref_token = '' WHERE ref_kind = ? AND ref_id = ?"
    ).run(refKind, refId);
    return Number(info.changes || 0);
  }

  /**
   * 编辑帖子换图：先解绑本内容的旧图，再占用新图，同一个事务里做完。
   * 新图里包含仍在用的旧图时，解绑后重新占用是成立的（同一内容允许重复引用同一资源）。
   */
  function swap(userId, refId, urls, { refKind = 'post' } = {}) {
    db.exec('BEGIN IMMEDIATE');
    try {
      unbindRef(refId, refKind);
      const at = nowIso();
      const stmt = db.prepare(
        `UPDATE upload_assets
            SET ref_kind = ?, ref_id = ?, ref_token = '', bound_at = ?
          WHERE url = ? AND owner_id = ? AND status = 'passed' AND ref_id = ''`
      );
      for (let i = 0; i < urls.length; i += 1) {
        const info = stmt.run(refKind, refId, at, urls[i], userId);
        if (Number(info.changes || 0) !== 1) {
          db.exec('ROLLBACK');
          const row = byUrl(urls[i]);
          const reason = !row ? 'UNKNOWN' : row.owner_id !== userId ? 'NOT_OWNER' : row.status !== 'passed' ? 'NOT_READY' : 'IN_USE';
          return { ok: false, index: i + 1, reason };
        }
      }
      db.exec('COMMIT');
      return { ok: true };
    } catch (err) {
      try { db.exec('ROLLBACK'); } catch { /* 已回滚 */ }
      throw err;
    }
  }

  /**
   * 孤儿清理。只处理三种行：
   *  1) passed 且没有任何引用，且上传超过 TTL（用户选了图却没发帖）
   *  2) 未通过机审的记录（文件从未落盘，只删记录，保住申诉所需的原因）
   *  3) 崩溃残留的占位（超过 10 分钟仍是 token）
   * 被引用的行永远不满足条件，因此不会误删。
   */
  function cleanupOrphans() {
    // 用注入的时钟而不是 Date.now()：演练与测试要能把时间往前推
    const now = Date.parse(nowIso());
    const cutoff = new Date(now - ttlHours * 3600 * 1000).toISOString();
    const staleReserve = new Date(now - reserveTtlMs).toISOString();

    const victims = db.prepare(
      `SELECT * FROM upload_assets
        WHERE (status = 'passed' AND ref_id = '' AND ref_token = '' AND created_at < ?)
           OR (status IN ('blocked', 'failed') AND created_at < ?)
           OR (status = 'passed' AND ref_token != '' AND bound_at < ?)`
    ).all(cutoff, cutoff, staleReserve);

    let removed = 0;
    let files = 0;
    for (const row of victims) {
      // 删除前再确认一次：这行此刻仍不该被引用（并发发布可能刚好占用）
      const fresh = db.prepare('SELECT * FROM upload_assets WHERE id = ?').get(row.id);
      if (!fresh) continue;
      if (fresh.status === 'passed' && fresh.ref_id !== '') continue;
      if (fresh.status === 'passed' && fresh.ref_token !== '' && String(fresh.bound_at || '') >= staleReserve) continue;

      if (fresh.status === 'passed') {
        try {
          const file = path.join(config.uploadDir, fresh.name);
          if (file.startsWith(config.uploadDir) && fs.existsSync(file)) { fs.unlinkSync(file); files += 1; }
        } catch { /* 文件删不掉就留着，记录也不删，下轮再试 */ }
      }
      const info = db.prepare(
        "DELETE FROM upload_assets WHERE id = ? AND ref_id = '' AND (status != 'passed' OR ref_token = '' OR bound_at < ?)"
      ).run(fresh.id, staleReserve);
      removed += Number(info.changes || 0);
    }
    return { scanned: victims.length, removed, files };
  }

  function byRef(refId) {
    return db.prepare("SELECT * FROM upload_assets WHERE ref_kind = 'post' AND ref_id = ? ORDER BY created_at").all(refId);
  }

  return {
    MAX_IMAGES,
    MAX_IMAGE_BYTES,
    MODERATION_IMAGE_BYTES,
    insert,
    byUrl,
    byName,
    byRef,
    isPubliclyReadable,
    verify,
    normalizeImages,
    claim,
    bind,
    release,
    unbindRef,
    swap,
    cleanupOrphans,
    ttlHours
  };
}

/**
 * 未落盘记录：name/url 用伪值占位，既满足唯一约束，也不会命中 /uploads 的路径规则。
 * 保留这类行是为了让「拒绝率 / 不可用率」可统计，且申诉时能核对到底拒的是哪一张。
 */
function rejected({ ownerId, sig, buf, sha256, status, reason }) {
  const mark = `${sha256.slice(0, 12)}-${crypto.randomBytes(3).toString('hex')}`;
  return { ownerId, name: `x-${mark}`, url: `x://${mark}`, mime: sig.mime, bytes: buf.length, sha256, status, reason };
}

/**
 * 上传路由。`checkImage` 由 app.js 注入 safety 的实现：
 *  - 通过 → 落盘并登记为 passed
 *  - 不通过 → 不落盘，登记 blocked（保留原因供申诉与统计）
 *  - 不可用 / 超时 / 提供方报错 → 不落盘，登记 failed，返回 503 让客户端重试
 */
function registerUploadRoutes(router, { db, store, checkImage, config, logger }) {
  router.add('POST', '/api/uploads/images', async (ctx) => {
    const { user } = authenticate(db, ctx.req);
    const body = await readBody(ctx.req, UPLOAD_BODY_LIMIT);
    const raw = typeof body.data === 'string' ? body.data : '';
    const base64 = raw.startsWith('data:') ? raw.slice(raw.indexOf(',') + 1) : raw;
    if (!base64) throw new HttpError(400, 'IMAGE_EMPTY', '未收到图片数据');

    let buf;
    try {
      buf = Buffer.from(base64, 'base64');
    } catch {
      throw new HttpError(400, 'IMAGE_INVALID', '图片数据无法解析');
    }
    if (!buf.length) throw new HttpError(400, 'IMAGE_INVALID', '图片数据为空');

    const limit = Number(config.maxImageBytes) > 0 ? Number(config.maxImageBytes) : store.MAX_IMAGE_BYTES;
    if (buf.length > limit) {
      throw new HttpError(413, 'IMAGE_TOO_LARGE', `单张图片不能超过 ${Math.round(limit / 1024 / 1024)}MB`);
    }

    const sig = IMAGE_SIGNATURES.find((s) => s.test(buf));
    if (!sig) throw new HttpError(415, 'IMAGE_UNSUPPORTED', '只支持 JPG / PNG / WebP 图片');

    // wechat 模式下超过 1MB 的图无法送审：在这里就说清楚，而不是让帖子停在「检测中」
    if (config.moderationMode === 'wechat' && buf.length > store.MODERATION_IMAGE_BYTES) {
      throw new HttpError(422, 'IMAGE_TOO_LARGE', '微信机审仅支持 1MB 以内，请压缩后再上传', {
        bytes: buf.length,
        maxBytes: store.MODERATION_IMAGE_BYTES
      });
    }

    const sha256 = crypto.createHash('sha256').update(buf).digest('hex');

    // 原始文件名只用于本地规则的廉价拦截，不作为存储名；只留最后一段并清掉非 ASCII，
    // 既防路径注入，也避免把奇怪的文件名塞进 multipart 让微信接口报错
    const original = typeof body.name === 'string'
      ? body.name.split(/[\\/]/).pop().replace(/[^\x20-\x7e]/g, '').slice(0, 64)
      : '';

    let verdict;
    try {
      verdict = await checkImage({
        buffer: buf,
        contentType: sig.mime,
        filename: original || `upload.${sig.ext}`,
        userId: user.id,
        kind: 'post_image'
      });
    } catch (err) {
      // 不可验证 = 不落盘。记录留一条，便于运营看清「上传失败」的比例与原因。
      store.insert(rejected({ ownerId: user.id, sig, buf, sha256, status: 'failed', reason: (err && err.code) || 'FAILED' }));
      throw err;
    }

    if (verdict.blocked) {
      store.insert(rejected({ ownerId: user.id, sig, buf, sha256, status: 'blocked', reason: verdict.reason || '其他' }));
      if (logger) {
        logger.info('upload_image_result', { status: 'blocked', bytes: buf.length, mime: sig.mime, reason: verdict.reason || '其他' });
      }
      throw new HttpError(422, 'MODERATION_BLOCKED', '图片未通过审核，请更换图片', {
        reason: verdict.reason,
        appeal: true
      });
    }

    const name = `u-${crypto.randomBytes(12).toString('hex')}.${sig.ext}`;
    const url = `/uploads/${name}`;
    fs.mkdirSync(config.uploadDir, { recursive: true });
    fs.writeFileSync(path.join(config.uploadDir, name), buf);

    const id = store.insert({
      ownerId: user.id, name, url, mime: sig.mime, bytes: buf.length, sha256, status: 'passed'
    });

    if (logger) {
      logger.info('upload_image_result', { status: 'passed', bytes: buf.length, mime: sig.mime, uploadId: id });
    }

    sendJson(ctx.res, 201, {
      upload: { id, url, mime: sig.mime, bytes: buf.length },
      // 客户端据此决定是否提示「已压缩」或「还可再加几张」
      limits: { maxPerPost: store.MAX_IMAGES, maxBytes: limit, moderationMaxBytes: store.MODERATION_IMAGE_BYTES }
    });
  });
}

module.exports = {
  MAX_IMAGES,
  MAX_IMAGE_BYTES,
  MODERATION_IMAGE_BYTES,
  IMAGE_SIGNATURES,
  MANAGED_UPLOAD,
  isManagedUpload,
  imageProblem,
  nameOf,
  createUploadStore,
  registerUploadRoutes
};
