// 行为归属：本文件四条 AsyncFunction 回放（注入假 deps 真跑提交函数：id 必带、名册外姓名放行建临时学生、手输清掉 id、智能分组只传姓名）+ AST 语义定位；点击链路属 GUI。
// A-016：静态判据改为按语义定位（请求 URL / emit 事件 / 字段后缀），不再绑定函数名、
// 精确标识符与切片窗口；并补真跑函数回放，格式化或改名不再造成假红。
// =========================================================================
// student-ref-frontend-wiring.test.js —— 前端「成员提交口径」（P1-4）
//
// 清单原本的怀疑是「有的传 id、有的传姓名」。逐个读提交点后结论相反：
// 现在的口径已经是「有 id 列的表传 id，没有 id 列的表才传姓名」，
// 所以这一条不改代码，只把这些事实钉成判据，防止以后被改回去。
//
// 三条口径：
//   ① cadre_members（有 student_id 权威列）→ 前端必须传 student_id；
//   ② 名册外姓名放行：id 留空，后端按姓名建临时学生（与值日/座位/分组同口径）；同名多人仍不猜人；
//   ③ group_members（P2-1 起有 student_id）→ 从名册选中时传 id，手输时只传 member_name。
//
// 为什么用源码判据而不是点一遍：这三处都是「有没有带某个字段」的静态事实，
// 起前端跑一遍拿不到比这更强的保证；而漏带的后果是静默的（成员落库但 id 为空）。
// =========================================================================
const path = require('node:path')
const { abs } = require('#testjs/paths')
const fs = require('node:fs')
const test = require('node:test')
const assert = require('node:assert/strict')
const {
  analyze, walk, memberPath, keyName, findFunction, scriptBlocks,
} = require('#testjs/source-scan')
const { extractFunctionDecl, loadBundledEsm } = require('#testjs/units/_mechanism.cjs')

const SRC = abs('student-frontend/src')

const read = (rel) => fs.readFileSync(path.join(SRC, rel), 'utf8')
const scriptOf = (rel) => scriptBlocks(read(rel))
// 对象字面量的具名属性
const prop = (obj, name) => (obj.properties || []).find(
  (p) => p.type === 'ObjectProperty' && keyName(p.key) === name,
) || null
const rangeText = (code, node) => code.slice(node.start, node.end)

// 按「发出了哪个事件」定位函数，不绑定 confirmAdd 这类具体函数名。
function functionEmitting(ast, event) {
  let hit = null
  walk(ast.program, (node) => {
    if (hit || !node.body) return
    if (!['FunctionDeclaration', 'FunctionExpression', 'ArrowFunctionExpression'].includes(node.type)) return
    let emitted = false
    walk(node.body, (inner) => {
      if (inner.type === 'CallExpression' && inner.callee.type === 'Identifier'
        && inner.callee.name === 'emit' && inner.arguments[0]
        && inner.arguments[0].value === event) emitted = true
    })
    if (emitted) hit = node
  })
  return hit ? { node: hit } : null
}

// 按 url 片段在全文件找请求；函数名只是提示，改名/移动函数不再让判据失效。
// 两种调用形态都支持：api({ url, method, data/body }) 与 api(url, { method, body })
function requestInFunction(ast, code, fnName, ...needles) {
  let found = null
  walk(ast.program, (node) => {
    if (node.type !== 'CallExpression' || !node.arguments.length) return
    const first = node.arguments[0]
    let urlNode = null
    let options = null
    if (first.type === 'ObjectExpression') {
      const u = prop(first, 'url')
      if (!u) return null
      urlNode = u.value
      options = first
    } else if (first.type === 'StringLiteral' || first.type === 'TemplateLiteral') {
      urlNode = first
      const o = node.arguments[1]
      if (o && o.type === 'ObjectExpression') options = o
    }
    if (!urlNode || !options) return
    const urlText = rangeText(code, urlNode)
    if (needles.every((n) => urlText.includes(n))
      && (!found || prop(options, 'data') || prop(options, 'body'))) found = options
  })
  return found
}

