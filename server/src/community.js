'use strict';

/**
 * DEV03 · 社区发布、信息流与互动（#3）
 *
 * 内容实体与审核流水线复用 #8：帖子/评论都写 `content_items`，发布前走同一条
 * 检测链（10s 超时隔离 + 1/5/30 分钟重试 + 版本去重），因此「审核中/未通过
 * 不进公开信息流」由 #8 的状态机保证，本单只读 `status='published'`。
 *
 * 本单新增：话题、帖子扩展信息（宠物/话题）、点赞、收藏、关注，以及
 * 评论的 `root_id` / `depth`（多级回复）与删除占位。
 *
 * 边界：不做通知投递（#7）、不做运营后台（#9）、不做个性化推荐画像；
 * 推荐流按「最新优先」排序，符合 PRD 5.2.2 的首期假设。
 */

const crypto = require('node:crypto');
const { HttpError, sendJson, readBody } = require('./http');
const { authenticate } = require('./auth');
const { imageProblem } = require('./uploads');

const MAX_IMAGES = 9;
const MAX_TOPICS = 3;
const MAX_COMMENT = 500;
const DISPLAY_DEPTH = 2; // 展示 3 层：0 / 1 / 2

const TOPIC_SEED = [
  ['daily', '日常'],
  ['walk', '遛狗'],
  ['feeding', '喂养日常'],
  ['health', '健康'],
  ['adopt', '领养']
];

const SCHEMA = `
CREATE TABLE IF NOT EXISTS topics (
  slug  TEXT PRIMARY KEY,
  title TEXT NOT NULL,
  sort  INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS post_meta (
  post_id    TEXT PRIMARY KEY,
  author_id  TEXT NOT NULL,
  pet_id     TEXT,
  topics     TEXT NOT NULL DEFAULT '[]',
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS post_likes (
  user_id    TEXT NOT NULL,
  post_id    TEXT NOT NULL,
  created_at TEXT NOT NULL,
  PRIMARY KEY (user_id, post_id)
);

CREATE TABLE IF NOT EXISTS post_favorites (
  user_id    TEXT NOT NULL,
  post_id    TEXT NOT NULL,
  created_at TEXT NOT NULL,
  PRIMARY KEY (user_id, post_id)
);

CREATE TABLE IF NOT EXISTS follows (
  follower_id TEXT NOT NULL,
  followee_id TEXT NOT NULL,
  created_at  TEXT NOT NULL,
  PRIMARY KEY (follower_id, followee_id)
);

-- DEV12：同一次提交的重放保护。key 由客户端生成，POST 前先占位，
-- 并发重放时后来者直接读回同一条帖子，不产生第二条。
CREATE TABLE IF NOT EXISTS post_idempotency (
  user_id    TEXT NOT NULL,
  key        TEXT NOT NULL,
  post_id    TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL,
  PRIMARY KEY (user_id, key)
);
`;

function charLength(s) {
  return Array.from(String(s)).length;
}

function parseJson(text, fallback) {
  try { return JSON.parse(text); } catch { return fallback; }
}

