/**
 * public/js/utils/markdown.js
 * 站内 Markdown 渲染管线（全部本地内置，无 CDN 依赖）：
 *
 *   原文 → marked 解析 → DOMPurify 消毒 → 后处理（数学公式 / 代码高亮 / 表情 / 上下标 / 懒加载 / 外链）
 *
 * 后处理一律在**消毒之后**执行，且只改造已受控的节点，不会引入用户可控的标签。
 * 任何一步失败都退化为「转义 + 换行」的纯文本渲染，绝不白屏。
 */
import { escapeHtml } from './dom.js';
import { hasMathSyntax, ensureKaTeX, ensureHighlightJs } from './vendorLoader.js';

/* ------------------------------------------------------------------ */
/* 配置                                                                */
/* ------------------------------------------------------------------ */

const PURIFY_OPTIONS = {
  ALLOWED_URI_REGEXP: /^(?:(?:https?|mailto):|[^a-z]|[a-z+.-]+(?:[^a-z+.:-]|$))/i,
  ADD_ATTR: ['target', 'rel', 'loading', 'checked', 'disabled', 'type'],
  ADD_TAGS: ['input']
};

const MATH_DELIMITERS = [
  { left: '$$', right: '$$', display: true },
  { left: '$', right: '$', display: false },
  { left: '\\[', right: '\\]', display: true },
  { left: '\\(', right: '\\)', display: false }
];

/** 常用 emoji 简码（够用即可，避免引入整套 emoji 库） */
const EMOJI_MAP = {
  smile: '😄', grin: '😁', joy: '😂', wink: '😉', heart: '❤️', broken_heart: '💔',
  thumbsup: '👍', '+1': '👍', thumbsdown: '👎', ok_hand: '👌', clap: '👏', pray: '🙏',
  fire: '🔥', star: '⭐', sparkles: '✨', rocket: '🚀', tada: '🎉', gift: '🎁',
  eyes: '👀', thinking: '🤔', sweat_smile: '😅', cry: '😢', sob: '😭', angry: '😠',
  confused: '😕', sunglasses: '😎', sleeping: '😴', poo: '💩', ghost: '👻', skull: '💀',
  check: '✅', x: '❌', warning: '⚠️', question: '❓', exclamation: '❗', bulb: '💡',
  coffee: '☕', beer: '🍺', cake: '🍰', apple: '🍎', cat: '🐱', dog: '🐶',
  book: '📖', pencil: '✏️', memo: '📝', lock: '🔒', key: '🔑', link: '🔗'
};

/* ------------------------------------------------------------------ */
/* 工具                                                                */
/* ------------------------------------------------------------------ */

/** 是否像 Markdown（仅用于提示，不影响渲染） */
export function looksLikeMarkdown(text) {
  return /(^|\n)\s{0,3}(#{1,6}\s|>\s|[-*+]\s|\d+[.)]\s|```)/.test(String(text || ''))
    || /\*\*[^*]+\*\*|\[[^\]]+\]\([^)]+\)|~~[^~]+~~/.test(String(text || ''));
}

