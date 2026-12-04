function pad(n) {
  return n < 10 ? `0${n}` : `${n}`;
}

/** ISO 时间 → 2026.12.04 */
function formatDate(iso) {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '—';
  return `${d.getFullYear()}.${pad(d.getMonth() + 1)}.${pad(d.getDate())}`;
}

/** ISO 时间 → 12月4日 09:41 */
function formatDateTime(iso) {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '—';
  return `${d.getMonth() + 1}月${d.getDate()}日 ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

function greeting(date) {
  const h = (date || new Date()).getHours();
  if (h < 6) return '夜深了';
  if (h < 11) return '早上好';
  if (h < 14) return '中午好';
  if (h < 18) return '下午好';
  return '晚上好';
}

/** 昵称首字作头像兜底 */
function initial(nickname) {
  const s = String(nickname || '').trim();
  return s ? Array.from(s)[0] : '宠';
}

/** 账号 ID 只展示前 10 位，避免整串暴露 */
function shortId(id) {
  const s = String(id || '');
  return s.length > 10 ? `${s.slice(0, 10)}…` : s;
}

module.exports = { formatDate, formatDateTime, greeting, initial, shortId };
