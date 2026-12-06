/**
 * public/js/views/adminUserPanel.js
 * 开发者后台 · 用户管控表格：真实姓名 / 入学年份 / 班级 / 联系方式仅开发者可见。
 * 行操作收进「进入主页 + 更多 ▾」二级菜单；顶部支持 搜索 / 角色 / 入学年份 / 班级 / 状态 / 排序。
 *
 * 接口：GET /api/admin/users、
 *      POST /api/admin/users/:id/{nickname,role,custom-title,freeze,reset-password}。
 */
import { store, navigate } from '../app.js';
import { clear } from '../utils/dom.js';
import { promptDialog, openModal, closeTopModal } from '../components/modal.js';
import { showFormError, hideFormError } from '../components/modalCore.js';
import { toastError, toastSuccess } from '../components/toast.js';
import { node, apiGet, apiPost, reportError, actionButton, dataTable } from './common.js';
import {
  panelCard, roleLabel, userStatusLabel, showSkeleton, showPanelError, confirmAction
} from './adminShared.js';

/**
 * 排序字段：值直接拼进 ?sort=，必须与后端 USER_SORT_COLUMNS 对齐
 * （code / exp / created_at / nickname / last_active；id 不在白名单 → 后端回落主键倒序，即「编号」）。
 */
const SORT_OPTIONS = [
  { value: 'id', label: '编号' },
  { value: 'exp', label: '经验' },
  { value: 'created_at', label: '注册时间' },
  { value: 'last_active', label: '最近活跃' }
];

/** 当前打开的行菜单（同一时刻只允许一个） */
let openRowMenu = null;
let menuCloseBound = false;

function closeRowMenu() {
  if (!openRowMenu) return;
  openRowMenu.menu.hidden = true;
  if (openRowMenu.trigger) openRowMenu.trigger.setAttribute('aria-expanded', 'false');
  openRowMenu = null;
}

/** 全局：点外部或按 Esc 关闭行菜单（只绑定一次） */
function bindMenuClose() {
  if (menuCloseBound) return;
  menuCloseBound = true;
  document.addEventListener('click', (event) => {
    if (!openRowMenu) return;
    if (openRowMenu.anchor && openRowMenu.anchor.contains(event.target)) return;
    closeRowMenu();
  });
  document.addEventListener('keydown', (event) => {
    if (event.key !== 'Escape' || !openRowMenu) return;
    closeRowMenu();
  });
}

