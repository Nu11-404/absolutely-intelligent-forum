/**
 * public/js/app.js
 * 前端主入口：全局 store、外壳渲染（顶栏 / 左导航 / 右栏）、会话与版块刷新、
 * 登录注册弹窗、History API 无刷新路由的启动装配。
 * 路由细节见 utils/router.js；视图统一导出 async render(container, params)。
 */

import { api, setLoadingHandler } from './api/client.js';
import { qs } from './utils/dom.js';
import { initUiTheme, getUiTheme, setUiTheme, toggleUiTheme } from './state.js';
import { toastSuccess, toastInfo, loadingBar } from './components/toast.js';
import { renderRoute, crumbsFor, activeKeyFor, navigate, setCustomRouteHandler, clearActiveView } from './utils/router.js';
import { mountV5Gazette, unmountV5Gazette, navigateV5, setV5AdminTodo } from './v5/gazetteApp.js?v=20261212v1';

export { navigate, goHome, goToBoard, goToProfile } from './utils/router.js';
export { getUiTheme, setUiTheme, toggleUiTheme };

let classicUi = null;
async function loadClassicUi() {
  if (classicUi) return classicUi;
  const [navbar, rightSidebar, authModal] = await Promise.all([
    import('./components/navbar.js'),
    import('./components/rightSidebar.js'),
    import('./components/authModal.js')
  ]);
  classicUi = {
    renderTopbar: navbar.renderTopbar,
    renderLeftNav: navbar.renderLeftNav,
    renderRightSidebar: rightSidebar.renderRightSidebar,
    openAuthModal: authModal.openAuthModal
  };
  return classicUi;
}

/** 全局状态（视图与组件只读取；写入请调用本文件导出的方法） */
export const store = {
  user: null,
  config: {},
  boards: { main: [], custom: [], joinedIds: [], myJoinRequestIds: [], manageableIds: [] },
  friends: [],
  route: { name: 'home', params: {} }
};

let booted = false;

/** 重新渲染外壳（顶栏面包屑 + 左导航 + 游客态右栏；仅经典模式已加载时执行） */
function renderShell() {
  if (!classicUi) return;
  const topbar = qs('#topbar');
  if (topbar) classicUi.renderTopbar(topbar, { crumbs: crumbsFor(store.route) });
  const left = qs('#sidebar-left');
  if (left) {
    classicUi.renderLeftNav(left, {
      user: store.user,
      boards: store.boards,
      friends: store.friends,
      active: activeKeyFor(store.route)
    });
  }
  const right = qs('#sidebar-right');
  if (right && !store.user) classicUi.renderRightSidebar(right, { user: null, summary: null });
}

/** 拉 /api/auth/me → store.user */
export async function refreshSession() {
  try {
    const data = await api.get('/api/auth/me');
    store.user = data && data.user ? data.user : null;
  } catch (error) {
    store.user = null;
  }
  renderShell();
  return store.user;
}

/** 登录 / 登出后更新用户，并重渲染 topbar / sidebar-right / left-nav */
export function setUser(user) {
  store.user = user || null;
  if (!store.user) {
    store.friends = [];
    setMessagesUnreadCount(0);
  }
  renderShell();
  if (store.user) refreshSidebar().catch(() => {});
  return store.user;
}

/** 拉 /api/boards → store.boards */
export async function refreshBoards() {
  try {
    const data = await api.get('/api/boards');
    store.boards = {
      main: data && Array.isArray(data.main) ? data.main : [],
      custom: data && Array.isArray(data.custom) ? data.custom : [],
      joinedIds: data && Array.isArray(data.joinedIds) ? data.joinedIds : [],
      myJoinRequestIds: data && Array.isArray(data.myJoinRequestIds) ? data.myJoinRequestIds : [],
      manageableIds: data && Array.isArray(data.manageableIds) ? data.manageableIds : []
    };
  } catch (error) {
    store.boards = { main: [], custom: [], joinedIds: [], myJoinRequestIds: [], manageableIds: [] };
  }
  renderShell();
  return store.boards;
}

