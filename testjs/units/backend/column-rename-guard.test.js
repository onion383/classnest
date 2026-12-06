// =========================================================================
// column-rename-guard.test.js —— 核心列禁止改名 + 右键改名入口接线
//
// 删列只是 table_meta 登记消失（物理列还在，硬编码 SQL 仍读得到）；改名是
// 真 ALTER TABLE RENAME，物理列一起改 —— 汇总/导出/校验里那些硬编码列名会
// 立刻读不到并报错。所以保护列必须在服务端拦改名，不能只靠前端菜单。
//
// 判据：① 保护列改名 → 400 且库里列名未动 ② 普通列可改 ③ 变异反证（去掉
//       守卫后保护列真被改名）④ 前端两表开了改名入口 + 保护列只出禁用项
// =========================================================================
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const { abs } = require('#testjs/paths')
const { analyze, findFunction, scriptBlocks } = require('#testjs/source-scan')

const { createBackendDb } = require('#testjs/units/_db-express-fixture.cjs')

// 学生表内置列全保护（与 app.js / ClassroomView.vue 同口径）
const PROTECTED = ['学号', '年级', '班级', '姓名', '年龄', '家长联系电话', '学生联系电话', '备注']
const fx = createBackendDb({ label: 'col-rename-guard' })
const { createDynamicTableRouter } = require('../../../student-backend/routes/dynamicTable')

test.before(async () => {
  await fx.mount('/api/students', createDynamicTableRouter('students', { protectedColumns: PROTECTED }))
})
test.after(() => fx.close())

const rename = (oldName, newName) => fx.call('POST', '/rename-column', { oldName, newName })
const metaHas = (name) => !!fx.conn.prepare(
  'SELECT 1 FROM table_meta WHERE table_name = ? AND column_name = ?'
).get('students', name)

test('保护列改名被拒：400 且物理列与 table_meta 都没动', async () => {
  for (const col of PROTECTED) {
    const r = await rename(col, col + '_new')
    assert.equal(r.status, 400, `${col}: ${r.text.slice(0, 200)}`)
    assert.match(r.json.error, /受保护.*改名|无法改名/)
    assert.equal(metaHas(col), true, `${col} 的登记不能被改掉`)
    assert.equal(metaHas(col + '_new'), false)
    assert.ok(fx.conn.prepare("SELECT 1 FROM pragma_table_info('students') WHERE name = ?").get(col),
      `${col} 的物理列不能被 ALTER`)
  }
})

test('对照：自定义列可改名（守卫不是一刀切全拦），内置列全拒', async () => {
  const ts = require('../../../student-backend/services/tableService')
  fx.reset()
  ts.addColumn('students', '自定义列', '文字')
  assert.equal(metaHas('自定义列'), true)
  // 内置列（备注）现在也保护：改名要被拒
  const blocked = await rename('备注', '备注2')
  assert.equal(blocked.status, 400)
  assert.equal(metaHas('备注'), true)
  // 用户加的自定义列仍可改
  const r = await rename('自定义列', '自定义列2')
  assert.equal(r.status, 200, r.text.slice(0, 200))
  assert.equal(metaHas('自定义列'), false)
  assert.equal(metaHas('自定义列2'), true)
  assert.ok(fx.conn.prepare("SELECT 1 FROM pragma_table_info('students') WHERE name = ?").get('自定义列2'))
})

test('变异反证：去掉 protectedColumns 守卫后，保护列真被改名（测试不是假绿）', () => {
  const ts = require('../../../student-backend/services/tableService')
  const conn = fx.reset()
  conn.prepare("INSERT INTO students (position, 学号, 姓名) VALUES (1, '001', '张三')").run()
  // 不传 options → 守卫失效，这是「如果接线漏传 protectedColumns」的真实后果
  assert.doesNotThrow(() => ts.renameColumn('students', '姓名', '姓名X'))
  assert.equal(metaHas('姓名'), false)
  assert.ok(conn.prepare("SELECT 1 FROM pragma_table_info('students') WHERE name = ?").get('姓名X'))
  // 传了才拦住：同一张库、同一个函数，只差一个参数
  assert.throws(() => ts.renameColumn('students', '姓名X', '姓名Y', { protectedColumns: ['姓名X'] }), /受保护/)
})

