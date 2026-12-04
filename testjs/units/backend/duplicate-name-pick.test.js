// =========================================================================
// duplicate-name-pick.test.js —— 手工填表里同名学生的「点谁认谁」
//
// 名册里两个「张敏」时，候选列表显示学号让用户区分（studentLabel.js），
// 但确认环节若又拿输入框里的姓名去 find，仍然恒取第一个 —— 显示层做了
// 区分、写入层没接住。
//
// 判据（真跑，不是源码正则）：
//   ① 显示层：formatStudentLabel 对两个同名学生给出不同文案；
//   ② 写入层：把 CadreTreeList 的 confirmAdd 抽出来、注入 props/emit 真跑 ——
//      点选第二个「张敏」必须 emit 第二个（id=2），不能退回按姓名取第一个；
//   ③ 手输同名必须提示且不 emit；名册外姓名放行（id 留空，后端按姓名建临时学生）。
//   ④ 变异反证：点选退回「按姓名 find 第一个」、临时学生放行改回拦截，对应判据必须失败。
// =========================================================================
const test = require('node:test')
const { abs } = require('#testjs/paths')
const { extractFunctionDecl, loadBundledEsm } = require('#testjs/units/_mechanism.cjs')
const assert = require('node:assert/strict')
const fs = require('node:fs')

const TREE = abs('student-frontend/src/components/CadreTreeList.vue')

// confirmAdd 所在的 <script setup> 只用这几个外部名字，全部注入即可真跑。
// 不注入就得整组件挂载（要 jsdom + test-utils），代价远大于收益。
function runConfirmAdd({ allStudents, keyword, picked, nodeId = 'n1' }, declOverride = null) {
  const src = fs.readFileSync(TREE, 'utf8')
  const decl = declOverride || extractFunctionDecl(src, 'confirmAdd')
  const errors = []
  const emits = []
  const addKeyword = { value: keyword }
  const pickedStudent = { value: picked }
  const props = { allStudents, node: { id: nodeId } }
  const factory = new Function(
    'keyword', 'pickedStudent', 'props', 'editTarget', 'editDialogVisible', 'useNotification', 'closeSuggest', 'emit',
    `${decl}\nreturn confirmAdd;`,
  )
  const confirmAdd = factory(
    addKeyword, pickedStudent, props, { value: null }, { value: false },
    () => ({ error: (m) => errors.push(m) }),
    () => {},
    (ev, payload) => emits.push([ev, payload]),
  )
  confirmAdd()
  return { errors, emits, addKeyword, pickedStudent }
}

const TWINS = [
  { id: 1, 姓名: '张敏', 学号: '2023001' },
  { id: 2, 姓名: '张敏', 学号: '2023002' },
]

test('显示层：两个同名学生的候选文案必须能区分', async () => {
  const { formatStudentLabel } = await loadBundledEsm('student-frontend/src/utils/studentLabel.js')
  const a = formatStudentLabel(TWINS[0].姓名, TWINS[0].学号)
  const b = formatStudentLabel(TWINS[1].姓名, TWINS[1].学号)
  assert.equal(a, '张敏 · 2023001')
  assert.equal(b, '张敏 · 2023002')
  assert.notEqual(a, b, '同名两人文案相同 → 用户没法区分点的是谁')
  assert.equal(formatStudentLabel('张敏', null), '张敏 · 临时', '临时学生没学号要标「临时」')
})

test('变异反证：标签函数丢掉学号后，「能区分」判据必须失败', async () => {
  const mutated = await loadBundledEsm('student-frontend/src/utils/studentLabel.js',
    (s) => s.replace('return x ? `${n} · ${x}` : `${n} · 临时`', 'return n'))
  const a = mutated.formatStudentLabel(TWINS[0].姓名, TWINS[0].学号)
  const b = mutated.formatStudentLabel(TWINS[1].姓名, TWINS[1].学号)
  assert.equal(a, b, '去掉学号后两个同名学生的文案必然相同 —— 这正是①要拦的')
})

