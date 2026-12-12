// V9 测试守卫批次：静态/副本变异判据为旁证；真行为覆盖见 logout-quiet-window.behavior.test.js 与 ai-read-scope-gate.test.js 的 loadMutated 范式。
// =========================================================================
// shape-errors.test.js —— 响应形状 / 失败与空结果区分（v8 审查 B-5）
//
// 覆盖：F06-03（关联预览失败不得当无关联）、K01-14（DB_LOCKED → 401）、
//       K03-01/02/03（不存在 id 必须 404）、Q2-07（座位快照带 types）。
// 变异反证：把 catch 改回空吞 / 去掉 changes 判 0 / 快照退回纯数组，本文件必须红。
// =========================================================================
const test = require('node:test')
const { read, abs } = require('#testjs/paths')
const assert = require('node:assert/strict')
const path = require('node:path')
const fs = require('node:fs')
const { analyzeSfc, extractFunctionDecl, loadMutated, loadBundledEsm, fakeRes } = require('#testjs/units/_mechanism.cjs')

// 真编译变异版 publicToolError（零依赖纯模块，Module._compile 真执行），
// 用来证明 K02-05 的脱敏判据对「正则被改窄」敏感，不是只钉了写法。
const PTE = 'student-backend/utils/publicToolError.js'
const loadPteMutant = (transform) => loadMutated(PTE, transform)


// F06-03 真跑：把 deleteStudent 真抽出来，注入假的 axios（get 抛错）/notifyError，
// 断言预览失败时提示用户并**中止**（不发 DELETE / POST）。变异反证摘掉 catch 的
// return → 会继续走 rel.total=0 的直删分支 → 判据红。
const { extractFunctionInner } = require('#testjs/units/_mechanism.cjs')
const CLASSROOM = 'student-frontend/src/views/ClassroomView.vue'
function loadDeleteStudent(appSrc = read(CLASSROOM)) {
  const body = extractFunctionInner(appSrc, 'deleteStudent')
  const calls = { notified: [], deleted: [], posted: [] }
  const axios = {
    get: async () => { throw new Error('network down') },
    delete: async (url) => { calls.deleted.push(url); return { data: {} } },
    post: async (url) => { calls.posted.push(url); return { data: {} } },
  }
  const deps = {
    selectedCount: { value: 0 },
    selectedRowKeys: { value: [] },
    onBatchDelete: () => {},
    axios,
    API_BASE: '/api',
    notifyError: (m) => calls.notified.push(m),
    // 下列只在「摘掉 return 后误走直删分支」时才用到，补最小替身让变异反证跑到 axios.delete
    students: { value: [] },
    dynamicTable: { value: null },
    fetchStudents: async () => {},
    recordRowDelete: async () => null,
    notifyUndo: () => {},
    notifySuccess: () => {},
    showAlert: () => {},
  }
  const run = new Function(...Object.keys(deps),
    `return async function deleteStudent(id) {\n${body}\n};`)(...Object.values(deps))
  return { run, calls }
}

test('[行为·F06-03] 关联预览失败要提示并中止，不能当「无关联」直删', async () => {
  const { run, calls } = loadDeleteStudent()
  await run(1)
  assert.ok(calls.notified.length >= 1, '必须提示用户关联信息读取失败')
  assert.match(calls.notified[0], /关联信息读取失败/, '提示要说明是关联预览失败')
  assert.deepEqual(calls.deleted, [], '预览失败不得直接发 DELETE')
  assert.deepEqual(calls.posted, [], '预览失败不得发级联 POST')
})

test('[变异反证·F06-03] 摘掉 catch 的 return 后，同一用例必须红', async () => {
  const norm = read(CLASSROOM).replace(/\r\n/g, '\n')
  const broken = norm.replace(
    "    notifyError(msg ? '关联信息读取失败：' + msg : '关联信息暂时无法读取，请稍后重试')\n    return\n  }",
    "    notifyError(msg ? '关联信息读取失败：' + msg : '关联信息暂时无法读取，请稍后重试')\n  }",
  )
  assert.notEqual(broken, norm, '变异未匹配：F06-03 catch 源码写法变了，需同步更新变异串')
  const { run, calls } = loadDeleteStudent(broken)
  await run(1)
  assert.ok(calls.deleted.length >= 1, '守卫被摘后会走直删分支 —— 判据必须抓到这个症状')
})

