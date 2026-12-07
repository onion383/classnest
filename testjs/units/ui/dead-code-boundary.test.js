// =========================================================================
// dead-code-boundary.test.js —— 死代码与边界清理（V12-13/14/15/16/17/18）
//
//   · V12-13 班干部树：未引用拖拽函数 + children 无空守卫
//   · V12-14 新增学生 reset：三元两值皆空的死代码
//   · V12-15 班级信息弹窗：switchOnly 下改名回车冒泡触发 confirm
//   · V12-16 网格交换动画：transitionend 未兜底移除，位移 0 时残留监听
//   · V12-17 更新历史：cleanNote 未去单星号斜体
//   · V12-18 保留期：未知档位回落「永久」，可能与真实策略相反
//
// 两句纯函数（cleanNote / retentionLabel）真 import 执行；其余四处抽函数体
// 或接线守卫，各配变异反证（DOM 挂载类按 @oracle 代管为接线判据）。
// =========================================================================
const fs = require('node:fs')
const { pathToFileURL } = require('node:url')
const assert = require('node:assert/strict')
const test = require('node:test')
const { abs } = require('#testjs/paths')
const { extractFunctionDecl } = require('#testjs/units/_mechanism.cjs')

const read = (p) => fs.readFileSync(pathToFileURL(abs(p)), 'utf8').replace(/\r\n/g, '\n')
const imp = (p) => import(pathToFileURL(abs(p)).href)

// ---- V12-17：真跑 cleanNote ----
test('V12-17 cleanNote 去掉单星号斜体，输出无字面 *', async () => {
  // cleanNote 未导出，走 parseChangelog 解析真实条目间接验证（关于页就是这条路径）
  const { parseChangelog } = await imp('student-frontend/src/utils/changelog.js')
  const md = '## 1.0.0 · 2026-01-01\n### 新增\n- **加粗** 与 *斜体* 和 `代码`\n- *开头* 中间 *结尾*\n'
  const parsed = parseChangelog(md)
  const notes = parsed.flatMap(v => v.notes || [])
  assert.ok(notes.length >= 2, '应解析出两条条目')
  for (const n of notes) assert.ok(!n.includes('*'), `条目仍残留字面 *：${n}`)
})

// ---- V12-18：真跑 retentionLabel ----
test('V12-18 未知档位不回落「永久」，原样回显', async () => {
  const { retentionLabel } = await imp('student-frontend/src/utils/retentionPolicy.js')
  assert.equal(retentionLabel('7d'), '7 天')
  assert.equal(retentionLabel('forever'), '永久')
  assert.notEqual(retentionLabel('unknown'), '永久')
  assert.equal(retentionLabel('unknown'), 'unknown')
})

test('V12-18 变异反证：把未知档位改回永久，守卫必红', async () => {
  const src = read('student-frontend/src/utils/retentionPolicy.js')
  const broken = src.replace("return hit ? hit.label : (value === '' || value == null ? '已设置' : String(value))", "return hit ? hit.label : '永久'")
  assert.notEqual(broken, src, '变异锚点没命中')
  // 不落盘：直接用 data URL 变体编译，验证变异后行为确实不同
  const mod = await import('data:text/javascript;base64,' + Buffer.from(broken).toString('base64'))
  assert.equal(mod.retentionLabel('unknown'), '永久')
  assert.notEqual(mod.retentionLabel('unknown'), 'unknown', '变异后不再回显原始值 = 判据在守这条')
})

// ---- V12-13/14/15：接线与函数体守卫 ----
test('V12-13 班干部树：无守卫访问已消除、未用拖拽函数已删', () => {
  const src = read('student-frontend/src/components/CadreTreeList.vue')
  // 模板里的裸访问要清零；脚本里 props.node.children && ... 是有守卫的合法写法
  // @pin student-frontend/src/components/CadreTreeList.vue#*
  assert.ok(!/(^|[^\w.])node\.children\.length/.test(src), '仍有未守卫的 node.children.length')
  // @pin student-frontend/src/components/CadreTreeList.vue#*
  assert.ok(/\(node\.children \|\| \[\]\)\.length/.test(src), '空守卫口径应与 123/217 一致')
  // @pin student-frontend/src/components/CadreTreeList.vue#*
  assert.ok(!/function onDragStart/.test(src), '未引用的 onDragStart 应删除')
})

test('V12-14 新增学生 reset：死三元已删', () => {
  const src = read('student-frontend/src/components/dialogs/AddStudentDialog.vue')
  const decl = extractFunctionDecl(src, 'reset')
  // @pin student-frontend/src/components/dialogs/AddStudentDialog.vue#*
  assert.ok(!/\?\s*''\s*:\s*''/.test(decl), '三元两值皆空是死代码')
  // @pin student-frontend/src/components/dialogs/AddStudentDialog.vue#*
  assert.ok(/nextForm\[f\.name\] = ''/.test(decl), '应直接赋空串')
})

test('V12-15 switchOnly 下 onKeydown/submit 都不发 confirm（含变异反证）', () => {
  const src = read('student-frontend/src/components/dialogs/ClassInfoDialog.vue')
  const guardOk = (decl) => /if \(props\.switchOnly\) return/.test(decl)
  for (const fn of ['onKeydown', 'submit']) {
    const decl = extractFunctionDecl(src, fn)
    // @pin student-frontend/src/components/dialogs/ClassInfoDialog.vue#*
    assert.ok(guardOk(decl), `${fn} 缺少 switchOnly 守卫`)
  }
  const decl = extractFunctionDecl(src, 'submit')
  const broken = decl.replace('  if (props.switchOnly) return // switchOnly 只切班，不走确认落库（V12-15）\n', '')
  assert.notEqual(broken, decl, '变异锚点没命中')
  assert.equal(guardOk(broken), false, '摘掉守卫后仍通过 = 判据是假绿')
})

// ---- V12-16：交换动画兜底清理 ----
test('V12-16 swap-flip 监听有超时兜底，位移 0 时也能摘除', () => {
  const src = read('student-frontend/src/components/tables/GridView/GridView.drag.js')
  const decl = extractFunctionDecl(src, 'playSwapFlip')
  // @pin student-frontend/src/components/tables/GridView/GridView.drag.js#*
  assert.ok(/setTimeout\(\(\) => done\(\), 340\)/.test(decl), '缺 transitionend 不触发时的兜底')
  // @pin student-frontend/src/components/tables/GridView/GridView.drag.js#*
  assert.ok(/clearTimeout\(timer\)/.test(decl), '正常触发时要清掉兜底定时器')
  // @pin student-frontend/src/components/tables/GridView/GridView.drag.js#*
  assert.ok(/removeEventListener\('transitionend', done\)/.test(decl), '仍要摘监听')
})

test('V12-16 变异反证：去掉超时兜底，守卫必红', () => {
  const src = read('student-frontend/src/components/tables/GridView/GridView.drag.js')
  const decl = extractFunctionDecl(src, 'playSwapFlip')
  const broken = decl.replace('        timer = setTimeout(() => done(), 340);', '')
  assert.notEqual(broken, decl, '变异锚点没命中')
  assert.throws(() => assert.ok(/setTimeout\(\(\) => done\(\), 340\)/.test(broken), 'x'))
})
