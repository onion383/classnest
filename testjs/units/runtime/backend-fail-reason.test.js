// =========================================================================
// backend-fail-reason.test.js —— 启动失败页的「原因」链路
//
// 事故（2026-12-04）：后端起不来时占位页只有一句「后台启动失败」，真正的原因
// （spawn ENOENT / EADDRINUSE / SQLite 锁）只写在 backend.log 里。用户报「打不开」，
// 只能让他去 %APPDATA% 翻日志。
//
// 修法分两段，测试也分两段：
//   A. 主进程 electron/main/main.backend-fail.js —— 把杂乱错误归一成白名单 kind + 单行脱敏 message
//   B. 渲染层 utils/backendFail.js —— kind → 标题/建议/详情/可复制文本
//   C. 接线守卫：失败广播与失败查询真的带上了 reason（改回单参数就红）
//
// 变异反证：
//   · 去掉脱敏 → 「用户目录被替换」用例变红；
//   · 去掉单行化 → 「栈不进页面」用例变红；
//   · 删掉某个 kind 的文案 → 「kind 集合不漂移」用例变红。
// =========================================================================
const fs = require('node:fs')
const path = require('node:path')
const { pathToFileURL } = require('node:url')
const { abs } = require('#testjs/paths')
const test = require('node:test')
const assert = require('node:assert/strict')

const {
  KNOWN_KINDS,
  MAX_MESSAGE_CHARS,
  sanitizeBackendFailMessage,
  classifyBackendFailMessage,
  classifyFatalBackendOutput,
  normalizeBackendFail,
} = require(abs('electron/main/main.backend-fail'))

const FE = abs('student-frontend/src')

// ---------- A. 主进程：文本 → kind ----------

test('ENOENT 归为「文件缺失」', () => {
  const r = normalizeBackendFail({ message: 'spawn D:\\app\\electron.exe ENOENT' })
  assert.equal(r.kind, 'spawn_missing')
})

test('EADDRINUSE 归为「端口被占用」', () => {
  assert.equal(classifyBackendFailMessage('listen EADDRINUSE: address already in use 127.0.0.1:38120'), 'port_in_use')
})

test('SQLite 锁 / EBUSY 归为「文件被占用」', () => {
  assert.equal(classifyBackendFailMessage('SqliteError: database is locked'), 'file_locked')
  assert.equal(classifyBackendFailMessage('rename failed, EBUSY'), 'file_locked')
})

test('ENOSPC 归为「磁盘满」', () => {
  assert.equal(classifyBackendFailMessage('write failed: ENOSPC: no space left on device'), 'disk_full')
})

test('主密钥解不开/缺失归为 master_key_unavailable，不落到 unknown', () => {
  // 换 Windows 用户 / 重置系统 / 网盘没同步完 / 手滑删了 key —— 重试后端永远解不开，
  // 必须给专门 kind，失败页才能告诉用户「数据没删、别再动 core 里的文件」。
  for (const msg of [
    '数据库主密钥无法确认：已保留原密钥文件，请用备份恢复后重试',
    '检测到已有数据库但主密钥缺失：请恢复 db-master.key 后再启动',
    '数据库主密钥解密失败，已保留原密文',
    'DbMasterKeyUnavailableError: xxx',
  ]) {
    assert.equal(classifyBackendFailMessage(msg), 'master_key_unavailable', msg)
    assert.equal(normalizeBackendFail({ message: msg }).kind, 'master_key_unavailable', msg)
  }
})

test('主密钥规则不抢 ENOENT：程序文件缺失仍是 spawn_missing', () => {
  // TEXT_RULES 顺序守卫：新规则插在最前，但不能把「主密钥文件 ENOENT」以外的普通 ENOENT 吞掉
  assert.equal(classifyBackendFailMessage('spawn electron.exe ENOENT'), 'spawn_missing')
  assert.equal(classifyBackendFailMessage('listen EADDRINUSE 127.0.0.1:38120'), 'port_in_use')
})

