// =========================================================================
// install-warmup-no-db.test.js —— 安装器预热不许建 index.db（否则跳过首启引导）
//
// 根因：inno 装完必跑 ClassNest.exe --warmup，后端就绪后走 warmupStep →
// dbManager.warmup() → ensureIndex() → 创建 index.db。主进程 looksLikeFirstRun()
// 以 index.db 是否存在判首启，于是新装机器首次真启动被判成"非首启"，跳过引导向导。
// 修法：warmup 分支设 CLASSNEST_INSTALL_WARMUP=1，后端 fork 继承后跳过建库/开库两步，
// 只保留纯内存的鉴权模块预热（文件/模块缓存预热目的不变）。
//
// 判据：①真跑抽出的 warmupStep（注入假 dbManager/环境），验 warmup 模式不建库、
//        正常模式建库；②静态核验 main.js 设标志、后端读标志、setup.iss 跑 --warmup、
//        首启判定仍看 index.db。
// =========================================================================
const test = require('node:test')
const { abs } = require('#testjs/paths')
const assert = require('node:assert/strict')
const fs = require('node:fs')

const { extractFunctionBody } = require('#testjs/units/_mechanism.cjs')
const APP = abs('student-backend/app.js')
const MAIN = abs('electron/main/main.js')
const ISS = abs('electron/inno/setup.iss')
const appSrc = fs.readFileSync(APP, 'utf8')

/** 抽出 warmupStep 的函数体，注入假依赖真跑（AST 抽，替代手动数花括号） */
function extractWarmupStep() {
  return extractFunctionBody(appSrc, 'warmupStep')
}

function runWarmupStep(env) {
  const calls = []
  const fakeDbManager = {
    warmup: () => calls.push('dbManager.warmup'),
    warmupMostRecent: () => calls.push('dbManager.warmupMostRecent'),
  }
  const fakeProcess = { env }
  // 抽出的是函数**体**，直接执行即可；注入 warmupAuth / _bootT0 等闭包依赖
  const fn = new Function('dbManager', 'process', 'Date', 'console', 'warmupAuth', '_bootT0', `
    ${extractWarmupStep()}
  `)
  fn(fakeDbManager, fakeProcess, Date, { log: () => {} }, () => {}, 0)
  return calls
}

test('真跑 warmupStep：安装预热不开账号库、正常启动照常预热', () => {
  const install = runWarmupStep({ CLASSNEST_INSTALL_WARMUP: '1' })
  assert.ok(!install.includes('dbManager.warmupMostRecent'), '安装预热绝不能开账号库')
  // 索引库已经前移到 listen 之前（见 openIndexBeforeListen），暖机里不该再开第二次：
  // 那一步是「必须成功」，放进本段的 try 里会让它的失败又被吞掉。
  assert.ok(!install.includes('dbManager.warmup'), '索引库不该在暖机里再开一次')

  const normal = runWarmupStep({})
  assert.deepEqual(normal, ['dbManager.warmupMostRecent'])
})

test('真跑 openIndexBeforeListen：三种情况的行为（这才是 #47 与失败可见性的接点）', () => {
  const calls = []
  const exits = []
  const errors = []
  const fakeDbManager = (impl) => ({ ensureIndex: impl })
  const fakeProcess = (env) => ({ env, exit: (code) => { exits.push(code) } })
  const fakeConsole = { error: (...a) => errors.push(a.join(' ')) }
  // stderr 走 fs.writeSync(2, ...)：pipe 上的 console 是异步写，紧接的 exit(1) 会丢日志，
  // 而这一行正是主进程判定 migration_failed 的唯一线索 —— 所以判据要盯真实的写入口。
  const fakeFs = { writeSync: (fd, text) => errors.push(String(text)) }
  const body = extractFunctionBody(appSrc, 'openIndexBeforeListen')
  const run = ({ env, dbm }) => {
    const fn = new Function('dbManager', 'process', 'console', 'fs', body)
    fn(dbm, fakeProcess(env), fakeConsole, fakeFs)
  }

  // ① 安装器预热：一次都不许开（否则建出 index.db → 首次真启动被当成非首启）
  run({ env: { CLASSNEST_INSTALL_WARMUP: '1' }, dbm: fakeDbManager(() => calls.push('ensureIndex')) })
  assert.deepEqual(calls, [], '安装预热不能创建 index.db')
  assert.deepEqual(exits, [], '安装预热不该退出')

  // ② 正常启动：开一次，不退出
  run({ env: {}, dbm: fakeDbManager(() => calls.push('ensureIndex')) })
  assert.deepEqual(calls, ['ensureIndex'])
  assert.deepEqual(exits, [])

  // ③ 打不开：必须先打 [fatal] 前缀（主进程只认它），再 exit(1) ——
  //    退出是关键：停在「界面正常、登录永远失败」比拒启更糟。
  run({
    env: {},
    dbm: fakeDbManager(() => { throw new Error('这个库的结构版本是 99，高于当前程序支持的 1。') }),
  })
  assert.deepEqual(exits, [1], '索引库失败必须退出，否则失败页没机会出现')
  assert.ok(errors.length === 1 && /^\[fatal\]\s*索引库/.test(errors[0]), `致命行前缀必须是 [fatal]：${errors[0]}`)
  assert.ok(errors[0].includes('高于当前程序支持'), '原始原因要带出去，否则失败页只剩一句通用文案')
})

