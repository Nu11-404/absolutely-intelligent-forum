/**
 * public/js/views/homeFeed.js
 * 帖子流：筛选条（用户编号 / 关键字 / 含图片 / 排序）+ 骨架屏 +
 * Staggered 交错上浮 + 加载更多。全部数据来自 GET /api/posts。
 * 顶栏全站搜索跳转 '/?q=关键字' 后，本模块会把 q 作为「标题 / 正文关键字」初始筛选。
 */
import { store, navigate, openLoginModal } from '../app.js';
import { clear, compactNumber } from '../utils/dom.js';
import { renderAvatar, renderIdentity } from '../components/badgeRenderer.js';
import { openLightbox } from './momentComposer.js';
import { shouldShowLikeExp } from './postBody.js';
import {
  node, apiGet, apiPost, apiDel, PAGE_SIZE, skeletonCards, emptyState, reportError,
  celebrate, timeText, safeMediaUrl, excerptText
} from './common.js';

const DEFAULT_FILTERS = () => ({ author: '', q: '', hasImage: false, sort: 'latest' });

/** 读取地址栏 ?q= 作为关键字筛选初值（顶栏全站搜索提交后跳转 /?q=xxx） */
function readSearchKeyword() {
  try {
    const keyword = new URLSearchParams(window.location.search).get('q');
    return keyword ? keyword.trim() : '';
  } catch (error) {
    return '';
  }
}

/** 清掉地址栏的 q 参数：只同步地址栏，不触发路由整体重渲染 */
function clearSearchParam() {
  try {
    if (!readSearchKeyword()) return;
    history.replaceState({}, '', '/');
  } catch (error) {
    /* 历史记录 API 不可用时忽略，不影响筛选逻辑 */
  }
}

/**
 * 创建帖子流区块
 * @param {{ boardId?: number|null, mode?: 'home'|'board' }} options
 * @returns {{ element: HTMLElement, reload: () => Promise<void> }}
 */
export function createFeed(options = {}) {
  const { boardId = null, mode = 'home' } = options;
  const filters = Object.assign(DEFAULT_FILTERS(), { q: readSearchKeyword() });
  let page = 0;
  let total = 0;
  let items = [];
  let loading = false;

  const filterSlot = node('div', { class: 'mt-2' });
  const feedSlot = node('div', { class: 'mt-2' });
  const element = node('div', {}, [filterSlot, feedSlot]);

  function buildQuery(targetPage) {
    const query = new URLSearchParams();
    query.set('page', String(targetPage));
    query.set('pageSize', String(PAGE_SIZE));
    if (mode === 'board' && boardId) query.set('board_id', String(boardId));
    if (filters.author) query.set('author', filters.author);
    if (filters.q) query.set('q', filters.q);
    if (filters.hasImage) query.set('has_image', '1');
    if (filters.sort === 'hot') query.set('sort', 'hot');
    return query.toString();
  }

  async function load(reset) {
    if (loading) return;
    loading = true;
    const targetPage = reset ? 1 : page + 1;
    if (reset) {
      clear(feedSlot);
      feedSlot.appendChild(skeletonCards(3));
    }
    try {
      const data = await apiGet(`/api/posts?${buildQuery(targetPage)}`);
      const next = (data && data.items) || [];
      items = reset ? next : items.concat(next);
      page = targetPage;
      const serverTotal = Number(data && data.total);
      total = Number.isFinite(serverTotal) ? serverTotal : items.length;
      renderList();
    } catch (error) {
      if (reset) {
        clear(feedSlot);
        feedSlot.appendChild(emptyState('帖子加载失败，请稍后再试'));
      }
      reportError(error, '帖子加载失败');
    } finally {
      loading = false;
    }
  }

  function renderList() {
    clear(feedSlot);
    if (!items.length) {
      feedSlot.appendChild(emptyState('还没有帖子，点击右下角按钮发第一帖吧'));
      return;
    }
    const list = node('div', { class: 'post-list' });
    items.forEach((post, index) => list.appendChild(buildPostCard(post, index)));
    feedSlot.appendChild(list);
    if (total > items.length) {
      const more = node('button', {
        class: 'btn btn-soft btn-block mt-4',
        type: 'button'
      }, `加载更多（${items.length} / ${total}）`);
      more.addEventListener('click', async () => {
        more.disabled = true;
        await load(false);
      });
      feedSlot.appendChild(more);
    }
  }

  filterSlot.appendChild(buildFilterBar(filters, () => load(true)));
  feedSlot.appendChild(skeletonCards(3));
  load(true);

  return { element, reload: () => load(true) };
}

