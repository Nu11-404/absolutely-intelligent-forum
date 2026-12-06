/**
 * server/prod.mjs —— 生产入口（香港 VPS / 任何 Linux 主机）
 *
 * 与 scripts/local-server.mjs 的区别：
 *   · 只监听 127.0.0.1（由 Caddy/Nginx 反代并终结 TLS）
 *   · 静态资源与媒体文件直接流式输出：支持 Range（视频拖动进度条）、ETag/304、长缓存
 *   · 请求体上限提前拦截（避免 100MB 视频把内存吃光）
 *   · 优雅退出、访问日志、慢请求日志、/healthz 健康检查
 *   · 启动时幂等执行 db/schema.sql（升级自动建新表），空库才灌 seed.sql
 *
 * 环境变量（systemd EnvironmentFile 或直接 export）：
 *   PORT=8787  HOST=127.0.0.1
 *   DATA_DIR=/var/lib/forum          # forum.db 与 media/ 都放这里
 *   APP_DIR=/opt/forum               # 代码目录（自动推导：本文件上一级）
 *   ENVIRONMENT=production  SITE_NAME=...
 *   MAX_PHOTO_BYTES=1048576  MAX_VIDEO_BYTES=31457280
 *   LOG_SLOW_MS=500
 */
import { createServer } from 'node:http';
import { createReadStream } from 'node:fs';
import { mkdir, readFile, stat } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { Readable } from 'node:stream';

import { D1DatabaseShim, R2BucketShim, AssetsShim, createWorkerCtx } from '../scripts/lib/shims.mjs';

const APP_DIR = path.resolve(fileURLToPath(new URL('..', import.meta.url)));
const PUBLIC_DIR = path.join(APP_DIR, 'public');
const DATA_DIR = process.env.DATA_DIR || path.join(APP_DIR, '.local');
const DB_PATH = process.env.DB_PATH || path.join(DATA_DIR, 'forum.db');
const MEDIA_DIR = process.env.MEDIA_DIR || path.join(DATA_DIR, 'media');
const PORT = Number(process.env.PORT || 8787);
const HOST = process.env.HOST || '127.0.0.1';
const SLOW_MS = Number(process.env.LOG_SLOW_MS || 500);
const MAX_BODY = Number(process.env.MAX_BODY_BYTES || 0) || 0; // 0 = 由应用层校验

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.ico': 'image/x-icon',
  '.mp4': 'video/mp4',
  '.webm': 'video/webm',
  '.woff2': 'font/woff2',
  '.txt': 'text/plain; charset=utf-8',
  '.map': 'application/json; charset=utf-8'
};
const IMMUTABLE_EXT = new Set(['.png', '.jpg', '.jpeg', '.webp', '.gif', '.ico', '.woff2', '.mp4', '.webm']);

/* ------------------------------------------------------------------ */
/* 启动：目录、数据库、worker                                          */
/* ------------------------------------------------------------------ */
await mkdir(DATA_DIR, { recursive: true });
await mkdir(MEDIA_DIR, { recursive: true });

const DB = new D1DatabaseShim(DB_PATH);
DB.db.exec('PRAGMA busy_timeout = 5000; PRAGMA synchronous = NORMAL;');

// schema 幂等（每次启动都跑，新增表/索引自动补齐）
DB.db.exec(await readFile(path.join(APP_DIR, 'db', 'schema.sql'), 'utf-8'));
const userCount = Number(DB.db.prepare('SELECT COUNT(*) AS c FROM users').get()?.c || 0);
if (userCount === 0) {
  DB.db.exec(await readFile(path.join(APP_DIR, 'db', 'seed.sql'), 'utf-8'));
  console.log('[db] 空库：已写入初始数据（5 个开发者 + 五大主吧）');
}

const env = {
  DB,
  MEDIA: new R2BucketShim(MEDIA_DIR),
  ASSETS: new AssetsShim(PUBLIC_DIR),
  ENVIRONMENT: process.env.ENVIRONMENT || 'production',
  SITE_NAME: process.env.SITE_NAME || 'Absolutely Intelligent Forum',
  MAX_PHOTO_BYTES: process.env.MAX_PHOTO_BYTES || '1048576',
  MAX_VIDEO_BYTES: process.env.MAX_VIDEO_BYTES || '31457280'
};

const worker = (await import('../src/index.js')).default;
const workerCtx = createWorkerCtx();

/* ------------------------------------------------------------------ */
/* 工具                                                                */
/* ------------------------------------------------------------------ */
const log = (...args) => console.log(`[${new Date().toISOString()}]`, ...args);

