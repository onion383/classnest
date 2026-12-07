// V12-37 判据现状（折叠项复核）：核心逻辑已抽纯函数并 import 真跑（越界/代数/过滤/状态机等边界），源码正则只作接线旁证；DOM/Electron 运行时无法在纯 Node 单测挂载的，按文本防回退明确标注，不伪装行为判据。
// =========================================================================
// media-credential.test.js —— 静态资源凭据（V5-005）正反用例
//
// 背景：生产打包版页面是 file://，向 http://localhost:3000 取图属于跨站请求，
// SameSite=Lax 的 httpOnly Cookie 不会随 <img> 发送。明文模式原先「只靠 Cookie」，
// 背景图/相册图会在打包版里 401。修复后两种模式都用 scope=media 的受限凭据。
//
//   正例：resourceUrl 在任何模式下都追加 ?token=
//   反例：不得退回「明文模式裸 URL」的旧分支
//   后端：媒体凭据在 authStatic / 媒体路径合法，在业务 API 上必须被拒
// =========================================================================
const test = require('node:test')
const { abs, read } = require('#testjs/paths')
const assert = require('node:assert')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')


// 真跑前端模块：剥掉 import，用 stub 顶替依赖，再以 data: URL 每次加载新实例。
// 源码形态只作接线旁证，行为由 resourceUrl / refreshMediaToken 的返回值决定。
const API_URL_SRC = read('student-frontend/src/utils/apiUrl.js')
const STUBS = `
const mediaBaseUrl = () => 'http://127.0.0.1:3000';
const apiBaseUrl = () => 'http://127.0.0.1:3000';
const readStorage = (k) => localStorage.getItem(k);
const getToken = () => localStorage.getItem('token');
const setToken = (t) => localStorage.setItem('token', t);
const registerUserScopedReset = (fn) => globalThis.__registeredResets.push(fn);
const userScopedGeneration = () => 0;
const absorbRenewalTokens = () => {};
const decodeJwtPayload = () => ({ exp: Math.floor(Date.now() / 1000) + 3600 });
const safe = () => false;
const applyAuthHeader = async () => {};
const encryptBody = async (x) => x;
const decryptBody = async (x) => x;
const resetAuthBinding = () => {};
const AUTH_API = { mediaToken: '/api/auth/media-token' };
`

let loadSeq = 0
async function loadApiUrl(mod = API_URL_SRC) {
  // data: URL 相同会被 ESM 缓存，带上序号保证每次都是新模块实例
  const stripped = `/* load ${++loadSeq} */\n` + mod.replace(/^import .*$/gm, '')
  globalThis.__registeredResets = []
  globalThis.localStorage = {
    getItem: (k) => (globalThis.__store.has(k) ? globalThis.__store.get(k) : null),
    setItem: (k, v) => globalThis.__store.set(k, String(v)),
    removeItem: (k) => globalThis.__store.delete(k),
  }
  const url = 'data:text/javascript;base64,' + Buffer.from(STUBS + '\n' + stripped).toString('base64')
  return import(url)
}

test('前端：resourceUrl 两种模式都追加媒体凭据，不再按 safe() 短路', async () => {
  globalThis.__store = new Map([['mediaToken', 'a+b/c=']])
  const m = await loadApiUrl()
  assert.strictEqual(m.resourceUrl('/thumb.jpg'), 'http://127.0.0.1:3000/thumb.jpg?token=a%2Bb%2Fc%3D')
  assert.strictEqual(m.resourceUrl('/t?x=1'), 'http://127.0.0.1:3000/t?x=1&token=a%2Bb%2Fc%3D')
  assert.strictEqual(m.resourceUrl('data:image/png;base64,AA'), 'data:image/png;base64,AA')
  globalThis.__store = new Map()
  assert.strictEqual(m.resourceUrl('/thumb.jpg'), 'http://127.0.0.1:3000/thumb.jpg', '无凭据时才退回裸 URL')

  // 变异：恢复「明文模式短路」旧分支，真跑必须变红
  const broken = API_URL_SRC.replace(
    '  const token = readStorage(MEDIA_KEY)',
    '  if (!safe()) return url\n  const token = readStorage(MEDIA_KEY)'
  )
  assert.notEqual(broken, API_URL_SRC, '变异锚点没命中')
  const bm = await loadApiUrl(broken)
  assert.strictEqual(bm.resourceUrl('/thumb.jpg'), 'http://127.0.0.1:3000/thumb.jpg',
    '旧分支把明文模式的图片 URL 变回裸 URL → 原判据确实在防这件事')
})

