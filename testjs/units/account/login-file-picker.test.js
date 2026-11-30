// // 行为归属：文件选择器真分派（.db/.json/.zip 三条路径）需 Electron 文件对话框，由真机登录流程覆盖；本文件钉三处白名单接线的同时到位。
// =========================================================================
// login-file-picker.test.js —— 「从数据库登录」是**唯一**的文件入口
//
// 背景：v3 备份包接入时先加过一个独立的「从备份包恢复」入口，因为主进程的文件选择器
// 只能给路径、渲染层拿不到 File。两个入口 = 用户要在两个按钮之间猜哪个能用。
// 现在统一成渲染层的一个 `<input type="file" accept=".db,.json,.zip">`，按扩展名分派。
//
// 这条通道的清理有**三处**必须同时到位，漏一处就是运行时故障或白名单失配：
//   ① Login.vue 的调用点（改完就没有任何调用方）
//   ② electron/ipc-channels.json（preload 白名单）
//   ③ electron/ipc-policy.json（授权表，生成物，要重跑生成器而不是手改）
// 所以这里的判据不止测 UI，也把这三处钉住 —— 将来谁想加回第二条入口，会先红一次。
// =========================================================================
const test = require('node:test')
const { read } = require('#testjs/paths')
const assert = require('node:assert/strict')


test('登录页只有一个文件选择器，且三种扩展名都接受', () => {
  // 注释里会提到 `<input type="file">`（解释为什么用它），先剥掉，否则判据算的是字面量而不是真实元素
  const src = read('student-frontend/src/views/Login.vue')
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/^\s*\/\/.*$/gm, '')
  const inputs = src.match(/<input[^>]*type="file"[^>]*>/g) || []
  assert.equal(inputs.length, 1, `只该有一个 <input type="file">，实际 ${inputs.length} 个 —— 多出来的就是第二个入口`)
  assert.match(inputs[0], /accept="\.db,\.json,\.zip"/, 'accept 必须覆盖三种：库文件 / 旧备份包 / 整包备份')
  assert.match(inputs[0], /@change="onPickFile"/, '必须挂到统一的分派函数')
})

// 分派函数真跑：抽出 onPickFile，注入假 File/axios/通知，直接看三条路径各自做了什么。
// 原判据只数源码里有没有 .zip/.json 字样；把 .zip 改成传路径、把 .json 改成静默
// return、把 .db 改成上送整个 File，原来全绿。这里让真行为说话。
const { extractFunctionInner } = require('#testjs/units/_mechanism.cjs')
const LOGIN = 'student-frontend/src/views/Login.vue'
function loadOnPickFile(appSrc = read(LOGIN)) {
  const body = extractFunctionInner(appSrc, 'onPickFile')
  const calls = {
    zip: [], posts: [], notes: [], errors: [],
    username: { value: '' }, busy: { value: false },
  }
  const deps = {
    pickZipFile: (f) => { calls.zip.push(f) },
    useNotification: () => ({
      error: (m) => calls.notes.push(['error', m]),
      success: (m) => calls.notes.push(['success', m]),
    }),
    axios: {
      post: async (url, payload) => {
        calls.posts.push({ url, payload })
        return { data: { username: '张三' } }
      },
    },
    reportError: (e, ctx) => calls.errors.push(ctx),
    busy: calls.busy, username: calls.username,
  }
  const run = new Function(...Object.keys(deps),
    `return async function onPickFile(e) {\n${body}\n};`)(...Object.values(deps))
  return { run, calls }
}
const pickEvent = (name) => ({ target: { files: name ? [{ name }] : [], value: `C:\\fake\\${name || ''}` } })

test('[行为] .zip 把 File 句柄交给恢复流程，不当路径、不发 db-login', async () => {
  const { run, calls } = loadOnPickFile()
  const e = pickEvent('backup.zip')
  await run(e)
  assert.equal(calls.zip.length, 1, '必须走整包恢复')
  assert.equal(calls.zip[0].name, 'backup.zip', '交给恢复流程的要是 File 对象，不是路径字符串')
  assert.deepEqual(calls.posts, [], '整包恢复不能顺手发 db-login')
  assert.equal(e.target.value, '', '选完要清空，否则同一个文件第二次选不触发 change')
})

test('[行为] .json 给出可读提示，不静默吞、不解析旧备份', async () => {
  const { run, calls } = loadOnPickFile()
  await run(pickEvent('old.json'))
  assert.deepEqual(calls.zip, [])
  assert.deepEqual(calls.posts, [])
  assert.equal(calls.notes.length, 1)
  assert.equal(calls.notes[0][0], 'error')
  assert.match(calls.notes[0][1], /旧版 JSON 备份已不再支持/)
})

