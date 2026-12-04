/* T06 · 服务大厅、需求详情、发布表单（遛狗／上门喂食两种变体） */
(function () {
  const A = window.App;
  const { Router, G, I, esc, S, go, Gate, toast, money } = A;
  const UI = window.UI;

  const DISTRICTS = ['青秀区', '兴宁区', '江南区', '西乡塘区', '良庆区', '邕宁区', '武鸣区'];

  const typeKey = t => t === '遛狗' ? 'dog' : 'feed';

  /* ---------------- 服务大厅 ---------------- */
  Router.add('/services', ctx => {
    const type = ctx.query.type || 'all';
    const area = ctx.query.area || 'all';
    const when = ctx.query.when || 'all';
    const fail = ctx.query.fail === '1';

    let list = S.state.requests.filter(r => r.state === '待接单');
    if (type === 'dog') list = list.filter(r => r.type === '遛狗');
    if (type === 'feed') list = list.filter(r => r.type === '上门喂食');
    if (area !== 'all') list = list.filter(r => r.district === area);
    if (when === 'today') list = list.filter(r => r.date === A.Clock.today());
    if (when === 'tomorrow') {
      const d = new Date(A.Clock.now().getTime() + 86400000);
      const iso = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
      list = list.filter(r => r.date === iso);
    }
    list = [...list].sort((a, b) => (a.date + a.start).localeCompare(b.date + b.start));

    const q = (over) => {
      const o = { type, area, when, ...over };
      const parts = Object.entries(o).filter(([k, v]) => v && v !== 'all').map(([k, v]) => k + '=' + encodeURIComponent(v));
      return '/services' + (parts.length ? '?' + parts.join('&') : '');
    };

    return {
      title: '服务',
      html: `
      <div class="topbar"><span style="font-size:17px;font-weight:700;letter-spacing:.5px;color:#3F2E22">服务</span>
        <button class="iconbtn" data-act="newRequest" aria-label="发布需求" style="margin-right:-6px">
          <svg width="21" height="21" viewBox="0 0 24 24" fill="none"><path d="M12 5.5v13M5.5 12h13" stroke="currentColor" stroke-width="1.9" stroke-linecap="round"/></svg>
        </button>
      </div>

      <div class="chips" style="margin:2px 0 10px">
        <button class="chip-s ${type === 'all' ? 'on' : ''}" data-act="go" data-to="${q({ type: 'all' })}">全部</button>
        <button class="chip-s ${type === 'dog' ? 'on' : ''}" data-act="go" data-to="${q({ type: 'dog' })}">遛狗</button>
        <button class="chip-s ${type === 'feed' ? 'on' : ''}" data-act="go" data-to="${q({ type: 'feed' })}">上门喂食</button>
      </div>

      <div class="between" style="margin-bottom:12px">
        <div class="seg" style="flex:1;max-width:190px">
          <button class="${when === 'all' ? 'on' : ''}" data-act="go" data-to="${q({ when: 'all' })}">全部</button>
          <button class="${when === 'today' ? 'on' : ''}" data-act="go" data-to="${q({ when: 'today' })}">今天</button>
          <button class="${when === 'tomorrow' ? 'on' : ''}" data-act="go" data-to="${q({ when: 'tomorrow' })}">明天</button>
        </div>
        <button class="chip-s ${area !== 'all' ? 'on' : ''}" data-act="pickArea">
          ${area === 'all' ? '全部区域' : esc(area)}${I.chev}
        </button>
      </div>

      ${fail ? A.errorState('需求加载失败') : ''}
      ${!fail && !list.length ? A.emptyState('这个条件下还没有需求', '换个类型或区域试试', `<button class="btn btn-ghost btn-sm" data-act="go" data-to="/services">清除筛选</button>`) : ''}
      ${!fail ? list.map(r => UI.reqCard(r)).join('') : ''}
      <div style="height:6px"></div>`
    };
  }, { tab: 'services' });

  A.action('pickArea', () => {
    const cur = Router.parse().query.area || 'all';
    A.openSheet(`<h2>南宁市区域</h2>
      <div class="list" style="margin-top:14px">
        <button class="row" data-act="setArea" data-v="all"><span class="rl"><b>全部区域</b></span><span class="rv">${cur === 'all' ? I.check : ''}</span></button>
        ${DISTRICTS.map(d => `<button class="row" data-act="setArea" data-v="${d}"><span class="rl"><b>${d}</b></span><span class="rv">${cur === d ? I.check : ''}</span></button>`).join('')}
      </div>`);
  });

  A.action('setArea', d => {
    const { path, query } = Router.parse();
    A.closeSheet();
    const q = { ...query, area: d.v };
    const parts = Object.entries(q).filter(([k, v]) => v && v !== 'all').map(([k, v]) => k + '=' + encodeURIComponent(v));
    go(path + (parts.length ? '?' + parts.join('&') : ''));
  });

  A.action('newRequest', () => {
    if (!Gate.require('发布需求')) return;
    go('/request/new');
  });

  /* ---------------- 发布需求 ---------------- */
  function publishBan(uid) {
    const now = A.Clock.now();
    const list = (S.state.sanctions || []).filter(x => x.userId === uid && !x.liftedAt);
    const ban = list.find(x => x.type === 'ban');
    if (ban) return { type: 'ban', item: ban };
    const r = list.find(x => x.type === 'restrict' && x.until && new Date(x.until.replace(' ', 'T')) > now);
    return r ? { type: 'restrict', item: r } : null;
  }

  Router.add('/request/new', ctx => {
    if (!G.loggedIn) return { redirect: '/login?next=' + encodeURIComponent('/request/new') };
    const ban = publishBan(S.state.session.userId);
    if (ban) {
      return {
        title: '发布需求',
        noTab: true,
        html: `${A.nav('发布需求')}
        <div class="empty" style="padding-top:56px">
          <b>${ban.type === 'ban' ? '账号已被封禁' : '限制发布期间不能发布需求'}</b>
          <p style="line-height:1.65">${ban.type === 'restrict' ? '限制发布至 ' + esc(ban.item.until) + '，期满自动恢复。' : '如认为处理有误，可在「设置 · 帮助与反馈」提交申诉。'}</p>
          <p style="margin-top:6px;font-size:12px;color:var(--dim)">理由：${esc(ban.item.reason)}</p>
          <button class="btn btn-ghost btn-sm" data-act="go" data-to="/services">去服务大厅</button>
        </div>`
      };
    }
    const pets = G.myPets();
    if (!pets.length) {
      return {
        html: `${A.nav('发布需求')}
        <div class="empty" style="padding-top:50px"><b>先建一份宠物档案</b><p>发布需求需要关联一只宠物</p>
        <button class="btn btn-primary btn-sm" data-act="go" data-to="/pet/new">新增宠物</button></div>`,
        title: '发布需求'
      };
    }
    const initType = ctx.query.type === '上门喂食' ? '上门喂食' : '遛狗';
    const initPet = ctx.query.pet || pets[0].id;
    const initStart = ctx.query.start || '08:00';
    const tm = new Date(A.Clock.now().getTime() + 86400000);
    const tomorrow = `${tm.getFullYear()}-${String(tm.getMonth() + 1).padStart(2, '0')}-${String(tm.getDate()).padStart(2, '0')}`;

    return {
      title: '发布需求',
      html: `${A.nav('发布需求')}
      <form data-submit="request" novalidate data-type="${esc(initType)}">
        <div class="seg" style="margin:4px 0 16px">
          <button type="button" data-type-pick="遛狗" class="${initType === '遛狗' ? 'on' : ''}">遛狗</button>
          <button type="button" data-type-pick="上门喂食" class="${initType === '上门喂食' ? 'on' : ''}">上门喂食</button>
        </div>

        <div class="sec tight"><b>宠物</b></div>
        <div class="chips">
          ${pets.map(p => `<button type="button" class="chip-s ${p.id === initPet ? 'on' : ''}" data-pet-pick="${p.id}">
            ${p.avatar ? `<img src="${esc(p.avatar)}" style="width:16px;height:16px;border-radius:50%;object-fit:cover" alt="">` : ''}${esc(p.name)}
          </button>`).join('')}
        </div>

        <div class="sec tight"><b>时间</b></div>
        <div class="card solid" style="padding:14px 16px">
          <div class="field">
            <label for="date">服务日期</label>
            <input class="ctl" id="date" name="date" type="date" value="${tomorrow}" min="${A.Clock.today()}">
          </div>
          <div class="field inline" style="margin-bottom:0">
            <label for="start">时段</label>
            <div class="flex" style="gap:6px">
              <input class="ctl" id="start" name="start" type="time" value="${initStart}" style="width:104px">
              <span class="tiny" style="color:var(--faint)">至</span>
              <input class="ctl" id="end" name="end" type="time" value="09:00" style="width:104px">
            </div>
          </div>
        </div>

        <div class="sec tight"><b>位置</b></div>
        <div class="card solid" style="padding:14px 16px">
          <div class="field inline">
            <label for="district">行政区</label>
            <select class="ctl" id="district" name="district" style="width:120px;text-align:left">
              ${DISTRICTS.map(d => `<option value="${d}" ${d === '青秀区' ? 'selected' : ''}>${d}</option>`).join('')}
            </select>
          </div>
          <div class="field" style="margin-top:12px">
            <label for="areaText">模糊区域</label>
            <input class="ctl" id="areaText" name="areaText" value="青秀山北门" placeholder="小区或地标，公开可见">
          </div>
          <div class="field" style="margin-bottom:0">
            <label for="address">详细地址</label>
            <input class="ctl" id="address" name="address" value="青秀区凤岭南路 12 号 3 栋 1802" placeholder="仅对选定的接单方展示">
            <div class="hint">不会公开展示，选中接单方后由你主动分享</div>
          </div>
        </div>

        <div class="sec tight"><b>费用</b></div>
        <div class="card solid" style="padding:14px 16px">
          <div class="field" style="margin-bottom:0">
            <label for="price">单次价格（元）</label>
            <input class="ctl" id="price" name="price" inputmode="decimal" value="45" placeholder="45">
            <div class="hint">平台不收款、不托管资金，费用由双方线下交接</div>
          </div>
        </div>

        <div data-variant="dog">
          <div class="sec tight"><b>遛狗要求</b></div>
          <div class="card solid" style="padding:14px 16px">
            <div class="field inline">
              <label for="dogSize">体型</label>
              <select class="ctl" id="dogSize" name="dogSize" style="width:186px;text-align:left">
                <option>小型犬（10kg 以下）</option>
                <option>中型犬（10–25kg）</option>
                <option selected>大型犬（25kg 以上）</option>
              </select>
            </div>
            <div class="field" style="margin:12px 0 0">
              <label for="leash">牵引与注意事项</label>
              <textarea class="ctl" id="leash" name="leash" maxlength="200" placeholder="例如：遇狗绕行，需要短牵引">需要短牵引，遇狗绕行</textarea>
            </div>
          </div>
        </div>

        <div data-variant="feed">
          <div class="sec tight"><b>喂食要求</b></div>
          <div class="card solid" style="padding:14px 16px">
            <div class="field inline">
              <label for="feedTimes">喂食次数</label>
              <input class="ctl" id="feedTimes" name="feedTimes" value="1 次" style="width:110px">
            </div>
            <div class="field" style="margin-top:12px">
              <label for="portion">份量与食物</label>
              <input class="ctl" id="portion" name="portion" value="湿粮半罐 + 干粮 30g" placeholder="湿粮半罐 + 干粮 30g">
            </div>
            <div class="field" style="margin:12px 0 0">
              <label for="entryNote">入户交接说明</label>
              <input class="ctl" id="entryNote" name="entryNote" value="门口密码锁，确认后单独告知" placeholder="门禁、钥匙、密码交接方式">
              <div class="hint">此内容不对公开展示</div>
            </div>
          </div>
        </div>

        <div class="sec tight"><b>备注</b></div>
        <textarea class="ctl" name="notes" maxlength="500" placeholder="照护说明、性格、禁忌等（最多 500 字）"></textarea>

        <div class="notice" style="margin-top:14px">${I.info}<span>发布即表示你同意：平台仅提供信息撮合，不参与线下交接与费用结算。</span></div>
        <button class="btn btn-primary btn-block" style="margin-top:16px" type="submit">发布需求</button>
        <div style="height:8px"></div>
      </form>`,
      mount() {
        const form = document.querySelector('form[data-submit="request"]');
        const sync = t => {
          form.dataset.type = t;
          form.querySelectorAll('[data-type-pick]').forEach(b => b.classList.toggle('on', b.dataset.typePick === t));
          form.querySelector('[data-variant="dog"]').style.display = t === '遛狗' ? '' : 'none';
          form.querySelector('[data-variant="feed"]').style.display = t === '上门喂食' ? '' : 'none';
        };
        form.querySelectorAll('[data-type-pick]').forEach(b => b.addEventListener('click', () => sync(b.dataset.typePick)));
        form.querySelectorAll('[data-pet-pick]').forEach(b => b.addEventListener('click', () => {
          form.querySelectorAll('[data-pet-pick]').forEach(x => x.classList.toggle('on', x === b));
          form.dataset.petId = b.dataset.petPick;
        }));
        form.dataset.petId = initPet;
        sync(initType);
      }
    };
  }, { noTab: true });

  A.action('submit:request', async (fd, form) => {
    const type = form.dataset.type;
    const petId = form.dataset.petId;
    const date = String(fd.get('date') || '');
    const start = String(fd.get('start') || '');
    const end = String(fd.get('end') || '');
    const district = String(fd.get('district') || '');
    const areaText = String(fd.get('areaText') || '').trim();
    const address = String(fd.get('address') || '').trim();
    const priceRaw = String(fd.get('price') || '').trim();
    const notes = String(fd.get('notes') || '').trim();

    form.querySelectorAll('.err').forEach(e => e.remove());
    form.querySelectorAll('.invalid').forEach(e => e.classList.remove('invalid'));
    const fail = (sel, msg) => {
      const el = form.querySelector(sel);
      if (!el) return;
      el.classList.add('invalid');
      const d = document.createElement('div');
      d.className = 'err';
      d.innerHTML = `${I.info}<span>${esc(msg)}</span>`;
      el.parentNode.appendChild(d);
    };
    let bad = false;

    if (!petId) { toast('请选择一只宠物'); return; }
    if (!date) { fail('#date', '请选择服务日期'); bad = true; }
    else if (date < A.Clock.today()) { fail('#date', '服务日期不能早于今天'); bad = true; }
    if (!start || !end) { fail('#start', '请填写完整时段'); bad = true; }
    else if (start >= end) { fail('#end', '结束时间需晚于开始时间'); bad = true; }

    // 南宁市范围校验
    const inNanning = DISTRICTS.some(d => address.includes(d)) || address.includes('南宁') || address.includes('青秀山') || address.includes('南湖');
    if (!address) { fail('#address', '请填写详细地址'); bad = true; }
    else if (!inNanning) { fail('#address', '仅支持南宁市范围内的服务'); bad = true; }

    const price = Number(priceRaw);
    if (priceRaw === '' || isNaN(price) || price < 0 || price > 5000 || !/^\d+(\.\d{1,2})?$/.test(priceRaw)) {
      fail('#price', '价格需在 0–5000 元，最多两位小数'); bad = true;
    }
    if (bad) { toast('请先修正填写内容'); return; }

    const create = () => {
      const req = {
        id: A.uid('r'), publisherId: S.state.session.userId, petId, type, date, start, end,
        district, areaText: areaText || district, address, price, notes, state: '待接单',
        selectedProviderId: null, addressSharedAt: null, createdAt: A.Clock.label(),
        expiresAt: date + ' ' + start,
        form: type === '遛狗'
          ? { dogSize: String(fd.get('dogSize') || ''), leash: String(fd.get('leash') || ''), feedTimes: '', portion: '', entryNote: '' }
          : { dogSize: '', leash: '', feedTimes: String(fd.get('feedTimes') || ''), portion: String(fd.get('portion') || ''), entryNote: String(fd.get('entryNote') || '') },
        cancelRequest: null, completionRequest: null
      };
      S.state.requests.unshift(req);
      S.state.lastQuick = { id: req.id, petId, at: A.Clock.label() };
      A.save();
      go('/request/' + req.id, true);
      toast('已发布 · 等待邻居申请');
    };

    if (price === 0) {
      const ok = await A.confirmSheet({
        title: '0 元代表无偿服务',
        body: '请在备注中说明，费用仍需双方线下确认。确认发布？',
        confirmText: '确认发布'
      });
      if (!ok) return;
    }
    create();
  });

  /* ---------------- 需求详情（公开视角） ---------------- */
  Router.add('/request/:id', ctx => {
    const r = G.req(ctx.params.id);
    if (!r) return { html: A.emptyState('需求不存在'), title: '需求详情' };
    const pet = G.pet(r.petId);
    const pub = G.user(r.publisherId);
    const mine = G.loggedIn && r.publisherId === S.state.session.userId;
    const chosen = G.loggedIn && r.selectedProviderId === S.state.session.userId;
    const myApp = G.loggedIn ? G.myApp(r.id) : null;
    const petPublic = pet && pet.visibility !== 'private';
    const showAddress = G.loggedIn && (mine || (chosen && r.addressSharedAt));
    const isBlocked = G.loggedIn && G.isBlocked(S.state.session.userId, r.publisherId);

    let dock = '';
    if (r.state === '待接单') {
      if (mine) dock = `<button class="btn btn-primary" data-act="go" data-to="/request/${r.id}/manage">查看申请</button>`;
      else if (isBlocked) dock = `<button class="btn btn-ghost" disabled>无法申请</button>`;
      else if (myApp) dock = `<button class="btn btn-ghost" data-act="go" data-to="/apply/${myApp.id}">已申请 · 查看</button>`;
      else dock = `<button class="btn btn-primary" data-act="go" data-to="/request/${r.id}/apply">申请接单</button>`;
    } else if (mine || chosen) {
      dock = `<button class="btn btn-primary" data-act="go" data-to="/order/${r.id}">查看订单</button>`;
    } else {
      dock = `<button class="btn btn-ghost" disabled>该需求已${esc(r.state.replace('已', ''))}</button>`;
    }

    return {
      title: r.type + ' · ' + A.fmtDate(r.date),
      html: `${A.nav('需求详情')}
      <div class="card solid">
        <div class="between">
          <div class="flex" style="gap:7px">
            <span class="tag apr">${esc(r.type)}</span>
            ${A.statusTag(r.state)}
          </div>
          <span class="price" style="font-size:19px">¥${money(r.price)}<small>/次</small></span>
        </div>
        <h2 style="margin-top:12px;font-size:17px;font-weight:700;letter-spacing:.4px;color:#3F2E22">${esc(A.fmtDate(r.date))} ${esc(A.fmtWeekday(r.date))} · ${esc(r.start)}–${esc(r.end)}</h2>
        <div class="flex" style="margin-top:8px;gap:6px;color:var(--dim);font-size:12.5px">
          ${I.loc}<span>${esc(r.areaText)}</span>
        </div>
        ${petPublic ? `<div class="chips" style="margin-top:12px">
          <span class="chip-s">${I.paw}${esc(pet.name)} · ${esc(pet.breed)} · ${esc(pet.gender)}</span>
          <span class="chip-s">${esc(pet.weight)} kg</span>
        </div>` : ''}
      </div>

      ${r.form.dogSize ? `<div class="sec tight"><b>遛狗要求</b></div>
      <div class="card"><dl style="margin:0">
        <div class="kv"><dt>体型</dt><dd>${esc(r.form.dogSize)}</dd></div>
        ${r.form.leash ? `<div class="kv"><dt>牵引</dt><dd>${esc(r.form.leash)}</dd></div>` : ''}
      </dl></div>` : ''}

      ${r.form.feedTimes ? `<div class="sec tight"><b>喂食要求</b></div>
      <div class="card"><dl style="margin:0">
        <div class="kv"><dt>次数</dt><dd>${esc(r.form.feedTimes)}</dd></div>
        ${r.form.portion ? `<div class="kv"><dt>份量</dt><dd>${esc(r.form.portion)}</dd></div>` : ''}
      </dl></div>` : ''}

      ${r.notes ? `<div class="sec tight"><b>备注</b></div><div class="card"><p style="font-size:13px;line-height:1.65;color:#4A3728">${esc(r.notes)}</p></div>` : ''}

      <div class="sec tight"><b>地址</b></div>
      <div class="card">
        ${showAddress
          ? `<div class="kv" style="padding-top:0"><dt>详细地址</dt><dd>${esc(r.address)}<small>${mine ? '仅你与选定的接单方可见' : '发布方已分享给你'}</small></dd></div>`
          : `<div class="between"><span style="font-size:13px;color:var(--dim)">公开仅显示模糊区域</span>
               <span class="tag">${I.lock} 需选定后分享</span></div>
             <div class="form-note" style="margin-top:8px">详细地址与门禁信息不会公开展示，也不在申请前提供。</div>`}
      </div>

      <div class="sec tight"><b>发布者</b></div>
      <div class="card">
        <div class="flex" data-act="go" data-to="/user/${pub.id}">
          ${A.avatar(pub, 'm')}
          <div class="grow"><b style="font-size:13.5px;color:#4A3728">${esc(pub.nickname)}</b>
            <div class="tiny" style="color:var(--faint);margin-top:2px">${UI.creditOf(pub.id).completed} 单完成 · 好评率 ${UI.creditOf(pub.id).good}</div>
          </div>
          <span class="rv">${I.chev}</span>
        </div>
        <div class="hr"></div>
        <div class="flex" style="gap:6px;font-size:11.5px;color:var(--faint)">${I.info}<span>平台不收款，费用与交接由双方线下协商</span></div>
      </div>
      <div style="height:6px"></div>`,
      dock
    };
  }, { noTab: true });

  /* ---------------- T07 · 申请接单 ---------------- */
  Router.add('/request/:id/apply', ctx => {
    if (!G.loggedIn) return { redirect: '/login?next=' + encodeURIComponent('/request/' + ctx.params.id + '/apply') };
    const r = G.req(ctx.params.id);
    if (!r) return { html: A.emptyState('需求不存在') };
    if (r.publisherId === S.state.session.userId) return Gate.deny('不能申请自己发布的需求', '你的需求会收到其他人的申请');
    if (r.state !== '待接单') return Gate.deny('该需求已' + r.state.replace('已', ''), '当前状态不接受新的申请');
    if (G.isBlocked(S.state.session.userId, r.publisherId)) return Gate.deny('无法申请该需求', '你与发布方之间存在黑名单关系');
    const exist = G.myApp(r.id);
    if (exist) return { redirect: '/apply/' + exist.id };
    const pet = G.pet(r.petId);

    return {
      title: '申请接单',
      html: `${A.nav('申请接单')}
      <div class="card solid">
        <div class="between">
          <div class="flex" style="gap:7px"><span class="tag apr">${esc(r.type)}</span>${A.statusTag(r.state)}</div>
          <span class="price">¥${money(r.price)}<small>/次</small></span>
        </div>
        <div class="kv" style="margin-top:8px"><dt>时间</dt><dd>${esc(A.fmtDate(r.date))} ${esc(r.start)}–${esc(r.end)}</dd></div>
        <div class="kv"><dt>区域</dt><dd>${esc(r.areaText)}</dd></div>
        ${pet && pet.visibility !== 'private' ? `<div class="kv"><dt>宠物</dt><dd>${esc(pet.name)} · ${esc(pet.breed)}</dd></div>` : ''}
      </div>

      <form data-submit="apply" data-request="${r.id}" novalidate style="margin-top:14px">
        <div class="field">
          <label for="msg">意向说明</label>
          <textarea class="ctl" id="msg" name="message" maxlength="300" placeholder="说明你的时间、经验和照护方式（1–300 字）"></textarea>
          <div class="hint"><span id="mcount">0</span>/300</div>
        </div>
        <div class="notice">${I.info}<span>申请只表达意向，发布方选定后才会确认。价格 ¥${money(r.price)}/次 为发布方填写，平台不收款、不参与结算。</span></div>
        <button class="btn btn-primary btn-block" style="margin-top:16px" type="submit">提交申请</button>
      </form>`,
      mount() {
        const t = document.getElementById('msg');
        const c = document.getElementById('mcount');
        t.addEventListener('input', () => { c.textContent = t.value.length; });
        t.focus();
      }
    };
  }, { noTab: true });

  A.action('submit:apply', (fd, form) => {
    const rid = form.dataset.request;
    const r = G.req(rid);
    const msg = String(fd.get('message') || '').trim();
    const ta = form.querySelector('#msg');
    form.querySelectorAll('.err').forEach(e => e.remove());
    ta.classList.remove('invalid');
    if (msg.length < 1 || msg.length > 300) {
      ta.classList.add('invalid');
      const d = document.createElement('div');
      d.className = 'err';
      d.innerHTML = `${I.info}<span>请填写 1–300 字的意向说明</span>`;
      ta.parentNode.appendChild(d);
      return;
    }
    if (G.myApp(rid)) { toast('你已经申请过这条需求'); return; }
    if (r.state !== '待接单') { toast('需求状态已变化'); A.render(); return; }

    const app = {
      id: A.uid('a'), requestId: rid, applicantId: S.state.session.userId,
      message: msg, status: 'pending', createdAt: A.Clock.label()
    };
    S.state.applications.push(app);
    S.state.notifications.unshift({
      id: A.uid('n'), to: r.publisherId, type: 'request', kind: 'application',
      title: '收到新的接单申请', body: `${G.me.nickname} 申请了 ${A.fmtDate(r.date)} 的${r.type}`,
      target: '/request/' + r.id + '/manage', entityId: r.id, createdAt: A.Clock.label(), read: false, snapshot: null
    });
    A.save();
    go('/apply/' + app.id, true);
    toast('已提交申请');
  });

  /* ---------------- 我的申请 ---------------- */
  Router.add('/apply/list', ctx => {
    if (!G.loggedIn) return { redirect: '/login?next=' + encodeURIComponent('/apply/list') };
    const mine = S.state.applications.filter(a => a.applicantId === S.state.session.userId);
    const groups = [
      { k: 'pending', label: '待处理' },
      { k: 'selected', label: '已选中' },
      { k: 'rejected', label: '未选中' },
      { k: 'withdrawn', label: '已撤回' }
    ];

    return {
      title: '我的申请',
      html: `${A.nav('我的申请')}
      ${mine.length ? groups.map(g => {
        const list = mine.filter(a => a.status === g.k);
        if (!list.length) return '';
        return `<div class="sec tight"><b>${g.label}</b><span>${list.length}</span></div>
          ${list.map(a => {
            const r = G.req(a.requestId);
            if (!r) return '';
            return `<article class="rcard" data-act="go" data-to="/apply/${a.id}">
              <div class="rcard-top"><span class="tag apr">${esc(r.type)}</span>${A.statusTag(r.state)}<span class="grow"></span>
                <span class="price">¥${money(r.price)}<small>/次</small></span></div>
              <b class="rcard-when">${esc(A.fmtDate(r.date))} · ${esc(r.start)}–${esc(r.end)}</b>
              <p class="rcard-meta">${esc(r.areaText)}</p>
              <div class="rcard-foot"><span>${g.k === 'selected' ? '你被选为接单方' : g.k === 'rejected' ? '这单已选择其他人' : g.k === 'withdrawn' ? '你已撤回申请' : '等待发布方处理'}</span>
                <span class="go">${I.arrow}</span></div>
            </article>`;
          }).join('')}`;
      }).join('') : A.emptyState('还没有申请过', '在服务大厅挑选合适的需求', `<button class="btn btn-ghost btn-sm" data-act="go" data-to="/services">去服务大厅</button>`)}`
    };
  }, { noTab: true });

  Router.add('/apply/:id', ctx => {
    if (!G.loggedIn) return { redirect: '/login?next=' + encodeURIComponent('/apply/' + ctx.params.id) };
    const a = S.state.applications.find(x => x.id === ctx.params.id);
    if (!a) return { html: A.emptyState('申请不存在') };
    if (a.applicantId !== S.state.session.userId) return Gate.deny('无法查看该申请', '申请记录仅申请人本人与发布方可见');
    const r = G.req(a.requestId);
    const stText = { pending: '待处理', selected: '已选中', rejected: '未选中', withdrawn: '已撤回' };
    const stCls = { pending: 'apr', selected: 'mint', rejected: '', withdrawn: '' };

    return {
      title: '申请详情',
      html: `${A.nav('申请详情')}
      <div class="card solid">
        <div class="between">
          <span class="tag ${stCls[a.status]}">${stText[a.status]}</span>
          <span class="tiny" style="color:var(--faint)">${esc(a.createdAt)} 提交</span>
        </div>
        <h2 style="margin-top:12px;font-size:16px;font-weight:650;letter-spacing:.3px;color:#3F2E22">${esc(r.type)} · ${esc(A.fmtDate(r.date))} ${esc(r.start)}–${esc(r.end)}</h2>
        <p style="margin-top:6px;font-size:12.5px;color:var(--dim)">${esc(r.areaText)} · ¥${money(r.price)}/次</p>
        <div class="hr"></div>
        <div class="kv" style="padding-top:0"><dt>我的说明</dt><dd style="text-align:left;max-width:66%">${esc(a.message)}</dd></div>
      </div>

      ${a.status === 'selected' ? `<div class="notice" style="margin-top:12px">${I.check}<span>你已被选为这单的接单方，可进入订单沟通细节。</span></div>` : ''}
      ${a.status === 'rejected' ? `<div class="notice" style="margin-top:12px">${I.info}<span>发布方选择了其他申请人，本条申请不可恢复。</span></div>` : ''}

      <div class="sec tight"><b>需求</b></div>
      <div class="card">
        <div class="between"><span style="font-size:13px;color:var(--ink-2)">当前状态</span>${A.statusTag(r.state)}</div>
        <button class="btn btn-ghost btn-sm btn-block" style="margin-top:12px" data-act="go" data-to="/request/${r.id}">查看需求</button>
      </div>
      <div style="height:20px"></div>`,
      dock: a.status === 'pending' && r.state === '待接单'
        ? `<button class="btn btn-ghost" data-act="withdrawApply" data-id="${a.id}">撤回申请</button>`
        : (a.status === 'selected' ? `<button class="btn btn-primary" data-act="go" data-to="/order/${r.id}">进入订单</button>` : '')
    };
  }, { noTab: true });

  A.action('withdrawApply', async d => {
    const a = S.state.applications.find(x => x.id === d.id);
    const ok = await A.confirmSheet({
      title: '撤回这条申请？',
      body: '撤回后不影响其他申请人的状态，你可以再次申请一次。',
      confirmText: '撤回'
    });
    if (!ok) return;
    a.status = 'withdrawn';
    a.withdrawnAt = A.Clock.label();
    A.save(); A.render();
    toast('已撤回申请');
  });


  /* ---------------- T08 · 我发布的 ---------------- */
  Router.add('/requests', ctx => {
    if (!G.loggedIn) return { redirect: '/login?next=' + encodeURIComponent('/requests') };
    const mine = S.state.requests.filter(r => r.publisherId === S.state.session.userId);
    const groups = [
      { k: '待接单', label: '待接单' },
      { k: '已确认', label: '已确认' },
      { k: '履约中', label: '履约中' },
      { k: '已完成', label: '已完成' },
      { k: '已取消', label: '已取消' },
      { k: '已失效', label: '已失效' }
    ];

    return {
      title: '我发布的',
      html: `${A.nav('我发布的', { act: `<button data-act="newRequest">发布</button>` })}
      ${mine.length ? groups.map(g => {
        const list = mine.filter(r => r.state === g.k);
        if (!list.length) return '';
        return `<div class="sec tight"><b>${g.label}</b><span>${list.length}</span></div>
          ${list.map(r => {
            const apps = G.appsOf(r.id).length;
            const to = r.state === '待接单' ? `/request/${r.id}/manage` : `/order/${r.id}`;
            return `<article class="rcard" data-act="go" data-to="${to}">
              <div class="rcard-top"><span class="tag apr">${esc(r.type)}</span>${A.statusTag(r.state)}<span class="grow"></span>
                <span class="price">¥${money(r.price)}<small>/次</small></span></div>
              <b class="rcard-when">${esc(A.fmtDate(r.date))} · ${esc(r.start)}–${esc(r.end)}</b>
              <p class="rcard-meta">${esc(r.areaText)}</p>
              <div class="rcard-foot">
                <span>${apps ? apps + ' 人申请' : '暂无申请'}</span>
                <span class="go">${r.state === '待接单' ? (apps ? '比较申请人' : '管理') : '查看订单'}${I.arrow}</span>
              </div>
            </article>`;
          }).join('')}`;
      }).join('') : A.emptyState('还没有发布过需求', '', `<button class="btn btn-primary btn-sm" data-act="newRequest">发布需求</button>`)}`
    };
  }, { noTab: true });

  /* ---------------- 申请人比较 / 选人 ---------------- */
  Router.add('/request/:id/manage', ctx => {
    if (!G.loggedIn) return { redirect: '/login?next=' + encodeURIComponent('/request/' + ctx.params.id + '/manage') };
    const r = G.req(ctx.params.id);
    if (!r) return { html: A.emptyState('需求不存在') };
    if (r.publisherId !== S.state.session.userId) return Gate.deny('仅发布方可查看申请人', '申请人名单不会向其他人开放');
    const apps = S.state.applications.filter(a => a.requestId === r.id && a.status !== 'withdrawn');
    const pending = apps.filter(a => a.status === 'pending');
    const chosen = apps.find(a => a.status === 'selected');
    const pet = G.pet(r.petId);

    const appRow = (a, isChosen) => {
      const u = G.user(a.applicantId);
      const c = UI.creditOf(u.id);
      return `<div class="card" style="margin-top:10px;${isChosen ? 'box-shadow:inset 0 0 0 1.5px rgba(201,105,47,.45),0 14px 28px -22px rgba(172,116,70,.9)' : ''}">
        <div class="flex">
          ${A.avatar(u, 'm')}
          <div class="grow">
            <b style="font-size:14px;color:#463323">${esc(u.nickname)}</b>
            <div class="tiny" style="color:var(--faint);margin-top:3px">完成 ${c.completed} 单 · 完成率 ${c.rate} · 好评率 ${c.good}</div>
          </div>
          ${isChosen ? '<span class="tag apr">已选定</span>' : `<button class="btn btn-primary btn-xs" data-act="pickApplicant" data-req="${r.id}" data-app="${a.id}" data-name="${esc(u.nickname)}">选择</button>`}
        </div>
        <p style="margin-top:10px;font-size:12.5px;line-height:1.6;color:var(--ink-2)">${esc(a.message)}</p>
        <div class="between" style="margin-top:8px">
          <span class="tiny" style="color:var(--faint)">${esc(A.relTime(a.createdAt))}申请</span>
          <button class="btn-text" data-act="go" data-to="/user/${u.id}">主页与评价</button>
        </div>
      </div>`;
    };

    return {
      title: '申请人',
      html: `${A.nav('申请人')}
      <div class="card solid">
        <div class="between"><div class="flex" style="gap:7px"><span class="tag apr">${esc(r.type)}</span>${A.statusTag(r.state)}</div>
          <span class="price">¥${money(r.price)}<small>/次</small></span></div>
        <div class="kv" style="margin-top:10px"><dt>时间</dt><dd>${esc(A.fmtDate(r.date))} ${esc(r.start)}–${esc(r.end)}</dd></div>
        <div class="kv"><dt>区域</dt><dd>${esc(r.areaText)}</dd></div>
        ${pet ? `<div class="kv"><dt>宠物</dt><dd>${esc(pet.name)} · ${esc(pet.breed)}</dd></div>` : ''}
      </div>

      <div class="sec"><b>${r.state === '待接单' ? `申请人 ${pending.length}` : '申请结果'}</b>
        ${r.state === '待接单' ? `<button data-act="closeRequest" data-id="${r.id}">关闭需求</button>` : ''}</div>

      ${apps.length
        ? (chosen ? appRow(chosen, true) + apps.filter(a => a.status === 'rejected').map(a => `
            <div class="card" style="margin-top:10px;opacity:.66">
              <div class="flex">${A.avatar(G.user(a.applicantId), 'm')}
                <div class="grow"><b style="font-size:13.5px;color:#463323">${esc(G.user(a.applicantId).nickname)}</b>
                  <div class="tiny" style="color:var(--faint);margin-top:2px">未选中</div></div>
              </div>
            </div>`).join('')
          : pending.map(a => appRow(a, false)).join(''))
        : A.emptyState('还没有人申请', '需求会出现在服务大厅，收到申请后会通知你')}

      <div class="notice" style="margin-top:14px">${I.info}<span>选择即确认，无需接单方再次确认；选定后其他申请自动置为未选中。</span></div>
      ${r.state !== '待接单' ? `<button class="btn btn-primary btn-block" style="margin-top:14px" data-act="go" data-to="/order/${r.id}">进入订单</button>` : ''}
      <div style="height:6px"></div>`
    };
  }, { noTab: true });

  A.action('pickApplicant', async d => {
    const r = G.req(d.req);
    const app = S.state.applications.find(a => a.id === d.app);
    const u = G.user(app.applicantId);
    const ok = await A.confirmSheet({
      title: '选择 ' + u.nickname + ' 接单？',
      body: `<b>${esc(r.type)}</b> · ${esc(A.fmtDate(r.date))} ${esc(r.start)}–${esc(r.end)}<br>${esc(r.areaText)}<br>¥${money(r.price)}/次，费用与交接由双方线下完成。`,
      confirmText: '确认选择'
    });
    if (!ok) return;

    r.state = '已确认';
    r.selectedProviderId = app.applicantId;
    r.confirmedAt = A.Clock.label();
    app.status = 'selected';
    S.state.applications.filter(a => a.requestId === r.id && a.id !== app.id && a.status !== 'withdrawn')
      .forEach(a => { a.status = 'rejected'; });

    // 临时会话
    if (!S.state.convs.some(c => c.requestId === r.id)) {
      S.state.convs.unshift({
        id: A.uid('cv'), requestId: r.id, participants: [r.publisherId, app.applicantId],
        unread: {}, messages: [{ id: A.uid('g'), from: 'sys', type: 'sys', text: '你已被选为这单的接单方，双方可在此沟通服务细节。', at: A.Clock.label() }]
      });
    }

    S.state.notifications.unshift({
      id: A.uid('n'), to: app.applicantId, type: 'request', kind: 'selected',
      title: '你被选为接单方', body: `${G.me.nickname} · ${A.fmtDate(r.date)} ${r.start} ${r.type}`,
      target: '/order/' + r.id, entityId: r.id, createdAt: A.Clock.label(), read: false, snapshot: null
    });
    S.state.applications.filter(a => a.requestId === r.id && a.status === 'rejected').forEach(a => {
      S.state.notifications.unshift({
        id: A.uid('n'), to: a.applicantId, type: 'request', kind: 'rejected',
        title: '这单已选择其他接单方', body: `${A.fmtDate(r.date)} ${r.start} ${r.type}`,
        target: '/apply/' + a.id, entityId: r.id, createdAt: A.Clock.label(), read: false, snapshot: null
      });
    });

    A.save();
    A.render();
    toast('已确认 · ' + u.nickname + ' 已收到通知');
  });

  A.action('closeRequest', async d => {
    const r = G.req(d.id);
    const ok = await A.confirmSheet({
      title: '关闭这条需求？',
      body: '关闭后所有申请一并关闭，需求变为已取消。未选定接单方，因此不会产生互评。',
      confirmText: '关闭需求', danger: true
    });
    if (!ok) return;
    r.state = '已取消';
    r.canceledAt = A.Clock.label();
    r.cancelRequest = { by: r.publisherId, reason: '发布方关闭需求', at: A.Clock.label(), agreedBy: null, agreedAt: null };
    S.state.applications.filter(a => a.requestId === r.id && a.status === 'pending').forEach(a => { a.status = 'rejected'; });
    A.save();
    A.render();
    toast('需求已关闭');
  });

})();
