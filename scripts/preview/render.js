#!/usr/bin/env node
'use strict';

/**
 * 离线布局预览（非小程序运行结果）
 *
 * 作用：把 WXML/WXSS 按 375px 视口转译成 HTML，用于在没有可用 AppID、
 * 无法启动开发者工具模拟器时，检查四 Tab 与各页面的排版、留白与横向溢出。
 *
 * 不做的事：不模拟小程序生命周期、不执行页面 JS、不替代真机与模拟器验收。
 * 生成的 HTML 只用于截图比对，不能当作运行时证据。
 *
 * 用法：node scripts/preview/render.js
 */

const fs = require('node:fs');
const path = require('node:path');

const MP = path.resolve(__dirname, '..', '..', 'miniprogram');
const OUT = path.resolve(__dirname, '..', '..', 'docs', 'preview');

/* ---------------- WXML 解析 ---------------- */

function read(file) {
  return fs.readFileSync(file, 'utf8');
}

function parseWxml(source) {
  const src = source.replace(/<!--[\s\S]*?-->/g, '');
  const root = { tag: '#root', attrs: {}, children: [] };
  const stack = [root];
  const re = /<\/([a-zA-Z][\w-]*)\s*>|<([a-zA-Z][\w-]*)((?:"[^"]*"|[^>"])*?)(\/?)>/g;
  let last = 0;
  let m;

  while ((m = re.exec(src))) {
    if (m.index > last) {
      const text = src.slice(last, m.index);
      if (text.trim()) stack[stack.length - 1].children.push({ type: 'text', text });
    }
    last = re.lastIndex;

    if (m[1]) {
      const tag = m[1];
      for (let i = stack.length - 1; i > 0; i -= 1) {
        if (stack[i].tag === tag) {
          stack.length = i;
          break;
        }
      }
      continue;
    }

    const tag = m[2];
    const attrs = parseAttrs(m[3] || '');
    const selfClose = m[4] === '/' || tag === 'input' || tag === 'image';
    const node = { tag, attrs, children: [] };
    stack[stack.length - 1].children.push(node);
    if (!selfClose) stack.push(node);
  }
  return root;
}

function parseAttrs(raw) {
  const attrs = {};
  const re = /([\w:.-]+)(?:\s*=\s*"([^"]*)")?/g;
  let m;
  while ((m = re.exec(raw))) {
    if (!m[1]) continue;
    attrs[m[1]] = m[2] === undefined ? true : m[2];
  }
  return attrs;
}

/* ---------------- 表达式 ---------------- */

function unwrap(value) {
  const s = String(value).trim();
  const m = /^\{\{([\s\S]*)\}\}$/.exec(s);
  return m ? m[1] : null;
}

function evalExpr(expr, scope) {
  const body = String(expr).trim();
  try {
    // eslint-disable-next-line no-new-func
    const fn = new Function('$scope', `with ($scope) { return (${body}); }`);
    return fn(scope);
  } catch (err) {
    return undefined;
  }
}

function valueOf(raw, scope) {
  if (raw === true) return true;
  const expr = unwrap(raw);
  if (expr !== null) return evalExpr(expr, scope);
  return raw;
}

function interp(text, scope) {
  return String(text).replace(/\{\{([\s\S]*?)\}\}/g, (_, expr) => {
    const v = evalExpr(expr, scope);
    return v === undefined || v === null ? '' : String(v);
  });
}

/* ---------------- 渲染 ---------------- */

const TAG_MAP = {
  view: 'div',
  text: 'span',
  block: null,
  image: 'img',
  button: 'button',
  input: 'input',
  textarea: 'textarea',
  'scroll-view': 'div',
  slot: null
};

const COMPONENTS = ['nav-bar'];

/**
 * 自定义组件的 slot 上下文栈。组件模板里的 <slot> 渲染的是调用方（页面）
 * 传入的子节点，作用域属于页面，所以这里成对 push / pop 各层的子节点与作用域。
 */
const SLOT_STACK = [];

function renderNodes(nodes, scope) {
  let html = '';
  let chain = null;

  for (const node of nodes) {
    if (node.type === 'text') {
      html += interp(node.text, scope);
      continue;
    }

    const a = node.attrs;

    if ('wx:if' in a) {
      chain = Boolean(valueOf(a['wx:if'], scope));
      if (!chain) continue;
    } else if ('wx:elif' in a) {
      if (chain) continue;
      chain = Boolean(valueOf(a['wx:elif'], scope));
      if (!chain) continue;
    } else if ('wx:else' in a) {
      const skip = chain === true;
      chain = null;
      if (skip) continue;
    }

    if ('wx:for' in a) {
      const list = valueOf(a['wx:for'], scope) || [];
      const itemKey = a['wx:for-item'] || 'item';
      const indexKey = a['wx:for-index'] || 'index';
      list.forEach((item, i) => {
        const child = { ...scope, [itemKey]: item, [indexKey]: i };
        html += renderNode(node, child);
      });
      continue;
    }

    html += renderNode(node, scope);
  }

  return html;
}

