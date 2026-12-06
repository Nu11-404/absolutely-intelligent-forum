/**
 * src/routes/notifications.js
 * 互动消息（评论 / 回复 / 点赞 / 关注）+ 系统通知 + 站内私信。
 *
 * 设计要点：评论/回复从 comments、点赞从 post_likes、关注从 follows 实时推导；
 * 按分类独立水位记录在 interaction_category_reads（无记录时回退旧表 interaction_reads）；
 * 系统通知（AI 审核拦截与人工复核结果等）存储在 system_notifications，按 is_read 精确计数。
 *
 * 接口：
 *   GET  /api/notifications?limit=50&filter=all|comment|reply|like|follow|system
 *   GET  /api/notifications/unread-count
 *   POST /api/notifications/read       { category?: 'all' | 'replies' | 'likes' | 'follows' | 'system' }
 *   POST /api/messages                 发私信
 *   GET  /api/messages/conversations   会话列表（最多 50 个）
 *   GET  /api/messages/unread-count    私信未读总数
 *   GET  /api/messages/:code           与某人的对话（最近 100 条，正序；并标记已读）
 */
import { ok, created, unauthorized, badRequest, notFound, readJson, requireString } from '../utils/response.js';
import { normalizeCodeNumber } from '../utils/idGenerator.js';
import { levelProgress } from '../utils/expEngine.js';
const DEFAULT_LIMIT = 50;
const MAX_LIMIT = 100;
const EXCERPT_LENGTH = 80;
const UPSERT_CATEGORY_READ_SQL = `
  INSERT INTO interaction_category_reads (user_id, category, last_read_at) VALUES (?, ?, CURRENT_TIMESTAMP)
  ON CONFLICT(user_id, category) DO UPDATE SET last_read_at = CURRENT_TIMESTAMP
`;
const UPSERT_LEGACY_READ_SQL = `
  INSERT INTO interaction_reads (user_id, last_read_at) VALUES (?, CURRENT_TIMESTAMP)
  ON CONFLICT(user_id) DO UPDATE SET last_read_at = CURRENT_TIMESTAMP
`;
/** 从用户行生成对外展示信息（不泄露真实姓名/班级等隐私字段） */
function briefUser(row, prefix = 'from_') {
  if (!row || row[prefix + 'id'] === null) return null;
  return {
    code: row[prefix + 'code'] || '',
    nickname: row[prefix + 'nickname'] || '',
    // 等级按累计 EXP 实时推算（users.level 列可能过期）
    level: levelProgress(Number(row[prefix + 'exp']) || 0).level,
    role: row[prefix + 'role'] || 'member'
  };
}
/** 截断正文作为摘要 */
function excerpt(text) {
  const plain = String(text || '').replace(/\s+/g, ' ').trim();
  return plain.length > EXCERPT_LENGTH ? plain.slice(0, EXCERPT_LENGTH) + '…' : plain;
}
/** 消息类型映射到独立已读分类 */
function categoryOfType(type) {
  if (type === 'comment' || type === 'reply') return 'replies';
  if (type === 'like') return 'likes';
  if (type === 'follow') return 'follows';
  return 'system';
}
/** 读取各分类独立已读水位；某分类无记录时回退旧表 interaction_reads.last_read_at */
async function readCategoryWatermarks(db, userId) {
  const [legacyRes, catRes] = await db.batch([
    db.prepare('SELECT last_read_at FROM interaction_reads WHERE user_id = ?').bind(userId),
    db.prepare('SELECT category, last_read_at FROM interaction_category_reads WHERE user_id = ?').bind(userId)
  ]);
  const legacyRow = legacyRes && legacyRes.results && legacyRes.results[0];
  const fallback = legacyRow && legacyRow.last_read_at ? legacyRow.last_read_at : null;
  const map = { replies: fallback, likes: fallback, follows: fallback, system: fallback };
  const rows = (catRes && catRes.results) || [];
  for (const row of rows) {
    if (row && row.category && row.last_read_at && Object.prototype.hasOwnProperty.call(map, row.category)) {
      map[row.category] = row.last_read_at;
    }
  }
  return map;
}
/**
 * 查询互动消息。
 * 统一列顺序：id, type, created_at, post_id, post_title, board_name, content, 作者信息...
 */
