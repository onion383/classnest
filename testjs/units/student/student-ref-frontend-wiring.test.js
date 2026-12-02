// 行为归属：本文件四条 AsyncFunction 回放（注入假 deps 真跑提交函数：id 必带、名册无名不发请求、手输清掉 id、智能分组只传姓名）+ AST 语义定位；点击链路属 GUI。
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
//   ② 名册里找不到人时**不发请求**（不能把 undefined 当 id 发过去，后端会当成「仅姓名成员」）；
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
const { extractFunctionDecl } = require('#testjs/units/_mechanism.cjs')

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

test('班干部添加成员：名册里找不到这个人时不发请求', () => {
  const code = scriptOf('components/CadreTreeList.vue')
  const { ast } = analyze(code)
  const fn = functionEmitting(ast, 'add-student')
  assert.ok(fn, '找不到发出 add-student 的函数')

  let guard = null
  walk(fn.node, (node) => {
    if (node.type === 'IfStatement' && node.test.type === 'UnaryExpression'
      && node.test.operator === '!' && node.test.argument.type === 'Identifier'
      && node.test.argument.name === 'student') guard = node
  })
  assert.ok(guard, '必须有「找不到学生」的分支')

  // 守卫分支里必须 return（不能落下去继续提交）、且要告诉用户
  let hasReturn = false
  let hasError = false
  walk(guard.consequent, (node) => {
    if (node.type === 'ReturnStatement') hasReturn = true
    if (node.type === 'CallExpression') {
      if (node.callee.type === 'Identifier' && node.callee.name === 'error') hasError = true
      if (node.callee.type === 'MemberExpression' && node.callee.property.type === 'Identifier'
        && node.callee.property.name === 'error') hasError = true
    }
  })
  assert.ok(hasReturn, '守卫分支必须 return，不能落下去继续提交')
  assert.ok(hasError, '要告诉用户「请从候选里选」，不能静默失败')

  let emitCall = null
  walk(fn.node, (node) => {
    if (node.type === 'CallExpression' && node.callee.type === 'Identifier' && node.callee.name === 'emit'
      && node.arguments[0] && node.arguments[0].type === 'StringLiteral'
      && node.arguments[0].value === 'add-student') emitCall = node
  })
  assert.ok(emitCall, 'confirmAdd 应 emit add-student')
  assert.ok(emitCall.start > guard.end, 'emit 必须在守卫之后 —— 否则会带着 undefined 的 id 提交')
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
    error: (m) => { throw new Error(m) },
  }
  await replay(src, 'onAddStudentInline', deps, [{ nodeId: 3, student: { id: 42, 姓名: '张三' } }])
  assert.equal(calls.length, 1)
  assert.equal(calls[0].data.student_id, 42, '请求体没带权威 id')
  assert.equal(calls[0].data.student_name, '张三', '姓名快照也要带')

  const broken = src.replace('student_id: student.id', 'student_id: null')
  // @pin student-frontend/src/components/CadreManage.vue#onAddStudentInline
  assert.ok(broken !== src, '变异没匹配到 id 字段')
  calls.length = 0
  await replay(broken, 'onAddStudentInline', deps, [{ nodeId: 3, student: { id: 42, 姓名: '张三' } }])
  assert.equal(calls[0].data.student_id, null, '去掉 id 后真发了空 id —— 判据必须抓到')
})

test('真跑：名册里找不到人时不发 add-student；去掉守卫后真发', async () => {
  const src = read('components/CadreTreeList.vue')
  const run = (source) => {
    const emitted = []
    const errs = []
    return replay(source, 'confirmAdd', {
      addKeyword: { value: '不存在的人' },
      pickedStudent: { value: null },
      props: { allStudents: [{ id: 1, 姓名: '张三' }], node: { id: 9 } },
      useNotification: () => ({ error: (m) => errs.push(m) }),
      closeSuggest: () => {},
      emit: (...a) => emitted.push(a),
    }).then(() => ({ emitted, errs }))
  }
  const normal = await run(src)
  assert.equal(normal.emitted.length, 0, '找不到人却发了请求')
  assert.equal(normal.errs.length, 1, '应有明确提示')

  const broken = src.replace('if (!student) {', 'if (false) {')
  // @pin student-frontend/src/components/CadreTreeList.vue#confirmAdd
  assert.ok(broken !== src, '变异没匹配到守卫')
  const mutated = await run(broken)
  assert.equal(mutated.emitted.length, 1, '摘掉守卫后真的发出空学生 —— 判据必须抓到')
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
