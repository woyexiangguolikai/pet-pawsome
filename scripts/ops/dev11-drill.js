'use strict';

/**
 * DEV11 演练：备份、保留、失败保护与还原（合成数据、临时目录、不触网）。
 *
 * 这个脚本只做演练与取证，不是线上工具。线上入口是 `scripts/ops/backup.js`。
 * 它覆盖六段：
 *   1. seed     起真实实例造合成数据（用户、宠物健康、含密封地址的需求、选人、头像）
 *   2. dry-run  只打印计划，不创建任何目录
 *   3. backup   一致性快照 + uploads + 地址密钥 + manifest
 *   4. failure  注入中断，断言旧备份不丢、partial 不残留
 *   5. retention 造历史目录与干扰项，断言只删自己命名的过期目录
 *   6. restore  还原到全新目录冷启动，验健康、行数、健康原文、地址原文、图片字节
 *              外加反例：不还原 .address-key 时地址读不出来
 *
 * 输出：docs/evidence/dev11-backup-drill.json（不含绝对路径与真实凭据）
 */

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');

const backup = require('./backup');
const health = require('./healthcheck');
const { createApp } = require('../../server/src/app');

const ROOT = path.resolve(__dirname, '..', '..');
const EVIDENCE = path.join(ROOT, 'docs', 'evidence', 'dev11-backup-drill.json');
const ALLERGY = '鸡肉过敏（合成）';
const ADDRESS = '南宁市青秀区凤岭南路 12 号 3 栋 501（合成）';
const PNG_1X1 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';

function sha256(buf) {
  return crypto.createHash('sha256').update(buf).digest('hex');
}

function mkTmp(label) {
  return fs.mkdtempSync(path.join(os.tmpdir(), `pp-dev11-${label}-`));
}

/** 证据落盘前把本机绝对路径换成占位符：证据只证明行为，不暴露机器布局 */
function scrub(node, map) {
  if (typeof node === 'string') {
    let s = node;
    for (const [from, to] of map) s = s.split(from).join(to);
    return s;
  }
  if (Array.isArray(node)) return node.map((n) => scrub(n, map));
  if (node && typeof node === 'object') {
    const out = {};
    for (const [k, v] of Object.entries(node)) out[k] = scrub(v, map);
    return out;
  }
  return node;
}

