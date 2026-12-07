// =========================================================================
// recovery-state.test.js —— 启动三分支判定的真跑判据
//
// 判的是 main.recovery-state.js 的行为，不是静态正则：
//   ①三分支真跑（setup / normal / recover）
//   ②班级库白名单正则不许把 index.db / -wal / .bak 当成有效班级
//   ③变异反证：摘掉标记判断 / 摘掉数据快检 / 放宽班级库正则，对应用例必须红
// =========================================================================
const test = require('node:test')
const assert = require('node:assert/strict')
const { abs } = require('#testjs/paths')

const MOD = abs('electron/main/main.recovery-state.js')
const S = require(MOD)

// 用假 IO 模拟文件系统，路径用 POSIX 风格（path.posix 注入，跨平台一致）
const P = require('node:path').posix
const UD = 'C:/Users/x/AppData/Roaming/classnest'
const DD = 'C:/Users/x/Downloads/data'

function fakeIo({ ever = false, coreFiles = [] } = {}) {
  const files = new Set()
  if (ever) files.add(P.join(UD, S.EVER_ACCOUNT_MARKER))
  for (const f of coreFiles) files.add(P.join(DD, 'core', f))
  return {
    existsSync: (p) => files.has(p),
    readdirSync: (p) => {
      const prefix = P.join(DD, 'core') + P.sep
      if (p !== P.join(DD, 'core')) throw new Error('ENOENT')
      return coreFiles.map((f) => f)
    },
    writeFileSync: (p, v) => { files.add(p); writes.push([p, v]) },
    _files: files,
  }
}
let writes = []

test('三分支：无标记 → setup（标记是唯一权威，数据齐全也不推断）', () => {
  assert.equal(S.classifyStartupState({ userDataDir: UD, dataDir: DD }, fakeIo({ ever: false, coreFiles: [] }), P), 'setup')
  assert.equal(S.classifyStartupState({ userDataDir: UD, dataDir: DD }, fakeIo({ ever: false, coreFiles: ['index.db', 'db-master.key', '@a.db'] }), P), 'setup')
})

test('三分支：有标记 + 数据完好 → normal', () => {
  const io = fakeIo({ ever: true, coreFiles: ['index.db', 'db-master.key', '@a.db'] })
  assert.equal(S.classifyStartupState({ userDataDir: UD, dataDir: DD }, io, P), 'normal')
})

test('三分支：有标记 + 数据缺失 → recover', () => {
  for (const coreFiles of [[], ['index.db'], ['index.db', 'db-master.key']]) {
    const io = fakeIo({ ever: true, coreFiles })
    assert.equal(S.classifyStartupState({ userDataDir: UD, dataDir: DD }, io, P), 'recover', `core=${coreFiles.join(',')}`)
  }
})

test('班级库白名单：index.db / -wal / .bak 不算有效班级', () => {
  const badSets = [
    ['index.db', 'db-master.key', 'index.db-wal'],
    ['index.db', 'db-master.key', '@a.db-wal'],
    ['index.db', 'db-master.key', '@a.db.bak-1796101511039'],
    ['index.db', 'db-master.key', '@a.db-shm'],
  ]
  for (const coreFiles of badSets) {
    const io = fakeIo({ ever: true, coreFiles })
    assert.equal(S.classifyStartupState({ userDataDir: UD, dataDir: DD }, io, P), 'recover', `core=${coreFiles.join(',')}`)
  }
})

test('markAccountCreated 写入标记路径；hasEverAccount 读同一处', () => {
  writes = []
  const io = fakeIo({ ever: false })
  S.markAccountCreated(UD, io, P)
  assert.equal(writes.length, 1)
  assert.equal(writes[0][0], P.join(UD, S.EVER_ACCOUNT_MARKER))
  assert.equal(S.hasEverAccount(UD, io, P), true)
})

test('异常 IO 不抛：读失败当无标记 / 数据不完整', () => {
  const broken = {
    existsSync: () => { throw new Error('EACCES') },
    readdirSync: () => { throw new Error('EACCES') },
    writeFileSync: () => { throw new Error('EACCES') },
  }
  assert.equal(S.hasEverAccount(UD, broken, P), false)
  assert.equal(S.dataDirLooksIntact(DD, broken, P), false)
  assert.doesNotThrow(() => S.markAccountCreated(UD, broken, P))
})

