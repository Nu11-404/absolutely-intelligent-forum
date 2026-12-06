/**
 * public/js/views/homeAnnounce.js
 * 主页置顶公告栏：可折叠（记忆折叠状态）+ 自动轮播 + 点击查看公告详情。
 * 公告数据来自 GET /api/announcements（仅返回 status=published）。
 */
import { store } from '../app.js';
import { clear, formatDate } from '../utils/dom.js';
import { openModal } from '../components/modal.js';
import { node, apiGet, reportError, richText, excerptText, emptyState } from './common.js';

const ROTATE_MS = 5200;
const COLLAPSE_KEY = 'syz-announce-collapsed';
const SEEN_KEY_PREFIX = 'syz-seen-ann-';
const SCOPE_LABELS = { board: '分区公告', grade_level: '年级公告' };

let timer = null;
let items = [];
let index = 0;
let track = null;
let dots = null;
let maxAnnounceId = 0;
let unreadDot = null;
let currentBoardId = null;
let listButtonEl = null;

/** 当前用户已读公告的 localStorage 键（未登录用 guest） */
function seenKey() {
  const userId = store.user && store.user.id ? String(store.user.id) : 'guest';
  return `${SEEN_KEY_PREFIX}${userId}`;
}

/** 读取已读公告 id（失败视为 0） */
function readSeenId() {
  try {
    return Number(localStorage.getItem(seenKey())) || 0;
  } catch (error) {
    return 0;
  }
}

/** 把全部公告标记为已读，并让红点立即消失 */
function markAllAnnouncementsSeen() {
  if (!maxAnnounceId) return;
  try {
    localStorage.setItem(seenKey(), String(maxAnnounceId));
  } catch (error) {
    /* 隐私模式下 localStorage 不可用时静默忽略 */
  }
  if (unreadDot) unreadDot.style.display = 'none';
}

/** 未读红点：接口返回的最大公告 id > 已读 id 时显示（内联样式，无新增类名） */
function buildUnreadDot() {
  if (!maxAnnounceId || maxAnnounceId <= readSeenId()) return null;
  const dot = node('span', { 'aria-label': '有新的置顶公告', role: 'status' });
  dot.style.width = '8px';
  dot.style.height = '8px';
  dot.style.background = 'var(--c-danger)';
  dot.style.borderRadius = '50%';
  dot.style.marginLeft = '6px';
  dot.style.display = 'inline-block';
  dot.style.flex = '0 0 auto';
  return dot;
}

/** 读取折叠状态记忆 */
function readCollapsed() {
  try {
    return localStorage.getItem(COLLAPSE_KEY) === '1';
  } catch (error) {
    return false;
  }
}

/** 写入折叠状态记忆 */
function saveCollapsed(value) {
  try {
    localStorage.setItem(COLLAPSE_KEY, value ? '1' : '0');
  } catch (error) {
    /* 隐私模式下 localStorage 不可用时静默忽略 */
  }
}

/** 停止自动轮播（视图销毁时由 homeView.destroy 调用） */
export function stopAnnounceTimer() {
  if (timer) {
    clearInterval(timer);
    timer = null;
  }
}

/** 拉取公告并渲染到 slot；加载失败时静默降级，不影响帖子流 */
export async function loadAnnouncements(slot, boardId) {
  stopAnnounceTimer();
  items = [];
  index = 0;
  track = null;
  dots = null;
  maxAnnounceId = 0;
  unreadDot = null;
  currentBoardId = boardId ? Number(boardId) : null;
  listButtonEl = null;
  try {
    // 首页只看年级公告；版块页只看该分区公告
    const query = boardId
      ? `?board_id=${encodeURIComponent(boardId)}&limit=5`
      : '?scope_type=grade_level&limit=5';
    const data = await apiGet(`/api/announcements${query}`);
    const list = (data && data.items) || [];
    clear(slot);
    if (!list.length) return;
    items = list;
    maxAnnounceId = list.reduce((max, item) => Math.max(max, Number(item && item.id) || 0), 0);
    slot.appendChild(buildBar(list));
    startRotate();
  } catch (error) {
    clear(slot);
  }
}

function buildBar(list) {
  const bar = node('section', { class: 'announce-bar fade-in', 'aria-label': '置顶公告栏' });
  const collapse = node('button', {
    class: 'announce-collapse',
    type: 'button',
    'aria-label': '折叠或展开公告栏'
  }, '收起');

  // 点击「置顶公告」标题 / 「全部公告」按钮都会打开全部公告列表浮层
  const titleText = node('div', { class: 'card-title' }, '置顶公告');
  titleText.style.cursor = 'pointer';
  titleText.addEventListener('click', () => openAnnouncementList());
  const listButton = node('button', {
    class: 'btn btn-ghost btn-sm',
    type: 'button',
    'aria-label': '查看全部公告'
  }, '全部公告');
  listButton.addEventListener('click', () => openAnnouncementList());
  listButtonEl = listButton;

  const titleRow = node('div', { class: 'flex gap-1' }, [titleText]);
  unreadDot = buildUnreadDot();
  if (unreadDot) titleRow.appendChild(unreadDot);
  titleRow.appendChild(listButton);
  bar.appendChild(node('div', { class: 'card-header' }, [titleRow, collapse]));

  track = node('div', { class: 'announce-track' });
  dots = node('div', { class: 'flex gap-1' });

  list.forEach((item, position) => {
    const meta = node('div', { class: 'flex flex-wrap gap-1' }, [
      node('span', { class: 'chip' }, SCOPE_LABELS[item.scope_type] || '公告'),
      item.created_at ? node('span', { class: 'text-muted' }, formatDate(item.created_at)) : null
    ]);
    const entry = node('div', { class: position === 0 ? 'announce-item' : 'announce-item hidden' }, [
      node('div', { class: 'card-title' }, excerptText(item.title, 40)),
      meta,
      node('div', { class: 'comment-content text-muted' }, excerptText(item.content, 80))
    ]);
    entry.style.cursor = 'pointer';
    entry.addEventListener('click', () => {
      markAllAnnouncementsSeen();
      openAnnouncement(item.id);
    });
    track.appendChild(entry);

    const dot = node('button', {
      class: position === 0 ? 'announce-dot is-active' : 'announce-dot',
      type: 'button',
      'aria-label': `第 ${position + 1} 条公告`
    });
    dot.addEventListener('click', () => {
      showIndex(position);
      startRotate();
    });
    dots.appendChild(dot);
  });

  bar.appendChild(track);
  if (list.length > 1) bar.appendChild(dots);
  collapse.addEventListener('click', () => toggleCollapse(bar, collapse));

  if (readCollapsed()) {
    bar.classList.add('is-collapsed');
    collapse.textContent = '展开';
    track.classList.add('hidden');
    dots.classList.add('hidden');
  }
  return bar;
}

