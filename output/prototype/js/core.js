/* 核心：状态存储 / 路由 / 权限守卫 / 交互委托 / 通用组件
 * 约定：视图函数返回 {html, mount?}，所有状态写入后调用 save() 并局部重绘。
 */
(function () {
  'use strict';

  const LS_KEY = 'cz.proto.v1';

  /* ------------------------------ utils ------------------------------ */
  const esc = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const money = n => (Math.round(Number(n) * 100) / 100).toFixed(Number(n) % 1 === 0 ? 0 : 2);
  const pad = n => String(n).padStart(2, '0');
  const uid = p => p + '_' + Math.random().toString(36).slice(2, 7);
  const clone = o => JSON.parse(JSON.stringify(o));
  const clamp = (v, a, b) => Math.max(a, Math.min(b, v));

  const MONTH = ['1月', '2月', '3月', '4月', '5月', '6月', '7月', '8月', '9月', '10月', '11月', '12月'];
  function fmtDate(iso) {
    if (!iso) return '—';
    const [y, m, d] = iso.split('-').map(Number);
    return `${MONTH[m - 1]}${d}日`;
  }
  function fmtDateFull(iso) {
    if (!iso) return '—';
    const [y, m, d] = iso.split('-').map(Number);
    return `${y}.${pad(m)}.${pad(d)}`;
  }
  function fmtWeekday(iso) {
    const d = new Date(iso + 'T00:00:00');
    return '周' + '日一二三四五六'[d.getDay()];
  }
  function fmtTime(iso) {
    if (!iso) return '—';
    const d = new Date(iso);
    return `${pad(d.getHours())}:${pad(d.getMinutes())}`;
  }
  function relTime(iso) {
    const mins = Math.round((Clock.now() - new Date(iso)) / 60000);
    if (mins < 1) return '刚刚';
    if (mins < 60) return mins + ' 分钟前';
    if (mins < 1440) return Math.floor(mins / 60) + ' 小时前';
    if (mins < 1440 * 7) return Math.floor(mins / 1440) + ' 天前';
    return fmtDateFull(iso.slice(0, 10));
  }
  function ageOf(birthday) {
    if (!birthday) return null;
    const b = new Date(birthday + 'T00:00:00');
    const n = Clock.now();
    let y = n.getFullYear() - b.getFullYear();
    let m = n.getMonth() - b.getMonth();
    if (m < 0 || (m === 0 && n.getDate() < b.getDate())) { y--; m += 12; }
    if (y <= 0) return m + ' 个月';
    return y + ' 岁';
  }
  const birthdayFromAge = (years, months) => {
    const n = Clock.now();
    const d = new Date(n.getFullYear() - years, n.getMonth() - (months || 0), n.getDate());
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
  };

  /* ------------------------- 演示时钟（可推进） ------------------------- */
  const Clock = {
    offset: 0,
    now() { return new Date(Date.now() + this.offset); },
    today() { const d = this.now(); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`; },
    setDemo(iso, time) {
      // 把"今天"设为指定日期，用于演示超时/失效分支
      const target = new Date(iso + 'T' + (time || '09:41') + ':00');
      this.offset = target.getTime() - Date.now();
      S.state.clock = iso + ' ' + (time || '09:41');
      save();
    },
    label() { const d = this.now(); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`; }
  };

  /* ------------------------------ store ------------------------------ */
  const S = {
    state: null,
    load() {
      let raw = null;
      try { raw = localStorage.getItem(LS_KEY); } catch (e) { }
      if (raw) {
        try { this.state = JSON.parse(raw); } catch (e) { this.state = null; }
      }
      if (!this.state || this.state.v !== SEED.v) this.reset(true);
      if (this.state.clock) {
        const t = new Date(this.state.clock.replace(' ', 'T') + ':00');
        if (!isNaN(t)) Clock.offset = t.getTime() - Date.now();
      }
      return this.state;
    },
    reset(silent) {
      this.state = clone(SEED.data);
      this.state.v = SEED.v;
      try { localStorage.setItem(LS_KEY, JSON.stringify(this.state)); } catch (e) { }
      if (!silent) { location.hash = '#/home'; render(); toast('演示数据已重置'); }
    }
  };
  function save() {
    try { localStorage.setItem(LS_KEY, JSON.stringify(S.state)); } catch (e) { }
  }

  /* ---------------------------- 数据访问 ---------------------------- */
  const G = {
    get me() { return S.state.users[S.state.session.userId] || null; },
    get loggedIn() { return !!S.state.session.loggedIn; },
    user: id => S.state.users[id] || { id: id || 'anon', nickname: '未知用户', avatar: '', bio: '' },
    pet: id => S.state.pets.find(p => p.id === id) || null,
    myPets: () => S.state.pets.filter(p => p.ownerId === S.state.session.userId && !p.archived),
    allMyPets: () => S.state.pets.filter(p => p.ownerId === S.state.session.userId),
    req: id => S.state.requests.find(r => r.id === id) || null,
    post: id => S.state.posts.find(p => p.id === id) || null,
    appsOf: rid => S.state.applications.filter(a => a.requestId === rid && a.status !== 'withdrawn'),
    myApp: rid => S.state.applications.find(a => a.requestId === rid && a.applicantId === S.state.session.userId && a.status !== 'withdrawn'),
    convOf: rid => S.state.convs.find(c => c.requestId === rid),
    reviewsOf: rid => S.state.reviews.filter(r => r.requestId === rid),
    myReview: (rid) => S.state.reviews.find(r => r.requestId === rid && r.reviewerId === S.state.session.userId),
    notifUnread: () => S.state.notifications.filter(n => n.to === S.state.session.userId && !n.read).length,
    msgUnread: () => S.state.convs.filter(c => c.participants.includes(S.state.session.userId)).reduce((n, c) => n + (c.unread && c.unread[S.state.session.userId] || 0), 0),
    follows: id => S.state.follows.filter(f => f.from === (id || S.state.session.userId)).map(f => f.to),
    isFollowing: id => S.state.follows.some(f => f.from === S.state.session.userId && f.to === id),
    isBlocked: (a, b) => S.state.blocks.some(x => (x.by === a && x.target === b) || (x.by === b && x.target === a)),
    iBlocked: id => S.state.blocks.some(x => x.by === S.state.session.userId && x.target === id),
    isSaved: pid => S.state.saves.includes(pid),
    isLiked: pid => S.state.likes.includes(pid),
    commentsOf: pid => S.state.comments.filter(c => c.postId === pid)
  };

  /* ------------------------------ 路由 ------------------------------ */
  const Router = {
    routes: [],
    current: null,
    add(pattern, handler, meta) {
      const keys = [];
      const rx = new RegExp('^' + pattern.replace(/\/:([\w]+)/g, (_, k) => { keys.push(k); return '/([^/]+)'; }) + '$');
      // 静态段优先：/pet/new 必须先于 /pet/:id 命中
      const score = pattern.split('/').filter(Boolean).reduce((n, s) => n + (s.startsWith(':') ? 1 : 10), 0);
      this.routes.push({ rx, keys, handler, meta: meta || {}, score });
      this.routes.sort((a, b) => b.score - a.score);
      return this;
    },
    match(path) {
      for (const r of this.routes) {
        const m = path.match(r.rx);
        if (m) {
          const params = {};
          r.keys.forEach((k, i) => params[k] = decodeURIComponent(m[i + 1]));
          return { route: r, params };
        }
      }
      return null;
    },
    parse() {
      const raw = location.hash.replace(/^#/, '') || '/home';
      const [path, qs] = raw.split('?');
      const query = {};
      (qs || '').split('&').filter(Boolean).forEach(kv => {
        const [k, v] = kv.split('=');
        query[decodeURIComponent(k)] = decodeURIComponent(v || '');
      });
      return { path: path || '/home', query };
    }
  };

  let mountQueue = [];
  const navStack = [];
  function onMount(fn) { mountQueue.push(fn); }

  function render() {
    const { path, query } = Router.parse();
    const hit = Router.match(path);
    const view = document.getElementById('view');
    mountQueue = [];
    if (navStack[navStack.length - 1] !== path) navStack.push(path);

    if (!hit) {
      Shell.chrome({ tab: null });
      view.innerHTML = `<div class="empty"><b>页面不存在</b><p>该原型路径尚未建立</p><button class="btn btn-ghost btn-sm" data-act="go" data-to="/home">回到首页</button></div>`;
      Router.current = { path };
      return;
    }

    Router.current = { path, query, params: hit.params, meta: hit.route.meta };
    let out;
    try {
      out = hit.route.handler({ params: hit.params, query, path });
    } catch (e) {
      console.error(e);
      out = { html: `<div class="empty"><b>渲染出错</b><p>${esc(e.message)}</p></div>` };
    }
    if (typeof out === 'string') out = { html: out };
    if (out.redirect) { location.replace('#' + out.redirect); return; }

    Shell.chrome({ tab: hit.route.meta.tab, dock: out.dock, noTab: hit.route.meta.noTab });
    view.className = out.cls || '';
    view.innerHTML = out.html;
    document.getElementById('app').scrollTop = 0;
    if (out.mount) out.mount();
    mountQueue.forEach(fn => { try { fn(); } catch (e) { console.error(e); } });
    document.title = (out.title ? out.title + ' · ' : '') + '宠爪日常';
  }

  function go(path, replace) {
    const target = '#' + path;
    if (location.hash === target) { render(); return; }
    if (replace) location.replace(target); else location.hash = target;
  }
  function back(fallback) {
    // 用应用内导航栈返回，避免退到浏览器空白页或跳出原型
    if (navStack.length > 1) {
      navStack.pop();
      const prev = navStack[navStack.length - 1];
      if (prev && prev !== Router.current.path) { location.hash = '#' + prev; return; }
      return back(fallback);
    }
    go(fallback || '/home', true);
  }

  /* ------------------------- 登录与权限守卫 ------------------------- */
  const Gate = {
    // 写操作统一入口：游客 → 登录 → 回原页
    require(actionLabel) {
      if (G.loggedIn) return true;
      const next = location.hash.replace(/^#/, '') || '/home';
      go('/login?next=' + encodeURIComponent(next) + '&why=' + encodeURIComponent(actionLabel || ''));
      return false;
    },
    // 会话/地址/健康等敏感视图
    participant(req) {
      if (!req) return false;
      const uid = S.state.session.userId;
      return req.publisherId === uid || req.selectedProviderId === uid;
    },
    canSeeAddress(req) {
      if (!G.loggedIn) return false;
      const uid = S.state.session.userId;
      if (req.publisherId === uid) return true;
      if (req.selectedProviderId !== uid) return false;
      return !!req.addressSharedAt;
    },
    canSeeHealth(petId, reqId) {
      const uid = S.state.session.userId;
      const pet = G.pet(petId);
      if (!pet) return false;
      if (pet.ownerId === uid) return true;
      if (!reqId) return false;
      const req = G.req(reqId);
      if (!req || req.selectedProviderId !== uid) return false;
      return S.state.grants.some(g => g.petId === petId && g.requestId === reqId && g.granteeId === uid && !g.revokedAt &&
        (!g.expiresAt || new Date(g.expiresAt) > Clock.now()));
    },
    deny(reason, hint) {
      return {
        html: `<div class="nav"><button class="back" data-act="back">${I.back}</button><h1>无法访问</h1></div>
        <div class="empty" style="padding-top:60px"><b>${esc(reason)}</b><p>${esc(hint || '该内容仅对相关当事人开放')}</p>
        <button class="btn btn-ghost btn-sm" data-act="back">返回上一页</button></div>`,
        title: '无法访问'
      };
    }
  };

  /* ---------------------------- 交互委托 ---------------------------- */
  const Actions = {};
  const action = (name, fn) => { Actions[name] = fn; };

  document.addEventListener('click', e => {
    const el = e.target.closest('[data-act]');
    if (!el) return;
    const name = el.dataset.act;
    if (!Actions[name]) return;
    e.preventDefault();
    Actions[name](el.dataset, el, e);
  });

  document.addEventListener('submit', e => {
    const f = e.target.closest('[data-submit]');
    if (!f) return;
    e.preventDefault();
    const name = f.dataset.submit;
    if (Actions['submit:' + name]) Actions['submit:' + name](new FormData(f), f, e);
  });

  document.addEventListener('change', e => {
    const el = e.target.closest('[data-change]');
    if (!el) return;
    const name = el.dataset.change;
    if (Actions['change:' + name]) Actions['change:' + name](el.dataset, el, e);
  });

  /* ------------------------------ 组件 ------------------------------ */
  const I = {
    back: `<svg width="21" height="21" viewBox="0 0 24 24" fill="none"><path d="M14.5 5.5L8 12l6.5 6.5" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"/></svg>`,
    chev: `<svg class="chev" width="7" height="12" viewBox="0 0 7 12" fill="none"><path d="M1 1l5 5-5 5" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/></svg>`,
    bell: `<svg width="21" height="21" viewBox="0 0 24 24" fill="none"><path d="M6.4 10.2a5.6 5.6 0 1111.2 0c0 3.4.9 4.6 1.6 5.4.4.5 0 1.2-.6 1.2H5.4c-.7 0-1-.7-.6-1.2.7-.8 1.6-2 1.6-5.4z" stroke="currentColor" stroke-width="1.6" stroke-linejoin="round"/><path d="M10.2 19.4a2 2 0 003.6 0" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"/></svg>`,
    msg: `<svg width="21" height="21" viewBox="0 0 24 24" fill="none"><path d="M4.6 6.6c0-1.1.9-2 2-2h10.8c1.1 0 2 .9 2 2v7.2c0 1.1-.9 2-2 2H9.4L5.9 19c-.6.5-1.3 0-1.3-.7V6.6z" stroke="currentColor" stroke-width="1.6" stroke-linejoin="round"/></svg>`,
    more: `<svg width="20" height="20" viewBox="0 0 24 24" fill="none"><circle cx="6" cy="12" r="1.5" fill="currentColor"/><circle cx="12" cy="12" r="1.5" fill="currentColor"/><circle cx="18" cy="12" r="1.5" fill="currentColor"/></svg>`,
    plus: `<svg width="18" height="18" viewBox="0 0 24 24" fill="none"><path d="M12 5.5v13M5.5 12h13" stroke="currentColor" stroke-width="1.9" stroke-linecap="round"/></svg>`,
    info: `<svg width="13" height="13" viewBox="0 0 24 24" fill="none"><circle cx="12" cy="12" r="9" stroke="currentColor" stroke-width="1.7"/><path d="M12 11v5.4" stroke="currentColor" stroke-width="1.7" stroke-linecap="round"/><circle cx="12" cy="7.9" r="1.05" fill="currentColor"/></svg>`,
    loc: `<svg width="11" height="13" viewBox="0 0 12 14" fill="none"><path d="M6 1.2c2.5 0 4.5 2 4.5 4.5C10.5 9.2 6 12.8 6 12.8S1.5 9.2 1.5 5.7c0-2.5 2-4.5 4.5-4.5z" stroke="currentColor" stroke-width="1.3"/><circle cx="6" cy="5.6" r="1.5" fill="currentColor"/></svg>`,
    paw: `<svg width="14" height="14" viewBox="0 0 20 20" fill="none"><ellipse cx="6.8" cy="6.6" rx="1.8" ry="2.2" fill="currentColor"/><ellipse cx="12.4" cy="5.9" rx="1.7" ry="2.1" fill="currentColor"/><ellipse cx="15.6" cy="9.4" rx="1.55" ry="1.9" fill="currentColor"/><ellipse cx="3.9" cy="10.2" rx="1.55" ry="1.9" fill="currentColor"/><path d="M9.7 10.6c2.5 0 4.6 1.6 4.6 3.8 0 1.5-1.1 2.4-2.6 2.4-.9 0-1.3-.4-1.9-.4s-1 .4-1.9.4c-1.5 0-2.6-.9-2.6-2.4 0-2.2 2.1-3.8 4.4-3.8z" fill="currentColor"/></svg>`,
    heart: (on) => `<svg width="17" height="17" viewBox="0 0 24 24" fill="${on ? 'currentColor' : 'none'}"><path d="M12 20s-7.4-4.6-7.4-9.4A4.1 4.1 0 0112 8.2a4.1 4.1 0 017.4 2.4C19.4 15.4 12 20 12 20z" stroke="currentColor" stroke-width="1.6" stroke-linejoin="round"/></svg>`,
    star: (on) => `<svg width="17" height="17" viewBox="0 0 24 24" fill="${on ? 'currentColor' : 'none'}"><path d="M12 3.6l2.6 5.3 5.9.9-4.3 4.1 1 5.8-5.2-2.7-5.2 2.7 1-5.8-4.3-4.1 5.9-.9L12 3.6z" stroke="currentColor" stroke-width="1.5" stroke-linejoin="round"/></svg>`,
    check: `<svg width="15" height="15" viewBox="0 0 24 24" fill="none"><path d="M5 12.6l4.4 4.4L19 7.4" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round"/></svg>`,
    arrow: `<svg width="14" height="14" viewBox="0 0 16 16" fill="none"><path d="M3.4 8h9.2M9 4.4L12.6 8 9 11.6" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/></svg>`,
    close: `<svg width="16" height="16" viewBox="0 0 24 24" fill="none"><path d="M6 6l12 12M18 6L6 18" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/></svg>`,
    shield: `<svg width="13" height="13" viewBox="0 0 24 24" fill="none"><path d="M12 3.2l7 2.6v5.4c0 4.2-2.9 7.3-7 8.6-4.1-1.3-7-4.4-7-8.6V5.8l7-2.6z" stroke="currentColor" stroke-width="1.6" stroke-linejoin="round"/><path d="M9.2 12l2 2 3.6-3.8" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/></svg>`,
    lock: `<svg width="13" height="13" viewBox="0 0 24 24" fill="none"><rect x="5" y="10.4" width="14" height="9.6" rx="3" stroke="currentColor" stroke-width="1.6"/><path d="M8.4 10.4V8a3.6 3.6 0 017.2 0v2.4" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"/></svg>`,
    img: `<svg width="18" height="18" viewBox="0 0 24 24" fill="none"><rect x="3.6" y="5" width="16.8" height="14" rx="3" stroke="currentColor" stroke-width="1.6"/><circle cx="9" cy="10" r="1.5" fill="currentColor"/><path d="M5 17l4.4-4.2 3.2 3 3-2.6L19 17" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/></svg>`,
  };

  const avatar = (user, size) => {
    const u = typeof user === 'string' ? G.user(user) : user;
    if (!u) return '';
    if (u.avatar) return `<img class="av ${size || 'm'}" src="${esc(u.avatar)}" alt="${esc(u.nickname)}">`;
    return `<span class="av ${size || 'm'} av-fallback">${esc((u.nickname || '?').slice(0, 1))}</span>`;
  };

  const nav = (title, opts) => {
    opts = opts || {};
    return `<div class="nav"><button class="back" data-act="${opts.backAct || 'back'}" aria-label="返回">${I.back}</button>
      <h1>${esc(title)}</h1>
      <div class="act">${opts.act || ''}</div></div>`;
  };

  const stars = (n, size) => {
    const s = size || 13;
    let out = '<span class="stars">';
    for (let i = 1; i <= 5; i++) out += `<svg width="${s}" height="${s}" viewBox="0 0 24 24" fill="${i <= Math.round(n) ? '#E8A24B' : 'rgba(122,88,58,.16)'}"><path d="M12 3.6l2.6 5.3 5.9.9-4.3 4.1 1 5.8-5.2-2.7-5.2 2.7 1-5.8-4.3-4.1 5.9-.9L12 3.6z"/></svg>`;
    return out + '</span>';
  };

  const statusTag = (state) => {
    const map = {
      '待接单': 'apr', '已确认': 'mint', '履约中': 'sky', '已完成': 'mint', '已取消': '', '已失效': ''
    };
    return `<span class="tag ${map[state] || ''}">${esc(state)}</span>`;
  };

  function toast(msg, ms) {
    const el = document.getElementById('toast');
    el.textContent = msg;
    el.classList.add('on');
    clearTimeout(el._t);
    el._t = setTimeout(() => el.classList.remove('on'), ms || 2100);
  }

  /* 底部确认面板（Promise） */
  let sheetResolve = null;
  function confirmSheet(o) {
    const scrim = document.getElementById('scrim');
    const sheet = document.getElementById('sheet');
    sheet.innerHTML = `<div class="grab"></div>
      <h2>${esc(o.title)}</h2>
      ${o.body ? `<p class="sub" style="line-height:1.6">${o.body}</p>` : ''}
      <button class="cta" data-sheet="ok" style="${o.danger ? 'background:linear-gradient(140deg,#B8553A,#9A4128)' : ''}">${esc(o.confirmText || '确认')}</button>
      <button class="cta" data-sheet="cancel" style="margin-top:10px;background:none;color:var(--ink-2);box-shadow:inset 0 0 0 1px rgba(122,88,58,.14)">取消</button>`;
    scrim.classList.add('on'); sheet.classList.add('on');
    document.body.classList.add('sheet-open');
    const done = v => {
      scrim.classList.remove('on'); sheet.classList.remove('on');
      document.body.classList.remove('sheet-open');
      sheet.onclick = null;
      if (sheetResolve) { sheetResolve(v); sheetResolve = null; }
    };
    sheet.onclick = e => { const b = e.target.closest('[data-sheet]'); if (b) done(b.dataset.sheet === 'ok'); };
    scrim.onclick = () => done(false);
    return new Promise(res => { sheetResolve = res; });
  }

  /* 通用底部面板（自定义内容） */
  function openSheet(html, opts) {
    const scrim = document.getElementById('scrim');
    const sheet = document.getElementById('sheet');
    sheet.innerHTML = `<div class="grab"></div>` + html;
    scrim.classList.add('on'); sheet.classList.add('on');
    document.body.classList.add('sheet-open');
    scrim.onclick = () => closeSheet();
    if (opts && opts.mount) opts.mount(sheet);
  }
  function closeSheet() {
    document.getElementById('scrim').classList.remove('on');
    document.getElementById('sheet').classList.remove('on');
    document.body.classList.remove('sheet-open');
  }

  /* 空态 / 失败重试 */
  const emptyState = (title, desc, action) => `<div class="empty"><b>${esc(title)}</b>${desc ? `<p>${esc(desc)}</p>` : ''}${action || ''}</div>`;
  const errorState = (msg, retryAct) => `<div class="state-err"><b>${esc(msg)}</b><p>网络请求失败，已保留当前内容</p><button class="btn btn-ghost btn-sm" data-act="${retryAct || 'retry'}">重试</button></div>`;

  /* ------------------------------ 外壳 ------------------------------ */
  const Shell = {
    chrome(o) {
      const tabbar = document.getElementById('tabbar');
      const app = document.getElementById('app');
      if (o.noTab) { tabbar.style.display = 'none'; app.classList.add('no-tab'); }
      else {
        tabbar.style.display = '';
        app.classList.remove('no-tab');
      }
      if (o.dock) {
        const dock = document.getElementById('dock');
        dock.style.display = 'flex';
        dock.innerHTML = o.dock;
        app.classList.add('with-dock');
      } else {
        document.getElementById('dock').style.display = 'none';
        app.classList.remove('with-dock');
      }
      const unreadMsg = G.msgUnread();
      const tabs = [
        { k: 'home', to: '/home', label: '首页', svg: `<path d="M4.3 10.4L12 4.2l7.7 6.2v8.1c0 1-.8 1.8-1.8 1.8h-3.2v-5h-5.4v5H6.1c-1 0-1.8-.8-1.8-1.8v-8.1z" stroke="currentColor" stroke-width="1.7" stroke-linejoin="round"/>` },
        { k: 'community', to: '/community', label: '社区', svg: `<path d="M4.6 6.6c0-1.1.9-2 2-2h10.8c1.1 0 2 .9 2 2v7.2c0 1.1-.9 2-2 2H9.4L5.9 19c-.6.5-1.3 0-1.3-.7V6.6z" stroke="currentColor" stroke-width="1.7" stroke-linejoin="round"/>` },
        { k: 'services', to: '/services', label: '服务', svg: `<rect x="4" y="4" width="6.6" height="6.6" rx="2" stroke="currentColor" stroke-width="1.7"/><rect x="13.4" y="4" width="6.6" height="6.6" rx="2" stroke="currentColor" stroke-width="1.7"/><rect x="4" y="13.4" width="6.6" height="6.6" rx="2" stroke="currentColor" stroke-width="1.7"/><rect x="13.4" y="13.4" width="6.6" height="6.6" rx="2" stroke="currentColor" stroke-width="1.7"/>` },
        { k: 'me', to: '/me', label: '我的', svg: `<circle cx="12" cy="8.6" r="3.5" stroke="currentColor" stroke-width="1.7"/><path d="M5.4 19.4c0-3.3 3-5.4 6.6-5.4s6.6 2.1 6.6 5.4" stroke="currentColor" stroke-width="1.7" stroke-linecap="round"/>` },
      ];
      tabbar.innerHTML = tabs.map(t => `
        <button class="tab ${o.tab === t.k ? 'on' : ''}" data-act="go" data-to="${t.to}" aria-label="${t.label}" ${o.tab === t.k ? 'aria-current="page"' : ''}>
          <svg width="21" height="21" viewBox="0 0 24 24" fill="none">${t.svg}</svg>
          ${t.k === 'me' && G.loggedIn && G.notifUnread() ? `<span class="nbadge">${G.notifUnread()}</span>` : ''}
        </button>`).join('');
    },
    status() {
      const el = document.getElementById('clock');
      const d = Clock.now();
      el.textContent = pad(d.getHours()) + ':' + pad(d.getMinutes());
    },
    demo() {
      const box = document.getElementById('demo');
      if (!box) return;
      const u = S.state.session;
      const roles = [
        { id: '', name: '游客', note: '未登录' },
        { id: 'u_me', name: '小满', note: '宠物主 · 发布方' },
        { id: 'u_ayu', name: '阿柚', note: '接单方 · 申请人甲' },
        { id: 'u_laozhou', name: '老周', note: '接单方 · 申请人乙' },
      ];
      const links = [
        ['/home', 'T00 首页'], ['/community', 'T04 社区'], ['/services', 'T06 服务大厅'],
        ['/me', 'T01 我的'], ['/pets', 'T02 宠物档案'], ['/messages', 'T12 消息'],
        ['/requests', 'T08 我发布的'], ['/apply/list', 'T07 我的申请'],
        ['/settings', 'T13 设置'], ['/report/list', 'T13 举报记录'],
        ['/flow', 'T16 走查卡'], ['/index', '验收索引']
      ];
      box.innerHTML = `<h4>演示控制台</h4>
        <div class="who">${roles.map(r => `<button data-act="switchUser" data-id="${r.id}" class="${u.userId === r.id || (!r.id && !u.loggedIn) ? 'on' : ''}">
          ${esc(r.name)}<span>${esc(r.note)}</span></button>`).join('')}</div>
        <h4>演示时钟</h4>
        <div class="hint">当前 ${esc(Clock.label())}</div>
        <div class="who" style="flex-direction:row;gap:6px;margin-top:2px">
          <button style="flex:1" data-act="clock" data-mode="reset">恢复</button>
          <button style="flex:1" data-act="clock" data-mode="+1d">+1 天</button>
          <button style="flex:1" data-act="clock" data-mode="+8d">+8 天</button>
        </div>
        <h4>页面</h4>
        <div>${links.map(l => `<a class="lnk" href="#${l[0]}">${esc(l[1])}</a>`).join('')}</div>
        <a class="lnk" href="ops.html" target="_blank">T14 运营端 ↗</a>
        <div class="hint" style="margin-top:10px">演示数据存于本机；状态写入即时生效，刷新保留。</div>
        <button class="reset" data-act="resetDemo">重置演示数据</button>`;
    }
  };

  /* ------------------------------ 动作库 ------------------------------ */
  action('go', d => go(d.to));
  action('back', () => back());
  action('closeSheet', () => closeSheet());
  action('retry', () => { render(); toast('已重新加载'); });
  action('noop', () => { });
  action('toast', d => toast(d.msg || ''));
  action('login', d => {
    S.state.session.loggedIn = true;
    S.state.session.userId = d.id || 'u_me';
    save(); Shell.demo();
    const next = d.next || '/home';
    go(next, true);
    toast('已登录 · ' + G.me.nickname);
  });
  action('logout', () => {
    S.state.session.loggedIn = false;
    S.state.session.userId = '';
    save(); Shell.demo(); go('/home', true); toast('已退出登录');
  });
  action('switchUser', d => {
    if (!d.id) { S.state.session.loggedIn = false; S.state.session.userId = ''; }
    else { S.state.session.loggedIn = true; S.state.session.userId = d.id; }
    save(); Shell.demo();
    toast(d.id ? '已切换为 ' + G.me.nickname : '已切换为游客');
    render();
  });
  action('clock', d => {
    if (d.mode === 'reset') { Clock.offset = 0; S.state.clock = null; }
    else if (d.mode === '+1d') { Clock.offset += 86400000; S.state.clock = Clock.label(); }
    else if (d.mode === '+8d') { Clock.offset += 86400000 * 8; S.state.clock = Clock.label(); }
    save(); Shell.demo(); render();
    toast('演示时间 ' + Clock.label());
  });
  action('resetDemo', () => S.reset(false));

  /* ------------------------------ 启动 ------------------------------ */
  function as(uid, hash) {
    S.state.session.loggedIn = !!uid;
    S.state.session.userId = uid || '';
    save();
    if (hash) location.hash = hash;
    render();
  }

  function boot() {
    S.load();
    Shell.status();
    setInterval(Shell.status, 20000);
    Shell.demo();
    addEventListener('hashchange', render);
    render();
    // 演示面板在移动宽度下隐藏，用 #demo 打开抽屉
    if (location.hash === '#demo') { }
  }

  window.App = {
    S, G, Router, Actions, action, render, go, back, save, toast, confirmSheet, openSheet, closeSheet,
    esc, money, fmtDate, fmtDateFull, fmtWeekday, fmtTime, relTime, ageOf, birthdayFromAge, uid, clone, version: SEED.v,
    nav, avatar, stars, statusTag, emptyState, errorState, onMount, Gate, Clock, I, boot, Shell, as
  };
})();
