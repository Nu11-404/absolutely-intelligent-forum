/**
 * scripts/reset-local.mjs
 * 一键重置本地数据：npm run db:reset
 * 会清空 .local 与 .wrangler 下的本地数据库/对象存储，并重新建表 + 灌入初始数据。
 */
import { rm, mkdir } from 'node:fs/promises';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

import { createLocalEnv, ensureDatabase } from './lib/shims.mjs';

const ROOT = path.resolve(fileURLToPath(new URL('..', import.meta.url)));
const DATA_DIR = path.join(ROOT, '.local');

async function resetNodeDatabase() {
  await rm(DATA_DIR, { recursive: true, force: true });
  await mkdir(path.join(DATA_DIR, 'r2'), { recursive: true });
  const env = createLocalEnv({
    dbPath: path.join(DATA_DIR, 'forum.db'),
    r2Dir: path.join(DATA_DIR, 'r2'),
    publicDir: path.join(ROOT, 'public')
  });
  await ensureDatabase(env.DB, path.join(ROOT, 'db', 'schema.sql'), path.join(ROOT, 'db', 'seed.sql'));
  env.DB.close();
  console.log('[reset] .local 数据库已重建（node 本地服务器数据）');
}

/** 被占用的本地 D1 无法删库时，退化为「清空全部数据表」再重新灌入初始数据 */
const WIPE_SQL = [
  'DELETE FROM post_likes', 'DELETE FROM comments', 'DELETE FROM posts', 'DELETE FROM exp_logs',
  'DELETE FROM follows', 'DELETE FROM board_members', 'DELETE FROM space_moments',
  'DELETE FROM nickname_requests', 'DELETE FROM sessions', 'DELETE FROM dev_mailbox',
  'DELETE FROM announcements', 'DELETE FROM invite_codes', 'DELETE FROM boards', 'DELETE FROM users'
].join('; ');

async function resetWranglerState() {
  const stateDir = path.join(ROOT, '.wrangler', 'state');
  let cleared = false;
  try {
    await rm(stateDir, { recursive: true, force: true });
    cleared = true;
  } catch (error) {
    console.warn(`[reset] 无法删除 ${stateDir}（可能被 wrangler dev 占用）：${error.code || error.message}`);
  }
  if (!cleared) {
    const wipe = spawnSync(`npx wrangler d1 execute jssyxzx-forum-db --local --command "${WIPE_SQL}"`, {
      cwd: ROOT,
      stdio: 'ignore',
      shell: true
    });
    if (wipe.status === 0) console.log('[reset] 已清空 wrangler 本地 D1 全部数据表');
  }
  const result = spawnSync('npx wrangler d1 execute jssyxzx-forum-db --local --file=./db/schema.sql', {
    cwd: ROOT,
    stdio: 'inherit',
    shell: true
  });
  if (result.status === 0) {
    spawnSync('npx wrangler d1 execute jssyxzx-forum-db --local --file=./db/seed.sql', {
      cwd: ROOT,
      stdio: 'inherit',
      shell: true
    });
    console.log('[reset] wrangler 本地 D1 已重建（npm run dev 数据）');
  } else {
    console.warn('[reset] 跳过 wrangler 本地库重建（wrangler 不可用或执行失败）');
  }
}

await resetNodeDatabase();
await resetWranglerState();
console.log('[reset] 完成');
