# 09 · 部署运维、中国大陆性能调优与测试验收

> **涵盖文件**：[deploy/upload.ps1](../../deploy/upload.ps1) · [deploy/sync-db.ps1](../../deploy/sync-db.ps1) · [deploy/nginx-aif.conf](../../deploy/nginx-aif.conf) · [deploy/nginx-aif-tuning.conf](../../deploy/nginx-aif-tuning.conf) · [deploy/AIF-OPS.md](../../deploy/AIF-OPS.md) · [scripts/check-frontend.mjs](../../scripts/check-frontend.mjs) · [scripts/smoke-test.mjs](../../scripts/smoke-test.mjs) · [scripts/render-test.mjs](../../scripts/render-test.mjs)

---

## 1. 生产环境资产清单（香港 VPS）

| 项目 | 线上配置 |
|---|---|
| 服务器 | `<YOUR_SERVER_IP>`（Ubuntu 24.04 · 4C 4G · 内核 6.8，已启用 **TCP BBR + fq**） |
| 域名与证书 | `https://forum.example.com`（Let's Encrypt，`certbot.timer` 自动续期；80 端口 `forum.example.com` 与 `www.forum.example.com` 均 301 跳转 `https://forum.example.com`） |
| 代码目录 | `/opt/aif`（运行时零 npm 依赖，属主 `www-data:www-data`，不含 `ui-lab`） |
| 持久化数据目录 | `/var/lib/aif/forum.db`（SQLite WAL）与 `/var/lib/aif/r2/`（上传媒体） |
| 应用服务 | `/etc/systemd/system/aif.service`（运行 `/usr/bin/node scripts/local-server.mjs`，环境变量 `NODE_ENV=production`、`ENVIRONMENT=production`、`DATA_DIR=/var/lib/aif`、`HOST=127.0.0.1`、`PORT=8787`、`HTTPS=0`） |
| Nginx 配置 | `/etc/nginx/conf.d/aif-tuning.conf` + `/etc/nginx/sites-available/aif` |
| 自动备份 | 每日 `03:00` cron 备份至 `/var/backups/aif/forum-YYYY-MM-DD.db` 与 `r2-YYYY-MM-DD.tar.gz`；每次执行 `upload.ps1` 发版前亦自动在线 `.backup` 至 `/var/backups/aif/forum-before-deploy-*.db` |
| 本地部署密钥 | `.local/deploy-sync/ssh/forum_deploy_ed25519`（仅存本机，不入库不打包） |

---

## 2. 中国大陆访问性能优化架构

针对中国大陆用户访问香港 VPS 的高 RTT 与晚高峰跨境抖动场景，全链路做了四层优化：

1. **传输层与 TLS**：
   - 内核启用 `net.ipv4.tcp_congestion_control = bbr` 与 `fq` 队列。
   - Nginx 启用 HTTP/2、`tcp_nodelay on`、`keepalive_timeout 65`，并将 `ssl_buffer_size` 从默认 `16k` 下调至 **`4k`**，降低丢包重传下的 TLS 首字节延迟。
   - 上游 Node 连接池：`upstream aif_backend { server 127.0.0.1:8787; keepalive 32; }`，代理透传 `Connection ""` 复用本地回环长连接。
2. **静态资源零拷贝直出与预压缩**：
   - `/vendor/`、`/css/`、`/js/` 由 Nginx 直接从 `/opt/aif/public` 磁盘读取（绕过 Node.js），配合 `open_file_cache` 与 `gzip_static on`。
   - `upload.ps1` 部署阶段在远端自动对 >256B 的 `.js/.css/.svg/.json` 执行 `gzip -9 -n` 预生成 `.gz` 伴生文件（共 61 个），并对齐时间戳。
   - 分级缓存策略（由 `map $arg_v $aif_asset_cc` 驱动）：`/vendor/` 1 年 `immutable`；带 `?v=` 的 CSS/JS 30 天 `immutable`；无参 ES 模块 `max-age=300, stale-while-revalidate=3600`；`/api/media/` 30 天 `immutable`。
3. **前端瘦身与并行启动**：
   - 移除 `<head>` 中约 750 KB（~230 KB gz）阻塞第三方库，改为按需懒加载。
   - 拆离 35+ 经典版/后台模块为动态 `import()`，配合 `<link rel="modulepreload">` 预加载 V5 核心 9 模块。
   - 广场首屏由 3 次串行 API RTT 压减为 1 次并行 RTT。
4. **线上直连实测基准**（2026-11-22，中国大陆直连香港 VPS，HTTP/2）：
   - 首屏请求数：**29 个**（拆包前为 65 个）；首屏总传输（含 15 篇真实帖子与图片）：**399 KB**；TTFB **749 ms**、DCL **1.46 s**、首篇真实帖子可见 **1.88 s**。

---

## 3. 安全防护与限流配置

