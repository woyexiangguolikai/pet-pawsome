# DEV06 验收索引 · 履约状态、协商取消、互评与信用（#6）

- 分支：`feat/dev06-fulfillment`，自 `main` @ `9fd6657` 切出
- 工单：https://github.com/woyexiangguolikai/pet-pawsome/issues/6
- 语义来源：PRD 5.3.5–5.3.7、6.2 状态机、6.3 评价流程、8 权限矩阵；原型 `output/prototype/验收索引.md` T10-1～T10-5、T11-1～T11-5
- 共享口径：`docs/订单状态与访问权限规则.md`、`server/src/order-state.js`（与 #5 同源）
- 数据：虚构宠物（布丁 / 橘子）与虚构用户（小满 / 阿柚 / 老周），每用例独立临时库与注入时钟

## 一、交付范围

| 层 | 内容 |
|---|---|
| 服务端 | `server/src/fulfillment.js`：开始履约、申请/确认/异议完成、发起/同意/拒绝取消、到期失效、24 小时自动完成、互评、申诉、信用汇总 |
| 共享层 | `server/src/order-state.js`：状态枚举、流转矩阵、会话/地址/健康摘要/评价窗口判定、`orders` 镜像同步 |
| 数据表 | 复用 `requests`（追加 `terminal_at`、`in_progress_at`）；新增 `order_flows`、`order_events`（幂等键）、`order_reviews`（每单每人唯一）、`review_appeals` |
| 镜像 | `orders`（#2 建表）只写 `provider_id/status/terminal_at`，供照护摘要「终态 + 24h」判定 |
| 小程序 | `pages/order-detail`（状态、开始/完成/异议/取消协商、评价入口、参与双方进主页）、`pages/review`（分维度打星、标签、只读、申诉）、`pages/profile`（个人主页：资料 + 近 90 天信用卡 + 最近评价，R1 新增） |

## 二、逐条结果（18 条）

