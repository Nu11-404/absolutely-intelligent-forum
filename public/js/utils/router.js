/**
 * public/js/utils/router.js
 * 前端路由：History API 无刷新切换、View Transitions（不支持时降级为 CSS 过渡）、
 * 骨架屏与视图生命周期、面包屑与左导航高亮计算。
 * 注意：本模块与 app.js 互为循环依赖，只允许在函数体内读取 store，禁止模块顶层读取。
 */

import { el, clear, qs } from './dom.js';
import { store, openLoginModal } from '../app.js';
import { toastError } from '../components/toast.js';

const VIEW_LOADERS = {
  home: () => import('../views/homeView.js'),
  post: () => import('../views/postDetailView.js'),
  profile: () => import('../views/profileView.js'),
  admin: () => import('../views/devAdminView.js'),
  messages: () => import('../views/messagesView.js')
};

/** 路由表（与 docs/FRONTEND_CONTRACT.md §2.8 一一对应；经典视图按需动态加载，不阻塞 V5 首屏） */
const ROUTES = [
  { name: 'home', test: /^\/?$/, load: VIEW_LOADERS.home, params: () => ({ mode: 'home' }) },
  { name: 'board', test: /^\/board\/([^/]+)\/?$/, load: VIEW_LOADERS.home, params: (m) => ({ mode: 'board', boardId: Number(m[1]) }) },
  { name: 'friends', test: /^\/friends\/?$/, load: VIEW_LOADERS.home, params: () => ({ mode: 'friends' }) },
  { name: 'messages', test: /^\/messages\/?$/, load: VIEW_LOADERS.messages, params: () => ({}) },
  { name: 'post', test: /^\/post\/([^/]+)\/?$/, load: VIEW_LOADERS.post, params: (m) => ({ postId: Number(m[1]) }) },
  { name: 'profile', test: /^\/u\/([^/]+)\/?$/, load: VIEW_LOADERS.profile, params: (m) => ({ code: decodeURIComponent(m[1]) }) },
  { name: 'settings', test: /^\/settings\/?$/, load: VIEW_LOADERS.profile, params: () => ({ mode: 'settings' }) },
  { name: 'admin', test: /^\/admin(?:\/([^/]+))?\/?$/, load: VIEW_LOADERS.admin, params: (m) => ({ tab: m[1] || 'overview' }) }
];

const NAV_KEYS = { friends: 'friends', messages: 'messages', settings: 'settings', admin: 'admin' };
const CRUMB_LABELS = { friends: '好友', messages: '消息', post: '帖子详情', settings: '个人设置', admin: '开发者后台' };

let currentView = null;
let renderToken = 0;
let customRouteHandler = null;
let activeViewTransition = null;

/** 注册外部主题壳接管路由的处理器（返回 false 时回落到经典视图） */
export function setCustomRouteHandler(handler) {
  customRouteHandler = typeof handler === 'function' ? handler : null;
}

/** 手动销毁当前经典视图，供切换壳层时清理定时器与进行中的 View Transition */
export function clearActiveView() {
  renderToken += 1;
  if (activeViewTransition && typeof activeViewTransition.skipTransition === 'function') {
    try { activeViewTransition.skipTransition(); } catch {}
  }
  activeViewTransition = null;
  teardownView();
}

/** 解析路径 → { name, params, load, found } */
export function resolveRoute(pathname) {
  const path = pathname || '/';
  for (let i = 0; i < ROUTES.length; i += 1) {
    const def = ROUTES[i];
    const matched = def.test.exec(path);
    if (matched) return { name: def.name, params: def.params(matched), load: def.load, found: true };
  }
  return { name: 'home', params: { mode: 'home' }, load: VIEW_LOADERS.home, found: false };
}

function isDeveloper() {
  return Boolean(store.user && store.user.role === 'developer');
}

function prefersReducedMotion() {
  return Boolean(window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches);
}

function boardName(boardId) {
  const id = Number(boardId);
  const all = (store.boards.main || []).concat(store.boards.custom || []);
  const found = all.find((board) => Number(board.id) === id);
  return found ? found.name : '版块';
}

/** 面包屑数据 */
export function crumbsFor(route) {
  const home = { label: '主页', href: '/' };
  if (!route || route.name === 'home') return [{ label: '主页' }];
  if (route.name === 'board') return [home, { label: boardName(route.params.boardId) }];
  if (route.name === 'profile') return [home, { label: '个人主页 ' + route.params.code }];
  return [home, { label: CRUMB_LABELS[route.name] || '主页' }];
}

/** 左侧导航高亮 key */
export function activeKeyFor(route) {
  if (!route) return 'home';
  if (route.name === 'board') return 'board-' + route.params.boardId;
  return NAV_KEYS[route.name] || 'home';
}

/* ------------------------------------------------------------------ */
/* 视图渲染                                                            */
/* ------------------------------------------------------------------ */

function showSkeleton(root) {
  clear(root);
  const wrap = el('div', { class: 'skeleton fade-in', dataset: { skeleton: '1' }, 'aria-hidden': 'true', 'aria-busy': 'true' });
  for (let i = 0; i < 5; i += 1) wrap.appendChild(el('div', { class: 'skeleton-line' }));
  wrap.appendChild(el('div', { class: 'skeleton-avatar mt-4' }));
  root.appendChild(wrap);
}

