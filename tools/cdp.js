// 极简 CDP 驱动：用 Edge headless + Node 内置 WebSocket 完成导航、点击、断言、截图
// 不依赖 playwright/puppeteer，保证在离线或受限环境也能跑通验证。
const { spawn } = require('child_process');
const http = require('http');
const fs = require('fs');
const path = require('path');
const os = require('os');

const EDGE = 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe';

function httpJson(method, port, urlPath) {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port, path: urlPath, method }, res => {
      let b = '';
      res.on('data', c => (b += c));
      res.on('end', () => {
        try { resolve(JSON.parse(b)); } catch (e) { reject(new Error('bad json: ' + b.slice(0, 200))); }
      });
    });
    req.on('error', reject);
    req.end();
  });
}

const sleep = ms => new Promise(r => setTimeout(r, ms));

async function waitPort(port, timeout = 15000) {
  const t0 = Date.now();
  while (Date.now() - t0 < timeout) {
    try { return await httpJson('GET', port, '/json/version'); } catch { await sleep(150); }
  }
  throw new Error('devtools port not ready');
}

class Browser {
  constructor(port = 9333) {
    this.port = port;
    this.proc = null;
    this.profile = path.join(os.tmpdir(), 'cz-proto-edge-' + process.pid);
  }

  async start() {
    if (this.proc) return this;
    this.proc = spawn(EDGE, [
      '--headless=new',
      '--remote-debugging-port=' + this.port,
      '--user-data-dir=' + this.profile,
      '--no-first-run',
      '--no-default-browser-check',
      '--disable-gpu',
      '--hide-scrollbars',
      '--allow-file-access-from-files',
      '--font-render-hinting=none',
      'about:blank'
    ], { stdio: 'ignore', windowsHide: true });
    await waitPort(this.port);
    return this;
  }

  async newSession(width = 390, height = 844, dpr = 2) {
    const t = await httpJson('PUT', this.port, '/json/new?about:blank');
    const ws = new WebSocket(t.webSocketDebuggerUrl);
    await new Promise((res, rej) => { ws.onopen = res; ws.onerror = rej; });
    const s = new Session(ws, width, height, dpr);
    await s.init();
    return s;
  }

  async stop() {
    try { await httpJson('GET', this.port, '/json/close/' + (await httpJson('GET', this.port, '/json/list'))[0]?.id); } catch {}
    if (this.proc) { this.proc.kill(); this.proc = null; }
  }
}

class Session {
  constructor(ws, width, height, dpr) {
    this.ws = ws; this.id = 0; this.pending = new Map(); this.logs = []; this.errors = [];
    this.width = width; this.height = height; this.dpr = dpr;
    ws.onmessage = ev => {
      const msg = JSON.parse(ev.data);
      if (msg.id && this.pending.has(msg.id)) {
        const { res, rej } = this.pending.get(msg.id);
        this.pending.delete(msg.id);
        msg.error ? rej(new Error(msg.method + ' ' + JSON.stringify(msg.error))) : res(msg.result);
      } else if (msg.method === 'Runtime.consoleAPICalled') {
        const txt = (msg.params.args || []).map(a => a.value ?? a.description ?? '').join(' ');
        this.logs.push({ type: msg.params.type, text: txt });
        if (msg.params.type === 'error') this.errors.push(txt);
      } else if (msg.method === 'Runtime.exceptionThrown') {
        this.errors.push(msg.params.exceptionDetails.exception?.description || msg.params.exceptionDetails.text);
      } else if (msg.method === 'Log.entryAdded') {
        const e = msg.params.entry;
        if (e.level === 'error') this.errors.push(e.text + ' ' + (e.url || ''));
      }
    };
  }

  send(method, params = {}) {
    const id = ++this.id;
    this.ws.send(JSON.stringify({ id, method, params }));
    return new Promise((res, rej) => {
      this.pending.set(id, { res, rej });
      setTimeout(() => { if (this.pending.has(id)) { this.pending.delete(id); rej(new Error('timeout ' + method)); } }, 20000);
    });
  }

  async init() {
    await this.send('Page.enable');
    await this.send('Runtime.enable');
    await this.send('Log.enable');
    await this.send('Emulation.setDeviceMetricsOverride', {
      width: this.width, height: this.height, deviceScaleFactor: this.dpr, mobile: true
    });
  }

  async setViewport(width, height) {
    this.width = width; this.height = height;
    await this.send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: this.dpr, mobile: true });
  }

  async goto(url, settle = 420) {
    await this.send('Page.navigate', { url });
    await sleep(settle);
  }

  async evaluate(expression) {
    const r = await this.send('Runtime.evaluate', {
      expression: '(function(){' + expression + '})()',
      awaitPromise: true, returnByValue: true
    });
    if (r.exceptionDetails) throw new Error('eval: ' + (r.exceptionDetails.exception?.description || r.exceptionDetails.text));
    return r.result.value;
  }

  async click(selector) {
    const ok = await this.evaluate(`
      const el = document.querySelector(${JSON.stringify(selector)});
      if (!el) return false;
      el.scrollIntoView({block:'center'});
      el.click();
      return true;
    `);
    if (!ok) throw new Error('click: not found ' + selector);
    await sleep(320);
    return true;
  }

  async type(selector, text) {
    const ok = await this.evaluate(`
      const el = document.querySelector(${JSON.stringify(selector)});
      if (!el) return false;
      el.focus();
      el.value = ${JSON.stringify(text)};
      el.dispatchEvent(new Event('input', {bubbles:true}));
      el.dispatchEvent(new Event('change', {bubbles:true}));
      return true;
    `);
    if (!ok) throw new Error('type: not found ' + selector);
    await sleep(120);
  }

  async screenshot(file) {
    const r = await this.send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false });
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, Buffer.from(r.data, 'base64'));
    return file;
  }

  async text(selector) {
    return this.evaluate(`
      const el = document.querySelector(${JSON.stringify(selector)});
      return el ? el.innerText.replace(/\\s+/g,' ').trim() : null;
    `);
  }

  async close() { try { this.ws.close(); } catch {} }
}

module.exports = { Browser, sleep };
