# 发布预检：Staging 运行手册

本手册用于把当前代码放到 staging 并验证「可启动、可备份、可还原、可回滚」。**本次只做了本地演练，没有连远端、没有部署、没有提审、没有采集凭据。**

- 基线：`main` @ `1a467697b9bcb7b1060ec90141cb2a8d92f1ea08`（PR #21 合入后的树 `67c6e698`）
- 演练证据：`docs/evidence/release-preflight-backup-restore.json`
- 配置盘点：`docs/evidence/release-preflight-inventory.json`

---

## 1. 环境与变量

| 变量 | staging 取值 | 说明 |
|---|---|---|
| `NODE_ENV` | `production` | 防止 mock 登录被误开 |
| `AUTH_MODE` | `wx` | `mock` 只允许开发态，启动即拦截 |
| `WX_APPID` / `WX_SECRET` | 由运维注入 | 不进仓库、不进日志、不贴 issue |
| `WX_TEMPLATE_HEALTH` / `_ORDER` / `_REVIEW` | 三个已通过审核的模板 ID | 缺一个就只发站内消息 |
| `DATA_DIR` | `/srv/pet-pawsome/data` | SQLite 与 `uploads/` 都在这下面 |
| `HOST` / `PORT` | `127.0.0.1` / `8787` | 对外由反代终止 TLS |
| `OPS_BOOTSTRAP_LOGIN` / `_PASSWORD` / `_NAME` | 仅首次启动 | 建完管理员立即清空 |
| `OPS_SENSITIVE_ACCESS` | `0`，签核后才置 `1` | 关闭时健康调阅一律 `OPS_NOT_OPEN` |
| `SWEEP_INTERVAL_MS` | `60000` | 提醒、订单时限、异常单扫描节拍，下限 1 秒 |

`DATA_DIR` 权限只给运行账号；备份目录与数据目录分开挂载。

## 2. 发布前检查

```bash
node scripts/preflight/inventory.js        # 适配器与配置盘点，输出 JSON
npm test                                   # 当前 254/254
npm run check                              # 页面/绑定/宽度约束
```

盘点结果里 `gapType=implementation` 的项，配了凭据也不会变好；`gapType=configuration` 的项才是「有代码、缺参数」。两类必须分开销项。

## 3. 备份

**必须做一致性快照，不能只拷 `app.db`。** 库开着 WAL，只拷主库会丢掉还在 `-wal` 里的页——本地演练里这样拷出来连表都没有（丢失 3 行、`tablesInCopy=[]`）。

```bash
TS=$(date +%Y%m%dT%H%M%S)
OUT=/backup/pet-pawsome/$TS
mkdir -p "$OUT"

# 1) 一致性快照（推荐；目标文件必须不存在）
sqlite3 "$DATA_DIR/app.db" "VACUUM INTO '$OUT/app.db'"

# 2) 上传文件（头像、帖子图）
tar -C "$DATA_DIR" -czf "$OUT/uploads.tgz" uploads

# 2b) 地址密钥（存在时必须一并备份；权限保持 0600）
[ -f "$DATA_DIR/.address-key" ] && install -m 0600 "$DATA_DIR/.address-key" "$OUT/.address-key"

# 3) 清单与校验
sha256sum "$OUT/app.db" "$OUT/uploads.tgz" $( [ -f "$OUT/.address-key" ] && echo "$OUT/.address-key" ) > "$OUT/SHA256SUMS"
sqlite3 "$OUT/app.db" "PRAGMA integrity_check; PRAGMA user_version;"
```

没有 `sqlite3` 时用 Node 等价：

```bash
node -e "const{DatabaseSync}=require('node:sqlite');const db=new DatabaseSync(process.argv[1]);db.exec(\"VACUUM INTO '\"+process.argv[2]+\"'\");db.close()" "$DATA_DIR/app.db" "$OUT/app.db"
```

地址加密密钥：未设置 `ADDRESS_KEY` 时，密钥在 `$DATA_DIR/.address-key`（0600）。它**必须**与库和 uploads 一起备份——
少了它，还原后 `requests.address_sealed` 全部解不开，接口返回空地址。若用环境变量提供密钥，则该变量不在备份里，
要单独保管。

保留建议：每日一份、保留 14 天、每周一份异地保留 8 周；备份文件只给运维读。恢复演练每月一次，用本手册第 6 节的清单。

