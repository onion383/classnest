// =========================================================================
// lifecycle-migration.test.js —— §5-17 生命周期批的**结构判据**
//
// 这一批做的事是把「定时器/监听器」从「创建处与销毁处靠人脑配对」搬进 disposables，
// 顺带查出底座本身的窟窿：listen 返回的只是「撤销登记」，调用方以为摘掉了监听器。
// 逐条语义已由 disposables.test.js 卡住（含 §5-17 四条）；这里卡的是另一半——
// 「改过的文件真的改干净了」，以及「人工复核表不许变成静默豁免」。
//
// 为什么要有第二部分：GAP/UNKNOWN 清零可以靠往表里塞文件做到，那张表一旦没人管，
// 就会从「签字」退化成「掩盖」。所以要求：理由必须写、文件必须还在、
// 而且已经用上 disposables 的文件不许再留在这张表里（否则表会一直显示旧结论）。
// =========================================================================
const test = require('node:test')
const { ROOT, read, abs } = require('#testjs/paths')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')

const SRC = path.join(ROOT, 'student-frontend/src')
const AUDIT = path.join(ROOT, 'testjs/tools/audit-coverage.mjs')

// ——————————————— 一、本批迁移过的文件必须真的走 disposables ———————————————

const MIGRATED = [
  'student-frontend/src/App.vue',
  'student-frontend/src/components/tables/GridView/GridView.vue',
  'student-frontend/src/subwindows/setup/Setup.vue',
  'student-frontend/src/subwindows/widget/WidgetApp.vue',
  'student-frontend/src/components/base/CustomScrollbar.vue',
  'student-frontend/src/components/base/AppSelect.vue',
  'student-frontend/src/components/base/ContextMenu.vue',
  'student-frontend/src/components/base/DialogShell.vue',
  'student-frontend/src/components/base/AppHelp.vue',
  'student-frontend/src/components/album/AlbumYearRuler.vue',
  'student-frontend/src/subwindows/widget/Note.vue',
]

