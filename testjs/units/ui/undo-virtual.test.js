// =========================================================================
// undo-virtual.test.js —— 撤销列表虚拟滚动的窗口决策（复用 DynamicTable 算法）
//
// 行高不固定（折叠行矮、展开批次行高），用实测 Map + 估算值算前缀和，
// 滚动时二分查找定位窗口 [start,end)，上下垫片撑出真实总高。
// 判据：真跑纯函数——前缀和、二分查找、窗口切片、垫片、小列表不启用、变异反证。
// =========================================================================
const test = require('node:test')
const { abs } = require('#testjs/paths')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const { extractFunctionInner } = require('#testjs/units/_mechanism.cjs')

const SRC = fs.readFileSync(abs('student-frontend/src/utils/undoVirtual.js'), 'utf8')

// 三个函数放进同一个 new Function 作用域，解决 undoVirtualWindow 对另外两个的依赖。
function loadModule(src = SRC) {
  const defs = [
    `function heightPrefix(rows, heights, estH) {\n${extractFunctionInner(src, 'heightPrefix')}\n}`,
    `function rowAtOffset(pre, target) {\n${extractFunctionInner(src, 'rowAtOffset')}\n}`,
    `function undoVirtualWindow({ rows = [], heights, estH = 40, scrollTop = 0, viewportH = 300, overscan = 6, virtualFrom = 60 } = {}) {\n${extractFunctionInner(src, 'undoVirtualWindow')}\n}`,
  ].join('\n')
  return new Function(`${defs}\nreturn { heightPrefix, rowAtOffset, undoVirtualWindow }`)()
}
const { heightPrefix, rowAtOffset, undoVirtualWindow } = loadModule()

const rows = (n) => Array.from({ length: n }, (_, i) => ({ key: `k${i}` }))

test('heightPrefix：测过的行用真实高度，没测的用估算值', () => {
  const pre = heightPrefix(rows(3), new Map([['k1', 100]]), 40)
  assert.deepEqual(pre, [0, 40, 140, 180], 'k1 用实测 100，其余 40')
})

test('rowAtOffset：二分查找累计高度 <= target 的最大下标', () => {
  const pre = [0, 40, 140, 180, 220]
  assert.equal(rowAtOffset(pre, 0), 0)
  assert.equal(rowAtOffset(pre, 39), 0)
  assert.equal(rowAtOffset(pre, 40), 1)
  assert.equal(rowAtOffset(pre, 139), 1)
  assert.equal(rowAtOffset(pre, 220), 4)
})

test('undoVirtualWindow：小列表整表渲染（不启用窗口）', () => {
  const w = undoVirtualWindow({ rows: rows(30), scrollTop: 0, viewportH: 300, virtualFrom: 60 })
  assert.equal(w.active, false)
  assert.equal(w.start, 0)
  assert.equal(w.end, 30)
  assert.equal(w.padTop, 0)
  assert.equal(w.padBottom, 0)
})

test('undoVirtualWindow：大列表按滚动位置切窗口 + 上下垫片', () => {
  const r = rows(100)
  const w = undoVirtualWindow({ rows: r, scrollTop: 400, viewportH: 200, overscan: 2, virtualFrom: 60 })
  assert.equal(w.active, true, '窗口截断了行')
  assert.ok(w.start < w.end, '窗口有效')
  assert.ok(w.end - w.start < r.length, '只渲染一部分')
  assert.equal(w.padTop, w.start * 40, '上垫片 = 窗口前累计高度')
  assert.equal(w.padBottom, (100 - w.end) * 40, '下垫片 = 窗口后累计高度')
  assert.ok(w.start * 40 <= 400, '窗口起点不晚于视口顶')
  assert.ok(w.end * 40 >= 600, '窗口终点不早于视口底')
})

test('undoVirtualWindow：实测行高影响窗口定位（展开的批次行占更高）', () => {
  const r = rows(100)
  const heights = new Map([['k0', 200], ['k1', 200]]) // 前两行是展开的批次
  const w = undoVirtualWindow({ rows: r, heights, scrollTop: 0, viewportH: 200, overscan: 0, virtualFrom: 60 })
  // 前两行各 200，视口 200 只覆盖 k0 → end 至少 1；用估算 40 时会覆盖 5 行
  assert.ok(w.end <= 3, `实测高行让窗口更小，end=${w.end}`)
})

test('[变异反证] 去掉 overscan 缓冲，窗口起点下移必红', () => {
  const src2 = SRC.replace('rowAtOffset(pre, scrollTop) - overscan', 'rowAtOffset(pre, scrollTop)')
  assert.notEqual(src2, SRC, '变异命中：去掉 overscan')
  const m2 = loadModule(src2)
  const base = undoVirtualWindow({ rows: rows(100), scrollTop: 400, viewportH: 200, overscan: 2, virtualFrom: 60 })
  const mutated = m2.undoVirtualWindow({ rows: rows(100), scrollTop: 400, viewportH: 200, overscan: 2, virtualFrom: 60 })
  assert.ok(mutated.start >= base.start, '变异后缓冲减少，起点下移或不变')
  assert.equal(mutated.start, base.start + 2, '正好少 2 行缓冲')
})
