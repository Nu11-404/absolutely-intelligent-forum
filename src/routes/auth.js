/**
 * src/routes/auth.js
 * 认证路由（base: /api/auth）：站点配置 / 注册 / 登录 / 退出 / 当前用户 / 修改密码。
 * 会话与密码逻辑全部复用 middleware/auth.js，编号逻辑复用 utils/idGenerator.js。
 */
import {
  ok,
  created,
  badRequest,
  unauthorized,
  forbidden,
  conflict,
  readJson,
  requireString
} from '../utils/response.js';
import {
  hashPassword,
  verifyPassword,
  createSession,
  destroySession,
  purgeExpiredSessions,
  buildSessionCookie,
  buildClearSessionCookie,
  readSessionToken,
  requireUser,
  serializeUser
} from '../middleware/auth.js';
import {
  allocateNextNumber,
  resolveInviteCode,
  findUserByNumber,
  normalizeCodeNumber,
  PREFIX_MEMBER
} from '../utils/idGenerator.js';

const USERNAME_RE = /^[A-Za-z0-9_]{3,20}$/;
const EMAIL_RE = /^[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}$/;
const PHONE_RE = /^1[3-9]\d{9}$/;
const DEFAULT_SETTINGS = {
  beta_mode: '0',
  register_open: '1',
  site_name: 'Absolutely Intelligent Forum',
  site_subtitle: '智能社区 · 专属论坛'
};

/* ----------------------------- 班级写法归一 ----------------------------- */

/** 安全转成 trim 后的字符串（永不抛错） */
function toTrimmedText(raw) {
  if (typeof raw === 'string') return raw.trim();
  if (raw === null || raw === undefined) return '';
  try {
    return String(raw).trim();
  } catch {
    return '';
  }
}

/**
 * 注册班级归一：入学年份已单独填写，班级只保留班号，全站统一显示为「2026级 3班」里的「3班」。
 * 纯函数、永不抛错：剥不出班号时原样返回；空串 / 纯符号返回 trim 结果，交给后续校验报错。
 *   '高二(3)班' → '3班'   '2024级 5班' → '5班'   '（12）班' → '12班'
 *   '3' → '3班'           '一班' → '一班'        '高二' → '高二'（剥不出来原样返回）
 */
export function normalizeClassName(raw) {
  const original = toTrimmedText(raw);
  if (!original) return '';

  let core = original;
  // 反复剥离年级 / 学段 / 年份前缀，直到不再变化（最多 6 轮，避免异常输入空转）
  for (let round = 0; round < 6; round += 1) {
    const before = core;
    core = core
      .replace(/^[\s·•\-—_,，、.。:：/\\|]+/, '')
      .replace(/^(?:小学|初中|高中)/, '')
      .replace(/^(?:高|初)[一二三四五六七八九十\d]+/, '')
      .replace(/^[一二三四五六七八九十\d]+年级/, '')
      .replace(/^(?:19|20)\d{2}\s*[届级]/, '')
      .replace(/^年级/, '');
    if (core === before) break;
  }

  // 全角数字转半角
  core = core.replace(/[０-９]/g, (char) => String.fromCharCode(char.charCodeAt(0) - 0xFEE0));

  // 括号包裹的班号：取最后一个括号里的号码（(3)班 → 3班、实验班（12）班 → 12班）
  const wrappedNumbers = [...core.matchAll(/[（(]\s*(\d+|[一二三四五六七八九十百零〇两]+)\s*[）)]/g)];
  if (wrappedNumbers.length) core = `${wrappedNumbers[wrappedNumbers.length - 1][1]}班`;

  // 去掉前导分隔符与内部空白
  core = core.replace(/^[\s·•\-—_,，、.。:：/\\|]+/, '').replace(/\s+/g, '');
  if (!core) return original;

  // 纯数字 / 纯中文数字缺「班」时补齐；「一班」「实验班」等已有「班」的保持不变
  if (/^(?:\d+|[一二三四五六七八九十百零〇两]+)$/.test(core)) core = `${core}班`;
  return core || original;
}

