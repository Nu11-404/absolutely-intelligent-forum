/**
 * public/js/components/composeModal.js
 * 发帖弹窗：版块选择、标题、正文、图片上传（带进度，≤9 张 / ≤1MB）、@提及。
 * 由 modal.js 统一对外再导出。
 */

import { el, clear, debounce } from '../utils/dom.js';
import { api } from '../api/client.js';
import { store } from '../app.js';
import { toastSuccess, showExpResult } from './toast.js';
import { openModal, closeTopModal, field, showFormError, hideFormError } from './modalCore.js';
import { confirmDialog } from './modal.js';
import { compressImageFile, formatBytes } from '../utils/media.js';
import { renderMarkdown } from '../utils/markdown.js';
import {
  postDraftKey, saveDraft, loadDraft, clearDraft, isDraftDirty, formatDraftClock
} from '../utils/drafts.js';
import { createStickerPopover, insertAtCursor } from './stickerPicker.js';

/** 仅管理员 / 开发者可发帖的分区名（「精华」由系统按「加精」自动汇聚） */
const BLOCKED_BOARD_NAMES = ['精华'];

/** 仅开发者可发帖的分区名（「更新日志」由开发者维护，管理员同样受限） */
const DEVELOPER_ONLY_BOARD_NAMES = ['更新日志'];

/** 数字 id 数组规整（任何非数组都兜底成 []） */
function toIdList(list) {
  return Array.isArray(list) ? list.map(Number) : [];
}

/** 取发帖权限上下文：优先用调用方传入的 boards，其次 store.boards */
function resolveBoardIds(boards) {
  const fromArg = boards && typeof boards === 'object' && !Array.isArray(boards) ? boards : null;
  const fromStore = store.boards && typeof store.boards === 'object' ? store.boards : {};
  const pick = (key) => {
    if (fromArg && Array.isArray(fromArg[key])) return toIdList(fromArg[key]);
    return toIdList(fromStore[key]);
  };
  return { joinedIds: pick('joinedIds'), manageableIds: pick('manageableIds') };
}

/**
 * 该版块是否在当前用户的发帖权限内 —— 与后端 POST /api/posts 的 createPost 规则逐条对齐：
 * · 未登录 / 版块未通过审批 → 不可发；
 * · 「更新日志」仅 developer；「精华」仅 admin / developer；
 * · 主吧：登录用户都能发；
 * · 自建吧：已加入 / 管理员·开发者 / 自己是创建者 / 自己在可管理列表里 才可发。
 * @param {object} board 版块对象
 * @param {{joinedIds:number[], manageableIds:number[]}} [ids] 权限上下文（缺省读 store.boards）
 */
function canPostToBoard(board, ids) {
  if (!board) return false;
  const user = store.user;
  if (!user) return false;
  if (String(board.status || 'approved') !== 'approved') return false;
  const isAdminRole = user.role === 'admin' || user.role === 'developer';
  const name = String(board.name || '').trim();
  if (DEVELOPER_ONLY_BOARD_NAMES.indexOf(name) >= 0) return user.role === 'developer';
  if (BLOCKED_BOARD_NAMES.indexOf(name) >= 0) return isAdminRole;
  if (String(board.board_type || 'main') !== 'custom') return true;
  const boardId = Number(board.id);
  const context = ids || resolveBoardIds(null);
  if (toIdList(context.joinedIds).indexOf(boardId) >= 0) return true;
  if (isAdminRole) return true;
  if (Number(board.creator_id) === Number(user.id)) return true;
  return toIdList(context.manageableIds).indexOf(boardId) >= 0;
}

/** 整理可发帖版块：只保留 canPostToBoard 为真的项（主吧 + 自建吧统一走同一判定） */
function normalizeBoards(boards) {
  const ids = resolveBoardIds(boards);
  const usable = (list) => (Array.isArray(list) ? list : [])
    .filter((item) => canPostToBoard(item, ids));
  if (Array.isArray(boards)) return usable(boards);
  if (!boards || typeof boards !== 'object') return [];
  return usable(boards.main).concat(usable(boards.custom));
}

