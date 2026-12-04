/* 验收场景：每条对应派工单的一个步骤，真实点击 + 截图 + 断言 */
module.exports = [
  /* ---------------- T00 ---------------- */
  {
    id: 'T00-1', title: '首页与 v2 基线逐像素对照', route: '/home',
    setup: [['eval', 'App.S.reset(true); App.S.state.session.loggedIn=false; App.S.state.session.userId=""; App.save(); App.render(); return true']],
    steps: [
      ['shot', 'T00-home-390'],
      ['text', '.hero h1', '布丁'],
      ['has', '.hero .meta', '金渐层'],
      ['count', '.tabbar .tab', 4],
      ['has', '.wide .t', '约遛狗'],
      ['count', '.rail .post', 4]
    ]
  },
  {
    id: 'T00-2', title: '切换宠物后首页主角与面板同步', route: '/home',
    steps: [
      ['click', '.switch .pill:nth-child(2)'],
      ['text', '.hero h1', '橘子'],
      ['shot', 'T00-switch-juzi'],
      ['click', '[data-act="openWalk"]'],
      ['has', '.sheet h2', '橘子'],
      ['shot', 'T00-sheet-juzi']
    ]
  },
  {
    id: 'T00-3', title: '游客点写操作被登录拦截，拒绝后不提交', route: '/home',
    setup: [['eval', 'App.S.reset(true); App.S.state.session.loggedIn=false; App.save(); App.render(); return true']],
    steps: [
      ['click', '[data-act="openWalk"]'],
      ['click', '[data-act="quickPublish"]'],
      ['has', '.card h2', '宠爪日常'],
      ['shot', 'T00-login-gate'],
      ['click', '[data-act="denyLogin"]'],
      ['wait', 500],
      ['check', 'location.hash === "#/home"'],
      ['check', 'App.S.state.requests.length === 11'],
      ['shot', 'T00-denied-home']
    ]
  },
  {
    id: 'T00-4', title: '游客登录后回到原页并完成发布', route: '/home',
    setup: [['eval', 'App.S.reset(true); App.S.state.session.loggedIn=false; App.save(); App.render(); return true']],
    steps: [
      ['click', '[data-act="openWalk"]'],
      ['click', '[data-act="quickPublish"]'],
      ['click', '[data-act="allowLogin"]'],
      ['wait', 900],
      ['check', 'location.hash === "#/home"'],
      ['check', 'document.querySelector(".sheet").classList.contains("on")'],
      ['click', '[data-act="quickPublish"]'],
      ['wait', 400],
      ['check', 'App.S.state.requests.length === 12'],
      ['has', '.wide .s', '已发布'],
      ['shot', 'T00-published']
    ]
  },
  {
    id: 'T00-5', title: '375px 宽度复验首页', route: '/home', view: 375,
    steps: [
      ['shot', 'T00-home-375'],
      ['check', 'document.documentElement.scrollWidth <= 375']
    ]
  }
];

/* ---------------- T01 ---------------- */
module.exports.push(
  {
    id: 'T01-1', title: '我的主页与信用块', route: '/home',
    setup: [['eval', 'App.S.reset(true); App.S.state.session.loggedIn=true; App.S.state.session.userId="u_me"; App.save(); App.render(); return true']],
    steps: [
      ['hash', '/me'],
      ['wait', 400],
      ['text', '.phead h1', '小满'],
      ['has', '.phead .bio', '养了三只猫'],
      ['shot', 'T01-me'],
      ['has', '.credit', '完成率']
    ]
  },
  {
    id: 'T01-2', title: '修改简介后返回可见', route: '/me',
    steps: [
      ['click', '[data-act="go"][data-to="/me/edit"]'],
      ['wait', 400],
      ['type', '#bio', '住在青秀区，早晚各遛一次大熊'],
      ['click', 'button[type="submit"]'],
      ['wait', 600],
      ['check', 'location.hash === "#/me"'],
      ['has', '.phead .bio', '早晚各遛一次大熊'],
      ['shot', 'T01-bio-updated']
    ]
  },
  {
    id: 'T01-3', title: '他人主页无编辑入口与私密卡片', route: '/user/u_ayu',
    steps: [
      ['check', '!document.body.innerText.includes("编辑资料")'],
      ['check', '!document.body.innerText.includes("我的收藏")'],
      ['check', '!document.body.innerText.includes("举报记录")'],
      ['shot', 'T01-user-ayu'],
      ['click', '[data-act="go"][data-to="/user/u_ayu?tab=pets"]'],
      ['wait', 400],
      ['has', '.petcard b', '多多'],
      ['check', '!document.body.innerText.includes("豆豆")'],
      ['shot', 'T01-user-pets']
    ]
  },
  {
    id: 'T01-4', title: '无评价样本显示暂无记录', route: '/user/u_new?tab=reviews',
    steps: [
      ['has', '.credit', '暂无记录'],
      ['check', '!document.body.innerText.includes("0%")'],
      ['shot', 'T01-new-user']
    ]
  },
  {
    id: 'T01-5', title: '关注列表与我的收藏、我的帖子', route: '/me/follows',
    setup: [['eval', 'App.S.state.session.loggedIn=true; App.S.state.session.userId="u_me"; App.save(); App.render(); return true']],
    steps: [
      ['check', 'document.body.innerText.includes("阿柚")'],
      ['shot', 'T01-follows'],
      ['hash', '/me/saves'],
      ['wait', 300],
      ['count', '.pcard', 2],
      ['shot', 'T01-saves'],
      ['hash', '/me/posts'],
      ['wait', 300],
      ['count', '.pcard', 1],
      ['shot', 'T01-my-posts']
    ]
  }
);

/* ---------------- T02 ---------------- */
module.exports.push(
  {
    id: 'T02-1', title: '多宠列表', route: '/pets',
    setup: [['eval', 'App.S.reset(true); App.S.state.session.loggedIn=true; App.S.state.session.userId="u_me"; App.save(); App.render(); return true']],
    steps: [
      ['hash', '/pets'],
      ['wait', 300],
      ['count', '.petcard', 4],
      ['has', '.sec.tight b', '在养 3 只'],
      ['shot', 'T02-list']
    ]
  },
  {
    id: 'T02-2', title: '未来生日阻止保存，改为合法值后创建第二只', route: '/pets',
    steps: [
      ['click', '[data-act="go"][data-to="/pet/new"]'],
      ['wait', 400],
      ['type', '#name', '可乐'],
      ['type', '#breed', '柯基'],
      ['type', '#weight', '9.5'],
      ['eval', 'document.querySelector("#birthday").value="2027-08-01"; return true'],
      ['click', 'button[type="submit"]'],
      ['wait', 300],
      ['check', 'location.hash === "#/pet/new"'],
      ['has', '.err span', '生日不能晚于今天'],
      ['shot', 'T02-future-birthday'],
      ['eval', 'document.querySelector("#birthday").value="2024-03-02"; return true'],
      ['click', 'button[type="submit"]'],
      ['wait', 700],
      ['count', '.petcard', 5],
      ['shot', 'T02-created'],
      ['eval', 'document.querySelectorAll(".petcard")[3].click(); return true'],
      ['wait', 500],
      ['text', '.card.solid h2', '可乐']
    ]
  },
  {
    id: 'T02-3', title: '改体重后重新打开仍是该宠物', route: '/pet/p_daxiong',
    steps: [
      ['text', '.card.solid h2', '大熊'],
      ['click', '[data-act="go"][data-to="/pet/p_daxiong/edit"]'],
      ['wait', 400],
      ['type', '#weight', '33.5'],
      ['click', 'button[type="submit"]'],
      ['wait', 700],
      ['has', '.chips', '33.5 kg'],
      ['shot', 'T02-weight-updated']
    ]
  },
  {
    id: 'T02-4', title: '排序后打开第一只仍是正确档案', route: '/pets',
    steps: [
      ['click', '[data-act="go"][data-to="/pets?sort=1"]'],
      ['wait', 300],
      ['click', '[data-act="petDown"][data-id="p_buding"]'],
      ['wait', 300],
      ['shot', 'T02-sorting'],
      ['click', '[data-act="go"][data-to="/pets?sort=0"]'],
      ['wait', 300],
      ['check', 'document.querySelectorAll(".petcard")[0].querySelector("b").textContent.trim() === "橘子"'],
      ['hash', '/home'],
      ['wait', 300],
      ['hash', '/pets'],
      ['wait', 400],
      ['check', 'document.querySelectorAll(".petcard")[0].querySelector("b").textContent.trim() === "橘子"'],
      ['shot', 'T02-sorted']
    ]
  },
  {
    id: 'T02-5', title: '有关联服务只能归档', route: '/pet/p_daxiong',
    steps: [
      ['click', '[data-act="petMore"]'],
      ['wait', 500],
      ['has', '.sheet h2', '归档'],
      ['has', '.sheet .sub', '服务记录'],
      ['shot', 'T02-archive-confirm'],
      ['click', '[data-sheet="ok"]'],
      ['wait', 700],
      ['check', 'App.S.state.pets.find(p=>p.id==="p_daxiong").archived === true'],
      ['hash', '/pets'],
      ['wait', 400],
      ['has', '.sec.tight b', '在养 3 只'],
      ['check', 'document.body.innerText.includes("已归档")'],
      ['shot', 'T02-archived']
    ]
  },
  {
    id: 'T02-6', title: '无关联记录可删除并二次确认', route: '/pet/p_tmp',
    setup: [['eval', 'App.S.reset(true); App.S.state.session.loggedIn=true; App.S.state.session.userId="u_me"; App.S.state.pets.push({id:"p_tmp",ownerId:"u_me",name:"奶糖",species:"dog",breed:"柯基",gender:"公",birthday:"2024-06-01",weight:9.4,neutered:"已绝育",avatar:"",photos:[],visibility:"private",archived:false,updatedAt:"2026-12-04 10:00",health:{lastVaccine:"",nextVaccine:"",lastDeworm:"",nextDeworm:"",allergy:"",history:"",meds:[]},reminders:{vaccine:false,deworm:false,denied:false}}); App.save(); App.render(); return true']],
    steps: [
      ['click', '[data-act="petMore"]'],
      ['wait', 500],
      ['has', '.sheet h2', '删除'],
      ['shot', 'T02-delete-confirm'],
      ['click', '[data-sheet="ok"]'],
      ['wait', 700],
      ['check', '!App.S.state.pets.some(p=>p.id==="p_tmp")']
    ]
  }
);

