/**
 * public/js/utils/vendorLoader.js
 * 按需懒加载内置重型第三方库（KaTeX / Highlight.js），避免首屏阻塞渲染，显著降低跨区高 RTT 首屏耗时。
 * 全站 100% 本地 /vendor/ 路径，零外部 CDN。
 */

let katexPromise = null;
let hljsPromise = null;

function injectStylesheet(href, flagAttr) {
  if (typeof document === 'undefined' || !document.head) return;
  if (document.querySelector(`link[${flagAttr}]`) || document.querySelector(`link[href="${href}"]`)) return;
  const link = document.createElement('link');
  link.rel = 'stylesheet';
  link.href = href;
  link.setAttribute(flagAttr, '1');
  document.head.appendChild(link);
}

function loadScriptOnce(src, flagAttr) {
  if (typeof document === 'undefined' || !document.head) return Promise.resolve(false);
  const existing = document.querySelector(`script[${flagAttr}]`) || document.querySelector(`script[src="${src}"]`);
  if (existing) {
    if (existing.dataset.loaded === '1') return Promise.resolve(true);
    return new Promise((resolve) => {
      existing.addEventListener('load', () => resolve(true), { once: true });
      existing.addEventListener('error', () => resolve(false), { once: true });
    });
  }
  return new Promise((resolve) => {
    const script = document.createElement('script');
    script.src = src;
    script.async = true;
    script.setAttribute(flagAttr, '1');
    script.addEventListener('load', () => {
      script.dataset.loaded = '1';
      resolve(true);
    }, { once: true });
    script.addEventListener('error', () => resolve(false), { once: true });
    document.head.appendChild(script);
  });
}

/** 轻量判断文本中是否包含 LaTeX 公式定界符 */
export function hasMathSyntax(text) {
  const s = String(text || '');
  return /\$\$[\s\S]+?\$\$|\$[^$\n]+\$|\\\([\s\S]+?\\\)|\\\[[\s\S]+?\\\]/.test(s);
}

/** 按需加载 KaTeX CSS + katex.min.js + auto-render.min.js */
export function ensureKaTeX() {
  if (typeof window === 'undefined' || typeof document === 'undefined') return Promise.resolve(null);
  if (typeof window.renderMathInElement === 'function') return Promise.resolve(window.renderMathInElement);
  if (katexPromise) return katexPromise;
  injectStylesheet('/vendor/katex/katex.min.css', 'data-vendor-katex-css');
  katexPromise = loadScriptOnce('/vendor/katex/katex.min.js', 'data-vendor-katex-js')
    .then((ok) => (ok ? loadScriptOnce('/vendor/katex/auto-render.min.js', 'data-vendor-katex-auto') : false))
    .then(() => (typeof window.renderMathInElement === 'function' ? window.renderMathInElement : null))
    .catch(() => null);
  return katexPromise;
}

/** 按需加载 Highlight.js CSS + highlight.min.js */
export function ensureHighlightJs() {
  if (typeof window === 'undefined' || typeof document === 'undefined') return Promise.resolve(null);
  if (window.hljs && typeof window.hljs.highlightElement === 'function') return Promise.resolve(window.hljs);
  if (hljsPromise) return hljsPromise;
  injectStylesheet('/vendor/highlight/github.min.css', 'data-vendor-hljs-css');
  hljsPromise = loadScriptOnce('/vendor/highlight/highlight.min.js', 'data-vendor-hljs-js')
    .then(() => (window.hljs && typeof window.hljs.highlightElement === 'function' ? window.hljs : null))
    .catch(() => null);
  return hljsPromise;
}
