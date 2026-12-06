/**
 * public/js/v5/speechFrame.js
 * V5 发言背板装扮：预制图案库、安全 SVG 纹样构造器与统一背板渲染器。
 * 严格遵循边界：只装饰发言卡片与评论楼层的背板容器，不修改系统已有文字区域的排版与内容。
 */

const HEX_RE = /^#[0-9A-Fa-f]{6}$/;

export const DEFAULT_SPEECH_FRAME = Object.freeze({
  version: 1,
  enabled: false,
  preset: 'none',
  bgType: 'default',
  bgColor: '#FFFDF8',
  bgColor2: '#F0ECE0',
  bgColor3: '',
  bgAngle: 135,
  pattern: 'none',
  patternColor: '#1E40AF',
  patternOpacity: 0.14,
  patternScale: 1,
  imageUrl: '',
  imageFit: 'cover',
  imageZoom: 100,
  imagePosX: 50,
  imagePosY: 50,
  imageOpacity: 0.9,
  imageBlur: 0,
  drawImageUrl: '',
  drawFit: 'cover',
  drawOpacity: 1,
  borderStyle: 'solid',
  borderWidth: 1,
  borderColor: '#DED8CA',
  borderRadius: 14,
  shadowColor: '#0F2744',
  shadowStrength: 0,
  innerGlowColor: '',
  innerGlowSize: 0,
  cornerAccent: 'none',
  cornerColor: '#C24135',
  readabilityVeil: 0.65,
  veilColor: '#FFFDF8'
});

export const SPEECH_FRAME_PATTERNS = [
  { id: 'none', label: '无纹样' },
  { id: 'dots', label: '波点星砂' },
  { id: 'grid', label: '方格信笺' },
  { id: 'diagonal', label: '斜纹织锦' },
  { id: 'checker', label: '格纹亚麻' },
  { id: 'waves', label: '海波祥云' },
  { id: 'stars', label: '星芒点缀' },
  { id: 'floral', label: '花瓣暗纹' },
  { id: 'circuit', label: '几何脉络' },
  { id: 'paper-grain', label: '宣纸丝缕' }
];