/* ---------------- T03 ---------------- */
module.exports.push(
  {
    id: 'T03-1', title: '健康记录：过敏史与用药倒序', route: '/pet/p_buding/health',
    setup: [['eval', 'App.S.reset(true); App.S.state.session.loggedIn=true; App.S.state.session.userId="u_me"; App.save(); App.render(); return true']],
    steps: [
      ['check', 'document.body.innerText.includes("对海鲜类零食过敏")'],
      ['check', 'document.body.innerText.includes("赖氨酸 · 250mg")'],
      ['check', 'document.body.innerText.includes("不构成医疗诊断")'],
      ['shot', 'T03-health']
    ]
  },
  {
    id: 'T03-2', title: '编辑健康信息并保存', route: '/pet/p_buding/health',
    steps: [
      ['click', '[data-act="go"][data-to="/pet/p_buding/health?edit=1"]'],
      ['wait', 400],
      ['type', '#allergy', '对海鲜类零食过敏，会挠耳朵；乳糖不耐'],
      ['click', '[data-act="saveHealth"]'],
      ['wait', 400],
      ['check', 'document.body.innerText.includes("乳糖不耐")'],
      ['shot', 'T03-health-saved']
    ]
  },
  {
    id: 'T03-3', title: '疫苗与驱虫计划显示前 7 天与 1 天', route: '/pet/p_buding/reminders',
    steps: [
      ['check', 'document.querySelectorAll(".card")[0].innerText.includes("5月13日（前 7 天）")'],
      ['check', 'document.querySelectorAll(".card")[0].innerText.includes("5月19日（前 1 天）")'],
      ['check', 'document.querySelectorAll(".card")[1].innerText.includes("12月4日（前 7 天）")'],
      ['check', 'document.querySelectorAll(".card")[1].innerText.includes("12月10日（前 1 天）")'],
      ['shot', 'T03-reminders'],
      ['check', 'document.querySelectorAll(".sw.on").length === 2']
    ]
  },
  {
    id: 'T03-4', title: '拒绝订阅后的状态', route: '/pet/p_daxiong/reminders',
    steps: [
      ['click', '[data-act="toggleRemind"][data-kind="vaccine"]'],
      ['wait', 500],
      ['has', '.sheet h2', '疫苗到期提醒'],
      ['shot', 'T03-subscribe-sheet'],
      ['click', '[data-act="denyRemind"]'],
      ['wait', 500],
      ['has', '.form-note', '已拒绝订阅'],
      ['check', 'App.S.state.pets.find(p=>p.id==="p_daxiong").reminders.denied === true'],
      ['shot', 'T03-denied']
    ]
  },
  {
    id: 'T03-5', title: '主动同意订阅', route: '/pet/p_daxiong/reminders',
    steps: [
      ['click', '[data-act="toggleRemind"][data-kind="vaccine"]'],
      ['wait', 400],
      ['click', '[data-act="allowRemind"]'],
      ['wait', 500],
      ['check', 'App.S.state.pets.find(p=>p.id==="p_daxiong").reminders.vaccine === true'],
      ['check', 'document.querySelectorAll(".sw.on").length === 1'],
      ['shot', 'T03-allowed']
    ]
  },
  {
    id: 'T03-6', title: '改为私密后换账号不可读', route: '/pet/p_buding/visibility',
    steps: [
      ['click', '[data-act="setVisibility"][data-v="private"]'],
      ['wait', 400],
      ['check', 'App.S.state.pets.find(p=>p.id==="p_buding").visibility === "private"'],
      ['shot', 'T03-visibility-private'],
      ['eval', 'App.S.state.session.userId="u_ayu"; App.save(); location.hash="/user/u_me?tab=pets"; return true'],
      ['wait', 500],
      ['check', '[...document.querySelectorAll(".petcard b")].map(x=>x.textContent.trim()).join() === "橘子"'],
      ['shot', 'T03-other-account']
    ]
  },
  {
    id: 'T03-7', title: '服务授权与撤销授权', route: '/pet/p_buding/visibility',
    setup: [['eval', 'App.S.state.session.userId="u_me"; App.save(); return true']],
    steps: [
      ['hash', '/pet/p_buding/visibility'],
      ['wait', 400],
      ['check', 'document.body.innerText.includes("阿柚")'],
      ['shot', 'T03-grant'],
      ['click', '[data-act="revokeGrant"]'],
      ['wait', 500],
      ['click', '[data-sheet="ok"]'],
      ['wait', 500],
      ['check', 'App.S.state.grants[0].revokedAt !== null'],
      ['shot', 'T03-grant-revoked']
    ]
  }
);

/* ---------------- T04 ---------------- */
module.exports.push(
  {
    id: 'T04-1', title: '社区推荐流与话题入口', route: '/community',
    setup: [['eval', 'App.S.reset(true); App.S.state.session.loggedIn=true; App.S.state.session.userId="u_me"; App.save(); App.render(); return true']],
    steps: [
      ['count', '.pcard', 5],
      ['has', '.seg.plain button.on', '推荐'],
      ['shot', 'T04-feed'],
      ['click', '[data-act="go"][data-to="/topic/t_walk"]'],
      ['wait', 400],
      ['count', '.pcard', 1],
      ['has', '.pcard-txt', '青秀山'],
      ['shot', 'T04-topic']
    ]
  },
  {
    id: 'T04-2', title: '关注流仅显示所关注作者', route: '/community?tab=follow',
    steps: [
      ['count', '.pcard', 2],
      ['check', '[...document.querySelectorAll(".pcard-top b")].every(x=>x.textContent.trim()==="阿柚")'],
      ['shot', 'T04-follow']
    ]
  },
  {
    id: 'T04-3', title: '图片上限 9 张、无视频', route: '/compose',
    steps: [
      ['eval', 'for(let i=0;i<9;i++){ const b=document.querySelector("[data-act=addImg]"); if(b) b.click(); } return true'],
      ['wait', 400],
      ['count', '.grid3 .cell', 9],
      ['absent', '[data-act="addImg"]'],
      ['check', '!document.querySelector("video")'],
      ['click', '[data-act="rmImg"]'],
      ['wait', 300],
      ['count', '.grid3 .cell', 9],
      ['shot', 'T04-compose-9img']
    ]
  },
  {
    id: 'T04-4', title: '审核通过后进入详情并出现在推荐流', route: '/compose',
    setup: [['eval', 'App.S.reset(true); App.S.state.session.loggedIn=true; App.S.state.session.userId="u_me"; App.save(); App.render(); return true']],
    steps: [
      ['type', '#body', '橘子今天第一次上猫爬架，站稳了三秒。'],
      ['click', '[data-act="addImg"]'],
      ['wait', 300],
      ['click', '[data-act="pickTopic"][data-id="t_food"]'],
      ['wait', 300],
      ['click', '[data-act="publish"]'],
      ['wait', 700],
      ['check', 'location.hash.startsWith("#/post/")'],
      ['has', '.pcard-txt', '猫爬架'],
      ['shot', 'T04-published-detail'],
      ['hash', '/community'],
      ['wait', 400],
      ['has', '.pcard-txt', '猫爬架'],
      ['shot', 'T04-feed-new']
    ]
  },
  {
    id: 'T04-5', title: '命中屏蔽规则不进公开流', route: '/compose',
    steps: [
      ['type', '#body', '出闲置猫砂盆，加微信详聊'],
      ['click', '[data-act="publish"]'],
      ['wait', 500],
      ['has', '.sheet h2', '发布未通过'],
      ['has', '.sheet .sub', '站外引流'],
      ['shot', 'T04-blocked'],
      ['click', '[data-act="closeSheet"]'],
      ['wait', 300],
      ['check', '!App.S.state.posts.some(p=>p.text.includes("加微信"))'],
      ['hash', '/community'],
      ['wait', 400],
      ['check', '!document.body.innerText.includes("加微信")']
    ]
  },
  {
    id: 'T04-6', title: '审核服务不可用时标记审核中', route: '/compose',
    steps: [
      ['type', '#body', '换毛季梳毛记录 待检测'],
      ['click', '[data-act="publish"]'],
      ['wait', 700],
      ['check', 'App.S.state.posts[0].status === "reviewing"'],
      ['has', '.notice', '审核中'],
      ['shot', 'T04-reviewing'],
      ['hash', '/community'],
      ['wait', 400],
      ['check', '!document.body.innerText.includes("换毛季梳毛记录")']
    ]
  }
);

/* ---------------- T05 ---------------- */
module.exports.push(
  {
    id: 'T05-1', title: '帖子详情与三级评论线程', route: '/post/po_1',
    setup: [['eval', 'App.S.reset(true); App.S.state.session.loggedIn=true; App.S.state.session.userId="u_me"; App.save(); App.render(); return true']],
    steps: [
      ['count', '.cmt', 4],
      ['check', 'document.querySelector(".cmt[data-cid=\\"c4\\"]").style.marginLeft === "42px"'],
      ['shot', 'T05-detail'],
      ['shot', 'T05-detail-comments']
    ]
  },
  {
    id: 'T05-2', title: '回复一条回复并辨识目标', route: '/post/po_1',
    steps: [
      ['click', '.cmt[data-cid="c2"] [data-act="replyTo"]'],
      ['wait', 400],
      ['check', 'document.getElementById("cmt").placeholder.includes("回复 @阿柚")'],
      ['shot', 'T05-reply-target'],
      ['type', '#cmt', '那条缓坡确实更好走，下次一起。'],
      ['click', '[data-act="sendComment"]'],
      ['wait', 500],
      ['check', 'App.S.state.comments.find(c=>c.text.includes("那条缓坡")).parentId === "c2"'],
      ['check', 'document.querySelector(".cmt[data-cid=\\"c2\\"] .cmt-kids").innerText.includes("那条缓坡")'],
      ['shot', 'T05-reply-posted']
    ]
  },
  {
    id: 'T05-3', title: '删父评论保留后代占位', route: '/post/po_1',
    steps: [
      ['click', '.cmt[data-cid="c1"] [data-act="delComment"]'],
      ['wait', 500],
      ['has', '.sheet h2', '删除这条评论'],
      ['shot', 'T05-delete-confirm'],
      ['click', '[data-sheet="ok"]'],
      ['wait', 500],
      ['has', '.cmt[data-cid="c1"] .cmt-txt', '该评论已删除'],
      ['check', '!!document.querySelector(".cmt[data-cid=\\"c2\\"]")'],
      ['shot', 'T05-parent-deleted']
    ]
  },
  {
    id: 'T05-4', title: '点赞与收藏可撤销且收藏页同步', route: '/post/po_2',
    steps: [
      ['text', '.pcard-stat button', '11'],
      ['click', '[data-act="toggleLike"]'],
      ['wait', 300],
      ['text', '.pcard-stat button', '12'],
      ['click', '[data-act="toggleLike"]'],
      ['wait', 300],
      ['text', '.pcard-stat button', '11'],
      ['click', '[data-act="toggleSave"]'],
      ['wait', 400],
      ['hash', '/me/saves'],
      ['wait', 400],
      ['check', 'document.body.innerText.includes("阳台下午三点")'],
      ['shot', 'T05-save-synced']
    ]
  },
  {
    id: 'T05-5', title: '删除自己的帖子并二次确认', route: '/post/po_3',
    steps: [
      ['click', '[data-act="postMore"]'],
      ['wait', 400],
      ['has', '.sheet .row b', '删除帖子'],
      ['shot', 'T05-more-sheet'],
      ['click', '[data-act="delPost"]'],
      ['wait', 500],
      ['has', '.sheet h2', '删除这篇帖子'],
      ['click', '[data-sheet="ok"]'],
      ['wait', 600],
      ['check', 'App.S.state.posts.find(p=>p.id==="po_3").status === "deleted"'],
      ['check', 'location.hash === "#/community"']
    ]
  },
  {
    id: 'T05-6', title: '多图帖子呈现图集', route: '/compose',
    steps: [
      ['type', '#body', '三只的下午'],
      ['eval', 'for(let i=0;i<3;i++){ const b=document.querySelector("[data-act=addImg]"); if(b) b.click(); } return true'],
      ['wait', 300],
      ['click', '[data-act="publish"]'],
      ['wait', 700],
      ['count', '.grid3 .cell', 3],
      ['shot', 'T05-gallery']
    ]
  }
);

