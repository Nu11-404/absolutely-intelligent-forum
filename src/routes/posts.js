/**
 * src/routes/posts.js
 * 帖子路由（base: /api/posts）：列表筛选 / 详情（平铺评论 + 引用 + @提及）/ 发帖 / 删帖 / 点赞 /
 * 评论 / 删除评论 / 置顶 / 加精 / 本区管理员手动发放经验（10~50）。经验统一交由 expEngine 结算。
 */
import {
  ok, created, paginated, readJson, parsePagination, queryString, queryInt, queryBool,
  requireString, badRequest, conflict, forbidden, notFound
} from '../utils/response.js';
import { requireUser, isAdmin, isDeveloper, serializeUser } from '../middleware/auth.js';
import { grantDailyExp, grantBonusExp } from '../utils/expEngine.js';
import { normalizeCodeNumber } from '../utils/idGenerator.js';
import { reviewAndMaybeBlock, createSystemNotification } from '../services/moderation.js';
const POST_SELECT = 'SELECT p.*, b.name AS board_name FROM posts p JOIN boards b ON b.id = p.board_id';
const COUNT_SELECT = 'SELECT COUNT(*) AS total FROM posts p JOIN boards b ON b.id = p.board_id';
const FONT_STYLES = ['royal', 'serif', 'mono', 'glow', 'hand'];
const FLAG_COLUMNS = { pin: 'is_pinned', essence: 'is_essence' };
const MAX_IMAGES = 9;
const MAX_MENTIONS = 20;
const disableMarkdownChecked = new WeakSet();
/** 兼容旧库：确保 posts.disable_markdown 列存在（每个 DB 实例仅检查一次） */
async function ensureDisableMarkdownColumn(db) {
  if (db && typeof db === 'object' && disableMarkdownChecked.has(db)) return;
  const readColumns = () => db.prepare("PRAGMA table_info('posts')").all();
  const has = (rows) => ((rows && rows.results) || []).some((column) => column.name === 'disable_markdown');
  if (!has(await readColumns())) {
    try {
      await db.prepare('ALTER TABLE posts ADD COLUMN disable_markdown INTEGER DEFAULT 0').run();
    } catch (error) {
      if (!has(await readColumns())) throw error;
    }
  }
  if (db && typeof db === 'object') disableMarkdownChecked.add(db);
}
/** 布尔开关归一化：true / 1 / '1' / 'true' → true */
function parseBoolFlag(value) {
  if (value === true || value === 1) return true;
  if (typeof value === 'string') return ['1', 'true', 'yes', 'on'].includes(value.trim().toLowerCase());
  return false;
}
/** 校验帖子正文：禁用 Markdown 时保留首行空格/Tab 缩进，仅裁去首部空行与末尾空白 */
function requirePostContent(value, preserveIndent) {
  if (!preserveIndent) return requireString(value, '帖子正文', { min: 1, max: 20000 });
  if (typeof value !== 'string') throw badRequest('帖子正文 必须为字符串', 'INVALID_FIELD');
  if (!value.trim()) throw badRequest('帖子正文 不能为空', 'INVALID_FIELD');
  const normalized = value.replace(/\r\n/g, '\n').replace(/^(?:[ \t]*\n)+/, '').replace(/\s+$/, '');
  if (!normalized.trim()) throw badRequest('帖子正文 不能为空', 'INVALID_FIELD');
  if (normalized.length > 20000) throw badRequest('帖子正文 长度不能超过 20000 个字符', 'INVALID_FIELD');
  return normalized;
}
/** 安全解析 JSON 数组列 */
function parseJsonArray(value) {
  if (Array.isArray(value)) return value;
  try { const parsed = JSON.parse(value || '[]'); return Array.isArray(parsed) ? parsed : []; } catch { return []; }
}
function toId(value) { const n = Number(value); return Number.isInteger(n) && n > 0 ? n : null; }
function makeExcerpt(content) {
  const text = String(content || '').replace(/\s+/g, ' ').trim();
  return text.length > 120 ? text.slice(0, 120) + '…' : text;
}
function sanitizeImages(value) {
  if (!Array.isArray(value)) return [];
  return value
    .filter((item) => typeof item === 'string' && item.trim())
    .map((item) => item.trim().slice(0, 500))
    .filter((url) => (url.startsWith('/api/media/') && !url.includes('..')) || /^https?:\/\//i.test(url))
    .slice(0, MAX_IMAGES);
}
/** @提及用户ID清洗：正整数、去重、最多 20 个 */
function sanitizeMentions(value) {
  if (!Array.isArray(value)) return [];
  return [...new Set(value.map(Number).filter((id) => Number.isInteger(id) && id > 0))].slice(0, MAX_MENTIONS);
}
async function usersByIds(db, ids) {
  const unique = [...new Set(ids.filter((id) => Number.isInteger(id) && id > 0))];
  if (unique.length === 0) return new Map();
  const rows = await db.prepare('SELECT * FROM users WHERE id IN (' + unique.map(() => '?').join(', ') + ')').bind(...unique).all();
  return new Map(((rows && rows.results) || []).map((row) => [row.id, row]));
}
/** 版块管理权限：全区管理员 / 开发者（分区管理员机制已废弃，对任意版块生效） */
function canManageBoard(db, user, boardId) { return isAdmin(user); }
/** 取未删除的帖子原始行，不存在抛 404 */
async function requirePost(db, postId) {
  const row = await db.prepare('SELECT * FROM posts WHERE id = ? AND is_deleted = 0').bind(postId).first(); if (!row) throw notFound('帖子不存在或已被删除', 'POST_NOT_FOUND');
  return row;
}
/** 当前用户是否已点赞 */
async function hasLiked(db, user, postId) {
  if (!user) return false;
  return Boolean(await db.prepare('SELECT post_id FROM post_likes WHERE post_id = ? AND user_id = ?').bind(postId, user.id).first());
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
/** font_style 仅当该用户拥有该字体授权（users.special_font_style，全局生效）时生效，否则忽略 */
function resolveFontStyle(user, raw) {
  if (typeof raw !== 'string' || !FONT_STYLES.includes(raw)) return null;
  return user && user.special_font_style === raw ? raw : null;
}
/** PostSummary 序列化（契约 §4） */
function serializePost(row, author, liked) {
  return {
    id: row.id, board_id: row.board_id, board_name: row.board_name || '', author,
    title: row.title, excerpt: makeExcerpt(row.content), content: row.content,
    has_image: row.has_image === 1, images: parseJsonArray(row.images_json),
    font_style: row.font_style || null, disable_markdown: Number(row.disable_markdown) === 1,
    is_pinned: row.is_pinned === 1, is_essence: row.is_essence === 1,
    like_count: Number(row.like_count) || 0, comment_count: Number(row.comment_count) || 0,
    liked: Boolean(liked), created_at: row.created_at, updated_at: row.updated_at || row.created_at
  };
}
/** 读取某帖全部未删除评论（时间正序） */
async function loadCommentRows(db, postId) {
  const rows = await db.prepare('SELECT * FROM comments WHERE post_id = ? AND is_deleted = 0 ORDER BY created_at ASC, id ASC').bind(postId).all();
  return (rows && rows.results) || [];
}
/** 平铺评论序列化：引用内联，作者一次性批量补齐（前端按 quote.id 组织楼中楼） */
async function serializeComments(db, rows, viewer, moderator) {
  const byId = new Map(rows.map((row) => [row.id, row]));
  const userMap = await usersByIds(db, rows.flatMap((row) => (row.quote_comment_id && byId.get(row.quote_comment_id) ? [row.author_id, byId.get(row.quote_comment_id).author_id] : [row.author_id])));
  const asUser = (id) => serializeUser(userMap.get(id) || null, viewer);
  return rows.map((row) => {
    const quoted = row.quote_comment_id ? byId.get(row.quote_comment_id) : null;
    return {
      id: row.id, post_id: row.post_id, content: row.content, author: asUser(row.author_id),
      quote: quoted ? { id: quoted.id, content: quoted.content, author: asUser(quoted.author_id) } : null,
      mentioned_users: parseJsonArray(row.mentioned_users_json), created_at: row.created_at, canDelete: Boolean(moderator || (viewer && viewer.id === row.author_id))
    };
  });
}
/** 解析 author 筛选：编号 SYZ-1001 / 数字ID / 昵称 / 用户名；未筛选 null，无匹配 -1 */
async function resolveAuthorId(db, url) {
  const explicit = queryInt(url, 'author_id', null); if (explicit) return explicit;
  const raw = queryString(url, 'author');
  if (!raw) return null;
  if (/^\d+$/.test(raw)) return parseInt(raw, 10); // 纯数字按用户 id
  const number = normalizeCodeNumber(raw);
  const row = number ? await db.prepare('SELECT id FROM users WHERE code_number = ?').bind(number).first() : await db.prepare('SELECT id FROM users WHERE nickname = ? OR username = ?').bind(raw, raw).first();
  return row ? row.id : -1;
}
/** GET / —— 多维筛选：board_id / author / q / has_image / essence / pinned / sort */
async function listPosts(db, user, url) {
  const { page, pageSize, limit, offset } = parsePagination(url, { defaultPageSize: 20, maxPageSize: 50 });
  const where = ['p.is_deleted = 0']; const binds = []; let essenceOnly = queryBool(url, 'essence', false);
  const boardId = queryInt(url, 'board_id', null); let filterPrivate = !isAdmin(user);
  if (boardId) {
    const visibility = await boardVisibility(db, user, boardId);
    if (!visibility.board) throw notFound('版块不存在', 'BOARD_NOT_FOUND');
    if (!visibility.canView) throw forbidden('加入该版块后才能查看内容', 'BOARD_PRIVATE');
    if (visibility.board.name === '精华') essenceOnly = true; // 精华汇总仍需过滤不可见自建吧
    else { where.push('p.board_id = ?'); binds.push(visibility.board.id); filterPrivate = false; }
  }
  let joinSql = ''; const joinBinds = [];
  if (filterPrivate) {
    joinSql = ' LEFT JOIN board_members bm ON bm.board_id = p.board_id AND bm.user_id = ?';
    joinBinds.push(user ? user.id : 0);
    where.push("b.status = 'approved' AND (b.board_type = 'main' OR bm.user_id IS NOT NULL OR b.creator_id = ?)");
    binds.push(user ? user.id : -1);
  }
  if (essenceOnly) where.push('p.is_essence = 1');
  if (queryBool(url, 'pinned', false)) where.push('p.is_pinned = 1');
  if (queryBool(url, 'has_image', false)) where.push('p.has_image = 1');
  const authorId = await resolveAuthorId(db, url);
  if (authorId === -1) return paginated([], { page, pageSize, total: 0 });
  if (authorId !== null) { where.push('p.author_id = ?'); binds.push(authorId); }
  const keyword = queryString(url, 'q');
  if (keyword) { where.push('(p.title LIKE ? OR p.content LIKE ?)'); binds.push('%' + keyword + '%', '%' + keyword + '%'); }
  const whereSql = where.join(' AND ');
  const params = joinBinds.concat(binds);
  const totalRow = await db.prepare(COUNT_SELECT + joinSql + ' WHERE ' + whereSql).bind(...params).first();
  const orderSql = (queryString(url, 'sort') || '').toLowerCase() === 'hot' ? 'ORDER BY (p.like_count * 2 + p.comment_count * 3) DESC, p.created_at DESC, p.id DESC' : 'ORDER BY p.is_pinned DESC, p.created_at DESC, p.id DESC';
  const rows = await db.prepare(POST_SELECT + joinSql + ' WHERE ' + whereSql + ' ' + orderSql + ' LIMIT ? OFFSET ?').bind(...params, limit, offset).all();
  const postRows = (rows && rows.results) || []; const authorMap = await usersByIds(db, postRows.map((row) => row.author_id));
  const likedSet = new Set(); // 批量查当前用户点赞，避免 N+1
  if (user && postRows.length > 0) {
    const likeRows = await db.prepare('SELECT post_id FROM post_likes WHERE user_id = ? AND post_id IN (' + postRows.map(() => '?').join(', ') + ')').bind(user.id, ...postRows.map((row) => row.id)).all();
    for (const row of (likeRows && likeRows.results) || []) likedSet.add(row.post_id);
  }
  const items = postRows.map((row) => serializePost(row, serializeUser(authorMap.get(row.author_id) || null, user), likedSet.has(row.id)));
  return paginated(items, { page, pageSize, total: Number(totalRow && totalRow.total) || 0 });
}
/** GET /:id —— 详情 + 平铺评论 + 权限标记 */
async function getPostDetail(db, user, postId) {
  const row = await db.prepare(POST_SELECT + ' WHERE p.id = ? AND p.is_deleted = 0').bind(postId).first();
  if (!row) throw notFound('帖子不存在或已被删除', 'POST_NOT_FOUND');
  if (!(await boardVisibility(db, user, row.board_id)).canView) throw forbidden('加入该版块后才能查看内容', 'BOARD_PRIVATE');
  const moderator = await canManageBoard(db, user, row.board_id);
  const authorRow = await db.prepare('SELECT * FROM users WHERE id = ?').bind(row.author_id).first(); const liked = await hasLiked(db, user, postId);
  const comments = await serializeComments(db, await loadCommentRows(db, postId), user, moderator);
  return {
    post: serializePost(row, serializeUser(authorRow, user), liked), comments, liked,
    canManage: moderator || Boolean(user && user.id === row.author_id), canGrantExp: moderator };
}
/** POST / —— 发帖，成功后结算 post 经验 */
async function createPost(db, user, request, ctx) {
  requireUser(user);
  const body = await readJson(request);
  const boardId = toId(body.board_id);
  if (!boardId) throw badRequest('请选择要发帖的版块', 'INVALID_BOARD_ID');
  const visibility = await boardVisibility(db, user, boardId); const board = visibility.board;
  if (!board) throw notFound('版块不存在', 'BOARD_NOT_FOUND');
  if (board.status !== 'approved') throw forbidden('该版块尚未通过审批，暂时无法发帖', 'BOARD_NOT_APPROVED');
  if (!visibility.canView) throw forbidden('请先加入该版块再发帖', 'BOARD_NOT_MEMBER');
  if (user.role === 'member' && board.name === '精华') throw badRequest('「精华」是汇总专区，普通成员请到具体分区发帖（灌水 / 学术 / 寻物·人 或自建吧）', 'BOARD_NOT_POSTABLE'); // 按名称判断：普通成员不可发汇总专区，管理员/开发者不受限
  if (board.name === '更新日志' && !isDeveloper(user)) throw forbidden('「更新日志」仅开发者可发布', 'CHANGELOG_DEVELOPER_ONLY'); // 按版块名判断：管理员与成员一律拒绝
  const title = requireString(body.title, '帖子标题', { min: 1, max: 120 });
  const disableMarkdown = parseBoolFlag(body.disable_markdown) ? 1 : 0;
  const content = requirePostContent(body.content, disableMarkdown === 1);
  const images = sanitizeImages(body.images);
  const fontStyle = resolveFontStyle(user, body.font_style);
  await ensureDisableMarkdownColumn(db);
  const inserted = await db.prepare('INSERT INTO posts (board_id, author_id, title, content, has_image, images_json, mentions_json, font_style, disable_markdown) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)')
    .bind(boardId, user.id, title, content, images.length > 0 ? 1 : 0, JSON.stringify(images), JSON.stringify(sanitizeMentions(body.mentions)), fontStyle, disableMarkdown).run();
  const postId = Number(inserted && inserted.meta && inserted.meta.last_row_id);
  // 先送审：被拦截（未上线）的帖子不发经验，避免「内容被拦但已涨 EXP」
  const moderation = await reviewAndMaybeBlock(ctx.env, db, { targetType: 'post', targetId: postId, userId: user.id, text: title + '\n' + content, images, table: 'posts' });
  if (moderation && moderation.pending) {
    const reasonText = String(moderation.reason || '').trim().slice(0, 300);
    await createSystemNotification(db, {
      userId: user.id,
      kind: 'ai_blocked',
      targetType: 'post',
      targetId: postId,
      postId,
      title: '帖子已被 AI 审核拦截',
      body: `你的帖子《${title}》触发内容安全审核，已暂时拦截并转交管理员人工复核。${reasonText ? '拦截原因：' + reasonText + '。' : ''}审核结果将通过系统通知告知。`,
      reason: reasonText
    });
  }
  const exp = moderation && moderation.pending ? null : await grantDailyExp(db, user, 'post', { sourceId: postId });
  return { post: serializePost(await db.prepare(POST_SELECT + ' WHERE p.id = ?').bind(postId).first(), serializeUser(user, user), false), exp, moderation };
}
/** PATCH /:id —— 作者 / 全区管理员 / 开发者编辑帖子 */
async function updatePost(db, user, postId, request, ctx) {
  requireUser(user);
  const post = await requirePost(db, postId);
  if (post.author_id !== user.id && !(await canManageBoard(db, user, post.board_id))) {
    throw forbidden('只能编辑自己的帖子', 'POST_EDIT_FORBIDDEN');
  }
  const body = await readJson(request);
  const title = requireString(body.title, '帖子标题', { min: 1, max: 80 });
  if (title.length < 2) throw badRequest('帖子标题至少 2 个字', 'INVALID_FIELD');
  const disableMarkdown = body.disable_markdown !== undefined
    ? (parseBoolFlag(body.disable_markdown) ? 1 : 0)
    : (Number(post.disable_markdown) === 1 ? 1 : 0);
  const content = requirePostContent(body.content, disableMarkdown === 1);
  const images = body.images !== undefined ? sanitizeImages(body.images) : parseJsonArray(post.images_json);
  const mentions = body.mentions !== undefined ? sanitizeMentions(body.mentions) : parseJsonArray(post.mentions_json);
  const fontStyle = body.font_style !== undefined ? resolveFontStyle(user, body.font_style) : (post.font_style || null);
  await ensureDisableMarkdownColumn(db);
  await db.prepare(
    "UPDATE posts SET title = ?, content = ?, has_image = ?, images_json = ?, mentions_json = ?, font_style = ?, disable_markdown = ?, updated_at = datetime('now', '+1 second') WHERE id = ?"
  ).bind(title, content, images.length > 0 ? 1 : 0, JSON.stringify(images), JSON.stringify(mentions), fontStyle, disableMarkdown, postId).run();
  const moderation = await reviewAndMaybeBlock(ctx.env, db, {
    targetType: 'post', targetId: postId, userId: user.id, text: title + '\n' + content, images, table: 'posts'
  });
  if (moderation && moderation.pending) {
    const reasonText = String(moderation.reason || '').trim().slice(0, 300);
    await createSystemNotification(db, {
      userId: user.id,
      kind: 'ai_blocked',
      targetType: 'post',
      targetId: postId,
      postId,
      title: '帖子修改已被 AI 审核拦截',
      body: `你的帖子《${title}》触发内容安全审核，已暂时拦截并转交管理员人工复核。${reasonText ? '拦截原因：' + reasonText + '。' : ''}审核结果将通过系统通知告知。`,
      reason: reasonText
    });
  }
  const updatedRow = await db.prepare(POST_SELECT + ' WHERE p.id = ?').bind(postId).first();
  const authorRow = await db.prepare('SELECT * FROM users WHERE id = ?').bind(updatedRow.author_id).first();
  return {
    post: serializePost(updatedRow, serializeUser(authorRow, user), await hasLiked(db, user, postId)),
    moderation
  };
}
/** DELETE /:id —— 作者 / 本区管理员 / 开发者软删除 */
async function deletePost(db, user, postId) {
  requireUser(user); const post = await requirePost(db, postId);
  if (post.author_id !== user.id && !(await canManageBoard(db, user, post.board_id))) throw forbidden('只能删除自己的帖子', 'POST_DELETE_FORBIDDEN');
  await db.prepare('UPDATE posts SET is_deleted = 1, updated_at = CURRENT_TIMESTAMP WHERE id = ?').bind(postId).run(); return { deleted: true };
}
/** POST|DELETE /:id/like —— 点赞（事务写 post_likes 并结算 like 经验，重复点赞 409）/ 取消点赞 */
async function toggleLike(db, user, postId, shouldLike) {
  requireUser(user);
  const post = await requirePost(db, postId);
  // 写操作同样要校验版块可见性：非成员不能给私密吧的帖子点赞/取消
  if (!(await boardVisibility(db, user, post.board_id)).canView) throw forbidden('加入该版块后才能查看内容', 'BOARD_PRIVATE');
  const liked = await hasLiked(db, user, postId);
  let exp = null;
  if (shouldLike) {
    if (liked) throw conflict('你已经点过赞了', 'ALREADY_LIKED');
    await db.batch([db.prepare('INSERT OR IGNORE INTO post_likes (post_id, user_id) VALUES (?, ?)').bind(postId, user.id), db.prepare('UPDATE posts SET like_count = like_count + 1 WHERE id = ?').bind(postId)]);
    exp = await grantDailyExp(db, user, 'like', { sourceId: postId, uniqueSource: true }); // 同一帖只计一次点赞经验
  } else if (liked) {
    await db.batch([db.prepare('DELETE FROM post_likes WHERE post_id = ? AND user_id = ?').bind(postId, user.id), db.prepare('UPDATE posts SET like_count = MAX(like_count - 1, 0) WHERE id = ?').bind(postId)]);
  }
  const row = await db.prepare('SELECT like_count FROM posts WHERE id = ?').bind(postId).first();
  const payload = { liked: shouldLike, like_count: Number(row && row.like_count) || 0 };
  return exp ? { ...payload, exp } : payload;
}
/** POST /:id/comments —— 发表评论（支持引用与 @提及），结算 comment 经验 */
async function createComment(db, user, postId, request, ctx) {
  requireUser(user);
  const targetPost = await requirePost(db, postId);
  // 写操作同样要校验版块可见性：非成员不能给私密吧的帖子评论
  if (!(await boardVisibility(db, user, targetPost.board_id)).canView) throw forbidden('加入该版块后才能查看内容', 'BOARD_PRIVATE');
  const body = await readJson(request);
  const content = requireString(body.content, '评论内容', { min: 1, max: 2000 });
  const rawQuote = body.quote_comment_id; let quoteId = null;
  if (rawQuote !== undefined && rawQuote !== null && rawQuote !== '') {
    quoteId = toId(rawQuote);
    if (!quoteId) throw badRequest('引用的评论编号不合法', 'INVALID_QUOTE_ID');
    const quoted = await db.prepare('SELECT id FROM comments WHERE id = ? AND post_id = ? AND is_deleted = 0').bind(quoteId, postId).first();
    if (!quoted) throw notFound('引用的评论不存在', 'COMMENT_NOT_FOUND');
  }
  const inserted = await db.prepare('INSERT INTO comments (post_id, author_id, content, quote_comment_id, mentioned_users_json) VALUES (?, ?, ?, ?, ?)')
    .bind(postId, user.id, content, quoteId, JSON.stringify(sanitizeMentions(body.mentions))).run();
  const commentId = Number(inserted && inserted.meta && inserted.meta.last_row_id);
  await db.prepare('UPDATE posts SET comment_count = comment_count + 1, updated_at = CURRENT_TIMESTAMP WHERE id = ?').bind(postId).run(); // 评论数 +1
  const comments = await serializeComments(db, await loadCommentRows(db, postId), user, false);
  const comment = comments.find((item) => item.id === commentId) || null;
  // 审核放在序列化之后：被自动拦截时响应里仍能带回刚创建的评论对象（带 moderation.pending）
  const moderation = await reviewAndMaybeBlock(ctx.env, db, { targetType: 'comment', targetId: commentId, userId: user.id, text: content, table: 'comments' });
  if (moderation && moderation.pending) {
    // 回滚因预加导致的评论数虚增
    await db.prepare('UPDATE posts SET comment_count = MAX(comment_count - 1, 0) WHERE id = ?').bind(postId).run();
    const reasonText = String(moderation.reason || '').trim().slice(0, 300);
    const plainComment = String(content || '').replace(/\s+/g, ' ').trim();
    const commentExcerpt = plainComment.length > 60 ? plainComment.slice(0, 60) + '…' : plainComment;
    await createSystemNotification(db, {
      userId: user.id,
      kind: 'ai_blocked',
      targetType: 'comment',
      targetId: commentId,
      postId,
      title: '评论已被 AI 审核拦截',
      body: `你在帖子《${targetPost.title}》下的评论「${commentExcerpt}」触发内容安全审核，已暂时拦截并转交管理员人工复核。${reasonText ? '拦截原因：' + reasonText + '。' : ''}审核结果将通过系统通知告知。`,
      reason: reasonText
    });
  }
  // 被拦截（未上线）的评论不发经验
  const exp = moderation && moderation.pending ? null : await grantDailyExp(db, user, 'comment', { sourceId: commentId });
  return { comment, exp, moderation };
}
/** DELETE /:id/comments/:commentId —— 评论作者 / 本区管理员 / 开发者 */
async function deleteComment(db, user, postId, commentId) {
  requireUser(user);
  const post = await requirePost(db, postId); const row = await db.prepare('SELECT * FROM comments WHERE id = ? AND post_id = ? AND is_deleted = 0').bind(commentId, postId).first();
  if (!row) throw notFound('评论不存在或已被删除', 'COMMENT_NOT_FOUND');
  if (row.author_id !== user.id && !(await canManageBoard(db, user, post.board_id))) throw forbidden('只能删除自己的评论', 'COMMENT_DELETE_FORBIDDEN');
  await db.batch([db.prepare('UPDATE comments SET is_deleted = 1 WHERE id = ?').bind(commentId), db.prepare('UPDATE posts SET comment_count = MAX(comment_count - 1, 0) WHERE id = ?').bind(postId)]);
  return { deleted: true };
}
/** POST /:id/pin | /:id/essence —— 置顶 / 加精（未传 value 时取反） */
async function toggleFlag(db, user, postId, flag, request) {
  requireUser(user);
  const post = await requirePost(db, postId);
  if (!(await canManageBoard(db, user, post.board_id))) throw forbidden('仅本版块管理员或开发者可执行该操作', 'BOARD_ADMIN_ONLY');
  const column = FLAG_COLUMNS[flag]; const raw = (await readJson(request)).value;
  const value = typeof raw === 'boolean' ? raw : raw === 0 || raw === '0' ? false : raw === 1 || raw === '1' ? true : post[column] !== 1;
  if (flag === 'essence') {
    const sql = value
      ? 'UPDATE posts SET is_essence = 1, essenced_at = CURRENT_TIMESTAMP, updated_at = CURRENT_TIMESTAMP WHERE id = ?'
      : 'UPDATE posts SET is_essence = 0, essenced_at = NULL, updated_at = CURRENT_TIMESTAMP WHERE id = ?';
    await db.prepare(sql).bind(postId).run();
  } else {
    await db.prepare('UPDATE posts SET ' + column + ' = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?').bind(value ? 1 : 0, postId).run();
  }
  const row = await db.prepare(POST_SELECT + ' WHERE p.id = ?').bind(postId).first(); const authorRow = await db.prepare('SELECT * FROM users WHERE id = ?').bind(row.author_id).first();
  return { post: serializePost(row, serializeUser(authorRow, user), await hasLiked(db, user, postId)) };
}
/** POST /:id/grant-exp —— 本区管理员 / 开发者手动发放 10 ~ 50 经验（不受每日上限约束） */
async function grantPostExp(db, user, postId, request) {
  requireUser(user);
  const post = await requirePost(db, postId);
  if (!(await canManageBoard(db, user, post.board_id))) throw forbidden('仅本版块管理员或开发者可发放经验', 'BOARD_ADMIN_ONLY');
  const body = await readJson(request);
  let targetId = post.author_id;
  if (body.user_id !== undefined && body.user_id !== null && body.user_id !== '') { targetId = toId(body.user_id); if (!targetId) throw badRequest('目标用户编号不合法', 'INVALID_USER_ID'); }
  const targetRow = await db.prepare('SELECT * FROM users WHERE id = ?').bind(targetId).first(); if (!targetRow) throw notFound('目标用户不存在', 'USER_NOT_FOUND');
  const remark = typeof body.remark === 'string' && body.remark.trim() ? body.remark.trim().slice(0, 100) : null;
  const exp = await grantBonusExp(db, { targetUser: targetRow, amount: body.amount, grantedBy: user.id, remark });
  const refreshed = await db.prepare('SELECT * FROM users WHERE id = ?').bind(targetId).first(); return { granted: exp.awarded, target: serializeUser(refreshed, user), exp };
}
/** 路由入口（index.js 契约）：已处理返回 Response，未命中返回 null */
export async function handle(request, env, ctx, path, url) {
  const { db, user } = ctx;
  const method = request.method.toUpperCase(); const segments = path ? path.split('/').filter(Boolean) : [];
  if (segments.length === 0) {
    if (method === 'GET') return await listPosts(db, user, url);
    if (method === 'POST') return created(await createPost(db, user, request, ctx));
    return null;
  }
  const postId = toId(segments[0]);
  if (!postId) return null; // /the-most 等非数字路径交给 404
  const action = segments[1] || null;
  if (segments.length === 1) {
    if (method === 'GET') return ok(await getPostDetail(db, user, postId));
    if (method === 'PATCH') return ok(await updatePost(db, user, postId, request, ctx));
    if (method === 'DELETE') return ok(await deletePost(db, user, postId));
    return null;
  }
  if (segments.length === 3 && action === 'comments' && method === 'DELETE') {
    const commentId = toId(segments[2]);
    return commentId ? ok(await deleteComment(db, user, postId, commentId)) : null;
  }
  if (segments.length !== 2) return null;
  if (action === 'like') {
    if (method === 'POST') return ok(await toggleLike(db, user, postId, true));
    if (method === 'DELETE') return ok(await toggleLike(db, user, postId, false));
    return null;
  }
  if (method !== 'POST') return null;
  if (action === 'pin') return ok(await toggleFlag(db, user, postId, 'pin', request));
  if (action === 'essence') return ok(await toggleFlag(db, user, postId, 'essence', request));
  if (action === 'comments') return created(await createComment(db, user, postId, request, ctx));
  if (action === 'grant-exp') return ok(await grantPostExp(db, user, postId, request));
  return null;
}