function renderNode(node, scope) {
  const tag = node.tag;
  const attrs = node.attrs;

  if (tag === 'block') return renderNodes(node.children, scope);
  if (tag === 'slot') {
    const ctx = SLOT_STACK[SLOT_STACK.length - 1];
    return ctx ? renderNodes(ctx.nodes, ctx.scope) : '';
  }

  if (COMPONENTS.includes(tag)) {
    const compDir = path.join(MP, 'components', tag);
    const tree = parseWxml(read(path.join(compDir, 'index.wxml')));
    const props = { ...scope };
    for (const [k, v] of Object.entries(attrs)) {
      if (k.startsWith('wx:') || k.startsWith('bind') || k.startsWith('catch')) continue;
      props[camel(k)] = valueOf(v, scope);
    }
    SLOT_STACK.push({ nodes: node.children || [], scope });
    try {
      return renderNodes(tree.children, props);
    } finally {
      SLOT_STACK.pop();
    }
  }

  const htmlTag = TAG_MAP[tag] === undefined ? 'div' : TAG_MAP[tag];

  const cls = attrs.class ? interp(attrs.class, scope).trim() : '';
  const style = attrs.style ? toPx(interp(attrs.style, scope)) : '';
  const parts = [];
  if (cls) parts.push(`class="${cls}"`);
  if (style) parts.push(`style="${style.replace(/"/g, '')}"`);

  if (tag === 'image') {
    const src = attrs.src ? interp(attrs.src, scope) : '';
    parts.push(`src="${src}"`);
    parts.push('style="object-fit:cover;' + (style ? style.replace(/"/g, '') : '') + '"');
    return `<img ${dedupe(parts)}>`;
  }

  if (tag === 'input' || tag === 'textarea') {
    const value = attrs.value ? interp(attrs.value, scope) : '';
    const ph = attrs.placeholder ? interp(attrs.placeholder, scope) : '';
    if (tag === 'input') {
      return `<input ${dedupe(parts)} value="${value}" placeholder="${ph}">`;
    }
    return `<textarea ${dedupe(parts)} placeholder="${ph}">${value}</textarea>`;
  }

  const inner = renderNodes(node.children, scope);

  if (tag === 'button') {
    const disabled = 'disabled' in attrs && Boolean(valueOf(attrs.disabled, scope));
    if (disabled) parts.push('disabled');
  }

  return `<${htmlTag} ${dedupe(parts)}>${inner}</${htmlTag}>`;
}

function dedupe(parts) {
  const seen = new Set();
  const out = [];
  for (const p of parts) {
    const key = p.split('=')[0];
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(p);
  }
  return out.join(' ');
}

function camel(name) {
  return name.replace(/-([a-z])/g, (_, c) => c.toUpperCase());
}

/* ---------------- 样式 ---------------- */

function toPx(css) {
  return String(css)
    .replace(/(-?\d*\.?\d+)rpx/g, (_, v) => `${(Number(v) / 2).toFixed(2)}px`)
    .replace(/env\(safe-area-inset-(top|bottom|left|right)\)/g, '0px');
}

function loadCss(files) {
  return files
    .filter((f) => fs.existsSync(f))
    .map((f) => toPx(read(f)))
    .join('\n')
    // WXSS 的 page 选择器在 HTML 里对应 body；前面可能是注释或上一条规则
    .replace(/(^|[^\w-])page\s*\{/g, (m, pre) => `${pre}body{`);
}

const BASE_CSS = `
html, body { margin: 0; padding: 0; width: 375px; background: #FDF6EC; }
div, span, img, button, input, textarea { box-sizing: border-box; }
body { overflow-x: hidden; }
img { display: block; }
button { border: none; background: none; font: inherit; color: inherit; padding: 0; text-align: inherit; }
input, textarea { border: none; outline: none; font: inherit; background: transparent; }
`;

/* ---------------- 组装 ---------------- */

function buildPage({ pagePath, data, tabIndex }) {
  const dir = path.join(MP, 'pages', pagePath);
  const title = pagePath;
  const tree = parseWxml(read(path.join(dir, 'index.wxml')));
  const body = renderNodes(tree.children, data);

  const css = loadCss([
    path.join(MP, 'app.wxss'),
    path.join(MP, 'components/nav-bar/index.wxss'),
    path.join(MP, 'custom-tab-bar/index.wxss'),
    path.join(dir, 'index.wxss')
  ]);

  let tabbar = '';
  if (tabIndex !== undefined && tabIndex !== null) {
    const tbTree = parseWxml(read(path.join(MP, 'custom-tab-bar/index.wxml')));
    tabbar = renderNodes(tbTree.children, {
      selected: tabIndex,
      safeBottom: 0,
      list: [
        { pagePath: 'pages/home/index', text: '首页', icon: 'home' },
        { pagePath: 'pages/community/index', text: '社区', icon: 'comm' },
        { pagePath: 'pages/services/index', text: '服务', icon: 'serv' },
        { pagePath: 'pages/me/index', text: '我的', icon: 'me' }
      ]
    });
  }

  return `<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<title>${pagePath} · 离线布局预览</title>
<style>${BASE_CSS}${css}</style>
</head>
<body>
${body}
${tabbar}
</body>
</html>`;
}

module.exports = { buildPage, parseWxml, renderNodes };
