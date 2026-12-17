// =========================================================================
// ctx-shape.test.js —— ctx 共享上下文的形状判据
//
// 背景：表格组件把大量 ref / 方法 / 运行时字段挂在一个 ctx 对象上。
// 对 ctx 做 delete 或动态键读写，会把整个对象永久推入 dictionary mode；
// 首次交互才给 ctx 新增键，会在交互期触发 map transition。
// 三条判据：
//   1) 全仓不得出现 delete ctx.<prop>
//   2) 全仓不得出现 ctx[...] 动态键
//   3) 表格组件的 _ 运行时字段必须在 ctx 字面量（或模块返回对象）里先声明
// =========================================================================
const test = require('node:test')
const { ROOT, abs } = require('#testjs/paths')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')

const SRC = abs('student-frontend/src')

function walk(dir, out = []) {
  for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
    if (ent.name === 'node_modules' || ent.name === 'dist') continue
    const full = path.join(dir, ent.name)
    if (ent.isDirectory()) walk(full, out)
    else if (/\.(js|vue)$/.test(ent.name)) out.push(full)
  }
  return out
}

const FILES = walk(SRC)
const read = (f) => fs.readFileSync(f, 'utf8')

test('ctx：不得 delete ctx 的属性', () => {
  const hits = []
  for (const f of FILES) {
    const src = read(f)
    for (const m of src.matchAll(/delete\s+ctx\.[A-Za-z_$][\w$]*/g)) {
      hits.push(`${path.relative(ROOT, f)}: ${m[0]}`)
    }
  }
  assert.deepEqual(hits, [], `删除 ctx 属性会让对象永久进入字典模式：\n${hits.join('\n')}`)
})

test('ctx：不得使用 ctx[...] 动态键', () => {
  const hits = []
  for (const f of FILES) {
    const src = read(f)
    for (const m of src.matchAll(/ctx\s*\[[^\]]+\]/g)) {
      hits.push(`${path.relative(ROOT, f)}: ${m[0]}`)
    }
  }
  assert.deepEqual(hits, [], `动态键会把 ctx 推入字典模式：\n${hits.join('\n')}`)
})

// 每个表格组件一组：字段可能由 .vue 的 ctx 字面量声明，也可能由拖拽模块返回对象声明
const GROUPS = [
  {
    name: 'DynamicTable',
    files: [
      'student-frontend/src/components/tables/DynamicTable/DynamicTable.vue',
      'student-frontend/src/components/tables/DynamicTable/DynamicTable.drag.js',
      'student-frontend/src/components/tables/DynamicTable/DynamicTable.filter.vue',
    ],
  },
  {
    name: 'GridView',
    files: [
      'student-frontend/src/components/tables/GridView/GridView.vue',
      'student-frontend/src/components/tables/GridView/GridView.drag.js',
    ],
  },
]

