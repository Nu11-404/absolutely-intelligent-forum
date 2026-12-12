/**
 * public/js/components/navbar.js
 * 顶栏三段式（左：报头 + 面包屑 / 中：全局搜索 / 右：快捷操作 + 用户菜单）、
 * 左侧导航（主页/群组/好友/设置/开发者后台/开发者信箱）、移动端抽屉开关。
 * 与 layout.css 约定：抽屉打开使用 [data-open="true"]，遮罩使用 #drawer-overlay 的 hidden 属性。
 */

import { el, clear, compactNumber } from '../utils/dom.js';
import { api } from '../api/client.js';
import { renderAvatar, renderIdentity, levelBadge } from './badgeRenderer.js';
import { toastError, toastSuccess } from './toast.js';
import { openComposeModal, openMailboxModal, openCreateBoardModal } from './modal.js';
import { getUiTheme, toggleUiTheme } from '../state.js';
import { getColorScheme, resolveEffectiveScheme, toggleDarkMode } from '../utils/appearance.js';
import { openAppearanceModal } from './appearanceModal.js';
import { invalidateStickerCache } from './stickerPicker.js';
import {
  store, navigate, openLoginModal, setUser, refreshBoards,
  getMessagesUnread, onMessagesUnreadChange, startMessagesPolling,
  getOnlineText, onOnlineTextChange, startOnlinePolling,
  getAdminTodoCount, onAdminTodoChange, startAdminTodoPolling
} from '../app.js';

let currentActive = 'home';
let crumbToken = 0;
let togglesBound = false;
let userMenuBound = false;
let themeListenerBound = false;
let activeUserMenu = null;

/* ================= 抽屉（移动端） ================= */
function drawerState() {
  const left = document.getElementById('sidebar-left');
  const right = document.getElementById('sidebar-right');
  return {
    left: Boolean(left && left.dataset.open === 'true'),
    right: Boolean(right && right.dataset.open === 'true')
  };
}

function syncToggleAria() {
  const state = drawerState();
  const toggles = document.querySelectorAll('#app-shell > .mobile-nav-toggle');
  Array.prototype.forEach.call(toggles, (toggle, index) => {
    toggle.setAttribute('aria-expanded', String(index === 0 ? state.left : state.right));
  });
}
/** 打开/关闭侧栏抽屉；同一时刻只允许一个打开 */
function setDrawer(side, open) {
  const target = document.getElementById(side === 'left' ? 'sidebar-left' : 'sidebar-right');
  const other = document.getElementById(side === 'left' ? 'sidebar-right' : 'sidebar-left');
  if (target) target.dataset.open = open ? 'true' : 'false';
  if (open && other) other.dataset.open = 'false';
  const state = drawerState();
  const overlay = document.getElementById('drawer-overlay');
  if (overlay) {
    if (state.left || state.right) overlay.removeAttribute('hidden');
    else overlay.setAttribute('hidden', '');
  }
  syncToggleAria();
}
/** 首次渲染顶栏时创建两个悬浮抽屉开关（与 layout.css 的兄弟选择器约定一致） */
function ensureMobileToggles() {
  if (togglesBound) return;
  const shell = document.getElementById('app-shell');
  if (!shell) return;
  togglesBound = true;
  const navToggle = el('button', {
    class: 'mobile-nav-toggle',
    type: 'button',
    'aria-label': '打开导航侧栏',
    'aria-expanded': 'false',
    onClick: () => setDrawer('left', !drawerState().left)
  }, '☰');
  const sideToggle = el('button', {
    class: 'mobile-nav-toggle right',
    type: 'button',
    'aria-label': '打开我的信息侧栏',
    'aria-expanded': 'false',
    onClick: () => setDrawer('right', !drawerState().right)
  }, '▤');
  shell.appendChild(navToggle);
  shell.appendChild(sideToggle);
  const overlay = document.getElementById('drawer-overlay');
  if (overlay) {
    overlay.addEventListener('click', () => {
      setDrawer('left', false);
      setDrawer('right', false);
    });
  }
  document.addEventListener('keydown', (event) => {
    if (event.key !== 'Escape') return;
    setDrawer('left', false);
    setDrawer('right', false);
  });
}

/* ================= 顶栏 ================= */
function handleCompose() {
  if (!store.user) {
    openLoginModal();
    return;
  }
  const route = store.route || { name: 'home', params: {} };
  openComposeModal({
    boards: store.boards,
    defaultBoardId: route.name === 'board' ? route.params.boardId : null,
    onCreated: (data) => {
      if (data && data.post && data.post.id) navigate('/post/' + data.post.id);
    }
  });
}
/** 关闭用户菜单（无菜单或已关闭时安全返回） */
function closeUserMenu() {
  if (!activeUserMenu) return;
  activeUserMenu.setOpen(false);
}