export function buildUserPanel() {
  const { card, body } = panelCard(
    '用户管控',
    '搜索并管理全站账号：昵称、角色、自定头衔、密码与冻结状态（真实姓名仅开发者可见）'
  );

  const state = {
    page: 1, pageSize: 20, total: 0,
    q: '', role: '', status: '', enrollYear: '', className: '', sort: 'id', order: 'desc'
  };
  const tableSlot = node('div', { class: 'mt-2' });
  const countText = node('div', { class: 'form-hint mt-2' }, '共 0 位用户');
  const yearSelect = node('select', { class: 'select', 'aria-label': '按入学年份筛选' }, [
    node('option', { value: '' }, '全部年份')
  ]);

  const qInput = node('input', {
    class: 'input',
    type: 'text',
    placeholder: '编号 / 昵称 / 用户名 / 真实姓名',
    'aria-label': '搜索用户'
  });
  const roleSelect = node('select', { class: 'select', 'aria-label': '角色筛选' }, [
    node('option', { value: '' }, '全部角色'),
    node('option', { value: 'developer' }, '开发者'),
    node('option', { value: 'admin' }, '管理员'),
    node('option', { value: 'member' }, '成员')
  ]);
  const classInput = node('input', {
    class: 'input',
    type: 'text',
    placeholder: '班级（模糊匹配）',
    'aria-label': '按班级筛选'
  });
  const statusSelect = node('select', { class: 'select', 'aria-label': '状态筛选' }, [
    node('option', { value: '' }, '全部状态'),
    node('option', { value: 'active' }, '正常'),
    node('option', { value: 'frozen' }, '冻结')
  ]);
  const sortSelect = node('select', { class: 'select', 'aria-label': '排序字段' },
    SORT_OPTIONS.map((item) => node('option', { value: item.value }, item.label)));
  const orderButton = actionButton('↓ 降序', {
    variant: 'ghost',
    onClick: () => {
      state.order = state.order === 'desc' ? 'asc' : 'desc';
      orderButton.textContent = state.order === 'desc' ? '↓ 降序' : '↑ 升序';
      state.page = 1;
      load();
    }
  });
  orderButton.classList.add('btn-sm');
  orderButton.setAttribute('aria-label', '切换升降序');

  const searchButton = actionButton('搜索', {
    variant: 'primary',
    onClick: () => {
      state.page = 1;
      load();
    }
  });
  const resetButton = actionButton('重置', {
    variant: 'ghost',
    onClick: () => {
      qInput.value = '';
      roleSelect.value = '';
      yearSelect.value = '';
      classInput.value = '';
      statusSelect.value = '';
      sortSelect.value = 'id';
      state.order = 'desc';
      orderButton.textContent = '↓ 降序';
      state.page = 1;
      load();
    }
  });

  body.appendChild(node('div', { class: 'search-inline' }, [
    qInput, roleSelect, searchButton, resetButton
  ]));
  body.appendChild(node('div', { class: 'search-inline mt-2' }, [
    yearSelect, classInput, statusSelect, sortSelect, orderButton
  ]));
  body.appendChild(countText);
  body.appendChild(tableSlot);

  /** 用当前页数据里出现的年份重建年份下拉（保留已选值） */
  function refreshYearOptions(users) {
    const current = yearSelect.value;
    const years = Array.from(new Set(users
      .map((user) => String(user.enroll_year || '').trim())
      .filter(Boolean)))
      .sort((a, b) => Number(b) - Number(a));
    clear(yearSelect);
    yearSelect.appendChild(node('option', { value: '' }, '全部年份'));
    years.forEach((year) => {
      yearSelect.appendChild(node('option', { value: year }, year + ' 级'));
    });
    yearSelect.value = years.indexOf(current) >= 0 ? current : '';
  }

  async function load() {
    state.q = qInput.value.trim();
    state.role = roleSelect.value;
    state.status = statusSelect.value;
    state.enrollYear = yearSelect.value;
    state.className = classInput.value.trim();
    state.sort = sortSelect.value || 'id';
    showSkeleton(tableSlot, 2);
    const query = new URLSearchParams();
    query.set('page', String(state.page));
    query.set('pageSize', String(state.pageSize));
    if (state.q) query.set('q', state.q);
    if (state.role) query.set('role', state.role);
    if (state.status) query.set('status', state.status);
    if (state.enrollYear) query.set('enroll_year', state.enrollYear);
    if (state.className) query.set('class_name', state.className);
    query.set('sort', state.sort);
    query.set('order', state.order);
    try {
      const data = await apiGet('/api/admin/users?' + query.toString());
      const items = (data && data.items) || [];
      state.total = Number(data && data.total) || items.length;
      countText.textContent = '共 ' + state.total + ' 位用户';
      refreshYearOptions(items);
      clear(tableSlot);
      tableSlot.appendChild(buildUserTable(items, load));
      tableSlot.appendChild(buildPager(state, load));
    } catch (error) {
      showPanelError(tableSlot, '用户列表加载失败', error);
    }
  }

  bindMenuClose();
  load();
  return card;
}

function buildUserTable(users, reload) {
  return dataTable(
    ['编号', '用户名', '真实姓名', '昵称', '班级', '角色', '状态', '操作'],
    users.map((user) => [
      node('span', { class: 'badge badge-code' }, String(user.code || '')),
      String(user.username || ''),
      String(user.real_name || ''),
      String(user.nickname || ''),
      formatClassCell(user),
      roleLabel(user.role),
      userStatusLabel(user.status),
      buildRowActions(user, reload)
    ]),
    '没有匹配的用户'
  );
}

