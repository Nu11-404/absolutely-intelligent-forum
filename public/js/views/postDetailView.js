/**
 * public/js/views/postDetailView.js
 * 帖子详情：正文（特殊字体）、@提及高亮、楼层与楼中楼引用、点赞、
 * 评论、删帖、置顶、加精、发放经验（按后端返回的 canManage / canGrantExp 显示）。
 *
 * 数据来源：GET /api/posts/:id → { post, comments, liked, canManage, canGrantExp }
 */
import { store, navigate, openLoginModal } from '../app.js';
import { clear } from '../utils/dom.js';
import { confirmDialog, openModal } from '../components/modal.js';
import { toastError, toastSuccess } from '../components/toast.js';
import { renderIdentity } from '../components/badgeRenderer.js';
import { buildPostBody, applyLikeState, shouldShowLikeExp } from './postBody.js';
import { createComposer } from './postComposer.js';
import { buildCommentList } from './postComments.js';
import {
  node, apiGet, apiPost, apiDel, reportError, celebrate, skeletonCards, emptyState,
  actionButton, formField
} from './common.js';

const state = {
  postId: 0,
  post: null,
  comments: [],
  liked: false,
  canManage: false,
  canGrantExp: false,
  container: null,
  detailSlot: null,
  composerSlot: null,
  commentSlot: null,
  composer: null
};

export function destroy() {
  state.detailSlot = null;
  state.composerSlot = null;
  state.commentSlot = null;
  state.container = null;
  state.composer = null;
}

export async function render(container, params = {}) {
  state.postId = Number(params.postId) || 0;
  state.container = container;
  state.post = null;
  state.comments = [];
  state.composer = null;

  clear(container);
  const page = node('div', { class: 'fade-in' });
  container.appendChild(page);

  if (!state.postId) {
    page.appendChild(emptyState('帖子不存在或已被删除', { action: backButton() }));
    return;
  }

  const detailSlot = node('div');
  const composerSlot = node('div', { class: 'mt-4' });
  const commentSlot = node('div', { class: 'mt-2' });
  state.detailSlot = detailSlot;
  state.composerSlot = composerSlot;
  state.commentSlot = commentSlot;
  page.appendChild(detailSlot);
  page.appendChild(composerSlot);
  page.appendChild(commentSlot);
  detailSlot.appendChild(skeletonCards(2));

  await loadDetail(detailSlot, composerSlot);
}

async function loadDetail(detailSlot, composerSlot) {
  try {
    const data = await apiGet(`/api/posts/${state.postId}`);
    const post = data && data.post;
    if (!post) throw new Error('帖子不存在');
    state.post = post;
    state.comments = Array.isArray(data.comments) ? data.comments : [];
    state.liked = Boolean(data.liked);
    state.canManage = Boolean(data.canManage);
    state.canGrantExp = Boolean(data.canGrantExp);

    clear(detailSlot);
    detailSlot.appendChild(buildDetail());
    buildComposer(composerSlot);
    renderComments();
  } catch (error) {
    if (error && error.code === 'BOARD_PRIVATE') {
      // 所在版块仅对成员开放：渲染锁定卡片，不弹错误提示
      clear(detailSlot);
      detailSlot.appendChild(buildBoardPrivateCard());
      return;
    }
    clear(detailSlot);
    detailSlot.appendChild(emptyState('帖子不存在或已被删除', { action: backButton() }));
    reportError(error, '帖子加载失败');
  }
}

/** 详情正文卡片（含全部管理操作） */
function buildDetail() {
  const author = (state.post && state.post.author) || {};
  const isAuthor = Boolean(store.user && author.id === store.user.id);
  return buildPostBody(state.post, {
    liked: state.liked,
    canManage: state.canManage,
    canGrantExp: state.canGrantExp,
    isAuthor,
    onLike: toggleLike,
    onTogglePin: () => setPostFlag('pin', !state.post.is_pinned),
    onToggleEssence: () => setPostFlag('essence', !state.post.is_essence),
    onUpdated: () => {
      if (state.detailSlot && state.composerSlot) loadDetail(state.detailSlot, state.composerSlot);
    },
    onDelete: deletePost,
    onGrantExp: openGrantExp
  });
}

function buildComposer(slot) {
  clear(slot);
  const composer = createComposer({
    postId: state.postId,
    onCreated: (comment) => {
      if (comment) state.comments.push(comment);
      if (state.post) state.post.comment_count = (Number(state.post.comment_count) || 0) + 1;
      renderComments();
    }
  });
  state.composer = composer;
  slot.appendChild(composer.element);
}

function renderComments() {
  if (!state.commentSlot) return;
  clear(state.commentSlot);
  const postAuthorId = state.post && state.post.author ? state.post.author.id : null;
  state.commentSlot.appendChild(buildCommentList(state.comments, {
    onReply: (comment) => {
      if (!state.composer) return;
      state.composer.setQuote(comment);
      if (state.composer.element && typeof state.composer.element.scrollIntoView === 'function') {
        state.composer.element.scrollIntoView({ behavior: 'smooth', block: 'center' });
      }
    },
    onDelete: deleteComment
  }, { postAuthorId }));
}

