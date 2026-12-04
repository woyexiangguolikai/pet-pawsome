/* T11 · 双向评价、评价详情、取消后评价、申诉 */
(function () {
  const A = window.App;
  const { Router, G, I, esc, S, go, Gate, toast, stars } = A;
  const UI = window.UI;

  const DIMS = {
    owner: ['守时', '沟通', '照护执行'],
    provider: ['需求描述', '沟通', '现场配合']
  };
  const TAGS = {
    owner: ['守时', '会拍照', '有耐心', '沟通顺畅', '照护细致'],
    provider: ['描述清楚', '沟通顺畅', '配合度高', '宠物友好']
  };

  const deadlineOf = r => {
    const base = r.state === '已完成' ? r.completedAt : r.canceledAt;
    if (!base) return null;
    const d = new Date(base.replace(' ', 'T'));
    d.setDate(d.getDate() + 7);
    return d;
  };
  const canReview = r => {
    const dl = deadlineOf(r);
    return !!dl && A.Clock.now() <= dl && !!r.selectedProviderId && (r.state === '已完成' || r.state === '已取消');
  };
  const fmtDeadline = r => {
    const dl = deadlineOf(r);
    if (!dl) return '—';
    return `${dl.getFullYear()}-${String(dl.getMonth() + 1).padStart(2, '0')}-${String(dl.getDate()).padStart(2, '0')}`;
  };

  Router.add('/review/:id', ctx => {
    if (!G.loggedIn) return { redirect: '/login?next=' + encodeURIComponent('/review/' + ctx.params.id) };
    const r = G.req(ctx.params.id);
    if (!r) return { html: A.emptyState('订单不存在') };
    const uid = S.state.session.userId;
    if (r.publisherId !== uid && r.selectedProviderId !== uid) return Gate.deny('无法查看评价', '评价仅对订单当事人开放');

    const iAmPublisher = r.publisherId === uid;
    const role = iAmPublisher ? 'owner' : 'provider';
    const other = G.user(iAmPublisher ? r.selectedProviderId : r.publisherId);
    const mine = S.state.reviews.find(v => v.requestId === r.id && v.reviewerId === uid);
    const theirs = S.state.reviews.find(v => v.requestId === r.id && v.reviewerId !== uid);
    const open = canReview(r);
    const bothDone = !!mine && !!theirs;
    const isCancelled = r.state === '已取消';

    /* 已提交 → 只读 */
    if (mine) {
      const appeal = S.state.appeals.find(a => a.reviewId === theirs && a.appellantId === uid);
      return {
        title: '评价',
        html: `${A.nav('评价')}
        <div class="card solid" style="text-align:center;padding:22px 16px">
          <div style="font-size:11px;letter-spacing:.6px;color:var(--faint)">${isCancelled ? '取消后评价' : '服务评价'}</div>
          <div style="margin-top:10px;display:flex;justify-content:center">${stars(mine.rating, 21)}</div>
          <h2 style="margin-top:10px;font-size:18px;font-weight:700;color:#3F2E22">${mine.rating.toFixed(1)} 分</h2>
          <p style="margin-top:6px;font-size:11.5px;color:var(--dim)">已提交，不可修改${isCancelled ? ' · 不计入服务好评率' : ''}</p>
        </div>

        <div class="card" style="margin-top:12px">
          <div class="card-head"><b>你的评价</b><span>${esc(mine.createdAt)}</span></div>
          <dl style="margin:0">
            ${Object.entries(mine.dims || {}).map(([k, v]) => `<div class="kv"><dt>${esc(k)}</dt><dd>${stars(v, 12)}</dd></div>`).join('')}
          </dl>
          ${mine.text ? `<p style="margin-top:10px;font-size:13px;line-height:1.65;color:#4A3728">${esc(mine.text)}</p>` : ''}
          ${(mine.tags || []).length ? `<div class="chips" style="margin-top:10px">${mine.tags.map(t => `<span class="chip-s">${esc(t)}</span>`).join('')}</div>` : ''}
        </div>

        <div class="sec tight"><b>${esc(other.nickname)} 的评价</b>
          ${bothDone ? '<span>已公开</span>' : '<span>待对方提交或 7 天后公开</span>'}</div>
        ${bothDone
          ? (theirs.status === 'hidden' || theirs.status === 'removed'
            ? `<div class="card"><div class="notice warn" style="margin:0">${I.shield}<span><b>该评价已被运营${theirs.status === 'removed' ? '删除' : '隐藏'}。</b>${theirs.status === 'hidden' ? '星级保留，文字与标签不再展示，且不计入好评率统计。' : '内容不再展示，好评率按剩余评价重新计算。'}</span></div></div>`
            : `<div class="card">
              <div class="between"><span class="tiny" style="color:var(--faint)">${esc(theirs.createdAt)}</span>${stars(theirs.rating, 12)}</div>
              <dl style="margin:8px 0 0">${Object.entries(theirs.dims || {}).map(([k, v]) => `<div class="kv"><dt>${esc(k)}</dt><dd>${stars(v, 12)}</dd></div>`).join('')}</dl>
              ${theirs.text ? `<p style="margin-top:10px;font-size:13px;line-height:1.65;color:#4A3728">${esc(theirs.text)}</p>` : ''}
              <div style="margin-top:12px;padding-top:12px;border-top:1px solid rgba(122,88,58,.07)">
                ${theirs.status === 'appealed'
                  ? `<div class="flex" style="gap:6px;font-size:11.5px;color:#B2552F">${I.info}<span>该评价申诉处理中，暂不隐藏</span></div>`
                  : `<button class="btn-text" data-act="go" data-to="/review/${r.id}/appeal">对这条评价申诉</button>`}
              </div>
            </div>`)
          : `<div class="card"><div class="empty-inline" style="padding:16px 4px">双方都提交后同时公开，避免先评影响后评</div></div>`}

        <div class="notice" style="margin-top:14px">${I.info}<span>评价提交后不可修改；提交后 7 天内可申诉，申诉不删除记录。</span></div>
        <div style="height:6px"></div>`
      };
    }

    /* 未提交 */
    if (!open) {
      const dl = deadlineOf(r);
      const expired = dl && A.Clock.now() > dl;
      return {
        title: '评价',
        html: `${A.nav('评价')}
        <div class="empty" style="padding-top:60px">
          <b>${r.state === '已失效' || r.state === '待接单' || r.state === '已确认' || r.state === '履约中' ? '还不能评价' : expired ? '评价期已过' : '暂不可评价'}</b>
          <p>${r.state === '待接单' || r.state === '已确认' || r.state === '履约中'
            ? '订单完成或双方同意取消后，才开启 7 天评价期'
            : '评价期 7 天，截止 ' + fmtDeadline(r) + '，已关闭且不可补评'}</p>
          <button class="btn btn-ghost btn-sm" data-act="go" data-to="/order/${r.id}">回到订单</button>
        </div>`
      };
    }

    return {
      title: '评价',
      html: `${A.nav('评价', { act: `<button class="strong" data-act="submitReview" data-req="${r.id}">提交</button>` })}
      <div class="card solid">
        <div class="between">
          <div class="flex">${A.avatar(other, 'm')}
            <div><b style="font-size:14px;color:#463323">${esc(other.nickname)}</b>
              <div class="tiny" style="color:var(--faint);margin-top:2px">${iAmPublisher ? '接单方' : '发布方'} · ${esc(r.type)}</div></div>
          </div>
          <span class="tag ${isCancelled ? '' : 'mint'}">${isCancelled ? '取消后评价' : '完成单'}</span>
        </div>
        <div class="kv" style="margin-top:6px;padding-bottom:0"><dt>服务</dt><dd>${esc(A.fmtDate(r.date))} ${esc(r.start)}–${esc(r.end)}</dd></div>
      </div>

      <form data-submit="review" data-req="${r.id}" data-role="${role}" novalidate style="margin-top:14px">
        <div class="card solid" style="padding:6px 16px 12px">
          ${DIMS[role].map((d, i) => `<div class="dimrow ${i === 0 ? '' : ''}">
            <span>${esc(d)}</span>
            <div class="starpick" data-dim="${esc(d)}" data-value="0">
              ${[1, 2, 3, 4, 5].map(n => `<button type="button" data-v="${n}" aria-label="${n} 星">${I.star(false)}</button>`).join('')}
            </div>
          </div>`).join('')}
        </div>

        <div class="sec tight"><b>标签</b><span>最多 3 个</span></div>
        <div class="chips" data-tags>
          ${TAGS[role].map(t => `<button type="button" class="chip-s" data-tag="${esc(t)}">${esc(t)}</button>`).join('')}
        </div>

        <div class="sec tight"><b>文字</b><span>可选</span></div>
        <textarea class="ctl" name="text" maxlength="500" placeholder="具体说说这次合作（最多 500 字）"></textarea>

        <div class="notice" style="margin-top:14px">${I.info}<span>提交后不可修改。双方都提交或 7 天后，评价才会向对方公开。${isCancelled ? '取消后评价单独统计，不计入服务好评率。' : ''}</span></div>
        <button class="btn btn-primary btn-block" style="margin-top:16px" type="submit">提交评价</button>
        <div style="height:8px"></div>
      </form>`,
      mount() {
        const form = document.querySelector('form[data-submit="review"]');
        form.querySelectorAll('.starpick').forEach(sp => {
          sp.querySelectorAll('button').forEach(btn => btn.addEventListener('click', () => {
            const v = Number(btn.dataset.v);
            sp.dataset.value = v;
            sp.querySelectorAll('button').forEach((b, i) => {
              b.innerHTML = i < v ? I.star(true) : I.star(false);
              b.style.color = i < v ? '#E8A24B' : 'var(--faint)';
            });
          }));
        });
        form.querySelectorAll('[data-tag]').forEach(t => t.addEventListener('click', () => {
          const on = form.querySelectorAll('[data-tag].on');
          if (!t.classList.contains('on') && on.length >= 3) { toast('最多选 3 个标签'); return; }
          t.classList.toggle('on');
        }));
      }
    };
  }, { noTab: true });

  A.action('submitReview', (d) => {
    const form = document.querySelector('form[data-submit="review"]');
    if (form) form.requestSubmit();
    else A.Actions['submit:review'](new FormData(), form);
  });

  A.action('submit:review', (fd, form) => {
    const r = G.req(form.dataset.req);
    const role = form.dataset.role;
    const dims = {};
    form.querySelectorAll('.starpick').forEach(sp => {
      const v = Number(sp.dataset.value);
      if (v > 0) dims[sp.dataset.dim] = v;
    });
    if (!Object.keys(dims).length) { toast('至少给一个维度打分'); return; }
    const all = Object.values(dims);
    const rating = Math.round((all.reduce((a, b) => a + b, 0) / all.length) * 10) / 10;
    const tags = [...form.querySelectorAll('[data-tag].on')].map(x => x.dataset.tag).slice(0, 3);
    const text = String(fd.get('text') || '').trim();
    const uid = S.state.session.userId;
    const revieweeId = r.publisherId === uid ? r.selectedProviderId : r.publisherId;

    if (S.state.reviews.some(v => v.requestId === r.id && v.reviewerId === uid)) { toast('你已经评价过这单'); return; }

    S.state.reviews.push({
      id: A.uid('rv'), requestId: r.id, reviewerId: uid, revieweeId, role,
      dims, rating, text, tags, createdAt: A.Clock.label(),
      outcome: r.state === '已取消' ? 'cancelled' : 'completed',
      status: 'active'
    });
    A.save();
    A.render();
    toast('评价已提交，不可修改');
  });

  /* ---------------- 申诉 ---------------- */
  Router.add('/review/:id/appeal', ctx => {
    if (!G.loggedIn) return { redirect: '/login?next=' + encodeURIComponent('/review/' + ctx.params.id + '/appeal') };
    const r = G.req(ctx.params.id);
    if (!r) return { html: A.emptyState('订单不存在') };
    const uid = S.state.session.userId;
    const target = S.state.reviews.find(v => v.requestId === r.id && v.revieweeId === uid);
    if (!target) return Gate.deny('没有可申诉的评价', '只有被评价人可以申诉');
    const exist = S.state.appeals.find(a => a.reviewId === target.id);
    const within = (() => {
      const at = new Date(target.createdAt.replace(' ', 'T'));
      at.setDate(at.getDate() + 7);
      return A.Clock.now() <= at;
    })();

    if (exist) {
      const stText = { submitted: '已提交，等待处理', processing: '处理中', resolved: '已处理', rejected: '未通过' };
      return {
        title: '申诉',
        html: `${A.nav('评价申诉')}
        <div class="card solid">
          <div class="between"><b style="font-size:14px;color:#463323">申诉状态</b><span class="tag apr">${stText[exist.status] || exist.status}</span></div>
          <div class="kv" style="margin-top:10px"><dt>提交时间</dt><dd>${esc(exist.createdAt)}</dd></div>
          <div class="kv"><dt>理由</dt><dd style="text-align:left;max-width:64%">${esc(exist.reason)}</dd></div>
          ${exist.decision ? `<div class="kv"><dt>处理结果</dt><dd style="text-align:left;max-width:64%">${esc(exist.decision)}</dd></div>` : ''}
          ${exist.note ? `<div class="kv"><dt>处理说明</dt><dd style="text-align:left;max-width:64%">${esc(exist.note)}</dd></div>` : ''}
          ${exist.resolvedAt ? `<div class="kv"><dt>处理时间</dt><dd>${esc(exist.resolvedAt)}</dd></div>` : ''}
        </div>
        <div class="notice" style="margin-top:12px">${I.info}<span>申诉不删除评价记录；运营可隐藏违规内容或维持原评价。</span></div>
        <button class="btn btn-ghost btn-block" style="margin-top:14px" data-act="go" data-to="/order/${r.id}">回到订单</button>`
      };
    }

    if (!within) {
      return {
        title: '申诉',
        html: `${A.nav('评价申诉')}<div class="empty" style="padding-top:60px"><b>申诉期已过</b><p>评价提交后 7 天内可申诉</p>
        <button class="btn btn-ghost btn-sm" data-act="go" data-to="/order/${r.id}">回到订单</button></div>`
      };
    }

    return {
      title: '评价申诉',
      html: `${A.nav('评价申诉')}
      <div class="card solid" style="margin-top:4px">
        <div class="between"><span class="tiny" style="color:var(--faint)">被申诉评价</span>${stars(target.rating, 12)}</div>
        <p style="margin-top:8px;font-size:12.5px;line-height:1.6;color:var(--ink-2)">${esc(target.text || '（无文字）')}</p>
      </div>
      <form data-submit="appeal" data-review="${target.id}" data-req="${r.id}" novalidate style="margin-top:14px">
        <div class="field">
          <label for="reason">申诉理由</label>
          <textarea class="ctl" id="reason" name="reason" maxlength="300" placeholder="说明与事实不符的地方（1–300 字）"></textarea>
        </div>
        <div class="notice">${I.info}<span>申诉由运营复核，通常 3 个工作日内给出结果。处理期间评价仍展示并标注处理中。</span></div>
        <button class="btn btn-primary btn-block" style="margin-top:16px" type="submit">提交申诉</button>
      </form>`
    };
  }, { noTab: true });

  A.action('submit:appeal', (fd, form) => {
    const reason = String(fd.get('reason') || '').trim();
    if (reason.length < 1) { toast('请填写申诉理由'); return; }
    const reviewId = form.dataset.review;
    S.state.appeals.push({
      id: A.uid('ap'), reviewId, appellantId: S.state.session.userId, reason,
      evidence: [], status: 'submitted', handler: null, decision: null,
      createdAt: A.Clock.label(), reportId: null
    });
    const rv = S.state.reviews.find(v => v.id === reviewId);
    if (rv) rv.status = 'appealed';
    A.save();
    go('/review/' + form.dataset.req + '/appeal', true);
    toast('申诉已提交');
  });
})();
