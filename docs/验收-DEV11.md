# 验收记录：DEV11 · Staging 部署资产与备份调度

- 基线：`main` @ `ce7b743b410f39e2bb7fb899dca73329ea3b14b2`（PR #22 合入后，树 `0823033e`）
- 分支：`chore/dev11-staging-assets`
- 范围：只交付部署资产与运维脚本。**未连接任何服务器、未连微信、未改 DNS/安全组、未部署、未采集凭据。**
- 演练环境：Node v22.23.4 · Windows 10.0.26300 x64 · 16 核 · SQLite `node:sqlite` · 合成数据 · 本机回环

---

## 1. 派工单项对照

| 派工要求 | 落点 | 证据 |
|---|---|---|
| systemd unit | `deploy/systemd/pet-pawsome.service`、`-worker.service` | 第 3.1 节；D11-01 |
| 反代 HTTPS 模板，不含证书/密钥 | `deploy/nginx/pet-pawsome.conf.template`（三处占位符） | 第 3.2 节；D11-01 |
| 不含值的 env.example | `deploy/env/staging.env.example`（21 个键全为空值） | D11-02 |
| 健康检查脚本 | `scripts/ops/healthcheck.js` | D11-09；演练 `healthcheck` |
| 备份调度与保留脚本 | `scripts/ops/backup.js` + `pet-pawsome-backup.{service,timer}` | 第 4 节；D11-03/05/06 |
| 按 runbook 约定（`DATA_DIR`、`127.0.0.1:8787`、`SWEEP_INTERVAL_MS`） | unit 的 `EnvironmentFile`、`ReadWritePaths`；nginx `server 127.0.0.1:8787` | D11-01 |
| 临时目录/合成数据演练 | `scripts/ops/dev11-drill.js` | `docs/evidence/dev11-backup-drill.json` |
| 路径检查防误删 | `assertSafeBackupDir`：拒绝数据目录内、包含数据目录、盘根、家目录、仓库根 | D11-07；演练 `unsafePaths` |
| 一致性快照 + uploads | `VACUUM INTO` + `uploads/` + `.address-key` + `manifest.json`/`SHA256SUMS` | D11-03；演练 `backup` |
| 保留期限参数化且默认保守 | `--keep-daily` 默认 14、`--keep-weekly` 默认 8，0/负数直接拒绝 | D11-04/06；演练 `retention` |
| dry-run | `--dry-run` 只打印计划，不建目录、不删任何东西 | D11-06/10；演练 `dryRun` |
| 测试：成功、缺配置、失败不删旧备份、恢复验证 | D11-03、D11-04、D11-05、D11-08 | 第 5 节 |
| 不把凭据/地址/AppID 写进仓库与 issue | 全目录扫描无密钥形态、无真实域名、无 `wx` AppID | D11-01；`.gitignore` 增补 `数智星链.txt` |

## 2. 交付物

| 路径 | 说明 |
|---|---|
| `deploy/systemd/pet-pawsome.service` | API，只监听环回，`ProtectSystem=strict`，仅数据目录可写 |
| `deploy/systemd/pet-pawsome-worker.service` | 可选独立调度，默认不启用（API 自带节拍） |
| `deploy/systemd/pet-pawsome-backup.service` | `oneshot`，`Nice=10`，失败不影响已有备份 |
| `deploy/systemd/pet-pawsome-backup.timer` | 每日 03:20，随机延迟 5 分钟，`Persistent=true` |
| `deploy/nginx/pet-pawsome.conf.template` | 80→301、TLS 1.2/1.3、安全头、`/health` 仅本机 |
| `deploy/env/staging.env.example` | 全空值，注释说明取值与落盘权限 |
| `deploy/README.md` | 五步安装与验证命令 |
| `scripts/ops/backup.js` | 备份 + 清单 + 保留；`--dry-run`、`--json` |
| `scripts/ops/healthcheck.js` | 探针；默认仅环回，非 200 即退出码 1 |
| `scripts/ops/dev11-drill.js` | 六段演练，落证据 JSON |
| `test/deploy/dev11.test.js` | D11-01~10 |

## 3. 资产要点

### 3.1 systemd

- 变量只从 `/etc/pet-pawsome/staging.env`（建议 `0600 root:pet`）读入，**unit 文件里没有任何值**——unit 会进 git，也会被 `systemctl cat` 看到。
- `ProtectSystem=strict` + `ReadWritePaths=/srv/pet-pawsome/data`：应用只写数据目录，代码与系统目录只读。
- `Restart=on-failure` + `RestartSec=5s`；`KillSignal=SIGTERM` 与 `server/index.js` 的优雅关闭对齐（先停 scheduler 再关 server）。
- 备份 unit 单独给 `/backup/pet-pawsome` 写权限，`TimeoutStartSec=15min` 防止大库把 oneshot 拖死。
- timer `Persistent=true`：关机错过的一次开机补跑；备份本身每次生成独立快照，重复执行安全。

