/**
 * src/routes/admin.js —— 开发者后台路由（base: /api/admin），全部接口仅 developer 可访问。
 * 覆盖：总览 / 设置与内测开关 / 用户管控 / 编号与邀请码 / 昵称审批 / 审批台聚合 / 全区管理员与全局字体授权。
 * 契约：export async function handle(request, env, ctx, path, url) → Response | null
 */
import { ok, badRequest, forbidden, notFound, conflict, paginated, readJson, parsePagination, queryString, queryInt, requireString } from '../utils/response.js';
import { requireDeveloper, serializeUserAdmin, hashPassword } from '../middleware/auth.js';
import { assertCodeNumber, checkCodeNumber, createInviteCode, formatUserCode } from '../utils/idGenerator.js';
import { levelProgress } from '../utils/expEngine.js';

/** 可发放的分区特殊字体标识（前端渲染为 post-font-<style>） */
const FONT_STYLES = ['royal', 'serif', 'mono', 'glow', 'hand'];
/** 用户列表排序字段白名单（非法 sort 回落默认，防止 SQL 注入） */
const USER_SORT_COLUMNS = { code: 'u.code_number', exp: 'u.exp', created_at: 'u.created_at', nickname: 'u.nickname',
  last_active: 'p.last_seen_at', password_updated: 'pm.updated_at' };
/** 可空排序列：NULL 恒垫底（最近活跃 / 密码修改时间） */
const NULLABLE_SORT_COLUMNS = new Set(['p.last_seen_at', 'pm.updated_at']);

/** 读取全部系统设置 → { [key]: value } */
async function readSettings(db) {
  const rows = await db.prepare('SELECT key, value FROM system_settings').all();
  const settings = {};
  for (const row of rows.results || []) settings[row.key] = row.value;
  return settings;
}
/** 写入单个设置项（不存在则插入，存在则更新） */
async function writeSetting(db, key, value) {
  await db.prepare(`INSERT INTO system_settings (key, value) VALUES (?, ?)
    ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = CURRENT_TIMESTAMP`).bind(key, value).run();
}
/** 解析布尔字段：兼容 true/false、1/0、'1'/'0'/'true'/'false' */
function parseBoolField(value, label) {
  if (typeof value === 'boolean') return value;
  if (value === 1 || value === 0) return value === 1;
  const text = typeof value === 'string' ? value.trim().toLowerCase() : '';
  if (['1', 'true', 'yes', 'on'].includes(text)) return true;
  if (['0', 'false', 'no', 'off'].includes(text)) return false;
  throw badRequest(`${label} 必须为布尔值`, 'INVALID_FIELD');
}
/** 按主键读取 users / boards 行（table 仅取自内部白名单），不存在抛 404 */
async function requireRow(db, table, rawId, label, code) {
  const id = parseInt(rawId, 10);
  if (!Number.isFinite(id) || id <= 0) throw badRequest(`${label} ID 不合法`, 'INVALID_ID');
  const row = await db.prepare(`SELECT * FROM ${table} WHERE id = ?`).bind(id).first();
  if (!row) throw notFound(`${label}不存在`, code);
  return row;
}
/** 更新用户单个字段并返回最新用户（column 仅取自内部白名单，绝不取自请求体） */
async function updateUserField(db, target, column, value) {
  await db.prepare(`UPDATE users SET ${column} = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?`).bind(value, target.id).run();
  return ok({ user: serializeUserAdmin(await db.prepare('SELECT * FROM users WHERE id = ?').bind(target.id).first()) });
}
/** POST /users/:id/reset-password —— 开发者手动指定新密码：写哈希 + 踢下线 + 记录修改时间 */
async function resetUserPassword(db, rawId, request) {
  const target = await requireRow(db, 'users', rawId, '用户', 'USER_NOT_FOUND');
  const body = await readJson(request);
  const password = body.password;
  if (password === undefined || password === null || password === '') {
    throw badRequest('请填写新密码', 'PASSWORD_REQUIRED');
  }
  if (typeof password !== 'string' || password.length < 8 || password.length > 32) {
    throw badRequest('密码需为 8~32 位字符串', 'INVALID_PASSWORD');
  }
  if (!/[A-Za-z]/.test(password) || !/[0-9]/.test(password)) {
    throw badRequest('密码需同时包含字母与数字', 'INVALID_PASSWORD');
  }
  // 重置前的修改时间（前端据此提示「上次修改：…」）
  const before = await db.prepare('SELECT updated_at FROM password_meta WHERE user_id = ?').bind(target.id).first();
  const passwordHash = await hashPassword(password);
  await db.batch([
    db.prepare('UPDATE users SET password_hash = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?').bind(passwordHash, target.id),
    db.prepare('DELETE FROM sessions WHERE user_id = ?').bind(target.id),
    db.prepare(`INSERT INTO password_meta (user_id, updated_at) VALUES (?, CURRENT_TIMESTAMP)
      ON CONFLICT(user_id) DO UPDATE SET updated_at = CURRENT_TIMESTAMP`).bind(target.id)
  ]);
  const after = await db.prepare('SELECT updated_at FROM password_meta WHERE user_id = ?').bind(target.id).first();
  return ok({ updated_at: after.updated_at, previous_updated_at: before ? before.updated_at : null, forcedLogout: true });
}
/** 读取版块成员（管理员标记由全区角色推导，特殊字体取用户全局属性，均为只读展示） */
async function loadBoardMembers(db, boardId) {
  const rows = await db.prepare(`SELECT bm.joined_at, u.*
    FROM board_members bm JOIN users u ON u.id = bm.user_id
    WHERE bm.board_id = ? ORDER BY (u.role = 'admin') DESC, bm.joined_at ASC`).bind(boardId).all();
  return (rows.results || []).map((row) => serializeUserAdmin(row, {
    board_id: boardId, is_board_admin: row.role === 'admin',
    special_font_style: row.special_font_style || null, joined_at: row.joined_at
  }));
}
/** 读取昵称申请列表，并为每条附加完整的 user 对象 */
async function loadNicknameRequests(db, where = '', binds = []) {
  const items = (await db.prepare('SELECT * FROM nickname_requests' + where + ' ORDER BY created_at DESC, id DESC').bind(...binds).all()).results || [];
  if (items.length === 0) return [];
  const ids = [...new Set(items.map((item) => item.user_id))];
  const userRows = await db.prepare('SELECT * FROM users WHERE id IN (' + ids.map(() => '?').join(',') + ')').bind(...ids).all();
  const byId = new Map((userRows.results || []).map((row) => [row.id, row]));
  return items.map((item) => ({ ...item, user: serializeUserAdmin(byId.get(item.user_id) || null) }));
}

