/**
 * public/js/views/postComments.js
 * 帖子评论渲染：楼层（顶层评论）+ 楼中楼（引用回复）。
 * 后端返回的是平铺数组，前端按 quote_comment_id 组织成两层结构。
 */
import { renderAvatar, renderIdentity } from '../components/badgeRenderer.js';
import { node, richText, timeText, excerptText, emptyState } from './common.js';

/**
 * 找到评论所属的根楼层 ID：楼中楼统一挂在根楼层下，避免多层嵌套。
 * @param {object} comment 评论
 * @param {Map<number, object>} byId 评论索引
 */
function rootIdOf(comment, byId) {
  const quoteId = comment.quote && comment.quote.id;
  const first = quoteId ? byId.get(quoteId) : null;
  if (!first) return null;
  let current = first;
  let rootId = first.id;
  let guard = 0;
  while (current && current.quote && current.quote.id && guard < 5) {
    const parent = byId.get(current.quote.id);
    if (!parent) break;
    current = parent;
    rootId = parent.id;
    guard += 1;
  }
  return rootId;
}

/** 评论树统计：总条数 / 楼层数 / 楼中楼数（列表摘要与帖子评论计数共用） */
export function summarizeComments(comments) {
  const source = Array.isArray(comments) ? comments : [];
  const byId = new Map();
  for (const comment of source) byId.set(comment.id, comment);
  let floors = 0;
  let replies = 0;
  for (const comment of source) {
    const rootId = comment.quote && comment.quote.id ? rootIdOf(comment, byId) : null;
    if (rootId && byId.has(rootId) && rootId !== comment.id) replies += 1;
    else floors += 1;
  }
  return { total: source.length, floors, replies };
}

/** 引用卡片（左边框缩进的引用块），评论与评论框预览共用 */
export function buildQuoteCard(quote) {
  const author = (quote && quote.author) || {};
  return node('div', { class: 'comment-quote' }, [
    node('div', { class: 'comment-head' }, [
      node('span', { class: 'identity-name' }, `@${author.nickname || '匿名用户'}`),
      node('span', { class: 'text-muted' }, author.code ? `（${author.code}）` : '')
    ]),
    node('div', { class: 'text-muted truncate' }, excerptText(quote && quote.content, 90))
  ]);
}

/** 单条评论节点（floorLabel：'#1 楼' 或 '楼中楼'） */
function buildCommentItem(comment, replies, handlers, floorLabel, options = {}) {
  const author = (comment && comment.author) || {};
  const item = node('div', { class: 'comment-item' });
  const isPostAuthor = Boolean(options.postAuthorId && author.id === options.postAuthorId);

  const header = node('div', { class: 'comment-head' }, [
    renderAvatar(author, 'sm'),
    node('div', { class: 'flex flex-wrap gap-1' }, [
      renderIdentity(author, { showCode: true }),
      isPostAuthor ? node('span', { class: 'badge badge-role badge-admin' }, '楼主') : null,
      node('span', { class: 'text-muted' }, `${floorLabel} · ${timeText(comment.created_at)}`)
    ])
  ]);

  const body = node('div', { class: 'comment-body' }, [header]);
  if (comment.quote) body.appendChild(buildQuoteCard(comment.quote));
  body.appendChild(richText(comment.content, { className: 'comment-content' }));

  const actions = node('div', { class: 'comment-actions' });
  const replyButton = node('button', { class: 'btn btn-ghost btn-sm', type: 'button' }, '回复');
  replyButton.addEventListener('click', () => {
    if (typeof handlers.onReply === 'function') handlers.onReply(comment);
  });
  actions.appendChild(replyButton);

  if (comment.canDelete) {
    const deleteButton = node('button', { class: 'btn btn-danger btn-sm', type: 'button' }, '删除');
    deleteButton.addEventListener('click', () => {
      if (typeof handlers.onDelete === 'function') handlers.onDelete(comment);
    });
    actions.appendChild(deleteButton);
  }
  body.appendChild(actions);
  item.appendChild(body);

  if (Array.isArray(replies) && replies.length) {
    const repliesWrap = node('div', { class: 'comment-replies' });
    for (const reply of replies) {
      repliesWrap.appendChild(buildCommentItem(reply, [], handlers, '楼中楼', options));
    }
    item.appendChild(repliesWrap);
  }
  return item;
}

/**
 * 构造完整评论列表
 * @param {Array} comments 后端平铺评论数组
 * @param {{ onReply?: Function, onDelete?: Function }} handlers 交互回调
 * @param {{ postAuthorId?: number }} options 楼主标识所需的作者 ID
 */
export function buildCommentList(comments, handlers = {}, options = {}) {
  const list = node('div', { class: 'comment-list' });
  const source = Array.isArray(comments) ? comments : [];
  if (!source.length) {
    list.appendChild(emptyState('还没有评论，来说两句吧'));
    return list;
  }

  const byId = new Map();
  for (const comment of source) byId.set(comment.id, comment);

  const rootIds = new Set();
  const roots = [];
  const repliesMap = new Map();

  // 第一遍：没有有效引用的评论即为顶层楼层
  for (const comment of source) {
    const quoteId = comment.quote && comment.quote.id;
    if (!quoteId || !byId.has(quoteId)) {
      rootIds.add(comment.id);
      roots.push(comment);
    }
  }
  // 第二遍：其余评论挂到所属根楼层
  for (const comment of source) {
    if (rootIds.has(comment.id)) continue;
    const rootId = rootIdOf(comment, byId);
    if (!rootId || !rootIds.has(rootId)) {
      rootIds.add(comment.id);
      roots.push(comment);
      continue;
    }
    if (!repliesMap.has(rootId)) repliesMap.set(rootId, []);
    repliesMap.get(rootId).push(comment);
  }

  const summary = summarizeComments(source);
  list.appendChild(node('div', { class: 'card-sub text-muted' },
    `共 ${summary.total} 条评论 · ${summary.floors} 层楼 · ${summary.replies} 条楼中楼`));

  // 按评论 ID 升序（自增主键即发布时间顺序），楼层从 #1 开始编号
  roots.sort((left, right) => Number(left.id) - Number(right.id));
  roots.forEach((root, index) => {
    const replies = (repliesMap.get(root.id) || []).slice()
      .sort((left, right) => Number(left.id) - Number(right.id));
    list.appendChild(buildCommentItem(root, replies, handlers, `#${index + 1} 楼`, options));
  });
  return list;
}
