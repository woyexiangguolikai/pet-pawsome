Component({
  data: {
    selected: 0,
    safeBottom: 0,
    list: [
      { pagePath: 'pages/home/index', text: '首页', icon: 'home' },
      { pagePath: 'pages/community/index', text: '社区', icon: 'comm' },
      { pagePath: 'pages/services/index', text: '服务', icon: 'serv' },
      { pagePath: 'pages/me/index', text: '我的', icon: 'me' }
    ]
  },
  lifetimes: {
    attached() {
      const app = getApp();
      this.setData({ safeBottom: (app && app.globalData.safeBottom) || 0 });
    }
  },
  methods: {
    onTap(e) {
      const index = Number(e.currentTarget.dataset.index);
      if (index === this.data.selected) return;
      const item = this.data.list[index];
      wx.switchTab({ url: `/${item.pagePath}` });
    }
  }
});
