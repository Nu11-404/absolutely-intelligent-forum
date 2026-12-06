/**
 * public/js/views/adminAuditPanel.js
 * 开发者后台 · 内容审批：
 *   1. 版块审批（GET /api/boards/pending、POST /api/boards/:id/{approve,reject}）
 *   2. 公告审批（GET /api/announcements/pending、POST /api/announcements/:id/{approve,reject}）
 */
import { clear } from '../utils/dom.js';
import { openAnnouncementModal, openModal, confirmDialog } from '../components/modal.js';
import { toastSuccess, toastError, toastInfo } from '../components/toast.js';
import {
  node, apiGet, apiPost, apiPatch, apiDel, reportError, actionButton, dataTable, emptyState, excerptText
} from './common.js';
import { panelCard, showSkeleton, showPanelError, reasonPrompt, dateText, notifyAdminTodoChanged } from './adminShared.js';

/* ------------------------------ 版块审批 ------------------------------ */

export function buildBoardsPanel() {
  const { card, body } = panelCard('版块审批', '自建版块需开发者批准后才会出现在左侧版块列表中');
  const listSlot = node('div', { class: 'mt-2' });
  const activeTitle = node('div', { class: 'card-title mt-4' }, '已上线的自建吧（读取中…）');
  const activeSlot = node('div', { class: 'mt-2' });
  const refreshButton = actionButton('刷新列表', {
    variant: 'ghost',
    onClick: () => reloadAll()
  });

  async function load() {
    showSkeleton(listSlot, 2);
    try {
      const data = await apiGet('/api/boards/pending');
      const items = (data && data.items) || [];
      notifyAdminTodoChanged({ tab: 'boards', count: items.length, syncOnly: true });
      clear(listSlot);
      if (!items.length) {
        listSlot.appendChild(emptyState('暂无待审批的版块'));
        return;
      }
      const list = node('div', { class: 'post-list' });
      for (const board of items) list.appendChild(buildBoardRow(board, reloadAll));
      listSlot.appendChild(list);
    } catch (error) {
      showPanelError(listSlot, '待审版块加载失败', error);
    }
  }

  /** 已上线的自建吧列表：每个可解散（DELETE /api/boards/:id，软删除） */
  async function loadActiveBoards() {
    activeTitle.textContent = '已上线的自建吧（读取中…）';
    showSkeleton(activeSlot, 1);
    try {
      const data = await apiGet('/api/boards');
      const customs = (Array.isArray(data && data.custom) ? data.custom : [])
        .filter((board) => board && (board.status === undefined || board.status === 'approved'));
      activeTitle.textContent = `已上线的自建吧（${customs.length}）`;
      clear(activeSlot);
      if (!customs.length) {
        activeSlot.appendChild(emptyState('暂无已上线的自建吧'));
        return;
      }
      activeSlot.appendChild(dataTable(
        ['群组名', '成员数', '创建时间', '操作'],
        customs.map((board) => [
          String(board.name || ''),
          String(Number(board.member_count) || 0),
          dateText(board.created_at),
          buildDissolveButton(board, loadActiveBoards)
        ]),
        '暂无已上线的自建吧'
      ));
    } catch (error) {
      activeTitle.textContent = '已上线的自建吧（0）';
      clear(activeSlot);
      activeSlot.appendChild(emptyState('已上线群组加载失败'));
      reportError(error, '已上线群组加载失败');
    }
  }

  async function reloadAll() {
    await Promise.all([load(), loadActiveBoards()]);
  }

  body.appendChild(refreshButton);
  body.appendChild(listSlot);
  body.appendChild(activeTitle);
  body.appendChild(activeSlot);
  reloadAll();
  return card;
}

/** 「解散」按钮：二次确认后软删除自建吧 */
function buildDissolveButton(board, reload) {
  const button = node('button', {
    class: 'btn btn-danger btn-sm',
    type: 'button',
    'aria-label': `解散群组 ${board.name || ''}`
  }, '解散');
  button.addEventListener('click', () => dissolveBoard(board, reload));
  return button;
}

