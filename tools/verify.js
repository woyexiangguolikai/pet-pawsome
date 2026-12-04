/* 场景化验收执行器
 * 用法：node tools/verify.js T00 T01 ...   或   node tools/verify.js all
 * 每条场景真实打开页面、真实点击、真实截图，并输出结构化结果。
 */
const path = require('path');
const fs = require('fs');
const { Browser, sleep } = require('./cdp');

const ROOT = path.resolve(__dirname, '..');
const PAGE = n => 'file:///' + path.join(ROOT, 'output/prototype', n || 'index.html').replace(/\\/g, '/').replace(/ /g, '%20');
const BASE = PAGE('index.html');
const SHOTS = path.join(ROOT, 'output/prototype/shots');
const SCN = require('./scenarios');

const args = process.argv.slice(2);
const pick = args.length ? args : ['all'];

function wanted(id) {
  return pick.includes('all') || pick.some(p => id === p || id.startsWith(p + '-'));
}

(async () => {
  const scenarios = SCN.filter(s => wanted(s.id));
  const browser = await new Browser(9351).start();
  const report = [];

  for (const sc of scenarios) {
    const width = sc.view || 390;
    const base = PAGE(sc.page);
    const session = await browser.newSession(width, sc.height || 844, 2);
    const log = [];
    const fails = [];
    let shotCount = 0;

    const shot = async name => {
      const file = path.join(SHOTS, name + '.png');
      await session.screenshot(file);
      shotCount++;
      log.push({ step: '截图', file: 'shots/' + name + '.png' });
      return file;
    };

    try {
      await session.goto(base + '#' + sc.route, 160);
      await session.evaluate('location.hash="' + sc.route + '"; return true');
      await sleep(520);
      if (sc.setup) {
        for (const s of sc.setup) {
          if (s[0] === 'eval') await session.evaluate(s[1]);
          if (s[0] === 'click') await session.click(s[1]);
          if (s[0] === 'sleep') await sleep(s[1]);
        }
        // setup 可能改写登录态导致初始导航被重定向，重新落到目标路由（同 hash 时强制重绘）
        const h = JSON.stringify('#' + sc.route);
        if (sc.page) await session.evaluate(`if (location.hash !== ${h}) location.hash = ${h}; return true`);
        else await session.evaluate(`if (location.hash === ${h}) App.render(); else location.hash = ${h}; return true`);
        await sleep(480);
      }

      for (const st of sc.steps || []) {
        const [kind, a, b] = st;
        if (kind === 'click') { await session.click(a); log.push({ step: '点击', target: a }); }
        else if (kind === 'type') { await session.type(a, b); log.push({ step: '输入', target: a, value: b }); }
        else if (kind === 'shot') { await shot(a); }
        else if (kind === 'wait') { await sleep(a); }
        else if (kind === 'eval') { const v = await session.evaluate(a); log.push({ step: '脚本', expr: a.slice(0, 60), result: v }); if (b && v !== b) fails.push('脚本返回 ' + JSON.stringify(v) + ' ≠ ' + JSON.stringify(b)); }
        else if (kind === 'hash') { await session.goto(base + '#' + a, 420); log.push({ step: '导航', to: a }); }
        else if (kind === 'scroll') { await session.evaluate(`document.querySelector(${JSON.stringify(a)}).scrollIntoView({block:'center'}); return true`); await sleep(260); }
        else if (kind === 'text') {
          const v = await session.text(a);
          log.push({ step: '读数', target: a, value: v });
          if (b != null && v !== b) fails.push(`${a} 文本为「${v}」，期望「${b}」`);
        }
        else if (kind === 'has') {
          const v = await session.text(a);
          log.push({ step: '读数', target: a, value: v });
          if (!v || (b && !v.includes(b))) fails.push(`${a} 未包含「${b}」，实际「${v}」`);
        }
        else if (kind === 'exists') {
          const v = await session.evaluate(`return !!document.querySelector(${JSON.stringify(a)})`);
          log.push({ step: '存在性', target: a, value: v });
          if (!v) fails.push('缺少元素 ' + a);
        }
        else if (kind === 'absent') {
          const v = await session.evaluate(`return !document.querySelector(${JSON.stringify(a)})`);
          log.push({ step: '不存在', target: a, value: v });
          if (!v) fails.push('不应出现 ' + a);
        }
        else if (kind === 'count') {
          const v = await session.evaluate(`return document.querySelectorAll(${JSON.stringify(a)}).length`);
          log.push({ step: '计数', target: a, value: v });
          if (b != null && v !== b) fails.push(`${a} 数量 ${v} ≠ ${b}`);
        }
        else if (kind === 'check') {
          const expr = a.trim().startsWith('return ') ? a : 'return (' + a + ')';
          const v = await session.evaluate(expr);
          log.push({ step: '断言', expr: a.slice(0, 70), result: v });
          if (v !== true) fails.push('断言失败：' + a.slice(0, 90));
        }
      }
    } catch (e) {
      fails.push('执行异常：' + e.message);
      try { await shot(sc.id + '-error'); } catch (_) {}
    }

    if (session.errors.length) fails.push('控制台错误：' + session.errors.slice(0, 3).join(' | '));

    report.push({
      id: sc.id, title: sc.title, view: width, route: sc.route,
      pass: fails.length === 0, fails, shots: shotCount, log
    });
    console.log(`${fails.length ? '✗' : '✓'} ${sc.id} ${sc.title}${fails.length ? ' — ' + fails.join('；') : ''}`);
    await session.close();
  }

  await browser.stop();
  fs.mkdirSync(path.join(ROOT, 'tools/.out'), { recursive: true });
  fs.writeFileSync(path.join(ROOT, 'tools/.out/report.json'), JSON.stringify(report, null, 2));
  const passed = report.filter(r => r.pass).length;
  console.log(`\n${passed}/${report.length} 通过`);
  process.exit(passed === report.length ? 0 : 1);
})().catch(e => { console.error('FATAL', e); process.exit(2); });
