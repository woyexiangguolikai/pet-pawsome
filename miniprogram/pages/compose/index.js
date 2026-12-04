const api = require('../../utils/api');

const MAX_IMAGES = 9;
const MAX_TOPICS = 3;

Page({
  data: {
    top: 20,
    text: '',
    textLen: 0,
    images: [],
    maxImages: MAX_IMAGES,
    topics: [],
    picked: [],
    maxTopics: MAX_TOPICS,
    pets: [],
    petLabels: [],
    petIndex: -1,
    submitting: false,
    error: ''
  },

  onLoad() {
    const seq = (this._seq = (this._seq || 0) + 1);
    this.setData({ top: getApp().globalData.statusBarHeight });
    const app = getApp();
    app.ready().then(() => {
      if (!app.globalData.user) {
        wx.redirectTo({ url: '/pages/login/index?from=compose' });
        return;
      }
      api.get('/api/community/topics')
        .then((res) => {
          if (seq !== this._seq) return;
          // 在数据里带选中态，避免 WXML 里调用 indexOf
          this.setData({ topics: (res.items || []).map((t) => ({ ...t, on: false })) });
        })
        .catch(() => { /* 话题加载失败不阻塞发布 */ });
      api.get('/api/pets?state=active')
        .then((res) => {
          if (seq !== this._seq) return;
          const pets = res.items || [];
          this.setData({
            pets,
            petLabels: ['不关联'].concat(pets.map((p) => p.name)),
            petIndex: 0
          });
        })
        .catch(() => { /* 没有宠物也可以发 */ });
    });
  },

  onText(e) {
    const text = e.detail.value;
    this.setData({ text, textLen: Array.from(text).length, error: '' });
  },

  addImages() {
    const left = MAX_IMAGES - this.data.images.length;
    if (left <= 0) {
      wx.showToast({ title: `最多 ${MAX_IMAGES} 张`, icon: 'none' });
      return;
    }
    wx.chooseMedia({
      count: left,
      mediaType: ['image'],
      sizeType: ['compressed'],
      success: (res) => {
        const picked = res.tempFiles.slice(0, left).map((f) => ({ url: f.tempFilePath, size: f.size }));
        this.setData({ images: this.data.images.concat(picked) });
        if (res.tempFiles.length > left) wx.showToast({ title: `只保留前 ${MAX_IMAGES} 张`, icon: 'none' });
      }
    });
  },

  removeImage(e) {
    const index = Number(e.currentTarget.dataset.index);
    const images = this.data.images.slice();
    images.splice(index, 1);
    this.setData({ images });
  },

  toggleTopic(e) {
    const slug = e.currentTarget.dataset.slug;
    const topics = this.data.topics.map((t) => ({ ...t }));
    const target = topics.find((t) => t.slug === slug);
    if (!target) return;
    if (!target.on && topics.filter((t) => t.on).length >= MAX_TOPICS) {
      wx.showToast({ title: `最多 ${MAX_TOPICS} 个话题`, icon: 'none' });
      return;
    }
    target.on = !target.on;
    this.setData({ topics, picked: topics.filter((t) => t.on).map((t) => t.slug) });
  },

  onPet(e) {
    this.setData({ petIndex: Number(e.detail.value) });
  },

  submit() {
    if (this.data.submitting) return;
    if (!this.data.text.trim() && !this.data.images.length) {
      this.setData({ error: '写点什么，或者放一张图' });
      return;
    }
    const pet = this.data.petIndex > 0 ? this.data.pets[this.data.petIndex - 1] : null;
    this.setData({ submitting: true, error: '' });

    api.post('/api/community/posts', {
      text: this.data.text,
      images: this.data.images.map((i) => ({ url: i.url })),
      topics: this.data.picked,
      petId: pet ? pet.id : null
    })
      .then((res) => {
        this.setData({ submitting: false });
        if (res.review) {
          wx.showToast({ title: '审核中，仅自己可见', icon: 'none' });
          setTimeout(() => wx.navigateBack(), 600);
          return;
        }
        wx.redirectTo({ url: `/pages/post-detail/index?id=${res.post.id}` });
      })
      .catch((err) => {
        this.setData({ submitting: false, error: err.message || '发布失败' });
      });
  },

  onBack() {
    wx.navigateBack();
  }
});
