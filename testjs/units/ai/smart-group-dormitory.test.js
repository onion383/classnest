// =========================================================================
// smart-group-dormitory.test.js —— 内置宿舍维度的性别隔离（智能分组）
//
// 内置宿舍的组自带 gender 标记（0=男 1=女，见 groupDim.syncGenderGroups），
// 普通分组算法只看学生的「性别」条件、不看组的性别，于是默认条件
// 「男女尽量均匀」会把男生排进女生宿舍。这里钉住三条不变量：
//   ① 宿舍维度按组的 gender 分池，男生只进男生宿舍、女生只进女生宿舍；
//   ② 关系/身份条件也不能把人挪到异性别宿舍（末段归位）；
//   ③ 非宿舍维度行为不变（性别条件照常可用、允许混性别组）。
// 两条变异反证分别摘掉分池与末段归位，判据必须红。
// =========================================================================
const test = require('node:test')
const assert = require('node:assert/strict')
const { loadBundledEsm } = require('#testjs/units/_mechanism.cjs')

const MOD = 'student-frontend/src/components/dialogs/SmartGroupDialog/SmartGroupDialog.pipeline.js'
const ANCHOR_POOL = 'const dormGender = ctx.isDormitory && ctx.isDormitory.value'
const ANCHOR_ENFORCE = 'if (pools) enforceDormGender(members, leaders, roster, pools)'

const load = (mutate) => loadBundledEsm(MOD, mutate)

function rosterOf(boys, girls) {
  const out = []
  for (let i = 0; i < boys; i++) out.push({ id: 'b' + i, 姓名: '男' + i, 性别: '男' })
  for (let i = 0; i < girls; i++) out.push({ id: 'g' + i, 姓名: '女' + i, 性别: '女' })
  return out
}
function makeCtx(roster, groups, stages = [], perGroupLimit = 2, isDormitory = true) {
  return {
    roster: { value: roster },
    groups: { value: groups },
    stages: { value: stages },
    perGroupLimit: { value: perGroupLimit },
    isDormitory: { value: isDormitory },
    satisfaction: { value: {} },
    trackSatisfaction(key, done, total) { this.satisfaction.value[key] = { done, total } },
  }
}
const DORM_GROUPS = [
  { name: '男生宿舍1', gender: 0 }, { name: '男生宿舍2', gender: 0 },
  { name: '女生宿舍1', gender: 1 }, { name: '女生宿舍2', gender: 1 },
]

// 每组里出现过的性别；返回有混性别的组下标
function mixedGroups(result, roster) {
  return result.members.flatMap((set, gi) => {
    const kinds = new Set([...set].map(si => roster[si].性别))
    return kinds.size > 1 ? [gi] : []
  })
}
const occupants = (result, roster, gi) => [...result.members[gi]].map(si => roster[si].姓名)

test('宿舍维度：男生只进男生宿舍、女生只进女生宿舍，且不丢人', async () => {
  const { useSmartGroupPipeline } = await load()
  const roster = rosterOf(4, 4)
  const ctx = makeCtx(roster, DORM_GROUPS)
  const res = useSmartGroupPipeline(ctx).buildAssignment()
  assert.deepEqual(mixedGroups(res, roster), [], '宿舍里出现男女混住')
  assert.deepEqual(occupants(res, roster, 0).concat(occupants(res, roster, 1)).sort(), ['男0', '男1', '男2', '男3'])
  assert.deepEqual(occupants(res, roster, 2).concat(occupants(res, roster, 3)).sort(), ['女0', '女1', '女2', '女3'])
  assert.equal(res.members.reduce((n, s) => n + s.size, 0), 8, '分池不能丢人')
})

test('变异反证：摘掉组性别分池后判据必须红', async () => {
  const mutate = (src) => {
    assert.ok(src.includes(ANCHOR_POOL), '变异锚点不在源码里')
    return src.replace(ANCHOR_POOL, 'const dormGender = null')
  }
  const { useSmartGroupPipeline } = await load(mutate)
  const roster = rosterOf(4, 4)
  // 算法靠 Math.random 洗牌；不固定种子时，摘掉分池后也可能碰巧男女各归各组，
  // 让这条反证偶发误报。种子 0 实测：正常实现 mixed=[]，摘掉分池 mixed=[0,1,2,3]。
  // try/finally 恢复，避免污染并发跑的其他测试。
  const originalRandom = Math.random
  Math.random = () => 0
  try {
    const res = useSmartGroupPipeline(makeCtx(roster, DORM_GROUPS)).buildAssignment()
    assert.ok(mixedGroups(res, roster).length > 0, '去掉分池后仍不混住 —— 判据没有拦住退化')
  } finally {
    Math.random = originalRandom
  }
})

test('宿舍维度：关系条件也不能把学生挪进异性别宿舍', async () => {
  const { useSmartGroupPipeline } = await load()
  const roster = rosterOf(2, 2)
  const stages = [{ type: 'relation', kind: 'together', a: 'b0', b: 'g0', key: 'rel' }]
  const res = useSmartGroupPipeline(// 1 间男寝 + 2 间女寝、不限每组人数：男寝满 2 人、女寝未满，
// 「在一组」会直接把男生挪进女寝 —— 这正是归位要拦的场景。
  makeCtx(roster, DORM_GROUPS.slice(0, 3), stages, 0)).buildAssignment()
  assert.deepEqual(mixedGroups(res, roster), [], '「在一组」把男女塞进了同一间宿舍')
})

test('变异反证：摘掉末段归位后关系条件必须能造成混住', async () => {
  const mutate = (src) => {
    assert.ok(src.includes(ANCHOR_ENFORCE), '变异锚点不在源码里')
    return src.replace(ANCHOR_ENFORCE, '')
  }
  const { useSmartGroupPipeline } = await load(mutate)
  const roster = rosterOf(2, 2)
  const stages = [{ type: 'relation', kind: 'together', a: 'b0', b: 'g0', key: 'rel' }]
  const res = useSmartGroupPipeline(// 1 间男寝 + 2 间女寝、不限每组人数：男寝满 2 人、女寝未满，
// 「在一组」会直接把男生挪进女寝 —— 这正是归位要拦的场景。
  makeCtx(roster, DORM_GROUPS.slice(0, 3), stages, 0)).buildAssignment()
  assert.ok(mixedGroups(res, roster).length > 0, '去掉归位后仍不混住 —— 归位判据没抓到')
})

test('非宿舍维度：性别条件照常生效，允许男女混在同一组', async () => {
  const { useSmartGroupPipeline } = await load()
  const roster = rosterOf(3, 3)
  const stages = [{ type: 'gender', mode: 'balanced', key: 'gender' }]
  // 同样固定随机源：balanced 只提高混组概率，种子 0 实测稳定产生 mixed=[0]。
  const originalRandom = Math.random
  Math.random = () => 0
  try {
    const res = useSmartGroupPipeline(makeCtx(roster, DORM_GROUPS, stages, 2, false)).buildAssignment()
    assert.ok(mixedGroups(res, roster).length > 0, '普通维度下男女均匀条件应能混组')
    assert.equal(res.members.reduce((n, s) => n + s.size, 0), 6)
  } finally {
    Math.random = originalRandom
  }
})