test('变异反证：摘掉标记判断 → 全新机器不会被判成 setup', () => {
  const src = require('node:fs').readFileSync(MOD, 'utf8')
  const mutant = src.replace("if (!hasEverAccount(userDataDir, io, pathApi)) return 'setup'", '')
  assert.notEqual(mutant, src, '变异必须命中源码')
  const box = { exports: {} }
  new Function('module', 'exports', 'require', mutant)(box, box.exports, require)
  const io = fakeIo({ ever: false, coreFiles: ['index.db', 'db-master.key', '@a.db'] })
  assert.notEqual(box.exports.classifyStartupState({ userDataDir: UD, dataDir: DD }, io, P), 'setup')
})

test('变异反证：摘掉数据快检 → 有标记但空目录不会被判成 recover', () => {
  const src = require('node:fs').readFileSync(MOD, 'utf8')
  const mutant = src.replace("if (!dataDirLooksIntact(dataDir, io, pathApi)) return 'recover'", '')
  assert.notEqual(mutant, src, '变异必须命中源码')
  const box = { exports: {} }
  new Function('module', 'exports', 'require', mutant)(box, box.exports, require)
  const io = fakeIo({ ever: true, coreFiles: [] })
  assert.notEqual(box.exports.classifyStartupState({ userDataDir: UD, dataDir: DD }, io, P), 'recover')
})

test('变异反证：班级库正则放宽成 endsWith(.db) → index.db 被当班级（假绿）', () => {
  const src = require('node:fs').readFileSync(MOD, 'utf8')
  const mutant = src.replace('/^@[A-Za-z0-9_@-]+\\.db$/', '/\\.db$/')
  assert.notEqual(mutant, src, '变异必须命中源码')
  const box = { exports: {} }
  new Function('module', 'exports', 'require', mutant)(box, box.exports, require)
  const io = fakeIo({ ever: true, coreFiles: ['index.db', 'db-master.key', '@a.db-wal'] })
  // 放宽后 .db-wal 也匹配 → 空班级被误判成有数据
  assert.equal(box.exports.classifyStartupState({ userDataDir: UD, dataDir: DD }, io, P), 'normal')
  assert.equal(S.classifyStartupState({ userDataDir: UD, dataDir: DD }, io, P), 'recover')
})

