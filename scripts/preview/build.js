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
  }
];

fs.mkdirSync(OUT, { recursive: true });
for (const item of CASES) {
  const html = buildPage({ pagePath: item.page, data: item.data, tabIndex: item.tab });
  fs.writeFileSync(path.join(OUT, `${item.name}.html`), html, 'utf8');
}
console.log(`[preview] 已生成 ${CASES.length} 个页面 → ${path.relative(process.cwd(), OUT)}`);
