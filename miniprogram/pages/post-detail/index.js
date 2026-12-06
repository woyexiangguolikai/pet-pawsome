const api = require('../../utils/api');
const avatar = require('../../utils/avatar');

/** 帖子图片是服务端相对路径，渲染前补成可加载的绝对地址 */
function withImages(post) {
  if (!post || !Array.isArray(post.images)) return post;
  return Object.assign({}, post, {
    images: post.images.map((img) => Object.assign({}, img, { src: avatar.toUrl(img.url) }))
  });
}

Page({
  data: {
    top: 20,
    id: '',
    post: null,
    comments: [],
    review: null,
    loading: true,
    error: '',
    replyTo: null,
    text: '',
    sending: false,
    actionError: ''
  },

  onLoad(query) {
    this.setData({ id: (query && query.id) || '', top: getApp().globalData.statusBarHeight });
  },

  onShow() {
    if (this.data.id) this.load();
  },

  load() {
    const seq = (this._seq = (this._seq || 0) + 1);
    const app = getApp();
    const signed = Boolean(app.globalData.user);
    this.setData({ loading: true, error: '' });

    api.get(`/api/community/posts/${this.data.id}`, { auth: signed })
      .then((res) => {
        if (seq !== this._seq) return;
        this.setData({ loading: false, post: withImages(res.post), review: res.review });
        if (res.post.status === 'published') this.loadComments(seq);
      })
      .catch((err) => {
        if (seq !== this._seq) return;
        this.setData({ loading: false, error: err.message || '加载失败' });
      });
  },

  loadComments(seq) {
    api.get(`/api/community/posts/${this.data.id}/comments`, { auth: Boolean(getApp().globalData.user) })
      .then((res) => {
        if (seq !== this._seq) return;
        this.setData({ comments: res.items || [] });
      })
      .catch(() => { /* 评论失败不阻塞正文 */ });
  },

  toggleLike() {
    if (!getApp().globalData.user) return this.goLogin();
    api.post(`/api/community/posts/${this.data.id}/like`, {})
      .then((res) => this.setData({
        'post.liked': res.liked,
        'post.likeCount': res.likeCount
      }))
      .catch((err) => this.setData({ actionError: err.message || '操作失败' }));
  },

  toggleFavorite() {
    if (!getApp().globalData.user) return this.goLogin();
    api.post(`/api/community/posts/${this.data.id}/favorite`, {})
      .then((res) => this.setData({
        'post.favorited': res.favorited,
        'post.favoriteCount': res.favoriteCount
      }))
      .catch((err) => this.setData({ actionError: err.message || '操作失败' }));
  },

  onReply(e) {
    const { id, name } = e.currentTarget.dataset;
    this.setData({ replyTo: { id, name }, actionError: '' });
  },

  cancelReply() {
    this.setData({ replyTo: null });
  },

  onText(e) {
    this.setData({ text: e.detail.value, actionError: '' });
  },

  send() {
    if (!getApp().globalData.user) return this.goLogin();
    if (this.data.sending) return;
    const text = this.data.text.trim();
    if (!text) return;
    this.setData({ sending: true, actionError: '' });
    api.post(`/api/community/posts/${this.data.id}/comments`, {
      text,
      parentId: this.data.replyTo ? this.data.replyTo.id : null
    })
      .then(() => {
        this.setData({ sending: false, text: '', replyTo: null });
        this.loadComments();
      })
      .catch((err) => this.setData({ sending: false, actionError: err.message || '发送失败' }));
  },

  deleteComment(e) {
    const id = e.currentTarget.dataset.id;
    wx.showModal({
      title: '删除评论',
      content: '删除后显示「该评论已删除」，后面的回复会保留。',
      success: (res) => {
        if (!res.confirm) return;
        api.del(`/api/community/comments/${id}`)
          .then(() => this.loadComments())
          .catch((err) => this.setData({ actionError: err.message || '删除失败' }));
      }
    });
  },

  goLogin() {
    wx.navigateTo({ url: `/pages/login/index?from=post&id=${this.data.id}` });
  },

  onBack() {
    wx.navigateBack();
  }
});
