/**
 * public/js/v5/gazetteApp.js
 * V5「纸墨专栏 2.0」(Paper & Ink Column) 生产前端外壳与全功能 SPA 视图。
 * 与经典蓝白版（'classic'）共享同一后端 API 与 History API 路由，通过 state.js 无刷新切换。
 */

import { initGraphicsEngine, destroyGraphicsEngine, spawnInkParticles, isFxActive } from './graphicsEngine.js';
import { setUiTheme } from '../state.js';
import { hasMathSyntax, ensureKaTeX, ensureHighlightJs } from '../utils/vendorLoader.js';
import { buildSpeechFrameVisual, SPEECH_FRAME_PRESETS } from './speechFrame.js?v=20261128v9';
import { openSpeechFrameStudio } from './speechFrameStudio.js?v=20261128v9';
import {
  postDraftKey, saveDraft, loadDraft, clearDraft, isDraftDirty, formatDraftClock
} from '../utils/drafts.js';
import {
  COLOR_SCHEMES, getColorScheme, resolveEffectiveScheme, setColorScheme, toggleDarkMode
} from '../utils/appearance.js';
import { openAppearanceModal } from '../components/appearanceModal.js';
import {
  createStickerPopover, isStickerImageEl, renderStickerTokensHtml,
  stickerPreviewExcerpt, insertAtCursor, collectStickerByUrl, invalidateStickerCache
} from '../components/stickerPicker.js';

const FONT_STYLE_LABELS = {
  royal: '御玺楷体 (Royal)',
  serif: '宋刻刊本 (Serif)',
  mono: '铅字等宽 (Mono)',
  glow: '靛蓝光晕 (Glow)',
  hand: '手书批注 (Hand)'
};

const DISABLED_VISIBLE_BOARD_NAMES = ['更新日志'];

const V5_SHELL_HTML = `
  <svg aria-hidden="true" width="0" height="0" style="position:absolute;width:0;height:0;overflow:hidden;pointer-events:none">
    <defs>
      <filter id="v5-paper-grain" x="0%" y="0%" width="100%" height="100%">
        <feTurbulence type="fractalNoise" baseFrequency="0.72" numOctaves="3" seed="7" stitchTiles="stitch" result="noise" />
        <feColorMatrix type="matrix" in="noise" values="0.25 0 0 0 0.08  0 0.23 0 0 0.08  0 0 0.20 0 0.12  0 0 0 0.75 0" />
      </filter>
      <filter id="v5-seal-carve" x="-10%" y="-10%" width="120%" height="120%">
        <feTurbulence type="fractalNoise" baseFrequency="0.065" numOctaves="2" seed="3" result="sealNoise" />
        <feDisplacementMap in="SourceGraphic" in2="sealNoise" scale="0.85" xChannelSelector="R" yChannelSelector="G" />
      </filter>
    </defs>
  </svg>
  <canvas id="v5-ink-gl" aria-hidden="true"></canvas>
  <svg id="v5-paper-grain-layer" aria-hidden="true"><rect width="100%" height="100%" filter="url(#v5-paper-grain)" /></svg>

  <div class="stage-shell" id="stage-shell">
    <header class="masthead">
      <div class="masthead-inner">
        <div class="brand-group">
          <button type="button" class="brand-btn" id="brand-home-btn" aria-label="返回广场首页">
            <span class="brand-seal" aria-hidden="true">A</span>
            <span class="brand-title">Absolutely Intelligent Forum</span>
            <span class="brand-title-short">AIF 纸墨专栏</span>
          </button>
          <span class="online-pill" id="online-pill" title="最近 5 分钟活跃在线人数">
            <span class="online-dot"></span>
            <span class="mono" id="online-count">—</span>
          </span>
        </div>

        <nav class="pill-nav" id="pill-nav" aria-label="主导航">
          <span class="pill-glider" id="pill-glider" aria-hidden="true"></span>
          <button type="button" class="pill-nav-btn is-active" data-view="feed">广场</button>
          <button type="button" class="pill-nav-btn" data-view="boards">版块</button>
          <button type="button" class="pill-nav-btn" data-view="space">空间</button>
          <button type="button" class="pill-nav-btn" data-view="friends">好友</button>
          <button type="button" class="pill-nav-btn" data-view="messages">
            消息 <span class="nav-badge hidden" id="nav-unread-badge">0</span>
          </button>
          <button type="button" class="pill-nav-btn hidden" id="nav-admin-btn" data-view="admin">
            后台 <span class="nav-badge hidden" id="nav-admin-badge">0</span>
          </button>
        </nav>

        <div class="masthead-actions">
          <button type="button" class="cmd-trigger" id="cmd-open-btn" title="快速搜索与命令面板 (Ctrl+K)">
            <span>🔍</span>
            <span class="cmd-trigger-text">搜索…</span>
            <kbd class="kbd-chip">Ctrl+K</kbd>
          </button>
          <button type="button" class="fx-toggle-btn is-active" id="fx-toggle-btn" title="切换 GPU 水墨视效与粒子动画" aria-pressed="true">
            <span class="fx-toggle-star" aria-hidden="true">✦</span>
            <span class="fx-toggle-label">视效</span>
          </button>
          <button type="button" class="icon-btn" id="v5-color-toggle-btn" title="切换深色 / 浅色模式（右键或点设置可自定义 CSS）" aria-label="切换深色模式">
            <span id="v5-color-toggle-icon">🌙</span>
          </button>
          <button type="button" class="icon-btn" id="v5-appearance-btn" title="外观配色与自定义 CSS" aria-label="外观配色与自定义 CSS">
            <span>🎨</span>
          </button>
          <button type="button" class="icon-btn" id="top-msg-btn" title="消息与信箱" aria-label="消息与信箱">
            <span>✉</span>
            <span class="icon-btn-dot hidden" id="top-unread-dot">0</span>
          </button>
          <button type="button" class="btn btn-primary" id="top-compose-btn">
            <span>＋</span><span class="btn-compose-label">发帖</span>
          </button>
          <div id="account-slot"></div>
        </div>
      </div>
    </header>

    <main class="main-container" id="main-view"></main>

    <footer class="site-footer">
      <div class="v5-footer-row">
        <span>© <span id="v5-footer-year"></span> Absolutely Intelligent Forum</span>
        <span>·</span>
        <span>新世界网络（<a href="https://nwbbs.cn" target="_blank" rel="noopener noreferrer">nwbbs.cn</a>）</span>
        <span>·</span>
        <span>纸墨专栏 2.0 (V5 Paper &amp; Ink)</span>
      </div>
      <div class="v5-footer-row" style="gap:8px;flex-wrap:wrap">
        <button type="button" class="v5-theme-pill-btn" id="v5-footer-appearance-btn">🎨 深色模式 / 自定义 CSS</button>
        <button type="button" class="v5-theme-pill-btn" id="v5-footer-theme-btn">📐 切换为经典蓝白复古</button>
      </div>
    </footer>
  </div>

  <nav class="mobile-dock" id="mobile-dock" aria-label="移动端主导航">
    <button type="button" class="mobile-dock-btn is-active" data-view="feed"><span>📰</span><span>广场</span></button>
    <button type="button" class="mobile-dock-btn" data-view="boards"><span>🗂</span><span>版块</span></button>
    <button type="button" class="mobile-dock-btn" data-view="space"><span>✨</span><span>空间</span></button>
    <button type="button" class="mobile-dock-btn" data-view="friends"><span>👥</span><span>好友</span></button>
    <button type="button" class="mobile-dock-btn" data-view="messages">
      <span>✉</span><span>消息</span>
      <span class="nav-badge hidden" id="mobile-unread-badge" style="position:absolute;top:3px;right:8px">0</span>
    </button>
    <button type="button" class="mobile-dock-btn hidden" id="mobile-admin-btn" data-view="admin">
      <span>🛠</span><span>后台</span>
      <span class="nav-badge hidden" id="mobile-admin-badge" style="position:absolute;top:3px;right:10px">0</span>
    </button>
  </nav>

  <div class="peek-backdrop" id="peek-backdrop"></div>
  <aside class="peek-drawer" id="peek-drawer" role="dialog" aria-modal="true" aria-label="帖子阅读抽屉">
    <div class="peek-header">
      <div style="display:flex;align-items:center;gap:8px;min-width:0" id="peek-header-meta"></div>
      <div style="display:flex;align-items:center;gap:6px;flex-shrink:0">
        <button type="button" class="btn btn-sm" id="peek-expand-btn" title="切换全屏/侧滑阅读">展开全屏</button>
        <button type="button" class="btn btn-sm btn-ghost" id="peek-close-btn" title="关闭 (Esc)">✕ 关闭</button>
      </div>
    </div>
    <div class="peek-scroll" id="peek-body"></div>
  </aside>

  <div id="v5-modal-root"></div>
  <div id="v5-lightbox-root"></div>
  <div class="toast-stack" id="v5-toast-root" aria-live="polite"></div>
  <canvas id="v5-fx-canvas" aria-hidden="true"></canvas>
`;

let v5Root = null;
let mountController = null;
let onlineTimer = null;
let unreadTimer = null;
let activeAdminViewMod = null;
let hostBridge = null;
let v5Booted = false;
let unreadReqSeq = 0;
let pendingNotifReadPromise = Promise.resolve();
let msgRenderSeq = 0;
let activeModalCtrl = null;
let suppressPopstateUntil = 0;
let modalHistorySeq = 0;

const initialState = () => ({
  view: 'feed',
  user: null,
  authConfig: { beta_mode: false, register_open: true, site_name: 'Absolutely Intelligent Forum' },
  summary: null,
  boards: { main: [], custom: [], joinedIds: [], myPending: [], myJoinRequestIds: [], manageableIds: [] },
  announcements: [],
  announceIndex: 0,
  announceOpen: false,
  activeBoardId: null,
  boardStripScrollLeft: 0,
  filters: { q: '', author: '', hasImage: false, sort: 'latest' },
  posts: [],
  postsPage: 0,
  postsTotal: 0,
  postsLoading: false,
  postsReqSeq: 0,
  postsError: null,
  railCollapsed: typeof localStorage !== 'undefined' && localStorage.getItem('aif_v5_rail_collapsed') === '1',
  mobilePassOpen: false,
  mobileFilterOpen: false,
  peekPostId: null,
  peekFull: false,
  peekData: null,
  beforePeekUrl: null,
  profileCode: null,
  profileData: null,
  profileTab: 'moments',
  profileMoments: [],
  profileMomentsTotal: 0,
  profileMomentsPage: 1,
  profilePosts: [],
  unreadTotal: 0,
  unreadNotif: 0,
  unreadDm: 0,
  unreadMailbox: 0,
  unreadByTab: { replies: 0, likes: 0, follows: 0, system: 0, dm: 0, mailbox: 0 },
  lastNotifiedUnread: null,
  adminTodo: 0,
  adminTab: 'overview',
  msgTab: 'replies',
  activeDmCode: null,
  accountMenuOpen: false
});

let state = initialState();

const $ = (sel, root = v5Root) => (root ? root.querySelector(sel) : null);
const $$ = (sel, root = v5Root) => (root ? Array.from(root.querySelectorAll(sel)) : []);

function setClass(el, className, on) {
  if (!el || !el.classList) return;
  if (on) el.classList.add(className);
  else el.classList.remove(className);
}

function syncUserToHostBridge() {
  if (hostBridge && typeof hostBridge.onUserSync === 'function') {
    hostBridge.onUserSync(state.user);
  }
}

function syncBoardsToHostBridge() {
  if (hostBridge && typeof hostBridge.onBoardsSync === 'function') {
    hostBridge.onBoardsSync(state.boards);
  }
}

function teardownAdminViewIfMounted() {
  if (activeAdminViewMod && typeof activeAdminViewMod.destroy === 'function') {
    try { activeAdminViewMod.destroy(); } catch {}
  }
  activeAdminViewMod = null;
}

function requestSwitchClassic() {
  showToast('已切换为「经典蓝白复古」风格');
  setUiTheme('classic');
}

function isDeveloper() {
  return Boolean(state.user && state.user.role === 'developer');
}

function currentUrlPath() {
  if (state.peekPostId !== null) return `/post/${state.peekPostId}`;
  if (state.view === 'boards') return '/boards';
  if (state.view === 'friends') return '/friends';
  if (state.view === 'messages') {
    const q = new URLSearchParams();
    if (state.msgTab && state.msgTab !== 'replies') q.set('tab', state.msgTab);
    if (state.activeDmCode) q.set('to', state.activeDmCode);
    const qs = q.toString();
    return qs ? `/messages?${qs}` : '/messages';
  }
  if (state.view === 'space') {
    const code = state.profileCode || (state.user && state.user.code) || '';
    if (!code && state.profileTab === 'settings') return '/settings';
    if (!code) return '/';
    const base = `/u/${encodeURIComponent(code)}`;
    return state.profileTab && state.profileTab !== 'moments'
      ? `${base}?tab=${encodeURIComponent(state.profileTab)}`
      : base;
  }
  if (state.view === 'admin') {
    return state.adminTab && state.adminTab !== 'overview'
      ? `/admin/${encodeURIComponent(state.adminTab)}`
      : '/admin';
  }
  const base = state.activeBoardId ? `/board/${state.activeBoardId}` : '/';
  const q = new URLSearchParams();
  if (state.filters.q) q.set('q', state.filters.q);
  if (state.filters.author) q.set('author', state.filters.author);
  if (state.filters.hasImage) q.set('has_image', '1');
  if (state.filters.sort === 'hot') q.set('sort', 'hot');
  const qs = q.toString();
  return qs ? `${base}?${qs}` : base;
}

function syncBrowserUrl(replace = false, historyState = null) {
  if (typeof window === 'undefined' || !window.history) return;
  const target = currentUrlPath();
  const current = window.location.pathname + window.location.search;
  const st = historyState && typeof historyState === 'object' ? historyState : {};
  if (target === current) {
    if (historyState) window.history.replaceState(st, '', target);
    return;
  }
  if (replace) window.history.replaceState(st, '', target);
  else window.history.pushState(st, '', target);
}

function suppressPopstateBriefly(ms = 160) {
  suppressPopstateUntil = Date.now() + ms;
}

function syncColorToggleUi() {
  const iconEl = $('#v5-color-toggle-icon');
  const btn = $('#v5-color-toggle-btn');
  const eff = resolveEffectiveScheme(getColorScheme());
  const isDark = eff === 'dark' || eff === 'forest';
  if (iconEl) iconEl.textContent = isDark ? '☀️' : '🌙';
  if (btn) {
    btn.title = isDark ? '当前深色模式（点击切换浅色）' : '当前浅色模式（点击切换深色）';
    btn.setAttribute('aria-pressed', String(isDark));
  }
}

