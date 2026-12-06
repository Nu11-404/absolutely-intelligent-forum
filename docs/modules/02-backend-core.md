# 02 · 后端内核、中间件、核心工具与双运行时垫片

> **涵盖文件**：[src/index.js](../../src/index.js) · [src/middleware/auth.js](../../src/middleware/auth.js) · [src/middleware/cors.js](../../src/middleware/cors.js) · [src/utils/response.js](../../src/utils/response.js) · [src/utils/idGenerator.js](../../src/utils/idGenerator.js) · [src/utils/expEngine.js](../../src/utils/expEngine.js) · [scripts/lib/shims.mjs](../../scripts/lib/shims.mjs) · [scripts/local-server.mjs](../../scripts/local-server.mjs) · [server/prod.mjs](../../server/prod.mjs)

---

## 1. 总入口与请求生命周期（`src/index.js`）

`export default { async fetch(request, env, workerCtx) }` 按以下严格顺序处理每个请求：

1. **OPTIONS 预检**：直接返回 `preflightResponse(request)`（`204 No Content`）。
2. **健康检查**：`GET /api/health` 直接返回 `ok({ status: 'ok', service: 'jssyxzx-forum', environment: env.ENVIRONMENT || 'development', time })`。
3. **最长前缀路由匹配**（`ROUTE_TABLE` 按前缀长度降序排序）：
   | 前缀 `base` | 路由模块 |
   |---|---|
   | `/api/announcements` | `src/routes/announcements.js` |
   | `/api/notifications` | `src/routes/notifications.js` |
   | `/api/moderation` | `src/routes/moderation.js` |
   | `/api/messages` | `src/routes/notifications.js` |
   | `/api/mailbox` | `src/routes/mailbox.js` |
   | `/api/boards` | `src/routes/boards.js` |
   | `/api/upload` | `src/routes/users.js` |
   | `/api/admin` | `src/routes/admin.js` |
   | `/api/media` | `src/routes/users.js` |
   | `/api/posts` | `src/routes/posts.js` |
   | `/api/users` | `src/routes/users.js` |
   | `/api/auth` | `src/routes/auth.js` |
   - 未命中上述前缀且以 `/api/` 开头 → `404 NOT_FOUND`。
   - 其他路径 → `serveStatic(request, env, url)`：尝试命中 `public/` 文件；非扩展名路径自动回退 `/index.html` 支持 SPA History 路由。
4. **过期会话节流清理**：每 **10 分钟**（`SESSION_PURGE_INTERVAL_MS = 600000`）异步执行一次 `purgeExpiredSessions(env.DB)`，避免每次 API 请求触发 SQLite 写锁。
5. **会话解析与冻结拦截**：调用 `resolveUser(request, env)`；若账号 `status === 'frozen'` 且路径不以 `/api/auth` 开头，直接返回 `403 ACCOUNT_FROZEN`。
6. **构造上下文 `ctx` 并分发**：
   ```js
   ctx = { db: env.DB, env, user, pathname, base, waitUntil }
   // 路由模块统一契约：handle(request, env, ctx, path, url) => Promise<Response | null>
   ```
7. **统一异常捕获与响应收尾**：捕获 `HttpError` 返回标准错误 JSON；未知异常打印堆栈并返回 `500 INTERNAL_ERROR`；所有响应均经 `finalizeResponse(request, response)` 补齐 CORS 与安全响应头。

---

## 2. 认证、权限与用户序列化（`src/middleware/auth.js`）

### 2.1 密码哈希与会话
- **密码算法**：WebCrypto `PBKDF2-SHA256`，100,000 次迭代，16 字节随机盐，256 位输出，存储格式：`pbkdf2$sha256$100000$<salt_b64url>$<hash_b64url>`，校验采用恒定时间异或比较防时序攻击。
- **会话承载**：Cookie 名 `SESSION_COOKIE = 'syz_session'`（同时兼容 `Authorization: Bearer <token>`），32 字节随机 base64url Token，有效期 `SESSION_TTL_DAYS = 30`，属性：`Path=/; HttpOnly; SameSite=Lax; Max-Age=2592000`（HTTPS 自动附加 `Secure`）。
- **在线心跳**：`resolveUser` 命中有效会话后调用 `touchPresence(db, userId)`，带 **60 秒 SQL 条件节流**（仅 `last_seen_at < datetime('now', '-60 seconds')` 时写入）；`countOnlineUsers` 统计近 `5` 分钟（`ONLINE_WINDOW_MINUTES = 5`）活跃登录用户数。

### 2.2 角色与守卫函数
- 角色层级：`developer`（创始团队，自动绕过所有角色检查） > `admin`（全区管理员） > `member`（普通成员） > `null`（访客）。
- 导出守卫：`requireUser(user)`、`requireRole(user, roles, msg)`、`requireDeveloper(user, msg)`、`isDeveloper / isAdmin / isMember / isFrozen`。

### 2.3 用户序列化隐私边界
- `serializeUser(row, viewer, extras)`：
  - 等级 `level` 与 `progress` 一律由 `levelProgress(row.exp)` **实时计算**（避免历史 `level` 字段不同步）。
  - 仅当查看者为**本人或开发者**时返回：`enroll_year`、`class_name`、`contact`、`nickname_locked`、`last_checkin_date`。
  - 仅当查看者为**开发者**时返回：`real_name`。
- `serializeUserAdmin(row, extras)`：专供 `/api/admin/*` 使用，包含 `real_name` 等后台字段。

---

## 3. 跨域与安全响应头（`src/middleware/cors.js`）

- **严格同源白名单（`isAllowedOrigin`）**：
  - 放行 `http(s)://localhost` 与 `http(s)://127.0.0.1`（本地分离调试）。
  - 生产环境仅放行**严格同源**请求（协议优先读取反代 `X-Forwarded-Proto`，主机名匹配 `Host`），杜绝任意外部 `Origin` 携带凭据反射。
