/**
 * scripts/sync-remote.mjs
 * 把**线上 D1** 的数据同步到本地开发库（.local/forum.db）。
 *
 * 用途：本地开发/验收时看到与 workers 线上一致的数据，避免两边分叉。
 * 数据源：\`npx wrangler d1 export <db> --remote --no-schema\` 导出的 SQL。
 *
 * 用法：
 *   node scripts/sync-remote.mjs              # 导出并覆盖本地库（会先备份）
 *   node scripts/sync-remote.mjs --keep-media # 同上，但保留本地 .local/r2 里的媒体文件
 *   node scripts/sync-remote.mjs --sql=<path> # 用已有的导出文件（离线导入）
 *
 * 注意：**只同步数据库**。R2 里的图片/视频文件不会跟着同步（需要另行下载）。
 */
import { execFileSync } from 'node:child_process';
import { DatabaseSync } from 'node:sqlite';
import { copyFile, mkdir, readFile, rm, stat } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(fileURLToPath(new URL('..', import.meta.url)));
const DATA_DIR = path.join(ROOT, '.local');
const DB_PATH = path.join(DATA_DIR, 'forum.db');
const R2_DIR = path.join(DATA_DIR, 'r2');
const SCHEMA = path.join(ROOT, 'db', 'schema.sql');
const DB_NAME = 'jssyxzx-forum-db';

const argSql = (process.argv.find((a) => a.startsWith('--sql=')) || '').slice(6);
const keepMedia = process.argv.includes('--keep-media');

function log(msg) { console.log('[sync] ' + msg); }

async function exportRemote() {
  const target = path.join(DATA_DIR, 'remote-data.sql');
  log('正在从线上 D1 导出数据（可能需要 20~60 秒）…');
  execFileSync('npx', ['wrangler', 'd1', 'export', DB_NAME, '--remote', '--no-schema', `--output=${target}`], {
    cwd: ROOT, stdio: 'inherit', shell: process.platform === 'win32'
  });
  const info = await stat(target);
  log('导出完成：' + Math.round(info.size / 1024) + ' KB');
  return target;
}

async function main() {
  await mkdir(DATA_DIR, { recursive: true });

  const sqlPath = argSql
    ? (path.isAbsolute(argSql) ? argSql : path.join(ROOT, argSql))
    : await exportRemote();

  // 1) 备份现有本地库
  try {
    const stamp = new Date().toISOString().replace(/[:.]/g, '-');
    const backup = `${DB_PATH}.bak-${stamp}`;
    await copyFile(DB_PATH, backup);
    log('已备份本地库 → ' + path.relative(ROOT, backup));
  } catch {
    log('本地库不存在，跳过备份');
  }

  // 2) 重建本地库结构
  await rm(DB_PATH, { force: true });
  const schema = await readFile(SCHEMA, 'utf-8');
  const db = new DatabaseSync(DB_PATH);
  db.exec(schema);
  log('本地库结构已按 db/schema.sql 重建');

  // 3) 导入线上数据
  const dump = await readFile(sqlPath, 'utf-8');
  db.exec('BEGIN');
  try {
    db.exec(dump);
    db.exec('COMMIT');
  } catch (error) {
    db.exec('ROLLBACK');
    db.close();
    throw new Error('导入失败：' + error.message);
  }
  log('线上数据已导入');

  // 4) 补数据：password_meta（线上可能还没有这张表的历史记录）
  try {
    db.prepare('INSERT OR IGNORE INTO password_meta (user_id, updated_at) SELECT id, COALESCE(updated_at, created_at) FROM users').run();
  } catch { /* 忽略 */ }

  // 5) 打印各表行数对照
  const tables = db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' ORDER BY name").all();
  const summary = tables.map((t) => {
    const row = db.prepare(`SELECT COUNT(*) AS c FROM "${t.name}"`).get();
    return t.name + '=' + row.c;
  });
  db.close();
  log('行数：' + summary.join('  '));
  if (!keepMedia) log('提示：媒体文件（.local/r2）未同步；如需清除可手动删除该目录');
  log('完成。重启本地服务即可看到线上数据。');
}

main().catch((error) => {
  console.error('[sync] 失败：', error.message);
  process.exit(1);
});
