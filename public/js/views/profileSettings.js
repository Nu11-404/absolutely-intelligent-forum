/**
 * public/js/views/profileSettings.js
 * 个人设置（资料部分）：头像上传、背景图、简介、迎宾文字、自定头衔佩戴开关。
 * 账号安全部分（改名申请 / 修改密码 / 申请记录）在 profileSecurity.js。
 *
 * 接口：GET /api/auth/me、PATCH /api/users/me/profile、
 *       POST /api/upload/avatar、POST /api/upload/photo、POST /api/users/me/wear-title。
 */
import { store, setUser, navigate, openLoginModal } from '../app.js';
import { getUiTheme, setUiTheme } from '../state.js';
import { COLOR_SCHEMES, getColorScheme, setColorScheme } from '../utils/appearance.js';
import { openAppearanceModal } from '../components/appearanceModal.js';
import { clear } from '../utils/dom.js';
import { toastError, toastSuccess } from '../components/toast.js';
import { confirmDialog } from '../components/modal.js';
import { renderAvatar, renderIdentity, renderCodeTag } from '../components/badgeRenderer.js';
import { buildNicknameCard, buildPasswordCard, buildRequestCard } from './profileSecurity.js';
import {
  node, apiGet, apiPost, apiPatch, apiUpload, reportError, skeletonCards, emptyState,
  actionButton, formField, safeMediaUrl
} from './common.js';
import { compressImageFile, formatBytes } from '../utils/media.js';
import { openAvatarCropper } from '../components/avatarCropper.js';

const MAX_UPLOAD_SIZE = 1024 * 1024;

let currentUser = null;

/**
 * 个人设置入口（profileView 在 mode='settings' 时调用）
 * 分区栅格：个人资料全宽 → 昵称申请 / 修改密码（.admin-grid 自适应两列或单列）→ 改名记录全宽。
 */
export async function renderSettings(container, params = {}) {
  clear(container);
  const page = node('div', { class: 'fade-in' });
  container.appendChild(page);

  const code = (store.user && store.user.code) || '';
  page.appendChild(node('section', { class: 'card' }, [
    node('div', { class: 'card-header' }, [
      node('div', {}, [
        node('div', { class: 'card-title' }, '个人设置'),
        node('div', { class: 'card-sub text-muted' }, '头像、主页背景、简介与账号安全都在这里管理')
      ]),
      code ? actionButton('返回个人主页', {
        variant: 'soft',
        onClick: () => navigate(`/u/${code}`)
      }) : null
    ])
  ]));

  const contentSlot = node('div', { class: 'mt-2' }, skeletonCards(2));
  page.appendChild(contentSlot);

  if (!store.user) {
    clear(contentSlot);
    const loginButton = node('button', { class: 'btn btn-primary btn-sm', type: 'button' }, '去登录');
    loginButton.addEventListener('click', () => openLoginModal());
    contentSlot.appendChild(emptyState('登录后可管理个人设置', { action: loginButton }));
    return;
  }

  try {
    const data = await apiGet('/api/auth/me');
    currentUser = (data && data.user) || store.user;

    let requestCard = await buildRequestCard();
    requestCard.classList.add('mt-2');

    // 提交改名申请后重建「我的改名申请记录」卡片（不整页重渲染）
    async function refreshRequests() {
      const next = await buildRequestCard();
      next.classList.add('mt-2');
      requestCard.replaceWith(next);
      requestCard = next;
    }

    // 昵称申请 + 修改密码共用 .admin-grid：宽屏自动两列、窄屏自动单列
    const securityGrid = node('div', { class: 'admin-grid mt-2' }, [
      buildNicknameCard(currentUser, refreshRequests),
      buildPasswordCard()
    ]);

    clear(contentSlot);
    contentSlot.appendChild(buildProfileCard(currentUser));
    contentSlot.appendChild(securityGrid);
    contentSlot.appendChild(requestCard);
  } catch (error) {
    clear(contentSlot);
    contentSlot.appendChild(emptyState('设置加载失败'));
    reportError(error, '设置加载失败');
  }
}