test('班干部添加成员：请求体带 student_id（不是只发姓名）', () => {
  const code = scriptOf('components/CadreManage.vue')
  // 为什么不用 indexOf('`/cadres/${nodeId}/members`') + 切片到 '})'：
  // 字符串写法（引号/模板串）一变就找不到；而 '})' 会被参数里的对象/箭头提前命中。
  // AST 直接定位 url 含 cadres/members 的请求对象，再看 data 的键。
  const { ast } = analyze(code)
  const req = requestInFunction(ast, code, 'onAddStudentInline', '${nodeId}/members')
  assert.ok(req, '找不到添加担任学生的请求')

  const data = prop(req, 'data')
  assert.ok(data && data.value.type === 'ObjectExpression', '请求应带 data 对象')
  assert.ok(prop(data.value, 'student_id'), '必须把 student_id 一起提交，否则 cadre_members 只能存姓名快照')
  assert.ok(prop(data.value, 'student_name'), '姓名快照也要带（后端会以 students.姓名 为准）')
})

test('班干部添加成员：同名歧义拦在 emit 前，名册外姓名不再拦', () => {
  const code = scriptOf('components/CadreTreeList.vue')
  const { ast } = analyze(code)
  const fn = functionEmitting(ast, 'add-student')
  assert.ok(fn, '找不到发出 add-student 的函数')

  // 同名多人时不能替用户挑人：必须提示并 return，且拦在 emit 之前
  let ambiguous = null
  walk(fn.node, (node) => {
    if (node.type === 'IfStatement' && rangeText(code, node.test).includes('matches.length > 1')) ambiguous = node
  })
  assert.ok(ambiguous, '必须有「同名多人」的歧义分支')
  let hasReturn = false
  let hasError = false
  walk(ambiguous.consequent, (node) => {
    if (node.type === 'ReturnStatement') hasReturn = true
    if (node.type === 'CallExpression' && node.callee.type === 'MemberExpression'
      && node.callee.property.type === 'Identifier' && node.callee.property.name === 'error') hasError = true
  })
  assert.ok(hasReturn, '歧义分支必须 return，不能落下去继续提交')
  assert.ok(hasError, '要告诉用户「请从候选里选」，不能静默失败')

  let emitCall = null
  walk(fn.node, (node) => {
    if (node.type === 'CallExpression' && node.callee.type === 'Identifier' && node.callee.name === 'emit'
      && node.arguments[0] && node.arguments[0].type === 'StringLiteral'
      && node.arguments[0].value === 'add-student') emitCall = node
  })
  assert.ok(emitCall, 'confirmAdd 应 emit add-student')
  assert.ok(emitCall.start > ambiguous.end, 'emit 必须在歧义守卫之后')

  // 名册外姓名已经放行给后端建临时学生，旧的 `if (!student) { ... return }` 拦截不许回来。
  // 注意区分：现在也有 `if (!student) student = ...` 的赋值分支，它不带 return，不能算旧守卫。
  const oldGuards = []
  walk(fn.node, (node) => {
    if (node.type !== 'IfStatement' || node.test.type !== 'UnaryExpression'
      || node.test.operator !== '!' || node.test.argument.type !== 'Identifier'
      || node.test.argument.name !== 'student') return
    let returns = false
    walk(node.consequent, (inner) => { if (inner.type === 'ReturnStatement') returns = true })
    if (returns) oldGuards.push(node)
  })
  assert.equal(oldGuards.length, 0, '名册外姓名应放行建临时学生，不该再拦')
})

