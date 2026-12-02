// =========================================================================
// custom-scrollbar-reflow.test.js —— 滚动条测量不许制造强制同步布局
//
// 背景（2026-11-14 V8 采样）：启动期主线程热点只有一个 —— CustomScrollbar 的
// 测量函数 updateThumb，单个自耗 89.7ms，首屏窗口（0~400ms）内约 55ms。
// 原因是两件事叠加：
//   ① bind() 里同步调 updateThumb()：首屏多个实例在同一 tick 挂载 → N 次强制布局；
//   ② 测量里「读布局 → 写 ref → 再读布局」交替：每次写都让下一次读重新排版。
// 现在要求：① 首次测量并入 scheduleUpdate()（rAF 合并，一帧只测一次）；
//           ② 写回一律走 setIfChanged（值没变不写，读写分离）。
// =========================================================================
const test = require('node:test')
const { abs } = require('#testjs/paths')
const { extractFunctionDecl, extractFunctionInner } = require('#testjs/units/_mechanism.cjs')
const assert = require('node:assert/strict')
const fs = require('node:fs')

const FILE = 'student-frontend/src/components/base/CustomScrollbar.vue'

function read() {
  return fs.readFileSync(abs(FILE), 'utf8')
}

test('bind 的首次测量必须并入 rAF 批处理', () => {
  const src = read()
  // 旧的 indexOf('\n}\n') 在 CRLF 源码上永远 -1 → body 变成全文，断言形同虚设
  const body = extractFunctionDecl(src, 'bind')
  assert.match(
    body,
    /scheduleUpdate\(\)/,
    'bind 末尾必须走 scheduleUpdate()，否则每个实例各强制布局一次',
  )
  assert.ok(
    !/\n\s+updateThumb\(\)\s*\n/ .test(body.slice(body.lastIndexOf('observeFirstChild'))),
    'bind 里不许再同步调 updateThumb()（那是首屏 N 次强制布局的来源）',
  )
})

