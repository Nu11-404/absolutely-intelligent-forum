/**
 * public/js/components/authModal.js
 * 登录 / 注册弹窗（数据驱动表单，登录与注册共用一套实现）。
 * 由 app.js 的 openLoginModal() 调用；成功后通过 onSuccess(user, tab) 交回主入口处理。
 */

import { el } from '../utils/dom.js';
import { api } from '../api/client.js';
import { openModal, closeTopModal } from './modal.js';

/** 表单字段定义（顺序即渲染顺序） */
const AUTH_FIELDS = {
  login: [
    { name: 'account', label: '账号', placeholder: '用户名 / 联系方式 / SYZ-1001', autocomplete: 'username' },
    { name: 'password', label: '密码', type: 'password', placeholder: '登录密码', autocomplete: 'current-password' }
  ],
  register: [
    { name: 'enroll_year', label: '入学年份', type: 'number', value: () => String(new Date().getFullYear()) },
    { name: 'class_name', label: '班级', placeholder: '如 3班', hint: '只填几班即可，年级由入学年份自动决定' },
    { name: 'real_name', label: '真实姓名', hint: '仅用于身份核验，不对外公开' },
    { name: 'username', label: '用户名', placeholder: '3~20 位字母 / 数字 / 下划线', autocomplete: 'username' },
    { name: 'contact', label: '联系方式', placeholder: '邮箱或 11 位手机号' },
    { name: 'password', label: '密码', type: 'password', placeholder: '8~64 位，需同时含字母与数字', autocomplete: 'new-password' },
    { name: 'nickname', label: '昵称（可选）', placeholder: '留空则与用户名相同' }
  ]
};

/** 校验并组装请求体；出错返回 { error } */
function collectPayload(tab, inputs) {
  const body = {};
  const specs = AUTH_FIELDS[tab];
  for (let i = 0; i < specs.length; i += 1) {
    const spec = specs[i];
    const value = String(inputs[spec.name].value || '').trim();
    if (spec.name === 'enroll_year') {
      const year = Number(value);
      if (!Number.isInteger(year) || year < 2000 || year > 2100) return { error: '入学年份需在 2000 ~ 2100 之间' };
      body.enroll_year = year;
      continue;
    }
    if (spec.name === 'nickname') {
      if (value) body.nickname = value;
      continue;
    }
    if (!value) return { error: '请填写「' + spec.label + '」' };
    body[spec.name] = value;
  }
  if (inputs.invite_code) {
    const inviteCode = String(inputs.invite_code.value || '').trim();
    if (!inviteCode) return { error: '内测期间必须填写邀请码' };
    body.invite_code = inviteCode;
  }
  return { body };
}

async function submitAuth(event, tab, inputs, errorBox, submit, context) {
  event.preventDefault();
  errorBox.classList.add('hidden');
  const collected = collectPayload(tab, inputs);
  if (collected.error) {
    errorBox.textContent = collected.error;
    errorBox.classList.remove('hidden');
    return;
  }
  const originalText = submit.textContent;
  submit.disabled = true;
  submit.textContent = tab === 'login' ? '登录中…' : '注册中…';
  try {
    const data = await api.post('/api/auth/' + tab, collected.body);
    closeTopModal();
    if (typeof context.onSuccess === 'function') {
      context.onSuccess(data && data.user ? data.user : null, tab);
    }
  } catch (error) {
    errorBox.textContent = (error && error.message) || '提交失败，请稍后再试';
    errorBox.classList.remove('hidden');
  } finally {
    submit.disabled = false;
    submit.textContent = originalText;
  }
}

/** 构建一个表单面板 */
function buildAuthPane(tab, context) {
  const inputs = {};
  const rows = AUTH_FIELDS[tab].map((spec) => {
    const control = el('input', {
      class: 'input',
      type: spec.type || 'text',
      placeholder: spec.placeholder || '',
      autocomplete: spec.autocomplete || 'off'
    });
    if (typeof spec.value === 'function') control.value = spec.value();
    inputs[spec.name] = control;
    const row = el('div', { class: 'form-field' }, [
      el('label', { class: 'form-label' }, spec.label),
      control
    ]);
    if (spec.hint) row.appendChild(el('div', { class: 'form-hint' }, spec.hint));
    return row;
  });
  if (tab === 'register' && context.betaMode) {
    const inviteInput = el('input', { class: 'input', type: 'text', placeholder: '内测邀请码' });
    inputs.invite_code = inviteInput;
    rows.push(el('div', { class: 'form-field' }, [
      el('label', { class: 'form-label' }, '邀请码'),
      inviteInput,
      el('div', { class: 'form-hint' }, '当前处于内测期，必须使用开发者发放的邀请码注册')
    ]));
  }
  const errorBox = el('div', { class: 'form-error hidden' });
  const submit = el('button', {
    class: 'btn btn-primary btn-block mt-4',
    type: 'submit'
  }, tab === 'login' ? '登录' : '注册并登录');
  return el('form', {
    class: 'form mt-4',
    onSubmit: (event) => submitAuth(event, tab, inputs, errorBox, submit, context)
  }, rows.concat([errorBox, submit]));
}

/**
 * 打开登录 / 注册弹窗
 * @param {{mode?:'login'|'register', betaMode?:boolean, registerOpen?:boolean, onSuccess?:Function}} options
 */
export function openAuthModal({ mode = 'login', betaMode = false, registerOpen = true, onSuccess = null } = {}) {
  const context = { betaMode, onSuccess };
  let currentTab = mode === 'register' && registerOpen ? 'register' : 'login';
  const loginPane = buildAuthPane('login', context);
  const registerPane = registerOpen ? buildAuthPane('register', context) : null;
  const tabBar = el('div', { class: 'flex gap-2 mt-2' });
  const tabDefs = registerOpen ? [{ key: 'login', label: '登录' }, { key: 'register', label: '注册' }] : [{ key: 'login', label: '登录' }];
  tabDefs.forEach((item) => {
    tabBar.appendChild(el('button', {
      class: 'chip',
      type: 'button',
      dataset: { tab: item.key },
      onClick: () => setTab(item.key)
    }, item.label));
  });

  const body = el('div', { class: 'form' }, [registerOpen ? tabBar : null, loginPane, registerPane]);
  const modal = openModal({
    title: 'Absolutely Intelligent Forum · 登录 / 注册',
    size: 'sm',
    body,
    footer: el('div', { class: 'form-hint' }, '登录状态保存在 HttpOnly Cookie 中，有效期为 30 天')
  });

  function setTab(next) {
    currentTab = next;
    loginPane.hidden = currentTab !== 'login';
    if (registerPane) registerPane.hidden = currentTab !== 'register';
    Array.prototype.forEach.call(tabBar.querySelectorAll('.chip'), (chip) => {
      chip.classList.toggle('is-active', chip.dataset.tab === currentTab);
    });
  }
  setTab(currentTab);
  return modal;
}