/** 拉 /api/users/me/summary → 渲染右栏，并同步好友列表到左导航 */
export async function refreshSidebar() {
  const ui = await loadClassicUi();
  const container = qs('#sidebar-right');
  if (!store.user) {
    if (container) ui.renderRightSidebar(container, { user: null, summary: null });
    return null;
  }
  const results = await Promise.all([
    api.get('/api/users/me/summary').catch(() => null),
    api.get('/api/users/me/friends').catch(() => null)
  ]);
  const summary = results[0];
  const friends = results[1];
  if (summary && summary.user) store.user = summary.user;
  store.friends = friends && Array.isArray(friends.users) ? friends.users : [];
  if (container) ui.renderRightSidebar(container, { user: store.user, summary });
  const left = qs('#sidebar-left');
  if (left) {
    ui.renderLeftNav(left, {
      user: store.user,
      boards: store.boards,
      friends: store.friends,
      active: activeKeyFor(store.route)
    });
  }
  return summary;
}

/** 顶部「登录 / 注册」入口 */
export async function openLoginModal() {
  const ui = await loadClassicUi();
  return ui.openAuthModal({
    mode: 'login',
    betaMode: Boolean(store.config.beta_mode),
    registerOpen: store.config.register_open === undefined ? true : Boolean(store.config.register_open),
    onSuccess: (user, tab) => {
      setUser(user);
      toastSuccess(tab === 'register' ? '注册成功，欢迎加入！' : '登录成功，欢迎回来');
      if (tab === 'register') refreshBoards().catch(() => {});
      renderRoute();
    }
  });
}

/* ------------------------------------------------------------------ */
/* 互动消息未读（侧栏徽标 + 消息页共享；60s 轮询）                      */
/* ------------------------------------------------------------------ */

const MESSAGES_POLL_INTERVAL = 60000;
/** 基础标题：初始化时缓存一次，未读数只做前缀拼接，不反复叠加 */
const BASE_DOCUMENT_TITLE = document.title || 'Absolutely Intelligent Forum';

let messagesUnread = 0;
let messagesLastCount = null;      // 上一次轮询到的未读数（null = 首次加载，不提示）
let messagesPendingToast = 0;      // 页面隐藏期间累积的新消息数，恢复可见时合并补弹一次
let messagesPollTimer = null;
let messagesLoading = false;
let messagesVisibilityBound = false;
const messagesListeners = [];

/** 浏览器标题显示未读数；归零时恢复基础标题 */
function updateDocumentTitle(count) {
  const value = Number(count) || 0;
  document.title = value > 0 ? '(' + value + ') ' + BASE_DOCUMENT_TITLE : BASE_DOCUMENT_TITLE;
}

/** 取最新一条互动消息的「谁 + 动作」作为提示细节（失败返回空串，不影响主文案） */
async function latestMessageDetail() {
  try {
    const data = await api.get('/api/notifications?limit=1&filter=all');
    const item = data && Array.isArray(data.items) ? data.items[0] : null;
    if (!item || !item.from) return '';
    const name = String(item.from.nickname || item.from.code || '');
    if (!name) return '';
    return name + (item.type === 'reply' ? ' 回复了你的评论' : ' 评论了你的帖子');
  } catch (error) {
    return '';
  }
}

/** 新消息提示：同一时刻只弹一条（增量已在上层合并成 diff） */
async function showNewMessagesToast(diff) {
  const amount = Math.trunc(Number(diff)) || 0;
  if (amount <= 0) return;
  const detail = await latestMessageDetail();
  const text = '收到 ' + amount + ' 条新互动消息';
  toastInfo(detail ? text + '：' + detail : text, { duration: 4200 });
}

/** 恢复可见时，把隐藏期间累积的新消息合并补弹一次 */
function flushPendingMessagesToast() {
  if (document.visibilityState && document.visibilityState !== 'visible') return;
  if (messagesPendingToast <= 0) return;
  const diff = messagesPendingToast;
  messagesPendingToast = 0;
  showNewMessagesToast(diff);
}

/** 广播未读数变化（订阅者出错不影响其它订阅者） */
function notifyMessagesUnread() {
  messagesListeners.forEach((listener) => {
    try {
      listener(messagesUnread);
    } catch (error) {
      console.error('[app] 消息未读订阅回调异常:', error);
    }
  });
}

/** 订阅未读数变化（侧栏徽标用）；返回取消订阅函数 */
export function onMessagesUnreadChange(listener) {
  if (typeof listener !== 'function') return () => {};
  messagesListeners.push(listener);
  return () => {
    const index = messagesListeners.indexOf(listener);
    if (index >= 0) messagesListeners.splice(index, 1);
  };
}