test('小组成员提交：从名册选中时带 student_id，手输时只发姓名', () => {
  const code = scriptOf('views/GroupManageView.vue')
  const { ast } = analyze(code)

  // P2-1 之后 group_members 有 student_id 列，「同名两人」只能靠它区分。
  // 两条请求体都必须**有条件地**带上它 —— 无条件带会让手输姓名变成一个空 id。
  // 判据：body.student_id = m._studentId 在文件里恰好出现 2 次（新增 + 编辑），
  // 且每次都在 `if (m._studentId != null)` 的 consequent 里。
  const assigns = []
  const ifs = []
  walk(ast.program, (node) => {
    if (node.type === 'AssignmentExpression' && memberPath(node.left) === 'body.student_id') {
      assigns.push(node)
    }
    if (node.type === 'IfStatement') ifs.push(node)
  })
  assert.ok(assigns.length >= 2, `新增/编辑两条请求体都要补 student_id（实际 ${assigns.length} 处）`)
  for (const a of assigns) {
    const guarded = ifs.some((st) => st.consequent.start <= a.start && a.end <= st.consequent.end
      && /studentId/i.test(rangeText(code, st.test)))
    assert.ok(guarded, 'body.student_id 必须按选中 id 条件补齐（手输时不能发空 id）')
    // @pin student-frontend/src/views/GroupManageView.vue#student_id
    assert.match(memberPath(a.right) || '', /studentId$/i, '补进 body 的应是选中的学生 id')
  }

  // 候选选中时把 id 记到成员对象上；「XXX 临时」伪候选的 id 是哨兵字符串，必须排除
  const fill = findFunction(ast, 'fillCandidate')
  assert.ok(fill, '找不到 fillCandidate')
  let fillAssign = null
  walk(fill.node, (node) => {
    if (node.type === 'AssignmentExpression' && /studentId$/i.test(memberPath(node.left) || '')) fillAssign = node
  })
  assert.ok(fillAssign, '选中候选必须记住学生 id')
  assert.ok(fillAssign.right.type === 'ConditionalExpression', '哨兵 id 必须用条件表达式排除')
  // @pin student-frontend/src/views/GroupManageView.vue#fillCandidate
  assert.match(rangeText(code, fillAssign.right.test), /typeof\s+\w+\.id\s*===\s*'number'/,
    '哨兵 id（__provisional__）不能当学生 id 传')
})

test('小组成员提交：手动改字要丢掉之前选中的 id', () => {
  const code = scriptOf('views/GroupManageView.vue')
  const { ast } = analyze(code)
  const fn = findFunction(ast, 'onMemberInput')
  assert.ok(fn, '找不到成员输入处理')
  // 「选了甲、又把名字改成乙」若不清 id，会存成「乙的名字 + 甲的 id」——
  // 这种错在界面上完全看不出来，只有按 id 反查名册才会发现挂错了人。
  let cleared = false
  walk(fn.node, (node) => {
    if (node.type === 'AssignmentExpression' && memberPath(node.left) === 'm._studentId'
      && node.right.type === 'NullLiteral') cleared = true
  })
  assert.ok(cleared, '重新输入必须清掉旧的选中 id')
})

test('智能分组写回：只传姓名数组（后端负责认人）', () => {
  const code = scriptOf('views/GroupManageView.vue')
  const { ast } = analyze(code)
  const req = requestInFunction(ast, code, 'handleSmartGroupResult', 'apply-grouping')
  assert.ok(req, '找不到智能分组写回请求')

  // 写回体是 JSON.stringify({ groups })；不能顺带塞 student_id
  const body = prop(req, 'body')
  // @pin student-frontend/src/views/GroupManageView.vue#handleSmartGroupResult
  assert.ok(body && body.value.type === 'CallExpression' && memberPath(body.value.callee) === 'JSON.stringify',
    '写回体应是 JSON.stringify(...)')
  const payload = body.value.arguments[0]
  assert.ok(payload && payload.type === 'ObjectExpression', '写回体应是对象')
  assert.ok(prop(payload, 'groups'), '写回体是 { groups }（每组一个姓名数组）')
  assert.ok(!prop(payload, 'student_id'), '智能分组不传 id（写回时后端统一认人）')
})

