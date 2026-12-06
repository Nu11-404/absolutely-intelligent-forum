/**
 * src/routes/announcements.js
 * 公告路由（base: /api/announcements）
 * 发布（版块级直接发布 / 年级等级级需开发者审批）/ 列表 / 详情 /
 * 待审列表 / 批准 / 驳回 / 删除
 */
import {
  ok,
  created,
  readJson,
  queryString,
  queryInt,
  requireString,
  badRequest,
  forbidden,
  notFound
} from '../utils/response.js';
import { requireUser, requireDeveloper, isAdmin, isDeveloper, serializeUser } from '../middleware/auth.js';

/** 公告查询：附带版块名称，作者信息由 usersByIds 批量补齐 */
const ANNOUNCEMENT_SELECT = 'SELECT a.*, b.name AS board_name'
  + ' FROM announcements a LEFT JOIN boards b ON b.id = a.board_id';

const SCOPE_TYPES = ['board', 'grade_level'];
/** 列表可筛选的状态（deleted 不对外暴露） */
const LIST_STATUSES = ['published', 'pending', 'rejected'];

/** 路径段转正整数（非法返回 null） */
function toId(value) {
  const n = Number(value);
  return Number.isInteger(n) && n > 0 ? n : null;
}

/** 批量取用户行，返回 id → row 的 Map */
async function usersByIds(db, ids) {
  const unique = [...new Set(ids.filter((id) => Number.isInteger(id) && id > 0))];
  if (unique.length === 0) return new Map();
  const holders = unique.map(() => '?').join(', ');
  const rows = await db.prepare('SELECT * FROM users WHERE id IN (' + holders + ')').bind(...unique).all();
  return new Map(((rows && rows.results) || []).map((row) => [row.id, row]));
}

/** Announcement 对象序列化 */
function serializeAnnouncement(row, authorRow, viewer) {
  return {
    id: row.id,
    author_id: row.author_id,
    author: serializeUser(authorRow || null, viewer),
    board_id: row.board_id === null || row.board_id === undefined ? null : row.board_id,
    board_name: row.board_name || null,
    title: row.title,
    content: row.content,
    scope_type: row.scope_type,
    status: row.status,
    is_pinned: row.is_pinned === 1,
    reviewed_by: row.reviewed_by || null,
    reject_reason: row.reject_reason || null,
    reviewed_at: row.reviewed_at || null,
    created_at: row.created_at
  };
}

/** 版块可见性：主吧公开；自建吧仅 成员 / 创建者 / 管理员与开发者 可见 */
async function boardVisibility(db, user, boardId) {
  const board = await db.prepare('SELECT id, name, board_type, creator_id, status FROM boards WHERE id = ?').bind(boardId).first();
  if (!board) return { board: null, canView: false };
  if (board.status !== 'approved') return { board, canView: false }; // 待审 / 已驳回 / 已解散一律不可见
  if (board.board_type === 'main') return { board, canView: true };
  if (!user) return { board, canView: false };
  if (isAdmin(user) || board.creator_id === user.id) return { board, canView: true };
  return { board, canView: Boolean(await db.prepare('SELECT board_id FROM board_members WHERE board_id = ? AND user_id = ?').bind(boardId, user.id).first()) };
}

/** 批量序列化公告（一次性补齐作者） */
async function serializeAnnouncements(db, rows, viewer) {
  const authors = await usersByIds(db, rows.map((row) => row.author_id));
  return rows.map((row) => serializeAnnouncement(row, authors.get(row.author_id), viewer));
}

/** GET / —— 已发布公告（支持 board_id / scope_type / limit） */
async function listAnnouncements(db, user, url) {
  const where = [];
  const binds = [];
  const statusFilter = queryString(url, 'status');
  if (!statusFilter) {
    where.push("a.status = 'published'");
  } else if (!LIST_STATUSES.includes(statusFilter)) {
    throw badRequest('status 只能是 published / pending / rejected', 'INVALID_ANNOUNCEMENT_STATUS');
  } else {
    if (statusFilter !== 'published' && !isAdmin(user)) throw forbidden('仅管理员或开发者可查看未发布公告', 'ANNOUNCEMENT_STATUS_FORBIDDEN');
    where.push('a.status = ?');
    binds.push(statusFilter);
  }

  const boardId = queryInt(url, 'board_id', null);
  let filterPrivate = !isAdmin(user);
  if (boardId) {
    const visibility = await boardVisibility(db, user, boardId);
    if (!visibility.board) throw notFound('版块不存在', 'BOARD_NOT_FOUND');
    if (!visibility.canView) throw forbidden('加入该版块后才能查看内容', 'BOARD_PRIVATE');
    where.push('a.board_id = ?');
    binds.push(boardId);
    filterPrivate = false;
  }
  let joinSql = ''; const joinBinds = [];
  if (filterPrivate) {
    // 全站公告栏：过滤掉属于不可见自建吧的版块公告
    joinSql = ' LEFT JOIN board_members bm ON bm.board_id = a.board_id AND bm.user_id = ?';
    joinBinds.push(user ? user.id : 0);
    where.push("(a.board_id IS NULL OR (b.status = 'approved' AND (b.board_type = 'main' OR bm.user_id IS NOT NULL OR b.creator_id = ?)))");
    binds.push(user ? user.id : -1);
  }

  const scopeType = queryString(url, 'scope_type');
  if (scopeType) {
    if (!SCOPE_TYPES.includes(scopeType)) throw badRequest('scope_type 只能是 board 或 grade_level', 'INVALID_SCOPE_TYPE');
    where.push('a.scope_type = ?');
    binds.push(scopeType);
  }

  let limit = queryInt(url, 'limit', 20);
  limit = Math.min(200, Math.max(1, limit || 20));

  const rows = await db.prepare(
    ANNOUNCEMENT_SELECT + joinSql + ' WHERE ' + where.join(' AND ')
      + ' ORDER BY a.is_pinned DESC, a.created_at DESC, a.id DESC LIMIT ?'
  ).bind(...joinBinds, ...binds, limit).all();
  return { items: await serializeAnnouncements(db, (rows && rows.results) || [], user) };
}

