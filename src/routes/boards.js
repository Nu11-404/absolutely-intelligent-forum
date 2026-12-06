/**
 * src/routes/boards.js
 * 版块路由（base: /api/boards）：列表 / 详情 / 创建自建吧（成员限 1 个，管理员与开发者不限）/
 * 加入（自建吧需创建者同意）/ 退出 / 成员列表 / 加入申请审批 / 开发者审批待审自建吧。
 */
import {
  ok, created, paginated, readJson, parsePagination, requireString,
  badRequest, conflict, forbidden, notFound
} from '../utils/response.js';
import { requireUser, requireDeveloper, isAdmin, serializeUser } from '../middleware/auth.js';
/** 版块查询：latest_* 取该版块最新一条未删除帖子的标题与时间 */
const BOARD_SELECT = 'SELECT b.*, p.title AS latest_post_title, p.created_at AS latest_activity_at'
  + ' FROM boards b'
  + ' LEFT JOIN posts p ON p.id = ('
  + 'SELECT id FROM posts WHERE board_id = b.id AND is_deleted = 0 ORDER BY created_at DESC, id DESC LIMIT 1)';
const MEMBER_SELECT = 'SELECT u.*, m.is_board_admin, m.joined_at FROM board_members m'
  + ' JOIN users u ON u.id = m.user_id WHERE m.board_id = ?';
/** 该查看者能否看到版块内容（主吧公开；自建吧仅成员/创建者/管理员） */
function canViewBoardRow(row, user, joinedIds) {
  if (!row) return false;
  if (row.board_type === 'main') return true;
  if (!user) return false;
  if (isAdmin(user)) return true;
  if (Number(row.creator_id) === Number(user.id)) return true;
  return Array.isArray(joinedIds) && joinedIds.includes(Number(row.id));
}

/**
 * Board 对象序列化（契约 §3）；传入 boardStats 时附带 post_count / new_post_count（列表用，一次聚合）。
 * 对「无权查看内容的自建吧」，隐藏最新帖标题与活跃时间，避免向非成员泄漏帖子信息。
 */
