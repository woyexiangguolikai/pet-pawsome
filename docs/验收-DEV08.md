# DEV08 验收记录 · 内容安全、用户举报与隐私控制

- Issue：[#8](https://github.com/woyexiangguolikai/pet-pawsome/issues/8)
- 分支：`feat/dev08-content-safety`（自 `main` @ `3d9d9f6` 切出）
- 依据：《DEV08 产品裁定》Q1–Q9 + 六个补充边界；验收索引 `output/prototype/验收索引.md`（T05 / T09 / T13）
- 记录时间：2026-12-04
- 性质：**实现已提交、用例已执行**；未合并、未发布

## 一、交付范围

| 层 | 内容 |
|---|---|
| 服务端 | `server/src/safety.js`：检测流水线（超时隔离 + 1/5/30 重试 + 版本去重）、举报去重与证据、拉黑与能力判定、禁言/封禁、注销回执、资料合规闸门 |
| 数据表 | `content_items` `moderation_jobs` `reports` `blocks` `sanctions` `ops_members` `safety_orders` `safety_tickets` `profile_versions` `account_deletions` |
| 调度 | `server/index.js` 每 30s 唤醒 `sweep()`，按 `next_at` 决定是否到期重试 |
| 小程序 | `pages/report`（原因必选、说明 ≤300、证据 ≤3、去重回执） |
| 未包含 | 会话消息投递（#5）、运营后台页面与数据删除执行（#9）、社区信息流与赞/藏（#3） |

## 二、执行方式

```bash
node --test server/test/acceptance/dev08.test.js   # 17 / 17
npm test                                           # 65 / 65
npm run check                                      # 页面 9 · 文件 36 · 事件绑定 27
```

虚构数据：小满（发布者）、阿柚（被举报方）、老周（第三方）、运营小李。每个用例独立临时库，注入固定时钟（周一 16:00 起）以复现 24h 连续判定。

**时间参数按比例压缩（仅测试值）**：检测超时 10s → 50ms；重试 1/5/30 分钟 → 100/500/3000ms。生产默认值见 `server/src/config.js`（10000ms / 60000·300000·1800000ms），未在真实时钟下跑满 30 分钟。

## 三、D08-01～17 结果

| 编号 | 用例 | 结果 | 证据（`server/test/acceptance/dev08.test.js`） |
|---|---|---|---|
| D08-01 | 合规图文发布 | 通过 | 201、`status=published`、`publishedAt` 有值、`label` 为空 |
| D08-02 | 站外引流拦截 | 通过 | 422 `MODERATION_BLOCKED`、`reason=站外引流`、`appeal=true`、响应无阈值/规则字段 |
| D08-03 | 图片命中整帖不发布、标注序号、替换后复检 | 通过 | 422 `隐私泄露`、`imageIndex=2`、`label=第2张：隐私泄露`；库里图片仍 2 张（不静默删图）；替换后重新调用检测 1 次并发布 |
| D08-04 | 超时隔离、仅作者可见、版本去重 | 通过 | 201 `pending`；作者可见 `isolated`；他人 404；任务 `attempts=1` 且有 `next_at`；编辑后仅新版本发布，旧任务被清 |
| D08-05 | 四次超时转不可用、停止重试、无到时放行 | 通过 | `attempts=4`、`state=exhausted`、`next_at=null`；作者见「检测暂不可用，未发布」，`canRetry/canDelete=true`；+24h 仍不可见 |
| D08-06 | 评论只拦本条 | 通过 | 违规评论 422；可见评论数 1；父帖仍 `published` |
| D08-07 | 昵称违规保存失败、保留旧版本 | 通过 | 422 `MODERATION_BLOCKED`、`effectiveNickname=小满`；库内旧值未变；旧值亦被处置时回系统默认「宠爪用户…」 |
| D08-08 | 未结跨 24h 不新建、可补证 | 通过 | 25h 后再报 `deduped=true`、同 `reportId`、`allowEvidence=true`；补证 `safetyAlert=true`；举报总数仍 1 |
| D08-09 | 已结 24h 连续判定 | 通过 | 周一 16:00 建、17:00 结；周二 15:59 `deduped`+`canRequestReview`；16:00 新建成功，总数 2 |
| D08-10 | 被举报人不可见 | 通过 | 403「无法查看该举报」；响应不含说明、证据文件名、举报人标识；未分派运营 403；分派后 200 |
| D08-11 | 拉黑后不能申请、未中选申请停止、解除不恢复 | 通过 | `stoppedApplications=1`；申请行 `stopped`；`apply/newSession=false`；解除后 `restoredApplications=0` 且仍 `stopped` |
| D08-12 | 拉黑期间内容互不可见、不能新建会话 | 通过 | 对方读帖 404；`newSession/freeText=false`；拉黑关系落库 |
| D08-13 | 履约中互黑 | 通过 | `freeText/images/newAddress=false`；`presetPhrases/structuredOps/requestCancel=true`；地址卡与健康卡 `false`；非只读 |
| D08-14 | 解除拉黑不恢复授权、终态只读 | 通过 | 解除后 `healthCard` 仍 false、停展时间保留；自由文本恢复；终态 `readOnly=true`，举报/申诉仍可用 |
| D08-15 | 注销回执≠删除 | 通过 | 202 回执：`sessionsRevoked≥1`、`profileHidden`、`newBusinessBlocked`、未结举报 1 条与受限入口；旧 token 立即 401；账号数据仍在 |
| D08-16 | 禁言与封禁效果 | 通过 | 禁言：`communityPost/freeText=false`、`structuredOps=true`；封禁：生成 1 张安全工单 `notice=暂停交接`、`structuredOps=false`、举报/申诉可用；订单仍 `confirmed`（不自动完成、不推定违约） |
| D08-17 | 举报原图权限与参数边界 | 通过 | 缺原因/说明 301 字/证据 4 张均 400 且字段定位；被举报人 403 且无图链；未分派 403；分派后可见 3 张 |

**合计：17 / 17 通过，0 失败。**

## 四、未测与边界（不计入通过）

| 项 | 原因 | 影响 | 下一步 |
|---|---|---|---|
| 真实内容安全服务联调 | 本单检测为**可注入适配器**，默认本地规则引擎；未调用微信内容安全接口（需真实凭据与正式环境） | 流水线/状态机已验，检测准确率与真实接口超时未验 | 接入时只替换适配器，不改流水线；需单独联调 |
| 30 分钟重试的真实时钟 | 测试压缩为 3s | 调度语义已验（按 `next_at`），真实长时运行未验 | 预发环境观察一轮 |
| 会话消息未检测不投递 | 会话属 #5 | 本单只提供 `POST /api/content` 闸门 | #5 接入时复用 |
| 运营后台、数据删除执行、审计查询 | 属 #9 | 用户侧状态已验，后台未验 | #9 接入 |
| 赞/藏关系在拉黑期间「不清除但不可见」 | 点赞收藏属 #3 | 本单保证内容不可见与不可建会话 | #3 接入后补 |
| 注销时撤销照护授权 | 需 #2 的 `care_grants` 表；本分支未合并 #2，代码按表存在即执行，测试中不伪造计数 | 合并后自动生效 | #2 合入后补一条联动断言 |
| 拉黑使申请停止参与选择 | 申请数据属 #2；本分支以同构临时表验证联动（`request_apps`） | 生产路径代码已就位 | #2 合入后回归 |
| 数据留存期限 | 待法务签核（PRD 10.3）；测试用可配置短期限，非生产默认值 | 生产数据采集不启用 | 法务书面确认 |

## 五、处置口径实现要点

- **隔离不是屏蔽**：`pending` / `unavailable` 只对作者可见，对外 404；不写入前台信息流。
- **结果不确定不放行**：只有 `verdict=pass` 才 `published`；命中即 `blocked`；超时/异常走隔离与重试。
- **版本去重**：任务绑定 `content_version`，编辑后旧任务结果丢弃，旧版本永不发布。
- **举报去重键**为「举报人 + 目标类型 + 目标 ID」，与原因无关；未结单不限时长只许补证。
- **双向可见性**：拉黑任一方，双方内容互不可见；解除拉黑恢复可见与自由文本，但不恢复已停展的卡与被停止的申请。
- **注销回执与删除分离**：回执立即撤销会话、隐藏主页、禁新业务；删除/匿名化由 #9 按签核后的分类表执行。

## 六、遗留

1. 检测适配器默认本地规则，仅覆盖五类原因的最小样例；上线前需接真实服务并补准确率评估。
2. `safety_orders` 为会话/订单状态的最小镜像，会话与订单主数据归 #5/#4；合并后应改为读取主表。
3. 运营身份用 `ops_members` 表表达，未接入统一角色体系；#9 落地后替换。
