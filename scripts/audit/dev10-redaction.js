#!/usr/bin/env node
'use strict';

/**
 * DEV10 · 脱敏证据生成与自检
 *
 * 用虚构账号跑一遍「主链路 + 举报处置 + 异常单调阅」，然后把审计/事件/通知/业务事件里
 * 落下来的内容按哨兵值扫描：详细地址、健康原文、手机号、会话令牌。
 * 输出 docs/evidence/dev10-redaction.json —— 里面有每张表的行数与命中数，供复验。
 *
 * 注意：这不是「线上日志采样」，而是同一套写库代码在本地实例上的取证；
 * 线上日志（stdout / 反代 access log）需在部署环境另行采集，见验收文档「未测」。
 */

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createApp } = require('../../server/src/app');
const { createStaffAccount } = require('../../server/src/ops');

const ADDRESS = '南宁市青秀区凤岭南路 12 号 3 栋 501';
const ALLERGY = '鸡肉过敏';
const PHONE = '13800138000';
const T0 = Date.parse('2026-12-05T09:00:00+08:00');
const DAY = 24 * 60 * 60 * 1000;

// 这些表是「日志/审计/事件」面：不得出现地址、健康原文、手机号、令牌
const SCAN_TABLES = [
  'analytics_events',
  'ops_access_log',
  'ops_audit_log',
  'ops_case_events',
  'ops_decisions',
  'notification_deliveries',
  'notifications',
  'request_events',
  'order_events'
];

