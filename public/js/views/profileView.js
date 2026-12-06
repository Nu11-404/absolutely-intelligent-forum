/**
 * public/js/views/profileView.js
 * 用户主页（参考 Discourse 成员页 / Flarum 个人页）：
 * 封面横幅 + 96px 大头像 + 身份/头衔/统计胶囊 + 关注/私信/设置入口；
 * 标签页「概览 / 动态 / 帖子 / 关注 / 粉丝」本地切换（不整页刷新）；
 * 概览 = 经验进度 + 最近 5 条动态 + 加入的群组；封面下方显示加入时间与最近活跃。
 * mode = 'settings' 时转交 profileSettings.js 渲染个人设置。
 */
import { store, navigate, openLoginModal } from '../app.js';
import { clear, compactNumber, formatDate } from '../utils/dom.js';
import { toastSuccess } from '../components/toast.js';
import { openDmModal } from '../components/dmModal.js';
import { renderAvatar, renderIdentity } from '../components/badgeRenderer.js';
import { renderTimeline } from './profileLists.js';
import { renderMomentsPanel } from './profileMoments.js';
import { renderSettings } from './profileSettings.js';
import { openLightbox, openMomentComposer } from './momentComposer.js';
import {
  node, apiGet, apiPost, apiDel, reportError, expBar, safeMediaUrl, richText,
  timeText, skeletonCards, emptyState, actionButton, buildUserCard
} from './common.js';

const TABS = [
  { key: 'overview', label: '概览' },
  { key: 'moments', label: '动态' },
  { key: 'posts', label: '帖子' },
  { key: 'following', label: '关注' },
  { key: 'followers', label: '粉丝' }
];

const state = {
  code: '',
  user: null,
  stats: {},
  isSelf: false,
  activeTab: 'overview',
  cleanups: [],
  container: null,
  tabSlot: null,
  panelSlot: null,
  tabToken: 0
};

function visibleTabs(isSelf) {
  return isSelf ? TABS : TABS.filter((item) => item.key !== 'following' && item.key !== 'followers');
}

function resolveInitialTab(params, isSelf) {
  let raw = params && params.tab ? String(params.tab).trim() : '';
  if (!raw) {
    try {
      raw = String(new URLSearchParams(window.location.search).get('tab') || '').trim();
    } catch (error) {
      raw = '';
    }
  }
  const allowed = visibleTabs(isSelf).map((item) => item.key);
  return allowed.includes(raw) ? raw : 'overview';
}

/** 视图销毁：移除滚动视差监听等副作用 */
export function destroy() {
  for (const cleanup of state.cleanups) {
    try { cleanup(); } catch (error) { /* 单个清理失败不影响其余 */ }
  }
  state.cleanups = [];
  state.tabToken += 1;
  state.tabSlot = null;
  state.panelSlot = null;
  state.container = null;
}

export async function render(container, params = {}) {
  destroy();
  state.container = container;

  if (params.mode === 'settings') {
    await renderSettings(container, params);
    return;
  }

  state.activeTab = 'overview';
  const code = params.code || (store.user && store.user.code) || '';
  state.code = code;
  clear(container);

  const page = node('div', { class: 'fade-in' });
  container.appendChild(page);

  if (!code) {
    page.appendChild(emptyState('未找到该用户', {
      action: actionButton('返回主页', { variant: 'primary', onClick: () => navigate('/') })
    }));
    return;
  }

  const heroSlot = node('div');
  const tabSlot = node('div');
  const panelSlot = node('div', { class: 'mt-2' });
  state.panelSlot = panelSlot;
  page.appendChild(heroSlot);
  page.appendChild(tabSlot);
  page.appendChild(panelSlot);
  heroSlot.appendChild(skeletonCards(2));
  panelSlot.appendChild(skeletonCards(2));

  try {
    const data = await apiGet(`/api/users/${encodeURIComponent(code)}`);
    const user = data && data.user;
    if (!user) throw new Error('用户不存在');
    state.user = user;
    state.stats = (data && data.stats) || {};
    state.isSelf = Boolean(state.stats.isSelf || (store.user && store.user.id === user.id));
    state.activeTab = resolveInitialTab(params, state.isSelf);
    state.tabSlot = tabSlot;
    clear(heroSlot);
    heroSlot.appendChild(buildHero(user, state.stats, state.isSelf));
    buildTabs(tabSlot);
    await switchTab(state.activeTab);
  } catch (error) {
    clear(heroSlot);
    clear(panelSlot);
    heroSlot.appendChild(emptyState('用户不存在或主页加载失败', {
      action: actionButton('返回主页', { variant: 'primary', onClick: () => navigate('/') })
    }));
    reportError(error, '主页加载失败');
  }
}