export const SPEECH_FRAME_PRESETS = [
  {
    id: 'none',
    name: '默认素笺',
    tagline: '系统原生卡片背板',
    config: { ...DEFAULT_SPEECH_FRAME, enabled: false }
  },
  {
    id: 'xuan-cloud',
    name: '宣纸云纹',
    tagline: '暖米宣纸 · 淡墨海波',
    config: {
      ...DEFAULT_SPEECH_FRAME,
      enabled: true,
      preset: 'xuan-cloud',
      bgType: 'linear',
      bgColor: '#FFFDF6',
      bgColor2: '#F5EFE0',
      bgColor3: '',
      bgAngle: 140,
      pattern: 'waves',
      patternColor: '#8B7355',
      patternOpacity: 0.16,
      patternScale: 1.1,
      borderStyle: 'solid',
      borderWidth: 1,
      borderColor: '#D4C3A3',
      borderRadius: 14,
      shadowColor: '#5B4631',
      shadowStrength: 18,
      innerGlowColor: '#FFF8E7',
      innerGlowSize: 16,
      cornerAccent: 'brackets',
      cornerColor: '#8B5E34',
      readabilityVeil: 0.35,
      veilColor: '#FFFDF8'
    }
  },
  {
    id: 'celadon-grid',
    name: '青瓷信笺',
    tagline: '釉青柔渐 · 细格素笺',
    config: {
      ...DEFAULT_SPEECH_FRAME,
      enabled: true,
      preset: 'celadon-grid',
      bgType: 'linear',
      bgColor: '#F4FBF8',
      bgColor2: '#E3F3EE',
      bgColor3: '',
      bgAngle: 125,
      pattern: 'grid',
      patternColor: '#0F766E',
      patternOpacity: 0.14,
      patternScale: 1,
      borderStyle: 'double',
      borderWidth: 3,
      borderColor: '#78B9AE',
      borderRadius: 14,
      shadowColor: '#0F766E',
      shadowStrength: 16,
      innerGlowColor: '#CCFBF1',
      innerGlowSize: 12,
      cornerAccent: 'dots',
      cornerColor: '#0F766E',
      readabilityVeil: 0.3,
      veilColor: '#FAFEFC'
    }
  },
  {
    id: 'vermilion-seal',
    name: '朱砂印边',
    tagline: '象牙古笺 · 朱印角框',
    config: {
      ...DEFAULT_SPEECH_FRAME,
      enabled: true,
      preset: 'vermilion-seal',
      bgType: 'linear',
      bgColor: '#FFFBF7',
      bgColor2: '#FCEEE9',
      bgColor3: '',
      bgAngle: 155,
      pattern: 'diagonal',
      patternColor: '#C24135',
      patternOpacity: 0.1,
      patternScale: 1.15,
      borderStyle: 'dashed',
      borderWidth: 2,
      borderColor: '#D47B72',
      borderRadius: 12,
      shadowColor: '#C24135',
      shadowStrength: 16,
      innerGlowColor: '#FFE4DF',
      innerGlowSize: 14,
      cornerAccent: 'seal',
      cornerColor: '#C24135',
      readabilityVeil: 0.38,
      veilColor: '#FFFDFB'
    }
  },
  {
    id: 'sakura-letter',
    name: '樱吹花笺',
    tagline: '柔粉花影 · 暖春信纸',
    config: {
      ...DEFAULT_SPEECH_FRAME,
      enabled: true,
      preset: 'sakura-letter',
      bgType: 'linear',
      bgColor: '#FFF8FA',
      bgColor2: '#FDE7F0',
      bgColor3: '#FFF4E8',
      bgAngle: 130,
      pattern: 'floral',
      patternColor: '#DB2777',
      patternOpacity: 0.16,
      patternScale: 1.1,
      borderStyle: 'solid',
      borderWidth: 2,
      borderColor: '#F3B4CC',
      borderRadius: 18,
      shadowColor: '#DB2777',
      shadowStrength: 18,
      innerGlowColor: '#FCE7F3',
      innerGlowSize: 18,
      cornerAccent: 'sparkles',
      cornerColor: '#E11D74',
      readabilityVeil: 0.32,
      veilColor: '#FFFBFD'
    }
  },
  {
    id: 'starlight-orbit',
    name: '星轨蓝笺',
    tagline: '靛蓝星尘 · 静谧星图',
    config: {
      ...DEFAULT_SPEECH_FRAME,
      enabled: true,
      preset: 'starlight-orbit',
      bgType: 'radial',
      bgColor: '#F3F7FF',
      bgColor2: '#DFE9FF',
      bgColor3: '#EAE7FF',
      bgAngle: 135,
      pattern: 'stars',
      patternColor: '#1E40AF',
      patternOpacity: 0.2,
      patternScale: 1.05,
      borderStyle: 'solid',
      borderWidth: 2,
      borderColor: '#93B4F5',
      borderRadius: 16,
      shadowColor: '#1E40AF',
      shadowStrength: 24,
      innerGlowColor: '#BFDBFE',
      innerGlowSize: 18,
      cornerAccent: 'sparkles',
      cornerColor: '#1E40AF',
      readabilityVeil: 0.28,
      veilColor: '#F9FBFF'
    }
  },
  {
    id: 'aurora-mist',
    name: '极光薄雾',
    tagline: '青靛紫三色流光',
    config: {
      ...DEFAULT_SPEECH_FRAME,
      enabled: true,
      preset: 'aurora-mist',
      bgType: 'linear',
      bgColor: '#ECFEFF',
      bgColor2: '#EEF2FF',
      bgColor3: '#FAF5FF',
      bgAngle: 115,
      pattern: 'dots',
      patternColor: '#6366F1',
      patternOpacity: 0.14,
      patternScale: 1.1,
      borderStyle: 'solid',
      borderWidth: 2,
      borderColor: '#A5B4FC',
      borderRadius: 20,
      shadowColor: '#4F46E5',
      shadowStrength: 22,
      innerGlowColor: '#E0E7FF',
      innerGlowSize: 22,
      cornerAccent: 'ribbon',
      cornerColor: '#6366F1',
      readabilityVeil: 0.26,
      veilColor: '#FFFFFF'
    }
  },
  {
    id: 'bamboo-scroll',
    name: '竹韵书卷',
    tagline: '淡竹清风 · 宣纸丝缕',
    config: {
      ...DEFAULT_SPEECH_FRAME,
      enabled: true,
      preset: 'bamboo-scroll',
      bgType: 'linear',
      bgColor: '#F9FCF5',
      bgColor2: '#EBF4DF',
      bgColor3: '',
      bgAngle: 165,
      pattern: 'paper-grain',
      patternColor: '#4D7C0F',
      patternOpacity: 0.18,
      patternScale: 1,
      borderStyle: 'solid',
      borderWidth: 2,
      borderColor: '#A3C47C',
      borderRadius: 10,
      shadowColor: '#3F6212',
      shadowStrength: 15,
      innerGlowColor: '#ECFCCB',
      innerGlowSize: 14,
      cornerAccent: 'brackets',
      cornerColor: '#4D7C0F',
      readabilityVeil: 0.3,
      veilColor: '#FCFEF9'
    }
  },
  {
    id: 'pixel-arcade',
    name: '几何回路',
    tagline: '利落边框 · 电子脉冲',
    config: {
      ...DEFAULT_SPEECH_FRAME,
      enabled: true,
      preset: 'pixel-arcade',
      bgType: 'linear',
      bgColor: '#F5F7FA',
      bgColor2: '#E6EEF8',
      bgColor3: '',
      bgAngle: 90,
      pattern: 'circuit',
      patternColor: '#0284C7',
      patternOpacity: 0.18,
      patternScale: 1.15,
      borderStyle: 'solid',
      borderWidth: 2,
      borderColor: '#38BDF8',
      borderRadius: 6,
      shadowColor: '#0369A1',
      shadowStrength: 26,
      innerGlowColor: '#BAE6FD',
      innerGlowSize: 12,
      cornerAccent: 'brackets',
      cornerColor: '#0284C7',
      readabilityVeil: 0.34,
      veilColor: '#F8FBFF'
    }
  },
  {
    id: 'gilded-ink',
    name: '鎏金华笺',
    tagline: '暖金描边 · 雅致双线',
    config: {
      ...DEFAULT_SPEECH_FRAME,
      enabled: true,
      preset: 'gilded-ink',
      bgType: 'linear',
      bgColor: '#FFFDF4',
      bgColor2: '#FAF0D1',
      bgColor3: '#FFF9E8',
      bgAngle: 145,
      pattern: 'checker',
      patternColor: '#B45309',
      patternOpacity: 0.1,
      patternScale: 1.2,
      borderStyle: 'double',
      borderWidth: 4,
      borderColor: '#D4A037',
      borderRadius: 16,
      shadowColor: '#92400E',
      shadowStrength: 22,
      innerGlowColor: '#FEF3C7',
      innerGlowSize: 20,
      cornerAccent: 'seal',
      cornerColor: '#B45309',
      readabilityVeil: 0.3,
      veilColor: '#FFFDF7'
    }
  }
];

