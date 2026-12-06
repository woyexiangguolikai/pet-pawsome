#!/usr/bin/env node
'use strict';

/**
 * 发布预检 · SQLite + 上传目录 备份/还原演练（本地，含合成数据）
 *
 * 做法：
 *  1. 在临时目录 A 起一个真实实例，用 mock 登录造一批合成数据（用户、宠物健康、需求、
 *     订单、会话消息、头像文件）；
 *  2. 备份：`VACUUM INTO` 生成一致性快照 + 复制 uploads 目录 + 写 manifest（sha256）；
 *     同时做一次「只拷 app.db」的反例，记录 WAL 中的数据是否丢失；
 *  3. 还原：把快照与 uploads 放到另一个全新临时目录 B，用同一份代码起实例；
 *  4. 校验：/health、记录条数与关键字段、会话消息、头像可读且哈希一致、integrity_check。
 *
 * 输出 docs/evidence/release-preflight-backup-restore.json，失败则退出码 1。
 * 不连接远端、不写生产目录、不采集任何真实用户数据。
 *
 * 用法：
 *   node scripts/preflight/backup-restore.js
 *   KEEP_PREFLIGHT_DIR=1 node scripts/preflight/backup-restore.js   # 保留临时目录供排查
 */

const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');
const { createApp } = require('../../server/src/app');

const T0 = Date.parse('2026-12-06T10:00:00+08:00');
const SYNTH = {
  nickname: '预检用户',
  petName: '奶盖',
  allergy: '合成过敏史',
  address: '南宁市青秀区合成路 1 号 2 栋 301',
  message: '预检：已到门口'
};
// 1×1 PNG，合成数据，仅用于验证文件可读与哈希
const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
  'base64'
);

const COUNT_TABLES = [
  'users', 'sessions', 'pets', 'pet_health', 'requests', 'request_apps', 'orders',
  'order_messages', 'content_items', 'analytics_events'
];

const sha256 = (buf) => crypto.createHash('sha256').update(buf).digest('hex');
const sha256File = (file) => sha256(fs.readFileSync(file));