/** 资料卡：头像上传、背景图、简介、迎宾文字、头衔佩戴开关 */
function buildProfileCard(user) {
  const card = node('section', { class: 'card' });
  card.appendChild(node('div', { class: 'card-header' }, [
    node('div', { class: 'card-title' }, '个人资料'),
    renderCodeTag(user.code)
  ]));
  const body = node('div', { class: 'card-body form' });
  card.appendChild(body);

  const avatarPreview = node('div', { class: 'flex' }, [renderAvatar(user, 'lg')]);
  const avatarInput = node('input', { class: 'input', type: 'file', accept: 'image/*', 'aria-label': '上传头像' });
  // 仅当存在自定义头像时显示（首字母默认头像时隐藏）
  const resetAvatarButton = node('button', {
    class: 'btn btn-ghost btn-sm',
    type: 'button',
    'aria-label': '恢复默认头像',
    title: '清除当前自定义头像，改用首字母默认头像'
  }, '恢复默认头像');
  resetAvatarButton.hidden = !hasCustomAvatar(user);
  resetAvatarButton.addEventListener('click', () => resetAvatar(avatarPreview, resetAvatarButton));
  avatarInput.addEventListener('change', () => uploadAvatar(avatarInput, avatarPreview, resetAvatarButton));

  const bgInput = node('input', {
    class: 'input',
    type: 'text',
    placeholder: '背景图地址，例如 /api/media/photos/1/x.jpg',
    'aria-label': '背景图地址',
    style: 'flex:1 1 260px'
  });
  bgInput.value = user.bg_image_url || '';
  const bgFileInput = node('input', {
    class: 'hidden',
    type: 'file',
    accept: 'image/*',
    'aria-label': '上传背景图'
  });
  const bgUploadButton = node('button', {
    class: 'btn btn-soft btn-sm',
    type: 'button',
    'aria-label': '上传背景图'
  }, '上传背景图（≤1MB）');
  const bgResetButton = node('button', {
    class: 'btn btn-ghost btn-sm',
    type: 'button',
    'aria-label': '恢复默认背景图',
    title: '清除当前自定义背景图'
  }, '恢复默认背景');
  const bgPreview = node('div', {
    'aria-label': '当前背景图预览',
    style: 'height:88px;border:1px solid var(--c-border);border-radius:var(--radius-sm);background-size:cover;background-position:center;background-color:var(--c-surface-2)'
  });

  function syncBgPreview() {
    const safeUrl = safeMediaUrl(bgInput.value);
    bgResetButton.hidden = !String(bgInput.value || '').trim();
    bgPreview.hidden = !safeUrl;
    bgPreview.style.backgroundImage = safeUrl ? `url("${safeUrl}")` : '';
  }
  syncBgPreview();

  bgUploadButton.addEventListener('click', () => bgFileInput.click());
  bgFileInput.addEventListener('change', () => uploadBackground(bgFileInput, bgInput, bgUploadButton, syncBgPreview));
  bgInput.addEventListener('input', syncBgPreview);
  bgResetButton.addEventListener('click', () => resetBackground(bgInput, bgResetButton, syncBgPreview));

  const bgControlGroup = node('div', { class: 'form', style: 'gap:var(--space-2)' }, [
    bgPreview,
    node('div', { class: 'flex flex-wrap gap-2' }, [
      bgInput,
      bgUploadButton,
      bgResetButton,
      bgFileInput
    ])
  ]);

  const bioInput = node('textarea', { class: 'textarea', rows: '3', placeholder: '用一两句话介绍自己', 'aria-label': '个人简介' });
  bioInput.value = user.bio || '';
  const welcomeInput = node('input', { class: 'input', type: 'text', placeholder: '主页最上方的迎宾文字', 'aria-label': '迎宾文字' });
  welcomeInput.value = user.welcome_text || '';

  const wearSwitch = node('button', {
    class: user.wear_custom_title ? 'switch is-on' : 'switch',
    type: 'button',
    role: 'switch',
    'aria-checked': user.wear_custom_title ? 'true' : 'false',
    'aria-label': '是否佩戴自定头衔'
  }, user.wear_custom_title ? '佩戴中' : '已隐藏');
  wearSwitch.addEventListener('click', () => toggleWearTitle(wearSwitch));

  const saveButton = node('button', { class: 'btn btn-primary', type: 'button' }, '保存资料');
  saveButton.addEventListener('click', () => saveProfile({ bioInput, welcomeInput, bgInput }, saveButton, syncBgPreview));

  body.appendChild(node('div', { class: 'flex flex-wrap gap-2' }, [
    avatarPreview,
    node('div', { class: 'flex flex-wrap gap-1' }, [renderIdentity(user, { showCode: true })])
  ]));
  body.appendChild(node('div', { class: 'form-row' }, [
    formField('更换头像（≤1MB）',
      node('div', { class: 'flex flex-wrap gap-2' }, [avatarInput, resetAvatarButton]),
      '上传后立即生效；也可恢复默认头像'),
    formField('迎宾文字', welcomeInput, '展示在个人主页最显眼的位置')
  ]));
  body.appendChild(formField(
    '个人主页背景图',
    bgControlGroup,
    '上传新背景图会自动保存；也可直接粘贴外部图片链接后点击下方「保存资料」'
  ));
  body.appendChild(formField('个人简介', bioInput));
  body.appendChild(node('div', { class: 'flex flex-wrap gap-2' }, [
    node('span', { class: 'form-label' }, '自定头衔佩戴'),
    wearSwitch,
    user.custom_title
      ? node('span', { class: 'badge badge-custom' }, String(user.custom_title))
      : node('span', { class: 'text-muted' }, '暂未获得自定头衔')
  ]));
  body.appendChild(buildAppearanceRow());
  body.appendChild(buildThemeSelectorRow());
  body.appendChild(node('div', { class: 'action-group' }, [saveButton]));
  return card;
}

