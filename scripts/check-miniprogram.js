#!/usr/bin/env node
'use strict';

/**
 * 小程序静态校验（不依赖微信开发者工具）
 *
 * 覆盖：
 *  1. app.json 页面与 TabBar 完整性（四 Tab、页面文件齐全）
 *  2. 每个页面的 JS 语法、事件处理函数存在性、组件引用存在性
 *  3. 375px 宽度下的横向溢出风险：WXSS / WXML 内联样式中的固定 px 宽度
 *  4. 自定义 TabBar 在每个 tab 页同步选中态
 *
 * 用法：node scripts/check-miniprogram.js
 */

const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const ROOT = path.resolve(__dirname, '..');
const MP = path.join(ROOT, 'miniprogram');
const SCREEN_MIN = 375;
const GUTTER = 20; // 页面左右各 20px

const errors = [];
const warnings = [];
const stats = { pages: 0, files: 0, handlers: 0, cssRules: 0 };

function fail(msg) { errors.push(msg); }
function warn(msg) { warnings.push(msg); }
function readJson(p) {
  try { return JSON.parse(fs.readFileSync(p, 'utf8')); } catch (e) { fail(`${rel(p)} 不是合法 JSON：${e.message}`); return null; }
}
function rel(p) { return path.relative(ROOT, p).replace(/\\/g, '/'); }
function exists(p) { return fs.existsSync(p); }

/* ---------- 1. app.json ---------- */

const appJsonPath = path.join(MP, 'app.json');
if (!exists(appJsonPath)) {
  fail('缺少 miniprogram/app.json');
} else {
  const app = readJson(appJsonPath);
  if (app) {
    const pages = app.pages || [];
    if (!pages.length) fail('app.json 未声明 pages');

    for (const page of pages) {
      stats.pages += 1;
      for (const ext of ['js', 'json', 'wxml', 'wxss']) {
        const f = path.join(MP, `${page}.${ext}`);
        if (!exists(f)) fail(`页面 ${page} 缺少 .${ext}`);
        else stats.files += 1;
      }
    }

    const tabBar = app.tabBar || {};
    const list = tabBar.list || [];
    if (list.length !== 4) fail(`TabBar 必须为 4 个：当前 ${list.length}`);
    const texts = list.map((t) => t.text);
    if (texts.join('/') !== '首页/社区/服务/我的') {
      fail(`TabBar 文案应为 首页/社区/服务/我的，当前 ${texts.join('/')}`);
    }
    for (const item of list) {
      if (!pages.includes(item.pagePath)) fail(`TabBar 页面 ${item.pagePath} 不在 pages 中`);
    }
    if (tabBar.custom !== true) warn('TabBar 未启用 custom，图标将依赖位图资源');

    if (tabBar.custom) {
      for (const ext of ['js', 'json', 'wxml', 'wxss']) {
        if (!exists(path.join(MP, 'custom-tab-bar', `index.${ext}`))) {
          fail(`启用 custom tabBar 但缺少 custom-tab-bar/index.${ext}`);
        }
      }
      for (const item of list) {
        const js = path.join(MP, `${item.pagePath}.js`);
        if (!exists(js)) continue;
        const code = fs.readFileSync(js, 'utf8');
        if (!/getTabBar\s*\(/.test(code)) {
          fail(`${item.pagePath} 未在 onShow 中同步 tabBar 选中态（缺少 getTabBar 调用）`);
        }
      }
    }
  }
}

/* ---------- 2. 页面 JS：语法、事件、组件 ---------- */

function collectJsFiles(dir) {
  const out = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...collectJsFiles(p));
    else if (entry.name.endsWith('.js')) out.push(p);
  }
  return out;
}

const jsFiles = collectJsFiles(MP);
for (const file of jsFiles) {
  const code = fs.readFileSync(file, 'utf8');
  try {
    new vm.Script(code, { filename: file });
  } catch (e) {
    fail(`${rel(file)} 语法错误：${e.message}`);
  }
}

function handlerNames(code) {
  const names = new Set();
  // 方法名(  或 方法名: function / 方法名: (
  for (const m of code.matchAll(/^\s{2,}([A-Za-z_$][\w$]*)\s*\(/gm)) names.add(m[1]);
  for (const m of code.matchAll(/^\s{2,}([A-Za-z_$][\w$]*)\s*:\s*(?:async\s*)?function/gm)) names.add(m[1]);
  for (const m of code.matchAll(/^\s{2,}([A-Za-z_$][\w$]*)\s*:\s*(?:async\s*)?\(/gm)) names.add(m[1]);
  return names;
}

const pagesDir = path.join(MP, 'pages');
for (const pageDir of fs.existsSync(pagesDir) ? fs.readdirSync(pagesDir) : []) {
  const wxml = path.join(pagesDir, pageDir, 'index.wxml');
  const js = path.join(pagesDir, pageDir, 'index.js');
  if (!exists(wxml) || !exists(js)) continue;

  const markup = fs.readFileSync(wxml, 'utf8');
  const code = fs.readFileSync(js, 'utf8');
  const handlers = handlerNames(code);

  // 事件绑定：bindtap / catchtap / bind:back / bindchooseavatar / bindinput ...
  const bindRe = /\b(?:bind|catch):?([a-zA-Z]+)\s*=\s*"([^"{}]+)"/g;
  for (const m of markup.matchAll(bindRe)) {
    const fn = m[2].trim();
    stats.handlers += 1;
    if (!handlers.has(fn)) {
      fail(`${rel(wxml)} 绑定的事件 ${fn} 在 ${rel(js)} 中不存在`);
    }
  }

  // 组件引用
  const json = path.join(pagesDir, pageDir, 'index.json');
  if (exists(json)) {
    const cfg = readJson(json) || {};
    for (const [name, target] of Object.entries(cfg.usingComponents || {})) {
      const p = target.startsWith('/') ? path.join(MP, `${target}.js`) : path.join(path.dirname(json), `${target}.js`);
      if (!exists(p)) fail(`${rel(json)} 引用的组件 ${name} 不存在：${target}`);
    }
  }
}

