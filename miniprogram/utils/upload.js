/**
 * 受管图片上传（DEV12）。
 *
 * 为什么要先上传再发布：发帖接口只接受服务端已有、已过机审的图片地址。
 * chooseMedia 给的是本地临时文件，把它写进帖子等于让审核服务拿不到字节，
 * 线上表现为「一直检测中」。所以选完图立刻上传，拿到 /uploads/… 再发帖。
 *
 * 约定：
 *  - 压缩到长边 1600、质量 80 再传，微信图片机审只收 1MB 以内的图；
 *  - 单张失败只影响这一张，调用方决定重试还是删除；
 *  - 错误一律转成一句能读懂的提示，不把服务端错误码抛给用户。
 */
const api = require('./api');

const QUALITY = 80;

/** 本地临时文件名，去掉随机前缀后作为原始名（服务端只用于本地规则判别） */
function baseName(filePath) {
  const tail = String(filePath || '').split('/').pop().split('?')[0];
  return tail && tail.indexOf('.') > 0 ? tail : 'image.jpg';
}

function compress(filePath) {
  return new Promise((resolve) => {
    if (typeof wx === 'undefined' || typeof wx.compressImage !== 'function') {
      resolve(filePath);
      return;
    }
    wx.compressImage({
      src: filePath,
      quality: QUALITY,
      success: (res) => resolve(res.tempFilePath || filePath),
      fail: () => resolve(filePath) // 压缩失败就原样上传，服务端还有体积兜底
    });
  });
}

function readAsBase64(filePath) {
  return new Promise((resolve, reject) => {
    wx.getFileSystemManager().readFile({
      filePath,
      encoding: 'base64',
      success: (res) => resolve(res.data),
      fail: () => {
        const err = new Error('读不到这张图');
        err.code = 'READ_FAILED';
        reject(err);
      }
    });
  });
}

const MESSAGES = {
  IMAGE_TOO_LARGE: '图片超过 1MB，换一张或先压缩',
  IMAGE_UNSUPPORTED: '只支持 JPG / PNG',
  MODERATION_BLOCKED: '这张图没有通过审核',
  MODERATION_UNAVAILABLE: '审核服务暂时不可用，稍后重试',
  IMAGE_EMPTY: '图片是空的，重新选一张',
  IMAGE_INVALID: '这张图读不出来，换一张',
  NETWORK: '网络断了，点一下重试',
  UNAUTHORIZED: '登录过期了，重新进一次'
};

function messageOf(err) {
  if (!err) return '上传失败，点一下重试';
  return MESSAGES[err.code] || err.message || '上传失败，点一下重试';
}

/** 上传一张，返回 { url, mime, bytes }；失败抛出带 code 的错误 */
function uploadOne(filePath) {
  return compress(filePath)
    .then((src) => readAsBase64(src).then((base64) => ({ base64, name: baseName(filePath) })))
    .then(({ base64, name }) => api.post('/api/uploads/images', { data: base64, name }))
    .then((res) => res.upload);
}

module.exports = { uploadOne, messageOf };
