const api = require('../../utils/api');

const TYPES = [
  { value: '', label: '全部' },
  { value: 'dog_walking', label: '遛狗' },
  { value: 'cat_feeding', label: '上门喂食' }
];
const DISTRICTS = ['全部区域', '青秀区', '兴宁区', '江南区', '西乡塘区', '良庆区', '邕宁区', '武鸣区'];

Page({
  data: {
    top: 20,
    typeIndex: 0,
    typeLabels: TYPES.map((t) => t.label),
    districtIndex: 0,
    districtLabels: DISTRICTS,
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
      this.getTabBar().setData({ selected: 2 });
    }
    this.load(true);
  },

  load(reset) {
    // 切筛选时先作废上一条读取，避免慢响应把新筛选结果冲掉
    const seq = (this._seq = (this._seq || 0) + 1);
    const type = TYPES[this.data.typeIndex].value;
    const district = this.data.districtIndex === 0 ? '' : DISTRICTS[this.data.districtIndex];
    const cursor = reset ? '' : this.data.nextCursor || '';
    const query = ['limit=20'];
    if (type) query.push(`type=${type}`);
    if (district) query.push(`district=${encodeURIComponent(district)}`);
    if (cursor) query.push(`cursor=${encodeURIComponent(cursor)}`);

    if (reset) this.setData({ loading: true, error: '' });
    api.get(`/api/services/requests?${query.join('&')}`, { auth: false })
      .then((res) => {
        if (seq !== this._seq) return;
        this.setData({
          loading: false,
          items: reset ? res.items : this.data.items.concat(res.items),
          nextCursor: res.nextCursor
        });
      })
      .catch((err) => {
        if (seq !== this._seq) return;
        this.setData({ loading: false, error: err.message || '加载失败' });
      });
  },

  onType(e) {
    this.setData({ typeIndex: Number(e.detail.value) }, () => this.load(true));
  },

  onDistrict(e) {
    this.setData({ districtIndex: Number(e.detail.value) }, () => this.load(true));
  },

  onReachBottom() {
    if (this.data.nextCursor && !this.data.loading) this.load(false);
  },

  goPublish() {
    const app = getApp();
    if (!app.globalData.user) {
      wx.navigateTo({ url: '/pages/login/index?from=services' });
      return;
    }
    wx.navigateTo({ url: '/pages/request-edit/index' });
  },

  goDetail(e) {
    wx.navigateTo({ url: `/pages/request-detail/index?id=${e.currentTarget.dataset.id}` });
  }
});
