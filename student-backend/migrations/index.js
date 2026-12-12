// ==================== 迁移运行器 ====================
//
// 这里是「打开某个库时要不要升级它」的唯一入口。0.1.0 起有两处生产调用：
//   · dbManager.base.js 的 ensureIndex() —— 索引库，启动 listen 之前（失败即拒启）；
//   · dbManager.conn.js 的 migrateWarmDb() —— 上次用过的那个班级库，启动预热时。
// 其余班级库在 0.2.0 接（「用哪个班才升级哪个班」，见发版清单 1.1 ③/⑥）。
//
// 一次升级的四步（对应草案 §5）：
//   1. 版本链：user_version 落后 → 逐条跑 STEPS 里更新的步骤（每步：结构声明 → 搬数据 → 记账）
//   2. 结构保底：converge(expected) —— 补上「加了列但忘了写版本文件」的差异
//   3. 终检：assertConverged —— 还有差异就抛，绝不带着半对的结构继续跑
//   4. 写版本：每步结束时把 user_version 推到该步（在事务内，回滚则不动）
//
// 四道闸门：
//   · 版本相等 → 直接返回（绝大多数启动走这条，只读一次库头）；
//   · 库版本 > 程序版本 → 拒启（用户回退 exe / 多装一份时，这是唯一能保住数据的选择）；
//   · 升级前备份一次（由调用方注入 backup 函数，本目录不许 require 业务代码）；
//   · 一版一事务（连续的纯结构步骤会合并成一批，搬数据的步骤各自单独开事务）。
const ledger = require('./ledger')
const { converge, assertConverged, diffSchema } = require('./converge')

// 版本清单。**这里只声明「本版新增了什么」，绝不引用当前全量清单**（全量在 snapshot.js）。
//
// v1 是 0.1.0 的基线：没有 structure、没有 data，落库动作只有「账本记一行 + user_version = 1」。
// 为什么空步骤也要占一个版本号：0.1.0 一旦发出去，用户盘上的库就处在这个形态，
// 后续版本必须知道「v1 已经发布过」——否则 0.2.0 只能从 0 起步，
// 等于假装 0.1.0 的结构从没发过，账本与库头也就失去了「已发布」这个锚点。
//
// 一条步骤长这样（只声明自己那一版新增的东西）：
//   {
//     version: 2,                      // 整数，与 user_version 同口径
//     name: 'students-show-column',    // 账本里给人看，改完就别再动
//     data(db) {
//       // 碰业务表一律 data + 自检（规矩 1）：索引库里没有这张表，直接跳过
//       if (!db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'students'").get()) return
//       const cols = new Set(db.prepare('PRAGMA table_info(students)').all().map((c) => c.name))
//       if (cols.has('是否住校')) return   // 幂等（规矩 2）
//       db.exec("ALTER TABLE students ADD COLUMN 是否住校 TEXT NOT NULL DEFAULT ''")
//     },
//   }
//
// `structure` 字段还在，但它只在「每个库都一定有这张表」时才安全 —— 目前不存在这种表
// （索引库没有任何业务表），所以现实里一律用上面这种 data 自检写法。
const STEPS = [
  // v1 = 首发基线：没有 structure、没有 data，落库动作只有「账本记一行 + user_version = 1」。
  //
  // 开发期曾经有过 v2（给 ai_messages 加 page 列），发布前已把编号归零：
  // 那一列直接写进了 schema.ai.js 的建表语句，新库建出来就有，不需要补列步骤。
  // 发布前没有用户库，保留中间编号只会让账本看起来像走过五代。**发布之后新增步骤从 v2 开始。**
  //
  // ⚠️ 加新步骤时的三条规矩（第一条是真踩过的实机事故，2026-12-11）：
  //   1) STEPS 是**全局版本链**，索引库（index.db）也在同一条链上跑
  //      （dbManager.base.js 打开索引库时同样调 runMigrations，只是 expected 传 null）。
  //      索引库里没有任何业务表 —— 所以碰业务表的步骤必须写成 data 里自检表存在再动手，
  //      **不能用 structure**：缺表会被 converge 判成 blocked，直接把启动抛死（后端 5 次重连全失败）。
  //   2) 步骤必须幂等：靠数据特征判断（表在不在、列集合里有没有），不靠版本号。
  //      这样即使某天 user_version 被重置，重跑也安全。
  //   3) 已记账的步骤不能再改：账本里存了 version+name+structure+data 的指纹，
  //      改了代码下次开库就抛「账本与代码不一致」。要改只能新开一版。
  { version: 1, name: '0.1.0 基线' },
]

// 代码认知的最新版本：清单里最大那个；没有任何步骤时是 0。
function codeVersion(steps) {
  return (steps || []).reduce((max, s) => Math.max(max, Number(s.version) || 0), 0)
}

