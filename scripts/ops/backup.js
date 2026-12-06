'use strict';

/**
 * Staging 备份脚本（DEV11）。
 *
 * 做四件事，别的都不做：
 *   1. 一致性快照：对在线库执行 `VACUUM INTO`，不拷主库文件（WAL 里未合并的页会丢）；
 *   2. 运行期文件：`uploads/` 与 `DATA_DIR/.address-key`（地址加密密钥，丢了历史地址不可读）；
 *   3. 清单：`manifest.json` 与 `SHA256SUMS`，含每表行数、`integrity_check`、逐文件 sha256；
 *   4. 保留：按天/按周保留最近 N 份，参数化且默认保守；只删本脚本命名的目录。
 *
 * 安全边界：
 *   - 拒绝把备份写进数据目录，也拒绝把数据目录放进备份目录（否则清理会删到数据）；
 *   - 拒绝根目录、家目录、仓库根这类明显写错的目标；
 *   - 备份先写 `<name>.partial`，成功后原子改名；失败只删 `.partial`，**不动任何已有备份**；
 *   - 不读 `.env`，不打印凭据，不访问网络，不删除数据目录里的任何东西。
 *
 * 用法：
 *   node scripts/ops/backup.js --dry-run
 *   node scripts/ops/backup.js --data-dir /srv/pet-pawsome/data --backup-dir /backup/pet-pawsome
 *   DATA_DIR=... BACKUP_DIR=... node scripts/ops/backup.js --keep-daily=14 --keep-weekly=8 --json
 */

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const { DatabaseSync } = require('node:sqlite');

const REPO_ROOT = path.resolve(__dirname, '..', '..');
const NAME_RE = /^\d{8}T\d{6}(?:-[a-z0-9][a-z0-9-]{0,23})?$/;
const PARTIAL_PREFIX = '.partial-';
const DEFAULT_KEEP_DAILY = 14;
const DEFAULT_KEEP_WEEKLY = 8;
const MAX_KEEP = 3660;

class BackupError extends Error {
  constructor(code, message, detail) {
    super(message);
    this.code = code;
    this.detail = detail || null;
  }
}

/* ------------------------------- 参数与路径 ------------------------------- */

function parseArgs(argv) {
  const out = { flags: new Set(), values: {} };
  const takesValue = new Set(['data-dir', 'backup-dir', 'keep-daily', 'keep-weekly', 'label']);
  for (let i = 0; i < argv.length; i += 1) {
    const raw = argv[i];
    if (!raw.startsWith('--')) continue;
    const body = raw.slice(2);
    const eq = body.indexOf('=');
    if (eq !== -1) {
      out.values[body.slice(0, eq)] = body.slice(eq + 1);
      continue;
    }
    // 同时支持 `--data-dir /path` 与 `--data-dir=/path`
    if (takesValue.has(body) && argv[i + 1] && !argv[i + 1].startsWith('--')) {
      out.values[body] = argv[i + 1];
      i += 1;
      continue;
    }
    out.flags.add(body);
  }
  return out;
}

function isInside(child, parent) {
  const rel = path.relative(parent, child);
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
}

/** 保留期必须是正整数：0 或负数会把现有备份全部删掉，直接拒绝 */
function parseKeep(raw, fallback, label) {
  if (raw === undefined || raw === null || raw === '') return fallback;
  const n = Number(raw);
  if (!Number.isInteger(n) || n <= 0) {
    throw new BackupError('RETENTION_INVALID', `${label} 必须是正整数（收到 ${JSON.stringify(raw)}）；0 或负数会删光现有备份`);
  }
  if (n > MAX_KEEP) {
    throw new BackupError('RETENTION_INVALID', `${label} 过大（收到 ${n}，上限 ${MAX_KEEP}）`);
  }
  return n;
}

