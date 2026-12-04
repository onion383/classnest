// // 行为归属：递归组件嵌套层的事件转发需真组件挂载，由 GUI 操作覆盖；本文件用通用规则钉「单参转发不得用于双参 emit」。
// =========================================================================
// cadre-tree-member-remove.test.js —— 递归组件的事件转发必须带全参数（#58）
//
// CadreTreeList 是自递归组件：下级职务还是它自己。事件往上冒时若写成
//   @remove-member="$emit('remove-member', $event)"
// 只能透传**第一个**参数。而「移除担任学生」的原始 emit 是两个
// （node, m），到根组件 CadreManage.onRemoveMember(node, m) 时 m 已经是 undefined，
// 取 m.id 抛错，删除请求都发不出去 —— 且只有嵌套层级的成员会坏，根级正常，
// 属于很难靠手点点出来的那种。
//
// 判据（通用、不是认死某一行）：模板里每个「单参转发」@evt="$emit('evt', $event)"
// 对应的原始 emit 必须只有 1 个参数；多于 1 个就是丢参数。
// =========================================================================
const test = require('node:test')
const { abs } = require('#testjs/paths')
const { extractFunctionDecl } = require('#testjs/units/_mechanism.cjs')
const assert = require('node:assert/strict')
const fs = require('node:fs')

const TREE = abs('student-frontend/src/components/CadreTreeList.vue')
const MANAGE = abs('student-frontend/src/components/CadreManage.vue')

const treeSrc = () => fs.readFileSync(TREE, 'utf8')

// 从 emit( 的 `(` 之后数「载荷参数」个数 —— 第一个参数是事件名，要跳过
function countArgs(src, openIdx) {
  let depth = 0
  let commas = 0
  let seen = false
  let pastName = false
  for (let i = openIdx; i < src.length; i += 1) {
    const c = src[i]
    if (c === '(' || c === '[' || c === '{') { depth += 1; continue }
    if (c === ')' || c === ']' || c === '}') {
      depth -= 1
      if (depth === 0) return commas + (seen ? 1 : 0)
      continue
    }
    if (depth !== 1) continue
    if (!pastName) { pastName = c === ','; continue }
    if (c === ',') commas += 1
    else if (!/\s/.test(c)) seen = true
  }
  throw new Error('括号没有配平')
}

// 某个事件在源码里所有 emit 调用的参数个数
function emitArgCounts(src, evt) {
  const re = new RegExp(`\\$?emit\\('${evt.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}'`, 'g')
  const out = []
  let m
  while ((m = re.exec(src))) {
    // m[0] 形如 `$emit('select'`，参数列表的 `(` 就在它里面
    const open = m.index + m[0].indexOf('(')
    assert.ok(open > m.index, `emit('${evt}') 后面应有参数列表`)
    out.push(countArgs(src, open))
  }
  return out
}

// 递归子组件那一块模板（从 <CadreTreeList 到 />）
function childBlock(src) {
  const start = src.indexOf('<CadreTreeList')
  assert.ok(start >= 0, '找不到递归子组件用法')
  const end = src.indexOf('/>', start)
  assert.ok(end > start, '找不到递归子组件的闭合')
  return src.slice(start, end)
}

test('递归转发不能把多参事件压成单参', () => {
  const src = treeSrc()
  const block = childBlock(src)
  // 只认「$event 单参转发」这种写法 —— 显式箭头函数不受影响
  const forwards = [...block.matchAll(/@([\w-]+)="\$emit\('([^']+)', \$event\)"/g)]
  assert.ok(forwards.length > 0, '模板里应有若干 $event 转发，判据没匹配到说明解析方式过期了')

  const broken = []
  for (const [, attr, evt] of forwards) {
    const counts = emitArgCounts(src, evt)
    assert.ok(counts.length > 0, `@${attr} 转发的 emit('${evt}') 在组件里找不到原始调用`)
    const max = Math.max(...counts)
    if (max > 1) broken.push(`@${attr}：原始 emit('${evt}') 有 ${max} 个参数，这里只透了 $event`)
  }
  assert.deepEqual(broken, [], `这些事件转发会丢参数：\n${broken.join('\n')}`)
})

