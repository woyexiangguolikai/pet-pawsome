# DEV05 验收索引 · 订单会话与私密信息分享（#5）

- 分支：`feat/dev05-order-session`，自 `main` @ `9fd6657` 切出
- 工单：https://github.com/woyexiangguolikai/pet-pawsome/issues/5
- 语义来源：PRD 5.3.3 / 5.3.4、5.2 健康授权、5.4.4 拉黑、6.2 状态机、8 权限矩阵；原型 `output/prototype/验收索引.md` T09-1～T09-4
- 共享口径：`docs/订单状态与访问权限规则.md`、`server/src/order-state.js`（与 #6 同源）
- 数据：虚构宠物（布丁 / 橘子）与虚构用户（小满 / 阿柚 / 老周），每用例独立临时库与注入时钟

## 一、交付范围

| 层 | 内容 |
|---|---|
| 服务端 | `server/src/sessions.js`：会话准入、消息收发、地址主动分享/撤回、地址卡渲染、健康摘要状态联动 |
| 共享层 | `server/src/order-state.js`：`evaluateSession` / `evaluateAddress` / `evaluateHealth` 与 `orders` 镜像 |
| 数据表 | 新增 `order_sessions`、`order_messages`（幂等键）、`order_address_shares`（分享快照密文 + 撤回时间） |
| 地址 | 分享时快照 `requests.address_sealed` 密文；消息表不存明文，读时按状态与分享记录决定回显级别 |
| 小程序 | `pages/order-chat`（会话头、地址卡、照护摘要、只读态、举报/拉黑）；需求详情增加「打开订单会话」 |

## 二、逐条结果（16 条）

| ID | 验收点 | 结果 | 证据（`server/test/acceptance/dev05.test.js`） |
|---|---|---|---|
| D05-01 | 待接单不建立会话 | 通过 | 发布方与已申请人均 409 `SESSION_NOT_OPEN`；发送消息同样 409 |
| D05-02 | 未中选者/游客拒绝且不暴露会话 | 通过 | 老周 403 `FORBIDDEN`；游客 401；不存在订单 404 |
| D05-03 | 已确认双方可进入，头部含摘要与对方 | 通过 | `viewer=owner/provider`、`serviceLabel=遛狗`、`petName=布丁`、`price=52`、`peer.id` 正确、`cache-control: no-store`；头部全文无门牌 |
| D05-04 | 消息双方可见且有序，空/超长拒绝 | 通过 | 空文本 400 `CONTENT_EMPTY`；1001 字 400 `CONTENT_TOO_LONG`；两条消息按时间升序回放 |
| D05-05 | 命中内容规则即拒绝且不落库 | 通过 | 「加微信联系」→ 422 `站外引流`；手机号 → 422 `隐私泄露`；库内 0 条 |
| D05-06 | 同一 idemKey 只产生一条 | 通过 | 第二次 200 `replayed=true` 且 id 相同；库内 1 条 |
| D05-07 | 未分享地址不可读，会话不含门牌 | 通过 | 接单方 403 `ADDRESS_NOT_SHARED`；`address.canRead=false`；响应全文不含「凤岭南路」；老周 403 |
| D05-08 | 主动分享详细地址后仅本单接单方可读 | 通过 | 分享 201 `level=detail`；接单方 200 全文 + `no-store`；消息地址卡有全文；老周 403；接单方发起分享 403 |
| D05-09 | 只分享到小区 | 通过 | `level=area`；详情接口 403；会话地址卡 `text=''`、`areaText='青秀区 青秀山北门'`；全文无门牌 |
| D05-10 | 撤回分享立即失效，历史卡不回显 | 通过 | 撤回后 200 `shared=false`、`revokedAt` 有值；接单方 403；历史地址卡 `closed=true`、`text=''` |
| D05-11 | 健康摘要按单授权 | 通过 | 未授权 403 `GRANT_REQUIRED`；授权后仅回显授权字段（`meds.provided=false`）；撤销后 403 `GRANT_REVOKED`；会话 `health.code` 同步 |
| D05-12 | 终态后会话只读 | 通过 | 可读历史；`readOnly=true`、`canSend=false`、`code=SESSION_READ_ONLY`；发送 409；不能再分享地址（409 `ADDRESS_CLOSED`）；库内消息不增加 |
| D05-13 | 终态后地址立即关闭 | 通过 | 接单方 403 `ADDRESS_CLOSED`；#4 遗留地址接口同样 403；历史地址卡 `closed=true` 且无门牌；发布方仍可读自己的地址 |
| D05-14 | 终态 30 天后归档 | 通过 | `terminal_at+30d-1ms` 可读；`+30d+1ms` → 410 `SESSION_ARCHIVED`，消息接口同样 410 |
| D05-15 | 取消/完成/失效同样收紧；未匹配关闭无会话 | 通过 | 三种终态均只读且地址 `ADDRESS_CLOSED`；待接单关闭后会话 409 `SESSION_NOT_OPEN` |
| D05-16 | 拉黑不阻断既有订单会话 | 通过 | 拉黑后仍可进入（`blocked=true`）且可发送；`capabilities.newSession=false` |

