// =========================================================================
// rollcall-candidates.test.js —— 点名候选名单搬到后端（一次请求拿过滤结果）
//
// 判据：后端 pickCandidates 与前端 filterPresentStudents 口径一致（同一批数据同输出）；
// 一次请求返回、不依赖前端再拉请假；口径改坏（忽略请假状态/按姓名误排）必须红。
// =========================================================================
const test = require('node:test')
const { abs } = require('#testjs/paths')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const { pathToFileURL } = require('node:url')
const { backendRequire } = require('#testjs/units/_db-express-fixture.cjs')
const { loadMutated } = require('#testjs/units/_mechanism.cjs')

// service 顶层 require('../db') 需要主密钥；本文件不连真库，给个测试值即可。
process.env.DB_MASTER_KEY = process.env.DB_MASTER_KEY || 'rollcall-candidates-test-key'
const DAY = '2026-11-23'
const REL = 'student-backend/services/rollcallCandidates.js'
const VUE = 'student-frontend/src/subwindows/widget/RollCall.vue'

const loadFront = () => import(pathToFileURL(abs('student-frontend/src/utils/leaveState.js')).href)
const leave = (o) => ({ 状态: '请假中', 开始时间: DAY, 结束时间: DAY, ...o })

// 纯内存假 db：按 SQL 里出现的文件名返回相应行；口径判定是纯逻辑，不必真连库。
function fakeDb({ students, leaves }) {
  return {
    prepare(sql) {
      return {
        all: () => /FROM students/.test(sql)
          ? students.filter((s) => !/is_provisional/.test(sql) || !s.is_provisional)
          : leaves.filter((l) => l['状态'] === '请假中'),
      }
    },
  }
}
const settingsOf = (excludeAbsent, includeProvisional) => () => ({
  rollcall_exclude_absent: excludeAbsent ? 1 : 0,
  rollcall_include_provisional: includeProvisional ? 1 : 0,
})

test('后端一次算好候选：带 id 请假只排本人，同名在校生保留（与前端同口径）', async () => {
  const svc = backendRequire(path.join(abs('student-backend'), 'services/rollcallCandidates.js'))
  const { isOnLeaveOn } = svc
  {
    const back = svc.pickCandidates({ date: DAY, db: fakeDb({
      students: [{ id: 11, 姓名: '张子涵' }, { id: 12, 姓名: '张子涵' }, { id: 13, 姓名: '李四' }],
      leaves: [leave({ student_id: 11, 姓名: '张子涵' })],
    }), readSettings: settingsOf(1, 0) })
    assert.deepEqual(back.list.map((s) => s.id), [12, 13], '只有 11 号请假，12 号同名但在校')
    assert.equal(back.excludedCount, 1)

    // 前端对同一批数据跑同一口径，结果必须一致
    const { filterPresentStudents } = await loadFront()
    const front = filterPresentStudents(
      [{ id: 11, 姓名: '张子涵' }, { id: 12, 姓名: '张子涵' }, { id: 13, 姓名: '李四' }],
      [leave({ student_id: 11, 姓名: '张子涵' })], DAY)
    assert.deepEqual(front.list.map((s) => s.id), back.list.map((s) => s.id), '前后端口径不一致会点到请假的人')
    assert.equal(typeof isOnLeaveOn(leave({}), DAY), 'boolean')
  }
})

test('开关：排除请假关 → 全员；含临时开 → 临时学生也进候选', () => {
  const svc = backendRequire(path.join(abs('student-backend'), 'services/rollcallCandidates.js'))
  const students = [{ id: 1, 姓名: '甲' }, { id: 2, 姓名: '乙', is_provisional: 1 }]
  const leaves = [leave({ student_id: 1, 姓名: '甲' })]
  {
    let r = svc.pickCandidates({ date: DAY, db: fakeDb({ students, leaves }), readSettings: settingsOf(0, 0) })
    assert.deepEqual(r.list.map((s) => s.id), [1], '不排除请假 → 甲保留；不含临时 → 乙不在；共 1 人')

    r = svc.pickCandidates({ date: DAY, db: fakeDb({ students, leaves }), readSettings: settingsOf(1, 1) })
    assert.deepEqual(r.list.map((s) => s.id), [2], '排除请假 → 甲不在；含临时 → 乙在')
  }
})

test('日期口径：未开始的假不算今天不在校（与前端 isOnLeaveOn 一致）', () => {
  const svc = backendRequire(path.join(abs('student-backend'), 'services/rollcallCandidates.js'))
  const r = svc.pickCandidates({ date: DAY, db: fakeDb({
    students: [{ id: 1, 姓名: '甲' }],
    leaves: [leave({ student_id: 1, 姓名: '甲', 开始时间: '2026-11-24', 结束时间: '2026-11-25' })],
  }), readSettings: settingsOf(1, 0) })
  assert.deepEqual(r.list.map((s) => s.id), [1], '还没开始的假不算不在校')
})

test('设置读不到必须抛错，绝不静默全员点名（含请假同学）', () => {
  const svc = backendRequire(path.join(abs('student-backend'), 'services/rollcallCandidates.js'))
  assert.throws(() => svc.pickCandidates({
    date: DAY,
    db: fakeDb({ students: [{ id: 1, 姓名: '甲' }], leaves: [] }),
    readSettings: () => null,
  }), /无法读取工具箱设置/, '设置缺失时静默全员点名 = 会点到请假的人')
})

test('前端接线：点名器一次请求拿候选，不再拉设置 + 学生 + 请假', () => {
  const src = fs.readFileSync(abs(VUE), 'utf8')
  // @pin student-frontend/src/subwindows/widget/RollCall.vue#fetchStudents
  assert.match(src, /axios\.get\('\/api\/widget-settings\/rollcall-candidates'\)/, '应请求后端一次性候选接口')
  // @pin student-frontend/src/subwindows/widget/RollCall.vue#fetchStudents
  assert.doesNotMatch(src, /axios\.get\('\/api\/students/, '不该再单独拉全量学生')
  // @pin student-frontend/src/subwindows/widget/RollCall.vue#fetchStudents
  assert.doesNotMatch(src, /axios\.get\('\/api\/leaves'\)/, '不该再单独拉请假')
  // @pin student-frontend/src/subwindows/widget/RollCall.vue#fetchStudents
  assert.doesNotMatch(src, /axios\.get\('\/api\/widget-settings'\)/, '不该再单独读设置')
})

test('[变异反证] 真编译「忽略请假状态」的后端口径：请假的人混进候选，判据必须红', () => {
  const orig = "if (!leave || leave['状态'] !== '请假中') return false;"
  assert.ok(fs.readFileSync(abs(REL), 'utf8').includes(orig), '变异锚点变了，同步改测试')
  const mut = loadMutated(REL, (s) => s.replace(orig, 'if (!leave) return false;'))
  // 变异后：一条状态='已销假'但日期覆盖今天的记录会被当成「今天请假」
  const fake = { 状态: '已销假', 开始时间: DAY, 结束时间: DAY }
  assert.equal(mut.isOnLeaveOn(fake, DAY), true, '变异后销假的也被判不在校 —— 判据要抓到')
  assert.equal(backendRequire(path.join(abs('student-backend'), 'services/rollcallCandidates.js'))
    .isOnLeaveOn(fake, DAY), false, '真模块仍是 false')
})