/** 剥离 class_name 里的年级前缀，只保留班号：「2025级（1）班」→「1班」「高二(3)班」→「3班」 */
function normalizeClassName(raw) {
  let name = String(raw || '').trim();
  if (!name) return '';
  const gradePrefix = /^(?:高一|高二|高三|初一|初二|初三|小学|初中|高中|一年级)/;
  let guard = 0;
  while (gradePrefix.test(name) && guard < 5) {
    name = name.replace(gradePrefix, '').trim();
    guard += 1;
  }
  name = name.replace(/^[（(]\s*20\d{2}\s*[）)]\s*[级届]?/, '');
  name = name.replace(/^20\d{2}\s*[级届]/, '');
  name = name.replace(/[（(]\s*(\d+)\s*[）)]/g, '$1').trim();
  if (name && !name.endsWith('班')) name = name + '班';
  return name;
}

/** 班级单元格：先剥离 class_name 年级前缀，再用 enroll_year 拼「xxxx级」 */
function formatClassCell(user) {
  const year = String(user.enroll_year || '').trim();
  const className = normalizeClassName(user.class_name);
  if (!year) return className;
  const yearText = year.includes('级') ? year : year + '级';
  return className ? yearText + ' ' + className : yearText;
}

/** 行操作：一个主按钮 + 一个「更多 ▾」二级菜单 */
function buildRowActions(user, reload) {
  const group = node('div', { class: 'action-group' });
  group.appendChild(actionButton('进入主页', {
    variant: 'ghost',
    onClick: () => navigate('/u/' + encodeURIComponent(user.code))
  }));
  group.appendChild(buildMoreMenu(user, reload));
  return group;
}

function buildMoreMenu(user, reload) {
  const anchor = node('div', { style: 'position:relative' });
  const trigger = node('button', {
    class: 'btn btn-ghost btn-sm',
    type: 'button',
    'aria-haspopup': 'true',
    'aria-expanded': 'false'
  }, '更多 ▾');
  const menu = node('div', {
    class: 'card',
    role: 'menu',
    style: 'position:absolute;right:0;top:100%;z-index:20;min-width:150px;padding:6px;display:flex;flex-direction:column;gap:4px'
  });
  menu.hidden = true;

  const isSelf = Boolean(store.user && store.user.id === user.id);
  const isDeveloperRow = user.role === 'developer';

  const items = [];
  // 开发者账号（含自己）不可改昵称：后端返回 403 CANNOT_RENAME_DEVELOPER，这里直接不渲染入口
  if (!isDeveloperRow && !isSelf) {
    items.push({ label: '改昵称', onClick: () => changeNickname(user, reload) });
  }
  items.push({ label: '自定头衔', onClick: () => changeCustomTitle(user, reload) });
  if (!isSelf && !isDeveloperRow) {
    if (user.role === 'admin') {
      items.push({ label: '降为成员', onClick: () => changeRole(user, 'member', reload) });
    } else if (user.role === 'member') {
      items.push({ label: '设为管理员', onClick: () => changeRole(user, 'admin', reload) });
    }
  }
  items.push({ label: '重置密码', danger: true, onClick: () => resetUserPassword(user) });
  if (!isSelf && !isDeveloperRow) {
    items.push({
      label: user.status === 'frozen' ? '解冻账号' : '冻结账号',
      danger: user.status !== 'frozen',
      onClick: () => setFrozen(user, user.status !== 'frozen', reload)
    });
  }

  items.forEach((item) => {
    const button = node('button', {
      class: 'btn btn-ghost btn-sm',
      type: 'button',
      role: 'menuitem',
      style: 'justify-content:flex-start;text-align:left' + (item.danger ? ';color:var(--c-danger)' : '')
    }, item.label);
    button.addEventListener('click', (event) => {
      event.stopPropagation();
      closeRowMenu();
      item.onClick();
    });
    menu.appendChild(button);
  });

  trigger.addEventListener('click', (event) => {
    event.stopPropagation();
    const willOpen = menu.hidden;
    closeRowMenu();
    if (!willOpen) return;
    menu.hidden = false;
    trigger.setAttribute('aria-expanded', 'true');
    openRowMenu = { menu, trigger, anchor };
  });

  anchor.appendChild(trigger);
  anchor.appendChild(menu);
  return anchor;
}