## 三、页面级行为（补充 5 条）

| ID | 验收点 | 结果 | 证据 |
|---|---|---|---|
| D05-C1 | 会话渲染：文本、地址卡、照护摘要 | 通过 | `test/client/dev05-chat.test.js`：地址卡全文、摘要 3 字段、`canSend=true` |
| D05-C2 | 发送成功追加并清空输入 | 通过 | POST `/api/orders/o_1/messages`，本地追加 1 条、`input=''` |
| D05-C3 | 发送失败保留草稿、不追加、提示原因 | 通过 | 422 时消息数不变、`input` 保留、`actionError` 为服务端文案 |
| D05-C4 | 只读会话不再发送 | 通过 | `canSend=false` 时 `send()` 不发请求，草稿保留 |
| D05-C5 | 分享地址按选择走 detail | 通过 | 动作面板两项；选择第一项 → POST `level=detail`，刷新后 `address.shared=true` |

## 四、复跑

| 命令 | 结果 |
|---|---|
| `node --test server/test/acceptance/dev05.test.js` | 16 / 16 |
| `node --test test/client/dev05-chat.test.js` | 5 / 5 |
| `npm test` | 151 / 151 |
| `npm run check` | 通过（页面 15 · 文件 60 · 事件绑定 96） |

## 五、未测与边界（不计入通过）

1. **375px 真机视觉**：R1 已补离线预览截图（`docs/screenshots/18-order-chat-scroll.png`、`19-order-chat-revoked.png`、`20-order-chat-blocked.png`），仍非微信运行环境；长列表滚动惯性、键盘顶起输入区需真机复核。
2. **图片消息**：接口接受最多 5 个已上传 URL 并做文本/二维码标记检测，未接图像识别；真实图片审核归 #10。
3. **会话实时性**：进入页面拉取，无 WebSocket/轮询；刷新触发点为 `onShow`（进入/返回）、下拉刷新、发送成功后本地追加。实测：对方发送后，未刷新的页面保持旧快照（`D05-C8` 第 30 个 tick 仍只有 1 次 GET），下拉后重新拉取并合并（2 次 GET、2 条消息）。双方可见时点=下一次刷新，实时推送仍未验证。
4. **订阅消息**：只落站内通知，未调用微信订阅消息（#7/#10）。
5. **终态由 #6 写入**：本分支用例用直接写库模拟 `status + terminal_at`，真实取消/完成路径在 #6 与 `verify/dev05-06-joint` 联验分支覆盖。

## 六、阻塞项与下一阶段依赖