/* ------------------------------ 封面 / 身份区 ------------------------------ */

/** 封面横幅：视差背景 + 96px 大头像 + 身份头衔 + 统计胶囊 + 右上操作按钮 */
function buildHero(user, stats, isSelf) {
  const hero = node('section', { class: 'profile-hero fade-in' });
  const bg = node('div', { class: 'profile-bg' });
  const bgUrl = safeMediaUrl(user.bg_image_url);
  bg.style.backgroundImage = bgUrl
    ? `linear-gradient(180deg, rgba(91, 82, 232, 0.35), var(--c-surface)), url("${bgUrl}")`
    : 'linear-gradient(135deg, var(--c-primary-soft), var(--c-surface))';
  bg.style.backgroundSize = 'cover';
  bg.style.backgroundPosition = 'center';
  bg.style.willChange = 'transform';
  hero.appendChild(bg);
  attachParallax(bg);

  const identity = node('div', { class: 'flex flex-wrap gap-1' }, [
    renderIdentity(user, { showCode: true })
  ]);
  const info = node('div', { class: 'spacer', style: 'min-width:220px' }, [identity]);
  if (user.welcome_text) {
    info.appendChild(node('div', {
      class: 'nickname profile-welcome-quote mt-2',
      style: 'font-size:var(--fs-md);line-height:1.6;white-space:pre-wrap;overflow-wrap:anywhere'
    }, String(user.welcome_text)));
  }
  if (user.bio) {
    info.appendChild(node('div', {
      class: 'text-muted mt-2',
      style: 'line-height:1.6;white-space:pre-wrap;overflow-wrap:anywhere'
    }, String(user.bio)));
  }
  info.appendChild(buildStatsCapsules(stats, isSelf));

  const row = node('div', { class: 'flex flex-wrap gap-2' }, [
    renderAvatar(user, 96),
    info,
    buildHeroActions(stats, isSelf, user)
  ]);
  row.style.alignItems = 'flex-start';

  const head = node('div', { class: 'profile-head' }, [row]);
  const meta = buildMetaLine(user);
  if (meta) head.appendChild(meta);
  hero.appendChild(head);
  return hero;
}

/** 统计胶囊：帖子 / 粉丝 / 关注 / 好友 */
function buildStatsCapsules(stats, isSelf) {
  const items = [
    {
      label: '帖子',
      value: stats.postCount,
      title: '查看发布的帖子',
      onClick: () => selectTab('posts')
    },
    {
      label: '粉丝',
      value: stats.followerCount,
      title: isSelf ? '查看我的粉丝' : '',
      onClick: isSelf ? () => selectTab('followers') : null
    },
    {
      label: '关注',
      value: stats.followingCount,
      title: isSelf ? '查看我的关注' : '',
      onClick: isSelf ? () => selectTab('following') : null
    },
    {
      label: '好友',
      value: stats.friendCount,
      title: isSelf ? '前往好友页' : '',
      onClick: isSelf ? () => navigate('/friends') : null
    }
  ];
  const row = node('div', { class: 'flex flex-wrap gap-1 mt-2' });
  for (const item of items) {
    const text = `${item.label} ${compactNumber(Number(item.value) || 0)}`;
    if (typeof item.onClick === 'function') {
      const button = node('button', {
        class: 'chip',
        type: 'button',
        title: item.title || item.label,
        'aria-label': item.title || item.label
      }, text);
      button.addEventListener('click', item.onClick);
      row.appendChild(button);
    } else {
      row.appendChild(node('span', { class: 'chip', style: 'cursor:default' }, text));
    }
  }
  return row;
}