test('remove-member 显式透传 (node, member) 两个参数', () => {
  const src = treeSrc()
  const block = childBlock(src)
  const line = block.split('\n').find((l) => l.includes('@remove-member'))
  assert.ok(line, '找不到 @remove-member 的转发')

  assert.doesNotMatch(line, /\$event/, '不能用 $event 单参转发（会把 member 丢掉）')
  const arrow = line.match(/\(([^)]*)\)\s*=>\s*\$emit\('remove-member'([^)]*)\)/)
  assert.ok(arrow, `应写成 (node, member) => $emit('remove-member', node, member)，实际：${line.trim()}`)
  const params = arrow[1].split(',').map((s) => s.trim()).filter(Boolean)
  const args = arrow[2].split(',').map((s) => s.trim()).filter(Boolean)
  assert.equal(params.length, 2, '箭头函数要接住两个参数')
  assert.deepEqual(args, params, '透传的参数名与形参一致，顺序不能换')
})

test('根组件的 onRemoveMember 确实用第二个参数（否则修转发也没用）', () => {
  const src = fs.readFileSync(MANAGE, 'utf8')
  // @pin student-frontend/src/components/CadreManage.vue#onRemoveMember
  assert.match(src, /@remove-member="onRemoveMember"/, '根组件应把事件接到 onRemoveMember')

  const body = extractFunctionDecl(src, 'onRemoveMember')
  const head = body.slice(0, body.indexOf('{'))
  assert.match(head, /\(node, m\)/, `形参应是 (node, m)，实际：${head}`)
  // @pin student-frontend/src/components/CadreManage.vue#onRemoveMember
  assert.match(body, /\bm\.id\b/, '第二参数必须真的被用（构造删除 URL / 查行）')
})

// ---- B-004：onRemoveMember 从静态正则升级为真跑行为回放 ----
test('B-004 行为回放：删除用第二参数 m.id，成功登记撤销，失败只提示', async () => {
  const fs = require('node:fs')
  const src = fs.readFileSync(MANAGE, 'utf8').replace(/\r\n/g, '\n')
  const decl = extractFunctionDecl(src, 'onRemoveMember')
  const run = ({ fail = false, declOverride = null } = {}) => {
    const calls = [], undos = [], notices = [], errs = []
    let loads = 0
    const factory = new Function('api', 'memberRow', 'UNDO_KEY', 'recordUndo', 'success', 'error', 'loadTree',
      `${declOverride || decl}\nreturn onRemoveMember;`)
    const fn = factory(
      ({ url, method, data }) => { calls.push([url, method, data]); return fail ? Promise.reject({ response: { data: { error: '后端拒绝' } } }) : Promise.resolve({ data: { undoId: 'u1' } }) },
      (m) => ({ student_name: m.name, id: m.id }),
      'undo-key',
      (...a) => undos.push(a),
      (m) => notices.push(m),
      (m) => errs.push(m),
      async () => { loads++ },
    )
    return fn({ id: 42, name: '张三' }, { id: 7, name: '李四' }).then(() => ({ calls, undos, notices, errs, loads }))
  }
  const r = await run()
  assert.equal(r.calls[0][0], '/cadres/members/7', '删除 URL 必须用第二参数 m.id，不是第一参数 node.id')
  assert.equal(r.calls[0][2]._undoSpec.payload.row.student_name, '李四')
  assert.equal(r.undos.length, 1, '成功要登记撤销')
  assert.deepEqual(r.notices, ['已移除担任学生'])
  assert.equal(r.loads, 1, '成功后刷新树')

  const f = await run({ fail: true })
  assert.equal(f.undos.length, 0, '失败不能登记撤销')
  assert.deepEqual(f.errs, ['后端拒绝'], '失败提示后端原因')
  assert.equal(f.loads, 0)
})

test('B-004 变异反证：把 m.id 换成 node.id → 删除打到错误 id', async () => {
  const fs = require('node:fs')
  const src = fs.readFileSync(MANAGE, 'utf8').replace(/\r\n/g, '\n')
  const broken = extractFunctionDecl(src, 'onRemoveMember').replace('/cadres/members/${m.id}', '/cadres/members/${node.id}')
  let deletedUrl = ''
  const factory = new Function('api', 'memberRow', 'UNDO_KEY', 'recordUndo', 'success', 'error', 'loadTree',
    `${broken}\nreturn onRemoveMember;`)
  const fn = factory(
    ({ url }) => { deletedUrl = url; return Promise.resolve({ data: {} }) },
    (m) => ({ student_name: m.name }), 'k', () => {}, () => {}, () => {}, async () => {},
  )
  await fn({ id: 42 }, { id: 7 })
  assert.equal(deletedUrl, '/cadres/members/42', '变异后删除打到 node.id（证明判据真跑）')
})

