-- ============================================================
-- 增量迁移（2026-11）：线上 D1 已上线版本的补丁
-- 全部语句幂等，可重复执行。
-- 执行：npx wrangler d1 execute jssyxzx-forum-db --remote --file=./db/migrate-2026-11.sql
-- ============================================================

-- 1) 在线活跃心跳（顶栏「N 人在线」+ 后台「当前在线」）
CREATE TABLE IF NOT EXISTS presence (
    user_id INTEGER PRIMARY KEY,
    last_seen_at DATETIME DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS idx_presence_seen ON presence(last_seen_at);

-- 2) 互动消息已读水位（评论 / 回复通知）
CREATE TABLE IF NOT EXISTS interaction_reads (
    user_id INTEGER PRIMARY KEY,
    last_read_at DATETIME DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS idx_comments_author ON comments(author_id, created_at);

-- 3) 密码上次修改时间（后台重置密码弹窗展示）
CREATE TABLE IF NOT EXISTS password_meta (
    user_id INTEGER PRIMARY KEY,
    updated_at DATETIME DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS idx_password_meta_updated ON password_meta(updated_at);

-- 4) 版块阅读进度（侧栏「新帖子数」）
CREATE TABLE IF NOT EXISTS board_reads (
    user_id INTEGER NOT NULL,
    board_id INTEGER NOT NULL,
    last_read_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    PRIMARY KEY (user_id, board_id)
);
CREATE INDEX IF NOT EXISTS idx_board_reads_board ON board_reads(board_id);

-- 4.5) 私信 / AI 审核相关表（2026-11 新增）
CREATE TABLE IF NOT EXISTS direct_messages (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    from_id INTEGER NOT NULL, to_id INTEGER NOT NULL, content TEXT NOT NULL,
    is_read INTEGER DEFAULT 0, created_at DATETIME DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS idx_dm_pair ON direct_messages(from_id, to_id, created_at);
CREATE INDEX IF NOT EXISTS idx_dm_to ON direct_messages(to_id, is_read);

CREATE TABLE IF NOT EXISTS moderation_settings (
    id INTEGER PRIMARY KEY CHECK (id = 1),
    enabled INTEGER DEFAULT 0, api_url TEXT DEFAULT '', api_format TEXT DEFAULT 'openai',
    model TEXT DEFAULT '', reasoning_effort TEXT DEFAULT 'low', api_key TEXT DEFAULT '',
    custom_payload TEXT DEFAULT '', system_prompt TEXT DEFAULT '',
    price_in REAL DEFAULT 0, price_out REAL DEFAULT 0, price_cache REAL DEFAULT 0,
    auto_block INTEGER DEFAULT 1, vision_enabled INTEGER DEFAULT 0, auto_review_new INTEGER DEFAULT 1,
    updated_at DATETIME DEFAULT CURRENT_TIMESTAMP
);
CREATE TABLE IF NOT EXISTS moderation_usage (
    id INTEGER PRIMARY KEY AUTOINCREMENT, day TEXT NOT NULL, target_type TEXT DEFAULT NULL,
    tokens_in INTEGER DEFAULT 0, tokens_out INTEGER DEFAULT 0, tokens_cached INTEGER DEFAULT 0,
    cost REAL DEFAULT 0, ok INTEGER DEFAULT 1, created_at DATETIME DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS idx_moderation_usage_day ON moderation_usage(day);
CREATE TABLE IF NOT EXISTS moderation_queue (
    id INTEGER PRIMARY KEY AUTOINCREMENT, target_type TEXT NOT NULL, target_id INTEGER DEFAULT NULL,
    user_id INTEGER NOT NULL, content TEXT DEFAULT '', score REAL DEFAULT 0, verdict TEXT DEFAULT 'risk',
    reason TEXT DEFAULT '', raw_response TEXT DEFAULT '', status TEXT DEFAULT 'pending',
    reviewed_by INTEGER DEFAULT NULL, reviewed_at DATETIME DEFAULT NULL,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS idx_moderation_queue_status ON moderation_queue(status, created_at);
CREATE TABLE IF NOT EXISTS moderation_scan (
    id INTEGER PRIMARY KEY CHECK (id = 1), running INTEGER DEFAULT 0, cursor INTEGER DEFAULT 0,
    total INTEGER DEFAULT 0, scanned INTEGER DEFAULT 0, flagged INTEGER DEFAULT 0,
    started_at DATETIME DEFAULT NULL, finished_at DATETIME DEFAULT NULL,
    updated_at DATETIME DEFAULT CURRENT_TIMESTAMP
);
INSERT OR IGNORE INTO moderation_settings (id) VALUES (1);
INSERT OR IGNORE INTO moderation_scan (id) VALUES (1);

-- 5) 全局专属发文字体列（分区字体 → 全区字体）
--    ⚠️ ADD COLUMN 不幂等：若报 "duplicate column name" 说明已加过，忽略即可。
ALTER TABLE users ADD COLUMN special_font_style TEXT DEFAULT NULL;

-- 6) 已存在用户回填「主吧全员默认加入」
INSERT OR IGNORE INTO board_members (board_id, user_id, is_board_admin)
SELECT b.id, u.id, 0
  FROM boards b
  CROSS JOIN users u
 WHERE b.board_type = 'main' AND b.status = 'approved';

-- 7) 修正各版块成员计数
UPDATE boards SET member_count = (
    SELECT COUNT(*) FROM board_members bm WHERE bm.board_id = boards.id
);

