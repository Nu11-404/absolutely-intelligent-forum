/**
 * public/js/views/adminGrantPanel.js
 * 开发者后台 · 授权（均为全站生效，与具体版块无关）：
 *   1. 全区管理员 —— users.role = admin（POST /api/admin/users/:id/role）
 *   2. 全局字体   —— users.special_font_style（POST /api/admin/global-grants {user_id, font_style}）
 *   3. 授权总览   —— GET /api/admin/global-grants → { admins, fonts }
 */
import { clear } from '../utils/dom.js';
import { toastError, toastSuccess } from '../components/toast.js';
import {
  node, apiGet, apiPost, reportError, actionButton, formField, FONT_STYLES
} from './common.js';
import { panelCard, buildUserSearch, FONT_LABELS } from './adminShared.js';

/** 每个总览列表最多展示的 chip 数 */
const GRANT_CHIP_LIMIT = 10;

function roleText(role) {
  if (role === 'developer') return '开发者';
  if (role === 'admin') return '管理员';
  return '成员';
}

function fontText(style) {
  if (!style) return '无';
  return FONT_LABELS[style] || style;
}

export async function buildGrantPanel() {
  const { card, body } = panelCard(
    '全区管理员 / 全局字体授权',
    '授予全局管理员权限，或为成员发放全站生效的专属发文字体'
  );

  // 全局授权接口（GET 用于总览，POST 用于字体；不可用时按钮置灰）
  let grantsData = { admins: [], fonts: [] };
  let globalReady = false;
  try {
    const data = await apiGet('/api/admin/global-grants');
    grantsData = {
      admins: Array.isArray(data && data.admins) ? data.admins : [],
      fonts: Array.isArray(data && data.fonts) ? data.fonts : []
    };
    globalReady = true;
  } catch (error) {
    grantsData = { admins: [], fonts: [] };
    globalReady = false;
  }

  const current = { user: null, fontStyle: null };
  const statusLine = node('div', { class: 'text-muted mt-2' }, '尚未选择目标用户');
  const roleLine = node('div', { class: 'form-hint' }, '角色：—');
  const fontLine = node('div', { class: 'form-hint' }, '专属字体：—');

  const chipsBox = node('div', { class: 'mt-2' });
  const adminListSlot = node('div', { class: 'flex flex-wrap gap-1' });
  const fontListSlot = node('div', { class: 'flex flex-wrap gap-1 mt-2' });
  const adminListTitle = node('div', { class: 'form-hint' }, '全区管理员（0）');
  const fontListTitle = node('div', { class: 'form-hint' }, '全局字体（0）');

  function findFontEntry(userId) {
    const list = Array.isArray(grantsData.fonts) ? grantsData.fonts : [];
    return list.find((item) => Number(item.id) === Number(userId)) || null;
  }

  function paintStatus() {
    const user = current.user;
    roleLine.textContent = '角色：' + (user ? roleText(user.role) : '—');
    fontLine.textContent = '专属字体：' + (user ? fontText(current.fontStyle) : '—');
  }

  /** 选中用户：同步状态行并把对应 chip 高亮 */
  function selectUser(user) {
    if (!user) return;
    current.user = user;
    const entry = findFontEntry(user.id);
    current.fontStyle = entry ? (entry.special_font_style || null) : (user.special_font_style || null);
    statusLine.textContent = '已选择：' + String(user.nickname || '') + '（' + String(user.code || '') + '）';
    paintStatus();
    markActiveChips();
  }

  function markActiveChips() {
    const activeId = current.user ? Number(current.user.id) : 0;
    Array.prototype.forEach.call(chipsBox.querySelectorAll('.chip[data-user-id]'), (chip) => {
      chip.classList.toggle('is-active', Number(chip.dataset.userId) === activeId);
    });
  }

  function buildGrantChip(user, kind) {
    const label = kind === 'font'
      ? String(user.nickname || '') + '（' + fontText(user.special_font_style) + '）'
      : String(user.nickname || '');
    const chip = node('button', {
      class: 'chip',
      type: 'button',
      title: String(user.code || ''),
      'aria-label': '选择用户 ' + String(user.nickname || ''),
      dataset: { userId: String(user.id) }
    }, label);
    chip.addEventListener('click', () => selectUser(user));
    return chip;
  }

  /** 重绘两个授权总览列表 */
  function renderGrants() {
    const admins = Array.isArray(grantsData.admins) ? grantsData.admins : [];
    const fonts = Array.isArray(grantsData.fonts) ? grantsData.fonts : [];
    adminListTitle.textContent = '全区管理员（' + admins.length + '）';
    fontListTitle.textContent = '全局字体（' + fonts.length + '）';
    clear(adminListSlot);
    clear(fontListSlot);
    if (!admins.length) adminListSlot.appendChild(node('span', { class: 'text-muted' }, '暂无全区管理员'));
    admins.slice(0, GRANT_CHIP_LIMIT).forEach((user) => adminListSlot.appendChild(buildGrantChip(user, 'admin')));
    if (!fonts.length) fontListSlot.appendChild(node('span', { class: 'text-muted' }, '暂无字体授权'));
    fonts.slice(0, GRANT_CHIP_LIMIT).forEach((user) => fontListSlot.appendChild(buildGrantChip(user, 'font')));
    markActiveChips();
  }

  /** 重新拉取总览（授权变更后调用），并同步当前用户的字体显示 */
  async function reloadGrants() {
    try {
      const data = await apiGet('/api/admin/global-grants');
      grantsData = {
        admins: Array.isArray(data && data.admins) ? data.admins : [],
        fonts: Array.isArray(data && data.fonts) ? data.fonts : []
      };
      globalReady = true;
    } catch (error) {
      /* 保留旧数据 */
    }
    renderGrants();
    if (current.user) {
      const entry = findFontEntry(current.user.id);
      current.fontStyle = entry ? (entry.special_font_style || null) : null;
      paintStatus();
    }
  }

  const search = buildUserSearch({ onPick: (user) => selectUser(user) });

  body.appendChild(node('div', { class: 'panel' }, [
    node('div', { class: 'panel-title' }, '选择目标用户'),
    node('div', { class: 'search-inline' }, [search.element]),
    statusLine,
    roleLine,
    fontLine,
    node('div', { class: 'form-hint' }, '搜索并点选用户后即可授予权限；管理员与字体授权均为全站生效，与具体版块无关')
  ]));

  /* ---------------------- 全区管理员 ---------------------- */

  const adminSection = node('div', { class: 'panel' });
  adminSection.appendChild(node('div', { class: 'panel-title' }, '全区管理员'));
  adminSection.appendChild(node('div', { class: 'form-hint' },
    '管理员权限对全站生效（无需选择版块）；开发者账号不可被降级'));
  const grantButton = actionButton('授予全区管理员', {
    variant: 'primary',
    onClick: () => changeAdmin('grant')
  });
  const revokeButton = actionButton('撤销全区管理员', {
    variant: 'danger',
    onClick: () => changeAdmin('revoke')
  });
  adminSection.appendChild(node('div', { class: 'action-group mt-2' }, [grantButton, revokeButton]));

  function requireUser() {
    if (!current.user) {
      toastError('请先搜索并选择目标用户');
      return null;
    }
    return current.user;
  }

  async function changeAdmin(action) {
    const user = requireUser();
    if (!user) return;
    try {
      const nextRole = action === 'grant' ? 'admin' : 'member';
      const data = await apiPost('/api/admin/users/' + user.id + '/role', { role: nextRole });
      const applied = data && data.user && data.user.role ? data.user.role : nextRole;
      current.user = Object.assign({}, user, { role: applied });
      paintStatus();
      await reloadGrants();
      toastSuccess(action === 'grant'
        ? '已授予 ' + String(user.nickname || '') + ' 全区管理员'
        : '已撤销 ' + String(user.nickname || '') + ' 的全区管理员');
    } catch (error) {
      reportError(error, action === 'grant' ? '授予全区管理员失败' : '撤销全区管理员失败');
    }
  }

  /* ---------------------- 全局字体 ---------------------- */

  const fontSection = node('div', { class: 'panel' });
  fontSection.appendChild(node('div', { class: 'panel-title' }, '全局字体授权'));
  const fontSelect = node('select', { class: 'select', 'aria-label': '选择专属字体' });
  for (const style of FONT_STYLES) {
    fontSelect.appendChild(node('option', { value: style }, FONT_LABELS[style] || style));
  }
  const fontGrantButton = actionButton('发放专属字体', { onClick: () => changeFont(fontSelect.value) });
  const fontRevokeButton = actionButton('收回字体', {
    variant: 'ghost',
    onClick: () => changeFont('')
  });
  fontSection.appendChild(formField('字体样式', fontSelect,
    '发放后该用户全站所有版块发帖均可使用此字体，前端渲染为 post-font-<style>'));
  fontSection.appendChild(node('div', { class: 'action-group mt-2' }, [fontGrantButton, fontRevokeButton]));
  if (!globalReady) {
    fontGrantButton.disabled = true;
    fontRevokeButton.disabled = true;
    fontSection.appendChild(node('div', { class: 'form-hint text-muted' },
      '全局字体接口（/api/admin/global-grants）暂不可用，稍后刷新当前面板重试'));
  }

  async function changeFont(fontStyle) {
    const user = requireUser();
    if (!user) return;
    if (!globalReady) {
      toastError('全局字体接口暂不可用，暂时无法发放');
      return;
    }
    const style = fontStyle ? String(fontStyle) : null;
    try {
      const data = await apiPost('/api/admin/global-grants', { user_id: user.id, font_style: style });
      const applied = data && data.special_font_style !== undefined ? data.special_font_style : style;
      current.fontStyle = applied || null;
      current.user = Object.assign({}, user, { special_font_style: current.fontStyle });
      paintStatus();
      await reloadGrants();
      toastSuccess(style
        ? '已向 ' + String(user.nickname || '') + ' 发放「' + fontText(style) + '」字体（全站生效）'
        : '已收回 ' + String(user.nickname || '') + ' 的字体授权');
    } catch (error) {
      reportError(error, '字体授权操作失败');
    }
  }

  /* ---------------------- 授权总览 ---------------------- */

  chipsBox.appendChild(node('div', { class: 'panel-title' }, '当前授权总览'));
  chipsBox.appendChild(adminListTitle);
  chipsBox.appendChild(adminListSlot);
  chipsBox.appendChild(fontListTitle);
  chipsBox.appendChild(fontListSlot);
  chipsBox.appendChild(node('div', { class: 'form-hint' }, '点击任意 chip 可直接选中该用户；两个列表各最多显示 ' + GRANT_CHIP_LIMIT + ' 个'));

  const overviewSection = node('div', { class: 'panel' }, [chipsBox]);

  body.appendChild(adminSection);
  body.appendChild(fontSection);
  body.appendChild(overviewSection);
  renderGrants();
  return card;
}