- **统一安全头（`securityHeaders`）**：
  - `x-content-type-options: nosniff`
  - `x-frame-options: SAMEORIGIN`
  - `referrer-policy: strict-origin-when-cross-origin`
  - `permissions-policy: geolocation=(), microphone=(), camera=()`
  - `vary: Origin`

---

## 4. 统一响应与参数工具（`src/utils/response.js`）

- **响应结构**：
  - 成功：`ok(data)`（200）、`created(data)`（201）、`paginated(items, { page, pageSize, total })`（200，返回 `{ items, page, pageSize, total, totalPages }`）、`noContent()`（204）。
  - 失败：抛出 `badRequest(400)` / `unauthorized(401)` / `forbidden(403)` / `notFound(404)` / `conflict(409)` / `tooManyRequests(429)` → 由 `index.js` 转为 `{ success: false, error: { message, code, details? } }`。
  - 所有 JSON 响应默认 `cache-control: no-store`。
- **入参解析**：`readJson(req)`（强制 JSON 对象）、`readForm(req)`、`parsePagination(url, { defaultPageSize=20, maxPageSize=50 })`、`queryString`、`queryInt`、`queryBool`、`requireString`。

---

## 5. 编号生成器与专属邀请码（`src/utils/idGenerator.js`）

| 导出函数 | 行为 |
|---|---|
| `normalizeCodeNumber(input)` | 将 `'1001'` / `'#1001'` / `'SYZ-1001'` / `'DEV-0000'` 规范化为 4 位数字串 `'1001'` / `'0000'` |
| `normalizeFullCode(input)` / `formatUserCode(prefix, num)` | 格式化完整编号（默认前缀 `SYZ`） |
| `checkCodeNumber(db, number)` | 查重，返回 `{ number, occupied, user? }` |
| `allocateNextNumber(db)` | 从 `1001` 递增寻找首个未被 `users` 占用且未被未核销 `invite_codes` 锁定的编号 |
| `createInviteCode(db, number, devId)` | 生成 `SYZ-INV-<4位号>-<4位随机码>`（同编号已有未用邀请码则幂等复用） |
| `resolveInviteCode(db, rawCode)` | 校验邀请码存在且未核销（无效 404 `INVITE_INVALID`，已用 409 `INVITE_USED`） |

---

## 6. 经验与等级引擎（`src/utils/expEngine.js`）

- **等级门槛（累计 EXP，Lv.1 ~ Lv.8）**：
  `LEVEL_GATES = [200, 400, 800, 1600, 3200, 6400, 12800]`
  - `0~199 → Lv.1`，`200~399 → Lv.2`，…，`6400~12799 → Lv.7`，`≥12800 → Lv.8` 且触发 `isInfinite: true`（「满级 ∞」光环）。
- **每日行为基准与上限**（按东八区 `todayDateString(8)` 跨天；**`admin` 角色单次与上限均 ×2**，`developer` 与 `member` 为 ×1）：
  | `actionType` | 成员单次 | 成员日上限 | 管理员单次 / 日上限 | 去重策略 |
  |---|---:|---:|---|---|
  | `checkin`（签到） | +10 | 10 | +20 / 20 | 每日 1 次 |
  | `comment`（评论） | +5 | 15 | +10 / 30 | 每日计前 3 次 |
  | `like`（点赞） | +3 | 15 | +6 / 30 | **同一帖子永久仅计 1 次**（`uniqueSource: true`，取消重赞不重复发放） |
  | `post`（发帖） | +15 | 30 | +30 / 60 | 每日计前 2 次 |
  | `admin_grant`（奖励） | 10~50 | 不限 | — | `grantBonusExp` 原子写流水并更新 `users.exp/level` |
- **事务一致性**：`grantDailyExp` 与 `grantBonusExp` 均通过 `db.batch([...])` 在单事务内同时写 `exp_logs` 与更新 `users.exp/level`。

---

## 7. 双运行时垫片与 Node 启动入口

- **`scripts/lib/shims.mjs`**：
  - `D1DatabaseShim` / `D1Statement`：基于 Node 24 内置 `node:sqlite`（`DatabaseSync`），开启 WAL 模式；`batch()` 在同步 `BEGIN...COMMIT` 事务内执行（防止异步微任务交错触发嵌套事务报错），并正确回填 `SELECT/WITH/PRAGMA` 的 `results`。
  - `R2BucketShim`：磁盘对象存储 + `.meta.json`，支持 `Range` 字节区间读取（已修复正则 `/^bytes=(\d*)-(\d*)$/`，正常返回 `206 Partial Content`）。
  - `AssetsShim`：映射 `public/` 静态目录，带路径穿越校验。
  - `createLocalEnv`：`ENVIRONMENT` 自动读取 `process.env.ENVIRONMENT || (process.env.NODE_ENV === 'production' ? 'production' : 'development')`。
- **`scripts/local-server.mjs`**（当前 VPS `aif.service` 实际运行入口）：
  - 支持环境变量 `DATA_DIR`（线上 `/var/lib/aif`）、`PORT`（`8787`）、`HOST`（线上 `127.0.0.1`）、`HTTPS`（线上 `0`，本地默认 `1` 开 `8443` 自签证书）、`NODE_ENV=production`（生产模式自动静默开发账号/初始密码提示）。
- **`server/prod.mjs`**（备选独立入口）：配合历史 `deploy/forum.service` 使用，额外提供 `/healthz`、静态 ETag/304 与慢请求日志；当前香港 VPS 已由 Nginx 直接负责静态直出、gzip_static、限流与 TLS，故直接运行 `scripts/local-server.mjs`。