test('写入层：点选第二个「张敏」必须认第二个（旧缺陷是恒取第一个）', () => {
  const { emits, errors } = runConfirmAdd({ allStudents: TWINS, keyword: '张敏', picked: TWINS[1] })
  assert.deepEqual(errors, [], '点了候选就不该再弹歧义提示')
  assert.equal(emits.length, 1, '必须 emit 一次 add-student')
  const [ev, payload] = emits[0]
  assert.equal(ev, 'add-student')
  assert.equal(payload.nodeId, 'n1')
  assert.equal(payload.student.id, 2, '点的是第二个张敏，写进去的也必须是第二个')
})

test('写入层：手输同名不替用户挑人，提示从候选里选', () => {
  const { emits, errors, addKeyword } = runConfirmAdd({ allStudents: TWINS, keyword: '张敏', picked: null })
  assert.deepEqual(emits, [], '同名歧义时绝不能写')
  assert.equal(errors.length, 1)
  assert.match(errors[0], /有多位同学/)
  assert.equal(addKeyword.value, '张敏', '提示后要保留输入，让用户接着从候选里选')
})

test('写入层：名册外姓名按临时学生放行（id 留空，后端建档）', () => {
  const { emits, errors, addKeyword } = runConfirmAdd({ allStudents: TWINS, keyword: '李雷', picked: null })
  assert.deepEqual(errors, [], '名册外姓名不该弹「找不到学生」')
  assert.equal(emits.length, 1, '要放行给后端按姓名建档')
  const [ev, payload] = emits[0]
  assert.equal(ev, 'add-student')
  assert.equal(payload.student.id, null, 'id 留空才能走后端按姓名建档分支')
  assert.equal(payload.student.姓名, '李雷')
  assert.equal(addKeyword.value, '', '提交后清空输入框')
})

test('写入层：点选后改了输入框（姓名对不上）不冒充点选，仍按姓名认人', () => {
  const others = [...TWINS, { id: 3, 姓名: '王五', 学号: '2023003' }]
  const { emits } = runConfirmAdd({ allStudents: others, keyword: '王五', picked: TWINS[1] })
  assert.equal(emits.length, 1)
  assert.equal(emits[0][1].student.id, 3, '输入框已改成王五，就该认王五，不能写点过的张敏')
})

test('变异反证：点选分支退回「按姓名 find 第一个」后，点选判据必须失败', () => {
  const src = fs.readFileSync(TREE, 'utf8')
  const decl = extractFunctionDecl(src, 'confirmAdd')
  const mutated = decl.replace(
    "if (picked && String(picked.姓名 || '').trim() === name) student = picked",
    "if (picked) student = props.allStudents.filter(s => String(s.姓名 || '').trim() === name)[0]",
  )
  assert.notEqual(mutated, decl, '变异没匹配到点选优先分支')

  const { emits } = runConfirmAdd({ allStudents: TWINS, keyword: '张敏', picked: TWINS[1] }, mutated)
  assert.equal(emits.length, 1)
  assert.equal(emits[0][1].student.id, 1,
    '退回按姓名 find 后必然写成第一个张敏 —— 这正是②要拦的错人，说明判据有区分力')
})

test('变异反证：名册外放行改回拦截后，临时学生判据必须失败', () => {
  const src = fs.readFileSync(TREE, 'utf8')
  const decl = extractFunctionDecl(src, 'confirmAdd')
  const mutated = decl.replace(
    'if (!student) student = { id: null, 姓名: name }',
    'if (!student) return',
  )
  assert.notEqual(mutated, decl, '变异没匹配到临时学生放行分支')

  const { emits } = runConfirmAdd({ allStudents: TWINS, keyword: '李雷', picked: null }, mutated)
  assert.equal(emits.length, 0, '改回拦截后真的没发出去 —— 说明判据有区分力')
})