async function queryInteractions(db, userId, limit) {
  // 评论通知：别人评论了我的帖子（排除我自己），且帖子、评论都未删除
  const commentSql = `
    SELECT c.id AS id, 'comment' AS type, c.created_at AS created_at,
           p.id AS post_id, p.title AS post_title, b.name AS board_name, c.content AS content,
           u.id AS from_id, u.code_prefix || '-' || u.code_number AS from_code,
           u.nickname AS from_nickname, u.exp AS from_exp, u.role AS from_role
      FROM comments c
      JOIN posts p ON p.id = c.post_id
      LEFT JOIN boards b ON b.id = p.board_id
      JOIN users u ON u.id = c.author_id
     WHERE p.author_id = ?
       AND p.is_deleted = 0
       AND c.is_deleted = 0
       AND c.author_id <> ?
       AND NOT EXISTS (
         SELECT 1 FROM comments pc
          WHERE pc.id = c.quote_comment_id AND pc.author_id = p.author_id AND pc.is_deleted = 0
       )
  `;
  // 回复通知：别人的评论引用了我写的评论（同一条评论若我既是被引者也是帖子作者，按回复优先）
  const replySql = `
    SELECT c.id AS id, 'reply' AS type, c.created_at AS created_at,
           p.id AS post_id, p.title AS post_title, b.name AS board_name, c.content AS content,
           u.id AS from_id, u.code_prefix || '-' || u.code_number AS from_code,
           u.nickname AS from_nickname, u.exp AS from_exp, u.role AS from_role
      FROM comments c
      JOIN comments pc ON pc.id = c.quote_comment_id
      JOIN posts p ON p.id = c.post_id
      LEFT JOIN boards b ON b.id = p.board_id
      JOIN users u ON u.id = c.author_id
     WHERE pc.author_id = ?
       AND pc.is_deleted = 0
       AND c.is_deleted = 0
       AND p.is_deleted = 0
       AND c.author_id <> ?
  `;
  // 点赞通知：别人点赞了我的帖子（排除自己点的）
  const likeSql = `
    SELECT l.rowid AS id, 'like' AS type, l.created_at AS created_at,
           p.id AS post_id, p.title AS post_title, b.name AS board_name, '' AS content,
           u.id AS from_id, u.code_prefix || '-' || u.code_number AS from_code,
           u.nickname AS from_nickname, u.exp AS from_exp, u.role AS from_role
      FROM post_likes l
      JOIN posts p ON p.id = l.post_id
      LEFT JOIN boards b ON b.id = p.board_id
      JOIN users u ON u.id = l.user_id
     WHERE p.author_id = ? AND p.is_deleted = 0 AND l.user_id <> ?
     ORDER BY l.created_at DESC, l.rowid DESC
     LIMIT ?
  `;
  // 关注通知：别人关注了我
  const followSql = `
    SELECT f.rowid AS id, 'follow' AS type, f.created_at AS created_at,
           NULL AS post_id, NULL AS post_title, NULL AS board_name, '' AS content,
           u.id AS from_id, u.code_prefix || '-' || u.code_number AS from_code,
           u.nickname AS from_nickname, u.exp AS from_exp, u.role AS from_role
      FROM follows f
      JOIN users u ON u.id = f.follower_id
     WHERE f.following_id = ?
     ORDER BY f.created_at DESC, f.rowid DESC
     LIMIT ?
  `;
  const sql = `SELECT * FROM (${replySql} UNION ALL ${commentSql}) ORDER BY created_at DESC, id DESC LIMIT ?`;
  const commentRows = await db.prepare(sql).bind(userId, userId, userId, userId, limit).all();
  const likeRows = await db.prepare(likeSql).bind(userId, userId, limit).all();
  const followRows = await db.prepare(followSql).bind(userId, limit).all();
  const rows = [
    ...((commentRows && commentRows.results) || []),
    ...((likeRows && likeRows.results) || []),
    ...((followRows && followRows.results) || [])
  ];
  // 四类消息统一按时间倒序（同一时刻用 id 兜底）
  rows.sort((a, b) => {
    const at = String(a.created_at); const bt = String(b.created_at);
    return at === bt ? (Number(b.id) || 0) - (Number(a.id) || 0) : (bt < at ? -1 : 1);
  });
  return rows;
}
/** 查询系统通知列表 */
async function querySystemNotifications(db, userId, limit) {
  const [rowsRes, countRes] = await db.batch([
    db.prepare(`
      SELECT sn.id, sn.kind, sn.target_type, sn.target_id, sn.post_id,
             sn.title, sn.body, sn.reason, sn.is_read, sn.created_at,
             p.title AS post_title,
             CASE WHEN p.id IS NOT NULL AND p.is_deleted = 0 THEN 1 ELSE 0 END AS post_visible
        FROM system_notifications sn
        LEFT JOIN posts p ON p.id = sn.post_id
       WHERE sn.user_id = ?
       ORDER BY sn.created_at DESC, sn.id DESC
       LIMIT ?
    `).bind(userId, limit),
    db.prepare('SELECT COUNT(*) AS c FROM system_notifications WHERE user_id = ?').bind(userId)
  ]);
  const rows = (rowsRes && rowsRes.results) || [];
  const total = Number(countRes && countRes.results && countRes.results[0] && countRes.results[0].c) || rows.length;
  const items = rows.map((row) => ({
    id: row.id,
    type: 'system',
    kind: row.kind,
    target_type: row.target_type,
    target_id: row.target_id,
    post_id: row.post_id,
    post_title: row.post_title || null,
    title: row.title,
    excerpt: row.body,
    reason: row.reason || '',
    can_open_post: Boolean(row.post_id && Number(row.post_visible) === 1),
    from: { code: 'SYSTEM', nickname: '系统通知', level: 8, role: 'developer' },
    created_at: row.created_at,
    is_read: Number(row.is_read) === 1
  }));
  return { items, total };
}
/** GET /unread-count —— 侧栏红点轮询用，直接 SQL COUNT(*) 避免全量拉取 */
async function unreadCount(db, userId, preloadedWatermarks = null) {
  const watermarks = preloadedWatermarks || await readCategoryWatermarks(db, userId);
  const replyWhere = watermarks.replies ? ' AND c.created_at > ?' : '';
  const commentWhere = watermarks.replies ? ' AND c.created_at > ?' : '';
  const likeWhere = watermarks.likes ? ' AND l.created_at > ?' : '';
  const followWhere = watermarks.follows ? ' AND f.created_at > ?' : '';
  const replyTail = watermarks.replies ? [watermarks.replies] : [];
  const likeTail = watermarks.likes ? [watermarks.likes] : [];
  const followTail = watermarks.follows ? [watermarks.follows] : [];

  const [replyRes, commentRes, likeRes, followRes, systemRes] = await db.batch([
    db.prepare(`
      SELECT COUNT(*) AS c
        FROM comments c
        JOIN comments pc ON pc.id = c.quote_comment_id
        JOIN posts p ON p.id = c.post_id
       WHERE pc.author_id = ?
         AND pc.is_deleted = 0
         AND c.is_deleted = 0
         AND p.is_deleted = 0
         AND c.author_id <> ?${replyWhere}
    `).bind(userId, userId, ...replyTail),
    db.prepare(`
      SELECT COUNT(*) AS c
        FROM comments c
        JOIN posts p ON p.id = c.post_id
       WHERE p.author_id = ?
         AND p.is_deleted = 0
         AND c.is_deleted = 0
         AND c.author_id <> ?
         AND NOT EXISTS (
           SELECT 1 FROM comments pc
            WHERE pc.id = c.quote_comment_id AND pc.author_id = p.author_id AND pc.is_deleted = 0
         )${commentWhere}
    `).bind(userId, userId, ...replyTail),
    db.prepare(`
      SELECT COUNT(*) AS c
        FROM post_likes l
        JOIN posts p ON p.id = l.post_id
       WHERE p.author_id = ?
         AND p.is_deleted = 0
         AND l.user_id <> ?${likeWhere}
    `).bind(userId, userId, ...likeTail),
    db.prepare(`
      SELECT COUNT(*) AS c
        FROM follows f
       WHERE f.following_id = ?${followWhere}
    `).bind(userId, ...followTail),
    db.prepare(`
      SELECT COUNT(*) AS c
        FROM system_notifications
       WHERE user_id = ?
         AND is_read = 0
    `).bind(userId)
  ]);

  const countOf = (res) => Number(res && res.results && res.results[0] && res.results[0].c) || 0;
  const replies = countOf(replyRes) + countOf(commentRes);
  const likes = countOf(likeRes);
  const follows = countOf(followRes);
  const system = countOf(systemRes);
  return {
    unreadCount: replies + likes + follows + system,
    unread_by_category: { replies, likes, follows, followers: follows, system }
  };
}
/** GET / —— 列表（支持 filter 与 limit） */
async function list(db, user, url) {
  const filter = (url.searchParams.get('filter') || 'all').trim();
  if (['all', 'comment', 'reply', 'like', 'follow', 'system'].indexOf(filter) < 0) {
    throw badRequest('filter 只能是 all / comment / reply / like / follow / system', 'INVALID_FILTER');
  }
  const rawLimit = Number(url.searchParams.get('limit'));
  const limit = Number.isFinite(rawLimit) && rawLimit > 0 ? Math.min(MAX_LIMIT, Math.trunc(rawLimit)) : DEFAULT_LIMIT;
  if (filter === 'system') {
    const [{ items, total }, counts] = await Promise.all([
      querySystemNotifications(db, user.id, limit),
      unreadCount(db, user.id)
    ]);
    return ok({
      items,
      total,
      unreadCount: counts.unreadCount,
      unread_by_category: counts.unread_by_category,
      filter
    });
  }
  const watermarks = await readCategoryWatermarks(db, user.id);
  const [rows, counts] = await Promise.all([
    queryInteractions(db, user.id, Math.max(limit * 4, 200)),
    unreadCount(db, user.id, watermarks)
  ]);
  const isRead = (row) => {
    const wm = watermarks[categoryOfType(row.type)];
    return Boolean(wm) && String(row.created_at) <= String(wm);
  };
  const filtered = rows.filter((row) => (filter === 'all' ? true : row.type === filter));
  const items = filtered.slice(0, limit).map((row) => ({
    id: row.id,
    type: row.type,
    post_id: row.post_id,
    post_title: row.post_title || (row.post_id ? '（帖子已删除）' : null),
    board_name: row.board_name || '',
    from: briefUser(row),
    excerpt: excerpt(row.content),
    created_at: row.created_at,
    is_read: isRead(row)
  }));
  return ok({
    items,
    total: filtered.length,
    unreadCount: counts.unreadCount,
    unread_by_category: counts.unread_by_category,
    filter
  });
}
/** POST /read —— 按分类（或全部）将已读水位推到当前时间 */
async function markRead(db, user, request) {
  const body = await readJson(request);
  const rawCategory = body.category === undefined || body.category === null || String(body.category).trim() === ''
    ? 'all'
    : String(body.category).trim().toLowerCase();
  const category = rawCategory === 'followers' ? 'follows' : rawCategory;
  if (!['all', 'replies', 'likes', 'follows', 'system'].includes(category)) {
    throw badRequest('category 只能是 all / replies / likes / follows / system', 'INVALID_CATEGORY');
  }
  if (category === 'replies' || category === 'likes' || category === 'follows') {
    await db.prepare(UPSERT_CATEGORY_READ_SQL).bind(user.id, category).run();
  } else if (category === 'system') {
    await db.batch([
      db.prepare('UPDATE system_notifications SET is_read = 1 WHERE user_id = ? AND is_read = 0').bind(user.id),
      db.prepare(UPSERT_CATEGORY_READ_SQL).bind(user.id, 'system')
    ]);
  } else {
    await db.batch([
      db.prepare(UPSERT_CATEGORY_READ_SQL).bind(user.id, 'replies'),
      db.prepare(UPSERT_CATEGORY_READ_SQL).bind(user.id, 'likes'),
      db.prepare(UPSERT_CATEGORY_READ_SQL).bind(user.id, 'follows'),
      db.prepare(UPSERT_CATEGORY_READ_SQL).bind(user.id, 'system'),
      db.prepare(UPSERT_LEGACY_READ_SQL).bind(user.id),
      db.prepare('UPDATE system_notifications SET is_read = 1 WHERE user_id = ? AND is_read = 0').bind(user.id)
    ]);
  }
  return ok(await unreadCount(db, user.id));
}

