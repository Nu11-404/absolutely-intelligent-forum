# 03 · 后端接口与实现（认证、用户、空间动态与媒体上传）

> **涵盖文件**：[src/routes/auth.js](../../src/routes/auth.js) · [src/routes/users.js](../../src/routes/users.js)  
> **路由前缀**：`/api/auth` · `/api/users` · `/api/upload` · `/api/media`

---

## 1. 认证模块（`src/routes/auth.js`，base: `/api/auth`）

### 1.1 接口清单

| 方法 | 路径 | 鉴权 | 请求体 | 成功响应 `data` |
|---|---|---|---|---|
| `GET` | `/api/auth/config` | 访客 | — | `{ beta_mode, register_open, site_name, site_subtitle }` |
| `POST` | `/api/auth/register` | 访客 | `{ enroll_year, class_name, real_name, username, contact, password, invite_code?, nickname? }` | `{ user }` + `Set-Cookie: syz_session`（201） |
| `POST` | `/api/auth/login` | 访客 | `{ account, password }` | `{ user }` + `Set-Cookie: syz_session`（200） |
| `POST` | `/api/auth/logout` | 任意 | — | `{ loggedOut: true }` + 清除 Cookie（幂等） |
| `GET` | `/api/auth/me` | 任意 | — | `{ user: User \| null }`（未登录返回 **200**，不返回 401） |
| `POST` | `/api/auth/password` | 成员 | `{ old_password, new_password }` | `{ changed: true }` |

### 1.2 核心实现细节与安全约束
- **注册校验与规范化**：
  - `enroll_year`：2000~2100 整数；`class_name`：自动规范化班级格式（如「高二(3)班」→「3班」）；`real_name`：1~20 字且注册后不可改；`username`：3~20 位 `[A-Za-z0-9_]`；`contact`：合法邮箱或 11 位手机号；`password`：8~64 位且同时含字母与数字。
  - 若 `system_settings.register_open === '0'` → `403 REGISTER_CLOSED`；若 `beta_mode === '1'` → `invite_code` 必填并绑定邀请码对应的 `target_code_number`，否则调用 `allocateNextNumber` 从 `SYZ-1001` 分配。
  - 注册成功后自动将该用户加入全部已批准主吧（`board_type='main'`）、刷新 `member_count`、写入 `password_meta`、核销邀请码并签发会话 Cookie。
- **三合一登录**：`account` 支持**用户名 / 联系方式 / 编号（`SYZ-1001` 或纯数字）**三选一匹配；账号冻结返回 `403 ACCOUNT_FROZEN`。
- **改密踢出其他会话**：`POST /api/auth/password` 在 `db.batch()` 内原子更新 `users.password_hash`、`password_meta.updated_at`，并执行 `DELETE FROM sessions WHERE user_id = ? AND token <> ?`，**保留当前设备登录态的同时立即踢出其他所有旧会话**。
- **Cookie `Secure` 判定**：`cookieOptions(url, request)` 同时检查 `url.protocol === 'https:'` 与反代头 `x-forwarded-proto === 'https'`，确保经 Nginx 反代至本地 HTTP 时仍正确下发 `Secure` Cookie。

---

## 2. 用户中心与社交关系（`src/routes/users.js`，base: `/api/users`）

### 2.1 接口清单

| 方法 | 路径 | 鉴权 | 入参 / 请求体 | 成功响应 `data` |
|---|---|---|---|---|
| `GET` | `/api/users/online` | 访客 | — | `{ online, total }`（近 5 分钟活跃登录数 / 全站注册总数） |
| `GET` | `/api/users/search?q=` | 成员 | 查询串 `q` | `{ users: User[] }`（支持纯数字/前缀编号/昵称/用户名，最多 20 条） |
| `GET` | `/api/users/me/summary` | 成员 | — | `{ user, expToday, boards, following, followingCount, followerCount, friendCount, unreadMailbox, postCount }` |
| `PATCH` | `/api/users/me/profile` | 成员 | `{ bio?, bg_image_url?, welcome_text?, avatar_url? }` | `{ user }` |
| `POST` | `/api/users/me/nickname-request` | 成员 | `{ new_nickname }` | `{ applied, request, user? }` |
| `GET` | `/api/users/me/nickname-requests` | 成员 | — | `{ items: Request[] }` |
| `POST` | `/api/users/me/wear-title` | 成员 | `{ wear: boolean }` | `{ user }` |
| `POST` | `/api/users/me/checkin` | 成员 | — | `ExpResult`（见模块 02 经验引擎） |
| `GET` | `/api/users/me/following` | 成员 | — | `{ users: User[] }` |
| `GET` | `/api/users/me/followers` | 成员 | — | `{ users: User[] }` |
| `GET` | `/api/users/me/friends` | 成员 | — | `{ users: User[] }`（双向关注交集） |
| `POST` | `/api/users/me/moments` | 成员 | `{ text_content?, photos?: string[], video_url?, video_duration? }` | `{ moment }`（201） |
| `DELETE` | `/api/users/me/moments/:id` | 成员(本人) | — | `{ deleted: true }` |
| `GET` | `/api/users/me/stickers` | 成员 | — | `{ items: Sticker[], maxCount }`（本人自定义/收藏表情包列表） |
| `POST` | `/api/users/me/stickers` | 成员 | `{ url, name? }` | `{ sticker, existed }`（一键收藏已有表情到个人表情包，自动去重） |
| `DELETE` | `/api/users/me/stickers/:id` | 成员(本人) | — | `{ deleted: true }` |
| `GET` | `/api/users/:code` | 访客 | 路径 `:code`（`SYZ-1001`/`DEV-0000`/`1001`） | `{ user, stats: { postCount, followerCount, followingCount, friendCount, isFollowing, isFollowedBy, isFriend, isSelf } }` |
| `GET` | `/api/users/:code/posts` | 访客 | `?page&pageSize` | 分页帖子列表（自动过滤查看者无权访问的私有自建吧帖子） |
| `GET` | `/api/users/:code/moments` | 成员（访客 401） | `?page&pageSize` | 分页空间动态列表 |
| `POST` | `/api/users/:code/follow` | 成员 | — | `{ following: true, isFriend }` |
| `DELETE` | `/api/users/:code/follow` | 成员 | — | `{ following: false, isFriend: false }` |

