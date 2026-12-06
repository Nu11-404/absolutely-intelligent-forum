/**
 * src/middleware/cors.js
 * 跨域与安全响应头。
 * 前端与 API 同源部署（Workers Assets），CORS 主要用于本地分离调试。
 */

export const CORS_METHODS = 'GET, POST, PATCH, PUT, DELETE, OPTIONS';
export const CORS_HEADERS = 'Content-Type, Authorization, X-Requested-With, Accept';

function isAllowedOrigin(request, origin) {
  if (!origin) return false;
  let parsed;
  try {
    parsed = new URL(origin);
  } catch {
    return false;
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return false;
  // 本地开发调试端口允许跨端口访问
  if (parsed.hostname === '127.0.0.1' || parsed.hostname === 'localhost') return true;
  // 生产环境仅允许严格同源（含反代场景下的 X-Forwarded-Proto + Host）
  if (!request) return false;
  try {
    const reqUrl = new URL(request.url);
    const forwardedProto = String(request.headers.get('x-forwarded-proto') || '').split(',')[0].trim().toLowerCase();
    const proto = forwardedProto === 'https' || forwardedProto === 'http' ? `${forwardedProto}:` : reqUrl.protocol;
    const host = String(request.headers.get('host') || reqUrl.host).trim().toLowerCase();
    return parsed.protocol === proto && parsed.host.toLowerCase() === host;
  } catch {
    return false;
  }
}

export function corsHeaders(request) {
  const origin = request && request.headers ? request.headers.get('origin') : null;
  const headers = {
    'access-control-allow-methods': CORS_METHODS,
    'access-control-allow-headers': CORS_HEADERS,
    'access-control-max-age': '86400',
    'vary': 'Origin'
  };
  if (origin && isAllowedOrigin(request, origin)) {
    headers['access-control-allow-origin'] = origin;
    headers['access-control-allow-credentials'] = 'true';
  }
  return headers;
}

/** OPTIONS 预检响应 */
export function preflightResponse(request) {
  return new Response(null, { status: 204, headers: { ...corsHeaders(request), 'cache-control': 'no-store' } });
}

/** 统一安全响应头（XSS / 点击劫持 / MIME 嗅探） */
export function securityHeaders() {
  return {
    'x-content-type-options': 'nosniff',
    'x-frame-options': 'SAMEORIGIN',
    'referrer-policy': 'strict-origin-when-cross-origin',
    'permissions-policy': 'geolocation=(), microphone=(), camera=()'
  };
}

/** 给任意响应补上 CORS + 安全头（Response header 不可变，需重建） */
export function finalizeResponse(request, response) {
  const headers = new Headers(response.headers);
  for (const [key, value] of Object.entries(corsHeaders(request))) headers.set(key, value);
  for (const [key, value] of Object.entries(securityHeaders())) headers.set(key, value);
  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers
  });
}
