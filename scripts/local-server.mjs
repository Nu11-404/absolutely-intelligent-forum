/**
 * scripts/local-server.mjs
 * 本地服务器：npm run dev:node（HTTP 8787） / npm run dev:node:https（同时开 HTTPS 8443）
 *
 * 用 Node 内置 node:sqlite 直接跑 src/index.js（Cloudflare Worker 入口），
 * 不启动 wrangler 也能在本地完整演示全站功能。
 *
 * 为什么要有 HTTPS：
 *   部分内网穿透平台（如 SakuraFrp 国内节点）对「明文 HTTP 转发」做合规拦截，
 *   会返回 501 拦截页；打开本地 HTTPS 后，隧道只做 TCP 透传，就不会被拦。
 *   证书是自签的（首次访问浏览器提示不安全，点「继续前往」即可），仅用于开发调试。
 */
import { createServer as createHttpServer } from 'node:http';
import { createServer as createHttpsServer } from 'node:https';
import { Readable } from 'node:stream';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

import { createLocalEnv, ensureDatabase, createWorkerCtx } from './lib/shims.mjs';
import { compressImage, compressVideo, hasFfmpeg } from './lib/media.mjs';

const ROOT = path.resolve(fileURLToPath(new URL('..', import.meta.url)));
// 数据目录：默认项目内 .local，线上可用 DATA_DIR 指到持久化目录（如 /var/lib/aif）
const DATA_DIR = process.env.DATA_DIR ? path.resolve(process.env.DATA_DIR) : path.join(ROOT, '.local');
const DB_PATH = path.join(DATA_DIR, 'forum.db');
const R2_DIR = path.join(DATA_DIR, 'r2');
const CERT_DIR = path.join(DATA_DIR, 'certs');
const PUBLIC_DIR = path.join(ROOT, 'public');
const PORT = Number(process.env.PORT || 8787);
const HTTPS_PORT = Number(process.env.HTTPS_PORT || 8443);
// 监听地址：默认 0.0.0.0，便于内网其它设备与内网穿透工具（SakuraFrp / cpolar / frp / ngrok / cloudflared）接入
const HOST = process.env.HOST || '0.0.0.0';
/** HTTPS=0 可关闭 8443 的 HTTPS 监听 */
const ENABLE_HTTPS = process.env.HTTPS !== '0';

const BANNER = 'Absolutely Intelligent Forum';

async function bootstrap() {
  await mkdir(DATA_DIR, { recursive: true });
  await mkdir(R2_DIR, { recursive: true });

  const env = createLocalEnv({ dbPath: DB_PATH, r2Dir: R2_DIR, publicDir: PUBLIC_DIR });
  const seeded = await ensureDatabase(env.DB, path.join(ROOT, 'db', 'schema.sql'), path.join(ROOT, 'db', 'seed.sql'));
  if (seeded) console.log('[db] 已初始化本地数据库并写入初始数据（5 个开发者账户 + 4 大主吧）');

  const worker = (await import('../src/index.js')).default;
  const workerCtx = createWorkerCtx();

  return { env, worker, workerCtx };
}

/** 读取或生成自签证书（首次运行生成，保存在 .local/certs/） */
async function loadOrCreateCertificates() {
  await mkdir(CERT_DIR, { recursive: true });
  const keyPath = path.join(CERT_DIR, 'dev-key.pem');
  const certPath = path.join(CERT_DIR, 'dev-cert.pem');
  try {
    const [key, cert] = await Promise.all([readFile(keyPath, 'utf-8'), readFile(certPath, 'utf-8')]);
    return { key, cert, reused: true };
  } catch {
    /* 首次运行，继续生成 */
  }
  let selfsigned;
  try {
    ({ default: selfsigned } = await import('selfsigned'));
  } catch {
    console.warn('[cert] 未安装 selfsigned（npm i --no-save selfsigned），跳过 HTTPS 监听');
    return null;
  }
  // selfsigned v5 的 generate 返回 Promise，这里统一 await
  const pems = await selfsigned.generate(
    [{ name: 'commonName', value: 'localhost' }],
    {
      days: 365,
      keySize: 2048,
      extensions: [{
        name: 'subjectAltName',
        altNames: [
          { type: 2, value: 'localhost' },
          { type: 7, ip: '127.0.0.1' },
          { type: 2, value: '*.natfrp.cloud' },
          { type: 2, value: '*.natfrp.com' },
          { type: 2, value: '*.loca.lt' },
          { type: 2, value: '*.trycloudflare.com' },
          { type: 2, value: '*.ngrok-free.app' }
        ]
      }]
    }
  );
  await writeFile(keyPath, pems.private, 'utf-8');
  await writeFile(certPath, pems.cert, 'utf-8');
  console.log('[cert] 已生成自签证书 .local/certs/（浏览器首次访问需点「继续前往」）');
  return { key: pems.private, cert: pems.cert, reused: false };
}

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
  const hasBody = method !== 'GET' && method !== 'HEAD';
  const init = { method, headers };
  if (hasBody) {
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
  res.writeHead(response.status, headers);
  if (!response.body) {
    res.end();
    return;
  }
  Readable.fromWeb(response.body).pipe(res);
}

const { env, worker, workerCtx } = await bootstrap();

