const api = require('../../utils/api');
const session = require('../../utils/session');

Page({
  data: {
    top: 20,
    loading: true,
    guest: false,
    error: '',
    items: []
  },

  onLoad() {
    this.setData({ top: getApp().globalData.statusBarHeight });
  },

  onShow() {
    this.load();
  },

  load() {
    const app = getApp();
    app.ready().then(() => {
      if (!app.globalData.user) {
        this.setData({ loading: false, guest: true, items: [], error: '' });
        return;
      }
      this.setData({ loading: true, guest: false, error: '' });
      api.get('/api/pets')
        .then((res) => this.setData({ loading: false, items: res.items || [] }))
        .catch((err) => {
          if (err.status === 401) this.setData({ loading: false, guest: true });
          else this.setData({ loading: false, error: err.message || '加载失败' });
        });
    });
  },

  onLogin() {
    session.ensureLogin({ reason: '登录后查看宠物档案' })
      .then(() => this.load())
      .catch(() => {});
  },

  onRetry() {
    this.load();
  }
});