test('§5-17：迁移过的文件必须引入 disposables 并真的登记资源', () => {
  for (const rel of MIGRATED) {
    const src = read(rel)
    assert.match(src, /utils\/disposables/, `${rel} 必须 import utils/disposables`)
    assert.match(
      src,
      /\b(d|disposables|sub)\.(listen|timeout|interval|defer|add|abort)\(/,
      `${rel} 必须真的调用登记 API，而不是只写个 import`,
    )
  }
})

test('§5-17：根组件不再手写「与 disposables 重复的第二遍清理」', () => {
  const src = read('student-frontend/src/App.vue')
  // 这几个监听已经登记进 disposables，onBeforeUnmount 里再 remove 一遍是双份维护：
  // 一旦两处写法不一致（例如 capture 选项漏了），就变成「看起来清了其实没清」。
  // @pin student-frontend/src/App.vue#onWindowResize
  assert.doesNotMatch(src, /removeEventListener\('resize', onWindowResize\)/, 'resize 监听应交给 disposables')
  assert.doesNotMatch(src, /removeEventListener\('ai-config-changed'/, 'ai-config-changed 监听应交给 disposables')
  // @pin student-frontend/src/App.vue#onDocMouseDown
  assert.doesNotMatch(src, /removeEventListener\('mousedown', onDocMouseDown\)/, 'mousedown 监听应交给 disposables')
  // 真正只属于本组件的收尾动作仍要在
  assert.match(src, /stopUnitDrag\(\)/, '拖动中的临时监听仍要在卸载时收尾')
  assert.match(src, /albumTaskResume\?\.cancel\(\)/, '相册恢复排期仍要取消')
})

test('§5-17：GridView 的测量防抖改用 defer，且不再残留旧的 timer 句柄', () => {
  const src = read('student-frontend/src/components/tables/GridView/GridView.vue')
  assert.match(src, /_measureTimer:\s*d\.defer\(\)/, '测量防抖应改为 defer 调度器')
  assert.doesNotMatch(src, /clearTimeout\(ctx\._measureTimer\)/, 'defer 自带撤销，不该再手写 clearTimeout')
  assert.doesNotMatch(src, /ctx\._measureTimer\s*=\s*setTimeout\(/, '不该再把 timer id 写回字段')
})

test('§5-17：WidgetApp 的三个排期改用 defer 后不得残留旧变量名', () => {
  const src = read('student-frontend/src/subwindows/widget/WidgetApp.vue')
  for (const dead of ['toolOpenTimer', 'toolCloseTimer', 'iconShrinkTimer']) {
    assert.ok(!src.includes(dead), `${dead} 已被 defer 取代，残留会让人以为还有第二个真源`)
  }
  assert.match(src, /scheduleToolOpen\(/, '开工具仍要排期')
  assert.match(src, /scheduleToolClose\(/, '收工具仍要排期')
  assert.match(src, /scheduleIconShrink\(/, '收起动画后收缩窗口仍要排期')
})

// ——————————————— 二、人工复核表不能变成静默豁免 ———————————————

// 从审查工具里把 LIFECYCLE_REVIEWED 的字面量抠出来（工具本身是 mjs，直接 import 会执行全仓扫描）
function reviewedTable() {
  const src = fs.readFileSync(AUDIT, 'utf8')
  const start = src.indexOf('const LIFECYCLE_REVIEWED = Object.freeze({')
  assert.ok(start > 0, 'audit-coverage.mjs 里找不到 LIFECYCLE_REVIEWED')
  const end = src.indexOf('})', start)
  const body = src.slice(start, end)
  const entries = []
  const re = /'(fe:[^']+)':\s*\n?\s*'([^']*)'/g
  let m
  while ((m = re.exec(body))) entries.push({ id: m[1], reason: m[2] })
  return entries
}

test('§5-17：人工复核表每条都必须写理由，且理由要说明「谁负责释放」', () => {
  const entries = reviewedTable()
  assert.ok(entries.length > 0, '表被抠空了，判据失效')
  for (const { id, reason } of entries) {
    assert.ok(reason.length >= 10, `${id} 的理由太短（${reason.length} 字），等于没签字`)
    assert.match(
      reason,
      /onBeforeUnmount|onDeactivated|卸载|释放|取消|退订|cancel|stopAll|dispose|abort|清|一次性|窗口关闭|随元素回收|随 Promise|随进程/,
      `${id} 的理由没说清释放者：${reason}`,
    )
  }
})

// 底座自己是实现文件，当然处处是 disposables —— 「过期结论」判据对它没有意义。
const STALENESS_EXEMPT = new Set(['fe:student-frontend/src/utils/disposables.js'])

test('§5-17：人工复核表里的文件必须还在，且不许已经是 disposables 文件（防过期结论）', () => {
  for (const { id } of reviewedTable()) {
    const rel = id.slice('fe:'.length)
    const abs = path.join(ROOT, rel)
    assert.ok(fs.existsSync(abs), `${id} 指向的文件已不存在，表该更新`)
    if (STALENESS_EXEMPT.has(id)) continue
    const src = fs.readFileSync(abs, 'utf8')
    assert.doesNotMatch(
      src,
      /utils\/disposables|(?:^|[^.\w])(?:d|disposables)\.(?:listen|timeout|interval|defer)\(/m,
      `${id} 已经改用 disposables 了，应从复核表里删掉（否则矩阵永远显示旧结论）`,
    )
  }
})

// ——————————————— 三、全库通用判据：周期定时器必须有对应的停法 ———————————————

// 唯一豁免：dev 探针。installInpProbe 有 observer 短路，进程内只会有一个定时器，
// 页面级探针不提供停止入口（utils/inpProbe.js 里已写明）。
const INTERVAL_ALLOWED = new Set(['student-frontend/src/utils/inpProbe.js'])

function walk(dir, out = []) {
  for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
    if (ent.name === 'node_modules' || ent.name === '.git') continue
    const p = path.join(dir, ent.name)
    if (ent.isDirectory()) walk(p, out)
    else if (/\.(js|mjs|vue)$/.test(ent.name)) out.push(p)
  }
  return out
}

// 判定抽成纯函数：真源码与变异样本走同一条逻辑（V11-H-14）
function intervalOffenders(files, allowed) {
  const offenders = []
  for (const [rel, src] of files) {
    if (allowed.has(rel)) continue
    if (/setInterval\(/.test(src) && !/clearInterval\(/.test(src)) offenders.push(rel)
  }
  return offenders
}
const sourceFiles = () => walk(SRC).map((abs) => [
  path.relative(ROOT, abs).split(path.sep).join('/'), fs.readFileSync(abs, 'utf8'),
])

test('§5-17：文件里出现 setInterval 就必须有 clearInterval（否则必然漏清理）', () => {
  assert.deepEqual(intervalOffenders(sourceFiles(), INTERVAL_ALLOWED), [], '这些文件起了周期定时器却没有停法')
})

test('V11-H-14 真跑：新文件起 interval 不停、或白名单里换写法，判据必须红', () => {
  const files = sourceFiles()
  assert.deepEqual(intervalOffenders(files, INTERVAL_ALLOWED), [], '基线必须先过')

  const added = [['student-frontend/src/new-feature.js', 'setInterval(tick, 1000)']]
  assert.deepEqual(intervalOffenders(added, INTERVAL_ALLOWED), ['student-frontend/src/new-feature.js'],
    '新增一个起 interval 不停的文件，自动扫描必须抓到')

  // 变异：把已迁移文件里的 clearInterval 抹掉，判据必须红
  const target = files.find(([rel, src]) => src.includes('setInterval(') && src.includes('clearInterval(') && !INTERVAL_ALLOWED.has(rel))
  assert.ok(target, '找不到一个既有 setInterval 又有 clearInterval 的文件做变异')
  const broken = target[1].replace(/clearInterval\s*\(/g, '/* 变异：没停 */')
  assert.notEqual(broken, target[1], '变异锚点没命中')
  assert.deepEqual(intervalOffenders([[target[0], broken]], INTERVAL_ALLOWED), [target[0]],
    '摘掉 clearInterval 后判据仍绿 = 配对扫描是假绿')
})


// ---------------------------------------------------------------------------
// V11.2-19：原「迁移过的文件必须引入 disposables」判据是 read SFC 后正则钉 import /
// 登记 API / 不手写 removeEventListener。写法换成封装工具（文本不含旧名）就假绿，
// 而资源是否真在卸载时释放从没验证。
// 改为真跑 Vue effectScope + 真 useDisposables：
//   · 在 scope 内登记 listener + timeout（模拟组件 setup），scope.stop() 模拟卸载；
//   · 断言监听真的被摘、定时器真的不再触发 —— 验证的是"卸载即释放"这条语义本身，
//     它是所有已迁移文件依赖的底座；底座若退化，静态正则全绿也会泄漏。
// ---------------------------------------------------------------------------
const { pathToFileURL } = require('node:url')
const { loadVue } = require('#testjs/units/_vue-loader.cjs')

test('V11.2-19 真跑：组件作用域 stop 后 disposables 登记的监听与定时器真释放', async () => {
  const { effectScope, ref } = await loadVue()
  const { useDisposables } = await import(pathToFileURL(abs('student-frontend/src/utils/disposables.js')).href)
  const target = {
    added: [], removed: [],
    addEventListener(t, h, o) { this.added.push({ t, h, o }) },
    removeEventListener(t, h, o) { this.removed.push({ t, h, o }) },
  }
  let timeoutFired = 0
  let d
  const scope = effectScope()
  scope.run(() => {
    d = useDisposables()
    d.listen(target, 'resize', () => {}, { capture: true })
    d.timeout(() => { timeoutFired++ }, 5)
  })
  // @pin student-frontend/src/utils/disposables.js#useDisposables
  assert.equal(target.added.length, 1, 'setup 阶段监听应被登记')
  scope.stop() // 模拟组件卸载
  assert.equal(target.removed.length, 1, '卸载必须摘掉监听（不是只撤销登记）')
  assert.deepEqual(target.removed[0], target.added[0], 'capture 选项要原样传回')
  await new Promise((r) => setTimeout(r, 20))
  assert.equal(timeoutFired, 0, '卸载后排期的定时器不能再触发')
})

test('V11.2-19 变异反证：不用 useDisposables 登记表时 scope.stop 不会释放任何东西', async () => {
  const { effectScope } = await loadVue()
  const target = { added: [], removed: [], addEventListener(t) { this.added.push(t) }, removeEventListener(t) { this.removed.push(t) } }
  const scope = effectScope()
  scope.run(() => {
    // 反例：裸 addEventListener，没进任何登记表
    target.addEventListener('resize')
  })
  scope.stop()
  assert.equal(target.removed.length, 0, '裸监听不会随作用域释放 → 证明上一条测的是真释放，不是假绿')
})
