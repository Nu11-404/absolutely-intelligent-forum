/**
 * public/js/components/dmModal.js
 * 私信会话弹窗：消息气泡（自己右侧 / 对方左侧）+ 输入框 + 5 秒轮询。
 * 接口：GET /api/messages/:code（历史）、POST /api/messages（发送）。
 * 后端尚未就绪时只在弹窗内提示，不抛错、不阻塞页面。
 */
import { el, clear, escapeHtml } from '../utils/dom.js';
import { store } from '../app.js';
import { api } from '../api/client.js';
import { openModal } from './modalCore.js';
import { renderAvatar } from './badgeRenderer.js';
import { toastError } from './toast.js';
import {
  createStickerPopover, renderStickerTokensHtml, insertAtCursor, collectStickerByUrl
} from './stickerPicker.js';

/** 新消息轮询间隔 */
const POLL_INTERVAL = 5000;

/** 兼容多种响应结构：数组 / { messages } / { items } */
function readMessages(data) {
  if (!data) return [];
  if (Array.isArray(data)) return data;
  if (Array.isArray(data.messages)) return data.messages;
  if (Array.isArray(data.items)) return data.items;
  return [];
}

function messageText(item) {
  if (!item) return '';
  return String(item.content || item.text || item.body || '');
}

/** 判断这条消息是不是自己发的 */
function isMine(item) {
  const me = store.user;
  if (!me || !item) return false;
  // 后端 serializeMessage 直接给了 mine 布尔值，优先用它
  if (typeof item.mine === 'boolean') return item.mine;
  const fromCode = String(item.from_code || item.fromCode || '');
  if (fromCode) return fromCode === String(me.code || '');
  // 兼容只有 from_id 的返回（历史消息 / 发送响应）
  const fromId = Number(item.from_id || item.from_user_id || item.sender_id || item.user_id || 0);
  if (fromId) return fromId === Number(me.id || 0);
  return false;
}

/**
 * 打开与某人的私信会话
 * @param {{user: object}} options 目标用户（需含 code / nickname）
 * @returns {{close:Function}|null}
 */