// ---------------- A-016：真跑提交函数，不再依赖函数名/写法 ----------------
const AsyncFunction = Object.getPrototypeOf(async function () {}).constructor
async function replay(src, name, deps, args = []) {
  const decl = extractFunctionDecl(src, name)
  const names = Object.keys(deps)
  const fn = await new AsyncFunction(...names, `${decl}\nreturn ${name};`)(...Object.values(deps))
  return fn(...args)
}

test('真跑：班干部加人真的把 student_id 放进请求体', async () => {
  const src = read('components/CadreManage.vue')
  const calls = []
  const deps = {
    findNode: () => ({ name: '班长', members: [], max_count: 9 }),
    tree: { value: [] },
    info: () => {},
    api: async (opts) => { calls.push(opts); return { data: { tree: [], id: 1 } } },
    UNDO_KEY: 'group_manage',
    recordUndo: () => {},
    memberRow: () => ({}),
    success: () => {},
    loadTree: async () => {},
    fetchStudents: () => {},
    error: (m) => { throw new Error(m) },
  }
  await replay(src, 'onAddStudentInline', deps, [{ nodeId: 3, student: { id: 42, 姓名: '张三' } }])
  assert.equal(calls.length, 1)
  assert.equal(calls[0].data.student_id, 42, '请求体没带权威 id')
  assert.equal(calls[0].data.student_name, '张三', '姓名快照也要带')

  const broken = src.replace('student_id: student.id || null', 'student_id: null')
  // @pin student-frontend/src/components/CadreManage.vue#onAddStudentInline
  assert.ok(broken !== src, '变异没匹配到 id 字段')
  calls.length = 0
  await replay(broken, 'onAddStudentInline', deps, [{ nodeId: 3, student: { id: 42, 姓名: '张三' } }])
  assert.equal(calls[0].data.student_id, null, '去掉 id 后真发了空 id —— 判据必须抓到')
})

test('真跑：名册外姓名放行建临时学生；把放行改成拦截后判据必须抓到', async () => {
  const src = read('components/CadreTreeList.vue')
  const run = (source) => {
    const emitted = []
    const errs = []
    return replay(source, 'confirmAdd', {
      keyword: { value: '不存在的人' },
      pickedStudent: { value: null },
      props: { allStudents: [{ id: 1, 姓名: '张三' }], node: { id: 9 } },
      editTarget: { value: null },
      editDialogVisible: { value: false },
      useNotification: () => ({ error: (m) => errs.push(m) }),
      closeSuggest: () => {},
      emit: (...a) => emitted.push(a),
    }).then(() => ({ emitted, errs }))
  }
  const normal = await run(src)
  assert.equal(normal.emitted.length, 1, '名册外姓名应放行给后端建临时学生')
  assert.equal(normal.emitted[0][1].student.id, null, 'id 必须留空，让后端走按姓名建档分支')
  assert.equal(normal.emitted[0][1].student.姓名, '不存在的人')
  assert.equal(normal.errs.length, 0, '名册外姓名不该弹「找不到学生」')

  const broken = src.replace('if (!student) student = { id: null, 姓名: name }', 'if (!student) return')
  // @pin student-frontend/src/components/CadreTreeList.vue#confirmAdd
  assert.ok(broken !== src, '变异没匹配到临时学生放行分支')
  const mutated = await run(broken)
  assert.equal(mutated.emitted.length, 0, '把放行改成拦截后真的没发出去 —— 判据必须抓到')
})