/** 起一个只监听环回、使用指定数据目录的实例（与 server/test/helpers 同源，但不引入测试依赖） */
async function startInstance(dataDir) {
  const app = createApp({ dataDir, nodeEnv: 'test', authMode: 'mock', allowMockAuth: true });
  await new Promise((resolve) => app.server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${app.server.address().port}`;
  return { app, base, dataDir, db: app.db };
}

async function call(ctx, method, pathname, { token, body, buffer } = {}) {
  const headers = {};
  if (body !== undefined) headers['content-type'] = 'application/json';
  if (buffer) headers['content-type'] = 'image/png';
  if (token) headers.authorization = `Bearer ${token}`;
  const res = await fetch(ctx.base + pathname, {
    method,
    headers,
    body: buffer || (body !== undefined ? JSON.stringify(body) : undefined)
  });
  const raw = Buffer.from(await res.arrayBuffer());
  let json = null;
  try { json = JSON.parse(raw.toString('utf8')); } catch { /* 非 JSON */ }
  return { status: res.status, body: json, buffer: raw };
}

async function stopInstance(instance) {
  await new Promise((resolve) => instance.app.server.close(resolve));
  instance.app.close();
}

async function seed(dataDir) {
  const ctx = await startInstance(dataDir);
  try {
    const login = async (openid) => {
      const res = await call(ctx, 'POST', '/api/auth/login', { body: { code: `mock:${openid}` } });
      if (res.status !== 200) throw new Error(`登录失败 ${res.status}`);
      return res.body;
    };
    const owner = await login('drill_owner');
    const provider = await login('drill_provider');

    const pet = await call(ctx, 'POST', '/api/pets', {
      token: owner.token,
      body: { name: '布丁', species: 'dog', breed: '柯基', gender: 'male', birthday: '2023-04-01' }
    });
    const petId = pet.body.pet.id;

    const healthWrite = await call(ctx, 'PATCH', `/api/pets/${petId}/health`, {
      token: owner.token,
      body: { allergyHistory: ALLERGY, nextVaccineAt: '2027-01-01', nextDewormAt: '2026-12-20' }
    });

    const avatar = await call(ctx, 'POST', '/api/me/avatar', {
      token: owner.token,
      body: { data: PNG_1X1 }
    });

    const req = await call(ctx, 'POST', '/api/requests', {
      token: owner.token,
      body: {
        serviceType: 'dog_walking',
        petId,
        serviceDate: '2026-12-20',
        startTime: '10:00',
        endTime: '11:00',
        district: '青秀区',
        areaText: '北门',
        address: ADDRESS,
        price: '52',
        notes: '合成数据，怕生',
        dogSize: '中型',
        leashNote: '短牵引'
      }
    });
    const requestId = req.body.request.id;

    const application = await call(ctx, 'POST', `/api/requests/${requestId}/applications`, {
      token: provider.token, body: { message: '可以接' }
    });
    const selected = await call(ctx, 'POST', `/api/requests/${requestId}/select`, {
      token: owner.token, body: { applicationId: application.body.application.id }
    });

    return {
      owner,
      provider,
      petId,
      requestId,
      checks: {
        healthWrite: healthWrite.status,
        avatar: avatar.status,
        request: req.status,
        select: selected.status
      },
      addressShown: req.body.request.address,
      avatarUrl: avatar.body && avatar.body.user ? avatar.body.user.avatarUrl : null
    };
  } finally {
    await stopInstance(ctx);
  }
}

function countsOf(dbPath) {
  const info = backup.countTables(dbPath);
  return info;
}

function copyTreeInto(src, dest) {
  fs.mkdirSync(dest, { recursive: true });
  if (fs.existsSync(src)) fs.cpSync(src, dest, { recursive: true });
}

async function main() {
  const checks = [];
  const record = (name, expected, actual, pass, note = null) => {
    checks.push({ name, expected, actual, pass, note });
  };

  const root = mkTmp('drill');
  const dataDir = path.join(root, 'data');
  const backupDir = path.join(root, 'backup');
  const restoreDir = path.join(root, 'restore');
  const noKeyDir = path.join(root, 'restore-nokey');

  const result = {
    at: new Date().toISOString(),
    node: process.version,
    platform: `${process.platform} ${os.release()}`,
    scope: '合成数据 · 临时目录 · 本机回环 · 不触网 · 不含真实凭据与服务器地址',
    seed: null,
    dryRun: null,
    backup: null,
    failure: null,
    retention: null,
    restore: null,
    negative: null,
    healthcheck: null,
    checks,
    pass: false
  };

  try {
    /* ------------------------------ 1. seed ------------------------------ */
    const seeded = await seed(dataDir);
    const before = countsOf(path.join(dataDir, 'app.db'));
    result.seed = {
      checks: seeded.checks,
      tables: before.tables,
      addressKey: fs.existsSync(path.join(dataDir, '.address-key')) ? 'generated' : 'absent',
      uploads: fs.readdirSync(path.join(dataDir, 'uploads')).length
    };
    record('种子数据写入成功', '请求 201/200', JSON.stringify(seeded.checks),
      seeded.checks.healthWrite === 200 && seeded.checks.avatar === 200 && seeded.checks.request === 201 && seeded.checks.select === 200);
    record('发布时地址可读', ADDRESS, seeded.addressShown, seeded.addressShown === ADDRESS);

    /* ----------------------------- 2. dry-run ---------------------------- */
    const dry = backup.run(['--data-dir', dataDir, '--backup-dir', backupDir, '--dry-run', '--json']);
    result.dryRun = { plan: dry.plan, retention: dry.retention, backupDirCreated: fs.existsSync(backupDir) };
    record('dry-run 不创建备份目录', false, fs.existsSync(backupDir), fs.existsSync(backupDir) === false);
    record('dry-run 报出地址密钥状态', 'included', dry.plan.source.addressKey, dry.plan.source.addressKey === 'included');

    /* ------------------------------ 3. backup ---------------------------- */
    const first = backup.run(['--data-dir', dataDir, '--backup-dir', backupDir, '--label=base', '--json']);
    const manifest = JSON.parse(fs.readFileSync(path.join(first.backup.dir, 'manifest.json'), 'utf8'));
    const sums = fs.readFileSync(path.join(first.backup.dir, 'SHA256SUMS'), 'utf8').trim().split('\n');
    const sumsOk = sums.every((line) => {
      const [hash, rel] = line.split(/\s{2}/);
      const file = path.join(first.backup.dir, rel);
      return fs.existsSync(file) && sha256(fs.readFileSync(file)) === hash;
    });

    result.backup = {
      name: first.backup.name,
      dbBytes: first.backup.dbBytes,
      uploads: first.backup.uploads,
      addressKey: first.backup.addressKey,
      files: first.backup.files,
      integrity: first.db.integrity,
      userVersion: first.db.userVersion,
      tables: first.db.tables,
      sumsLines: sums.length,
      sumsOk
    };
    record('快照含地址密钥', 'included', first.backup.addressKey, first.backup.addressKey === 'included');
    record('快照完整性 ok', 'ok', first.db.integrity, first.db.integrity === 'ok');
    record('SHA256SUMS 全部匹配', true, sumsOk, sumsOk === true);
    record('uploads 已入备份', result.seed.uploads, first.backup.uploads.files, first.backup.uploads.files === result.seed.uploads);
    record('行数与源库一致', JSON.stringify(before.tables), JSON.stringify(first.db.tables),
      JSON.stringify(before.tables) === JSON.stringify(first.db.tables));

    /* ------------------------------ 4. failure --------------------------- */
    const backupCountBefore = fs.readdirSync(backupDir).filter((n) => !n.startsWith('.')).length;
    let failureError = null;
    process.env.BACKUP_ALLOW_FAULT = '1';
    process.env.BACKUP_FAULT = 'after-snapshot';
    try {
      backup.run(['--data-dir', dataDir, '--backup-dir', backupDir, '--label=fault', '--json']);
    } catch (err) {
      failureError = { code: err.code, message: err.message };
    } finally {
      delete process.env.BACKUP_ALLOW_FAULT;
      delete process.env.BACKUP_FAULT;
    }
    const afterFailure = fs.readdirSync(backupDir);
    const partials = afterFailure.filter((n) => n.startsWith('.partial-'));
    result.failure = {
      error: failureError,
      existingKept: afterFailure.includes(first.backup.name),
      partials,
      countBefore: backupCountBefore,
      countAfter: afterFailure.filter((n) => !n.startsWith('.')).length
    };
    record('注入故障后报错', 'BACKUP_FAILED', failureError && failureError.code, Boolean(failureError) && failureError.code === 'BACKUP_FAILED');
    record('失败不删除已有备份', true, afterFailure.includes(first.backup.name), afterFailure.includes(first.backup.name));
    record('失败不留 partial 目录', 0, partials.length, partials.length === 0);

    /* ----------------------------- 5. retention -------------------------- */
    // 造历史目录：11-01 至 11-05 各一份、11-20 一份，再加干扰项（非时间戳目录、普通文件、符号链接）
    const historical = ['20261101T032000', '20261102T032000', '20261103T032000', '20261104T032000', '20261105T032000', '20261120T032000'];
    for (const name of historical) fs.mkdirSync(path.join(backupDir, name), { recursive: true });
    fs.mkdirSync(path.join(backupDir, 'manual-copy'), { recursive: true });
    fs.writeFileSync(path.join(backupDir, 'notes.txt'), 'keep me\n');
    let symlinkMade = false;
    try {
      fs.symlinkSync(path.join(backupDir, historical[0]), path.join(backupDir, '20260101T000000'), 'dir');
      symlinkMade = true;
    } catch { /* Windows 无权限时跳过，不影响结论 */ }

    const retentionDry = backup.run(['--data-dir', dataDir, '--backup-dir', backupDir, '--keep-daily', '2', '--keep-weekly', '1', '--label=keep', '--dry-run', '--json']);
    const removedPlan = retentionDry.retention.remove;
    const afterDryRun = fs.readdirSync(backupDir);
    const historicalStill = historical.filter((n) => afterDryRun.includes(n));

    const retentionReal = backup.run(['--data-dir', dataDir, '--backup-dir', backupDir, '--keep-daily', '2', '--keep-weekly', '1', '--label=keep', '--json']);
    const left = fs.readdirSync(backupDir);
    result.retention = {
      historical,
      dryRunRemove: removedPlan,
      realRemoved: retentionReal.retention.removed,
      left,
      interferenceKept: {
        manualCopy: left.includes('manual-copy'),
        notes: left.includes('notes.txt'),
        symlink: symlinkMade ? left.includes('20260101T000000') : 'skipped'
      },
      keepDaily: retentionReal.retention.keepDaily,
      keepWeekly: retentionReal.retention.keepWeekly
    };
    record('保留策略算出了待删集合', true, removedPlan.length > 0, removedPlan.length > 0);
    record('dry-run 不实际删除', historical.length, historicalStill.length, historicalStill.length === historical.length);
    record('非时间戳目录不动', true, left.includes('manual-copy'), left.includes('manual-copy'));
    record('普通文件不动', true, left.includes('notes.txt'), left.includes('notes.txt'));
    record('符号链接不跟随不删除', symlinkMade ? true : 'skipped',
      symlinkMade ? left.includes('20260101T000000') : 'skipped',
      symlinkMade ? left.includes('20260101T000000') : true);

    /* ------------------------------ 6. restore --------------------------- */
    const snapshot = path.join(backupDir, first.backup.name);
    fs.mkdirSync(restoreDir, { recursive: true });
    fs.copyFileSync(path.join(snapshot, 'app.db'), path.join(restoreDir, 'app.db'));
    copyTreeInto(path.join(snapshot, 'uploads'), path.join(restoreDir, 'uploads'));
    fs.copyFileSync(path.join(snapshot, '.address-key'), path.join(restoreDir, '.address-key'));

    const restored = await startInstance(restoreDir);
    try {
      // 先比行数：任何一次 API 调用都会写埋点，先请求再比会被自己污染
      const restoredCounts = backup.countTables(path.join(restoreDir, 'app.db'));
      const h = await call(restored, 'GET', '/health');
      const me = await call(restored, 'GET', '/api/me', { token: seeded.owner.token });
      const petHealth = await call(restored, 'GET', `/api/pets/${seeded.petId}/health`, { token: seeded.owner.token });
      const reqView = await call(restored, 'GET', `/api/requests/${seeded.requestId}`, { token: seeded.owner.token });
      const avatarUrl = seeded.avatarUrl;
      const avatar = avatarUrl ? await call(restored, 'GET', avatarUrl) : { status: 0, buffer: Buffer.alloc(0) };
      const avatarShaOk = avatarUrl ? sha256(avatar.buffer) === sha256(Buffer.from(PNG_1X1, 'base64')) : false;

      result.restore = {
        health: { status: h.status, ok: h.body && h.body.ok, schemaVersion: h.body && h.body.schemaVersion },
        me: { status: me.status },
        healthText: petHealth.body && petHealth.body.health ? petHealth.body.health.allergyHistory : null,
        address: reqView.body && reqView.body.request ? reqView.body.request.address : null,
        avatar: { status: avatar.status, sha256Match: avatarShaOk },
        tables: restoredCounts.tables,
        integrity: restoredCounts.integrity
      };
      record('还原后 /health 200', 200, h.status, h.status === 200);
      record('还原后登录态可用', 200, me.status, me.status === 200);
      record('还原后健康原文一致', ALLERGY, result.restore.healthText, result.restore.healthText === ALLERGY);
      record('还原后地址可解密', ADDRESS, result.restore.address, result.restore.address === ADDRESS);
      record('还原后图片字节一致', true, avatarShaOk, avatarShaOk === true);
      record('还原后行数与备份一致', true,
        JSON.stringify(restoredCounts.tables) === JSON.stringify(first.db.tables),
        JSON.stringify(restoredCounts.tables) === JSON.stringify(first.db.tables));
      record('还原后完整性 ok', 'ok', restoredCounts.integrity, restoredCounts.integrity === 'ok');
    } finally {
      await stopInstance(restored);
    }

    /* --------------------------- 6b. 反例：缺密钥 ------------------------- */
    fs.mkdirSync(noKeyDir, { recursive: true });
    fs.copyFileSync(path.join(snapshot, 'app.db'), path.join(noKeyDir, 'app.db'));
    copyTreeInto(path.join(snapshot, 'uploads'), path.join(noKeyDir, 'uploads'));
    // 故意不还原 .address-key
    const noKey = await startInstance(noKeyDir);
    try {
      const reqView = await call(noKey, 'GET', `/api/requests/${seeded.requestId}`, { token: seeded.owner.token });
      const shown = reqView.body && reqView.body.request ? reqView.body.request.address : null;
      result.negative = {
        scenario: '只还原 app.db + uploads，不还原 .address-key',
        status: reqView.status,
        address: shown,
        addressReadable: shown === ADDRESS,
        keyRegenerated: fs.existsSync(path.join(noKeyDir, '.address-key'))
      };
      record('缺密钥时地址读不出（反例成立）', true, result.negative.addressReadable === false,
        result.negative.addressReadable === false);
    } finally {
      await stopInstance(noKey);
    }

    /* ----------------------------- 7. healthcheck ------------------------ */
    const live = await startInstance(dataDir);
    try {
      const okRes = await health.checkHealth({ baseUrl: live.base, timeoutMs: 3000, expectSchema: 1 });
      result.healthcheck = { ok: okRes.ok, status: okRes.status, checks: okRes.checks };
      record('探针判定健康实例为 ok', true, okRes.ok, okRes.ok === true);
    } finally {
      await stopInstance(live);
    }
    const deadPort = await (async () => {
      const probe = createApp({ dataDir, nodeEnv: 'test', authMode: 'mock', allowMockAuth: true });
      await new Promise((r) => probe.server.listen(0, '127.0.0.1', r));
      const port = probe.server.address().port;
      // server.close 要等回调，否则端口仍在 listening，探针会判成健康
      await new Promise((r) => probe.server.close(r));
      probe.close();
      return port;
    })();
    const deadRes = await health.checkHealth({ baseUrl: `http://127.0.0.1:${deadPort}`, timeoutMs: 1000, expectSchema: 1 });
    record('探针判定不可达为非 ok', false, deadRes.ok, deadRes.ok === false);
    result.healthcheck.deadPort = { ok: deadRes.ok, error: deadRes.error };

    let remoteRefused = false;
    try {
      health.assertAllowedTarget('https://staging.example.com', false);
    } catch (err) {
      remoteRefused = err.code === 'REMOTE_TARGET_REFUSED';
    }
    record('默认拒绝非环回探针', true, remoteRefused, remoteRefused);
    result.healthcheck.remoteRefused = remoteRefused;

    /* ---------------------------- 8. 路径安全 ---------------------------- */
    const unsafe = [];
    const expectReject = (label, backupDirArg) => {
      try {
        backup.assertSafeBackupDir(backupDirArg, dataDir);
      } catch (err) {
        unsafe.push({ case: label, code: err.code, message: err.message });
      }
    };
    expectReject('备份目录在数据目录内', path.join(dataDir, 'backup'));
    expectReject('备份目录包含数据目录', root);
    expectReject('备份目录是家目录', os.homedir());
    expectReject('备份目录是仓库根', ROOT);
    let keepZero = null;
    try {
      backup.parseKeep('0', 14, '--keep-daily');
    } catch (err) {
      keepZero = err.code;
    }
    record('拒绝写入数据目录内部', 'UNSAFE_PATH', unsafe[0] && unsafe[0].code, Boolean(unsafe[0]) && unsafe[0].code === 'UNSAFE_PATH');
    record('拒绝备份目录包含数据目录', 'UNSAFE_PATH', unsafe[1] && unsafe[1].code, Boolean(unsafe[1]) && unsafe[1].code === 'UNSAFE_PATH');
    record('拒绝家目录与仓库根', 2, unsafe.filter((u) => u.case.includes('家目录') || u.case.includes('仓库根')).length,
      unsafe.filter((u) => u.case.includes('家目录') || u.case.includes('仓库根')).length === 2);
    record('拒绝保留 0 份', 'RETENTION_INVALID', keepZero, keepZero === 'RETENTION_INVALID');

    result.unsafePaths = unsafe;
    result.keepZero = keepZero;

    const failed = checks.filter((c) => !c.pass);
    result.pass = failed.length === 0;
    const scrubbed = scrub(result, [
      [os.homedir(), '<home>'],
      [dataDir, '<data>'],
      [backupDir, '<backup>'],
      [restoreDir, '<restore>'],
      [root, '<tmp>'],
      [ROOT, '<repo>']
    ].sort((a, b) => b[0].length - a[0].length));
    fs.mkdirSync(path.dirname(EVIDENCE), { recursive: true });
    fs.writeFileSync(EVIDENCE, `${JSON.stringify(scrubbed, null, 2)}\n`);

    console.log(`[drill] ${checks.length - failed.length}/${checks.length} 项通过`);
    for (const c of checks) console.log(`  ${c.pass ? 'ok  ' : 'FAIL'} ${c.name} · 期望 ${c.expected} · 实际 ${c.actual}`);
    console.log(`[drill] 证据 ${path.relative(ROOT, EVIDENCE)}`);
    process.exitCode = result.pass ? 0 : 1;
  } finally {
    try {
      fs.rmSync(root, { recursive: true, force: true, maxRetries: 3, retryDelay: 200 });
    } catch {
      console.warn(`[drill] 临时目录未清理（可忽略）：${root}`);
    }
  }
}

main().catch((err) => {
  console.error('[drill] 失败：', err);
  process.exitCode = 1;
});
