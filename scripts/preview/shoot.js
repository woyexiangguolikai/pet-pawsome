#!/usr/bin/env node
'use strict';

/**
 * 对离线预览做 375×812 截图，并如实记录每页的 scrollWidth 与末行可达性，
 * 用于确认「375px 无横向溢出」与「固定底栏不遮住末行」。这是布局回归，不是小程序运行截图。
 *
 * 环境变量：
 *   PREVIEW_FILTER=13,15   只处理文件名包含任一关键词的页面（报告另存，不覆盖基线）
 *   PREVIEW_WIDTH=390      视口宽度（默认 375）
 *   PREVIEW_SUFFIX=-390    截图文件名后缀，避免覆盖基线图
 *   PREVIEW_REPORT=xxx.json 报告文件名
 */

const fs = require('node:fs');
const path = require('node:path');
const { Browser } = require('../../tools/cdp.js');

const ROOT = path.resolve(__dirname, '..', '..');
const PREVIEW = path.join(ROOT, 'docs', 'preview');
const SHOTS = path.join(ROOT, 'docs', 'screenshots');
const WIDTH = Number(process.env.PREVIEW_WIDTH || 375);
const HEIGHT = Number(process.env.PREVIEW_HEIGHT || 812);
const SUFFIX = process.env.PREVIEW_SUFFIX || '';

const FILTER = (process.env.PREVIEW_FILTER || '')
  .split(',')
  .map((s) => s.trim())
  .filter(Boolean);

/**
 * 测量「滚动到底后，正文最后一行是否还在固定底栏之上」。
 * 只读计算结果，不改页面：底栏与最后一行的矩形都来自真实布局。
 */
const MEASURE = `(() => {
  const bars = Array.from(document.querySelectorAll('body *'))
    .filter((el) => getComputedStyle(el).position === 'fixed')
    .map((el) => el.getBoundingClientRect())
    .filter((r) => r.height > 0 && r.top > window.innerHeight / 2);
  const barTop = bars.length ? Math.min(...bars.map((r) => r.top)) : null;

  window.scrollTo(0, document.documentElement.scrollHeight);
  const body = document.querySelector('.page-body') || document.body;
  const rows = Array.from(body.children).filter((el) => !/holder/.test(el.className || ''));
  const last = rows[rows.length - 1] || body;
  const rect = last.getBoundingClientRect();
  const barsAfter = Array.from(document.querySelectorAll('body *'))
    .filter((el) => getComputedStyle(el).position === 'fixed')
    .map((el) => el.getBoundingClientRect())
    .filter((r) => r.height > 0 && r.top > window.innerHeight / 2);
  const barTopAfter = barsAfter.length ? Math.min(...barsAfter.map((r) => r.top)) : null;

  return {
    fixedBars: bars.length,
    barTop: barTopAfter,
    lastRowClass: String(last.className || last.tagName),
    lastRowBottom: Math.round(rect.bottom),
    lastRowVisible: rect.top < window.innerHeight && rect.bottom > 0,
    clearance: barTopAfter === null ? null : Math.round(barTopAfter - rect.bottom),
    atBottom: Math.round(window.scrollY + window.innerHeight) >= Math.round(document.documentElement.scrollHeight) - 1
  };
})()`;

(async () => {
  let files = fs.readdirSync(PREVIEW).filter((f) => f.endsWith('.html')).sort();
  if (FILTER.length) files = files.filter((f) => FILTER.some((k) => f.includes(k)));
  if (!files.length) throw new Error('没有预览文件，请先运行 node scripts/preview/build.js');

  const browser = await new Browser(9366).start();
  const session = await browser.newSession(WIDTH, HEIGHT, 2);

  const report = [];
  for (const file of files) {
    const url = 'file:///' + path.join(PREVIEW, file).replace(/\\/g, '/').replace(/ /g, '%20');
    await session.goto(url, 320);
    const width = await session.evaluate('return document.documentElement.scrollWidth');
    const height = await session.evaluate('return document.documentElement.scrollHeight');
    const reach = await session.evaluate(`return ${MEASURE}`);
    const shot = path.join(SHOTS, file.replace('.html', `${SUFFIX}.png`));
    await session.screenshot(shot);
    const blocked = reach.clearance !== null && reach.clearance < 0;
    report.push({
      page: file.replace('.html', ''),
      viewport: { width: WIDTH, height: HEIGHT, dpr: 2 },
      scrollWidth: width,
      scrollHeight: height,
      overflow: width > WIDTH,
      fixedBottomBar: reach.barTop !== null,
      lastRow: reach.lastRowClass,
      lastRowBottom: reach.lastRowBottom,
      barTop: reach.barTop,
      clearancePx: reach.clearance,
      scrolledToBottom: reach.atBottom,
      lastRowReachable: reach.lastRowVisible && reach.atBottom && !blocked
    });
  }

  await browser.stop();

  fs.mkdirSync(SHOTS, { recursive: true });
  const name = process.env.PREVIEW_REPORT || (FILTER.length ? 'layout-report-r1.json' : 'layout-report.json');
  fs.writeFileSync(path.join(SHOTS, name), JSON.stringify({ width: WIDTH, height: HEIGHT, dpr: 2, pages: report }, null, 2));

  let bad = 0;
  for (const r of report) {
    const ok = !r.overflow && r.lastRowReachable;
    if (!ok) bad += 1;
    console.log(
      `${ok ? '✓' : '✗'} ${r.page.padEnd(20)} scrollWidth=${r.scrollWidth} height=${r.scrollHeight} ` +
      `barTop=${r.barTop} lastBottom=${r.lastRowBottom} clearance=${r.clearancePx}`
    );
  }
  console.log(`\n[shoot] ${report.length - bad}/${report.length} 页在 ${WIDTH}px 下无横向溢出且末行可达 → docs/screenshots（报告 ${name}）`);
  process.exit(bad ? 1 : 0);
})().catch((err) => {
  console.error(err);
  process.exit(1);
});