| ID | 验收点 | 结果 | 证据（`server/test/acceptance/dev06.test.js`） |
|---|---|---|---|
| D06-01 | 已确认可开始履约，重复开始 409，非参与人 403 | 通过 | 接单方开始 → `in_progress`；再开始 → 409 `ORDER_STATE_CHANGED`；`in_progress_at` 落库；老周 403 |
| D06-02 | 完成需对方确认；确认后写终态与镜像 | 通过 | 申请完成仍 `confirmed`；自己确认 409 `SELF_CONFIRM`；对方确认 → `completed` + `terminal_at`；`orders.terminal_at` 与 `requests` 一致；双方收 `order_completed`；终态后开始 409 |
| D06-03 | 完成异议保持原状态、记录原因、可重新申请 | 通过 | 异议后仍 `in_progress`，`completion=null`，`objection_reason` 落库；对方收 `completion_objected`；重新申请 200；空原因 400 |
| D06-04 | 24 小时无异议自动完成，边界按服务端时钟 | 通过 | `T0+24h-1ms` 仍 `confirmed`；`T0+24h+1ms` → `completed`，`terminal_at` 等于判定时刻 |
| D06-05 | 取消未同意前状态与终态时间不变，且不能开始 | 通过 | 发起后 `confirmed`、`terminal_at=null`、镜像 `terminal_at=null`；开始 409 `CANCEL_PENDING`；非参与人 403；同方重复发起幂等 |
| D06-06 | 同意取消即终态，双方可互评；不能自己同意 | 通过 | 自己同意 409 `SELF_CONSENT`；对方同意 → `cancelled` + `terminal_at`；`review.open=true`、`outcome=cancelled`；镜像同步；双方收 `order_cancelled` |
| D06-07 | 拒绝取消：状态不变、记录拒绝、可再协商 | 通过 | 仍 `in_progress`；`cancelRefusedAt` 有值；`cancel_refused_by` 落库、`cancel_agreed_at=null`；发起方收 `cancel_refused`；可再次发起 |
| D06-08 | 待接单关闭 / 已失效均不开互评 | 通过 | 关闭 → `cancelled` 但 `review.code=REVIEW_NOT_AVAILABLE`，提交评价 409；推进时钟 → `expired`，评价同样关闭 |
| D06-09 | 评价窗口 7 天，到点关闭且不可补评 | 通过 | `T0+7d-1ms` 可评且 `deadline` 正确；`T0+7d+1ms` → `REVIEW_EXPIRED`；迟到提交 409，库内 0 条 |
| D06-10 | 每单每方向 1 条，重复与修改拒绝 | 通过 | 发布方 201（`overall=4.5`，维度为守时/沟通/照护执行）；重复 409 `REVIEW_EXISTS`；接单方另一方向 201（需求描述/沟通/现场配合）；老周 403；库内 2 条 |
| D06-11 | 评价双盲：双方提交后才互相可见 | 通过 | 仅一方提交时对方 `peer=null`、`pendingReveal=true`，响应全文不含评价文字；双方提交后互见 |
| D06-12 | 取消后评价单独口径 | 通过 | `outcome=cancelled`；信用 `goodRate=null`（不计入服务好评率）、`reviewCount=0`、`cancelledReviewCount=1`；R1 起个人卡不再返回 `completionRate` |
| D06-13 | 评分校验与聚合 | 通过 | 空评分/6 星/2.5 星/301 字均 400 且定位字段；5+4+4 → `overall=4.3` |
| D06-14 | 信用汇总：三项指标、样本提示、90 天 | 通过 | 2 完成 + 1 取消 → `completedCount=2`、`cancelledCount=1`、`goodRate=50`、`reviewCount=2`、`sample=small`（R1 口径）；`completionRate` 不再返回；无数据用户 `labels.goodRate=暂无记录` |
| D06-15 | 信用只展示不排序 | 通过 | 查看信用前后大厅顺序完全一致，仍为发布时间倒序 |
| D06-16 | 申诉：被评价人 7 天内一次，不删除评价 | 通过 | 非被评价人 403；过短 400；首次 201 `submitted`；重复 409；评价仍在且 `appealStatus=submitted` |
| D06-17 | 终态后所有状态操作拒绝；未中选者全程拒绝 | 通过 | 7 个状态操作全部 409；接单方读地址 403 `ADDRESS_FORBIDDEN`；未中选者看订单 403 |
| D06-18 | 超过开始时间仍待接单自动失效并通知 | 通过 | 推进时钟后 `/api/my/orders` 触发失效；`terminal_at` 落库；再申请 409；发布方与申请人均收 `order_expired`；大厅不再出现 |

## 三、页面级行为（补充 4 条）

| ID | 验收点 | 结果 | 证据 |
|---|---|---|---|
| D06-C1 | 详情加载、申请完成调用正确接口并刷新 | 通过 | `test/client/dev06-orders.test.js`：POST `/api/orders/o_1/complete`，toast「已申请完成」，二次拉取后 `completion.byMe=true` |
| D06-C2 | 操作失败保留页面并提示，不误报成功 | 通过 | 409 时 `actionError` 为服务端文案、`busy=false`、无成功 toast |
| D06-C3 | 评价页打分与提交，未打分不发请求 | 通过 | 未打分仅本地提示；打分后上送 `{punctuality:5, execution:4}`（未评维度不上送）与已选标签 |
| D06-C4 | 已提交只读、被评价人可申诉 | 通过 | `mine` 展示、无提交按钮；申诉 POST `/api/reviews/rv_1/appeal` 且 toast 正确 |

## 四、复跑

| 命令 | 结果 |
|---|---|
| `node --test server/test/acceptance/dev06.test.js` | 18 / 18 |
| `node --test test/client/dev06-orders.test.js` | 4 / 4 |
| `npm test` | 152 / 152 |
| `npm run check` | 通过（页面 16 · 文件 64 · 事件绑定 113） |

## 五、未测与边界（不计入通过）

