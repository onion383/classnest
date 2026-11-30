// =========================================================================
// uploadsSlugGuard.js —— 收据静态路径的按班隔离闸门
//
// 收据 URL 形如 /uploads/@班/时间戳-随机.jpg。静态服务必须比对
// 「URL 里的班级号」与「媒体凭据里的 dbSlug」，不一致就拒绝 ——
// 否则拿到自己凭据的人把 URL 里的号改成别的班，就能读别班收据。
// 纯函数，便于单测与变异反证。
// =========================================================================

const SLUG_RE = /^[A-Za-z0-9_@-]+$/;

/**
 * 校验一次 /uploads 请求是否属于该令牌的班级。
 * @param {string} reqPath  req.path（不含 query），如 "/@classA/1728-x.jpg"
 * @param {string} tokenSlug 媒体凭据里的 dbSlug
 * @returns {{ok:boolean, slug:string, rest:string}}
 *   ok=false 时必须拒绝；ok=true 时 slug 为班级号、rest 为去掉班级号后的子路径。
 */
function checkUploadSlug(reqPath, tokenSlug) {
  const parts = String(reqPath || '').replace(/^\/+/, '').split('/').filter(Boolean);
  const urlSlug = parts[0] || '';
  const token = String(tokenSlug || 'default');
  // 班级号非法、或指向全局背景区、或与令牌不符 → 拒绝。
  if (!SLUG_RE.test(urlSlug) || urlSlug === 'background' || urlSlug !== token) {
    return { ok: false, slug: '', rest: '' };
  }
  const rest = '/' + parts.slice(1).join('/');
  return { ok: true, slug: token, rest };
}

module.exports = { checkUploadSlug, SLUG_RE };
