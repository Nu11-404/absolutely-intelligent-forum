-- ============================================================
-- Absolutely Intelligent Forum · D1 数据库 Schema（完整版）
-- 执行: npm run db:schema   （本地） / npm run db:migrate:remote（线上）
-- 说明: 全部语句幂等（IF NOT EXISTS），可在同一库上重复执行。
-- ============================================================

-- 1. 系统全局配置表（内测模式开关等）
CREATE TABLE IF NOT EXISTS system_settings (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL,
    updated_at DATETIME DEFAULT CURRENT_TIMESTAMP
);

-- 2. 用户表
CREATE TABLE IF NOT EXISTS users (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    code_prefix TEXT NOT NULL DEFAULT 'SYZ',       -- 'DEV'（开发者）/ 'SYZ'（成员与管理员）
    code_number TEXT NOT NULL UNIQUE,              -- 4位数字字符串：开发者 0000~0004，成员 1001~9999（全站唯一）
    username TEXT NOT NULL UNIQUE,                 -- 登录用户名
    password_hash TEXT NOT NULL,
    real_name TEXT NOT NULL,                       -- 真实姓名（不公开，禁止修改）
    enroll_year INTEGER NOT NULL,                  -- 入学年份
    class_name TEXT NOT NULL,                      -- 班级
    contact TEXT NOT NULL,                         -- 邮箱或手机号
    nickname TEXT NOT NULL,                        -- 当前展示昵称
    nickname_locked INTEGER DEFAULT 0,             -- 1=已被开发者锁定昵称
    role TEXT NOT NULL DEFAULT 'member',           -- 'developer' | 'admin' | 'member'
    level INTEGER NOT NULL DEFAULT 1,              -- Lv.1 ~ Lv.8
    exp INTEGER NOT NULL DEFAULT 0,                -- 累计经验值
    custom_title TEXT DEFAULT NULL,                -- 开发者赋予的绿色自定头衔文案
    wear_custom_title INTEGER DEFAULT 1,           -- 是否佩戴自定头衔 (1=佩戴, 0=隐藏)
    avatar_url TEXT DEFAULT '',
    bg_image_url TEXT DEFAULT '',                  -- 个人主页背景图
    bio TEXT DEFAULT '',                           -- 个人简介/主页自定义文字
    welcome_text TEXT DEFAULT '',                  -- 个人主页自定义迎宾文字
    special_font_style TEXT DEFAULT NULL,          -- 开发者发放的专属发文字体（全局生效，全站所有版块可用）
    speech_frame_json TEXT DEFAULT NULL,           -- 用户自定义发言背板配置 JSON（仅作用于帖子卡片与评论背板）
    status TEXT NOT NULL DEFAULT 'active',         -- 'active' | 'frozen'
    last_checkin_date TEXT DEFAULT NULL,           -- 最近一次签到日期 'YYYY-MM-DD'（便于打卡状态展示）
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    updated_at DATETIME DEFAULT CURRENT_TIMESTAMP
);

-- 3. 邀请码与指定编号绑定表
CREATE TABLE IF NOT EXISTS invite_codes (
    code TEXT PRIMARY KEY,
    target_code_number TEXT NOT NULL UNIQUE,       -- 绑定的4位编号，如 '0001'
    created_by INTEGER NOT NULL,
    used_by INTEGER DEFAULT NULL,
    used_at DATETIME DEFAULT NULL,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP
);

-- 4. 昵称修改申请表
CREATE TABLE IF NOT EXISTS nickname_requests (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER NOT NULL,
    old_nickname TEXT NOT NULL,
    new_nickname TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'pending',        -- 'pending' | 'approved' | 'rejected'
    reviewed_by INTEGER DEFAULT NULL,
    review_note TEXT DEFAULT NULL,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    reviewed_at DATETIME DEFAULT NULL
);

-- 5. 版块表（含4大固定主吧与用户自建吧）
CREATE TABLE IF NOT EXISTS boards (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL UNIQUE,
    description TEXT DEFAULT '',
    board_type TEXT NOT NULL DEFAULT 'main',       -- 'main' (精华/灌水/学术/寻物) | 'custom' (自建列表)
    creator_id INTEGER NOT NULL,
    status TEXT NOT NULL DEFAULT 'approved',       -- 'pending' (待大管理批准) | 'approved' | 'rejected'
    member_count INTEGER DEFAULT 1,
    reject_reason TEXT DEFAULT NULL,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP
);

