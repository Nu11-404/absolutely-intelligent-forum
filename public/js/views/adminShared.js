/**
 * public/js/views/adminShared.js
 * 开发者后台公共工具：面板骨架、权限守卫、状态文案、用户搜索器、版块选择器。
 * 所有请求都走真实接口（/api/admin/**、/api/users/search、/api/boards）。
 */
import { store } from '../app.js';
import { clear, formatDate } from '../utils/dom.js';
import { confirmDialog, promptDialog } from '../components/modal.js';
import { toastError } from '../components/toast.js';
import { node, apiGet, reportError, skeletonCards, emptyState } from './common.js';

export const ROLE_LABELS = { developer: '开发者', admin: '管理员', member: '成员' };
export const STATUS_LABELS = { active: '正常', frozen: '已冻结' };
export const FONT_LABELS = {
  royal: '皇家体',
  serif: '衬线体',
  mono: '等宽体',
  glow: '荧光体',
  hand: '手写体'
};

/** 角色中文名 */
export function roleLabel(role) {
  return ROLE_LABELS[role] || String(role || '成员');
}

/** 账号状态中文名 */
export function userStatusLabel(status) {
  return STATUS_LABELS[status] || String(status || '未知');
}

/** 时间格式化（后台表格统一使用） */
export function dateText(value) {
  if (!value) return '';
  try { return formatDate(value); } catch (error) { return String(value); }
}

/** 是否开发者 */
export function isDeveloper() {
  return Boolean(store.user && store.user.role === 'developer');
}

/** 后台权限守卫：非开发者直接渲染无权限提示，返回 false */
export function guardDeveloper(container) {
  if (isDeveloper()) return true;
  clear(container);
  container.appendChild(emptyState(
    store.user ? '仅开发者团队可访问开发者后台' : '请先以开发者账号登录',
    { icon: '⛔' }
  ));
  return false;
}

/**
 * 后台面板骨架
 * @returns {{ card: HTMLElement, body: HTMLElement }}
 */
export function panelCard(title, subtitle = '', actions = null) {
  const card = node('section', { class: 'panel' });
  card.appendChild(node('div', { class: 'panel-title' }, [
    node('div', {}, [
      node('div', {}, String(title)),
      subtitle ? node('div', { class: 'card-sub text-muted' }, String(subtitle)) : null
    ]),
    actions
  ]));
  const body = node('div', { class: 'card-body' });
  card.appendChild(body);
  return { card, body };
}

/** 面板内骨架屏 */
export function showSkeleton(target, count = 2) {
  clear(target);
  target.appendChild(skeletonCards(count));
}

/** 面板内错误态 + toast */
export function showPanelError(target, message, error = null) {
  clear(target);
  target.appendChild(emptyState(message));
  if (error) reportError(error, message);
}

/** 驳回原因输入（为空返回 null） */
export async function reasonPrompt(title, label = '驳回原因') {
  const reason = await promptDialog({
    title,
    label,
    placeholder: '请填写驳回原因，便于申请人了解',
    multiline: true,
    confirmText: '确认驳回'
  });
  if (!reason || !reason.trim()) return null;
  return reason.trim();
}

/** 危险操作二次确认 */
export function confirmAction(title, message) {
  return confirmDialog({ title, message, confirmText: '确认', danger: true });
}

/**
 * 通知开发者后台刷新红点与待办计数：
 *   - { tab, count, syncOnly: true }：面板加载完成后用已知精确值即时校准单标签红点（不重复请求接口）
 *   - { refresh: true }：审批 / 已读等写操作后触发全量刷新（标签红点 + 顶栏/侧栏总待办）
 */
export function notifyAdminTodoChanged(detail = { refresh: true }) {
  if (typeof window !== 'undefined' && typeof CustomEvent === 'function') {
    window.dispatchEvent(new CustomEvent('aif:admin-todo-changed', { detail: detail || {} }));
  }
}

/** 版块选择器（主吧 + 自建吧） */
export function buildBoardSelect(boards, ariaLabel = '选择版块') {
  const select = node('select', { class: 'select', 'aria-label': ariaLabel });
  for (const board of boards) {
    const typeLabel = board.board_type === 'main' ? '主吧' : '自建吧';
    select.appendChild(node('option', { value: String(board.id) }, `${board.name}（${typeLabel}）`));
  }
  return select;
}

/** 拉取全部版块（主吧 + 自建吧），失败返回空数组 */
export async function loadBoards() {
  try {
    const data = await apiGet('/api/boards');
    return [].concat((data && data.main) || [], (data && data.custom) || []);
  } catch (error) {
    toastError('版块列表加载失败');
    return [];
  }
}

/**
 * 用户搜索器：按编号 / 昵称 / 用户名搜索并选择目标用户
 * @returns {{ element: HTMLElement, getSelected: () => object|null }}
 */
export function buildUserSearch(options = {}) {
  const { placeholder = '搜索用户（编号 / 昵称 / 用户名）', onPick = null } = options;
  const element = node('div', { class: 'search-inline' });
  const input = node('input', { class: 'input', type: 'text', placeholder, 'aria-label': '用户搜索' });
  const button = node('button', { class: 'btn btn-primary btn-sm', type: 'button' }, '搜索');
  const resultSlot = node('div', { class: 'flex flex-wrap gap-1 mt-2' });
  let selected = null;

  async function search() {
    const keyword = input.value.trim();
    if (!keyword) {
      toastError('请输入编号 / 昵称 / 用户名');
      return;
    }
    clear(resultSlot);
    resultSlot.appendChild(node('span', { class: 'text-muted' }, '搜索中…'));
    try {
      const data = await apiGet(`/api/users/search?q=${encodeURIComponent(keyword)}`);
      const users = (data && data.users) || [];
      clear(resultSlot);
      if (!users.length) {
        resultSlot.appendChild(node('span', { class: 'text-muted' }, '没有找到匹配的用户'));
        return;
      }
      for (const user of users) {
        const pick = node('button', {
          class: 'chip',
          type: 'button',
          'aria-label': `选择用户 ${user.nickname}`
        }, `${user.nickname}（${user.code}）`);
        pick.dataset.userId = String(user.id);
        pick.addEventListener('click', () => {
          selected = user;
          Array.from(resultSlot.querySelectorAll('.chip')).forEach((child) => {
            child.classList.remove('is-active');
          });
          pick.classList.add('is-active');
          if (typeof onPick === 'function') onPick(user);
        });
        resultSlot.appendChild(pick);
      }
    } catch (error) {
      clear(resultSlot);
      resultSlot.appendChild(node('span', { class: 'text-muted' }, '搜索失败'));
      reportError(error, '用户搜索失败');
    }
  }

  button.addEventListener('click', search);
  input.addEventListener('keydown', (event) => {
    if (event.key === 'Enter') {
      event.preventDefault();
      search();
    }
  });

  element.appendChild(input);
  element.appendChild(button);
  element.appendChild(resultSlot);
  return { element, getSelected: () => selected };
}
