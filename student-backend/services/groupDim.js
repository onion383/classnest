// ==================== 分组（维度 / 小组 / 成员）的 SQL 出口 ====================
// 档 C · M12-B1：分组路由只保留 HTTP 形状、上限常量与「内置宿舍组 vs 普通维度」的分支判断，
// 语句与「读多次再写多次」的复合操作收在这里。
//
// 放进 service 的判据：这条操作如果**必须在一个事务里**才能保持一致性（增删组时的重排、
// 成员移动、导入的合并追加），整条搬进来 —— 事务边界跟着数据操作走，路由只收结果。
// 反过来，能由路由先算出来的判断（维度存不存在、是不是内置、组数/人数上限）仍留在路由。
const { db } = require('../db')
const { clientError } = require('../utils/sendError');
const { ensureProvisionalStudent, applyRowStudentRef, resolvePickedForImport } = require('./provisionalStudents')

// 上限常量唯一来源：HTTP 路由与容量守卫共用，避免「设置里能填 99、分组时按 50 拦」两处漂移。
const MAX_MEMBERS_PER_GROUP = 99;
const MAX_GROUP_COUNT = 50;

// ============ 维度 ============

// 确保存在内置的「宿舍组」默认维度（不可删除/不可改名，作为首页第一个 tab）
function ensureDefaultDimension() {
  const existing = db.prepare('SELECT * FROM group_dimensions WHERE is_default = 1').get()
  if (existing) return
  const existsByName = db.prepare('SELECT * FROM group_dimensions WHERE name = ?').get('宿舍组')
  const tx = db.transaction(() => {
    // 若已有同名普通维度，直接升级为默认；否则新建
    if (existsByName) {
      db.prepare('UPDATE group_dimensions SET is_default = 1, sort_order = 1 WHERE id = ?').run(existsByName.id)
    } else {
      db.prepare(
        `INSERT INTO group_dimensions (name, leader_title, members_per_group, group_count, is_default, sort_order, male_group_count, female_group_count) VALUES (?, '宿舍长', 6, 0, 1, 1, 0, 0)`
      ).run('宿舍组')
    }
  })
  tx()
}

// 列出所有分组维度（先确保内置默认维度存在）
function listDimensions() {
  ensureDefaultDimension()
  return db.prepare('SELECT * FROM group_dimensions ORDER BY sort_order, id').all()
}

// 维度原始行（含 is_default / 各类上限），供路由做分支与前缀判断
function dimensionById(id) {
  return db.prepare('SELECT * FROM group_dimensions WHERE id = ?').get(id)
}

// 读取某个维度及全部组/成员
function loadDimension(dimId) {
  const dim = dimensionById(dimId)
  if (!dim) return null
  const groups = db.prepare('SELECT id, name, gender, sort_order FROM groups WHERE dimension_id = ? ORDER BY sort_order, id').all(dimId)
  const membersStmt = db.prepare('SELECT id, group_id, student_id, member_name, remark FROM group_members WHERE group_id = ? ORDER BY sort_order, id')
  const data = groups.map(g => ({ ...g, members: membersStmt.all(g.id) }))
  return { dimension: dim, groups: data }
}

// 结构撤销快照：与前端 buildGroupSnapshot 完全同构（组 + 成员，成员按组内序号），
// 供写路由在同事务里生成 after——前端原本靠写后二次 GET 拿它，是「写后补登记」的窗口。
// 刻意不带 student_id：前端 before 快照也没有，两边结构必须一致，否则回插时字段错位。
function structureSnapshot(dimId) {
  const groups = db.prepare('SELECT id, name, gender, sort_order FROM groups WHERE dimension_id = ? ORDER BY sort_order, id').all(dimId)
  const membersStmt = db.prepare('SELECT id, member_name, remark FROM group_members WHERE group_id = ? ORDER BY sort_order, id')
  return groups.map(g => ({
    id: g.id,
    name: g.name,
    gender: g.gender == null ? null : g.gender,
    sort_order: g.sort_order,
    members: membersStmt.all(g.id).map((m, i) => ({
      id: m.id,
      member_name: m.member_name,
      remark: m.remark,
      sort_order: i + 1,
    })),
  }))
}

