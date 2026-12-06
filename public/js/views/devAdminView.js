/**
 * public/js/views/devAdminView.js
 * 开发者后台：多标签面板，聚合编号准入、用户管控、昵称审核、版块 / 公告审批、
 * 开发者信箱、分区管理员与特殊字体授权。
 *
 * 仅 developer 可访问，其他角色渲染无权限提示（guardDeveloper）。
 */
import { clear } from '../utils/dom.js';
import { node, apiGet, reportError, skeletonCards, emptyState, actionButton } from './common.js';
import { guardDeveloper, panelCard, showSkeleton, showPanelError } from './adminShared.js';
import { renderAvatar, renderIdentity } from '../components/badgeRenderer.js';
import { buildAccessPanel } from './adminAccessPanel.js';
import { buildUserPanel } from './adminUserPanel.js';
import { buildNicknamePanel } from './adminNicknamePanel.js';
import { buildBoardsPanel, buildAnnouncementsPanel } from './adminAuditPanel.js';
import { buildMailboxPanel } from './adminMailboxPanel.js';
import { buildGrantPanel } from './adminGrantPanel.js';
import { buildModerationPanel } from './adminModerationPanel.js';
import { applyAdminTodoBadge } from '../components/navbar.js';

const TABS = [
  { key: 'overview', label: '总览' },
  { key: 'access', label: '编号 / 邀请码 / 内测' },
  { key: 'users', label: '用户管控' },
  { key: 'nicknames', label: '昵称审核' },
  { key: 'boards', label: '版块审批' },
  { key: 'announcements', label: '公告审批' },
  { key: 'mailbox', label: '开发者信箱' },
  { key: 'grants', label: '管理员 / 字体授权' },
  { key: 'moderation', label: 'AI 审核' }
];

/** 需要显示待办数量徽标的 tab → overview 字段 */
const TAB_BADGE_FIELDS = {
  nicknames: 'pendingNicknames',
  boards: 'pendingBoards',
  announcements: 'pendingAnnouncements',
  mailbox: 'unreadMailbox',
  moderation: 'pendingModeration'
};

const BUILDERS = {
  overview: buildOverviewPanel,
  access: buildAccessPanel,
  users: buildUserPanel,
  nicknames: buildNicknamePanel,
  boards: buildBoardsPanel,
  announcements: buildAnnouncementsPanel,
  mailbox: buildMailboxPanel,
  grants: buildGrantPanel,
  moderation: buildModerationPanel
};

/** 标签页标题与徽标节点缓存：供各子面板实时校准待办计数 */
const tabLabelSpans = {};
let activeTabBadges = {};
const activeBadgeCounts = {
  nicknames: 0,
  boards: 0,
  announcements: 0,
  mailbox: 0,
  moderation: 0
};
let activeRefreshTabBadges = null;
let badgeEventsBound = false;

function normalizeCount(count) {
  const value = Number(count);
  return Number.isFinite(value) && value > 0 ? Math.trunc(value) : 0;
}

function paintTabBadgeNode(badge, count) {
  if (!badge) return;
  const value = normalizeCount(count);
  badge.textContent = value > 0 ? String(value) : '';
  badge.hidden = value <= 0;
}

function syncSidebarTodoBadgeFromCounts() {
  const total = Object.keys(TAB_BADGE_FIELDS).reduce(
    (sum, key) => sum + normalizeCount(activeBadgeCounts[key]),
    0
  );
  applyAdminTodoBadge(total);
}

/** 外部回填标签页计数：带红点徽标的标签更新徽标并同步总待办；其余标签回退标题后缀 */
export function setTabCount(key, count) {
  const value = normalizeCount(count);
  if (Object.prototype.hasOwnProperty.call(TAB_BADGE_FIELDS, key)) {
    activeBadgeCounts[key] = value;
    paintTabBadgeNode(activeTabBadges[key], value);
    syncSidebarTodoBadgeFromCounts();
    return;
  }
  const span = tabLabelSpans[key];
  if (!span) return;
  const def = TABS.find((tab) => tab.key === key);
  const label = def ? def.label : key;
  span.textContent = value > 0 ? label + ' (' + value + ')' : label;
}

