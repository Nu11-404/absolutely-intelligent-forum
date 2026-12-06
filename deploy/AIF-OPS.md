# AIF 自有服务器运维手册（香港 VPS）

> 目标机：`<YOUR_SERVER_IP>`（Ubuntu 24.04 · 4C4G · 29G SSD）
> 域名：`https://forum.example.com`（Let's Encrypt，certbot 自动续期）

## 目录与组件

| 项 | 路径 / 名称 |
|---|---|
| 代码 | `/opt/aif`（约 2 MB，运行时零 npm 依赖） |
| 数据 | `/var/lib/aif`（`forum.db` + `r2/` 上传文件 + `certs/`） |
| 环境变量 | `/etc/systemd/system/aif.service` 内联（`DATA_DIR/PORT/HOST/HTTPS`） |
| 应用进程 | `aif.service` → `node scripts/local-server.mjs`，监听 `127.0.0.1:8787` |
| 反向代理 | nginx（80 → 301 → 443），站点配置 `/etc/nginx/sites-available/aif` |
| 证书 | `/etc/letsencrypt/live/forum.example.com/`，`certbot.timer` 自动续期 |
| 备份 | `/var/backups/aif/forum-YYYY-MM-DD.db` + `r2-YYYY-MM-DD.tar.gz`，每天 03:00 |

## 常用命令

```bash
systemctl status aif --no-pager -l    # 服务状态
systemctl restart aif                 # 重启（不断数据）
systemctl stop aif / start aif        # 停止 / 启动
journalctl -u aif -n 100 --no-pager   # 最近日志
journalctl -u aif -f                  # 实时日志

nginx -t && systemctl reload nginx    # 改完 nginx 配置后
certbot certificates                  # 查看证书与到期时间
curl -s localhost:8787/api/health     # 应用健康检查
```

## 数据库

```bash
sqlite3 /var/lib/aif/forum.db                     # 交互式（.tables / .exit）
sqlite3 /var/lib/aif/forum.db "select count(*) from users;"
sqlite3 /var/lib/aif/forum.db ".backup '/tmp/manual.db'"   # 手工备份（不锁库）
```

> 修改数据库前先 `systemctl stop aif`，改完再启动；只读查询可随时执行。

## 备份与恢复

```bash
crontab -l                                   # 每天 03:00 的备份任务
ls -lh /var/backups/aif/                     # 现有备份
# 恢复（先停服，再覆盖，再起服）
systemctl stop aif
gunzip -c /var/backups/aif/forum-2026-11-08.db.gz > /var/lib/aif/forum.db   # 若为 .gz
chown www-data:www-data /var/lib/aif/forum.db
systemctl start aif && curl -s localhost:8787/api/health
```

## 一键部署（Windows PowerShell）

项目根目录执行以下命令即可打包并发布到自有 VPS（通过 `-Server` 或环境变量 `AIF_DEPLOY_SERVER` 指定主机，自动识别 `/opt/aif` + `aif.service` 与历史 `/opt/forum` + `forum.service`）：

```powershell
# 1) 一键打包、上传、备份旧目录、更新并重启服务 + 健康检查
.\deploy\upload.ps1 -Server <YOUR_SERVER_IP>

# 跳过重启时：
.\deploy\upload.ps1 -Server <YOUR_SERVER_IP> -SkipRestart

# 2) 仅本地打包（不上传、不执行 scp/ssh），输出路径、大小与手动上传指令
.\deploy\upload.ps1 -PackOnly
```

- 每次打包都会生成 `.local\deploy-sync\aif-deploy-latest.tar.gz`（自动排除 `node_modules`、`.local`、`.wrangler`、`.git`、`docs/archive`、`deploy/.DS_Store`）。
- 如需同步线上 D1 数据库到 VPS（自动识别 `/var/lib/aif/forum.db` 或 `/var/lib/forum/forum.db`）：

```powershell
.\deploy\sync-db.ps1 -Server <YOUR_SERVER_IP>
```

## 升级步骤（手动）

```bash
# 1) 本地打包（排除 .local/node_modules）后上传
scp aif-deploy.tar.gz root@<YOUR_SERVER_IP>:/tmp/
ssh root@<YOUR_SERVER_IP>
# 2) 备份数据库
sqlite3 /var/lib/aif/forum.db ".backup '/var/backups/aif/forum-before-upgrade.db'"
# 3) 解包覆盖代码
mkdir -p /opt/aif.new && tar xzf /tmp/aif-deploy.tar.gz -C /opt/aif.new
cp -a /opt/aif.new/. /opt/aif/ && rm -rf /opt/aif.new /tmp/aif-deploy.tar.gz
chown -R www-data:www-data /opt/aif
# 4) 有 db/migrate-*.sql 时先执行
sqlite3 /var/lib/aif/forum.db < /opt/aif/db/migrate-2026-11.sql
# 5) 重启并验证
systemctl restart aif && curl -s localhost:8787/api/health
```

## 回滚

| 场景 | 做法 |
|---|---|
| 代码回滚 | 用上一版 tar 覆盖 `/opt/aif` → `systemctl restart aif` |
| 数据库回滚 | 停服 → 用 `/var/backups/aif/` 里的备份覆盖 → 起服 |
| 换回 Cloudflare | Cloudflare 上恢复 Worker 自定义域并改回 DNS 即可（Caddy 仍保留在机器上，`systemctl enable --now caddy` 即可回到旧入口） |

## 故障排查

| 现象 | 排查 |
|---|---|
| 502 | `systemctl status aif` + `journalctl -u aif -n 50` |
| 登录后掉线 | nginx 是否传了 `X-Forwarded-Proto $scheme` |
| 上传 413 | nginx `client_max_body_size`（现为 120m） |
| 图片 404 | 文件是否在 `/var/lib/aif/r2/`，属主是否 `www-data` |
| 数据丢失 | 确认 `DATA_DIR=/var/lib/aif`（不是 `/opt/aif/.local`） |
