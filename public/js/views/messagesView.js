/**
 * public/js/views/messagesView.js
 * 互动消息（B 站风格）：顶部 4 个大图标入口 + 行式消息列表 + 私信会话入口。
 * 数据：GET /api/notifications（comment / reply；like / follow 后端未就绪时为空列表）、
 *       GET /api/messages/conversations（私信会话列表）。
 * 只用已登记 CSS 类名，不新增样式类（布局细节用内联样式）。
 */
import { clear } from '../utils/dom.js';
import {
  store, navigate, openLoginModal, markMessagesRead, setMessagesUnreadCount
} from '../app.js';
import { renderAvatar } from '../components/badgeRenderer.js';
import { openDmModal } from '../components/dmModal.js';
import { stickerPreviewExcerpt } from '../components/stickerPicker.js';
import { node, apiGet, apiPost, skeletonCards, emptyState } from './common.js';

/** 顶部四个入口：与下方列表一一对应 */
const ENTRIES = [
  { key: 'replies', label: '回复与@', icon: '💬' },
  { key: 'likes', label: '收到喜欢', icon: '👍' },
  { key: 'follows', label: '新增粉丝', icon: '👤' },
  { key: 'dm', label: '私信', icon: '💌' }
];
const LIMIT = 50;
const TILE_BADGE_STYLE = 'position:absolute;top:6px;right:8px;min-width:18px;height:18px;padding:0 5px;'
  + 'display:inline-flex;align-items:center;justify-content:center;border-radius:var(--radius-sm);'
  + 'background:var(--c-danger);color:#fff;font-family:var(--font-mono);font-size:10px;font-weight:700;line-height:1';

let loadToken = 0;
let currentEntry = 'replies';
let unreadMap = { replies: 0, likes: 0, follows: 0, dm: 0 };
let preClearedUnread = { replies: 0, likes: 0, follows: 0 };
let viewedCategories = new Set();
let sessionUserId = null;
let activeSession = false;
let tileSlot = null;
let listSlot = null;

/** URL → 入口 key */
function readEntryFromUrl() {
  let raw = '';
  try {
    raw = new URLSearchParams(window.location.search).get('filter') || '';
  } catch (error) {
    raw = '';
  }
  const alias = { all: 'replies', comment: 'replies', reply: 'replies', like: 'likes', follow: 'follows', dm: 'dm' };
  const key = alias[raw] || raw;
  return ENTRIES.some((item) => item.key === key) ? key : 'replies';
}

function entryHref(key) {
  return key === 'replies' ? '/messages' : '/messages?filter=' + key;
}

export function destroy() {
  loadToken += 1;
  tileSlot = null;
  listSlot = null;
  // 离开 /messages 视图时重置本次会话的已查看状态，下次进入重新拉取各分类未读
  if (typeof window !== 'undefined' && !/^\/messages\/?$/.test(window.location.pathname || '')) {
    activeSession = false;
    viewedCategories.clear();
    preClearedUnread = { replies: 0, likes: 0, follows: 0 };
  }
}

/** 相对时间：刚刚 / x 分钟前 / x 小时前 / 昨天 / 11-03 */
function relativeTime(value) {
  const text = String(value || '');
  if (!text) return '';
  const date = new Date(text.indexOf('T') > 0 ? text : text.replace(' ', 'T'));
  if (Number.isNaN(date.getTime())) return text;
  const diff = Date.now() - date.getTime();
  const minute = 60000;
  const hour = 60 * minute;
  const day = 24 * hour;
  if (diff < minute) return '刚刚';
  if (diff < hour) return Math.floor(diff / minute) + ' 分钟前';
  if (diff < day) return Math.floor(diff / hour) + ' 小时前';
  const yesterday = new Date();
  yesterday.setDate(yesterday.getDate() - 1);
  if (date.toDateString() === yesterday.toDateString()) return '昨天';
  return (date.getMonth() + 1) + '-' + String(date.getDate()).padStart(2, '0');
}

function excerptOf(text, fallback) {
  const value = stickerPreviewExcerpt(String(text || fallback || '')).replace(/\s+/g, ' ').trim();
  return value.length > 40 ? value.slice(0, 40) + '…' : value;
}

/** 构造动作摘要文案 */
function actionText(item) {
  const type = String(item && item.type || '');
  const tail = excerptOf(item && item.excerpt, item && item.post_title);
  if (type === 'reply') return '回复了你的评论：' + tail;
  if (type === 'like') return '赞了你的帖子：' + tail;
  if (type === 'follow') return '关注了你';
  return '评论了你的帖子：' + tail;
}

