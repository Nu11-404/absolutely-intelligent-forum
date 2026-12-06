/**
 * scripts/lib/shims.mjs
 * 零依赖本地运行时垫片：用 Node 内置 node:sqlite 模拟 Cloudflare D1，用文件系统模拟 R2 与 Workers Assets。
 * 目标：src/ 下的 Worker 代码 **一行都不用改**，在本地与 Cloudflare 上行为一致。
 */
import { DatabaseSync } from 'node:sqlite';
import { mkdir, readFile, writeFile, readdir, rm, stat } from 'node:fs/promises';
import path from 'node:path';

/* ------------------------------------------------------------------ */
/* 值规范化：D1 不接受 boolean / undefined                              */
/* ------------------------------------------------------------------ */
function toSqlValue(value) {
  if (value === undefined) return null;
  if (typeof value === 'boolean') return value ? 1 : 0;
  if (value instanceof Date) return value.toISOString();
  return value;
}

export class D1Statement {
  constructor(db, sql, params = []) {
    this.db = db;
    this.sql = sql;
    this.params = params;
  }

  bind(...params) {
    return new D1Statement(this.db, this.sql, params.map(toSqlValue));
  }

  async all() {
    const rows = this.db.prepare(this.sql).all(...this.params);
    return { results: rows, success: true, meta: { rows_read: rows.length } };
  }

  async first(column) {
    const row = this.db.prepare(this.sql).get(...this.params);
    if (!row) return null;
    if (column) return row[column] ?? null;
    return row;
  }

  async run() {
    const info = this.db.prepare(this.sql).run(...this.params);
    return {
      success: true,
      results: [],
      meta: { changes: Number(info.changes) || 0, last_row_id: Number(info.lastInsertRowid) || 0 }
    };
  }
}

export class D1DatabaseShim {
  constructor(dbPath) {
    this.dbPath = dbPath;
    this.db = new DatabaseSync(dbPath);
    this.db.exec('PRAGMA journal_mode = WAL;');
  }

  prepare(sql) {
    return new D1Statement(this.db, sql, []);
  }

  /**
   * 与 Cloudflare D1 的 batch() 语义保持一致：按顺序执行，返回 D1Result[]。
   * 关键点：**SELECT/PRAGMA/WITH 这类读语句必须回填 results 行**（D1 就是这么做的），
   * 之前一律走 run() 会让「批量 COUNT」全取到空数组、统计全是 0。
   */
  batch(statements) {
    const results = [];
    // 注意：BEGIN … COMMIT 之间**绝不能出现 await**。
    // 否则两条并发 batch 会在微任务队列里交错，触发
    // "cannot start a transaction within a transaction"。
    // node:sqlite 是同步 API，这里全同步执行完再返回 Promise 即可。
    this.db.exec('BEGIN');
    try {
      for (const stmt of statements) {
        const sql = stmt.sql || '';
        const params = stmt.params || [];
        if (/^\s*(select|with|pragma)\b/i.test(sql)) {
          const rows = this.db.prepare(sql).all(...params);
          results.push({ results: rows, success: true, meta: { rows_read: rows.length } });
        } else {
          const info = this.db.prepare(sql).run(...params);
          results.push({
            results: [],
            success: true,
            meta: { changes: Number(info.changes) || 0, last_row_id: Number(info.lastInsertRowid) || 0 }
          });
        }
      }
      this.db.exec('COMMIT');
    } catch (error) {
      this.db.exec('ROLLBACK');
      throw error;
    }
    return Promise.resolve(results);
  }

  async exec(sql) {
    this.db.exec(sql);
    return { count: 0, duration: 0 };
  }

  close() {
    try { this.db.close(); } catch { /* 忽略重复关闭 */ }
  }
}

/* ------------------------------------------------------------------ */
/* R2 模拟：文件系统 + .meta.json 侧car文件                             */
/* ------------------------------------------------------------------ */
const SAFE_KEY = /^[A-Za-z0-9._\-\/]+$/;

export class R2BucketShim {
  constructor(baseDir) {
    this.baseDir = baseDir;
  }

  resolveKey(key) {
    const clean = String(key).replace(/^\/+/, '');
    if (!SAFE_KEY.test(clean) || clean.includes('..')) throw new Error(`非法对象键: ${key}`);
    return clean;
  }

