/**
 * src/utils/speechFrame.js
 * 发言背板装扮配置（users.speech_frame_json）的严格校验、清洗与解析。
 * 只允许白名单枚举、HEX 颜色、有界数值与安全图片 URL，杜绝任何 CSS 注入或 XSS 风险。
 */
import { badRequest } from './response.js';

const HEX_COLOR_RE = /^#[0-9A-Fa-f]{6}$/;

const PRESETS = new Set([
  'none', 'xuan-cloud', 'celadon-grid', 'vermilion-seal', 'sakura-letter',
  'starlight-orbit', 'aurora-mist', 'bamboo-scroll', 'pixel-arcade', 'gilded-ink'
]);
const BG_TYPES = new Set(['default', 'solid', 'linear', 'radial']);
const PATTERNS = new Set([
  'none', 'dots', 'grid', 'diagonal', 'checker',
  'waves', 'stars', 'floral', 'circuit', 'paper-grain'
]);
const IMAGE_FITS = new Set(['cover', 'contain', 'repeat', 'stretch']);
const DRAW_FITS = new Set(['cover', 'contain', 'stretch']);
const BORDER_STYLES = new Set(['none', 'solid', 'dashed', 'dotted', 'double']);
const CORNER_ACCENTS = new Set(['none', 'brackets', 'ribbon', 'dots', 'seal', 'sparkles']);

const MAX_JSON_BYTES = 4096;

function clampNum(value, min, max, fallback, decimals = 0) {
  const num = Number(value);
  if (!Number.isFinite(num)) return fallback;
  const clamped = Math.min(max, Math.max(min, num));
  if (decimals <= 0) return Math.round(clamped);
  const factor = 10 ** decimals;
  return Math.round(clamped * factor) / factor;
}

function pickEnum(value, allowed, fallback) {
  return typeof value === 'string' && allowed.has(value) ? value : fallback;
}

function pickColor(value, fallback, { allowEmpty = false } = {}) {
  if (value === null || value === undefined || value === '') {
    return allowEmpty ? '' : fallback;
  }
  if (typeof value !== 'string') return allowEmpty ? '' : fallback;
  const trimmed = value.trim();
  if (!trimmed) return allowEmpty ? '' : fallback;
  if (HEX_COLOR_RE.test(trimmed)) return trimmed.toUpperCase();
  return allowEmpty ? '' : fallback;
}

