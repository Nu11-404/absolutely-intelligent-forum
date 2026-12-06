/**
 * public/js/views/adminMailboxPanel.js
 * 开发者后台 · 开发者信箱：查看用户来信、标记已读。
 * 接口：GET /api/mailbox、POST /api/mailbox/:id/read。
 */
import { clear } from '../utils/dom.js';
import { openModal, promptDialog } from '../components/modal.js';
import { openDmModal } from '../components/dmModal.js';
import { api } from '../api/client.js';
import { toastSuccess, toastError } from '../components/toast.js';
import { renderIdentity } from '../components/badgeRenderer.js';
import {
  node, apiGet, apiPost, reportError, actionButton, chip, emptyState, richText,
  excerptText
} from './common.js';
import { panelCard, showSkeleton, showPanelError, dateText, notifyAdminTodoChanged } from './adminShared.js';

function notifyMailboxChanged() {
  if (typeof window !== 'undefined' && typeof CustomEvent === 'function') {
    window.dispatchEvent(new CustomEvent('aif:mailbox-changed'));
  }
}

export function buildMailboxPanel() {
  const { card, body } = panelCard('开发者信箱', '用户提交给开发者团队的信件与反馈，可标记已读或通过站内私信回复');

  const summary = node('div', { class: 'card-sub text-muted' }, '读取中…');
  const filterBar = node('div', { class: 'flex flex-wrap gap-1' });
  const listSlot = node('div', { class: 'mt-2' });
  let onlyUnread = false;

  const allChip = chip('全部信件', true, () => {
    onlyUnread = false;
    refreshChips();
    load();
  });
  const unreadChip = chip('仅未读', false, () => {
    onlyUnread = true;
    refreshChips();
    load();
  });
  function refreshChips() {
    allChip.classList.toggle('is-active', !onlyUnread);
    unreadChip.classList.toggle('is-active', onlyUnread);
  }

  // 批量已读：逐封调用 POST /api/mailbox/:id/read，单封失败不影响其余
  const readAllButton = actionButton('全部标记已读', {
    variant: 'soft',
    onClick: async () => {
      readAllButton.disabled = true;
      try {
        const data = await apiGet('/api/mailbox');
        const items = (data && data.items) || [];
        const unreadItems = items.filter((item) => item.status !== 'read');
        if (!unreadItems.length) {
          toastSuccess('没有未读信件');
          return;
        }
        let done = 0;
        for (const item of unreadItems) {
          try {
            await apiPost(`/api/mailbox/${item.id}/read`);
            done += 1;
          } catch (error) {
            /* 单封标记失败继续处理其余信件 */
          }
        }
        if (done > 0) notifyMailboxChanged();
        toastSuccess(`已标记 ${done} 封为已读`);
        await load();
      } catch (error) {
        reportError(error, '批量标记已读失败');
      } finally {
        readAllButton.disabled = false;
      }
    }
  });

  async function load() {
    showSkeleton(listSlot, 2);
    try {
      const data = await apiGet('/api/mailbox');
      const items = (data && data.items) || [];
      const unreadCount = Number(data && data.unreadCount) || 0;
      notifyAdminTodoChanged({ tab: 'mailbox', count: unreadCount, syncOnly: true });
      summary.textContent = `共 ${items.length} 封信 · 未读 ${unreadCount} 封`;
      allChip.textContent = `全部信件（${items.length}）`;
      unreadChip.textContent = `仅未读（${unreadCount}）`;
      const filtered = onlyUnread ? items.filter((item) => item.status !== 'read') : items;
      clear(listSlot);
      if (!filtered.length) {
        listSlot.appendChild(emptyState(onlyUnread ? '没有未读信件' : '信箱还是空的'));
        return;
      }
      const list = node('div', { class: 'post-list' });
      for (const item of filtered) list.appendChild(buildMailRow(item, load));
      listSlot.appendChild(list);
    } catch (error) {
      showPanelError(listSlot, '开发者信箱加载失败', error);
    }
  }

  filterBar.appendChild(allChip);
  filterBar.appendChild(unreadChip);
  filterBar.appendChild(readAllButton);
  body.appendChild(summary);
  body.appendChild(filterBar);
  body.appendChild(listSlot);
  load();
  return card;
}

function buildMailRow(item, reload) {
  const card = node('div', { class: 'card' });
  const body = node('div', { class: 'card-body' });
  card.appendChild(body);
  const unread = item.status !== 'read';
  const sender = item.sender || item.user || null;

  body.appendChild(node('div', { class: 'flex flex-wrap gap-2' }, [
    sender
      ? renderIdentity(sender, { showCode: true })
      : node('span', { class: 'identity-name' }, '匿名用户'),
    unread ? node('span', { class: 'chip is-active' }, '未读') : node('span', { class: 'chip' }, '已读'),
    node('span', { class: 'text-muted' }, dateText(item.created_at))
  ]));

  const title = node('div', { class: 'card-title mt-2' }, String(item.subject || '无主题'));
  title.style.cursor = 'pointer';
  title.addEventListener('click', () => openMail(item, reload));
  body.appendChild(title);
  body.appendChild(node('div', { class: 'card-sub text-muted' },
    excerptText(item.content || '', 120)));

  const actions = node('div', { class: 'action-group mt-2' });
  actions.appendChild(actionButton('查看全文', { onClick: () => openMail(item, reload) }));
  if (sender) {
    actions.appendChild(actionButton('回复投递人', {
      variant: 'primary',
      onClick: () => replyToSender(item, sender, reload)
    }));
    actions.appendChild(actionButton('发私信', {
      variant: 'ghost',
      onClick: () => {
        const handle = openDmModal({ user: sender });
        if (!handle) toastError('无法向该用户发送私信');
      }
    }));
  }
  if (unread) {
    actions.appendChild(actionButton('标记已读', {
      variant: 'soft',
      onClick: () => markRead(item, reload)
    }));
  }
  body.appendChild(actions);
  return card;
}

async function replyToSender(item, sender, reload) {
  const senderName = String((sender && (sender.nickname || sender.code)) || '投递人');
  const content = await promptDialog({
    title: '回复投递人',
    label: `回复给 ${senderName}（将通过站内私信送达）`,
    placeholder: '输入回复内容（1~1000 字）…',
    multiline: true,
    confirmText: '发送回复'
  });
  if (!content) return;
  try {
    await api.post('/api/mailbox/' + item.id + '/reply', { content });
    item.status = 'read';
    notifyMailboxChanged();
    toastSuccess('已回复投递人（通过站内私信送达）');
    if (typeof reload === 'function') await reload();
  } catch (error) {
    reportError(error, '回复投递人失败');
  }
}

async function markRead(item, reload) {
  try {
    await apiPost(`/api/mailbox/${item.id}/read`);
    item.status = 'read';
    notifyMailboxChanged();
    toastSuccess('已标记为已读');
    if (typeof reload === 'function') await reload();
  } catch (error) {
    reportError(error, '标记已读失败');
  }
}

async function openMail(item, reload) {
  const sender = item.sender || item.user || null;
  const body = node('div', {}, [
    node('div', { class: 'flex flex-wrap gap-1' }, [
      sender ? renderIdentity(sender, { showCode: true }) : null,
      node('span', { class: 'text-muted' }, dateText(item.created_at))
    ]),
    richText(item.content, { className: 'comment-content' })
  ]);
  openModal({ title: item.subject || '来信详情', body });
  if (item.status !== 'read') await markRead(item, reload);
}