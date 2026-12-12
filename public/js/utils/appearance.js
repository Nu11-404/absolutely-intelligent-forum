/**
 * public/js/utils/appearance.js
 * 全局外观引擎：内置多套配色方案（浅色 / 深色夜间 / 暖纸护眼 / 墨绿护眼 / 跟随系统）、
 * 可视化外观变量（背景色、全局背景图、字号与对比度）以及 Obsidian 风格多片段自定义 CSS 注入。
 * 所有配置持久化于 localStorage，访客与登录用户均可用；支持 ?safemode=1 紧急禁用自定义 CSS。
 */

const COLOR_SCHEME_KEY = 'aif_color_scheme';
const CUSTOM_APPEARANCE_KEY = 'aif_custom_appearance_v1';
const CUSTOM_STYLE_ID = 'aif-custom-css-style';

export const COLOR_SCHEMES = [
  { id: 'light', label: '浅色纸墨', icon: '☀️', desc: '默认明亮纸墨 / 复古报白', isDark: false, themeColor: '#F7F5EF' },
  { id: 'dark', label: '深色夜间', icon: '🌙', desc: '低眩光深炭夜读，深夜护眼', isDark: true, themeColor: '#11161F' },
  { id: 'sepia', label: '暖纸护眼', icon: '📜', desc: '低蓝光暖黄书页，久读不累', isDark: false, themeColor: '#EDE4D0' },
  { id: 'forest', label: '墨绿护眼', icon: '🌿', desc: '深林低亮度松绿夜读护眼', isDark: true, themeColor: '#0F1A17' },
  { id: 'auto', label: '跟随系统', icon: '🖥', desc: '随系统浅色/深色自动切换', isDark: false, themeColor: '#F7F5EF' }
];

export const CSS_SNIPPET_TEMPLATES = [
  {
    name: '极简宽屏阅读',
    code: `/* 加宽正文阅读区，适合长文浏览 */
html[data-ui-theme="gazette"] {
  --max-w: 1480px;
}
#v5-root .prose, .md-body {
  line-height: 1.85;
  letter-spacing: 0.015em;
}`
  },
  {
    name: '柔和护眼卡片',
    code: `/* 减弱卡片对比度与投影，视觉更柔和 */
#v5-root .post-card, .card {
  border-radius: 14px !important;
  box-shadow: none !important;
}`
  },
  {
    name: '自定义主题强调色',
    code: `/* 覆盖主题强调色（支持任意 HEX/RGB） */
html[data-ui-theme="gazette"] {
  --cobalt: #7c3aed;
  --cobalt-hover: #6d28d9;
  --cobalt-soft: rgba(124, 58, 237, 0.12);
}
:root {
  --c-primary: #7c3aed;
}`
  },
  {
    name: '高对比度正文',
    code: `/* 提升帖子标题与正文清晰度 */
#v5-root .post-card-title, #v5-root .prose, .md-body {
  font-weight: 500;
  text-rendering: optimizeLegibility;
}`
  }
];

let systemDarkMq = null;
let systemMqBound = false;

function getStorage() {
  try {
    if (typeof window !== 'undefined' && window.localStorage) return window.localStorage;
  } catch { /* ignore */ }
  try {
    if (typeof localStorage !== 'undefined' && localStorage) return localStorage;
  } catch { /* ignore */ }
  return null;
}

export function isSafeMode() {
  try {
    if (typeof window === 'undefined' || !window.location) return false;
    return new URLSearchParams(window.location.search || '').get('safemode') === '1';
  } catch {
    return false;
  }
}

export function normalizeColorScheme(raw) {
  const v = String(raw || '').trim().toLowerCase();
  if (COLOR_SCHEMES.some((s) => s.id === v)) return v;
  return 'light';
}

export function resolveEffectiveScheme(scheme) {
  const norm = normalizeColorScheme(scheme);
  if (norm === 'auto') {
    const prefersDark = typeof window !== 'undefined'
      && typeof window.matchMedia === 'function'
      && window.matchMedia('(prefers-color-scheme: dark)').matches;
    return prefersDark ? 'dark' : 'light';
  }
  return norm;
}

export function getColorScheme() {
  const storage = getStorage();
  if (!storage) return 'light';
  try {
    return normalizeColorScheme(storage.getItem(COLOR_SCHEME_KEY));
  } catch {
    return 'light';
  }
}

export function defaultCustomAppearance() {
  return {
    enabled: true,
    bgColor: '',
    bgImage: '',
    bgOverlay: 0.72,
    fontScale: 100,
    contrast: 'normal',
    snippets: []
  };
}

