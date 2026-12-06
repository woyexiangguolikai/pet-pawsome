# DEV10 验收：集成回归、埋点与发布验收

候选版本：`verify/dev10-acceptance` 分支，基线为冻结提交 `a459c6c`（树 `005a323a`，与已合入的 PR #20 一致）。
本轮在基线上只做三件事：补 P0 关键埋点、补 #9 遗留的异常单健康路径用例、补齐验收脚本与证据。业务规则、扫描口径、页面与既有接口未改。

- 环境：Node v22.23.4 · Windows 10.0.26300 x64 · 16 核 · `node --test` · SQLite（`node:sqlite`，单进程）· 微信通道为 mock
- 数据：全部虚构。账号为 `*_owner* / *_provider* / *_bystander*`，地址用明显虚构的门牌写法，健康值只写「虚构过敏项」这类泛称——具体测试值只留在脚本里，不写进证据文档，避免与哨兵同值
- 界面证据：**离线预览（375 / 390）**，不是真机、不是小程序运行截图；真机与弱网未测，见第六节

---

## 一、结论

| 验收项 | 结果 | 依据 |
|---|---|---|
| 用户主链路与回归（三角色） | 通过 | D10-01、D10-02；全量 254/254；静态检查通过 |
| 隐私与埋点 | 通过（服务端侧） | D10-06、D10-07；脱敏自检 9 张表命中 0；**客户端入口事件未接**，见 4.2 |
| 运营异常单遗留路径 | 通过 | D10-05：未开始拒绝 → 履约后仅过敏史 → 结案拒绝 |
| 微信与真机 | **未测** | 无小程序资质、测试号与真机；见 4.4 |
| 性能与上线门槛 | 部分通过 | 本机回环 P95 达标；HTTPS 域名、备份恢复、留存签核均未验，见 4.5 |

失败项：无。未测项与上线阻断见第六、七节，未计入通过。

---

## 二、本轮改动

| 文件 | 改动 | 原因 |
|---|---|---|
| `server/src/analytics.js`（新增） | 事件白名单（21 条）、上下文字段、值级脱敏、`analytics_events` 表、运营查询两个只读接口 | PRD 12 把关键埋点列为 P0，此前一条都没有；验收无从核对「触发次数与字段」 |
| `server/src/app.js` | 创建埋点实例；派发时注入 `ctx.track`；注册 `/api/ops/analytics/*` | 让各模块一行接入，不各自拼 SQL |
| `auth / pets / community / safety / requests / fulfillment / sessions / notifications` | 在 19 个业务写点接事件 | 事件必须来自服务端事实，不能由客户端自报 |
| `server/test/acceptance/dev10.test.js`（新增） | D10-01~07 | 本单验收用例 |
| `scripts/bench/dev10-bench.js`（新增） | 5 个场景、固定样本与并发、p50/p95/p99 | PRD 10.1 阈值需要可复跑的实测 |
| `scripts/audit/dev10-redaction.js`（新增） | 哨兵值扫描 9 张日志/审计/事件表 + 本轮证据文档 | 「日志、事件、截图不含地址/健康/联系方式/令牌」要能复核 |
| `scripts/preview/shoot.js` | 支持 `PREVIEW_WIDTH / SUFFIX / REPORT` | 同一套布局回归跑 375 与 390，不覆盖基线图 |
| `docs/screenshots/*-dev10-375/390.png`、`layout-report-dev10-*.json` | 18 张截图 + 2 份报告 | 主链路页面双宽度证据 |

埋点为什么现在补：派工单要求「对照 PRD 核对关键事件、触发次数和字段」。基线里 `analytics`/`events` 一张表都没有，只有 `order_events` 这类业务事件流，无法回答「有没有埋、埋了几次、字段对不对」。补的是最小可用面：服务端能观察到的事实 + 白名单 + 脱敏，不做客户端 SDK、不做看板。

---

## 三、用户主链路与回归

### 3.1 三角色（D10-01、D10-02）

| 角色 | 动作 | 实际结果 |
|---|---|---|
| 发布方（`u_owner`） | 建宠（含过敏史）→ 发布需求（含门牌）→ 选人 → 分享详细地址 → 确认完成 → 评价 | 全部 2xx；订单 `open → confirmed → in_progress → completed` |
| 申请方（`u_provider`） | 申请 → 读详情 → 读地址 → 会话发消息 → 开始履约 → 申请完成 → 评价 | 详情 200 但**无 `address` 字段**；中选后地址 `canRead=false`；分享后 `canRead=true` 且含门牌 |
| 旁观者（`u_bystander`） | 知道 ID 直连详情、地址、会话 | 三处均 403，分享后仍 403；宠物健康 404（不暴露存在性） |