/** GET /overview —— 后台首页统计（用户维度一次聚合 + 待办维度一次子查询，避免 N 次往返） */
async function adminOverview(db) {
  const settings = await readSettings(db);
  const users = await db.prepare(`SELECT COUNT(*) AS users, SUM(role = 'member') AS members,
    SUM(role = 'admin') AS admins, SUM(role = 'developer') AS developers, SUM(status = 'frozen') AS frozen
    FROM users`).first();
  const todo = await db.prepare(`SELECT
    (SELECT COUNT(*) FROM boards WHERE status = 'pending') AS pendingBoards,
    (SELECT COUNT(*) FROM announcements WHERE status = 'pending') AS pendingAnnouncements,
    (SELECT COUNT(*) FROM nickname_requests WHERE status = 'pending') AS pendingNicknames,
    (SELECT COUNT(*) FROM dev_mailbox WHERE status = 'unread') AS unreadMailbox,
    (SELECT COUNT(*) FROM moderation_queue WHERE status = 'pending') AS pendingModeration,
    (SELECT COUNT(*) FROM boards) AS boards,
    (SELECT COUNT(*) FROM posts WHERE is_deleted = 0) AS posts`).first();
  return ok({
    users: Number(users.users || 0), members: Number(users.members || 0), admins: Number(users.admins || 0),
    developers: Number(users.developers || 0), frozen: Number(users.frozen || 0),
    pendingBoards: Number(todo.pendingBoards || 0), pendingAnnouncements: Number(todo.pendingAnnouncements || 0),
    pendingNicknames: Number(todo.pendingNicknames || 0), unreadMailbox: Number(todo.unreadMailbox || 0),
    pendingModeration: Number(todo.pendingModeration || 0),
    boards: Number(todo.boards || 0), posts: Number(todo.posts || 0), beta_mode: settings.beta_mode === '1'
  });
}

