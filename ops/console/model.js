/**
 * 运营控制台的纯逻辑：表单校验、时间格式化、拒绝原因文案。
 * 不碰 DOM，浏览器与 node 测试共用（UMD）。
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.OpsModel = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  var REASON_MIN = 5;
  var REASON_MAX = 300;

  var KIND_LABELS = {
    report: '举报',
    appeal: '申诉',
    dispute: '争议',
    abnormal_order: '异常单'
  };

  var DENIALS = {
    OPS_NOT_OPEN: '数据分类未签核，敏感字段访问未开放',
    CASE_CLOSED: '工单已结束，授权已失效',
    CASE_NOT_ASSIGNED: '请先认领工单再调阅',
    CASE_ASSIGNED: '该工单已由他人认领，需管理员改派',
    CASE_DECIDED: '该工单已有处置结论',
    NO_CARE_LINK: '本工单不涉及照护核实，健康资料不可调阅',
    CARE_LINK_MISSING: '工单对应的订单不存在，无法确认照护关系',
    CARE_NOT_STARTED: '订单尚未进入履约，无法确认照护核实需要',
    SUBJECT_MISMATCH: '工单与调阅对象不匹配',
    SCOPE_MISMATCH: '本工单事项与该订单无关',
    FIELD_UNKNOWN: '不支持的字段'
  };

  function kindLabel(kind) {
    return KIND_LABELS[kind] || kind || '';
  }

  function validateDecision(action, reason) {
    var fields = {};
    if (!action) fields.action = '请选择处置方式';
    var text = String(reason == null ? '' : reason).trim();
    var len = Array.from(text).length;
    if (len < REASON_MIN) fields.reason = '请填写至少 ' + REASON_MIN + ' 个字的理由';
    else if (len > REASON_MAX) fields.reason = '理由最多 ' + REASON_MAX + ' 个字';
    return { ok: Object.keys(fields).length === 0, fields: fields };
  }

  function validateSanction(type, reason, days) {
    var fields = validateDecision('x', reason).fields;
    if (!type) fields.type = '请选择处置方式';
    if (type === 'restrict') {
      var n = Number(days);
      if (!isFinite(n) || n < 1 || n > 30) fields.days = '限制天数需在 1–30 之间';
    }
    delete fields.action;
    return { ok: Object.keys(fields).length === 0, fields: fields };
  }

  /** 固定按 Asia/Shanghai 输出，避免复验时区差异 */
  function formatTime(iso) {
    if (!iso) return '—';
    var ms = Date.parse(iso);
    if (!isFinite(ms)) return '—';
    var d = new Date(ms + 8 * 60 * 60 * 1000);
    var p = function (n) { return String(n).padStart(2, '0'); };
    return p(d.getUTCMonth() + 1) + '-' + p(d.getUTCDate()) + ' ' + p(d.getUTCHours()) + ':' + p(d.getUTCMinutes());
  }

  /** 队列时长：小时数，超过 24 显示「n 天」 */
  function ageText(iso, nowMs) {
    var ms = Date.parse(iso);
    if (!isFinite(ms)) return '—';
    var diff = Math.max(0, (nowMs || Date.now()) - ms);
    var hours = Math.floor(diff / 3600000);
    if (hours < 1) return '刚刚';
    if (hours < 24) return hours + ' 小时';
    return Math.floor(hours / 24) + ' 天';
  }

  function denialHint(code) {
    return DENIALS[code] || '无权调阅';
  }

  function decisionSummary(decision) {
    if (!decision) return '待处理';
    return decision.label || decision.action || '已处理';
  }

  return {
    KIND_LABELS: KIND_LABELS,
    REASON_MIN: REASON_MIN,
    REASON_MAX: REASON_MAX,
    kindLabel: kindLabel,
    validateDecision: validateDecision,
    validateSanction: validateSanction,
    formatTime: formatTime,
    ageText: ageText,
    denialHint: denialHint,
    decisionSummary: decisionSummary
  };
});
