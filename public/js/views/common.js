/**
 * public/js/views/common.js
 * 视图层公共工具：DOM 构造、富文本（@ 提及高亮）、媒体地址校验、
 * 骨架屏 / 空态 / 表格构造、后端响应解包、经验结算统一封装。
 *
 * 约定：本文件只提供纯函数与小工具，不持有任何视图状态。
 * 所有用户输入在渲染前必须经过 escapeHtml 或 textContent 处理。
 */
import { el, escapeHtml, formatTime } from '../utils/dom.js';
import { renderMarkdown, enhanceMarkdownElement } from '../utils/markdown.js';
import { toastError, toastSuccess, showExpResult } from '../components/toast.js';
import { renderAvatar, renderIdentity } from '../components/badgeRenderer.js';
import { api } from '../api/client.js';

/** 与 docs/API_CONTRACT.md §7 保持一致的特殊字体样式白名单 */
export const FONT_STYLES = ['royal', 'serif', 'mono', 'glow', 'hand'];
/** 帖子流默认分页大小 */
export const PAGE_SIZE = 12;
/** 需要按 DOM 属性（而非 setAttribute）赋值的字段 */
const PROP_ATTRS = ['value', 'checked', 'disabled', 'selected', 'multiple'];

/** 为元素应用属性 / 样式 / 数据集 / 事件监听（先建元素再赋属性，行为完全可控） */
function applyAttrs(element, attrs = {}) {
  for (const [key, value] of Object.entries(attrs || {})) {
    if (value === null || value === undefined || value === false) continue;
    if (key === 'class') { element.className = String(value); continue; }
    if (key === 'text') { element.textContent = String(value); continue; }
    if (key === 'html') { element.innerHTML = String(value); continue; }
    if (key === 'dataset') {
      for (const [dataKey, dataValue] of Object.entries(value)) element.dataset[dataKey] = String(dataValue);
      continue;
    }
    if (key === 'style') {
      if (typeof value === 'string') element.setAttribute('style', value);
      else Object.assign(element.style, value);
      continue;
    }
    if (key === 'on') {
      for (const [eventName, handler] of Object.entries(value)) {
        if (typeof handler === 'function') element.addEventListener(eventName, handler);
      }
      continue;
    }
    if (PROP_ATTRS.includes(key)) { element[key] = value; continue; }
    element.setAttribute(key, String(value));
  }
}

/** 创建元素：node('div', { class: 'card', on: { click: fn } }, [子节点或字符串]) */
export function node(tag, attrs = {}, children = []) {
  const element = el(tag, {});
  applyAttrs(element, attrs);
  append(element, children);
  return element;
}

/** 递归追加子节点（支持字符串 / 节点 / 数组，跳过 null、undefined、布尔假值） */
export function append(parent, children) {
  const list = Array.isArray(children) ? children : [children];
  for (const child of list) {
    if (child === null || child === undefined || child === false || child === true) continue;
    if (Array.isArray(child)) { append(parent, child); continue; }
    if (child instanceof Node) parent.appendChild(child);
    else parent.appendChild(document.createTextNode(String(child)));
  }
  return parent;
}

/** 后端响应解包：兼容 { success, data } 与直接返回 data 两种实现 */
export function unwrap(payload) {
  if (payload && typeof payload === 'object' && 'success' in payload && 'data' in payload) return payload.data;
  return payload;
}

export async function apiGet(path) { return unwrap(await api.get(path)); }
export async function apiPost(path, body) { return unwrap(await api.post(path, body)); }
export async function apiPatch(path, body) { return unwrap(await api.patch(path, body)); }
export async function apiDel(path) { return unwrap(await api.del(path)); }
export async function apiUpload(path, formData, options) { return unwrap(await api.upload(path, formData, options)); }

