/* T02 · 多宠列表、档案详情、新建/编辑、排序、归档确认 */
(function () {
  const A = window.App;
  const { Router, G, I, esc, S, toast, Gate } = A;

  const needLogin = () => G.loggedIn ? null : { redirect: '/login?next=' + encodeURIComponent(location.hash.replace(/^#/, '') || '/pets') };

  const VIS = {
    private: { label: '仅自己可见', hint: '不出现在社区与他人主页' },
    community: { label: '社区公开', hint: '展示名称、品种、性别、头像' },
    service: { label: '对服务方开放', hint: '接单人可查看授权健康摘要' }
  };

  const linkedReqs = pid => S.state.requests.filter(r => r.petId === pid);

  const petImg = (p, radius) => p.avatar
    ? `<img src="${esc(p.avatar)}" alt="" style="width:100%;height:100%;object-fit:cover">`
    : `<span class="av-fallback" style="width:100%;height:100%;border-radius:${radius || 18}px;display:grid;place-items:center;font-size:18px">${esc(p.name.slice(0, 1))}</span>`;

  /* ---------------- 列表 ---------------- */
  Router.add('/pets', ctx => {
    const g = needLogin(); if (g) return g;
    const mine = S.state.pets.filter(p => p.ownerId === S.state.session.userId);
    const live = mine.filter(p => !p.archived);
    const archived = mine.filter(p => p.archived);
    const sorting = ctx.query.sort === '1';

    const card = (p, i) => {
      const vis = VIS[p.visibility] || VIS.private;
      return `<div class="petcard" ${sorting ? '' : `data-act="go" data-to="/pet/${p.id}"`}>
        <span class="img">${petImg(p)}</span>
        <span class="grow">
          <b>${esc(p.name)}</b>
          <small>${esc(p.breed)} · ${esc(A.ageOf(p.birthday))} · ${esc(p.weight)} kg</small>
          <span class="vis">${I.lock}${esc(vis.label)}</span>
        </span>
        ${sorting
          ? `<span class="sortbtns">
               <button data-act="petUp" data-id="${p.id}" aria-label="上移" ${i === 0 ? 'disabled' : ''}>↑</button>
               <button data-act="petDown" data-id="${p.id}" aria-label="下移" ${i === live.length - 1 ? 'disabled' : ''}>↓</button>
             </span>`
          : `<span class="rv">${I.chev}</span>`}
      </div>`;
    };

    return {
      title: '宠物档案',
      html: `${A.nav('宠物档案', {
        act: `<button data-act="go" data-to="/pets?sort=${sorting ? 0 : 1}">${sorting ? '完成' : '排序'}</button>`
      })}
      <div class="sec tight"><b>在养 ${live.length} 只</b></div>
      ${live.map((p, i) => card(p, i)).join('')}
      <button class="btn btn-ghost btn-block" style="margin-top:12px" data-act="go" data-to="/pet/new">新增宠物</button>

      ${archived.length ? `<div class="sec"><b>已归档</b></div>
        ${archived.map(p => `<div class="petcard" style="opacity:.62">
          <span class="img">${petImg(p)}</span>
          <span class="grow"><b>${esc(p.name)}</b><small>${esc(p.breed)} · 已归档</small></span>
        </div>`).join('')}` : ''}
      <div class="form-note" style="margin-top:14px">档案归属本人账号；关联过服务记录的宠物只能归档，历史记录保留。</div>
      <div style="height:6px"></div>`
    };
  }, { noTab: true });

  A.action('petUp', d => {
    const mine = S.state.pets.filter(p => p.ownerId === S.state.session.userId && !p.archived);
    const i = mine.findIndex(p => p.id === d.id);
    if (i <= 0) return;
    const a = S.state.pets.indexOf(mine[i]), b = S.state.pets.indexOf(mine[i - 1]);
    const t = S.state.pets[a]; S.state.pets[a] = S.state.pets[b]; S.state.pets[b] = t;
    A.save(); A.render();
  });
  A.action('petDown', d => {
    const mine = S.state.pets.filter(p => p.ownerId === S.state.session.userId && !p.archived);
    const i = mine.findIndex(p => p.id === d.id);
    if (i < 0 || i >= mine.length - 1) return;
    const a = S.state.pets.indexOf(mine[i]), b = S.state.pets.indexOf(mine[i + 1]);
    const t = S.state.pets[a]; S.state.pets[a] = S.state.pets[b]; S.state.pets[b] = t;
    A.save(); A.render();
  });

  /* ---------------- 详情 ---------------- */
  Router.add('/pet/:id', ctx => {
    const g = needLogin(); if (g) return g;
    const p = G.pet(ctx.params.id);
    if (!p) return { html: A.emptyState('档案不存在') };
    if (p.ownerId !== S.state.session.userId) return Gate.deny('这是他人的宠物档案', '仅档案主人可查看完整资料');
    const vis = VIS[p.visibility] || VIS.private;
    const reqs = linkedReqs(p.id).filter(r => r.state !== '已失效');
    const h = p.health;

    return {
      title: p.name,
      html: `${A.nav(p.name, { act: `<button data-act="go" data-to="/pet/${p.id}/edit">编辑</button>` })}
      <div class="card solid" style="text-align:center;padding:18px 16px">
        <div style="width:96px;height:96px;margin:0 auto;border-radius:32px;overflow:hidden;background:#EFE1CE;box-shadow:0 16px 30px -18px rgba(186,124,74,.8)">
          ${petImg(p, 32)}
        </div>
        <h2 style="margin-top:12px;font-size:20px;font-weight:700;letter-spacing:.5px;color:#3F2E22">${esc(p.name)}</h2>
        <p style="margin-top:4px;font-size:12.5px;color:var(--dim)">${esc(p.breed)} · ${esc(A.ageOf(p.birthday))} · ${esc(p.gender)}</p>
        <div class="chips" style="justify-content:center;margin-top:10px">
          <span class="chip-s">${I.lock}${esc(vis.label)}</span>
          <span class="chip-s">${esc(p.weight)} kg</span>
          <span class="chip-s">${esc(p.neutered)}</span>
        </div>
      </div>

      <div class="sec tight"><b>基础信息</b><span>${esc(p.updatedAt)} 更新</span></div>
      <div class="card">
        <dl style="margin:0">
          <div class="kv"><dt>生日</dt><dd>${esc(A.fmtDateFull(p.birthday))}<small>${esc(A.ageOf(p.birthday))}</small></dd></div>
          <div class="kv"><dt>体重</dt><dd>${esc(p.weight)} kg</dd></div>
          <div class="kv"><dt>性别</dt><dd>${esc(p.gender)} · ${esc(p.neutered)}</dd></div>
          <div class="kv"><dt>可见范围</dt><dd>${esc(vis.label)}<small>${esc(vis.hint)}</small></dd></div>
        </dl>
      </div>

      <div class="sec tight"><b>健康</b><button data-act="go" data-to="/pet/${p.id}/health">健康记录</button></div>
      <div class="card">
        <dl style="margin:0">
          <div class="kv"><dt>下次疫苗</dt><dd>${h.nextVaccine ? esc(A.fmtDate(h.nextVaccine)) : '未设置'}</dd></div>
          <div class="kv"><dt>下次驱虫</dt><dd>${h.nextDeworm ? esc(A.fmtDate(h.nextDeworm)) : '未设置'}</dd></div>
        </dl>
        <div class="btnrow" style="margin-top:12px">
          <button class="btn btn-ghost btn-sm" data-act="go" data-to="/pet/${p.id}/reminders">提醒设置</button>
          <button class="btn btn-ghost btn-sm" data-act="go" data-to="/pet/${p.id}/visibility">可见性</button>
        </div>
      </div>

      <div class="sec tight"><b>服务记录</b><span>${reqs.length} 单</span></div>
      <div class="card">
        ${reqs.length ? reqs.slice(0, 3).map(r => `<div class="row" style="padding:10px 0;min-height:0" data-act="go" data-to="/order/${r.id}">
          <span class="rl"><b>${esc(r.type)} · ${esc(A.fmtDate(r.date))}</b><small>${esc(r.start)}–${esc(r.end)} · ${esc(r.state)}</small></span>
          <span class="rv">${I.chev}</span>
        </div>`).join('') : `<div class="empty-inline">还没有关联的服务需求</div>`}
      </div>

      <button class="btn btn-danger btn-block" style="margin-top:16px" data-act="petMore" data-id="${p.id}">删除或归档</button>
      <div style="height:6px"></div>`
    };
  }, { noTab: true });

  A.action('petMore', async d => {
    const p = G.pet(d.id);
    const linked = linkedReqs(p.id);
    if (linked.length) {
      const ok = await A.confirmSheet({
        title: '归档「' + p.name + '」？',
        body: `已有 ${linked.length} 条服务记录引用这只宠物，档案不能删除。归档后不再出现在首页与档案列表，历史记录保留。`,
        confirmText: '归档'
      });
      if (!ok) return;
      p.archived = true; p.archivedAt = A.Clock.label(); p.updatedAt = A.Clock.label();
      const rest = G.myPets();
      if (S.state.activePet === p.id) S.state.activePet = rest[0] ? rest[0].id : '';
      A.save(); A.back(); setTimeout(() => toast('已归档'), 140);
      return;
    }
    const ok = await A.confirmSheet({
      title: '删除「' + p.name + '」？',
      body: '该档案没有关联服务记录，删除后不可恢复。',
      confirmText: '删除', danger: true
    });
    if (!ok) return;
    const i = S.state.pets.findIndex(x => x.id === p.id);
    S.state.pets.splice(i, 1);
    if (S.state.activePet === p.id) S.state.activePet = (G.myPets()[0] || {}).id || '';
    A.save(); A.back(); setTimeout(() => toast('档案已删除'), 140);
  });

  /* ---------------- 表单 ---------------- */
  function formHTML(p) {
    const isNew = !p;
    p = p || { id: '', name: '', breed: '', gender: '母', birthday: '', weight: '', neutered: '未绝育', visibility: 'community' };
    const breeds = ['金渐层', '橘白狸花', '英短蓝白', '中华田园猫', '阿拉斯加', '拉布拉多', '金毛', '柯基', '泰迪', '其他'];
    return `<form data-submit="pet" data-pet-id="${esc(p.id)}" novalidate>
      <div class="card solid" style="padding:16px">
        <div class="field">
          <label for="name">名字</label>
          <input class="ctl" id="name" name="name" maxlength="20" value="${esc(p.name)}" placeholder="布丁" autocomplete="off">
        </div>
        <div class="field">
          <label for="breed">品种</label>
          <input class="ctl" id="breed" name="breed" list="breeds" value="${esc(p.breed)}" placeholder="金渐层" autocomplete="off">
          <datalist id="breeds">${breeds.map(b => `<option value="${b}">`).join('')}</datalist>
        </div>
        <div class="field inline">
          <label>性别</label>
          <div class="seg" style="width:150px">
            <button type="button" class="${p.gender === '母' ? 'on' : ''}" data-pick="gender" data-v="母">母</button>
            <button type="button" class="${p.gender === '公' ? 'on' : ''}" data-pick="gender" data-v="公">公</button>
          </div>
          <input type="hidden" name="gender" value="${esc(p.gender)}">
        </div>
        <div class="field">
          <label for="birthday">生日</label>
          <input class="ctl" id="birthday" name="birthday" type="date" value="${esc(p.birthday)}" max="${A.Clock.today()}">
          <div class="hint">不确定可以不填，年龄按生日推算</div>
        </div>
        <div class="field">
          <label for="weight">体重（kg）</label>
          <input class="ctl" id="weight" name="weight" inputmode="decimal" value="${esc(p.weight)}" placeholder="4.2">
        </div>
        <div class="field inline" style="margin-bottom:0">
          <label>绝育</label>
          <div class="seg" style="width:170px">
            <button type="button" class="${p.neutered === '已绝育' ? 'on' : ''}" data-pick="neutered" data-v="已绝育">已绝育</button>
            <button type="button" class="${p.neutered === '未绝育' ? 'on' : ''}" data-pick="neutered" data-v="未绝育">未绝育</button>
          </div>
          <input type="hidden" name="neutered" value="${esc(p.neutered)}">
        </div>
      </div>

      <div class="sec tight"><b>可见范围</b></div>
      <div class="list">
        ${Object.entries(VIS).map(([k, v]) => `<button type="button" class="row" data-pick="visibility" data-v="${k}">
          <span class="rl"><b>${esc(v.label)}</b><small>${esc(v.hint)}</small></span>
          <span class="rv">${p.visibility === k ? `<span style="color:#B2552F">${I.check}</span>` : ''}</span>
        </button>`).join('')}
      </div>
      <input type="hidden" name="visibility" value="${esc(p.visibility)}">

      <button class="btn btn-primary btn-block" style="margin-top:18px" type="submit">${isNew ? '创建档案' : '保存'}</button>
    </form>`;
  }

  function bindPickers(root) {
    root.querySelectorAll('[data-pick]').forEach(btn => {
      btn.addEventListener('click', () => {
        const key = btn.dataset.pick, val = btn.dataset.v;
        const form = btn.closest('form');
        form.querySelector(`input[name="${key}"]`).value = val;
        if (key === 'visibility') {
          form.querySelectorAll('[data-pick="visibility"]').forEach(r => {
            r.querySelector('.rv').innerHTML = r.dataset.v === val ? `<span style="color:#B2552F">${I.check}</span>` : '';
          });
        } else {
          btn.parentNode.querySelectorAll('[data-pick="' + key + '"]').forEach(x => x.classList.toggle('on', x === btn));
        }
      });
    });
  }

  Router.add('/pet/new', () => {
    const g = needLogin(); if (g) return g;
    if (G.allMyPets().length >= 20) {
      return { html: `${A.nav('新增宠物')}${A.emptyState('已达 20 只上限', '请联系运营处理')}`, title: '新增宠物' };
    }
    return {
      title: '新增宠物',
      html: `${A.nav('新增宠物')}<div style="margin-top:6px">${formHTML(null)}</div>`,
      mount() { bindPickers(document.getElementById('view')); }
    };
  }, { noTab: true });

  Router.add('/pet/:id/edit', ctx => {
    const g = needLogin(); if (g) return g;
    const p = G.pet(ctx.params.id);
    if (!p || p.ownerId !== S.state.session.userId) return Gate.deny('无法编辑该档案', '仅档案主人可编辑');
    return {
      title: '编辑档案',
      html: `${A.nav('编辑档案')}<div style="margin-top:6px">${formHTML(p)}</div>`,
      mount() { bindPickers(document.getElementById('view')); }
    };
  }, { noTab: true });

  A.action('submit:pet', (fd, form) => {
    const name = String(fd.get('name') || '').trim();
    const breed = String(fd.get('breed') || '').trim();
    const birthday = String(fd.get('birthday') || '');
    const weightRaw = String(fd.get('weight') || '').trim();
    const gender = fd.get('gender'), neutered = fd.get('neutered'), visibility = fd.get('visibility');

    form.querySelectorAll('.err').forEach(e => e.remove());
    form.querySelectorAll('.invalid').forEach(e => e.classList.remove('invalid'));
    const fail = (sel, msg) => {
      const el = form.querySelector(sel);
      el.classList.add('invalid');
      const d = document.createElement('div');
      d.className = 'err';
      d.innerHTML = `${I.info}<span>${esc(msg)}</span>`;
      el.parentNode.appendChild(d);
    };

    let bad = false;
    if (name.length < 1 || name.length > 20) { fail('#name', '名字需要 1–20 个字'); bad = true; }
    if (birthday && birthday > A.Clock.today()) { fail('#birthday', '生日不能晚于今天'); bad = true; }
    const w = Number(weightRaw);
    if (!weightRaw || isNaN(w) || w < 0.01 || w > 500 || !/^\d+(\.\d{1,2})?$/.test(weightRaw)) {
      fail('#weight', '体重需在 0.01–500 kg，最多两位小数'); bad = true;
    }
    if (bad) { toast('请先修正填写内容'); return; }

    const id = form.dataset.petId;
    const now = A.Clock.label();
    if (id) {
      const p = G.pet(id);
      Object.assign(p, { name, breed, gender, birthday, weight: w, neutered, visibility, updatedAt: now });
    } else {
      const pet = {
        id: A.uid('p'), ownerId: S.state.session.userId, name, species: 'cat', breed, gender, birthday,
        weight: w, neutered, avatar: '', photos: [], visibility, archived: false, updatedAt: now,
        health: { lastVaccine: '', nextVaccine: '', lastDeworm: '', nextDeworm: '', allergy: '', history: '', meds: [] },
        reminders: { vaccine: false, deworm: false, denied: false }
      };
      S.state.pets.push(pet);
      S.state.activePet = pet.id;
    }
    A.save();
    A.back();
    setTimeout(() => toast(id ? '档案已更新' : '档案已创建'), 140);
  });

  /* ---------------- T03 · 健康记录 ---------------- */
  const addDays = (iso, n) => {
    const d = new Date(iso + 'T00:00:00');
    d.setDate(d.getDate() + n);
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  };

  Router.add('/pet/:id/health', ctx => {
    const g = needLogin(); if (g) return g;
    const p = G.pet(ctx.params.id);
    if (!p || p.ownerId !== S.state.session.userId) return Gate.deny('无法查看该健康档案', '健康信息仅档案主人与获授权的接单人可见');
    const h = p.health;
    const editing = ctx.query.edit === '1';
    const meds = [...h.meds].sort((a, b) => (b.start || '').localeCompare(a.start || ''));

    return {
      title: '健康记录',
      html: `${A.nav('健康记录', {
        act: `<button data-act="go" data-to="/pet/${p.id}/health${editing ? '' : '?edit=1'}">${editing ? '完成' : '编辑'}</button>`
      })}
      <div class="card solid">
        ${editing ? `
          <div class="field">
            <label for="allergy">过敏史</label>
            <textarea class="ctl" id="allergy" maxlength="500" placeholder="例如：对海鲜类零食过敏">${esc(h.allergy)}</textarea>
          </div>
          <div class="field" style="margin-bottom:0">
            <label for="history">过往病史</label>
            <textarea class="ctl" id="history" maxlength="500" placeholder="例如：2025 年 8 月轻微尿闭">${esc(h.history)}</textarea>
          </div>
          <button class="btn btn-primary btn-block" style="margin-top:14px" data-act="saveHealth" data-id="${p.id}">保存健康信息</button>
        ` : `
          <dl style="margin:0">
            <div class="kv"><dt>下次疫苗</dt><dd>${h.nextVaccine ? esc(A.fmtDateFull(h.nextVaccine)) : '未设置'}</dd></div>
            <div class="kv"><dt>下次驱虫</dt><dd>${h.nextDeworm ? esc(A.fmtDateFull(h.nextDeworm)) : '未设置'}</dd></div>
            <div class="kv"><dt>过敏史</dt><dd>${h.allergy ? esc(h.allergy) : '<span style="color:var(--faint)">未填写</span>'}</dd></div>
            <div class="kv"><dt>过往病史</dt><dd>${h.history ? esc(h.history) : '<span style="color:var(--faint)">未填写</span>'}</dd></div>
          </dl>
        `}
      </div>

      <div class="sec"><b>用药记录</b><button data-act="go" data-to="/pet/${p.id}/meds/new">新增</button></div>
      ${meds.length ? `<div class="list">${meds.map(m => `<button class="row" data-act="go" data-to="/pet/${p.id}/meds/new?med=${m.id}">
        <span class="rl"><b>${esc(m.name)}${m.dose ? ' · ' + esc(m.dose) : ''}</b><small>${esc(m.freq || '')}${m.freq && (m.start || m.end) ? ' · ' : ''}${esc(m.start || '')}${m.end ? ' 至 ' + esc(m.end) : ''}</small></span>
        <span class="rv">${I.chev}</span>
      </button>`).join('')}</div>` : A.emptyState('还没有用药记录')}

      <div class="notice" style="margin-top:14px">${I.info}<span>健康内容为用户自填，不构成医疗诊断或用药建议。</span></div>
      <div style="height:6px"></div>`
    };
  }, { noTab: true });

  A.action('saveHealth', d => {
    const p = G.pet(d.id);
    const a = document.getElementById('allergy').value.trim();
    const h = document.getElementById('history').value.trim();
    p.health.allergy = a;
    p.health.history = h;
    p.updatedAt = A.Clock.label();
    A.save();
    A.go('/pet/' + p.id + '/health', true);
    toast('健康信息已保存');
  });

  Router.add('/pet/:id/meds/new', ctx => {
    const g = needLogin(); if (g) return g;
    const p = G.pet(ctx.params.id);
    if (!p || p.ownerId !== S.state.session.userId) return Gate.deny('无法编辑', '仅档案主人可编辑用药记录');
    const med = p.health.meds.find(m => m.id === ctx.query.med) || { id: '', name: '', dose: '', freq: '', start: '', end: '', note: '' };
    return {
      title: med.id ? '编辑用药' : '新增用药',
      html: `${A.nav(med.id ? '编辑用药' : '新增用药')}
      <form data-submit="med" data-pet-id="${p.id}" data-med-id="${esc(med.id)}" novalidate style="margin-top:6px">
        <div class="card solid" style="padding:16px">
          <div class="field">
            <label for="mname">药名</label>
            <input class="ctl" id="mname" name="name" maxlength="50" value="${esc(med.name)}" placeholder="赖氨酸" autocomplete="off">
          </div>
          <div class="field inline">
            <label for="mdose">剂量</label>
            <input class="ctl" id="mdose" name="dose" value="${esc(med.dose)}" placeholder="250mg">
          </div>
          <div class="field inline" style="margin-top:12px">
            <label for="mfreq">频次</label>
            <input class="ctl" id="mfreq" name="freq" value="${esc(med.freq)}" placeholder="每日一次">
          </div>
          <div class="field" style="margin-top:12px">
            <label for="mstart">开始日期</label>
            <input class="ctl" id="mstart" name="start" type="date" value="${esc(med.start)}">
          </div>
          <div class="field">
            <label for="mend">结束日期</label>
            <input class="ctl" id="mend" name="end" type="date" value="${esc(med.end)}">
          </div>
          <div class="field" style="margin-bottom:0">
            <label for="mnote">备注</label>
            <textarea class="ctl" id="mnote" name="note" maxlength="500" placeholder="随餐 / 拌在湿粮里">${esc(med.note)}</textarea>
          </div>
        </div>
        <button class="btn btn-primary btn-block" style="margin-top:16px" type="submit">保存</button>
        ${med.id ? `<button class="btn btn-danger btn-block" style="margin-top:10px" type="button" data-act="delMed" data-pet="${p.id}" data-med="${med.id}">删除记录</button>` : ''}
      </form>`
    };
  }, { noTab: true });

  A.action('submit:med', (fd, form) => {
    const p = G.pet(form.dataset.petId);
    const name = String(fd.get('name') || '').trim();
    if (!name) {
      const el = form.querySelector('#mname');
      el.classList.add('invalid');
      if (!el.parentNode.querySelector('.err')) {
        const d = document.createElement('div');
        d.className = 'err';
        d.innerHTML = `${I.info}<span>药名必填</span>`;
        el.parentNode.appendChild(d);
      }
      toast('药名必填'); return;
    }
    const mid = form.dataset.medId;
    const data = {
      name, dose: String(fd.get('dose') || '').trim(), freq: String(fd.get('freq') || '').trim(),
      start: String(fd.get('start') || ''), end: String(fd.get('end') || ''), note: String(fd.get('note') || '').trim()
    };
    if (mid) Object.assign(p.health.meds.find(m => m.id === mid), data);
    else p.health.meds.push(Object.assign({ id: A.uid('m') }, data));
    p.updatedAt = A.Clock.label();
    A.save(); A.back(); setTimeout(() => toast('用药记录已保存'), 140);
  });

  A.action('delMed', async d => {
    const ok = await A.confirmSheet({ title: '删除这条用药记录？', body: '历史变更不影响其他记录。', confirmText: '删除', danger: true });
    if (!ok) return;
    const p = G.pet(d.pet);
    p.health.meds = p.health.meds.filter(m => m.id !== d.med);
    A.save(); A.back(); setTimeout(() => toast('已删除'), 140);
  });

  /* ---------------- 提醒与授权 ---------------- */
  function planBlock(title, iso, on, denied, petId, kind) {
    const dates = iso ? [addDays(iso, -7), addDays(iso, -1)] : [];
    return `<div class="card">
      <div class="card-head"><b>${esc(title)}</b>
        <span>${iso ? esc(A.fmtDateFull(iso)) + ' 到期' : '未设置日期'}</span>
      </div>
      ${iso ? `<div class="kv" style="padding-top:0"><dt>提醒节点</dt><dd>${esc(A.fmtDate(dates[0]))}（前 7 天）<small>${esc(A.fmtDate(dates[1]))}（前 1 天）</small></dd></div>` : ''}
      <div class="field inline" style="margin-top:4px;border-top:1px solid rgba(122,88,58,.07);padding-top:12px">
        <label>微信订阅提醒</label>
        <button class="sw ${on ? 'on' : ''}" data-act="toggleRemind" data-pet="${petId}" data-kind="${kind}" aria-label="切换提醒"></button>
      </div>
      ${denied && !on ? `<div class="form-note" style="margin-top:8px">已拒绝订阅，不再重复弹出；可随时在此重新开启。</div>` : ''}
    </div>`;
  }

  Router.add('/pet/:id/reminders', ctx => {
    const g = needLogin(); if (g) return g;
    const p = G.pet(ctx.params.id);
    if (!p || p.ownerId !== S.state.session.userId) return Gate.deny('无法查看', '仅档案主人可管理提醒');
    const r = p.reminders || { vaccine: false, deworm: false, denied: false };
    return {
      title: '疫苗与驱虫提醒',
      html: `${A.nav('疫苗与驱虫提醒')}
      <div class="sec tight"><b>计划</b><span>到期当天 09:00 发送</span></div>
      ${planBlock('疫苗', p.health.nextVaccine, r.vaccine, r.denied, p.id, 'vaccine')}
      ${planBlock('驱虫', p.health.nextDeworm, r.deworm, r.denied, p.id, 'deworm')}
      <div class="notice" style="margin-top:14px">${I.info}<span>仅在你在微信中主动允许订阅后才会推送；未授权时仍可在档案页查看日期。</span></div>
      <div style="height:6px"></div>`
    };
  }, { noTab: true });

  A.action('toggleRemind', async d => {
    const p = G.pet(d.pet);
    const kind = d.kind;
    const r = p.reminders;
    if (r[kind]) {
      r[kind] = false; A.save(); A.render(); toast('已关闭提醒'); return;
    }
    // 模拟微信订阅授权
    A.openSheet(`<h2>开启${kind === 'vaccine' ? '疫苗' : '驱虫'}到期提醒</h2>
      <p class="sub" style="line-height:1.65">在到期前 7 天与 1 天，各推送一次微信订阅消息。仅在你允许后发送，可随时关闭。</p>
      <button class="cta" data-act="allowRemind" data-pet="${p.id}" data-kind="${kind}">允许</button>
      <button class="cta" data-act="denyRemind" data-pet="${p.id}" data-kind="${kind}"
        style="margin-top:10px;background:none;color:var(--ink-2);box-shadow:inset 0 0 0 1px rgba(122,88,58,.14)">不允许</button>
      <p class="legal">不授权也能在档案内查看计划日期</p>`);
  });

  A.action('allowRemind', d => {
    const p = G.pet(d.pet);
    p.reminders[d.kind] = true;
    p.reminders.denied = false;
    A.save(); A.closeSheet(); A.render();
    toast('已开启 · 到期前 7 天与 1 天提醒');
  });

  A.action('denyRemind', d => {
    const p = G.pet(d.pet);
    p.reminders[d.kind] = false;
    p.reminders.denied = true;
    A.save(); A.closeSheet(); A.render();
    toast('未开启提醒，可在档案内重新开启');
  });

  /* ---------------- 可见性与服务授权 ---------------- */
  Router.add('/pet/:id/visibility', ctx => {
    const g = needLogin(); if (g) return g;
    const p = G.pet(ctx.params.id);
    if (!p || p.ownerId !== S.state.session.userId) return Gate.deny('无法查看', '仅档案主人可设置可见性');
    const grants = S.state.grants.filter(x => x.petId === p.id && !x.revokedAt);

    return {
      title: '可见性与授权',
      html: `${A.nav('可见性与授权')}
      <div class="sec tight"><b>谁可以看到</b></div>
      <div class="list">
        ${Object.entries(VIS).map(([k, v]) => `<button class="row" data-act="setVisibility" data-pet="${p.id}" data-v="${k}">
          <span class="rl"><b>${esc(v.label)}</b><small>${esc(v.hint)}</small></span>
          <span class="rv">${p.visibility === k ? `<span style="color:#B2552F">${I.check}</span>` : ''}</span>
        </button>`).join('')}
      </div>

      <div class="card" style="margin-top:12px">
        <div class="card-head"><b>社区公开字段</b></div>
        <div class="chips"><span class="chip-s">名称</span><span class="chip-s">品种</span><span class="chip-s">性别</span><span class="chip-s">头像</span></div>
        <div class="form-note" style="margin-top:10px">健康摘要不会随社区公开，需要单独授权。</div>
      </div>

      <div class="sec"><b>本次服务授权</b><span>${grants.length} 条</span></div>
      ${grants.length ? `<div class="list">${grants.map(g2 => {
        const req = G.req(g2.requestId);
        const who = G.user(g2.granteeId);
        return `<div class="row">
          <span class="rl"><b>${esc(who.nickname)} · ${esc(req ? req.type : '需求')}</b>
            <small>授权：过敏史 / 病史 / 用药 · 至 ${esc(g2.expiresAt ? A.fmtDateFull(g2.expiresAt.slice(0, 10)) : '完成或取消后 24 小时')}</small></span>
          <button class="btn btn-xs btn-ghost" data-act="revokeGrant" data-grant="${g2.id || g2.requestId}">撤销</button>
        </div>`;
      }).join('')}</div>` : A.emptyState('暂无服务授权', '在需求中选中接单人后可授权健康摘要')}

      <div class="notice" style="margin-top:14px">${I.shield}<span><b>服务授权不等于社区公开。</b>授权只对本次需求与已选接单人有效，有效期至完成或取消后 24 小时，撤销后立即失效。</span></div>
      <div style="height:6px"></div>`
    };
  }, { noTab: true });

  A.action('setVisibility', d => {
    const p = G.pet(d.pet);
    p.visibility = d.v;
    p.updatedAt = A.Clock.label();
    A.save(); A.render();
    toast('可见范围已更新 · ' + VIS[d.v].label);
  });

  A.action('revokeGrant', async d => {
    const ok = await A.confirmSheet({
      title: '撤销本次健康授权？',
      body: '对方将立即无法查看过敏史、病史与用药记录。',
      confirmText: '撤销'
    });
    if (!ok) return;
    const gr = S.state.grants.find(x => (x.id || x.requestId) === d.grant);
    if (gr) gr.revokedAt = A.Clock.label();
    A.save(); A.render();
    toast('授权已撤销');
  });

})();
