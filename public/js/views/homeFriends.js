/**
 * public/js/views/homeFriends.js
 * friends 模式：按编号加好友（输入即时预览对方信息）+ 互关好友列表 + 好友快速筛选。
 * 好友关系由 follows 双向关注自动形成，数据来自 GET /api/users/me/friends。
 */
import { store, navigate, openLoginModal, refreshSidebar } from '../app.js';
import { clear, debounce } from '../utils/dom.js';
import { toastError, toastSuccess } from '../components/toast.js';
import {
  node, apiGet, apiPost, buildUserCard, skeletonCards, emptyState, reportError
} from './common.js';

/** 输入编号预览的防抖间隔 */
const PREVIEW_DEBOUNCE_MS = 400;

/** 把用户输入的编号规范化为 SYZ-1001 / DEV-0003 形式（保留合法前缀），非法返回 null */
export function normalizeUserCode(raw) {
  const value = String(raw || '').trim().toUpperCase().replace(/^#\s*/, '');
  const match = value.match(/^(?:(DEV|SYZ)\s*[-_#]?\s*)?(\d{1,4})$/);
  if (!match) return null;
  return `${match[1] || 'SYZ'}-${match[2].padStart(4, '0')}`;
}

/** 关注状态文案（用于预览卡的小字行）：已是好友 / 已关注 / 未关注 */
function followStateText(stats) {
  if (stats && stats.isFriend) return '已是好友';
  if (stats && stats.isFollowing) return '已关注';
  return '未关注';
}

/**
 * 构造好友区
 * @param {{ onChanged?: Function }} options 加好友成功后回调（由 homeView 重新渲染本页）
 */
export function buildFriendsSection(options = {}) {
  const { onChanged = null } = options;
  const section = node('section', { class: 'card fade-in' });

  section.appendChild(node('div', { class: 'card-header' }, [
    node('div', {}, [
      node('div', { class: 'card-title' }, '互关好友'),
      node('div', { class: 'card-sub text-muted' }, '互相关注即自动成为好友；支持按昵称或编号搜索关注')
    ])
  ]));

  // 按昵称或编号搜索加好友：输入防抖 / 回车 / 点击搜索即时展示候选人
  const codeInput = node('input', {
    class: 'input',
    type: 'text',
    placeholder: '输入昵称或用户编号（如 SYZ-1001）搜索添加',
    'aria-label': '搜索用户昵称或编号'
  });
  const searchButton = node('button', { class: 'btn btn-primary btn-sm', type: 'button' }, '搜索');
  const hint = node('div', { class: 'form-hint' }, '支持按昵称搜索或输入 1001 ~ 9999 / SYZ-1001 / DEV-0000 编号关注');
  const previewSlot = node('div', { class: 'mt-2' });
  section.appendChild(node('div', { class: 'card-body' }, [
    node('div', { class: 'search-bar' }, [codeInput, searchButton]),
    hint,
    previewSlot
  ]));

  // 好友数量 + 本地筛选
  const summary = node('div', { class: 'card-sub text-muted' }, '好友列表加载中…');
  const filterInput = node('input', {
    class: 'input',
    type: 'text',
    placeholder: '在本页好友中筛选昵称 / 编号',
    'aria-label': '筛选好友'
  });
  const refreshButton = node('button', {
    class: 'btn btn-ghost btn-sm',
    type: 'button',
    'aria-label': '刷新好友列表'
  }, '刷新好友');
  refreshButton.addEventListener('click', () => refresh());
  section.appendChild(node('div', { class: 'card-body' }, [
    node('div', { class: 'flex flex-wrap gap-2' }, [summary, refreshButton]),
    node('div', { class: 'search-bar mt-2' }, [filterInput])
  ]));

  // 待回关（有人关注了我但我还没回关）—— 方便一键回关
  const pendingSlot = node('div', { class: 'card-body' });
  pendingSlot.hidden = true;
  section.appendChild(pendingSlot);

  const body = node('div', { class: 'card-body' }, skeletonCards(2));
  section.appendChild(body);

  let friends = [];
  let pending = [];
  let followedIds = new Set();
  let friendIds = new Set();
  let keyword = '';
  let previewToken = 0;
  const schedulePreview = debounce(() => searchUsers(), PREVIEW_DEBOUNCE_MS);

  function renderFriendList() {
    clear(body);
    const filtered = friends.filter((user) => {
      if (!keyword) return true;
      const haystack = `${user.nickname || ''} ${user.username || ''} ${user.code || ''}`.toLowerCase();
      return haystack.includes(keyword);
    });
    if (!filtered.length) {
      body.appendChild(emptyState(friends.length ? '没有匹配的好友' : '还没有互关好友，先搜索昵称或编号关注一位吧'));
      return;
    }
    const grid = node('div', { class: 'flex flex-wrap gap-2' });
    for (const user of filtered) {
      grid.appendChild(buildUserCard(user, {
        extra: node('span', { class: 'badge badge-custom' }, '好友'),
        onClick: (target) => navigate(`/u/${target.code}`)
      }));
    }
    body.appendChild(grid);
  }

  /** 渲染「待回关」区块：一行一个申请人 + 回关按钮 */
  function renderPending() {
    clear(pendingSlot);
    if (!pending.length) {
      pendingSlot.hidden = true;
      return;
    }
    pendingSlot.hidden = false;
    pendingSlot.appendChild(node('div', { class: 'card-sub text-muted' }, `待回关（${pending.length}）｜对方已关注你，回关后即成为好友`));
    const grid = node('div', { class: 'flex flex-wrap gap-2 mt-2' });
    for (const user of pending) {
      const backButton = node('button', { class: 'btn btn-primary btn-sm', type: 'button', 'aria-label': `回关 ${user.nickname || user.code}` }, '回关');
      backButton.addEventListener('click', async () => {
        backButton.disabled = true;
        try {
          await apiPost(`/api/users/${encodeURIComponent(user.code)}/follow`, {});
          toastSuccess(`已回关 ${user.nickname || user.code}，你们成为好友啦`);
          refreshSidebar();
          await refresh();
        } catch (error) {
          backButton.disabled = false;
          reportError(error, '回关失败');
        }
      });
      grid.appendChild(buildUserCard(user, {
        extra: backButton,
        onClick: (target) => navigate(`/u/${target.code}`)
      }));
    }
    pendingSlot.appendChild(grid);
  }

  async function refresh() {
    clear(body);
    body.appendChild(skeletonCards(2));
    try {
      const [data, followers, following] = await Promise.all([
        apiGet('/api/users/me/friends'),
        apiGet('/api/users/me/followers').catch(() => null),
        apiGet('/api/users/me/following').catch(() => null)
      ]);
      friends = (data && data.users) || [];
      friendIds = new Set(friends.map((u) => Number(u.id)));
      followedIds = new Set(((following && following.users) || []).map((u) => Number(u.id)));
      pending = ((followers && followers.users) || []).filter((u) => !followedIds.has(Number(u.id)));
      summary.textContent = pending.length
        ? `共 ${friends.length} 位互关好友 · ${pending.length} 人待回关`
        : `共 ${friends.length} 位互关好友`;
      renderPending();
      renderFriendList();
    } catch (error) {
      clear(body);
      body.appendChild(emptyState('好友列表加载失败'));
      reportError(error, '好友列表加载失败');
    }
  }

  /** 清空预览并让在途请求失效 */
  function clearPreview() {
    previewToken += 1;
    clear(previewSlot);
  }

  /** 请求中的骨架：3 行 skeleton-line */
  function buildPreviewSkeleton() {
    return node('div', { class: 'skeleton' }, [
      node('div', { class: 'skeleton-line' }),
      node('div', { class: 'skeleton-line' }),
      node('div', { class: 'skeleton-line' })
    ]);
  }

  /** 搜索结果卡片：头像 + 身份行 + 状态 / 加好友按钮 */
  function buildSearchResultCard(user, stats) {
    const isSelf = Boolean(stats.isSelf) || Boolean(store.user && Number(user.id) === Number(store.user.id));
    const code = String(user.code || '');
    let extra = null;
    if (isSelf) {
      extra = node('span', { class: 'text-muted' }, '这是你自己');
    } else {
      const stateLabel = followStateText(stats) === '未关注' ? '加好友' : followStateText(stats);
      const action = node('button', {
        class: 'btn btn-primary btn-sm',
        type: 'button',
        'aria-label': stateLabel
      }, stateLabel);
      if (stats.isFollowing || stats.isFriend || !code) {
        action.disabled = true;
      } else {
        action.addEventListener('click', () => submitFollow(code, action, Number(user.id)));
      }
      extra = action;
    }
    return buildUserCard(user, {
      extra,
      onClick: (target) => navigate(`/u/${target.code}`)
    });
  }

  /** 按昵称或编号搜索用户（优先 /api/users/search，未命中时回退按编号直查） */
  async function searchUsers() {
    const raw = codeInput.value.trim();
    const token = (previewToken += 1);
    clear(previewSlot);
    if (!raw) return;

    previewSlot.appendChild(buildPreviewSkeleton());
    try {
      let users = [];
      let fallbackStats = null;

      if (store.user) {
        const searchData = await apiGet(`/api/users/search?q=${encodeURIComponent(raw)}`);
        if (token !== previewToken) return;
        users = (searchData && Array.isArray(searchData.users)) ? searchData.users : [];
      }

      if (!users.length) {
        const code = normalizeUserCode(raw);
        if (code) {
          try {
            const codeData = await apiGet(`/api/users/${encodeURIComponent(code)}`);
            if (token !== previewToken) return;
            if (codeData && codeData.user) {
              users = [codeData.user];
              fallbackStats = codeData.stats || null;
            }
          } catch (error) {
            if (Number(error && error.status) !== 404 && (!error || error.code !== 'NOT_FOUND')) {
              throw error;
            }
          }
        }
      }

      if (token !== previewToken) return;
      clear(previewSlot);

      if (!users.length) {
        previewSlot.appendChild(node('div', { class: 'form-hint' },
          store.user
            ? `没有找到匹配「${raw}」的用户`
            : '登录后可按昵称搜索用户，未登录请填写完整编号（如 SYZ-1001）'));
        return;
      }

      previewSlot.appendChild(node('div', { class: 'card-sub text-muted' }, `找到 ${users.length} 位匹配用户`));
      const grid = node('div', { class: 'flex flex-wrap gap-2 mt-2' });
      for (const user of users) {
        const stats = (fallbackStats && users.length === 1) ? fallbackStats : {
          isSelf: Boolean(store.user && Number(user.id) === Number(store.user.id)),
          isFriend: friendIds.has(Number(user.id)),
          isFollowing: followedIds.has(Number(user.id))
        };
        grid.appendChild(buildSearchResultCard(user, stats));
      }
      previewSlot.appendChild(grid);
    } catch (error) {
      if (token !== previewToken) return;
      clear(previewSlot);
      previewSlot.appendChild(node('div', { class: 'form-error' }, '用户搜索失败，请稍后再试'));
    }
  }

  /** 发起关注 */
  async function submitFollow(code, trigger = null, targetUserId = 0) {
    if (!store.user) {
      openLoginModal();
      return;
    }
    if (!code) {
      toastError('请输入正确的编号，例如 SYZ-1001');
      return;
    }
    if (trigger) trigger.disabled = true;
    try {
      const data = await apiPost(`/api/users/${encodeURIComponent(code)}/follow`);
      const becameFriend = Boolean(data && data.isFriend);
      if (becameFriend) toastSuccess('对方已回关，你们成为好友啦');
      else toastSuccess('已关注，等待对方回关后即成为好友');
      if (targetUserId) {
        followedIds.add(targetUserId);
        if (becameFriend) friendIds.add(targetUserId);
      }
      if (trigger) {
        trigger.textContent = becameFriend ? '已是好友' : '已关注';
        trigger.disabled = true;
      }
      refreshSidebar();
      if (typeof onChanged === 'function') onChanged();
      else await refresh();
    } catch (error) {
      if (trigger) trigger.disabled = false;
      reportError(error, '加好友失败');
    }
  }

  codeInput.addEventListener('input', () => {
    previewToken += 1;
    if (!codeInput.value.trim()) {
      schedulePreview.cancel();
      clearPreview();
      return;
    }
    schedulePreview();
  });

  codeInput.addEventListener('keydown', (event) => {
    if (event.key !== 'Enter') return;
    event.preventDefault();
    schedulePreview.cancel();
    searchUsers();
  });

  searchButton.addEventListener('click', () => {
    schedulePreview.cancel();
    searchUsers();
  });

  filterInput.addEventListener('input', () => {
    keyword = filterInput.value.trim().toLowerCase();
    renderFriendList();
  });

  if (!store.user) {
    clear(body);
    const loginButton = node('button', { class: 'btn btn-primary btn-sm', type: 'button' }, '去登录');
    loginButton.addEventListener('click', () => openLoginModal());
    body.appendChild(emptyState('登录后可查看互关好友并添加好友', { action: loginButton }));
    return section;
  }

  refresh();
  return section;
}
