/**
 * public/js/components/avatarCropper.js
 * 头像可视化裁剪：正方形裁剪区 + 圆形遮罩预览，支持拖动 / 滚轮 / 滑杆 / 双指缩放。
 * 只接受本地 File（objectURL 解码），不涉及远程 URL，避免 canvas 被跨域污染。
 */
import { el } from '../utils/dom.js';
import { openModal } from './modal.js';

/** 缩放范围（滑杆 0.5x ~ 3x；小于 1x 会被「盖满裁剪区」规则兜住） */
const MIN_ZOOM = 0.5;
const MAX_ZOOM = 3;
/** 裁剪区边长：min(320px, 80vw) */
const STAGE_MAX = 320;
const STAGE_VIEWPORT_RATIO = 0.8;

function clamp(value, min, max) {
  return Math.min(max, Math.max(min, value));
}

/**
 * 打开头像裁剪器
 * @param {{file:File, size?:number, quality?:number, onConfirm?:Function, onCancel?:Function}} options
 * @returns {{close:Function}}
 */
export function openAvatarCropper({ file = null, size = 512, quality = 0.9, onConfirm = null, onCancel = null } = {}) {
  const stageSize = Math.max(160, Math.min(STAGE_MAX, Math.floor((window.innerWidth || 360) * STAGE_VIEWPORT_RATIO)));
  const state = {
    zoom: 1,
    offsetX: 0,
    offsetY: 0,
    coverScale: 1,
    naturalWidth: 0,
    naturalHeight: 0,
    ready: false
  };
  let objectUrl = '';
  let finished = false;
  let modal = null;

  const stage = el('div', {
    class: 'avatar-cropper-stage',
    style: 'width:' + stageSize + 'px;height:' + stageSize + 'px;background:var(--c-surface-sunken);cursor:grab'
  });
  const imageEl = el('img', {
    alt: '待裁剪的头像',
    draggable: 'false',
    style: 'position:absolute;left:0;top:0;max-width:none;user-select:none;-webkit-user-drag:none;transform-origin:0 0'
  });
  const mask = el('div', { class: 'avatar-cropper-mask', 'aria-hidden': 'true' });
  stage.appendChild(imageEl);
  stage.appendChild(mask);

  const zoomInput = el('input', {
    class: 'input',
    type: 'range',
    min: String(MIN_ZOOM),
    max: String(MAX_ZOOM),
    step: '0.05',
    value: '1',
    'aria-label': '缩放图片'
  });
  zoomInput.addEventListener('input', () => setZoom(Number(zoomInput.value)));

  const body = el('div', { class: 'avatar-cropper' }, [
    stage,
    zoomInput,
    el('div', { class: 'form-hint' }, '拖动图片调整位置，滚轮 / 滑杆缩放（0.5x ~ 3x）')
  ]);
  const resetButton = el('button', {
    class: 'btn btn-ghost btn-sm',
    type: 'button',
    onClick: () => {
      state.zoom = 1;
      centerImage();
      updateSlider();
    }
  }, '重置');
  const cancelButton = el('button', {
    class: 'btn btn-ghost',
    type: 'button',
    onClick: () => cancel()
  }, '取消');
  const confirmButton = el('button', {
    class: 'btn btn-primary',
    type: 'button',
    onClick: () => { void confirm(); }
  }, '确认');
  const footer = el('div', { class: 'flex gap-2' }, [
    resetButton,
    el('div', { class: 'spacer' }),
    cancelButton,
    confirmButton
  ]);

  function releaseUrl() {
    if (objectUrl && typeof URL !== 'undefined' && typeof URL.revokeObjectURL === 'function') {
      URL.revokeObjectURL(objectUrl);
    }
    objectUrl = '';
  }

  function effectiveScale() {
    return state.coverScale * Math.max(state.zoom, 1);
  }

  /** 限制图片始终盖满裁剪区（拖出边界自动回弹） */
  function clampOffset() {
    const scale = effectiveScale();
    const width = state.naturalWidth * scale;
    const height = state.naturalHeight * scale;
    state.offsetX = clamp(state.offsetX, stageSize - width, 0);
    state.offsetY = clamp(state.offsetY, stageSize - height, 0);
  }

  function applyTransform() {
    const scale = effectiveScale();
    imageEl.style.transform = 'translate(' + state.offsetX + 'px,' + state.offsetY + 'px) scale(' + scale + ')';
  }

  function centerImage() {
    const scale = effectiveScale();
    state.offsetX = (stageSize - state.naturalWidth * scale) / 2;
    state.offsetY = (stageSize - state.naturalHeight * scale) / 2;
    clampOffset();
    applyTransform();
  }

  function updateSlider() {
    if (zoomInput) zoomInput.value = String(state.zoom);
  }

  /** 以裁剪区中心为锚点缩放 */
  function setZoom(value) {
    const next = clamp(Number(value) || 1, MIN_ZOOM, MAX_ZOOM);
    const previousScale = state.coverScale * Math.max(state.zoom, 1);
    state.zoom = next;
    const nextScale = effectiveScale();
    if (previousScale > 0) {
      const ratio = nextScale / previousScale;
      const center = stageSize / 2;
      state.offsetX = center - (center - state.offsetX) * ratio;
      state.offsetY = center - (center - state.offsetY) * ratio;
    }
    clampOffset();
    applyTransform();
    updateSlider();
  }

  function finish(outputFile, meta) {
    if (finished) return;
    finished = true;
    releaseUrl();
    if (modal) modal.close();
    if (typeof onConfirm === 'function') onConfirm(outputFile || file, meta || { width: size, height: size });
  }

  function cancel() {
    if (finished) return;
    finished = true;
    releaseUrl();
    if (modal) modal.close();
    if (typeof onCancel === 'function') onCancel();
  }

  /** 任何异常都回退原图，不阻断上传 */
  function fallback(reason) {
    console.warn('[avatarCropper] ' + reason + '，回退使用原文件');
    finish(file, { width: 0, height: 0 });
  }

  /* ---------------- 解码 ---------------- */
  if (!file) {
    fallback('没有可裁剪的文件');
    return { close: () => {} };
  }
  try {
    objectUrl = URL.createObjectURL(file);
  } catch (error) {
    fallback('无法读取文件');
    return { close: () => {} };
  }
  imageEl.onload = () => {
    state.naturalWidth = Number(imageEl.naturalWidth || imageEl.width) || 0;
    state.naturalHeight = Number(imageEl.naturalHeight || imageEl.height) || 0;
    if (!state.naturalWidth || !state.naturalHeight) {
      fallback('图片解码失败');
      return;
    }
    state.coverScale = Math.max(stageSize / state.naturalWidth, stageSize / state.naturalHeight);
    imageEl.style.width = state.naturalWidth + 'px';
    imageEl.style.height = state.naturalHeight + 'px';
    state.ready = true;
    state.zoom = 1;
    centerImage();
    updateSlider();
  };
  imageEl.onerror = () => fallback('图片解码失败');
  imageEl.src = objectUrl;

  /* ---------------- 拖动 / 双指缩放 ---------------- */
  const pointers = new Map();
  let dragState = null;
  let pinchState = null;

  function pointerDistance() {
    const points = Array.from(pointers.values());
    if (points.length < 2) return 0;
    const dx = points[0].x - points[1].x;
    const dy = points[0].y - points[1].y;
    return Math.sqrt(dx * dx + dy * dy);
  }

  stage.addEventListener('pointerdown', (event) => {
    if (!state.ready) return;
    pointers.set(event.pointerId, { x: event.clientX, y: event.clientY });
    if (typeof stage.setPointerCapture === 'function') {
      try {
        stage.setPointerCapture(event.pointerId);
      } catch (error) {
        /* 某些环境不支持捕获，忽略 */
      }
    }
    if (pointers.size === 1) {
      dragState = { px: event.clientX, py: event.clientY, x: state.offsetX, y: state.offsetY };
      stage.style.cursor = 'grabbing';
    } else if (pointers.size === 2) {
      dragState = null;
      pinchState = { distance: pointerDistance(), zoom: state.zoom };
    }
    event.preventDefault();
  });

  stage.addEventListener('pointermove', (event) => {
    if (!state.ready || !pointers.has(event.pointerId)) return;
    pointers.set(event.pointerId, { x: event.clientX, y: event.clientY });
    if (pointers.size >= 2 && pinchState) {
      const distance = pointerDistance();
      if (pinchState.distance > 0) setZoom(pinchState.zoom * (distance / pinchState.distance));
      return;
    }
    if (!dragState) return;
    state.offsetX = dragState.x + (event.clientX - dragState.px);
    state.offsetY = dragState.y + (event.clientY - dragState.py);
    clampOffset();
    applyTransform();
  });

  function endPointer(event) {
    pointers.delete(event.pointerId);
    if (pointers.size < 2) pinchState = null;
    if (pointers.size === 0) {
      dragState = null;
      stage.style.cursor = 'grab';
    }
  }
  stage.addEventListener('pointerup', endPointer);
  stage.addEventListener('pointercancel', endPointer);

  stage.addEventListener('wheel', (event) => {
    if (!state.ready) return;
    event.preventDefault();
    setZoom(state.zoom * (event.deltaY > 0 ? 0.92 : 1.08));
  }, { passive: false });

  /* ---------------- 导出 ---------------- */
  async function confirm() {
    if (!state.ready) {
      fallback('图片尚未就绪');
      return;
    }
    const scale = effectiveScale();
    const sourceSize = stageSize / scale;
    const sourceX = clamp(-state.offsetX / scale, 0, Math.max(0, state.naturalWidth - sourceSize));
    const sourceY = clamp(-state.offsetY / scale, 0, Math.max(0, state.naturalHeight - sourceSize));
    let blob = null;
    try {
      const canvas = document.createElement('canvas');
      canvas.width = size;
      canvas.height = size;
      const context = canvas.getContext ? canvas.getContext('2d') : null;
      if (!context) {
        fallback('画布创建失败');
        return;
      }
      context.drawImage(imageEl, sourceX, sourceY, sourceSize, sourceSize, 0, 0, size, size);
      blob = await new Promise((resolve) => {
        try {
          canvas.toBlob((result) => resolve(result || null), 'image/jpeg', quality);
        } catch (error) {
          resolve(null);
        }
      });
    } catch (error) {
      fallback('绘制失败');
      return;
    }
    if (!blob) {
      fallback('导出 JPEG 失败');
      return;
    }
    let output = blob;
    try {
      output = new File([blob], 'avatar.jpg', { type: 'image/jpeg' });
    } catch (error) {
      output = blob;
    }
    finish(output, { width: size, height: size });
  }

  modal = openModal({
    title: '调整头像',
    body,
    footer,
    size: 'sm',
    onClose: () => {
      if (finished) return;
      finished = true;
      releaseUrl();
      if (typeof onCancel === 'function') onCancel();
    }
  });

  return { close: () => cancel() };
}