test('updateThumb 必须读写分离且写入去重', () => {
  const src = read()
  const body = extractFunctionDecl(src, 'updateThumb')

  assert.match(body, /setIfChanged\(/, 'updateThumb 必须用 setIfChanged 写回')
  // 直接给 ref 赋值会跳过去重，也就回到了「写一次、下一次读就重排」的老路
  for (const name of ['offsetTop', 'trackHeight', 'thumbHeight', 'thumbTop', 'visible']) {
    assert.ok(
      !new RegExp(`${name}\\.value\\s*=`).test(body),
      `updateThumb 里不许直接写 ${name}.value，必须走 setIfChanged`,
    )
  }
  // 读布局的几处必须在「第一次跟布局有关的写回」之前读完
  // （前面的 `visible = false` 属于提前返回分支，不读布局，不算）
  const firstWrite = body.indexOf('setIfChanged(offsetTop')
  for (const read of ['el.offsetTop', 'el.clientHeight', 'el.scrollHeight', 'el.scrollTop']) {
    const at2 = body.indexOf(read)
    assert.ok(at2 > 0, `updateThumb 必须读 ${read}`)
    assert.ok(at2 < firstWrite, `${read} 必须在第一次写回之前读掉（读写交替会强制同步布局）`)
  }
})

// ---- V11-I-01：把两个函数真跑，源码顺序不再是唯一判据 ----
function ref(v) { return { value: v } }
function loadUpdate(src) {
  const body = extractFunctionInner(src, 'updateThumb')
  const events = []
  const refs = {
    visible: ref(false), offsetTop: ref(0), offsetLeft: ref(0), trackHeight: ref(0),
    thumbHeight: ref(0), thumbTop: ref(0), dragging: ref(false), rootRef: ref({}),
  }
  const setIfChanged = (r, next) => { events.push('write'); if (r.value !== next) r.value = next }
  const props = { target: {
    get offsetTop() { events.push('read'); return 12 },
    get clientHeight() { events.push('read'); return 200 },
    get scrollHeight() { events.push('read'); return 600 },
    get scrollTop() { events.push('read'); return 100 },
  }, fixed: false, arrows: true, arrowHeight: 14, minThumb: 28, scrollStep: 40 }
  const run = new Function('props', 'rootRef', 'visible', 'offsetTop', 'offsetLeft', 'trackHeight',
    'thumbHeight', 'thumbTop', 'dragging', 'setIfChanged', 'trackWidth', 'metrics',
    `return function updateThumb() {${body}};`)(
    props, refs.rootRef, refs.visible, refs.offsetTop, refs.offsetLeft, refs.trackHeight,
    refs.thumbHeight, refs.thumbTop, refs.dragging, setIfChanged,
    () => 12, () => ({ reserved: 28, inset: 14 })
  )
  return { run, events, refs }
}

test('V11-I-01 updateThumb 真跑：布局读取全在写回之前，去重后写回次数可数', () => {
  const src = read().replace(/\r\n/g, '\n')
  const { run, events, refs } = loadUpdate(src)
  run()
  const firstWrite = events.indexOf('write')
  assert.ok(firstWrite > 0)
  assert.ok(events.slice(0, firstWrite).every((e) => e === 'read'), '读布局阶段不许夹写回')
  assert.equal(refs.visible.value, true)
  assert.equal(refs.offsetTop.value, 12)

  // 同值再跑一次：setIfChanged 的「值没变不写」在真跑里生效
  const before = events.length
  run()
  assert.ok(events.slice(before).filter((e) => e === 'write').length < 6,
    '第二次测量不该把每个 ref 都重写一遍')
})

test('V11-I-01 bind 真跑：首次测量并入 scheduleUpdate，未同步调 updateThumb', () => {
  const src = read().replace(/\r\n/g, '\n')
  const body = extractFunctionInner(src, 'bind')
  const calls = []
  const d = { listen: (...a) => { calls.push(['listen', a[1]]); return () => {} } }
  class RO { constructor(cb) { calls.push(['RO']) } observe() {} disconnect() {} unobserve() {} }
  class MO { constructor(cb) { calls.push(['MO']) } observe() {} disconnect() {} }
  const build = (source) => new Function('unbind', 'updateThumb', 'd', 'props', 'ResizeObserver',
    'MutationObserver', 'scheduleUpdate', 'observeFirstChild',
    'onTargetScroll', 'onTargetPointerMove', 'onTargetPointerLeave',
    'let cancelBound = [], resizeObserver = null, mutationObserver = null, observedChild = null;' +
    `return function bind(el) {${source}};`)(
    () => calls.push(['unbind']),
    () => calls.push(['updateThumb']),
    d, { autoHide: false }, RO, MO,
    () => calls.push(['scheduleUpdate']),
    () => calls.push(['observeFirstChild']),
    () => {}, () => {}, () => {}
  )
  build(body)({})
  assert.equal(calls.filter((c) => c[0] === 'scheduleUpdate').length, 1)
  assert.equal(calls.filter((c) => c[0] === 'updateThumb').length, 0, 'bind 里不能同步测量')

  const mutantBody = body.replace('  scheduleUpdate()', '  updateThumb()')
  assert.notEqual(mutantBody, body, '变异锚点没命中')
  const badCalls = []
  const badD = { listen: () => () => {} }
  class BadRO { constructor() {} observe() {} disconnect() {} unobserve() {} }
  class BadMO { constructor() {} observe() {} disconnect() {} }
  new Function('unbind', 'updateThumb', 'd', 'props', 'ResizeObserver', 'MutationObserver',
    'scheduleUpdate', 'observeFirstChild', 'onTargetScroll', 'onTargetPointerMove', 'onTargetPointerLeave',
    'let cancelBound = [], resizeObserver = null, mutationObserver = null, observedChild = null;' +
    `return function bind(el) {${mutantBody}};`)(
    () => {}, () => badCalls.push('updateThumb'), badD, { autoHide: false }, BadRO, BadMO,
    () => badCalls.push('scheduleUpdate'), () => {}, () => {}, () => {}, () => {}
  )({})
  assert.deepEqual(badCalls, ['updateThumb'], '改回同步测量必须被真跑判据抓住')
})