/** 全局监听：点击面板外部、按 Esc 均关闭用户菜单（只绑定一次） */
function bindUserMenuGlobal() {
  if (userMenuBound) return;
  userMenuBound = true;
  document.addEventListener('click', (event) => {
    if (!activeUserMenu) return;
    if (activeUserMenu.root.contains(event.target)) return;
    closeUserMenu();
  });
  document.addEventListener('keydown', (event) => {
    if (event.key === 'Escape') closeUserMenu();
  });
}

/** 退出登录：POST /api/auth/logout → 清空用户 → 回主页 */
async function handleLogout() {
  try {
    await api.post('/api/auth/logout');
    invalidateStickerCache();
    setUser(null);
    navigate('/');
    toastSuccess('已退出登录');
  } catch (error) {
    toastError(error && error.message ? error.message : '退出登录失败，请稍后再试');
  }
}

/** 用户菜单：站内链接项（preventDefault 后走无刷新路由） */
function menuLinkItem(href, label) {
  return el('a', {
    class: 'user-menu-item',
    role: 'menuitem',
    href,
    onClick: (event) => {
      event.preventDefault();
      closeUserMenu();
      navigate(href);
    }
  }, label);
}

/** 用户菜单：动作项（点击后先收起菜单再执行） */
function menuActionItem(label, action, extraClass) {
  return el('button', {
    class: 'user-menu-item' + (extraClass ? ' ' + extraClass : ''),
    type: 'button',
    role: 'menuitem',
    onClick: () => {
      closeUserMenu();
      action();
    }
  }, label);
}

/** 报头：J 字徽标 + 站名 + 副标题，折回主页 */
function buildBrand() {
  return el('a', {
    class: 'topbar-brand',
    href: '/',
    'aria-label': '返回主页',
    onClick: (event) => {
      event.preventDefault();
      navigate('/');
    }
  }, [
    el('span', { class: 'topbar-brand-mark', 'aria-hidden': 'true' }, 'J'),
    el('span', { class: 'topbar-brand-text' }, [
      el('span', { class: 'topbar-brand-name' }, 'Absolutely Intelligent Forum'),
      el('span', { class: 'topbar-brand-sub' }, '几个能工智人开发的论坛')
    ])
  ]);
}

/** 同步顶栏搜索框与当前 URL 的 ?q= 参数 */
function syncTopbarSearchInput(target) {
  const input = target || document.querySelector('.topbar-search-input');
  if (!input) return;
  const search = (typeof window !== 'undefined' && window.location && window.location.search) || '';
  const q = new URLSearchParams(search).get('q') || '';
  if (input.value !== q) input.value = q;
}

/** 更新顶栏「✉ 消息中心」红点未读数徽标 */
export function refreshUnreadBadge(count = getMessagesUnread()) {
  const n = Number(count) || 0;
  const badge = document.querySelector('[data-top-unread-badge]');
  if (!badge) return;
  if (n > 0) {
    badge.textContent = compactNumber(n);
    badge.setAttribute('aria-label', '消息未读 ' + n + ' 条');
    badge.hidden = false;
  } else {
    badge.textContent = '0';
    badge.setAttribute('aria-label', '消息没有未读');
    badge.hidden = true;
  }
}

/** 全局搜索：回车或点「搜索」→ /?q=关键字（同步 URL ?q= 参数） */
function buildSearchForm() {
  const input = el('input', {
    class: 'topbar-search-input',
    type: 'search',
    placeholder: '搜索帖子标题 / 正文…',
    'aria-label': '全站搜索'
  });
  syncTopbarSearchInput(input);
  const form = el('form', {
    class: 'topbar-search',
    role: 'search',
    onSubmit: (event) => {
      event.preventDefault();
      const keyword = String(input.value || '').trim();
      if (!keyword) return;
      input.blur();
      navigate('/?q=' + encodeURIComponent(keyword));
    }
  }, [
    input,
    el('button', { class: 'topbar-search-btn', type: 'submit' }, '搜索')
  ]);
  return form;
}

function themeToggleLabel(theme = getUiTheme()) {
  return theme === 'gazette' ? '🗞 纸墨专栏' : '📐 经典版';
}

function syncThemeToggleButtons(theme = getUiTheme()) {
  const label = themeToggleLabel(theme);
  const buttons = document.querySelectorAll('[data-ui-theme-toggle]');
  Array.prototype.forEach.call(buttons, (btn) => {
    btn.textContent = label;
    btn.setAttribute('aria-pressed', String(theme === 'gazette'));
  });
}

function handleThemeToggle() {
  const next = toggleUiTheme();
  syncThemeToggleButtons(next);
  toastSuccess(next === 'gazette' ? '已切换为「纸墨专栏 (V5)」风格' : '已切换为「经典蓝白复古」风格');
  return next;
}