function registerCommunity(router, { db, config, nowMs, nowIso, safety, uploads }) {
  db.exec(SCHEMA);

  // 评论的树形字段：content_items 由 #8 建表，这里只追加列
  const cols = db.prepare('PRAGMA table_info(content_items)').all().map((c) => c.name);
  if (!cols.includes('root_id')) db.exec('ALTER TABLE content_items ADD COLUMN root_id TEXT');
  if (!cols.includes('depth')) db.exec('ALTER TABLE content_items ADD COLUMN depth INTEGER NOT NULL DEFAULT 0');
  // content_items.parent_id 表示「属于哪个帖子」，回复对象单独记在 reply_to_id
  if (!cols.includes('reply_to_id')) db.exec('ALTER TABLE content_items ADD COLUMN reply_to_id TEXT');

  const seed = db.prepare('INSERT OR IGNORE INTO topics (slug, title, sort) VALUES (?, ?, ?)');
  TOPIC_SEED.forEach(([slug, title], i) => seed.run(slug, title, i));

  db.exec('CREATE INDEX IF NOT EXISTS idx_post_meta_created ON post_meta(created_at)');

  /* ------------------------------ 小工具 ------------------------------ */

  function topicTitles(slugs) {
    if (!slugs.length) return [];
    const stmt = db.prepare('SELECT title FROM topics WHERE slug = ?');
    return slugs.map((s) => {
      const row = stmt.get(s);
      return { slug: s, title: row ? row.title : s };
    });
  }

  function metaOf(postId) {
    return db.prepare('SELECT * FROM post_meta WHERE post_id = ?').get(postId);
  }

  function blockedPair(a, b) {
    return Boolean(db.prepare(
      `SELECT 1 AS x FROM blocks
        WHERE (blocker_id = ? AND blocked_id = ?) OR (blocker_id = ? AND blocked_id = ?)`
    ).get(a, b, b, a));
  }

  function authorOf(postId) {
    const row = db.prepare('SELECT author_id FROM content_items WHERE id = ?').get(postId);
    return row ? row.author_id : null;
  }

  function countsOf(postId, viewerId) {
    const like = db.prepare('SELECT COUNT(*) AS c FROM post_likes WHERE post_id = ?').get(postId).c;
    const fav = db.prepare('SELECT COUNT(*) AS c FROM post_favorites WHERE post_id = ?').get(postId).c;
    const comment = db.prepare(
      "SELECT COUNT(*) AS c FROM content_items WHERE parent_id = ? AND kind = 'comment' AND status = 'published' AND deleted_at IS NULL"
    ).get(postId).c;
    const mine = (table) => (viewerId
      ? Boolean(db.prepare(`SELECT 1 AS x FROM ${table} WHERE post_id = ? AND user_id = ?`).get(postId, viewerId))
      : false);
    return { likeCount: like, favoriteCount: fav, commentCount: comment, liked: mine('post_likes'), favorited: mine('post_favorites') };
  }

  function postView(item, viewerId) {
    const meta = metaOf(item.id);
    const topics = meta ? topicTitles(parseJson(meta.topics, [])) : [];
    const author = db.prepare('SELECT id, nickname, avatar_url FROM users WHERE id = ?').get(item.author_id) || {};
    const counts = countsOf(item.id, viewerId);
    const followed = viewerId
      ? Boolean(db.prepare('SELECT 1 AS x FROM follows WHERE follower_id = ? AND followee_id = ?').get(viewerId, item.author_id))
      : false;
    return {
      id: item.id,
      author: { id: author.id || item.author_id, nickname: author.nickname || '邻居', avatarUrl: author.avatar_url || '' },
      text: item.text,
      images: parseJson(item.images, []),
      petId: meta ? meta.pet_id : null,
      topics,
      ...counts,
      followedAuthor: followed,
      status: item.status,
      createdAt: item.created_at
    };
  }

  function loadPost(id) {
    return db.prepare("SELECT * FROM content_items WHERE id = ? AND kind = 'post'").get(id);
  }

  /* --------------------------- 幂等（DEV12） --------------------------- */

  /**
   * 占一个幂等槽：
   *  - new    ：本次是第一个，继续发布
   *  - replay ：同一个 key 已经发成功过，直接读回那条帖子
   *  - busy   ：同一个 key 正在发布（并发双击），拒绝第二条
   */
  function reserveIdempotency(userId, key) {
    const existing = db.prepare('SELECT * FROM post_idempotency WHERE user_id = ? AND key = ?').get(userId, key);
    if (existing) return existing.post_id ? { mode: 'replay', postId: existing.post_id } : { mode: 'busy' };
    try {
      db.prepare('INSERT INTO post_idempotency (user_id, key, post_id, created_at) VALUES (?, ?, ?, ?)')
        .run(userId, key, '', nowIso());
      return { mode: 'new' };
    } catch {
      // 唯一约束冲突：另一个请求刚刚抢到，按它现在的状态应答
      const row = db.prepare('SELECT * FROM post_idempotency WHERE user_id = ? AND key = ?').get(userId, key);
      return row && row.post_id ? { mode: 'replay', postId: row.post_id } : { mode: 'busy' };
    }
  }

  /** 只清自己留下的空槽，避免把别的请求刚写好的成功记录删掉 */
  function clearIdempotency(userId, key) {
    if (!key) return 0;
    const info = db.prepare("DELETE FROM post_idempotency WHERE user_id = ? AND key = ? AND post_id = ''").run(userId, key);
    return Number(info.changes || 0);
  }

  /** 幂等槽 7 天过期：够覆盖客户端重试窗口，又不会无限增长 */
  function sweepIdempotency(days = 7) {
    const cutoff = new Date(nowMs() - days * 24 * 3600 * 1000).toISOString();
    const info = db.prepare('DELETE FROM post_idempotency WHERE created_at < ?').run(cutoff);
    return Number(info.changes || 0);
  }

  function topicsFrom(body) {
    const raw = Array.isArray(body.topics) ? body.topics : [];
    const slugs = [];
    for (const t of raw) {
      const slug = typeof t === 'string' ? t : (t && t.slug) || '';
      if (!slug) continue;
      if (!db.prepare('SELECT 1 AS x FROM topics WHERE slug = ?').get(slug)) {
        throw new HttpError(400, 'VALIDATION_FAILED', '话题不存在', { topics: '请选择有效话题' });
      }
      if (!slugs.includes(slug)) slugs.push(slug);
    }
    if (slugs.length > MAX_TOPICS) {
      throw new HttpError(400, 'VALIDATION_FAILED', `话题最多 ${MAX_TOPICS} 个`, { topics: `话题最多 ${MAX_TOPICS} 个` });
    }
    return slugs;
  }

  /* ------------------------------ 发布 ------------------------------ */

  router.add('POST', '/api/community/posts', async (ctx) => {
    const { user } = authenticate(db, ctx.req);
    const body = await readBody(ctx.req);

    // DEV12：图片只能是本人已上传并通过机审的受管资源；外链、临时路径、data: 一律拒绝
    const normalized = uploads
      ? uploads.normalizeImages(body.images)
      : { images: Array.isArray(body.images) ? body.images.slice(0, MAX_IMAGES) : [] };
    if (normalized.error) {
      throw new HttpError(400, normalized.error.code, normalized.error.message, normalized.error.fields);
    }
    const images = normalized.images;
    if (images.length > MAX_IMAGES) {
      throw new HttpError(400, 'IMAGE_LIMIT', `最多 ${MAX_IMAGES} 张图片`, {
        images: `最多 ${MAX_IMAGES} 张图片，当前 ${images.length} 张`
      });
    }

    // 同一次提交只生效一条：客户端带 Idempotency-Key，重放直接读回原帖
    const idemKey = String(ctx.req.headers['idempotency-key'] || '').trim().slice(0, 80);
    if (idemKey) {
      const slot = reserveIdempotency(user.id, idemKey);
      if (slot.mode === 'replay') {
        const existing = loadPost(slot.postId);
        if (existing) {
          ctx.track('post_publish_replay', { image_count: images.length }, { userId: user.id, objectType: 'post', objectId: existing.id });
          sendJson(ctx.res, 200, {
            post: postView(existing, user.id),
            review: existing.status !== 'published' ? { state: existing.status, visibleToAuthorOnly: true } : null,
            replay: true
          });
          return;
        }
      } else if (slot.mode === 'busy') {
        throw new HttpError(409, 'POST_IN_PROGRESS', '正在发布，请勿重复提交');
      }
    }

    const slugs = topicsFrom(body);

    if (body.petId) {
      const pet = db.prepare('SELECT * FROM pets WHERE id = ? AND deleted_at IS NULL').get(body.petId);
      if (!pet || pet.owner_id !== user.id) {
        throw new HttpError(400, 'VALIDATION_FAILED', '只能关联自己的宠物', { petId: '请选择自己的宠物' });
      }
    }

    // 先占图再建内容：同一张图被两个帖子同时引用时，只有一个能占到
    let token = '';
    if (images.length && uploads) {
      token = `rsv_${crypto.randomBytes(8).toString('hex')}`;
      const reserved = uploads.claim(user.id, images.map((i) => i.url), { refKind: 'post', refId: '', token });
      if (!reserved.ok) {
        clearIdempotency(user.id, idemKey);
        throw new HttpError(400, 'IMAGE_NOT_READY', '图片不可用，请重新上传', { images: imageProblem(reserved) });
      }
    }

    let item;
    try {
      item = await safety.createContent(user.id, { kind: 'post', text: body.text, images });
    } catch (err) {
      // 内容没建成：占位与幂等槽都要放掉，否则这些图会一直不可用
      if (token) uploads.release(token);
      clearIdempotency(user.id, idemKey);
      throw err;
    }

    if (item.status === 'blocked') {
      if (token) uploads.release(token);
      clearIdempotency(user.id, idemKey);
      // 与 #8 一致：整帖不发布、给出原因类别与申诉入口，不暴露规则细节
      ctx.track('post_publish_fail', {
        image_count: images.length,
        topic_count: slugs.length,
        fail_code: 'MODERATION_BLOCKED',
        review_result: item.block_reason || ''
      }, { userId: user.id, objectType: 'post', objectId: item.id });
      throw new HttpError(422, 'MODERATION_BLOCKED', '发布未通过', {
        reason: item.block_reason,
        imageIndex: item.block_index,
        appeal: true,
        id: item.id
      });
    }

    // 内容已建立（含审核中/不可用）：占位换成内容 ID，图片从此只属于这条帖子
    if (token) uploads.bind(token, item.id);
    if (idemKey) {
      db.prepare('UPDATE post_idempotency SET post_id = ? WHERE user_id = ? AND key = ?').run(item.id, user.id, idemKey);
    }

    db.prepare('INSERT INTO post_meta (post_id, author_id, pet_id, topics, created_at) VALUES (?, ?, ?, ?, ?)')
      .run(item.id, user.id, body.petId || null, JSON.stringify(slugs), item.created_at);

    const fresh = loadPost(item.id);
    const view = postView(fresh, user.id);
    ctx.track('post_publish_success', {
      image_count: images.length,
      topic_count: slugs.length,
      review_state: fresh.status
    }, { userId: user.id, objectType: 'post', objectId: fresh.id });
    sendJson(ctx.res, 201, {
      post: view,
      // 审核中的帖子只对作者可见，不进入信息流（#8 的 pending / unavailable）
      review: fresh.status !== 'published' ? { state: fresh.status, visibleToAuthorOnly: true } : null
    });
  });

  /* ------------------------------ 信息流 ------------------------------ */

  function feedRows({ viewerId, tab, topic, cursor, limit }) {
    const where = ["c.kind = 'post'", "c.status = 'published'", 'c.deleted_at IS NULL'];
    const args = [];
    if (viewerId) {
      where.push('NOT EXISTS (SELECT 1 FROM blocks b WHERE (b.blocker_id = ? AND b.blocked_id = c.author_id) OR (b.blocker_id = c.author_id AND b.blocked_id = ?))');
      args.push(viewerId, viewerId);
    }
    if (tab === 'follow') {
      if (!viewerId) return [];
      where.push('EXISTS (SELECT 1 FROM follows f WHERE f.follower_id = ? AND f.followee_id = c.author_id)');
      args.push(viewerId);
    }
    if (topic) {
      where.push('EXISTS (SELECT 1 FROM post_meta m2 WHERE m2.post_id = c.id AND m2.topics LIKE ?)');
      args.push(`%"${topic}"%`);
    }
    if (cursor) {
      const [at, id] = cursor.split('|');
      if (at && id) {
        where.push('(c.created_at < ? OR (c.created_at = ? AND c.id < ?))');
        args.push(at, at, id);
      }
    }
    return db.prepare(
      `SELECT c.* FROM content_items c
        WHERE ${where.join(' AND ')}
        ORDER BY c.created_at DESC, c.id DESC
        LIMIT ?`
    ).all(...args, limit);
  }

  function sendFeed(ctx, opts) {
    const limit = Math.min(Number(ctx.query.get('limit') || 20) || 20, 50);
    const cursor = ctx.query.get('cursor') || '';
    const rows = feedRows({ ...opts, cursor, limit });
    const items = rows.map((r) => postView(r, opts.viewerId));
    const last = items[items.length - 1];
    // DEV10：只记首屏曝光（翻页不重复计），字段仅类型与条数
    if (!cursor) {
      ctx.track('feed_view', {
        feed_type: opts.tab === 'follow' ? 'follow' : (opts.topic ? 'topic' : 'recommend'),
        item_count: items.length
      }, { userId: opts.viewerId || null });
    }
    sendJson(ctx.res, 200, {
      items,
      nextCursor: items.length === limit && last ? `${last.createdAt}|${last.id}` : null
    });
  }

  router.add('GET', '/api/community/feed', async (ctx) => {
    let viewer = null;
    try { viewer = authenticate(db, ctx.req).user; } catch { viewer = null; }
    const tab = ctx.query.get('tab') === 'follow' ? 'follow' : 'recommend';
    if (tab === 'follow' && !viewer) {
      throw new HttpError(401, 'UNAUTHORIZED', '登录后可查看关注流');
    }
    sendFeed(ctx, { viewerId: viewer ? viewer.id : null, tab, topic: '' });
  });

  router.add('GET', '/api/community/topics', async (ctx) => {
    const rows = db.prepare('SELECT * FROM topics ORDER BY sort').all();
    sendJson(ctx.res, 200, { items: rows.map((t) => ({ slug: t.slug, title: t.title })) });
  });

  router.add('GET', '/api/community/topics/:slug', async (ctx) => {
    const topic = db.prepare('SELECT * FROM topics WHERE slug = ?').get(ctx.params.slug);
    if (!topic) throw new HttpError(404, 'TOPIC_NOT_FOUND', '话题不存在');
    let viewer = null;
    try { viewer = authenticate(db, ctx.req).user; } catch { viewer = null; }
    const limit = Math.min(Number(ctx.query.get('limit') || 20) || 20, 50);
    const rows = feedRows({ viewerId: viewer ? viewer.id : null, tab: 'recommend', topic: topic.slug, limit });
    const items = rows.map((r) => postView(r, viewer ? viewer.id : null));
    sendJson(ctx.res, 200, {
      topic: { slug: topic.slug, title: topic.title },
      items,
      nextCursor: items.length === limit ? `${items[items.length - 1].createdAt}|${items[items.length - 1].id}` : null
    });
  });

  router.add('GET', '/api/community/posts/:id', async (ctx) => {
    const post = loadPost(ctx.params.id);
    if (!post || post.deleted_at) throw new HttpError(404, 'POST_NOT_FOUND', '内容不存在');
    let viewer = null;
    try { viewer = authenticate(db, ctx.req).user; } catch { viewer = null; }
    const isAuthor = Boolean(viewer && viewer.id === post.author_id);

    if (post.status !== 'published' && !isAuthor) {
      throw new HttpError(404, 'POST_NOT_FOUND', '内容不存在');
    }
    if (post.status === 'published' && viewer && !isAuthor && blockedPair(viewer.id, post.author_id)) {
      throw new HttpError(404, 'POST_NOT_FOUND', '内容不存在');
    }
    sendJson(ctx.res, 200, {
      post: postView(post, viewer ? viewer.id : null),
      review: post.status !== 'published'
        ? { state: post.status, visibleToAuthorOnly: true, reason: post.block_reason || '', canRetry: post.status === 'unavailable' }
        : null
    });
  });

  /* --------------------------- 点赞 / 收藏 --------------------------- */

  function toggle(table, postId, userId) {
    const hit = db.prepare(`SELECT 1 AS x FROM ${table} WHERE post_id = ? AND user_id = ?`).get(postId, userId);
    if (hit) {
      db.prepare(`DELETE FROM ${table} WHERE post_id = ? AND user_id = ?`).run(postId, userId);
      return false;
    }
    db.prepare(`INSERT INTO ${table} (user_id, post_id, created_at) VALUES (?, ?, ?)`).run(userId, postId, nowIso());
    return true;
  }

  function requirePublished(id) {
    const post = loadPost(id);
    if (!post || post.deleted_at || post.status !== 'published') {
      throw new HttpError(404, 'POST_NOT_FOUND', '内容不存在');
    }
    return post;
  }

  router.add('POST', '/api/community/posts/:id/like', async (ctx) => {
    const { user } = authenticate(db, ctx.req);
    const post = requirePublished(ctx.params.id);
    const liked = toggle('post_likes', post.id, user.id);
    const { likeCount } = countsOf(post.id, user.id);
    ctx.track('post_interaction', { interaction_type: 'like', target_type: 'post' }, { userId: user.id, objectType: 'post', objectId: post.id });
    sendJson(ctx.res, 200, { liked, likeCount, postId: post.id });
  });

  router.add('POST', '/api/community/posts/:id/favorite', async (ctx) => {
    const { user } = authenticate(db, ctx.req);
    const post = requirePublished(ctx.params.id);
    const favorited = toggle('post_favorites', post.id, user.id);
    const { favoriteCount } = countsOf(post.id, user.id);
    ctx.track('post_interaction', { interaction_type: 'favorite', target_type: 'post' }, { userId: user.id, objectType: 'post', objectId: post.id });
    sendJson(ctx.res, 200, { favorited, favoriteCount, postId: post.id });
  });

  router.add('GET', '/api/community/me/favorites', async (ctx) => {
    const { user } = authenticate(db, ctx.req);
    const rows = db.prepare(
      `SELECT c.* FROM post_favorites f JOIN content_items c ON c.id = f.post_id
        WHERE f.user_id = ? AND c.status = 'published' AND c.deleted_at IS NULL
        ORDER BY f.created_at DESC`
    ).all(user.id);
    sendJson(ctx.res, 200, { items: rows.map((r) => postView(r, user.id)) });
  });

  /* ---------------------------- 关注关系 ---------------------------- */

  router.add('POST', '/api/community/users/:id/follow', async (ctx) => {
    const { user } = authenticate(db, ctx.req);
    if (ctx.params.id === user.id) {
      throw new HttpError(400, 'SELF_FOLLOW', '不能关注自己');
    }
    const target = db.prepare('SELECT id FROM users WHERE id = ?').get(ctx.params.id);
    if (!target) throw new HttpError(404, 'USER_NOT_FOUND', '用户不存在');

    const hit = db.prepare('SELECT 1 AS x FROM follows WHERE follower_id = ? AND followee_id = ?').get(user.id, target.id);
    if (hit) {
      db.prepare('DELETE FROM follows WHERE follower_id = ? AND followee_id = ?').run(user.id, target.id);
    } else {
      db.prepare('INSERT INTO follows (follower_id, followee_id, created_at) VALUES (?, ?, ?)').run(user.id, target.id, nowIso());
    }
    const followers = db.prepare('SELECT COUNT(*) AS c FROM follows WHERE followee_id = ?').get(target.id).c;
    ctx.track('post_interaction', { interaction_type: 'follow', target_type: 'user' }, { userId: user.id, objectType: 'user', objectId: target.id });
    sendJson(ctx.res, 200, { following: !hit, followerCount: followers, userId: target.id });
  });

  router.add('GET', '/api/community/me/follows', async (ctx) => {
    const { user } = authenticate(db, ctx.req);
    const rows = db.prepare(
      `SELECT u.id, u.nickname, u.avatar_url FROM follows f JOIN users u ON u.id = f.followee_id
        WHERE f.follower_id = ? ORDER BY f.created_at DESC`
    ).all(user.id);
    sendJson(ctx.res, 200, {
      items: rows.map((u) => ({ id: u.id, nickname: u.nickname, avatarUrl: u.avatar_url || '' }))
    });
  });

  /* ------------------------------ 评论 ------------------------------ */

  function commentView(row, postAuthorId, viewerId) {
    const author = db.prepare('SELECT nickname FROM users WHERE id = ?').get(row.author_id) || {};
    const replyTo = row.reply_to_id
      ? (db.prepare('SELECT author_id FROM content_items WHERE id = ?').get(row.reply_to_id) || {}).author_id
      : null;
    const replyName = replyTo
      ? ((db.prepare('SELECT nickname FROM users WHERE id = ?').get(replyTo) || {}).nickname || '')
      : '';
    return {
      id: row.id,
      author: { id: row.author_id, nickname: author.nickname || '邻居' },
      text: row.status === 'deleted' ? '该评论已删除' : row.text,
      postId: row.parent_id,
      parentId: row.reply_to_id || null,
      rootId: row.root_id || null,
      depth: Number(row.depth || 0),
      displayDepth: Math.min(Number(row.depth || 0), DISPLAY_DEPTH),
      replyToName: replyName,
      deleted: row.status === 'deleted',
      mine: Boolean(viewerId && viewerId === row.author_id),
      canDelete: Boolean(viewerId && (viewerId === row.author_id || viewerId === postAuthorId)),
      createdAt: row.created_at
    };
  }

  router.add('POST', '/api/community/posts/:id/comments', async (ctx) => {
    const { user } = authenticate(db, ctx.req);
    const post = requirePublished(ctx.params.id);
    const body = await readBody(ctx.req);

    const text = typeof body.text === 'string' ? body.text.trim() : '';
    if (!text) throw new HttpError(400, 'VALIDATION_FAILED', '评论不能为空', { text: '评论不能为空' });
    if (charLength(text) > MAX_COMMENT) {
      throw new HttpError(400, 'VALIDATION_FAILED', `评论最多 ${MAX_COMMENT} 字`, { text: `评论最多 ${MAX_COMMENT} 字` });
    }

    let parent = null;
    if (body.parentId) {
      parent = db.prepare("SELECT * FROM content_items WHERE id = ? AND kind = 'comment'").get(body.parentId);
      if (!parent || parent.parent_id !== post.id) {
        throw new HttpError(404, 'COMMENT_NOT_FOUND', '要回复的评论不存在');
      }
      if (parent.status === 'deleted') {
        throw new HttpError(409, 'COMMENT_DELETED', '该评论已删除，无法回复');
      }
    }

    const item = await safety.createContent(user.id, { kind: 'comment', text, parentId: post.id });
    if (item.status === 'blocked') {
      // 只拦本条，不影响父帖与已有评论
      throw new HttpError(422, 'MODERATION_BLOCKED', '评论未通过', { reason: item.block_reason, appeal: true });
    }

    const depth = parent ? Number(parent.depth || 0) + 1 : 0;
    const rootId = parent ? (parent.root_id || parent.id) : item.id;
    db.prepare('UPDATE content_items SET root_id = ?, depth = ?, reply_to_id = ? WHERE id = ?')
      .run(rootId, depth, parent ? parent.id : null, item.id);

    const fresh = db.prepare('SELECT * FROM content_items WHERE id = ?').get(item.id);
    ctx.track('post_interaction', { interaction_type: 'comment', target_type: 'post' }, { userId: user.id, objectType: 'post', objectId: post.id });
    sendJson(ctx.res, 201, {
      comment: commentView(fresh, post.author_id, user.id),
      pending: fresh.status !== 'published'
    });
  });

  router.add('GET', '/api/community/posts/:id/comments', async (ctx) => {
    const post = requirePublished(ctx.params.id);
    let viewer = null;
    try { viewer = authenticate(db, ctx.req).user; } catch { viewer = null; }

    const rows = db.prepare(
      `SELECT * FROM content_items
        WHERE parent_id = ? AND kind = 'comment' AND status IN ('published','deleted')
        ORDER BY created_at ASC, id ASC`
    ).all(post.id);

    // 展示层级最多 3 层：更深的回复挂到最近的 2 层祖先上，不丢内容
    const byId = new Map(rows.map((r) => [r.id, r]));
    const items = rows.map((row) => {
      const view = commentView(row, post.author_id, viewer ? viewer.id : null);
      if (view.displayDepth === DISPLAY_DEPTH && row.reply_to_id) {
        let p = byId.get(row.reply_to_id);
        while (p && Number(p.depth || 0) >= DISPLAY_DEPTH) p = byId.get(p.reply_to_id);
        view.displayParentId = p ? p.id : null;
      } else {
        view.displayParentId = row.reply_to_id || null;
      }
      return view;
    });
    sendJson(ctx.res, 200, { items, total: items.length });
  });

  router.add('DELETE', '/api/community/comments/:id', async (ctx) => {
    const { user } = authenticate(db, ctx.req);
    const row = db.prepare("SELECT * FROM content_items WHERE id = ? AND kind = 'comment'").get(ctx.params.id);
    if (!row || row.status === 'deleted') throw new HttpError(404, 'COMMENT_NOT_FOUND', '评论不存在');
    const post = loadPost(row.parent_id);
    if (!post) throw new HttpError(404, 'POST_NOT_FOUND', '内容不存在');
    if (row.author_id !== user.id && post.author_id !== user.id) {
      throw new HttpError(403, 'FORBIDDEN', '只能删除自己的评论');
    }
    // 软删除：保留占位与子树，后代回复仍可见
    db.prepare("UPDATE content_items SET status = 'deleted', deleted_at = ?, text = '' WHERE id = ?")
      .run(nowIso(), row.id);
    const children = db.prepare(
      "SELECT COUNT(*) AS c FROM content_items WHERE reply_to_id = ? AND status = 'published'"
    ).get(row.id).c;
    sendJson(ctx.res, 200, { ok: true, commentId: row.id, keptReplies: children });
  });

  /* ------------------------- 我的内容（作者视角） ------------------------- */

  router.add('GET', '/api/community/me/posts', async (ctx) => {
    const { user } = authenticate(db, ctx.req);
    const rows = db.prepare(
      "SELECT * FROM content_items WHERE author_id = ? AND kind = 'post' AND deleted_at IS NULL ORDER BY created_at DESC"
    ).all(user.id);
    sendJson(ctx.res, 200, {
      items: rows.map((r) => ({ ...postView(r, user.id), reviewState: r.status }))
    });
  });

  return { sweepIdempotency };
}

module.exports = { registerCommunity, DISPLAY_DEPTH, MAX_IMAGES, MAX_TOPICS };