test('[行为] .db 只把文件名发给后端，成功后恢复 busy 并显示账号', async () => {
  const { run, calls } = loadOnPickFile()
  await run(pickEvent('mydb.db'))
  // 产品代码是 post().then().catch().finally() 没有 await 整条链，等一个事件循环回合再看 finally
  await new Promise((resolve) => setImmediate(resolve))
  assert.equal(calls.posts.length, 1)
  assert.deepEqual(calls.posts[0], { url: '/api/db-login', payload: { file: 'mydb.db' } },
    '后端按登记里的文件名找库，不能上送整个 File 对象')
  assert.equal(calls.username.value, '张三')
  assert.equal(calls.busy.value, false, '请求结束后必须释放忙碌态')
  assert.equal(calls.notes[0][0], 'success')
  assert.deepEqual(calls.errors, [])
})

test('[行为] 空选择什么都不做', async () => {
  const { run, calls } = loadOnPickFile()
  await run(pickEvent(''))
  assert.deepEqual(calls.zip, [])
  assert.deepEqual(calls.posts, [])
  assert.deepEqual(calls.notes, [])
})

test('[变异反证] .zip 改传路径 / .json 静默 / .db 上送 File，行为判据必须红', async () => {
  const norm = read(LOGIN).replace(/\r\n/g, '\n')
  const zipPath = norm.replace('return pickZipFile(file);', 'return pickZipFile(name);')
  const jsonSilent = norm.replace(
    "    return useNotification().error('旧版 JSON 备份已不再支持，请改用 .zip 备份包');", '    return;')
  const dbFile = norm.replace("axios.post('/api/db-login', { file: name })", "axios.post('/api/db-login', { file })")
  for (const [label, src] of [['.zip 传路径', zipPath], ['.json 静默', jsonSilent], ['.db 上送 File', dbFile]]) {
    assert.notEqual(src, norm, `变异未匹配：${label} 的源码写法变了`)
  }

  const a = loadOnPickFile(zipPath)
  await a.run(pickEvent('backup.zip'))
  assert.equal(a.calls.zip[0], 'backup.zip', '传路径而非 File —— 判据必须抓到')

  const b = loadOnPickFile(jsonSilent)
  await b.run(pickEvent('old.json'))
  assert.deepEqual(b.calls.notes, [], '静默吞掉 .json —— 判据必须抓到')

  const c = loadOnPickFile(dbFile)
  await c.run(pickEvent('mydb.db'))
  assert.deepEqual(c.calls.posts[0].payload, { file: { name: 'mydb.db' } }, '上送整个 File —— 判据必须抓到')
})

test('旧入口不回潮：登录页不再引用 openDbPicker / SELECT_DB_FILE（模板层源码事实）', () => {
  const src = read(LOGIN)
  assert.ok(!/openDbPicker/.test(src), '旧的 openDbPicker 必须删除，不能留着当第二条入口')
  assert.ok(!/SELECT_DB_FILE/.test(src), '登录页不该再引用 select-db-file 通道')
})

test('v2 JSON 备份通道已整体下线：解析分支、恢复接口、状态字段都不许回潮', () => {
  const src = read('student-frontend/src/views/Login.vue')
  // 原先这里判的是「v2 的 .json 必须自己判 64MB 上限」—— 那条前提随着 v2 下线消失了。
  // 现在要守的是相反的事：不许有人把 v2 那条「全文读进内存 + base64 恢复」的通路加回来。
  assert.ok(!/pickJsonBundle/.test(src), 'v2 的 JSON 解析函数必须已删除')
  assert.ok(!/restoreBundle/.test(src), 'v2 的整包状态字段必须已删除')
  assert.ok(!/account\/restore-offline/.test(src), 'v2 的离线恢复接口不能再被调用')
  assert.match(src, /旧版 JSON 备份已不再支持/, '选到 .json 要给出可读提示，不能静默什么都不做')
})

test('通道清理三处对账：调用点 / 通道清单 / 授权表都不再有 select-db-file', () => {
  const channels = JSON.parse(read('electron/ipc-channels.json'))
  const all = [...channels.send, ...channels.invoke, ...channels.receive]
  assert.ok(!all.includes('select-db-file'), 'ipc-channels.json 里还留着 —— preload 会继续放行一个没人用的通道')

  const policy = JSON.parse(read('electron/ipc-policy.json'))
  assert.ok(!Object.prototype.hasOwnProperty.call(policy, 'select-db-file'), 'ipc-policy.json 里还留着（它是生成物，要重跑 testjs/probe/ipc-policy-gen.mjs）')

  const dialogs = read('electron/main/main.dialogs.js')
  assert.ok(!/ipcMain\.handle\('select-db-file'/.test(dialogs), '主进程 handler 还留着 = 死代码')
})