function bindThemeListener() {
  if (themeListenerBound || typeof window === 'undefined' || typeof window.addEventListener !== 'function') return;
  themeListenerBound = true;
  window.addEventListener('aif:themechange', (event) => {
    const next = (event && event.detail && event.detail.theme) || getUiTheme();
    syncThemeToggleButtons(next);
  });
  window.addEventListener('aif:appearancechange', () => {
    syncColorSchemeButtons();
  });
}

function colorToggleLabel() {
  const eff = resolveEffectiveScheme(getColorScheme());
  return eff === 'dark' || eff === 'forest' ? '☀️' : '🌙';
}

function syncColorSchemeButtons() {
  const label = colorToggleLabel();
  const buttons = document.querySelectorAll('[data-color-scheme-toggle]');
  Array.prototype.forEach.call(buttons, (btn) => {
    btn.textContent = label;
  });
}

function buildColorToggleButton() {
  return el('button', {
    class: 'btn btn-ghost btn-sm icon-btn',
    type: 'button',
    title: '切换深色 / 浅色模式',
    'aria-label': '切换深色模式',
    dataset: { colorSchemeToggle: '1' },
    onClick: () => {
      const res = toggleDarkMode();
      syncColorSchemeButtons();
      toastSuccess(res.isDark ? '已切换为深色夜间模式' : '已切换为浅色模式');
    }
  }, colorToggleLabel());
}

function buildAppearanceButton() {
  return el('button', {
    class: 'btn btn-ghost btn-sm icon-btn',
    type: 'button',
    title: '外观配色与自定义 CSS',
    'aria-label': '外观配色与自定义 CSS',
    onClick: () => openAppearanceModal({ isLoggedIn: Boolean(store.user) })
  }, '🎨');
}

function buildThemeToggleButton() {
  const theme = getUiTheme();
  return el('button', {
    class: 'btn btn-ghost btn-sm ui-theme-toggle',
    type: 'button',
    title: '切换界面风格（纸墨专栏 V5 / 经典蓝白复古）',
    'aria-label': '切换界面风格（纸墨专栏 V5 / 经典蓝白复古）',
    'aria-pressed': String(theme === 'gazette'),
    dataset: { uiThemeToggle: '1' },
    onClick: () => handleThemeToggle()
  }, themeToggleLabel(theme));
}

/** 用户下拉菜单（每次渲染都是关闭状态，activeUserMenu 指向最新实例） */
function buildUserMenu(user) {
  const panel = el('div', { class: 'user-menu-panel', role: 'menu' });
  panel.hidden = true;
  const trigger = el('button', {
    class: 'user-menu-trigger',
    type: 'button',
    'aria-haspopup': 'menu',
    'aria-expanded': 'false',
    'aria-label': '打开用户菜单'
  }, [
    el('span', { class: 'user-menu-avatar' }, renderAvatar(user, 'xs')),
    el('span', { class: 'user-menu-name' }, String(user.nickname || user.username || '未命名用户')),
    levelBadge(user.level || 1),
    el('span', { class: 'user-menu-caret', 'aria-hidden': 'true' }, '▾')
  ]);
  const root = el('div', { class: 'user-menu' }, [trigger, panel]);

  panel.appendChild(el('div', { class: 'user-menu-head' },
    renderIdentity(user, { link: false, showCode: true })));
  panel.appendChild(menuLinkItem('/u/' + user.code, '个人主页'));
  panel.appendChild(menuLinkItem('/settings', '个人设置'));
  if (user.role === 'developer') panel.appendChild(menuLinkItem('/admin', '开发者后台'));
  panel.appendChild(menuActionItem('📮 开发者信箱', () => handleMailbox()));
  panel.appendChild(menuActionItem('🎨 外观 / 深色 / 自定义 CSS', () => openAppearanceModal({ isLoggedIn: true })));
  panel.appendChild(menuActionItem('🗞 切换版式（纸墨专栏 / 经典）', () => handleThemeToggle()));
  panel.appendChild(el('div', { class: 'user-menu-sep', 'aria-hidden': 'true' }));
  panel.appendChild(menuActionItem('退出登录', () => { handleLogout(); }, 'is-danger'));

  function setOpen(open) {
    panel.hidden = !open;
    trigger.setAttribute('aria-expanded', String(Boolean(open)));
  }
  trigger.addEventListener('click', () => setOpen(panel.hidden));
  activeUserMenu = { root, panel, trigger, setOpen };
  return root;
}