let activeTab = 'overview';
/** 共享中的 overview 请求：徽标与总览面板复用同一次请求，避免并发重复拉取 */
let overviewInFlight = null;

/** 把 overview 的待办字段求和后回填侧栏与 V5 顶栏「开发者后台」徽标 */
function syncSidebarTodoBadge(overview) {
  if (!overview) return;
  for (const [tabKey, field] of Object.entries(TAB_BADGE_FIELDS)) {
    activeBadgeCounts[tabKey] = normalizeCount(overview[field]);
  }
  syncSidebarTodoBadgeFromCounts();
}

function handleAdminTodoEvent(event) {
  const detail = (event && event.detail) || {};
  if (detail.tab && detail.count !== undefined) {
    setTabCount(detail.tab, detail.count);
  }
  if (!detail.syncOnly && typeof activeRefreshTabBadges === 'function') {
    void activeRefreshTabBadges();
  }
}

function handleMailboxChangedEvent() {
  if (typeof activeRefreshTabBadges === 'function') {
    void activeRefreshTabBadges();
  }
}

function bindAdminBadgeEvents() {
  if (badgeEventsBound || typeof window === 'undefined' || typeof window.addEventListener !== 'function') return;
  badgeEventsBound = true;
  window.addEventListener('aif:admin-todo-changed', handleAdminTodoEvent);
  window.addEventListener('aif:mailbox-changed', handleMailboxChangedEvent);
}

function unbindAdminBadgeEvents() {
  if (!badgeEventsBound || typeof window === 'undefined' || typeof window.removeEventListener !== 'function') return;
  badgeEventsBound = false;
  window.removeEventListener('aif:admin-todo-changed', handleAdminTodoEvent);
  window.removeEventListener('aif:mailbox-changed', handleMailboxChangedEvent);
}

async function fetchOverview() {
  if (!overviewInFlight) {
    overviewInFlight = apiGet('/api/admin/overview')
      .then((data) => {
        // 直达 /admin 时侧栏不再自己拉 overview，这里把同一份数据回填给侧栏/顶栏徽标
        syncSidebarTodoBadge(data);
        return data;
      })
      .finally(() => {
        overviewInFlight = null;
      });
  }
  return overviewInFlight;
}

export function destroy() {
  stopOnlinePolling();
  unbindAdminBadgeEvents();
  activeTabBadges = {};
  activeRefreshTabBadges = null;
  activeTab = 'overview';
}

