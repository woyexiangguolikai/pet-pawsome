#!/usr/bin/env node
'use strict';

/** 生成离线布局预览 HTML（每页一个文件），供 375px 截图回归 */

const fs = require('node:fs');
const path = require('node:path');
const { buildPage } = require('./render');

const OUT = path.resolve(__dirname, '..', '..', 'docs', 'preview');

const USER = {
  id: 'u_ff4627181a0f',
  nickname: '小满',
  avatarUrl: '',
  bio: '住在青秀区，养了三只猫',
  profileCompleted: true,
  joinedAt: '2026-12-01T02:00:00.000Z'
};

const STATS = { pets: 3, requests: 2, posts: 1 };

const CASES = [
  {
    name: '01-home-guest',
    page: 'home',
    tab: 0,
    data: { top: 24, greet: '早上好', user: null, stats: { pets: 0, requests: 0, posts: 0 }, loading: false }
  },
  {
    name: '02-home-user',
    page: 'home',
    tab: 0,
    data: { top: 24, greet: '早上好', user: USER, stats: STATS, loading: false }
  },
  {
    name: '03-login',
    page: 'login',
    data: { top: 24, reason: '登录后才能保存宠物档案与服务记录', redirect: '', loading: false, error: '', hint: '' }
  },
  {
    name: '04-login-error',
    page: 'login',
    data: {
      top: 24,
      reason: '',
      redirect: '',
      loading: false,
      error: '服务端未配置 WX_APPID / WX_SECRET，无法调用微信登录',
      hint: '本地联调：服务端未配置 WX_APPID / WX_SECRET，可用 AUTH_MODE=mock ALLOW_MOCK_AUTH=1 启动服务'
    }
  },
  {
    name: '05-me-guest',
    page: 'me',
    tab: 3,
    data: { top: 24, loading: false, user: null, initial: '宠', avatarFull: '', joinedText: '—', idText: '—', version: '1.0.0' }
  },
  {
    name: '06-me-user',
    page: 'me',
    tab: 3,
    data: {
      top: 24,
      loading: false,
      user: USER,
      initial: '小',
      avatarFull: '',
      joinedText: '2026.12.01',
      idText: 'u_ff462718…',
      version: '1.0.0'
    }
  },
  {
    name: '07-profile-edit',
    page: 'profile-edit',
    data: {
      top: 24,
      loading: false,
      saving: false,
      uploading: false,
      user: USER,
      avatarUrl: '',
      initial: '小',
      nickname: '小满',
      nickLen: 2,
      bio: '住在青秀区，养了三只猫',
      bioCount: 11,
      errors: {},
      dirty: false
    }
  },
  {
    name: '08-profile-edit-error',
    page: 'profile-edit',
    data: {
      top: 24,
      loading: false,
      saving: false,
      uploading: false,
      user: USER,
      avatarUrl: '',
      initial: '小',
      nickname: '满',
      nickLen: 1,
      bio: '',
      bioCount: 0,
      errors: { nickname: '昵称至少 2 个字' },
      dirty: true
    }
  },
  {
    name: '09-settings',
    page: 'settings',
    data: { top: 24, user: USER, idText: 'u_ff462718…', joinedText: '2026.12.01', version: '1.0.0', busy: false }
  },
  {
    name: '10-pets-empty',
    page: 'pets',
    data: { top: 24, loading: false, guest: false, error: '', items: [] }
  },
  {
    name: '11-community',
    page: 'community',
    tab: 1,
    data: { top: 24 }
  },
  {
    name: '12-services',
    page: 'services',
    tab: 2,
    data: { top: 24 }
  },
  {
    name: '13-pets-list',
    page: 'pets',
    data: {
      top: 24,
      tab: 'active',
      loading: false,
      guest: false,
      error: '',
      activeCount: 2,
      limit: 20,
      busyId: '',
      items: [
        { id: 'p_buding', name: '布丁', species: 'cat', breed: '英短', age: { label: '3岁9个月' }, visibility: 'community' },
        { id: 'p_juzi', name: '橘子', species: 'cat', breed: '中华田园', age: { label: '5岁5个月' }, visibility: 'private' }
      ]
    }
  },
  {
    name: '14-pets-archived',
    page: 'pets',
    data: {
      top: 24,
      tab: 'archived',
      loading: false,
      guest: false,
      error: '',
      activeCount: 1,
      limit: 20,
      busyId: '',
      items: [
        { id: 'p_milk', name: '奶糖', species: 'dog', breed: '柯基', age: { label: '6岁1个月' }, visibility: 'private' }
      ]
    }
  },
  {
    name: '15-pet-edit',
    page: 'pet-edit',
    data: {
      top: 24,
      loading: false,
      saving: false,
      id: 'p_buding',
      version: 4,
      name: '布丁',
      nameLen: 2,
      speciesIndex: 0,
      speciesLabels: ['猫', '狗', '其他'],
      breed: '英短',
      sexIndex: 0,
      sexLabels: ['母', '公', '不详'],
      birthday: '2023-03-02',
      today: '2026-12-04',
      weight: '4.2',
      visibility: 'community',
      ageLabel: '3岁9个月',
      errors: {}
    }
  },
  {
    name: '16-pet-edit-error',
    page: 'pet-edit',    data: {
      top: 24,
      loading: false,
      saving: false,
      id: '',
      version: 0,
      name: '一只名字写到二十个字以上的猫',
      nameLen: 14,
      speciesIndex: 0,
      speciesLabels: ['猫', '狗', '其他'],
      breed: '',
      sexIndex: 2,
      sexLabels: ['母', '公', '不详'],
      birthday: '2027-01-01',
      today: '2026-12-04',
      weight: '4.256',
      visibility: 'private',
      ageLabel: '',
      errors: { birthday: '生日不能晚于今天', weightKg: '体重最多两位小数' }
    }
  },
  {
    // 长列表：验证内容超出首屏后，固定底栏不遮挡最后一条与「新增宠物」
    name: '17-pets-list-scroll',
    page: 'pets',
    data: {
      top: 24,
      tab: 'active',
      loading: false,
      guest: false,
      error: '',
      activeCount: 8,
      limit: 20,
      busyId: '',
      items: ['布丁', '橘子', '奶糖', '团子', '花卷', '芝麻', '汤圆', '豆包'].map((name, i) => ({
        id: `p_demo_${i}`,
        name,
        species: i % 3 === 2 ? 'dog' : 'cat',
        breed: i % 3 === 2 ? '柯基' : '中华田园',
        age: { label: `${2 + i}岁${i}个月` },
        visibility: i % 2 === 0 ? 'community' : 'private'
      }))
    }
  },
  {
    // 个人主页信用卡：近 90 天三项 + 评价列表，检查三星数值与取消后评价标记
    name: '21-profile-credit',
    page: 'profile',
    data: {
      top: 24,
      id: 'u2',
      myId: 'u1',
      loading: false,
      error: '',
      user: { id: 'u2', nickname: '阿柚', avatarUrl: '', bio: '住在青秀区，常接遛狗和上门喂食', joinedAt: '2026-11-02T02:00:00.000Z' },
      initial: '阿',
      joined: '2026.11',
      isSelf: false,
      following: false,
      busy: false,
      credit: {
        window: { days: 90, timezone: 'Asia/Shanghai' },
        completedCount: 10,
        cancelledCount: 1,
        goodRate: 80,
        reviewCount: 10,
        goodCount: 8,
        cancelledReviewCount: 1,
        sample: 'ok',
        labels: { goodRate: '80%', sample: '' }
      },
      reviews: [
        { id: 'rv1', outcome: 'completed', overall: 5, starText: '★ 5', dateText: '12.01', text: '准时到，牵引绳收得很整齐。', tags: ['准时', '照护细心'] },
        { id: 'rv2', outcome: 'completed', overall: 4, starText: '★ 4', dateText: '11.28', text: '', tags: ['沟通顺畅'] },
        { id: 'rv3', outcome: 'cancelled', overall: 2, starText: '★ 2', dateText: '11.20', text: '临时改期，沟通还行。', tags: [] }
      ]
    }
  },
  {
    // 评价页点星：确认 375px 星级行不换行、点击态可辨
    name: '22-review-stars',
    page: 'review',
    data: {
      top: 24,
      id: 'o_1',
      loading: false,
      error: '',
      order: { id: 'o_1', status: 'completed', statusLabel: '已完成', serviceLabel: '遛狗', serviceDate: '2026-12-10', petName: '布丁' },
      state: { open: true, outcome: 'completed', code: 'REVIEW_OPEN', deadline: '2026-12-17T02:00:00.000Z' },
      mine: null,
      peer: null,
      dimensions: [
        { key: 'punctuality', label: '守时' },
        { key: 'communication', label: '沟通' },
        { key: 'execution', label: '照护执行' }
      ],
      tags: ['准时', '照护细心', '沟通顺畅', '照片及时', '态度友好'],
      stars: [1, 2, 3, 4, 5],
      scores: { punctuality: 4, communication: 5, execution: 0 },
      text: '',
      pickedTags: ['准时'],
      submitting: false,
      actionError: '',
      appealOpen: false,
      appealReason: '',
      appealSent: false
    }
  },
  {
    // 会话长列表：地址卡 + 健康摘要 + 多轮消息，检查末条与输入区不被遮挡
    name: '18-order-chat-scroll',
    page: 'order-chat',
    data: {
      top: 24,
      id: 'o_1',
      loading: false,
      error: '',
      myId: 'u1',
      viewer: 'owner',
      order: {
        id: 'o_1', status: 'in_progress', statusLabel: '履约中', terminal: false,
        serviceLabel: '遛狗', serviceDate: '2026-12-10', district: '青秀区', areaText: '青秀山北门',
        price: '52', petName: '布丁'
      },
      peer: { id: 'u2', nickname: '阿柚', avatarUrl: '' },
      session: { openedAt: '2026-12-04T02:00:00.000Z', lastMessageAt: '2026-12-04T02:40:00.000Z', readOnly: false, canSend: true, code: 'ACTIVE' },
      address: { shared: true, level: 'detail', canRead: true, code: 'SHARED_DETAIL', notice: '发布方已分享详细地址，请勿转发。', closed: false },
      health: { code: 'GRANTED', allowed: true },
      healthSummary: {
        fields: [
          { key: 'allergies', label: '过敏原及避忌', provided: true, text: '花生过敏' },
          { key: 'limits', label: '本次照护限制', provided: true, text: '不进卧室' },
          { key: 'meds', label: '当前用药注意', provided: false, text: '' }
        ]
      },
      blocked: false,
      presetOnly: false,
      presets: [],
      messages: [
        { id: 'm01', senderId: 'u1', kind: 'text', text: '明天 10 点在北门见面，牵引绳在鞋柜第二层。', createdAt: '12-04 02:10' },
        { id: 'm02', senderId: 'u2', kind: 'text', text: '收到，我提前十分钟到。', createdAt: '12-04 02:12' },
        { id: 'm03', senderId: 'u1', kind: 'address', address: { level: 'detail', areaText: '青秀区 青秀山北门', text: '南宁市青秀区凤岭南路 12 号 3 栋 501', closed: false, notice: '发布方已分享详细地址' }, createdAt: '12-04 02:13' },
        { id: 'm04', senderId: 'u2', kind: 'text', text: '布丁怕生，我进门会先坐着等它闻一闻。', createdAt: '12-04 02:15' },
        { id: 'm05', senderId: 'u1', kind: 'text', text: '好，零食在餐边柜，一次一小把。', createdAt: '12-04 02:18' },
        { id: 'm06', senderId: 'u2', kind: 'text', text: '出发了，预计 09:52 到北门。', createdAt: '12-04 02:20' },
        { id: 'm07', senderId: 'u1', kind: 'text', text: '辛苦，回来把牵引绳挂回原处就行。', createdAt: '12-04 02:22' },
        { id: 'm08', senderId: 'u2', kind: 'text', text: '已到家，布丁喝了半碗水，状态正常。', createdAt: '12-04 02:30' },
        { id: 'm09', senderId: 'u1', kind: 'text', text: '谢谢，照片我看到了。', createdAt: '12-04 02:33' },
        { id: 'm10', senderId: 'u2', kind: 'text', text: '明天同一时间可以继续。', createdAt: '12-04 02:36' },
        { id: 'm11', senderId: 'u1', kind: 'text', text: '可以，明天见。', createdAt: '12-04 02:38' },
        { id: 'm12', senderId: 'u2', kind: 'text', text: '好的，明天见。', createdAt: '12-04 02:40' }
      ],
      input: '',
      sending: false,
      actionError: ''
    }
  },
  {
    // 撤回/终态后的地址卡：只留区县与关闭提示，不出现门牌
    name: '19-order-chat-revoked',
    page: 'order-chat',
    data: {
      top: 24,
      id: 'o_2',
      loading: false,
      error: '',
      myId: 'u2',
      viewer: 'provider',
      order: {
        id: 'o_2', status: 'cancelled', statusLabel: '已取消', terminal: true,
        serviceLabel: '上门喂食', serviceDate: '2026-12-09', district: '兴宁区', areaText: '朝阳广场',
        price: '38', petName: '橘子'
      },
      peer: { id: 'u1', nickname: '小满', avatarUrl: '' },
      session: { openedAt: '2026-12-04T02:00:00.000Z', lastMessageAt: '2026-12-04T03:00:00.000Z', readOnly: true, canSend: false, code: 'SESSION_READ_ONLY' },
      address: { shared: false, level: 'area', canRead: false, closed: true, code: 'ADDRESS_REVOKED', notice: '发布方已撤回地址，后续不可查看。' },
      health: { code: 'GRANTED', allowed: true },
      healthSummary: {
        fields: [
          { key: 'allergies', label: '过敏原及避忌', provided: true, text: '花生过敏' },
          { key: 'limits', label: '本次照护限制', provided: false, text: '' },
          { key: 'meds', label: '当前用药注意', provided: false, text: '' }
        ]
      },
      blocked: false,
      presetOnly: false,
      presets: [],
      messages: [
        { id: 'm21', senderId: 'u1', kind: 'text', text: '这单先取消，家里临时有事。', createdAt: '12-04 02:50' },
        { id: 'm22', senderId: 'u1', kind: 'address', address: { level: 'area', areaText: '兴宁区 朝阳广场', text: '', closed: true, code: 'ADDRESS_REVOKED', notice: '发布方已撤回地址，后续不可查看。' }, createdAt: '12-04 02:51' },
        { id: 'm23', senderId: 'u2', kind: 'text', text: '好的，下次再约。', createdAt: '12-04 03:00' }
      ],
      input: '',
      sending: false,
      actionError: ''
    }
  },
  {
    // 拉黑期间：输入区换为预设短语，健康卡不展示
    name: '20-order-chat-blocked',
    page: 'order-chat',
    data: {
      top: 24,
      id: 'o_3',
      loading: false,
      error: '',
      myId: 'u2',
      viewer: 'provider',
      order: {
        id: 'o_3', status: 'confirmed', statusLabel: '已确认', terminal: false,
        serviceLabel: '遛狗', serviceDate: '2026-12-11', district: '青秀区', areaText: '南湖公园',
        price: '45', petName: '团子'
      },
      peer: { id: 'u1', nickname: '小满', avatarUrl: '' },
      session: { openedAt: '2026-12-04T02:00:00.000Z', lastMessageAt: null, readOnly: false, canSend: true, code: 'ACTIVE' },
      address: { shared: true, level: 'detail', canRead: false, closed: true, code: 'ADDRESS_BLOCKED', notice: '你们之间存在拉黑关系，地址不再展示。' },
      health: { code: 'BLOCKED', allowed: false },
      healthSummary: null,
      blocked: true,
      presetOnly: true,
      presets: [
        { key: 'on_the_way', text: '我在路上了，会按约定时间到达。' },
        { key: 'arrived', text: '我已到达约定地点。' },
        { key: 'late', text: '我可能晚到一会儿，请稍等。' },
        { key: 'done', text: '本次服务已完成，请确认。' },
        { key: 'dispute', text: '有争议，请联系平台处理。' }
      ],
      messages: [
        { id: 'm31', senderId: 'u1', kind: 'text', text: '按约定时间过来就行。', createdAt: '12-04 02:10' }
      ],
      input: '',
      sending: false,
      actionError: ''
    }
  },
  {
    name: '23-messages-list',
    page: 'messages',
    data: {
      top: 24,
      tab: 'all',
      tabs: [
        { key: 'all', label: '全部', unread: 3 },
        { key: 'order', label: '订单', unread: 2 },
        { key: 'interaction', label: '互动', unread: 0 },
        { key: 'reminder', label: '提醒', unread: 1 }
      ],
      unread: 3,
      loading: false,
      guest: false,
      error: '',
      hasMore: false,
      items: [
        {
          id: 'n1',
          category: 'order',
          title: '你被选中了',
          body: '发布方选择了你，请到订单详情查看服务安排。',
          link: '/pages/order-detail/index?id=o1',
          readAt: null,
          unread: true,
          timeText: '12月5日 09:00'
        },
        {
          id: 'n2',
          category: 'reminder',
          title: '疫苗计划临近',
          body: '宠物的疫苗计划日期临近，可在健康档案查看或修改日期。',
          link: '/pages/pet-edit/index?id=p1',
          readAt: null,
          unread: true,
          timeText: '12月5日 09:00'
        },
        {
          id: 'n3',
          category: 'order',
          title: '订单已完成',
          body: '本次服务已结束，可在 7 天内评价。',
          link: '/pages/order-detail/index?id=o2',
          readAt: null,
          unread: true,
          timeText: '12月4日 18:20'
        },
        {
          id: 'n4',
          category: 'interaction',
          title: '收到新评价',
          body: '对方已提交评价，可在个人主页查看。',
          link: '/pages/me/index',
          readAt: '2026-12-04T02:00:00.000Z',
          unread: false,
          timeText: '12月4日 10:02'
        },
        {
          id: 'n5',
          category: 'order',
          title: '对方分享了地址',
          body: '可在订单会话中查看当面地点。',
          link: '/pages/order-chat/index?id=o1',
          readAt: '2026-12-03T13:00:00.000Z',
          unread: false,
          timeText: '12月3日 21:00'
        }
      ]
    }
  },
  {
    name: '24-pet-health-plan',
    page: 'pet-edit',
    data: {
      top: 24,
      loading: false,
      saving: false,
      id: 'p1',
      version: 3,
      name: '布丁',
      nameLen: 2,
      speciesIndex: 1,
      speciesLabels: ['猫', '狗', '其他'],
      breed: '柯基',
      sexIndex: 0,
      sexLabels: ['母', '公', '不详'],
      birthday: '2023-04-12',
      today: '2026-12-05',
      weight: '11.2',
      visibility: 'private',
      ageLabel: '3 岁 7 个月',
      vaccineDate: '2026-12-12',
      dewormDate: '',
      healthVersion: 4,
      healthSaving: false,
      subscribeText: '已开启 · 剩 2 次',
      errors: {}
    }
  }
];

fs.mkdirSync(OUT, { recursive: true });
for (const item of CASES) {
  const html = buildPage({ pagePath: item.page, data: item.data, tabIndex: item.tab });
  // 统一 LF：输出与源文件换行无关，避免 Windows 下产生整文件差异
  fs.writeFileSync(path.join(OUT, `${item.name}.html`), html.replace(/\r\n/g, '\n'), 'utf8');
}
console.log(`[preview] 已生成 ${CASES.length} 个页面 → ${path.relative(process.cwd(), OUT)}`);