/** PATCH /settings —— 修改单个设置项 */
async function patchSetting(db, request) {
  const body = await readJson(request);
  const key = requireString(body.key, '设置项名称', { min: 1, max: 64 });
  if (!/^[A-Za-z0-9_]+$/.test(key)) throw badRequest('设置项名称只能包含字母、数字与下划线', 'INVALID_SETTING_KEY');
  if (typeof body.value !== 'string') throw badRequest('设置值必须为字符串', 'INVALID_SETTING_VALUE');
  const value = body.value.trim();
  if (value.length > 1000) throw badRequest('设置值长度不能超过 1000 个字符', 'INVALID_SETTING_VALUE');
  await writeSetting(db, key, value); return ok({ settings: await readSettings(db) });
}

/** GET /users —— 全量管控列表（q / role / status / enroll_year / class_name / sort / order） */
async function listUsers(db, url) {
  const page = parsePagination(url, { defaultPageSize: 20, maxPageSize: 100 });
  const q = queryString(url, 'q'); const role = queryString(url, 'role');
  const statusRaw = queryString(url, 'status');
  const status = statusRaw === 'frozen' ? 'frozen' : statusRaw === 'normal' || statusRaw === 'active' ? 'active' : null;
  const enrollYear = queryInt(url, 'enroll_year'); const className = queryString(url, 'class_name');
  const conditions = []; const binds = [];
  if (q) {
    const like = '%' + q + '%';
    conditions.push('(u.code_number LIKE ? OR u.username LIKE ? OR u.nickname LIKE ? OR u.real_name LIKE ? OR u.class_name LIKE ? OR u.contact LIKE ?)');
    binds.push(like, like, like, like, like, like);
  }
  if (role) { conditions.push('u.role = ?'); binds.push(role); }
  if (status) { conditions.push('u.status = ?'); binds.push(status); }
  if (enrollYear >= 1900 && enrollYear <= 2999) { conditions.push('u.enroll_year = ?'); binds.push(enrollYear); }
  if (className) { conditions.push('u.class_name LIKE ?'); binds.push('%' + className + '%'); }
  // 排序白名单：非法 sort 回落默认（主键倒序）；可空列（最近活跃 / 密码修改时间）无记录者恒排最后
  const sortColumn = USER_SORT_COLUMNS[queryString(url, 'sort')] || null;
  const dir = (queryString(url, 'order') || 'desc').toLowerCase() === 'asc' ? 'ASC' : 'DESC';
  const orderBy = !sortColumn ? ' ORDER BY u.id DESC'
    : ' ORDER BY ' + (NULLABLE_SORT_COLUMNS.has(sortColumn) ? '(' + sortColumn + ' IS NULL) ASC, ' : '') + sortColumn + ' ' + dir + ', u.id ASC';
  const where = conditions.length ? ' WHERE ' + conditions.join(' AND ') : '';
  const from = ' FROM users u LEFT JOIN presence p ON p.user_id = u.id LEFT JOIN password_meta pm ON pm.user_id = u.id' + where;
  const countRow = await db.prepare('SELECT COUNT(*) AS c' + from).bind(...binds).first();
  const rows = await db.prepare('SELECT u.*, p.last_seen_at AS last_seen_at, pm.updated_at AS password_updated_at' + from + orderBy + ' LIMIT ? OFFSET ?').bind(...binds, page.limit, page.offset).all();
  return paginated((rows.results || []).map((row) => serializeUserAdmin(row, {
    last_active: row.last_seen_at || null, password_updated_at: row.password_updated_at || null
  })), {
    page: page.page, pageSize: page.pageSize, total: Number((countRow && countRow.c) || 0)
  });
}