/** 纯文本降级渲染（vendor 缺失时，仍保留自定义表情渲染） */
function fallbackRender(source) {
  return escapeHtml(source)
    .replace(/!\[sticker(?::([^\]]*))?\]\(([^)\s]+)\)/gi, (match, label, rawUrl) => {
      const url = String(rawUrl || '').trim();
      if (!((url.startsWith('/') && !url.startsWith('//')) || /^https?:\/\//i.test(url))) return match;
      const safe = url.replace(/[\\"'()<>\s]/g, '');
      const alt = label ? `sticker:${label}` : 'sticker';
      return `<img class="aif-sticker-img" src="${escapeHtml(safe)}" alt="${escapeHtml(alt)}" loading="lazy" />`;
    })
    .replace(/@([A-Za-z0-9_\u4e00-\u9fa5-]{1,20})/g, '<span class="mention">@$1</span>')
    .replace(/\r?\n/g, '<br />');
}

/** 只在文本节点上做替换：跳过代码块 / 行内代码 / 已有数学公式 */
function mapTextNodes(root, transform) {
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, {
    acceptNode(node) {
      const parent = node.parentElement;
      if (!parent) return NodeFilter.FILTER_REJECT;
      if (parent.closest('pre, code, .katex, .md-copy')) return NodeFilter.FILTER_REJECT;
      return NodeFilter.FILTER_ACCEPT;
    }
  });
  const nodes = [];
  while (walker.nextNode()) nodes.push(walker.currentNode);
  for (const node of nodes) {
    const next = transform(node.nodeValue);
    if (next !== node.nodeValue) node.nodeValue = next;
  }
}

/** 把文本节点里的 :emoji: 换成实际表情 */
function applyEmoji(root) {
  mapTextNodes(root, (text) => text.replace(/:([a-z0-9_+-]{2,20}):/gi, (match, code) => EMOJI_MAP[code.toLowerCase()] || match));
}

/** 上下标：~下标~ 与 ^上标^（两侧需要空格或边界，避免误伤 URL） */
function applySubSup(root) {
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, {
    acceptNode(node) {
      const parent = node.parentElement;
      if (!parent) return NodeFilter.FILTER_REJECT;
      if (parent.closest('pre, code, .katex, a')) return NodeFilter.FILTER_REJECT;
      return NodeFilter.FILTER_ACCEPT;
    }
  });
  const nodes = [];
  while (walker.nextNode()) nodes.push(walker.currentNode);
  for (const node of nodes) {
    const text = node.nodeValue;
    if (!/[~^]/.test(text)) continue;
    const html = escapeHtml(text)
      .replace(/(^|[\s(（])\^([^\s^]{1,40})\^/g, '$1<sup>$2</sup>')
      .replace(/(^|[\s(（])~([^\s~]{1,40})~/g, '$1<sub>$2</sub>');
    if (html !== escapeHtml(text)) {
      const span = document.createElement('span');
      span.innerHTML = html;
      node.replaceWith(...span.childNodes);
    }
  }
}

/** 图片懒加载 + 点击放大标记（表情包自动识别为紧凑 .aif-sticker-img） */
function decorateImages(root) {
  root.querySelectorAll('img').forEach((img) => {
    img.setAttribute('loading', 'lazy');
    img.setAttribute('decoding', 'async');
    const alt = String(img.getAttribute('alt') || '').trim().toLowerCase();
    const src = String(img.getAttribute('src') || '');
    if (alt === 'sticker' || alt.startsWith('sticker:') || src.includes('/api/media/stickers/')) {
      img.classList.add('aif-sticker-img');
    } else {
      img.classList.add('md-zoomable');
    }
  });
}

/** 外链统一新窗口打开；站内相对链接不加 */
function decorateLinks(root) {
  root.querySelectorAll('a[href]').forEach((a) => {
    const href = a.getAttribute('href') || '';
    if (/^https?:\/\//i.test(href)) {
      a.setAttribute('target', '_blank');
      a.setAttribute('rel', 'noopener noreferrer');
    }
  });
}

/** 代码块高亮（highlight.js 未加载时保持纯文本） */
function highlightCode(root) {
  const hljs = typeof window !== 'undefined' ? window.hljs : null;
  if (!hljs || typeof hljs.highlightElement !== 'function') return;
  root.querySelectorAll('pre code').forEach((block) => {
    if (block.dataset.highlighted === 'yes') return;
    try {
      if (!block.className) block.classList.add('language-plaintext');
      hljs.highlightElement(block);
    } catch (error) {
      /* 单块高亮失败不影响其它内容 */
    }
  });
}

/** 数学公式排版（KaTeX 未加载时公式以源码展示） */
function renderMath(root) {
  const renderer = typeof window !== 'undefined' ? window.renderMathInElement : null;
  if (typeof renderer !== 'function') return;
  try {
    renderer(root, {
      delimiters: MATH_DELIMITERS,
      throwOnError: false,
      errorColor: '#b8402f',
      strict: false,
      trust: false,
      ignoredTags: ['script', 'noscript', 'style', 'textarea', 'pre', 'code']
    });
  } catch (error) {
    /* 公式失败不影响正文 */
  }
}

/* ------------------------------------------------------------------ */
/* 主渲染                                                              */
/* ------------------------------------------------------------------ */

/**
 * 渲染 Markdown → 安全 HTML。
 * @param {string} source 原始文本
 * @returns {string} 可直接赋给 innerHTML 的 HTML
 */
export function renderMarkdown(source) {
  const raw = String(source === null || source === undefined ? '' : source);
  if (!raw.trim()) return '';

  const engine = typeof window !== 'undefined' ? window.marked : null;
  const purify = typeof window !== 'undefined' ? window.DOMPurify : null;
  if (!engine || typeof engine.parse !== 'function') return fallbackRender(raw);

  let safe;
  try {
    const html = engine.parse(raw, { gfm: true, breaks: true });
    safe = purify && typeof purify.sanitize === 'function' ? purify.sanitize(html, PURIFY_OPTIONS) : fallbackRender(raw);
  } catch (error) {
    return fallbackRender(raw);
  }

  try {
    const holder = document.createElement('div');
    holder.innerHTML = safe;
    applyEmoji(holder);
    applySubSup(holder);
    decorateImages(holder);
    decorateLinks(holder);
    renderMath(holder);
    highlightCode(holder);
    return holder.innerHTML;
  } catch (error) {
    return safe;
  }
}

/** 异步按需补强已挂载 DOM 节点内的数学公式（KaTeX）与代码高亮（Highlight.js） */
export function enhanceMarkdownElement(root) {
  if (!root || typeof window === 'undefined') return;
  if (hasMathSyntax(root.textContent)) {
    if (typeof window.renderMathInElement === 'function') {
      renderMath(root);
    } else {
      ensureKaTeX().then((fn) => {
        if (fn) renderMath(root);
      });
    }
  }
  const hasCode = Boolean(root.querySelector('pre code'));
  if (hasCode) {
    if (window.hljs && typeof window.hljs.highlightElement === 'function') {
      highlightCode(root);
    } else {
      ensureHighlightJs().then((hljs) => {
        if (hljs) highlightCode(root);
      });
    }
  }
}