/** 封面下方：加入时间 / 最近活跃（presence 有数据时才显示） */
function buildMetaLine(user) {
  const parts = [];
  if (user.created_at) parts.push(`加入于 ${formatDate(user.created_at)}`);
  if (user.presence) parts.push('最近活跃：刚刚活跃');
  if (!parts.length) return null;
  return node('div', { class: 'flex flex-wrap gap-2 mt-2' },
    parts.map((text) => node('span', { class: 'text-muted' }, text)));
}

/** 右上角操作：本人 → 编辑资料/设置；他人 → 关注 + 私信 */
function buildHeroActions(stats, isSelf, user = null) {
  const group = node('div', { class: 'flex flex-wrap gap-1' });
  group.style.alignSelf = 'flex-start';
  if (isSelf) {
    group.appendChild(actionButton('编辑资料 / 设置', {
      variant: 'soft',
      onClick: () => navigate('/settings')
    }));
    return group;
  }
  const followButton = node('button', { class: 'btn btn-primary', type: 'button' },
    stats.isFollowing ? '已关注' : '关注');
  applyFollowStyle(followButton, Boolean(stats.isFollowing));
  followButton.addEventListener('click', () => toggleFollow(followButton));
  group.appendChild(followButton);
  group.appendChild(actionButton('私信', {
    variant: 'ghost',
    onClick: () => {
      if (!store.user) {
        openLoginModal();
        return;
      }
      openDmModal({ user });
    }
  }));
  if (stats.isFriend) group.appendChild(node('span', { class: 'badge badge-custom' }, '互关好友'));
  return group;
}

/** 背景视差：滚动时轻微位移，配合渐变遮罩形成层次感 */
function attachParallax(element) {
  let frame = 0;
  const update = () => {
    frame = 0;
    const scrollTop = window.scrollY || document.documentElement.scrollTop || 0;
    const offset = Math.min(160, Math.round(scrollTop * 0.28));
    element.style.transform = `translate3d(0, ${offset}px, 0) scale(1.06)`;
  };
  const onScroll = () => {
    if (frame) return;
    frame = requestAnimationFrame(update);
  };
  window.addEventListener('scroll', onScroll, { passive: true });
  state.cleanups.push(() => {
    window.removeEventListener('scroll', onScroll);
    if (frame) cancelAnimationFrame(frame);
  });
  update();
}

function applyFollowStyle(button, following) {
  button.textContent = following ? '已关注' : '关注';
  button.className = following ? 'btn btn-soft' : 'btn btn-primary';
}

/** 关注 / 取关：先乐观更新，失败回滚 */
async function toggleFollow(button) {
  if (!store.user) {
    openLoginModal();
    return;
  }
  const before = Boolean(state.stats.isFollowing);
  const next = !before;
  state.stats.isFollowing = next;
  applyFollowStyle(button, next);
  button.disabled = true;
  try {
    const data = next
      ? await apiPost(`/api/users/${encodeURIComponent(state.user.code)}/follow`)
      : await apiDel(`/api/users/${encodeURIComponent(state.user.code)}/follow`);
    state.stats.isFollowing = Boolean(data && data.following);
    state.stats.isFriend = Boolean(data && data.isFriend);
    applyFollowStyle(button, state.stats.isFollowing);
    if (state.stats.isFollowing) toastSuccess(state.stats.isFriend ? '你们已成为好友' : '已关注');
    else toastSuccess('已取消关注');
  } catch (error) {
    state.stats.isFollowing = before;
    applyFollowStyle(button, before);
    reportError(error, '关注操作失败');
  } finally {
    button.disabled = false;
  }
}

/* ------------------------------ 标签页 ------------------------------ */

/** 标签页：概览 / 动态 / 帖子 / 关注 / 粉丝（.chip 组，本地切换不刷新） */
function buildTabs(slot) {
  clear(slot);
  const tabs = node('div', { class: 'flex flex-wrap gap-1 mt-2' });
  for (const item of visibleTabs(state.isSelf)) {
    const tab = node('button', {
      class: item.key === state.activeTab ? 'chip is-active' : 'chip',
      type: 'button',
      'aria-label': `切换到「${item.label}」`
    }, item.label);
    tab.dataset.tab = item.key;
    tab.addEventListener('click', () => selectTab(item.key));
    tabs.appendChild(tab);
  }
  slot.appendChild(tabs);
}