async function dissolveBoard(board, reload = null) {
  const name = String(board && board.name ? board.name : '未命名版块');
  const confirmed = await confirmDialog({
    title: '确认解散',
    message: `解散后该群组的成员与申请都会被清空，帖子将不再可见，且无法恢复。确定解散「${name}」吗？`,
    confirmText: '解散',
    danger: true
  });
  if (!confirmed) return;
  try {
    await apiDel(`/api/boards/${board.id}`);
    toastSuccess('已解散该群组');
    if (typeof reload === 'function') await reload();
  } catch (error) {
    toastError((error && error.message) || '解散失败，请稍后再试');
  }
}

function buildBoardRow(board, reload) {
  const card = node('div', { class: 'card' });
  const body = node('div', { class: 'card-body' });
  card.appendChild(body);

  body.appendChild(node('div', { class: 'card-title' }, String(board.name || '未命名版块')));
  body.appendChild(node('div', { class: 'card-sub text-muted' },
    excerptText(board.description || '暂无版块简介', 120)));
  body.appendChild(node('div', { class: 'text-muted' },
    `创建者 ID：${board.creator_id} · 提交时间：${dateText(board.created_at)}`));

  const actions = node('div', { class: 'action-group mt-2' });
  actions.appendChild(actionButton('通过', {
    variant: 'primary',
    onClick: () => approveBoard(board, reload)
  }));
  actions.appendChild(actionButton('驳回', {
    variant: 'danger',
    onClick: () => rejectBoard(board, reload)
  }));
  body.appendChild(actions);
  return card;
}

async function approveBoard(board, reload) {
  try {
    await apiPost(`/api/boards/${board.id}/approve`);
    toastSuccess(`版块「${board.name}」已通过审批`);
    notifyAdminTodoChanged({ refresh: true });
    await reload();
  } catch (error) {
    reportError(error, '版块审批失败');
  }
}

async function rejectBoard(board, reload) {
  const reason = await reasonPrompt(`驳回版块「${board.name}」`);
  if (!reason) return;
  try {
    await apiPost(`/api/boards/${board.id}/reject`, { reason });
    toastSuccess('版块已驳回');
    notifyAdminTodoChanged({ refresh: true });
    await reload();
  } catch (error) {
    reportError(error, '版块驳回失败');
  }
}

/* ------------------------------ 公告审批 ------------------------------ */

const SCOPE_LABELS = { board: '分区公告', grade_level: '年级公告' };

