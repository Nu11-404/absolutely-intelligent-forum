/**
 * public/js/components/modal.js
 * 弹窗门面：对外统一导出 openModal / closeTopModal / closeAllModals /
 * confirmDialog / promptDialog / openComposeModal / openMailboxModal /
 * openNicknameRequestModal / openCreateBoardModal / openJoinRequestsModal / openAnnouncementModal。
 * 内核见 modalCore.js，发帖弹窗见 composeModal.js。
 */

import { el, clear, formatTime } from '../utils/dom.js';
import { renderAvatar, renderIdentity } from './badgeRenderer.js';
import { api } from '../api/client.js';
import { store, setUser, openLoginModal } from '../app.js';
import { toastError, toastSuccess } from './toast.js';
import { openModal, closeTopModal, field, showFormError, hideFormError } from './modalCore.js';

export { openModal, closeTopModal, closeAllModals } from './modalCore.js';
export { openComposeModal } from './composeModal.js';

/** 确认框 → Promise<boolean> */
export function confirmDialog({
  title = '请确认',
  message = '',
  confirmText = '确定',
  cancelText = '取消',
  danger = false
} = {}) {
  return new Promise((resolve) => {
    let settled = false;
    const finish = (value) => {
      if (settled) return;
      settled = true;
      handle.close();
      resolve(value);
    };
    const body = el('div', { class: 'form' }, [
      el('p', { class: 'text-muted' }, String(message || '确定要执行该操作吗？'))
    ]);
    const footer = el('div', { class: 'flex gap-2' }, [
      el('button', { class: 'btn btn-ghost', type: 'button', onClick: () => finish(false) }, cancelText),
      el('button', {
        class: 'btn ' + (danger ? 'btn-danger' : 'btn-primary'),
        type: 'button',
        onClick: () => finish(true)
      }, confirmText)
    ]);
    const handle = openModal({
      title,
      body,
      footer,
      size: 'sm',
      onClose: () => {
        if (settled) return;
        settled = true;
        resolve(false);
      }
    });
  });
}

/** 输入框 → Promise<string|null> */
export function promptDialog({
  title = '请输入',
  label = '',
  placeholder = '',
  value = '',
  multiline = false,
  confirmText = '提交'
} = {}) {
  return new Promise((resolve) => {
    let settled = false;
    const input = multiline
      ? el('textarea', { class: 'textarea', rows: '5', placeholder: String(placeholder || '') })
      : el('input', { class: 'input', type: 'text', placeholder: String(placeholder || '') });
    input.value = String(value === null || value === undefined ? '' : value);
    const errorBox = el('div', { class: 'form-error hidden' });
    const finish = (result) => {
      if (settled) return;
      settled = true;
      handle.close();
      resolve(result);
    };
    const submit = () => {
      const text = String(input.value || '').trim();
      if (!text) {
        showFormError(errorBox, '内容不能为空');
        input.focus();
        return;
      }
      finish(text);
    };
    input.addEventListener('keydown', (event) => {
      if (multiline || event.key !== 'Enter') return;
      event.preventDefault();
      submit();
    });
    const body = el('div', { class: 'form' }, [label ? field(label, input) : input, errorBox]);
    const footer = el('div', { class: 'flex gap-2' }, [
      el('button', { class: 'btn btn-ghost', type: 'button', onClick: () => finish(null) }, '取消'),
      el('button', { class: 'btn btn-primary', type: 'button', onClick: submit }, confirmText)
    ]);
    const handle = openModal({
      title,
      body,
      footer,
      size: 'sm',
      onClose: () => {
        if (settled) return;
        settled = true;
        resolve(null);
      }
    });
  });
}

