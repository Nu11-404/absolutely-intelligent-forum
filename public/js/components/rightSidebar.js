/**
 * public/js/components/rightSidebar.js
 * 右侧信息栏：账号卡（头像/昵称/编号/身份头衔/Lv/EXP 进度条/每日打卡/签到按钮）、
 * 关注的人、个人主页入口、改名申请入口。
 */

import { el, clear, compactNumber } from '../utils/dom.js';
import { api } from '../api/client.js';
import { renderAvatar, renderIdentity, renderCodeTag, renderUserBadges, levelBadge } from './badgeRenderer.js';
import { toastError, showExpResult } from './toast.js';
import { openNicknameRequestModal } from './modal.js';
import { openLoginModal, refreshSidebar, navigate } from '../app.js';

function pad2(value) {
  return (value < 10 ? '0' : '') + value;
}

function todayKey() {
  const now = new Date();
  return now.getFullYear() + '-' + pad2(now.getMonth() + 1) + '-' + pad2(now.getDate());
}

/** 经验文案：35 / 100 EXP（满级显示累计） */
function expText(progress) {
  const data = progress || {};
  if (data.isMaxLevel) return '已满级 · ' + compactNumber(Number(data.exp) || 0) + ' EXP';
  const inLevel = Math.max(0, Number(data.expInLevel) || 0);
  const forNext = Math.max(0, Number(data.expForNext) || 0);
  if (!forNext) return compactNumber(Number(data.exp) || 0) + ' EXP';
  return inLevel + ' / ' + forNext + ' EXP';
}

function clampPercent(value) {
  const number = Number(value);
  if (!Number.isFinite(number)) return 0;
  return Math.max(0, Math.min(100, number));
}

/** 每日打卡状态：签到 / 评论 / 点赞 / 发帖 四个点位 */
function quotaItems(expToday, checkedIn) {
  const items = (expToday && Array.isArray(expToday.items)) ? expToday.items : [];
  if (!items.length) {
    return [el('div', { class: 'quota-item', dataset: { quota: 'checkin' } }, [
      el('span', { class: 'quota-dot' + (checkedIn ? ' is-done' : ''), 'aria-hidden': 'true' }),
      el('span', null, '今日签到待完成')
    ])];
  }
  return items.map((item) => {
    const isCheckin = item.actionType === 'checkin';
    const done = isCheckin ? Boolean(checkedIn) || Boolean(item.maxed) : Boolean(item.maxed);
    const earned = Number(item.earned) || 0;
    const cap = Number(item.dailyCap) || 0;
    return el('div', { class: 'quota-item', dataset: { quota: item.actionType } }, [
      el('span', { class: 'quota-dot' + (done ? ' is-done' : ''), 'aria-hidden': 'true' }),
      el('span', null, item.label + ' ' + earned + '/' + cap)
    ]);
  });
}

function guestCard() {
  const card = el('div', { class: 'card' });
  card.appendChild(el('div', { class: 'card-header' }, [
    el('div', null, [
      el('div', { class: 'card-title' }, 'Absolutely Intelligent Forum'),
      el('div', { class: 'card-sub' }, '几个能工智人开发的论坛')
    ])
  ]));
  card.appendChild(el('div', { class: 'card-body' }, [
    el('div', { class: 'empty-state' }, [
      el('div', { class: 'empty-icon' }, '◎'),
      el('div', { class: 'empty-text' }, '登录后可签到、发帖、点赞并累积 EXP 升级')
    ]),
    el('button', {
      class: 'btn btn-primary btn-block mt-4',
      type: 'button',
      onClick: () => openLoginModal()
    }, '登录 / 注册')
  ]));
  return card;
}

/** 账号卡第 1 行：头像 + 昵称（超长省略）+ Lv 徽章 */
function accountIdentityRow(user) {
  const displayName = String(user.nickname || user.username || '未命名用户');
  const nickname = el('span', {
    class: 'identity-name truncate',
    title: displayName
  }, displayName);
  return el('div', { class: 'flex gap-2' }, [
    renderAvatar(user, 'md'),
    el('div', { class: 'flex flex-wrap gap-1', style: 'min-width:0' }, [
      nickname,
      levelBadge(user.level || 1)
    ])
  ]);
}

