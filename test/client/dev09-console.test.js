'use strict';

/**
 * 运营控制台纯逻辑（ops/console/model.js）：
 * 表单校验、时间格式、拒绝文案。DOM 渲染不在本文件覆盖范围。
 */

const test = require('node:test');
const assert = require('node:assert');
const M = require('../../ops/console/model.js');

test('D09-C1 处置校验：必须选动作且理由 5–300 字', () => {
  assert.equal(M.validateDecision('', '理由足够长').fields.action, '请选择处置方式');

  const short = M.validateDecision('block_content', '太短');
  assert.equal(short.ok, false);
  assert.match(short.fields.reason, /至少 5 个字/);

  const ok = M.validateDecision('block_content', '内容含辱骂，按规则屏蔽');
  assert.equal(ok.ok, true);
  assert.deepEqual(ok.fields, {});

  const long = M.validateDecision('block_content', '字'.repeat(301));
  assert.equal(long.ok, false);
  assert.match(long.fields.reason, /最多 300/);
});

test('D09-C2 账号处置校验：限制天数 1–30，理由必填', () => {
  assert.equal(M.validateSanction('', '理由足够长', 7).fields.type, '请选择处置方式');
  assert.match(M.validateSanction('restrict', '理由足够长', 0).fields.days, /1–30/);
  assert.match(M.validateSanction('restrict', '理由足够长', 31).fields.days, /1–30/);
  assert.equal(M.validateSanction('restrict', '连续发布广告', 7).ok, true);
  assert.equal(M.validateSanction('warn', '首次违规警告', 7).ok, true);
});

test('D09-C3 时间与时长按 Asia/Shanghai 输出', () => {
  assert.equal(M.formatTime('2026-12-05T06:30:00.000Z'), '12-05 14:30');
  assert.equal(M.formatTime(''), '—');
  assert.equal(M.formatTime('not-a-date'), '—');

  const now = Date.parse('2026-12-05T15:00:00+08:00');
  assert.equal(M.ageText('2026-12-05T14:40:00+08:00', now), '刚刚');
  assert.equal(M.ageText('2026-12-05T11:00:00+08:00', now), '4 小时');
  assert.equal(M.ageText('2026-12-03T15:00:00+08:00', now), '2 天');
});

test('D09-C4 拒绝文案与工单类型可读名', () => {
  assert.equal(M.denialHint('CASE_NOT_ASSIGNED'), '请先认领工单再调阅');
  assert.equal(M.denialHint('NO_CASE'), '无权调阅');
  assert.equal(M.kindLabel('abnormal_order'), '异常单');
  assert.equal(M.decisionSummary(null), '待处理');
  assert.equal(M.decisionSummary({ label: '维持内容，不处置' }), '维持内容，不处置');
});