export function openDmModal(options = {}) {
  const opts = options && typeof options === 'object' ? options : {};
  const hasUserProp = Object.prototype.hasOwnProperty.call(opts, 'user');
  const peer = hasUserProp ? (opts.user || null) : (opts.code || opts.id ? opts : null);
  const afterClose = typeof opts.onClose === 'function' ? opts.onClose : null;
  const me = store.user;
  if (!me || !peer) return null;
  // 不能给自己发
  if (Number(peer.id) === Number(me.id) || String(peer.code || '') === String(me.code || '')) return null;
  const peerCode = String(peer.code || '');
  if (!peerCode) return null;

  const list = el('div', {
    class: 'flex-wrap',
    style: 'display:flex;flex-direction:column;gap:6px;max-height:46vh;overflow-y:auto;padding:4px'
  });
  const tip = el('div', { class: 'form-hint' }, '正在加载对话…');
  const input = el('input', {
    class: 'input',
    type: 'text',
    placeholder: '输入私信内容，回车发送',
    'aria-label': '私信内容'
  });
  const sendButton = el('button', { class: 'btn btn-primary', type: 'button' }, '发送');
  let handle = null;
  let pollTimer = null;
  let polling = false;
  let available = true;
  let sending = false;

  /** 气泡：自己右侧（主色浅底），对方左侧（描边白底）；支持自定义表情包渲染与一键收藏 */
  function buildBubble(item) {
    const mine = isMine(item);
    const bubble = el('div', {
      style: 'max-width:78%;padding:6px 10px;border-radius:var(--radius-md);font-size:13px;line-height:1.6;white-space:pre-wrap;word-break:break-word;'
        + (mine
          ? 'align-self:flex-end;background:var(--c-primary-soft);border:1px solid var(--c-primary-line);'
          : 'align-self:flex-start;background:var(--c-surface);border:1px solid var(--c-border);')
    });
    bubble.innerHTML = renderStickerTokensHtml(escapeHtml(messageText(item)));
    bubble.querySelectorAll('img.aif-sticker-img').forEach((img) => {
      const url = img.getAttribute('src') || '';
      const label = img.dataset.stickerName || '';
      if (!url) return;
      const wrap = el('span', { class: 'aif-sticker-wrap' });
      img.parentNode.insertBefore(wrap, img);
      wrap.appendChild(img);
      const saveBtn = el('button', {
        type: 'button',
        class: 'aif-sticker-save-btn',
        title: '添加到我的表情包',
        onClick: (e) => {
          e.stopPropagation();
          void collectStickerByUrl(url, label);
        }
      }, '＋收藏');
      wrap.appendChild(saveBtn);
    });
    bubble.dataset.mine = mine ? '1' : '0';
    return bubble;
  }

  function renderMessages(items) {
    clear(list);
    if (!items.length) {
      list.appendChild(el('div', { class: 'form-hint' }, '还没有消息，打个招呼吧'));
      return;
    }
    items.forEach((item) => list.appendChild(buildBubble(item)));
    list.scrollTop = list.scrollHeight;
  }

  function stopPolling() {
    if (pollTimer) {
      clearInterval(pollTimer);
      pollTimer = null;
    }
    polling = false;
  }

  async function load(initial = false) {
    if (polling) return;
    polling = true;
    try {
      const data = await api.get('/api/messages/' + encodeURIComponent(peerCode));
      const items = readMessages(data);
      if (initial) tip.textContent = '';
      renderMessages(items);
    } catch (error) {
      if (initial) {
        const status = error && error.status ? Number(error.status) : 0;
        available = false;
        stopPolling();
        clear(list);
        tip.textContent = status === 404
          ? '私信功能暂未开放，敬请期待'
          : (error && error.message ? String(error.message) : '对话加载失败');
        sendButton.disabled = true;
        input.disabled = true;
      }
      /* 轮询失败静默 */
    } finally {
      polling = false;
    }
  }

  async function send(overrideContent = null) {
    if (!available) return;
    const content = String(overrideContent !== null ? overrideContent : (input.value || '')).trim();
    if (!content) {
      input.focus();
      return;
    }
    if (sending) return;
    sending = true;
    sendButton.disabled = true;
    try {
      const data = await api.post('/api/messages', { to_code: peerCode, content });
      if (overrideContent === null) input.value = '';
      const created = data && (data.message || data.item || data);
      if (created && typeof created === 'object' && (created.content || created.id)) {
        list.appendChild(buildBubble(Object.assign({ from_code: me.code }, created)));
        list.scrollTop = list.scrollHeight;
      } else {
        await load();
      }
    } catch (error) {
      toastError(error && error.message ? String(error.message) : '私信发送失败');
    } finally {
      sending = false;
      sendButton.disabled = false;
      input.focus();
    }
  }

  const stickerButton = el('button', {
    class: 'btn btn-soft btn-sm',
    type: 'button',
    title: '发送自定义表情包或 Emoji',
    'aria-label': '表情包'
  }, '😊');
  const stickerPopover = createStickerPopover({
    isLoggedIn: () => Boolean(store.user),
    onPickSticker: (_st, token) => {
      stickerPopover.close();
      void send(token);
    },
    onPickEmoji: (emoji) => {
      insertAtCursor(input, emoji);
    }
  });
  stickerButton.addEventListener('click', () => stickerPopover.toggle());

  sendButton.addEventListener('click', () => { void send(); });
  input.addEventListener('keydown', (event) => {
    if (event.key !== 'Enter') return;
    event.preventDefault();
    void send();
  });

  const body = el('div', { class: 'form' }, [
    el('div', { class: 'flex gap-2' }, [
      renderAvatar(peer, 'sm'),
      el('div', { class: 'flex-wrap' }, [
        el('div', { style: 'font-weight:600;font-size:13px' }, String(peer.nickname || peerCode)),
        el('div', { class: 'text-muted', style: 'font-size:12px' }, '每 5 秒自动刷新')
      ])
    ]),
    list,
    tip,
    stickerPopover.element
  ]);
  const footer = el('div', { class: 'flex gap-2' }, [stickerButton, input, sendButton]);

  handle = openModal({
    title: '与 ' + String(peer.nickname || peerCode) + ' 的对话',
    body,
    footer,
    size: 'sm',
    onClose: () => {
      stopPolling();
      if (afterClose) afterClose();
    }
  });

  void load(true);
  pollTimer = setInterval(() => {
    if (!available) return;
    if (document.visibilityState && document.visibilityState !== 'visible') return;
    void load();
  }, POLL_INTERVAL);
  if (pollTimer && typeof pollTimer.unref === 'function') pollTimer.unref();

  return handle;
}
