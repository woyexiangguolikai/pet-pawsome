const api = require('../../utils/api');

const DISTRICTS = ['青秀区', '兴宁区', '江南区', '西乡塘区', '良庆区', '邕宁区', '武鸣区'];
const DOG_SIZES = ['小型', '中型', '大型'];

function today() {
  const now = new Date();
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
}

Page({
  data: {
    top: 20,
    today: '',
    serviceType: 'dog_walking',
    pets: [],
    petLabels: [],
    petIndex: -1,
    serviceDate: '',
    startTime: '09:00',
    endTime: '10:00',
    districtLabels: DISTRICTS,
    districtIndex: -1,
    areaText: '',
    address: '',
    price: '',
    freeConfirmed: false,
    notes: '',
    dogSizes: DOG_SIZES,
    dogSizeIndex: -1,
    leashNote: '',
    feedTimes: '2',
    portion: '',
    handover: '',
    saving: false,
    errors: {}
  },

  onLoad() {
    const seq = (this._seq = (this._seq || 0) + 1);
    this.setData({ top: getApp().globalData.statusBarHeight, today: today(), serviceDate: today() });
    const app = getApp();
    app.ready().then(() => {
      if (!app.globalData.user) {
        wx.redirectTo({ url: '/pages/login/index?from=request' });
        return;
      }
      api.get('/api/pets?state=active')
        .then((res) => {
          if (seq !== this._seq) return;
          const pets = (res.items || []).map((p) => ({ id: p.id, name: p.name, species: p.species }));
          this.setData({
            pets,
            petLabels: pets.map((p) => `${p.name} · ${p.species === 'dog' ? '狗' : p.species === 'cat' ? '猫' : '其他'}`),
            petIndex: pets.length ? 0 : -1
          });
        })
        .catch(() => this.setData({ petLabels: [] }));
    });
  },

  onType(e) {
    this.setData({ serviceType: e.currentTarget.dataset.type, errors: {} });
  },

  onPet(e) {
    this.setData({ petIndex: Number(e.detail.value) });
  },

  onDate(e) {
    this.setData({ serviceDate: e.detail.value });
  },

  onStart(e) {
    this.setData({ startTime: e.detail.value });
  },

  onEnd(e) {
    this.setData({ endTime: e.detail.value });
  },

  onDistrict(e) {
    this.setData({ districtIndex: Number(e.detail.value) });
  },

  onDogSize(e) {
    this.setData({ dogSizeIndex: Number(e.detail.value) });
  },

  onInput(e) {
    const key = e.currentTarget.dataset.key;
    this.setData({ [key]: e.detail.value });
  },

  onFree(e) {
    this.setData({ freeConfirmed: e.detail.value });
  },

  submit() {
    if (this.data.saving) return;
    const pet = this.data.pets[this.data.petIndex];
    const body = {
      serviceType: this.data.serviceType,
      petId: pet ? pet.id : '',
      serviceDate: this.data.serviceDate,
      startTime: this.data.startTime,
      endTime: this.data.endTime,
      district: this.data.districtIndex >= 0 ? DISTRICTS[this.data.districtIndex] : '',
      areaText: this.data.areaText,
      address: this.data.address,
      price: this.data.price,
      freeConfirmed: this.data.freeConfirmed,
      notes: this.data.notes
    };
    if (this.data.serviceType === 'dog_walking') {
      body.dogSize = this.data.dogSizeIndex >= 0 ? DOG_SIZES[this.data.dogSizeIndex] : '';
      body.leashNote = this.data.leashNote;
    } else {
      body.feedTimes = Number(this.data.feedTimes);
      body.portion = this.data.portion;
      body.handover = this.data.handover;
    }

    this.setData({ saving: true, errors: {} });
    api.post('/api/requests', body)
      .then((res) => {
        this.setData({ saving: false });
        wx.redirectTo({ url: `/pages/request-detail/index?id=${res.request.id}` });
      })
      .catch((err) => {
        this.setData({ saving: false, errors: err.fields || { form: err.message || '提交失败' } });
      });
  },

  onBack() {
    wx.navigateBack();
  }
});