/** 开发者信箱提交弹窗（含「投递反馈」与「我的投递记录」双标签） */
export function openMailboxModal() {
  const subjectInput = el('input', { class: 'input', type: 'text', maxlength: '80', placeholder: '一句话说明问题类型' });
  const contentInput = el('textarea', { class: 'textarea', rows: '6', placeholder: '详细描述你遇到的问题、建议或举报内容…' });
  const errorBox = el('div', { class: 'form-error hidden' });
  const submitBtn = el('button', { class: 'btn btn-primary', type: 'button', onClick: () => submit() }, '发送');
  const closeBtn = el('button', { class: 'btn btn-ghost', type: 'button', onClick: () => closeTopModal() }, '取消');

  const composeTabBtn = el('button', { class: 'tab-btn is-active', type: 'button' }, '投递反馈');
  const historyTabBtn = el('button', { class: 'tab-btn', type: 'button' }, '我的投递记录');
  const tabBar = el('div', { class: 'tabs' }, [composeTabBtn, historyTabBtn]);

  const composePanel = el('div', { class: 'form' }, [
    field('主题', subjectInput),
    field('内容', contentInput, '开发者会尽快阅读并处理'),
    errorBox
  ]);
  const historyPanel = el('div', { class: 'mailbox-history-list', hidden: true });
  let historyLoading = false;

  async function loadHistory() {
    if (historyLoading) return;
    historyLoading = true;
    clear(historyPanel);
    historyPanel.appendChild(el('div', { class: 'empty-state' }, '加载投递记录中…'));
    try {
      const res = await api.get('/api/mailbox/mine');
      const items = Array.isArray(res && res.items) ? res.items : (Array.isArray(res) ? res : []);
      clear(historyPanel);
      if (!items.length) {
        historyPanel.appendChild(el('div', { class: 'empty-state' }, '暂无投递记录'));
        return;
      }
      items.forEach((item) => {
        const isRead = item.status === 'read';
        historyPanel.appendChild(el('div', { class: 'mailbox-history-item' }, [
          el('div', { class: 'row-between' }, [
            el('strong', null, String(item.subject || item.title || '无主题')),
            el('div', { class: 'row' }, [
              el('span', { class: 'muted' }, formatTime(item.created_at)),
              el('span', { class: 'badge ' + (isRead ? 'badge-read' : 'badge-unread') }, isRead ? '已读' : '未读')
            ])
          ]),
          el('div', { class: 'mailbox-history-content' }, String(item.content || ''))
        ]));
      });
    } catch (error) {
      clear(historyPanel);
      historyPanel.appendChild(el('div', { class: 'form-error' },
        error && error.message ? error.message : '加载投递记录失败，请稍后再试'));
    } finally {
      historyLoading = false;
    }
  }

  function switchTab(tab) {
    const isHistory = tab === 'history';
    composeTabBtn.classList.toggle('is-active', !isHistory);
    historyTabBtn.classList.toggle('is-active', isHistory);
    composePanel.hidden = isHistory;
    historyPanel.hidden = !isHistory;
    submitBtn.hidden = isHistory;
    closeBtn.textContent = isHistory ? '关闭' : '取消';
    if (isHistory) loadHistory();
  }

  composeTabBtn.addEventListener('click', () => switchTab('compose'));
  historyTabBtn.addEventListener('click', () => switchTab('history'));

  async function submit() {
    hideFormError(errorBox);
    const subject = subjectInput.value.trim();
    const content = contentInput.value.trim();
    if (!subject) {
      showFormError(errorBox, '请填写主题');
      subjectInput.focus();
      return;
    }
    if (!content) {
      showFormError(errorBox, '请填写内容');
      contentInput.focus();
      return;
    }
    submitBtn.disabled = true;
    submitBtn.textContent = '发送中…';
    try {
      await api.post('/api/mailbox', { subject, content });
      closeTopModal();
      toastSuccess('已发送给开发者，请耐心等待回复');
    } catch (error) {
      showFormError(errorBox, error && error.message ? error.message : '发送失败，请稍后再试');
    } finally {
      submitBtn.disabled = false;
      submitBtn.textContent = '发送';
    }
  }

  const body = el('div', { class: 'form' }, [tabBar, composePanel, historyPanel]);
  const footer = el('div', { class: 'flex gap-2' }, [closeBtn, submitBtn]);
  return openModal({ title: '开发者信箱', body, footer, size: 'lg' });
}