test('接线：main.js 用三分支判定、旧标记机制已移除、账号建成写新标记', () => {
  const main = require('node:fs').readFileSync(abs('electron/main/main.js'), 'utf8')
  const noComments = main.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/[^\n]*/g, '')
  assert.match(noComments, /classifyStartupState\(\{/, '主进程必须用三分支判定')
  assert.match(noComments, /startupState !== 'normal'/, '非 normal 才进引导/恢复窗口')
  assert.match(noComments, /startupState === 'recover'/, '必须有 recover 状态')
  assert.match(noComments, /markAccountCreated\(app\.getPath\('userData'\)\)/, '账号建成必须写新标记')
  assert.doesNotMatch(noComments, /setupPendingMarkerPath/, '旧 setup-incomplete 写入/清理函数必须移除')
  assert.doesNotMatch(noComments, /writeFileSync\([^)]*setup-incomplete/, '绝不能再写旧标记')
})

// ---------- 三界面接线（.vue 模板不能真跑，静态守卫并入本混合文件） ----------
const fsx = require('node:fs')

test('界面接线：setup 首屏识别 recover、两按钮接校验/指向通道', () => {
  const setupMain = fsx.readFileSync(abs('student-frontend/src/subwindows/setup/main.js'), 'utf8')
  assert.match(setupMain, /forced === 'recover'/, 'URL 预览要支持 recover')
  assert.match(setupMain, /plan\.recover\s*\?\s*'recover'/, 'launch-plan.recover 要选中恢复画面')
  const vue = fsx.readFileSync(abs('student-frontend/src/subwindows/setup/Setup.vue'), 'utf8')
  assert.match(vue, /screen === 'recover'/, '要有 recover 画面')
  assert.match(vue, /您的数据疑似被移动到别处了/, '标题文案')
  assert.match(vue, /旧的数据不会失效/, '说明文案')
  assert.match(vue, /@click="recoverPickDir"/, '选择历史数据目录按钮')
  assert.match(vue, /@click="recoverRestart"/, '重新引导按钮')
  assert.match(vue, /INVOKE\.VERIFY_HISTORY_DIR/, '选目录走校验通道')
  assert.match(vue, /INVOKE\.POINT_TO_HISTORY_DIR/, '校验过走指向通道')
  assert.match(vue, /该目录下面没有有效的历史目录/, '校验失败弹窗文案')
  // @pin student-frontend/src/subwindows/setup/Setup.vue#recoverFailVisible
  assert.match(vue, /confirm-text="重新选择"/, '弹窗主按钮是重新选择')
  // @pin student-frontend/src/subwindows/setup/Setup.vue#recoverFailVisible
  assert.match(vue, /cancel-text="取消"/, '弹窗次按钮是取消')
  assert.match(vue, /onRecoverFailRetry/, '重新选择回调')
  const main = fsx.readFileSync(abs('electron/main/main.js'), 'utf8')
  assert.match(main, /setupWindow\.close\(\)/, '指向成功后主进程关闭引导窗')
  // 顺序守卫：setupRunning=false 必须在 close() 之前，否则 close 拦截会把引导窗挡住关不掉
  const onSwitched = main.match(/onSwitched:\s*\(\)\s*=>\s*\{([\s\S]*?)\n  \},/)
  assert.ok(onSwitched, '要有 onSwitched 回调')
  const idxRelease = onSwitched[1].indexOf('setupRunning = false')
  const idxClose = onSwitched[1].indexOf('setupWindow.close()')
  assert.ok(idxRelease >= 0 && idxClose >= 0 && idxRelease < idxClose, '必须先放行关闭拦截再 close 引导窗')
})

test('界面接线：找回密码页新入口 + 历史目录列表 + get-data-directories 带列表', () => {
  const login = fsx.readFileSync(abs('student-frontend/src/views/Login.vue'), 'utf8')
  assert.match(login, /从其他历史目录恢复/, '菜单新入口')
  assert.match(login, /recoverStep === 'history-dir'/, '历史目录步骤')
  assert.match(login, /h\.name[\s\S]{0,120}h\.path/, '每项显示文件夹名 + 完整路径')
  assert.match(login, /\+ 添加目录/, '手动添加入口')
  assert.match(login, /INVOKE\.GET_DATA_DIRECTORIES/, '读历史目录列表')
  assert.match(login, /INVOKE\.VERIFY_HISTORY_DIR/, '校验')
  assert.match(login, /INVOKE\.POINT_TO_HISTORY_DIR/, '指向')
  const dialogs = fsx.readFileSync(abs('electron/main/main.dialogs.js'), 'utf8')
  assert.match(dialogs, /historyDirs:/, '返回值要带 historyDirs')
  assert.match(dialogs, /sanitizeHistoryList/, '列表要清洗')
  assert.match(dialogs, /recordHistoryDir/, '当前目录也要并入列表（含去重）')
})

test('界面接线：新通道存在且授权 main + setup', () => {
  const channels = JSON.parse(fsx.readFileSync(abs('electron/ipc-channels.json'), 'utf8'))
  for (const name of ['verify-history-dir', 'point-to-history-dir', 'remove-history-dir']) {
    assert.ok(channels.invoke.includes(name), `通道 ${name} 必须在 invoke 名单`)
  }
  const policy = JSON.parse(fsx.readFileSync(abs('electron/ipc-policy.json'), 'utf8'))
  for (const name of ['verify-history-dir', 'point-to-history-dir']) {
    const roles = policy[name] || []
    assert.ok(roles.includes('main'), `${name} 要允许 main（找回密码页）`)
    assert.ok(roles.includes('setup'), `${name} 要允许 setup（恢复画面）`)
  }
  assert.ok((policy['remove-history-dir'] || []).includes('main'), 'remove-history-dir 要允许 main')
})

test('界面接线：校验失败弹确认框问是否移除记录，确认只删列表不碰文件', () => {
  const login = fsx.readFileSync(abs('student-frontend/src/views/Login.vue'), 'utf8')
  assert.match(login, /没有找到有效的班级数据库目录，是否移除记录？/, '弹窗文案')
  assert.match(login, /historyRemoveVisible\.value = true/, '校验失败弹确认框')
  assert.match(login, /INVOKE\.REMOVE_HISTORY_DIR/, '确认后调移除通道')
  assert.match(login, /onHistoryRemoveConfirm/, '确认回调接线')
  const ipc = fsx.readFileSync(abs('electron/main/main.history-ipc.js'), 'utf8')
  assert.match(ipc, /REMOVE_HISTORY_DIR/, '主进程注册移除通道')
  assert.match(ipc, /removeHistoryDir/, '用纯函数从列表移除')
  const hist = fsx.readFileSync(abs('electron/main/main.history-dirs.js'), 'utf8')
  assert.match(hist, /function removeHistoryDir/, '移除是纯函数')
})
