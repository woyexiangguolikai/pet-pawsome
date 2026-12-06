'use strict';

/**
 * D03-01～17 验收执行（虚构数据，不依赖微信凭据）
 *
 * 语义对照：PRD 5.2.1–5.2.4、7.3/7.4；原型 output/prototype/验收索引.md T04、T05。
 *
 * 明确边界：审核走 #8 的本地规则引擎（local-rules），不是微信内容安全服务联调；
 * 因此「审核通过/拦截」只证明状态机与信息流过滤，不代表真实风控水平（见验收索引）。
 */

const test = require('node:test');
const assert = require('node:assert');
const { startServer, api, loginAs, uploadImages, uploadImage } = require('../helpers');

const T0 = Date.parse('2026-12-04T10:00:00+08:00');

async function withServer(overrides, fn) {
  const clock = { ms: T0 };
  const ctx = await startServer({ now: () => clock.ms, ...overrides });
  ctx.clock = clock;
  try {
    return await fn(ctx);
  } finally {
    await ctx.stop();
  }
}

function body(over = {}) {
  return {
    text: '布丁今天在青秀山跑了三圈',
    images: [],
    topics: ['walk'],
    ...over
  };
}

function post(ctx, token, over = {}) {
  return api(ctx, 'POST', '/api/community/posts', { token, body: body(over) });
}

/* ------------------------------ 发布 ------------------------------ */

test('D03-01 9 图 + 正文 + 话题发布成功，进入推荐流', async () => {
  await withServer({}, async (ctx) => {
    const { token } = await loginAs(ctx, 'xiaoman');
    const images = await uploadImages(ctx, token, 9);
    const res = await post(ctx, token, { images, topics: ['walk', 'daily'] });
    assert.equal(res.status, 201, JSON.stringify(res.body));
    assert.equal(res.body.post.status, 'published');
    assert.equal(res.body.post.images.length, 9);
    assert.deepEqual(res.body.post.topics.map((t) => t.slug), ['walk', 'daily']);
    assert.equal(res.body.post.topics[0].title, '遛狗');
    assert.equal(res.body.review, null);

    const feed = await api(ctx, 'GET', '/api/community/feed');
    assert.ok(feed.body.items.some((p) => p.id === res.body.post.id), '应进入推荐流');
  });
});

test('D03-02 第 10 张图被拒且不落库', async () => {
  await withServer({}, async (ctx) => {
    const { token } = await loginAs(ctx, 'xiaoman');
    const before = ctx.db.prepare("SELECT COUNT(*) AS c FROM content_items WHERE kind = 'post'").get().c;
    const images = await uploadImages(ctx, token, 10);
    const res = await post(ctx, token, { images });
    assert.equal(res.status, 400);
    assert.equal(res.body.error.code, 'IMAGE_LIMIT');
    assert.ok(res.body.error.fields.images.includes('10'));
    const after = ctx.db.prepare("SELECT COUNT(*) AS c FROM content_items WHERE kind = 'post'").get().c;
    assert.equal(after, before, '被拒的帖子不得写入');
  });
});

test('D03-03 纯图帖允许，空白内容拒绝', async () => {
  await withServer({}, async (ctx) => {
    const { token } = await loginAs(ctx, 'xiaoman');
    const pics = await uploadImages(ctx, token, 2);
    const picOnly = await post(ctx, token, { text: '', images: pics });
    assert.equal(picOnly.status, 201);
    assert.equal(picOnly.body.post.text, '');

    const empty = await post(ctx, token, { text: '   ', images: [] });
    assert.equal(empty.status, 400);
    assert.equal(empty.body.error.code, 'CONTENT_EMPTY');
  });
});

test('D03-04 正文 2000 字上限', async () => {
  await withServer({}, async (ctx) => {
    const { token } = await loginAs(ctx, 'xiaoman');
    const long = await post(ctx, token, { text: '布'.repeat(2001) });
    assert.equal(long.status, 400);
    assert.equal(long.body.error.code, 'CONTENT_TOO_LONG');
  });
});