/* ---------------- T06 ---------------- */
module.exports.push(
  {
    id: 'T06-1', title: '服务大厅筛选与空态', route: '/services',
    setup: [['eval', 'App.S.reset(true); App.S.state.session.loggedIn=true; App.S.state.session.userId="u_me"; App.save(); App.render(); return true']],
    steps: [
      ['count', '.rcard', 3],
      ['shot', 'T06-hall'],
      ['hash', '/services?type=feed'],
      ['wait', 400],
      ['count', '.rcard', 1],
      ['has', '.rcard-meta', '南湖'],
      ['hash', '/services?area=%E5%85%B4%E5%AE%81%E5%8C%BA'],
      ['wait', 400],
      ['count', '.rcard', 0],
      ['has', '.empty b', '还没有需求'],
      ['shot', 'T06-empty']
    ]
  },
  {
    id: 'T06-2', title: '从首页弹层进入完整发布并带出宠物', route: '/home',
    steps: [
      ['click', '.switch .pill:nth-child(3)'],
      ['wait', 300],
      ['click', '[data-act="openWalk"]'],
      ['wait', 400],
      ['click', '[data-act="toFullForm"]'],
      ['wait', 600],
      ['check', 'location.hash.startsWith("#/request/new")'],
      ['has', '.chip-s.on', '大熊'],
      ['shot', 'T06-form']
    ]
  },
  {
    id: 'T06-3', title: '区外地址阻止提交', route: '/request/new',
    steps: [
      ['eval', 'document.querySelector("#address").value="桂林市象山区中山中路 8 号"; return true'],
      ['click', 'button[type="submit"]'],
      ['wait', 400],
      ['has', '.err span', '仅支持南宁市范围内'],
      ['check', 'location.hash.startsWith("#/request/new")'],
      ['shot', 'T06-out-of-city']
    ]
  },
  {
    id: 'T06-4', title: '时间倒置阻止提交', route: '/request/new',
    steps: [
      ['eval', 'document.querySelector("#start").value="10:00"; document.querySelector("#end").value="09:00"; return true'],
      ['click', 'button[type="submit"]'],
      ['wait', 400],
      ['has', '.err span', '结束时间需晚于开始时间'],
      ['shot', 'T06-time-inverted']
    ]
  },
  {
    id: 'T06-5', title: '喂食变体字段切换', route: '/request/new',
    steps: [
      ['click', '[data-type-pick="上门喂食"]'],
      ['wait', 300],
      ['check', 'document.querySelector("[data-variant=feed]").style.display !== "none"'],
      ['check', 'document.querySelector("[data-variant=dog]").style.display === "none"'],
      ['shot', 'T06-form-feed']
    ]
  },
  {
    id: 'T06-6', title: '发布后公开详情不泄露门牌与口令', route: '/request/new',
    steps: [
      ['type', '#price', '52'],
      ['click', 'button[type="submit"]'],
      ['wait', 800],
      ['check', 'location.hash.startsWith("#/request/")'],
      ['shot', 'T06-published-owner'],
      ['eval', 'App.S.state.session.loggedIn=false; App.S.state.session.userId=""; App.save(); App.render(); return true'],
      ['wait', 500],
      ['check', 'document.body.innerText.includes("青秀山北门")'],
      ['check', '!document.body.innerText.includes("凤岭南路")'],
      ['check', '!document.body.innerText.includes("密码锁")'],
      ['check', '!document.body.innerText.includes("过敏")'],
      ['check', 'document.body.innerText.includes("需选定后分享")'],
      ['shot', 'T06-public-detail']
    ]
  }
);

/* ---------------- T07 ---------------- */
module.exports.push(
  {
    id: 'T07-1', title: '甲申请接单', route: '/request/r_2/apply',
    setup: [['eval', 'App.S.reset(true); App.S.state.session.loggedIn=true; App.S.state.session.userId="u_ayu"; App.save(); App.render(); return true']],
    steps: [
      ['has', '.card.solid .price', '38'],
      ['type', '#msg', '住南湖附近，晚上六点半可以到，喂完会拍照发你。'],
      ['shot', 'T07-apply-form'],
      ['click', 'button[type="submit"]'],
      ['wait', 700],
      ['check', 'location.hash.startsWith("#/apply/")'],
      ['has', '.tag', '待处理'],
      ['has', '.kv dd', '住南湖附近'],
      ['shot', 'T07-applied']
    ]
  },
  {
    id: 'T07-2', title: '乙申请同一单', route: '/request/r_2/apply',
    setup: [['eval', 'App.S.state.session.loggedIn=true; App.S.state.session.userId="u_laozhou"; App.save(); App.render(); return true']],
    steps: [
      ['type', '#msg', '退休在家时间灵活，可以提前到。'],
      ['click', 'button[type="submit"]'],
      ['wait', 700],
      ['check', 'App.S.state.applications.filter(a=>a.requestId==="r_2").length === 2'],
      ['shot', 'T07-second-applicant']
    ]
  },
  {
    id: 'T07-3', title: '重复申请被拦截', route: '/request/r_2/apply',
    setup: [['eval', 'App.S.state.session.userId="u_ayu"; App.save(); App.render(); return true']],
    steps: [
      ['wait', 400],
      ['check', 'location.hash.startsWith("#/apply/")'],
      ['check', 'App.S.state.applications.filter(a=>a.requestId==="r_2").length === 2']
    ]
  },
  {
    id: 'T07-4', title: '申请自己的需求被拦截', route: '/request/r_2/apply',
    setup: [['eval', 'App.S.state.session.userId="u_me"; App.save(); App.render(); return true']],
    steps: [
      ['has', '.empty b', '不能申请自己发布的需求'],
      ['shot', 'T07-own-request']
    ]
  },
  {
    id: 'T07-5', title: '撤回申请不影响他人', route: '/apply/list',
    setup: [['eval', 'App.S.state.session.userId="u_ayu"; App.save(); App.render(); return true']],
    steps: [
      ['has', '.sec b', '待处理'],
      ['eval', 'const a=App.S.state.applications.find(x=>x.applicantId==="u_ayu"&&x.requestId==="r_2"); location.hash="/apply/"+a.id; return true'],
      ['wait', 600],
      ['click', '[data-act="withdrawApply"]'],
      ['wait', 400],
      ['has', '.sheet h2', '撤回这条申请'],
      ['shot', 'T07-withdraw-confirm'],
      ['click', '[data-sheet="ok"]'],
      ['wait', 500],
      ['check', 'App.S.state.applications.find(a=>a.applicantId==="u_ayu"&&a.requestId==="r_2").status === "withdrawn"'],
      ['check', 'App.S.state.applications.find(a=>a.applicantId==="u_laozhou"&&a.requestId==="r_2").status === "pending"'],
      ['shot', 'T07-withdrawn']
    ]
  },
  {
    id: 'T07-6', title: '价格单位与无支付动作', route: '/request/r_2',
    steps: [
      ['check', 'document.body.innerText.includes("¥38/次")'],
      ['check', '!document.body.innerText.includes("支付")'],
      ['shot', 'T07-no-pay']
    ]
  }
);

/* ---------------- T08 ---------------- */
module.exports.push(
  {
    id: 'T08-1', title: '我发布的需求按状态分组', route: '/requests',
    setup: [['eval', 'App.S.reset(true); App.S.state.session.loggedIn=true; App.S.state.session.userId="u_me"; App.save(); App.render(); return true']],
    steps: [
      ['has', '.sec b', '待接单'],
      ['has', '.rcard-foot', '2 人申请'],
      ['shot', 'T08-my-requests']
    ]
  },
  {
    id: 'T08-2', title: '申请人比较列表', route: '/request/r_1/manage',
    steps: [
      ['count', '.card', 3],
      ['check', 'document.body.innerText.includes("阿柚")'],
      ['check', 'document.body.innerText.includes("老周")'],
      ['check', 'document.body.innerText.includes("好评率")'],
      ['shot', 'T08-compare']
    ]
  },
  {
    id: 'T08-3', title: '选甲后已确认并通知，乙为未选中', route: '/request/r_1/manage',
    steps: [
      ['eval', 'document.querySelector("[data-act=pickApplicant][data-name=\\"阿柚\\"]").click(); return true'],
      ['wait', 500],
      ['has', '.sheet h2', '选择 阿柚 接单'],
      ['shot', 'T08-pick-confirm'],
      ['click', '[data-sheet="ok"]'],
      ['wait', 700],
      ['check', 'App.S.state.requests.find(r=>r.id==="r_1").state === "已确认"'],
      ['check', 'App.S.state.requests.find(r=>r.id==="r_1").selectedProviderId === "u_ayu"'],
      ['check', 'App.S.state.applications.find(a=>a.requestId==="r_1"&&a.applicantId==="u_laozhou").status === "rejected"'],
      ['check', 'App.S.state.notifications.some(n=>n.to==="u_ayu"&&n.kind==="selected")'],
      ['check', 'document.body.innerText.includes("已选定")'],
      ['shot', 'T08-selected']
    ]
  },
  {
    id: 'T08-4', title: '接单方视角无二次确认步骤', route: '/request/r_1',
    setup: [['eval', 'App.S.state.session.userId="u_ayu"; App.save(); App.render(); return true']],
    steps: [
      ['check', 'App.S.state.requests.find(r=>r.id==="r_1").state === "已确认"'],
      ['check', '!document.body.innerText.includes("确认接单")'],
      ['check', 'document.body.innerText.includes("已确认")'],
      ['check', 'document.querySelector(".dock") && document.querySelector(".dock").innerText.includes("查看订单")'],
      ['shot', 'T08-provider-view']
    ]
  },
  {
    id: 'T08-5', title: '未选人取消后无互评对象', route: '/request/r_2/manage',
    setup: [['eval', 'App.S.state.session.userId="u_me"; App.save(); App.render(); return true']],
    steps: [
      ['click', '[data-act="closeRequest"]'],
      ['wait', 400],
      ['has', '.sheet h2', '关闭这条需求'],
      ['click', '[data-sheet="ok"]'],
      ['wait', 600],
      ['check', 'App.S.state.requests.find(r=>r.id==="r_2").state === "已取消"'],
      ['check', 'App.S.state.reviews.filter(v=>v.requestId==="r_2").length === 0'],
      ['hash', '/order/r_2'],
      ['wait', 500],
      ['check', '!document.body.innerText.includes("评价")']
    ]
  }
);

/* ---------------- T09 ---------------- */
module.exports.push(
  {
    id: 'T09-1', title: '被选中不等于已分享地址', route: '/order/r_3/chat',
    setup: [['eval', 'App.S.reset(true); App.S.state.session.loggedIn=true; App.S.state.session.userId="u_ayu"; App.save(); App.render(); return true']],
    steps: [
      ['check', 'document.body.innerText.includes("未分享")'],
      ['check', '!document.body.innerText.includes("凤岭南路")'],
      ['check', 'document.body.innerText.includes("发布方尚未分享详细地址")'],
      ['shot', 'T09-chat-no-address']
    ]
  },
  {
    id: 'T09-2', title: '发布方主动分享后仅本单可见', route: '/order/r_3/chat',
    setup: [['eval', 'App.S.state.session.userId="u_me"; App.save(); App.render(); return true']],
    steps: [
      ['click', '[data-act="shareAddress"]'],
      ['wait', 500],
      ['has', '.sheet h2', '把详细地址发给 阿柚'],
      ['shot', 'T09-share-confirm'],
      ['click', '[data-sheet="ok"]'],
      ['wait', 600],
      ['check', 'App.S.state.requests.find(r=>r.id==="r_3").addressSharedAt !== null'],
      ['has', '.card p', '凤岭南路'],
      ['shot', 'T09-address-shared'],
      ['eval', 'App.as("u_ayu"); return true'],
      ['wait', 500],
      ['has', '.card p', '凤岭南路'],
      ['shot', 'T09-provider-sees-address'],
      ['eval', 'App.as("u_laozhou","/order/r_3/chat"); return true'],
      ['wait', 600],
      ['has', '.empty b', '无法访问该会话']
    ]
  },
  {
    id: 'T09-3', title: '未授权健康资料不可读，授权后可读', route: '/order/r_3/chat',
    setup: [['eval', 'App.S.state.session.userId="u_ayu"; App.save(); App.render(); return true']],
    steps: [
      ['check', 'document.body.innerText.includes("未授权")'],
      ['check', '!document.body.innerText.includes("髋关节")'],
      ['shot', 'T09-health-locked'],
      ['eval', 'App.as("u_me"); return true'],
      ['wait', 500],
      ['click', '[data-act="grantHealth"]'],
      ['wait', 500],
      ['click', '[data-sheet="ok"]'],
      ['wait', 600],
      ['eval', 'App.as("u_ayu"); return true'],
      ['wait', 500],
      ['check', 'document.body.innerText.includes("髋关节")'],
      ['shot', 'T09-health-granted']
    ]
  },
  {
    id: 'T09-4', title: '会话内举报与拉黑入口', route: '/order/r_3/chat',
    steps: [
      ['click', '[data-act="chatMore"]'],
      ['wait', 400],
      ['has', '.list', '举报骚扰'],
      ['has', '.list', '加入黑名单'],
      ['shot', 'T09-chat-more'],
      ['click', '[data-act="blockFromChat"]'],
      ['wait', 500],
      ['click', '[data-sheet="ok"]'],
      ['wait', 600],
      ['check', 'App.S.state.blocks.some(b=>b.target==="u_me")'],
      ['shot', 'T09-blocked']
    ]
  }
);