/** 点赞：先乐观更新，失败回滚并提示 */
async function toggleLike(button) {
  if (!store.user) {
    openLoginModal();
    return;
  }
  const before = Boolean(state.liked);
  const next = !before;
  state.liked = next;
  state.post.like_count = Math.max(0, (Number(state.post.like_count) || 0) + (next ? 1 : -1));
  applyLikeState(button, state.liked, state.post.like_count);
  button.disabled = true;
  try {
    const data = next
      ? await apiPost(`/api/posts/${state.postId}/like`)
      : await apiDel(`/api/posts/${state.postId}/like`);
    state.liked = Boolean(data && data.liked);
    state.post.like_count = Number(data && data.like_count);
    if (!Number.isFinite(state.post.like_count)) state.post.like_count = 0;
    applyLikeState(button, state.liked, state.post.like_count);
    // 重复点赞（duplicated + awarded:0）静默；仅实际获得经验时才播放 +EXP 飘字
    if (shouldShowLikeExp(data && data.exp)) celebrate(data.exp, button);
  } catch (error) {
    state.liked = before;
    state.post.like_count = Math.max(0, (Number(state.post.like_count) || 0) + (before ? 1 : -1));
    applyLikeState(button, state.liked, state.post.like_count);
    reportError(error, '点赞失败');
  } finally {
    button.disabled = false;
  }
}

/** 置顶 / 加精 */
async function setPostFlag(kind, value) {
  if (!store.user) {
    openLoginModal();
    return;
  }
  try {
    const data = await apiPost(`/api/posts/${state.postId}/${kind}`, { value: Boolean(value) });
    if (data && data.post) state.post = Object.assign({}, state.post, data.post);
    toastSuccess(value ? '操作成功' : '已取消');
    await render(state.container, { postId: state.postId });
  } catch (error) {
    reportError(error, '操作失败');
  }
}

/** 删除帖子（作者 / 分区管理员 / 开发者） */
async function deletePost() {
  const confirmed = await confirmDialog({
    title: '删除帖子',
    message: '删除后帖子将不再展示，确定删除吗？',
    confirmText: '删除',
    danger: true
  });
  if (!confirmed) return;
  try {
    await apiDel(`/api/posts/${state.postId}`);
    toastSuccess('帖子已删除');
    navigate('/');
  } catch (error) {
    reportError(error, '删除失败');
  }
}

/** 发放经验弹窗（10 ~ 50，不受每日上限约束） */
function openGrantExp(anchor) {
  const author = state.post && state.post.author;
  if (!author) return;

  const amountInput = node('input', {
    class: 'input', type: 'number', min: '10', max: '50', value: '20', 'aria-label': '经验值'
  });
  const remarkInput = node('input', {
    class: 'input', type: 'text', placeholder: '备注（可选）', 'aria-label': '备注'
  });
  const errorLine = node('div', { class: 'form-error hidden' });
  const body = node('div', { class: 'form' }, [
    formField('发放对象', node('div', { class: 'flex flex-wrap gap-1' }, [
      renderIdentity(author, { showCode: true })
    ])),
    formField('经验值（10 ~ 50）', amountInput),
    formField('备注', remarkInput),
    errorLine
  ]);

  const cancelButton = node('button', { class: 'btn btn-ghost', type: 'button' }, '取消');
  const submitButton = node('button', { class: 'btn btn-primary', type: 'button' }, '确认发放');
  let modal = null;
  cancelButton.addEventListener('click', () => { if (modal) modal.close(); });
  submitButton.addEventListener('click', async () => {
    const amount = Math.trunc(Number(amountInput.value));
    if (!Number.isFinite(amount) || amount < 10 || amount > 50) {
      errorLine.textContent = '单次发放经验必须在 10 ~ 50 之间';
      errorLine.classList.remove('hidden');
      return;
    }
    errorLine.classList.add('hidden');
    submitButton.disabled = true;
    try {
      const remark = remarkInput.value.trim();
      const data = await apiPost(`/api/posts/${state.postId}/grant-exp`, {
        user_id: author.id,
        amount,
        remark: remark || undefined
      });
      if (modal) modal.close();
      const granted = Number(data && data.granted) || amount;
      toastSuccess(`已向 ${author.nickname} 发放 ${granted} EXP`);
      celebrate(data && data.exp, anchor);
    } catch (error) {
      errorLine.textContent = (error && error.message) || '发放失败';
      errorLine.classList.remove('hidden');
    } finally {
      submitButton.disabled = false;
    }
  });

  modal = openModal({
    title: '发放经验',
    body,
    footer: node('div', { class: 'action-group' }, [cancelButton, submitButton])
  });
}

/** 删除评论（作者 / 分区管理员 / 开发者） */
async function deleteComment(comment) {
  const confirmed = await confirmDialog({
    title: '删除评论',
    message: '确定删除这条评论吗？',
    confirmText: '删除',
    danger: true
  });
  if (!confirmed) return;
  try {
    await apiDel(`/api/posts/${state.postId}/comments/${comment.id}`);
    state.comments = state.comments.filter((item) => item.id !== comment.id);
    if (state.post) {
      state.post.comment_count = Math.max(0, (Number(state.post.comment_count) || 1) - 1);
    }
    renderComments();
    toastSuccess('评论已删除');
  } catch (error) {
    reportError(error, '删除评论失败');
  }
}

/** 所在版块仅成员可见时的锁定卡片（不弹错误 toast） */
function buildBoardPrivateCard() {
  const card = node('section', { class: 'card' });
  card.appendChild(node('div', { class: 'card-body' }, [
    emptyState('该帖子所在版块仅对成员开放', {
      icon: '🔒',
      action: actionButton('返回主页', { variant: 'primary', onClick: () => navigate('/') })
    })
  ]));
  return card;
}

function backButton() {
  const button = actionButton('返回主页', {
    variant: 'primary',
    onClick: () => navigate('/')
  });
  return button;
}