test('真跑：选中候选记住 id、手输清掉 id；哨兵 id 不落库', async () => {
  const src = read('views/GroupManageView.vue')
  const member = { member_name: '', _studentId: null }
  const state = { member }
  const deps = {
    suggestState: state,
    closeSuggest: () => { state.member = null },
    commitMember: () => {},
  }
  await replay(src, 'fillCandidate', deps, [{ id: 7, 姓名: '甲' }])
  assert.equal(member._studentId, 7, '真选中后没记住 id')
  state.member = member
  await replay(src, 'fillCandidate', deps, [{ id: '__provisional__', 姓名: '乙临时' }])
  assert.equal(member._studentId, null, '临时候选的哨兵 id 不能当学生 id')

  member._studentId = 7
  await replay(src, 'onMemberInput', {
    suggestState: { visible: false, member: null, index: 0, keyword: '' },
    scheduleSuggest: Object.assign(() => {}, { cancel() {} }),
    nextTick: () => {},
    positionSuggest: () => {},
  }, [member, { currentTarget: {}, target: { value: '丙' } }])
  assert.equal(member._studentId, null, '手动改字后仍留着旧的选中 id')
})

test('真跑：小组提交按是否选中带 id；智能分组写回不带 id', async () => {
  const src = read('views/GroupManageView.vue')
  const payloads = []
  const baseDeps = () => ({
    committingMembers: new Set(),
    buildGroupSnapshot: () => ({}),
    recordGroupStructure: () => {},
    fetchStudents: () => {},
    error: (m) => { throw new Error(m) },
    api: async (url, opts) => { payloads.push(JSON.parse(opts.body)); return { id: 1, undoId: 'u1' } },
  })
  await replay(src, 'doCommitMember', baseDeps(), [{ id: null, _groupId: 5, member_name: '甲', remark: '', _studentId: 9 }])
  assert.equal(payloads[0].student_id, 9, '选中候选时没带 id')
  await replay(src, 'doCommitMember', baseDeps(), [{ id: null, _groupId: 5, member_name: '乙', remark: '', _studentId: null }])
  assert.equal('student_id' in payloads[1], false, '手输姓名不该发空 id')

  payloads.length = 0
  await replay(src, 'handleSmartGroupResult', {
    buildGroupSnapshot: () => ({}),
    api: async (url, opts) => { payloads.push(JSON.parse(opts.body)); return { dimensions: [], undoId: 'u2' } },
    activeDimId: { value: '7' },
    showSmartGroup: { value: true },
    dimensions: { value: [] },
    active: { value: null },
    success: () => {},
    recordGroupStructure: () => {},
    error: (m) => { throw new Error(m) },
  }, [{ groups: [['甲']] }])
  assert.deepEqual(payloads[0].groups, [['甲']])
  assert.equal('student_id' in payloads[0], false, '智能分组写回不该夹带 id')
})

// 临时学生管理弹窗的删除入口：与学生管理表格走同一条级联删除路径。
test('真跑：临时学生删除走级联接口、六类全删并给撤销入口', async () => {
  const src = read('components/dialogs/ProvisionalStudentsDialog.vue')
  const run = (source) => {
    const calls = []
    const notes = []
    const emitted = []
    return replay(source, 'doDelete', {
      axios: {
        post: async (url, body) => {
          calls.push({ url, body })
          return { data: { undoId: 'u1', removed: { student: { 姓名: '李雷' } } } }
        },
      },
      load: async () => {},
      emit: (...a) => emitted.push(a),
      // @pin student-frontend/src/components/dialogs/ProvisionalStudentsDialog.vue#doDelete
      notifyUndo: (msg, fn) => notes.push(['undo', msg, fn]),
      notifySuccess: (msg) => notes.push(['success', msg]),
      notifyError: (m) => { throw new Error(m) },
      undoById: async () => {},
      deletingId: { value: null },
      deleteConfirmOpen: { value: true },
      pendingDelete: { value: { id: 7, 姓名: '李雷', relations: { cadre: 1 } } },
      errMsg: (e) => e.message,
    }).then(() => ({ calls, notes, emitted }))
  }

  const { calls, notes, emitted } = await run(src)
  assert.equal(calls.length, 1, '没发删除请求')
  assert.match(calls[0].url, /\/api\/students\/7\/delete-with-relations/, '必须走级联删除接口，不是裸删学生')
  assert.deepEqual(calls[0].body.relations,
    { leave: true, score: true, seat: true, duty: true, group: true, cadre: true },
    '六类关联必须全删，否则会留下悬空引用')
  assert.equal(notes[0][0], 'undo', '后端给了 undoId 就必须给撤销入口')
  assert.ok(emitted.some((e) => e[0] === 'deleted'), '删完要通知父组件刷新')

  const broken = src.replace('if (undoId) {', 'if (false) {')
  // @pin student-frontend/src/components/dialogs/ProvisionalStudentsDialog.vue#doDelete
  assert.ok(broken !== src, '变异没匹配到撤销分支')
  const mutated = await run(broken)
  assert.equal(mutated.notes[0][0], 'success', '去掉撤销后退化成普通提示 —— 判据必须抓到')
})

