/**
 * src/routes/moderation.js
 * AI 内容审核后台（base: /api/moderation）。
 *   GET  /settings           开发者  —— 读配置（api_key 只回掩码）
 *   PUT  /settings           开发者  —— 改配置（key 不传/空串=保持，null=清空，新值=替换）
 *   POST /test               开发者  —— 用固定文本试调一次模型
 *   GET  /queue              管理员+ —— 待审队列（按状态过滤 + 分页）
 *   POST /queue/:id/approve  管理员+ —— 通过（被拦帖子恢复可见）
 *   POST /queue/:id/reject   管理员+ —— 驳回（帖子置为软删）
 *   GET  /usage?days=7       开发者  —— 用量统计（today / range / daily）
 */
import {
  ok, paginated, readJson, parsePagination, queryString, queryInt, badRequest, conflict, forbidden, notFound
} from '../utils/response.js';
import { requireUser, requireDeveloper, isAdmin } from '../middleware/auth.js';
import { reviewContent, loadModerationSettings, createSystemNotification, TEST_TEXT, DEFAULT_SYSTEM_PROMPT } from '../services/moderation.js';

const FORMATS = ['openai', 'anthropic', 'custom'];
const EFFORTS = ['low', 'medium', 'high'];
const QUEUE_STATUSES = ['pending', 'approved', 'rejected'];

/** 路径段转正整数，非法返回 null */
function toId(value) { const n = Number(value); return Number.isInteger(n) && n > 0 ? n : null; }
/** 开发者或管理员 */
function requireAdmin(user) {
  requireUser(user);
  if (!isAdmin(user)) throw forbidden('仅管理员或开发者可访问审核后台', 'ADMIN_ONLY');
  return user;
}
/** api_key 掩码：长度 ≤8 全星号，否则前 3 + **** + 后 4 */
function maskKey(key) {
  const raw = String(key || '');
  if (!raw) return '';
  return raw.length <= 8 ? '*'.repeat(raw.length) : raw.slice(0, 3) + '****' + raw.slice(-4);
}
/** 对外配置（永不返回明文 key） */
function publicSettings(settings) {
  return {
    enabled: settings.enabled, api_url: settings.api_url, api_format: settings.api_format,
    model: settings.model, reasoning_effort: settings.reasoning_effort,
    api_key_masked: maskKey(settings.api_key), has_api_key: Boolean(settings.api_key),
    custom_payload: settings.custom_payload, price_in: settings.price_in, price_out: settings.price_out,
    price_cache: settings.price_cache || 0,
    system_prompt: settings.system_prompt || '', default_system_prompt: DEFAULT_SYSTEM_PROMPT,
    vision_enabled: settings.vision_enabled, auto_review_new: settings.auto_review_new,
    auto_block: settings.auto_block
  };
}

/** GET /settings */
async function getSettings(db) {
  return { settings: publicSettings(await loadModerationSettings(db)), default_system_prompt: DEFAULT_SYSTEM_PROMPT };
}

