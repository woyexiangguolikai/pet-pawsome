# deploy/

staging 部署资产。全部是模板与脚本，**不含域名、证书、凭据与任何服务器地址**；安装动作由运维在主机上执行。

| 路径 | 用途 |
|---|---|
| `systemd/pet-pawsome.service` | API 进程，只监听 `127.0.0.1:8787`，变量来自 `/etc/pet-pawsome/staging.env` |
| `systemd/pet-pawsome-worker.service` | 可选独立调度进程，默认不启用（API 自带同节拍扫描） |
| `systemd/pet-pawsome-backup.{service,timer}` | 每日 03:20 备份，失败不覆盖旧备份 |
| `nginx/pet-pawsome.conf.template` | HTTPS 反代模板，三处占位符待替换 |
| `env/staging.env.example` | 无值变量清单 |

## 安装

```bash
# 1) 代码与依赖（只装运行期依赖）
git clone <repo> /srv/pet-pawsome/app && cd /srv/pet-pawsome/app
npm ci --omit=dev

# 2) 目录与账号
useradd --system --home /srv/pet-pawsome --shell /usr/sbin/nologin pet
install -d -o pet -g pet -m 0750 /srv/pet-pawsome/data
install -d -o pet -g pet -m 0750 /backup/pet-pawsome

# 3) 变量（填值后 0600，属主 root，运行账号只读）
install -m 0600 -o root -g pet deploy/env/staging.env.example /etc/pet-pawsome/staging.env
$EDITOR /etc/pet-pawsome/staging.env

# 4) 反代（先替换占位符，再 nginx -t）
sed -e 's#__DOMAIN__#<域名>#g' -e 's#__CERT_FULLCHAIN__#<证书链路径>#g' \
    -e 's#__CERT_KEY__#<私钥路径>#g' deploy/nginx/pet-pawsome.conf.template \
    > /etc/nginx/conf.d/pet-pawsome.conf
nginx -t && systemctl reload nginx

# 5) 起服与定时器
systemctl daemon-reload
systemctl enable --now pet-pawsome.service pet-pawsome-backup.timer
```

## 验证

```bash
systemctl status pet-pawsome --no-pager
node scripts/ops/healthcheck.js                     # 本机探针，非 200 即退出码 1
node scripts/ops/backup.js --dry-run                # 只打印计划，不写盘
systemctl list-timers pet-pawsome-backup.timer      # 下一次触发时间
```

备份与还原的完整步骤、回滚判定见 `docs/RELEASE-staging-runbook.md`；本目录的证据与未测项见 `docs/验收-DEV11.md`。
