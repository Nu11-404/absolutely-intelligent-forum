/**
 * public/js/views/homeView.js
 * 主页：置顶公告栏（可折叠 + 轮播）+ 帖子流；mode = home | board | friends。
 * - home   ：全站帖子流（群组入口统一在左侧导航，首页不再渲染「群组 / 版块」卡）
 * - board  ：指定版块（加入三态、加入申请、发布版块公告、成员数）
 * - friends：互关好友列表 + 按编号加好友
 */
import { store, openLoginModal } from '../app.js';
import { clear } from '../utils/dom.js';
import {
  openComposeModal, openJoinRequestsModal, openAnnouncementModal
} from '../components/modal.js';
import { toastError, toastSuccess } from '../components/toast.js';
import { createFeed } from './homeFeed.js';
import { buildFriendsSection } from './homeFriends.js';
import { loadAnnouncements, stopAnnounceTimer } from './homeAnnounce.js';
import { node, apiGet, apiPost, skeletonCards, emptyState, reportError } from './common.js';

const state = {
  mode: 'home',
  boardId: null,
  container: null,
  feed: null,
  boardInfo: null
};

/** 视图销毁：停止公告轮播并解绑引用（左侧路由切换时由 app.js 调用） */
export function destroy() {
  stopAnnounceTimer();
  state.feed = null;
  state.boardInfo = null;
  state.container = null;
}

export async function render(container, params = {}) {
  destroy();
  state.container = container;
  state.mode = params.mode === 'board' ? 'board' : params.mode === 'friends' ? 'friends' : 'home';
  state.boardId = params.boardId ? Number(params.boardId) : null;

  clear(container);
  const page = node('div', { class: 'fade-in' });
  container.appendChild(page);

  if (state.mode === 'friends') {
    page.appendChild(buildHeading('好友', '互相关注即成为好友，可随时查看彼此的动态'));
    page.appendChild(buildFriendsSection({
      onChanged: () => render(container, { mode: 'friends' })
    }));
    return;
  }

  const announceSlot = node('div');
  const reloadAnnouncements = () => loadAnnouncements(
    announceSlot,
    state.mode === 'board' ? state.boardId : null
  );
  const reloadPage = () => render(container, { mode: state.mode, boardId: state.boardId });

  page.appendChild(await buildBoardHeader({ reloadPage, reloadAnnouncements }));

  // board 模式先探测内容可见性：403 BOARD_PRIVATE → 内容区替换为锁定卡片
  const locked = state.mode === 'board' && state.boardId ? await probeBoardLock(state.boardId) : null;

  // 挂载顺序：标题卡 → 置顶公告 → 筛选条 + 帖子流（首页不再显示「群组 / 版块」卡片）
  page.appendChild(announceSlot);

  if (locked) {
    state.feed = null;
    page.appendChild(buildLockedBoardCard({
      boardId: state.boardId,
      joinState: state.boardInfo ? state.boardInfo.joinState : 'none',
      onJoined: reloadPage
    }));
  } else {
    const feed = createFeed({
      mode: state.mode,
      boardId: state.boardId
    });
    state.feed = feed;
    page.appendChild(feed.element);
    page.appendChild(buildComposeFab());
  }

  // 公告接口若也返回 403，homeAnnounce 内部静默清空：不渲染公告栏、不报错
  await loadAnnouncements(announceSlot, state.mode === 'board' ? state.boardId : null);
}

/** 加入按钮三态：已加入（点击退出）/ 待创建者同意（disabled）/ 加入 */
function buildJoinButton(board, options = {}) {
  const { joined = false, pending = false, onChanged = null } = options;
  let label = '加入';
  let className = 'btn btn-primary btn-sm';
  let ariaLabel = '加入该版块';
  if (joined) {
    label = '已加入';
    className = 'btn btn-soft btn-sm';
    ariaLabel = '退出该版块';
  } else if (pending) {
    label = '待创建者同意';
    ariaLabel = '等待创建者同意加入申请';
  }
  const button = node('button', {
    class: className,
    type: 'button',
    'aria-label': ariaLabel
  }, label);
  if (pending) button.disabled = true;
  button.dataset.joined = joined ? '1' : '0';
  button.addEventListener('click', () => toggleMembership(button, board, { joined, onChanged }));
  return button;
}

/** 加入申请入口（仅 manageableIds / 版块管理员显示），pendingJoinCount > 0 时带徽标 */
function buildJoinRequestsButton(board, pendingJoinCount = 0, onChanged = null) {
  const button = node('button', {
    class: 'btn btn-ghost btn-sm',
    type: 'button',
    'aria-label': '查看加入申请'
  }, '加入申请');
  const count = Number(pendingJoinCount) || 0;
  if (count > 0) button.appendChild(node('span', { class: 'badge badge-code' }, String(count)));
  button.addEventListener('click', () => {
    openJoinRequestsModal({
      board,
      onChanged: () => {
        if (typeof onChanged === 'function') onChanged();
      }
    });
  });
  return button;
}