/* ------------------------------------------------------------------ */
/* 站内私信（/api/messages）                                            */
/* ------------------------------------------------------------------ */
const DM_MAX_LENGTH = 1000;
const DM_PAGE_SIZE = 100;
const CONVERSATION_LIMIT = 50;

/** 私信里对外的用户摘要（不含真实姓名/班级等隐私字段） */
function dmUser(row) {
  if (!row) return null;
  return {
    id: row.id,
    code: row.code || (row.code_prefix ? row.code_prefix + '-' + row.code_number : ''),
    nickname: row.nickname || '',
    level: Number(row.level) || 1,
    role: row.role || 'member',
    avatar_url: row.avatar_url || ''
  };
}

/** 单条私信序列化 */
function serializeMessage(row, viewerId) {
  return {
    id: row.id, from_id: row.from_id, to_id: row.to_id, content: row.content,
    is_read: row.is_read === 1, created_at: row.created_at, mine: row.from_id === viewerId
  };
}

/** 按 to_id / to_code 解析收信人（必须存在且 active） */
async function resolveRecipient(db, body) {
  const rawId = body.to_id === undefined || body.to_id === null || body.to_id === '' ? null : Number(body.to_id);
  const rawCode = typeof body.to_code === 'string' ? body.to_code.trim() : '';
  if (!rawId && !rawCode) throw badRequest('请提供 to_code 或 to_id', 'INVALID_TARGET');
  const row = rawId
    ? await db.prepare('SELECT * FROM users WHERE id = ?').bind(Math.trunc(rawId)).first()
    : await db.prepare('SELECT * FROM users WHERE code_number = ?').bind(normalizeCodeNumber(rawCode)).first();
  if (!row) throw notFound('目标用户不存在', 'USER_NOT_FOUND');
  if (row.status !== 'active') throw badRequest('该用户当前无法接收私信', 'USER_INACTIVE');
  return row;
}

