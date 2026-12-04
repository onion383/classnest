// =========================================================================
// import-preview-no-add-row.test.js —— 导入预览表不能「＋ 点击添加一行」
//
// 导入预览展示的是文件里的行，手动加一行既不在文件里、也不会参与「导入并合并保存」
// 的来源语义，点了只会让用户困惑。用 DynamicTable 现成的 hideAddRow prop 关掉。
// =========================================================================
const test = require('node:test')
const { abs } = require('#testjs/paths')
const assert = require('node:assert/strict')
const fs = require('node:fs')

const IMPORT = abs('student-frontend/src/components/import-export/ImportExcel.vue')
const DT = abs('student-frontend/src/components/tables/DynamicTable/DynamicTable.vue')
const read = (p) => fs.readFileSync(p, 'utf8')

function importTableTag(src) {
  const at = src.indexOf('<DynamicTable')
  assert.ok(at >= 0, '导入弹窗里找不到 DynamicTable')
  const end = src.indexOf('/>', at)
  assert.ok(end > at, 'DynamicTable 标签未闭合')
  return src.slice(at, end + 2)
}

test('[静态] 导入预览挂 hideAddRow；表格确有该开关', () => {
  const imp = read(IMPORT)
  const dt = read(DT)
  // @pin student-frontend/src/components/tables/DynamicTable/DynamicTable.vue#onAddRowBarClick
  assert.match(importTableTag(imp), /\bhideAddRow\b/, '导入预览必须关掉添加一行')
  // @pin student-frontend/src/components/tables/DynamicTable/DynamicTable.vue#onAddRowBarClick
  assert.match(dt, /hideAddRow: \{ type: Boolean, default: false \}/, 'DynamicTable 必须有 hideAddRow prop')
  // @pin student-frontend/src/components/tables/DynamicTable/DynamicTable.vue#onAddRowBarClick
  assert.match(dt, /!readonly && !hideAddRow && !emptyVisible && !emptyPending/,
    '添加一行按钮的渲染条件必须读 hideAddRow')
})

test('[行为] hideAddRow 为真时添加行不渲染', () => {
  // 抽模板里的渲染条件表达式，真跑一遍确认开关有效
  const dt = read(DT)
  const at = dt.indexOf('!readonly && !hideAddRow')
  assert.ok(at >= 0, '找不到添加一行渲染条件')
  const expr = dt.slice(at, dt.indexOf('\n', at)).trim().replace(/["']+$/, '')
  const visible = new Function('readonly', 'hideAddRow', 'emptyVisible', 'emptyPending', `return ${expr}`)
  assert.equal(visible(false, true, false, false), false, 'hideAddRow=true 时按钮不该渲染')
  assert.equal(visible(false, false, false, false), true, 'hideAddRow=false 时按钮该渲染')
})

test('[变异反证] 摘掉 hideAddRow 后守卫必须红', () => {
  const imp = read(IMPORT)
  const tag = importTableTag(imp)
  const off = imp.replace(tag, tag.replace(/\s+hideAddRow\b/, ''))
  assert.notEqual(off, imp, '变异未匹配：hideAddRow')
  assert.throws(() => {
    assert.match(importTableTag(off), /\bhideAddRow\b/, '导入预览必须关掉添加一行')
  }, undefined, '摘掉 hideAddRow 后判据仍绿 = 假绿')
})