// 新增维度（按组数自动初始化小组）；返回新维度 id
function createDimension({ name, leaderTitle = '', membersPerGroup = 0, groupCount = 0 }) {
  const maxSort = db.prepare('SELECT MAX(sort_order) AS max FROM group_dimensions').get().max || 0
  const tx = db.transaction(() => {
    const result = db.prepare(
      `INSERT INTO group_dimensions (name, leader_title, members_per_group, group_count, sort_order) VALUES (?, ?, ?, ?, ?)`
    ).run(String(name).trim(), String(leaderTitle).trim(), membersPerGroup, groupCount, maxSort + 1)
    const dimId = result.lastInsertRowid
    insertGroups(dimId, '', groupCount)
    return dimId
  })
  return tx()
}

// 内置宿舍组：组名不可改，只更新组长称呼 / 每组人数 / 男女生宿舍数，然后同步组
function updateDefaultDimension(id, { leaderTitle, membersPerGroup, maleCount, femaleCount }) {
  const tx = db.transaction(() => {
    db.prepare(
      `UPDATE group_dimensions SET leader_title = ?, members_per_group = ?, male_group_count = ?, female_group_count = ? WHERE id = ?`
    ).run(leaderTitle, membersPerGroup, maleCount, femaleCount, id)
    syncGenderGroups(id, maleCount, femaleCount)
  })
  tx()
}

// 普通维度：更新四项设置并同步组数量
function updateDimension(id, { name, leaderTitle, membersPerGroup, groupCount }) {
  const tx = db.transaction(() => {
    db.prepare(
      `UPDATE group_dimensions SET name = ?, leader_title = ?, members_per_group = ?, group_count = ? WHERE id = ?`
    ).run(name, leaderTitle, membersPerGroup, groupCount, id)
    syncGroups(id, groupCount)
  })
  tx()
}

// 删除维度的排序快照：必须取**删除前**的值 —— 删除后会把剩余维度重排成 1..n，
// 撤销时若只重插维度行，其余维度的 sort_order 已被改过，顺序回不到原样。
function dimensionSortSnapshot() {
  return db.prepare('SELECT id, sort_order FROM group_dimensions ORDER BY sort_order, id').all()
}

// 删除维度（级联组与成员 + 重排剩余维度）；返回删除前的完整快照供撤销
function deleteDimension(id) {
  const dim = dimensionById(id)
  if (!dim) return null
  const groups = db.prepare('SELECT * FROM groups WHERE dimension_id = ? ORDER BY sort_order, id').all(id)
  const groupIds = groups.map((g) => g.id)
  // 成员按组一次性取回（含 id / sort_order），撤销时可直接重建
  const members = groupIds.length
    ? db.prepare(`SELECT * FROM group_members WHERE group_id IN (${groupIds.map(() => '?').join(',')}) ORDER BY group_id, sort_order, id`).all(...groupIds)
    : []
  const sortOrders = dimensionSortSnapshot()
  const delMembers = db.prepare('DELETE FROM group_members WHERE group_id = ?')
  const tx = db.transaction(() => {
    for (const g of groups) delMembers.run(g.id)
    db.prepare('DELETE FROM groups WHERE dimension_id = ?').run(id)
    db.prepare('DELETE FROM group_dimensions WHERE id = ?').run(id)
    renumberDimensions()
  })
  tx()
  return { dimension: dim, groups, members, sortOrders }
}

// 维度内部排序重排成 1..n
function renumberDimensions() {
  const rest = db.prepare('SELECT id FROM group_dimensions ORDER BY sort_order, id').all()
  const upd = db.prepare('UPDATE group_dimensions SET sort_order = ? WHERE id = ?')
  rest.forEach((r, i) => upd.run(i + 1, r.id))
}

// 上移 / 下移一个维度。返回 false 表示已到边界（路由据此回 400）。
// 「确保内置默认维度存在」是一个**写**，必须与排序更新同事务 ——
// 它若独立提交，用户在「排序到边界」时也会凭空多出一个维度。
function moveDimension(id, direction) {
  let moved = false
  const tx = db.transaction(() => {
    ensureDefaultDimension()
    const dims = db.prepare('SELECT * FROM group_dimensions ORDER BY sort_order, id').all()
    const idx = dims.findIndex(d => d.id === id)
    const target = direction === 'up' ? idx - 1 : idx + 1
    if (idx < 0 || target < 0 || target >= dims.length) return
    const tmp = dims[idx]; dims[idx] = dims[target]; dims[target] = tmp
    const upd = db.prepare('UPDATE group_dimensions SET sort_order = ? WHERE id = ?')
    // 逐条 UPDATE 也放进同一个事务：中途失败时排序不会只改一半
    dims.forEach((d, i) => upd.run(i + 1, d.id))
    moved = true
  })
  tx()
  return moved
}

