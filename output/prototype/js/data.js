/* 演示数据：三只宠物（布丁／橘子／大熊）+ 四个角色 + 一条完整撮合链路
 * 所有金额单位为人民币元，价格为用户自填、平台不收款。
 */
window.SEED = {
  v: 'cz-1.0.6',
  data: {
    clock: null,
    session: { loggedIn: false, userId: '' },
    activePet: 'p_buding',

    users: {
      u_me: {
        id: 'u_me', nickname: '小满', avatar: '', bio: '养了三只猫和一只大熊', joined: '2025-03-18',
        district: '青秀区', phone: '', verified: false,
        stats: { completed: 4, confirmed: 4, reviews: 3, good: 3 }
      },
      u_ayu: {
        id: 'u_ayu', nickname: '阿柚', avatar: '', bio: '青秀山常驻，早晚各一趟', joined: '2024-11-02',
        district: '青秀区', phone: '', verified: false,
        stats: { completed: 12, confirmed: 12, reviews: 9, good: 9 }
      },
      u_laozhou: {
        id: 'u_laozhou', nickname: '老周', avatar: '', bio: '退休，时间充裕，喜欢大型犬', joined: '2026-02-14',
        district: '兴宁区', phone: '', verified: false,
        stats: { completed: 3, confirmed: 4, reviews: 4, good: 3 }
      },
      u_new: {
        id: 'u_new', nickname: '新来的猫奴', avatar: '', bio: '', joined: '2026-11-28',
        district: '良庆区', phone: '', verified: false,
        stats: { completed: 0, confirmed: 0, reviews: 0, good: 0 }
      },
      u_ops: { id: 'u_ops', nickname: '审核员 · 韦', avatar: '', bio: '', joined: '2024-06-01', district: '', phone: '', verified: true, stats: { completed: 0, confirmed: 0, reviews: 0, good: 0 } }
    },

    pets: [
      {
        id: 'p_buding', ownerId: 'u_me', name: '布丁', species: 'cat', breed: '金渐层', gender: '母',
        birthday: '2023-05-12', weight: 4.2, neutered: '已绝育', avatar: 'assets/pet_buding.png',
        photos: ['assets/pet_buding.png'], visibility: 'community', archived: false, updatedAt: '2026-11-20 10:12',
        health: {
          lastVaccine: '2026-05-20', nextVaccine: '2027-05-20', lastDeworm: '2026-11-12', nextDeworm: '2026-12-11',
          allergy: '对海鲜类零食过敏，会挠耳朵', history: '2025 年 8 月有轻微尿闭，已痊愈', meds: [
            { id: 'm1', name: '赖氨酸', dose: '250mg', freq: '每日一次', start: '2026-11-01', end: '', note: '拌在湿粮里' }
          ]
        },
        reminders: { vaccine: true, deworm: true, denied: false }
      },
      {
        id: 'p_juzi', ownerId: 'u_me', name: '橘子', species: 'cat', breed: '橘白狸花', gender: '公',
        birthday: '2024-08-01', weight: 3.8, neutered: '未绝育', avatar: 'assets/pet_juzi.png',
        photos: ['assets/pet_juzi.png'], visibility: 'community', archived: false, updatedAt: '2026-11-28 19:30',
        health: {
          lastVaccine: '2026-08-14', nextVaccine: '2027-08-14', lastDeworm: '2026-10-20', nextDeworm: '2026-12-04',
          allergy: '', history: '', meds: []
        },
        reminders: { vaccine: true, deworm: false, denied: true }
      },
      {
        id: 'p_daxiong', ownerId: 'u_me', name: '大熊', species: 'dog', breed: '阿拉斯加', gender: '公',
        birthday: '2021-03-20', weight: 32, neutered: '已绝育', avatar: 'assets/pet_daxiong.png',
        photos: ['assets/pet_daxiong.png'], visibility: 'private', archived: false, updatedAt: '2026-12-01 08:05',
        health: {
          lastVaccine: '2026-09-02', nextVaccine: '2027-09-02', lastDeworm: '2026-11-25', nextDeworm: '2026-12-25',
          allergy: '', history: '髋关节轻度发育不良，避免长时间上下楼梯', meds: [
            { id: 'm2', name: '关节软骨素', dose: '1 片', freq: '每日两次', start: '2026-10-01', end: '2027-01-01', note: '随餐' }
          ]
        },
        reminders: { vaccine: false, deworm: false, denied: false }
      },
      {
        id: 'p_doudou', ownerId: 'u_ayu', name: '豆豆', species: 'cat', breed: '英短蓝白', gender: '母',
        birthday: '2020-09-18', weight: 4.6, neutered: '已绝育', avatar: '', photos: [], visibility: 'private',
        archived: false, updatedAt: '2026-10-02 11:00',
        health: { lastVaccine: '', nextVaccine: '', lastDeworm: '', nextDeworm: '', allergy: '鸡肉', history: '', meds: [] },
        reminders: { vaccine: false, deworm: false, denied: false }
      },
      {
        id: 'p_xiaomi', ownerId: 'u_me', name: '小米', species: 'cat', breed: '中华田园猫', gender: '母',
        birthday: '2016-04-08', weight: 3.1, neutered: '已绝育', avatar: '', photos: [], visibility: 'private',
        archived: true, archivedAt: '2026-06-02', updatedAt: '2026-06-02 15:40',
        health: { lastVaccine: '2025-09-01', nextVaccine: '', lastDeworm: '', nextDeworm: '', allergy: '', history: '', meds: [] },
        reminders: { vaccine: false, deworm: false, denied: false }
      },
      {
        id: 'p_duoduo', ownerId: 'u_ayu', name: '多多', species: 'dog', breed: '拉布拉多', gender: '公',
        birthday: '2022-06-15', weight: 28, neutered: '已绝育', avatar: '', photos: [], visibility: 'community',
        archived: false, updatedAt: '2026-11-01 09:00',
        health: { lastVaccine: '', nextVaccine: '', lastDeworm: '', nextDeworm: '', allergy: '', history: '', meds: [] },
        reminders: { vaccine: false, deworm: false, denied: false }
      }
    ],

    follows: [{ from: 'u_me', to: 'u_ayu' }, { from: 'u_laozhou', to: 'u_me' }],
    blocks: [],
    likes: ['po_1'],
    saves: ['po_1', 'po_4'],

    topics: [
      { id: 't_walk', name: '青秀山散步', count: 128, desc: '' },
      { id: 't_food', name: '喂养日常', count: 96, desc: '' },
      { id: 't_new', name: '新手养猫', count: 74, desc: '' },
      { id: 't_market', name: '周末市集', count: 41, desc: '' }
    ],

    posts: [
      {
        id: 'po_1', title: '青秀山散步日记', authorId: 'u_ayu', petId: 'p_duoduo', text: '早上六点半的青秀山几乎没人，多多一路小跑上到观音禅寺，回来就在石阶上不肯走了。',
        images: ['assets/community_photo.png'], topic: 't_walk', likes: 24, comments: 3, saves: 6,
        createdAt: '2026-12-03 07:12', status: 'published', moderation: null
      },
      {
        id: 'po_2', title: '阳台午后两点', authorId: 'u_laozhou', petId: null, text: '阳台下午三点的光刚好，两只都在窗台上摊着。换毛季记得多梳。',
        images: ['assets/pet_juzi.png'], topic: 't_food', likes: 11, comments: 1, saves: 2,
        createdAt: '2026-12-02 15:40', status: 'published', moderation: null
      },
      {
        id: 'po_3', title: '第一次剪指甲', authorId: 'u_me', petId: 'p_buding', text: '布丁第一次剪指甲，全程没有挣扎，剪完自己跑去吃了半碗。',
        images: ['assets/pet_buding.png'], topic: 't_new', likes: 8, comments: 2, saves: 1,
        createdAt: '2026-12-01 21:03', status: 'published', moderation: null
      },
      {
        id: 'po_4', title: '周末宠物市集', authorId: 'u_ayu', petId: null, text: '本周六南湖公园有宠物市集，主要是领养和旧物交换，带狗的话记得牵引。',
        images: [], topic: 't_market', likes: 31, comments: 4, saves: 12,
        createdAt: '2026-11-30 10:20', status: 'published', moderation: null
      },
      {
        id: 'po_5', title: '两个月能洗澡吗', authorId: 'u_new', petId: null, text: '新手求问，两个月的小猫可以洗澡吗，家里已经开暖气了。',
        images: [], topic: 't_new', likes: 5, comments: 6, saves: 0,
        createdAt: '2026-11-29 22:15', status: 'published', moderation: null
      }
    ],

    comments: [
      { id: 'c1', postId: 'po_1', authorId: 'u_me', parentId: null, rootId: null, text: '这个季节早上山上有点凉，记得给它带水。', createdAt: '2026-12-03 08:02', deleted: false },
      { id: 'c2', postId: 'po_1', authorId: 'u_ayu', parentId: 'c1', rootId: 'c1', text: '带了，它喝得比我还多。', createdAt: '2026-12-03 08:20', deleted: false },
      { id: 'c3', postId: 'po_1', authorId: 'u_laozhou', parentId: 'c2', rootId: 'c1', text: '阿拉斯加是不是也能走这么远，我家这只走两步就要歇。', createdAt: '2026-12-03 09:05', deleted: false },
      { id: 'c4', postId: 'po_1', authorId: 'u_ayu', parentId: 'c3', rootId: 'c1', text: '大型犬慢一点更稳，别硬撑。', createdAt: '2026-12-03 09:40', deleted: false },
      { id: 'c5', postId: 'po_3', authorId: 'u_ayu', parentId: null, rootId: null, text: '布丁也太乖了。', createdAt: '2026-12-01 21:30', deleted: false },
      { id: 'c6', postId: 'po_3', authorId: 'u_me', parentId: 'c5', rootId: 'c5', text: '主要是剪的时候没让它看见工具。', createdAt: '2026-12-01 21:44', deleted: false }
    ],

    requests: [
      {
        id: 'r_1', publisherId: 'u_me', petId: 'p_daxiong', type: '遛狗', date: '2026-12-06', start: '08:00', end: '09:00',
        district: '青秀区', areaText: '青秀区 · 青秀山北门', address: '青秀区凤岭南路 12 号 3 栋 1802',
        price: 45, notes: '它看到别的狗会激动，需要绕开人群走。', state: '待接单',
        selectedProviderId: null, addressSharedAt: null, createdAt: '2026-12-03 09:20', expiresAt: '2026-12-06 08:00',
        form: { dogSize: '大型犬（25kg 以上）', leash: '需要短牵引，遇狗绕行', feedTimes: '', portion: '', entryNote: '' },
        cancelRequest: null, completionRequest: null
      },
      {
        id: 'r_2', publisherId: 'u_me', petId: 'p_buding', type: '上门喂食', date: '2026-12-07', start: '18:30', end: '19:00',
        district: '青秀区', areaText: '青秀区 · 南湖', address: '青秀区双拥路 8 号 2 单元 601',
        price: 38, notes: '湿粮半罐，水要换新的。', state: '待接单',
        selectedProviderId: null, addressSharedAt: null, createdAt: '2026-12-04 08:05', expiresAt: '2026-12-07 18:30',
        form: { dogSize: '', leash: '', feedTimes: '1 次', portion: '湿粮半罐 + 干粮 30g', entryNote: '门口密码锁，确认后单独告知' },
        cancelRequest: null, completionRequest: null
      },
      {
        id: 'r_3', publisherId: 'u_me', petId: 'p_daxiong', type: '遛狗', date: '2026-12-05', start: '08:00', end: '09:00',
        district: '青秀区', areaText: '青秀区 · 青秀山北门', address: '青秀区凤岭南路 12 号 3 栋 1802',
        price: 45, notes: '它看到别的狗会激动，需要绕开人群走。', state: '已确认',
        selectedProviderId: 'u_ayu', addressSharedAt: null, createdAt: '2026-12-01 19:00', expiresAt: '2026-12-05 08:00',
        form: { dogSize: '大型犬（25kg 以上）', leash: '需要短牵引，遇狗绕行', feedTimes: '', portion: '', entryNote: '' },
        cancelRequest: null, completionRequest: null
      },
      {
        id: 'r_4', publisherId: 'u_me', petId: 'p_buding', type: '上门喂食', date: '2026-12-04', start: '07:30', end: '08:00',
        district: '青秀区', areaText: '青秀区 · 南湖', address: '青秀区双拥路 8 号 2 单元 601',
        price: 38, notes: '湿粮半罐，水要换新的。', state: '履约中',
        selectedProviderId: 'u_ayu', addressSharedAt: '2026-12-03 20:10', createdAt: '2026-11-30 11:00', expiresAt: '2026-12-04 07:30',
        form: { dogSize: '', leash: '', feedTimes: '1 次', portion: '湿粮半罐 + 干粮 30g', entryNote: '门口密码锁，确认后单独告知' },
        cancelRequest: null, completionRequest: null
      },
      {
        id: 'r_5', publisherId: 'u_me', petId: 'p_daxiong', type: '遛狗', date: '2026-11-28', start: '08:00', end: '09:00',
        district: '青秀区', areaText: '青秀区 · 青秀山北门', address: '青秀区凤岭南路 12 号 3 栋 1802',
        price: 40, notes: '', state: '已完成',
        selectedProviderId: 'u_ayu', addressSharedAt: '2026-11-27 21:00', createdAt: '2026-11-24 10:00', expiresAt: '2026-11-28 08:00',
        form: { dogSize: '大型犬（25kg 以上）', leash: '短牵引', feedTimes: '', portion: '', entryNote: '' },
        cancelRequest: null, completionRequest: { by: 'u_me', at: '2026-11-28 09:12' }, completedAt: '2026-11-28 09:40'
      },
      {
        id: 'r_6', publisherId: 'u_me', petId: 'p_buding', type: '上门喂食', date: '2026-11-30', start: '18:30', end: '19:00',
        district: '青秀区', areaText: '青秀区 · 南湖', address: '青秀区双拥路 8 号 2 单元 601',
        price: 38, notes: '', state: '已取消',
        selectedProviderId: 'u_ayu', addressSharedAt: null, createdAt: '2026-11-27 14:00', expiresAt: '2026-11-30 18:30',
        form: { dogSize: '', leash: '', feedTimes: '1 次', portion: '湿粮半罐', entryNote: '' },
        cancelRequest: { by: 'u_ayu', reason: '临时有事，当天赶不回来', at: '2026-11-29 12:00', agreedBy: 'u_me', agreedAt: '2026-11-29 12:20' },
        completionRequest: null, canceledAt: '2026-11-29 12:20'
      },
      {
        id: 'r_7', publisherId: 'u_me', petId: 'p_daxiong', type: '遛狗', date: '2026-12-02', start: '08:00', end: '09:00',
        district: '青秀区', areaText: '青秀区 · 青秀山北门', address: '青秀区凤岭南路 12 号 3 栋 1802',
        price: 45, notes: '', state: '已失效',
        selectedProviderId: null, addressSharedAt: null, createdAt: '2026-11-26 09:00', expiresAt: '2026-12-02 08:00',
        form: { dogSize: '大型犬（25kg 以上）', leash: '', feedTimes: '', portion: '', entryNote: '' },
        cancelRequest: null, completionRequest: null, expiredAt: '2026-12-02 08:00'
      },
      {
        id: 'r_8', publisherId: 'u_ayu', petId: 'p_duoduo', type: '遛狗', date: '2026-12-08', start: '17:00', end: '18:00',
        district: '青秀区', areaText: '青秀区 · 南湖公园', address: '青秀区双拥路 22 号 1 栋 302',
        price: 50, notes: '它比较兴奋，出门先绕两圈消耗一下。', state: '待接单',
        selectedProviderId: null, addressSharedAt: null, createdAt: '2026-12-03 16:30', expiresAt: '2026-12-08 17:00',
        form: { dogSize: '中大型犬（15–25kg）', leash: '短牵引', feedTimes: '', portion: '', entryNote: '' },
        cancelRequest: null, completionRequest: null
      },
      {
        id: 'r_9', publisherId: 'u_me', petId: 'p_buding', type: '上门喂食', date: '2026-12-06', start: '12:00', end: '12:30',
        district: '青秀区', areaText: '青秀区 · 南湖', address: '青秀区双拥路 8 号 2 单元 601',
        price: 38, notes: '', state: '已确认',
        selectedProviderId: 'u_laozhou', addressSharedAt: '2026-12-03 18:00', createdAt: '2026-12-02 10:00', expiresAt: '2026-12-06 12:00',
        form: { dogSize: '', leash: '', feedTimes: '1 次', portion: '湿粮半罐', entryNote: '' },
        cancelRequest: { by: 'u_laozhou', reason: '当天中午有家庭安排', at: '2026-12-04 08:30' }, completionRequest: null
      },
      {
        id: 'r_11', publisherId: 'u_me', petId: 'p_juzi', type: '遛狗', date: '2026-11-10', start: '08:00', end: '09:00',
        district: '青秀区', areaText: '青秀区 · 南湖公园', address: '青秀区双拥路 8 号 2 单元 601',
        price: 40, notes: '', state: '已完成',
        selectedProviderId: 'u_laozhou', addressSharedAt: '2026-11-09 20:00', createdAt: '2026-11-06 09:00', expiresAt: '2026-11-10 08:00',
        form: { dogSize: '中型犬（10–25kg）', leash: '', feedTimes: '', portion: '', entryNote: '' },
        cancelRequest: null, completionRequest: { by: 'u_laozhou', at: '2026-11-10 09:00' }, completedAt: '2026-11-10 09:10'
      },
      {
        id: 'r_10', publisherId: 'u_me', petId: 'p_daxiong', type: '遛狗', date: '2026-11-20', start: '08:00', end: '09:00',
        district: '青秀区', areaText: '青秀区 · 青秀山北门', address: '青秀区凤岭南路 12 号 3 栋 1802',
        price: 45, notes: '', state: '已完成',
        selectedProviderId: 'u_ayu', addressSharedAt: '2026-11-19 19:00', createdAt: '2026-11-16 09:00', expiresAt: '2026-11-20 08:00',
        form: { dogSize: '大型犬（25kg 以上）', leash: '', feedTimes: '', portion: '', entryNote: '' },
        cancelRequest: null, completionRequest: { by: 'u_ayu', at: '2026-11-20 09:05' }, completedAt: '2026-11-20 09:20'
      }
    ],

    applications: [
      { id: 'a_1', requestId: 'r_1', applicantId: 'u_ayu', message: '这个时间我常在青秀山，可以走北门那条缓坡，避开广场舞人群。', status: 'pending', createdAt: '2026-12-03 11:02' },
      { id: 'a_2', requestId: 'r_1', applicantId: 'u_laozhou', message: '我住兴宁区，骑车过去二十分钟，大型犬有经验。', status: 'pending', createdAt: '2026-12-03 13:40' },
      { id: 'a_3', requestId: 'r_3', applicantId: 'u_ayu', message: '可以接。', status: 'selected', createdAt: '2026-12-01 20:10' },
      { id: 'a_4', requestId: 'r_4', applicantId: 'u_ayu', message: '七点半到，喂完会拍照。', status: 'selected', createdAt: '2026-11-30 12:00' },
      { id: 'a_5', requestId: 'r_9', applicantId: 'u_laozhou', message: '中午可以过去。', status: 'selected', createdAt: '2026-12-02 11:20' }
    ],

    convs: [
      {
        id: 'cv_3', requestId: 'r_3', participants: ['u_me', 'u_ayu'], unread: { u_me: 1, u_ayu: 0 },
        messages: [
          { id: 'g1', from: 'sys', type: 'sys', text: '你已被选为这单的接单方，双方可在此沟通服务细节。', at: '2026-12-01 20:12' },
          { id: 'g2', from: 'u_me', type: 'text', text: '明早八点北门见，它叫大熊。', at: '2026-12-04 08:20' },
          { id: 'g3', from: 'u_ayu', type: 'text', text: '好，我提前十分钟到。', at: '2026-12-04 08:35' }
        ]
      },
      {
        id: 'cv_4', requestId: 'r_4', participants: ['u_me', 'u_ayu'], unread: { u_me: 0, u_ayu: 0 },
        messages: [
          { id: 'g4', from: 'sys', type: 'sys', text: '地址已由发布方分享给你，仅本单可见。', at: '2026-12-03 20:10' },
          { id: 'g5', from: 'u_me', type: 'text', text: '密码锁 2580，进门左手就是猫碗。', at: '2026-12-03 20:11' },
          { id: 'g6', from: 'u_ayu', type: 'text', text: '到了，布丁已经在门口等着。', at: '2026-12-04 07:32' },
          { id: 'g7', from: 'u_ayu', type: 'image', text: '[图片]', at: '2026-12-04 07:50' }
        ]
      },
      {
        id: 'cv_9', requestId: 'r_9', participants: ['u_me', 'u_laozhou'], unread: { u_me: 1, u_laozhou: 0 },
        messages: [
          { id: 'g8', from: 'sys', type: 'sys', text: '对方发起了取消请求，等待你处理。', at: '2026-12-04 08:31' },
          { id: 'g9', from: 'u_laozhou', type: 'text', text: '家里临时有事，中午这趟恐怕赶不上，你看要不要取消。', at: '2026-12-04 08:30' }
        ]
      }
    ],

    reviews: [
      {
        id: 'rv_1', requestId: 'r_10', reviewerId: 'u_me', revieweeId: 'u_ayu', role: 'owner',
        dims: { 守时: 5, 沟通: 5, 照护执行: 5 }, rating: 5,
        text: '提前到了，回来还发了视频，大熊很认他。', tags: ['守时', '会拍照'],
        createdAt: '2026-11-20 20:10', outcome: 'completed', status: 'active'
      },
      {
        id: 'rv_2', requestId: 'r_10', reviewerId: 'u_ayu', revieweeId: 'u_me', role: 'provider',
        dims: { 需求描述: 5, 沟通: 4, 现场配合: 5 }, rating: 4.7,
        text: '需求写得很清楚，只是当天回复消息慢了点，交接等了十几分钟。', tags: ['描述清楚'],
        createdAt: '2026-11-20 21:02', outcome: 'completed', status: 'appealed', appealId: 'ap_1'
      }
    ],

    notifications: [
      {
        id: 'n_1', to: 'u_me', type: 'interaction', kind: 'comment', title: '阿柚回复了你',
        body: '带了，它喝得比我还多。', target: '/post/po_1', entityId: 'po_1',
        createdAt: '2026-12-03 08:20', read: false, snapshot: 'c2'
      },
      {
        id: 'n_2', to: 'u_me', type: 'request', kind: 'application', title: '收到 2 条接单申请',
        body: '大熊 · 12月6日 08:00 遛狗', target: '/request/r_1/manage', entityId: 'r_1',
        createdAt: '2026-12-03 13:40', read: false, snapshot: null
      },
      {
        id: 'n_3', to: 'u_me', type: 'system', kind: 'reminder', title: '橘子 · 驱虫将在 1 天后到期',
        body: '12月4日到期，可在档案内修改日期或关闭提醒。', target: '/pet/p_juzi/reminders', entityId: 'p_juzi',
        createdAt: '2026-12-03 09:00', read: false, snapshot: null
      },
      {
        id: 'n_4', to: 'u_me', type: 'request', kind: 'cancel', title: '老周请求取消 12月6日 的喂食',
        body: '需要你同意后才会取消。', target: '/order/r_9', entityId: 'r_9',
        createdAt: '2026-12-04 08:31', read: false, snapshot: null
      },
      {
        id: 'n_5', to: 'u_me', type: 'system', kind: 'review', title: '评价邀请：11月28日 遛狗',
        body: '评价期还剩 1 天。', target: '/review/r_5', entityId: 'r_5',
        createdAt: '2026-12-03 10:00', read: true, snapshot: null
      },
      {
        id: 'n_6', to: 'u_ayu', type: 'request', kind: 'selected', title: '你被选为接单方',
        body: '小满 · 12月5日 08:00 遛狗', target: '/order/r_3', entityId: 'r_3',
        createdAt: '2026-12-01 20:12', read: false, snapshot: null
      },
      {
        id: 'n_8', to: 'u_ayu', type: 'request', kind: 'review', title: '评价邀请：11月30日 上门喂食',
        body: '订单已取消，可在 7 天内提交取消后评价', target: '/order/r_6', entityId: 'r_6',
        createdAt: '2026-11-29 12:21', read: true, snapshot: null
      },
      {
        id: 'n_7', to: 'u_laozhou', type: 'request', kind: 'rejected', title: '这单已选择其他接单方',
        body: '大熊 · 12月6日 08:00 遛狗', target: '/request/r_1', entityId: 'r_1',
        createdAt: '2026-12-04 09:10', read: true, snapshot: null
      }
    ],

    reports: [
      {
        id: 'rp_1', reporterId: 'u_me', targetType: 'post', targetId: 'po_5', targetLabel: '帖子「新手求问，两个月的小猫可以洗澡吗」',
        reason: '虚假信息', detail: '内容里留了站外引流二维码。', evidence: [], status: 'processing',
        createdAt: '2026-12-03 21:10', handler: null, action: null, note: null
      },
      {
        id: 'rp_2', reporterId: 'u_me', targetType: 'review', targetId: 'rv_2', targetLabel: '评价：11月20日 遛狗',
        reason: '评价申诉', detail: '评价内容与实际不符，我并没有拖延交接。', evidence: ['assets/pet_daxiong.png'], status: 'submitted',
        createdAt: '2026-12-02 09:40', handler: null, action: null, note: null
      },
      {
        id: 'rp_3', reporterId: 'u_me', targetType: 'comment', targetId: 'c3', targetLabel: '评论：阿拉斯加是不是也能走这么远',
        reason: '骚扰辱骂', detail: '', evidence: [], status: 'resolved',
        createdAt: '2026-11-25 18:00', handler: 'u_ops', action: '维持内容', note: '未构成骚扰，已告知举报人', resolvedAt: '2026-11-26 10:20'
      }
    ],

    appeals: [
      {
        id: 'ap_1', reviewId: 'rv_2', appellantId: 'u_me', reason: '当天在开会，十分钟内就回复了并说明了情况，并没有拖延交接。',
        evidence: [], status: 'submitted', handler: null, decision: null, createdAt: '2026-12-02 09:40', reportId: 'rp_2'
      }
    ],

    // 争议工单：仅记录双方陈述与平台建议，不裁决费用
    disputes: [
      {
        id: 'ds_1', requestId: 'r_9', openedBy: 'u_laozhou', againstId: 'u_me',
        reason: '接单方临时取消，发布方不同意', status: 'open',
        createdAt: '2026-12-04 08:40', handler: null, action: null, note: null, resolvedAt: null,
        statements: [
          { by: 'u_laozhou', text: '当天中午家里临时有安排，赶不回来，愿意按约定补偿一半。', at: '2026-12-04 08:40' },
          { by: 'u_me', text: '时间早就定好了，我这边也推掉了别的安排，希望按原价处理。', at: '2026-12-04 09:05' }
        ]
      }
    ],

    grants: [
      { petId: 'p_buding', requestId: 'r_4', granteeId: 'u_ayu', fields: ['allergy', 'history', 'meds'], grantedAt: '2026-12-03 20:10', expiresAt: '2026-12-05 08:00', revokedAt: null }
    ],

    settings: {
      notify: { interaction: true, request: true, system: true, marketing: false },
      privacy: { profilePublic: true, petCommunity: true, showDistrict: true },
      agreements: { terms: '2026-01-10', privacy: '2026-01-10' }
    },

    moderationQueue: [
      { id: 'mq_1', postId: 'po_5', rule: 'R-EXT-LINK', hit: '正文含站外二维码', level: 'high', at: '2026-12-03 21:10' }
    ],

    audit: [],

    // 治理：账号状态靠 sanctions 记录，规则带版本，异常需求只标记不判责
    sanctions: [
      { id: 'sc_1', userId: 'u_new', type: 'restrict', reason: '站外引流被举报成立', until: '2026-12-10 10:00', at: '2026-12-03 21:20', by: 'u_ops', caseId: 'rp_1', liftedAt: null },
      { id: 'sc_0', userId: 'u_laozhou', type: 'warn', reason: '连续两次临近开始取消', until: null, at: '2026-11-29 12:30', by: 'u_ops', caseId: 'ds_1', liftedAt: null }
    ],

    rules: [
      { id: 'R-EXT-LINK', name: '站外联系方式与二维码', level: '高', action: '屏蔽内容并提醒作者', enabled: true, hits: 3 },
      { id: 'R-LIVE-TRADE', name: '活体买卖、繁殖与弃养', level: '高', action: '屏蔽内容并限制发布 7 天', enabled: true, hits: 1 },
      { id: 'R-SPAM-REPEAT', name: '短时间内重复发布相同内容', level: '中', action: '折叠重复内容', enabled: true, hits: 4 },
      { id: 'R-PRICE-OUTLIER', name: '价格显著偏离同类区间', level: '低', action: '仅标记，进入人工关注', enabled: true, hits: 2 },
      { id: 'R-VAGUE-ADDR', name: '地址仅到城区且缺少门牌', level: '低', action: '提示补充，不拦截', enabled: false, hits: 0 }
    ],
    ruleVersion: { v: 'v1.4', at: '2026-11-20', by: 'u_ops', note: '价格异常改为只标记不处罚' },
    ruleHistory: [
      { v: 'v1.4', at: '2026-11-20', by: 'u_ops', note: '「价格显著偏离同类」由自动折叠改为只标记，进人工关注' },
      { v: 'v1.3', at: '2026-10-08', by: 'u_ops', note: '站外引流改为屏蔽内容并提醒作者，不再直接限制账号' },
      { v: 'v1.2', at: '2026-09-01', by: 'u_ops', note: '补充活体买卖规则，命中即屏蔽并限制发布' }
    ],

    anomalies: [
      { id: 'an_1', requestId: 'r_1', kind: '同一宠物 3 天内发布 2 条需求', level: '低', detail: '大熊在 12-05 与 12-06 各有一条遛狗需求', status: 'open', handler: null, note: null, resolvedAt: null },
      { id: 'an_2', requestId: 'r_9', kind: '临近开始时间发起取消', level: '低', detail: '开始前 3.5 小时由接单方发起取消', status: 'open', handler: null, note: null, resolvedAt: null },
      { id: 'an_3', requestId: 'r_2', kind: '门禁信息写在公开需求里', level: '中', detail: '备注含「门口密码锁」，公开后所有人可见', status: 'watched', handler: 'u_ops', note: '已提醒发布方改为确认后告知', resolvedAt: '2026-12-04 09:20' }
    ],

    accessLog: [
      { id: 'ac_1', at: '2026-12-04 10:12', actor: 'u_ops', caseId: 'ds_1', field: '订单详细地址', result: 'allow', reason: '取消争议核对交接时间' },
      { id: 'ac_2', at: '2026-12-04 09:58', actor: 'u_ops', caseId: '', field: '用户健康摘要', result: 'deny', reason: '未绑定工单，拒绝调阅' }
    ]
  }
};