/** 右侧操作区：访客给主题切换 +「登录 / 注册」；登录后给主题切换 + 发帖 + 消息中心 + 用户菜单 */
function topbarActions() {
  const user = store.user;
  if (!user) {
    return [
      buildColorToggleButton(),
      buildAppearanceButton(),
      buildThemeToggleButton(),
      el('button', {
        class: 'btn btn-primary btn-sm',
        type: 'button',
        onClick: () => openLoginModal()
      }, '登录 / 注册')
    ];
  }
  const unread = Number(getMessagesUnread()) || 0;
  const topUnreadBadge = el('span', {
    class: 'badge badge-danger',
    'data-top-unread-badge': '',
    hidden: unread <= 0,
    'aria-label': unread > 0 ? '消息未读 ' + unread + ' 条' : '消息没有未读'
  }, unread > 0 ? compactNumber(unread) : '0');
  return [
    buildColorToggleButton(),
    buildAppearanceButton(),
    buildThemeToggleButton(),
    el('button', {
      class: 'btn btn-primary btn-sm',
      type: 'button',
      onClick: () => handleCompose()
    }, '＋ 发帖'),
    el('button', {
      class: 'btn btn-ghost btn-sm icon-btn',
      type: 'button',
      'aria-label': '消息中心',
      title: '消息中心',
      onClick: () => {
        if (!store.user) {
          openLoginModal();
          return;
        }
        navigate('/messages');
      }
    }, ['✉', topUnreadBadge]),
    buildUserMenu(user)
  ];
}

/* ---- 顶栏在线人数徽标（数据与轮询在 app.js，这里只负责绘制） ---- */

let onlineBadgeRoot = null;
let onlineBadgeText = null;
let onlineBound = false;
let onlineMqBound = false;

/** 窄屏（<768）隐藏在线徽标：matchMedia 监听只绑定一次 */
function bindOnlineMediaQuery() {
  if (onlineMqBound || typeof window.matchMedia !== 'function') return;
  onlineMqBound = true;
  const mq = window.matchMedia('(max-width: 767px)');
  const sync = () => {
    if (onlineBadgeRoot) onlineBadgeRoot.hidden = mq.matches;
  };
  if (typeof mq.addEventListener === 'function') mq.addEventListener('change', sync);
  else if (typeof mq.addListener === 'function') mq.addListener(sync);
}

/** 在线人数徽标：绿点 + 「N 人在线」，用 .topbar-divider 与面包屑隔开 */
function buildOnlineBadge() {
  const dot = el('span', {
    'aria-hidden': 'true',
    style: 'display:inline-block;width:8px;height:8px;border-radius:50%;background:var(--c-success);flex:none'
  });
  const textEl = el('span', null, getOnlineText());
  const badge = el('span', {
    class: 'text-muted',
    title: '当前在线人数',
    'aria-label': '当前在线人数',
    style: 'display:inline-flex;align-items:center;gap:6px;font-size:var(--fs-xs);white-space:nowrap'
  }, [dot, textEl]);
  badge.hidden = typeof window.matchMedia === 'function' && window.matchMedia('(max-width: 767px)').matches;
  onlineBadgeRoot = badge;
  onlineBadgeText = textEl;
  bindOnlineMediaQuery();
  if (!onlineBound) {
    onlineBound = true;
    onOnlineTextChange((text) => {
      if (onlineBadgeText) onlineBadgeText.textContent = String(text || '—');
    });
  }
  return badge;
}

/** 渲染顶栏：左（报头 + 面包屑 + 在线人数）/ 中（全局搜索）/ 右（操作 + 用户菜单） */
export function renderTopbar(container, { crumbs = [] } = {}) {
  if (!container) return;
  clear(container);
  bindUserMenuGlobal();
  bindThemeListener();
  activeUserMenu = null;
  const inner = el('div', { class: 'topbar-inner' });
  inner.appendChild(el('div', { class: 'topbar-left' }, [
    buildBrand(),
    el('span', { class: 'topbar-divider', 'aria-hidden': 'true' }),
    el('nav', { class: 'breadcrumb', 'aria-label': '面包屑导航' }),
    el('span', { class: 'topbar-divider', 'aria-hidden': 'true' }),
    buildOnlineBadge()
  ]));
  inner.appendChild(buildSearchForm());
  inner.appendChild(el('div', { class: 'topbar-actions' }, topbarActions()));
  container.appendChild(inner);
  ensureMobileToggles();
  startOnlinePolling();
  crumbToken += 1;
  const nav = container.querySelector('.breadcrumb');
  if (nav) paintBreadcrumb(nav, crumbs);
}

function paintBreadcrumb(nav, crumbs) {
  const items = Array.isArray(crumbs) && crumbs.length ? crumbs : [{ label: '主页' }];
  clear(nav);
  items.forEach((crumb, index) => {
    if (index > 0) nav.appendChild(el('span', { class: 'breadcrumb-sep', 'aria-hidden': 'true' }, '/'));
    const base = {
      class: 'breadcrumb-item slide-up',
      style: 'animation-delay:' + index * 45 + 'ms'
    };
    const label = String((crumb && crumb.label) || '');
    if (crumb && crumb.href) nav.appendChild(el('a', Object.assign({ href: crumb.href }, base), label));
    else nav.appendChild(el('span', Object.assign({ 'aria-current': 'page' }, base), label));
  });
}