/** 目标目录的路径检查：这条链路上每一步都是为了「不要误删」 */
function assertSafeBackupDir(backupDir, dataDir) {
  const target = path.resolve(backupDir);
  const data = path.resolve(dataDir);

  if (isInside(target, data)) {
    throw new BackupError('UNSAFE_PATH', `备份目录不能位于数据目录内：${target} ⊂ ${data}`);
  }
  if (isInside(data, target)) {
    throw new BackupError('UNSAFE_PATH', `备份目录不能包含数据目录：${data} ⊂ ${target}（保留清理会删到数据）`);
  }
  if (target === path.parse(target).root) {
    throw new BackupError('UNSAFE_PATH', `备份目录不能是文件系统根：${target}`);
  }
  if (target === os.homedir() || target === REPO_ROOT) {
    throw new BackupError('UNSAFE_PATH', `备份目录不能是家目录或仓库根：${target}`);
  }
  const segments = target.split(path.sep).filter(Boolean);
  if (segments.length < 2) {
    throw new BackupError('UNSAFE_PATH', `备份目录层级过浅：${target}`);
  }
  if (path.basename(target) === '.') {
    throw new BackupError('UNSAFE_PATH', `备份目录名无效：${target}`);
  }
  return target;
}

function resolveConfig(argv, env) {
  const { flags, values } = argv;
  const dataDir = values['data-dir'] || env.DATA_DIR || '';
  const backupDir = values['backup-dir'] || env.BACKUP_DIR || '';
  const missing = [];
  if (!dataDir) missing.push('DATA_DIR');
  if (!backupDir) missing.push('BACKUP_DIR');
  if (missing.length) {
    throw new BackupError('CONFIG_MISSING', `缺少必填配置：${missing.join('、')}`, { missing });
  }

  const data = path.resolve(dataDir);
  if (!fs.existsSync(data) || !fs.statSync(data).isDirectory()) {
    throw new BackupError('CONFIG_INVALID', `数据目录不存在或不是目录：${data}`);
  }
  const dbPath = path.join(data, 'app.db');
  if (!fs.existsSync(dbPath) || !fs.statSync(dbPath).isFile()) {
    throw new BackupError('CONFIG_INVALID', `数据目录里没有 app.db：${dbPath}`);
  }

  const backup = assertSafeBackupDir(backupDir, data);

  return {
    dataDir: data,
    dbPath,
    uploadDir: path.join(data, 'uploads'),
    addressKeyPath: path.join(data, '.address-key'),
    backupDir: backup,
    keepDaily: parseKeep(values['keep-daily'] ?? env.BACKUP_KEEP_DAILY, DEFAULT_KEEP_DAILY, '--keep-daily'),
    keepWeekly: parseKeep(values['keep-weekly'] ?? env.BACKUP_KEEP_WEEKLY, DEFAULT_KEEP_WEEKLY, '--keep-weekly'),
    label: (values.label || '').toLowerCase().replace(/[^a-z0-9-]/g, '').slice(0, 24),
    dryRun: flags.has('dry-run'),
    json: flags.has('json'),
    // 只给演练与测试用：必须显式打开开关，避免生产误触
    fault: env.BACKUP_ALLOW_FAULT === '1' ? String(env.BACKUP_FAULT || '') : ''
  };
}

/* ------------------------------- 快照与清单 ------------------------------- */

function stampOf(date) {
  const p = (n, w = 2) => String(n).padStart(w, '0');
  return `${date.getFullYear()}${p(date.getMonth() + 1)}${p(date.getDate())}T${p(date.getHours())}${p(date.getMinutes())}${p(date.getSeconds())}`;
}

function sha256File(file) {
  return crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
}

function listFiles(dir, base = dir) {
  if (!fs.existsSync(dir)) return [];
  const out = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...listFiles(full, base));
    else if (entry.isFile()) out.push({ path: path.relative(base, full).split(path.sep).join('/'), bytes: fs.statSync(full).size, full });
  }
  return out.sort((a, b) => a.path.localeCompare(b.path));
}

function countTables(dbPath) {
  const db = new DatabaseSync(dbPath, { readOnly: true });
  try {
    const integrity = db.prepare('PRAGMA integrity_check').get();
    const userVersion = db.prepare('PRAGMA user_version').get();
    const tables = db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' ORDER BY name").all();
    const counts = {};
    for (const { name } of tables) {
      // 表名来自 sqlite_master，不接受外部输入；加引号防止保留字
      counts[name] = db.prepare(`SELECT COUNT(*) AS c FROM "${name.replace(/"/g, '""')}"`).get().c;
    }
    return {
      integrity: integrity.integrity_check,
      userVersion: userVersion.user_version,
      tables: counts
    };
  } finally {
    db.close();
  }
}

