/**
 * public/js/components/toast.js
 * 轻提示、+EXP 飘字、升级礼花、顶部进度条。
 * 仅使用 docs/FRONTEND_CONTRACT.md §3 登记的 CSS 类名。
 */

import { el } from '../utils/dom.js';

const TOAST_ICONS = { success: '✓', error: '✕', info: 'i', warning: '!' };
const MAX_TOASTS = 5;
const CONFETTI_COLORS = ['#1c47a8', '#c2317a', '#14713f', '#b8402f', '#12306f'];

function mountPoint(id) {
  return document.getElementById(id) || document.body;
}

function fadeOutAndRemove(node, duration = 200) {
  if (!node || node.dataset.leaving === '1') return;
  node.dataset.leaving = '1';
  node.classList.remove('fade-in');
  node.classList.add('fade-out');
  setTimeout(() => {
    if (node.parentNode) node.parentNode.removeChild(node);
  }, duration);
}

/** 通用轻提示；返回提示节点 */
export function toast(message, opts = {}) {
  const options = opts || {};
  const type = TOAST_ICONS[options.type] ? options.type : 'info';
  const duration = typeof options.duration === 'number' ? options.duration : 2600;
  const text = String(message === null || message === undefined ? '' : message);
  const stack = mountPoint('toast-root');
  const node = el('div', { class: 'toast toast-' + type + ' fade-in', role: 'status' }, [
    el('span', { class: 'toast-icon', 'aria-hidden': 'true' }, TOAST_ICONS[type]),
    el('span', null, text)
  ]);
  node.addEventListener('click', () => fadeOutAndRemove(node));
  stack.appendChild(node);
  while (stack.children.length > MAX_TOASTS) {
    const oldest = stack.firstElementChild;
    if (!oldest) break;
    oldest.remove();
  }
  if (duration > 0) setTimeout(() => fadeOutAndRemove(node), duration);
  return node;
}

export function toastSuccess(message, opts = {}) {
  return toast(message, Object.assign({}, opts, { type: 'success' }));
}

export function toastError(message, opts = {}) {
  return toast(message, Object.assign({}, opts, { type: 'error', duration: 3200 }));
}

export function toastInfo(message, opts = {}) {
  return toast(message, Object.assign({}, opts, { type: 'info' }));
}

export function toastWarn(message, opts = {}) {
  return toast(message, Object.assign({}, opts, { type: 'warning', duration: 3000 }));
}

/** '+15 EXP' 上飘动画：anchorEl 存在则浮在它上方，否则右下角 */
export function floatExp(amount, anchorEl = null) {
  const value = Math.trunc(Number(amount)) || 0;
  if (value === 0) return null;
  const node = el('div', { class: 'exp-float', role: 'status', 'aria-live': 'polite' },
    (value > 0 ? '+' : '') + value + ' EXP');
  const rect = anchorEl && typeof anchorEl.getBoundingClientRect === 'function'
    ? anchorEl.getBoundingClientRect()
    : null;
  node.style.position = 'fixed';
  node.style.zIndex = '9999';
  node.style.pointerEvents = 'none';
  if (rect && (rect.width || rect.height)) {
    node.style.left = (rect.left + rect.width / 2) + 'px';
    node.style.top = rect.top - 10 + 'px';
    node.style.transform = 'translate(-50%, -100%)';
  } else {
    node.style.right = '24px';
    node.style.bottom = '96px';
  }
  mountPoint('fx-root').appendChild(node);
  setTimeout(() => {
    if (node.parentNode) node.parentNode.removeChild(node);
  }, 1300);
  return node;
}

/** 升级礼花：遮罩 + 卡片 + 若干彩带 */
export function celebrateLevelUp({ fromLevel = 1, toLevel = 2 } = {}) {
  const from = Math.max(1, Math.trunc(Number(fromLevel)) || 1);
  const to = Math.max(from, Math.trunc(Number(toLevel)) || from);
  const overlay = el('div', { class: 'levelup-overlay fade-in', role: 'dialog', 'aria-label': '等级提升' });
  const card = el('div', { class: 'levelup-card pop-in' }, [
    el('div', { class: 'card-title' }, '等级提升！'),
    el('div', { class: 'text-muted' }, 'Lv.' + from + '  →  Lv.' + to),
    el('div', { class: 'form-hint' }, '继续发帖、评论、点赞与签到，赚取更多 EXP')
  ]);
  overlay.appendChild(card);
  for (let i = 0; i < 28; i += 1) {
    const piece = el('span', { class: 'confetti-piece', 'aria-hidden': 'true' });
    piece.style.left = (4 + Math.random() * 92).toFixed(2) + '%';
    piece.style.top = '-24px';
    piece.style.background = CONFETTI_COLORS[i % CONFETTI_COLORS.length];
    piece.style.animationDelay = (Math.random() * 0.7).toFixed(2) + 's';
    piece.style.transform = 'rotate(' + Math.round(Math.random() * 360) + 'deg)';
    overlay.appendChild(piece);
  }
  let closed = false;
  const close = () => {
    if (closed) return;
    closed = true;
    fadeOutAndRemove(overlay, 260);
  };
  overlay.addEventListener('click', close);
  setTimeout(close, 2800);
  mountPoint('fx-root').appendChild(overlay);
  return overlay;
}

/**
 * 统一封装经验结算结果：飘字 + 升级礼花 + toast
 * @param {object} expResult 后端 ExpResult（见 docs/API_CONTRACT.md §8）
 * @param {HTMLElement|null} anchorEl 飘字锚点
 */
export function showExpResult(expResult, anchorEl = null) {
  if (!expResult || typeof expResult !== 'object') return null;
  const awarded = Math.trunc(Number(expResult.awarded)) || 0;
  const levelUp = Boolean(expResult.levelUp) && Number(expResult.toLevel) > Number(expResult.fromLevel);
  if (awarded > 0) floatExp(awarded, anchorEl);
  if (levelUp) {
    celebrateLevelUp({ fromLevel: expResult.fromLevel, toLevel: expResult.toLevel });
    toastSuccess('恭喜升级到 Lv.' + Number(expResult.toLevel) + '！', { duration: 3600 });
  }
  const message = expResult.message ? String(expResult.message) : '';
  if (expResult.capped && awarded <= 0) {
    toastWarn(message || '今日该类经验已达上限');
  } else if (awarded > 0) {
    if (!levelUp) toastSuccess(message || '+' + awarded + ' EXP');
  } else if (message) {
    toastInfo(message);
  }
  return expResult;
}

/** 顶部路由进度条 */
export function loadingBar(active) {
  const bar = document.getElementById('route-progress');
  if (!bar) return;
  if (active) {
    bar.classList.add('is-active');
    bar.setAttribute('aria-hidden', 'false');
    return;
  }
  bar.setAttribute('aria-hidden', 'true');
  setTimeout(() => bar.classList.remove('is-active'), 180);
}
