// =========================================================================
// 活动时间轴：搜索文案 / 固定窗格 / 设置搜索同款浮入 / 查看相册按日期定位
// 判据钉行为与接线，不钉会变的说明文案；关键不变量都带变异反证。
// =========================================================================
const fs = require('node:fs')
const { abs } = require('#testjs/paths')
const test = require('node:test')
const assert = require('node:assert/strict')

const TL = 'student-frontend/src/components/base/LeaveTimeline.vue'
const DAILY = 'student-frontend/src/views/ActivitiesDailyTab.vue'
const ACTS = 'student-frontend/src/views/ActivitiesView.vue'
const ALBUM = 'student-frontend/src/views/AlbumView.vue'
const SCORE_TODAY = 'student-frontend/src/views/ScoreTodayTab.vue'

function read(file) { return fs.readFileSync(abs(file), 'utf8') }

// 从源码里取一个自包含顶层函数真跑（不是只搜字符串），便于给桩对象验行为。
function loadFn(src, name) {
  const m = src.match(new RegExp(`function ${name}\\s*\\([\\s\\S]*?\\n\\}`))
  assert.ok(m, `源码里找不到函数 ${name}`)
  return { fn: new Function(`${m[0]}\nreturn ${name}`)(), text: m[0] }
}

function assertSearchWiring(src) {
  assert.match(src, /:placeholder="searchPlaceholder"/, '搜索框占位须走 prop')
  assert.match(src, /watch\(keyword, \(\) => \{[\s\S]*?nextTick\(\(\) => replayCssAnimations\(listEl\.value, 'tlRowIn'\)\)/,
    '关键字变化后须等 DOM 更新再回放 tlRowIn')
  assert.match(src, /ref="listEl" class="timeline"/, '列表容器须挂 ref 供回放取节点')
  assert.match(src, /:key="node\.key"/, ':key 必须稳定，不能掺搜索词')
  assert.doesNotMatch(src, /:key="[^"]*(keyword|\+)/, 'key 不许掺搜索词')
}

function assertFixedHeight(src) {
  const m = src.match(/const timelineStyle = computed\(\(\) => \{[\s\S]*?\n\}\)/)
  assert.ok(m, '找不到 timelineStyle')
  assert.match(m[0], /props\.fixedHeight\s*\n?\s*\?\s*\{\s*height: props\.maxHeight \+ 'px', maxHeight: 'none' \}/,
    '固定高度必须用 maxHeight 的数值，并显式关掉 scoped 的 max-height')
}

test('[行为] 活动页搜索占位改成「搜索活动」，时间轴窗格固定 640px', () => {
  const daily = read(DAILY)
  assert.match(daily, /search-placeholder="搜索活动"/)
  assert.match(daily, /fixed-height/)
  assert.match(daily, /:max-height="640"/, '固定高度沿用原来的 640 数据')
  const tl = read(TL)
  assert.match(tl, /searchPlaceholder:\s*\{\s*type:\s*String,\s*default:\s*'按学生姓名筛选'/)
  assertFixedHeight(tl)
})

test('[行为] 搜索行接上设置搜索同款浮入动画与回放', () => {
  const tl = read(TL)
  const style = tl.slice(tl.indexOf('<style scoped>'))
  assert.match(style, /@keyframes tlRowIn\s*\{[\s\S]*?translateY\(8px\)[\s\S]*?translateY\(0\)/,
    '浮入位移须与设置搜索同款')
  assert.match(style, /\.timeline-row\s*\{[^}]*animation:\s*tlRowIn 0\.2s ease-out both/,
    '动画参数须与设置搜索同款')
  assert.match(tl, /v-for="\(node, idx\) in visibleNodes"/)
  assert.match(tl, /:style="\{ animationDelay: Math\.min\(idx, 10\) \* 30 \+ 'ms' \}"/, '逐条 30ms 错开')
  assertSearchWiring(tl)
})

test('[变异反证] 摘掉回放 / 高度固定后判据必须红', () => {
  const tl = read(TL)
  const noReplay = tl.replace("replayCssAnimations(listEl.value, 'tlRowIn')", '')
  assert.notEqual(noReplay, tl)
  assert.throws(() => assertSearchWiring(noReplay), undefined, '摘掉回放仍绿 = 假绿')

  const noHeight = tl.replace("height: props.maxHeight + 'px', maxHeight: 'none'", "maxHeight: props.maxHeight + 'px'")
  assert.notEqual(noHeight, tl)
  assert.throws(() => assertFixedHeight(noHeight), undefined, '高度退回 max-height 仍绿 = 假绿')
})

test('[行为] 查看相册带活动日期跳转，日期不可用才提示暂无匹配相册', () => {
  const { fn } = loadFn(read(ACTS), 'goAlbum')
  const pushed = []
  const notes = []
  const go = new Function('router', 'useNotification', `${fn.toString()}\nreturn goAlbum`)(
    { push: to => pushed.push(to) },
    () => ({ info: msg => notes.push(msg) }),
  )
  go({ 时间: '2026-11-12 09:30' })
  go({ 时间: '2026-11-13T18:00:00' })
  assert.deepEqual(pushed, [
    { path: '/album', query: { date: '2026-11-12' } },
    { path: '/album', query: { date: '2026-11-13' } },
  ])
  assert.deepEqual(notes, [])
  go({})
  go({ 时间: '刚刚' })
  assert.equal(pushed.length, 2, '没日期不许跳到一本无关的相册')
  assert.deepEqual(notes, ['暂无匹配相册', '暂无匹配相册'])
})

test('[行为] 按日期找相册时优先当前相册，没有命中返回 null', () => {
  const { fn } = loadFn(read(ALBUM), 'pickAlbumForDate')
  const datesById = { 1: [{ date: '2026-11-01' }], 2: [{ date: '2026-11-02' }] }
  assert.equal(fn([2, 1], datesById, '2026-11-01'), 1, '当前相册也命中时不必跳走')
  assert.equal(fn([1, 2], datesById, '2026-11-02'), 2)
  assert.equal(fn([2, 1], datesById, '2026-11-09'), null)
})

test('[变异反证] 日期匹配变成「有索引就算命中」 guard 必须红', () => {
  const { text } = loadFn(read(ALBUM), 'pickAlbumForDate')
  const broken = text.replace('v.date === date', 'v')
  assert.notEqual(broken, text)
  const fn = new Function(`${broken}\nreturn pickAlbumForDate`)()
  assert.notEqual(fn([1], { 1: [{ date: '2026-11-01' }] }, '2026-11-09'), null, '变异函数应错误命中')
  assert.throws(() => {
    assert.equal(fn([1], { 1: [{ date: '2026-11-01' }] }, '2026-11-09'), null)
  }, undefined, '变异后判据仍绿 = 假绿')
})

test('相册页接上 date query：选中相册、滚到当天并高亮，没命中给提示', () => {
  const src = read(ALBUM)
  assert.match(src, /watch\(\(\) => route\.query\.date, applyDateFocus\)/)
  assert.match(src, /if \(!albumsLoadedOnce \|\| focusingDate === date\) return/,
    '列表没回来时等，回来为空时降级提示')
  assert.match(src, /useNotification\(\)\.info\('暂无匹配相册'\)/)
  assert.match(src, /layout\.value\.items\.find\(v => v\.g\.date === date\)/)
  assert.match(src, /seekTimeline\(hit\.offset\)/)
  assert.match(src, /focusRowWhenReady\(\(\) => containerRef\.value, date/)
  assert.match(src, /:data-row-id="v\.date"/, '日期分组须带定位锚点')
})

test('[变异反证] 摘掉无匹配提示后 guard 必须红', () => {
  const src = read(ALBUM)
  const noToast = src.replace("useNotification().info('暂无匹配相册')", '')
  assert.notEqual(noToast, src)
  assert.throws(() => assert.match(noToast, /useNotification\(\)\.info\('暂无匹配相册'\)/),
    undefined, '摘掉提示仍绿 = 假绿')
})

function assertScoreTimelineSharesAnimation(src) {
  assert.match(src, /import LeaveTimeline from '\.\.\/components\/base\/LeaveTimeline\.vue'/,
    '今日加分时间轴必须复用共享组件才能拿到浮入动画')
  assert.match(src, /<LeaveTimeline[\s\S]*?<\/LeaveTimeline>/)
  const tpl = src.slice(src.indexOf('<template>'), src.indexOf('</template>'))
  assert.doesNotMatch(tpl, /v-for="[^"]* in (?:ctx\.)?timelineNodes"/,
    '行渲染必须留在 LeaveTimeline，别在本页另写一套时间轴')
}

test('今日加分时间轴复用同一套搜索浮入，不需要第二份实现', () => {
  assertScoreTimelineSharesAnimation(read(SCORE_TODAY))
})

test('[变异反证] 今日加分改成自己渲染时间轴后 guard 必须红', () => {
  const src = read(SCORE_TODAY)
  const forked = src.replace('<LeaveTimeline', '<div>\n      <div v-for="n in ctx.timelineNodes" :key="n.key">{{ n.person }}</div>\n      <LeaveTimeline')
  assert.notEqual(forked, src)
  assert.throws(() => assertScoreTimelineSharesAnimation(forked), undefined, '分叉实现仍绿 = 假绿')
})
