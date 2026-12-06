// ===== 智能分组：核心分组算法 =====
// 纯代码搬运自 SmartGroupDialog.vue 的 methods，未改写逻辑；经 ctx 闭包调用（script setup）。
// ctx 契约：{ roster, groups, stages, satisfaction, trackSatisfaction }（状态为 ref，模块内用 .value）。
// Fisher-Yates 洗牌
export function shuffle(arr) {
  const a = [...arr]
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1))
      ;[a[i], a[j]] = [a[j], a[i]]
  }
  return a
}

// ===== 数据源：本次分组用哪些人 =====
// dataSource:
//   'table' = 只把当前分组表里已有的人重新分组（名册能对上 id 的取名册对象，对不上的算临时同学）
//   'all'   = 学生表里的全班同学；includeNew 为真时再带上分组表里的陌生同学
// includeNew: 用户在「发现有新同学」弹窗里选了「参与」才为真（只影响 'all'）
export function buildRoster({ dataSource, students = [], groups = [], includeNew = false }) {
  const named = s => String((s && s.姓名) || '').trim()
  const rosterStudents = (students || []).filter(s => named(s))
  // 姓名 → 名册对象。重名时要能看出「这个姓名不唯一」，不能再 find 到第一个人
  // 就当成他（第二人会拿到第一人的 id / 性别，后续 relation/gender 条件全错配，F03-05）。
  const byName = new Map()
  for (const s of rosterStudents) {
    const n = named(s)
    if (!byName.has(n)) byName.set(n, [])
    byName.get(n).push(s)
  }
  // 分组表里的成员名（按出现顺序去重）
  const memberNames = []
  const seen = new Set()
  for (const g of groups || []) {
    for (const m of (g.members || [])) {
      const n = String((m && m.member_name) || '').trim()
      if (n && !seen.has(n)) { seen.add(n); memberNames.push(n) }
    }
  }
  const known = new Set(rosterStudents.map(named))
  if (dataSource === 'table') {
    // 只重排已经在表里的人：能对上名册的取名册对象（带 id / 性别），对不上的用临时对象。
    // 重名（命中多个名册对象）同样按临时对象处理 —— 成员记录里没有学生 id，
    // 用姓名猜人只会把第二人当成第一人。
    // 表里的人一律带上（含名册外的新同学）——「现有分组表格」就是以表里的内容为准
    return memberNames.map(n => {
      const hits = byName.get(n)
      return hits && hits.length === 1 ? hits[0] : { 姓名: n }
    })
  }
  // 全部同学：名册全员（带 id / 性别）
  if (!includeNew) return rosterStudents
  // 名册外的新同学按用户选择附在后面
  const extras = memberNames.filter(n => !known.has(n)).map(n => ({ 姓名: n }))
  return extras.length ? rosterStudents.concat(extras) : rosterStudents
}

// 可选条件：宿舍维度的男女构成由组决定，不再提供「性别比例」条件；
// 普通维度照旧三种都给。抽成纯函数便于钉住入口行为（源码里只有这一处定义）。
export function conditionChipsFor(isDormitory) {
  const chips = [
    { type: 'relation', label: '特殊关系' },
    { type: 'identity', label: '指定身份' },
  ]
  return isDormitory ? chips : chips.concat({ type: 'gender', label: '性别比例' })
}

// 数据源切换时清空条件里绑定的学生选择。
// table / all 的名单不是同一批人：旧 id 在新名单里可能根本不存在，
// 留着就会「条件静默失效 + 下拉不回显」（A5-04）。统一在这里清，避免每个切换点各写一遍。
export function clearStudentSelections(stages) {
  for (const st of stages || []) {
    if (st.type === 'relation') { st.a = ''; st.b = '' }
    else if (st.type === 'identity') st.studentId = ''
  }
}

