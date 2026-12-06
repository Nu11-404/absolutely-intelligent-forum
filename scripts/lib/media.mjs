/**
 * scripts/lib/media.mjs
 * 媒体压缩工具（本地开发用，依赖本机 ffmpeg）。
 *
 * 为什么只在本地：Cloudflare Workers 运行时无法执行外部二进制，
 * 线上没有 ffmpeg。线上靠**浏览器端 Canvas 压缩**（public/js/utils/media.js）
 * 与上传体积上限兜底；本地开发时用 ffmpeg 把上传的视频/大图压一遍，
 * 既省磁盘也贴近「上传即压缩」的真实体验。
 *
 * 所有函数失败时**静默返回原数据**，压缩永远不能阻断上传。
 */
import { execFile } from 'node:child_process';
import { mkdtemp, rm, readFile, writeFile, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

let ffmpegPath = null;

/** 探测 ffmpeg 是否可用（只探一次） */
export async function hasFfmpeg() {
  if (ffmpegPath !== null) return Boolean(ffmpegPath);
  ffmpegPath = await new Promise((resolve) => {
    execFile('ffmpeg', ['-version'], { timeout: 8000 }, (error) => resolve(error ? '' : 'ffmpeg'));
  });
  return Boolean(ffmpegPath);
}

/** 在临时目录里跑一次 ffmpeg（返回退出码与 stderr 尾部） */
function runFfmpeg(args, timeoutMs = 120000) {
  return new Promise((resolve) => {
    execFile('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y', ...args], { timeout: timeoutMs, maxBuffer: 8 * 1024 * 1024 }, (error, stdout, stderr) => {
      resolve({ ok: !error, stderr: String(stderr || '').slice(-400) });
    });
  });
}

/**
 * 压缩视频：统一转 H.264 mp4，长边 ≤720，CRF 30。
 * @param {Buffer} buffer 原始视频
 * @param {{ maxHeight?: number, crf?: number }} [options]
 * @returns {Promise<{ buffer: Buffer, compressed: boolean, note: string }>}
 */
export async function compressVideo(buffer, options = {}) {
  const result = { buffer, compressed: false, note: 'skipped' };
  if (!(await hasFfmpeg())) { result.note = 'ffmpeg 不可用'; return result; }
  const { maxHeight = 720, crf = 30 } = options;
  const dir = await mkdtemp(path.join(tmpdir(), 'aimedia-'));
  const input = path.join(dir, 'in.bin');
  const output = path.join(dir, 'out.mp4');
  try {
    await writeFile(input, buffer);
    const args = [
      '-i', input,
      '-vf', `scale=-2:'min(${maxHeight},ih)'`,
      '-c:v', 'libx264', '-preset', 'veryfast', '-crf', String(crf),
      '-profile:v', 'main', '-pix_fmt', 'yuv420p',
      '-c:a', 'aac', '-b:a', '96k',
      '-movflags', '+faststart',
      output
    ];
    const run = await runFfmpeg(args);
    if (!run.ok) { result.note = 'ffmpeg 失败: ' + run.stderr; return result; }
    const out = await readFile(output);
    if (!out.length || out.length >= buffer.length) { result.note = '压缩后无收益'; return result; }
    result.buffer = out;
    result.compressed = true;
    result.note = `${(buffer.length / 1048576).toFixed(1)}MB → ${(out.length / 1048576).toFixed(1)}MB`;
    return result;
  } catch (error) {
    result.note = '压缩异常: ' + error.message;
    return result;
  } finally {
    await rm(dir, { recursive: true, force: true }).catch(() => {});
  }
}

/**
 * 压缩图片：超过 400KB 才处理，长边 ≤1920，输出 JPEG 质量 82。
 * @param {Buffer} buffer 原始图片
 * @param {{ maxSize?: number, minBytes?: number, quality?: number }} [options]
 */
export async function compressImage(buffer, options = {}) {
  const result = { buffer, compressed: false, note: 'skipped' };
  const { maxSize = 1920, minBytes = 400 * 1024, quality = 82 } = options;
  if (buffer.length <= minBytes) { result.note = '体积已够小'; return result; }
  if (!(await hasFfmpeg())) { result.note = 'ffmpeg 不可用'; return result; }
  const dir = await mkdtemp(path.join(tmpdir(), 'aimedia-'));
  const input = path.join(dir, 'in.bin');
  const output = path.join(dir, 'out.jpg');
  try {
    await writeFile(input, buffer);
    const args = [
      '-i', input,
      '-vf', `scale='min(${maxSize},iw)':-2`,
      '-q:v', String(Math.max(2, Math.round((100 - quality) / 3))),
      output
    ];
    const run = await runFfmpeg(args, 60000);
    if (!run.ok) { result.note = 'ffmpeg 失败: ' + run.stderr; return result; }
    const out = await readFile(output);
    if (!out.length || out.length >= buffer.length) { result.note = '压缩后无收益'; return result; }
    result.buffer = out;
    result.compressed = true;
    result.mime = 'image/jpeg';
    result.note = `${Math.round(buffer.length / 1024)}KB → ${Math.round(out.length / 1024)}KB`;
    return result;
  } catch (error) {
    result.note = '压缩异常: ' + error.message;
    return result;
  } finally {
    await rm(dir, { recursive: true, force: true }).catch(() => {});
  }
}

/** 读取视频时长（秒）；ffprobe 不可用时返回 null */
export function probeVideoDuration(buffer) {
  return new Promise(async (resolve) => {
    const dir = await mkdtemp(path.join(tmpdir(), 'aimedia-'));
    const input = path.join(dir, 'in.bin');
    try {
      await writeFile(input, buffer);
      execFile('ffprobe', ['-v', 'error', '-show_entries', 'format=duration', '-of', 'default=nw=1:nk=1', input], { timeout: 20000 }, (error, stdout) => {
        rm(dir, { recursive: true, force: true }).catch(() => {});
        if (error) return resolve(null);
        const value = Number(String(stdout).trim());
        resolve(Number.isFinite(value) ? value : null);
      });
    } catch {
      await rm(dir, { recursive: true, force: true }).catch(() => {});
      resolve(null);
    }
  });
}
