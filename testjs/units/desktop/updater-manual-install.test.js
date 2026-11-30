// =========================================================================
// updater-manual-install.test.js —— 更新链不再静默执行未签名安装包
//
// 背景：V8 C-6（更新链信任根）未施工，安装包没有发布者签名。原实现下载完
// 直接 spawn exe + /SILENT 静默安装，完全绕过 Windows 的 UAC / SmartScreen。
// 新方案：主进程只做安装前复核，然后 shell.openPath 把安装包交给用户手动装；
// dev mock 场景绝不执行假包，只在文件管理器里定位。
//
// 判据：①纯函数真跑（源解析 / 安装动作选择）；②抽出真实 UPDATE_INSTALL
// handler 的 body 注入假依赖执行，验证两条路径与失败分支；③静态确认静默
// 安装线索清零。全部为执行判据，不是「文件读完」式假绿。
// =========================================================================
const test = require('node:test')
const { abs } = require('#testjs/paths')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const Module = require('node:module')
const { extractBlockByAnchor } = require('#testjs/units/_mechanism.cjs')

const UPDATER = abs('electron/main/main.updater.js')
const CODE = fs.readFileSync(UPDATER, 'utf8')

// 直接 require 会执行 updater 顶层的 app.getVersion()，这里只 mock electron 两个字段。
function loadUpdater() {
  const m = new Module(UPDATER, null)
  m.filename = UPDATER
  m.paths = Module._nodeModulePaths(path.dirname(UPDATER))
  const origLoad = Module._load
  Module._load = function (req) {
    if (req === 'electron') return { app: { getVersion: () => '0.1.0' }, shell: {} }
    return origLoad.apply(this, arguments)
  }
  try { m._compile(CODE, UPDATER) } finally { Module._load = origLoad }
  return m.exports
}

const updater = loadUpdater()

// ---------------- 纯函数：更新源解析 ----------------