export function useSmartGroupPipeline(ctx) {
  return {
    // ==================== 流水线分组算法（核心） ====================
    // 把班级学生分配到 G 个小组；按 stages 顺序依次应用，后一条件可覆盖前一条件。
    // 返回 { members: Set[si] 每个组的学生下标, leaders: leaders[g]=学生下标|null,
    //         forcedLeaders: Set, notLeaders: Set }
    buildAssignment() {
      const roster = ctx.roster.value
      const G = ctx.groups.value.length
      // 内置宿舍的组自带 gender（0=男 1=女，空值按男，与 syncGenderGroups 同口径）。
      // 学生按性别只进对应池；普通维度 pools 为 null，性别条件照常走 applyGender。
      const dormGender = ctx.isDormitory && ctx.isDormitory.value
        ? ctx.groups.value.map(g => Number(g.gender) === 1 ? '女' : '男')
        : null
      const pools = dormGender ? {
        男: dormGender.flatMap((g, i) => g === '男' ? [i] : []),
        女: dormGender.flatMap((g, i) => g === '女' ? [i] : []),
      } : null
      ctx.satisfaction.value = {}
      const members = Array.from({ length: G }, () => new Set()) // 组 -> 学生下标集合
      const leaders = Array(G).fill(null)                          // 组 -> 组长学生下标
      const forcedLeaders = new Set()
      const notLeaders = new Set()
      // F03-03：si -> 指定它为组长的那条条件的 key。同组被后一条覆盖时，
      // 据此把前一条的满足记账撤销（记 -1）、并从 forcedLeaders 移走，避免误报 100%。
      const leaderKey = new Map()

      const total = roster.length
      if (G === 0) return { members, leaders, total, target: 0, eligible: new Set(), unassigned: total }
      // 「每组人数」是分组规格，不是可以超员的建议值：可分配位置 = 组数 × 上限，
      // 多出来的学生不参与本次分组（不出现在任何组里），而不是硬塞成超员组。
      const cap = ctx.perGroupLimit && ctx.perGroupLimit.value > 0
        ? Math.floor(Number(ctx.perGroupLimit.value)) || 0
        : 0
      const target = cap > 0
        ? Math.min(Math.max(1, Math.ceil(total / G)), cap)
        : Math.max(1, Math.ceil(total / G))
      const seats = G * target
      const idxs = shuffle(roster.map((_, i) => i)).slice(0, Math.min(total, seats))
      const eligible = new Set(idxs)
      // 初始：洗牌 + 均匀分配（最小组优先），只放参与分组的人。
      // 旧实现按 i % G 轮转：一旦人数超过可分配位置，多出来的人会从第 0 组
      // 重新轮一遍，全堆到前几组（「不够的组全塞第一组」）。
      for (const si of idxs) {
        if (!pools) { members[leastLoadedGroup(members)].add(si); continue }
        const pool = pools[roster[si].性别 === '女' ? '女' : '男']
        if (!pool.length) continue // 该性别没有宿舍：宁可落选，也不塞进异性别组
        members[leastLoadedIn(members, pool)].add(si)
      }

      // 某性别没有对应宿舍（或池已满）时人会落选；同步从 eligible 移除，
      // 否则关系条件会拿到 groupOf = -1 的人，写到 members[-1] 上。
      if (pools) for (const si of [...eligible]) if (groupOf(members, si) < 0) eligible.delete(si)

      // 依次应用流水线条件（条件只作用于参与分组的人）
      for (const st of ctx.stages.value) {
        if (st.type === 'relation') applyRelation(ctx, st, roster, members, leaders, forcedLeaders, notLeaders, target, G, eligible)
        else if (st.type === 'identity') applyIdentity(ctx, st, roster, members, leaders, forcedLeaders, notLeaders, leaderKey, eligible)
        // 宿舍的男女构成由组决定，性别比例条件不再参与（入口也不再提供这个条件）
        else if (st.type === 'gender' && !pools) applyGender(ctx, st, roster, members, target, G, eligible)
      }
      // 关系条件可以把人挪进异性别组，收尾按性别池归位，保证预览里不会男女混住。
      if (pools) enforceDormGender(members, leaders, roster, pools)

      // 收尾：保证指定组长的成立；补充每组一个组长
      // F03-03：同组多个强制组长时，流水线后者优先——把前一个人的满足记账撤销（0%）、
      // 从 forcedLeaders 移走，再写当前这位。不静默保留前一条的 100% 假满足。
      for (const si of forcedLeaders) {
        const g = groupOf(members, si)
        if (g < 0) continue
        const prev = leaders[g]
        if (prev != null && prev !== si) disownLeader(ctx, prev, forcedLeaders, leaderKey)
        leaders[g] = si
        leaderKey.set(si, leaderKey.get(si) || '')
      }
      for (const si of notLeaders) {
        const g = groupOf(members, si)
        if (g >= 0 && leaders[g] === si) leaders[g] = null
      }
      for (let g = 0; g < G; g++) {
        if (members[g].size === 0 || leaders[g] !== null) continue
        for (const si of members[g]) {
          if (notLeaders.has(si)) continue
          leaders[g] = si
          break
        }
      }
      // 性别条件也可能让一部分人落选（池装不下），以最终真正进组的人为准统计未分组人数。
      const assignedEligible = new Set()
      for (const set of members) for (const si of set) assignedEligible.add(si)
      return { members, leaders, total, target, eligible: assignedEligible, unassigned: total - assignedEligible.size }
    },
  }
}

