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

## 二、逐条结果（13 条）

| ID | 验收点 | 结果 | 证据（`server/test/acceptance/dev09.test.js`） |
|---|---|---|---|
| D09-01 | 运营独立登录：错误密码拒绝，普通会话不可访问后台 | 通过 | 匿名 401；普通用户 403 `OPS_REQUIRED`；错密码 401 `OPS_LOGIN_FAILED`；登录成功返回 `role=admin`、`name=林可`；`ops_audit_log` 同时有 `login/ok` 与 `login/failed`，不落密码 |
| D09-02 | 两级角色：审核员不能发规则或指派他人，管理员可以 | 通过 | `reviewer` 发规则 403 `ADMIN_REQUIRED`；`reviewer` 指派 403 `ADMIN_REQUIRED`；`admin` 指派成功且 `assigneeId` 落库 |
| D09-03 | 举报进队列：一条举报一张工单，重复举报不新增 | 通过 | 24 小时内重复举报命中原举报 id；队列 1 条 `kind=report`；`subjectId` 取帖子作者；`counts.report=1`；库内 `report` 工单 1 条 |
| D09-04 | 无工单不可调阅：直接查账号敏感字段被拒并写审计 | 通过 | `GET /api/ops/accounts/:id/sensitive?field=health` → 403 `CASE_REQUIRED`；审计首条 `result=denied`、`reason=NO_CASE`、`operator=林可`、`subjectId` 正确 |
| D09-05 | 工单授权：未认领拒绝，认领后按字段放行且逐次留痕 | 通过 | 认领前 403 `CASE_NOT_ASSIGNED`；`assign` 后同请求 200 且 `value.allergyHistory=鸡肉过敏`、`auditLogged=true`；审计同页出现 `denied:CASE_NOT_ASSIGNED` 与 `allowed:ok` |
| D09-06 | 举报处置：屏蔽内容、双方回执、理由必填、不可重复处置 | 通过 | 理由 2 字 → 400 且 `fields.reason`；处置后 `status=resolved`、`actionLabel=屏蔽内容并提醒作者`、内容 `status=blocked`；重复处置 409 `CASE_CLOSED`；举报人回执带结论/处理人/理由；举报人与作者各收 1 条 `report_resolved`，不披露举报人 |
| D09-07 | 评价申诉：隐藏内容保留星级，当事人可查结果 | 通过 | 申诉生成 `appeal` 工单；`hide_review` 后 `order_reviews.status=hidden` 且 `appeal_status=resolved`；`GET /api/reviews/:id/appeal` 返回 `label=隐藏评价内容，保留星级`、`operator=林可`；申诉人收 1 条 `appeal_resolved` |
| D09-08 | 履约争议：不裁定费用，带金额字段被拒，记录后双方收到说明 | 通过 | 带 `compensation:50` → 422 `POLICY_NO_COMPENSATION`，工单仍 `open`（未写库）；纯记录 200，`effects.notified>=2`，双方各 1 条 `dispute_recorded`；详情 `source.compensation=false` |
| D09-09 | 限制发布 7 天：服务端拦截、到期自动恢复、解除需理由 | 通过 | 无理由 400；`restrict/days=7` 返回 `expiresAt`；发帖 403 `ACCOUNT_RESTRICTED`、发布需求 403 同码；`capabilities.communityPost=false`、`sanction.until=expiresAt`；时钟 +8 天后恢复为 true 且发帖 `published`；`sanction_lift` 入操作审计 |
| D09-10 | 规则版本：当前版本与历史可查，发布只增不改 | 通过 | 初始 `current.version=v1.4`、5 条、含 `hits30d`；历史 `[v1.4, v1.3, v1.2]`；发布后 `v1.5`、历史 4 条；`v1.4` 行仍在且条目未被改写 |
| D09-11 | 异常订单：开始后 24 小时无状态变化进队列，重复扫描不新增 | 通过 | 未满 24 小时扫描 `abnormal_order` 为 0；满 24 小时后 `sweep.abnormalOrders=1`、工单 `priority=high`、双方各 1 条说明；再次扫描 0，库内仍 1 条 |
| D09-12 | 审计：访问与操作分栏可查，含操作者、结果与理由 | 通过 | `?tab=access` 200 且回显 `tab=access`；操作栏 `case_decision` 含 `operator=林可`、`caseId`、`detail` 含动作；`login/ok` 可查 |
| D09-13 | 首次部署引导：仅空库建管理员，重启不覆盖已有账号 | 通过 | 空库首次启动建出 1 个 `admin`，`ops_members` 同步且可登录；同目录换引导口令重启后账号仍 1 条，旧口令 200、新口令 401 |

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
| 调阅必须挂工单 | 账号级调阅要求存在且已认领的工单，否则 `CASE_REQUIRED`/`CASE_NOT_ASSIGNED` | `ops.js` 的 `accounts/:id/sensitive`（只拒不放）与 `cases/:id/subject`（逐项 deny + 审计）、D09-04、D09-05 |
| 管理员例外（已知并接受） | 工单 `open` 状态下管理员可不认领直接调阅（便于兜底复核），审核员必须认领；两者都写审计 | `ops.js` 的 `caseRow.assignee_id !== staff.user_id && staff.role !== "admin"`；如需一律认领，去掉 `&& staff.role !== "admin"` |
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
| 敏感字段调阅 | `docs/screenshots/ops-03-case-sensitive.png` | 认领后 `health` 放行，回显 `{"allergyHistory":"鸡肉过敏",...}`，提示「已调阅，已记审计」 |
| 账号列表 | `docs/screenshots/ops-04-accounts.png` | 账号/状态/处罚到期/工单数 |
| 账号详情 | `docs/screenshots/ops-05-account.png` | 无工单时点「尝试调阅」→ 提示「无权调阅」，服务端 403 并记 `NO_CASE` |
| 规则版本 | `docs/screenshots/ops-06-rules.png` | 当前版本 v1.4 + 条目命中数 + 历史版本 |
| 审计 | `docs/screenshots/ops-07-audit.png` | 双栏：`address/u_…/拒绝/NO_CASE` 与 `health/p_…/允许/—` |

控制台无 JS 异常；仅两条网络日志：`favicon.ico` 404（未放图标）与「尝试调阅」的 403（拒绝路径的预期响应）。

## 六、复跑

| 命令 | 结果 |
|---|---|
| `node --test server/test/acceptance/dev09.test.js` | 13 / 13 |
| `node --test test/client/dev09-console.test.js` | 4 / 4 |
| `node --test server/test/acceptance/dev08.test.js` | 17 / 17（回归） |
| `npm test` | 244 / 244，0 失败、0 跳过 |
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
5. **敏感字段范围**：仅健康摘要与订单详细地址两处，其余字段未开调阅入口（宁少不多）。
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
