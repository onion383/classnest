// =========================================================================
// tx-boundaries.test.js —— 事务边界（v8 审查 B-9：K01-06 / K01-08 / N3-13 / P3-05 / Q2-14）
//
// 判据全部改成**真跑**（2026-11-29，C-074）：
//   旧实现是「读源码切片 + 正则匹配」——源码改个格式就假红，删掉事务壳也可能假绿。
//   现在每条都让代码真的跑一遍，再断言库里的最终状态：
//     K01-06 活动导入第 2 行校验失败 → 整批一条都不许落库（事务回滚）
//     K01-08 两条模型都置 active 后调 activateModel → 只留目标那条 active
//     N3-13 会话名单落盘 → 磁盘上没有 .tmp- 残留且内容是完整 JSON
//     P3-05 成绩导入三人同名 → 落库都归到同一个学生（批内缓存的行为等价物）
//     Q2-14 逐项绑 undoId 的行为由 ai/ai-batch-undo-same-tx.test.js 真跑覆盖，这里只留接线
// 变异反证：把活动导入的 db.transaction 拆掉，K01-06 必须红（已实跑验证）。
// =========================================================================
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')

const { createBackendDb } = require('#testjs/units/_db-express-fixture.cjs')
const { read } = require('#testjs/paths')

const fx = createBackendDb({ label: 'tx-boundaries' })
test.after(() => fx.close())

let actBase = null
test.before(async () => {
  actBase = await fx.mount('/api/activities', 'student-backend/routes/activities.js')
})

test('K01-06 活动导入：中途一行校验失败，整批回滚（真跑事务）', async () => {
  fx.reset()
  const res = await fetch(`${actBase}/import`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      fields: ['主题', '时间'],
      // 第 2 行主题为空 → 抛 ValidationError；第 1 行此时已进过 INSERT
      rows: [['班会', '2026-11-01'], ['', '2026-11-02'], ['运动会', '2026-11-03']],
    }),
  })
  assert.equal(res.status, 400, '缺主题必须按业务错误拒绝')
  const n = fx.conn.prepare('SELECT COUNT(*) AS n FROM activities').get().n
  assert.equal(n, 0, '导入失败时一行都不许落库 —— 说明序号读取与批量插入在同一事务内')
})

test('K01-06 对照：合法批次真的会落库（证明上一条不是「永远 0 行」）', async () => {
  fx.reset()
  const res = await fetch(`${actBase}/import`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      fields: ['主题', '时间'],
      rows: [['班会', '2026-11-01'], ['运动会', '2026-11-03']],
    }),
  })
  assert.equal(res.status, 200)
  const n = fx.conn.prepare('SELECT COUNT(*) AS n FROM activities').get().n
  assert.equal(n, 2)
})

test('K01-08 首添模型：两条都置 active 后收敛到唯一 active（真跑 store）', () => {
  fx.reset()
  const store = require('../../../student-backend/services/aiConfigStore')
  store.insertModel({
    name: 'A', provider: 'deepseek', base_url: '', model: 'm-a', api_key: 'k', is_active: 1,
  })
  const b = store.insertModel({
    name: 'B', provider: 'deepseek', base_url: '', model: 'm-b', api_key: 'k', is_active: 1,
  })
  // 并发首添时两个请求都会读到 count===0 并各自置 1 —— 收敛靠插入后的 activateModel
  store.activateModel(b.lastInsertRowid)
  const actives = fx.conn.prepare('SELECT id FROM ai_models WHERE is_active = 1').all()
  assert.deepEqual(actives.map((r) => r.id), [b.lastInsertRowid], '只允许目标那条 active')
  assert.equal(fx.conn.prepare('SELECT COUNT(*) AS n FROM ai_models').get().n, 2, '另一条仍在，只是不 active')
})

test('N3-13 会话名单：落盘是 tmp + rename，不留半截文件（真跑）', () => {
  fx.reset()
  const sessions = require('../../../student-backend/services/sessions')
  sessions.create(1)
  sessions.create(2)

  // 数据目录是分区的（cache/content/core/logs），名单不一定在第一层 —— 递归找。
  const walk = (dir) => {
    const out = { files: [], tmp: [] }
    for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
      const p = path.join(dir, ent.name)
      if (ent.isDirectory()) {
        const sub = walk(p)
        out.files.push(...sub.files)
        out.tmp.push(...sub.tmp)
      } else {
        out.files.push(p)
        if (ent.name.includes('.tmp-')) out.tmp.push(p)
      }
    }
    return out
  }
  const { files, tmp } = walk(process.env.DATA_DIR)
  const full = files.find((f) => path.basename(f) === '.sessions.json')
  assert.ok(full, `名单文件应已落盘，实际文件：${files.map((f) => path.relative(process.env.DATA_DIR, f)).join(', ')}`)
  assert.equal(tmp.length, 0, `不许留 tmp 残留：${tmp.join(', ')}`)
  const parsed = JSON.parse(fs.readFileSync(full, 'utf8'))
  assert.equal(Object.keys(parsed).length, 2, '两条会话都在，且文件是完整 JSON')
})

test('P3-05 成绩导入：三人同名只认一个人（批内缓存的行为等价物）', async () => {
  fx.reset()
  const stu = fx.conn.prepare("INSERT INTO students (姓名, 学号) VALUES ('同名甲', 'S1')").run()
  const stuId = stu.lastInsertRowid
  const base = await fx.mount('/api/scores', 'student-backend/routes/scores.js')
  const res = await fetch(`${base}/import`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      fields: ['姓名', '项目', '分值'],
      rows: [['同名甲', '值日', '1'], ['同名甲', '值日', '2'], ['同名甲', '值日', '3']],
    }),
  })
  assert.equal(res.status, 200, `导入应成功，实际 ${res.status}`)
  const rows = fx.conn.prepare('SELECT 姓名 FROM score_records').all()
  assert.equal(rows.length, 3, '三行都要落库')
  // 缓存是性能手段；它一旦算错，症状就是「同一个人被拆成两条学生」或「查不到学生」。
  // 所以行为判据锁「三条都归到同一个学生」，而不是锁某个 Map 变量名。
  const students = fx.conn.prepare('SELECT id FROM students').all()
  assert.equal(students.length, 1, '不许因为逐行解析而同名学生再建一条')
  assert.equal(students[0].id, stuId)
})

test('Q2-14 AI 批量写：逐项 undoId 绑定的行为由真跑用例覆盖，这里只锁接线', () => {
  // 行为判据在 ai/ai-batch-undo-same-tx.test.js（真跑 apply-batch 后断言 undo 栈逐项可撤）。
  // 这里保留一条接线断言，防止 aiExec 把 undoIds 改成「全部成功后才赋值」。
  const src = read('student-frontend/src/composables/ai/aiExec.js')
  assert.match(src, /const undoIds = \(m\.proposal\.undoIds = /, 'undoIds 必须直接绑到 proposal')
  const pushes = src.match(/if \(uid != null\) undoIds\.push\(uid\)/g) || []
  assert.ok(pushes.length >= 2, `批量新增与删除都要逐项绑定，实际 ${pushes.length} 处`)
})
