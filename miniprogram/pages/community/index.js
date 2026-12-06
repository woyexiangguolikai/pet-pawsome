const api = require('../../utils/api');
const avatar = require('../../utils/avatar');

/** 帖子图片是服务端相对路径，渲染前补成可加载的绝对地址 */
function withImages(post) {
  if (!post || !Array.isArray(post.images)) return post;
  return Object.assign({}, post, {
    images: post.images.map((img) => Object.assign({}, img, { src: avatar.toUrl(img.url) }))
  });
}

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
          items: reset ? res.items.map(withImages) : this.data.items.concat(res.items.map(withImages)),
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