// —— 以下为纯逻辑辅助（不碰组件状态）——
function groupOf(members, si) {
  for (let g = 0; g < members.length; g++) if (members[g].has(si)) return g
  return -1
}
// 当前人数最少的组（并列时取下标最小者）。分配一律走这里，
// 而不是「轮转序号 / 首个未满组」——后者在容量不够时会把溢出的人堆到同一组。
function leastLoadedGroup(members) {
  let best = 0
  for (let g = 1; g < members.length; g++) if (members[g].size < members[best].size) best = g
  return best
}
// 只在候选组里找人数最少的组（宿舍按性别分池后不能跨池取最小）
function leastLoadedIn(members, candidates) {
  let best = candidates[0]
  for (const g of candidates) if (members[g].size < members[best].size) best = g
  return best
}
const genderOfStudent = s => s && s.性别 === '女' ? '女' : '男'
const genderOfGroup = (pools, g) => pools['男'].includes(g) ? '男' : '女'
// 把错性别的人归位：先全摘出来，再按各自性别塞回对应池里人最少的组。
// 组长名额一并校准（applyIdentity 可能已经在异性别组设过组长）。
function enforceDormGender(members, leaders, roster, pools) {
  const misplaced = []
  members.forEach((set, g) => {
    const want = genderOfGroup(pools, g)
    for (const si of [...set]) if (genderOfStudent(roster[si]) !== want) misplaced.push(si)
  })
  for (const si of misplaced) for (const set of members) set.delete(si)
  for (const si of misplaced) {
    const pool = pools[genderOfStudent(roster[si])]
    if (pool && pool.length) members[leastLoadedIn(members, pool)].add(si)
  }
  for (let g = 0; g < leaders.length; g++) {
    const si = leaders[g]
    if (si != null && groupOf(members, si) !== g) leaders[g] = null
  }
}
function moveBody(members, leaders, si, from, to) {
  members[from].delete(si)
  members[to].add(si)
  if (leaders[from] === si) leaders[from] = null
}