test('ctx：表格运行时字段必须先声明再赋值', () => {
  for (const g of GROUPS) {
    const sources = g.files.map((p) => read(abs(p)))
    // 去掉所有 ctx.xxx 的读写，剩下的 xxx: / xxx, / xxx( 才是声明位置
    const declText = sources.map((s) => s.replace(/ctx\.[A-Za-z_$][\w$]*/g, 'ctx')).join('\n')
    const declared = new Set(
      [...declText.matchAll(/(?:^|[\s,{])(_[A-Za-z0-9_]+)\s*[:,(}]/gm)].map((m) => m[1])
    )
    const assigned = new Set()
    for (const src of sources) {
      for (const m of src.matchAll(/ctx\.(_[A-Za-z0-9_]+)\s*=/g)) assigned.add(m[1])
    }
    const missing = [...assigned].filter((k) => !declared.has(k)).sort()
    assert.ok(assigned.size > 0, `${g.name} 未扫描到任何 ctx._ 赋值，判据已失效`)
    assert.deepEqual(missing, [], `${g.name} 有运行时字段未在 ctx 创建时声明：${missing.join(', ')}`)
  }
})

// 列拖拽跟手虚影：表头偏移必须从 ctx 取，不能依赖模板方法调用里的 this。
// 踩过的坑：写成 thOffsetOf(this) 时 Vapor 下 this 绑定不稳，取不到偏移会让整段
// 虚影创建静默中断 —— 只剩落点蓝框、没有跟手虚影。
const DRAG = 'student-frontend/src/components/tables/DynamicTable/DynamicTable.drag.js'

function assertGhostUsesCtx(src) {
  const at = src.indexOf('onColHandleDown(event, colIndex)')
  assert.ok(at >= 0, '找不到列拖拽入口')
  const block = src.slice(at, src.indexOf('// 让位：', at))
  // @pin student-frontend/src/components/tables/DynamicTable/DynamicTable.drag.js#onColHandleDown
  assert.match(block, /thOffsetOf\(ctx\)/, '虚影创建必须用 ctx 算表头偏移')
  // @pin student-frontend/src/components/tables/DynamicTable/DynamicTable.drag.js#onColHandleDown
  assert.doesNotMatch(block, /thOffsetOf\(this\)/, 'this 绑定丢失会让虚影静默失效')
  // @pin student-frontend/src/components/tables/DynamicTable/DynamicTable.drag.js#onColHandleDown
  assert.match(block, /event\.currentTarget\.closest\('th'\)/, '按下位置取不到表头时必须有兜底')
}

test('列拖拽跟手虚影不依赖 this 绑定', () => {
  assertGhostUsesCtx(fs.readFileSync(abs(DRAG), 'utf8'))
})

test('变异反证：偏移改回 this 后守卫必须红', () => {
  const src = fs.readFileSync(abs(DRAG), 'utf8')
  const broken = src.replace('const thOff = thOffsetOf(ctx);', 'const thOff = thOffsetOf(this);')
  // @pin student-frontend/src/components/tables/DynamicTable/DynamicTable.drag.js#onColHandleDown
  assert.ok(broken !== src, '变异没匹配到偏移取值')
  assert.throws(() => assertGhostUsesCtx(broken), undefined, '改回 this 后判据仍绿 = 假绿')
})

// 整段列拖拽链（入口/落点/让位/落位动画）都经 ctx 展开调用，Vapor 打包下 this 不可靠。
// 只守虚影那一段不够：曾有三处 thOffsetOf(this) 残留，打包版一拖列就在
// thOffsetOf 里读 vm.readonly → Cannot read properties of undefined (reading 'readonly')，
// 整段拖列中断；开发版 this 恰好挂着 ctx 所以看不出来。
function assertNoThisOffset(src) {
  // @pin student-frontend/src/components/tables/DynamicTable/DynamicTable.drag.js#*
  assert.doesNotMatch(src, /thOffsetOf\(this\)/,
    '列拖拽任何一处都不许用 this 取表头偏移（Vapor 打包下 this 可能是 undefined）')
  const calls = (src.match(/thOffsetOf\(ctx\)/g) || []).length
  assert.ok(calls >= 4, `表头偏移应全部从 ctx 取（至少 4 处），实际 ${calls}`)
}

test('整段列拖拽都从 ctx 取表头偏移，不留一处 this', () => {
  assertNoThisOffset(fs.readFileSync(abs(DRAG), 'utf8'))
})

test('变异反证：任意一处改回 this，全文件守卫必须红', () => {
  const src = fs.readFileSync(abs(DRAG), 'utf8')
  const broken = src.replace('const off = thOffsetOf(ctx);', 'const off = thOffsetOf(this);')
  // @pin student-frontend/src/components/tables/DynamicTable/DynamicTable.drag.js#*
  assert.ok(broken !== src, '变异没匹配到偏移取值')
  assert.throws(() => assertNoThisOffset(broken), undefined, '还有 this 残留时判据仍绿 = 假绿')
})

// 列拖拽落点蓝框的底边：取最后一个真实数据行，不能取整个 table
// （table 还含底部「点击添加一行」，用 table bottom 会把那行也框进去）
function assertDropBoxBottom(src) {
  const at = src.indexOf('_cacheColGeom()')
  assert.ok(at >= 0, '找不到列几何缓存')
  const block = src.slice(at, src.indexOf('_cloneGhostForSlot', at))
  // @pin student-frontend/src/components/tables/DynamicTable/DynamicTable.drag.js#_cacheColGeom
  assert.match(block, /tbody tr\.data-drag-item/, '底边必须从真实数据行取')
  // @pin student-frontend/src/components/tables/DynamicTable/DynamicTable.drag.js#_cacheColGeom
  assert.doesNotMatch(block, /_colGeomTblBottom = tbl \?/, '直接用 table bottom 会把「添加一行」框进去')
}

test('列落点框只到最后一个数据行，不框底部的添加一行', () => {
  assertDropBoxBottom(fs.readFileSync(abs(DRAG), 'utf8'))
})

test('变异反证：底边改回 table bottom 后守卫必须红', () => {
  const src = fs.readFileSync(abs(DRAG), 'utf8')
  const broken = src.replace(
    /ctx\._colGeomTblBottom = lastRow[\s\S]*?tbl\.getBoundingClientRect\(\)\.bottom : null\);/,
    'ctx._colGeomTblBottom = tbl ? tbl.getBoundingClientRect().bottom : null;',
  )
  // @pin student-frontend/src/components/tables/DynamicTable/DynamicTable.drag.js#_cacheColGeom
  assert.ok(broken !== src, '变异没匹配到落点框底边')
  assert.throws(() => assertDropBoxBottom(broken), undefined, '改回 table bottom 后判据仍绿 = 假绿')
})
