// V12-39 判据现状：核心数值（clamp、对比度、定位几何、标题串）已纯函数/函数体真跑，SFC 模板与 CSS 断言为文本防回退旁证（无 jsdom 不挂载），不伪装行为判据。
// =========================================================================
// opacity-clamp.test.js —— 透明度三个入口必须共用同一个 clamp
//
// 真 bug（报告 §7.2）：AI 可传 1.5/-0.2/"abc" 到 bgMaskOpacity / glassOpacity，
// 旧代码只判 finite 就写进 store → CSS 全遮 / 静默失效 / localStorage 存坏串。
//
// 判据：①纯函数：越界夹回 [0,1]，0/1 端点保留，非数值回落 fallback；
//       ②接线：启动读取、store setter、AI 执行入口三处都走 clamp；
//       ③变异反证：去掉任一处 clamp → 判据红。
// =========================================================================
const test = require('node:test')
const { abs } = require('#testjs/paths')
const assert = require('node:assert/strict')
const fs = require('node:fs')

const { clampNumSetting } = require(abs('student-frontend/src/utils/numSetting.js'))
const read = (p) => fs.readFileSync(abs(p), 'utf8')

test('纯函数：越界夹回、端点保留、非数值回落', () => {
  assert.equal(clampNumSetting(1.5, 0.4), 1)
  assert.equal(clampNumSetting(-0.2, 0.6), 0)
  assert.equal(clampNumSetting('abc', 0.6), 0.6)
  assert.equal(clampNumSetting('', 0.4), 0.4)
  assert.equal(clampNumSetting(0, 0.6), 0, '0 是合法端点，不能被 || 吞掉')
  assert.equal(clampNumSetting(1, 0.4), 1, '1 是合法端点')
  assert.equal(clampNumSetting('0.75', 0.4), 0.75)
})

test('接线：启动时读 localStorage 后 clamp', () => {
  const src = read('student-frontend/src/main.js')
  // @pin student-frontend/src/main.js#readNumSetting
  assert.match(src, /clampNumSetting\(readNumSetting\(GLASS_KEY, 0\.4\), 0\.4\)/)
  // @pin student-frontend/src/main.js#readNumSetting
  assert.match(src, /clampNumSetting\(readNumSetting\(BG_MASK_KEY, 0\.6\), 0\.6\)/)
})

test('接线：store 的两个 setter 都 clamp，写进 localStorage 的是 clamp 后的值', () => {
  const src = read('student-frontend/src/stores/theme.js')
  const bg = src.slice(src.indexOf('const setBgMaskOpacity'), src.indexOf('const setGlassOpacity'))
  const glass = src.slice(src.indexOf('const setGlassOpacity'), src.indexOf('const setIconStyle'))
  assert.match(bg, /clampNumSetting\(value, bgMaskOpacity\.value\)/)
  assert.match(bg, /localStorage\.setItem\(BG_MASK_KEY, n\)/)
  assert.match(glass, /clampNumSetting\(value, glassOpacity\.value\)/)
  assert.match(glass, /localStorage\.setItem\(GLASS_KEY, n\)/)
})

test('接线：AI 执行入口的透明度分支不再自己 Number.isFinite 裸判', () => {
  const src = read('student-frontend/src/composables/ai/aiExec.js')
  const at = src.indexOf("case 'bgMaskOpacity': {")
  assert.ok(at >= 0, 'AI 透明度分支应存在')
  const branch = src.slice(at, src.indexOf("case 'mergeNotifications'", at))
  assert.doesNotMatch(branch, /Number\.isFinite\(n\)/, '规则已收口到 store setter，这里不应再有一份副本')
  assert.match(branch, /store\.setBgMaskOpacity\(Number\(value\)\)/)
  assert.match(branch, /store\.setGlassOpacity\(Number\(value\)\)/)
})

test('[变异反证] 去掉 store setter 的 clamp，1.5 就能直接进 localStorage', () => {
  const src = read('student-frontend/src/stores/theme.js')
  const mutated = src.replace('const n = clampNumSetting(value, bgMaskOpacity.value)', 'const n = value')
  assert.notEqual(mutated, src, '变异未命中')
  const bg = mutated.slice(mutated.indexOf('const setBgMaskOpacity'), mutated.indexOf('const setGlassOpacity'))
  assert.doesNotMatch(bg, /clampNumSetting/, '变异后确实失去 clamp → 判据必红')
})
