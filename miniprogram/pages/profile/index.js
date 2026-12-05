const api = require('../../utils/api');

function joinedText(iso) {
  const d = iso ? new Date(iso) : null;
  if (!d || Number.isNaN(d.getTime())) return '';
  const m = String(d.getMonth() + 1).padStart(2, '0');
  return `${d.getFullYear()}.${m}`;
}

function shortDate(iso) {
  return iso ? String(iso).slice(5, 10).replace('-', '.') : '';
}

Page({
  data: {
    top: 20,
    id: '',
    myId: '',
    loading: true,
    error: '',
    user: null,
    initial: '',
    joined: '',
    isSelf: false,
    following: false,
    credit: null,
    reviews: [],
    busy: false
  },

  onLoad(query) {
    const app = getApp();
    this.setData({
      id: (query && query.id) || '',
      top: app.globalData.statusBarHeight,
      myId: (app.globalData.user && app.globalData.user.id) || ''
    });
  },

  onShow() {
    if (this.data.id) this.load();
  },

  load() {
    const seq = (this._seq = (this._seq || 0) + 1);
    this.setData({ loading: true, error: '' });
    api.get(`/api/users/${this.data.id}/profile`)
      .then((res) => {
        if (seq !== this._seq) return;
        this.setData({
          loading: false,
          user: res.user,
          initial: (res.user.nickname || '宠').slice(0, 1),
          joined: joinedText(res.user.joinedAt),
          isSelf: res.isSelf,
          following: res.following,
          credit: res.credit,
          reviews: (res.reviews || []).map((r) => ({
            ...r,
            starText: `★ ${r.overall}`,
            dateText: shortDate(r.createdAt)
          })),
          busy: false
        });
      })
      .catch((err) => {
        if (seq !== this._seq) return;
        this.setData({ loading: false, error: err.message || '加载失败', busy: false });
      });
  },

  toggleFollow() {
    if (this.data.busy || this.data.isSelf) return;
    this.setData({ busy: true });
    api.post(`/api/community/users/${this.data.id}/follow`, {})
      .then((res) => this.setData({ busy: false, following: res.following }))
      .catch((err) => this.setData({ busy: false, error: err.message || '操作失败' }));
  },

  report() {
    wx.navigateTo({ url: `/pages/report/index?target=user&id=${this.data.id}` });
  },

  onBack() {
    wx.navigateBack();
  }
});