function selectTab(key) {
  const allowed = visibleTabs(state.isSelf).some((item) => item.key === key);
  if (!allowed || state.activeTab === key) return;
  state.activeTab = key;
  if (state.tabSlot) {
    const buttons = state.tabSlot.querySelectorAll('[data-tab]');
    Array.prototype.forEach.call(buttons, (btn) => {
      if (btn.dataset.tab === key) btn.classList.add('is-active');
      else btn.classList.remove('is-active');
    });
  }
  try {
    const base = window.location.pathname;
    const nextUrl = key === 'overview' ? base : `${base}?tab=${encodeURIComponent(key)}`;
    window.history.replaceState({}, '', nextUrl);
  } catch (error) {
    /* 历史记录 API 不可用时忽略 */
  }
  void switchTab(key);
}

async function switchTab(key) {
  const slot = state.panelSlot;
  if (!slot) return;
  const token = (state.tabToken += 1);
  if (key === 'overview') {
    await renderOverview(slot, token);
    return;
  }
  if (key === 'moments') {
    await renderMomentsPanel(slot, { user: state.user, isSelf: state.isSelf });
    return;
  }
  if (key === 'posts') {
    await renderTimeline(slot, state.user.code);
    return;
  }
  await renderFollowGrid(slot, key);
}

/* ------------------------------ 概览 ------------------------------ */

async function renderOverview(slot, token = (state.tabToken += 1)) {
  clear(slot);
  slot.appendChild(skeletonCards(2));
  const wrap = node('div', { class: 'post-list' });
  wrap.appendChild(buildExpCard());
  wrap.appendChild(await buildMomentsCard());
  if (token !== state.tabToken || !state.panelSlot) return;
  const groups = buildGroupsCard();
  if (groups) wrap.appendChild(groups);
  clear(slot);
  slot.appendChild(wrap);
}

/** 经验进度卡 */
function buildExpCard() {
  const card = node('section', { class: 'card' });
  card.appendChild(node('div', { class: 'card-header' }, [
    node('div', { class: 'card-title' }, '经验进度')
  ]));
  const body = node('div', { class: 'card-body' });
  body.appendChild(expBar(state.user.progress));
  card.appendChild(body);
  return card;
}

/** 最近 5 条空间动态（媒体复用 profileMoments 的灯箱 openLightbox） */
async function buildMomentsCard() {
  const card = node('section', { class: 'card' });
  const headerActions = node('div', { class: 'action-group' });
  if (state.isSelf) {
    const composeBtn = node('button', {
      class: 'btn btn-primary btn-sm',
      type: 'button',
      'aria-label': '发布空间动态'
    }, '＋ 发布动态');
    composeBtn.addEventListener('click', () => {
      openMomentComposer(() => {
        if (state.activeTab === 'overview' && state.panelSlot) {
          void renderOverview(state.panelSlot);
        }
      });
    });
    headerActions.appendChild(composeBtn);
  }
  const viewAllBtn = node('button', {
    class: 'btn btn-ghost btn-sm',
    type: 'button',
    'aria-label': '查看全部空间动态'
  }, '查看全部 →');
  viewAllBtn.addEventListener('click', () => selectTab('moments'));
  headerActions.appendChild(viewAllBtn);

  card.appendChild(node('div', { class: 'card-header' }, [
    node('div', { class: 'spacer' }, [
      node('div', { class: 'card-title' }, '最近动态'),
      node('div', { class: 'card-sub text-muted' }, '最近 5 条')
    ]),
    headerActions
  ]));
  const body = node('div', { class: 'card-body' });
  card.appendChild(body);
  try {
    const data = await apiGet(
      `/api/users/${encodeURIComponent(state.user.code)}/moments?page=1&pageSize=5`
    );
    const list = ((data && data.items) || []).slice(0, 5);
    if (!list.length) {
      body.appendChild(emptyState(state.isSelf ? '还没有发布动态' : 'TA 还没有发布空间动态'));
      return card;
    }
    const listEl = node('div', { class: 'post-list' });
    for (const moment of list) listEl.appendChild(buildMomentCard(moment));
    body.appendChild(listEl);
  } catch (error) {
    if (error && error.status === 401) {
      body.appendChild(emptyState('登录后可查看 TA 的空间动态'));
      return card;
    }
    body.appendChild(emptyState('动态加载失败'));
  }
  return card;
}

