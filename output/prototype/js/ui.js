/* 共享卡片组件：帖子、需求、信用、列表项。所有页面复用同一套排版，避免逐页漂移。 */
(function () {
  const A = window.App;
  const { esc, G, I, money, fmtDate, fmtWeekday, relTime, avatar, stars } = A;
  const UI = {};

  UI.section = (title, right) => `<div class="sec"><b>${esc(title)}</b>${right || ''}</div>`;

  UI.creditOf = uid => {
    const u = G.user(uid);
    const s = u.stats || { completed: 0, confirmed: 0, reviews: 0, good: 0 };
    return {
      completed: s.completed,
      rate: s.confirmed ? Math.round((s.completed / s.confirmed) * 100) + '%' : '暂无记录',
      good: s.reviews ? Math.round((s.good / s.reviews) * 100) + '%' : '暂无记录',
      sample: s.reviews > 0 && s.reviews < 5,
      reviews: s.reviews
    };
  };

  UI.credit = uid => {
    const c = UI.creditOf(uid);
    return `<div class="credit">
      <div><b class="num">${c.completed}</b><span>完成单</span></div>
      <div><b class="num">${c.rate}</b><span>完成率</span></div>
      <div><b class="num">${c.good}</b><span>好评率</span></div>
    </div>${c.sample ? `<div class="credit-note">评价样本少于 5 条，好评率仅供参考</div>` : ''}`;
  };

  UI.postRow = (p, opts) => {
    opts = opts || {};
    const u = G.user(p.authorId);
    const img = p.images && p.images[0];
    const extra = p.images && p.images.length > 1 ? `<span class="ph-count">${p.images.length} 图</span>` : '';
    const topic = p.topic ? (G ? (A.S.state.topics.find(t => t.id === p.topic) || {}) : {}) : {};
    return `<article class="pcard" data-act="go" data-to="/post/${p.id}">
      <div class="pcard-top">
        ${avatar(u, 's')}
        <div class="grow"><b>${esc(u.nickname)}</b><small>${esc(relTime(p.createdAt))}${u.district ? ' · ' + esc(u.district) : ''}</small></div>
        ${opts.owner ? `<span class="tag">我的</span>` : ''}
      </div>
      <p class="pcard-txt ${img ? 'clamp2' : 'clamp3'}">${esc(p.text)}</p>
      ${img ? `<div class="pcard-img"><img src="${esc(img)}" alt="" loading="lazy">${extra}</div>` : ''}
      <div class="pcard-foot">
        ${topic.name ? `<span class="tag">#${esc(topic.name)}</span>` : '<span></span>'}
        <span class="pcard-stat">
          <span>${I.heart(false)}${p.likes}</span>
          <span>${I.msg}${p.comments}</span>
        </span>
      </div>
    </article>`;
  };

  UI.reqCard = (r, opts) => {
    opts = opts || {};
    const pet = G.pet(r.petId);
    const apps = G.appsOf(r.id).length;
    return `<article class="rcard" data-act="go" data-to="${opts.to || '/request/' + r.id}">
      <div class="rcard-top">
        <span class="tag apr">${esc(r.type)}</span>
        ${A.statusTag(r.state)}
        <span class="grow"></span>
        <span class="price">¥${money(r.price)}<small>/次</small></span>
      </div>
      <b class="rcard-when">${esc(fmtDate(r.date))} ${esc(fmtWeekday(r.date))} · ${esc(r.start)}–${esc(r.end)}</b>
      <p class="rcard-meta">${esc(r.areaText)}${pet ? ' · ' + esc(pet.name) + ' · ' + esc(pet.breed) : ''}</p>
      <div class="rcard-foot">
        <span>${opts.footLeft != null ? opts.footLeft : (apps ? apps + ' 人申请' : '暂无申请')}</span>
        <span class="go">${opts.action || '查看'}${I.arrow}</span>
      </div>
    </article>`;
  };

  UI.starPick = (name, value) => `<div class="starpick" data-starpick="${esc(name)}" data-value="${value}">
    ${[1, 2, 3, 4, 5].map(i => `<button type="button" data-v="${i}" aria-label="${i} 星">${i <= value ? I.star(true) : I.star(false)}</button>`).join('')}
  </div>`;

  UI.notice = (text, warn) => `<div class="notice ${warn ? 'warn' : ''}">${I.info}<span>${text}</span></div>`;

  window.UI = UI;
})();
