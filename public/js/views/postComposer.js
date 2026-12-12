/**
 * public/js/views/postComposer.js
 * 帖子评论输入框：引用回复（楼中楼）、@ 提及、Ctrl/⌘ + Enter 快捷发送、经验飘字。
 * 提交走 POST /api/posts/:id/comments，成功后通过 onCreated 交给详情视图更新列表。
 */
import { store, openLoginModal } from '../app.js';
import { clear, debounce } from '../utils/dom.js';
import { renderAvatar } from '../components/badgeRenderer.js';
import { toastError, toastSuccess } from '../components/toast.js';
import {
  node, apiGet, apiPost, reportError, celebrate, resolveMentionIds, emptyState
} from './common.js';
import { buildQuoteCard } from './postComments.js';
import { createStickerPopover, insertAtCursor } from '../components/stickerPicker.js';

const MAX_LENGTH = 1000;

/**
 * 创建评论输入框
 * @param {{ postId: number, onCreated?: (comment: object|null) => void }} options
 * @returns {{ element: HTMLElement, setQuote: (comment: object) => void, focus: () => void }}
 */
export function createComposer(options = {}) {
  const { postId, onCreated = null } = options;
  let quote = null;
  const mentionIds = [];
  const selectedMentions = [];

  const card = node('section', { class: 'card' });
  card.appendChild(node('div', { class: 'card-header' }, [
    node('div', { class: 'card-title' }, '发表评论')
  ]));
  const body = node('div', { class: 'card-body form' });
  card.appendChild(body);

  if (!store.user) {
    const loginButton = node('button', { class: 'btn btn-primary btn-sm', type: 'button' }, '去登录');
    loginButton.addEventListener('click', () => openLoginModal());
    body.appendChild(emptyState('登录后即可参与评论', { action: loginButton }));
    return { element: card, setQuote: () => {}, focus: () => {} };
  }

  const textarea = node('textarea', {
    class: 'textarea',
    rows: '3',
    placeholder: '写下你的回复…（支持 Markdown 语法，点击下方按钮可 @提及 好友，Ctrl+Enter 发送）',
    'aria-label': '评论内容'
  });
  const quoteSlot = node('div', { class: 'mt-2' });
  const mentionChipSlot = node('div', { class: 'flex flex-wrap gap-1' });
  const hint = node('div', { class: 'form-hint' }, '回复他人时自动生成引用卡片，@ 提及会高亮显示');
  const counter = node('div', { class: 'form-hint' }, `0 / ${MAX_LENGTH}`);
  const mentionButton = node('button', { class: 'btn btn-soft btn-sm', type: 'button' }, '＋ @提及');
  const stickerButton = node('button', { class: 'btn btn-soft btn-sm', type: 'button' }, '😊 表情包');
  const submitButton = node('button', { class: 'btn btn-primary btn-sm', type: 'button' }, '发表评论');
  const stickerPopover = createStickerPopover({
    isLoggedIn: () => Boolean(store.user),
    onRequireLogin: () => openLoginModal(),
    onPickSticker: (_st, token) => {
      const sep = textarea.value && !textarea.value.endsWith(' ') && !textarea.value.endsWith('\n') ? ' ' : '';
      insertAtCursor(textarea, `${sep}${token} `);
      counter.textContent = `${textarea.value.length} / ${MAX_LENGTH}`;
      stickerPopover.close();
    },
    onPickEmoji: (emoji) => {
      insertAtCursor(textarea, emoji);
      counter.textContent = `${textarea.value.length} / ${MAX_LENGTH}`;
    }
  });
  stickerButton.addEventListener('click', () => stickerPopover.toggle());

  // 内联可折叠 @提及 搜索面板
  const mentionSearchInput = node('input', {
    class: 'input',
    type: 'text',
    placeholder: '输入昵称或编号（如 SYZ-1001）搜索要 @提及 的用户',
    'aria-label': '搜索 @提及 用户'
  });
  const mentionSearchBtn = node('button', { class: 'btn btn-soft btn-sm', type: 'button' }, '搜索');
  const mentionCloseBtn = node('button', { class: 'btn btn-ghost btn-sm', type: 'button' }, '收起');
  const mentionResults = node('div', { class: 'flex flex-wrap gap-2 mt-2' });
  const mentionPanel = node('div', { class: 'card mt-2' }, [
    node('div', { class: 'card-body' }, [
      node('div', { class: 'search-bar' }, [mentionSearchInput, mentionSearchBtn, mentionCloseBtn]),
      mentionResults
    ])
  ]);
  mentionPanel.hidden = true;

  textarea.addEventListener('input', () => {
    counter.textContent = `${textarea.value.length} / ${MAX_LENGTH}`;
  });
  textarea.addEventListener('keydown', (event) => {
    if ((event.ctrlKey || event.metaKey) && event.key === 'Enter') {
      event.preventDefault();
      submit();
    }
  });

  function renderQuote() {
    clear(quoteSlot);
    if (!quote) return;
    const cancel = node('button', { class: 'btn btn-ghost btn-sm', type: 'button' }, '取消引用');
    cancel.addEventListener('click', () => {
      quote = null;
      renderQuote();
    });
    quoteSlot.appendChild(node('div', { class: 'flex flex-wrap gap-1' }, [
      buildQuoteCard(quote),
      cancel
    ]));
  }

  function renderMentionChips() {
    clear(mentionChipSlot);
    mentionIds.length = 0;
    selectedMentions.forEach((item, index) => {
      mentionIds.push(item.id);
      const removeBtn = node('button', {
        class: 'btn btn-icon btn-sm',
        type: 'button',
        'aria-label': `移除提及 ${item.nickname}`
      }, '×');
      removeBtn.addEventListener('click', () => {
        selectedMentions.splice(index, 1);
        renderMentionChips();
      });
      mentionChipSlot.appendChild(node('span', { class: 'chip is-active' }, [
        `@${item.nickname}（${item.code || ''}）`,
        removeBtn
      ]));
    });
  }

  function selectMentionCandidate(target) {
    const nickname = String(target.nickname || target.username || '').trim();
    if (!nickname) return;
    if (!selectedMentions.some((item) => Number(item.id) === Number(target.id))) {
      selectedMentions.push({
        id: Number(target.id),
        nickname,
        code: String(target.code || '')
      });
      renderMentionChips();
    }
    const token = `@${nickname} `;
    textarea.value = textarea.value.trim()
      ? `${textarea.value.replace(/\s*$/, '')} ${token}`
      : token;
    counter.textContent = `${textarea.value.length} / ${MAX_LENGTH}`;
    mentionPanel.hidden = true;
    mentionSearchInput.value = '';
    clear(mentionResults);
    textarea.focus();
  }

  let searchToken = 0;
  async function runMentionSearch() {
    const keyword = mentionSearchInput.value.trim();
    const token = (searchToken += 1);
    clear(mentionResults);
    if (!keyword) {
      mentionResults.appendChild(node('span', { class: 'form-hint' }, '输入昵称或 SYZ-xxxx 编号即可查找候选人'));
      return;
    }
    mentionResults.appendChild(node('span', { class: 'form-hint' }, '搜索中…'));
    try {
      const data = await apiGet(`/api/users/search?q=${encodeURIComponent(keyword)}`);
      if (token !== searchToken) return;
      clear(mentionResults);
      const users = ((data && data.users) || []).slice(0, 8);
      if (!users.length) {
        mentionResults.appendChild(node('span', { class: 'text-muted' }, '没有找到匹配的用户'));
        return;
      }
      for (const user of users) {
        const labelName = String(user.nickname || user.username || '');
        const candidateBtn = node('button', {
          class: 'btn btn-ghost btn-sm flex gap-2',
          type: 'button',
          'aria-label': `提及 ${labelName}`
        }, [
          renderAvatar(user, 'xs'),
          node('span', {}, labelName),
          user.code ? node('span', { class: 'badge badge-code' }, String(user.code)) : null
        ]);
        candidateBtn.addEventListener('click', () => selectMentionCandidate(user));
        mentionResults.appendChild(candidateBtn);
      }
    } catch (error) {
      if (token !== searchToken) return;
      clear(mentionResults);
      mentionResults.appendChild(node('span', { class: 'text-muted' }, '用户搜索失败，请稍后再试'));
    }
  }

  const scheduleMentionSearch = debounce(() => runMentionSearch(), 250);
  mentionSearchInput.addEventListener('input', () => scheduleMentionSearch());
  mentionSearchInput.addEventListener('keydown', (event) => {
    if (event.key !== 'Enter') return;
    event.preventDefault();
    scheduleMentionSearch.cancel();
    runMentionSearch();
  });
  mentionSearchBtn.addEventListener('click', () => {
    scheduleMentionSearch.cancel();
    runMentionSearch();
  });
  mentionCloseBtn.addEventListener('click', () => {
    mentionPanel.hidden = true;
  });

  function pickMention() {
    mentionPanel.hidden = !mentionPanel.hidden;
    if (!mentionPanel.hidden) {
      if (!mentionSearchInput.value.trim()) {
        clear(mentionResults);
        mentionResults.appendChild(node('span', { class: 'form-hint' }, '输入昵称或 SYZ-xxxx 编号即可查找候选人'));
      }
      mentionSearchInput.focus();
    }
  }

  async function submit() {
    const content = textarea.value.trim();
    if (!content) {
      toastError('评论内容不能为空');
      return;
    }
    if (content.length > MAX_LENGTH) {
      toastError(`评论内容不能超过 ${MAX_LENGTH} 个字符`);
      return;
    }
    submitButton.disabled = true;
    try {
      const parsed = await resolveMentionIds(content);
      const mentions = [];
      for (const id of mentionIds.concat(parsed)) {
        if (!mentions.includes(id)) mentions.push(id);
      }
      const payload = { content, mentions: mentions.slice(0, 10) };
      if (quote && quote.id) payload.quote_comment_id = quote.id;

      const data = await apiPost(`/api/posts/${postId}/comments`, payload);
      textarea.value = '';
      counter.textContent = `0 / ${MAX_LENGTH}`;
      quote = null;
      selectedMentions.length = 0;
      renderMentionChips();
      mentionPanel.hidden = true;
      mentionSearchInput.value = '';
      clear(mentionResults);
      renderQuote();
      toastSuccess('评论成功');
      celebrate(data && data.exp, submitButton);
      if (typeof onCreated === 'function') onCreated((data && data.comment) || null);
    } catch (error) {
      reportError(error, '评论失败');
    } finally {
      submitButton.disabled = false;
    }
  }

  mentionButton.addEventListener('click', pickMention);
  submitButton.addEventListener('click', submit);

  body.appendChild(textarea);
  body.appendChild(quoteSlot);
  body.appendChild(mentionChipSlot);
  body.appendChild(hint);
  body.appendChild(counter);
  body.appendChild(node('div', { class: 'action-group' }, [mentionButton, stickerButton, submitButton]));
  body.appendChild(stickerPopover.element);
  body.appendChild(mentionPanel);

  return {
    element: card,
    setQuote(comment) {
      quote = comment;
      renderQuote();
      textarea.focus();
    },
    focus() {
      textarea.focus();
    }
  };
}