/**
 * 「所有人可见、但仅开发者可发」的系统分区：仍渲染在下拉里，但置灰不可选，
 * 其它没权限的分区（未加入的自建吧 / 待审 / 已解散 / 成员不可发的「精华」）仍然不渲染。
 */
const DISABLED_VISIBLE_BOARD_NAMES = ['更新日志'];

/** 收集候选分区（主吧 + 自建吧，只按状态筛，不按发帖权限），用于渲染置灰项 */
function collectCandidateBoards(boards) {
  const ready = (list) => (Array.isArray(list) ? list : [])
    .filter((item) => item && String(item.status || 'approved') === 'approved');
  if (Array.isArray(boards)) return ready(boards);
  if (!boards || typeof boards !== 'object') return [];
  return ready(boards.main).concat(ready(boards.custom));
}

/* ------------------------------------------------------------------ */
/* 正文编辑器：EasyMDE（内置 vendor，全局 window.EasyMDE）              */
/* ------------------------------------------------------------------ */

/** 精简工具栏：粗体 / 斜体 / 删除线 / 标题 / 引用 / 无序 / 有序 / 代码 / 链接 / 图片 / 预览 / 指南 */
const EASYMDE_TOOLBAR = [
  'bold', 'italic', 'strikethrough', 'heading', '|',
  'quote', 'unordered-list', 'ordered-list', 'code', '|',
  'link', 'image', '|', 'preview', 'guide'
];

/** 编辑器外观微调：只作用于弹窗内的 .EasyMDEContainer，不改 public/css 公共样式 */
const EASYMDE_STYLE = [
  // vendor 里的 font-awesome.min.css 用 ../fonts 相对路径，实际字体在 vendor/font-awesome/fonts/，
  // 这里补一份 @font-face 指到正确位置，保证工具栏图标不出现方框
  "@font-face { font-family: 'FontAwesome'; font-weight: normal; font-style: normal;"
    + " src: url('/vendor/font-awesome/fonts/fontawesome-webfont.woff2?v=4.7.0') format('woff2'),"
    + " url('/vendor/font-awesome/fonts/fontawesome-webfont.woff?v=4.7.0') format('woff'),"
    + " url('/vendor/font-awesome/fonts/fontawesome-webfont.ttf?v=4.7.0') format('truetype'); }",
  '.EasyMDEContainer .CodeMirror { border-color: var(--c-border-strong); }',
  '.EasyMDEContainer .editor-toolbar { border-color: var(--c-border-strong); background: var(--c-surface); }',
  '.EasyMDEContainer .editor-preview, .EasyMDEContainer .editor-preview-side { background: var(--c-surface); }'
].join('\n');

let easyMdeLoader = null;

/** 确保 EasyMDE 可用：index.html 已引入则直接用全局，否则懒加载 vendor 的 CSS/JS */
function loadEasyMDE() {
  if (typeof window === 'undefined' || typeof document === 'undefined') return Promise.resolve(null);
  if (typeof window.EasyMDE === 'function') return Promise.resolve(window.EasyMDE);
  if (easyMdeLoader) return easyMdeLoader;
  easyMdeLoader = new Promise((resolve) => {
    const links = [
      { href: '/vendor/easymde/easymde.min.css', flag: 'data-easymde-css' },
      { href: '/vendor/font-awesome/css/font-awesome.min.css', flag: 'data-fontawesome' }
    ];
    links.forEach((item) => {
      if (document.querySelector('link[' + item.flag + ']')) return;
      const link = document.createElement('link');
      link.rel = 'stylesheet';
      link.href = item.href;
      link.setAttribute(item.flag, '1');
      document.head.appendChild(link);
    });
    const script = document.createElement('script');
    script.src = '/vendor/easymde/easymde.min.js';
    script.async = true;
    script.setAttribute('data-easymde', '1');
    script.onload = () => resolve(typeof window.EasyMDE === 'function' ? window.EasyMDE : null);
    script.onerror = () => resolve(null);
    document.head.appendChild(script);
  });
  return easyMdeLoader;
}

