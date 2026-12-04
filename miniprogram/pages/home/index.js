const api = require('../../utils/api');
const session = require('../../utils/session');
const fmt = require('../../utils/format');

Page({
  data: {
    top: 20,
    greet: '你好',
    user: null,
    stats: { pets: 0, requests: 0, posts: 0 },
    loading: true
  },

  onLoad() {
    const app = getApp();
    this.setData({ top: app.globalData.statusBarHeight });
  },

  onShow() {
    const tabBar = typeof this.getTabBar === 'function' ? this.getTabBar() : null;
    if (tabBar) tabBar.setData({ selected: 0 });

    this.setData({ greet: fmt.greeting() });
    const app = getApp();
    app.ready().then(() => {
      const user = app.globalData.user;
      this.setData({ user, loading: false });
      if (user) this.loadStats();
    });
  },

  loadStats() {
    api.get('/api/me')
      .then((res) => this.setData({ stats: res.stats }))
      .catch(() => { /* 统计失败不影响主流程 */ });
  },

  /**
   * 首页唯一的写操作入口：保存个人资料。
   * 游客点击 → 登录页（带 redirect）→ 拒绝则原路返回且无任何写入；
   * 授权成功后直接落到资料页，等同于「回到原入口并继续原动作」。
   */
  onPrimary() {
    const app = getApp();
    if (!app.globalData.user) {
      session.ensureLogin({
        reason: '登录后才能保存宠物档案与服务记录',
        redirect: '/pages/profile-edit/index?from=home'
      }).catch((err) => {
        if (err && err.cancelled) {
          wx.showToast({ title: '已取消，未提交任何内容', icon: 'none' });
        } else {
          wx.showToast({ title: '登录失败，请重试', icon: 'none' });
        }
      });
      return;
    }
    wx.navigateTo({ url: '/pages/profile-edit/index?from=home' });
  },

  goServices() {
    wx.switchTab({ url: '/pages/services/index' });
  },

  goCommunity() {
    wx.switchTab({ url: '/pages/community/index' });
  }
});
