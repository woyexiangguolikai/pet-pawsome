# DEV01 验收记录 · 小程序外壳、微信登录与个人资料

- Issue：[#1](https://github.com/woyexiangguolikai/pet-pawsome/issues/1)
- PR：[#11](https://github.com/woyexiangguolikai/pet-pawsome/pull/11)
- 分支：`feat/dev01-shell-auth`
- 业务依据：PRD 第 4 章（信息架构）、5.1（档案与个人资料）、8 章（权限）；原型 `T00`、`T01`
- 记录时间：2026-12-04（微信测试环境补验）
- 状态：**模拟器与真实登录已通过；真机三项待扫码**（未合并、未发布）

## 一、验证环境

| 项 | 值 |
|---|---|
| 被测提交 | `10281ee`（修复提交，见「四、本轮修复」） |
| 微信开发者工具 | 2.02.2609240（Windows） |
| 基础库 | **3.18.2**（2026.11.30 20:55:02，控制台实测输出） |
| 小程序 AppID | `wxa36284295094324e`（IDE 内 `Using AppID` 校验通过） |
| 模拟器 | iPhone 12/13 (Pro)，iOS 10.0.1（IDE 默认） |
| 服务端 | Node.js v22.22.2，`AUTH_MODE=wx`，凭据经 `server/.env` 注入（已 gitignore，不入库） |
| 自动化通道 | 微信开发者工具官方 `wechatide` skill（client `WorkBuddy`，已授权） |

## 二、验收条件对照

| # | 验收点 | 验证方式 | 结果 | 证据 |
|---|---|---|---|---|
| 1 | 开发者工具编译 | `create_preview_qrcode` 真实编译，包体 49783 B | 通过 | 无编译错误；`/health` 返回 `wxConfigured:true` |
| 2 | 四 Tab 切换与选中态 | 模拟器内依次切换，逐页读 `currentPage.route` + 截图 | 通过 | 路由：home → community → services → me → home；每步 TabBar `selected` 与路由一致 |
| 3 | 控制台无报错 | `get_simulator_console` 全量 / error / warn 三次过滤 | 通过 | 仅 2 条 info：基础库版本、Lazy code loading；error 与 warn 均为空 |
| 4 | 网络无异常请求 | `get_simulator_network` 全量 + 关键字过滤 | 通过 | 游客态仅上报域名请求；取消登录路径对业务接口 0 请求 |
| 5 | 真实 `wx.login → code2session` | 模拟器点「微信一键登录」，服务端 `AUTH_MODE=wx` 调官方接口 | 通过 | `POST /api/auth/login` → 200；`users` 1→2、`sessions` 落 1 条 |
| 6 | 取消登录无业务写入 | 登录页点「暂不授权」 | 通过 | 返回首页；对 `/api/auth/login` **0 次请求**；`users` / `sessions` 行数不变 |
| 7 | 成功登录回原入口 | 登录成功后读页面栈 | 通过 | 栈为 `home → /pages/profile-edit/index?from=home`，与 `redirect` 一致（连续两次复现） |
| 8 | 退出后受保护操作再次要求登录 | 设置页退出 → 回首页点写操作 | 通过 | 本地 token 与缓存清空；会话 `revoked_at` 已写；再次跳登录页并带原 `reason`/`redirect` |
| 9 | 昵称保存与回显 | 输入「阿柚的邻居」→ 保存 → 重新打开资料页 | 通过 | 落库 `profile_completed=1`；重开页面输入框回显「阿柚的邻居」 |
| 10 | 头像选择（模拟器） | `chooseAvatar` 为系统选择器 | 未测 | 系统面板无法在模拟器内程序化选择，转真机项（见「五」） |
| 11 | 375px 无横向溢出 | 静态校验 + 12 页离线预览 | 通过 | `npm run check`、`npm run preview:shoot` → 12/12 `scrollWidth=375` |
| 12 | 自动化回归 | `npm test` | 通过 | 44 / 44 |

截图（真实模拟器，`docs/screenshots/wx/`）：

| 文件 | 内容 |
|---|---|
| `01-home.png` | 游客首页（四 Tab，首页选中） |
| `02-community.png` | 社区（社区选中） |
| `03-services.png` | 服务（服务选中） |
| `04-me.png` | 我的·游客（修复后） |
| `04-me-before.png` | 我的·游客（**修复前**：按钮吃宽、文案竖排截断） |
| `05-home-back.png` | 切回首页（首页选中） |
| `06-me-logged-in.png` | 我的·已登录（昵称、头像占位、加入时间） |
| `08-login.png` | 登录页（带 reason / redirect） |
| `09-cancel-back-home.png` | 取消登录后回首页 |
| `10-login-503.png` | 登录失败态（修复后文案） |
| `11-profile-edit.png` | 编辑资料（头像修复后为圆形） |
| `12-nickname-edit.png` | 昵称输入（5/20） |
| `13-profile-echo.png` | 重开资料页回显 |
| `14-logout-confirm.png` | 退出二次确认 |

## 三、复跑方式与实际输出

```bash
# 1. 服务端（凭据走 server/.env，不入库）
npm run dev
# [api] listening http://127.0.0.1:8787  authMode=wx
# GET /health → {"authMode":"wx","wxConfigured":true}

# 2. 开发者工具（官方 skill 通道）
wechatide -c WorkBuddy check_wechatide_status
# versionRelation=equal, loginExpired=false
wechatide -c WorkBuddy create_preview_qrcode --project <miniprogram>
# 编译通过，包体 49783 B

# 3. 四 Tab / 控制台 / 网络
wechatide -c WorkBuddy automation_runtime_info --action pageStack
wechatide -c WorkBuddy get_simulator_console --command "grep -in error"   # 空
wechatide -c WorkBuddy get_simulator_network --command "grep -n 8787"     # 仅登录时一条 POST

# 4. 本地回归
npm test        # tests 44 / pass 44 / fail 0
npm run check   # 页面 8 个 · 文件 32 个 · 事件绑定 21 处
```

说明：自定义 TabBar 不在页面选择器树内（`.tb-item` 报 `no such element`），因此四 Tab 切换通过
`getTabBar().onTap({dataset:{index}})` 触发**组件自身的点击处理函数**（与真实点击同一入口，含
「同索引直接返回」判断），再用 `currentPage.route` 与 TabBar `selected` 双向核对，而非直接 `switchTab`。

## 四、本轮修复

| # | 现象 | 根因 | 修法 |
|---|---|---|---|
| 1 | 「我的」游客卡文案被挤成 3–4 字一行并截断为「还没…」 | 原生 `button` 默认宽度 184px，在 flex 行内吃掉文案列 | `.me-login` 固定 `168rpx`，并把副文案收短为「登录后可保存档案与需求」 |
| 2 | 资料页头像渲染成横向椭圆 | `button:not([size=mini])` 优先级高于单类选择器，`width:180rpx` 被覆盖；主轴可用 `flex-basis` 规避，交叉轴不行 | 改用 `.avatar-wrap .avatar-pick` 双类选择器，实测 93×93 圆形 |
| 3 | 登录失败时向用户显示 `WX_APPID` / `WX_SECRET` 等内部配置名 | 直接透传服务端 message | 改为「登录服务暂不可用，请稍后重试」，开发提示不含变量名；同步更新断言并新增「不得出现变量名」的负向断言 |
| 4 | 服务端启动总提示「未配置 WX_APPID / WX_SECRET」 | `app.config.wxConfigured` 字段不存在，`!undefined` 恒真 | 改为判断 `wxAppId && wxSecret` |

修复后复测：编译通过、四 Tab 与选中态一致、控制台 0 报错、`npm test` 44/44、`npm run check` 通过。

## 五、未验证项与最小动作

| 未验证项 | 原因（查过哪里） | 影响 | 下一步 |
|---|---|---|---|
| 真机四 Tab / 头像选择与取消 / 昵称保存与回显 | 需真机扫码；模拟器的 `chooseAvatar` 为系统面板，无法程序化 | 系统授权回执与真机渲染未覆盖 | 用「真机调试」扫码后逐项走查（`127.0.0.1` 经真机调试代理可达，无需改域名） |
| 真机机型的 375px 视觉 | 同上 | 预览为 IDE 模拟器渲染 | 与上项同批完成 |

以上两项**不阻塞** #1 的代码质量判断，但按「真机未测」如实标注，不作为通过。

## 六、凭据处理说明（重要）

测试期间发现 `server/.env.example`（**已入库的模板文件**）被填入了真实 `WX_SECRET`。已处理：

1. 立即把 `WX_APPID` / `WX_SECRET` 迁到 `server/.env`（`.gitignore` 第 6 行已忽略，权限 600）；
2. 用 `git checkout --` 还原 `server/.env.example` 为空占位；
3. 核验 `git log -p --all -- server/.env.example` 中无 32 位密钥串，**密钥从未进入 git 历史**，无需改写历史。

建议：该 Secret 曾以明文落在一个会被提交的文件里，若此前有过任何形式的分享，请在小程序后台**重置 AppSecret**；
后续只写 `server/.env`，不要写模板文件、不要贴进聊天或工单。

## 七、实现说明（便于评审）

- 服务端零运行时依赖：`node:http` 手写路由 + `node:sqlite`；`sessions` 表存 **token 的 sha256**，
  不存明文；退出登录写 `revoked_at`，鉴权时同时校验过期与撤销。
- 「拒绝无写入」由结构保证：先 `exchangeCode` 拿 openid，**成功后才进入事务**写 `users` / `sessions`；
  任何失败分支都在事务之前抛出，接口层映射为 400/401/502/503。
- 模拟登录双重闸门：`AUTH_MODE=mock` 必须同时满足 `ALLOW_MOCK_AUTH=1` 且 `NODE_ENV!=production`，
  否则进程启动即失败；生产路径只有真实 `code2session`。**本次验收全部走真实 `wx` 模式。**
- 前端写操作统一走 `session.ensureLogin()`：未登录先跳登录页并带 `redirect`，
  拒绝则原地返回并提示「已取消，未提交任何内容」。
- 自定义 TabBar 用视图绘制图标（无位图资源），选中态由各 tab 页 `onShow` 同步。

## 八、遗留与边界

- 首页主卡的写操作是「保存个人资料」，而不是「发布需求」——发布需求属 #4，届时复用同一个
  `ensureLogin` 门，不需要改登录链路。
- 社区、服务两个 Tab 目前是明确标注的空态页，不伪造列表数据；对应 #3、#4。
- `宠物档案` 页只有读取接口与空态，数据模型、健康资料与按单授权在 #2 实现。
- 本地 `server/data/app.db` 中另有 1 条早期 mock 联调遗留用户，仅本地存在、已 gitignore，不影响结论。