/** PUT /settings —— api_key：不传或空串保持不变，null 清空，新值替换 */
async function updateSettings(db, request) {
  const body = await readJson(request);
  await db.prepare('INSERT OR IGNORE INTO moderation_settings (id) VALUES (1)').run();
  const sets = []; const binds = [];
  const push = (column, value) => { sets.push(column + ' = ?'); binds.push(value); };
  const truthy = (value) => value === true || value === 1 || value === '1';

  if (body.enabled !== undefined) push('enabled', truthy(body.enabled) ? 1 : 0);
  if (body.auto_block !== undefined) push('auto_block', truthy(body.auto_block) ? 1 : 0);
  if (body.vision_enabled !== undefined) push('vision_enabled', truthy(body.vision_enabled) ? 1 : 0);
  if (body.auto_review_new !== undefined) push('auto_review_new', truthy(body.auto_review_new) ? 1 : 0);
  if (body.api_url !== undefined) push('api_url', String(body.api_url || '').trim().slice(0, 500));
  if (body.model !== undefined) push('model', String(body.model || '').trim().slice(0, 120));
  if (body.custom_payload !== undefined) push('custom_payload', String(body.custom_payload || '').slice(0, 8000));
  if (body.system_prompt !== undefined) {
    if (typeof body.system_prompt !== 'string') throw badRequest('system_prompt 必须是字符串', 'INVALID_SYSTEM_PROMPT');
    if (body.system_prompt.length > 4000) throw badRequest('system_prompt 长度不能超过 4000 个字符', 'INVALID_SYSTEM_PROMPT');
    push('system_prompt', body.system_prompt);
  }
  if (body.api_format !== undefined) {
    const format = String(body.api_format || '').toLowerCase();
    if (!FORMATS.includes(format)) throw badRequest('api_format 只能是 openai / anthropic / custom', 'INVALID_API_FORMAT');
    push('api_format', format);
  }
  if (body.reasoning_effort !== undefined) {
    const effort = String(body.reasoning_effort || '').toLowerCase();
    if (!EFFORTS.includes(effort)) throw badRequest('reasoning_effort 只能是 low / medium / high', 'INVALID_REASONING_EFFORT');
    push('reasoning_effort', effort);
  }
  for (const key of ['price_in', 'price_out', 'price_cache']) {
    if (body[key] === undefined) continue;
    const value = Number(body[key]);
    if (!Number.isFinite(value) || value < 0) throw badRequest('单价必须是不小于 0 的数字', 'INVALID_PRICE');
    push(key, value);
  }
  if (body.api_key === null) push('api_key', '');
  else if (typeof body.api_key === 'string' && body.api_key.trim() !== '') push('api_key', body.api_key.trim());

  if (sets.length > 0) {
    await db.prepare('UPDATE moderation_settings SET ' + sets.join(', ') + ', updated_at = CURRENT_TIMESTAMP WHERE id = 1')
      .bind(...binds).run();
  }
  return { settings: publicSettings(await loadModerationSettings(db)) };
}

/** POST /test —— 用固定文本试调一次模型 */
async function testModel(env, db, user) {
  const result = await reviewContent(env, db, { targetType: 'test', targetId: null, userId: user.id, text: TEST_TEXT, images: [] });
  // 未启用/未配置时并没有真的调用模型，ok 必须为 false，避免前端把它当成「连接正常」
  const skipped = Boolean(result.skipped);
  return {
    ok: skipped ? false : Boolean(result.ok),
    skipped,
    reason: skipped ? (result.reason || '审核未启用或未配置') : result.reason,
    skipReason: result.skipReason || null,
    latencyMs: result.latencyMs, verdict: result.verdict,
    score: result.score, cost: result.cost, error: result.error,
    tokens: { in: result.tokensIn, out: result.tokensOut }
  };
}

/** GET /queue?status=&page=&pageSize= */
async function listQueue(db, url) {
  const { page, pageSize, limit, offset } = parsePagination(url, { defaultPageSize: 20, maxPageSize: 100 });
  const status = queryString(url, 'status');
  if (status && !QUEUE_STATUSES.includes(status)) throw badRequest('status 只能是 pending / approved / rejected', 'INVALID_QUEUE_STATUS');
  const where = []; const binds = [];
  if (status) { where.push('q.status = ?'); binds.push(status); }
  const whereSql = where.length > 0 ? ' WHERE ' + where.join(' AND ') : '';
  const totalRow = await db.prepare('SELECT COUNT(*) AS total FROM moderation_queue q' + whereSql).bind(...binds).first();
  // post_id：帖子类 = target_id；评论类 = 该评论所属帖子，前端据此跳转
  const rows = await db.prepare("SELECT q.*, u.code_prefix || '-' || u.code_number AS user_code, u.nickname AS user_nickname,"
    + ' p.title AS post_title,'
    + " CASE WHEN q.target_type = 'post' THEN q.target_id"
    + "      WHEN q.target_type = 'comment' THEN (SELECT pc.post_id FROM comments pc WHERE pc.id = q.target_id)"
    + '      ELSE NULL END AS post_id'
    + ' FROM moderation_queue q LEFT JOIN users u ON u.id = q.user_id'
    + " LEFT JOIN posts p ON p.id = CASE WHEN q.target_type = 'post' THEN q.target_id"
    + "      WHEN q.target_type = 'comment' THEN (SELECT pc.post_id FROM comments pc WHERE pc.id = q.target_id)"
    + '      ELSE NULL END' + whereSql
    + ' ORDER BY q.created_at DESC, q.id DESC LIMIT ? OFFSET ?').bind(...binds, limit, offset).all();
  const items = ((rows && rows.results) || []).map((row) => ({
    id: row.id, target_type: row.target_type, target_id: row.target_id, user_id: row.user_id,
    user_code: row.user_code || '', user_nickname: row.user_nickname || '', post_title: row.post_title || null,
    post_id: row.post_id || null,
    content: row.content, score: Number(row.score) || 0, verdict: row.verdict, reason: row.reason || '',
    status: row.status, reviewed_by: row.reviewed_by, reviewed_at: row.reviewed_at, created_at: row.created_at
  }));
  return paginated(items, { page, pageSize, total: Number(totalRow && totalRow.total) || 0 });
}

