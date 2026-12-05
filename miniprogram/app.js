const session = require('./utils/session');
const api = require('./utils/api');

App({
  globalData: {
    statusBarHeight: 20,
    safeBottom: 0,
    user: null,
    booted: false,
    // 订阅消息模板 ID：缺省为空，表示当前环境只发站内消息
    subscribeTmplIds: (require('./config').subscribeTmplIds || [])
  },

  onLaunch() {
    const info = (wx.getWindowInfo ? wx.getWindowInfo() : wx.getSystemInfoSync()) || {};
    const screenH = info.screenHeight || info.windowHeight || 0;
    const safeBottom = info.safeArea ? Math.max(0, screenH - info.safeArea.bottom) : 0;
    this.globalData.statusBarHeight = info.statusBarHeight || 20;
    this.globalData.safeBottom = safeBottom;
    this.ready();
  },

  /** 启动时用本地 token 换取实时资料；失败即视为未登录，不阻塞页面渲染 */
  ready() {
    if (this._ready) return this._ready;
    this._ready = (async () => {
      if (session.getToken()) {
        try {
          const res = await api.get('/api/session');
          this.globalData.user = res.user;
        } catch (err) {
          if (err.status === 401) session.clear();
        }
      }
      this.globalData.booted = true;
      return this.globalData.user;
    })();
    return this._ready;
  },

  setUser(user) {
    this.globalData.user = user || null;
    this.globalData.booted = true;
    return this.globalData.user;
  }
});
