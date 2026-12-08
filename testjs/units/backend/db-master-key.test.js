// =========================================================================
// db-master-key.test.js —— DB 主密钥 safeStorage 异步化（Electron 46 适配）的行为断言
//
// 背景：45 把 safeStorage 同步 API 标为 deprecated、46 移除。同步版靠「先查缓存再赋值」
// 天然幂等；改异步后若不加单飞，启动 fork 与后端自动重连可能各生成一把新钥匙，
// 后者写回 db-master.key 会让原有加密库再也打不开。这是本轮最高风险的路径。
//
// 手法：跑真实 electron/main/main.config.js，只把 require('electron') 换成替身。
// 替身**故意不提供**任何同步方法 —— 若产品代码还调用同步 API，会 TypeError 走进兜底，
// 加密调用计数对不上即判失败（能区分「改了」与「没改」，不是复现逻辑的假绿）。
//
// 运行：npm run test:units -- --only=db-master-key
// =========================================================================
const fs = require('node:fs')
const { ROOT, abs } = require('#testjs/paths')
const os = require('node:os')
const path = require('node:path')
const test = require('node:test')
const assert = require('node:assert/strict')

const CONFIG = abs('electron/main/main.config.js')
const BACKEND = abs('electron/main/main.backend.js')
const ENTRY = abs('electron/main/main.js')
const PREFIX = 'enc:'
// 纯 Node 单测环境可能没装 electron：解析失败时把 'electron' 请求映射到哨兵路径，
// 否则整文件在收集用例前就抛 Cannot find module（T05-03）。
let electronId = 'electron'
try {
  electronId = require.resolve('electron')
} catch (_) {
  electronId = path.join(os.tmpdir(), 'classnest-electron-stub.js')
  const Module = require('node:module')
  const orig = Module._resolveFilename
  if (!Module.__classnestElectronStub) {
    Module.__classnestElectronStub = true
    Module._resolveFilename = function (request, ...rest) {
      if (request === 'electron') return electronId
      return orig.call(this, request, ...rest)
    }
  }
}
const configId = require.resolve(CONFIG)
const HEX64 = /^[0-9a-f]{64}$/i
const tempDirs = []

// 每个用例独立 userData + 独立模块实例（dbMasterKey 是模块级缓存，不清会串用例）
function loadConfig(opts = {}) {
  let userData = opts.userData
  if (!userData) {
    userData = fs.mkdtempSync(path.join(os.tmpdir(), 'classnest-dbmaster-'))
    tempDirs.push(userData)
  }
  const state = {
    availCalls: 0,
    encCalls: 0,
    decCalls: 0,
    available: opts.available !== false,
    shouldReEncrypt: !!opts.shouldReEncrypt,
    decryptThrows: !!opts.decryptThrows,
    decryptResult: opts.decryptResult,
    availThrows: !!opts.availThrows, // 非解密类意外错误（探测阶段 IO 抛错）
  }
  const fakeElectron = {
    app: { getPath: () => userData, getAppPath: () => ROOT },
    safeStorage: {
      isAsyncEncryptionAvailable: async () => {
        state.availCalls++
        if (state.availThrows) throw new Error('模拟 safeStorage 探测 IO 报错')
        return state.available
      },
      encryptStringAsync: async (s) => { state.encCalls++; return Buffer.from(PREFIX + s, 'utf8') },
      decryptStringAsync: async (blob) => {
        state.decCalls++
        if (state.decryptThrows) throw new Error('模拟 DPAPI 解密失败')
        if (state.decryptResult !== undefined) return state.decryptResult
        const raw = blob.toString('utf8')
        return {
          result: raw.startsWith(PREFIX) ? raw.slice(PREFIX.length) : '',
          shouldReEncrypt: state.shouldReEncrypt,
        }
      },
    },
  }
  const prev = require.cache[electronId]
  require.cache[electronId] = { id: electronId, filename: electronId, loaded: true, exports: fakeElectron }
  delete require.cache[configId]
  let mod
  try {
    if (opts.source) {
      // 变异反证：用同一份假 electron + 同一路径真跑变异源码，不改 require 链
      const Module = require('node:module')
      const m = new Module(configId, null)
      m.filename = configId
      m.paths = Module._nodeModulePaths(path.dirname(configId))
      m._compile(opts.source, configId)
      mod = m.exports
    } else {
      mod = require(configId)
    }
  } finally {
    if (prev) require.cache[electronId] = prev
    else delete require.cache[electronId]
  }
  // v2 布局：主密钥与库文件同在 core/ 下
  return { mod, state, userData, keyFile: path.join(userData, 'data', 'core', 'db-master.key') }
}

