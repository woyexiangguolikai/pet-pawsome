/* T12 · 消息中心：通知分类、会话列表、通知详情与已读 */
(function () {
  const A = window.App;
  const { Router, G, I, esc, S, go, toast } = A;

  const TYPE = {
    request: { label: '需求', icon: `<svg width="17" height="17" viewBox="0 0 24 24" fill="none"><path d="M4.5 7.5h15v11a2 2 0 01-2 2h-11a2 2 0 01-2-2v-11z" stroke="currentColor" stroke-width="1.6"/><path d="M8 7.5V6a4 4 0 018 0v1.5" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"/></svg>`, bg: 'rgba(201,105,47,.1)', fg: '#AD5334' },
    interaction: { label: '互动', icon: `<svg width="17" height="17" viewBox="0 0 24 24" fill="none"><path d="M4.6 6.6c0-1.1.9-2 2-2h10.8c1.1 0 2 .9 2 2v7.2c0 1.1-.9 2-2 2H9.4L5.9 19c-.6.5-1.3 0-1.3-.7V6.6z" stroke="currentColor" stroke-width="1.6" stroke-linejoin="round"/></svg>`, bg: 'rgba(63,107,85,.1)', fg: '#3F6B55' },
    system: { label: '系统', icon: `<svg width="17" height="17" viewBox="0 0 24 24" fill="none"><path d="M6.4 10.2a5.6 5.6 0 1111.2 0c0 3.4.9 4.6 1.6 5.4.4.5 0 1.2-.6 1.2H5.4c-.7 0-1-.7-.6-1.2.7-.8 1.6-2 1.6-5.4z" stroke="currentColor" stroke-width="1.6" stroke-linejoin="round"/><path d="M10.2 19.4a2 2 0 003.6 0" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"/></svg>`, bg: 'rgba(65,99,127,.1)', fg: '#41637F' }
  };

  const mine = () => S.state.notifications.filter(n => n.to === S.state.session.userId);

  Router.add('/messages', ctx => {
    if (!G.loggedIn) return { redirect: '/login?next=' + encodeURIComponent('/messages') };
    const tab = ctx.query.tab === 'chat' ? 'chat' : 'notice';
    const kind = ctx.query.kind || 'all';
    let list = mine();
    if (kind !== 'all') list = list.filter(n => n.type === kind);
    list = [...list].sort((a, b) => b.createdAt.localeCompare(a.createdAt));
    const convs = S.state.convs.filter(c => c.participants.includes(S.state.session.userId));

    return {
      title: '消息',
      html: `
      ${A.nav('消息', { act: `<button data-act="readAll">全部已读</button>` })}

      <div class="seg plain" style="margin:2px 0 12px">
        <button class="${tab === 'notice' ? 'on' : ''}" data-act="go" data-to="/messages">通知</button>
        <button class="${tab === 'chat' ? 'on' : ''}" data-act="go" data-to="/messages?tab=chat">会话${convs.filter(c => (c.unread && c.unread[S.state.session.userId]) > 0).length ? ' ' + convs.filter(c => (c.unread && c.unread[S.state.session.userId]) > 0).length : ''}</button>
      </div>

      ${tab === 'notice' ? `
        <div class="chips" style="margin-bottom:12px">
          ${[['all', '全部'], ['request', '需求'], ['interaction', '互动'], ['system', '系统']].map(([k, l]) =>
            `<button class="chip-s ${kind === k ? 'on' : ''}" data-act="go" data-to="/messages?kind=${k}">${l}</button>`).join('')}
        </div>
        ${list.length ? `<div class="list">${list.map(n => {
          const t = TYPE[n.type] || TYPE.system;
          return `<button class="row" data-act="openNotice" data-id="${n.id}">
            <span class="row-ico" style="background:${t.bg};color:${t.fg}">${t.icon}</span>
            <span class="rl"><b>${esc(n.title)}${n.read ? '' : ' ·'}</b><small>${esc(n.body)}</small></span>
            <span class="rv" style="flex-direction:column;align-items:flex-end;gap:4px">
              <span class="tiny" style="color:var(--faint)">${esc(A.relTime(n.createdAt))}</span>
              ${n.read ? '' : '<span class="dot" style="background:#C9563A"></span>'}
            </span>
          </button>`;
        }).join('')}</div>` : A.emptyState('没有通知', '订单与互动提醒会出现在这里')}
      ` : `
        ${convs.length ? `<div class="list">${convs.map(c => {
          const r = G.req(c.requestId);
          const other = G.user(c.participants.find(p => p !== S.state.session.userId));
          const last = c.messages[c.messages.length - 1];
          const unread = (c.unread && c.unread[S.state.session.userId]) || 0;
          return `<button class="row" data-act="go" data-to="/order/${c.requestId}/chat">
            ${A.avatar(other, 'm')}
            <span class="rl"><b>${esc(other.nickname)} · ${esc(r ? r.type : '需求')}</b>
              <small>${esc(last ? (last.type === 'sys' ? last.text : (last.type === 'image' ? '[图片]' : last.text)) : '还没有消息')}</small></span>
            <span class="rv" style="flex-direction:column;align-items:flex-end;gap:4px">
              <span class="tiny" style="color:var(--faint)">${last ? esc(A.fmtTime(last.at)) : ''}</span>
              ${unread ? `<span class="dot" style="background:#C9563A"></span>` : ''}
            </span>
          </button>`;
        }).join('')}</div>` : A.emptyState('还没有会话', '订单确认后会建立临时会话')}
      `}
      <div class="notice" style="margin-top:14px">${I.info}<span>未授权订阅消息时，通知仍会送达站内消息中心。</span></div>
      <div style="height:6px"></div>`
    };
  }, { noTab: true });

  A.action('readAll', () => {
    mine().forEach(n => { n.read = true; });
    A.save(); A.render(); toast('已全部标记为已读');
  });

  A.action('openNotice', d => {
    const n = S.state.notifications.find(x => x.id === d.id);
    if (n) { n.read = true; A.save(); }
    go('/notification/' + d.id);
  });

  /* ---------------- 通知详情：读最新状态 ---------------- */
  function accessOf(target) {
    const m = target.match(/^\/(order|review)\/([\w.]+)/);
    if (m) {
      const r = G.req(m[2]);
      if (!r) return { ok: false, why: '关联的订单已不存在' };
      const uid = S.state.session.userId;
      if (r.publisherId !== uid && r.selectedProviderId !== uid) return { ok: false, why: '该订单仅对当事人开放' };
      return { ok: true };
    }
    const rm = target.match(/^\/request\/([\w.]+)\/manage/);
    if (rm) {
      const r = G.req(rm[1]);
      if (!r) return { ok: false, why: '需求已不存在' };
      if (r.publisherId !== S.state.session.userId) return { ok: false, why: '申请人名单仅发布方可见' };
      return { ok: true };
    }
    const pm = target.match(/^\/pet\/([\w.]+)/);
    if (pm) {
      const p = G.pet(pm[1]);
      if (!p) return { ok: false, why: '档案已不存在' };
      if (p.ownerId !== S.state.session.userId) return { ok: false, why: '仅档案主人可查看' };
      return { ok: true };
    }
    return { ok: true };
  }

  function liveStateOf(n) {
    if (n.type === 'request') {
      const r = G.req(n.entityId);
      if (!r) return null;
      const apps = G.appsOf(r.id).length;
      return {
        label: r.state,
        lines: [
          ['当前状态', r.state],
          ['申请人', apps + ' 人'],
          ['时间', `${A.fmtDate(r.date)} ${r.start}–${r.end}`]
        ]
      };
    }
    if (n.type === 'system' && n.kind === 'reminder') {
      const p = G.pet(n.entityId);
      if (!p) return null;
      return {
        label: '计划',
        lines: [
          ['下次驱虫', p.health.nextDeworm ? A.fmtDateFull(p.health.nextDeworm) : '未设置'],
          ['订阅', p.reminders.deworm ? '已授权' : (p.reminders.denied ? '已拒绝 · 仅站内提醒' : '未授权')],
          ['通道', p.reminders.deworm ? '站内 + 订阅消息' : '仅站内']
        ]
      };
    }
    if (n.type === 'interaction') {
      const p = G.post(n.entityId);
      if (!p) return null;
      return {
        label: '内容',
        lines: [
          ['帖子', p.title || p.text.slice(0, 10)],
          ['互动', p.likes + ' 赞 · ' + p.comments + ' 评论'],
          ['状态', p.status === 'published' ? '公开' : p.status === 'deleted' ? '已删除' : '不可见']
        ]
      };
    }
    return null;
  }

  Router.add('/notification/:id', ctx => {
    if (!G.loggedIn) return { redirect: '/login?next=' + encodeURIComponent('/notification/' + ctx.params.id) };
    const n = S.state.notifications.find(x => x.id === ctx.params.id);
    if (!n) return { html: A.emptyState('通知不存在') };
    if (n.to !== S.state.session.userId) return A.Gate.deny('无法查看该通知', '通知仅对接收人可见');
    n.read = true; A.save();

    const t = TYPE[n.type] || TYPE.system;
    const live = liveStateOf(n);
    const access = accessOf(n.target || '/home');

    return {
      title: '通知',
      html: `${A.nav('通知')}
      <div class="card solid">
        <div class="flex">
          <span class="row-ico" style="background:${t.bg};color:${t.fg};width:38px;height:38px">${t.icon}</span>
          <div class="grow">
            <span class="tag">${t.label}</span>
            <h2 style="margin-top:6px;font-size:16px;font-weight:650;line-height:1.45;color:#3F2E22">${esc(n.title)}</h2>
            <div class="tiny" style="margin-top:5px;color:var(--faint)">${esc(n.createdAt)}</div>
          </div>
        </div>
        <p style="margin-top:12px;font-size:13px;line-height:1.7;color:var(--ink-2)">${esc(n.body)}</p>
      </div>

      ${live ? `<div class="sec tight"><b>最新状态</b><span>直接读取业务数据</span></div>
      <div class="card">
        <dl style="margin:0">
          ${live.lines.map(([k, v]) => `<div class="kv"><dt>${esc(k)}</dt><dd>${esc(v)}</dd></div>`).join('')}
        </dl>
        ${n.snapshot ? `<div class="form-note" style="margin-top:8px">通知中的文字是发送时的摘要，以本页实时状态为准。</div>` : ''}
      </div>` : ''}

      ${access.ok
        ? `<button class="btn btn-primary btn-block" style="margin-top:16px" data-act="go" data-to="${esc(n.target || '/home')}">${n.type === 'request' ? '前往处理' : '查看详情'}</button>`
        : `<div class="state-err" style="margin-top:14px"><b>${esc(access.why)}</b>
             <p>可返回消息中心，或联系对方确认权限</p>
             <button class="btn btn-ghost btn-sm" data-act="go" data-to="/messages">返回消息</button></div>`}
      <button class="btn btn-quiet btn-block" style="margin-top:10px" data-act="go" data-to="/messages">回到消息中心</button>
      <div style="height:6px"></div>`
    };
  }, { noTab: true });
})();
