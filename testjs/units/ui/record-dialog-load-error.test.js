// =========================================================================
// record-dialog-load-error.test.js —— 值日/座位历史弹窗：学期列表加载失败
//
// V10-F02-04：loadWeeks 失败已可见，但 loadSemesters 仍 catch(_) 静默置空，
// 「请求失败」被表现成「暂无学期」。本判据**真跑** SFC 里的 loadSemesters：
// 从源码抽函数体、注入假的 axios / ref / notification，回放成功与失败两支，
// 断言失败时不清空已选 semesterId、且提示一次；再对源码做变异反证。
// =========================================================================
const test = require('node:test')
const { read } = require('#testjs/paths')
const assert = require('node:assert/strict')
const { extractFunctionInner } = require('#testjs/units/_mechanism.cjs')

const FILES = [
  'student-frontend/src/components/dialogs/DutyRecordSettingsDialog.vue',
  'student-frontend/src/components/dialogs/SeatRecordSettingsDialog.vue',
]

function makeRef(v) { return { value: v } }

// 从 SFC 抽 loadSemesters 函数体真跑；axios.get 由调用方注入。
function runLoader(src, axios) {
  const body = extractFunctionInner(src, 'loadSemesters', 'loadSemesters')
  const semesters = makeRef([{ id: 1, name: '上学期' }])
  const semesterId = makeRef(1)
  const loading = makeRef(false)
  const notices = []
  const fn = new Function(
    'axios', 'semesters', 'semesterId', 'loadingSemesters', 'useNotification',
    `return (async () => { ${body} })()`,
  )
  return fn(axios, semesters, semesterId, loading, () => ({
    error: (m) => notices.push(m),
  })).then(() => ({ semesters, semesterId, loading, notices }))
}

for (const rel of FILES) {
  const src = read(rel)

  test(`${rel}：学期加载成功选中 current / 首个`, async () => {
    const out = await runLoader(src, {
      get: async () => ({ data: { semesters: [{ id: 7, name: '本学期', is_current: true }] } }),
    })
    assert.equal(out.semesterId.value, 7, '成功时要选中 current')
    assert.equal(out.notices.length, 0, '成功不提示')
    assert.equal(out.loading.value, false, 'finally 复位在途态')
  })

  test(`${rel}：学期加载失败不清空、不误报「暂无」，提示一次`, async () => {
    const out = await runLoader(src, { get: async () => { throw new Error('network down') } })
    assert.equal(out.semesters.value.length, 1, '失败不能清空上次快照')
    assert.equal(out.semesterId.value, 1, '失败不能清掉已选项')
    assert.deepEqual(out.notices, ['学期列表加载失败，请重试'], '失败要提示一次')
    assert.equal(out.loading.value, false, 'finally 复位在途态')
  })

  // 变异反证：把失败分支换回旧的静默置空，判据必须红。
  test(`${rel}：变异——退回静默置空必须被抓到`, async () => {
    const broken = src.replace(
      /useNotification\(\)\.error\('学期列表加载失败，请重试'\)/,
      'semesters.value = []; semesterId.value = \'\'',
    )
    assert.notEqual(broken, src, '变异锚点必须命中')
    const out = await runLoader(broken, { get: async () => { throw new Error('network down') } })
    assert.equal(out.semesters.value.length, 0, '变异后确实清空')
    assert.equal(out.notices.length, 0, '变异后无提示')
    // 判据本身要对旧行为判红
    assert.throws(() => {
      assert.equal(out.notices.length, 1, '失败要提示一次')
    }, /失败要提示一次/)
  })
}