export function buildAnnouncementsPanel() {
  const { card, body } = panelCard('公告审批', '年级公告需开发者批准后才会在公告栏展示');
  const listSlot = node('div', { class: 'mt-2' });
  const manageTitle = node('div', { class: 'card-title mt-4' }, '公告管理（读取中…）');
  const manageSlot = node('div', { class: 'mt-2' });
  const refreshButton = actionButton('刷新列表', {
    variant: 'ghost',
    onClick: () => reloadAll()
  });
  // 全站（年级）公告：开发者发布后直接上线；创建成功后刷新审批与公告管理列表
  const publishButton = actionButton('＋ 发布全站公告', {
    variant: 'primary',
    onClick: () => openAnnouncementModal({
      scope: 'grade_level',
      onCreated: () => reloadAll()
    })
  });

  async function load() {
    showSkeleton(listSlot, 2);
    try {
      const data = await apiGet('/api/announcements/pending');
      const items = (data && data.items) || [];
      notifyAdminTodoChanged({ tab: 'announcements', count: items.length, syncOnly: true });
      clear(listSlot);
      if (!items.length) {
        listSlot.appendChild(emptyState('暂无待审批的公告'));
        return;
      }
      const list = node('div', { class: 'post-list' });
      for (const announcement of items) {
        list.appendChild(buildAnnouncementRow(announcement, reloadAll));
      }
      listSlot.appendChild(list);
    } catch (error) {
      showPanelError(listSlot, '待审公告加载失败', error);
    }
  }

  /** 已发布公告列表（可编辑 / 删除）；后端 limit 上限 200，这里取满以便管理全部已发布公告 */
  async function loadPublished() {
    manageTitle.textContent = '公告管理（读取中…）';
    showSkeleton(manageSlot, 1);
    try {
      const data = await apiGet('/api/announcements?limit=200');
      const items = ((data && data.items) || [])
        .filter((item) => item && (item.status === undefined || item.status === 'published'));
      manageTitle.textContent = `公告管理（${items.length}）`;
      clear(manageSlot);
      if (!items.length) {
        manageSlot.appendChild(emptyState('暂无已发布公告'));
        return;
      }
      manageSlot.appendChild(dataTable(
        ['标题', '范围', '发布时间', '操作'],
        items.map((announcement) => [
          String(announcement.title || ''),
          SCOPE_LABELS[announcement.scope_type] || '公告',
          dateText(announcement.created_at),
          buildAnnouncementManageActions(announcement, loadPublished)
        ]),
        '暂无已发布公告'
      ));
    } catch (error) {
      manageTitle.textContent = '公告管理（0）';
      clear(manageSlot);
      manageSlot.appendChild(emptyState('已发布公告加载失败'));
      reportError(error, '已发布公告加载失败');
    }
  }

  async function reloadAll() {
    await Promise.all([load(), loadPublished()]);
  }

  body.appendChild(node('div', { class: 'action-group' }, [refreshButton, publishButton]));
  body.appendChild(listSlot);
  body.appendChild(manageTitle);
  body.appendChild(manageSlot);
  reloadAll();
  return card;
}

/** 公告管理操作列：编辑 / 删除 */
function buildAnnouncementManageActions(announcement, reload) {
  const group = node('div', { class: 'action-group' });
  const editButton = node('button', {
    class: 'btn btn-ghost btn-sm',
    type: 'button',
    'aria-label': '编辑公告'
  }, '编辑');
  editButton.addEventListener('click', () => openAnnouncementEditor(announcement, reload));
  const deleteButton = node('button', {
    class: 'btn btn-danger btn-sm',
    type: 'button',
    'aria-label': '删除公告'
  }, '删除');
  deleteButton.addEventListener('click', () => deletePublishedAnnouncement(announcement, reload));
  group.appendChild(editButton);
  group.appendChild(deleteButton);
  return group;
}

/** 编辑公告弹窗：预填标题与正文，保存走 PATCH /api/announcements/:id */
function openAnnouncementEditor(announcement, reload) {
  const titleInput = node('input', {
    class: 'input',
    type: 'text',
    maxlength: '120',
    placeholder: '公告标题'
  });
  titleInput.value = String(announcement.title || '');
  const contentInput = node('textarea', {
    class: 'textarea',
    rows: '8',
    placeholder: '公告正文'
  });
  contentInput.value = String(announcement.content || '');
  const titleCount = node('div', { class: 'form-hint' }, `${titleInput.value.length} / 120`);
  const contentCount = node('div', { class: 'form-hint' }, `${contentInput.value.length} / 10000`);
  const errorBox = node('div', { class: 'form-error hidden' });

  titleInput.addEventListener('input', () => {
    titleCount.textContent = `${titleInput.value.length} / 120`;
  });
  contentInput.addEventListener('input', () => {
    contentCount.textContent = `${contentInput.value.length} / 10000`;
  });

  const cancelButton = node('button', { class: 'btn btn-ghost', type: 'button' }, '取消');
  const saveButton = node('button', { class: 'btn btn-primary', type: 'button' }, '保存修改');
  let modal = null;
  cancelButton.addEventListener('click', () => {
    if (modal) modal.close();
  });
  saveButton.addEventListener('click', async () => {
    errorBox.classList.add('hidden');
    const title = titleInput.value.trim();
    const content = contentInput.value.trim();
    if (!title) {
      errorBox.textContent = '标题不能为空';
      errorBox.classList.remove('hidden');
      return;
    }
    if (!content) {
      errorBox.textContent = '正文不能为空';
      errorBox.classList.remove('hidden');
      return;
    }
    saveButton.disabled = true;
    try {
      const data = await apiPatch(`/api/announcements/${announcement.id}`, { title, content });
      const updated = (data && data.announcement) || {};
      if (modal) modal.close();
      toastSuccess('已保存');
      if (updated.status === 'pending') toastInfo('已改为待审批');
      if (typeof reload === 'function') await reload();
    } catch (error) {
      errorBox.textContent = (error && error.message) || '保存失败，请稍后再试';
      errorBox.classList.remove('hidden');
    } finally {
      saveButton.disabled = false;
    }
  });

  const editBody = node('div', { class: 'form' }, [
    node('div', { class: 'form-field' }, [
      node('div', { class: 'form-label' }, '标题'),
      titleInput,
      titleCount
    ]),
    node('div', { class: 'form-field' }, [
      node('div', { class: 'form-label' }, '正文'),
      contentInput,
      contentCount
    ]),
    errorBox
  ]);
  modal = openModal({
    title: '编辑公告',
    size: 'lg',
    body: editBody,
    footer: node('div', { class: 'action-group' }, [cancelButton, saveButton])
  });
}