export async function render(container, params = {}) {
  clear(container);
  if (!guardDeveloper(container)) return;

  const requested = params.tab && TABS.some((tab) => tab.key === params.tab) ? params.tab : activeTab;
  activeTab = requested;

  const page = node('div', { class: 'fade-in' });
  container.appendChild(page);

  const tabs = node('div', { class: 'admin-tabs' });
  const panelSlot = node('div', { class: 'mt-2' });
  const tabBadges = {};
  activeTabBadges = tabBadges;

  // 拉取 overview 刷新 tab 待办数字；接口失败静默（不显示数字，不影响页面）
  async function refreshTabBadges() {
    let overview = null;
    try {
      overview = await fetchOverview();
    } catch (error) {
      overview = null;
    }
    if (!overview) return;
    for (const [tabKey, field] of Object.entries(TAB_BADGE_FIELDS)) {
      const badge = tabBadges[tabKey];
      const count = normalizeCount(overview[field]);
      activeBadgeCounts[tabKey] = count;
      paintTabBadgeNode(badge, count);
    }
  }
  activeRefreshTabBadges = refreshTabBadges;
  bindAdminBadgeEvents();

  const refreshButton = actionButton('刷新当前面板', {
    variant: 'ghost',
    onClick: () => {
      refreshTabBadges();
      switchPanel(panelSlot, activeTab);
    }
  });

  page.appendChild(node('section', { class: 'card' }, [
    node('div', { class: 'card-header' }, [
      node('div', {}, [
        node('div', { class: 'card-title' }, '开发者后台'),
        node('div', { class: 'card-sub text-muted' }, '编号准入、用户管控、内容审批与权限授予')
      ]),
      node('div', { class: 'action-group' }, [
        node('span', { class: 'badge badge-role badge-developer' }, '仅开发者可见'),
        refreshButton
      ])
    ])
  ]));
  page.appendChild(tabs);
  page.appendChild(panelSlot);

  const buttons = [];
  for (const tab of TABS) {
    const labelSpan = node('span', null, tab.label);
    tabLabelSpans[tab.key] = labelSpan;
    const button = node('button', {
      class: tab.key === requested ? 'admin-tab is-active' : 'admin-tab',
      type: 'button',
      'aria-label': `切换到「${tab.label}」`
    }, [labelSpan]);
    button.dataset.tab = tab.key;
    const badgeField = TAB_BADGE_FIELDS[tab.key];
    if (badgeField) {
      const badge = node('span', {
        class: 'side-nav-count',
        'aria-label': `${tab.label}待办数量`
      });
      badge.hidden = true;
      badge.style.marginLeft = '6px';
      button.appendChild(badge);
      tabBadges[tab.key] = badge;
    }
    button.addEventListener('click', () => {
      if (activeTab === tab.key) return;
      activeTab = tab.key;
      for (const child of buttons) {
        child.classList.toggle('is-active', child.dataset.tab === tab.key);
      }
      void refreshTabBadges();
      switchPanel(panelSlot, tab.key);
    });
    buttons.push(button);
    tabs.appendChild(button);
  }

  refreshTabBadges();
  await switchPanel(panelSlot, requested);
}

/** 切换面板：清空 → 骨架屏 → 构建目标面板 */
async function switchPanel(slot, key) {
  stopOnlinePolling();
  clear(slot);
  showSkeleton(slot, 2);
  try {
    const builder = BUILDERS[key] || BUILDERS.overview;
    const panel = await builder();
    clear(slot);
    slot.appendChild(panel);
  } catch (error) {
    showPanelError(slot, '后台面板加载失败', error);
  }
}

/* ------------------------------ 当前在线 ------------------------------ */

const ONLINE_POLL_INTERVAL = 60000;
const ONLINE_WINDOW_MINUTES = 5;
const ONLINE_LIMIT = 50;
/** 卡片里最多展示的头像数，超出显示「还有 N 人」 */
const ONLINE_PREVIEW = 12;

let onlineTimer = null;
let onlineRefresh = null;

/** 离开总览时停止 60s 轮询 */
function stopOnlinePolling() {
  if (onlineTimer) {
    clearInterval(onlineTimer);
    onlineTimer = null;
  }
  onlineRefresh = null;
}

/** 单条在线用户卡：头像 + 身份 + 灰色小字「x 分钟前活跃」 */
function buildOnlineUserCard(user) {
  const seconds = Number(user && user.online_seconds) || 0;
  const minutes = Math.max(0, Math.floor(seconds / 60));
  const agoText = minutes <= 0 ? '刚刚活跃' : minutes + ' 分钟前活跃';
  return node('div', { class: 'card' }, [
    node('div', { class: 'card-body flex gap-2' }, [
      renderAvatar(user, 'sm'),
      node('div', {}, [
        node('div', { class: 'flex flex-wrap gap-1' }, [renderIdentity(user)]),
        node('div', { class: 'text-muted' }, agoText)
      ])
    ])
  ]);
}