test('调用点已知语义的 code 直接采信，不被文本覆盖', () => {
  assert.equal(normalizeBackendFail({ code: 'startup_timeout', message: '' }).kind, 'startup_timeout')
  assert.equal(normalizeBackendFail({ code: 'crash_loop', message: '连续崩溃 10 次' }).kind, 'crash_loop')
  assert.equal(normalizeBackendFail({ code: 'backend_exit', message: '进程退出，码 1' }).kind, 'backend_exit')
})

test('未知文本回落 unknown，不抛', () => {
  assert.equal(classifyBackendFailMessage('something odd happened'), 'unknown')
  assert.equal(classifyBackendFailMessage(''), 'unknown')
  assert.equal(normalizeBackendFail(null), null)
  assert.equal(normalizeBackendFail('ENOENT'), null, '非对象入参一律当没有，避免把字符串当原因传下去')
})

test('栈与换行不进失败页（只留第一行）', () => {
  const raw = 'Error: connect failed\n    at Socket.<anonymous> (D:\\app\\server.js:10:3)\n    at process.tick'
  const msg = sanitizeBackendFailMessage(raw)
  assert.equal(msg, 'Error: connect failed')
  assert.ok(!msg.includes('at Socket'), '栈帧不能出现在页面/复制文本里')
  assert.ok(!msg.includes('\n'))
})

test('同一行里的栈帧也要剥掉', () => {
  const msg = sanitizeBackendFailMessage('boom    at foo (bar.js:1:2)')
  assert.equal(msg, 'boom')
})

test('用户目录脱敏：Windows 与 POSIX 家目录都不带用户名', () => {
  const win = sanitizeBackendFailMessage('cannot open C:\\Users\\张三\\AppData\\Roaming\\classnest\\data\\app.db')
  assert.ok(win.includes('%USERPROFILE%'), 'Windows 用户目录要替换成 %USERPROFILE%')
  assert.ok(!win.includes('张三'), '用户名不能进页面，也不能进复制文本')
  const posix = sanitizeBackendFailMessage('cannot open /home/alice/.config/classnest/app.db')
  assert.ok(!posix.includes('alice'))
})

test('超长 message 截断到上限，不把整段 SQL 糊到页面上', () => {
  const msg = sanitizeBackendFailMessage('x'.repeat(MAX_MESSAGE_CHARS + 50))
  assert.equal(msg.length, MAX_MESSAGE_CHARS)
  assert.ok(msg.endsWith('…'))
})

test('归一化结果只含白名单字段（不把 err 对象整个带出去）', () => {
  const r = normalizeBackendFail({ code: 'spawn_missing', message: 'ENOENT', at: '2026-12-04T05:00:00.000Z', stack: 'SECRET' })
  assert.deepEqual(Object.keys(r).sort(), ['at', 'kind', 'message'])
  assert.ok(!JSON.stringify(r).includes('SECRET'))
})

// ---------- A3. V12.1-43：后端 stderr 致命输出回喂分类 ----------

test('V12.1-43 后端自身主密钥缺失的 stderr 文本归为密钥失效', () => {
  for (const msg of [
    'Error: 未配置主密钥 DB_MASTER_KEY（请设置环境变量或 student-backend/.env）',
    '主密钥缺失，无法启动',
    'DB_MASTER_KEY not configured',
  ]) {
    assert.equal(classifyFatalBackendOutput(msg), 'master_key_unavailable', msg)
    assert.equal(normalizeBackendFail({ code: classifyFatalBackendOutput(msg), message: msg }).kind, 'master_key_unavailable')
  }
})

test('V12.1-43 普通 stderr 不误报：提到 db-master.key 的常规日志仍不归密钥失效', () => {
  for (const msg of [
    '[info] 已加载 db-master.key',
    'watching core\\db-master.key for changes',
    'server started on 127.0.0.1',
  ]) {
    assert.equal(classifyFatalBackendOutput(msg), null, msg)
  }
})

