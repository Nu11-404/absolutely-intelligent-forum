/**
 * public/js/utils/media.js
 * 浏览器端「上传前图片压缩」：线上 Cloudflare Workers 无法运行 ffmpeg，
 * 压缩改在前端完成（Canvas 重编码为 JPEG），减少上传体积与后端压力。
 *
 * 约定：任何一步失败都**静默返回原文件** —— 压缩绝不阻断上传。
 */

/** 默认压缩参数 */
const DEFAULT_OPTIONS = {
  maxSize: 1920,          // 长边最大像素
  quality: 0.82,          // JPEG 质量
  maxBytes: 1024 * 1024,  // 压缩目标上限（1MB）
  type: 'image/jpeg'
};

/** 这些格式压缩意义不大或会丢动画，直接原样返回 */
const SKIP_TYPES = ['image/gif', 'image/svg+xml'];

/** 体积已小于上限的一半时没必要重编码 */
const SKIP_RATIO = 0.5;

/**
 * 字节数转人类可读（'2.4 MB' / '480 KB' / '512 B'）
 * @param {number} bytes
 * @returns {string}
 */
export function formatBytes(bytes) {
  const value = Number(bytes);
  if (!Number.isFinite(value) || value <= 0) return '0 B';
  if (value < 1024) return Math.round(value) + ' B';
  if (value < 1024 * 1024) return Math.round(value / 1024) + ' KB';
  const mb = value / (1024 * 1024);
  return (mb >= 10 ? mb.toFixed(0) : mb.toFixed(1).replace(/\.0$/, '')) + ' MB';
}

/** 把扩展名换成 .jpg */
function toJpegName(name) {
  const raw = String(name || 'image');
  const base = raw.replace(/\.[^./\\]+$/, '') || 'image';
  return base + '.jpg';
}

/** 解码：优先 createImageBitmap，不支持时回退 <img> + objectURL */
async function decodeImage(file) {
  if (typeof createImageBitmap === 'function') {
    try {
      return await createImageBitmap(file);
    } catch (error) {
      /* 某些浏览器对某些格式会抛错，回退到 <img> */
    }
  }
  return await loadImageElement(file);
}

/** <img> 解码回退路径 */
function loadImageElement(file) {
  return new Promise((resolve) => {
    if (typeof Image !== 'function' || typeof URL === 'undefined' || typeof URL.createObjectURL !== 'function') {
      resolve(null);
      return;
    }
    let url = '';
    try {
      url = URL.createObjectURL(file);
    } catch (error) {
      resolve(null);
      return;
    }
    const image = new Image();
    image.onload = () => {
      if (url && typeof URL.revokeObjectURL === 'function') URL.revokeObjectURL(url);
      resolve(image);
    };
    image.onerror = () => {
      if (url && typeof URL.revokeObjectURL === 'function') URL.revokeObjectURL(url);
      resolve(null);
    };
    image.src = url;
  });
}

/** canvas.toBlob 的 Promise 包装（异常一律返回 null） */
function canvasToBlob(canvas, type, quality) {
  return new Promise((resolve) => {
    if (!canvas || typeof canvas.toBlob !== 'function') {
      resolve(null);
      return;
    }
    try {
      canvas.toBlob((blob) => resolve(blob || null), type, quality);
    } catch (error) {
      resolve(null);
    }
  });
}

/**
 * 上传前压缩图片（失败静默返回原文件）
 * @param {File} file 原始文件
 * @param {{maxSize?:number, quality?:number, maxBytes?:number, type?:string}} options
 * @returns {Promise<{file:File, originalSize:number, compressedSize:number, compressed:boolean, width:number, height:number}>}
 */
export async function compressImageFile(file, options = {}) {
  const config = Object.assign({}, DEFAULT_OPTIONS, options || {});
  const originalSize = Number(file && file.size) || 0;
  const unchanged = () => ({
    file,
    originalSize,
    compressedSize: originalSize,
    compressed: false,
    width: 0,
    height: 0
  });

  try {
    if (!file || typeof file !== 'object') return unchanged();
    const type = String(file.type || '').toLowerCase();
    if (type.indexOf('image/') !== 0) return unchanged();
    if (SKIP_TYPES.indexOf(type) >= 0) return unchanged();
    // 明显小于上限的图片不值得重编码
    if (originalSize > 0 && originalSize < Number(config.maxBytes) * SKIP_RATIO) return unchanged();

    const bitmap = await decodeImage(file);
    if (!bitmap) return unchanged();

    const sourceWidth = Number(bitmap.naturalWidth || bitmap.width) || 0;
    const sourceHeight = Number(bitmap.naturalHeight || bitmap.height) || 0;
    if (!sourceWidth || !sourceHeight) {
      if (typeof bitmap.close === 'function') bitmap.close();
      return unchanged();
    }
    const longEdge = Math.max(sourceWidth, sourceHeight);
    const scale = Math.min(1, Number(config.maxSize) / longEdge);
    const width = Math.max(1, Math.round(sourceWidth * scale));
    const height = Math.max(1, Math.round(sourceHeight * scale));

    if (typeof document === 'undefined' || typeof document.createElement !== 'function') {
      if (typeof bitmap.close === 'function') bitmap.close();
      return unchanged();
    }
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const context = canvas.getContext ? canvas.getContext('2d') : null;
    if (!context) {
      if (typeof bitmap.close === 'function') bitmap.close();
      return unchanged();
    }
    context.drawImage(bitmap, 0, 0, width, height);
    if (typeof bitmap.close === 'function') bitmap.close();

    const blob = await canvasToBlob(canvas, config.type, config.quality);
    if (!blob) return unchanged();
    // 压完反而更大 → 用原文件
    if (blob.size >= originalSize && originalSize > 0) return unchanged();

    const name = toJpegName(file.name);
    let output = blob;
    if (typeof File === 'function') {
      try {
        output = new File([blob], name, { type: config.type, lastModified: Date.now() });
      } catch (error) {
        output = blob;
      }
    }
    return {
      file: output,
      originalSize,
      compressedSize: Number(blob.size) || 0,
      compressed: true,
      width,
      height
    };
  } catch (error) {
    return unchanged();
  }
}
