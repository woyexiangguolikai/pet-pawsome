const api = require('../../utils/api');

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
