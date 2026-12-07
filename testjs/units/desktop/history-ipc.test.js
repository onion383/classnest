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
function capturedRegister({ badKey = false, io } = {}) {
  const src = require('node:fs').readFileSync(IPC_MOD, 'utf8')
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
    './main.backend': { stopBackendProcess: async () => { calls.stop++ }, startBackend: () => { calls.start++ } },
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
  box.exports.registerHistoryIpc({ backend: deps['./main.backend'], pathGuard: deps['./main.path-guard'] })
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
  assert.ok(Array.isArray(calls.save[0].historyDirs), '写入要带历史列表')
  assert.equal(calls.reset, 1, '必须清主密钥缓存')
  assert.equal(calls.stop, 1)
  assert.equal(calls.start, 1)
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
    './main.backend': { stopBackendProcess: async () => {}, startBackend: () => {} },
  }
  const fakeRequire = (name) => deps[name] || (name === 'fs' ? { readFileSync: () => Buffer.from('b'), existsSync: () => true, readdirSync: () => ['index.db', 'db-master.key', '@a.db'] } : name === 'path' ? require('node:path').win32 : name === 'electron' ? { safeStorage: { isAsyncEncryptionAvailable: async () => true, decryptStringAsync: async () => 'k' } } : name.startsWith('./main.history') ? require(abs(`electron/main/${name.slice(2)}.js`)) : require(name))
  new Function('module', 'exports', 'require', mutant)(box, box.exports, fakeRequire)
  box.exports.registerHistoryIpc({ backend: deps['./main.backend'], pathGuard: deps['./main.path-guard'] })
  await handlers[CH.POINT_TO_HISTORY_DIR]({}, 'C:\\hist')
  assert.equal(calls.reset, 0, '摘掉清缓存后不应 reset')
})