/** POST /queue/:id/approve | /queue/:id/reject */
async function reviewQueueItem(db, user, id, approve) {
  const row = await db.prepare('SELECT * FROM moderation_queue WHERE id = ?').bind(id).first();
  if (!row) throw notFound('审核条目不存在', 'MODERATION_ITEM_NOT_FOUND');
  const statements = [
    db.prepare('UPDATE moderation_queue SET status = ?, reviewed_by = ?, reviewed_at = CURRENT_TIMESTAMP WHERE id = ?')
      .bind(approve ? 'approved' : 'rejected', user.id, id)
  ];
  let postRow = null;
  let commentRow = null;
  if (row.target_id) {
    if (row.target_type === 'post') {
      postRow = await db.prepare('SELECT id, title, is_deleted FROM posts WHERE id = ?').bind(row.target_id).first();
      statements.push(db.prepare('UPDATE posts SET is_deleted = ? WHERE id = ?').bind(approve ? 0 : 1, row.target_id));
    }
    if (row.target_type === 'comment') {
      commentRow = await db.prepare(
        'SELECT c.id, c.post_id, c.content, c.is_deleted, p.title AS post_title'
        + ' FROM comments c LEFT JOIN posts p ON p.id = c.post_id WHERE c.id = ?'
      ).bind(row.target_id).first();
      statements.push(db.prepare('UPDATE comments SET is_deleted = ? WHERE id = ?').bind(approve ? 0 : 1, row.target_id));
      if (commentRow && commentRow.post_id) {
        const wasDeleted = Number(commentRow.is_deleted) === 1;
        if (wasDeleted && approve) {
          statements.push(db.prepare('UPDATE posts SET comment_count = comment_count + 1 WHERE id = ?').bind(commentRow.post_id));
        } else if (!wasDeleted && !approve) {
          statements.push(db.prepare('UPDATE posts SET comment_count = MAX(comment_count - 1, 0) WHERE id = ?').bind(commentRow.post_id));
        }
      }
    }
  }
  await db.batch(statements);
  if (row.user_id && row.target_id) {
    const reasonText = String(row.reason || '').trim().slice(0, 300);
    if (row.target_type === 'post') {
      const postTitle = (postRow && postRow.title) || '（原帖）';
      await createSystemNotification(db, {
        userId: row.user_id,
        kind: approve ? 'mod_approved' : 'mod_rejected',
        targetType: 'post',
        targetId: row.target_id,
        postId: row.target_id,
        title: approve ? '帖子人工复核已通过' : '帖子未通过人工复核',
        body: approve
          ? `你的帖子《${postTitle}》已通过管理员人工复核，现已恢复上线展示。`
          : `你的帖子《${postTitle}》未通过管理员人工复核，将维持拦截状态。${reasonText ? '拦截原因：' + reasonText : ''}`,
        reason: approve ? '' : reasonText
      });
    } else if (row.target_type === 'comment') {
      const postId = commentRow ? commentRow.post_id : null;
      const postTitle = (commentRow && commentRow.post_title) || '（原帖）';
      const rawContent = (commentRow && commentRow.content) || row.content || '';
      const plainComment = String(rawContent).replace(/\s+/g, ' ').trim();
      const commentExcerpt = plainComment.length > 60 ? plainComment.slice(0, 60) + '…' : plainComment;
      const excerptPart = commentExcerpt ? `「${commentExcerpt}」` : '';
      await createSystemNotification(db, {
        userId: row.user_id,
        kind: approve ? 'mod_approved' : 'mod_rejected',
        targetType: 'comment',
        targetId: row.target_id,
        postId,
        title: approve ? '评论人工复核已通过' : '评论未通过人工复核',
        body: approve
          ? `你在帖子《${postTitle}》下的评论${excerptPart}已通过管理员人工复核，现已恢复展示。`
          : `你在帖子《${postTitle}》下的评论${excerptPart}未通过管理员人工复核，将维持拦截状态。${reasonText ? '拦截原因：' + reasonText : ''}`,
        reason: approve ? '' : reasonText
      });
    }
  }
  const fresh = await db.prepare('SELECT * FROM moderation_queue WHERE id = ?').bind(id).first();
  return { item: fresh };
}