test('接线：临时学生弹窗每行有删除按钮，删除确认框绑了带引用明细的文案', () => {
  const src = read('components/dialogs/ProvisionalStudentsDialog.vue')
  // @pin student-frontend/src/components/dialogs/ProvisionalStudentsDialog.vue#askDelete
  assert.match(src, /@click="askDelete\(s\)"/, '每行必须有删除入口')
  // @pin student-frontend/src/components/dialogs/ProvisionalStudentsDialog.vue#deleteMessage
  assert.match(src, /:message="deleteMessage"/, '确认框必须用带引用明细的文案')
  // @pin student-frontend/src/components/dialogs/ProvisionalStudentsDialog.vue#deleteMessage
  assert.match(src, /studentDeleteMessage\(s\['姓名'\], s\.relations\)/, '文案必须走共用单源')
})

// 删除确认文案：真跑共用函数 + 变异反证，再钉两处都接了它。
test('真跑：删除确认文案逐行列影响并写明两个撤销途径', async () => {
  const MOD = 'student-frontend/src/utils/studentDeleteMessage.js'
  const { studentDeleteMessage } = await loadBundledEsm(MOD)
  const msg = studentDeleteMessage('张三', { leave: 2, cadre: 1 })
  assert.match(msg, /删除「张三」，会删除以下和该学生有关系的记录/)
  assert.match(msg, /可在提示条里或设置页的更改审查撤销/)
  assert.match(msg, /- 2 条请假记录/)
  assert.match(msg, /- 1 个班干部职务/)
  assert.equal(msg.split('\n').length, 3, '两类引用必须各占一行，不能挤成一句')
  assert.equal(studentDeleteMessage('李四', {}), '确定删除「李四」吗？', '无引用时短文案')
  assert.equal(studentDeleteMessage(null, {}), '确定删除「该学生」吗？', '姓名缺失要兜底')

  const mutated = await loadBundledEsm(MOD, (s) => s.replace('if (r.leave)', 'if (false)'))
  const bad = mutated.studentDeleteMessage('张三', { leave: 2, cadre: 1 })
  assert.doesNotMatch(bad, /请假记录/, '去掉一类引用后判据必须红')
})

test('接线：临时学生弹窗与学生管理删除都走同一份文案', () => {
  const dlg = read('components/dialogs/ProvisionalStudentsDialog.vue')
  const view = read('views/ClassroomView.vue')
  // @pin student-frontend/src/utils/studentDeleteMessage.js#studentDeleteMessage
  assert.match(dlg, /studentDeleteMessage\(s\['姓名'\], s\.relations\)/, '临时学生弹窗未接共用文案')
  // @pin student-frontend/src/utils/studentDeleteMessage.js#studentDeleteMessage
  assert.match(view, /studentDeleteMessage\(student\?\.\['姓名'\], rel\)/, '学生管理删除未接共用文案')
  // @pin student-frontend/src/utils/studentDeleteMessage.js#studentDeleteMessage
  assert.doesNotMatch(view, /将同时删除 \$\{parts\.join/, '学生管理旧的一行式文案还在')
})
