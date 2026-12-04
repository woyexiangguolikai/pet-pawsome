/* T14 · 独立运营工作台：登录、举报/评价申诉/争议队列、工单详情、处置与回执
 * 与小程序共用同一份 localStorage 数据（cz.proto.v1），处置结果在移动端立刻可见。
 */
(function () {
  const A = window.App;
  const { S, G, esc, fmtDateFull, relTime, Clock, save } = A;

  const OPS_KEY = 'cz.ops.v1';
  const OPERATORS = {
    ops: { id: 'u_ops', name: '林可', role: '内容与申诉运营', pwd: 'ops2026' }
  };

  S.load();

  let session = (() => {
    try { return JSON.parse(localStorage.getItem(OPS_KEY) || 'null') || { loggedIn: false, key: '' }; }
    catch (e) { return { loggedIn: false, key: '' }; }
  })();

  const operator = () => (OPERATORS[session.key] || { id: 'u_ops', name: '运营', role: '运营' });

  /* ---------------- 数据视图 ---------------- */
  const TYPE = {
    report: { label: '举报', tag: 'brand' },
    appeal: { label: '评价申诉', tag: 'sky' },
    dispute: { label: '争议', tag: 'amber' }
  };

  function postOf(id) { return S.state.posts.find(p => p.id === id) || null; }
  function commentOf(id) { return S.state.comments.find(c => c.id === id) || null; }

  // 统一工单结构：把三类记录映射成同一套字段，便于列表与详情复用
  function cases(type) {
    const out = [];
    if (type === 'report' || type === 'all') {
      S.state.reports.forEach(rp => {
        if (rp.targetType === 'review') return; // 评价相关走申诉队列，避免同一问题两条工单
        out.push({
          kind: 'report', id: rp.id, code: rp.id.toUpperCase().replace('_', '-'),
          title: rp.targetLabel, sub: '理由：' + rp.reason,
          status: rp.status, done: rp.status === 'resolved',
          createdAt: rp.createdAt, actorId: rp.reporterId, raw: rp
        });
      });
    }
    if (type === 'appeal' || type === 'all') {
      S.state.appeals.forEach(ap => {
        const rv = S.state.reviews.find(v => v.id === ap.reviewId);
        const req = rv ? G.req(rv.requestId) : null;
        out.push({
          kind: 'appeal', id: ap.id, code: ap.id.toUpperCase().replace('_', '-'),
          title: req ? `评价：${req.type} · ${A.fmtDate(req.date)}` : '评价申诉',
          sub: '申诉人：' + G.user(ap.appellantId).nickname,
          status: ap.status, done: ap.status === 'resolved',
          createdAt: ap.createdAt, actorId: ap.appellantId, raw: ap
        });
      });
    }
    if (type === 'dispute' || type === 'all') {
      (S.state.disputes || []).forEach(ds => {
        const req = G.req(ds.requestId);
        out.push({
          kind: 'dispute', id: ds.id, code: ds.id.toUpperCase().replace('_', '-'),
          title: req ? `${req.type} · ${A.fmtDate(req.date)}` : '订单争议',
          sub: ds.reason,
          status: ds.status === 'open' ? 'submitted' : 'resolved', done: ds.status === 'resolved',
          createdAt: ds.createdAt, actorId: ds.openedBy, raw: ds
        });
      });
    }
    return out.sort((a, b) => (a.done === b.done ? (a.createdAt < b.createdAt ? 1 : -1) : (a.done ? 1 : -1)));
  }

  const STATUS = {
    submitted: { label: '待处理', cls: 'amber' },
    processing: { label: '处理中', cls: 'sky' },
    resolved: { label: '已处理', cls: 'mint' }
  };

  /* ---------------- 处置方案 ---------------- */
  const ACTIONS = {
    report: [
      { key: 'block', label: '屏蔽内容', hint: '内容仅作者与运营可见，社区列表不再展示' },
      { key: 'block_warn', label: '屏蔽内容并提醒作者', hint: '屏蔽同时向作者发送站内提醒，不扣信用' },
      { key: 'keep', label: '维持内容（举报不成立）', hint: '内容保持展示，向举报人说明理由' }
    ],
    appeal: [
      { key: 'keep_review', label: '维持原评价', hint: '评价保持展示，申诉不成立' },
      { key: 'hide', label: '隐藏评价内容', hint: '星级保留、文字隐藏，不计入好评率统计' },
      { key: 'remove', label: '删除评价', hint: '仅限辱骂、泄露隐私等明确违规，删除后不可恢复' }
    ],
    dispute: [
      { key: 'mediate', label: '记录并建议线下协商', hint: '平台只记录双方陈述，费用与赔偿由双方自行商定' },
      { key: 'remind', label: '提醒双方按约定履约', hint: '向双方发送提醒，不判定责任' },
      { key: 'close', label: '结束工单（不作判责）', hint: '工单归档，不产生处罚与赔付结论' }
    ]
  };
  const actionOf = (kind, key) => (ACTIONS[kind] || []).find(a => a.key === key);

  /* ---------------- 写回与通知 ---------------- */
  function notify(to, title, body, target) {
    if (!to) return;
    S.state.notifications.unshift({
      id: 'n_' + Date.now().toString(36) + Math.floor(Math.random() * 90),
      to, type: 'system', kind: 'moderation', title, body, target: target || '/messages',
      createdAt: Clock.label(), read: false, snapshot: null
    });
  }
  function audit(kind, caseId, action, reason) {
    if (!S.state.audit) S.state.audit = [];
    S.state.audit.unshift({
      id: 'ad_' + Date.now().toString(36), actor: operator().id, actorName: operator().name,
      kind, caseId, action, reason, at: Clock.label()
    });
  }

  function resolveReport(rp, act, note) {
    const now = Clock.label();
    rp.status = 'resolved'; rp.action = act.label; rp.note = note;
    rp.handler = operator().id; rp.resolvedAt = now;

    const post = rp.targetType === 'post' ? postOf(rp.targetId) : null;
    const authorId = post ? post.authorId : (rp.targetType === 'user' ? rp.targetId : null);

    if (act.key !== 'keep' && post) {
      post.status = 'blocked';
      post.moderation = { reason: note, at: now, by: operator().id, caseId: rp.id, action: act.label };
    }
    notify(rp.reporterId, '举报已处理', `${rp.targetLabel} · ${act.label}`, '/report/' + rp.id);
    if (act.key !== 'keep' && authorId && authorId !== rp.reporterId) {
      notify(authorId, '你的内容已被处理', `处理结果：${act.label}。理由：${note}`, post ? '/post/' + post.id : '/me');
    }
    audit('report', rp.id, act.label, note);
    return [rp.reporterId, act.key !== 'keep' ? authorId : null].filter(Boolean);
  }

  function resolveAppeal(ap, act, note) {
    const now = Clock.label();
    ap.status = 'resolved'; ap.decision = act.label; ap.note = note;
    ap.handler = operator().id; ap.resolvedAt = now;
    const rv = S.state.reviews.find(v => v.id === ap.reviewId);
    let reqId = null;
    if (rv) {
      reqId = rv.requestId;
      if (act.key === 'hide') { rv.status = 'hidden'; rv.hiddenAt = now; }
      else if (act.key === 'remove') { rv.status = 'removed'; rv.removedAt = now; }
      else { rv.status = 'active'; }
    }
    const authorId = rv ? rv.reviewerId : null;
    notify(ap.appellantId, '评价申诉已处理', `处理结果：${act.label}`, reqId ? '/review/' + reqId + '/appeal' : '/messages');
    if (authorId && act.key !== 'keep_review') {
      notify(authorId, '你收到的一条评价被处理', `处理结果：${act.label}`, reqId ? '/review/' + reqId : '/messages');
    }
    audit('appeal', ap.id, act.label, note);
    return [ap.appellantId, act.key !== 'keep_review' ? authorId : null].filter(Boolean);
  }

  function resolveDispute(ds, act, note) {
    const now = Clock.label();
    ds.status = 'resolved'; ds.action = act.label; ds.note = note;
    ds.handler = operator().id; ds.resolvedAt = now;
    const req = G.req(ds.requestId);
    const t = req ? '/order/' + req.id : '/messages';
    notify(ds.openedBy, '争议工单已处理', `${act.label}。平台不裁决费用与赔偿。`, t);
    notify(ds.againstId, '争议工单已处理', `${act.label}。平台不裁决费用与赔偿。`, t);
    audit('dispute', ds.id, act.label, note);
    return [ds.openedBy, ds.againstId];
  }

  /* ---------------- 小型工具 ---------------- */
  const pane = () => document.getElementById('pane');
  function toast(msg) {
    const el = document.getElementById('toast');
    el.textContent = msg; el.classList.add('on');
    clearTimeout(el._t); el._t = setTimeout(() => el.classList.remove('on'), 2200);
  }
  function go(hash) { location.hash = hash; }
  function parseHash() {
    const raw = location.hash.replace(/^#/, '') || '/queue';
    const [path, qs] = raw.split('?');
    const query = {};
    (qs || '').split('&').filter(Boolean).forEach(kv => {
      const [k, v] = kv.split('=');
      query[decodeURIComponent(k)] = decodeURIComponent(v || '');
    });
    return { path, query, parts: path.split('/').filter(Boolean) };
  }

  /* ---------------- 登录 ---------------- */
  function viewLogin(err) {
    pane().innerHTML = `
    <div class="login">
      <div class="box">
        <span class="mark">
          <svg width="22" height="22" viewBox="0 0 24 24" fill="none"><path d="M12 3.2l7 2.6v5.4c0 4.2-2.9 7.3-7 8.6-4.1-1.3-7-4.4-7-8.6V5.8l7-2.6z" stroke="currentColor" stroke-width="1.7" stroke-linejoin="round"/><path d="M9.2 12l2 2 3.6-3.8" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"/></svg>
        </span>
        <h1>运营工作台登录</h1>
        <p>仅处理举报、评价申诉与争议工单。平台不做发布前人工预审，私密字段默认不可调阅。</p>
        <div class="field ${err ? 'bad' : ''}">
          <label for="opsUser">运营工号</label>
          <input id="opsUser" name="opsUser" placeholder="ops" autocomplete="off" value="${esc(err ? (err.user || '') : '')}">
        </div>
        <div class="field ${err ? 'bad' : ''}">
          <label for="opsPwd">密码</label>
          <input id="opsPwd" name="opsPwd" type="password" placeholder="演示密码 ops2026">
          <div class="err">${esc(err ? err.msg : '')}</div>
        </div>
        <button class="btn btn-primary" data-ops="login">登录</button>
        <div class="hint">演示账号：ops / ops2026。运营身份与小程序账号体系相互独立，不共享登录态。</div>
      </div>
    </div>`;
  }

  function doLogin() {
    const u = (document.getElementById('opsUser').value || '').trim();
    const p = document.getElementById('opsPwd').value || '';
    if (!OPERATORS[u] || OPERATORS[u].pwd !== p) {
      viewLogin({ msg: '工号或密码不正确', user: u });
      return;
    }
    session = { loggedIn: true, key: u };
    localStorage.setItem(OPS_KEY, JSON.stringify(session));
    go('/queue');
    toast('已登录 · ' + OPERATORS[u].name);
  }

  /* ---------------- 侧栏 ---------------- */
  function renderSidebar(active) {
    const all = cases('all');
    const openN = all.filter(c => !c.done).length;
    const byKind = k => cases(k).filter(c => !c.done).length;
    const items = [
      { k: 'all', label: '待处理工单', n: openN, to: '/queue?type=all' },
      { k: 'report', label: '举报', n: byKind('report'), to: '/queue?type=report' },
      { k: 'appeal', label: '评价申诉', n: byKind('appeal'), to: '/queue?type=appeal' },
      { k: 'dispute', label: '争议', n: byKind('dispute'), to: '/queue?type=dispute' },
      { k: 'done', label: '已处理', n: all.filter(c => c.done).length, to: '/queue?status=done' }
    ];
    const gov = [
      { k: 'accounts', label: '账号治理', to: '/accounts' },
      { k: 'rules', label: '屏蔽规则与版本', to: '/rules-mgmt' },
      { k: 'anomalies', label: '异常需求', n: (S.state.anomalies || []).filter(a => a.status === 'open').length, to: '/anomalies' },
      { k: 'audit', label: '访问与操作审计', to: '/audit' },
      { k: 'policy', label: '处理规则与边界', to: '/rules' }
    ];
    const side = document.getElementById('side');
    side.innerHTML = `<h4>工单</h4>` + items.map(it => `
      <button class="item ${active === it.k ? 'on' : ''}" data-ops="nav" data-to="${it.to}">
        ${esc(it.label)}${it.n ? `<span class="n">${it.n}</span>` : ''}
      </button>`).join('')
      + `<h4 style="margin-top:16px">治理</h4>` + gov.map(it => `
      <button class="item ${active === it.k ? 'on' : ''}" data-ops="nav" data-to="${it.to}">
        ${esc(it.label)}${it.n ? `<span class="n">${it.n}</span>` : ''}
      </button>`).join('');
  }

  /* ---------------- 队列 ---------------- */
  function viewQueue(q) {
    const type = q.type || 'all';
    const done = q.status === 'done';
    let list = type === 'all' ? cases('all') : cases(type);
    list = list.filter(c => (done ? c.done : !c.done));

    const head = {
      all: ['待处理工单', '举报、评价申诉与争议按提交时间排队，先到先处理。平台不做发布前人工预审。'],
      report: ['举报队列', '违规内容可屏蔽；举报不成立时保留内容并向举报人说明。'],
      appeal: ['评价申诉队列', '运营只判断评价内容是否违规，不改写星级、不裁决费用。'],
      dispute: ['争议队列', '订单纠纷只记录双方陈述并给建议，费用与赔偿由双方自行协商。']
    }[type] || ['', ''];

    pane().innerHTML = `
      <div class="page-head">
        <div>
          <h1>${esc(head[0])}</h1>
          <p>${esc(head[1])}</p>
        </div>
      </div>

      <div class="chips" style="margin-bottom:14px">
        ${[['all', '全部'], ['report', '举报'], ['appeal', '评价申诉'], ['dispute', '争议']].map(([k, l]) =>
          `<button class="chip ${type === k ? 'on' : ''}" data-ops="nav" data-to="/queue?type=${k}${done ? '&status=done' : ''}">${l}</button>`).join('')}
        <span style="width:1px;align-self:stretch;background:var(--line);margin:1px 5px"></span>
        <button class="chip ${!done ? 'on' : ''}" data-ops="nav" data-to="/queue?type=${type}">待处理</button>
        <button class="chip ${done ? 'on' : ''}" data-ops="nav" data-to="/queue?type=${type}&status=done">已处理</button>
      </div>

      <div class="card">
        ${list.length ? `
        <div class="qhead"><span>工单号</span><span>对象</span><span>当事人</span><span>提交时间</span><span>状态</span><span></span></div>
        ${list.map(c => {
          const st = STATUS[c.status] || STATUS.submitted;
          return `<button class="qrow" data-ops="nav" data-to="/case/${c.kind}/${c.id}">
            <span class="id">${esc(c.code)}</span>
            <span class="obj"><b>${esc(c.title)}</b><small>${esc(TYPE[c.kind].label)} · ${esc(c.sub)}</small></span>
            <span class="who-col tiny">${esc(G.user(c.actorId).nickname)}</span>
            <span class="time">${esc(relTime(c.createdAt))}</span>
            <span><span class="tag ${st.cls}">${esc(st.label)}</span></span>
            <span class="chev">›</span>
          </button>`;
        }).join('')}` : `<div class="empty"><b>${done ? '还没有处理完成的工单' : '队列已清空'}</b>
          <p>${done ? '处置完成后工单会归档到这里，并保留操作者、理由与时间。' : '新举报与申诉会在这里排队，页面刷新即可看到。'}</p></div>`}
      </div>

      <div class="note" style="margin-top:14px">
        <span><b>边界：</b>不做全量人工预审、不裁决费用与赔偿、不调阅无工单的私密字段。所有处置都会写入操作记录并通知当事人。</span>
      </div>`;
  }

  /* ---------------- 工单详情 ---------------- */
  function caseHead(c) {
    const st = STATUS[c.status] || STATUS.submitted;
    return `<div class="page-head">
      <div style="flex:1">
        <div style="display:flex;align-items:center;gap:10px">
          <button class="btn btn-ghost btn-sm" data-ops="nav" data-to="/queue">← 队列</button>
          <h1 style="font-size:18px">${esc(c.code)} · ${esc(TYPE[c.kind].label)}</h1>
          <span class="tag ${st.cls}">${esc(st.label)}</span>
        </div>
        <p style="margin-top:6px">${esc(c.title)}</p>
      </div>
    </div>`;
  }

  function targetBlock(c) {
    if (c.kind === 'report') {
      const rp = c.raw;
      const post = rp.targetType === 'post' ? postOf(rp.targetId) : null;
      const cmt = rp.targetType === 'comment' ? commentOf(rp.targetId) : null;
      const req = rp.targetType === 'request' ? G.req(rp.targetId) : null;
      let body = '';
      if (post) {
        body = `<div class="quote"><span class="by">${esc(G.user(post.authorId).nickname)} · ${esc(post.createdAt)}</span>${esc(post.body || post.text)}</div>
          ${post.images && post.images.length ? `<div class="evidence">${post.images.map(s => `<img src="${esc(s)}" alt="帖子图片" data-ops="viewImg" data-src="${esc(s)}">`).join('')}</div>` : ''}`;
      } else if (cmt) {
        const p = postOf(cmt.postId);
        body = `<div class="quote"><span class="by">${esc(G.user(cmt.authorId).nickname)} · ${esc(cmt.createdAt)}</span>${esc(cmt.text)}</div>
          <p class="tiny" style="margin-top:8px">所属帖子：${esc(p ? (p.title || p.body.slice(0, 20)) : '—')}</p>`;
      } else if (req) {
        body = `<div class="quote"><span class="by">${esc(G.user(req.publisherId).nickname)} · ${esc(req.createdAt)}</span>
          需求「${esc(req.type)}」 ${esc(A.fmtDate(req.date))} ${esc(req.start)}–${esc(req.end)} · ${esc(req.areaText)}</div>
          <p class="tiny" style="margin-top:8px">地址仅显示模糊区域；详细门牌需绑定工单并留痕后才可调阅。</p>`;
      } else if (rp.targetType === 'user') {
        const u = G.user(rp.targetId);
        body = `<div class="quote"><span class="by">账号</span>${esc(u.nickname)} · ${esc(u.bio || '无简介')}</div>`;
      }
      return `<div class="card"><div class="card-h"><b>被举报内容</b><span class="spacer"></span>
          <span class="tag">${esc({ post: '帖子', comment: '评论', user: '用户', request: '需求', message: '会话消息' }[rp.targetType] || '内容')}</span></div>
        <div class="card-b">${body || '<p class="muted">内容已不可读取</p>'}
          <div class="kv" style="margin-top:6px"><dt>举报人</dt><dd>${esc(G.user(rp.reporterId).nickname)}</dd></div>
          <div class="kv"><dt>举报理由</dt><dd>${esc(rp.reason)}</dd></div>
          <div class="kv"><dt>补充说明</dt><dd>${esc(rp.detail || '无')}</dd></div>
        </div>
        ${rp.evidence && rp.evidence.length ? `<div class="card-b" style="padding-top:0">
          <div class="tiny">举报人提交的证据（${rp.evidence.length}）</div>
          <div class="evidence">${rp.evidence.map(s => `<img src="${esc(s)}" alt="证据" data-ops="viewImg" data-src="${esc(s)}">`).join('')}</div>
        </div>` : ''}
      </div>`;
    }

    if (c.kind === 'appeal') {
      const ap = c.raw;
      const rv = S.state.reviews.find(v => v.id === ap.reviewId) || {};
      const req = G.req(rv.requestId);
      return `<div class="card"><div class="card-h"><b>被申诉评价</b><span class="spacer"></span>
          <span class="tag ${rv.status === 'hidden' ? 'red' : ''}">${esc({ active: '展示中', appealed: '申诉中', hidden: '已隐藏', removed: '已删除' }[rv.status] || '—')}</span></div>
        <div class="card-b">
          <div class="quote">
            <span class="by">${esc(G.user(rv.reviewerId || 'u_me').nickname)} → ${esc(G.user(rv.revieweeId || 'u_me').nickname)} · ${esc(rv.createdAt || '')}</span>
            ${esc(rv.text || '（无文字）')}
          </div>
          <div class="kv" style="margin-top:10px"><dt>评分</dt><dd>${rv.rating ? rv.rating.toFixed(1) : '—'}</dd></div>
          <div class="kv"><dt>维度</dt><dd>${rv.dims ? esc(Object.entries(rv.dims).map(([k, v]) => k + ' ' + v).join(' · ')) : '—'}</dd></div>
          <div class="kv"><dt>关联订单</dt><dd>${req ? esc(req.type + ' · ' + A.fmtDate(req.date)) : '—'}</dd></div>
          <div class="kv"><dt>申诉人</dt><dd>${esc(G.user(ap.appellantId).nickname)}</dd></div>
          <div class="kv"><dt>申诉理由</dt><dd style="text-align:left;max-width:62%">${esc(ap.reason)}</dd></div>
        </div>
      </div>`;
    }

    const ds = c.raw;
    const req = G.req(ds.requestId);
    return `<div class="card"><div class="card-h"><b>争议经过</b><span class="spacer"></span>
        <span class="tag amber">双方陈述</span></div>
      <div class="card-b">
        <div class="kv"><dt>关联订单</dt><dd>${req ? esc(req.type + ' · ' + A.fmtDate(req.date) + ' · ' + req.areaText) : '—'}</dd></div>
        <div class="kv"><dt>约定价格</dt><dd>¥${req ? req.price : '—'}</dd></div>
        <div class="kv"><dt>取消发起</dt><dd>${req && req.cancelRequest ? esc(G.user(req.cancelRequest.by).nickname + ' · ' + req.cancelRequest.at) : '—'}</dd></div>
        <div class="hr"></div>
        ${(ds.statements || []).map(s => `<div class="quote"><span class="by">${esc(G.user(s.by).nickname)} · ${esc(s.at)}</span>${esc(s.text)}</div>`).join('')}
        ${revealed.has(ds.id) && req
          ? `<div class="note" style="margin-top:12px"><span><b>详细地址：</b>${esc(req.address)}（本次调阅已记入审计，含操作者与时间）</span></div>`
          : `<div class="note grey" style="margin-top:12px"><span>订单详细地址默认隐藏。运营不参与费用结算，也不判定谁应赔付。</span>
             <button class="btn btn-ghost btn-sm" style="margin-left:auto;flex:none" data-ops="accessField" data-case="${esc(ds.id)}" data-req="${esc(ds.requestId)}">调阅详细地址</button></div>`}
      </div>
    </div>`;
  }

  function panel(c) {
    const opts = ACTIONS[c.kind];
    const st = STATUS[c.status] || STATUS.submitted;

    if (c.done) {
      const raw = c.raw;
      const action = raw.action || raw.decision || '—';
      const receipt = [];
      if (c.kind === 'report') {
        receipt.push(['已通知举报人', G.user(raw.reporterId).nickname + ' · 站内消息，含处置与理由']);
        if (raw.action && raw.action.indexOf('维持') === -1) {
          const post = raw.targetType === 'post' ? postOf(raw.targetId) : null;
          const authorId = post ? post.authorId : (raw.targetType === 'user' ? raw.targetId : null);
          if (authorId) receipt.push(['已通知内容作者', G.user(authorId).nickname + ' · 站内消息']);
        }
      } else if (c.kind === 'appeal') {
        const rv = S.state.reviews.find(v => v.id === raw.reviewId) || {};
        receipt.push(['已通知申诉人', G.user(raw.appellantId).nickname + ' · 站内消息']);
        if (raw.decision && raw.decision.indexOf('维持') === -1 && rv.reviewerId) {
          receipt.push(['已通知评价作者', G.user(rv.reviewerId).nickname + ' · 站内消息']);
        }
      } else {
        receipt.push(['已通知双方', G.user(raw.openedBy).nickname + ' / ' + G.user(raw.againstId).nickname]);
      }
      receipt.push(['操作已留痕', '操作者、理由与时间写入处理记录，可在审计中回查']);

      return `<div class="card">
        <div class="card-h"><b>处置结果</b><span class="spacer"></span><span class="tag mint">已处理</span></div>
        <div class="card-b">
          <div class="kv"><dt>处置</dt><dd>${esc(action)}</dd></div>
          <div class="kv"><dt>处理人</dt><dd>${esc((OPERATORS[Object.keys(OPERATORS).find(k => OPERATORS[k].id === raw.handler)] || { name: '运营' }).name)}</dd></div>
          <div class="kv"><dt>处理时间</dt><dd>${esc(raw.resolvedAt || '—')}</dd></div>
          <div class="kv"><dt>理由</dt><dd style="text-align:left;max-width:58%">${esc(raw.note || '—')}</dd></div>
          <div class="hr"></div>
          <div class="tl">
            ${receipt.map((r, i) => `<div class="it ${i === 0 ? 'on' : ''}"><b>${esc(r[0])}</b><small>${esc(r[1])}</small></div>`).join('')}
          </div>
        </div>
      </div>`;
    }

    return `<div class="card">
      <div class="card-h"><b>处置</b><span class="spacer"></span><span class="tag ${st.cls}">${esc(st.label)}</span></div>
      <div class="card-b">
        <div id="opts">
          ${opts.map(o => `<button class="opt" data-ops="pickOpt" data-k="${o.key}">
            <span class="mk"></span>
            <span><b>${esc(o.label)}</b><small>${esc(o.hint)}</small></span>
          </button>`).join('')}
        </div>
        <div class="field" id="noteField">
          <label for="note">处理理由（必填，4–200 字）</label>
          <textarea id="note" maxlength="200" placeholder="写下判断依据，当事人会看到这段说明。"></textarea>
          <div class="err">请填写至少 4 个字的处理理由</div>
        </div>
        <button class="btn btn-primary" style="width:100%;margin-top:14px" id="submitBtn" data-ops="submit">提交处置</button>
        <div class="note" style="margin-top:12px"><span>${c.kind === 'dispute'
          ? '平台不裁决费用与赔偿，只记录陈述与建议。'
          : '提交后会立即写入工单并通知当事人，不可撤回。'}</span></div>
      </div>
    </div>
    <div class="card">
      <div class="card-h"><b>处理记录</b></div>
      <div class="card-b">
        <div class="tl">
          <div class="it on"><b>工单提交</b><small>${esc(c.createdAt)} · ${esc(G.user(c.actorId).nickname)}</small></div>
          <div class="it"><b>进入队列</b><small>按提交时间排序，尚未指派</small></div>
          <div class="it"><b>待处置</b><small>当前处理人：${esc(operator().name)}</small></div>
        </div>
      </div>
    </div>`;
  }

  function viewCase(kind, id) {
    const all = cases(kind);
    const c = all.find(x => x.id === id);
    if (!c) {
      pane().innerHTML = `<div class="empty"><b>工单不存在</b><p>可能已被归档或数据已重置</p>
        <button class="btn btn-ghost btn-sm" data-ops="nav" data-to="/queue">返回队列</button></div>`;
      return;
    }
    formKey = kind + ':' + id; formOpt = null;
    pane().innerHTML = caseHead(c) + `<div class="detail-grid"><div>${targetBlock(c)}</div><div>${panel(c)}</div></div>`;
  }

  /* ---------------- 处置交互 ---------------- */
  let formOpt = null;
  let formKey = '';
  let busy = false;
  const revealed = new Set();

  function submitCase() {
    const hash = parseHash();
    const [, kind, id] = hash.parts;
    const c = cases(kind).find(x => x.id === id);
    if (!c || c.done || busy) return;

    const noteEl = document.getElementById('note');
    const note = (noteEl.value || '').trim();
    const field = document.getElementById('noteField');
    if (!formOpt) { toast('请选择一种处置方式'); document.getElementById('opts').scrollIntoView({ block: 'center' }); return; }
    if (note.length < 4) {
      field.classList.add('bad');
      noteEl.focus();
      return;
    }
    field.classList.remove('bad');

    const btn = document.getElementById('submitBtn');
    busy = true;
    btn.disabled = true; btn.textContent = '提交中…';

    setTimeout(() => {
      const act = actionOf(kind, formOpt);
      let targets = [];
      if (kind === 'report') targets = resolveReport(c.raw, act, note);
      else if (kind === 'appeal') targets = resolveAppeal(c.raw, act, note);
      else targets = resolveDispute(c.raw, act, note);
      save();
      busy = false;
      render();
      toast('已处置并通知 ' + targets.map(t => G.user(t).nickname).join('、'));
    }, 480);
  }

  /* ---------------- 路由 ---------------- */
  function render() {
    const has = session.loggedIn && OPERATORS[session.key];
    const who = document.getElementById('who');
    const whoName = document.getElementById('whoName');
    const logout = document.getElementById('logout');
    if (has) {
      who.style.display = 'flex'; logout.style.display = '';
      whoName.textContent = operator().name + ' · ' + operator().role;
    } else {
      who.style.display = 'none'; logout.style.display = 'none';
    }

    const { parts, query, path } = parseHash();
    if (!has) {
      document.getElementById('side').innerHTML = '';
      viewLogin(null);
      if (path !== '/login') location.replace('#/login');
      return;
    }

    if (parts[0] === 'case' && parts.length === 3) {
      renderSidebar('');
      viewCase(parts[1], parts[2]);
      return;
    }
    if (parts[0] === 'accounts') {
      renderSidebar('accounts');
      if (parts.length === 2) viewAccount(parts[1]); else viewAccounts();
      return;
    }
    if (parts[0] === 'anomaly') {
      renderSidebar('anomalies');
      viewAnomaly(parts[1]);
      return;
    }
    if (path === '/anomalies') { renderSidebar('anomalies'); viewAnomalies(); return; }
    if (path === '/rules-mgmt') { renderSidebar('rules'); viewRulesMgmt(); return; }
    if (path === '/audit') { renderSidebar('audit'); viewAudit(query); return; }
    if (path === '/rules') {
      renderSidebar('policy');
      viewRules();
      return;
    }
    if (path === '/login') { go('/queue'); return; }
    renderSidebar(query.status === 'done' ? 'done' : (query.type || 'all'));
    viewQueue(query);
  }

  function viewRules() {
    pane().innerHTML = `
      <div class="page-head"><div>
        <h1>处理规则与边界</h1>
        <p>运营只处理已发生的争议与举报，不干预撮合过程，也不代双方结算。</p>
      </div></div>
      <div class="card"><div class="card-b">
        <div class="tl">
          <div class="it on"><b>不做发布前人工预审</b><small>帖子与需求先发布后巡检；命中机器规则的进入队列，未命中不等于合规。</small></div>
          <div class="it on"><b>违规内容可屏蔽</b><small>屏蔽后仅作者与运营可见，社区列表不再展示；作者会收到处理理由。</small></div>
          <div class="it on"><b>不裁决费用</b><small>订单纠纷只记录双方陈述、给出履约建议，不判定赔付金额。</small></div>
          <div class="it on"><b>评价只判内容是否违规</b><small>不因服务争议改写星级；隐藏或删除须写明依据。</small></div>
          <div class="it"><b>最小必要原则</b><small>工作台默认只显示模糊区域；详细地址与健康摘要需绑定具体工单并留痕。</small></div>
        </div>
      </div></div>`;
  }

  /* ================= T15 · 账号治理 / 规则 / 异常 / 审计 ================= */
  const nowDate = () => Clock.now();

  function sanctionOf(uid) {
    const list = (S.state.sanctions || []).filter(s => s.userId === uid && !s.liftedAt);
    const ban = list.find(s => s.type === 'ban');
    if (ban) return { key: 'ban', label: '已封禁', cls: 'red', at: ban.at, item: ban };
    const r = list.find(s => s.type === 'restrict' && s.until && new Date(s.until.replace(' ', 'T')) > nowDate());
    if (r) return { key: 'restrict', label: '受限至 ' + r.until.slice(0, 10), cls: 'amber', at: r.at, item: r };
    const warn = list.find(s => s.type === 'warn');
    if (warn) return { key: 'warn', label: '已提醒', cls: 'sky', at: warn.at, item: warn };
    return { key: 'none', label: '正常', cls: 'mint', item: null };
  }

  function viewAccounts() {
    const ids = Object.keys(S.state.users).filter(id => id !== 'u_ops');
    pane().innerHTML = `
      <div class="page-head"><div>
        <h1>账号治理</h1>
        <p>处置来自已成立的举报或争议工单。工作台不提供无工单的私密字段调阅，任何调阅都会留痕。</p>
      </div></div>
      <div class="card">
        <div class="qhead" style="grid-template-columns:1fr 110px 96px 120px 88px 22px">
          <span>账号</span><span>加入时间</span><span>发布 / 申请</span><span>状态</span><span>最后一次处置</span><span></span>
        </div>
        ${ids.map(uid => {
          const u = S.state.users[uid];
          const st = sanctionOf(uid);
          const posts = S.state.requests.filter(r => r.publisherId === uid).length;
          const apps = S.state.applications.filter(a => a.applicantId === uid).length;
          return `<button class="qrow" style="grid-template-columns:1fr 110px 96px 120px 88px 22px" data-ops="nav" data-to="/accounts/${uid}">
            <span class="obj"><b>${esc(u.nickname)}</b><small>${esc(u.bio || '无简介')}</small></span>
            <span class="time">${esc(String(u.joined || '').slice(0, 10))}</span>
            <span class="time">${posts} / ${apps}</span>
            <span><span class="tag ${st.cls}">${esc(st.label)}</span></span>
            <span class="time">${esc(st.at ? st.at.slice(0, 10) : '—')}</span>
            <span class="chev">›</span>
          </button>`;
        }).join('')}
      </div>
      <div class="note" style="margin-top:14px"><span><b>边界：</b>限制与封禁必须绑定工单并写明理由；解除处置同样留痕。平台不因内容违规自动冻结账号。</span></div>`;
  }

  function viewAccount(id) {
    const u = S.state.users[id];
    if (!u) { pane().innerHTML = `<div class="empty"><b>账号不存在</b></div>`; return; }
    const st = sanctionOf(id);
    const records = (S.state.sanctions || []).filter(s => s.userId === id);
    const posts = S.state.requests.filter(r => r.publisherId === id).length;
    const apps = S.state.applications.filter(a => a.applicantId === id).length;

    pane().innerHTML = `
      <div class="page-head"><div style="flex:1">
        <div style="display:flex;align-items:center;gap:10px">
          <button class="btn btn-ghost btn-sm" data-ops="nav" data-to="/accounts">← 账号</button>
          <h1 style="font-size:18px">${esc(u.nickname)}</h1>
          <span class="tag ${st.cls}">${esc(st.label)}</span>
        </div>
        <p style="margin-top:6px">${esc(u.bio || '无简介')} · ${esc(u.district || '南宁')} · ${esc(String(u.joined || '').slice(0, 10))} 加入</p>
      </div></div>

      <div class="detail-grid">
        <div>
          <div class="card"><div class="card-h"><b>账号概况</b></div><div class="card-b">
            <div class="kv"><dt>发布需求</dt><dd>${posts} 条</dd></div>
            <div class="kv"><dt>提交申请</dt><dd>${apps} 条</dd></div>
            <div class="kv"><dt>当前状态</dt><dd>${esc(st.label)}</dd></div>
          </div></div>

          <div class="card"><div class="card-h"><b>私密字段</b><span class="spacer"></span><span class="tag">默认隐藏</span></div>
            <div class="card-b">
              <div class="kv"><dt>常驻区域</dt><dd>${esc(u.district || '青秀区')}（仅城区）</dd></div>
              <div class="kv"><dt>详细地址</dt><dd style="color:var(--faint)">需绑定工单后调阅</dd></div>
              <div class="kv"><dt>健康摘要</dt><dd style="color:var(--faint)">需绑定工单后调阅</dd></div>
              <button class="btn btn-ghost btn-sm" style="margin-top:12px" data-ops="tryAccess" data-field="健康摘要" data-target="${esc(id)}">尝试调阅健康摘要</button>
              <div class="note grey" style="margin-top:12px"><span>本页没有绑定任何工单，调阅请求会被拒绝并记入审计。仅在本账号是某工单当事人时，才可从工单页发起带原因的调阅。</span></div>
            </div>
          </div>

          <div class="card"><div class="card-h"><b>处置记录</b><span class="spacer"></span><span class="tiny">${records.length} 条</span></div>
            <div class="card-b">
              ${records.length ? `<div class="tl">${records.map(r => `<div class="it ${r.liftedAt ? '' : 'on'}">
                <b>${esc({ restrict: '限制发布', ban: '封禁账号', warn: '提醒' }[r.type] || r.type)}${r.liftedAt ? '（已解除）' : ''}</b>
                <small>${esc(r.at)} · ${esc(operatorName(r.by))} · 工单 ${esc(r.caseId ? (r.caseId).toUpperCase().replace('_', '-') : '无关联工单')}</small>
                <small>理由：${esc(r.reason)}${r.until ? ' · 至 ' + esc(r.until) : ''}${r.liftedAt ? ' · 解除于 ' + esc(r.liftedAt) : ''}</small>
              </div>`).join('')}</div>` : '<p class="muted">暂无处置记录</p>'}
            </div>
          </div>
        </div>

        <div>
          <div class="card"><div class="card-h"><b>处置</b><span class="spacer"></span>${st.item ? `<span class="tag ${st.cls}">${esc(st.label)}</span>` : ''}</div>
            <div class="card-b">
              <div id="opts">
                <button class="opt" data-ops="pickSanction" data-k="restrict"><span class="mk"></span>
                  <span><b>限制发布 7 天</b><small>不能发帖与发布需求，仍可申请与沟通</small></span></button>
                <button class="opt" data-ops="pickSanction" data-k="ban"><span class="mk"></span>
                  <span><b>封禁账号</b><small>仅限重复违规或安全事件，需写明依据</small></span></button>
                ${st.item ? `<button class="opt" data-ops="pickSanction" data-k="lift"><span class="mk"></span>
                  <span><b>解除处置</b><small>恢复发布权限，处置记录保留</small></span></button>` : ''}
              </div>
              <div class="field" id="noteField">
                <label for="note">处置理由（必填，4–200 字）</label>
                <textarea id="note" maxlength="200" placeholder="写明依据的工单与事实，账号本人可在通知中看到。"></textarea>
                <div class="err">请填写至少 4 个字的处置理由</div>
              </div>
              <button class="btn btn-primary" style="width:100%;margin-top:14px" id="submitBtn" data-ops="submitSanction" data-user="${esc(id)}">提交处置</button>
              <div class="note" style="margin-top:12px"><span>处置会立即生效并通知本人，解除同样留痕。</span></div>
            </div>
          </div>
        </div>
      </div>`;
  }

  function operatorName(uid) {
    const k = Object.keys(OPERATORS).find(x => OPERATORS[x].id === uid);
    return k ? OPERATORS[k].name : '运营';
  }

  let sanctionOpt = null;

  function submitSanction(uid) {
    const noteEl = document.getElementById('note');
    const note = (noteEl.value || '').trim();
    const field = document.getElementById('noteField');
    if (!sanctionOpt) { toast('请选择一种处置方式'); return; }
    if (note.length < 4) { field.classList.add('bad'); noteEl.focus(); return; }
    field.classList.remove('bad');

    const now = Clock.label();
    if (sanctionOpt === 'lift') {
      (S.state.sanctions || []).forEach(s => {
        if (s.userId === uid && !s.liftedAt) { s.liftedAt = now; s.liftReason = note; }
      });
      notify(uid, '账号处置已解除', '你的账号已恢复正常状态。', '/me');
      audit('account', uid, '解除处置', note);
    } else {
      const until = (() => {
        const d = Clock.now(); d.setDate(d.getDate() + 7);
        return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')} ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
      })();
      S.state.sanctions.unshift({
        id: 'sc_' + Date.now().toString(36), userId: uid, type: sanctionOpt,
        reason: note, until: sanctionOpt === 'restrict' ? until : null,
        at: now, by: operator().id, caseId: '', liftedAt: null
      });
      notify(uid, sanctionOpt === 'ban' ? '账号已被封禁' : '账号被限制发布 7 天', note, '/me');
      audit('account', uid, sanctionOpt === 'ban' ? '封禁账号' : '限制发布 7 天', note);
    }
    const label = sanctionOpt === 'lift' ? '已解除处置' : '处置已生效';
    save();
    sanctionOpt = null;
    render();
    toast(label);
  }

  /* ---------------- 异常需求处置 ---------------- */
  let anomalyOpt = null;

  function submitAnomaly(id) {
    const a = (S.state.anomalies || []).find(x => x.id === id);
    if (!a) return;
    if (!anomalyOpt) { toast('请选择一种处理方式'); return; }
    const noteEl = document.getElementById('note');
    const note = (noteEl.value || '').trim();
    const now = Clock.label();
    a.status = anomalyOpt;
    a.handler = operator().id;
    a.note = note || (anomalyOpt === 'watched' ? '标记关注，等待下次巡检' : '属于自主定价与个人安排，判为正常');
    a.resolvedAt = now;
    audit('anomaly', id, anomalyOpt === 'watched' ? '标记关注' : '忽略（正常）', a.note);
    const label = anomalyOpt === 'watched' ? '已标记关注' : '已归档为正常';
    save();
    anomalyOpt = null;
    render();
    toast(label);
  }

  /* ---------------- 规则与版本 ---------------- */
  function viewRulesMgmt() {
    const rv = S.state.ruleVersion || {};
    pane().innerHTML = `
      <div class="page-head"><div>
        <h1>屏蔽规则与版本</h1>
        <p>规则命中只做内容层面处理；是否处罚账号由人工在工单内决定。规则变更需发布新版本。</p>
      </div></div>

      <div class="card"><div class="card-h"><b>当前规则版本</b><span class="spacer"></span><span class="tag mint">${esc(rv.v || '—')}</span></div>
        <div class="card-b">
          <div class="kv"><dt>生效时间</dt><dd>${esc(rv.at || '—')}</dd></div>
          <div class="kv"><dt>发布人</dt><dd>${esc(operatorName(rv.by))}</dd></div>
          <div class="kv"><dt>本次变更</dt><dd style="text-align:left;max-width:62%">${esc(rv.note || '—')}</dd></div>
        </div>
      </div>

      <div class="card"><div class="card-h"><b>规则清单</b><span class="spacer"></span><span class="tiny">共 ${(S.state.rules || []).length} 条</span></div>
        <div class="qhead" style="grid-template-columns:120px 1fr 64px 200px 90px">
          <span>编号</span><span>规则</span><span>级别</span><span>命中动作</span><span>近 30 天</span>
        </div>
        ${(S.state.rules || []).map(r => `<div class="qrow" style="grid-template-columns:120px 1fr 64px 200px 90px;cursor:default">
          <span class="id">${esc(r.id)}</span>
          <span class="obj"><b>${esc(r.name)}</b><small>${r.enabled ? '已启用' : '已停用'}</small></span>
          <span><span class="tag ${r.level === '高' ? 'red' : r.level === '中' ? 'amber' : ''}">${esc(r.level)}</span></span>
          <span class="tiny" style="color:var(--ink-2)">${esc(r.action)}</span>
          <span class="time">${r.hits} 次</span>
        </div>`).join('')}
      </div>

      <div class="card"><div class="card-h"><b>变更记录</b></div><div class="card-b">
        <div class="tl">${(S.state.ruleHistory || []).map((h, i) => `<div class="it ${i === 0 ? 'on' : ''}">
          <b>${esc(h.v)} · ${esc(h.note)}</b>
          <small>${esc(h.at)} · ${esc(operatorName(h.by))}</small>
        </div>`).join('')}</div>
      </div></div>`;
  }

  /* ---------------- 异常需求 ---------------- */
  const AN_STATUS = { open: ['待关注', 'amber'], watched: ['已标记关注', 'sky'], ignored: ['已忽略（正常）', 'mint'] };

  function viewAnomalies() {
    const list = S.state.anomalies || [];
    pane().innerHTML = `
      <div class="page-head"><div>
        <h1>异常需求</h1>
        <p>系统只做标记与提示，不自动判责、不下架需求。需要人工判断是否属于正常个性化需求。</p>
      </div></div>
      <div class="card">
        <div class="qhead" style="grid-template-columns:96px 1fr 92px 120px 22px">
          <span>编号</span><span>异常</span><span>级别</span><span>状态</span><span></span>
        </div>
        ${list.map(a => {
          const st = AN_STATUS[a.status] || AN_STATUS.open;
          return `<button class="qrow" style="grid-template-columns:96px 1fr 92px 120px 22px" data-ops="nav" data-to="/anomaly/${a.id}">
            <span class="id">${esc(a.id.toUpperCase().replace('_', '-'))}</span>
            <span class="obj"><b>${esc(a.kind)}</b><small>${esc(a.detail)}</small></span>
            <span><span class="tag ${a.level === '中' ? 'amber' : ''}">${esc(a.level)}</span></span>
            <span><span class="tag ${st[1]}">${esc(st[0])}</span></span>
            <span class="chev">›</span>
          </button>`;
        }).join('')}
      </div>
      <div class="note" style="margin-top:14px"><span><b>不做自动判责：</b>价格与时段由发布方自定，异常只代表「值得看一眼」，不代表违规。</span></div>`;
  }

  function viewAnomaly(id) {
    const a = (S.state.anomalies || []).find(x => x.id === id);
    if (!a) { pane().innerHTML = `<div class="empty"><b>记录不存在</b></div>`; return; }
    const req = G.req(a.requestId);
    const st = AN_STATUS[a.status] || AN_STATUS.open;
    pane().innerHTML = `
      <div class="page-head"><div style="flex:1">
        <div style="display:flex;align-items:center;gap:10px">
          <button class="btn btn-ghost btn-sm" data-ops="nav" data-to="/anomalies">← 异常需求</button>
          <h1 style="font-size:18px">${esc(a.id.toUpperCase().replace('_', '-'))}</h1>
          <span class="tag ${st[1]}">${esc(st[0])}</span>
        </div>
        <p style="margin-top:6px">${esc(a.kind)}</p>
      </div></div>
      <div class="detail-grid">
        <div>
          <div class="card"><div class="card-h"><b>需求内容</b></div><div class="card-b">
            ${req ? `<div class="quote"><span class="by">${esc(G.user(req.publisherId).nickname)} · ${esc(req.createdAt)}</span>
              ${esc(req.type)} · ${esc(A.fmtDate(req.date))} ${esc(req.start)}–${esc(req.end)} · ¥${req.price}
              <br>${esc(req.notes || '无备注')}</div>` : '<p class="muted">需求已删除</p>'}
            <div class="kv" style="margin-top:8px"><dt>命中原因</dt><dd style="text-align:left;max-width:64%">${esc(a.detail)}</dd></div>
            <div class="kv"><dt>地址</dt><dd>${req ? esc(req.areaText) : '—'}（模糊区域）</dd></div>
          </div></div>
          <div class="card"><div class="card-h"><b>处理说明</b></div><div class="card-b">
            <p class="muted" style="line-height:1.7;font-size:12.5px">异常需求不会被自动下架或处罚。标记关注后进入下次巡检的观察名单；判为正常则忽略并记录依据。</p>
            ${a.note ? `<div class="note grey" style="margin-top:12px"><span>${esc(a.note)} · ${esc(a.resolvedAt || '')}</span></div>` : ''}
          </div></div>
        </div>
        <div>
          <div class="card"><div class="card-h"><b>处置</b></div><div class="card-b">
            <div id="opts">
              <button class="opt" data-ops="pickAnomaly" data-k="watched"><span class="mk"></span>
                <span><b>标记关注</b><small>进入观察名单，下次巡检优先复核，不通知发布方</small></span></button>
              <button class="opt" data-ops="pickAnomaly" data-k="ignored"><span class="mk"></span>
                <span><b>忽略（属于正常）</b><small>价格与时段属自主定价，记录依据后归档</small></span></button>
            </div>
            <div class="field" id="noteField">
              <label for="note">判断依据（选填）</label>
              <textarea id="note" maxlength="200" placeholder="例如：该时段为工作日，价格低属合理促销。"></textarea>
              <div class="err">请填写至少 4 个字</div>
            </div>
            <button class="btn btn-primary" style="width:100%;margin-top:14px" id="submitBtn" data-ops="submitAnomaly" data-id="${esc(id)}">提交</button>
            <div class="note" style="margin-top:12px"><span>不产生处罚，也不通知发布方。</span></div>
          </div></div>
        </div>
      </div>`;
  }

  /* ---------------- 审计 ---------------- */
  function viewAudit(q) {
    const tab = q.tab === 'access' ? 'access' : 'ops';
    const ops = S.state.audit || [];
    const acc = S.state.accessLog || [];
    pane().innerHTML = `
      <div class="page-head"><div>
        <h1>访问与操作审计</h1>
        <p>所有处置与私密字段调阅都记录操作者、理由与时间，可按工单回查。</p>
      </div></div>
      <div class="chips" style="margin-bottom:14px">
        <button class="chip ${tab === 'ops' ? 'on' : ''}" data-ops="nav" data-to="/audit">操作记录 ${ops.length}</button>
        <button class="chip ${tab === 'access' ? 'on' : ''}" data-ops="nav" data-to="/audit?tab=access">字段调阅 ${acc.length}</button>
      </div>
      <div class="card">
        ${tab === 'ops' ? `
          <div class="qhead" style="grid-template-columns:150px 110px 1fr 96px 1fr">
            <span>时间</span><span>操作者</span><span>动作</span><span>工单</span><span>理由</span>
          </div>
          ${ops.length ? ops.map(a => `<div class="qrow" style="grid-template-columns:150px 110px 1fr 96px 1fr;cursor:default">
            <span class="time">${esc(a.at)}</span>
            <span class="tiny" style="color:var(--ink-2)">${esc(a.actorName || operatorName(a.actor))}</span>
            <span class="obj"><b>${esc(a.action)}</b><small>${esc({ report: '举报', appeal: '评价申诉', dispute: '争议', account: '账号治理' }[a.kind] || a.kind)}</small></span>
            <span class="id">${esc((a.caseId || '').toUpperCase().replace('_', '-'))}</span>
            <span class="tiny" style="color:var(--dim)">${esc(a.reason)}</span>
          </div>`).join('') : '<div class="empty"><b>还没有操作记录</b><p>在工单内处置后会自动写入</p></div>'}
        ` : `
          <div class="qhead" style="grid-template-columns:150px 110px 96px 1fr 90px">
            <span>时间</span><span>操作者</span><span>工单</span><span>字段 / 理由</span><span>结果</span>
          </div>
          ${acc.length ? acc.map(a => `<div class="qrow" style="grid-template-columns:150px 110px 96px 1fr 90px;cursor:default">
            <span class="time">${esc(a.at)}</span>
            <span class="tiny" style="color:var(--ink-2)">${esc(operatorName(a.actor))}</span>
            <span class="id">${esc(a.caseId ? a.caseId.toUpperCase().replace('_', '-') : '无')}</span>
            <span class="obj"><b>${esc(a.field)}</b><small>${esc(a.reason)}</small></span>
            <span><span class="tag ${a.result === 'allow' ? 'amber' : 'mint'}">${a.result === 'allow' ? '已放行' : '已拒绝'}</span></span>
          </div>`).join('') : '<div class="empty"><b>暂无调阅记录</b></div>'}
        `}
      </div>
      <div class="note" style="margin-top:14px"><span><b>规则：</b>没有绑定工单时，详细地址与健康摘要一律拒绝调阅；工单内调阅需填写原因，记录不可删除。</span></div>`;
  }

  /* ---------------- 事件 ---------------- */
  document.addEventListener('click', e => {
    const el = e.target.closest('[data-ops]');
    if (!el) return;
    const act = el.dataset.ops;
    if (act === 'login') { e.preventDefault(); doLogin(); return; }
    if (act === 'nav') { e.preventDefault(); go(el.dataset.to); return; }
    if (act === 'viewImg') {
      const scrim = document.getElementById('scrim');
      scrim.innerHTML = `<img src="${el.dataset.src}" alt="证据大图">`;
      scrim.classList.add('on');
      return;
    }
    if (act === 'pickOpt') {
      formOpt = el.dataset.k;
      document.querySelectorAll('#opts .opt').forEach(o => o.classList.toggle('on', o.dataset.k === formOpt));
      return;
    }
    if (act === 'pickSanction') {
      sanctionOpt = el.dataset.k;
      document.querySelectorAll('#opts .opt').forEach(o => o.classList.toggle('on', o.dataset.k === sanctionOpt));
      return;
    }
    if (act === 'submitSanction') { e.preventDefault(); submitSanction(el.dataset.user); return; }
    if (act === 'pickAnomaly') {
      anomalyOpt = el.dataset.k;
      document.querySelectorAll('#opts .opt').forEach(o => o.classList.toggle('on', o.dataset.k === anomalyOpt));
      return;
    }
    if (act === 'submitAnomaly') { e.preventDefault(); submitAnomaly(el.dataset.id); return; }
    if (act === 'accessField') {
      const req = G.req(el.dataset.req);
      revealed.add(el.dataset.case);
      S.state.accessLog.unshift({
        id: 'ac_' + Date.now().toString(36), at: Clock.label(), actor: operator().id,
        caseId: el.dataset.case, field: '订单详细地址', result: 'allow', reason: '争议核对，需确认交接地点'
      });
      audit('access', el.dataset.case, '调阅详细地址', '争议核对');
      save(); render();
      toast('已调阅并留痕');
      return;
    }
    if (act === 'tryAccess') {
      S.state.accessLog.unshift({
        id: 'ac_' + Date.now().toString(36), at: Clock.label(), actor: operator().id,
        caseId: '', field: el.dataset.field, result: 'deny', reason: '未绑定工单，拒绝调阅'
      });
      save(); render();
      toast('已拒绝：未绑定工单');
      return;
    }
    if (act === 'submit') { e.preventDefault(); submitCase(); }
  });

  document.getElementById('scrim').addEventListener('click', () => {
    document.getElementById('scrim').classList.remove('on');
  });

  document.getElementById('logout').addEventListener('click', () => {
    session = { loggedIn: false, key: '' };
    localStorage.removeItem(OPS_KEY);
    go('/login');
    render();
  });

  document.getElementById('who').addEventListener('click', () => go('/rules'));

  document.addEventListener('keydown', e => {
    if (e.key !== 'Enter') return;
    if (document.getElementById('opsPwd') && document.activeElement &&
      (document.activeElement.id === 'opsPwd' || document.activeElement.id === 'opsUser')) {
      e.preventDefault(); doLogin();
    }
  });

  addEventListener('hashchange', render);
  // 暴露给验收脚本：重置数据后重绘、切换运营登录态
  window.OpsApp = {
    render, cases,
    login(key) { session = { loggedIn: true, key: key || 'ops' }; localStorage.setItem(OPS_KEY, JSON.stringify(session)); render(); },
    logout() { session = { loggedIn: false, key: '' }; localStorage.removeItem(OPS_KEY); render(); }
  };
  render();
})();
