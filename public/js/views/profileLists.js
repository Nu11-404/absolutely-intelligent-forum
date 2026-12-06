/**
 * public/js/views/profileLists.js
 * 个人主页列表区块：历史帖子时间轴（支持加载更多）与关注 / 粉丝列表。
 *
 * 数据来源：
 *   GET /api/users/:code/posts?page&pageSize   历史帖子
 *   GET /api/users/me/following               我的关注（仅本人）
 *   GET /api/users/me/followers               我的粉丝（仅本人）
 */
import { navigate } from '../app.js';
import { clear } from '../utils/dom.js';
import { buildUserCard } from './common.js';
import {
  node, apiGet, reportError, timeText, excerptText, skeletonCards, emptyState, actionButton
} from './common.js';

const PAGE_SIZE = 20;

/** 可复用的用户网格（关注 / 粉丝 / 好友等列表共用） */
export function buildUserGrid(users) {
  const grid = node('div', { class: 'flex flex-wrap gap-2' });
  for (const user of users) {
    if (!user) continue;
    grid.appendChild(buildUserCard(user));
  }
  return grid;
}

/** 列表区块标题 */
function buildSectionHeader(title, subtitle) {
  return node('div', { class: 'card-header' }, [
    node('div', {}, [
      node('div', { class: 'card-title' }, String(title)),
      subtitle ? node('div', { class: 'card-sub text-muted' }, String(subtitle)) : null
    ])
  ]);
}

/** 时间轴单条：时间点 + 帖子卡片 */
function buildTimelineItem(post) {
  const item = node('div', { class: 'timeline-item' }, [
    node('span', { class: 'timeline-dot' })
  ]);
  const card = node('div', { class: 'card' }, [
    node('div', { class: 'card-body' }, [
      node('div', { class: 'card-title' }, String(post.title || '无标题')),
      node('div', { class: 'card-sub text-muted' },
        `${post.board_name || '综合'} · ${timeText(post.created_at)}`),
      node('div', { class: 'text-muted truncate' }, excerptText(post.excerpt || post.content, 80))
    ])
  ]);
  card.style.cursor = 'pointer';
  card.addEventListener('click', () => navigate(`/post/${post.id}`));
  item.appendChild(card);
  return item;
}

/** 历史帖子时间轴：GET /api/users/:code/posts */
export async function renderTimeline(slot, code) {
  clear(slot);
  const holder = node('div');
  slot.appendChild(holder);
  const counter = { page: 1, total: 0, count: 0 };
  let loading = false;

  async function load(reset) {
    if (loading) return;
    loading = true;
    if (reset) {
      clear(holder);
      holder.appendChild(skeletonCards(2));
    }
    try {
      const query = `?page=${counter.page}&pageSize=${PAGE_SIZE}`;
      const data = await apiGet(`/api/users/${encodeURIComponent(code)}/posts${query}`);
      const posts = (data && data.items) || [];
      counter.total = Number(data && data.total) || posts.length;
      counter.count += posts.length;
      if (reset) clear(holder);
      if (!counter.count) {
        holder.appendChild(emptyState('还没有发布过帖子', {
          action: actionButton('回主页发第一帖', { variant: 'primary', onClick: () => navigate('/') })
        }));
        return;
      }
      let timeline = holder.querySelector('.timeline');
      if (!timeline) {
        timeline = node('div', { class: 'timeline' });
        holder.appendChild(timeline);
      }
      for (const post of posts) timeline.appendChild(buildTimelineItem(post));

      const oldMore = holder.querySelector('[data-role="more"]');
      if (oldMore) oldMore.remove();
      if (counter.total > counter.count) {
        const more = node('button', {
          class: 'btn btn-soft btn-block mt-4',
          type: 'button'
        }, `加载更多（${counter.count} / ${counter.total}）`);
        more.dataset.role = 'more';
        more.addEventListener('click', async () => {
          more.disabled = true;
          counter.page += 1;
          await load(false);
        });
        holder.appendChild(more);
      }
    } catch (error) {
      if (reset) {
        clear(holder);
        holder.appendChild(emptyState('历史帖子加载失败'));
      }
      reportError(error, '历史帖子加载失败');
    } finally {
      loading = false;
    }
  }

  await load(true);
}

/** 关注 / 粉丝列表：GET /api/users/me/following | /api/users/me/followers */
export async function renderFollowList(slot, key) {
  const isFollowers = key === 'followers';
  clear(slot);
  slot.appendChild(skeletonCards(2));
  try {
    const data = await apiGet(`/api/users/me/${isFollowers ? 'followers' : 'following'}`);
    const users = (data && data.users) || [];
    clear(slot);
    const card = node('section', { class: 'card' });
    card.appendChild(buildSectionHeader(
      isFollowers ? '我的粉丝' : '我的关注',
      `共 ${users.length} 位用户`
    ));
    const body = node('div', { class: 'card-body' });
    card.appendChild(body);
    if (!users.length) {
      body.appendChild(emptyState(isFollowers ? '还没有粉丝，多发帖涨粉吧' : '还没有关注任何人', {
        action: actionButton('去好友页看看', { variant: 'primary', onClick: () => navigate('/friends') })
      }));
    } else {
      body.appendChild(buildUserGrid(users));
    }
    slot.appendChild(card);
  } catch (error) {
    clear(slot);
    slot.appendChild(emptyState('列表加载失败'));
    reportError(error, '列表加载失败');
  }
}