/* ------------------------------------------------------------------ */
/* 重置密码：开发者手填新密码 → 成功后整体替换为结果区                  */
/* ------------------------------------------------------------------ */

/** 密码规则（与后端一致）：8 ~ 32 位，且同时包含字母与数字 */
function checkNewPassword(password, confirm) {
  const value = String(password || '');
  if (value.length < 8 || value.length > 32) return { valid: false, reason: '新密码需为 8 ~ 32 位' };
  if (!/[A-Za-z]/.test(value) || !/[0-9]/.test(value)) return { valid: false, reason: '新密码需同时包含字母与数字' };
  if (String(confirm || '') !== value) return { valid: false, reason: '两次输入的密码不一致' };
  return { valid: true, reason: '' };
}

/** 「随机生成」候选值：仅填充输入框，默认不自动生成 */
function generatePasswordValue(length = 12) {
  const letters = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnpqrstuvwxyz';
  const digits = '23456789';
  const pool = letters + digits;
  const chars = [];
  for (let i = 0; i < length; i += 1) {
    chars.push(pool.charAt(Math.floor(Math.random() * pool.length)));
  }
  chars[0] = letters.charAt(Math.floor(Math.random() * letters.length));
  chars[1] = digits.charAt(Math.floor(Math.random() * digits.length));
  return chars.join('');
}

/** 「显示 / 隐藏」切换：把输入框 type 在 password / text 之间切换 */
function buildPasswordVisibilityToggle(input) {
  const button = node('button', {
    class: 'btn btn-ghost btn-sm',
    type: 'button',
    'aria-pressed': 'false'
  }, '显示');
  button.addEventListener('click', () => {
    const reveal = input.type === 'password';
    input.type = reveal ? 'text' : 'password';
    button.textContent = reveal ? '隐藏' : '显示';
    button.setAttribute('aria-pressed', reveal ? 'true' : 'false');
  });
  return button;
}

