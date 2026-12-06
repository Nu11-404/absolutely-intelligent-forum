/**
 * src/utils/expEngine.js
 * EXP 经验引擎：每日上限、管理员 ×2、Lv.1 ~ Lv.8 升级计算。
 *
 * ── 等级口径（累计值口径，无「空档期」） ─────────────────────
 *   0    ~ 99   → Lv.1        累计 EXP ≥ 3200  → Lv.7
 *   100  ~ 199  → Lv.2        累计 EXP ≥ 6400  → Lv.8（满级）
 *   200  ~ 399  → Lv.3        累计 EXP ≥ 12800 → 仍是 Lv.8，额外触发「满级 ∞」光环
 *   400  ~ 799  → Lv.4
 *   800  ~ 1599 → Lv.5        门槛表 LEVEL_GATES = [100,200,400,800,1600,3200,6400]
 *   1600 ~ 3199 → Lv.6        每跨过一档升一级；新用户 0 EXP 从 Lv.1 起步
 *
 * ── 每日经验来源（普通成员基准；管理员全部 ×2，上限同步 ×2） ──────
 *   签到 checkin : 每次 +10，每日上限 10（每日 1 次）
 *   评论 comment : 每次 +5， 每日上限 15（计入前 3 次）
 *   点赞 like    : 每次 +3， 每日上限 15（计入前 5 次）
 *   发帖 post    : 每次 +15，每日上限 30（计入前 2 次）
 *   admin_grant  : 管理员手动发放 10 ~ 50，不受每日上限约束
 */

import { badRequest } from './response.js';

export const MAX_LEVEL = 8;
/**
 * 升级门槛：累计 EXP 达到 LEVEL_GATES[i] 即升到 Lv.(i+2)，即 Lv.2 ~ Lv.8 共 7 档。
 * 起始档从 200 起（原 100 升一级过快：配合每日签到 10 / 发帖 15 的产出，两三天就能连升两级），
 * 整体节奏与需求文档 100/200/400/800/1600/3200/6400/12800 的表格一致：
 *   Lv.1 0~199 · Lv.2 200~399 · Lv.3 400~799 · Lv.4 800~1599
 *   Lv.5 1600~3199 · Lv.6 3200~6399 · Lv.7 6400~12799 · Lv.8 ≥12800（满级 ∞）
 */
export const LEVEL_GATES = [200, 400, 800, 1600, 3200, 6400, 12800];
export const MAX_LEVEL_EXP = 12800;
export const ADMIN_EXP_MULTIPLIER = 2;
export const ADMIN_BONUS_MIN = 10;
export const ADMIN_BONUS_MAX = 50;

export const EXP_ACTIONS = {
  checkin: { per: 10, dailyCap: 10, label: '每日签到' },
  comment: { per: 5, dailyCap: 15, label: '发表评论' },
  like: { per: 3, dailyCap: 15, label: '点赞帖子' },
  post: { per: 15, dailyCap: 30, label: '发布帖子' }
};

/** 角色经验倍率：管理员 ×2（开发者与成员为 ×1） */
export function expMultiplier(role) {
  return role === 'admin' ? ADMIN_EXP_MULTIPLIER : 1;
}

/** 累计 EXP → 等级（1~8）：每跨过一档门槛升一级，0 EXP 从 Lv.1 起步 */
export function levelFromExp(exp) {
  const total = Math.max(0, Number(exp) || 0);
  let level = 1;
  for (const gate of LEVEL_GATES) {
    if (total >= gate) level += 1;
  }
  return Math.min(MAX_LEVEL, Math.max(1, level));
}

/**
 * 经验进度详情（右侧边栏进度条 / 升级判定共用）
 * levelStart: 当前等级起始累计 EXP；levelEnd: 下一等级门槛（满级时等于 MAX_LEVEL_EXP）
 */