function serializeBoard(row, boardStats, viewer = {}) {
  if (!row) return null;
  const visible = viewer.user === undefined ? true : canViewBoardRow(row, viewer.user, viewer.joinedIds);
  const data = {
    id: row.id, name: row.name, description: row.description || '', board_type: row.board_type, status: row.status,
    creator_id: row.creator_id, member_count: Number(row.member_count) || 0,
    latest_activity_at: visible ? (row.latest_activity_at || null) : null,
    latest_post_title: visible ? (row.latest_post_title || null) : null,
    reject_reason: row.reject_reason || null, created_at: row.created_at
  };
  if (boardStats) {
    const stat = boardStats.get(row.id);
    data.post_count = stat ? stat.total : 0;
    data.new_post_count = visible && stat ? stat.fresh : 0;
  }
  return data;
}
function toId(value) { const n = Number(value); return Number.isInteger(n) && n > 0 ? n : null; }
async function usersByIds(db, ids) {
  const unique = [...new Set(ids.filter((id) => Number.isInteger(id) && id > 0))];
  if (unique.length === 0) return new Map();
  const rows = await db.prepare('SELECT * FROM users WHERE id IN (' + unique.map(() => '?').join(', ') + ')').bind(...unique).all();
  return new Map(((rows && rows.results) || []).map((row) => [row.id, row]));
}
async function findBoard(db, id) { return await db.prepare(BOARD_SELECT + ' WHERE b.id = ?').bind(id).first(); }
async function requireBoardRow(db, id) {
  const row = await db.prepare('SELECT * FROM boards WHERE id = ?').bind(id).first();
  if (!row) throw notFound('版块不存在', 'BOARD_NOT_FOUND');
  return row;
}
async function syncMemberCount(db, boardId) {
  await db.prepare('UPDATE boards SET member_count = (SELECT COUNT(*) FROM board_members WHERE board_id = ?) WHERE id = ?').bind(boardId, boardId).run();
  const row = await db.prepare('SELECT member_count FROM boards WHERE id = ?').bind(boardId).first();
  return Number(row && row.member_count) || 0;
}
/** 版块管理权限：全区管理员 / 开发者（分区管理员机制已废弃，对任意版块生效） */
function isBoardAdmin(db, user, boardId) { return isAdmin(user); }
/** 可审批该版块加入申请的人：版块创建者 / 版块管理员 / 开发者 */
async function canReviewJoins(db, user, board) {
  if (!user) return false;
  if (board.creator_id === user.id) return true;
  return await isBoardAdmin(db, user, board.id);
}
async function findMembership(db, boardId, userId) {
  if (!userId) return null;
  return await db.prepare('SELECT board_id, is_board_admin FROM board_members WHERE board_id = ? AND user_id = ?').bind(boardId, userId).first();
}
async function findPendingJoin(db, boardId, userId) {
  if (!userId) return null;
  return await db.prepare("SELECT id FROM board_join_requests WHERE board_id = ? AND user_id = ? AND status = 'pending'").bind(boardId, userId).first();
}
async function countPendingJoins(db, boardId) {
  const row = await db.prepare("SELECT COUNT(*) AS total FROM board_join_requests WHERE board_id = ? AND status = 'pending'").bind(boardId).first();
  return Number(row && row.total) || 0;
}
/** GET / —— 主吧 + 自建吧（仅 approved）+ joinedIds + myPending + myJoinRequestIds + manageableIds */
async function listBoards(db, user) {
  const mainRows = await db.prepare(BOARD_SELECT + " WHERE b.status = 'approved' AND b.board_type = 'main' ORDER BY b.id ASC").all();
  const customRows = await db.prepare(BOARD_SELECT + " WHERE b.status = 'approved' AND b.board_type = 'custom' ORDER BY p.created_at DESC, b.id DESC").all();
  const mainList = (mainRows && mainRows.results) || [];
  const customList = (customRows && customRows.results) || [];
  // 一次聚合：总帖子数 + 我的「新帖子数」（排除本人发帖；访客时 fresh 恒为 0）
  const loggedIn = user ? 1 : 0;
  const viewerId = user ? user.id : -1;
  const watermark = user ? user.created_at : '9999-12-31 23:59:59';
  const countRows = await db.prepare(
    'SELECT p.board_id, COUNT(*) AS total,'
    + ' SUM(CASE WHEN ? = 1 AND p.author_id <> ? AND p.created_at > COALESCE(r.last_read_at, ?) THEN 1 ELSE 0 END) AS fresh'
    + ' FROM posts p LEFT JOIN board_reads r ON r.board_id = p.board_id AND r.user_id = ?'
    + ' WHERE p.is_deleted = 0 GROUP BY p.board_id'
  ).bind(loggedIn, viewerId, watermark, viewerId).all();
  const boardStats = new Map(((countRows && countRows.results) || []).map((row) => [row.board_id, { total: Number(row.total) || 0, fresh: Number(row.fresh) || 0 }]));
  // 「精华」主吧单独按可见性汇总统计（过滤当前用户无权查看的私密自建吧，口径同 posts.js 的 listPosts）
  const essenceBoard = mainList.find((row) => row.name === '精华');
  if (essenceBoard) {
    const filterPrivate = !isAdmin(user);
    const essenceSql = filterPrivate
      ? 'SELECT COUNT(*) AS total,'
        + ' SUM(CASE WHEN ? = 1 AND p.author_id <> ? AND COALESCE(p.essenced_at, p.created_at) > COALESCE(r.last_read_at, ?) THEN 1 ELSE 0 END) AS fresh'
        + ' FROM posts p JOIN boards b ON b.id = p.board_id'
        + ' LEFT JOIN board_members bm ON bm.board_id = p.board_id AND bm.user_id = ?'
        + ' LEFT JOIN board_reads r ON r.board_id = ? AND r.user_id = ?'
        + " WHERE p.is_deleted = 0 AND p.is_essence = 1 AND b.status = 'approved'"
        + " AND (b.board_type = 'main' OR bm.user_id IS NOT NULL OR b.creator_id = ?)"
      : 'SELECT COUNT(*) AS total,'
        + ' SUM(CASE WHEN ? = 1 AND p.author_id <> ? AND COALESCE(p.essenced_at, p.created_at) > COALESCE(r.last_read_at, ?) THEN 1 ELSE 0 END) AS fresh'
        + ' FROM posts p JOIN boards b ON b.id = p.board_id'
        + ' LEFT JOIN board_reads r ON r.board_id = ? AND r.user_id = ?'
        + " WHERE p.is_deleted = 0 AND p.is_essence = 1 AND b.status = 'approved'";
    const essenceBinds = filterPrivate
      ? [loggedIn, viewerId, watermark, user ? user.id : 0, essenceBoard.id, viewerId, viewerId]
      : [loggedIn, viewerId, watermark, essenceBoard.id, viewerId];
    const essenceStat = await db.prepare(essenceSql).bind(...essenceBinds).first();
    boardStats.set(essenceBoard.id, {
      total: Number(essenceStat && essenceStat.total) || 0,
      fresh: Number(essenceStat && essenceStat.fresh) || 0
    });
  }
  let joinedIds = []; let myPending = []; let myJoinRequestIds = []; let manageableIds = [];
  if (user) {
    const joined = await db.prepare('SELECT board_id FROM board_members WHERE user_id = ?').bind(user.id).all();
    joinedIds = ((joined && joined.results) || []).map((row) => row.board_id);
    // 自己提交、仍在待审的自建吧（前端展示「你的自建吧正在审核中」）
    const pendingRows = await db.prepare("SELECT id, name, description, status, created_at FROM boards WHERE creator_id = ? AND board_type = 'custom' AND status = 'pending' ORDER BY created_at DESC, id DESC").bind(user.id).all();
    myPending = ((pendingRows && pendingRows.results) || []).map((row) => ({ id: row.id, name: row.name, description: row.description || '', status: row.status, created_at: row.created_at }));
    // 我有 pending 加入申请的版块 id
    const requestRows = await db.prepare("SELECT board_id FROM board_join_requests WHERE user_id = ? AND status = 'pending'").bind(user.id).all();
    myJoinRequestIds = ((requestRows && requestRows.results) || []).map((row) => row.board_id);
    // 我能审批加入申请的版块 = 我创建的 custom 版块 ∪ 我是版块管理员的版块
    if (isAdmin(user)) {
      const onlineRows = await db.prepare("SELECT id FROM boards WHERE status = 'approved'").all();
      manageableIds = ((onlineRows && onlineRows.results) || []).map((row) => row.id);
    } else {
      const createdRows = await db.prepare("SELECT id FROM boards WHERE creator_id = ? AND board_type = 'custom' AND status <> 'dissolved'").bind(user.id).all();
      manageableIds = ((createdRows && createdRows.results) || []).map((row) => row.id);
    }
  }
  return {
    main: mainList.map((row) => serializeBoard(row, boardStats, { user, joinedIds })),
    custom: customList.map((row) => serializeBoard(row, boardStats, { user, joinedIds })),
    joinedIds, myPending, myJoinRequestIds, manageableIds };
}
/** 写入已读水位（幂等）：进吧即清零未读 */
async function touchBoardRead(db, user, boardId) {
  await db.prepare('INSERT INTO board_reads (user_id, board_id, last_read_at) VALUES (?, ?, CURRENT_TIMESTAMP) ON CONFLICT(user_id, board_id) DO UPDATE SET last_read_at = CURRENT_TIMESTAMP').bind(user.id, boardId).run();
}
/** POST /:id/read —— 前端主动清零未读（幂等，需登录） */
async function markBoardRead(db, user, boardId) {
  requireUser(user);
  const board = await requireBoardRow(db, boardId);
  if (board.status === 'dissolved') throw notFound('版块不存在或已解散', 'BOARD_NOT_FOUND');
  await touchBoardRead(db, user, boardId);
  return { read: true, board_id: boardId };
}
/** GET /:id —— 详情 + 前 24 位成员 + 身份 / 加入状态标记 */
async function getBoardDetail(db, user, boardId) {
  const row = await findBoard(db, boardId);
  if (!row) throw notFound('版块不存在', 'BOARD_NOT_FOUND');
  if (row.status === 'dissolved') throw notFound('版块不存在或已解散', 'BOARD_NOT_FOUND');
  const adminFlag = await isBoardAdmin(db, user, boardId);
  if (row.status !== 'approved' && !adminFlag) throw notFound('版块不存在或尚未通过审批', 'BOARD_NOT_FOUND');
  const membership = await findMembership(db, boardId, user && user.id);
  const memberRows = await db.prepare(MEMBER_SELECT + ' ORDER BY m.joined_at ASC, u.id ASC LIMIT 24').bind(boardId).all();
  const members = ((memberRows && memberRows.results) || []).map((member) => serializeUser(member, user, { is_board_admin: isAdmin(member), joined_at: member.joined_at }));
  let joinState = 'none';
  if (user && row.creator_id === user.id) joinState = 'creator';
  else if (membership) joinState = 'member';
  else if (user && (await findPendingJoin(db, boardId, user.id))) joinState = 'pending';
  // 待审申请数只对可管理者返回真实值
  const pendingJoinCount = (await canReviewJoins(db, user, row)) ? await countPendingJoins(db, boardId) : 0;
  if (user) await touchBoardRead(db, user, boardId).catch(() => {}); // 失败静默，不影响详情
  return {
    board: serializeBoard(row, undefined, { user, joinedIds: membership ? [boardId] : [] }),
    members, isMember: Boolean(membership), isBoardAdmin: adminFlag, canManage: adminFlag, joinState, pendingJoinCount };
}
/** POST / —— 创建自建吧：名称唯一；member 角色合计 ≤ 1 个，admin / developer 不限 */
async function createBoard(db, user, request) {
  requireUser(user);
  const body = await readJson(request); const name = requireString(body.name, '版块名称', { min: 2, max: 20 });
  const description = typeof body.description === 'string' ? body.description.trim().slice(0, 200) : '';
  const duplicated = await db.prepare('SELECT id FROM boards WHERE name = ?').bind(name).first();
  if (duplicated) throw conflict('该版块名称已被占用', 'BOARD_NAME_TAKEN');
  if (user.role === 'member') {
    const quota = await db.prepare("SELECT COUNT(*) AS total FROM boards WHERE creator_id = ? AND board_type = 'custom' AND status IN ('pending', 'approved')").bind(user.id).first();
    if ((Number(quota && quota.total) || 0) >= 1) throw forbidden('自建吧配额已用尽（每位成员最多创建 1 个自建吧）', 'BOARD_QUOTA_EXCEEDED');
  }
  await db.prepare("INSERT INTO boards (name, description, board_type, creator_id, status, member_count) VALUES (?, ?, 'custom', ?, 'pending', 1)").bind(name, description, user.id).run();
  const row = await db.prepare('SELECT * FROM boards WHERE name = ?').bind(name).first();
  await db.prepare('INSERT OR IGNORE INTO board_members (board_id, user_id) VALUES (?, ?)').bind(row.id, user.id).run();
  await syncMemberCount(db, row.id);
  return serializeBoard(await findBoard(db, row.id));
}
/** POST /:id/join —— 已是成员幂等；主吧 / 创建者 / 管理员直接加入；自建吧其他人写待审申请 */
async function joinBoard(db, user, boardId) {
  requireUser(user);
  const board = await requireBoardRow(db, boardId);
  if (board.status !== 'approved') throw forbidden('该版块尚未通过审批，暂时无法加入', 'BOARD_NOT_APPROVED');
  const membership = await findMembership(db, boardId, user.id);
  if (membership) return { joined: true, state: 'member', member_count: await syncMemberCount(db, boardId) };
  if (board.board_type === 'main' || board.creator_id === user.id || isAdmin(user)) {
    await db.prepare('INSERT OR IGNORE INTO board_members (board_id, user_id) VALUES (?, ?)').bind(boardId, user.id).run();
    return { joined: true, state: 'member', member_count: await syncMemberCount(db, boardId) };
  }
  // 自建吧加入需创建者同意：被拒后重新申请用 upsert 复位为 pending
  await db.prepare(
    "INSERT INTO board_join_requests (board_id, user_id, status) VALUES (?, ?, 'pending')"
      + " ON CONFLICT(board_id, user_id) DO UPDATE SET status = 'pending', reviewed_by = NULL, reviewed_at = NULL"
  ).bind(boardId, user.id).run();
  return { joined: false, state: 'pending', member_count: await syncMemberCount(db, boardId) };
}
/** DELETE /:id/join —— 取消待审申请；若已是成员则退出 */
async function cancelJoin(db, user, boardId) {
  requireUser(user);
  await requireBoardRow(db, boardId); const pending = await findPendingJoin(db, boardId, user.id);
  if (pending) await db.prepare('DELETE FROM board_join_requests WHERE id = ?').bind(pending.id).run();
  const membership = await findMembership(db, boardId, user.id);
  if (membership) await db.prepare('DELETE FROM board_members WHERE board_id = ? AND user_id = ?').bind(boardId, user.id).run();
  return { joined: false, state: 'none', member_count: await syncMemberCount(db, boardId) };
}
/** DELETE /:id —— 开发者解散自建吧：软删除，保留历史数据但全站不可见 */
async function dissolveBoard(db, boardId) {
  const board = await requireBoardRow(db, boardId);
  if (board.board_type !== 'custom') throw badRequest('四大主吧不可删除', 'MAIN_BOARD_PROTECTED');
  if (board.status === 'dissolved') throw conflict('该自建吧已解散', 'BOARD_ALREADY_DISSOLVED');
  const members = await db.prepare('SELECT COUNT(*) AS total FROM board_members WHERE board_id = ?').bind(boardId).first();
  const posts = await db.prepare('SELECT COUNT(*) AS total FROM posts WHERE board_id = ? AND is_deleted = 0').bind(boardId).first();
  await db.batch([
    // 解散后成员与计数一并归零，避免 member_count 残留
    db.prepare("UPDATE boards SET status = 'dissolved', member_count = 0 WHERE id = ?").bind(boardId),
    db.prepare('DELETE FROM board_members WHERE board_id = ?').bind(boardId),
    db.prepare('DELETE FROM board_join_requests WHERE board_id = ?').bind(boardId),
    db.prepare('UPDATE posts SET is_deleted = 1, updated_at = CURRENT_TIMESTAMP WHERE board_id = ?').bind(boardId),
    db.prepare("UPDATE announcements SET status = 'rejected' WHERE board_id = ?").bind(boardId)
  ]);
  return { dissolved: true, board_id: boardId, removed_members: Number(members && members.total) || 0, removed_posts: Number(posts && posts.total) || 0 };
}
/** POST /:id/leave —— 退出版块（主吧同样允许退出） */
async function leaveBoard(db, user, boardId) {
  requireUser(user);
  await requireBoardRow(db, boardId);
  await db.prepare('DELETE FROM board_members WHERE board_id = ? AND user_id = ?').bind(boardId, user.id).run();
  return { joined: false, member_count: await syncMemberCount(db, boardId) };
}
/** GET /:id/members —— 分页成员列表，版块管理员排在最前 */
async function listMembers(db, user, boardId, url) {
  const board = await requireBoardRow(db, boardId); if (board.status === 'dissolved') throw notFound('版块不存在或已解散', 'BOARD_NOT_FOUND');
  const { page, pageSize, limit, offset } = parsePagination(url, { defaultPageSize: 20, maxPageSize: 50 });
  const totalRow = await db.prepare('SELECT COUNT(*) AS total FROM board_members WHERE board_id = ?').bind(boardId).first();
  const rows = await db.prepare(MEMBER_SELECT + ' ORDER BY m.joined_at ASC, u.id ASC LIMIT ? OFFSET ?').bind(boardId, limit, offset).all();
  const items = ((rows && rows.results) || []).map((member) => serializeUser(member, user, { is_board_admin: isAdmin(member), joined_at: member.joined_at }));
  return paginated(items, { page, pageSize, total: Number(totalRow && totalRow.total) || 0 });
}
/** GET /:id/join-requests —— 待审加入申请（可见者：创建者 / 版块管理员 / 开发者） */
async function listJoinRequests(db, user, boardId) {
  requireUser(user);
  const board = await requireBoardRow(db, boardId); if (board.status === 'dissolved') throw notFound('版块不存在或已解散', 'BOARD_NOT_FOUND');
  if (!(await canReviewJoins(db, user, board))) throw forbidden('仅版块创建者、版块管理员或开发者可查看加入申请', 'JOIN_REVIEW_FORBIDDEN');
  const rows = await db.prepare("SELECT * FROM board_join_requests WHERE board_id = ? AND status = 'pending' ORDER BY created_at ASC, id ASC").bind(boardId).all();
  const list = (rows && rows.results) || []; const userMap = await usersByIds(db, list.map((row) => row.user_id));
  return { items: list.map((row) => ({ id: row.id, user: serializeUser(userMap.get(row.user_id) || null, user), created_at: row.created_at })) };
}
/** POST /:id/join-requests/:requestId —— 审批加入申请（approve 通过并加入 / reject 拒绝） */
async function reviewJoinRequest(db, user, boardId, requestId, request) {
  requireUser(user);
  const board = await requireBoardRow(db, boardId);
  if (!(await canReviewJoins(db, user, board))) throw forbidden('仅版块创建者、版块管理员或开发者可审批加入申请', 'JOIN_REVIEW_FORBIDDEN');
  const row = await db.prepare('SELECT * FROM board_join_requests WHERE id = ? AND board_id = ?').bind(requestId, boardId).first();
  if (!row) throw notFound('加入申请不存在', 'JOIN_REQUEST_NOT_FOUND');
  if (row.status !== 'pending') throw conflict('该加入申请已处理', 'JOIN_REQUEST_HANDLED');
  const body = await readJson(request); const action = body.action === 'approve' || body.action === 'reject' ? body.action : null;
  if (!action) throw badRequest('action 只能是 approve 或 reject', 'INVALID_JOIN_ACTION');
  // 事务：approve 先写入 board_members，再更新申请状态
  const statements = [db.prepare('UPDATE board_join_requests SET status = ?, reviewed_by = ?, reviewed_at = CURRENT_TIMESTAMP WHERE id = ?')
    .bind(action === 'approve' ? 'approved' : 'rejected', user.id, requestId)];
  if (action === 'approve') statements.unshift(db.prepare('INSERT OR IGNORE INTO board_members (board_id, user_id) VALUES (?, ?)').bind(boardId, row.user_id));
  await db.batch(statements); const memberCount = await syncMemberCount(db, boardId);
  const fresh = await db.prepare('SELECT * FROM board_join_requests WHERE id = ?').bind(requestId).first();
  const requestUser = await db.prepare('SELECT * FROM users WHERE id = ?').bind(fresh.user_id).first();
  return {
    request: { id: fresh.id, board_id: fresh.board_id, status: fresh.status, reviewed_by: fresh.reviewed_by, reviewed_at: fresh.reviewed_at, created_at: fresh.created_at, user: serializeUser(requestUser, user) },
    member_count: memberCount };
}
/** GET /pending —— 全站待审自建吧（开发者审批台） */
async function listPendingBoards(db) {
  const rows = await db.prepare(BOARD_SELECT + " WHERE b.status = 'pending' ORDER BY b.created_at ASC, b.id ASC").all();
  return ((rows && rows.results) || []).map(serializeBoard);
}
/** POST /:id/approve —— 批准自建吧，同时确保创建者在成员表中 */
async function approveBoard(db, boardId) {
  const board = await requireBoardRow(db, boardId);
  await db.prepare("UPDATE boards SET status = 'approved', reject_reason = NULL WHERE id = ?").bind(boardId).run();
  await db.prepare('INSERT OR IGNORE INTO board_members (board_id, user_id) VALUES (?, ?)').bind(boardId, board.creator_id).run();
  await syncMemberCount(db, boardId);
  return serializeBoard(await findBoard(db, boardId));
}
/** POST /:id/reject —— 驳回自建吧，记录驳回理由 */
async function rejectBoard(db, boardId, request) {
  await requireBoardRow(db, boardId); const body = await readJson(request).catch(() => ({}));
  const reason = typeof body.reason === 'string' && body.reason.trim() ? body.reason.trim().slice(0, 200) : null;
  await db.prepare("UPDATE boards SET status = 'rejected', reject_reason = ? WHERE id = ?").bind(reason, boardId).run();
  return serializeBoard(await findBoard(db, boardId));
}
/** 路由入口（index.js 契约）：已处理返回 Response，未命中返回 null */
export async function handle(request, env, ctx, path, url) {
  const db = ctx.db; const user = ctx.user; const method = request.method.toUpperCase();
  const segments = path ? path.split('/').filter(Boolean) : [];
  if (segments.length === 0) {
    if (method === 'GET') return ok(await listBoards(db, user));
    if (method === 'POST') return created({ board: await createBoard(db, user, request) });
    return null;
  }
  if (segments.length === 1 && segments[0] === 'pending' && method === 'GET') {
    requireDeveloper(user);
    return ok({ items: await listPendingBoards(db) });
  }
  const boardId = toId(segments[0]);
  if (!boardId) return null;
  if (segments.length === 1) {
    if (method === 'GET') return ok(await getBoardDetail(db, user, boardId));
    if (method === 'DELETE') { requireDeveloper(user); return ok(await dissolveBoard(db, boardId)); }
    return null;
  }
  if (segments.length === 2) {
    const action = segments[1];
    if (action === 'read' && method === 'POST') return ok(await markBoardRead(db, user, boardId));
    if (action === 'join' && method === 'POST') return ok(await joinBoard(db, user, boardId));
    if (action === 'join' && method === 'DELETE') return ok(await cancelJoin(db, user, boardId));
    if (action === 'leave' && method === 'POST') return ok(await leaveBoard(db, user, boardId));
    if (action === 'members' && method === 'GET') return await listMembers(db, user, boardId, url);
    if (action === 'join-requests' && method === 'GET') return ok(await listJoinRequests(db, user, boardId));
    if (action === 'approve' && method === 'POST') {
      requireDeveloper(user);
      return ok({ board: await approveBoard(db, boardId) });
    }
    if (action === 'reject' && method === 'POST') {
      requireDeveloper(user);
      return ok({ board: await rejectBoard(db, boardId, request) });
    }
    return null;
  }
  if (segments.length === 3 && segments[1] === 'join-requests' && method === 'POST') {
    const requestId = toId(segments[2]);
    return requestId ? ok(await reviewJoinRequest(db, user, boardId, requestId, request)) : null;
  }
  return null;
}