function targetOf(item) {
  const type = String(item && item.type || '');
  if (type === 'follow') {
    const code = item && item.from && item.from.code ? String(item.from.code) : '';
    return code ? '/u/' + encodeURIComponent(code) : '';
  }
  const postId = Number(item && item.post_id);
  return postId ? '/post/' + postId : '';
}

/** 顶部入口磁贴 */
function buildTiles() {
  const row = node('div', { class: 'flex gap-2' });
  ENTRIES.forEach((entry) => {
    const active = entry.key === currentEntry;
    const tile = node('button', {
      class: 'card',
      type: 'button',
      'aria-label': entry.label,
      'aria-pressed': active ? 'true' : 'false',
      style: 'position:relative;flex:1 1 0;min-width:0;display:flex;flex-direction:column;align-items:center;gap:6px;padding:12px 8px;cursor:pointer;'
        + (active ? 'border-color:var(--c-primary);box-shadow:var(--shadow-sm)' : '')
    }, [
      node('span', {
        'aria-hidden': 'true',
        style: 'display:grid;place-items:center;width:44px;height:44px;border-radius:var(--radius-md);font-size:22px;'
          + (active ? 'background:var(--c-primary);' : 'background:var(--c-primary-soft);')
      }, entry.icon),
      node('span', { style: 'font-size:13px;font-weight:600' + (active ? ';color:var(--c-primary-strong)' : '') }, entry.label)
    ]);
    const unreadCount = Number(unreadMap[entry.key]) || 0;
    if (unreadCount > 0) {
      tile.appendChild(node('span', {
        style: TILE_BADGE_STYLE,
        'aria-label': '有未读 ' + unreadCount + ' 条'
      }, unreadCount > 99 ? '99+' : String(unreadCount)));
    }
    tile.addEventListener('click', () => {
      void switchCategory(entry.key);
    });
    row.appendChild(tile);
  });
  return row;
}

function paintTiles() {
  if (!tileSlot) return;
  clear(tileSlot);
  tileSlot.appendChild(buildTiles());
}

/** 切换分类磁贴：只清除当前点击分类的未读徽标，保留未访问分类的计数 */
async function switchCategory(key) {
  if (!key || key === currentEntry) return;
  currentEntry = key;
  viewedCategories.add(key);
  if (key !== 'dm') unreadMap[key] = 0;
  paintTiles();
  const href = entryHref(key);
  if (typeof window !== 'undefined' && window.history && typeof window.history.replaceState === 'function') {
    const current = window.location.pathname + window.location.search;
    if (current !== href) window.history.replaceState({}, '', href);
  }
  await loadCurrentList(false);
}

/** B 站风格消息行 */
function buildRow(item, meta) {
  const from = (item && item.from) || {};
  const nickname = String(meta.nickname || from.nickname || from.code || '某位用户');
  const unread = meta.unread;
  const row = node('div', {
    class: 'flex gap-2',
    role: 'link',
    tabindex: '0',
    style: 'position:relative;align-items:center;height:64px;padding:0 6px;border-bottom:1px dashed var(--c-border);cursor:pointer'
  }, [
    renderAvatar(from, 'sm'),
    node('div', { class: 'flex-wrap', style: 'flex:1 1 auto;min-width:0;gap:2px;display:flex;flex-direction:column;justify-content:center' }, [
      node('div', { class: 'flex gap-1', style: 'width:100%' }, [
        node('span', { style: 'font-weight:700;font-size:13px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap' }, nickname),
        node('span', { class: 'text-muted', style: 'margin-left:auto;flex:none;font-size:12px' }, relativeTime(meta.time))
      ]),
      node('div', { class: 'text-muted', style: 'font-size:12px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;width:100%' }, meta.action)
    ])
  ]);
  if (unread) {
    row.appendChild(node('span', {
      style: 'position:absolute;right:6px;bottom:10px;width:6px;height:6px;border-radius:50%;background:var(--c-danger)',
      'aria-label': '未读'
    }));
  }
  const go = () => {
    if (typeof meta.onClick === 'function') meta.onClick();
    else if (meta.href) navigate(meta.href);
  };
  row.addEventListener('click', go);
  row.addEventListener('keydown', (event) => {
    if (event.key !== 'Enter' && event.key !== ' ') return;
    event.preventDefault();
    go();
  });
  return row;
}