  async put(key, value, options = {}) {
    const clean = this.resolveKey(key);
    const filePath = path.join(this.baseDir, clean);
    await mkdir(path.dirname(filePath), { recursive: true });
    let buffer;
    if (typeof value === 'string') buffer = Buffer.from(value, 'utf-8');
    else if (value instanceof ArrayBuffer) buffer = Buffer.from(value);
    else if (ArrayBuffer.isView(value)) buffer = Buffer.from(value.buffer, value.byteOffset, value.byteLength);
    else if (value && typeof value.arrayBuffer === 'function') buffer = Buffer.from(await value.arrayBuffer());
    else if (value && typeof value.getReader === 'function') buffer = Buffer.from(await new Response(value).arrayBuffer());
    else throw new Error('R2.put 不支持的对象类型');
    await writeFile(filePath, buffer);
    const meta = {
      httpMetadata: options.httpMetadata || {},
      customMetadata: options.customMetadata || {},
      size: buffer.byteLength,
      uploaded: new Date().toISOString()
    };
    await writeFile(`${filePath}.meta.json`, JSON.stringify(meta), 'utf-8');
    return { key: clean, size: buffer.byteLength, ...meta };
  }

  async head(key) {
    const clean = this.resolveKey(key);
    const filePath = path.join(this.baseDir, clean);
    try {
      const info = await stat(filePath);
      let meta = { httpMetadata: {} };
      try { meta = JSON.parse(await readFile(`${filePath}.meta.json`, 'utf-8')); } catch { /* 无元数据 */ }
      return { key: clean, size: info.size, httpMetadata: meta.httpMetadata || {} };
    } catch {
      return null;
    }
  }

  async get(key, options) {
    const clean = this.resolveKey(key);
    const filePath = path.join(this.baseDir, clean);
    let buffer;
    try {
      buffer = await readFile(filePath);
    } catch {
      return null;
    }
    let meta = { httpMetadata: {} };
    try { meta = JSON.parse(await readFile(`${filePath}.meta.json`, 'utf-8')); } catch { /* 无元数据 */ }
    const contentType = (meta.httpMetadata && meta.httpMetadata.contentType) || 'application/octet-stream';
    const total = buffer.byteLength;

    // 模拟 R2 的 Range 语义（仅单段 bytes=a-b），供本地验证视频拖动与 206 响应
    let slice = buffer;
    let range = null;
    const rawRange = options && options.range
      ? (typeof options.range.get === 'function' ? options.range.get('range') : String(options.range))
      : null;
    if (rawRange) {
      const match = /^bytes=(\d*)-(\d*)$/.exec(String(rawRange).trim());
      if (match) {
        const startRaw = match[1];
        const endRaw = match[2];
        let start = startRaw ? Number(startRaw) : 0;
        let end = endRaw ? Number(endRaw) : total - 1;
        if (!startRaw && endRaw) { start = Math.max(0, total - Number(endRaw)); end = total - 1; }
        if (start < total && end >= start) {
          end = Math.min(end, total - 1);
          slice = buffer.subarray(start, end + 1);
          range = { offset: start, length: end - start + 1 };
        }
      }
    }

    return {
      key: clean,
      size: total,
      range,
      httpMetadata: { contentType },
      body: new Blob([slice], { type: contentType }).stream(),
      async arrayBuffer() { return slice.buffer.slice(slice.byteOffset, slice.byteOffset + slice.byteLength); },
      async text() { return slice.toString('utf-8'); }
    };
  }

  async delete(key) {
    const clean = this.resolveKey(key);
    const filePath = path.join(this.baseDir, clean);
    await rm(filePath, { force: true });
    await rm(`${filePath}.meta.json`, { force: true });
  }

  async list(options = {}) {
    const prefix = options.prefix || '';
    const objects = [];
    const walk = async (dir, rel) => {
      let entries = [];
      try { entries = await readdir(dir, { withFileTypes: true }); } catch { return; }
      for (const entry of entries) {
        const nextRel = rel ? `${rel}/${entry.name}` : entry.name;
        if (entry.isDirectory()) await walk(path.join(dir, entry.name), nextRel);
        else if (!entry.name.endsWith('.meta.json') && nextRel.startsWith(prefix)) {
          const info = await stat(path.join(dir, entry.name));
          objects.push({ key: nextRel, size: info.size, uploaded: info.mtime.toISOString() });
        }
      }
    };
    await walk(this.baseDir, '');
    return { objects, truncated: false };
  }
}

/* ------------------------------------------------------------------ */
/* Workers Assets 模拟                                                 */
/* ------------------------------------------------------------------ */
const MIME_TYPES = {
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
  '.txt': 'text/plain; charset=utf-8'
};

export class AssetsShim {
  constructor(publicDir) {
    this.publicDir = publicDir;
  }