/** 在 partial 目录里先把产物做完，再整体改名——失败时不会留下半份「看起来可用」的备份 */
function buildSnapshot({ cfg, name }) {
  const partial = path.join(cfg.backupDir, `${PARTIAL_PREFIX}${name}`);
  const finalDir = path.join(cfg.backupDir, name);
  if (fs.existsSync(finalDir)) {
    throw new BackupError('BACKUP_EXISTS', `同名备份已存在：${finalDir}`);
  }
  if (fs.existsSync(partial)) fs.rmSync(partial, { recursive: true, force: true });
  fs.mkdirSync(partial, { recursive: false });

  const snapshotDb = path.join(partial, 'app.db');
  const src = new DatabaseSync(cfg.dbPath);
  try {
    // 目标文件必须不存在；VACUUM INTO 在单个读事务内完成，得到的是一致快照
    src.exec(`VACUUM INTO '${snapshotDb.replace(/'/g, "''")}'`);
  } finally {
    src.close();
  }

  if (cfg.fault === 'after-snapshot') {
    throw new BackupError('BACKUP_FAILED', '注入故障：快照后中断（BACKUP_FAULT=after-snapshot）');
  }

  let uploads = { files: 0, bytes: 0, items: [] };
  if (fs.existsSync(cfg.uploadDir)) {
    fs.cpSync(cfg.uploadDir, path.join(partial, 'uploads'), { recursive: true, preserveTimestamps: true });
    const items = listFiles(path.join(partial, 'uploads'));
    uploads = { files: items.length, bytes: items.reduce((s, f) => s + f.bytes, 0), items: items.map((i) => ({ path: `uploads/${i.path}`, bytes: i.bytes })) };
  }

  let addressKey = 'absent';
  if (fs.existsSync(cfg.addressKeyPath)) {
    const dest = path.join(partial, '.address-key');
    fs.copyFileSync(cfg.addressKeyPath, dest);
    fs.chmodSync(dest, 0o600);
    addressKey = 'included';
  }

  const dbInfo = countTables(snapshotDb);
  if (dbInfo.integrity !== 'ok') {
    throw new BackupError('BACKUP_FAILED', `快照完整性检查失败：${dbInfo.integrity}`);
  }

  const files = listFiles(partial).map((f) => ({ path: f.path, bytes: f.bytes, sha256: sha256File(f.full) }));
  const manifest = {
    name,
    createdAt: new Date().toISOString(),
    format: 'pet-pawsome-backup/1',
    method: 'VACUUM INTO + uploads + address-key',
    source: {
      dataDir: cfg.dataDir,
      dbBytes: fs.statSync(cfg.dbPath).size,
      uploads: { files: uploads.files, bytes: uploads.bytes },
      addressKey
    },
    db: dbInfo,
    files
  };
  fs.writeFileSync(path.join(partial, 'manifest.json'), `${JSON.stringify(manifest, null, 2)}\n`);
  fs.writeFileSync(
    path.join(partial, 'SHA256SUMS'),
    [...files, { path: 'manifest.json' }]
      .map((f) => `${f.sha256 || sha256File(path.join(partial, f.path))}  ${f.path}`)
      .join('\n') + '\n'
  );

  fs.renameSync(partial, finalDir);
  return { dir: finalDir, manifest, uploads };
}

/* --------------------------------- 保留策略 -------------------------------- */

function parseStamp(name) {
  const m = /^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})/.exec(name);
  if (!m) return null;
  const [, y, mo, d, h, mi, s] = m.map(Number);
  return new Date(y, mo - 1, d, h, mi, s);
}

function dayKey(date) {
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
}

