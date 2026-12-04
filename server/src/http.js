'use strict';

const { URL } = require('node:url');

class HttpError extends Error {
  constructor(status, code, message, fields) {
    super(message);
    this.name = 'HttpError';
    this.status = status;
    this.code = code;
    this.fields = fields;
  }
}

function sendJson(res, status, payload, headers = {}) {
  const body = Buffer.from(JSON.stringify(payload), 'utf8');
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': body.length,
    'cache-control': 'no-store',
    ...headers
  });
  res.end(body);
}

function sendError(res, err) {
  if (err instanceof HttpError) {
    sendJson(res, err.status, { error: { code: err.code, message: err.message, fields: err.fields } });
    return;
  }
  sendJson(res, 500, { error: { code: 'INTERNAL', message: '服务出错了，请稍后重试' } });
}

function readBody(req, limit = 64 * 1024) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > limit) {
        reject(new HttpError(413, 'BODY_TOO_LARGE', '提交内容过大'));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      if (!chunks.length) return resolve({});
      const text = Buffer.concat(chunks).toString('utf8');
      if (!text.trim()) return resolve({});
      try {
        const parsed = JSON.parse(text);
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
          return reject(new HttpError(400, 'BODY_INVALID', '请求体必须是 JSON 对象'));
        }
        resolve(parsed);
      } catch {
        reject(new HttpError(400, 'BODY_INVALID', '请求体不是合法 JSON'));
      }
    });
    req.on('error', reject);
  });
}

function matchPath(pattern, pathname) {
  const a = pattern.split('/').filter(Boolean);
  const b = pathname.split('/').filter(Boolean);
  if (a.length !== b.length) return null;
  const params = {};
  for (let i = 0; i < a.length; i += 1) {
    if (a[i].startsWith(':')) params[a[i].slice(1)] = decodeURIComponent(b[i]);
    else if (a[i] !== b[i]) return null;
  }
  return params;
}

function createRouter() {
  const routes = [];
  function add(method, pattern, handler) {
    routes.push({ method, pattern, handler });
  }
  function find(method, pathname) {
    for (const r of routes) {
      if (r.method !== method) continue;
      const params = matchPath(r.pattern, pathname);
      if (params) return { handler: r.handler, params };
    }
    return null;
  }
  return { add, find, routes };
}

function parseUrl(req) {
  return new URL(req.url, 'http://internal');
}

module.exports = { HttpError, sendJson, sendError, readBody, createRouter, parseUrl };