取消闭环（D10-02）：发起取消 → 发起方自己同意被 409 拒 → 对方同意 → `cancelled`；取消后评价 `outcome=cancelled`。
评价（D10-01）：双方各一条落库，`GET /api/orders/:id/reviews` 的 `mine` / `peer` 均存在，信用视图可读。

### 3.2 双宽度布局（离线预览）

| 页面 | 375 scrollWidth | 390 scrollWidth | 末行可达 |
|---|---|---|---|
| 02-home-user | 375 | 390 | 是 |
| 11-community | 375 | 390 | 是 |
| 12-services | 375 | 390 | 是 |
| 18-order-chat-scroll | 375 | 390 | 是（长会话滚到底） |
| 19-order-chat-revoked | 375 | 390 | 是 |
| 20-order-chat-blocked | 375 | 390 | 是 |
| 21-profile-credit | 375 | 390 | 是 |
| 22-review-stars | 375 | 390 | 是 |
| 24-pet-health-plan | 375 | 390 | 是 |

9/9 页在两宽度下无横向溢出、固定底栏不遮末行。报告：`docs/screenshots/layout-report-dev10-375.json`、`-390.json`。
**这是浏览器里的离线预览**：空白页 + 固定视口，能验布局与溢出，不能替代真机、安全区与微信渲染。

### 3.3 回归实数

| 命令 | 结果 |
|---|---|
| `node --test server/test/acceptance/dev10.test.js` | 7 / 7，连续三次一致 |
| `npm test` | **254 / 254**（基线 247 + 本轮 7），0 失败、0 跳过 |
| `npm run check` | 通过（页面 19 · 文件 76 · 事件绑定 137 · 样式 2454 行） |

---

## 四、隐私与埋点

### 4.1 埋点清单（PRD 12.2 逐条）

| 事件 | 状态 | 触发点 | 属性（白名单） |
|---|---|---|---|
| login_success | 已接 | `POST /api/auth/login` | login_method、is_new |
| pet_create_success | 已接 | `POST /api/pets` | species、field_completeness |
| pet_visibility_change | 已接 | `POST /api/pets/:id/visibility` | from_visibility、to_visibility |
| reminder_authorize_result | 已接 | `POST /api/subscriptions/grant` | reminder_type、result |
| reminder_send_result | 已接 | 提醒任务处理 + 微信通道回执 | reminder_type、node、result_code、channel |
| feed_view | 已接 | 信息流首屏（翻页不重复计） | feed_type、item_count |
| post_publish_success | 已接 | `POST /api/community/posts` | image_count、topic_count、review_state |
| post_publish_fail | 已接 | 同上，审核拦截分支 | image_count、topic_count、fail_code、review_result |
| post_publish_start | **未接** | 页面进入时触发，服务端看不到 | —— |
| post_interaction | 已接 | 点赞 / 收藏 / 关注 / 评论 | interaction_type、target_type |
| report_submit | 已接 | `POST /api/reports`（去重补证不重复计） | target_type、reason_code |
| request_publish_success | 已接 | `POST /api/requests` | service_type、district、price_band |
| request_publish_fail | 部分 | 目前只覆盖表单校验失败 | service_type、fail_code |
| request_publish_start | **未接** | 页面进入时触发 | —— |
| request_detail_view | 已接 | `GET /api/requests/:id` | service_type、source、request_state |
| application_submit_success | 已接 | `POST /api/requests/:id/applications` | response_seconds |
| provider_select_success | 已接 | `POST /api/requests/:id/select` | application_count、publish_seconds |
| request_state_change | 已接 | 选人 / 开始 / 确认完成 / 同意取消 / 关闭 | from_state、to_state、actor_role、reason_code |
| conversation_message_send | 已接 | `POST /api/orders/:id/messages` | message_type、result |
| review_submit_success | 已接 | `POST /api/orders/:id/reviews` | rating、dimensions、cancelled |
| review_appeal_submit | 已接 | `POST /api/reviews/:id/appeal` | reason_type |

两条 `*_publish_start` 是页面进入事件，本期没有客户端 SDK，未接；`request_publish_fail` 只覆盖校验失败，未覆盖发布限制/窗口越界两条早退分支。两者都记在第六节，不当作已通过。

### 4.2 规则与实测

