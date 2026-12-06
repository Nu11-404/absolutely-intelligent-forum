-- ============================================================
-- Absolutely Intelligent Forum · 初始数据（Seed）
-- 执行: npm run db:seed  （本地） / npm run db:seed:remote（线上）
--
-- 【初始开发者账户】统一初始密码: Init@2026
--   DEV-0000 ~ DEV-0004，登录名 founder01 ~ founder05
--   首次登录后请各自在「设置」中修改密码（POST /api/auth/password）。
--
-- 【编号池约定】code_number 全站唯一：
--   开发者固定占用 0000 ~ 0004（DEV-0000 ~ DEV-0004，共 5 人）
--   0005 ~ 1000 为保留空档，不分配给任何人
--   成员 / 管理员从 SYZ-1001 起顺序自动分配，上限 SYZ-9999
-- ============================================================

-- ---------- 1. 系统全局配置 ----------
INSERT INTO system_settings (key, value) VALUES ('beta_mode', '0')
  ON CONFLICT(key) DO UPDATE SET value = excluded.value;
INSERT INTO system_settings (key, value) VALUES ('site_name', 'Absolutely Intelligent Forum')
  ON CONFLICT(key) DO UPDATE SET value = excluded.value;
INSERT INTO system_settings (key, value) VALUES ('site_subtitle', '智能社区 · 专属论坛')
  ON CONFLICT(key) DO UPDATE SET value = excluded.value;
INSERT INTO system_settings (key, value) VALUES ('register_open', '1')
  ON CONFLICT(key) DO UPDATE SET value = excluded.value;

-- ---------- 2. 五个创始开发者账户（DEV-0001 ~ DEV-0005） ----------
INSERT OR IGNORE INTO users (code_prefix, code_number, username, password_hash, real_name, enroll_year, class_name, contact, nickname, role, level, exp, custom_title, wear_custom_title, bio, status)
VALUES ('DEV', '0000', 'founder01', 'pbkdf2$sha256$100000$0knKT6aTbHjGgJuS2kb3rA$fReqz-i2Vd46n1a3SJMxNIL71iS2YMK19Dtb9cpLCyQ', '开发者·壹', 2023, '1班', 'dev01@aiforum.local', '首席开发者', 'developer', 8, 12800, '创始团队', 1, 'Absolutely Intelligent Forum 创始开发者，负责全站架构、安全与内容治理。', 'active');
INSERT OR IGNORE INTO users (code_prefix, code_number, username, password_hash, real_name, enroll_year, class_name, contact, nickname, role, level, exp, custom_title, wear_custom_title, bio, status)
VALUES ('DEV', '0001', 'founder02', 'pbkdf2$sha256$100000$x1zKSnoUztO7Mw0ahjGMKA$3RkDeyZ1kliMwFimPG_ZYShD4jWnyCjYWg9gGGyHRoc', '开发者·贰', 2023, '2班', 'dev02@aiforum.local', '架构与数据库', 'developer', 8, 12800, '创始团队', 1, 'Absolutely Intelligent Forum 创始开发者，负责全站架构、安全与内容治理。', 'active');
INSERT OR IGNORE INTO users (code_prefix, code_number, username, password_hash, real_name, enroll_year, class_name, contact, nickname, role, level, exp, custom_title, wear_custom_title, bio, status)
VALUES ('DEV', '0002', 'founder03', 'pbkdf2$sha256$100000$36PzsLiguNrah-RZQll55A$d4KWQwsFIgYkxzE4MIwcqHJOp_uxu4yFiJNi9tK2GL0', '开发者·叁', 2024, '3班', 'dev03@aiforum.local', '认证与安全', 'developer', 8, 12800, '创始团队', 1, 'Absolutely Intelligent Forum 创始开发者，负责全站架构、安全与内容治理。', 'active');
INSERT OR IGNORE INTO users (code_prefix, code_number, username, password_hash, real_name, enroll_year, class_name, contact, nickname, role, level, exp, custom_title, wear_custom_title, bio, status)
VALUES ('DEV', '0003', 'founder04', 'pbkdf2$sha256$100000$GEvp-s9m4gmHWpHPLAcuIA$YsPDZU057eS3iCW2k91pnsiiVdfVT8fnzMLmGV_U8X0', '开发者·肆', 2024, '4班', 'dev04@aiforum.local', '核心业务', 'developer', 8, 12800, '创始团队', 1, 'Absolutely Intelligent Forum 创始开发者，负责全站架构、安全与内容治理。', 'active');
INSERT OR IGNORE INTO users (code_prefix, code_number, username, password_hash, real_name, enroll_year, class_name, contact, nickname, role, level, exp, custom_title, wear_custom_title, bio, status)
VALUES ('DEV', '0004', 'founder05', 'pbkdf2$sha256$100000$k8o1zyBHdau1NQy-ADwaxw$YBWPEaskvzDCrjueJa-fFiHlupEaYSBAkHRmEvThQzM', '开发者·伍', 2025, '5班', 'dev05@aiforum.local', '前端与视觉', 'developer', 8, 12800, '创始团队', 1, 'Absolutely Intelligent Forum 创始开发者，负责全站架构、安全与内容治理。', 'active');

