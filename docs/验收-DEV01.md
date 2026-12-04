# DEV01 验收记录 · 小程序外壳、微信登录与个人资料

- Issue：[#1](https://github.com/woyexiangguolikai/pet-pawsome/issues/1)
- PR：[#11](https://github.com/woyexiangguolikai/pet-pawsome/pull/11)
- 分支：`feat/dev01-shell-auth`
- 业务依据：PRD 第 4 章（信息架构）、5.1（档案与个人资料）、8 章（权限）；原型 `T00`、`T01`
- 记录时间：2026-12-04（微信测试环境补验：模拟器 → 真机）
- 状态：**模拟器、真实登录、真机三项全部通过**（待验收合并，未合并、未发布）

## 一、验证环境

| 项 | 值 |
|---|---|
| 被测提交 | `8ac193e`（真机头像修复，见「四、本轮修复」第 5 条） |
| 微信开发者工具 | 2.02.2609240（Windows） |
| 基础库（模拟器） | **3.18.2**（2026.11.30 20:55:02，控制台实测输出） |
| 基础库（真机） | **3.17.6**（`wx.getSystemInfoSync().SDKVersion` 实测） |
| 真机 | OnePlus PJF110 / Android 16 / 微信 8.0.79 |
| 小程序 AppID | `wxa36284295094324e`（IDE 内 `Using AppID` 校验通过） |
| 模拟器 | iPhone 12/13 (Pro)，iOS 10.0.1（IDE 默认） |
| 服务端 | Node.js v22.22.2，`AUTH_MODE=wx`，凭据经 `server/.env` 注入（已 gitignore，不入库） |
| 自动化通道 | 微信开发者工具官方 `wechatide` skill（client `WorkBuddy`，已授权） |
| 真机联调网络 | 服务端 `HOST=0.0.0.0:8787`；真机 `apiBase` 临时指向 `http://192.168.1.3:8787`（**未提交**，验收后已还原为 `127.0.0.1`） |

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
| 10 | 头像选择（模拟器） | `chooseAvatar` 为系统选择器 | 未测·已由真机覆盖 | 系统面板无法在模拟器内程序化选择，见第 13 条 |
| 11 | 375px 无横向溢出 | 静态校验 + 12 页离线预览 | 通过 | `npm run check`、`npm run preview:shoot` → 12/12 `scrollWidth=375` |
| 12 | 自动化回归 | `npm test` | 通过 | 48 / 48 |

**真机项（真机调试，非模拟器）**

| # | 验收点 | 验证方式 | 结果 | 证据 |
|---|---|---|---|---|
| 13 | 真机四 Tab 切换与选中态 | 真机逐项切 Tab，每步读 `currentPage.route` + TabBar `selected` | 通过 | `home → community → services → me → home`，选中态 0/1/2/3/0 与路由逐项一致 |
| 14 | 真机 `wx.login → code2session` | 真机点登录，服务端 `AUTH_MODE=wx` | 通过 | 请求落 `http://192.168.1.3:8787/api/auth/login`（拦截实测）；`sessions` 3→4；命中同一微信账号既有用户；登录后回原入口 `pages/profile-edit/index` |
| 15 | 真机未登录访问受保护页 | 真机直接 `navigateTo` 资料页 | 通过 | 被拦回 `pages/login/index`，并携带原 `redirect` 与 `reason` |
| 16 | 真机头像选择与即时渲染 | 真机点「更换」→ 选择图片 → 上传 | 通过（修复后） | `avatar_url` 更新为新文件名；页面 `avatarUrl` 同一时刻变为本地临时文件；我的页 `avatarFull` 同步为新文件；修复前为纯色空白，见「四」第 5 条 |
| 17 | 真机昵称保存与重开回显 | 真机输入 → 保存 → 重开资料页 | 通过 | 落库 `profile_completed=1`；重开输入框回显一致；保存后自动回到首页 |
| 18 | 真机控制台 | 全流程后复查 | 通过 | error 过滤为空 |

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
npm test        # tests 48 / pass 48 / fail 0
npm run check   # 页面 8 个 · 文件 32 个 · 事件绑定 21 处

# 5. 真机（真机调试会话建立后，随时切换端口）
# HOST=0.0.0.0 npm run dev                       # 真机可访问
# miniprogram/config.js: apiBase → http://<PC 局域网 IP>:8787   # 临时，勿提交
wechatide -c WorkBuddy automation_viewport_action --action remote --auto
wechatide -c WorkBuddy automation_evaluate --project <miniprogram> --fn-source \
  'function(){var s=wx.getSystemInfoSync();return {sdk:s.SDKVersion,model:s.model}}'
# → sdk 3.17.6 / model PJF110（与模拟器 3.18.2 / devtools 区分）
wechatide -c WorkBuddy automation_viewport_action --action close   # 结束后关闭真机会话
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
| 5 | 真机头像上传成功但显示纯色空白，无任何文字或图片 | 真机 `<image src="http://…">` 被安全策略拦截：节点有 86×86 尺寸却零像素绘制，且**不触发错误回调**；同一地址 `wx.getImageInfo` / `wx.downloadFile` 均可正常解码（132px JPEG） | 新增 `utils/avatar.js`：`resolve()` 先 `wx.downloadFile` 到本地临时文件再渲染，失败回退远程地址（永不 reject）；两页头像统一走该解析，上传成功后即时换取本地文件 |

修复后复测：编译通过、四 Tab 与选中态一致、控制台 0 报错、`npm test` 48/48、`npm run check` 通过。

## 五、真机验证方式与取证边界

真机通过 `automation_viewport_action --action remote` 建立调试会话，连接指纹为
OnePlus PJF110 / Android 16 / 微信 8.0.79 / 基础库 3.17.6（模拟器为 3.18.2，可据此区分）。

**取证边界（如实说明）**：进入真机调试后，`simulator_screenshot` 返回的是**模拟器冻结的最后一帧**，
不随真机页面变化（实测：求值已切到社区，返回图仍停在「我的」，故不采用）。因此真机结论全部由
**运行时断言**支撑：`currentPage.route`、`TabBar.selected`、页面 data、`wx.get*` 调用结果、
以及服务端落库状态，均为真机进程内实测值。

真机联调的两个前置条件（均已在使用后还原/待撤销）：

1. 服务端需 `HOST=0.0.0.0:8787`（默认 `127.0.0.1` 真机不可达）；
2. Windows 防火墙需放行该端口（本机 WLAN 为「公用网络」，默认拦截）。验证时添加了仅限本地子网的临时规则
   `pet-pawsome dev 8787 (LAN only)`，可用 `Remove-NetFirewallRule -DisplayName 'pet-pawsome dev 8787 (LAN only)'` 删除。

## 六、剩余未覆盖项

| 未覆盖项 | 原因 | 影响 | 处理 |
|---|---|---|---|
| 真机 375px 视觉走查（多机型） | 仅一台 OnePlus PJF110 | 机型差异视觉风险 | 属发布前回归，不阻塞 #1 |
| 真机「选择头像时点取消」分支 | 系统面板只能人工点取消，本次验证走了成功分支 | 取消分支不走上传逻辑（`chooseavatar` 不触发即无请求），风险低 | 已在模拟器侧覆盖「不触发即无写入」的等价断言 |
| `apiBase` 生产域名 | 当前仓库值为 `127.0.0.1:8787`，真机需 https 且后台配置合法域名 | 真机联调需临时改地址（本次即如此，未提交） | 属发布配置，另行处理 |

## 七、凭据处理说明（重要）

测试期间发现 `server/.env.example`（**已入库的模板文件**）被填入了真实 `WX_SECRET`。已处理：

1. 立即把 `WX_APPID` / `WX_SECRET` 迁到 `server/.env`（`.gitignore` 第 6 行已忽略，权限 600）；
2. 用 `git checkout --` 还原 `server/.env.example` 为空占位；
3. 核验 `git log -p --all -- server/.env.example` 中无 32 位密钥串，**密钥从未进入 git 历史**，无需改写历史。

建议：该 Secret 曾以明文落在一个会被提交的文件里，若此前有过任何形式的分享，请在小程序后台**重置 AppSecret**；
后续只写 `server/.env`，不要写模板文件、不要贴进聊天或工单。

## 八、实现说明（便于评审）

- 服务端零运行时依赖：`node:http` 手写路由 + `node:sqlite`；`sessions` 表存 **token 的 sha256**，
  不存明文；退出登录写 `revoked_at`，鉴权时同时校验过期与撤销。
- 「拒绝无写入」由结构保证：先 `exchangeCode` 拿 openid，**成功后才进入事务**写 `users` / `sessions`；
  任何失败分支都在事务之前抛出，接口层映射为 400/401/502/503。
- 模拟登录双重闸门：`AUTH_MODE=mock` 必须同时满足 `ALLOW_MOCK_AUTH=1` 且 `NODE_ENV!=production`，
  否则进程启动即失败；生产路径只有真实 `code2session`。**本次验收全部走真实 `wx` 模式。**
- 前端写操作统一走 `session.ensureLogin()`：未登录先跳登录页并带 `redirect`，
  拒绝则原地返回并提示「已取消，未提交任何内容」。
- 自定义 TabBar 用视图绘制图标（无位图资源），选中态由各 tab 页 `onShow` 同步。

## 九、遗留与边界

- 首页主卡的写操作是「保存个人资料」，而不是「发布需求」——发布需求属 #4，届时复用同一个
  `ensureLogin` 门，不需要改登录链路。
- 社区、服务两个 Tab 目前是明确标注的空态页，不伪造列表数据；对应 #3、#4。
- `宠物档案` 页只有读取接口与空态，数据模型、健康资料与按单授权在 #2 实现。
- 本地 `server/data/app.db` 中另有 1 条早期 mock 联调遗留用户，仅本地存在、已 gitignore，不影响结论。
