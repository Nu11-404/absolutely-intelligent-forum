/**
 * src/routes/users.js
 * 用户中心路由（base: /api/users、/api/upload、/api/media）
 * 搜索 / 概览 / 资料与昵称 / 签到 / 他人主页 / 关注关系 / 空间动态 / R2 上传 / 媒体流。
 */
import {
  ok, created, badRequest, forbidden, notFound, conflict, readJson, readForm,
  paginated, parsePagination, requireString, HttpError
} from '../utils/response.js';
import { requireUser, serializeUser, countOnlineUsers, ONLINE_WINDOW_MINUTES } from '../middleware/auth.js';
import { reviewContent } from '../services/moderation.js';
import { grantDailyExp, todayExpSummary, todayDateString } from '../utils/expEngine.js';
import { normalizeCodeNumber } from '../utils/idGenerator.js';
import { sanitizeSpeechFrame } from '../utils/speechFrame.js';

const PHOTO_MAX_BYTES = 1024 * 1024;
const STICKER_MAX_BYTES = 1024 * 1024;
const MAX_USER_STICKERS = 150;
const VIDEO_MAX_BYTES = 100 * 1024 * 1024;
const VIDEO_MAX_DURATION = 60;
const MAX_MOMENT_PHOTOS = 9;
const MEDIA_PATH = '/api/media/';
const MIME_BY_EXT = {
  jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', webp: 'image/webp', gif: 'image/gif', avif: 'image/avif',
  mp4: 'video/mp4', webm: 'video/webm', mov: 'video/quicktime'
};
const ALLOWED_IMAGE_MIMES = new Set(['image/jpeg', 'image/png', 'image/webp', 'image/gif', 'image/avif']);
const ALLOWED_IMAGE_EXTS = new Set(['jpg', 'jpeg', 'png', 'webp', 'gif', 'avif']);
const ALLOWED_VIDEO_MIMES = new Set(['video/mp4', 'video/webm', 'video/quicktime']);
const ALLOWED_VIDEO_EXTS = new Set(['mp4', 'webm', 'mov']);
const SAFE_SERVE_MIMES = new Set([...ALLOWED_IMAGE_MIMES, ...ALLOWED_VIDEO_MIMES]);

function assertSafeMediaUrl(raw, label) {
  const url = clampText(raw, label, 500);
  if (!url) return '';
  const isInternal = url.startsWith('/api/media/') && !url.includes('..');
  const isHttp = /^https?:\/\//i.test(url);
  if (!isInternal && !isHttp) {
    throw badRequest(`${label}仅支持站内媒体或 http(s) 链接`, 'INVALID_MEDIA_URL');
  }
  return url;
}
/* ----------------------------- D1 快捷封装 ----------------------------- */
const all = (db, sql, ...params) => db.prepare(sql).bind(...params).all();
const first = (db, sql, ...params) => db.prepare(sql).bind(...params).first();
const run = (db, sql, ...params) => db.prepare(sql).bind(...params).run();
/** 更新 users 表若干列（自动维护 updated_at，列名由内部白名单传入） */
const updateUser = (db, id, columns, values) =>
  run(
    db,
    `UPDATE users SET ${columns.map((column) => `${column} = ?`).join(', ')}, updated_at = CURRENT_TIMESTAMP WHERE id = ?`,
    ...values,
    id
  );
/** 互相关注即好友的计数 SQL */
const FRIEND_COUNT_SQL = `SELECT COUNT(*) AS value FROM follows f1
  JOIN follows f2 ON f2.follower_id = f1.following_id AND f2.following_id = f1.follower_id
  WHERE f1.follower_id = ?`;
/** 我加入的版块（LEFT JOIN 取每个版块最新一条未删除帖子） */
const MY_BOARDS_SQL = `SELECT b.*, lp.title AS latest_post_title, lp.created_at AS latest_activity_at
  FROM board_members bm
  JOIN boards b ON b.id = bm.board_id
  LEFT JOIN (
    SELECT board_id, title, created_at,
           ROW_NUMBER() OVER (PARTITION BY board_id ORDER BY created_at DESC, id DESC) AS rn
    FROM posts WHERE is_deleted = 0
  ) lp ON lp.board_id = b.id AND lp.rn = 1
  WHERE bm.user_id = ? AND b.status = 'approved'
  ORDER BY CASE b.board_type WHEN 'main' THEN 0 ELSE 1 END, b.created_at ASC`;

async function countValue(db, sql, ...params) {
  const row = await first(db, sql, ...params);
  return Number((row && row.value) || 0);
}

const splitPath = (path) => String(path || '').split('/').map((s) => s.trim()).filter(Boolean);

/** 文本字段：去首尾空格 + 长度校验（null / undefined → 空串） */
function clampText(value, label, max) {
  if (value === null || value === undefined) return '';
  if (typeof value !== 'string') throw badRequest(`${label}必须为字符串`, 'INVALID_FIELD');
  const text = value.trim();
  if (text.length > max) throw badRequest(`${label}长度不能超过 ${max} 个字符`, 'INVALID_FIELD');
  return text;
}