/** 配色护眼方案与自定义 CSS 入口 */
function buildAppearanceRow() {
  let current = getColorScheme();
  const buttons = COLOR_SCHEMES.map((sc) => {
    const active = sc.id === current;
    const btn = node('button', {
      class: active ? 'tab-btn is-active' : 'tab-btn',
      type: 'button',
      'aria-pressed': String(active),
      dataset: { colorSchemeOpt: sc.id }
    }, `${sc.icon} ${sc.label}`);
    btn.addEventListener('click', () => {
      current = sc.id;
      setColorScheme(sc.id);
      syncBtns(sc.id);
      toastSuccess('已切换为「' + sc.label + '」');
    });
    return btn;
  });
  function syncBtns(pref) {
    buttons.forEach((b) => {
      const on = b.dataset.colorSchemeOpt === pref;
      b.className = on ? 'tab-btn is-active' : 'tab-btn';
      b.setAttribute('aria-pressed', String(on));
    });
  }
  const openStudioBtn = node('button', {
    class: 'btn btn-soft btn-sm',
    type: 'button'
  }, '🎨 自定义 CSS 与外观工坊');
  openStudioBtn.addEventListener('click', () => openAppearanceModal({ isLoggedIn: Boolean(store.user) }));
  return formField(
    '深色模式与自定义外观',
    node('div', { class: 'flex flex-wrap gap-2' }, buttons.concat([openStudioBtn])),
    '支持深色夜间 / 暖纸护眼 / 墨绿护眼 / 跟随系统，并可注入类 Obsidian 自定义 CSS 片段'
  );
}

