/**
 * public/js/views/postBody.js
 * 帖子正文卡片：特殊发文字体（post-font-<style>）、@提及高亮、配图，
 * 以及点赞 / 置顶 / 加精 / 删帖 / 发放经验等操作按钮。
 *
 * 后端特殊字体仅对获得授权的用户生效（board_members.special_font_style），
 * 前端在 richText 中按白名单校验后再拼接 class，非法值直接忽略。
 * 导出：likeLabel / applyLikeState / shouldShowLikeExp / toImageList / postImageCount / buildPostMeta / buildPostBody。
 */
import { compactNumber } from '../utils/dom.js';
import { renderAvatar, renderIdentity } from '../components/badgeRenderer.js';
import { openLightbox } from './momentComposer.js';
import { openComposeModal } from '../components/composeModal.js';
import { node, richText, timeText, safeMediaUrl, actionButton } from './common.js';

/** 点赞按钮文案：'已赞 12' / '点赞 12' */
export function likeLabel(liked, count) {
  return `${liked ? '已赞' : '点赞'} ${compactNumber(Number(count) || 0)}`;
}

/** 乐观更新点赞按钮状态（失败回滚时也复用本函数） */
export function applyLikeState(button, liked, count) {
  if (!button) return;
  button.textContent = likeLabel(liked, count);
}

/**
 * 点赞经验是否应当飘字：只有实际发放经验（awarded > 0）才播放。
 * 重复点赞（duplicated:true + awarded:0）或达到每日上限时静默处理：
 * 不飘字、不报错，点赞本身照常成功。
 */
export function shouldShowLikeExp(expResult) {
  if (!expResult || typeof expResult !== 'object') return false;
  if (expResult.duplicated) return false;
  return Number(expResult.awarded) > 0;
}

/** images 字段兼容数组 / JSON 字符串两种形态 */
export function toImageList(value) {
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

/** 帖子图片数量（用于「含图片 / 共 N 张图片」提示） */
export function postImageCount(post) {
  return toImageList(post && post.images).length;
}

/** 帖子作者行：头像 + 身份头衔 + 编号 + 置顶 / 精华标记 */
function buildPostHead(post) {
  const author = (post && post.author) || {};
  return node('div', { class: 'post-card-head' }, [
    renderAvatar(author, 'md'),
    node('div', { class: 'flex flex-wrap gap-1' }, [
      renderIdentity(author, { showCode: true }),
      post.is_pinned ? node('span', { class: 'chip is-active' }, '置顶') : null,
      post.is_essence ? node('span', { class: 'chip is-active' }, '精华') : null
    ])
  ]);
}

/** 元信息行：所属版块 / 发布时间 / 图片标记 */
export function buildPostMeta(post) {
  const imageCount = postImageCount(post);
  let imageHint = null;
  if (imageCount > 1) imageHint = `共 ${imageCount} 张图片`;
  else if (imageCount === 1 || post.has_image) imageHint = '含图片';
  return node('div', { class: 'post-card-meta' }, [
    node('span', { class: 'text-muted' }, post.board_name ? `#${post.board_name}` : '#综合'),
    node('span', { class: 'text-muted' }, timeText(post.created_at)),
    imageHint ? node('span', { class: 'text-muted' }, imageHint) : null,
    post.updated_at && post.updated_at !== post.created_at
      ? node('span', { class: 'text-muted' }, '已编辑')
      : null
  ]);
}

/**
 * 构造帖子正文卡片
 * @param {object} post 后端返回的帖子对象
 * @param {{
 *   liked?: boolean, canManage?: boolean, canGrantExp?: boolean, isAuthor?: boolean,
 *   onLike?: (button:HTMLElement)=>void, onTogglePin?: Function, onToggleEssence?: Function,
 *   onUpdated?: (updated:object)=>void, onDelete?: Function, onGrantExp?: (button:HTMLElement)=>void
 * }} options 状态与交互回调
 */
export function buildPostBody(post, options = {}) {
  const {
    liked = false,
    canManage = false,
    canGrantExp = false,
    isAuthor = false,
    onLike = null,
    onTogglePin = null,
    onToggleEssence = null,
    onUpdated = null,
    onDelete = null,
    onGrantExp = null
  } = options;
  const card = node('article', { class: 'post-card fade-in' });

  card.appendChild(buildPostHead(post));
  card.appendChild(node('div', { class: 'post-card-title' }, String(post.title || '无标题')));
  card.appendChild(buildPostMeta(post));
  card.appendChild(richText(post.content, {
    className: 'comment-content',
    fontStyle: post.font_style,
    markdown: !post.disable_markdown
  }));

  const media = buildMedia(post);
  if (media) card.appendChild(media);

  const actions = node('div', { class: 'post-card-foot action-group' });
  const likeButton = node('button', { class: 'btn btn-soft btn-sm', type: 'button' },
    likeLabel(liked, post.like_count));
  likeButton.addEventListener('click', () => {
    if (typeof onLike === 'function') onLike(likeButton);
  });
  actions.appendChild(likeButton);

  if (canManage) {
    actions.appendChild(actionButton(post.is_pinned ? '取消置顶' : '置顶', {
      onClick: () => { if (typeof onTogglePin === 'function') onTogglePin(); }
    }));
    actions.appendChild(actionButton(post.is_essence ? '取消加精' : '加精', {
      onClick: () => { if (typeof onToggleEssence === 'function') onToggleEssence(); }
    }));
  }
  if (canManage || isAuthor) {
    actions.appendChild(actionButton('编辑', {
      variant: 'ghost',
      onClick: () => openComposeModal({
        editPost: post,
        onUpdated: (updated) => {
          if (updated && typeof updated === 'object') Object.assign(post, updated);
          if (typeof onUpdated === 'function') onUpdated(updated);
        }
      })
    }));
    actions.appendChild(actionButton('删除帖子', {
      variant: 'danger',
      onClick: () => { if (typeof onDelete === 'function') onDelete(); }
    }));
  }
  if (canGrantExp) {
    actions.appendChild(actionButton('发放经验', {
      variant: 'primary',
      onClick: () => { if (typeof onGrantExp === 'function') onGrantExp(likeButton); }
    }));
  }
  card.appendChild(actions);
  return card;
}

/** 帖子配图九宫格（点击用应用内灯箱预览） */
function buildMedia(post) {
  const safeImages = toImageList(post && post.images).map((raw) => safeMediaUrl(raw)).filter(Boolean);
  if (!safeImages.length) return null;
  const grid = node('div', { class: 'post-card-media moment-grid' });
  safeImages.forEach((src, index) => {
    const img = node('img', {
      class: 'moment-photo',
      src,
      alt: '帖子图片',
      loading: 'lazy',
      tabindex: '0',
      role: 'button',
      'aria-label': '预览图片'
    });
    img.addEventListener('click', () => openLightbox(safeImages, index));
    img.addEventListener('keydown', (event) => {
      if (event.key !== 'Enter' && event.key !== ' ') return;
      event.preventDefault();
      openLightbox(safeImages, index);
    });
    grid.appendChild(img);
  });
  return grid.children.length ? grid : null;
}