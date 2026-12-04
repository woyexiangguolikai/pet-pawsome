const api = require('../../utils/api');
const session = require('../../utils/session');

const REASONS = ['违法违规', '骚扰', '隐私泄露', '站外引流', '其他'];

Page({
  data: {
    top: 20,
    targetType: 'post',
    targetId: '',
    reasons: REASONS,
    reasonIndex: -1,
    note: '',
    noteLen: 0,
    evidence: [],
    submitting: false,
    errors: {},
    deduped: false,
    done: false
  },

  onLoad(query) {
    this.setData({
      top: getApp().globalData.statusBarHeight,
      targetType: (query && query.target) || 'post',
      targetId: (query && query.id) || ''
    });
  },

  onReason(e) {
    this.setData({ reasonIndex: Number(e.detail.value), 'errors.reason': '' });
  },

  onNote(e) {
    const v = e.detail.value;
    this.setData({ note: v, noteLen: Array.from(v).length, 'errors.note': '' });
  },

  onAddEvidence() {
    const room = 3 - this.data.evidence.length;
    if (room <= 0) return;
    wx.chooseMedia({
      count: room,
      mediaType: ['image'],
      success: (res) => {
        const files = res.tempFiles.map((f) => f.tempFilePath);
        this.setData({ evidence: this.data.evidence.concat(files).slice(0, 3) });
      }
    });
  },

  onRemoveEvidence(e) {
    const index = Number(e.currentTarget.dataset.index);
    const next = this.data.evidence.slice();
    next.splice(index, 1);
    this.setData({ evidence: next });
  },

  onSubmit() {
    if (this.data.submitting) return;
    if (this.data.reasonIndex < 0) {
      this.setData({ 'errors.reason': '请选择举报原因' });
      return;
    }
    this.setData({ submitting: true, errors: {} });
    session.ensureLogin({ reason: '登录后可提交举报' }).then(() => {
      const body = {
        targetType: this.data.targetType,
        targetId: this.data.targetId,
        reason: REASONS[this.data.reasonIndex],
        note: this.data.note,
        evidence: this.data.evidence.map((url) => ({ url }))
      };
      api.post('/api/reports', body)
        .then((res) => {
          this.setData({ submitting: false, done: true, deduped: Boolean(res.deduped) });
        })
        .catch((err) => {
          this.setData({ submitting: false, errors: err.fields || {} });
          wx.showToast({ title: err.message || '提交失败', icon: 'none' });
        });
    }).catch(() => this.setData({ submitting: false }));
  },

  onBack() {
    wx.navigateBack();
  }
});