/** 兼容数组或 JSON 字符串形式的图片列表 */
function parseImageList(value) {
  if (Array.isArray(value)) return value.slice();
  if (typeof value === 'string' && value.trim()) {
    try {
      const parsed = JSON.parse(value);
      return Array.isArray(parsed) ? parsed : [];
    } catch (error) {
      return [];
    }
  }
  return [];
}

/** 发帖 / 编辑帖子弹窗 */
export function openComposeModal({
  boards = null,
  defaultBoardId = null,
  onCreated = null,
  editPost = null,
  onUpdated = null
} = {}) {
  const isEdit = Boolean(editPost && editPost.id);
  // 只列出「当前用户真正有权发帖」的版块（规则见 canPostToBoard，与后端 createPost 一致）
  const boardList = isEdit ? [] : normalizeBoards(boards);
  const hasPostableBoard = isEdit || boardList.length > 0;
  // 默认选中：defaultBoardId 不在可发列表（被过滤或无权限）时回退到第一个版块
  const matchedDefault = boardList.some((board) => String(board.id) === String(defaultBoardId));
  const selectedBoardId = matchedDefault ? defaultBoardId : (hasPostableBoard && boardList.length ? boardList[0].id : null);

  const selectedFontStyle = isEdit ? String(editPost.font_style || '') : '';
  const serverDisableMd = isEdit ? Boolean(editPost.disable_markdown) : false;
  const serverImages = isEdit ? parseImageList(editPost.images) : [];
  const draftKey = postDraftKey({
    userId: store.user && store.user.id,
    editPostId: isEdit ? editPost.id : null
  });
  const baseline = isEdit ? {
    title: String(editPost.title || ''),
    content: String(editPost.content || ''),
    disableMarkdown: serverDisableMd,
    fontStyle: selectedFontStyle,
    images: serverImages.slice()
  } : null;
  const savedDraft = loadDraft(draftKey);
  const restoredDraft = savedDraft && isDraftDirty(savedDraft, baseline) ? savedDraft : null;

  const state = {
    images: restoredDraft && Array.isArray(restoredDraft.images) ? restoredDraft.images.slice() : serverImages.slice(),
    mentions: [],
    uploading: 0
  };
  let submittedOk = false;
  let draftInterval = null;
  let onBeforeUnload = null;
  const errorBox = el('div', { class: 'form-error hidden' });
  // 候选分区 → option 规格：可发的正常可选；「更新日志」对所有人渲染但禁用；其余不可发的不渲染
  const candidates = collectCandidateBoards(boards);
  const postableIds = boardList.map((board) => Number(board.id));
  const optionSpecs = [];
  candidates.forEach((board) => {
    const candidateId = Number(board.id);
    const name = String(board.name || '').trim();
    if (postableIds.indexOf(candidateId) >= 0) {
      optionSpecs.push({ id: candidateId, label: String(board.name || ''), disabled: false });
      return;
    }
    if (DISABLED_VISIBLE_BOARD_NAMES.indexOf(name) >= 0) {
      optionSpecs.push({ id: candidateId, label: name + '（仅开发者可发）', disabled: true });
    }
  });
  const boardSelect = el('select', {
    class: 'select',
    'aria-label': '选择版块',
    disabled: !hasPostableBoard
  }, optionSpecs.length
    ? optionSpecs.map((spec) => (spec.disabled
      ? el('option', {
        value: String(spec.id),
        disabled: true,
        title: '该分区仅开发者可发布',
        'aria-label': '该分区仅开发者可发布'
      }, spec.label)
      : el('option', {
        value: String(spec.id),
        selected: String(spec.id) === String(selectedBoardId)
      }, spec.label)))
    : [el('option', { value: '' }, '暂无可发帖的分区')]);
  const initDisableMd = restoredDraft ? Boolean(restoredDraft.disableMarkdown) : serverDisableMd;
  const MD_PLACEHOLDER = '支持 Markdown：# 标题、**粗体**、- 列表、> 引用、`代码`';
  const PLAIN_PLACEHOLDER = '纯文本模式：不解析 Markdown / 公式 / 代码块，空格缩进与换行将原样保留…';
  const MD_HINT = '支持 Markdown（工具栏可加粗 / 标题 / 列表 / 引用 / 代码 / 链接 / 图片，内置预览）；可使用 @ 提及他人';
  const PLAIN_HINT = '已禁用 Markdown：不会解析 Markdown 语法、公式或缩进代码块，空格与换行将原样展示；可使用 @ 提及他人';
  const titleInput = el('input', { class: 'input', type: 'text', maxlength: '80', placeholder: '一句话说清主题（2~80 字）' });
  const disableMdInput = el('input', { type: 'checkbox' });
  disableMdInput.checked = initDisableMd;
  const disableMdToggle = el('label', {
    class: 'compose-md-toggle',
    title: '勾选后不解析 Markdown、LaTeX 与缩进代码块，空格与换行原样展示'
  }, [
    disableMdInput,
    el('span', null, '禁用 Markdown（按纯文本原样排版，保留缩进与换行）')
  ]);
  const contentHint = el('div', { class: 'form-hint' }, initDisableMd ? PLAIN_HINT : MD_HINT);
  const contentInput = el('textarea', {
    class: 'textarea',
    rows: '8',
    placeholder: initDisableMd ? PLAIN_PLACEHOLDER : MD_PLACEHOLDER
  });
  if (restoredDraft) {
    titleInput.value = String(restoredDraft.title || '');
    contentInput.value = String(restoredDraft.content || '');
    if (!isEdit && restoredDraft.boardId && postableIds.indexOf(Number(restoredDraft.boardId)) >= 0) {
      boardSelect.value = String(restoredDraft.boardId);
    }
  } else if (isEdit) {
    titleInput.value = String(editPost.title || '');
    contentInput.value = String(editPost.content || '');
  }
  // EasyMDE 实例（vendor 未就绪或禁用 Markdown 时使用原生 textarea）
  let easyMDE = null;
  let editorMounted = false;
  let modalHandle = null;

  /** 读正文：优先走编辑器实例 */
  function readContent() {
    if (easyMDE && typeof easyMDE.value === 'function') return String(easyMDE.value() || '');
    return String(contentInput.value || '');
  }

  /** 写正文：同步到编辑器实例或原生 textarea */
  function writeContent(value) {
    const text = String(value === null || value === undefined ? '' : value);
    if (easyMDE && typeof easyMDE.value === 'function') easyMDE.value(text);
    else contentInput.value = text;
  }

  /** 聚焦正文 */
  function focusContent() {
    if (easyMDE && easyMDE.codemirror && typeof easyMDE.codemirror.focus === 'function') {
      easyMDE.codemirror.focus();
      return;
    }
    contentInput.focus();
  }

  /** 挂载 EasyMDE（失败时静默保留原生 textarea） */
  async function mountEditor() {
    if (editorMounted || disableMdInput.checked) return;
    editorMounted = true;
    const Ctor = await loadEasyMDE();
    if (!Ctor || disableMdInput.checked || !contentInput.isConnected) {
      editorMounted = false;
      return;
    }
    try {
      if (modalHandle && modalHandle.element && !modalHandle.element.querySelector('style[data-easymde-style]')) {
        modalHandle.element.appendChild(el('style', { 'data-easymde-style': '1' }, EASYMDE_STYLE));
      }
      easyMDE = new Ctor({
        element: contentInput,
        autoDownloadFontAwesome: false,
        spellChecker: false,
        status: false,
        minHeight: '260px',
        placeholder: contentInput.placeholder,
        toolbar: EASYMDE_TOOLBAR,
        // 预览复用站内渲染管线（marked + DOMPurify），与帖子实际渲染完全一致且已消毒
        previewRender: (plainText) => renderMarkdown(plainText)
      });
      if (easyMDE && easyMDE.codemirror && typeof easyMDE.codemirror.on === 'function') {
        easyMDE.codemirror.on('change', () => scheduleDraftSave());
      }
    } catch (error) {
      console.error('[composeModal] EasyMDE 初始化失败，回退原生输入框:', error);
      easyMDE = null;
      editorMounted = false;
    }
  }

  /** 弹窗关闭或切换为纯文本：销毁编辑器，解绑 EasyMDE 在 document 上的监听，避免内存泄漏 */
  function destroyEditor() {
    if (!easyMDE) {
      editorMounted = false;
      return;
    }
    const currentText = readContent();
    try {
      easyMDE.toTextArea();
    } catch (error) {
      console.error('[composeModal] EasyMDE 销毁失败:', error);
    }
    easyMDE = null;
    editorMounted = false;
    contentInput.value = currentText;
  }

  const draftStatus = el('span', { class: 'aif-draft-status' },
    restoredDraft ? '已恢复本地草稿 (' + formatDraftClock(restoredDraft.updatedAt) + ')' : '支持本地实时自动保存草稿');

  function readDraftSnapshot() {
    return {
      title: String(titleInput.value || ''),
      content: readContent(),
      boardId: !isEdit && boardSelect.value ? Number(boardSelect.value) : null,
      disableMarkdown: Boolean(disableMdInput.checked),
      fontStyle: selectedFontStyle,
      images: state.images.slice()
    };
  }

  function flushDraftNow() {
    if (submittedOk) return;
    const snap = readDraftSnapshot();
    if (!isDraftDirty(snap, baseline)) {
      clearDraft(draftKey);
      draftStatus.textContent = '支持本地实时自动保存草稿';
      return;
    }
    const saved = saveDraft(draftKey, snap);
    if (saved) draftStatus.textContent = '✓ 已自动保存草稿 ' + formatDraftClock(saved.updatedAt);
  }
  const scheduleDraftSave = debounce(flushDraftNow, 350);

  titleInput.addEventListener('input', scheduleDraftSave);
  contentInput.addEventListener('input', scheduleDraftSave);
  boardSelect.addEventListener('change', scheduleDraftSave);

  disableMdInput.addEventListener('change', () => {
    const plain = Boolean(disableMdInput.checked);
    contentInput.placeholder = plain ? PLAIN_PLACEHOLDER : MD_PLACEHOLDER;
    contentHint.textContent = plain ? PLAIN_HINT : MD_HINT;
    if (plain) {
      destroyEditor();
    } else {
      void mountEditor();
    }
    scheduleDraftSave();
  });

  const stickerToggleBtn = el('button', { class: 'btn btn-soft btn-sm', type: 'button' }, '😊 表情包');
  const stickerPopover = createStickerPopover({
    isLoggedIn: () => Boolean(store.user),
    onPickSticker: (_st, token) => {
      const cur = readContent();
      const sep = cur && !cur.endsWith(' ') && !cur.endsWith('\n') ? ' ' : '';
      if (easyMDE && easyMDE.codemirror) {
        easyMDE.codemirror.replaceSelection(sep + token + ' ');
        easyMDE.codemirror.focus();
      } else {
        insertAtCursor(contentInput, sep + token + ' ');
      }
      stickerPopover.close();
      scheduleDraftSave();
    },
    onPickEmoji: (emoji) => {
      if (easyMDE && easyMDE.codemirror) {
        easyMDE.codemirror.replaceSelection(emoji);
        easyMDE.codemirror.focus();
      } else {
        insertAtCursor(contentInput, emoji);
      }
      scheduleDraftSave();
    }
  });
  stickerToggleBtn.addEventListener('click', () => stickerPopover.toggle());
  const uploadHint = el('div', { class: 'form-hint' },
    state.images.length ? '已上传 ' + state.images.length + '/9 张' : '最多 9 张，单张不超过 1MB');
  const fileInput = el('input', { class: 'input', type: 'file', accept: 'image/*', multiple: true });
  // 上传前压缩 / 上传进度：文件框下方的 .text-muted 单行提示，结束后清空
  const uploadStatus = el('div', { class: 'text-muted' });
  const photoGrid = el('div', { class: 'moment-grid mt-2' });
  const mentionInput = el('input', { class: 'input', type: 'text', placeholder: '搜索用户（编号 / 昵称）以添加 @提及' });
  const mentionResults = el('div', { class: 'flex flex-wrap gap-1 mt-2' });
  const mentionChips = el('div', { class: 'flex flex-wrap gap-1 mt-2' });
  const submitBtn = el('button', {
    class: 'btn btn-primary',
    type: 'button',
    disabled: !hasPostableBoard,
    onClick: () => submit()
  }, isEdit ? '保存修改' : '发布');
  if (!isEdit && !hasPostableBoard) showFormError(errorBox, '暂无可发帖的分区');

  function renderPhotos() {
    clear(photoGrid);
    uploadHint.textContent = state.images.length
      ? '已上传 ' + state.images.length + '/9 张'
      : '最多 9 张，单张不超过 1MB';
    state.images.forEach((url, index) => {
      const cell = el('div', { class: 'moment-photo' });
      cell.appendChild(el('img', {
        src: url,
        alt: '第 ' + (index + 1) + ' 张配图',
        style: 'width:100%;height:100%;object-fit:cover;border-radius:inherit'
      }));
      cell.appendChild(el('button', {
        class: 'btn btn-icon btn-sm',
        type: 'button',
        'aria-label': '移除第 ' + (index + 1) + ' 张图片',
        onClick: () => {
          state.images.splice(index, 1);
          renderPhotos();
          scheduleDraftSave();
        }
      }, '×'));
      photoGrid.appendChild(cell);
    });
  }
  if (state.images.length) renderPhotos();

  function renderMentions() {
    clear(mentionChips);
    state.mentions.forEach((mention, index) => {
      mentionChips.appendChild(el('span', { class: 'chip' }, [
        '@' + mention.nickname,
        el('button', {
          class: 'btn btn-icon btn-sm',
          type: 'button',
          'aria-label': '移除提及 ' + mention.nickname,
          onClick: () => {
            state.mentions.splice(index, 1);
            renderMentions();
          }
        }, '×')
      ]));
    });
  }

  function addMention(user) {
    const nickname = String(user.nickname || user.username || '');
    if (!nickname) return;
    if (state.mentions.some((item) => Number(item.id) === Number(user.id))) return;
    state.mentions.push({ id: Number(user.id), nickname });
    const current = readContent();
    const separator = current && !current.endsWith(' ') ? ' ' : '';
    writeContent(current + separator + '@' + nickname + ' ');
    mentionInput.value = '';
    clear(mentionResults);
    renderMentions();
    focusContent();
  }

  const searchMentions = debounce(async (query) => {
    if (!query) {
      clear(mentionResults);
      return;
    }
    try {
      const data = await api.get('/api/users/search?q=' + encodeURIComponent(query));
      const users = (data && data.users) || [];
      clear(mentionResults);
      if (!users.length) {
        mentionResults.appendChild(el('span', { class: 'text-muted' }, '没有找到匹配的用户'));
        return;
      }
      users.slice(0, 8).forEach((user) => {
        mentionResults.appendChild(el('button', {
          class: 'chip',
          type: 'button',
          onClick: () => addMention(user)
        }, '@' + String(user.nickname || user.username)));
      });
    } catch (error) {
      mentionResults.appendChild(el('span', { class: 'text-muted' }, '搜索用户失败'));
    }
  }, 260);

  mentionInput.addEventListener('input', () => searchMentions(mentionInput.value.trim()));

  fileInput.addEventListener('change', async () => {
    const files = Array.prototype.slice.call(fileInput.files || []);
    fileInput.value = '';
    if (!files.length) return;
    try {
      for (let i = 0; i < files.length; i += 1) {
        const file = files[i];
        const index = i + 1;
        if (state.images.length >= 9) {
          showFormError(errorBox, '最多只能上传 9 张图片');
          break;
        }
        // ① 浏览器端先压缩（失败自动回退原文件，绝不阻断上传）
        uploadStatus.textContent = '正在压缩第 ' + index + ' 张…';
        const compressed = await compressImageFile(file, {
          maxSize: 1920,
          quality: 0.82,
          maxBytes: 1024 * 1024
        });
        const uploadFile = compressed.file;
        if (compressed.compressed) {
          uploadStatus.textContent = '第 ' + index + ' 张已压缩 '
            + formatBytes(compressed.originalSize) + ' → ' + formatBytes(compressed.compressedSize);
        }
        if (uploadFile.size > 1024 * 1024) {
          showFormError(errorBox, '第 ' + index + ' 张压缩后仍超过 1MB，请换一张');
          continue;
        }
        // ② 再走原有上传逻辑
        state.uploading += 1;
        uploadStatus.textContent = '正在上传（' + (state.images.length + 1) + '/9）…';
        const form = new FormData();
        form.append('file', uploadFile);
        try {
          const data = await api.upload('/api/upload/photo', form, {
            onProgress: (percent) => {
              uploadStatus.textContent = '正在上传（' + (state.images.length + 1) + '/9）…' + percent + '%';
            }
          });
          if (data && data.url) {
            state.images.push(data.url);
            scheduleDraftSave();
          }
          renderPhotos();
        } catch (error) {
          showFormError(errorBox, error && error.message ? error.message : '图片上传失败');
        } finally {
          state.uploading -= 1;
        }
      }
    } finally {
      uploadStatus.textContent = '';
      uploadHint.textContent = state.images.length
        ? '已上传 ' + state.images.length + '/9 张'
        : '最多 9 张，单张不超过 1MB';
    }
  });

  async function submit() {
    hideFormError(errorBox);
    const title = titleInput.value.trim();
    const disableMd = Boolean(disableMdInput.checked);
    const rawContent = readContent();
    const content = disableMd
      ? rawContent.replace(/\r\n/g, '\n').replace(/^(?:[ \t]*\n)+/, '').replace(/\s+$/, '')
      : rawContent.trim();
    let boardId = null;
    if (!isEdit) {
      boardId = Number(boardSelect.value);
      // 通过键盘 / DOM 强行选中置灰的系统分区（「更新日志」）→ 明确拦截
      const forcedBoard = candidates.find((board) => Number(board.id) === boardId) || null;
      if (forcedBoard && !canPostToBoard(forcedBoard)
        && DISABLED_VISIBLE_BOARD_NAMES.indexOf(String(forcedBoard.name || '').trim()) >= 0) {
        showFormError(errorBox, '该分区仅开发者可发布');
        return;
      }
      if (!boardList.length) {
        showFormError(errorBox, '暂无可发帖的分区');
        return;
      }
      if (!boardId) {
        showFormError(errorBox, '请选择要发布的版块');
        return;
      }
      // 弹窗打开期间权限可能变化：选中的版块若已不在可发范围，回退到第一个可发版块并提示
      const selectedBoard = boardList.find((board) => Number(board.id) === boardId) || null;
      if (!selectedBoard || !canPostToBoard(selectedBoard)) {
        const fallback = boardList.find((board) => canPostToBoard(board)) || null;
        if (!fallback) {
          showFormError(errorBox, '暂无可发帖的分区');
          return;
        }
        boardSelect.value = String(fallback.id);
        showFormError(errorBox, '你已没有该分区发帖权限，已切换到「' + String(fallback.name || '') + '」');
        return;
      }
    }
    if (title.length < 2) {
      showFormError(errorBox, '标题至少 2 个字');
      titleInput.focus();
      return;
    }
    if (!rawContent.trim() || !content.trim()) {
      showFormError(errorBox, '正文不能为空');
      focusContent();
      return;
    }
    if (state.uploading > 0) {
      showFormError(errorBox, '图片还在上传，请稍候再发布');
      return;
    }
    const originalText = submitBtn.textContent;
    submitBtn.disabled = true;
    submitBtn.textContent = isEdit ? '保存中…' : '发布中…';
    try {
      if (isEdit) {
        const payload = {
          title,
          content,
          disable_markdown: disableMd,
          images: state.images.slice(),
          mentions: state.mentions.map((item) => item.id)
        };
        if (selectedFontStyle) payload.font_style = selectedFontStyle;
        const data = await api.patch('/api/posts/' + editPost.id, payload);
        submittedOk = true;
        clearDraft(draftKey);
        writeContent('');
        closeTopModal({ force: true });
        toastSuccess('帖子已更新');
        if (typeof onUpdated === 'function') onUpdated((data && data.post) ? data.post : data);
        return;
      }
      const data = await api.post('/api/posts', {
        board_id: boardId,
        title,
        content,
        disable_markdown: disableMd,
        images: state.images.slice(),
        mentions: state.mentions.map((item) => item.id)
      });
      submittedOk = true;
      clearDraft(draftKey);
      writeContent('');
      closeTopModal({ force: true });
      toastSuccess('发布成功');
      if (data && data.exp) showExpResult(data.exp, null);
      if (typeof onCreated === 'function') onCreated(data);
    } catch (error) {
      showFormError(errorBox, error && error.message ? error.message : (isEdit ? '更新失败，请稍后再试' : '发布失败，请稍后再试'));
    } finally {
      submitBtn.disabled = false;
      submitBtn.textContent = originalText;
    }
  }

  const formFields = [];
  if (restoredDraft) {
    const discardBtn = el('button', {
      class: 'btn btn-ghost btn-sm',
      type: 'button',
      onClick: () => {
        clearDraft(draftKey);
        titleInput.value = isEdit ? String(editPost.title || '') : '';
        writeContent(isEdit ? String(editPost.content || '') : '');
        disableMdInput.checked = serverDisableMd;
        state.images = serverImages.slice();
        renderPhotos();
        draftBanner.remove();
        draftStatus.textContent = isEdit ? '已还原原帖内容' : '草稿已清空';
      }
    }, isEdit ? '还原原文' : '清空草稿');
    const draftBanner = el('div', { class: 'aif-draft-bar' }, [
      el('span', null, '📝 已自动恢复上次未发布的草稿（' + formatDraftClock(restoredDraft.updatedAt) + ' 保存）'),
      discardBtn
    ]);
    formFields.push(draftBanner);
  }
  if (!isEdit) formFields.push(el('div', { class: 'form-row' }, [field('版块', boardSelect)]));
  formFields.push(
    field('标题', titleInput),
    field('正文', el('div', null, [
      disableMdToggle,
      contentInput,
      el('div', { class: 'flex flex-wrap gap-2 mt-2' }, [stickerToggleBtn]),
      stickerPopover.element,
      contentHint
    ])),
    field('配图', el('div', null, [fileInput, uploadStatus, uploadHint, photoGrid])),
    field('@提及', el('div', null, [mentionInput, mentionResults, mentionChips]),
      '点击搜索结果即可提及，发布时会写入 mentions 列表'),
    errorBox
  );
  const body = el('div', { class: 'form' }, formFields);
  const footer = el('div', { class: 'flex gap-2', style: 'width:100%;align-items:center' }, [
    draftStatus,
    el('button', { class: 'btn btn-ghost', type: 'button', onClick: () => closeTopModal() }, '取消'),
    submitBtn
  ]);
  draftInterval = setInterval(() => {
    if (!submittedOk && isDraftDirty(readDraftSnapshot(), baseline)) flushDraftNow();
  }, 5000);
  if (draftInterval && typeof draftInterval.unref === 'function') draftInterval.unref();
  onBeforeUnload = (event) => {
    if (submittedOk) return;
    const snap = readDraftSnapshot();
    if (!isDraftDirty(snap, baseline)) return;
    saveDraft(draftKey, snap);
    event.preventDefault();
    event.returnValue = '内容尚未发布，确认离开？';
  };
  window.addEventListener('beforeunload', onBeforeUnload);

  modalHandle = openModal({
    title: isEdit ? '编辑帖子' : '发布新帖',
    body,
    footer,
    size: 'lg',
    beforeClose: async () => {
      if (submittedOk) return true;
      const snap = readDraftSnapshot();
      if (!isDraftDirty(snap, baseline)) return true;
      saveDraft(draftKey, snap);
      return confirmDialog({
        title: '确认离开编辑页？',
        message: '内容尚未发布，确认离开？（当前草稿已自动保存在本地，下次进入将自动恢复）',
        confirmText: '确认离开',
        cancelText: '继续编辑',
        danger: true
      });
    },
    onClose: () => {
      if (draftInterval) { clearInterval(draftInterval); draftInterval = null; }
      if (onBeforeUnload) { window.removeEventListener('beforeunload', onBeforeUnload); onBeforeUnload = null; }
      destroyEditor();
    }
  });
  if (!disableMdInput.checked) void mountEditor();
  return modalHandle;
}