- 事件名与属性走白名单：未登记事件不落库（D10-07 断言 `record('unknown_event')` 返回 null 且行数不变）；白名单外的属性直接丢弃。
- 值级兜底：手机号、门牌写法、令牌形态、超长文本整值替换为 `[redacted]` 并计数，不做半截截断。
- 通用字段（page_id / source / app_version / device_os / city_code / anon_id）只从请求头取短枚举，含 `/` 允许、超长或非法字符留空；不从业务数据推断。
- 不记正文：私信正文、举报说明、申诉说明、健康文本、详细地址都不进事件；业务对象只记类型与 ID。
- D10-06 实测：`request_state_change` 3 条（open→confirmed、confirmed→in_progress、in_progress→completed），`feed_view` 2 条，登录 2 条；全表扫描不含地址、健康原文、手机号、两侧令牌；非运营查 `/api/ops/analytics/summary` 为 403。
- D10-07 实测：`ops_access_log` 三条「拒绝 / 放行 / 拒绝」按时间顺序成立，`reason=CASE_CLOSED`；审计、工单、处置四张表全文不含哨兵值。

### 4.3 撤回与拉黑

- 照护摘要授权后接单方可见；撤回后 403 `GRANT_REVOKED`，响应不回显健康原文。
- 拉黑后会话仍可读，但 `blocked=true`、`address.canRead=false`、`health.allowed=false`，自由文本被 409 `BLOCKED_TEXT_ONLY` 拒，只能发服务端预设短语；会话响应不含门牌与健康原文。与 T17-7 的口径一致。

### 4.4 脱敏自检（可复跑）

`node scripts/audit/dev10-redaction.js` → `docs/evidence/dev10-redaction.json`

| 表 | 行数 | 命中 |
|---|---|---|
| analytics_events | 13 | 0 |
| ops_access_log | 3 | 0 |
| ops_audit_log | 5 | 0 |
| ops_case_events | 7 | 0 |
| ops_decisions | 2 | 0 |
| notification_deliveries | 1 | 0 |
| notifications | 11 | 0 |
| request_events | 3 | 0 |
| order_events | 1 | 0 |

哨兵值：详细地址、健康原文、手机号、所有者/接单方/运营三个令牌。同一脚本也扫本轮证据文档（本文件、性能 JSON、脱敏 JSON），`docs` 命中 0；文档只写泛称、不写具体测试值，是为了避免说明文字被判成泄露。**未覆盖**：stdout 日志与反代 access log（需部署环境采集），见第六节。

---

## 五、运营异常单遗留路径（#9 未测项）

D10-05 按「不改扫描口径」跑通四段：

| 阶段 | 前置 | 结果 |
|---|---|---|
| 生成 | 订单 `confirmed`，服务时间过去 25 小时 | `sweepReport().abnormalOrders=1`，工单 `kind=abnormal_order`、`status=open` |
| 认领 | 运营 `林可` 认领 | 200 |
| 未开始拒绝 | 订单仍 `confirmed` 时调健康 | 403 `CARE_NOT_STARTED` |
| 履约后放行 | 订单 `in_progress`，工单仍开放 | 200，`fields=['allergyHistory']`，`value` 仅 `{allergyHistory}`；疫苗、病史键不存在 |
| 结案拒绝 | `record_only` 处置后 | 403 `CASE_CLOSED` |

审计三条（拒绝 / 放行 / 拒绝）按写入顺序成立，拒绝也留痕。这条路径此前只在纸面上允许，本轮第一次实测走通。

---

## 六、逐项通过 / 失败 / 未测

**通过**：D10-01~07（7 条）、全量 254 条、静态检查、375/390 各 9 页布局、脱敏自检 9 张表 0 命中、性能 5 场景 P95 达标。

**失败**：无。

**未测（不计入通过）**：

