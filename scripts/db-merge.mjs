/**
 * scripts/db-merge.mjs
 * 本地数据库 → 线上 D1 的「合并」上传（只增不改，绝不删除/覆盖线上数据）
 *
 * 与 db:migrate:remote / 之前的一次性全量覆盖不同，本脚本：
 *   1. 用 VACUUM INTO 取本地 .local/forum.db 的一致性快照
 *   2. 用 wrangler d1 export 取线上快照
 *   3. 逐表对比主键，只把「本地独有」的行 INSERT 到线上（INSERT OR IGNORE，幂等）
 *   4. 线上已有的行一律不动：线上新注册用户、线上发帖、线上软删除/解散等操作全部保留
 *   5. 跳过指向「线上已解散版块」的本地遗留行（解散时后端会删除其成员与申请）
 *
 * 用法:
 *   node scripts/db-merge.mjs                # 正式合并
 *   node scripts/db-merge.mjs --dry-run      # 只生成 SQL 并打印摘要，不写线上
 *   node scripts/db-merge.mjs --include-dissolved   # 连已解散版块的遗留行也补回
 */
import { spawnSync } from 'node:child_process';
import { DatabaseSync } from 'node:sqlite';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const ROOT = path.resolve(fileURLToPath(new URL('..', import.meta.url)));
const DB_NAME = 'jssyxzx-forum-db';
const LOCAL_DB = path.join(ROOT, '.local', 'forum.db');
const WORK = path.join(ROOT, '.local', 'deploy-sync', 'merge-' + new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19));

const ARGS = new Set(process.argv.slice(2));
const DRY_RUN = ARGS.has('--dry-run');
const INCLUDE_DISSOLVED = ARGS.has('--include-dissolved');

/** 表 → 主键列（与 db/schema.sql 对齐） */
const TABLES = [
  ['system_settings', ['key']],
  ['users', ['id']],
  ['boards', ['id']],
  ['board_members', ['board_id', 'user_id']],
  ['invite_codes', ['code']],
  ['nickname_requests', ['id']],
  ['posts', ['id']],
  ['comments', ['id']],
  ['post_likes', ['post_id', 'user_id']],
  ['exp_logs', ['id']],
  ['space_moments', ['id']],
  ['follows', ['follower_id', 'following_id']],
  ['announcements', ['id']],
  ['dev_mailbox', ['id']],
  ['board_join_requests', ['id']]
];