// ============ 小组 ============

// 在维度下追加 count 个空小组（组名留空，由用户填写）
function insertGroups(dimId, baseName = '', count) {
  const maxSort = db.prepare('SELECT MAX(sort_order) AS max FROM groups WHERE dimension_id = ?').get(dimId).max || 0
  const stmt = db.prepare('INSERT INTO groups (dimension_id, name, sort_order) VALUES (?, ?, ?)')
  for (let i = 0; i < count; i++) {
    stmt.run(dimId, baseName, maxSort + i + 1)
  }
}

// 将维度下的小组数量同步到 newCount：少了补、多了删（连同成员）
function syncGroups(dimId, newCount) {
  const existing = db.prepare('SELECT id FROM groups WHERE dimension_id = ? ORDER BY sort_order, id').all(dimId)
  if (existing.length < newCount) {
    insertGroups(dimId, '', newCount - existing.length)
  } else if (existing.length > newCount) {
    const removeList = existing.slice(newCount)
    const delMembers = db.prepare('DELETE FROM group_members WHERE group_id = ?')
    const delGroup = db.prepare('DELETE FROM groups WHERE id = ?')
    for (const g of removeList) {
      delMembers.run(g.id)
      delGroup.run(g.id)
    }
    renumberGroups(dimId)
  }
}

// 宿舍（内置）维度：按 男生宿舍数 + 女生宿舍数 同步组，组名带编号并标记性别。
// 只在数量变化时增删差额，并统一规范组名与排序。
// 不能像原来那样「全删重建」：老师只是改一下每组人数 / 组长称呼，全班宿舍分配
//（谁在几号宿舍）就会被一起清空，而这一步没有写撤销记录，等于不可恢复。
function syncGenderGroups(dimId, maleCount, femaleCount) {
  const groups = db.prepare('SELECT id, gender FROM groups WHERE dimension_id = ? ORDER BY sort_order, id').all(dimId)
  // 老数据的 gender 可能为空：按「男」处理（原实现也是先男后女）
  const male = groups.filter(g => Number(g.gender) !== 1)
  const female = groups.filter(g => Number(g.gender) === 1)

  const delMembers = db.prepare('DELETE FROM group_members WHERE group_id = ?')
  const delGroup = db.prepare('DELETE FROM groups WHERE id = ?')
  const updGroup = db.prepare('UPDATE groups SET name = ?, gender = ?, sort_order = ? WHERE id = ?')
  const insGroup = db.prepare('INSERT INTO groups (dimension_id, name, gender, sort_order) VALUES (?, ?, ?, ?)')

  let sort = 1
  const plans = [
    { list: male, count: maleCount, prefix: '男生宿舍', gender: 0 },
    { list: female, count: femaleCount, prefix: '女生宿舍', gender: 1 },
  ]
  plans.forEach(({ list, count, prefix, gender }) => {
    // 多出来的组从尾部删（连同成员）
    for (let i = count; i < list.length; i++) {
      delMembers.run(list[i].id)
      delGroup.run(list[i].id)
    }
    for (let i = 0; i < count; i++) {
      const name = `${prefix}${i + 1}`
      // 保留的组只改名/性别/排序，id 不变 → 成员分配原样留着
      if (i < list.length) updGroup.run(name, gender, sort++, list[i].id)
      else insGroup.run(dimId, name, gender, sort++)
    }
  })
}

function groupById(id) {
  return db.prepare('SELECT * FROM groups WHERE id = ?').get(id)
}

function groupCount(dimId) {
  return db.prepare('SELECT COUNT(*) AS c FROM groups WHERE dimension_id = ?').get(dimId).c
}