test('D03-05 话题最多 3 个，且必须来自话题库', async () => {
  await withServer({}, async (ctx) => {
    const { token } = await loginAs(ctx, 'xiaoman');
    const four = await post(ctx, token, { topics: ['walk', 'daily', 'feeding', 'health'] });
    assert.equal(four.status, 400);
    assert.ok(four.body.error.fields.topics);

    const unknown = await post(ctx, token, { topics: ['walk', 'not-exist'] });
    assert.equal(unknown.status, 400);
    assert.equal(unknown.body.error.fields.topics, '请选择有效话题');

    const three = await post(ctx, token, { topics: ['walk', 'daily', 'feeding'] });
    assert.equal(three.status, 201);
    assert.equal(three.body.post.topics.length, 3);
  });
});

/* ------------------------------ 审核与信息流 ------------------------------ */

const FAILING_PROVIDER = {
  check: async () => {
    const err = new Error('timeout');
    err.code = 'TIMEOUT';
    throw err;
  }
};

test('D03-06 审核中的帖子不进公开流，仅作者可见', async () => {
  await withServer({ moderation: { timeoutMs: 500, retryPlanMs: [60000, 300000, 1800000], provider: FAILING_PROVIDER } }, async (ctx) => {
    const { token } = await loginAs(ctx, 'xiaoman');
    const res = await post(ctx, token);
    assert.equal(res.status, 201);
    assert.equal(res.body.post.status, 'pending');
    assert.equal(res.body.review.state, 'pending');
    assert.equal(res.body.review.visibleToAuthorOnly, true);

    const feed = await api(ctx, 'GET', '/api/community/feed');
    assert.equal(feed.body.items.length, 0, '审核中不得进入推荐流');

    const guest = await api(ctx, 'GET', `/api/community/posts/${res.body.post.id}`);
    assert.equal(guest.status, 404, '对外一律 404');

    const author = await api(ctx, 'GET', `/api/community/posts/${res.body.post.id}`, { token });
    assert.equal(author.status, 200);
    assert.equal(author.body.review.state, 'pending');
  });
});

test('D03-07 审核未通过：整帖不发布、给原因类别与申诉入口', async () => {
  await withServer({}, async (ctx) => {
    const { token } = await loginAs(ctx, 'xiaoman');
    const res = await post(ctx, token, { text: '想要布丁的加微信 abc123' });
    assert.equal(res.status, 422);
    assert.equal(res.body.error.code, 'MODERATION_BLOCKED');
    assert.equal(res.body.error.fields.reason, '站外引流');
    assert.equal(res.body.error.fields.appeal, true);
    assert.equal(JSON.stringify(res.body).includes('关键词'), false, '不暴露规则细节');

    const feed = await api(ctx, 'GET', '/api/community/feed');
    assert.equal(feed.body.items.length, 0);

    const mine = ctx.db.prepare("SELECT * FROM content_items WHERE kind = 'post'").all();
    assert.equal(mine.length, 1);
    assert.equal(mine[0].status, 'blocked');
  });
});

test('D03-08 图片违规：上传阶段拦截，发布阶段不接受未上传路径', async () => {
  await withServer({}, async (ctx) => {
    const { token } = await loginAs(ctx, 'xiaoman');

    // DEV12：图片在进入帖子之前就要过机审，命中即拒绝落盘
    const bad = await uploadImage(ctx, token, { name: 'qr-code.png' });
    assert.equal(bad.status, 422, JSON.stringify(bad.body));
    assert.equal(bad.body.error.code, 'MODERATION_BLOCKED');
    assert.equal(bad.body.error.fields.reason, '隐私泄露');
    assert.equal(ctx.count('upload_assets') >= 1, true, '被拒的上传留一条可审计记录');
    assert.equal(ctx.app.uploads.byName('qr-code.png'), null, '被拒的图片不落盘');

    const good = await uploadImages(ctx, token, 2);
    const feed = await api(ctx, 'GET', '/api/community/feed');
    assert.equal(feed.body.items.length, 0, '拦截发生在上传，不会有半截帖子');

    // 绕过上传、直接塞一个没登记过的受管路径：发布被拒
    const forged = await post(ctx, token, { images: [good[0], { url: '/uploads/qr-code.png' }] });
    assert.equal(forged.status, 400);
    assert.equal(forged.body.error.code, 'IMAGE_NOT_READY');
    assert.ok(forged.body.error.fields.images.includes('第2张'));
  });
});

