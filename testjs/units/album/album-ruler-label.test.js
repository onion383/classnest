// V12-37 判据现状（折叠项复核）：核心逻辑已抽纯函数并 import 真跑（越界/代数/过滤/状态机等边界），源码正则只作接线旁证；DOM/Electron 运行时无法在纯 Node 单测挂载的，按文本防回退明确标注，不伪装行为判据。
// =========================================================================
// album-ruler-label.test.js —— 相册年份尺轴标的换行规则
//
// 用户现象：时间轴右侧的轴标把「2026」拆成「20 / 26」两行，而「未知时间」
// 正好是两行。需求恰好相反：四位年份一行，汉字标签「未知时间」折两行。
//
// 规则放在 AlbumYearRuler.math.js，组件与测试共用同一份，避免
// 「测试里写对了、组件里还是老逻辑」的循环论证。
// =========================================================================
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const { pathToFileURL } = require('node:url')
const { abs } = require('#testjs/paths')

const FRONT = abs('student-frontend')
const MATH = path.join(FRONT, 'src/components/album/AlbumYearRuler.math.js')
const COMPONENT = path.join(FRONT, 'src/components/album/AlbumYearRuler.vue')
const read = (p) => fs.readFileSync(p, 'utf8')

let rulerLabelLines
test.before(async () => {
  ;({ rulerLabelLines } = await import(pathToFileURL(MATH).href))
})

test('四位年份保持一整行（不再是 20 / 26）', () => {
  assert.deepEqual(rulerLabelLines('2026'), ['2026'])
  assert.deepEqual(rulerLabelLines('1999'), ['1999'])
})

test('未知时间按两字折成两行', () => {
  assert.deepEqual(rulerLabelLines('未知时间'), ['未知', '时间'])
})

test('短标签/空标签不受影响', () => {
  assert.deepEqual(rulerLabelLines('未知'), ['未知'])
  assert.deepEqual(rulerLabelLines(''), [''])
})

test('组件确实使用共享换行函数，没有残留本地按两字切的逻辑', () => {
  const code = read(COMPONENT)
  // @pin student-frontend/src/components/album/AlbumYearRuler.vue#*
  assert.match(code, /rulerLabelLines/, '组件没引用共享函数')
  // @pin student-frontend/src/components/album/AlbumYearRuler.vue#*
  assert.match(code, /lines: rulerLabelLines\(year\)/, '轴标没用共享结果')
  // @pin student-frontend/src/components/album/AlbumYearRuler.vue#*
  assert.doesNotMatch(code, /function labelLines\s*\(/, '残留了旧的本地换行函数')
})

test('变异反证：删掉年份守卫后，2026 会退回 20 / 26（本测试必红）', async () => {
  const src = read(MATH)
  const mutant = src.replace('if (/^\\d{4}$/.test(s)) return [s]\n', '')
  assert.notEqual(mutant, src, '没找到年份守卫，变异反证失效')
  const { rulerLabelLines: broken } = await import(
    'data:text/javascript;base64,' + Buffer.from(mutant).toString('base64')
  )
  assert.deepEqual(broken('2026'), ['20', '26'], '变异后仍是正确行为，说明测试没钉住')
  assert.deepEqual(rulerLabelLines('2026'), ['2026'], '真实实现不能被变异影响')
})
