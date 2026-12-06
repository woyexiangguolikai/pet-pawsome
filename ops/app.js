/* 运营控制台：原生 JS，无构建步骤。所有权限与校验以服务端为准，这里只做表单提示。 */
(function () {
  'use strict';

  var M = window.OpsModel;
  var state = {
    token: sessionStorage.getItem('ops_token') || '',
    staff: null,
    queueStatus: 'open',
    queueKind: '',
    auditTab: 'access'
  };

  function $(id) { return document.getElementById(id); }

  function esc(value) {
    return String(value == null ? '' : value)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  }

  var toastTimer = null;
  function toast(message) {
    var el = $('toast');
    el.textContent = message;
    el.classList.remove('hidden');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(function () { el.classList.add('hidden'); }, 3200);
  }

  function api(method, path, body) {
    var headers = { accept: 'application/json' };
    if (state.token) headers.authorization = 'Bearer ' + state.token;
    if (body) headers['content-type'] = 'application/json';
    return fetch(path, { method: method, headers: headers, body: body ? JSON.stringify(body) : undefined })
      .then(function (res) {
        return res.json().catch(function () { return {}; }).then(function (data) {
          if (res.ok) return data;
          var err = new Error((data.error && data.error.message) || '请求失败');
          err.code = data.error && data.error.code;
          err.fields = (data.error && data.error.fields) || {};
          err.status = res.status;
          if (res.status === 401) logout();
          throw err;
        });
      });
  }

  /** 拒绝文案：优先用服务端的具象说明（如「已由周牧认领」），否则回落到错误码映射 */
  function denialText(err) {
    if (err && err.code && err.message && err.message !== '请求失败') return err.message;
    return M.denialHint(err && err.code);
  }

  /* ------------------------------ 会话 ------------------------------ */

  function showLogin() {
    $('app').classList.add('hidden');
    $('login').classList.remove('hidden');
    $('login-name').focus();
  }

  function showApp() {
    $('login').classList.add('hidden');
    $('app').classList.remove('hidden');
    $('staff-name').textContent = state.staff.name;
    $('staff-role').textContent = state.staff.role === 'admin' ? '管理员' : '审核员';
  }

  function logout() {
    var token = state.token;
    state.token = '';
    state.staff = null;
    sessionStorage.removeItem('ops_token');
    if (token) {
      fetch('/api/ops/sessions', { method: 'DELETE', headers: { authorization: 'Bearer ' + token } }).catch(function () {});
    }
    showLogin();
  }

  $('login-form').addEventListener('submit', function (e) {
    e.preventDefault();
    var login = $('login-name').value.trim();
    var password = $('login-pass').value;
    $('login-error').textContent = '';
    $('login-submit').disabled = true;
    api('POST', '/api/ops/sessions', { login: login, password: password })
      .then(function (data) {
        state.token = data.token;
        state.staff = data.staff;
        sessionStorage.setItem('ops_token', data.token);
        showApp();
        if (!location.hash) location.hash = '#/queue';
        route();
      })
      .catch(function (err) { $('login-error').textContent = err.message; })
      .finally(function () { $('login-submit').disabled = false; });
  });

  $('logout').addEventListener('click', logout);

  /* ------------------------------ 路由 ------------------------------ */

  window.addEventListener('hashchange', route);

  function route() {
    if (!state.token) return showLogin();
    var hash = location.hash.replace(/^#\/?/, '');
    var parts = hash.split('/').filter(Boolean);
    var name = parts[0] || 'queue';
    document.querySelectorAll('#nav a').forEach(function (a) {
      a.classList.toggle('active', a.getAttribute('data-nav') === name || (name === 'case' && a.getAttribute('data-nav') === 'queue'));
    });
    var view = $('view');
    view.innerHTML = '<div class="empty">加载中…</div>';
    var task;
    if (name === 'case' && parts[1]) task = renderCase(view, decodeURIComponent(parts[1]));
    else if (name === 'accounts') task = renderAccounts(view);
    else if (name === 'account' && parts[1]) task = renderAccount(view, decodeURIComponent(parts[1]));
    else if (name === 'rules') task = renderRules(view);
    else if (name === 'audit') task = renderAudit(view);
    else task = renderQueue(view);
    task.catch(function (err) {
      view.innerHTML = '<div class="empty">' + esc(err.message) + '</div>';
    });
  }

  function refreshNavCount() {
    api('GET', '/api/ops/queue?status=open')
      .then(function (data) { $('nav-count').textContent = data.counts.all || ''; })
      .catch(function () {});
  }

  /* ------------------------------ 队列 ------------------------------ */

  function renderQueue(view) {
    var kind = state.queueKind;
    var url = '/api/ops/queue?status=' + state.queueStatus + (kind ? '&kind=' + encodeURIComponent(kind) : '');
    return api('GET', url).then(function (data) {
      var kinds = [
        ['', '全部'], ['report', '举报'], ['appeal', '申诉'], ['dispute', '争议'], ['abnormal_order', '异常单']
      ];
      var chips = kinds.map(function (k) {
        var n = k[0] ? (data.counts[k[0]] || 0) : data.counts.all;
        return '<button class="chip' + (kind === k[0] ? ' active' : '') + '" data-kind="' + k[0] + '">' +
          k[1] + (k[0] ? '<span class="n">' + n + '</span>' : '') + '</button>';
      }).join('');

      var rows = data.items.map(function (c) {
        return '<a class="row" href="#/case/' + encodeURIComponent(c.id) + '">' +
          '<span class="kind">' + esc(M.kindLabel(c.kind)) + '</span>' +
          '<span class="title">' + esc(c.title) + '</span>' +
          '<span class="who">' + esc(c.subjectName || '—') + '</span>' +
          '<span class="meta">' + esc(M.ageText(c.createdAt)) + '</span>' +
          '<span class="status">' + (c.decision ? '<span class="tag ok">' + esc(M.decisionSummary(c.decision)) + '</span>' : '<span class="tag">待处理</span>') + '</span>' +
          '</a>';
      }).join('');

      view.innerHTML =
        '<div class="topbar"><h2>处置队列</h2><span class="sub">按创建时间排序，异常单优先</span></div>' +
        '<div class="toolbar">' +
          '<div class="tabs">' +
            '<button class="tab' + (state.queueStatus === 'open' ? ' active' : '') + '" data-status="open">待处理</button>' +
            '<button class="tab' + (state.queueStatus === 'done' ? ' active' : '') + '" data-status="done">已处理</button>' +
          '</div>' + chips +
        '</div>' +
        '<div class="list">' + (rows || '<div class="empty">没有工单</div>') + '</div>';

      view.querySelectorAll('[data-status]').forEach(function (b) {
        b.addEventListener('click', function () { state.queueStatus = b.getAttribute('data-status'); renderQueue(view); });
      });
      view.querySelectorAll('[data-kind]').forEach(function (b) {
        b.addEventListener('click', function () { state.queueKind = b.getAttribute('data-kind'); renderQueue(view); });
      });
      $('nav-count').textContent = data.counts.all || '';
    });
  }

  /* ------------------------------ 工单 ------------------------------ */

  function sourceHtml(data) {
    var s = data.source;
    if (!s) return '<div class="card"><h3>来源</h3><p class="hint">来源数据缺失</p></div>';
    if (data.case.kind === 'report') {
      var target = s.target;
      return '<div class="card"><h3>举报内容</h3>' +
        '<dl class="kv">' +
          '<dt>原因</dt><dd>' + esc(s.reason) + '</dd>' +
          '<dt>举报人</dt><dd>' + esc(s.reporterName || '—') + '</dd>' +
          '<dt>对象</dt><dd>' + esc(s.targetType) + ' · ' + esc(s.targetId) + '</dd>' +
          '<dt>补充</dt><dd>' + esc(s.note || '无') + '</dd>' +
          '<dt>证据</dt><dd>' + (s.evidence && s.evidence.length ? s.evidence.length + ' 张' : '无') + '</dd>' +
        '</dl>' +
        (target ? '<p class="quote">' + esc(target.text || '（无正文）') + '</p>' : '') +
        (target ? '<p class="hint">当前状态：' + esc(target.status) + '</p>' : '') +
        '</div>';
    }
    if (data.case.kind === 'appeal') {
      var r = s.review || {};
      return '<div class="card"><h3>被申诉评价</h3>' +
        '<dl class="kv">' +
          '<dt>订单</dt><dd>' + esc(r.orderId || '—') + '</dd>' +
          '<dt>总评分</dt><dd>' + esc(r.overall || '—') + ' 星</dd>' +
          '<dt>评价状态</dt><dd>' + esc(r.status || '—') + ' · ' + esc(r.appealStatus || '—') + '</dd>' +
          '<dt>申诉人</dt><dd>' + esc(data.case.subjectName || '—') + '</dd>' +
        '</dl>' +
        '<p class="quote">' + esc(r.text || '（无文字）') + '</p>' +
        '<h3 style="margin-top:16px">申诉理由</h3>' +
        '<p class="quote">' + esc(s.reason || '') + '</p>' +
        '</div>';
    }
    var o = s.order || {};
    return '<div class="card"><h3>订单</h3>' +
      '<dl class="kv">' +
        '<dt>订单号</dt><dd>' + esc(o.orderId || data.case.refId) + '</dd>' +
        '<dt>状态</dt><dd>' + esc(o.status || '—') + '</dd>' +
        '<dt>服务</dt><dd>' + esc(o.serviceType || '—') + ' · ' + esc(o.serviceDate || '') + '</dd>' +
        '<dt>宠物</dt><dd>' + esc(o.petName || '—') + '</dd>' +
        '<dt>区域</dt><dd>' + esc([o.district, o.areaText].filter(Boolean).join(' ') || '—') + '</dd>' +
        '<dt>发起人</dt><dd>' + esc(o.ownerName || '—') + '</dd>' +
      '</dl>' +
      (s.note ? '<p class="quote">' + esc(s.note) + '</p>' : '') +
      '<p class="notice">平台只记录事实与建议，不裁定费用、赔付或责任。</p>' +
      '</div>';
  }

  function sensitiveHtml(data) {
    var pets = data.subjectPets || [];
    var order = data.source && data.source.order ? data.source.order : null;
    var orderId = order ? order.orderId : '';
    // 健康资料只在履约争议/异常单、且订单已进入照护时可调阅；宠物属于当事人不构成授权
    var careOrderId = ['dispute', 'abnormal_order'].indexOf(data.case.kind) >= 0 &&
      order && ['in_progress', 'completed'].indexOf(order.status) >= 0 ? order.orderId : '';
    var items = [];
    if (careOrderId && order.petId) {
      items.push('<div class="sensitive-row"><span>健康摘要（仅过敏史）· <b>' +
        esc(order.petName || '本单宠物') + '</b></span>' +
        '<button class="btn" data-field="health" data-pet="' + esc(order.petId) + '" data-order="' + esc(careOrderId) + '">调阅</button></div>');
      var rest = pets.filter(function (p) { return p.id !== order.petId; });
      if (rest.length) {
        items.push('<p class="hint">不在本单的宠物（' + rest.map(function (p) { return esc(p.name); }).join('、') +
          '）不属照护核实范围，不可调阅。</p>');
      }
    } else if (pets.length) {
      items.push('<p class="hint">本工单不涉及照护核实，健康资料不可调阅；举报与评价申诉一律不开放。</p>');
    }
    if (orderId) {
      items.push('<div class="sensitive-row"><span>详细地址（模糊区域）</span>' +
        '<button class="btn" data-field="address" data-order="' + esc(orderId) + '">调阅</button></div>');
    }
    return '<div class="card"><h3>当事人</h3>' +
      '<dl class="kv">' +
        '<dt>昵称</dt><dd>' + esc(data.subject ? data.subject.nickname : '—') + '</dd>' +
        '<dt>加入时间</dt><dd>' + esc(M.formatTime(data.subject && data.subject.joinedAt)) + '</dd>' +
        '<dt>账号状态</dt><dd>' + esc(data.subject ? data.subject.status : '—') + '</dd>' +
      '</dl>' +
      '<h3 style="margin-top:16px">敏感字段</h3>' +
      '<div class="sensitive">' + (items.join('') || '<p class="hint">该工单没有可调阅的字段</p>') + '</div>' +
      '<div id="sensitive-out"></div>' +
      '<p class="notice">调阅需先认领工单；健康资料只在履约争议/异常单中按本单宠物调阅。每次读取与拒绝都会写入审计。</p>' +
      '</div>';
  }

  function decisionHtml(data) {
    var c = data.case;
    if (c.decision) {
      return '<div class="card"><h3>处置结果</h3>' +
        '<dl class="kv">' +
          '<dt>结论</dt><dd>' + esc(c.decision.actionLabel) + '</dd>' +
          '<dt>理由</dt><dd>' + esc(c.decision.reason) + '</dd>' +
          '<dt>处理人</dt><dd>' + esc(c.decision.operator || '—') + '</dd>' +
          '<dt>时间</dt><dd>' + esc(M.formatTime(c.decision.at)) + '</dd>' +
        '</dl><p class="notice">处置不可撤回；当事人已收到结果通知。</p></div>';
    }
    if (c.status !== 'open') return '<div class="card"><h3>处置结果</h3><p class="hint">工单已结束</p></div>';
    var actions = data.allowedActions.map(function (a, i) {
      return '<label><input type="radio" name="action" value="' + esc(a.key) + '"' + (i === 0 ? '' : '') + '>' +
        '<span>' + esc(a.label) + '</span></label>';
    }).join('');
    return '<div class="card"><h3>处置</h3>' +
      '<form id="decision-form">' +
        '<div class="actions">' + actions + '</div>' +
        '<div class="field"><label for="decision-reason">理由（必填，5–300 字）</label>' +
          '<textarea id="decision-reason" maxlength="300"></textarea>' +
          '<div class="error-text" id="decision-error"></div></div>' +
        '<button class="btn btn-primary btn-block" type="submit">提交处置</button>' +
      '</form>' +
      (c.kind === 'dispute' || c.kind === 'abnormal_order'
        ? '<p class="notice">不提供赔偿、退款或责任判定选项。</p>' : '') +
      '</div>';
  }

  function timelineHtml(data) {
    if (!data.events || !data.events.length) return '';
    var items = data.events.map(function (e) {
      var label = { created: '创建', assigned: '认领', decision: '处置', auto: '系统' }[e.type] || e.type;
      return '<li>' + esc(M.formatTime(e.at)) + ' · ' + esc(label) + (e.actor ? ' · ' + esc(e.actor) : '') +
        (e.note ? ' · ' + esc(e.note) : '') + '</li>';
    }).join('');
    return '<div class="card"><h3>流转</h3><ul class="plain-list">' + items + '</ul></div>';
  }

  function renderCase(view, id) {
    return api('GET', '/api/ops/cases/' + encodeURIComponent(id)).then(function (data) {
      var c = data.case;
      var mine = c.assigneeId === state.staff.id;
      // 认领是排他的：别人已认领时审核员只能等管理员改派，管理员可接管
      var claim = '';
      if (c.status === 'open' && !mine) {
        if (!c.assigneeName) claim = '<button class="btn" id="claim">认领工单</button>';
        else if (state.staff.role === 'admin') claim = '<button class="btn" id="claim">接管工单</button>';
        else claim = '<span class="hint">已由 ' + esc(c.assigneeName) + ' 认领，调阅与处置请找管理员改派。</span>';
      }
      view.innerHTML =
        '<a class="back" href="#/queue">← 返回队列</a>' +
        '<div class="detail-head">' +
          '<h2>' + esc(c.title) + '</h2>' +
          '<div class="detail-meta">' +
            '<span>' + esc(M.kindLabel(c.kind)) + '</span>' +
            '<span>' + esc(c.id) + '</span>' +
            '<span>创建 ' + esc(M.formatTime(c.createdAt)) + '</span>' +
            '<span>' + (c.assigneeName ? '处理人 ' + esc(c.assigneeName) : '未认领') + '</span>' +
          '</div>' +
        '</div>' +
        '<div class="columns">' +
          '<div>' + sourceHtml(data) + timelineHtml(data) + '</div>' +
          '<div>' + decisionHtml(data) + sensitiveHtml(data) + '</div>' +
        '</div>' +
        '<div style="margin-top:12px">' + claim + '</div>';

      if ($('claim')) {
        $('claim').addEventListener('click', function () {
          api('POST', '/api/ops/cases/' + encodeURIComponent(c.id) + '/assign', {})
            .then(function () { toast('已认领'); renderCase(view, c.id); })
            .catch(function (err) { toast(err.message); });
        });
      }

      var form = $('decision-form');
      if (form) {
        form.addEventListener('submit', function (e) {
          e.preventDefault();
          var picked = form.querySelector('input[name="action"]:checked');
          var action = picked ? picked.value : '';
          var reason = $('decision-reason').value;
          var check = M.validateDecision(action, reason);
          $('decision-error').textContent = '';
          form.querySelectorAll('textarea').forEach(function (t) { t.classList.remove('field-error'); });
          if (!check.ok) {
            if (check.fields.reason) {
              $('decision-error').textContent = check.fields.reason;
              $('decision-reason').classList.add('field-error');
            }
            if (check.fields.action) toast(check.fields.action);
            return;
          }
          var submit = form.querySelector('button[type="submit"]');
          submit.disabled = true;
          api('POST', '/api/ops/cases/' + encodeURIComponent(c.id) + '/decision', { action: action, reason: reason })
            .then(function () { toast('处置已提交'); renderCase(view, c.id); })
            .catch(function (err) { toast(err.message); submit.disabled = false; });
        });
      }

      view.querySelectorAll('[data-field]').forEach(function (btn) {
        btn.addEventListener('click', function () {
          var field = btn.getAttribute('data-field');
          var query = 'field=' + encodeURIComponent(field);
          if (btn.getAttribute('data-pet')) query += '&petId=' + encodeURIComponent(btn.getAttribute('data-pet'));
          if (btn.getAttribute('data-order')) query += '&orderId=' + encodeURIComponent(btn.getAttribute('data-order'));
          api('GET', '/api/ops/cases/' + encodeURIComponent(c.id) + '/subject?' + query)
            .then(function (res) {
              var body = '<p class="quote">' + esc(JSON.stringify(res.value)) + '</p>';
              if (res.necessity) body += '<p class="hint">' + esc(res.necessity) + '</p>';
              $('sensitive-out').innerHTML = body;
              toast('已调阅，已记审计');
            })
            .catch(function (err) {
              var hint = denialText(err);
              $('sensitive-out').innerHTML = '<p class="notice danger">' + esc(hint) + '</p>';
              toast(hint);
            });
        });
      });
    });
  }

  /* ------------------------------ 账号 ------------------------------ */

  function renderAccounts(view) {
    return api('GET', '/api/ops/accounts').then(function (data) {
      var rows = data.items.map(function (a) {
        return '<tr><td><a href="#/account/' + encodeURIComponent(a.id) + '">' + esc(a.nickname) + '</a></td>' +
          '<td class="mono">' + esc(M.formatTime(a.joinedAt)) + '</td>' +
          '<td class="mono">' + a.postCount + '</td>' +
          '<td class="mono">' + a.requestCount + '</td>' +
          '<td>' + (a.status === 'normal' ? '<span class="tag">正常</span>' : '<span class="tag warn">' + esc(a.status) + '</span>') + '</td></tr>';
      }).join('');
      view.innerHTML =
        '<div class="topbar"><h2>账号</h2><span class="sub">不含运营账号；处置需填写理由</span></div>' +
        '<div class="card"><table class="grid"><thead><tr><th>昵称</th><th>加入</th><th>帖子</th><th>需求</th><th>状态</th></tr></thead>' +
        '<tbody>' + (rows || '<tr><td colspan="5" class="hint">暂无账号</td></tr>') + '</tbody></table></div>';
    });
  }

  function renderAccount(view, id) {
    return api('GET', '/api/ops/accounts/' + encodeURIComponent(id)).then(function (data) {
      var a = data.account;
      var sanction = a.sanction;
      var pets = (data.pets || []).map(function (p) {
        return '<div class="sensitive-row"><span>健康摘要 · <b>' + esc(p.name) + '</b></span>' +
          '<button class="btn" data-attempt="health">尝试调阅</button></div>';
      }).join('');
      var cases = data.cases.map(function (c) {
        return '<li><a href="#/case/' + encodeURIComponent(c.id) + '">' + esc(c.title) + '</a> · ' +
          esc(M.formatTime(c.createdAt)) + ' · ' + (c.decision ? '已处理' : '待处理') + '</li>';
      }).join('');
      view.innerHTML =
        '<a class="back" href="#/accounts">← 返回账号</a>' +
        '<div class="detail-head"><h2>' + esc(a.nickname) + '</h2>' +
          '<div class="detail-meta"><span>' + esc(a.id) + '</span><span>加入 ' + esc(M.formatTime(a.joinedAt)) + '</span>' +
          '<span>状态 ' + esc(a.status) + '</span></div></div>' +
        '<div class="columns"><div>' +
          '<div class="card"><h3>敏感字段</h3><div class="sensitive">' + (pets || '<p class="hint">没有宠物档案</p>') +
            '<div class="sensitive-row"><span>详细地址</span><button class="btn" data-attempt="address">尝试调阅</button></div>' +
          '</div><p class="notice">没有绑定工单时一律拒绝，拒绝也会写入审计。</p></div>' +
          '<div class="card"><h3>相关工单</h3><ul class="plain-list">' + (cases || '<li>无</li>') + '</ul></div>' +
        '</div><div>' +
          '<div class="card"><h3>处置</h3>' +
            (sanction
              ? '<dl class="kv"><dt>当前</dt><dd>' + esc(sanction.type) + '</dd><dt>理由</dt><dd>' + esc(sanction.reason) + '</dd>' +
                '<dt>到期</dt><dd>' + esc(sanction.expiresAt ? M.formatTime(sanction.expiresAt) : '不自动解除') + '</dd></dl>' +
                '<form id="lift-form"><div class="field"><label for="lift-reason">解除理由</label><input id="lift-reason" type="text"></div>' +
                '<button class="btn btn-block" type="submit">解除处置</button></form>'
              : '<form id="sanction-form">' +
                '<div class="field"><label for="sanction-type">处置方式</label><select id="sanction-type">' +
                  '<option value="">请选择</option><option value="warn">警告</option>' +
                  '<option value="restrict">限制发布</option><option value="mute">限制发言</option>' +
                  '<option value="ban">封禁账号（仅管理员）</option></select></div>' +
                '<div class="field"><label for="sanction-days">限制天数（1–30）</label><input id="sanction-days" type="number" min="1" max="30" value="7"></div>' +
                '<div class="field"><label for="sanction-reason">理由（必填）</label><textarea id="sanction-reason" maxlength="300"></textarea></div>' +
                '<div class="error-text" id="sanction-error"></div>' +
                '<button class="btn btn-primary btn-block" type="submit">提交处置</button></form>') +
          '</div>' +
        '</div></div>';

      view.querySelectorAll('[data-attempt]').forEach(function (btn) {
        btn.addEventListener('click', function () {
          api('GET', '/api/ops/accounts/' + encodeURIComponent(a.id) + '/sensitive?field=' + btn.getAttribute('data-attempt'))
            .then(function () { toast('已调阅'); })
            .catch(function (err) { toast(denialText(err)); });
        });
      });

      if ($('sanction-form')) {
        $('sanction-form').addEventListener('submit', function (e) {
          e.preventDefault();
          var type = $('sanction-type').value;
          var days = $('sanction-days').value;
          var reason = $('sanction-reason').value;
          var check = M.validateSanction(type, reason, days);
          $('sanction-error').textContent = '';
          if (!check.ok) { $('sanction-error').textContent = Object.values(check.fields)[0]; return; }
          api('POST', '/api/ops/users/' + encodeURIComponent(a.id) + '/sanctions', { type: type, days: Number(days), reason: reason })
            .then(function () { toast('已处置'); renderAccount(view, a.id); })
            .catch(function (err) { $('sanction-error').textContent = err.message; });
        });
      }

      if ($('lift-form')) {
        $('lift-form').addEventListener('submit', function (e) {
          e.preventDefault();
          var reason = $('lift-reason').value;
          if (Array.from(reason.trim()).length < 5) { toast('请填写至少 5 个字的理由'); return; }
          api('POST', '/api/ops/users/' + encodeURIComponent(a.id) + '/sanctions/lift', { reason: reason })
            .then(function () { toast('已解除'); renderAccount(view, a.id); })
            .catch(function (err) { toast(err.message); });
        });
      }
    });
  }

  /* ------------------------------ 规则 ------------------------------ */

  function renderRules(view) {
    return api('GET', '/api/ops/rules').then(function (data) {
      var cur = data.current;
      var items = cur ? cur.items.map(function (r) {
        return '<tr><td class="mono">' + esc(r.ruleNo) + '</td><td>' + esc(r.label) + '</td>' +
          '<td>' + esc(r.level) + '</td><td>' + esc(r.action) + '</td><td class="mono">' + r.hits30d + '</td></tr>';
      }).join('') : '';
      var history = data.history.map(function (h) {
        return '<li><b>' + esc(h.version) + '</b> · ' + esc(M.formatTime(h.effectiveAt)) + ' · ' +
          esc(h.publisher) + ' · ' + esc(h.changes) + '</li>';
      }).join('');
      view.innerHTML =
        '<div class="topbar"><h2>规则版本</h2><span class="sub">' + esc(data.note) + '</span></div>' +
        (cur
          ? '<div class="card"><h3>当前 ' + esc(cur.version) + ' · ' + esc(M.formatTime(cur.effectiveAt)) + ' · ' + esc(cur.publisher) + '</h3>' +
            '<table class="grid"><thead><tr><th>编号</th><th>规则</th><th>级别</th><th>命中动作</th><th>近 30 天</th></tr></thead><tbody>' + items + '</tbody></table></div>'
          : '<div class="card"><p class="hint">尚无规则版本</p></div>') +
        '<div class="card"><h3>变更记录</h3><ul class="plain-list">' + (history || '<li>无</li>') + '</ul></div>' +
        (state.staff.role === 'admin'
          ? '<div class="card"><h3>发布新版本</h3><form id="rule-form">' +
              '<div class="field"><label for="rule-changes">本次变更说明</label><textarea id="rule-changes" maxlength="300"></textarea></div>' +
              '<div class="error-text" id="rule-error"></div>' +
              '<button class="btn btn-primary" type="submit">发布</button></form>' +
              '<p class="notice">新版本复制当前规则条目，旧版本保留不可改。</p></div>'
          : '');
      if ($('rule-form')) {
        $('rule-form').addEventListener('submit', function (e) {
          e.preventDefault();
          var changes = $('rule-changes').value;
          if (Array.from(changes.trim()).length < 5) { $('rule-error').textContent = '请填写至少 5 个字的变更说明'; return; }
          api('POST', '/api/ops/rules/versions', { changes: changes })
            .then(function () { toast('已发布'); renderRules(view); })
            .catch(function (err) { $('rule-error').textContent = err.message; });
        });
      }
    });
  }

  /* ------------------------------ 审计 ------------------------------ */

  function renderAudit(view) {
    return api('GET', '/api/ops/audit?tab=' + state.auditTab).then(function (data) {
      var head = state.auditTab === 'access'
        ? '<tr><th>时间</th><th>操作者</th><th>字段</th><th>对象</th><th>结果</th><th>原因</th></tr>'
        : '<tr><th>时间</th><th>操作者</th><th>动作</th><th>对象</th><th>结果</th><th>说明</th></tr>';
      var rows = data.items.map(function (r) {
        if (state.auditTab === 'access') {
          return '<tr><td class="mono">' + esc(M.formatTime(r.at)) + '</td><td>' + esc(r.operator || '—') + '</td>' +
            '<td>' + esc(r.field) + '</td><td class="mono">' + esc(r.subjectId) + '</td>' +
            '<td>' + (r.result === 'allowed' ? '<span class="tag ok">允许</span>' : '<span class="tag warn">拒绝</span>') + '</td>' +
            '<td>' + esc(r.reason || '—') + '</td></tr>';
        }
        return '<tr><td class="mono">' + esc(M.formatTime(r.at)) + '</td><td>' + esc(r.operator || '—') + '</td>' +
          '<td>' + esc(r.action) + '</td><td class="mono">' + esc(r.targetId || r.caseId || '—') + '</td>' +
          '<td>' + (r.result === 'ok' ? '<span class="tag ok">成功</span>' : '<span class="tag warn">' + esc(r.result) + '</span>') + '</td>' +
          '<td>' + esc(r.detail || '—') + '</td></tr>';
      }).join('');
      view.innerHTML =
        '<div class="topbar"><h2>审计</h2><span class="sub">访问与处置均留痕，不记录正文与密码</span></div>' +
        '<div class="toolbar"><div class="tabs">' +
          '<button class="tab' + (state.auditTab === 'access' ? ' active' : '') + '" data-tab="access">敏感访问</button>' +
          '<button class="tab' + (state.auditTab === 'actions' ? ' active' : '') + '" data-tab="actions">操作记录</button>' +
        '</div></div>' +
        '<div class="card"><table class="grid"><thead>' + head + '</thead><tbody>' +
        (rows || '<tr><td colspan="6" class="hint">暂无记录</td></tr>') + '</tbody></table></div>';
      view.querySelectorAll('[data-tab]').forEach(function (b) {
        b.addEventListener('click', function () { state.auditTab = b.getAttribute('data-tab'); renderAudit(view); });
      });
    });
  }

  /* ------------------------------ 启动 ------------------------------ */

  function boot() {
    if (!state.token) return showLogin();
    api('GET', '/api/ops/me')
      .then(function (data) {
        state.staff = data.staff;
        showApp();
        if (!location.hash) location.hash = '#/queue';
        route();
        refreshNavCount();
      })
      .catch(function () { showLogin(); });
  }

  boot();
})();