function sqlLiteral(value) {
  if (value === null || value === undefined) return 'NULL';
  if (typeof value === 'number' || typeof value === 'bigint') return String(value);
  if (typeof value === 'boolean') return value ? '1' : '0';
  if (value instanceof Uint8Array) return "X'" + Buffer.from(value).toString('hex') + "'";
  return "'" + String(value).replace(/'/g, "''") + "'";
}

function run(command) {
  const result = spawnSync(command, { cwd: ROOT, shell: true, stdio: 'inherit' });
  if (result.status !== 0) throw new Error('命令失败: ' + command);
}

function main() {
  if (!existsSync(LOCAL_DB)) throw new Error('找不到本地库: ' + LOCAL_DB);
  mkdirSync(WORK, { recursive: true });

  const localSnapshot = path.join(WORK, 'local.db');
  const remoteExport = path.join(WORK, 'remote.sql');
  const remoteSnapshot = path.join(WORK, 'remote.db');
  const mergeSql = path.join(WORK, 'merge.sql');

  console.log('[1/5] 生成本地一致性快照…');
  const live = new DatabaseSync(LOCAL_DB, { readOnly: true });
  live.exec(`VACUUM INTO '${localSnapshot.replace(/\\/g, '/').replace(/'/g, "''")}'`);
  live.close();

  console.log('[2/5] 导出线上 D1 快照…');
  run(`npx wrangler d1 export ${DB_NAME} --remote --output="${remoteExport}"`);

  console.log('[3/5] 构建线上快照库…');
  const localDb = new DatabaseSync(localSnapshot, { readOnly: true });
  const remoteDb = new DatabaseSync(remoteSnapshot);
  remoteDb.exec(readFileSync(remoteExport, 'utf8'));

  const dissolved = new Set(
    remoteDb.prepare("SELECT id FROM boards WHERE status = 'dissolved'").all().map((r) => Number(r.id))
  );
  console.log(`      线上已解散版块: ${dissolved.size ? [...dissolved].join(',') : '无'}`);

  console.log('[4/5] 逐表对比并生成合并 SQL…');
  const keyOf = (row, keys) => keys.map((k) => `${k}=${row[k]}`).join('|');
  const lines = [
    '-- 数据合并（只增不改）',
    '-- 生成: ' + new Date().toISOString(),
    '-- 规则: 只插入本地独有行；线上已有行/删除/解散一律保留',
    ''
  ];
  const summary = { inserted: {}, skippedDissolved: {}, collided: {}, collisionSamples: {} };

  for (const [table, keys] of TABLES) {
    const localRows = localDb.prepare(`SELECT * FROM "${table}"`).all();
    const remoteRows = remoteDb.prepare(`SELECT * FROM "${table}"`).all();
    const remoteMap = new Map(remoteRows.map((r) => [keyOf(r, keys), r]));
    let inserted = 0;
    let skipped = 0;
    let collided = 0;
    for (const row of localRows) {
      const key = keyOf(row, keys);
      const remoteRow = remoteMap.get(key);
      if (remoteRow) {
        // 主键相同但内容不同：线上为准，不覆盖；仅统计，便于人工核对
        const cols = Object.keys(row);
        const differing = cols.filter((c) => String(row[c] ?? '') !== String(remoteRow[c] ?? ''));
        if (differing.length) {
          collided += 1;
          if (!summary.collisionSamples[table]) summary.collisionSamples[table] = [];
          if (summary.collisionSamples[table].length < 5) summary.collisionSamples[table].push(key);
        }
        continue;
      }
      const boardId = row.board_id === undefined || row.board_id === null ? null : Number(row.board_id);
      const touchesDissolved = boardId !== null && dissolved.has(boardId);
      if (touchesDissolved && !INCLUDE_DISSOLVED) {
        skipped += 1;
        continue;
      }
      const cols = Object.keys(row);
      lines.push(
        `INSERT OR IGNORE INTO "${table}" (${cols.map((c) => `"${c}"`).join(', ')}) VALUES (${cols
          .map((c) => sqlLiteral(row[c]))
          .join(', ')});`
      );
      inserted += 1;
    }
    if (inserted) summary.inserted[table] = inserted;
    if (skipped) summary.skippedDissolved[table] = skipped;
    if (collided) summary.collided[table] = collided;
  }
  writeFileSync(mergeSql, lines.join('\n') + '\n', 'utf8');

  localDb.close();
  remoteDb.close();

  const totalInserted = Object.values(summary.inserted).reduce((a, b) => a + b, 0);
  const totalSkipped = Object.values(summary.skippedDissolved).reduce((a, b) => a + b, 0);
  const totalCollided = Object.values(summary.collided).reduce((a, b) => a + b, 0);
  console.log('      将插入:', JSON.stringify(summary.inserted));
  if (totalSkipped) console.log('      跳过(已解散版块遗留):', JSON.stringify(summary.skippedDissolved));
  console.log(`      合计 插入 ${totalInserted} 行 / 跳过 ${totalSkipped} 行`);
  if (totalCollided) {
    console.log('      主键相同但内容不同(以线上为准、不覆盖):', JSON.stringify(summary.collided));
    for (const [table, keys] of Object.entries(summary.collisionSamples)) {
      console.log(`        · ${table} 示例: ${keys.join(', ')}`);
    }
  }

  if (DRY_RUN) {
    console.log('[5/5] --dry-run：未写入线上。SQL 已生成 →', mergeSql);
    return;
  }

  if (totalInserted === 0) {
    console.log('[5/5] 线上已包含本地全部内容，无需写入。');
    return;
  }

  console.log('[5/5] 写入线上 D1…');
  run(`npx wrangler d1 execute ${DB_NAME} --remote --file="${mergeSql}"`);
  console.log('完成。SQL 与快照保留在', WORK);
}

main();
