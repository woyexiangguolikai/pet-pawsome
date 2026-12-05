const api = require('../../utils/api');

Page({
  data: {
    top: 20,
    id: '',
    loading: true,
    error: '',
    order: null,
    busy: false,
    actionError: '',
    cancelOpen: false,
    cancelReason: '',
    objectOpen: false,
    objectionReason: '',
    stars: [1, 2, 3, 4, 5]
  },

  onLoad(query) {
    this.setData({ id: (query && query.id) || '', top: getApp().globalData.statusBarHeight });
  },

  onShow() {
    if (this.data.id) this.load();
  },

  load() {
    const seq = (this._seq = (this._seq || 0) + 1);
    this.setData({ loading: true, error: '' });
    api.get(`/api/orders/${this.data.id}`)
      .then((res) => {
        if (seq !== this._seq) return;
        this.setData({ loading: false, order: res.order, busy: false });
      })
      .catch((err) => {
        if (seq !== this._seq) return;
        this.setData({ loading: false, error: err.message || '加载失败', busy: false });
      });
  },

  act(path, body, okText) {
    if (this.data.busy) return;
    this.setData({ busy: true, actionError: '' });
    api.post(`/api/orders/${this.data.id}${path}`, body || {})
      .then(() => {
        if (okText) wx.showToast({ title: okText, icon: 'none' });
        this.setData({ cancelOpen: false, cancelReason: '', objectOpen: false, objectionReason: '' });
        this.load();
      })
      .catch((err) => {
        this.setData({ busy: false, actionError: err.message || '操作失败' });
      });
  },

  start() {
    wx.showModal({
      title: '开始履约',
      content: '确认服务已经开始？开始后双方都可以申请完成。',
      success: (res) => { if (res.confirm) this.act('/start', {}, '已开始'); }
    });
  },

  complete() {
    wx.showModal({
      title: '申请完成',
      content: '对方确认后订单才会变为已完成；24 小时无异议将自动完成。',
      success: (res) => { if (res.confirm) this.act('/complete', {}, '已申请完成'); }
    });
  },

  confirmComplete() {
    wx.showModal({
      title: '确认完成',
      content: '确认后订单进入已完成，双方 7 天内可互评。',
      success: (res) => { if (res.confirm) this.act('/complete/confirm', {}, '已完成'); }
    });
  },

  toggleObject() {
    this.setData({ objectOpen: !this.data.objectOpen, actionError: '' });
  },

  onObjection(e) {
    this.setData({ objectionReason: e.detail.value });
  },

  submitObjection() {
    this.act('/complete/object', { reason: this.data.objectionReason }, '已提出异议');
  },

  toggleCancel() {
    this.setData({ cancelOpen: !this.data.cancelOpen, actionError: '' });
  },

  onCancelReason(e) {
    this.setData({ cancelReason: e.detail.value });
  },

  submitCancel() {
    const reason = (this.data.cancelReason || '').trim();
    if (!reason) {
      this.setData({ actionError: '请填写取消原因' });
      return;
    }
    this.act('/cancel', { reason }, '已发起取消');
  },

  consent() {
    wx.showModal({
      title: '同意取消',
      content: '同意后订单立即取消，双方 7 天内可互评。',
      success: (res) => { if (res.confirm) this.act('/cancel/consent', {}, '已取消'); }
    });
  },

  refuse() {
    wx.showModal({
      title: '拒绝取消',
      content: '拒绝后订单保持当前状态，对方可以再协商。',
      success: (res) => { if (res.confirm) this.act('/cancel/refuse', {}, '已拒绝'); }
    });
  },

  openChat() {
    wx.navigateTo({
      url: `/pages/order-chat/index?id=${this.data.id}`,
      fail: () => wx.showToast({ title: '会话页未随本分支发布', icon: 'none' })
    });
  },

  openReview() {
    wx.navigateTo({ url: `/pages/review/index?id=${this.data.id}` });
  },

  openProfile(e) {
    const id = e.currentTarget.dataset.id;
    if (!id) return;
    wx.navigateTo({ url: `/pages/profile/index?id=${id}` });
  },

  onBack() {
    wx.navigateBack();
  }
});