/** 昵称修改申请弹窗 */
export function openNicknameRequestModal(currentNickname = '', onSubmitted = null) {
  const input = el('input', { class: 'input', type: 'text', maxlength: '20', placeholder: '新的昵称（1~20 字）' });
  input.value = String(currentNickname === null || currentNickname === undefined ? '' : currentNickname);
  const errorBox = el('div', { class: 'form-error hidden' });
  const submitBtn = el('button', { class: 'btn btn-primary', type: 'button', onClick: () => submit() }, '提交申请');

  async function submit() {
    hideFormError(errorBox);
    const nickname = input.value.trim();
    if (nickname.length < 1 || nickname.length > 20) {
      showFormError(errorBox, '昵称长度需在 1~20 字之间');
      input.focus();
      return;
    }
    submitBtn.disabled = true;
    submitBtn.textContent = '提交中…';
    try {
      const data = await api.post('/api/users/me/nickname-request', { new_nickname: nickname });
      closeTopModal();
      if (data && data.applied) {
        if (data.user) setUser(data.user);
        toastSuccess('昵称已更新');
      } else {
        toastSuccess('改名申请已提交，等待开发者审核');
      }
      if (typeof onSubmitted === 'function') onSubmitted(data && data.request);
    } catch (error) {
      showFormError(errorBox, error && error.message ? error.message : '提交失败，请稍后再试');
    } finally {
      submitBtn.disabled = false;
      submitBtn.textContent = '提交申请';
    }
  }

  const body = el('div', { class: 'form' }, [
    field('当前昵称', el('div', { class: 'form-hint' }, String(currentNickname || '（未设置）'))),
    field('新昵称', input, '提交后需开发者审核，审核通过前昵称不会变化（管理员与开发者立即生效）'),
    errorBox
  ]);
  const footer = el('div', { class: 'flex gap-2' }, [
    el('button', { class: 'btn btn-ghost', type: 'button', onClick: () => closeTopModal() }, '取消'),
    submitBtn
  ]);
  return openModal({ title: '申请修改昵称', body, footer, size: 'sm' });
}

/** 申请创建自建吧（成员提交 → 开发者审批后上线） */
export function openCreateBoardModal({ onCreated = null } = {}) {
  if (!store.user) {
    openLoginModal();
    return null;
  }
  const nameInput = el('input', {
    class: 'input',
    type: 'text',
    maxlength: '20',
    placeholder: '2~20 个字，需全站唯一'
  });
  const nameError = el('div', { class: 'form-error hidden' });
  const descInput = el('textarea', {
    class: 'textarea',
    rows: '4',
    maxlength: '200',
    placeholder: '一句话介绍这个群组（选填）'
  });
  const descCounter = el('div', { class: 'form-hint' }, '0 / 200');
  const errorBox = el('div', { class: 'form-error hidden' });
  const submitBtn = el('button', {
    class: 'btn btn-primary',
    type: 'button',
    onClick: () => submit()
  }, '提交申请');

  descInput.addEventListener('input', () => {
    descCounter.textContent = String(descInput.value || '').length + ' / 200';
  });

  async function submit() {
    hideFormError(nameError);
    hideFormError(errorBox);
    const name = String(nameInput.value || '').trim();
    const description = String(descInput.value || '').trim();
    if (name.length < 2 || name.length > 20) {
      showFormError(nameError, '群组名称需 2~20 个字');
      nameInput.focus();
      return;
    }
    if (description.length > 200) {
      showFormError(errorBox, '简介不能超过 200 字');
      descInput.focus();
      return;
    }
    submitBtn.disabled = true;
    submitBtn.textContent = '提交中…';
    try {
      const data = await api.post('/api/boards', { name, description });
      closeTopModal();
      toastSuccess('申请已提交，等待开发者审批');
      if (typeof onCreated === 'function') onCreated(data && data.board ? data.board : null);
    } catch (error) {
      const code = error && error.code ? String(error.code) : '';
      if (code === 'BOARD_NAME_TAKEN') {
        showFormError(nameError, '该名称已被占用');
        nameInput.focus();
      } else if (code === 'BOARD_QUOTA_EXCEEDED') {
        showFormError(errorBox, '你已有一个自建吧（或正在审核中），暂不能再创建');
      } else {
        toastError(error && error.message ? error.message : '提交失败，请稍后再试');
      }
    } finally {
      submitBtn.disabled = false;
      submitBtn.textContent = '提交申请';
    }
  }

  const nameField = field('群组名称', nameInput);
  nameField.appendChild(nameError);
  const descField = field('一句话简介（选填）', descInput);
  descField.appendChild(descCounter);

  const body = el('div', { class: 'form' }, [
    nameField,
    descField,
    el('div', { class: 'form-hint' },
      '提交后需开发者审批通过才会上线；上线后由你管理，其他同学可自由加入/退出。每人最多同时拥有 1 个自建吧。'),
    errorBox
  ]);
  const footer = el('div', { class: 'flex gap-2' }, [
    el('button', { class: 'btn btn-ghost', type: 'button', onClick: () => closeTopModal() }, '取消'),
    submitBtn
  ]);
  return openModal({ title: '申请创建自建吧', body, footer, size: 'sm' });
}

