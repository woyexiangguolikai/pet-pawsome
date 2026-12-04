/* T18 · 交付清单（/index）与走查卡（/flow） */
(function () {
  const A = window.App;
  const { Router, I, esc, S } = A;

  const VERSION = { proto: 'proto v1.0', data: 'cz-1.0.6', frozen: '2026-12-04' };

  const GROUPS = [
    {
      t: '主页面（四 Tab）',
      items: [
        ['/home', 'T00 首页', '宠物主角、约遛狗面板、社区轨、服务入口'],
        ['/community', 'T04 社区', '推荐/关注、话题、发布器'],
        ['/services', 'T06 服务大厅', '类型/时间/区域筛选、需求卡'],
        ['/me', 'T01 我的', '信用块、列表入口、设置']
      ]
    },
    {
      t: '宠物档案',
      items: [
        ['/pets', 'T02 档案列表', '排序、归档分组、空态'],
        ['/pet/new', 'T02 新建档案', '校验名字/生日/体重'],
        ['/pet/p_buding', 'T02 档案详情', '健康、服务记录、可见性入口'],
        ['/pet/p_buding/health', 'T03 健康信息', '疫苗驱虫、病历、用药'],
        ['/pet/p_buding/reminders', 'T03 提醒', '订阅授权、拒绝后仍站内'],
        ['/pet/p_buding/visibility', 'T03 可见性与授权', '三档可见性、撤销授权']
      ]
    },
    {
      t: '需求与撮合',
      items: [
        ['/request/new', 'T06 发布需求', '南宁范围、时间校验、0 元确认'],
        ['/request/r_1', 'T06 需求详情', '未确认时地址脱敏'],
        ['/request/r_1/apply', 'T07 申请接单', '黑名单与重复申请拦截'],
        ['/apply/list', 'T07 我的申请', '状态分组、撤回'],
        ['/request/r_1/manage', 'T08 申请人比较', '原子确认、其余置未选中'],
        ['/requests', 'T08 我发布的', '按状态分组']
      ]
    },
    {
      t: '订单与评价',
      items: [
        ['/order/r_3', 'T10 订单详情', '状态机、取消、完成'],
        ['/order/r_3/chat', 'T09 会话', '地址分享、健康授权'],
        ['/review/r_5', 'T11 评价', '双向维度、双盲公开'],
        ['/review/r_6/appeal', 'T11 申诉', '7 天窗口、处理结果']
      ]
    },
    {
      t: '消息、安全与设置',
      items: [
        ['/messages', 'T12 消息中心', '通知/会话、全部已读'],
        ['/notification/n_2', 'T12 通知详情', '读业务实时状态'],
        ['/report/new?target=post&id=po_2', 'T13 举报表单', '原因、证据、失败保留输入'],
        ['/report/list', 'T13 举报记录', '待处理/已处理'],
        ['/blocklist', 'T13 黑名单', '解除后恢复'],
        ['/settings', 'T13 设置', '账号、隐私、协议、注销']
      ]
    },
    {
      t: '运营端（独立页面）',
      items: [
        ['ops.html#/queue', 'T14 工单队列', '举报/申诉/争议'],
        ['ops.html#/accounts', 'T15 账号治理', '限制、封禁、解除'],
        ['ops.html#/rules-mgmt', 'T15 规则与版本', '规则清单、变更记录'],
        ['ops.html#/anomalies', 'T15 异常需求', '只标记不判责'],
        ['ops.html#/audit', 'T15 审计', '操作者、理由、时间']
      ]
    }
  ];

  const OPEN = [
    '24 小时自动完成与待接单自动失效由演示时钟触发，未接真实定时任务',
    '订阅消息、机审、举报处理均为本地模拟，未接服务端',
    '信用分、好评率取历史聚合值，计算口径待产品确认',
    '头像为昵称首字兜底，无真实图床上传',
    '条款文本为占位内容，上线前需法务复核',
    '运营端鉴权为演示账号，无真实权限体系'
  ];

  const STEPS = [
    ['1', '新建宠物档案', '我的 → 宠物档案 → 新增', '/pets', '小满'],
    ['2', '发布需求', '首页 → 约遛狗 → 发布', '/home', '小满'],
    ['3', '两位邻居申请', '服务大厅 → 需求 → 申请接单', '/services', '阿柚 / 老周'],
    ['4', '选人确认', '我发布的 → 比较申请人 → 选择', '/requests', '小满'],
    ['5', '会话沟通', '订单 → 发消息 → 分享地址', '/order/r_3/chat', '双方'],
    ['6', '履约完成', '订单 → 标记开始 → 申请完成 → 确认', '/order/r_3', '双方'],
    ['7', '双向评价', '订单 → 去评价 → 打分提交', '/review/r_10', '双方'],
    ['8', '回到主页核对', '我的 → 宠物数 / 发布数', '/me', '小满']
  ];

  const LOOPS = [
    ['取消而后互评', '订单 r_6 双方同意取消 → 双方提交取消后评价（不计入好评率）', '/order/r_6'],
    ['内容举报闭环', '帖子更多 → 举报 → 举报记录 → 运营处置 → 作者收到通知', '/report/list'],
    ['评价申诉闭环', '被评价方申诉 → 运营裁决 → 当事人看到结果', '/review/r_10/appeal']
  ];

  Router.add('/index', () => ({
    title: '交付清单',
    noTab: true,
    html: `${A.nav('交付清单')}
    <div class="card solid" style="margin-top:2px">
      <div class="between"><b style="font-size:14px">原型冻结版本</b><span class="tag mint">${esc(VERSION.proto)}</span></div>
      <div class="kv" style="margin-top:10px"><dt>数据版本</dt><dd>${esc(VERSION.data)}</dd></div>
      <div class="kv"><dt>冻结日期</dt><dd>${esc(VERSION.frozen)}</dd></div>
      <div class="kv"><dt>验收结果</dt><dd>116 / 116 通过</dd></div>
      <div class="kv"><dt>开发 issue</dt><dd>0（未开始）</dd></div>
    </div>

    <div class="card" style="margin-top:12px">
      <div class="card-head"><b>入口</b></div>
      <button class="row" data-act="go" data-to="/flow"><span class="rl"><b>走查卡</b><small>主链路 8 步与三个闭环</small></span><span class="rv">${I.chev}</span></button>
      <a class="row" href="ops.html" target="_blank" style="text-decoration:none;color:inherit"><span class="rl"><b>运营工作台</b><small>举报 / 申诉 / 争议 / 治理</small></span><span class="rv">↗</span></a>
    </div>

    ${GROUPS.map(g => `<div class="sec tight"><b>${esc(g.t)}</b><span>${g.items.length}</span></div>
      <div class="list">
        ${g.items.map(([to, name, desc]) => to.startsWith('ops')
          ? `<a class="row" href="${esc(to)}" target="_blank" style="text-decoration:none;color:inherit"><span class="rl"><b>${esc(name)}</b><small>${esc(desc)}</small></span><span class="rv" style="color:var(--faint)">↗</span></a>`
          : `<button class="row" data-act="go" data-to="${esc(to)}"><span class="rl"><b>${esc(name)}</b><small>${esc(desc)}</small></span><span class="rv">${I.chev}</span></button>`).join('')}
      </div>`).join('')}

    <div class="sec"><b>模拟态与待确认</b><span>${OPEN.length}</span></div>
    <div class="card">
      ${OPEN.map((t, i) => `<div class="kv" style="padding:9px 0"><dt style="flex:none;width:22px;color:var(--faint)">${i + 1}</dt>
        <dd style="text-align:left;font-weight:450;color:var(--ink-2)">${esc(t)}</dd></div>`).join('')}
    </div>
    <div class="form-note" style="margin-top:14px">完整记录见 output/prototype/验收索引.md（每条含角色、链接、复现步骤与截图）。</div>
    <div style="height:6px"></div>`
  }), { noTab: true });

  Router.add('/flow', () => ({
    title: '走查卡',
    noTab: true,
    html: `${A.nav('走查卡')}
    <div class="card solid" style="margin-top:2px">
      <b style="font-size:14px">主链路：从建档到互评</b>
      <p style="margin-top:8px;font-size:12.5px;line-height:1.7;color:var(--dim)">
        按顺序点完这一列即可覆盖发布方与接单方的全部关键状态。角色切换在左侧演示控制台。
      </p>
    </div>
    ${STEPS.map(s => `<div class="card" style="margin-top:10px">
      <div class="between"><span class="tag apr">第 ${s[0]} 步</span><span class="tiny" style="color:var(--faint)">${esc(s[4])}</span></div>
      <b style="display:block;margin-top:8px;font-size:13.5px">${esc(s[1])}</b>
      <p style="margin-top:4px;font-size:12px;color:var(--dim)">${esc(s[2])}</p>
      <button class="btn btn-ghost btn-sm" style="margin-top:10px" data-act="go" data-to="${esc(s[3])}">打开页面</button>
    </div>`).join('')}

    <div class="sec"><b>另外三个闭环</b><span>${LOOPS.length}</span></div>
    ${LOOPS.map(l => `<div class="card" style="margin-top:10px">
      <b style="font-size:13.5px">${esc(l[0])}</b>
      <p style="margin-top:5px;font-size:12px;line-height:1.65;color:var(--dim)">${esc(l[1])}</p>
      <button class="btn btn-ghost btn-sm" style="margin-top:10px" data-act="go" data-to="${esc(l[2])}">从这里开始</button>
    </div>`).join('')}

    <div class="notice" style="margin-top:14px">${I.info}<span>运营端闭环需要在新标签打开 <b>ops.html</b>，账号 ops / ops2026，处置结果会实时写回小程序侧。</span></div>
    <div style="height:6px"></div>`
  }), { noTab: true });

  // 版本信息留给验收脚本读取
  window.PROTO_VERSION = VERSION;
})();