/** 界面风格主题切换（即时生效，本地持久化） */
function buildThemeSelectorRow() {
  const options = [
    { id: 'gazette', label: '🗞 纸墨专栏 (V5 Paper & Ink)' },
    { id: 'classic', label: '📐 经典蓝白复古 (Classic Blueprint)' }
  ];
  const current = getUiTheme();
  const buttons = options.map((opt) => {
    const active = opt.id === current;
    const btn = node('button', {
      class: active ? 'tab-btn is-active' : 'tab-btn',
      type: 'button',
      'aria-pressed': String(active),
      dataset: { themeOption: opt.id }
    }, opt.label);
    btn.addEventListener('click', () => {
      const next = setUiTheme(opt.id);
      syncThemeButtons(next);
      toastSuccess(next === 'gazette' ? '已切换为「纸墨专栏 (V5)」风格' : '已切换为「经典蓝白复古」风格');
    });
    return btn;
  });

  function syncThemeButtons(theme) {
    buttons.forEach((btn) => {
      const active = btn.dataset.themeOption === theme;
      btn.className = active ? 'tab-btn is-active' : 'tab-btn';
      btn.setAttribute('aria-pressed', String(active));
    });
  }

  const group = node('div', {
    class: 'flex flex-wrap gap-2',
    role: 'group',
    'aria-label': '界面风格主题'
  }, buttons);

  if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
    const onThemeChange = (event) => {
      if (!group.isConnected) {
        window.removeEventListener('aif:themechange', onThemeChange);
        return;
      }
      const next = (event && event.detail && event.detail.theme) || getUiTheme();
      syncThemeButtons(next);
    };
    window.addEventListener('aif:themechange', onThemeChange);
  }

  return formField(
    '界面风格主题',
    group,
    '切换后即时预览并自动保存在本地浏览器（无需点击保存资料）'
  );
}

/** 是否已有自定义头像（有则可「恢复默认头像」） */
function hasCustomAvatar(user) {
  return Boolean(user && String(user.avatar_url || '').trim());
}

/** 选择头像文件：先打开可视化裁剪器，确认后再压缩上传 */
function uploadAvatar(input, preview, resetButton = null) {
  const file = (input.files || [])[0];
  input.value = '';
  if (!file) return;
  openAvatarCropper({
    file,
    size: 512,
    quality: 0.9,
    onConfirm: (croppedFile) => {
      void doUploadAvatar(croppedFile, preview, resetButton);
    },
    // 取消：什么都不做，也不提示错误
    onCancel: () => {}
  });
}

/** 上传头像：先压缩到 512px / 0.85，再 POST /api/upload/avatar（后端同时写入 users.avatar_url） */
async function doUploadAvatar(file, preview, resetButton = null) {
  if (!file) return;
  // 裁剪后的 512×512 图再压一次：4MB 的原图通常能压到 100KB 以内
  const compressed = await compressImageFile(file, {
    maxSize: 512,
    quality: 0.85,
    maxBytes: MAX_UPLOAD_SIZE
  });
  const uploadFile = compressed.file;
  if (compressed.compressed) {
    toastSuccess('已压缩 ' + formatBytes(compressed.originalSize) + ' → ' + formatBytes(compressed.compressedSize));
  }
  if (uploadFile.size > MAX_UPLOAD_SIZE) {
    toastError('头像不能超过 1MB');
    return;
  }
  try {
    const formData = new FormData();
    formData.append('file', uploadFile);
    const data = await apiUpload('/api/upload/avatar', formData);
    const url = data && data.url;
    if (!url) {
      toastError('头像上传失败');
      return;
    }
    currentUser = Object.assign({}, currentUser, { avatar_url: url });
    clear(preview);
    preview.appendChild(renderAvatar(currentUser, 'lg'));
    if (typeof setUser === 'function') setUser(currentUser);
    if (resetButton) resetButton.hidden = !hasCustomAvatar(currentUser);
    toastSuccess('头像已更新');
  } catch (error) {
    reportError(error, '头像上传失败');
  }
}

/** 恢复默认头像：PATCH avatar_url=null → 回退到首字母圆形头像 */
async function resetAvatar(preview, button) {
  const confirmed = await confirmDialog({
    title: '恢复默认头像',
    message: '将清除当前自定义头像，改用首字母默认头像，确定吗？',
    confirmText: '恢复默认',
    danger: true
  });
  if (!confirmed) return;
  try {
    const data = await apiPatch('/api/users/me/profile', { avatar_url: null });
    const updated = (data && data.user) || Object.assign({}, currentUser, { avatar_url: null });
    currentUser = updated;
    if (typeof setUser === 'function') setUser(currentUser);
    if (preview) {
      clear(preview);
      preview.appendChild(renderAvatar(currentUser, 'lg'));
    }
    if (button) button.hidden = true;
    toastSuccess('已恢复默认头像');
  } catch (error) {
    toastError(error && error.message ? error.message : '恢复默认头像失败');
  }
}

