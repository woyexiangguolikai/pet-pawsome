/* T09 · 临时会话、地址分享、健康授权、举报拉黑
 * T10 · 共用履约详情与状态机操作 */
(function () {
  const A = window.App;
  const { Router, G, I, esc, S, go, Gate, toast, money } = A;
  const UI = window.UI;

  const STATE_ORDER = ['待接单', '已确认', '履约中', '已完成'];
  const isParticipant = r => G.loggedIn && (r.publisherId === S.state.session.userId || r.selectedProviderId === S.state.session.userId);

  // 待接单超过预约开始时间 → 已失效（用演示时钟驱动）
  function expireIfNeeded(r) {
    if (r.state !== '待接单') return false;
    const at = new Date(r.expiresAt.replace(' ', 'T'));
    if (A.Clock.now() > at) {
      r.state = '已失效';
      r.expiredAt = r.expiresAt;
      A.save();
      return true;
    }
    return false;
  }

  const stateLabel = s => s;

  function summaryCard(r, compact) {
    const pet = G.pet(r.petId);
    return `<div class="card solid" style="${compact ? 'padding:12px 14px' : ''}">
      <div class="between">
        <div class="flex" style="gap:7px"><span class="tag apr">${esc(r.type)}</span>${A.statusTag(r.state)}</div>
        <span class="price">¥${money(r.price)}<small>/次</small></span>
      </div>
      <div class="kv" style="margin-top:${compact ? 6 : 10}px;padding-top:0"><dt>时间</dt><dd>${esc(A.fmtDate(r.date))} ${esc(r.start)}–${esc(r.end)}</dd></div>
      <div class="kv"><dt>区域</dt><dd>${esc(r.areaText)}</dd></div>
      ${pet ? `<div class="kv"><dt>宠物</dt><dd>${esc(pet.name)} · ${esc(pet.breed)}</dd></div>` : ''}
      ${compact ? '' : `<div class="hr"></div><div class="flex" style="gap:6px;font-size:11px;color:var(--faint)">${I.info}<span>平台不收款，费用与交接由双方线下完成</span></div>`}
    </div>`;
  }

  /* ---------------- 会话 ---------------- */
  Router.add('/order/:id/chat', ctx => {
    if (!G.loggedIn) return { redirect: '/login?next=' + encodeURIComponent('/order/' + ctx.params.id + '/chat') };
    const r = G.req(ctx.params.id);
    if (!r) return { html: A.emptyState('订单不存在') };
    if (!isParticipant(r)) return Gate.deny('无法访问该会话', '临时会话仅对发布方与被选中的接单方开放');
    const conv = G.convOf(r.id);
    if (!conv) return Gate.deny('会话尚未建立', '订单确认后才会创建临时会话');
    if (conv.unread && conv.unread[S.state.session.userId]) { conv.unread[S.state.session.userId] = 0; A.save(); }

    const other = G.user(r.publisherId === S.state.session.userId ? r.selectedProviderId : r.publisherId);
    const iAmPublisher = r.publisherId === S.state.session.userId;
    const grant = S.state.grants.find(g => g.petId === r.petId && g.requestId === r.id && g.granteeId === r.selectedProviderId && !g.revokedAt);
    const pet = G.pet(r.petId);
    const blocked = G.isBlocked(r.publisherId, r.selectedProviderId);
    const canSeeHealth = iAmPublisher || A.Gate.canSeeHealth(r.petId, r.id);

    return {
      title: other.nickname,
      html: `${A.nav(other.nickname, { act: `<button data-act="chatMore" data-req="${r.id}" data-user="${other.id}" aria-label="更多">${I.more}</button>` })}

      ${summaryCard(r, true)}

      <div class="card" style="margin-top:10px">
        <div class="between">
          <b style="font-size:13px;color:#4E3A2B">${iAmPublisher ? '分享给接单方' : '详细地址'}</b>
          ${r.addressSharedAt ? `<span class="tag mint">已分享</span>` : `<span class="tag">未分享</span>`}
        </div>
        ${r.addressSharedAt
          ? `<p style="margin-top:8px;font-size:13.5px;line-height:1.6;color:#4A3728">${esc(r.address)}</p>
             <div class="form-note" style="margin-top:6px">仅本单接单方可见 · ${esc(r.addressSharedAt)} 分享</div>`
          : iAmPublisher
            ? `<p class="form-note" style="margin-top:8px">默认不发送。确认后仅本单接单方可见，公开页仍只显示模糊区域。</p>
               <button class="btn btn-ghost btn-sm btn-block" style="margin-top:10px" data-act="shareAddress" data-req="${r.id}">分享详细地址</button>`
            : `<p class="form-note" style="margin-top:8px">发布方尚未分享详细地址。平台不会自动发送，可在对话中协商。</p>`}
      </div>

      <div class="card" style="margin-top:10px">
        <div class="between">
          <b style="font-size:13px;color:#4E3A2B">健康摘要</b>
          <span class="tag ${grant ? 'mint' : ''}">${grant ? '已授权' : I.lock + ' 未授权'}</span>
        </div>
        ${iAmPublisher
          ? (grant
            ? `<dl style="margin:8px 0 0">
                 <div class="kv" style="padding:6px 0"><dt>过敏</dt><dd style="text-align:left;max-width:68%">${esc(pet.health.allergy || '无记录')}</dd></div>
                 <div class="kv" style="padding:6px 0"><dt>病史</dt><dd style="text-align:left;max-width:68%">${esc(pet.health.history || '无记录')}</dd></div>
                 <div class="kv" style="padding:6px 0"><dt>用药</dt><dd style="text-align:left;max-width:68%">${pet.health.meds.length ? esc(pet.health.meds.map(m => m.name + ' ' + (m.dose || '')).join('、')) : '无记录'}</dd></div>
               </dl>
               <div class="form-note" style="margin-top:6px">仅本单接单方可读 · 完成或取消后 24 小时失效</div>
               <button class="btn-text" style="margin-top:8px" data-act="revokeGrantInline" data-req="${r.id}">撤销授权</button>`
            : `<p class="form-note" style="margin-top:8px">默认不公开。开放后对方只能看到过敏史、病史与用药，看不到其他档案内容。</p>
               <button class="btn btn-ghost btn-sm btn-block" style="margin-top:10px" data-act="grantHealth" data-req="${r.id}">开放健康摘要</button>`)
          : (canSeeHealth
            ? `<dl style="margin:8px 0 0">
                 <div class="kv" style="padding:6px 0"><dt>过敏</dt><dd style="text-align:left;max-width:68%">${esc(pet.health.allergy || '无记录')}</dd></div>
                 <div class="kv" style="padding:6px 0"><dt>病史</dt><dd style="text-align:left;max-width:68%">${esc(pet.health.history || '无记录')}</dd></div>
                 <div class="kv" style="padding:6px 0"><dt>用药</dt><dd style="text-align:left;max-width:68%">${pet.health.meds.length ? esc(pet.health.meds.map(m => m.name + ' ' + (m.dose || '')).join('、')) : '无记录'}</dd></div>
               </dl>`
            : `<p class="form-note" style="margin-top:8px">发布方未授权健康资料，你无法读取。可请对方在会话内主动说明。</p>`)}
      </div>

      ${blocked ? `<div class="notice warn" style="margin-top:10px">${I.info}<span>你们之间存在黑名单关系。已确认订单内仍可沟通必要履约信息，但不能发起新申请。</span></div>` : ''}

      <div class="sec tight"><b>对话</b><span>${iAmPublisher ? '你是发布方' : '你是接单方'}</span></div>
      <div id="msgs">
        ${conv.messages.map(m => {
          if (m.type === 'sys') return `<div class="msg sys"><div class="bub">${esc(m.text)}</div></div>`;
          const mine = m.from === S.state.session.userId;
          return `<div class="msg ${mine ? 'me' : ''}">
            ${A.avatar(G.user(m.from), 's')}
            <div class="bub">${m.type === 'image'
              ? `<div style="width:150px;height:110px;border-radius:10px;overflow:hidden;background:#EFE1CE"><img src="assets/pet_buding.png" style="width:100%;height:100%;object-fit:cover" alt=""></div>`
              : esc(m.text)}<div class="t" style="text-align:${mine ? 'right' : 'left'};color:${mine ? 'rgba(255,247,238,.65)' : 'var(--faint)'}">${esc(A.fmtTime(m.at))}</div></div>
          </div>`;
        }).join('')}
      </div>
      <div style="height:8px"></div>`,
      dock: `<div class="composer" style="position:static;padding:0;background:none;border:0;flex:1">
        <input id="msg" placeholder="发消息，可自愿交换联系方式" maxlength="1000">
        <button class="send" data-act="sendMsg" data-req="${r.id}" aria-label="发送">${I.arrow}</button>
      </div>`,
      mount() {
        const el = document.getElementById('msgs');
        if (el) el.scrollIntoView({ block: 'end' });
        const input = document.getElementById('msg');
        if (input) input.addEventListener('keydown', e => { if (e.key === 'Enter') { e.preventDefault(); A.Actions.sendMsg({ req: r.id }); } });
      }
    };
  }, { noTab: true });

  A.action('sendMsg', d => {
    const r = G.req(d.req);
    const conv = G.convOf(r.id);
    const input = document.getElementById('msg');
    const text = input.value.trim();
    if (!text) return;
    conv.messages.push({ id: A.uid('g'), from: S.state.session.userId, type: 'text', text, at: A.Clock.label() });
    A.save(); A.render();
    const el = document.getElementById('msgs');
    if (el) el.scrollIntoView({ block: 'end' });
  });

  A.action('chatMore', d => {
    A.openSheet(`<h2>会话设置</h2>
      <div class="list" style="margin-top:14px">
        <button class="row" data-act="go" data-to="/order/${d.req}"><span class="rl"><b>查看订单详情</b></span>${I.chev}</button>
        <button class="row" data-act="go" data-to="/report/new?target=message&id=${d.req}&user=${d.user}"><span class="rl"><b>举报骚扰</b></span>${I.chev}</button>
        <button class="row danger" data-act="blockFromChat" data-user="${d.user}"><span class="rl"><b>加入黑名单</b></span>${I.chev}</button>
      </div>
      <button class="cta" data-act="closeSheet" style="background:none;color:var(--ink-2);box-shadow:inset 0 0 0 1px rgba(122,88,58,.14)">取消</button>`);
  });

  A.action('blockFromChat', async d => {
    A.closeSheet();
    const u = G.user(d.user);
    const ok = await A.confirmSheet({
      title: '拉黑 ' + u.nickname + '？',
      body: '双方主页与社区内容互不可见，也不能再向对方的需求提交申请。已确认订单仍可沟通必要履约信息。',
      confirmText: '拉黑', danger: true
    });
    if (!ok) return;
    if (!S.state.blocks.some(b => b.by === S.state.session.userId && b.target === d.user)) {
      S.state.blocks.push({ by: S.state.session.userId, target: d.user, at: A.Clock.label() });
    }
    A.save(); A.render(); toast('已加入黑名单');
  });

  A.action('shareAddress', async d => {
    const r = G.req(d.req);
    const who = G.user(r.selectedProviderId);
    const ok = await A.confirmSheet({
      title: '把详细地址发给 ' + who.nickname + '？',
      body: `${esc(r.address)}<br><br>仅本单接单方可见，公开页仍显示「${esc(r.areaText)}」。`,
      confirmText: '确认分享'
    });
    if (!ok) return;
    r.addressSharedAt = A.Clock.label();
    const conv = G.convOf(r.id);
    if (conv) conv.messages.push({ id: A.uid('g'), from: 'sys', type: 'sys', text: '地址已由发布方分享给你，仅本单可见。', at: A.Clock.label() });
    S.state.notifications.unshift({
      id: A.uid('n'), to: r.selectedProviderId, type: 'request', kind: 'address',
      title: '发布方分享了详细地址', body: `${A.fmtDate(r.date)} ${r.start} ${r.type}`,
      target: '/order/' + r.id + '/chat', entityId: r.id, createdAt: A.Clock.label(), read: false, snapshot: null
    });
    A.save(); A.render(); toast('地址已分享，仅本单可见');
  });

  A.action('grantHealth', async d => {
    const r = G.req(d.req);
    const pet = G.pet(r.petId);
    const ok = await A.confirmSheet({
      title: '开放健康摘要？',
      body: `向 ${esc(G.user(r.selectedProviderId).nickname)} 开放「${esc(pet.name)}」的过敏史、病史与用药。有效期至完成或取消后 24 小时，可随时撤销。`,
      confirmText: '开放'
    });
    if (!ok) return;
    const exp = new Date(A.Clock.now().getTime() + 48 * 3600 * 1000);
    S.state.grants.push({
      id: A.uid('gr'), petId: r.petId, requestId: r.id, granteeId: r.selectedProviderId,
      fields: ['allergy', 'history', 'meds'], grantedAt: A.Clock.label(),
      expiresAt: `${exp.getFullYear()}-${String(exp.getMonth() + 1).padStart(2, '0')}-${String(exp.getDate()).padStart(2, '0')} ${String(exp.getHours()).padStart(2, '0')}:${String(exp.getMinutes()).padStart(2, '0')}`,
      revokedAt: null
    });
    A.save(); A.render(); toast('已开放健康摘要');
  });

  A.action('revokeGrantInline', async d => {
    const r = G.req(d.req);
    const ok = await A.confirmSheet({ title: '撤销健康授权？', body: '对方将立即无法查看健康摘要。', confirmText: '撤销' });
    if (!ok) return;
    const g = S.state.grants.find(x => x.requestId === r.id && !x.revokedAt);
    if (g) g.revokedAt = A.Clock.label();
    A.save(); A.render(); toast('授权已撤销');
  });

  /* ---------------- 履约详情 ---------------- */
  Router.add('/order/:id', ctx => {
    if (!G.loggedIn) return { redirect: '/login?next=' + encodeURIComponent('/order/' + ctx.params.id) };
    const r = G.req(ctx.params.id);
    if (!r) return { html: A.emptyState('订单不存在') };
    if (!isParticipant(r)) return Gate.deny('无法访问该订单', '仅发布方与被选中的接单方可以查看履约详情');
    expireIfNeeded(r);

    const iAmPublisher = r.publisherId === S.state.session.userId;
    const other = G.user(iAmPublisher ? r.selectedProviderId : r.publisherId);
    const pet = G.pet(r.petId);
    const idx = STATE_ORDER.indexOf(r.state);
    const terminal = ['已完成', '已取消', '已失效'].includes(r.state);
    const review = S.state.reviews.find(v => v.requestId === r.id);
    const cancelReq = r.cancelRequest && !r.cancelRequest.agreedAt && !r.cancelRequest.refusedAt ? r.cancelRequest : null;
    const compReq = r.completionRequest && !r.completedAt ? r.completionRequest : null;
    const needMyCancelDecision = cancelReq && cancelReq.by !== S.state.session.userId;
    const needMyCompleteDecision = compReq && compReq.by !== S.state.session.userId;

    // 操作区
    let actions = [];
    if (r.state === '待接单') {
      actions.push(iAmPublisher
        ? `<button class="btn btn-primary" data-act="go" data-to="/request/${r.id}/manage">查看申请</button>`
        : `<button class="btn btn-ghost" disabled>等待发布方选择</button>`);
    } else if (r.state === '已确认') {
      if (cancelReq) {
        actions.push(needMyCancelDecision
          ? `<button class="btn btn-primary" data-act="agreeCancel" data-req="${r.id}">同意取消</button>
             <button class="btn btn-ghost" data-act="refuseCancel" data-req="${r.id}">拒绝</button>`
          : `<button class="btn btn-ghost" disabled>等待对方处理取消请求</button>`);
      } else {
        actions.push(`<button class="btn btn-primary" data-act="startOrder" data-req="${r.id}">标记开始</button>`);
        actions.push(`<button class="btn btn-ghost secondary" data-act="askCancel" data-req="${r.id}">取消</button>`);
      }
    } else if (r.state === '履约中') {
      if (compReq) {
        actions.push(needMyCompleteDecision
          ? `<button class="btn btn-primary" data-act="confirmComplete" data-req="${r.id}">确认完成</button>
             <button class="btn btn-ghost secondary" data-act="disputeComplete" data-req="${r.id}">有异议</button>`
          : `<button class="btn btn-ghost" disabled>已提交完成，等待对方确认</button>`);
      } else if (cancelReq) {
        actions.push(needMyCancelDecision
          ? `<button class="btn btn-primary" data-act="agreeCancel" data-req="${r.id}">同意取消</button>
             <button class="btn btn-ghost" data-act="refuseCancel" data-req="${r.id}">拒绝</button>`
          : `<button class="btn btn-ghost" disabled>等待对方处理取消请求</button>`);
      } else {
        actions.push(`<button class="btn btn-primary" data-act="askComplete" data-req="${r.id}">申请完成</button>`);
        actions.push(`<button class="btn btn-ghost secondary" data-act="askCancel" data-req="${r.id}">取消</button>`);
      }
    } else if (r.state === '已完成' || r.state === '已取消') {
      const canReview = (r.state === '已完成' || (r.state === '已取消' && r.selectedProviderId));
      if (canReview) {
        actions.push(review
          ? `<button class="btn btn-ghost" data-act="go" data-to="/review/${r.id}">查看评价</button>`
          : `<button class="btn btn-primary" data-act="go" data-to="/review/${r.id}">去评价</button>`);
      }
    }

    const timeline = [
      { k: '待接单', label: '已发布', at: r.createdAt },
      { k: '已确认', label: '已确认接单方', at: r.confirmedAt },
      { k: '履约中', label: '服务开始', at: r.startedAt },
      { k: '已完成', label: '服务完成', at: r.completedAt }
    ];

    return {
      title: '订单',
      html: `${A.nav('订单', { act: `<button data-act="orderMore" data-req="${r.id}" aria-label="更多">${I.more}</button>` })}

      <div class="card solid" style="text-align:center;padding:20px 16px">
        <div style="font-size:11px;color:var(--faint);letter-spacing:.6px">当前状态</div>
        <h2 style="margin-top:6px;font-size:22px;font-weight:700;letter-spacing:1px;color:#3F2E22">${esc(stateLabel(r.state))}</h2>
        <p style="margin-top:7px;font-size:11.5px;line-height:1.5;color:var(--dim)">
          ${r.state === '待接单' ? '等待邻居申请，或你可直接选择申请人' :
            r.state === '已确认' ? '双方已确认，可在会话中沟通细节' :
            r.state === '履约中' ? '服务进行中，结束后任一方可申请完成' :
            r.state === '已完成' ? `完成于 ${esc(r.completedAt || '')}` :
            r.state === '已取消' ? '需求已取消，双方可在 7 天内互评' :
            '超过预约开始时间仍无人接单，需求已关闭'}
        </p>
        ${!terminal ? `<div class="steps">
          ${timeline.map((t, i) => `<div class="step ${i <= idx ? 'on' : ''}"><i></i><span>${esc(t.label)}</span></div>`).join('')}
        </div>` : ''}
      </div>

      ${cancelReq ? `<div class="notice warn" style="margin-top:10px">${I.info}<span><b>${cancelReq.by === S.state.session.userId ? '你' : esc(G.user(cancelReq.by).nickname)}发起了取消。</b>
        原因：${esc(cancelReq.reason)}${needMyCancelDecision ? ' · 等待你处理' : ' · 等待对方处理'}</span></div>` : ''}
      ${compReq ? `<div class="notice" style="margin-top:10px">${I.check}<span><b>${compReq.by === S.state.session.userId ? '你' : esc(G.user(compReq.by).nickname)}提交了完成。</b>
        ${needMyCompleteDecision ? '24 小时内无异议将自动完成' : '等待对方确认'}</span></div>` : ''}

      ${summaryCard(r)}

      <div class="sec tight"><b>对方</b></div>
      <div class="card">
        <div class="flex">
          ${A.avatar(other, 'm')}
          <div class="grow" data-act="go" data-to="/user/${other.id}">
            <b style="font-size:13.5px;color:#463323">${esc(other.nickname)}</b>
            <div class="tiny" style="color:var(--faint);margin-top:2px">${esc(iAmPublisher ? '接单方' : '发布方')}</div>
          </div>
          <button class="btn btn-ghost btn-xs" data-act="go" data-to="/order/${r.id}/chat">发消息</button>
        </div>
      </div>

      <div class="sec tight"><b>地址与健康</b></div>
      <div class="card">
        <div class="between"><span style="font-size:13px;color:var(--ink-2)">详细地址</span>
          <span class="tag ${r.addressSharedAt ? 'mint' : ''}">${r.addressSharedAt ? '已分享' : '未分享'}</span></div>
        ${r.addressSharedAt ? `<p style="margin-top:8px;font-size:13px;color:#4A3728">${esc(r.address)}</p>` : ''}
        <div class="between" style="margin-top:12px">
          <span style="font-size:13px;color:var(--ink-2)">健康摘要</span>
          <span class="tag ${A.Gate.canSeeHealth(r.petId, r.id) ? 'mint' : ''}">${A.Gate.canSeeHealth(r.petId, r.id) ? '已授权' : '未授权'}</span>
        </div>
      </div>

      <div class="sec tight"><b>记录</b></div>
      <div class="card">
        ${timeline.filter(t => t.at).map(t => `<div class="kv"><dt>${esc(t.label)}</dt><dd>${esc(t.at)}</dd></div>`).join('') || '<div class="empty-inline">暂无状态记录</div>'}
        ${r.cancelRequest ? `<div class="kv"><dt>取消申请</dt><dd>${esc(G.user(r.cancelRequest.by).nickname)} · ${esc(r.cancelRequest.reason)}</dd></div>` : ''}
        ${r.expiredAt ? `<div class="kv"><dt>失效时间</dt><dd>${esc(r.expiredAt)}</dd></div>` : ''}
      </div>

      <div class="notice" style="margin-top:14px">${I.info}<span>「待确认」为预留状态，当前版本不进入；选择接单方即确认，不设接单人二次确认。</span></div>
      <div style="height:6px"></div>`,
      dock: actions.length ? actions.join('') : ''
    };
  }, { noTab: true });

  /* ---------------- 状态操作 ---------------- */
  A.action('startOrder', async d => {
    const r = G.req(d.req);
    const ok = await A.confirmSheet({ title: '标记服务开始？', body: '双方都会看到状态变为「履约中」。', confirmText: '开始' });
    if (!ok) return;
    r.state = '履约中';
    r.startedAt = A.Clock.label();
    r.startedBy = S.state.session.userId;
    A.save(); A.render(); toast('已标记开始');
  });

  A.action('askCancel', d => {
    const r = G.req(d.req);
    A.openSheet(`<h2>发起取消</h2>
      <p class="sub">需要对方同意后才会取消，当前状态保持不变。</p>
      <div class="field" style="margin-top:14px">
        <label for="creason">取消原因</label>
        <textarea class="ctl" id="creason" maxlength="300" placeholder="说明原因，双方可见（1–300 字）"></textarea>
      </div>
      <button class="cta" data-act="submitCancel" data-req="${r.id}">提交取消请求</button>
      <p class="legal">${r.state === '已确认' ? '已确认后取消需对方同意' : '履约中取消需对方同意，取消后仍可互评'}</p>`);
  });

  A.action('submitCancel', d => {
    const r = G.req(d.req);
    const reason = document.getElementById('creason').value.trim();
    if (reason.length < 1) { toast('请填写取消原因'); return; }
    r.cancelRequest = { by: S.state.session.userId, reason, at: A.Clock.label() };
    const to = r.publisherId === S.state.session.userId ? r.selectedProviderId : r.publisherId;
    S.state.notifications.unshift({
      id: A.uid('n'), to, type: 'request', kind: 'cancel', title: '对方请求取消订单',
      body: `${A.fmtDate(r.date)} ${r.start} ${r.type} · 需你同意`, target: '/order/' + r.id,
      entityId: r.id, createdAt: A.Clock.label(), read: false, snapshot: null
    });
    A.save(); A.closeSheet(); A.render(); toast('取消请求已发送');
  });

  A.action('agreeCancel', async d => {
    const r = G.req(d.req);
    const ok = await A.confirmSheet({
      title: '同意取消？',
      body: '需求将变为已取消，双方可在 7 天内互评；取消评价与服务好评率分开统计。',
      confirmText: '同意取消'
    });
    if (!ok) return;
    r.cancelRequest.agreedBy = S.state.session.userId;
    r.cancelRequest.agreedAt = A.Clock.label();
    r.state = '已取消';
    r.canceledAt = A.Clock.label();
    A.save(); A.render(); toast('订单已取消');
  });

  A.action('refuseCancel', async d => {
    const r = G.req(d.req);
    const ok = await A.confirmSheet({ title: '拒绝这次取消？', body: '拒绝后订单保持当前状态，可继续协商或申请平台介入。', confirmText: '拒绝', danger: true });
    if (!ok) return;
    r.cancelRequest.refusedAt = A.Clock.label();
    r.cancelRequest.refusedBy = S.state.session.userId;
    A.save(); A.render(); toast('已拒绝，订单保持原状态');
  });

  A.action('askComplete', async d => {
    const r = G.req(d.req);
    const ok = await A.confirmSheet({
      title: '提交完成？',
      body: '对方确认后订单完成并开启 7 天互评；24 小时内无异议将自动完成。',
      confirmText: '提交完成'
    });
    if (!ok) return;
    r.completionRequest = { by: S.state.session.userId, at: A.Clock.label() };
    A.save(); A.render(); toast('已提交，等待对方确认');
  });

  A.action('confirmComplete', async d => {
    const r = G.req(d.req);
    const ok = await A.confirmSheet({ title: '确认服务已完成？', body: '确认后进入 7 天互评期。', confirmText: '确认完成' });
    if (!ok) return;
    r.state = '已完成';
    r.completedAt = A.Clock.label();
    A.save(); A.render(); toast('订单已完成，可以评价了');
  });

  A.action('disputeComplete', () => {
    A.openSheet(`<h2>对完成有异议</h2>
      <p class="sub" style="line-height:1.6">订单保持「履约中」，不会自动完成。你可以先与对方沟通，或提交举报由运营处理。</p>
      <button class="cta" data-act="closeSheet">继续沟通</button>
      <button class="cta" data-act="go" data-to="/report/new?target=request" style="margin-top:10px;background:none;color:var(--ink-2);box-shadow:inset 0 0 0 1px rgba(122,88,58,.14)">提交举报</button>`);
  });

  A.action('orderMore', d => {
    const r = G.req(d.req);
    A.openSheet(`<h2>订单</h2>
      <div class="list" style="margin-top:14px">
        <button class="row" data-act="go" data-to="/request/${r.id}"><span class="rl"><b>查看需求公开页</b></span>${I.chev}</button>
        <button class="row" data-act="go" data-to="/report/new?target=request&id=${r.id}"><span class="rl"><b>举报该需求</b></span>${I.chev}</button>
      </div>
      <button class="cta" data-act="closeSheet" style="background:none;color:var(--ink-2);box-shadow:inset 0 0 0 1px rgba(122,88,58,.14)">取消</button>`);
  });
})();