/** 重置密码：表单弹窗（信息区 + 两个密码框 + 实时校验） */
function resetUserPassword(user) {
  const passwordInput = node('input', {
    class: 'input',
    type: 'password',
    placeholder: '8 ~ 32 位，需含字母与数字',
    'aria-label': '新密码',
    autocomplete: 'new-password'
  });
  const confirmInput = node('input', {
    class: 'input',
    type: 'password',
    placeholder: '再次输入新密码',
    'aria-label': '确认新密码',
    autocomplete: 'new-password'
  });
  const ruleHint = node('div', { class: 'form-hint' }, '密码需为 8 ~ 32 位，且同时包含字母与数字');
  const formError = node('div', { class: 'form-error hidden' });
  const randomButton = actionButton('随机生成', {
    variant: 'ghost',
    onClick: () => {
      const generated = generatePasswordValue(12);
      passwordInput.value = generated;
      confirmInput.value = generated;
      hideFormError(formError);
      syncValidation();
    }
  });
  randomButton.classList.add('btn-sm');
  const submitButton = actionButton('确认重置', {
    variant: 'primary',
    disabled: true,
    onClick: () => submitReset()
  });
  let handle = null;

  /** 实时校验：不满足时禁用「确认重置」并说明原因 */
  function syncValidation() {
    const result = checkNewPassword(passwordInput.value, confirmInput.value);
    submitButton.disabled = !result.valid;
    ruleHint.textContent = result.valid ? '密码符合要求，可以重置' : result.reason;
  }

  async function submitReset() {
    const result = checkNewPassword(passwordInput.value, confirmInput.value);
    if (!result.valid) {
      showFormError(formError, result.reason);
      return;
    }
    hideFormError(formError);
    const originalText = submitButton.textContent;
    submitButton.disabled = true;
    submitButton.textContent = '重置中…';
    try {
      const data = await apiPost('/api/admin/users/' + user.id + '/reset-password', { password: passwordInput.value });
      const updatedAt = data && data.updated_at ? String(data.updated_at) : '';
      showResetResult(handle, user, passwordInput.value, updatedAt);
      toastSuccess('密码已重置');
    } catch (error) {
      showFormError(formError, error && error.message ? String(error.message) : '重置密码失败，请稍后再试');
      submitButton.disabled = false;
      submitButton.textContent = originalText;
    }
  }

  passwordInput.addEventListener('input', () => {
    hideFormError(formError);
    syncValidation();
  });
  confirmInput.addEventListener('input', () => {
    hideFormError(formError);
    syncValidation();
  });

  const body = node('div', { class: 'form' }, [
    node('div', null, [
      node('div', { class: 'form-hint' }, '当前密码：已加密存储（PBKDF2 单向哈希，无法查看原文）'),
      node('div', { class: 'form-hint' }, '上次修改：' + (user.password_updated_at ? String(user.password_updated_at) : '未知')),
      node('div', { class: 'form-hint text-muted' }, '重置后该用户所有设备会被强制下线，请把新密码转告本人。')
    ]),
    node('div', { class: 'form-field' }, [
      node('label', { class: 'form-label' }, '新密码'),
      node('div', { class: 'flex gap-2' }, [passwordInput, buildPasswordVisibilityToggle(passwordInput)])
    ]),
    node('div', { class: 'form-field' }, [
      node('label', { class: 'form-label' }, '确认新密码'),
      node('div', { class: 'flex gap-2' }, [confirmInput, buildPasswordVisibilityToggle(confirmInput)])
    ]),
    node('div', { class: 'flex gap-2' }, [randomButton]),
    ruleHint,
    formError
  ]);
  const footer = node('div', { class: 'flex gap-2' }, [
    actionButton('取消', { variant: 'ghost', onClick: () => closeTopModal() }),
    submitButton
  ]);
  handle = openModal({
    title: '重置密码 · ' + String(user.nickname || '') + '（' + String(user.code || '') + '）',
    body,
    footer,
    size: 'sm'
  });
  syncValidation();
  return handle;
}

/** 成功结果：整体替换弹窗内容，只保留一处密码文本（不再有 input） */
function showResetResult(handle, user, password, updatedAt) {
  if (!handle || !handle.element) return;
  const passwordEl = node('div', {
    class: 'badge badge-code',
    style: 'display:block;margin:12px 0;padding:14px 16px;font-size:var(--fs-2xl);letter-spacing:3px;user-select:all;text-align:center'
  }, password);
  const resultBody = node('div', { class: 'form' }, [
    node('div', { class: 'form-hint' }, '用户 ' + String(user.nickname || '') + '（' + String(user.code || '') + '）的新密码：'),
    passwordEl,
    node('div', { class: 'form-hint' }, '该用户所有设备已下线，请转告本人'),
    node('div', { class: 'form-hint' }, updatedAt
      ? '本次修改时间：' + updatedAt
      : '密码已加密存储，关闭后将无法再次查看')
  ]);
  const resultFooter = node('div', { class: 'flex gap-2' }, [
    actionButton('复制', { variant: 'primary', onClick: () => copyPassword(password, passwordEl) }),
    actionButton('关闭', { variant: 'ghost', onClick: () => closeTopModal() })
  ]);
  const bodyEl = handle.element.querySelector('.modal-body');
  const footerEl = handle.element.querySelector('.modal-footer');
  if (bodyEl) {
    clear(bodyEl);
    bodyEl.appendChild(resultBody);
  }
  if (footerEl) {
    clear(footerEl);
    footerEl.appendChild(resultFooter);
  }
}

