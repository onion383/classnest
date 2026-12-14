// =========================================================================
// history-ipc.test.js —— 历史目录 IPC handler 的真跑判据
//   ①verify 通道只校验不改（不写配置、不停后端）
//   ②point 通道：校验失败不改不重启；成功才写配置 + 清 key 缓存 + 重启
//   ③关键变异反证：摘掉「校验通过才动配置」/ 摘掉清 key 缓存，用例必须红
// =========================================================================
const test = require('node:test')
const assert = require('node:assert/strict')
const { abs } = require('#testjs/paths')

const IPC_MOD = abs('electron/main/main.history-ipc.js')
const { registerHistoryIpc } = require(IPC_MOD)
const { CH } = require(abs('electron/main/channels.js'))

// 用「读源码 + 注入假依赖」真跑 registerHistoryIpc，捕获注册的 handler 逐个执行。
function capturedRegister({ badKey = false, io, backendReady = true, onSwitched, source } = {}) {
  const src = source || require('node:fs').readFileSync(IPC_MOD, 'utf8')
  const box = { exports: {} }
  const handlers = {}
  const calls = { save: [], reset: 0, stop: 0, start: 0 }
  const fakeIPC = { handle: (name, fn) => { handlers[name] = fn } }
  const fakeContract = { safeReject: (fn) => fn }
  const fakeConfig = {
    resolveAppConfig: () => ({ historyDirs: [] }),
    resolveDataDir: () => 'C:\\current',
    saveAppConfig: (p) => calls.save.push(p),
    resetDbMasterKey: () => { calls.reset++ },
  }
  const deps = {
    './channels': { CH, IPC: fakeIPC },
    './main.ipc-contract': fakeContract,
    './main.config': fakeConfig,
    './main.path-guard': { resolveSafeWriteDir: (p) => ({ path: String(p).replace(/[\\/]+$/, '') }) },
    './main.backend': {
      stopBackendProcess: async () => { calls.stop++ },
      startBackend: () => { calls.start++ },
      waitForBackendReadySignal: async () => (typeof backendReady === 'function' ? backendReady() : backendReady),
    },
  }
  const fakeRequire = (name) => {
    if (deps[name]) return deps[name]
    if (name === 'fs') return io || { readFileSync: () => Buffer.from('blob'), existsSync: () => true, readdirSync: () => ['index.db', 'db-master.key', '@a.db'] }
    if (name === 'path') return require('node:path').win32
    if (name === 'electron') return { safeStorage: { isAsyncEncryptionAvailable: async () => true, decryptStringAsync: async () => { if (badKey) throw new Error('bad'); return 'plain-key' } } }
    if (name === './main.history-verify') return require(abs('electron/main/main.history-verify.js'))
    if (name === './main.history-dirs') return require(abs('electron/main/main.history-dirs.js'))
    return require(name)
  }
  new Function('module', 'exports', 'require', src)(box, box.exports, fakeRequire)
  box.exports.registerHistoryIpc({ backend: deps['./main.backend'], pathGuard: deps['./main.path-guard'], onSwitched })
  return { handlers, calls }
}

test('verify 通道注册存在，且只返回校验结果、不写配置不重启', async () => {
  const { handlers, calls } = capturedRegister()
  assert.ok(handlers[CH.VERIFY_HISTORY_DIR], 'verify handler 必须注册')
  const r = await handlers[CH.VERIFY_HISTORY_DIR]({}, 'C:\\历史目录')
  assert.equal(r.ok, true)
  assert.equal(calls.save.length, 0, 'verify 绝不能写配置')
  assert.equal(calls.stop, 0)
  assert.equal(calls.start, 0)
})

test('verify 通道：坏 key 时校验失败，仍不写不重启', async () => {
  const { handlers, calls } = capturedRegister({ badKey: true })
  const r = await handlers[CH.VERIFY_HISTORY_DIR]({}, 'C:\\历史目录')
  assert.equal(r.ok, false)
  assert.match(r.reason, /主密钥/)
  assert.equal(calls.save.length, 0)
})

test('point 通道：校验失败不改配置、不重启', async () => {
  const { handlers, calls } = capturedRegister({ badKey: true })
  await assert.rejects(() => handlers[CH.POINT_TO_HISTORY_DIR]({}, 'C:\\历史目录'))
  assert.equal(calls.save.length, 0, '失败绝不能切配置')
  assert.equal(calls.stop, 0)
  assert.equal(calls.start, 0)
})