/** POST /api/messages —— 发送私信 */
async function sendMessage(db, user, request) {
  const body = await readJson(request);
  const content = requireString(body.content, '私信内容', { min: 1, max: DM_MAX_LENGTH });
  const target = await resolveRecipient(db, body);
  if (target.id === user.id) throw badRequest('不能给自己发私信', 'CANNOT_MESSAGE_SELF');
  const inserted = await db.prepare('INSERT INTO direct_messages (from_id, to_id, content, is_read) VALUES (?, ?, ?, 0)')
    .bind(user.id, target.id, content).run();
  const id = Number(inserted && inserted.meta && inserted.meta.last_row_id);
  const row = await db.prepare('SELECT * FROM direct_messages WHERE id = ?').bind(id).first();
  return created({ message: serializeMessage(row, user.id) });
}

/** GET /api/messages/conversations —— 会话列表（按最后一条时间倒序，最多 50 个） */
async function listConversations(db, user) {
  const rows = await db.prepare(`
    SELECT u.id AS id, u.code_prefix || '-' || u.code_number AS code, u.nickname AS nickname,
           u.level AS level, u.role AS role, u.avatar_url AS avatar_url,
           m.content AS last_message, m.created_at AS last_at,
           (SELECT COUNT(*) FROM direct_messages x WHERE x.from_id = u.id AND x.to_id = ? AND x.is_read = 0) AS unread
      FROM (SELECT CASE WHEN from_id = ? THEN to_id ELSE from_id END AS peer_id, MAX(id) AS last_id
              FROM direct_messages WHERE from_id = ? OR to_id = ? GROUP BY peer_id) t
      JOIN direct_messages m ON m.id = t.last_id
      JOIN users u ON u.id = t.peer_id
     ORDER BY m.created_at DESC, m.id DESC
     LIMIT ${CONVERSATION_LIMIT}
  `).bind(user.id, user.id, user.id, user.id).all();
  const items = ((rows && rows.results) || []).map((row) => ({
    user: dmUser(row), last_message: row.last_message || '', last_at: row.last_at, unread: Number(row.unread) || 0
  }));
  return { items };
}