/** 当前消息未读数 */
export function getMessagesUnread() {
  return messagesUnread;
}

/** 回填 / 清零消息未读数（同时同步标题与轮询基准，避免清零后误判为「增加」） */
export function setMessagesUnreadCount(total) {
  const value = Number(total);
  messagesUnread = Number.isFinite(value) && value > 0 ? Math.trunc(value) : 0;
  messagesLastCount = messagesUnread;
  messagesPendingToast = 0;
  updateDocumentTitle(messagesUnread);
  notifyMessagesUnread();
}

/**
 * 进入互动消息页：清掉「互动未读」并把后端水位推到现在。
 * 私信未读不在这里标记（打开某个会话时由后端 GET /api/messages/:code 标记），
 * 所以清零后徽标应为「0 + 剩余私信未读」——这里静默重算一次即可。
 */
export async function markMessagesRead() {
  setMessagesUnreadCount(0);
  try {
    await api.post('/api/notifications/read');
  } catch (error) {
    /* 静默：下一次轮询重新校准 */
  }
  await refreshMessagesUnread({ silent: true });
}

/** 取一个未读接口的计数：单接口失败按 0 处理，不影响另一个接口 */
async function readUnreadCount(pathname) {
  try {
    const data = await api.get(pathname);
    const count = Number(data && data.unreadCount);
    return { ok: true, count: Number.isFinite(count) && count > 0 ? Math.trunc(count) : 0 };
  } catch (error) {
    return { ok: false, count: 0 };
  }
}

/**
 * 拉一次未读数：互动未读（评论/回复/赞/关注）+ 私信未读，二者相加。
 * 未登录 / 在途时跳过；两个接口都失败时静默保留上次值。
 * 页面隐藏时**照常更新**徽标与标题，只是不弹 toast，增量攒到恢复可见时补弹一次。
 * @param {{silent?:boolean}} [options] silent: 静默校准（不弹新消息提示）
 */
async function refreshMessagesUnread({ silent = false } = {}) {
  if (!store.user || messagesLoading) return;
  messagesLoading = true;
  const [interaction, dm] = await Promise.all([
    readUnreadCount('/api/notifications/unread-count'),
    readUnreadCount('/api/messages/unread-count')
  ]);
  messagesLoading = false;
  if (!interaction.ok && !dm.ok) return;    // 两个都失败 → 保留上次值
  messagesUnread = interaction.count + dm.count;

  const previous = messagesLastCount;
  messagesLastCount = messagesUnread;
  updateDocumentTitle(messagesUnread);
  notifyMessagesUnread();
  if (silent) return;                                            // 静默校准不弹提示
  if (previous === null || messagesUnread <= previous) return;   // 首次加载 / 未增加 → 不提示
  const diff = messagesUnread - previous;
  if (document.visibilityState && document.visibilityState !== 'visible') {
    messagesPendingToast += diff;                                 // 隐藏期先攒着
    return;
  }
  showNewMessagesToast(diff);
}

/** 登录后开启 60s 轮询（模块级单例定时器，重渲染不重复创建） */
export function startMessagesPolling() {
  if (!messagesVisibilityBound && typeof document.addEventListener === 'function') {
    messagesVisibilityBound = true;
    // 切回前台立即校准一次：隐藏期间的新消息合并成一条 toast
    document.addEventListener('visibilitychange', async () => {
      await refreshMessagesUnread();
      flushPendingMessagesToast();
    });
  }
  if (messagesPollTimer) return;
  refreshMessagesUnread();
  messagesPollTimer = setInterval(() => {
    refreshMessagesUnread();
  }, MESSAGES_POLL_INTERVAL);
  if (messagesPollTimer && typeof messagesPollTimer.unref === 'function') messagesPollTimer.unref();
}

/* ------------------------------------------------------------------ */
/* 开发者后台待办（仅 developer；60s 轮询 /api/admin/overview）         */
/* ------------------------------------------------------------------ */

const ADMIN_TODO_POLL_INTERVAL = 60000;

let adminTodoCount = 0;
let adminTodoTimer = null;
let adminTodoScheduled = false;
let adminTodoLoading = false;
let adminTodoLoadedForUserId = null;
const adminTodoListeners = [];

