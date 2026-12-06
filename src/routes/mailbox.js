/**
 * src/routes/mailbox.js
 * 开发者信箱路由（base: /api/mailbox）
 * 成员提交建议 / 我的提交 / 开发者查看全部（含未读数）/ 标记已读。
 */
import {
  ok, created, readJson, queryString, requireString, badRequest, notFound
} from '../utils/response.js';
import { requireUser, requireRole, requireDeveloper, serializeUser } from '../middleware/auth.js';

const MAX_SUBJECT = 100;
const MAX_CONTENT = 5000;
const MAX_REPLY = 1000;
const MAX_LIST = 200;
const STATUS_VALUES = ['unread', 'read'];

/** 路径片段转正整数，非法返回 null */
function toId(value) {
  const n = Number(value);
  return Number.isInteger(n) && n > 0 ? n : null;
}

/** 批量取用户行 → Map(id, row)，避免列表 N+1 查询 */
async function usersByIds(db, ids) {
  const unique = [...new Set(ids.filter((id) => Number.isInteger(id) && id > 0))];
  if (unique.length === 0) return new Map();
  const holders = unique.map(() => '?').join(', ');
  const rows = await db.prepare('SELECT * FROM users WHERE id IN (' + holders + ')').bind(...unique).all();
  return new Map(((rows && rows.results) || []).map((row) => [row.id, row]));
}

/**
 * MailItem 序列化（契约 §6）
 * { id, subject, content, status, created_at, sender: User }
 */
function serializeMail(row, senderRow, viewer) {
  if (!row) return null;
  return {
    id: row.id,
    sender_id: row.sender_id,
    subject: row.subject,
    content: row.content,
    status: row.status,
    created_at: row.created_at,
    sender: serializeUser(senderRow || null, viewer)
  };
}

/** 批量序列化信件：一次性补齐发送者信息 */
async function serializeMails(db, rows, viewer) {
  const senders = await usersByIds(db, rows.map((row) => row.sender_id));
  return rows.map((row) => serializeMail(row, senders.get(row.sender_id), viewer));
}

/** 读取信件原始行，不存在抛 404 */
async function requireMailRow(db, id) {
  const row = await db.prepare('SELECT * FROM dev_mailbox WHERE id = ?').bind(id).first();
  if (!row) throw notFound('信件不存在', 'MAIL_NOT_FOUND');
  return row;
}

/** 未读信件数（开发者信箱角标） */
async function countUnread(db) {
  const row = await db.prepare("SELECT COUNT(*) AS total FROM dev_mailbox WHERE status = 'unread'").first();
  return Number(row && row.total) || 0;
}

/** POST / —— 成员向开发者信箱提交建议 */
async function submitMail(db, user, request) {
  requireUser(user);
  const body = await readJson(request);
  const subject = requireString(body.subject, '信件主题', { min: 1, max: MAX_SUBJECT });
  const content = requireString(body.content, '信件内容', { min: 1, max: MAX_CONTENT });

  const inserted = await db.prepare(
    'INSERT INTO dev_mailbox (sender_id, subject, content, status) VALUES (?, ?, ?, ?)'
  ).bind(user.id, subject, content, 'unread').run();
  const id = Number(inserted && inserted.meta && inserted.meta.last_row_id);
  const row = await db.prepare('SELECT * FROM dev_mailbox WHERE id = ?').bind(id).first();
  if (!row) throw badRequest('信件提交失败，请稍后重试', 'MAIL_CREATE_FAILED');
  return { message: serializeMail(row, user, user) };
}

/** GET /mine —— 我的提交记录（新的在前） */
async function listMine(db, user) {
  const rows = await db.prepare(
    'SELECT * FROM dev_mailbox WHERE sender_id = ? ORDER BY created_at DESC, id DESC LIMIT ?'
  ).bind(user.id, MAX_LIST).all();
  return { items: await serializeMails(db, (rows && rows.results) || [], user) };
}

/** GET / —— 开发者查看全部信件（可用 ?status=unread|read 过滤）+ 未读数 */
async function listAll(db, user, url) {
  const where = [];
  const binds = [];
  const status = queryString(url, 'status');
  if (status) {
    if (!STATUS_VALUES.includes(status)) throw badRequest('status 只能是 unread 或 read', 'INVALID_MAIL_STATUS');
    where.push('status = ?');
    binds.push(status);
  }
  const whereSql = where.length > 0 ? ' WHERE ' + where.join(' AND ') : '';
  const rows = await db.prepare(
    'SELECT * FROM dev_mailbox' + whereSql + ' ORDER BY created_at DESC, id DESC LIMIT ?'
  ).bind(...binds, MAX_LIST).all();
  return {
    items: await serializeMails(db, (rows && rows.results) || [], user),
    unreadCount: await countUnread(db)
  };
}

/** POST /:id/read —— 开发者标记信件已读（重复标记幂等） */
async function markRead(db, user, id) {
  const row = await requireMailRow(db, id);
  if (row.status !== 'read') {
    await db.prepare("UPDATE dev_mailbox SET status = 'read' WHERE id = ?").bind(id).run();
  }
  const fresh = await db.prepare('SELECT * FROM dev_mailbox WHERE id = ?').bind(id).first();
  const senderRow = await db.prepare('SELECT * FROM users WHERE id = ?').bind(fresh.sender_id).first();
  return { message: serializeMail(fresh, senderRow, user) };
}

/** POST /:id/reply —— 管理员 / 开发者通过站内私信回复来信人，并标记已读 */
async function replyMail(db, user, id, request) {
  const body = await readJson(request);
  const content = requireString(body.content, '回复内容', { min: 1, max: MAX_REPLY });
  const row = await requireMailRow(db, id);
  const dmContent = `【开发者信箱回复 · ${row.subject}】\n${content}`;
  await db.batch([
    db.prepare('INSERT INTO direct_messages (from_id, to_id, content, is_read) VALUES (?, ?, ?, 0)')
      .bind(user.id, row.sender_id, dmContent),
    db.prepare("UPDATE dev_mailbox SET status = 'read' WHERE id = ?").bind(id)
  ]);
  return { replied: true, id, status: 'read' };
}

/**
 * 路由入口（index.js 契约）
 * @returns {Promise<Response|null>} 已处理返回 Response，未命中返回 null
 */
export async function handle(request, env, ctx, path, url) {
  const db = ctx.db;
  const user = ctx.user;
  const method = request.method.toUpperCase();
  const segments = path ? path.split('/').filter(Boolean) : [];

  if (segments.length === 0) {
    // 成员提交建议 / 开发者收件箱
    if (method === 'POST') return created(await submitMail(db, user, request));
    if (method === 'GET') {
      requireDeveloper(user);
      return ok(await listAll(db, user, url));
    }
    return null;
  }

  if (segments.length === 1 && segments[0] === 'mine' && method === 'GET') {
    requireUser(user);
    return ok(await listMine(db, user));
  }

  if (segments.length === 2 && segments[1] === 'read' && method === 'POST') {
    const id = toId(segments[0]);
    if (!id) return null;
    requireDeveloper(user);
    return ok(await markRead(db, user, id));
  }

  if (segments.length === 2 && segments[1] === 'reply' && method === 'POST') {
    const id = toId(segments[0]);
    if (!id) return null;
    requireRole(user, 'admin', '仅管理员或开发者可回复信件');
    return ok(await replyMail(db, user, id, request));
  }

  return null;
}