/** GET /:id —— 详情（未发布的公告仅作者与开发者可见） */
async function getAnnouncement(db, user, id) {
  const row = await db.prepare(ANNOUNCEMENT_SELECT + ' WHERE a.id = ?').bind(id).first();
  if (!row || row.status === 'deleted') throw notFound('公告不存在', 'ANNOUNCEMENT_NOT_FOUND');
  const visible = row.status === 'published'
    || isDeveloper(user)
    || Boolean(user && user.id === row.author_id);
  if (!visible) throw notFound('公告不存在', 'ANNOUNCEMENT_NOT_FOUND');
  if (row.board_id !== null && row.board_id !== undefined && !(await boardVisibility(db, user, row.board_id)).canView) {
    throw forbidden('加入该版块后才能查看内容', 'BOARD_PRIVATE');
  }
  const authorRow = await db.prepare('SELECT * FROM users WHERE id = ?').bind(row.author_id).first();
  return { announcement: serializeAnnouncement(row, authorRow, user) };
}

/** POST / —— 发布公告（管理员需对自己管理的版块发；年级等级级走开发者审批） */
async function createAnnouncement(db, user, request) {
  requireUser(user);
  const body = await readJson(request);
  const scopeType = typeof body.scope_type === 'string' && body.scope_type.trim() ? body.scope_type.trim() : 'board';
  if (!SCOPE_TYPES.includes(scopeType)) throw badRequest('scope_type 只能是 board 或 grade_level', 'INVALID_SCOPE_TYPE');
  const title = requireString(body.title, '公告标题', { min: 2, max: 120 });
  const content = requireString(body.content, '公告内容', { min: 1, max: 10000 });

  let boardId = null;
  let status = 'published';

  if (scopeType === 'board') {
    boardId = toId(body.board_id);
    if (!boardId) throw badRequest('版块公告必须指定 board_id', 'INVALID_BOARD_ID');
    const board = await db.prepare('SELECT id, name, creator_id FROM boards WHERE id = ?').bind(boardId).first();
    if (!board) throw notFound('版块不存在', 'BOARD_NOT_FOUND');
    // 全区管理员 / 开发者 / 版块创建者可发布版块公告（分区管理员机制已废弃）
    if (!isAdmin(user) && board.creator_id !== user.id) throw forbidden('只能在自己管理的版块发布公告', 'BOARD_ADMIN_ONLY');
  } else {
    // 年级 / 等级级公告：仅管理员与开发者可发，非开发者发布需开发者审批
    if (!isAdmin(user)) throw forbidden('仅管理员或开发者可发布公告', 'ADMIN_ONLY');
    if (!isDeveloper(user)) status = 'pending';
  }

  const inserted = await db.prepare(
    'INSERT INTO announcements (author_id, board_id, title, content, scope_type, status, is_pinned)'
      + ' VALUES (?, ?, ?, ?, ?, ?, 1)'
  ).bind(user.id, boardId, title, content, scopeType, status).run();
  const id = Number(inserted && inserted.meta && inserted.meta.last_row_id);
  const row = await db.prepare(ANNOUNCEMENT_SELECT + ' WHERE a.id = ?').bind(id).first();
  return { announcement: serializeAnnouncement(row, user, user) };
}

/** GET /pending —— 待审核公告（开发者） */
async function listPendingAnnouncements(db, user) {
  const rows = await db.prepare(
    ANNOUNCEMENT_SELECT + " WHERE a.status = 'pending' ORDER BY a.created_at ASC, a.id ASC"
  ).all();
  return { items: await serializeAnnouncements(db, (rows && rows.results) || [], user) };
}