function notifyAdminTodo() {
  adminTodoListeners.forEach((listener) => {
    try {
      listener(adminTodoCount);
    } catch (error) {
      console.error('[app] 待办订阅回调异常:', error);
    }
  });
}

/** 订阅待办数变化（侧栏徽标用）；返回取消订阅函数 */
export function onAdminTodoChange(listener) {
  if (typeof listener !== 'function') return () => {};
  adminTodoListeners.push(listener);
  return () => {
    const index = adminTodoListeners.indexOf(listener);
    if (index >= 0) adminTodoListeners.splice(index, 1);
  };
}

/** 当前待办总数 */
export function getAdminTodoCount() {
  return adminTodoCount;
}

/** 外部回填待办总数（开发者后台视图拿到 overview 后调用） */
export function applyAdminTodoBadge(total) {
  const value = Number(total);
  adminTodoCount = Number.isFinite(value) && value > 0 ? Math.trunc(value) : 0;
  if (adminTodoLoadedForUserId === null) adminTodoLoadedForUserId = Number(store.user && store.user.id) || 0;
  notifyAdminTodo();
}

/** 拉一次待办总数：首次按用户去重，定时轮询或 force=true 时强制拉取最新数据 */
async function loadAdminTodoCount({ force = false } = {}) {
  const user = store.user;
  if (!user || user.role !== 'developer') return;
  const userId = Number(user.id) || 0;
  if (adminTodoLoading) return;
  if (!force && adminTodoLoadedForUserId !== null && adminTodoLoadedForUserId === userId) return;
  adminTodoLoading = true;
  try {
    const data = await api.get('/api/admin/overview');
    const pick = (key) => {
      const value = data ? Number(data[key]) : 0;
      return Number.isFinite(value) && value > 0 ? Math.trunc(value) : 0;
    };
    adminTodoCount = pick('pendingBoards') + pick('pendingAnnouncements') + pick('pendingNicknames') + pick('pendingModeration') + pick('unreadMailbox');
    adminTodoLoadedForUserId = userId;
  } catch (error) {
    adminTodoCount = 0;
    adminTodoLoadedForUserId = userId;
  } finally {
    adminTodoLoading = false;
  }
  notifyAdminTodo();
}

/** developer 登录后：延后排队首次拉取（避开启动高峰、/admin 下不重复拉）+ 60s 轮询 */
export function startAdminTodoPolling() {
  if (!adminTodoScheduled) {
    adminTodoScheduled = true;
    setTimeout(() => {
      const user = store.user;
      if (!user || user.role !== 'developer') return;
      const route = store.route || {};
      if (route.name === 'admin') {
        notifyAdminTodo();
        return;
      }
      loadAdminTodoCount();
    }, 400);
  }
  if (adminTodoTimer) return;
  adminTodoTimer = setInterval(() => {
    if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;
    loadAdminTodoCount({ force: true });
  }, ADMIN_TODO_POLL_INTERVAL);
  if (adminTodoTimer && typeof adminTodoTimer.unref === 'function') adminTodoTimer.unref();
}

/* ------------------------------------------------------------------ */
/* 顶栏在线人数（公开接口 /api/users/online，60s 轮询）                 */
/* ------------------------------------------------------------------ */

const ONLINE_POLL_INTERVAL = 60000;

let onlineText = '—';
let onlinePollTimer = null;
let onlineLoading = false;
const onlineListeners = [];

/** 订阅在线文案变化（顶栏徽标用）；返回取消订阅函数 */
export function onOnlineTextChange(listener) {
  if (typeof listener !== 'function') return () => {};
  onlineListeners.push(listener);
  return () => {
    const index = onlineListeners.indexOf(listener);
    if (index >= 0) onlineListeners.splice(index, 1);
  };
}

/** 当前在线文案（如「7 人在线」/「—」） */
export function getOnlineText() {
  return onlineText;
}

/** 拉一次在线人数：页面隐藏时跳过；失败静默显示「—」 */
async function refreshOnlineCount() {
  if (document.visibilityState && document.visibilityState !== 'visible') return;
  if (onlineLoading) return;
  onlineLoading = true;
  try {
    const data = await api.get('/api/users/online');
    const online = Number(data && data.online);
    onlineText = Number.isFinite(online) && online >= 0 ? Math.trunc(online) + ' 人在线' : '—';
  } catch (error) {
    onlineText = '—';
  } finally {
    onlineLoading = false;
  }
  onlineListeners.forEach((listener) => {
    try {
      listener(onlineText);
    } catch (error) {
      console.error('[app] 在线人数订阅回调异常:', error);
    }
  });
}

