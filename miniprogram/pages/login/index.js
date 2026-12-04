const api = require('../../utils/api');
const session = require('../../utils/session');

Page({
  data: {
    top: 20,
    reason: '',
    redirect: '',
    loading: false,
    error: '',
    hint: ''
  },

  onLoad(query) {
    const app = getApp();
    this.setData({
      top: app.globalData.statusBarHeight,
      reason: query && query.reason ? decodeURIComponent(query.reason) : '',
      redirect: query && query.redirect ? decodeURIComponent(query.redirect) : ''
    });
  },

  onLogin() {
    if (this.data.loading) return;
    this.setData({ loading: true, error: '', hint: '' });

    wx.login({
      success: (res) => {
        if (!res.code) {
          this.fail('未能取得微信登录凭证，请重试', '');
          return;
        }
        this.exchange(res.code);
      },
      fail: () => this.fail('微信登录未完成，请稍后重试', '')
    });
  },

  exchange(code) {
    api.post('/api/auth/login', { code }, { auth: false })
      .then((res) => {
        session.setToken(res.token);
        getApp().setUser(res.user);

        const channel = typeof this.getOpenerEventChannel === 'function'
          ? this.getOpenerEventChannel()
          : null;
        if (channel && channel.emit) channel.emit('loggedIn', { user: res.user });

        this.setData({ loading: false });
        this.leave();
      })
      .catch((err) => {
        const hint = err.code === 'WX_NOT_CONFIGURED'
          ? '本地联调：服务端未配置 WX_APPID / WX_SECRET，可用 AUTH_MODE=mock ALLOW_MOCK_AUTH=1 启动服务'
          : err.code === 'NETWORK'
            ? '请确认已运行 npm run dev'
            : '';
        this.fail(err.message || '登录失败，请重试', hint);
      });
  },

  leave() {
    if (this.data.redirect) {
      wx.redirectTo({
        url: this.data.redirect,
        fail: () => wx.switchTab({ url: '/pages/home/index' })
      });
      return;
    }
    if (getCurrentPages().length > 1) wx.navigateBack();
    else wx.switchTab({ url: '/pages/home/index' });
  },

  fail(message, hint) {
    this.setData({ loading: false, error: message, hint: hint || '' });
  },

  /** 拒绝授权：不发任何请求，原路返回 */
  onCancel() {
    const channel = typeof this.getOpenerEventChannel === 'function'
      ? this.getOpenerEventChannel()
      : null;
    if (channel && channel.emit) channel.emit('cancelled');

    if (getCurrentPages().length > 1) wx.navigateBack();
    else wx.switchTab({ url: '/pages/home/index' });
  }
});