/* ---------- 3. 横向溢出检查 ---------- */

const MAX_FIXED = SCREEN_MIN - GUTTER * 2; // 335px

function collectByExt(dir, ext) {
  const out = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...collectByExt(p, ext));
    else if (entry.name.endsWith(ext)) out.push(p);
  }
  return out;
}

for (const file of collectByExt(MP, '.wxss')) {
  const css = fs.readFileSync(file, 'utf8');
  const lines = css.split('\n');
  lines.forEach((line, i) => {
    if (/^\s*(\/\/|\/\*|\*)/.test(line)) return;
    stats.cssRules += 1;
    for (const m of line.matchAll(/(?:^|[^-\w])width\s*:\s*(\d+(?:\.\d+)?)px\b/g)) {
      const v = Number(m[1]);
      if (v > MAX_FIXED) {
        fail(`${rel(file)}:${i + 1} 固定宽度 ${v}px 超出 375px 可用宽度（${MAX_FIXED}px），可能横向溢出`);
      }
    }
    for (const m of line.matchAll(/(?:^|[^-\w])(?:min-width|max-width)\s*:\s*(\d+(?:\.\d+)?)px\b/g)) {
      const v = Number(m[1]);
      if (v > SCREEN_MIN) {
        fail(`${rel(file)}:${i + 1} ${v}px 的宽度约束大于屏宽 375px`);
      }
    }
    // rpx 是相对单位，超过 750rpx（= 屏宽）必然溢出
    for (const m of line.matchAll(/(?:^|[^-\w])width\s*:\s*(\d+(?:\.\d+)?)rpx\b/g)) {
      const v = Number(m[1]);
      if (v > 750) {
        fail(`${rel(file)}:${i + 1} 宽度 ${v}rpx 超过屏宽（750rpx）`);
      } else if (v > 670) {
        warn(`${rel(file)}:${i + 1} 宽度 ${v}rpx 接近屏宽，需确认不在带外边距的容器内`);
      }
    }
  });
}

for (const file of collectByExt(MP, '.wxml')) {
  const wxml = fs.readFileSync(file, 'utf8');
  const lines = wxml.split('\n');
  lines.forEach((line, i) => {
    for (const m of line.matchAll(/style\s*=\s*"[^"]*?(?:^|;|\s)width\s*:\s*(\d+(?:\.\d+)?)px/g)) {
      const v = Number(m[1]);
      if (v > MAX_FIXED) {
        fail(`${rel(file)}:${i + 1} 内联宽度 ${v}px 超出可用宽度 ${MAX_FIXED}px`);
      }
    }
  });
}

/* ---------- 4. 其它约定 ---------- */

for (const file of collectByExt(MP, '.js')) {
  const code = fs.readFileSync(file, 'utf8');
  if (/appid\s*[:=]\s*['"]wx[0-9a-f]{16}['"]/i.test(code)) {
    warn(`${rel(file)} 出现疑似真实 appid，请改用环境配置`);
  }
  if (/secret\s*[:=]\s*['"][0-9a-f]{32}['"]/i.test(code)) {
    fail(`${rel(file)} 疑似写入 appsecret，凭据不能进代码库`);
  }
}

const projectConfig = path.join(MP, 'project.config.json');
if (exists(projectConfig)) {
  const cfg = readJson(projectConfig) || {};
  if (cfg.appid && cfg.appid !== 'touristappid' && !/^wx[0-9a-f]{16}$/i.test(cfg.appid)) {
    warn(`project.config.json 的 appid 既不是 touristappid 也不是合法 appid：${cfg.appid}`);
  }
  if (cfg.setting && cfg.setting.urlCheck !== false) {
    warn('project.config.json 未关闭 urlCheck，本地 http 服务会被拦截');
  }
} else {
  warn('缺少 miniprogram/project.config.json，开发者工具无法直接导入');
}

/* ---------- 输出 ---------- */

const summary = [
  `页面 ${stats.pages} 个`,
  `文件 ${stats.files} 个`,
  `事件绑定 ${stats.handlers} 处`,
  `样式行 ${stats.cssRules} 行`
].join(' · ');

console.log(`[check] ${summary}`);

if (warnings.length) {
  console.log(`\n[check] 警告 ${warnings.length} 条：`);
  warnings.forEach((w) => console.log(`  ! ${w}`));
}

if (errors.length) {
  console.log(`\n[check] 失败 ${errors.length} 条：`);
  errors.forEach((e) => console.log(`  ✗ ${e}`));
  process.exit(1);
}

console.log('[check] 通过：结构、事件绑定、宽度约束均符合预期');