// 迁移失败的统一错误类型。带上 code 的原因：
//   · electron/main/main.backend-fail.js 靠它把「升级失败」和「密码错 / 未知错误」分开；
//   · routes/auth.js 的 /login 与 /switch-class 必须识别它（否则会被当成「账号或密码错误」，
//     /login 还会计一次登录失败，连试几次触发节流把用户锁在门外 —— 隐私库尤其致命）。
// 注意：恢复词救不了这里 —— /recover-password 同样要先打开库，撞的是同一堵墙。
const MIGRATION_FAILED = 'MIGRATION_FAILED'

function migrationError(message, { cause, backupPath } = {}) {
  const suffix = backupPath ? `｜升级前备份：${backupPath}` : ''
  const err = new Error(`${message}${suffix}`)
  err.code = MIGRATION_FAILED
  if (cause) err.cause = cause
  return err
}

// 版本步骤里的 structure 两种写法都收：
//   { students: ['是否住校'] }                    只有列名（不能自动 ADD，会明确报「缺列定义」）
//   { students: { 是否住校: "TEXT NOT NULL DEFAULT ''" } }   带定义（可自愈）
//   { indexes: {...}, views: {...} }              与 tables 同级
// 为什么允许「只有列名」：声明本身就是文档；缺定义时 converge 会把原因说清楚，
// 比硬塞一个猜出来的类型安全得多。
function normalizeStructure(structure) {
  const out = { tables: {}, indexes: {}, views: {} }
  for (const [table, cols] of Object.entries(structure || {})) {
    if (table === 'indexes' || table === 'views') {
      Object.assign(out[table], cols || {})
      continue
    }
    if (Array.isArray(cols)) out.tables[table] = Object.fromEntries(cols.map((c) => [c, '']))
    else out.tables[table] = cols || {}
  }
  return out
}

// 跑一条步骤：结构声明 → 搬数据 → 记账 → 推版本。四件事必须在同一事务里，
// 否则会出现「表改了、版本没推进」（下次重跑）或「版本推进了、表没改」（永久错位）。
function applyStep(db, step, expected) {
  if (step.structure) {
    const shape = normalizeStructure(step.structure)
      if (expected) {
      // 有全量清单时，确认这一版声明的表确实在清单里 —— 防止写错表名后「静默什么都没做」
      for (const table of Object.keys(shape.tables)) {
        if (!Object.prototype.hasOwnProperty.call(expected.tables || {}, table)) {
          throw migrationError(`迁移 ${step.version} 声明了清单里没有的表：${table}`)
        }
      }
    }
    const res = converge(db, shape)
    if (res.blocked.length) {
      const detail = res.blocked.map((b) => `${b.target}：${b.reason}`).join('；')
      throw migrationError(`迁移 ${step.version} 的结构声明无法自动执行（${detail}）`)
    }
  }
  if (typeof step.data === 'function') step.data(db)
  ledger.record(db, step, ledger.checksumOf(step))
  ledger.writeVersion(db, step.version)
}

function inTx(db, fn) {
  db.exec('BEGIN IMMEDIATE')
  try {
    fn()
    db.exec('COMMIT')
  } catch (e) {
    try { db.exec('ROLLBACK') } catch (_) { /* best-effort: 事务可能已被 SQLite 自动回滚 */ }
    throw e
  }
}

// 连续的结构步骤合并成一个事务（各自不失败），搬数据的步骤单独开事务：
// 前者省掉几十次 COMMIT 的落盘开销，后者保证「强杀后只损失这一条、下次从它重来」。
// 但两者不能混在一个事务里 —— 一旦最后一步搬数据失败，前面的结构步骤会白跑一遍。
function runSteps(db, todo, expected, onProgress) {
  const report = (step, index) => {
    if (typeof onProgress === 'function') {
      try { onProgress({ index: index + 1, total: todo.length, step }) } catch (_) { /* best-effort: 进度回调不该影响迁移 */ }
    }
  }
  let batch = []
  let consumed = 0
  const flush = () => {
    if (!batch.length) return
    const group = batch
    batch = []
    inTx(db, () => { for (const s of group) applyStep(db, s, expected) })
    for (const s of group) report(s, consumed++)
  }
  for (const step of todo) {
    if (typeof step.data === 'function') {
      flush()
      inTx(db, () => applyStep(db, step, expected))
      report(step, consumed++)
    } else {
      batch.push(step)
    }
  }
  flush()
}

/**
 * 打开库之后调用一次。返回一份摘要（方便日志与断言），不抛以外的副作用。
 *
 * @param {object} db      better-sqlite3 连接（已解密、已打开）
 * @param {object} [opts]
 * @param {Array}  [opts.steps]     版本清单，默认 STEPS（测试可传自己的）
 * @param {object} [opts.expected]  全量结构清单（snapshot.js 的 EXPECTED），传了才做保底与终检
 * @param {Function} [opts.backup]  升级前备份：({fromVersion, toVersion}) => void。没传就跳过备份
 * @param {Function} [opts.onProgress] 逐条进度回调，接启动页的「正在升级数据 2/3」
 */
