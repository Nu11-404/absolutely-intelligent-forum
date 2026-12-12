# Absolutely Intelligent Forum（AIF）· 项目交接总索引（INDEX）

> **版本**：`v1.2.0`（公测就绪版）  
> **部署形态**：自有 VPS（Nginx + Node 22+ SQLite）或 Cloudflare Workers + D1 + R2

本仓库采用**零框架、零构建、零外部 CDN**的原生架构：后端遵循 Cloudflare Workers / D1 / R2 标准接口，并通过内置零依赖 Node 垫片（`node:sqlite` + 磁盘存储）直接运行于香港 VPS；前端采用原生 ES Modules，支持 **V5「纸墨专栏 2.0」（默认）** 与 **经典蓝白复古版** 双主题无刷新切换。

---

## 1. 分模块交接文档导航

所有模块按业务域与技术分层拆分为独立文档，接手开发或排查问题时按需跳转即可：

| 分区 | 文档 | 涵盖范围（接口 + 实现） |
|---|---|---|
| **数据层** | [01 · 数据库与存储](./modules/01-database-and-schema.md) | 22 张表结构、索引设计、幂等迁移（`migrate-2026-11.sql`）、Seed 创始账号与编号池、R2/磁盘媒体路径规范 |
| **后端核心** | [02 · 后端内核与双运行时](./modules/02-backend-core.md) | `src/index.js` 路由分发与异常拦截、`auth.js` 会话/PBKDF2/在线心跳、`cors.js` 严格同源与安全头、`response.js`、`idGenerator.js`、`expEngine.js`、`shims.mjs` / `local-server.mjs` / `prod.mjs` |
| **后端 API（用户）** | [03 · 认证、用户与媒体模块](./modules/03-api-auth-users-media.md) | `/api/auth/*`、`/api/users/*`、`/api/upload/*`、`/api/media/*`（上传白名单、防 SVG XSS 沙箱、Range 206、改密踢旧会话） |
| **后端 API（社区）** | [04 · 版块、帖子、公告与消息模块](./modules/04-api-content-social.md) | `/api/boards/*`、`/api/posts/*`、`/api/announcements/*`、`/api/notifications/*`、`/api/messages/*`、`/api/mailbox/*` |
| **后端 API（治理）** | [05 · 开发者后台与 AI 审核模块](./modules/05-api-admin-moderation.md) | `/api/admin/*`、`/api/moderation/*` 及 `src/services/moderation.js`（注入预安检、多模态/多协议适配、Fail-Open 铁律与全站重审） |
| **前端架构** | [06 · 前端总架构与共享基础层](./modules/06-frontend-architecture.md) | `index.html`、`state.js` 双主题、`app.js` 启动与桥接、`router.js` 动态拆包、`api/client.js`、`vendorLoader.js` 按需懒加载、`markdown/media/dom` 工具 |
| **前端 V5** | [07 · V5「纸墨专栏 2.0」实现](./modules/07-frontend-v5-gazette.md) | `gazetteApp.js`（6 大视图 + 侧滑抽屉 + 并行单 RTT 首屏 + 未读红点体系）、`graphicsEngine.js`（WebGL 水墨/粒子/节流）、`v5-gazette.css`（响应式与手机端布局优化） |
| **前端经典/后台** | [08 · 经典蓝白版、弹窗与后台视图](./modules/08-frontend-classic-and-admin.md) | `components/*`（弹窗内核、发帖/私信/头像裁剪）、`views/*`（经典视图与被 V5 复用的 `devAdminView.js` 9 面板体系） |
| **运维与验收** | [09 · 部署运维、国内性能与测试验收](./modules/09-deploy-ops-testing.md) | 香港 VPS 架构、Nginx `gzip_static`/限流/`ssl_buffer_size 4k`、systemd、自动备份与回滚、`upload.ps1`、`smoke/render/check` 验收体系与公测清单 |

### 配套参考
- [本地内网穿透参考（TUNNEL.md）](./TUNNEL.md)
- [VPS 日常运维速查（deploy/AIF-OPS.md）](../deploy/AIF-OPS.md)

---

## 2. 系统总体架构

