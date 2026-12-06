/**
 * src/index.js
 * Cloudflare Worker 总入口：CORS 预检 → 会话解析 → API 路由分发 → 静态资源 → 统一异常捕获。
 *
 * 路由模块契约（所有 src/routes/*.js 必须遵守）：
 *   export async function handle(request, env, ctx, path, url): Promise<Response|null>
 *     request : 原始 Request
 *     env     : Worker 环境绑定（env.DB / env.MEDIA / env.ASSETS / env.变量）
 *     ctx     : { db, user, pathname, base, waitUntil, env }
 *                 db   —— D1 数据库句柄（等价 env.DB）
 *                 user —— 当前登录用户行（未登录为 null），禁止在路由内重复解析会话
 *                 path —— 已剥离 base 前缀的剩余路径（无前导斜杠，可能为空串）
 *                 base —— 命中的前缀，例如 '/api/posts'
 *     path    : 同上，已剥离前缀的剩余路径
 *     url     : URL 实例
 *   返回 Response 表示已处理；返回 null / undefined 表示未命中，交由 404 处理。
 */
import { finalizeResponse, preflightResponse } from './middleware/cors.js';
import { resolveUser, purgeExpiredSessions } from './middleware/auth.js';
import { ok, fail, notFound, HttpError } from './utils/response.js';

import * as authRoutes from './routes/auth.js';
import * as userRoutes from './routes/users.js';
import * as boardRoutes from './routes/boards.js';
import * as postRoutes from './routes/posts.js';
import * as announcementRoutes from './routes/announcements.js';
import * as mailboxRoutes from './routes/mailbox.js';
import * as adminRoutes from './routes/admin.js';
import * as notificationRoutes from './routes/notifications.js';
import * as moderationRoutes from './routes/moderation.js';

/** 路由表：最长前缀优先。同一模块可挂多个前缀。 */
const ROUTE_TABLE = [
  { base: '/api/auth', module: authRoutes },
  { base: '/api/admin', module: adminRoutes },
  { base: '/api/mailbox', module: mailboxRoutes },
  { base: '/api/boards', module: boardRoutes },
  { base: '/api/posts', module: postRoutes },
  { base: '/api/announcements', module: announcementRoutes },
  { base: '/api/users', module: userRoutes },
  { base: '/api/upload', module: userRoutes },
  { base: '/api/media', module: userRoutes },
  { base: '/api/notifications', module: notificationRoutes },
  { base: '/api/messages', module: notificationRoutes },
  { base: '/api/moderation', module: moderationRoutes }
].sort((a, b) => b.base.length - a.base.length);

function matchRoute(pathname) {
  for (const route of ROUTE_TABLE) {
    if (pathname === route.base || pathname.startsWith(`${route.base}/`)) {
      return { ...route, path: pathname.slice(route.base.length).replace(/^\/+/, '') };
    }
  }
  return null;
}

/** 静态资源（Workers Assets）。未命中时回退到 index.html 以支持无刷新路由。 */
async function serveStatic(request, env, url) {
  if (request.method !== 'GET' && request.method !== 'HEAD') {
    return notFound('接口不存在', 'NOT_FOUND');
  }
  if (!env.ASSETS || typeof env.ASSETS.fetch !== 'function') {
    return notFound('静态资源未绑定（请检查 wrangler.toml 的 [assets] 配置）', 'ASSETS_MISSING');
  }

  const assetResponse = await env.ASSETS.fetch(request);
  if (assetResponse.status !== 404) return assetResponse;

  const isAssetPath = /\.[a-zA-Z0-9]{1,8}$/.test(url.pathname);
  if (isAssetPath) return assetResponse;

  const fallbackUrl = new URL('/index.html', url.origin);
  const fallback = await env.ASSETS.fetch(new Request(fallbackUrl.toString(), { method: 'GET', headers: request.headers }));
  if (fallback.status === 200) return fallback;
  return assetResponse;
}

let lastSessionPurgeAt = 0;
const SESSION_PURGE_INTERVAL_MS = 10 * 60 * 1000;

export default {
  async fetch(request, env, workerCtx) {
    const url = new URL(request.url);

    if (request.method === 'OPTIONS') return preflightResponse(request);

    try {
      if (url.pathname === '/api/health') {
        return finalizeResponse(request, ok({
          status: 'ok',
          service: 'jssyxzx-forum',
          environment: env.ENVIRONMENT || 'development',
          time: new Date().toISOString()
        }));
      }

      const matched = matchRoute(url.pathname);
      if (!matched) {
        if (url.pathname.startsWith('/api/')) {
          return finalizeResponse(request, notFound(`接口不存在: ${url.pathname}`, 'NOT_FOUND'));
        }
        return finalizeResponse(request, await serveStatic(request, env, url));
      }

      const now = Date.now();
      if (now - lastSessionPurgeAt >= SESSION_PURGE_INTERVAL_MS) {
        lastSessionPurgeAt = now;
        purgeExpiredSessions(env.DB).catch(() => {});
      }

      const user = await resolveUser(request, env);
      if (user && user.status === 'frozen' && !url.pathname.startsWith('/api/auth')) {
        return finalizeResponse(request, fail('账号已被冻结，请联系开发者处理', 403, 'ACCOUNT_FROZEN'));
      }

      const ctx = {
        db: env.DB,
        env,
        user,
        pathname: url.pathname,
        base: matched.base,
        waitUntil: (promise) => {
          if (workerCtx && typeof workerCtx.waitUntil === 'function') workerCtx.waitUntil(promise);
          else if (promise && typeof promise.catch === 'function') promise.catch(() => {});
        }
      };

      const response = await matched.module.handle(request, env, ctx, matched.path, url);
      if (!response) {
        return finalizeResponse(request, notFound(`接口不存在: ${request.method} ${url.pathname}`, 'NOT_FOUND'));
      }
      return finalizeResponse(request, response);
    } catch (error) {
      if (error instanceof HttpError) {
        return finalizeResponse(request, fail(error.message, error.status, error.code, error.details));
      }
      console.error('[worker] 未捕获异常:', error && error.stack ? error.stack : error);
      return finalizeResponse(request, fail('服务器内部错误，请稍后再试', 500, 'INTERNAL_ERROR'));
    }
  }
};