/** POST /users/:id/{nickname|nickname-lock|role|custom-title|freeze} */
async function handleUserAction(db, developer, rawId, action, request) {
  const target = await requireRow(db, 'users', rawId, '用户', 'USER_NOT_FOUND');
  // 昵称：开发者账号一律不允许由后台修改（操作者同为开发者也不行，本人请走 /api/users/me/nickname-request）
  if (action === 'nickname' && target.role === 'developer') {
    throw forbidden('开发者账号的昵称不可由他人修改，请本人自行更改', 'CANNOT_RENAME_DEVELOPER');
  }
  const protectDeveloper = action === 'role' || action === 'freeze';
  // 开发者不可被冻结 / 降级；任何情况下都不可操作自己
  if (protectDeveloper && target.role === 'developer') throw forbidden('开发者账号受保护，不可冻结或降级', 'DEVELOPER_PROTECTED');
  if (target.id === developer.id) throw forbidden('不能对自身账号执行该操作', 'SELF_OPERATION_FORBIDDEN');
  const body = await readJson(request);
  switch (action) {
    case 'nickname': return updateUserField(db, target, 'nickname', requireString(body.nickname, '昵称', { min: 1, max: 20 }));
    case 'nickname-lock': return updateUserField(db, target, 'nickname_locked', parseBoolField(body.locked, '昵称锁定状态') ? 1 : 0);
    case 'role': {
      const role = String(body.role || '').trim();
      if (role !== 'admin' && role !== 'member') throw badRequest('角色只能设置为 admin 或 member', 'INVALID_ROLE');
      return updateUserField(db, target, 'role', role);
    }
    case 'custom-title': {
      if (typeof body.title !== 'string') throw badRequest('头衔必须为字符串', 'INVALID_FIELD');
      const title = body.title.trim();
      if (title.length > 20) throw badRequest('头衔长度不能超过 20 个字符', 'INVALID_FIELD');
      return updateUserField(db, target, 'custom_title', title === '' ? null : title);
    }
    case 'freeze': {
      const frozen = parseBoolField(body.frozen, '冻结状态');
      // 冻结时立即注销其全部会话，解冻后需重新登录
      await (frozen ? db.batch([
        db.prepare("UPDATE users SET status = 'frozen', updated_at = CURRENT_TIMESTAMP WHERE id = ?").bind(target.id),
        db.prepare('DELETE FROM sessions WHERE user_id = ?').bind(target.id)
      ]) : db.prepare("UPDATE users SET status = 'active', updated_at = CURRENT_TIMESTAMP WHERE id = ?").bind(target.id).run());
      return ok({ user: serializeUserAdmin(await db.prepare('SELECT * FROM users WHERE id = ?').bind(target.id).first()) });
    }
    default: return null;
  }
}

/** GET /invite-codes?used=0|1 —— 邀请码列表 */
async function listInviteCodes(db, url) {
  const used = queryString(url, 'used');
  const where = used === '1' ? ' WHERE used_by IS NOT NULL' : used === '0' ? ' WHERE used_by IS NULL' : '';
  const rows = await db.prepare('SELECT * FROM invite_codes' + where + ' ORDER BY created_at DESC, code ASC').all();
  const items = (rows.results || []).map((row) => ({ code: row.code, target_code_number: row.target_code_number,
    created_by: row.created_by, used_by: row.used_by, used_at: row.used_at, created_at: row.created_at }));
  return ok({ items });
}

/** POST /nickname-requests/:id/{approve|reject} —— 通过时同步改写昵称 */
async function reviewNicknameRequest(db, developer, rawId, approved, request) {
  const id = parseInt(rawId, 10);
  if (!Number.isFinite(id) || id <= 0) throw badRequest('申请 ID 不合法', 'INVALID_ID');
  const row = await db.prepare('SELECT * FROM nickname_requests WHERE id = ?').bind(id).first();
  if (!row) throw notFound('昵称申请不存在', 'REQUEST_NOT_FOUND');
  if (row.status !== 'pending') throw conflict('该昵称申请已被处理', 'REQUEST_ALREADY_REVIEWED');
  const body = await readJson(request);
  const note = typeof body.reason === 'string' && body.reason.trim() ? body.reason.trim().slice(0, 200) : null;
  const statements = [db.prepare(`UPDATE nickname_requests SET status = ?, reviewed_by = ?, review_note = ?,
    reviewed_at = CURRENT_TIMESTAMP WHERE id = ?`).bind(approved ? 'approved' : 'rejected', developer.id, note, id)];
  if (approved) statements.push(db.prepare('UPDATE users SET nickname = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?').bind(row.new_nickname, row.user_id));
  await db.batch(statements);
  const updated = await db.prepare('SELECT * FROM nickname_requests WHERE id = ?').bind(id).first(); const userRow = await db.prepare('SELECT * FROM users WHERE id = ?').bind(row.user_id).first();
  return ok({ request: { ...updated, user: serializeUserAdmin(userRow) } });
}