```text
用户浏览器（中国大陆 / 移动 & 桌面）
  │  HTTPS (HTTP/2 + TLS 1.2/1.3, ssl_buffer_size 4k, TCP BBR+fq)
  ▼
Nginx 反向代理（/etc/nginx/sites-available/aif）
  ├─ /ui-lab/*            ──► 直接 404 拦截
  ├─ /vendor/*            ──► 磁盘直出 /opt/aif/public（gzip_static + 1年 immutable）
  ├─ /css/*, /js/*        ──► 磁盘直出 /opt/aif/public（gzip_static + ?v= 30天 / 无参 5分+SWR）
  ├─ /api/media/*         ──► 反代 + CSP sandbox + nosniff + 30天 immutable
  ├─ /api/auth/login|reg  ──► 限流 10r/m（burst=10）──► upstream aif_backend (keepalive 32)
  ├─ /api/upload/*        ──► 限流 20r/m（burst=10）──► upstream aif_backend
  └─ /api/*, / (SPA)      ──► 限流 15r/s（burst=40）──► upstream aif_backend (127.0.0.1:8787)
                                                            │
                                                            ▼
Node.js 应用进程（systemd aif.service · scripts/local-server.mjs）
  ├─ scripts/lib/shims.mjs  ──► D1DatabaseShim(node:sqlite) / R2BucketShim(磁盘) / AssetsShim
  └─ src/index.js           ──► 与 Cloudflare Workers 共用同一套 fetch(req, env, ctx) 源码
        ├─ middleware/      ──► cors.js（严格同源 + 安全头）、auth.js（syz_session + 心跳）
        ├─ routes/ (9 模块) ──► auth / users / boards / posts / announcements /
        │                       notifications / mailbox / admin / moderation
        ├─ services/        ──► moderation.js（外部 AI 审核调用，Fail-Open）
        └─ utils/           ──► response.js / idGenerator.js / expEngine.js
                                    │
                                    ▼
                        持久化目录 /var/lib/aif/
                          ├─ forum.db      (SQLite WAL 模式，每日 03:00 + 发版前自动 .backup)
                          └─ r2/           (avatars/ · photos/ · videos/)
```

---

## 3. 工作区目录总图

```text
Absolutely Intelligent Forum--Argon Powered/
├─ package.json                   # 脚本入口与开发期依赖（运行时零依赖）
├─ wrangler.toml                  # Cloudflare Workers / D1 / R2 可选部署配置
├─ README.md                      # 仓库简介与快速入口
├─ db/
│  ├─ schema.sql                  # 22 张表 + 全量索引（幂等 IF NOT EXISTS）
│  ├─ seed.sql                    # 5 创始开发者 + 5 主吧 + 首条公告（幂等）
│  └─ migrate-2026-11.sql         # 历史增量迁移脚本
├─ src/                           # 后端核心源码（Workers / Node 双运行时共用）
│  ├─ index.js                    # 总入口与 12 条前缀路由表
│  ├─ middleware/{auth,cors}.js
│  ├─ utils/{response,idGenerator,expEngine}.js
│  ├─ services/moderation.js
│  └─ routes/{auth,users,boards,posts,announcements,notifications,mailbox,admin,moderation}.js
├─ public/                        # 生产静态资源（100% 本地，零外部 CDN）
│  ├─ index.html                  # SPA 外壳 + 首屏主题初始化 + modulepreload
│  ├─ css/{variables,layout,components,animations,v5-gazette}.css
│  ├─ vendor/{marked,dompurify,easymde,katex,highlight,font-awesome}/
│  └─ js/
│     ├─ app.js, state.js
│     ├─ api/client.js
│     ├─ utils/{dom,markdown,media,router,vendorLoader}.js
│     ├─ v5/{gazetteApp,graphicsEngine}.js
│     ├─ components/ (10 个基础/经典/共享弹窗组件)
│     └─ views/ (25 个经典视图与开发者后台 9 面板)
├─ scripts/                       # 运行时垫片、测试与数据运维脚本
│  ├─ local-server.mjs            # 生产 & 本地 Node 入口（HTTP :8787 / 可选 HTTPS :8443）
│  ├─ lib/{shims,media,browser}.mjs
│  ├─ check-frontend.mjs          # 静态依赖与 HTML/CSS 契约检查
│  ├─ smoke-test.mjs              # 后端 127 项全链路冒烟测试
│  ├─ render-test.mjs             # 前端 happy-dom 76 项双主题渲染测试
│  └─ {reset-local,sync-remote,db-merge,export-d1-to-sqlite,backfill-main-members,gen-dev-cert,ui-shot}.mjs
├─ server/prod.mjs                # 备选独立生产入口（配合 deploy/forum.service）
├─ deploy/                        # 香港 VPS 部署与 Nginx/systemd 配置
│  ├─ upload.ps1                  # Windows 一键打包、备份、预压缩 .gz、发版脚本
│  ├─ sync-db.ps1                 # D1 → VPS 数据库同步脚本
│  ├─ nginx-aif-tuning.conf       # /etc/nginx/conf.d/aif-tuning.conf（upstream/map/限流）
│  ├─ nginx-aif.conf              # /etc/nginx/sites-available/aif（站点反代与静态直出）
│  ├─ AIF-OPS.md                  # VPS 运维速查手册
│  └─ {backup.sh,healthcheck.sh,provision.sh,forum.service}
├─ docs/                          # 本文档体系（INDEX.md + modules/01~09）
└─ .local/                        # 本地运行态（不入版本库、不打包上传）
   ├─ forum.db, r2/, certs/       # 本地开发数据与自签证书
   └─ deploy-sync/ssh/            # VPS 部署私钥（仅保留在本机）
```

