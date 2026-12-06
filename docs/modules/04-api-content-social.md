# 04 · 后端接口与实现（版块、帖子、公告、消息私信与开发者信箱）

> **涵盖文件**：[src/routes/boards.js](../../src/routes/boards.js) · [src/routes/posts.js](../../src/routes/posts.js) · [src/routes/announcements.js](../../src/routes/announcements.js) · [src/routes/notifications.js](../../src/routes/notifications.js) · [src/routes/mailbox.js](../../src/routes/mailbox.js)

---

## 1. 版块与自建吧模块（`src/routes/boards.js`，base: `/api/boards`）

### 1.1 接口清单

| 方法 | 路径 | 鉴权 | 入参 / 请求体 | 响应 `data` |
|---|---|---|---|---|
| `GET` | `/api/boards` | 访客 | — | `{ main, custom, joinedIds, myJoinRequestIds, myPending, manageableIds }` |
| `POST` | `/api/boards` | 成员 | `{ name, description }` | `{ board }`（201，初始 `status='pending'`；`member` 限建 1 个，`admin/developer` 不限） |
| `GET` | `/api/boards/pending` | 开发者 | — | `{ items: Board[] }` |
| `GET` | `/api/boards/:id` | 访客 | — | `{ board, members(前24), isMember, isBoardAdmin, canManage, joinState, pendingJoinCount }`（登录态自动更新 `board_reads` 水位） |
| `DELETE` | `/api/boards/:id` | 开发者 | — | `{ dissolved: true, board_id, removed_members, removed_posts }`（解散自建吧；主吧返回 400 `MAIN_BOARD_PROTECTED`） |
| `POST` | `/api/boards/:id/read` | 成员 | — | `{ read: true, board_id }`（手动清零版块新帖未读） |
| `POST` | `/api/boards/:id/join` | 成员 | — | `{ joined, state: 'member'\|'pending', member_count }` |
| `DELETE` | `/api/boards/:id/join` | 成员 | — | 撤回待审入吧申请（若已是成员则退出） |
| `POST` | `/api/boards/:id/leave` | 成员 | — | `{ joined: false, state: 'none', member_count }` |
| `GET` | `/api/boards/:id/members` | 访客 | `?page&pageSize` | 分页成员列表（私有自建吧受可见性校验） |
| `GET` | `/api/boards/:id/join-requests` | 创建者/管理员/开发者 | — | `{ items: [{ id, user, created_at }] }` |
| `POST` | `/api/boards/:id/join-requests/:reqId` | 创建者/管理员/开发者 | `{ action: 'approve'\|'reject' }` | `{ request, member_count }` |
| `POST` | `/api/boards/:id/approve` | 开发者 | `{ reason? }` | `{ board }`（审批通过并确保创建者入表） |
| `POST` | `/api/boards/:id/reject` | 开发者 | `{ reason? }` | `{ board }` |

### 1.2 权限与隐私规则
- **主吧 vs 自建吧可见性**：主吧（`board_type='main'`）全站公开；自建吧（`board_type='custom'`）为**私密圈子**，仅成员、创建者、全区管理员与开发者可浏览吧内帖子；非成员拉取版块帖子返回 `403 BOARD_PRIVATE`，且全站帖子流自动过滤未加入的自建吧。
- **入吧审批制**：普通成员加入自建吧写入 `board_join_requests`（`state='pending'`），由创建者/管理员/开发者审批；主吧及创建者/管理员/开发者直接加入。
- **管理权限演进**：旧「单分区管理员」已统一演进为**全区管理员**（`users.role === 'admin' || 'developer'` 对任意版块具备管理权）。

---

## 2. 帖子、评论、点赞与奖励（`src/routes/posts.js`，base: `/api/posts`）

### 2.1 接口清单

| 方法 | 路径 | 鉴权 | 入参 / 请求体 | 响应 `data` |
|---|---|---|---|---|
| `GET` | `/api/posts` | 访客 | `?board_id&author&q&has_image&essence&pinned&sort(latest\|hot)&page&pageSize` | 分页 `PostSummary[]` |
| `POST` | `/api/posts` | 成员 | `{ board_id, title, content, disable_markdown?, images?, mentions?, font_style? }` | `{ post, exp, moderation }`（201，结算 `post` 经验；`post.disable_markdown` 为布尔值） |
| `GET` | `/api/posts/:id` | 访客(私有吧需权限) | — | `{ post, comments(时间正序平铺+quote内联), canManage, canEdit, canDelete, canGrantExp }` |
| `PATCH` | `/api/posts/:id` | 作者/管理员/开发者 | `{ title?, content?, disable_markdown?, images?, mentions?, font_style? }` | `{ post, moderation }` |
| `DELETE` | `/api/posts/:id` | 作者/管理员/开发者 | — | `{ deleted: true }`（软删除） |
| `POST` | `/api/posts/:id/like` | 成员 | — | `{ liked: true, like_count, exp }`（重复点赞 `409`） |
| `DELETE` | `/api/posts/:id/like` | 成员 | — | `{ liked: false, like_count }` |
| `POST` | `/api/posts/:id/comments` | 成员 | `{ content, quote_comment_id?, mentioned_users? }` | `{ comment, exp }`（201，结算 `comment` 经验） |
| `DELETE` | `/api/posts/:id/comments/:cid` | 评论作者/管理员/开发者 | — | `{ deleted: true }`（软删除并扣减 `comment_count`） |
| `POST` | `/api/posts/:id/pin` | 管理员/开发者 | `{ value?: boolean }` | `{ is_pinned }`（未传则取反） |
| `POST` | `/api/posts/:id/essence` | 管理员/开发者 | `{ value?: boolean }` | `{ is_essence }`（未传则取反） |
| `POST` | `/api/posts/:id/grant-exp` | 管理员/开发者 | `{ amount(10~50), remark? }` | `ExpResult`（向帖主发放奖励经验） |

