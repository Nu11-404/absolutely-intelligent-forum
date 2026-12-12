/**
 * public/js/components/stickerPicker.js
 * 微信风格自定义表情包组件：上传 / 收藏 / 管理删除 / 快捷插入表情与常用 Emoji。
 * 供 V5 纸墨专栏（发帖、评论、私信）与经典蓝白版共同复用。
 */

import { el, clear, escapeHtml } from '../utils/dom.js';
import { api } from '../api/client.js';
import { compressImageFile } from '../utils/media.js';
import { toastSuccess, toastError } from './toast.js';

const MAX_STICKER_BYTES = 1024 * 1024;

const COMMON_EMOJIS = [
  '😀', '😄', '😁', '😂', '🤣', '😊', '😉', '😍', '🥰', '😘',
  '😋', '😜', '🤔', '🤭', '🤫', '😶', '😏', '😒', '🙄', '😬',
  '😌', '😔', '😪', '😴', '😷', '🤒', '🤕', '🤢', '🥵', '🥶',
  '🤯', '🤠', '🥳', '😎', '🤓', '🧐', '😕', '😟', '😮', '😲',
  '😳', '🥺', '😦', '😢', '😭', '😤', '😠', '😡', '🤬', '😱',
  '👍', '👎', '👌', '✌️', '🤞', '👏', '🙌', '🙏', '🤝', '💪',
  '❤️', '🧡', '💛', '💚', '💙', '💜', '🖤', '💔', '✨', '🔥',
  '🎉', '🎊', '🎁', '⭐', '🌟', '💡', '📌', '☕', '🍰', '🐱'
];

let stickerCache = null;
let stickerCachePromise = null;

function safeStickerUrl(raw) {
  const url = String(raw || '').trim();
  if (!url) return '';
  if (!((url.startsWith('/') && !url.startsWith('//')) || /^https?:\/\//i.test(url))) return '';
  return url.replace(/[\\"'()<>\s]/g, '');
}

/** 构造统一表情 Markdown 语法：![sticker:名称](/api/media/stickers/...) */
export function buildStickerToken(url, name = '') {
  const safeUrl = safeStickerUrl(url);
  if (!safeUrl) return '';
  const cleanName = String(name || '').replace(/[\[\]()\r\n]/g, '').trim().slice(0, 24);
  return cleanName ? `![sticker:${cleanName}](${safeUrl})` : `![sticker](${safeUrl})`;
}

/** 识别 DOM 中的 <img> 是否为表情包 */
export function isStickerImageEl(img) {
  if (!img || typeof img.getAttribute !== 'function') return false;
  const alt = String(img.getAttribute('alt') || '').trim().toLowerCase();
  const src = String(img.getAttribute('src') || '');
  return alt === 'sticker' || alt.startsWith('sticker:') || src.includes('/api/media/stickers/');
}

/** 将会话列表/摘要中的表情 Markdown 语法转为「[表情]」 */
export function stickerPreviewExcerpt(text) {
  return String(text || '').replace(/!\[sticker(?::[^\]]*)?\]\(([^)\s]+)\)/gi, '[表情]');
}

/**
 * 将已 HTML 转义后的纯文本中的 ![sticker...](url) 渲染为安全 <img> 标签
 * （用于纯文本帖子与私信气泡）。
 */
export function renderStickerTokensHtml(escapedText) {
  return String(escapedText || '').replace(
    /!\[sticker(?::([^\]]*))?\]\(([^)\s]+)\)/gi,
    (match, label, rawUrl) => {
      const safe = safeStickerUrl(rawUrl);
      if (!safe) return match;
      const alt = label ? `sticker:${label}` : 'sticker';
      return `<img class="aif-sticker-img" src="${escapeHtml(safe)}" alt="${escapeHtml(alt)}" data-sticker-url="${escapeHtml(safe)}" data-sticker-name="${escapeHtml(label || '')}" loading="lazy" />`;
    }
  );
}

/** 在输入框当前光标处插入文本 */
export function insertAtCursor(inputEl, text) {
  if (!inputEl || !text) return;
  const start = typeof inputEl.selectionStart === 'number' ? inputEl.selectionStart : inputEl.value.length;
  const end = typeof inputEl.selectionEnd === 'number' ? inputEl.selectionEnd : start;
  const before = inputEl.value.slice(0, start);
  const after = inputEl.value.slice(end);
  inputEl.value = before + text + after;
  const pos = start + text.length;
  try {
    inputEl.focus();
    inputEl.setSelectionRange(pos, pos);
  } catch { /* ignore */ }
  inputEl.dispatchEvent(new Event('input', { bubbles: true }));
}

export function invalidateStickerCache() {
  stickerCache = null;
  stickerCachePromise = null;
}

export async function fetchMyStickers(force = false) {
  if (!force && Array.isArray(stickerCache)) return stickerCache;
  if (!force && stickerCachePromise) return stickerCachePromise;
  stickerCachePromise = api.get('/api/users/me/stickers')
    .then((data) => {
      stickerCache = (data && Array.isArray(data.items)) ? data.items : [];
      return stickerCache;
    })
    .catch((err) => {
      stickerCachePromise = null;
      throw err;
    });
  return stickerCachePromise;
}