// ===== 容量：与智能分组写回的单组上限同一口径 =====
// 每组上限沿用 apply-grouping / 加成员 / 跨组移动一直用的那条：维度设了就取它（不超硬上限），
// 没设就用硬上限。总容量 = 实际小组数 × 每组上限，不读已写进组里的人数
//（那是「已经分了多少」，不是「能分多少」）。
function perGroupLimitOf(dim) {
  return dim && dim.members_per_group > 0
    ? Math.min(dim.members_per_group, MAX_MEMBERS_PER_GROUP)
    : MAX_MEMBERS_PER_GROUP;
}
function capacityOf(dimId) {
  const dim = dimensionById(Number(dimId));
  if (!dim) return null;
  const groups = groupCount(dim.id);
  const perGroup = perGroupLimitOf(dim);
  // 与座位容量同一人数口径：学生表里的每个人（含临时学生）都得有位置。
  const students = db.prepare('SELECT COUNT(*) AS n FROM students').get().n;
  const capacity = groups * perGroup;
  return { id: dim.id, name: dim.name, groups, perGroup, students, capacity, shortage: Math.max(0, students - capacity) };
}
// 内置宿舍写回校验：学生性别必须和组的男/女标记一致（0=男 1=女，空按男）。
// 「性别」是学生表的自定义列，不在固定 schema 里：列不存在时无从判断，由前端的
// 「未指定性别」提示兜住（那时没人会进组）；列存在时以库里的值为准，不信任前端传参。
function dormGenderMismatch(dimId, groupsInput, studentIds) {
  const dim = dimensionById(dimId)
  if (!dim || !dim.is_default) return null
  const groups = db.prepare('SELECT id, gender FROM groups WHERE dimension_id = ? ORDER BY sort_order, id').all(dimId)
  const hasGenderCol = db.prepare('PRAGMA table_info(students)').all().some(c => c.name === '性别')
  if (!hasGenderCol) return null
  const byId = db.prepare('SELECT 性别 FROM students WHERE id = ?')
  const byName = db.prepare('SELECT 性别 FROM students WHERE 姓名 = ?')
  for (let gi = 0; gi < groupsInput.length; gi++) {
    const expected = Number(groups[gi] && groups[gi].gender) === 1 ? '女' : '男'
    const names = Array.isArray(groupsInput[gi]) ? groupsInput[gi] : []
    for (let i = 0; i < names.length; i++) {
      const name = String(names[i] ?? '').trim()
      if (!name) continue
      const sid = studentIds && studentIds[`${gi}:${i}`]
      let row = sid != null ? byId.get(sid) : null
      if (!row && sid == null) {
        const hits = byName.all(name)
        if (hits.length === 1) row = hits[0]
      }
      const actual = row && row.性别
      if (actual !== expected) {
        return `第 ${gi + 1} 组是${expected}生宿舍，「${name}」${actual ? `性别为${actual}` : '未指定性别'}，不能写入`
      }
    }
  }
  return null
}

// 新增一个组（排到末尾）；返回新组 id
function addGroup(dimId, name) {
  const maxSort = db.prepare('SELECT MAX(sort_order) AS max FROM groups WHERE dimension_id = ?').get(dimId).max || 0
  const result = db.prepare(
    `INSERT INTO groups (dimension_id, name, sort_order) VALUES (?, ?, ?)`
  ).run(dimId, String(name).trim(), maxSort + 1)
  return result.lastInsertRowid
}

function renameGroup(id, name) {
  db.prepare('UPDATE groups SET name = ? WHERE id = ?').run(String(name).trim(), id)
}

// 批量改名（组名自动编号）：整批一个事务。任何一个 id 不存在就整体回滚，
// 避免出现「前 6 个组叫第X组、后 2 个还是旧名」的半截状态。
function renameGroupsBatch(items) {
  const stmt = db.prepare('UPDATE groups SET name = ? WHERE id = ?')
  let updated = 0
  db.transaction(() => {
    for (const { id, name } of items) {
      const r = stmt.run(String(name).trim(), id)
      if (!r.changes) {
        const err = new Error(`小组 ${id} 不存在`)
        err.status = 404
        throw err
      }
      updated++
    }
  })()
  return updated
}

// 删除组（级联成员 + 同维度重排）
function deleteGroup(id, dimensionId) {
  const tx = db.transaction(() => {
    db.prepare('DELETE FROM group_members WHERE group_id = ?').run(id)
    db.prepare('DELETE FROM groups WHERE id = ?').run(id)
    renumberGroups(dimensionId)
  })
  tx()
}

function renumberGroups(dimId) {
  const rest = db.prepare('SELECT id FROM groups WHERE dimension_id = ? ORDER BY sort_order, id').all(dimId)
  const upd = db.prepare('UPDATE groups SET sort_order = ? WHERE id = ?')
  rest.forEach((r, i) => upd.run(i + 1, r.id))
}