/** 加入申请审批弹窗（版块创建者 / 版块管理员） */
export function openJoinRequestsModal({ board = null, onChanged = null } = {}) {
  if (!store.user) {
    openLoginModal();
    return null;
  }
  const boardId = Number(board && board.id) || 0;
  const boardName = String((board && board.name) || '版块');
  if (!boardId) {
    toastError('缺少版块信息，无法查看加入申请');
    return null;
  }

  const listBox = el('div', { class: 'form' });
  const reloadBtn = el('button', { class: 'btn btn-ghost btn-sm', type: 'button', onClick: () => load() }, '刷新');
  const footer = el('div', { class: 'flex gap-2' }, [
    reloadBtn,
    el('button', { class: 'btn btn-primary', type: 'button', onClick: () => closeTopModal() }, '关闭')
  ]);
  const modal = openModal({ title: boardName + ' · 加入申请', body: listBox, footer, size: 'lg' });

  function showLoading() {
    clear(listBox);
    const skeleton = el('div', { class: 'skeleton' });
    for (let i = 0; i < 3; i += 1) skeleton.appendChild(el('div', { class: 'skeleton-line' }));
    skeleton.appendChild(el('div', { class: 'skeleton-avatar mt-2' }));
    listBox.appendChild(skeleton);
  }

  function showEmpty() {
    clear(listBox);
    listBox.appendChild(el('div', { class: 'empty-state' }, [
      el('div', { class: 'empty-icon' }, '✓'),
      el('div', { class: 'empty-text' }, '暂无待处理的加入申请')
    ]));
  }

  async function decide(requestId, action, actionsBox) {
    const buttons = Array.prototype.slice.call(actionsBox.querySelectorAll('button'));
    buttons.forEach((button) => { button.disabled = true; });
    try {
      await api.post('/api/boards/' + boardId + '/join-requests/' + requestId, { action });
      clear(actionsBox);
      actionsBox.appendChild(el('span', { class: 'text-muted' }, action === 'approve' ? '已通过' : '已拒绝'));
      toastSuccess(action === 'approve' ? '已通过加入申请' : '已拒绝加入申请');
      if (typeof onChanged === 'function') onChanged();
    } catch (error) {
      buttons.forEach((button) => { button.disabled = false; });
      toastError(error && error.message ? error.message : '操作失败，请稍后再试');
    }
  }

  function buildRow(item) {
    const applicant = item && item.user ? item.user : null;
    const actionsBox = el('div', { class: 'flex gap-1' });
    const row = el('div', { class: 'flex flex-wrap gap-2 mt-2' }, [
      renderAvatar(applicant || { nickname: '?' }, 'xs'),
      el('div', { class: 'flex-wrap' }, [
        renderIdentity(applicant, { link: true, showCode: true }),
        el('div', { class: 'form-hint' }, '申请于 ' + formatTime(item && item.created_at))
      ]),
      el('div', { class: 'spacer' }),
      actionsBox
    ]);
    actionsBox.appendChild(el('button', {
      class: 'btn btn-primary btn-sm',
      type: 'button',
      onClick: () => decide(item && item.id, 'approve', actionsBox)
    }, '通过'));
    actionsBox.appendChild(el('button', {
      class: 'btn btn-ghost btn-sm',
      type: 'button',
      onClick: () => decide(item && item.id, 'reject', actionsBox)
    }, '拒绝'));
    return row;
  }

  async function load() {
    showLoading();
    reloadBtn.disabled = true;
    try {
      const data = await api.get('/api/boards/' + boardId + '/join-requests');
      const items = data && Array.isArray(data.items) ? data.items : [];
      if (!items.length) {
        showEmpty();
        return;
      }
      clear(listBox);
      items.forEach((item) => listBox.appendChild(buildRow(item)));
    } catch (error) {
      clear(listBox);
      listBox.appendChild(el('div', { class: 'form-error' },
        error && error.message ? error.message : '加入申请加载失败，请稍后重试'));
    } finally {
      reloadBtn.disabled = false;
    }
  }

  load();
  return modal;
}

