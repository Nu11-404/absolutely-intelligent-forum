/**
 * scripts/check-frontend.mjs
 * 前端静态一致性检查：node scripts/check-frontend.mjs
 *
 * 1) 所有相对 import 路径必须真实存在
 * 2) 所有具名 import 必须在目标模块中有对应的 export
 * 3) JS 中使用到的 CSS 类名必须在 4 个 CSS 文件里有定义
 * 4) index.html 必须挂载契约要求的 4 个 CSS 与 js/app.js
 */
import { readFile, readdir } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(fileURLToPath(new URL('..', import.meta.url)));
const JS_DIR = path.join(ROOT, 'public', 'js');
const CSS_DIR = path.join(ROOT, 'public', 'css');

const errors = [];
const warnings = [];

async function walk(dir) {
  const out = [];
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...(await walk(full)));
    else if (entry.name.endsWith('.js')) out.push(full);
  }
  return out;
}

/* ---------------- 1. 收集 export ---------------- */
function collectExports(source) {
  const names = new Set();
  const re = /export\s+(?:async\s+)?(?:function|const|let|var|class)\s+([A-Za-z0-9_$]+)/g;
  let m;
  while ((m = re.exec(source))) names.add(m[1]);
  const reList = /export\s*\{([^}]+)\}/g;
  while ((m = reList.exec(source))) {
    for (const part of m[1].split(',')) {
      const pieces = part.trim().split(/\s+as\s+/);
      if (pieces.length) names.add((pieces[1] || pieces[0]).trim());
    }
  }
  if (/export\s+default/.test(source)) names.add('default');
  return names;
}

/* ---------------- 2. 收集 import ---------------- */
function collectImports(source) {
  const list = [];
  const reNamed = /import\s+([\s\S]*?)\s+from\s+['"]([^'"]+)['"]/g;
  let m;
  while ((m = reNamed.exec(source))) {
    const clause = m[1].trim();
    const spec = m[2];
    if (!spec.startsWith('.')) continue;
    const named = [];
    const braces = clause.match(/\{([\s\S]*)\}/);
    if (braces) {
      for (const part of braces[1].split(',')) {
        const name = part.trim().split(/\s+as\s+/)[0].trim();
        if (name) named.push(name);
      }
    }
    const defaultMatch = clause.match(/^([A-Za-z0-9_$]+)\s*(?:,|$)/);
    list.push({ spec, named, hasDefault: Boolean(defaultMatch) });
  }
  return list;
}

/* ---------------- 3. 收集 CSS 类名 ---------------- */
function collectCssClasses(source) {
  const names = new Set();
  const re = /\.(-?[A-Za-z_][A-Za-z0-9_-]*)/g;
  let m;
  while ((m = re.exec(source))) names.add(m[1]);
  return names;
}

const jsFiles = await walk(JS_DIR);
const files = new Map();
for (const file of jsFiles) files.set(file, await readFile(file, 'utf-8'));

const exportMap = new Map();
for (const [file, source] of files) exportMap.set(file, collectExports(source));

/* ---------------- 依赖校验 ---------------- */
for (const [file, source] of files) {
  const rel = path.relative(ROOT, file).replace(/\\/g, '/');
  for (const imp of collectImports(source)) {
    const cleanSpec = imp.spec.split('?')[0].split('#')[0];
    const target = path.resolve(path.dirname(file), cleanSpec);
    if (!files.has(target)) {
      errors.push(`${rel}: import 路径不存在 → ${imp.spec}`);
      continue;
    }
    const exported = exportMap.get(target);
    if (imp.hasDefault && !exported.has('default')) {
      errors.push(`${rel}: 目标模块没有 default 导出 → ${imp.spec}`);
    }
    for (const name of imp.named) {
      if (!exported.has(name)) {
        errors.push(`${rel}: 目标模块未导出 ${name} → ${imp.spec}`);
      }
    }
  }
}

/* ---------------- CSS 类名校验 ---------------- */
const cssClasses = new Set();
for (const file of await readdir(CSS_DIR)) {
  if (!file.endsWith('.css')) continue;
  const source = await readFile(path.join(CSS_DIR, file), 'utf-8');
  for (const name of collectCssClasses(source)) cssClasses.add(name);
}

const usedClasses = new Map();
function noteUsage(name, rel) {
  if (!usedClasses.has(name)) usedClasses.set(name, new Set());
  usedClasses.get(name).add(rel);
}

const classPatterns = [
  /class\s*=\s*["'`]([^"'`]*)["'`]/g,
  /class\s*:\s*["'`]([^"'`]*)["'`]/g,
  /classList\.(?:add|remove|toggle)\(([^)]*)\)/g,
  /className\s*=\s*["'`]([^"'`]*)["'`]/g
];

for (const [file, source] of files) {
  const rel = path.relative(ROOT, file).replace(/\\/g, '/');
  for (const pattern of classPatterns) {
    pattern.lastIndex = 0;
    let m;
    while ((m = pattern.exec(source))) {
      const raw = m[1];
      for (const token of raw.match(/[A-Za-z][A-Za-z0-9_-]*/g) || []) {
        if (/^(class|className|is|true|false)$/.test(token)) continue;
        noteUsage(token, rel);
      }
    }
  }
}

// 忽略动态拼接与纯状态类
const IGNORED = new Set(['class', 'className', 'svg', 'html', 'text', 'value', 'hidden']);
const missingClasses = [];
for (const [name, usedIn] of usedClasses) {
  if (cssClasses.has(name) || IGNORED.has(name)) continue;
  if (name.length <= 1) continue;
  missingClasses.push({ name, usedIn: [...usedIn].slice(0, 3) });
}
for (const item of missingClasses) {
  warnings.push(`CSS 缺少类名定义 .${item.name}（使用于 ${item.usedIn.join(', ')}）`);
}

/* ---------------- index.html 校验 ---------------- */
const html = await readFile(path.join(ROOT, 'public', 'index.html'), 'utf-8');
const requiredIds = ['view-root', 'sidebar-left', 'sidebar-right', 'topbar', 'modal-root', 'toast-root'];
for (const id of requiredIds) {
  if (!html.includes(`id="${id}"`)) errors.push(`index.html 缺少必需节点 #${id}`);
}
for (const css of ['variables.css', 'layout.css', 'components.css', 'animations.css']) {
  if (!html.includes(css)) errors.push(`index.html 未引入 ${css}`);
}
if (!html.includes('js/app.js')) errors.push('index.html 未引入 js/app.js');

/* ---------------- 输出 ---------------- */
console.log(`检查 ${jsFiles.length} 个 JS 模块、${cssClasses.size} 个 CSS 类名`);
if (errors.length === 0) console.log('✓ 模块依赖与 index.html 结构检查通过');
else {
  console.log(`✗ 发现 ${errors.length} 个错误:`);
  for (const e of errors) console.log('   - ' + e);
}
if (warnings.length > 0) {
  console.log(`\n! ${warnings.length} 条提示:`);
  for (const w of warnings.slice(0, 40)) console.log('   ' + w);
  if (warnings.length > 40) console.log(`   …还有 ${warnings.length - 40} 条`);
}
if (errors.length > 0) process.exitCode = 1;