// 特殊关系：XXX 和 YYY 在一组 / 不在一组
function applyRelation(ctx, st, roster, members, leaders, forcedLeaders, notLeaders, target, G, eligible) {
  const a = st.a, b = st.b
  if (!a || !b) return
  const ia = roster.findIndex(s => String(s.id) === String(a))
  const ib = roster.findIndex(s => String(s.id) === String(b))
  if (ia < 0 || ib < 0 || ia === ib) return
  // 超出每组上限落选的人不参与关系条件：groupOf 会返回 -1，误判成「已分在不同组」
  if (!eligible.has(ia) || !eligible.has(ib)) {
    ctx.trackSatisfaction(st.key, 0, 1)
    return
  }
  const ga = groupOf(members, ia)
  const gb = groupOf(members, ib)
  let ok = false
  if (st.kind === 'apart') {
    if (ga !== gb) {
      ok = true
    } else {
      // 把 b 移到另一个人数还够的小组
      for (let h = 0; h < G; h++) {
        if (h === ga || members[h].size >= target) continue
        moveBody(members, leaders, ib, gb, h)
        ok = true
        break
      }
      // 满组兜底（F03-01）：round-robin 后每组恰好 target，G=2 时永远找不到空位，
      // 拆散成功率实测只有 55.6%。这里与另一组一名「自由成员」互换：
      // b 去 h 组、victim 来 gb 组，两组人数不变。
      if (!ok) {
        for (let h = 0; h < G; h++) {
          if (h === gb) continue
          const victim = pickSwappable(ctx, roster, members, leaders, forcedLeaders, notLeaders, h, st.key, [ia, ib])
          if (victim < 0) continue
          if (relationConflict(ctx, roster, members, ib, h, st.key)) continue
          moveBody(members, leaders, ib, gb, h)
          moveBody(members, leaders, victim, h, gb)
          ok = true
          break
        }
      }
    }
  } else { // together
    if (ga === gb) {
      ok = true
    } else {
      if (members[ga].size < target) { moveBody(members, leaders, ib, gb, ga); ok = true }
      else if (members[gb].size < target) { moveBody(members, leaders, ia, ga, gb); ok = true }
      // 满组兜底（同 F03-01）：两组皆满时与对方组里的自由成员互换。
      if (!ok) {
        const victim = pickSwappable(ctx, roster, members, leaders, forcedLeaders, notLeaders, ga, st.key, [ia, ib])
        if (victim >= 0 && !relationConflict(ctx, roster, members, ib, ga, st.key)) {
          moveBody(members, leaders, ib, gb, ga)
          moveBody(members, leaders, victim, ga, gb)
          ok = true
        }
      }
      if (!ok) {
        const victim = pickSwappable(ctx, roster, members, leaders, forcedLeaders, notLeaders, gb, st.key, [ia, ib])
        if (victim >= 0 && !relationConflict(ctx, roster, members, ia, gb, st.key)) {
          moveBody(members, leaders, ia, ga, gb)
          moveBody(members, leaders, victim, gb, ga)
          ok = true
        }
      }
    }
  }
  ctx.trackSatisfaction(st.key, ok ? 1 : 0, 1)
}

// 交换兜底里可以动的人：不参与任何其它关系条件（动了会破坏已满足的条件）、
// 不是指定/禁任组长，也不是当前组长（换走会把组长位置弄空）。
function pickSwappable(ctx, roster, members, leaders, forcedLeaders, notLeaders, groupIdx, skipKey, exclude) {
  for (const si of members[groupIdx]) {
    if (si === exclude[0] || si === exclude[1]) continue
    if (forcedLeaders.has(si) || notLeaders.has(si)) continue
    if (leaders[groupIdx] === si) continue
    if (isRelationParticipant(ctx, roster, si, skipKey)) continue
    return si
  }
  return -1
}

function isRelationParticipant(ctx, roster, si, skipKey) {
  const id = roster[si] && roster[si].id
  if (id == null) return false
  for (const st of ctx.stages.value) {
    if (st.type !== 'relation' || st.key === skipKey || !st.a || !st.b) continue
    if (String(id) === String(st.a) || String(id) === String(st.b)) return true
  }
  return false
}

// 把 si 移到 to 组后，是否会让**其它**已应用的关系条件从满足变成违反。
function relationConflict(ctx, roster, members, si, to, skipKey) {
  for (const st of ctx.stages.value) {
    if (st.type !== 'relation' || st.key === skipKey || !st.a || !st.b) continue
    const ia = roster.findIndex(s => String(s.id) === String(st.a))
    const ib = roster.findIndex(s => String(s.id) === String(st.b))
    if (ia < 0 || ib < 0) continue
    if (si !== ia && si !== ib) continue
    const other = si === ia ? ib : ia
    if (st.kind === 'apart' ? groupOf(members, other) === to : groupOf(members, other) !== to) return true
  }
  return false
}

// F03-03：撤销某个被覆盖的强制组长——满足率记回 0（done -1，total 不动），
// 从 forcedLeaders 移走，清掉 key 映射。流水线后者优先，前一条不能继续报 100%。
function disownLeader(ctx, si, forcedLeaders, leaderKey) {
  const key = leaderKey.get(si)
  if (key) ctx.trackSatisfaction(key, -1, 0)
  forcedLeaders.delete(si)
  leaderKey.delete(si)
}