test('D03-09 游标分页不重复、不遗漏', async () => {
  await withServer({}, async (ctx) => {
    const { token } = await loginAs(ctx, 'xiaoman');
    const ids = [];
    for (let i = 0; i < 3; i += 1) {
      const res = await post(ctx, token, { text: `第 ${i + 1} 条` });
      assert.equal(res.status, 201);
      ids.push(res.body.post.id);
    }

    const page1 = await api(ctx, 'GET', '/api/community/feed?limit=2');
    assert.equal(page1.body.items.length, 2);
    assert.ok(page1.body.nextCursor);

    const page2 = await api(ctx, 'GET', `/api/community/feed?limit=2&cursor=${encodeURIComponent(page1.body.nextCursor)}`);
    assert.equal(page2.body.items.length, 1);
    const seen = [...page1.body.items, ...page2.body.items].map((p) => p.id);
    assert.equal(new Set(seen).size, 3, '两页合起来应恰好 3 条');
    assert.deepEqual(seen.sort(), ids.sort());
  });
});

test('D03-10 关注流只显示关注作者的帖子', async () => {
  await withServer({}, async (ctx) => {
    const man = await loginAs(ctx, 'xiaoman');
    const ayou = await loginAs(ctx, 'ayou');
    const zhou = await loginAs(ctx, 'laozhou');

    const mine = await post(ctx, man.token, { text: '小满的帖子' });
    await post(ctx, zhou.token, { text: '老周的帖子' });

    const before = await api(ctx, 'GET', '/api/community/feed?tab=follow', { token: ayou.token });
    assert.equal(before.body.items.length, 0, '没关注任何人时为空');

    const follow = await api(ctx, 'POST', `/api/community/users/${man.user.id}/follow`, { token: ayou.token, body: {} });
    assert.equal(follow.body.following, true);

    const after = await api(ctx, 'GET', '/api/community/feed?tab=follow', { token: ayou.token });
    assert.equal(after.body.items.length, 1);
    assert.equal(after.body.items[0].id, mine.body.post.id);

    const guest = await api(ctx, 'GET', '/api/community/feed?tab=follow');
    assert.equal(guest.status, 401);
  });
});

test('D03-11 话题聚合只返回该话题的帖子', async () => {
  await withServer({}, async (ctx) => {
    const { token } = await loginAs(ctx, 'xiaoman');
    const walk = await post(ctx, token, { text: '散步', topics: ['walk'] });
    await post(ctx, token, { text: '喂食', topics: ['feeding'] });

    const res = await api(ctx, 'GET', '/api/community/topics/walk');
    assert.equal(res.status, 200);
    assert.equal(res.body.topic.title, '遛狗');
    assert.equal(res.body.items.length, 1);
    assert.equal(res.body.items[0].id, walk.body.post.id);

    const none = await api(ctx, 'GET', '/api/community/topics/nope');
    assert.equal(none.status, 404);
  });
});

/* ------------------------------ 评论 ------------------------------ */

test('D03-12 多级回复：parent / root / depth 正确，展示最多 3 层', async () => {
  await withServer({}, async (ctx) => {
    const man = await loginAs(ctx, 'xiaoman');
    const ayou = await loginAs(ctx, 'ayou');
    const p = await post(ctx, man.token);

    const c1 = await api(ctx, 'POST', `/api/community/posts/${p.body.post.id}/comments`, {
      token: ayou.token, body: { text: '第一层' }
    });
    assert.equal(c1.body.comment.depth, 0);
    assert.equal(c1.body.comment.rootId, c1.body.comment.id);

    const c2 = await api(ctx, 'POST', `/api/community/posts/${p.body.post.id}/comments`, {
      token: man.token, body: { text: '第二层', parentId: c1.body.comment.id }
    });
    assert.equal(c2.body.comment.depth, 1);
    assert.equal(c2.body.comment.rootId, c1.body.comment.id);
    assert.equal(c2.body.comment.replyToName, ayou.user.nickname);

    const c3 = await api(ctx, 'POST', `/api/community/posts/${p.body.post.id}/comments`, {
      token: ayou.token, body: { text: '第三层', parentId: c2.body.comment.id }
    });
    assert.equal(c3.body.comment.depth, 2);
    assert.equal(c3.body.comment.displayDepth, 2);

    const c4 = await api(ctx, 'POST', `/api/community/posts/${p.body.post.id}/comments`, {
      token: man.token, body: { text: '第四层', parentId: c3.body.comment.id }
    });
    assert.equal(c4.body.comment.depth, 3, '真实层级照记');
    assert.equal(c4.body.comment.displayDepth, 2, '展示折叠到第 3 层');
    assert.equal(c4.body.comment.rootId, c1.body.comment.id);

    const list = await api(ctx, 'GET', `/api/community/posts/${p.body.post.id}/comments`);
    assert.equal(list.body.total, 4);
    const deep = list.body.items.find((x) => x.id === c4.body.comment.id);
    assert.equal(deep.displayParentId, c2.body.comment.id, '第 4 层挂到第 2 层评论下，整体仍只展示 3 层');
    assert.equal(deep.replyToName, ayou.user.nickname);
  });
});