1. **375px 真机视觉**：R1 已补离线预览截图（`docs/screenshots/21-profile-credit.png`、`22-review-stars.png`，`scrollWidth=375`、末行可达），但仍不是微信运行环境；星级点击热区与真机字体仍需回归。
2. **后台定时执行**：自动失效与 24 小时自动完成是「进入接口时惰性判定」，无用户访问时不执行；`sweep()` 需外部调度，仓库未内置定时器（R1-07 已如实验证）。
3. **订阅消息**：仅验证站内 `notifications` 落库；未调用微信订阅消息接口（#7/#10）。
4. **运营申诉处理**：`review_appeals` 只落「已提交」，处理结果与隐藏评价写回属运营端（#9/T14）。
5. **#5 会话联动**：终态后的会话只读、地址关闭由 #5 实现并联验，本单只保证状态与 `terminal_at` 正确。

## 六、阻塞项与下一阶段依赖

| 项 | 影响 | 下一步 |
|---|---|---|
| 个人信用口径 | R1 已按产品裁定收敛：近 90 天完成数 / 协商取消数 / 服务好评率，移除完成率，不新增取消率；完成率仅保留为运营漏斗指标（PRD 5.3.7 与指标表已同步） | 无待裁项；后续若要展示取消率需另立工单 |
| 订单主键 | 采用 `order_id = request_id`；#2 的 `orders` 仅作镜像 | #5 与 #10 需按同一约定接入，勿另发订单号 |
| 评价公开时点 | 双盲以「双方提交或 7 天窗口结束」为公开条件，与 T11-2 一致 | 运营隐藏/删除评价后的统计扣减随 #9 |

## 七、与 #5 的联验（不合并）

- 联验分支：`verify/dev05-06-joint`（本分支合入 `feat/dev05-order-session`，仅用于验证，不提 PR、不合并）
- 合并预演：仅 `miniprogram/pages/request-detail/index.js` 冲突 1 处（`openOrder` 与 `openChat` 相邻），保留两者即解；其余文件自动合并
- 联验用例 `server/test/acceptance/dev0506-joint.test.js` 在联验分支 6/6 通过：取消待同意不收紧 → 同意后会话只读 + 地址 `ADDRESS_CLOSED`；完成 + 健康摘要 24 小时；未中选者全程拒绝；30 天归档与评价到期一致
- 联验分支全量：`npm test` 200 / 200，`npm run check` 通过（页面 18 · 文件 72）；R1 之后新增 J06（拉黑跨单），6/6。明细见 `docs/验收-DEV0506-联验.md`

结论：#6 写入的 `status` 与 `terminal_at` 能被 #5 的会话/地址判定正确读取，两条链路对「终态」的理解一致。

## 八、R1 返修（2026-12-05）