test('V12.1-43 结果态可被真因覆盖：backend_exit 不挡主密钥真因', () => {
  const src = fs.readFileSync(abs('electron/main/main.backend.js'), 'utf8').replace(/\r\n/g, '\n')
  // @pin electron/main/main.backend.js#noteBackendFail
  assert.match(src, /lastBackendFailReason\.kind !== 'backend_exit'/, 'backend_exit 只是结果，必须允许真因覆盖')
  // 变异反证：恢复成「任何非 unknown 都不覆盖」→ backend_exit 会挡住后到的主密钥真因
  const broken = src.replace("if (lastBackendFailReason.kind !== 'backend_exit' || next.kind === 'unknown') return", 'return')
  assert.notEqual(broken, src, '覆盖逻辑变异锚点没命中')
  assert.throws(() => assert.match(broken, /lastBackendFailReason\.kind !== 'backend_exit'/), /backend_exit/)
})

test('V12.1-43 变异反证：摘掉 stderr 回喂接线 → 判据必须红', () => {
  const src = fs.readFileSync(abs('electron/main/main.backend.js'), 'utf8').replace(/\r\n/g, '\n')
  const check = (s) => {
    assert.match(s, /classifyFatalBackendOutput\(fatalErrBuffer\)/, 'onErrData 必须把 stderr 致命文本回喂分类')
    assert.match(s, /if \(fatalKind\) noteBackendFail\(fatalKind,/, '命中致命 kind 必须登记原因')
    assert.match(s, /fatalErrBuffer = fatalErrBuffer\.slice\(-4096\)/, 'stderr 必须滚动缓冲防分片')
  }
  check(src)
  // 摘掉回喂：把分类调用换成常量 null（等价于「stderr 不再参与判定」）
  const broken = src.replace(
    'const fatalKind = classifyFatalBackendOutput(fatalErrBuffer)',
    'const fatalKind = null',
  )
  assert.notEqual(broken, src, '变异锚点没命中')
  assert.throws(() => check(broken), /回喂分类/)
})

// ---------- A4. 迁移失败（0.1.0 接线引入的新失败点）----------

test('索引库在 listen 前失败的 stderr：只用来确认「是迁移失败」，类别交给文本细分', () => {
  // app.js 的启动前置段：索引库打不开就 console.error('[fatal] 索引库打开或升级失败：…') 后 exit(1)。
  // 这是**唯一**能把「启动即失败」带出子进程的线索（错误发生在 listen 之前，主进程 fork catch 拿不到）。
  // 但「是迁移失败」不等于「是哪一类」——同一个 [fatal] 头后面既可能是库太新也可能是缺表，
  // 一律返回 migration_failed 会把这三类又合并成一句用户看不懂的话（2026-12-11 实机事故）。
  assert.equal(
    classifyFatalBackendOutput('[fatal] 索引库打开或升级失败： 这个库的结构版本是 99，高于当前程序支持的 1。'),
    'db_too_new')
  assert.equal(
    classifyFatalBackendOutput('[fatal] 索引库升级失败： 库结构与声明不一致（2 处）'),
    'migration_schema_mismatch')
  assert.equal(
    classifyFatalBackendOutput('[fatal] 索引库升级失败： 迁移账本与代码不一致'),
    'migration_failed', '细分不了时落大类，不能落 unknown')
})

test('班级库预热失败（[migrate] 日志）不能被判成启动失败', () => {
  // 判据守的是「范围」不是「措辞」：某个班打不开时应用还能用别的班，
  // 把它判成启动失败会让失败页盖住一个本来可用的程序。
  for (const msg of [
    '[migrate] 2f8a1c 升级失败： database is locked',
    '[migrate] 2f8a1c 结构校验通过（v1）',
  ]) {
    assert.equal(classifyFatalBackendOutput(msg), null, msg)
  }
})

test('迁移失败按「用户该做什么」分三类，不再一律一句「数据升级未完成」', () => {
  // ① 库比程序新：装回最新版就能开，重试和恢复备份都是白做
  assert.equal(
    classifyBackendFailMessage('这个库的结构版本是 99，高于当前程序支持的 1。'),
    'db_too_new')
  // ② 结构对不上：程序自己补不齐，只能从备份恢复
  assert.equal(
    classifyBackendFailMessage('库结构与声明不一致（2 处）：\n- 表 students：自愈后仍然缺失'),
    'migration_schema_mismatch')
  // ③ 其余（账本漂移 / 步骤执行失败 / 声明做不了）落兜底
  for (const msg of [
    '迁移账本与代码不一致：\n- v1：指纹不匹配',
    '迁移 1 的结构声明无法自动执行（students：没有列定义）',
    '迁移执行失败：disk I/O error',
  ]) {
    assert.equal(classifyBackendFailMessage(msg), 'migration_failed', msg)
  }
})

test('调用点只报「迁移失败」时，message 仍能把 kind 细到具体类别', () => {
  // 索引库致命行的 code 只有 MIGRATION_FAILED 这一种；它就是「大类」，
  // 不能因为它有值就挡掉 message 里的细分（这正是上次「都是同一句话」的成因之一）。
  assert.equal(
    normalizeBackendFail({ code: 'migration_failed', message: '这个库的结构版本是 2，高于当前程序支持的 1。' }).kind,
    'db_too_new')
  assert.equal(
    normalizeBackendFail({ code: 'MIGRATION_FAILED', message: '库结构与声明不一致（1 处）' }).kind,
    'migration_schema_mismatch')
  assert.equal(
    normalizeBackendFail({ code: 'migration_failed', message: 'migration exploded' }).kind,
    'migration_failed', '细分不出来时必须留在 migration_failed，不能降成 unknown 或兜底页')
})

test('三类迁移失败的文案各不相同，各自只给这一类成立的动作', async () => {
  const { describeBackendFail } = await loadFrontend()
  const tooNew = describeBackendFail({ kind: 'db_too_new' })
  const mismatch = describeBackendFail({ kind: 'migration_schema_mismatch' })
  const generic = describeBackendFail({ kind: 'migration_failed' })
  assert.notEqual(tooNew.title, generic.title, '库太新还显示「数据升级未完成」= 没区分')
  assert.notEqual(mismatch.title, generic.title, '结构不符还显示「数据升级未完成」= 没区分')
  // 库太新的时候提「备份恢复」是误导：备份本身就是「旧程序打不开的新库」
  assert.ok(!/备份/.test(tooNew.hint), '库太新时让用户恢复备份 = 把问题原样搬回来')
  assert.ok(/最新版本/.test(tooNew.hint), '库太新只有一条出路：装回新版')
  assert.ok(/备份/.test(mismatch.hint), '结构不符时备份是唯一出路')
})

test('变异反证：摘掉两条细分规则 → 两类都回落兜底（判据必须红）', () => {
  const src = fs.readFileSync(abs('electron/main/main.backend-fail.js'), 'utf8').replace(/\r\n/g, '\n')
  // 把细分规则的 kind 改成兜底 kind，等价于「没拆」——两条断言必须失败
  const broken = src
    .replace("{ kind: 'db_too_new', re:", "{ kind: 'migration_failed', re:")
    .replace("{ kind: 'migration_schema_mismatch', re:", "{ kind: 'migration_failed', re:")
  assert.notEqual(broken, src, '变异锚点没命中')
  const box = { exports: {} }
  new Function('module', 'exports', 'require', broken)(box, box.exports, require)
  assert.equal(box.exports.classifyBackendFailMessage('这个库的结构版本是 99，高于当前程序支持的 1。'), 'migration_failed')
  assert.equal(box.exports.classifyBackendFailMessage('库结构与声明不一致（1 处）：自愈后仍然缺失'), 'migration_failed')
})

test('迁移失败规则排在锁/磁盘之后：真因是「另一个窗口占着库」时给出可执行的建议', () => {
  // 升级途中撞上占用时，message 里会同时有「迁移执行失败」和 database is locked。
  // 顺序反了就会让用户去「检查程序版本」，而他真正该做的是关掉那个窗口。
  assert.equal(classifyBackendFailMessage('迁移执行失败：database is locked'), 'file_locked')
  assert.equal(classifyBackendFailMessage('迁移执行失败：ENOSPC: no space left on device'), 'disk_full')
})

test('stderr 致命 kind 都有专用一行原因，不漏到「致命错误」泛化句', () => {
  // 细分 kind 之后，FatalKindMessages 少登记一个就会落到调用点的兜底文案，
  // 失败页的「错误」行又变成看不出所以然 —— 拆 kind 的意义就没了。
  const src = fs.readFileSync(abs('electron/main/main.backend.js'), 'utf8').replace(/\r\n/g, '\n')
  const start = src.indexOf('const FatalKindMessages = {')
  const end = src.indexOf('}', start)
  assert.ok(start > 0 && end > start, '找不到 FatalKindMessages 定义')
  const block = src.slice(start, end)
  for (const kind of ['master_key_unavailable', 'db_too_new', 'migration_schema_mismatch', 'migration_failed']) {
    assert.match(block, new RegExp(`\\b${kind}:`), `FatalKindMessages 缺 ${kind}：会落到「致命错误」泛化句`)
  }
})

test('迁移失败文案不承诺「恢复词」（恢复词同样要先打开库，救不了）', async () => {
  const { describeBackendFail } = await loadFrontend()
  const v = describeBackendFail({ kind: 'migration_failed' })
  assert.ok(!/恢复词|恢复密钥|12\s*个词/.test(v.hint), '升级失败时恢复词走不通，不能把它写成出路')
  assert.ok(/最新版本/.test(v.hint), '装过旧版是最常见原因，必须给出')
  assert.ok(/备份/.test(v.hint), '库损坏时备份是唯一出路，必须给出')
})

// ---------- B. 渲染层：kind → 文案 ----------

let fe = null
async function loadFrontend() {
  if (!fe) fe = await import(pathToFileURL(path.join(FE, 'utils/backendFail.js')).href)
  return fe
}

test('每个 kind 都有标题和建议，且不出现「后台进程」这类实现词', async () => {
  const { describeBackendFail } = await loadFrontend()
  for (const kind of KNOWN_KINDS) {
    const v = describeBackendFail({ kind, message: '', at: '2026-12-04T05:00:00.000Z' })
    assert.ok(v.title && v.title.length >= 4, `${kind} 缺标题`)
    assert.ok(v.hint && v.hint.length >= 6, `${kind} 缺建议`)
    for (const banned of ['后台', 'backend', 'undefined', 'null']) {
      assert.ok(!v.title.includes(banned), `${kind} 标题出现实现词 ${banned}`)
      assert.ok(!v.hint.includes(banned), `${kind} 建议出现实现词 ${banned}`)
    }
  }
})

test('kind 集合不漂移：主进程新增 kind 必须同时补文案', async () => {
  const { describeBackendFail } = await loadFrontend()
  for (const kind of KNOWN_KINDS) {
    if (kind === 'unknown') continue
    const v = describeBackendFail({ kind })
    assert.notEqual(v.title, '本地服务没能启动', `kind「${kind}」没有专属文案，落到了兜底`)
  }
})

test('未知 / 空原因回落兜底文案，页面不空白', async () => {
  const { describeBackendFail } = await loadFrontend()
  for (const reason of [null, undefined, {}, { kind: 'not_a_kind' }]) {
    const v = describeBackendFail(reason)
    assert.equal(v.kind, 'unknown')
    assert.equal(v.title, '本地服务没能启动')
    assert.ok(v.hint.includes('重启后端'))
  }
})

test('详情包含时间/类型，日志路径存在时一并带上', async () => {
  const { describeBackendFail } = await loadFrontend()
  const v = describeBackendFail({
    kind: 'port_in_use',
    message: 'listen EADDRINUSE 127.0.0.1:38120',
    at: '2026-12-04T05:00:00.000Z',
    logPath: 'C:\\Users\\x\\AppData\\Roaming\\classnest\\data\\logs\\backend.log',
  })
  const map = Object.fromEntries(v.detail)
  assert.equal(map['类型'], '端口被占用')
  assert.match(map['时间'], /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/)
  assert.equal(map['错误'], 'listen EADDRINUSE 127.0.0.1:38120')
  assert.ok(map['日志'].endsWith('backend.log'))
  assert.ok(v.copyText.includes('backend.log'), '复制文本要带日志路径，用户直接贴给开发者')
  assert.ok(v.copyText.includes('端口被占用'))
})

test('没有日志路径时不产生空行残留（详情只放有值的项）', async () => {
  const { describeBackendFail } = await loadFrontend()
  const v = describeBackendFail({ kind: 'startup_timeout' })
  assert.deepEqual(v.detail.map((d) => d[0]), ['类型'], '无时间/错误/日志时详情只留类型')
})

// ---------- C. 接线守卫：reason 真的走通了 ----------

test('失败广播与失败查询都带上 reason', () => {
  const backend = fs.readFileSync(abs('electron/main/main.backend.js'), 'utf8').replace(/\r\n/g, '\n')
  assert.match(backend, /broadcast\(\{ type: 'backend-failed', failed, reason \}\)/, '广播必须带 reason')
  assert.match(backend, /CH\.BACKEND_FAILURE, \(\) => \(\{ failed: backendFailed, reason:/, '失败查询要返回 { failed, reason }')
  assert.match(backend, /noteBackendFail\('startup_timeout'/, '看门狗超时要登记原因')
  assert.match(backend, /noteBackendFail\('crash_loop'/, '连续崩溃要登记原因')
  assert.match(backend, /Channel closed/, 'Channel closed 是副作用，必须有过滤')
  // fork 失败 catch 必须登记原因，否则主密钥错误会静默落到 unknown（「重启后端」死路）
  const atFork = backend.indexOf('await compileBackendProcess()')
  assert.ok(atFork > 0, '定位 fork 调用失败')
  const afterFork = backend.slice(atFork, atFork + 400)
  assert.ok(/noteBackendFail\(String\(err\?\.name \|\| ''\)/.test(afterFork), 'fork 失败 catch 必须传异常类名作主判据（V12.1-42）')
})

// ---------- A2. V12.1-42：专用异常类优先 + 文本规则排除 OS 码 ----------

test('V12.1-42 专用异常类是主判据：不靠 message 文本也能归 master_key_unavailable', () => {
  // message 完全不含密钥字样：只有异常类名能定 kind，文本兜底做不到
  const r = normalizeBackendFail({ code: 'DbMasterKeyUnavailableError', message: 'startup aborted' })
  assert.equal(r.kind, 'master_key_unavailable', '异常类名应直接决定 kind')
  assert.equal(normalizeBackendFail({ code: 'ERR_MASTER_KEY_UNAVAILABLE', message: '' }).kind, 'master_key_unavailable')
})

test('V12.1-42 占用/权限错误即使带 db-master.key 路径也不误判成密钥失效', () => {
  for (const msg of [
    'open C:\\data\\core\\db-master.key: EBUSY',
    'EACCES: permission denied, open db-master.key',
    'EPERM: operation not permitted, rename db-master.key',
    'listen EADDRINUSE while reading db-master.key',
  ]) {
    assert.notEqual(classifyBackendFailMessage(msg), 'master_key_unavailable', msg + ' 真因是 OS 错误')
  }
  assert.equal(classifyBackendFailMessage('open db-master.key: EBUSY'), 'file_locked')
  assert.equal(classifyBackendFailMessage('EADDRINUSE db-master.key'), 'port_in_use')
})

test('V12.1-42 变异反证：摘掉专用 code 映射 / 摘掉 skipWhen → 两处判据必须红', () => {
  const src = fs.readFileSync(abs('electron/main/main.backend-fail.js'), 'utf8').replace(/\r\n/g, '\n')

  // ① 摘掉 CODE_KIND_MAP：专用异常类退回文本分类（本用例 message 无密钥字样 → unknown）
  const noMap = src.replace('const codeKind = KNOWN_KINDS.has(rawCode) ? rawCode : CODE_KIND_MAP[rawCode]', 'const codeKind = KNOWN_KINDS.has(rawCode) ? rawCode : undefined')
  assert.notEqual(noMap, src, 'code 映射变异锚点没命中')
  const box = { exports: {} }
  new Function('module', 'exports', 'require', noMap)(box, box.exports, require)
  assert.equal(box.exports.normalizeBackendFail({ code: 'DbMasterKeyUnavailableError', message: 'startup aborted' }).kind, 'unknown', '摘掉映射后判据必须红')

  // ② 摘掉 skipWhen：带 EBUSY 的 db-master.key 被误判成密钥失效
  const noSkip = src.replace(/if \(rule\.skipWhen && rule\.skipWhen\.test\(text\)\) continue\n/, '')
  assert.notEqual(noSkip, src, 'skipWhen 变异锚点没命中')
  const box2 = { exports: {} }
  new Function('module', 'exports', 'require', noSkip)(box2, box2.exports, require)
  assert.equal(box2.exports.classifyBackendFailMessage('open db-master.key: EBUSY'), 'master_key_unavailable', '摘掉 skipWhen 后必须误判 = 守卫确实在守这条')
})

test('占位页与运行期异常页都消费 reason（不是只显示一句通用文案）', () => {
  const splash = fs.readFileSync(abs('student-frontend/src/main.js'), 'utf8').replace(/\r\n/g, '\n')
  assert.match(splash, /setBackendFailed\(msg\.failed, msg\.reason\)/, '事件要透传 reason')
  assert.match(splash, /res\.failed\) setBackendFailed\(true, res\.reason\)/, '查询兜底也要透传 reason')
  assert.match(splash, /describeBackendFail/, '文案必须走公共映射')

  const app = fs.readFileSync(abs('student-frontend/src/App.vue'), 'utf8').replace(/\r\n/g, '\n')
  assert.match(app, /backendFailReason\.value = data\.failed \? \(data\.reason \|\| null\) : null/, '运行期异常页也要记录原因')
  assert.match(app, /describeBackendFail\(backendFailReason\.value\)/)
})

test('失败页不拼 innerHTML（错误串里可能带尖括号）', () => {
  const splash = fs.readFileSync(abs('student-frontend/src/main.js'), 'utf8').replace(/\r\n/g, '\n')
  const start = splash.indexOf('const buildFailBox')
  const end = splash.indexOf('const setBackendFailed')
  assert.ok(start > 0 && end > start, '定位失败页构造段失败')
  const seg = splash.slice(start, end)
  assert.ok(!/\.innerHTML\s*=/.test(seg), '失败页必须用 textContent 写入')
})

test('12s 强制移除占位页时必须让开失败态', () => {
  // 事故（2026-12-04 实测）：失败页 2.4s 出现，12s 的「别永远挡住界面」保险把整块占位页
  // 连同「重启后端 / 退出应用」一起移除，用户最后只剩空壳界面，没有任何自救入口。
  const splash = fs.readFileSync(abs('student-frontend/src/main.js'), 'utf8').replace(/\r\n/g, '\n')
  const at = splash.indexOf('占位页超时强制移除（12s）')
  assert.ok(at > 0, '找不到 12s 兜底段')
  const seg = splash.slice(Math.max(0, at - 900), at)
  assert.match(seg, /if \(backendFailed\) return/, '失败态必须跳过 12s 强制移除')
})

test('圆角统一取主题令牌，写死 6px 会让详情块比按钮更方', () => {
  const css = fs.readFileSync(abs('student-frontend/splash/splash.css'), 'utf8').replace(/\r\n/g, '\n')
  const btnRule = css.slice(css.indexOf('.app-splash .fail-btn,'), css.indexOf('.app-splash .fail-btn.primary'))
  assert.match(btnRule, /border-radius: var\(--radius-control, 10px\)/, '按钮圆角必须跟主题控件一致')
  const bodyRule = css.slice(css.indexOf('.app-splash .fail-detail-body'), css.indexOf('.app-splash .fail-line'))
  assert.match(bodyRule, /border-radius: var\(--radius-control, 10px\)/, '详情块圆角必须与按钮同源')

  const app = fs.readFileSync(abs('student-frontend/src/App.vue'), 'utf8').replace(/\r\n/g, '\n')
  assert.match(app, /\.backend-overlay \.fail-detail-body[\s\S]{0,160}border-radius: var\(--radius-control\)/)
})

test('「详细信息」必须走 grid 0fr↔1fr 过渡（原生 details 没有动画）', () => {
  const css = fs.readFileSync(abs('student-frontend/splash/splash.css'), 'utf8').replace(/\r\n/g, '\n')
  assert.match(css, /\.fail-fold \{[\s\S]{0,120}grid-template-rows: 0fr;/)
  assert.match(css, /\.fail-detail\.is-open \.fail-fold \{ grid-template-rows: 1fr; \}/)
  assert.match(css, /\.fail-fold-inner \{ min-height: 0; overflow: hidden; \}/, '内层缺 min-height:0 会收不干净')
  assert.match(css, /transition: grid-template-rows \.14s/, '曲线要与全局折叠一致（0.14s）')
  // 两处都不许再用原生 details（它的展开没有过渡）
  assert.ok(!/<details/.test(css))
  const splash = fs.readFileSync(abs('student-frontend/src/main.js'), 'utf8').replace(/\r\n/g, '\n')
  assert.ok(!/createElement\('details'\)/.test(splash), '占位页不许用原生 details')
  const app = fs.readFileSync(abs('student-frontend/src/App.vue'), 'utf8').replace(/\r\n/g, '\n')
  assert.ok(!/<details/.test(app), '运行期异常层不许用原生 details')
  assert.match(app, /class="fail-fold" :inert="!failDetailOpen"/, '收起时内容要 inert，Tab 不能跑进看不见的按钮')
})

test('「详细信息」是纯文字开关，主题按钮皮肤不能给它描边', () => {
  // 玻璃主题给所有 button 加 1px 蓝框 + ::before 荧光描边；`.fail-toggle` 只有 (0,2,0)
  // 会被压过，必须多带一层 .fail-detail（0,3,0）并把四项皮肤一起清掉。
  const check = (src, prefix, where) => {
    const re = new RegExp(`${prefix} \\.fail-detail \\.fail-toggle \\{[\\s\\S]*?\\}`)
    const rule = src.match(re)?.[0]
    assert.ok(rule, `${where} 缺高特异性开关规则`)
    for (const prop of ['background: none', 'border: none', 'box-shadow: none']) {
      assert.ok(rule.includes(prop), `${where} 未清除 ${prop}`)
    }
    const before = src.match(new RegExp(`${prefix} \\.fail-detail \\.fail-toggle::before \\{[^}]*\\}`))?.[0]
    assert.match(before || '', /display: none/, `${where} 未清除 ::before 荧光描边`)
  }
  const css = fs.readFileSync(abs('student-frontend/splash/splash.css'), 'utf8').replace(/\r\n/g, '\n')
  const app = fs.readFileSync(abs('student-frontend/src/App.vue'), 'utf8').replace(/\r\n/g, '\n')
  check(css, '.app-splash', '首屏占位页')
  check(app, '.backend-overlay', '运行期异常层')

  // 变异反证：把高特异性降级成裸 .fail-toggle，主题按钮皮肤会重新套上边框
  const broken = css.replace('.app-splash .fail-detail .fail-toggle {', '.app-splash .fail-toggle {')
  assert.notEqual(broken, css, '变异未生效')
  assert.throws(() => check(broken, '.app-splash', '变异体'), /缺高特异性开关规则/)
})
