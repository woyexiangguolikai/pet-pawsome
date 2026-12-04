const api = require('../../utils/api');

Page({
  data: {
    top: 20,
    id: '',
    loading: true,
    error: '',
    order: null,
    state: null,
    mine: null,
    peer: null,
    dimensions: [],
    tags: [],
    stars: [1, 2, 3, 4, 5],
    scores: {},
    text: '',
    pickedTags: [],
    submitting: false,
    actionError: '',
    appealOpen: false,
    appealReason: '',
    appealSent: false
  },

  onLoad(query) {
    this.setData({ id: (query && query.id) || '', top: getApp().globalData.statusBarHeight });
  },

  onShow() {
    if (this.data.id) this.load();
  },

  load() {
    const seq = (this._seq = (this._seq || 0) + 1);
    this.setData({ loading: true, error: '' });
    api.get(`/api/orders/${this.data.id}/reviews`)
      .then((res) => {
        if (seq !== this._seq) return;
        const scores = {};
        (res.dimensions || []).forEach((d) => { scores[d.key] = 0; });
        this.setData({
          loading: false,
          order: res.order,
          state: res.state,
          mine: res.mine,
          peer: res.peer,
          dimensions: res.dimensions || [],
          tags: res.tags || [],
          scores,
          submitting: false
        });
      })
      .catch((err) => {
        if (seq !== this._seq) return;
        this.setData({ loading: false, error: err.message || '加载失败', submitting: false });
      });
  },

  setScore(e) {
    const { key, value } = e.currentTarget.dataset;
    if (this.data.mine) return;
    this.setData({ [`scores.${key}`]: Number(value), actionError: '' });
  },

  onText(e) {
    this.setData({ text: e.detail.value });
  },

  toggleTag(e) {
    const tag = e.currentTarget.dataset.tag;
    const picked = this.data.pickedTags.slice();
    const idx = picked.indexOf(tag);
    if (idx >= 0) picked.splice(idx, 1);
    else if (picked.length < 5) picked.push(tag);
    this.setData({ pickedTags: picked });
  },

  submit() {
    if (this.data.submitting) return;
    const scores = {};
    Object.keys(this.data.scores).forEach((k) => {
      if (this.data.scores[k] > 0) scores[k] = this.data.scores[k];
    });
    if (!Object.keys(scores).length) {
      this.setData({ actionError: '至少给一项打分' });
      return;
    }
    this.setData({ submitting: true, actionError: '' });
    api.post(`/api/orders/${this.data.id}/reviews`, {
      scores,
      text: this.data.text,
      tags: this.data.pickedTags
    })
      .then(() => {
        wx.showToast({ title: '评价已提交', icon: 'none' });
        this.load();
      })
      .catch((err) => {
        this.setData({ submitting: false, actionError: err.message || '提交失败' });
      });
  },

  toggleAppeal() {
    if (!this.data.mine) return;
    this.setData({ appealOpen: !this.data.appealOpen, actionError: '' });
  },

  onAppeal(e) {
    this.setData({ appealReason: e.detail.value });
  },

  submitAppeal() {
    const reason = (this.data.appealReason || '').trim();
    if (reason.length < 5) {
      this.setData({ actionError: '请填写至少 5 个字的申诉说明' });
      return;
    }
    api.post(`/api/reviews/${this.data.mine.id}/appeal`, { reason })
      .then(() => {
        this.setData({ appealOpen: false, appealSent: true });
        wx.showToast({ title: '申诉已提交', icon: 'none' });
        this.load();
      })
      .catch((err) => this.setData({ actionError: err.message || '申诉失败' }));
  },

  onBack() {
    wx.navigateBack();
  }
});
