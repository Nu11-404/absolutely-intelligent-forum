/**
 * src/middleware/auth.js
 * 会话鉴权（HttpOnly Cookie + 服务端 sessions 表）、密码哈希、角色拦截、用户序列化。
 *
 * 角色: 'developer'（创始团队/开发者，最高权限） > 'admin'（管理员） > 'member'（成员）
 * 访客: null
 */
import { unauthorized, forbidden } from '../utils/response.js';
import { levelProgress } from '../utils/expEngine.js';
import { formatUserCode } from '../utils/idGenerator.js';
import { parseSpeechFrame } from '../utils/speechFrame.js';

export const ROLE = {
  DEVELOPER: 'developer',
  ADMIN: 'admin',
  MEMBER: 'member'
};

export const SESSION_COOKIE = 'syz_session';
export const SESSION_TTL_DAYS = 30;
export const SESSION_TTL_SECONDS = SESSION_TTL_DAYS * 24 * 60 * 60;
const PBKDF2_ITERATIONS = 100000;
const PBKDF2_KEY_BITS = 256;

/* ------------------------------------------------------------------ */
/* 密码哈希（PBKDF2-SHA256，格式 pbkdf2$sha256$iterations$salt$hash）     */
/* ------------------------------------------------------------------ */

function bytesToBase64Url(bytes) {
  let binary = '';
  const view = new Uint8Array(bytes);
  for (let i = 0; i < view.length; i += 1) binary += String.fromCharCode(view[i]);
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function base64UrlToBytes(text) {
  const normalized = String(text).replace(/-/g, '+').replace(/_/g, '/');
  const padded = normalized + '='.repeat((4 - (normalized.length % 4)) % 4);
  const binary = atob(padded);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

async function pbkdf2(password, salt, iterations) {
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(password), 'PBKDF2', false, ['deriveBits']);
  const bits = await crypto.subtle.deriveBits(
    { name: 'PBKDF2', salt, iterations, hash: 'SHA-256' },
    key,
    PBKDF2_KEY_BITS
  );
  return new Uint8Array(bits);
}

/** 生成密码哈希 */
export async function hashPassword(password) {
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const derived = await pbkdf2(password, salt, PBKDF2_ITERATIONS);
  return `pbkdf2$sha256$${PBKDF2_ITERATIONS}$${bytesToBase64Url(salt)}$${bytesToBase64Url(derived)}`;
}

/** 校验密码（恒定时间比较） */
export async function verifyPassword(password, storedHash) {
  if (!storedHash || typeof storedHash !== 'string') return false;
  const parts = storedHash.split('$');
  if (parts.length !== 5 || parts[0] !== 'pbkdf2') return false;
  const iterations = parseInt(parts[2], 10) || PBKDF2_ITERATIONS;
  const salt = base64UrlToBytes(parts[3]);
  const expected = base64UrlToBytes(parts[4]);
  const actual = await pbkdf2(password, salt, iterations);
  if (actual.length !== expected.length) return false;
  let diff = 0;
  for (let i = 0; i < actual.length; i += 1) diff |= actual[i] ^ expected[i];
  return diff === 0;
}

/* ------------------------------------------------------------------ */
/* Cookie / Token                                                      */
/* ------------------------------------------------------------------ */

export function parseCookies(headerValue) {
  const out = {};
  if (!headerValue) return out;
  for (const part of String(headerValue).split(';')) {
    const idx = part.indexOf('=');
    if (idx === -1) continue;
    const key = part.slice(0, idx).trim();
    const value = part.slice(idx + 1).trim();
    if (key) out[key] = decodeURIComponent(value);
  }
  return out;
}

export function generateSessionToken() {
  return bytesToBase64Url(crypto.getRandomValues(new Uint8Array(32)));
}

/** 读取请求携带的会话 Token（Cookie 优先，其次 Authorization: Bearer） */
export function readSessionToken(request) {
  const cookies = parseCookies(request.headers.get('cookie'));
  if (cookies[SESSION_COOKIE]) return cookies[SESSION_COOKIE];
  const authHeader = request.headers.get('authorization') || '';
  const match = authHeader.match(/^Bearer\s+(.+)$/i);
  return match ? match[1].trim() : null;
}

/** 构造 Set-Cookie 值 */
export function buildSessionCookie(token, { secure = true, maxAge = SESSION_TTL_SECONDS } = {}) {
  const parts = [
    `${SESSION_COOKIE}=${token}`,
    'Path=/',
    'HttpOnly',
    'SameSite=Lax',
    `Max-Age=${maxAge}`
  ];
  if (secure) parts.push('Secure');
  return parts.join('; ');
}

export function buildClearSessionCookie({ secure = true } = {}) {
  return buildSessionCookie('', { secure, maxAge: 0 });
}

/** 创建会话记录 */
export async function createSession(db, userId, userAgent = '') {
  const token = generateSessionToken();
  await db.prepare(
    "INSERT INTO sessions (token, user_id, user_agent, expires_at) VALUES (?, ?, ?, datetime('now', ?))"
  ).bind(token, userId, String(userAgent || '').slice(0, 200), `+${SESSION_TTL_DAYS} days`).run();
  return token;
}

export async function destroySession(db, token) {
  if (!token) return;
  await db.prepare('DELETE FROM sessions WHERE token = ?').bind(token).run();
}

/** 清理过期会话（登录时顺带执行） */
export async function purgeExpiredSessions(db, userId = null) {
  if (userId) {
    await db.prepare("DELETE FROM sessions WHERE user_id = ? AND expires_at < datetime('now')").bind(userId).run();
  } else {
    await db.prepare("DELETE FROM sessions WHERE expires_at < datetime('now')").run();
  }
}

/** 在线活跃统计的时间窗口（分钟） */
export const ONLINE_WINDOW_MINUTES = 5;

/**
 * 记录用户在线心跳（带 60 秒节流，避免每个请求都写库）。
 * 只对已登录用户生效；失败静默，绝不影响主流程。
 */
export async function touchPresence(db, userId) {
  if (!userId) return;
  try {
    await db.prepare(
      `INSERT INTO presence (user_id, last_seen_at) VALUES (?, CURRENT_TIMESTAMP)
       ON CONFLICT(user_id) DO UPDATE SET last_seen_at = CURRENT_TIMESTAMP
       WHERE presence.last_seen_at < datetime('now', '-60 seconds')`
    ).bind(userId).run();
  } catch {
    /* 心跳失败不影响请求 */
  }
}

/** 最近 5 分钟内有请求的登录用户数（顶栏「当前活跃人数」） */
export async function countOnlineUsers(db) {
  const row = await db
    .prepare("SELECT COUNT(*) AS c FROM presence WHERE last_seen_at > datetime('now', ?)")
    .bind(`-${ONLINE_WINDOW_MINUTES} minutes`)
    .first();
  return Number(row && row.c) || 0;
}

/** 依据请求解析当前用户（无效则返回 null） */
export async function resolveUser(request, env) {
  const token = readSessionToken(request);
  if (!token) return null;
  const db = env.DB;
  const row = await db.prepare(
    `SELECT u.*, s.expires_at AS session_expires_at
       FROM sessions s JOIN users u ON u.id = s.user_id
      WHERE s.token = ? AND s.expires_at > datetime('now')`
  ).bind(token).first();
  if (!row) return null;
  await touchPresence(env.DB, row.id);
  if (row.status === 'frozen') return { ...row, is_frozen: true };
  return row;
}

/* ------------------------------------------------------------------ */
/* 角色拦截                                                            */
/* ------------------------------------------------------------------ */

export const isFrozen = (user) => Boolean(user && user.status === 'frozen');
export const isDeveloper = (user) => Boolean(user && user.role === ROLE.DEVELOPER);
export const isAdmin = (user) => Boolean(user && (user.role === ROLE.ADMIN || user.role === ROLE.DEVELOPER));
export const isMember = (user) => Boolean(user && user.role === ROLE.MEMBER);

/** 必须为已登录且未冻结的正常用户 */
export function requireUser(user) {
  if (!user) throw unauthorized('请先登录后再进行该操作', 'LOGIN_REQUIRED');
  if (isFrozen(user)) throw forbidden('账号已被冻结，请联系开发者处理', 'ACCOUNT_FROZEN');
  return user;
}

/** 必须为指定角色之一（developer 自动通过所有校验） */
export function requireRole(user, roles, message = '没有权限执行该操作') {
  requireUser(user);
  const allowed = Array.isArray(roles) ? roles : [roles];
  if (user.role === ROLE.DEVELOPER) return user;
  if (!allowed.includes(user.role)) throw forbidden(message, 'ROLE_FORBIDDEN');
  return user;
}

/** 仅开发者 */
export function requireDeveloper(user, message = '仅开发者团队可执行该操作') {
  requireUser(user);
  if (!isDeveloper(user)) throw forbidden(message, 'DEVELOPER_ONLY');
  return user;
}

/* ------------------------------------------------------------------ */
/* 序列化                                                              */
/* ------------------------------------------------------------------ */

/** 公开用户信息（严格隐藏真实姓名 / 入学年份 / 班级 / 联系方式，除非查看者为开发者） */
export function serializeUser(row, viewer = null, extras = {}) {
  if (!row) return null;
  const viewerIsDeveloper = isDeveloper(viewer);
  const isSelf = Boolean(viewer && viewer.id === row.id);
  const data = {
    id: row.id,
    code: formatUserCode(row.code_prefix, row.code_number),
    code_prefix: row.code_prefix,
    code_number: row.code_number,
    username: row.username,
    nickname: row.nickname,
    role: row.role,
    // 等级一律由累计 EXP 实时推算，避免库里 level 列过期导致「经验够了还是旧等级」
    level: levelProgress(row.exp).level,
    exp: row.exp,
    progress: levelProgress(row.exp),
    custom_title: row.custom_title || null,
    wear_custom_title: row.wear_custom_title === 1 || row.wear_custom_title === true,
    avatar_url: row.avatar_url || '',
    bg_image_url: row.bg_image_url || '',
    bio: row.bio || '',
    welcome_text: row.welcome_text || '',
    speech_frame: parseSpeechFrame(row.speech_frame_json),
    status: row.status,
    created_at: row.created_at,
    ...extras
  };
  if (viewerIsDeveloper || isSelf) {
    data.enroll_year = row.enroll_year;
    data.class_name = row.class_name;
    data.contact = row.contact;
    data.nickname_locked = row.nickname_locked === 1 || row.nickname_locked === true;
    data.last_checkin_date = row.last_checkin_date || null;
  }
  if (viewerIsDeveloper) data.real_name = row.real_name;
  return data;
}

/** 开发者后台专用完整信息（含真实姓名） */
export function serializeUserAdmin(row, extras = {}) {
  if (!row) return null;
  return {
    id: row.id,
    code: formatUserCode(row.code_prefix, row.code_number),
    code_prefix: row.code_prefix,
    code_number: row.code_number,
    username: row.username,
    real_name: row.real_name,
    enroll_year: row.enroll_year,
    class_name: row.class_name,
    contact: row.contact,
    nickname: row.nickname,
    nickname_locked: row.nickname_locked === 1 || row.nickname_locked === true,
    role: row.role,
    level: levelProgress(row.exp).level,
    exp: row.exp,
    progress: levelProgress(row.exp),
    custom_title: row.custom_title || null,
    wear_custom_title: row.wear_custom_title === 1 || row.wear_custom_title === true,
    avatar_url: row.avatar_url || '',
    bio: row.bio || '',
    status: row.status,
    last_checkin_date: row.last_checkin_date || null,
    created_at: row.created_at,
    ...extras
  };
}
