/**
 * public/js/views/momentComposer.js
 * 空间动态发布弹窗：文字 + 最多 9 张照片（单张 ≤1MB）+ 1 段 ≤60 秒视频（≤100MB）。
 * 上传走 POST /api/upload/photo、POST /api/upload/video；灯箱供动态图片查看复用。
 */
import { store, openLoginModal } from '../app.js';
import { openModal } from '../components/modal.js';
import { toastSuccess } from '../components/toast.js';
import { node, apiUpload, apiPost, reportError, safeMediaUrl } from './common.js';
import { compressImageFile, formatBytes } from '../utils/media.js';

const MAX_PHOTOS = 9;
const MAX_PHOTO_SIZE = 1024 * 1024;
const MAX_VIDEO_SIZE = 100 * 1024 * 1024;
const MAX_VIDEO_DURATION = 60;
/** 超过这个体积的视频提示用户先自行压缩（浏览器无法转码） */
const LARGE_VIDEO_HINT_SIZE = 20 * 1024 * 1024;

/** 全屏灯箱查看图片（支持单张 URL 或图片数组 + 起始索引；Esc / 点击遮罩关闭） */
export function openLightbox(urlOrList, altOrIndex = '空间照片') {
  const isList = Array.isArray(urlOrList);
  const items = isList
    ? urlOrList.map((u) => safeMediaUrl(u)).filter(Boolean)
    : [safeMediaUrl(urlOrList)].filter(Boolean);
  if (!items.length) return;

  let index = isList && typeof altOrIndex === 'number' && Number.isFinite(altOrIndex)
    ? Math.max(0, Math.min(items.length - 1, Math.trunc(altOrIndex)))
    : 0;
  const alt = typeof altOrIndex === 'string' && altOrIndex ? altOrIndex : '空间照片';

  const overlay = node('div', {
    class: 'lightbox fade-in',
    role: 'dialog',
    'aria-modal': 'true',
    'aria-label': alt
  });
  const img = node('img', { class: 'lightbox-img', src: items[index], alt });
  overlay.appendChild(img);

  let counter = null;
  const syncSlide = () => {
    img.src = items[index];
    if (counter) counter.textContent = `${index + 1} / ${items.length}`;
  };

  if (items.length > 1) {
    const prevBtn = node('button', {
      class: 'btn btn-soft btn-sm',
      type: 'button',
      'aria-label': '上一张'
    }, '← 上一张');
    const nextBtn = node('button', {
      class: 'btn btn-soft btn-sm',
      type: 'button',
      'aria-label': '下一张'
    }, '下一张 →');
    counter = node('span', { style: 'color:#fff;font-family:var(--font-mono);font-size:12px;padding:0 8px' }, `${index + 1} / ${items.length}`);
    prevBtn.addEventListener('click', (event) => {
      event.stopPropagation();
      index = (index - 1 + items.length) % items.length;
      syncSlide();
    });
    nextBtn.addEventListener('click', (event) => {
      event.stopPropagation();
      index = (index + 1) % items.length;
      syncSlide();
    });
    img.addEventListener('click', (event) => event.stopPropagation());
    const controls = node('div', {
      class: 'action-group',
      style: 'position:fixed;bottom:24px;left:50%;transform:translateX(-50%)'
    }, [prevBtn, counter, nextBtn]);
    overlay.appendChild(controls);
  }

  const close = () => {
    document.removeEventListener('keydown', onKey);
    overlay.remove();
  };
  const onKey = (event) => {
    if (event.key === 'Escape') close();
    else if (items.length > 1 && event.key === 'ArrowLeft') {
      index = (index - 1 + items.length) % items.length;
      syncSlide();
    } else if (items.length > 1 && event.key === 'ArrowRight') {
      index = (index + 1) % items.length;
      syncSlide();
    }
  };
  overlay.addEventListener('click', close);
  document.addEventListener('keydown', onKey);
  document.body.appendChild(overlay);
}

/** 读取本地视频时长（秒），失败返回 0 */
export function readVideoDuration(file) {
  return new Promise((resolve) => {
    const objectUrl = URL.createObjectURL(file);
    const video = document.createElement('video');
    video.preload = 'metadata';
    video.onloadedmetadata = () => {
      const duration = Number(video.duration) || 0;
      URL.revokeObjectURL(objectUrl);
      resolve(duration);
    };
    video.onerror = () => {
      URL.revokeObjectURL(objectUrl);
      resolve(0);
    };
    video.src = objectUrl;
  });
}