/** 媒体地址安全校验：只允许站点相对路径与 http(s) 绝对地址，剔除危险字符 */
export function safeMediaUrl(raw) {
  const url = String(raw || '').trim();
  if (!url) return '';
  if (!((url.startsWith('/') && !url.startsWith('//')) || /^https?:\/\//i.test(url))) return '';
  return url.replace(/[\\"'()<>\s]/g, '');
}

/** 特殊字体 class（未授权的样式直接忽略，绝不拼接到 DOM 中） */
export function fontClass(style) {
  const value = String(style || '').trim().toLowerCase();
  return FONT_STYLES.includes(value) ? `post-font-${value}` : '';
}

/* ------------------------------------------------------------------ */
/* 富文本装饰：代码复制 / 图片灯箱 / 表格横向滚动                        */
/* ------------------------------------------------------------------ */

/** 复制文本：优先剪贴板，失败回退为选中目标节点内容（不打断用户操作） */
function copyToClipboard(text, fallbackNode) {
  const value = String(text || '');
  try {
    if (typeof navigator !== 'undefined' && navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
      navigator.clipboard.writeText(value).catch(() => selectNodeText(fallbackNode));
      return;
    }
  } catch (error) {
    /* 权限被拒 → 走选中回退 */
  }
  selectNodeText(fallbackNode);
}

/** 选中节点文本（复制失败时的兜底，让用户手按 Ctrl+C） */
function selectNodeText(target) {
  if (!target || typeof document === 'undefined' || typeof window === 'undefined') return;
  try {
    const range = document.createRange();
    range.selectNodeContents(target);
    const selection = window.getSelection();
    if (!selection) return;
    selection.removeAllRanges();
    selection.addRange(range);
  } catch (error) {
    /* 某些环境不支持选区，忽略 */
  }
}

/** 打开图片灯箱：复用空间动态的 openLightbox，动态引入避免与 momentComposer 形成静态循环依赖 */
function openImageLightbox(src) {
  const url = String(src || '');
  if (!url) return;
  const fallback = () => {
    if (typeof window !== 'undefined' && typeof window.open === 'function') {
      window.open(url, '_blank', 'noopener');
    }
  };
  import('./momentComposer.js')
    .then((module) => {
      if (module && typeof module.openLightbox === 'function') module.openLightbox(url);
      else fallback();
    })
    .catch(fallback);
}

/**
 * 富文本装饰层（幂等）：给 pre 加复制按钮、给 md-zoomable 图片绑灯箱、表格包一层横向滚动容器。
 * 在 innerHTML 写入之后执行，只操作已受控节点，不引入用户可控标签。
 */
export function decorateRichText(box) {
  if (!box || box.dataset.mdDecorated === '1') return box;
  box.dataset.mdDecorated = '1';
  // ① 代码块复制按钮
  Array.prototype.forEach.call(box.querySelectorAll('pre'), (pre) => {
    if (pre.querySelector('.md-copy')) return;
    const code = pre.querySelector('code') || pre;
    const button = node('button', {
      class: 'md-copy',
      type: 'button',
      'aria-label': '复制代码',
      style: 'position:absolute;top:6px;right:6px'
    }, '复制');
    button.addEventListener('click', (event) => {
      event.preventDefault();
      event.stopPropagation();
      copyToClipboard(code.textContent || '', code);
      button.textContent = '已复制';
      setTimeout(() => {
        button.textContent = '复制';
      }, 1500);
    });
    pre.style.position = 'relative';
    pre.appendChild(button);
  });
  // ② 图片灯箱
  Array.prototype.forEach.call(box.querySelectorAll('img.md-zoomable'), (image) => {
    if (image.dataset.zoomBound === '1') return;
    image.dataset.zoomBound = '1';
    image.style.cursor = 'zoom-in';
    image.addEventListener('click', () => openImageLightbox(image.currentSrc || image.src));
  });
  // ③ 表格横向滚动容器
  Array.prototype.forEach.call(box.querySelectorAll('table'), (table) => {
    const parent = table.parentNode;
    if (!parent) return;
    if (parent.classList && parent.classList.contains('md-table-wrap')) return;
    const wrap = node('div', { class: 'md-table-wrap', style: 'overflow-x:auto;width:100%' });
    parent.insertBefore(wrap, table);
    wrap.appendChild(table);
  });
  return box;
}

/**
 * 富文本渲染：支持 Markdown（先转义再解析，渲染器内部保证安全），
 * 同时保留 @提及 高亮；markdown: false 时退化为纯文本 + 换行。
 */
export function richText(content, options = {}) {
  const { className = 'comment-content', fontStyle = null, markdown = true } = options;
  const box = node('div', { class: className });
  const source = String(content === null || content === undefined ? '' : content);
  if (markdown) {
    box.classList.add('md');
    box.innerHTML = renderMarkdown(source);
    decorateRichText(box);
    enhanceMarkdownElement(box);
  } else {
    box.classList.add('md-plain');
    const safe = escapeHtml(source);
    box.innerHTML = safe
      .replace(/@([A-Za-z0-9_\u4e00-\u9fa5-]{1,20})/g, '<span class="mention">@$1</span>');
  }
  const styleClass = fontClass(fontStyle);
  if (styleClass) box.classList.add(styleClass);
  return box;
}

/** 纯文本摘要（自动折叠空白并截断，渲染时使用 textContent 即可） */
export function excerptText(text, max = 120) {
  const raw = String(text === null || text === undefined ? '' : text).replace(/\s+/g, ' ').trim();
  return raw.length > max ? `${raw.slice(0, max)}…` : raw;
}

/** 解析正文中的 @昵称 / @用户名 → 用户 ID 数组（单个解析失败静默跳过） */
export async function resolveMentionIds(content, limit = 5) {
  const tokens = String(content || '').match(/@([A-Za-z0-9_\u4e00-\u9fa5-]{1,20})/g) || [];
  const names = [];
  for (const token of tokens) {
    const name = token.slice(1);
    if (!names.includes(name)) names.push(name);
  }
  const results = await Promise.all(names.slice(0, limit).map(async (name) => {
    try {
      const data = await apiGet(`/api/users/search?q=${encodeURIComponent(name)}`);
      const users = (data && data.users) || [];
      return users.find((user) => user.nickname === name || user.username === name) || null;
    } catch (error) {
      return null;
    }
  }));
  const ids = [];
  for (const user of results) {
    if (user && !ids.includes(user.id)) ids.push(user.id);
  }
  return ids;
}

/** 骨架屏卡片（异步视图加载中占位，禁止白屏） */
export function skeletonCards(count = 3) {
  const wrap = node('div', { class: 'post-list' });
  for (let index = 0; index < count; index += 1) {
    wrap.appendChild(node('div', { class: 'skeleton-card' }, [
      node('div', { class: 'skeleton skeleton-line' }),
      node('div', { class: 'skeleton skeleton-line' }),
      node('div', { class: 'skeleton skeleton-line' })
    ]));
  }
  return wrap;
}

/** 空态卡片，可附带一个操作按钮节点 */
export function emptyState(message, options = {}) {
  const { icon = '·', action = null } = options;
  const children = [
    node('div', { class: 'empty-icon' }, String(icon)),
    node('div', { class: 'empty-text' }, String(message || '这里什么都没有'))
  ];
  if (action instanceof Node) children.push(action);
  return node('div', { class: 'empty-state' }, children);
}

/** 统一错误提示，同时返回错误文案供调用方决定后续逻辑 */
export function reportError(error, fallback = '操作失败，请稍后再试') {
  const message = (error && error.message) ? String(error.message) : fallback;
  toastError(message);
  return message;
}

/** 经验结算统一入口：+EXP 飘字、升级礼花、提示音由 toast 模块负责 */
export function celebrate(expResult, anchor = null) {
  if (!expResult || typeof expResult !== 'object') return;
  try {
    showExpResult(expResult, anchor || null);
  } catch (error) {
    if (expResult.message) toastSuccess(String(expResult.message));
  }
}

/** 时间展示（后端返回 'YYYY-MM-DD HH:mm:ss'） */
export function timeText(value) {
  if (!value) return '';
  try { return formatTime(value); } catch (error) { return String(value); }
}

/** 经验进度条（bar + 可选 meta） */
export function expBar(progress, options = {}) {
  const { showMeta = true } = options;
  const percent = Math.max(0, Math.min(100, Number(progress && progress.percent) || 0));
  const fill = node('div', { class: 'exp-bar-fill' });
  fill.style.width = `${percent}%`;
  const bar = node('div', { class: 'exp-bar' }, fill);
  if (!showMeta) return bar;
  const expValue = Number(progress && progress.exp) || 0;
  const levelEndValue = Number(progress && progress.levelEnd) || 0;
  // 满级 / 满级 ∞ 时分子可能超过分母，改为不显示分母的文案
  let metaText = `经验 ${expValue} / ${levelEndValue}`;
  if (progress && progress.isInfinite) metaText = `满级 ∞ · ${expValue} EXP`;
  else if (progress && progress.isMaxLevel) metaText = `已满级 · ${expValue} EXP`;
  const meta = node('div', { class: 'exp-meta' }, [
    node('span', { class: 'exp-level' }, (progress && progress.label) || 'Lv.1'),
    node('span', { class: 'text-muted' }, metaText)
  ]);
  return node('div', {}, [bar, meta]);
}

/** 表单字段包装：label + 控件 + 可选提示 */
export function formField(label, control, hint = '') {
  return node('div', { class: 'form-field' }, [
    node('div', { class: 'form-label' }, String(label || '')),
    control,
    hint ? node('div', { class: 'form-hint' }, String(hint)) : null
  ]);
}

/** 按钮快捷构造：variant = primary | ghost | soft | danger */
export function actionButton(label, options = {}) {
  const { variant = 'soft', onClick = null, ariaLabel = '', disabled = false } = options;
  const attrs = { class: `btn btn-${variant} btn-sm`, type: 'button', 'aria-label': ariaLabel || String(label) };
  if (disabled) attrs.disabled = true;
  const button = node('button', attrs, String(label));
  if (typeof onClick === 'function') button.addEventListener('click', onClick);
  return button;
}

/** 可选中的 chip（筛选项 / 状态标签） */
export function chip(label, active, onClick) {
  const button = node('button', { class: active ? 'chip is-active' : 'chip', type: 'button' }, String(label));
  if (typeof onClick === 'function') button.addEventListener('click', onClick);
  return button;
}

/** 数据表格：headers 为表头文字数组，rows 为行数组（单元格可为节点 / 字符串） */
export function dataTable(headers, rows, emptyText = '暂无数据') {
  if (!rows || !rows.length) return node('div', { class: 'table-empty' }, emptyText);
  const table = node('table', { class: 'data-table' });
  table.appendChild(node('thead', {}, [
    node('tr', {}, headers.map((header) => node('th', {}, String(header))))
  ]));
  const tbody = node('tbody');
  for (const row of rows) {
    tbody.appendChild(node('tr', {}, row.map((cell) => {
      if (cell instanceof Node) return node('td', {}, cell);
      return node('td', {}, String(cell === null || cell === undefined ? '' : cell));
    })));
  }
  table.appendChild(tbody);
  return table;
}
/* ------------------------------------------------------------------------ */
/* 用户卡片（好友列表 / 关注粉丝列表 / 后台搜索结果共用）                      */
/* ------------------------------------------------------------------------ */

/**
 * 通用用户卡片
 * @param {object} user 后端 serializeUser 结果
 * @param {{ onClick?: (user:object)=>void, extra?: Node|string }} options
 *        onClick 由调用方决定跳转或选中逻辑
 */
export function buildUserCard(user, options = {}) {
  if (!user) return node('div', { class: 'table-empty' }, '用户不存在');
  const { onClick = null, extra = null } = options;
  const identity = node('div', { class: 'flex flex-wrap gap-1' }, [
    renderIdentity(user, { showCode: true })
  ]);
  const card = node('div', { class: 'card' }, [
    node('div', { class: 'card-body flex gap-2' }, [
      renderAvatar(user, 'sm'),
      node('div', { class: 'flex flex-wrap gap-1' }, [identity, extra])
    ])
  ]);
  card.style.cursor = 'pointer';
  card.addEventListener('click', (event) => {
    if (event.target.closest('button, a')) return;
    if (typeof onClick === 'function') onClick(user);
  });
  return card;
}