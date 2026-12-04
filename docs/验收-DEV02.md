# DEV02 验收记录 · 多宠物档案与健康资料授权

- Issue：[#2](https://github.com/woyexiangguolikai/pet-pawsome/issues/2)
- 分支：`feat/dev02-pets-health`（自 `main` @ `3d9d9f6` 切出）
- 依据：《DEV02 产品裁定》Q1–Q8 + 补充条款；验收索引 `output/prototype/验收索引.md`（T02 / T03）
- 记录时间：2026-12-04
- 性质：**实现已提交、用例已执行**；未合并、未发布

## 一、交付范围

| 层 | 内容 |
|---|---|
| 服务端 | `server/src/pets.js`：档案 CRUD、健康资料、用药、可见性、社区公开卡、需求投影、本单照护摘要授权、运营按字段授权 |
| 数据表 | `pets` `pet_health` `pet_meds` `pet_post_refs` `requests` `request_apps` `orders` `care_grants` `drafts` `ops_tickets` `ops_audit` |
| 小程序 | `pages/pets`（在养/已归档、归档与删除的关联拦截）、`pages/pet-edit`（字段级校验、版本冲突保留草稿） |
| 未包含 | 支付、担保、轨迹追踪；消息调度（#7）；会话健康卡 UI（#5）；运营后台页面（#9） |

## 二、执行方式

```bash
npm run check          # 页面 9 · 文件 36 · 事件绑定 36 · 宽度约束通过
node --test server/test/acceptance/dev02.test.js   # 17 / 17
npm test               # 65 / 65
```

用例全部以**虚构数据**（小满 / 阿柚 / 老周 / 运营小李）在临时数据目录、回环端口运行，每个用例独立数据库；`now` 注入固定时钟（`2026-12-04T10:00+08:00`）以保证年龄与 24h 判定可复现。不依赖微信凭据。

## 三、D02-01～17 结果

| 编号 | 用例 | 结果 | 证据（`server/test/acceptance/dev02.test.js` 断言） |
|---|---|---|---|
| D02-01 | 名称 1 / 20 / 21 字 | 通过 | 1 与 20 字 201；21 字 400 且 `fields.name` 定位 |
| D02-02 | 生日未来、上海本地年龄、不足 1 月、月末边界 | 通过 | 明天 400；2024-03-02 → `2岁9个月`；2026-11-20 → `不足1个月`；2024-01-31 → `2岁10个月` |
| D02-03 | 体重两位小数与区间 | 通过 | 0.01 / 500 通过；500.01、12.345 拒绝且提示「两位小数，不做四舍五入」 |
| D02-04 | 多宠用药不串档 | 通过 | 橘子 `meds.length=0`；回布丁仍有 1 条且 `pet_id` 一致 |
| D02-05 | 版本冲突 409、保存绑定当前宠物 | 通过 | 旧版本 409 `VERSION_CONFLICT` + `currentVersion` + 服务端现值；刷新后重提 200；跨宠写入落回请求的 pet，另一只 name/version 不变 |
| D02-06 | 只填下次计划、两段分列、过去日期 | 通过 | 仅下次计划 200 且上次仍为 null；补上次后两段独立；昨天 400 |
| D02-07 | 有关联只可归档；草稿不计；进已归档列表 | 通过 | 5 条订单 → `DELETE` 409 `PET_LINKED`；归档 200；已归档列表 1 条；仅草稿引用的档案 `links.linked=false` |
| D02-08 | 无关联删除、不可恢复、草稿引用清空 | 通过 | `DELETE` 200 且 `draftsCleared`；再查 404；草稿 `pet_id=null`、正文保留 |
| D02-09 | 快照不随改名重写；历史单无健康卡 | 通过 | 归档宠物帖正文保留、卡为「宠物资料已隐藏」且无 `avatarUrl`；改名后 `snapshot.name` 不变、当前卡用新名；订单摘要无 `weightKg/allergy/medical/nextVaccine` |
| D02-10 | 转私密卡片消失、提示剩余授权并可撤回 | 通过 | `POST visibility` 返回 `activeGrants=1`、`canRevokeNow=true`；卡片 `hidden`；撤回后接单方 403 `GRANT_REVOKED` |
| D02-11 | 公开卡仅固定四项 + 1 头像 | 通过 | 键集为 `avatarUrl/breed/hidden/name/sex/species`；无头像用默认图；无 `album`/`birthday` |
| D02-12 | 未中选申请人可见口径、不见敏感字段 | 通过 | 可见 `species/serviceType/dogSize/leashNote`；响应不含 `birthday/weightKg/allergy/address`；非申请方 403 |
| D02-13 | 摘要只返回勾选项、未填「未提供」、无病史体重 | 通过 | `allergies` 原文返回，`limits/meds` 为「未提供」；响应不含 `weightKg/nextVaccineAt/medicalHistory`；`cache-control: no-store`；未确认修改 400 |
| D02-14 | 撤销立即 403、不缓存旧摘要 | 通过 | 撤回提示含「后续不可查看，已读信息无法收回」；连续两次 403 `GRANT_REVOKED` 且响应体不含旧内容 |
| D02-15 | 终态 +24h 失效、未授权与过期分离、非参与者统一 | 通过 | 终态 25h → `GRANT_EXPIRED`；从未授权 → `GRANT_REQUIRED`；非参与者 403 `FORBIDDEN`「无法访问该内容」 |
| D02-16 | 运营不得整档浏览、按工单字段可读、审计不记正文 | 通过 | 整档 403 `OPS_BULK_FORBIDDEN`；未签核 403 `OPS_NOT_OPEN`；签核后字段读取 200；审计 1 条含工单/字段/目的，不含正文；越字段 403 `FIELD_NOT_GRANTED` |
| D02-17 | 在养 20 上限、归档不占额度 | 通过 | 19 在养 + 3 归档；第 20 只 201（`activeCount=20`）；第 21 只 409 `PET_LIMIT_REACHED`；列表仍 20 条 |

**合计：17 / 17 通过，0 失败。**

## 四、未测与边界（不计入通过）

| 项 | 原因 | 影响 | 下一步 |
|---|---|---|---|
| 会话内健康卡 UI（D02-13/14/15 的展示层） | 会话页属 #5，本单只提供接口与错误码 | 接口层已验，视觉与交互未验 | #5 接入后按同一错误码补 UI 走查 |
| 运营后台页面（D02-16 的 `ops.html`） | 后台页面与审计查询属 #9 | 接口与审计落库已验，后台 UI 未验 | #9 接入后补 |
| 真机 375px 视觉 | 新增两页未纳入离线预览用例集；本轮仅静态宽度校验 | 机型差异视觉风险 | 发布前回归，与 #1 遗留一致 |
| 法务数据分类签核 | 运营敏感访问默认关闭（`OPS_SENSITIVE_ACCESS`） | 生产不开放，测试态验证 | #9 对齐签核后开启 |

## 五、与 #7 的分工（沿用裁定）

本单产出计划数据（上次/下次、只填下次）与订阅状态；#7 负责 7/1 天调度、09:00 时区、去重与补发。本单验收**不包含**消息是否送达。

## 六、权限口径实现要点

- 健康字段 B–G 组不进入任何对外投影；本单只读 `care_grants` 三段文本。
- 授权错误码三分离：`GRANT_REQUIRED` / `GRANT_REVOKED` / `GRANT_EXPIRED`；非参与者统一 `FORBIDDEN`，不暴露授权是否存在。
- 撤销立即生效（`revoked_at`），有效期以「终态 + 24h」UTC 计算，响应 `no-store`。
- 运营访问需「工单 + 字段 + 目的 + 未结 + 分派」齐备，审计不落正文。

## 七、遗留

1. `pets` 与 `pet_post_refs` 由本单建表；#3 接入社区正文时需改为引用其帖子表，字段已预留 `post_id` 关联位。
2. 快照卡的最终文案与样式待设计固化（当前「宠物资料已隐藏」）。
3. 编辑并发仅覆盖服务端原子比对；客户端「慢网切宠只接收匹配 pet_id 的响应」由页面按响应 `pet.id` 过滤，未做真机弱网实测。

## 八、合并前补验 R1（派单：PR #12 评论 R1）

| 字段 | 内容 |
|---|---|
| 派单 | PR #12「合并前补验 R1」 |
| 被测 SHA | `f34a09c32d2318cb2ef5884b5de857cc0a8b3a28`（首轮） |
| 返修后 SHA | 见 PR #12 回执「审查 SHA」，同分支追加提交，不新开 PR |
| 基线 | `main` @ `3d9d9f6b2cbef5b59f40e67a432d1602ab40a00d` |
| 数据 | 虚构宠物（布丁 / 橘子 / 奶糖）与虚构帖子，独立临时库，每用例独立数据目录 |

### R1 三项结果

| 项 | 结果 | 证据 |
|---|---|---|
| 两个新增页面 375px 实际渲染 | 通过 | `docs/screenshots/13-pets-list.png`、`15-pet-edit.png`、`16-pet-edit-error.png`、`17-pets-list-scroll.png`；视口 375×812 @2x；末行可达见 `docs/screenshots/layout-report-r1.json` |
| D02-05 反序响应不覆盖、保存归属正确 pet_id | 首轮失败 → 已修复 → 通过 | `test/client/dev02-pets.test.js`：D02-05a/b（列表）/ 05c/d（编辑） |
| D02-07 仅有帖子关联时只能归档；私密或归档后旧帖不回头像 | 首轮部分失败 → 已修复 → 通过 | `server/test/acceptance/dev02-r1.test.js`：R1-07a/b/c |

### 首轮失败与返修

1. **客户端串档（D02-05）**：`pages/pets` 的读取无请求序号，切 Tab 后先发的慢请求返回会覆盖当前列表；`pages/pet-edit` 同理会用旧档案覆盖新表单，且加载未完成时「保存」仍可提交，可能以空表单覆盖服务端。
   - 修复：两页各加实例级 `_seq`，仅接受最新一次读取的响应；`onSave` 增加 `loading` 守卫并固定本次保存的 `petId`。
   - 原文「客户端按响应 `pet.id` 过滤」属描述与实现不一致，以本轮代码与用例为准。
2. **旧帖头像泄露（D02-07）**：`GET /api/community/posts/:postId/pet-card` 在卡片隐藏时仍原样返回冻结快照中的 `avatarUrl`。
   - 修复：新增 `snapshotView`，卡片隐藏时头像置空并置 `avatarHidden: true`；正文与名字保留，冻结快照本身不改写；恢复公开后可再展示。

### R1 复跑

| 命令 | 结果 |
|---|---|
| `node --test server/test/acceptance/dev02.test.js` | 17 / 17 |
| `node --test server/test/acceptance/dev02-r1.test.js` | 3 / 3 |
| `node --test test/client/dev02-pets.test.js` | 4 / 4 |
| `npm test` | 72 / 72 |
| `npm run check` | 通过（页面 9 · 文件 36 · 事件绑定 36） |
| `PREVIEW_FILTER=13,14,15,16,17 npm run preview:shoot` | 5 / 5 页 `scrollWidth=375`，末行可达 |

### R1 未测

- **真机 375px 视觉**：本轮为离线预览（WXML/WXSS 转译 HTML + 无头浏览器），非模拟器或真机；`switch` 控件不在预览器模型内，故「社区展示」开关位置在此截图中为空。
- **真实弱网**：反序响应用脚手架控制返回顺序复现，未在真机弱网下复测。