function parseJsonArray(raw) {
  try {
    const parsed = JSON.parse(raw || '[]');
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

/** 按编号找用户：SYZ-1001 / DEV-0000 / 1001 均可命中 */
async function findUserByCode(db, raw) {
  const text = String(raw || '').trim();
  const number = normalizeCodeNumber(text);
  if (!number) throw notFound('用户不存在', 'USER_NOT_FOUND');
  const prefix = text.match(/^(DEV|SYZ)/i);
  const user = prefix
    ? await first(db, 'SELECT * FROM users WHERE code_prefix = ? AND code_number = ?', prefix[1].toUpperCase(), number)
    : await first(db, 'SELECT * FROM users WHERE code_number = ?', number);
  if (!user) throw notFound('用户不存在', 'USER_NOT_FOUND');
  return user;
}

/** 关注状态：我关注他 / 他关注我 / 好友（互相关注） */
async function followState(db, meId, targetId) {
  const rows = await all(
    db,
    `SELECT follower_id, following_id FROM follows
      WHERE (follower_id = ? AND following_id = ?) OR (follower_id = ? AND following_id = ?)`,
    meId, targetId, targetId, meId
  );
  const pairs = (rows && rows.results) || [];
  const isFollowing = pairs.some((row) => row.follower_id === meId && row.following_id === targetId);
  const isFollowedBy = pairs.some((row) => row.follower_id === targetId && row.following_id === meId);
  return { isFollowing, isFollowedBy, isFriend: isFollowing && isFollowedBy };
}
/* ------------------------------- 序列化 ------------------------------- */
function serializeBoard(row) {
  return {
    id: row.id, name: row.name, description: row.description || '',
    board_type: row.board_type, status: row.status, creator_id: row.creator_id,
    member_count: Number(row.member_count) || 0,
    latest_activity_at: row.latest_activity_at || null,
    latest_post_title: row.latest_post_title || null, created_at: row.created_at
  };
}

function serializePost(row, viewer, author) {
  const content = String(row.content || '');
  const plain = content.replace(/\s+/g, ' ').trim();
  return {
    id: row.id, board_id: row.board_id, board_name: row.board_name || '',
    author: serializeUser(author, viewer), title: row.title,
    excerpt: plain.length > 140 ? `${plain.slice(0, 140)}…` : plain,
    content, has_image: Number(row.has_image) === 1,
    images: parseJsonArray(row.images_json), font_style: row.font_style || null,
    is_pinned: Number(row.is_pinned) === 1, is_essence: Number(row.is_essence) === 1,
    like_count: Number(row.like_count) || 0, comment_count: Number(row.comment_count) || 0,
    liked: Boolean(row.liked_by), created_at: row.created_at
  };
}

function serializeMoment(row, viewer, author) {
  return {
    id: row.id, user_id: row.user_id, author: author ? serializeUser(author, viewer) : null,
    text_content: row.text_content || '', photos: parseJsonArray(row.photos_json),
    video_url: row.video_url || null, video_duration: Number(row.video_duration) || 0,
    created_at: row.created_at, canDelete: Boolean(viewer && viewer.id === row.user_id)
  };
}
/* ------------------------------- R2 上传 ------------------------------- */
function requireMedia(env) {
  if (!env || !env.MEDIA || typeof env.MEDIA.put !== 'function') {
    throw new HttpError(503, '媒体存储未绑定（env.MEDIA）', 'MEDIA_UNAVAILABLE');
  }
  return env.MEDIA;
}

function randomSuffix() {
  const bytes = crypto.getRandomValues(new Uint8Array(6));
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('');
}

function extensionOf(file) {
  const name = String((file && file.name) || '');
  const dot = name.lastIndexOf('.');
  if (dot > -1 && dot < name.length - 1) {
    const ext = name.slice(dot + 1).toLowerCase().replace(/[^a-z0-9]/g, '');
    if (ext) return ext.slice(0, 5);
  }
  const type = String((file && file.type) || '');
  return Object.keys(MIME_BY_EXT).find((key) => MIME_BY_EXT[key] === type) || 'bin';
}

function pickUploadFile(form) {
  const file = form.get('file');
  if (!file || typeof file === 'string' || typeof file.arrayBuffer !== 'function') {
    throw badRequest('请选择要上传的文件（字段名 file）', 'FILE_REQUIRED');
  }
  return file;
}

/** 校验大小与白名单类型 → 写入 env.MEDIA → 返回 { key, url, size } */
async function saveUpload(env, folder, user, file, maxBytes, allowedMimes, allowedExts) {
  const media = requireMedia(env);
  const size = Number((file && file.size) || 0);
  if (!size) throw badRequest('上传文件为空', 'EMPTY_FILE');
  if (size > maxBytes) throw badRequest(`文件过大，最大允许 ${Math.round(maxBytes / 1024 / 1024)}MB`, 'FILE_TOO_LARGE');
  const rawType = String((file && file.type) || '').split(';')[0].trim().toLowerCase();
  if (!allowedMimes.has(rawType)) {
    throw badRequest('不支持的文件类型（仅支持常见光栅图片或 MP4/WebM/MOV 视频）', 'INVALID_FILE_TYPE');
  }
  let ext = extensionOf(file);
  if (!allowedExts.has(ext)) {
    ext = Object.keys(MIME_BY_EXT).find((k) => MIME_BY_EXT[k] === rawType && allowedExts.has(k)) || 'bin';
  }
  if (!allowedExts.has(ext)) throw badRequest('不支持的文件扩展名', 'INVALID_FILE_TYPE');
  const key = `${folder}/${user.id}/${Date.now()}-${randomSuffix()}.${ext}`;
  const contentType = MIME_BY_EXT[ext] || rawType;
  await media.put(key, await file.arrayBuffer(), { httpMetadata: { contentType } });
  return { key, url: `${MEDIA_PATH}${key}`, size };
}

let stickersTableReady = false;
async function ensureStickersTable(db) {
  if (stickersTableReady) return;
  await db.exec(`
    CREATE TABLE IF NOT EXISTS user_stickers (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER NOT NULL,
      name TEXT DEFAULT '',
      url TEXT NOT NULL,
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP
    );
    CREATE INDEX IF NOT EXISTS idx_user_stickers_user ON user_stickers(user_id, created_at DESC, id DESC);
  `);
  stickersTableReady = true;
}

function serializeSticker(row) {
  return {
    id: Number(row.id),
    name: row.name || '',
    url: row.url || '',
    created_at: row.created_at
  };
}

/** POST /api/upload/photo | video | avatar | sticker */
async function handleUpload(request, env, ctx, kind) {
  const me = requireUser(ctx.user);
  const form = await readForm(request);
  const file = pickUploadFile(form);
  const contentType = String(file.type || '').split(';')[0].trim().toLowerCase();

  if (kind === 'video') {
    if (!ALLOWED_VIDEO_MIMES.has(contentType)) throw badRequest('仅支持上传 MP4 / WebM / MOV 视频文件', 'INVALID_FILE_TYPE');
    const duration = Math.trunc(Number(form.get('duration')));
    if (!Number.isFinite(duration) || duration <= 0) throw badRequest('缺少视频时长 duration（秒）', 'INVALID_VIDEO_DURATION');
    if (duration > VIDEO_MAX_DURATION) throw badRequest(`视频时长不能超过 ${VIDEO_MAX_DURATION} 秒`, 'VIDEO_TOO_LONG');
    const saved = await saveUpload(env, 'videos', me, file, VIDEO_MAX_BYTES, ALLOWED_VIDEO_MIMES, ALLOWED_VIDEO_EXTS);
    return ok({ url: saved.url, size: saved.size, duration });
  }

  if (!ALLOWED_IMAGE_MIMES.has(contentType)) throw badRequest('仅支持上传 JPG / PNG / WebP / GIF / AVIF 图片文件', 'INVALID_FILE_TYPE');

  if (kind === 'sticker') {
    await ensureStickersTable(ctx.db);
    const total = await countValue(ctx.db, 'SELECT COUNT(*) AS value FROM user_stickers WHERE user_id = ?', me.id);
    if (total >= MAX_USER_STICKERS) {
      throw badRequest(`最多可收藏 ${MAX_USER_STICKERS} 个自定义表情，请先清理部分表情`, 'STICKER_LIMIT_REACHED');
    }
    const rawName = form.get('name');
    const cleanName = typeof rawName === 'string'
      ? clampText(rawName, '表情名称', 30)
      : String(file.name || '').replace(/\.[^.]+$/, '').trim().slice(0, 30);
    const saved = await saveUpload(env, 'stickers', me, file, STICKER_MAX_BYTES, ALLOWED_IMAGE_MIMES, ALLOWED_IMAGE_EXTS);
    const res = await run(
      ctx.db,
      'INSERT INTO user_stickers (user_id, name, url) VALUES (?, ?, ?)',
      me.id, cleanName, saved.url
    );
    const newId = res && res.meta ? res.meta.last_row_id : null;
    const row = newId
      ? await first(ctx.db, 'SELECT * FROM user_stickers WHERE id = ?', newId)
      : await first(ctx.db, 'SELECT * FROM user_stickers WHERE user_id = ? ORDER BY id DESC LIMIT 1', me.id);
    ctx.waitUntil(reviewContent(ctx.env, ctx.db, {
      targetType: 'sticker',
      targetId: row && row.id,
      userId: me.id,
      text: cleanName || '用户自定义表情包',
      images: [saved.url]
    }).catch(() => {}));
    return created({ sticker: serializeSticker(row), url: saved.url, size: saved.size });
  }

  const saved = await saveUpload(env, kind === 'avatar' ? 'avatars' : 'photos', me, file, PHOTO_MAX_BYTES, ALLOWED_IMAGE_MIMES, ALLOWED_IMAGE_EXTS);
  if (kind === 'avatar') {
    await updateUser(ctx.db, me.id, ['avatar_url'], [saved.url]);
    // 头像异步送审：把图片地址一并带上，模型不支持图片也不会报错
    ctx.waitUntil(reviewContent(ctx.env, ctx.db, { targetType: 'avatar', targetId: me.id, userId: me.id, text: '用户头像更新', images: [saved.url] }).catch(() => {}));
    return ok({ url: saved.url });
  }
  return ok({ url: saved.url, size: saved.size });
}

/** GET /api/media/:key —— key 为原始（可能 URL 编码）的完整路径 */
async function serveMedia(request, env, ctx) {
  const media = requireMedia(env);
  const rawPath = String(ctx.pathname || '');
  const index = rawPath.indexOf(MEDIA_PATH);
  let key = index >= 0 ? rawPath.slice(index + MEDIA_PATH.length) : '';
  try {
    key = decodeURIComponent(key);
  } catch {
    // 非法百分号编码时沿用原始 key
  }
  key = key.replace(/^\/+/, '');
  if (!key || key.includes('..')) throw notFound('媒体文件不存在', 'MEDIA_NOT_FOUND');
  // 支持 Range 请求：视频拖动进度条、iOS Safari 播放都依赖 206 分段响应
  const rangeHeader = request.headers.get('range');
  const object = rangeHeader ? await media.get(key, { range: request.headers }) : await media.get(key);
  if (!object) throw notFound('媒体文件不存在', 'MEDIA_NOT_FOUND');
  const rawType = String((object.httpMetadata && object.httpMetadata.contentType) || '').split(';')[0].trim().toLowerCase();
  const isSafeInline = SAFE_SERVE_MIMES.has(rawType);
  const headers = {
    'content-type': isSafeInline ? rawType : 'application/octet-stream',
    'cache-control': 'public, max-age=31536000, immutable',
    'accept-ranges': 'bytes',
    'content-security-policy': "default-src 'none'; sandbox",
    'x-content-type-options': 'nosniff'
  };
  if (!isSafeInline) headers['content-disposition'] = 'attachment';
  if (object.httpEtag) headers.etag = object.httpEtag;
  const method = String(request.method || 'GET').toUpperCase();

  const range = object.range;
  if (range && typeof range.offset === 'number' && typeof range.length === 'number' && range.length > 0) {
    const end = range.offset + range.length - 1;
    headers['content-range'] = `bytes ${range.offset}-${end}/${object.size}`;
    headers['content-length'] = String(range.length);
    return new Response(method === 'HEAD' ? null : object.body, { status: 206, headers });
  }

  if (typeof object.size === 'number') headers['content-length'] = String(object.size);
  return new Response(method === 'HEAD' ? null : object.body, { status: 200, headers });
}
/* ------------------------------- 用户接口 ------------------------------- */
/** GET /api/users/search?q= */
async function searchUsers(ctx, url) {
  const me = requireUser(ctx.user);
  const keyword = String(url.searchParams.get('q') || '').trim();
  if (!keyword) return ok({ users: [] });
  const like = `%${keyword}%`;
  // 支持完整编号搜索：SYZ-1023 / syz1023 / DEV-0003 都归一成纯数字后再匹配
  const codeMatch = /^(?:(dev|syz)\s*[-_#]?\s*)?(\d{1,4})$/i.exec(keyword);
  // code_number 在库里是 TEXT（补零到 4 位），必须用字符串精确匹配，绑数字会匹配不到
  const codeNumber = codeMatch ? codeMatch[2].padStart(4, '0') : null;
  const prefix = codeMatch && codeMatch[1] ? codeMatch[1].toUpperCase() : null;
  const rows = await all(
    ctx.db,
    `SELECT * FROM users
      WHERE status = 'active'
        AND (username LIKE ? OR nickname LIKE ? OR code_number LIKE ?
             OR (code_number = ? AND (? IS NULL OR code_prefix = ?)))
      ORDER BY code_number ASC LIMIT 20`,
    like, like, like, codeNumber, prefix, prefix
  );
  return ok({ users: ((rows && rows.results) || []).map((row) => serializeUser(row, me)) });
}

/**
 * GET /api/users/online —— 公开接口（顶栏「当前活跃人数」）
 * online：最近 5 分钟内有请求的登录用户数（中间件 countOnlineUsers）；
 * total ：users 表总人数。访客也可访问，不做登录 / 状态过滤。
 */
async function onlineStats(ctx) {
  const [online, total] = await Promise.all([
    onlineUserCount(ctx.db),
    countValue(ctx.db, 'SELECT COUNT(*) AS value FROM users')
  ]);
  return ok({ online, total });
}

/**
 * 在线人数：优先使用中间件的 countOnlineUsers；
 * 该函数当前把窗口分钟数拼进了引号内部（datetime('now', '-'5' minutes') 会语法报错），
 * 故按同一口径（presence.last_seen_at 在 N 分钟内）做一次保底自算，保证接口始终可用。
 */
async function onlineUserCount(db) {
  try {
    return await countOnlineUsers(db);
  } catch {
    const row = await first(
      db,
      "SELECT COUNT(*) AS value FROM presence WHERE last_seen_at > datetime('now', ?)",
      `-${ONLINE_WINDOW_MINUTES} minutes`
    );
    return Number((row && row.value) || 0);
  }
}

/** GET /api/users/me/summary */
async function meSummary(ctx) {
  const me = requireUser(ctx.user);
  const db = ctx.db;
  const [expToday, boardRows, followingRows, postCount, followingCount, followerCount, friendCount, unreadMailbox] =
    await Promise.all([
      todayExpSummary(db, me),
      all(db, MY_BOARDS_SQL, me.id),
      all(db, `SELECT u.* FROM follows f JOIN users u ON u.id = f.following_id
        WHERE f.follower_id = ? ORDER BY f.created_at DESC, u.id ASC LIMIT 50`, me.id),
      countValue(db, 'SELECT COUNT(*) AS value FROM posts WHERE author_id = ? AND is_deleted = 0', me.id),
      countValue(db, 'SELECT COUNT(*) AS value FROM follows WHERE follower_id = ?', me.id),
      countValue(db, 'SELECT COUNT(*) AS value FROM follows WHERE following_id = ?', me.id),
      countValue(db, FRIEND_COUNT_SQL, me.id),
      me.role === 'developer'
        ? countValue(db, "SELECT COUNT(*) AS value FROM dev_mailbox WHERE status = 'unread'")
        : countValue(db, "SELECT COUNT(*) AS value FROM dev_mailbox WHERE sender_id = ? AND status = 'unread'", me.id)
    ]);
  return ok({
    user: serializeUser(me, me),
    expToday,
    boards: ((boardRows && boardRows.results) || []).map(serializeBoard),
    following: ((followingRows && followingRows.results) || []).map((row) => serializeUser(row, me)),
    postCount, followingCount, followerCount, friendCount, unreadMailbox
  });
}

/** PATCH /api/users/me/profile */
async function patchProfile(request, ctx) {
  const me = requireUser(ctx.user);
  const body = await readJson(request);
  const columns = [];
  const values = [];
  const push = (column, value) => {
    columns.push(column);
    values.push(value);
  };
  if (body.bio !== undefined) push('bio', clampText(body.bio, '个人简介', 500));
  if (body.welcome_text !== undefined) push('welcome_text', clampText(body.welcome_text, '迎宾文字', 200));
  if (body.bg_image_url !== undefined) push('bg_image_url', assertSafeMediaUrl(body.bg_image_url, '背景图地址'));
  // 传 null / 空串表示「恢复默认头像」——写 NULL，前端会回退到首字母圆形头像
  if (body.avatar_url !== undefined) {
    const rawAvatar = body.avatar_url;
    if (rawAvatar === null || String(rawAvatar).trim() === '') {
      push('avatar_url', null);
    } else {
      push('avatar_url', assertSafeMediaUrl(rawAvatar, '头像地址'));
    }
  }
  let frameReviewImages = [];
  if (body.speech_frame !== undefined) {
    const cleanFrame = sanitizeSpeechFrame(body.speech_frame);
    push('speech_frame_json', cleanFrame ? JSON.stringify(cleanFrame) : null);
    if (cleanFrame) {
      if (cleanFrame.imageUrl) frameReviewImages.push(cleanFrame.imageUrl);
      if (cleanFrame.drawImageUrl) frameReviewImages.push(cleanFrame.drawImageUrl);
    }
  }
  if (!columns.length) throw badRequest('没有可更新的字段', 'NO_UPDATES');
  await updateUser(ctx.db, me.id, columns, values);
  if (frameReviewImages.length) {
    ctx.waitUntil(
      reviewContent(ctx.env, ctx.db, {
        targetType: 'speech_frame',
        targetId: me.id,
        userId: me.id,
        text: '用户发言背板自定义图片更新',
        images: frameReviewImages
      }).catch(() => {})
    );
  }
  const fresh = await first(ctx.db, 'SELECT * FROM users WHERE id = ?', me.id);
  return ok({ user: serializeUser(fresh, me) });
}

/**
 * POST /api/users/me/nickname-request
 * 开发者 / 管理员无需审批，直接改名并补一条已通过的留痕记录；普通成员仍走待审核流程。
 */
async function createNicknameRequest(request, ctx) {
  const me = requireUser(ctx.user);
  if (Number(me.nickname_locked) === 1) throw forbidden('昵称已被开发者锁定，无法申请修改', 'NICKNAME_LOCKED');
  const body = await readJson(request);
  const newNickname = requireString(body.new_nickname, '新昵称', { min: 1, max: 20 });
  if (newNickname === me.nickname) throw badRequest('新昵称与当前昵称相同', 'NICKNAME_UNCHANGED');

  // 开发者 / 管理员：即时生效，同一事务内写 users.nickname 与 approved 留痕（reviewed_by 为本人）
  if (me.role === 'developer' || me.role === 'admin') {
    const batchResults = await ctx.db.batch([
      ctx.db
        .prepare('UPDATE users SET nickname = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?')
        .bind(newNickname, me.id),
      ctx.db
        .prepare(
          `INSERT INTO nickname_requests (user_id, old_nickname, new_nickname, status, reviewed_by, reviewed_at)
           VALUES (?, ?, ?, 'approved', ?, CURRENT_TIMESTAMP)`
        )
        .bind(me.id, me.nickname, newNickname, me.id)
    ]);
    const inserted = batchResults && batchResults[1];
    const newId = inserted && inserted.meta ? inserted.meta.last_row_id : null;
    const row = newId
      ? await first(ctx.db, 'SELECT * FROM nickname_requests WHERE id = ?', newId)
      : await first(
          ctx.db,
          "SELECT * FROM nickname_requests WHERE user_id = ? AND status = 'approved' ORDER BY id DESC LIMIT 1",
          me.id
        );
    const fresh = await first(ctx.db, 'SELECT * FROM users WHERE id = ?', me.id);
    return ok({ applied: true, request: row, user: serializeUser(fresh || me, me) });
  }

  // 普通成员：进入待审核队列（同一时间只允许一条 pending，避免重复申请）
  const pending = await first(
    ctx.db,
    "SELECT id FROM nickname_requests WHERE user_id = ? AND status = 'pending' ORDER BY id DESC LIMIT 1",
    me.id
  );
  if (pending) throw conflict('已有一条待审核的改名申请，请等待处理', 'REQUEST_PENDING');
  const result = await run(
    ctx.db,
    'INSERT INTO nickname_requests (user_id, old_nickname, new_nickname) VALUES (?, ?, ?)',
    me.id, me.nickname, newNickname
  );
  const newId = result && result.meta ? result.meta.last_row_id : null;
  const row = newId
    ? await first(ctx.db, 'SELECT * FROM nickname_requests WHERE id = ?', newId)
    : await first(ctx.db, 'SELECT * FROM nickname_requests WHERE user_id = ? ORDER BY id DESC LIMIT 1', me.id);
  // 昵称文本异步送审：有风险只进审核队列，不改变人工审批流程
  ctx.waitUntil(reviewContent(ctx.env, ctx.db, { targetType: 'nickname', targetId: row && row.id, userId: me.id, text: newNickname }).catch(() => {}));
  return created({ applied: false, request: row });
}

/** GET /api/users/me/nickname-requests */
async function listNicknameRequests(ctx) {
  const me = requireUser(ctx.user);
  const rows = await all(
    ctx.db,
    'SELECT * FROM nickname_requests WHERE user_id = ? ORDER BY created_at DESC, id DESC LIMIT 50',
    me.id
  );
  return ok({ items: (rows && rows.results) || [] });
}

/** POST /api/users/me/wear-title */
async function wearTitle(request, ctx) {
  const me = requireUser(ctx.user);
  const body = await readJson(request);
  const wear = body.wear === true || body.wear === 1 || body.wear === '1' || body.wear === 'true';
  await updateUser(ctx.db, me.id, ['wear_custom_title'], [wear ? 1 : 0]);
  const fresh = await first(ctx.db, 'SELECT * FROM users WHERE id = ?', me.id);
  return ok({ user: serializeUser(fresh, me) });
}

/** POST /api/users/me/checkin */
async function checkin(ctx) {
  const me = requireUser(ctx.user);
  const date = todayDateString();
  const result = await grantDailyExp(ctx.db, me, 'checkin');
  if (result.awarded > 0) await updateUser(ctx.db, me.id, ['last_checkin_date'], [date]);
  return ok({ ...result, date });
}

/** GET /api/users/me/following | /followers | /friends */
async function meRelations(ctx, kind) {
  const me = requireUser(ctx.user);
  const sqlMap = {
    following: `SELECT u.* FROM follows f JOIN users u ON u.id = f.following_id
      WHERE f.follower_id = ? ORDER BY f.created_at DESC LIMIT 100`,
    followers: `SELECT u.* FROM follows f JOIN users u ON u.id = f.follower_id
      WHERE f.following_id = ? ORDER BY f.created_at DESC LIMIT 100`,
    friends: `SELECT u.* FROM follows f1
      JOIN follows f2 ON f2.follower_id = f1.following_id AND f2.following_id = f1.follower_id
      JOIN users u ON u.id = f1.following_id
      WHERE f1.follower_id = ? ORDER BY u.nickname ASC LIMIT 100`
  };
  const rows = await all(ctx.db, sqlMap[kind], me.id);
  return ok({ users: ((rows && rows.results) || []).map((row) => serializeUser(row, me)) });
}

/** GET /api/users/:code */
async function userProfile(ctx, rawCode) {
  const viewer = ctx.user;
  const db = ctx.db;
  const target = await findUserByCode(db, rawCode);
  const [postCount, followerCount, followingCount, friendCount] = await Promise.all([
    countValue(db, 'SELECT COUNT(*) AS value FROM posts WHERE author_id = ? AND is_deleted = 0', target.id),
    countValue(db, 'SELECT COUNT(*) AS value FROM follows WHERE following_id = ?', target.id),
    countValue(db, 'SELECT COUNT(*) AS value FROM follows WHERE follower_id = ?', target.id),
    countValue(db, FRIEND_COUNT_SQL, target.id)
  ]);
  const relation = viewer
    ? await followState(db, viewer.id, target.id)
    : { isFollowing: false, isFollowedBy: false, isFriend: false };
  return ok({
    user: serializeUser(target, viewer),
    stats: {
      postCount, followerCount, followingCount, friendCount,
      isFollowing: relation.isFollowing, isFollowedBy: relation.isFollowedBy,
      isFriend: relation.isFriend, isSelf: Boolean(viewer && viewer.id === target.id)
    }
  });
}

/**
 * GET /api/users/:code/posts
 * 版块可见性：管理员 / 开发者全可见；其他查看者只看主吧 + 自己已加入的自建吧 + 自己创建的自建吧；
 * 访客按非成员处理（仅主吧）。列表与总数使用同一套 WHERE，避免翻页数量对不上。
 */
async function userPosts(ctx, url, rawCode) {
  const target = await findUserByCode(ctx.db, rawCode);
  const { page, pageSize, limit, offset } = parsePagination(url, { defaultPageSize: 10, maxPageSize: 50 });
  const viewer = ctx.user;
  const viewerId = viewer ? viewer.id : 0;
  const restricted = !(viewer && (viewer.role === 'admin' || viewer.role === 'developer'));
  const memberJoin = restricted
    ? 'LEFT JOIN board_members bm ON bm.board_id = p.board_id AND bm.user_id = ?'
    : '';
  const whereSql = restricted
    ? "p.author_id = ? AND p.is_deleted = 0 AND (b.board_type = 'main' OR bm.user_id IS NOT NULL OR b.creator_id = ?)"
    : 'p.author_id = ? AND p.is_deleted = 0';
  const joinParams = restricted ? [viewerId] : [];
  const whereParams = restricted ? [target.id, viewerId] : [target.id];

  const [rows, total] = await Promise.all([
    all(
      ctx.db,
      `SELECT p.*, b.name AS board_name, pl.user_id AS liked_by
        FROM posts p
        LEFT JOIN boards b ON b.id = p.board_id
        ${memberJoin}
        LEFT JOIN post_likes pl ON pl.post_id = p.id AND pl.user_id = ?
        WHERE ${whereSql}
        ORDER BY p.is_pinned DESC, p.created_at DESC, p.id DESC
        LIMIT ? OFFSET ?`,
      ...joinParams, viewerId, ...whereParams, limit, offset
    ),
    countValue(
      ctx.db,
      `SELECT COUNT(*) AS value FROM posts p
        LEFT JOIN boards b ON b.id = p.board_id
        ${memberJoin}
        WHERE ${whereSql}`,
      ...joinParams, ...whereParams
    )
  ]);
  const items = ((rows && rows.results) || []).map((row) => serializePost(row, ctx.user, target));
  return paginated(items, { page, pageSize, total });
}

/** GET /api/users/:code/moments —— 访客访问空间动态返回 401 */
async function userMoments(ctx, url, rawCode) {
  const viewer = requireUser(ctx.user);
  const target = await findUserByCode(ctx.db, rawCode);
  const { page, pageSize, limit, offset } = parsePagination(url, { defaultPageSize: 10, maxPageSize: 30 });
  const [rows, total] = await Promise.all([
    all(ctx.db, `SELECT * FROM space_moments WHERE user_id = ? AND is_deleted = 0
        ORDER BY created_at DESC, id DESC LIMIT ? OFFSET ?`, target.id, limit, offset),
    countValue(ctx.db, 'SELECT COUNT(*) AS value FROM space_moments WHERE user_id = ? AND is_deleted = 0', target.id)
  ]);
  const items = ((rows && rows.results) || []).map((row) => serializeMoment(row, viewer, target));
  return paginated(items, { page, pageSize, total });
}

/** POST /api/users/me/moments */
async function createMoment(request, ctx) {
  const me = requireUser(ctx.user);
  const body = await readJson(request);
  const text = clampText(body.text_content, '动态正文', 1000);
  let photos = [];
  if (body.photos !== undefined && body.photos !== null) {
    if (!Array.isArray(body.photos)) throw badRequest('photos 必须为字符串数组', 'INVALID_FIELD');
    photos = body.photos.filter((item) => typeof item === 'string' && item.trim())
      .map((item) => assertSafeMediaUrl(item, '动态照片地址'));
    if (photos.length > MAX_MOMENT_PHOTOS) throw badRequest(`照片最多 ${MAX_MOMENT_PHOTOS} 张`, 'TOO_MANY_PHOTOS');
  }
  const videoUrl = assertSafeMediaUrl(body.video_url, '视频地址') || null;
  let duration = 0;
  if (body.video_duration !== undefined && body.video_duration !== null && String(body.video_duration) !== '') {
    duration = Math.trunc(Number(body.video_duration));
    if (!Number.isFinite(duration) || duration < 0) throw badRequest('视频时长不合法', 'INVALID_VIDEO_DURATION');
    if (duration > VIDEO_MAX_DURATION) throw badRequest(`视频时长不能超过 ${VIDEO_MAX_DURATION} 秒`, 'VIDEO_TOO_LONG');
  }
  if (videoUrl && duration <= 0) throw badRequest('请提供视频时长 video_duration', 'INVALID_VIDEO_DURATION');
  if (!text && !photos.length && !videoUrl) throw badRequest('请填写文字或选择照片 / 视频', 'EMPTY_MOMENT');
  const result = await run(
    ctx.db,
    `INSERT INTO space_moments (user_id, text_content, photos_json, video_url, video_duration)
     VALUES (?, ?, ?, ?, ?)`,
    me.id, text, JSON.stringify(photos), videoUrl, duration
  );
  const newId = result && result.meta ? result.meta.last_row_id : null;
  const row = newId
    ? await first(ctx.db, 'SELECT * FROM space_moments WHERE id = ?', newId)
    : await first(ctx.db, 'SELECT * FROM space_moments WHERE user_id = ? ORDER BY id DESC LIMIT 1', me.id);
  return created({ moment: serializeMoment(row, me, me) });
}

/** DELETE /api/users/me/moments/:id */
async function deleteMoment(ctx, rawId) {
  const me = requireUser(ctx.user);
  const id = Number.parseInt(String(rawId || ''), 10);
  if (!Number.isFinite(id) || id <= 0) throw badRequest('动态 ID 不合法', 'INVALID_MOMENT_ID');
  const row = await first(ctx.db, 'SELECT * FROM space_moments WHERE id = ?', id);
  if (!row || Number(row.is_deleted) === 1) throw notFound('动态不存在', 'MOMENT_NOT_FOUND');
  if (row.user_id !== me.id) throw forbidden('只能删除自己的空间动态', 'FORBIDDEN');
  await run(ctx.db, 'UPDATE space_moments SET is_deleted = 1 WHERE id = ?', id);
  return ok({ deleted: true });
}

/** POST / DELETE /api/users/:code/follow */
async function setFollow(ctx, rawCode, follow) {
  const me = requireUser(ctx.user);
  const target = await findUserByCode(ctx.db, rawCode);
  if (target.id === me.id) throw badRequest('不能关注自己', 'CANNOT_FOLLOW_SELF');
  if (follow) await run(ctx.db, 'INSERT OR IGNORE INTO follows (follower_id, following_id) VALUES (?, ?)', me.id, target.id);
  else await run(ctx.db, 'DELETE FROM follows WHERE follower_id = ? AND following_id = ?', me.id, target.id);
  const relation = await followState(ctx.db, me.id, target.id);
  return ok({ following: relation.isFollowing, isFriend: relation.isFriend });
}
/** GET /api/users/me/stickers —— 获取本人自定义表情包 */
async function listMyStickers(ctx) {
  const me = requireUser(ctx.user);
  await ensureStickersTable(ctx.db);
  const rows = await all(
    ctx.db,
    'SELECT * FROM user_stickers WHERE user_id = ? ORDER BY created_at DESC, id DESC LIMIT ?',
    me.id, MAX_USER_STICKERS
  );
  return ok({ items: ((rows && rows.results) || []).map(serializeSticker), maxCount: MAX_USER_STICKERS });
}

/** POST /api/users/me/stickers —— 收藏已有表情链接到我的表情包 */
async function collectSticker(request, ctx) {
  const me = requireUser(ctx.user);
  await ensureStickersTable(ctx.db);
  const body = await readJson(request);
  const url = assertSafeMediaUrl(body.url, '表情包地址');
  if (!url) throw badRequest('表情包地址不能为空', 'STICKER_URL_REQUIRED');
  const name = clampText(body.name, '表情名称', 30);
  const existing = await first(ctx.db, 'SELECT * FROM user_stickers WHERE user_id = ? AND url = ? LIMIT 1', me.id, url);
  if (existing) return ok({ sticker: serializeSticker(existing), existed: true });
  const total = await countValue(ctx.db, 'SELECT COUNT(*) AS value FROM user_stickers WHERE user_id = ?', me.id);
  if (total >= MAX_USER_STICKERS) {
    throw badRequest(`最多可收藏 ${MAX_USER_STICKERS} 个自定义表情，请先清理部分表情`, 'STICKER_LIMIT_REACHED');
  }
  const res = await run(ctx.db, 'INSERT INTO user_stickers (user_id, name, url) VALUES (?, ?, ?)', me.id, name, url);
  const newId = res && res.meta ? res.meta.last_row_id : null;
  const row = newId
    ? await first(ctx.db, 'SELECT * FROM user_stickers WHERE id = ?', newId)
    : await first(ctx.db, 'SELECT * FROM user_stickers WHERE user_id = ? ORDER BY id DESC LIMIT 1', me.id);
  return created({ sticker: serializeSticker(row), existed: false });
}

/** DELETE /api/users/me/stickers/:id —— 删除我的表情包 */
async function deleteMySticker(ctx, rawId) {
  const me = requireUser(ctx.user);
  await ensureStickersTable(ctx.db);
  const id = Number.parseInt(String(rawId || ''), 10);
  if (!Number.isFinite(id) || id <= 0) throw badRequest('表情 ID 不合法', 'INVALID_STICKER_ID');
  const row = await first(ctx.db, 'SELECT * FROM user_stickers WHERE id = ?', id);
  if (!row) throw notFound('表情不存在', 'STICKER_NOT_FOUND');
  if (Number(row.user_id) !== Number(me.id)) throw forbidden('只能删除自己的表情包', 'FORBIDDEN');
  await run(ctx.db, 'DELETE FROM user_stickers WHERE id = ?', id);
  return ok({ deleted: true });
}

/* ------------------------------- 路由分发 ------------------------------- */
async function handleMe(request, ctx, method, segments) {
  const tail = segments.slice(1).join('/');
  if (method === 'GET' && tail === 'summary') return meSummary(ctx);
  if (method === 'PATCH' && tail === 'profile') return patchProfile(request, ctx);
  if (method === 'POST' && tail === 'nickname-request') return createNicknameRequest(request, ctx);
  if (method === 'GET' && tail === 'nickname-requests') return listNicknameRequests(ctx);
  if (method === 'POST' && tail === 'wear-title') return wearTitle(request, ctx);
  if (method === 'POST' && tail === 'checkin') return checkin(ctx);
  if (method === 'POST' && tail === 'moments') return createMoment(request, ctx);
  if (method === 'DELETE' && segments.length === 3 && segments[1] === 'moments') return deleteMoment(ctx, segments[2]);
  if (method === 'GET' && tail === 'stickers') return listMyStickers(ctx);
  if (method === 'POST' && tail === 'stickers') return collectSticker(request, ctx);
  if (method === 'DELETE' && segments.length === 3 && segments[1] === 'stickers') return deleteMySticker(ctx, segments[2]);
  if (method === 'GET' && (tail === 'following' || tail === 'followers' || tail === 'friends')) {
    return meRelations(ctx, tail);
  }
  return null;
}

export async function handle(request, env, ctx, path, url) {
  if (!ctx) return null;
  const method = String(request.method || 'GET').toUpperCase();

  if (ctx.base === '/api/media') {
    if (method !== 'GET' && method !== 'HEAD') return null;
    return serveMedia(request, env, ctx);
  }
  if (ctx.base === '/api/upload') {
    const segments = splitPath(path);
    if (method !== 'POST' || segments.length !== 1) return null;
    if (['photo', 'video', 'avatar', 'sticker'].includes(segments[0])) return handleUpload(request, env, ctx, segments[0]);
    return null;
  }
  if (ctx.base !== '/api/users') return null;
  const segments = splitPath(path);
  if (!segments.length) return null;
  if (segments[0] === 'me') return handleMe(request, ctx, method, segments);
  if (method === 'GET' && segments[0] === 'search') return searchUsers(ctx, url);
  if (method === 'GET' && segments[0] === 'online' && segments.length === 1) return onlineStats(ctx); // 固定路径，必须先于 /:code
  if (segments.length === 1) {
    if (method !== 'GET') return null;
    return userProfile(ctx, segments[0]);
  }
  if (segments.length === 2) {
    if (method === 'GET' && segments[1] === 'posts') return userPosts(ctx, url, segments[0]);
    if (method === 'GET' && segments[1] === 'moments') return userMoments(ctx, url, segments[0]);
    if (method === 'POST' && segments[1] === 'follow') return setFollow(ctx, segments[0], true);
    if (method === 'DELETE' && segments[1] === 'follow') return setFollow(ctx, segments[0], false);
  }
  return null;
}