| 项 | 影响 | 下一步 |
|---|---|---|
| #4 遗留地址接口 | R1 已收敛：`GET /api/requests/:id/address`、需求详情、会话摘要、历史地址卡共用 `address-access.js` 的同一裁决；中选不再自动可读门牌，D04-16 断言已同步更新 | 无待裁项；合并时以本分支为准 |
| 订单主键 | `order_id = request_id`；`orders` 仅镜像 | #6/#10 按同一约定接入 |
| 健康摘要内容 | 本单只读 `care_grants` 判定状态，内容仍走 #2 接口，不复制健康数据 | 保持 #2 为唯一数据源 |

## 七、与 #6 的联验（不合并）

- 联验分支：`verify/dev05-06-joint`（`feat/dev06-fulfillment` 合入本分支，**仅用于验证，不提 PR、不合并**）
- 合并预演：`app.js`、`app.json`、`request-detail/index.wxml` 自动合并；仅 `request-detail/index.js` 冲突 1 处（`openOrder` 与 `openChat` 相邻），保留两者即解
- 联验用例：`server/test/acceptance/dev0506-joint.test.js`（J01–J06），在联验分支上 6/6 通过

| ID | 联验点 | 结果 |
|---|---|---|
| J01 | 取消待同意：会话可发、地址可读；同意取消后：会话只读、地址立即 `ADDRESS_CLOSED`、历史卡无门牌、7 天互评仍开放 | 通过 |
| J02 | 完成后同样只读 + 地址关闭；健康摘要 `terminal_at+24h-1ms` 可读、`+24h+1ms` → `GRANT_EXPIRED` | 通过 |
| J03 | 未中选者：选人前/后/终态后会话、地址、订单详情均 403，响应无门牌 | 通过 |
| J04 | 拒绝取消、完成异议后会话恢复可发送（状态未变） | 通过 |
| J05 | 终态 30 天后会话 410、地址 `ADDRESS_CLOSED`、评价 `REVIEW_EXPIRED` 三者一致 | 通过 |

联验分支全量：`npm test` 200 / 200，`npm run check` 通过（页面 18 · 文件 72）。

R1 之后复跑（2026-12-05）：新增 J06（拉黑跨单），6/6；全量 200/200。明细见 `docs/验收-DEV0506-联验.md`。

## 八、R1 返修（2026-12-05）

