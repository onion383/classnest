// =========================================================================
// smart-group.test.js —— 智能分组核心算法（SmartGroupDialog.pipeline.js）
// 运行：npm run test:units
//
// 为什么单独建这个文件：
//   这套算法是「性别比例」条件的核心，此前**一条单测都没有**，导致
//   single 模式在男女比例悬殊时会静默丢学生（4 男 4 女分 3 组少 1 人、
//   10 男 1 女分 3 组少 2 人），界面上看不出来 —— 少掉的人就是没出现在任何组里。
//
// 判据分两类：
//   1. 守恒：不管什么条件组合，分配后的人数必须恰好等于名册人数（缺一不可）
//   2. 语义：single 模式下不能出现混性别组（G ≥ 2 时）
// =========================================================================
const test = require('node:test')
const { abs } = require('#testjs/paths')
const assert = require('node:assert/strict')
const { pathToFileURL } = require('node:url')
const { loadBundledEsm } = require('#testjs/units/_mechanism.cjs')

const loadPipeline = () => import(pathToFileURL(abs('student-frontend/src/components/dialogs/SmartGroupDialog/SmartGroupDialog.pipeline.js')).href)

// 造一个最小可用的 ctx（组件里是 ref，这里用 { value } 形状模拟）
function makeCtx(roster, groupCount, stages) {
  const ctx = {
    roster: { value: roster },
    groups: { value: Array.from({ length: groupCount }, (_, i) => ({ name: '组' + (i + 1) })) },
    stages: { value: stages },
    satisfaction: { value: {} },
    // 与组件里的 trackSatisfaction 同签名：记「达成数 / 总数」
    trackSatisfaction(key, done, total) {
      this.satisfaction.value[key] = { done, total }
    },
  }
  return ctx
}

// 生成名册：男生、女生、性别未知各若干
function makeRoster(boys, girls, others = 0) {
  const roster = []
  for (let i = 0; i < boys; i++) roster.push({ id: 'b' + i, 姓名: '男' + i, 性别: '男' })
  for (let i = 0; i < girls; i++) roster.push({ id: 'g' + i, 姓名: '女' + i, 性别: '女' })
  for (let i = 0; i < others; i++) roster.push({ id: 'o' + i, 姓名: '未' + i, 性别: '' })
  return roster
}

const GENDER_STAGE = (mode = 'single') => [{ type: 'gender', mode, key: 'gender' }]

async function assign(roster, G, stages) {
  const { useSmartGroupPipeline } = await loadPipeline()
  const ctx = makeCtx(roster, G, stages)
  const { buildAssignment } = useSmartGroupPipeline(ctx)
  const res = buildAssignment()
  const placed = res.members.reduce((n, s) => n + s.size, 0)
  // 每组里出现过的性别（跳过空字符串/未知），用来判有没有混性别组
  const mixedGroups = []
  res.members.forEach((set, gi) => {
    const kinds = new Set([...set].map(si => roster[si].性别).filter(Boolean))
    if (kinds.size > 1) mixedGroups.push(gi)
  })
  return { res, placed, mixedGroups, satisfaction: ctx.satisfaction.value }
}

// =========================================================================
// 数据源：重名成员不能借用第一个同名学生的 id / 性别（F03-05）
// =========================================================================
test('table 数据源：重名成员按临时对象处理，不误用第一个同名学生的属性', async () => {
  const { buildRoster } = await loadPipeline()
  const students = [
    { id: 1, 姓名: '张三', 性别: '男' },
    { id: 2, 姓名: '张三', 性别: '女' },
    { id: 3, 姓名: '李四', 性别: '男' },
  ]
  const groups = [{ members: [{ member_name: '张三' }, { member_name: '李四' }] }]
  const roster = buildRoster({ dataSource: 'table', students, groups })
  const zhangsan = roster.find(s => s.姓名 === '张三')
  assert.ok(zhangsan, '重名成员仍要出现在名册里（不能丢人）')
  assert.equal(zhangsan.id, undefined, '重名时不能猜 id')
  assert.equal(zhangsan.性别, undefined, '重名时不能猜性别')
  // 唯一命中的姓名仍取真实名册对象
  assert.equal(roster.find(s => s.姓名 === '李四').id, 3)
})

