const api = require('../../utils/api');
const session = require('../../utils/session');

Page({
  data: {
    top: 20,
    tab: 'active',
    loading: true,
    guest: false,
    error: '',
    items: [],
    activeCount: 0,
    limit: 20,
    busyId: ''
  },

  onLoad() {
    // 每次读取带序号：切 Tab 后旧请求即便晚到也不能覆盖当前列表
    this._seq = 0;
    this.setData({ top: getApp().globalData.statusBarHeight });
  },

  onShow() {
    this.load();
  },

  load() {
    const app = getApp();
    const seq = (this._seq = (this._seq || 0) + 1);
    app.ready().then(() => {
      if (seq !== this._seq) return;
      if (!app.globalData.user) {
        this.setData({ loading: false, guest: true, items: [], error: '' });
        return;
      }
      this.setData({ loading: true, guest: false, error: '' });
      api.get(`/api/pets?state=${this.data.tab}`)
        .then((res) => {
          if (seq !== this._seq) return;
          this.setData({
            loading: false,
            items: res.items || [],
            activeCount: res.activeCount || 0,
            limit: res.limit || 20
          });
        })
        .catch((err) => {
          if (seq !== this._seq) return;
          if (err.status === 401) this.setData({ loading: false, guest: true });
          else this.setData({ loading: false, error: err.message || '加载失败' });
        });
    });
  },

  onTab(e) {
    const tab = e.currentTarget.dataset.tab;
    if (tab === this.data.tab) return;
    this.setData({ tab, items: [] });
    this.load();
  },

  onAdd() {
    wx.navigateTo({ url: '/pages/pet-edit/index' });
  },

  onEdit(e) {
    wx.navigateTo({ url: `/pages/pet-edit/index?id=${e.currentTarget.dataset.id}` });
  },

  onArchive(e) {
    const id = e.currentTarget.dataset.id;
    wx.showModal({
      title: '归档这只宠物？',
      content: '归档后不再占用在养额度，历史帖子与订单仍保留。',
      confirmText: '归档',
      success: (r) => {
        if (!r.confirm) return;
        this.setData({ busyId: id });
        api.post(`/api/pets/${id}/archive`)
          .then(() => { wx.showToast({ title: '已归档', icon: 'none' }); this.load(); })
          .catch((err) => wx.showToast({ title: err.message || '归档失败', icon: 'none' }))
          .then(() => this.setData({ busyId: '' }));
      }
    });
  },

  onDelete(e) {
    const id = e.currentTarget.dataset.id;
    wx.showModal({
      title: '删除档案',
      content: '删除后前台不可恢复。若已有历史帖子、需求或订单，只能归档。',
      confirmText: '删除',
      confirmColor: '#C2410C',
      success: (r) => {
        if (!r.confirm) return;
        this.setData({ busyId: id });
        api.request(`/api/pets/${id}`, { method: 'DELETE' })
          .then(() => { wx.showToast({ title: '已删除', icon: 'none' }); this.load(); })
          .catch((err) => {
            if (err.code === 'PET_LINKED') {
              wx.showModal({
                title: '只能归档',
                content: '该宠物已有历史记录，删除会丢失关联。是否改为归档？',
                confirmText: '归档',
                success: (m) => { if (m.confirm) this.onArchive(e); }
              });
              return;
            }
            wx.showToast({ title: err.message || '删除失败', icon: 'none' });
          })
          .then(() => this.setData({ busyId: '' }));
      }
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
