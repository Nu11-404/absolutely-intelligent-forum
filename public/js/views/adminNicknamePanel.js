/**
 * public/js/views/adminNicknamePanel.js
 * 开发者后台 · 昵称审核：查看 / 通过 / 驳回用户提交的昵称修改申请。
 *
 * 接口：GET /api/admin/nickname-requests?status=、
 *       POST /api/admin/nickname-requests/:id/approve、/:id/reject、
 *       GET /api/admin/pending（待办数量）。
 */
import { clear } from '../utils/dom.js';
import { toastSuccess } from '../components/toast.js';
import { renderIdentity } from '../components/badgeRenderer.js';
import { node, apiGet, apiPost, reportError, actionButton, chip, emptyState } from './common.js';
import {
  panelCard, showSkeleton, showPanelError, reasonPrompt, dateText, notifyAdminTodoChanged
} from './adminShared.js';

const NICKNAME_STATUS = [
  { key: 'pending', label: '待审核' },
  { key: 'approved', label: '已通过' },
  { key: 'rejected', label: '已驳回' }
];

/** 待处理申请数量（GET /api/admin/pending 返回 nicknameRequests 数组） */
async function loadPendingCount() {
  try {
    const data = await apiGet('/api/admin/pending');
    if (data && Array.isArray(data.nicknameRequests)) return data.nicknameRequests.length;
    return Number(data && data.nicknameRequests) || 0;
  } catch (error) {
    return 0;
  }
}

export function buildNicknamePanel() {
  const { card, body } = panelCard('昵称审核', '审核用户提交的昵称修改申请，通过后立即生效');

  const summary = node('div', { class: 'card-sub text-muted' }, '待审核申请数量读取中…');
  const filterBar = node('div', { class: 'flex flex-wrap gap-1' });
  const listSlot = node('div', { class: 'mt-2' });
  const refreshButton = actionButton('刷新列表', {
    variant: 'ghost',
    onClick: () => refresh()
  });
  let activeStatus = 'pending';
  let pendingCount = 0;
  let pendingChip = null;

  function applyPendingCount(count) {
    const next = Math.max(0, Math.trunc(Number(count) || 0));
    pendingCount = next;
    summary.textContent = next > 0
      ? `当前有 ${next} 条昵称申请等待开发者审核`
      : '当前没有待审核的昵称申请';
    if (pendingChip) {
      pendingChip.textContent = next > 0 ? `待审核（${next}）` : '待审核';
    }
    notifyAdminTodoChanged({ tab: 'nicknames', count: next, syncOnly: true });
  }

  async function refreshSummary() {
    applyPendingCount(await loadPendingCount());
  }

  async function load() {
    const requestedStatus = activeStatus;
    showSkeleton(listSlot, 2);
    try {
      const data = await apiGet(`/api/admin/nickname-requests?status=${requestedStatus}`);
      if (requestedStatus !== activeStatus) return;
      const items = (data && data.items) || [];
      if (requestedStatus === 'pending') {
        applyPendingCount(items.length);
      }
      clear(listSlot);
      if (!items.length) {
        listSlot.appendChild(emptyState('该状态下暂无申请'));
      } else {
        const list = node('div', { class: 'post-list' });
        for (const request of items) list.appendChild(buildRequestRow(request, requestedStatus, refresh));
        listSlot.appendChild(list);
      }
    } catch (error) {
      if (requestedStatus === activeStatus) showPanelError(listSlot, '昵称申请加载失败', error);
    }
  }

  NICKNAME_STATUS.forEach((status) => {
    const button = chip(status.label, status.key === activeStatus, () => {
      activeStatus = status.key;
      Array.from(filterBar.children).forEach((child, childIndex) => {
        const defined = NICKNAME_STATUS[childIndex];
        child.classList.toggle('is-active', Boolean(defined) && defined.key === activeStatus);
      });
      load();
    });
    if (status.key === 'pending') pendingChip = button;
    filterBar.appendChild(button);
  });

  async function refresh() {
    if (activeStatus === 'pending') {
      await load();
      return;
    }
    await refreshSummary();
    await load();
  }

  body.appendChild(summary);
  body.appendChild(filterBar);
  body.appendChild(refreshButton);
  body.appendChild(listSlot);
  refresh();
  return card;
}

function buildRequestRow(request, status, reload) {
  const card = node('div', { class: 'card' });
  const body = node('div', { class: 'card-body' });
  card.appendChild(body);

  body.appendChild(node('div', { class: 'flex flex-wrap gap-2' }, [
    request.user
      ? renderIdentity(request.user, { showCode: true })
      : node('span', { class: 'identity-name' }, `用户 #${request.user_id}`),
    node('span', { class: 'text-muted' }, dateText(request.created_at))
  ]));

  body.appendChild(node('div', { class: 'flex flex-wrap gap-1 mt-2' }, [
    node('span', { class: 'text-muted' }, '原昵称：'),
    node('span', { class: 'identity-name' }, String(request.old_nickname || '')),
    node('span', { class: 'text-muted' }, '→ 新昵称：'),
    node('span', { class: 'identity-name' }, String(request.new_nickname || ''))
  ]));

  if (status === 'pending') {
    const actions = node('div', { class: 'action-group mt-2' });
    actions.appendChild(actionButton('通过', {
      variant: 'primary',
      onClick: () => reviewRequest(request, 'approve', reload)
    }));
    actions.appendChild(actionButton('驳回', {
      variant: 'danger',
      onClick: () => reviewRequest(request, 'reject', reload)
    }));
    body.appendChild(actions);
  } else {
    const statusText = NICKNAME_STATUS.find((item) => item.key === status);
    body.appendChild(node('div', { class: 'text-muted mt-2' },
      `审核结果：${statusText ? statusText.label : status}${request.review_note ? ` · ${request.review_note}` : ''}`));
  }
  return card;
}

async function reviewRequest(request, action, reload) {
  let payload = {};
  if (action === 'reject') {
    const reason = await reasonPrompt('驳回昵称申请');
    if (!reason) return;
    payload = { reason };
  }
  try {
    await apiPost(`/api/admin/nickname-requests/${request.id}/${action}`, payload);
    toastSuccess(action === 'approve' ? '申请已通过' : '申请已驳回');
    notifyAdminTodoChanged({ refresh: true });
    await reload();
  } catch (error) {
    reportError(error, '审核失败');
  }
}