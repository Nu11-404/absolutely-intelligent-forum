/**
 * public/js/v5/speechFrameStudio.js
 * V5「发言背板装扮工坊」：
 * - 10 套预制图案一键套用并支持二次微调
 * - 本地上传图片（缩放 / 焦点定位 / 铺排 / 透明度 / 模糊）
 * - 自由绘制画板（画笔 / 荧光 / 直线 / 矩形 / 椭圆 / 星形 / 印章 / 橡皮 / 撤销重做）
 * - 边框、圆角、阴影、内发光、角饰与背板护眼蒙层完全自定义（仅背板，不改动系统文字区）
 * - 多屏幕比例实时预览（16:9 桌面 / 4:3 平板 / 9:16 手机 / 1:1 方屏 / 四比例同屏对比 + 自由宽滑杆）
 */
import {
  DEFAULT_SPEECH_FRAME,
  SPEECH_FRAME_PATTERNS,
  SPEECH_FRAME_PRESETS,
  normalizeSpeechFrame,
  isSpeechFrameActive,
  buildSpeechFrameVisual,
  safeHex
} from './speechFrame.js?v=20261128v9';

const CANVAS_W = 960;
const CANVAS_H = 480;
const MAX_HISTORY = 24;

const ASPECT_MODES = [
  { id: '16:9', label: '🖥️ 桌面 16:9', width: 620, viewportLabel: '桌面宽屏 16:9 · 卡片宽 620px' },
  { id: '4:3', label: '📱 平板 4:3', width: 480, viewportLabel: '平板 / 抽屉 4:3 · 卡片宽 480px' },
  { id: '9:16', label: '📲 手机 9:16', width: 336, viewportLabel: '手机竖屏 9:16 · 卡片宽 336px' },
  { id: '1:1', label: '⬜ 方屏 1:1', width: 300, viewportLabel: '紧凑方屏 1:1 · 卡片宽 300px' },
  { id: 'compare', label: '🔀 四比例同屏', width: 620, viewportLabel: '四比例同屏实时对比' }
];

const DRAW_TOOLS = [
  { id: 'pen', label: '✏️ 画笔' },
  { id: 'highlighter', label: '🖍️ 荧光' },
  { id: 'line', label: '📏 直线' },
  { id: 'rect', label: '⬜ 矩形' },
  { id: 'circle', label: '⭕ 椭圆' },
  { id: 'star', label: '⭐ 星形' },
  { id: 'stamp', label: '✨ 印章' },
  { id: 'eraser', label: '🧹 橡皮' }
];

const STAMPS = ['✦', '🌸', '☁️', '💎', '🎀', '🌿', '🐾', '印'];
const QUICK_SWATCHES = ['#0F2744', '#1E40AF', '#C24135', '#0F766E', '#D97706', '#DB2777', '#7C3AED', '#FFFFFF'];

const CORNER_OPTIONS = [
  { id: 'none', label: '无角饰' },
  { id: 'brackets', label: '书签直角' },
  { id: 'ribbon', label: '彩带边角' },
  { id: 'dots', label: '四隅圆点' },
  { id: 'seal', label: '古典印框' },
  { id: 'sparkles', label: '星辉四角' }
];

const BORDER_OPTIONS = [
  { id: 'none', label: '无边框' },
  { id: 'solid', label: '实线' },
  { id: 'dashed', label: '虚线' },
  { id: 'dotted', label: '点线' },
  { id: 'double', label: '双线' }
];

