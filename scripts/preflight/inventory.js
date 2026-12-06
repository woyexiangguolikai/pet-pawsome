#!/usr/bin/env node
'use strict';

/**
 * 发布预检 · 适配器与配置盘点
 *
 * 只读：扫描源码、脚本与 PRD，判断每一项是「实现已有」「实现缺失」还是「仅缺配置」，
 * 并把本机环境变量的**存在性**（不读值、不落值）一并记录。
 *
 * 输出 docs/evidence/release-preflight-inventory.json。
 * 不连接微信、不读凭据内容、不上传任何东西。
 */

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..', '..');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');
const exists = (rel) => fs.existsSync(path.join(ROOT, rel));

/** 环境变量只取「是否非空」，绝不记录值 */
function present(name) {
  const v = process.env[name];
  return typeof v === 'string' && v.trim().length > 0;
}

function lineOf(text, needle) {
  const idx = text.indexOf(needle);
  if (idx < 0) return null;
  return text.slice(0, idx).split('\n').length;
}

function main() {
  const wx = read('server/src/wx.js');
  const app = read('server/src/app.js');
  const safety = read('server/src/safety.js');
  const config = read('server/src/config.js');
  const mpConfig = read('miniprogram/config.js');
  const projectConfig = JSON.parse(read('miniprogram/project.config.json'));
  const prd = read('南宁宠物生活服务小程序_PRD.md');

  const apiBase = (mpConfig.match(/apiBase:\s*'([^']+)'/) || [])[1] || '';
  const appid = projectConfig.appid || '';
  const templateIds = (mpConfig.match(/subscribeTmplIds:\s*\[([^\]]*)\]/) || [])[1].trim();

  const items = [
    {
      id: 'login',
      item: '微信登录（code → openid）',
      implementation: wx.includes('jscode2session') ? 'real' : 'missing',
      implementationEvidence: wx.includes('jscode2session') ? `server/src/wx.js:${lineOf(wx, 'jscode2session')}` : null,
      configuration: present('WX_APPID') && present('WX_SECRET') ? 'present' : 'missing',
      configurationKeys: ['WX_APPID', 'WX_SECRET'],
      gapType: present('WX_APPID') && present('WX_SECRET') ? 'evidence' : 'configuration',
      note: '代码有两分支：wx 走官方 jscode2session，mock 仅开发态且启动时拦截生产；未与真实 AppID 联调。'
    },
    {
      id: 'subscribe',
      item: '订阅消息（授权 + 发送）',
      implementation: app.includes('message/subscribe/send') ? 'real-unverified' : 'missing',
      implementationEvidence: app.includes('message/subscribe/send') ? `server/src/app.js:${lineOf(app, 'message/subscribe/send')}` : null,
      configuration: (present('WX_APPID') && present('WX_SECRET') && present('WX_TEMPLATE_HEALTH') && present('WX_TEMPLATE_ORDER') && present('WX_TEMPLATE_REVIEW')) ? 'present' : 'missing',
      configurationKeys: ['WX_APPID', 'WX_SECRET', 'WX_TEMPLATE_HEALTH', 'WX_TEMPLATE_ORDER', 'WX_TEMPLATE_REVIEW'],
      gapType: 'configuration',
      note: '真实分支按官方 subscribe/send 形态写好了 access_token 与 payload，但没有模板 ID、没有一次真实收件，字段是否通过审核未知。'
    },
    {
      id: 'text-moderation',
      item: '文本内容审核',
      implementation: safety.includes('msgSecCheck') ? 'real' : 'local-only',
      implementationEvidence: `server/src/safety.js:${lineOf(safety, 'localCheck')}`,
      configuration: 'missing',
      configurationKeys: ['MODERATION_PROVIDER（未定义）'],
      gapType: 'implementation',
      note: '默认是本地正则规则引擎（引流/辱骂/隐私/违法四类），不是微信 msgSecCheck；没有失败重试之外的平台判定。'
    },
    {
      id: 'image-moderation',
      item: '图片内容审核',
      implementation: safety.includes('imgSecCheck') ? 'real' : 'missing',
      implementationEvidence: `server/src/safety.js:${lineOf(safety, 'qrcode')}`,
      configuration: 'missing',
      configurationKeys: ['IMG_SEC_CHECK（未定义）'],
      gapType: 'implementation',
      note: '只有「文件名或标记像二维码就拦」的启发式，没有像素级检测；上传头像本身不过机审。'
    },
    {
      id: 'api-base',
      item: '小程序接口地址',
      implementation: 'n/a',
      implementationEvidence: 'miniprogram/config.js',
      configuration: /^https:\/\//.test(apiBase) ? 'present' : 'missing',
      configurationKeys: ['miniprogram/config.js → apiBase'],
      gapType: 'configuration',
      note: `当前为 ${apiBase || '空'}；project.config.json 的 urlCheck=false。真机与提审必须换成已在小程序后台配置的 https 域名。`
    },
    {
      id: 'legal-domains',
      item: '微信合法域名（request 域名白名单）',
      implementation: 'missing',
      implementationEvidence: null,
      configuration: 'missing',
      configurationKeys: ['小程序后台 → 开发管理 → 服务器域名'],
      gapType: 'configuration',
      note: '域名白名单只存在于小程序后台，仓库里没有、也无法从代码推断；未配置时真机请求会被平台拦截。'
    },
    {
      id: 'appid',
      item: '小程序 AppID',
      implementation: appid ? 'present' : 'missing',
      implementationEvidence: 'miniprogram/project.config.json',
      configuration: appid ? 'present' : 'missing',
      configurationKeys: ['miniprogram/project.config.json → appid'],
      gapType: appid ? 'evidence' : 'configuration',
      note: `仓库内为 ${appid || '空'}；是否已备案、是否与后端 WX_APPID 一致，需在小程序后台核对，本单不接触凭据。`
    },
    {
      id: 'templates',
      item: '订阅消息模板 ID',
      implementation: 'n/a',
      implementationEvidence: 'miniprogram/config.js、server/src/config.js',
      configuration: templateIds ? 'present' : 'missing',
      configurationKeys: ['subscribeTmplIds', 'WX_TEMPLATE_HEALTH', 'WX_TEMPLATE_ORDER', 'WX_TEMPLATE_REVIEW'],
      gapType: 'configuration',
      note: '小程序端 subscribeTmplIds 为空，服务端三个模板变量也未设置；三处必须一致，否则授权成功也发不出。'
    },
    {
      id: 'https',
      item: 'HTTPS 证书与接入层',
      implementation: 'missing',
      implementationEvidence: null,
      configuration: 'missing',
      configurationKeys: ['证书、反向代理、HSTS'],
      gapType: 'configuration',
      note: '仓库只提供 http 服务（app.js 直接 createServer），TLS 由部署层负责；本单不做远端部署。'
    },
    {
      id: 'devices',
      item: '真机与弱网',
      implementation: 'n/a',
      implementationEvidence: null,
      configuration: 'missing',
      configurationKeys: ['iOS / Android 测试机'],
      gapType: 'environment',
      note: '本机只有桌面浏览器与离线预览；375/390 截图不是真机证据。'
    },
    {
      id: 'retention',
      item: '留存期限、到期清理、保全例外签核',
      implementation: 'missing',
      implementationEvidence: null,
      configuration: 'missing',
      configurationKeys: ['法务 / 隐私负责人书面意见'],
      gapType: 'signoff',
      note: prd.includes('待确认') ? 'PRD 10.3 仍标【待确认】；未签核前不开放真实敏感数据。' : 'PRD 未见待确认标记，需人工复核签核件。'
    },
    {
      id: 'ops-sensitive',
      item: '运营敏感字段开关',
      implementation: 'real',
      implementationEvidence: `server/src/config.js:${lineOf(config, 'opsSensitiveAccess')}`,
      configuration: present('OPS_SENSITIVE_ACCESS') ? 'present' : 'missing',
      configurationKeys: ['OPS_SENSITIVE_ACCESS'],
      gapType: 'configuration',
      note: '默认关闭；开启需数据分类签核（PRD Q7），关闭时健康调阅一律 OPS_NOT_OPEN。'
    },
    {
      id: 'backup',
      item: '备份与还原',
      implementation: exists('scripts/preflight/backup-restore.js') ? 'real-rehearsed' : 'missing',
      implementationEvidence: 'scripts/preflight/backup-restore.js',
      configuration: 'missing',
      configurationKeys: ['定时备份、异地留存、演练频率'],
      gapType: 'configuration',
      note: '脚本与本地演练已有；生产环境的定时任务、保留周期与异地副本未配置。'
    },
    {
      id: 'observability',
      item: '日志采集与告警',
      implementation: 'missing',
      implementationEvidence: null,
      configuration: 'missing',
      configurationKeys: ['stdout 采集、反代 access log、告警'],
      gapType: 'implementation',
      note: '应用只写 stdout 与本地表；未部署，未验证线上日志脱敏与告警链路。'
    }
  ];

  const counts = {
    total: items.length,
    implementationMissing: items.filter((i) => i.gapType === 'implementation').length,
    configurationMissing: items.filter((i) => i.gapType === 'configuration').length,
    environmentMissing: items.filter((i) => i.gapType === 'environment').length,
    signoffMissing: items.filter((i) => i.gapType === 'signoff').length,
    evidenceOnly: items.filter((i) => i.gapType === 'evidence').length
  };

  const report = {
    at: new Date().toISOString(),
    node: process.version,
    platform: `${os.platform()} ${os.release()}`,
    scope: '静态盘点 + 环境变量存在性；不读凭据值、不连接微信、不做远端部署',
    counts,
    items
  };

  const outDir = path.join(ROOT, 'docs', 'evidence');
  fs.mkdirSync(outDir, { recursive: true });
  fs.writeFileSync(path.join(outDir, 'release-preflight-inventory.json'), JSON.stringify(report, null, 2));

  for (const i of items) {
    const flag = i.gapType === 'evidence' ? '·' : '!';
    console.log(`${flag} ${i.item.padEnd(28)} 实现=${String(i.implementation).padEnd(15)} 配置=${String(i.configuration).padEnd(8)} 缺口=${i.gapType}`);
  }
  console.log(`\n[inventory] 共 ${counts.total} 项：实现缺失 ${counts.implementationMissing}、配置缺失 ${counts.configurationMissing}、环境缺失 ${counts.environmentMissing}、签核缺失 ${counts.signoffMissing}、仅缺证据 ${counts.evidenceOnly}`);
  console.log('[inventory] → docs/evidence/release-preflight-inventory.json');
}

main();