---

## 4. 新接手 5 分钟上手清单

### 本地启动
```powershell
npm run dev:node                  # 启动 http://127.0.0.1:8787（首次自动建库+写初始数据）
$env:HTTPS='0'; npm run dev:node  # 仅开 HTTP（跳过 8443 自签证书）
npm run db:reset                  # 清空并重建本地 .local/forum.db 与 .local/r2
```
- 本地默认创始账号：`founder01` ~ `founder05`（编号 `DEV-0000` ~ `DEV-0004`），初始密码 `Init@2026`。

### 回归测试命令
```powershell
node scripts/check-frontend.mjs   # 47 个 JS 模块依赖与 index.html 结构检查
node scripts/smoke-test.mjs       # 127 项后端全链路冒烟测试（使用独立临时库，不影响 .local/forum.db）
node scripts/render-test.mjs      # 76 项前端 V5 + 经典双主题 + 未读红点与禁用 MD 渲染测试
```

### 一键部署到线上香港 VPS
```powershell
.\deploy\upload.ps1               # 打包(排除 .local/archive/ui-lab) → 在线备份线上库 → 预压缩 .gz → 重启 aif → 健康检查
```

---

## 5. 全站核心设计与现状说明

1. **生产数据目录分离**：线上数据存放在 `/var/lib/aif/forum.db` 与 `/var/lib/aif/r2/`，与应用代码目录 `/opt/aif` 隔离。`upload.ps1` 只更新代码并在发版前自动执行一次 SQLite 在线 `.backup`。
2. **公测注册开关现状**：当前线上库 `system_settings` 为 `beta_mode=1`、`register_open=1`。需要开放自由注册时，在 `/admin` → 「编号 / 邀请码 / 内测」页面切换内测开关即可生效。
3. **响应与鉴权约定**：
   - API 响应统一由 `src/utils/response.js` 构造（`{ success: true, data }` / `{ success: false, error: { message, code } }`）。
   - 会话 Cookie 名为 `syz_session`（HttpOnly + SameSite=Lax + HTTPS 下 Secure），入口 `src/index.js` 完成解析后经 `ctx.user` 透传给各路由。
   - 用户对外字段通过 `serializeUser(row, viewer)` 输出，`real_name` 仅向开发者返回，`password_hash`、`api_key` 等敏感字段不对外暴露。
4. **双主题共存与资源本地化**：
   - V5「纸墨专栏 2.0」（`html[data-ui-theme="gazette"] #v5-root`）与经典版共享后端 API、路由路径和 `devAdminView.js` 后台，`render-test.mjs` 会同时覆盖两套主题的切换与渲染。
   - 全站第三方前端库均内置于 `public/vendor/`，不依赖外部 CDN，重型库由 `vendorLoader.js` 按需加载。
5. **静态资源版本与缓存**：Nginx 对带 `?v=` 参数的 CSS/JS 启用 30 天 `immutable` 缓存；更新 `public/css/*.css` 或 `public/js/app.js` 后，递增 `public/index.html` 中的 `?v=...` 参数即可刷新客户端缓存。