/** GET /api/messages/:code —— 与某人的对话（先把对方发来的标记为已读） */
async function getConversation(db, user, code) {
  const number = normalizeCodeNumber(code);
  const peer = number ? await db.prepare('SELECT * FROM users WHERE code_number = ?').bind(number).first() : null;
  if (!peer) throw notFound('用户不存在', 'USER_NOT_FOUND');
  await db.prepare('UPDATE direct_messages SET is_read = 1 WHERE from_id = ? AND to_id = ? AND is_read = 0')
    .bind(peer.id, user.id).run();
  const rows = await db.prepare(
    'SELECT * FROM (SELECT * FROM direct_messages WHERE (from_id = ? AND to_id = ?) OR (from_id = ? AND to_id = ?) ORDER BY id DESC LIMIT ?) ORDER BY id ASC'
  ).bind(user.id, peer.id, peer.id, user.id, DM_PAGE_SIZE).all();
  const items = ((rows && rows.results) || []).map((row) => serializeMessage(row, user.id));
  return { user: dmUser(peer), items };
}

/** GET /api/messages/unread-count —— 私信未读总数 */
async function unreadMessageCount(db, user) {
  const row = await db.prepare('SELECT COUNT(*) AS total FROM direct_messages WHERE to_id = ? AND is_read = 0').bind(user.id).first();
  return { unreadCount: Number(row && row.total) || 0 };
}

/** /api/messages 路由分发（未命中返回 null） */
async function handleMessages(request, db, user, method, path) {
  const segments = path ? path.split('/').filter(Boolean) : [];
  if (segments.length === 0) {
    if (method === 'POST') return sendMessage(db, user, request);
    return null;
  }
  if (segments.length === 1 && segments[0] === 'conversations' && method === 'GET') return ok(await listConversations(db, user));
  if (segments.length === 1 && segments[0] === 'unread-count' && method === 'GET') return ok(await unreadMessageCount(db, user));
  if (segments.length === 1 && method === 'GET') return ok(await getConversation(db, user, segments[0]));
  return null;
}

export async function handle(request, env, ctx, path) {
  const { db, user } = ctx;
  const method = request.method.toUpperCase();
  if (!user) throw unauthorized('请先登录');
  if (ctx.base === '/api/messages') return handleMessages(request, db, user, method, path);

  if (path === 'unread-count' && method === 'GET') {
    return ok(await unreadCount(db, user.id));
  }
  if (path === 'read' && method === 'POST') {
    return markRead(db, user, request);
  }
  if ((path === '' || path === '/') && method === 'GET') {
    return list(db, user, new URL(request.url));
  }
  return null;
}