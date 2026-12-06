'use strict';

/**
 * 健康检查探针（DEV11）。
 *
 * 只问一个问题：本机 API 现在能不能正常应答。供 systemd、监控、冒烟脚本调用。
 *
 * 边界：
 *   - 默认只允许环回地址。指向其它主机需要显式 `--allow-remote`，避免验收脚本在不知情时触网；
 *   - 只读 `/health`，不发凭据、不带 token、不写库；
 *   - 输出不含主机名之外的任何环境信息，超时与错误码按退出码返回。
 *
 * 用法：
 *   node scripts/ops/healthcheck.js
 *   node scripts/ops/healthcheck.js --base-url=http://127.0.0.1:8787 --expect-schema=1 --json
 *   node scripts/ops/healthcheck.js --allow-remote --base-url=https://staging.example.com   # 需显式允许
 */

const DEFAULT_BASE = 'http://127.0.0.1:8787';
const LOOPBACK = new Set(['127.0.0.1', 'localhost', '::1', '[::1]']);

class HealthError extends Error {
  constructor(code, message) {
    super(message);
    this.code = code;
  }
}

function parseArgs(argv) {
  const args = { baseUrl: DEFAULT_BASE, timeoutMs: 3000, expectSchema: null, json: false, allowRemote: false };
  for (const raw of argv) {
    if (raw === '--json') { args.json = true; continue; }
    if (raw === '--allow-remote') { args.allowRemote = true; continue; }
    const m = /^--([a-z-]+)=(.*)$/.exec(raw);
    if (!m) continue;
    const [, key, value] = m;
    if (key === 'base-url') args.baseUrl = value;
    else if (key === 'timeout') args.timeoutMs = Number(value);
    else if (key === 'expect-schema') args.expectSchema = Number(value);
  }
  if (!Number.isFinite(args.timeoutMs) || args.timeoutMs <= 0) {
    throw new HealthError('CONFIG_INVALID', `--timeout 必须是正数毫秒（收到 ${args.timeoutMs}）`);
  }
  if (args.expectSchema !== null && !Number.isInteger(args.expectSchema)) {
    throw new HealthError('CONFIG_INVALID', `--expect-schema 必须是整数（收到 ${args.expectSchema}）`);
  }
  return args;
}

function assertAllowedTarget(baseUrl, allowRemote) {
  let url;
  try {
    url = new URL(baseUrl);
  } catch {
    throw new HealthError('CONFIG_INVALID', `--base-url 不是合法 URL：${baseUrl}`);
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new HealthError('CONFIG_INVALID', `只支持 http/https（收到 ${url.protocol}）`);
  }
  if (!allowRemote && !LOOPBACK.has(url.hostname)) {
    throw new HealthError('REMOTE_TARGET_REFUSED', `默认只探环回地址，拒绝 ${url.hostname}；确需探远端请加 --allow-remote`);
  }
  return url;
}

async function checkHealth({ baseUrl, timeoutMs, expectSchema }) {
  const url = new URL('/health', baseUrl);
  const started = Date.now();
  const checks = [];

  let res;
  try {
    res = await fetch(url, { signal: AbortSignal.timeout(timeoutMs), headers: { accept: 'application/json' } });
  } catch (err) {
    const timeout = err && (err.name === 'TimeoutError' || err.name === 'AbortError');
    return {
      ok: false,
      status: null,
      latencyMs: Date.now() - started,
      checks: [{ name: 'reachable', pass: false, detail: timeout ? `超时 ${timeoutMs} ms` : String(err && err.message) }],
      error: { code: timeout ? 'TIMEOUT' : 'UNREACHABLE', message: timeout ? `探针超时 ${timeoutMs} ms` : '无法连接' }
    };
  }

  const latencyMs = Date.now() - started;
  const text = await res.text();
  let body = null;
  try { body = JSON.parse(text); } catch { /* 非 JSON 只报状态码 */ }

  checks.push({ name: 'status-200', pass: res.status === 200, detail: `HTTP ${res.status}` });
  checks.push({ name: 'body.ok', pass: Boolean(body && body.ok === true), detail: body ? `ok=${body.ok}` : '响应不是 JSON' });

  const schema = body && body.schemaVersion;
  if (expectSchema !== null) {
    checks.push({ name: 'schema-version', pass: schema === expectSchema, detail: `期望 ${expectSchema}，实际 ${schema}` });
  } else {
    checks.push({ name: 'schema-version', pass: Number.isInteger(schema), detail: `schemaVersion=${schema}` });
  }

  const failed = checks.filter((c) => !c.pass);
  return {
    ok: failed.length === 0,
    status: res.status,
    latencyMs,
    checks,
    ...(failed.length ? { error: { code: 'UNHEALTHY', message: failed.map((c) => c.name).join(', ') } } : {})
  };
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  let result;
  try {
    assertAllowedTarget(args.baseUrl, args.allowRemote);
    result = await checkHealth(args);
  } catch (err) {
    const payload = { ok: false, error: { code: err instanceof HealthError ? err.code : 'INTERNAL', message: err.message } };
    if (args.json) process.stdout.write(`${JSON.stringify(payload, null, 2)}\n`);
    else console.error(`[healthcheck] 失败 ${payload.error.code}：${payload.error.message}`);
    process.exitCode = 2;
    return;
  }

  if (args.json) process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
  else if (result.ok) console.log(`[healthcheck] ok · HTTP ${result.status} · ${result.latencyMs} ms`);
  else console.error(`[healthcheck] 不健康：${(result.error && result.error.message) || '未知'}`);
  process.exitCode = result.ok ? 0 : 1;
}

if (require.main === module) main();

module.exports = { checkHealth, parseArgs, assertAllowedTarget, HealthError, DEFAULT_BASE };