### 2.2 核心实现细节
- **路由顺序保护**：`/api/users/me`、`/api/users/search`、`/api/users/online` 均优先于通配路由 `/api/users/:code` 匹配。
- **改名分级策略**：
  - `developer` 与 `admin` 提交 `nickname-request` 时**立即生效**（`applied: true`）；普通 `member` 进入 `pending` 审核队列（若已锁定 `nickname_locked=1` 返回 `403 NICKNAME_LOCKED`，已有待审申请返回 `409 REQUEST_PENDING`）。
  - 接入 AI 审核 `reviewContent(env, db, { targetType: 'nickname', ... })`，风险命中时按 `auto_block` 策略进入待审或拦截。
- **安全媒体 URL 校验（`assertSafeMediaUrl`）**：`patchProfile`（`avatar_url`、`bg_image_url`）与 `createMoment`（`photos`、`video_url`）仅允许 `/api/media/...`（且不含 `..`）或 `http(s)://...`，拦截 `javascript:` / `data:` / `//...` 注入。

---

## 3. 媒体上传与安全分发（`src/routes/users.js`，base: `/api/upload`、`/api/media`）

### 3.1 接口清单

| 方法 | 路径 | 鉴权 | 表单字段 | 体积与类型限制 | 响应 `data` |
|---|---|---|---|---|---|
| `POST` | `/api/upload/photo` | 成员 | `file` | ≤ 1 MB；严格光栅白名单 | `{ key, url, size }` |
| `POST` | `/api/upload/avatar` | 成员 | `file` | ≤ 1 MB；严格光栅白名单（同步更新 `users.avatar_url`） | `{ key, url, size }` |
| `POST` | `/api/upload/sticker` | 成员 | `file` + `name?` | ≤ 1 MB；光栅图片含动图 GIF（存入 `stickers/<uid>/` 并入库 `user_stickers`） | `{ sticker, url, size }`（201） |
| `POST` | `/api/upload/video` | 成员 | `file` + `duration` | ≤ 100 MB 且 `duration ≤ 60`；视频白名单 | `{ key, url, size, duration }` |
| `GET/HEAD` | `/api/media/:key` | 访客 | — | 支持 `Range: bytes=a-b` 返回 `206` | 二进制流 |

### 3.2 媒体安全与沙箱机制
1. **上传白名单**：
   - 图片允许 MIME：`image/jpeg`、`image/png`、`image/webp`、`image/gif`、`image/avif`，扩展名：`jpg/jpeg/png/webp/gif/avif`；`image/svg+xml` / `.svg` 等格式会返回 `400`。
   - 视频允许 MIME：`video/mp4`、`video/webm`、`video/quicktime`，扩展名：`mp4/webm/mov`。
2. **输出沙箱隔离（`serveMedia`）**：
   - 响应头附带：
     - `Content-Security-Policy: default-src 'none'; sandbox`
     - `X-Content-Type-Options: nosniff`
     - `Cache-Control: public, max-age=31536000, immutable`
     - `Accept-Ranges: bytes`
   - 若历史存储中存在非白名单 MIME，会降级为 `application/octet-stream` 并附加 `Content-Disposition: attachment`。
3. **前端配合压缩**：照片与头像在浏览器端由 `public/js/utils/media.js`（Canvas 压缩）与 `avatarCropper.js` 压缩至 1 MB 以内后再上传。