export function levelProgress(exp) {
  const total = Math.max(0, Number(exp) || 0);
  const level = levelFromExp(total);
  const isMaxLevel = level >= MAX_LEVEL;
  // 满级后以 12800「满级 ∞」作为进度条终点
  const levelStart = level <= 1 ? 0 : LEVEL_GATES[level - 2];
  const levelEnd = level >= MAX_LEVEL ? MAX_LEVEL_EXP : LEVEL_GATES[level - 1];
  const expInLevel = Math.max(0, total - levelStart);
  const expForNext = Math.max(0, levelEnd - levelStart);
  const percent = expForNext <= 0 ? 100 : Math.min(100, Math.round((expInLevel / expForNext) * 1000) / 10);
  return {
    level,
    exp: total,
    levelStart,
    levelEnd,
    expInLevel,
    expForNext,
    remaining: Math.max(0, levelEnd - total),
    percent,
    isMaxLevel,
    /** 累计 EXP 达到 12800 触发「满级 ∞」光环 */
    isInfinite: total >= MAX_LEVEL_EXP,
    label: `Lv.${level}`
  };
}

/** 本地日期字符串 YYYY-MM-DD（默认按东八区计算跨天） */
export function todayDateString(tzOffsetHours = 8) {
  const now = new Date();
  const shifted = new Date(now.getTime() + tzOffsetHours * 60 * 60 * 1000);
  return shifted.toISOString().slice(0, 10);
}

/** 当日某行为已获得的经验值（受上限约束的部分） */
export async function dailyEarnedExp(db, userId, actionType, actionDate = todayDateString()) {
  const row = await db.prepare(
    'SELECT COALESCE(SUM(exp_gained), 0) AS total FROM exp_logs WHERE user_id = ? AND action_type = ? AND action_date = ?'
  ).bind(userId, actionType, actionDate).first();
  return Number(row && row.total) || 0;
}

/** 当日已打卡状态（签到） */
export async function hasCheckedInToday(db, userId, actionDate = todayDateString()) {
  const row = await db.prepare(
    "SELECT id FROM exp_logs WHERE user_id = ? AND action_type = 'checkin' AND action_date = ? LIMIT 1"
  ).bind(userId, actionDate).first();
  return Boolean(row);
}

/**
 * 结算一次日常行为经验（含每日上限、管理员 ×2、自动升级）
 * @param {D1Database} db
 * @param {object} user 当前用户行（需含 id / role / exp / level）
 * @param {'checkin'|'comment'|'like'|'post'} actionType
 * @param {{ sourceId?: number|null, actionDate?: string, uniqueSource?: boolean }} options
 *   uniqueSource: 同一 (用户, 行为, sourceId) 只计一次经验（点赞去重用）
 * @returns {Promise<object>} 结算结果（前端据此播放 +EXP 飘字 / 升级礼花）
 */
export async function grantDailyExp(db, user, actionType, options = {}) {
  const rule = EXP_ACTIONS[actionType];
  if (!rule) throw badRequest(`未知的经验行为类型: ${actionType}`, 'UNKNOWN_EXP_ACTION');

  const actionDate = options.actionDate || todayDateString();
  const multiplier = expMultiplier(user.role);
  const dailyCap = rule.dailyCap * multiplier;
  const perAmount = rule.per * multiplier;
  const beforeExp = Number(user.exp) || 0;
  const beforeProgress = levelProgress(beforeExp);
  const already = await dailyEarnedExp(db, user.id, actionType, actionDate);

  const base = {
    actionType,
    actionLabel: rule.label,
    multiplier,
    dailyCap,
    dailyEarnedBefore: already,
    checkedIn: actionType === 'checkin',
    awarded: 0,
    capped: false,
    levelUp: false,
    fromLevel: beforeProgress.level,
    toLevel: beforeProgress.level,
    beforeExp,
    afterExp: beforeExp,
    progress: beforeProgress
  };

  // 同一内容只计一次经验：例如「点赞 → 取消点赞 → 再点赞」不应重复发放
  // （post_likes 行会被删除，但经验流水必须唯一）
  if (options.uniqueSource && options.sourceId !== null && options.sourceId !== undefined) {
    const duplicated = await db
      .prepare('SELECT id FROM exp_logs WHERE user_id = ? AND action_type = ? AND source_id = ? LIMIT 1')
      .bind(user.id, actionType, options.sourceId)
      .first();
    if (duplicated) {
      return {
        ...base,
        capped: true,
        duplicated: true,
        message: `该内容的「${rule.label}」经验已发放过，同一内容只计一次`
      };
    }
  }

  if (actionType === 'checkin' && already > 0) {
    return { ...base, capped: true, message: '今天已经签到过了，明天再来吧' };
  }
  if (already >= dailyCap) {
    return { ...base, capped: true, message: `今日「${rule.label}」经验已达上限 ${dailyCap}` };
  }

  const award = Math.min(perAmount, dailyCap - already);
  const afterExp = beforeExp + award;
  const afterProgress = levelProgress(afterExp);

  await db.batch([
    db.prepare(
      'INSERT INTO exp_logs (user_id, action_type, exp_gained, action_date, source_id) VALUES (?, ?, ?, ?, ?)'
    ).bind(user.id, actionType, award, actionDate, options.sourceId ?? null),
    db.prepare('UPDATE users SET exp = ?, level = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?')
      .bind(afterExp, afterProgress.level, user.id)
  ]);

  return {
    ...base,
    awarded: award,
    capped: false,
    levelUp: afterProgress.level > beforeProgress.level,
    fromLevel: beforeProgress.level,
    toLevel: afterProgress.level,
    beforeExp,
    afterExp,
    progress: afterProgress,
    message: award > 0 ? `${rule.label} + ${award} EXP` : '未获得经验'
  };
}