### 3.2 nginx

三处占位符：`__DOMAIN__`、`__CERT_FULLCHAIN__`、`__CERT_KEY__`。仓库里没有证书、私钥、真实域名，也没有第二个上游地址（`proxy_pass` 只能是本地 upstream）。`/health` 只允许 `127.0.0.1`/`::1`，避免把库版本、鉴权模式暴露到公网。

### 3.3 环境变量

21 个键，全部空值；`ADDRESS_KEY` 单独一段说明「设置了就不在备份里，必须与备份分开保管」。`OPS_SENSITIVE_ACCESS` 与 `OPS_BOOTSTRAP_*` 的清理时机写在同一段注释里，避免管理员账号长期留在环境文件里。

## 4. 备份与保留

### 4.1 为什么必须 `VACUUM INTO`

库开着 WAL，只拷 `app.db` 会丢掉 `-wal` 里未合并的页。上一单的演练已量化：复制时 WAL 2,504,992 B，副本里 `users`/`pets` 两张表都不存在（丢 3 行）。本单沿用 `VACUUM INTO`，并在快照后立刻校验 `integrity_check`。

### 4.2 这轮补上的一个真实缺口：`.address-key`

地址用 AES-256-GCM 存 `requests.address_sealed`，密钥要么来自 `ADDRESS_KEY`，要么落在 `DATA_DIR/.address-key`。**只备份 SQLite 与 uploads，还原后密钥是新生成的，历史地址全部解不出来。** 上一单的 `backup-restore.js` 没有覆盖这一点。

本单处理：

- 备份时若 `.address-key` 存在，一并复制并按 `0600` 落盘，manifest 记 `source.addressKey=included`；
- 演练加反例：只还原 `app.db` + `uploads`、不还原密钥，`GET /api/requests/:id` 的 `address` 变成空字符串，实例会新生成一把密钥但解不开旧数据；
- 若 staging 选择用 `ADDRESS_KEY` 环境变量，密钥就不在备份里，env 示例与回执都标注为「必须与备份分开保管」。

### 4.3 失败保护

`<name>.partial` 内构建，成功后原子改名。任何一步失败只删自己创建的 partial，**不碰已有备份**。演练用 `BACKUP_ALLOW_FAULT=1 BACKUP_FAULT=after-snapshot` 注入中断：报错 `BACKUP_FAILED`、已有备份仍在、partial 数为 0。

故障开关需要显式 `BACKUP_ALLOW_FAULT=1` 才生效，生产不会误触。

### 4.4 保留策略

- 按天保留最近 `--keep-daily` 天，每天只留最新一份；按周保留最近 `--keep-weekly` 周，每周只留最新一份；两者并集之外删除。
- 默认 14 / 8；`0`、负数、小数一律 `RETENTION_INVALID`（0 会把现有备份删光）。
- 只处理匹配 `^\d{8}T\d{6}(-后缀)?$` 的**直接子目录**；符号链接、普通文件、别的名字一律跳过并在结果里记 `skipped`。
- 删除前再校验一次父目录与名字，任一不符即 `guard-rejected`。

## 5. 测试与演练结果

### 5.1 用例（`test/deploy/dev11.test.js`）

| 用例 | 覆盖 | 结果 |
|---|---|---|
| D11-01 | unit/nginx/env 静态校验；全目录无密钥形态、无 AppID、无私钥 | 通过 |
| D11-02 | env.example 21 个键全空值、关键键齐全、无真实地址 | 通过 |
| D11-03 | 备份成功：快照、manifest、SHA256SUMS、密钥、uploads、行数一致 | 通过 |
| D11-04 | 缺 `DATA_DIR`/`BACKUP_DIR`、目录不存在、无 `app.db`、非法保留期；不写盘、退出码 2 | 通过 |
| D11-05 | 注入故障后旧备份仍在、无 partial、目录数不变 | 通过 |
| D11-06 | 保留策略：纯函数期望值、同天留最新、dry-run 不删、干扰项不动、真实删除 | 通过 |
| D11-07 | 路径检查：数据目录内、包含数据目录、盘根、家目录、仓库根全部拒绝 | 通过 |
| D11-08 | 还原后 `/health`、行数、健康原文、地址原文、图片字节；缺密钥反例 | 通过 |
| D11-09 | 探针：健康 ok、schema 不符失败、端口不可达失败、非环回拒绝 | 通过 |
| D11-10 | CLI：dry-run 不建目录、成功路径退出码 0、JSON 可解析 | 通过 |