/* ---------------- T10 ---------------- */
module.exports.push(
  {
    id: 'T10-1', title: '履约中提交完成并由对方确认', route: '/order/r_4',
    setup: [['eval', 'App.S.reset(true); App.S.state.session.loggedIn=true; App.S.state.session.userId="u_me"; App.save(); App.render(); return true']],
    steps: [
      ['has', '.card.solid h2', '履约中'],
      ['shot', 'T10-ongoing'],
      ['click', '[data-act="askComplete"]'],
      ['wait', 400],
      ['click', '[data-sheet="ok"]'],
      ['wait', 500],
      ['check', 'App.S.state.requests.find(r=>r.id==="r_4").completionRequest.by === "u_me"'],
      ['shot', 'T10-complete-pending'],
      ['eval', 'App.as("u_ayu"); return true'],
      ['wait', 500],
      ['click', '[data-act="confirmComplete"]'],
      ['wait', 400],
      ['click', '[data-sheet="ok"]'],
      ['wait', 600],
      ['check', 'App.S.state.requests.find(r=>r.id==="r_4").state === "已完成"'],
      ['has', '.card.solid h2', '已完成'],
      ['shot', 'T10-completed']
    ]
  },
  {
    id: 'T10-2', title: '对方发起取消，同意后取消', route: '/order/r_9',
    setup: [['eval', 'App.as("u_me"); return true']],
    steps: [
      ['has', '.notice.warn', '老周发起了取消'],
      ['has', '.card.solid h2', '已确认'],
      ['shot', 'T10-cancel-requested'],
      ['click', '[data-act="agreeCancel"]'],
      ['wait', 400],
      ['click', '[data-sheet="ok"]'],
      ['wait', 600],
      ['check', 'App.S.state.requests.find(r=>r.id==="r_9").state === "已取消"'],
      ['has', '.card.solid h2', '已取消'],
      ['shot', 'T10-cancelled']
    ]
  },
  {
    id: 'T10-3', title: '取消未获同意则保持原状态', route: '/order/r_3',
    steps: [
      ['click', '[data-act="askCancel"]'],
      ['wait', 400],
      ['type', '#creason', '临时要出差，这单先取消'],
      ['click', '[data-act="submitCancel"]'],
      ['wait', 600],
      ['check', 'App.S.state.requests.find(r=>r.id==="r_3").state === "已确认"'],
      ['has', '.notice.warn', '等待对方处理'],
      ['shot', 'T10-cancel-pending'],
      ['eval', 'App.as("u_ayu"); return true'],
      ['wait', 500],
      ['click', '[data-act="refuseCancel"]'],
      ['wait', 400],
      ['click', '[data-sheet="ok"]'],
      ['wait', 600],
      ['check', 'App.S.state.requests.find(r=>r.id==="r_3").state === "已确认"'],
      ['check', 'App.S.state.requests.find(r=>r.id==="r_3").cancelRequest.refusedAt !== undefined'],
      ['shot', 'T10-cancel-refused']
    ]
  },
  {
    id: 'T10-4', title: '演示时钟推进后待接单需求失效', route: '/order/r_8',
    setup: [['eval', 'App.as("u_ayu","/order/r_8"); App.Clock.offset += 86400000*8; App.render(); return true']],
    steps: [
      ['has', '.card.solid h2', '已失效'],
      ['check', 'App.S.state.requests.find(r=>r.id==="r_8").state === "已失效"'],
      ['shot', 'T10-expired']
    ]
  },
  {
    id: 'T10-5', title: '待确认标注为预留状态', route: '/order/r_4',
    setup: [['eval', 'App.as("u_me"); return true']],
    steps: [
      ['check', 'document.body.innerText.includes("「待确认」为预留状态")'],
      ['check', '!document.body.innerText.includes("接单人二次确认") === false']
    ]
  }
);

/* ---------------- T11 ---------------- */
module.exports.push(
  {
    id: 'T11-1', title: '宠物主角度的评价表并提交', route: '/order/r_5',
    setup: [['eval', 'App.S.reset(true); App.S.state.session.loggedIn=true; App.S.state.session.userId="u_me"; App.save(); App.render(); return true']],
    steps: [
      ['click', '.dock [data-act="go"]'],
      ['wait', 500],
      ['check', 'document.body.innerText.includes("照护执行")'],
      ['check', '!document.body.innerText.includes("需求描述")'],
      ['click', '.starpick[data-dim="守时"] button:nth-child(5)'],
      ['click', '.starpick[data-dim="沟通"] button:nth-child(4)'],
      ['click', '.starpick[data-dim="照护执行"] button:nth-child(5)'],
      ['click', '[data-tag="守时"]'],
      ['type', 'textarea[name="text"]', '提前十分钟到，回来还发了视频。'],
      ['shot', 'T11-form-owner'],
      ['click', 'button[type="submit"]'],
      ['wait', 600],
      ['check', 'App.S.state.reviews.some(v=>v.requestId==="r_5"&&v.reviewerId==="u_me")'],
      ['check', '!document.querySelector(".starpick")'],
      ['shot', 'T11-submitted']
    ]
  },
  {
    id: 'T11-2', title: '接单方维度与双盲公开', route: '/review/r_5',
    setup: [['eval', 'App.as("u_ayu"); return true']],
    steps: [
      ['check', 'document.body.innerText.includes("需求描述")'],
      ['check', '!document.body.innerText.includes("照护执行")'],
      ['shot', 'T11-form-provider'],
      ['click', '.starpick[data-dim="需求描述"] button:nth-child(5)'],
      ['click', '.starpick[data-dim="沟通"] button:nth-child(5)'],
      ['click', '.starpick[data-dim="现场配合"] button:nth-child(4)'],
      ['click', 'button[type="submit"]'],
      ['wait', 600],
      ['shot', 'T11-dual-submitted'],
      ['eval', 'App.as("u_me"); return true'],
      ['wait', 500],
      ['check', 'document.body.innerText.includes("已公开")'],
      ['has', '.sec b', '阿柚 的评价'],
      ['shot', 'T11-both-public']
    ]
  },
  {
    id: 'T11-3', title: '取消后评价单独口径', route: '/review/r_6',
    setup: [['eval', 'App.as("u_me"); return true']],
    steps: [
      ['check', 'document.body.innerText.includes("取消后评价")'],
      ['shot', 'T11-cancelled-form'],
      ['click', '.starpick[data-dim="守时"] button:nth-child(4)'],
      ['click', 'button[type="submit"]'],
      ['wait', 600],
      ['check', 'App.S.state.reviews.find(v=>v.requestId==="r_6"&&v.reviewerId==="u_me").outcome === "cancelled"'],
      ['check', 'document.body.innerText.includes("不计入服务好评率")'],
      ['shot', 'T11-cancelled-submitted']
    ]
  },
  {
    id: 'T11-4', title: '超过 7 天不可补评', route: '/review/r_11',
    setup: [['eval', 'App.as("u_me"); return true']],
    steps: [
      ['has', '.empty b', '评价期已过'],
      ['check', '!document.querySelector(".starpick")'],
      ['shot', 'T11-expired']
    ]
  },
  {
    id: 'T11-5', title: '评价申诉与状态', route: '/review/r_6/appeal',
    setup: [['eval', 'App.as("u_ayu"); return true']],
    steps: [
      ['has', 'h1', '评价申诉'],
      ['type', '#reason', '当天我提前五分钟到达，并没有迟到。'],
      ['shot', 'T11-appeal-form'],
      ['click', 'button[type="submit"]'],
      ['wait', 600],
      ['check', 'App.S.state.appeals.some(a=>a.appellantId==="u_ayu"&&a.reviewId===App.S.state.reviews.find(v=>v.requestId==="r_6"&&v.reviewerId==="u_me").id)'],
      ['has', '.tag', '已提交'],
      ['shot', 'T11-appeal-status'],
      ['check', 'document.body.innerText.includes("申诉不删除评价记录")']
    ]
  }
);