-- 6. 版块成员与管理员特殊字体授权表
CREATE TABLE IF NOT EXISTS board_members (
    board_id INTEGER NOT NULL,
    user_id INTEGER NOT NULL,
    is_board_admin INTEGER DEFAULT 0,              -- 是否为该分区管理员
    special_font_style TEXT DEFAULT NULL,          -- 开发者发放的分区专属发文字体标识
    joined_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    PRIMARY KEY (board_id, user_id)
);

-- 7. 帖子表
CREATE TABLE IF NOT EXISTS posts (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    board_id INTEGER NOT NULL,
    author_id INTEGER NOT NULL,
    title TEXT NOT NULL,
    content TEXT NOT NULL,
    has_image INTEGER DEFAULT 0,                   -- 用于按图片快速筛选
    images_json TEXT DEFAULT '[]',
    mentions_json TEXT DEFAULT '[]',               -- @提及的用户ID数组
    font_style TEXT DEFAULT NULL,                  -- 使用的管理员特殊字体
    disable_markdown INTEGER DEFAULT 0,            -- 1=禁用 Markdown，按纯文本原样排版
    is_pinned INTEGER DEFAULT 0,                   -- 置顶
    is_essence INTEGER DEFAULT 0,                  -- 精华（自动同步至精华版块视图）
    essenced_at DATETIME DEFAULT NULL,             -- 设为精华的时间（用于「精华」版块未读新帖统计）
    is_deleted INTEGER DEFAULT 0,                  -- 软删除
    like_count INTEGER DEFAULT 0,
    comment_count INTEGER DEFAULT 0,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    updated_at DATETIME DEFAULT CURRENT_TIMESTAMP
);

-- 8. 评论表（支持引用与 @）
CREATE TABLE IF NOT EXISTS comments (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    post_id INTEGER NOT NULL,
    author_id INTEGER NOT NULL,
    content TEXT NOT NULL,
    quote_comment_id INTEGER DEFAULT NULL,         -- 引用的评论ID
    mentioned_users_json TEXT DEFAULT '[]',        -- @提及的用户ID数组
    is_deleted INTEGER DEFAULT 0,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP
);

-- 9. 每日经验获取流水账本（用于严格控制每日上限）
CREATE TABLE IF NOT EXISTS exp_logs (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER NOT NULL,
    action_type TEXT NOT NULL,                     -- 'checkin' | 'comment' | 'like' | 'post' | 'admin_grant'
    exp_gained INTEGER NOT NULL,
    action_date TEXT NOT NULL,                     -- 'YYYY-MM-DD'
    source_id INTEGER DEFAULT NULL,                -- 关联帖子/评论ID
    granted_by INTEGER DEFAULT NULL,               -- admin_grant 时为发放人
    remark TEXT DEFAULT NULL,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP
);

-- 10. 个人空间动态表（文字 + ≤9张照片≤1MB + ≤1分钟视频≤100MB）
CREATE TABLE IF NOT EXISTS space_moments (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER NOT NULL,
    text_content TEXT DEFAULT '',
    photos_json TEXT DEFAULT '[]',                 -- 最多9张图片URL数组
    video_url TEXT DEFAULT NULL,                   -- 视频URL
    video_duration INTEGER DEFAULT 0,              -- 视频秒数 (≤60)
    is_deleted INTEGER DEFAULT 0,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP
);

-- 11. 关注与好友关系表（双向关注即为好友）
CREATE TABLE IF NOT EXISTS follows (
    follower_id INTEGER NOT NULL,
    following_id INTEGER NOT NULL,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    PRIMARY KEY (follower_id, following_id)
);

