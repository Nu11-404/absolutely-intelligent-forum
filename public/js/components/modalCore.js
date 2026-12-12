/**
 * public/js/components/modalCore.js
 * 弹窗底层内核：弹窗栈、遮罩/焦点陷阱/Esc 关闭、内容装载与表单小工具。
 * 被 modal.js（对外门面）与 composeModal.js（发帖弹窗）复用。
 */

import { el, clear } from '../utils/dom.js';

const modalStack = [];
let globalKeyBound = false;

/** #modal-root 兜底创建 */
export function ensureRoot() {
  let root = document.getElementById('modal-root');
  if (!root) {
    root = el('div', { id: 'modal-root' });
    document.body.appendChild(root);
  }
  return root;
}

/** 全局 Esc 监听（只绑定一次） */
function bindGlobalKey() {
  if (globalKeyBound) return;
  globalKeyBound = true;
  document.addEventListener('keydown', (event) => {
    if (event.key !== 'Escape' || !modalStack.length) return;
    event.preventDefault();
    closeTopModal();
  });
}

/** 有弹窗时锁滚动 */
function syncScrollLock() {
  document.body.style.overflow = modalStack.length ? 'hidden' : '';
}

/** 内容可为 string / Node / 数组 / 返回上述值的函数 */
function resolveContent(content) {
  if (content === null || content === undefined) return null;
  if (typeof content === 'function') return resolveContent(content());
  if (Array.isArray(content)) {
    const fragment = document.createDocumentFragment();
    content.forEach((item) => {
      const node = resolveContent(item);
      if (node === null) return;
      if (node instanceof Node) fragment.appendChild(node);
      else fragment.appendChild(document.createTextNode(String(node)));
    });
    return fragment;
  }
  return content;
}

/** 装载内容（null 表示隐藏该区块） */
export function fill(target, content) {
  if (!target) return;
  clear(target);
  const node = resolveContent(content);
  if (node === null) {
    target.hidden = true;
    return;
  }
  target.hidden = false;
  if (node instanceof Node) target.appendChild(node);
  else target.textContent = String(node);
}

/** 表单行：label + 控件 + 可选提示 */
export function field(label, control, hint) {
  const row = el('div', { class: 'form-field' }, [el('label', { class: 'form-label' }, label), control]);
  if (hint) row.appendChild(el('div', { class: 'form-hint' }, hint));
  return row;
}

/** 展示 .form-error */
export function showFormError(node, message) {
  if (!node) return;
  node.textContent = String(message || '提交失败，请稍后再试');
  node.classList.remove('hidden');
}

/** 隐藏 .form-error */
export function hideFormError(node) {
  if (!node) return;
  node.textContent = '';
  node.classList.add('hidden');
}

/**
 * 打开弹窗
 * @returns {{root:HTMLElement, element:HTMLElement, close:Function, isClosed:Function,
 *            setTitle:Function, setBody:Function, setFooter:Function, setBusy:Function}}
 */
export function openModal({ title = '', body = null, footer = null, size = '', onClose = null, beforeClose = null } = {}) {
  bindGlobalKey();
  let closed = false;
  let closingGuard = false;
  const overlay = el('div', { class: 'modal-overlay fade-in' });
  const sizeClass = size === 'sm' ? ' modal-sm' : size === 'lg' ? ' modal-lg' : '';
  const box = el('div', {
    class: 'modal' + sizeClass,
    role: 'dialog',
    'aria-modal': 'true',
    'aria-label': title || '弹窗',
    tabindex: '-1'
  });
  const titleNode = el('div', { class: 'modal-title' }, title || '');
  const closeBtn = el('button', {
    class: 'btn btn-icon modal-close',
    type: 'button',
    'aria-label': '关闭弹窗',
    onClick: () => handle.close()
  }, '×');
  const bodyEl = el('div', { class: 'modal-body' });
  const footerEl = el('div', { class: 'modal-footer' });
  box.appendChild(el('div', { class: 'modal-header' }, [titleNode, closeBtn]));
  box.appendChild(bodyEl);
  box.appendChild(footerEl);
  overlay.appendChild(box);

  function finalizeClose() {
    if (closed) return;
    closed = true;
    const index = modalStack.indexOf(handle);
    if (index >= 0) modalStack.splice(index, 1);
    overlay.classList.remove('fade-in');
    overlay.classList.add('fade-out');
    setTimeout(() => {
      if (overlay.parentNode) overlay.parentNode.removeChild(overlay);
    }, 180);
    syncScrollLock();
    const top = modalStack[modalStack.length - 1];
    if (top && top.element && typeof top.element.focus === 'function') top.element.focus();
    if (typeof onClose === 'function') {
      try {
        onClose();
      } catch (error) {
        console.error('[modal] onClose 回调异常:', error);
      }
    }
  }

  function close(opts = {}) {
    if (closed) return;
    const force = Boolean(opts && opts.force);
    if (!force && typeof beforeClose === 'function') {
      if (closingGuard) return;
      closingGuard = true;
      Promise.resolve(beforeClose())
        .then((allow) => {
          closingGuard = false;
          if (allow !== false) finalizeClose();
        })
        .catch(() => {
          closingGuard = false;
        });
      return;
    }
    finalizeClose();
  }

  const handle = {
    root: overlay,
    element: box,
    close,
    isClosed: () => closed,
    setTitle(text) {
      titleNode.textContent = String(text || '');
    },
    setBody(content) {
      fill(bodyEl, content);
    },
    setFooter(content) {
      fill(footerEl, content);
    },
    setBusy(flag) {
      box.classList.toggle('is-busy', Boolean(flag));
      closeBtn.disabled = Boolean(flag);
    }
  };

  overlay.addEventListener('click', (event) => {
    if (event.target === overlay) handle.close();
  });
  box.addEventListener('keydown', (event) => {
    if (event.key !== 'Tab') return;
    const focusables = box.querySelectorAll(
      'a[href], button:not([disabled]), input:not([disabled]), textarea:not([disabled]), select:not([disabled]), [tabindex]:not([tabindex="-1"])'
    );
    if (!focusables.length) return;
    const first = focusables[0];
    const last = focusables[focusables.length - 1];
    if (event.shiftKey && document.activeElement === first) {
      event.preventDefault();
      last.focus();
    } else if (!event.shiftKey && document.activeElement === last) {
      event.preventDefault();
      first.focus();
    }
  });

  handle.setBody(body);
  handle.setFooter(footer);
  ensureRoot().appendChild(overlay);
  modalStack.push(handle);
  syncScrollLock();
  setTimeout(() => {
    const focusable = box.querySelector('input:not([type="hidden"]), textarea, select, button');
    (focusable || box).focus();
  }, 30);
  return handle;
}

/** 关闭最上层弹窗 */
export function closeTopModal(opts = {}) {
  const top = modalStack[modalStack.length - 1];
  if (top) top.close(opts);
}

/** 关闭全部弹窗 */
export function closeAllModals() {
  while (modalStack.length) {
    const top = modalStack[modalStack.length - 1];
    if (!top) break;
    top.close({ force: true });
  }
}
