// =========================================================================
// silent-failure.test.js —— 静默失败/假成功（v8 审查 A-5：E02-07 / F02-02 / F02-06 / F02-10 / K03-14）
//
// 共同点：失败被当成「成功 / 空数据 / 用户取消」收尾，用户看不到也查不到。
//
// 判据以**真跑**为主：把失败分支所在的函数从源码里抽出来（AST 定位，改名即抛错），
// 注入真实的 fs / stream / Response、真实的日期工具、桩 axios 与桩通知，跑出实际结果再看：
//   · E02-07  app:// 缺文件必须回 404，不能把错误流塞进 200 响应；
//   · F02-10  三个读取器失败必须 notifyError，且不能假装「暂无数据」；
//   · F02-10  周列表两条路都失败且空列表时必须提示，有数据时不许打扰用户；
//   · K03-14 forwardDemand 必须回传**实际转发条数**，不能拿请求长度冒充。
// 剩下的 F02-02 是 SFC 里的局部片段（整组件挂载要 jsdom + test-utils），
// 仍用源码接线判据，但反证改成「同一判据对变异源码重跑」而不是同义反复；
// F02-06 已改成抽 `doExport` 真跑（2026-11-30 复核：原来那条只 assert.match 源码，
// 删掉 notifyError 也不会红）。
// =========================================================================
const test = require('node:test')
const path = require('node:path')
const fsReal = require('node:fs')
const os = require('node:os')
const { Readable } = require('node:stream')
const { read } = require('#testjs/paths')
const { extractFunctionDecl, loadBundledEsm } = require('#testjs/units/_mechanism.cjs')
const assert = require('node:assert/strict')

/** 读源码并统一换行 —— 仓库里是 CRLF，正则按 \n 写，不归一会全部匹配不到。 */
const srcOf = (rel) => read(rel).replace(/\r\n/g, '\n')

/** 把某个函数从源码里抽出来真跑：`new Function` 注入全部自由变量。 */
function runFn(src, name, params, args) {
  const decl = extractFunctionDecl(src, name)
  const factory = new Function(...params, `const ${name} = ${decl};\nreturn ${name};`)
  return factory(...args)
}

// ---------------------------------------------------------------- E02-07
test('E02-07 行为：app:// 缺文件回 404，不是 200 的错误流', async () => {
  const src = srcOf('electron/main/main.protocol.js')
  const textError = (status) => new Response(status === 404 ? 'Not Found' : 'Internal Server Error', { status })
  const serveFile = runFn(src, 'serveFile', ['fs', 'Readable', 'Response', 'textError', 'SMALL_FILE_LIMIT'], [fsReal, Readable, Response, textError, 64 * 1024])

  const dir = fsReal.mkdtempSync(path.join(os.tmpdir(), 'app-proto-'))
  const real = path.join(dir, 'index.html')
  fsReal.writeFileSync(real, '<h1>hi</h1>')
  try {
    const missing = await serveFile(path.join(dir, 'nope.js'), {})
    assert.equal(missing.status, 404, 'dist 缺文件必须 404（旧实现返回 200 + 错误流，渲染层只看到网络错误）')
    assert.equal(await missing.text(), 'Not Found')

    const ok = await serveFile(real, { 'content-type': 'text/html' })
    assert.equal(ok.status, 200)
    assert.equal(await ok.text(), '<h1>hi</h1>', '读得到的文件要真的把内容吐出来')

    // 打不开但不是「没文件」（权限/IO）：500，别混成 404
    const fakeFs = {
      createReadStream: () => {
        const s = new Readable({ read() {} })
        queueMicrotask(() => s.emit('error', Object.assign(new Error('denied'), { code: 'EACCES' })))
        return s
      },
    }
    const denied = await runFn(src, 'serveFile', ['fs', 'Readable', 'Response', 'textError', 'SMALL_FILE_LIMIT'], [fakeFs, Readable, Response, () => new Response('', { status: 500 }), 64 * 1024])(real, {})
    assert.equal(denied.status, 500, '非 ENOENT/ENOTDIR 必须 500，不能一律当没文件')
  } finally {
    fsReal.rmSync(dir, { recursive: true, force: true })
  }
})

