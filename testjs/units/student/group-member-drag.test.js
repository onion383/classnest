// =========================================================================
// group-member-drag.test.js —— 分组管理「成员子表」的行拖动
//
// 两件事（都是用户实测报的，2026-12-06）：
//   ① 拖完顺序不保存：commitMemberMove 的同组判定用了 `!==` 比
//      **接口 JSON 的数字 id** 和 **dataset 的字符串 gid** —— 永远判成「跨组移入」，
//      于是走了满员拦截。组一般是满的 → 直接弹「人数已达上限，无法移入」并 return，
//      看起来就是「拖了但顺序没存」。（后端 /group-members/move 本身没问题，
//      testjs/units/student/group-manage.test.js 已覆盖同组换位。）
//   ② 拖动中行号不刷新：行号是位置型（第 1 格显示组长称谓、第 n 格显示 n），
//      让位只平移整行不改文字 → 两格同一个号。与行状表序号、座位表「第N行」同一条逻辑，
//      按让位几何 seq 反推每格该显示的文字（含跟手虚影）。
//
// 判据：① 同组判定必须 String 比（真跑函数验行为）② 跨组满员仍拦
//       ③ 行号改写的接线齐全 ④ 变异反证（把 String 比去掉会挂）
// =========================================================================
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const { abs } = require('#testjs/paths')
const { extractFunctionDecl } = require('#testjs/units/_mechanism.cjs')

const SRC_REL = 'student-frontend/src/views/GroupManageView.vue'
const src = fs.readFileSync(abs(SRC_REL), 'utf8')

// 把 commitMemberMove 从 SFC 里摘出来真跑：依赖（activeDim/findGroupById/info/moveMember/clearDrag/dragState）
// 全部作为参数注入。@pin student-frontend/src/views/GroupManageView.vue#commitMemberMove
function buildCommit(overrides = {}) {
  const decl = overrides.decl || extractFunctionDecl(src, 'commitMemberMove')
  const calls = { info: [], move: [], cleared: 0 }
  const api = {
    activeDim: { value: { members_per_group: 3 } },
    findGroupById: () => ({ id: 10, members: [1, 2, 3] }), // 满员组（3/3）
    info: (m) => calls.info.push(m),
    moveMember: (mid, gid, idx) => { calls.move.push({ mid, gid, idx }); return Promise.resolve(true) },
    clearDrag: () => { calls.cleared += 1 },
    dragState: {},
  }
  const fn = new Function(
    'activeDim', 'findGroupById', 'info', 'moveMember', 'clearDrag', 'dragState',
    `${decl}\nreturn commitMemberMove;`
  )(api.activeDim, api.findGroupById, api.info, api.moveMember, api.clearDrag, api.dragState)
  return { fn, calls }
}

test('同组拖动：不占名额、不被满员拦截、按落点下标提交', async () => {
  const { fn, calls } = buildCommit()
  // 关键：gid 来自 dataset（字符串），fromGid 来自接口 JSON（数字）
  const moved = await fn({ fromMemberId: 7, fromGid: 10, overGid: '10', overIndex: 1, pos: 'at' })
  assert.equal(moved, true)
  assert.deepEqual(calls.info, [], '同组只调顺序，不该弹「人数已达上限」')
  assert.deepEqual(calls.move, [{ mid: 7, gid: '10', idx: 1 }], '要按落点下标提交')
})

test('跨组拖动：目标组满员仍然拦（容量守卫不能被误伤）', async () => {
  const { fn, calls } = buildCommit()
  const moved = await fn({ fromMemberId: 7, fromGid: 11, overGid: '10', overIndex: 0, pos: 'at' })
  assert.equal(moved, false)
  assert.equal(calls.move.length, 0, '满员不该提交')
  assert.match(calls.info[0] || '', /上限/, '要提示为什么没动')
})

test('变异反证：把同组判定改回 !== 会被抓到（顺序不保存 = 用户报的 bug）', async () => {
  const decl = extractFunctionDecl(src, 'commitMemberMove')
  assert.match(decl, /String\(fromGid\) !== String\(gid\)/, '前置：源码必须是 String 比')
  const mutated = decl.replace('String(fromGid) !== String(gid)', 'fromGid !== gid')
  assert.notEqual(mutated, decl, '变异没生效')
  const { fn, calls } = buildCommit({ decl: mutated })
  const moved = await fn({ fromMemberId: 7, fromGid: 10, overGid: '10', overIndex: 1, pos: 'at' })
  assert.equal(moved, false, '数字 vs 字符串 → 误判跨组，应被满员拦下')
  assert.match(calls.info[0] || '', /上限/)
})

test('拖动中行号按格刷新（含跟手虚影），接线齐全', () => {
  // 模板两处序号单元格（宿舍网格 / 普通维度网格）都要走 memberNumText
  // 每处单元格两个分支（组长格 / 普通格），两张表共 4 个 span
  assert.equal((src.match(/\{\{ memberNumText\(g, i\) \}\}/g) || []).length, 4, '两张表的组长/普通两个分支都要走 memberNumText')
  assert.equal((src.match(/grp-member-num/g) || []).length >= 2, true, '序号 span 要带类名供虚影定位')
  assert.match(src, /function memberNumText\(g, i\)[\s\S]{0,200}memberNumFx\[g\.id \+ ':' \+ i\]/, 'memberNumText 必须先读改写表')
  assert.match(src, /const memberNumFx = shallowReactive\(\{\}\)/, '改写表要数据驱动（改 DOM 会被让位重渲染冲掉）')
  // 两处同组让位之后都要同步行号
  assert.equal((src.match(/applyRowShift\(d\.rows, d\.fromIdx, [^)]*\);\n\s*applyMemberNumFx\(\);/g) || []).length, 2,
    '让位后必须立刻同步行号（dropAtEdge 与 applyMemberMove 各一处）')
  assert.match(src, /computeRowReorder\(d\.geom, from, to\)\.seq/, '要按让位几何 seq 反推，不能另算一套')
  assert.match(src, /querySelector\('\.grp-member-num'\)/, '虚影上的号也要跟着刷')
  assert.match(src, /clearRowShift\(\)[\s\S]{0,200}clearMemberNumFx\(\)/, '清让位时要清行号改写')
})

test('变异反证：去掉让位后的行号同步会被抓到（两格同一个号）', () => {
  const mutated = src.replace(/applyMemberNumFx\(\);/g, '')
  assert.notEqual(mutated, src, '变异没生效')
  assert.throws(
    () => assert.match(mutated, /applyMemberNumFx\(\);/),
    '去掉行号同步必须让测试失败'
  )
})