/** 局部更新面包屑（淡出旧内容 → 滑入新内容） */
export function updateBreadcrumb(crumbs = []) {
  const nav = document.querySelector('#topbar .breadcrumb');
  if (!nav) return;
  const token = (crumbToken += 1);
  const oldNodes = nav.querySelectorAll('.breadcrumb-item, .breadcrumb-sep');
  if (!oldNodes.length) {
    paintBreadcrumb(nav, crumbs);
    return;
  }
  Array.prototype.forEach.call(oldNodes, (node) => node.classList.add('fade-out'));
  setTimeout(() => {
    if (token !== crumbToken) return;
    paintBreadcrumb(nav, crumbs);
  }, 110);
}

/* ================= 左侧导航 ================= */
/** 左侧导航项；options.showZero 时计数为 0 也显示徽标，options.countTitle 设徽标 title */
function navItem(key, href, icon, label, count, countTitle) {
  const children = [
    el('span', { class: 'side-nav-icon', 'aria-hidden': 'true' }, icon),
    el('span', null, String(label || ''))
  ];
  const numericCount = Number(count);
  if (Number.isFinite(numericCount) && numericCount > 0) {
    const badgeAttrs = { class: 'side-nav-count' };
    if (countTitle) badgeAttrs.title = countTitle;
    children.push(el('span', badgeAttrs, compactNumber(numericCount)));
  }
  return el('a', { class: 'side-nav-item', href, dataset: { navKey: key } }, children);
}

/* ---- 互动消息未读徽标（数据与轮询在 app.js，这里只负责绘制） ---- */

let messagesBadge = null;
let messagesBound = false;
let messagesLastCount = null;

/** 未读数增加时给徽标一次短暂脉冲（WAAPI，播完自然结束，不新增 CSS 类） */
function pulseMessagesBadge() {
  if (!messagesBadge) return;
  if (typeof messagesBadge.animate === 'function') {
    messagesBadge.animate([{ transform: 'scale(1)' }, { transform: 'scale(1.25)' }, { transform: 'scale(1)' }],
      { duration: 600, iterations: 2, easing: 'ease-in-out' });
    return;
  }
  // 退化路径：复用已登记的 popIn 关键帧，播完移除，避免常驻闪烁
  messagesBadge.style.animation = 'popIn 0.6s ease-in-out 2';
  setTimeout(() => { if (messagesBadge) messagesBadge.style.animation = ''; }, 1300);
}

/** 用 app.js 的未读数重绘「消息」徽标（0 则隐藏；计数增加时脉冲一次） */
function paintMessagesBadge() {
  if (!messagesBadge) return;
  const count = Number(getMessagesUnread()) || 0;
  const increased = messagesLastCount !== null && count > messagesLastCount;
  messagesLastCount = count;
  if (count > 0) {
    messagesBadge.textContent = compactNumber(count);
    messagesBadge.setAttribute('aria-label', '消息未读 ' + count + ' 条');
    messagesBadge.hidden = false;
  } else {
    messagesBadge.textContent = '';
    messagesBadge.setAttribute('aria-label', '消息没有未读');
    messagesBadge.hidden = true;
  }
  if (increased) pulseMessagesBadge();
  refreshUnreadBadge(count);
}

/** 订阅 app.js 的未读变化（只订阅一次，重渲染后仍指向最新徽标） */
function bindMessagesBadge() {
  if (messagesBound) return;
  messagesBound = true;
  onMessagesUnreadChange(() => paintMessagesBadge());
}
/** 通用：把计数画到侧栏徽标上（0 则隐藏） */
function paintSideBadge(badge, count, emptyLabel, unreadLabel) {
  if (!badge) return;
  const value = Number(count) || 0;
  if (value > 0) {
    badge.textContent = compactNumber(value);
    badge.setAttribute('aria-label', unreadLabel);
    badge.hidden = false;
    return;
  }
  badge.textContent = '';
  badge.setAttribute('aria-label', emptyLabel);
  badge.hidden = true;
}

/* ---- 开发者后台待办徽标（数据与轮询在 app.js，这里只负责绘制） ---- */

let adminTodoBadge = null;
let adminTodoBound = false;

function paintAdminTodoBadge() {
  const count = Number(getAdminTodoCount()) || 0;
  paintSideBadge(adminTodoBadge, count, '开发者后台没有待办', '开发者后台待办 ' + count + ' 项');
}

function bindAdminTodoBadge() {
  if (adminTodoBound) return;
  adminTodoBound = true;
  onAdminTodoChange(() => paintAdminTodoBadge());
}