/** POST /:id/approve | /:id/reject —— 审批公告 */
async function reviewAnnouncement(db, user, id, request, approve) {
  const row = await db.prepare('SELECT * FROM announcements WHERE id = ?').bind(id).first();
  if (!row) throw notFound('公告不存在', 'ANNOUNCEMENT_NOT_FOUND');
  if (row.status !== 'pending') throw badRequest('该公告不在待审核状态', 'ANNOUNCEMENT_NOT_PENDING');

  const body = await readJson(request).catch(() => ({}));
  const reason = typeof body.reason === 'string' && body.reason.trim() ? body.reason.trim().slice(0, 200) : null;

  await db.prepare(
    'UPDATE announcements SET status = ?, reviewed_by = ?, reject_reason = ?, reviewed_at = CURRENT_TIMESTAMP WHERE id = ?'
  ).bind(approve ? 'published' : 'rejected', user.id, approve ? null : reason, id).run();

  const fresh = await db.prepare(ANNOUNCEMENT_SELECT + ' WHERE a.id = ?').bind(id).first();
  const authorRow = await db.prepare('SELECT * FROM users WHERE id = ?').bind(fresh.author_id).first();
  return { announcement: serializeAnnouncement(fresh, authorRow, user) };
}

/** PATCH /:id —— 作者或开发者修改公告；非开发者改 grade_level 公告需重新审批 */
async function updateAnnouncement(db, user, id, request) {
  requireUser(user);
  const row = await db.prepare('SELECT * FROM announcements WHERE id = ?').bind(id).first();
  if (!row || row.status === 'deleted') throw notFound('公告不存在', 'ANNOUNCEMENT_NOT_FOUND');
  if (row.author_id !== user.id && !isDeveloper(user)) throw forbidden('只能修改自己发布的公告', 'ANNOUNCEMENT_FORBIDDEN');
  const body = await readJson(request);
  const hasTitle = body.title !== undefined && body.title !== null;
  const hasContent = body.content !== undefined && body.content !== null;
  if (!hasTitle && !hasContent) throw badRequest('请至少提供 title 或 content', 'ANNOUNCEMENT_NO_CHANGE');
  const title = hasTitle ? requireString(body.title, '公告标题', { min: 2, max: 120 }) : row.title;
  const content = hasContent ? requireString(body.content, '公告内容', { min: 1, max: 5000 }) : row.content;
  // 开发者编辑保持原状态；作者非开发者改 grade_level 公告需重新审批，版块公告保持已发布
  const status = isDeveloper(user) ? row.status : row.scope_type === 'board' ? 'published' : 'pending';
  const reReview = status === 'pending' && row.status !== 'pending';
  await db.prepare('UPDATE announcements SET title = ?, content = ?, status = ?, reject_reason = ?, reviewed_by = ?, reviewed_at = ? WHERE id = ?')
    .bind(title, content, status, reReview ? null : row.reject_reason, reReview ? null : row.reviewed_by, reReview ? null : row.reviewed_at, id).run();
  const fresh = await db.prepare(ANNOUNCEMENT_SELECT + ' WHERE a.id = ?').bind(id).first();
  const authorRow = await db.prepare('SELECT * FROM users WHERE id = ?').bind(fresh.author_id).first();
  return { announcement: serializeAnnouncement(fresh, authorRow, user) };
}

/** DELETE /:id —— 作者本人或开发者软删除公告（status='deleted'，列表/详情均不再出现） */
async function deleteAnnouncement(db, user, id) {
  requireUser(user);
  const row = await db.prepare('SELECT * FROM announcements WHERE id = ?').bind(id).first();
  if (!row || row.status === 'deleted') throw notFound('公告不存在', 'ANNOUNCEMENT_NOT_FOUND');
  if (row.author_id !== user.id && !isDeveloper(user)) {
    throw forbidden('只能删除自己发布的公告', 'ANNOUNCEMENT_DELETE_FORBIDDEN');
  }
  await db.prepare("UPDATE announcements SET status = 'deleted' WHERE id = ?").bind(id).run();
  return { deleted: true };
}

/**
 * 路由入口（index.js 契约）
 * @returns {Promise<Response|null>}
 */
export async function handle(request, env, ctx, path, url) {
  const db = ctx.db;
  const user = ctx.user;
  const method = request.method.toUpperCase();
  const segments = path ? path.split('/').filter(Boolean) : [];

  if (segments.length === 0) {
    if (method === 'GET') return ok(await listAnnouncements(db, user, url));
    if (method === 'POST') return created(await createAnnouncement(db, user, request));
    return null;
  }

  if (segments.length === 1 && segments[0] === 'pending' && method === 'GET') {
    requireDeveloper(user);
    return ok(await listPendingAnnouncements(db, user));
  }

  const id = toId(segments[0]);
  if (!id) return null;

  if (segments.length === 1) {
    if (method === 'GET') return ok(await getAnnouncement(db, user, id));
    if (method === 'PATCH') return ok(await updateAnnouncement(db, user, id, request));
    if (method === 'DELETE') return ok(await deleteAnnouncement(db, user, id));
    return null;
  }

  if (segments.length === 2 && method === 'POST') {
    if (segments[1] === 'approve') {
      requireDeveloper(user);
      return ok(await reviewAnnouncement(db, user, id, request, true));
    }
    if (segments[1] === 'reject') {
      requireDeveloper(user);
      return ok(await reviewAnnouncement(db, user, id, request, false));
    }
  }

  return null;
}