/** 单条动态：文字 + 九宫格照片（点击灯箱）+ 视频 + 时间 */
function buildMomentCard(moment) {
  const card = node('div', { class: 'moment-card' });
  if (moment.text_content) {
    card.appendChild(richText(moment.text_content, { className: 'comment-content' }));
  }
  let photos = moment.photos;
  if (!Array.isArray(photos) && typeof photos === 'string' && photos.trim()) {
    try {
      const parsed = JSON.parse(photos);
      photos = Array.isArray(parsed) ? parsed : [];
    } catch (error) {
      photos = [];
    }
  }
  const safePhotos = Array.isArray(photos)
    ? photos.map((raw) => safeMediaUrl(raw)).filter(Boolean)
    : [];
  if (safePhotos.length) {
    const grid = node('div', { class: 'moment-grid' });
    safePhotos.forEach((src, index) => {
      const image = node('img', { class: 'moment-photo', src, alt: '空间照片', loading: 'lazy' });
      image.addEventListener('click', () => openLightbox(safePhotos, index));
      grid.appendChild(image);
    });
    if (grid.children.length) card.appendChild(grid);
  }
  if (moment.video_url) {
    const videoSrc = safeMediaUrl(moment.video_url);
    if (videoSrc) {
      card.appendChild(node('video', {
        class: 'moment-photo',
        src: videoSrc,
        controls: true,
        preload: 'metadata',
        style: 'max-height:360px;aspect-ratio:auto;cursor:default'
      }));
    }
  }
  card.appendChild(node('div', { class: 'text-muted' }, timeText(moment.created_at)));
  return card;
}

/** 加入的群组（仅本人：/api/boards 返回的是当前登录用户的版块数据） */
function buildGroupsCard() {
  if (!state.isSelf) return null;
  const boards = store.boards || {};
  const mains = Array.isArray(boards.main) ? boards.main : [];
  const joinedIds = Array.isArray(boards.joinedIds) ? boards.joinedIds.map(Number) : [];
  const customs = (Array.isArray(boards.custom) ? boards.custom : [])
    .filter((board) => joinedIds.includes(Number(board.id)));
  const list = mains.concat(customs);
  if (!list.length) return null;
  const card = node('section', { class: 'card' });
  card.appendChild(node('div', { class: 'card-header' }, [
    node('div', { class: 'card-title' }, '加入的群组')
  ]));
  const body = node('div', { class: 'card-body' });
  const row = node('div', { class: 'flex flex-wrap gap-1' });
  for (const board of list) {
    row.appendChild(node('a', {
      class: 'chip',
      href: `/board/${board.id}`
    }, String(board.name || '未命名版块')));
  }
  body.appendChild(row);
  card.appendChild(body);
  return card;
}

/* ------------------------------ 关注 / 粉丝 ------------------------------ */

async function renderFollowGrid(slot, key) {
  clear(slot);
  if (!state.isSelf) {
    slot.appendChild(emptyState('仅本人可查看关注与粉丝列表'));
    return;
  }
  slot.appendChild(skeletonCards(1));
  try {
    const data = await apiGet(`/api/users/me/${key === 'followers' ? 'followers' : 'following'}`);
    const users = (data && data.users) || [];
    clear(slot);
    if (!users.length) {
      slot.appendChild(emptyState(key === 'followers' ? '还没有粉丝' : '还没有关注任何人'));
      return;
    }
    const grid = node('div', { class: 'flex flex-wrap gap-2' });
    for (const user of users) {
      grid.appendChild(buildUserCard(user, {
        onClick: (target) => {
          if (target && target.code) navigate(`/u/${encodeURIComponent(target.code)}`);
        }
      }));
    }
    slot.appendChild(grid);
  } catch (error) {
    clear(slot);
    slot.appendChild(emptyState('列表加载失败'));
    reportError(error, '列表加载失败');
  }
}