/** 批量读取 system_settings（缺失的 key 不出现在结果中） */
async function loadSettings(db, keys) {
  const placeholders = keys.map(() => '?').join(', ');
  const rows = await db
    .prepare(`SELECT key, value FROM system_settings WHERE key IN (${placeholders})`)
    .bind(...keys)
    .all();
  const map = {};
  for (const row of (rows && rows.results) || []) map[row.key] = row.value;
  return map;
}

/** 站点配置（GET /config 与注册流程共用） */
async function readSiteConfig(db) {
  const saved = await loadSettings(db, Object.keys(DEFAULT_SETTINGS));
  return {
    beta_mode: String(saved.beta_mode ?? DEFAULT_SETTINGS.beta_mode) === '1',
    register_open: String(saved.register_open ?? DEFAULT_SETTINGS.register_open) !== '0',
    site_name: saved.site_name || DEFAULT_SETTINGS.site_name,
    site_subtitle: saved.site_subtitle || DEFAULT_SETTINGS.site_subtitle
  };
}

/** 入学年份：整数 2000 ~ 2100 */
function assertEnrollYear(value) {
  const year = typeof value === 'number' ? value : Number.parseInt(String(value ?? '').trim(), 10);
  if (!Number.isInteger(year) || year < 2000 || year > 2100) {
    throw badRequest('入学年份需为 2000 ~ 2100 之间的整数', 'INVALID_ENROLL_YEAR');
  }
  return year;
}

/** 用户名：3~20 位字母 / 数字 / 下划线 */
function assertUsername(value) {
  const name = requireString(value, '用户名', { min: 1, max: 20 });
  if (!USERNAME_RE.test(name)) {
    throw badRequest('用户名需为 3~20 位字母、数字或下划线', 'INVALID_USERNAME');
  }
  return name;
}

/** 联系方式：邮箱或 11 位手机号 */
function assertContact(value) {
  const contact = requireString(value, '联系方式', { min: 1, max: 64 });
  if (!EMAIL_RE.test(contact) && !PHONE_RE.test(contact)) {
    throw badRequest('联系方式需为有效邮箱或 11 位手机号', 'INVALID_CONTACT');
  }
  return contact;
}

/** 密码：8~64 位且同时包含字母与数字 */
function assertPassword(value) {
  if (typeof value !== 'string') throw badRequest('密码必须为字符串', 'INVALID_FIELD');
  if (value.length < 8 || value.length > 64) {
    throw badRequest('密码长度需为 8 ~ 64 位', 'WEAK_PASSWORD');
  }
  if (!/[A-Za-z]/.test(value) || !/\d/.test(value)) {
    throw badRequest('密码必须同时包含字母与数字', 'WEAK_PASSWORD');
  }
  return value;
}

/**
 * Cookie 安全标记：仅在 https 下带上 Secure，保证本地 http 调试可登录。
 * 反向代理 / 内网穿透（cloudflared、cpolar、frp、ngrok…）会把外部 https 请求以 http 转发到本机，
 * 此时需按 X-Forwarded-Proto 判定，否则浏览器收到缺 Secure 的会话 Cookie 会禁止在 https 站点下携带，
 * 表现为「登录成功但一刷新就掉线」。
 */
const cookieOptions = (url, request) => {
  const forwarded = request && request.headers
    ? String(request.headers.get('x-forwarded-proto') || '').split(',')[0].trim().toLowerCase()
    : '';
  const isHttps = url.protocol === 'https:' || forwarded === 'https';
  return { secure: isHttps };
};

/** GET /config */
async function getConfig(ctx) {
  return ok(await readSiteConfig(ctx.db));
}

/**
 * 记录密码更新时间（password_meta 只存时间戳，密码本体仍是 PBKDF2 单向哈希）。
 * 注册与改密成功后各调用一次，保证后台能展示「密码已设置 · 上次修改 xxx」。
 */
