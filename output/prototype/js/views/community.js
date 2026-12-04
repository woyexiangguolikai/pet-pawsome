/* T04 · 社区推荐/关注/话题与发布器；T05 · 帖子详情、多级评论、删除 */
(function () {
  const A = window.App;
  const { Router, G, I, esc, S, go, Gate, toast } = A;
  const UI = window.UI;

  const PHOTOS = ['assets/community_photo.png', 'assets/pet_juzi.png', 'assets/pet_buding.png', 'assets/pet_daxiong.png'];
  const MAX_IMG = 9;

  const visiblePosts = () => S.state.posts.filter(p => p.status === 'published' && !G.iBlocked(p.authorId));
  const topicOf = id => S.state.topics.find(t => t.id === id);
  const draft = () => {
    if (!S.state.composeDraft) S.state.composeDraft = { text: '', images: [], topic: null, pet: null };
    return S.state.composeDraft;
  };

  /* ---------------- 社区 ---------------- */
  Router.add('/community', ctx => {
    const tab = ctx.query.tab === 'follow' ? 'follow' : 'recommend';
    const fail = ctx.query.fail === '1';
    let list = visiblePosts();
    if (tab === 'follow') {
      const fol = G.follows();
      list = list.filter(p => fol.includes(p.authorId));
    }
    list = [...list].sort((a, b) => b.createdAt.localeCompare(a.createdAt));
    const following = G.follows().length;

    return {
      title: '社区',
      html: `
      <div class="topbar"><span style="font-size:17px;font-weight:700;letter-spacing:.5px;color:#3F2E22">社区</span>
        <button class="iconbtn" data-act="go" data-to="/compose" aria-label="发布" style="margin-right:-6px">
          <svg width="21" height="21" viewBox="0 0 24 24" fill="none"><path d="M4.6 19.4h14.8M6.8 15.2l1-3.6 7.6-7.6a1.8 1.8 0 012.6 0l.6.6a1.8 1.8 0 010 2.6l-7.6 7.6-3.6 1z" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"/></svg>
        </button>
      </div>

      <div class="seg plain" style="margin:2px 0 4px">
        <button class="${tab === 'recommend' ? 'on' : ''}" data-act="go" data-to="/community">推荐</button>
        <button class="${tab === 'follow' ? 'on' : ''}" data-act="go" data-to="/community?tab=follow">关注${following ? ' ' + following : ''}</button>
      </div>

      <div class="chips" style="margin:10px 0 14px">
        ${S.state.topics.map(t => `<button class="chip-s" data-act="go" data-to="/topic/${t.id}">#${esc(t.name)}</button>`).join('')}
      </div>

      ${fail ? A.errorState('内容加载失败') : ''}
      ${!fail && list.length === 0 && tab === 'follow'
        ? `<div class="empty"><b>关注的人还没有新内容</b><p>关注后这里只显示他们的帖子</p>
             <button class="btn btn-ghost btn-sm" data-act="go" data-to="/user/u_ayu">推荐关注 阿柚</button></div>`
        : ''}
      ${!fail && list.length === 0 && tab === 'recommend' ? A.emptyState('还没有内容') : ''}
      ${!fail ? list.map(p => UI.postRow(p)).join('') : ''}
      <div style="height:6px"></div>`
    };
  }, { tab: 'community' });

  /* ---------------- 话题聚合 ---------------- */
  Router.add('/topic/:id', ctx => {
    const t = topicOf(ctx.params.id);
    if (!t) return { html: A.emptyState('话题不存在') };
    const list = visiblePosts().filter(p => p.topic === t.id).sort((a, b) => b.createdAt.localeCompare(a.createdAt));
    return {
      title: '#' + t.name,
      html: `${A.nav('#' + t.name)}
      <div class="between" style="padding:2px 2px 12px">
        <span style="font-size:12px;color:var(--dim)">${t.count} 条内容 · 按最新排序</span>
        <button class="btn-text" data-act="go" data-to="/compose?topic=${t.id}">发到这个话题</button>
      </div>
      ${list.length ? list.map(p => UI.postRow(p)).join('') : A.emptyState('这个话题还没有内容')}`
    };
  }, { noTab: true });

  /* ---------------- 发布器 ---------------- */
  // 运营处置后的账号状态：受限或封禁时不允许发布
  function sanctionOf(uid) {
    const now = A.Clock.now();
    const list = (S.state.sanctions || []).filter(x => x.userId === uid && !x.liftedAt);
    const ban = list.find(x => x.type === 'ban');
    if (ban) return { type: 'ban', item: ban };
    const r = list.find(x => x.type === 'restrict' && x.until && new Date(x.until.replace(' ', 'T')) > now);
    return r ? { type: 'restrict', item: r } : null;
  }

  Router.add('/compose', ctx => {
    if (!G.loggedIn) return { redirect: '/login?next=' + encodeURIComponent('/compose') };
    const ban = sanctionOf(S.state.session.userId);
    if (ban) {
      return {
        title: '无法发布',
        noTab: true,
        html: `${A.nav('发布')}
        <div class="empty" style="padding-top:56px">
          <b>${ban.type === 'ban' ? '账号已被封禁' : '当前不能发布内容'}</b>
          <p style="line-height:1.65">${ban.type === 'restrict' ? '限制发布至 ' + esc(ban.item.until) + '，期满自动恢复。' : '如认为处理有误，可在「设置 · 帮助与反馈」提交申诉。'}</p>
          <p style="margin-top:6px;font-size:12px;color:var(--dim)">理由：${esc(ban.item.reason)}</p>
          <button class="btn btn-ghost btn-sm" data-act="go" data-to="/home">回到首页</button>
        </div>`
      };
    }
    const d = draft();
    if (ctx.query.topic && !d.topic) d.topic = ctx.query.topic;
    return {
      title: '发布',
      html: `${A.nav('发布', { act: `<button class="strong" data-act="publish">发布</button>` })}
      <div class="card solid" style="padding:14px 16px">
        <textarea id="body" class="ctl" maxlength="2000" placeholder="说点什么" style="border:0;background:none;padding:0;min-height:120px;font-size:15px;line-height:1.65">${esc(d.text)}</textarea>
        <div class="between" style="margin-top:6px">
          <span class="tiny" style="color:var(--faint)">不支持视频</span>
          <span class="tiny num" style="color:var(--faint)"><span id="cc">${d.text.length}</span>/2000</span>
        </div>
      </div>

      <div class="sec tight"><b>图片</b><span>${d.images.length}/${MAX_IMG}</span></div>
      <div class="grid3" id="grid">
        ${d.images.map((src, i) => `<div class="cell"><img src="${esc(src)}" alt=""><button class="del" data-act="rmImg" data-i="${i}" aria-label="移除">×</button></div>`).join('')}
        ${d.images.length < MAX_IMG ? `<div class="cell"><button class="add" style="width:100%" data-act="addImg" aria-label="添加图片">${I.img}</button></div>` : ''}
      </div>

      <div class="sec tight"><b>话题</b><span>最多 3 个</span></div>
      <div class="chips">
        ${S.state.topics.map(t => `<button class="chip-s ${d.topic === t.id ? 'on' : ''}" data-act="pickTopic" data-id="${t.id}">#${esc(t.name)}</button>`).join('')}
      </div>

      <div class="sec tight"><b>关联宠物</b><span>可选 1 只</span></div>
      <div class="chips">
        ${G.myPets().map(p => `<button class="chip-s ${d.pet === p.id ? 'on' : ''}" data-act="pickPetTag" data-id="${p.id}">
          ${p.avatar ? `<img src="${esc(p.avatar)}" style="width:16px;height:16px;border-radius:50%;object-fit:cover" alt="">` : ''}${esc(p.name)}
        </button>`).join('') || '<span class="tiny" style="color:var(--faint)">还没有宠物档案</span>'}
      </div>

      <div class="notice" style="margin-top:16px">${I.shield}<span>发布前会做文字与图片合规检测；命中屏蔽规则的内容不会进入公开信息流。</span></div>
      <div style="height:6px"></div>`,
      mount() {
        const body = document.getElementById('body');
        const cc = document.getElementById('cc');
        body.addEventListener('input', () => {
          d.text = body.value;
          cc.textContent = body.value.length;
          A.save();
        });
        // 把未提交的草稿持久化，切页/刷新不丢
        addEventListener('beforeunload', () => A.save(), { once: true });
      }
    };
  }, { noTab: true });

  A.action('addImg', () => {
    const d = draft();
    if (d.images.length >= MAX_IMG) { toast('最多 9 张图片'); return; }
    d.images.push(PHOTOS[d.images.length % PHOTOS.length]);
    A.save(); A.render();
  });
  A.action('rmImg', d0 => {
    const d = draft();
    d.images.splice(Number(d0.i), 1);
    A.save(); A.render();
  });
  A.action('pickTopic', d0 => {
    const d = draft();
    d.topic = d.topic === d0.id ? null : d0.id;
    A.save(); A.render();
  });
  A.action('pickPetTag', d0 => {
    const d = draft();
    d.pet = d.pet === d0.id ? null : d0.id;
    A.save(); A.render();
  });

  A.action('publish', () => {
    const ban = sanctionOf(S.state.session.userId);
    if (ban) { toast(ban.type === 'ban' ? '账号已被封禁，不能发布' : '限制发布期间不能发帖'); return; }
    const d = draft();
    const text = (document.getElementById('body') ? document.getElementById('body').value : d.text).trim();
    d.text = text;
    if (!text && !d.images.length) { toast('写点内容或加张图片'); return; }

    // 模拟机审：两条可复现规则
    const hitExternal = /加微信|二维码|vx|代购/i.test(text);
    const pending = /待检测/.test(text);

    const now = A.Clock.label();
    const post = {
      id: A.uid('po'), title: text.slice(0, 12), authorId: S.state.session.userId, petId: d.pet,
      text, images: [...d.images], topic: d.topic, likes: 0, comments: 0, saves: 0,
      createdAt: now, status: pending ? 'reviewing' : 'published',
      moderation: hitExternal ? { rule: 'R-OUTLINK', reason: '站外引流', at: now } : (pending ? { rule: 'PENDING', reason: '审核中', at: now } : null)
    };

    if (hitExternal) {
      A.openSheet(`<h2>发布未通过</h2>
        <p class="sub" style="line-height:1.6">内容命中屏蔽规则「站外引流」（R-OUTLINK），不会进入公开信息流。修改后可重新发布。</p>
        <button class="cta" data-act="closeSheet">返回修改</button>
        <button class="cta" data-act="appealSheet" style="margin-top:10px;background:none;color:var(--ink-2);box-shadow:inset 0 0 0 1px rgba(122,88,58,.14)">我要申诉</button>`);
      return;
    }

    S.state.posts.unshift(post);
    S.state.composeDraft = { text: '', images: [], topic: null, pet: null };
    A.save();
    toast(pending ? '已提交，审核中' : '已发布');
    go('/post/' + post.id, true);
  });

  A.action('appealSheet', () => {
    A.openSheet(`<h2>申诉说明</h2>
      <p class="sub" style="line-height:1.65">申诉会提交给运营复核，通常在 3 个工作日内给出结果。复核期间内容保持不公开。</p>
      <button class="cta" data-act="submitAppeal">提交申诉</button>
      <button class="cta" data-act="closeSheet" style="margin-top:10px;background:none;color:var(--ink-2);box-shadow:inset 0 0 0 1px rgba(122,88,58,.14)">取消</button>`);
  });
  A.action('submitAppeal', () => {
    S.state.appeals.push({
      id: A.uid('ap'), reviewId: null, appellantId: S.state.session.userId,
      reason: '对内容屏蔽结果有异议', evidence: [], status: 'submitted', handler: null,
      decision: null, createdAt: A.Clock.label(), reportId: null, kind: 'content'
    });
    A.save(); A.closeSheet(); toast('申诉已提交');
  });

  /* ---------------- 帖子详情 ---------------- */
  Router.add('/post/:id', ctx => {
    const p = G.post(ctx.params.id);
    if (!p || p.status === 'deleted') return { html: `${A.nav('帖子')}${A.emptyState('内容不存在或已删除')}`, title: '帖子' };
    if (p.status === 'published' && G.loggedIn && G.iBlocked(p.authorId)) {
      return { html: `${A.nav('帖子')}${A.emptyState('作者已被你拉黑', '内容不可见')}`, title: '帖子' };
    }
    const mine = G.loggedIn && p.authorId === S.state.session.userId;
    if (p.status === 'blocked' && !mine) {
      return {
        html: `${A.nav('帖子')}${A.emptyState('内容已被屏蔽', '该内容因违反社区规范不再展示，处理结果已通知作者')}`,
        title: '帖子', noTab: true
      };
    }
    const u = G.user(p.authorId);
    const topic = topicOf(p.topic);
    const liked = G.isLiked(p.id), saved = G.isSaved(p.id);
    const comments = S.state.comments.filter(c => c.postId === p.id);

    return {
      title: p.title || '帖子',
      html: `${A.nav('帖子', {
        act: `<button data-act="postMore" data-id="${p.id}" aria-label="更多">${I.more}</button>`
      })}
      ${p.status === 'reviewing' ? `<div class="notice warn" style="margin-bottom:10px">${I.info}<span><b>审核中。</b>仅你自己可见，不进入公开信息流。</span></div>` : ''}
      ${p.status === 'blocked' ? `<div class="notice warn" style="margin-bottom:10px">${I.info}<span><b>已屏蔽：${esc(p.moderation ? p.moderation.reason : '违规')}。</b>仅你与运营可见。</span></div>` : ''}

      <article class="pcard" style="cursor:default;padding:16px var(--card-pad)">
        <div class="pcard-top" data-act="go" data-to="/user/${p.authorId}">
          ${A.avatar(u, 'm')}
          <div class="grow"><b>${esc(u.nickname)}</b><small>${esc(A.relTime(p.createdAt))}${u.district ? ' · 南宁 ' + esc(u.district) : ''}</small></div>
          ${mine ? '<span class="tag">我的</span>' : ''}
        </div>
        <p class="pcard-txt" style="font-size:14.5px;line-height:1.72;color:#42301F;white-space:pre-wrap">${esc(p.text)}</p>
        ${p.images && p.images.length === 1 ? `<div class="pcard-img" style="height:220px"><img src="${esc(p.images[0])}" alt=""></div>` : ''}
        ${p.images && p.images.length > 1 ? `<div class="grid3" style="margin-top:10px">${p.images.map(s => `<div class="cell"><img src="${esc(s)}" alt=""></div>`).join('')}</div>` : ''}
        ${p.petId && G.pet(p.petId) && G.pet(p.petId).visibility !== 'private' ? `<div class="chips" style="margin-top:10px">
          <span class="chip-s">${I.paw}${esc(G.pet(p.petId).name)} · ${esc(G.pet(p.petId).breed)}</span></div>` : ''}
        <div class="pcard-foot">
          ${topic ? `<span class="tag">#${esc(topic.name)}</span>` : '<span></span>'}
          <span class="pcard-stat">
            <button class="${liked ? 'on' : ''}" data-act="toggleLike" data-id="${p.id}" style="display:inline-flex;align-items:center;gap:4px">${I.heart(liked)}${p.likes}</button>
            <button class="${saved ? 'on' : ''}" data-act="toggleSave" data-id="${p.id}" style="display:inline-flex;align-items:center;gap:4px">${I.star(saved)}${saved ? '已收藏' : '收藏'}</button>
          </span>
        </div>
      </article>

      <div class="sec tight"><b>评论 ${comments.filter(c => !c.deleted).length}</b></div>
      <div id="thread">${comments.length ? renderThread(p.id) : `<div class="empty-inline">还没有评论</div>`}</div>
      <div style="height:20px"></div>`,
      dock: `<div class="composer" style="position:static;padding:0;background:none;border:0;flex:1">
          <input id="cmt" placeholder="写下你的评论" maxlength="500">
          <button class="send" data-act="sendComment" data-id="${p.id}" aria-label="发送">${I.arrow}</button>
        </div>`,
      mount() {
        const input = document.getElementById('cmt');
        if (input) input.addEventListener('keydown', e => { if (e.key === 'Enter') { e.preventDefault(); A.Actions.sendComment({ id: p.id }); } });
      }
    };
  }, { noTab: true });

  function renderThread(postId) {
    const all = S.state.comments.filter(c => c.postId === postId);
    const kids = pid => all.filter(c => c.parentId === pid);
    const node = (c, depth) => {
      const u = G.user(c.authorId);
      const mine = G.loggedIn && c.authorId === S.state.session.userId;
      const post = G.post(postId);
      const canDel = mine || (G.loggedIn && post && post.authorId === S.state.session.userId);
      const sub = kids(c.id);
      return `<div class="cmt ${depth > 0 ? 'sub' : ''}" data-cid="${c.id}" style="margin-left:${Math.min(depth, 3) * 14}px">
        <div class="cmt-row">
          ${A.avatar(u, 's')}
          <div class="grow">
            <div class="cmt-head"><b>${esc(u.nickname)}</b><span>${esc(A.relTime(c.createdAt))}</span></div>
            ${c.deleted ? `<p class="cmt-txt" style="color:var(--faint)">该评论已删除</p>` : `<p class="cmt-txt">${esc(c.text)}</p>`}
            <div class="cmt-acts">
              ${c.deleted ? '' : `<button data-act="replyTo" data-id="${c.id}" data-name="${esc(u.nickname)}">回复</button>`}
              ${canDel && !c.deleted ? `<button data-act="delComment" data-id="${c.id}">删除</button>` : ''}
            </div>
          </div>
        </div>
        ${sub.length ? `<div class="cmt-kids">${sub.map(x => node(x, depth + 1)).join('')}</div>` : ''}
      </div>`;
    };
    return all.filter(c => !c.parentId).map(c => node(c, 0)).join('');
  }

  let replyTarget = null;
  A.action('replyTo', d => {
    if (!Gate.require('回复')) return;
    replyTarget = d.id;
    const input = document.getElementById('cmt');
    input.placeholder = '回复 @' + d.name;
    input.focus();
    document.getElementById('thread').scrollIntoView({ block: 'end' });
    toast('正在回复 @' + d.name);
  });

  A.action('sendComment', d => {
    if (!Gate.require('评论')) return;
    const input = document.getElementById('cmt');
    const text = input.value.trim();
    if (!text) { toast('写点内容'); return; }
    const c = {
      id: A.uid('c'), postId: d.id, authorId: S.state.session.userId,
      parentId: replyTarget, rootId: replyTarget ? (S.state.comments.find(x => x.id === replyTarget) || {}).rootId || replyTarget : null,
      text, createdAt: A.Clock.label(), deleted: false
    };
    S.state.comments.push(c);
    const post = G.post(d.id);
    if (post) post.comments = S.state.comments.filter(x => x.postId === d.id && !x.deleted).length;
    A.save();
    replyTarget = null;
    A.render();
    const el = document.querySelector('.cmt[data-cid="' + c.id + '"]') || document.getElementById('thread');
    if (el) el.scrollIntoView({ block: 'center', behavior: 'smooth' });
    toast('评论已发布');
  });

  A.action('delComment', async d => {
    const c = S.state.comments.find(x => x.id === d.id);
    if (!c) return;
    const kids = S.state.comments.filter(x => x.parentId === c.id && !x.deleted);
    const ok = await A.confirmSheet({
      title: '删除这条评论？',
      body: kids.length ? `该评论下有 ${kids.length} 条回复，删除后回复会保留并显示「该评论已删除」。` : '删除后不可恢复。',
      confirmText: '删除', danger: true
    });
    if (!ok) return;
    c.deleted = true; c.text = '';
    const post = G.post(c.postId);
    if (post) post.comments = S.state.comments.filter(x => x.postId === c.postId && !x.deleted).length;
    A.save(); A.render();
    toast('评论已删除');
  });

  A.action('toggleLike', d => {
    if (!Gate.require('点赞')) return;
    const post = G.post(d.id);
    const i = S.state.likes.indexOf(d.id);
    if (i >= 0) { S.state.likes.splice(i, 1); post.likes = Math.max(0, post.likes - 1); }
    else { S.state.likes.push(d.id); post.likes += 1; }
    A.save(); A.render();
  });

  A.action('toggleSave', d => {
    if (!Gate.require('收藏')) return;
    const post = G.post(d.id);
    const i = S.state.saves.indexOf(d.id);
    if (i >= 0) { S.state.saves.splice(i, 1); post.saves = Math.max(0, post.saves - 1); toast('已取消收藏'); }
    else { S.state.saves.push(d.id); post.saves += 1; toast('已收藏'); }
    A.save(); A.render();
  });

  A.action('postMore', d => {
    const post = G.post(d.id);
    const mine = G.loggedIn && post.authorId === S.state.session.userId;
    A.openSheet(`<h2>更多</h2>
      <div class="list" style="margin-top:14px">
        ${mine ? `<button class="row danger" data-act="delPost" data-id="${post.id}"><span class="rl"><b>删除帖子</b></span>${I.chev}</button>`
               : `<button class="row" data-act="go" data-to="/report/new?target=post&id=${post.id}"><span class="rl"><b>举报帖子</b></span>${I.chev}</button>
                  <button class="row danger" data-act="blockAuthor" data-id="${post.authorId}"><span class="rl"><b>拉黑作者</b></span>${I.chev}</button>`}
      </div>
      <button class="cta" data-act="closeSheet" style="background:none;color:var(--ink-2);box-shadow:inset 0 0 0 1px rgba(122,88,58,.14)">取消</button>`);
  });

  A.action('delPost', async d => {
    A.closeSheet();
    const post = G.post(d.id);
    const ok = await A.confirmSheet({ title: '删除这篇帖子？', body: '删除后从信息流移除，已产生的互动不再展示。', confirmText: '删除', danger: true });
    if (!ok) return;
    post.status = 'deleted';
    A.save(); go('/community', true); toast('帖子已删除');
  });

  A.action('blockAuthor', async d => {
    A.closeSheet();
    const u = G.user(d.id);
    const ok = await A.confirmSheet({ title: '拉黑 ' + u.nickname + '？', body: '双方内容与主页互不可见，且不能发起新的申请或会话。', confirmText: '拉黑', danger: true });
    if (!ok) return;
    S.state.blocks.push({ by: S.state.session.userId, target: d.id, at: A.Clock.label() });
    A.save(); go('/community', true); toast('已拉黑');
  });
})();
