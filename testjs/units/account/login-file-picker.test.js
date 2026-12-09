// V12-37 判据现状（折叠项复核）：核心逻辑已抽纯函数并 import 真跑（越界/代数/过滤/状态机等边界），源码正则只作接线旁证；DOM/Electron 运行时无法在纯 Node 单测挂载的，按文本防回退明确标注，不伪装行为判据。
// 行为归属：本文件的 [行为] 用例（抽 handlePickedFile 具名函数体，注入假 deps 真跑：.zip 切恢复形态并 peek、.db/.json 给可读提示、空选择不动，附变异反证）；「只有一个入口 / 按钮文案 / 旧通道不回潮」是渲染与文本事实，点击链路由 testjs/probe 的登录窗口探针覆盖。
// =========================================================================
// login-file-picker.test.js —— 「从备份包迁移」是唯一文件入口，只收 .zip
//
// 选到 .zip 后在本页切到恢复形态（mode='restore'），并立刻读包内 bundle.json
// 决定口令框显示哪些；本机库走「忘记密码 → 使用本机信息恢复」（/api/db-recover），
// 旧版 .json 整库包早已下线。判据钉住渲染层只有一个入口、且分派行为正确。
// =========================================================================
const test = require('node:test')
const { read } = require('#testjs/paths')
const assert = require('node:assert/strict')

const LOGIN = 'student-frontend/src/views/Login.vue'
// 恢复表单（含唯一的文件选择器）已抽成共享组件，登录页与引导页共用。
const RESTORE = 'student-frontend/src/components/dialogs/RestoreBackup.vue'

test('恢复组件只有一个文件选择器，且只接受 .zip', () => {
  // 注释里会提到 `<input type="file">`，先剥掉，否则判据算的是字面量而不是真实元素
  const src = read(RESTORE)
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/^\s*\/\/.*$/gm, '')
  const inputs = src.match(/<input[^>]*type="file"[^>]*>/g) || []
  assert.equal(inputs.length, 1, `恢复组件只该有一个 <input type="file">，实际 ${inputs.length} 个`)
  assert.match(inputs[0], /accept="\.zip"/, '只收 .zip 账号备份包')
  assert.match(inputs[0], /@change="onPickFile"/, '必须挂到统一的分派函数')
  // 登录页不再自带文件选择器（唯一入口随组件走）
  const login = read(LOGIN).replace(/<!--[\s\S]*?-->/g, '')
  assert.equal((login.match(/<input[^>]*type="file"[^>]*>/g) || []).length, 0,
    '登录页不该再留文件选择器，入口在 RestoreBackup 组件里')
})

test('按钮文案是「从备份包迁移」，不再叫「从数据库登录」', () => {
  const src = read(LOGIN)
  assert.match(src, /从备份包迁移/)
  assert.equal(src.includes('>从数据库登录<'), false, '旧文案必须删掉')
})

// 分派函数真跑：抽出 onPickFile，注入假 File / 通知 / peek，直接看行为。
const { extractFunctionInner } = require('#testjs/units/_mechanism.cjs')
function loadOnPickFile(appSrc = read(RESTORE)) {
  const body = extractFunctionInner(appSrc, 'onPickFile')
  const calls = {
    notes: [], peeks: [], posts: [], errors: [],
    zip: { value: null }, zipName: { value: '' },
    accountName: { value: '' }, fields: { value: {} },
    error: { value: '' }, confirmMessage: { value: '' },
    step: { value: 'password' }, needsPassword: { value: true },
    progress: { value: 80 },
  }
  const deps = {
    clearSecrets: () => { calls.clearSecrets = (calls.clearSecrets || 0) + 1 },
    zip: calls.zip, zipName: calls.zipName,
    accountName: calls.accountName, fields: calls.fields,
    error: calls.error, confirmMessage: calls.confirmMessage,
    step: calls.step, needsPassword: calls.needsPassword,
    progress: calls.progress,
    bundleNeedsNewPassword: () => true,
    useNotification: () => ({
      error: (m) => calls.notes.push(['error', m]),
      success: (m) => calls.notes.push(['success', m]),
      warning: (m) => calls.notes.push(['warning', m]),
      info: (m) => calls.notes.push(['info', m]),
    }),
    peekBundleMeta: async (f) => { calls.peeks.push(f.name); return { account: { username: '张三' } } },
    bundleSecretFields: () => ({ password: true, mnemonic: false }),
    zipGuard: { begin: () => 1, isCurrent: () => true },
    axios: { post: async (url, payload) => { calls.posts.push({ url, payload }); return { data: {} } } },
    reportError: (e, ctx) => calls.errors.push(ctx),
  }
  const run = new Function(...Object.keys(deps),
    `return async function onPickFile(e) {\n${body}\n};`)(...Object.values(deps))
  return { run, calls }
}
const pickEvent = (name) => ({ target: { files: name ? [{ name }] : [], value: `C:\\fake\\${name || ''}` } })