test('table 数据源：姓名只命中一个名册对象时保留真实 id / 性别', async () => {
  const { buildRoster } = await loadPipeline()
  const students = [{ id: 1, 姓名: '张三', 性别: '男' }]
  const roster = buildRoster({ dataSource: 'table', students, groups: [{ members: [{ member_name: '张三' }] }] })
  assert.deepEqual(roster, [{ id: 1, 姓名: '张三', 性别: '男' }])
})

// =========================================================================
// 守恒：single 模式绝不能丢学生
// 这几个用例都是旧实现的失手点（性别比例悬殊时子池容量不足 → break 丢弃）
// =========================================================================
const SHAKY_CASES = [
  { boys: 4, girls: 4, G: 3, why: '女生只有 1 个组、容量 3 < 4' },
  { boys: 10, girls: 1, G: 3, why: '男生 2 个组、容量 8 < 10' },
  { boys: 9, girls: 2, G: 3, why: '男生 2 个组、容量 7+ < 9' },
  { boys: 1, girls: 10, G: 3, why: '镜像场景：女生一侧溢出' },
  { boys: 15, girls: 2, G: 4, why: '大班 + 个别女生' },
]

for (const { boys, girls, G, why } of SHAKY_CASES) {
  test(`single 模式不丢学生：${boys} 男 ${girls} 女 → ${G} 组（${why}）`, async () => {
    const roster = makeRoster(boys, girls)
    const { placed, res } = await assign(roster, G, GENDER_STAGE())
    assert.equal(placed, roster.length, `应有 ${roster.length} 人，实际只分配了 ${placed} 人`)
    assert.deepEqual(res.members.map(s => s.size).reduce((a, b) => a + b, 0), roster.length)
  })
}

// =========================================================================
// 语义：single 模式不要混性别组
// =========================================================================
test('single 模式不产生混性别组（男女都有、G ≥ 2）', async () => {
  for (const [boys, girls, G] of [[4, 4, 3], [10, 1, 3], [6, 6, 4], [3, 9, 2]]) {
    const roster = makeRoster(boys, girls)
    const { mixedGroups } = await assign(roster, G, GENDER_STAGE())
    assert.deepEqual(mixedGroups, [], `${boys} 男 ${girls} 女 ${G} 组出现混性别组：${JSON.stringify(mixedGroups)}`)
  }
})

test('single 模式全员同性别时正常分组且不丢人', async () => {
  const roster = makeRoster(0, 9)
  const { placed, res, mixedGroups } = await assign(roster, 3, GENDER_STAGE())
  assert.equal(placed, 9)
  assert.deepEqual(mixedGroups, [])
  // 均匀：3 组 9 人 → 每组正好 3 人
  assert.deepEqual(res.members.map(s => s.size), [3, 3, 3])
})

// 每个组属于哪个「性别池」：全男 / 全女 / 空组
function kindsOf(members, roster) {
  return members.map(set => {
    const kinds = new Set([...set].map(si => roster[si].性别).filter(Boolean))
    if (kinds.size === 0) return 'empty'
    if (kinds.size > 1) return 'mixed'
    return [...kinds][0]
  })
}

// 均匀性：**同一个性别池内**各组人数差不超过 1。
// 跨池不能比 —— 5 男 1 女分 3 组时，男生组必然 5 人、女生组 1 人，这不是不均匀。
// 这条判据守的是「池容量被算成全局平均」那类退化：容量给错时人数会往同一组堆。
test('single 模式：同一性别池内各组人数差不超过 1', async () => {
  const cases = [[4, 4, 3], [10, 1, 3], [9, 2, 3], [15, 2, 4], [1, 10, 3], [8, 3, 3], [6, 6, 4], [7, 5, 5]]
  for (const [boys, girls, G] of cases) {
    const roster = makeRoster(boys, girls)
    const { res } = await assign(roster, G, GENDER_STAGE())
    const kinds = kindsOf(res.members, roster)
    const byPool = {}
    kinds.forEach((kind, gi) => {
      if (kind === 'empty' || kind === 'mixed') return
      ;(byPool[kind] ||= []).push(res.members[gi].size)
    })
    for (const [pool, sizes] of Object.entries(byPool)) {
      const gap = Math.max(...sizes) - Math.min(...sizes)
      assert.ok(gap <= 1, `${boys} 男 ${girls} 女 → ${G} 组：${pool}生组人数 ${JSON.stringify(sizes)} 相差 ${gap}`)
    }
  }
})