/** 发布动态弹窗；onCreated 在发布成功后回调（用于刷新列表） */
export function openMomentComposer(onCreated = null) {
  if (!store.user) {
    openLoginModal();
    return;
  }

  const photos = [];
  const videoState = { url: '', duration: 0 };
  const textarea = node('textarea', {
    class: 'textarea',
    rows: '3',
    placeholder: '分享此刻的心情、照片或视频…',
    'aria-label': '动态内容'
  });
  const photoInput = node('input', { class: 'input', type: 'file', accept: 'image/*', multiple: true, 'aria-label': '选择照片' });
  const videoInput = node('input', { class: 'input', type: 'file', accept: 'video/*', 'aria-label': '选择视频' });
  const preview = node('div', { class: 'moment-grid' });
  const statusLine = node('div', { class: 'form-hint' }, '照片最多 9 张且单张 ≤1MB；视频 ≤60 秒且 ≤100MB');
  // 视频过大时的单行提示（浏览器无法转码，只提示先自行压缩）
  const videoHint = node('div', { class: 'form-hint' });
  const errorLine = node('div', { class: 'form-error hidden' });

  function showError(message) {
    errorLine.textContent = message;
    errorLine.classList.remove('hidden');
  }
  function clearError() {
    errorLine.classList.add('hidden');
    errorLine.textContent = '';
  }
  function onProgress(percent) {
    if (typeof percent === 'number') statusLine.textContent = `上传中 ${Math.round(percent)}%`;
  }
  function removePhoto(url, itemEl) {
    const index = photos.indexOf(url);
    if (index >= 0) photos.splice(index, 1);
    if (itemEl && itemEl.parentNode) itemEl.remove();
    statusLine.textContent = photos.length
      ? `已添加 ${photos.length} 张照片（点击预览可移除）`
      : '照片最多 9 张且单张 ≤1MB；视频 ≤60 秒且 ≤100MB';
  }

  photoInput.addEventListener('change', async () => {
    clearError();
    const files = Array.from(photoInput.files || []);
    photoInput.value = '';
    if (!files.length) return;
    if (photos.length >= MAX_PHOTOS) {
      showError('最多只能上传 9 张照片');
      return;
    }
    for (const file of files.slice(0, MAX_PHOTOS - photos.length)) {
      // 浏览器端先压缩（失败静默回退原文件）
      statusLine.textContent = '正在压缩…';
      const compressed = await compressImageFile(file, {
        maxSize: 1920,
        quality: 0.82,
        maxBytes: MAX_PHOTO_SIZE
      });
      const uploadFile = compressed.file;
      if (compressed.compressed) {
        statusLine.textContent = '已压缩 ' + formatBytes(compressed.originalSize) + ' → ' + formatBytes(compressed.compressedSize);
      }
      if (uploadFile.size > MAX_PHOTO_SIZE) {
        showError(`${file.name} 压缩后仍超过 1MB，已跳过`);
        continue;
      }
      try {
        statusLine.textContent = '正在上传（' + (photos.length + 1) + '/9）…';
        const formData = new FormData();
        formData.append('file', uploadFile);
        const data = await apiUpload('/api/upload/photo', formData, { onProgress });
        const url = data && data.url;
        if (!url) continue;
        photos.push(url);
        const item = node('img', {
          class: 'moment-photo',
          src: safeMediaUrl(url),
          alt: '预览',
          title: '点击移除照片',
          style: 'cursor:pointer'
        });
        item.addEventListener('click', () => removePhoto(url, item));
        preview.appendChild(item);
        statusLine.textContent = `已添加 ${photos.length} 张照片（点击预览可移除）`;
      } catch (error) {
        reportError(error, `${file.name} 上传失败`);
      }
    }
  });

  videoInput.addEventListener('change', async () => {
    clearError();
    const file = (videoInput.files || [])[0];
    videoInput.value = '';
    if (!file) return;
    if (file.size > MAX_VIDEO_SIZE) {
      showError('视频不能超过 100MB');
      return;
    }
    // 视频无法在浏览器转码：超过 20MB 只给一行提示
    if (videoHint) {
      videoHint.textContent = file.size > LARGE_VIDEO_HINT_SIZE ? '大视频上传较慢，建议先自行压缩' : '';
    }
    try {
      statusLine.textContent = '正在读取视频信息…';
      const duration = await readVideoDuration(file);
      if (!duration) {
        showError('无法读取视频时长，请换一个文件');
        return;
      }
      if (duration > MAX_VIDEO_DURATION) {
        showError(`视频时长 ${Math.round(duration)} 秒，超过 60 秒限制`);
        return;
      }
      const formData = new FormData();
      formData.append('file', file);
      formData.append('duration', String(Math.round(duration)));
      const data = await apiUpload('/api/upload/video', formData, { onProgress });
      videoState.url = (data && data.url) || '';
      videoState.duration = Math.round(Number(data && data.duration) || duration);
      statusLine.textContent = `视频已上传（${videoState.duration} 秒）`;
    } catch (error) {
      reportError(error, '视频上传失败');
    }
  });

  const cancelButton = node('button', { class: 'btn btn-ghost', type: 'button' }, '取消');
  const submitButton = node('button', { class: 'btn btn-primary', type: 'button' }, '发布');
  let modal = null;
  cancelButton.addEventListener('click', () => { if (modal) modal.close(); });

  submitButton.addEventListener('click', async () => {
    clearError();
    const text = textarea.value.trim();
    if (!text && !photos.length && !videoState.url) {
      showError('请至少填写文字、上传照片或视频中的一项');
      return;
    }
    submitButton.disabled = true;
    try {
      await apiPost('/api/users/me/moments', {
        text_content: text,
        photos,
        video_url: videoState.url || null,
        video_duration: videoState.duration || 0
      });
      toastSuccess('动态已发布');
      if (modal) modal.close();
      if (typeof onCreated === 'function') onCreated();
    } catch (error) {
      showError((error && error.message) || '发布失败');
    } finally {
      submitButton.disabled = false;
    }
  });

  const body = node('div', { class: 'form' }, [
    textarea,
    node('div', { class: 'form-field' }, [node('div', { class: 'form-label' }, '照片'), photoInput]),
    node('div', { class: 'form-field' }, [node('div', { class: 'form-label' }, '视频'), videoInput, videoHint]),
    preview,
    statusLine,
    errorLine
  ]);

  modal = openModal({
    title: '发布空间动态',
    body,
    footer: node('div', { class: 'action-group' }, [cancelButton, submitButton])
  });
}