test('[行为] .zip 记录 File 并 peek 包元信息，不发 db-login', async () => {
  const { run, calls } = loadOnPickFile()
  const e = pickEvent('backup.zip')
  await run(e)
  assert.equal(calls.zip.value.name, 'backup.zip', 'File 句柄要留住，上传时流式读盘')
  assert.equal(calls.zipName.value, 'backup.zip')
  assert.equal(calls.clearSecrets, 1, '换包要清掉上一次的明文口令')
  assert.deepEqual(calls.peeks, ['backup.zip'], '选包后必须 peek，否则口令框不出现')
  assert.deepEqual(calls.posts, [], '选包阶段不能顺手发 db-login')
  assert.equal(calls.step.value, 'package', '换包必须回到第一步')
  assert.equal(calls.progress.value, 0, '换包必须清掉上一次的上传进度')
  assert.equal(e.target.value, '', '选完要清空，否则同一个文件第二次选不触发 change')
})

test('[行为] .db 给出可读提示，不再走 db-login', async () => {
  const { run, calls } = loadOnPickFile()
  await run(pickEvent('mydb.db'))
  assert.equal(calls.zip.value, null)
  assert.deepEqual(calls.posts, [], 'db-login 分支必须已删')
  assert.equal(calls.notes.length, 1)
  assert.equal(calls.notes[0][0], 'error')
  assert.match(calls.notes[0][1], /使用本机信息恢复/)
})

test('[行为] .json 给出可读提示，不静默吞、不解析旧备份', async () => {
  const { run, calls } = loadOnPickFile()
  await run(pickEvent('old.json'))
  assert.equal(calls.zip.value, null)
  assert.deepEqual(calls.posts, [])
  assert.equal(calls.notes.length, 1)
  assert.equal(calls.notes[0][0], 'error')
  assert.match(calls.notes[0][1], /\.zip/)
})

test('[行为] 空选择什么都不做', async () => {
  const { run, calls } = loadOnPickFile()
  await run(pickEvent(''))
  assert.equal(calls.zip.value, null)
  assert.deepEqual(calls.peeks, [])
  assert.deepEqual(calls.notes, [])
})

test('[变异反证] .zip 不回第一步 / 不 peek / .db 走 db-login，判据必须红', async () => {
  const norm = read(RESTORE).replace(/\r\n/g, '\n')
  const noStep = norm.replace("  progress.value = 0\n  step.value = 'package'", "  progress.value = 0\n  // 不回第一步")
  const noPeek = norm.replace('const meta = await peekBundleMeta(file)', 'const meta = null')
  const dbBranch = norm.replace(
    "  if (!/\\.zip$/i.test(name)) {",
    "  if (/\\.db$/i.test(name)) {\n    axios.post('/api/db-login', { file: name });\n    return;\n  }\n  if (!/\\.zip$/i.test(name)) {")
  for (const [label, src] of [['不回第一步', noStep], ['不 peek', noPeek], ['.db 走 db-login', dbBranch]]) {
    assert.notEqual(src, norm, `变异未匹配：${label} 的源码写法变了`)
  }

  const a = loadOnPickFile(noStep)
  await a.run(pickEvent('backup.zip'))
  assert.equal(a.calls.step.value, 'password', '摘掉回第一步 —— 判据必须抓到')

  const b = loadOnPickFile(noPeek)
  await b.run(pickEvent('backup.zip'))
  assert.deepEqual(b.calls.peeks, [], '摘掉 peek —— 判据必须抓到')

  const c = loadOnPickFile(dbBranch)
  await c.run(pickEvent('mydb.db'))
  assert.deepEqual(c.calls.posts[0], { url: '/api/db-login', payload: { file: 'mydb.db' } },
    'db-login 分支回潮 —— 判据必须抓到')
})

test('旧入口不回潮：登录页与恢复组件都不引用 openDbPicker / SELECT_DB_FILE', () => {
  for (const src of [read(LOGIN), read(RESTORE)]) {
    assert.ok(!/openDbPicker/.test(src))
    assert.ok(!/SELECT_DB_FILE/.test(src))
  }
})

test('v2 JSON 备份通道已整体下线：解析分支、恢复接口、状态字段都不许回潮', () => {
  for (const src of [read(LOGIN), read(RESTORE)]) {
    assert.ok(!/pickJsonBundle/.test(src))
    assert.ok(!/restoreBundle/.test(src))
    assert.ok(!/account\/restore-offline/.test(src))
  }
})

test('通道清理三处对账：调用点 / 通道清单 / 授权表都不再有 select-db-file', () => {
  const channels = JSON.parse(read('electron/ipc-channels.json'))
  const all = [...channels.send, ...channels.invoke, ...channels.receive]
  assert.ok(!all.includes('select-db-file'))
  const policy = JSON.parse(read('electron/ipc-policy.json'))
  assert.ok(!Object.prototype.hasOwnProperty.call(policy, 'select-db-file'))
  const dialogs = read('electron/main/main.dialogs.js')
  assert.ok(!/ipcMain\.handle\('select-db-file'/.test(dialogs))
})