/** 上传背景图：先压缩传图，再 PATCH profile 自动写入 bg_image_url */
async function uploadBackground(input, urlInput, triggerButton = null, onSynced = null) {
  const file = (input.files || [])[0];
  input.value = '';
  if (!file) return;
  if (triggerButton) {
    triggerButton.disabled = true;
    triggerButton.textContent = '上传中…';
  }
  try {
    const compressed = await compressImageFile(file, {
      maxSize: 1920,
      quality: 0.85,
      maxBytes: MAX_UPLOAD_SIZE
    });
    const uploadFile = compressed.file;
    if (uploadFile.size > MAX_UPLOAD_SIZE) {
      toastError('背景图不能超过 1MB');
      return;
    }
    const formData = new FormData();
    formData.append('file', uploadFile);
    const data = await apiUpload('/api/upload/photo', formData);
    const url = data && data.url;
    if (!url) {
      toastError('背景图上传失败');
      return;
    }
    urlInput.value = url;
    await patchProfile({ bg_image_url: safeMediaUrl(url) });
    if (typeof onSynced === 'function') onSynced();
    toastSuccess('背景图已上传并自动保存');
  } catch (error) {
    reportError(error, '背景图上传失败');
  } finally {
    if (triggerButton) {
      triggerButton.disabled = false;
      triggerButton.textContent = '上传背景图（≤1MB）';
    }
  }
}

/** 恢复默认背景图：立即清空 bg_image_url */
async function resetBackground(urlInput, button, onSynced = null) {
  button.disabled = true;
  try {
    urlInput.value = '';
    await patchProfile({ bg_image_url: '' });
    if (typeof onSynced === 'function') onSynced();
    toastSuccess('已恢复默认背景图');
  } catch (error) {
    reportError(error, '清除背景图失败');
  } finally {
    button.disabled = false;
  }
}

/** 保存简介 / 迎宾文字 / 背景图 */
async function saveProfile(inputs, button, onSynced = null) {
  button.disabled = true;
  try {
    await patchProfile({
      bio: inputs.bioInput.value.trim(),
      welcome_text: inputs.welcomeInput.value.trim(),
      bg_image_url: safeMediaUrl(inputs.bgInput.value.trim())
    });
    if (typeof onSynced === 'function') onSynced();
    toastSuccess('资料已保存');
  } catch (error) {
    reportError(error, '保存失败');
  } finally {
    button.disabled = false;
  }
}

async function patchProfile(payload) {
  const data = await apiPatch('/api/users/me/profile', payload);
  currentUser = Object.assign({}, currentUser, (data && data.user) || {});
  if (typeof setUser === 'function') setUser(currentUser);
  return currentUser;
}

/** 佩戴 / 隐藏自定头衔 */
async function toggleWearTitle(button) {
  const next = !(currentUser && currentUser.wear_custom_title);
  button.disabled = true;
  try {
    const data = await apiPost('/api/users/me/wear-title', { wear: next });
    currentUser = Object.assign({}, currentUser, (data && data.user) || { wear_custom_title: next });
    const active = Boolean(currentUser.wear_custom_title);
    button.className = active ? 'switch is-on' : 'switch';
    button.textContent = active ? '佩戴中' : '已隐藏';
    button.setAttribute('aria-checked', active ? 'true' : 'false');
    if (typeof setUser === 'function') setUser(currentUser);
    toastSuccess(active ? '已佩戴自定头衔' : '已隐藏自定头衔');
  } catch (error) {
    reportError(error, '操作失败');
  } finally {
    button.disabled = false;
  }
}