/** 复制密码：优先剪贴板，失败回退为选中文本 */
async function copyPassword(password, codeEl) {
  const text = String(password || '');
  if (!text) {
    toastError('没有可复制的密码');
    return;
  }
  try {
    if (typeof navigator !== 'undefined' && navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
      await navigator.clipboard.writeText(text);
      toastSuccess('密码已复制');
      return;
    }
  } catch (error) {
    /* 权限被拒 → 回退选中 */
  }
  try {
    const range = document.createRange();
    range.selectNodeContents(codeEl);
    const selection = window.getSelection();
    selection.removeAllRanges();
    selection.addRange(range);
    toastSuccess('密码已选中，请按 Ctrl+C 复制');
  } catch (error) {
    toastError('复制失败，请手动选中密码');
  }
}

async function changeNickname(user, reload) {
  const nickname = await promptDialog({
    title: '修改「' + user.nickname + '」的昵称',
    label: '新昵称（1 ~ 20 字）',
    value: String(user.nickname || ''),
    confirmText: '保存'
  });
  if (nickname === null) return;
  const value = nickname.trim();
  if (value.length < 1 || value.length > 20) {
    toastError('昵称长度需在 1 ~ 20 个字符之间');
    return;
  }
  try {
    await apiPost('/api/admin/users/' + user.id + '/nickname', { nickname: value });
    toastSuccess('昵称已更新');
    await reload();
  } catch (error) {
    reportError(error, '修改昵称失败');
  }
}

async function changeCustomTitle(user, reload) {
  const title = await promptDialog({
    title: '为「' + user.nickname + '」设置自定头衔',
    label: '自定头衔（留空则清除）',
    value: String(user.custom_title || ''),
    confirmText: '保存'
  });
  if (title === null) return;
  try {
    await apiPost('/api/admin/users/' + user.id + '/custom-title', { title: title.trim() });
    toastSuccess(title.trim() ? '自定头衔已更新' : '自定头衔已清除');
    await reload();
  } catch (error) {
    reportError(error, '设置自定头衔失败');
  }
}

async function changeRole(user, role, reload) {
  const label = role === 'admin' ? '管理员' : '成员';
  try {
    await apiPost('/api/admin/users/' + user.id + '/role', { role });
    toastSuccess('已将 ' + user.nickname + ' 设为' + label);
    await reload();
  } catch (error) {
    reportError(error, '修改角色失败');
  }
}

async function setFrozen(user, frozen, reload) {
  if (frozen) {
    const confirmed = await confirmAction(
      '冻结账号',
      '确定冻结「' + user.nickname + '」吗？冻结后该账号将无法登录与发言。'
    );
    if (!confirmed) return;
  }
  try {
    await apiPost('/api/admin/users/' + user.id + '/freeze', { frozen });
    toastSuccess(frozen ? '账号已冻结' : '账号已解冻');
    await reload();
  } catch (error) {
    reportError(error, '账号状态修改失败');
  }
}

function buildPager(state, reload) {
  const totalPages = Math.max(1, Math.ceil(state.total / state.pageSize));
  const prev = actionButton('上一页', {
    variant: 'ghost',
    disabled: state.page <= 1,
    onClick: () => {
      state.page = Math.max(1, state.page - 1);
      reload();
    }
  });
  const next = actionButton('下一页', {
    variant: 'ghost',
    disabled: state.page >= totalPages,
    onClick: () => {
      state.page = Math.min(totalPages, state.page + 1);
      reload();
    }
  });
  return node('div', { class: 'action-group mt-4' }, [
    prev,
    node('span', { class: 'text-muted' },
      '第 ' + state.page + ' / ' + totalPages + ' 页 · 共 ' + state.total + ' 位用户'),
    next
  ]);
}