test('D03-13 回复某条回复时关联到正确的父评论，且不能跨帖回复', async () => {
  await withServer({}, async (ctx) => {
    const man = await loginAs(ctx, 'xiaoman');
    const ayou = await loginAs(ctx, 'ayou');
    const p1 = await post(ctx, man.token, { text: '帖一' });
    const p2 = await post(ctx, man.token, { text: '帖二' });

    const c1 = await api(ctx, 'POST', `/api/community/posts/${p1.body.post.id}/comments`, {
      token: ayou.token, body: { text: 'c1' }
    });
    const c2 = await api(ctx, 'POST', `/api/community/posts/${p1.body.post.id}/comments`, {
      token: man.token, body: { text: 'c2', parentId: c1.body.comment.id }
    });
    const reply = await api(ctx, 'POST', `/api/community/posts/${p1.body.post.id}/comments`, {
      token: ayou.token, body: { text: '回复 c2', parentId: c2.body.comment.id }
    });
    assert.equal(reply.body.comment.parentId, c2.body.comment.id);
    assert.equal(reply.body.comment.rootId, c1.body.comment.id);
    assert.equal(reply.body.comment.replyToName, man.user.nickname);

    const cross = await api(ctx, 'POST', `/api/community/posts/${p2.body.post.id}/comments`, {
      token: ayou.token, body: { text: '跨帖', parentId: c1.body.comment.id }
    });
    assert.equal(cross.status, 404, '不能把别的帖子的评论当父级');
  });
});

test('D03-14 删除父评论后替换为占位，子回复保留', async () => {
  await withServer({}, async (ctx) => {
    const man = await loginAs(ctx, 'xiaoman');
    const ayou = await loginAs(ctx, 'ayou');
    const p = await post(ctx, man.token);

    const c1 = await api(ctx, 'POST', `/api/community/posts/${p.body.post.id}/comments`, {
      token: ayou.token, body: { text: '会被删掉' }
    });
    await api(ctx, 'POST', `/api/community/posts/${p.body.post.id}/comments`, {
      token: man.token, body: { text: '子回复', parentId: c1.body.comment.id }
    });

    const stranger = await loginAs(ctx, 'laozhou');
    const denied = await api(ctx, 'DELETE', `/api/community/comments/${c1.body.comment.id}`, { token: stranger.token });
    assert.equal(denied.status, 403, '非作者且非帖主不能删');

    const del = await api(ctx, 'DELETE', `/api/community/comments/${c1.body.comment.id}`, { token: ayou.token });
    assert.equal(del.status, 200);
    assert.equal(del.body.keptReplies, 1);

    const list = await api(ctx, 'GET', `/api/community/posts/${p.body.post.id}/comments`);
    const gone = list.body.items.find((x) => x.id === c1.body.comment.id);
    assert.equal(gone.deleted, true);
    assert.equal(gone.text, '该评论已删除');
    const child = list.body.items.find((x) => x.parentId === c1.body.comment.id);
    assert.ok(child, '子回复仍在');
    assert.equal(child.text, '子回复');

    const again = await api(ctx, 'POST', `/api/community/posts/${p.body.post.id}/comments`, {
      token: man.token, body: { text: '再回', parentId: c1.body.comment.id }
    });
    assert.equal(again.status, 409, '已删除评论不可再回复');
  });
});