test('point 通道：校验通过才写配置 + 清 key 缓存 + 重启后端', async () => {
  const { handlers, calls } = capturedRegister()
  const r = await handlers[CH.POINT_TO_HISTORY_DIR]({}, 'C:\\历史目录')
  assert.equal(r.ok, true)
  assert.equal(calls.save.length, 1)
  assert.equal(calls.save[0].dataDir, 'C:\\历史目录')
  assert.ok(!('historyDirs' in calls.save[0]), '历史列表由配置层 applyDirChange 统一记录，handler 不再预计算死代码')
  assert.equal(calls.reset, 1, '必须清主密钥缓存')
  assert.equal(calls.stop, 1)
  assert.equal(calls.start, 1)
})

test('point 通道：新目录后端起不来 → 回写旧 dataDir、重启后端、不触发成功回调', async () => {
  let switched = 0
  let ready = false
  const { handlers, calls } = capturedRegister({ backendReady: () => ready, onSwitched: () => { switched++ } })
  await assert.rejects(() => handlers[CH.POINT_TO_HISTORY_DIR]({}, 'C:\\历史目录'), /已恢复到原数据目录/)
  assert.equal(calls.save.length, 2, '第一次指新目录、第二次回写旧目录')
  assert.equal(calls.save[0].dataDir, 'C:\\历史目录')
  assert.equal(calls.save[1].dataDir, 'C:\\current', '失败后必须指回切换前目录')
  assert.equal(calls.reset, 2, '两次重启都要清钥匙缓存')
  assert.equal(calls.stop, 2)
  assert.equal(calls.start, 2)
  assert.equal(switched, 0, '失败不能重建主窗口/关引导窗/弹成功提示')
  ready = true
  const again = await handlers[CH.POINT_TO_HISTORY_DIR]({}, 'C:\\历史目录')
  assert.equal(again.ok, true, '失败后互斥标志必须释放，用户能重试')
})

test('变异反证：摘掉失败回滚 → 新目录起不来仍宣称成功，判据必须红', async () => {
  const src = require('node:fs').readFileSync(IPC_MOD, 'utf8')
  const rollbackRe = /[ \t]*if \(!ready\) \{\r?\n[\s\S]*?\r?\n[ \t]*\}\r?\n/
  // @pin electron/main/main.history-ipc.js#registerHistoryIpc
  assert.match(src, rollbackRe, '变异锚点未命中（回滚块文本改了要同步这里）')
  const mutant = src.replace(rollbackRe, '')
  // @pin electron/main/main.history-ipc.js#registerHistoryIpc
  assert.notEqual(mutant, src, '变异必须命中回滚块')
  let switched = 0
  const { handlers, calls } = capturedRegister({ source: mutant, backendReady: false, onSwitched: () => { switched++ } })
  const r = await handlers[CH.POINT_TO_HISTORY_DIR]({}, 'C:\\历史目录')
  assert.equal(r.ok, true, '摘掉回滚后会误报成功，判据必须红')
  assert.equal(calls.save.length, 1, '变异后不应回写旧目录')
  assert.equal(switched, 1, '变异后会错误触发成功回调')
})

test('point 通道：切换进行中再发一次 → 第二次被拒，结束后可再切', async () => {
  let resolveReady
  const ready = new Promise((r) => { resolveReady = r })
  const { handlers } = capturedRegister({ backendReady: ready })
  const first = handlers[CH.POINT_TO_HISTORY_DIR]({}, 'C:\\历史目录')
  await assert.rejects(() => handlers[CH.POINT_TO_HISTORY_DIR]({}, 'C:\\另一个目录'), /已有数据目录切换正在进行/)
  resolveReady(true)
  assert.equal((await first).ok, true)
  assert.equal((await handlers[CH.POINT_TO_HISTORY_DIR]({}, 'C:\\历史目录')).ok, true, 'finally 必须释放标志')
})

