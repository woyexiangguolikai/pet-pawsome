'use strict';

/**
 * 告警接收端自检（DEV10 follow-up）。
 *
 * 用途：在目标环境确认「结构化日志 → 告警文件 / webhook」这条链路通，
 * 并把结果写成可归档的 JSON。只发一条测试告警，不读业务数据、不需要微信凭据。
 *
 * 用法：
 *   node scripts/ops/alert-sink-check.js
 *   node scripts/ops/alert-sink-check.js --file /var/lib/pet-pawsome/logs/alerts.jsonl \
 *        --webhook https://hooks.example.com/xxx --json docs/evidence/dev10-alert-sink.json
 *
 * 退出码：0 = 文件写入成功且 webhook（若配置）成功；1 = 有失败项；2 = 参数错误。
 */

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createAlertSink } = require('../../server/src/logger');

function argOf(name) {
  const i = process.argv.indexOf(name);
  return i > -1 && process.argv[i + 1] ? process.argv[i + 1] : '';
}

async function main() {
  const file = argOf('--file') || process.env.ALERT_FILE
    || path.join(os.tmpdir(), 'pet-pawsome-alert-check', 'alerts.jsonl');
  const webhook = argOf('--webhook') || process.env.ALERT_WEBHOOK_URL || '';
  const out = argOf('--json');

  const sink = createAlertSink({ file, webhookUrl: webhook, timeoutMs: 3000 });
  const before = fs.existsSync(file) ? fs.readFileSync(file, 'utf8').trim().split('\n').filter(Boolean).length : 0;

  await sink.send({
    level: 'info',
    code: 'ALERT_SINK_SELFTEST',
    message: '告警接收端自检（合成数据） 13800138000',
    context: {
      address: '南宁市青秀区凤岭南路 12 号 3 栋 501',
      token: 'self-test-token',
      note: '此条用于验证脱敏与落盘'
    }
  });

  const lines = fs.existsSync(file) ? fs.readFileSync(file, 'utf8').trim().split('\n').filter(Boolean) : [];
  const last = lines.length ? JSON.parse(lines[lines.length - 1]) : null;
  const redacted = Boolean(last)
    && last.context.address === '[redacted]'
    && last.context.token === '[redacted]'
    && !String(last.message).includes('13800138000');

  // 证据里不留本机绝对路径：家目录下折叠为 <home>/…/<文件名>，其余原样保留便于运维核对
  const normalized = String(file).replace(/\\/g, '/');
  const home = os.homedir().replace(/\\/g, '/');
  const displayPath = normalized.startsWith(home)
    ? `<home>/…/${path.basename(file)}`
    : normalized;

  const result = {
    ok: Boolean(last) && redacted && (sink.stats.fileFailures === 0) && (!webhook || sink.stats.webhookFailures === 0),
    checkAt: new Date().toISOString(),
    file: { path: displayPath, appended: lines.length - before, failures: sink.stats.fileFailures },
    webhook: {
      configured: Boolean(webhook),
      sent: sink.stats.webhookSent,
      failures: sink.stats.webhookFailures
    },
    redaction: { applied: redacted, sample: last ? last.context : null },
    note: '合成值自检；不含真实用户数据'
  };

  if (out) {
    fs.mkdirSync(path.dirname(path.resolve(out)), { recursive: true });
    fs.writeFileSync(path.resolve(out), `${JSON.stringify(result, null, 2)}\n`, 'utf8');
  }

  process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
  process.exitCode = result.ok ? 0 : 1;
}

main().catch((err) => {
  process.stdout.write(`${JSON.stringify({ ok: false, error: (err && err.message) || 'failed' }, null, 2)}\n`);
  process.exitCode = 1;
});