function validateSafeImageUrl(raw, label, { throwOnInvalid = true } = {}) {
  if (raw === null || raw === undefined || raw === '') return '';
  if (typeof raw !== 'string') {
    if (throwOnInvalid) throw badRequest(`${label}格式无效`, 'INVALID_SPEECH_FRAME');
    return '';
  }
  const url = raw.trim();
  if (!url) return '';
  if (url.length > 500) {
    if (throwOnInvalid) throw badRequest(`${label}长度超过限制`, 'INVALID_SPEECH_FRAME');
    return '';
  }
  const isInternal = url.startsWith('/api/media/') && !url.includes('..') && !/[\s"'<>\\()]/.test(url);
  const isHttp = /^https?:\/\/[^\s"'<>\\()]+$/i.test(url);
  if (!isInternal && !isHttp) {
    if (throwOnInvalid) throw badRequest(`${label}仅支持站内媒体或合法 http(s) 图片链接`, 'INVALID_SPEECH_FRAME');
    return '';
  }
  return url;
}

function normalizeObject(raw, { throwOnInvalid = true } = {}) {
  if (raw === null || raw === undefined) return null;
  if (typeof raw !== 'object' || Array.isArray(raw)) {
    if (throwOnInvalid) throw badRequest('发言背板配置必须为对象或 null', 'INVALID_SPEECH_FRAME');
    return null;
  }
  if (raw.enabled === false) return null;

  const clean = {
    version: 1,
    enabled: true,
    preset: pickEnum(raw.preset, PRESETS, 'none'),
    bgType: pickEnum(raw.bgType, BG_TYPES, 'default'),
    bgColor: pickColor(raw.bgColor, '#FFFDF8'),
    bgColor2: pickColor(raw.bgColor2, '#F3EFE4'),
    bgColor3: pickColor(raw.bgColor3, '', { allowEmpty: true }),
    bgAngle: clampNum(raw.bgAngle, 0, 360, 135),
    pattern: pickEnum(raw.pattern, PATTERNS, 'none'),
    patternColor: pickColor(raw.patternColor, '#1E40AF'),
    patternOpacity: clampNum(raw.patternOpacity, 0, 0.6, 0.14, 2),
    patternScale: clampNum(raw.patternScale, 0.5, 2.5, 1, 2),
    imageUrl: validateSafeImageUrl(raw.imageUrl, '背板图片地址', { throwOnInvalid }),
    imageFit: pickEnum(raw.imageFit, IMAGE_FITS, 'cover'),
    imageZoom: clampNum(raw.imageZoom, 50, 250, 100),
    imagePosX: clampNum(raw.imagePosX, 0, 100, 50),
    imagePosY: clampNum(raw.imagePosY, 0, 100, 50),
    imageOpacity: clampNum(raw.imageOpacity, 0, 1, 0.9, 2),
    imageBlur: clampNum(raw.imageBlur, 0, 16, 0),
    drawImageUrl: validateSafeImageUrl(raw.drawImageUrl, '手绘背板图层地址', { throwOnInvalid }),
    drawFit: pickEnum(raw.drawFit, DRAW_FITS, 'cover'),
    drawOpacity: clampNum(raw.drawOpacity, 0, 1, 1, 2),
    borderStyle: pickEnum(raw.borderStyle, BORDER_STYLES, 'solid'),
    borderWidth: clampNum(raw.borderWidth, 0, 8, 1),
    borderColor: pickColor(raw.borderColor, '#DED8CA'),
    borderRadius: clampNum(raw.borderRadius, 0, 28, 14),
    shadowColor: pickColor(raw.shadowColor, '#0F2744'),
    shadowStrength: clampNum(raw.shadowStrength, 0, 100, 0),
    innerGlowColor: pickColor(raw.innerGlowColor, '', { allowEmpty: true }),
    innerGlowSize: clampNum(raw.innerGlowSize, 0, 36, 0),
    cornerAccent: pickEnum(raw.cornerAccent, CORNER_ACCENTS, 'none'),
    cornerColor: pickColor(raw.cornerColor, '#C24135'),
    readabilityVeil: clampNum(raw.readabilityVeil, 0, 0.95, 0.65, 2),
    veilColor: pickColor(raw.veilColor, '#FFFDF8')
  };

  // 若全部视觉开关均为默认无装饰，则视为关闭
  const hasVisual =
    clean.preset !== 'none' ||
    clean.bgType !== 'default' ||
    clean.pattern !== 'none' ||
    Boolean(clean.imageUrl) ||
    Boolean(clean.drawImageUrl) ||
    clean.borderStyle !== 'solid' ||
    clean.borderWidth !== 1 ||
    clean.borderColor !== '#DED8CA' ||
    clean.borderRadius !== 14 ||
    clean.shadowStrength > 0 ||
    (Boolean(clean.innerGlowColor) && clean.innerGlowSize > 0) ||
    clean.cornerAccent !== 'none';

  return hasVisual ? clean : null;
}

/** 写入前严格校验，返回规范化对象或 null（用于清空） */
export function sanitizeSpeechFrame(raw) {
  const clean = normalizeObject(raw, { throwOnInvalid: true });
  if (!clean) return null;
  const serialized = JSON.stringify(clean);
  if (serialized.length > MAX_JSON_BYTES) {
    throw badRequest('发言背板配置体积过大', 'INVALID_SPEECH_FRAME');
  }
  return clean;
}

/** 读取数据库 JSON 列（Fail-Open，损坏时返回 null） */
export function parseSpeechFrame(rawJson) {
  if (!rawJson) return null;
  try {
    const parsed = typeof rawJson === 'string' ? JSON.parse(rawJson) : rawJson;
    return normalizeObject(parsed, { throwOnInvalid: false });
  } catch {
    return null;
  }
}