// ============ 组成员 ============

// 成员这一行最终存哪个人：`{ student_id, member_name }` 两个值一起定。
//
// 优先用调用方给的 student_id（前端从名册选的人）—— 这是同名两人能各自独立的关键：
// 按姓名永远分不出「1 号张子涵」和「31 号张子涵」，只有 id 能。
// 没给 id 时退回按姓名认人（手输姓名 / Excel 导入 / AI 提案都走这条）。
// id 指向不存在的学生 → 抛错：那是调用方的 bug，静默留空会让成员悄悄脱离名册。
function resolveMemberRef(name, studentId) {
  const row = { member_name: String(name == null ? '' : name).trim(), student_id: studentId }
  const r = applyRowStudentRef('group_members', row)
  return {
    name: row.member_name,
    studentId: row.student_id == null ? null : Number(row.student_id),
    is_provisional: !!(r && r.is_provisional),
    created: !!(r && r.created),
  }
}

function memberById(id) {
  return db.prepare('SELECT * FROM group_members WHERE id = ?').get(id)
}

function memberCount(groupId) {
  return db.prepare('SELECT COUNT(*) AS c FROM group_members WHERE group_id = ?').get(groupId).c
}

// 新增成员：新名字也要有稳定身份 —— 解析/建档与写成员在同一个事务里，
// 避免「建了临时学生但成员没插进去」的半截状态。
// student_id 是权威引用，member_name 只是快照；同名歧义时 id 留空、姓名照存
// （不替用户猜，与 cadres / leaves 同口径）。
function addMember(groupId, name, remark, studentId = null) {
  const maxSort = db.prepare('SELECT MAX(sort_order) AS max FROM group_members WHERE group_id = ?').get(groupId).max || 0
  let result
  let ref = null
  db.transaction(() => {
    ref = resolveMemberRef(name, studentId)
    result = db.prepare(
      `INSERT INTO group_members (group_id, student_id, member_name, remark, sort_order) VALUES (?, ?, ?, ?, ?)`
    ).run(groupId, ref.studentId, ref.name, String(remark).trim(), maxSort + 1)
  })()
  return {
    id: result.lastInsertRowid,
    student: { name: ref.name, id: ref.studentId, is_provisional: ref.is_provisional, created: ref.created },
  }
}

// 修改成员。三种情况分开处理，别把「只改备注」也当成换人：
//   ① 给了 student_id     → 换人：姓名字以 students.姓名 为准（快照不能覆盖权威）
//   ② 姓名真的变了        → 重新认人；认不出（空名 / 同名歧义）就清空 id，
//                           留着旧 id 会把「改名前那个人」的引用错挂到新名字上
//   ③ 只改备注 / 姓名没变 → **保留原 student_id**（重认会让原本绑对的人被歧义冲成 null，
//                           这是实际会踩的退化：前端 PUT 永远把 member_name 一起带上）
function updateMember(id, { memberName, remark, studentId }) {
  const m = memberById(id)
  if (!m) return null
  const nextName = memberName !== undefined ? String(memberName).trim() : m.member_name
  let finalName = nextName
  let finalStudentId = m.student_id == null ? null : Number(m.student_id)
  db.transaction(() => {
    let nextStudentId = m.student_id
    if (studentId !== undefined && studentId !== null) {
      const ref = resolveMemberRef(nextName, studentId)
      finalName = ref.name
      nextStudentId = ref.studentId
    } else if (memberName !== undefined && nextName !== m.member_name) {
      const ref = resolveMemberRef(nextName, null)
      finalName = ref.name
      nextStudentId = ref.studentId
    } else if (nextStudentId == null && nextName) {
      // 历史行（student_id 为空）顺便补绑；认不出就继续留空，不阻塞保存
      const ref = resolveMemberRef(nextName, null)
      nextStudentId = ref.studentId
    }
    finalStudentId = nextStudentId == null ? null : Number(nextStudentId)
    db.prepare('UPDATE group_members SET student_id = ?, member_name = ?, remark = ? WHERE id = ?').run(
      nextStudentId,
      finalName,
      remark !== undefined ? String(remark).trim() : m.remark,
      id
    )
  })()
  // 返回权威引用：撤销「改名」时不能靠姓名重新猜人（同名会歧义并把 student_id 清空，
  // 见 v7 §5-4），调用方要把这次解析出的 id 一起记进撤销 payload。
  return { name: finalName, studentId: finalStudentId }
}

