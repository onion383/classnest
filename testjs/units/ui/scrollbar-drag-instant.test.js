// =========================================================================
// scrollbar-drag-instant.test.js —— 拖动滑块必须跟手（2026-12-02 用户反馈）
//
// 现象：关于页「使用的开源项目」列表，拖动右侧滑块时跟不上鼠标、内容几乎不动。
// 根因两条，都在 CustomScrollbar 里：
//   1) 容器带 scroll-behavior: smooth 时，`el.scrollTop = x` 会被接管成平滑动画。
//      Electron 45 实测：赋值 300 后立即读仍是 0；连续拖 10 步累计滞后 9900px。
//      端到端探针（真实组件 + 真实容器）：拖 80px，旧写法内容只走 4px，新写法 856px。
//   2) 滑块位置原来靠「scroll 事件 → rAF → Vue」反算，比鼠标至少晚一帧。
//
// 现在算术与写入口径都抽到 utils/scrollTarget.js，这里真跑它（不是读源码正则）。
// =========================================================================
const test = require('node:test')
const assert = require('node:assert/strict')
const path = require('node:path')
const { pathToFileURL } = require('node:url')
const { abs } = require('#testjs/paths')

const urlOf = (rel) => pathToFileURL(path.join(abs('student-frontend'), rel)).href
const mod = (q = '') => import(urlOf('src/utils/scrollTarget.js') + q)

// 假元素：只记录 scrollTo 被怎么调用，并支持「旧写法直赋 scrollTop」的对照
function fakeEl() {
  const calls = []
  return { calls, scrollTop: 0, scrollTo: (arg) => calls.push(arg) }
}

test('setScrollTop 用 behavior:instant 写位置（instant 不受容器 smooth 影响）', async () => {
  const { setScrollTop } = await mod('?a=1')
  const el = fakeEl()
  setScrollTop(el, 300)
  assert.deepEqual(el.calls, [{ top: 300, behavior: 'instant' }], '必须走 scrollTo + instant，否则容器一开 smooth 就被动画接管')
  assert.equal(el.scrollTop, 0, '不允许同时直赋 scrollTop（两套写法混用会互相覆盖）')
})

test('setScrollTop 对空元素/没有 scrollTo 的节点不抛错（弹窗销毁瞬间可能已断开）', async () => {
  const { setScrollTop } = await mod('?a=2')
  assert.doesNotThrow(() => setScrollTop(null, 10))
  assert.doesNotThrow(() => setScrollTop({}, 10))
})

test('变异反证：旧写法（直赋 scrollTop）不会产生 scrollTo 调用，上面那条判据必须红', () => {
  const el = fakeEl()
  const oldSetScrollTop = (node, top) => { node.scrollTop = top }
  oldSetScrollTop(el, 300)
  assert.equal(el.scrollTop, 300, '旧写法确实动了内容位置')
  assert.deepEqual(el.calls, [], '但它绕过了 scrollTo —— 换成旧实现时判据一定失败')
})

test('拖动位移 1:1 映射到滑块位置（80px 就是 80px，不缩放）', async () => {
  const { thumbTopFromPointer } = await mod('?b=1')
  const at = (dy) => thumbTopFromPointer({ startTop: 100, startY: 500, clientY: 500 + dy, inset: 14, maxTop: 200 })
  assert.equal(at(0), 100)
  assert.equal(at(80), 180)
  // 逐步拖动：每一步都精确等于起点 + 累计位移（没有一帧滞后，也不会累积漂移）
  for (let dy = 0; dy <= 80; dy += 10) assert.equal(at(dy), 100 + dy)
})

test('拖出轨道上下限时夹住（与原生滚动条一致：到底后继续拖，滑块不动）', async () => {
  const { thumbTopFromPointer, clampThumbTop } = await mod('?b=2')
  assert.equal(thumbTopFromPointer({ startTop: 100, startY: 0, clientY: 999, inset: 14, maxTop: 200 }), 214)
  assert.equal(thumbTopFromPointer({ startTop: 100, startY: 999, clientY: 0, inset: 14, maxTop: 200 }), 14)
  assert.equal(clampThumbTop(-50, 14, 200), 14)
  assert.equal(clampThumbTop(999, 14, 200), 214)
})

test('滑块位置按比例换成内容滚动位置；拖到底正好到 maxScroll', async () => {
  const { scrollTopFromThumb } = await mod('?c=1')
  assert.equal(scrollTopFromThumb({ thumbTop: 14, inset: 14, maxTop: 200, maxScroll: 1000 }), 0)
  assert.equal(scrollTopFromThumb({ thumbTop: 114, inset: 14, maxTop: 200, maxScroll: 1000 }), 500)
  assert.equal(scrollTopFromThumb({ thumbTop: 214, inset: 14, maxTop: 200, maxScroll: 1000 }), 1000)
  // maxTop=0（内容不足一屏 / 上下箭头把轨道占满）时不动，避免除零得到 NaN/Infinity
  assert.equal(scrollTopFromThumb({ thumbTop: 14, inset: 14, maxTop: 0, maxScroll: 1000 }), 0)
})

test('串联验证：拖 80px → 滑块走 80px 且内容按同比例滚动（内容与滑块不脱节）', async () => {
  const { thumbTopFromPointer, scrollTopFromThumb } = await mod('?d=1')
  const view = 200; const reserved = 28; const inset = 14
  const available = view - reserved          // 172
  const thumbH = 28
  const maxTop = available - thumbH           // 144
  const maxScroll = 1540                      // 探针里实测的值
  const next = thumbTopFromPointer({ startTop: 14, startY: 500, clientY: 580, inset, maxTop })
  const scrollTop = scrollTopFromThumb({ thumbTop: next, inset, maxTop, maxScroll })
  assert.equal(next - 14, 80, '滑块位移必须等于鼠标位移')
  assert.equal(Math.round(scrollTop), 856, '内容位移按 maxScroll/maxTop 换算，不能只走几像素（旧写法在 smooth 容器里只有 4px）')
})