| 项 | 现状 | 影响 | 责任方 | 解除条件 |
|---|---|---|---|---|
| 真实微信登录与授权 | 只有 mock（`AUTH_MODE=mock`） | 登录/授权链路是否被微信侧接受未知 | 需求方（资质）+ 研发 | 提供已备案小程序 AppID/Secret 与测试号 |
| 订阅消息真实收件 | 发送器 mock，`notification_deliveries` 只记模拟结果 | 「同意/拒绝/实际收到」无法验证 | 需求方（模板）+ 研发 | 三个模板 ID 审批通过，真机订阅一次 |
| 真实文本/图片审核 | 本地关键词 + 规则，未接微信内容安全 | 审核结果与「未获结果不公开」的真实行为未知 | 研发 + 需求方 | 开通内容安全接口，配 `WX_*` 凭据 |
| 真机 375 / 弱网 | 仅浏览器离线预览 | 安全区、字体渲染、弱网重试未验 | 需求方（设备） | 提供 iOS/Android 各一台测试机 |
| 390 宽度 | 仅浏览器预览 | 同上 | 同上 | 同上 |
| 客户端入口埋点（2 条） | 无客户端 SDK | 发帖/发需求漏斗缺「进入编辑页」这一步 | 研发 | 加客户端上报通道并做采样校验 |
| 线上日志脱敏 | 未部署，未采集 stdout/反代日志 | 无法证明生产日志不含敏感值 | 运维 + 研发 | 部署后按本脚本口径采样一次 |
| HTTPS 域名 / 备份恢复 | 本地 http + 临时目录 | 上线合规与可恢复性未证 | 运维 | 备案域名、证书、备份演练记录 |
| 留存期限与到期清理 | PRD 仍为【待确认】 | 无签核不得开放真实敏感数据 | 法务 / 隐私负责人 | 出具留存期限与保全例外书面意见 |
| 生产压测 | 本机回环，非线上容量 | 100 rps 峰值未在真实架构验证 | 运维 + 研发 | 部署后按同脚本压测一次 |

---

## 七、性能与上线门槛

### 7.1 实测（`node scripts/bench/dev10-bench.js`）

数据量：用户 70 · 帖子 180 · 需求 120；每场景 120 次、并发 8；本机回环，**不含移动网络与渲染**。

| 场景 | p50 | p95 | p99 | 吞吐 | 错误 |
|---|---|---|---|---|---|
| 社区信息流首屏 20 条 | 30.9 ms | 42.5 ms | 49.3 ms | 245 rps | 0 |
| 服务大厅 20 条 | 8.2 ms | 9.9 ms | 10.8 ms | 957 rps | 0 |
| 订单详情 | 6.0 ms | 9.6 ms | 9.9 ms | 1264 rps | 0 |
| 我发布的 | 4.5 ms | 8.6 ms | 8.8 ms | 1628 rps | 0 |
| 发消息（写） | 45.6 ms | 50.1 ms | 50.1 ms | 174 rps | 0 |

对照 PRD 10.1「接口响应 P95 ≤ 2 秒」：5 个场景全部达标，余量很大。写路径 p95 50 ms 是 SQLite 串行写的结果，属本机数据，不作为线上容量结论。报告：`docs/bench/dev10-bench.json`。

### 7.2 上线门槛（未通过，属阻断）

- 合法 HTTPS 域名与证书：未申请、未配置，本地仅 http。
- 持久化与备份恢复：数据在临时目录，未做备份/恢复演练。
- 操作日志、敏感访问日志、争议证据的留存期限、到期清理与保全例外：PRD 10.3 仍为【待确认】，无法务/隐私负责人签核。
- 结论：**签核前不开放真实敏感数据**；本期不新增 SSO、人工二审、多机能力（按派工单要求未做）。

---

## 八、证据索引

| 类别 | 路径 |
|---|---|
| 验收用例 | `server/test/acceptance/dev10.test.js`（D10-01~07） |
| 埋点实现 | `server/src/analytics.js`、`server/src/app.js`（`ctx.track` 注入） |
| 性能报告 | `docs/bench/dev10-bench.json` |
| 脱敏报告 | `docs/evidence/dev10-redaction.json` |
| 布局报告 | `docs/screenshots/layout-report-dev10-375.json`、`-390.json` |
| 截图（375） | `docs/screenshots/{02,11,12,18,19,20,21,22,24}-*-dev10-375.png` |
| 截图（390） | 同名 `-dev10-390.png` |
| 复跑命令 | 见 3.3；基准 `node scripts/bench/dev10-bench.js`；脱敏 `node scripts/audit/dev10-redaction.js` |

---

## 九、限制与说明

1. 预览截图与真机截图外观接近，但**不是真机证据**；本单没有真机，不做替代性声明。
2. 性能数字来自本机回环与 SQLite 单进程，不能外推为线上容量。
3. 埋点是服务端最小实现，没有客户端 SDK、没有看板、没有采样；两条入口事件与部分失败分支见 4.1。
4. 照护摘要接口在「从未打开过订单页」时返回 404 `ORDER_NOT_FOUND`（`orders` 镜像是惰性建立的）。客户端总是先打开订单页，主链路不受影响；直接调接口的场景已在本轮用例里按真实顺序规避，记录在此备查。
5. 本单未合并、未发布、未部署；验收结论由协调人复验后裁定。