test('--clear-cache 独立分支：排除 node-compile-cache、复用设置页白名单、不含后端预热', () => {
  const main = fs.readFileSync(MAIN, 'utf8')
  // 只取 --clear-cache 分支内部（到它的 app.quit 为止），避免误匹配 warmup 分支
  const start = main.indexOf("process.argv.includes('--clear-cache')")
  const branch = main.slice(start, main.indexOf('app.quit()', start))

  // 复用同一对函数：与设置页 PERF_CACHE_CLEAR 口径一致，不另起一套清单
  assert.match(branch, /require\('\.\/main\.disk-usage'\)/, '必须复用 disk-usage 模块')
  assert.match(branch, /cacheDirPaths\(app\.getPath\('userData'\)\)/, '清缓存清单来自 cacheDirPaths(userData)')
  assert.match(branch, /clearCacheDirs\(dirs\)/, '清理走 clearCacheDirs')
  // 主进程编译缓存早于本分支写好，不能清
  assert.match(branch, /path\.basename\(d\) !== 'node-compile-cache'/, '必须排除 node-compile-cache')
  // 职责单一：清缓存分支不 fork 后端（预热在 --warmup 分支做）
  assert.ok(!branch.includes('backend.startBackend()'), '清缓存分支不许 fork 后端')
  // best-effort：失败不能让安装器卡住
  assert.match(branch, /catch \(_\)/, '清理块要有 best-effort catch')
})

test('安装器两个独立任务：先清缓存后预热，各带自己的 StatusMsg', () => {
  const iss = fs.readFileSync(ISS, 'utf8')
  const clearAt = iss.indexOf('Parameters: "--clear-cache"')
  const warmAt = iss.indexOf('Parameters: "--warmup"')
  assert.ok(clearAt > -1 && warmAt > clearAt, `--clear-cache 必须排在 --warmup 之前（clear=${clearAt}, warm=${warmAt}）`)

  // 两条都是 runasoriginaluser + runhidden + waituntilterminated：
  // 前者防止拿管理员令牌、后者串行执行（清完才预热）且安装器会等它退出
  for (const at of [clearAt, warmAt]) {
    const line = iss.slice(at, iss.indexOf('\n', at))
    for (const flag of ['runasoriginaluser', 'runhidden', 'waituntilterminated']) {
      assert.ok(line.includes(flag), `任务行缺 flag ${flag}：${line}`)
    }
  }
  // 各自带进度文案（只钉关键词，文案措辞可自由调整）
  const clearLine = iss.slice(clearAt, iss.indexOf('\n', clearAt))
  const warmLine = iss.slice(warmAt, iss.indexOf('\n', warmAt))
  assert.match(clearLine, /StatusMsg: "[^"]*清理[^"]*"/, '清缓存任务要有 StatusMsg 且提到清理')
  assert.match(warmLine, /StatusMsg: "[^"]*预热[^"]*"/, '预热任务要有 StatusMsg 且提到预热')
})

test('静态接线：主进程设标志、后端读标志、安装器跑 warmup、首启仍看 index.db', () => {
  const main = fs.readFileSync(MAIN, 'utf8')
  assert.match(main, /process\.argv\.includes\('--warmup'\)/, '主进程要有 warmup 分支')
  assert.match(main, /process\.env\.CLASSNEST_INSTALL_WARMUP\s*=\s*'1'/, 'warmup 分支必须设标志')
  assert.match(main, /classifyStartupState/, '首启判定已迁到三分支纯函数')
  assert.match(main, /resolveDataDir\(\)/, '三分支判定按配置后的数据目录算')

  const iss = fs.readFileSync(ISS, 'utf8')
  assert.match(iss, /--warmup/, '安装器必须跑预热')

  const noComments = appSrc.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/[^\n]*/g, '')
  assert.match(noComments, /process\.env\.CLASSNEST_INSTALL_WARMUP === '1'/, '后端必须读标志')
  // 索引库在 listen 之前打开（openIndexBeforeListen），且被同一个标志挡住
  assert.match(
    noComments,
    /function openIndexBeforeListen\(\) \{\s*if \(process\.env\.CLASSNEST_INSTALL_WARMUP === '1'\) return;/,
    '建库必须在启动前置段里、且被安装预热标志挡住',
  )
  assert.match(noComments, /openIndexBeforeListen\(\);\s*startServer\(PORT\)/, '索引库必须排在 listen 之前')
  // 暖机里只剩账号库这一步需要标志挡住
  const guardCount = (noComments.match(/if \(!installWarmup\)/g) || []).length
  assert.equal(guardCount, 1, '暖机只该剩「开账号库」一步被标志挡住')
})