派单：[#5 R1](https://github.com/woyexiangguolikai/pet-pawsome/issues/5#issuecomment-7431154189)。主动分享地址是 #17 的合并条件。

### 8.1 统一授权（`server/src/address-access.js`）

| 入口 | 处理 |
|---|---|
| `GET /api/orders/:id/address` | 共用裁决；关闭态 403，未分享/仅小区 200 + 空 `address` |
| `GET /api/requests/:id/address`（#4 遗留） | 同上，不再「中选即读门牌」 |
| `GET /api/services/requests/:id`（详情） | 返回 `address` 视图，字段按授权裁剪 |
| `GET /api/orders/:id/session` | 只给精度与状态，不内联门牌 |
| 历史地址卡 | 按「该卡对应的分享记录」逐张裁决；已撤回的旧卡不因新分享复活 |

判定顺序（接单方）：终态 `ADDRESS_CLOSED` → 拉黑 `ADDRESS_BLOCKED` → 平台暂停 `ADDRESS_SUSPENDED` → 未进行中 → 分享精度（`SHARED_DETAIL` / `SHARED_AREA` / `ADDRESS_NOT_SHARED`）。发布方始终可读自己的地址。

### 8.2 拉黑收紧

| 项 | 行为 |
|---|---|
| 自由文本 | 409 `BLOCKED_TEXT_ONLY` |
| 图片 | 409 `BLOCKED_MEDIA` |
| 预设短语 | 允许；文案由服务端按 key 取，忽略客户端文本 |
| 新地址分享 | 409 `ADDRESS_BLOCKED` |
| 健康卡 | 接单方侧 `health.code=BLOCKED`，页面不渲染 |
| 既有地址卡 | 读取时关闭，`text=''` |
| 解除拉黑 | 恢复自由文本、地址与健康卡（R1-05 覆盖） |

### 8.3 逐条结果（`server/test/acceptance/dev05-r1.test.js`，8/8）

| ID | 验收点 | 证据 |
|---|---|---|
| R1-01 | 中选未分享，三入口一致无门牌 | 三处均 200 + `address=''` + `ADDRESS_NOT_SHARED`；响应不含街号、保留模糊地点 |
| R1-02 | 精度由服务端裁决 | 仅分享小区 → 三处 `SHARED_AREA` + 空地址；分享详细 → 三处 `SHARED_DETAIL` + 完整地址 |
| R1-03 | 撤回后三入口关闭 | `order`/`legacy` 403 `ADDRESS_REVOKED`，详情 `canRead=false`，历史卡 `text=''`，发布方仍可读 |
| R1-04 | 旧卡不复活 | 撤回后再分享：旧卡 `closed=true`，新卡可读 |
| R1-05 | 拉黑期间只留预设短语 | 地址三入口 `ADDRESS_BLOCKED`、健康 `BLOCKED`、文本/图片/新地址拒绝、预设短语成功且忽略客户端文本、解除后恢复 |
| R1-06 | 三种终态一致 | `completed/cancelled/expired` 均 403 `ADDRESS_CLOSED`，卡片关闭，发布方可读 |
| R1-07 | 未中选者与游客 | 未中选者 403、游客 401/200 详情无地址字段；响应不含门牌 |
| R1-08 | 摘要不内联门牌 | 会话摘要无 `address` 文本；仅地址卡按权限渲染；非参与者读消息 403 |

页面用例：`D05-C6`（拉黑切预设、不发自由文本）、`D05-C7`（重读清空地址与卡片）、`D05-C8`（无轮询，仅进入/下拉刷新）均通过。

### 8.4 375px 证据

| 场景 | 文件 | 结果 |
|---|---|---|
| 会话长列表（12 条 + 地址卡 + 健康摘要） | `docs/screenshots/18-order-chat-scroll.png` | `scrollWidth=375`、`height=1601`、末行可达 |
| 撤回/终态后的地址卡 | `docs/screenshots/19-order-chat-revoked.png` | 无街号，卡片标「已关闭」，底部为只读提示 |
| 拉黑后的输入区 | `docs/screenshots/20-order-chat-blocked.png` | 预设短语胶囊 5 枚完整可见，无输入框，无健康卡 |
| 布局报告 | `docs/screenshots/layout-report-dev05-r1.json` | 见 `18/19/20` 条目 |

### 8.5 消息刷新方式与实测

- 触发点：`onShow`（首次进入、从其他页返回）、下拉刷新（`enablePullDownRefresh`）、发送成功后本地追加。
- 双方可见时点：对方发送 → 落库 + 站内通知；本端需下一次刷新才看到。`D05-C8` 实测：等待 30 个 tick 仍只有 1 次 `GET`，下拉后第 2 次 `GET` 并合并第 2 条消息。
- 无 WebSocket、无轮询；实时推送仍未验证，归 #10。

### 8.6 命令与结果

| 命令 | 结果 |
|---|---|
| `node --test server/test/acceptance/dev05.test.js` | 16 / 16 |
| `node --test server/test/acceptance/dev05-r1.test.js` | 8 / 8 |
| `node --test server/test/acceptance/dev04.test.js` | 17 / 17（D04-16 已按 R1 更新） |
| `node --test test/client/dev05-chat.test.js` | 8 / 8 |
| `npm test` | 162 / 162，0 跳过 |
| `npm run check` | 通过（页面 15 · 文件 60 · 事件绑定 97） |
| `PREVIEW_FILTER=18,19,20 node scripts/preview/shoot.js` | 3 / 3 页无横向溢出且末行可达 |

### 8.7 仍未验证

- 真实微信图片审核与订阅消息触达（#10，需授权环境）。
- 真机长列表滚动、键盘顶起与截图外的交互细节。
- 会话实时推送。
