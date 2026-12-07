// =========================================================================
// seat-refresh-failure.test.js —— 座位页五条刷新路径失败不许弹「已刷新」（V12-03）
//
// 根因：底层 load/loadWeight/fetchHistoryWeeks/loadSeatDaily 都吞错不抛，
// 只置各自的 loadError 态；刷新包装只 try/catch + await，catch 永远进不去，
// 于是 500/断网时照样弹「已刷新」，用户以为数据是最新的。
//
// 手法：从真 SFC 抽五条 refresh 的函数体，注入假 load 与错误态 ref，
// 真跑验「失败只报失败、成功才报成功」；变异恢复无条件 notifySuccess 必红。
// =========================================================================
const test = require('node:test')
const { abs } = require('#testjs/paths')
const { extractFunctionDecl } = require('#testjs/units/_mechanism.cjs')
const assert = require('node:assert/strict')
const fs = require('node:fs')

const SEAT = abs('student-frontend/src/views/SeatView.vue')
const src = () => fs.readFileSync(SEAT, 'utf8').replace(/\r\n/g, '\n')

// 抽一条 refresh 函数体真跑：注入假 load（可模拟抛错/置错误态）、错误态 ref、通知收集
function runRefresh(fnName, errName, loadName, { loadThrows = false, errorAfter = false, loadReturns } = {}) {
  // 把源码里的错误态与 load 标识符映射成注入的 errRef / load，其余保持原样
  const decl = extractFunctionDecl(src(), fnName)
    .replace(new RegExp(`\\b${errName}\\b`, 'g'), 'errRef')
    .replace(new RegExp(`\\b${loadName}\\b`, 'g'), 'load')
  const notes = []
  const notifySuccess = (m) => notes.push(['ok', m])
  const notifyError = (m) => notes.push(['err', m])
  const errRef = { value: false }
  const load = async () => {
    if (loadThrows) throw new Error('offline')
    if (errorAfter) errRef.value = true
    return loadReturns
  }
  const factory = new Function('load', 'errRef', 'notifySuccess', 'notifyError',
    `${decl}\nreturn ${fnName};`)
  const fn = factory(load, errRef, notifySuccess, notifyError)
  return { run: () => fn(), notes, errRef }
}

// 五条路径：函数名 → 源码里错误态 ref 的标识符（注入时统一叫 errRef）
const CASES = [
  ['refreshActive', 'activeError', 'loadActive'],
  ['refreshMaster', 'masterError', 'loadMaster'],
  ['refreshWeight', 'weightError', 'loadWeight'],
  ['refreshSeatIndex', 'seatIndexError', 'loadSeatDaily'],
  ['refreshHistory', 'historyLoadError', 'fetchHistoryWeeks'],
]

for (const [fnName, errName, loadName] of CASES) {
  test(`${fnName}：加载失败（错误态置位）只报失败，不弹已刷新（V12-03）`, async () => {
    // 接线：这条 refresh 必须查对应的错误态，且失败文案走 notifyError
    const decl = extractFunctionDecl(src(), fnName)
    // @pin student-frontend/src/views/SeatView.vue#refreshActive
    assert.ok(decl.includes(`${errName}.value`) || decl.includes('notifyError'),
      `${fnName} 必须判 ${errName} 或走 notifyError`)

    const ctl = runRefresh(fnName, errName, loadName, { errorAfter: true })
    await ctl.run()
    assert.equal(ctl.notes.filter(n => n[0] === 'ok').length, 0, '失败时绝不能弹成功')
    assert.equal(ctl.notes.filter(n => n[0] === 'err').length, 1, '失败时必须给一条失败提示')
  })

  test(`${fnName}：加载成功才弹成功（V12-03）`, async () => {
    const ctl = runRefresh(fnName, errName, loadName)
    await ctl.run()
    assert.equal(ctl.notes.filter(n => n[0] === 'ok').length, 1, '成功时应弹一次成功')
    assert.equal(ctl.notes.filter(n => n[0] === 'err').length, 0)
  })
}

test('变异反证：把 refreshActive 改回无条件 notifySuccess，失败用例必红', async () => {
  const decl = extractFunctionDecl(src(), 'refreshActive')
  var mutantSrc = src().replace(decl, decl
    .replace('if (activeError.value) { notifyError(\'刷新座位表失败\'); return }', ''))
  assert.notEqual(mutantSrc, src(), '变异锚点没命中')
  // 用变异后的源码跑：失败也弹成功
  const brokenDecl = extractFunctionDecl(mutantSrc, 'refreshActive')
    .replace(/\bloadActive\b/g, 'load')
    .replace(/\bactiveError\b/g, 'errRef')
  const notes = []
  const factory = new Function('load', 'errRef', 'notifySuccess', 'notifyError',
    `${brokenDecl}\nreturn refreshActive;`)
  const fn = factory(async () => {}, { value: true },
    (m) => notes.push(['ok', m]), (m) => notes.push(['err', m]))
  await fn()
  assert.equal(notes.filter(n => n[0] === 'ok').length, 1, '变异后失败也弹成功 → 反证守卫有效')
})