function etagOf(info) {
  return `W/"${info.size.toString(16)}-${Math.floor(info.mtimeMs).toString(16)}"`;
}

/** 解析单段 Range，返回 { start, end } 或 null */
function parseRange(header, size) {
  if (!header) return null;
  const m = /^bytes=(\d*)-(\d*)$/.exec(header.trim());
  if (!m) return null;
  let start;
  let end;
  if (m[1] === '' && m[2] === '') return null;
  if (m[1] === '') {
    const suffix = Number(m[2]);
    if (!Number.isFinite(suffix) || suffix <= 0) return null;
    start = Math.max(0, size - suffix);
    end = size - 1;
  } else {
    start = Number(m[1]);
    end = m[2] === '' ? size - 1 : Math.min(Number(m[2]), size - 1);
  }
  if (!Number.isFinite(start) || !Number.isFinite(end) || start > end || start >= size) return null;
  return { start, end };
}

/** 流式输出一个本地文件（含 ETag / 304 / Range / 206） */
async function sendFile(req, res, filePath, { cacheControl, contentType, download = false } = {}) {
  const info = await stat(filePath).catch(() => null);
  if (!info || !info.isFile()) return false;

  const etag = etagOf(info);
  const type = contentType || MIME[path.extname(filePath).toLowerCase()] || 'application/octet-stream';
  const headers = {
    'content-type': type,
    'cache-control': cacheControl || 'no-cache',
    etag,
    'last-modified': info.mtime.toUTCString(),
    'accept-ranges': 'bytes',
    'x-content-type-options': 'nosniff'
  };
  if (download) headers['content-disposition'] = 'inline';

  const inm = req.headers['if-none-match'];
  if (inm && inm.split(',').some((v) => v.trim() === etag)) {
    res.writeHead(304, headers);
    res.end();
    return true;
  }

  const range = parseRange(req.headers.range, info.size);
  const isHead = (req.method || 'GET').toUpperCase() === 'HEAD';
  if (range) {
    headers['content-range'] = `bytes ${range.start}-${range.end}/${info.size}`;
    headers['content-length'] = String(range.end - range.start + 1);
    res.writeHead(206, headers);
    if (isHead) return res.end(), true;
    createReadStream(filePath, { start: range.start, end: range.end }).pipe(res);
    return true;
  }

  headers['content-length'] = String(info.size);
  res.writeHead(200, headers);
  if (isHead) return res.end(), true;
  createReadStream(filePath).pipe(res);
  return true;
}

/** 静态资源：命中真实文件才处理，其余交给 worker（它会回退 index.html 支撑 SPA 路由） */
async function serveStatic(req, res, pathname) {
  if (req.method !== 'GET' && req.method !== 'HEAD') return false;
  const decoded = decodeURIComponent(pathname);
  const rel = decoded === '/' ? '/index.html' : decoded;
  const target = path.join(PUBLIC_DIR, path.posix.normalize(rel));
  if (!target.startsWith(PUBLIC_DIR + path.sep) && target !== PUBLIC_DIR) return false;
  const ext = path.extname(target).toLowerCase();
  if (!MIME[ext]) return false;
  const cacheControl = IMMUTABLE_EXT.has(ext)
    ? 'public, max-age=604800'
    : ext === '.html'
      ? 'no-cache'
      : 'public, max-age=300';
  return sendFile(req, res, target, { cacheControl });
}

/** 媒体：/api/media/<key> 直接落盘读取，避免把 30~100MB 视频读进内存 */
async function serveMedia(req, res, pathname) {
  if (req.method !== 'GET' && req.method !== 'HEAD') return false;
  if (!pathname.startsWith('/api/media/')) return false;
  const rawKey = decodeURIComponent(pathname.slice('/api/media/'.length));
  if (!rawKey || rawKey.includes('..')) return false;
  const filePath = path.join(MEDIA_DIR, rawKey);
  if (!filePath.startsWith(MEDIA_DIR + path.sep)) return false;
  // 本地 shim 会把 content-type 写在 .meta.json 里
  let contentType;
  try {
    const meta = JSON.parse(await readFile(filePath + '.meta.json', 'utf-8'));
    contentType = meta && meta.contentType ? String(meta.contentType) : undefined;
  } catch { /* 没有元信息就用扩展名推断 */ }
  const ok = await sendFile(req, res, filePath, { cacheControl: 'public, max-age=604800', contentType });
  if (!ok) {
    res.writeHead(404, { 'content-type': 'application/json; charset=utf-8' });
    res.end(JSON.stringify({ success: false, error: { message: '媒体文件不存在', code: 'MEDIA_NOT_FOUND' } }));
    return true;
  }
  return true;
}

