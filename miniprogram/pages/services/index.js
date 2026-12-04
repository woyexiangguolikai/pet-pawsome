Page({
  data: { top: 20 },

  onLoad() {
    this.setData({ top: getApp().globalData.statusBarHeight });
  },

  onShow() {
    if (typeof this.getTabBar === 'function' && this.getTabBar()) {
      this.getTabBar().setData({ selected: 2 });
    }
  },

  goPets() {
    wx.navigateTo({ url: '/pages/pets/index' });
  }
});