function clampNum(v, min, max, fallback, decimals = 0) {
  const n = Number(v);
  if (!Number.isFinite(n)) return fallback;
  const c = Math.min(max, Math.max(min, n));
  if (decimals <= 0) return Math.round(c);
  const f = 10 ** decimals;
  return Math.round(c * f) / f;
}

export function safeHex(value, fallback, { allowEmpty = false } = {}) {
  if (value === null || value === undefined || value === '') return allowEmpty ? '' : fallback;
  const s = String(value).trim();
  if (HEX_RE.test(s)) return s.toUpperCase();
  return allowEmpty ? '' : fallback;
}

function hexToRgba(hex, alpha) {
  const clean = safeHex(hex, '#0F2744');
  const r = parseInt(clean.slice(1, 3), 16);
  const g = parseInt(clean.slice(3, 5), 16);
  const b = parseInt(clean.slice(5, 7), 16);
  const a = clampNum(alpha, 0, 1, 1, 3);
  return `rgba(${r}, ${g}, ${b}, ${a})`;
}

export function safeFrameMediaUrl(raw, { allowBlob = false } = {}) {
  if (!raw || typeof raw !== 'string') return '';
  const url = raw.trim();
  if (!url || url.length > 500 || /[\s"'<>\\()]/.test(url)) return '';
  if (url.startsWith('/api/media/') && !url.includes('..')) return url;
  if (/^https?:\/\//i.test(url)) return url;
  if (allowBlob && (url.startsWith('blob:') || url.startsWith('data:image/png;base64,') || url.startsWith('data:image/webp;base64,'))) {
    return url;
  }
  return '';
}

function escAttr(str) {
  return String(str || '')
    .replace(/&/g, '&amp;')
    .replace(/"/g, '&quot;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

export function normalizeSpeechFrame(raw, { allowBlob = false } = {}) {
  if (!raw || typeof raw !== 'object' || raw.enabled === false) {
    return { ...DEFAULT_SPEECH_FRAME, enabled: false };
  }
  const presetIds = new Set(SPEECH_FRAME_PRESETS.map((p) => p.id));
  const patternIds = new Set(SPEECH_FRAME_PATTERNS.map((p) => p.id));
  const pick = (val, set, fb) => (typeof val === 'string' && set.has(val) ? val : fb);

  return {
    version: 1,
    enabled: true,
    preset: pick(raw.preset, presetIds, 'none'),
    bgType: pick(raw.bgType, new Set(['default', 'solid', 'linear', 'radial']), 'default'),
    bgColor: safeHex(raw.bgColor, '#FFFDF8'),
    bgColor2: safeHex(raw.bgColor2, '#F0ECE0'),
    bgColor3: safeHex(raw.bgColor3, '', { allowEmpty: true }),
    bgAngle: clampNum(raw.bgAngle, 0, 360, 135),
    pattern: pick(raw.pattern, patternIds, 'none'),
    patternColor: safeHex(raw.patternColor, '#1E40AF'),
    patternOpacity: clampNum(raw.patternOpacity, 0, 0.6, 0.14, 2),
    patternScale: clampNum(raw.patternScale, 0.5, 2.5, 1, 2),
    imageUrl: safeFrameMediaUrl(raw.imageUrl, { allowBlob }),
    imageFit: pick(raw.imageFit, new Set(['cover', 'contain', 'repeat', 'stretch']), 'cover'),
    imageZoom: clampNum(raw.imageZoom, 50, 250, 100),
    imagePosX: clampNum(raw.imagePosX, 0, 100, 50),
    imagePosY: clampNum(raw.imagePosY, 0, 100, 50),
    imageOpacity: clampNum(raw.imageOpacity, 0, 1, 0.9, 2),
    imageBlur: clampNum(raw.imageBlur, 0, 16, 0),
    drawImageUrl: safeFrameMediaUrl(raw.drawImageUrl, { allowBlob }),
    drawFit: pick(raw.drawFit, new Set(['cover', 'contain', 'stretch']), 'cover'),
    drawOpacity: clampNum(raw.drawOpacity, 0, 1, 1, 2),
    borderStyle: pick(raw.borderStyle, new Set(['none', 'solid', 'dashed', 'dotted', 'double']), 'solid'),
    borderWidth: clampNum(raw.borderWidth, 0, 8, 1),
    borderColor: safeHex(raw.borderColor, '#DED8CA'),
    borderRadius: clampNum(raw.borderRadius, 0, 28, 14),
    shadowColor: safeHex(raw.shadowColor, '#0F2744'),
    shadowStrength: clampNum(raw.shadowStrength, 0, 100, 0),
    innerGlowColor: safeHex(raw.innerGlowColor, '', { allowEmpty: true }),
    innerGlowSize: clampNum(raw.innerGlowSize, 0, 36, 0),
    cornerAccent: pick(raw.cornerAccent, new Set(['none', 'brackets', 'ribbon', 'dots', 'seal', 'sparkles']), 'none'),
    cornerColor: safeHex(raw.cornerColor, '#C24135'),
    readabilityVeil: clampNum(raw.readabilityVeil, 0, 0.95, 0.65, 2),
    veilColor: safeHex(raw.veilColor, '#FFFDF8')
  };
}

export function isSpeechFrameActive(frame) {
  if (!frame || !frame.enabled) return false;
  return (
    frame.preset !== 'none' ||
    frame.bgType !== 'default' ||
    frame.pattern !== 'none' ||
    Boolean(frame.imageUrl) ||
    Boolean(frame.drawImageUrl) ||
    frame.borderStyle !== 'solid' ||
    frame.borderWidth !== 1 ||
    frame.borderColor !== '#DED8CA' ||
    frame.borderRadius !== 14 ||
    frame.shadowStrength > 0 ||
    (Boolean(frame.innerGlowColor) && frame.innerGlowSize > 0) ||
    frame.cornerAccent !== 'none'
  );
}

/** 根据白名单纹样枚举与 HEX 色值构造安全的内联 SVG data URI */
export function buildPatternTile(pattern, color, scale = 1) {
  const c = safeHex(color, '#1E40AF');
  const s = clampNum(scale, 0.5, 2.5, 1, 2);
  let w = 28;
  let h = 28;
  let inner = '';

  switch (pattern) {
    case 'dots':
      w = 24; h = 24;
      inner = `<circle cx="5" cy="5" r="1.8" fill="${c}"/><circle cx="17" cy="17" r="1.4" fill="${c}"/>`;
      break;
    case 'grid':
      w = 26; h = 26;
      inner = `<path d="M 26 0 L 0 0 0 26" fill="none" stroke="${c}" stroke-width="1"/>`;
      break;
    case 'diagonal':
      w = 20; h = 20;
      inner = `<path d="M-4,20 L20,-4 M-4,4 L4,-4 M16,24 L24,16" fill="none" stroke="${c}" stroke-width="1.2"/>`;
      break;
    case 'checker':
      w = 32; h = 32;
      inner = `<rect x="0" y="0" width="16" height="16" fill="${c}" opacity="0.45"/><rect x="16" y="16" width="16" height="16" fill="${c}" opacity="0.45"/>`;
      break;
    case 'waves':
      w = 48; h = 24;
      inner = `<path d="M0 24 Q12 12 24 24 T48 24 M-24 24 Q-12 12 0 24 M0 12 Q12 0 24 12 T48 12" fill="none" stroke="${c}" stroke-width="1.2"/>`;
      break;
    case 'stars':
      w = 56; h = 56;
      inner = `<path d="M14 6 L15.7 12.3 L22 14 L15.7 15.7 L14 22 L12.3 15.7 L6 14 L12.3 12.3 Z" fill="${c}"/><path d="M42 36 L43 39.5 L46.5 40.5 L43 41.5 L42 45 L41 41.5 L37.5 40.5 L41 39.5 Z" fill="${c}" opacity="0.8"/><circle cx="44" cy="12" r="1.5" fill="${c}" opacity="0.7"/><circle cx="14" cy="44" r="1.2" fill="${c}" opacity="0.6"/>`;
      break;
    case 'floral':
      w = 52; h = 52;
      inner = `<g fill="none" stroke="${c}" stroke-width="1.15" opacity="0.9"><circle cx="15" cy="15" r="2.2"/><ellipse cx="15" cy="9.5" rx="2.4" ry="4"/><ellipse cx="15" cy="20.5" rx="2.4" ry="4"/><ellipse cx="9.5" cy="15" rx="4" ry="2.4"/><ellipse cx="20.5" cy="15" rx="4" ry="2.4"/></g><circle cx="40" cy="39" r="2.2" fill="${c}" opacity="0.5"/><circle cx="38" cy="14" r="1.3" fill="${c}" opacity="0.45"/>`;
      break;
    case 'circuit':
      w = 56; h = 56;
      inner = `<path d="M0 14 H18 L26 22 H42 M26 22 V42 L34 50 H56 M14 56 V36 L8 30" fill="none" stroke="${c}" stroke-width="1.15"/><circle cx="42" cy="22" r="2.5" fill="none" stroke="${c}" stroke-width="1.2"/><circle cx="8" cy="30" r="2.2" fill="${c}"/>`;
      break;
    case 'paper-grain':
      w = 36; h = 36;
      inner = `<path d="M0 9 H36 M0 27 H36 M9 0 V36" fill="none" stroke="${c}" stroke-width="0.7" stroke-dasharray="6 4"/><circle cx="24" cy="18" r="1" fill="${c}" opacity="0.55"/>`;
      break;
    default:
      return null;
  }

  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}">${inner}</svg>`;
  return {
    uri: `url("data:image/svg+xml,${encodeURIComponent(svg)}")`,
    size: `${Math.round(w * s)}px ${Math.round(h * s)}px`
  };
}

function buildBgCss(f) {
  if (f.bgType === 'solid') return f.bgColor;
  if (f.bgType === 'linear') {
    const stops = f.bgColor3 ? `${f.bgColor} 0%, ${f.bgColor2} 52%, ${f.bgColor3} 100%` : `${f.bgColor} 0%, ${f.bgColor2} 100%`;
    return `linear-gradient(${f.bgAngle}deg, ${stops})`;
  }
  if (f.bgType === 'radial') {
    const stops = f.bgColor3 ? `${f.bgColor} 0%, ${f.bgColor2} 55%, ${f.bgColor3} 100%` : `${f.bgColor} 0%, ${f.bgColor2} 100%`;
    return `radial-gradient(circle at 22% 18%, ${stops})`;
  }
  return '';
}

function buildCornerHtml(cornerAccent, cornerColor) {
  if (!cornerAccent || cornerAccent === 'none') return '';
  const c = safeHex(cornerColor, '#C24135');
  const cls = `sf-layer-corners sf-corner-${cornerAccent}`;
  if (cornerAccent === 'sparkles') {
    return `<div class="${cls}" style="--sf-corner-color:${c}" aria-hidden="true">
      <span class="sf-corner-tl">✦</span>
      <span class="sf-corner-tr">✧</span>
      <span class="sf-corner-bl">✧</span>
      <span class="sf-corner-br">✦</span>
    </div>`;
  }
  return `<div class="${cls}" style="--sf-corner-color:${c}" aria-hidden="true">
    <span class="sf-corner-tl"></span>
    <span class="sf-corner-tr"></span>
    <span class="sf-corner-bl"></span>
    <span class="sf-corner-br"></span>
  </div>`;
}

/**
 * 构建发言背板的完整视觉输出（仅用于背板容器与底衬，绝不改动系统文字区）。
 * @returns {{ active: boolean, cardStyle: string, backdropHtml: string, frame: object }}
 */
export function buildSpeechFrameVisual(rawFrame, { allowBlob = false } = {}) {
  const frame = normalizeSpeechFrame(rawFrame, { allowBlob });
  if (!isSpeechFrameActive(frame)) {
    return { active: false, cardStyle: '', backdropHtml: '', frame };
  }

  // Host border / radius / shadow CSS variables
  const borderCss = frame.borderStyle === 'none' || frame.borderWidth <= 0
    ? '1px solid transparent'
    : `${frame.borderWidth}px ${frame.borderStyle} ${frame.borderColor}`;

  const shadows = [];
  if (frame.shadowStrength > 0) {
    const blur = Math.round(10 + frame.shadowStrength * 0.28);
    const y = Math.round(3 + frame.shadowStrength * 0.08);
    const alpha = clampNum(0.06 + frame.shadowStrength * 0.0032, 0.06, 0.4, 0.16, 3);
    shadows.push(`0 ${y}px ${blur}px ${hexToRgba(frame.shadowColor, alpha)}`);
  }
  if (frame.innerGlowColor && frame.innerGlowSize > 0) {
    shadows.push(`inset 0 0 ${frame.innerGlowSize}px ${hexToRgba(frame.innerGlowColor, 0.55)}`);
  }
  const shadowCss = shadows.length ? shadows.join(', ') : 'var(--shadow-card)';

  const cardStyle = [
    `--sf-border:${borderCss}`,
    `--sf-radius:${frame.borderRadius}px`,
    `--sf-shadow:${shadowCss}`
  ].join(';');

  // Layer 1: Background base color / gradient
  const bgCss = buildBgCss(frame);
  const bgLayer = bgCss
    ? `<div class="sf-layer-bg" style="background:${bgCss}"></div>`
    : '';

  // Layer 2: Vector pattern overlay
  let patternLayer = '';
  if (frame.pattern !== 'none' && frame.patternOpacity > 0) {
    const tile = buildPatternTile(frame.pattern, frame.patternColor, frame.patternScale);
    if (tile) {
      patternLayer = `<div class="sf-layer-pattern" style="background-image:${escAttr(tile.uri)};background-size:${tile.size};opacity:${frame.patternOpacity}"></div>`;
    }
  }

  // Layer 3: User uploaded background image
  let imgLayer = '';
  if (frame.imageUrl && frame.imageOpacity > 0) {
    let sizeCss = 'cover';
    let repeatCss = 'no-repeat';
    let zoomTransform = '';
    if (frame.imageFit === 'contain') {
      sizeCss = 'contain';
    } else if (frame.imageFit === 'stretch') {
      sizeCss = '100% 100%';
    } else if (frame.imageFit === 'repeat') {
      sizeCss = `${Math.round(frame.imageZoom * 1.8)}px auto`;
      repeatCss = 'repeat';
    }
    if (frame.imageFit !== 'repeat' && frame.imageZoom !== 100) {
      const scaleVal = clampNum(frame.imageZoom / 100, 0.5, 2.5, 1, 2);
      zoomTransform = `transform:scale(${scaleVal});transform-origin:${frame.imagePosX}% ${frame.imagePosY}%;`;
    }
    const blurBleed = frame.imageBlur > 0 ? `inset:-${frame.imageBlur * 2}px;filter:blur(${frame.imageBlur}px);` : '';
    const imgStyle = [
      `background-image:url('${escAttr(frame.imageUrl)}')`,
      `background-size:${sizeCss}`,
      `background-repeat:${repeatCss}`,
      `background-position:${frame.imagePosX}% ${frame.imagePosY}%`,
      `opacity:${frame.imageOpacity}`,
      blurBleed,
      zoomTransform
    ].filter(Boolean).join(';');
    imgLayer = `<div class="sf-layer-img" style="${imgStyle}"></div>`;
  }

  // Layer 4: User freehand / shapes / stickers canvas artwork layer
  let drawLayer = '';
  if (frame.drawImageUrl && frame.drawOpacity > 0) {
    const objFit = frame.drawFit === 'contain' ? 'contain' : (frame.drawFit === 'stretch' ? 'fill' : 'cover');
    drawLayer = `<div class="sf-layer-draw" style="opacity:${frame.drawOpacity}"><img class="sf-draw-img" src="${escAttr(frame.drawImageUrl)}" alt="" style="object-fit:${objFit}" loading="lazy" decoding="async" /></div>`;
  }

  // Layer 5: Subtle readability veil so system text area remains crisp & legible
  const needsVeil = frame.readabilityVeil > 0 && (Boolean(frame.imageUrl) || Boolean(frame.drawImageUrl) || frame.bgType !== 'default' || frame.pattern !== 'none');
  const veilLayer = needsVeil
    ? `<div class="sf-layer-veil" style="background:${hexToRgba(frame.veilColor, frame.readabilityVeil)}"></div>`
    : '';

  // Layer 6: Corner accents on backdrop perimeter
  const cornerLayer = buildCornerHtml(frame.cornerAccent, frame.cornerColor);

  const backdropHtml = `<div class="sf-backdrop" aria-hidden="true">${bgLayer}${patternLayer}${imgLayer}${drawLayer}${veilLayer}${cornerLayer}</div>`;
  return { active: true, cardStyle, backdropHtml, frame };
}
