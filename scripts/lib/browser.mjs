/**
 * 统一的 puppeteer 启动器（供 ui-shot.mjs 等脚本复用）
 *
 * 默认启用 GPU 加速：Windows 上用 ANGLE/D3D11 走显卡光栅化，
 * 相比 --disable-gpu 的软件渲染，首屏与滚动截图明显更快。
 * 若运行环境没有可用 GPU（云 CI、无头容器），设置环境变量 NO_GPU=1 自动回退。
 */
import { existsSync } from 'node:fs';
import puppeteer from 'puppeteer-core';

const CANDIDATES = [
  'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
  'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
  'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
  'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe'
];

/** 找到本机可用的 Chromium 内核浏览器 */
export function findBrowserExecutable() {
  const found = CANDIDATES.find((p) => existsSync(p));
  if (!found) throw new Error('未找到 Edge / Chrome，可设置 PUPPETEER_EXECUTABLE_PATH 指定路径');
  return process.env.PUPPETEER_EXECUTABLE_PATH || found;
}

/** GPU 加速参数；NO_GPU=1 时退回软件渲染（兼容无显卡环境） */
export function browserArgs(extra = []) {
  const base = ['--no-sandbox', '--hide-scrollbars', '--force-device-scale-factor=1'];
  const gpu = process.env.NO_GPU === '1'
    ? ['--disable-gpu']
    : [
        '--enable-gpu',
        '--use-angle=d3d11',
        '--use-gl=angle',
        '--enable-gpu-rasterization',
        '--enable-zero-copy',
        '--ignore-gpu-blocklist',
        '--disable-gpu-sandbox'
      ];
  return [...base, ...gpu, ...extra];
}

/** 启动浏览器（调用方负责 close） */
export async function launchBrowser(extraArgs = []) {
  return puppeteer.launch({
    executablePath: findBrowserExecutable(),
    headless: 'new',
    args: browserArgs(extraArgs)
  });
}