/** 筛选条：用户编号 / 关键字 / 含图片 / 排序，回车即筛选 */
function buildFilterBar(filters, onSubmit) {
  const bar = node('form', { class: 'filter-bar', 'aria-label': '帖子筛选条' });

  const authorInput = node('input', {
    class: 'input',
    type: 'text',
    placeholder: '用户编号（如 SYZ-1001）',
    'aria-label': '按用户编号筛选'
  });
  authorInput.value = filters.author;

  const keywordInput = node('input', {
    class: 'input',
    type: 'text',
    placeholder: '标题 / 正文关键字',
    'aria-label': '按关键字筛选'
  });
  keywordInput.value = filters.q;

  const imageChip = node('button', { class: 'chip', type: 'button' }, '含图片');
  const latestChip = node('button', { class: 'chip', type: 'button' }, '最新');
  const hotChip = node('button', { class: 'chip', type: 'button' }, '最热');
  const resetButton = node('button', { class: 'btn btn-ghost btn-sm', type: 'button' }, '重置');

  function setActiveClass(target, active) {
    if (active) target.classList.add('is-active');
    else target.classList.remove('is-active');
  }

  function hasActiveFilters() {
    return Boolean(
      filters.author
      || filters.q
      || filters.hasImage
      || filters.sort !== 'latest'
      || authorInput.value.trim()
      || keywordInput.value.trim()
    );
  }

  function refreshChips() {
    setActiveClass(imageChip, filters.hasImage);
    setActiveClass(latestChip, filters.sort === 'latest');
    setActiveClass(hotChip, filters.sort === 'hot');
    const active = hasActiveFilters();
    resetButton.disabled = !active;
    resetButton.hidden = !active;
  }

  function applyInputsAndSubmit() {
    filters.author = authorInput.value.trim();
    filters.q = keywordInput.value.trim();
    refreshChips();
    onSubmit();
  }

  imageChip.addEventListener('click', () => {
    filters.hasImage = !filters.hasImage;
    refreshChips();
    onSubmit();
  });
  latestChip.addEventListener('click', () => {
    filters.sort = 'latest';
    refreshChips();
    onSubmit();
  });
  hotChip.addEventListener('click', () => {
    filters.sort = 'hot';
    refreshChips();
    onSubmit();
  });

  authorInput.addEventListener('input', refreshChips);
  keywordInput.addEventListener('input', refreshChips);
  for (const input of [authorInput, keywordInput]) {
    input.addEventListener('keydown', (event) => {
      if (event.key !== 'Enter') return;
      event.preventDefault();
      applyInputsAndSubmit();
    });
  }

  resetButton.addEventListener('click', () => {
    Object.assign(filters, DEFAULT_FILTERS());
    authorInput.value = '';
    keywordInput.value = '';
    refreshChips();
    clearSearchParam();
    onSubmit();
  });

  bar.addEventListener('submit', (event) => {
    event.preventDefault();
    applyInputsAndSubmit();
  });

  refreshChips();
  bar.appendChild(node('div', { class: 'search-bar' }, [authorInput, keywordInput]));
  bar.appendChild(node('div', { class: 'flex flex-wrap gap-1' }, [imageChip, latestChip, hotChip]));
  bar.appendChild(node('div', { class: 'action-group' }, [
    node('button', { class: 'btn btn-primary btn-sm', type: 'submit' }, '筛选'),
    resetButton
  ]));
  return bar;
}