/** 账号卡第 2 行：身份头衔 + 自定头衔 + 编号胶囊 */
function accountBadgeRow(user) {
  const row = el('div', { class: 'flex flex-wrap gap-1 mt-2' });
  row.appendChild(renderUserBadges(user));
  const codeTag = renderCodeTag(user.code);
  if (codeTag) row.appendChild(codeTag);
  return row;
}

/** 账号卡第 3 行：经验条 + 经验文案（当前经验 / 下一级） */
function accountExpRow(progress, percent) {
  const bar = el('div', {
    class: 'exp-bar',
    role: 'progressbar',
    'aria-label': '经验进度',
    'aria-valuemin': '0',
    'aria-valuemax': '100',
    'aria-valuenow': String(Math.round(percent))
  }, [
    el('div', { class: 'exp-bar-fill', style: 'width:' + percent + '%' })
  ]);
  const meta = el('div', { class: 'exp-meta' }, [
    el('span', { class: 'exp-level' }, String(progress.label || 'Lv.1')),
    el('span', null, expText(progress))
  ]);
  return el('div', { class: 'mt-4' }, [bar, meta]);
}

function accountCard(user, summary) {
  const expToday = (summary && summary.expToday) || null;
  const progress = (summary && summary.user && summary.user.progress) || user.progress || { percent: 0, label: 'Lv.1' };
  const percent = clampPercent(progress.percent);
  const checkedIn = Boolean(expToday && expToday.checkedIn) ||
    Boolean(user.last_checkin_date && user.last_checkin_date === todayKey());
  const followerCount = (summary && summary.followerCount) || 0;
  const followingCount = (summary && summary.followingCount) || 0;
  const friendCount = (summary && summary.friendCount) || 0;

  const card = el('div', { class: 'card' });
  card.appendChild(el('div', { class: 'card-header' }, [
    el('div', null, [
      el('div', { class: 'card-title' }, '我的账号'),
      el('div', { class: 'card-sub' }, '读者通行证 · ' + followerCount + ' 位粉丝')
    ])
  ]));

  const postCountValue = (summary && summary.postCount !== undefined && summary.postCount !== null)
    ? compactNumber(summary.postCount)
    : (user && user.post_count !== undefined && user.post_count !== null ? compactNumber(user.post_count) : '0');
  const profileBase = '/u/' + encodeURIComponent((user && user.code) || '');
  const makeStatCell = (label, value, tab) => el('button', {
    class: 'stat-item',
    type: 'button',
    onClick: () => {
      if (user && user.code) navigate(profileBase + '?tab=' + tab);
    }
  }, [
    el('span', { class: 'stat-value' }, String(value)),
    el('span', { class: 'stat-label' }, label)
  ]);

  const body = el('div', { class: 'card-body' });
  body.appendChild(accountIdentityRow(user));
  body.appendChild(accountBadgeRow(user));
  body.appendChild(el('div', {
    class: 'profile-stats mt-2',
    style: 'grid-template-columns: repeat(3, minmax(0, 1fr));'
  }, [
    makeStatCell('帖子', postCountValue, 'posts'),
    makeStatCell('关注', compactNumber(followingCount), 'following'),
    makeStatCell('粉丝', compactNumber(followerCount), 'followers')
  ]));
  body.appendChild(el('div', { class: 'form-hint mt-2' }, '好友 ' + friendCount));
  body.appendChild(accountExpRow(progress, percent));
  body.appendChild(el('div', { class: 'daily-quota mt-4' }, quotaItems(expToday, checkedIn)));

  const checkinBtn = el('button', {
    class: 'btn btn-primary btn-block mt-4',
    type: 'button',
    dataset: { action: 'checkin' }
  }, checkedIn ? '今日已签到' : '每日签到 +10 EXP');
  checkinBtn.disabled = checkedIn;
  checkinBtn.addEventListener('click', () => handleCheckin(checkinBtn));
  body.appendChild(checkinBtn);
  card.appendChild(body);

  const footer = el('div', { class: 'card-footer' }, [
    el('a', { class: 'btn btn-ghost btn-sm btn-block', href: '/u/' + user.code }, '进入个人主页'),
    el('button', {
      class: 'btn btn-soft btn-sm',
      type: 'button',
      onClick: () => openNicknameRequestModal(user.nickname || '', () => refreshSidebar().catch(() => {}))
    }, '申请改名')
  ]);
  card.appendChild(footer);
  return card;
}

