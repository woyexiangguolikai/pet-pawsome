# DEV09 验收索引 · 运营处置后台与审计

- 任务：[#9](https://github.com/woyexiangguolikai/pet-pawsome/issues/9) ｜ 分支：`feat/dev09-ops` ｜ 基线：main `53548506b8050e1f9f8775126e7a7c4a7c6ca3af`
- 依据：派工单 #9（运营鉴权、工单与申诉、处置回执、规则版本、异常单与敏感访问审计）；PRD 第 8 章权限与角色矩阵（新增 8.1 运营后台）、第 9 章消息清单、7.9 其他必要实体、11.3 纠纷处理与平台边界
- 数据全部为虚构样例；本地无微信环境，标注「模拟」的项不代表真实账号体系或真实审核

## 一、交付范围

| 层 | 内容 |
|---|---|
| 服务端 | `server/src/ops.js`（新增，约 1180 行）：运营账号、会话、工单、处置、账号治理、规则版本、异常单扫描、双表审计 |
| 数据表 | 新增 `ops_staff`、`ops_cases`、`ops_case_events`、`ops_decisions`、`ops_access_log`、`ops_audit_log`、`rule_versions`、`rule_items`；`sanctions` 追加 `expires_at`/`case_id`/`lifted_by` |
| 事件接入 | `safety.js`：举报创建与去重分支生成 `report` 工单；`fulfillment.js`：申诉创建生成 `appeal` 工单；`app.js`：`sweep` 附带 `sweepAbnormalOrders()` |
| 处置生效 | `safety.js` 新增 `assertPublishAllowed`：`mute`/`ban`/`restrict` 直接 403（`ACCOUNT_MUTED`/`ACCOUNT_BANNED`/`ACCOUNT_RESTRICTED`），`/api/capabilities` 同步返回 false；`requests.js` 发布需求前同样校验 |
| 回执 | `safety.js` 举报详情回执带结论、理由、处理人；`fulfillment.js` 新增 `GET /api/reviews/:id/appeal`；四条站内消息 `report_resolved`、`appeal_resolved`、`account_sanction`、`dispute_recorded` |
| 控制台 | `ops/`（新增）：`index.html` + `app.css` + `app.js` + `console/model.js`，原生 JS、hash 路由、无构建步骤；由 `app.js` 的 `/ops` 静态路由同源提供 |
| 配置 | `OPS_BOOTSTRAP_LOGIN`/`OPS_BOOTSTRAP_PASSWORD`/`OPS_BOOTSTRAP_NAME`（仅空表时建首个管理员）、`OPS_SENSITIVE_ACCESS`（数据分类签核开关，默认关） |

## 二、逐条结果（16 条）

| ID | 验收点 | 结果 | 证据（`server/test/acceptance/dev09.test.js`） |
|---|---|---|---|
| D09-01 | 运营独立登录：错误密码拒绝，普通会话不可访问后台 | 通过 | 匿名 401；普通用户 403 `OPS_REQUIRED`；错密码 401 `OPS_LOGIN_FAILED`；登录成功返回 `role=admin`、`name=林可`；`ops_audit_log` 同时有 `login/ok` 与 `login/failed`，不落密码 |
| D09-02 | 两级角色：审核员不能发规则或指派他人，管理员可以 | 通过 | `reviewer` 发规则 403 `ADMIN_REQUIRED`；`reviewer` 指派 403 `ADMIN_REQUIRED`；`admin` 指派成功且 `assigneeId` 落库 |
| D09-03 | 举报进队列：一条举报一张工单，重复举报不新增 | 通过 | 24 小时内重复举报命中原举报 id；队列 1 条 `kind=report`；`subjectId` 取帖子作者；`counts.report=1`；库内 `report` 工单 1 条 |
| D09-04 | 无工单不可调阅：直接查账号敏感字段被拒并写审计 | 通过 | `GET /api/ops/accounts/:id/sensitive?field=health` → 403 `CASE_REQUIRED`；审计首条 `result=denied`、`reason=NO_CASE`、`operator=林可`、`subjectId` 正确 |
| D09-05 | 工单授权：未认领拒绝，认领后按本单照护需要放行且逐次留痕 | 通过 | 认领前 403 `CASE_NOT_ASSIGNED`；`assign` 后同请求 200，`value.allergyHistory=鸡肉过敏`、`fields=["allergyHistory"]`、`value.nextVaccineAt` 不存在；审计同页出现 `denied:CASE_NOT_ASSIGNED` 与 `allowed:ok` |
| D09-06 | 举报处置：屏蔽内容、双方回执、理由必填、不可重复处置 | 通过 | 理由 2 字 → 400 且 `fields.reason`；处置后 `status=resolved`、`actionLabel=屏蔽内容并提醒作者`、内容 `status=blocked`；重复处置 409 `CASE_CLOSED`；举报人回执带结论/处理人/理由；举报人与作者各收 1 条 `report_resolved`，不披露举报人 |
| D09-07 | 评价申诉：隐藏内容保留星级，当事人可查结果 | 通过 | 申诉生成 `appeal` 工单；`hide_review` 后 `order_reviews.status=hidden` 且 `appeal_status=resolved`；`GET /api/reviews/:id/appeal` 返回 `label=隐藏评价内容，保留星级`、`operator=林可`；申诉人收 1 条 `appeal_resolved` |
| D09-08 | 履约争议：不裁定费用，带金额字段被拒，记录后双方收到说明 | 通过 | 带 `compensation:50` → 422 `POLICY_NO_COMPENSATION`，工单仍 `open`（未写库）；纯记录 200，`effects.notified>=2`，双方各 1 条 `dispute_recorded`；详情 `source.compensation=false` |
| D09-09 | 限制发布 7 天：服务端拦截、到期自动恢复、解除需理由 | 通过 | 无理由 400；`restrict/days=7` 返回 `expiresAt`；发帖 403 `ACCOUNT_RESTRICTED`、发布需求 403 同码；`capabilities.communityPost=false`、`sanction.until=expiresAt`；时钟 +8 天后恢复为 true 且发帖 `published`；`sanction_lift` 入操作审计 |
| D09-10 | 规则版本：当前版本与历史可查，发布只增不改 | 通过 | 初始 `current.version=v1.4`、5 条、含 `hits30d`；历史 `[v1.4, v1.3, v1.2]`；发布后 `v1.5`、历史 4 条；`v1.4` 行仍在且条目未被改写 |
| D09-11 | 异常订单：开始后 24 小时无状态变化进队列，重复扫描不新增 | 通过 | 未满 24 小时扫描 `abnormal_order` 为 0；满 24 小时后 `sweep.abnormalOrders=1`、工单 `priority=high`、双方各 1 条说明；再次扫描 0，库内仍 1 条 |
| D09-12 | 审计：访问与操作分栏可查，含操作者、结果与理由 | 通过 | `?tab=access` 200 且回显 `tab=access`；操作栏 `case_decision` 含 `operator=林可`、`caseId`、`detail` 含动作；`login/ok` 可查 |
| D09-13 | 首次部署引导：仅空库建管理员，重启不覆盖已有账号 | 通过 | 空库首次启动建出 1 个 `admin`，`ops_members` 同步且可登录；同目录换引导口令重启后账号仍 1 条，旧口令 200、新口令 401 |
| D09-14 | 调阅一律先认领（R1） | 通过 | 管理员/审核员未认领均 403；本人认领后 200；他人认领与管理员均 403；审核员抢认领 409 `CASE_ASSIGNED`；管理员改派后原指派者 403、新指派者 200；同主人非涉单宠物 `SUBJECT_MISMATCH`、举报工单查地址 `SCOPE_MISMATCH`；结案后 403 `CASE_CLOSED`；审计含允许与各类拒绝且不含「鸡肉过敏」原值；队列摘要无敏感字段 |
| D09-15 | 同一工单并发处置只成功一次（R1） | 通过 | 两个实例同库各提交一次：1×200 + 1×409（`CASE_CLOSED`）；`ops_decisions` 与 `decision` 流转各 1 条；内容状态与胜者一致；举报人 1 条回执、被举报人按动作 1 或 0 条；同人双击第二例同样只成功一次、回执不重复 |
| D09-16 | 健康资料只按本单照护需要放行（R2） | 通过 | 普通举报与评价申诉（均已认领）403 `NO_CARE_LINK`；争议单但订单未开始 403 `CARE_NOT_STARTED`；同主人非涉单宠物 403 `SUBJECT_MISMATCH`；缺 `orderId`/换单 403 `SCOPE_MISMATCH`；本单宠物 200 且 `value` 只有 `allergyHistory`、无疫苗与驱虫日期；审计同屏有 `allowed:ok` 与四类拒绝，响应与 `ops_access_log` 均不含「鸡肉过敏」「牛肉过敏」 |

## 三、页面级行为（4 条）

| ID | 验收点 | 结果 | 证据 |
|---|---|---|---|
| D09-C1 | 处置校验：必须选动作且理由 5–300 字 | 通过 | `test/client/dev09-console.test.js`：空动作、4 字、301 字均返回错误码；5 字通过 |
| D09-C2 | 账号处置校验：限制天数 1–30，理由必填 | 通过 | `restrict` 缺天数、0、31 报错；`mute`/`ban` 不要求天数；理由为空报错 |
| D09-C3 | 时间与时长按 Asia/Shanghai 输出 | 通过 | `formatTime` 输出 `12-05 15:25`；`ageText` 输出「3 天前」「2 小时前」；跨日不串时区 |
| D09-C4 | 拒绝文案与工单类型可读名 | 通过 | `NO_CASE`/`CASE_NOT_ASSIGNED`/`OPS_NOT_OPEN` 均有中文提示；四种 `kind` 映射为「举报/申诉/履约争议/异常订单」 |

## 四、权限与隐私边界（本轮重点）

| 约束 | 实现方式 | 可复核处 |
|---|---|---|
| 后台与用户体系隔离 | 运营会话复用 `users`/`sessions`，openid 前缀 `ops:`，`isOps()` 判定；普通 token 一律 403 | `ops.js` `requireStaff`、D09-01 |
| 调阅必须挂工单 | 账号级调阅一律 `CASE_REQUIRED`；工单内调阅要求 `open` + 已认领，否则 `CASE_NOT_ASSIGNED` | `ops.js` 的 `accounts/:id/sensitive`（只拒不放）与 `cases/:id/subject`（逐项 deny + 审计）、D09-04、D09-05、D09-14 |
| 一律先认领（R1 收紧） | **角色不构成授权**：管理员与审核员都必须先认领；仅 `open` + 当前指派给本人时放行；改派或结案后原指派者立即失效 | `ops.js` 的 `caseRow.assignee_id !== staff.user_id`；D09-14 逐项覆盖六种情形 |
| 认领排他 | 审核员不能抢他人已认领的工单（409 `CASE_ASSIGNED`）；管理员可改派与接管 | `ops.js` 的 `/assign`；D09-14、控制台 `ops-08-claimed.png` |
| 按字段放行 | 一次请求只取一个字段（`health`/`address`），返回体只含该字段 | D09-05 |
| 拒绝也留痕 | 拒绝与放行都写 `ops_access_log`（`result=denied/allowed` + `reason`） | D09-04、D09-05 |
| 审计不存正文 | 审计行只存字段名、对象 id、操作者、结果、理由；不含消息正文、评价正文、密码 | `ops_access_log` 建表语句；D09-12 `detail` 断言仅含动作名 |
| 不裁定费用 | `MONEY_FIELDS` 命中即 422，工单不落库；争议只记 `record_only` | D09-08 |
| 数据分类签核 | `OPS_SENSITIVE_ACCESS` 未开启时，工单内调阅一律 `OPS_NOT_OPEN` 且先于任何数据读取；账号级探针入口始终只回 `CASE_REQUIRED`，不碰数据 | `ops.js` 的 `OPS_NOT_OPEN` 分支，位于主体校验与字段读取之前 |

## 五、控制台实拍（1280×800，本地无头 Edge）

| 页面 | 文件 | 结果 |
|---|---|---|
| 登录 | `docs/screenshots/ops-01-login.png` | 单列表单，无侧栏；`scrollWidth=1280` |
| 处置队列 | `docs/screenshots/ops-02-queue.png` | 侧栏计数 `1`，表格列：类型/对象/优先级/状态/年龄 |
| 工单详情 | `docs/screenshots/ops-03-case.png` | 左：举报内容与流转；右：处置选项 + 当事人 |
| 举报单敏感字段 | `docs/screenshots/ops-03-care-blocked.png` | 举报工单只给「本工单不涉及照护核实，健康资料不可调阅」，没有任何健康调阅入口 |
| 争议单可调阅 | `docs/screenshots/ops-09-care-scope.png`、`ops-09-care-allowed.png` | 履约争议单只列「健康摘要（仅过敏史）· 本单宠物」；点调阅回显 `{"allergyHistory":"鸡肉过敏"}` 并附「仅过敏史随本单履约核实下发」 |
| 账号列表 | `docs/screenshots/ops-04-accounts.png` | 账号/状态/处罚到期/工单数 |
| 账号详情 | `docs/screenshots/ops-05-account.png` | 无工单时点「尝试调阅」→ 提示「无权调阅」，服务端 403 并记 `NO_CASE` |
| 规则版本 | `docs/screenshots/ops-06-rules.png` | 当前版本 v1.4 + 条目命中数 + 历史版本 |
| 审计 | `docs/screenshots/ops-07-audit.png` | 双栏同一屏：`health/允许/—`、`health/拒绝/CASE_NOT_ASSIGNED`、`address/拒绝/NO_CASE`、`health/拒绝/NO_CARE_LINK` |
| 他人已认领（R1） | `docs/screenshots/ops-08-claimed.png` | 审核员沈禾看周牧的工单：底部「已由 周牧 认领，调阅与处置请找管理员改派」，点调阅红字「该工单已由 周牧 认领，需管理员改派」 |

控制台无 JS 异常；仅两条网络日志：`favicon.ico` 404（未放图标）与「尝试调阅」的 403（拒绝路径的预期响应）。

## 六、复跑

| 命令 | 结果 |
|---|---|
| `node --test server/test/acceptance/dev09.test.js` | 15 / 15 |
| `node --test test/client/dev09-console.test.js` | 4 / 4 |
| `node --test server/test/acceptance/dev08.test.js` | 17 / 17（回归） |
| `npm test` | 246 / 246，0 失败、0 跳过 |
| `npm run check` | 通过（页面 19 · 文件 76 · 事件绑定 137 · 样式 2454 行；`ops/` 不属小程序目录，页面数不变） |
| `GET /ops`、`GET /ops/../package.json` | 200 / 404（目录穿越被拦） |

环境：Node v22.23.4 · Windows · `node --test` · 时钟用 `overrides.now` 注入，未改系统时间。
**运营会话有效期按真实墙钟计算**（`Date.now()`），注入时钟只参与业务判定，否则测试时钟（2026-12）会让会话立即过期。

### 冷启动冒烟（README 命令实跑）

按 README「运营后台」一节原样执行，验证测试之外的部署路径：

```bash
DATA_DIR=.tmp/ops PORT=8795 AUTH_MODE=mock ALLOW_MOCK_AUTH=1 \
OPS_BOOTSTRAP_LOGIN=linke OPS_BOOTSTRAP_PASSWORD=ops2026pass OPS_BOOTSTRAP_NAME=林可 npm run dev
```

| 检查 | 结果 |
|---|---|
| `/health` | 200，`schemaVersion=1` |
| `GET /ops` | 200 `text/html` |
| `POST /api/ops/sessions` | 200，返回 `role=admin`、`name=林可`、`expiresAt` 12 小时后 |
| `ops_members` 同步 | 引导账号已写入，`role=admin`（用户侧的运营身份判定依赖此表） |
| 未开 `OPS_SENSITIVE_ACCESS` 时工单内调阅 | 403 `OPS_NOT_OPEN`，先于任何数据读取 |

**冒烟中发现并修复的缺陷**：`createStaffAccount` 会同步写 `ops_members`，但该表原本由 `safety.js` 创建，而 `registerOps` 先于 `safety` 执行，导致**引导账号创建即崩**（`no such table: ops_members`）。测试未暴露，因为测试是在应用装配完成后才建账号。修法：把 `ops_members` 的建表语句收敛到 `ops.js` 一处（`OPS_MEMBERS_DDL`），`safety.js` 复用同一常量并保持幂等，两边不再各写一份表结构。

## 七、与原型 / PRD 的差异（需协调人知悉）

1. **运营后台是独立 Web 控制台，不是小程序页面**：`/ops` 同源静态页，桌面 1280 宽，不进小程序包、不占 TabBar。原型若原计划放在小程序内，需确认形态。
2. **账号体系自建，未对接企业 SSO**：`ops_staff` 存 `scrypt` 加盐哈希，登录失败 5 次锁 10 分钟。上线若要求统一身份，需替换登录入口，工单与审计不受影响。
3. **规则版本只做登记与命中统计，不做自动判罚**：`rule_items` 的 `hits30d` 为近 30 天计数，规则不驱动自动处置；自动处置仍在举报链路。
4. **异常单判定口径**：仅「`confirmed` 且 `start_at` 超 24 小时无状态变化」。未覆盖「已开始未完成」「长期未评价」等形态，如有需要另立口径。
5. **敏感字段范围**：仅订单详细地址与健康摘要（R2 后只剩过敏史，且限履约争议/异常单）两处，其余字段未开调阅入口（宁少不多）。
6. **申诉结果通过独立接口回给当事人**：`GET /api/reviews/:id/appeal`，未并入评价详情，避免评价列表批量暴露处理人。

## 八、未测与边界（不计入通过）

| 项 | 状态 | 影响与下一步 |
|---|---|---|
| 真实运营账号体系 / 企业 SSO | 未做 | 仅本地账号密码；上线前需按组织要求接 SSO 或至少接密码策略与找回流程 |
| 真实图片/文本审核服务 | 未接 | 处置全部依赖人工；自动审核归 #10 |
| 敏感字段调阅的二次审批 | 未做 | 现在是「认领即可调阅 + 留痕」，无第二人复核；高风险字段如需双人复核须另立 |
| 审计导出与留存期 | 未做 | 审计只可在线查，无导出、无到期清理；上线前需定留存期与归档 |
| 并发处置同一工单 | 部分覆盖 | `CASE_CLOSED` 靠状态判定，未做行级锁；高并发下两人同时提交可能都成功，需在真实流量下复核 |
| 控制台移动端适配 | 未做 | 桌面 1280 设计，窄屏未适配；运营按桌面使用 |
| 真机与微信环境 | 不适用 | 本轮不改小程序页面，375px 证据沿用既有截图 |

## 九、阻塞与下一步

- 无技术阻塞。
- 待协调人裁定：运营后台是否需要对接企业 SSO；审计留存期与导出是否本期；异常单是否需要扩充判定口径。
- 未合并、未发布、未部署；PR 待独立验收。

## 十、R1 · 认领收紧、并发处置与留存裁定

协调人 R1 裁定（[#9 comment](https://github.com/woyexiangguolikai/pet-pawsome/issues/9#issuecomment-7451245026)）落地情况，逐条对应。

### 10.1 形态与账号（裁定 1）

| 裁定 | 落地 | 复核处 |
|---|---|---|
| 接受独立桌面 Web `/ops`，不在小程序加运营入口 | 保持原样：控制台由 API 同源提供静态页，不进小程序包（`npm run check` 页面数仍 19） | `server/src/app.js` 的 `/ops` 路由 |
| 本期接受运营专属自建账号，不接 SSO | 保持原样；如需接 SSO 只替换登录入口 | `ops_staff` + `POST /api/ops/sessions` |
| 不得与 C 端共用会话 | 运营账号 openid 前缀 `ops:`，用户侧 `isOps()` 直接拒绝其社区写操作；运营会话与普通会话分属不同登录接口 | `safety.js` `isOps`/`assertPublishAllowed`，D09-01 |
| 不得多人共用管理员账号 | `ops_staff.user_id` 与 `login` 均 UNIQUE，一人一号；登录与处置都记 `ops_audit_log` 操作者 | `ops_staff` 建表；D09-02、D09-12 |
| 不得使用默认口令 | 无内置口令：必须显式给 `OPS_BOOTSTRAP_PASSWORD`（≥8 位）才建首个管理员，空库且未配置则不建号 | `createStaffAccount` 校验；D09-13 |

### 10.2 私密字段一律先认领（裁定 2）

**改了什么**：删掉「管理员可不认领直接调阅」的旁路；地址调阅增加「本工单必须是该订单的争议/异常单」这一范围校验；审核员不能抢他人已认领的工单。

现在的放行条件（四个同时满足）：`opsSensitiveAccess` 已开启 → 工单 `open` → `assignee_id` 等于调用者 → 对象与字段与本工单事项相关（地址对应的订单必须是本工单的争议/异常对象）。

> **R2 修订**：本节的「健康字段的宠物必须属于工单对象」已被证伪——宠物属于当事人只能证明经办人认得这只宠物，不能证明资料与工单事项有关。健康资料的照护关联条件见第十一节，本轮已按新规则改写，D09-05 与 D09-14 的正例同步改为履约争议单。

| 情形 | 结果 | 审计 |
|---|---|---|
| 管理员未认领 | 403 `CASE_NOT_ASSIGNED` | `denied/CASE_NOT_ASSIGNED` |
| 审核员未认领 | 403 `CASE_NOT_ASSIGNED` | 同上 |
| 他人已认领 | 403 `CASE_NOT_ASSIGNED`（文案带处理人姓名，需管理员改派） | 同上 |
| 他人已认领时抢认领 | 409 `CASE_ASSIGNED` | 操作审计 `case_assign` 失败不入库 |
| 本人认领 | 200，只返回所请求的一个字段 | `allowed` |
| 管理员改派后，原指派者再读 | 403 `CASE_NOT_ASSIGNED` | `denied` |
| 结案后再读 | 403 `CASE_CLOSED` | `denied` |
| 同主人但不在本单的宠物 | 403 `SUBJECT_MISMATCH` | `denied` |
| 举报工单查订单地址 | 403 `SCOPE_MISMATCH`，且响应体无任何字段值 | `denied` |

审计只记「谁、哪个字段、哪个对象、允许还是拒绝、原因」，**不记字段原值**：D09-14 直接断言 `ops_access_log` 全表与审计接口响应都不含「鸡肉过敏」。队列摘要（类型、对象 id、标题、举报理由）不需要认领即可查看，同样不含健康或地址字段。

### 10.3 同一工单只处置成功一次（裁定 3）

**结论**：原实现大概率已满足（单进程内从校验到提交没有 `await`），但跨进程不成立——两个进程都可能在各自校验「未结案」之后、写入之前拿到旧快照。R1 按最小改动加固：

| 层 | 做法 |
|---|---|
| 事务 | `BEGIN IMMEDIATE` 先拿写锁，锁内**重新读**工单状态，再判一次是否已有结论 |
| 条件更新 | `UPDATE ops_cases SET status='resolved' ... WHERE id=? AND status='open'`，`changes !== 1` 直接 409 |
| 数据库兜底 | `ops_decisions.case_id` 原本就是 `UNIQUE`，重复插入会被约束挡住 |
| 副作用 | 内容屏蔽、评价隐藏、处罚、回执都在事务提交前写入 DB；通知在提交后按 `dedupeKey` 发送 |

验证（D09-15）：两个实例连同一数据库文件同时提交 → 恰好 `1×200 + 1×409(CASE_CLOSED)`；`ops_decisions` 与 `decision` 流转各 1 条；内容状态与胜者一致（屏蔽或保持发布，不会两边都算）；举报人 1 条回执、被举报人按动作 1 或 0 条。另补同人双击（同进程同会话）第二例，同样只成功一次、回执不重复。

六次独立探测（临时脚本，非正式证据）结果一致：`200/409`、胜者 `block_content`、冲突码 `CASE_CLOSED`、`ops_decisions` 恒为 1。

### 10.4 审计留存（裁定 4）

- 本期保留在线查询，**不做批量导出**，与裁定一致；`/api/ops/audit` 只有 `tab=access|actions` 两个只读视图。
- **不做默认永久留存**：按裁定，操作日志、敏感访问日志、争议证据需由法务/隐私负责人**分别签核**期限、到期清理与依法保全例外；#10 核对配置与清理证据。
- 未签核前不开真实数据运营权限：`OPS_SENSITIVE_ACCESS` 默认关闭，未开启时工单内调阅一律 `OPS_NOT_OPEN`。
- 不以导出或自定天数阻塞本单合入。

### 10.5 异常单口径（裁定 5）

维持「已确认 + 距计划开始满 24 小时仍未推进 → 幂等入队并通知双方，不自动判责」。未新增「已开始未完成」（后置）、未把「长期未评价」当履约异常（不入队、不扣信用）。真实微信触达、真实审核服务、真机 375px 与弱网仍由 #10 验证，不计入本单通过。

### 10.6 R1 复跑

| 命令 | 结果 |
|---|---|
| `node --test server/test/acceptance/dev09.test.js` | 15 / 15，连续三次一致（R1 当时） |
| `node --test test/client/dev09-console.test.js` | 4 / 4 |
| `npm test` | 246 / 246，0 失败、0 跳过（R1 当时） |
| `npm run check` | 通过（页面 19 · 文件 76 · 事件绑定 137 · 样式 2454 行） |

R2 复跑结果见 11.5。

新增实拍：`docs/screenshots/ops-08-claimed.png`（审核员视角看他人已认领的工单：底部提示 + 点调阅后红字与 toast 均为「该工单已由 周牧 认领，需管理员改派」）。

### 10.7 R1 未测

| 项 | 状态 | 说明 |
|---|---|---|
| 三进程以上同时处置 | 未测 | 两进程已验证；更多并发受 SQLite 写锁串行化，理论上等价，未实测 |
| 认领与处置同时发生 | 未测 | 处置对未认领工单会顺带把工单指派给处置人（`COALESCE`），与并发的认领请求谁先生效未单独构造 |
| 真实账号体系 / SSO | 未接 | 按裁定本期不做 |
| 留存期限与清理 | 未签核 | 等法务/隐私负责人，配置与清理证据归 #10 |

## 十一、R2 · 健康资料调阅范围（只修这一处）

协调人 R2 裁定（[#9 comment](https://github.com/woyexiangguolikai/pet-pawsome/issues/9#issuecomment-7451743562)）：R1 的 D09-14 把「普通举报认领后读取宠物健康资料」当作成功，但经办人匹配、宠物属于当事人都不足以证明资料是处理该工单所必需；签核开关与事后审计不能替代授权。本轮不改无关模块。

### 11.1 改了什么

`GET /api/ops/cases/:id/subject?field=health` 的授权不再来自「宠物属于工单当事人」，改为来自**工单自身的照护关联**：

| 判据 | 规则 | 不满足时 |
|---|---|---|
| 工单类型 | 必须是 `dispute`（履约争议）或 `abnormal_order`（异常订单），即工单的 `ref_id` 就是一张具体订单 | 403 `NO_CARE_LINK` |
| 订单关联 | 请求必须带 `orderId`，且等于本工单的 `ref_id`——关联由服务端决定，调用方不能自己挑一单 | 403 `SCOPE_MISMATCH` |
| 照护已发生 | 该订单状态为 `in_progress`/`completed`，才存在「照护是否按约履行」的核实需要 | 403 `CARE_NOT_STARTED` |
| 本单宠物 | `petId` 必须是该订单的 `pet_id`，且宠物仍属于订单发起人 | 403 `SUBJECT_MISMATCH` |
| 字段必要性 | 只下发 `allergyHistory`；疫苗、驱虫等其余健康字段与本次履约核实无关，接口不返回、响应里也没有对应键 | — |

顺序上仍是先 `OPS_NOT_OPEN`（签核未开）→ `CASE_CLOSED` → `CASE_NOT_ASSIGNED`，再进照护关联判定；任一拒绝都写 `ops_access_log`，且只记「谁、哪个字段、哪个对象、允许/拒绝、原因」，不记字段原值。

控制台同步收敛：详情页只在「争议/异常单 + 订单已进入履约」时显示「健康摘要（仅过敏史）· 本单宠物」一项，其余工单直接给「本工单不涉及照护核实，健康资料不可调阅」提示，不再渲染必然失败的按钮；同一主人的其他宠物以「不在本单的宠物（X）不属照护核实范围」列出。

**未退化为按主人授权**：`pet.owner_id === case.subject_id` 这条判断已删除，任何「主人对得上」都不再放行。

### 11.2 拒绝与放行矩阵（D09-16 实测）

| 情形 | 结果 | 审计 |
|---|---|---|
| 普通举报，已认领，宠物属于被举报人 | 403 `NO_CARE_LINK` | `denied/NO_CARE_LINK` |
| 评价申诉，已认领 | 403 `NO_CARE_LINK` | 同上 |
| 履约争议，订单仍 `confirmed`（未开始） | 403 `CARE_NOT_STARTED` | `denied/CARE_NOT_STARTED` |
| 履约争议已开始，查同主人的另一只宠物 | 403 `SUBJECT_MISMATCH` | `denied/SUBJECT_MISMATCH` |
| 履约争议已开始，不带 `orderId` | 403 `SCOPE_MISMATCH` | `denied/SCOPE_MISMATCH` |
| 履约争议已开始，`orderId` 换成别的订单 | 403 `SCOPE_MISMATCH` | 同上 |
| 履约争议已开始，查本单宠物 | 200，`value={"allergyHistory":"鸡肉过敏"}`、`fields=["allergyHistory"]` | `allowed` |

未认领、他人认领、改派后原人、结案后四条仍然有效，已在 D09-14 里按争议单重跑（原先用的是举报单，正是本轮要修的错误正例）。

### 11.3 改了哪些旧断言与索引

| 位置 | 原内容 | 现在 |
|---|---|---|
| D09-05 | 举报单认领后读健康 → 200 | 改为「已开始履约的争议单」→ 200，并断言只下发 `allergyHistory` |
| D09-14 | 举报单作为放行正例，越范围只测「别人的宠物」 | 改为争议单；越范围新增「同主人但不在本单的宠物」与「换一单地址」 |
| 验收索引第五节 | `ops-03-case-sensitive.png` 记录举报单放行 | 删除该图，改为 `ops-03-care-blocked.png`（举报单不可查）与 `ops-09-care-scope/allowed.png`（争议单可查） |
| 验收索引 10.2 | 「健康字段的宠物必须属于工单对象」 | 标注为已证伪，指向 11.1 |

`ops-03-case-sensitive.png` 已从仓库移除，避免留下与现行规则相反的截图。

### 11.4 未改动

登录与会话、工单流转与认领、处置写入与并发保护、账号治理、规则版本、异常单扫描、地址调阅、审计表结构、小程序页面均未改；`npm run check` 页面数仍 19。

### 11.5 R2 复跑

| 命令 | 结果 |
|---|---|
| `node --test server/test/acceptance/dev09.test.js` | 16 / 16，连续三次一致 |
| `node --test test/client/dev09-console.test.js` | 4 / 4 |
| `npm test` | 247 / 247，0 失败、0 跳过 |
| `npm run check` | 通过（页面 19 · 文件 76 · 事件绑定 137 · 样式 2454 行） |

控制台实拍（1280×800，本地无头 Edge，虚构数据）：`ops-03-care-blocked.png`（举报单提示，无健康入口）、`ops-09-care-scope.png`（争议单只列本单宠物）、`ops-09-care-allowed.png`（只回 `{"allergyHistory":"鸡肉过敏"}` + 必要性说明）、`ops-07-audit.png`（同屏有允许与 `NO_CARE_LINK`/`NO_CASE`/`CASE_NOT_ASSIGNED` 三类拒绝）、`ops-08-claimed.png`（他人认领后点调阅被拒）。控制台无 JS 异常，网络日志仅 `favicon.ico` 404 与三处预期 403。

### 11.6 R2 未测

| 项 | 状态 | 说明 |
|---|---|---|
| 异常单的健康调阅 | 部分 | 规则允许 `abnormal_order`，但该单由扫描产生时订单多为 `confirmed`，实际会停在 `CARE_NOT_STARTED`；「订单已开始后再异常」的路径未单独构造 |
| 必要性判定的人工复核 | 未做 | 现在按类型与订单状态机器判定，没有「经办人申请、管理员批」的二次确认 |
| 真实宠物健康资料来源 | 未接 | 仍为本地虚构数据，无外部病历系统 |
