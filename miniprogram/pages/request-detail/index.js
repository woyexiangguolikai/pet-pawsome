const api = require('../../utils/api');

Page({
  data: {
    top: 20,
    id: '',
    loading: true,
    error: '',
    viewer: 'guest',
    request: null,
    applicants: [],
    myApp: null,
    address: null,
    message: '',
    applying: false,
    actionError: ''
  },

  onLoad(query) {
    this.setData({ id: (query && query.id) || '', top: getApp().globalData.statusBarHeight });
  },

  onShow() {
    if (this.data.id) this.load();
  },

  load() {
    const seq = (this._seq = (this._seq || 0) + 1);
    const app = getApp();
    const signed = Boolean(app.globalData.user);
    this.setData({ loading: true, error: '' });

    api.get(`/api/services/requests/${this.data.id}`, { auth: signed })
      .then((res) => {
        if (seq !== this._seq) return;
        this.setData({
          loading: false,
          viewer: res.viewer,
          request: res.request,
          // 详情接口已按当前授权裁剪：这里只负责按 canRead 渲染，不自行拼接门牌
          address: res.address || null
        });
        if (res.viewer === 'owner') this.loadApplicants(seq);
        else if (signed) this.loadMine(seq);
      })
      .catch((err) => {
        if (seq !== this._seq) return;
        this.setData({ loading: false, error: err.message || '加载失败', address: null });
      });
  },

  loadApplicants(seq) {
    api.get(`/api/requests/${this.data.id}/applications`)
      .then((res) => {
        if (seq !== this._seq) return;
        this.setData({ applicants: res.items || [] });
      })
      .catch(() => { /* 申请人列表失败不阻塞详情 */ });
  },

  loadMine(seq) {
    api.get('/api/applications/mine')
      .then((res) => {
        if (seq !== this._seq) return;
        const mine = (res.items || []).find((a) => a.requestId === this.data.id);
        this.setData({ myApp: mine || null });
      })
      .catch(() => { /* 我的申请读取失败不阻塞详情 */ });
  },

  onMessage(e) {
    this.setData({ message: e.detail.value, actionError: '' });
  },

  apply() {
    const app = getApp();
    if (!app.globalData.user) {
      wx.navigateTo({ url: `/pages/login/index?from=request&id=${this.data.id}` });
      return;
    }
    if (this.data.applying) return;
    this.setData({ applying: true, actionError: '' });
    api.post(`/api/requests/${this.data.id}/applications`, { message: this.data.message })
      .then(() => {
        this.setData({ applying: false, message: '' });
        wx.showToast({ title: '已申请', icon: 'none' });
        this.load();
      })
      .catch((err) => {
        this.setData({ applying: false, actionError: err.message || '申请失败' });
      });
  },

  withdraw() {
    wx.showModal({
      title: '撤回申请',
      content: '撤回后可以再申请一次，第二次撤回就不能再申请了。',
      success: (res) => {
        if (!res.confirm) return;
        api.del(`/api/requests/${this.data.id}/applications`)
          .then(() => this.load())
          .catch((err) => this.setData({ actionError: err.message || '撤回失败' }));
      }
    });
  },

  select(e) {
    const { id, name } = e.currentTarget.dataset;
    wx.showModal({
      title: `选择 ${name}`,
      content: '选定后需求进入已确认，对方会收到通知，其他申请自动关闭。平台不收款，费用由双方线下交接。',
      success: (res) => {
        if (!res.confirm) return;
        api.post(`/api/requests/${this.data.id}/select`, {
          applicationId: id,
          idemKey: `${this.data.id}:${id}`
        })
          .then(() => {
            wx.showToast({ title: '已确认', icon: 'none' });
            this.load();
          })
          .catch((err) => this.setData({ actionError: err.message || '选人失败' }));
      }
    });
  },

  closeRequest() {
    wx.showModal({
      title: '关闭需求',
      content: '关闭后所有申请都会结束，且不可恢复。',
      success: (res) => {
        if (!res.confirm) return;
        api.post(`/api/requests/${this.data.id}/close`, {})
          .then(() => this.load())
          .catch((err) => this.setData({ actionError: err.message || '关闭失败' }));
      }
    });
  },

  // 两个入口都保留：订单详情看状态与互评，会话页做信息撮合
  openOrder() {
    wx.navigateTo({ url: `/pages/order-detail/index?id=${this.data.id}` });
  },

  openChat() {
    wx.navigateTo({ url: `/pages/order-chat/index?id=${this.data.id}` });
  },

  onBack() {
    wx.navigateBack();
  }
});