function sanitizeColor(raw) {
  const s = String(raw || '').trim();
  if (!s) return '';
  if (/^#[0-9a-fA-F]{3,8}$/.test(s)) return s;
  if (/^(?:rgb|rgba|hsl|hsla)\([0-9.,%\s/+-]+\)$/i.test(s)) return s;
  return '';
}

function sanitizeBgUrl(raw) {
  const url = String(raw || '').trim();
  if (!url) return '';
  if (!((url.startsWith('/') && !url.startsWith('//')) || /^https?:\/\//i.test(url))) return '';
  return url.replace(/[\\"'()<>\s\r\n]/g, '');
}

export function loadCustomAppearance() {
  const base = defaultCustomAppearance();
  const storage = getStorage();
  if (!storage) return base;
  try {
    const raw = storage.getItem(CUSTOM_APPEARANCE_KEY);
    if (!raw) return base;
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object') return base;
    const snippets = Array.isArray(parsed.snippets)
      ? parsed.snippets
        .filter((s) => s && typeof s === 'object')
        .slice(0, 30)
        .map((s, idx) => ({
          id: String(s.id || `snip_${idx + 1}`),
          name: String(s.name || `CSS 片段 ${idx + 1}`).slice(0, 40),
          enabled: s.enabled !== false,
          code: String(s.code || '').slice(0, 20000)
        }))
      : [];
    const scale = Number(parsed.fontScale);
    const overlay = Number(parsed.bgOverlay);
    return {
      enabled: parsed.enabled !== false,
      bgColor: sanitizeColor(parsed.bgColor),
      bgImage: sanitizeBgUrl(parsed.bgImage),
      bgOverlay: Number.isFinite(overlay) ? Math.max(0, Math.min(0.95, overlay)) : 0.72,
      fontScale: Number.isFinite(scale) ? Math.max(85, Math.min(125, Math.round(scale))) : 100,
      contrast: ['soft', 'normal', 'high'].includes(parsed.contrast) ? parsed.contrast : 'normal',
      snippets
    };
  } catch {
    return base;
  }
}

export function compileCustomCss(cfg, effectiveScheme = 'light') {
  if (!cfg || !cfg.enabled || isSafeMode()) return '';
  const parts = [];
  const isDark = effectiveScheme === 'dark' || effectiveScheme === 'forest';
  const bgColor = sanitizeColor(cfg.bgColor);
  const bgImage = sanitizeBgUrl(cfg.bgImage);
  const fontScale = Number(cfg.fontScale) || 100;
  const overlay = Number.isFinite(Number(cfg.bgOverlay)) ? Math.max(0, Math.min(0.95, Number(cfg.bgOverlay))) : 0.72;

  if (bgColor) {
    parts.push(`html[data-ui-theme="gazette"] { --paper: ${bgColor}; }\n:root { --c-bg: ${bgColor}; }\nbody { background-color: ${bgColor} !important; }`);
  }
  if (bgImage) {
    const scrimRgb = isDark ? '15, 21, 32' : '247, 245, 239';
    parts.push(
      `body {\n`
      + `  background-image: linear-gradient(rgba(${scrimRgb}, ${overlay.toFixed(2)}), rgba(${scrimRgb}, ${overlay.toFixed(2)})), url("${bgImage}") !important;\n`
      + `  background-size: cover !important;\n`
      + `  background-position: center !important;\n`
      + `  background-attachment: fixed !important;\n`
      + `}`
    );
  }
  if (fontScale !== 100) {
    const px = (15 * fontScale / 100).toFixed(2);
    parts.push(`html[data-ui-theme="gazette"] body { font-size: ${px}px; }\n:root { --fs-md: ${px}px; }`);
  }
  if (cfg.contrast === 'high') {
    parts.push(isDark
      ? `html[data-ui-theme="gazette"] { --ink: #F8FAFC; --ink-soft: #DCE4F0; --ink-muted: #B0BDCE; }\n:root { --c-ink: #F8FAFC; --c-text: #F8FAFC; --c-text-soft: #DCE4F0; }`
      : `html[data-ui-theme="gazette"] { --ink: #071324; --ink-soft: #1F324D; --ink-muted: #475569; }\n:root { --c-ink: #071324; --c-text: #071324; --c-text-soft: #1F324D; }`);
  } else if (cfg.contrast === 'soft') {
    parts.push(isDark
      ? `html[data-ui-theme="gazette"] { --ink: #CBD5E1; --ink-soft: #94A3B8; }\n:root { --c-ink: #CBD5E1; --c-text: #CBD5E1; --c-text-soft: #94A3B8; }`
      : `html[data-ui-theme="gazette"] { --ink: #27384D; --ink-soft: #4B5D73; }\n:root { --c-ink: #27384D; --c-text: #27384D; --c-text-soft: #4B5D73; }`);
  }
  if (Array.isArray(cfg.snippets)) {
    for (const snip of cfg.snippets) {
      if (snip && snip.enabled && String(snip.code || '').trim()) {
        parts.push(`/* Snippet: ${String(snip.name || '').replace(/\*\//g, '')} */\n${snip.code}`);
      }
    }
  }
  return parts.join('\n\n');
}

export function applyCustomAppearance(cfg = loadCustomAppearance(), effectiveScheme = resolveEffectiveScheme(getColorScheme())) {
  if (typeof document === 'undefined') return;
  let styleEl = document.getElementById(CUSTOM_STYLE_ID);
  const css = compileCustomCss(cfg, effectiveScheme);
  if (!css) {
    if (styleEl) styleEl.textContent = '';
    return;
  }
  if (!styleEl) {
    styleEl = document.createElement('style');
    styleEl.id = CUSTOM_STYLE_ID;
    document.head.appendChild(styleEl);
  }
  styleEl.textContent = css;
}

export function saveCustomAppearance(nextCfg) {
  const storage = getStorage();
  const merged = Object.assign(defaultCustomAppearance(), nextCfg || {});
  if (storage) {
    try {
      storage.setItem(CUSTOM_APPEARANCE_KEY, JSON.stringify(merged));
    } catch { /* ignore */ }
  }
  const effective = resolveEffectiveScheme(getColorScheme());
  applyCustomAppearance(merged, effective);
  dispatchAppearanceChange();
  return merged;
}

export function applyColorScheme(scheme = getColorScheme()) {
  const pref = normalizeColorScheme(scheme);
  const effective = resolveEffectiveScheme(pref);
  const meta = COLOR_SCHEMES.find((s) => s.id === effective) || COLOR_SCHEMES[0];
  const isDark = Boolean(meta.isDark);
  if (typeof document !== 'undefined' && document.documentElement) {
    document.documentElement.setAttribute('data-color-scheme', effective);
    document.documentElement.setAttribute('data-color-pref', pref);
    document.documentElement.setAttribute('data-color-mode', isDark ? 'dark' : 'light');
    const tc = document.querySelector('meta[name="theme-color"]');
    if (tc) tc.setAttribute('content', meta.themeColor);
    const cs = document.querySelector('meta[name="color-scheme"]');
    if (cs) cs.setAttribute('content', isDark ? 'dark' : 'light');
  }
  applyCustomAppearance(loadCustomAppearance(), effective);
  return { pref, effective, isDark };
}

function dispatchAppearanceChange() {
  if (typeof window === 'undefined' || typeof window.dispatchEvent !== 'function') return;
  const EventCtor = window.CustomEvent || (typeof CustomEvent === 'function' ? CustomEvent : null);
  if (!EventCtor) return;
  const pref = getColorScheme();
  const effective = resolveEffectiveScheme(pref);
  window.dispatchEvent(new EventCtor('aif:appearancechange', {
    detail: { pref, effective, isDark: effective === 'dark' || effective === 'forest' }
  }));
}

export function setColorScheme(scheme) {
  const pref = normalizeColorScheme(scheme);
  const storage = getStorage();
  if (storage) {
    try { storage.setItem(COLOR_SCHEME_KEY, pref); } catch { /* ignore */ }
  }
  const result = applyColorScheme(pref);
  dispatchAppearanceChange();
  return result;
}

export function toggleDarkMode() {
  const cur = resolveEffectiveScheme(getColorScheme());
  return setColorScheme(cur === 'dark' || cur === 'forest' ? 'light' : 'dark');
}

export function initAppearance() {
  const res = applyColorScheme(getColorScheme());
  if (!systemMqBound && typeof window !== 'undefined' && typeof window.matchMedia === 'function') {
    systemMqBound = true;
    systemDarkMq = window.matchMedia('(prefers-color-scheme: dark)');
    const onSystemChange = () => {
      if (getColorScheme() === 'auto') {
        applyColorScheme('auto');
        dispatchAppearanceChange();
      }
    };
    if (typeof systemDarkMq.addEventListener === 'function') systemDarkMq.addEventListener('change', onSystemChange);
    else if (typeof systemDarkMq.addListener === 'function') systemDarkMq.addListener(onSystemChange);
  }
  return res;
}