/** ISO 8601 周编号：周四所在的年即归属年 */
function weekKey(date) {
  const d = new Date(date.getFullYear(), date.getMonth(), date.getDate());
  const dayNum = (d.getDay() + 6) % 7; // 周一=0
  d.setDate(d.getDate() - dayNum + 3); // 本周周四
  const isoYear = d.getFullYear();
  const firstThursday = new Date(isoYear, 0, 4);
  const firstDayNum = (firstThursday.getDay() + 6) % 7;
  firstThursday.setDate(firstThursday.getDate() - firstDayNum + 3);
  const week = 1 + Math.round((d - firstThursday) / (7 * 24 * 3600 * 1000));
  return `${isoYear}-W${String(week).padStart(2, '0')}`;
}

/**
 * 只考虑本脚本命名的目录（`YYYYMMDDTHHMMSS`，可带短后缀）。
 * 每天保留最新一份、取最近 keepDaily 天；每周保留最新一份、取最近 keepWeekly 周；两者并集之外删除。
 */
function planRetention(names, { keepDaily, keepWeekly, current }) {
  const items = names
    .map((name) => ({ name, at: parseStamp(name) }))
    .filter((i) => i.at)
    .sort((a, b) => b.at - a.at);

  const keep = new Set();
  if (current) keep.add(current);

  const byDay = new Map();
  const byWeek = new Map();
  for (const item of items) {
    const dk = dayKey(item.at);
    const wk = weekKey(item.at);
    if (!byDay.has(dk)) byDay.set(dk, item); // items 已按时间降序，首个即当天最新
    if (!byWeek.has(wk)) byWeek.set(wk, item);
  }
  for (const dk of [...byDay.keys()].sort().reverse().slice(0, keepDaily)) keep.add(byDay.get(dk).name);
  for (const wk of [...byWeek.keys()].sort().reverse().slice(0, keepWeekly)) keep.add(byWeek.get(wk).name);

  return {
    keep: names.filter((n) => keep.has(n)).sort(),
    remove: names.filter((n) => !keep.has(n)).sort(),
    dailyGroups: byDay.size,
    weeklyGroups: byWeek.size
  };
}

function applyRetention(cfg, current) {
  if (!fs.existsSync(cfg.backupDir)) return { kept: [], removed: [], skipped: [] };

  const entries = fs.readdirSync(cfg.backupDir, { withFileTypes: true });
  const candidates = [];
  const skipped = [];
  for (const entry of entries) {
    const full = path.join(cfg.backupDir, entry.name);
    // 只碰自己命名的目录：符号链接、普通文件、别的名字一律跳过
    if (entry.isSymbolicLink()) { skipped.push({ name: entry.name, reason: 'symlink' }); continue; }
    if (!entry.isDirectory()) { skipped.push({ name: entry.name, reason: 'not-a-directory' }); continue; }
    if (entry.name.startsWith(PARTIAL_PREFIX)) { skipped.push({ name: entry.name, reason: 'partial' }); continue; }
    if (!NAME_RE.test(entry.name)) { skipped.push({ name: entry.name, reason: 'unrecognised-name' }); continue; }
    if (path.dirname(full) !== cfg.backupDir) { skipped.push({ name: entry.name, reason: 'not-direct-child' }); continue; }
    candidates.push(entry.name);
  }

  const plan = planRetention(candidates, { keepDaily: cfg.keepDaily, keepWeekly: cfg.keepWeekly, current });

  for (const name of plan.remove) {
    const target = path.join(cfg.backupDir, name);
    if (path.dirname(target) !== cfg.backupDir || !NAME_RE.test(path.basename(target))) {
      skipped.push({ name, reason: 'guard-rejected' });
      continue;
    }
    if (cfg.dryRun) continue;
    fs.rmSync(target, { recursive: true, force: false });
  }

  return { kept: plan.keep, removed: plan.remove, skipped, dailyGroups: plan.dailyGroups, weeklyGroups: plan.weeklyGroups };
}

/* ---------------------------------- 主流程 --------------------------------- */