**脚本版本（推荐）**：`node scripts/ops/backup.js` 一次完成快照、uploads、地址密钥、manifest 与保留清理，支持
`--dry-run` 与 `--json`；由 `pet-pawsome-backup.timer` 每日触发。参数、路径检查与失败保护见 `deploy/README.md`
与 `docs/验收-DEV11.md`。上面的手工命令只在脚本不可用时使用。

## 4. 还原

```bash
systemctl stop pet-pawsome            # 先停，避免一边写一边换库
mv "$DATA_DIR" "$DATA_DIR.failed.$TS"  # 保留现场，不要直接覆盖
mkdir -p "$DATA_DIR"

cp "$OUT/app.db" "$DATA_DIR/app.db"
tar -C "$DATA_DIR" -xzf "$OUT/uploads.tgz"
# 地址密钥：与备份同批还原，权限 0600；缺了它历史地址读不出来
install -m 0600 -o pet -g pet "$OUT/.address-key" "$DATA_DIR/.address-key"

chown -R pet:pawsome "$DATA_DIR"
systemctl start pet-pawsome
```

还原后实例启动会切 WAL 并刷新库头，**主库文件哈希与备份不同是预期的**；判定以行数、`integrity_check`、逐文件 sha256 为准。

## 5. 冒烟与验收

| 检查 | 通过标准 |
|---|---|
| `GET /health` | 200，`ok=true`，`schemaVersion=1` |
| 关键表行数 | 与备份清单一致（用户、宠物、健康、需求、订单、会话、内容、事件） |
| 会话可用 | 用备份前的 token 访问 `/api/me`、`/api/pets`、`/api/orders/:id/session` 均 200 |
| 健康原文 | `GET /api/pets/:id/health` 返回备份前的值 |
| 图片可读 | `GET /uploads/<name>` 200，字节 sha256 与清单一致 |
| 完整性 | `PRAGMA integrity_check=ok`、`PRAGMA foreign_key_check` 为空 |
| 扫描任务 | 起服后一个 `SWEEP_INTERVAL_MS` 内无异常日志，`/health` 仍 200 |

本地演练 10 项全部通过，数字见第 7 节。

## 6. 回滚

触发条件（任一）：`/health` 非 200、行数不一致、健康原文或图片读不出、`integrity_check` 非 ok、起服 5 分钟内 5xx 明显上升。

```bash
systemctl stop pet-pawsome
mv "$DATA_DIR" "$DATA_DIR.rollback.$TS"
mv "$DATA_DIR.failed.$TS" "$DATA_DIR"   # 换回发布前的数据目录（代码回滚时）
# 若数据也需回退，改用最近一次备份按第 4 节还原
git checkout <上一版提交> && npm ci --omit=dev && systemctl start pet-pawsome
```

两条边界：

1. **只回滚代码**：数据目录原样保留，写入不丢。
2. **连数据一起回滚**：备份之后的写入会丢，必须先确认没有需要保留的工单、消息与评价，并在回滚记录里写明丢失区间。

回滚完成后重跑第 5 节清单，把结果贴到发布记录，不靠口头确认。

## 7. 本地演练结果

`node scripts/preflight/backup-restore.js`（合成数据，临时目录，不触网）：

| 项 | 结果 |
|---|---|
| 备份 | `VACUUM INTO` + uploads 复制 + manifest，约 19 ms，主库 602,112 B，上传 1 个文件 |
| 反例（只拷 app.db） | 丢失 3 行，副本里 `users`/`pets` 表都不存在（复制时 WAL 2,504,992 B） |
| 还原 | 复制到全新临时目录并冷启动，约 6 ms |
| 校验 | 10/10 通过：`/health`、资料、宠物、健康原文、订单状态、会话消息、头像哈希、行数、完整性、上传文件数 |
| 清理 | 临时目录删除；Windows 偶发句柄占用只告警，不影响结论 |

## 8. 未覆盖

- 真实 HTTPS、域名、证书与反代配置（部署层，本单不做）
- 定时备份任务、异地副本、保留周期（运维配置）
- 生产数据量下的备份耗时与锁竞争（本机为空库级数据）
- 真实微信登录与订阅收件（见盘点文档，属配置与证据缺口）