// =========================================================================
// 边界：只有 1 个组时「男女分开」物理上不可能
//   → 正确行为是全部塞进唯一那组（绝不丢人），满足率记 0 而不是谎报 100%
// =========================================================================
test('G=1 且男女混合：不丢人，满足率如实记 0', async () => {
  const roster = makeRoster(5, 3)
  const { placed, satisfaction } = await assign(roster, 1, GENDER_STAGE())
  assert.equal(placed, 8, '1 个组也必须装下全部 8 人')
  assert.equal(satisfaction.gender.done, 0, '男女混合分进同一组，这条条件一条也没达成')
  assert.equal(satisfaction.gender.total, 8)
})

test('G=1 且只有一种性别：满足率记满', async () => {
  const roster = makeRoster(0, 6)
  const { placed, satisfaction } = await assign(roster, 1, GENDER_STAGE())
  assert.equal(placed, 6)
  assert.equal(satisfaction.gender.done, 6)
})

// =========================================================================
// 守恒：balanced 模式与「性别条件叠在其他条件之后」也要守恒
// =========================================================================
test('balanced 模式不丢学生', async () => {
  for (const [boys, girls, G] of [[10, 2, 3], [4, 4, 3], [7, 7, 2]]) {
    const roster = makeRoster(boys, girls)
    const { placed } = await assign(roster, G, GENDER_STAGE('balanced'))
    assert.equal(placed, roster.length, `${boys} 男 ${girls} 女 ${G} 组 balanced 丢了人`)
  }
})

test('性别条件排在关系条件之后：先塞后分也不丢人', async () => {
  const roster = makeRoster(8, 4, 1)
  // 指定两个学生必须在同一组（关系条件会先往组里塞人，再跑性别条件）
  const stages = [
    { type: 'relation', kind: 'same', a: roster[0].id, b: roster[5].id, key: 'rel' },
    { type: 'gender', mode: 'single', key: 'gender' },
  ]
  const { placed } = await assign(roster, 3, stages)
  assert.equal(placed, roster.length)
})

// =========================================================================
// 属性扫描：一组笛卡尔积穷举，保证任何人数 / 组数组合都守恒
// =========================================================================
test('穷举 1~12 人 / 1~5 组：single 模式下人数始终守恒', async () => {
  const bad = []
  for (let G = 1; G <= 5; G++) {
    for (let boys = 0; boys <= 12; boys++) {
      for (let girls = 0; girls <= 12 - boys; girls++) {
        if (boys + girls === 0) continue
        const roster = makeRoster(boys, girls)
        const { placed } = await assign(roster, G, GENDER_STAGE())
        if (placed !== roster.length) bad.push(`${boys}男${girls}女/${G}组→${placed}/${roster.length}`)
      }
    }
  }
  assert.deepEqual(bad, [], '这些组合丢了学生：' + bad.slice(0, 10).join('，'))
})

// ---- F03-03：同组两名强制组长，流水线后者优先，前一条判 0% ----
// 累加式 mock（与真实 conditions.js 的 += 口径一致，不是本文件上面的覆盖式 =），
// 才能验出 disownLeader 的 done=-1 抵消是否让满足率真的归 0。
async function assignAccum(roster, G, stages) {
  const { useSmartGroupPipeline } = await loadPipeline()
  const satisfaction = { value: {} }
  const ctx = {
    roster: { value: roster },
    groups: { value: Array.from({ length: G }, (_, i) => ({ name: '组' + (i + 1) })) },
    stages: { value: stages },
    satisfaction,
    trackSatisfaction(key, done, total) {
      const e = satisfaction.value[key] || (satisfaction.value[key] = { done: 0, total: 0 })
      e.done += done
      e.total += total
    },
  }
  const { buildAssignment } = useSmartGroupPipeline(ctx)
  const res = buildAssignment()
  const pct = (key) => {
    const e = satisfaction.value[key]
    return !e || !e.total ? 0 : Math.round((e.done / e.total) * 100)
  }
  return { res, pct }
}