test('变异反证：不预等文件打开（退回「错误流塞进 Response」）后，404 判据必须失败', async () => {
  const src = srcOf('electron/main/main.protocol.js')
  const mutated = src.replace(
    /const notFound = !err \|\| err\.code === 'ENOENT' \|\| err\.code === 'ENOTDIR'\n\s*return textError\(notFound \? 404 : 500\)/,
    "return new Response('', { headers })",
  )
  assert.notEqual(mutated, src, '变异没匹配到「等文件真正打开」那段')
  const textError = (status) => new Response(status === 404 ? 'Not Found' : 'Internal Server Error', { status })
  const serveFile = runFn(mutated, 'serveFile', ['fs', 'Readable', 'Response', 'textError', 'SMALL_FILE_LIMIT'], [fsReal, Readable, Response, textError, 64 * 1024])
  const dir = fsReal.mkdtempSync(path.join(os.tmpdir(), 'app-proto-mut-'))
  try {
    const missing = await serveFile(path.join(dir, 'nope.js'), {})
    assert.notEqual(missing.status, 404, '不等打开就构造响应，拿不到 ENOENT → 这正是 E02-07 要拦的假 200')
  } finally {
    fsReal.rmSync(dir, { recursive: true, force: true })
  }
})

// ---------------------------------------------------------------- F02-10 数据管理
const DM = 'student-frontend/src/components/data-manage/DataManageDialog.vue'

function runDmLoader(name, { axiosGet, src = srcOf(DM) }) {
  const state = {
    conversations: { value: [] }, skills: { value: [] }, memoryContent: { value: '旧内容' },
    loadingConv: { value: false }, loadingSkill: { value: false }, memoryLoadFailed: { value: false },
  }
  const errors = []
  const fn = runFn(src, name,
    ['axios', 'loadingConv', 'loadingSkill', 'conversations', 'skills', 'memoryContent',
      'memoryLoadFailed', 'notifyError', 'errMsg'],
    [{ get: axiosGet }, state.loadingConv, state.loadingSkill, state.conversations, state.skills,
      state.memoryContent, state.memoryLoadFailed, (m) => errors.push(m), (e) => (e && e.message) || '操作失败'])
  return { fn, state, errors }
}

test('F02-10 行为：会话列表读取失败要报错，并把列表清空（不伪装成空数据）', async () => {
  const { fn, state, errors } = runDmLoader('loadConversations', {
    axiosGet: async () => { throw new Error('网络断了') },
  })
  state.conversations.value = [{ id: 9 }]
  await fn()
  assert.deepEqual(errors, ['网络断了'], '失败必须 notifyError（旧实现只 catch 后什么都不说）')
  assert.deepEqual(state.conversations.value, [], '失败要给空列表，不能留着上一次的残影')
  assert.equal(state.loadingConv.value, false, 'finally 必须收掉 loading')
})

test('F02-10 行为：技能列表读取失败同样可见', async () => {
  const { fn, errors, state } = runDmLoader('loadSkills', {
    axiosGet: async () => { throw new Error('500') },
  })
  await fn()
  assert.deepEqual(errors, ['500'])
  assert.deepEqual(state.skills.value, [])
})

test('F02-10 行为：记忆读取失败要置 memoryLoadFailed（拦住失败态保存），但保留旧内容', async () => {
  const { fn, state, errors } = runDmLoader('loadMemory', {
    axiosGet: async () => { throw new Error('读不到') },
  })
  await fn()
  assert.deepEqual(errors, ['读不到'])
  assert.equal(state.memoryLoadFailed.value, true, '失败态必须置位，否则空表单会覆盖已有记忆')
  assert.equal(state.memoryContent.value, '旧内容', '读失败不能把已读到的内容清掉')
})