/** 私信会话行：头像 + 昵称 + 最后一条消息 + 未读数 */
function buildDmRow(conv) {
  const peer = conv.user || conv.peer || conv;
  const unread = Number(conv.unreadCount ?? conv.unread ?? 0) || 0;
  return buildRow({ from: peer }, {
    nickname: peer && peer.nickname ? String(peer.nickname) : '用户',
    action: excerptOf(conv.lastMessage || conv.last_message || conv.content, '暂无消息'),
    time: conv.last_at || conv.lastMessageAt || conv.updated_at,
    unread: unread > 0,
    href: '',
    onClick: () => openDmModal({
      user: peer,
      onClose: () => {
        if (currentEntry === 'dm') void refreshDmAfterModal();
      }
    })
  });
}

/** 关闭私信弹窗后刷新私信会话与全局未读徽标 */
async function refreshDmAfterModal() {
  if (!store.user) return;
  const [dmData, overview] = await Promise.all([
    fetchEntry('dm'),
    fetchUnreadOverview()
  ]);
  unreadMap.dm = dmData ? Number(dmData.unread) || 0 : overview.dm;
  paintTiles();
  if (listSlot && dmData && dmData.ready) {
    clear(listSlot);
    if (!dmData.rows.length) {
      listSlot.appendChild(emptyState('还没有私信会话', { icon: '✉' }));
    } else {
      dmData.rows.forEach((conv) => listSlot.appendChild(buildDmRow(conv)));
    }
  }
  setMessagesUnreadCount((Number(overview.interactionTotal) || 0) + (Number(overview.dm) || 0));
}

/** 拉取各分类未读数与私信未读数 */
async function fetchUnreadOverview() {
  const [notifRes, dmRes] = await Promise.all([
    apiGet('/api/notifications/unread-count').catch(() => null),
    apiGet('/api/messages/unread-count').catch(() => null)
  ]);
  const byCat = (notifRes && (notifRes.unread_by_category || notifRes.unreadByCategory)) || null;
  const interactionTotal = Number(notifRes && (notifRes.unreadCount ?? notifRes.interaction_unread)) || 0;
  const dm = Number(dmRes && dmRes.unreadCount !== undefined ? dmRes.unreadCount : (notifRes && notifRes.dm_unread)) || 0;
  return {
    hasByCat: Boolean(byCat),
    replies: Number(byCat && byCat.replies) || 0,
    likes: Number(byCat && byCat.likes) || 0,
    follows: Number(byCat && (byCat.followers !== undefined ? byCat.followers : byCat.follows)) || 0,
    interactionTotal,
    dm
  };
}

/** 拉取当前入口的数据 */
async function fetchEntry(entry) {
  if (entry === 'dm') {
    try {
      const data = await apiGet('/api/messages/conversations');
      const list = Array.isArray(data) ? data : ((data && (data.conversations || data.items)) || []);
      const totalUnread = data && data.unreadCount !== undefined
        ? Number(data.unreadCount) || 0
        : list.reduce((sum, conv) => sum + (Number(conv && (conv.unreadCount ?? conv.unread)) || 0), 0);
      return { rows: list, unread: totalUnread, ready: true };
    } catch (error) {
      return { rows: [], unread: 0, ready: false };
    }
  }
  if (entry === 'likes' || entry === 'follows') {
    const filter = entry === 'likes' ? 'like' : 'follow';
    try {
      const data = await apiGet('/api/notifications?limit=' + LIMIT + '&filter=' + filter);
      const items = (data && data.items) || [];
      return { rows: items, unread: items.filter((it) => !it.is_read).length, ready: true };
    } catch (error) {
      return { rows: [], unread: 0, ready: false };
    }
  }
  const data = await apiGet('/api/notifications?limit=' + LIMIT + '&filter=all');
  const items = ((data && data.items) || []).filter((it) => it.type === 'comment' || it.type === 'reply');
  return { rows: items, unread: items.filter((it) => !it.is_read).length, ready: true };
}

/** 未登录：与「好友」页一致的提示 + 去登录 */
function buildGuestView() {
  const loginButton = node('button', { class: 'btn btn-primary btn-sm', type: 'button' }, '去登录');
  loginButton.addEventListener('click', () => openLoginModal());
  return emptyState('登录后可查看互动消息与私信', { icon: '✉', action: loginButton });
}