/** GET /pending —— 审批台聚合（版块 / 公告 / 昵称申请 / 未读信箱） */
async function pendingCenter(db) {
  const [boardResult, announceResult] = await db.batch([
    db.prepare("SELECT * FROM boards WHERE status = 'pending' ORDER BY created_at ASC"),
    db.prepare("SELECT * FROM announcements WHERE status = 'pending' ORDER BY created_at ASC")
  ]);
  const unreadRow = await db.prepare("SELECT COUNT(*) AS c FROM dev_mailbox WHERE status = 'unread'").first();
  return ok({ boards: boardResult.results || [], announcements: announceResult.results || [],
    nicknameRequests: await loadNicknameRequests(db, " WHERE status = 'pending'"), mailboxUnread: Number((unreadRow && unreadRow.c) || 0) });
}

/** POST /boards/:id/{admin|admins} —— 授予 / 撤销「全区管理员」（写 users.role；版块仅做存在性校验，不影响授权范围） */
async function setBoardAdmin(db, rawId, request) {
  const board = await requireRow(db, 'boards', rawId, '分区', 'BOARD_NOT_FOUND');
  const body = await readJson(request);
  const userRow = await requireRow(db, 'users', body.user_id, '用户', 'USER_NOT_FOUND');
  const action = String(body.action || '').trim();
  if (action !== 'grant' && action !== 'revoke') throw badRequest('action 只能为 grant 或 revoke', 'INVALID_ACTION');
  // 开发者不可被降级（「授予」同样会把 role 改成 admin，一并拦截）
  if (userRow.role === 'developer') throw badRequest('开发者账号不可被降级', 'CANNOT_DEMOTE_DEVELOPER');
  const role = action === 'grant' ? 'admin' : 'member';
  await db.batch([
    db.prepare('UPDATE users SET role = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?').bind(role, userRow.id),
    // 旧「分区管理员」标记统一清零（字体列原样保留）；此后不再写入 is_board_admin
    db.prepare('UPDATE board_members SET is_board_admin = 0, special_font_style = special_font_style')
  ]);
  return ok({ board_id: board.id, user_id: userRow.id, role, scope: 'global' });
}

/**
 * 兼容旧库：确保 users.special_font_style 列存在（schema 补列前自动迁移一次）。
 * 列已存在时只做一次轻量 PRAGMA 查询；并发首访加列撞车时二次校验，列存在即视为成功。
 */
async function ensureGlobalFontColumn(db) {
  const readColumns = () => db.prepare("PRAGMA table_info('users')").all();
  const has = (rows) => ((rows && rows.results) || []).some((column) => column.name === 'special_font_style');
  if (has(await readColumns())) return;
  try {
    await db.prepare('ALTER TABLE users ADD COLUMN special_font_style TEXT DEFAULT NULL').run();
  } catch (error) {
    if (!has(await readColumns())) throw error;
  }
}

/** POST /boards/:id/font —— 全局特殊字体授权（写 users.special_font_style，null / 空串即收回） */
async function setBoardFont(db, rawId, request) {
  const board = await requireRow(db, 'boards', rawId, '分区', 'BOARD_NOT_FOUND');
  const body = await readJson(request);
  const userRow = await requireRow(db, 'users', body.user_id, '用户', 'USER_NOT_FOUND');
  let style = null;
  if (body.font_style !== undefined && body.font_style !== null) {
    if (typeof body.font_style !== 'string') throw badRequest('字体标识必须为字符串', 'INVALID_FONT_STYLE');
    const normalized = body.font_style.trim().toLowerCase();
    if (normalized !== '' && !FONT_STYLES.includes(normalized)) throw badRequest('字体标识只能是 ' + FONT_STYLES.join(' / '), 'INVALID_FONT_STYLE');
    style = normalized === '' ? null : normalized;
  }
  await ensureGlobalFontColumn(db);
  await db.prepare('UPDATE users SET special_font_style = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?').bind(style, userRow.id).run();
  return ok({ user_id: userRow.id, special_font_style: style, scope: 'global' });
}

