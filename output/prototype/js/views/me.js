/* T01 · 我的、编辑资料、他人主页、关注列表、收藏与我的帖子 */
(function () {
  const A = window.App;
  const { Router, G, I, esc, S, go, Gate, toast, avatar, fmtDateFull, relTime } = A;
  const UI = window.UI;

  const needLogin = () => {
    if (G.loggedIn) return null;
    const next = location.hash.replace(/^#/, '') || '/me';
    return { redirect: '/login?next=' + encodeURIComponent(next) };
  };

  /* ---------------- 我的 ---------------- */
  Router.add('/me', () => {
    const g = needLogin(); if (g) return g;
    const me = G.me;
    const pets = G.myPets();
    const myReqs = S.state.requests.filter(r => r.publisherId === me.id);
    const pending = myReqs.filter(r => r.state === '待接单').length;
    const myApps = S.state.applications.filter(a => a.applicantId === me.id);
    const unreadN = G.notifUnread() + G.msgUnread();

    return {
      title: '我的',
      html: `
      <div class="topbar"><span style="font-size:17px;font-weight:700;letter-spacing:.5px;color:#3F2E22">我的</span>
        <button class="iconbtn" data-act="go" data-to="/settings" aria-label="设置">
          <svg width="21" height="21" viewBox="0 0 24 24" fill="none"><circle cx="12" cy="12" r="3.2" stroke="currentColor" stroke-width="1.6"/><path d="M19.2 12c0-.5-.05-1-.14-1.47l1.7-1.2-1.9-3.28-1.94.83a7.3 7.3 0 00-2.53-1.46L14.1 3.4h-4.2l-.29 2.02a7.3 7.3 0 00-2.53 1.46L5.14 6.05 3.24 9.33l1.7 1.2a7.2 7.2 0 000 2.94l-1.7 1.2 1.9 3.28 1.94-.83a7.3 7.3 0 002.53 1.46l.29 2.02h4.2l.29-2.02a7.3 7.3 0 002.53-1.46l1.94.83 1.9-3.28-1.7-1.2c.09-.47.14-.97.14-1.47z" stroke="currentColor" stroke-width="1.5" stroke-linejoin="round"/></svg>
        </button>
      </div>

      <div class="card solid rise" style="--i:1;margin-top:2px">
        <div class="phead">
          ${avatar(me, 'xl')}
          <div class="pn">
            <h1>${esc(me.nickname)}</h1>
            <p class="bio">${me.bio ? esc(me.bio) : '<span style="color:var(--faint)">还没有简介</span>'}</p>
            <p class="join">${esc(fmtDateFull(me.joined))} 加入 · ${esc(me.district || '南宁')}</p>
          </div>
        </div>
        <div class="btnrow" style="margin-top:14px">
          <button class="btn btn-ghost btn-sm" data-act="go" data-to="/me/edit">编辑资料</button>
          <button class="btn btn-ghost btn-sm" data-act="go" data-to="/me/follows">关注与粉丝</button>
        </div>
        <div class="hr"></div>
        ${UI.credit(me.id)}
      </div>

      <div class="list rise" style="--i:2;margin-top:12px">
        <button class="row" data-act="go" data-to="/messages">
          <span class="rl"><b>消息</b></span>
          <span class="rv">${unreadN ? unreadN + ' 条未读' : '无未读'}${I.chev}</span>
        </button>
        <button class="row" data-act="go" data-to="/pets">
          <span class="rl"><b>宠物档案</b></span>
          <span class="rv">${pets.length} 只${I.chev}</span>
        </button>
        <button class="row" data-act="go" data-to="/requests">
          <span class="rl"><b>我发布的</b></span>
          <span class="rv">${pending ? pending + ' 单待接' : myReqs.length + ' 单'}${I.chev}</span>
        </button>
        <button class="row" data-act="go" data-to="/apply/list">
          <span class="rl"><b>我的申请</b></span>
          <span class="rv">${myApps.length} 条${I.chev}</span>
        </button>
      </div>

      <div class="list rise" style="--i:3;margin-top:12px">
        <button class="row" data-act="go" data-to="/me/saves">
          <span class="rl"><b>我的收藏</b></span>
          <span class="rv">${S.state.saves.length} 条${I.chev}</span>
        </button>
        <button class="row" data-act="go" data-to="/me/posts">
          <span class="rl"><b>我的帖子</b></span>
          <span class="rv">${S.state.posts.filter(p => p.authorId === me.id && p.status !== 'deleted').length} 条${I.chev}</span>
        </button>
      </div>

      <div class="list rise" style="--i:4;margin-top:12px">
        <button class="row" data-act="go" data-to="/report/list">
          <span class="rl"><b>举报记录</b></span>
          <span class="rv">${I.chev}</span>
        </button>
        <button class="row" data-act="go" data-to="/blocklist">
          <span class="rl"><b>黑名单</b></span>
          <span class="rv">${S.state.blocks.filter(b => b.by === me.id).length} 人${I.chev}</span>
        </button>
      </div>

      <button class="btn btn-quiet btn-block" style="margin-top:14px;height:44px;font-size:13px" data-act="logout">退出登录</button>
      <div style="height:6px"></div>`
    };
  }, { tab: 'me' });

  /* ---------------- 编辑资料 ---------------- */
  Router.add('/me/edit', () => {
    const g = needLogin(); if (g) return g;
    const me = G.me;
    return {
      title: '编辑资料',
      html: `${A.nav('编辑资料')}
      <form data-submit="profile" style="margin-top:6px" novalidate>
        <div class="card solid" style="padding:16px">
          <div class="field">
            <label for="nick">昵称</label>
            <input class="ctl" id="nick" name="nickname" maxlength="20" value="${esc(me.nickname)}" autocomplete="off">
            <div class="hint">2–20 个字</div>
          </div>
          <div class="field" style="margin-bottom:0">
            <label for="bio">简介</label>
            <textarea class="ctl" id="bio" name="bio" maxlength="100" placeholder="写一句">${esc(me.bio)}</textarea>
            <div class="hint"><span id="bioCount">${me.bio.length}</span>/100</div>
          </div>
        </div>
        <div class="form-note" style="margin-top:12px">昵称与简介对所有访问你主页的人可见。</div>
        <button class="btn btn-primary btn-block" style="margin-top:16px" type="submit">保存</button>
      </form>`,
      mount() {
        const bio = document.getElementById('bio');
        const cnt = document.getElementById('bioCount');
        bio.addEventListener('input', () => { cnt.textContent = bio.value.length; });
      }
    };
  }, { noTab: true });

  A.action('submit:profile', (fd, form) => {
    const nickname = String(fd.get('nickname') || '').trim();
    const bio = String(fd.get('bio') || '').trim();
    let bad = false;
    form.querySelectorAll('.err').forEach(e => e.remove());
    form.querySelectorAll('.invalid').forEach(e => e.classList.remove('invalid'));
    const err = (sel, msg) => {
      const el = form.querySelector(sel);
      el.classList.add('invalid');
      const d = document.createElement('div');
      d.className = 'err';
      d.innerHTML = `${I.info}<span>${esc(msg)}</span>`;
      el.parentNode.appendChild(d);
      bad = true;
    };
    if (nickname.length < 2 || nickname.length > 20) err('#nick', '昵称需要 2–20 个字');
    if (bio.length > 100) err('#bio', '简介最多 100 个字');
    if (bad) { toast('请先修正填写内容'); return; }

    G.me.nickname = nickname;
    G.me.bio = bio;
    A.save();
    A.back();
    setTimeout(() => toast('资料已更新'), 140);
  });

  /* ---------------- 他人主页 ---------------- */
  Router.add('/user/:id', ctx => {
    const uid = ctx.params.id;
    if (G.loggedIn && uid === S.state.session.userId) return { redirect: '/me' };
    const u = G.user(uid);
    if (!u.id) return { html: A.emptyState('用户不存在'), title: '用户不存在' };

    if (G.loggedIn && G.iBlocked(uid)) {
      return {
        html: `${A.nav(u.nickname)}<div class="empty" style="padding-top:70px"><b>你已拉黑该用户</b><p>双方内容互不可见</p>
        <button class="btn btn-ghost btn-sm" data-act="go" data-to="/blocklist">管理黑名单</button></div>`,
        title: '已拉黑'
      };
    }

    const tab = ctx.query.tab || 'posts';
    const posts = S.state.posts.filter(p => p.authorId === uid && p.status === 'published');
    const pets = S.state.pets.filter(p => p.ownerId === uid && !p.archived && (p.visibility === 'community' || p.visibility === 'service'));
    const reviews = S.state.reviews.filter(r => r.revieweeId === uid && r.status !== 'hidden');
    const c = UI.creditOf(uid);
    const following = G.isFollowing(uid);

    const body = tab === 'pets'
      ? (pets.length ? pets.map(p => petMini(p)).join('') : A.emptyState('没有公开的宠物', '对方未将宠物设为社区可见'))
      : tab === 'reviews'
        ? (reviews.length ? reviews.map(r => reviewCard(r)).join('') : A.emptyState('暂无评价', c.reviews ? '' : '还没有完成过服务'))
        : (posts.length ? posts.map(p => UI.postRow(p)).join('') : A.emptyState('还没有帖子'));

    return {
      title: u.nickname,
      html: `${A.nav(u.nickname, {
        act: G.loggedIn ? `<button data-act="userMore" data-id="${uid}" aria-label="更多">${I.more}</button>` : ''
      })}
      <div class="card solid">
        <div class="phead">
          ${avatar(u, 'xl')}
          <div class="pn">
            <h1>${esc(u.nickname)}</h1>
            <p class="bio">${u.bio ? esc(u.bio) : '<span style="color:var(--faint)">没有填写简介</span>'}</p>
            <p class="join">${esc(fmtDateFull(u.joined))} 加入 · ${esc(u.district || '南宁')}</p>
          </div>
        </div>
        <div class="btnrow" style="margin-top:12px">
          ${G.loggedIn
            ? `<button class="btn ${following ? 'btn-ghost' : 'btn-primary'} btn-sm" data-act="toggleFollow" data-id="${uid}">${following ? '已关注' : '关注'}</button>`
            : `<button class="btn btn-primary btn-sm" data-act="go" data-to="/login?next=${encodeURIComponent('/user/' + uid)}">关注</button>`}
          <button class="btn btn-ghost btn-sm" data-act="go" data-to="/report/new?target=user&id=${uid}">举报</button>
        </div>
        <div class="hr"></div>
        ${UI.credit(uid)}
      </div>

      <div class="tabline">
        <button class="${tab === 'posts' ? 'on' : ''}" data-act="go" data-to="/user/${uid}?tab=posts">帖子<span class="n">${posts.length}</span></button>
        <button class="${tab === 'pets' ? 'on' : ''}" data-act="go" data-to="/user/${uid}?tab=pets">宠物<span class="n">${pets.length}</span></button>
        <button class="${tab === 'reviews' ? 'on' : ''}" data-act="go" data-to="/user/${uid}?tab=reviews">评价<span class="n">${reviews.length}</span></button>
      </div>
      <div>${body}</div>
      <div style="height:6px"></div>`
    };
  }, { noTab: true });

  function petMini(p) {
    return `<div class="petcard">
      <span class="img">${p.avatar ? `<img src="${esc(p.avatar)}" alt="">` : `<span class="av-fallback" style="width:100%;height:100%;border-radius:18px;display:grid;place-items:center;font-size:18px">${esc(p.name.slice(0, 1))}</span>`}</span>
      <span class="grow"><b>${esc(p.name)}</b><small>${esc(p.breed)} · ${esc(A.ageOf(p.birthday))} · ${esc(p.gender)}</small></span>
    </div>`;
  }

  function reviewCard(r) {
    const who = G.user(r.reviewerId);
    const dims = Object.entries(r.dims || {}).map(([k, v]) => `<span class="chip-s">${esc(k)} ${v}</span>`).join('');
    return `<div class="pcard" style="cursor:default">
      <div class="pcard-top">${avatar(who, 's')}
        <div class="grow"><b>${esc(who.nickname)}</b><small>${esc(relTime(r.createdAt))} · ${r.outcome === 'cancelled' ? '取消后评价' : '完成单'}</small></div>
        ${A.stars(r.rating, 12)}
      </div>
      <p class="pcard-txt">${esc(r.text || '未填写文字评价')}</p>
      <div class="chips" style="margin-top:10px">${dims}${(r.tags || []).map(t => `<span class="chip-s">${esc(t)}</span>`).join('')}</div>
      ${r.status === 'appealed' ? `<div class="form-note" style="margin-top:8px">该评价正在申诉处理中，暂不隐藏</div>` : ''}
    </div>`;
  }

  A.action('toggleFollow', d => {
    if (!Gate.require('关注')) return;
    const i = S.state.follows.findIndex(f => f.from === S.state.session.userId && f.to === d.id);
    if (i >= 0) { S.state.follows.splice(i, 1); toast('已取消关注'); }
    else { S.state.follows.push({ from: S.state.session.userId, to: d.id }); toast('已关注'); }
    A.save();
    A.render();
  });

  A.action('userMore', d => {
    if (!Gate.require('操作')) return;
    A.openSheet(`<h2>更多</h2>
      <div class="list" style="margin-top:14px">
        <button class="row" data-act="go" data-to="/report/new?target=user&id=${d.id}"><span class="rl"><b>举报该用户</b></span>${I.chev}</button>
        <button class="row danger" data-act="blockUser" data-id="${d.id}"><span class="rl"><b>加入黑名单</b></span>${I.chev}</button>
      </div>
      <button class="cta" data-act="closeSheet" style="background:none;color:var(--ink-2);box-shadow:inset 0 0 0 1px rgba(122,88,58,.14)">取消</button>`);
  });

  A.action('blockUser', async d => {
    A.closeSheet();
    const u = G.user(d.id);
    const ok = await A.confirmSheet({
      title: '将 ' + u.nickname + ' 加入黑名单？',
      body: '双方主页内容互不可见，对方无法向你的需求提交申请，也无法发起会话。',
      confirmText: '加入黑名单', danger: true
    });
    if (!ok) return;
    S.state.blocks.push({ by: S.state.session.userId, target: d.id, at: A.Clock.label() });
    A.save();
    A.render();
    toast('已加入黑名单');
  });

  /* ---------------- 关注与粉丝 ---------------- */
  Router.add('/me/follows', ctx => {
    const g = needLogin(); if (g) return g;
    const tab = ctx.query.tab || 'following';
    const me = S.state.session.userId;
    const ids = tab === 'following'
      ? S.state.follows.filter(f => f.from === me).map(f => f.to)
      : S.state.follows.filter(f => f.to === me).map(f => f.from);

    return {
      title: '关注与粉丝',
      html: `${A.nav('关注与粉丝')}
      <div class="seg" style="margin:8px 0 14px">
        <button class="${tab === 'following' ? 'on' : ''}" data-act="go" data-to="/me/follows?tab=following">关注 ${S.state.follows.filter(f => f.from === me).length}</button>
        <button class="${tab === 'followers' ? 'on' : ''}" data-act="go" data-to="/me/follows?tab=followers">粉丝 ${S.state.follows.filter(f => f.to === me).length}</button>
      </div>
      ${ids.length ? `<div class="list">${ids.map(id => {
        const u = G.user(id);
        const on = G.isFollowing(id);
        return `<div class="row">
          ${avatar(u, 'm')}
          <span class="rl" data-act="go" data-to="/user/${id}"><b>${esc(u.nickname)}</b><small>${esc(u.bio || '没有简介')}</small></span>
          <button class="btn btn-xs ${on ? 'btn-ghost' : 'btn-primary'}" data-act="toggleFollow" data-id="${id}">${on ? '已关注' : '关注'}</button>
        </div>`;
      }).join('')}</div>` : A.emptyState(tab === 'following' ? '还没有关注任何人' : '还没有粉丝', '', `<button class="btn btn-ghost btn-sm" data-act="go" data-to="/community">去社区看看</button>`)}`
    };
  }, { noTab: true });

  /* ---------------- 收藏 / 帖子 ---------------- */
  Router.add('/me/saves', () => {
    const g = needLogin(); if (g) return g;
    const list = S.state.saves.map(id => G.post(id)).filter(p => p && p.status === 'published');
    return {
      title: '我的收藏',
      html: `${A.nav('我的收藏')}
      <div style="margin-top:6px">${list.length ? list.map(p => UI.postRow(p)).join('') :
        A.emptyState('还没有收藏', '在帖子右上角收藏后会出现在这里', `<button class="btn btn-ghost btn-sm" data-act="go" data-to="/community">去社区</button>`)}</div>`
    };
  }, { noTab: true });

  Router.add('/me/posts', () => {
    const g = needLogin(); if (g) return g;
    const me = S.state.session.userId;
    const list = S.state.posts.filter(p => p.authorId === me && p.status !== 'deleted');
    return {
      title: '我的帖子',
      html: `${A.nav('我的帖子', { act: `<button data-act="go" data-to="/compose">发布</button>` })}
      <div style="margin-top:6px">${list.length ? list.map(p => UI.postRow(p, { owner: true })).join('') :
        A.emptyState('还没有发过帖子', '', `<button class="btn btn-ghost btn-sm" data-act="go" data-to="/compose">去发布</button>`)}</div>`
    };
  }, { noTab: true });
})();