-- 12. 公告表（支持分级审批）
CREATE TABLE IF NOT EXISTS announcements (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    author_id INTEGER NOT NULL,
    board_id INTEGER DEFAULT NULL,                 -- NULL表示全局/年级/等级公告
    title TEXT NOT NULL,
    content TEXT NOT NULL,
    scope_type TEXT NOT NULL DEFAULT 'board',      -- 'board' | 'grade_level' (需批准)
    status TEXT NOT NULL DEFAULT 'published',      -- 'pending' | 'published' | 'rejected'
    is_pinned INTEGER DEFAULT 1,                   -- 置顶公告栏展示
    reviewed_by INTEGER DEFAULT NULL,
    reject_reason TEXT DEFAULT NULL,
    reviewed_at DATETIME DEFAULT NULL,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP
);

-- 13. 开发者信箱表
CREATE TABLE IF NOT EXISTS dev_mailbox (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    sender_id INTEGER NOT NULL,
    subject TEXT NOT NULL,
    content TEXT NOT NULL,
    status TEXT DEFAULT 'unread',                  -- 'unread' | 'read'
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP
);

-- ============================================================
-- 14. 会话表（服务端 Session，HttpOnly Cookie 承载随机 Token）
-- ============================================================
CREATE TABLE IF NOT EXISTS sessions (
    token TEXT PRIMARY KEY,
    user_id INTEGER NOT NULL,
    user_agent TEXT DEFAULT '',
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    expires_at DATETIME NOT NULL
);

-- ============================================================
-- 15. 帖子点赞关系表（防止重复点赞、支撑每日点赞经验上限）
-- ============================================================
CREATE TABLE IF NOT EXISTS post_likes (
    post_id INTEGER NOT NULL,
    user_id INTEGER NOT NULL,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    PRIMARY KEY (post_id, user_id)
);

-- ============================================================
-- 16. 自建吧加入申请表（创建者审批制；管理员/开发者可直接加入）
-- ============================================================
CREATE TABLE IF NOT EXISTS board_join_requests (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    board_id INTEGER NOT NULL,
    user_id INTEGER NOT NULL,
    status TEXT NOT NULL DEFAULT 'pending',        -- 'pending' | 'approved' | 'rejected'
    reviewed_by INTEGER DEFAULT NULL,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    reviewed_at DATETIME DEFAULT NULL,
    UNIQUE (board_id, user_id)
);

-- ============================================================
-- 17. 版块阅读进度（侧栏「新帖子数」的已读水位）
--     进入版块页时更新；新帖子数 = 该吧 created_at 晚于此水位的帖子数。
-- ============================================================
CREATE TABLE IF NOT EXISTS board_reads (
    user_id INTEGER NOT NULL,
    board_id INTEGER NOT NULL,
    last_read_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    PRIMARY KEY (user_id, board_id)
);

-- ============================================================
-- 18. 密码元信息（仅记录「上次修改时间」）
--     密码本体是 PBKDF2 单向哈希，**原文无法还原**；
--     这里只存时间戳，供后台展示「密码已设置 · 上次修改 xxx」。
-- ============================================================
CREATE TABLE IF NOT EXISTS password_meta (
    user_id INTEGER PRIMARY KEY,
    updated_at DATETIME DEFAULT CURRENT_TIMESTAMP
);

-- ============================================================
-- 18. 互动消息已读水位（评论 / 回复通知）
--     通知内容由 comments 表实时推导，这里只记「读到哪一刻」，
--     因此无需回填历史数据，也不会产生通知表膨胀。
-- ============================================================
CREATE TABLE IF NOT EXISTS interaction_reads (
    user_id INTEGER PRIMARY KEY,
    last_read_at DATETIME DEFAULT CURRENT_TIMESTAMP
);

-- ============================================================
-- 18. 在线活跃心跳表（顶栏「当前活跃人数」）
--     每次鉴权请求做一次带节流的 UPSERT（60 秒内不重复写），
--     统计口径：最近 5 分钟内有请求的登录用户数。
-- ============================================================
CREATE TABLE IF NOT EXISTS presence (
    user_id INTEGER PRIMARY KEY,
    last_seen_at DATETIME DEFAULT CURRENT_TIMESTAMP
);


-- ============================================================
-- 19. AI 内容审核（模型 API）
-- ============================================================

