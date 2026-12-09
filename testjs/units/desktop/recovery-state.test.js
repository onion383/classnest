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

// ---------- 备份恢复成功后标记闭环（引导页入口的前置：不补标记下次启动又弹引导） ----------
const CHANNELS = JSON.parse(fsx.readFileSync(abs('electron/ipc-channels.json'), 'utf8'))

test('接线：恢复标记通道在 send 名单、授权 main、由登录页独占调用', () => {
  assert.ok(CHANNELS.send.includes('restore-mark-created'), 'restore-mark-created 必须在 send 名单')
  const policy = JSON.parse(fsx.readFileSync(abs('electron/ipc-policy.json'), 'utf8'))
  assert.deepEqual(policy['restore-mark-created'], ['main'], '只授权主窗口（登录页所在窗口）')
  const channels = fsx.readFileSync(abs('electron/main/channels.js'), 'utf8')
  assert.match(channels, /RESTORE_MARK_CREATED:\s*'restore-mark-created'/, '主进程常量表要有该通道')
})

// 纯函数：从源码里抽出「恢复成功 → 补标记」的接线形态，供正向 + 变异反证共用。
// 这样变异反证打的是同一套判据，不会出现「守卫和变异用两套 regex 各自假绿」。
// 抽组件后接线分三处：组件 emit restored → 登录页 onRestoreRestored 落点发通道 → 主进程写标记。
function restoreMarkWiring(src, kind) {
  const noComments = src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/[^\n]*/g, '')
  if (kind === 'login') {
    // 登录页：落点回调里写登录态 → 发通道 → 进首页；组件 restored 事件接到该回调
    return {
      loginSends: /<RestoreBackup[^>]*@restored="onRestoreRestored"/.test(noComments)
        && /function onRestoreRestored\([\s\S]{0,500}window\.electron\?\.send\?\.\(SEND\.RESTORE_MARK_CREATED\);[\s\S]{0,120}router\.push\('\/'\)/.test(noComments),
    }
  }
  if (kind === 'component') {
    // 组件：请求成功后 emit restored 把 token/user 交还宿主，不自己碰路由/窗口
    return {
      componentEmits: /emit\('restored',\s*\{[\s\S]{0,300}token:[\s\S]{0,200}user:/.test(noComments)
        && !/router\.push|createMainWindow|location\.href/.test(noComments),
    }
  }
  // 主进程：注册 handler、校验 sender 是主窗口、调 markAccountCreated
  return {
    mainHandles: /IPC\.on\(CH\.RESTORE_MARK_CREATED,[\s\S]{0,400}event\.sender !== mainWindow\.webContents[\s\S]{0,200}markAccountCreated\(app\.getPath\('userData'\)\)/.test(noComments),
  }
}

test('接线：组件 emit restored → 登录页落点发通道 → 主进程校验 sender 写标记', () => {
  const login = fsx.readFileSync(abs('student-frontend/src/views/Login.vue'), 'utf8')
  const component = fsx.readFileSync(abs('student-frontend/src/components/dialogs/RestoreBackup.vue'), 'utf8')
  const main = fsx.readFileSync(abs('electron/main/main.js'), 'utf8')
  assert.equal(restoreMarkWiring(component, 'component').componentEmits, true, '组件成功后要 emit restored 交还宿主，不碰路由/窗口')
  assert.equal(restoreMarkWiring(login, 'login').loginSends, true, '登录页接 restored 落点：发 RESTORE_MARK_CREATED 后进首页')
  assert.equal(restoreMarkWiring(main).mainHandles, true, '主进程要校验 sender 后写 account-ever-created 标记')
})

test('变异反证：摘掉任一侧接线，对应判据必须转红（证明守卫不是假绿）', () => {
  const login = fsx.readFileSync(abs('student-frontend/src/views/Login.vue'), 'utf8')
  const component = fsx.readFileSync(abs('student-frontend/src/components/dialogs/RestoreBackup.vue'), 'utf8')
  const main = fsx.readFileSync(abs('electron/main/main.js'), 'utf8')
  assert.equal(restoreMarkWiring(component, 'component').componentEmits && restoreMarkWiring(login, 'login').loginSends && restoreMarkWiring(main).mainHandles, true, '原文件必须全绿')

  // 变异 1：去掉登录页落点里的 send 调用
  const noSend = login.replace('window.electron?.send?.(SEND.RESTORE_MARK_CREATED);', '')
  assert.notEqual(noSend, login, '变异必须命中源码')
  assert.equal(restoreMarkWiring(noSend, 'login').loginSends, false, '摘掉 send → 登录页判据必须红')

  // 变异 2：组件把 emit('restored') 换成自己跳路由（落点没交还宿主）
  const selfNavigate = component.replace(
    "emit('restored', {",
    "window.location.href = '/'; const __unused = {"
  )
  assert.notEqual(selfNavigate, component, '变异必须命中源码')
  assert.equal(restoreMarkWiring(selfNavigate, 'component').componentEmits, false, '组件自跳路由 → 组件判据必须红')

  // 变异 3：把主进程 handler 里的写标记换成空操作
  const noMark = main.replace(
    /IPC\.on\(CH\.RESTORE_MARK_CREATED,[\s\S]*?\n\}\)/,
    "IPC.on(CH.RESTORE_MARK_CREATED, (event) => {\n  if (!mainWindow || mainWindow.isDestroyed()) return\n  if (event.sender !== mainWindow.webContents) return\n})"
  )
  assert.notEqual(noMark, main, '变异必须命中源码')
  assert.equal(restoreMarkWiring(noMark).mainHandles, false, '摘掉写标记 → 主进程判据必须红')
})

// 纯函数：引导页恢复屏的「两步 + 按需第三步」步骤条形态。
// 复用步骤页通用骨架（.setup-body / .setup-side.glass-panel / .setup-main.glass-panel / .setup-item），
// 不另造一套面板/步骤条样式，颜色与夜间/玻璃主题自动一致。
function setupStepsWiring(setup, component) {
  const noComments = setup.replace(/\/\*[\s\S]*?\*\//g, '').replace(/<!--[\s\S]*?-->/g, '').replace(/\/\/[^\n]*/g, '')
  const side = (noComments.match(/<aside class="setup-side glass-panel restore-side">([\s\S]*?)<\/aside>/) || [''])[0]
  return {
    // 左栏步骤项：选包步 + 完成步固定，口令步带 v-if 按需插入
    twoFixed: /选择备份包<\/span>/.test(side) && /完成恢复<\/span>/.test(side),
    conditionalThird: /v-if="restoreState\.needsExportSecret"[^>]*class="setup-item"[^>]*>[\s\S]{0,240}验证口令<\/span>/.test(side),
    numberedByNeed: /restoreState\.needsExportSecret \? 3 : 2/.test(side),
    doneMark: /restoreState\.hasZip \? '✓' : '1'/.test(side),
    // 右栏嵌组件，且把 state 接到回调
    nested: /<section class="setup-main glass-panel restore-main-pane">[\s\S]{0,300}<RestoreBackup[^>]*@state="onRestoreState"/.test(noComments),
    reportsState: /defineEmits\(\[[\s\S]*?'state'\]\)/.test(component)
      && /watch\(\[step, fields, zip, busy, progress, confirmMessage\], reportState\)/.test(component),
    // 骨架：标题栏 + 通用玻璃面板 + 底栏上一步/下一步
    chrome: /<h1 class="setup-title">从备份恢复<\/h1>/.test(noComments)
      && /<aside class="setup-side glass-panel restore-side">/.test(noComments)
      && /<section class="setup-main glass-panel restore-main-pane">/.test(noComments)
      && /class="setup-foot"[\s\S]{0,400}onRestoreNext/.test(noComments),
    // 不另造自造样式：老类名必须全部消失
    noCustomCss: !/restore-panel|restore-split|restore-steps|\.restore-step\b/.test(setup),
    // 底栏驱动同一套流程：组件暴露 advance/back，且内部按钮在 externalNav 时隐藏
    footerDrives: /function advance\(\)[\s\S]{0,300}function back\(\)/.test(component)
      && /defineExpose\(\{ reset, advance, back \}\)/.test(component)
      && /function onRestoreNext\(\) \{ restoreRef\.value\?\.advance\(\) \}/.test(setup)
      && /restoreRef\.value\?\.back\(\)/.test(setup)
      && /!confirmMessage && !externalNav/.test(component),
  }
}

// 纯函数：mode 屏标题与卡片间距形态。三屏共用 .setup-head，只有 mode 屏需要收掉底部 8px。
function modeHeadSpacing(src) {
  return {
    modeClass: /<div class="setup-head setup-head--mode">/.test(src),
    trimmed: /\.setup-head--mode \{ padding-bottom: 0; \}/.test(src),
    globalKept: /\.setup-head \{\s*padding: 12px 16px 8px;/.test(src),
  }
}

// 纯函数：各屏内容区是否参与 wfade。只写 .setup-body 会让 mode / 恢复两屏内容硬跳。
function screenFades(src) {
  return {
    mode: /\.wfade-enter-active \.mode-body,/.test(src) && /\.wfade-enter-from \.mode-body,/.test(src),
    restore: /\.wfade-enter-active \.restore-setup-wrap,/.test(src) && /\.wfade-enter-from \.restore-setup-wrap,/.test(src),
  }
}

// 纯函数：mode 屏间距形态。曾经 wizard 屏的日夜模式行复用 .mode-row，
// 其 margin:0 0 14px 污染了卡片行，导致行间距 26px ≠ 卡间距 12px。
function setupSpacing(src) {
  const body = (src.match(/\.mode-body\s*\{([\s\S]*?)\}/) || [])[1] || ''
  const row = (src.match(/\.mode-row\s*\{([\s\S]*?)\}/) || [])[1] || ''
  const gap = (s) => (s.match(/gap:\s*(\d+)px/) || [])[1]
  const pad = (body.match(/padding:\s*([^;]+);/) || [])[1] || ''
  const sides = (pad.match(/\d+(?:\.\d+)?px/g) || []).map((v) => parseFloat(v))
  return {
    evenPadding: sides.length > 0 && sides.every((n) => n === sides[0]),
    equalGap: !!gap(body) && gap(body) === gap(row),
    // 同名 .mode-row 只允许出现一次（mode 屏卡片容器）；日夜模式行必须用自己的类名。
    isolated: (src.match(/class="mode-row"/g) || []).length === 1
      && (src.match(/\.mode-row\s*\{/g) || []).length === 1,
  }
}

// 纯函数：引导页「从备份恢复」的接线形态。落点复用 SETUP_COMPLETE（建主窗+关引导窗+写标记），
// 不新增 IPC、不再走一遍会覆盖恢复数据的引导步骤。
function setupRestoreWiring(src) {
  const noComments = src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/[^\n]*/g, '')
  return {
    // 恢复卡与另外两张同构：radio 选中 + is-active，点卡片只设 mode，不直接切屏
    hasEntry: /class="mode-card mode-card--restore"[\s\S]{0,300}@click="mode = 'restore'"/.test(noComments)
      && /:aria-checked="mode === 'restore'"/.test(noComments),
    rendersComponent: /screen === 'restore'/.test(noComments)
      && /<RestoreBackup[^>]*@restored="onRestoreRestored"/.test(noComments),
    landing: /function onRestoreRestored\([\s\S]{0,500}setToken\(token\)[\s\S]{0,200}setCurrentUser\(user\)[\s\S]{0,200}window\.electron\?\.send\(SEND\.SETUP_COMPLETE\)/.test(noComments)
      && !/function onRestoreRestored\([\s\S]{0,500}RESTORE_MARK_CREATED/.test(noComments),
  }
}

test('接线：引导页 mode 屏有恢复入口，恢复成功后复用 SETUP_COMPLETE 建主窗', () => {
  const setup = fsx.readFileSync(abs('student-frontend/src/subwindows/setup/Setup.vue'), 'utf8')
  const w = setupRestoreWiring(setup)
  assert.equal(w.hasEntry, true, 'mode 屏要有「从备份恢复」入口并切到 restore 屏')
  assert.equal(w.rendersComponent, true, 'restore 屏要渲染 RestoreBackup 且把 restored 接到落点')
  assert.equal(w.landing, true, '落点写登录态后复用 SETUP_COMPLETE，不重复发标记通道')
  // 三张卡共用「下一步」：恢复卡点中不跳屏，由 startWizard('restore') 分派进恢复表单。
  assert.match(setup, /if \(m === 'restore'\) \{ screen\.value = 'restore'; return \}/, '下一步分派到恢复屏')
  assert.ok(!/class="mode-card mode-card--restore"[^>]*@click="screen = 'restore'"/.test(setup), '点恢复卡不得直接切屏')
  // 三卡两行排版：mode-row 只装两种引导，恢复卡在它的闭合标签之后独占第二行。
  // mode-row 内部只有 button/span、没有 div，故其后第一个 </div> 就是 row 自身闭合。
  const rowStart = setup.indexOf('<div class="mode-row"')
  const rowEnd = setup.indexOf('</div>', rowStart)
  const upper = setup.slice(rowStart, rowEnd)
  assert.ok(upper.includes('快速引导') && upper.includes('全面引导'), '上排是两种引导卡')
  assert.ok(!upper.includes('从备份恢复'), '恢复卡不在 mode-row 内（独占第二行）')
  assert.ok(setup.indexOf('mode-card--restore') > rowEnd, '恢复卡在 mode-row 闭合之后')
  assert.ok(setup.includes('mode-card-tag">更多设置</span>'), '全面引导标签已精简到「更多设置」')
  // 间距：卡区四边等距，两行之间的 gap 必须等于上排两卡之间的 gap（按窄的 12px 统一）。
  const spacing = setupSpacing(setup)
  assert.equal(spacing.evenPadding, true, 'mode-body 四边 padding 必须相等')
  assert.equal(spacing.equalGap, true, '上下行间距与左右卡间距必须相等')
  assert.equal(spacing.isolated, true, '日夜模式行不得复用 .mode-row 污染卡片行间距')
  // mode 屏标题与卡片之间只靠 .mode-body 的 16px 顶边距，标题栏不再叠 8px；
  // 专属类而非全局改 .setup-head（步骤页/恢复屏仍需那 8px 分隔）。
  const mh = modeHeadSpacing(setup)
  assert.equal(mh.modeClass, true, 'mode 屏标题栏带专属类')
  assert.equal(mh.trimmed, true, '专属类收掉底部留白')
  assert.equal(mh.globalKept, true, '通用标题栏仍保留 8px 供步骤页/恢复屏')
  for (const old of ['主题选择</span>', '储存设置</span>', '功能开关</span>']) {
    assert.ok(!setup.includes(`mode-card-tag">${old}`), `旧标签「${old}」应已移除`)
  }
  const channels = JSON.parse(fsx.readFileSync(abs('electron/ipc-channels.json'), 'utf8'))
  assert.ok(!channels.send.includes('restore-complete'), '引导页恢复必须复用 SETUP_COMPLETE，不新增通道')
})

test('引导页恢复屏：左栏固定两步 + 口令步按需插入，右栏嵌组件并上报状态', () => {
  const setup = fsx.readFileSync(abs('student-frontend/src/subwindows/setup/Setup.vue'), 'utf8')
  const component = fsx.readFileSync(abs('student-frontend/src/components/dialogs/RestoreBackup.vue'), 'utf8')
  const w = setupStepsWiring(setup, component)
  assert.equal(w.twoFixed, true, '选包 / 完成恢复两步固定显示')
  assert.equal(w.conditionalThird, true, '包需要导出口令时插入「验证口令」步')
  assert.equal(w.numberedByNeed, true, '末步序号随是否需要口令从 2/3 切换')
  assert.equal(w.nested, true, '组件嵌在右栏且 @state 接到回调')
  assert.equal(w.reportsState, true, '组件上报阶段与字段状态供步骤条高亮')
  assert.equal(w.chrome, true, '标题栏 + 两块通用玻璃面板 + 底栏按钮齐备')
  assert.equal(w.noCustomCss, true, '恢复屏不得另造面板/步骤条样式，统一复用通用类')
  assert.equal(w.footerDrives, true, '底栏按钮驱动组件同一套流程，内部按钮在 externalNav 时隐藏')
  assert.equal(w.doneMark, true, '选包完成显示通用 ✓ 标记')
  // 切换动画：mode-body / restore-setup-wrap 都必须进 wfade，否则内容硬跳。
  const fades = screenFades(setup)
  assert.equal(fades.mode, true, 'mode 屏内容区必须参与淡入淡出')
  assert.equal(fades.restore, true, '恢复屏内容区必须参与淡入淡出')
})

test('变异反证：步骤条四处任一退化，判据必须转红', () => {
  const setup = fsx.readFileSync(abs('student-frontend/src/subwindows/setup/Setup.vue'), 'utf8')
  const component = fsx.readFileSync(abs('student-frontend/src/components/dialogs/RestoreBackup.vue'), 'utf8')
  const base = setupStepsWiring(setup, component)
  assert.ok(Object.values(base).every(Boolean), '原文件必须全绿')

  // 变异 1：口令步去掉 v-if，变固定三步
  const fixedThree = setup.replace('v-if="restoreState.needsExportSecret" class="setup-item"', 'class="setup-item"')
  assert.notEqual(fixedThree, setup, '变异必须命中源码')
  assert.equal(setupStepsWiring(fixedThree, component).conditionalThird, false, '口令步固定显示 → 判据必须红')

  // 变异 2：末步序号写死 3，不再按需切换
  const fixedNo = setup.replace('restoreState.needsExportSecret ? 3 : 2', '3')
  assert.notEqual(fixedNo, setup, '变异必须命中源码')
  assert.equal(setupStepsWiring(fixedNo, component).numberedByNeed, false, '序号写死 → 判据必须红')

  // 变异 2b：塞回自造面板样式（颜色/圆角与通用类不一致）
  const customCss = setup + '\n.restore-panel { background: red; }\n'
  assert.equal(setupStepsWiring(customCss, component).noCustomCss, false, '自造样式复活 → 判据必须红')

  // 变异 3：摘掉 @state 接线
  const noWire = setup.replace(' @state="onRestoreState"', '')
  assert.notEqual(noWire, setup, '变异必须命中源码')
  assert.equal(setupStepsWiring(noWire, component).nested, false, '摘掉 state 接线 → 判据必须红')

  // 变异 4：组件不再上报状态
  const noReport = component.replace('watch([step, fields, zip, busy, progress, confirmMessage], reportState)', '')
  assert.notEqual(noReport, component, '变异必须命中源码')
  assert.equal(setupStepsWiring(setup, noReport).reportsState, false, '组件不上报 → 判据必须红')

  // 变异 5：底栏不再驱动组件（advance 换成空操作）
  const noDrive = setup.replace('function onRestoreNext() { restoreRef.value?.advance() }', 'function onRestoreNext() {}')
  assert.notEqual(noDrive, setup, '变异必须命中源码')
  assert.equal(setupStepsWiring(noDrive, component).footerDrives, false, '底栏空转 → 判据必须红')

  // 变异 6：恢复内容区移出淡入淡出（还原内容硬跳）
  const noFade = setup.replace('.wfade-enter-active .restore-setup-wrap,\n', '')
  assert.notEqual(noFade, setup, '变异必须命中源码')
  assert.equal(screenFades(noFade).restore, false, '摘掉恢复屏淡入 → 动画判据必须红')
})

test('变异反证：间距三处任一退化，判据必须转红', () => {
  const setup = fsx.readFileSync(abs('student-frontend/src/subwindows/setup/Setup.vue'), 'utf8')
  const base = setupSpacing(setup)
  assert.ok(base.evenPadding && base.equalGap && base.isolated, '原文件必须全绿')

  // 变异 1：日夜模式行改回 .mode-row（还原污染 bug）
  const clash = setup.replace(/\.theme-mode-row/g, '.mode-row')
  assert.notEqual(clash, setup, '变异必须命中源码')
  assert.equal(setupSpacing(clash).isolated, false, '同名类污染 → 隔离判据必须红')

  // 变异 2：行间距拉宽（还原 26px ≠ 12px）
  const wideGap = setup.replace(/\.mode-body\s*\{([\s\S]*?)\}/, (m) => m.replace('gap: 12px', 'gap: 26px'))
  assert.notEqual(wideGap, setup, '变异必须命中源码')
  assert.equal(setupSpacing(wideGap).equalGap, false, '上下行距变宽 → 等距判据必须红')

  // 变异 3：四边 padding 不等
  const uneven = setup.replace(/\.mode-body\s*\{([\s\S]*?)\}/, (m) => m.replace('padding: 16px', 'padding: 12px 16px'))
  assert.notEqual(uneven, setup, '变异必须命中源码')
  assert.equal(setupSpacing(uneven).evenPadding, false, '四边不等 → 判据必须红')

  // 变异 4：mode 屏标题栏退回通用类（丢掉专属收白）
  const noModeHead = setup.replace('class="setup-head setup-head--mode"', 'class="setup-head"')
  assert.notEqual(noModeHead, setup, '变异必须命中源码')
  assert.equal(modeHeadSpacing(noModeHead).modeClass, false, '专属类被摘 → 标题间距判据必须红')

  // 变异 5：误改全局 .setup-head（步骤页/恢复屏标题会贴住正文）
  const globalTrim = setup.replace('padding: 12px 16px 8px;', 'padding: 12px 16px 0;')
  assert.notEqual(globalTrim, setup, '变异必须命中源码')
  assert.equal(modeHeadSpacing(globalTrim).globalKept, false, '全局收白 → 判据必须红')
})

test('变异反证：引导页恢复接线三处任一被摘，判据必须转红', () => {
  const setup = fsx.readFileSync(abs('student-frontend/src/subwindows/setup/Setup.vue'), 'utf8')
  const base = setupRestoreWiring(setup)
  assert.equal(base.hasEntry && base.rendersComponent && base.landing, true, '原文件必须全绿')

  // 变异 1：摘掉 mode 屏入口（点卡片不再选中恢复卡）
  const noEntry = setup.replace('@click="mode = \'restore\'"', '@click="void 0"')
  assert.notEqual(noEntry, setup, '变异必须命中源码')
  assert.equal(setupRestoreWiring(noEntry).hasEntry, false, '摘掉入口 → 判据必须红')

  // 变异 2：摘掉组件 restored → 落点的接线
  const noWire = setup.replace(' @restored="onRestoreRestored"', '')
  assert.notEqual(noWire, setup, '变异必须命中源码')
  assert.equal(setupRestoreWiring(noWire).rendersComponent, false, '摘掉落点接线 → 判据必须红')

  // 变异 3：落点发错通道（只补标记、不建主窗/关引导窗）
  const fnRe = /function onRestoreRestored\([\s\S]*?\n\}/
  const wrongChannel = setup.replace(fnRe, (m) => m.replace('SEND.SETUP_COMPLETE', 'SEND.RESTORE_MARK_CREATED'))
  assert.notEqual(wrongChannel, setup, '变异必须命中源码')
  assert.equal(setupRestoreWiring(wrongChannel).landing, false, '落点发错通道 → 判据必须红')
})
