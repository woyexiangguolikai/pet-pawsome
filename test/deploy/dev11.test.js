'use strict';

/**
 * DEV11 验收：staging 部署资产、备份/保留脚本与健康探针。
 *
 * 全部在临时目录与合成数据上跑；不连服务器、不连微信、不读 .env、不触网。
 * 备份与还原用真实实例与真实 SQLite 文件，不用桩。
 */

const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const { spawnSync } = require('node:child_process');

const { startServer, api, loginAs } = require('../../server/test/helpers');
const backup = require('../../scripts/ops/backup');
const healthcheck = require('../../scripts/ops/healthcheck');

const ROOT = path.resolve(__dirname, '..', '..');
const DEPLOY = path.join(ROOT, 'deploy');
const PNG_1X1 =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';
const ALLERGY = '鸡肉过敏（合成）';
const ADDRESS = '南宁市青秀区凤岭南路 12 号 3 栋 501（合成）';

function tmpRoot(label) {
  return fs.mkdtempSync(path.join(os.tmpdir(), `pp-dev11-${label}-`));
}

function sha256(buf) {
  return crypto.createHash('sha256').update(buf).digest('hex');
}

function read(p) {
  return fs.readFileSync(path.join(DEPLOY, p), 'utf8');
}

function runCli(args, env = {}) {
  const res = spawnSync(process.execPath, ['--no-warnings', path.join(ROOT, 'scripts', 'ops', 'backup.js'), ...args], {
    encoding: 'utf8',
    env: { ...process.env, ...env },
    timeout: 120000
  });
  let json = null;
  try { json = JSON.parse(res.stdout); } catch { /* 非 JSON 输出 */ }
  return { code: res.status, stdout: res.stdout, stderr: res.stderr, json };
}

/** 造一份足以验证备份完整性的数据：用户、宠物健康、含密封地址的需求、选人、头像 */
async function seed(ctx) {
  const owner = await loginAs(ctx, 'd11_owner');
  const provider = await loginAs(ctx, 'd11_provider');
  const pet = await api(ctx, 'POST', '/api/pets', {
    token: owner.token,
    body: { name: '布丁', species: 'dog', breed: '柯基' }
  });
  const petId = pet.body.pet.id;
  const healthWrite = await api(ctx, 'PATCH', `/api/pets/${petId}/health`, {
    token: owner.token,
    body: { allergyHistory: ALLERGY, nextVaccineAt: '2027-01-01', nextDewormAt: '2026-12-20' }
  });
  const avatar = await api(ctx, 'POST', '/api/me/avatar', { token: owner.token, body: { data: PNG_1X1 } });
  const req = await api(ctx, 'POST', '/api/requests', {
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
      notes: '合成数据',
      dogSize: '中型',
      leashNote: '短牵引'
    }
  });
  const application = await api(ctx, 'POST', `/api/requests/${req.body.request.id}/applications`, {
    token: provider.token,
    body: { message: '可以接' }
  });
  const selected = await api(ctx, 'POST', `/api/requests/${req.body.request.id}/select`, {
    token: owner.token,
    body: { applicationId: application.body.application.id }
  });
  assert.equal(healthWrite.status, 200);
  assert.equal(avatar.status, 200);
  assert.equal(req.status, 201);
  assert.equal(selected.status, 200);
  return { owner, petId, requestId: req.body.request.id, avatarUrl: avatar.body.user.avatarUrl };
}