/** 保持对外导出不变：开发者后台视图拿 overview 后回填待办徽标 */
export { applyAdminTodoBadge } from '../app.js';

/* ---- 开发者信箱未读提示（仅 developer） ---- */

let mailboxUnread = 0;
let mailboxCleared = false;
let mailboxBadge = null;
let mailboxLoadedForUserId = null;
let mailboxLoading = false;

/** 把未读数画到徽标上（0 则隐藏） */
function applyMailboxBadge() {
  paintSideBadge(mailboxBadge, mailboxUnread, '开发者信箱没有未读消息', '开发者信箱未读 ' + mailboxUnread + ' 条');
}

/** developer 拉未读数：同一用户只请求一次、并发去重、失败静默；点击过信箱后本会话不再请求 */
async function loadMailboxUnread(user) {
  const userId = Number(user && user.id) || 0;
  if (mailboxCleared) {
    applyMailboxBadge();
    return;
  }
  if (mailboxLoading) return;
  if (mailboxLoadedForUserId !== null && mailboxLoadedForUserId === userId) {
    applyMailboxBadge();
    return;
  }
  mailboxLoading = true;
  try {
    const data = await api.get('/api/mailbox');
    const count = Number(data && data.unreadCount);
    mailboxUnread = Number.isFinite(count) && count > 0 ? Math.trunc(count) : 0;
    mailboxLoadedForUserId = userId;
  } catch (error) {
    mailboxUnread = 0;
    mailboxLoadedForUserId = userId;
  } finally {
    mailboxLoading = false;
  }
  applyMailboxBadge();
}

function handleMailbox() {
  if (!store.user) {
    openLoginModal();
    return;
  }
  openMailboxModal();
  // 打开信箱后清空侧栏未读提示（本地状态，不改后端）
  mailboxUnread = 0;
  mailboxCleared = true;
  applyMailboxBadge();
}

/** 打开「申请创建自建吧」弹窗，创建成功后刷新左导航群组列表 */
function handleCreateBoard() {
  if (!store.user) {
    openLoginModal();
    return;
  }
  openCreateBoardModal({
    onCreated: () => refreshBoards()
  });
}

/** 「新建群组」条目：沿用 .side-nav-item 外观，点击打开申请弹窗（不跳转） */
function createBoardItem() {
  const item = navItem('new-board', '#', '＋', '新建群组');
  item.addEventListener('click', (event) => {
    event.preventDefault();
    handleCreateBoard();
  });
  return item;
}

/* ---- 自建吧二级折叠菜单 ---- */

const NAV_CUSTOM_OPEN_KEY = 'syz-nav-custom-open';

/** 读折叠状态（默认收起；localStorage 不可用时按收起处理） */
function readCustomOpen() {
  try {
    return window.localStorage.getItem(NAV_CUSTOM_OPEN_KEY) === '1';
  } catch (error) {
    return false;
  }
}

/** 写折叠状态（隐私模式下失败不影响本次交互） */
function writeCustomOpen(open) {
  try {
    window.localStorage.setItem(NAV_CUSTOM_OPEN_KEY, open ? '1' : '0');
  } catch (error) {
    /* 忽略存储异常 */
  }
}

/** 加入自建吧：按后端 state 提示，然后刷新左导航 */
async function joinBoardFromNav(boardId, button) {
  if (!store.user) {
    openLoginModal();
    return;
  }
  if (button) button.disabled = true;
  try {
    const data = await api.post('/api/boards/' + boardId + '/join');
    const state = data && data.state ? String(data.state) : '';
    toastSuccess(state === 'pending' ? '已提交加入申请，等待创建者同意' : '已加入该版块');
    await refreshBoards();
  } catch (error) {
    toastError(error && error.message ? error.message : '加入失败，请稍后再试');
    if (button) button.disabled = false;
  }
}

