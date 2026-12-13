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
  const m = src.match(new RegExp(`(?:async\\s+)?function ${name}\\s*\\([\\s\\S]*?\\n\\}`))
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

test('[行为] 活动页搜索占位改成「搜索活动」，时间轴窗格固定 480px', () => {
  const daily = read(DAILY)
  assert.match(daily, /search-placeholder="搜索活动"/)
  assert.match(daily, /fixed-height/)
  assert.match(daily, /:max-height="480"/, '固定高度调小到 480，减少记录少时的留白')
  const tl = read(TL)
  assert.match(tl, /searchPlaceholder:\s*\{\s*type:\s*String,\s*default:\s*'按学生姓名筛选'/)
  assertFixedHeight(tl)
})

test('[行为] 活动页空态对齐今日加分：文案 + 新增 / 导入双入口，且接线到 ctx', () => {
  const daily = read(DAILY)
  assert.match(daily, /empty-text="还没有活动"/)
  assert.match(daily, /empty-action-text="＋ 新增活动"/)
  assert.match(daily, /empty-secondary-action-text="从表格批量导入"/)
  assert.match(daily, /@empty-action="ctx\.openAddActivity\(\)"/, '新增须接父级已暴露的 openAddActivity')
  assert.match(daily, /@empty-secondary-action="ctx\.importDialogVisible = true"/, '导入须打开父级共享的导入弹窗')
  // ctx 确实暴露了这两个目标，避免模板写了个不存在的字段（假绿）
  const acts = read(ACTS)
  assert.match(acts, /reactive\(\{[\s\S]*?openAddActivity,/)
  assert.match(acts, /reactive\(\{[\s\S]*?importDialogVisible,/)
})

test('[变异反证] 摘掉空态任一按钮或接线后 guard 必须红', () => {
  const daily = read(DAILY)
  for (const [needle, label] of [
    ['empty-action-text="＋ 新增活动"', '新增按钮'],
    ['empty-secondary-action-text="从表格批量导入"', '导入按钮'],
    ['@empty-action="ctx.openAddActivity()"', '新增接线'],
  ]) {
    const broken = daily.replace(needle, '')
    assert.notEqual(broken, daily, `${label}变异没匹配到`)
    assert.throws(() => assert.match(broken, new RegExp(needle.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))),
      undefined, `摘掉${label}仍绿 = 假绿`)
  }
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

// 造一个 goAlbum 的独立副本：注入 router / 提示 / axios 桩，真跑异步分支。
function makeGoAlbum(fn, axiosStub, pushed, notes) {
  return new Function('router', 'useNotification', 'axios', 'API', `${fn.toString()}\nreturn goAlbum`)(
    { push: to => pushed.push(to) },
    () => ({ info: msg => notes.push(msg) }),
    axiosStub,
    '/api',
  )
}

test('[行为] 查看相册先查当天有无照片：有才带日期跳，没有停在活动页只弹提示', async () => {
  const { fn } = loadFn(read(ACTS), 'goAlbum')
  const pushed = []
  const notes = []
  const checked = []
  let exists = true
  let fail = false
  const axiosStub = {
    get: async (url, cfg) => {
      checked.push([url, cfg])
      if (fail) throw new Error('offline')
      return { data: { data: { exists } } }
    },
  }
  const go = makeGoAlbum(fn, axiosStub, pushed, notes)

  await go({ 时间: '2026-11-12 09:30' })
  await go({ 时间: '2026-11-13T18:00:00' })
  assert.deepEqual(pushed, [
    { path: '/album', query: { date: '2026-11-12' } },
    { path: '/album', query: { date: '2026-11-13' } },
  ])
  assert.deepEqual(checked.map(([url, cfg]) => [url, cfg.params.date]), [
    ['/api/album/date-exists', '2026-11-12'],
    ['/api/album/date-exists', '2026-11-13'],
  ])
  assert.deepEqual(notes, [])

  exists = false
  await go({ 时间: '2026-11-14' })
  assert.equal(pushed.length, 2, '没照片不许跳到一本无关的相册')
  assert.deepEqual(notes, ['暂无匹配相册'])

  checked.length = 0
  await go({})
  await go({ 时间: '刚刚' })
  assert.equal(checked.length, 0, '没日期连查都不用查')
  assert.equal(pushed.length, 2)
  assert.deepEqual(notes, ['暂无匹配相册', '暂无匹配相册', '暂无匹配相册'])

  fail = true
  await go({ 时间: '2026-11-15' })
  assert.equal(pushed.length, 2, '查询失败也不能乱跳')
  assert.equal(notes.length, 4, '查询失败也要给提示')
})

test('[变异反证] 摘掉「没照片不跳」的前置检查 guard 必须红', async () => {
  const { fn, text } = loadFn(read(ACTS), 'goAlbum')
  const broken = text.replace(
    "if (!res?.data?.data?.exists) return useNotification().info('暂无匹配相册')",
    ''
  )
  assert.notEqual(broken, text, '变异没匹配到前置检查，不能算反证')
  const brokenFn = new Function(`${broken}\nreturn goAlbum`)()
  const pushed = []
  const notes = []
  const go = makeGoAlbum(
    brokenFn,
    { get: async () => ({ data: { data: { exists: false } } }) },
    pushed, notes,
  )
  await go({ 时间: '2026-11-14' })
  assert.equal(pushed.length, 1, '变异后应当错误地跳到相册页')
  assert.equal(notes.length, 0, '变异后应当不再提示')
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
  // @pin student-frontend/src/views/AlbumView.vue#applyDateFocus
  assert.match(src, /watch\(\(\) => route\.query\.date, applyDateFocus\)/)
  assert.match(src, /if \(!albumsLoadedOnce \|\| focusingDate === date\) return/,
    '列表没回来时等，回来为空时降级提示')
  assert.match(src, /useNotification\(\)\.info\('暂无匹配相册'\)/)
  assert.match(src, /layout\.value\.items\.find\(v => v\.g\.date === date\)/)
  // @pin student-frontend/src/views/AlbumView.vue#seekTimeline
  assert.match(src, /seekTimeline\(hit\.offset\)/)
  // @pin student-frontend/src/views/AlbumView.vue#focusRowWhenReady
  assert.match(src, /focusRowWhenReady\(\(\) => containerRef\.value, date/)
  // @pin student-frontend/src/views/AlbumView.vue#applyDateFocus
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
  // @pin student-frontend/src/views/ScoreTodayTab.vue#LeaveTimeline
  assert.match(src, /import LeaveTimeline from '\.\.\/components\/base\/LeaveTimeline\.vue'/,
    '今日加分时间轴必须复用共享组件才能拿到浮入动画')
  // @pin student-frontend/src/views/ScoreTodayTab.vue#LeaveTimeline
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