/** 单条帖子卡片（stagger-item 配合 --i 做交错上浮） */
function buildPostCard(post, index) {
  const author = (post && post.author) || {};
  const card = node('article', {
    class: 'post-card stagger-item',
    dataset: { postId: String(post.id) },
    'aria-label': `帖子：${post.title || '无标题'}`
  });
  card.style.setProperty('--i', String(index));

  card.appendChild(node('div', { class: 'post-card-title' }, String(post.title || '无标题')));

  const excerpt = excerptText(post.excerpt || post.content, 140);
  if (excerpt) card.appendChild(node('div', { class: 'post-card-excerpt' }, excerpt));

  const media = buildPostMedia(post);
  if (media) card.appendChild(media);

  card.appendChild(node('div', { class: 'post-card-head' }, [
    renderAvatar(author, 'sm'),
    node('div', { class: 'flex flex-wrap gap-1' }, [
      renderIdentity(author, { showCode: true })
    ])
  ]));

  card.appendChild(node('div', { class: 'post-card-meta' }, [
    node('span', { class: 'text-muted' }, post.board_name ? `#${post.board_name}` : '#综合'),
    node('span', { class: 'text-muted' }, timeText(post.created_at)),
    post.is_pinned ? node('span', { class: 'chip is-active' }, '置顶') : null,
    post.is_essence ? node('span', { class: 'chip is-active' }, '精华') : null
  ]));

  let liked = Boolean(post.liked || post.is_liked);
  let likeCount = Number(post.like_count) || 0;
  let likeBusy = false;
  const formatLikeText = () => `▲ ${liked ? '已赞' : '赞'} ${compactNumber(likeCount)}`;
  const likeBtn = node('button', {
    type: 'button',
    class: liked ? 'chip is-active' : 'chip',
    'aria-pressed': String(liked),
    'aria-label': `点赞（当前 ${compactNumber(likeCount)}）`
  }, formatLikeText());

  function syncLikeChip() {
    likeBtn.textContent = formatLikeText();
    likeBtn.setAttribute('aria-pressed', String(liked));
    likeBtn.setAttribute('aria-label', `点赞（当前 ${compactNumber(likeCount)}）`);
    if (liked) likeBtn.classList.add('is-active');
    else likeBtn.classList.remove('is-active');
  }

  likeBtn.addEventListener('click', async (event) => {
    event.stopPropagation();
    if (!store.user) {
      openLoginModal();
      return;
    }
    if (likeBusy) return;
    likeBusy = true;
    const prevLiked = liked;
    const prevCount = likeCount;
    liked = !prevLiked;
    likeCount = Math.max(0, prevCount + (liked ? 1 : -1));
    syncLikeChip();
    try {
      const data = liked
        ? await apiPost(`/api/posts/${post.id}/like`, {})
        : await apiDel(`/api/posts/${post.id}/like`);
      if (data && typeof data.liked === 'boolean') liked = data.liked;
      if (data && data.like_count !== undefined) likeCount = Number(data.like_count) || 0;
      post.liked = liked;
      post.like_count = likeCount;
      syncLikeChip();
      if (liked && data && shouldShowLikeExp(data.exp)) celebrate(data.exp, likeBtn);
    } catch (error) {
      liked = prevLiked;
      likeCount = prevCount;
      post.liked = prevLiked;
      post.like_count = prevCount;
      syncLikeChip();
      reportError(error, '点赞操作失败');
    } finally {
      likeBusy = false;
    }
  });

  card.appendChild(node('div', { class: 'post-card-foot' }, [
    likeBtn,
    node('span', { class: 'text-muted' }, `评论 ${compactNumber(Number(post.comment_count) || 0)}`)
  ]));

  card.addEventListener('click', (event) => {
    if (event.target.closest('a, button, .mention, .moment-photo')) return;
    navigate(`/post/${post.id}`);
  });
  return card;
}

/** 帖图预览（最多 3 张，九宫格缩略，点击使用应用内灯箱） */
function buildPostMedia(post) {
  const safeImages = toImageList(post && post.images).map((raw) => safeMediaUrl(raw)).filter(Boolean);
  if (!safeImages.length) return null;
  const grid = node('div', { class: 'post-card-media moment-grid' });
  safeImages.slice(0, 3).forEach((src, index) => {
    const img = node('img', {
      class: 'moment-photo',
      src,
      alt: '帖子图片',
      loading: 'lazy',
      tabindex: '0',
      role: 'button',
      'aria-label': '预览图片'
    });
    img.addEventListener('click', (event) => {
      event.stopPropagation();
      openLightbox(safeImages, index);
    });
    img.addEventListener('keydown', (event) => {
      if (event.key !== 'Enter' && event.key !== ' ') return;
      event.preventDefault();
      event.stopPropagation();
      openLightbox(safeImages, index);
    });
    grid.appendChild(img);
  });
  return grid.children.length ? grid : null;
}

/** images 字段兼容数组 / JSON 字符串两种形态 */
function toImageList(value) {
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
