# 01 · 数据库与存储模块（Schema / Seed / 迁移 / 媒体存储）

> **相关文件**：[db/schema.sql](../../db/schema.sql) · [db/seed.sql](../../db/seed.sql) · [db/migrate-2026-11.sql](../../db/migrate-2026-11.sql) · [scripts/lib/shims.mjs](../../scripts/lib/shims.mjs)

---

## 1. 存储选型与运行形态

AIF 在代码层面同时兼容 **SQLite（香港 VPS 生产 / 本地开发）** 与 **Cloudflare D1 + R2**：

| 环境 | 数据库位置 | 媒体对象存储位置 | 驱动层 |
|---|---|---|---|
| **香港 VPS 生产（当前线上）** | `/var/lib/aif/forum.db`（WAL 模式） | `/var/lib/aif/r2/` | Node 内置 `node:sqlite` + `D1DatabaseShim` / `R2BucketShim` |
| **本地开发 (`npm run dev:node`)** | `.local/forum.db` | `.local/r2/` | 同上 |
| **Cloudflare Workers（备选）** | D1 `jssyxzx-forum-db` | R2 `jssyxzx-media` | 原生 `env.DB` / `env.MEDIA` |

- **数据一致性保护**：`D1DatabaseShim` 初始化即开启 `PRAGMA journal_mode = WAL;`，在线备份统一使用 SQLite `.backup` 命令（不锁库、不中断读写）。
- **软删除策略**：帖子（`posts.is_deleted`）、评论（`comments.is_deleted`）、动态（`space_moments.is_deleted`）、自建吧解散（`boards.status = 'rejected'`）、公告删除（`announcements.status = 'deleted'`）均采用软删除，支持人工恢复。

---

## 2. 全量表结构一览（22 张表）

### 2.1 系统与认证域（5 张）

| 表名 | 主键 / 唯一约束 | 核心字段与职责 |
|---|---|---|
| `system_settings` | `key PK` | 全站键值配置：`beta_mode`（`'0'`/`'1'`）、`register_open`（`'1'`/`'0'`）、`site_name`、`site_subtitle` |
| `users` | `id PK`、`code_number UNIQUE`、`username UNIQUE` | 核心用户表：编号（`code_prefix`+`code_number`）、`password_hash`（PBKDF2）、`real_name`（仅开发者可见，禁止修改）、`enroll_year`、`class_name`、`contact`、`nickname`、`nickname_locked`、`role`（`developer`/`admin`/`member`）、`level`、`exp`、`custom_title`、`wear_custom_title`、`avatar_url`、`bg_image_url`、`bio`、`welcome_text`、`special_font_style`（全局发帖特殊字体）、`status`（`active`/`frozen`）、`last_checkin_date` |
| `sessions` | `token PK` | 服务端会话表：`user_id`、`user_agent`、`expires_at`（默认 +30 天） |
| `password_meta` | `user_id PK` | 仅记录密码上次修改时间 `updated_at`（不存原文），供后台展示与排序 |
| `presence` | `user_id PK` | 在线活跃心跳 `last_seen_at`（60 秒节流 UPSERT，近 5 分钟内计为在线） |

### 2.2 准入与昵称治理域（2 张）

| 表名 | 主键 / 唯一约束 | 核心字段与职责 |
|---|---|---|
| `invite_codes` | `code PK`、`target_code_number UNIQUE` | 绑定指定 4 位编号的专属邀请码：`created_by`、`used_by`、`used_at` |
| `nickname_requests` | `id PK` | 普通成员改名申请队列：`user_id`、`old_nickname`、`new_nickname`、`status`（`pending`/`approved`/`rejected`）、`reviewed_by`、`review_note`、`reviewed_at` |

### 2.3 版块与内容域（6 张）

