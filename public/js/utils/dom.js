/**
 * public/js/utils/dom.js
 * 通用 DOM 构造与格式化工具 —— 全站组件 / 视图共用，不引入任何第三方依赖。
 * 约定：所有用户输入渲染前必须经过 escapeHtml 转义。
 */

const ESCAPE_MAP = Object.freeze({
  '&': '&amp;',
  '<': '&lt;',
  '>': '&gt;',
  '"': '&quot;',
  "'": '&#39;',
  '`': '&#96;'
});

/** HTML 转义（@ 提及请先转义再做替换） */
export function escapeHtml(str) {
  if (str === null || str === undefined) return '';
  return String(str).replace(/[&<>"'`]/g, (ch) => ESCAPE_MAP[ch]);
}

/** 递归追加子节点：字符串按纯文本处理（不解析 HTML，避免 XSS） */
function appendChildren(node, children) {
  if (children === null || children === undefined || children === false) return;
  if (Array.isArray(children)) {
    children.forEach((child) => appendChildren(node, child));
    return;
  }
  if (children instanceof Node) {
    node.appendChild(children);
    return;
  }
  node.appendChild(document.createTextNode(String(children)));
}

/**
 * 创建元素
 * attrs 支持：class / dataset / style / html / text / children / value / checked /
 *             disabled / selected / readOnly / hidden / on*（事件监听）/ 其它原样作为属性
 */
export function el(tag, attrs = null, children = null) {
  const node = document.createElement(tag);
  if (attrs && typeof attrs === 'object') {
    Object.keys(attrs).forEach((key) => {
      const value = attrs[key];
      if (value === null || value === undefined || value === false) return;
      if (key === 'class' || key === 'className') {
        node.className = Array.isArray(value) ? value.filter(Boolean).join(' ') : String(value);
      } else if (key === 'dataset') {
        Object.keys(value).forEach((dataKey) => {
          const dataValue = value[dataKey];
          if (dataValue !== null && dataValue !== undefined) node.dataset[dataKey] = String(dataValue);
        });
      } else if (key === 'style') {
        if (typeof value === 'string') node.setAttribute('style', value);
        else Object.assign(node.style, value);
      } else if (key === 'html') {
        node.innerHTML = String(value);
      } else if (key === 'text') {
        node.textContent = String(value);
      } else if (key === 'children') {
        appendChildren(node, value);
      } else if (key.slice(0, 2) === 'on' && typeof value === 'function') {
        node.addEventListener(key.slice(2).toLowerCase(), value);
      } else if (
        key === 'value' || key === 'checked' || key === 'disabled' ||
        key === 'selected' || key === 'readOnly' || key === 'hidden'
      ) {
        node[key] = value;
      } else {
        node.setAttribute(key, value === true ? '' : String(value));
      }
    });
  }
  appendChildren(node, children);
  return node;
}

/** 单元素查询 */
export function qs(selector, root = document) {
  if (!root || typeof root.querySelector !== 'function') return null;
  return root.querySelector(selector);
}

/** 多元素查询（返回真数组） */
export function qsa(selector, root = document) {
  if (!root || typeof root.querySelectorAll !== 'function') return [];
  return Array.prototype.slice.call(root.querySelectorAll(selector));
}

/** 清空子节点 */
export function clear(node) {
  if (!node) return node;
  while (node.firstChild) node.removeChild(node.firstChild);
  return node;
}

/** 防抖（返回值带 .cancel()） */
export function debounce(fn, wait = 200) {
  let timer = null;
  function debounced(...args) {
    if (timer) clearTimeout(timer);
    timer = setTimeout(() => {
      timer = null;
      fn.apply(this, args);
    }, wait);
  }
  debounced.cancel = () => {
    if (timer) clearTimeout(timer);
    timer = null;
  };
  return debounced;
}

function trimZero(num) {
  const fixed = num.toFixed(1);
  return fixed.slice(-2) === '.0' ? fixed.slice(0, -2) : fixed;
}

/** 大数字缩写：1234 → '1.2k' */
export function compactNumber(n) {
  const value = Number(n);
  if (!Number.isFinite(value)) return '0';
  const abs = Math.abs(value);
  if (abs < 1000) return String(Math.round(value));
  if (abs < 1000000) return trimZero(value / 1000) + 'k';
  if (abs < 1000000000) return trimZero(value / 1000000) + 'M';
  return trimZero(value / 1000000000) + 'B';
}

/** 头像占位文字：英文取首字母大写，中文取前两个字 */
export function initials(name) {
  const text = String(name === null || name === undefined ? '' : name).trim();
  if (!text) return '?';
  if (/^[\x20-\x7E]/.test(text)) return text.charAt(0).toUpperCase();
  return Array.from(text).slice(0, 2).join('');
}

function pad2(value) {
  return (value < 10 ? '0' : '') + value;
}

/** 解析时间：兼容 SQLite 'YYYY-MM-DD HH:MM:SS'(UTC) / ISO / 时间戳 / Date */
function toDate(value) {
  if (value === null || value === undefined || value === '') return null;
  if (value instanceof Date) return Number.isNaN(value.getTime()) ? null : value;
  if (typeof value === 'number') {
    const fromNumber = new Date(value);
    return Number.isNaN(fromNumber.getTime()) ? null : fromNumber;
  }
  const text = String(value).trim();
  if (!text) return null;
  if (/^\d{4}-\d{2}-\d{2}[ T]\d{2}:\d{2}(:\d{2})?(\.\d+)?$/.test(text)) {
    const utc = new Date(text.replace(' ', 'T') + 'Z');
    if (!Number.isNaN(utc.getTime())) return utc;
  }
  if (/^\d{4}-\d{2}-\d{2}$/.test(text)) {
    const local = new Date(text + 'T00:00:00');
    if (!Number.isNaN(local.getTime())) return local;
  }
  const parsed = new Date(text);
  return Number.isNaN(parsed.getTime()) ? null : parsed;
}

function startOfDay(date) {
  const copy = new Date(date.getTime());
  copy.setHours(0, 0, 0, 0);
  return copy.getTime();
}

/** 日期：'2026-01-08' */
export function formatDate(value) {
  const date = toDate(value);
  if (!date) return '';
  return date.getFullYear() + '-' + pad2(date.getMonth() + 1) + '-' + pad2(date.getDate());
}

/** 相对时间：刚刚 / 5 分钟前 / 3 小时前 / 昨天 12:30 / 3 天前 / 2026-01-08 */
export function formatTime(value) {
  const date = toDate(value);
  if (!date) return '';
  const diff = Date.now() - date.getTime();
  if (diff < 60 * 1000) return '刚刚';
  if (diff < 60 * 60 * 1000) return Math.floor(diff / 60000) + ' 分钟前';
  if (diff < 24 * 60 * 60 * 1000) return Math.floor(diff / 3600000) + ' 小时前';
  const dayDiff = Math.round((startOfDay(new Date()) - startOfDay(date)) / 86400000);
  if (dayDiff === 1) return '昨天 ' + pad2(date.getHours()) + ':' + pad2(date.getMinutes());
  if (dayDiff > 1 && dayDiff < 7) return dayDiff + ' 天前';
  return formatDate(date);
}