/**
 * 管理员向本区优质内容作者手动发放经验（10 ~ 50，不受每日上限约束）
 */
export async function grantBonusExp(db, { targetUser, amount, grantedBy, remark = null }) {
  const value = Math.trunc(Number(amount));
  if (!Number.isFinite(value) || value < ADMIN_BONUS_MIN || value > ADMIN_BONUS_MAX) {
    throw badRequest(`单次发放经验必须在 ${ADMIN_BONUS_MIN} ~ ${ADMIN_BONUS_MAX} 之间`, 'INVALID_EXP_AMOUNT');
  }
  const today = todayDateString();
  const beforeExp = Number(targetUser.exp) || 0;
  const beforeProgress = levelProgress(beforeExp);
  const afterExp = beforeExp + value;
  const afterProgress = levelProgress(afterExp);

  await db.batch([
    db.prepare(
      "INSERT INTO exp_logs (user_id, action_type, exp_gained, action_date, granted_by, remark) VALUES (?, 'admin_grant', ?, ?, ?, ?)"
    ).bind(targetUser.id, value, today, grantedBy, remark),
    db.prepare('UPDATE users SET exp = ?, level = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?')
      .bind(afterExp, afterProgress.level, targetUser.id)
  ]);

  return {
    actionType: 'admin_grant',
    awarded: value,
    levelUp: afterProgress.level > beforeProgress.level,
    fromLevel: beforeProgress.level,
    toLevel: afterProgress.level,
    beforeExp,
    afterExp,
    progress: afterProgress
  };
}

/** 今日经验汇总（右侧边栏「每日获取打卡状态」） */
export async function todayExpSummary(db, user, actionDate = todayDateString()) {
  const multiplier = expMultiplier(user.role);
  const rows = await db.prepare(
    'SELECT action_type, COALESCE(SUM(exp_gained),0) AS total, COUNT(*) AS times FROM exp_logs WHERE user_id = ? AND action_date = ? GROUP BY action_type'
  ).bind(user.id, actionDate).all();
  const map = new Map(((rows && rows.results) || []).map((r) => [r.action_type, r]));
  const items = Object.entries(EXP_ACTIONS).map(([key, rule]) => {
    const row = map.get(key);
    const earned = Number(row && row.total) || 0;
    const times = Number(row && row.times) || 0;
    return {
      actionType: key,
      label: rule.label,
      per: rule.per * multiplier,
      dailyCap: rule.dailyCap * multiplier,
      earned,
      times,
      remaining: Math.max(0, rule.dailyCap * multiplier - earned),
      maxed: earned >= rule.dailyCap * multiplier
    };
  });
  const totalToday = items.reduce((sum, i) => sum + i.earned, 0);
  return { date: actionDate, multiplier, totalToday, items, checkedIn: Boolean(map.get('checkin')) };
}