-- ---------- 3. 五大固定主吧（精华 / 灌水 / 学术 / 寻物·人 / 更新日志） ----------
INSERT INTO boards (name, description, board_type, creator_id, status, member_count)
SELECT '精华', '汇总全站置顶与加精优质内容，只看最好的帖子。', 'main', id, 'approved', 5 FROM users WHERE code_prefix = 'DEV' AND code_number = '0000'
  ON CONFLICT(name) DO NOTHING;
INSERT INTO boards (name, description, board_type, creator_id, status, member_count)
SELECT '灌水', '日常闲聊、吐槽、玩梗，随时随地开个话题。', 'main', id, 'approved', 5 FROM users WHERE code_prefix = 'DEV' AND code_number = '0000'
  ON CONFLICT(name) DO NOTHING;
INSERT INTO boards (name, description, board_type, creator_id, status, member_count)
SELECT '学术', '作业讨论、学科资料、竞赛与升学经验分享。', 'main', id, 'approved', 5 FROM users WHERE code_prefix = 'DEV' AND code_number = '0000'
  ON CONFLICT(name) DO NOTHING;
INSERT INTO boards (name, description, board_type, creator_id, status, member_count)
SELECT '寻物/人', '失物招领、失物寻回、寻找同学，发帖请写明时间地点。', 'main', id, 'approved', 5 FROM users WHERE code_prefix = 'DEV' AND code_number = '0000'
  ON CONFLICT(name) DO NOTHING;
INSERT INTO boards (name, description, board_type, creator_id, status, member_count)
SELECT '更新日志', '站点版本更新、功能上线与已知问题公告（仅开发者可发帖）。', 'main', id, 'approved', 5 FROM users WHERE code_prefix = 'DEV' AND code_number = '0000'
  ON CONFLICT(name) DO NOTHING;

-- ---------- 4. 开发者自动加入四大主吧 ----------
INSERT OR IGNORE INTO board_members (board_id, user_id, is_board_admin)
SELECT b.id, u.id, 0 FROM boards b CROSS JOIN users u
WHERE b.board_type = 'main' AND u.role = 'developer';

-- ---------- 5. 站内首条全站公告（置顶公告栏用） ----------
INSERT INTO announcements (author_id, board_id, title, content, scope_type, status, is_pinned)
SELECT id, NULL, '欢迎来到 Absolutely Intelligent Forum',
       '欢迎来到 Absolutely Intelligent Forum！请阅读版规、友善发言，@ 好友一起加入讨论。每日签到、发帖、评论、点赞都可以获取经验值，升级解锁更多权限。',
       'grade_level', 'published', 1
FROM users WHERE code_prefix = 'DEV' AND code_number = '0000'
AND NOT EXISTS (SELECT 1 FROM announcements WHERE title = '欢迎来到 Absolutely Intelligent Forum');