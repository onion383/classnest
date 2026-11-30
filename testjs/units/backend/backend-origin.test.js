// V9 测试守卫批次：静态/副本变异判据为旁证；真行为覆盖见 logout-quiet-window.behavior.test.js 与 ai-read-scope-gate.test.js 的 loadMutated 范式。
// =========================================================================
// backend-origin.test.js —— B1 的地址口径与代理接线
//
// 验收点：
//   ① API 永远相对路径（dev Vite / 打包 app:// 代理）；
//   ② 媒体仍走后端绝对地址，保持 Cookie/Range 语义；
//   ③ app:// 协议必须把 /api 代理到后端，静态路径不受影响；
//   ④ 主窗口/引导/挂件保持 app://local，不再换源。
// =========================================================================
const test = require('node:test')
const { abs } = require('#testjs/paths')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const Module = require('node:module')
const { pathToFileURL } = require('node:url')
const { loadBundledEsm } = require('#testjs/units/_mechanism.cjs')

const FRONTEND = abs('student-frontend')
const read = (rel) => fs.readFileSync(path.join(FRONTEND, rel), 'utf8')
const load = () => import(pathToFileURL(path.join(FRONTEND, 'src/utils/backendOrigin.js')).href)

test('API 永远相对路径：dev 与打包都走同源', async () => {
  const { apiBaseUrl } = await load()
  assert.equal(apiBaseUrl(), '')
})

test('媒体地址：dev 走代理，打包补全后端绝对地址', async () => {
  const { resolveMediaBase, BACKEND_ORIGIN } = await load()
  assert.equal(resolveMediaBase({ isDev: true }), '')
  assert.equal(resolveMediaBase({ isDev: false }), BACKEND_ORIGIN)
})

test('三处 API 口径统一：httpClient / apiUrl / secureChannel', () => {
  const http = read('src/utils/httpClient.js')
  assert.match(http, /export \{ apiBaseUrl as backendBaseUrl \} from '\.\/backendOrigin\.js'/)
  const api = read('src/utils/apiUrl.js')
  assert.match(api, /from '\.\/backendOrigin\.js'/)
  assert.match(api, /const base = mediaBaseUrl\(\)/, '媒体必须用绝对地址')
  assert.match(api, /fetch\(apiBaseUrl\(\) \+ path/, 'apiFetch 必须走同源 API 路径')
  const secure = read('src/composables/secureChannel.js')
  assert.match(secure, /function BASE\(\) \{ return apiBaseUrl\(\) \}/)
})

test('app:// 协议代理 /api，静态资源仍走文件流', () => {
  const protocol = fs.readFileSync(abs('electron/main/main.protocol.js'), 'utf8')
  assert.match(protocol, /createApiProxy/)
  assert.match(protocol, /const proxied = await proxyApi\(req\)/)
  assert.match(protocol, /net\.fetch/)

  const main = fs.readFileSync(abs('electron/main/main.js'), 'utf8')
  assert.match(main, /app:\/\/local\/index\.html/)
  assert.match(main, /app:\/\/local\/setup\.html/)
  assert.doesNotMatch(main, /http:\/\/127\.0\.0\.1:3000\/index\.html/, 'B1 不再换源')

  const widget = fs.readFileSync(abs('electron/main/main.widget.js'), 'utf8')
  assert.match(widget, /app:\/\/local\/widget\.html/)
  assert.match(widget, /app:\/\/local\/desktop-widget\.html/)
})

// ---------------- 真跑：三处口径 + app:// 代理接线 ----------------
const PROTOCOL = abs('electron/main/main.protocol.js')

// 用假 electron / env / api-proxy 真编译协议模块，拿回注册的 app:// handler。
// 关注点只是「/api 是否先过代理」——代理本身的透传语义由 api-proxy.test.js 真跑覆盖。
function loadAppProtocol(src) {
  const code = src == null ? fs.readFileSync(PROTOCOL, 'utf8') : src
  let handler = null
  const origLoad = Module._load
  Module._load = function (req, parent, isMain) {
    if (req === 'electron') {
      return {
        app: {}, session: { defaultSession: { setCodeCachePath() {} } },
        protocol: { handle: (scheme, fn) => { if (scheme === 'app') handler = fn } },
      }
    }
    if (req === './main.env') return { isDev: false, isPackaged: true }
    if (req === './main.api-proxy') {
      return {
        nodeFetch: async () => new Response(''),
        createApiProxy: () => async (req) => String(req.url).startsWith('app://local/api')
          ? new Response('proxied', { headers: { 'x-proxied': '1' } })
          : null,
      }
    }
    return origLoad.call(this, req, parent, isMain)
  }
  const m = new Module(PROTOCOL, null)
  m.filename = PROTOCOL
  m.paths = Module._nodeModulePaths(path.dirname(PROTOCOL))
  try {
    m._compile(code, PROTOCOL)
  } finally {
    Module._load = origLoad
  }
  m.exports.setupAppProtocol()
  assert.ok(handler, '协议模块没有注册 app:// handler')
  return handler
}

test('真跑：三处 API 口径统一（apiFetch / secureChannel.BASE 都是相对路径）', async () => {
  const previousFetch = globalThis.fetch
  const previousStorage = globalThis.localStorage
  const previousWindow = globalThis.window
  const seen = []
  globalThis.localStorage = { getItem: () => null, setItem() {}, removeItem() {} }
  globalThis.window = {}
  globalThis.fetch = async (url) => { seen.push(url); return new Response('{}', { status: 200 }) }
  try {
    const { apiFetch } = await loadBundledEsm('student-frontend/src/utils/apiUrl.js')
    await apiFetch('/api/dashboard')
    assert.deepEqual(seen, ['/api/dashboard'], 'apiFetch 必须走同源相对路径')

    const secure = await loadBundledEsm('student-frontend/src/composables/secureChannel.js',
      (s) => `${s}\nexport { BASE as __BASE };\n`)
    assert.equal(secure.__BASE(), '', 'secureChannel.BASE 必须也是相对路径')
  } finally {
    globalThis.fetch = previousFetch
    globalThis.localStorage = previousStorage
    globalThis.window = previousWindow
  }
})

test('真跑：app:// handler 把 /api 交给代理，静态路径仍走文件流', async () => {
  const handler = loadAppProtocol()
  const api = await handler(new Request('app://local/api/dashboard'))
  assert.equal(api.headers.get('x-proxied'), '1', '/api 没走代理')
  const asset = await handler(new Request('app://local/assets/main.js'))
  assert.equal(asset.headers.get('x-proxied'), null, '静态资源不该走 API 代理')
})

test('变异反证：真编译去掉代理分支的协议后，/api 不再走代理', async () => {
  const src = fs.readFileSync(PROTOCOL, 'utf8')
  const broken = src.replace('const proxied = await proxyApi(req)', 'const proxied = null')
  // @pin electron/main/main.protocol.js#handleApp
  assert.ok(broken !== src, '变异没匹配到代理调用')
  const handler = loadAppProtocol(broken)
  const api = await handler(new Request('app://local/api/dashboard'))
  assert.equal(api.headers.get('x-proxied'), null, '摘掉代理后 /api 仍能代理 —— 判据是假绿')
})