test('F02-10 行为：读取成功不打扰用户', async () => {
  const { fn, state, errors } = runDmLoader('loadConversations', {
    axiosGet: async () => ({ data: { data: [{ id: 1 }] } }),
  })
  await fn()
  assert.deepEqual(errors, [], '成功路径不许弹错误')
  assert.deepEqual(state.conversations.value, [{ id: 1 }])
})

test('变异反证：catch 里删掉 notifyError 后，失败可见判据必须失败', async () => {
  const src = srcOf(DM)
  const mutated = src.replace(
    /conversations\.value = \[\]\n\s*notifyError\(errMsg\(err\)\)/,
    'conversations.value = []',
  )
  assert.notEqual(mutated, src, '变异没匹配到 loadConversations 的失败反馈')
  const { fn, errors } = runDmLoader('loadConversations', {
    axiosGet: async () => { throw new Error('网络断了') },
    src: mutated,
  })
  await fn()
  assert.deepEqual(errors, [], '变异后确实不报错 —— 说明「失败必 notifyError」这条判据抓得住它')
})

// ---------------------------------------------------------------- F02-10 周列表回填
async function runLoadWeeks(vue, { axiosGet, mode = 'daily' }) {
  const { mondayOf, shiftDateStr, localDateStr } = await loadBundledEsm('student-frontend/src/utils/dateTime.js')
  const src = srcOf(vue)
  const errors = []
  const state = { semesterMonday: { value: '' }, weeks: { value: [] } }
  const fn = runFn(src, 'loadWeeks',
    ['axios', 'props', 'useNotification', 'semesterMonday', 'weeks', 'mondayOf', 'shiftDateStr', 'localDateStr', 'applyWeek', 'console'],
    [{ get: axiosGet }, { mode }, () => ({ error: (m) => errors.push(m) }), state.semesterMonday, state.weeks,
      mondayOf, shiftDateStr, localDateStr, () => {}, { error() {}, warn() {} }])
  await fn()
  return { state, errors }
}

for (const [label, vue] of [
  ['值日', 'student-frontend/src/components/dialogs/DutyBackfillDialog.vue'],
  ['座位', 'student-frontend/src/components/dialogs/SeatBackfillDialog.vue'],
]) {
  test(`F02-10 行为：${label}回填周列表两条路都失败时必须提示（不留空下拉）`, async () => {
    const { errors, state } = await runLoadWeeks(vue, {
      axiosGet: async () => { throw new Error('offline') },
    })
    assert.equal(errors.length, 1, `${label}回填：没有任何周可显示时必须提示一次`)
    assert.match(errors[0], /读取周列表失败/)
    assert.deepEqual(state.weeks.value, [])
  })
}

test('F02-10 行为：学期有日期时即使历史快照失败也不打扰用户', async () => {
  const { errors, state } = await runLoadWeeks('student-frontend/src/components/dialogs/DutyBackfillDialog.vue', {
    axiosGet: async (url) => {
      if (url.includes('/semesters')) return { data: { current: { start_date: '2026-09-01', end_date: '2026-09-30' } } }
      throw new Error('history 挂了')
    },
  })
  assert.deepEqual(errors, [], '已经有周可显示，不该弹「读取失败」吓用户')
  assert.ok(state.weeks.value.length > 0, '学期日期能推出周列表')
})

// ---------------------------------------------------------------- K03-14
const forwardArgs = (send) => [{ send }, () => {}, null, { getUnlockedKey: () => 'K' }, { warn() {}, error() {} }]
const FORWARD_PARAMS = ['child', 'spawnWorker', 'idleTimer', 'dbManager', 'console']

test('K03-14 行为：超过单批上限只转发 500 条，并回传实际条数', () => {
  const sent = []
  const warns = []
  const forwardDemand = runFn(srcOf('student-backend/scanWorker.js'), 'forwardDemand', FORWARD_PARAMS,
    [{ send: (m) => sent.push(m) }, () => {}, null, { getUnlockedKey: () => 'K' }, { warn: (m) => warns.push(m), error() {} }])

  const ids = Array.from({ length: 600 }, (_, i) => i + 1)
  assert.equal(forwardDemand('cls', ids), 500, '回传必须是实际转发条数，不能拿 ids.length 冒充')
  assert.equal(sent.length, 1)
  assert.equal(sent[0].ids.length, 500, '真的只发 500 条')
  assert.equal(warns.length, 1, '被截掉的 100 条要有日志，否则尾部照片静默不生成')

  assert.equal(forwardDemand('cls', [1, 2, 3]), 3, '未超上限时按实际条数')
  assert.equal(forwardDemand('cls', []), 0, '空批次直接 0，不发消息')
})

