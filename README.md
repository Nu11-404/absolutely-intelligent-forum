# Absolutely Intelligent Forum（AIF）

> 原生 HTML / CSS / ES Modules + Cloudflare Workers 架构（通过零依赖 Node 垫片直接运行于自有 VPS，同时兼容 Cloudflare Workers + D1 + R2）。  
> **完整项目文档与各模块接口/实现手册请见：[docs/INDEX.md](./docs/INDEX.md)**。

---

## 核心特性（v1.2.0）

- **双版式界面**：默认 **V5「纸墨专栏 2.0」**（侧滑速览、版块横滑、`Ctrl+K` 全局检索、3D 读者通行证、WebGL 水墨视效开关、手机端紧凑布局与安全区适配），支持页脚一键切换**经典蓝白复古版**。
- **社区核心**：账号与 `DEV-0000~0004` / `SYZ-1001~9999` 编号体系、五大主吧与审批制自建吧、Markdown / KaTeX 公式 / 代码高亮（发帖与编辑均支持勾选**禁用 Markdown** 按纯文本原样保留缩进与换行）、发帖与楼中楼引用评论、`@提及`、个人空间九宫格图片与短视频、互关好友与一对一站内私信、互动与私信实时未读数字/红点、Lv.1~Lv.8 经验引擎。
- **治理与审核**：9 面板开发者后台（内测开关、专属邀请码、用户管控、改名/版块/公告审批、开发者信箱、全区管理员与 5 种全局特殊字体授权、多协议 AI 内容审核与全站重审，待办红点与审批操作实时联动清零）。
- **零外部 CDN 与跨境优化**：第三方前端库 100% 本地内置于 `public/vendor/` 并按需懒加载；香港 VPS 采用 Nginx `gzip_static` 静态直出、`ssl_buffer_size 4k`、TCP BBR 与接口限流。

---

## 快速开始

```powershell
# 本地启动（默认 http://127.0.0.1:8787，首次启动自动建库并写入初始数据）
npm run dev:node

# 仅开 HTTP（跳过 8443 自签 HTTPS 监听）
$env:HTTPS='0'; npm run dev:node

# 重置本地数据库与媒体目录（.local/forum.db & .local/r2）
npm run db:reset
```

本地初始开发者账号：`founder01` ~ `founder05`（`DEV-0000` ~ `DEV-0004`），初始密码 `Init@2026`。

---

## 部署前配置提醒（已脱敏占位符）

> [!IMPORTANT]
> 本开源仓库已对生产环境的服务器地址、域名、Cloudflare 资源 ID 及私钥等敏感配置完成脱敏，相关位置均已替换为占位符。**本地运行 `npm run dev:node` 无需修改即可直接启动**；如需正式部署到自有 VPS 或 Cloudflare，请先按需替换以下配置：

| 位置 | 占位符 / 默认值 | 部署前需替换为 |
|---|---|---|
| [`wrangler.toml`](./wrangler.toml) | `database_id = "YOUR_D1_DATABASE_ID"` | 执行 `npx wrangler d1 create` 生成的真实 D1 ID（仅 Cloudflare Workers 部署需要） |
| [`deploy/nginx-aif.conf`](./deploy/nginx-aif.conf) / [`deploy/provision.sh`](./deploy/provision.sh) | `forum.example.com` | 你自己的站点域名及对应 TLS 证书路径 |
| [`deploy/upload.ps1`](./deploy/upload.ps1) / [`deploy/sync-db.ps1`](./deploy/sync-db.ps1) | `-Server` / `$env:AIF_DEPLOY_SERVER` | 通过 `-Server <YOUR_SERVER_IP>` 参数或设置环境变量 `AIF_DEPLOY_SERVER` 指定目标 VPS，SSH 私钥默认读取 `.local/deploy-sync/ssh/`（已加入 `.gitignore`，不会入库） |
| [`db/seed.sql`](./db/seed.sql) | `founder01` ~ `founder05` / `Init@2026` | 首次上线后请务必登录修改所有创始开发者默认密码 |
| 开发者后台 → AI 审核 | `api_key` 为空（默认关闭） | 如需启用自动内容审核，请在上线后于后台手动填入模型 API Key |

---

## 常用脚本与测试

| 命令 | 说明 |
|---|---|
| `npm run dev:node` | 零依赖 Node 服务器（`node:sqlite` + 磁盘 R2 垫片） |
| `npm run dev` | `wrangler dev`（本地模拟 Cloudflare Workers / D1 / R2） |
| `npm run check` | 前端 51 模块静态依赖与 `index.html` 结构检查 |
| `npm test` | 后端 135 项端到端全链路冒烟测试（`scripts/smoke-test.mjs`） |
| `npm run test:ui` | 前端 88 项 V5 + 经典双主题渲染测试（`scripts/render-test.mjs`） |
| `.\deploy\upload.ps1 -Server <IP>` | 一键打包、在线备份线上库、预压缩 `.gz` 并发布到自有 VPS |

---

## 文档导航

- **[项目交接总索引（docs/INDEX.md）](./docs/INDEX.md)**
  - [01 · 数据库与存储](./docs/modules/01-database-and-schema.md)
  - [02 · 后端内核与双运行时](./docs/modules/02-backend-core.md)
  - [03 · 认证、用户与媒体模块](./docs/modules/03-api-auth-users-media.md)
  - [04 · 版块、帖子、公告与消息模块](./docs/modules/04-api-content-social.md)
  - [05 · 开发者后台与 AI 审核模块](./docs/modules/05-api-admin-moderation.md)
  - [06 · 前端总架构与共享基础层](./docs/modules/06-frontend-architecture.md)
  - [07 · V5「纸墨专栏 2.0」实现](./docs/modules/07-frontend-v5-gazette.md)
  - [08 · 经典蓝白版、弹窗与后台视图](./docs/modules/08-frontend-classic-and-admin.md)
  - [09 · 部署运维、国内性能与测试验收](./docs/modules/09-deploy-ops-testing.md)
- [VPS 运维速查（deploy/AIF-OPS.md）](./deploy/AIF-OPS.md) · [本地内网穿透（docs/TUNNEL.md）](./docs/TUNNEL.md)

---

## 开源协议

本项目基于 [MIT License](./LICENSE) 开源。