test('F03-03：同组两名强制组长，后指定的生效、先指定的满足率判 0%', async () => {
  const roster = [{ id: 1, 姓名: '甲' }, { id: 2, 姓名: '乙' }, { id: 3, 姓名: '丙' }]
  const stages = [
    { type: 'identity', kind: 'leader', studentId: 1, key: 'k1' }, // 先指定甲
    { type: 'identity', kind: 'leader', studentId: 2, key: 'k2' }, // 后指定乙
  ]
  const { res, pct } = await assignAccum(roster, 1, stages)
  // 最终组长是后指定的乙（流水线后者优先）
  assert.equal(roster[res.leaders[0]].姓名, '乙')
  // 关键：先指定的甲那条条件必须判 0%，不能像修复前那样两条都报 100%
  assert.equal(pct('k1'), 0, '被顶掉的先指定组长必须判 0%，不是 100%')
  assert.equal(pct('k2'), 100, '后指定的组长应正常满足')
})

test('F03-03 回归：单个组长正常 100%，不被误撤销', async () => {
  const roster = [{ id: 1, 姓名: '甲' }, { id: 2, 姓名: '乙' }, { id: 3,姓名: '丙' }]
  const stages = [{ type: 'identity', kind: 'leader', studentId: 1, key: 'k1' }]
  const { res, pct } = await assignAccum(roster, 1, stages)
  assert.equal(roster[res.leaders[0]].姓名, '甲')
  assert.equal(pct('k1'), 100, '只有一条组长条件时不该被撤销')
})

// =========================================================================
// C-048：buildRoster 姓名认人必须是 O(1) 索引，不是逐成员线性 find（O(n²)）。
// 早轮已把 byName 改成 Map，这里补一条真跑性能判据坐实「症状已消失」：
// 2000 名册 × 2000 分组表成员，Map 版毫秒级、线性 find 版百毫秒级。
// 变异反证：把 byName.get(n) 换回 filter 线性查找，同一判据必须超时红。
// =========================================================================
const ROSTER_2000 = {
  students: Array.from({ length: 2000 }, (_, i) => ({ id: i + 1, 姓名: '学生' + i, 性别: '男' })),
  groups: [{ members: Array.from({ length: 2000 }, (_, i) => ({ member_name: '学生' + i })) }],
}
const C048_REL = 'student-frontend/src/components/dialogs/SmartGroupDialog/SmartGroupDialog.pipeline.js'
function benchRoster(mod) {
  const t = process.hrtime.bigint()
  const roster = mod.buildRoster({ dataSource: 'table', ...ROSTER_2000 })
  const ms = Number(process.hrtime.bigint() - t) / 1e6
  return { roster, ms }
}

test('[行为·C-048] 2000×2000 buildRoster 用索引认人，快速且结果正确', async () => {
  const { buildRoster } = await loadBundledEsm(C048_REL)
  const { roster, ms } = benchRoster({ buildRoster })
  assert.equal(roster.length, 2000, '2000 名成员一个不能丢')
  assert.equal(roster[0].id, 1, '唯一命中姓名的成员要取回真实 id')
  assert.equal(roster[1999].id, 2000)
  assert.ok(ms < 60, `Map 索引版应在 60ms 内完成，实测 ${ms.toFixed(1)}ms —— 退化成线性 find 了`)
})

test('[变异反证·C-048] 换回线性 find 后，同一性能判据必须超时红', async () => {
  const { buildRoster } = await loadBundledEsm(C048_REL, (s) => {
    const out = s.replace(
      'const hits = byName.get(n)',
      'const hits = rosterStudents.filter(s => String((s && s.姓名) || "").trim() === n)',
    )
    if (out === s) throw new Error('变异未匹配：byName 索引写法变了，需同步更新变异串')
    return out
  })
  const { ms } = benchRoster({ buildRoster })
  assert.ok(ms >= 60, `线性 find 版应超 60ms（实测 ${ms.toFixed(1)}ms），否则这条判据抓不住 O(n²) 退化`)
})