test('K03-14 行为：转发抛错时回 0，不把异常抛给调用方', () => {
  const forwardDemand = runFn(srcOf('student-backend/scanWorker.js'), 'forwardDemand', FORWARD_PARAMS,
    forwardArgs(() => { throw new Error('channel closed') }))
  assert.equal(forwardDemand('cls', [1, 2]), 0)
})

test('变异反证：forwardDemand 改回 return ids.length 后，条数判据必须失败', () => {
  const src = srcOf('student-backend/scanWorker.js')
  const mutated = src.replace('return batch.length;', 'return ids.length;')
  assert.notEqual(mutated, src, '变异没匹配到「回传实际转发条数」')
  const sent = []
  const forwardDemand = runFn(mutated, 'forwardDemand', FORWARD_PARAMS,
    [{ send: (m) => sent.push(m) }, () => {}, null, { getUnlockedKey: () => 'K' }, { warn() {}, error() {} }])
  assert.equal(forwardDemand('cls', Array.from({ length: 600 }, (_, i) => i)), 600,
    '变异后回传的是请求长度 —— 这正是「调用方以为全入队、尾部照片永远不生成」的假成功')
  assert.equal(sent[0].ids.length, 500, '实际只发了 500 条，与回传值不符')
})

// ---------------------------------------------------------------- F02-02 / F02-06（SFC 片段，接线判据）
const EXPORT_DLG = 'student-frontend/src/components/import-export/ExportExcel/ExportExcel.vue'
const SAVED_GUARD = /const saved = await props\.customExport\([\s\S]{0,200}?if \(saved\) \{\s*reportProgress\(100\)[\s\S]*?close\(\)/

// 判据抽成函数：正向与变异反证跑同一份（旧版反证只断言「替换后的串匹配不到原模式」，
// 与产品行为无关，属同义反复）。可以传入替换后的源码来跑同一判据。
function customExportProblems(srcs = {}) {
  const get = (rel) => srcs[rel] ?? srcOf(rel)
  const bad = []
  if (!SAVED_GUARD.test(get(EXPORT_DLG))) bad.push('customExport 的返回值没接住，或取消时仍关弹窗')
  for (const rel of [
    'student-frontend/src/components/data-manage/DataExportPanel.vue',
    'student-frontend/src/views/FeeManagement.vue',
  ]) {
    if (!/return saved/.test(get(rel))) bad.push(`${rel} 没把 saved 交回弹窗`)
  }
  return bad
}

test('F02-02 接线：取消导出不关弹窗（customExport 结果要回传）', () => {
  assert.deepEqual(customExportProblems(), [])
})

test('变异反证：customExport 改成无条件 close 后，同一接线判据必须报错', () => {
  const dlg = srcOf(EXPORT_DLG)
  const mutated = dlg.replace('if (saved) {\n        reportProgress(100)', 'if (true) {\n        reportProgress(100)')
  assert.notEqual(mutated, dlg, '变异没匹配到 customExport 之后的 saved 守卫')
  assert.ok(customExportProblems({ [EXPORT_DLG]: mutated }).length > 0,
    '同一判据对变异源码必须报错，否则接线判据是假绿')
})

// ---------------------------------------------------------------- F02-06
// 聊天记录导出：失败必须带出后端可读原因。原先这条是 srcOf + assert.match
// （只看源码里有没有写 `err.response.data.error`），把 notifyError 删了也照样绿。
// 这里把 SFC 里的 doExport 抽出来真跑：桩 runTableExport 按需抛错，看真实提示文案。
const CHAT = 'student-frontend/src/components/data-manage/ExportChatDialog.vue'

function runChatExport({ src = srcOf(CHAT), failure = null, saved = '' } = {}) {
  const msgs = { value: [{ id: 1, role: 'user', content: '你好' }] }
  const state = {
    msgs,
    selectedIds: { value: [1] },
    range: { value: 'content' },
    filename: { value: '' },
    exportFormat: { value: 'xlsx' },
    exporting: { value: false },
  }
  const errors = []
  const infos = []
  const success = []
  const emitted = []
  const fn = runFn(src, 'doExport', [
    'msgs', 'selectedIds', 'range', 'filename', 'exportFormat', 'exporting',
    'buildTable', 'notifyInfo', 'notifySuccess', 'notifyError', 'runTableExport',
    'emit', 'FORMAT_LABELS', 'console',
  ], [
    state.msgs, state.selectedIds, state.range, state.filename, state.exportFormat, state.exporting,
    () => ({ columns: ['角色', '内容'], rows: [['用户', '你好']] }),
    (m) => infos.push(m), (m) => success.push(m), (m) => errors.push(m),
    async () => { if (failure) throw failure; return saved },
    (ev, v) => emitted.push([ev, v]),
    { xlsx: 'Excel' },
    { error: () => {} },
  ])
  return { fn, state, errors, infos, success, emitted }
}

function assertCarriesBackendReason({ fn, errors, state }) {
  return (async () => {
    await fn()
    return {
      errors,
      exportingReset: state.exporting.value === false,
    }
  })()
}

test('F02-06 行为：导出失败带出后端 error 字段，并把 exporting 收掉', async () => {
  const err = Object.assign(new Error('Request failed'), { response: { data: { error: '磁盘已满' } } })
  const got = await assertCarriesBackendReason(runChatExport({ failure: err }))
  assert.deepEqual(got.errors, ['导出失败：磁盘已满'],
    '必须把后端原因带出来；只弹「导出失败」等于让用户无从下手')
  assert.equal(got.exportingReset, true, 'finally 必须收掉 exporting，否则按钮永远转圈')
})

test('F02-06 行为：没有后端原因时退回可读兜底，不许把 undefined 打进提示', async () => {
  const got = await assertCarriesBackendReason(runChatExport({ failure: new Error('') }))
  assert.equal(got.errors.length, 1, '失败必须提示一次')
  assert.match(got.errors[0], /^导出失败/)
  assert.doesNotMatch(got.errors[0], /undefined|null|\[object Object\]/,
    '兜底文案不许把未定义值拼进去（用户看到「导出失败：undefined」只会更糊涂）')
})

test('F02-06 行为：保存对话框取消（返回空串）不提示成功、不关弹窗', async () => {
  const { fn, state, success, emitted } = runChatExport({ saved: '' })
  await fn()
  assert.deepEqual(success, [], '取消不是成功，不能弹「已成功导出」')
  assert.deepEqual(emitted, [], '取消后弹窗要留着，便于用户再导一次')
  assert.equal(state.exporting.value, false)
})

test('变异反证：错误分支不再读 response.data.error 后，同一条判据必须不成立', async () => {
  const src = srcOf(CHAT)
  // 只改 doExport 里那一处：同文件读取分支也读 response.data.error，整体 replace 会命中错的那个。
  const mutated = src.replace(
    "const msg = (err && err.response && err.response.data && err.response.data.error) || (err && err.message)\n    notifyError(msg ? '导出失败：'",
    "const msg = ''\n    notifyError(msg ? '导出失败：'",
  )
  assert.notEqual(mutated, src, '变异没匹配到失败原因的读取点')
  const err = Object.assign(new Error('Request failed'), { response: { data: { error: '磁盘已满' } } })
  const got = await assertCarriesBackendReason(runChatExport({ src: mutated, failure: err }))
  assert.notDeepEqual(got.errors, ['导出失败：磁盘已满'],
    '变异后仍带出后端原因，说明判据其实没在看运行时行为')
})