-- 单行配置表（id 固定为 1）
CREATE TABLE IF NOT EXISTS moderation_settings (
    id INTEGER PRIMARY KEY CHECK (id = 1),
    enabled INTEGER DEFAULT 0,
    api_url TEXT DEFAULT '',
    api_format TEXT DEFAULT 'openai',          -- 'openai' | 'anthropic' | 'custom'
    model TEXT DEFAULT '',
    reasoning_effort TEXT DEFAULT 'low',       -- 'low' | 'medium' | 'high'
    api_key TEXT DEFAULT '',                   -- 仅存服务端，接口只返回掩码
    custom_payload TEXT DEFAULT '',            -- 自定义请求体模板，{{content}} 会被替换
    system_prompt TEXT DEFAULT '',             -- 自定义系统提示词（留空则用内置默认提示词）
    price_in REAL DEFAULT 0,                   -- 输入单价（元 / 百万 token）
    price_out REAL DEFAULT 0,                  -- 输出单价（元 / 百万 token）
    price_cache REAL DEFAULT 0,                -- 缓存命中输入单价（元 / 百万 token）
    auto_block INTEGER DEFAULT 1,              -- 判定有风险时是否先不上线
    vision_enabled INTEGER DEFAULT 0,          -- 是否启用图片审核（多模态模型才支持）
    auto_review_new INTEGER DEFAULT 1,         -- 是否对新发布的内容自动送审
    updated_at DATETIME DEFAULT CURRENT_TIMESTAMP
);

-- 全站内容审核的进度（单行）
CREATE TABLE IF NOT EXISTS moderation_scan (
    id INTEGER PRIMARY KEY CHECK (id = 1),
    running INTEGER DEFAULT 0,
    cursor INTEGER DEFAULT 0,
    total INTEGER DEFAULT 0,
    scanned INTEGER DEFAULT 0,
    flagged INTEGER DEFAULT 0,
    started_at DATETIME DEFAULT NULL,
    finished_at DATETIME DEFAULT NULL,
    updated_at DATETIME DEFAULT CURRENT_TIMESTAMP
);