test('D11-01 部署资产不含真实域名、证书与凭据', () => {
  const apiUnit = read('systemd/pet-pawsome.service');
  for (const needle of ['EnvironmentFile=/etc/pet-pawsome/staging.env', 'User=pet', 'ProtectSystem=strict',
    'ReadWritePaths=/srv/pet-pawsome/data', 'ExecStart=/usr/bin/node server/index.js', 'Restart=on-failure',
    'NoNewPrivileges=true']) {
    assert.ok(apiUnit.includes(needle), `api unit 缺少 ${needle}`);
  }
  assert.ok(!/WX_SECRET|OPS_BOOTSTRAP_PASSWORD/.test(apiUnit), 'unit 不得内联秘密变量');

  const workerUnit = read('systemd/pet-pawsome-worker.service');
  assert.ok(workerUnit.includes('server/worker.js'));
  assert.ok(workerUnit.includes('ReadWritePaths=/srv/pet-pawsome/data'));

  const backupUnit = read('systemd/pet-pawsome-backup.service');
  assert.ok(backupUnit.includes('Type=oneshot'));
  assert.ok(backupUnit.includes('scripts/ops/backup.js'));
  assert.ok(backupUnit.includes('TimeoutStartSec='));

  const timer = read('systemd/pet-pawsome-backup.timer');
  assert.ok(/OnCalendar=\*-\*-\* \d{2}:\d{2}:00/.test(timer), 'timer 需要每日固定时间');
  assert.ok(timer.includes('Persistent=true'));
  assert.ok(timer.includes('Unit=pet-pawsome-backup.service'));

  const nginx = read('nginx/pet-pawsome.conf.template');
  for (const needle of ['listen 443 ssl', 'ssl_certificate', 'proxy_pass http://pet_pawsome_api',
    'server 127.0.0.1:8787', 'client_max_body_size', '__DOMAIN__', '__CERT_KEY__']) {
    assert.ok(nginx.includes(needle), `nginx 模板缺少 ${needle}`);
  }
  assert.ok(!/BEGIN (RSA |EC |)PRIVATE KEY/.test(nginx), '模板不得包含私钥');
  assert.ok(!/proxy_pass\s+https?:\/\/(?!pet_pawsome_api)/.test(nginx), '不得反代到外部地址');

  // 全目录不得出现凭据形态与真实域名
  const files = [];
  const walk = (dir) => {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, e.name);
      if (e.isDirectory()) walk(full); else files.push(full);
    }
  };
  walk(DEPLOY);
  const all = files.map((f) => fs.readFileSync(f, 'utf8')).join('\n');
  assert.ok(!/sk-[A-Za-z0-9]{16,}/.test(all), '不得出现 OpenAI 形态密钥');
  assert.ok(!/AKIA[0-9A-Z]{16}/.test(all), '不得出现 AWS 形态密钥');
  assert.ok(!/wx[0-9a-f]{16}/.test(all), '不得出现小程序 AppID');
  assert.ok(!/BEGIN OPENSSH PRIVATE KEY/.test(all), '不得出现 SSH 私钥');
  assert.ok(!/api[_-]?key\s*=\s*\S+/i.test(all), '不得出现赋值形态的密钥');
});

