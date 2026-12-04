/* T13 · 举报、举报记录与处理详情、黑名单、设置（账号/隐私/通知/协议/注销） */
(function () {
  const A = window.App;
  const { Router, G, I, esc, S, go, Gate, toast, avatar, fmtDateFull, relTime, money } = A;

  const needLogin = () => {
    if (G.loggedIn) return null;
    const next = location.hash.replace(/^#/, '') || '/settings';
    return { redirect: '/login?next=' + encodeURIComponent(next) };
  };

  /* ---------------- 举报对象与理由 ---------------- */
  const REASONS = {
    post: ['虚假信息', '骚扰辱骂', '广告引流', '违法违规', '侵犯隐私'],
    comment: ['骚扰辱骂', '广告引流', '违法违规', '侵犯隐私'],
    user: ['骚扰辱骂', '冒充他人', '诱导私下交易', '虚假身份'],
    request: ['虚假需求', '诱导私下交易', '违规服务', '价格欺诈'],
    message: ['骚扰辱骂', '站外引流', '诱导私下交易'],
    review: ['评价不实', '骚扰辱骂', '泄露他人隐私']
  };
  const TYPE_NAME = {
    post: '帖子', comment: '评论', user: '用户', request: '需求', message: '会话消息', review: '评价'
  };
  const STATUS = {
    submitted: { label: '待处理', cls: 'apr', hint: '已进入处理队列' },
    processing: { label: '处理中', cls: 'sky', hint: '运营正在核实' },
    resolved: { label: '已处理', cls: 'mint', hint: '已给出处理结果' }
  };

  // 把「对象类型 + id」解析成可读标签，找不到时给兜底文案
  function targetLabel(type, id, extra) {
    if (type === 'post') {
      const p = S.state.posts.find(x => x.id === id);
      return p ? `帖子「${p.title || (p.body || '').slice(0, 14)}」` : '帖子';
    }
    if (type === 'comment') {
      const c = S.state.comments.find(x => x.id === id);
      return c ? `评论：${(c.text || '').slice(0, 16)}` : '评论';
    }
    if (type === 'user') {
      const u = G.user(id || extra);
      return `用户「${u.nickname}」`;
    }
    if (type === 'request') {
      const r = G.req(id);
      return r ? `需求「${r.type} · ${A.fmtDate(r.date)}」` : '需求';
    }
    if (type === 'message') {
      const r = G.req(id);
      return r ? `会话消息 · 需求「${r.type} · ${A.fmtDate(r.date)}」` : '会话消息';
    }
    if (type === 'review') {
      const r = G.req(id);
      return r ? `评价：${r.type} · ${A.fmtDate(r.date)}` : '评价';
    }
    return TYPE_NAME[type] || '内容';
  }

  const myOpenReport = (type, id) => S.state.reports.find(r =>
    r.reporterId === S.state.session.userId && r.targetType === type && r.targetId === id &&
    (r.status === 'submitted' || r.status === 'processing'));

  /* ---------------- 举报表单草稿（失败时保留输入） ---------------- */
  let draft = { key: '', reason: '', detail: '', evidence: [] };
  let submitting = false;
  let failed = false;
  let failConsumed = false;

  function readDraftFromDOM() {
    const d = document.getElementById('rp-detail');
    if (d) draft.detail = d.value;
  }

  /* ---------------- 举报表单 ---------------- */
  Router.add('/report/new', ctx => {
    const g = needLogin(); if (g) return g;
    const type = ctx.query.target || 'post';
    const id = ctx.query.id || '';
    const extra = ctx.query.user || '';
    const key = type + ':' + id + ':' + extra;
    if (draft.key !== key) {
      draft = { key: key, reason: '', detail: '', evidence: [] };
      submitting = false; failed = false; failConsumed = false;
    }
    const dup = myOpenReport(type, id);
    const label = targetLabel(type, id, extra);

    if (dup) {
      return {
        title: '举报',
        html: `${A.nav('举报')}
        <div class="card solid" style="margin-top:2px">
          <span class="tag apr">${esc(STATUS[dup.status].label)}</span>
          <h2 style="margin-top:10px;font-size:16px;font-weight:700;letter-spacing:.4px">你已经举报过该对象</h2>
          <p style="margin-top:8px;font-size:12.5px;line-height:1.7;color:var(--dim);letter-spacing:.2px">
            同一对象在处理完成前不重复受理，避免重复举报挤占处理队列。你可在举报记录里查看进度与结果。
          </p>
          <div style="margin-top:12px">
            <div class="kv"><dt>举报对象</dt><dd style="text-align:left;max-width:70%">${esc(dup.targetLabel)}</dd></div>
            <div class="kv"><dt>举报原因</dt><dd>${esc(dup.reason)}</dd></div>
            <div class="kv"><dt>提交时间</dt><dd>${esc(dup.createdAt)}</dd></div>
          </div>
        </div>
        <button class="btn btn-primary btn-block" style="margin-top:14px" data-act="go" data-to="/report/${dup.id}">查看这条举报</button>
        <button class="btn btn-quiet btn-block" style="margin-top:10px" data-act="go" data-to="/report/list">全部举报记录</button>
        <div style="height:6px"></div>`,
        cls: 'no-tab'
      };
    }

    const reasons = REASONS[type] || REASONS.post;

    return {
      title: '举报',
      cls: 'no-tab',
      html: `${A.nav('举报')}
      <div class="card solid" style="margin-top:2px">
        <div class="card-head"><b>举报对象</b><span class="tag">${esc(TYPE_NAME[type] || '内容')}</span></div>
        <p style="font-size:13px;line-height:1.65;color:var(--ink-2);letter-spacing:.2px">${esc(label)}</p>
      </div>

      ${failed ? `<div class="state-err" style="margin-top:12px"><b>提交失败</b><p>网络请求超时，已保留你填写的内容</p>
        <button class="btn btn-ghost btn-sm" data-act="retryReport">重试</button></div>` : ''}

      <form data-submit="report" data-type="${esc(type)}" data-id="${esc(id)}" data-user="${esc(extra)}" novalidate style="margin-top:14px">
        <div class="field">
          <label>举报原因<span style="color:#B4472C"> *</span></label>
          <div class="chips">
            ${reasons.map(r => `<button type="button" class="chip-s ${draft.reason === r ? 'on' : ''}" data-act="pickReason" data-v="${esc(r)}">${esc(r)}</button>`).join('')}
          </div>
          <div class="err" id="rp-reason-err" style="display:none">${I.info}<span>请选择一条举报原因</span></div>
        </div>

        <div class="field">
          <label for="rp-detail">补充说明<span style="color:var(--faint);font-weight:400">（选填，200 字以内）</span></label>
          <textarea class="ctl" id="rp-detail" name="detail" maxlength="200" placeholder="说明具体情况，便于我们核实，例如发生时间、对方原话。">${esc(draft.detail)}</textarea>
          <div class="hint">举报人与被举报人信息仅用于本次处理，不会向对方展示你的身份。</div>
        </div>

        <div class="field">
          <label>证据截图<span style="color:var(--faint);font-weight:400">（选填，最多 3 张）</span></label>
          <div class="grid3">
            ${draft.evidence.map((src, i) => `<div class="cell"><img src="${esc(src)}" alt="证据 ${i + 1}">
              <button type="button" class="del" data-act="rmEvidence" data-i="${i}" aria-label="移除">×</button></div>`).join('')}
            ${draft.evidence.length < 3 ? `<div class="cell"><button type="button" class="add" style="width:100%" data-act="addEvidence" aria-label="添加截图">${I.img}</button></div>` : ''}
          </div>
          <div class="hint">演示环境使用示例图片代替相册选择。</div>
        </div>

        <div class="notice">${I.shield}<span>平台不提供全量人工预审，举报按队列处理；涉及人身安全请直接报警。处理结果会在举报记录中展示。</span></div>

        <button class="btn btn-primary btn-block" style="margin-top:16px" type="submit" id="rp-submit" ${submitting ? 'disabled' : ''}>${submitting ? '提交中…' : '提交举报'}</button>
      </form>
      <div style="height:6px"></div>`
    };
  }, { noTab: true });

  A.action('pickReason', d => {
    readDraftFromDOM();
    draft.reason = d.v;
    A.render();
  });

  A.action('addEvidence', () => {
    readDraftFromDOM();
    if (draft.evidence.length >= 3) { toast('最多 3 张'); return; }
    const pool = ['assets/community_photo.png', 'assets/pet_buding.png', 'assets/pet_juzi.png'];
    draft.evidence.push(pool[draft.evidence.length % pool.length]);
    A.render();
  });

  A.action('rmEvidence', d => {
    readDraftFromDOM();
    draft.evidence.splice(Number(d.i), 1);
    A.render();
  });

  A.action('retryReport', () => {
    failed = false; submitting = false;
    A.render();
    const f = document.querySelector('form[data-submit="report"]');
    if (f) f.requestSubmit ? f.requestSubmit() : Actions_fallback(f);
  });
  function Actions_fallback(f) { f.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })); }

  A.action('submit:report', (fd, form) => {
    readDraftFromDOM();
    const type = form.dataset.type, id = form.dataset.id;
    if (!draft.reason) {
      const err = document.getElementById('rp-reason-err');
      if (err) err.style.display = 'flex';
      toast('请选择举报原因');
      return;
    }
    if (submitting) return;
    // 演示失败分支：URL 带 fail=1 时首次提交失败，用于验证「失败保留输入」，重试则成功
    const shouldFail = /[?&]fail=1/.test(location.hash) && !failConsumed;
    submitting = true;
    A.render();
    setTimeout(() => {
      submitting = false;
      if (shouldFail) {
        failed = true;
        failConsumed = true;
        A.render();
        toast('提交失败，已保留填写内容');
        return;
      }
      const rp = {
        id: 'rp_' + (S.state.reports.length + 1) + '_' + Date.now().toString(36).slice(-4),
        reporterId: S.state.session.userId,
        targetType: type, targetId: id,
        targetLabel: targetLabel(type, id, form.dataset.user),
        reason: draft.reason, detail: draft.detail, evidence: draft.evidence.slice(),
        status: 'submitted', createdAt: A.Clock.label(),
        handler: null, action: null, note: null
      };
      S.state.reports.unshift(rp);
      A.save();
      draft = { key: '', reason: '', detail: '', evidence: [] };
      failed = false;
      failConsumed = false;
      go('/report/' + rp.id, true);
      toast('已提交举报');
    }, 520);
  });

  /* ---------------- 举报记录 ---------------- */
  Router.add('/report/list', ctx => {
    const g = needLogin(); if (g) return g;
    const me = S.state.session.userId;
    const list = S.state.reports.filter(r => r.reporterId === me)
      .sort((a, b) => (a.createdAt < b.createdAt ? 1 : -1));

    return {
      title: '举报记录',
      cls: 'no-tab',
      html: `${A.nav('举报记录')}
      ${list.length ? list.map(rp => {
        const st = STATUS[rp.status] || STATUS.submitted;
        return `<button class="pcard" style="display:block;width:100%;text-align:left" data-act="go" data-to="/report/${rp.id}">
          <div class="pcard-top"><span class="tag ${st.cls}">${esc(st.label)}</span>
            <span class="tiny" style="color:var(--faint);margin-left:auto">${esc(relTime(rp.createdAt))}</span></div>
          <b style="display:block;margin-top:8px;font-size:13.5px;letter-spacing:.2px">${esc(rp.targetLabel)}</b>
          <p style="margin-top:5px;font-size:12px;color:var(--dim);letter-spacing:.2px">原因：${esc(rp.reason)}${rp.action ? ' · 结果：' + esc(rp.action) : ''}</p>
        </button>`;
      }).join('') : A.emptyState('还没有举报记录', '在帖子、评论、用户或需求页面可以选择举报', `<button class="btn btn-ghost btn-sm" data-act="go" data-to="/community">去社区看看</button>`)}

      <div class="notice" style="margin-top:14px">${I.info}<span>举报记录仅你本人与运营可见。同一对象在处理完成前不重复受理。</span></div>
      <div style="height:6px"></div>`
    };
  }, { noTab: true });

  /* ---------------- 举报处理详情 ---------------- */
  Router.add('/report/:id', ctx => {
    const g = needLogin(); if (g) return g;
    const rp = S.state.reports.find(r => r.id === ctx.params.id);
    if (!rp) return { html: A.emptyState('举报不存在', '可能已被撤回', `<button class="btn btn-ghost btn-sm" data-act="go" data-to="/report/list">返回举报记录</button>`), cls: 'no-tab' };
    if (rp.reporterId !== S.state.session.userId) return Gate.deny('无法查看该举报', '举报内容仅举报人本人与运营可见');
    const st = STATUS[rp.status] || STATUS.submitted;
    const handler = rp.handler ? G.user(rp.handler) : null;

    return {
      title: '举报详情',
      cls: 'no-tab',
      html: `${A.nav('举报详情')}
      <div class="card solid" style="margin-top:2px">
        <div class="card-head"><b>${esc(TYPE_NAME[rp.targetType] || '内容')}</b><span class="tag ${st.cls}">${esc(st.label)}</span></div>
        <p style="font-size:13px;line-height:1.65;color:var(--ink-2)">${esc(rp.targetLabel)}</p>
        <div style="margin-top:12px">
          <div class="kv"><dt>举报原因</dt><dd>${esc(rp.reason)}</dd></div>
          <div class="kv"><dt>提交时间</dt><dd>${esc(rp.createdAt)}</dd></div>
          ${rp.detail ? `<div class="kv"><dt style="flex:none">补充说明</dt><dd style="text-align:left;max-width:66%">${esc(rp.detail)}</dd></div>` : ''}
        </div>
        ${rp.evidence && rp.evidence.length ? `<div class="grid3" style="margin-top:12px;grid-template-columns:repeat(3,86px)">
          ${rp.evidence.map((s, i) => `<div class="cell"><img src="${esc(s)}" alt="证据 ${i + 1}"></div>`).join('')}</div>` : ''}
      </div>

      <div class="sec"><b>处理结果</b><span>${esc(st.hint)}</span></div>
      <div class="card">
        ${rp.status === 'resolved' ? `
          <div>
            <div class="kv"><dt>处置</dt><dd>${esc(rp.action || '维持内容')}</dd></div>
            <div class="kv"><dt>处理人</dt><dd>${esc(handler ? handler.nickname : '运营')}</dd></div>
            <div class="kv"><dt>处理时间</dt><dd>${esc(rp.resolvedAt || '—')}</dd></div>
            ${rp.note ? `<div class="kv"><dt>说明</dt><dd style="text-align:left;max-width:70%">${esc(rp.note)}</dd></div>` : ''}
          </div>
          <div class="form-note" style="margin-top:10px">对处理结果有疑问，可在 7 天内通过「帮助与反馈」提交申诉。</div>`
        : `<p style="font-size:12.5px;line-height:1.75;color:var(--dim);letter-spacing:.2px">
            举报已进入队列，按提交时间顺序处理，预计 24 小时内完成核实。处理完成后这里会显示具体处置与说明。
          </p>
          <div class="form-note" style="margin-top:10px">平台不设全量人工预审；涉及人身安全的内容会优先处理。</div>`}
      </div>

      ${rp.targetType === 'post' && S.state.posts.some(p => p.id === rp.targetId) ? `<button class="btn btn-ghost btn-block" style="margin-top:14px" data-act="go" data-to="/post/${rp.targetId}">查看被举报帖子</button>` : ''}
      <button class="btn btn-quiet btn-block" style="margin-top:10px" data-act="go" data-to="/report/list">返回举报记录</button>
      <div style="height:6px"></div>`
    };
  }, { noTab: true });

  /* ---------------- 黑名单 ---------------- */
  Router.add('/blocklist', ctx => {
    const g = needLogin(); if (g) return g;
    const me = S.state.session.userId;
    const blocks = S.state.blocks.filter(b => b.by === me);

    return {
      title: '黑名单',
      cls: 'no-tab',
      html: `${A.nav('黑名单')}
      <div class="notice">${I.shield}<span><b>拉黑后：</b>对方不能申请你的需求、你也不再看到对方内容；已确认的订单内仍可沟通必要履约信息。</span></div>
      <div class="sec"><b>已拉黑</b><span>${blocks.length} 人</span></div>
      ${blocks.length ? `<div class="list">${blocks.map(b => {
        const u = G.user(b.target);
        return `<div class="row">
          ${avatar(u, 'm')}
          <span class="rl" style="margin-left:10px"><b>${esc(u.nickname)}</b><small>${esc(b.at)} 拉黑</small></span>
          <button class="btn btn-xs btn-ghost" data-act="unblock" data-user="${esc(b.target)}">解除</button>
        </div>`;
      }).join('')}</div>` : A.emptyState('黑名单为空', '在用户主页或会话里可以把对方加入黑名单')}
      <div class="form-note" style="margin-top:14px">解除后立即恢复：对方可再次申请你的需求，社区内容重新可见。</div>
      <div style="height:6px"></div>`
    };
  }, { noTab: true });

  A.action('unblock', async d => {
    const u = G.user(d.user);
    const ok = await A.confirmSheet({
      title: '解除对「' + u.nickname + '」的拉黑？',
      body: '解除后对方可以再次申请你的需求，双方内容重新可见。',
      confirmText: '解除'
    });
    if (!ok) return;
    const me = S.state.session.userId;
    S.state.blocks = S.state.blocks.filter(b => !(b.by === me && b.target === d.user));
    A.save(); A.render();
    toast('已解除拉黑');
  });

  /* ---------------- 设置中心 ---------------- */
  Router.add('/settings', ctx => {
    const g = needLogin(); if (g) return g;
    const me = G.me;
    const blocked = S.state.blocks.filter(b => b.by === me.id).length;
    const myReports = S.state.reports.filter(r => r.reporterId === me.id).length;
    const st = S.state.settings;

    return {
      title: '设置',
      cls: 'no-tab',
      html: `${A.nav('设置')}
      <div class="list" style="margin-top:2px">
        <button class="row" data-act="go" data-to="/settings/account">
          <span class="rl"><b>账号与安全</b><small>微信授权登录 · 未绑定手机号</small></span>
          <span class="rv">${I.chev}</span>
        </button>
      </div>

      <div class="sec tight"><b>通知与隐私</b></div>
      <div class="list">
        <button class="row" data-act="go" data-to="/settings/notify">
          <span class="rl"><b>通知偏好</b></span>
          <span class="rv">${st.notify.interaction || st.notify.request || st.notify.system ? '已开启' : '全部关闭'}${I.chev}</span>
        </button>
        <button class="row" data-act="go" data-to="/settings/privacy">
          <span class="rl"><b>隐私设置</b></span>
          <span class="rv">${I.chev}</span>
        </button>
        <button class="row" data-act="go" data-to="/settings/grants">
          <span class="rl"><b>健康信息授权</b><small>本次服务授权记录</small></span>
          <span class="rv">${S.state.grants.filter(x => !x.revokedAt).length} 条生效${I.chev}</span>
        </button>
      </div>

      <div class="sec tight"><b>安全与记录</b></div>
      <div class="list">
        <button class="row" data-act="go" data-to="/blocklist">
          <span class="rl"><b>黑名单</b></span>
          <span class="rv">${blocked} 人${I.chev}</span>
        </button>
        <button class="row" data-act="go" data-to="/report/list">
          <span class="rl"><b>举报记录</b></span>
          <span class="rv">${myReports} 条${I.chev}</span>
        </button>
      </div>

      <div class="sec tight"><b>条款与说明</b></div>
      <div class="list">
        <button class="row" data-act="go" data-to="/settings/agreement?k=terms">
          <span class="rl"><b>用户协议</b></span><span class="rv">${I.chev}</span>
        </button>
        <button class="row" data-act="go" data-to="/settings/agreement?k=privacy">
          <span class="rl"><b>隐私政策</b></span><span class="rv">${I.chev}</span>
        </button>
        <button class="row" data-act="go" data-to="/settings/agreement?k=community">
          <span class="rl"><b>社区规范</b></span><span class="rv">${I.chev}</span>
        </button>
      </div>

      <div class="sec tight"><b>账号</b></div>
      <div class="list">
        <button class="row danger" data-act="go" data-to="/settings/delete">
          <span class="rl"><b>注销账号</b></span><span class="rv">${I.chev}</span>
        </button>
      </div>
      <div class="form-note" style="margin-top:14px">宠爪日常 v0.9.0 · 演示版本，数据仅存于本机浏览器</div>
      <div style="height:6px"></div>`
    };
  }, { noTab: true });

  /* ---------------- 账号与安全 ---------------- */
  Router.add('/settings/account', ctx => {
    const g = needLogin(); if (g) return g;
    const me = G.me;
    return {
      title: '账号与安全',
      cls: 'no-tab',
      html: `${A.nav('账号与安全')}
      <div class="card solid" style="margin-top:2px">
        <div class="phead">
          ${avatar(me, 'l')}
          <div class="pn"><h1 style="font-size:15px">${esc(me.nickname)}</h1>
            <p class="bio">${esc(fmtDateFull(me.joined))} 加入</p></div>
        </div>
      </div>
      <div class="list" style="margin-top:12px">
        <div class="row"><span class="rl"><b>登录方式</b><small>微信授权登录，仅获取昵称与头像</small></span><span class="rv">微信</span></div>
        <div class="row"><span class="rl"><b>手机号</b><small>不强制绑定，绑定后可用于找回账号</small></span><span class="rv" style="color:var(--faint)">未绑定</span></div>
        <div class="row"><span class="rl"><b>实名认证</b><small>平台不要求实名，仅交易类目按法规另行要求</small></span><span class="rv" style="color:var(--faint)">未认证</span></div>
      </div>
      <div class="notice" style="margin-top:14px">${I.info}<span>宠物邻里服务不涉及资金结算与身份特权，因此不设手机号与实名的强制门槛；发布与申请只需要可用的微信身份。</span></div>
      <div style="height:6px"></div>`
    };
  }, { noTab: true });

  /* ---------------- 通知偏好 ---------------- */
  const NOTIFY_ROWS = [
    { k: 'interaction', t: '互动通知', d: '点赞、评论、回复、关注' },
    { k: 'request', t: '需求与订单', d: '收到申请、被选中、取消、评价邀请' },
    { k: 'system', t: '系统与安全', d: '账号安全、举报与申诉结果' },
    { k: 'marketing', t: '活动推荐', d: '本地活动与功能上新（默认关闭）' }
  ];

  Router.add('/settings/notify', ctx => {
    const g = needLogin(); if (g) return g;
    const n = S.state.settings.notify;
    return {
      title: '通知偏好',
      cls: 'no-tab',
      html: `${A.nav('通知偏好')}
      <div class="list" style="margin-top:2px">
        ${NOTIFY_ROWS.map(r => `<div class="row">
          <span class="rl"><b>${esc(r.t)}</b><small>${esc(r.d)}</small></span>
          <button class="sw ${n[r.k] ? 'on' : ''}" data-act="setPref" data-group="notify" data-k="${r.k}" data-t="${esc(r.t)}" aria-label="切换${esc(r.t)}"></button>
        </div>`).join('')}
      </div>
      <div class="notice" style="margin-top:14px">${I.info}<span>关闭后不再推送对应类型的订阅消息，但通知仍会保留在消息中心，不会丢失。系统与安全通知至少保留站内消息。</span></div>
      <div style="height:6px"></div>`
    };
  }, { noTab: true });

  A.action('setPref', d => {
    const group = S.state.settings[d.group];
    group[d.k] = !group[d.k];
    A.save(); A.render();
    toast((d.t || '设置') + (group[d.k] ? ' 已开启' : ' 已关闭'));
  });

  /* ---------------- 隐私设置 ---------------- */
  const PRIVACY_ROWS = [
    { k: 'profilePublic', t: '个人主页公开', d: '关闭后仅自己可见，他人打开显示「未公开」' },
    { k: 'petCommunity', t: '宠物档案在社区展示', d: '关闭后帖子中不出现宠物卡片' },
    { k: 'showDistrict', t: '展示所在区域', d: '仅显示城区，不显示具体地址' }
  ];

  Router.add('/settings/privacy', ctx => {
    const g = needLogin(); if (g) return g;
    const p = S.state.settings.privacy;
    const activeGrants = S.state.grants.filter(x => !x.revokedAt).length;
    return {
      title: '隐私设置',
      cls: 'no-tab',
      html: `${A.nav('隐私设置')}
      <div class="list" style="margin-top:2px">
        ${PRIVACY_ROWS.map(r => `<div class="row">
          <span class="rl"><b>${esc(r.t)}</b><small>${esc(r.d)}</small></span>
          <button class="sw ${p[r.k] ? 'on' : ''}" data-act="setPref" data-group="privacy" data-k="${r.k}" data-t="${esc(r.t)}" aria-label="切换${esc(r.t)}"></button>
        </div>`).join('')}
      </div>

      <div class="sec"><b>不会公开展示</b><span>始终隐藏</span></div>
      <div class="card">
        <div class="chips"><span class="chip-s">详细地址</span><span class="chip-s">门禁与门牌</span><span class="chip-s">手机号</span><span class="chip-s">健康摘要</span></div>
        <div class="form-note" style="margin-top:10px">详细地址仅在已确认订单内按需分享；健康摘要在单次服务授权后可见，可随时撤销。</div>
      </div>

      <button class="btn btn-ghost btn-block" style="margin-top:14px" data-act="go" data-to="/settings/grants">管理健康信息授权（${activeGrants} 条生效）</button>
      <div style="height:6px"></div>`
    };
  }, { noTab: true });

  /* ---------------- 健康信息授权 ---------------- */
  const FIELDS = { allergy: '过敏史', history: '病史', meds: '用药' };

  Router.add('/settings/grants', ctx => {
    const g = needLogin(); if (g) return g;
    const me = S.state.session.userId;
    const myPets = S.state.pets.filter(p => p.ownerId === me);
    const mine = S.state.grants.filter(x => myPets.some(p => p.id === x.petId));
    const now = A.Clock.now ? A.Clock.now() : new Date();
    const stateOf = g2 => g2.revokedAt ? { t: '已撤销', cls: '' }
      : (g2.expiresAt && new Date(g2.expiresAt) <= now ? { t: '已过期', cls: '' } : { t: '生效中', cls: 'mint' });

    return {
      title: '健康信息授权',
      cls: 'no-tab',
      html: `${A.nav('健康信息授权')}
      ${mine.length ? `<div class="list" style="margin-top:2px">${mine.map(g2 => {
        const pet = G.pet(g2.petId);
        const req = G.req(g2.requestId);
        const who = G.user(g2.granteeId);
        const st = stateOf(g2);
        return `<div class="row" style="align-items:flex-start">
          <span class="rl"><b>${esc(pet ? pet.name : '宠物')} → ${esc(who.nickname)}</b>
            <small>${esc(req ? req.type + ' · ' + A.fmtDate(req.date) : '需求')} · 字段：${g2.fields.map(f => FIELDS[f] || f).join(' / ')}</small>
            <small>授权 ${esc(A.fmtDateFull(String(g2.grantedAt).slice(0, 10)))}${g2.revokedAt ? ' · 撤销 ' + esc(A.fmtDateFull(String(g2.revokedAt).slice(0, 10))) : (g2.expiresAt ? ' · 至 ' + esc(A.fmtDateFull(String(g2.expiresAt).slice(0, 10))) : '')}</small></span>
          <span style="display:flex;flex-direction:column;align-items:flex-end;gap:8px">
            <span class="tag ${st.cls}">${esc(st.t)}</span>
            ${st.t === '生效中' ? `<button class="btn btn-xs btn-ghost" data-act="revokeGrant" data-grant="${esc(g2.id || g2.requestId)}">撤销</button>` : ''}
          </span>
        </div>`;
      }).join('')}</div>` : A.emptyState('暂无授权记录', '在需求中选中接单人后可开放健康摘要')}

      <div class="notice" style="margin-top:14px">${I.shield}<span><b>撤销立即生效。</b>撤销后对方再次打开会话或订单只看到「未授权」，已阅读过的内容无法收回。授权有效期至订单完成或取消后 24 小时。</span></div>
      <div style="height:6px"></div>`
    };
  }, { noTab: true });

  /* ---------------- 协议与规范 ---------------- */
  const DOCS = {
    terms: {
      title: '用户协议',
      updated: '2026-01-10',
      intro: '本协议说明你在宠爪日常使用邻里互助宠物服务时的权利与义务。',
      items: [
        ['服务性质', '平台提供信息撮合与沟通工具，不参与上门服务的实际执行，不代收费用、不参与结算。'],
        ['发布与申请', '发布内容需真实、可履约；接单方按约定时间到场。任何一方可在确认前撤回。'],
        ['费用与支付', '价格由发布方填写，双方线下自行结算。平台不提供担保交易，请勿在服务完成前支付全款。'],
        ['安全提示', '首次服务建议在公共区域交接，并核对宠物状态；涉及烈性犬或特殊健康状况请提前告知。'],
        ['违约与取消', '确认后取消需说明原因，对方可拒绝一次；双方同意取消后可进行取消后评价。']
      ]
    },
    privacy: {
      title: '隐私政策',
      updated: '2026-01-10',
      intro: '我们只收集完成邻里服务所必需的信息，并按最小必要原则使用。',
      items: [
        ['收集范围', '微信昵称与头像、宠物档案、发布的需求与申请、沟通消息、举报与申诉记录。'],
        ['不收集的信息', '不要求手机号与实名认证；不采集通讯录、位置后台轨迹与相册全量权限。'],
        ['地址与健康信息', '详细地址仅在已确认订单内由发布方主动分享；健康摘要需单独授权，可随时撤销。'],
        ['留存与删除', '注销后昵称与主页立即隐藏；订单、评价、举报与申诉记录按法规留存 3 年，用于纠纷举证。'],
        ['共享', '除法定情形与处理举报申诉所必需，不向第三方提供你的个人信息。']
      ]
    },
    community: {
      title: '社区规范',
      updated: '2026-01-10',
      intro: '社区用于邻里之间分享养宠经验与互助信息，以下内容会被处理。',
      items: [
        ['禁止引流', '正文、评论与图片中不得出现站外联系方式、二维码与代购导流。'],
        ['禁止骚扰', '不得人身攻击、地域歧视、反复私信骚扰；被拉黑后仍骚扰将从重处理。'],
        ['禁止虚假信息', '不得发布虚假领养、虚假医疗建议与伪造救助信息。'],
        ['宠物福利', '不得发布繁殖买卖、弃养与活体运输信息。'],
        ['处理方式', '举报按队列处理，可采取屏蔽内容、限制发布、封禁账号等措施，结果会通知当事人。']
      ]
    }
  };

  Router.add('/settings/agreement', ctx => {
    const k = ctx.query.k || 'terms';
    const doc = DOCS[k] || DOCS.terms;
    return {
      title: doc.title,
      cls: 'no-tab',
      html: `${A.nav(doc.title)}
      <div class="card solid" style="margin-top:2px">
        <p style="font-size:12.5px;line-height:1.7;color:var(--dim);letter-spacing:.2px">${esc(doc.intro)}</p>
        <div class="form-note" style="margin-top:10px">版本更新日期：${esc(doc.updated)}</div>
      </div>
      ${doc.items.map((it, i) => `<div class="card" style="margin-top:12px">
        <div class="card-head"><b>${i + 1}. ${esc(it[0])}</b></div>
        <p style="font-size:12.5px;line-height:1.78;color:var(--ink-2);letter-spacing:.2px">${esc(it[1])}</p>
      </div>`).join('')}
      <div class="form-note" style="margin-top:14px">演示版本条款为占位内容，正式上线前需法务复核。</div>
      <div style="height:6px"></div>`
    };
  }, { noTab: true });

  /* ---------------- 注销账号 ---------------- */
  let agreeDelete = false;

  Router.add('/settings/delete', ctx => {
    const g = needLogin(); if (g) return g;
    return {
      title: '注销账号',
      cls: 'no-tab',
      html: `${A.nav('注销账号')}
      <div class="card solid" style="margin-top:2px">
        <h2 style="font-size:15px;font-weight:700;letter-spacing:.3px;color:#8E3F27">注销后会发生什么</h2>
        <div style="margin-top:12px">
          <div class="kv"><dt>立即生效</dt><dd style="text-align:left;max-width:66%">昵称、头像、主页对他人不可见，宠物档案与帖子下架</dd></div>
          <div class="kv"><dt>不可恢复</dt><dd style="text-align:left;max-width:66%">注销后同一微信再次进入将创建新账号，历史关注与收藏不迁移</dd></div>
        </div>
      </div>

      <div class="sec"><b>依法留存的记录</b><span>不随注销删除</span></div>
      <div class="card">
        <div class="chips"><span class="chip-s">已完成订单与评价</span><span class="chip-s">举报与申诉记录</span><span class="chip-s">纠纷与安全事件</span></div>
        <p style="margin-top:10px;font-size:12.5px;line-height:1.78;color:var(--dim);letter-spacing:.2px">
          上述记录自产生之日起留存 3 年，仅用于纠纷举证与法定义务，不用于运营分析。留存的记录不再与你的昵称、头像关联展示。
        </p>
      </div>

      <div class="notice warn" style="margin-top:14px">${I.info}<span><b>演示环境说明：</b>注销不会清空本机演示数据，方便回到原型复现其他场景；正式环境按上述规则处理。</span></div>

      <button class="row" style="margin-top:14px;background:var(--card-solid);border-radius:16px;padding:12px 14px" data-act="agreeTerms">
        <span class="rl"><b style="font-weight:600">我已了解留存说明</b><small>勾选后方可继续注销</small></span>
        <span class="sw ${agreeDelete ? 'on' : ''}" aria-hidden="true"></span>
      </button>

      <button class="btn btn-danger btn-block" style="margin-top:14px" data-act="deleteAccount" ${agreeDelete ? '' : 'disabled'}>注销账号</button>
      <button class="btn btn-quiet btn-block" style="margin-top:10px" data-act="go" data-to="/settings">返回设置</button>
      <div style="height:6px"></div>`
    };
  }, { noTab: true });

  A.action('agreeTerms', () => {
    agreeDelete = !agreeDelete;
    A.render();
  });

  A.action('deleteAccount', async () => {
    if (!agreeDelete) { toast('请先勾选留存说明'); return; }
    const ok = await A.confirmSheet({
      title: '确认注销账号？',
      body: '注销后昵称与主页立即隐藏，历史订单与举报记录按规则留存 3 年。演示数据会保留在本机。',
      confirmText: '确认注销', danger: true
    });
    if (!ok) return;
    S.state.session.loggedIn = false;
    S.state.session.userId = '';
    S.state.session.deleted = A.Clock.label();
    A.save();
    agreeDelete = false;
    A.Shell.demo();
    go('/home', true);
    toast('账号已注销 · 演示数据保留');
  });

})();