| 路径 | Nginx 策略 | 说明 |
|---|---|---|
| `^~ /ui-lab` | `return 404` | 生产彻底阻断历史原型页 |
| `= /api/auth/login`、`= /api/auth/register` | `limit_req zone=aif_auth burst=10 nodelay`（`10r/m`，超限 `429`） | 防暴力破解与批量刷号（精确匹配优先级高于 `^~ /api/`） |
| `^~ /api/upload/` | `limit_req zone=aif_upload burst=10 nodelay`（`20r/m`） | 限制上传频率，`client_max_body_size 120m` |
| `^~ /api/` | `limit_req zone=aif_api burst=40 nodelay`（`15r/s`） | 通用接口防护 |
| `^~ /api/media/` | `Content-Security-Policy: default-src 'none'; sandbox` + `nosniff` | 媒体沙箱隔离（`proxy_hide_header` 去重） |
| 全站 `server {}` | `HSTS` + `nosniff` + `SAMEORIGIN` + `Referrer-Policy` | `proxy_hide_header` 对上游去重，确保每个安全头仅输出一次且覆盖 4xx/5xx |

---

## 4. 发版、备份、回滚与数据同步脚本

### 4.1 一键发版（Windows PowerShell）
```powershell
.\deploy\upload.ps1                # 打包(排除 .local/node_modules/docs/archive/ui-lab) → 远端在线备份 DB → 解包并预压缩 .gz → 重启 aif → /api/health 验收
.\deploy\upload.ps1 -PackOnly      # 仅生成 .local\deploy-sync\aif-deploy-latest.tar.gz，不上传
.\deploy\upload.ps1 -SkipRestart   # 上传更新文件但不重启服务
```
*(若修改了 `deploy/nginx-aif*.conf`，需同步至服务器 `/etc/nginx/` 并执行 `nginx -t && systemctl reload nginx`；Windows 读取含中文配置文件上传时建议使用 UTF-8 编码避免 PowerShell 5.1 默认 GBK 乱码。)*

### 4.2 其他辅助脚本（`scripts/`）

| 脚本 | 用途 |
|---|---|
| `scripts/reset-local.mjs` | 重置本地 `.local/forum.db`、`.local/r2` 与 `.wrangler` 本地库 |
| `scripts/sync-remote.mjs` / `deploy/sync-db.ps1` | D1 ↔ 本地 / VPS 数据同步（含同步前自动备份） |
| `scripts/db-merge.mjs` | 本地库向远端 D1 的增量合并工具（只增不删） |
| `scripts/export-d1-to-sqlite.mjs` | 从 Cloudflare D1 导出并构建本地 SQLite 文件 |
| `scripts/backfill-main-members.mjs` | 为历史用户回填主吧成员关系 |
| `scripts/gen-dev-cert.mjs` | 生成本地受信任开发 HTTPS 证书 |
| `scripts/ui-shot.mjs` | 无头浏览器批量渲染截图验收 |

### 4.3 常见回滚操作（VPS）
- **代码回滚**：`/opt/aif.bak` 保存上一次发版完整副本，恢复后 `chown -R www-data:www-data /opt/aif && systemctl restart aif`。
- **数据库回滚**：`systemctl stop aif` → 从 `/var/backups/aif/` 覆盖 `/var/lib/aif/forum.db`（清理 `-wal`/`-shm`）→ `chown www-data:www-data /var/lib/aif/forum.db` → `systemctl start aif`。

---

## 5. 自动化测试验收体系

| 测试命令 | 覆盖范围 | 验收标准 |
|---|---|---|
| `node scripts/check-frontend.mjs` | 扫描全量 47 个前端 ES 模块的 `import`/导出一致性、`index.html` 骨架及 CSS 类名映射 | 退出码 `0`，无缺失导出或断链 |
| `node scripts/smoke-test.mjs` | 独立临时目录拉起服务，覆盖健康检查、注册登录、编号池、主吧/自建吧、发帖评论点赞、禁用 Markdown 保留缩进与切换、经验上限与管理员 ×2、改名审批、公告、关注好友、媒体上传回读、开发者信箱、AI 审核拦截与复核通知、发言背板、后台总览待办统计、账号冻结 | **127 / 127 通过，0 失败** |
| `node scripts/render-test.mjs` | `happy-dom` 无头 DOM 真实启动 `app.js`，验证 V5 默认挂载、全路由渲染、登录后下拉菜单、消息未读角标/红点/标已读、发言背板装扮、发帖禁用 Markdown 预览与纯文本渲染、后台昵称审核红点实时清零、无刷新切换经典版并切回 V5 | **76 / 76 通过，0 页面异常** |

---

## 6. 公测上线核对项

1. **开放自由注册**：线上当前 `beta_mode=1`、`register_open=1`；开放公测注册时在 `/admin` → 「编号 / 邀请码 / 内测」关闭内测模式。
2. **开发者账号口令**：确认 `DEV-0000 ~ DEV-0004` 均已更换为高强度密码。
3. **AI 审核开关**：若计划公测期启用自动审核，在 `/admin` → 「AI 审核」完成连通性测试并确认模型额度。
4. **日常巡检命令**：
   - `systemctl status aif nginx --no-pager`
   - `journalctl -u aif -n 100 --no-pager`
   - `curl -fsS https://forum.example.com/api/health`
   - `ls -lh /var/backups/aif/ | tail -n 10`
