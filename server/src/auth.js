'use strict';

const crypto = require('node:crypto');
const { HttpError } = require('./http');

function hashToken(raw) {
  return crypto.createHash('sha256').update(raw).digest('hex');
}

function newUserId() {
  return `u_${crypto.randomBytes(6).toString('hex')}`;
}

function issueSession(db, userId, ttlDays) {
  const token = crypto.randomBytes(32).toString('hex');
  const now = new Date();
  const expires = new Date(now.getTime() + ttlDays * 24 * 60 * 60 * 1000);
  db.prepare(
    'INSERT INTO sessions (token_hash, user_id, created_at, expires_at, revoked_at) VALUES (?, ?, ?, ?, NULL)'
  ).run(hashToken(token), userId, now.toISOString(), expires.toISOString());
  return { token, expiresAt: expires.toISOString() };
}

function readToken(req) {
  const header = req.headers.authorization || '';
  const m = /^Bearer\s+([A-Za-z0-9]+)$/.exec(header.trim());
  return m ? m[1] : '';
}

/** 解析会话；无效一律 401，不区分「不存在/过期/已退出」对外文案以外的东西 */
function authenticate(db, req) {
  const token = readToken(req);
  if (!token) throw new HttpError(401, 'UNAUTHORIZED', '请先登录');

  const row = db.prepare(
    `SELECT s.token_hash, s.expires_at, s.revoked_at, u.id, u.openid, u.nickname, u.avatar_url,
            u.bio, u.profile_completed, u.created_at, u.updated_at
       FROM sessions s JOIN users u ON u.id = s.user_id
      WHERE s.token_hash = ?`
  ).get(hashToken(token));

  if (!row || row.revoked_at) throw new HttpError(401, 'UNAUTHORIZED', '登录已失效，请重新登录');
  if (new Date(row.expires_at).getTime() <= Date.now()) {
    throw new HttpError(401, 'SESSION_EXPIRED', '登录已过期，请重新登录');
  }
  return { token, session: row, user: toPublicUser(row) };
}

function revokeSession(db, token) {
  const info = db.prepare(
    'UPDATE sessions SET revoked_at = ? WHERE token_hash = ? AND revoked_at IS NULL'
  ).run(new Date().toISOString(), hashToken(token));
  return info.changes > 0;
}

function toPublicUser(row) {
  return {
    id: row.id,
    nickname: row.nickname,
    avatarUrl: row.avatar_url || '',
    bio: row.bio || '',
    profileCompleted: Boolean(row.profile_completed),
    joinedAt: row.created_at,
    updatedAt: row.updated_at
  };
}

module.exports = { issueSession, authenticate, revokeSession, toPublicUser, hashToken, newUserId };