function followingCard(summary, user = null) {
  const following = Array.isArray(summary && summary.following) ? summary.following : [];
  const total = Number(summary && summary.followingCount) || following.length;
  const targetUser = user || (summary && summary.user) || null;
  const followingUrl = targetUser && targetUser.code
    ? '/u/' + encodeURIComponent(targetUser.code) + '?tab=following'
    : null;
  const card = el('div', { class: 'card' });
  card.appendChild(el('div', { class: 'card-header row-between' }, [
    el('div', null, [
      el('div', { class: 'card-title' }, '关注的人'),
      el('div', { class: 'card-sub' }, '共 ' + total + ' 人')
    ]),
    followingUrl
      ? el('a', {
          class: 'btn btn-ghost btn-sm',
          href: followingUrl,
          onClick: (event) => {
            event.preventDefault();
            navigate(followingUrl);
          }
        }, '全部 →')
      : null
  ]));
  const body = el('div', { class: 'card-body' });
  if (!following.length) {
    body.appendChild(el('div', { class: 'empty-state' }, [
      el('div', { class: 'empty-icon' }, '✦'),
      el('div', { class: 'empty-text' }, '还没有关注任何人，去「好友」看看同班同学吧')
    ]));
  } else {
    following.slice(0, 6).forEach((friend) => {
      body.appendChild(el('a', {
        class: 'flex gap-2 mt-2',
        href: '/u/' + friend.code,
        title: (friend.nickname || friend.username || '') + ' 的个人主页'
      }, [
        renderAvatar(friend, 'xs'),
        renderIdentity(friend, { showLevel: true, showCode: false, link: false })
      ]));
    });
  }
  card.appendChild(body);
  return card;
}

/** 渲染右侧信息栏 */
export function renderRightSidebar(container, { user = null, summary = null } = {}) {
  if (!container) return;
  clear(container);
  if (!user) {
    container.appendChild(guestCard());
    return;
  }
  container.appendChild(accountCard(user, summary));
  container.appendChild(followingCard(summary, user));
}

/** 平滑更新 EXP 进度条（接受 levelProgress 对象或百分比数字） */
export function updateExpBar(progress) {
  const root = document.getElementById('sidebar-right');
  if (!root) return;
  const data = typeof progress === 'number' ? { percent: progress } : (progress || {});
  const percent = clampPercent(data.percent);
  const bar = root.querySelector('.exp-bar');
  if (bar) bar.setAttribute('aria-valuenow', String(Math.round(percent)));
  const fill = root.querySelector('.exp-bar-fill');
  if (fill) fill.style.width = percent + '%';
  const levelEl = root.querySelector('.exp-level');
  if (levelEl && data.label) levelEl.textContent = String(data.label);
  const metaText = root.querySelector('.exp-meta > span:last-child');
  if (metaText) metaText.textContent = expText(data);
}

/** 标记签到完成（done=false 用于失败回滚） */
export function markCheckinDone(done = true) {
  const root = document.getElementById('sidebar-right');
  if (!root) return;
  const button = root.querySelector('[data-action="checkin"]');
  if (button) {
    button.disabled = Boolean(done);
    button.textContent = done ? '今日已签到' : '每日签到 +10 EXP';
  }
  const dot = root.querySelector('[data-quota="checkin"] .quota-dot');
  if (dot) dot.classList.toggle('is-done', Boolean(done));
}

/** 签到：乐观更新 → 成功播放经验动效，失败回滚 */
async function handleCheckin(button) {
  if (!button || button.disabled) return;
  markCheckinDone(true);
  button.disabled = true;
  button.textContent = '签到中…';
  try {
    const exp = await api.post('/api/users/me/checkin');
    markCheckinDone(true);
    if (exp && exp.progress) updateExpBar(exp.progress);
    showExpResult(exp, button);
    refreshSidebar().catch(() => {});
  } catch (error) {
    markCheckinDone(false);
    toastError(error && error.message ? error.message : '签到失败，请稍后再试');
  }
}