/** 发布公告弹窗（管理员 / 开发者） */
export function openAnnouncementModal({ boardId = null, scope = 'board', onCreated = null } = {}) {
  const user = store.user;
  if (!user) {
    openLoginModal();
    return null;
  }
  if (user.role !== 'admin' && user.role !== 'developer') {
    toastError('没有权限发布公告');
    return null;
  }
  const isGlobal = scope === 'grade_level';
  const titleInput = el('input', {
    class: 'input',
    type: 'text',
    maxlength: '60',
    placeholder: '2~60 个字'
  });
  const contentInput = el('textarea', {
    class: 'textarea',
    rows: '6',
    maxlength: '10000',
    placeholder: '公告正文…'
  });
  const contentCounter = el('div', { class: 'form-hint' }, '0 / 10000');
  const scopeHint = el('div', { class: 'form-hint' },
    isGlobal ? '全年级/等级公告需开发者审批通过后才会展示' : '仅在本版块展示，发布后立即上线');
  const errorBox = el('div', { class: 'form-error hidden' });
  const submitBtn = el('button', {
    class: 'btn btn-primary',
    type: 'button',
    onClick: () => submit()
  }, '发布公告');

  contentInput.addEventListener('input', () => {
    contentCounter.textContent = String(contentInput.value || '').length + ' / 10000';
  });

  async function submit() {
    hideFormError(errorBox);
    const title = String(titleInput.value || '').trim();
    const content = String(contentInput.value || '').trim();
    if (title.length < 2 || title.length > 60) {
      showFormError(errorBox, '标题需 2~60 个字');
      titleInput.focus();
      return;
    }
    if (!content) {
      showFormError(errorBox, '正文不能为空');
      contentInput.focus();
      return;
    }
    if (!isGlobal && !boardId) {
      showFormError(errorBox, '缺少版块信息，无法发布版块公告');
      return;
    }
    submitBtn.disabled = true;
    submitBtn.textContent = '发布中…';
    try {
      const data = await api.post('/api/announcements', {
        board_id: isGlobal ? null : boardId,
        title,
        content,
        scope_type: isGlobal ? 'grade_level' : 'board'
      });
      const announcement = data && data.announcement ? data.announcement : null;
      if (isGlobal && announcement && announcement.status === 'pending') {
        toastSuccess('已提交，等待开发者审批');
      } else {
        toastSuccess('公告已发布');
      }
      closeTopModal();
      if (typeof onCreated === 'function') onCreated(announcement);
    } catch (error) {
      toastError(error && error.message ? error.message : '发布失败，请稍后再试');
    } finally {
      submitBtn.disabled = false;
      submitBtn.textContent = '发布公告';
    }
  }

  const body = el('div', { class: 'form' }, [
    field('标题', titleInput),
    scopeHint,
    field('正文', contentInput),
    contentCounter,
    errorBox
  ]);
  const footer = el('div', { class: 'flex gap-2' }, [
    el('button', { class: 'btn btn-ghost', type: 'button', onClick: () => closeTopModal() }, '取消'),
    submitBtn
  ]);
  return openModal({ title: isGlobal ? '发布全站公告' : '发布版块公告', body, footer, size: 'lg' });
}