/* ---------------- T12 ---------------- */
module.exports.push(
  {
    id: 'T12-1', title: '消息中心通知列表', route: '/messages',
    setup: [['eval', 'App.S.reset(true); App.S.state.session.loggedIn=true; App.S.state.session.userId="u_me"; App.save(); App.render(); return true']],
    steps: [
      ['count', '.list .row', 5],
      ['shot', 'T12-notices'],
      ['click', '[data-act="go"][data-to="/messages?kind=request"]'],
      ['wait', 400],
      ['count', '.list .row', 2],
      ['shot', 'T12-filter']
    ]
  },
  {
    id: 'T12-2', title: '会话列表与未读清除', route: '/messages?tab=chat',
    steps: [
      ['count', '.list .row', 3],
      ['has', '.list .row .rl b', '阿柚'],
      ['shot', 'T12-convs'],
      ['click', '.list .row'],
      ['wait', 600],
      ['check', 'location.hash.startsWith("#/order/")']
    ]
  },
  {
    id: 'T12-3', title: '通知详情读最新状态而非旧快照', route: '/messages',
    setup: [['eval', 'App.S.state.requests.find(r=>r.id==="r_1").state="已确认"; App.S.state.requests.find(r=>r.id==="r_1").selectedProviderId="u_ayu"; App.S.state.notifications.find(n=>n.id==="n_2").read=false; App.save(); App.render(); return true']],
    steps: [
      ['click', '[data-act="openNotice"][data-id="n_2"]'],
      ['wait', 600],
      ['has', '.card h2', '收到 2 条接单申请'],
      ['has', '.kv dd', '已确认'],
      ['check', 'document.body.innerText.includes("以本页实时状态为准") === false'],
      ['shot', 'T12-notice-live']
    ]
  },
  {
    id: 'T12-4', title: '拒绝订阅仍有站内通知', route: '/notification/n_3',
    steps: [
      ['check', 'App.S.state.pets.find(p=>p.id==="p_juzi").reminders.denied === true'],
      ['check', 'document.body.innerText.includes("已拒绝 · 仅站内")'],
      ['check', 'document.body.innerText.includes("站内 + 订阅消息") === false'],
      ['shot', 'T12-reminder-denied']
    ]
  },
  {
    id: 'T12-5', title: '不可访问目标给出说明与返回', route: '/messages',
    setup: [['eval', 'App.S.state.notifications.unshift({id:"n_deny",to:"u_me",type:"request",kind:"x",title:"该订单有新进展",body:"用于验证权限拦截",target:"/order/r_8",createdAt:"2026-12-04 09:00",read:false,snapshot:null}); App.save(); App.render(); return true']],
    steps: [
      ['click', '[data-act="openNotice"][data-id="n_deny"]'],
      ['wait', 600],
      ['has', '.state-err b', '仅对当事人开放'],
      ['exists', '[data-act="go"][data-to="/messages"]'],
      ['shot', 'T12-notice-denied']
    ]
  },

  /* ---------------- T13 ---------------- */
  {
    id: 'T13-1', title: '举报表单校验、理由与证据、提交入队', route: '/report/new?target=post&id=po_2',
    setup: [['eval', 'App.S.reset(true); App.S.state.session.loggedIn=true; App.S.state.session.userId="u_me"; App.save(); App.render(); return true']],
    steps: [
      ['has', '.card-head .tag', '帖子'],
      ['has', '.card p', '帖子「'],
      ['click', 'button[type="submit"]'],
      ['wait', 400],
      ['has', '.err span', '请选择一条举报原因'],
      ['check', 'location.hash.indexOf("#/report/new") === 0'],
      ['shot', 'T13-report-validate'],
      ['click', '[data-act="pickReason"][data-v="广告引流"]'],
      ['wait', 320],
      ['eval', 'document.querySelector("#rp-detail").value="12月2日帖子里留了代购二维码，引导加微信。"; return true'],
      ['click', '[data-act="addEvidence"]'],
      ['wait', 320],
      ['check', 'document.querySelectorAll(".grid3 .cell img").length === 1'],
      ['shot', 'T13-report-form'],
      ['click', 'button[type="submit"]'],
      ['wait', 1100],
      ['check', 'location.hash.indexOf("#/report/rp_") === 0'],
      ['has', '.tag.apr', '待处理'],
      ['check', 'App.S.state.reports[0].reason === "广告引流"'],
      ['check', 'App.S.state.reports[0].evidence.length === 1'],
      ['shot', 'T13-report-submitted']
    ]
  },
  {
    id: 'T13-2', title: '提交失败保留输入，重试成功', route: '/report/new?target=post&id=po_4&fail=1',
    setup: [['eval', 'App.S.reset(true); App.S.state.session.loggedIn=true; App.S.state.session.userId="u_me"; App.save(); App.render(); return true']],
    steps: [
      ['click', '[data-act="pickReason"][data-v="骚扰辱骂"]'],
      ['wait', 300],
      ['eval', 'document.querySelector("#rp-detail").value="测试失败保留输入"; return true'],
      ['click', 'button[type="submit"]'],
      ['wait', 1100],
      ['has', '.state-err b', '提交失败'],
      ['check', 'document.querySelector("#rp-detail").value === "测试失败保留输入"'],
      ['check', 'location.hash.indexOf("#/report/new") === 0'],
      ['shot', 'T13-report-fail'],
      ['click', '[data-act="retryReport"]'],
      ['wait', 1300],
      ['check', 'location.hash.indexOf("#/report/rp_") === 0'],
      ['check', 'App.S.state.reports[0].detail === "测试失败保留输入"'],
      ['shot', 'T13-report-retried']
    ]
  },
  {
    id: 'T13-3', title: '同对象重复举报提示且不再受理', route: '/report/new?target=post&id=po_5',
    setup: [['eval', 'App.S.reset(true); App.S.state.session.loggedIn=true; App.S.state.session.userId="u_me"; App.save(); App.render(); return true']],
    steps: [
      ['has', '.card h2', '你已经举报过该对象'],
      ['absent', 'form[data-submit="report"]'],
      ['exists', '[data-act="go"][data-to="/report/rp_1"]'],
      ['shot', 'T13-report-dup']
    ]
  },
  {
    id: 'T13-4', title: '举报记录与处理详情（处理中 / 已处理）', route: '/report/list',
    setup: [['eval', 'App.S.reset(true); App.S.state.session.loggedIn=true; App.S.state.session.userId="u_me"; App.save(); App.render(); return true']],
    steps: [
      ['count', '.pcard', 3],
      ['shot', 'T13-report-list'],
      ['click', '[data-to="/report/rp_1"]'],
      ['wait', 560],
      ['has', '.tag.sky', '处理中'],
      ['check', 'document.body.innerText.includes("预计 24 小时内")'],
      ['shot', 'T13-report-detail'],
      ['hash', '/report/rp_3'],
      ['wait', 560],
      ['has', '.tag.mint', '已处理'],
      ['check', 'document.body.innerText.includes("维持内容")'],
      ['shot', 'T13-report-resolved']
    ]
  },
  {
    id: 'T13-5', title: '他人举报详情不可见', route: '/report/rp_1',
    setup: [['eval', 'App.S.reset(true); App.as("u_ayu"); App.render(); return true']],
    steps: [
      ['has', '.empty b', '无法查看该举报'],
      ['check', 'document.body.innerText.indexOf("站外引流二维码") === -1'],
      ['shot', 'T13-report-deny']
    ]
  },
  {
    id: 'T13-6', title: '拉黑后不能发起新申请', route: '/request/r_2',
    setup: [['eval', 'App.S.reset(true); App.as("u_ayu"); App.S.state.blocks.push({by:"u_me",target:"u_ayu",at:"2026-12-04 10:00"}); App.save(); App.render(); return true']],
    steps: [
      ['check', 'document.querySelector("#dock").innerText.includes("无法申请")'],
      ['shot', 'T13-blocked-apply'],
      ['hash', '/request/r_2/apply'],
      ['wait', 560],
      ['has', '.empty b', '无法申请该需求'],
      ['has', '.empty p', '黑名单'],
      ['shot', 'T13-blocked-deny']
    ]
  },
  {
    id: 'T13-7', title: '黑名单列表与解除后恢复', route: '/blocklist',
    setup: [['eval', 'App.S.reset(true); App.S.state.session.loggedIn=true; App.S.state.session.userId="u_me"; App.S.state.blocks.push({by:"u_me",target:"u_ayu",at:"2026-12-04 10:00"}); App.save(); App.render(); return true']],
    steps: [
      ['count', '.list .row', 1],
      ['has', '.list .row .rl b', '阿柚'],
      ['shot', 'T13-blocklist'],
      ['click', '[data-act="unblock"]'],
      ['wait', 420],
      ['has', '.sheet h2', '解除对「阿柚」的拉黑？'],
      ['shot', 'T13-unblock-confirm'],
      ['click', '[data-sheet="ok"]'],
      ['wait', 560],
      ['has', '.empty b', '黑名单为空'],
      ['check', 'App.S.state.blocks.length === 0'],
      ['shot', 'T13-unblocked']
    ]
  },
  {
    id: 'T13-8', title: '撤销健康授权立即失效', route: '/settings/grants',
    setup: [['eval', 'App.S.reset(true); App.S.state.session.loggedIn=true; App.S.state.session.userId="u_me"; App.save(); App.render(); return true']],
    steps: [
      ['has', '.tag.mint', '生效中'],
      ['check', '(function(){const s=App.S.state.session,o=s.userId;s.userId="u_ayu";const v=App.Gate.canSeeHealth("p_buding","r_4");s.userId=o;return v})() === true'],
      ['shot', 'T13-grants'],
      ['click', '[data-act="revokeGrant"]'],
      ['wait', 420],
      ['has', '.sheet h2', '撤销本次健康授权？'],
      ['click', '[data-sheet="ok"]'],
      ['wait', 560],
      ['has', '.tag', '已撤销'],
      ['check', '(function(){const s=App.S.state.session,o=s.userId;s.userId="u_ayu";const v=App.Gate.canSeeHealth("p_buding","r_4");s.userId=o;return v})() === false'],
      ['shot', 'T13-grants-revoked']
    ]
  },
  {
    id: 'T13-9', title: '设置中心与账号安全不强制手机实名', route: '/settings',
    setup: [['eval', 'App.S.reset(true); App.S.state.session.loggedIn=true; App.S.state.session.userId="u_me"; App.save(); App.render(); return true']],
    steps: [
      ['check', 'document.body.innerText.includes("健康信息授权")'],
      ['check', 'document.body.innerText.includes("举报记录")'],
      ['shot', 'T13-settings'],
      ['click', '[data-to="/settings/account"]'],
      ['wait', 560],
      ['check', 'document.body.innerText.includes("手机号") && document.body.innerText.includes("未绑定")'],
      ['check', 'document.body.innerText.includes("未认证")'],
      ['check', 'document.body.innerText.includes("不设手机号与实名的强制门槛")'],
      ['shot', 'T13-account'],
      ['hash', '/settings/agreement?k=privacy'],
      ['wait', 560],
      ['text', '.nav h1', '隐私政策'],
      ['check', 'document.body.innerText.includes("留存 3 年")'],
      ['shot', 'T13-agreement']
    ]
  },
  {
    id: 'T13-10', title: '通知与隐私偏好切换并持久化', route: '/settings/notify',
    setup: [['eval', 'App.S.reset(true); App.S.state.session.loggedIn=true; App.S.state.session.userId="u_me"; App.save(); App.render(); return true']],
    steps: [
      ['check', 'App.S.state.settings.notify.interaction === true'],
      ['click', '[data-act="setPref"][data-k="interaction"]'],
      ['wait', 320],
      ['check', 'App.S.state.settings.notify.interaction === false'],
      ['check', 'document.querySelector("[data-act=\\"setPref\\"][data-k=\\"interaction\\"]").classList.contains("on") === false'],
      ['shot', 'T13-notify'],
      ['hash', '/settings/notify'],
      ['wait', 620],
      ['check', 'App.S.state.settings.notify.interaction === false'],
      ['hash', '/settings/privacy'],
      ['wait', 560],
      ['click', '[data-act="setPref"][data-k="petCommunity"]'],
      ['wait', 320],
      ['check', 'App.S.state.settings.privacy.petCommunity === false'],
      ['shot', 'T13-privacy']
    ]
  },
  {
    id: 'T13-11', title: '注销需勾选且说明留存例外', route: '/settings/delete',
    setup: [['eval', 'App.S.reset(true); App.S.state.session.loggedIn=true; App.S.state.session.userId="u_me"; App.save(); App.render(); return true']],
    steps: [
      ['check', 'document.querySelector("[data-act=\\"deleteAccount\\"]").disabled === true'],
      ['check', 'document.body.innerText.includes("依法留存的记录")'],
      ['check', 'document.body.innerText.includes("留存 3 年")'],
      ['shot', 'T13-delete'],
      ['click', '[data-act="agreeTerms"]'],
      ['wait', 320],
      ['check', 'document.querySelector("[data-act=\\"deleteAccount\\"]").disabled === false'],
      ['click', '[data-act="deleteAccount"]'],
      ['wait', 420],
      ['has', '.sheet h2', '确认注销账号？'],
      ['shot', 'T13-delete-confirm'],
      ['click', '[data-sheet="ok"]'],
      ['wait', 700],
      ['check', 'App.S.state.session.loggedIn === false'],
      ['check', 'location.hash === "#/home"'],
      ['check', 'App.S.state.requests.length > 0'],
      ['check', '!!App.S.state.session.deleted'],
      ['shot', 'T13-deleted']
    ]
  },

  /* ---------------- T14 · 运营工作台 ---------------- */
  {
    id: 'T14-1', title: '运营端未登录拦截与错误凭据提示', page: 'ops.html', view: 1280, height: 900, route: '/queue',
    setup: [['eval', 'OpsApp.logout(); return true']],
    steps: [
      ['has', '.login h1', '运营工作台登录'],
      ['check', 'document.body.innerText.includes("不做发布前人工预审")'],
      ['type', '#opsUser', 'ops'],
      ['type', '#opsPwd', 'wrong'],
      ['click', '[data-ops="login"]'],
      ['wait', 300],
      ['has', '.field.bad .err', '工号或密码不正确'],
      ['shot', 'T14-login']
    ]
  },
  {
    id: 'T14-2', title: '登录后进入队列并显示待处理计数', page: 'ops.html', view: 1280, height: 900, route: '/queue',
    setup: [['eval', 'App.S.reset(true); OpsApp.logout(); return true']],
    steps: [
      ['type', '#opsUser', 'ops'],
      ['type', '#opsPwd', 'ops2026'],
      ['click', '[data-ops="login"]'],
      ['wait', 700],
      ['check', 'location.hash === "#/queue"'],
      ['count', '.qrow', 3],
      ['has', '.qrow .id', 'DS-1'],
      ['check', 'document.body.innerText.includes("不做发布前人工预审")'],
      ['shot', 'T14-queue']
    ]
  },
  {
    id: 'T14-3', title: '举报工单详情含对象原文与处理边界', page: 'ops.html', view: 1280, height: 900, route: '/case/report/rp_1',
    setup: [['eval', 'App.S.reset(true); OpsApp.login("ops"); return true']],
    steps: [
      ['has', '.page-head h1', 'RP-1'],
      ['check', 'document.body.innerText.includes("站外引流二维码")'],
      ['check', 'document.body.innerText.includes("举报理由")'],
      ['exists', '[data-ops="pickOpt"][data-k="block"]'],
      ['exists', '[data-ops="pickOpt"][data-k="keep"]'],
      ['shot', 'T14-case-report']
    ]
  },
  {
    id: 'T14-4', title: '举报处置：校验 → 屏蔽内容 → 通知举报人与作者', page: 'ops.html', view: 1280, height: 900, route: '/case/report/rp_1',
    setup: [['eval', 'App.S.reset(true); OpsApp.login("ops"); return true']],
    steps: [
      ['click', '[data-ops="submit"]'],
      ['wait', 300],
      ['has', '#toast', '请选择一种处置方式'],
      ['click', '[data-ops="pickOpt"][data-k="block_warn"]'],
      ['click', '[data-ops="submit"]'],
      ['wait', 300],
      ['check', 'document.querySelector("#noteField").classList.contains("bad")'],
      ['shot', 'T14-validate'],
      ['type', '#note', '内容含站外二维码引流，违反社区规范第 1 条，屏蔽并提醒作者。'],
      ['click', '[data-ops="submit"]'],
      ['wait', 1000],
      ['has', '.tag.mint', '已处理'],
      ['check', 'App.S.state.reports.find(r=>r.id==="rp_1").status === "resolved"'],
      ['check', 'App.S.state.reports.find(r=>r.id==="rp_1").action === "屏蔽内容并提醒作者"'],
      ['check', 'App.S.state.posts.find(p=>p.id==="po_5").status === "blocked"'],
      ['check', 'App.S.state.notifications.some(n=>n.to==="u_me" && n.title === "举报已处理")'],
      ['check', 'App.S.state.notifications.some(n=>n.to==="u_new" && n.title === "你的内容已被处理")'],
      ['check', 'App.S.state.audit.length >= 1'],
      ['shot', 'T14-case-report-done']
    ]
  },
  {
    id: 'T14-5', title: '评价申诉处置回写：隐藏评价内容', page: 'ops.html', view: 1280, height: 900, route: '/case/appeal/ap_1',
    setup: [['eval', 'App.S.reset(true); OpsApp.login("ops"); return true']],
    steps: [
      ['check', 'document.body.innerText.includes("并没有拖延交接")'],
      ['exists', '[data-ops="pickOpt"][data-k="hide"]'],
      ['click', '[data-ops="pickOpt"][data-k="hide"]'],
      ['type', '#note', '评价含未经核实的迟到指控，隐藏文字保留星级。'],
      ['click', '[data-ops="submit"]'],
      ['wait', 1000],
      ['has', '.tag.mint', '已处理'],
      ['check', 'App.S.state.appeals.find(a=>a.id==="ap_1").status === "resolved"'],
      ['check', 'App.S.state.appeals.find(a=>a.id==="ap_1").decision === "隐藏评价内容"'],
      ['check', 'App.S.state.reviews.find(v=>v.id==="rv_2").status === "hidden"'],
      ['check', 'App.S.state.notifications.some(n=>n.to==="u_me" && n.title === "评价申诉已处理")'],
      ['shot', 'T14-case-appeal-done']
    ]
  },
  {
    id: 'T14-6', title: '争议工单只记录建议，不裁决费用', page: 'ops.html', view: 1280, height: 900, route: '/case/dispute/ds_1',
    setup: [['eval', 'App.S.reset(true); OpsApp.login("ops"); return true']],
    steps: [
      ['check', 'document.body.innerText.includes("不裁决费用")'],
      ['check', 'document.body.innerText.includes("费用与赔偿由双方自行商定")'],
      ['check', 'document.body.innerText.includes("愿意按约定补偿一半")'],
      ['exists', '[data-ops="pickOpt"][data-k="mediate"]'],
      ['click', '[data-ops="pickOpt"][data-k="mediate"]'],
      ['type', '#note', '双方陈述已记录，建议按约定自行协商补偿比例。'],
      ['click', '[data-ops="submit"]'],
      ['wait', 1000],
      ['check', 'App.S.state.disputes[0].status === "resolved"'],
      ['check', 'App.S.state.disputes[0].action === "记录并建议线下协商"'],
      ['shot', 'T14-case-dispute-done']
    ]
  },
  {
    id: 'T14-7', title: '已处理队列保留操作者与理由', page: 'ops.html', view: 1280, height: 900, route: '/queue?status=done',
    setup: [['eval', 'App.S.reset(true); OpsApp.login("ops"); return true']],
    steps: [
      ['count', '.qrow', 1],
      ['has', '.qrow .id', 'RP-3'],
      ['check', 'document.body.innerText.includes("还没有处理完成的工单") === false'],
      ['shot', 'T14-queue-done']
    ]
  },
  {
    id: 'T14-8', title: '当事人查看申诉处理结果', route: '/review/r_10/appeal',
    setup: [['eval', 'App.S.reset(true); App.S.state.appeals[0].status="resolved"; App.S.state.appeals[0].decision="隐藏评价内容"; App.S.state.appeals[0].note="评价含未经核实的迟到指控，隐藏文字保留星级。"; App.S.state.appeals[0].resolvedAt="2026-12-04 10:40"; App.S.state.reviews.find(v=>v.id==="rv_2").status="hidden"; App.as("u_me"); App.render(); return true']],
    steps: [
      ['has', '.tag', '已处理'],
      ['check', 'document.body.innerText.includes("隐藏评价内容")'],
      ['check', 'document.body.innerText.includes("隐藏文字保留星级")'],
      ['shot', 'T14-party-appeal']
    ]
  },
  {
    id: 'T14-9', title: '被屏蔽内容对旁观者不可见，作者可见说明', route: '/post/po_5',
    setup: [['eval', 'App.S.reset(true); App.S.state.posts.find(p=>p.id==="po_5").status="blocked"; App.S.state.posts.find(p=>p.id==="po_5").moderation={reason:"内容含站外二维码引流",at:"2026-12-04 10:40",by:"u_ops"}; App.as("u_ayu"); App.render(); return true']],
    steps: [
      ['has', '.empty b', '内容已被屏蔽'],
      ['check', 'document.body.innerText.includes("新手求问") === false'],
      ['shot', 'T14-blocked-outsider'],
      ['eval', 'App.as("u_new"); return true'],
      ['wait', 400],
      ['has', '.notice', '已屏蔽'],
      ['check', 'document.body.innerText.includes("新手求问")'],
      ['shot', 'T14-blocked-author'],
      ['hash', '/community'],
      ['wait', 600],
      ['check', 'document.body.innerText.includes("新手求问") === false'],
      ['shot', 'T14-feed-blocked']
    ]
  }
);