// 指定身份：XXX 担任/不担任 组长
function applyIdentity(ctx, st, roster, members, leaders, forcedLeaders, notLeaders, leaderKey, eligible) {
  const id = st.studentId
  if (!id) return
  const si = roster.findIndex(s => String(s.id) === String(id))
  if (si < 0 || !eligible.has(si)) return // 落选的人不占组长位
  const g = groupOf(members, si)
  let ok = false
  if (st.kind === 'leader') {
    // 同组已有别的强制组长：流水线后者优先，前一条撤销（0% + 移走），本条接管。
    if (g >= 0 && leaders[g] != null && leaders[g] !== si) {
      disownLeader(ctx, leaders[g], forcedLeaders, leaderKey)
    }
    forcedLeaders.add(si)
    leaderKey.set(si, st.key)
    notLeaders.delete(si)
    if (g >= 0) {
      leaders[g] = si
      ok = true
    }
  } else { // not-leader
    notLeaders.add(si)
    forcedLeaders.delete(si)
    leaderKey.delete(si)
    if (g >= 0 && leaders[g] === si) leaders[g] = null
    ok = true
  }
  ctx.trackSatisfaction(st.key, ok ? 1 : 0, 1)
}

// 性别比例：男女尽量均匀 / 全为男生或女生
function applyGender(ctx, st, roster, members, target, G, eligible) {
  const total = eligible.size
  if (total === 0) return
  const isBoy = s => s.性别 === '男'
  const isGirl = s => s.性别 === '女'
  const boyIdx = [], girlIdx = [], otherIdx = []
  roster.forEach((s, i) => {
    if (!eligible.has(i)) return // 落选的人不重新塞回组里
    if (isBoy(s)) boyIdx.push(i); else if (isGirl(s)) girlIdx.push(i); else otherIdx.push(i)
  })
  const totalBoy = boyIdx.length

  if (st.mode === 'single') {
    // 每组都放同一性别：男生组 + 女生组 按人数比例拆分。
    //
    // 容量必须按「本池人数 / 本池组数」单独算，不能沿用全局 target=ceil(total/G)：
    // 学生被拆成两个独立子池后，每组容量之和必须分别覆盖各自的池。
    // 旧实现用全局 target，子池组数少的那一侧装不下就静默丢弃——
    // 例如 4 男 4 女分 3 组：女生只有 1 个组、容量 3 < 4，凭空少 1 人；
    // 10 男 1 女分 3 组：男生 2 个组、容量 8 < 10，凭空少 2 人。
    const girls = girlIdx.concat(otherIdx)

    // 只有 1 个组时根本分不开（或压根没建组）：全部放进唯一那组，绝不能因为「没组可去」丢人。
    // 满足率按「是否只有一种性别」记 —— 混性别时这条条件本身就是不可满足的。
    if (G < 2) {
      for (let g = 0; g < G; g++) members[g] = new Set()
      if (G === 1) for (const si of eligible) members[0].add(si)
      const mixed = totalBoy > 0 && girls.length > 0
      ctx.trackSatisfaction(st.key, mixed || G === 0 ? 0 : total, total)
      return
    }

    let boyGroups = 0
    if (totalBoy > 0) {
      // 有女生时至少留 1 个组给女生（G≥2 已保证留得下）
      boyGroups = girls.length > 0
        ? Math.max(1, Math.min(G - 1, Math.round(G * totalBoy / total)))
        : G
    }
    const boyGroupIdxs = Array.from({ length: boyGroups }, (_, i) => i)
    const girlGroupIdxs = Array.from({ length: G - boyGroups }, (_, i) => boyGroups + i)
    // 清空现有分配
    for (let g = 0; g < G; g++) members[g] = new Set()
    // 池容量也必须受全局每组上限约束：女生只有 1 个组时 poolCapacity 会算出 6 人，
    // 而维度设的是每组 4 人 —— 装不下的那 2 人不参与分组，不能硬塞进超员组。
    // 只有维度明确设了「每组人数」时 target 才是硬上限；没设时它只是平均值，
    // 拿它去 clamp 会把本该能装下的学生误判成落选（旧「不丢人」语义）。
    const hardCap = ctx.perGroupLimit && ctx.perGroupLimit.value > 0 ? target : Infinity
    const boyCap = Math.min(poolCapacity(boyIdx.length, boyGroupIdxs.length), hardCap)
    const girlCap = Math.min(poolCapacity(girls.length, girlGroupIdxs.length), hardCap)
    distributeInto(members, boyIdx.slice(0, boyGroupIdxs.length * boyCap), boyGroupIdxs, boyCap)
    distributeInto(members, girls.slice(0, girlGroupIdxs.length * girlCap), girlGroupIdxs, girlCap)
    // 满足率：男生进男生组、女生/其他进女生组
    let done = 0
    const inBoyGroups = new Set(boyGroupIdxs)
    for (const si of boyIdx) { const g = groupOf(members, si); if (inBoyGroups.has(g)) done++ }
    for (const si of girlIdx.concat(otherIdx)) { const g = groupOf(members, si); if (!inBoyGroups.has(g)) done++ }
    ctx.trackSatisfaction(st.key, done, total)
    return
  }

  // balanced：男女尽量均匀 —— 把多余的男生调到男生少、且人数不满的小组
  // 没有男生时「男女均匀」是空命题，应视为满足，而不是拿 0/1 记 0%（F03-04）。
  if (totalBoy === 0) {
    ctx.trackSatisfaction(st.key, total, total)
    return
  }
  const desiredBoy = Math.round(totalBoy / G)
  const boysNow = Array(G).fill(0)
  boyIdx.forEach(si => boysNow[groupOf(members, si)]++)
  let guard = 0
  while (guard < 40) {
    guard++
    let moved = false
    for (let g = 0; g < G; g++) {
      if (boysNow[g] <= desiredBoy + 1) continue
      // 找一个男生少且未满的小组
      for (let h = 0; h < G; h++) {
        if (h === g || boysNow[h] >= desiredBoy || members[h].size >= target) continue
        const victim = [...members[g]].find(si => roster[si].性别 === '男')
        if (victim === undefined) break
        const fromG = groupOf(members, victim)
        moveBody(members, [], victim, fromG, h)
        boysNow[g]--; boysNow[h]++
        moved = true
        break
      }
      if (moved) break
    }
    if (!moved) break
  }
  // 满足率：落在 目标人数±1 小组里的男生数占比
  let done = 0
  for (const si of boyIdx) { const g = groupOf(members, si); if (Math.abs(boysNow[g] - desiredBoy) <= 1) done++ }
  ctx.trackSatisfaction(st.key, done, totalBoy || 1)
}