### 2.2 关键业务实现
- **特殊版块发帖限制**：`精华` 吧自动汇总全站 `is_essence = 1` 的帖子，普通成员禁止直接发往「精华」；`更新日志` 吧仅 `developer` 可发帖。
- **多维筛选**：`author` 支持编号（`SYZ-1001`）、纯数字 ID、昵称或用户名；`sort=hot` 按 `like_count` / `comment_count` 热度排序（置顶帖优先）。
- **图片与字体安全校验**：`sanitizeImages()` 严格过滤非 `/api/media/` 与非 `http(s)://` 链接；`font_style` 仅当作者 `users.special_font_style` 匹配该样式时才落库，防止伪造特殊字体。
- **可选禁用 Markdown（纯文本排版）**：发帖与编辑均支持传入 `disable_markdown: true`（落库 `posts.disable_markdown = 1`，序列化为布尔字段 `disable_markdown`，默认 `false` 兼容旧帖）；启用纯文本模式时，`requirePostContent()` 仅裁去首部空行与末尾空白，**保留首行空格 / Tab 缩进**，前端渲染跳过 Markdown / 缩进代码块 / KaTeX 公式解析。
- **AI 审核接入**：`createPost`、`updatePost`、`createComment` 均在启用 AI 审核时异步/同步触发 `reviewContent`，命中风险按 `auto_block` 决定是否暂挂审核队列。

---

## 3. 公告模块（`src/routes/announcements.js`，base: `/api/announcements`）

| 方法 | 路径 | 鉴权 | 入参 / 请求体 | 说明 |
|---|---|---|---|---|
| `GET` | `/api/announcements` | 访客 | `?board_id&scope_type&limit` | 首页查全站年级公告；版块页查对应版块公告（自动过滤私有吧无权公告） |
| `POST` | `/api/announcements` | 管理员/开发者 | `{ title, content, scope_type('board'\|'grade_level'), board_id?, is_pinned? }` | 版块公告直接 `published`；非开发者发 `grade_level` 全站公告进入 `pending` 待开发者审批 |
| `GET` | `/api/announcements/pending` | 开发者 | — | 待审核全站公告列表 |
| `GET` | `/api/announcements/:id` | 访客(未发布仅作者/开发者) | — | 公告详情 |
| `PATCH` | `/api/announcements/:id` | 作者/开发者 | `{ title?, content?, is_pinned? }` | 非开发者编辑全站公告需重新审批 |
| `DELETE` | `/api/announcements/:id` | 作者/开发者 | — | 软删除（`status='deleted'`） |
| `POST` | `/api/announcements/:id/approve` | 开发者 | — | 批准上线 |
| `POST` | `/api/announcements/:id/reject` | 开发者 | `{ reason? }` | 驳回并记录理由 |

---

## 4. 互动通知与站内私信（`src/routes/notifications.js`）

全部接口均需登录（未登录 `401`）。

### 4.1 互动通知（base: `/api/notifications`）

| 方法 | 路径 | 入参 | 响应 `data` |
|---|---|---|---|
| `GET` | `/api/notifications/unread-count` | — | `{ unreadCount, byType: { comment, reply, like, follow } }` |
| `GET` | `/api/notifications` | `?filter(all\|comment\|like\|follow)&limit(≤100)` | `{ items, unreadCount, lastReadAt }` |
| `POST` | `/api/notifications/read` | — | `{ read: true, lastReadAt }`（将 `interaction_reads.last_read_at` 推进至当前时间） |

- **零膨胀设计**：互动通知直接从 `comments`（评论我帖 / 引用我评论）、`post_likes`（点赞我帖）、`follows`（关注我）按 `created_at > last_read_at` 实时聚合；`unread-count` 使用纯 SQL `COUNT(*)` 统计，列表查询限制上限 `Math.max(limit * 4, 200)` 避免大表内存膨胀。

### 4.2 站内私信（base: `/api/messages`）

| 方法 | 路径 | 入参 / 请求体 | 响应 `data` |
|---|---|---|---|
| `GET` | `/api/messages/unread-count` | — | `{ unreadCount }` |
| `GET` | `/api/messages/conversations` | — | `{ items: [{ peer, lastMessage, unreadCount }] }`（最多 50 个会话，按最新消息倒序） |
| `GET` | `/api/messages/:code` | 路径对方编号 | `{ peer, items: Message[] }`（**打开即自动把对方发来的未读消息批量标为已读**） |
| `POST` | `/api/messages`（及兼容 `POST /api/messages/:code`） | `{ to_id? / to_code?, content }` | `{ message }`（201；目标用户必须存在且 `active`） |

---

## 5. 开发者信箱（`src/routes/mailbox.js`，base: `/api/mailbox`）

| 方法 | 路径 | 鉴权 | 入参 / 请求体 | 说明 |
|---|---|---|---|---|
| `POST` | `/api/mailbox` | 成员 | `{ subject, content }` | 成员提交建议或反馈（201） |
| `GET` | `/api/mailbox/mine` | 成员 | — | 查看本人历史投递记录 |
| `GET` | `/api/mailbox` | 开发者 | `?status=unread\|read` | 查看全站信件 + `unreadCount` |
| `POST` | `/api/mailbox/:id/read` | 开发者 | — | 标记单封信件已读（幂等） |
| `POST` | `/api/mailbox/:id/reply` | 管理员/开发者 | `{ content }` | 通过站内私信回复来信人，并自动将信件标为已读 |
