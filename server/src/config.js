'use strict';

const path = require('node:path');

const ROOT = path.resolve(__dirname, '..', '..');

const DEFAULTS = {
  nodeEnv: 'development',
  host: '127.0.0.1',
  port: 8787,
  // 运行期数据：SQLite 与头像上传，均已 .gitignore
  dataDir: path.join(ROOT, 'server', 'data'),
  authMode: 'wx',
  allowMockAuth: false,
  wxAppId: '',
  wxSecret: '',
  // 订阅消息模板 ID：缺省即视为「未开通订阅消息」，只走站内消息
  wxTemplateHealth: '',
  wxTemplateOrder: '',
  wxTemplateReview: '',
  sessionTtlDays: 30,
  maxAvatarBytes: 2 * 1024 * 1024,
  // DEV12：社区图片单张硬上限（PRD 10MB/张）。wechat 模式下另受机审 1MB 限制约束
  maxImageBytes: 10 * 1024 * 1024,
  // 未被任何帖子引用的图片保留多久（小时）；0 或负值由 uploads.js 回落到 24
  uploadOrphanTtlHours: 24,
  requestTimeoutMs: 8000,
  // 后台扫描节拍：提醒到点、订单时限、内容重试共用。默认 1 分钟。
  sweepIntervalMs: 60 * 1000,
  // 运营敏感字段访问：需数据分类签核后才可开启（产品决定 Q7）
  opsSensitiveAccess: false,
  // 内容安全：local = 本地规则适配器（默认）；wechat = 微信 msgSecCheck / imgSecCheck
  moderationMode: 'local',
  // 微信内容安全场景值：1 资料 2 评论 3 论坛 4 社交日志
  moderationScene: 3,
  moderationTimeoutMs: 3000,
  // 结构化日志与告警（DEV10 follow-up）：告警默认写数据目录下的 logs/alerts.jsonl
  logLevel: 'info',
  alertFile: '',
  alertWebhookUrl: '',
  alertWebhookTimeoutMs: 3000,
  // 首次部署引导：仅在没有任何运营账号时创建管理员，之后应清空这两个变量
  opsBootstrapLogin: '',
  opsBootstrapPassword: '',
  opsBootstrapName: ''
};

