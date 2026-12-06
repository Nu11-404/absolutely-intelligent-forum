/**
 * public/js/views/profileMoments.js
 * 个人空间动态面板：九宫格照片 + 灯箱、视频播放、本人可发布 / 删除动态。
 * 数据来源：GET /api/users/:code/moments、POST /api/users/me/moments、DELETE /api/users/me/moments/:id。
 */
import { store, openLoginModal } from '../app.js';
import { clear } from '../utils/dom.js';
import { toastSuccess } from '../components/toast.js';
import { confirmDialog } from '../components/modal.js';
import { openLightbox, openMomentComposer } from './momentComposer.js';
import {
  node, apiGet, apiDel, reportError, timeText, safeMediaUrl, richText,
  emptyState, skeletonCards
} from './common.js';

const PAGE_SIZE = 20;

/** photos 字段兼容数组 / JSON 字符串 */
function photoList(moment) {
  const value = moment && moment.photos !== undefined ? moment.photos : moment && moment.photos_json;
  if (Array.isArray(value)) return value;
  if (typeof value === 'string' && value.trim()) {
    try {
      const parsed = JSON.parse(value);
      return Array.isArray(parsed) ? parsed : [];
    } catch (error) {
      return [];
    }
  }
  return [];
}

/** 动态媒体统计（照片数 / 是否含视频），用于卡片脚注展示 */
export function countMomentMedia(moment) {
  return {
    photos: photoList(moment).length,
    hasVideo: Boolean(moment && moment.video_url)
  };
}

/** 渲染空间动态面板（挂载到 slot，内部自行加载与刷新） */
export async function renderMomentsPanel(slot, options = {}, legacyIsSelf = false) {
  const user = options && options.user ? options.user : options;
  const isSelf = options && options.user ? Boolean(options.isSelf) : Boolean(legacyIsSelf);
  if (!user || !user.code) {
    clear(slot);
    slot.appendChild(emptyState('用户信息缺失'));
    return;
  }

  const reload = () => renderMomentsPanel(slot, { user, isSelf });
  const wrap = node('section', { class: 'card' });
  const composeButton = isSelf
    ? node('button', { class: 'btn btn-primary btn-sm', type: 'button', 'aria-label': '发布空间动态' }, '＋ 发布动态')
    : null;
  if (composeButton) composeButton.addEventListener('click', () => openMomentComposer(reload));

  wrap.appendChild(node('div', { class: 'card-header' }, [
    node('div', { class: 'spacer' }, [
      node('div', { class: 'card-title' }, '空间动态')
    ]),
    composeButton
  ]));
  const body = node('div', { class: 'card-body' }, skeletonCards(2));
  wrap.appendChild(body);

  clear(slot);
  slot.appendChild(wrap);

  const pager = { page: 1, total: 0, count: 0 };
  let loading = false;

  async function loadPage(reset) {
    if (loading) return;
    loading = true;
    try {
      const data = await apiGet(`/api/users/${encodeURIComponent(user.code)}/moments?page=${pager.page}&pageSize=${PAGE_SIZE}`);
      const moments = (data && data.items) || [];
      pager.total = Number(data && data.total);
      if (!Number.isFinite(pager.total)) pager.total = pager.count + moments.length;
      pager.count += moments.length;

      if (reset) clear(body);
      if (!pager.count) {
        body.appendChild(emptyState(isSelf ? '还没有发布动态，记录一下今天吧' : 'TA 还没有发布空间动态'));
        return;
      }

      let list = body.querySelector('.post-list');
      if (!list) {
        list = node('div', { class: 'post-list' });
        body.appendChild(list);
      }
      for (const moment of moments) list.appendChild(buildMomentCard(moment, { isSelf, reload }));

      const oldMore = body.querySelector('[data-role="moments-more"]');
      if (oldMore) oldMore.remove();
      if (pager.total > pager.count) {
        const more = node('button', {
          class: 'btn btn-soft btn-block mt-4',
          type: 'button'
        }, `加载更多（${pager.count} / ${pager.total}）`);
        more.dataset.role = 'moments-more';
        more.addEventListener('click', async () => {
          more.disabled = true;
          pager.page += 1;
          await loadPage(false);
        });
        body.appendChild(more);
      }
    } catch (error) {
      if (reset) {
        clear(body);
        if (error && error.status === 401) {
          const loginButton = node('button', { class: 'btn btn-primary btn-sm', type: 'button' }, '去登录');
          loginButton.addEventListener('click', () => openLoginModal());
          body.appendChild(emptyState('登录后可查看 TA 的空间动态', { action: loginButton }));
          return;
        }
        body.appendChild(emptyState('空间动态加载失败'));
      }
      reportError(error, '空间动态加载失败');
    } finally {
      loading = false;
    }
  }

  await loadPage(true);
}

/** 单条动态卡片：文字 + 九宫格照片 + 视频 + 删除按钮 */
function buildMomentCard(moment, options = {}) {
  const { isSelf = false, reload = null } = options;
  const card = node('div', { class: 'moment-card' });

  if (moment.text_content) {
    card.appendChild(richText(moment.text_content, { className: 'comment-content' }));
  }

  const safePhotos = photoList(moment).map((raw) => safeMediaUrl(raw)).filter(Boolean);
  if (safePhotos.length) {
    const grid = node('div', { class: 'moment-grid' });
    safePhotos.forEach((src, index) => {
      const image = node('img', { class: 'moment-photo', src, alt: '空间照片', loading: 'lazy' });
      image.addEventListener('click', () => openLightbox(safePhotos, index));
      grid.appendChild(image);
    });
    if (grid.children.length) card.appendChild(grid);
  }

  if (moment.video_url) {
    const videoSrc = safeMediaUrl(moment.video_url);
    if (videoSrc) {
      card.appendChild(node('video', {
        class: 'moment-photo',
        src: videoSrc,
        controls: true,
        preload: 'metadata',
        style: 'max-height:360px;aspect-ratio:auto;cursor:default'
      }));
    }
  }

  const media = countMomentMedia(moment);
  const footer = node('div', { class: 'card-footer flex flex-wrap gap-2' }, [
    node('span', { class: 'text-muted' }, timeText(moment.created_at)),
    media.photos ? node('span', { class: 'text-muted' }, `${media.photos} 张照片`) : null,
    moment.video_duration ? node('span', { class: 'text-muted' }, `${moment.video_duration} 秒视频`) : null
  ]);

  if (isSelf) {
    const deleteButton = node('button', {
      class: 'btn btn-danger btn-sm',
      type: 'button',
      style: 'margin-left:auto'
    }, '删除动态');
    deleteButton.dataset.id = String(moment.id);
    deleteButton.addEventListener('click', async () => {
      const confirmed = await confirmDialog({
        title: '删除动态',
        message: '删除后无法恢复，确定要删除这条空间动态吗？',
        confirmText: '删除',
        danger: true
      });
      if (!confirmed) return;
      deleteButton.disabled = true;
      try {
        await apiDel(`/api/users/me/moments/${moment.id}`);
        toastSuccess('动态已删除');
        if (typeof reload === 'function') reload();
      } catch (error) {
        reportError(error, '删除动态失败');
        deleteButton.disabled = false;
      }
    });
    footer.appendChild(deleteButton);
  }
  card.appendChild(footer);
  return card;
}

/** 当前用户可发布动态（供个人主页判断） */
export function canPublishMoment() {
  return Boolean(store.user);
}