function sqlPath(p) {
  return p.replace(/\\/g, '/').replace(/'/g, "''");
}

function listUploads(dir) {
  if (!fs.existsSync(dir)) return [];
  return fs.readdirSync(dir).filter((n) => fs.statSync(path.join(dir, n)).isFile()).sort();
}

function countsOf(db) {
  const out = {};
  for (const table of COUNT_TABLES) {
    const exists = db.prepare("SELECT 1 AS x FROM sqlite_master WHERE type='table' AND name=?").get(table);
    if (!exists) continue;
    out[table] = db.prepare(`SELECT COUNT(*) AS c FROM ${table}`).get().c;
  }
  return out;
}

async function main() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'pp-preflight-'));
  const srcDir = path.join(root, 'src-data');
  const backupDir = path.join(root, 'backup');
  const restoreDir = path.join(root, 'restore-data');
  fs.mkdirSync(backupDir, { recursive: true });

  const checks = [];
  const record = (name, expected, actual, pass, note) => {
    checks.push({ name, expected, actual, pass, note: note || null });
  };

  let src = null;
  let restored = null;
  let base = '';

  async function call(method, pathname, { token, body } = {}) {
    const headers = {};
    if (body !== undefined) headers['content-type'] = 'application/json';
    if (token) headers.authorization = `Bearer ${token}`;
    const res = await fetch(base + pathname, {
      method,
      headers,
      body: body !== undefined ? JSON.stringify(body) : undefined
    });
    const buffer = Buffer.from(await res.arrayBuffer());
    let json = null;
    try { json = JSON.parse(buffer.toString('utf8')); } catch { /* 非 JSON（图片） */ }
    return { status: res.status, body: json, buffer };
  }

  async function login(openid) {
    const res = await call('POST', '/api/auth/login', { body: { code: `mock:${openid}` } });
    if (res.status !== 200) throw new Error(`login ${openid}: ${res.status}`);
    return res.body;
  }

  const evidence = {
    at: new Date().toISOString(),
    node: process.version,
    platform: `${os.platform()} ${os.release()}`,
    scope: '本地临时目录，合成数据；不含远端部署、生产流量与真实用户资料',
    source: { dataDir: 'tmp/src-data', backupDir: 'tmp/backup', restoreDir: 'tmp/restore-data' },
    synthetic: SYNTH,
    backup: null,
    naiveCopy: null,
    restore: null,
    checks,
    pass: false
  };

  try {
    /* ------------------------- 1. 造合成数据 ------------------------- */
    src = createApp({
      dataDir: srcDir,
      nodeEnv: 'test',
      authMode: 'mock',
      allowMockAuth: true,
      now: () => T0
    });
    await new Promise((resolve) => src.server.listen(0, '127.0.0.1', resolve));
    base = `http://127.0.0.1:${src.server.address().port}`;

    const owner = await login('pf_owner');
    const provider = await login('pf_provider');
    await call('PATCH', '/api/me', { token: owner.token, body: { nickname: SYNTH.nickname } });
    const avatar = await call('POST', '/api/me/avatar', {
      token: owner.token,
      body: { data: `data:image/png;base64,${PNG.toString('base64')}` }
    });
    if (avatar.status !== 200) throw new Error(`avatar: ${avatar.status}`);

    const pet = await call('POST', '/api/pets', {
      token: owner.token,
      body: { name: SYNTH.petName, species: 'cat', breed: '中华田园', sex: 'female', weightKg: 3.6 }
    });
    const petId = pet.body.pet.id;
    const healthWrite = await call('PATCH', `/api/pets/${petId}/health`, {
      token: owner.token,
      body: { allergyHistory: SYNTH.allergy, nextVaccineAt: '2027-02-01', nextDewormAt: '2027-01-01' }
    });
    if (healthWrite.status !== 200) throw new Error(`health: ${healthWrite.status}`);

    const pub = await call('POST', '/api/requests', {
      token: owner.token,
      body: {
        serviceType: 'cat_feeding', petId, serviceDate: '2026-12-12', startTime: '09:00', endTime: '10:00',
        district: '青秀区', areaText: '合成路', address: SYNTH.address, price: '45',
        notes: '预检用合成数据', catCount: 1, feedTimes: 2, portion: '每餐 40g 干粮', handover: '密码锁，钥匙在门口信箱'
      }
    });
    if (pub.status !== 201) throw new Error(`publish: ${pub.status} ${JSON.stringify(pub.body)}`);
    const requestId = pub.body.request.id;

    const applied = await call('POST', `/api/requests/${requestId}/applications`, {
      token: provider.token,
      body: { message: '预检接单' }
    });
    const selected = await call('POST', `/api/requests/${requestId}/select`, {
      token: owner.token,
      body: { applicationId: applied.body.application.id }
    });
    if (selected.status !== 200) throw new Error(`select: ${selected.status}`);

    await call('POST', `/api/orders/${requestId}/address-share`, { token: owner.token, body: { level: 'detail' } });
    await call('POST', `/api/orders/${requestId}/care-summary`, {
      token: owner.token,
      body: { allergies: SYNTH.allergy, limits: '', meds: '', confirmed: true, flags: { allergies: true } }
    });
    const msg = await call('POST', `/api/orders/${requestId}/messages`, {
      token: owner.token,
      body: { text: SYNTH.message }
    });
    if (msg.status !== 201) throw new Error(`message: ${msg.status}`);
    const started = await call('POST', `/api/orders/${requestId}/start`, { token: provider.token, body: {} });
    if (started.status !== 200) throw new Error(`start: ${started.status}`);

    const post = await call('POST', '/api/community/posts', {
      token: owner.token,
      body: { text: '预检合成帖', images: [] }
    });
    if (post.status !== 201) throw new Error(`post: ${post.status}`);

    const snapshotCounts = countsOf(src.db);
    const uploads = listUploads(src.config.uploadDir);
    const walPath = `${src.config.dbPath}-wal`;
    const walBytes = fs.existsSync(walPath) ? fs.statSync(walPath).size : 0;

    /* --------------------- 2a. 反例：只拷 app.db --------------------- */
    const naivePath = path.join(backupDir, 'naive-app.db');
    fs.copyFileSync(src.config.dbPath, naivePath);
    const naive = new DatabaseSync(naivePath);
    const naiveTables = naive.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name IN ('users','pets')").all().map((r) => r.name);
    // WAL 尚未合并时，副本里连表都可能不存在——这正是「只拷 app.db」的风险
    const naiveUsers = naiveTables.includes('users') ? naive.prepare('SELECT COUNT(*) AS c FROM users').get().c : 0;
    const naivePets = naiveTables.includes('pets') ? naive.prepare('SELECT COUNT(*) AS c FROM pets').get().c : 0;
    naive.close();
    evidence.naiveCopy = {
      method: '仅复制 app.db（不含 -wal / -shm）',
      walBytesAtCopy: walBytes,
      tablesInCopy: naiveTables,
      users: { copied: naiveUsers, expected: snapshotCounts.users },
      pets: { copied: naivePets, expected: snapshotCounts.pets },
      lostRows: (snapshotCounts.users - naiveUsers) + (snapshotCounts.pets - naivePets),
      note: walBytes > 0
        ? 'WAL 中尚有未合并页，只拷主库会丢数据'
        : '复制时 WAL 已为空，主库恰好完整；不能据此认为只拷主库安全'
    };

    /* ------------------------ 2b. 正式备份 ------------------------- */
    const backupDb = path.join(backupDir, 'app.db');
    const backupStarted = process.hrtime.bigint();
    src.db.exec(`VACUUM INTO '${sqlPath(backupDb)}'`);
    const backupUploads = path.join(backupDir, 'uploads');
    fs.cpSync(src.config.uploadDir, backupUploads, { recursive: true });
    const backupMs = Number(process.hrtime.bigint() - backupStarted) / 1e6;

    const manifest = {
      createdAt: new Date().toISOString(),
      schemaVersion: src.db.prepare('PRAGMA user_version').get().user_version,
      db: { file: 'app.db', bytes: fs.statSync(backupDb).size, sha256: sha256File(backupDb) },
      uploads: uploads.map((name) => {
        const file = path.join(backupUploads, name);
        return { name, bytes: fs.statSync(file).size, sha256: sha256File(file) };
      }),
      counts: snapshotCounts
    };
    fs.writeFileSync(path.join(backupDir, 'manifest.json'), JSON.stringify(manifest, null, 2));

    const integrity = src.db.prepare('PRAGMA integrity_check').get();
    evidence.backup = {
      method: 'VACUUM INTO + uploads 目录复制 + manifest(sha256)',
      elapsedMs: Math.round(backupMs * 100) / 100,
      dbBytes: manifest.db.bytes,
      dbSha256: manifest.db.sha256,
      uploadFiles: manifest.uploads.length,
      uploadBytes: manifest.uploads.reduce((sum, u) => sum + u.bytes, 0),
      manifestSha256: sha256File(path.join(backupDir, 'manifest.json')),
      integrityCheck: integrity.integrity_check,
      walBytesBeforeBackup: walBytes
    };

    // 源实例关闭后再还原，模拟「停服 → 还原 → 起服」
    await new Promise((resolve) => src.server.close(resolve));
    src.close();
    src = null;

    /* -------------------------- 3. 还原 -------------------------- */
    fs.mkdirSync(restoreDir, { recursive: true });
    const restoreStarted = process.hrtime.bigint();
    fs.copyFileSync(backupDb, path.join(restoreDir, 'app.db'));
    fs.cpSync(backupUploads, path.join(restoreDir, 'uploads'), { recursive: true });
    const restoreMs = Number(process.hrtime.bigint() - restoreStarted) / 1e6;

    restored = createApp({
      dataDir: restoreDir,
      nodeEnv: 'test',
      authMode: 'mock',
      allowMockAuth: true,
      now: () => T0
    });
    await new Promise((resolve) => restored.server.listen(0, '127.0.0.1', resolve));
    base = `http://127.0.0.1:${restored.server.address().port}`;

    const verifyStarted = process.hrtime.bigint();

    // 先在没有任何读请求前比对行数，避免校验本身写入的埋点污染结果
    const restoredCounts = countsOf(restored.db);
    const countMismatch = Object.keys(snapshotCounts).filter((t) => snapshotCounts[t] !== restoredCounts[t]);
    record('各表行数与备份一致', snapshotCounts, restoredCounts, countMismatch.length === 0, countMismatch.length ? `不一致：${countMismatch.join('、')}` : null);

    const healthRes = await call('GET', '/health');
    record('健康检查', { status: 200, ok: true, schemaVersion: 1 },
      { status: healthRes.status, ok: healthRes.body && healthRes.body.ok, schemaVersion: healthRes.body && healthRes.body.schemaVersion },
      healthRes.status === 200 && healthRes.body && healthRes.body.ok === true && healthRes.body.schemaVersion === 1);

    const me = await call('GET', '/api/me', { token: owner.token });
    record('会话与资料可读', { status: 200, nickname: SYNTH.nickname },
      { status: me.status, nickname: me.body && me.body.user && me.body.user.nickname },
      me.status === 200 && me.body.user.nickname === SYNTH.nickname);

    const pets = await call('GET', '/api/pets', { token: owner.token });
    const petNames = pets.status === 200 ? (pets.body.items || []).map((p) => p.name) : [];
    record('宠物档案', { status: 200, contains: SYNTH.petName },
      { status: pets.status, names: petNames },
      pets.status === 200 && petNames.includes(SYNTH.petName));

    const healthRead = await call('GET', `/api/pets/${petId}/health`, { token: owner.token });
    record('健康资料原文', { status: 200, allergyHistory: SYNTH.allergy },
      { status: healthRead.status, allergyHistory: healthRead.body && healthRead.body.health && healthRead.body.health.allergyHistory },
      healthRead.status === 200 && healthRead.body.health.allergyHistory === SYNTH.allergy);

    const req = await call('GET', `/api/requests/${requestId}`, { token: owner.token });
    record('需求与订单状态', { status: 200, requestId, status_in: ['in_progress', 'confirmed'] },
      { status: req.status, requestId: req.body && req.body.request && req.body.request.id, orderStatus: req.body && req.body.request && req.body.request.status },
      req.status === 200 && req.body.request.id === requestId && ['in_progress', 'confirmed'].includes(req.body.request.status));

    const session = await call('GET', `/api/orders/${requestId}/session`, { token: owner.token });
    const messageTexts = session.status === 200 && Array.isArray(session.body.messages)
      ? session.body.messages.map((m) => m.text)
      : [];
    record('会话消息', { status: 200, contains: SYNTH.message },
      { status: session.status, count: messageTexts.length, contains: messageTexts.includes(SYNTH.message) },
      session.status === 200 && messageTexts.includes(SYNTH.message));

    const image = await call('GET', avatar.body.url);
    const imageSha = sha256(image.buffer);
    const manifestImage = manifest.uploads.find((u) => `/uploads/${u.name}` === avatar.body.url);
    record('头像可读且哈希一致', { status: 200, sha256: manifestImage && manifestImage.sha256 },
      { status: image.status, bytes: image.buffer.length, sha256: imageSha },
      image.status === 200 && Boolean(manifestImage) && imageSha === manifestImage.sha256);

    const restoredIntegrity = restored.db.prepare('PRAGMA integrity_check').get().integrity_check;
    const fkViolations = restored.db.prepare('PRAGMA foreign_key_check').all().length;
    record('数据库完整性', { integrity_check: 'ok', foreign_key_violations: 0 },
      { integrity_check: restoredIntegrity, foreign_key_violations: fkViolations },
      restoredIntegrity === 'ok' && fkViolations === 0);

    const restoredUploads = listUploads(path.join(restoreDir, 'uploads'));
    record('上传目录文件数', uploads.length, restoredUploads.length, uploads.length === restoredUploads.length);

    const verifyMs = Number(process.hrtime.bigint() - verifyStarted) / 1e6;

    evidence.restore = {
      method: '复制快照为 dataDir/app.db + 复制 uploads，冷启动新实例',
      elapsedMs: Math.round(restoreMs * 100) / 100,
      verifyMs: Math.round(verifyMs * 100) / 100,
      dbBytes: fs.statSync(path.join(restoreDir, 'app.db')).size,
      dbSha256: sha256File(path.join(restoreDir, 'app.db')),
      uploadFiles: restoredUploads.length,
      dbShaNote: '还原实例启动会切 WAL 并刷新库头，主库文件哈希与备份不同属预期；以行数、integrity_check 与逐文件 sha256 为准'
    };

    evidence.pass = checks.every((c) => c.pass);
  } finally {
    if (src) { try { await new Promise((r) => src.server.close(r)); } catch { /* ignore */ } try { src.close(); } catch { /* ignore */ } }
    if (restored) { try { await new Promise((r) => restored.server.close(r)); } catch { /* ignore */ } try { restored.close(); } catch { /* ignore */ } }

    const outDir = path.resolve(__dirname, '..', '..', 'docs', 'evidence');
    fs.mkdirSync(outDir, { recursive: true });
    fs.writeFileSync(path.join(outDir, 'release-preflight-backup-restore.json'), JSON.stringify(evidence, null, 2));

    if (!evidence.pass) console.error('[preflight] 失败：存在未通过的校验项');
    for (const c of checks) {
      console.log(`${c.pass ? '✓' : '✗'} ${c.name}`);
    }
    if (evidence.backup) {
      console.log(`\n备份 ${evidence.backup.elapsedMs} ms · ${(evidence.backup.dbBytes / 1024).toFixed(1)} KB · 上传 ${evidence.backup.uploadFiles} 个`);
      console.log(`还原 ${evidence.restore ? evidence.restore.elapsedMs : '-'} ms · 校验 ${evidence.restore ? evidence.restore.verifyMs : '-'} ms`);
      console.log(`只拷 app.db 反例：丢失 ${evidence.naiveCopy.lostRows} 行（WAL ${evidence.naiveCopy.walBytesAtCopy} bytes）`);
    }

    if (process.env.KEEP_PREFLIGHT_DIR === '1') {
      console.log(`\n保留临时目录：${root}`);
    } else {
      // Windows 上偶发文件句柄未释放，清理失败不影响演练结论
      try {
        fs.rmSync(root, { recursive: true, force: true, maxRetries: 3, retryDelay: 200 });
      } catch (err) {
        console.warn(`[preflight] 临时目录清理失败（可忽略）：${root} · ${err.code || err.message}`);
      }
    }
    process.exitCode = evidence.pass ? 0 : 1;
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
