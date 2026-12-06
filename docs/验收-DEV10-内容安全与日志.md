# DEV10 follow-up 验收：真实内容安全适配器与日志告警

基线 `main` @ `ce7b743`（树 `0823033e`）；分支 `feat/dev10-moderation-logging`。
承接 [#10 follow-up](https://github.com/woyexiangguolikai/pet-pawsome/issues/10#issuecomment-7454601512)，把 `docs/RELEASE-preflight-inventory.md` 里的三项「实现缺失」补成可跑的代码链路。

**边界**：未连接真实微信、未申请或打印任何凭据、未部署、未改服务器配置、未放宽既有审核。
所有测试通过注入的 `fetchImpl` 模拟官方返回；凭据只从 `WX_APPID` / `WX_SECRET` 读取。

---

## 一、交付物

| 文件 | 作用 |
|---|---|
| `server/src/wx-security.js` | 文本 `msgSecCheck(v2)`、图片 `imgSecCheck`、`stable_token` 缓存与错误码映射；导出 `check`/`checkImage` 适配器 |
| `server/src/logger.js` | JSONL 结构化日志、三层脱敏、告警接收端（本地文件 + 可选 webhook），失败不抛错 |
| `server/src/safety.js` | 统一检测入口 `checkText` / `checkImage`、上传目录字节读取、检测不可用告警、资料闸门扩到简介 |
| `server/src/app.js` | 按 `MODERATION_MODE` 装配适配器；头像「先机审再落盘」；请求错误结构化日志 |
| `server/src/requests.js`、`sessions.js`、`fulfillment.js`、`pets.js` | 需求说明、私聊文本、评价文本、宠物头像引用接入同一检测/同一路径约束 |
| `scripts/ops/alert-sink-check.js` | 目标环境告警链路自检，产出可归档 JSON |
| `server/test/acceptance/dev10-followup.test.js` | D10F-01～16，mock 契约测试 |
| `docs/evidence/dev10-alert-sink.json` | 告警落盘 + 脱敏自检证据 |

---

## 二、适配器契约

### 2.1 文本：`POST /wxa/msg_sec_check`

请求体 `{ content, version: 2, scene, openid }`，`openid` 取作者本人；`content` 截断 2500 字。

| 官方返回 | 本系统判定 | 用户可见 |
|---|---|---|
| `result.suggest = pass` | 通过 | 发布 |
| `result.suggest = risky` | 拦截，原因按 `label` 映射到「站外引流/骚扰/隐私泄露/违法违规/其他」 | 422 + 申诉入口 |
| `result.suggest = review` | **拦截**（原因「待人工复核」） | 422 + 申诉入口 |
| 缺少 `suggest` | 视为提供方异常 | 不发布，按重试计划 |

`review` 不放行是刻意选择：首期没有人工复核队列，默认放行等于把未判定内容直接公开。真实接入前若要做「先发后审」，需要人工队列与撤回能力，另立需求。

### 2.2 图片：`POST /wxa/img_sec_check`

multipart 上传**原始字节**（`media` 字段），只接受 `image/png`、`image/jpeg` 且 ≤ 1MB。

| 情况 | 处理 |
|---|---|
| `errcode = 0` | 通过 |
| `errcode = 87014` | 拦截，原因「违法违规」 |
| WebP / 超过 1MB / 空字节 | 422 `IMAGE_UNSUPPORTED`，提示换图；不静默放行 |
| 图片不在本机上传目录（临时路径、外链） | 抛 `IMAGE_UNVERIFIABLE`，内容保持未发布 |

### 2.3 凭据与令牌

`POST /cgi-bin/stable_token`，`appid`/`secret` 在请求体里，不进 URL、不进日志；缓存到过期前 60 秒，同一时刻只发一次（单飞）。
接口返回 `40001 / 42001 / 40014` 时清缓存并**强制换一次**再重试；token 端点自身失败不重试（凭据错误重试无意义）。

### 2.4 错误码映射

| 场景 | 内部 code | 处理 |
|---|---|---|
| 网络失败 / 非 2xx | `UNREACHABLE` | 记 `moderation_jobs.last_error`，按 1/5/30 分钟重试 |
| 响应不可解析 | `BAD_RESPONSE` | 同上 |
| `45009` / `45011` 限频 | `RATE_LIMITED` | 同上，不缩短间隔 |
| `48001` 未授权 | `UNAUTHORIZED` | 同上；连续 4 次后内容转 `unavailable` 并告警 |
| 缺 `WX_APPID`/`WX_SECRET` | `NOT_CONFIGURED` | 启动时写一条 critical 告警；发布保持未发布 |

---

## 三、fail-closed 矩阵

「检测不可用」指超时、限频、未授权、网络失败。检测不可用时一律**不写入、不发布**。

| 入口 | 不可用时的行为 | 用户看到 | 是否落库 |
|---|---|---|---|
| 帖子 / 评论 | 首次 `pending`，按 1/5/30 分钟重试，4 次后 `unavailable` | 「检测中」→「检测暂不可用，未发布」 | 内容行保留，仅作者可见 |
| 头像上传 | 503，**写文件之前**返回 | 「图片检测暂不可用，请稍后重试」 | 不落盘，旧头像保留 |
| 昵称 / 简介 | 503，旧值保留 | 「昵称/个人简介检测暂不可用」 | 不写入 |
| 评价文本 | 503 | 评价提交失败 | 不写入 |
| 私聊文本 | 503 | 消息发送失败 | 不写入 |
| 需求说明 | 503 | 发布失败 | 不写入 |
| 宠物头像 / 资料头像引用 | 路径不合规即 400（不进入检测） | 「头像需先上传再引用」 | 不写入 |

**刻意不接入检测的入口**（记录理由，避免被当成遗漏）：

1. **取消原因、完成异议、申诉说明**：这三个动作是安全动作。检测服务故障时阻断用户发起取消或申诉，风险大于收益；内容只对交易对方与运营可见，不进公开面。
2. **私聊图片字节**：不进入公开面，仍按本地启发式拦二维码/外链。公开面（帖子、头像）已是字节级机审；私聊图片若要做机审，需要先把临时路径改成受管上传，和帖子图片一起做。
3. **健康资料、订单地址**：本来就只在授权范围内可见，不属于公开展示面。

---

## 四、客户端重试与复核行为

| 服务端响应 | 客户端应做什么 |
|---|---|
| `422 MODERATION_BLOCKED`（帖子/评论/评价/需求说明） | 展示原因类别与申诉入口，**不要自动重发**；改文案后重新提交属于新内容 |
| `201` + `review.state = pending` | 提示「审核中，仅自己可见」，不要重复提交；作者可删除 |
| `review.state = unavailable` | 提示「检测暂不可用，未发布」，提供「重试」按钮 → `POST /api/content/:id/retry`（`canRetry=true`） |
| `503 MODERATION_UNAVAILABLE` | 提示稍后重试；不要自动轮询重试（避免故障期间打满接口） |
| `422 IMAGE_UNSUPPORTED` | 提示换 JPG/PNG、1MB 以内 |
| `422` + `fields.avatarUrl` | 提示先上传头像，不要直接写外部地址 |

当前小程序实现与上表的差异（不阻塞本轮验收，需排期）：

- 发布页对 422 只显示服务端 `message`（「发布未通过」），没有把 `fields.reason` 与申诉入口串起来；
- 「检测暂不可用」的重试按钮尚未接 `POST /api/content/:id/retry`；
- 发布页直接把 `chooseMedia` 的临时路径当图片提交，服务端读不到字节。切到 `MODERATION_MODE=wechat` 后这类帖子会停在「检测暂不可用」——**这是缺口而不是回归**：没有受管上传，就没有可机审的字节。补齐顺序应为「先上传拿 `/uploads/...`，再带 URL 发布」。

---

## 五、结构化日志与告警

### 5.1 日志格式

一行一条 JSON：`ts`、`level`、`service`、`event` + 业务字段。事件名固定，采集端按 `event` 建索引，不解析自然语言。

当前事件：

| event | 级别 | 触发点 | 字段 |
|---|---|---|---|
| `request_failed` | error / warn | 未预期异常（error）、5xx 的 `HttpError`（warn） | `method`、`route`（模板化）、`errorName`、`errorCode` / `status` |
| `alert` | 由告警级别决定 | 所有告警 | `code`、`message` |
| `moderation_provider_ready` | info | 装配微信适配器时 | `provider`、`configured` |

### 5.2 脱敏

三层，写之前完成，不依赖调用方自觉：

1. **键级**：`secret/token/password/key/session_key/cookie/authorization` → `[redacted]`；`address/addr/door/room` → `[redacted]`；`text/content/note/bio/message_body` → `[text:长度]`。
2. **值级**：手机号 → `138****8000`；身份证 → 前 6 后 4；openid → 前 3 后 4；`sk-`、`ghp_`、JWT 与 43 位以上随机串 → `[redacted]`。
3. **结构级**：深度 4 层、数组 20 项、字符串 200 字，超出截断并标注原长度。

### 5.3 告警接收端

- 默认落 `DATA_DIR/logs/alerts.jsonl`（一行一条 JSON），`ALERT_FILE` 可改路径；
- `ALERT_WEBHOOK_URL` 配置后同时 POST，3 秒超时；
- 文件或 webhook 失败只累加 `stats` 计数，**不抛错、不影响请求**；
- 自检：`node scripts/ops/alert-sink-check.js --json <路径>`，退出码 0 表示落盘成功且脱敏生效。

告警 code：

| code | 级别 | 含义 | 建议动作 |
|---|---|---|---|
| `MODERATION_EXHAUSTED` | error | 内容检测 4 次均失败，内容保持未发布 | 查 `last_error`：限频/未授权/网络 |
| `MODERATION_NOT_CONFIGURED` | critical | 选了微信模式但缺凭据，所有发布不会上线 | 注入凭据或切回 `local` |
| `ALERT_SINK_SELFTEST` | info | 自检 | 无 |

采集建议：stdout 交给 journald 或容器日志采集；`alerts.jsonl` 用 logrotate 或采集器 tail；告警平台侧按 `code` 建路由。真实接入尚未做，见「未测」。

---

## 六、配置项

| 变量 | 默认 | 说明 |
|---|---|---|
| `MODERATION_MODE` | `local` | `local` 本地规则；`wechat` 走 `msgSecCheck`/`imgSecCheck` |
| `MODERATION_SCENE` | `3` | 1 资料 / 2 评论 / 3 论坛 / 4 社交日志 |
| `MODERATION_TIMEOUT_MS` | `3000` | 单次检测超时，200–15000 |
| `LOG_LEVEL` | `info` | `debug`/`info`/`warn`/`error` |
| `ALERT_FILE` | `DATA_DIR/logs/alerts.jsonl` | 告警落盘路径 |
| `ALERT_WEBHOOK_URL` | 空 | 配了才发 webhook |
| `ALERT_WEBHOOK_TIMEOUT_MS` | `3000` | webhook 超时 |

`deploy/env/staging.env.example` 与 `docs/RELEASE-staging-runbook.md` 的补键排在 PR #24 合入之后做，避免与未合并分支冲突；键名以上表为准。

---

## 七、逐项用例

命令：`node --test server/test/acceptance/dev10-followup.test.js`

| 编号 | 场景 | 期望 | 结果 |
|---|---|---|---|
| D10F-01 | 文本 pass | 按 v2 契约调用（`version=2`、`scene=3`、带 openid），发布成功 | 通过 |
| D10F-02 | 文本 risky | 422、原因「骚扰」、入 `blocked`、信息流为空、不重试 | 通过 |
| D10F-03 | 文本 review | 422、原因「待人工复核」、不发布 | 通过 |
| D10F-04 | 文本超时 | 首次 `pending`；4 次后 `unavailable`；告警落盘且不含正文 | 通过 |
| D10F-05 | 提供方 48001 | 先不发布；恢复后按重试计划发布 | 通过 |
| D10F-06 | token 失效一次 | 强制刷新后重试，内容不重复提交 | 通过 |
| D10F-07 | 帖子图片 | 读取 `/uploads/` 真实字节送检（`media.size` 等于原字节数），通过后发布 | 通过 |
| D10F-08 | 头像违规 | 422、原因「违法违规」、不落盘、头像地址不变 | 通过 |
| D10F-09 | 头像通过 | 先机审再写文件，落盘字节一致，可 `GET` 访问 | 通过 |
| D10F-10 | 图片不可验证 | 不发布、不调用图片接口、最终 `unavailable`（`IMAGE_UNVERIFIABLE`） | 通过 |
| D10F-11 | 头像 WebP | 422 `IMAGE_UNSUPPORTED`，不落盘 | 通过 |
| D10F-12 | 外部 avatarUrl | 资料与宠物均 400，受管路径可写入 | 通过 |
| D10F-13 | 简介/消息/评价 | 简介 422、消息 422、评价 422，正常评价 201 | 通过 |
| D10F-14 | 本地模式需求说明 | 违规说明 422，拦截生效 | 通过 |
| D10F-15 | 日志脱敏与告警 | 手机号/地址/令牌/正文全部按规则处理；webhook 失败只记账 | 通过 |
| D10F-16 | 脱敏纯函数 | 嵌套 4 层、数组 20 项、200 字截断 | 通过 |

全量：`npm test` → **270 / 270**（基线 254 + 本轮 16），0 失败、0 跳过；`npm run check` 通过（页面 19 · 文件 76 · 事件绑定 137 · 样式 2454 行）。
告警自检：`node scripts/ops/alert-sink-check.js --json docs/evidence/dev10-alert-sink.json` → 退出码 0，证据见文件。

环境：Node v22.23.4 · Windows 10.0.26300 x64 · 16 核 · 单进程 `node:sqlite` · 全部合成数据。

---

## 八、未测（不计入通过）

| 项 | 原因 | 责任方 | 解除条件 |
|---|---|---|---|
| 真实 `msgSecCheck` / `imgSecCheck` | 无小程序凭据，测试只用 mock | 需求方 + 研发 | 注入已备案 AppID/Secret，正常/违规各一组样本留证 |
| `review` 态的真实分布 | 官方实际返回比例未知 | 研发 | 联调后统计 review 占比，再定人工队列阈值 |
| 1MB 边界与 WebP | 官方同步接口限制未实测 | 研发 | 造 0.9MB/1.1MB/WebP 各一组，确认拒绝行为 |
| 限频与重试窗口 | 未触发 45009 | 研发 | 压测或联调时观察，必要时调整 1/5/30 分钟 |
| 告警平台接入 | 只验证本地文件与失败降级 | 运维 | 采集 stdout/`alerts.jsonl` 到平台，按 `code` 建路由 |
| 部署后采样 | 未部署 | 运维 | 按 `dev10-redaction.js` 同口径采集真实日志 |
| 帖子图片受管上传 | 客户端仍提交临时路径 | 研发（前端） | 补上传接口与发布页改造后，图片机审才真正可用 |

---

## 九、上线阻断（本单不解除）

1. 真实内容安全未联调：代码路径通、契约按官方文档实现，但**没有一条真实调用记录**。
2. 帖子图片仍不可机审：缺少受管上传，`wechat` 模式下带图帖子会停在「检测暂不可用」。这是当前最大的产品缺口。
3. 告警没有平台：只有本地 JSONL 与可选 webhook，未接采集与值班路由。
4. `review` 态没有人工复核队列，当前按拦截处理；上线后若 review 比例高，会表现为「正常内容发不出去」。

## 十、下一步

1. 协调人复验本分支：`npm test`、`npm run check`、`node --test .../dev10-followup.test.js`、`alert-sink-check.js` 四条命令。
2. 凭据到位后做一次真实联调，把结果补进本文「未测」表。
3. 立项补「帖子图片受管上传」（前端 + 一个上传接口），再复跑 D10F-07/10。