function probeVideoDuration(file) {
  return new Promise((resolve) => {
    const url = URL.createObjectURL(file);
    const video = document.createElement('video');
    video.preload = 'metadata';
    const done = (val) => {
      try { URL.revokeObjectURL(url); } catch {}
      resolve(val);
    };
    video.onloadedmetadata = () => {
      const d = Number(video.duration);
      done(Number.isFinite(d) && d > 0 ? d : 0);
    };
    video.onerror = () => done(0);
    video.src = url;
  });
}

    async function apiRequest(method, path, body = null) {
      const init = {
        method,
        credentials: 'include',
        headers: { accept: 'application/json' }
      };
      if (body !== null && body !== undefined) {
        if (body instanceof FormData) {
          init.body = body;
        } else {
          init.headers['content-type'] = 'application/json;charset=UTF-8';
          init.body = JSON.stringify(body);
        }
      }
      const res = await fetch(path, init);
      const text = await res.text();
      let payload = null;
      try { payload = text ? JSON.parse(text) : null; } catch { payload = null; }
      if (!res.ok || (payload && payload.success === false)) {
        const errInfo = (payload && payload.error) || {};
        const err = new Error(errInfo.message || `请求失败 (${res.status})`);
        err.status = res.status;
        err.code = errInfo.code || 'ERROR';
        throw err;
      }
      if (payload && typeof payload === 'object' && 'data' in payload) return payload.data;
      return payload;
    }

    const api = {
      get: (p) => apiRequest('GET', p),
      post: (p, b = {}) => apiRequest('POST', p, b),
      patch: (p, b = {}) => apiRequest('PATCH', p, b),
      del: (p) => apiRequest('DELETE', p),
      upload: (p, fd) => apiRequest('POST', p, fd)
    };
    function esc(str) {
      return String(str === null || str === undefined ? '' : str)
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;');
    }

    function safeMediaUrl(raw) {
      const url = String(raw || '').trim();
      if (!url) return '';
      if (!((url.startsWith('/') && !url.startsWith('//')) || /^https?:\/\//i.test(url))) return '';
      return url.replace(/[\\"'()<>\s]/g, '');
    }

    function initials(name) {
      const t = String(name || '').trim();
      return t ? t.slice(0, 1).toUpperCase() : 'A';
    }

    function roleLabel(role) {
      if (role === 'developer') return 'Developer';
      if (role === 'admin') return '管理员';
      return '成员';
    }

    function timeAgo(value) {
      const raw = String(value || '').trim();
      if (!raw) return '';
      const iso = raw.includes('T') ? raw : raw.replace(' ', 'T') + (raw.endsWith('Z') ? '' : 'Z');
      let d = new Date(iso);
      if (Number.isNaN(d.getTime())) d = new Date(raw.replace(' ', 'T'));
      if (Number.isNaN(d.getTime())) return raw;
      const diff = Date.now() - d.getTime();
      if (diff < 60000) return '刚刚';
      if (diff < 3600000) return `${Math.floor(diff / 60000)} 分钟前`;
      if (diff < 86400000) return `${Math.floor(diff / 3600000)} 小时前`;
      if (diff < 86400000 * 7) return `${Math.floor(diff / 86400000)} 天前`;
      return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
    }

    function formatCompact(n) {
      const num = Number(n) || 0;
      if (num >= 10000) return (num / 10000).toFixed(1).replace(/\.0$/, '') + 'w';
      return String(num);
    }

    function fontClass(style) {
      const s = String(style || '').toLowerCase();
      return ['royal', 'serif', 'mono', 'glow', 'hand'].includes(s) ? `post-font-${s}` : '';
    }

    function renderMarkdownHtml(source) {
      const raw = String(source === null || source === undefined ? '' : source);
      if (!raw.trim()) return '';
      try {
        if (window.marked && typeof window.marked.parse === 'function' && window.DOMPurify) {
          const parsed = window.marked.parse(raw, { gfm: true, breaks: true });
          return window.DOMPurify.sanitize(parsed, {
            ALLOWED_URI_REGEXP: /^(?:(?:https?|mailto):|[^a-z]|[a-z+.-]+(?:[^a-z+.:-]|$))/i,
            ADD_ATTR: ['target', 'rel', 'loading', 'checked', 'disabled', 'type'],
            ADD_TAGS: ['input']
          });
        }
      } catch { /* fallback below */ }
      return renderStickerTokensHtml(esc(raw).replace(/\r?\n/g, '<br>'));
    }

    function renderPlainTextHtml(source) {
      const raw = String(source === null || source === undefined ? '' : source);
      if (!raw.trim()) return '';
      const escaped = esc(raw).replace(
        /@([A-Za-z0-9_\u4e00-\u9fa5-]{1,24})/g,
        '<span class="mention-token">@$1</span>'
      );
      return renderStickerTokensHtml(escaped);
    }

    function decorateStickerImages(rootEl) {
      if (!rootEl) return;
      rootEl.querySelectorAll('img.aif-sticker-img').forEach((img) => {
        if (img.closest('.aif-sticker-wrap')) return;
        const safe = safeMediaUrl(img.getAttribute('src'));
        if (!safe) { img.remove(); return; }
        const rawAlt = String(img.getAttribute('alt') || '');
        const label = img.dataset.stickerName || rawAlt.replace(/^sticker:?/i, '').trim();
        const wrap = document.createElement('span');
        wrap.className = 'aif-sticker-wrap';
        img.parentNode.insertBefore(wrap, img);
        wrap.appendChild(img);
        img.addEventListener('click', (e) => {
          e.stopPropagation();
          openLightbox([safe], 0);
        });
        if (state.user) {
          const saveBtn = document.createElement('button');
          saveBtn.type = 'button';
          saveBtn.className = 'aif-sticker-save-btn';
          saveBtn.textContent = '＋收藏';
          saveBtn.title = '添加到我的表情包';
          saveBtn.addEventListener('click', (e) => {
            e.stopPropagation();
            void collectStickerByUrl(safe, label);
          });
          wrap.appendChild(saveBtn);
        }
      });
    }

    function enhanceProse(rootEl) {
      if (!rootEl) return;
      // Highlight mentions in text nodes
      try {
        const walker = document.createTreeWalker(rootEl, NodeFilter.SHOW_TEXT, {
          acceptNode(node) {
            const p = node.parentElement;
            if (!p || p.closest('pre, code, .katex, a')) return NodeFilter.FILTER_REJECT;
            return /@[A-Za-z0-9_\u4e00-\u9fa5-]{1,24}/.test(node.nodeValue)
              ? NodeFilter.FILTER_ACCEPT
              : NodeFilter.FILTER_REJECT;
          }
        });
        const hits = [];
        while (walker.nextNode()) hits.push(walker.currentNode);
        hits.forEach((node) => {
          const span = document.createElement('span');
          span.innerHTML = esc(node.nodeValue).replace(
            /@([A-Za-z0-9_\u4e00-\u9fa5-]{1,24})/g,
            '<span class="mention-token">@$1</span>'
          );
          node.replaceWith(...span.childNodes);
        });
      } catch { /* ignore */ }

      // KaTeX auto-render (lazy-loaded only when math delimiters exist)
      const renderKatexNow = (fn) => {
        if (typeof fn !== 'function' || !rootEl.isConnected) return;
        try {
          fn(rootEl, {
            delimiters: [
              { left: '$$', right: '$$', display: true },
              { left: '$', right: '$', display: false },
              { left: '\\[', right: '\\]', display: true },
              { left: '\\(', right: '\\)', display: false }
            ],
            throwOnError: false,
            strict: false,
            trust: false,
            ignoredTags: ['script', 'noscript', 'style', 'textarea', 'pre', 'code']
          });
        } catch { /* ignore */ }
      };
      if (hasMathSyntax(rootEl.textContent)) {
        if (typeof window.renderMathInElement === 'function') {
          renderKatexNow(window.renderMathInElement);
        } else {
          ensureKaTeX().then(renderKatexNow);
        }
      }

      // Highlight.js (lazy-loaded only when code blocks exist) + copy button
      const preBlocks = rootEl.querySelectorAll('pre');
      const codeBlocks = [];
      preBlocks.forEach((pre) => {
        const code = pre.querySelector('code');
        if (code && !code.dataset.highlighted) {
          if (window.hljs && typeof window.hljs.highlightElement === 'function') {
            try { window.hljs.highlightElement(code); } catch { /* ignore */ }
          } else {
            codeBlocks.push(code);
          }
        }
        if (!pre.querySelector('.code-copy-btn')) {
          const btn = document.createElement('button');
          btn.type = 'button';
          btn.className = 'code-copy-btn';
          btn.textContent = '复制';
          btn.addEventListener('click', (e) => {
            e.stopPropagation();
            const txt = code ? code.textContent : pre.textContent;
            if (navigator.clipboard && navigator.clipboard.writeText) {
              navigator.clipboard.writeText(txt).then(() => {
                btn.textContent = '已复制 ✓';
                setTimeout(() => { btn.textContent = '复制'; }, 1500);
              }).catch(() => {});
            }
          });
          pre.appendChild(btn);
        }
      });
      if (codeBlocks.length > 0) {
        ensureHighlightJs().then((hljs) => {
          if (!hljs) return;
          codeBlocks.forEach((code) => {
            if (code.isConnected && !code.dataset.highlighted) {
              try { hljs.highlightElement(code); } catch { /* ignore */ }
            }
          });
        });
      }

      // Zoomable inline images + WeChat-style stickers + external links
      const inlineImgs = [];
      rootEl.querySelectorAll('img').forEach((img) => {
        const safe = safeMediaUrl(img.getAttribute('src'));
        if (!safe) { img.remove(); return; }
        img.src = safe;
        if (isStickerImageEl(img)) {
          img.classList.add('aif-sticker-img');
          return;
        }
        img.classList.add('md-zoomable');
        inlineImgs.push(safe);
        img.addEventListener('click', (e) => {
          e.stopPropagation();
          openLightbox(inlineImgs, inlineImgs.indexOf(safe));
        });
      });
      decorateStickerImages(rootEl);
      rootEl.querySelectorAll('a[href]').forEach((a) => {
        const href = a.getAttribute('href') || '';
        if (/^https?:\/\//i.test(href)) {
          a.target = '_blank';
          a.rel = 'noopener noreferrer';
        }
      });
    }

    function avatarHtml(user, size = 34) {
      const name = (user && (user.nickname || user.username)) || 'A';
      const url = safeMediaUrl(user && user.avatar_url);
      if (url) {
        return `<span class="avatar" style="width:${size}px;height:${size}px;font-size:${Math.round(size * 0.4)}px" title="${esc(name)}"><img src="${esc(url)}" alt="${esc(name)}" loading="lazy" /></span>`;
      }
      return `<span class="avatar" style="width:${size}px;height:${size}px;font-size:${Math.round(size * 0.4)}px" title="${esc(name)}">${esc(initials(name))}</span>`;
    }

    function condensedBadgesHtml(user) {
      if (!user) return '';
      const lv = Number(user.level) || 1;
      const r = user.role || 'member';
      const cls = r === 'developer' ? 'is-dev' : r === 'admin' ? 'is-admin' : '';
      const title = (user.wear_custom_title !== false && user.custom_title)
        ? `<span class="badge-custom" title="${esc(user.custom_title)}">${esc(user.custom_title)}</span>`
        : '';
      return `<span class="badge-condensed ${cls}" title="Lv.${lv} · ${esc(roleLabel(r))}${user.code ? ' · ' + esc(user.code) : ''}">Lv.${lv} · ${esc(roleLabel(r))}</span>${title}`;
    }

    /* Client image compression before /api/upload/photo */
    async function compressImageIfNeeded(file) {
      if (!file || !file.type || !file.type.startsWith('image/')) return file;
      if (file.type === 'image/gif' || file.size <= 512 * 1024) return file;
      try {
        const bitmap = await createImageBitmap(file);
        const maxSide = 1920;
        const scale = Math.min(1, maxSide / Math.max(bitmap.width, bitmap.height));
        const w = Math.max(1, Math.round(bitmap.width * scale));
        const h = Math.max(1, Math.round(bitmap.height * scale));
        const canvas = document.createElement('canvas');
        canvas.width = w;
        canvas.height = h;
        const ctx = canvas.getContext('2d');
        ctx.drawImage(bitmap, 0, 0, w, h);
        if (typeof bitmap.close === 'function') bitmap.close();
        const blob = await new Promise((resolve) => canvas.toBlob(resolve, 'image/jpeg', 0.82));
        if (blob && blob.size < file.size) {
          return new File([blob], (file.name || 'photo').replace(/\.[^.]+$/, '') + '.jpg', { type: 'image/jpeg' });
        }
      } catch { /* fallback to original */ }
      return file;
    }

    function showToast(msg, isError = false) {
      const stack = $('#v5-toast-root');
      const pill = document.createElement('div');
      pill.className = 'toast-pill' + (isError ? ' is-error' : '');
      pill.textContent = msg;
      stack.appendChild(pill);
      setTimeout(() => {
        pill.style.opacity = '0';
        pill.style.transform = 'translateY(-6px)';
        pill.style.transition = 'all 0.25s ease';
        setTimeout(() => pill.remove(), 260);
      }, 2800);
    }

    function spawnExpFloat(anchorEl, expObj) {
      if (!expObj || !(Number(expObj.awarded) > 0)) return;
      const rect = anchorEl && anchorEl.getBoundingClientRect
        ? anchorEl.getBoundingClientRect()
        : { left: window.innerWidth / 2, top: 140, width: 0 };
      const el = document.createElement('div');
      el.className = 'exp-float-particle';
      el.style.left = `${rect.left + rect.width / 2}px`;
      el.style.top = `${Math.max(40, rect.top)}px`;
      el.textContent = `+${expObj.awarded} EXP${expObj.levelUp ? ` · 升至 Lv.${expObj.toLevel}!` : ''}`;
      document.body.appendChild(el);
      setTimeout(() => el.remove(), 1200);
      if (expObj.levelUp) showToast(`恭喜升级至 Lv.${expObj.toLevel}！`);
    }

    function openLightbox(images, startIndex = 0) {
      const list = (Array.isArray(images) ? images : [images]).map(safeMediaUrl).filter(Boolean);
      if (!list.length) return;
      let idx = Math.max(0, Math.min(list.length - 1, Number(startIndex) || 0));
      const root = $('#v5-lightbox-root');
      const wasOpen = Boolean(root && root.innerHTML.trim());
      if (!wasOpen && typeof window !== 'undefined' && window.history) {
        const st = window.history.state;
        if (!st || st.__aifLayer !== 'lightbox') {
          window.history.pushState({ __aifLayer: 'lightbox' }, '', window.location.pathname + window.location.search);
        }
      }
      const render = () => {
        root.innerHTML = `
          <div class="lightbox" id="active-lightbox" role="dialog" aria-modal="true" aria-label="图片预览">
            <button type="button" class="lightbox-close" id="lb-close" aria-label="关闭灯箱">✕</button>
            <img class="lightbox-img" src="${esc(list[idx])}" alt="图片预览 ${idx + 1}" />
            ${list.length > 1 ? `
              <div class="lightbox-bar">
                <button type="button" class="btn btn-xs" id="lb-prev">← 上一张</button>
                <span>${idx + 1} / ${list.length}</span>
                <button type="button" class="btn btn-xs" id="lb-next">下一张 →</button>
              </div>` : ''}
          </div>`;
        const box = $('#active-lightbox', root);
        box.addEventListener('click', (e) => { if (e.target === box) closeLightbox(); });
        $('#lb-close', root).addEventListener('click', () => closeLightbox());
        const prev = $('#lb-prev', root);
        const next = $('#lb-next', root);
        if (prev) prev.addEventListener('click', (e) => { e.stopPropagation(); idx = (idx - 1 + list.length) % list.length; render(); });
        if (next) next.addEventListener('click', (e) => { e.stopPropagation(); idx = (idx + 1) % list.length; render(); });
      };
      render();
    }

    function closeLightbox({ fromPopstate = false } = {}) {
      const root = $('#v5-lightbox-root');
      const had = Boolean(root && root.innerHTML.trim());
      if (root) root.innerHTML = '';
      if (had && !fromPopstate && typeof window !== 'undefined' && window.history
        && window.history.state && window.history.state.__aifLayer === 'lightbox') {
        suppressPopstateBriefly();
        window.history.back();
      }
    }

    /** 叠在当前弹窗之上的二次确认弹窗（不销毁底层编辑表单与草稿状态） */
    function showV5Confirm({
      title = '确认操作',
      message = '',
      confirmText = '确认离开',
      cancelText = '继续编辑',
      danger = true
    } = {}) {
      return new Promise((resolve) => {
        const host = v5Root || document.body;
        const overlay = document.createElement('div');
        overlay.className = 'v5-confirm-overlay';
        overlay.setAttribute('role', 'alertdialog');
        overlay.setAttribute('aria-modal', 'true');
        overlay.innerHTML = `
          <div class="v5-confirm-box">
            <div class="modal-head">
              <h3 class="modal-title">${esc(title)}</h3>
            </div>
            <div class="modal-body">
              <p style="margin:0;font-size:13.5px;line-height:1.65;color:var(--ink-soft)">${esc(message)}</p>
            </div>
            <div class="modal-foot">
              <button type="button" class="btn btn-sm" id="v5-cfm-cancel">${esc(cancelText)}</button>
              <button type="button" class="btn btn-sm ${danger ? 'btn-vermilion' : 'btn-primary'}" id="v5-cfm-ok">${esc(confirmText)}</button>
            </div>
          </div>`;
        let settled = false;
        const finish = (val) => {
          if (settled) return;
          settled = true;
          document.removeEventListener('keydown', onKey, true);
          overlay.remove();
          resolve(val);
        };
        const onKey = (e) => {
          if (e.key === 'Escape') {
            e.preventDefault();
            e.stopPropagation();
            finish(false);
          }
        };
        document.addEventListener('keydown', onKey, true);
        overlay.addEventListener('click', (e) => { if (e.target === overlay) finish(false); });
        overlay.querySelector('#v5-cfm-cancel').addEventListener('click', () => finish(false));
        overlay.querySelector('#v5-cfm-ok').addEventListener('click', () => finish(true));
        host.appendChild(overlay);
      });
    }

    function openModal({ title, bodyHtml, wide = false, footHtml = '', onMount = null, beforeClose = null, onCleanup = null }) {
      const root = $('#v5-modal-root');
      if (activeModalCtrl && typeof activeModalCtrl.onCleanup === 'function') {
        try { activeModalCtrl.onCleanup(); } catch {}
      }
      const hadModal = Boolean(root && root.innerHTML.trim());
      const modalId = (modalHistorySeq += 1);
      let pushedHistory = false;
      if (!hadModal && typeof window !== 'undefined' && window.history) {
        const st = window.history.state;
        if (!st || st.__aifLayer !== 'modal') {
          window.history.pushState({ __aifLayer: 'modal', modalId }, '', window.location.pathname + window.location.search);
          pushedHistory = true;
        }
      }
      activeModalCtrl = { modalId, beforeClose, onCleanup, closing: false, pushedHistory };
      root.innerHTML = `
        <div class="modal-backdrop" id="active-modal-backdrop" role="dialog" aria-modal="true">
          <div class="modal-dialog ${wide ? 'is-wide' : ''}">
            <div class="modal-head">
              <h3 class="modal-title">${esc(title)}</h3>
              <button type="button" class="btn btn-xs btn-ghost" id="modal-close-x" aria-label="关闭弹窗">✕</button>
            </div>
            <div class="modal-body" id="modal-body-slot">${bodyHtml}</div>
            ${footHtml ? `<div class="modal-foot">${footHtml}</div>` : ''}
          </div>
        </div>`;
      const backdrop = $('#active-modal-backdrop', root);
      backdrop.addEventListener('click', (e) => { if (e.target === backdrop) void requestCloseModal(); });
      $('#modal-close-x', root).addEventListener('click', () => void requestCloseModal());
      if (typeof onMount === 'function') onMount(root);
    }

    async function requestCloseModal({ fromPopstate = false } = {}) {
      const ctrl = activeModalCtrl;
      if (!ctrl) {
        closeModal({ force: true, fromPopstate });
        return true;
      }
      if (ctrl.closing) return false;
      ctrl.closing = true;
      try {
        if (typeof ctrl.beforeClose === 'function') {
          const allow = await ctrl.beforeClose();
          if (!allow) {
            ctrl.closing = false;
            if (fromPopstate && typeof window !== 'undefined' && window.history) {
              window.history.pushState({ __aifLayer: 'modal', modalId: ctrl.modalId }, '', window.location.pathname + window.location.search);
            }
            return false;
          }
        }
      } catch {
        ctrl.closing = false;
        return false;
      }
      closeModal({ force: true, fromPopstate });
      return true;
    }

    function closeModal({ force = false, fromPopstate = false } = {}) {
      if (!force && activeModalCtrl && typeof activeModalCtrl.beforeClose === 'function') {
        void requestCloseModal({ fromPopstate });
        return;
      }
      const ctrl = activeModalCtrl;
      activeModalCtrl = null;
      if (ctrl && typeof ctrl.onCleanup === 'function') {
        try { ctrl.onCleanup(); } catch {}
      }
      const root = $('#v5-modal-root');
      if (root) root.innerHTML = '';
      if (!fromPopstate && typeof window !== 'undefined' && window.history
        && window.history.state && window.history.state.__aifLayer === 'modal') {
        suppressPopstateBriefly();
        window.history.back();
      }
    }

    function openModerationBlockedModal({ targetType = 'post', title = '', excerpt = '', reason = '', isEdit = false } = {}) {
      const isComment = targetType === 'comment';
      const modalTitle = isComment
        ? '系统提示 · 评论已被 AI 审核拦截'
        : (isEdit ? '系统提示 · 帖子修改已被 AI 审核拦截' : '系统提示 · 帖子已被 AI 审核拦截');
      const safeReason = String(reason || '').trim() || '内容触发安全审核策略';
      const targetLabel = isComment ? '被拦截评论' : (isEdit ? '被拦截修改帖子' : '被拦截帖子');
      const targetText = isComment
        ? (excerpt ? String(excerpt) : String(title || ''))
        : String(title || '');

      openModal({
        title: modalTitle,
        bodyHtml: `
          <div class="mod-blocked-box" id="mod-blocked-modal-body">
            <div class="mod-blocked-banner">
              <span class="stamp-tag stamp-pinned">审核拦截</span>
              <span class="mod-blocked-lead">内容已进入人工复核队列，暂不对其他成员展示</span>
            </div>
            ${isComment && title ? `
              <div class="mod-blocked-row">
                <div class="mod-blocked-label">所属帖子</div>
                <div class="mod-blocked-value">${esc(title)}</div>
              </div>` : ''}
            ${targetText ? `
              <div class="mod-blocked-row">
                <div class="mod-blocked-label">${targetLabel}</div>
                <div class="mod-blocked-value">${esc(targetText)}</div>
              </div>` : ''}
            <div class="mod-blocked-row">
              <div class="mod-blocked-label">拦截原因摘要</div>
              <div class="mod-blocked-reason">${esc(safeReason)}</div>
            </div>
            <p class="mod-blocked-note">
              该内容已暂时隐藏并转交管理员人工复核，审核结果将通过「消息中心 → 系统通知」告知你。
            </p>
          </div>`,
        footHtml: `
          <button type="button" class="btn btn-sm" id="mod-blocked-goto-sys">查看系统通知</button>
          <button type="button" class="btn btn-sm btn-primary" id="mod-blocked-ok">我知道了</button>`,
        onMount: (root) => {
          $('#mod-blocked-ok', root).addEventListener('click', closeModal);
          $('#mod-blocked-goto-sys', root).addEventListener('click', () => {
            closeModal();
            closePeekDrawer({ restoreUrl: false });
            state.msgTab = 'system';
            switchView('messages');
          });
        }
      });
    }

    /* ======================================================================
       SLIDING PILL INDICATORS
       ====================================================================== */
    function updateGlider(container, glider, activeSelector) {
      if (!container || !glider) return;
      const active = container.querySelector(activeSelector);
      if (!active) { glider.style.opacity = '0'; return; }
      const cRect = container.getBoundingClientRect();
      const aRect = active.getBoundingClientRect();
      const x = active.offsetLeft;
      const w = aRect.width || active.offsetWidth;
      if (!w || !cRect.width) return;
      glider.style.opacity = '1';
      glider.style.width = `${w}px`;
      glider.style.transform = `translateX(${x}px)`;
    }

    function syncTopNavGlider() {
      const nav = $('#pill-nav');
      const glider = $('#pill-glider');
      $$('.pill-nav-btn', nav).forEach((b) => setClass(b, 'is-active', b.dataset.view === state.view));
      $$('.mobile-dock-btn').forEach((b) => setClass(b, 'is-active', b.dataset.view === state.view));
      updateGlider(nav, glider, '.pill-nav-btn.is-active');
    }

    function syncBoardScrollEdges() {
      const shell = $('#board-strip-shell');
      const strip = $('#board-strip');
      if (!shell || !strip) return;
      const canLeft = strip.scrollLeft > 4;
      const canRight = strip.scrollLeft + strip.clientWidth < strip.scrollWidth - 4;
      setClass(shell, 'can-scroll-left', canLeft);
      setClass(shell, 'can-scroll-right', canRight);
    }

    function syncBoardGlider() {
      const strip = $('#board-strip');
      const glider = $('#board-glider');
      updateGlider(strip, glider, '.board-pill.is-active');
      syncBoardScrollEdges();
    }


    function syncAdminNavVisibility() {
      const dev = isDeveloper();
      const navBtn = $('#nav-admin-btn');
      const mobBtn = $('#mobile-admin-btn');
      const dock = $('#mobile-dock');
      if (navBtn) setClass(navBtn, 'hidden', !dev);
      if (mobBtn) setClass(mobBtn, 'hidden', !dev);
      if (dock) dock.style.gridTemplateColumns = dev ? 'repeat(6, 1fr)' : 'repeat(5, 1fr)';
      setV5AdminTodo(state.adminTodo);
    }

    function refreshHeaderSession() {
      const slot = $('#account-slot');
      if (!slot) return;
      syncAdminNavVisibility();
      if (!state.user) {
        slot.innerHTML = `<button type="button" class="btn btn-ink" id="top-login-btn">登录 / 注册</button>`;
        $('#top-login-btn', slot).addEventListener('click', () => openAuthModal('login'));
      } else {
        const u = state.user;
        const lv = Number(u.level) || 1;
        const name = u.nickname || u.username || '用户';
        const msgBadgeTxt = state.unreadTotal > 99 ? '99+' : String(state.unreadTotal || 0);
        const mbBadgeTxt = state.unreadMailbox > 99 ? '99+' : String(state.unreadMailbox || 0);
        slot.innerHTML = `
          <div class="account-wrap">
            <button type="button" class="account-capsule" id="account-capsule-btn" aria-expanded="${state.accountMenuOpen}" title="${esc(name)} (${esc(u.code || '')})">
              ${avatarHtml(u, 26)}
              <span class="capsule-name">${esc(name)}</span>
              <span class="capsule-lv">Lv.${lv}</span>
              <span class="unread-red-dot ${state.unreadTotal > 0 ? '' : 'hidden'}" id="capsule-unread-dot" aria-hidden="true"></span>
            </button>
            <div class="account-menu ${state.accountMenuOpen ? '' : 'hidden'}" id="account-dropdown">
              <div class="menu-head">
                <div class="menu-head-name" title="${esc(name)}">${esc(name)}</div>
                <div class="menu-head-sub">${esc(u.code || '')} · ${esc(roleLabel(u.role))}</div>
              </div>
              <button type="button" class="menu-item" data-acc-act="profile"><span>👤 我的个人空间</span><span>→</span></button>
              <button type="button" class="menu-item" data-acc-act="settings"><span>⚙ 编辑资料与设置</span><span>→</span></button>
              <button type="button" class="menu-item" data-acc-act="messages">
                <span>✉ 消息中心</span>
                <span style="display:inline-flex;align-items:center;gap:6px">
                  <span class="nav-badge ${state.unreadTotal > 0 ? '' : 'hidden'}" id="menu-msg-badge">${msgBadgeTxt}</span>
                  <span>→</span>
                </span>
              </button>
              <button type="button" class="menu-item" data-acc-act="mailbox">
                <span>📮 开发者信箱</span>
                <span style="display:inline-flex;align-items:center;gap:6px">
                  ${isDeveloper() ? `<span class="nav-badge ${state.unreadMailbox > 0 ? '' : 'hidden'}" id="menu-mailbox-badge">${mbBadgeTxt}</span>` : ''}
                  <span>→</span>
                </span>
              </button>
              ${isDeveloper() ? '<button type="button" class="menu-item" data-acc-act="admin"><span>🛠 开发者后台</span><span>→</span></button>' : ''}
              <button type="button" class="menu-item" data-acc-act="appearance"><span>🎨 外观 / 深色 / CSS</span><span>→</span></button>
              <button type="button" class="menu-item" data-acc-act="theme"><span>📐 切换经典蓝白版</span><span>⇄</span></button>
              <button type="button" class="menu-item is-danger" data-acc-act="logout"><span>🚪 退出登录</span></button>
            </div>
          </div>`;
        $('#account-capsule-btn', slot).addEventListener('click', (e) => {
          e.stopPropagation();
          state.accountMenuOpen = !state.accountMenuOpen;
          const dd = $('#account-dropdown', slot);
          if (dd) setClass(dd, 'hidden', !state.accountMenuOpen);
        });
        $$('[data-acc-act]', slot).forEach((btn) => {
          btn.addEventListener('click', async () => {
            state.accountMenuOpen = false;
            const act = btn.dataset.accAct;
            if (act === 'profile') openUserSpace(u.code, 'moments');
            else if (act === 'settings') openUserSpace(u.code, 'settings');
            else if (act === 'messages') switchView('messages', { replace: true });
            else if (act === 'mailbox') { state.msgTab = 'mailbox'; switchView('messages', { replace: true }); }
            else if (act === 'admin') { state.adminTab = 'overview'; switchView('admin', { replace: true }); }
            else if (act === 'appearance') openAppearanceModal({ isLoggedIn: Boolean(state.user) });
            else if (act === 'theme') requestSwitchClassic();
            else if (act === 'logout') {
              try {
                await api.post('/api/auth/logout', {});
                invalidateStickerCache();
                unreadReqSeq++;
                state.user = null;
                state.summary = null;
                state.unreadTotal = 0;
                state.unreadNotif = 0;
                state.unreadDm = 0;
                state.unreadMailbox = 0;
                state.unreadByTab = { replies: 0, likes: 0, follows: 0, system: 0, dm: 0, mailbox: 0 };
                state.lastNotifiedUnread = null;
                state.adminTodo = 0;
                syncUserToHostBridge();
                syncUnreadBadges();
                refreshHeaderSession();
                await Promise.all([loadBoards(), loadAnnouncements()]);
                if (state.view === 'admin') await switchView('feed', { replace: true });
                else await refreshCurrentView();
                showToast('已安全退出登录');
              } catch (err) { showToast(err.message, true); }
            }
          });
        });
      }
      syncTopNavGlider();
    }

    const BASE_PAGE_TITLE = 'Absolutely Intelligent Forum';

    function formatBadgeCount(n) {
      const val = Math.max(0, Math.trunc(Number(n) || 0));
      return val > 99 ? '99+' : String(val);
    }

    function syncMessageTabBadges() {
      const main = $('#main-view');
      if (!main || state.view !== 'messages') return;
      const byTab = state.unreadByTab || {};
      $$('[data-msg-tab-badge]', main).forEach((el) => {
        const key = el.dataset.msgTabBadge;
        const cnt = Math.max(0, Math.trunc(Number(byTab[key]) || 0));
        el.textContent = formatBadgeCount(cnt);
        setClass(el, 'hidden', cnt <= 0);
      });
      const markLabel = $('#msg-mark-read-label', main);
      const notifCnt = state.user ? Math.max(0, Math.trunc(Number(state.unreadNotif) || 0)) : 0;
      if (markLabel) {
        markLabel.textContent = notifCnt > 0 ? `全部标为已读 (${formatBadgeCount(notifCnt)})` : '全部标为已读';
      }
    }

    function syncUnreadBadges() {
      const total = state.user ? Math.max(0, Math.trunc(Number(state.unreadTotal) || 0)) : 0;
      const mailboxVal = state.user && isDeveloper() ? Math.max(0, Math.trunc(Number(state.unreadMailbox) || 0)) : 0;
      const txt = formatBadgeCount(total);
      const mbTxt = formatBadgeCount(mailboxVal);

      [$('#nav-unread-badge'), $('#top-unread-dot'), $('#mobile-unread-badge'), $('#menu-msg-badge')].forEach((el) => {
        if (!el) return;
        el.textContent = txt;
        setClass(el, 'hidden', total <= 0);
      });
      const capDot = $('#capsule-unread-dot');
      if (capDot) setClass(capDot, 'hidden', total <= 0);
      [$('#menu-mailbox-badge'), $('#rail-mailbox-badge')].forEach((el) => {
        if (!el) return;
        el.textContent = mbTxt;
        setClass(el, 'hidden', mailboxVal <= 0);
      });

      if (typeof document !== 'undefined') {
        document.title = total > 0 ? `(${txt}) ${BASE_PAGE_TITLE}` : BASE_PAGE_TITLE;
      }
      syncMessageTabBadges();
      syncTopNavGlider();
    }

    function applyNotifUnreadData(nRes) {
      if (!nRes || typeof nRes !== 'object') return;
      const byCat = nRes.unread_by_category || nRes.unreadByCategory || {};
      const replies = Math.max(0, Math.trunc(Number(byCat.replies) || 0));
      const likes = Math.max(0, Math.trunc(Number(byCat.likes) || 0));
      const follows = Math.max(0, Math.trunc(Number(byCat.follows !== undefined ? byCat.follows : byCat.followers) || 0));
      const system = Math.max(0, Math.trunc(Number(byCat.system) || 0));
      const rawCount = Number(nRes.unreadCount);
      state.unreadNotif = Number.isFinite(rawCount) ? Math.max(0, Math.trunc(rawCount)) : (replies + likes + follows + system);
      const dmCnt = Math.max(0, Math.trunc(Number(state.unreadDm) || 0));
      state.unreadTotal = state.unreadNotif + dmCnt;
      state.unreadByTab = {
        ...(state.unreadByTab || {}),
        replies,
        likes,
        follows,
        system,
        dm: dmCnt,
        mailbox: isDeveloper() ? Math.max(0, Math.trunc(Number(state.unreadMailbox) || 0)) : 0
      };
      state.lastNotifiedUnread = state.unreadTotal;
      syncUnreadBadges();
    }

    function ackNotificationCategory(category) {
      if (!state.user || !['replies', 'likes', 'follows', 'system'].includes(category)) return;
      const ackSeq = ++unreadReqSeq;
      const byTab = {
        replies: 0,
        likes: 0,
        follows: 0,
        system: 0,
        dm: Math.max(0, Math.trunc(Number(state.unreadDm) || 0)),
        mailbox: isDeveloper() ? Math.max(0, Math.trunc(Number(state.unreadMailbox) || 0)) : 0,
        ...(state.unreadByTab || {})
      };
      byTab[category] = 0;
      state.unreadByTab = byTab;
      state.unreadNotif = (Number(byTab.replies) || 0) + (Number(byTab.likes) || 0) + (Number(byTab.follows) || 0) + (Number(byTab.system) || 0);
      state.unreadTotal = state.unreadNotif + Math.max(0, Math.trunc(Number(state.unreadDm) || 0));
      state.lastNotifiedUnread = state.unreadTotal;
      syncUnreadBadges();
      const req = api.post('/api/notifications/read', { category });
      pendingNotifReadPromise = req.catch(() => {});
      req.then((res) => {
        if (ackSeq === unreadReqSeq && state.user && v5Root && res && typeof res === 'object') {
          applyNotifUnreadData(res);
        }
      }).catch(() => {});
    }

    export function setV5AdminTodo(count) {
      const val = isDeveloper() ? Math.max(0, Math.trunc(Number(count) || 0)) : 0;
      state.adminTodo = val;
      const txt = formatBadgeCount(val);
      [$('#nav-admin-badge'), $('#mobile-admin-badge')].forEach((el) => {
        if (!el) return;
        el.textContent = txt;
        setClass(el, 'hidden', val <= 0);
      });
    }

    async function loadOnlineCount() {
      if (document.visibilityState && document.visibilityState !== 'visible') return;
      try {
        const d = await api.get('/api/users/online');
        const el = $('#online-count');
        if (el && d) el.textContent = `${d.online ?? 0} 人在线`;
      } catch { /* ignore */ }
    }

    async function loadUnreadCounts({ silent = false } = {}) {
      const reqSeq = ++unreadReqSeq;
      if (!state.user) {
        state.unreadTotal = 0;
        state.unreadNotif = 0;
        state.unreadDm = 0;
        state.unreadMailbox = 0;
        state.unreadByTab = { replies: 0, likes: 0, follows: 0, system: 0, dm: 0, mailbox: 0 };
        state.lastNotifiedUnread = null;
        syncUnreadBadges();
        return;
      }
      try {
        await pendingNotifReadPromise.catch(() => {});
        if (reqSeq !== unreadReqSeq || !state.user || !v5Root) return;
        const [nRes, mRes, adminOv] = await Promise.all([
          api.get('/api/notifications/unread-count').catch(() => null),
          api.get('/api/messages/unread-count').catch(() => null),
          isDeveloper() ? api.get('/api/admin/overview').catch(() => null) : Promise.resolve(null)
        ]);
        if (reqSeq !== unreadReqSeq || !state.user || !v5Root) return;
        const byCat = (nRes && (nRes.unread_by_category || nRes.unreadByCategory)) || {};
        const replies = Math.max(0, Math.trunc(Number(byCat.replies) || 0));
        const likes = Math.max(0, Math.trunc(Number(byCat.likes) || 0));
        const follows = Math.max(0, Math.trunc(Number(byCat.follows !== undefined ? byCat.follows : byCat.followers) || 0));
        const system = Math.max(0, Math.trunc(Number(byCat.system) || 0));
        if (adminOv && isDeveloper()) {
          const pick = (k) => Math.max(0, Math.trunc(Number(adminOv[k]) || 0));
          state.unreadMailbox = pick('unreadMailbox');
          setV5AdminTodo(pick('pendingBoards') + pick('pendingAnnouncements') + pick('pendingNicknames') + pick('pendingModeration') + state.unreadMailbox);
        } else if (!isDeveloper()) {
          state.unreadMailbox = 0;
        }
        if (nRes) {
          state.unreadNotif = Math.max(0, Math.trunc(Number(nRes.unreadCount) || 0));
        }
        if (mRes) {
          state.unreadDm = Math.max(0, Math.trunc(Number(mRes.unreadCount) || 0));
        }
        state.unreadTotal = state.unreadNotif + state.unreadDm;
        state.unreadByTab = {
          replies: nRes ? replies : (Number(state.unreadByTab && state.unreadByTab.replies) || 0),
          likes: nRes ? likes : (Number(state.unreadByTab && state.unreadByTab.likes) || 0),
          follows: nRes ? follows : (Number(state.unreadByTab && state.unreadByTab.follows) || 0),
          system: nRes ? system : (Number(state.unreadByTab && state.unreadByTab.system) || 0),
          dm: state.unreadDm,
          mailbox: isDeveloper() ? Math.max(0, Math.trunc(Number(state.unreadMailbox) || 0)) : 0
        };
        if (!silent && state.lastNotifiedUnread !== null && state.unreadTotal > state.lastNotifiedUnread) {
          showToast(`收到 ${state.unreadTotal - state.lastNotifiedUnread} 条新消息`);
        }
        state.lastNotifiedUnread = state.unreadTotal;
        syncUnreadBadges();
      } catch { /* ignore */ }
    }

    async function loadAdminTodoBadge() {
      if (!isDeveloper()) {
        state.unreadMailbox = 0;
        if (state.unreadByTab) state.unreadByTab.mailbox = 0;
        setV5AdminTodo(0);
        syncUnreadBadges();
        return;
      }
      try {
        const data = await api.get('/api/admin/overview');
        if (!v5Root || !isDeveloper()) return;
        const pick = (k) => Math.max(0, Math.trunc(Number(data && data[k]) || 0));
        state.unreadMailbox = pick('unreadMailbox');
        if (state.unreadByTab) state.unreadByTab.mailbox = state.unreadMailbox;
        setV5AdminTodo(pick('pendingBoards') + pick('pendingAnnouncements') + pick('pendingNicknames') + pick('pendingModeration') + state.unreadMailbox);
        syncUnreadBadges();
      } catch { /* ignore */ }
    }

    async function loadBoards() {
      try {
        const d = await api.get('/api/boards');
        if (d) {
          state.boards = {
            main: Array.isArray(d.main) ? d.main : [],
            custom: Array.isArray(d.custom) ? d.custom : [],
            joinedIds: Array.isArray(d.joinedIds) ? d.joinedIds : [],
            myPending: Array.isArray(d.myPending) ? d.myPending : [],
            myJoinRequestIds: Array.isArray(d.myJoinRequestIds) ? d.myJoinRequestIds : [],
            manageableIds: Array.isArray(d.manageableIds) ? d.manageableIds : []
          };
          syncBoardsToHostBridge();
        }
      } catch { /* ignore */ }
    }

    async function loadAnnouncements() {
      try {
        const d = await api.get('/api/announcements?limit=10');
        state.announcements = (d && Array.isArray(d.items)) ? d.items : [];
        if (state.announceIndex >= state.announcements.length) state.announceIndex = 0;
      } catch { state.announcements = []; }
    }

    async function loadSummary() {
      if (!state.user) { state.summary = null; return; }
      try {
        const d = await api.get('/api/users/me/summary');
        state.summary = d;
        if (d && d.user) {
          state.user = d.user;
          syncUserToHostBridge();
        }
        refreshHeaderSession();
      } catch { /* ignore */ }
    }

    async function bootstrapSession({ fastFeed = false } = {}) {
      const storeSnap = hostBridge && typeof hostBridge.getInitialData === 'function' ? hostBridge.getInitialData() : null;
      if (storeSnap && storeSnap.config && Object.keys(storeSnap.config).length) {
        state.authConfig = storeSnap.config;
      }
      // 首轮单 RTT 并行拉取：会话 + 配置 + 版块 + 公告 + 在线人数（服务端直接通过 HttpOnly Cookie 鉴权，不再串行等待）
      const [me, cfg] = await Promise.all([
        api.get('/api/auth/me').catch(() => ({ user: null })),
        api.get('/api/auth/config').catch(() => null),
        loadBoards(),
        loadAnnouncements(),
        loadOnlineCount()
      ]);
      state.user = (me && me.user) || null;
      if (cfg) state.authConfig = cfg;
      syncUserToHostBridge();
      refreshHeaderSession();

      const postAuthTasks = state.user
        ? [loadSummary(), loadUnreadCounts(), loadAdminTodoBadge()]
        : [];
      if (fastFeed) {
        // 广场首屏不阻塞主帖渲染：次要数据到位后局部更新通行证与未读红点
        if (postAuthTasks.length) {
          Promise.all(postAuthTasks).then(() => {
            if (!v5Root || state.view !== 'feed') return;
            const rail = $('#reader-rail');
            if (rail) { rail.innerHTML = renderReaderPassHtml(); bindRailEvents(); }
          }).catch(() => {});
        }
      } else if (postAuthTasks.length) {
        await Promise.all(postAuthTasks);
      }
    }


    function openAuthModal(initialTab = 'login') {
      let tab = initialTab === 'register' ? 'register' : 'login';
      const betaMode = Boolean(state.authConfig && state.authConfig.beta_mode);
      const regOpen = state.authConfig ? state.authConfig.register_open !== false : true;

      const renderAuth = () => {
        openModal({
          title: tab === 'login' ? '登录 Absolutely Intelligent Forum' : '注册新成员账号',
          bodyHtml: `
            <div class="subtabs" style="margin-bottom:14px">
              <button type="button" class="subtab-btn ${tab === 'login' ? 'is-active' : ''}" id="auth-tab-login">账号登录</button>
              <button type="button" class="subtab-btn ${tab === 'register' ? 'is-active' : ''}" id="auth-tab-register">成员注册</button>
            </div>
            <div id="auth-err" class="form-error hidden"></div>
            ${tab === 'login' ? `
              <form id="auth-login-form">
                <div class="form-row">
                  <label class="form-label">账号（用户名 / 联系方式 / 用户编号）</label>
                  <input class="input" id="login-account" placeholder="输入用户名 / 邮箱或手机号 / 用户编号" required />
                </div>
                <div class="form-row">
                  <label class="form-label">密码</label>
                  <input class="input" id="login-password" type="password" placeholder="输入登录密码" required />
                </div>
                <button type="submit" class="btn btn-primary" style="width:100%" id="login-submit-btn">登录</button>
              </form>
            ` : (!regOpen ? `
              <div class="empty-state">
                <div class="empty-state-title">当前暂未开放自主注册</div>
                <div>请联系管理员或开发者团队获取账号支持。</div>
              </div>
            ` : `
              <form id="auth-reg-form">
                <div style="display:grid;grid-template-columns:1fr 1fr;gap:10px">
                  <div class="form-row">
                    <label class="form-label">入学年份</label>
                    <input class="input" id="reg-year" type="number" value="${new Date().getFullYear()}" min="2000" max="2100" required />
                  </div>
                  <div class="form-row">
                    <label class="form-label">班级</label>
                    <input class="input" id="reg-class" placeholder="如 3班" required />
                  </div>
                </div>
                <div style="display:grid;grid-template-columns:1fr 1fr;gap:10px">
                  <div class="form-row">
                    <label class="form-label">真实姓名</label>
                    <input class="input" id="reg-realname" placeholder="仅核验，不公开" required />
                  </div>
                  <div class="form-row">
                    <label class="form-label">用户名</label>
                    <input class="input" id="reg-username" placeholder="3~20位字母数字_" required />
                  </div>
                </div>
                <div class="form-row">
                  <label class="form-label">联系方式（邮箱或11位手机号）</label>
                  <input class="input" id="reg-contact" placeholder="example@domain.com 或 138..." required />
                </div>
                <div style="display:grid;grid-template-columns:1fr 1fr;gap:10px">
                  <div class="form-row">
                    <label class="form-label">密码（8~64位含字母与数字）</label>
                    <input class="input" id="reg-password" type="password" placeholder="至少8位含字母数字" required />
                  </div>
                  <div class="form-row">
                    <label class="form-label">昵称（可选）</label>
                    <input class="input" id="reg-nickname" placeholder="默认同用户名" />
                  </div>
                </div>
                ${betaMode ? `
                  <div class="form-row">
                    <label class="form-label">内测邀请码</label>
                    <input class="input" id="reg-invite" placeholder="内测期必填" required />
                  </div>` : ''}
                <button type="submit" class="btn btn-primary" style="width:100%" id="reg-submit-btn">注册并登录</button>
              </form>
            `)}
          `,
          onMount: (root) => {
            $('#auth-tab-login', root).addEventListener('click', () => { tab = 'login'; renderAuth(); });
            $('#auth-tab-register', root).addEventListener('click', () => { tab = 'register'; renderAuth(); });

            const errEl = $('#auth-err', root);
            const showErr = (m) => { errEl.textContent = m; errEl.classList.remove('hidden'); };

            if (tab === 'login') {
              const acc = $('#login-account', root);
              const pwd = $('#login-password', root);
              const doLogin = async (account, password) => {
                const btn = $('#login-submit-btn', root);
                btn.disabled = true;
                btn.textContent = '登录中…';
                errEl.classList.add('hidden');
                try {
                  const res = await api.post('/api/auth/login', { account, password });
                  state.user = res && res.user;
                  syncUserToHostBridge();
                  closeModal();
                  await Promise.all([loadBoards(), loadAnnouncements(), loadSummary(), loadUnreadCounts(), loadOnlineCount(), loadAdminTodoBadge()]);
                  refreshHeaderSession();
                  await refreshCurrentView();
                  showToast(`欢迎回来，${state.user.nickname || state.user.username}`);
                } catch (err) {
                  showErr(err.message || '登录失败');
                  btn.disabled = false;
                  btn.textContent = '登录';
                }
              };

              $('#auth-login-form', root).addEventListener('submit', (e) => {
                e.preventDefault();
                doLogin(acc.value.trim(), pwd.value);
              });
            } else if (regOpen) {
              $('#auth-reg-form', root).addEventListener('submit', async (e) => {
                e.preventDefault();
                const btn = $('#reg-submit-btn', root);
                btn.disabled = true;
                btn.textContent = '提交注册中…';
                errEl.classList.add('hidden');
                try {
                  const payload = {
                    enroll_year: Number($('#reg-year', root).value),
                    class_name: $('#reg-class', root).value.trim(),
                    real_name: $('#reg-realname', root).value.trim(),
                    username: $('#reg-username', root).value.trim(),
                    contact: $('#reg-contact', root).value.trim(),
                    password: $('#reg-password', root).value
                  };
                  const nick = $('#reg-nickname', root).value.trim();
                  if (nick) payload.nickname = nick;
                  const inv = $('#reg-invite', root);
                  if (inv && inv.value.trim()) payload.invite_code = inv.value.trim();

                  const res = await api.post('/api/auth/register', payload);
                  state.user = res && res.user;
                  syncUserToHostBridge();
                  closeModal();
                  await Promise.all([loadBoards(), loadAnnouncements(), loadSummary(), loadUnreadCounts(), loadOnlineCount(), loadAdminTodoBadge()]);
                  refreshHeaderSession();
                  await refreshCurrentView();
                  showToast('注册成功并已自动登录！');
                } catch (err) {
                  showErr(err.message || '注册失败');
                  btn.disabled = false;
                  btn.textContent = '注册并登录';
                }
              });
            }
          }
        });
      };
      renderAuth();
    }


    function canAnnounceBoard(boardId) {
      if (!state.user || !boardId) return false;
      if (state.user.role === 'developer' || state.user.role === 'admin') return true;
      const bid = Number(boardId);
      const mSet = new Set((state.boards.manageableIds || []).map(Number));
      if (mSet.has(bid)) return true;
      const b = allVisibleBoards().find((x) => Number(x.id) === bid);
      return Boolean(b && Number(b.creator_id) === Number(state.user.id));
    }

    function allVisibleBoards() {
      return [...(state.boards.main || []), ...(state.boards.custom || [])];
    }

    function markBoardReadLocally(boardId) {
      const bid = Number(boardId);
      if (!bid) return;
      for (const list of [state.boards.main, state.boards.custom]) {
        if (!Array.isArray(list)) continue;
        const target = list.find((b) => Number(b.id) === bid);
        if (target) target.new_post_count = 0;
      }
      const strip = $('#board-strip');
      if (strip) {
        const pill = strip.querySelector(`.board-pill[data-board-id="${bid}"]`);
        if (pill) {
          pill.querySelectorAll('.board-pill-count').forEach((el) => el.remove());
        }
        syncBoardGlider();
      }
      if (state.user) {
        api.post(`/api/boards/${bid}/read`, {}).catch(() => {});
      }
    }

    function renderBoardStripHtml() {
      const boards = allVisibleBoards();
      const pills = [
        `<button type="button" class="board-pill ${state.activeBoardId === null ? 'is-active' : ''}" data-board-id="">
          <span>全部广场</span>
        </button>`
      ];
      for (const b of boards) {
        const active = Number(state.activeBoardId) === Number(b.id);
        const unread = Math.max(0, Math.trunc(Number(b.new_post_count) || 0));
        pills.push(`
          <button type="button" class="board-pill ${active ? 'is-active' : ''}" data-board-id="${b.id}" title="${esc(b.description || b.name)}">
            <span>${esc(b.name)}</span>
            ${unread > 0 ? `<span class="board-pill-count is-unread" title="${unread} 篇未读新帖">${formatBadgeCount(unread)}</span>` : ''}
          </button>`);
      }
      return `
        <div class="board-strip-wrap">
          <div class="board-strip-shell" id="board-strip-shell">
            <div class="board-edge-fade is-left">
              <button type="button" class="board-scroll-arrow" id="board-scroll-prev" aria-label="向左滑动版块">‹</button>
            </div>
            <div class="board-strip" id="board-strip" role="tablist" aria-label="版块切换">
              <span class="board-glider" id="board-glider" aria-hidden="true"></span>
              ${pills.join('')}
            </div>
            <div class="board-edge-fade is-right">
              <button type="button" class="board-scroll-arrow" id="board-scroll-next" aria-label="向右滑动版块">›</button>
            </div>
          </div>
          <button type="button" class="btn btn-sm" id="btn-create-board">＋ <span class="create-board-full">自建吧</span><span class="create-board-short">建吧</span></button>
        </div>`;
    }

    function renderAnnouncementHtml() {
      const items = state.announcements || [];
      if (!items.length) return '';
      const cur = items[state.announceIndex] || items[0];
      const authorName = cur.author ? (cur.author.nickname || cur.author.username) : '系统';
      return `
        <section class="announce-ribbon ${state.announceOpen ? 'is-open' : ''}" id="announce-ribbon">
          <div class="announce-head" id="announce-toggle" role="button" tabindex="0" aria-expanded="${state.announceOpen}">
            <div class="announce-left">
              <span class="announce-seal">置顶公告</span>
              <span class="announce-ticker-title">${esc(cur.title)}</span>
              ${cur.board_name ? `<span class="stamp-tag stamp-board">#${esc(cur.board_name)}</span>` : ''}
            </div>
            <div class="announce-right">
              ${items.length > 1 ? `
                <button type="button" class="btn btn-xs btn-ghost" id="ann-prev" aria-label="上一条公告">‹</button>
                <span class="mono" style="font-size:11px;color:var(--ink-muted)">${state.announceIndex + 1}/${items.length}</span>
                <button type="button" class="btn btn-xs btn-ghost" id="ann-next" aria-label="下一条公告">›</button>
              ` : ''}
              <span class="announce-chevron">▼</span>
            </div>
          </div>
          <div class="announce-collapse">
            <div class="announce-collapse-inner">
              <div class="announce-body">
                ${items.length > 1 ? `
                  <div class="announce-tabs">
                    ${items.map((a, idx) => `<button type="button" class="announce-tab-btn ${idx === state.announceIndex ? 'is-active' : ''}" data-ann-idx="${idx}">${esc(a.title)}</button>`).join('')}
                  </div>` : ''}
                <div class="prose" id="announce-prose">${renderMarkdownHtml(cur.content)}</div>
                <div class="mono" style="font-size:11.5px;color:var(--ink-muted);margin-top:10px">
                  发布者：${esc(authorName)} · ${esc(timeAgo(cur.created_at))}
                </div>
              </div>
            </div>
          </div>
        </section>`;
    }


    function renderReaderPassHtml() {
      if (!state.user) {
        return `
          <div class="mobile-pass-bar is-guest">
            <div class="mobile-pass-left">
              <span class="mobile-pass-badge">纸墨专栏</span>
              <span class="mobile-pass-sub">登录后解锁签到、发帖与动态</span>
            </div>
            <div class="mobile-pass-actions">
              <button type="button" class="btn btn-primary btn-xs" id="mobile-rail-login-btn">登录 / 注册</button>
            </div>
          </div>
          <div class="pass-card ${state.mobilePassOpen ? 'is-mobile-open' : ''}">
            <div class="pass-eyebrow"><span>READER PASS</span><span>访客阅览室</span></div>
            <div class="serif" style="font-size:18px;font-weight:700;margin-bottom:6px">欢迎来到纸墨专栏</div>
            <p style="margin:0 0 14px;font-size:13px;color:var(--ink-soft)">
              登录后即可解锁每日签到、发帖评论、@提及好友与个人空间九宫格动态。
            </p>
            <div class="pass-actions">
              <button type="button" class="btn btn-primary" id="rail-login-btn">登录 / 注册账号</button>
            </div>
          </div>`;
      }
      const u = state.user;
      const prog = u.progress || { level: u.level || 1, percent: 0, expInLevel: 0, expForNext: 200, remaining: 200, isMaxLevel: false, isInfinite: false };
      const pct = Math.max(0, Math.min(100, Number(prog.percent) || 0));
      const r = 23;
      const c = 2 * Math.PI * r;
      const offset = c * (1 - pct / 100);
      const sum = state.summary || {};
      const expToday = sum.expToday || { checkedIn: false, items: [] };
      const questMap = new Map((expToday.items || []).map((i) => [i.actionType, i]));
      const questOrder = [
        { k: 'checkin', label: '签到' },
        { k: 'comment', label: '评论' },
        { k: 'like', label: '点赞' },
        { k: 'post', label: '发帖' }
      ];
      const checkedIn = Boolean(expToday.checkedIn);
      const name = u.nickname || u.username;

      return `
        <div class="mobile-pass-bar">
          <button type="button" class="mobile-pass-left" id="mobile-rail-profile-btn" title="进入个人空间">
            ${avatarHtml(u, 32)}
            <div class="mobile-pass-meta">
              <div class="mobile-pass-name-row">
                <span class="mobile-pass-name">${esc(name)}</span>
                <span class="mobile-pass-lv">Lv.${prog.level}${prog.isInfinite ? '∞' : ''}</span>
              </div>
              <div class="mobile-pass-exp">${u.exp ?? 0} EXP · ${pct}%${prog.isInfinite ? ' ∞' : ''}</div>
            </div>
          </button>
          <div class="mobile-pass-actions">
            <button type="button" class="btn btn-xs ${checkedIn ? '' : 'btn-emerald'}" id="mobile-rail-checkin-btn" ${checkedIn ? 'disabled' : ''}>
              ${checkedIn ? '✓ 已签' : '✦ 签到'}
            </button>
            <button type="button" class="btn btn-xs" id="mobile-rail-toggle-btn" aria-expanded="${state.mobilePassOpen ? 'true' : 'false'}">
              ${state.mobilePassOpen ? '收起 ▲' : '通行证 ▾'}
            </button>
          </div>
        </div>
        <div class="pass-card ${state.mobilePassOpen ? 'is-mobile-open' : ''}">
          <div class="pass-eyebrow">
            <span>READER PASS · 读者通行证</span>
            <span class="mono">${esc(u.code || '')}</span>
          </div>
          <div class="pass-identity">
            ${avatarHtml(u, 44)}
            <div class="pass-user-meta">
              <div class="pass-nickname" title="${esc(name)}">${esc(name)}</div>
              <div class="pass-sub">${condensedBadgesHtml(u)}</div>
            </div>
          </div>

          <div class="exp-box">
            <div class="exp-ring-row">
              <div class="exp-ring-wrap">
                <svg class="exp-ring-svg" viewBox="0 0 56 56">
                  <circle class="exp-ring-track" cx="28" cy="28" r="${r}" />
                  <circle class="exp-ring-fill" cx="28" cy="28" r="${r}" stroke-dasharray="${c.toFixed(1)}" stroke-dashoffset="${offset.toFixed(1)}" />
                </svg>
                <div class="exp-ring-label">Lv.${prog.level}${prog.isInfinite ? '∞' : ''}</div>
              </div>
              <div class="exp-progress-copy">
                <div class="exp-nums">
                  <span>累计 ${u.exp ?? 0} EXP</span>
                  <span>${pct}%</span>
                </div>
                <div class="exp-bar"><div class="exp-bar-fill" style="width:${pct}%"></div></div>
                <div class="exp-next-hint">
                  ${prog.isInfinite ? '已达成满级 ∞ 光环' : (prog.isMaxLevel ? `距满级 ∞ 还差 ${prog.remaining} EXP` : `距 Lv.${prog.level + 1} 还差 ${prog.remaining} EXP`)}
                </div>
              </div>
            </div>

            <div class="quest-dots">
              ${questOrder.map((q) => {
                const info = questMap.get(q.k) || { earned: 0, dailyCap: 0, maxed: false };
                const done = info.maxed || (q.k === 'checkin' && checkedIn);
                return `
                  <div class="quest-dot-item ${done ? 'is-done' : ''}" title="${esc(q.label)}：今日 ${info.earned}/${info.dailyCap} EXP">
                    <span class="quest-dot"></span>
                    <span class="quest-name">${q.label}</span>
                    <span class="quest-val">${info.earned}/${info.dailyCap}</span>
                  </div>`;
              }).join('')}
            </div>
          </div>

          <div class="pass-stats">
            <button type="button" class="pass-stat-btn" data-pass-stat="posts">
              <span class="pass-stat-num">${sum.postCount ?? 0}</span>
              <span class="pass-stat-label">帖子</span>
            </button>
            <button type="button" class="pass-stat-btn" data-pass-stat="relations">
              <span class="pass-stat-num">${sum.followingCount ?? 0}</span>
              <span class="pass-stat-label">关注</span>
            </button>
            <button type="button" class="pass-stat-btn" data-pass-stat="relations">
              <span class="pass-stat-num">${sum.followerCount ?? 0}</span>
              <span class="pass-stat-label">粉丝</span>
            </button>
          </div>

          <div class="pass-actions">
            <button type="button" class="btn ${checkedIn ? '' : 'btn-emerald'}" id="rail-checkin-btn" ${checkedIn ? 'disabled' : ''}>
              ${checkedIn ? '✓ 今日已签到' : '✦ 每日签到 (+EXP)'}
            </button>
            <div style="display:grid;grid-template-columns:1fr 1fr;gap:8px">
              <button type="button" class="btn btn-sm" id="rail-profile-btn">个人空间 →</button>
              <button type="button" class="btn btn-sm btn-rel" id="rail-mailbox-btn">
                <span>📮 开发者信箱</span>
                ${isDeveloper() ? `<span class="nav-badge ${state.unreadMailbox > 0 ? '' : 'hidden'}" id="rail-mailbox-badge">${formatBadgeCount(state.unreadMailbox)}</span>` : ''}
              </button>
            </div>
          </div>
        </div>`;
    }


    function renderPostCardHtml(post, index) {
      const author = post.author || {};
      const authorName = author.nickname || author.username || '匿名用户';
      const imgs = Array.isArray(post.images) ? post.images.map(safeMediaUrl).filter(Boolean) : [];
      const shownImgs = imgs.slice(0, 4);
      const extraCount = imgs.length - shownImgs.length;
      const selected = Number(state.peekPostId) === Number(post.id);
      const sf = buildSpeechFrameVisual(author.speech_frame);
      const cardStyle = `--i:${index}${sf.active ? ';' + sf.cardStyle : ''}`;

      return `
        <article class="post-card ${selected ? 'is-selected' : ''} ${sf.active ? 'has-speech-frame' : ''}" data-post-id="${post.id}" style="${cardStyle}" tabindex="0">
          ${sf.backdropHtml}
          <div class="post-card-top">
            <div class="post-author-row">
              <button type="button" class="author-link" data-open-user="${esc(author.code || '')}" title="查看 ${esc(authorName)} 的主页">
                ${avatarHtml(author, 28)}
                <span class="author-name" title="${esc(authorName)}">${esc(authorName)}</span>
              </button>
              ${condensedBadgesHtml(author)}
            </div>
            <div class="post-card-stamps">
              ${post.is_pinned ? '<span class="stamp-tag stamp-pinned">置顶</span>' : ''}
              ${post.is_essence ? '<span class="stamp-tag stamp-essence">✦ 精华</span>' : ''}
              ${post.board_name ? `<span class="stamp-tag stamp-board">#${esc(post.board_name)}</span>` : ''}
            </div>
          </div>

          <div class="post-card-main">
            <div class="post-card-copy">
              <h2 class="post-card-title ${fontClass(post.font_style)}">${esc(post.title)}</h2>
              <p class="post-card-excerpt">${esc(post.excerpt || '')}</p>
            </div>
          </div>

          ${shownImgs.length ? `
            <div class="post-thumbs post-thumbs-${shownImgs.length}">
              ${shownImgs.map((src, i) => `
                <button type="button" class="post-thumb-btn" data-thumb-post="${post.id}" data-thumb-idx="${i}" aria-label="查看大图 ${i + 1}">
                  <img src="${esc(src)}" alt="帖子配图 ${i + 1}" loading="lazy" />
                  ${i === shownImgs.length - 1 && extraCount > 0 ? `<span class="post-thumb-more">+${extraCount}</span>` : ''}
                </button>`).join('')}
            </div>` : ''}

          <div class="post-card-foot">
            <div class="post-actions-left">
              <button type="button" class="like-btn ${post.liked ? 'is-liked' : ''}" data-like-post="${post.id}" aria-pressed="${Boolean(post.liked)}">
                <span>▲</span>
                <span>${post.liked ? '已赞' : '赞'}</span>
                <span class="tabular" data-like-count="${post.id}">${formatCompact(post.like_count)}</span>
              </button>
              <span class="meta-chip">💬 <span class="tabular">${post.comment_count ?? 0}</span></span>
            </div>
            <div class="post-time-hint">
              <span>${esc(timeAgo(post.created_at))}</span>
              <span class="peek-hint">侧滑速览 →</span>
            </div>
          </div>
        </article>`;
    }

    function renderSkeletons(count = 3) {
      return Array.from({ length: count }, () => `
        <div class="skeleton-card">
          <div class="skel-line w-40"></div>
          <div class="skel-line w-75"></div>
          <div class="skel-line w-95"></div>
          <div class="skel-line w-75" style="margin-bottom:0"></div>
        </div>`).join('');
    }

    function renderFeedViewShell() {
      const hasFilters = Boolean(state.filters.q || state.filters.author || state.filters.hasImage || state.filters.sort !== 'latest');
      const hasTextFilter = Boolean(state.filters.q || state.filters.author);
      const filterOpen = Boolean(state.mobileFilterOpen || hasTextFilter);
      const main = $('#main-view');
      main.innerHTML = `
        <div id="v5-board-strip-host">${renderBoardStripHtml()}</div>
        <div id="v5-announce-host">${renderAnnouncementHtml()}</div>
        <div class="editorial-grid ${state.railCollapsed ? 'rail-collapsed' : ''}" id="editorial-grid">
          <section aria-label="帖子列表区">
            <form class="feed-toolbar" id="feed-filter-form">
              <div class="toolbar-inputs ${filterOpen ? 'is-open' : ''}" id="toolbar-inputs">
                <input class="input toolbar-input-q" id="filter-q" type="text" placeholder="搜索标题或正文…" value="${esc(state.filters.q)}" aria-label="关键字筛选" />
                <input class="input toolbar-input-author" id="filter-author" type="text" placeholder="作者编号 / 昵称" value="${esc(state.filters.author)}" aria-label="作者筛选" />
              </div>
              <div class="toolbar-chips">
                <button type="button" class="chip-btn mobile-filter-toggle ${filterOpen ? 'is-active' : ''}" id="mobile-filter-toggle" aria-expanded="${filterOpen ? 'true' : 'false'}">🔍 筛选${hasTextFilter ? '·已选' : ''}</button>
                <button type="button" class="chip-btn ${state.filters.hasImage ? 'is-active' : ''}" id="filter-img-btn">🖼 含图</button>
                <button type="button" class="chip-btn ${state.filters.sort === 'latest' ? 'is-active' : ''}" data-sort="latest">最新</button>
                <button type="button" class="chip-btn ${state.filters.sort === 'hot' ? 'is-active' : ''}" data-sort="hot">最热</button>
                ${canAnnounceBoard(state.activeBoardId) ? '<button type="button" class="btn btn-xs" id="board-announce-btn">📢 发公告</button>' : ''}
                ${hasFilters ? '<button type="button" class="btn btn-xs btn-ghost" id="filter-reset-btn">重置</button>' : ''}
                <button type="button" class="btn btn-xs" id="toggle-rail-btn" title="折叠或展开右侧读者通行证">
                  ${state.railCollapsed ? '◧ 展开通行证' : '◨ 收起通行证'}
                </button>
              </div>
            </form>
            <div id="feed-cards-slot">${state.postsLoading ? renderSkeletons(4) : ''}</div>
          </section>
          <aside class="reader-rail" id="reader-rail">${renderReaderPassHtml()}</aside>
        </div>`;

      bindFeedEvents();
      syncBoardGlider();
      renderFeedCardsOnly();
    }

    function renderFeedCardsOnly() {
      const slot = $('#feed-cards-slot');
      if (!slot) return;
      if (state.postsLoading && !state.posts.length) {
        slot.innerHTML = renderSkeletons(4);
        return;
      }
      if (state.postsError && !state.posts.length) {
        const err = state.postsError;
        if ((err.status === 403 || err.code === 'BOARD_PRIVATE') && state.activeBoardId) {
          const bid = Number(state.activeBoardId);
          const pendingReq = (state.boards.myJoinRequestIds || []).map(Number).includes(bid);
          slot.innerHTML = `
            <div class="empty-state">
              <div class="empty-state-title">该版块内容仅对成员开放</div>
              <div style="margin-bottom:14px">${esc(err.message || '申请加入并通过审批后即可浏览与发帖。')}</div>
              <div style="display:flex;gap:8px;justify-content:center;flex-wrap:wrap">
                ${state.user ? (
                  pendingReq
                    ? `<button type="button" class="btn btn-vermilion btn-sm" id="feed-cancel-join">撤回入吧申请</button>`
                    : `<button type="button" class="btn btn-primary btn-sm" id="feed-apply-join">＋ 申请加入该版块</button>`
                ) : `<button type="button" class="btn btn-primary btn-sm" id="feed-login-join">登录后申请加入</button>`}
                <button type="button" class="btn btn-sm" id="feed-back-all">返回全部广场</button>
              </div>
            </div>`;
          const applyBtn = $('#feed-apply-join', slot);
          if (applyBtn) applyBtn.addEventListener('click', async () => {
            applyBtn.disabled = true;
            try {
              const r = await api.post(`/api/boards/${bid}/join`, {});
              showToast(r.state === 'pending' ? '入吧申请已发送，请等待审批' : '已加入版块');
              await loadBoards();
              await fetchPosts(true);
            } catch (e) { applyBtn.disabled = false; showToast(e.message, true); }
          });
          const cancelBtn = $('#feed-cancel-join', slot);
          if (cancelBtn) cancelBtn.addEventListener('click', async () => {
            cancelBtn.disabled = true;
            try {
              await api.del(`/api/boards/${bid}/join`);
              showToast('已撤回入吧申请');
              await loadBoards();
              renderFeedCardsOnly();
            } catch (e) { cancelBtn.disabled = false; showToast(e.message, true); }
          });
          const loginBtn = $('#feed-login-join', slot);
          if (loginBtn) loginBtn.addEventListener('click', () => openAuthModal('login'));
          $('#feed-back-all', slot).addEventListener('click', () => {
            state.activeBoardId = null;
            renderFeedViewShell();
            syncBrowserUrl(true);
            fetchPosts(true);
          });
          return;
        }
        slot.innerHTML = `
          <div class="empty-state">
            <div class="empty-state-title">加载帖子时遇到问题</div>
            <div style="margin-bottom:14px">${esc(err.message)}</div>
            <button type="button" class="btn btn-primary btn-sm" id="feed-retry-btn">重试加载</button>
          </div>`;
        $('#feed-retry-btn', slot).addEventListener('click', () => fetchPosts(true));
        return;
      }
      if (!state.posts.length) {
        slot.innerHTML = `
          <div class="empty-state">
            <div class="empty-state-title">暂无符合条件的帖子</div>
            <div style="margin-bottom:14px">试试切换其他版块、清除筛选条件，或者发表第一篇文章！</div>
            <button type="button" class="btn btn-primary btn-sm" id="empty-compose-btn">＋ 发布新帖子</button>
          </div>`;
        const eb = $('#empty-compose-btn', slot);
        if (eb) eb.addEventListener('click', () => openPostComposer());
        return;
      }

      const moreBtn = state.postsTotal > state.posts.length
        ? `<button type="button" class="btn" id="load-more-posts" style="width:100%;margin-top:14px">加载更多帖子（${state.posts.length} / ${state.postsTotal}）</button>`
        : '';

      slot.innerHTML = `<div class="feed-list">${state.posts.map((p, i) => renderPostCardHtml(p, i)).join('')}</div>${moreBtn}`;

      $$('.post-card', slot).forEach((card) => {
        const pid = Number(card.dataset.postId);
        card.addEventListener('click', () => openPeekDrawer(pid));
        card.addEventListener('keydown', (e) => {
          if (e.key === 'Enter' && e.target === card) openPeekDrawer(pid);
        });
      });

      $$('[data-open-user]', slot).forEach((btn) => {
        btn.addEventListener('click', (e) => {
          e.stopPropagation();
          const code = btn.dataset.openUser;
          if (code) openUserSpace(code, 'moments');
        });
      });

      $$('[data-thumb-post]', slot).forEach((btn) => {
        btn.addEventListener('click', (e) => {
          e.stopPropagation();
          const pid = Number(btn.dataset.thumbPost);
          const idx = Number(btn.dataset.thumbIdx) || 0;
          const post = state.posts.find((p) => Number(p.id) === pid);
          if (post && Array.isArray(post.images)) openLightbox(post.images, idx);
        });
      });

      $$('[data-like-post]', slot).forEach((btn) => {
        btn.addEventListener('click', (e) => {
          e.stopPropagation();
          handleToggleLike(Number(btn.dataset.likePost), btn, e);
        });
      });

      const lm = $('#load-more-posts', slot);
      if (lm) {
        lm.addEventListener('click', async () => {
          lm.disabled = true;
          lm.textContent = '加载中…';
          await fetchPosts(false);
        });
      }
    }

    async function openBoardAnnouncementComposer() {
      if (!state.activeBoardId) return;
      const bid = Number(state.activeBoardId);
      const mod = await import('../components/modal.js');
      mod.openAnnouncementModal({
        boardId: bid,
        scope: 'board',
        onCreated: async () => {
          await loadAnnouncements();
          const annHost = $('#v5-announce-host');
          if (annHost) {
            annHost.innerHTML = renderAnnouncementHtml();
            bindAnnouncementEvents();
          } else if (state.view === 'feed') {
            renderFeedViewShell();
          }
        }
      });
    }

    function bindBoardStripEvents() {
      const host = $('#v5-board-strip-host') || $('#main-view');
      if (!host) return;
      const strip = $('#board-strip', host);
      if (strip) {
        if (state.boardStripScrollLeft) strip.scrollLeft = state.boardStripScrollLeft;
        syncBoardScrollEdges();
        requestAnimationFrame(syncBoardScrollEdges);

        strip.addEventListener('scroll', () => {
          state.boardStripScrollLeft = strip.scrollLeft;
          syncBoardScrollEdges();
        }, { passive: true });

        strip.addEventListener('wheel', (e) => {
          if (strip.scrollWidth <= strip.clientWidth + 2) return;
          if (Math.abs(e.deltaY) > Math.abs(e.deltaX)) {
            e.preventDefault();
            strip.scrollLeft += e.deltaY;
          }
        }, { passive: false });

        let dragDown = false;
        let dragStartX = 0;
        let dragStartScroll = 0;
        let dragged = false;
        const onDragMove = (e) => {
          if (!dragDown) return;
          const dx = e.clientX - dragStartX;
          if (!dragged && Math.abs(dx) > 5) {
            dragged = true;
            strip.classList.add('is-dragging');
          }
          if (dragged) strip.scrollLeft = dragStartScroll - dx;
        };
        const endDrag = () => {
          if (!dragDown) return;
          dragDown = false;
          strip.classList.remove('is-dragging');
          window.removeEventListener('pointermove', onDragMove);
          window.removeEventListener('pointerup', endDrag);
          window.removeEventListener('pointercancel', endDrag);
          if (dragged) {
            strip.dataset.justDragged = '1';
            setTimeout(() => { delete strip.dataset.justDragged; }, 80);
          }
        };
        strip.addEventListener('pointerdown', (e) => {
          if (e.pointerType !== 'mouse' || e.button !== 0) return;
          dragDown = true;
          dragged = false;
          dragStartX = e.clientX;
          dragStartScroll = strip.scrollLeft;
          window.addEventListener('pointermove', onDragMove, { passive: true });
          window.addEventListener('pointerup', endDrag, { passive: true });
          window.addEventListener('pointercancel', endDrag, { passive: true });
        });

        const prevArrow = $('#board-scroll-prev', host);
        const nextArrow = $('#board-scroll-next', host);
        if (prevArrow) prevArrow.addEventListener('click', (e) => {
          e.stopPropagation();
          strip.scrollBy({ left: -180, behavior: 'smooth' });
        });
        if (nextArrow) nextArrow.addEventListener('click', (e) => {
          e.stopPropagation();
          strip.scrollBy({ left: 180, behavior: 'smooth' });
        });
      }

      $$('[data-board-id]', host).forEach((btn) => {
        btn.addEventListener('click', async () => {
          if (strip && strip.dataset.justDragged === '1') return;
          const raw = btn.dataset.boardId;
          const nextBoardId = raw ? Number(raw) : null;
          state.activeBoardId = nextBoardId;
          $$('.board-pill', host).forEach((p) => setClass(p, 'is-active', p === btn));
          if (state.activeBoardId) {
            markBoardReadLocally(state.activeBoardId);
          } else {
            syncBoardGlider();
          }
          if (strip) {
            const targetLeft = Math.max(0, btn.offsetLeft - (strip.clientWidth - btn.offsetWidth) / 2);
            strip.scrollTo({ left: targetLeft, behavior: 'smooth' });
          }
          syncBrowserUrl(true);
          await fetchPosts(true, { keepExistingWhileFetching: true });
        });
      });

      const createBoardBtn = $('#btn-create-board', host);
      if (createBoardBtn) createBoardBtn.addEventListener('click', openCreateBoardModal);
    }

    function bindAnnouncementEvents() {
      const host = $('#v5-announce-host') || $('#main-view');
      if (!host) return;
      const rerenderAnnounce = () => {
        const annHost = $('#v5-announce-host');
        if (annHost) {
          annHost.innerHTML = renderAnnouncementHtml();
          bindAnnouncementEvents();
        } else {
          renderFeedViewShell();
        }
      };
      const annHead = $('#announce-toggle', host);
      const annRibbon = $('#announce-ribbon', host);
      if (annHead && annRibbon) {
        const annProse = $('#announce-prose', host);
        if (annProse) enhanceProse(annProse);
        annHead.addEventListener('click', (e) => {
          if (e.target instanceof Element && e.target.closest('#ann-prev, #ann-next')) return;
          state.announceOpen = !state.announceOpen;
          setClass(annRibbon, 'is-open', state.announceOpen);
          annHead.setAttribute('aria-expanded', String(state.announceOpen));
        });
        annHead.addEventListener('keydown', (e) => {
          if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); annHead.click(); }
        });
        const prev = $('#ann-prev', host);
        const next = $('#ann-next', host);
        if (prev) prev.addEventListener('click', (e) => {
          e.stopPropagation();
          state.announceIndex = (state.announceIndex - 1 + state.announcements.length) % state.announcements.length;
          rerenderAnnounce();
        });
        if (next) next.addEventListener('click', (e) => {
          e.stopPropagation();
          state.announceIndex = (state.announceIndex + 1) % state.announcements.length;
          rerenderAnnounce();
        });
        $$('[data-ann-idx]', host).forEach((t) => {
          t.addEventListener('click', () => {
            state.announceIndex = Number(t.dataset.annIdx) || 0;
            state.announceOpen = true;
            rerenderAnnounce();
          });
        });
      }
    }

    function bindFeedEvents() {
      const main = $('#main-view');
      bindBoardStripEvents();
      bindAnnouncementEvents();

      // Filter bar
      const form = $('#feed-filter-form', main);
      const qIn = $('#filter-q', main);
      const aIn = $('#filter-author', main);
      if (form) {
        let timer = null;
        const applyInputs = () => {
          state.filters.q = qIn.value.trim();
          state.filters.author = aIn.value.trim();
          syncBrowserUrl(true);
          fetchPosts(true).then(() => renderFeedViewShell());
        };
        form.addEventListener('submit', (e) => { e.preventDefault(); clearTimeout(timer); applyInputs(); });
        [qIn, aIn].forEach((inp) => {
          inp.addEventListener('keydown', (e) => {
            if (e.key === 'Enter') { e.preventDefault(); clearTimeout(timer); applyInputs(); }
          });
        });
      }
      const mobileFilterBtn = $('#mobile-filter-toggle', main);
      const toolbarInputs = $('#toolbar-inputs', main);
      if (mobileFilterBtn && toolbarInputs) {
        mobileFilterBtn.addEventListener('click', () => {
          state.mobileFilterOpen = !state.mobileFilterOpen;
          const open = Boolean(state.mobileFilterOpen || state.filters.q || state.filters.author);
          setClass(toolbarInputs, 'is-open', open);
          setClass(mobileFilterBtn, 'is-active', open);
          mobileFilterBtn.setAttribute('aria-expanded', open ? 'true' : 'false');
          if (open && qIn) qIn.focus();
        });
      }
      const imgBtn = $('#filter-img-btn', main);
      if (imgBtn) imgBtn.addEventListener('click', () => {
        state.filters.hasImage = !state.filters.hasImage;
        syncBrowserUrl(true);
        fetchPosts(true).then(() => renderFeedViewShell());
      });
      $$('[data-sort]', main).forEach((b) => {
        b.addEventListener('click', () => {
          state.filters.sort = b.dataset.sort;
          syncBrowserUrl(true);
          fetchPosts(true).then(() => renderFeedViewShell());
        });
      });
      const rst = $('#filter-reset-btn', main);
      if (rst) rst.addEventListener('click', () => {
        state.filters = { q: '', author: '', hasImage: false, sort: 'latest' };
        state.mobileFilterOpen = false;
        syncBrowserUrl(true);
        fetchPosts(true).then(() => renderFeedViewShell());
      });
      const annBoardBtn = $('#board-announce-btn', main);
      if (annBoardBtn && state.activeBoardId) {
        annBoardBtn.addEventListener('click', openBoardAnnouncementComposer);
      }
      const railToggle = $('#toggle-rail-btn', main);
      if (railToggle) railToggle.addEventListener('click', () => {
        state.railCollapsed = !state.railCollapsed;
        localStorage.setItem('aif_v5_rail_collapsed', state.railCollapsed ? '1' : '0');
        renderFeedViewShell();
      });

      bindRailEvents();
    }

    function bindRailEvents() {
      const rail = $('#reader-rail');
      if (!rail) return;
      const rLogin = $('#rail-login-btn', rail);
      if (rLogin) rLogin.addEventListener('click', () => openAuthModal('login'));
      const mLogin = $('#mobile-rail-login-btn', rail);
      if (mLogin) mLogin.addEventListener('click', () => openAuthModal('login'));
      const mProf = $('#mobile-rail-profile-btn', rail);
      if (mProf && state.user) mProf.addEventListener('click', () => openUserSpace(state.user.code, 'moments'));
      const mToggle = $('#mobile-rail-toggle-btn', rail);
      if (mToggle) mToggle.addEventListener('click', () => {
        state.mobilePassOpen = !state.mobilePassOpen;
        const curRail = $('#reader-rail');
        if (curRail) { curRail.innerHTML = renderReaderPassHtml(); bindRailEvents(); }
      });

      const doCheckin = async (btn) => {
        btn.disabled = true;
        try {
          const res = await api.post('/api/users/me/checkin', {});
          if (res && res.awarded > 0) {
            spawnExpFloat(btn, res);
            spawnInkParticles(btn, { count: 28, spread: 1.25, palette: 'celebrate' });
            showToast(`签到成功！+${res.awarded} EXP`);
          } else {
            showToast((res && res.message) || '今日已签到');
          }
          await loadSummary();
          const curRail = $('#reader-rail');
          if (curRail) { curRail.innerHTML = renderReaderPassHtml(); bindRailEvents(); }
        } catch (err) {
          btn.disabled = false;
          showToast(err.message, true);
        }
      };

      const checkinBtn = $('#rail-checkin-btn', rail);
      if (checkinBtn) checkinBtn.addEventListener('click', () => doCheckin(checkinBtn));
      const mCheckinBtn = $('#mobile-rail-checkin-btn', rail);
      if (mCheckinBtn) mCheckinBtn.addEventListener('click', () => doCheckin(mCheckinBtn));

      const profBtn = $('#rail-profile-btn', rail);
      if (profBtn && state.user) profBtn.addEventListener('click', () => openUserSpace(state.user.code, 'moments'));
      const mbBtn = $('#rail-mailbox-btn', rail);
      if (mbBtn) mbBtn.addEventListener('click', () => { state.msgTab = 'mailbox'; switchView('messages'); });
      $$('[data-pass-stat]', rail).forEach((b) => {
        b.addEventListener('click', () => {
          if (state.user) openUserSpace(state.user.code, b.dataset.passStat);
        });
      });
    }

    async function fetchPosts(reset = true, opts = {}) {
      if (!reset && state.postsLoading) return;
      const reqId = ++state.postsReqSeq;
      state.postsLoading = true;
      state.postsError = null;
      const targetPage = reset ? 1 : state.postsPage + 1;
      const slot = $('#feed-cards-slot');
      const keepExisting = Boolean(reset && opts.keepExistingWhileFetching && state.posts.length && slot);
      let slowTimer = null;

      if (keepExisting) {
        slot.classList.add('is-swapping');
        slowTimer = setTimeout(() => {
          if (reqId === state.postsReqSeq && state.postsLoading) {
            state.posts = [];
            renderFeedCardsOnly();
          }
        }, 180);
      } else if (reset) {
        state.posts = [];
        renderFeedCardsOnly();
      }
      try {
        const q = new URLSearchParams();
        q.set('page', String(targetPage));
        q.set('pageSize', '15');
        if (state.activeBoardId) q.set('board_id', String(state.activeBoardId));
        if (state.filters.q) q.set('q', state.filters.q);
        if (state.filters.author) q.set('author', state.filters.author);
        if (state.filters.hasImage) q.set('has_image', '1');
        if (state.filters.sort === 'hot') q.set('sort', 'hot');
        const data = await api.get(`/api/posts?${q.toString()}`);
        if (reqId !== state.postsReqSeq) return;
        const incoming = (data && Array.isArray(data.items)) ? data.items : [];
        state.posts = reset ? incoming : state.posts.concat(incoming);
        state.postsPage = targetPage;
        state.postsTotal = Number(data && data.total) || state.posts.length;
      } catch (err) {
        if (reqId !== state.postsReqSeq) return;
        state.postsError = {
          code: err && err.code ? err.code : 'FETCH_ERROR',
          status: err && err.status ? err.status : 0,
          message: (err && err.message) || '加载帖子失败'
        };
        if (state.postsError.status !== 403) {
          showToast(state.postsError.message, true);
        }
      } finally {
        if (slowTimer) clearTimeout(slowTimer);
        if (reqId === state.postsReqSeq) {
          state.postsLoading = false;
          const curSlot = $('#feed-cards-slot');
          if (curSlot) curSlot.classList.remove('is-swapping');
          if (state.view === 'feed') renderFeedCardsOnly();
        }
      }
    }

    async function handleToggleLike(postId, btnEl, event) {
      if (!state.user) { openAuthModal('login'); return; }
      const post = state.posts.find((p) => Number(p.id) === Number(postId))
        || state.profilePosts.find((p) => Number(p.id) === Number(postId))
        || (state.peekData && Number(state.peekData.post.id) === Number(postId) ? state.peekData.post : null);
      if (!post) return;

      // Ripple visual
      if (btnEl && event && event.clientX) {
        const rect = btnEl.getBoundingClientRect();
        const rip = document.createElement('span');
        rip.className = 'ripple-ink';
        const size = Math.max(rect.width, rect.height);
        rip.style.width = rip.style.height = `${size}px`;
        rip.style.left = `${event.clientX - rect.left - size / 2}px`;
        rip.style.top = `${event.clientY - rect.top - size / 2}px`;
        btnEl.appendChild(rip);
        setTimeout(() => rip.remove(), 550);
      }

      const wasLiked = Boolean(post.liked);
      const prevCount = Number(post.like_count) || 0;
      const nextLiked = !wasLiked;

      // Optimistic update across feed + drawer + profile posts
      const syncPostLike = (liked, count) => {
        const feedPost = state.posts.find((p) => Number(p.id) === Number(postId));
        if (feedPost) { feedPost.liked = liked; feedPost.like_count = count; }
        const profPost = state.profilePosts.find((p) => Number(p.id) === Number(postId));
        if (profPost) { profPost.liked = liked; profPost.like_count = count; }
        if (state.peekData && Number(state.peekData.post.id) === Number(postId)) {
          state.peekData.post.liked = liked;
          state.peekData.post.like_count = count;
        }
        $$(`[data-like-post="${postId}"]`).forEach((b) => {
          setClass(b, 'is-liked', liked);
          b.setAttribute('aria-pressed', String(liked));
          const spans = b.querySelectorAll('span');
          if (spans[1]) spans[1].textContent = liked ? '已赞' : '赞';
          if (spans[2]) spans[2].textContent = formatCompact(count);
        });
      };

      syncPostLike(nextLiked, Math.max(0, prevCount + (nextLiked ? 1 : -1)));
      if (btnEl && nextLiked) {
        btnEl.classList.remove('is-popping');
        void btnEl.offsetWidth;
        btnEl.classList.add('is-popping');
        spawnInkParticles(event && event.clientX ? event : btnEl, { count: 18, spread: 1.0, palette: 'like' });
      }

      try {
        const res = nextLiked
          ? await api.post(`/api/posts/${postId}/like`, {})
          : await api.del(`/api/posts/${postId}/like`);
        syncPostLike(Boolean(res.liked), Number(res.like_count) || 0);
        if (res && res.exp && res.exp.awarded > 0) {
          spawnExpFloat(btnEl, res.exp);
          loadSummary();
        }
      } catch (err) {
        syncPostLike(wasLiked, prevCount);
        showToast(err.message || '点赞操作失败', true);
      }
    }


    async function openPeekDrawer(postId, { fromRoute = false } = {}) {
      const wasOpen = state.peekPostId !== null;
      if (!fromRoute && !wasOpen) {
        state.beforePeekUrl = window.location.pathname + window.location.search;
      }
      state.peekPostId = postId;
      if (!fromRoute) {
        const backUrl = state.beforePeekUrl || '/';
        // 首次从列表进入抽屉时压入单层历史栈，便于移动端一键侧滑返回；抽屉内刷新或切换直接替换，避免历史栈堆积
        syncBrowserUrl(wasOpen, { __aifLayer: 'peek', postId: Number(postId), backUrl });
      }
      document.body.classList.add('has-peek');
      $('#peek-backdrop').classList.add('is-open');
      $('#peek-drawer').classList.add('is-open');
      setClass($('#peek-drawer'), 'is-full', state.peekFull);
      $('#peek-expand-btn').textContent = state.peekFull ? '侧滑阅读' : '展开全屏';

      $$('.post-card').forEach((c) => setClass(c, 'is-selected', Number(c.dataset.postId) === Number(postId)));

      $('#peek-header-meta').innerHTML = `<span class="mono" style="font-size:12px;color:var(--ink-muted)">正在加载帖子 #${postId}…</span>`;
      $('#peek-body').innerHTML = renderSkeletons(2);

      try {
        const data = await api.get(`/api/posts/${postId}`);
        if (Number(state.peekPostId) !== Number(postId)) return;
        state.peekData = data;
        renderPeekContent();
      } catch (err) {
        $('#peek-body').innerHTML = `
          <div class="empty-state">
            <div class="empty-state-title">无法打开该帖子</div>
            <div>${esc(err.message || '帖子不存在或无访问权限')}</div>
          </div>`;
      }
    }

    function closePeekDrawer({ restoreUrl = true, fromPopstate = false } = {}) {
      const wasOpen = state.peekPostId !== null;
      state.peekPostId = null;
      state.peekData = null;
      document.body.classList.remove('has-peek');
      const bd = $('#peek-backdrop');
      const dr = $('#peek-drawer');
      if (bd) bd.classList.remove('is-open');
      if (dr) dr.classList.remove('is-open');
      $$('.post-card.is-selected').forEach((c) => c.classList.remove('is-selected'));
      if (wasOpen && restoreUrl && !fromPopstate) {
        const back = state.beforePeekUrl && !state.beforePeekUrl.startsWith('/post/') ? state.beforePeekUrl : currentUrlPath();
        state.beforePeekUrl = null;
        if (typeof window !== 'undefined' && window.history) {
          if (window.history.state && window.history.state.__aifLayer === 'peek') {
            suppressPopstateBriefly();
            window.history.back();
          } else {
            window.history.replaceState({}, '', back);
          }
        }
      } else {
        state.beforePeekUrl = null;
      }
    }

    function openGrantExpModal(post, anchorEl) {
      const author = post.author || {};
      const name = author.nickname || author.username || '作者';
      openModal({
        title: '发放经验奖励',
        bodyHtml: `
          <div id="ge-err" class="form-error hidden"></div>
          <div class="form-row">
            <label class="form-label">发放对象</label>
            <div style="font-size:14px;font-weight:700">${esc(name)} <span class="mono" style="font-size:12px;color:var(--ink-muted)">${esc(author.code || '')}</span></div>
          </div>
          <div class="form-row">
            <label class="form-label">经验值（10 ~ 50）</label>
            <input class="input" id="ge-amount" type="number" min="10" max="50" value="20" />
          </div>
          <div class="form-row">
            <label class="form-label">备注（可选）</label>
            <input class="input" id="ge-remark" maxlength="120" placeholder="如：优质原创专栏投稿" />
          </div>`,
        footHtml: `<button type="button" class="btn btn-sm" id="ge-cancel">取消</button><button type="button" class="btn btn-sm btn-primary" id="ge-submit">确认发放</button>`,
        onMount: (root) => {
          $('#ge-cancel', root).addEventListener('click', closeModal);
          $('#ge-submit', root).addEventListener('click', async () => {
            const errEl = $('#ge-err', root);
            const amount = Math.trunc(Number($('#ge-amount', root).value));
            const remark = $('#ge-remark', root).value.trim();
            if (!Number.isFinite(amount) || amount < 10 || amount > 50) {
              errEl.textContent = '单次发放经验必须在 10 ~ 50 之间';
              errEl.classList.remove('hidden');
              return;
            }
            const btn = $('#ge-submit', root);
            btn.disabled = true;
            try {
              const res = await api.post(`/api/posts/${post.id}/grant-exp`, {
                user_id: author.id,
                amount,
                remark: remark || undefined
              });
              closeModal();
              const granted = Number(res && res.granted) || amount;
              showToast(`已向 ${name} 发放 ${granted} EXP`);
              if (res && res.exp && res.exp.awarded > 0) spawnExpFloat(anchorEl, res.exp);
            } catch (err) {
              errEl.textContent = err.message || '发放失败';
              errEl.classList.remove('hidden');
              btn.disabled = false;
            }
          });
        }
      });
    }

    function organizeComments(comments) {
      const list = Array.isArray(comments) ? comments : [];
      const byId = new Map(list.map((c) => [c.id, c]));
      const rootOf = (c) => {
        let cur = c;
        let guard = 0;
        while (cur && cur.quote && cur.quote.id && byId.has(cur.quote.id) && guard < 6) {
          cur = byId.get(cur.quote.id);
          guard++;
        }
        return cur ? cur.id : c.id;
      };
      const roots = [];
      const childMap = new Map();
      for (const c of list) {
        if (!c.quote || !c.quote.id || !byId.has(c.quote.id)) {
          roots.push(c);
        } else {
          const rid = rootOf(c);
          if (rid === c.id) roots.push(c);
          else {
            if (!childMap.has(rid)) childMap.set(rid, []);
            childMap.get(rid).push(c);
          }
        }
      }
      roots.sort((a, b) => Number(a.id) - Number(b.id));
      return { roots, childMap };
    }

    function renderCommentItemHtml(c, postAuthorId, floorLabel, isChild = false) {
      const author = c.author || {};
      const name = author.nickname || author.username || '匿名用户';
      const isOp = postAuthorId && Number(author.id) === Number(postAuthorId);
      const sf = buildSpeechFrameVisual(author.speech_frame);
      const quoteHtml = (isChild && c.quote) ? `
        <div class="comment-quote-box">
          回复 @${esc((c.quote.author && (c.quote.author.nickname || c.quote.author.username)) || '用户')}：${esc(String(c.quote.content || '').slice(0, 70))}
        </div>` : '';

      return `
        <div class="${isChild ? 'comment-subitem' : 'comment-floor'} ${sf.active ? 'has-speech-frame' : ''}" data-comment-id="${c.id}"${sf.active ? ` style="${sf.cardStyle}"` : ''}>
          ${sf.backdropHtml}
          <div class="comment-meta">
            <div class="comment-meta-left">
              <button type="button" class="author-link" data-drawer-user="${esc(author.code || '')}">
                ${avatarHtml(author, isChild ? 24 : 28)}
                <span class="author-name" style="max-width:min(170px, 100%)" title="${esc(name)}">${esc(name)}</span>
              </button>
              ${condensedBadgesHtml(author)}
              ${isOp ? '<span class="op-tag">楼主</span>' : ''}
            </div>
            <div style="display:flex;align-items:center;gap:6px;flex-shrink:0">
              <span class="floor-num">${esc(floorLabel)}</span>
              <span style="font-size:11.5px;color:var(--ink-muted)">${esc(timeAgo(c.created_at))}</span>
            </div>
          </div>
          ${quoteHtml}
          <div class="prose comment-prose" style="font-size:14px;line-height:1.65">${renderMarkdownHtml(c.content)}</div>
          <div style="display:flex;align-items:center;gap:6px;margin-top:8px">
            <button type="button" class="btn btn-xs btn-ghost" data-reply-comment="${c.id}">↩ 回复</button>
            ${c.canDelete ? `<button type="button" class="btn btn-xs btn-vermilion" data-del-comment="${c.id}">删除</button>` : ''}
          </div>
        </div>`;
    }

    function renderPeekContent() {
      if (!state.peekData) return;
      const { post, comments, canManage, canGrantExp } = state.peekData;
      const author = post.author || {};
      const authorName = author.nickname || author.username || '匿名用户';
      const imgs = Array.isArray(post.images) ? post.images.map(safeMediaUrl).filter(Boolean) : [];
      const edited = post.updated_at && post.created_at && post.updated_at !== post.created_at;
      const isAdminRole = state.user && (state.user.role === 'admin' || state.user.role === 'developer');

      $('#peek-header-meta').innerHTML = `
        <span class="stamp-tag stamp-board">#${esc(post.board_name || '广场')}</span>
        ${post.is_pinned ? '<span class="stamp-tag stamp-pinned">置顶</span>' : ''}
        ${post.is_essence ? '<span class="stamp-tag stamp-essence">✦ 精华</span>' : ''}
        <span class="mono" style="font-size:11.5px;color:var(--ink-muted)">#${post.id}</span>`;

      const { roots, childMap } = organizeComments(comments);
      const plainPost = Boolean(post.disable_markdown);

      const bodyEl = $('#peek-body');
      bodyEl.innerHTML = `
        <h1 class="peek-title ${fontClass(post.font_style)}">${esc(post.title)}</h1>
        <div class="peek-author-bar">
          <div class="drawer-author">
            <button type="button" class="author-link" data-drawer-user="${esc(author.code || '')}">
              ${avatarHtml(author, 36)}
              <span class="author-name" title="${esc(authorName)}">${esc(authorName)}</span>
            </button>
            ${condensedBadgesHtml(author)}
          </div>
          <div style="font-size:12px;color:var(--ink-muted)">
            发布于 ${esc(timeAgo(post.created_at))}${edited ? ' · <span style="color:var(--cobalt)">已编辑</span>' : ''}
          </div>
        </div>

        ${(canManage || canGrantExp) ? `
          <div class="peek-manage-bar">
            <span class="mono" style="font-size:11px;color:var(--ink-muted);margin-right:4px">管理操作</span>
            ${canManage ? `<button type="button" class="btn btn-xs" id="peek-edit-btn">✎ 编辑</button>
            ${isAdminRole ? `
              <button type="button" class="btn btn-xs" id="peek-pin-btn">${post.is_pinned ? '取消置顶' : '📌 置顶'}</button>
              <button type="button" class="btn btn-xs" id="peek-essence-btn">${post.is_essence ? '取消精华' : '✦ 设精华'}</button>
            ` : ''}
            <button type="button" class="btn btn-xs btn-vermilion" id="peek-del-btn">🗑 删除</button>` : ''}
            ${canGrantExp ? '<button type="button" class="btn btn-xs btn-emerald" id="peek-grant-exp-btn">🎁 发放经验</button>' : ''}
          </div>` : ''}

        <article class="prose ${plainPost ? 'prose-plain ' : ''}${fontClass(post.font_style)}" id="peek-prose">
          ${plainPost ? renderPlainTextHtml(post.content) : renderMarkdownHtml(post.content)}
        </article>

        ${imgs.length ? `
          <div class="drawer-gallery">
            ${imgs.map((src, i) => `
              <button type="button" class="drawer-gallery-item" data-peek-img="${i}">
                <img src="${esc(src)}" alt="附图 ${i + 1}" loading="lazy" />
              </button>`).join('')}
          </div>` : ''}

        <div style="display:flex;align-items:center;justify-content:space-between;margin-top:20px;padding:12px 14px;border-radius:10px;background:var(--paper);border:1px solid var(--hairline)">
          <button type="button" class="like-btn ${post.liked ? 'is-liked' : ''}" data-like-post="${post.id}" id="peek-like-btn">
            <span>▲</span><span>${post.liked ? '已赞' : '赞'}</span>
            <span class="tabular">${formatCompact(post.like_count)}</span>
          </button>
          <span style="font-size:12.5px;color:var(--ink-muted)">共 ${comments.length} 条评论</span>
        </div>

        <section class="comments-section">
          <div class="comments-head">
            <h3 class="serif" style="margin:0;font-size:17px">评论与批注 (${comments.length})</h3>
          </div>

          <div class="comment-composer" id="peek-comment-composer">
            <div id="reply-quote-banner" class="hidden" style="display:flex;align-items:center;justify-content:space-between;gap:8px;padding:6px 10px;margin-bottom:8px;border-radius:6px;background:var(--parchment);font-size:12px">
              <span id="reply-quote-text" style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap"></span>
              <button type="button" class="btn btn-xs btn-ghost" id="reply-quote-clear">✕</button>
            </div>
            <textarea class="textarea" id="comment-input" rows="3" placeholder="${state.user ? '写下你的评论…（支持 Markdown，可点击 @提及 好友，Ctrl+Enter 发送）' : '登录后发表你的观点与批注…'}"></textarea>
            <div class="mention-chips hidden" id="comment-mention-chips"></div>
            <div class="mention-popover hidden" id="comment-mention-popover">
              <input class="input" id="comment-mention-search" type="text" placeholder="输入昵称或编号搜索用户…" style="margin-bottom:6px" />
              <div id="comment-mention-list" style="max-height:170px;overflow-y:auto;font-size:12.5px;color:var(--ink-muted)">输入关键字检索成员…</div>
            </div>
            <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;margin-top:9px;flex-wrap:wrap">
              <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap">
                <button type="button" class="btn btn-xs" id="comment-mention-toggle">＋ @提及</button>
                <button type="button" class="btn btn-xs" id="comment-sticker-toggle">😊 表情包</button>
              </div>
              <button type="button" class="btn btn-sm btn-primary" id="comment-submit-btn">发布评论</button>
            </div>
            <div id="comment-sticker-slot"></div>
          </div>

          <div style="margin-top:14px">
            ${!roots.length ? `<div class="empty-state" style="padding:26px">还没有评论，来抢第一个沙发吧</div>` : roots.map((r, idx) => {
              const children = (childMap.get(r.id) || []).slice().sort((a, b) => Number(a.id) - Number(b.id));
              return renderCommentItemHtml(r, author.id, `#${idx + 1} 楼`, false) + (children.length ? `
                <div class="comment-sublist">
                  ${children.map((ch) => renderCommentItemHtml(ch, author.id, '楼中楼', true)).join('')}
                </div>` : '');
            }).join('')}
          </div>
        </section>`;

      if (!plainPost) enhanceProse($('#peek-prose', bodyEl));
      else decorateStickerImages($('#peek-prose', bodyEl));
      $$('.comment-prose', bodyEl).forEach(enhanceProse);

      // Bind drawer interactions
      $$('[data-drawer-user]', bodyEl).forEach((b) => {
        b.addEventListener('click', () => {
          const code = b.dataset.drawerUser;
          if (code) { closePeekDrawer({ restoreUrl: false }); openUserSpace(code, 'moments'); }
        });
      });

      $$('[data-peek-img]', bodyEl).forEach((b) => {
        b.addEventListener('click', () => openLightbox(imgs, Number(b.dataset.peekImg) || 0));
      });

      const likeBtn = $('#peek-like-btn', bodyEl);
      if (likeBtn) likeBtn.addEventListener('click', (e) => handleToggleLike(post.id, likeBtn, e));

      // Author / Admin actions
      const editBtn = $('#peek-edit-btn', bodyEl);
      if (editBtn) editBtn.addEventListener('click', () => openPostComposer(post));

      const pinBtn = $('#peek-pin-btn', bodyEl);
      if (pinBtn) pinBtn.addEventListener('click', async () => {
        try {
          await api.post(`/api/posts/${post.id}/pin`, {});
          showToast(post.is_pinned ? '已取消置顶' : '已设为置顶');
          await Promise.all([openPeekDrawer(post.id), fetchPosts(true)]);
        } catch (err) { showToast(err.message, true); }
      });

      const essBtn = $('#peek-essence-btn', bodyEl);
      if (essBtn) essBtn.addEventListener('click', async () => {
        try {
          await api.post(`/api/posts/${post.id}/essence`, {});
          showToast(post.is_essence ? '已取消精华' : '已设为精华');
          await Promise.all([openPeekDrawer(post.id), fetchPosts(true)]);
        } catch (err) { showToast(err.message, true); }
      });

      const grantBtn = $('#peek-grant-exp-btn', bodyEl);
      if (grantBtn) grantBtn.addEventListener('click', () => openGrantExpModal(post, grantBtn));
      const delBtn = $('#peek-del-btn', bodyEl);
      if (delBtn) delBtn.addEventListener('click', () => {
        openModal({
          title: '确认删除帖子',
          bodyHtml: `<p style="margin:0;color:var(--ink-soft)">确定要删除「<strong>${esc(post.title)}</strong>」吗？删除后将无法恢复。</p>`,
          footHtml: `<button type="button" class="btn btn-sm" id="del-cancel">取消</button><button type="button" class="btn btn-sm btn-vermilion" id="del-confirm">确认删除</button>`,
          onMount: (mRoot) => {
            $('#del-cancel', mRoot).addEventListener('click', closeModal);
            $('#del-confirm', mRoot).addEventListener('click', async () => {
              try {
                await api.del(`/api/posts/${post.id}`);
                closeModal();
                closePeekDrawer();
                showToast('帖子已删除');
                await fetchPosts(true);
              } catch (err) { showToast(err.message, true); }
            });
          }
        });
      });

      // Comment reply / delete / @mention
      let quoteCommentId = null;
      const mentionUsers = new Map(); // id -> user
      const cInput = $('#comment-input', bodyEl);
      const qBanner = $('#reply-quote-banner', bodyEl);
      const qText = $('#reply-quote-text', bodyEl);
      const qClear = $('#reply-quote-clear', bodyEl);
      const mPop = $('#comment-mention-popover', bodyEl);
      const mSearch = $('#comment-mention-search', bodyEl);
      const mList = $('#comment-mention-list', bodyEl);
      const mChips = $('#comment-mention-chips', bodyEl);

      const renderMentionChips = () => {
        if (!mentionUsers.size) { mChips.classList.add('hidden'); mChips.innerHTML = ''; return; }
        mChips.classList.remove('hidden');
        mChips.innerHTML = Array.from(mentionUsers.values()).map((u) => `
          <span class="mention-chip">@${esc(u.nickname || u.username)} <button type="button" data-rm-mention="${u.id}">×</button></span>`).join('');
        $$('[data-rm-mention]', mChips).forEach((b) => {
          b.addEventListener('click', () => { mentionUsers.delete(Number(b.dataset.rmMention)); renderMentionChips(); });
        });
      };

      $$('[data-reply-comment]', bodyEl).forEach((btn) => {
        btn.addEventListener('click', () => {
          if (!state.user) { openAuthModal('login'); return; }
          const cid = Number(btn.dataset.replyComment);
          const target = comments.find((c) => Number(c.id) === cid);
          if (!target) return;
          quoteCommentId = cid;
          const who = (target.author && (target.author.nickname || target.author.username)) || '用户';
          qText.textContent = `回复 @${who}：${String(target.content || '').slice(0, 60)}`;
          qBanner.classList.remove('hidden');
          $('#peek-comment-composer', bodyEl).scrollIntoView({ behavior: 'smooth', block: 'center' });
          cInput.focus();
        });
      });

      qClear.addEventListener('click', () => {
        quoteCommentId = null;
        qBanner.classList.add('hidden');
      });

      $$('[data-del-comment]', bodyEl).forEach((btn) => {
        btn.addEventListener('click', async () => {
          const cid = Number(btn.dataset.delComment);
          try {
            await api.del(`/api/posts/${post.id}/comments/${cid}`);
            showToast('评论已删除');
            await openPeekDrawer(post.id);
          } catch (err) { showToast(err.message, true); }
        });
      });

      let mTimer = null;
      $('#comment-mention-toggle', bodyEl).addEventListener('click', () => {
        if (!state.user) { openAuthModal('login'); return; }
        mPop.classList.toggle('hidden');
        if (!mPop.classList.contains('hidden')) mSearch.focus();
      });

      const commentStickerSlot = $('#comment-sticker-slot', bodyEl);
      const commentStickerBtn = $('#comment-sticker-toggle', bodyEl);
      if (commentStickerSlot && commentStickerBtn) {
        const commentStickerPop = createStickerPopover({
          isLoggedIn: () => Boolean(state.user),
          onRequireLogin: () => openAuthModal('login'),
          onPickSticker: (_st, token) => {
            const sep = cInput.value && !cInput.value.endsWith(' ') && !cInput.value.endsWith('\n') ? ' ' : '';
            insertAtCursor(cInput, `${sep}${token} `);
            commentStickerPop.close();
          },
          onPickEmoji: (emoji) => {
            insertAtCursor(cInput, emoji);
          }
        });
        commentStickerSlot.appendChild(commentStickerPop.element);
        commentStickerBtn.addEventListener('click', () => commentStickerPop.toggle());
      }

      mSearch.addEventListener('input', () => {
        clearTimeout(mTimer);
        const kw = mSearch.value.trim();
        if (!kw) { mList.innerHTML = '输入关键字检索成员…'; return; }
        mTimer = setTimeout(async () => {
          try {
            const res = await api.get(`/api/users/search?q=${encodeURIComponent(kw)}`);
            const users = (res && res.users) || [];
            if (!users.length) { mList.innerHTML = '没有找到匹配的成员'; return; }
            mList.innerHTML = users.slice(0, 8).map((u) => `
              <button type="button" class="mention-candidate" data-pick-uid="${u.id}">
                <span style="display:flex;align-items:center;gap:8px;min-width:0">
                  ${avatarHtml(u, 22)}
                  <strong style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${esc(u.nickname || u.username)}</strong>
                </span>
                <span class="mono" style="font-size:11px;color:var(--ink-muted)">${esc(u.code)}</span>
              </button>`).join('');
            $$('[data-pick-uid]', mList).forEach((b) => {
              b.addEventListener('click', () => {
                const picked = users.find((x) => Number(x.id) === Number(b.dataset.pickUid));
                if (picked) {
                  mentionUsers.set(Number(picked.id), picked);
                  renderMentionChips();
                  cInput.value += (cInput.value && !cInput.value.endsWith(' ') ? ' ' : '') + `@${picked.nickname || picked.username} `;
                  mPop.classList.add('hidden');
                  cInput.focus();
                }
              });
            });
          } catch (err) { mList.textContent = err.message; }
        }, 250);
      });

      const submitComment = async () => {
        if (!state.user) { openAuthModal('login'); return; }
        const content = cInput.value.trim();
        if (!content) { showToast('请输入评论内容', true); return; }
        const btn = $('#comment-submit-btn', bodyEl);
        btn.disabled = true;
        btn.textContent = '发送中…';
        try {
          const payload = { content, mentions: Array.from(mentionUsers.keys()) };
          if (quoteCommentId) payload.quote_comment_id = quoteCommentId;
          const res = await api.post(`/api/posts/${post.id}/comments`, payload);
          if (res && res.moderation && res.moderation.pending) {
            cInput.value = '';
            btn.disabled = false;
            btn.textContent = '发布评论';
            quoteCommentId = null;
            qBanner.classList.add('hidden');
            mentionUsers.clear();
            renderMentionChips();
            mPop.classList.add('hidden');
            loadUnreadCounts({ silent: true });
            openModerationBlockedModal({
              targetType: 'comment',
              title: post.title,
              excerpt: content.slice(0, 60),
              reason: res.moderation.reason
            });
            return;
          }
          if (res && res.exp && res.exp.awarded > 0) {
            spawnExpFloat(btn, res.exp);
            loadSummary();
          }
          showToast('评论发表成功');
          const feedPost = state.posts.find((p) => Number(p.id) === Number(post.id));
          if (feedPost) {
            feedPost.comment_count = (Number(feedPost.comment_count) || 0) + 1;
            if (state.view === 'feed') renderFeedCardsOnly();
          }
          await openPeekDrawer(post.id);
        } catch (err) {
          showToast(err.message || '评论失败', true);
          btn.disabled = false;
          btn.textContent = '发布评论';
        }
      };

      $('#comment-submit-btn', bodyEl).addEventListener('click', submitComment);
      cInput.addEventListener('keydown', (e) => {
        if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') { e.preventDefault(); submitComment(); }
      });
    }


    function openPostComposer(editPost = null) {
      if (!state.user) { openAuthModal('login'); return; }
      const isEdit = Boolean(editPost);
      const allBoards = allVisibleBoards();
      const joinedSet = new Set((state.boards.joinedIds || []).map(Number));
      const manageableSet = new Set((state.boards.manageableIds || []).map(Number));
      const isAdminRole = state.user.role === 'admin' || state.user.role === 'developer';

      const canPostBoard = (b) => {
        if (b.name === '精华') return isAdminRole;
        if (b.name === '更新日志') return state.user.role === 'developer';
        if (b.board_type === 'custom') {
          return isAdminRole || joinedSet.has(Number(b.id)) || Number(b.creator_id) === Number(state.user.id) || manageableSet.has(Number(b.id));
        }
        return true;
      };

      const boardOptions = [];
      for (const b of allBoards) {
        if (canPostBoard(b)) {
          boardOptions.push({ b, disabled: false });
        } else if (DISABLED_VISIBLE_BOARD_NAMES.includes(String(b.name || '').trim())) {
          boardOptions.push({ b, disabled: true });
        }
      }
      const postableBoards = boardOptions.filter((o) => !o.disabled).map((o) => o.b);
      if (!isEdit && !postableBoards.length) {
        showToast('当前没有可发帖的版块（可先前往版块页加入自建吧）', true);
        return;
      }

      const defaultBoardId = state.activeBoardId && postableBoards.some((b) => Number(b.id) === Number(state.activeBoardId))
        ? Number(state.activeBoardId)
        : (postableBoards[0] ? Number(postableBoards[0].id) : '');

      const unlockedFont = state.user.special_font_style || '';
      const serverFont = isEdit ? String(editPost.font_style || '') : '';
      const serverDisableMd = isEdit ? Boolean(editPost.disable_markdown) : false;
      const serverImages = isEdit && Array.isArray(editPost.images) ? [...editPost.images] : [];

      const draftKey = postDraftKey({
        userId: state.user && state.user.id,
        editPostId: isEdit ? editPost.id : null
      });
      const baseline = isEdit ? {
        title: String(editPost.title || ''),
        content: String(editPost.content || ''),
        disableMarkdown: serverDisableMd,
        fontStyle: serverFont,
        images: serverImages.slice()
      } : null;

      const savedDraft = loadDraft(draftKey);
      const restoredDraft = savedDraft && isDraftDirty(savedDraft, baseline) ? savedDraft : null;
      const initBoardId = (!isEdit && restoredDraft && restoredDraft.boardId
        && postableBoards.some((b) => Number(b.id) === Number(restoredDraft.boardId)))
        ? Number(restoredDraft.boardId)
        : defaultBoardId;
      const currentFont = restoredDraft ? String(restoredDraft.fontStyle || '') : serverFont;
      const fontChoice = unlockedFont || currentFont;
      const initDisableMd = restoredDraft ? Boolean(restoredDraft.disableMarkdown) : serverDisableMd;
      const initTitle = restoredDraft ? String(restoredDraft.title || '') : (isEdit ? String(editPost.title || '') : '');
      const initContent = restoredDraft ? String(restoredDraft.content || '') : (isEdit ? String(editPost.content || '') : '');

      const uploadedImages = restoredDraft && Array.isArray(restoredDraft.images)
        ? [...restoredDraft.images]
        : serverImages.slice();
      const mentionUsers = new Map();

      let readSnapshot = () => ({ title: '', content: '', boardId: null, disableMarkdown: false, fontStyle: '', images: [] });
      let draftTimer = null;
      let draftInterval = null;
      let submittedOk = false;
      let onBeforeUnload = null;

      openModal({
        title: isEdit ? `编辑帖子 #${editPost.id}` : '撰写新专栏文章',
        wide: true,
        beforeClose: async () => {
          if (submittedOk) return true;
          const snap = readSnapshot();
          if (!isDraftDirty(snap, baseline)) return true;
          saveDraft(draftKey, snap);
          return showV5Confirm({
            title: '确认离开编辑页？',
            message: '内容尚未发布，确认离开？（当前草稿已自动保存在本地，下次进入编辑页将自动恢复）',
            confirmText: '确认离开',
            cancelText: '继续编辑',
            danger: true
          });
        },
        onCleanup: () => {
          if (draftTimer) { clearTimeout(draftTimer); draftTimer = null; }
          if (draftInterval) { clearInterval(draftInterval); draftInterval = null; }
          if (onBeforeUnload) {
            window.removeEventListener('beforeunload', onBeforeUnload);
            onBeforeUnload = null;
          }
        },
        bodyHtml: `
          <div id="comp-err" class="form-error hidden"></div>
          ${restoredDraft ? `
            <div class="aif-draft-bar" id="comp-draft-banner">
              <span>📝 已自动恢复上次未发布的草稿（${esc(formatDraftClock(restoredDraft.updatedAt))} 保存）</span>
              <button type="button" class="btn btn-xs btn-ghost" id="comp-discard-draft">${isEdit ? '还原原文' : '清空草稿'}</button>
            </div>` : ''}
          ${!isEdit ? `
            <div class="form-row">
              <label class="form-label">发布版块</label>
              <select class="select" id="comp-board">
                ${boardOptions.map(({ b, disabled }) => disabled
                  ? `<option value="${b.id}" disabled>${esc(b.name)}（仅开发者可发）</option>`
                  : `<option value="${b.id}" ${Number(b.id) === initBoardId ? 'selected' : ''}>${esc(b.name)}${b.board_type === 'custom' ? '（自建吧）' : ''}</option>`
                ).join('')}
              </select>
            </div>` : ''}
          ${fontChoice ? `
            <div class="form-row">
              <label class="form-label">专属文章字体样式</label>
              <select class="select" id="comp-font-style">
                <option value="" ${!currentFont ? 'selected' : ''}>默认纸墨排版</option>
                <option value="${esc(unlockedFont || currentFont)}" ${currentFont ? 'selected' : ''}>${esc(FONT_STYLE_LABELS[unlockedFont || currentFont] || (unlockedFont || currentFont))}</option>
              </select>
            </div>` : ''}
          <div class="form-row">
            <label class="form-label">标题</label>
            <input class="input" id="comp-title" maxlength="120" placeholder="给文章起一个清晰的标题…" value="${esc(initTitle)}" />
          </div>
          <div class="form-row">
            <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap;margin-bottom:5px">
              <label class="form-label" id="comp-content-label" style="margin:0">${initDisableMd ? '正文（已禁用 Markdown，按纯文本原样保留缩进与换行）' : '正文（支持 Markdown / LaTeX 公式 / 代码块）'}</label>
              <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap">
                <label class="comp-md-toggle" title="勾选后不解析 Markdown、LaTeX 与缩进代码块，空格与换行原样展示">
                  <input type="checkbox" id="comp-disable-md" ${initDisableMd ? 'checked' : ''} />
                  <span>禁用 Markdown</span>
                </label>
                <div style="display:flex;gap:4px">
                  <button type="button" class="btn btn-xs btn-ink" id="comp-mode-write">编辑</button>
                  <button type="button" class="btn btn-xs" id="comp-mode-preview">实时预览</button>
                </div>
              </div>
            </div>
            <textarea class="textarea" id="comp-content" rows="8" placeholder="${initDisableMd ? '纯文本模式：不解析 Markdown / 公式 / 代码块，空格缩进与换行将原样保留…' : '在此输入正文…'}">${esc(initContent)}</textarea>
            <div class="prose ${initDisableMd ? 'prose-plain' : ''} hidden" id="comp-preview-box" style="min-height:190px;padding:12px;border-radius:8px;background:var(--paper);border:1px solid var(--hairline-strong)"></div>
          </div>

          <div class="form-row">
            <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap">
              <input type="file" id="comp-photo-input" accept="image/*" multiple class="hidden" />
              <button type="button" class="btn btn-sm" id="comp-add-photo">🖼 上传配图（最多 9 张，≤1MB）</button>
              <button type="button" class="btn btn-sm" id="comp-sticker-btn">😊 表情包</button>
              <button type="button" class="btn btn-sm" id="comp-mention-btn">＋ @提及成员</button>
            </div>
            <div id="comp-sticker-slot"></div>
            <div class="post-thumbs" id="comp-photo-list"></div>
            <div class="mention-chips hidden" id="comp-mention-chips"></div>
            <div class="mention-popover hidden" id="comp-mention-pop">
              <input class="input" id="comp-mention-q" placeholder="搜索昵称或编号…" style="margin-bottom:6px" />
              <div id="comp-mention-res" style="max-height:150px;overflow-y:auto;font-size:12.5px;color:var(--ink-muted)">输入关键字检索成员…</div>
            </div>
          </div>`,
        footHtml: `
          <span class="aif-draft-status" id="comp-draft-status">${restoredDraft ? `已恢复草稿 (${esc(formatDraftClock(restoredDraft.updatedAt))})` : '支持本地实时自动保存草稿'}</span>
          <button type="button" class="btn btn-sm" id="comp-cancel">取消</button>
          <button type="button" class="btn btn-sm btn-primary" id="comp-submit">${isEdit ? '保存修改' : '发布文章'}</button>`,
        onMount: (root) => {
          const errEl = $('#comp-err', root);
          const titleIn = $('#comp-title', root);
          const boardSelEl = $('#comp-board', root);
          const fontSelEl = $('#comp-font-style', root);
          const draftStatusEl = $('#comp-draft-status', root);
          const contentIn = $('#comp-content', root);
          const contentLabel = $('#comp-content-label', root);
          const disableMdIn = $('#comp-disable-md', root);
          const prevBox = $('#comp-preview-box', root);
          const wBtn = $('#comp-mode-write', root);
          const pBtn = $('#comp-mode-preview', root);

          readSnapshot = () => ({
            title: String(titleIn ? titleIn.value : ''),
            content: String(contentIn ? contentIn.value : ''),
            boardId: boardSelEl ? Number(boardSelEl.value) : null,
            disableMarkdown: Boolean(disableMdIn && disableMdIn.checked),
            fontStyle: fontSelEl ? String(fontSelEl.value || '') : '',
            images: uploadedImages.slice()
          });

          const flushDraftNow = () => {
            const snap = readSnapshot();
            if (!isDraftDirty(snap, baseline)) {
              clearDraft(draftKey);
              if (draftStatusEl) draftStatusEl.textContent = '支持本地实时自动保存草稿';
              return;
            }
            const saved = saveDraft(draftKey, snap);
            if (saved && draftStatusEl) {
              draftStatusEl.textContent = `✓ 已自动保存草稿 ${formatDraftClock(saved.updatedAt)}`;
            }
          };
          const scheduleDraftSave = () => {
            if (draftTimer) clearTimeout(draftTimer);
            draftTimer = setTimeout(flushDraftNow, 350);
          };

          draftInterval = setInterval(() => {
            if (!submittedOk && isDraftDirty(readSnapshot(), baseline)) flushDraftNow();
          }, 5000);
          if (draftInterval && typeof draftInterval.unref === 'function') draftInterval.unref();

          onBeforeUnload = (e) => {
            if (submittedOk) return;
            const snap = readSnapshot();
            if (!isDraftDirty(snap, baseline)) return;
            saveDraft(draftKey, snap);
            e.preventDefault();
            e.returnValue = '内容尚未发布，确认离开？';
          };
          window.addEventListener('beforeunload', onBeforeUnload);

          [titleIn, contentIn].forEach((inp) => {
            if (inp) inp.addEventListener('input', scheduleDraftSave);
          });
          [boardSelEl, fontSelEl].forEach((sel) => {
            if (sel) sel.addEventListener('change', scheduleDraftSave);
          });

          const discardBtn = $('#comp-discard-draft', root);
          if (discardBtn) {
            discardBtn.addEventListener('click', () => {
              clearDraft(draftKey);
              titleIn.value = isEdit ? String(editPost.title || '') : '';
              contentIn.value = isEdit ? String(editPost.content || '') : '';
              if (disableMdIn) disableMdIn.checked = serverDisableMd;
              if (fontSelEl) fontSelEl.value = serverFont;
              if (boardSelEl) boardSelEl.value = String(defaultBoardId);
              uploadedImages.splice(0, uploadedImages.length, ...serverImages);
              renderPhotos();
              syncMdModeUi();
              const banner = $('#comp-draft-banner', root);
              if (banner) banner.remove();
              if (draftStatusEl) draftStatusEl.textContent = isEdit ? '已还原为原帖内容' : '草稿已清空';
              showToast(isEdit ? '已还原原帖内容' : '已清空本地草稿');
            });
          }

          const compStickerSlot = $('#comp-sticker-slot', root);
          const compStickerBtn = $('#comp-sticker-btn', root);
          if (compStickerSlot && compStickerBtn) {
            const compStickerPop = createStickerPopover({
              isLoggedIn: () => Boolean(state.user),
              onRequireLogin: () => openAuthModal('login'),
              onPickSticker: (_st, token) => {
                const sep = contentIn.value && !contentIn.value.endsWith(' ') && !contentIn.value.endsWith('\n') ? ' ' : '';
                insertAtCursor(contentIn, `${sep}${token} `);
                compStickerPop.close();
                scheduleDraftSave();
              },
              onPickEmoji: (emoji) => {
                insertAtCursor(contentIn, emoji);
                scheduleDraftSave();
              }
            });
            compStickerSlot.appendChild(compStickerPop.element);
            compStickerBtn.addEventListener('click', () => compStickerPop.toggle());
          }

          const renderPreview = () => {
            const plain = Boolean(disableMdIn && disableMdIn.checked);
            prevBox.classList.toggle('prose-plain', plain);
            if (plain) {
              prevBox.innerHTML = renderPlainTextHtml(contentIn.value) || '<span style="color:var(--ink-muted)">（暂无内容）</span>';
            } else {
              prevBox.innerHTML = renderMarkdownHtml(contentIn.value) || '<span style="color:var(--ink-muted)">（暂无内容）</span>';
              enhanceProse(prevBox);
            }
          };

          const syncMdModeUi = () => {
            const plain = Boolean(disableMdIn && disableMdIn.checked);
            if (contentLabel) {
              contentLabel.textContent = plain
                ? '正文（已禁用 Markdown，按纯文本原样保留缩进与换行）'
                : '正文（支持 Markdown / LaTeX 公式 / 代码块）';
            }
            contentIn.placeholder = plain
              ? '纯文本模式：不解析 Markdown / 公式 / 代码块，空格缩进与换行将原样保留…'
              : '在此输入正文…';
            if (!prevBox.classList.contains('hidden')) renderPreview();
          };
          if (disableMdIn) disableMdIn.addEventListener('change', () => { syncMdModeUi(); scheduleDraftSave(); });

          wBtn.addEventListener('click', () => {
            wBtn.classList.add('btn-ink'); pBtn.classList.remove('btn-ink');
            contentIn.classList.remove('hidden'); prevBox.classList.add('hidden');
          });
          pBtn.addEventListener('click', () => {
            pBtn.classList.add('btn-ink'); wBtn.classList.remove('btn-ink');
            renderPreview();
            contentIn.classList.add('hidden'); prevBox.classList.remove('hidden');
          });

          const photoListEl = $('#comp-photo-list', root);
          const renderPhotos = () => {
            photoListEl.innerHTML = uploadedImages.map((url, idx) => `
              <div class="post-thumb-btn" style="position:relative">
                <img src="${esc(safeMediaUrl(url))}" alt="已上传图片" />
                <button type="button" data-rm-img="${idx}" style="position:absolute;top:3px;right:3px;width:20px;height:20px;border-radius:50%;border:0;background:rgba(15,39,68,0.78);color:#fff;font-size:11px">✕</button>
              </div>`).join('');
            $$('[data-rm-img]', photoListEl).forEach((b) => {
              b.addEventListener('click', () => { uploadedImages.splice(Number(b.dataset.rmImg), 1); renderPhotos(); scheduleDraftSave(); });
            });
          };
          renderPhotos();

          const photoIn = $('#comp-photo-input', root);
          $('#comp-add-photo', root).addEventListener('click', () => photoIn.click());
          photoIn.addEventListener('change', async () => {
            errEl.classList.add('hidden');
            const files = Array.from(photoIn.files || []);
            for (const rawFile of files) {
              if (uploadedImages.length >= 9) { showToast('最多只能上传 9 张图片', true); break; }
              try {
                const file = await compressImageIfNeeded(rawFile);
                const fd = new FormData();
                fd.append('file', file);
                const res = await api.upload('/api/upload/photo', fd);
                if (res && res.url) { uploadedImages.push(res.url); renderPhotos(); scheduleDraftSave(); }
              } catch (err) {
                errEl.textContent = err.message || '图片上传失败';
                errEl.classList.remove('hidden');
              }
            }
            photoIn.value = '';
          });

          // @Mentions
          const mPop = $('#comp-mention-pop', root);
          const mQ = $('#comp-mention-q', root);
          const mRes = $('#comp-mention-res', root);
          const mChips = $('#comp-mention-chips', root);
          const renderMentions = () => {
            if (!mentionUsers.size) { mChips.classList.add('hidden'); mChips.innerHTML = ''; return; }
            mChips.classList.remove('hidden');
            mChips.innerHTML = Array.from(mentionUsers.values()).map((u) => `
              <span class="mention-chip">@${esc(u.nickname || u.username)} <button type="button" data-rm-m="${u.id}">×</button></span>`).join('');
            $$('[data-rm-m]', mChips).forEach((b) => {
              b.addEventListener('click', () => { mentionUsers.delete(Number(b.dataset.rmM)); renderMentions(); });
            });
          };
          $('#comp-mention-btn', root).addEventListener('click', () => {
            mPop.classList.toggle('hidden');
            if (!mPop.classList.contains('hidden')) mQ.focus();
          });
          let mTimer = null;
          mQ.addEventListener('input', () => {
            clearTimeout(mTimer);
            const kw = mQ.value.trim();
            if (!kw) { mRes.innerHTML = '输入关键字检索成员…'; return; }
            mTimer = setTimeout(async () => {
              try {
                const res = await api.get(`/api/users/search?q=${encodeURIComponent(kw)}`);
                const users = (res && res.users) || [];
                mRes.innerHTML = users.length ? users.slice(0, 8).map((u) => `
                  <button type="button" class="mention-candidate" data-pick-m="${u.id}">
                    <span>${esc(u.nickname || u.username)}</span>
                    <span class="mono" style="font-size:11px;color:var(--ink-muted)">${esc(u.code)}</span>
                  </button>`).join('') : '无匹配用户';
                $$('[data-pick-m]', mRes).forEach((b) => {
                  b.addEventListener('click', () => {
                    const picked = users.find((x) => Number(x.id) === Number(b.dataset.pickM));
                    if (picked) {
                      mentionUsers.set(Number(picked.id), picked);
                      renderMentions();
                      contentIn.value += (contentIn.value && !contentIn.value.endsWith(' ') ? ' ' : '') + `@${picked.nickname || picked.username} `;
                      mPop.classList.add('hidden');
                    }
                  });
                });
              } catch (err) { mRes.textContent = err.message; }
            }, 250);
          });

          $('#comp-cancel', root).addEventListener('click', () => void requestCloseModal());
          $('#comp-submit', root).addEventListener('click', async () => {
            const title = $('#comp-title', root).value.trim();
            const disableMd = Boolean(disableMdIn && disableMdIn.checked);
            const rawContent = String(contentIn.value || '');
            const content = disableMd
              ? rawContent.replace(/\r\n/g, '\n').replace(/^(?:[ \t]*\n)+/, '').replace(/\s+$/, '')
              : rawContent.trim();
            if (!title) { errEl.textContent = '请填写标题'; errEl.classList.remove('hidden'); return; }
            if (!rawContent.trim() || !content.trim()) { errEl.textContent = '请填写正文'; errEl.classList.remove('hidden'); return; }
            const btn = $('#comp-submit', root);
            btn.disabled = true;
            btn.textContent = '提交中…';
            const fontSel = $('#comp-font-style', root);
            const selectedFont = fontSel ? fontSel.value : '';
            try {
              if (isEdit) {
                const payload = {
                  title, content, disable_markdown: disableMd, images: uploadedImages,
                  mentions: Array.from(mentionUsers.keys())
                };
                if (selectedFont) payload.font_style = selectedFont;
                else if (fontSel) payload.font_style = null;
                const res = await api.patch(`/api/posts/${editPost.id}`, payload);
                submittedOk = true;
                clearDraft(draftKey);
                closeModal({ force: true });
                if (res && res.moderation && res.moderation.pending) {
                  closePeekDrawer();
                  loadUnreadCounts({ silent: true });
                  openModerationBlockedModal({
                    targetType: 'post',
                    title,
                    reason: res.moderation.reason,
                    isEdit: true
                  });
                  await fetchPosts(true);
                } else {
                  showToast('帖子已更新');
                  await Promise.all([fetchPosts(true), openPeekDrawer(editPost.id)]);
                }
              } else {
                const boardSel = $('#comp-board', root);
                const boardId = boardSel ? Number(boardSel.value) : null;
                const payload = {
                  board_id: boardId, title, content, disable_markdown: disableMd, images: uploadedImages,
                  mentions: Array.from(mentionUsers.keys())
                };
                if (selectedFont) payload.font_style = selectedFont;
                const res = await api.post('/api/posts', payload);
                submittedOk = true;
                clearDraft(draftKey);
                closeModal({ force: true });
                if (res && res.exp && res.exp.awarded > 0) {
                  spawnExpFloat($('#top-compose-btn'), res.exp);
                  loadSummary();
                }
                if (res && res.moderation && res.moderation.pending) {
                  loadUnreadCounts({ silent: true });
                  openModerationBlockedModal({
                    targetType: 'post',
                    title,
                    reason: res.moderation.reason,
                    isEdit: false
                  });
                } else {
                  showToast('发布成功！');
                }
                await fetchPosts(true);
              }
            } catch (err) {
              errEl.textContent = err.message || '提交失败';
              errEl.classList.remove('hidden');
              btn.disabled = false;
              btn.textContent = isEdit ? '保存修改' : '发布文章';
            }
          });
        }
      });
    }

    function openCreateBoardModal() {
      if (!state.user) { openAuthModal('login'); return; }
      openModal({
        title: '创建自建吧',
        bodyHtml: `
          <div id="cb-err" class="form-error hidden"></div>
          <div class="form-row">
            <label class="form-label">版块名称（2~20 字）</label>
            <input class="input" id="cb-name" maxlength="20" placeholder="例如：算法竞赛研究社" />
          </div>
          <div class="form-row">
            <label class="form-label">版块简介（可选）</label>
            <textarea class="textarea" id="cb-desc" rows="3" maxlength="200" placeholder="说明版块主题与入吧规则…"></textarea>
          </div>
          <div class="form-hint">提示：普通成员最多可创建 1 个自建吧；提交后需开发者审核通过方可在广场公开可见。</div>`,
        footHtml: `<button type="button" class="btn btn-sm" id="cb-cancel">取消</button><button type="button" class="btn btn-sm btn-primary" id="cb-submit">提交创建</button>`,
        onMount: (root) => {
          $('#cb-cancel', root).addEventListener('click', closeModal);
          $('#cb-submit', root).addEventListener('click', async () => {
            const name = $('#cb-name', root).value.trim();
            const description = $('#cb-desc', root).value.trim();
            const errEl = $('#cb-err', root);
            if (name.length < 2) { errEl.textContent = '版块名称至少 2 个字'; errEl.classList.remove('hidden'); return; }
            const btn = $('#cb-submit', root);
            btn.disabled = true;
            try {
              await api.post('/api/boards', { name, description });
              closeModal();
              showToast('自建吧创建申请已提交！');
              await loadBoards();
              await refreshCurrentView();
            } catch (err) {
              errEl.textContent = err.message;
              errEl.classList.remove('hidden');
              btn.disabled = false;
            }
          });
        }
      });
    }

    /* ======================================================================
       VIEW 2: BOARDS DIRECTORY (版块)
       ====================================================================== */
    function renderBoardsView() {
      const main = $('#main-view');
      const { main: mainBoards, custom: customBoards, joinedIds, myPending, myJoinRequestIds, manageableIds } = state.boards;
      const joinedSet = new Set((joinedIds || []).map(Number));
      const pendingJoinSet = new Set((myJoinRequestIds || []).map(Number));
      const manageSet = new Set((manageableIds || []).map(Number));

      const tileHtml = (b) => {
        const isMain = b.board_type === 'main';
        const isJoined = joinedSet.has(Number(b.id));
        const isPendingJoin = pendingJoinSet.has(Number(b.id));
        const canApproveJoins = manageSet.has(Number(b.id)) || (state.user && Number(b.creator_id) === Number(state.user.id));

        let actionBtn = '';
        if (!isMain && state.user) {
          if (isJoined) actionBtn = `<button type="button" class="btn btn-xs" data-board-leave="${b.id}">退出版块</button>`;
          else if (isPendingJoin) actionBtn = `<button type="button" class="btn btn-xs btn-vermilion" data-board-cancel="${b.id}">撤回申请</button>`;
          else actionBtn = `<button type="button" class="btn btn-xs btn-primary" data-board-join="${b.id}">申请加入</button>`;
        }

        return `
          <article class="board-tile">
            <div>
              <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;margin-bottom:6px">
                <h3 class="serif" style="margin:0;font-size:18px">${esc(b.name)}</h3>
                <span class="stamp-tag stamp-board">${isMain ? '主吧' : '自建吧'}</span>
              </div>
              <p style="margin:0 0 10px;font-size:13px;color:var(--ink-soft)">${esc(b.description || '暂无简介')}</p>
              ${b.latest_post_title ? `<div style="font-size:12px;color:var(--ink-muted);overflow:hidden;text-overflow:ellipsis;white-space:nowrap">最新：${esc(b.latest_post_title)}</div>` : ''}
            </div>
            <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;padding-top:10px;border-top:1px solid var(--hairline)">
              <span class="mono" style="font-size:11.5px;color:var(--ink-muted);display:inline-flex;align-items:center;gap:6px;flex-wrap:wrap">${b.member_count ?? 0} 成员 · ${b.post_count ?? 0} 帖${Number(b.new_post_count) > 0 ? `<span class="stamp-tag stamp-unread">+${formatBadgeCount(b.new_post_count)} 新帖</span>` : ''}</span>
              <div style="display:flex;gap:6px;flex-wrap:wrap">
                ${canApproveJoins ? `<button type="button" class="btn btn-xs" data-board-reqs="${b.id}">审批申请</button>` : ''}
                ${actionBtn}
                <button type="button" class="btn btn-xs btn-ink" data-enter-board="${b.id}">进入版块 →</button>
              </div>
            </div>
          </article>`;
      };

      main.innerHTML = `
        <section class="section-card">
          <div style="display:flex;align-items:center;justify-content:space-between;gap:12px;flex-wrap:wrap">
            <div>
              <h1 class="serif" style="margin:0;font-size:22px">版块索引与自建吧</h1>
              <p style="margin:4px 0 0;font-size:13.5px;color:var(--ink-soft)">浏览四大主吧、更新日志及社区成员创建的兴趣主题吧</p>
            </div>
            <button type="button" class="btn btn-primary" id="dir-create-board">＋ 创建自建吧</button>
          </div>
          ${myPending && myPending.length ? `
            <div style="margin-top:14px;padding:10px 14px;border-radius:9px;background:var(--parchment);border:1px solid var(--hairline);font-size:13px">
              <strong>待审核自建吧：</strong>${myPending.map((p) => `<span class="stamp-tag stamp-pinned">${esc(p.name)}（审核中）</span>`).join(' ')}
            </div>` : ''}
        </section>

        <h2 class="serif" style="font-size:17px;margin:0 0 10px">官方主吧</h2>
        <div class="board-grid" style="margin-bottom:22px">${mainBoards.map(tileHtml).join('')}</div>

        <h2 class="serif" style="font-size:17px;margin:0 0 10px">自建主题吧 (${customBoards.length})</h2>
        ${customBoards.length ? `<div class="board-grid">${customBoards.map(tileHtml).join('')}</div>` : `<div class="empty-state">暂无已通过审核的自建吧，点击右上角创建第一个吧！</div>`}`;

      $('#dir-create-board', main).addEventListener('click', openCreateBoardModal);
      $$('[data-enter-board]', main).forEach((b) => {
        b.addEventListener('click', () => {
          const bid = Number(b.dataset.enterBoard);
          markBoardReadLocally(bid);
          state.activeBoardId = bid;
          switchView('feed');
        });
      });
      $$('[data-board-join]', main).forEach((b) => {
        b.addEventListener('click', async () => {
          try {
            const res = await api.post(`/api/boards/${b.dataset.boardJoin}/join`, {});
            showToast(res.state === 'pending' ? '入吧申请已发送，请等待创建者审批' : '已加入该版块');
            await loadBoards();
            renderBoardsView();
          } catch (err) { showToast(err.message, true); }
        });
      });
      $$('[data-board-cancel]', main).forEach((b) => {
        b.addEventListener('click', async () => {
          try {
            await api.del(`/api/boards/${b.dataset.boardCancel}/join`);
            showToast('已撤回加入申请');
            await loadBoards();
            renderBoardsView();
          } catch (err) { showToast(err.message, true); }
        });
      });
      $$('[data-board-leave]', main).forEach((b) => {
        b.addEventListener('click', async () => {
          try {
            await api.post(`/api/boards/${b.dataset.boardLeave}/leave`, {});
            showToast('已退出该版块');
            await loadBoards();
            renderBoardsView();
          } catch (err) { showToast(err.message, true); }
        });
      });
      $$('[data-board-reqs]', main).forEach((b) => {
        b.addEventListener('click', () => openBoardJoinRequestsModal(Number(b.dataset.boardReqs)));
      });
    }

    async function openBoardJoinRequestsModal(boardId) {
      openModal({
        title: '入吧申请审批',
        bodyHtml: renderSkeletons(1),
        onMount: async (root) => {
          const slot = $('#modal-body-slot', root);
          try {
            const res = await api.get(`/api/boards/${boardId}/join-requests`);
            const items = (res && res.items) || [];
            if (!items.length) { slot.innerHTML = '<div class="empty-state">暂无待处理的入吧申请</div>'; return; }
            slot.innerHTML = items.map((req) => `
              <div class="user-card" style="margin-bottom:8px">
                <div style="display:flex;align-items:center;gap:10px;min-width:0">
                  ${avatarHtml(req.user, 32)}
                  <div style="min-width:0">
                    <div class="author-name">${esc((req.user && (req.user.nickname || req.user.username)) || '用户')}</div>
                    <div class="mono" style="font-size:11px;color:var(--ink-muted)">${esc(req.user && req.user.code)}</div>
                  </div>
                </div>
                <div style="display:flex;gap:6px">
                  <button type="button" class="btn btn-xs btn-emerald" data-jr-act="approve" data-jr-id="${req.id}">通过</button>
                  <button type="button" class="btn btn-xs btn-vermilion" data-jr-act="reject" data-jr-id="${req.id}">拒绝</button>
                </div>
              </div>`).join('');
            $$('[data-jr-act]', slot).forEach((btn) => {
              btn.addEventListener('click', async () => {
                try {
                  await api.post(`/api/boards/${boardId}/join-requests/${btn.dataset.jrId}`, { action: btn.dataset.jrAct });
                  showToast('已处理申请');
                  await loadBoards();
                  openBoardJoinRequestsModal(boardId);
                } catch (err) { showToast(err.message, true); }
              });
            });
          } catch (err) { slot.innerHTML = `<div class="form-error">${esc(err.message)}</div>`; }
        }
      });
    }


    function openUserSpace(code, tab = 'moments', { replace = false } = {}) {
      const targetCode = code || (state.user && state.user.code) || null;
      const isOwn = Boolean(state.user && targetCode && String(targetCode) === String(state.user.code));
      state.profileCode = targetCode;
      state.profileTab = tab || 'moments';
      switchView('space', { replace: Boolean(replace || isOwn) });
    }

    async function loadProfileAndRender() {
      const main = $('#main-view');
      const code = state.profileCode || (state.user && state.user.code);
      if (!code) {
        main.innerHTML = `
          <div class="empty-state">
            <div class="empty-state-title">个人空间与动态墙</div>
            <div style="margin-bottom:14px">登录后可查看个人主页、自定义迎宾词与九宫格空间动态。</div>
            <button type="button" class="btn btn-primary" id="space-login-btn">登录 / 注册</button>
          </div>`;
        $('#space-login-btn', main).addEventListener('click', () => openAuthModal('login'));
        return;
      }
      main.innerHTML = renderSkeletons(3);
      try {
        const data = await api.get(`/api/users/${encodeURIComponent(code)}`);
        state.profileData = data;
        state.profileMomentsPage = 1;
        state.profileMoments = [];
        state.profileMomentsTotal = 0;
        state.profilePosts = [];

        // Load active subtab data (+ moments count when opening directly on another tab)
        if (state.profileTab === 'moments' && state.user) {
          const m = await api.get(`/api/users/${encodeURIComponent(code)}/moments?page=1&pageSize=12`).catch(() => null);
          if (m) { state.profileMoments = m.items || []; state.profileMomentsTotal = m.total || 0; }
        } else if (state.profileTab === 'posts') {
          const [p, m] = await Promise.all([
            api.get(`/api/users/${encodeURIComponent(code)}/posts?page=1&pageSize=15`).catch(() => null),
            state.user ? api.get(`/api/users/${encodeURIComponent(code)}/moments?page=1&pageSize=1`).catch(() => null) : Promise.resolve(null)
          ]);
          if (p) state.profilePosts = p.items || [];
          if (m) state.profileMomentsTotal = m.total || 0;
        } else if (state.user) {
          const m = await api.get(`/api/users/${encodeURIComponent(code)}/moments?page=1&pageSize=1`).catch(() => null);
          if (m) state.profileMomentsTotal = m.total || 0;
        }
        syncBrowserUrl(true);
          renderSpaceView();
      } catch (err) {
        main.innerHTML = `<div class="empty-state"><div class="empty-state-title">主页加载失败</div><div>${esc(err.message)}</div></div>`;
      }
    }

    function renderSpaceView() {
      const main = $('#main-view');
      const d = state.profileData;
      if (!d || !d.user) return;
      const u = d.user;
      const stats = d.stats || {};
      const isSelf = Boolean(stats.isSelf || (state.user && Number(state.user.id) === Number(u.id)));
      const bgSafe = safeMediaUrl(u.bg_image_url);
      const name = u.nickname || u.username;

      main.innerHTML = `
        <section class="profile-hero">
          <div class="profile-banner" style="${bgSafe ? `background-image:url('${esc(bgSafe)}')` : ''}">
            ${state.user && !isSelf ? `
              <button type="button" class="btn btn-sm" id="back-my-space" style="position:absolute;top:14px;left:16px;z-index:2">← 返回我的空间</button>` : ''}
          </div>
          <div class="profile-head-body">
            <div class="profile-top-row">
              <div class="profile-avatar-ring">${avatarHtml(u, 76)}</div>
              <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;padding-top:10px">
                ${isSelf ? `
                  <button type="button" class="btn btn-sm" id="prof-edit-btn">⚙ 编辑资料</button>
                ` : `
                  <button type="button" class="btn btn-sm ${stats.isFollowing ? '' : 'btn-primary'}" id="prof-follow-btn">
                    ${stats.isFriend ? '✓ 互关好友' : (stats.isFollowing ? '已关注' : '＋ 关注')}
                  </button>
                  <button type="button" class="btn btn-sm" id="prof-dm-btn">💌 发私信</button>
                `}
              </div>
            </div>

            <div class="profile-name-block">
              <h1 class="profile-display-name">${esc(name)}</h1>
              ${condensedBadgesHtml(u)}
              <span class="stamp-tag stamp-board mono">${esc(u.code || '')}</span>
            </div>

            ${u.welcome_text ? `
              <blockquote class="welcome-plaque" aria-label="迎宾词">“${esc(u.welcome_text)}”</blockquote>` : ''}

            ${u.bio ? `<p class="profile-bio">${esc(u.bio)}</p>` : `<p class="profile-bio" style="color:var(--ink-muted)">暂未填写个人简介。</p>`}

            <div class="profile-stat-strip">
              <button type="button" class="profile-stat-pill" data-prof-tab="posts"><strong>${stats.postCount ?? 0}</strong> 帖子</button>
              <button type="button" class="profile-stat-pill" data-prof-tab="moments"><strong>${state.profileMomentsTotal || 0}</strong> 空间动态</button>
              <button type="button" class="profile-stat-pill" data-prof-tab="${isSelf ? 'relations' : 'moments'}"><strong>${stats.followingCount ?? 0}</strong> 关注</button>
              <button type="button" class="profile-stat-pill" data-prof-tab="${isSelf ? 'relations' : 'moments'}"><strong>${stats.followerCount ?? 0}</strong> 粉丝</button>
            </div>
          </div>
        </section>

        <div class="subtabs">
          <button type="button" class="subtab-btn ${state.profileTab === 'moments' ? 'is-active' : ''}" data-prof-tab="moments">✨ 空间动态 (Moments)</button>
          <button type="button" class="subtab-btn ${state.profileTab === 'posts' ? 'is-active' : ''}" data-prof-tab="posts">📰 帖子专栏 (${stats.postCount ?? 0})</button>
          ${isSelf ? `<button type="button" class="subtab-btn ${state.profileTab === 'relations' ? 'is-active' : ''}" data-prof-tab="relations">👥 关注与粉丝</button>` : ''}
          ${isSelf ? `<button type="button" class="subtab-btn ${state.profileTab === 'settings' ? 'is-active' : ''}" data-prof-tab="settings">⚙ 编辑资料</button>` : ''}
        </div>

        <div id="profile-tab-slot"></div>`;

      const backMine = $('#back-my-space', main);
      if (backMine) backMine.addEventListener('click', () => openUserSpace(state.user.code, 'moments'));
      const editBtn = $('#prof-edit-btn', main);
      if (editBtn) editBtn.addEventListener('click', () => { state.profileTab = 'settings'; renderSpaceView(); });

      const followBtn = $('#prof-follow-btn', main);
      if (followBtn) followBtn.addEventListener('click', async () => {
        if (!state.user) { openAuthModal('login'); return; }
        followBtn.disabled = true;
        try {
          const res = stats.isFollowing
            ? await api.del(`/api/users/${encodeURIComponent(u.code)}/follow`)
            : await api.post(`/api/users/${encodeURIComponent(u.code)}/follow`, {});
          stats.isFollowing = Boolean(res.following);
          stats.isFriend = Boolean(res.isFriend);
          stats.followerCount = Math.max(0, (Number(stats.followerCount) || 0) + (stats.isFollowing ? 1 : -1));
          showToast(stats.isFriend ? '互相关注成功，已成为好友' : (stats.isFollowing ? '已关注' : '已取消关注'));
          loadSummary();
          renderSpaceView();
        } catch (err) { followBtn.disabled = false; showToast(err.message, true); }
      });

      const dmBtn = $('#prof-dm-btn', main);
      if (dmBtn) dmBtn.addEventListener('click', () => {
        if (!state.user) { openAuthModal('login'); return; }
        state.msgTab = 'dm';
        state.activeDmCode = u.code;
        switchView('messages');
      });

      $$('[data-prof-tab]', main).forEach((b) => {
        b.addEventListener('click', async () => {
          state.profileTab = b.dataset.profTab;
          if (state.profileTab === 'moments' && state.user && !state.profileMoments.length) {
            const m = await api.get(`/api/users/${encodeURIComponent(u.code)}/moments?page=1&pageSize=12`).catch(() => null);
            if (m) { state.profileMoments = m.items || []; state.profileMomentsTotal = m.total || 0; }
          } else if (state.profileTab === 'posts' && !state.profilePosts.length) {
            const p = await api.get(`/api/users/${encodeURIComponent(u.code)}/posts?page=1&pageSize=15`).catch(() => null);
            if (p) state.profilePosts = p.items || [];
          }
          renderSpaceView();
        });
      });

      renderProfileTabBody(u, isSelf);
    }


    function renderProfileTabBody(u, isSelf) {
      const slot = $('#profile-tab-slot');
      if (!slot) return;

      if (state.profileTab === 'moments') {
        if (!state.user) {
          slot.innerHTML = `
            <div class="empty-state">
              <div class="empty-state-title">登录后可查看空间动态</div>
              <div style="margin-bottom:14px">空间动态仅对站内登录成员开放。</div>
              <button type="button" class="btn btn-primary" id="mom-login-btn">登录查看</button>
            </div>`;
          $('#mom-login-btn', slot).addEventListener('click', () => openAuthModal('login'));
          return;
        }

        const composerHtml = isSelf ? `
          <div class="moment-composer-card">
            <div class="serif" style="font-size:16px;font-weight:700;margin-bottom:8px">发布空间动态</div>
            <textarea class="textarea" id="mom-text" rows="3" placeholder="记录此刻的想法、日常碎片、九宫格照片或 60s 内短视频…"></textarea>
            <div class="post-thumbs" id="mom-upload-thumbs"></div>
            <div id="mom-video-preview" class="hidden"></div>
            <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;margin-top:10px;flex-wrap:wrap">
              <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap">
                <input type="file" id="mom-file-in" accept="image/*" multiple class="hidden" />
                <button type="button" class="btn btn-sm" id="mom-add-photo">🖼 添加照片（最多9张）</button>
                <input type="file" id="mom-video-in" accept="video/*" class="hidden" />
                <button type="button" class="btn btn-sm" id="mom-add-video">🎬 短视频（≤60s）</button>
                <span class="form-hint" id="mom-hint" style="margin:0">照片 ≤1MB · 视频 ≤100MB</span>
              </div>
              <button type="button" class="btn btn-sm btn-primary" id="mom-submit-btn">发布动态</button>
            </div>
          </div>` : '';

        const listHtml = !state.profileMoments.length
          ? `<div class="empty-state"><div class="empty-state-title">${isSelf ? '还没有发布空间动态' : 'TA 还没有发布空间动态'}</div></div>`
          : state.profileMoments.map((m) => {
              const photos = (Array.isArray(m.photos) ? m.photos : []).map(safeMediaUrl).filter(Boolean);
              const gridCls = photos.length === 1 ? 'is-single' : (photos.length === 2 || photos.length === 4 ? 'is-two' : '');
              const vUrl = safeMediaUrl(m.video_url);
              return `
                <article class="moment-card" data-moment-id="${m.id}">
                  <div style="display:flex;align-items:center;justify-content:space-between;flex-wrap:wrap;gap:6px;margin-bottom:8px">
                    <div style="display:flex;align-items:center;flex-wrap:wrap;gap:6px 8px;row-gap:5px;min-width:0">
                      ${avatarHtml(u, 30)}
                      <strong class="author-name" style="font-size:13.5px" title="${esc(u.nickname || u.username)}">${esc(u.nickname || u.username)}</strong>
                      ${condensedBadgesHtml(u)}
                      <span style="font-size:12px;color:var(--ink-muted)">${esc(timeAgo(m.created_at))}</span>
                    </div>
                    ${m.canDelete ? `<button type="button" class="btn btn-xs btn-vermilion" data-del-moment="${m.id}">删除</button>` : ''}
                  </div>
                  ${m.text_content ? `<div style="white-space:pre-wrap;word-break:break-word;font-size:14.5px">${esc(m.text_content)}</div>` : ''}
                  ${photos.length ? `
                    <div class="moment-9grid ${gridCls}">
                      ${photos.map((src, i) => `
                        <button type="button" class="moment-photo-btn" data-mom-id="${m.id}" data-mom-idx="${i}">
                          <img src="${esc(src)}" alt="动态照片 ${i + 1}" loading="lazy" />
                        </button>`).join('')}
                    </div>` : ''}
                  ${vUrl ? `<div class="moment-video-wrap"><video class="moment-video" src="${esc(vUrl)}" controls></video></div>` : ''}
                </article>`;
            }).join('');

        const moreMomentsBtn = state.profileMomentsTotal > state.profileMoments.length
          ? `<button type="button" class="btn" id="mom-load-more" style="width:100%;margin-top:12px">加载更多动态（${state.profileMoments.length} / ${state.profileMomentsTotal}）</button>`
          : '';

        slot.innerHTML = composerHtml + listHtml + moreMomentsBtn;

        if (isSelf) {
          const uploadedPhotos = [];
          const videoState = { url: '', duration: 0 };
          const thumbsEl = $('#mom-upload-thumbs', slot);
          const videoPrevEl = $('#mom-video-preview', slot);
          const hintEl = $('#mom-hint', slot);

          const renderMomThumbs = () => {
            thumbsEl.innerHTML = uploadedPhotos.map((src, i) => `
              <div class="post-thumb-btn" style="position:relative">
                <img src="${esc(safeMediaUrl(src))}" alt="待发布照片" />
                <button type="button" data-rm-mp="${i}" style="position:absolute;top:3px;right:3px;width:20px;height:20px;border-radius:50%;border:0;background:rgba(15,39,68,0.75);color:#fff;font-size:11px">✕</button>
              </div>`).join('');
            $$('[data-rm-mp]', thumbsEl).forEach((b) => {
              b.addEventListener('click', () => { uploadedPhotos.splice(Number(b.dataset.rmMp), 1); renderMomThumbs(); });
            });
          };

          const renderVideoPrev = () => {
            if (!videoState.url) {
              videoPrevEl.innerHTML = '';
              videoPrevEl.classList.add('hidden');
              return;
            }
            videoPrevEl.classList.remove('hidden');
            videoPrevEl.innerHTML = `
              <div class="moment-video-wrap" style="position:relative">
                <video class="moment-video" src="${esc(safeMediaUrl(videoState.url))}" controls></video>
                <button type="button" class="btn btn-xs btn-vermilion" id="mom-rm-video" style="position:absolute;top:8px;right:8px">移除视频</button>
              </div>`;
            $('#mom-rm-video', videoPrevEl).addEventListener('click', () => {
              videoState.url = '';
              videoState.duration = 0;
              renderVideoPrev();
            });
          };

          const fIn = $('#mom-file-in', slot);
          $('#mom-add-photo', slot).addEventListener('click', () => fIn.click());
          fIn.addEventListener('change', async () => {
            for (const rawFile of Array.from(fIn.files || [])) {
              if (uploadedPhotos.length >= 9) { showToast('最多 9 张照片', true); break; }
              try {
                const file = await compressImageIfNeeded(rawFile);
                const fd = new FormData();
                fd.append('file', file);
                const res = await api.upload('/api/upload/photo', fd);
                if (res && res.url) { uploadedPhotos.push(res.url); renderMomThumbs(); }
              } catch (err) { showToast(err.message, true); }
            }
            fIn.value = '';
          });

          const vIn = $('#mom-video-in', slot);
          $('#mom-add-video', slot).addEventListener('click', () => vIn.click());
          vIn.addEventListener('change', async () => {
            const file = vIn.files && vIn.files[0];
            vIn.value = '';
            if (!file) return;
            if (file.size > 100 * 1024 * 1024) { showToast('视频大小不能超过 100MB', true); return; }
            try {
              if (hintEl) hintEl.textContent = '正在读取视频时长…';
              const duration = await probeVideoDuration(file);
              if (!duration) { showToast('无法读取视频时长，请换一个文件', true); return; }
              if (duration > 60) { showToast(`视频时长 ${Math.round(duration)} 秒，超过 60 秒限制`, true); return; }
              if (hintEl) hintEl.textContent = file.size > 20 * 1024 * 1024 ? '大视频上传较慢，请稍候…' : '正在上传视频…';
              const fd = new FormData();
              fd.append('file', file);
              fd.append('duration', String(Math.round(duration)));
              const res = await api.upload('/api/upload/video', fd);
              videoState.url = (res && res.url) || '';
              videoState.duration = Math.round(Number(res && res.duration) || duration);
              renderVideoPrev();
              if (hintEl) hintEl.textContent = `视频已上传（${videoState.duration} 秒）`;
            } catch (err) {
              if (hintEl) hintEl.textContent = '照片 ≤1MB · 视频 ≤100MB';
              showToast(err.message || '视频上传失败', true);
            }
          });

          $('#mom-submit-btn', slot).addEventListener('click', async () => {
            const text = $('#mom-text', slot).value.trim();
            if (!text && !uploadedPhotos.length && !videoState.url) { showToast('请填写文字或上传照片/视频', true); return; }
            const btn = $('#mom-submit-btn', slot);
            btn.disabled = true;
            try {
              const res = await api.post('/api/users/me/moments', {
                text_content: text,
                photos: uploadedPhotos,
                video_url: videoState.url || null,
                video_duration: videoState.duration || 0
              });
              if (res && res.moment) {
                state.profileMoments.unshift(res.moment);
                state.profileMomentsTotal += 1;
              }
              showToast('空间动态发布成功！');
              renderSpaceView();
            } catch (err) { btn.disabled = false; showToast(err.message, true); }
          });
        }
        $$('[data-mom-id]', slot).forEach((b) => {
          b.addEventListener('click', () => {
            const m = state.profileMoments.find((x) => Number(x.id) === Number(b.dataset.momId));
            if (m && m.photos) openLightbox(m.photos, Number(b.dataset.momIdx) || 0);
          });
        });
        $$('[data-del-moment]', slot).forEach((b) => {
          b.addEventListener('click', async () => {
            const mid = Number(b.dataset.delMoment);
            try {
              await api.del(`/api/users/me/moments/${mid}`);
              state.profileMoments = state.profileMoments.filter((x) => Number(x.id) !== mid);
              state.profileMomentsTotal = Math.max(0, state.profileMomentsTotal - 1);
              showToast('动态已删除');
              renderSpaceView();
            } catch (err) { showToast(err.message, true); }
          });
        });
        const moreMomBtn = $('#mom-load-more', slot);
        if (moreMomBtn) {
          moreMomBtn.addEventListener('click', async () => {
            moreMomBtn.disabled = true;
            moreMomBtn.textContent = '加载中…';
            try {
              const nextPage = state.profileMomentsPage + 1;
              const m = await api.get(`/api/users/${encodeURIComponent(u.code)}/moments?page=${nextPage}&pageSize=12`);
              state.profileMomentsPage = nextPage;
              state.profileMoments = state.profileMoments.concat((m && m.items) || []);
              if (m && typeof m.total === 'number') state.profileMomentsTotal = m.total;
              renderSpaceView();
            } catch (err) {
              moreMomBtn.disabled = false;
              showToast(err.message || '加载动态失败', true);
            }
          });
        }
      } else if (state.profileTab === 'posts') {
        if (!state.profilePosts.length) {
          slot.innerHTML = `<div class="empty-state"><div class="empty-state-title">暂无公开发表的帖子</div></div>`;
          return;
        }
        slot.innerHTML = `<div class="feed-list">${state.profilePosts.map((p, i) => renderPostCardHtml(p, i)).join('')}</div>`;
        $$('.post-card', slot).forEach((card) => {
          card.addEventListener('click', () => openPeekDrawer(Number(card.dataset.postId)));
        });
        $$('[data-open-user]', slot).forEach((b) => {
          b.addEventListener('click', (e) => {
            e.stopPropagation();
            if (b.dataset.openUser) openUserSpace(b.dataset.openUser, 'moments');
          });
        });
        $$('[data-like-post]', slot).forEach((b) => {
          b.addEventListener('click', (e) => { e.stopPropagation(); handleToggleLike(Number(b.dataset.likePost), b, e); });
        });
        $$('[data-thumb-post]', slot).forEach((b) => {
          b.addEventListener('click', (e) => {
            e.stopPropagation();
            const p = state.profilePosts.find((x) => Number(x.id) === Number(b.dataset.thumbPost));
            if (p && p.images) openLightbox(p.images, Number(b.dataset.thumbIdx) || 0);
          });
        });
      } else if (state.profileTab === 'relations' && isSelf) {
        slot.innerHTML = renderSkeletons(1);
        Promise.all([
          api.get('/api/users/me/following').catch(() => ({ users: [] })),
          api.get('/api/users/me/followers').catch(() => ({ users: [] }))
        ]).then(([fg, fr]) => {
          const following = (fg && fg.users) || [];
          const followers = (fr && fr.users) || [];
          slot.innerHTML = `
            <div class="section-card">
              <h3 class="serif" style="margin:0 0 12px;font-size:17px">我关注的 (${following.length})</h3>
              ${following.length ? `<div class="user-grid">${following.map((x) => userMiniCardHtml(x)).join('')}</div>` : '<div style="color:var(--ink-muted);font-size:13px">暂未关注任何人</div>'}
            </div>
            <div class="section-card">
              <h3 class="serif" style="margin:0 0 12px;font-size:17px">关注我的粉丝 (${followers.length})</h3>
              ${followers.length ? `<div class="user-grid">${followers.map((x) => userMiniCardHtml(x)).join('')}</div>` : '<div style="color:var(--ink-muted);font-size:13px">暂无粉丝</div>'}
            </div>`;
          $$('[data-visit-code]', slot).forEach((b) => b.addEventListener('click', () => openUserSpace(b.dataset.visitCode, 'moments')));
        });
      } else if (state.profileTab === 'settings' && isSelf) {
        const directNick = u.role === 'developer' || u.role === 'admin';
        const nickLocked = Boolean(u.nickname_locked);
        const curSfVisual = buildSpeechFrameVisual(u.speech_frame);
        const curSfPreset = curSfVisual.active && u.speech_frame && u.speech_frame.preset && u.speech_frame.preset !== 'none'
          ? (SPEECH_FRAME_PRESETS.find((p) => p.id === u.speech_frame.preset)?.name || '自定义方案')
          : (curSfVisual.active ? '完全自定义背板' : '系统默认素笺');
        slot.innerHTML = `
          <div class="section-card">
            <h3 class="serif" style="margin:0 0 14px;font-size:18px">编辑个人资料与空间展示</h3>
            <div class="form-row">
              <label class="form-label">头像上传（支持方框裁剪 · ≤1MB）</label>
              <div style="display:flex;align-items:center;gap:10px;flex-wrap:wrap">
                ${avatarHtml(u, 48)}
                <input type="file" id="set-avatar-in" accept="image/*" class="hidden" />
                <button type="button" class="btn btn-sm" id="set-avatar-btn">选择并裁剪头像</button>
                ${u.avatar_url ? '<button type="button" class="btn btn-sm btn-ghost" id="set-avatar-reset">恢复默认头像</button>' : ''}
              </div>
            </div>
            <div class="form-row">
              <label class="form-label">主页迎宾词（将完整展示在主页名片中）</label>
              <input class="input" id="set-welcome" maxlength="200" value="${esc(u.welcome_text || '')}" placeholder="写给每一位来访者的问候语…" />
            </div>
            <div class="form-row">
              <label class="form-label">个人简介</label>
              <textarea class="textarea" id="set-bio" rows="3" maxlength="500">${esc(u.bio || '')}</textarea>
            </div>
            <div class="form-row">
              <label class="form-label">空间背景图 URL 或本地上传</label>
              <div style="display:flex;gap:8px;flex-wrap:wrap">
                <input class="input" id="set-bg" value="${esc(u.bg_image_url || '')}" placeholder="/api/media/... 或 https://..." style="flex:1;min-width:200px" />
                <input type="file" id="set-bg-file" accept="image/*" class="hidden" />
                <button type="button" class="btn btn-sm" id="set-bg-upload">上传背景图</button>
                ${u.bg_image_url ? '<button type="button" class="btn btn-sm btn-ghost" id="set-bg-reset">恢复默认</button>' : ''}
              </div>
            </div>
            ${u.custom_title ? `
              <div class="form-row">
                <label style="display:inline-flex;align-items:center;gap:8px;cursor:pointer;font-size:13.5px">
                  <input type="checkbox" id="set-wear-title" ${u.wear_custom_title !== false ? 'checked' : ''} />
                  <span>佩戴专属头衔「${esc(u.custom_title)}」</span>
                </label>
              </div>` : ''}
            <button type="button" class="btn btn-primary" id="set-save-btn">保存资料修改</button>
          </div>

          <div class="section-card" id="set-speech-frame-card">
            <div class="sf-settings-head">
              <div>
                <h3 class="serif" style="margin:0 0 6px;font-size:18px">🎨 发言背板装扮</h3>
                <p style="margin:0;font-size:13px;color:var(--ink-soft)">
                  仅装饰你的帖子卡片与评论楼层背板（不影响系统已有文字区排版）；支持预制图案、上传图片定位、自由绘制画板及多屏幕比例预览。
                </p>
              </div>
              <span class="stamp-tag ${curSfVisual.active ? 'stamp-essence' : 'stamp-board'}">${esc(curSfPreset)}</span>
            </div>
            <div class="sf-settings-preview-wrap">
              <div class="post-card sf-settings-mini-card ${curSfVisual.active ? 'has-speech-frame' : ''}"${curSfVisual.active ? ` style="${curSfVisual.cardStyle}"` : ''}>
                ${curSfVisual.backdropHtml}
                <div class="post-card-top">
                  <div class="post-author-row">
                    <span class="author-link">${avatarHtml(u, 26)}<span class="author-name">${esc(u.nickname || u.username)}</span></span>
                    ${condensedBadgesHtml(u)}
                  </div>
                  <div class="post-card-stamps"><span class="stamp-tag stamp-board">#预览</span></div>
                </div>
                <div class="post-card-main">
                  <div class="post-card-copy">
                    <div class="post-card-title" style="font-size:15px">当前发言背板实时预览</div>
                    <p class="post-card-excerpt" style="margin:4px 0 0">保存后自动应用到你在全站发表的所有帖子卡片与评论楼层。</p>
                  </div>
                </div>
              </div>
            </div>
            <div class="sf-settings-actions">
              <button type="button" class="btn btn-sm btn-primary" id="set-speech-frame-open">🎨 打开背板装扮工坊</button>
              ${curSfVisual.active ? '<button type="button" class="btn btn-sm btn-ghost" id="set-speech-frame-reset">↺ 恢复默认背板</button>' : ''}
            </div>
          </div>

          <div class="section-card">
            <h3 class="serif" style="margin:0 0 10px;font-size:18px">${directNick ? '修改昵称' : '昵称修改申请'}</h3>
            <p style="margin:0 0 12px;font-size:13px;color:var(--ink-soft)">
              当前昵称：<strong>${esc(u.nickname || u.username)}</strong> · ${nickLocked ? '昵称已被锁定，暂不可修改' : (directNick ? '管理员/开发者改名后立即生效' : '普通成员提交后由开发者审核通过生效')}
            </p>
            <div style="display:flex;gap:8px;flex-wrap:wrap;align-items:center">
              <input class="input" id="set-nick-in" maxlength="20" placeholder="输入新的昵称（1 ~ 20 字）" style="flex:1;min-width:190px" ${nickLocked ? 'disabled' : ''} />
              <button type="button" class="btn btn-sm btn-primary" id="set-nick-submit" ${nickLocked ? 'disabled' : ''}>${directNick ? '立即修改' : '提交改名申请'}</button>
            </div>
            <div id="set-nick-history" style="margin-top:12px"></div>
          </div>

          <div class="section-card">
            <h3 class="serif" style="margin:0 0 14px;font-size:18px">账号安全 · 修改密码</h3>
            <div class="form-row">
              <label class="form-label">当前密码</label>
              <input class="input" id="set-pwd-old" type="password" placeholder="输入当前登录密码" />
            </div>
            <div style="display:grid;grid-template-columns:repeat(auto-fit, minmax(180px, 1fr));gap:10px">
              <div class="form-row">
                <label class="form-label">新密码（8 ~ 64 位含字母数字）</label>
                <input class="input" id="set-pwd-new" type="password" placeholder="至少 8 位且含字母与数字" />
              </div>
              <div class="form-row">
                <label class="form-label">确认新密码</label>
                <input class="input" id="set-pwd-confirm" type="password" placeholder="再次输入新密码" />
              </div>
            </div>
            <button type="button" class="btn btn-sm btn-primary" id="set-pwd-submit">更新登录密码</button>
          </div>

          <div class="section-card" id="set-appearance-card">
            <h3 class="serif" style="margin:0 0 8px;font-size:18px">🌙 深色模式、护眼配色与自定义 CSS</h3>
            <p style="margin:0 0 12px;font-size:13px;color:var(--ink-soft)">支持内置深色夜间 / 暖纸护眼 / 墨绿护眼 / 跟随系统，并开放类 Obsidian 的多片段 Custom CSS 与背景图、对比度自定义。</p>
            <div style="display:flex;gap:8px;flex-wrap:wrap;margin-bottom:10px" id="set-scheme-group">
              ${COLOR_SCHEMES.map((sc) => {
                const curPref = getColorScheme();
                return `<button type="button" class="btn btn-sm ${curPref === sc.id ? 'btn-ink' : ''}" data-set-scheme="${sc.id}">${sc.icon} ${esc(sc.label)}</button>`;
              }).join('')}
            </div>
            <button type="button" class="btn btn-sm btn-primary" id="set-open-appearance">🎨 打开自定义 CSS 与外观工坊</button>
          </div>

          <div class="section-card">
            <h3 class="serif" style="margin:0 0 10px;font-size:18px">界面显示风格</h3>
            <p style="margin:0 0 12px;font-size:13px;color:var(--ink-soft)">可在「纸墨专栏 (V5)」与「经典蓝白复古」之间实时切换。</p>
            <div style="display:flex;gap:8px;flex-wrap:wrap">
              <button type="button" class="btn btn-sm btn-ink" disabled>🗞 纸墨专栏 V5（当前）</button>
              <button type="button" class="btn btn-sm" id="set-switch-classic">📐 切换为经典蓝白复古</button>
            </div>
          </div>`;

        const avIn = $('#set-avatar-in', slot);
        $('#set-avatar-btn', slot).addEventListener('click', () => avIn.click());
        avIn.addEventListener('change', async () => {
          const f = avIn.files && avIn.files[0];
          avIn.value = '';
          if (!f) return;
          try {
            const cropMod = await import('../components/avatarCropper.js');
            cropMod.openAvatarCropper({
              file: f,
              onConfirm: async (croppedBlob) => {
                try {
                  const rawFile = new File([croppedBlob], 'avatar.jpg', { type: croppedBlob.type || 'image/jpeg' });
                  const comp = await compressImageIfNeeded(rawFile);
                  const fd = new FormData();
                  fd.append('file', comp);
                  await api.upload('/api/upload/avatar', fd);
                  showToast('头像已更新');
                  await loadSummary();
                  await loadProfileAndRender();
                } catch (err) { showToast(err.message || '头像上传失败', true); }
              }
            });
          } catch (err) { showToast(err.message || '无法打开裁剪器', true); }
        });

        const avReset = $('#set-avatar-reset', slot);
        if (avReset) avReset.addEventListener('click', async () => {
          try {
            await api.patch('/api/users/me/profile', { avatar_url: null });
            showToast('已恢复默认头像');
            await loadSummary();
            await loadProfileAndRender();
          } catch (err) { showToast(err.message, true); }
        });

        const bgFile = $('#set-bg-file', slot);
        $('#set-bg-upload', slot).addEventListener('click', () => bgFile.click());
        bgFile.addEventListener('change', async () => {
          const f = bgFile.files && bgFile.files[0];
          bgFile.value = '';
          if (!f) return;
          try {
            const comp = await compressImageIfNeeded(f);
            const fd = new FormData();
            fd.append('file', comp);
            const res = await api.upload('/api/upload/photo', fd);
            if (res && res.url) {
              $('#set-bg', slot).value = res.url;
              await api.patch('/api/users/me/profile', { bg_image_url: res.url });
              showToast('背景图已上传并保存');
              await loadProfileAndRender();
            }
          } catch (err) { showToast(err.message, true); }
        });

        const bgReset = $('#set-bg-reset', slot);
        if (bgReset) bgReset.addEventListener('click', async () => {
          try {
            await api.patch('/api/users/me/profile', { bg_image_url: '' });
            $('#set-bg', slot).value = '';
            showToast('已恢复默认背景');
            await loadProfileAndRender();
          } catch (err) { showToast(err.message, true); }
        });

        const wearChk = $('#set-wear-title', slot);
        if (wearChk) wearChk.addEventListener('change', async () => {
          try {
            await api.post('/api/users/me/wear-title', { wear: wearChk.checked });
            showToast(wearChk.checked ? '已佩戴自定头衔' : '已隐藏自定头衔');
            await loadSummary();
          } catch (err) { showToast(err.message, true); }
        });

        $('#set-save-btn', slot).addEventListener('click', async () => {
          try {
            const res = await api.patch('/api/users/me/profile', {
              welcome_text: $('#set-welcome', slot).value,
              bio: $('#set-bio', slot).value,
              bg_image_url: $('#set-bg', slot).value
            });
            if (res && res.user) { state.user = res.user; syncUserToHostBridge(); }
            refreshHeaderSession();
            showToast('个人资料已保存');
            state.profileTab = 'moments';
            syncBrowserUrl(true);
            await loadProfileAndRender();
          } catch (err) { showToast(err.message, true); }
        });

        const syncSpeechFrameAcrossState = (updatedUser) => {
          if (!updatedUser) return;
          state.user = updatedUser;
          syncUserToHostBridge();
          refreshHeaderSession();
          const uid = Number(updatedUser.id);
          const nextFrame = updatedUser.speech_frame || null;
          for (const arr of [state.posts, state.profilePosts]) {
            if (!Array.isArray(arr)) continue;
            for (const p of arr) {
              if (p && p.author && Number(p.author.id) === uid) p.author.speech_frame = nextFrame;
            }
          }
        };

        const openSfBtn = $('#set-speech-frame-open', slot);
        if (openSfBtn) openSfBtn.addEventListener('click', () => {
          openSpeechFrameStudio({
            hostRoot: v5Root,
            user: state.user || u,
            initialFrame: (state.user && state.user.speech_frame) || u.speech_frame || null,
            api,
            compressImageIfNeeded,
            showToast,
            onSaved: async (updatedUser) => {
              syncSpeechFrameAcrossState(updatedUser);
              await loadProfileAndRender();
            }
          });
        });

        const resetSfBtn = $('#set-speech-frame-reset', slot);
        if (resetSfBtn) resetSfBtn.addEventListener('click', async () => {
          try {
            const res = await api.patch('/api/users/me/profile', { speech_frame: null });
            syncSpeechFrameAcrossState(res && res.user ? res.user : null);
            showToast('已恢复默认发言背板');
            await loadProfileAndRender();
          } catch (err) { showToast(err.message || '恢复失败', true); }
        });

        const loadNickHistory = async () => {
          const box = $('#set-nick-history', slot);
          if (!box) return;
          try {
            const res = await api.get('/api/users/me/nickname-requests');
            const items = (res && res.items) || [];
            if (!items.length) { box.innerHTML = '<div style="font-size:12px;color:var(--ink-muted)">暂无改名申请记录</div>'; return; }
            const statusText = { pending: '待审核', approved: '已通过', rejected: '已驳回' };
            box.innerHTML = items.slice(0, 6).map((r) => `
              <div style="display:flex;justify-content:space-between;gap:8px;padding:6px 0;border-bottom:1px dashed var(--hairline);font-size:12.5px">
                <span>${esc(r.old_nickname || '')} → <strong>${esc(r.new_nickname || '')}</strong>${r.review_note ? ` · ${esc(r.review_note)}` : ''}</span>
                <span class="mono" style="color:var(--ink-muted)">${esc(statusText[r.status] || r.status)}</span>
              </div>`).join('');
          } catch { /* ignore */ }
        };
        loadNickHistory();

        const nickSubmit = $('#set-nick-submit', slot);
        if (nickSubmit) nickSubmit.addEventListener('click', async () => {
          const val = $('#set-nick-in', slot).value.trim();
          if (val.length < 1 || val.length > 20) { showToast('昵称长度需在 1 ~ 20 个字符之间', true); return; }
          nickSubmit.disabled = true;
          try {
            const res = await api.post('/api/users/me/nickname-request', { new_nickname: val });
            if (res && res.applied && res.user) {
              state.user = res.user;
              syncUserToHostBridge();
              refreshHeaderSession();
              showToast('昵称已更新');
            } else {
              showToast('改名申请已提交，请等待开发者审核');
            }
            $('#set-nick-in', slot).value = '';
            await loadNickHistory();
            if (res && res.applied) await loadProfileAndRender();
          } catch (err) { showToast(err.message, true); }
          finally { nickSubmit.disabled = false; }
        });

        $('#set-pwd-submit', slot).addEventListener('click', async () => {
          const oldP = $('#set-pwd-old', slot).value;
          const newP = $('#set-pwd-new', slot).value;
          const cfmP = $('#set-pwd-confirm', slot).value;
          if (!oldP) { showToast('请输入当前密码', true); return; }
          if (newP.length < 8 || newP.length > 64 || !/[A-Za-z]/.test(newP) || !/[0-9]/.test(newP)) {
            showToast('新密码需 8~64 位且同时包含字母与数字', true);
            return;
          }
          if (newP !== cfmP) { showToast('两次输入的新密码不一致', true); return; }
          const btn = $('#set-pwd-submit', slot);
          btn.disabled = true;
          try {
            await api.post('/api/auth/password', { old_password: oldP, new_password: newP });
            $('#set-pwd-old', slot).value = '';
            $('#set-pwd-new', slot).value = '';
            $('#set-pwd-confirm', slot).value = '';
            showToast('登录密码已更新');
          } catch (err) { showToast(err.message, true); }
          finally { btn.disabled = false; }
        });

        $('#set-switch-classic', slot).addEventListener('click', requestSwitchClassic);
        $$('[data-set-scheme]', slot).forEach((btn) => {
          btn.addEventListener('click', () => {
            const id = btn.dataset.setScheme;
            setColorScheme(id);
            $$('[data-set-scheme]', slot).forEach((b) => setClass(b, 'btn-ink', b.dataset.setScheme === id));
            showToast('配色方案已更新');
          });
        });
        const openAppearBtn = $('#set-open-appearance', slot);
        if (openAppearBtn) openAppearBtn.addEventListener('click', () => openAppearanceModal({ isLoggedIn: Boolean(state.user) }));
      }
    }

    function userMiniCardHtml(u, extraActionHtml = '') {
      const name = u.nickname || u.username || '用户';
      return `
        <div class="user-card">
          <button type="button" class="author-link user-card-link" data-visit-code="${esc(u.code)}">
            ${avatarHtml(u, 36)}
            <div class="user-card-meta">
              <div class="user-card-title-row">
                <span class="author-name" style="max-width:170px" title="${esc(name)}">${esc(name)}</span>
                <span class="mono" style="font-size:11px;color:var(--ink-muted);flex-shrink:0">${esc(u.code)}</span>
              </div>
              <div class="user-card-badges">${condensedBadgesHtml(u)}</div>
            </div>
          </button>
          ${extraActionHtml ? `<div class="user-card-actions">${extraActionHtml}</div>` : ''}
        </div>`;
    }

    /* ======================================================================
       VIEW 4: FRIENDS & DISCOVERY (好友)
       ====================================================================== */
    async function renderFriendsView() {
      const main = $('#main-view');
      if (!state.user) {
        main.innerHTML = `
          <div class="empty-state">
            <div class="empty-state-title">好友与成员检索</div>
            <div style="margin-bottom:14px">登录后可按昵称或用户编号搜索好友、管理互相关注列表。</div>
            <button type="button" class="btn btn-primary" id="fr-login-btn">登录 / 注册</button>
          </div>`;
        $('#fr-login-btn', main).addEventListener('click', () => openAuthModal('login'));
        return;
      }
      main.innerHTML = renderSkeletons(2);
      try {
        const [fr, fg, fl] = await Promise.all([
          api.get('/api/users/me/friends'),
          api.get('/api/users/me/following'),
          api.get('/api/users/me/followers')
        ]);
        const friends = (fr && fr.users) || [];
        const following = (fg && fg.users) || [];
        const followers = (fl && fl.users) || [];
        const followingIds = new Set(following.map((u) => Number(u.id)));
        const pendingBack = followers.filter((u) => !followingIds.has(Number(u.id)));

        main.innerHTML = `
          <section class="section-card">
            <h1 class="serif" style="margin:0 0 6px;font-size:21px">搜索成员与添加好友</h1>
            <p style="margin:0 0 12px;font-size:13px;color:var(--ink-soft)">输入昵称关键字或用户编号（如 DEV-0000），互相关注即自动成为好友</p>
            <form id="fr-search-form" style="display:flex;gap:8px;max-width:520px">
              <input class="input" id="fr-search-in" placeholder="输入昵称或编号搜索…" />
              <button type="submit" class="btn btn-primary">搜索</button>
            </form>
            <div id="fr-search-results" style="margin-top:12px"></div>
          </section>

          ${pendingBack.length ? `
            <section class="section-card">
              <h2 class="serif" style="margin:0 0 10px;font-size:17px">待回关 (${pendingBack.length})</h2>
              <div class="user-grid">
                ${pendingBack.map((u) => userMiniCardHtml(u, `<button type="button" class="btn btn-xs btn-primary" data-follow-back="${esc(u.code)}">回关</button>`)).join('')}
              </div>
            </section>` : ''}

          <section class="section-card">
            <h2 class="serif" style="margin:0 0 10px;font-size:17px">互关好友 (${friends.length})</h2>
            ${friends.length ? `
              <div class="user-grid">
                ${friends.map((u) => userMiniCardHtml(u, `<button type="button" class="btn btn-xs" data-dm-code="${esc(u.code)}">私信</button>`)).join('')}
              </div>` : `<div style="color:var(--ink-muted);font-size:13.5px">还没有互关好友，试试在上方搜索成员！</div>`}
          </section>`;

        $$('[data-visit-code]', main).forEach((b) => b.addEventListener('click', () => openUserSpace(b.dataset.visitCode, 'moments')));
        $$('[data-dm-code]', main).forEach((b) => b.addEventListener('click', () => { state.msgTab = 'dm'; state.activeDmCode = b.dataset.dmCode; switchView('messages'); }));
        $$('[data-follow-back]', main).forEach((b) => b.addEventListener('click', async () => {
          try {
            await api.post(`/api/users/${encodeURIComponent(b.dataset.followBack)}/follow`, {});
            showToast('已回关，成为好友！');
            loadSummary();
            renderFriendsView();
          } catch (err) { showToast(err.message, true); }
        }));

        $('#fr-search-form', main).addEventListener('submit', async (e) => {
          e.preventDefault();
          const q = $('#fr-search-in', main).value.trim();
          const resBox = $('#fr-search-results', main);
          if (!q) return;
          resBox.innerHTML = '<div style="font-size:13px;color:var(--ink-muted)">检索中…</div>';
          try {
            const res = await api.get(`/api/users/search?q=${encodeURIComponent(q)}`);
            let list = (res && res.users) || [];
            if (!list.length && /^(?:[A-Z]{2,5}-?)?\d{1,4}$/i.test(q)) {
              const single = await api.get(`/api/users/${encodeURIComponent(q)}`).catch(() => null);
              if (single && single.user) list = [single.user];
            }
            if (!list.length) { resBox.innerHTML = '<div style="font-size:13px;color:var(--ink-muted)">未找到匹配的成员</div>'; return; }
            resBox.innerHTML = `<div class="user-grid">${list.map((u) => {
              const isMe = Number(u.id) === Number(state.user.id);
              const isF = followingIds.has(Number(u.id));
              return userMiniCardHtml(u, isMe ? '<span class="mono" style="font-size:11px;color:var(--ink-muted)">我自己</span>'
                : `<button type="button" class="btn btn-xs ${isF ? '' : 'btn-primary'}" data-toggle-follow="${esc(u.code)}" data-is-f="${isF ? '1' : '0'}">${isF ? '取消关注' : '＋ 关注'}</button>`);
            }).join('')}</div>`;
            $$('[data-visit-code]', resBox).forEach((b) => b.addEventListener('click', () => openUserSpace(b.dataset.visitCode, 'moments')));
            $$('[data-toggle-follow]', resBox).forEach((b) => b.addEventListener('click', async () => {
              const code = b.dataset.toggleFollow;
              const isF = b.dataset.isF === '1';
              try {
                if (isF) await api.del(`/api/users/${encodeURIComponent(code)}/follow`);
                else await api.post(`/api/users/${encodeURIComponent(code)}/follow`, {});
                showToast(isF ? '已取消关注' : '关注成功');
                loadSummary();
                renderFriendsView();
              } catch (err) { showToast(err.message, true); }
            }));
          } catch (err) { resBox.innerHTML = `<div class="form-error">${esc(err.message)}</div>`; }
        });
      } catch (err) {
        main.innerHTML = `<div class="empty-state">${esc(err.message)}</div>`;
      }
    }

    /* ======================================================================
       VIEW 5: MESSAGES, NOTIFICATIONS & DEVELOPER MAILBOX (消息)
       ====================================================================== */
    async function renderMessagesView() {
      const main = $('#main-view');
      if (!state.user) {
        main.innerHTML = `
          <div class="empty-state">
            <div class="empty-state-title">消息中心与开发者信箱</div>
            <div style="margin-bottom:14px">登录后可接收评论通知、点赞提醒、好友私信与向开发者投递反馈。</div>
            <button type="button" class="btn btn-primary" id="msg-login-btn">登录 / 注册</button>
          </div>`;
        $('#msg-login-btn', main).addEventListener('click', () => openAuthModal('login'));
        return;
      }

      const renderSeq = ++msgRenderSeq;
      const tabs = [
        { k: 'replies', label: '💬 回复与评论' },
        { k: 'likes', label: '▲ 收到点赞' },
        { k: 'follows', label: '👤 新增关注' },
        { k: 'system', label: '🔔 系统通知' },
        { k: 'dm', label: '💌 站内私信' },
        { k: 'mailbox', label: '📮 开发者信箱' }
      ];
      if (!tabs.some((t) => t.k === state.msgTab)) state.msgTab = 'replies';
      const byTab = state.unreadByTab || {};
      const notifUnread = Math.max(0, Math.trunc(Number(state.unreadNotif) || 0));

      main.innerHTML = `
        <section class="section-card msg-header-card">
          <div class="msg-header-bar">
            <div class="msg-tabs-track" role="tablist" aria-label="消息分类">
              ${tabs.map((t) => {
                const cnt = Math.max(0, Math.trunc(Number(byTab[t.k]) || 0));
                return `
                  <button type="button" class="subtab-btn msg-subtab-btn ${state.msgTab === t.k ? 'is-active' : ''}" data-msg-tab="${t.k}" role="tab" aria-selected="${state.msgTab === t.k ? 'true' : 'false'}">
                    <span>${t.label}</span>
                    <span class="nav-badge subtab-unread-badge ${cnt > 0 ? '' : 'hidden'}" data-msg-tab-badge="${t.k}">${formatBadgeCount(cnt)}</span>
                  </button>`;
              }).join('')}
            </div>
            <button type="button" class="btn btn-xs msg-mark-read-btn" id="msg-mark-read">
              <span id="msg-mark-read-label">${notifUnread > 0 ? `全部标为已读 (${formatBadgeCount(notifUnread)})` : '全部标为已读'}</span>
            </button>
          </div>
        </section>
        <div id="msg-content-slot">${renderSkeletons(2)}</div>`;

      const activeMsgTabBtn = $('.msg-subtab-btn.is-active', main);
      if (activeMsgTabBtn && typeof activeMsgTabBtn.scrollIntoView === 'function') {
        requestAnimationFrame(() => {
          try { activeMsgTabBtn.scrollIntoView({ behavior: 'auto', inline: 'nearest', block: 'nearest' }); } catch {}
        });
      }

      $$('[data-msg-tab]', main).forEach((b) => {
        b.addEventListener('click', () => {
          state.msgTab = b.dataset.msgTab;
          syncBrowserUrl(true);
          renderMessagesView();
        });
      });

      $('#msg-mark-read', main).addEventListener('click', async () => {
        const markSeq = ++unreadReqSeq;
        state.unreadByTab = {
          ...(state.unreadByTab || {}),
          replies: 0,
          likes: 0,
          follows: 0,
          system: 0
        };
        state.unreadNotif = 0;
        state.unreadDm = Math.max(0, Math.trunc(Number(state.unreadDm) || 0));
        state.unreadTotal = state.unreadDm;
        syncUnreadBadges();
        const curSlot = $('#msg-content-slot', main);
        if (curSlot) {
          $$('.msg-item-row.is-unread', curSlot).forEach((row) => {
            row.classList.remove('is-unread');
            row.dataset.msgRowUnread = '0';
            const dot = $('.msg-row-red-dot', row);
            if (dot) dot.remove();
          });
        }
        try {
          const req = api.post('/api/notifications/read', { category: 'all' });
          pendingNotifReadPromise = req.catch(() => {});
          const res = await req;
          if (markSeq === unreadReqSeq && res) applyNotifUnreadData(res);
          showToast('通知已全部标为已读');
        } catch (err) {
          showToast(err.message, true);
          loadUnreadCounts({ silent: true });
        }
      });

      const slot = $('#msg-content-slot', main);

      if (['replies', 'likes', 'follows'].includes(state.msgTab)) {
        const tab = state.msgTab;
        const filter = tab === 'likes' ? 'like' : tab === 'follows' ? 'follow' : 'all';
        try {
          const res = await api.get(`/api/notifications?filter=${filter}&limit=50`);
          if (renderSeq !== msgRenderSeq || state.view !== 'messages' || state.msgTab !== tab) return;
          if (res) applyNotifUnreadData(res);
          let items = (res && res.items) || [];
          if (tab === 'replies') items = items.filter((i) => i.type === 'comment' || i.type === 'reply');
          if (!items.length) {
            slot.innerHTML = `<div class="empty-state"><div class="empty-state-title">暂无此类消息</div></div>`;
            if (Number((state.unreadByTab || {})[tab]) > 0) ackNotificationCategory(tab);
            loadUnreadCounts({ silent: true });
            return;
          }
          slot.innerHTML = `<div class="section-card">${items.map((item) => {
            const from = item.from || {};
            const who = from.nickname || '某位成员';
            const unread = !item.is_read;
            const text = item.type === 'reply' ? `回复了你的评论：${item.excerpt || ''}`
              : item.type === 'like' ? `赞了你的帖子「${item.post_title || ''}」`
              : item.type === 'follow' ? '关注了你'
              : `评论了你的帖子「${item.post_title || ''}」：${item.excerpt || ''}`;
            return `
              <div class="msg-item-row ${unread ? 'is-unread' : ''}" data-msg-row-unread="${unread ? '1' : '0'}" data-msg-row-post="${item.post_id || ''}" data-msg-row-user="${esc(from.code || '')}" tabindex="0" role="button">
                <div class="msg-item-main">
                  <span class="msg-row-avatar-wrap">
                    ${avatarHtml(from, 34)}
                    ${unread ? '<span class="msg-row-red-dot" aria-hidden="true"></span>' : ''}
                  </span>
                  <div style="min-width:0;flex:1">
                    <div style="font-size:13.5px">
                      <strong>${esc(who)}</strong> <span style="color:var(--ink-soft)">${esc(text)}</span>
                    </div>
                    <div class="mono" style="font-size:11px;color:var(--ink-muted);margin-top:3px">${esc(timeAgo(item.created_at))}</div>
                  </div>
                </div>
                ${item.post_id ? `<button type="button" class="btn btn-xs" data-msg-post="${item.post_id}" data-msg-unread="${unread ? '1' : '0'}">查看帖子</button>`
                  : (from.code ? `<button type="button" class="btn btn-xs" data-msg-user="${esc(from.code)}" data-msg-unread="${unread ? '1' : '0'}">Ta的主页</button>` : '')}
              </div>`;
          }).join('')}</div>`;
          if (Number((state.unreadByTab || {})[tab]) > 0 || items.some((i) => !i.is_read)) {
            ackNotificationCategory(tab);
          }
          loadUnreadCounts({ silent: true });
          const clearRowUnread = (row) => {
            if (!row) return;
            row.classList.remove('is-unread');
            row.dataset.msgRowUnread = '0';
            const dot = $('.msg-row-red-dot', row);
            if (dot) dot.remove();
          };
          const openMsgTarget = (postId, userCode, isUnread, row) => {
            clearRowUnread(row);
            if (isUnread || Number((state.unreadByTab || {})[tab]) > 0) ackNotificationCategory(tab);
            if (postId) openPeekDrawer(Number(postId));
            else if (userCode) openUserSpace(userCode, 'moments');
          };
          $$('.msg-item-row', slot).forEach((row) => {
            row.addEventListener('click', (e) => {
              if (e.target instanceof Element && e.target.closest('button')) return;
              openMsgTarget(row.dataset.msgRowPost, row.dataset.msgRowUser, row.dataset.msgRowUnread === '1', row);
            });
            row.addEventListener('keydown', (e) => {
              if (e.key !== 'Enter' && e.key !== ' ') return;
              e.preventDefault();
              openMsgTarget(row.dataset.msgRowPost, row.dataset.msgRowUser, row.dataset.msgRowUnread === '1', row);
            });
          });
          $$('[data-msg-post]', slot).forEach((b) => b.addEventListener('click', (e) => {
            e.stopPropagation();
            openMsgTarget(b.dataset.msgPost, '', b.dataset.msgUnread === '1', b.closest('.msg-item-row'));
          }));
          $$('[data-msg-user]', slot).forEach((b) => b.addEventListener('click', (e) => {
            e.stopPropagation();
            openMsgTarget('', b.dataset.msgUser, b.dataset.msgUnread === '1', b.closest('.msg-item-row'));
          }));
        } catch (err) { slot.innerHTML = `<div class="empty-state">${esc(err.message)}</div>`; }
      } else if (state.msgTab === 'system') {
        try {
          const res = await api.get('/api/notifications?filter=system&limit=50');
          if (renderSeq !== msgRenderSeq || state.view !== 'messages' || state.msgTab !== 'system') return;
          if (res) applyNotifUnreadData(res);
          const items = (res && res.items) || [];
          if (!items.length) {
            slot.innerHTML = `<div class="empty-state"><div class="empty-state-title">暂无系统通知</div></div>`;
            if (Number((state.unreadByTab || {}).system) > 0) ackNotificationCategory('system');
            loadUnreadCounts({ silent: true });
            return;
          }
          const metaMap = {
            ai_blocked: { cls: 'is-blocked', icon: '🛡', stampCls: 'stamp-pinned', label: '审核拦截', title: '内容已转入人工复核' },
            mod_approved: { cls: 'is-approved', icon: '✓', stampCls: 'stamp-essence', label: '复核通过', title: '审核复核已通过' },
            mod_rejected: { cls: 'is-rejected', icon: '✕', stampCls: 'stamp-rejected', label: '未通过复核', title: '审核复核未通过' }
          };
          slot.innerHTML = `<div class="section-card">${items.map((item) => {
            const unread = !item.is_read;
            const meta = metaMap[item.kind] || { cls: 'is-blocked', icon: '🔔', stampCls: 'stamp-pinned', label: '系统通知', title: '系统通知' };
            const headTitle = item.title || item.post_title || meta.title;
            const bodyText = String(item.excerpt || item.body || '').trim();
            const reasonText = String(item.reason || '').trim();
            const showReason = reasonText && (!bodyText || !bodyText.includes(reasonText));
            const canOpen = Boolean(item.can_open_post && item.post_id);
            return `
              <div class="msg-item-row ${unread ? 'is-unread' : ''}" data-msg-row-unread="${unread ? '1' : '0'}" data-sys-post="${canOpen ? item.post_id : ''}" tabindex="0" role="button">
                <div class="msg-item-main">
                  <span class="msg-row-avatar-wrap">
                    <span class="sys-notif-icon ${meta.cls}" aria-hidden="true">${meta.icon}</span>
                    ${unread ? '<span class="msg-row-red-dot" aria-hidden="true"></span>' : ''}
                  </span>
                  <div style="min-width:0;flex:1">
                    <div class="sys-notif-head">
                      <span class="stamp-tag ${meta.stampCls}">${meta.label}</span>
                      <strong>${esc(headTitle)}</strong>
                    </div>
                    ${bodyText ? `<div class="sys-notif-body">${esc(bodyText)}</div>` : ''}
                    ${showReason ? `<div class="sys-notif-reason">原因：${esc(reasonText)}</div>` : ''}
                    <div class="mono" style="font-size:11px;color:var(--ink-muted);margin-top:4px">${esc(timeAgo(item.created_at))}</div>
                  </div>
                </div>
                ${canOpen ? `<button type="button" class="btn btn-xs" data-sys-open-post="${item.post_id}">查看原帖</button>` : ''}
              </div>`;
          }).join('')}</div>`;
          if (Number((state.unreadByTab || {}).system) > 0 || items.some((i) => !i.is_read)) {
            ackNotificationCategory('system');
          }
          loadUnreadCounts({ silent: true });
          const clearSysRow = (row) => {
            if (!row) return;
            row.classList.remove('is-unread');
            row.dataset.msgRowUnread = '0';
            const dot = $('.msg-row-red-dot', row);
            if (dot) dot.remove();
          };
          $$('.msg-item-row', slot).forEach((row) => {
            const onActivate = () => {
              clearSysRow(row);
              if (row.dataset.sysPost) openPeekDrawer(Number(row.dataset.sysPost));
            };
            row.addEventListener('click', (e) => {
              if (e.target instanceof Element && e.target.closest('button')) return;
              onActivate();
            });
            row.addEventListener('keydown', (e) => {
              if (e.key !== 'Enter' && e.key !== ' ') return;
              e.preventDefault();
              onActivate();
            });
          });
          $$('[data-sys-open-post]', slot).forEach((b) => b.addEventListener('click', (e) => {
            e.stopPropagation();
            clearSysRow(b.closest('.msg-item-row'));
            openPeekDrawer(Number(b.dataset.sysOpenPost));
          }));
        } catch (err) { slot.innerHTML = `<div class="empty-state">${esc(err.message)}</div>`; }
      } else if (state.msgTab === 'dm') {
        try {
          const convRes = await api.get('/api/messages/conversations');
          if (renderSeq !== msgRenderSeq || state.view !== 'messages' || state.msgTab !== 'dm') return;
          const convs = (convRes && convRes.items) || [];
          if (!state.activeDmCode && convs.length && convs[0].user) state.activeDmCode = convs[0].user.code;

          let threadHtml = '<div class="empty-state" style="padding:30px">选择左侧会话或前往好友列表发起私信</div>';
          let peerInfo = null;
          let syncedUnread = false;
          if (state.activeDmCode) {
            const tr = await api.get(`/api/messages/${encodeURIComponent(state.activeDmCode)}`).catch(() => null);
            if (renderSeq !== msgRenderSeq || state.view !== 'messages' || state.msgTab !== 'dm') return;
            if (tr) {
              peerInfo = tr.user;
              const msgs = tr.items || [];
              threadHtml = `
                <div style="display:flex;align-items:center;justify-content:space-between;margin-bottom:10px">
                  <div style="display:flex;align-items:center;gap:8px">
                    ${avatarHtml(peerInfo, 30)}
                    <strong>${esc((peerInfo && (peerInfo.nickname || peerInfo.code)) || state.activeDmCode)}</strong>
                    <span class="mono" style="font-size:11px;color:var(--ink-muted)">${esc(state.activeDmCode)}</span>
                  </div>
                  <button type="button" class="btn btn-xs" id="dm-visit-peer">Ta的主页 →</button>
                </div>
                <div class="dm-thread" id="dm-thread-box">
                  ${msgs.length ? msgs.map((m) => `
                    <div class="dm-bubble ${m.mine ? 'is-mine' : 'is-theirs'}">
                      <div class="dm-msg-body">${renderStickerTokensHtml(esc(m.content))}</div>
                      <div class="mono" style="font-size:10px;opacity:0.7;margin-top:4px">${esc(timeAgo(m.created_at))}</div>
                    </div>`).join('') : '<div style="text-align:center;color:var(--ink-muted);font-size:13px;padding:24px">暂无对话记录，打个招呼吧</div>'}
                </div>
                <form id="dm-send-form" style="display:flex;gap:8px;align-items:center">
                  <button type="button" class="btn btn-sm" id="dm-sticker-toggle" title="发送自定义表情包或 Emoji" aria-label="表情包">😊</button>
                  <input class="input" id="dm-send-input" placeholder="输入私信内容…" maxlength="1000" />
                  <button type="submit" class="btn btn-primary">发送</button>
                </form>
                <div id="dm-sticker-slot"></div>`;
              const activeConv = convs.find((c) => c.user && c.user.code === state.activeDmCode);
              const clearedDm = activeConv ? Math.max(0, Math.trunc(Number(activeConv.unread) || 0)) : 0;
              if (clearedDm > 0) {
                activeConv.unread = 0;
                state.unreadDm = Math.max(0, Math.trunc(Number(state.unreadDm) || 0) - clearedDm);
                state.unreadByTab = { ...(state.unreadByTab || {}), dm: state.unreadDm };
                state.unreadTotal = Math.max(0, Math.trunc(Number(state.unreadNotif) || 0)) + state.unreadDm;
                syncUnreadBadges();
              }
              loadUnreadCounts({ silent: true });
              syncedUnread = true;
            }
          }
          if (!syncedUnread) loadUnreadCounts({ silent: true });

          slot.innerHTML = `
            <div class="messages-shell">
              <div class="section-card" style="padding:12px">
                <div class="serif" style="font-size:15px;font-weight:700;margin-bottom:8px">会话列表</div>
                ${convs.length ? convs.map((c) => {
                  const u = c.user || {};
                  const active = u.code === state.activeDmCode;
                  const convUnread = active ? 0 : (Number(c.unread) || 0);
                  return `
                    <button type="button" class="menu-item" data-dm-peer="${esc(u.code)}" style="${active ? 'background:var(--parchment);font-weight:700' : ''};padding:9px">
                      <span style="display:flex;align-items:center;gap:8px;min-width:0;flex:1">
                        <span class="msg-row-avatar-wrap">
                          ${avatarHtml(u, 28)}
                          ${convUnread > 0 ? '<span class="msg-row-red-dot" aria-hidden="true"></span>' : ''}
                        </span>
                        <span style="min-width:0;flex:1">
                          <div style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${esc(u.nickname || u.code)}</div>
                          <div style="font-size:11.5px;color:var(--ink-muted);overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${esc(stickerPreviewExcerpt(c.last_message || ''))}</div>
                        </span>
                      </span>
                      ${convUnread > 0 ? `<span class="nav-badge">${formatBadgeCount(convUnread)}</span>` : ''}
                    </button>`;
                }).join('') : '<div style="font-size:12.5px;color:var(--ink-muted);padding:8px">暂无私信会话</div>'}
              </div>
              <div class="section-card">${threadHtml}</div>
            </div>`;

          $$('[data-dm-peer]', slot).forEach((b) => b.addEventListener('click', () => {
            $$('.msg-row-red-dot, .unread-red-dot, .nav-badge', b).forEach((el) => el.remove());
            state.activeDmCode = b.dataset.dmPeer;
            renderMessagesView();
          }));
          const tb = $('#dm-thread-box', slot);
          if (tb) {
            decorateStickerImages(tb);
            tb.scrollTop = tb.scrollHeight;
          }
          const vp = $('#dm-visit-peer', slot);
          if (vp) vp.addEventListener('click', () => openUserSpace(state.activeDmCode, 'moments'));
          const dmStickerSlot = $('#dm-sticker-slot', slot);
          const dmStickerBtn = $('#dm-sticker-toggle', slot);
          const dmInput = $('#dm-send-input', slot);
          if (dmStickerSlot && dmStickerBtn && dmInput) {
            const dmStickerPop = createStickerPopover({
              isLoggedIn: () => Boolean(state.user),
              onRequireLogin: () => openAuthModal('login'),
              onPickSticker: async (_st, token) => {
                dmStickerPop.close();
                try {
                  await api.post('/api/messages', { to_code: state.activeDmCode, content: token });
                  renderMessagesView();
                } catch (err) { showToast(err.message, true); }
              },
              onPickEmoji: (emoji) => {
                insertAtCursor(dmInput, emoji);
              }
            });
            dmStickerSlot.appendChild(dmStickerPop.element);
            dmStickerBtn.addEventListener('click', () => dmStickerPop.toggle());
          }
          const df = $('#dm-send-form', slot);
          if (df) df.addEventListener('submit', async (e) => {
            e.preventDefault();
            const txt = $('#dm-send-input', slot).value.trim();
            if (!txt) return;
            try {
              await api.post('/api/messages', { to_code: state.activeDmCode, content: txt });
              renderMessagesView();
            } catch (err) { showToast(err.message, true); }
          });
        } catch (err) { slot.innerHTML = `<div class="empty-state">${esc(err.message)}</div>`; }
      } else if (state.msgTab === 'mailbox') {
        try {
          const mine = await api.get('/api/mailbox/mine');
          if (renderSeq !== msgRenderSeq || state.view !== 'messages' || state.msgTab !== 'mailbox') return;
          loadUnreadCounts({ silent: true });
          const items = (mine && mine.items) || [];
          const devUnreadHtml = isDeveloper() && state.unreadMailbox > 0 ? `
            <div style="display:flex;align-items:center;justify-content:space-between;gap:10px;padding:10px 14px;border-radius:8px;background:var(--vermilion-soft);border:1px solid var(--vermilion-line);margin-bottom:12px;flex-wrap:wrap">
              <span style="font-size:13px;color:var(--ink)">当前共有 <strong>${state.unreadMailbox}</strong> 封成员来信待开发者查收</span>
              <button type="button" class="btn btn-xs btn-vermilion" id="mb-goto-admin">前往开发者后台处理 →</button>
            </div>` : '';
          slot.innerHTML = `
            <div class="section-card">
              ${devUnreadHtml}
              <h2 class="serif" style="margin:0 0 6px;font-size:18px">📮 开发者信箱</h2>
              <p style="margin:0 0 12px;font-size:13px;color:var(--ink-soft)">提交功能建议、Bug 反馈或合作留言，开发团队会通过站内私信回复你。</p>
              <form id="mb-form">
                <div class="form-row">
                  <label class="form-label">主题</label>
                  <input class="input" id="mb-subject" maxlength="100" placeholder="简述你的建议或问题…" required />
                </div>
                <div class="form-row">
                  <label class="form-label">正文</label>
                  <textarea class="textarea" id="mb-content" rows="4" maxlength="5000" placeholder="详细说明…"></textarea>
                </div>
                <button type="submit" class="btn btn-primary">投递信件</button>
              </form>
            </div>
            <div class="section-card">
              <h3 class="serif" style="margin:0 0 10px;font-size:16.5px">我的投递记录 (${items.length})</h3>
              ${items.length ? items.map((m) => `
                <div style="padding:10px 0;border-bottom:1px solid var(--hairline)">
                  <div style="display:flex;align-items:center;justify-content:space-between;gap:8px">
                    <span>${m.status !== 'read' ? '<span class="msg-inline-dot" aria-hidden="true"></span>' : ''}<strong>${esc(m.subject)}</strong></span>
                    <span class="stamp-tag ${m.status === 'read' ? 'stamp-essence' : 'stamp-pinned'}">${m.status === 'read' ? '已读' : '未读'}</span>
                  </div>
                  <p style="margin:4px 0;font-size:13.5px;color:var(--ink-soft);white-space:pre-wrap">${esc(m.content)}</p>
                  <div class="mono" style="font-size:11px;color:var(--ink-muted)">${esc(timeAgo(m.created_at))}</div>
                </div>`).join('') : '<div style="font-size:13px;color:var(--ink-muted)">暂无投递记录</div>'}
            </div>`;
          const adminGoBtn = $('#mb-goto-admin', slot);
          if (adminGoBtn) adminGoBtn.addEventListener('click', () => { state.adminTab = 'mailbox'; switchView('admin'); });
          $('#mb-form', slot).addEventListener('submit', async (e) => {
            e.preventDefault();
            const subject = $('#mb-subject', slot).value.trim();
            const content = $('#mb-content', slot).value.trim();
            if (!subject || !content) { showToast('请填写主题和内容', true); return; }
            try {
              await api.post('/api/mailbox', { subject, content });
              showToast('信件已投递给开发者团队！');
              if (isDeveloper()) loadAdminTodoBadge();
              renderMessagesView();
            } catch (err) { showToast(err.message, true); }
          });
        } catch (err) { slot.innerHTML = `<div class="empty-state">${esc(err.message)}</div>`; }
      }
    }


    async function renderAdminView() {
      const main = $('#main-view');
      if (!main) return;
      if (!isDeveloper()) {
        showToast('开发者后台仅开发者团队可访问', true);
        await switchView('feed', { replace: true });
        return;
      }
      teardownAdminViewIfMounted();
      main.innerHTML = `
        <section class="section-card">
          <div style="display:flex;align-items:center;justify-content:space-between;gap:10px;flex-wrap:wrap">
            <div>
              <h1 class="serif" style="margin:0;font-size:21px">开发者管理后台</h1>
              <div style="font-size:13px;color:var(--ink-soft);margin-top:3px">版块审核、全站公告、积分调节、开发者信箱与站点配置</div>
            </div>
            <button type="button" class="btn btn-sm" id="v5-admin-back-btn">← 返回广场专栏</button>
          </div>
        </section>
        <div class="v5-admin-host" id="v5-admin-host">${renderSkeletons(2)}</div>`;
      $('#v5-admin-back-btn', main).addEventListener('click', () => switchView('feed'));
      try {
        const devAdmin = await import('../views/devAdminView.js');
        if (state.view !== 'admin' || !v5Root) return;
        const host = $('#v5-admin-host', main);
        if (!host) return;
        activeAdminViewMod = devAdmin;
        await devAdmin.render(host, { tab: state.adminTab || 'overview' });
      } catch (err) {
        const host = $('#v5-admin-host', main);
        if (host) host.innerHTML = `<div class="empty-state"><div class="empty-state-title">后台模块加载失败</div><div>${esc(err && err.message || '请稍后重试')}</div></div>`;
      }
    }

    function openCommandPalette() {
      const root = $('#v5-modal-root');
      if (!root) return;
      const defaultItemsHtml = `
        <div class="cmd-group-label">快捷导航</div>
        <button type="button" class="cmd-item" data-cmd-nav="feed"><span>📰 前往广场专栏</span><span class="mono" style="font-size:11px;color:var(--ink-muted)">Feed</span></button>
        <button type="button" class="cmd-item" data-cmd-nav="boards"><span>🗂 浏览全部版块与自建吧</span><span class="mono" style="font-size:11px;color:var(--ink-muted)">Boards</span></button>
        <button type="button" class="cmd-item" data-cmd-nav="space"><span>✨ 打开个人空间与动态</span><span class="mono" style="font-size:11px;color:var(--ink-muted)">Space</span></button>
        ${isDeveloper() ? '<button type="button" class="cmd-item" data-cmd-nav="admin"><span>🛠 开发者后台面板</span><span class="mono" style="font-size:11px;color:var(--ink-muted)">Admin</span></button>' : ''}
        <button type="button" class="cmd-item" data-cmd-compose="1"><span>✍ 发布新专栏文章</span><span class="mono" style="font-size:11px;color:var(--ink-muted)">Compose</span></button>
        <button type="button" class="cmd-item" data-cmd-theme="1"><span>📐 切换为经典蓝白复古版</span><span class="mono" style="font-size:11px;color:var(--ink-muted)">Theme</span></button>`;

      root.innerHTML = `
        <div class="modal-backdrop" id="cmd-backdrop" role="dialog" aria-modal="true" aria-label="快捷搜索命令面板">
          <div class="cmd-box">
            <div class="cmd-input-row">
              <span style="font-size:16px">🔍</span>
              <input class="cmd-input" id="cmd-input" placeholder="输入关键字搜索帖子、输入昵称/编号找人，或快速跳转…" autofocus />
              <kbd class="kbd-chip">Esc</kbd>
            </div>
            <div class="cmd-results" id="cmd-results">${defaultItemsHtml}</div>
          </div>
        </div>`;

      const bd = $('#cmd-backdrop', root);
      bd.addEventListener('click', (e) => { if (e.target === bd) closeModal(); });

      const bindDefaults = () => {
        $$('[data-cmd-nav]', root).forEach((b) => b.addEventListener('click', () => { closeModal(); switchView(b.dataset.cmdNav); }));
        $$('[data-cmd-compose]', root).forEach((b) => b.addEventListener('click', () => { closeModal(); openPostComposer(); }));
        $$('[data-cmd-theme]', root).forEach((b) => b.addEventListener('click', () => { closeModal(); requestSwitchClassic(); }));
      };
      bindDefaults();

      const inp = $('#cmd-input', root);
      const resBox = $('#cmd-results', root);
      setTimeout(() => inp.focus(), 20);

      let timer = null;
      inp.addEventListener('input', () => {
        clearTimeout(timer);
        const q = inp.value.trim();
        if (!q) {
          resBox.innerHTML = defaultItemsHtml;
          bindDefaults();
          return;
        }
        timer = setTimeout(async () => {
          resBox.innerHTML = '<div style="padding:14px;font-size:13px;color:var(--ink-muted)">正在检索…</div>';
          try {
            const [pRes, uRes] = await Promise.all([
              api.get(`/api/posts?q=${encodeURIComponent(q)}&pageSize=6`).catch(() => ({ items: [] })),
              state.user ? api.get(`/api/users/search?q=${encodeURIComponent(q)}`).catch(() => ({ users: [] })) : Promise.resolve({ users: [] })
            ]);
            const posts = (pRes && pRes.items) || [];
            const users = (uRes && uRes.users) || [];
            if (!posts.length && !users.length) {
              resBox.innerHTML = '<div style="padding:18px;text-align:center;color:var(--ink-muted);font-size:13px">未找到匹配的帖子或用户</div>';
              return;
            }
            resBox.innerHTML = `
              ${posts.length ? `<div class="cmd-group-label">帖子结果 (${posts.length})</div>` + posts.map((p) => `
                <button type="button" class="cmd-item" data-cmd-post="${p.id}">
                  <span style="min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">📄 ${esc(p.title)}</span>
                  <span class="stamp-tag stamp-board">#${esc(p.board_name)}</span>
                </button>`).join('') : ''}
              ${users.length ? `<div class="cmd-group-label">社区成员 (${users.length})</div>` + users.slice(0, 5).map((u) => {
                const uName = u.nickname || u.username || '用户';
                return `
                  <button type="button" class="cmd-item" data-cmd-user="${esc(u.code)}">
                    <span class="cmd-user-row">
                      ${avatarHtml(u, 22)}
                      <span class="author-name" style="max-width:200px" title="${esc(uName)}">${esc(uName)}</span>
                      ${condensedBadgesHtml(u)}
                    </span>
                    <span class="mono" style="font-size:11px;color:var(--ink-muted);flex-shrink:0">${esc(u.code)}</span>
                  </button>`;
              }).join('') : ''}`;

            $$('[data-cmd-post]', resBox).forEach((b) => b.addEventListener('click', () => { closeModal(); openPeekDrawer(Number(b.dataset.cmdPost)); }));
            $$('[data-cmd-user]', resBox).forEach((b) => b.addEventListener('click', () => { closeModal(); openUserSpace(b.dataset.cmdUser, 'moments'); }));
          } catch (err) {
            resBox.innerHTML = `<div style="padding:14px;color:var(--vermilion)">${esc(err.message)}</div>`;
          }
        }, 220);
      });
    }

    async function switchView(nextView, { syncUrl = true, replace = false } = {}) {
      if (state.view === 'admin' && nextView !== 'admin') teardownAdminViewIfMounted();
      state.view = nextView;
      state.accountMenuOpen = false;
      const dd = $('#account-dropdown');
      if (dd) dd.classList.add('hidden');
      syncTopNavGlider();
      if (window.scrollY > 0) window.scrollTo({ top: 0, behavior: 'instant' });
      const main = $('#main-view');
      if (main && isFxActive() && typeof main.animate === 'function') {
        try { main.animate([{ opacity: 0.78 }, { opacity: 1 }], { duration: 150, easing: 'ease-out' }); } catch {}
      }
      if (syncUrl) syncBrowserUrl(replace);
      await refreshCurrentView();
    }

    async function refreshCurrentView() {
      if (!v5Root) return;
      if (state.view === 'feed') {
        renderFeedViewShell();
        await fetchPosts(true);
      } else if (state.view === 'boards') {
        renderBoardsView();
        await loadBoards();
        if (state.view === 'boards') renderBoardsView();
      } else if (state.view === 'space') {
        await loadProfileAndRender();
      } else if (state.view === 'friends') {
        await renderFriendsView();
      } else if (state.view === 'messages') {
        await renderMessagesView();
      } else if (state.view === 'admin') {
        await renderAdminView();
      }
    }

    function parseUrlToAction(pathname, search) {
      const p = String(pathname || '/');
      const sp = new URLSearchParams(search || '');
      let m = p.match(/^\/board\/([^/]+)\/?$/);
      if (m) return { type: 'feed', boardId: Number(m[1]) || null, sp };
      if (/^\/boards\/?$/.test(p)) return { type: 'boards' };
      m = p.match(/^\/post\/([^/]+)\/?$/);
      if (m) return { type: 'post', postId: Number(m[1]) || 0 };
      m = p.match(/^\/u\/([^/]+)\/?$/);
      if (m) return { type: 'space', code: decodeURIComponent(m[1]), tab: sp.get('tab') || 'moments' };
      if (/^\/settings\/?$/.test(p)) return { type: 'space', code: null, tab: 'settings' };
      if (/^\/friends\/?$/.test(p)) return { type: 'friends' };
      if (/^\/messages\/?$/.test(p)) {
        const rawTab = sp.get('tab');
        const to = sp.get('to') || null;
        const validTabs = ['replies', 'likes', 'follows', 'system', 'dm', 'mailbox'];
        const tab = rawTab && validTabs.includes(rawTab) ? rawTab : (to ? 'dm' : 'replies');
        return { type: 'messages', tab, to };
      }
      m = p.match(/^\/admin(?:\/([^/]+))?\/?$/);
      if (m) return { type: 'admin', tab: m[1] || 'overview' };
      return { type: 'feed', boardId: null, sp };
    }

    async function applyUrlNavigation(pathname, search) {
      if (!v5Root) return;
      const act = parseUrlToAction(pathname, search);
      if (act.type === 'post' && act.postId > 0) {
        if (state.view !== 'feed') {
          state.view = 'feed';
          syncTopNavGlider();
          renderFeedViewShell();
          fetchPosts(true);
        }
        await openPeekDrawer(act.postId, { fromRoute: true });
        return;
      }
      closePeekDrawer({ restoreUrl: false, fromPopstate: true });
      if (act.type === 'feed') {
        state.activeBoardId = act.boardId;
        state.filters.q = act.sp.get('q') || '';
        state.filters.author = act.sp.get('author') || '';
        state.filters.hasImage = act.sp.get('has_image') === '1';
        state.filters.sort = act.sp.get('sort') === 'hot' ? 'hot' : 'latest';
        await switchView('feed', { syncUrl: false });
        if (act.boardId) markBoardReadLocally(act.boardId);
      } else if (act.type === 'boards') {
        await switchView('boards', { syncUrl: false });
      } else if (act.type === 'space') {
        state.profileCode = act.code || (state.user && state.user.code) || null;
        state.profileTab = act.tab || 'moments';
        await switchView('space', { syncUrl: false });
      } else if (act.type === 'friends') {
        await switchView('friends', { syncUrl: false });
      } else if (act.type === 'messages') {
        state.msgTab = act.tab || (act.to ? 'dm' : 'replies');
        if (act.to) state.activeDmCode = act.to;
        await switchView('messages', { syncUrl: false });
      } else if (act.type === 'admin') {
        state.adminTab = act.tab || 'overview';
        await switchView('admin', { syncUrl: false });
      }
    }

    function initEvents(signal) {
      $('#brand-home-btn').addEventListener('click', () => {
        state.activeBoardId = null;
        state.filters = { q: '', author: '', hasImage: false, sort: 'latest' };
        closePeekDrawer({ restoreUrl: false });
        switchView('feed', { replace: true });
      }, { signal });

      $$('.pill-nav-btn, .mobile-dock-btn').forEach((btn) => {
        btn.addEventListener('click', () => {
          const target = btn.dataset.view;
          closePeekDrawer({ restoreUrl: false });
          if (target === 'space') {
            state.profileCode = state.user ? state.user.code : null;
            state.profileTab = 'moments';
          }
          if (target === 'admin') state.adminTab = 'overview';
          // 顶栏与移动端底栏一级 Tab 切换统一采用 replaceState，防止历史栈堆积导致手机侧滑/返回键无法直接退出
          switchView(target, { replace: true });
        }, { signal });
      });

      $('#cmd-open-btn').addEventListener('click', openCommandPalette, { signal });
      const colorToggleBtn = $('#v5-color-toggle-btn');
      if (colorToggleBtn) {
        colorToggleBtn.addEventListener('click', () => {
          const res = toggleDarkMode();
          syncColorToggleUi();
          showToast(res.isDark ? '已切换为深色夜间模式' : '已切换为浅色纸墨模式');
        }, { signal });
      }
      const appearBtn = $('#v5-appearance-btn');
      if (appearBtn) {
        appearBtn.addEventListener('click', () => openAppearanceModal({ isLoggedIn: Boolean(state.user) }), { signal });
      }
      const footerAppearBtn = $('#v5-footer-appearance-btn');
      if (footerAppearBtn) {
        footerAppearBtn.addEventListener('click', () => openAppearanceModal({ isLoggedIn: Boolean(state.user) }), { signal });
      }
      $('#top-msg-btn').addEventListener('click', () => { closePeekDrawer({ restoreUrl: false }); switchView('messages', { replace: true }); }, { signal });
      $('#top-compose-btn').addEventListener('click', () => openPostComposer(), { signal });
      $('#v5-footer-theme-btn').addEventListener('click', requestSwitchClassic, { signal });

      $('#peek-backdrop').addEventListener('click', () => closePeekDrawer(), { signal });
      $('#peek-close-btn').addEventListener('click', () => closePeekDrawer(), { signal });
      $('#peek-expand-btn').addEventListener('click', () => {
        state.peekFull = !state.peekFull;
        setClass($('#peek-drawer'), 'is-full', state.peekFull);
        $('#peek-expand-btn').textContent = state.peekFull ? '侧滑阅读' : '展开全屏';
      }, { signal });

      document.addEventListener('click', (e) => {
        if (state.accountMenuOpen && !(e.target instanceof Element && e.target.closest('#v5-root #account-slot'))) {
          state.accountMenuOpen = false;
          const dd = $('#account-dropdown');
          if (dd) dd.classList.add('hidden');
        }
      }, { signal });

      document.addEventListener('keydown', (e) => {
        if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
          e.preventDefault();
          openCommandPalette();
          return;
        }
        if (e.key === 'Escape') {
          const sharedModalRoot = document.getElementById('modal-root');
          if (sharedModalRoot && sharedModalRoot.innerHTML.trim()) return;
          if ($('#v5-lightbox-root')?.innerHTML.trim()) { closeLightbox(); return; }
          if ($('#v5-modal-root')?.innerHTML.trim()) { void requestCloseModal(); return; }
          if (state.peekPostId !== null) { closePeekDrawer(); return; }
          if (state.announceOpen) {
            state.announceOpen = false;
            const rib = $('#announce-ribbon');
            if (rib) rib.classList.remove('is-open');
          }
        }
      }, { signal });

      window.addEventListener('resize', () => {
        syncTopNavGlider();
        if (state.view === 'feed') syncBoardGlider();
      }, { signal });

      window.addEventListener('aif:appearancechange', () => {
        syncColorToggleUi();
      }, { signal });

      window.addEventListener('aif:mailbox-changed', () => {
        loadAdminTodoBadge();
        loadUnreadCounts({ silent: true });
      }, { signal });
      window.addEventListener('aif:admin-todo-changed', (event) => {
        if (event && event.detail && event.detail.syncOnly) return;
        loadAdminTodoBadge();
        loadUnreadCounts({ silent: true });
      }, { signal });
    }

    export async function navigateV5(pathname = '/', search = '', { fromPopstate = false } = {}) {
      if (!v5Root) return;
      if (fromPopstate && Date.now() < suppressPopstateUntil) {
        suppressPopstateUntil = 0;
        return;
      }
      if (fromPopstate) {
        if ($('#v5-lightbox-root')?.innerHTML.trim()) {
          closeLightbox({ fromPopstate: true });
          return;
        }
        if ($('#v5-modal-root')?.innerHTML.trim()) {
          await requestCloseModal({ fromPopstate: true });
          return;
        }
      }
      await applyUrlNavigation(pathname, search);
    }

    export function syncV5User(user) {
      if (!v5Root) return;
      state.user = user || null;
      refreshHeaderSession();
      loadSummary().then(() => {
        if (state.view === 'feed') {
          const rail = $('#reader-rail');
          if (rail) { rail.innerHTML = renderReaderPassHtml(); bindRailEvents(); }
        }
      }).catch(() => {});
      loadAdminTodoBadge().catch(() => {});
    }

    export function unmountV5Gazette() {
      teardownAdminViewIfMounted();
      destroyGraphicsEngine();
      if (activeModalCtrl && typeof activeModalCtrl.onCleanup === 'function') {
        try { activeModalCtrl.onCleanup(); } catch {}
      }
      activeModalCtrl = null;
      if (onlineTimer) { clearInterval(onlineTimer); onlineTimer = null; }
      if (unreadTimer) { clearInterval(unreadTimer); unreadTimer = null; }
      if (mountController) { mountController.abort(); mountController = null; }
      document.body.classList.remove('has-peek');
      if (typeof document !== 'undefined') document.title = BASE_PAGE_TITLE;
      if (v5Root) {
        v5Root.innerHTML = '';
        v5Root.setAttribute('hidden', '');
      }
      v5Booted = false;
      hostBridge = null;
    }

    export async function mountV5Gazette(bridge = null) {
      if (v5Booted && v5Root) {
        await applyUrlNavigation(window.location.pathname, window.location.search);
        return;
      }
      unmountV5Gazette();
      hostBridge = bridge;
      state = initialState();

      v5Root = document.getElementById('v5-root');
      if (!v5Root) {
        v5Root = document.createElement('div');
        v5Root.id = 'v5-root';
        document.body.insertBefore(v5Root, document.getElementById('modal-root') || document.body.firstChild);
      }
      v5Root.removeAttribute('hidden');
      v5Root.innerHTML = V5_SHELL_HTML;
      const yr = $('#v5-footer-year');
      if (yr) yr.textContent = String(new Date().getFullYear());

      mountController = new AbortController();
      initGraphicsEngine({ rootEl: v5Root, onToast: showToast });
      initEvents(mountController.signal);
      syncColorToggleUi();
      v5Booted = true;

      // Apply initial URL view intent quickly with skeletons while bootstrapping session
      const act = parseUrlToAction(window.location.pathname, window.location.search);
      if (act.type === 'feed') {
        state.view = 'feed';
        state.activeBoardId = act.boardId;
        state.filters.q = act.sp.get('q') || '';
        state.filters.author = act.sp.get('author') || '';
        state.filters.hasImage = act.sp.get('has_image') === '1';
        state.filters.sort = act.sp.get('sort') === 'hot' ? 'hot' : 'latest';
        syncTopNavGlider();
        renderFeedViewShell();
        // 单 RTT 并行首屏：帖子列表与会话/版块/公告同时发出，避免串行瀑布流拖慢国内首屏
        await Promise.all([
          fetchPosts(true),
          bootstrapSession({ fastFeed: true })
        ]);
        if (!v5Root) return;
        if (state.view === 'feed') {
          if (act.boardId) markBoardReadLocally(act.boardId);
          const stripHost = $('#v5-board-strip-host');
          if (stripHost) {
            stripHost.innerHTML = renderBoardStripHtml();
            bindBoardStripEvents();
            syncBoardGlider();
          }
          const annHost = $('#v5-announce-host');
          if (annHost) {
            annHost.innerHTML = renderAnnouncementHtml();
            bindAnnouncementEvents();
          }
          const rail = $('#reader-rail');
          if (rail) {
            rail.innerHTML = renderReaderPassHtml();
            bindRailEvents();
          }
          if (canAnnounceBoard(state.activeBoardId) && !$('#board-announce-btn')) {
            const chips = $('.toolbar-chips');
            if (chips) {
              const btn = document.createElement('button');
              btn.type = 'button';
              btn.className = 'btn btn-xs';
              btn.id = 'board-announce-btn';
              btn.textContent = '📢 发公告';
              const anchor = $('#filter-reset-btn') || $('#toggle-rail-btn');
              chips.insertBefore(btn, anchor || null);
              btn.addEventListener('click', openBoardAnnouncementComposer);
            }
          }
          if (state.postsError) {
            renderFeedCardsOnly();
          }
        }
      } else {
        if (act.type === 'boards') state.view = 'boards';
        else if (act.type === 'friends') state.view = 'friends';
        else if (act.type === 'messages') {
          state.view = 'messages';
          state.msgTab = act.tab || (act.to ? 'dm' : 'replies');
          if (act.to) state.activeDmCode = act.to;
        } else if (act.type === 'space') {
          state.view = 'space';
          state.profileCode = act.code;
          state.profileTab = act.tab || 'moments';
        } else if (act.type === 'admin') {
          state.view = 'admin';
          state.adminTab = act.tab || 'overview';
        }
        syncTopNavGlider();
        if (state.view === 'feed') renderFeedViewShell();
        await bootstrapSession();
        if (!v5Root) return;
        await applyUrlNavigation(window.location.pathname, window.location.search);
      }

      onlineTimer = setInterval(loadOnlineCount, 60000);
      unreadTimer = setInterval(loadUnreadCounts, 30000);
      if (onlineTimer && typeof onlineTimer.unref === 'function') onlineTimer.unref();
      if (unreadTimer && typeof unreadTimer.unref === 'function') unreadTimer.unref();
    }
