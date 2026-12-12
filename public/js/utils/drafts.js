/**
 * public/js/utils/drafts.js
 * 发帖 / 编辑草稿本地实时自动保存与恢复（localStorage）。
 * 供 V5 纸墨专栏与经典蓝白版发帖弹窗共同复用。
 */

const DRAFT_PREFIX = 'aif_draft_v1_';
const DRAFT_MAX_AGE_MS = 14 * 24 * 60 * 60 * 1000;

function getStorage() {
  try {
    if (typeof window !== 'undefined' && window.localStorage) return window.localStorage;
  } catch { /* ignore */ }
  try {
    if (typeof localStorage !== 'undefined' && localStorage) return localStorage;
  } catch { /* ignore */ }
  return null;
}

/** 构造草稿键名：按用户 ID 与「新帖 / 编辑指定帖」隔离 */
export function postDraftKey({ userId = null, editPostId = null } = {}) {
  const uid = userId ? `u${Number(userId)}` : 'guest';
  if (editPostId) return `${DRAFT_PREFIX}edit_${Number(editPostId)}_${uid}`;
  return `${DRAFT_PREFIX}new_${uid}`;
}

/** 判断草稿是否包含有效内容 */
export function hasDraftContent(data) {
  if (!data || typeof data !== 'object') return false;
  if (String(data.title || '').trim().length > 0) return true;
  if (String(data.content || '').trim().length > 0) return true;
  if (Array.isArray(data.images) && data.images.length > 0) return true;
  return false;
}

/** 规范化草稿快照用于脏状态对比 */
function normalizeSnapshot(data) {
  const d = data && typeof data === 'object' ? data : {};
  return {
    title: String(d.title || ''),
    content: String(d.content || ''),
    disableMarkdown: Boolean(d.disableMarkdown),
    fontStyle: String(d.fontStyle || ''),
    images: Array.isArray(d.images) ? d.images.map((x) => String(x || '')).filter(Boolean) : []
  };
}

/** 判断当前编辑器内容相对基线是否有未发布的修改 */
export function isDraftDirty(current, baseline = null) {
  const cur = normalizeSnapshot(current);
  if (!baseline) {
    return cur.title.trim().length > 0
      || cur.content.trim().length > 0
      || cur.images.length > 0;
  }
  const base = normalizeSnapshot(baseline);
  if (cur.title !== base.title) return true;
  if (cur.content !== base.content) return true;
  if (cur.disableMarkdown !== base.disableMarkdown) return true;
  if (cur.fontStyle !== base.fontStyle) return true;
  if (cur.images.length !== base.images.length) return true;
  for (let i = 0; i < cur.images.length; i += 1) {
    if (cur.images[i] !== base.images[i]) return true;
  }
  return false;
}

/** 写入草稿到 localStorage（内容为空时自动清除） */
export function saveDraft(key, data) {
  const storage = getStorage();
  if (!storage || !key) return null;
  if (!hasDraftContent(data)) {
    clearDraft(key);
    return null;
  }
  const payload = {
    title: String(data.title || ''),
    content: String(data.content || ''),
    boardId: data.boardId !== undefined && data.boardId !== null && data.boardId !== ''
      ? Number(data.boardId) : null,
    disableMarkdown: Boolean(data.disableMarkdown),
    fontStyle: String(data.fontStyle || ''),
    images: Array.isArray(data.images) ? data.images.filter((x) => typeof x === 'string' && x.trim()).slice(0, 9) : [],
    updatedAt: Date.now()
  };
  try {
    storage.setItem(key, JSON.stringify(payload));
    return payload;
  } catch {
    return null;
  }
}

/** 读取未过期的有效草稿 */
export function loadDraft(key) {
  const storage = getStorage();
  if (!storage || !key) return null;
  try {
    const raw = storage.getItem(key);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object') return null;
    const updatedAt = Number(parsed.updatedAt) || 0;
    if (updatedAt > 0 && Date.now() - updatedAt > DRAFT_MAX_AGE_MS) {
      storage.removeItem(key);
      return null;
    }
    if (!hasDraftContent(parsed)) {
      storage.removeItem(key);
      return null;
    }
    return parsed;
  } catch {
    return null;
  }
}

/** 清除草稿 */
export function clearDraft(key) {
  const storage = getStorage();
  if (!storage || !key) return;
  try {
    storage.removeItem(key);
  } catch { /* ignore */ }
}

/** 格式化保存时间 HH:MM:SS */
export function formatDraftClock(timestamp) {
  const d = new Date(Number(timestamp) || Date.now());
  if (Number.isNaN(d.getTime())) return '';
  const pad = (n) => String(n).padStart(2, '0');
  return `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
}