// 本池每组的容量：让池内学生均匀落到池内各组，且容量之和必然覆盖整池。
// 空组列表（该池无组可去）返回 0，由 distributeInto 的兜底处理。
function poolCapacity(poolSize, groupCount) {
  if (!groupCount) return 0
  return Math.max(1, Math.ceil(poolSize / groupCount))
}

// 把一组学生均匀填入某些小组。
//
// 不变量：**pool 里每个学生都必须落进某个组，绝不静默丢弃；溢出也必须摊平，不堆第一组**。
// 旧实现是「gi 轮转 + 找到未满组才 gi++」：一旦池内各组都到 cap，gi 就卡在原地，
// 剩下的人全塞进 groupIdxs[gi % len]（通常就是第一组）——老师看到的就是
// 「容量不够时整班挤到第一组」。改成最小组优先：未满的组里挑人最少的；
// 全满时仍在池内挑人最少的组放入（宁可各组多 1，也不丢人、不堆一组）。
export function distributeInto(members, studentIdxList, groupIdxs, cap) {
  if (groupIdxs.length === 0) return
  for (const si of studentIdxList) {
    const open = groupIdxs.filter(g => members[g].size < cap)
    const pool = open.length ? open : groupIdxs
    let target = pool[0]
    for (const g of pool) if (members[g].size < members[target].size) target = g
    members[target].add(si)
  }
}