派单：[#6 R1](https://github.com/woyexiangguolikai/pet-pawsome/issues/6#issuecomment-7431154523)。个人信用卡首版口径已由产品确认。

### 8.1 口径（写入 PRD 5.2.5 / 5.3.6 / 5.3.7 与指标表）

| 项 | 口径 |
|---|---|
| 窗口 | Asia/Shanghai 近 90 个自然日（含今天），零点切日 |
| 订单归属 | `requests.terminal_at`（终态发生日期），仅计 `selected_provider_id` 为该接单方的订单 |
| 评价归属 | `order_reviews.created_at`（提交时间），仅 `status='published'` 且已公开（双方提交或窗口结束） |
| 已完成单数 | 窗口内 `completed` |
| 协商取消单数 | 窗口内 `cancelled` 且已选定接单方；无人接单而失效的需求不归入任何人 |
| 服务好评率 | 4–5 星有效服务评价数 ÷ 有效服务评价数（取消后评价不进分母） |
| 空值 | 两个计数无数据显示 0；好评率分母 0 显示「暂无记录」；1–4 条标「样本较少」 |
| 移除 | 个人卡不再展示完成率；不新增取消率；完成率仅作为运营漏斗指标 |
| 排序 | 信用不参与需求列表与申请排序 |

### 8.2 逐条结果（`server/test/acceptance/dev06-r1.test.js`，7/7）

| ID | 验收点 | 证据 |
|---|---|---|
| R1-01 | 10 条有效服务评价 8 条好评 + 1 条取消后差评 → 好评率 80% | `goodRate=80`、`reviewCount=10`、`cancelledReviewCount=1`；`completionRate` 不返回 |
| R1-02 | 90 天窗口与上海日界 | 窗口起点等于 90 自然日前本地零点；起点计入、早 1ms 出窗；上海本地 00:00 计入、前一秒不计 |
| R1-03 | 无人接单而失效不归入任何接单方 | 失效单 `selected_provider_id=null`；该接单方三项指标前后不变，第三方也是 0 |
| R1-04 | 隐藏/删除评价不计入 | `status='hidden'` 后样本从 2 条降为 1 条，好评率按剩余重算 |
| R1-05 | 未终态不计入 | 已确认与履约中 `completedCount=0`，不存在 `completionRate` 字段 |
| R1-06 | 个人主页一次取齐 | 资料 + 信用 + 最近评价；关注/拉黑状态正确；未登录可看；不存在的用户 404；首页不含服务地址 |
| R1-07 | 时限任务语义 | 无访问不执行（只推进时钟状态不变）→ 访问触发（`/api/my/orders` 失效、`/api/orders/:id` 完成）→ 重复执行不重复通知/事件 |

### 8.3 页面与 375px 证据

| 场景 | 文件 | 结果 |
|---|---|---|
| 个人主页信用卡 | `docs/screenshots/21-profile-credit.png` | `scrollWidth=375`，三项指标同行、星级与日期不重叠、末行可达 |
| 评价页点星 | `docs/screenshots/22-review-stars.png` | 三个维度星级同排，4/5 星与未选态可辨，标签与提交按钮完整 |
| 布局报告 | `docs/screenshots/layout-report-dev06-r1.json` | 见文件内 `21/22` 条目；联验轮次的合并报告为 `layout-report-joint.json` |

### 8.4 时限任务对照（如实标注）

| 动作 | 无用户访问时 | 触发方式 | 重复处理的幂等性 |
|---|---|---|---|
| 待接单到期失效 | **不执行**（无内置定时器，仓库无 `setInterval`） | 访问 `GET /api/my/orders`、`GET /api/orders/:id` 时惰性判定；或运维调用 `sweep()` | 条件更新 `WHERE status='open'`，二次执行 `changes=0`；事件与站内通知不重复（R1-07） |
| 24h 自动完成 | **不执行** | 同上 | 条件更新 `WHERE status IN ('confirmed','in_progress')`；`terminal_at` 用 `COALESCE`；事件只写一次（R1-07） |
| 信用指标刷新 | 读取时实时计算（无批处理） | `GET /api/users/:id/credit`、`/profile` | 纯查询，天然幂等 |

后台自动执行（cron / 队列）仍未实现，需 #10 或运维阶段补齐后单独验证。

### 8.5 命令与结果

| 命令 | 结果 |
|---|---|
| `node --test server/test/acceptance/dev06.test.js` | 18 / 18 |
| `node --test server/test/acceptance/dev06-r1.test.js` | 7 / 7 |
| `node --test test/client/dev06-orders.test.js test/client/dev06-profile.test.js` | 4 / 4 + 3 / 3 |
| `npm test` | 162 / 162，0 跳过 |
| `npm run check` | 通过（页面 17 · 文件 68 · 事件绑定 117） |
| `PREVIEW_FILTER=21,22 node scripts/preview/shoot.js` | 2 / 2 页无横向溢出且末行可达 |

### 8.6 仍未验证

- 真实微信订阅消息触达与真机综合回归（#10）。
- 评价申诉的运营处理、结果回写与审计（#9）。
- 后台定时执行；当前只有惰性判定。