| 表名 | 主键 / 唯一约束 | 核心字段与职责 |
|---|---|---|
| `boards` | `id PK`、`name UNIQUE` | 版块定义：`board_type`（`main` / `custom`）、`creator_id`、`status`（`pending`/`approved`/`rejected`）、`member_count`、`reject_reason` |
| `board_members` | `(board_id, user_id) PK` | 版块成员关系；历史字段 `is_board_admin`、`special_font_style` 已迁移为全局角色与 `users.special_font_style` |
| `board_join_requests` | `id PK`、`UNIQUE(board_id, user_id)` | 自建吧加入申请：`status`（`pending`/`approved`/`rejected`）、`reviewed_by`、`reviewed_at` |
| `board_reads` | `(user_id, board_id) PK` | 版块已读水位 `last_read_at`，用于计算各版块「新帖未读数」 |
| `posts` | `id PK` | 帖子表：`board_id`、`author_id`、`title`、`content`、`has_image`、`images_json`、`mentions_json`、`font_style`、`disable_markdown`（`1`=禁用 Markdown 按纯文本原样排版）、`is_pinned`、`is_essence`、`essenced_at`、`is_deleted`、`like_count`、`comment_count` |
| `comments` | `id PK` | 评论表：`post_id`、`author_id`、`content`、`quote_comment_id`（楼中楼引用）、`mentioned_users_json`、`is_deleted` |

### 2.4 互动、经验、社交与消息域（6 张）

| 表名 | 主键 / 唯一约束 | 核心字段与职责 |
|---|---|---|
| `post_likes` | `(post_id, user_id) PK` | 帖子点赞去重表（取消点赞时删除行，但经验去重依赖 `exp_logs`） |
| `exp_logs` | `id PK` | 经验流水账本：`user_id`、`action_type`（`checkin`/`comment`/`like`/`post`/`admin_grant`）、`exp_gained`、`action_date`（`YYYY-MM-DD`，东八区）、`source_id`、`granted_by`、`remark` |
| `space_moments` | `id PK` | 个人空间动态：`user_id`、`text_content`、`photos_json`（≤9 张）、`video_url`、`video_duration`（≤60s）、`is_deleted` |
| `user_stickers` | `id PK` | 微信风格用户自定义/收藏表情包：`user_id`、`name`、`url`、`created_at`（单用户上限 150 个） |
| `follows` | `(follower_id, following_id) PK` | 关注关系表；**双向关注自动判定为好友**（无独立好友表） |
| `announcements` | `id PK` | 公告表：`author_id`、`board_id`（NULL 表示全站/年级公告）、`scope_type`（`board`/`grade_level`）、`status`（`pending`/`published`/`rejected`/`deleted`）、`is_pinned`、`reviewed_by`、`reject_reason` |
| `interaction_reads` | `user_id PK` | 互动通知已读水位 `last_read_at`（评论/回复/点赞/关注通知由业务表实时推导，零通知表膨胀） |
| `direct_messages` | `id PK` | 站内一对一私信：`from_id`、`to_id`、`content`、`is_read`（打开对话即批量置 1） |
| `dev_mailbox` | `id PK` | 开发者信箱：`sender_id`、`subject`、`content`、`status`（`unread`/`read`） |

### 2.5 AI 内容审核域（4 张）

| 表名 | 主键 / 唯一约束 | 核心字段与职责 |
|---|---|---|
| `moderation_settings` | `id PK CHECK(id = 1)` | 单行审核模型配置：`enabled`、`api_url`、`api_format`（`openai`/`anthropic`/`custom`）、`model`、`reasoning_effort`、`api_key`（仅存服务端）、`custom_payload`、`system_prompt`、`price_in/out/cache`、`auto_block`、`vision_enabled`、`auto_review_new` |
| `moderation_scan` | `id PK CHECK(id = 1)` | 单行全站重审任务进度：`running`、`cursor`、`total`、`scanned`、`flagged`、`started_at`、`finished_at` |
| `moderation_usage` | `id PK` | 按天聚合 Token 与费用流水：`day`、`target_type`、`tokens_in`、`tokens_out`、`tokens_cached`、`cost`、`ok` |
| `moderation_queue` | `id PK` | AI 标记的待人工复核队列：`target_type`（`post`/`comment`/`nickname`/`avatar`）、`target_id`、`user_id`、`content`、`score`、`verdict`、`reason`、`raw_response`、`status`（`pending`/`approved`/`rejected`）、`reviewed_by` |