test('前端：明文模式也能刷新媒体凭据', async () => {
  globalThis.__store = new Map([['token', 'login-jwt']])
  const calls = []
  globalThis.fetch = async (url, opts) => {
    calls.push({ url, opts })
    return { ok: true, json: async () => ({ mediaToken: 'fresh-media' }) }
  }
  const m = await loadApiUrl()
  const token = await m.refreshMediaToken()
  assert.strictEqual(token, 'fresh-media')
  assert.strictEqual(globalThis.__store.get('mediaToken'), 'fresh-media')
  assert.strictEqual(calls.length, 1, '必须真发一次续期请求')

  // 变异：把 safe() 短路加回去，明文模式不再续期 → 判据必须红
  const broken = API_URL_SRC.replace('    if (!token) return null', '    if (!token || !safe()) return null')
  assert.notEqual(broken, API_URL_SRC, '变异锚点没命中')
  const bm = await loadApiUrl(broken)
  assert.strictEqual(await bm.refreshMediaToken(), null, '旧短路让明文模式永久 401 → 原判据确实在防这件事')
})

test('前端：媒体凭据登记进用户级清理表，clearAuth 一条链必清（F05-01 / N3-14）', async () => {
  globalThis.__store = new Map()
  const m = await loadApiUrl()
  assert.strictEqual(globalThis.__registeredResets.length, 1, '必须登记一个用户级清理函数')
  assert.strictEqual(globalThis.__registeredResets[0], m.clearMediaToken, '登记的必须是清媒体凭据本身')
  m.storeMediaToken('to-be-cleared')
  assert.strictEqual(globalThis.__store.get('mediaToken'), 'to-be-cleared')
  globalThis.__registeredResets[0]()
  assert.strictEqual(globalThis.__store.has('mediaToken'), false, '登记函数被触发时必须真清掉凭据')

  const auth = read('student-frontend/src/utils/authStorage.js')
  // @pin student-frontend/src/utils/authStorage.js#clearAuth
  assert.ok(/function clearAuth\(\)[\s\S]*?resetUserScopedCaches\(\)/.test(auth),
    'clearAuth 必须调用 resetUserScopedCaches（登记表才会被触发）')
})

test('后端：凭证变更（改密/删号）联动撤销该班 MCP token（N3-04）', () => {
  const src = read('student-backend/services/credentialChange.js')
  // @pin student-backend/services/credentialChange.js#revokeAccountSessions
  assert.ok(/require\('\.\/mcpTokenStore'\)\.revokeBySlug\(s\)/.test(src),
    'revokeAccountSessions 必须联动 mcpTokenStore.revokeBySlug')
  const store = read('student-backend/services/mcpTokenStore.js')
  assert.ok(/function revokeBySlug\(slug\)/.test(store))
  assert.ok(/x\.slug !== slug \|\| x\.revoked_at/.test(store), '只撤销该班且未撤销的令牌')
  assert.ok(/module\.exports = \{[^}]*revokeBySlug/.test(store), '必须导出 revokeBySlug')
})

test('后端：媒体凭据只放行静态资源，业务 API 必须拒绝', async () => {
  const DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'banji-media-'))
  process.env.DB_MASTER_KEY = process.env.DB_MASTER_KEY || 'media-credential-test-key'
  process.env.DATA_DIR = DATA_DIR
  try {
    const auth = require(abs('student-backend/middleware/auth.js'))
    const sessions = require(abs('student-backend/services/sessions.js'))
    const sid = sessions.create(1)
    const mediaToken = auth.signMediaToken({ userId: 1, username: 'u', role: 'teacher', dbSlug: 'slug', sid })

    // 正例：静态资源路径允许 media
    const okUser = auth.verifyToken(mediaToken, { allowMedia: true })
    assert.strictEqual(okUser.scope, 'media')

    // 反例：业务 API 上 media 凭据必须被拒
    assert.throws(() => auth.verifyToken(mediaToken, { allowMedia: false }), /媒体凭据不可用于此接口/)

    // 反例：会话被吊销后，媒体凭据同时失效
    sessions.revoke(sid)
    assert.throws(() => auth.verifyToken(mediaToken, { allowMedia: true }), /会话已失效/)

    // 后端接线：authStatic（/api/background、/uploads）必须 allowMedia:true
    const mw = read('student-backend/middleware/auth.js')
    const staticFn = mw.slice(mw.indexOf('function authStatic'))
    assert.ok(/verifyToken\(token, \{ allowMedia: true \}\)/.test(staticFn), 'authStatic 必须接受媒体凭据，否则背景图无法加载')
  } finally {
    try { fs.rmSync(DATA_DIR, { recursive: true, force: true }) } catch (_) { /* 句柄延迟 */ }
  }
})