// K01-14 真跑：把 resolveExportKeying 真抽出来，注入假的 dbManager（exportBundle 抛
// DB_LOCKED）与无密码 user，断言归一成 401 + code=DB_LOCKED，而不是漏成通用 500。
// 变异反证摘掉归一分支 → 异常直接抛到调用方 → 判据红。
const ACCOUNT = 'student-backend/routes/account.js'
function loadResolveKeying(exportErr, appSrc = read(ACCOUNT)) {
  const body = extractFunctionInner(appSrc, 'resolveExportKeying')
  const dbManager = {
    exportBundle: () => { throw exportErr },
    newPrivacySalt: () => 'salt',
    SCRYPT_PARAMS: {},
    serializeScryptParams: () => '',
    wrapKeyByPrivacySecret: () => 'wrapped',
  }
  const deps = { dbManager, bcryptCompare: async () => true, exportPasswordError: () => null }
  // 原函数签名是解构参数 ({ slug, user, password, encrypt, dbPassword })，抽出的 body
  // 引用的是裸变量，包装时要还原这层解构。
  const run = new Function(...Object.keys(deps),
    `return async function resolveExportKeying({ slug, user, password, encrypt, dbPassword }) {\n${body}\n};`)(...Object.values(deps))
  return run
}
const userNoPwd = { password: '' }
const argExport = { slug: 's', user: userNoPwd, encrypt: '0', password: '', dbPassword: '' }

test('[行为·K01-14] exportBundle 抛 DB_LOCKED → 归一成 401 + code', async () => {
  const run = loadResolveKeying(Object.assign(new Error('已锁定'), { code: 'DB_LOCKED' }))
  const out = await run(argExport)
  assert.equal(out.status, 401, 'DB_LOCKED 必须是 401，不能漏成通用 500')
  assert.equal(out.code, 'DB_LOCKED')
  assert.match(out.error, /重新登录/, '文案要引导用户重新登录')

  // 中文「已锁定」文案（无 code）同样归一
  const run2 = loadResolveKeying(new Error('数据库已锁定'))
  assert.equal((await run2(argExport)).status, 401)
})

test('[行为·K01-14] 非 DB_LOCKED 异常照常抛出（不误吞）', async () => {
  const run = loadResolveKeying(Object.assign(new Error('disk error'), { code: 'EIO' }))
  await assert.rejects(() => run(argExport), /disk error/, '非锁定异常不能被归一吞掉')
})

test('[变异反证·K01-14] 摘掉 DB_LOCKED 归一分支后，同一用例必须红', async () => {
  const norm = read(ACCOUNT).replace(/\r\n/g, '\n')
  const broken = norm.replace(
    "    if (err && (err.code === 'DB_LOCKED' || /已锁定/.test(String(err.message || '')))) {\n      return { error: '数据库已锁定，请重新登录', status: 401, code: 'DB_LOCKED' };\n    }\n    throw err;",
    "    throw err;",
  )
  assert.notEqual(broken, norm, '变异未匹配：K01-14 归一分支源码写法变了，需同步更新变异串')
  const run = loadResolveKeying(Object.assign(new Error('已锁定'), { code: 'DB_LOCKED' }), broken)
  await assert.rejects(() => run(argExport), /已锁定/, '守卫被摘后 DB_LOCKED 会抛到调用方 —— 判据必须抓到')
})