// ---- 改任学生（重新选择，不删行）：递归转发三参 + 根组件真跑 ----
test('edit-member 递归转发带全 (node, member, student) 三个参数', () => {
  const block = childBlock(treeSrc())
  const line = block.split('\n').find((l) => l.includes('@edit-member'))
  assert.ok(line, '递归子组件必须把改人事件往上冒')
  const arrow = line.match(/\(([^)]*)\)\s*=>\s*\$emit\('edit-member'([^)]*)\)/)
  assert.ok(arrow, `应显式透传三个参数，实际：${line.trim()}`)
  const params = arrow[1].split(',').map((s) => s.trim()).filter(Boolean)
  const args = arrow[2].split(',').map((s) => s.trim()).filter(Boolean)
  assert.deepEqual(params, ['childNode', 'member', 'student'])
  assert.deepEqual(args, params, '透传参数名与形参一致，顺序不能换')
})

test('改任学生真跑：用 m.id 调 PUT，登记 row_update，成功后刷新树', async () => {
  const src = fs.readFileSync(MANAGE, 'utf8').replace(/\r\n/g, '\n')
  // @pin student-frontend/src/components/CadreManage.vue#onEditMember
  assert.match(src, /@edit-member="onEditMember"/, '根组件应把事件接到 onEditMember')
  const decl = extractFunctionDecl(src, 'onEditMember')
  const run = ({ fail = false, declOverride = null } = {}) => {
    const calls = [], undos = [], notices = [], errs = []
    let loads = 0, studentsReloads = 0
    const factory = new Function('api', 'memberRow', 'UNDO_KEY', 'recordUndo', 'success', 'error', 'loadTree', 'fetchStudents',
      `${declOverride || decl}\nreturn onEditMember;`)
    const fn = factory(
      ({ url, method, data }) => {
        calls.push([url, method, data])
        return fail ? Promise.reject({ response: { data: { error: '后端拒绝' } } }) : Promise.resolve({ data: { undoId: 'u2' } })
      },
      (m) => ({ id: m.id, cadre_id: 1, student_id: m.student_id, student_name: m.student_name, sort_order: 3 }),
      'undo-key',
      (...a) => undos.push(a),
      (m) => notices.push(m),
      (m) => errs.push(m),
      async () => { loads += 1 },
      () => { studentsReloads += 1 },
    )
    return fn({ id: 42 }, { id: 7, student_id: 1, student_name: '旧名' }, { id: 99, 姓名: '新名' })
      .then(() => ({ calls, undos, notices, errs, loads, studentsReloads }))
  }
  const r = await run()
  assert.equal(r.calls[0][0], '/cadres/members/7', '必须用成员 id，不是职务 id')
  assert.equal(r.calls[0][1], 'put')
  assert.equal(r.calls[0][2].student_id, 99, '新 student_id 要送给后端')
  assert.equal(r.calls[0][2].student_name, '新名')
  const spec = r.calls[0][2]._undoSpec
  assert.equal(spec.type, 'row_update')
  assert.equal(spec.payload.rowId, 7)
  assert.equal(spec.payload.oldRow.student_name, '旧名')
  assert.equal(spec.payload.newRow.student_name, '新名')
  assert.equal(r.undos.length, 1, '成功要登记撤销')
  assert.deepEqual(r.notices, ['已重新选择担任学生'])
  assert.equal(r.loads, 1, '成功后刷新树')
  assert.equal(r.studentsReloads, 1, '名册可能新增临时学生，要刷新候选')

  const f = await run({ fail: true })
  assert.equal(f.undos.length, 0, '失败不能登记撤销')
  assert.deepEqual(f.errs, ['后端拒绝'])
  assert.equal(f.loads, 0)
})

test('变异反证：改人 URL 换成职务 id 后判据必须红', async () => {
  const src = fs.readFileSync(MANAGE, 'utf8').replace(/\r\n/g, '\n')
  const broken = extractFunctionDecl(src, 'onEditMember').replace('/cadres/members/${oldRow.id}', '/cadres/members/${node.id}')
  let url = ''
  const factory = new Function('api', 'memberRow', 'UNDO_KEY', 'recordUndo', 'success', 'error', 'loadTree', 'fetchStudents',
    `${broken}\nreturn onEditMember;`)
  const fn = factory(
    ({ url: u }) => { url = u; return Promise.resolve({ data: {} }) },
    (m) => ({ id: m.id, cadre_id: 1, student_id: m.student_id, student_name: m.student_name, sort_order: 1 }),
    'k', () => {}, () => {}, () => {}, async () => {}, () => {},
  )
  await fn({ id: 42 }, { id: 7, student_id: 1, student_name: '旧名' }, { id: 99, 姓名: '新名' })
  assert.equal(url, '/cadres/members/42', '变异后打到职务 id，证明判据真跑')
})