-- 用量流水（按天聚合展示）
CREATE TABLE IF NOT EXISTS moderation_usage (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    day TEXT NOT NULL,                         -- 'YYYY-MM-DD'
    target_type TEXT DEFAULT NULL,             -- post | comment | nickname | avatar
    tokens_in INTEGER DEFAULT 0,
    tokens_out INTEGER DEFAULT 0,
    tokens_cached INTEGER DEFAULT 0,           -- 命中缓存的输入 token 数（成本更低）
    cost REAL DEFAULT 0,
    ok INTEGER DEFAULT 1,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS idx_moderation_usage_day ON moderation_usage(day);

-- 待人工判断的风险条目
CREATE TABLE IF NOT EXISTS moderation_queue (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    target_type TEXT NOT NULL,                 -- post | comment | nickname | avatar
    target_id INTEGER DEFAULT NULL,
    user_id INTEGER NOT NULL,
    content TEXT DEFAULT '',
    score REAL DEFAULT 0,
    verdict TEXT DEFAULT 'risk',               -- pass | risk | error
    reason TEXT DEFAULT '',
    raw_response TEXT DEFAULT '',
    status TEXT DEFAULT 'pending',             -- pending | approved | rejected
    reviewed_by INTEGER DEFAULT NULL,
    reviewed_at DATETIME DEFAULT NULL,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS idx_moderation_queue_status ON moderation_queue(status, created_at);

-- ============================================================
-- 索引
-- ============================================================
CREATE INDEX IF NOT EXISTS idx_presence_seen ON presence(last_seen_at);
CREATE INDEX IF NOT EXISTS idx_comments_author ON comments(author_id, created_at);
CREATE INDEX IF NOT EXISTS idx_password_meta_updated ON password_meta(updated_at);
CREATE INDEX IF NOT EXISTS idx_board_reads_board ON board_reads(board_id);

CREATE INDEX IF NOT EXISTS idx_users_role ON users(role);
CREATE INDEX IF NOT EXISTS idx_users_status ON users(status);
CREATE INDEX IF NOT EXISTS idx_users_code_number ON users(code_number);
CREATE INDEX IF NOT EXISTS idx_users_nickname ON users(nickname);

CREATE INDEX IF NOT EXISTS idx_sessions_user ON sessions(user_id);
CREATE INDEX IF NOT EXISTS idx_sessions_expires ON sessions(expires_at);

CREATE INDEX IF NOT EXISTS idx_boards_type_status ON boards(board_type, status);
CREATE INDEX IF NOT EXISTS idx_board_members_user ON board_members(user_id);
CREATE INDEX IF NOT EXISTS idx_board_members_board ON board_members(board_id);

CREATE INDEX IF NOT EXISTS idx_posts_board_created ON posts(board_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_posts_author ON posts(author_id);
CREATE INDEX IF NOT EXISTS idx_posts_essence ON posts(is_essence, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_posts_pinned ON posts(is_pinned, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_posts_image ON posts(has_image);

CREATE INDEX IF NOT EXISTS idx_comments_post ON comments(post_id, created_at ASC);
CREATE INDEX IF NOT EXISTS idx_comments_author ON comments(author_id);
CREATE INDEX IF NOT EXISTS idx_comments_quote ON comments(quote_comment_id);

CREATE INDEX IF NOT EXISTS idx_exp_logs_daily ON exp_logs(user_id, action_type, action_date);
CREATE INDEX IF NOT EXISTS idx_exp_logs_user_created ON exp_logs(user_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_space_moments_user ON space_moments(user_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_follows_following ON follows(following_id);

CREATE INDEX IF NOT EXISTS idx_announcements_status ON announcements(status, is_pinned, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_announcements_board ON announcements(board_id);

CREATE INDEX IF NOT EXISTS idx_nickname_requests_status ON nickname_requests(status, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_nickname_requests_user ON nickname_requests(user_id);

CREATE INDEX IF NOT EXISTS idx_invite_codes_used ON invite_codes(used_by);
CREATE INDEX IF NOT EXISTS idx_dev_mailbox_status ON dev_mailbox(status, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_post_likes_user ON post_likes(user_id);

CREATE INDEX IF NOT EXISTS idx_board_join_requests_board ON board_join_requests(board_id, status);
CREATE INDEX IF NOT EXISTS idx_board_join_requests_user ON board_join_requests(user_id, status);

-- ============================================================
-- 19. 站内私信表（direct messages）
--     一对一私信；is_read 由「打开会话」时批量置 1。
-- ============================================================
CREATE TABLE IF NOT EXISTS direct_messages (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    from_id INTEGER NOT NULL,
    to_id INTEGER NOT NULL,
    content TEXT NOT NULL,
    is_read INTEGER DEFAULT 0,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX IF NOT EXISTS idx_dm_pair ON direct_messages(from_id, to_id, created_at);
CREATE INDEX IF NOT EXISTS idx_dm_to ON direct_messages(to_id, is_read);

-- ============================================================
-- 20. 互动消息按分类独立已读水位
-- ============================================================
CREATE TABLE IF NOT EXISTS interaction_category_reads (
    user_id INTEGER NOT NULL,
    category TEXT NOT NULL, -- 'replies' | 'likes' | 'follows' | 'system'
    last_read_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    PRIMARY KEY (user_id, category)
);

-- ============================================================
-- 21. 系统通知表（AI 审核拦截与人工复核结果等）
-- ============================================================
CREATE TABLE IF NOT EXISTS system_notifications (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER NOT NULL,
    kind TEXT NOT NULL,            -- 'ai_blocked' | 'mod_approved' | 'mod_rejected'
    target_type TEXT NOT NULL,     -- 'post' | 'comment'
    target_id INTEGER DEFAULT NULL,
    post_id INTEGER DEFAULT NULL,
    title TEXT NOT NULL,
    body TEXT NOT NULL,
    reason TEXT DEFAULT '',
    is_read INTEGER NOT NULL DEFAULT 0,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS idx_sys_notif_user ON system_notifications(user_id, is_read, created_at DESC);

-- ============================================================
-- 22. 用户自定义表情包（类似微信收藏/上传表情）
-- ============================================================
CREATE TABLE IF NOT EXISTS user_stickers (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER NOT NULL,
    name TEXT DEFAULT '',
    url TEXT NOT NULL,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS idx_user_stickers_user ON user_stickers(user_id, created_at DESC, id DESC);