### 5.2 演练（`scripts/ops/dev11-drill.js`）

**32 / 32 项通过**，证据 `docs/evidence/dev11-backup-drill.json`（已把绝对路径替换为 `<tmp>`/`<data>`/`<repo>` 占位）。

| 分组 | 结论 |
|---|---|
| seed | 用户、宠物健康、密封地址需求、选人、头像写入成功（200/200/201/200） |
| dry-run | 不创建备份目录；报出地址密钥 `included` |
| backup | 主库 602,112 B、`integrity=ok`、行数与源库一致、SHA256SUMS 全匹配、uploads 1 个文件 |
| failure | `BACKUP_FAILED`、已有备份保留、partial 0 |
| retention | 6 个历史目录中 5 个超期被删、11-20 因处于最近两天保留；`manual-copy`、`notes.txt`、符号链接均未动 |
| restore | `/health` 200、登录态可用、健康原文一致、地址可解密、图片字节一致、行数一致、`integrity=ok` |
| negative | 不还原 `.address-key` 时地址为空（读不出），反例成立 |
| healthcheck | 健康实例 ok、已关端口 `UNREACHABLE`、非环回默认拒绝 |
| 路径安全 | 四类危险目标全部 `UNSAFE_PATH`；`--keep-daily=0` → `RETENTION_INVALID` |

### 5.3 命令与结果

| 命令 | 结果 |
|---|---|
| `node --test test/deploy/dev11.test.js` | **10 / 10** |
| `npm test` | **264 / 264**（基线 254 + 本轮 10） |
| `npm run check` | 通过（页面 19 · 文件 76 · 绑定 137 · 样式 2454 行） |
| `node scripts/ops/dev11-drill.js` | 32 / 32，退出码 0 |
| `node scripts/ops/backup.js`（无配置） | 退出码 2，`CONFIG_MISSING` |

## 6. 未测项

| 项 | 原因 | 责任方 | 解除条件 |
|---|---|---|---|
| `systemd-analyze verify` 与真实启动 | 本机是 Windows，无 systemd | 运维 | 在 staging 主机上 `systemd-analyze verify` 并 `systemctl start` 一次 |
| `nginx -t` 与 TLS 握手 | 本机无 nginx、无证书 | 运维 | 替换占位符后 `nginx -t`，外部 `openssl s_client` 验链 |
| timer 实际触发 | 未部署 | 运维 | `systemctl list-timers` 连续两天有记录 |
| 备份目录跨挂载点、磁盘写满 | 临时目录在同一磁盘 | 运维 | staging 上制造一次磁盘配额不足 |
| 生产数据量下的备份耗时与锁竞争 | 合成库 602 KB | 运维 + 研发 | 导入量级数据后复测，记录耗时与 5xx |
| 上传目录大量文件的备份耗时 | 1 个文件 | 研发 | 造 1 万个小文件后复测 |
| `0600` 权限 | Windows 上 chmod 不改变权限位，测试已按平台跳过 | 运维 | Linux 上 `stat -c %a` 复核 |
| 真实微信与订阅链路 | 无凭据与模板，与前两单一致 | 需求方 + 研发 | 见 `docs/RELEASE-preflight-inventory.md` |
| 留存期限与到期清理 | PRD 10.3 仍【待确认】 | 法务 / 隐私负责人 | 书面意见与保全例外 |

## 7. 上线阻断

1. **未在真实 systemd/nginx 上验证**：unit 与模板只是资产，语法与握手要等 staging 主机。
2. **定时备份未跑过一轮**：`Persistent=true` 的补跑行为、连续两天的保留收敛都只有本地演练。
3. **备份未覆盖真实数据量**：耗时、锁竞争、磁盘配额都未测，不能据此承诺 RPO。
4. **留存期限未签核**：备份会把敏感数据按 14 天/8 周复制多份，没有签核前不应长期保留真实数据。
5. **真实微信链路未通**：与本单无关，但仍是上线的硬阻断。

## 8. 边界

- 未部署、未合并、未发布；未连接任何服务器、未连微信、未改 DNS/安全组。
- 未读取 `数智星链.txt`，未把服务器地址、AppID、凭据写入仓库或 issue。
- 证据里的数据全部为合成值（「鸡肉过敏（合成）」「凤岭南路 12 号（合成）」）。