test('变异反证：摘掉互斥守卫 → 并发切目录不再被拒，判据必须红', async () => {
  const src = require('node:fs').readFileSync(IPC_MOD, 'utf8')
  const guardRe = /[ \t]*if \(switching\) throw new Error\([^\n]*\r?\n/
  // @pin electron/main/main.history-ipc.js#registerHistoryIpc
  assert.match(src, guardRe, '变异锚点未命中（互斥守卫文本改了要同步这里）')
  const mutant = src.replace(guardRe, '')
  // @pin electron/main/main.history-ipc.js#registerHistoryIpc
  assert.notEqual(mutant, src, '变异必须命中互斥守卫')
  let resolveReady
  const ready = new Promise((r) => { resolveReady = r })
  const { handlers } = capturedRegister({ source: mutant, backendReady: ready })
  const first = handlers[CH.POINT_TO_HISTORY_DIR]({}, 'C:\\历史目录')
  const second = handlers[CH.POINT_TO_HISTORY_DIR]({}, 'C:\\另一个目录')
  resolveReady(true)
  const [a, b] = await Promise.all([first, second])
  assert.equal(a.ok, true)
  assert.equal(b.ok, true, '摘掉互斥后两次都成功 = 判据假绿证明')
})

test('point 通道：指向当前目录是 no-op，不写不重启', async () => {
  const { handlers, calls } = capturedRegister()
  const r = await handlers[CH.POINT_TO_HISTORY_DIR]({}, 'C:\\current')
  assert.equal(r.ok, true)
  assert.equal(r.changed, false)
  assert.equal(calls.save.length, 0)
})

test('变异反证：摘掉「清 key 缓存」→ 切换后不 reset', async () => {
  const src = require('node:fs').readFileSync(IPC_MOD, 'utf8')
  const mutant = src.replace('resetDbMasterKey()', '')
  assert.notEqual(mutant, src, '变异必须命中')
  const box = { exports: {} }
  const handlers = {}
  const calls = { reset: 0 }
  const deps = {
    './channels': { CH, IPC: { handle: (n, f) => { handlers[n] = f } } },
    './main.ipc-contract': { safeReject: (f) => f },
    './main.config': {
      resolveAppConfig: () => ({ historyDirs: [] }), resolveDataDir: () => 'C:\\cur',
      saveAppConfig: () => {}, resetDbMasterKey: () => { calls.reset++ },
    },
    './main.path-guard': { resolveSafeWriteDir: (p) => ({ path: String(p) }) },
    './main.backend': { stopBackendProcess: async () => {}, startBackend: () => {}, waitForBackendReadySignal: async () => true },
  }
  const fakeRequire = (name) => deps[name] || (name === 'fs' ? { readFileSync: () => Buffer.from('b'), existsSync: () => true, readdirSync: () => ['index.db', 'db-master.key', '@a.db'] } : name === 'path' ? require('node:path').win32 : name === 'electron' ? { safeStorage: { isAsyncEncryptionAvailable: async () => true, decryptStringAsync: async () => 'k' } } : name.startsWith('./main.history') ? require(abs(`electron/main/${name.slice(2)}.js`)) : require(name))
  new Function('module', 'exports', 'require', mutant)(box, box.exports, fakeRequire)
  box.exports.registerHistoryIpc({ backend: deps['./main.backend'], pathGuard: deps['./main.path-guard'] })
  await handlers[CH.POINT_TO_HISTORY_DIR]({}, 'C:\\hist')
  assert.equal(calls.reset, 0, '摘掉清缓存后不应 reset')
})

// ---------- reset 通道：重新引导时回到默认数据目录（讨论清单 1.2） ----------
// 契约：只在用户点「重新引导」那一刻清配置（saveAppConfig 传 dataDir: undefined），
// 由配置层 applyDirChange 把旧目录记进 historyDirs；同步清钥匙缓存、停/启后端。
// 绝不能在判定出 recover 时自动清——否则「插回盘重启就好」这条最自然的恢复路径被废掉。
async function runReset(handlers) {
  return handlers[CH.RESET_DATA_DIR]({}, undefined)
}

test('reset 通道：清 dataDir 到默认、清钥匙缓存、停/启后端，旧目录交给配置层记历史', async () => {
  const { handlers, calls } = capturedRegister()
  assert.ok(handlers[CH.RESET_DATA_DIR], 'reset 通道必须注册')
  const r = await runReset(handlers)
  assert.equal(r.ok, true)
  assert.equal(calls.save.length, 1, '只写一次配置')
  assert.ok(Object.prototype.hasOwnProperty.call(calls.save[0], 'dataDir'), 'config patch 必须显式带 dataDir')
  assert.equal(calls.save[0].dataDir, undefined, 'dataDir 清为 undefined → resolveDataDir 回退默认 userData/data，applyDirChange 记旧目录')
  assert.equal(calls.reset, 1, '必须清主密钥缓存，否则新目录拿旧钥匙开新库')
  assert.equal(calls.stop, 1)
  assert.equal(calls.start, 1)
})

test('变异反证：摘掉「清 dataDir」→ 配置不被清，判据必须红', async () => {
  const src = require('node:fs').readFileSync(IPC_MOD, 'utf8')
  const needle = 'saveAppConfig({ dataDir: undefined })'
  // @pin electron/main/main.history-ipc.js#registerHistoryIpc
  assert.equal(src.split(needle).length - 1, 1, '清配置锚点必须唯一')
  const mutant = src.replace(needle, '')
  assert.notEqual(mutant, src, '变异必须命中清配置那一步')
  const { handlers, calls } = capturedRegister({ source: mutant })
  assert.ok(handlers[CH.RESET_DATA_DIR], 'reset 通道仍需注册')
  await runReset(handlers)
  assert.equal(calls.save.length, 0, '摘掉清配置后没写配置 = 判据确实在守这一步')
})

test('变异反证：摘掉 reset 通道里的「清钥匙缓存」→ 判据必须红', async () => {
  const src = require('node:fs').readFileSync(IPC_MOD, 'utf8')
  const blockRe = /IPC\.handle\(CH\.RESET_DATA_DIR,[\s\S]*?\}\)\)\r?\n/
  // @pin electron/main/main.history-ipc.js#registerHistoryIpc
  assert.match(src, blockRe, 'reset 通道块锚点未命中')
  const block = src.match(blockRe)[0]
  const broken = block.replace('resetDbMasterKey()', '')
  assert.notEqual(broken, block, '清钥匙锚点必须命中')
  const { handlers, calls } = capturedRegister({ source: src.replace(block, broken) })
  assert.ok(handlers[CH.RESET_DATA_DIR], 'reset 通道仍需注册')
  await runReset(handlers)
  assert.equal(calls.reset, 0, '摘掉清钥匙后 reset 没发生 = 判据确实在守这一步')
})