/**
 * 上传请求的「落盘前压缩」：改写 multipart 里的文件再交给 Worker。
 * · 视频：ffmpeg 转 H.264 mp4，长边 ≤720，CRF 30
 * · 图片：>400KB 才处理，长边 ≤1920，JPEG q82
 * 压缩失败/无收益时原样透传，绝不影响上传。
 * 环境变量 NO_MEDIA_COMPRESS=1 可关闭。
 */
async function compressUploadRequest(request) {
  if (process.env.NO_MEDIA_COMPRESS === '1') return request;
  const url = new URL(request.url);
  if (request.method !== 'POST') return request;
  if (!/^\/api\/upload\/(video|photo|avatar)$/.test(url.pathname)) return request;
  if (!(await hasFfmpeg())) return request;

  try {
    const clone = request.clone();
    const form = await clone.formData();
    let changed = false;
    for (const [field, value] of form.entries()) {
      if (!(value instanceof File) || !value.size) continue;
      const bytes = Buffer.from(await value.arrayBuffer());
      const isVideo = /^video\//.test(value.type) || /^\/api\/upload\/video$/.test(url.pathname);
      const outcome = isVideo ? await compressVideo(bytes) : await compressImage(bytes);
      if (!outcome.compressed) continue;
      const name = isVideo ? 'compressed.mp4' : 'compressed.jpg';
      const type = outcome.mime || (isVideo ? 'video/mp4' : 'image/jpeg');
      form.set(field, new File([outcome.buffer], name, { type }));
      changed = true;
      console.log(`[compress] ${url.pathname} ${isVideo ? 'video' : 'image'} ${outcome.note}`);
    }
    if (!changed) return request;
    // 必须去掉原来的 content-type（旧 boundary 与新 body 不匹配会导致解析失败）
    const headers = new Headers(request.headers);
    headers.delete('content-type');
    headers.delete('content-length');
    return new Request(request.url, { method: 'POST', headers, body: form });
  } catch (error) {
    console.warn('[compress] 跳过压缩：', error.message);
    return request;
  }
}

/** 统一的请求处理（HTTP / HTTPS 共用） */
function createHandler(protocol) {
  return async (req, res) => {
    const startedAt = Date.now();
    try {
      const rawRequest = toWebRequest(req, protocol);
      const request = await compressUploadRequest(rawRequest);
      const response = await worker.fetch(request, env, workerCtx);
      await writeWebResponse(res, response);
      const ms = Date.now() - startedAt;
      if (ms > 300) console.log(`[slow] ${req.method} ${req.url} -> ${response.status} (${ms}ms)`);
    } catch (error) {
      console.error('[local-server] 处理请求失败:', error && error.stack ? error.stack : error);
      if (!res.headersSent) {
        res.writeHead(500, { 'content-type': 'application/json; charset=utf-8' });
        res.end(JSON.stringify({ success: false, error: { message: '本地服务器内部错误', code: 'LOCAL_SERVER_ERROR' } }));
      } else {
        res.end();
      }
    }
  };
}

const servers = [];

const httpServer = createHttpServer(createHandler('http'));
httpServer.listen(PORT, HOST, () => {
  console.log('');
  console.log(`  ${BANNER} · 本地服务器已启动（监听 ${HOST}:${PORT}）`);
  console.log(`  ➜ 前台页面   http://127.0.0.1:${PORT}`);
  if (HOST === '0.0.0.0' || HOST === '::') console.log(`  ➜ 内网访问   http://<本机内网IP>:${PORT}`);
  console.log(`  ➜ 健康检查   http://127.0.0.1:${PORT}/api/health`);
  console.log(`  ➜ 数据库     ${DB_PATH}`);
  console.log(`  ➜ 对象存储   ${R2_DIR}`);
  if (process.env.NODE_ENV !== 'production') {
    console.log('  ➜ 开发者账户 DEV-0000 ~ DEV-0004 / 初始密码 Init@2026（登录名 founder01~founder05）');
    console.log('  ➜ 成员编号从 SYZ-1001 起自动分配');
  }
});
servers.push(httpServer);

if (ENABLE_HTTPS) {
  const certs = await loadOrCreateCertificates();
  if (certs) {
    const httpsServer = createHttpsServer({ key: certs.key, cert: certs.cert }, createHandler('https'));
    httpsServer.on('error', (error) => {
      console.warn(`  ⚠️ HTTPS 端口 ${HTTPS_PORT} 启动失败：${error.code || error.message}`);
    });
    httpsServer.listen(HTTPS_PORT, HOST, () => {
      console.log(`  ➜ HTTPS 页面 https://127.0.0.1:${HTTPS_PORT}   （自签证书，首次访问点「继续前往」）`);
      console.log(`  ➜ 穿透端口：HTTPS 用 ${HTTPS_PORT}，HTTP 用 ${PORT}（被平台拦截时改用 ${HTTPS_PORT}）`);
      console.log('');
    });
    servers.push(httpsServer);
  }
}

const shutdown = () => {
  console.log('\n[local-server] 正在关闭…');
  let pending = servers.length;
  if (pending === 0) process.exit(0);
  for (const item of servers) {
    item.close(() => {
      pending -= 1;
      if (pending <= 0) {
        try { env.DB.close(); } catch { /* 忽略 */ }
        process.exit(0);
      }
    });
  }
};
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