/** GET /boards/:id/members —— 版块成员（管理员标记按全区角色推导，只读） */
async function listBoardMembers(db, rawId) {
  const board = await requireRow(db, 'boards', rawId, '分区', 'BOARD_NOT_FOUND');
  return ok({ board, members: await loadBoardMembers(db, board.id) });
}

/** GET /global-grants?q= —— 全区管理员 / 全局字体授权总览（各最多 50 条） */
async function listGlobalGrants(db, url) {
  const q = queryString(url, 'q');
  const like = q ? '%' + q + '%' : null;
  const filter = like ? ' AND (code_number LIKE ? OR username LIKE ? OR nickname LIKE ?)' : '';
  const binds = like ? [like, like, like] : [];
  const admins = await db.prepare('SELECT * FROM users WHERE role = ?' + filter + ' ORDER BY id ASC LIMIT 50')
    .bind('admin', ...binds).all();
  const fontRows = await db.prepare('SELECT * FROM users WHERE 1 = 1' + filter + ' ORDER BY id ASC').bind(...binds).all();
  const pick = (row) => ({
    id: row.id, code: formatUserCode(row.code_prefix, row.code_number),
    nickname: row.nickname, role: row.role, special_font_style: row.special_font_style || null
  });
  return ok({
    admins: ((admins && admins.results) || []).map(pick),
    fonts: ((fontRows && fontRows.results) || []).filter((row) => row.special_font_style).slice(0, 50).map(pick)
  });
}

/**
 * POST /global-grants —— 设置某用户的全局专属字体（null / 空串即收回）。
 * 授权与版块无关，全站所有版块发帖都生效。
 */
async function setGlobalFont(db, request) {
  const body = await readJson(request);
  const userId = Number(body.user_id);
  if (!Number.isInteger(userId) || userId <= 0) throw badRequest('缺少 user_id', 'INVALID_USER_ID');
  const target = await db.prepare('SELECT id, role FROM users WHERE id = ?').bind(userId).first();
  if (!target) throw notFound('用户不存在', 'USER_NOT_FOUND');

  let style = null;
  const raw = body.font_style;
  if (raw !== undefined && raw !== null && String(raw).trim() !== '') {
    style = String(raw).trim().toLowerCase();
    if (FONT_STYLES.indexOf(style) < 0) throw badRequest('字体标识不合法：' + style, 'INVALID_FONT_STYLE');
  }
  await db.prepare('UPDATE users SET special_font_style = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?').bind(style, userId).run();
  return ok({ user_id: userId, special_font_style: style, scope: 'global' });
}

/**
 * GET /online-users?window=5&limit=50 —— 窗口内在线用户。
 * 数据源 presence 心跳（鉴权请求带 60 秒节流地更新），冻结账号不计入；
 * online_seconds 用 SQL 的 strftime 差值计算，规避时区问题。
 */
async function listOnlineUsers(db, url) {
  const windowMinutes = Math.min(1440, Math.max(1, queryInt(url, 'window', 5)));
  const limit = Math.min(200, Math.max(1, queryInt(url, 'limit', 50)));
  const windowAgo = '-' + windowMinutes + ' minutes';
  const [onlineResult, totalResult, itemsResult] = await db.batch([
    db.prepare(`SELECT COUNT(*) AS c FROM presence p JOIN users u ON u.id = p.user_id
      WHERE u.status = 'active' AND p.last_seen_at > datetime('now', ?)`).bind(windowAgo),
    db.prepare('SELECT COUNT(*) AS c FROM users'),
    db.prepare(`SELECT u.id, u.code_prefix, u.code_number, u.nickname, u.role, u.exp, u.avatar_url,
        p.last_seen_at, strftime('%s','now') - strftime('%s', p.last_seen_at) AS online_seconds
      FROM presence p JOIN users u ON u.id = p.user_id
      WHERE u.status = 'active' AND p.last_seen_at > datetime('now', ?)
      ORDER BY p.last_seen_at DESC, u.id ASC LIMIT ?`).bind(windowAgo, limit)
  ]);
  const onlineCount = Number((onlineResult.results && onlineResult.results[0] && onlineResult.results[0].c) || 0);
  const items = ((itemsResult.results) || []).map((row) => ({
    id: row.id,
    code: formatUserCode(row.code_prefix, row.code_number),
    nickname: row.nickname,
    role: row.role,
    level: levelProgress(row.exp).level,
    avatar_url: row.avatar_url || '',
    last_seen_at: row.last_seen_at,
    online_seconds: Number(row.online_seconds) || 0
  }));
  return ok({
    window: windowMinutes,
    total: onlineCount,
    onlineCount,
    totalUsers: Number((totalResult.results && totalResult.results[0] && totalResult.results[0].c) || 0),
    items
  });
}

