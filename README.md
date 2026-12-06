# 宠爪日常 · 南宁宠物生活服务小程序

同城宠物互助的信息撮合小程序：宠物档案、图文社区、遛狗/喂食需求发布与接单、本单会话、
履约与评价。**不做支付、担保交易和轨迹追踪**。

- 业务依据：`南宁宠物生活服务小程序_PRD.md`
- 交互原型（已冻结，只读参照）：`output/prototype/index.html`、`output/prototype/验收索引.md`
- 开发任务：GitHub Issues #1–#10，执行协议见 `WorkBuddy-开发执行单.md`

## 目录结构

```
miniprogram/            原生微信小程序（无第三方框架）
  pages/                首页 / 社区 / 服务 / 我的 / 登录 / 编辑资料 / 设置 / 宠物档案
  components/nav-bar/   二级页导航栏
  custom-tab-bar/       自定义四 Tab（图标用视图绘制，不依赖位图）
  utils/                请求封装、会话与登录、格式化、受管图片上传
  config.js             接口地址与版本
server/                 Node.js API（零外部依赖：node:http + node:sqlite）
  src/                  路由、鉴权、校验、微信登录、运营后台、图片受管上传（uploads.js）
  test/                 接口测试（node:test）
ops/                    运营控制台（原生 JS，无构建，由 API 同源提供 /ops）
test/client/            小程序页面逻辑测试（自建 wx / Page 桩）
scripts/                小程序静态校验、离线布局预览、运维脚本（ops/）
deploy/                 staging 部署资产：systemd unit、nginx 模板、无值 env 示例
docs/                   验收记录、布局截图、性能、脱敏与备份演练报告
output/prototype/       冻结的原型（只读，不参与构建）
```

## 本地运行

环境：Node.js ≥ 22.5（用到内置 `node:sqlite`）。

服务端与校验脚本**零第三方依赖**，克隆后无需 `npm install`：

```bash
npm run dev          # 启动 API，默认 http://127.0.0.1:8787
npm run worker       # 只跑后台扫描（提醒到点、订单时限、内容重试），不监听端口
```

服务端环境变量：

| 变量 | 必填 | 说明 |
|---|---|---|
| `WX_APPID` / `WX_SECRET` | 真实登录必填 | 小程序 `code2session` 凭据，**不入库、不提交** |
| `AUTH_MODE` | 否 | `wx`（默认）或 `mock` |
| `ALLOW_MOCK_AUTH` | 用 mock 时必填 | 必须为 `1`；且 `NODE_ENV=production` 时进程拒绝启动 |
| `PORT` / `HOST` | 否 | 默认 `8787` / `127.0.0.1` |
| `DATA_DIR` | 否 | SQLite 与头像目录，默认 `server/data`（已 gitignore） |
| `SWEEP_INTERVAL_MS` | 否 | 后台扫描节拍，默认 `60000`；低于 1000 按 1000 处理。详见 `docs/运维-提醒调度.md` |
| `OPS_BOOTSTRAP_LOGIN` / `OPS_BOOTSTRAP_PASSWORD` / `OPS_BOOTSTRAP_NAME` | 否 | 首次启动且无运营账号时创建的管理员；建过一次即不再生效 |
| `OPS_SENSITIVE_ACCESS` | 否 | `1`/`true` 才开放健康摘要、订单详细地址调阅。默认关闭，未开启时调阅返回 `OPS_NOT_OPEN` |
| `MODERATION_MODE` | 否 | `local`（默认，本地四类规则）或 `wechat`（`msgSecCheck`/`imgSecCheck`，需上面的凭据） |
| `LOG_LEVEL` / `ALERT_FILE` / `ALERT_WEBHOOK_URL` | 否 | JSONL 日志级别、告警落盘路径（默认 `DATA_DIR/logs/alerts.jsonl`）与 webhook。口径见 `docs/验收-DEV10-内容安全与日志.md` |
| `UPLOAD_MAX_IMAGE_MB` | 否 | 社区图片单张上限，默认 `10`，上限 20。wechat 模式另有 1MB 机审上限 |
| `UPLOAD_ORPHAN_TTL_HOURS` | 否 | 未被帖子引用的图片保留时长，默认 `24`，上限 168。口径见 `docs/验收-DEV12.md` |

本地没有小程序凭据时：

```bash
AUTH_MODE=mock ALLOW_MOCK_AUTH=1 npm run dev
```

此时 `POST /api/auth/login` 用 `code` 派生稳定的 openid，仅用于开发者工具联调。
`AUTH_MODE=wx` 且未配置凭据时，登录接口返回 `503 WX_NOT_CONFIGURED` 并说明缺哪两个变量。

### 运营后台

运营用独立 Web 控制台，与小程序共用同一个 API 进程，不占小程序页面、不进小程序包：

```bash
DATA_DIR=.tmp/ops AUTH_MODE=mock ALLOW_MOCK_AUTH=1 \
OPS_BOOTSTRAP_LOGIN=linke OPS_BOOTSTRAP_PASSWORD='换成你的密码' OPS_BOOTSTRAP_NAME=林可 \
OPS_SENSITIVE_ACCESS=1 npm run dev
# 打开 http://127.0.0.1:8787/ops
```