test('D11-02 env.example 只有键没有值', () => {
  const text = read('env/staging.env.example');
  const assignments = text.split('\n').filter((line) => /^[A-Z][A-Z0-9_]*=/.test(line));
  assert.ok(assignments.length >= 18, `变量数量偏少：${assignments.length}`);
  for (const line of assignments) {
    assert.match(line, /^[A-Z][A-Z0-9_]*=$/, `变量必须为空值：${line}`);
  }
  for (const key of ['NODE_ENV', 'AUTH_MODE', 'DATA_DIR', 'ADDRESS_KEY', 'WX_APPID', 'WX_SECRET',
    'OPS_SENSITIVE_ACCESS', 'SWEEP_INTERVAL_MS', 'BACKUP_DIR', 'BACKUP_KEEP_DAILY', 'BACKUP_KEEP_WEEKLY']) {
    assert.ok(assignments.some((l) => l.startsWith(`${key}=`)), `缺少 ${key}`);
  }
  // 注释里说明取值，但不得出现真实值
  assert.ok(!/=https?:\/\//.test(text), '示例不得写入真实接口地址');
  assert.ok(text.includes('0600'), '示例需说明落盘权限');
});

test('D11-03 备份产出快照、清单与地址密钥', async () => {
  const root = tmpRoot('ok');
  const dataDir = path.join(root, 'data');
  const backupDir = path.join(root, 'backup');
  const ctx = await startServer({ dataDir });
  let seeded;
  try {
    seeded = await seed(ctx);
    const before = backup.countTables(path.join(dataDir, 'app.db'));
    await ctx.stop();

    const result = backup.run(['--data-dir', dataDir, '--backup-dir', backupDir, '--json']);
    assert.equal(result.ok, true);
    assert.equal(result.dryRun, false);
    assert.equal(result.backup.addressKey, 'included');
    assert.equal(result.db.integrity, 'ok');
    assert.deepEqual(result.db.tables, before.tables, '快照行数与源库一致');
    assert.ok(result.backup.uploads.files >= 1, 'uploads 至少含一张头像');

    const dir = path.join(backupDir, result.backup.name);
    for (const name of ['app.db', 'manifest.json', 'SHA256SUMS', '.address-key', 'uploads']) {
      assert.ok(fs.existsSync(path.join(dir, name)), `缺少 ${name}`);
    }

    const manifest = JSON.parse(fs.readFileSync(path.join(dir, 'manifest.json'), 'utf8'));
    assert.equal(manifest.format, 'pet-pawsome-backup/1');
    assert.equal(manifest.db.integrity, 'ok');
    assert.equal(manifest.source.addressKey, 'included');

    const sums = fs.readFileSync(path.join(dir, 'SHA256SUMS'), 'utf8').trim().split('\n');
    assert.ok(sums.length >= 4);
    for (const line of sums) {
      const [hash, rel] = line.split(/\s{2}/);
      assert.equal(sha256(fs.readFileSync(path.join(dir, rel))), hash, `${rel} 哈希不匹配`);
    }
    if (process.platform !== 'win32') {
      // Windows 上 chmod 不改变权限位；Linux（staging）上必须是 0600
      assert.equal(fs.statSync(path.join(dir, '.address-key')).mode & 0o777, 0o600, '密钥文件权限 0600');
    }
  } finally {
    try { ctx.app.close(); } catch { /* ctx.stop 已关过 */ }
    fs.rmSync(root, { recursive: true, force: true, maxRetries: 3, retryDelay: 200 });
  }
});

test('D11-04 缺配置与非法保留期被拒绝，且不写盘', () => {
  const root = tmpRoot('cfg');
  const dataDir = path.join(root, 'data');
  fs.mkdirSync(dataDir, { recursive: true });

  assert.throws(() => backup.run([], {}), (err) => err.code === 'CONFIG_MISSING');
  assert.throws(() => backup.run([`--data-dir=${path.join(root, 'nope')}`, `--backup-dir=${path.join(root, 'b')}`], {}),
    (err) => err.code === 'CONFIG_INVALID');
  assert.throws(() => backup.run([`--data-dir=${dataDir}`, `--backup-dir=${path.join(root, 'b')}`], {}),
    (err) => err.code === 'CONFIG_INVALID' && /app\.db/.test(err.message));
  assert.ok(!fs.existsSync(path.join(root, 'b')), '配置错误时不得创建备份目录');

  assert.throws(() => backup.parseKeep('0', 14, '--keep-daily'), (err) => err.code === 'RETENTION_INVALID');
  assert.throws(() => backup.parseKeep('-3', 14, '--keep-weekly'), (err) => err.code === 'RETENTION_INVALID');
  assert.throws(() => backup.parseKeep('1.5', 14, '--keep-daily'), (err) => err.code === 'RETENTION_INVALID');
  assert.equal(backup.parseKeep('', 14, '--keep-daily'), 14, '缺省用保守默认值');

  const cli = runCli(['--json'], { DATA_DIR: '', BACKUP_DIR: '' });
  assert.equal(cli.code, 2, '缺配置退出码 2');
  assert.equal(cli.json.error.code, 'CONFIG_MISSING');

  fs.rmSync(root, { recursive: true, force: true });
});

test('D11-05 备份失败时不删除已有备份，也不留半成品', async () => {
  const root = tmpRoot('fail');
  const dataDir = path.join(root, 'data');
  const backupDir = path.join(root, 'backup');
  const ctx = await startServer({ dataDir });
  try {
    await seed(ctx);
    await ctx.stop();

    const first = backup.run(['--data-dir', dataDir, '--backup-dir', backupDir, '--label=base', '--json']);
    const before = fs.readdirSync(backupDir);

    assert.throws(
      () => backup.run(['--data-dir', dataDir, '--backup-dir', backupDir, '--label=fault', '--json'],
        { BACKUP_ALLOW_FAULT: '1', BACKUP_FAULT: 'after-snapshot' }),
      (err) => err.code === 'BACKUP_FAILED'
    );

    const after = fs.readdirSync(backupDir);
    assert.ok(after.includes(first.backup.name), '已有备份必须保留');
    assert.equal(after.filter((n) => n.startsWith('.partial-')).length, 0, '不得残留 partial 目录');
    assert.equal(after.length, before.length, '失败不应新增目录');
  } finally {
    fs.rmSync(root, { recursive: true, force: true, maxRetries: 3, retryDelay: 200 });
  }
});

test('D11-06 保留策略只删自己命名的过期目录', async () => {
  const names = [
    '20261206T032000', '20261205T032000', '20261204T032000',
    '20261129T032000', '20261122T032000', '20261115T032000'
  ];
  const plan = backup.planRetention(names, { keepDaily: 2, keepWeekly: 2, current: '20261206T032000' });
  assert.deepEqual(plan.keep, ['20261129T032000', '20261205T032000', '20261206T032000']);
  assert.deepEqual(plan.remove, ['20261115T032000', '20261122T032000', '20261204T032000']);

  // 同一天多份只留最新：dry-run 与真实执行的候选集不同，这条只验规则本身
  const sameDay = backup.planRetention(
    ['20261206T032000', '20261206T100000', '20261205T032000'],
    { keepDaily: 1, keepWeekly: 1, current: null }
  );
  assert.deepEqual(sameDay.keep, ['20261206T100000']);
  assert.deepEqual(sameDay.remove, ['20261205T032000', '20261206T032000']);

  const root = tmpRoot('retain');
  const dataDir = path.join(root, 'data');
  const backupDir = path.join(root, 'backup');
  const ctx = await startServer({ dataDir });
  try {
    await seed(ctx);
    await ctx.stop();

    const base = backup.run(['--data-dir', dataDir, '--backup-dir', backupDir, '--label=base', '--json']);
    const historical = ['20261205T032000', '20261204T032000', '20261129T032000', '20261122T032000', '20261115T032000'];
    for (const name of historical) fs.mkdirSync(path.join(backupDir, name), { recursive: true });
    fs.mkdirSync(path.join(backupDir, 'manual-copy'), { recursive: true });
    fs.writeFileSync(path.join(backupDir, 'keep.txt'), 'x');
    fs.writeFileSync(path.join(backupDir, 'SHA256SUMS'), 'root-level file\n');

    const dry = backup.run(['--data-dir', dataDir, '--backup-dir', backupDir,
      '--keep-daily=1', '--keep-weekly=1', '--label=keep', '--dry-run', '--json']);
    assert.equal(dry.dryRun, true);
    // dry-run 时新备份还没生成，当天的 base 就是最新一份，所以待删只有 5 个历史目录
    assert.equal(dry.retention.remove.length, 5, `dry-run 待删 ${dry.retention.remove.length}`);
    for (const name of historical) assert.ok(fs.existsSync(path.join(backupDir, name)), 'dry-run 不得删除');

    const real = backup.run(['--data-dir', dataDir, '--backup-dir', backupDir,
      '--keep-daily=1', '--keep-weekly=1', '--label=keep', '--json']);
    for (const name of historical) {
      assert.ok(!fs.existsSync(path.join(backupDir, name)), `${name} 应被清理`);
    }
    assert.ok(fs.existsSync(path.join(backupDir, real.backup.name)), '刚生成的备份必须保留');
    // base 与本次备份同一秒生成，时间戳相同，两者都算「当天最新」，保留哪一个都可以
    assert.ok(fs.existsSync(path.join(backupDir, base.backup.name)), '当天已有备份不得被误删');
    assert.ok(fs.existsSync(path.join(backupDir, 'manual-copy')), '非时间戳目录不动');
    assert.ok(fs.existsSync(path.join(backupDir, 'keep.txt')), '普通文件不动');
    assert.ok(fs.existsSync(path.join(backupDir, 'SHA256SUMS')), '根级文件不动');
  } finally {
    fs.rmSync(root, { recursive: true, force: true, maxRetries: 3, retryDelay: 200 });
  }
});

test('D11-07 备份目录的路径检查挡住误删风险', () => {
  const root = tmpRoot('path');
  const dataDir = path.join(root, 'data');
  fs.mkdirSync(dataDir, { recursive: true });

  assert.throws(() => backup.assertSafeBackupDir(path.join(dataDir, 'backup'), dataDir),
    (err) => err.code === 'UNSAFE_PATH', '备份目录不得在数据目录内');
  assert.throws(() => backup.assertSafeBackupDir(root, dataDir),
    (err) => err.code === 'UNSAFE_PATH', '备份目录不得包含数据目录');
  assert.throws(() => backup.assertSafeBackupDir(os.homedir(), dataDir),
    (err) => err.code === 'UNSAFE_PATH', '备份目录不得是家目录');
  assert.throws(() => backup.assertSafeBackupDir(ROOT, dataDir),
    (err) => err.code === 'UNSAFE_PATH', '备份目录不得是仓库根');
  assert.throws(() => backup.assertSafeBackupDir(path.parse(root).root, dataDir),
    (err) => err.code === 'UNSAFE_PATH', '备份目录不得是盘根');

  const safe = path.join(root, 'backup');
  assert.equal(backup.assertSafeBackupDir(safe, dataDir), safe);

  fs.rmSync(root, { recursive: true, force: true });
});

test('D11-08 还原后数据与密钥可用，缺密钥时地址读不出', async () => {
  const root = tmpRoot('restore');
  const dataDir = path.join(root, 'data');
  const backupDir = path.join(root, 'backup');
  const restoreDir = path.join(root, 'restore');
  const noKeyDir = path.join(root, 'restore-nokey');
  const ctx = await startServer({ dataDir });
  let seeded;
  try {
    seeded = await seed(ctx);
    await ctx.stop();

    const made = backup.run(['--data-dir', dataDir, '--backup-dir', backupDir, '--json']);
    const snapshot = path.join(backupDir, made.backup.name);

    for (const [dir, withKey] of [[restoreDir, true], [noKeyDir, false]]) {
      fs.mkdirSync(dir, { recursive: true });
      fs.copyFileSync(path.join(snapshot, 'app.db'), path.join(dir, 'app.db'));
      fs.cpSync(path.join(snapshot, 'uploads'), path.join(dir, 'uploads'), { recursive: true });
      if (withKey) fs.copyFileSync(path.join(snapshot, '.address-key'), path.join(dir, '.address-key'));
    }

    const restored = await startServer({ dataDir: restoreDir });
    try {
      const counts = backup.countTables(path.join(restoreDir, 'app.db'));
      assert.deepEqual(counts.tables, made.db.tables, '还原后行数与备份一致');

      const h = await api(restored, 'GET', '/health');
      assert.equal(h.status, 200);
      assert.equal(h.body.ok, true);

      const health = await api(restored, 'GET', `/api/pets/${seeded.petId}/health`, { token: seeded.owner.token });
      assert.equal(health.status, 200);
      assert.equal(health.body.health.allergyHistory, ALLERGY);

      const req = await api(restored, 'GET', `/api/requests/${seeded.requestId}`, { token: seeded.owner.token });
      assert.equal(req.status, 200);
      assert.equal(req.body.request.address, ADDRESS, '地址密钥随备份还原后仍可解密');

      const imgRes = await fetch(restored.base + seeded.avatarUrl);
      const imgBuf = Buffer.from(await imgRes.arrayBuffer());
      assert.equal(imgRes.status, 200);
      assert.equal(sha256(imgBuf), sha256(Buffer.from(PNG_1X1, 'base64')));
    } finally {
      await restored.stop();
    }

    // 反例：不还原 .address-key，地址解不出来（实例会新生成一把）
    const noKey = await startServer({ dataDir: noKeyDir });
    try {
      const req = await api(noKey, 'GET', `/api/requests/${seeded.requestId}`, { token: seeded.owner.token });
      assert.equal(req.status, 200);
      assert.equal(req.body.request.address, '', '缺密钥时地址应为空，证明密钥必须随备份走');
      assert.ok(fs.existsSync(path.join(noKeyDir, '.address-key')), '实例会生成新密钥，但不能解开旧数据');
    } finally {
      await noKey.stop();
    }
  } finally {
    fs.rmSync(root, { recursive: true, force: true, maxRetries: 3, retryDelay: 200 });
  }
});

test('D11-09 健康探针：健康为 ok、不可达为失败、默认拒绝非环回', async () => {
  const ctx = await startServer();
  try {
    const ok = await healthcheck.checkHealth({ baseUrl: ctx.base, timeoutMs: 3000, expectSchema: 1 });
    assert.equal(ok.ok, true);
    assert.equal(ok.status, 200);
    assert.ok(ok.checks.every((c) => c.pass));

    const wrongSchema = await healthcheck.checkHealth({ baseUrl: ctx.base, timeoutMs: 3000, expectSchema: 999 });
    assert.equal(wrongSchema.ok, false, 'schemaVersion 不符要判失败');
  } finally {
    await ctx.stop();
  }

  // 关掉的端口：先起一个再关，拿到一个确定没有监听的端口
  const probe = await startServer();
  const port = probe.app.server.address().port;
  await probe.stop();
  const dead = await healthcheck.checkHealth({ baseUrl: `http://127.0.0.1:${port}`, timeoutMs: 1000, expectSchema: 1 });
  assert.equal(dead.ok, false);
  assert.equal(dead.error.code, 'UNREACHABLE');

  assert.throws(() => healthcheck.assertAllowedTarget('https://staging.example.com', false),
    (err) => err.code === 'REMOTE_TARGET_REFUSED');
  assert.throws(() => healthcheck.assertAllowedTarget('ftp://127.0.0.1', true),
    (err) => err.code === 'CONFIG_INVALID');
  assert.ok(healthcheck.assertAllowedTarget('http://127.0.0.1:8787', false));
});

test('D11-10 CLI 成功路径给出可解析的 JSON 与退出码 0', async () => {
  const root = tmpRoot('cli');
  const dataDir = path.join(root, 'data');
  const backupDir = path.join(root, 'backup');
  const ctx = await startServer({ dataDir });
  try {
    await seed(ctx);
    await ctx.stop();

    const dry = runCli(['--json', '--dry-run'], { DATA_DIR: dataDir, BACKUP_DIR: backupDir });
    assert.equal(dry.code, 0, dry.stderr);
    assert.equal(dry.json.dryRun, true);
    assert.equal(fs.existsSync(backupDir), false, 'dry-run 不建目录');

    const real = runCli(['--json'], { DATA_DIR: dataDir, BACKUP_DIR: backupDir });
    assert.equal(real.code, 0, real.stderr);
    assert.equal(real.json.ok, true);
    assert.equal(real.json.db.integrity, 'ok');
    assert.ok(fs.existsSync(path.join(backupDir, real.json.backup.name, 'app.db')));
  } finally {
    fs.rmSync(root, { recursive: true, force: true, maxRetries: 3, retryDelay: 200 });
  }
});