*(注：`schema.sql` 顶部共定义 22 张物理表及 30+ 复合索引，涵盖高频筛选、排序与未读统计。)*

---

## 3. Seed 初始数据与编号池规范

定义于 [db/seed.sql](../../db/seed.sql) 与 [src/utils/idGenerator.js](../../src/utils/idGenerator.js)：

1. **编号池全站唯一（4 位数字）**：
   - `DEV-0000` ~ `DEV-0004`：固定 5 位创始开发者（登录名 `founder01` ~ `founder05`，本地初始密码 `Init@2026`，满级 Lv.8 / 12800 EXP，佩戴绿色头衔「创始团队」）。
   - `0005` ~ `1000`：永久保留空档，常规注册永不分配。
   - `SYZ-1001` ~ `SYZ-9999`：常规注册顺序递增分配；自动跳过已被用户占用和被未使用专属邀请码锁定的编号。
2. **五大固定主吧**：
   - `精华`（汇总全站置顶与加精帖；普通成员不可直接发帖）
   - `灌水`、`学术`、`寻物/人`
   - `更新日志`（仅开发者可发帖；V5 版块条按需过滤可见性由 `gazetteApp.js` `DISABLED_VISIBLE_BOARD_NAMES` 控制发帖/展示行为）
   - 新用户注册自动加入全部主吧（`board_type = 'main'`）并刷新 `member_count`。

---

## 4. 媒体对象存储规范

- **Key 路径格式**：
  - 帖子/空间图片：`photos/<userId>/<timestamp>-<randomHex>.<ext>`（上限 1 MB）
  - 空间视频：`videos/<userId>/<timestamp>-<randomHex>.<ext>`（上限 100 MB，时长 ≤ 60s）
  - 用户头像：`avatars/<userId>/<timestamp>-<randomHex>.<ext>`（上限 1 MB）
- **本地磁盘映射（`R2BucketShim`）**：对象本体存储在 `<DATA_DIR>/r2/<key>`，元数据（`httpMetadata.contentType` 等）存储在同路径 `<key>.meta.json`，带路径穿越防护（拒绝 `..` 与越界路径）。
- **对外访问路径**：统一通过 `GET /api/media/<key>` 输出，附带 `Content-Security-Policy: default-src 'none'; sandbox`、`X-Content-Type-Options: nosniff` 及 `Accept-Ranges: bytes`。

---

## 5. 数据库变更与迁移方式

1. **幂等建表与索引**：`db/schema.sql` 中的建表和索引均采用 `IF NOT EXISTS`，应用每次启动都会自动补齐新增表。
2. **新增列迁移（`ALTER TABLE ... ADD COLUMN`）**：SQLite 不支持列级 `IF NOT EXISTS`，增量 SQL 记录于 [db/migrate-2026-11.sql](../../db/migrate-2026-11.sql)（含 `posts.disable_markdown`、`posts.essenced_at`、`users.speech_frame_json` 等）；Node 启动时由 `scripts/lib/shims.mjs` 的 `ensureColumns()` 自动按 `PRAGMA table_info` 幂等补齐，`posts.js` 亦对 `disable_markdown` 做进程级一次性惰性检查兜底，执行手动迁移前建议先 `.backup` 留存快照。
3. **当前线上生产库快照参考**（2026-11-22 核对）：`users=46`、`boards=8`、`posts=86`、`comments=98`、`space_moments=4`、`direct_messages=17`。