/** 自建吧二级项：点名称区进版块；右侧为 已加入 / 待同意 / 加入 */
function buildCustomBoardRow(board, joinedIds, pendingJoinIds) {
  const boardId = Number(board.id);
  const isJoined = joinedIds.indexOf(boardId) >= 0;
  const isPending = pendingJoinIds.indexOf(boardId) >= 0;
  const statusNodes = [];
  if (isJoined) {
    statusNodes.push(el('span', { class: 'text-muted', style: 'flex:none', title: '已加入' }, '✓'));
  } else if (isPending) {
    statusNodes.push(el('span', { class: 'text-muted', style: 'flex:none' }, '待同意'));
  } else {
    statusNodes.push(el('button', {
      class: 'btn btn-ghost btn-sm',
      type: 'button',
      'aria-label': '加入 ' + String(board.name || '该群组'),
      onClick: (event) => {
        event.stopPropagation();
        joinBoardFromNav(boardId, event.currentTarget);
      }
    }, '加入'));
  }
  const rowChildren = [
    el('span', { class: 'truncate', title: String(board.name || '未命名版块') }, String(board.name || '未命名版块'))
  ];
  const newCount = Number(board.new_post_count) || 0;   // 自建吧行同样显示新帖子数，0 时不出徽标
  if (newCount > 0) rowChildren.push(el('span', { class: 'side-nav-count', title: newCount + ' 篇新帖' }, compactNumber(newCount)));
  const row = el('div', {
    class: 'side-nav-item',
    role: 'link',
    tabindex: '0',
    style: 'padding-left: 22px; gap: 6px',
    dataset: { navKey: 'board-' + boardId }
  }, rowChildren.concat(statusNodes));
  row.addEventListener('click', (event) => {
    if (event.target instanceof Element && event.target.closest('button')) return;
    navigate('/board/' + boardId);
  });
  row.addEventListener('keydown', (event) => {
    if (event.key !== 'Enter' && event.key !== ' ') return;
    event.preventDefault();
    navigate('/board/' + boardId);
  });
  return row;
}

/** 「自建吧」折叠分组：默认收起，展开状态持久化到 localStorage */
function buildCustomBoardSection(customBoards, joinedIds, pendingJoinIds) {
  const wrapper = el('div', null);
  const open = readCustomOpen();
  const hasBoards = customBoards.length > 0;
  const caret = el('span', { class: 'side-nav-icon', 'aria-hidden': 'true' }, '▸');
  const toggleChildren = [
    caret,
    el('span', null, hasBoards ? '自建吧' : '自建吧（暂无）')
  ];
  if (hasBoards) {
    toggleChildren.push(el('span', { class: 'side-nav-count' }, compactNumber(customBoards.length)));
  }
  const toggle = el('div', {
    class: 'side-nav-item' + (hasBoards ? '' : ' text-muted'),
    role: 'button',
    tabindex: '0',
    'aria-expanded': open ? 'true' : 'false',
    'aria-controls': 'nav-custom-list',
    dataset: { navToggle: 'custom' }
  }, toggleChildren);

  const list = el('div', { id: 'nav-custom-list' });
  const sorted = customBoards.slice().sort((a, b) => {
    const diff = (Number(b.member_count) || 0) - (Number(a.member_count) || 0);
    if (diff !== 0) return diff;
    return String(a.name || '').localeCompare(String(b.name || ''));
  });
  if (!sorted.length) {
    list.appendChild(el('div', { class: 'text-muted', style: 'padding-left: 22px' }, '还没有自建吧，点下方新建群组'));
  } else {
    sorted.forEach((board) => {
      list.appendChild(buildCustomBoardRow(board, joinedIds, pendingJoinIds));
    });
  }
  list.hidden = !open;
  caret.style.transform = open ? 'rotate(90deg)' : '';

  function setOpen(next) {
    list.hidden = !next;
    toggle.setAttribute('aria-expanded', String(Boolean(next)));
    caret.style.transform = next ? 'rotate(90deg)' : '';
    writeCustomOpen(next);
  }
  toggle.addEventListener('click', () => setOpen(list.hidden));
  toggle.addEventListener('keydown', (event) => {
    if (event.key !== 'Enter' && event.key !== ' ') return;
    event.preventDefault();
    setOpen(list.hidden);
  });

  wrapper.appendChild(toggle);
  wrapper.appendChild(list);
  return wrapper;
}