function toggleCollapse(bar, button) {
  const collapsed = bar.classList.toggle('is-collapsed');
  button.textContent = collapsed ? '展开' : '收起';
  if (track) track.classList.toggle('hidden', collapsed);
  if (dots) dots.classList.toggle('hidden', collapsed);
  saveCollapsed(collapsed);
  if (collapsed) {
    stopAnnounceTimer();
  } else {
    // 展开公告栏即视为已读：更新已读 id 并立即隐藏红点
    markAllAnnouncementsSeen();
    startRotate();
  }
}

function showIndex(position) {
  index = position;
  if (track) {
    Array.from(track.children).forEach((child, childIndex) => {
      child.classList.toggle('hidden', childIndex !== position);
    });
  }
  if (dots) {
    Array.from(dots.children).forEach((child, childIndex) => {
      child.classList.toggle('is-active', childIndex === position);
    });
  }
}

function startRotate() {
  stopAnnounceTimer();
  if (items.length <= 1) return;
  timer = setInterval(() => {
    showIndex((index + 1) % items.length);
  }, ROTATE_MS);
}

/** 全部公告列表浮层的加载骨架 */
function buildListSkeleton() {
  return node('div', { class: 'skeleton' }, [
    node('div', { class: 'skeleton-line' }),
    node('div', { class: 'skeleton-line' }),
    node('div', { class: 'skeleton-line' })
  ]);
}

/** 列表浮层里的单条公告：标题加粗 + 范围徽章 + 日期 + 两行正文摘要 */
function buildAnnouncementListItem(item, modal) {
  const card = node('section', { class: 'card' });
  card.style.cursor = 'pointer';
  const body = node('div', { class: 'card-body' });
  body.appendChild(node('div', { class: 'flex flex-wrap gap-1' }, [
    node('div', { class: 'card-title' }, String((item && item.title) || '未命名公告')),
    node('span', { class: 'badge' }, SCOPE_LABELS[item && item.scope_type] || '公告'),
    item && item.created_at ? node('span', { class: 'text-muted' }, formatDate(item.created_at)) : null
  ]));
  const excerpt = node('div', { class: 'text-muted' }, excerptText(item && item.content, 160));
  excerpt.style.display = '-webkit-box';
  excerpt.style.webkitLineClamp = '2';
  excerpt.style.webkitBoxOrient = 'vertical';
  excerpt.style.overflow = 'hidden';
  body.appendChild(excerpt);
  card.appendChild(body);
  card.addEventListener('click', () => {
    // 先关闭列表浮层，再打开单条详情（与现有详情弹窗行为一致）
    if (modal) modal.close();
    openAnnouncement(item && item.id);
  });
  return card;
}

/** 打开「全部公告」列表浮层：按 created_at 倒序，可上下滚动 */
async function openAnnouncementList() {
  markAllAnnouncementsSeen();
  const holder = node('div', { class: 'form' }, buildListSkeleton());
  const modal = openModal({ title: '公告', size: 'lg', body: holder });
  try {
    const query = currentBoardId
      ? `?board_id=${encodeURIComponent(currentBoardId)}&limit=50`
      : '?scope_type=grade_level&limit=50';
    const data = await apiGet(`/api/announcements${query}`);
    const list = ((data && data.items) || []).slice().sort((left, right) => {
      const leftAt = String((left && left.created_at) || '');
      const rightAt = String((right && right.created_at) || '');
      if (leftAt === rightAt) {
        return (Number(right && right.id) || 0) - (Number(left && left.id) || 0);
      }
      return rightAt.localeCompare(leftAt);
    });
    clear(holder);
    if (!list.length) {
      holder.appendChild(emptyState('暂无公告'));
      return;
    }
    if (listButtonEl) listButtonEl.textContent = `全部公告 ${list.length}`;
    for (const item of list) holder.appendChild(buildAnnouncementListItem(item, modal));
  } catch (error) {
    clear(holder);
    holder.appendChild(node('div', { class: 'form-error' }, '公告加载失败，请稍后再试'));
  }
}

/** 点击公告条目 → 拉取详情并弹窗展示 */
async function openAnnouncement(id) {
  try {
    const data = await apiGet(`/api/announcements/${id}`);
    const announcement = (data && data.announcement) || {};
    openModal({
      title: announcement.title || '公告详情',
      body: richText(announcement.content, { className: 'comment-content' })
    });
  } catch (error) {
    reportError(error, '公告详情加载失败');
  }
}