/** 路由分发入口：命中返回 Response，未命中返回 null */
export async function handle(request, env, ctx, path, url) {
  const db = ctx.db;
  const method = request.method;
  const segments = String(path || '').split('/').filter(Boolean);
  const [first, second] = segments;
  // 后台全部接口仅开发者可访问（未登录 / 冻结 / 非开发者一律拦截）
  const developer = requireDeveloper(ctx.user);

  if (first === 'overview' && segments.length === 1 && method === 'GET') return adminOverview(db);
  if (first === 'settings') {
    if (segments.length === 1 && method === 'GET') return ok({ settings: await readSettings(db) });
    if (segments.length === 1 && method === 'PATCH') return patchSetting(db, request);
    if (segments.length === 2 && second === 'beta-mode' && method === 'POST') {
      const enabled = parseBoolField((await readJson(request)).enabled, '内测开关');
      await writeSetting(db, 'beta_mode', enabled ? '1' : '0');
      return ok({ beta_mode: enabled });
    }
    return null;
  }
  if (first === 'users') {
    if (segments.length === 1 && method === 'GET') return listUsers(db, url);
    if (segments.length === 3 && method === 'POST') {
      if (segments[2] === 'reset-password') return resetUserPassword(db, second, request);
      return handleUserAction(db, developer, second, segments[2], request);
    }
    return null;
  }
  if (first === 'codes' && second === 'check' && segments.length === 2 && method === 'GET') {
    const raw = queryString(url, 'number');
    if (!raw) throw badRequest('请提供要检测的编号', 'INVALID_CODE_NUMBER');
    return ok(await checkCodeNumber(db, assertCodeNumber(raw, '编号')));
  }
  if (first === 'invite-codes' && segments.length === 1) {
    if (method === 'GET') return listInviteCodes(db, url);
    if (method === 'POST') return ok({ invite: await createInviteCode(db, (await readJson(request)).number, developer.id) });
    return null;
  }
  if (first === 'nickname-requests') {
    if (segments.length === 1 && method === 'GET') {
      const status = queryString(url, 'status');
      const filtered = Boolean(status && ['pending', 'approved', 'rejected'].includes(status));
      return ok({ items: await loadNicknameRequests(db, filtered ? ' WHERE status = ?' : '', filtered ? [status] : []) });
    }
    if (segments.length === 3 && method === 'POST') {
      const approved = segments[2] === 'approve' ? true : segments[2] === 'reject' ? false : null;
      if (approved !== null) return reviewNicknameRequest(db, developer, second, approved, request);
    }
    return null;
  }
  if (first === 'pending' && segments.length === 1 && method === 'GET') return pendingCenter(db);
  if (first === 'boards' && segments.length === 3) {
    if (method === 'GET' && segments[2] === 'members') return listBoardMembers(db, second);
    if (method === 'POST' && segments[2] === 'font') return setBoardFont(db, second, request);
    if (method === 'POST' && (segments[2] === 'admin' || segments[2] === 'admins')) return setBoardAdmin(db, second, request);
  }
  if (first === 'online-users' && segments.length === 1 && method === 'GET') return listOnlineUsers(db, url);
  if (first === 'global-grants' && segments.length === 1 && method === 'GET') return listGlobalGrants(db, url);
  if (first === 'global-grants' && segments.length === 1 && method === 'POST') return setGlobalFont(db, request);
  return null;
}