function run(argv = process.argv.slice(2), env = process.env) {
  const started = Date.now();
  const cfg = resolveConfig(parseArgs(argv), env);

  if (!cfg.dryRun) fs.mkdirSync(cfg.backupDir, { recursive: true });

  const now = new Date();
  let name = stampOf(now) + (cfg.label ? `-${cfg.label}` : '');
  if (fs.existsSync(path.join(cfg.backupDir, name))) {
    throw new BackupError('BACKUP_EXISTS', `同名备份已存在，稍后重试：${name}`);
  }

  if (cfg.dryRun) {
    const existing = fs.existsSync(cfg.backupDir)
      ? fs.readdirSync(cfg.backupDir, { withFileTypes: true })
        .filter((e) => e.isDirectory() && !e.isSymbolicLink() && NAME_RE.test(e.name))
        .map((e) => e.name)
      : [];
    const plan = planRetention(existing, { keepDaily: cfg.keepDaily, keepWeekly: cfg.keepWeekly, current: name });
    return {
      ok: true,
      dryRun: true,
      plan: {
        name,
        dir: path.join(cfg.backupDir, name),
        source: {
          dataDir: cfg.dataDir,
          uploads: fs.existsSync(cfg.uploadDir) ? listFiles(cfg.uploadDir).length : 0,
          addressKey: fs.existsSync(cfg.addressKeyPath) ? 'included' : 'absent'
        }
      },
      retention: { keepDaily: cfg.keepDaily, keepWeekly: cfg.keepWeekly, keep: plan.keep, remove: plan.remove },
      durationMs: Date.now() - started
    };
  }

  let built;
  try {
    built = buildSnapshot({ cfg, name });
  } catch (err) {
    // 失败只清理自己创建的 partial；已有备份一个都不动
    const partial = path.join(cfg.backupDir, `${PARTIAL_PREFIX}${name}`);
    if (fs.existsSync(partial)) {
      try { fs.rmSync(partial, { recursive: true, force: true }); } catch { /* 留给运维手工清理 */ }
    }
    throw err;
  }

  const retention = applyRetention(cfg, name);

  return {
    ok: true,
    dryRun: false,
    backup: {
      name,
      dir: built.dir,
      dbBytes: fs.statSync(path.join(built.dir, 'app.db')).size,
      uploads: { files: built.uploads.files, bytes: built.uploads.bytes },
      addressKey: built.manifest.source.addressKey,
      files: built.manifest.files.length
    },
    db: built.manifest.db,
    retention: { keepDaily: cfg.keepDaily, keepWeekly: cfg.keepWeekly, ...retention },
    durationMs: Date.now() - started
  };
}

function main() {
  const json = process.argv.includes('--json');
  try {
    const result = run();
    if (json) process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
    else if (result.dryRun) {
      console.log(`[backup] dry-run：将写入 ${result.plan.dir}`);
      console.log(`[backup] 数据 ${result.plan.source.dataDir} · uploads ${result.plan.source.uploads} 个 · 地址密钥 ${result.plan.source.addressKey}`);
      console.log(`[backup] 保留 ${result.retention.keepDaily} 天 / ${result.retention.keepWeekly} 周；将删除 ${result.retention.remove.length} 份：${result.retention.remove.join(', ') || '无'}`);
    } else {
      console.log(`[backup] 完成 ${result.backup.name} · ${result.backup.dbBytes} B · uploads ${result.backup.uploads.files} 个 · 地址密钥 ${result.backup.addressKey}`);
      console.log(`[backup] 表 ${Object.keys(result.db.tables).length} 张 · integrity=${result.db.integrity} · 清理 ${result.retention.removed.length} 份旧备份`);
    }
    process.exitCode = 0;
  } catch (err) {
    const payload = {
      ok: false,
      error: {
        code: err instanceof BackupError ? err.code : 'BACKUP_FAILED',
        message: err.message,
        detail: err.detail || null
      }
    };
    if (json) process.stdout.write(`${JSON.stringify(payload, null, 2)}\n`);
    else console.error(`[backup] 失败 ${payload.error.code}：${payload.error.message}`);
    process.exitCode = payload.error.code === 'BACKUP_FAILED' || payload.error.code === 'BACKUP_EXISTS' ? 3 : 2;
  }
}

if (require.main === module) main();

module.exports = {
  run,
  resolveConfig,
  parseArgs,
  planRetention,
  assertSafeBackupDir,
  parseKeep,
  stampOf,
  countTables,
  isInside,
  BackupError,
  DEFAULT_KEEP_DAILY,
  DEFAULT_KEEP_WEEKLY
};
