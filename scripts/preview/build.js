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
  }
];

fs.mkdirSync(OUT, { recursive: true });
for (const item of CASES) {
  const html = buildPage({ pagePath: item.page, data: item.data, tabIndex: item.tab });
  fs.writeFileSync(path.join(OUT, `${item.name}.html`), html, 'utf8');
}
console.log(`[preview] 已生成 ${CASES.length} 个页面 → ${path.relative(process.cwd(), OUT)}`);