test('K03-01/02/03：按 id 写/删不存在时必须 404', () => {
  // V9-2-5：buildUpdate/removeById 移进 writeWithUndo 事务（见 () => buildUpdate(...)），
  // 前缀不再是 const result =，但「用 buildUpdate 写 + changes===0→404」两要素不变。
  const scores = read('student-backend/routes/scores.js')
  assert.match(scores, /=> buildUpdate\('score_records', row, req\.params\.id\),[\s\S]*?changes === 0\) return res\.status\(404\)/)

  const leaves = read('student-backend/routes/leaves.js')
  assert.match(leaves, /=> buildUpdate\('leave_records', row, req\.params\.id\),[\s\S]*?changes === 0\) return res\.status\(404\)/)
  assert.match(leaves, /=> leaveStore\.removeById\([\s\S]*?changes === 0\) return res\.status\(404\)/)

  const cadres = read('student-backend/routes/cadres.js')
  // V9-2-5：删除移进 writeWithUndo 事务，404 改为 findMember 预检 + 事务内 changes===0 双保险
  assert.match(cadres, /const existing = cadreStore\.findMember\(id\);[\s\S]*?res\.status\(404\)/)
  const cadreStore = read('student-backend/services/cadreStore.js')
  assert.match(cadreStore, /function deleteMember\(id\) \{[\s\S]*?return db\.prepare\('DELETE FROM cadre_members/)
})

// X1-03 真跑：把 installIpcGuard 真抽出来，注入假 ipcMain + 假的 checkSender（始终拒绝），
// 注册一个 handle 后用未授权 event 调用，断言**抛错**（对应 invoke 的 reject）。
// 变异反证把 handle 里的 throw 改成 return undefined → 判据红。
const IPC_AUTH = 'electron/main/main.ipc-auth.js'
function loadIpcGuard(appSrc = read(IPC_AUTH), authorized = false) {
  const body = extractFunctionInner(appSrc, 'installIpcGuard')
  const handlers = {}
  const ipcMain = {
    handle: (ch, fn) => { handlers['h:' + ch] = fn },
    on: (ch, fn) => { handlers['o:' + ch] = fn },
    once: (ch, fn) => { handlers['n:' + ch] = fn },
  }
  const deps = {
    require: (name) => {
      if (name !== 'electron') throw new Error('unexpected require ' + name)
      return { ipcMain }
    },
    checkSender: () => authorized,
    guardInstalled: { value: false },
  }
  // guardInstalled 是模块级 let，抽取后用一个对象代替；body 里读/写都要适配
  const patched = body.replace(/\bguardInstalled\b/g, 'guardInstalled.value')
  const run = new Function(...Object.keys(deps),
    `return function installIpcGuard() {\n${patched}\n};`)(...Object.values(deps))
  return { run, handlers, deps }
}

test('[行为·X1-03] invoke 通道未授权时 reject（抛错），不能 resolve(undefined)', () => {
  const g = loadIpcGuard()
  g.run() // installIpcGuard 把假 ipcMain.handle 换成带校验的包装版
  g.deps.require('electron').ipcMain.handle('x', () => 'SECRET')
  assert.throws(() => g.handlers['h:x']({}), /IPC 通道未授权/,
    'invoke 拒绝必须抛错（渲染层拿到 reject），不能静默 resolve')
})

test('[行为·X1-03] 授权通过时正常调用 listener', () => {
  const g = loadIpcGuard(read(IPC_AUTH), true)
  g.run()
  const fakeIpc = g.deps.require('electron').ipcMain
  fakeIpc.handle('x', () => 'OK')
  assert.equal(g.handlers['h:x']({}), 'OK')
})

test('[变异反证·X1-03] handle 拒绝改成 return undefined 后，同一用例必须红', () => {
  const norm = read(IPC_AUTH).replace(/\r\n/g, '\n')
  const broken = norm.replace(
    "      if (!checkSender(channel, event)) throw new Error('IPC 通道未授权')",
    "      if (!checkSender(channel, event)) return undefined",
  )
  assert.notEqual(broken, norm, '变异未匹配：X1-03 守卫写法变了，需同步更新变异串')
  const g = loadIpcGuard(broken)
  g.run()
  const fakeIpc = g.deps.require('electron').ipcMain
  fakeIpc.handle('x', () => 'SECRET')
  assert.doesNotThrow(() => g.handlers['h:x']({}), '守卫被改成静默返回 —— 判据必须抓到')
})

// X3-02 真跑：把两处写函数从 SFC 抽出，注入假 api 捕获真正发出去的请求体。
// 原四条源码正则只钉「没写 JSON.stringify(addDimForm/form)」，改成展开字段后再
// spread 一个 name_rule 照样绿；真跑直接看 body 的键，派不上用场的规则上送即红。
const GROUP_MANAGE = 'student-frontend/src/views/GroupManageView.vue'
function loadDimWriters(appSrc = read(GROUP_MANAGE)) {
  const calls = []
  const api = async (url, opts) => {
    calls.push({ url, method: opts.method, body: JSON.parse(opts.body) })
    return { id: 'd1', undoId: 'u1', undoIds: [] }
  }
  const noop = () => {}
  const addDimForm = {
    name: '宿舍管理', leader_title: '舍长', members_per_group: 4,
    group_count: 2, name_rule: 'num',
  }
  const form = {
    name: '新维度名', leader_title: '新称呼', members_per_group: 4,
    group_count: 2, male_group_count: 1, female_group_count: 1, name_rule: 'prefix_cn',
  }
  const shared = {
    api, error: noop, success: noop,
    showAddDim: { value: false }, showSettings: { value: false },
    activeDimId: { value: 'd1' },
    active: { value: { dimension: { id: 'd1', name: '旧名', leader_title: '旧称呼' }, groups: [] } },
    buildGroupSnapshot: () => ({}),
    recordGroupUndo: noop, recordUndoSpec: noop, recordGroupStructure: noop,
    selectDim: async () => true, applyAddDimNames: async () => {},
    // 撤销文案的中文字段映射（GroupManageView 内的同文件辅助函数）：
    // 抽出 doSaveSettings 单独编译时它属于外部依赖，不注入就会 ReferenceError → 一次请求都发不出
    undoCellLabel: (field, old, val) => `${field}：「${old}」→「${val}」`,
  }
  const load = (name, args, extra) => {
    const deps = { ...shared, ...extra }
    const body = extractFunctionInner(appSrc, name)
    const run = new Function(...Object.keys(deps),
      `return async function ${name}(${args.join(',')}) {\n${body}\n};`)(...Object.values(deps))
    return run
  }
  return {
    calls, form,
    submitAddDim: load('submitAddDim', [], { addDimForm }),
    doSaveSettings: load('doSaveSettings', ['form', 'names'], { form }),
  }
}

test('[行为·X3-02] 新增维度请求体不含后端没有的 name_rule', async () => {
  const { calls, submitAddDim } = loadDimWriters()
  await submitAddDim()
  assert.equal(calls.length, 1, '必须真的发出一次请求')
  assert.equal(calls[0].url, '/dimensions')
  assert.equal(calls[0].method, 'POST')
  assert.ok(!('name_rule' in calls[0].body), 'name_rule 是前端命名规则，后端没有这一列')
  assert.equal(calls[0].body.name, '宿舍管理')
  assert.equal(calls[0].body.leader_title, '舍长')
  assert.equal(calls[0].body.members_per_group, 4)
  assert.equal(calls[0].body.group_count, 2)
})

test('[行为·X3-02] 保存维度设置请求体不含后端没有的 name_rule', async () => {
  const { calls, form, doSaveSettings } = loadDimWriters()
  await doSaveSettings(form, [])
  assert.equal(calls.length, 1, '必须真的发出一次请求')
  assert.equal(calls[0].url, '/dimensions/d1')
  assert.equal(calls[0].method, 'PUT')
  assert.ok(!('name_rule' in calls[0].body), 'name_rule 只用于前端生成组名')
  assert.equal(calls[0].body.name, '新维度名')
  assert.equal(calls[0].body.leader_title, '新称呼')
  assert.equal(calls[0].body.male_group_count, 1)
  assert.ok(Array.isArray(calls[0].body._undoSpecs), '结构快照 spec 仍要随写请求发出')
})

test('[变异反证·X3-02] 请求体退回整对象上送后，两条判据必须红', async () => {
  const norm = read(GROUP_MANAGE).replace(/\r\n/g, '\n')
  const brokenAdd = norm.replace(
    '{ name: addDimForm.name, leader_title: addDimForm.leader_title, members_per_group: addDimForm.members_per_group, group_count: addDimForm.group_count }',
    'addDimForm',
  )
  const brokenSave = norm.replace(
    '{ name: form.name, leader_title: form.leader_title, members_per_group: form.members_per_group, group_count: form.group_count, male_group_count: form.male_group_count, female_group_count: form.female_group_count, groupRenames, _undoSpecs: undoSpecs }',
    '{ ...form, groupRenames, _undoSpecs: undoSpecs }',
  )
  assert.notEqual(brokenAdd, norm, '变异未匹配：X3-02 新增维度请求体写法变了')
  assert.notEqual(brokenSave, norm, '变异未匹配：X3-02 保存设置请求体写法变了')

  const a = loadDimWriters(brokenAdd)
  await a.submitAddDim()
  assert.ok('name_rule' in a.calls[0].body, '整对象上送会把 name_rule 带给后端 —— 判据必须抓到')

  const b = loadDimWriters(brokenSave)
  await b.doSaveSettings(b.form, [])
  assert.ok('name_rule' in b.calls[0].body, '展开 form 时混入 name_rule —— 判据必须抓到')
})

// F07-05 改成真跑：上面那条源码正则只钉「写了 slice」，把 dayCount 改成别的数、
// 或者在别的分支提前 return 都照样绿。这里真加载模块并喂超长行。
async function adjustOf(transform) {
  const mod = await loadBundledEsm('student-frontend/src/views/ScheduleView/ScheduleView.common.js', transform)
  return mod.useScheduleCommon({}, { SECTION_NAMES: {} }).adjustCells
}

test('F07-05 行为：课表 dayCount 缩短后，超长行的悬空列必须裁掉', async () => {
  const adjust = await adjustOf(null)
  const settings = {
    sections: { morning: [{ type: 'lesson' }, { type: 'lesson' }] },
    days: ['周一', '周二'],
  }
  const cells = [
    [{ course: '语文' }, { course: '数学' }, { course: '悬空列' }],
    [{ course: '英语' }, { course: '物理' }, { course: '另一悬空列' }],
  ]
  const out = adjust(cells, settings)
  assert.equal(out.length, 2)
  for (const row of out) {
    assert.equal(row.length, 2, '多出来的列必须裁掉，否则导出/AI 仍读得到渲染层看不到的内容')
  }
  assert.equal(out[0].map((c) => c.course).join(','), '语文,数学')
  const short = adjust([[{ course: '语文' }]], settings)
  assert.equal(short.length, 2)
  assert.equal(short[1].length, 2)
})

test('F07-05 变异反证：去掉裁列分支后，同一行为判据必须红', async () => {
  const adjust = await adjustOf((src) => {
    const anchor = 'return row.slice(0, dayCount);'
    if (!src.includes(anchor)) throw new Error('变异锚点未命中')
    return src.replace(anchor, 'return row;')
  })
  const out = adjust([[{ course: '语文' }, { course: '数学' }, { course: '悬空列' }]], {
    sections: { morning: [{ type: 'lesson' }, { type: 'lesson' }] }, days: ['周一', '周二'],
  })
  assert.equal(out[0].length, 3, '裁列分支拿掉后必须观察到悬空列还在，否则判据是假绿')
})

// F07-03 改成真跑：把 .vue 里的两个交换函数按 AST 抽出，注入假的 weights/types ref 执行。
// 原来那条正则只钉「写了 AISLE/BLANK 判断」，把 CELL.BLANK 改成别的常量照样绿。
function swapFns(deps) {
  const src = read('student-frontend/src/views/SeatView.vue')
  const { code } = analyzeSfc(src)
  const out = {}
  for (const name of ['onWeightSwapRows', 'onWeightSwapColumns']) {
    const decl = extractFunctionDecl(code, name)
    out[name] = new Function('weightWeights', 'weightTypes', 'CELL', 'recordGridSnapshotUndo', 'saveWeight',
      `const ${name} = ${decl}; return ${name};`).apply(null, deps)
  }
  return out
}

function swapCtx(types) {
  const state = {
    weights: [[1, 2, 3], [4, 5, 6], [7, 8, 9]],
    calls: 0,
  }
  const weightWeights = { get value() { return state.weights }, set value(v) { state.weights = v } }
  const weightTypes = { value: types }
  const CELL = { AISLE: 'aisle', BLANK: 'blank' }
  return {
    state,
    deps: [weightWeights, weightTypes, CELL, () => { state.calls += 1 }, () => {}],
  }
}

test('F07-03 行为：含走廊或空位格的行/列都不可交换', () => {
  // 正常行列可交换：把第 1 行移到第 2 行后（移动语义）首列应变成 [4,1,7]
  const ok = swapCtx([['seat', 'seat', 'seat'], ['seat', 'seat', 'seat'], ['seat', 'seat', 'seat']])
  const okFn = swapFns(ok.deps)
  okFn.onWeightSwapRows(1, 2)
  assert.deepEqual(ok.state.weights.map((r) => r[0]), [4, 1, 7], '正常行交换应该生效')

  // 含走廊的行不能动
  const aisle = swapCtx([['seat', 'seat', 'seat'], ['aisle', 'seat', 'seat'], ['seat', 'seat', 'seat']])
  swapFns(aisle.deps).onWeightSwapRows(1, 2)
  assert.deepEqual(aisle.state.weights.map((r) => r[0]), [1, 4, 7], '走廊行参与交换会把权重搬到走廊上')

  // 含空位格的行也不能动（F07-03 的残留点：只挡走廊不够）
  const blank = swapCtx([['seat', 'seat', 'seat'], ['seat', 'blank', 'seat'], ['seat', 'seat', 'seat']])
  swapFns(blank.deps).onWeightSwapRows(1, 2)
  assert.deepEqual(blank.state.weights.map((r) => r[0]), [1, 4, 7], '空位格行参与交换会残留权重')

  // 列同理：第 1 列含空位格时，交换 0↔1 必须整体不动
  const col = swapCtx([['seat', 'blank', 'seat'], ['seat', 'seat', 'seat'], ['seat', 'seat', 'seat']])
  swapFns(col.deps).onWeightSwapColumns(0, 1)
  assert.deepEqual(col.state.weights[0], [1, 2, 3], '含空位格的列参与交换后权重错位')
})

// K02-05 的判据函数：喂一批错误文案，断言「业务原文保留 / 内部细节脱敏」。
// 真实现与变异体共用同一个判据，才能证明判据对脱敏逻辑敏感。
function pteGuard(publicToolError) {
  assert.equal(publicToolError('未找到该数据表'), '未找到该数据表', '业务错误必须原样保留')
  // 样本刻意只含状态字、不含「no such table / constraint failed」这类结构文案：
  // 后者现在由 publicToolError 的独立分支兜住，混在一起就测不出「SQLITE_ 分支被删」
  // 这个变异（V9-K02-06 加宽正则后发现的判据耦合）。
  assert.match(publicToolError('SQLITE_BUSY: database is locked'), /内部错误/, 'SQL 状态字要脱敏')
  assert.match(publicToolError('ENOENT: no such file, open C:\\Users\\a\\db.sqlite'), /内部错误/, '路径要脱敏')
  assert.match(publicToolError('    at foo (D:\\app\\x.js:10:3)'), /内部错误/, '堆栈要脱敏')
}

test('K02-05 MCP 工具错误对外脱敏，业务错误保留（真跑纯模块）', () => {
  // 真跑零依赖纯模块，不再 require 会拉起 dbManager 的 mcp.server
  const { publicToolError } = require(abs(PTE))
  pteGuard(publicToolError)
})

test('K02-05 变异反证一：正则删掉 SQLITE_ 分支后，SQL 状态字不再脱敏 → 判据红', () => {
  // @pin student-backend/utils/publicToolError.js#INTERNAL_DETAIL_RE
  const broken = loadPteMutant((s) => s.replace('(SQLITE_|ENOENT', '(ENOENT'))
  assert.throws(() => pteGuard(broken.publicToolError), /SQL 状态字要脱敏/,
    '正则被改窄还判绿 = 脱敏判据是假绿')
})

test('K02-05 变异反证二：脱敏函数改成原样返回 → 判据红', () => {
  // @pin student-backend/utils/publicToolError.js#publicToolError
  const broken = loadPteMutant((s) => s.replace(
    'return INTERNAL_DETAIL_RE.test(m) ? \'工具执行失败（内部错误，详情见应用日志）\' : m',
    'return m'
  ))
  assert.throws(() => pteGuard(broken.publicToolError), /内部错误|脱敏/,
    '去掉脱敏还判绿 = 判据是假绿')
})

// V10-SE 家族（A-008 activities.js / A-009 ai.conversations.js）共用根因：
// 路由 catch 一律 `400 + err.message`，原生异常细节外泄；统一改走 sendError 后，
// 带 status=400 的业务校验错误保留原文案，原生异常回 500 通用文案 + 日志。
// 这里真跑 sendError，并用 loadMutated 把分层改回裸抛做变异反证。
const SEND_ERROR = 'student-backend/utils/sendError.js'
function routeErrorGuard(sendError) {
  const quiet = console.error
  console.error = () => {}
  try {
    const business = Object.assign(new Error('第 2 行缺少「主题」'), { status: 400 })
    const r1 = fakeRes()
    sendError(r1.res, business, { method: 'POST', originalUrl: '/api/activities/import' })
    assert.equal(r1.calls.status[0], 400, '业务校验错误必须回 400')
    assert.equal(r1.calls.json[0].error, '第 2 行缺少「主题」', '业务文案必须原样保留')

    const native = new Error('SQLITE_ERROR: no such table: activities')
    const r2 = fakeRes()
    sendError(r2.res, native, { method: 'POST', originalUrl: '/api/activities' })
    assert.equal(r2.calls.status[0], 500, '原生异常必须回 500')
    assert.equal(r2.calls.json[0].error, '服务器内部错误，请查看日志后重试', '原生异常只回通用文案')
    assert.doesNotMatch(r2.calls.json[0].error, /SQLITE_|no such table/, '内部细节不得外泄')
  } finally {
    console.error = quiet
  }
}

test('V10-SE-02/04 统一错误出口真跑：4xx 保留业务文案，5xx 脱敏', () => {
  // @pin student-backend/utils/sendError.js#sendError
  const { sendError } = require(abs(SEND_ERROR))
  routeErrorGuard(sendError)
})

test('V10-SE-02/04 变异反证：sendError 改回裸抛 err.message → 判据红', () => {
  // @pin student-backend/utils/sendError.js#sendError
  const broken = loadMutated(SEND_ERROR, (s) => s.replace(
    "errorResponse(err, req || { method: '', originalUrl: '' }, res, () => {})",
    "res.status(500).json({ error: err.message })"
  ))
  assert.throws(() => routeErrorGuard(broken.sendError), /业务校验错误必须回 400|内部细节不得外泄|业务文案必须原样保留/,
    '错误出口改回裸抛还判绿 = 分层判据是假绿')
})

// ---- V9-U01-10：错误信封形状不再只验选定端点，改为自动枚举全部路由 ----
// 新增一个端点若写了裸 5xx/4xx + err.message，不需要改这个文件就会红。
function collectRoutes(dir, out = []) {
  for (const e of fs.readdirSync(abs(dir), { withFileTypes: true })) {
    const rel = `${dir}/${e.name}`
    if (e.isDirectory()) collectRoutes(rel, out)
    else if (e.name.endsWith('.js') && !e.name.endsWith('.test.js')) out.push(rel)
  }
  return out
}

// 只盯「固定 status 数字 + error 里带 err.message」的裸泄漏；
// `res.status(err.status)` 这种带业务 status 的（SeatWriteError）不算，
// 经 publicToolError / sendError / clientError / userError 脱敏的也不算。
const SAFE_ERROR_WRAP = /(publicToolError|sendError|clientError|userError)\s*\(/
function nakedErrorEnvelopes(src) {
  const re = /res\.status\(\s*[45]\d{2}\s*\)\s*\.json\(\s*\{[^}]*?\b(?:err|e|error)\.message\b/g
  return [...src.matchAll(re)]
    .map((m) => m[0].replace(/\s+/g, ' '))
    .filter((hit) => !SAFE_ERROR_WRAP.test(hit))
}

test('V9-U01-10 全量路由：任何新增端点都不许裸抛内部错误文案', () => {
  const files = collectRoutes('student-backend/routes')
  assert.ok(files.length > 30, `路由文件枚举异常：只有 ${files.length} 个`)
  const leaks = []
  for (const rel of files) {
    const src = read(rel)
    for (const hit of nakedErrorEnvelopes(src)) leaks.push(`${rel}: ${hit}`)
  }
  assert.deepEqual(leaks, [], leaks.join('\n'))
})

test('V9-U01-10 变异反证：新增一个裸错误端点必须自动回红', () => {
  const fake = `router.get('/new-endpoint', async (req, res) => {
  try { await doThing() } catch (err) {
    return res.status(500).json({ error: err.message })
  }
})`
  assert.deepEqual(nakedErrorEnvelopes(fake).length, 1, '新增端点的裸错误出口必须被枚举判据抓到')
  const ok = `router.get('/new-endpoint', async (req, res) => {
  try { await doThing() } catch (err) { return sendError(res, err, req) }
})`
  assert.deepEqual(nakedErrorEnvelopes(ok), [], '走统一出口的端点不该被误报')
})

test('Q2-07 座位整块快照必须带 types（否则撤销无法回写几何）', () => {
  const src = read('student-frontend/src/views/SeatView.vue')
  // @pin student-frontend/src/views/SeatView.vue#gridSnapshotOf
  assert.match(src, /function gridSnapshotOf\(grid\)/)
  assert.match(src, /types: \(grid\.types\.value \|\| \[\]\)\.map/)
  const calls = src.match(/recordGridSnapshotUndo\('座位表'[\s\S]{0,220}?\)/g) || []
  assert.ok(calls.length >= 4, `四处整块登记都要用快照对象，实际 ${calls.length}`)
  for (const c of calls) {
    assert.doesNotMatch(c, /before, next, '从表格导入'/, '不能退回只传 seats 数组')
    assert.doesNotMatch(c, /before, nextSeats, '智能排表'/, '不能退回只传 seats 数组')
  }
})
