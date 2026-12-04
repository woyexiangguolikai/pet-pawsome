# DEV01 验收记录 · 小程序外壳、微信登录与个人资料

- Issue：[#1](https://github.com/woyexiangguolikai/pet-pawsome/issues/1)
- 分支：`feat/dev01-shell-auth`
- 业务依据：PRD 第 4 章（信息架构）、5.1（档案与个人资料）、8 章（权限）；原型 `T00`、`T01`
- 记录时间：2026-12-04
- 状态：**待评审**（未合并、未发布）

## 一、验证环境

| 项 | 值 |
|---|---|
| Node.js | v22.22.2（使用内置 `node:sqlite`、`node:test`） |
| 操作系统 | Windows 10/11（Git Bash） |
| 浏览器（离线预览） | Edge headless（CDP，375×812，DPR 2） |
| 微信开发者工具 | 已安装并登录，但**无法打开本项目**：CLI 报 `APPID_ERROR 不存在此 AppID`，见「四、未验证项」 |
| 小程序 AppID | 未取得 |
| WX_APPID / WX_SECRET | 未取得（不落盘、不入库） |

## 二、验收条件对照

Issue 的 Given / When / Then：*游客从首页发起写操作 / 拒绝后再授权 / 拒绝无写入，授权回原入口；375px 无横向溢出*。

| # | 验收点 | 验证方式 | 结果 | 证据 |
|---|---|---|---|---|
| 1 | 四 Tab 可切换，选中态与页面一致 | 静态校验：`app.json` 四页 + `custom-tab-bar` 四文件 + 每个 tab 页都有 `getTabBar` 同步 | 通过 | `npm run check` → `页面 8 个 · 文件 32 个 · 事件绑定 21 处` |
| 2 | 游客从首页发起写操作 | 客户端逻辑测试：`pages/home/index.js` 的 `onPrimary()`，未登录时不得发请求、必须跳登录页并带回跳参数 | 通过 | `test/client/auth-gate.test.js` → 「游客从首页发起写操作」 |
| 3 | 拒绝授权 | 测试：登录页 `onCancel()` → 0 次请求、不写 token、`navigateBack`、向调用方 emit `cancelled` | 通过 | 同上 →「登录页拒绝授权」 |
| 4 | 拒绝无写入（服务端） | 接口测试：无效 code / 失败 code 连续两次 → `401`，`users`、`sessions` 行数均 0 | 通过 | `server/test/auth.test.js` →「微信登录失败…不落库」 |
| 5 | 拒绝后再授权 → 回原入口并继续原动作 | 测试：登录成功写入 token、emit `loggedIn`、`redirectTo` 到 `redirect` 参数（资料页）；首页入口传的就是该参数 | 通过 | 同上 →「授权成功…落到原入口」 |
| 6 | 登录失败不产生用户 | 接口测试：缺 code `400`、超长 code `400`、`wx` 模式缺凭据 `503 WX_NOT_CONFIGURED`，三种情况 `users` 均为 0 | 通过 | `server/test/auth.test.js`、`auth.test.js` 安全闸门用例 |
| 7 | 个人资料校验 | 双层校验：前端拦截不发请求；服务端 `400 VALIDATION_FAILED` 带字段错误，且同批字段不落库 | 通过 | `test/client/profile.test.js`、`server/test/profile.test.js` |
| 8 | 头像上传可用 | 接口测试：PNG 上传 → `/uploads/*` 可访问且 `content-type: image/png`；非图片 415、>2MB 413、路径穿越 404、重复上传只留一份 | 通过 | `server/test/profile.test.js` |
| 9 | 退出登录即失效 | 接口测试：`POST /api/auth/logout` 后该 token 401，另一会话不受影响；客户端测试：服务端失败也清本地 token | 通过 | `server/test/auth.test.js`、`test/client/profile.test.js` |
| 10 | 375px 无横向溢出 | ①静态：WXSS/WXML 内固定 `px` 宽度 >335px、`rpx` 宽度 >750 判失败；②离线布局预览：12 个页面在 375×812 下 `scrollWidth` 全部等于 375 | 通过（预览） | `npm run check`、`npm run preview:shoot` → `12/12` |

## 三、复跑方式与实际输出

```bash
npm run check
# [check] 页面 8 个 · 文件 32 个 · 事件绑定 21 处 · 样式行 972 行
# [check] 通过：结构、事件绑定、宽度约束均符合预期

npm test
# tests 44 / pass 44 / fail 0
#   接口 29 项：登录、会话、权限、资料、头像、健康检查、安全闸门
#   客户端 15 项：首页登录门、登录页拒绝/成功/失败、资料校验与保存、头像、返回拦截、退出登录

npm run preview:shoot
# 01-home-guest … 12-services 全部 scrollWidth=375
# [shoot] 12/12 页在 375px 下无横向溢出
```

截图（375×812，离线布局预览）：`docs/screenshots/`，共 12 张，含游客/已登录首页、
登录页成功与失败态、我的（游客/已登录）、编辑资料（正常/报错）、设置、档案空态、社区、服务。

## 四、未验证项与解除阻塞的最小动作

| 未验证项 | 原因（查过哪里） | 影响 | 下一步 / 最小动作 |
|---|---|---|---|
| 开发者工具编译与模拟器运行 | 用官方 CLI 依次尝试 `auto`、`open`；`project.config.json` 分别填 `touristappid` 与空 AppID，均返回 `APPID_ERROR 不存在此 AppID`（IDE 已登录，`islogin` 返回 `{"login":true}`） | 无法提供模拟器截图；模板编译期错误（如 WXSS 不支持的属性）可能漏检 | 提供可用的 AppID 或测试号（小程序后台 → 开发管理），或允许在 IDE 里手动选「测试号」导入 `miniprogram/` |
| 真实微信登录（`code2session`） | 缺 `WX_APPID` / `WX_SECRET`，且不应索取明文密钥 | 真机登录链路未跑通；当前以 `AUTH_MODE=mock` 验证服务端会话逻辑 | 部署时用环境变量注入凭据（不写进仓库），再跑一次真机登录 |
| 真机 375px 布局 | 无 AppID 无法真机预览 | 预览为 HTML 转译，非小程序渲染 | 同上；拿到 AppID 后在 iPhone SE / 安卓 375 宽度各走一遍四 Tab |
| 微信订阅消息、分享卡片 | 属 #7 范围，本单未涉及 | 无 | #7 实现 |
| 昵称/头像的微信侧授权回执 | `chooseAvatar` 与 `type="nickname"` 需真机 | 未验证系统填写面板 | 真机联调时补 |
| 多人并发登录同一 openid | 未做压测 | 低 | 上线前在 #10 做并发验证 |

## 五、实现说明（便于评审）

- 服务端零运行时依赖：`node:http` 手写路由 + `node:sqlite`；`sessions` 表存 **token 的 sha256**，
  不存明文；退出登录写 `revoked_at`，鉴权时同时校验过期与撤销。
- 「拒绝无写入」由结构保证：先 `exchangeCode` 拿 openid，**成功后才进入事务**写 `users` / `sessions`；
  任何失败分支都在事务之前抛出，接口层映射为 400/401/502/503。
- 模拟登录双重闸门：`AUTH_MODE=mock` 必须同时满足 `ALLOW_MOCK_AUTH=1` 且 `NODE_ENV!=production`，
  否则进程启动即失败；生产路径只有真实 `code2session`。
- 前端写操作统一走 `session.ensureLogin()`：未登录先跳登录页并带 `redirect`，
  拒绝则原地返回并提示「已取消，未提交任何内容」。
- 自定义 TabBar 用视图绘制图标（无位图资源），选中态由各 tab 页 `onShow` 同步。

## 六、遗留与边界

- 首页主卡的写操作是「保存个人资料」，而不是「发布需求」——发布需求属 #4，届时复用同一个
  `ensureLogin` 门，不需要改登录链路。
- 社区、服务两个 Tab 目前是明确标注的空态页，不伪造列表数据；对应 #3、#4。
- `宠物档案` 页只有读取接口与空态，数据模型、健康资料与按单授权在 #2 实现。
