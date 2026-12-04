const api = require('../../utils/api');
const session = require('../../utils/session');
const fmt = require('../../utils/format');

Page({
  data: {
    top: 20,
    user: null,
    idText: '—',
    joinedText: '—',
    version: '',
    busy: false
  },

  onLoad() {
    this.setData({ top: getApp().globalData.statusBarHeight, version: require('../../config').version });
  },

  onShow() {
    const app = getApp();
    app.ready().then(() => {
      const user = app.globalData.user;
      if (!user) {
        wx.navigateBack();
        return;
      }
      this.setData({
        user,
        idText: fmt.shortId(user.id),
        joinedText: fmt.formatDate(user.joinedAt)
      });
    });
  },

  onLogout() {
    if (this.data.busy) return;
    wx.showModal({
      title: '退出登录？',
      content: '退出后需要重新登录才能查看资料与档案，已保存的内容不会删除。',
      confirmText: '退出',
      cancelText: '再想想',
      success: (res) => {
        if (res.confirm) this.doLogout();
      }
    });
  },

  doLogout() {
    this.setData({ busy: true });
    wx.showLoading({ title: '正在退出', mask: true });

    // 服务端失败也要清掉本地登录态，避免卡在坏 token 上
    api.post('/api/auth/logout')
      .catch(() => {})
      .then(() => {
        session.clear();
        getApp().setUser(null);
        wx.hideLoading();
        this.setData({ busy: false });
        wx.switchTab({ url: '/pages/home/index' });
      });
  },

  onClearCache() {
    wx.showModal({
      title: '清除本地缓存？',
      content: '会清理本地的图片缓存与页面状态，不影响账号登录。',
      success: (res) => {
        if (!res.confirm) return;
        try {
          const info = wx.getStorageInfoSync();
          (info.keys || [])
            .filter((k) => k !== session.TOKEN_KEY)
            .forEach((k) => wx.removeStorageSync(k));
          wx.showToast({ title: '已清理', icon: 'success' });
        } catch (e) {
          wx.showToast({ title: '清理失败', icon: 'none' });
        }
      }
    });
  }
});