async function loadCurrentList(syncOverview = false) {
  if (!listSlot) return;
  const token = (loadToken += 1);
  clear(listSlot);
  listSlot.appendChild(skeletonCards(2));

  let data = null;
  let overview = null;
  let failure = null;
  try {
    if (syncOverview) {
      const [entryData, overviewData] = await Promise.all([
        fetchEntry(currentEntry),
        fetchUnreadOverview()
      ]);
      data = entryData;
      overview = overviewData;
    } else {
      data = await fetchEntry(currentEntry);
    }
  } catch (error) {
    failure = error;
  }
  if (token !== loadToken) return;

  if (overview) {
    if (overview.hasByCat) {
      for (const key of ['replies', 'likes', 'follows']) {
        if (!viewedCategories.has(key)) {
          unreadMap[key] = overview[key];
          preClearedUnread[key] = overview[key];
        }
      }
    } else if (!viewedCategories.has(currentEntry) && currentEntry !== 'dm') {
      unreadMap[currentEntry] = data ? Number(data.unread) || 0 : 0;
    }
    unreadMap.dm = overview.dm;
  }

  viewedCategories.add(currentEntry);
  if (currentEntry === 'dm') {
    unreadMap.dm = data ? Number(data.unread) || 0 : unreadMap.dm;
  } else if (overview && !overview.hasByCat) {
    unreadMap[currentEntry] = data ? Number(data.unread) || 0 : 0;
  }
  paintTiles();

  clear(listSlot);
  if (failure) {
    listSlot.appendChild(node('div', { class: 'form-error' }, failure && failure.message ? String(failure.message) : '消息加载失败'));
    return;
  }
  if (!data.ready) {
    listSlot.appendChild(emptyState(currentEntry === 'dm' ? '私信功能暂未开放，敬请期待' : '该类型消息暂未开放', { icon: '✉' }));
    return;
  }
  if (!data.rows.length) {
    const emptyText = currentEntry === 'dm' ? '还没有私信会话' : '还没有互动消息';
    listSlot.appendChild(emptyState(emptyText, { icon: '✉' }));
    if (currentEntry !== 'dm') {
      unreadMap[currentEntry] = 0;
      preClearedUnread[currentEntry] = 0;
      paintTiles();
    }
    return;
  }
  if (currentEntry === 'dm') {
    data.rows.forEach((conv) => listSlot.appendChild(buildDmRow(conv)));
    return;
  }

  const preCount = Number(preClearedUnread[currentEntry]) || 0;
  data.rows.forEach((item, index) => listSlot.appendChild(buildRow(item, {
    nickname: item.from && item.from.nickname,
    action: actionText(item),
    time: item.created_at,
    unread: !item.is_read || index < preCount,
    href: targetOf(item)
  })));
  preClearedUnread[currentEntry] = 0;

  // 进入页面即把互动消息标记为已读，但本地仅清零当前已查看分类，保留未点击分类的角标计数
  await markMessagesRead();
  if (token !== loadToken) return;
  unreadMap[currentEntry] = 0;
  paintTiles();
}

export async function render(container, params = {}) {
  void params;
  if (!container) return;
  clear(container);
  if (!store.user) {
    activeSession = false;
    sessionUserId = null;
    viewedCategories.clear();
    unreadMap = { replies: 0, likes: 0, follows: 0, dm: 0 };
    preClearedUnread = { replies: 0, likes: 0, follows: 0 };
    container.appendChild(buildGuestView());
    return;
  }

  const uid = Number(store.user.id) || 0;
  if (!activeSession || sessionUserId !== uid) {
    activeSession = true;
    sessionUserId = uid;
    unreadMap = { replies: 0, likes: 0, follows: 0, dm: 0 };
    preClearedUnread = { replies: 0, likes: 0, follows: 0 };
    viewedCategories = new Set();
  }

  currentEntry = readEntryFromUrl();
  const page = node('div', { class: 'fade-in' });
  container.appendChild(page);

  // 顶部：四个大图标入口
  tileSlot = node('div', { class: 'mt-2' });
  tileSlot.appendChild(buildTiles());
  page.appendChild(node('div', { class: 'card' }, [
    node('div', { class: 'card-body' }, [tileSlot])
  ]));

  listSlot = node('div', { class: 'mt-2' });
  page.appendChild(node('div', { class: 'card' }, [node('div', { class: 'card-body' }, [listSlot])]));

  await loadCurrentList(true);
}
