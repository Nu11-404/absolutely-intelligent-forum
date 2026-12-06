/**
 * public/js/views/profileSecurity.js
 * 账号安全区块：昵称修改申请、修改密码、我的改名申请记录。
 *
 * 接口：POST /api/users/me/nickname-request、GET /api/users/me/nickname-requests、
 *       POST /api/auth/password。
 */
import { store, setUser } from '../app.js';
import { clear, formatDate } from '../utils/dom.js';
import { toastError, toastSuccess } from '../components/toast.js';
import { renderIdentity } from '../components/badgeRenderer.js';
import {
  node, apiGet, apiPost, reportError, skeletonCards, emptyState, formField, dataTable
} from './common.js';

const REQUEST_STATUS = { pending: '待审核', approved: '已通过', rejected: '已驳回' };

/** 开发者 / 管理员改名免审批，直接生效 */
function canChangeNicknameDirectly() {
  return Boolean(store.user && (store.user.role === 'developer' || store.user.role === 'admin'));
}

/** 昵称修改申请卡片；onSubmitted 用于刷新申请记录 */
export function buildNicknameCard(user, onSubmitted = null) {
  const locked = Boolean(user.nickname_locked);
  const direct = canChangeNicknameDirectly();
  const card = node('section', { class: 'card' });
  card.appendChild(node('div', { class: 'card-header' }, [
    node('div', { class: 'card-title' }, direct ? '修改昵称' : '昵称修改申请')
  ]));
  const body = node('div', { class: 'card-body form' });
  card.appendChild(body);

  const input = node('input', {
    class: 'input',
    type: 'text',
    placeholder: '输入新的昵称（1 ~ 20 字）',
    'aria-label': '新昵称'
  });
  if (locked) input.disabled = true;
  const submit = node('button', { class: 'btn btn-primary', type: 'button' },
    direct ? '立即生效' : '提交申请');
  if (locked) submit.disabled = true;
  submit.addEventListener('click', () => submitNicknameRequest(input, submit, onSubmitted));

  body.appendChild(node('div', { class: 'flex flex-wrap gap-1' }, [
    renderIdentity(user, { showCode: true })
  ]));
  let inputHint = '提交后需要开发者审核通过才会生效';
  if (locked) inputHint = '昵称已被开发者锁定，暂不可修改';
  else if (direct) inputHint = '开发者 / 管理员修改昵称立即生效';
  body.appendChild(node('div', { class: 'form-row' }, [
    formField('当前昵称', node('div', { class: 'text-muted' }, String(user.nickname || ''))),
    formField(direct ? '新昵称' : '申请新昵称', input, inputHint)
  ]));
  body.appendChild(node('div', { class: 'action-group' }, [submit]));
  return card;
}

async function submitNicknameRequest(input, button, onSubmitted) {
  const value = input.value.trim();
  if (value.length < 1 || value.length > 20) {
    toastError('昵称长度需在 1 ~ 20 个字符之间');
    return;
  }
  button.disabled = true;
  try {
    const data = await apiPost('/api/users/me/nickname-request', { new_nickname: value });
    const applied = Boolean(data && data.applied);
    if (applied) {
      // 开发者 / 管理员：直接生效，刷新 store 与顶栏 / 右栏
      if (data && data.user) setUser(data.user);
      toastSuccess('昵称已更新');
    } else {
      // 普通成员：进入开发者审核队列
      toastSuccess('申请已提交，请等待开发者审核');
    }
    input.value = '';
    if (typeof onSubmitted === 'function') await onSubmitted();
  } catch (error) {
    reportError(error, '提交失败');
  } finally {
    button.disabled = false;
  }
}

/** 修改密码卡片：POST /api/auth/password */
export function buildPasswordCard() {
  const card = node('section', { class: 'card' });
  card.appendChild(node('div', { class: 'card-header' }, [
    node('div', { class: 'card-title' }, '修改密码')
  ]));
  const body = node('div', { class: 'card-body form' });
  card.appendChild(body);

  const oldInput = node('input', { class: 'input', type: 'password', placeholder: '当前密码', 'aria-label': '当前密码' });
  const newInput = node('input', { class: 'input', type: 'password', placeholder: '新密码（8 ~ 64 位，含字母与数字）', 'aria-label': '新密码' });
  const confirmInput = node('input', { class: 'input', type: 'password', placeholder: '再次输入新密码', 'aria-label': '确认新密码' });
  const submit = node('button', { class: 'btn btn-primary', type: 'button' }, '修改密码');
  submit.addEventListener('click', () => submitPassword({ oldInput, newInput, confirmInput }, submit));

  body.appendChild(formField('当前密码', oldInput));
  body.appendChild(node('div', { class: 'form-row' }, [
    formField('新密码', newInput, '至少 8 位，且同时包含字母与数字'),
    formField('确认新密码', confirmInput)
  ]));
  body.appendChild(node('div', { class: 'action-group' }, [submit]));
  return card;
}

async function submitPassword(inputs, button) {
  const oldPassword = inputs.oldInput.value;
  const newPassword = inputs.newInput.value;
  const confirmPassword = inputs.confirmInput.value;
  if (!oldPassword) {
    toastError('请输入当前密码');
    return;
  }
  if (newPassword.length < 8 || newPassword.length > 64) {
    toastError('新密码长度需在 8 ~ 64 位之间');
    return;
  }
  if (!/[A-Za-z]/.test(newPassword) || !/[0-9]/.test(newPassword)) {
    toastError('新密码必须同时包含字母与数字');
    return;
  }
  if (newPassword !== confirmPassword) {
    toastError('两次输入的新密码不一致');
    return;
  }
  button.disabled = true;
  try {
    await apiPost('/api/auth/password', { old_password: oldPassword, new_password: newPassword });
    inputs.oldInput.value = '';
    inputs.newInput.value = '';
    inputs.confirmInput.value = '';
    toastSuccess('密码已修改');
  } catch (error) {
    reportError(error, '修改密码失败');
  } finally {
    button.disabled = false;
  }
}

/**
 * 我的改名申请记录卡片
 * @returns {Promise<HTMLElement>} 卡片节点（由 profileSettings 统一放进栅格）
 */
export async function buildRequestCard() {
  const card = node('section', { class: 'card' });
  card.appendChild(node('div', { class: 'card-header' }, [
    node('div', { class: 'card-title' }, '我的改名申请记录')
  ]));
  const body = node('div', { class: 'card-body' }, skeletonCards(1));
  card.appendChild(body);

  try {
    const data = await apiGet('/api/users/me/nickname-requests');
    const requests = (data && data.items) || [];
    clear(body);
    body.appendChild(dataTable(
      ['提交时间', '原昵称', '新昵称', '状态', '审核意见'],
      requests.map((request) => [
        request.created_at ? formatDate(request.created_at) : '',
        String(request.old_nickname || ''),
        String(request.new_nickname || ''),
        REQUEST_STATUS[request.status] || String(request.status || ''),
        String(request.review_note || '—')
      ]),
      '还没有提交过改名申请'
    ));
  } catch (error) {
    clear(body);
    body.appendChild(emptyState('改名申请记录加载失败'));
    reportError(error, '改名申请记录加载失败');
  }
  return card;
}
