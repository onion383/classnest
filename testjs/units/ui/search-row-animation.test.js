// =========================================================================
// 搜索结果行「逐条错开浮入」每次搜索都要从头播
//
// 历史实现把搜索词掺进 v-for 的 :key 来触发重挂载，V4-B08-05 判为性能问题
// （每击键全量重建 DOM），现在两处 :key 都只用稳定 id。稳定 key 下 DOM 复用，
// CSS 动画不会自动重播 —— 改由 replayCssAnimations 把已有动画 currentTime 拨回 0。
// =========================================================================
const fs = require('node:fs')
const { abs } = require('#testjs/paths')
const test = require('node:test')
const assert = require('node:assert/strict')

const UTIL = 'student-frontend/src/utils/replayCssAnimations.js'
const GLOBAL = 'student-frontend/src/components/base/SearchDialog.vue'
const SETTINGS = 'student-frontend/src/views/SettingsView/SettingsView.vue'
const DATA = 'student-frontend/src/components/data-manage/DataExportPanel.vue'

function read(file) { return fs.readFileSync(abs(file), 'utf8') }

function loadReplay(src) {
  const body = src.replace(/^export\s+/m, '')
  return new Function(`${body}\nreturn replayCssAnimations`)()
}

test('[行为] 只把同名 CSS 动画拨回 0，不动其它动画且返回命中数', () => {
  const replay = loadReplay(read(UTIL))
  const resets = []
  const anims = [
    { animationName: 'titleSearchRowIn', set currentTime(v) { resets.push(['row', v]) } },
    { animationName: 'dialogCardIn', set currentTime(v) { resets.push(['card', v]) } },
    { transitionProperty: 'opacity', set currentTime(v) { resets.push(['transition', v]) } },
  ]
  const root = { getAnimations: () => anims }
  assert.equal(replay(root, 'titleSearchRowIn'), 1, '只命中目标动画')
  assert.deepEqual(resets, [['row', 0]])
  assert.equal(replay(null, 'titleSearchRowIn'), 0, '没有 root 时安全返回')
  assert.equal(replay(root, ''), 0, '没有动画名时不回放（避免误伤 transition）')
})

test('[行为] scoped 编译后的哈希动画名（name-hash）也要命中', () => {
  const replay = loadReplay(read(UTIL))
  const resets = []
  const root = { getAnimations: () => [
    { animationName: 'settingsSearchRowIn-cb4cfc49', set currentTime(v) { resets.push(['scoped', v]) } },
    { animationName: 'settingsSearchRowInOther-abc12345', set currentTime(v) { resets.push(['other', v]) } },
  ] }
  assert.equal(replay(root, 'settingsSearchRowIn'), 1, '只命中 name-hash，不误伤 nameOther-hash')
  assert.deepEqual(resets, [['scoped', 0]])
})

test('[变异反证] 去掉 scoped 前缀匹配后守卫必须红', () => {
  const src = read(UTIL)
  const broken = src.replace(
    "  return name === target || (typeof name === 'string' && name.startsWith(target + '-'))",
    "  return name === target",
  )
  assert.notEqual(broken, src, '变异没匹配到前缀匹配表达式')
  const replay = loadReplay(broken)
  const resets = []
  const root = { getAnimations: () => [
    { animationName: 'settingsSearchRowIn-cb4cfc49', set currentTime(v) { resets.push(v) } },
  ] }
  assert.equal(replay(root, 'settingsSearchRowIn'), 0, '去掉前缀匹配后哈希名不该命中')
  assert.equal(resets.length, 0)
  assert.throws(() => {
    assert.equal(replay(root, 'settingsSearchRowIn'), 1, '哈希名命中数应为 1')
  }, undefined, '去掉前缀匹配后判据仍绿 = 假绿')
})

test('[变异反证] 去掉动画名过滤后守卫必须红', () => {
  const src = read(UTIL)
  const broken = src.replace('    if (!matches(anim.animationName, animationName)) continue\n', '')
  assert.notEqual(broken, src, '变异没匹配到过滤条件')
  const replay = loadReplay(broken)
  const resets = []
  const root = { getAnimations: () => [
    { animationName: 'titleSearchRowIn', set currentTime(v) { resets.push(v) } },
    { animationName: 'dialogCardIn', set currentTime(v) { resets.push(v) } },
  ] }
  replay(root, 'titleSearchRowIn')
  assert.equal(resets.length, 2, '去掉过滤后连弹窗动画也被拨回，变异应生效')
  assert.throws(() => {
    assert.equal(replay(root, 'titleSearchRowIn'), 1, '同名动画数应只有 1')
  }, undefined, '去掉过滤后判据仍绿 = 假绿')
})