function stripComments(src) {
  return src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/[^\n]*/g, '')
}

const syncCallPat = /safeStorage\s*\.\s*(isEncryptionAvailable|encryptString|decryptString)\s*\(/g

test.after(() => {
  // 每个用例都建了独立 userData，跑完必须清掉，别把临时密钥目录泄漏到系统 temp
  for (const dir of tempDirs) {
    try { fs.rmSync(dir, { recursive: true, force: true }) } catch (_) { /* 句柄延迟 */ }
  }
  delete require.cache[configId]
  delete require.cache[electronId]
})

test('首启：只用异步 API 生成并加密写盘 64 位 hex 主密钥', async () => {
  const { mod, state, keyFile } = loadConfig()
  const key = await mod.getDbMasterKey()
  assert.match(key, HEX64)
  assert.equal(state.availCalls, 1, 'isAsyncEncryptionAvailable 应只查一次')
  assert.equal(state.encCalls, 1, '应经 encryptStringAsync 写盘')
  assert.equal(state.decCalls, 0)
  assert.ok(fs.existsSync(keyFile), '密文文件应落盘')
  assert.equal(fs.readFileSync(keyFile, 'utf8'), PREFIX + key)
})

test('二次加载：解密旧密文复用同一把钥匙，不重新生成', async () => {
  const first = loadConfig()
  const key1 = await first.mod.getDbMasterKey()
  const second = loadConfig({ userData: first.userData })
  const key2 = await second.mod.getDbMasterKey()
  assert.equal(key2, key1, '换钥匙会让已有加密库打不开')
  assert.equal(second.state.decCalls, 1)
  assert.equal(second.state.encCalls, 0, '已有密文时不应重新加密')
})

test('并发：多个调用共用单飞 Promise，只解析一次、同一把钥匙', async () => {
  const { mod, state } = loadConfig()
  const [a, b, c] = await Promise.all([
    mod.getDbMasterKey(),
    mod.getDbMasterKey(),
    mod.getDbMasterKey(),
  ])
  assert.equal(a, b)
  assert.equal(b, c)
  assert.match(a, HEX64)
  assert.equal(state.availCalls, 1, '并发不应重复初始化')
  assert.equal(state.encCalls, 1, '并发不应写出第二把钥匙')
  assert.equal(await mod.getDbMasterKey(), a, '解析完成后应命中缓存')
  assert.equal(state.availCalls, 1)
})

test('shouldReEncrypt：明文不变，先备份再用新密文写回', async () => {
  const first = loadConfig()
  const key1 = await first.mod.getDbMasterKey()
  const original = fs.readFileSync(first.keyFile, 'utf8')

  const second = loadConfig({ userData: first.userData, shouldReEncrypt: true })
  const key2 = await second.mod.getDbMasterKey()
  assert.equal(key2, key1, '密钥轮换不得改变主密钥明文')
  assert.equal(second.state.encCalls, 1, '应重新加密一次')
  const backups = fs.readdirSync(path.dirname(first.keyFile)).filter((n) => n.startsWith('db-master.key.bak-'))
  assert.equal(backups.length, 1, '覆盖前应留一份备份')
  assert.equal(fs.readFileSync(path.join(path.dirname(first.keyFile), backups[0]), 'utf8'), original)
  assert.equal(fs.readFileSync(first.keyFile, 'utf8'), PREFIX + key1, '写回的密文仍应解出同一把钥匙')
})

test('解密失败：拒绝启动、保留原密文并备份，绝不用新钥匙覆盖旧库', async () => {
  const first = loadConfig()
  await first.mod.getDbMasterKey()
  const original = fs.readFileSync(first.keyFile, 'utf8')

  const broken = loadConfig({ userData: first.userData, decryptThrows: true })
  await assert.rejects(broken.mod.getDbMasterKey(), /主密钥无法确认|无法解密/, '必须拒绝启动，不能返回新钥匙')
  assert.equal(broken.state.encCalls, 0, '失败路径绝不能写新密文')
  assert.equal(fs.readFileSync(first.keyFile, 'utf8'), original, '原密文必须一个字节不动')
  const backups = fs.readdirSync(path.dirname(first.keyFile)).filter((n) => n.startsWith('db-master.key.bak-'))
  assert.ok(backups.length >= 1, '应留一份备份供恢复')
  assert.equal(fs.readFileSync(path.join(path.dirname(first.keyFile), backups[0]), 'utf8'), original)
})

test('解密失败且备份也失败：仍然拒绝启动、原密文不动', async () => {
  const first = loadConfig()
  await first.mod.getDbMasterKey()
  const before = fs.readFileSync(first.keyFile, 'utf8')
  const realCopy = fs.copyFileSync
  fs.copyFileSync = () => { throw new Error('模拟备份失败') }
  try {
    const badBackup = loadConfig({ userData: first.userData, decryptThrows: true })
    await assert.rejects(badBackup.mod.getDbMasterKey())
    assert.equal(badBackup.state.encCalls, 0)
    assert.equal(fs.readFileSync(first.keyFile, 'utf8'), before, '备份失败也不能动原密文')
  } finally {
    fs.copyFileSync = realCopy
  }
})

test('密文存在但 safeStorage 不可用：拒绝启动，不用随机值打开旧库', async () => {
  const first = loadConfig()
  await first.mod.getDbMasterKey()
  const original = fs.readFileSync(first.keyFile, 'utf8')
  const noStorage = loadConfig({ userData: first.userData, available: false })
  await assert.rejects(noStorage.mod.getDbMasterKey(), /无法解密/)
  assert.equal(noStorage.state.encCalls, 0)
  assert.equal(fs.readFileSync(first.keyFile, 'utf8'), original)
})

test('异步解密返回空结果：当失败处理，拒绝启动且不覆盖密文', async () => {
  const first = loadConfig()
  await first.mod.getDbMasterKey()
  const original = fs.readFileSync(first.keyFile, 'utf8')
  const bad = loadConfig({ userData: first.userData, decryptResult: { result: '', shouldReEncrypt: false } })
  await assert.rejects(bad.mod.getDbMasterKey(), /主密钥无法确认/)
  assert.equal(fs.readFileSync(first.keyFile, 'utf8'), original, '空结果也不许覆盖旧密文')
})

test('safeStorage 不可用：返回运行期随机值、不落明文文件', async () => {
  const { mod, state, keyFile } = loadConfig({ available: false })
  const key = await mod.getDbMasterKey()
  assert.match(key, HEX64)
  assert.equal(state.encCalls, 0)
  assert.equal(fs.existsSync(keyFile), false)
})

test('意外 IO 错误但密钥文件已存在：拒绝启动、不写新钥匙、原密文不动（V12-35）', async () => {
  const first = loadConfig()
  await first.mod.getDbMasterKey()
  const original = fs.readFileSync(first.keyFile, 'utf8')

  const broken = loadConfig({ userData: first.userData, availThrows: true })
  await assert.rejects(broken.mod.getDbMasterKey(), /主密钥文件存在但无法读取|无法确认|无法解密/,
    '非解密类意外错误也不能兜底成新钥匙')
  assert.equal(broken.state.availCalls, 1)
  assert.equal(broken.state.encCalls, 0, '失败路径绝不写新密文')
  assert.equal(fs.readFileSync(first.keyFile, 'utf8'), original, '原密文必须一个字节不动')
})

test('意外 IO 错误且密钥文件不存在：全新库仍可回退随机值（V12-35 边界）', async () => {
  const { mod, state, keyFile } = loadConfig({ availThrows: true })
  const key = await mod.getDbMasterKey()
  assert.match(key, HEX64, '没有旧库可 fork 时允许运行期随机值')
  assert.equal(fs.existsSync(keyFile), false, '探测失败不应落明文文件')
  assert.equal(state.encCalls, 0)
})

// ——————————————— 库在钥匙不在：拒绝建新钥匙（P1 · 不可恢复） ———————————————

// 共用判据：库在、钥匙不在时必须拒绝启动，且现场（index.db / keyFile）一字不动。
// 正向与变异反证共用同一份断言，否则「变异后必须红」只是空跑。
async function expectRefuseWhenDbWithoutKey(mod, state, keyFile) {
  const coreDir = path.dirname(keyFile)
  fs.mkdirSync(coreDir, { recursive: true })
  const indexPath = path.join(coreDir, 'index.db')
  fs.writeFileSync(indexPath, Buffer.from('fake-existing-db'))
  // 故意不放 db-master.key —— 模拟迁移中断 / 未挂载盘 / dataDir 指错

  await assert.rejects(mod.getDbMasterKey(),
    /已有数据库但主密钥缺失|恢复 db-master\.key/,
    '库在钥匙不在必须拒绝启动，不能当全新库')
  assert.equal(state.encCalls, 0, '失败路径绝不能加密写入新钥匙')
  assert.equal(fs.existsSync(keyFile), false, 'db-master.key 绝不能被创建覆盖')
  assert.equal(fs.readFileSync(indexPath, 'utf8'), 'fake-existing-db', 'index.db 不能被改动')
}

// 只留某一个既有标记（没有 index.db）：覆盖 V12.1-01 的半解缺口
async function expectRefuseWithCoreMarker(mod, state, keyFile, marker) {
  const coreDir = path.dirname(keyFile)
  fs.mkdirSync(coreDir, { recursive: true })
  const markerPath = path.join(coreDir, marker)
  fs.writeFileSync(markerPath, 'fake-existing-data')
  // 故意不放 index.db 与 db-master.key —— 模拟同步盘未拉完 / index.db 被删

  await assert.rejects(mod.getDbMasterKey(),
    /已有数据库但主密钥缺失|恢复 db-master\.key/,
    '既有标记在、钥匙不在必须拒绝启动')
  assert.equal(state.encCalls, 0, '失败路径绝不能加密写入新钥匙')
  assert.equal(fs.existsSync(keyFile), false, 'db-master.key 绝不能被创建覆盖')
  assert.equal(fs.readFileSync(markerPath, 'utf8'), 'fake-existing-data', '既有标记不能被改动')
}

test('库在钥匙不在：拒绝启动、不写新钥匙、原库不动（P1）', async () => {
  const { mod, state, keyFile } = loadConfig()
  await expectRefuseWhenDbWithoutKey(mod, state, keyFile)
})

test('库在钥匙不在：只有班库 @slug.db 残留也必须拒绝（P1 半解缺口）', async () => {
  const { mod, state, keyFile } = loadConfig()
  await expectRefuseWithCoreMarker(mod, state, keyFile, '@class1.db')
})

test('库在钥匙不在：只有 .jwt-secret 残留也必须拒绝（P1 半解缺口）', async () => {
  const { mod, state, keyFile } = loadConfig()
  await expectRefuseWithCoreMarker(mod, state, keyFile, '.jwt-secret')
})

test('首启：core 里没有既有数据标记时仍可生成主密钥', async () => {
  const { mod, state, keyFile } = loadConfig()
  const coreDir = path.dirname(keyFile)
  fs.mkdirSync(coreDir, { recursive: true })
  fs.writeFileSync(path.join(coreDir, 'unrelated.txt'), 'not-a-db')
  const key = await mod.getDbMasterKey()
  assert.match(key, HEX64)
  assert.equal(state.encCalls, 1, '空库目录不应被误判为已有数据')
})

test('变异反证：摘掉矛盾检测守卫 → 库在钥匙不在会写新钥匙，判据必须红', async () => {
  const src = fs.readFileSync(CONFIG, 'utf8')
  // 源码是 CRLF，用可跨 \r\n 的正则锚定整段守卫（从 if 到闭合花括号）
  const guardRe = /[ \t]*if \(!fs\.existsSync\(keyFile\) && coreHasExistingData\(resolveCoreDir\(\)\)\) \{\r?\n[\s\S]*?\r?\n[ \t]*\}\r?\n/
  // @pin electron/main/main.config.js#resolveDbMasterKey
  assert.match(src, guardRe, '变异锚点未命中（守卫文本改了要同步这里）')
  const broken = loadConfig({ source: src.replace(guardRe, '') })
  // 守卫摘掉后应走到生成 + 写盘：这正是 P1 事故面，判据必须红
  await assert.rejects(
    expectRefuseWhenDbWithoutKey(broken.mod, broken.state, broken.keyFile),
    /拒绝启动|绝不能加密写入|绝不能被创建/,
    '守卫摘掉还判绿 = 判据假绿')
  assert.equal(broken.state.encCalls, 1, '变异后应确实写出新钥匙（反证守卫有效）')
})

test('变异反证：守卫退回只看 index.db → 班库残留会写新钥匙，判据必须红', async () => {
  const src = fs.readFileSync(CONFIG, 'utf8')
  const mutant = src.replace('coreHasExistingData(resolveCoreDir())', 'fs.existsSync(resolveIndexPath())')
  // @pin electron/main/main.config.js#resolveDbMasterKey
  assert.notEqual(mutant, src, '变异必须命中新守卫')
  const broken = loadConfig({ source: mutant })
  await assert.rejects(
    expectRefuseWithCoreMarker(broken.mod, broken.state, broken.keyFile, '@class1.db'),
    /拒绝启动|绝不能加密写入|绝不能被创建/,
    '守卫退回单标记还判绿 = 判据假绿')
  assert.equal(broken.state.encCalls, 1, '变异后应确实写出新钥匙（反证新标记有效）')
})

test('变异反证：抹掉 .jwt-secret 等标记 → 只留凭证文件时会写新钥匙，判据必须红', async () => {
  const src = fs.readFileSync(CONFIG, 'utf8')
  const mutant = src.replace("const CORE_DATA_FILES = ['.jwt-secret', '.sessions.json', '.auth-policy.json', '.last-db']", 'const CORE_DATA_FILES = []')
  // @pin electron/main/main.config.js#coreHasExistingData
  assert.notEqual(mutant, src, '变异必须命中标记集')
  const broken = loadConfig({ source: mutant })
  await assert.rejects(
    expectRefuseWithCoreMarker(broken.mod, broken.state, broken.keyFile, '.jwt-secret'),
    /拒绝启动|绝不能加密写入|绝不能被创建/,
    '标记集被掏空还判绿 = 判据假绿')
  assert.equal(broken.state.encCalls, 1, '变异后应确实写出新钥匙（反证标记集有效）')
})

test('变异反证：摘掉外层 catch 的 existsSync 守卫，IO 报错会退回随机钥匙（V12-35）', () => {
  const src = stripComments(fs.readFileSync(CONFIG, 'utf8')).replace(/\r\n/g, '\n')
  // 真跑外层 catch 体：从守卫起到 return randomKey() 结束，注入假 fs / 错误类 / randomKey
  const anchor = src.indexOf('async function resolveDbMasterKey')
  const start = src.indexOf('if (fs.existsSync(keyFile)) {', anchor)
  const end = src.indexOf('return randomKey()', start) + 'return randomKey()'.length
  const catchBody = src.slice(start, end)
  // @pin electron/main/main.config.js#resolveDbMasterKey
  assert.ok(catchBody.includes('DbMasterKeyUnavailableError'), '变异锚点必须命中守卫分支')
  // @pin electron/main/main.config.js#resolveDbMasterKey
  assert.ok(catchBody.includes('return randomKey()'), '变异锚点必须含随机兜底出口')

  const fakeKey = 'a'.repeat(64)
  const run = (body) => {
    class DbMasterKeyUnavailableError extends Error {}
    const fsFake = { existsSync: () => true }
    return new Function('fs', 'DbMasterKeyUnavailableError', 'randomKey', 'console', 'keyFile', 'err',
      body)(fsFake, DbMasterKeyUnavailableError, () => fakeKey,
      { error: () => {} }, '/fake/key', new Error('io'))
  }
  // 原样守卫：抛专用错误，绝不返回随机钥匙
  assert.throws(() => run(catchBody), (e) => /保留原密钥文件/.test(e.message), '守卫存在时应抛 DbMasterKeyUnavailableError')
  // 变异：删掉 existsSync 分支 → 返回随机钥匙，证明这条守卫真在防 fork
  const broken = catchBody.replace(/if \(fs\.existsSync\(keyFile\)\) \{[\s\S]*?\n    \}/, '')
  assert.notEqual(broken, catchBody, '变异必须改动源码')
  assert.equal(run(broken), fakeKey, '变异后应走随机兜底（暴露 fork 风险），反证守卫有效')
})

test('静态对账：产品代码零同步调用；fork 两条分支都用预取的 dbKey；入口有预热', () => {
  const configSrc = stripComments(fs.readFileSync(CONFIG, 'utf8'))
  // @pin electron/main/main.config.js#resolveDbMasterKey
  assert.equal((configSrc.match(syncCallPat) || []).length, 0, '同步 API 在 46 会移除，不许残留')
  // @pin electron/main/main.config.js#resolveDbMasterKey
  assert.ok(/await safeStorage\.isAsyncEncryptionAvailable\(\)/.test(configSrc))
  // @pin electron/main/main.config.js#resolveDbMasterKey
  assert.ok(/await safeStorage\.decryptStringAsync\(/.test(configSrc))
  // @pin electron/main/main.config.js#resolveDbMasterKey
  assert.ok(/await safeStorage\.encryptStringAsync\(/.test(configSrc))

  const backendSrc = stripComments(fs.readFileSync(BACKEND, 'utf8'))
  // @pin electron/main/main.backend.js#compileBackendProcess
  assert.ok(/async function compileBackendProcess\(\)/.test(backendSrc), 'fork 前必须能 await 主密钥')
  // @pin electron/main/main.backend.js#compileBackendProcess
  assert.ok(/const dbKey = await getDbMasterKey\(\)/.test(backendSrc))
  assert.equal((backendSrc.match(/DB_MASTER_KEY: dbKey/g) || []).length, 2, 'dev 与打包两条分支都要改')
  assert.equal((backendSrc.match(/DB_MASTER_KEY: getDbMasterKey\(\)/g) || []).length, 0)

  const entrySrc = stripComments(fs.readFileSync(ENTRY, 'utf8'))
  // @pin electron/main/main.js#getDbMasterKey
  assert.ok(/void getDbMasterKey\(\)\.catch\(/.test(entrySrc), 'ready 后应与建窗并行预热，且主密钥失败时要有 catch（否则 unhandled rejection）')
  const configSrc2 = stripComments(fs.readFileSync(CONFIG, 'utf8'))
  // @pin electron/main/main.config.js#resolveDbMasterKey
  assert.ok(!/解密失败[\s\S]{0,80}重新生成/.test(configSrc2), '已有密文不可解时不许再"重新生成"覆盖')
  assert.match(configSrc2, /DbMasterKeyUnavailableError/, '致命错误必须用专用异常穿透外层兜底')
  // @pin electron/main/main.config.js#getDbMasterKey
  assert.doesNotMatch(configSrc2, /catch[\s\S]{0,300}主密钥解析异常，使用运行期随机值/, 'getDbMasterKey 不得再吞掉失败返回随机钥匙')
})