/** 本地（东八区）日期字符串，offsetDays 为相对今天的天数 */
function dayString(offsetDays = 0) {
  return new Date(Date.now() + 8 * 3600 * 1000 + offsetDays * 86400000).toISOString().slice(0, 10);
}

/** GET /usage?days=7 */
async function usageStats(db, url) {
  let days = Number(queryInt(url, 'days', 7));
  days = Math.min(90, Math.max(1, days || 7));
  const rows = await db.prepare('SELECT day, COUNT(*) AS calls, COALESCE(SUM(tokens_in), 0) AS tokens_in,'
    + ' COALESCE(SUM(tokens_out), 0) AS tokens_out, COALESCE(SUM(tokens_cached), 0) AS tokens_cached, COALESCE(SUM(cost), 0) AS cost,'
    + ' SUM(CASE WHEN ok = 0 THEN 1 ELSE 0 END) AS errors'
    + ' FROM moderation_usage WHERE day >= ? GROUP BY day ORDER BY day ASC').bind(dayString(-(days - 1))).all();
  const daily = ((rows && rows.results) || []).map((row) => ({
    day: row.day, calls: Number(row.calls) || 0, tokens_in: Number(row.tokens_in) || 0,
    tokens_out: Number(row.tokens_out) || 0, tokens_cached: Number(row.tokens_cached) || 0,
    cost: Math.round((Number(row.cost) || 0) * 1e6) / 1e6,
    errors: Number(row.errors) || 0
  }));
  const empty = { calls: 0, tokens_in: 0, tokens_out: 0, tokens_cached: 0, cost: 0, errors: 0 };
  const today = daily.find((row) => row.day === dayString(0)) || { day: dayString(0), ...empty };
  const range = daily.reduce((sum, row) => ({
    calls: sum.calls + row.calls, tokens_in: sum.tokens_in + row.tokens_in,
    tokens_out: sum.tokens_out + row.tokens_out, tokens_cached: sum.tokens_cached + row.tokens_cached,
    cost: Math.round((sum.cost + row.cost) * 1e6) / 1e6, errors: sum.errors + row.errors
  }), { calls: 0, tokens_in: 0, tokens_out: 0, tokens_cached: 0, cost: 0, errors: 0 });
  return { days, today, range, daily };
}

