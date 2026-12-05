const api = require('../../utils/api');

Page({
  data: {
    top: 20,
    id: '',
    loading: true,
    error: '',
    myId: '',
    order: null,
    peer: null,
    session: null,
    address: null,
    messages: [],
    health: null,
    healthSummary: null,
    blocked: false,
    presetOnly: false,
    presets: [],
    input: '',
    sending: false,
    actionError: ''
  },

  onLoad(query) {
    const user = getApp().globalData.user;
    this.setData({
      id: (query && query.id) || '',
      top: getApp().globalData.statusBarHeight,
      myId: (user && user.id) || ''
    });
  },

  onShow() {
    if (this.data.id) this.load();
  },

  onPullDownRefresh() {
    // 下拉强制重读：撤回/拉黑/终态后，已展示的地址与卡片在这里被服务端结果覆盖
    if (!this.data.id) {
      wx.stopPullDownRefresh();
      return;
    }
    this.load().then(() => wx.stopPullDownRefresh());
  },

  load() {
    const seq = (this._seq = (this._seq || 0) + 1);
    this.setData({ loading: true, error: '' });
    return api.get(`/api/orders/${this.data.id}/session`)
      .then((res) => {
        if (seq !== this._seq) return;
        const address = res.address || null;
        this.setData({
          loading: false,
          order: res.order,
          viewer: res.viewer,
          peer: res.peer,
          session: res.session,
          address,
          messages: res.messages || [],
          health: res.health,
          healthSummary: res.health && res.health.allowed ? this.data.healthSummary : null,
          blocked: res.blocked,
          presetOnly: Boolean(res.presetOnly),
          presets: res.presets || [],
          sending: false
        });
        if (res.health && res.health.allowed) this.loadHealth(seq);
      })
      .catch((err) => {
        if (seq !== this._seq) return;
        // 进入失败时清掉已展示的地址与摘要，避免旧数据留在屏幕上
        this.setData({
          loading: false,
          error: err.message || '会话加载失败',
          address: null,
          health: null,
          healthSummary: null
        });
      });
  },

  loadHealth(seq) {
    api.get(`/api/orders/${this.data.id}/care-summary`)
      .then((res) => {
        if (seq !== this._seq) return;
        const fields = res.summary
          ? Object.keys(res.summary.fields).map((k) => ({ key: k, ...res.summary.fields[k] }))
          : [];
        this.setData({ healthSummary: res.summary ? { fields } : null, health: { code: res.state, allowed: true } });
      })
      .catch((err) => {
        if (seq !== this._seq) return;
        this.setData({ health: { code: err.code || 'GRANT_REQUIRED', allowed: false }, healthSummary: null });
      });
  },

  onInput(e) {
    this.setData({ input: e.detail.value, actionError: '' });
  },

  send() {
    if (this.data.presetOnly) return;
    const text = (this.data.input || '').trim();
    if (!text || this.data.sending || !this.data.session || !this.data.session.canSend) return;
    this.setData({ sending: true, actionError: '' });
    api.post(`/api/orders/${this.data.id}/messages`, { text, idemKey: `${this.data.id}:${Date.now()}` })
      .then((res) => {
        this.setData({
          sending: false,
          input: '',
          messages: this.data.messages.concat([res.message])
        });
      })
      .catch((err) => {
        this.setData({ sending: false, actionError: err.message || '发送失败' });
      });
  },

  // 拉黑期间只发服务端预设短语：客户端不拼文案，避免绕过限制
  sendPreset(e) {
    const key = e.currentTarget.dataset.key;
    if (!key || this.data.sending || !this.data.session || !this.data.session.canSend) return;
    this.setData({ sending: true, actionError: '' });
    api.post(`/api/orders/${this.data.id}/messages`, { preset: key, idemKey: `${this.data.id}:${key}:${Date.now()}` })
      .then((res) => {
        this.setData({ sending: false, messages: this.data.messages.concat([res.message]) });
      })
      .catch((err) => {
        this.setData({ sending: false, actionError: err.message || '发送失败' });
      });
  },

  shareAddress() {
    wx.showActionSheet({
      itemList: ['发送详细地址（门牌）', '只发送小区/地标'],
      success: (res) => {
        const level = res.tapIndex === 0 ? 'detail' : 'area';
        api.post(`/api/orders/${this.data.id}/address-share`, { level })
          .then((r) => {
            wx.showToast({ title: r.notice || '已发送', icon: 'none' });
            this.load();
          })
          .catch((err) => this.setData({ actionError: err.message || '发送失败' }));
      }
    });
  },

  revokeAddress() {
    wx.showModal({
      title: '撤回地址',
      content: '撤回后对方不能再查看详细地址；已读信息无法收回。',
      success: (res) => {
        if (!res.confirm) return;
        api.post(`/api/orders/${this.data.id}/address-share/revoke`, {})
          .then(() => {
            wx.showToast({ title: '已撤回', icon: 'none' });
            this.load();
          })
          .catch((err) => this.setData({ actionError: err.message || '撤回失败' }));
      }
    });
  },

  report() {
    const target = this.data.peer && this.data.peer.id;
    if (!target) return;
    wx.navigateTo({ url: `/pages/report/index?target=user&id=${target}` });
  },

  blockPeer() {
    const target = this.data.peer && this.data.peer.id;
    if (!target) return;
    wx.showModal({
      title: '加入黑名单',
      content: '拉黑后彼此不再看到社区内容，也不能建立新会话；本单仍可继续沟通。',
      success: (res) => {
        if (!res.confirm) return;
        api.post(`/api/blocks/${target}`, {})
          .then(() => {
            wx.showToast({ title: '已拉黑', icon: 'none' });
            this.load();
          })
          .catch((err) => this.setData({ actionError: err.message || '操作失败' }));
      }
    });
  },

  onBack() {
    wx.navigateBack();
  }
});
