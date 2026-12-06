/**
 * src/utils/response.js
 * 统一 JSON 响应构造器 —— 全站所有接口必须使用本文件产出响应。
 *
 * 成功: { success: true, data: <any> }
 * 失败: { success: false, error: { message: string, code: string, details?: any } }
 */

/** 业务异常：由 index.js 统一捕获并转换为标准错误响应 */
export class HttpError extends Error {
  constructor(status, message, code = 'ERROR', details = null) {
    super(message);
    this.name = 'HttpError';
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

export const badRequest = (message = '请求参数有误', code = 'BAD_REQUEST', details = null) =>
  new HttpError(400, message, code, details);

export const unauthorized = (message = '请先登录后再进行该操作', code = 'UNAUTHORIZED') =>
  new HttpError(401, message, code);

export const forbidden = (message = '没有权限执行该操作', code = 'FORBIDDEN') =>
  new HttpError(403, message, code);

export const notFound = (message = '资源不存在', code = 'NOT_FOUND') =>
  new HttpError(404, message, code);

export const conflict = (message = '资源冲突', code = 'CONFLICT') =>
  new HttpError(409, message, code);

export const tooManyRequests = (message = '操作过于频繁，请稍后再试', code = 'RATE_LIMITED') =>
  new HttpError(429, message, code);

/** 底层 JSON 响应 */
export function json(payload, status = 200, headers = {}) {
  return new Response(JSON.stringify(payload), {
    status,
    headers: {
      'content-type': 'application/json; charset=utf-8',
      'cache-control': 'no-store',
      ...headers
    }
  });
}

/** 成功响应 200 */
export function ok(data = null, extraHeaders = {}) {
  return json({ success: true, data }, 200, extraHeaders);
}

/** 创建成功 201 */
export function created(data = null, extraHeaders = {}) {
  return json({ success: true, data }, 201, extraHeaders);
}

/** 204 空响应 */
export function noContent() {
  return new Response(null, { status: 204, headers: { 'cache-control': 'no-store' } });
}

/** 失败响应 */
export function fail(message, status = 400, code = 'ERROR', details = null) {
  const error = { message, code };
  if (details !== null && details !== undefined) error.details = details;
  return json({ success: false, error }, status);
}

/** 分页响应 */
export function paginated(items, { page = 1, pageSize = 20, total = 0 } = {}) {
  const size = pageSize > 0 ? pageSize : 20;
  return ok({
    items,
    page,
    pageSize: size,
    total,
    totalPages: Math.max(1, Math.ceil((total || 0) / size))
  });
}

/** 读取并解析 JSON 请求体（空体返回 {}） */
export async function readJson(request) {
  let text = '';
  try {
    text = await request.text();
  } catch {
    throw badRequest('请求体读取失败', 'BODY_READ_FAILED');
  }
  if (!text || !text.trim()) return {};
  let data;
  try {
    data = JSON.parse(text);
  } catch {
    throw badRequest('请求体不是合法 JSON', 'INVALID_JSON');
  }
  if (typeof data !== 'object' || data === null || Array.isArray(data)) {
    throw badRequest('请求体必须是 JSON 对象', 'INVALID_JSON');
  }
  return data;
}

/** 读取 multipart/form-data 表单 */
export async function readForm(request) {
  const contentType = request.headers.get('content-type') || '';
  if (!contentType.includes('multipart/form-data') && !contentType.includes('application/x-www-form-urlencoded')) {
    throw badRequest('请使用 multipart/form-data 上传', 'INVALID_CONTENT_TYPE');
  }
  try {
    return await request.formData();
  } catch {
    throw badRequest('表单解析失败', 'INVALID_FORM');
  }
}

/** 分页参数解析（page / pageSize） */
export function parsePagination(url, { defaultPageSize = 20, maxPageSize = 50 } = {}) {
  const page = Math.max(1, parseInt(url.searchParams.get('page') || '1', 10) || 1);
  let pageSize = parseInt(url.searchParams.get('pageSize') || String(defaultPageSize), 10) || defaultPageSize;
  pageSize = Math.min(maxPageSize, Math.max(1, pageSize));
  return { page, pageSize, limit: pageSize, offset: (page - 1) * pageSize };
}

/** 从查询串取字符串（trim + 空串转 null） */
export function queryString(url, key) {
  const raw = url.searchParams.get(key);
  if (raw === null) return null;
  const trimmed = raw.trim();
  return trimmed === '' ? null : trimmed;
}

/** 从查询串取整数 */
export function queryInt(url, key, fallback = null) {
  const raw = url.searchParams.get(key);
  if (raw === null || raw.trim() === '') return fallback;
  const n = parseInt(raw, 10);
  return Number.isFinite(n) ? n : fallback;
}

/** 从查询串取 0/1 布尔 */
export function queryBool(url, key, fallback = null) {
  const raw = url.searchParams.get(key);
  if (raw === null || raw.trim() === '') return fallback;
  return ['1', 'true', 'yes'].includes(raw.toLowerCase());
}

/** 断言字段为必填字符串 */
export function requireString(value, fieldLabel, { min = 1, max = 2000 } = {}) {
  if (typeof value !== 'string') throw badRequest(`${fieldLabel} 必须为字符串`, 'INVALID_FIELD');
  const v = value.trim();
  if (v.length < min) throw badRequest(`${fieldLabel} 不能为空`, 'INVALID_FIELD');
  if (v.length > max) throw badRequest(`${fieldLabel} 长度不能超过 ${max} 个字符`, 'INVALID_FIELD');
  return v;
}