// 删除成员并重排同组
function deleteMember(id) {
  const m = memberById(id)
  if (!m) return false
  const tx = db.transaction(() => {
    db.prepare('DELETE FROM group_members WHERE id = ?').run(id)
    renumberMembers(m.group_id)
  })
  tx()
  return true
}

function renumberMembers(groupId) {
  const rest = db.prepare('SELECT id FROM group_members WHERE group_id = ? ORDER BY sort_order, id').all(groupId)
  const upd = db.prepare('UPDATE group_members SET sort_order = ? WHERE id = ?')
  rest.forEach((r, i) => upd.run(i + 1, r.id))
}

// 移动成员（同组排序 / 跨组移动），targetIndex 为移动后的最终位置（0 起）
function moveMember(memberId, sourceGroupId, targetGroupId, targetIndex) {
  const getIds = (gid) => db.prepare('SELECT id FROM group_members WHERE group_id = ? ORDER BY sort_order, id').all(gid).map(r => r.id)
  const upd = db.prepare('UPDATE group_members SET sort_order = ? WHERE id = ?')
  const tx = db.transaction(() => {
    if (sourceGroupId === targetGroupId) {
      const ids = getIds(sourceGroupId).filter(id => id !== memberId)
      const idx = Math.min(targetIndex, ids.length)
      ids.splice(idx, 0, memberId)
      ids.forEach((id, i) => upd.run(i + 1, id))
    } else {
      // 从源组移除并重排
      const srcIds = getIds(sourceGroupId).filter(id => id !== memberId)
      srcIds.forEach((id, i) => upd.run(i + 1, id))
      // 改到目标组
      db.prepare('UPDATE group_members SET group_id = ? WHERE id = ?').run(targetGroupId, memberId)
      // 插入目标组并重排
      const ids = getIds(targetGroupId).filter(id => id !== memberId)
      const idx = Math.min(targetIndex, ids.length)
      ids.splice(idx, 0, memberId)
      ids.forEach((id, i) => upd.run(i + 1, id))
    }
  })
  tx()
}

// 智能分组写回：清空该维度下所有小组成员，再按顺序把姓名写回对应（第 i 组 → groups[i]）
// 与单条新增同口径：写回的姓名也要有学生记录（智能分组的结果理论上全来自名册，
// 但接口允许传任意姓名，漏了这一步就会留下「成员存在、名册查无此人」的孤儿）。
function replaceGroupMembers(dimId, groupsInput, studentIds) {
  const groups = db.prepare('SELECT id FROM groups WHERE dimension_id = ? ORDER BY sort_order, id').all(dimId)
  const tx = db.transaction(() => {
    const delMembers = db.prepare('DELETE FROM group_members WHERE group_id = ?')
    const insert = db.prepare('INSERT INTO group_members (group_id, student_id, member_name, remark, sort_order) VALUES (?, ?, ?, ?, ?)')
    groups.forEach((g, gi) => {
      delMembers.run(g.id)
      const names = groupsInput[gi] || []
      names.forEach((name, i) => {
        const n = String(name || '').trim()
        if (!n) return
        // 智能分组结果来自名册（带 id），写回时用 id 定人；同名两人不再被并成一条。
        // 没给 id（外部直接调接口 / 名册外姓名）时维持旧的按姓名认人。
        const picked = studentIds && studentIds[`${gi}:${i}`]
        const stu = picked === undefined || picked === null
          ? ensureProvisionalStudent(n)
          : resolvePickedForImport(picked, n)
        const nameStored = stu && stu.name ? stu.name : n
        insert.run(g.id, stu && stu.id ? stu.id : null, nameStored, '', i + 1)
      })
    })
  })
  tx()
}

/**
 * 导入成员：语义是「合并追加」—— 同名小组存在则复用，不存在时按 allowCreateGroups 决定
 * 是新建还是报错；同一小组内重复姓名跳过，不会重复写入。
 * entries: [{ groupName, memberName, remark, rowNo, picked? }]，按行顺序处理（报错带行号）。
 * picked 为同名选人结果（学生 id / 'new'）：传了就按用户选的人落 id，没传维持按姓名认人。
 * 返回 { createdGroups, addedMembers, skippedMembers }；出错抛 Error，外层事务整体回滚。
 */