function esc(s) {
  return String(s ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function drawStarPath(ctx, cx, cy, outerR, innerR, points = 5) {
  ctx.beginPath();
  for (let i = 0; i < points * 2; i += 1) {
    const r = i % 2 === 0 ? outerR : innerR;
    const angle = (Math.PI * i) / points - Math.PI / 2;
    const x = cx + Math.cos(angle) * r;
    const y = cy + Math.sin(angle) * r;
    if (i === 0) ctx.moveTo(x, y);
    else ctx.lineTo(x, y);
  }
  ctx.closePath();
}

function hasVisiblePixels(canvas) {
  const ctx = canvas.getContext('2d');
  if (!ctx) return false;
  const data = ctx.getImageData(0, 0, canvas.width, canvas.height).data;
  for (let i = 3; i < data.length; i += 16) {
    if (data[i] > 4) return true;
  }
  return false;
}

async function exportCanvasBlob(canvas) {
  const toBlob = (c, mime, quality) => new Promise((resolve) => {
    try { c.toBlob((b) => resolve(b || null), mime, quality); } catch { resolve(null); }
  });
  let blob = await toBlob(canvas, 'image/png');
  if (blob && blob.size <= 960 * 1024) return { blob, ext: 'png', mime: 'image/png' };
  const small = document.createElement('canvas');
  small.width = 720;
  small.height = 360;
  const sctx = small.getContext('2d');
  if (sctx) sctx.drawImage(canvas, 0, 0, small.width, small.height);
  blob = await toBlob(small, 'image/webp', 0.88);
  if (blob && blob.size <= 960 * 1024) return { blob, ext: 'webp', mime: 'image/webp' };
  blob = await toBlob(small, 'image/png');
  return { blob, ext: 'png', mime: 'image/png' };
}

/**
 * 打开「发言背板装扮工坊」
 */
export function openSpeechFrameStudio({
  hostRoot,
  user,
  initialFrame = null,
  api,
  compressImageIfNeeded,
  showToast,
  onSaved
} = {}) {
  const mountTarget = hostRoot || document.getElementById('v5-root') || document.body;
  const existing = document.getElementById('sf-studio-overlay');
  if (existing) existing.remove();

  const initialNorm = normalizeSpeechFrame(initialFrame);
  const draft = { ...initialNorm };
  if (isSpeechFrameActive(draft)) draft.enabled = true;

  const ui = {
    stageMode: 'preview',       // 'preview' | 'draw'
    ctrlTab: 'presets',         // 'presets' | 'background' | 'image' | 'frame'
    aspect: '16:9',             // '16:9' | '4:3' | '9:16' | '1:1' | 'compare'
    cardType: 'post',           // 'post' | 'comment' | 'subcomment'
    previewWidth: 620,
    showSafeZone: true,
    drawSafeZone: true,
    tool: 'pen',
    color: '#1E40AF',
    size: 8,
    opacity: 0.9,
    glow: false,
    fillShape: false,
    dashed: false,
    stamp: '✦',
    canvasDirty: false,
    canvasCleared: false,
    draftDrawPreviewUrl: draft.drawImageUrl || '',
    saving: false
  };

  const history = [];
  let historyIdx = -1;

  const uName = (user && (user.nickname || user.username)) || '我的昵称';
  const uLevel = (user && Number(user.level)) || 1;
  const uInitial = String(uName).slice(0, 1).toUpperCase();
  const uAvatar = user && user.avatar_url
    ? `<span class="avatar-chip" style="width:28px;height:28px"><img src="${esc(user.avatar_url)}" alt="${esc(uName)}" /></span>`
    : `<span class="avatar-chip" style="width:28px;height:28px;font-size:12px">${esc(uInitial)}</span>`;

  const overlay = document.createElement('div');
  overlay.id = 'sf-studio-overlay';
  overlay.className = 'sf-studio-overlay';
  overlay.setAttribute('role', 'dialog');
  overlay.setAttribute('aria-modal', 'true');
  overlay.setAttribute('aria-label', '发言背板装扮工坊');

  overlay.innerHTML = `
    <div class="sf-studio-shell">
      <header class="sf-studio-head">
        <div class="sf-studio-title-wrap">
          <h2 class="serif sf-studio-title">🎨 发言背板装扮工坊</h2>
          <span class="sf-studio-badge">仅自定义发言背板 · 不改动系统文字区</span>
        </div>
        <button type="button" class="icon-btn" id="sf-studio-close" aria-label="关闭工坊">✕</button>
      </header>

      <div class="sf-studio-body">
        <section class="sf-studio-stage-col">
          <div class="sf-stage-toolbar">
            <div class="sf-mode-tabs" role="tablist">
              <button type="button" class="sf-mode-btn is-active" data-sf-mode="preview">👁 多比例实时预览</button>
              <button type="button" class="sf-mode-btn" data-sf-mode="draw">🎨 自由绘制背板</button>
            </div>
            <div class="sf-form-tabs" id="sf-card-type-tabs">
              <button type="button" class="sf-chip is-active" data-sf-card-type="post">帖子卡片</button>
              <button type="button" class="sf-chip" data-sf-card-type="comment">评论楼层</button>
              <button type="button" class="sf-chip" data-sf-card-type="subcomment">楼中楼</button>
            </div>
          </div>

          <div class="sf-preview-panel" id="sf-preview-panel">
            <div class="sf-aspect-bar">
              <div class="sf-aspect-chips">
                ${ASPECT_MODES.map((m) => `
                  <button type="button" class="sf-chip ${m.id === ui.aspect ? 'is-active' : ''}" data-sf-aspect="${m.id}">${m.label}</button>
                `).join('')}
              </div>
              <div class="sf-aspect-extra">
                <label class="sf-inline-range" id="sf-width-range-wrap">
                  <span>模拟宽度</span>
                  <input type="range" id="sf-preview-width" min="260" max="720" step="4" value="${ui.previewWidth}" />
                  <span class="mono" id="sf-preview-width-val">${ui.previewWidth}px</span>
                </label>
                <label class="sf-inline-check">
                  <input type="checkbox" id="sf-show-safezone" checked />
                  <span>系统文字区参考线</span>
                </label>
              </div>
            </div>
            <div class="sf-preview-stage sf-show-safezone" id="sf-preview-stage"></div>
          </div>

          <div class="sf-draw-panel hidden" id="sf-draw-panel">
            <div class="sf-draw-tools">
              <div class="sf-tool-group">
                ${DRAW_TOOLS.map((t) => `
                  <button type="button" class="sf-chip ${t.id === ui.tool ? 'is-active' : ''}" data-sf-tool="${t.id}">${t.label}</button>
                `).join('')}
              </div>
              <div class="sf-tool-actions">
                <button type="button" class="btn btn-xs" id="sf-draw-undo" disabled>↶ 撤销</button>
                <button type="button" class="btn btn-xs" id="sf-draw-redo" disabled>↷ 重做</button>
                <button type="button" class="btn btn-xs btn-vermilion" id="sf-draw-clear">🗑 清空手绘</button>
              </div>
            </div>

            <div class="sf-draw-params">
              <label class="sf-param-item">
                <span>颜色</span>
                <input type="color" id="sf-draw-color" value="${ui.color}" class="sf-color-input" />
              </label>
              <div class="sf-swatch-row">
                ${QUICK_SWATCHES.map((c) => `
                  <button type="button" class="sf-swatch-btn ${c === ui.color ? 'is-active' : ''}" data-sf-swatch="${c}" style="background:${c}" title="${c}"></button>
                `).join('')}
              </div>
              <label class="sf-param-item">
                <span>粗细 <strong class="mono" id="sf-draw-size-val">${ui.size}</strong></span>
                <input type="range" id="sf-draw-size" min="2" max="48" value="${ui.size}" />
              </label>
              <label class="sf-param-item">
                <span>不透明 <strong class="mono" id="sf-draw-op-val">${Math.round(ui.opacity * 100)}%</strong></span>
                <input type="range" id="sf-draw-opacity" min="10" max="100" value="${Math.round(ui.opacity * 100)}" />
              </label>
              <label class="sf-inline-check"><input type="checkbox" id="sf-draw-glow" /><span>柔光</span></label>
              <label class="sf-inline-check"><input type="checkbox" id="sf-draw-dash" /><span>虚线</span></label>
              <label class="sf-inline-check"><input type="checkbox" id="sf-draw-fill" /><span>图形填充</span></label>
              <label class="sf-inline-check"><input type="checkbox" id="sf-draw-safezone" checked /><span>文字区参考</span></label>
            </div>

            <div class="sf-stamp-bar hidden" id="sf-stamp-bar">
              <span class="sf-param-label">选择印章图案：</span>
              ${STAMPS.map((st) => `
                <button type="button" class="sf-stamp-pick ${st === ui.stamp ? 'is-active' : ''}" data-sf-stamp="${esc(st)}">${esc(st)}</button>
              `).join('')}
            </div>

            <div class="sf-canvas-wrap" id="sf-canvas-wrap">
              <div class="sf-draw-underlay" id="sf-draw-underlay"></div>
              <canvas id="sf-draw-canvas" class="sf-draw-canvas" width="${CANVAS_W}" height="${CANVAS_H}"></canvas>
              <canvas id="sf-draw-preview-canvas" class="sf-draw-preview-canvas" width="${CANVAS_W}" height="${CANVAS_H}"></canvas>
              <div class="sf-draw-safezone-guide" id="sf-draw-safezone-guide" aria-hidden="true">
                <span class="sf-safezone-tag">系统文字区参考范围（建议重点装饰四周留白与边角）</span>
              </div>
            </div>
            <p class="sf-draw-hint">提示：手绘层为独立透明 PNG 图层，叠加于底色/纹样/上传图片之上、系统文字区之下；可随时切回「多比例实时预览」查看各屏幕比例适配效果。</p>
          </div>
        </section>

        <aside class="sf-studio-ctrl-col">
          <div class="sf-ctrl-tabs" role="tablist">
            <button type="button" class="sf-ctrl-tab is-active" data-sf-ctrl="presets">✨ 预制</button>
            <button type="button" class="sf-ctrl-tab" data-sf-ctrl="background">🎨 底纹</button>
            <button type="button" class="sf-ctrl-tab" data-sf-ctrl="image">🖼 图片</button>
            <button type="button" class="sf-ctrl-tab" data-sf-ctrl="frame">📐 边框细节</button>
          </div>
          <div class="sf-ctrl-pane" id="sf-ctrl-pane"></div>
        </aside>
      </div>

      <footer class="sf-studio-foot">
        <button type="button" class="btn btn-sm btn-ghost" id="sf-studio-reset">↺ 恢复系统默认</button>
        <div class="sf-studio-foot-right">
          <button type="button" class="btn btn-sm" id="sf-studio-cancel">取消</button>
          <button type="button" class="btn btn-sm btn-primary" id="sf-studio-save">💾 保存并应用到我的发言</button>
        </div>
      </footer>
    </div>`;

  mountTarget.appendChild(overlay);

  const $ = (sel, root = overlay) => root.querySelector(sel);
  const $$ = (sel, root = overlay) => Array.from(root.querySelectorAll(sel));

  const mainCanvas = $('#sf-draw-canvas');
  const mainCtx = mainCanvas.getContext('2d', { willReadFrequently: true });
  const prevCanvas = $('#sf-draw-preview-canvas');
  const prevCtx = prevCanvas.getContext('2d');

  function getPreviewFrame() {
    return {
      ...draft,
      drawImageUrl: ui.draftDrawPreviewUrl || ''
    };
  }

  function renderMockCardHtml(cardType, visual) {
    const cls = visual.active ? 'has-speech-frame' : '';
    const st = visual.active ? visual.cardStyle : '';
    if (cardType === 'comment') {
      return `
        <div class="comment-floor ${cls}" style="${st}">
          ${visual.backdropHtml}
          <div class="comment-meta sf-sys-text-zone">
            <div class="comment-meta-left">
              <span class="author-link">${uAvatar}<span class="author-name">${esc(uName)}</span></span>
              <span class="badge-pill badge-lv">Lv.${uLevel}</span>
              <span class="op-tag">楼主</span>
            </div>
            <div class="sf-mock-meta-right">
              <span class="floor-num">#1 楼</span>
              <span class="sf-mock-time">刚刚</span>
            </div>
          </div>
          <div class="prose comment-prose sf-sys-text-zone">
            <p>这是一条用于预览发言背板效果的评论示例。系统自带的文字区、头像与按钮样式保持不变，背板会自动适配不同屏幕比例。</p>
          </div>
          <div class="sf-mock-actions sf-sys-text-zone">
            <span class="btn btn-xs btn-ghost">↩ 回复</span>
          </div>
        </div>`;
    }
    if (cardType === 'subcomment') {
      return `
        <div class="comment-subitem ${cls}" style="${st}">
          ${visual.backdropHtml}
          <div class="comment-meta sf-sys-text-zone">
            <div class="comment-meta-left">
              <span class="author-link">${uAvatar}<span class="author-name">${esc(uName)}</span></span>
              <span class="badge-pill badge-lv">Lv.${uLevel}</span>
            </div>
            <span class="floor-num">楼中楼</span>
          </div>
          <div class="comment-quote-box sf-sys-text-zone">回复 @同学：这条背板装饰真好看！</div>
          <div class="prose comment-prose sf-sys-text-zone">
            <p>楼中楼窄幅场景下同样清晰可读，边角装饰与渐变质感完整保留。</p>
          </div>
        </div>`;
    }
    return `
      <article class="post-card ${cls}" style="${st}">
        ${visual.backdropHtml}
        <div class="post-card-top sf-sys-text-zone">
          <div class="post-author-row">
            <span class="author-link">${uAvatar}<span class="author-name">${esc(uName)}</span></span>
            <span class="badge-pill badge-lv">Lv.${uLevel}</span>
          </div>
          <div class="post-card-stamps">
            <span class="stamp-tag stamp-essence">✦ 精华</span>
            <span class="stamp-tag stamp-board">#灌水</span>
          </div>
        </div>
        <div class="post-card-main sf-sys-text-zone">
          <div class="post-card-copy">
            <h2 class="post-card-title">发言背板多比例实时预览示例标题</h2>
            <p class="post-card-excerpt">自定义背板仅装饰发言卡片与评论底层画布，不修改系统原有的文字颜色与排版结构，确保宽屏桌面、平板抽屉与竖屏手机下阅读同样舒适。</p>
          </div>
        </div>
        <div class="post-card-foot sf-sys-text-zone">
          <div class="post-actions-left">
            <span class="like-btn"><span>▲</span><span>赞</span><span class="tabular">42</span></span>
            <span class="meta-chip">💬 <span class="tabular">18</span></span>
          </div>
          <div class="post-time-hint"><span>刚刚</span><span class="peek-hint">侧滑速览 →</span></div>
        </div>
      </article>`;
  }

  function renderPreviewStage() {
    const stage = $('#sf-preview-stage');
    if (!stage) return;
    const visual = buildSpeechFrameVisual(getPreviewFrame(), { allowBlob: true });

    const widthWrap = $('#sf-width-range-wrap');
    if (widthWrap) widthWrap.classList.toggle('hidden', ui.aspect === 'compare');

    if (ui.aspect === 'compare') {
      const compareSpecs = [
        { ratio: '16:9', title: '🖥️ 桌面宽屏 16:9', width: 520, scale: 0.56 },
        { ratio: '4:3', title: '📱 平板 / 抽屉 4:3', width: 440, scale: 0.64 },
        { ratio: '9:16', title: '📲 手机竖屏 9:16', width: 328, scale: 0.78 },
        { ratio: '1:1', title: '⬜ 紧凑方屏 1:1', width: 290, scale: 0.84 }
      ];
      stage.innerHTML = `
        <div class="sf-compare-grid">
          ${compareSpecs.map((spec) => `
            <div class="sf-compare-cell" data-ratio="${spec.ratio}">
              <div class="sf-device-label">
                <span>${spec.title}</span>
                <span class="mono">${spec.width}px</span>
              </div>
              <div class="sf-compare-viewport">
                <div class="sf-compare-inner" style="width:${spec.width}px;transform:scale(${spec.scale})">
                  ${renderMockCardHtml(ui.cardType, visual)}
                </div>
              </div>
            </div>`).join('')}
        </div>`;
    } else {
      const aspectMeta = ASPECT_MODES.find((m) => m.id === ui.aspect) || ASPECT_MODES[0];
      const w = ui.previewWidth;
      const ratioMap = { '16:9': '16 / 9', '4:3': '4 / 3', '9:16': '9 / 16', '1:1': '1 / 1' };
      const ratioCss = ratioMap[ui.aspect] || '16 / 9';
      stage.innerHTML = `
        <div class="sf-single-viewport" data-ratio="${ui.aspect}">
          <div class="sf-device-label">
            <span>${esc(aspectMeta.viewportLabel)}</span>
            <span class="mono">实时宽 ${w}px · 屏比 ${ui.aspect}</span>
          </div>
          <div class="sf-aspect-shell sf-ratio-${ui.aspect.replace(':', '-')}" style="width:min(100%, ${w}px);--sf-shell-ratio:${ratioCss}">
            ${renderMockCardHtml(ui.cardType, visual)}
          </div>
        </div>`;
    }
    syncDrawUnderlay();
  }

  function syncDrawUnderlay() {
    const underlay = $('#sf-draw-underlay');
    if (!underlay) return;
    // Render everything EXCEPT draw layer so user paints directly over bg/pattern/image
    const visual = buildSpeechFrameVisual({ ...draft, drawImageUrl: '' }, { allowBlob: true });
    underlay.setAttribute('style', visual.active ? visual.cardStyle : '');
    underlay.className = `sf-draw-underlay ${visual.active ? 'has-speech-frame' : ''}`;
    underlay.innerHTML = visual.backdropHtml;
  }

  function updateUndoRedoBtns() {
    const undoBtn = $('#sf-draw-undo');
    const redoBtn = $('#sf-draw-redo');
    if (undoBtn) undoBtn.disabled = historyIdx <= 0;
    if (redoBtn) redoBtn.disabled = historyIdx < 0 || historyIdx >= history.length - 1;
  }

  function pushCanvasSnapshot(markDirty = true) {
    if (!mainCtx) return;
    const snap = mainCtx.getImageData(0, 0, CANVAS_W, CANVAS_H);
    history.splice(historyIdx + 1);
    history.push(snap);
    if (history.length > MAX_HISTORY) history.shift();
    historyIdx = history.length - 1;
    updateUndoRedoBtns();
    if (markDirty) {
      ui.canvasDirty = true;
      const visible = hasVisiblePixels(mainCanvas);
      ui.canvasCleared = !visible;
      ui.draftDrawPreviewUrl = visible ? mainCanvas.toDataURL('image/png') : '';
      if (visible) draft.enabled = true;
      renderPreviewStage();
    }
  }

  function restoreCanvasSnapshot(idx) {
    if (!mainCtx || idx < 0 || idx >= history.length) return;
    historyIdx = idx;
    mainCtx.putImageData(history[idx], 0, 0);
    updateUndoRedoBtns();
    ui.canvasDirty = true;
    const visible = hasVisiblePixels(mainCanvas);
    ui.canvasCleared = !visible;
    ui.draftDrawPreviewUrl = visible ? mainCanvas.toDataURL('image/png') : '';
    renderPreviewStage();
  }

  // Initialize blank snapshot & load existing saved drawing if present
  pushCanvasSnapshot(false);
  if (draft.drawImageUrl && mainCtx) {
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.onload = () => {
      try {
        mainCtx.clearRect(0, 0, CANVAS_W, CANVAS_H);
        mainCtx.drawImage(img, 0, 0, CANVAS_W, CANVAS_H);
        history.length = 0;
        historyIdx = -1;
        pushCanvasSnapshot(false);
      } catch { /* ignore tainted canvas if external URL */ }
    };
    img.src = draft.drawImageUrl;
  }

  /* ---------------- Canvas Pointer Drawing ---------------- */
  let drawing = false;
  let startPt = null;
  let lastPt = null;

  function canvasCoords(e) {
    const rect = mainCanvas.getBoundingClientRect();
    if (!rect.width || !rect.height) return { x: 0, y: 0 };
    return {
      x: ((e.clientX - rect.left) / rect.width) * CANVAS_W,
      y: ((e.clientY - rect.top) / rect.height) * CANVAS_H
    };
  }

  function applyStrokeStyle(ctx, tool) {
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.lineWidth = tool === 'highlighter' ? ui.size * 2.2 : ui.size;
    ctx.globalAlpha = tool === 'highlighter' ? Math.min(ui.opacity, 0.36) : ui.opacity;
    ctx.setLineDash(ui.dashed && tool !== 'eraser' ? [ui.size * 1.8, ui.size * 1.4] : []);
    if (tool === 'eraser') {
      ctx.globalCompositeOperation = 'destination-out';
      ctx.strokeStyle = 'rgba(0,0,0,1)';
      ctx.shadowBlur = 0;
    } else {
      ctx.globalCompositeOperation = 'source-over';
      ctx.strokeStyle = ui.color;
      ctx.fillStyle = ui.color;
      ctx.shadowColor = ui.glow ? ui.color : 'transparent';
      ctx.shadowBlur = ui.glow ? Math.max(8, ui.size * 1.4) : 0;
    }
  }

  function paintShape(ctx, tool, p0, p1) {
    ctx.save();
    applyStrokeStyle(ctx, tool);
    const dx = p1.x - p0.x;
    const dy = p1.y - p0.y;
    if (tool === 'line') {
      ctx.beginPath();
      ctx.moveTo(p0.x, p0.y);
      ctx.lineTo(p1.x, p1.y);
      ctx.stroke();
    } else if (tool === 'rect') {
      const rx = Math.min(p0.x, p1.x);
      const ry = Math.min(p0.y, p1.y);
      const rw = Math.abs(dx);
      const rh = Math.abs(dy);
      if (ui.fillShape) ctx.fillRect(rx, ry, rw, rh);
      else ctx.strokeRect(rx, ry, rw, rh);
    } else if (tool === 'circle') {
      const cx = (p0.x + p1.x) / 2;
      const cy = (p0.y + p1.y) / 2;
      ctx.beginPath();
      ctx.ellipse(cx, cy, Math.abs(dx) / 2, Math.abs(dy) / 2, 0, 0, Math.PI * 2);
      if (ui.fillShape) ctx.fill();
      else ctx.stroke();
    } else if (tool === 'star') {
      const cx = (p0.x + p1.x) / 2;
      const cy = (p0.y + p1.y) / 2;
      const r = Math.hypot(dx, dy) / 2;
      drawStarPath(ctx, cx, cy, r, r * 0.45, 5);
      if (ui.fillShape) ctx.fill();
      else ctx.stroke();
    }
    ctx.restore();
  }

  function paintStamp(ctx, pt) {
    ctx.save();
    ctx.globalCompositeOperation = 'source-over';
    ctx.globalAlpha = ui.opacity;
    ctx.fillStyle = ui.color;
    ctx.shadowColor = ui.glow ? ui.color : 'transparent';
    ctx.shadowBlur = ui.glow ? 12 : 0;
    const px = Math.max(18, ui.size * 3.2);
    ctx.font = `700 ${px}px "PingFang SC", "Microsoft YaHei", sans-serif`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(ui.stamp, pt.x, pt.y);
    ctx.restore();
  }

  mainCanvas.addEventListener('pointerdown', (e) => {
    if (!mainCtx) return;
    if (e.button !== 0 && e.pointerType === 'mouse') return;
    e.preventDefault();
    try { mainCanvas.setPointerCapture(e.pointerId); } catch { /* ignore */ }
    const pt = canvasCoords(e);
    if (ui.tool === 'stamp') {
      paintStamp(mainCtx, pt);
      pushCanvasSnapshot(true);
      return;
    }
    drawing = true;
    startPt = pt;
    lastPt = pt;
    if (ui.tool === 'pen' || ui.tool === 'highlighter' || ui.tool === 'eraser') {
      mainCtx.save();
      applyStrokeStyle(mainCtx, ui.tool);
      mainCtx.beginPath();
      mainCtx.moveTo(pt.x, pt.y);
      mainCtx.lineTo(pt.x + 0.1, pt.y + 0.1);
      mainCtx.stroke();
      mainCtx.restore();
    }
  });

  mainCanvas.addEventListener('pointermove', (e) => {
    if (!drawing || !mainCtx) return;
    e.preventDefault();
    const pt = canvasCoords(e);
    if (ui.tool === 'pen' || ui.tool === 'highlighter' || ui.tool === 'eraser') {
      mainCtx.save();
      applyStrokeStyle(mainCtx, ui.tool);
      mainCtx.beginPath();
      mainCtx.moveTo(lastPt.x, lastPt.y);
      mainCtx.lineTo(pt.x, pt.y);
      mainCtx.stroke();
      mainCtx.restore();
      lastPt = pt;
    } else if (prevCtx) {
      prevCtx.clearRect(0, 0, CANVAS_W, CANVAS_H);
      paintShape(prevCtx, ui.tool, startPt, pt);
      lastPt = pt;
    }
  });

  function finishStroke() {
    if (!drawing) return;
    drawing = false;
    if (!['pen', 'highlighter', 'eraser', 'stamp'].includes(ui.tool) && startPt && lastPt) {
      if (prevCtx) prevCtx.clearRect(0, 0, CANVAS_W, CANVAS_H);
      if (mainCtx) paintShape(mainCtx, ui.tool, startPt, lastPt);
    }
    startPt = null;
    lastPt = null;
    pushCanvasSnapshot(true);
  }
  mainCanvas.addEventListener('pointerup', finishStroke);
  mainCanvas.addEventListener('pointercancel', finishStroke);

  /* ---------------- Right Inspector Tabs ---------------- */
  function mutateDraft(patch, { rerenderCtrl = false } = {}) {
    Object.assign(draft, patch);
    if (isSpeechFrameActive({ ...draft, enabled: true })) draft.enabled = true;
    renderPreviewStage();
    if (rerenderCtrl) renderCtrlPane();
  }

  function renderCtrlPane() {
    const pane = $('#sf-ctrl-pane');
    if (!pane) return;

    if (ui.ctrlTab === 'presets') {
      pane.innerHTML = `
        <div class="sf-ctrl-section">
          <div class="sf-ctrl-hint">点击任意预制图案立即生效，套用后仍可在其他标签页继续微调颜色、叠图或自由手绘。</div>
          <div class="sf-preset-grid">
            ${SPEECH_FRAME_PRESETS.map((p) => {
              const vis = buildSpeechFrameVisual(p.config);
              const active = (p.id === 'none' && !isSpeechFrameActive(getPreviewFrame())) || (draft.preset === p.id && p.id !== 'none');
              return `
                <button type="button" class="sf-preset-card ${active ? 'is-active' : ''}" data-sf-preset="${p.id}">
                  <div class="sf-preset-thumb ${vis.active ? 'has-speech-frame' : ''}" style="${vis.cardStyle}">
                    ${vis.backdropHtml}
                    <span class="sf-preset-thumb-line"></span>
                    <span class="sf-preset-thumb-line short"></span>
                  </div>
                  <div class="sf-preset-name">${esc(p.name)}</div>
                  <div class="sf-preset-tag">${esc(p.tagline)}</div>
                </button>`;
            }).join('')}
          </div>
        </div>`;

      $$('[data-sf-preset]', pane).forEach((btn) => {
        btn.addEventListener('click', () => {
          const found = SPEECH_FRAME_PRESETS.find((p) => p.id === btn.dataset.sfPreset);
          if (!found) return;
          if (found.id === 'none') {
            Object.assign(draft, { ...DEFAULT_SPEECH_FRAME, enabled: false });
            ui.draftDrawPreviewUrl = '';
            ui.canvasDirty = true;
            ui.canvasCleared = true;
            if (mainCtx) mainCtx.clearRect(0, 0, CANVAS_W, CANVAS_H);
            pushCanvasSnapshot(false);
          } else {
            // Preserve user's uploaded image / drawing if they already created one
            const keepImg = draft.imageUrl;
            const keepDraw = draft.drawImageUrl;
            Object.assign(draft, { ...found.config, imageUrl: keepImg, drawImageUrl: keepDraw });
          }
          renderPreviewStage();
          renderCtrlPane();
        });
      });
      return;
    }

    if (ui.ctrlTab === 'background') {
      pane.innerHTML = `
        <div class="sf-ctrl-section">
          <div class="sf-field">
            <label class="sf-field-label">背景填充类型</label>
            <div class="sf-seg-row">
              ${[
                { id: 'default', label: '默认' },
                { id: 'solid', label: '纯色' },
                { id: 'linear', label: '线性渐变' },
                { id: 'radial', label: '径向渐变' }
              ].map((t) => `
                <button type="button" class="sf-chip ${draft.bgType === t.id ? 'is-active' : ''}" data-sf-bgtype="${t.id}">${t.label}</button>
              `).join('')}
            </div>
          </div>

          ${draft.bgType !== 'default' ? `
            <div class="sf-color-grid">
              <label class="sf-color-field">
                <span>主色</span>
                <input type="color" id="sf-bg-c1" class="sf-color-input" value="${safeHex(draft.bgColor, '#FFFDF8')}" />
              </label>
              ${draft.bgType !== 'solid' ? `
                <label class="sf-color-field">
                  <span>副色</span>
                  <input type="color" id="sf-bg-c2" class="sf-color-input" value="${safeHex(draft.bgColor2, '#F0ECE0')}" />
                </label>
                <label class="sf-color-field">
                  <span>第三色</span>
                  <div class="sf-color-opt-wrap">
                    <input type="color" id="sf-bg-c3" class="sf-color-input" value="${safeHex(draft.bgColor3, '#EEF2FF')}" ${draft.bgColor3 ? '' : 'disabled'} />
                    <input type="checkbox" id="sf-bg-c3-en" ${draft.bgColor3 ? 'checked' : ''} title="启用第三色" />
                  </div>
                </label>` : ''}
            </div>
            ${draft.bgType === 'linear' ? `
              <div class="sf-field">
                <label class="sf-field-label">渐变角度 <span class="mono" id="sf-angle-val">${draft.bgAngle}°</span></label>
                <input type="range" id="sf-bg-angle" min="0" max="360" value="${draft.bgAngle}" />
              </div>` : ''}
          ` : ''}

          <div class="sf-field">
            <label class="sf-field-label">叠加矢量纹样</label>
            <div class="sf-seg-row">
              ${SPEECH_FRAME_PATTERNS.map((pt) => `
                <button type="button" class="sf-chip ${draft.pattern === pt.id ? 'is-active' : ''}" data-sf-pattern="${pt.id}">${pt.label}</button>
              `).join('')}
            </div>
          </div>

          ${draft.pattern !== 'none' ? `
            <div class="sf-color-grid">
              <label class="sf-color-field">
                <span>纹样颜色</span>
                <input type="color" id="sf-pat-color" class="sf-color-input" value="${safeHex(draft.patternColor, '#1E40AF')}" />
              </label>
            </div>
            <div class="sf-field">
              <label class="sf-field-label">纹样透明度 <span class="mono" id="sf-pat-op-val">${Math.round(draft.patternOpacity * 100)}%</span></label>
              <input type="range" id="sf-pat-op" min="2" max="60" value="${Math.round(draft.patternOpacity * 100)}" />
            </div>
            <div class="sf-field">
              <label class="sf-field-label">纹样缩放 <span class="mono" id="sf-pat-sc-val">${draft.patternScale}x</span></label>
              <input type="range" id="sf-pat-scale" min="50" max="250" step="5" value="${Math.round(draft.patternScale * 100)}" />
            </div>` : ''}
        </div>`;

      $$('[data-sf-bgtype]', pane).forEach((b) => {
        b.addEventListener('click', () => mutateDraft({ bgType: b.dataset.sfBgtype, preset: 'none' }, { rerenderCtrl: true }));
      });
      $$('[data-sf-pattern]', pane).forEach((b) => {
        b.addEventListener('click', () => mutateDraft({ pattern: b.dataset.sfPattern, preset: 'none' }, { rerenderCtrl: true }));
      });
      const c1 = $('#sf-bg-c1', pane);
      if (c1) c1.addEventListener('input', () => mutateDraft({ bgColor: c1.value, preset: 'none' }));
      const c2 = $('#sf-bg-c2', pane);
      if (c2) c2.addEventListener('input', () => mutateDraft({ bgColor2: c2.value, preset: 'none' }));
      const c3 = $('#sf-bg-c3', pane);
      const c3En = $('#sf-bg-c3-en', pane);
      if (c3En) c3En.addEventListener('change', () => mutateDraft({ bgColor3: c3En.checked ? (c3 ? c3.value : '#EEF2FF') : '', preset: 'none' }, { rerenderCtrl: true }));
      if (c3) c3.addEventListener('input', () => mutateDraft({ bgColor3: c3.value, preset: 'none' }));
      const ang = $('#sf-bg-angle', pane);
      if (ang) ang.addEventListener('input', () => {
        const v = Number(ang.value);
        const l = $('#sf-angle-val', pane);
        if (l) l.textContent = `${v}°`;
        mutateDraft({ bgAngle: v, preset: 'none' });
      });
      const pc = $('#sf-pat-color', pane);
      if (pc) pc.addEventListener('input', () => mutateDraft({ patternColor: pc.value, preset: 'none' }));
      const po = $('#sf-pat-op', pane);
      if (po) po.addEventListener('input', () => {
        const v = Number(po.value) / 100;
        const l = $('#sf-pat-op-val', pane);
        if (l) l.textContent = `${po.value}%`;
        mutateDraft({ patternOpacity: v, preset: 'none' });
      });
      const ps = $('#sf-pat-scale', pane);
      if (ps) ps.addEventListener('input', () => {
        const v = Number(ps.value) / 100;
        const l = $('#sf-pat-sc-val', pane);
        if (l) l.textContent = `${v.toFixed(2)}x`;
        mutateDraft({ patternScale: v, preset: 'none' });
      });
      return;
    }

    if (ui.ctrlTab === 'image') {
      pane.innerHTML = `
        <div class="sf-ctrl-section">
          <div class="sf-field">
            <label class="sf-field-label">上传本地图片作为背板（≤1MB，自动压缩）</label>
            <div class="sf-img-actions">
              <input type="file" id="sf-img-file" accept="image/*" class="hidden" />
              <button type="button" class="btn btn-sm btn-primary" id="sf-img-upload-btn">📤 上传图片</button>
              ${draft.imageUrl ? '<button type="button" class="btn btn-sm btn-vermilion" id="sf-img-clear-btn">移除图片</button>' : ''}
            </div>
          </div>
          <div class="sf-field">
            <label class="sf-field-label">或填写图片链接（/api/media/... 或 https://）</label>
            <div class="sf-url-row">
              <input type="text" class="input" id="sf-img-url" value="${esc(draft.imageUrl)}" placeholder="/api/media/... 或 https://..." />
              <button type="button" class="btn btn-sm" id="sf-img-url-apply">应用</button>
            </div>
          </div>

          <div class="sf-field">
            <label class="sf-field-label">适应方式</label>
            <div class="sf-seg-row">
              ${[
                { id: 'cover', label: '铺满裁切' },
                { id: 'contain', label: '完整显示' },
                { id: 'repeat', label: '平铺纹理' },
                { id: 'stretch', label: '拉伸填满' }
              ].map((m) => `
                <button type="button" class="sf-chip ${draft.imageFit === m.id ? 'is-active' : ''}" data-sf-imgfit="${m.id}">${m.label}</button>
              `).join('')}
            </div>
          </div>

          <div class="sf-field">
            <label class="sf-field-label">缩放比例 <span class="mono" id="sf-img-zoom-val">${draft.imageZoom}%</span></label>
            <input type="range" id="sf-img-zoom" min="50" max="250" value="${draft.imageZoom}" />
          </div>
          <div class="sf-field">
            <label class="sf-field-label">水平焦点 X <span class="mono" id="sf-img-x-val">${draft.imagePosX}%</span></label>
            <input type="range" id="sf-img-x" min="0" max="100" value="${draft.imagePosX}" />
          </div>
          <div class="sf-field">
            <label class="sf-field-label">垂直焦点 Y <span class="mono" id="sf-img-y-val">${draft.imagePosY}%</span></label>
            <input type="range" id="sf-img-y" min="0" max="100" value="${draft.imagePosY}" />
          </div>
          <div class="sf-field">
            <label class="sf-field-label">图片透明度 <span class="mono" id="sf-img-op-val">${Math.round(draft.imageOpacity * 100)}%</span></label>
            <input type="range" id="sf-img-op" min="5" max="100" value="${Math.round(draft.imageOpacity * 100)}" />
          </div>
          <div class="sf-field">
            <label class="sf-field-label">柔焦模糊 <span class="mono" id="sf-img-blur-val">${draft.imageBlur}px</span></label>
            <input type="range" id="sf-img-blur" min="0" max="16" value="${draft.imageBlur}" />
          </div>
        </div>`;

      const fileIn = $('#sf-img-file', pane);
      const upBtn = $('#sf-img-upload-btn', pane);
      if (upBtn && fileIn) {
        upBtn.addEventListener('click', () => fileIn.click());
        fileIn.addEventListener('change', async () => {
          const f = fileIn.files && fileIn.files[0];
          fileIn.value = '';
          if (!f) return;
          upBtn.disabled = true;
          upBtn.textContent = '上传中…';
          try {
            const comp = typeof compressImageIfNeeded === 'function' ? await compressImageIfNeeded(f) : f;
            const fd = new FormData();
            fd.append('file', comp);
            const res = await api.upload('/api/upload/photo', fd);
            if (res && res.url) {
              mutateDraft({ imageUrl: res.url, preset: 'none' }, { rerenderCtrl: true });
              if (showToast) showToast('背板图片上传成功，可自由调节位置与多比例预览');
            }
          } catch (err) {
            if (showToast) showToast(err.message || '图片上传失败', true);
          } finally {
            upBtn.disabled = false;
            upBtn.textContent = '📤 上传图片';
          }
        });
      }
      const clrBtn = $('#sf-img-clear-btn', pane);
      if (clrBtn) clrBtn.addEventListener('click', () => mutateDraft({ imageUrl: '' }, { rerenderCtrl: true }));

      const applyUrlBtn = $('#sf-img-url-apply', pane);
      const urlIn = $('#sf-img-url', pane);
      if (applyUrlBtn && urlIn) {
        applyUrlBtn.addEventListener('click', () => {
          const val = urlIn.value.trim();
          if (val && !val.startsWith('/api/media/') && !/^https?:\/\//i.test(val)) {
            if (showToast) showToast('仅支持站内媒体 /api/media/... 或 http(s):// 图片链接', true);
            return;
          }
          mutateDraft({ imageUrl: val, preset: 'none' }, { rerenderCtrl: true });
        });
      }

      $$('[data-sf-imgfit]', pane).forEach((b) => {
        b.addEventListener('click', () => mutateDraft({ imageFit: b.dataset.sfImgfit }, { rerenderCtrl: true }));
      });
      const bindRange = (id, valId, key, fmt, transform = (x) => x) => {
        const el = $(id, pane);
        if (!el) return;
        el.addEventListener('input', () => {
          const v = transform(Number(el.value));
          const lbl = $(valId, pane);
          if (lbl) lbl.textContent = fmt(el.value);
          mutateDraft({ [key]: v });
        });
      };
      bindRange('#sf-img-zoom', '#sf-img-zoom-val', 'imageZoom', (v) => `${v}%`);
      bindRange('#sf-img-x', '#sf-img-x-val', 'imagePosX', (v) => `${v}%`);
      bindRange('#sf-img-y', '#sf-img-y-val', 'imagePosY', (v) => `${v}%`);
      bindRange('#sf-img-op', '#sf-img-op-val', 'imageOpacity', (v) => `${v}%`, (v) => v / 100);
      bindRange('#sf-img-blur', '#sf-img-blur-val', 'imageBlur', (v) => `${v}px`);
      return;
    }

    // Tab 4: frame (border, shadow, inner glow, corners, veil, draw layer blend)
    pane.innerHTML = `
      <div class="sf-ctrl-section">
        <div class="sf-field">
          <label class="sf-field-label">边框线型</label>
          <div class="sf-seg-row">
            ${BORDER_OPTIONS.map((b) => `
              <button type="button" class="sf-chip ${draft.borderStyle === b.id ? 'is-active' : ''}" data-sf-bstyle="${b.id}">${b.label}</button>
            `).join('')}
          </div>
        </div>
        <div class="sf-color-grid">
          <label class="sf-color-field">
            <span>边框颜色</span>
            <input type="color" id="sf-b-color" class="sf-color-input" value="${safeHex(draft.borderColor, '#DED8CA')}" />
          </label>
          <label class="sf-color-field">
            <span>阴影色调</span>
            <input type="color" id="sf-sh-color" class="sf-color-input" value="${safeHex(draft.shadowColor, '#0F2744')}" />
          </label>
          <label class="sf-color-field">
            <span>内发光色</span>
            <div class="sf-color-opt-wrap">
              <input type="color" id="sf-glow-color" class="sf-color-input" value="${safeHex(draft.innerGlowColor, '#BFDBFE')}" ${draft.innerGlowColor ? '' : 'disabled'} />
              <input type="checkbox" id="sf-glow-en" ${draft.innerGlowColor ? 'checked' : ''} title="启用内发光" />
            </div>
          </label>
        </div>
        <div class="sf-field">
          <label class="sf-field-label">边框粗细 <span class="mono" id="sf-bw-val">${draft.borderWidth}px</span></label>
          <input type="range" id="sf-b-width" min="0" max="8" value="${draft.borderWidth}" />
        </div>
        <div class="sf-field">
          <label class="sf-field-label">背板圆角 <span class="mono" id="sf-br-val">${draft.borderRadius}px</span></label>
          <input type="range" id="sf-b-radius" min="0" max="28" value="${draft.borderRadius}" />
        </div>
        <div class="sf-field">
          <label class="sf-field-label">外阴影强度 <span class="mono" id="sf-sh-val">${draft.shadowStrength}%</span></label>
          <input type="range" id="sf-sh-str" min="0" max="100" value="${draft.shadowStrength}" />
        </div>
        ${draft.innerGlowColor ? `
          <div class="sf-field">
            <label class="sf-field-label">内发光扩散 <span class="mono" id="sf-gs-val">${draft.innerGlowSize}px</span></label>
            <input type="range" id="sf-glow-size" min="0" max="36" value="${draft.innerGlowSize}" />
          </div>` : ''}

        <div class="sf-field">
          <label class="sf-field-label">四角装饰纹</label>
          <div class="sf-seg-row">
            ${CORNER_OPTIONS.map((c) => `
              <button type="button" class="sf-chip ${draft.cornerAccent === c.id ? 'is-active' : ''}" data-sf-corner="${c.id}">${c.label}</button>
            `).join('')}
          </div>
        </div>
        ${draft.cornerAccent !== 'none' ? `
          <div class="sf-color-grid">
            <label class="sf-color-field">
              <span>角饰颜色</span>
              <input type="color" id="sf-corner-color" class="sf-color-input" value="${safeHex(draft.cornerColor, '#C24135')}" />
            </label>
          </div>` : ''}

        <div class="sf-field sf-divider-top">
          <label class="sf-field-label">背板柔和衬底蒙层 <span class="mono" id="sf-veil-val">${Math.round(draft.readabilityVeil * 100)}%</span></label>
          <div class="sf-ctrl-hint">仅在背板与文字之间铺一层半透明纸面底衬以保障可读性，不修改系统文字区域本身；若想完全透出原图/手绘可拖到 0%。</div>
          <input type="range" id="sf-veil-op" min="0" max="95" value="${Math.round(draft.readabilityVeil * 100)}" />
        </div>
        <div class="sf-color-grid">
          <label class="sf-color-field">
            <span>衬底色调</span>
            <input type="color" id="sf-veil-color" class="sf-color-input" value="${safeHex(draft.veilColor, '#FFFDF8')}" />
          </label>
        </div>

        <div class="sf-field sf-divider-top">
          <label class="sf-field-label">手绘图层适配与透明度 <span class="mono" id="sf-drawfit-op-val">${Math.round(draft.drawOpacity * 100)}%</span></label>
          <div class="sf-seg-row" style="margin-bottom:6px">
            ${[
              { id: 'cover', label: '铺满裁切' },
              { id: 'contain', label: '完整保留' },
              { id: 'stretch', label: '随框拉伸' }
            ].map((m) => `
              <button type="button" class="sf-chip ${draft.drawFit === m.id ? 'is-active' : ''}" data-sf-drawfit="${m.id}">${m.label}</button>
            `).join('')}
          </div>
          <input type="range" id="sf-draw-layer-op" min="10" max="100" value="${Math.round(draft.drawOpacity * 100)}" />
        </div>
      </div>`;

    $$('[data-sf-bstyle]', pane).forEach((b) => {
      b.addEventListener('click', () => mutateDraft({ borderStyle: b.dataset.sfBstyle, preset: 'none' }, { rerenderCtrl: true }));
    });
    $$('[data-sf-corner]', pane).forEach((b) => {
      b.addEventListener('click', () => mutateDraft({ cornerAccent: b.dataset.sfCorner, preset: 'none' }, { rerenderCtrl: true }));
    });
    $$('[data-sf-drawfit]', pane).forEach((b) => {
      b.addEventListener('click', () => mutateDraft({ drawFit: b.dataset.sfDrawfit }, { rerenderCtrl: true }));
    });

    const bc = $('#sf-b-color', pane);
    if (bc) bc.addEventListener('input', () => mutateDraft({ borderColor: bc.value, preset: 'none' }));
    const sc = $('#sf-sh-color', pane);
    if (sc) sc.addEventListener('input', () => mutateDraft({ shadowColor: sc.value, preset: 'none' }));
    const gc = $('#sf-glow-color', pane);
    const ge = $('#sf-glow-en', pane);
    if (ge) ge.addEventListener('change', () => mutateDraft({
      innerGlowColor: ge.checked ? (gc ? gc.value : '#BFDBFE') : '',
      innerGlowSize: ge.checked ? Math.max(12, draft.innerGlowSize) : 0,
      preset: 'none'
    }, { rerenderCtrl: true }));
    if (gc) gc.addEventListener('input', () => mutateDraft({ innerGlowColor: gc.value, preset: 'none' }));
    const cc = $('#sf-corner-color', pane);
    if (cc) cc.addEventListener('input', () => mutateDraft({ cornerColor: cc.value, preset: 'none' }));
    const vc = $('#sf-veil-color', pane);
    if (vc) vc.addEventListener('input', () => mutateDraft({ veilColor: vc.value }));

    const bindFrameRange = (id, valId, key, fmt, transform = (x) => x) => {
      const el = $(id, pane);
      if (!el) return;
      el.addEventListener('input', () => {
        const v = transform(Number(el.value));
        const lbl = $(valId, pane);
        if (lbl) lbl.textContent = fmt(el.value);
        mutateDraft({ [key]: v, preset: 'none' });
      });
    };
    bindFrameRange('#sf-b-width', '#sf-bw-val', 'borderWidth', (v) => `${v}px`);
    bindFrameRange('#sf-b-radius', '#sf-br-val', 'borderRadius', (v) => `${v}px`);
    bindFrameRange('#sf-sh-str', '#sf-sh-val', 'shadowStrength', (v) => `${v}%`);
    bindFrameRange('#sf-glow-size', '#sf-gs-val', 'innerGlowSize', (v) => `${v}px`);
    bindFrameRange('#sf-veil-op', '#sf-veil-val', 'readabilityVeil', (v) => `${v}%`, (v) => v / 100);
    bindFrameRange('#sf-draw-layer-op', '#sf-drawfit-op-val', 'drawOpacity', (v) => `${v}%`, (v) => v / 100);
  }

  /* ---------------- Top-Level Event Bindings ---------------- */
  function closeStudio() {
    document.removeEventListener('keydown', onEsc);
    overlay.remove();
  }
  function onEsc(e) {
    if (e.key === 'Escape' && !ui.saving) closeStudio();
  }
  document.addEventListener('keydown', onEsc);

  $('#sf-studio-close').addEventListener('click', () => { if (!ui.saving) closeStudio(); });
  $('#sf-studio-cancel').addEventListener('click', () => { if (!ui.saving) closeStudio(); });
  overlay.addEventListener('click', (e) => { if (e.target === overlay && !ui.saving) closeStudio(); });

  // Mode toggle: preview vs draw
  $$('[data-sf-mode]').forEach((btn) => {
    btn.addEventListener('click', () => {
      ui.stageMode = btn.dataset.sfMode;
      $$('[data-sf-mode]').forEach((b) => b.classList.toggle('is-active', b === btn));
      $('#sf-preview-panel').classList.toggle('hidden', ui.stageMode !== 'preview');
      $('#sf-card-type-tabs').classList.toggle('hidden', ui.stageMode !== 'preview');
      $('#sf-draw-panel').classList.toggle('hidden', ui.stageMode !== 'draw');
      if (ui.stageMode === 'draw') syncDrawUnderlay();
      else renderPreviewStage();
    });
  });

  // Card form toggle
  $$('[data-sf-card-type]').forEach((btn) => {
    btn.addEventListener('click', () => {
      ui.cardType = btn.dataset.sfCardType;
      $$('[data-sf-card-type]').forEach((b) => b.classList.toggle('is-active', b === btn));
      renderPreviewStage();
    });
  });

  // Aspect ratio switcher
  const widthSlider = $('#sf-preview-width');
  const widthVal = $('#sf-preview-width-val');
  $$('[data-sf-aspect]').forEach((btn) => {
    btn.addEventListener('click', () => {
      ui.aspect = btn.dataset.sfAspect;
      $$('[data-sf-aspect]').forEach((b) => b.classList.toggle('is-active', b === btn));
      const spec = ASPECT_MODES.find((m) => m.id === ui.aspect);
      if (spec && ui.aspect !== 'compare') {
        ui.previewWidth = spec.width;
        if (widthSlider) widthSlider.value = String(spec.width);
        if (widthVal) widthVal.textContent = `${spec.width}px`;
      }
      renderPreviewStage();
    });
  });

  if (widthSlider) {
    widthSlider.addEventListener('input', () => {
      ui.previewWidth = Number(widthSlider.value);
      if (widthVal) widthVal.textContent = `${ui.previewWidth}px`;
      renderPreviewStage();
    });
  }

  $('#sf-show-safezone').addEventListener('change', (e) => {
    ui.showSafeZone = e.target.checked;
    $('#sf-preview-stage').classList.toggle('sf-show-safezone', ui.showSafeZone);
  });

  // Control inspector tabs
  $$('[data-sf-ctrl]').forEach((btn) => {
    btn.addEventListener('click', () => {
      ui.ctrlTab = btn.dataset.sfCtrl;
      $$('[data-sf-ctrl]').forEach((b) => b.classList.toggle('is-active', b === btn));
      renderCtrlPane();
    });
  });

  // Draw tools bindings
  $$('[data-sf-tool]').forEach((btn) => {
    btn.addEventListener('click', () => {
      ui.tool = btn.dataset.sfTool;
      $$('[data-sf-tool]').forEach((b) => b.classList.toggle('is-active', b === btn));
      $('#sf-stamp-bar').classList.toggle('hidden', ui.tool !== 'stamp');
    });
  });
  $$('[data-sf-stamp]').forEach((btn) => {
    btn.addEventListener('click', () => {
      ui.stamp = btn.dataset.sfStamp;
      $$('[data-sf-stamp]').forEach((b) => b.classList.toggle('is-active', b === btn));
    });
  });
  const drawColorIn = $('#sf-draw-color');
  drawColorIn.addEventListener('input', () => {
    ui.color = drawColorIn.value;
    $$('[data-sf-swatch]').forEach((b) => b.classList.toggle('is-active', b.dataset.sfSwatch.toLowerCase() === ui.color.toLowerCase()));
  });
  $$('[data-sf-swatch]').forEach((btn) => {
    btn.addEventListener('click', () => {
      ui.color = btn.dataset.sfSwatch;
      drawColorIn.value = ui.color;
      $$('[data-sf-swatch]').forEach((b) => b.classList.toggle('is-active', b === btn));
    });
  });
  $('#sf-draw-size').addEventListener('input', (e) => {
    ui.size = Number(e.target.value);
    $('#sf-draw-size-val').textContent = String(ui.size);
  });
  $('#sf-draw-opacity').addEventListener('input', (e) => {
    ui.opacity = Number(e.target.value) / 100;
    $('#sf-draw-op-val').textContent = `${e.target.value}%`;
  });
  $('#sf-draw-glow').addEventListener('change', (e) => { ui.glow = e.target.checked; });
  $('#sf-draw-dash').addEventListener('change', (e) => { ui.dashed = e.target.checked; });
  $('#sf-draw-fill').addEventListener('change', (e) => { ui.fillShape = e.target.checked; });
  $('#sf-draw-safezone').addEventListener('change', (e) => {
    ui.drawSafeZone = e.target.checked;
    $('#sf-draw-safezone-guide').classList.toggle('hidden', !ui.drawSafeZone);
  });
  $('#sf-draw-undo').addEventListener('click', () => { if (historyIdx > 0) restoreCanvasSnapshot(historyIdx - 1); });
  $('#sf-draw-redo').addEventListener('click', () => { if (historyIdx < history.length - 1) restoreCanvasSnapshot(historyIdx + 1); });
  $('#sf-draw-clear').addEventListener('click', () => {
    if (mainCtx) mainCtx.clearRect(0, 0, CANVAS_W, CANVAS_H);
    pushCanvasSnapshot(true);
  });

  // Reset all to default
  $('#sf-studio-reset').addEventListener('click', () => {
    Object.assign(draft, { ...DEFAULT_SPEECH_FRAME, enabled: false });
    if (mainCtx) mainCtx.clearRect(0, 0, CANVAS_W, CANVAS_H);
    ui.draftDrawPreviewUrl = '';
    ui.canvasDirty = true;
    ui.canvasCleared = true;
    pushCanvasSnapshot(false);
    renderPreviewStage();
    renderCtrlPane();
  });

  // Save & apply
  const saveBtn = $('#sf-studio-save');
  saveBtn.addEventListener('click', async () => {
    if (ui.saving) return;
    ui.saving = true;
    saveBtn.disabled = true;
    saveBtn.textContent = '保存中…';
    try {
      let finalDrawUrl = draft.drawImageUrl || '';
      if (ui.canvasDirty) {
        if (ui.canvasCleared || !hasVisiblePixels(mainCanvas)) {
          finalDrawUrl = '';
        } else {
          const exported = await exportCanvasBlob(mainCanvas);
          if (!exported || !exported.blob) throw new Error('手绘背板导出失败，请重试');
          const file = new File([exported.blob], `speech-frame.${exported.ext}`, { type: exported.mime });
          const fd = new FormData();
          fd.append('file', file);
          const upRes = await api.upload('/api/upload/photo', fd);
          if (!upRes || !upRes.url) throw new Error('手绘背板上传失败');
          finalDrawUrl = upRes.url;
        }
      }

      const candidate = normalizeSpeechFrame({ ...draft, drawImageUrl: finalDrawUrl });
      const payloadFrame = isSpeechFrameActive(candidate) ? candidate : null;
      const res = await api.patch('/api/users/me/profile', { speech_frame: payloadFrame });
      if (showToast) {
        showToast(payloadFrame ? '发言背板装扮已保存，已应用到你的帖子卡片与评论！' : '已恢复系统默认发言背板');
      }
      closeStudio();
      if (typeof onSaved === 'function') await onSaved(res && res.user ? res.user : null);
    } catch (err) {
      if (showToast) showToast(err.message || '保存发言背板失败', true);
    } finally {
      ui.saving = false;
      if (saveBtn) {
        saveBtn.disabled = false;
        saveBtn.textContent = '💾 保存并应用到我的发言';
      }
    }
  });

  // Initial paint
  renderPreviewStage();
  renderCtrlPane();

  return { close: closeStudio };
}