/* ---------------- T15 · 运营治理 ---------------- */
module.exports.push(
  {
    id: 'T15-1', title: '账号治理列表显示当前处置状态', page: 'ops.html', view: 1280, height: 900, route: '/accounts',
    setup: [['eval', 'App.S.reset(true); OpsApp.login("ops"); return true']],
    steps: [
      ['count', '.qrow', 4],
      ['check', 'document.body.innerText.includes("新来的猫奴")'],
      ['check', 'document.body.innerText.includes("受限至")'],
      ['check', 'document.body.innerText.includes("已提醒")'],
      ['check', 'document.body.innerText.includes("不提供无工单的私密字段调阅")'],
      ['shot', 'T15-accounts']
    ]
  },
  {
    id: 'T15-2', title: '无工单不能调阅私密字段，拒绝写入审计', page: 'ops.html', view: 1280, height: 900, route: '/accounts/u_new',
    setup: [['eval', 'App.S.reset(true); OpsApp.login("ops"); return true']],
    steps: [
      ['check', 'document.body.innerText.includes("需绑定工单后调阅")'],
      ['click', '[data-ops="tryAccess"]'],
      ['wait', 500],
      ['has', '#toast', '已拒绝：未绑定工单'],
      ['check', 'App.S.state.accessLog[0].result === "deny"'],
      ['check', 'document.body.innerText.includes("需绑定工单后调阅")'],
      ['shot', 'T15-access-deny'],
      ['hash', '/audit?tab=access'],
      ['wait', 600],
      ['check', 'document.body.innerText.includes("已拒绝")'],
      ['check', 'document.body.innerText.includes("未绑定工单，拒绝调阅")'],
      ['shot', 'T15-audit-access']
    ]
  },
  {
    id: 'T15-3', title: '运营限制账号发布并留痕', page: 'ops.html', view: 1280, height: 900, route: '/accounts/u_laozhou',
    setup: [['eval', 'App.S.reset(true); OpsApp.login("ops"); return true']],
    steps: [
      ['click', '[data-ops="pickSanction"][data-k="restrict"]'],
      ['click', '[data-ops="submitSanction"]'],
      ['wait', 400],
      ['check', 'document.querySelector("#noteField").classList.contains("bad")'],
      ['type', '#note', '连续两次临近开始取消，限制发布 7 天。'],
      ['click', '[data-ops="submitSanction"]'],
      ['wait', 800],
      ['check', 'App.S.state.sanctions.some(s=>s.userId==="u_laozhou" && s.type==="restrict" && !s.liftedAt)'],
      ['has', '.tag.amber', '受限至'],
      ['check', 'App.S.state.audit.some(a=>a.kind==="account" && a.action === "限制发布 7 天")'],
      ['shot', 'T15-sanction-restrict']
    ]
  },
  {
    id: 'T15-4', title: '受限账号发帖被拒并显示理由', route: '/compose',
    setup: [['eval', 'App.S.reset(true); App.S.state.sanctions.unshift({id:"sc_x",userId:"u_laozhou",type:"restrict",reason:"连续两次临近开始取消",until:"2026-12-11 10:00",at:"2026-12-04 10:00",by:"u_ops",caseId:"ds_1",liftedAt:null}); App.as("u_laozhou"); App.render(); return true']],
    steps: [
      ['has', '.empty b', '当前不能发布内容'],
      ['check', 'document.body.innerText.includes("限制发布至 2026-12-11")'],
      ['check', 'document.body.innerText.includes("连续两次临近开始取消")'],
      ['absent', '#body'],
      ['shot', 'T15-restricted-compose']
    ]
  },
  {
    id: 'T15-5', title: '解除处置后恢复发布能力', page: 'ops.html', view: 1280, height: 900, route: '/accounts/u_laozhou',
    setup: [['eval', 'localStorage.setItem("cz.ops.v1", JSON.stringify({loggedIn:true,key:"ops"})); App.S.reset(true); App.S.state.sanctions.unshift({id:"sc_x",userId:"u_laozhou",type:"restrict",reason:"连续两次临近开始取消",until:"2026-12-11 10:00",at:"2026-12-04 10:00",by:"u_ops",caseId:"ds_1",liftedAt:null}); App.save(); OpsApp.render(); return true']],
    steps: [
      ['click', '[data-ops="pickSanction"][data-k="lift"]'],
      ['type', '#note', '已说明情况并承诺不再临近取消，解除限制。'],
      ['click', '[data-ops="submitSanction"]'],
      ['wait', 800],
      ['check', 'App.S.state.sanctions.find(s=>s.id==="sc_x").liftedAt !== null'],
      ['has', '.tag.mint', '正常'],
      ['shot', 'T15-sanction-lift']
    ]
  },
  {
    id: 'T15-6', title: '解除后账号可以正常进入发布器', route: '/compose',
    setup: [['eval', 'App.S.reset(true); App.S.state.sanctions.forEach(s=>{if(s.userId==="u_laozhou"&&!s.liftedAt) s.liftedAt="2026-12-04 10:30";}); App.as("u_laozhou"); App.render(); return true']],
    steps: [
      ['exists', '#body'],
      ['check', 'document.body.innerText.includes("当前不能发布内容") === false'],
      ['shot', 'T15-compose-restored']
    ]
  },
  {
    id: 'T15-7', title: '屏蔽规则清单与版本变更记录', page: 'ops.html', view: 1280, height: 900, route: '/rules-mgmt',
    setup: [['eval', 'App.S.reset(true); OpsApp.login("ops"); return true']],
    steps: [
      ['has', '.tag.mint', 'v1.4'],
      ['check', 'document.body.innerText.includes("R-EXT-LINK")'],
      ['check', 'document.body.innerText.includes("仅标记，进入人工关注")'],
      ['check', 'document.body.innerText.includes("变更记录")'],
      ['check', 'document.body.innerText.includes("v1.3")'],
      ['shot', 'T15-rules']
    ]
  },
  {
    id: 'T15-8', title: '异常需求只标记不判责', page: 'ops.html', view: 1280, height: 900, route: '/anomalies',
    setup: [['eval', 'App.S.reset(true); OpsApp.login("ops"); return true']],
    steps: [
      ['count', '.qrow', 3],
      ['check', 'document.body.innerText.includes("不自动判责")'],
      ['shot', 'T15-anomalies'],
      ['click', '[data-ops="nav"][data-to="/anomaly/an_1"]'],
      ['wait', 600],
      ['check', 'document.body.innerText.includes("不会被自动下架或处罚")'],
      ['click', '[data-ops="pickAnomaly"][data-k="ignored"]'],
      ['type', '#note', '同一宠物两天两条不同时段，属正常安排。'],
      ['click', '[data-ops="submitAnomaly"]'],
      ['wait', 800],
      ['check', 'App.S.state.anomalies.find(a=>a.id==="an_1").status === "ignored"'],
      ['has', '.tag.mint', '已忽略（正常）'],
      ['shot', 'T15-anomaly-done']
    ]
  },
  {
    id: 'T15-9', title: '审计页展示操作者、理由与时间', page: 'ops.html', view: 1280, height: 900, route: '/audit',
    setup: [['eval', 'localStorage.setItem("cz.ops.v1", JSON.stringify({loggedIn:true,key:"ops"})); App.S.reset(true); App.S.state.audit.unshift({id:"ad_x",actor:"u_ops",actorName:"林可",kind:"report",caseId:"rp_3",action:"维持内容",reason:"未构成骚扰，已告知举报人",at:"2026-11-26 10:20"}); App.save(); OpsApp.render(); return true']],
    steps: [
      ['check', 'document.body.innerText.includes("林可")'],
      ['check', 'document.body.innerText.includes("维持内容")'],
      ['check', 'document.body.innerText.includes("未构成骚扰")'],
      ['check', 'document.body.innerText.includes("2026-11-26 10:20")'],
      ['shot', 'T15-audit-ops']
    ]
  }
);