/** 扫描进度单行（缺行则补默认） */
async function loadScan(db) {
  try {
    let row = await db.prepare('SELECT * FROM moderation_scan WHERE id = 1').first();
    if (!row) {
      await db.prepare('INSERT OR IGNORE INTO moderation_scan (id) VALUES (1)').run();
      row = await db.prepare('SELECT * FROM moderation_scan WHERE id = 1').first();
    }
    return row || {};
  } catch { return {}; }
}
/** GET /rescan —— 当前进度 */
async function scanStatus(db) {
  const row = await loadScan(db);
  return {
    running: Number(row.running) === 1, cursor: Number(row.cursor) || 0, total: Number(row.total) || 0,
    scanned: Number(row.scanned) || 0, flagged: Number(row.flagged) || 0,
    startedAt: row.started_at || null, finishedAt: row.finished_at || null
  };
}
/** POST /rescan —— 开始全站审核（已有任务在跑 → 409） */
async function startScan(db) {
  const status = await scanStatus(db);
  if (status.running) throw conflict('已有全站审核任务在进行中', 'SCAN_RUNNING');
  const total = Number((await db.prepare('SELECT COUNT(*) AS c FROM posts WHERE is_deleted = 0').first()).c) || 0;
  await db.prepare("UPDATE moderation_scan SET running = 1, cursor = 0, total = ?, scanned = 0, flagged = 0, started_at = CURRENT_TIMESTAMP, finished_at = NULL, updated_at = CURRENT_TIMESTAMP WHERE id = 1").bind(total).run();
  return { total, running: true };
}
/** POST /rescan/step —— 每次最多 20 条、并行审核，单次控制在 8~10 秒内 */
async function stepScan(env, db, url) {
  const status = await scanStatus(db);
  if (!status.running) return { ...status, done: true, processed: 0 };
  const batch = Math.min(20, Math.max(1, Number(queryInt(url, 'batch', 5)) || 5));
  const rows = ((await db.prepare('SELECT id, title, content, images_json, author_id FROM posts WHERE is_deleted = 0 AND id > ? ORDER BY id ASC LIMIT ?').bind(status.cursor, batch).all()).results) || [];
  const outcomes = await Promise.all(rows.map((row) => {
    let images = [];
    try { images = JSON.parse(row.images_json || '[]'); } catch { images = []; }
    return reviewContent(env, db, { targetType: 'post', targetId: row.id, userId: row.author_id, text: row.title + '\n' + row.content, images, manual: true });
  }));
  const flagged = status.flagged + outcomes.filter((item) => item.risky).length;
  const scanned = status.scanned + rows.length;
  const cursor = rows.length > 0 ? rows[rows.length - 1].id : status.cursor;
  const done = rows.length < batch;
  if (done) await db.prepare('UPDATE moderation_scan SET cursor = ?, scanned = ?, flagged = ?, running = 0, finished_at = CURRENT_TIMESTAMP, updated_at = CURRENT_TIMESTAMP WHERE id = 1').bind(cursor, scanned, flagged).run();
  else await db.prepare('UPDATE moderation_scan SET cursor = ?, scanned = ?, flagged = ?, updated_at = CURRENT_TIMESTAMP WHERE id = 1').bind(cursor, scanned, flagged).run();
  return { running: !done, cursor, total: status.total, scanned, flagged, done, processed: rows.length };
}
/** POST /rescan/cancel —— 停止当前任务 */
async function cancelScan(db) {
  await loadScan(db);
  await db.prepare('UPDATE moderation_scan SET running = 0, finished_at = CURRENT_TIMESTAMP, updated_at = CURRENT_TIMESTAMP WHERE id = 1').run();
  return { running: false };
}

/** 路由入口（index.js 契约）：已处理返回 Response，未命中返回 null */
export async function handle(request, env, ctx, path, url) {
  const { db, user } = ctx;
  const method = request.method.toUpperCase();
  const segments = path ? path.split('/').filter(Boolean) : [];
  const action = segments[0] || '';

  if (action === 'settings') {
    requireDeveloper(user);
    if (method === 'GET') return ok(await getSettings(db));
    if (method === 'PUT' || method === 'PATCH') return ok(await updateSettings(db, request));
    return null;
  }
  if (action === 'test') {
    if (method !== 'POST') return null;
    requireDeveloper(user);
    return ok(await testModel(env, db, user));
  }
  if (action === 'usage') {
    if (method !== 'GET') return null;
    requireDeveloper(user);
    return ok(await usageStats(db, url));
  }
  if (action === 'rescan') {
    requireDeveloper(user);
    if (segments.length === 1 && method === 'GET') return ok(await scanStatus(db));
    if (segments.length === 1 && method === 'POST') return ok(await startScan(db));
    if (segments.length === 2 && segments[1] === 'step' && method === 'POST') return ok(await stepScan(env, db, url));
    if (segments.length === 2 && segments[1] === 'cancel' && method === 'POST') return ok(await cancelScan(db));
    return null;
  }
  if (action === 'queue') {
    requireAdmin(user);
    if (segments.length === 1 && method === 'GET') return await listQueue(db, url);
    if (segments.length === 3 && method === 'POST' && (segments[2] === 'approve' || segments[2] === 'reject')) {
      const id = toId(segments[1]);
      if (!id) return null;
      return ok(await reviewQueueItem(db, user, id, segments[2] === 'approve'));
    }
    return null;
  }
  return null;
}