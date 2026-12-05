const api = require('../../utils/api');

const TEMPLATE_HEALTH = 'health_reminder';

const SPECIES = [
  { value: 'cat', label: '猫' },
  { value: 'dog', label: '狗' },
  { value: 'other', label: '其他' }
];
const SEXES = [
  { value: 'female', label: '母' },
  { value: 'male', label: '公' },
  { value: 'unknown', label: '不详' }
];

Page({
  data: {
    top: 20,
    loading: true,
    saving: false,
    id: '',
    version: 0,
    name: '',
    nameLen: 0,
    speciesIndex: 0,
    speciesLabels: SPECIES.map((s) => s.label),
    breed: '',
    sexIndex: 2,
    sexLabels: SEXES.map((s) => s.label),
    birthday: '',
    today: '',
    weight: '',
    visibility: 'private',
    ageLabel: '',
    // 健康计划（只在编辑已有档案时出现）：日期保存即重排提醒
    vaccineDate: '',
    dewormDate: '',
    healthVersion: 0,
    healthSaving: false,
    subscribeText: '开启提醒',
    errors: {}
  },

  onLoad(query) {
    // 同一实例被再次进入时，先作废上一条读取，避免旧档案覆盖新表单
    const seq = (this._seq = (this._seq || 0) + 1);
    const now = new Date();
    const today = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
    this.setData({ top: getApp().globalData.statusBarHeight, today });
    if (query && query.id) {
      this.setData({ id: query.id, loading: true, errors: {} });
      this.fetch(query.id, seq);
      this.fetchHealth(query.id, seq);
      this.fetchSubscribe();
    } else {
      this.setData({ id: '', version: 0, loading: false, errors: {} });
    }
  },

  fetch(id, seq = this._seq) {
    const mine = seq || (this._seq = (this._seq || 0) + 1);
    api.get(`/api/pets/${id}`)
      .then((res) => {
        if (mine !== this._seq) return;
        const pet = res.pet;
        this.setData({
          loading: false,
          version: pet.version,
          name: pet.name,
          nameLen: Array.from(pet.name || '').length,
          speciesIndex: Math.max(0, SPECIES.findIndex((s) => s.value === pet.species)),
          breed: pet.breed || '',
          sexIndex: Math.max(0, SEXES.findIndex((s) => s.value === pet.sex)),
          birthday: pet.birthday || '',
          weight: pet.weightKg === null || pet.weightKg === undefined ? '' : String(pet.weightKg),
          visibility: pet.visibility,
          ageLabel: pet.age ? pet.age.label : ''
        });
      })
      .catch((err) => {
        if (mine !== this._seq) return;
        wx.showToast({ title: err.message || '加载失败', icon: 'none' });
        this.setData({ loading: false });
      });
  },

  fetchHealth(id, seq = this._seq) {
    const mine = seq || this._seq;
    api.get(`/api/pets/${id}/health`)
      .then((res) => {
        if (mine !== this._seq) return;
        const h = res.health || {};
        this.setData({
          vaccineDate: h.nextVaccineAt || '',
          dewormDate: h.nextDewormAt || '',
          healthVersion: h.version || 0
        });
      })
      .catch(() => {
        // 健康计划读取失败不影响档案本身编辑，只是不显示计划区
      });
  },

  /** 授权状态只展示剩余次数，不暴露模板 ID */
  fetchSubscribe() {
    api.get('/api/subscriptions')
      .then((res) => {
        const mine = (res.items || []).find((t) => t.key === TEMPLATE_HEALTH);
        const quota = mine ? Number(mine.quota) || 0 : 0;
        this.setData({ subscribeText: quota > 0 ? `已开启 · 剩 ${quota} 次` : '开启提醒' });
      })
      .catch(() => {});
  },

  /**
   * 保存健康计划。日期留空即清除计划，服务端会作废未发送的旧提醒。
   * 单独提交（不混进档案表单）：健康表与宠物表版本号独立，混在一起会互相顶版本。
   */
  saveHealth(patch) {
    const petId = this.data.id;
    if (!petId || this.data.healthSaving) return Promise.resolve();
    this.setData({ healthSaving: true });
    return api.patch(`/api/pets/${petId}/health`, Object.assign({ version: this.data.healthVersion }, patch))
      .then((res) => {
        if (this.data.id !== petId) return;
        this.setData({ healthSaving: false, healthVersion: res.health.version });
      })
      .catch((err) => {
        if (this.data.id !== petId) return;
        this.setData({ healthSaving: false });
        wx.showToast({ title: err.message || '计划未保存', icon: 'none' });
        // 保存失败即回到服务端状态，避免界面显示一个并未生效的日期
        this.fetchHealth(petId);
      });
  },

  onVaccineDate(e) {
    const value = e.detail.value || '';
    this.setData({ vaccineDate: value });
    this.saveHealth({ nextVaccineAt: value || null });
  },

  onDewormDate(e) {
    const value = e.detail.value || '';
    this.setData({ dewormDate: value });
    this.saveHealth({ nextDewormAt: value || null });
  },

  /**
   * 订阅授权。未配置模板或环境不支持时不伪造授权：只提示改为站内消息。
   */
  /** 日期选择器无法清空，单独给一个清除入口：清空即取消后续提醒 */
  onClearDate(e) {
    const kind = e.currentTarget.dataset.kind;
    if (kind === 'deworm') {
      this.setData({ dewormDate: '' });
      this.saveHealth({ nextDewormAt: null });
      return;
    }
    this.setData({ vaccineDate: '' });
    this.saveHealth({ nextVaccineAt: null });
  },

  onSubscribe() {
    const ids = (getApp().globalData.subscribeTmplIds || []).filter(Boolean);
    const record = (result) => api.post('/api/subscriptions/grant', { templateKey: TEMPLATE_HEALTH, result, source: 'pet-edit' })
      .then((res) => {
        this.setData({ subscribeText: res.quota > 0 ? `已开启 · 剩 ${res.quota} 次` : '开启提醒' });
        wx.showToast({ title: result === 'accept' ? '已开启提醒' : '已记录，不再提示', icon: 'none' });
      })
      .catch((err) => wx.showToast({ title: err.message || '操作失败', icon: 'none' }));

    if (!ids.length || typeof wx.requestSubscribeMessage !== 'function') {
      wx.showToast({ title: '当前只发送站内消息', icon: 'none' });
      return;
    }
    wx.requestSubscribeMessage({
      tmplIds: ids,
      success: (res) => record(ids.some((id) => res[id] === 'accept') ? 'accept' : 'reject'),
      fail: () => wx.showToast({ title: '未完成授权', icon: 'none' })
    });
  },

  onName(e) {
    const v = e.detail.value;
    this.setData({ name: v, nameLen: Array.from(v).length, 'errors.name': '' });
  },

  onSpecies(e) {
    this.setData({ speciesIndex: Number(e.detail.value) });
  },

  onBreed(e) {
    this.setData({ breed: e.detail.value, 'errors.breed': '' });
  },

  onSex(e) {
    this.setData({ sexIndex: Number(e.detail.value) });
  },

  onBirthday(e) {
    this.setData({ birthday: e.detail.value, 'errors.birthday': '' });
  },

  onWeight(e) {
    this.setData({ weight: e.detail.value, 'errors.weightKg': '' });
  },

  onVisibility(e) {
    this.setData({ visibility: e.detail.value ? 'community' : 'private' });
  },

  payload() {
    const body = {
      name: this.data.name,
      species: SPECIES[this.data.speciesIndex].value,
      breed: this.data.breed,
      sex: SEXES[this.data.sexIndex].value,
      birthday: this.data.birthday || null,
      visibility: this.data.visibility
    };
    if (this.data.weight !== '') body.weightKg = this.data.weight;
    return body;
  },

  onSave() {
    // 加载未完成或已在提交时不发请求：否则会用空表单覆盖服务端档案
    if (this.data.loading || this.data.saving) return;
    this.setData({ saving: true, errors: {} });
    const body = this.payload();
    const petId = this.data.id;
    const req = petId
      ? api.patch(`/api/pets/${petId}`, { ...body, version: this.data.version })
      : api.post('/api/pets', body);

    req
      .then((res) => {
        if (this.data.id !== petId) return;
        this.setData({ saving: false, version: res.pet.version, ageLabel: res.pet.age ? res.pet.age.label : '' });
        wx.showToast({ title: petId ? '已保存' : '已添加', icon: 'none' });
        setTimeout(() => wx.navigateBack(), 400);
      })
      .catch((err) => {
        if (this.data.id !== petId) return;
        this.setData({ saving: false });
        if (err.code === 'VERSION_CONFLICT' && err.fields) {
          // 保留本地草稿；刷新对照后由用户决定是否覆盖
          this.setData({ version: err.fields.currentVersion });
          wx.showModal({
            title: '档案已在别处更新',
            content: `服务端现在是「${err.fields.current.name}」。你的修改已保留，确认后再次保存即可覆盖。`,
            showCancel: false,
            confirmText: '知道了'
          });
          return;
        }
        if (err.fields) {
          this.setData({ errors: err.fields });
          wx.showToast({ title: '请检查标红项', icon: 'none' });
          return;
        }
        wx.showToast({ title: err.message || '保存失败', icon: 'none' });
      });
  },

  onBackTap() {
    wx.navigateBack();
  }
});
