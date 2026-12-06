/**
 * scripts/ui-shot.mjs （开发期验收工具，不参与部署）
 * 用本机 Edge/Chrome 无头模式真实渲染并截图，用于人工/自动核对布局。
 *
 * 运行：node scripts/ui-shot.mjs [宽度列表] 
 *   例：node scripts/ui-shot.mjs 1280,1440,1708,1920
 * 产物：.local/shots/<路由名>-<宽度>.png
 * 前置：npm i --no-save puppeteer-core；本机已装 Edge 或 Chrome
 */
import { mkdir, rm } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { launchBrowser, findBrowserExecutable } from './lib/browser.mjs';

const ROOT = path.resolve(fileURLToPath(new URL('..', import.meta.url)));
const OUT_DIR = path.join(ROOT, '.local', 'shots');
const BASE = process.env.SHOT_BASE || 'http://127.0.0.1:8787';
const COOKIE_NAME = 'syz_session';

let executablePath = '';
try {
  executablePath = findBrowserExecutable();
} catch (error) {
  console.error(error.message);
  process.exit(1);
}
const GPU_MODE = process.env.NO_GPU === '1' ? '软件渲染（NO_GPU=1）' : 'GPU 加速（ANGLE/D3D11）';

const widths = (process.argv[2] || '1440').split(',').map((n) => Number(n.trim())).filter(Boolean);
const routes = [
  { name: 'home', path: '/' },
  { name: 'settings', path: '/settings' },
  { name: 'profile', path: '/u/DEV-0000' },
  { name: 'admin', path: '/admin' }
];

await rm(OUT_DIR, { recursive: true, force: true });
await mkdir(OUT_DIR, { recursive: true });

/* 登录拿会话 Cookie */
let cookieValue = '';
try {
  const res = await fetch(BASE + '/api/auth/login', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ account: 'founder01', password: 'Init@2026' })
  });
  const raw = res.headers.getSetCookie()[0] || '';
  cookieValue = raw.split(';')[0].split('=').slice(1).join('=');
  if (!cookieValue) console.warn('登录未拿到 Cookie，将以访客身份截图');
} catch (error) {
  console.warn('登录失败，将以访客身份截图:', error.message);
}

const consoleErrors = [];
const report = [];

/** 每个「宽度 × 路由」组合一个标签页，组合之间并行跑（默认并发 4，可用 SHOT_CONCURRENCY 调整） */
const CONCURRENCY = Math.max(1, Number(process.env.SHOT_CONCURRENCY) || 4);

/** 每个 worker 独占一个浏览器实例：避免多标签共用时后台标签 document.hidden 导致动画/过渡被中止 */
const WORKER_ARGS = [
  '--disable-background-timer-throttling',
  '--disable-renderer-backgrounding',
  '--disable-backgrounding-occluded-windows'
];

async function shoot(browser, task) {
  const { width, route } = task;
  const page = await browser.newPage();
  await page.bringToFront();
  page.on('console', (msg) => {
    if (msg.type() === 'error') consoleErrors.push(`[${width}] ${msg.text().slice(0, 160)}`);
  });
  page.on('pageerror', (err) => consoleErrors.push(`[${width}] pageerror: ${String(err).slice(0, 160)}`));
  try {
    await page.setViewport({ width, height: 960, deviceScaleFactor: 1 });
    if (cookieValue) {
      await page.setCookie({ name: COOKIE_NAME, value: cookieValue, domain: '127.0.0.1', path: '/' });
    }
    await page.goto(BASE + route.path, { waitUntil: 'networkidle2', timeout: 20000 }).catch(() => {});
    await new Promise((r) => setTimeout(r, 500));
    const file = path.join(OUT_DIR, `${route.name}-${width}.png`);
    await page.screenshot({ path: file });
    const metrics = await page.evaluate(() => ({
      docWidth: document.documentElement.scrollWidth,
      viewWidth: window.innerWidth,
      contentWidth: Math.round((document.querySelector('#view-root') || {}).clientWidth || 0),
      contentMax: getComputedStyle(document.querySelector('#view-root') || document.body).maxWidth
    }));
    report.push(`${route.name.padEnd(9)} w=${width}  内容宽=${metrics.contentWidth}  内容max-width=${metrics.contentMax}  横向溢出=${metrics.docWidth > metrics.viewWidth ? '是(' + metrics.docWidth + '>' + metrics.viewWidth + ')' : '否'}`);
  } catch (error) {
    report.push(`${route.name.padEnd(9)} w=${width}  截图失败: ${error.message}`);
  } finally {
    await page.close();
  }
}

const tasks = widths.flatMap((width) => routes.map((route) => ({ width, route })));
let cursor = 0;
const workerCount = Math.min(CONCURRENCY, tasks.length);
await Promise.all(
  Array.from({ length: workerCount }, async () => {
    const browser = await launchBrowser(WORKER_ARGS);
    try {
      while (cursor < tasks.length) {
        const task = tasks[cursor];
        cursor += 1;
        await shoot(browser, task);
      }
    } finally {
      await browser.close();
    }
  })
);
// 并行完成顺序不固定，按「宽度 → 路由」排序输出，便于对比
report.sort((a, b) => {
  const wa = Number((a.match(/w=(\d+)/) || [])[1] || 0);
  const wb = Number((b.match(/w=(\d+)/) || [])[1] || 0);
  return wa - wb;
});

console.log('截图产出目录: ' + OUT_DIR);
console.log(report.join('\n'));
if (consoleErrors.length) {
  console.log('\n页面控制台错误 ' + consoleErrors.length + ' 条:');
  console.log([...new Set(consoleErrors)].slice(0, 10).join('\n'));
  process.exitCode = 1;
} else {
  console.log('\n控制台错误: 0 条');
}