/* ---------------- T16 · 连线与返回 ---------------- */
module.exports.push(
  {
    id: 'T16-1', title: '新建宠物 → 首页同步 → 发布需求（全程点击）', route: '/home',
    setup: [['eval', 'App.S.reset(true); App.S.state.session.loggedIn=false; App.S.state.session.userId=""; App.S.state.pendingReopen=null; App.save(); App.render(); return true']],
    steps: [
      ['click', '[data-act="openWalk"]'],
      ['wait', 350],
      ['click', '[data-act="quickPublish"]'],
      ['wait', 500],
      ['has', '.card h2', '宠爪日常'],
      ['click', '[data-act="allowLogin"]'],
      ['wait', 900],
      ['has', '.sheet h2', '约遛狗'],
      ['click', '[data-act="go"][data-to="/me"]'],
      ['wait', 500],
      ['click', '[data-to="/pets"]'],
      ['wait', 500],
      ['click', '[data-to="/pet/new"]'],
      ['wait', 500],
      ['type', '#name', '奶糖'],
      ['type', '#breed', '柯基'],
      ['type', '#birthday', '2024-06-01'],
      ['type', '#weight', '9.4'],
      ['click', 'button[type="submit"]'],
      ['wait', 800],
      ['check', 'document.body.innerText.includes("奶糖")'],
      ['check', 'App.G.myPets().length === 4'],
      ['shot', 'T16-pet-created'],
      ['click', '[data-act="go"][data-to="/home"]'],
      ['wait', 600],
      ['has', '.hero h1', '奶糖'],
      ['shot', 'T16-home-new-pet'],
      ['click', '[data-act="openWalk"]'],
      ['wait', 400],
      ['has', '.sheet h2', '奶糖'],
      ['click', '[data-act="quickPublish"]'],
      ['wait', 700],
      ['has', '.wide .s', '已发布'],
      ['check', 'App.S.state.requests.filter(r=>r.publisherId==="u_me" && r.petId && App.G.pet(r.petId).name === "奶糖").length === 1'],
      ['shot', 'T16-published'],
      ['click', '[data-act="go"][data-to="/me"]'],
      ['wait', 500],
      ['click', '[data-to="/requests"]'],
      ['wait', 600],
      ['check', 'document.body.innerText.includes("奶糖")'],
      ['shot', 'T16-my-requests']
    ]
  },
  {
    id: 'T16-2', title: '两人申请 → 选人 → 会话 → 完成 → 双评（全程点击）', route: '/requests',
    setup: [['eval', 'App.S.reset(true); App.as("u_me"); App.render(); return true']],
    steps: [
      ['click', '[data-to="/request/r_1/manage"]'],
      ['wait', 700],
      ['count', '[data-act="pickApplicant"]', 2],
      ['shot', 'T16-compare'],
      ['click', '[data-act="pickApplicant"]'],
      ['wait', 500],
      ['click', '[data-sheet="ok"]'],
      ['wait', 700],
      ['check', 'App.S.state.requests.find(r=>r.id==="r_1").state === "已确认"'],
      ['shot', 'T16-chosen'],
      ['click', '[data-act="back"]'],
      ['wait', 600],
      ['click', '[data-to="/order/r_1"]'],
      ['wait', 700],
      ['check', 'location.hash === "#/order/r_1"'],
      ['click', '[data-to$="/chat"]'],
      ['wait', 600],
      ['type', '#msg', '北门见，我提前十分钟到。'],
      ['click', '[data-act="sendMsg"]'],
      ['wait', 500],
      ['check', 'document.querySelectorAll(".msg.me").length >= 1'],
      ['shot', 'T16-chat'],
      ['click', '[data-act="back"]'],
      ['wait', 500],
      ['click', '[data-act="startOrder"]'],
      ['wait', 500],
      ['click', '[data-sheet="ok"]'],
      ['wait', 700],
      ['check', 'App.S.state.requests.find(r=>r.id==="r_1").state === "履约中"'],
      ['click', '[data-act="askComplete"]'],
      ['wait', 500],
      ['click', '[data-sheet="ok"]'],
      ['wait', 700],
      ['click', '[data-act="switchUser"][data-id="u_ayu"]'],
      ['wait', 700],
      ['click', '[data-act="go"][data-to="/me"]'],
      ['wait', 500],
      ['click', '[data-to="/apply/list"]'],
      ['wait', 600],
      ['click', '[data-to="/apply/a_1"]'],
      ['wait', 500],
      ['click', '[data-act="go"][data-to="/order/r_1"]'],
      ['wait', 600],
      ['click', '[data-act="confirmComplete"]'],
      ['wait', 500],
      ['eval', 'const b=document.querySelector("[data-sheet=\\"ok\\"]"); if(b) b.click(); return true'],
      ['wait', 700],
      ['has', '.tag.mint', '已完成'],
      ['shot', 'T16-completed'],
      ['click', '[data-act="go"][data-to^="/review/"]'],
      ['wait', 600],
      ['click', '.starpick button[data-v="5"]'],
      ['click', 'button[type="submit"]'],
      ['wait', 800],
      ['check', 'document.body.innerText.includes("已提交")'],
      ['click', '[data-act="switchUser"][data-id="u_me"]'],
      ['wait', 700],
      ['click', '[data-act="go"][data-to="/me"]'],
      ['wait', 500],
      ['click', '[data-to="/requests"]'],
      ['wait', 600],
      ['click', '[data-to="/order/r_1"]'],
      ['wait', 700],
      ['click', '[data-act="go"][data-to^="/review/"]'],
      ['wait', 600],
      ['click', '.starpick button[data-v="4"]'],
      ['click', 'button[type="submit"]'],
      ['wait', 800],
      ['check', 'document.body.innerText.includes("已提交")'],
      ['check', 'App.S.state.reviews.filter(v=>v.requestId==="r_1").length === 2'],
      ['shot', 'T16-both-reviews'],
      ['click', '[data-act="go"][data-to="/me"]'],
      ['wait', 700],
      ['check', 'App.S.state.reviews.filter(v=>v.requestId==="r_1").length === 2'],
      ['shot', 'T16-me-after']
    ]
  },
  {
    id: 'T16-3', title: '取消订单双方互评闭环', route: '/me',
    setup: [['eval', 'App.S.reset(true); App.as("u_me"); App.render(); return true']],
    steps: [
      ['click', '[data-to="/requests"]'],
      ['wait', 600],
      ['click', '[data-to="/order/r_6"]'],
      ['wait', 800],
      ['check', 'location.hash === "#/order/r_6"'],
      ['exists', '[data-act="go"][data-to^="/review/"]'],
      ['click', '[data-act="go"][data-to^="/review/"]'],
      ['wait', 600],
      ['has', '.tag', '取消后评价'],
      ['click', '.starpick button[data-v="4"]'],
      ['click', 'button[type="submit"]'],
      ['wait', 800],
      ['check', 'App.S.state.reviews.some(v=>v.requestId==="r_6" && v.outcome==="cancelled")'],
      ['shot', 'T16-cancel-review-owner'],
      ['click', '[data-act="switchUser"][data-id="u_ayu"]'],
      ['wait', 700],
      ['click', '[data-act="go"][data-to="/me"]'],
      ['wait', 500],
      ['click', '[data-to="/messages"]'],
      ['wait', 600],
      ['click', '[data-act="openNotice"][data-id="n_8"]'],
      ['wait', 600],
      ['click', '[data-act="go"][data-to="/order/r_6"]'],
      ['wait', 700],
      ['check', 'location.hash === "#/order/r_6"'],
      ['click', '[data-act="go"][data-to^="/review/"]'],
      ['wait', 600],
      ['click', '.starpick button[data-v="3"]'],
      ['click', 'button[type="submit"]'],
      ['wait', 800],
      ['check', 'App.S.state.reviews.filter(v=>v.requestId==="r_6").length === 2'],
      ['shot', 'T16-cancel-review-provider']
    ]
  },
  {
    id: 'T16-4', title: '四 Tab、我的列表、通知与角色切换入口可达', route: '/home',
    setup: [['eval', 'App.S.reset(true); App.as("u_me"); App.render(); return true']],
    steps: [
      ['count', '.tabbar .tab', 4],
      ['click', '[data-act="go"][data-to="/community"]'],
      ['wait', 500],
      ['check', 'location.hash === "#/community"'],
      ['click', '[data-act="go"][data-to="/services"]'],
      ['wait', 500],
      ['check', 'location.hash === "#/services"'],
      ['click', '[data-act="go"][data-to="/me"]'],
      ['wait', 500],
      ['check', 'location.hash === "#/me"'],
      ['shot', 'T16-tabs'],
      ['click', '[data-to="/messages"]'],
      ['wait', 500],
      ['check', 'location.hash === "#/messages"'],
      ['click', '[data-act="back"]'],
      ['wait', 400],
      ['check', 'location.hash === "#/me"'],
      ['click', '[data-act="go"][data-to="/pets"]'],
      ['wait', 500],
      ['click', '[data-act="back"]'],
      ['wait', 400],
      ['check', 'location.hash === "#/me"'],
      ['click', '[data-to="/apply/list"]'],
      ['wait', 500],
      ['click', '[data-act="back"]'],
      ['wait', 400],
      ['check', 'location.hash === "#/me"'],
      ['click', '[data-to="/me/saves"]'],
      ['wait', 500],
      ['click', '[data-act="back"]'],
      ['wait', 400],
      ['click', '[data-to="/me/posts"]'],
      ['wait', 500],
      ['click', '[data-act="back"]'],
      ['wait', 400],
      ['click', '[data-to="/report/list"]'],
      ['wait', 500],
      ['click', '[data-act="back"]'],
      ['wait', 400],
      ['click', '[data-to="/blocklist"]'],
      ['wait', 500],
      ['click', '[data-act="back"]'],
      ['wait', 400],
      ['check', 'location.hash === "#/me"'],
      ['click', '[data-act="go"][data-to="/settings"]'],
      ['wait', 500],
      ['check', 'location.hash === "#/settings"'],
      ['click', '[data-act="back"]'],
      ['wait', 400],
      ['click', '[data-act="switchUser"][data-id="u_ayu"]'],
      ['wait', 600],
      ['check', 'App.S.state.session.userId === "u_ayu"'],
      ['click', '[data-act="switchUser"][data-id="u_me"]'],
      ['wait', 600],
      ['shot', 'T16-switch-back']
    ]
  },
  {
    id: 'T16-5', title: '内容举报闭环（社区 → 详情 → 举报 → 记录）', route: '/community',
    setup: [['eval', 'App.S.reset(true); App.as("u_me"); App.render(); return true']],
    steps: [
      ['click', '[data-to="/post/po_4"]'],
      ['wait', 600],
      ['click', '[data-act="postMore"]'],
      ['wait', 400],
      ['click', '[data-act="go"][data-to^="/report/new"]'],
      ['wait', 600],
      ['has', '.card p', '帖子「'],
      ['click', '[data-act="pickReason"][data-v="广告引流"]'],
      ['wait', 300],
      ['type', '#rp-detail', '正文里引导私下加群代购。'],
      ['click', 'button[type="submit"]'],
      ['wait', 1100],
      ['check', 'location.hash.indexOf("#/report/rp_") === 0'],
      ['has', '.tag.apr', '待处理'],
      ['shot', 'T16-report-submitted'],
      ['click', '[data-act="go"][data-to="/report/list"]'],
      ['wait', 600],
      ['check', 'document.body.innerText.includes("帖子「周末宠物市集」")'],
      ['shot', 'T16-report-list']
    ]
  }
);

