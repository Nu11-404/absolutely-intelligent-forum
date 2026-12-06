/**
 * scripts/backfill-main-members.mjs
 * 一次性回填：让「所有已存在的用户」都加入全部主吧（四大主吧 + 更新日志）。
 *
 * 幂等：重复执行不会重复插入（board_members 主键 (board_id, user_id) + INSERT OR IGNORE）。
 *
 * 用法：
 *   本地：node scripts/backfill-main-members.mjs
 *         node scripts/backfill-main-members.mjs --db .local/forum.db
 *   线上：node scripts/backfill-main-members.mjs --sql-only     # 只打印 SQL
 *         然后执行 npx wrangler d1 execute <库名> --remote --command "<上面打印的 SQL>"
 */
import path from 'node:path';
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { createLocalEnv } from './lib/shims.mjs';

const ROOT = path.resolve(fileURLToPath(new URL('..', import.meta.url)));
const argv = process.argv.slice(2);
const flagValue = (name, fallback) => {
  const index = argv.indexOf(name);
  return index >= 0 && argv[index + 1] ? argv[index + 1] : fallback;
};

/** 主吧成员回填 SQL（幂等；本地与线上通用） */
const BACKFILL_SQL = 'INSERT OR IGNORE INTO board_members (board_id, user_id, is_board_admin)'
  + " SELECT b.id, u.id, 0 FROM boards b CROSS JOIN users u WHERE b.board_type = 'main' AND b.status = 'approved'";
/** 顺带把 member_count 校正为真实成员数 */
const SYNC_COUNT_SQL = 'UPDATE boards SET member_count = (SELECT COUNT(*) FROM board_members m WHERE m.board_id = boards.id)';

if (argv.includes('--sql-only')) {
  console.log(BACKFILL_SQL + ';');
  console.log(SYNC_COUNT_SQL + ';');
  process.exit(0);
}

const dbPath = path.resolve(ROOT, flagValue('--db', path.join('.local', 'forum.db')));
if (!existsSync(dbPath)) {
  console.error('[backfill] 数据库不存在：' + dbPath);
  console.error('[backfill] 请先 npm run db:reset 初始化本地库，或用 --db 指定路径');
  process.exit(1);
}

const env = createLocalEnv({
  dbPath,
  r2Dir: path.join(path.dirname(dbPath), 'r2'),
  publicDir: path.join(ROOT, 'public')
});
const db = env.DB;

const count = async (sql) => Number((await db.prepare(sql).first()).c) || 0;
const MAIN_BOARD_FILTER = "board_type = 'main' AND status = 'approved'";

const mainBoards = await count('SELECT COUNT(*) AS c FROM boards WHERE ' + MAIN_BOARD_FILTER);
const users = await count('SELECT COUNT(*) AS c FROM users');
const before = await count('SELECT COUNT(*) AS c FROM board_members');

const result = await db.prepare(BACKFILL_SQL).run();
const inserted = Number(result && result.meta && result.meta.changes) || 0;
await db.prepare(SYNC_COUNT_SQL).run();
const after = await count('SELECT COUNT(*) AS c FROM board_members');

console.log('[backfill] 数据库：' + dbPath);
console.log('[backfill] 主吧 ' + mainBoards + ' 个 / 用户 ' + users + ' 人');
console.log('[backfill] board_members：' + before + ' → ' + after + ' 行，本次新增 ' + inserted + ' 行');

const perBoard = await db.prepare(
  'SELECT b.id, b.name, (SELECT COUNT(*) FROM board_members m WHERE m.board_id = b.id) AS members FROM boards b WHERE ' + MAIN_BOARD_FILTER + ' ORDER BY b.id ASC'
).all();
for (const row of (perBoard && perBoard.results) || []) {
  console.log('  - ' + row.name + '(id=' + row.id + ') 成员 ' + row.members + ' 人');
}

const covered = await db.prepare(
  "SELECT COUNT(*) AS c FROM users u WHERE (SELECT COUNT(*) FROM board_members m JOIN boards b ON b.id = m.board_id"
    + " WHERE m.user_id = u.id AND b.board_type = 'main' AND b.status = 'approved') = ?"
).bind(mainBoards).first();
console.log('[backfill] 已覆盖全部主吧的用户：' + (Number(covered && covered.c) || 0) + ' / ' + users + ' 人');
console.log('[backfill] 线上执行：npx wrangler d1 execute <库名> --remote --command "' + BACKFILL_SQL + ';"');

env.DB.close();