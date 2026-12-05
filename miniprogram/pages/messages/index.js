const api = require('../../utils/api');
const fmt = require('../../utils/format');

// 分类与「消息类型 → 分类」的归属都在服务端，客户端只负责显示与筛选
const TABS = [
  { key: 'all', label: '全部' },
  { key: 'order', label: '订单' },
  { key: 'interaction', label: '互动' },
  { key: 'reminder', label: '提醒' }
];

function decorate(item) {
  return Object.assign({}, item, {
    timeText: fmt.formatDateTime(item.createdAt),
    unread: !item.readAt
  });
}

Page({
  data: {
    top: 20,
    tab: 'all',
    tabs: TABS.map((t) => Object.assign({}, t, { unread: 0 })),
    items: [],
    unread: 0,
    nextBefore: null,
    hasMore: false,
    loading: true,
    guest: false,
    error: '',
    busy: false
  },

  onLoad(query) {
    const tab = query && TABS.some((t) => t.key === query.category) ? query.category : 'all';
    this.setData({ top: getApp().globalData.statusBarHeight, tab });
  },

  onShow() {
    // 从详情页返回时重新拉一次：期间可能已读掉几条，角标要跟着变
    this.load({ reset: true });
  },

  onPullDownRefresh() {
    this.load({ reset: true }).then(() => wx.stopPullDownRefresh(), () => wx.stopPullDownRefresh());
  },

  onReachBottom() {
    if (this.data.hasMore) this.load({});
  },

  onTab(e) {
    const tab = e.currentTarget.dataset.key;
    if (tab === this.data.tab) return;
    // 切分类即清空旧列表，避免旧分类的消息与新分类混排
    this.setData({ tab, items: [], nextBefore: null, hasMore: false, loading: true, error: '' });
    this.load({ reset: true });
  },

  load({ reset = false }) {
    const app = getApp();
    if (!app.globalData.user) {
      this.setData({ loading: false, guest: true, items: [] });
      return Promise.resolve();
    }
    if (!reset && (!this.data.hasMore || this.data.busy)) return Promise.resolve();

    const seq = (this._seq = (this._seq || 0) + 1);
    const before = reset ? null : this.data.nextBefore;
    const query = [`category=${this.data.tab}`, 'limit=20'];
    if (before) query.push(`before=${encodeURIComponent(before)}`);

    this.setData({ busy: true });
    return api.get(`/api/notifications?${query.join('&')}`)
      .then((res) => {
        if (seq !== this._seq) return;
        const page = (res.items || []).map(decorate);
        this.setData({
          loading: false,
          busy: false,
          guest: false,
          error: '',
          items: reset ? page : this.data.items.concat(page),
          nextBefore: res.nextBefore || null,
          hasMore: Boolean(res.nextBefore),
          unread: res.unread || 0,
          tabs: this.tabsWith(res.unreadByCategory || {})
        });
      })
      .catch((err) => {
        if (seq !== this._seq) return;
        this.setData({ loading: false, busy: false, error: err.message || '加载失败' });
      });
  },

  tabsWith(counts) {
    return TABS.map((t) => Object.assign({}, t, { unread: counts[t.key] || 0 }));
  },

  onOpen(e) {
    const index = Number(e.currentTarget.dataset.index);
    const item = this.data.items[index];
    if (!item) return;

    if (!item.readAt) {
      // 先本地标已读再跳转：网络慢时返回列表不应又变回未读
      const items = this.data.items.slice();
      items[index] = Object.assign({}, item, { readAt: new Date().toISOString(), unread: false });
      this.setData({
        items,
        unread: Math.max(0, this.data.unread - 1),
        tabs: this.data.tabs.map((t) =>
          t.key === 'all' || t.key === item.category ? Object.assign({}, t, { unread: Math.max(0, t.unread - 1) }) : t
        )
      });
      api.post('/api/notifications/read', { ids: [item.id] }).catch(() => {});
    }

    if (item.link) wx.navigateTo({ url: item.link });
  },

  onReadAll() {
    if (!this.data.unread) return;
    const now = new Date().toISOString();
    api.post('/api/notifications/read', { ids: [] })
      .then((res) => {
        this.setData({
          items: this.data.items.map((it) => (it.readAt ? it : Object.assign({}, it, { readAt: now, unread: false }))),
          unread: res.unread || 0,
          tabs: this.tabsWith({})
        });
      })
      .catch((err) => wx.showToast({ title: err.message || '操作失败', icon: 'none' }));
  },

  onLogin() {
    wx.navigateTo({ url: '/pages/login/index' });
  },

  onRetry() {
    this.setData({ loading: true, error: '' });
    this.load({ reset: true });
  }
});
