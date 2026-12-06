/**
 * public/js/components/badgeRenderer.js
 * 身份 / 头衔 / 等级 / 编号徽章与头像渲染。
 * 仅使用 docs/FRONTEND_CONTRACT.md §3 登记的 CSS 类名。
 */

import { el, initials } from '../utils/dom.js';
import { navigate } from '../app.js';

const MAX_LEVEL = 8;

const ROLE_META = {
  developer: { label: 'Developer', cls: 'badge-developer', hint: '开发者团队：拥有全站最高权限' },
  admin: { label: '管理员', cls: 'badge-admin', hint: '管理员：管理所属分区内容' },
  member: { label: '成员', cls: 'badge-member', hint: '普通成员' }
};

const AVATAR_SIZES = { xs: 24, sm: 32, md: 40, lg: 56, xl: 96 };

/** 身份头衔：Developer(深紫) / 管理员(粉) / 成员(灰) */
export function roleBadge(role) {
  const key = ROLE_META[role] ? role : 'member';
  const meta = ROLE_META[key];
  return el('span', {
    class: 'badge badge-role ' + meta.cls,
    dataset: { role: key },
    title: meta.hint,
    'aria-label': meta.hint
  }, meta.label);
}

/** 绿色自定头衔；title 为空返回 null */
export function customTitleBadge(title) {
  const text = String(title === null || title === undefined ? '' : title).trim();
  if (!text) return null;
  return el('span', { class: 'badge badge-custom', title: text }, text);
}

/** 等级徽章 'Lv.3'，满级追加 .is-max */
export function levelBadge(level, opts = {}) {
  const options = opts || {};
  const numeric = Math.trunc(Number(options.level === undefined ? level : options.level));
  const value = Math.max(1, Math.min(MAX_LEVEL, Number.isFinite(numeric) && numeric > 0 ? numeric : 1));
  const isMax = options.isMax === undefined ? value >= MAX_LEVEL : Boolean(options.isMax);
  const label = options.label || 'Lv.' + value;
  return el('span', {
    class: 'badge badge-level' + (isMax ? ' is-max' : ''),
    dataset: { level: value },
    title: isMax ? '已达满级 Lv.' + MAX_LEVEL : '当前等级 ' + label,
    'aria-label': isMax ? '满级 ' + label : '等级 ' + label
  }, label);
}

/** 是否佩戴自定头衔（字段缺省视为佩戴） */
function wearsCustomTitle(user) {
  if (!user) return false;
  if (user.wear_custom_title === undefined || user.wear_custom_title === null) return true;
  return Boolean(user.wear_custom_title);
}

/** 身份头衔 +（佩戴时）自定头衔，返回 DocumentFragment */
export function renderUserBadges(user) {
  const fragment = document.createDocumentFragment();
  if (!user) return fragment;
  fragment.appendChild(roleBadge(user.role));
  if (wearsCustomTitle(user)) {
    const titleBadge = customTitleBadge(user.custom_title);
    if (titleBadge) fragment.appendChild(titleBadge);
  }
  return fragment;
}

/** 编号胶囊 SYZ-1001 */
export function renderCodeTag(code) {
  const text = String(code === null || code === undefined ? '' : code).trim();
  if (!text) return null;
  return el('span', { class: 'badge badge-code', title: '用户编号 ' + text }, text);
}

/** 昵称节点（link=true 时点击跳转个人主页） */
function nicknameNode(user, link) {
  const text = String(user.nickname || user.username || '匿名用户');
  if (!link || !user.code) return el('span', { class: 'identity-name nickname' }, text);
  const href = '/u/' + user.code;
  return el('a', {
    class: 'identity-name nickname',
    href,
    title: '查看 ' + text + ' 的个人主页',
    onClick: (event) => {
      event.preventDefault();
      navigate(href);
    }
  }, text);
}

/** 身份行：[昵称][Lv.X][编号?][身份头衔][自定头衔] */
export function renderIdentity(user, opts = {}) {
  const options = opts || {};
  const showLevel = options.showLevel === undefined ? true : Boolean(options.showLevel);
  const showCode = Boolean(options.showCode);
  const link = options.link === undefined ? true : Boolean(options.link);
  const line = el('span', { class: 'identity-line' });
  if (!user) {
    line.appendChild(el('span', { class: 'identity-name nickname text-muted' }, '未知用户'));
    return line;
  }
  line.appendChild(nicknameNode(user, link));
  if (showLevel) line.appendChild(levelBadge(user.level || 1));
  if (showCode) {
    const codeTag = renderCodeTag(user.code);
    if (codeTag) line.appendChild(codeTag);
  }
  line.appendChild(roleBadge(user.role));
  if (wearsCustomTitle(user)) {
    const titleBadge = customTitleBadge(user.custom_title);
    if (titleBadge) line.appendChild(titleBadge);
  }
  const roleLabel = (ROLE_META[user.role] || ROLE_META.member).label;
  line.setAttribute('aria-label', '用户身份：' + String(user.nickname || user.username || '匿名用户') + '，' + roleLabel);
  return line;
}

/** 圆形头像：有图用 <img>，无图用首字母 */
export function renderAvatar(user, size = 'md') {
  const px = typeof size === 'number' ? Math.max(16, Math.round(size)) : (AVATAR_SIZES[size] || AVATAR_SIZES.md);
  const fontSize = Math.max(11, Math.round(px * 0.38));
  const displayName = (user && (user.nickname || user.username)) || '';
  const avatar = el('span', {
    class: 'profile-avatar',
    title: displayName ? displayName + ' 的头像' : '用户头像',
    'aria-label': displayName ? displayName + ' 的头像' : '用户头像',
    style: 'width:' + px + 'px;height:' + px + 'px;font-size:' + fontSize + 'px;line-height:' + px + 'px;text-align:center;overflow:hidden;border-radius:50%'
  });
  const url = user && user.avatar_url ? String(user.avatar_url) : '';
  if (url) {
    const img = el('img', {
      src: url,
      alt: displayName ? displayName + ' 的头像' : '用户头像',
      loading: 'lazy',
      style: 'width:100%;height:100%;object-fit:cover;border-radius:inherit'
    });
    img.addEventListener('error', () => {
      img.remove();
      avatar.textContent = initials(displayName);
    });
    avatar.appendChild(img);
  } else {
    avatar.textContent = initials(displayName);
  }
  return avatar;
}