function runMigrations(db, { steps = STEPS, expected = null, backup = null, onProgress = null } = {}) {
  const list = [...(steps || [])].sort((a, b) => Number(a.version) - Number(b.version))
  const code = codeVersion(list)
  let current = ledger.readVersion(db)

  if (current > code) {
    // 库比程序新：必须拒启。这是防止「旧程序打开新库静默丢字段」的唯一保护，
    // 不允许任何形式的自动降级 —— 降版本号应走「备份包 + 重建」，不能靠程序自己退。
    throw migrationError(
      `这个库的结构版本是 ${current}，高于当前程序支持的 ${code}。`
      + '请升级到更新的版本，或从升级前的备份恢复 —— 用旧程序打开新库会静默丢字段。',
    )
  }

  const todo = list.filter((s) => Number(s.version) > current)
  if (!todo.length) {
    // 常见路径：版本已经对齐。仍然做一次结构保底 + 终检（很便宜，一次 PRAGMA 全表），
    // 因为它能抓住「代码加了列但忘了写版本文件」——那正是纯加法开发时最容易出的错。
    //
    // 保底这一步不能省（2026-12-11 审查 SCH-01）：列也可能「写进了建表语句、没写迁移步骤」，
    // 此时已记账的旧库缺这一列，而新库建出来就有 —— 只终检不保底等于「有自愈能力却够不着」，
    // 旧库打开即 MIGRATION_FAILED。这里只补列（纯加法、不动已有数据），所以不需要升级前备份。
    convergeAndAssert(db, expected, null)
    return { skipped: true, from: current, to: code, applied: [] }
  }

  const drift = ledger.verify(db, list)
  if (drift.length) {
    throw migrationError(`迁移账本与代码不一致：\n- ${drift.map((d) => `v${d.version}：${d.reason}`).join('\n- ')}`)
  }

  // 备份**只做一次**，在改动任何东西之前。每条迁移都备份一次是最容易把升级拖成几秒的写法。
  // 备份实现由调用方注入（生产用 dbManager.backup.js）：WAL 模式下自己 copyFile 拿到的是残缺快照。
  // 返回值约定：备份函数返回实际写入的路径时，失败信息会带上它 —— 用户才知道该恢复哪个文件。
  const backupPath = typeof backup === 'function' ? (backup({ fromVersion: current, toVersion: code }) || null) : null

  ledger.ensure(db)
  try {
    runSteps(db, todo, expected, onProgress)
  } catch (e) {
    // 任何一步失败都归成同一个契约：code 一致、附上备份路径。
    // 已经带 code 的（结构声明做不了）原样抛出，不再包一层。
    throw e.code === MIGRATION_FAILED ? e : migrationError(`迁移执行失败：${e.message}`, { cause: e, backupPath })
  }

  // 保底 + 终检。保底补的是「忘了写版本文件」的差异，终检保证修不了的一律报错。
  convergeAndAssert(db, expected, backupPath)

  return { skipped: false, from: current, to: code, applied: todo.map((s) => Number(s.version)) }
}

// 结构保底（converge）+ 终检（assertFinal）。两条路径共用：
//   · 有版本步骤要跑：步骤跑完后补差异；
//   · 版本已经对齐（skipped）：旧库仍可能缺列，同样要补。
// 顺序上先做一次对账：结构本来就一致（绝大多数开库）时直接返回 —— 不再多开一个
// 写事务、也不再重复对账（对账要逐表 PRAGMA，是这个函数的主要成本）。
// 对账结果为空时终检必定通过（终检只把「缺」与「做不到」当错误），所以提前返回是等价的。
// converge 自身出错（索引 SQL 写错、表被占用等）包成 migrationError，
// 否则会以裸 SQLite 错误上抛，启动路径认不出 MIGRATION_FAILED 这个契约。
function convergeAndAssert(db, expected, backupPath) {
  if (!expected) return
  try {
    const diff = diffSchema(db, expected)
    if (!diff.missing.length && !diff.blocked.length) return
    inTx(db, () => { converge(db, expected) })
  } catch (e) {
    if (e.code === MIGRATION_FAILED) throw e
    throw migrationError(`结构自愈失败：${e.message}`, { cause: e, backupPath })
  }
  assertFinal(db, expected, backupPath)
}

// 终检失败 → 统一错误类型（附升级前备份路径，没有则不提）。
// 单独抽出来的原因：skipped 分支与升级分支都要用，且两处都必须带 code。
function assertFinal(db, expected, backupPath) {
  try {
    assertConverged(db, expected)
  } catch (e) {
    throw migrationError(e.message, { cause: e, backupPath })
  }
}

// 诊断用：这个库还有哪些版本没跑（不写库、不备份）。给「设置 → 关于」或排障脚本用。
function pending(db, steps = STEPS) {
  const list = [...(steps || [])].sort((a, b) => Number(a.version) - Number(b.version))
  const current = ledger.readVersion(db)
  return list.filter((s) => Number(s.version) > current).map((s) => ({ version: Number(s.version), name: s.name }))
}

module.exports = { STEPS, codeVersion, normalizeStructure, runMigrations, pending, MIGRATION_FAILED, migrationError }
