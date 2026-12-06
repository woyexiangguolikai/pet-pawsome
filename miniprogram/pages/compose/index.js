const api = require('../../utils/api');
const upload = require('../../utils/upload');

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
        const picked = res.tempFiles.slice(0, left).map((f) => ({
          key: `k${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
          localUrl: f.tempFilePath,
          url: '',
          status: 'uploading',
          error: ''
        }));
        this.setData({ images: this.data.images.concat(picked), error: '' });
        if (res.tempFiles.length > left) wx.showToast({ title: `只保留前 ${MAX_IMAGES} 张`, icon: 'none' });
        // 选完立刻传，用户在写正文的这段时间里图就传好了
        picked.forEach((item) => this.uploadOne(item.key, item.localUrl));
      }
    });
  },

  /** 单张上传：失败只标这一张，不影响其它图与正文 */
  uploadOne(key, filePath) {
    this.patchImage(key, { status: 'uploading', error: '' });
    upload.uploadOne(filePath)
      .then((up) => this.patchImage(key, { status: 'ready', url: up.url, error: '' }))
      .catch((err) => this.patchImage(key, { status: 'failed', url: '', error: upload.messageOf(err) }));
  },

  patchImage(key, patch) {
    const images = this.data.images.map((item) => (
      item.key === key ? Object.assign({}, item, patch) : item
    ));
    this.setData({ images });
  },

  retryUpload(e) {
    const index = Number(e.currentTarget.dataset.index);
    const item = this.data.images[index];
    if (!item || item.status !== 'failed') return;
    this.uploadOne(item.key, item.localUrl);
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
    const images = this.data.images;
    if (!this.data.text.trim() && !images.length) {
      this.setData({ error: '写点什么，或者放一张图' });
      return;
    }
    if (images.some((i) => i.status === 'uploading')) {
      this.setData({ error: '图片还在上传，稍等一下' });
      return;
    }
    if (images.some((i) => i.status !== 'ready')) {
      this.setData({ error: '有图片没传成功，点它重试或删掉' });
      return;
    }

    const pet = this.data.petIndex > 0 ? this.data.pets[this.data.petIndex - 1] : null;
    this.setData({ submitting: true, error: '' });

    // 同一次提交用同一个 key：断网重试不会发出两条帖子
    if (!this._submitKey) {
      this._submitKey = `p${Date.now()}${Math.random().toString(36).slice(2, 8)}`;
    }

    api.post('/api/community/posts', {
      text: this.data.text,
      images: images.map((i) => ({ url: i.url })),
      topics: this.data.picked,
      petId: pet ? pet.id : null
    }, { headers: { 'idempotency-key': this._submitKey } })
      .then((res) => {
        this._submitKey = '';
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