function sweepSkeleton(root) {
  const leftovers = root.querySelectorAll('[data-skeleton]');
  Array.prototype.forEach.call(leftovers, (node) => node.remove());
}

function renderErrorState(root, error) {
  clear(root);
  root.appendChild(el('div', { class: 'card' }, [
    el('div', { class: 'card-body' }, [
      el('div', { class: 'empty-state' }, [
        el('div', { class: 'empty-icon' }, '⚠'),
        el('div', { class: 'empty-text' }, (error && error.message) || '页面加载失败，请稍后重试'),
        el('button', { class: 'btn btn-primary mt-4', type: 'button', onClick: () => renderRoute() }, '重新加载')
      ])
    ])
  ]));
}

function teardownView() {
  const view = currentView;
  currentView = null;
  if (view && typeof view.destroy === 'function') {
    try {
      view.destroy();
    } catch (error) {
      console.error('[router] 视图销毁异常:', error);
    }
  }
}

/** View Transitions 优先，不支持或用户要求减少动效时降级为 CSS 过渡 */
async function switchView(paint) {
  if (typeof document.startViewTransition === 'function' && !prefersReducedMotion()) {
    try {
      const transition = document.startViewTransition(() => paint());
      activeViewTransition = transition;
      if (transition.ready && typeof transition.ready.catch === 'function') transition.ready.catch(() => {});
      if (transition.finished && typeof transition.finished.catch === 'function') {
        transition.finished.catch(() => {}).finally(() => {
          if (activeViewTransition === transition) activeViewTransition = null;
        });
      }
      await Promise.resolve(transition.updateCallbackDone).catch(() => {});
      return;
    } catch (error) {
      activeViewTransition = null;
      console.warn('[router] View Transition 不可用，降级为 CSS 过渡:', error);
    }
  }
  const html = document.documentElement;
  html.classList.add('view-transition-active');
  try {
    await paint();
  } finally {
    setTimeout(() => html.classList.remove('view-transition-active'), 420);
  }
}

/** 渲染当前地址对应的视图 */
export async function renderRoute({ fromPopstate = false } = {}) {
  const token = (renderToken += 1);
  if (customRouteHandler) {
    teardownView();
    const handled = await customRouteHandler(window.location.pathname, window.location.search, { fromPopstate });
    if (handled !== false) return;
    if (token !== renderToken) return;
  }
  let resolved = resolveRoute(window.location.pathname);

  if (resolved.name === 'admin' && !isDeveloper()) {
    toastError('开发者后台仅开发者团队可访问');
    window.history.replaceState({}, '', '/');
    resolved = resolveRoute('/');
  }

  store.route = { name: resolved.name, params: resolved.params };
  const navbar = await import('../components/navbar.js');
  if (token !== renderToken) return;
  navbar.setActiveNav(activeKeyFor(store.route));
  navbar.updateBreadcrumb(crumbsFor(store.route));

  const root = qs('#view-root');
  if (!root) return;

  const paint = async () => {
    if (token !== renderToken) return;
    teardownView();
    showSkeleton(root);
    let viewModule = null;
    try {
      viewModule = await resolved.load();
      if (token !== renderToken) return;
      await viewModule.render(root, resolved.params);
    } catch (error) {
      console.error('[router] 视图渲染失败:', error);
      renderErrorState(root, error);
    }
    if (token !== renderToken) return;
    sweepSkeleton(root);
    currentView = viewModule;
  };

  await switchView(paint);
  if (typeof window.scrollTo === 'function') {
    window.scrollTo({ top: 0, behavior: prefersReducedMotion() ? 'auto' : 'smooth' });
  }
}

/* ------------------------------------------------------------------ */
/* 跳转                                                                */
/* ------------------------------------------------------------------ */

const TOP_LEVEL_ROUTES = new Set(['home', 'board', 'friends', 'messages', 'settings', 'admin']);

export function navigate(path, { replace = false } = {}) {
  const target = typeof path === 'string' && path ? path : '/';
  const current = window.location.pathname + window.location.search;
  if (target !== current) {
    const curPath = window.location.pathname || '/';
    const targetPath = target.split('?')[0] || '/';
    const curRoute = resolveRoute(curPath);
    const nextRoute = resolveRoute(targetPath);
    // 同一路由的查询参数筛选变化，或一级导航平级切换时使用 replaceState，避免移动端返回栈无限堆积
    const shouldReplace = Boolean(
      replace
      || targetPath === curPath
      || (TOP_LEVEL_ROUTES.has(curRoute.name) && TOP_LEVEL_ROUTES.has(nextRoute.name))
    );
    if (shouldReplace) window.history.replaceState({}, '', target);
    else window.history.pushState({}, '', target);
  }
  return renderRoute();
}

export function goHome() {
  return navigate('/');
}

export function goToBoard(id) {
  const boardId = Number(id);
  if (!Number.isFinite(boardId) || boardId <= 0) return goHome();
  return navigate('/board/' + boardId);
}

export function goToProfile(code) {
  if (code) return navigate('/u/' + encodeURIComponent(String(code)));
  if (store.user && store.user.code) return navigate('/u/' + store.user.code);
  openLoginModal();
  return Promise.resolve();
}
