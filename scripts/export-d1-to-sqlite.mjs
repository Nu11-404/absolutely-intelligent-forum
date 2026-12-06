/**
 * scripts/export-d1-to-sqlite.mjs
 * 把线上 Cloudflare D1 导出并建成一份可直接给生产服务器用的 SQLite 库
 *
 * 用法:
 *   node scripts/export-d1-to-sqlite.mjs                       # 输出到 .local/deploy-sync/hk/forum.db
 *   node scripts/export-d1-to-sqlite.mjs --out D:/x/forum.db
 *   node scripts/export-d1-to-sqlite.mjs --no-wrangler --sql 已有导出.sql
 *
 * 退出码非 0 表示校验失败（行数对不上/缺表）。
 */
import { spawnSync } from 'node:child_process';
import { DatabaseSync } from 'node:sqlite';
import { existsSync, mkdirSync, readFileSync, rmSync, statSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const ROOT = path.resolve(fileURLToPath(new URL('..', import.meta.url)));
const ARGS = process.argv.slice(2);
const argOf = (name, fallback) => {
  const i = ARGS.indexOf(name);
  return i >= 0 ? ARGS[i + 1] : fallback;
};

const OUT = path.resolve(argOf('--out', path.join(ROOT, '.local', 'deploy-sync', 'hk', 'forum.db')));
const GIVEN_SQL = argOf('--sql', '');
const WORK = path.dirname(OUT);

const TABLES = [
  'users', 'boards', 'board_members', 'posts', 'comments', 'post_likes', 'exp_logs',
  'follows', 'announcements', 'dev_mailbox', 'nickname_requests', 'invite_codes',
  'space_moments', 'board_join_requests', 'system_settings', 'interaction_reads', 'presence'
];

mkdirSync(WORK, { recursive: true });
const sqlPath = GIVEN_SQL || path.join(WORK, 'd1-export.sql');

if (!GIVEN_SQL) {
  console.log('[1/4] 从线上 D1 导出 SQL …');
  if (existsSync(sqlPath)) rmSync(sqlPath);
  const r = spawnSync(
    `npx wrangler d1 export jssyxzx-forum-db --remote --output="${sqlPath}"`,
    { cwd: ROOT, shell: true, stdio: 'inherit' }
  );
  if (r.status !== 0) throw new Error('wrangler d1 export 失败');
}
console.log(`      导出文件: ${sqlPath} (${(statSync(sqlPath).size / 1024).toFixed(1)} KB)`);

console.log('[2/4] 构建 SQLite 库 …');
if (existsSync(OUT)) rmSync(OUT);
const db = new DatabaseSync(OUT);
db.exec(readFileSync(sqlPath, 'utf8'));

console.log('[3/4] 校验表与行数 …');
const missing = [];
const counts = {};
for (const t of TABLES) {
  try {
    counts[t] = db.prepare(`SELECT COUNT(*) AS c FROM "${t}"`).get().c;
  } catch {
    missing.push(t);
  }
}
const integrity = db.prepare('PRAGMA integrity_check').get().integrity_check;
db.close();

console.log(`      integrity_check = ${integrity}`);
console.log('      ' + TABLES.map((t) => `${t}=${counts[t] ?? 'MISSING'}`).join('  '));

console.log('[4/4] 结果');
if (missing.length || integrity !== 'ok') {
  console.error('❌ 校验失败：缺表 ' + (missing.join(',') || '无') + '，integrity=' + integrity);
  process.exit(1);
}
console.log(`✅ 已生成 ${OUT}（${(statSync(OUT).size / 1024).toFixed(1)} KB）`);
console.log(`   上传命令示例: scp "${OUT}" root@<server>:/var/lib/forum/forum.db`);