/** 发布版块公告入口（版块管理员 / 开发者） */
function buildAnnouncementButton(boardId, onCreated = null) {
  const button = node('button', {
    class: 'btn btn-soft btn-sm',
    type: 'button',
    'aria-label': '发布版块公告'
  }, '发布版块公告');
  button.addEventListener('click', () => {
    openAnnouncementModal({
      boardId,
      scope: 'board',
      onCreated: () => {
        if (typeof onCreated === 'function') onCreated();
      }
    });
  });
  return button;
}

/** 探测版块内容可见性：403 BOARD_PRIVATE → 锁定；其它错误交给帖子流自身处理 */
async function probeBoardLock(boardId) {
  try {
    await apiGet(`/api/posts?board_id=${encodeURIComponent(boardId)}&page=1&pageSize=1`);
    return null;
  } catch (error) {
    if (error && error.code === 'BOARD_PRIVATE') return { locked: true };
    return null;
  }
}

/** 锁定卡片：未加入自建吧时内容区只显示提示与加入入口（不弹错误 toast） */
function buildLockedBoardCard(options = {}) {
  const { boardId = state.boardId, joinState = 'none', onJoined = null } = options;
  const card = node('section', { class: 'card' });
  const body = node('div', { class: 'card-body' });
  body.appendChild(node('div', { class: 'empty-state' }, [
    node('div', { class: 'empty-icon' }, '🔒'),
    node('div', { class: 'empty-text' }, '该版块仅对成员开放'),
    node('div', { class: 'empty-text text-muted' }, '加入并通过创建者同意后即可查看全部内容'),
    buildLockedJoinButton(boardId, joinState, onJoined)
  ]));
  card.appendChild(body);
  return card;
}

/** 锁定卡片里的按钮：访客 → 登录后申请加入；申请中 → 待创建者同意（disabled）；否则申请加入 */
function buildLockedJoinButton(boardId, joinState, onJoined) {
  const pending = Boolean(store.user) && joinState === 'pending';
  let label = '申请加入';
  if (!store.user) label = '登录后申请加入';
  else if (pending) label = '待创建者同意';
  const button = node('button', {
    class: 'btn btn-primary btn-sm',
    type: 'button',
    'aria-label': label
  }, label);
  if (pending) {
    button.disabled = true;
    return button;
  }
  button.addEventListener('click', async () => {
    if (!store.user) {
      openLoginModal();
      return;
    }
    button.disabled = true;
    try {
      const data = await apiPost(`/api/boards/${boardId}/join`);
      const nextState = data && data.state ? String(data.state) : (data && data.joined ? 'member' : 'pending');
      if (nextState === 'member') toastSuccess('已加入该版块');
      else toastSuccess('已提交加入申请，等待创建者同意');
      if (typeof onJoined === 'function') await onJoined();
    } catch (error) {
      button.disabled = false;
      reportError(error, '版块操作失败');
    }
  });
  return button;
}

/** 加入 / 退出（加入后按响应 state 区分「已加入」与「待创建者同意」） */
async function toggleMembership(button, board, options = {}) {
  if (!store.user) {
    openLoginModal();
    return;
  }
  const { joined = false, onChanged = null } = options;
  const boardId = Number(board && board.id) || state.boardId;
  button.disabled = true;
  try {
    if (joined) {
      await apiPost(`/api/boards/${boardId}/leave`);
      button.dataset.joined = '0';
      button.textContent = '加入';
      button.className = 'btn btn-primary btn-sm';
      button.setAttribute('aria-label', '加入该版块');
      button.disabled = false;
      toastSuccess('已退出该版块');
      if (typeof onChanged === 'function') await onChanged();
      return;
    }
    const data = await apiPost(`/api/boards/${boardId}/join`);
    const nextState = data && data.state ? String(data.state) : (data && data.joined ? 'member' : 'pending');
    if (nextState === 'member') {
      button.dataset.joined = '1';
      button.textContent = '已加入';
      button.className = 'btn btn-soft btn-sm';
      button.setAttribute('aria-label', '退出该版块');
      button.disabled = false;
      toastSuccess('已加入该版块');
    } else {
      button.dataset.joined = '0';
      button.textContent = '待创建者同意';
      button.className = 'btn btn-primary btn-sm';
      button.setAttribute('aria-label', '等待创建者同意加入申请');
      button.disabled = true;
      toastSuccess('已提交加入申请，等待创建者同意');
    }
    if (typeof onChanged === 'function') await onChanged();
  } catch (error) {
    button.disabled = false;
    reportError(error, '版块操作失败');
  }
}