/** 渲染左侧导航 */
export function renderLeftNav(container, { user = null, boards = null, friends = [], active = 'home' } = {}) {
  if (!container) return;
  currentActive = active || currentActive;
  clear(container);
  const nav = el('nav', { class: 'side-nav', 'aria-label': '主导航' });

  const mainGroup = el('div', { class: 'side-nav-group' }, [
    el('div', { class: 'side-nav-title' }, '导航')
  ]);
  mainGroup.appendChild(navItem('home', '/', '◉', '主页'));
  mainGroup.appendChild(navItem('friends', '/friends', '✦', '好友', Array.isArray(friends) ? friends.length : 0));
  // 消息：右侧未读徽标（渲染完成后开始 60s 轮询）
  const messagesItem = navItem('messages', '/messages', '✉', '消息');
  messagesBadge = el('span', { class: 'side-nav-count', hidden: true, 'aria-label': '消息没有未读' });
  messagesItem.appendChild(messagesBadge);
  mainGroup.appendChild(messagesItem);
  mainGroup.appendChild(navItem('settings', '/settings', '⚙', '设置'));
  adminTodoBadge = null;
  if (user && user.role === 'developer') {
    const adminItem = navItem('admin', '/admin', '★', '开发者后台');
    adminTodoBadge = el('span', {
      class: 'side-nav-count',
      hidden: true,
      'aria-label': '开发者后台没有待办'
    });
    adminItem.appendChild(adminTodoBadge);
    adminItem.setAttribute('title', '开发者后台');
    // 徽标占位后 162px 侧栏会把标题挤成省略号：只这一项收紧 gap，其它导航项不动
    adminItem.style.gap = '6px';
    mainGroup.appendChild(adminItem);
  }
  nav.appendChild(mainGroup);

  const source = boards && typeof boards === 'object' ? boards : { main: [], custom: [], joinedIds: [] };
  const mains = Array.isArray(source.main) ? source.main : [];
  const joinedIds = Array.isArray(source.joinedIds) ? source.joinedIds.map(Number) : [];
  const customBoards = Array.isArray(source.custom) ? source.custom : [];
  const pendingJoinIds = Array.isArray(source.myJoinRequestIds) ? source.myJoinRequestIds.map(Number) : [];
  const group = el('div', { class: 'side-nav-group' }, [
    el('div', { class: 'side-nav-title' }, '群组')
  ]);
  mains.forEach((board) => {
    const n = Number(board.new_post_count) || 0;   // 徽标 = 新帖子数（进吧即已读，0 隐藏）
    group.appendChild(navItem('board-' + board.id, '/board/' + board.id, '▤', board.name, n,
      n > 0 ? n + ' 篇新帖' : '共 ' + (Number(board.post_count) || 0) + ' 篇'));
  });
  // 自建吧统一收进二级折叠菜单（默认收起，展开状态持久化）
  group.appendChild(buildCustomBoardSection(customBoards, joinedIds, pendingJoinIds));
  // 群组分组末尾：申请入口（始终可达，不依赖是否已有自建吧）
  group.appendChild(createBoardItem());
  nav.appendChild(group);

  const isDeveloperUser = Boolean(user && user.role === 'developer');
  mailboxBadge = isDeveloperUser
    ? el('span', { class: 'side-nav-count', hidden: true, 'aria-label': '开发者信箱没有未读消息' })
    : null;
  const mailboxLabel = el('span', null, '📮 开发者信箱');
  const mailboxButton = el('button', {
    class: 'btn btn-soft btn-sm btn-block',
    type: 'button',
    onClick: () => handleMailbox()
  }, mailboxBadge ? [mailboxLabel, mailboxBadge] : mailboxLabel);
  const footer = el('div', { class: 'side-footer' }, [mailboxButton]);
  if (!user) footer.appendChild(el('div', { class: 'form-hint' }, '登录后即可发帖、签到与加入群组'));
  nav.appendChild(footer);

  container.appendChild(nav);
  setActiveNav(currentActive);

  // 消息徽标：订阅 app.js 的未读数；登录用户开启 60s 轮询（访客不请求）
  bindMessagesBadge();
  paintMessagesBadge();
  if (user) startMessagesPolling();

  // developer：未读数 / 待办徽标；非 developer 不请求
  if (isDeveloperUser) {
    applyMailboxBadge();
    loadMailboxUnread(user);
    bindAdminTodoBadge();
    paintAdminTodoBadge();
    startAdminTodoPolling();
  }
}

let boardBadgeRefreshAt = 0;
let boardBadgeTimer = null;
/** 进 / 出版块页后重拉侧栏徽标（进吧即已读 → 立刻清零）；1 秒内去重，避免请求风暴 */
function scheduleBoardBadgeRefresh() {
  if (Date.now() - boardBadgeRefreshAt < 1000) return;
  boardBadgeRefreshAt = Date.now();
  clearTimeout(boardBadgeTimer);
  boardBadgeTimer = setTimeout(() => {
    refreshBoards().catch(() => {});
  }, 500);
  if (boardBadgeTimer && typeof boardBadgeTimer.unref === 'function') boardBadgeTimer.unref();
}

/** 高亮当前导航项（key: home / friends / settings / admin / board-<id>） */
export function setActiveNav(key = 'home') {
  const next = key || 'home';
  const changed = next !== currentActive;
  const leftBoard = String(currentActive).indexOf('board-') === 0;
  currentActive = next;
  // 进入或离开版块页时徽标需要重拉（进入即已读）
  if (changed && (currentActive.indexOf('board-') === 0 || leftBoard)) scheduleBoardBadgeRefresh();
  const items = document.querySelectorAll('#sidebar-left .side-nav-item');
  Array.prototype.forEach.call(items, (item) => {
    const isActive = item.dataset.navKey === currentActive;
    item.classList.toggle('is-active', isActive);
    if (isActive) item.setAttribute('aria-current', 'page');
    else item.removeAttribute('aria-current');
  });
  setDrawer('left', false);
  setDrawer('right', false);
  syncTopbarSearchInput();
}