// ---------------------------------------------------------------------------
// onSwitched 窗口回调（main.js）：切历史目录成功后不能造出第二个主窗口。
// 从登录页/找回密码页切目录时主窗还开着 → 必须 reload 复用；
// 从引导页切时主窗没开 → 才 createMainWindow。提示条由渲染层主动取，与建窗无关。
// ---------------------------------------------------------------------------
const MAIN_JS = abs('electron/main/main.js')

function loadOnSwitched(source) {
  const anchor = 'onSwitched: () => {'
  const start = source.indexOf(anchor)
  assert.ok(start > 0, '找不到 onSwitched 锚点')
  let depth = 0, end = -1
  for (let i = source.indexOf('{', start); i < source.length; i++) {
    if (source[i] === '{') depth++
    else if (source[i] === '}' && --depth === 0) { end = i + 1; break }
  }
  assert.ok(end > start, 'onSwitched 函数边界解析失败')
  const body = source.slice(source.indexOf('{', start) + 1, end - 1)
  // 真跑回调体：注入假的全局（mainWindow / createMainWindow / setupWindow / pendingMainNotification）
  return (state) => new Function('state', `
    const mainWindow = state.mainWindow
    const setupWindow = state.setupWindow
    const createMainWindow = () => { state.created++ }
    let pendingMainNotification = null
    ${body}
    state.pendingMainNotification = pendingMainNotification
  `)(state)
}

test('onSwitched：主窗还开着 → reload 复用，不新建（不会冒出两个窗口）', () => {
  let reloaded = 0
  const state = {
    mainWindow: { isDestroyed: () => false, webContents: { reload: () => { reloaded++ } } },
    setupWindow: null,
    created: 0,
  }
  loadOnSwitched(require('node:fs').readFileSync(MAIN_JS, 'utf8'))(state)
  assert.equal(reloaded, 1, '旧主窗必须 reload')
  assert.equal(state.created, 0, '绝不能再建一个新主窗')
  assert.match(state.pendingMainNotification.message, /历史目录恢复成功/, '提示条仍要挂上')
})

test('onSwitched：主窗不存在（引导页切换）→ 才新建', () => {
  const state = { mainWindow: null, setupWindow: null, created: 0 }
  loadOnSwitched(require('node:fs').readFileSync(MAIN_JS, 'utf8'))(state)
  assert.equal(state.created, 1, '没有旧主窗时才需要新建')
})

test('onSwitched：引导窗还开着 → 一并关掉（放行 close 拦截后）', () => {
  let closed = 0
  const state = {
    mainWindow: { isDestroyed: () => false, webContents: { reload: () => {} } },
    setupWindow: { isDestroyed: () => false, close: () => { closed++ } },
    created: 0,
  }
  loadOnSwitched(require('node:fs').readFileSync(MAIN_JS, 'utf8'))(state)
  assert.equal(closed, 1, '切换成功后引导窗要关掉')
})

test('[变异反证] 摘掉「复用判断」→ 无条件新建 → 两个窗口 bug 回来，判据必须红', () => {
  const src = require('node:fs').readFileSync(MAIN_JS, 'utf8')
  // main.js 是 CRLF，锚点按行匹配避免行尾坑
  const reuseRe = /if \(mainWindow && !mainWindow\.isDestroyed\(\)\) mainWindow\.webContents\.reload\(\)\s*else createMainWindow\(\)/
  assert.match(src, reuseRe, '复用判断锚点没命中，需同步改测试') // @pin electron/main/main.js#onSwitched
  let reloaded = 0
  const state = {
    mainWindow: { isDestroyed: () => false, webContents: { reload: () => { reloaded++ } } },
    setupWindow: null,
    created: 0,
  }
  loadOnSwitched(src.replace(reuseRe, 'createMainWindow()'))(state)
  assert.equal(state.created, 1, '变异后无条件新建 = 第二个窗口 bug 回来')
  assert.equal(reloaded, 0, '变异后旧窗没被 reload')
})
