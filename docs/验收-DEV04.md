# DEV04 验收索引 · 南宁需求发布、申请与原子选人（#4）

- 分支：`feat/dev04-request-selection`，自 `main` @ `86895c9` 切出
- 工单：https://github.com/woyexiangguolikai/pet-pawsome/issues/4
- 语义来源：PRD 5.3.1–5.3.4、6.2 状态机、8 权限矩阵、9 通知清单；原型 `output/prototype/验收索引.md` T06–T08
- 数据：全部为虚构宠物（布丁 / 橘子）与虚构申请人（阿柚 / 老周），每用例独立临时库

## 一、交付范围

| 层 | 内容 |
|---|---|
| 服务端 | `server/src/requests.js`：发布、服务大厅、申请/撤回、申请人对比、原子选人、地址披露、关闭、站内通知 |
| 数据表 | 复用 #2 的 `requests` / `request_apps`（追加列，不改既有列语义）；新增 `notifications`、`request_events`（含幂等键唯一索引） |
| 地址 | `requests.address_sealed` 存 AES-256-GCM 密文；`requests.address` 仅保留历史明文，本单不再写入 |
| 小程序 | `pages/services`（大厅：类型/区域筛选、游标分页）、`pages/request-edit`（两种服务表单）、`pages/request-detail`（申请/撤回/申请人对比/选人/关闭） |

## 二、逐条结果（17 条）

| ID | 验收点 | 结果 | 证据（断言文件 `server/test/acceptance/dev04.test.js`） |
|---|---|---|---|
| D04-01 | 遛狗 / 喂食字段互不串用，缺项定位到具体字段 | 通过 | 缺体型/牵引 → `fields.dogSize`、`fields.leashNote`；喂食缺次数/份量/交接 → 三个字段齐报；喂食单 `dogSize===''` |
| D04-02 | 0 元需确认无偿；5000 上限；两位小数不四舍五入 | 通过 | `0` → 400；`0 + freeConfirmed` → 201；`5000` → 201；`5000.01`、`12.345` → 400；`38.5` → `'38.5'` |
| D04-03 | 时间窗：过去、倒挂、不足 2 小时、超 30 天 | 通过 | 昨天 → `fields.startTime`；`10:00–09:00` → `fields.endTime`；同日 `11:00` → `fields.startTime`；31 天后 → `fields.serviceDate`；`12:30` → 201 |
| D04-04 | 区域限定南宁 | 通过 | `桂林市象山区` → `fields.district`；地址含「桂林」→ `fields.address`「仅支持南宁市范围内的服务」；无城市名 → 400；兴宁区 → 201 |
| D04-05 | 发布成功进入待接单，大厅可见、申请数 0 | 通过 | `status='open'`、`applyCount=0`；大厅 `type=dog_walking` 命中；游客详情 `viewer='guest'` |
| D04-06 | 公开列表/详情只给模糊地点 | 通过 | 两处响应全文均不含「凤岭南路」「3 栋 501」，且无 `address` 键；`areaText` 保留 |
| D04-07 | 发布方不能申请自己的需求 | 通过 | 403 `SELF_APPLY` |
| D04-08 | 申请为待处理并通知发布方 | 通过 | 201 `pending`、说明回显、`applyCount=1`；发布方通知含 `application_received` 且不含门牌 |
| D04-09 | 重复申请不产生第二条 | 通过 | 第二次 409 `ALREADY_APPLIED`；库内 1 条；申请人列表仍为原说明（不被覆盖） |
| D04-10 | 撤回后可再申请一次，之后不可再申请 | 通过 | 撤回 200 → 再申请 201 → 再撤回 → 第三次 409 `REAPPLY_LIMIT`；库内始终 1 条且为 `withdrawn` |
| D04-11 | 多人申请：两条对比卡 | 通过 | 发布方 2 条，昵称不重复，均含说明/`status=pending`/`goodRate='暂无记录'`；申请人访他人列表 403 |
| D04-12 | 并发选人只成功一次 | 通过 | `Promise.all` 两次选人 → 状态码 `[200, 409]`；失败码 `REQUEST_ALREADY_SELECTED`；库内 1 `selected` + 1 `not_selected`；再选不覆盖 |
| D04-13 | 选中 / 未选中通知 | 通过 | 被选中者收到 `application_selected`（`relatedId` 为需求）；未中选者 `application_not_selected` 恰好 1 条；标记已读后未读数下降 |
| D04-14 | 选中即已确认，无需二次确认 | 通过 | 响应 `status='confirmed'`；全表无 `pending_confirm`；接单方视角为 `provider`/`confirmed`；`POST /api/requests/:id/confirm` → 404 |
| D04-15 | 未中选者 `not_selected`，读地址 403 | 通过 | `applications/mine` 状态 `not_selected`；`GET address` → 403 `ADDRESS_FORBIDDEN`；详情不含门牌 |
| D04-16 | 仅发布方与被选中者可读地址 | 通过 | 选人前申请人 403；选中后接单方 200 且 `cache-control: no-store`；发布方 200；游客 401；库内 `address=''`、`address_sealed` 以 `v1.` 开头且不含明文 |
| D04-17 | 待接单可关闭；已确认需双方同意 | 通过 | 非发布方 403；关闭后 `cancelled` 且申请变 `withdrawn`；已确认再关闭 → 409 `NEED_CONSENT` |

## 三、页面级行为（补充 2 条）

| ID | 验收点 | 结果 | 证据 |
|---|---|---|---|
| D04-C1 | 切筛选后旧响应不覆盖新结果 | 通过 | `test/client/dev04-services.test.js`（hold/release 控制返回顺序） |
| D04-C2 | 未登录点发布先去登录 | 通过 | 同上，`navigateTo` 指向 `/pages/login/index` |

## 四、复跑

| 命令 | 结果 |
|---|---|
| `node --test server/test/acceptance/dev04.test.js` | 17 / 17 |
| `node --test test/client/dev04-services.test.js` | 2 / 2 |
| `npm test` | 111 / 111 |
| `npm run check` | 通过（页面 12 · 文件 48 · 事件绑定 69） |

## 五、未测与边界（不计入通过）

1. **375px 实际渲染**：新增/重写三页只做了结构、事件绑定与宽度约束的静态校验（`npm run check`），未纳入离线预览截图用例集；`picker`、`switch` 不在预览器模型内，视觉需开发者工具或真机复核。
2. **真机弱网**：反序响应由测试脚手架控制返回顺序复现，未在真机弱网复测。
3. **订阅消息**：只在站内 `notifications` 层验证落库与已读；未调用微信订阅消息接口（属 #7/#10）。
4. **已确认后的取消**：本单只校验「需双方同意」的拒绝分支；发起/同意取消、履约开始、完成确认属 #5 订单状态机。
5. **评价与信用**：申请人对比卡只给完成单数；好评率固定「暂无记录」，因评价域（#6）未实现。
6. **地址加密密钥**：开发/测试用 `ADDRESS_KEY` 或数据目录下自动生成的 `.address-key`（0600、已随 data 目录忽略）；生产密钥托管与轮换待 #10 落地。
7. **无二次确认的合规确认**：确认弹层只列服务信息与「平台不收款」边界，不做接单人二次确认——与 PRD 6.2 一致；若后续产品改为双向确认，需要新增状态与通知，非本单缺口。
