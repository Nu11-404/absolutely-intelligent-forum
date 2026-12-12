/**
 * public/js/state.js
 * 全局 UI 状态管理：双版式主题切换（'gazette' 纸墨专栏 V5 / 'classic' 经典蓝白复古）。
 */

import { initAppearance } from './utils/appearance.js';

const UI_THEME_KEY = 'aif_ui_theme';
const DEFAULT_UI_THEME = 'gazette';
let fallbackTheme = DEFAULT_UI_THEME;

function normalizeUiTheme(theme) {
  return String(theme || '').trim().toLowerCase() === 'classic' ? 'classic' : 'gazette';
}

function getStorage() {
  try {
    if (typeof window !== 'undefined' && window.localStorage) return window.localStorage;
  } catch (error) {
    /* 忽略受限环境访问异常 */
  }
  try {
    if (typeof localStorage !== 'undefined' && localStorage) return localStorage;
  } catch (error) {
    /* 忽略受限环境访问异常 */
  }
  return null;
}

function applyUiTheme(theme) {
  const next = normalizeUiTheme(theme);
  fallbackTheme = next;
  if (typeof document !== 'undefined') {
    if (document.documentElement) {
      document.documentElement.setAttribute('data-ui-theme', next);
    }
    if (document.body) {
      document.body.classList.toggle('theme-gazette', next === 'gazette');
    }
  }
  return next;
}

/** 读取当前 UI 主题（默认 'gazette'） */
export function getUiTheme() {
  const storage = getStorage();
  if (storage) {
    try {
      const saved = storage.getItem(UI_THEME_KEY);
      if (saved === 'classic' || saved === 'gazette') return saved;
      if (saved) return normalizeUiTheme(saved);
      return DEFAULT_UI_THEME;
    } catch (error) {
      return fallbackTheme;
    }
  }
  return fallbackTheme;
}

/** 设置并应用 UI 主题，持久化到 localStorage 并派发 aif:themechange 事件 */
export function setUiTheme(theme) {
  const next = applyUiTheme(theme);
  const storage = getStorage();
  if (storage) {
    try {
      storage.setItem(UI_THEME_KEY, next);
    } catch (error) {
      /* 隐私模式下忽略存储异常 */
    }
  }
  if (typeof window !== 'undefined' && typeof window.dispatchEvent === 'function') {
    const EventCtor = window.CustomEvent || (typeof CustomEvent === 'function' ? CustomEvent : null);
    if (EventCtor) {
      window.dispatchEvent(new EventCtor('aif:themechange', { detail: { theme: next } }));
    }
  }
  return next;
}

/** 在 'gazette' 与 'classic' 之间切换并返回新主题 */
export function toggleUiTheme() {
  return setUiTheme(getUiTheme() === 'gazette' ? 'classic' : 'gazette');
}

/** 启动时应用当前 UI 主题到 documentElement 与 body，并初始化配色与自定义 CSS */
export function initUiTheme() {
  const theme = applyUiTheme(getUiTheme());
  initAppearance();
  return theme;
}
