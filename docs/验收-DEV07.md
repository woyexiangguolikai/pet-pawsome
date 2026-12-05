# DEV07 验收索引 · 站内消息、订阅授权与健康提醒

- 任务：[#7](https://github.com/woyexiangguolikai/pet-pawsome/issues/7) ｜ 分支：`feat/dev07-messages` ｜ 基线：main `4221f6755482050319545122720abdb7c416afcb`
- 依据：原型 `proto v1.0 / cz-1.0.6` 的 T03（健康、提醒与可见性）、T12（消息中心与通知）；PRD 5.1.4、新增 5.4.1、第 9 章
- 数据全部为虚构样例；本地无微信环境，标注「模拟」的项不代表真实触达

## 一、交付范围

| 层 | 内容 |
|---|---|
| 服务端 | `server/src/notifications.js`（新增）：消息类型登记、事件去重、消息中心读模型、订阅模板授权与配额、提醒排期与惰性发送、投递记账与 outbox |
| 数据表 | 新增 `notifications`（`dedupe_key` 唯一）、`subscription_grants`、`notification_deliveries`、`notification_outbox`、`reminder_tasks`；`pet_health` 追加 `next_deworm_at` |
| 事件接入 | `requests.js`（申请、选中、未选中）、`sessions.js`（新消息、地址分享/撤回）、`fulfillment.js`（开始、完成、取消、评价）：写入改为统一入口并带事件去重键 |
| 排期触发 | `pets.js` 保存健康档案后调用 `planReminders` 重排；`app.js` 的 `sweep` 附带提醒扫描；R1 增加 `scheduler.js` 与 `worker.js` 主动每拍扫描 |
| 微信通道 | `app.js` 的 `createWechatSender`：mock 只记账；未配置 `WX_APPID/WX_SECRET` 或模板 ID 时返回 `not_configured`，不消耗授权 |
| 小程序 | 新增 `pages/messages`（消息中心）；`pages/me` 增加消息入口与未读角标；`pages/pet-edit` 增加健康计划（疫苗/驱虫日期）与「微信提醒」授权入口；`config.js` 增加 `subscribeTmplIds`（默认空） |
| 预览与证据 | `docs/preview/23-messages-list.html`、`24-pet-health-plan.html` 与对应 375px 截图；`scripts/preview/render.js` 支持自定义组件 `slot`，顶部「全部已读」可被离线取证 |

## 二、逐条结果（8 条）

| ID | 验收点 | 结果 | 证据（`server/test/acceptance/dev07.test.js`） |
|---|---|---|---|
| D07-01 | 事件去重：同一次状态变化重复触发只留一条 | 通过 | 选中后 1 条 `application_selected`；重放选人接口（200/409）后仍为 1 条，库内计数 1 |
| D07-02 | 无可用订阅授权：站内可查且不向微信发送 | 通过 | 未授权时 `order_status` 状态为 `none`；outbox 记 `skipped/no_grant`；`notification_deliveries` 无 `sent`；站内消息存在且跳转 `/pages/order-detail/index?id=` |
| D07-03 | 订阅授权与消耗：一次授权换一次发送 | 通过 | 授权后 `quota=1`；首个事件 `sent`（`simulated=1`）并扣到 0；第二个事件记 `no_quota`，`sent` 不再增加 |
| D07-04 | 到期前 7 天与 1 天各一条，重复扫描幂等 | 通过 | 排期 `fire_at` 为上海 12-05 09:00 与 12-11 09:00；08:00 不发；09:00 发 1 条；连扫三次仍 1 条，任务 `sent` 1 条 |
| D07-05 | 改期后旧任务不触发 | 通过 | 12-12 两条转 `cancelled`；12-20 重新排 7/1 天；时钟推到旧日期后无 `dueDate=2026-12-12` 的提醒 |
| D07-06 | 发送时点按 Asia/Shanghai 09:00 | 通过 | 08:59:59 不发；09:00:00 发；跳转 `/pages/pet-edit/index?id=`；文案不含「过敏」等敏感字段 |
| D07-07 | 消息中心：分类、未读、跳转、标记已读 | 通过 | 未读数等于未读条目数；`category=reminder` 只返回提醒；非法分类 400；标记一条已读后 unread 减 1 且 `readAt` 落库 |
| D07-08 | 拒绝授权：记录状态、不产生配额，站内仍可查 | 通过 | `status=rejected`、`quota=0`；列表回显 `rejected`；被选中事件站内可见，`sent` 记录 0 |

## 三、页面级行为（8 条）

| ID | 验收点 | 结果 | 证据 |
|---|---|---|---|
| D07-C1 | 消息中心渲染服务端文案与跳转，未读标记正确 | 通过 | `test/client/dev07-messages.test.js`：标题/摘要取自响应，`timeText=12月4日 09:00`，未读与已读区分，分类角标 1 |
| D07-C2 | 点击条目：先本地标已读再跳服务端路径，并上报 ids | 通过 | 跳转 `/pages/order-detail/index?id=o1`；POST 体 `{ids:['n1']}`；已读条目再点不重复上报 |
| D07-C3 | 全部已读：一次请求清空未读 | 通过 | POST 体 `{ids:[]}`；`unread=0`；所有条目与分类角标归零 |
| D07-C4 | 切分类：请求带 category，旧列表不混排 | 通过 | 请求 `/api/notifications?category=reminder&limit=20`；列表只剩提醒类 |
| D07-C5 | 未登录不请求接口，给登录入口 | 通过 | `guest=true`，请求数 0 |
| D07-C6 | 我的页消息入口与未读角标 | 通过 | `msgUnread=3` 来自 `/api/notifications?limit=1`；点击进入 `pages/messages/index` |
| D07-C7 | 健康计划：选日期即提交，按版本号自增；清除日期传 null | 通过 | PATCH 体 `{version:4, nextVaccineAt:'2026-12-20'}`；清除时 `{version:5, nextVaccineAt:null}` |
| D07-C8 | 订阅授权：已配置模板时调微信并记录配额；未配置时不伪造授权 | 通过 | 授权接受 → POST `{templateKey:'health_reminder', result:'accept'}`，文案「已开启 · 剩 1 次」；拒绝 → `result:'reject'`；未配置模板 → 不调微信、不发记录，只提示「当前只发送站内消息」 |

## 四、复跑

| 命令 | 结果 |
|---|---|
| `node --test server/test/acceptance/dev07.test.js` | 8 / 8 |
| `node --test test/client/dev07-messages.test.js` | 8 / 8 |
| `npm test` | 216 / 216，0 跳过 |
| `npm run check` | 通过（页面 19 · 文件 76 · 事件绑定 137 · 样式 2454 行） |
| `PREVIEW_FILTER=23,24 node scripts/preview/shoot.js` | 2 / 2 页 `scrollWidth=375`，末行可达；报告 `docs/screenshots/layout-report-dev07-r1.json` |

环境：Node v22.23.4 · Windows · `node --test` · 时钟用 `overrides.now` 注入，未改系统时间。

## 五、375px 证据

| 页面 | 文件 | 结果 |
|---|---|---|
| 消息中心（4 分类 + 未读 + 全部已读） | `docs/screenshots/23-messages-list.png` | `scrollWidth=375`，条目右对齐无溢出 |
| 健康计划（疫苗/驱虫日期、清除、剩余次数） | `docs/screenshots/24-pet-health-plan.png` | 高 978px 正常滚动；固定「保存」条遮挡检测 `clearance=40` |

均为 Chromium 离线渲染 375×812 截图，不是真机截图。

## 六、与原型 / PRD 的差异（需协调人知悉）

1. **分类命名**：原型 T12-1 为「全部/需求/互动/系统」，实现按真实事件域取「全部/订单/互动/提醒」。站内消息几乎全部来自订单流程，叫「订单」比「需求」准确；「提醒」承担原「系统」位。
2. **未做会话列表（T12-2）**：消息中心只有通知，没有「会话」tab。会话入口仍在订单详情与会话页；会话级未读未建模。影响：多笔会话来回沟通时，需从订单进入。建议另立工单或在 #10 一并裁定。
3. **未做消息详情页（T12-3、T12-5）**：消息直接跳业务页，权限与实时状态由业务页本身把关，等价满足「读业务实时数据」与「无权访问不泄露」两条意图，但少了一层中间页。
4. **入口位置**：PRD 第 119 行假设底部五入口含「消息」，现实现为四 tab（首页/社区/服务/我的）。本单按派工「消息从首页或我的进入」从「我的」进入，未改导航结构。
5. **新消息不合并**：PRD 第 609 行为【假设】「同一会话 5 分钟内合并为一条提醒」，当前按消息逐条通知（去重键 `msg:<id>:<peer>` 只防重复，不做窗口合并）。
6. **健康计划落在「编辑档案」页**：原型 T03 是独立的健康档案页，当前小程序无该页，故把疫苗/驱虫日期与「开启提醒」放进 `pages/pet-edit`，仅在编辑已有档案时出现。

## 七、未测与边界（不计入通过）

| 项 | 状态 | 影响与下一步 |
|---|---|---|
| 真实微信订阅消息触达 | 未联调 | 无小程序资质与模板 ID。`createWechatSender` 真实分支按官方 `subscribe/send` 形态实现但从未跑通；本地一律 `simulated=1`。归 #10 |
| `wx.requestSubscribeMessage` 真机行为 | 未测 | 客户端仅在测试桩上验证分支；`config.subscribeTmplIds` 为空时只提示站内消息。上线前需按后台模板 ID 填写并与 `WX_TEMPLATE_*` 对齐 |
| 后台定时发送 | 已在 R1 补上 | 原「无内置定时器、不访问就不发送」的结论作废：`server/src/scheduler.js` 提供节拍，`server/worker.js` 可单独部署，API 进程默认也跑同一节拍。真实生产部署形态仍属上线决策，见第九节 |
| 发送失败重试/补发 | 明确不补发 | 失败只记 `failed`，符合 PRD 第 419 行；无失败告警 |
| 真机 375px 与弱网 | 未测 | 仅离线渲染；真机字号、下拉刷新手感需 #10 回归 |
| 消息留存与清除 | 未实现 | 无过期清理，`notifications` 会持续增长；上线前需按留存策略加归档 |

## 八、阻塞与下一步

- 无技术阻塞，无外部依赖未满足。
- 已裁定（R2）：首期用单机常驻 API 内置 60 秒节拍，独立 worker 作为可选方式；不再作为待裁定项。
- 仍待协调人裁定：是否需要会话列表（T12-2）；新消息 5 分钟合并是否纳入本期。
- 未合并、未发布、未部署；PR 待独立验收。

## 九、R1 · 主动提醒（后台调度）

**原因**：首轮把提醒做成「访问才判定」，没人打开小程序就收不到。R1 补一个可独立启动的固定节拍，复用同一份 `sweep`，到点即发。

| 层 | 变更 |
|---|---|
| 新增 | `server/src/scheduler.js`：节拍、单飞、启动/停止/状态、脱敏日志；`server/worker.js`：不监听端口的独立调度进程，支持 `--once` |
| 改造 | `app.js` 拆出 `sweepReport()`（`sweep()` 仍返回内容重试条数，兼容既有断言）；`index.js` 用调度器替代裸 `setInterval`，默认 60 秒；`notifications.js` 增加行级认领与残留认领回收；`config.js` 增加 `SWEEP_INTERVAL_MS`（默认 60000，低于 1000 按 1000） |
| 幂等 | 扫描前先 `UPDATE ... WHERE status='pending'` 认领，改成功的一方才处理；页面访问、后台节拍、独立进程、重启补扫共用这一处 |
| 文档 | `docs/运维-提醒调度.md`：启动配置、停止/重启、日志字段与排查 |

| ID | 验收点 | 结果 | 证据（`server/test/acceptance/dev07-r1.test.js`） |
|---|---|---|---|
| D07-R1-01 | 无页面访问、无手动 `sweep`，到点后一拍内生成站内提醒 | 通过 | 08:59:40 起跑节拍 100ms 无消息；时钟推进到 09:00:02 后不打开任何页面，一拍内 `notifications` 出现 1 条 `reminder_vaccine`，`dueDate=2026-12-12`；发送器 0 次 |
| D07-R1-02 | 未授权：站内照常可查，发送器 0 次 | 通过 | 节拍生成 1 条提醒；`GET /api/notifications?category=reminder` 返回 1 条并带 `/pages/pet-edit/index?id=`；`sent` 投递 0，配额 0 |
| D07-R1-03 | 授权时一拍只发一次、只扣一次配额 | 通过 | `sent` 投递 1 条、发送器 1 次、配额 1→0；继续跑 5 分钟后仍是 1 条消息、1 次发送、配额 0 |
| D07-R1-04A | 首个节点前改期再清空：旧节点零提醒 | 通过 | 08:59:45 把 12-12 改成 12-20（12-12 两节点 `cancelled`、12-20 两节点 `pending`）；08:59:50 清空（12-20 两节点 `cancelled`，任务行数不变）；09:00:02 后由后台节拍连跑两拍，`dueDate=2026-12-12` 与 `2026-12-20` 均 0 条消息 |
| D07-R1-04B | 7 天节点已生成后清空：历史保留、1 天节点不新增 | 通过 | 09:00:02 生成 `dueDate=2026-12-12 node=7` 1 条并把任务置 `sent`；随后清空只把 `node=1` 置 `cancelled`，`node=7` 仍 `sent`；越过 12-11 09:00 后消息仍为同一条（id 未变），无新增 |
| D07-R1-04C | 清空后再填回同一日期：重新排期 | 通过 | 08:59:45 清空后 `node=7` 为 `cancelled`；08:59:50 改回 12-12，复用原行转 `pending` 且 `fire_at=09:00`；到点后正好 1 条 `node=7` 提醒 |
| D07-R1-05 | 页面访问与后台节拍同时扫描 | 通过 | 消息中心与提醒接口并发请求 + 15ms 节拍：1 条消息、1 次发送、配额 0、发送并发峰值 1 |
| D07-R1-06 | 两个进程同时扫描 + 停掉重启 | 通过 | 同一 `DATA_DIR` 起两个实例各自跑节拍：1 条消息、1 次发送、配额只扣 1；全部停掉后重新拉起补扫，仍为 1 条、1 次、0 |
| D07-R1-07 | 单飞与停止 | 通过 | 10ms 节拍 / 45ms 扫描：并发峰值 1，重叠拍被跳过（`skipped≥1`）；`stop()` 后不再开新拍且等在途结束 |
| D07-R1-08 | 节拍配置 | 通过 | 默认 60000；`SWEEP_INTERVAL_MS=90000` 生效；`500` 按 1000；非法值退回 60000 |
| D07-R1-09 | 独立进程可单独启动 | 通过 | `node server/worker.js --once` 退出码 0，日志 `[worker] tick ... reminders=1/1`；再跑一次 `reminders=0/0`，库内仍 1 条消息、`sent` 投递 0 |

**脱敏日志样例**（虚构数据，`--once` 实跑）：

```
[worker] tick at=2026-12-05T05:56:02.427Z n=1 moderation=0 orders=0 reminders=1/1 outbox=1/0/1/0 ms=16
[worker] stop ticks=1 errors=0
[worker] tick at=2026-12-05T05:56:02.522Z n=1 moderation=0 orders=0 reminders=0/0 outbox=0/0/0/0 ms=3
```

API 进程启动日志：`[scheduler] start intervalMs=60000` → `[scheduler] tick ... n=1`，`/health` 正常返回。

| 命令 | 结果 |
|---|---|
| `node --test server/test/acceptance/dev07-r1.test.js` | 11 / 11（连续三次一致） |
| `npm test` | 227 / 227，0 失败、0 跳过 |
| `npm run check` | 通过（页面 19 · 文件 76 · 事件绑定 137 · 样式 2454 行） |
| `DATA_DIR=<tmp> AUTH_MODE=mock ALLOW_MOCK_AUTH=1 node server/worker.js --once` | 退出码 0；连续两次仅 1 条消息 |

**未测**：真实微信触达（仍归 #10）；Windows 下 `SIGTERM` 无法测优雅退出，`stop()` 行为由 D07-R1-07 覆盖；多机部署（跨机器共享 SQLite 不成立，需换数据库，不在本轮范围）。

**界面无变更**：未改小程序页面，375px 证据沿用第五节，不重复拍摄。

## 十、R2 · 时序断言拆分与重排修正

**R1 复核的失败点**：`D07-R1-04` 第 231 行期望 0、实得 1。原因是测试把「清空」安排在时钟已跳到 12-19 之后：12-20 的 7 天节点在 12-13 09:00 就已到期，运行中的后台节拍完全有权先处理这条合法任务，测试再用计数断言 0 就不成立。**这不是业务重复发送，是断言把 sleep 的先后当成了业务顺序。**

| 项 | 处理 |
|---|---|
| 拆分 | `D07-R1-04` → `04A` 首个节点前改期再清空（零提醒）、`04B` 7 天节点已生成后清空（历史保留、1 天节点不新增）、`04C` 清空后改回同一日期（重新排期） |
| 时序 | 新增 `tickBarrier`：要求后台至少完成两拍且最后一拍时钟等于目标时刻，替代固定 `sleep`；清空一律在「没有待发节点到点」的时刻提交，两种交错顺序结果一致 |
| 断言口径 | 一律按 `due_date` + `node` 取任务行核对状态，不再用「总条数 0」代替「没有该日期的提醒」 |
| 顺带修复 | 清空或改期后**再填回同一日期**，原实现因 `dedupe_key` 唯一索引直接跳过插入，该计划将永久不再提醒；现改为复用原任务行重新排期，已发/待发/发送中的行不改写 |
| 后台自主触发 | 04A 全程不打开页面、不手动调用 `sweep`，只靠节拍观察结果，覆盖保留 |

**未测**：真实微信触达仍归 #10；Windows `SIGTERM`、多机部署同上。