-- 8) 回填密码修改时间（用注册时间近似）
INSERT OR IGNORE INTO password_meta (user_id, updated_at)
SELECT id, COALESCE(updated_at, created_at) FROM users;

-- 9) 旧「分区管理员」标记清零（机制已废弃）
UPDATE board_members SET is_board_admin = 0;

-- 10) 旧「分区字体」迁移为全局字体（每人取第一个非空值）
UPDATE users SET special_font_style = (
    SELECT bm.special_font_style FROM board_members bm
     WHERE bm.user_id = users.id AND bm.special_font_style IS NOT NULL LIMIT 1
) WHERE special_font_style IS NULL AND EXISTS (
    SELECT 1 FROM board_members bm
     WHERE bm.user_id = users.id AND bm.special_font_style IS NOT NULL
);

-- 11) 确保「更新日志」主吧存在（线上若已手动创建则跳过）
INSERT INTO boards (name, description, board_type, creator_id, status, member_count)
SELECT '更新日志', '站点版本更新、功能上线与已知问题公告（仅开发者可发帖）。', 'main', id, 'approved', 0
  FROM users WHERE code_prefix = 'DEV' AND code_number = '0000'
  ON CONFLICT(name) DO NOTHING;

-- 12) 按分类独立已读水位 & 系统通知表（幂等）
CREATE TABLE IF NOT EXISTS interaction_category_reads (
    user_id INTEGER NOT NULL,
    category TEXT NOT NULL, -- 'replies' | 'likes' | 'follows' | 'system'
    last_read_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    PRIMARY KEY (user_id, category)
);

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

-- 13) 帖子加精时间戳列（「精华」版块未读新帖数统计）
--    ⚠️ ADD COLUMN 不幂等：若报 "duplicate column name" 说明已加过，忽略即可。
ALTER TABLE posts ADD COLUMN essenced_at DATETIME DEFAULT NULL;

-- 14) 用户发言背板自定义装扮 JSON 列
--    ⚠️ ADD COLUMN 不幂等：若报 "duplicate column name" 说明已加过，忽略即可。
ALTER TABLE users ADD COLUMN speech_frame_json TEXT DEFAULT NULL;

-- 15) 帖子禁用 Markdown 开关列（1=按纯文本原样排版）
--    ⚠️ ADD COLUMN 不幂等：若报 "duplicate column name" 说明已加过，忽略即可。
ALTER TABLE posts ADD COLUMN disable_markdown INTEGER DEFAULT 0;