module.exports.push(
  {
    id: 'T16-6', title: '首页入口与深链均对应真实视图', route: '/home',
    setup: [['eval', 'App.S.reset(true); App.as("u_me"); App.render(); return true']],
    steps: [
      ['click', '.wide'],
      ['wait', 500],
      ['check', 'document.querySelector(".sheet").classList.contains("on")'],
      ['eval', 'App.closeSheet(); return true'],
      ['click', '.rail .post'],
      ['wait', 600],
      ['check', 'location.hash.indexOf("#/post/") === 0'],
      ['click', '[data-act="back"]'],
      ['wait', 400],
      ['hash', '/user/u_ayu'],
      ['wait', 600],
      ['has', '.phead h1', '阿柚'],
      ['hash', '/topic/t_walk'],
      ['wait', 600],
      ['check', 'document.body.innerText.includes("发到这个话题")'],
      ['hash', '/pet/p_buding/health'],
      ['wait', 600],
      ['check', 'document.body.innerText.includes("健康")'],
      ['hash', '/request/r_2/manage'],
      ['wait', 600],
      ['check', 'document.body.innerText.includes("申请人")'],
      ['hash', '/order/r_3/chat'],
      ['wait', 600],
      ['check', 'document.body.innerText.includes("未分享")'],
      ['hash', '/review/r_10'],
      ['wait', 600],
      ['check', 'document.body.innerText.includes("评价")'],
      ['shot', 'T16-deeplink'],
      ['hash', '/post/po_not_exist'],
      ['wait', 600],
      ['has', '.empty b', '内容不存在或已删除'],
      ['hash', '/order/r_not_exist'],
      ['wait', 600],
      ['check', 'document.body.innerText.length > 40'],
      ['shot', 'T16-deeplink-404']
    ]
  }
);

/* ---------------- T17 · 视觉与权限回归 ---------------- */
module.exports.push(
  {
    id: 'T17-1', title: '375px 宽度下关键页无横向溢出', route: '/home', view: 375,
    setup: [['eval', 'App.S.reset(true); App.as("u_me"); App.render(); return true']],
    steps: [
      ['check', 'document.documentElement.scrollWidth === 375'],
      ['shot', 'T17-375-home'],
      ['hash', '/community'],
      ['wait', 600],
      ['check', 'document.documentElement.scrollWidth === 375'],
      ['shot', 'T17-375-community'],
      ['hash', '/services'],
      ['wait', 600],
      ['check', 'document.documentElement.scrollWidth === 375'],
      ['hash', '/me'],
      ['wait', 600],
      ['check', 'document.documentElement.scrollWidth === 375'],
      ['hash', '/order/r_3'],
      ['wait', 600],
      ['check', 'document.documentElement.scrollWidth === 375'],
      ['shot', 'T17-375-order'],
      ['hash', '/review/r_5'],
      ['wait', 600],
      ['check', 'document.documentElement.scrollWidth === 375']
    ]
  },
  {
    id: 'T17-2', title: '首页横滑轨首尾卡对齐外边距', route: '/home',
    setup: [['eval', 'App.S.reset(true); App.as("u_me"); App.render(); return true']],
    steps: [
      ['check', '(function(){const r=document.querySelector(".rail");const c=r.querySelectorAll(".post");const a=c[0].getBoundingClientRect();const l=c[c.length-1].getBoundingClientRect();return Math.round(a.left)===20})()'],
      ['shot', 'T17-rail-start'],
      ['eval', 'const r=document.querySelector(".rail"); r.scrollLeft = r.scrollWidth; return true'],
      ['wait', 500],
      ['check', '(function(){const r=document.querySelector(".rail");const c=r.querySelectorAll(".post");const l=c[c.length-1].getBoundingClientRect();const rr=r.getBoundingClientRect();return Math.abs(rr.right-l.right-20)<=2})()'],
      ['shot', 'T17-rail-end']
    ]
  },
  {
    id: 'T17-3', title: '超长评价与长评论不撑破布局', route: '/post/po_1',
    setup: [['eval', 'App.S.reset(true); App.as("u_me"); App.state && 0; return true']],
    steps: [
      ['type', '#cmt', '我家这只也是走两步就停，早上从北门走到观音禅寺要歇三次，后来把牵引换成短一点、路线改成缓坡才走完，你要是也遇到同样情况可以试试看，别硬撑。'],
      ['click', '[data-act="sendComment"]'],
      ['wait', 600],
      ['check', 'document.documentElement.scrollWidth === 390'],
      ['check', 'document.querySelector("#thread").innerText.includes("把牵引换成短一点")'],
      ['shot', 'T17-long-comment'],
      ['hash', '/review/r_5'],
      ['wait', 600],
      ['check', 'document.documentElement.scrollWidth === 390'],
      ['shot', 'T17-review-page']
    ]
  },
  {
    id: 'T17-4', title: '弹层可关闭且恢复页面滚动', route: '/home',
    setup: [['eval', 'App.S.reset(true); App.as("u_me"); App.render(); return true']],
    steps: [
      ['click', '[data-act="openWalk"]'],
      ['wait', 400],
      ['check', 'document.body.classList.contains("sheet-open")'],
      ['eval', 'document.getElementById("scrim").click(); return true'],
      ['wait', 400],
      ['check', 'document.body.classList.contains("sheet-open") === false'],
      ['check', 'document.querySelector(".sheet").classList.contains("on") === false'],
      ['shot', 'T17-sheet-closed']
    ]
  },
  {
    id: 'T17-5', title: '底部固定栏不遮挡最后一项', route: '/request/r_1',
    setup: [['eval', 'App.S.reset(true); App.as("u_me"); App.render(); return true']],
    steps: [
      ['eval', 'const a=document.getElementById("app"); a.scrollTop = a.scrollHeight; return true'],
      ['wait', 500],
      ['check', '(function(){const view=document.getElementById("view");const kids=[...view.children];let maxB=0;kids.forEach(k=>{const b=k.getBoundingClientRect().bottom;if(b>maxB)maxB=b});const dt=document.getElementById("dock").getBoundingClientRect().top;return maxB <= dt + 1})()'],
      ['shot', 'T17-dock-bottom']
    ]
  },
  {
    id: 'T17-6', title: '游客敏感深链不泄露地址与健康', route: '/order/r_3/chat',
    setup: [['eval', 'App.S.reset(true); App.S.state.session.loggedIn=false; App.S.state.session.userId=""; App.save(); App.render(); return true']],
    steps: [
      ['wait', 500],
      ['check', 'document.body.innerText.indexOf("凤岭南路") === -1'],
      ['check', 'document.body.innerText.indexOf("髋关节") === -1'],
      ['shot', 'T17-guest-chat'],
      ['hash', '/pet/p_buding/health'],
      ['wait', 600],
      ['check', 'document.body.innerText.indexOf("髋关节") === -1'],
      ['check', 'document.body.innerText.indexOf("过敏") === -1'],
      ['hash', '/request/r_1/manage'],
      ['wait', 600],
      ['check', 'document.body.innerText.indexOf("阿柚") === -1'],
      ['shot', 'T17-guest-manage']
    ]
  },
  {
    id: 'T17-7', title: '非当事人与被拉黑方不泄露敏感信息', route: '/order/r_3/chat',
    setup: [['eval', 'App.S.reset(true); App.S.state.blocks.push({by:"u_me",target:"u_laozhou",at:"2026-12-04 09:00"}); App.as("u_laozhou"); App.render(); return true']],
    steps: [
      ['wait', 500],
      ['check', 'document.body.innerText.indexOf("凤岭南路") === -1'],
      ['shot', 'T17-outsider-chat'],
      ['hash', '/order/r_4/chat'],
      ['wait', 600],
      ['check', 'document.body.innerText.indexOf("凤岭南路") === -1'],
      ['check', 'document.body.innerText.indexOf("髋关节") === -1'],
      ['hash', '/request/r_1'],
      ['wait', 600],
      ['check', 'document.body.innerText.includes("未分享") === true || document.body.innerText.indexOf("凤岭南路") === -1'],
      ['shot', 'T17-outsider-request']
    ]
  }
);

/* ---------------- T18 · 交付清单 ---------------- */
module.exports.push(
  {
    id: 'T18-1', title: '交付清单页展示版本、入口与待确认项', route: '/index',
    setup: [['eval', 'App.S.reset(true); App.as("u_me"); App.render(); return true']],
    steps: [
      ['check', 'window.PROTO_VERSION.proto === "proto v1.0"'],
      ['check', 'window.PROTO_VERSION.data === "cz-1.0.6"'],
      ['check', 'window.PROTO_VERSION.frozen === "2026-12-04"'],
      ['check', 'document.body.innerText.includes("116 / 116 通过")'],
      ['check', 'document.body.innerText.includes("运营工作台")'],
      ['check', 'document.body.innerText.includes("模拟态与待确认")'],
      ['check', 'document.querySelectorAll("[data-to], a[href]").length > 30'],
      ['shot', 'T18-index-top'],
      ['eval', 'const a=document.getElementById("app"); a.scrollTop=a.scrollHeight; return true'],
      ['wait', 400],
      ['shot', 'T18-index-assumptions']
    ]
  },
  {
    id: 'T18-2', title: '走查卡可逐步打开对应页面', route: '/flow',
    setup: [['eval', 'App.S.reset(true); App.as("u_me"); App.render(); return true']],
    steps: [
      ['check', 'document.body.innerText.includes("主链路：从建档到互评")'],
      ['check', 'document.querySelectorAll("[data-act=\\"go\\"]").length >= 11'],
      ['shot', 'T18-flow'],
      ['click', '[data-act="go"][data-to="/pets"]'],
      ['wait', 500],
      ['check', 'location.hash === "#/pets"'],
      ['click', '[data-act="back"]'],
      ['wait', 400],
      ['check', 'location.hash === "#/flow"'],
      ['click', '[data-act="go"][data-to="/review/r_10"]'],
      ['wait', 600],
      ['check', 'location.hash === "#/review/r_10"']
    ]
  },
  {
    id: 'T18-3', title: '演示控制台可跳转运营端与验收索引', route: '/home',
    setup: [['eval', 'App.S.reset(true); App.as("u_me"); App.render(); return true']],
    steps: [
      ['exists', '#demo a[href="ops.html"]'],
      ['exists', '#demo a[href="#/index"]'],
      ['click', '#demo a[href="#/index"]'],
      ['wait', 600],
      ['check', 'location.hash === "#/index"'],
      ['shot', 'T18-entry-from-console']
    ]
  }
);
