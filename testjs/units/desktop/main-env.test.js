// =========================================================================
// main-env.test.js —— 开发/打包模式判定单一口径（Electron 45 回归）
//
// 事故面（实测 Electron 45.2.3）：用 `electron .` 从源码启动时 `app.isPackaged` 仍返回 true，
// 而 `process.defaultApp` 同时为 true。于是 `isDev = !app.isPackaged` 判成 false：
//   · 后端去 `resources/app.asar.unpacked/student-backend` 找入口 → spawn ENOENT；
//   · 开发环境跑起「检查更新 + 下载」；
//   · dev-loader（Vite 轮询）被禁用。
//
// 覆盖：
//   ① 三种真实组合的判定结果（打包 / Electron45 源码 / 常规源码）；
//   ② main.env.js 之外不许再出现 `app.isPackaged`（防止以后又各自判一次）；
//   ③ 关键模块确实从 main.env 取值，且更新入口用 isPackaged 把开发环境挡在外面；
//   ④ AI 开发提示词标志只在开发模式注入，且两条 fork 分支都展开同一份 env。
// =========================================================================
const test = require('node:test')
const { abs } = require('#testjs/paths')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')

const MAIN_DIR = abs('electron/main')
const ENV_MODULE = path.join(MAIN_DIR, 'main.env.js')
const ENV_ID = require.resolve(ENV_MODULE)
const electronId = require.resolve('electron')

// 每个组合都要一份新的模块实例（isDev 在模块加载时求值）
function loadEnv({ isPackaged, defaultApp }) {
  const prevElectron = require.cache[electronId]
  const prevDefaultApp = process.defaultApp
  require.cache[electronId] = {
    id: electronId,
    filename: electronId,
    loaded: true,
    exports: { app: { isPackaged } },
  }
  if (defaultApp === undefined) delete process.defaultApp
  else process.defaultApp = defaultApp
  delete require.cache[ENV_ID]
  try {
    return require(ENV_MODULE)
  } finally {
    if (prevElectron) require.cache[electronId] = prevElectron
    else delete require.cache[electronId]
    if (prevDefaultApp === undefined) delete process.defaultApp
    else process.defaultApp = prevDefaultApp
    delete require.cache[ENV_ID]
  }
}

test('打包版：isPackaged=true 且不是入口 JS 启动 → 生产分支', () => {
  const env = loadEnv({ isPackaged: true, defaultApp: undefined })
  assert.equal(env.isDev, false)
  assert.equal(env.isPackaged, true)
})

test('Electron 45 源码模式：isPackaged 误报 true 时必须仍按开发模式处理', () => {
  const env = loadEnv({ isPackaged: true, defaultApp: true })
  assert.equal(env.isDev, true, 'process.defaultApp=true 就是源码模式，不能被 isPackaged 带偏')
  assert.equal(env.isPackaged, false)
})

test('常规源码模式：isPackaged=false → 开发分支', () => {
  const env = loadEnv({ isPackaged: false, defaultApp: undefined })
  assert.equal(env.isDev, true)
  assert.equal(env.isPackaged, false)
})

function stripComments(src) {
  return src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/[^\n]*/g, '')
}

test('main.env.js 之外不得再出现 app.isPackaged', () => {
  const files = fs.readdirSync(MAIN_DIR).filter((f) => f.endsWith('.js') && f !== 'main.env.js')
  const offenders = files.filter((f) => /app\.isPackaged/.test(stripComments(fs.readFileSync(path.join(MAIN_DIR, f), 'utf8'))))
  assert.deepEqual(offenders, [], `以下文件仍自行判定打包状态，应改用 main.env：${offenders.join(', ')}`)
})

test('关键模块接线：统一从 main.env 取值，更新入口用 isPackaged 挡住开发环境', () => {
  const read = (f) => fs.readFileSync(path.join(MAIN_DIR, f), 'utf8')
  for (const f of [
    'main.js', 'main.backend.js', 'main.dialogs.js', 'main.protocol.js',
    'main.web-prefs.js', 'main.widget.js', 'main.updater.js', 'main.inpLog.js',
  ]) {
    assert.match(read(f), /require\('\.\/main\.env'\)/, `${f} 必须从 main.env 取开发/打包判定`)
  }
  // 启动 8s 后的自动检查：打包环境恒检查；dev 仅当显式配了回环 mock 源（dev:update-mock）
  // 才检查（否则开发机一直在打 GitHub）。mock 判定必须走 resolveUpdateEndpoints().allowLocalMock
  // —— 它只认 dev + 回环 http，不许在这里裸读 env 绕过校验。
  // 且只能检查版本，绝不自动下载 —— 下载要用户在弹窗点「点击下载」（V11.2-10 契约）。
  const mainSrc = stripComments(read('main.js'))
  // @pin electron/main/main.js#checkForUpdate
  assert.match(mainSrc, /\(isPackaged\s*\|\|\s*getUpdater\(\)\.resolveUpdateEndpoints\(\)\.allowLocalMock\)\s*\{\s*setTimeout\(\(\) => \{ getUpdater\(\)\.checkForUpdate\(\) \}, 8000\)/,
    '自动检查必须在 isPackaged 或 dev+回环 mock 内、且只调 checkForUpdate')
  // @pin electron/main/main.js#*
  assert.ok(!/getUpdater\(\)\.runUpdateFlow\(\)/.test(mainSrc), '不许在启动链路自动下载')
  // 后端入口选择必须走 main.env 的 isDev（这是本次 spawn ENOENT 的根因）
  const backendSrc = stripComments(read('main.backend.js'))
  assert.match(backendSrc, /const \{ isDev, aiDevPromptEnv \} = require\('\.\/main\.env'\)/)
})

// ——————————————— ④ AI 开发提示词标志 ———————————————

test('aiDevPromptEnv：只有开发模式给 1，打包版显式给 0（覆盖继承值）', () => {
  const dev = loadEnv({ isPackaged: true, defaultApp: true }) // Electron45 源码模式
  assert.deepEqual(dev.aiDevPromptEnv(), { CLASSNEST_AI_DEV_PROMPT: '1' })
  const prod = loadEnv({ isPackaged: true, defaultApp: undefined })
  assert.deepEqual(prod.aiDevPromptEnv(), { CLASSNEST_AI_DEV_PROMPT: '0' })
})

test('两条 fork 分支都展开 aiDevPromptEnv，dev/prod 都覆盖', () => {
  const src = stripComments(fs.readFileSync(path.join(MAIN_DIR, 'main.backend.js'), 'utf8'))
  const hits = src.match(/\.\.\.aiDevPromptEnv\(\)/g) || []
  assert.equal(hits.length, 2, 'dev 与打包两条 fork 分支都必须展开同一份标志，漏一条就会让某种模式判错')
})

test('变异反证：删掉打包分支的标志注入 → 判据必须红', () => {
  const orig = fs.readFileSync(path.join(MAIN_DIR, 'main.backend.js'), 'utf8')
  const marker = '...aiDevPromptEnv(),'
  const at = orig.lastIndexOf(marker)
  assert.ok(at >= 0, '变异未命中')
  const broken = orig.slice(0, at) + orig.slice(at + marker.length)
  assert.notEqual(broken, orig, '变异未命中')
  const hits = (stripComments(broken).match(/\.\.\.aiDevPromptEnv\(\)/g) || []).length
  assert.throws(
    () => assert.equal(hits, 2, 'dev 与打包两条 fork 分支都必须展开同一份标志，漏一条就会让某种模式判错'),
    /漏一条/,
    '少注入一处还判绿 = 判据假绿')
})
