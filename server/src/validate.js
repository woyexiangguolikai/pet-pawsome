'use strict';

/**
 * 输入校验。返回 { ok, value } 或 { ok:false, fields }。
 * 规则与原型 T01-2 一致：昵称 2–20 字，简介 ≤ 60 字。
 */

const CONTROL_CHARS = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/;

function charLength(s) {
  return Array.from(s).length;
}

function cleanString(v) {
  return typeof v === 'string' ? v.replace(/\r\n/g, '\n').trim() : v;
}

function validateNickname(input) {
  const v = cleanString(input);
  if (typeof v !== 'string') return { ok: false, message: '昵称格式不正确' };
  if (CONTROL_CHARS.test(v)) return { ok: false, message: '昵称包含不可见字符' };
  if (v.includes('\n')) return { ok: false, message: '昵称不能换行' };
  const n = charLength(v);
  if (n < 2) return { ok: false, message: '昵称至少 2 个字' };
  if (n > 20) return { ok: false, message: '昵称最多 20 个字' };
  return { ok: true, value: v };
}

function validateBio(input) {
  const v = cleanString(input == null ? '' : input);
  if (typeof v !== 'string') return { ok: false, message: '简介格式不正确' };
  if (CONTROL_CHARS.test(v)) return { ok: false, message: '简介包含不可见字符' };
  if (charLength(v) > 60) return { ok: false, message: '简介最多 60 个字' };
  return { ok: true, value: v };
}

function validateAvatarUrl(input) {
  if (input == null || input === '') return { ok: true, value: '' };
  if (typeof input !== 'string') return { ok: false, message: '头像地址格式不正确' };
  if (!/^\/uploads\/[A-Za-z0-9._-]+$/.test(input)) {
    return { ok: false, message: '头像需先上传再引用' };
  }
  return { ok: true, value: input };
}

/** 校验资料补丁，返回 { ok, patch, fields } */
function validateProfile(patch) {
  const fields = {};
  const out = {};

  if (Object.prototype.hasOwnProperty.call(patch, 'nickname')) {
    const r = validateNickname(patch.nickname);
    if (!r.ok) fields.nickname = r.message; else out.nickname = r.value;
  }
  if (Object.prototype.hasOwnProperty.call(patch, 'bio')) {
    const r = validateBio(patch.bio);
    if (!r.ok) fields.bio = r.message; else out.bio = r.value;
  }
  if (Object.prototype.hasOwnProperty.call(patch, 'avatarUrl')) {
    const r = validateAvatarUrl(patch.avatarUrl);
    if (!r.ok) fields.avatarUrl = r.message; else out.avatarUrl = r.value;
  }

  if (Object.keys(fields).length) return { ok: false, fields };
  if (!Object.keys(out).length) return { ok: false, fields: { _: '没有需要更新的内容' } };
  return { ok: true, patch: out };
}

module.exports = { validateProfile, validateNickname, validateBio, charLength };