test('resolveUpdateEndpoints：仅 dev + 回环 http 走 mock，打包环境恒 GitHub', () => {
  const mock = 'http://127.0.0.1:18499'
  const devResult = updater.resolveUpdateEndpoints({ CLASSNEST_UPDATE_MOCK_BASE: mock }, true)
  assert.equal(devResult.allowLocalMock, true)
  assert.equal(devResult.apiUrl, mock + '/releases/latest')

  const prodResult = updater.resolveUpdateEndpoints({ CLASSNEST_UPDATE_MOCK_BASE: mock }, false)
  assert.equal(prodResult.allowLocalMock, false, '打包环境不能靠环境变量换更新源')
  assert.match(prodResult.apiUrl, /^https:\/\/api\.github\.com\//)

  assert.equal(updater.resolveUpdateEndpoints({}, true).allowLocalMock, false)
  assert.equal(updater.resolveUpdateEndpoints({ CLASSNEST_UPDATE_MOCK_BASE: 'http://192.168.1.9:18499' }, true).allowLocalMock, false)
  assert.equal(updater.resolveUpdateEndpoints({ CLASSNEST_UPDATE_MOCK_BASE: 'https://evil.example' }, true).allowLocalMock, false)
})

test('resolveInstallAction：只有 dev + mock 才定位假包，打包环境永远打开', () => {
  assert.equal(updater.resolveInstallAction({ dev: true, allowLocalMock: true }), 'reveal')
  assert.equal(updater.resolveInstallAction({ dev: true, allowLocalMock: false }), 'open')
  assert.equal(updater.resolveInstallAction({ dev: false, allowLocalMock: true }), 'open', '即使误配 mock，打包环境也不能定位假包')
  assert.equal(updater.resolveInstallAction({ dev: false, allowLocalMock: false }), 'open')
})

// ---------------- 真跑安装 handler ----------------

function extractInstallBody(code) {
  const mark = 'IPC.on(CH.UPDATE_INSTALL, async () => {'
  // 锚点型提取：从 mark 起按 AST 无关的配平（会跳过字符串/注释里的括号）取到闭合处。
  // 锚点后第一个 `{` 就是 handler 体开头（参数里没有对象字面量）。
  const block = extractBlockByAnchor(code, mark, 'UPDATE_INSTALL handler')
  return block.slice(block.indexOf('{') + 1, -1)
}

const USER_DATA = path.join(path.sep, 'fake-userData')
const CACHE_DIR = path.join(USER_DATA, 'update-cache')
const INSTALLER = path.join(CACHE_DIR, 'ClassNest-Setup-99.0.0.exe')
const FILE_SIZE = 1024
const GOOD_DIGEST = 'a'.repeat(64)

async function runInstall({
  packaged = true,
  allowLocalMock = false,
  tampered = false,
  sizeMismatch = false,
  openError = '',
} = {}) {
  const body = extractInstallBody(CODE)
  const states = []
  const calls = []
  const deps = {
    app: { getPath: () => USER_DATA },
    fs: {
      existsSync: () => true,
      statSync: () => ({ size: sizeMismatch ? FILE_SIZE + 1 : FILE_SIZE }),
      rmSync: () => calls.push('rm'),
    },
    path,
    sha256File: async () => (tampered ? 'b'.repeat(64) : GOOD_DIGEST),
    setUpdateState: (patch) => states.push(patch),
    resolveUpdateEndpoints: () => ({ allowLocalMock }),
    resolveInstallAction: updater.resolveInstallAction,
    shell: {
      openPath: async () => { calls.push('openPath'); return openError },
      showItemInFolder: () => { calls.push('showItemInFolder') },
    },
    isPackaged: packaged,
    state: { path: INSTALLER, digest: GOOD_DIGEST, size: FILE_SIZE },
  }
  const AsyncFunction = Object.getPrototypeOf(async function () {}).constructor
  const fn = new AsyncFunction('deps', `
    const { app, fs, path, sha256File, setUpdateState, resolveUpdateEndpoints,
      resolveInstallAction, shell, isPackaged, state } = deps
    let installBusy = false
    let downloadedInstallerPath = state.path
    let downloadedInstallerDigest = state.digest
    let downloadedInstallerSize = state.size
    ${body}
  `)
  await fn(deps)
  return { states, calls, last: states[states.length - 1] || {} }
}

test('打包环境：复核通过后 openPath 打开安装包，不执行、不退出、状态 opened', async () => {
  const r = await runInstall({ packaged: true })
  assert.deepEqual(r.calls, ['openPath'], '必须交给 Windows 安装向导，且不能静默执行')
  assert.equal(r.last.status, 'opened')
  assert.equal(r.last.error, null)
})

test('dev mock：只定位假包，绝不 openPath / 执行', async () => {
  const r = await runInstall({ packaged: false, allowLocalMock: true })
  assert.deepEqual(r.calls, ['showItemInFolder'], '假 exe 绝不能被 openPath 执行')
  assert.equal(r.last.status, 'opened')
})

test('包被替换：清掉可疑文件、报错，绝不打开', async () => {
  const r = await runInstall({ tampered: true })
  assert.deepEqual(r.calls, ['rm'])
  assert.equal(r.last.status, 'error')
  assert.match(r.last.error, /文件已改变/)
})

test('大小不符：报错，绝不打开', async () => {
  const r = await runInstall({ sizeMismatch: true })
  assert.deepEqual(r.calls, ['rm'])
  assert.match(r.last.error, /大小不符/)
})

test('openPath 失败：报错但应用不退出，用户仍留在界面里', async () => {
  const r = await runInstall({ openError: 'no app associated' })
  assert.deepEqual(r.calls, ['openPath'])
  assert.equal(r.last.status, 'error')
  assert.match(r.last.error, /打开安装包失败/)
  // V10-E02-02：安装包绝对路径不能广播给渲染层，避免泄漏本机用户名/目录结构。
  // @pin electron/main/main.updater.js#UPDATE_INSTALL
  assert.doesNotMatch(r.last.error, /fake-userData|update-cache|ClassNest-Setup/,
    '错误文案里不能拼安装包绝对路径')
})

test('静态：静默安装线索清零（child_process / SILENT / app.quit / stopBackend）', () => {
  // 只查代码行：注释里保留「历史漏洞为什么危险」的说明是必要的，不算回退。
  const codeLines = CODE.split('\n').filter((line) => !line.trimStart().startsWith('//'))
  for (const dead of ['child_process', '/SILENT', '/CLOSEAPPLICATIONS', 'app.quit(', 'stopBackend']) {
    // @pin electron/main/main.updater.js#UPDATE_INSTALL
    assert.ok(!codeLines.some((line) => line.includes(dead)), `不应再出现静默安装线索：${dead}`)
  }
  // @pin electron/main/main.updater.js#UPDATE_INSTALL
  assert.match(CODE, /shell\.openPath\(resolved\)/)
  // @pin electron/main/main.updater.js#UPDATE_INSTALL
  assert.match(CODE, /shell\.showItemInFolder\(resolved\)/)
})

test('V10-E02-02：friendlyUpdateError 兜底不外抛本地路径 / errno（真跑）', () => {
  const quiet = console.log
  console.log = () => {}
  try {
    // 已知网络/404 文案照常映射
    assert.equal(updater.friendlyUpdateError(new Error('fetch failed')), '网络连接失败，请检查网络后重试')
    assert.equal(updater.friendlyUpdateError(new Error('HTTP 404 not found')), '未找到可用更新（仓库中暂无发布版本）')
    // 友好文案（不含路径）原样显示
    assert.equal(updater.friendlyUpdateError(new Error('更新包文件名非法')), '更新包文件名非法')
    // 兜底路径 / errno 必须脱敏
    for (const msg of [
      "ENOENT: no such file or directory, open 'C:\\Users\\someone\\AppData\\Roaming\\ClassNest\\update-cache\\x.exe'",
      'EPERM: operation not permitted, unlink /home/someone/.config/classnest/update-cache/a.exe',
      '解压失败：/Users/someone/update-cache/bad.zip',
    ]) {
      const out = updater.friendlyUpdateError(new Error(msg))
      assert.equal(out, '更新失败，请稍后重试', `路径/errno 不得外抛：${msg}`)
      assert.doesNotMatch(out, /Users|home|update-cache|ENOENT|EPERM|[A-Za-z]:\\/)
    }
  } finally {
    console.log = quiet
  }
  // 变异反证：用脱敏文案替换成裸 err.message，真跑后路径就会外抛 → 判据必须红
  const broken = CODE.replace("return '更新失败，请稍后重试'", 'return msg')
  assert.notEqual(broken, CODE, '变异锚点必须命中兜底脱敏分支')
  const quiet2 = console.log
  console.log = () => {}
  let leaked
  try {
    // 用变异后的源码重新加载模块，验证真跑时路径确实外抛
    const badMod = new Module(UPDATER, null)
    badMod.filename = UPDATER
    badMod.paths = Module._nodeModulePaths(path.dirname(UPDATER))
    const origLoad = Module._load
    Module._load = function (req) {
      if (req === 'electron') return { app: { getVersion: () => '0.1.0' }, shell: {} }
      return origLoad.apply(this, arguments)
    }
    try { badMod._compile(broken, UPDATER) } finally { Module._load = origLoad }
    leaked = badMod.exports.friendlyUpdateError(new Error('ENOENT: /home/someone/update-cache/x.exe'))
  } finally {
    console.log = quiet2
  }
  assert.match(leaked, /home|update-cache|ENOENT/, '变异后路径原样外抛，判据要能抓到')
})

test('V10-E02-02：校验失败 catch 文案固定，原始异常只进日志', () => {
  // @pin electron/main/main.updater.js#UPDATE_INSTALL
  assert.match(CODE, /console\.error\('\[updater\] 安装包校验失败：', err\)/, '原始异常要进主进程日志')
  const fixed = "setUpdateState({ status: 'error', error: '安装包校验失败，请重新下载' })"
  // @pin electron/main/main.updater.js#UPDATE_INSTALL
  assert.ok(CODE.includes(fixed), '对外文案必须固定，不能拼 err.message')
  // @pin electron/main/main.updater.js#UPDATE_INSTALL
  assert.doesNotMatch(CODE, /'安装包校验失败：' \+ \(err/, '原生异常不能再拼进广播文案')
})

// ---------------- V9-E02-01：信任清单 URL 跟随默认分支（HEAD 优先，main 回退） ----------------

test('信任清单 URL：HEAD 优先 + main 回退，mock 源不回退到 GitHub', () => {
  const head = 'https://raw.githubusercontent.com/onion383/classnest/HEAD/release-trust.json'
  const main = 'https://raw.githubusercontent.com/onion383/classnest/main/release-trust.json'
  assert.deepEqual(updater.GITHUB_TRUST_URLS, [head, main], 'HEAD 必须在 main 前面')
  const prod = updater.resolveUpdateEndpoints({}, false)
  // @pin electron/main/main.updater.js#resolveUpdateEndpoints
  assert.equal(prod.trustUrl, head, '默认 trustUrl 必须指向 HEAD（跟随默认分支）')
  assert.deepEqual(prod.trustUrls, [head, main])
  const mock = updater.resolveUpdateEndpoints({ CLASSNEST_UPDATE_MOCK_BASE: 'http://127.0.0.1:18499' }, true)
  assert.deepEqual(mock.trustUrls, ['http://127.0.0.1:18499/release-trust.json'],
    'mock 源只有一个候选，不能回退到 GitHub')
})

test('fetchTrustDigest 真跑：HEAD 命中即返回，不再请求 main', async () => {
  const digest = 'sha256:' + 'a'.repeat(64)
  const seen = []
  const origFetch = globalThis.fetch
  globalThis.fetch = async (url) => {
    seen.push(url)
    return { ok: true, text: async () => JSON.stringify({ schema: 1, entries: { '1.2.3': digest } }) }
  }
  try {
    const got = await updater.fetchTrustDigest({ trustUrl: 'head', trustUrls: ['head', 'main'] }, '1.2.3')
    assert.equal(got, digest)
    assert.deepEqual(seen, ['head'], 'HEAD 成功就不该再打 main —— 省一次请求，也避免多一个出错面')
  } finally {
    globalThis.fetch = origFetch
  }
})

test('fetchTrustDigest 真跑：HEAD 404 回退 main；全失败降级 null', async () => {
  const digest = 'sha256:' + 'b'.repeat(64)
  const seen = []
  const origFetch = globalThis.fetch
  globalThis.fetch = async (url) => {
    seen.push(url)
    if (url === 'head') return { ok: false }
    if (url === 'main') return { ok: true, text: async () => JSON.stringify({ schema: 1, entries: { 'v1.2.3': digest } }) }
    throw new Error('network down')
  }
  try {
    // 主分支改名后 HEAD 是唯一有效地址：404 回退必须真拿到清单，不能静默降级 asset-only
    assert.equal(await updater.fetchTrustDigest({ trustUrls: ['head', 'main'] }, '1.2.3'), digest)
    assert.deepEqual(seen, ['head', 'main'])
    seen.length = 0
    assert.equal(await updater.fetchTrustDigest({ trustUrls: ['head', 'main'] }, '1.2.3'), digest)
    assert.deepEqual(seen, ['head', 'main'])
    // 两个都失败 → null，上层降级 asset-only 并提示（不挡检查流程）
    assert.equal(await updater.fetchTrustDigest({ trustUrls: ['dead1', 'dead2'] }, '1.2.3'), null)
  } finally {
    globalThis.fetch = origFetch
  }
})

test('[变异反证] 真编译写死 main 的 updater：默认 URL 回退，判据必须红', () => {
  const { loadMutated } = require('#testjs/units/_mechanism.cjs')
  const REL = 'electron/main/main.updater.js'
  // @pin electron/main/main.updater.js#resolveUpdateEndpoints
  assert.ok(CODE.includes('HEAD/${TRUST_FILE}'), '变异锚点变了，同步改测试')
  // 顶层会调 app.getVersion()，loadMutated 不走 loadUpdater 的 electron stub，这里手动补。
  const Module = require('node:module')
  const origLoad = Module._load
  Module._load = function (req) {
    if (req === 'electron') return { app: { getVersion: () => '0.1.0' }, shell: {} }
    return origLoad.apply(this, arguments)
  }
  let mut
  try {
    mut = loadMutated(REL, (s) => s.replace('HEAD/${TRUST_FILE}', 'main/${TRUST_FILE}'))
  } finally {
    Module._load = origLoad
  }
  assert.equal(mut.GITHUB_TRUST_URLS[0], mut.GITHUB_TRUST_URLS[1],
    '变异后两个候选都是 main —— 默认分支改名就又静默降级了，判据要抓到')
  assert.notEqual(updater.GITHUB_TRUST_URLS[0], updater.GITHUB_TRUST_URLS[1])
})