// =========================================================================
// 前端接线（静态守卫：改名入口不能被 opt-in 默认值悄悄关掉）
// =========================================================================
const SRC = abs('student-frontend/src')
const read = (rel) => fs.readFileSync(path.join(SRC, rel), 'utf8')
function bodyOf(src, name) {
  const { ast } = analyze(src)
  const fn = findFunction(ast, name)
  assert.ok(fn, `找不到 ${name}`)
  return src.slice(fn.bodyStart, fn.bodyEnd)
}

test('右键菜单与表头星号：保护列只出禁用项，普通列出真改名', () => {
  // 两页面都要显式开右键改名（opt-in），否则菜单里根本没有入口
  for (const rel of ['views/ClassroomView.vue', 'views/FeeManagement.vue']) {
    assert.match(read(rel), /enableRenameColumn:\s*true/, `${rel} 必须开 enableRenameColumn`)
  }
  const body = bodyOf(read('composables/useTableCRUD.js'), 'openContextMenu')
  assert.match(body, /修改列名（受保护）/, '保护列要有禁用提示项')
  assert.match(body, /protectedColumns\.includes\(field\.name\)/, '必须按保护列分叉')
  assert.match(body, /items\.push\(\{\s*label:\s*'修改列名',\s*action:\s*\(\)\s*=>\s*startRenameColumn\(field\)\s*\}/, '普通列保留真入口')
  const src = read('components/tables/DynamicTable/DynamicTable.vue')
  assert.match(src, /isProtectedField\(field\).*禁止删除或改名/, '星号 tooltip 要说明两种限制')
})

test('startRenameColumn 自身拦保护列 + 弹窗文案简洁', () => {
  const body = bodyOf(read('composables/useTableCRUD.js'), 'startRenameColumn')
  assert.match(body, /protectedColumns\.includes\(field\.name\)/, '函数入口必须拦')
  assert.match(body, /message:\s*'修改列名'/, '提示就写「修改列名」')
  assert.doesNotMatch(body, /当前：|请输入新列名/, '输入框已预填原名，别再重复')
})

// =========================================================================
// 前后端保护列口径一致（防止只改一边：前端拦了后端没拦 = 可绕过）
// =========================================================================
function protectedListOf(src, marker) {
  const line = src.split(/\r?\n/).find((l) => l.includes(marker))
  assert.ok(line, `找不到 ${marker} 所在行`)
  const m = line.match(/\[([^\]]+)\]/)
  assert.ok(m, `${marker} 所在行不是数组字面量`)
  return m[1].split(',').map((s) => s.trim().replace(/^['"]|['"]$/g, '')).filter(Boolean)
}

test('学生表与班费表：后端 app.js 与前端的保护列完全一致', () => {
  const app = fs.readFileSync(abs('student-backend/app.js'), 'utf8')
  const studentBe = protectedListOf(app, "protectedColumns: ['学号'")
  const studentFe = protectedListOf(read('views/ClassroomView.vue'), 'const PROTECTED_COLUMNS =')
  assert.deepEqual([...studentBe].sort(), [...studentFe].sort(), '前后端口径必须一致，否则一边拦一边放行')
  // 内置列必须全部在列（含请假弹窗带出的电话两列）
  for (const col of PROTECTED) assert.ok(studentBe.includes(col), `${col} 未受保护`)

  const feeBe = protectedListOf(app, "protectedColumns: ['收据'")
  const feeFe = protectedListOf(read('views/FeeManagement.vue'), 'const PROTECTED_COLUMNS =')
  assert.deepEqual([...feeBe].sort(), [...feeFe].sort(), '班费表同样不能只改一边')
})
