/* T00 · 首页外壳（视觉基线对齐 v2）+ 宠物切换 + 约遛狗底部面板 */
(function () {
  const A = window.App;
  const { Router, G, I, esc, S, go, Gate, toast, openSheet, closeSheet } = A;

  const SLOTS = [
    { key: '0730', label: '明早 7:30', start: '07:30' },
    { key: '0800', label: '明早 8:00', start: '08:00' },
    { key: '1830', label: '傍晚 18:30', start: '18:30' }
  ];

  function heroHTML(pet) {
    return `<section class="hero rise" style="--i:1" aria-label="当前宠物">
      <div class="hero-txt">
        <span class="chip"><i></i>今天还没遛</span>
        <h1>${esc(pet.name)}</h1>
        <p class="meta">${esc(pet.breed)} · ${esc(A.ageOf(pet.birthday))} · ${esc(pet.weight)} kg</p>
      </div>
      <div class="hero-pic">${pet.avatar ? `<img src="${esc(pet.avatar)}" alt="${esc(pet.name)}，${esc(pet.breed)}">` : `<div class="av-fallback" style="width:100%;height:100%;border-radius:50%;font-size:26px">${esc(pet.name.slice(0, 1))}</div>`}</div>
    </section>`;
  }

  function wideSub(pets) {
    const q = S.state.lastQuick;
    if (q && q.petId === pets.id) return `<span class="s">已发布 · 等待邻居申请</span>`;
    return `<span class="s">青秀山 · 明早 8:00 已有人组队</span>`;
  }

  Router.add('/home', ctx => {
    const pets = S.state.pets.filter(p => p.ownerId === 'u_me' && !p.archived);
    let active = pets.find(p => p.id === S.state.activePet) || pets[0];
    if (!active) active = pets[0];

    const order = ['po_1', 'po_4', 'po_2', 'po_3', 'po_5'];
    const posts = order
      .map(id => S.state.posts.find(p => p.id === id))
      .filter(p => p && p.status === 'published' && !G.iBlocked(p.authorId))
      .slice(0, 4);

    return {
      title: '首页',
      html: `
      <div class="topbar rise" style="--i:0">
        <span class="loc">南宁 · 青秀区
          <svg width="9" height="6" viewBox="0 0 9 6" fill="none" aria-hidden="true"><path d="M1 1.5L4.5 4.6 8 1.5" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"/></svg>
        </span>
        <button class="iconbtn" data-act="go" data-to="/messages" aria-label="消息">
          ${I.bell}${G.loggedIn && (G.notifUnread() + G.msgUnread()) ? `<span class="nbadge">${G.notifUnread() + G.msgUnread()}</span>` : ''}
        </button>
      </div>

      ${heroHTML(active)}

      <div class="switch rise" style="--i:2" role="tablist" aria-label="切换宠物">
        ${pets.map(p => `<button class="pill ${p.id === active.id ? 'on' : ''}" role="tab" aria-selected="${p.id === active.id}"
          data-act="pickPet" data-id="${p.id}">
          ${p.avatar ? `<img src="${esc(p.avatar)}" alt="">` : `<span class="av s av-fallback" style="width:24px;height:24px;font-size:10px">${esc(p.name.slice(0, 1))}</span>`}${esc(p.name)}
        </button>`).join('')}
      </div>

      <div class="sec rise" style="--i:3"><b>附近</b></div>

      <button class="wide rise" style="--i:4" data-act="openWalk">
        <span>
          <span class="t">约遛狗</span>
          ${wideSub(active)}
        </span>
        <span class="badge" aria-hidden="true">
          <svg width="15" height="15" viewBox="0 0 16 16" fill="none"><path d="M3.4 8h9.2M9 4.4L12.6 8 9 11.6" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/></svg>
        </span>
      </button>

      <div class="halves rise" style="--i:5">
        <button class="half mint" data-act="go" data-to="/services?type=feed">
          <span class="ico">
            <svg width="18" height="18" viewBox="0 0 20 20" fill="none" aria-hidden="true">
              <path d="M3.4 9h13.2c-.4 3.7-2.9 6.2-6.6 6.2S3.8 12.7 3.4 9z" fill="#4F8A6E" opacity=".8"/>
              <path d="M3.4 9h13.2" stroke="#3F6B55" stroke-width="1.5" stroke-linecap="round"/>
              <circle cx="8.2" cy="6.4" r="1.15" fill="#3F6B55" opacity=".65"/>
              <circle cx="11.8" cy="6.4" r="1.15" fill="#3F6B55" opacity=".65"/>
            </svg>
          </span>
          <span><span class="t">上门喂食</span><span class="s">南宁上门 · 按次约</span></span>
        </button>
        <button class="half sky" data-act="go" data-to="/pets">
          <span class="ico">
            <svg width="18" height="18" viewBox="0 0 20 20" fill="none" aria-hidden="true">
              <rect x="4" y="3.2" width="12" height="13.6" rx="3" stroke="#41637F" stroke-width="1.5"/>
              <circle cx="10" cy="8" r="1.9" stroke="#41637F" stroke-width="1.4"/>
              <path d="M7 13.4c.6-1.4 1.7-2.1 3-2.1s2.4.7 3 2.1" stroke="#41637F" stroke-width="1.4" stroke-linecap="round"/>
            </svg>
          </span>
          <span><span class="t">宠物档案</span><span class="s">${pets.length} 只 · 疫苗已更新</span></span>
        </button>
      </div>

      <div class="sec rise" style="--i:6"><b>社区</b></div>

      <div class="rail rise" style="--i:7">
        ${posts.map(p => postCard(p)).join('')}
      </div>

      <div style="height:8px"></div>`,
      mount() {
        if (S.state.pendingReopen === 'walk') {
          S.state.pendingReopen = null; A.save();
          setTimeout(() => openWalkSheet(), 260);
        }
        if (ctx.query.reopen === 'walk') setTimeout(() => openWalkSheet(), 260);
      }
    };
  }, { tab: 'home' });

  function postCard(p) {
    const img = p.images && p.images[0];
    const isEvent = p.topic === 't_market';
    return `<button class="post" data-act="go" data-to="/post/${p.id}">
      ${img
        ? `<div class="ph"><img src="${esc(img)}" alt="" loading="lazy"></div>`
        : `<div class="ph ev">
             <svg class="ev-mark" width="128" height="128" viewBox="0 0 20 20" fill="none" aria-hidden="true">
               <ellipse cx="6.8" cy="6.6" rx="1.8" ry="2.2" fill="#3F6B55"/><ellipse cx="12.4" cy="5.9" rx="1.7" ry="2.1" fill="#3F6B55"/>
               <ellipse cx="15.6" cy="9.4" rx="1.55" ry="1.9" fill="#3F6B55"/><ellipse cx="3.9" cy="10.2" rx="1.55" ry="1.9" fill="#3F6B55"/>
               <path d="M9.7 10.6c2.5 0 4.6 1.6 4.6 3.8 0 1.5-1.1 2.4-2.6 2.4-.9 0-1.3-.4-1.9-.4s-1 .4-1.9.4c-1.5 0-2.6-.9-2.6-2.4 0-2.2 2.1-3.8 4.4-3.8z" fill="#3F6B55"/>
             </svg>
             <span class="ev-badge">
               <svg width="24" height="24" viewBox="0 0 20 20" fill="none" aria-hidden="true">
                 <ellipse cx="6.8" cy="6.6" rx="1.8" ry="2.2" fill="#4F8A6E"/><ellipse cx="12.4" cy="5.9" rx="1.7" ry="2.1" fill="#4F8A6E"/>
                 <ellipse cx="15.6" cy="9.4" rx="1.55" ry="1.9" fill="#4F8A6E"/><ellipse cx="3.9" cy="10.2" rx="1.55" ry="1.9" fill="#4F8A6E"/>
                 <path d="M9.7 10.6c2.5 0 4.6 1.6 4.6 3.8 0 1.5-1.1 2.4-2.6 2.4-.9 0-1.3-.4-1.9-.4s-1 .4-1.9.4c-1.5 0-2.6-.9-2.6-2.4 0-2.2 2.1-3.8 4.4-3.8z" fill="#4F8A6E"/>
               </svg>
             </span>
           </div>`}
      <div class="bd">
        <h3 class="truncate">${esc(p.topic === 't_market' ? '周末宠物市集' : (p.title || p.text.slice(0, 12)))}</h3>
        <p class="truncate">${isEvent ? '12 月 6 日 · 南湖公园' : esc(G.user(p.authorId).nickname) + ' · 南宁 ' + esc(G.user(p.authorId).district)}</p>
      </div>
    </button>`;
  }

  /* ---------- 约遛狗面板 ---------- */
  let slotKey = '0730';

  function openWalkSheet() {
    const pets = S.state.pets.filter(p => p.ownerId === 'u_me' && !p.archived);
    const pet = pets.find(p => p.id === S.state.activePet) || pets[0];
    openSheet(`
      <h2>约遛狗 · ${esc(pet.name)}</h2>
      <p class="sub">选个时间，发到青秀区邻居圈</p>
      <div class="slotrow" id="slots">
        ${SLOTS.map(s => `<button class="slot ${s.key === slotKey ? 'on' : ''}" data-slot="${s.key}">${s.label}</button>`).join('')}
      </div>
      <div class="rowline"><span>集合地点</span><b>青秀山北门</b></div>
      <button class="cta" data-act="quickPublish">发布需求</button>
      <button class="cta" data-act="toFullForm" style="margin-top:10px;height:44px;background:none;color:var(--ink-2);box-shadow:inset 0 0 0 1px rgba(122,88,58,.14);font-size:13px">填写时间、区域与价格</button>
      <p class="legal">平台仅提供信息展示，不参与线下交接与费用结算</p>
    `, {
      mount(sheet) {
        sheet.querySelectorAll('[data-slot]').forEach(b => b.addEventListener('click', () => {
          slotKey = b.dataset.slot;
          sheet.querySelectorAll('[data-slot]').forEach(x => x.classList.toggle('on', x === b));
        }));
      }
    });
  }

  A.action('openWalk', () => openWalkSheet());

  A.action('toFullForm', () => {
    const pets = S.state.pets.filter(p => p.ownerId === 'u_me' && !p.archived);
    const pet = pets.find(p => p.id === S.state.activePet) || pets[0];
    const slot = SLOTS.find(s => s.key === slotKey) || SLOTS[0];
    closeSheet();
    go('/request/new?from=sheet&pet=' + pet.id + '&type=' + encodeURIComponent('遛狗') + '&start=' + slot.start);
  });

  A.action('pickPet', d => {
    S.state.activePet = d.id;
    A.save();
    A.render();
  });

  A.action('quickPublish', () => {
    if (!S.state.session.loggedIn) {
      S.state.pendingReopen = 'walk';
      A.save();
      Gate.require('发布需求');
      return;
    }
    const pets = S.state.pets.filter(p => p.ownerId === 'u_me' && !p.archived);
    const pet = pets.find(p => p.id === S.state.activePet) || pets[0];
    const slot = SLOTS.find(s => s.key === slotKey) || SLOTS[0];
    const d = A.Clock.now();
    const tomorrow = new Date(d.getTime() + 86400000);
    const iso = `${tomorrow.getFullYear()}-${String(tomorrow.getMonth() + 1).padStart(2, '0')}-${String(tomorrow.getDate()).padStart(2, '0')}`;
    const end = slot.start === '18:30' ? '19:00' : (parseInt(slot.start) + 100).toString().padStart(4, '0').replace(/(\d\d)(\d\d)/, '$1:$2');
    const req = {
      id: A.uid('r'), publisherId: 'u_me', petId: pet.id, type: '遛狗', date: iso, start: slot.start, end: end,
      district: '青秀区', areaText: '青秀区 · 青秀山北门', address: '青秀区凤岭南路 12 号 3 栋 1802',
      price: 45, notes: '', state: '待接单', selectedProviderId: null, addressSharedAt: null,
      createdAt: A.Clock.label(), expiresAt: iso + ' ' + slot.start,
      form: { dogSize: '大型犬（25kg 以上）', leash: '', feedTimes: '', portion: '', entryNote: '' },
      cancelRequest: null, completionRequest: null
    };
    S.state.requests.unshift(req);
    S.state.lastQuick = { id: req.id, petId: pet.id, at: A.Clock.label() };
    A.save();
    closeSheet();
    A.render();
    toast('已发布 · 等待邻居申请');
  });
})();