function loadConfig(env = process.env, overrides = {}) {
  const cfg = { ...DEFAULTS };

  if (env.NODE_ENV) cfg.nodeEnv = env.NODE_ENV;
  if (env.HOST) cfg.host = env.HOST;
  if (env.PORT) cfg.port = Number(env.PORT);
  if (env.DATA_DIR) cfg.dataDir = path.resolve(env.DATA_DIR);
  if (env.AUTH_MODE) cfg.authMode = String(env.AUTH_MODE).trim().toLowerCase();
  if (env.WX_APPID) cfg.wxAppId = String(env.WX_APPID).trim();
  if (env.WX_SECRET) cfg.wxSecret = String(env.WX_SECRET).trim();
  if (env.WX_TEMPLATE_HEALTH) cfg.wxTemplateHealth = String(env.WX_TEMPLATE_HEALTH).trim();
  if (env.WX_TEMPLATE_ORDER) cfg.wxTemplateOrder = String(env.WX_TEMPLATE_ORDER).trim();
  if (env.WX_TEMPLATE_REVIEW) cfg.wxTemplateReview = String(env.WX_TEMPLATE_REVIEW).trim();
  // 运维配置下限 1 秒：低于此值视为写法错误，避免把库扫成空转
  if (env.SWEEP_INTERVAL_MS) {
    const raw = Number(env.SWEEP_INTERVAL_MS);
    if (Number.isFinite(raw) && raw > 0) cfg.sweepIntervalMs = Math.max(1000, Math.floor(raw));
  }
  cfg.allowMockAuth = env.ALLOW_MOCK_AUTH === '1' || String(env.ALLOW_MOCK_AUTH).toLowerCase() === 'true';
  cfg.opsSensitiveAccess = env.OPS_SENSITIVE_ACCESS === '1' || String(env.OPS_SENSITIVE_ACCESS).toLowerCase() === 'true';
  if (env.OPS_BOOTSTRAP_LOGIN) cfg.opsBootstrapLogin = String(env.OPS_BOOTSTRAP_LOGIN).trim().toLowerCase();
  if (env.OPS_BOOTSTRAP_PASSWORD) cfg.opsBootstrapPassword = String(env.OPS_BOOTSTRAP_PASSWORD);
  if (env.OPS_BOOTSTRAP_NAME) cfg.opsBootstrapName = String(env.OPS_BOOTSTRAP_NAME).trim();

  if (env.MODERATION_MODE) cfg.moderationMode = String(env.MODERATION_MODE).trim().toLowerCase();
  if (env.MODERATION_SCENE) {
    const scene = Number(env.MODERATION_SCENE);
    if (Number.isInteger(scene) && scene >= 1 && scene <= 4) cfg.moderationScene = scene;
  }
  if (env.MODERATION_TIMEOUT_MS) {
    const raw = Number(env.MODERATION_TIMEOUT_MS);
    // 下限 200ms 防误配成 0 直接全量超时；上限 15s 不超过一次请求的生命周期
    if (Number.isFinite(raw) && raw > 0) cfg.moderationTimeoutMs = Math.min(15000, Math.max(200, Math.floor(raw)));
  }
  if (env.LOG_LEVEL) cfg.logLevel = String(env.LOG_LEVEL).trim().toLowerCase();
  if (env.ALERT_FILE) cfg.alertFile = path.resolve(env.ALERT_FILE);
  if (env.ALERT_WEBHOOK_URL) cfg.alertWebhookUrl = String(env.ALERT_WEBHOOK_URL).trim();
  if (env.ALERT_WEBHOOK_TIMEOUT_MS) {
    const raw = Number(env.ALERT_WEBHOOK_TIMEOUT_MS);
    if (Number.isFinite(raw) && raw > 0) cfg.alertWebhookTimeoutMs = Math.min(10000, Math.max(200, Math.floor(raw)));
  }
  if (env.UPLOAD_MAX_IMAGE_MB) {
    const mb = Number(env.UPLOAD_MAX_IMAGE_MB);
    if (Number.isFinite(mb) && mb > 0) cfg.maxImageBytes = Math.min(20, mb) * 1024 * 1024;
  }
  if (env.UPLOAD_ORPHAN_TTL_HOURS) {
    const hours = Number(env.UPLOAD_ORPHAN_TTL_HOURS);
    if (Number.isFinite(hours) && hours > 0) cfg.uploadOrphanTtlHours = Math.min(168, Math.floor(hours));
  }

  Object.assign(cfg, overrides);
  cfg.dbPath = cfg.dbPath || path.join(cfg.dataDir, 'app.db');
  cfg.uploadDir = cfg.uploadDir || path.join(cfg.dataDir, 'uploads');
  cfg.alertFile = cfg.alertFile || path.join(cfg.dataDir, 'logs', 'alerts.jsonl');

  assertSafe(cfg);
  return cfg;
}

/**
 * 模拟登录只允许出现在开发态，且必须显式开启。
 * 这条校验在启动时执行，避免 demo 身份进入生产。
 */
function assertSafe(cfg) {
  if (!['wx', 'mock'].includes(cfg.authMode)) {
    throw new Error(`AUTH_MODE 只能是 wx 或 mock，当前为 ${cfg.authMode}`);
  }
  if (cfg.authMode === 'mock') {
    if (cfg.nodeEnv === 'production') {
      throw new Error('拒绝启动：生产环境（NODE_ENV=production）禁止 AUTH_MODE=mock');
    }
    if (!cfg.allowMockAuth) {
      throw new Error('拒绝启动：AUTH_MODE=mock 需同时设置 ALLOW_MOCK_AUTH=1');
    }
  }
  if (!['local', 'wechat'].includes(cfg.moderationMode)) {
    throw new Error(`MODERATION_MODE 只能是 local 或 wechat，当前为 ${cfg.moderationMode}`);
  }
  if (!['debug', 'info', 'warn', 'error'].includes(cfg.logLevel)) {
    throw new Error(`LOG_LEVEL 只能是 debug / info / warn / error，当前为 ${cfg.logLevel}`);
  }
}

module.exports = { loadConfig, ROOT };