/** 60s 轮询：整个模块只创建一个定时器 */
export function startOnlinePolling() {
  if (onlinePollTimer) return;
  refreshOnlineCount();
  onlinePollTimer = setInterval(() => {
    refreshOnlineCount();
  }, ONLINE_POLL_INTERVAL);
  if (onlinePollTimer && typeof onlinePollTimer.unref === 'function') onlinePollTimer.unref();
}

/** 拉 /api/auth/config → store.config */
async function loadConfig() {
  try {
    const data = await api.get('/api/auth/config');
    store.config = data && typeof data === 'object' ? data : {};
  } catch (error) {
    store.config = {};
  }
  return store.config;
}

/** 站内链接统一走无刷新路由 */
function onDocumentClick(event) {
  if (event.defaultPrevented || event.button !== 0) return;
  if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
  const target = event.target instanceof Element ? event.target.closest('a[href]') : null;
  if (!target) return;
  if (target.target && target.target !== '_self') return;
  if (target.hasAttribute('download')) return;
  const href = target.getAttribute('href') || '';
  if (href.charAt(0) !== '/' || href.slice(0, 2) === '//') return;
  event.preventDefault();
  navigate(href);
}

/** 页脚年份：始终显示当前年份，避免每年手动改 */
function syncFooterYear() {
  const node = document.getElementById('footer-year');
  if (node) node.textContent = String(new Date().getFullYear());
}

let classicShellReady = false;
let themeSwitchQueue = Promise.resolve();

function createV5Bridge() {
  return {
    getInitialData: () => store,
    onUserSync: (user) => {
      store.user = user || null;
    }
  };
}

async function ensureClassicInitialized() {
  await loadClassicUi();
  if (!classicShellReady) {
    classicShellReady = true;
    renderShell();
    syncFooterYear();
  }
  await Promise.all([loadConfig(), refreshSession(), refreshBoards()]);
  if (store.user) {
    await refreshSidebar().catch(() => {});
  }
}

function enqueueThemeTransition(nextTheme) {
  themeSwitchQueue = themeSwitchQueue.then(async () => {
    if (nextTheme === 'gazette') {
      clearActiveView();
      setCustomRouteHandler((pathname, search, opts) => navigateV5(pathname, search, opts));
      await mountV5Gazette(createV5Bridge());
      setV5AdminTodo(getAdminTodoCount());
    } else {
      setCustomRouteHandler(null);
      unmountV5Gazette();
      await ensureClassicInitialized();
      await renderRoute();
    }
  }).catch((error) => {
    console.error('[app] 主题切换失败:', error);
  });
  return themeSwitchQueue;
}

async function bootstrap() {
  if (booted) return;
  booted = true;
  const activeTheme = initUiTheme();
  setLoadingHandler((active) => loadingBar(active));
  onAdminTodoChange((count) => {
    if (getUiTheme() === 'gazette') setV5AdminTodo(count);
  });

  window.addEventListener('aif:themechange', (event) => {
    const nextTheme = event && event.detail && event.detail.theme ? event.detail.theme : getUiTheme();
    enqueueThemeTransition(nextTheme);
  });
  window.addEventListener('popstate', () => {
    renderRoute({ fromPopstate: true });
  });
  document.addEventListener('click', onDocumentClick);

  if (activeTheme === 'gazette') {
    setCustomRouteHandler((pathname, search, opts) => navigateV5(pathname, search, opts));
    await mountV5Gazette(createV5Bridge());
    return;
  }

  await loadClassicUi();
  classicShellReady = true;
  renderShell();
  syncFooterYear();
  await Promise.all([loadConfig(), refreshSession(), refreshBoards()]);
  // 已登录时必须主动拉一次右栏数据：renderShell() 在登录态会跳过右栏，
  // 否则页面会一直停留在最初的游客卡片。
  if (store.user) {
    await refreshSidebar().catch(() => {});
  }
  renderRoute();
}

initUiTheme();
if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', () => {
    bootstrap();
  }, { once: true });
} else {
  queueMicrotask(() => {
    bootstrap();
  });
}
