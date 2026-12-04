const api = require('../../utils/api');

Page({
  data: {
    top: 20,
    tab: 'recommend',
    items: [],
    nextCursor: null,
    loading: true,
    error: ''
  },

  onLoad() {
    this.setData({ top: getApp().globalData.statusBarHeight });
  },

  onShow() {
    if (typeof this.getTabBar === 'function' && this.getTabBar()) {
      this.getTabBar().setData({ selected: 1 });
    }
    this.load(true);
  },

  onPullDownRefresh() {
    this.load(true, () => wx.stopPullDownRefresh());
  },

  load(reset, done) {
    const seq = (this._seq = (this._seq || 0) + 1);
    const cursor = reset ? '' : this.data.nextCursor || '';
    const query = [`tab=${this.data.tab}`, 'limit=20'];
    if (cursor) query.push(`cursor=${encodeURIComponent(cursor)}`);
    const app = getApp();
    const signed = Boolean(app.globalData.user);

    if (reset) this.setData({ loading: true, error: '' });
    api.get(`/api/community/feed?${query.join('&')}`, { auth: signed })
      .then((res) => {
        if (seq !== this._seq) return;
        this.setData({
          loading: false,
          items: reset ? res.items : this.data.items.concat(res.items),
          nextCursor: res.nextCursor
        });
        if (done) done();
      })
      .catch((err) => {
        if (seq !== this._seq) return;
        this.setData({ loading: false, error: err.message || '加载失败' });
        if (done) done();
      });
  },

  onTab(e) {
    const tab = e.currentTarget.dataset.tab;
    if (tab === this.data.tab) return;
    this.setData({ tab, items: [], nextCursor: null }, () => this.load(true));
  },

  onReachBottom() {
    if (this.data.nextCursor && !this.data.loading) this.load(false);
  },

  goCompose() {
    const app = getApp();
    if (!app.globalData.user) {
      wx.navigateTo({ url: '/pages/login/index?from=community' });
      return;
    }
    wx.navigateTo({ url: '/pages/compose/index' });
  },

  goDetail(e) {
    wx.navigateTo({ url: `/pages/post-detail/index?id=${e.currentTarget.dataset.id}` });
  },

  goHome() {
    wx.switchTab({ url: '/pages/home/index' });
  }
});