async function main() {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pp-redact-'));
  const clock = { ms: T0 };
  const app = createApp({
    dataDir,
    nodeEnv: 'test',
    authMode: 'mock',
    allowMockAuth: true,
    opsSensitiveAccess: true,
    now: () => clock.ms
  });
  await new Promise((resolve) => app.server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${app.server.address().port}`;

  async function call(method, pathname, { token, body } = {}) {
    const headers = {};
    if (body !== undefined) headers['content-type'] = 'application/json';
    if (token) headers.authorization = `Bearer ${token}`;
    const res = await fetch(base + pathname, { method, headers, body: body !== undefined ? JSON.stringify(body) : undefined });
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

  const owner = await login('redact_owner');
  const provider = await login('redact_provider');
  const bystander = await login('redact_bystander');

  const pet = await call('POST', '/api/pets', {
    token: owner.token,
    body: { name: '布丁', species: 'dog', breed: '柯基', sex: 'female', birthday: '2024-06-01', weightKg: 9.4, visibility: 'community' }
  });
  const petId = pet.body.pet.id;
  await call('PATCH', `/api/pets/${petId}/health`, {
    token: owner.token,
    body: { allergyHistory: ALLERGY, nextVaccineAt: '2027-01-10' }
  });

  const pub = await call('POST', '/api/requests', {
    token: owner.token,
    body: {
      serviceType: 'dog_walking', petId, serviceDate: '2026-12-10', startTime: '10:00', endTime: '11:00',
      district: '青秀区', areaText: '青秀山北门', address: ADDRESS, price: '52',
      notes: '狗胆小，请轻声', dogSize: '中型', leashNote: '需短牵引'
    }
  });
  const requestId = pub.body.request.id;

  // 旁观者探针：被拒也留审计
  await call('GET', `/api/requests/${requestId}`, { token: bystander.token });

  const app1 = await call('POST', `/api/requests/${requestId}/applications`, {
    token: provider.token,
    body: { message: '住附近，可以上门' }
  });
  await call('POST', `/api/requests/${requestId}/select`, {
    token: owner.token,
    body: { applicationId: app1.body.application.id }
  });
  await call('GET', `/api/orders/${requestId}`, { token: owner.token });
  await call('POST', `/api/orders/${requestId}/address-share`, { token: owner.token, body: { level: 'detail' } });
  await call('POST', `/api/orders/${requestId}/care-summary`, {
    token: owner.token,
    body: { allergies: ALLERGY, limits: '', meds: '', confirmed: true, flags: { allergies: true } }
  });
  await call('POST', `/api/orders/${requestId}/messages`, { token: owner.token, body: { text: '我到了，门口等你' } });

  // 举报 → 运营处置
  const post = await call('POST', '/api/community/posts', { token: owner.token, body: { text: '周末宠物市集，欢迎来玩', images: [] } });
  const report = await call('POST', '/api/reports', {
    token: provider.token,
    body: { targetType: 'post', targetId: post.body.post.id, reason: '骚扰', note: `他留了 ${PHONE} 让我私下联系` }
  });

  createStaffAccount(app.db, { login: 'lin', password: 'ops2026pass', name: '林可', role: 'reviewer' });
  const staff = await call('POST', '/api/ops/sessions', { body: { login: 'lin', password: 'ops2026pass' } });
  const staffToken = staff.body.token;
  const reportCase = app.db.prepare("SELECT * FROM ops_cases WHERE kind = 'report' AND ref_id = ?").get(report.body.report.id);
  await call('POST', `/api/ops/cases/${reportCase.id}/assign`, { token: staffToken, body: {} });
  await call('POST', `/api/ops/cases/${reportCase.id}/decision`, {
    token: staffToken,
    body: { action: 'block_content', reason: '重复广告，按规则屏蔽内容' }
  });

  // 异常单：已确认超时 → 认领 → 未开始拒绝 → 履约后放行 → 结案拒绝
  clock.ms += 10 * DAY;
  await app.sweepReport();
  const abnormal = app.db.prepare("SELECT * FROM ops_cases WHERE kind = 'abnormal_order' AND ref_id = ?").get(requestId);
  await call('POST', `/api/ops/cases/${abnormal.id}/assign`, { token: staffToken, body: {} });
  const healthUrl = `/api/ops/cases/${abnormal.id}/subject?field=health&orderId=${requestId}&petId=${petId}`;
  await call('GET', healthUrl, { token: staffToken });
  await call('POST', `/api/orders/${requestId}/start`, { token: provider.token, body: {} });
  await call('GET', healthUrl, { token: staffToken });
  await call('POST', `/api/ops/cases/${abnormal.id}/decision`, {
    token: staffToken,
    body: { action: 'record_only', reason: '双方已恢复履约，记录并提醒，不判定违约' }
  });
  await call('GET', healthUrl, { token: staffToken });

  /* ------------------------------ 扫描 ------------------------------ */

  const sentinels = [
    { name: '详细地址', value: ADDRESS },
    { name: '健康原文', value: ALLERGY },
    { name: '手机号', value: PHONE },
    { name: '所有者令牌', value: owner.token },
    { name: '接单方令牌', value: provider.token },
    { name: '运营令牌', value: staffToken }
  ];

  const tables = [];
  const hits = [];
  for (const table of SCAN_TABLES) {
    const exists = app.db.prepare("SELECT 1 AS x FROM sqlite_master WHERE type='table' AND name = ?").get(table);
    if (!exists) continue;
    const rows = app.db.prepare(`SELECT * FROM ${table}`).all();
    const dump = JSON.stringify(rows);
    const found = sentinels.filter((s) => dump.includes(s.value)).map((s) => s.name);
    tables.push({ table, rows: rows.length, hits: found });
    for (const name of found) hits.push({ table, sentinel: name });
  }

  // 只扫本轮证据文档：历史回执里引用的虚构健康值不属于本轮证据，不做回溯判定
  const docsDir = path.resolve(__dirname, '..', '..', 'docs');
  const evidenceFiles = [
    '验收-DEV10.md',
    path.join('bench', 'dev10-bench.json'),
    path.join('evidence', 'dev10-redaction.json'),
    '验收-DEV10-内容安全与日志.md',
    path.join('evidence', 'dev10-alert-sink.json'),
    '验收-DEV12.md'
  ];
  const docs = [];
  for (const rel of evidenceFiles) {
    const file = path.join(docsDir, rel);
    if (!fs.existsSync(file)) continue;
    const text = fs.readFileSync(file, 'utf8');
    const found = sentinels.filter((s) => text.includes(s.value)).map((s) => s.name);
    docs.push({ file: `docs/${rel.replace(/\\/g, '/')}`, hits: found });
    for (const s of found) hits.push({ file: `docs/${rel}`, sentinel: s });
  }

  const report2 = {
    at: new Date().toISOString(),
    node: process.version,
    platform: `${os.platform()} ${os.release()}`,
    sentinels: sentinels.map((s) => s.name),
    tables,
    docs,
    hits,
    pass: hits.length === 0,
    note: '扫描对象是本地实例写库后的日志/审计/事件表，以及 docs 下的证据文档；不含 stdout 与反代日志（需部署环境采集）。'
  };

  await new Promise((resolve) => app.server.close(resolve));
  app.close();
  fs.rmSync(dataDir, { recursive: true, force: true });

  const outDir = path.resolve(__dirname, '..', '..', 'docs', 'evidence');
  fs.mkdirSync(outDir, { recursive: true });
  fs.writeFileSync(path.join(outDir, 'dev10-redaction.json'), JSON.stringify(report2, null, 2));

  for (const t of tables) {
    console.log(`${t.hits.length ? '✗' : '✓'} ${t.table.padEnd(24)} 行数=${String(t.rows).padStart(4)} 命中=${t.hits.length ? t.hits.join('、') : '0'}`);
  }
  for (const d of docs) {
    if (d.hits.length) console.log(`✗ ${d.file} 命中 ${d.hits.join('、')}`);
  }
  console.log(`\n[redaction] ${report2.pass ? '通过：所有扫描表的哨兵值命中数为 0' : `失败：${hits.length} 处命中`} → docs/evidence/dev10-redaction.json`);
  if (!report2.pass) process.exit(1);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