async function touchPasswordMeta(db, userId) {
  await db
    .prepare(
      `INSERT INTO password_meta (user_id, updated_at) VALUES (?, CURRENT_TIMESTAMP)
       ON CONFLICT(user_id) DO UPDATE SET updated_at = CURRENT_TIMESTAMP`
    )
    .bind(userId)
    .run();
}

/** POST /register */
async function register(request, env, ctx, url) {
  const db = ctx.db;
  const config = await readSiteConfig(db);
  if (!config.register_open) {
    throw forbidden('当前未开放注册，请联系开发者获取邀请码', 'REGISTER_CLOSED');
  }

  const body = await readJson(request);
  const enrollYear = assertEnrollYear(body.enroll_year);
  // 班级只保留班号（年级由 enroll_year 决定）；空串 / 纯符号由 requireString 报 400
  const rawClassName = requireString(body.class_name, '班级');
  const className = requireString(normalizeClassName(rawClassName), '班级', { min: 1, max: 20 });
  const realName = requireString(body.real_name, '真实姓名', { min: 1, max: 20 });
  const username = assertUsername(body.username);
  const contact = assertContact(body.contact);
  const password = assertPassword(body.password);
  const nicknameInput = body.nickname === undefined || body.nickname === null ? '' : String(body.nickname).trim();
  const nickname = nicknameInput ? requireString(nicknameInput, '昵称', { min: 1, max: 20 }) : username;

  const inviteRaw = typeof body.invite_code === 'string' ? body.invite_code.trim() : '';
  if (config.beta_mode && !inviteRaw) {
    throw badRequest('内测阶段必须填写邀请码', 'INVITE_REQUIRED');
  }

  let codeNumber = null;
  let invite = null;
  if (inviteRaw) {
    invite = await resolveInviteCode(db, inviteRaw);
    const occupied = await findUserByNumber(db, invite.target_code_number);
    if (occupied) throw conflict(`编号 ${invite.target_code_number} 已被占用`, 'CODE_OCCUPIED');
    codeNumber = invite.target_code_number;
  } else {
    codeNumber = await allocateNextNumber(db);
  }

  const duplicated = await db.prepare('SELECT id FROM users WHERE username = ?').bind(username).first();
  if (duplicated) throw conflict('该用户名已被注册', 'USERNAME_TAKEN');

  const passwordHash = await hashPassword(password);
  try {
    await db
      .prepare(
        `INSERT INTO users
           (code_prefix, code_number, username, password_hash, real_name, enroll_year, class_name, contact, nickname)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .bind(PREFIX_MEMBER, codeNumber, username, passwordHash, realName, enrollYear, className, contact, nickname)
      .run();
  } catch (error) {
    const message = String((error && error.message) || '');
    if (/unique[^]*username/i.test(message)) throw conflict('该用户名已被注册', 'USERNAME_TAKEN');
    if (/unique[^]*code_number/i.test(message)) throw conflict(`编号 ${codeNumber} 已被占用`, 'CODE_OCCUPIED');
    throw error;
  }

  const user = await db.prepare('SELECT * FROM users WHERE username = ?').bind(username).first();
  if (!user) throw conflict('注册失败，请稍后重试', 'REGISTER_FAILED');

  // 新用户默认加入全部主吧（四大主吧 + 更新日志），并同步各版块 member_count
  await db.batch([
    db.prepare("INSERT OR IGNORE INTO board_members (board_id, user_id, is_board_admin) SELECT id, ?, 0 FROM boards WHERE board_type = 'main' AND status = 'approved'").bind(user.id),
    db.prepare('UPDATE boards SET member_count = (SELECT COUNT(*) FROM board_members WHERE board_id = boards.id) WHERE id IN (SELECT board_id FROM board_members WHERE user_id = ?)').bind(user.id)
  ]);

  await touchPasswordMeta(db, user.id); // 注册即初始化密码更新时间

  if (invite) {
    await db
      .prepare('UPDATE invite_codes SET used_by = ?, used_at = CURRENT_TIMESTAMP WHERE code = ?')
      .bind(user.id, invite.code)
      .run();
  }

  await purgeExpiredSessions(db, user.id);
  const token = await createSession(db, user.id, request.headers.get('user-agent') || '');
  return created({ user: serializeUser(user, user) }, {
    'set-cookie': buildSessionCookie(token, cookieOptions(url, request))
  });
}

/** POST /login：用户名 / 联系方式 / 编号（SYZ-1001）三选一 */
async function login(request, ctx, url) {
  const db = ctx.db;
  const body = await readJson(request);
  const account = requireString(body.account, '账号', { min: 1, max: 64 });
  const password = typeof body.password === 'string' ? body.password : '';
  if (!password) throw badRequest('请输入密码', 'INVALID_FIELD');

  const codeNumber = normalizeCodeNumber(account);
  const user = await db
    .prepare('SELECT * FROM users WHERE username = ? OR contact = ? OR code_number = ? LIMIT 1')
    .bind(account, account, codeNumber)
    .first();
  const matched = user ? await verifyPassword(password, user.password_hash) : false;
  if (!user || !matched) throw unauthorized('账号或密码不正确', 'INVALID_CREDENTIALS');
  if (user.status === 'frozen') throw forbidden('账号已被冻结，请联系开发者处理', 'ACCOUNT_FROZEN');

  await purgeExpiredSessions(db, user.id);
  const token = await createSession(db, user.id, request.headers.get('user-agent') || '');
  return ok({ user: serializeUser(user, user) }, {
    'set-cookie': buildSessionCookie(token, cookieOptions(url, request))
  });
}

/** POST /logout：销毁会话并清除 Cookie（未登录时同样幂等返回） */
async function logout(request, ctx, url) {
  const token = readSessionToken(request);
  if (token) await destroySession(ctx.db, token);
  return ok({ loggedOut: true }, {
    'set-cookie': buildClearSessionCookie(cookieOptions(url, request))
  });
}

/** GET /me：未登录返回 200 + user:null */
async function currentUser(ctx) {
  const viewer = ctx.user;
  return ok({ user: viewer ? serializeUser(viewer, viewer) : null });
}

/** POST /password */
async function changePassword(request, ctx) {
  const me = requireUser(ctx.user);
  const body = await readJson(request);
  const oldPassword = typeof body.old_password === 'string' ? body.old_password : '';
  if (!oldPassword) throw badRequest('请输入原密码', 'INVALID_FIELD');
  const newPassword = assertPassword(body.new_password);
  if (oldPassword === newPassword) {
    throw badRequest('新密码不能与原密码相同', 'PASSWORD_UNCHANGED');
  }

  const valid = await verifyPassword(oldPassword, me.password_hash);
  if (!valid) throw badRequest('原密码不正确', 'INVALID_OLD_PASSWORD');

  const passwordHash = await hashPassword(newPassword);
  const currentToken = readSessionToken(request);
  const statements = [
    ctx.db
      .prepare('UPDATE users SET password_hash = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?')
      .bind(passwordHash, me.id)
  ];
  if (currentToken) {
    statements.push(
      ctx.db.prepare('DELETE FROM sessions WHERE user_id = ? AND token <> ?').bind(me.id, currentToken)
    );
  }
  await ctx.db.batch(statements);
  await touchPasswordMeta(ctx.db, me.id); // 改密后刷新密码更新时间
  return ok({ changed: true });
}

/** 路由入口：未命中返回 null */
export async function handle(request, env, ctx, path, url) {
  if (!ctx || ctx.base !== '/api/auth') return null;
  const method = String(request.method || 'GET').toUpperCase();
  const route = String(path || '').replace(/^\/+|\/+$/g, '');

  if (method === 'GET' && route === 'config') return getConfig(ctx);
  if (method === 'POST' && route === 'register') return register(request, env, ctx, url);
  if (method === 'POST' && route === 'login') return login(request, ctx, url);
  if (method === 'POST' && route === 'logout') return logout(request, ctx, url);
  if (method === 'GET' && route === 'me') return currentUser(ctx);
  if (method === 'POST' && route === 'password') return changePassword(request, ctx);
  return null;
}