  async fetch(request) {
    const url = new URL(request.url);
    let pathname = decodeURIComponent(url.pathname);
    if (pathname === '/' || pathname === '') pathname = '/index.html';
    const filePath = path.join(this.publicDir, path.posix.normalize(pathname));
    if (!filePath.startsWith(this.publicDir)) {
      return new Response('Forbidden', { status: 403 });
    }
    try {
      const info = await stat(filePath);
      if (info.isDirectory()) {
        const indexPath = path.join(filePath, 'index.html');
        const data = await readFile(indexPath);
        return new Response(data, { status: 200, headers: { 'content-type': MIME_TYPES['.html'] } });
      }
      const data = await readFile(filePath);
      const ext = path.extname(filePath).toLowerCase();
      return new Response(data, {
        status: 200,
        headers: {
          'content-type': MIME_TYPES[ext] || 'application/octet-stream',
          // 本地开发服务器：一律禁用缓存，改完 CSS/JS 之后普通刷新就能看到最新效果
          'cache-control': 'no-cache, no-store, must-revalidate'
        }
      });
    } catch {
      return new Response('Not Found', { status: 404, headers: { 'content-type': 'text/plain; charset=utf-8' } });
    }
  }
}

/* ------------------------------------------------------------------ */
/* env 组装                                                            */
/* ------------------------------------------------------------------ */
export function createLocalEnv({ dbPath, r2Dir, publicDir }) {
  const DB = new D1DatabaseShim(dbPath);
  const MEDIA = new R2BucketShim(r2Dir);
  const ASSETS = new AssetsShim(publicDir);
  return {
    DB,
    MEDIA,
    ASSETS,
    ENVIRONMENT: process.env.ENVIRONMENT || (process.env.NODE_ENV === 'production' ? 'production' : 'development'),
    SITE_NAME: 'Absolutely Intelligent Forum',
    MAX_PHOTO_BYTES: '1048576',
    MAX_VIDEO_BYTES: '104857600'
  };
}

/**
 * 轻量迁移：SQLite 的 ADD COLUMN 不是幂等的，这里按 pragma 检查后补齐。
 * 线上 D1 需要手动执行一次（见 docs/HANDOFF.md「数据库迁移」）。
 */
function ensureColumns(database) {
  const patches = [
    ['users', 'special_font_style', 'ALTER TABLE users ADD COLUMN special_font_style TEXT DEFAULT NULL'],
    ['moderation_settings', 'system_prompt', "ALTER TABLE moderation_settings ADD COLUMN system_prompt TEXT DEFAULT ''"],
    ['moderation_settings', 'price_cache', 'ALTER TABLE moderation_settings ADD COLUMN price_cache REAL DEFAULT 0'],
    ['moderation_usage', 'tokens_cached', 'ALTER TABLE moderation_usage ADD COLUMN tokens_cached INTEGER DEFAULT 0'],
    ['moderation_settings', 'vision_enabled', 'ALTER TABLE moderation_settings ADD COLUMN vision_enabled INTEGER DEFAULT 0'],
    ['moderation_settings', 'auto_review_new', 'ALTER TABLE moderation_settings ADD COLUMN auto_review_new INTEGER DEFAULT 1'],
    ['posts', 'essenced_at', 'ALTER TABLE posts ADD COLUMN essenced_at DATETIME DEFAULT NULL'],
    ['posts', 'disable_markdown', 'ALTER TABLE posts ADD COLUMN disable_markdown INTEGER DEFAULT 0'],
    ['users', 'speech_frame_json', 'ALTER TABLE users ADD COLUMN speech_frame_json TEXT DEFAULT NULL']
  ];
  for (const [table, column, sql] of patches) {
    const cols = database.prepare(`PRAGMA table_info(${table})`).all().map((item) => item.name);
    if (!cols.includes(column)) database.exec(sql);
  }
}

/** 幂等地把 schema.sql / seed.sql 应用到本地库 */
export async function ensureDatabase(db, schemaSqlPath, seedSqlPath) {
  const schema = await readFile(schemaSqlPath, 'utf-8');
  db.db.exec(schema);
  ensureColumns(db.db);
  const row = db.db.prepare('SELECT COUNT(*) AS c FROM users').get();
  if (!row || Number(row.c) === 0) {
    const seed = await readFile(seedSqlPath, 'utf-8');
    db.db.exec(seed);
    return true;
  }
  return false;
}

/** 工作线程上下文垫片 */
export function createWorkerCtx() {
  return {
    waitUntil(promise) {
      if (promise && typeof promise.catch === 'function') promise.catch(() => {});
    },
    passThroughOnException() {}
  };
}