/* ------------------------------------------------------------------ */
/* HTTP 入口                                                           */
/* ------------------------------------------------------------------ */
function toWebRequest(req, protocol) {
  const host = req.headers.host || `127.0.0.1:${PORT}`;
  const url = `${protocol}://${host}${req.url}`;
  const headers = new Headers();
  for (const [key, value] of Object.entries(req.headers)) {
    if (value === undefined) continue;
    if (Array.isArray(value)) value.forEach((v) => headers.append(key, v));
    else headers.set(key, value);
  }
  const method = (req.method || 'GET').toUpperCase();
  const init = { method, headers };
  if (method !== 'GET' && method !== 'HEAD') {
    init.body = Readable.toWeb(req);
    init.duplex = 'half';
  }
  return new Request(url, init);
}

async function writeWebResponse(res, response) {
  const headers = {};
  const setCookie = typeof response.headers.getSetCookie === 'function' ? response.headers.getSetCookie() : [];
  response.headers.forEach((value, key) => {
    if (key.toLowerCase() === 'set-cookie') return;
    headers[key] = value;
  });
  if (setCookie.length > 0) headers['set-cookie'] = setCookie;
  if (!headers['cache-control']) {
    const ct = String(headers['content-type'] || '');
    headers['cache-control'] = ct.includes('text/html') ? 'no-cache' : 'no-store';
  }
  res.writeHead(response.status, headers);
  if (!response.body) {
    res.end();
    return;
  }
  Readable.fromWeb(response.body).pipe(res);
}

const server = createServer(async (req, res) => {
  const started = Date.now();
  const url = new URL(req.url || '/', 'http://localhost');
  try {
    if (url.pathname === '/healthz') {
      let dbOk = true;
      try { DB.db.prepare('SELECT 1').get(); } catch { dbOk = false; }
      res.writeHead(dbOk ? 200 : 503, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' });
      return res.end(JSON.stringify({ ok: dbOk, service: 'jssyxzx-forum', env: env.ENVIRONMENT, time: new Date().toISOString() }));
    }

    // 请求体上限（提前拒绝，避免大包把内存打满）
    const len = Number(req.headers['content-length'] || 0);
    if (MAX_BODY > 0 && len > MAX_BODY) {
      res.writeHead(413, { 'content-type': 'application/json; charset=utf-8' });
      return res.end(JSON.stringify({ success: false, error: { message: '请求体过大', code: 'PAYLOAD_TOO_LARGE' } }));
    }

    if (await serveStatic(req, res, url.pathname)) return;
    if (await serveMedia(req, res, url.pathname)) return;

    const protocol = String(req.headers['x-forwarded-proto'] || 'http').split(',')[0].trim();
    const response = await worker.fetch(toWebRequest(req, protocol), env, workerCtx);
    await writeWebResponse(res, response);
  } catch (error) {
    log('ERROR', req.method, req.url, error && error.stack ? error.stack : error);
    if (!res.headersSent) {
      res.writeHead(500, { 'content-type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({ success: false, error: { message: '服务器内部错误', code: 'INTERNAL_ERROR' } }));
    } else {
      res.end();
    }
  } finally {
    const ms = Date.now() - started;
    if (ms > SLOW_MS || res.statusCode >= 500) log('SLOW', req.method, req.url, res.statusCode, `${ms}ms`);
  }
});

server.requestTimeout = 120000;
server.headersTimeout = 30000;
server.keepAliveTimeout = 65000;
server.on('clientError', (err, socket) => {
  if (socket.writable) socket.end('HTTP/1.1 400 Bad Request\r\n\r\n');
});

server.listen(PORT, HOST, () => {
  log(`Absolutely Intelligent Forum 已启动 http://${HOST}:${PORT}  env=${env.ENVIRONMENT}`);
  log(`数据目录 ${DATA_DIR}（db=${DB_PATH} media=${MEDIA_DIR}）`);
});

let closing = false;
function shutdown(signal) {
  if (closing) return;
  closing = true;
  log(`收到 ${signal}，正在优雅退出…`);
  server.close(() => {
    try { DB.close(); } catch { /* 忽略 */ }
    log('已退出');
    process.exit(0);
  });
  setTimeout(() => process.exit(1), 10000).unref();
}
process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('SIGINT', () => shutdown('SIGINT'));
process.on('unhandledRejection', (e) => log('unhandledRejection', e));
