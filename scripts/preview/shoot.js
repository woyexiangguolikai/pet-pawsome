#!/usr/bin/env node
'use strict';

/**
 * 对离线预览做 375×812 截图，并如实记录每页的 scrollWidth，
 * 用于确认「375px 无横向溢出」。这是布局回归，不是小程序运行截图。
 */

const fs = require('node:fs');
const path = require('node:path');
const { Browser } = require('../../tools/cdp.js');

const ROOT = path.resolve(__dirname, '..', '..');
const PREVIEW = path.join(ROOT, 'docs', 'preview');
const SHOTS = path.join(ROOT, 'docs', 'screenshots');
const WIDTH = 375;
const HEIGHT = 812;

(async () => {
  const files = fs.readdirSync(PREVIEW).filter((f) => f.endsWith('.html')).sort();
  if (!files.length) throw new Error('没有预览文件，请先运行 node scripts/preview/build.js');

  const browser = await new Browser(9366).start();
  const session = await browser.newSession(WIDTH, HEIGHT, 2);

  const report = [];
  for (const file of files) {
    const url = 'file:///' + path.join(PREVIEW, file).replace(/\\/g, '/').replace(/ /g, '%20');
    await session.goto(url, 320);
    const width = await session.evaluate('return document.documentElement.scrollWidth');
    const height = await session.evaluate('return document.documentElement.scrollHeight');
    const shot = path.join(SHOTS, file.replace('.html', '.png'));
    await session.screenshot(shot);
    report.push({ page: file.replace('.html', ''), scrollWidth: width, scrollHeight: height, overflow: width > WIDTH });
  }

  await browser.newSession ? null : null;
  await browser.stop();

  fs.mkdirSync(SHOTS, { recursive: true });
  fs.writeFileSync(path.join(SHOTS, 'layout-report.json'), JSON.stringify({ width: WIDTH, pages: report }, null, 2));

  let bad = 0;
  for (const r of report) {
    const flag = r.overflow ? '✗ 溢出' : '✓';
    if (r.overflow) bad += 1;
    console.log(`${flag} ${r.page.padEnd(22)} scrollWidth=${r.scrollWidth} height=${r.scrollHeight}`);
  }
  console.log(`\n[shoot] ${report.length - bad}/${report.length} 页在 ${WIDTH}px 下无横向溢出，截图 → docs/screenshots`);
  process.exit(bad ? 1 : 0);
})().catch((err) => {
  console.error(err);
  process.exit(1);
});