- 引导账号只在运营表为空时创建一次；之后加人走 `createStaffAccount`（管理员可查账号列表与角色）。
- 未开 `OPS_SENSITIVE_ACCESS` 时，健康摘要与详细地址调阅一律拒绝，其余功能不受影响。
- 健康资料只在履约争议/异常单里按「本单订单 + 本单宠物」调阅，且只返回过敏史；举报与评价申诉即使已认领也不可查。
- 处置后当事人只看到结论与处理人，看不到举报人；每次调阅（含拒绝）都进审计。
- 验收口径见 `docs/验收-DEV09.md`。

### 埋点（#10）

关键埋点由服务端落库（`analytics_events`），事件名与属性走白名单，值级兜底脱敏：

- 通用字段从请求头取短枚举：`x-page-id`、`x-source`、`x-app-version`、`x-device-os`、`x-city-code`、`x-anon-id`，非法或超长留空。
- 不记录私信正文、举报/申诉说明、健康原文、详细地址、openid；业务对象只记类型与 ID。
- 运营只读查询：`GET /api/ops/analytics/summary?days=7`、`GET /api/ops/analytics/events?name=...`（非运营 403）。
- 事件清单与未接项见 `docs/验收-DEV10.md` 第 4.1 节。

### 打开小程序

1. 微信开发者工具 → 导入项目 → 选择 `miniprogram/` 目录。
2. 需要一个可用的 AppID 或测试号（`project.config.json` 的 `appid` 留空，导入时选择）。
3. 本地接口是 http，需在「详情 → 本地设置」勾选**不校验合法域名**；真机联调须换成已备案 https 域名。

接口地址在 `miniprogram/config.js` 的 `apiBase`。

## 校验与测试

```bash
npm run check        # 小程序静态校验：页面/TabBar 完整性、事件绑定、组件引用、宽度约束
npm test             # 全量自动化测试（接口验收 + 页面逻辑）
npm run verify       # check + test
npm run preview:shoot  # 375px 离线布局预览 + 截图 + 横向溢出检查
node scripts/bench/dev10-bench.js      # 接口性能基准（p50/p95/p99，默认 200 次/场景，并发 10）
node scripts/audit/dev10-redaction.js  # 脱敏自检：日志/审计/事件表的哨兵值扫描
node scripts/preflight/backup-restore.js  # 备份/还原演练：合成数据、临时目录、10 项校验
node scripts/preflight/inventory.js       # 适配器与配置盘点：实现缺失与配置缺失分开记
node scripts/ops/backup.js --dry-run      # 备份计划：只打印，不写盘
node scripts/ops/healthcheck.js           # 健康探针：默认只探环回，非 200 即退出码 1
node scripts/ops/dev11-drill.js           # 备份/保留/失败保护/还原演练（合成数据）
node --test server/test/acceptance/dev12.test.js  # 社区图片受管上传与机审闭环（19 项）
```

390px 预览：`PREVIEW_WIDTH=390 PREVIEW_SUFFIX=-390 PREVIEW_REPORT=layout-report-dev10-390.json node scripts/preview/shoot.js`。

`scripts/preview/` 是**离线布局预览**：把 WXML/WXSS 转译成 HTML 渲染，用于在没有 AppID、
无法启动模拟器时检查排版与溢出。它不执行页面逻辑，**不能替代开发者工具或真机验收**。

## 发布预检

- 运行手册（备份、还原、冒烟、回滚）：`docs/RELEASE-staging-runbook.md`
- 适配器与配置盘点（实现缺失 vs 配置缺失）：`docs/RELEASE-preflight-inventory.md`
- 证据：`docs/evidence/release-preflight-backup-restore.json`、`release-preflight-inventory.json`

本地演练只证明「同一套代码在合成数据上可备份、可还原、可校验」，不代表 staging 已部署。

## 部署资产

`deploy/` 是可审阅的部署资产，不含域名、证书、凭据与服务器地址：

- `systemd/`：API、可选 worker、备份 oneshot 与每日 timer；变量只从 `/etc/pet-pawsome/staging.env` 读入
- `nginx/`：HTTPS 反代模板，三处占位符待运维替换
- `env/staging.env.example`：21 个键全空值
- 安装与验证步骤见 `deploy/README.md`；备份、还原、回滚口径见 `docs/RELEASE-staging-runbook.md`
- 验收与未测项见 `docs/验收-DEV11.md`

备份必须用 `VACUUM INTO` 做一致性快照，并连同 `uploads/` 与 `DATA_DIR/.address-key` 一起备份——
少了地址密钥，还原后历史地址全部解不出来。

## 已实现（#1）

- 四 Tab 外壳（自定义 TabBar，选中态与页面同步）
- 微信登录：`wx.login` → `code2session` → 服务端会话 token；失败/拒绝不产生任何写入
- 游客发起写操作 → 登录页 → 拒绝原路返回 / 授权后回到原入口并继续原动作
- 个人资料：昵称（2–20 字）、简介（≤60 字）、头像上传（PNG/JPG/WebP ≤2MB）
- 设置：账号信息、清除缓存、退出登录（服务端撤销会话）
- 宠物档案：读取接口与空态页（数据模型与授权在 #2 实现）

## 约定

- 不做支付、担保、轨迹定位；不采集通讯录、位置、手机号。
- 演示身份与模拟权限只能存在于开发态，且必须显式开关；生产路径只接受真实微信登录。
- 文案中的「建设中/逐步开放」均对应尚未实现的 issue，不伪造入口。
