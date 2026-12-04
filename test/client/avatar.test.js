const test = require('node:test');
const assert = require('node:assert');

const config = require('../../miniprogram/config');
const avatar = require('../../miniprogram/utils/avatar');

test('相对路径补成绝对地址，绝对地址与本地文件原样返回', () => {
  assert.strictEqual(avatar.toUrl('/uploads/a.jpg'), `${config.apiBase}/uploads/a.jpg`);
  assert.strictEqual(avatar.toUrl('https://cdn.example.com/a.jpg'), 'https://cdn.example.com/a.jpg');
  assert.strictEqual(avatar.toUrl('wxfile://tmp_1.jpeg'), 'wxfile://tmp_1.jpeg');
  assert.strictEqual(avatar.toUrl(''), '');
});

test('没有下载能力时回退远程地址，不阻断渲染', async () => {
  const saved = global.wx;
  delete global.wx;
  try {
    assert.strictEqual(await avatar.resolve('/uploads/b.jpg'), `${config.apiBase}/uploads/b.jpg`);
  } finally {
    global.wx = saved;
  }
});

test('下载成功时用本地临时文件渲染', async () => {
  const saved = global.wx;
  global.wx = {
    downloadFile(opts) {
      setImmediate(() => opts.success({ statusCode: 200, tempFilePath: 'wxfile://tmp_ext_1.jpeg' }));
    }
  };
  try {
    assert.strictEqual(await avatar.resolve('/uploads/ext-1.jpg'), 'wxfile://tmp_ext_1.jpeg');
  } finally {
    global.wx = saved;
  }
});

test('下载失败时回退远程地址，避免头像空白', async () => {
  const saved = global.wx;
  global.wx = {
    downloadFile(opts) {
      setImmediate(() => opts.fail({ errMsg: 'downloadFile:fail' }));
    }
  };
  try {
    assert.strictEqual(await avatar.resolve('/uploads/ext-2.jpg'), `${config.apiBase}/uploads/ext-2.jpg`);
  } finally {
    global.wx = saved;
  }
});
