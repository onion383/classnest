// =========================================================================
// button-swap-width.test.js —— 文案切换时按钮宽度平滑过渡（公用 composable）
//
// 用户现象：数据管理「全部导出 / 导出筛选的 N 张」按钮字数差一截，点搜索时瞬间跳宽。
// ExportExcel 的「导出 / 导出中 N%」早有同款处理：canvas 量两段文案宽 → 写死 width
// → inline transition。本轮把那段提为 composable，两处共用。
//
// 判据三层：
//   A. 真跑 composable：busy/idle 宽度分别取到、切 busy 时 style.width 跟着变、
//      未量到时给空 style（首帧不写死宽度）、量宽文案变了会重新量；
//   B. 接线：两处按钮都用了公用 composable、busy 判定和量宽文案正确；
//   C. 变异反证：摘掉任一处接线 / 改坏 busy 判定，判据必须红。
// =========================================================================
const test = require('node:test')
const { abs } = require('#testjs/paths')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const { pathToFileURL } = require('node:url')
const { loadVue } = require('#testjs/units/_vue-loader.cjs')

const UTIL = abs('student-frontend/src/composables/useButtonSwapWidth.js')
const EXPORT = abs('student-frontend/src/components/import-export/ExportExcel/ExportExcel.vue')
const DATA = abs('student-frontend/src/components/data-manage/DataExportPanel.vue')
const read = (p) => fs.readFileSync(p, 'utf8')

let useButtonSwapWidth, SWAP_WIDTH_TRANSITION, vue
let savedGlobals

test.before(async () => {
  ;({ useButtonSwapWidth, SWAP_WIDTH_TRANSITION } = await import(pathToFileURL(UTIL).href))
  vue = await loadVue()
  // 非组件上下文里 Vue 的 onMounted 不触发，且 watch 回调可能延后到测试结束后；
  // fake DOM 挂到整个文件，after 里再统一恢复。
  savedGlobals = { document: global.document, getComputedStyle: global.getComputedStyle }
  const ctx = { measureText: (s) => ({ width: s.length * 10 }), getContext() { return this } }
  global.document = { createElement: () => ctx, documentElement: { classList: { contains: () => false } } }
  global.getComputedStyle = () => ({
    paddingLeft: '8px', paddingRight: '8px',
    fontStyle: 'normal', fontWeight: '400', fontSize: '14px', fontFamily: 'sans-serif',
  })
})

test.after(() => {
  global.document = savedGlobals.document
  global.getComputedStyle = savedGlobals.getComputedStyle
})

test('[行为] 量两段文案宽：idle 取第一段、busy 取第二段，切态时 width 跟着换', async () => {
  await vue.effectScope().run(async () => {
    const btnRef = vue.ref({})
    const busy = vue.ref(false)
    const r = useButtonSwapWidth(btnRef, () => ['导出', '导出中 100%'], () => busy.value)
    // 未量到之前不写死宽度，首帧保留原生 width:auto
    assert.deepEqual(r.style.value, {}, '未量到时 style 必须为空')
    r.measure()
    // '导出'=2 字→20+16+2=38；'导出中 100%'=8 字→80+16+2=98
    assert.equal(r.style.value.width, '38px', 'idle 取第一段')
    assert.equal(r.style.value.transition, SWAP_WIDTH_TRANSITION)
    busy.value = true
    await vue.nextTick()
    assert.equal(r.style.value.width, '98px', 'busy 取第二段')
    busy.value = false
    await vue.nextTick()
    assert.equal(r.style.value.width, '38px', '切回 idle')
  })
})

test('[行为] 量宽文案变化时重新量（表列表异步加载完成）', async () => {
  await vue.effectScope().run(async () => {
    const btnRef = vue.ref({})
    let label = ['全部导出', '导出筛选的 2 张']
    const r = useButtonSwapWidth(btnRef, () => label, () => true)
    r.measure()
    assert.equal(r.style.value.width, '108px', 'busy 按初始计数 2（9 字→90+16+2）')
    label = ['全部导出', '导出筛选的 12 张']
    r.measure()   // remeasureOn 回调里挂的就是这个 measure
    assert.equal(r.style.value.width, '118px', '表数变化后重新量过（10 字→100+16+2）')
  })
})

test('[变异反证] 把 busy 判定改成恒 false 后，宽度切换判据必须红', async () => {
  await vue.effectScope().run(async () => {
    const btnRef = vue.ref({})
    const broken = useButtonSwapWidth(btnRef, () => ['导出', '导出中 100%'], () => false)
    broken.measure()
    assert.equal(broken.style.value.width, '38px')
    assert.throws(() => assert.equal(broken.style.value.width, '98px', 'busy 应取第二段'),
      undefined, '恒 idle 时判据仍绿 = 假绿')
  })
})

function assertWired(src, token) {
  // @pin student-frontend/src/composables/useButtonSwapWidth.js#useButtonSwapWidth
  assert.match(src, /useButtonSwapWidth/, `${token} 必须用公用 composable`)
  // @pin student-frontend/src/components/data-manage/DataExportPanel.vue#exportBtnRef
  assert.match(src, /useButtonSwapWidth\(\s*\w+Ref/, `${token} 必须把按钮 ref 传进去`)
  // @pin student-frontend/src/components/data-manage/DataExportPanel.vue#*
  assert.match(src, /:style="exportBtnStyle"/, `${token} 按钮要绑 :style`)
  // @pin student-frontend/src/composables/useButtonSwapWidth.js#*
  assert.doesNotMatch(src, /measureText\(|getContext\('2d'\)/,
    `${token} 不该再留一份量宽实现`)
}

test('ExportExcel 与数据管理都接上公用 composable，且没有重复实现', () => {
  const exp = read(EXPORT)
  const data = read(DATA)
  assertWired(exp, 'ExportExcel')
  assertWired(data, '数据管理')
  assert.match(exp, /\['导出', '导出中 100%'\]/, 'ExportExcel busy 按最长进度文案量')
  assert.match(data, /导出筛选的 \$\{tables\.value\.length\} 张/, '数据管理 busy 按全部表数（上限）量')
  assert.match(data, /!!keyword\.value\.trim\(\)/, '数据管理 busy 判定为搜索词非空')
  assert.match(data, /const \{ style: exportBtnStyle \}/, '数据管理须解构到顶层（Vapor 下否则静默失效）')
  assert.match(exp, /const \{ style: exportBtnStyle \}/, 'ExportExcel 须解构到顶层')
})

test('[变异反证] 摘掉任一处接线后守卫必须红', () => {
  const exp = read(EXPORT)
  const noExp = exp.replace(/const \{ style: exportBtnStyle \} = useButtonSwapWidth\([\s\S]*?\n\)\n/, '')
  assert.notEqual(noExp, exp)
  assert.throws(() => assertWired(noExp, 'ExportExcel'), undefined)

  const data = read(DATA)
  const noData = data.replace(':style="exportBtnStyle"', '')
  assert.notEqual(noData, data)
  assert.throws(() => assertWired(noData, '数据管理'), undefined)
})

test('过渡曲线是单一常量，且与 ExportExcel 原实现一致', () => {
  assert.match(SWAP_WIDTH_TRANSITION, /^width 0\.22s cubic-bezier\(0\.22, 0\.61, 0\.36, 1\)/,
    '曲线/时长必须沿用原实现，不能悄悄变样')
})
