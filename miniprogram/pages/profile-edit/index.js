const api = require('../../utils/api');
const session = require('../../utils/session');
const fmt = require('../../utils/format');

Page({
  data: {
    top: 20,
    loading: true,
    saving: false,
    uploading: false,
    user: null,
    avatarUrl: '',
    nickname: '',
    bio: '',
    bioCount: 0,
    nickLen: 0,
    initial: '宠',
    errors: {},
    dirty: false
  },

  onLoad() {
    this.setData({ top: getApp().globalData.statusBarHeight });
  },

  onShow() {
    const app = getApp();
    app.ready().then(() => {
      const user = app.globalData.user;
      if (!user) {
        // 资料页需要登录态；直接回登录页并带回跳
        session.login({ reason: '登录后可编辑资料', redirect: '/pages/profile-edit/index' })
          .then((u) => this.fill(u || getApp().globalData.user))
          .catch(() => wx.navigateBack());
        return;
      }
      this.fill(user);
    });
  },

  fill(user) {
    if (!user) return;
    const bio = user.bio || '';
    this.setData({
      user,
      loading: false,
      avatarUrl: user.avatarUrl ? this.absolute(user.avatarUrl) : '',
      nickname: user.nickname || '',
      nickLen: Array.from(user.nickname || '').length,
      initial: fmt.initial(user.nickname),
      bio,
      bioCount: Array.from(bio).length,
      dirty: false
    });
  },

  absolute(url) {
    if (!url) return '';
    if (/^https?:\/\//.test(url)) return url;
    const config = require('../../config');
    return config.apiBase + url;
  },

  onNickname(e) {
    const v = e.detail.value;
    this.setData({
      nickname: v,
      nickLen: Array.from(v).length,
      initial: fmt.initial(v),
      dirty: true,
      'errors.nickname': ''
    });
  },

  onBio(e) {
    const v = e.detail.value;
    this.setData({ bio: v, bioCount: Array.from(v).length, dirty: true, 'errors.bio': '' });
  },

  /** chooseAvatar 只给临时路径：读成 base64 上传，服务端落盘后返回可访问地址 */
  onChooseAvatar(e) {
    const temp = e.detail && e.detail.avatarUrl;
    if (!temp) return;
    this.setData({ uploading: true, avatarUrl: temp, dirty: true });

    wx.getFileSystemManager().readFile({
      filePath: temp,
      encoding: 'base64',
      success: (res) => {
        api.post('/api/me/avatar', { data: res.data })
          .then((r) => {
            getApp().setUser(r.user);
            this.setData({
              uploading: false,
              avatarUrl: this.absolute(r.url),
              'user.avatarUrl': r.url
            });
            wx.showToast({ title: '头像已更新', icon: 'none' });
          })
          .catch((err) => {
            this.setData({ uploading: false, avatarUrl: this.absolute(this.data.user.avatarUrl || '') });
            wx.showToast({ title: err.message || '头像上传失败', icon: 'none' });
          });
      },
      fail: () => {
        this.setData({ uploading: false });
        wx.showToast({ title: '读取图片失败，请重试', icon: 'none' });
      }
    });
  },

  onSave() {
    if (this.data.saving || this.data.uploading) return;

    const nickname = (this.data.nickname || '').trim();
    const bio = this.data.bio || '';
    const errors = {};
    const nickLen = Array.from(nickname).length;
    if (nickLen < 2) errors.nickname = '昵称至少 2 个字';
    if (nickLen > 20) errors.nickname = '昵称最多 20 个字';
    if (Array.from(bio).length > 60) errors.bio = '简介最多 60 个字';

    if (Object.keys(errors).length) {
      this.setData({ errors });
      wx.showToast({ title: '请检查填写内容', icon: 'none' });
      return;
    }

    this.setData({ saving: true, errors: {} });
    api.patch('/api/me', { nickname, bio })
      .then((res) => {
        getApp().setUser(res.user);
        this.setData({ saving: false, dirty: false });
        wx.showToast({ title: '已保存', icon: 'success' });
        setTimeout(() => this.back(), 420);
      })
      .catch((err) => {
        this.setData({ saving: false, errors: err.fields || {} });
        wx.showToast({ title: err.message || '保存失败', icon: 'none' });
      });
  },

  back() {
    if (getCurrentPages().length > 1) wx.navigateBack();
    else wx.switchTab({ url: '/pages/me/index' });
  },

  /** 有未保存改动时二次确认，避免误触返回丢输入 */
  onBackTap() {
    if (!this.data.dirty) {
      this.back();
      return;
    }
    wx.showModal({
      title: '放弃修改？',
      content: '当前填写的内容还没有保存',
      confirmText: '放弃',
      cancelText: '继续编辑',
      success: (res) => { if (res.confirm) this.back(); }
    });
  }
});
