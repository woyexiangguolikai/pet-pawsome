Component({
  properties: {
    title: { type: String, value: '' },
    back: { type: Boolean, value: false },
    // 为 true 时返回键只抛事件，由页面决定是否拦截（例如有未保存内容）
    customBack: { type: Boolean, value: false }
  },
  data: {
    top: 20
  },
  lifetimes: {
    attached() {
      const app = getApp();
      this.setData({ top: (app && app.globalData.statusBarHeight) || 20 });
    }
  },
  methods: {
    goBack() {
      if (this.data.customBack) {
        this.triggerEvent('back');
        return;
      }
      const pages = getCurrentPages();
      if (pages.length > 1) {
        wx.navigateBack();
      } else {
        wx.switchTab({ url: '/pages/home/index' });
      }
    }
  }
});
