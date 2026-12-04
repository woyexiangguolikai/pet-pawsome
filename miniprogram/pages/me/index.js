const api = require('../../utils/api');
const session = require('../../utils/session');
const fmt = require('../../utils/format');
const avatar = require('../../utils/avatar');

Page({
  data: {
    top: 20,
    loading: true,
    user: null,
    initial: '宠',
    avatarFull: '',
    joinedText: '—',
    idText: '—',
    version: ''
  },

  onShow() {
    const app = getApp();
    if (typeof this.getTabBar === 'function' && this.getTabBar()) {
      this.getTabBar().setData({ selected: 3 });
    }
    this.setData({ top: app.globalData.statusBarHeight, version: require('../../config').version });

    app.ready().then(() => this.refresh(app.globalData.user));
  },

  refresh(user) {
    if (!user) {
      this.setData({ loading: false, user: null, avatarFull: '' });
      return;
    }
    const raw = avatar.toUrl(user.avatarUrl);
    this.setData({
      loading: false,
      user,
      initial: fmt.initial(user.nickname),
      avatarFull: raw,
      joinedText: fmt.formatDate(user.joinedAt),
      idText: fmt.shortId(user.id)
    });
    if (raw) {
      avatar.resolve(raw).then((src) => {
        const cur = this.data.user;
        if (src && cur && cur.id === user.id && src !== raw) this.setData({ avatarFull: src });
      });
    }
  },

  onLogin() {
    session.ensureLogin({ reason: '登录后可查看个人主页与服务记录' })
      .then((user) => this.refresh(user || getApp().globalData.user))
      .catch((err) => {
        if (err && err.cancelled) wx.showToast({ title: '已取消', icon: 'none' });
      });
  },

  goEdit() {
    if (!getApp().globalData.user) {
      this.onLogin();
      return;
    }
    wx.navigateTo({ url: '/pages/profile-edit/index' });
  },

  goPets() {
    wx.navigateTo({ url: '/pages/pets/index' });
  },

  goSettings() {
    if (!getApp().globalData.user) {
      this.onLogin();
      return;
    }
    wx.navigateTo({ url: '/pages/settings/index' });
  }
});