// ---- 双击姓名 / 行尾按钮共用弹窗；选人确认按「有没有 editTarget」分流 ----
test('成员行双击与行尾按钮都打开同一个修改学生弹窗', () => {
  const src = fs.readFileSync(TREE, 'utf8').replace(/\r\n/g, '\n')
  // @pin student-frontend/src/components/CadreTreeList.vue#*
  assert.match(src, /@dblclick\.stop="openEdit\(node, m\)"/, '姓名要支持双击改人')
  // @pin student-frontend/src/components/CadreTreeList.vue#*
  assert.match(src, /title="修改学生"[\s\S]{0,120}@click\.stop="openEdit\(node, m\)"/, '行尾按钮也要走同一个弹窗')
  // @pin student-frontend/src/components/CadreTreeList.vue#*
  assert.match(src, /<h3[^>]*>修改学生<\/h3>/, '弹窗标题必须是「修改学生」')
  // @pin student-frontend/src/components/CadreTreeList.vue#*
  assert.match(src, /aria-label="修改学生"/, '弹窗输入框要有可访问名')
})

test('confirmAdd 真跑：有 editTarget 走 edit-member，无则走 add-student', () => {
  const src = fs.readFileSync(TREE, 'utf8').replace(/\r\n/g, '\n')
  const decl = extractFunctionDecl(src, 'confirmAdd')
  const students = [{ id: 99, 姓名: '新名' }, { id: 1, 姓名: '旧名' }]
  const run = ({ target = null, name = '新名', picked = null, declOverride = null } = {}) => {
    const emitted = [], notices = []
    const keyword = { value: name }
    const pickedStudent = { value: picked }
    const editTarget = { value: target }
    const editDialogVisible = { value: true }
    const suggest = { value: { visible: true } }
    const fn = new Function(
      'keyword', 'pickedStudent', 'props', 'editTarget', 'editDialogVisible', 'suggest',
      'useNotification', 'closeSuggest', 'emit',
      `${declOverride || decl}\nreturn confirmAdd;`
    )(
      keyword, pickedStudent, { allStudents: students, node: { id: 42 } }, editTarget,
      editDialogVisible, suggest,
      () => ({ error: (m) => notices.push(m) }),
      () => { suggest.value.visible = false },
      (...a) => emitted.push(a),
    )
    fn()
    return { emitted, notices, editDialogVisible: editDialogVisible.value, keyword: keyword.value }
  }
  const node = { id: 5 }, member = { id: 7, student_id: 1, student_name: '旧名' }
  const target = { node, member }

  const add = run()
  assert.deepEqual(add.emitted, [['add-student', { nodeId: 42, student: students[0] }]])

  const edit = run({ target })
  assert.equal(edit.emitted[0][0], 'edit-member')
  assert.equal(edit.emitted[0][1], node)
  assert.equal(edit.emitted[0][2], member)
  assert.equal(edit.emitted[0][3].id, 99, '新学生按 id 定人')
  assert.equal(edit.editDialogVisible, false, '保存后弹窗关闭')

  const same = run({ target, name: '旧名', picked: students[1] })
  assert.deepEqual(same.emitted, [], '选的还是本人就不发请求')
  assert.equal(same.editDialogVisible, false)

  const brokenDecl = decl.replace("emit('edit-member', target.node, target.member, student)", "emit('add-student', { nodeId: props.node.id, student })")
  assert.notEqual(brokenDecl, decl, '变异没匹配到改人分支')
  assert.equal(run({ target, declOverride: brokenDecl }).emitted[0][0], 'add-student', '把改人分支改成新增后判据必须变红')
})

test('成员行「改学生」悬浮态不能套蓝底按钮的白字配方', () => {
  const src = fs.readFileSync(TREE, 'utf8').replace(/\r\n/g, '\n')
  // @pin student-frontend/src/components/CadreTreeList.vue#*
  assert.match(src, /class="cadre-member-row/, '成员行没有可单独定制悬浮态的标记')
  // @pin student-frontend/src/components/CadreTreeList.vue#*
  assert.match(src, /\.cadre-member-row button\.chip:hover:not\(:disabled\)[\s\S]{0,160}color-mix\(in srgb, currentColor 14%, transparent\)/,
    '悬浮底色应按文字色淡染，不能继续用按钮那套 rgba(255,255,255,.35)')
  // @pin student-frontend/src/components/CadreTreeList.vue#*
  assert.match(src, /\.cadre-member-row button\.chip:hover:not\(:disabled\)[\s\S]{0,180}color: inherit/,
    '悬浮时必须保留成员行文字色，浅底上白字看不清')
})
