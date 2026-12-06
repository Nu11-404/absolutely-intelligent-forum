/**
 * src/utils/idGenerator.js
 * 编号体系（4 位数字，全站唯一）：
 *   · 创始开发者：DEV-0000 ~ DEV-0004（固定 5 人，占用 0000~0004）
 *   · 成员 / 管理员：SYZ-1001 起顺序分配，上限 SYZ-9999
 *   · 0005 ~ 1000 为保留空档，永不由自动分配占用
 * 以及「绑定指定编号的专属邀请码」生成。
 */
import { badRequest, conflict, notFound } from './response.js';

export const PREFIX_DEVELOPER = 'DEV';
export const PREFIX_MEMBER = 'SYZ';

/** 创始开发者固定编号：0 ~ 4（DEV-0000 ~ DEV-0004） */
export const DEVELOPER_NUMBERS = ['0000', '0001', '0002', '0003', '0004'];

/** 成员编号区间：SYZ-1001 ~ SYZ-9999 */
export const MEMBER_NUMBER_START = 1001;
export const MAX_NUMBER = 9999;

/** 常规注册自动分配的起始编号（1001 起；0005~1000 为保留空档） */
export const AUTO_ALLOCATE_START = MEMBER_NUMBER_START;

/** 把任意输入规范化为 4 位数字字符串：'1001' / '#1001' / 'SYZ-1001' / 'DEV-0003' → '1001' */
export function normalizeCodeNumber(input) {
  if (input === null || input === undefined) return null;
  const raw = String(input).trim().toUpperCase().replace(/^#\s*/, '');
  if (!raw) return null;
  const m = raw.match(/^(?:(DEV|SYZ)\s*[-_#]?\s*)?(\d{1,4})$/);
  if (!m) return null;
  const num = parseInt(m[2], 10);
  if (!Number.isFinite(num) || num < 0 || num > MAX_NUMBER) return null;
  return String(num).padStart(4, '0');
}

/** 规范化完整编号：'SYZ-1001'，非法返回 null */
export function normalizeFullCode(input) {
  if (input === null || input === undefined) return null;
  const raw = String(input).trim().toUpperCase().replace(/^#\s*/, '');
  const m = raw.match(/^(DEV|SYZ)\s*[-_#]?\s*(\d{1,4})$/);
  if (!m) {
    const num = normalizeCodeNumber(raw);
    return num ? `${PREFIX_MEMBER}-${num}` : null;
  }
  return `${m[1]}-${String(parseInt(m[2], 10)).padStart(4, '0')}`;
}

/** 解析完整编号 → { prefix, number } */
export function parseFullCode(input) {
  const full = normalizeFullCode(input);
  if (!full) return null;
  const [prefix, number] = full.split('-');
  return { prefix, number, full };
}

/** 格式化展示编号 */
export function formatUserCode(prefix, number) {
  return `${prefix || PREFIX_MEMBER}-${String(number || '').padStart(4, '0')}`;
}

/** 校验编号输入，非法时抛 400 */
export function assertCodeNumber(input, fieldLabel = '编号') {
  const number = normalizeCodeNumber(input);
  if (!number) throw badRequest(`${fieldLabel}格式不正确，应为 0000 ~ 9999`, 'INVALID_CODE_NUMBER');
  return number;
}

/** 该编号（不分前缀）是否已被占用，返回用户记录或 null */
export async function findUserByNumber(db, number) {
  const num = normalizeCodeNumber(number);
  if (!num) return null;
  return await db.prepare('SELECT * FROM users WHERE code_number = ?').bind(num).first();
}

/** 该编号是否已被占用 → { occupied: boolean, user?: {code,nickname} } */
export async function checkCodeNumber(db, number) {
  const user = await findUserByNumber(db, number);
  if (!user) return { number: normalizeCodeNumber(number), occupied: false };
  return {
    number: user.code_number,
    occupied: true,
    user: { code: formatUserCode(user.code_prefix, user.code_number), nickname: user.nickname, role: user.role }
  };
}

/**
 * 顺序分配下一个可用成员编号（SYZ-1001 起递增至 9999）
 * 同时避开「已被用户占用」与「已被未使用的专属邀请码锁定」的编号，
 * 防止生成邀请码后又被人抢注同一编号。
 */
export async function allocateNextNumber(db) {
  const rows = await db.prepare('SELECT code_number FROM users').all();
  const taken = new Set(((rows && rows.results) || []).map((r) => r.code_number));
  const inviteRows = await db.prepare('SELECT target_code_number FROM invite_codes WHERE used_by IS NULL').all();
  const locked = new Set(((inviteRows && inviteRows.results) || []).map((r) => r.target_code_number));
  for (let n = AUTO_ALLOCATE_START; n <= MAX_NUMBER; n += 1) {
    const candidate = String(n).padStart(4, '0');
    if (!taken.has(candidate) && !locked.has(candidate)) return candidate;
  }
  throw conflict(`成员编号池已耗尽（${MEMBER_NUMBER_START}~${MAX_NUMBER} 全部被占用）`, 'CODE_POOL_EXHAUSTED');
}

/** 生成唯一邀请码文本：SYZ-INV-1001-K3M9 */
export function generateInviteCodeText(number) {
  const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  const bytes = crypto.getRandomValues(new Uint8Array(4));
  let suffix = '';
  for (const b of bytes) suffix += alphabet[b % alphabet.length];
  return `${PREFIX_MEMBER}-INV-${normalizeCodeNumber(number)}-${suffix}`;
}

/**
 * 为指定编号生成专属邀请码（该编号必须未被占用）
 * @returns {Promise<{code:string, target_code_number:string}>}
 */
export async function createInviteCode(db, number, createdByUserId) {
  const num = assertCodeNumber(number);
  const occupied = await findUserByNumber(db, num);
  if (occupied) throw conflict(`编号 ${formatUserCode(occupied.code_prefix, occupied.code_number)} 已被 ${occupied.nickname} 占用，无法生成专属邀请码`, 'CODE_OCCUPIED');

  const existing = await db.prepare('SELECT * FROM invite_codes WHERE target_code_number = ? AND used_by IS NULL')
    .bind(num).first();
  if (existing) return { code: existing.code, target_code_number: existing.target_code_number };

  let code = generateInviteCodeText(num);
  let guard = 0;
  while (guard < 20) {
    const dup = await db.prepare('SELECT code FROM invite_codes WHERE code = ?').bind(code).first();
    if (!dup) break;
    code = generateInviteCodeText(num);
    guard += 1;
  }
  await db.prepare('INSERT INTO invite_codes (code, target_code_number, created_by) VALUES (?, ?, ?)')
    .bind(code, num, createdByUserId).run();
  return { code, target_code_number: num };
}

/** 校验邀请码：返回 { invite } ；无效/已使用抛 400 */
export async function resolveInviteCode(db, rawCode) {
  const code = String(rawCode || '').trim().toUpperCase();
  if (!code) throw badRequest('请输入邀请码', 'INVITE_REQUIRED');
  const invite = await db.prepare('SELECT * FROM invite_codes WHERE code = ?').bind(code).first();
  if (!invite) throw notFound('邀请码无效', 'INVITE_INVALID');
  if (invite.used_by) throw conflict('该邀请码已被使用', 'INVITE_USED');
  return invite;
}