function assertWired(src, token, animation) {
  // @pin student-frontend/src/utils/replayCssAnimations.js#replayCssAnimations
  assert.match(src, /replayCssAnimations/, '必须接入动画回放工具')
  // @pin student-frontend/src/utils/replayCssAnimations.js#replayCssAnimations
  assert.match(src, new RegExp(`replayCssAnimations\\([^,]+,\\s*'${animation}'\\)`),
    `必须用 ${animation} 回放${token}`)
  // @pin student-frontend/src/views/SettingsView/SettingsView.vue#*
  assert.match(src, /:key="(?:r|item)\.id"/, `${token} 的 :key 仍须稳定`)
}

test('全局搜索与设置搜索都接上回放，且 :key 保持 id 稳定', () => {
  const global = read(GLOBAL)
  const settings = read(SETTINGS)
  assertWired(global, '全局搜索', 'titleSearchRowIn')
  assertWired(settings, '设置搜索', 'settingsSearchRowIn')
  assert.match(global, /nextTick\(\(\) => replayCssAnimations\(listEl\.value/, '全局搜索须等 DOM 更新后回放')
  assert.match(settings, /nextTick\(\(\) => replayCssAnimations\(settingsSearchPopup\.value/, '设置搜索须等 DOM 更新后回放')
  assert.doesNotMatch(global, /:key="[^"]*(keyword|settingsSearch|\+)/, '全局搜索 key 不许掺搜索词')
  assert.doesNotMatch(settings, /:key="[^"]*(settingsSearch|keyword|\+)/, '设置搜索 key 不许掺搜索词')
})

test('[变异反证] 摘掉任一处回放调用后守卫必须红', () => {
  const global = read(GLOBAL)
  const noGlobal = global.replaceAll('replayCssAnimations(listEl.value, \'titleSearchRowIn\')', '')
  assert.notEqual(noGlobal, global)
  assert.throws(() => assertWired(noGlobal, '全局搜索', 'titleSearchRowIn'), undefined)
  const settings = read(SETTINGS)
  const noSettings = settings.replace('replayCssAnimations(settingsSearchPopup.value, \'settingsSearchRowIn\')', '')
  assert.notEqual(noSettings, settings)
  assert.throws(() => assertWired(noSettings, '设置搜索', 'settingsSearchRowIn'), undefined)
})

// ---------------- 数据管理「数据导出」搜索 ----------------

test('数据管理面板高度固定，搜索过滤不缩面板', () => {
  const src = read(DATA)
  const style = src.slice(src.indexOf('<style scoped>'))
  const list = style.match(/\.dm-list\s*\{([\s\S]*?)\}/)
  assert.ok(list, '找不到 .dm-list 规则')
  assert.match(list[1], /height:\s*296px/, '面板必须固定高度')
  assert.doesNotMatch(list[1], /max-height/, '固定高度不该再留 max-height（过滤时仍会缩）')
})

test('数据管理搜索行接上设置同款浮入动画与回放，:key 保持 id 稳定', () => {
  const src = read(DATA)
  const style = src.slice(src.indexOf('<style scoped>'))
  // 与设置搜索同款：0.2s ease-out both + translateY(8px)，逐条 30ms 错开
  assert.match(style, /\.dm-row\s*\{[^}]*animation:\s*dmRowIn\s+0\.2s\s+ease-out\s+both/, '行动画参数须与设置搜索同款')
  assert.match(style, /@keyframes dmRowIn\s*\{[\s\S]*?translateY\(8px\)[\s\S]*?translateY\(0\)/, '浮入位移须与设置搜索同款')
  // @pin student-frontend/src/components/data-manage/DataExportPanel.vue#*
  assert.match(src, /:style="\{ animationDelay: Math\.min\(idx, 10\) \* 30 \+ 'ms' \}"/, '逐条错开 30ms')
  // @pin student-frontend/src/components/data-manage/DataExportPanel.vue#filteredTables
  assert.match(src, /v-for="\(t, idx\) in filteredTables" :key="t\.key"/, ':key 用稳定 t.key')
  // @pin student-frontend/src/components/data-manage/DataExportPanel.vue#*
  assert.doesNotMatch(src, /:key="[^"]*(keyword|\+)/, 'key 不许掺搜索词')
  // @pin student-frontend/src/components/data-manage/DataExportPanel.vue#*
  assert.match(src, /watch\(keyword, \(\) => \{[\s\S]*?nextTick\(\(\) => replayCssAnimations\(listEl\.value, 'dmRowIn'\)\)/,
    '关键字变化后须等 DOM 更新再回放 dmRowIn')
  // @pin student-frontend/src/components/data-manage/DataExportPanel.vue#*
  assert.match(src, /ref="listEl"/, '列表容器须挂 ref 供回放取节点')
})

test('[变异反证] 数据管理摘掉高度固定或回放后守卫必须红', () => {
  const src = read(DATA)
  const noHeight = src.replace('  height: 296px;', '  max-height: 296px;')
  assert.notEqual(noHeight, src)
  assert.throws(() => {
    const style = noHeight.slice(noHeight.indexOf('<style scoped>'))
    const block = style.match(/\.dm-list\s*\{([\s\S]*?)\}/)[1]
    assert.match(block, /height:\s*296px/)
    assert.doesNotMatch(block, /max-height/)
  }, undefined, '高度回退成 max-height 后判据仍绿 = 假绿')

  const noReplay = src.replace("replayCssAnimations(listEl.value, 'dmRowIn')", '')
  assert.notEqual(noReplay, src)
  assert.throws(() => assert.match(noReplay, /replayCssAnimations\(listEl\.value, 'dmRowIn'\)/),
    undefined, '摘掉回放后判据仍绿 = 假绿')
})

// ---------------- 数据导出搜索空态：图标 + 结果 + 清除搜索 ----------------

function dmEmptyBlock(src) {
  const from = src.indexOf('v-else-if="!filteredTables.length"')
  assert.ok(from >= 0, '搜索无结果的空态分支必须存在')
  // 分支内只有 svg / p / button，没有嵌套 div，第一个 </div> 就是分支结束
  const to = src.indexOf('</div>', from)
  assert.ok(to > from, '空态分支必须闭合')
  return src.slice(from, to)
}

test('数据导出搜索无结果：放大镜 + 结果文案 + 清除搜索，且仍铺满固定面板', () => {
  const src = read(DATA)
  const block = dmEmptyBlock(src)
  assert.match(block, /class="dm-empty-icon"/, '空态要有放大镜')
  assert.match(block, /没有匹配「\{\{ keyword\.trim\(\) \}\}」的表/, '结果要带上搜索词')
  // @pin student-frontend/src/components/data-manage/DataExportPanel.vue#*
  assert.match(block, /class="bg-info text-text-inverse[^"]*"[\s\S]{0,40}@click="keyword = ''"/, '按钮走统一空态样式并真清关键字')
  assert.match(block, />清除搜索</)
  assert.doesNotMatch(block, /openZipDialog|exportBtn/, '搜不到时不该引导导出')

  const style = src.slice(src.indexOf('<style scoped>'))
  assert.match(style, /\.dm-search-empty\s*\{[^}]*flex-direction:\s*column/, '图标/文案/按钮竖排')
  assert.match(style, /\.dm-state\s*\{[^}]*min-height:\s*100%/, '空态仍铺满固定高度面板')
})

test('[变异反证] 空态去掉图标 / 按钮不清搜索 / 不铺满高度，三处判据都必须红', () => {
  const src = read(DATA)

  const noIcon = src.replace('class="dm-empty-icon"', 'class="dm-empty-pic"')
  assert.notEqual(noIcon, src)
  assert.throws(() => assert.match(dmEmptyBlock(noIcon), /class="dm-empty-icon"/),
    undefined, '去掉图标后判据仍绿 = 假绿')

  const noClear = src.replace('@click="keyword = \'\'"', '@click="void 0"')
  assert.notEqual(noClear, src)
  assert.throws(() => assert.match(dmEmptyBlock(noClear), /@click="keyword = ''"/),
    undefined, '按钮不清空关键字后判据仍绿 = 假绿')

  const noFill = src.replace('  min-height: 100%;', '  min-height: 0;')
  assert.notEqual(noFill, src)
  assert.throws(() => {
    const style = noFill.slice(noFill.indexOf('<style scoped>'))
    assert.match(style, /\.dm-state\s*\{[^}]*min-height:\s*100%/)
  }, undefined, '空态不铺满面板后判据仍绿 = 假绿')
})