/** 通用标题卡片 */
function buildHeading(title, subtitle) {
  return node('section', { class: 'card' }, [
    node('div', { class: 'card-header' }, [
      node('div', {}, [
        node('div', { class: 'card-title' }, String(title)),
        node('div', { class: 'card-sub text-muted' }, String(subtitle))
      ])
    ])
  ]);
}

/**
 * 版块信息卡（加入三态 + 加入申请 + 发布版块公告）；主页模式返回全站说明卡
 * @param {{ reloadPage?: Function, reloadAnnouncements?: Function }} options
 */
async function buildBoardHeader(options = {}) {
  const { reloadPage = null, reloadAnnouncements = null } = options;
  if (state.mode !== 'board' || !state.boardId) {
    return buildHeading('全站帖子', '汇集所有版块的最新讨论、公告与精华内容');
  }
  const card = node('section', { class: 'card' }, [
    node('div', { class: 'card-body' }, skeletonCards(1))
  ]);

  try {
    const data = await apiGet(`/api/boards/${state.boardId}`);
    const board = (data && data.board) || {};
    let joinState = 'none';
    if (data && data.joinState) joinState = String(data.joinState);
    else if (data && data.isMember) joinState = 'member';
    // 可管理：版块管理员 / 创建者本人 / 开发者（后端 canReviewJoins 同样认可创建者）
    const isCreator = Boolean(store.user && Number(board.creator_id) === Number(store.user.id));
    const canManage = Boolean(data && (data.canManage || data.isBoardAdmin))
      || isCreator
      || Boolean(store.user && store.user.role === 'developer');
    // 发布版块公告：开发者 / 全区管理员 / 该版块创建者（与后端 announcements.js 权限判定一致）
    const role = store.user ? store.user.role : '';
    const canAnnounce = role === 'developer' || role === 'admin' || isCreator;
    const pendingJoinCount = Number(data && data.pendingJoinCount) || 0;
    state.boardInfo = { boardId: Number(board.id) || state.boardId, joinState };
    clear(card);

    const actions = node('div', { class: 'action-group' });
    actions.appendChild(node('span', { class: 'text-muted' }, `${Number(board.member_count) || 0} 位成员`));
    // joinState 可能是 'creator'（版块创建者本身就是成员）
    const isMemberState = joinState === 'member' || joinState === 'creator';
    actions.appendChild(buildJoinButton(board, {
      joined: isMemberState,
      pending: joinState === 'pending',
      onChanged: reloadPage
    }));
    if (canManage) {
      actions.appendChild(buildJoinRequestsButton(board, pendingJoinCount, reloadPage));
    }
    if (canAnnounce && typeof reloadAnnouncements === 'function') {
      actions.appendChild(buildAnnouncementButton(Number(board.id) || state.boardId, reloadAnnouncements));
    }

    card.appendChild(node('div', { class: 'card-header' }, [
      node('div', {}, [
        node('div', { class: 'card-title' }, String(board.name || `版块 ${state.boardId}`)),
        node('div', { class: 'card-sub text-muted' }, String(board.description || '暂无版块简介'))
      ]),
      actions
    ]));
  } catch (error) {
    clear(card);
    card.appendChild(node('div', { class: 'card-body' }, emptyState('版块信息加载失败')));
  }
  return card;
}

/** 右下角发帖悬浮按钮 */
function buildComposeFab() {
  const fab = node('button', {
    class: 'fab',
    type: 'button',
    'aria-label': '发布新帖'
  }, [
    node('span', { class: 'fab-icon', 'aria-hidden': 'true' }, '＋'),
    node('span', { class: 'fab-label' }, '发帖')
  ]);

  fab.addEventListener('click', async () => {
    if (!store.user) {
      openLoginModal();
      return;
    }
    const boards = await resolveBoards();
    if (!boards.length) {
      toastError('版块列表加载失败，请稍后重试');
      return;
    }
    openComposeModal({
      boards,
      defaultBoardId: state.boardId,
      onCreated: () => {
        if (state.feed) state.feed.reload();
      }
    });
  });
  return fab;
}

/** 版块列表：优先用 app.js 缓存的 store.boards，缺失时回源 GET /api/boards */
async function resolveBoards() {
  const cached = store.boards || {};
  const merged = [].concat(
    Array.isArray(cached.main) ? cached.main : [],
    Array.isArray(cached.custom) ? cached.custom : []
  );
  if (merged.length) return merged;
  let data = null;
  try {
    data = await apiGet('/api/boards');
  } catch (error) {
    data = null;   // 回源失败时按空列表处理，发帖弹窗会提示「暂无可发帖的分区」
  }
  if (!data || typeof data !== 'object') return [];
  return [].concat(
    Array.isArray(data.main) ? data.main : [],
    Array.isArray(data.custom) ? data.custom : []
  );
}