test('D03-15 点赞可逆、幂等，只保留一条关系', async () => {
  await withServer({}, async (ctx) => {
    const man = await loginAs(ctx, 'xiaoman');
    const ayou = await loginAs(ctx, 'ayou');
    const p = await post(ctx, man.token);

    const on = await api(ctx, 'POST', `/api/community/posts/${p.body.post.id}/like`, { token: ayou.token, body: {} });
    assert.equal(on.body.liked, true);
    assert.equal(on.body.likeCount, 1);

    const again = await api(ctx, 'POST', `/api/community/posts/${p.body.post.id}/like`, { token: ayou.token, body: {} });
    assert.equal(again.body.liked, false);
    assert.equal(again.body.likeCount, 0);
    assert.equal(ctx.db.prepare('SELECT COUNT(*) AS c FROM post_likes').get().c, 0);

    await api(ctx, 'POST', `/api/community/posts/${p.body.post.id}/like`, { token: ayou.token, body: {} });
    const zhou = await loginAs(ctx, 'laozhou');
    const second = await api(ctx, 'POST', `/api/community/posts/${p.body.post.id}/like`, { token: zhou.token, body: {} });
    assert.equal(second.body.likeCount, 2, '两个人各一条');

    const feed = await api(ctx, 'GET', '/api/community/feed', { token: ayou.token });
    assert.equal(feed.body.items[0].liked, true);
    assert.equal(feed.body.items[0].likeCount, 2);
  });
});

test('D03-16 收藏可逆，并同步到我的收藏', async () => {
  await withServer({}, async (ctx) => {
    const man = await loginAs(ctx, 'xiaoman');
    const ayou = await loginAs(ctx, 'ayou');
    const p = await post(ctx, man.token);
    const id = p.body.post.id;

    const on = await api(ctx, 'POST', `/api/community/posts/${id}/favorite`, { token: ayou.token, body: {} });
    assert.equal(on.body.favorited, true);
    assert.equal(on.body.favoriteCount, 1);

    const list = await api(ctx, 'GET', '/api/community/me/favorites', { token: ayou.token });
    assert.equal(list.body.items.length, 1);
    assert.equal(list.body.items[0].id, id);

    const off = await api(ctx, 'POST', `/api/community/posts/${id}/favorite`, { token: ayou.token, body: {} });
    assert.equal(off.body.favorited, false);
    assert.equal(off.body.favoriteCount, 0);
    const empty = await api(ctx, 'GET', '/api/community/me/favorites', { token: ayou.token });
    assert.equal(empty.body.items.length, 0);
  });
});

test('D03-17 关注可逆；拉黑作者后其帖子不再进入信息流', async () => {
  await withServer({}, async (ctx) => {
    const man = await loginAs(ctx, 'xiaoman');
    const zhou = await loginAs(ctx, 'laozhou');
    const ayou = await loginAs(ctx, 'ayou');

    const zhouPost = await post(ctx, zhou.token, { text: '老周的日常' });
    const manPost = await post(ctx, man.token, { text: '小满的日常' });
    assert.equal(zhouPost.status, 201);
    assert.equal(manPost.status, 201);

    const follow = await api(ctx, 'POST', `/api/community/users/${zhou.user.id}/follow`, { token: ayou.token, body: {} });
    assert.equal(follow.body.following, true);
    const follows = await api(ctx, 'GET', '/api/community/me/follows', { token: ayou.token });
    assert.equal(follows.body.items.length, 1);
    assert.equal(follows.body.items[0].id, zhou.user.id);

    const unfollow = await api(ctx, 'POST', `/api/community/users/${zhou.user.id}/follow`, { token: ayou.token, body: {} });
    assert.equal(unfollow.body.following, false);
    assert.equal(unfollow.body.followerCount, 0);

    const self = await api(ctx, 'POST', `/api/community/users/${ayou.user.id}/follow`, { token: ayou.token, body: {} });
    assert.equal(self.status, 400);

    const block = await api(ctx, 'POST', `/api/blocks/${zhou.user.id}`, { token: ayou.token, body: {} });
    assert.equal(block.status, 200);

    const feed = await api(ctx, 'GET', '/api/community/feed', { token: ayou.token });
    assert.equal(feed.body.items.some((p) => p.author.id === zhou.user.id), false, '被拉黑作者的帖子应隐藏');
    assert.ok(feed.body.items.some((p) => p.id === manPost.body.post.id));
  });
});