/** 收藏他人表情到自己的表情包 */
export async function collectStickerByUrl(url, name = '') {
  const safe = safeStickerUrl(url);
  if (!safe) return null;
  try {
    const res = await api.post('/api/users/me/stickers', { url: safe, name: String(name || '').slice(0, 30) });
    if (res && res.sticker) {
      if (Array.isArray(stickerCache) && !stickerCache.some((s) => Number(s.id) === Number(res.sticker.id))) {
        stickerCache.unshift(res.sticker);
      }
      toastSuccess(res.existed ? '该表情已在你的表情包中' : '已添加到我的表情包');
      return res.sticker;
    }
  } catch (err) {
    toastError((err && err.message) || '收藏表情失败');
  }
  return null;
}

/**
 * 微信风格表情包面板组件（内联弹层，支持上传自定义表情、管理删除、选择常用 Emoji）。
 * @param {{
 *   isLoggedIn?: () => boolean,
 *   onRequireLogin?: () => void,
 *   onPickSticker?: (sticker: {id:number,name:string,url:string}, token: string) => void,
 *   onPickEmoji?: (emoji: string) => void
 * }} options
 */
export function createStickerPopover(options = {}) {
  const {
    isLoggedIn = () => false,
    onRequireLogin = null,
    onPickSticker = null,
    onPickEmoji = null
  } = options;

  let activeTab = 'stickers';
  let manageMode = false;
  let uploading = false;
  let stickers = Array.isArray(stickerCache) ? stickerCache.slice() : [];
  let loaded = false;

  const panel = el('div', { class: 'aif-sticker-popover hidden', role: 'region', 'aria-label': '表情包面板' });
  const tabStickersBtn = el('button', { type: 'button', class: 'aif-sticker-tab is-active', dataset: { stTab: 'stickers' } }, '❤️ 我的表情');
  const tabEmojiBtn = el('button', { type: 'button', class: 'aif-sticker-tab', dataset: { stTab: 'emoji' } }, '😀 常用表情');
  const manageBtn = el('button', { type: 'button', class: 'btn btn-ghost btn-xs aif-sticker-manage-btn' }, '管理');
  const head = el('div', { class: 'aif-sticker-head' }, [
    el('div', { class: 'aif-sticker-tabs' }, [tabStickersBtn, tabEmojiBtn]),
    manageBtn
  ]);
  const statusBar = el('div', { class: 'aif-sticker-status hidden' });
  const body = el('div', { class: 'aif-sticker-body' });
  const fileInput = el('input', {
    type: 'file',
    accept: 'image/jpeg,image/png,image/webp,image/gif,image/avif',
    multiple: true,
    class: 'hidden'
  });

  panel.appendChild(head);
  panel.appendChild(statusBar);
  panel.appendChild(body);
  panel.appendChild(fileInput);

  function setStatus(text) {
    statusBar.textContent = text || '';
    statusBar.classList.toggle('hidden', !text);
  }

  function syncTabs() {
    tabStickersBtn.classList.toggle('is-active', activeTab === 'stickers');
    tabEmojiBtn.classList.toggle('is-active', activeTab === 'emoji');
    manageBtn.hidden = activeTab !== 'stickers' || !isLoggedIn();
    manageBtn.textContent = manageMode ? '完成' : '管理';
    manageBtn.classList.toggle('is-active', manageMode);
  }

  async function handleUploadFiles(files) {
    if (!files || !files.length || uploading) return;
    if (!isLoggedIn()) {
      if (typeof onRequireLogin === 'function') onRequireLogin();
      return;
    }
    uploading = true;
    let added = 0;
    try {
      for (let i = 0; i < files.length; i += 1) {
        const rawFile = files[i];
        setStatus(`正在上传第 ${i + 1}/${files.length} 张表情…`);
        let uploadFile = rawFile;
        // GIF 保留动图不走 Canvas 压缩；静态图超过 512KB 自动压缩
        if (rawFile.type !== 'image/gif' && rawFile.size > 512 * 1024) {
          const comp = await compressImageFile(rawFile, { maxSize: 640, quality: 0.84, maxBytes: MAX_STICKER_BYTES });
          uploadFile = comp.file;
        }
        if (uploadFile.size > MAX_STICKER_BYTES) {
          toastError(`「${rawFile.name}」超过 1MB，跳过上传`);
          continue;
        }
        const fd = new FormData();
        fd.append('file', uploadFile);
        const autoName = String(rawFile.name || '').replace(/\.[^.]+$/, '').trim().slice(0, 30);
        if (autoName) fd.append('name', autoName);
        try {
          const res = await api.upload('/api/upload/sticker', fd);
          if (res && res.sticker) {
            stickers.unshift(res.sticker);
            stickerCache = stickers.slice();
            added += 1;
            renderBody();
          }
        } catch (err) {
          toastError((err && err.message) || '表情上传失败');
        }
      }
      if (added > 0) toastSuccess(`已添加 ${added} 个自定义表情`);
    } finally {
      uploading = false;
      setStatus('');
    }
  }

  fileInput.addEventListener('change', () => {
    const files = Array.from(fileInput.files || []);
    fileInput.value = '';
    void handleUploadFiles(files);
  });

  function renderBody() {
    clear(body);
    syncTabs();

    if (activeTab === 'emoji') {
      const grid = el('div', { class: 'aif-emoji-grid' });
      COMMON_EMOJIS.forEach((em) => {
        grid.appendChild(el('button', {
          type: 'button',
          class: 'aif-emoji-btn',
          title: em,
          onClick: () => {
            if (typeof onPickEmoji === 'function') onPickEmoji(em);
          }
        }, em));
      });
      body.appendChild(grid);
      return;
    }

    if (!isLoggedIn()) {
      const loginBtn = el('button', {
        type: 'button',
        class: 'btn btn-primary btn-xs',
        onClick: () => { if (typeof onRequireLogin === 'function') onRequireLogin(); }
      }, '登录后上传表情包');
      body.appendChild(el('div', { class: 'aif-sticker-empty' }, [
        el('div', null, '登录后可像微信一样上传、收藏并跨设备使用自己的自定义表情包'),
        loginBtn
      ]));
      return;
    }

    const grid = el('div', { class: 'aif-sticker-grid' });
    // 首格：「＋ 添加」上传入口（类似微信自定义表情第一格）
    const addTile = el('button', {
      type: 'button',
      class: 'aif-sticker-tile aif-sticker-add-tile',
      title: '上传新表情包（支持 JPG / PNG / WebP / GIF，≤1MB）',
      onClick: () => fileInput.click()
    }, [
      el('span', { class: 'aif-sticker-add-plus' }, '＋'),
      el('span', { class: 'aif-sticker-add-label' }, '添加表情')
    ]);
    grid.appendChild(addTile);

    stickers.forEach((st) => {
      const safe = safeStickerUrl(st.url);
      if (!safe) return;
      const tile = el('div', { class: 'aif-sticker-tile' + (manageMode ? ' is-managing' : '') });
      const pickBtn = el('button', {
        type: 'button',
        class: 'aif-sticker-pick',
        title: st.name || '发送表情',
        onClick: () => {
          if (manageMode) return;
          const token = buildStickerToken(safe, st.name || '');
          if (typeof onPickSticker === 'function') onPickSticker(st, token);
        }
      }, [
        el('img', { src: safe, alt: st.name || '表情', loading: 'lazy' })
      ]);
      tile.appendChild(pickBtn);

      if (manageMode) {
        tile.appendChild(el('button', {
          type: 'button',
          class: 'aif-sticker-del',
          title: '删除此表情',
          'aria-label': '删除此表情',
          onClick: async (e) => {
            e.stopPropagation();
            try {
              await api.del('/api/users/me/stickers/' + st.id);
              stickers = stickers.filter((x) => Number(x.id) !== Number(st.id));
              stickerCache = stickers.slice();
              renderBody();
              toastSuccess('已删除表情');
            } catch (err) {
              toastError((err && err.message) || '删除失败');
            }
          }
        }, '×'));
      }
      grid.appendChild(tile);
    });

    body.appendChild(grid);
    if (!stickers.length) {
      body.appendChild(el('div', { class: 'aif-sticker-tip' }, '点击「＋ 添加表情」上传 GIF 或图片，就像微信自定义表情包一样随点随发'));
    }
  }

  async function refresh(force = false) {
    if (!isLoggedIn()) {
      stickers = [];
      loaded = false;
      renderBody();
      return;
    }
    if (!loaded || force) setStatus('加载我的表情包…');
    try {
      const list = await fetchMyStickers(force);
      stickers = Array.isArray(list) ? list.slice() : [];
      loaded = true;
    } catch (err) {
      toastError((err && err.message) || '表情包加载失败');
    } finally {
      setStatus('');
      renderBody();
    }
  }

  tabStickersBtn.addEventListener('click', () => {
    activeTab = 'stickers';
    renderBody();
    if (isLoggedIn() && !loaded) void refresh(false);
  });
  tabEmojiBtn.addEventListener('click', () => {
    activeTab = 'emoji';
    manageMode = false;
    renderBody();
  });
  manageBtn.addEventListener('click', () => {
    manageMode = !manageMode;
    renderBody();
  });

  return {
    element: panel,
    isOpen: () => !panel.classList.contains('hidden'),
    open() {
      panel.classList.remove('hidden');
      renderBody();
      if (activeTab === 'stickers' && isLoggedIn()) void refresh(!loaded);
    },
    close() {
      panel.classList.add('hidden');
      manageMode = false;
    },
    toggle() {
      if (panel.classList.contains('hidden')) this.open();
      else this.close();
    },
    refresh
  };
}