/** 「当前在线」卡片：进后台立即拉一次，之后 60s 轮询（页面隐藏时跳过，失败静默） */
function buildOnlineCard() {
  const card = node('section', { class: 'card mt-2' });
  const countLabel = node('span', { class: 'text-muted' }, '— / — 人在线');
  card.appendChild(node('div', { class: 'card-header' }, [
    node('div', {}, [
      node('div', { class: 'card-title' }, '当前在线'),
      node('div', { class: 'card-sub text-muted' }, '最近 ' + ONLINE_WINDOW_MINUTES + ' 分钟内有过活跃的用户')
    ]),
    countLabel
  ]));
  const body = node('div', { class: 'card-body' });
  card.appendChild(body);

  async function load() {
    if (document.visibilityState && document.visibilityState !== 'visible') return;
    try {
      const data = await apiGet('/api/admin/online-users?window=' + ONLINE_WINDOW_MINUTES + '&limit=' + ONLINE_LIMIT);
      const items = (data && data.items) || [];
      const onlineCount = Number(data && data.onlineCount) || 0;
      const totalUsers = Number(data && data.totalUsers) || 0;
      countLabel.textContent = onlineCount + ' / ' + totalUsers + ' 人在线';
      clear(body);
      if (!items.length) {
        body.appendChild(emptyState('最近 ' + ONLINE_WINDOW_MINUTES + ' 分钟没有活跃用户'));
        return;
      }
      const grid = node('div', { class: 'flex flex-wrap gap-2' });
      items.slice(0, ONLINE_PREVIEW).forEach((user) => grid.appendChild(buildOnlineUserCard(user)));
      body.appendChild(grid);
      const rest = Math.max(0, onlineCount - ONLINE_PREVIEW);
      if (rest > 0) body.appendChild(node('div', { class: 'text-muted mt-2' }, '还有 ' + rest + ' 人'));
    } catch (error) {
      /* 失败静默：保留上一次的内容 */
    }
  }

  onlineRefresh = load;
  load();
  if (!onlineTimer) {
    onlineTimer = setInterval(() => {
      if (onlineRefresh) onlineRefresh();
    }, ONLINE_POLL_INTERVAL);
    if (onlineTimer && typeof onlineTimer.unref === 'function') onlineTimer.unref();
  }
  return card;
}

/* ------------------------------ 总览面板 ------------------------------ */

async function buildOverviewPanel() {
  const { card, body } = panelCard('后台总览', '全站用户、内容与待办事项实时统计');
  const gridSlot = node('div', { class: 'admin-grid' }, skeletonCards(1));
  const betaLine = node('div', { class: 'text-muted mt-2' }, '内测模式状态读取中…');
  body.appendChild(gridSlot);
  body.appendChild(betaLine);

  try {
    const data = await fetchOverview();
    clear(gridSlot);
    const stats = [
      ['用户总数', data.users],
      ['成员', data.members],
      ['管理员', data.admins],
      ['开发者', data.developers],
      ['冻结账号', data.frozen],
      ['版块数', data.boards],
      ['帖子数', data.posts],
      ['待审版块', data.pendingBoards],
      ['待审公告', data.pendingAnnouncements],
      ['待审昵称', data.pendingNicknames],
      ['未读信箱', data.unreadMailbox],
      ['待审 AI 拦截', data.pendingModeration]
    ];
    for (const [label, value] of stats) {
      gridSlot.appendChild(node('div', { class: 'stat-card' }, [
        node('div', { class: 'stat-value' }, String(Number(value) || 0)),
        node('div', { class: 'stat-label' }, label)
      ]));
    }
    betaLine.textContent = data.beta_mode
      ? '内测模式：已开启（注册需要专属邀请码）'
      : '内测模式：已关闭（开放注册）';
    body.appendChild(buildOnlineCard());
  } catch (error) {
    clear(gridSlot);
    gridSlot.appendChild(emptyState('总览数据加载失败'));
    reportError(error, '总览数据加载失败');
  }
  return card;
}
