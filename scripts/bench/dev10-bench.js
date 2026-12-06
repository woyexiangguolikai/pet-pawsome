#!/usr/bin/env node
'use strict';

/**
 * DEV10 · 性能基准（本机回环，SQLite 单进程）
 *
 * 口径：固定样本 + 固定并发，报 p50 / p95 / p99 与吞吐；不把本机结果当作线上容量结论。
 * PRD 10.1 假设「核心页面接口响应 P95 ≤ 2 秒」，本脚本只对接口本身计时（不含移动网络与渲染）。
 *
 * 用法：node scripts/bench/dev10-bench.js [--samples=200] [--concurrency=10]
 */

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createApp } = require('../../server/src/app');

const SAMPLES = Number((process.argv.find((a) => a.startsWith('--samples=')) || '').split('=')[1] || 200);
const CONCURRENCY = Number((process.argv.find((a) => a.startsWith('--concurrency=')) || '').split('=')[1] || 10);
const HEIGHT_LIMIT_MS = 2000;

function pct(sorted, p) {
  if (!sorted.length) return null;
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1));
  return sorted[idx];
}

async function main() {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pp-bench-'));
  const app = createApp({
    dataDir,
    nodeEnv: 'test',
    authMode: 'mock',
    allowMockAuth: true,
    opsSensitiveAccess: true
  });
  await new Promise((resolve) => app.server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${app.server.address().port}`;

  async function call(method, pathname, { token, body } = {}) {
    const headers = {};
    if (body !== undefined) headers['content-type'] = 'application/json';
    if (token) headers.authorization = `Bearer ${token}`;
    const res = await fetch(base + pathname, {
      method,
      headers,
      body: body !== undefined ? JSON.stringify(body) : undefined
    });
    const text = await res.text();
    let json = null;
    try { json = JSON.parse(text); } catch { /* 非 JSON */ }
    return { status: res.status, body: json };
  }

  async function login(openid) {
    const res = await call('POST', '/api/auth/login', { body: { code: `mock:${openid}` } });
    if (res.status !== 200) throw new Error(`login ${openid}: ${res.status}`);
    return res.body;
  }

  /* ------------------------------ 造数 ------------------------------ */

  const owners = [];
  const providers = [];
  for (let i = 0; i < 60; i += 1) owners.push(await login(`bench_owner_${i}`));
  for (let i = 0; i < 10; i += 1) providers.push(await login(`bench_provider_${i}`));

  const requests = [];
  for (let i = 0; i < owners.length; i += 1) {
    const who = owners[i];
    const pet = await call('POST', '/api/pets', {
      token: who.token,
      body: { name: `宠物${i}`, species: i % 2 ? 'cat' : 'dog', breed: '中华田园', sex: 'female', weightKg: 4.2, visibility: 'community' }
    });
    if (pet.status !== 201) throw new Error(`pet: ${pet.status}`);
    for (let j = 0; j < 3; j += 1) {
      await call('POST', '/api/community/posts', {
        token: who.token,
        body: { text: `基准帖子 ${i}-${j}：周末一起去南湖公园遛狗，欢迎附近的朋友一起。`, images: [] }
      });
    }
    for (let j = 0; j < 2; j += 1) {
      const pub = await call('POST', '/api/requests', {
        token: who.token,
        body: {
          serviceType: j ? 'cat_feeding' : 'dog_walking',
          petId: pet.body.pet.id,
          serviceDate: '2026-12-20',
          startTime: '10:00',
          endTime: '11:00',
          district: '青秀区',
          areaText: '南湖公园北门',
          address: '南宁市青秀区双拥路 8 号 2 栋 601',
          price: '48',
          notes: '温和，怕生',
          dogSize: '中型',
          leashNote: '短牵引',
          ...(j ? { feedTimes: 2, portion: '每次 80g 湿粮', handover: '门口交接，钥匙放鞋柜' } : {})
        }
      });
      if (pub.status !== 201) throw new Error(`publish: ${pub.status} ${JSON.stringify(pub.body)}`);
      requests.push(pub.body.request);
    }
  }

  // 一单进入履约：写路径用（发消息）
  const writeOwner = owners[0];
  const writeProvider = providers[0];
  const writeRequest = requests[0];
  const apply = await call('POST', `/api/requests/${writeRequest.id}/applications`, {
    token: writeProvider.token,
    body: { message: '住附近，可以上门' }
  });
  await call('POST', `/api/requests/${writeRequest.id}/select`, {
    token: writeOwner.token,
    body: { applicationId: apply.body.application.id }
  });
  await call('POST', `/api/orders/${writeRequest.id}/start`, { token: writeProvider.token, body: {} });

  const seedStats = {
    users: owners.length + providers.length,
    posts: app.db.prepare('SELECT COUNT(*) AS c FROM content_items').get().c,
    requests: app.db.prepare('SELECT COUNT(*) AS c FROM requests').get().c
  };

  /* ------------------------------ 计时 ------------------------------ */

  const scenarios = [
    {
      name: 'GET /api/community/feed（首屏 20 条）',
      path: '/api/community/feed?tab=recommend&limit=20'
    },
    {
      name: 'GET /api/services/requests（大厅 20 条）',
      path: '/api/services/requests?limit=20',
      token: () => providers[1].token
    },
    {
      name: 'GET /api/orders/:id（订单详情）',
      path: `/api/orders/${writeRequest.id}`,
      token: () => writeProvider.token
    },
    {
      name: 'GET /api/my/requests（我发布的）',
      path: '/api/my/requests',
      token: () => writeOwner.token
    },
    {
      name: 'POST /api/orders/:id/messages（写路径）',
      method: 'POST',
      path: `/api/orders/${writeRequest.id}/messages`,
      token: () => writeProvider.token,
      body: (i) => ({ text: `基准消息 ${i}`, idemKey: `bench-${Date.now()}-${i}` })
    }
  ];

  const results = [];
  for (const sc of scenarios) {
    const samples = [];
    let errors = 0;
    let idx = 0;

    // 预热：不复用连接池，前 10 次不计
    for (let i = 0; i < 10; i += 1) {
      await call(sc.method || 'GET', sc.path, sc.token ? { token: sc.token() } : {});
    }

    const startedAt = process.hrtime.bigint();
    async function worker() {
      while (idx < SAMPLES) {
        const i = idx;
        idx += 1;
        const t0 = process.hrtime.bigint();
        const res = await call(sc.method || 'GET', sc.path, {
          token: sc.token ? sc.token() : undefined,
          body: sc.body ? sc.body(i) : (sc.method === 'POST' ? {} : undefined)
        });
        const ms = Number(process.hrtime.bigint() - t0) / 1e6;
        if (res.status >= 400) errors += 1;
        samples.push(ms);
      }
    }
    await Promise.all(Array.from({ length: CONCURRENCY }, worker));
    const totalMs = Number(process.hrtime.bigint() - startedAt) / 1e6;
    const sorted = samples.slice().sort((a, b) => a - b);
    results.push({
      scenario: sc.name,
      samples: samples.length,
      concurrency: CONCURRENCY,
      errors,
      p50Ms: Number(pct(sorted, 50).toFixed(1)),
      p95Ms: Number(pct(sorted, 95).toFixed(1)),
      p99Ms: Number(pct(sorted, 99).toFixed(1)),
      maxMs: Number(sorted[sorted.length - 1].toFixed(1)),
      throughputRps: Number((samples.length / (totalMs / 1000)).toFixed(1)),
      withinP95: pct(sorted, 95) <= HEIGHT_LIMIT_MS
    });
  }

  await new Promise((resolve) => app.server.close(resolve));
  app.close();
  fs.rmSync(dataDir, { recursive: true, force: true });

  const report = {
    at: new Date().toISOString(),
    node: process.version,
    platform: `${os.platform()} ${os.release()} ${os.arch()}`,
    cpus: os.cpus().length,
    seed: seedStats,
    threshold: { p95Ms: HEIGHT_LIMIT_MS, source: 'PRD 10.1 接口响应 P95 ≤ 2s（不含网络与渲染）' },
    results
  };

  const outDir = path.resolve(__dirname, '..', '..', 'docs', 'bench');
  fs.mkdirSync(outDir, { recursive: true });
  fs.writeFileSync(path.join(outDir, 'dev10-bench.json'), JSON.stringify(report, null, 2));

  console.log(`环境：Node ${report.node} · ${report.platform} · ${report.cpus} 核`);
  console.log(`数据量：用户 ${seedStats.users} · 帖子 ${seedStats.posts} · 需求 ${seedStats.requests}`);
  console.log(`样本：每场景 ${SAMPLES} 次，并发 ${CONCURRENCY}\n`);
  for (const r of results) {
    console.log(
      `${r.withinP95 ? '✓' : '✗'} ${r.scenario.padEnd(42)} p50=${String(r.p50Ms).padStart(6)}ms ` +
      `p95=${String(r.p95Ms).padStart(6)}ms p99=${String(r.p99Ms).padStart(6)}ms ` +
      `max=${String(r.maxMs).padStart(6)}ms rps=${String(r.throughputRps).padStart(6)} 错误=${r.errors}`
    );
  }
  console.log(`\n[bench] 报告 → docs/bench/dev10-bench.json`);
  if (results.some((r) => !r.withinP95)) process.exit(1);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