function importMembers({ dimId, entries, allowCreateGroups, perGroupLimit, maxGroupCount }) {
  let createdGroups = 0
  let addedMembers = 0
  let skippedMembers = 0

  const tx = db.transaction(() => {
    const findGroup = db.prepare('SELECT id, name FROM groups WHERE dimension_id = ? AND name = ? ORDER BY sort_order, id LIMIT 1')
    const insertGroup = db.prepare('INSERT INTO groups (dimension_id, name, sort_order) VALUES (?, ?, ?)')
    const findMember = db.prepare('SELECT id FROM group_members WHERE group_id = ? AND member_name = ?')
    // 显式选了人时按 student_id 判重（V9-I-73）：同名两人各占一行；没 id 的 legacy 行仍按姓名兜底
    const findMemberByStudent = db.prepare('SELECT id FROM group_members WHERE group_id = ? AND student_id = ?')
    const insertMember = db.prepare('INSERT INTO group_members (group_id, student_id, member_name, remark, sort_order) VALUES (?, ?, ?, ?, ?)')
    const countMembers = db.prepare('SELECT COUNT(*) AS n FROM group_members WHERE group_id = ?')
    const maxGroupSort = db.prepare('SELECT COALESCE(MAX(sort_order), 0) AS m FROM groups WHERE dimension_id = ?')
    const maxMemberSort = db.prepare('SELECT COALESCE(MAX(sort_order), 0) AS m FROM group_members WHERE group_id = ?')
    const countGroups = db.prepare('SELECT COUNT(*) AS n FROM groups WHERE dimension_id = ?')

    for (const { groupName, memberName, remark, rowNo, picked } of entries) {
      let group = findGroup.get(dimId, groupName)
      if (!group) {
        if (!allowCreateGroups) {
          throw clientError(`第 ${rowNo} 行：内置宿舍组不能新建小组「${groupName}」，请先在「设置」里调整男/女生宿舍数`)
        }
        if (countGroups.get(dimId).n >= maxGroupCount) {
          throw clientError(`第 ${rowNo} 行：小组数量不能超过 ${maxGroupCount} 个`)
        }
        const sort = (maxGroupSort.get(dimId).m || 0) + 1
        const info = insertGroup.run(dimId, groupName, sort)
        group = { id: info.lastInsertRowid, name: groupName }
        createdGroups += 1
      }

      // 同名选人优先：用户选了具体人（含 'new'）就落那个 id；没选维持旧的按姓名认人。
      // 非法 id 由 resolvePickedForImport 抛 400，外层事务整体回滚。
      // 判重必须在解析之后：有 id 按 student_id（同名两人各自独立），无 id 才按姓名兜底。
      const stu = picked === undefined || picked === null
        ? ensureProvisionalStudent(memberName)
        : resolvePickedForImport(picked, memberName)
      const studentId = stu && stu.id ? stu.id : null
      if (studentId
        ? findMemberByStudent.get(group.id, studentId)
        : findMember.get(group.id, memberName)) {
        skippedMembers += 1
        continue
      }
      const cur = countMembers.get(group.id).n
      if (cur >= perGroupLimit) {
        throw clientError(`第 ${rowNo} 行：「${group.name}」人数已达上限 ${perGroupLimit} 人`)
      }
      const sort = (maxMemberSort.get(group.id).m || 0) + 1
      const memberNameStored = stu && stu.name ? stu.name : memberName
      insertMember.run(group.id, stu && stu.id ? stu.id : null, memberNameStored, remark, sort)
      addedMembers += 1
    }
  })
  tx()
  return { createdGroups, addedMembers, skippedMembers }
}

module.exports = {
  listDimensions,
  dimensionById,
  loadDimension,
  structureSnapshot,
  createDimension,
  updateDefaultDimension,
  updateDimension,
  deleteDimension,
  moveDimension,
  groupById,
  groupCount,
  MAX_MEMBERS_PER_GROUP,
  MAX_GROUP_COUNT,
  perGroupLimitOf,
  capacityOf,
  dormGenderMismatch,
  addGroup,
  renameGroup,
  renameGroupsBatch,
  deleteGroup,
  memberById,
  memberCount,
  addMember,
  updateMember,
  deleteMember,
  moveMember,
  replaceGroupMembers,
  importMembers,
}