/** 删除公告：二次确认后 DELETE /api/announcements/:id */
async function deletePublishedAnnouncement(announcement, reload) {
  const title = String(announcement.title || '该公告');
  const confirmed = await confirmDialog({
    title: '确认删除',
    message: `删除后该公告将不再展示，确定删除「${title}」吗？`,
    confirmText: '删除',
    danger: true
  });
  if (!confirmed) return;
  try {
    await apiDel(`/api/announcements/${announcement.id}`);
    toastSuccess('已删除该公告');
    if (typeof reload === 'function') await reload();
  } catch (error) {
    toastError((error && error.message) || '删除失败，请稍后再试');
  }
}

function buildAnnouncementRow(announcement, reload) {
  const card = node('div', { class: 'card' });
  const body = node('div', { class: 'card-body' });
  card.appendChild(body);

  body.appendChild(node('div', { class: 'card-title' }, String(announcement.title || '未命名公告')));
  body.appendChild(node('div', { class: 'flex flex-wrap gap-1' }, [
    node('span', { class: 'chip' }, SCOPE_LABELS[announcement.scope_type] || '公告'),
    announcement.board_id ? node('span', { class: 'chip' }, `版块 #${announcement.board_id}`) : null,
    node('span', { class: 'text-muted' }, `作者 ID：${announcement.author_id}`),
    node('span', { class: 'text-muted' }, dateText(announcement.created_at))
  ]));
  body.appendChild(node('div', { class: 'card-sub text-muted mt-2' },
    excerptText(announcement.content || '', 140)));

  const actions = node('div', { class: 'action-group mt-2' });
  actions.appendChild(actionButton('通过', {
    variant: 'primary',
    onClick: () => approveAnnouncement(announcement, reload)
  }));
  actions.appendChild(actionButton('驳回', {
    variant: 'danger',
    onClick: () => rejectAnnouncement(announcement, reload)
  }));
  body.appendChild(actions);
  return card;
}

async function approveAnnouncement(announcement, reload) {
  try {
    await apiPost(`/api/announcements/${announcement.id}/approve`);
    toastSuccess('公告已通过审批');
    notifyAdminTodoChanged({ refresh: true });
    await reload();
  } catch (error) {
    reportError(error, '公告审批失败');
  }
}

async function rejectAnnouncement(announcement, reload) {
  const reason = await reasonPrompt(`驳回公告「${announcement.title}」`);
  if (!reason) return;
  try {
    await apiPost(`/api/announcements/${announcement.id}/reject`, { reason });
    toastSuccess('公告已驳回');
    notifyAdminTodoChanged({ refresh: true });
    await reload();
  } catch (error) {
    reportError(error, '公告驳回失败');
  }
}
