// =========================================================================
// schedule-history-refresh.test.js —— 历史课表刷新失败不许报「已刷新」（V11-B-05）
//
// 背景：历史记录页的「刷新」以前是 `await fetchHistoryWeeks(); notifySuccess('已刷新…')`，
// 而 fetchHistoryWeeks 的失败分支只 console.error —— 网络断了、后端 500、快照加载失败，
// 用户看到的都是「已刷新历史课表记录」，界面却还是旧的。
//
// 这里用**真 HTTP 服务 + 真 axios + 真 useScheduleHistory**跑三条：
//   ① 周列表 500 → 返回 false + 失败提示，不报成功
//   ② 周列表空 → 清空视图 + 报成功（正常的空状态不是失败）
//   ③ 周列表成功但快照 500 → 也是失败（「加载」那半截同样不许假报成功）
// =========================================================================
const test = require('node:test')
const { abs } = require('#testjs/paths')
const assert = require('node:assert/strict')
const http = require('node:http')
const path = require('node:path')
const { pathToFileURL } = require('node:url')

const FRONTEND = abs('student-frontend')
const urlOf = (rel) => pathToFileURL(path.join(FRONTEND, rel)).href
let seq = 0
const fresh = (rel) => import(urlOf(rel) + '?case=' + (++seq))

async function loadAxios() {
  return (await import(urlOf('node_modules/axios/index.js'))).default
}

function startServer(handler) {
  return new Promise((resolve) => {
    const s = http.createServer(handler)
    s.listen(0, '127.0.0.1', () => resolve(s))
  })
}

function stopServer(server) {
  return new Promise((resolve) => server.close(resolve))
}

function bindToServer(axios, server) {
  axios.defaults.baseURL = 'http://127.0.0.1:' + server.address().port
  axios.defaults.httpAgent = new http.Agent({ keepAlive: false })
}

// 造一份和 ScheduleView 里同形状的 ctx（只放历史上传链路用到的字段）
async function makeCtx() {
  const { createLatest } = await import(urlOf('src/utils/latestOnly.js'))
  const toasts = []
  const ctx = {
    historyWeeks: { value: [] },
    historyCurrentWeek: { value: '' },
    historySnapshot: { value: null },
    historyCells: { value: [] },
    historySettings: { value: {} },
    historyColHeaders: { value: [] },
    historyLoading: { value: false },
    _historyWeeksGuard: createLatest(),
    _historySnapshotGuard: createLatest(),
    notifySuccess: (message) => toasts.push({ type: 'success', message }),
    notifyError: (message) => toasts.push({ type: 'error', message }),
    getMonday: (d) => d,
  }
  const { useScheduleHistory } = await fresh('src/views/ScheduleView/ScheduleView.history.js')
  const history = useScheduleHistory(ctx, '/api')
  // 与 ScheduleView 的接线一致：方法回填到 ctx，模块间经 ctx 互相调用
  Object.assign(ctx, history)
  return { ctx, toasts }
}

const json = (res, code, body) => {
  res.writeHead(code, { 'content-type': 'application/json' })
  res.end(JSON.stringify(body))
}

test('周列表 500 → 返回 false、提示失败、不报「已刷新」', async () => {
  const server = await startServer((req, res) => json(res, 500, { error: 'boom' }))
  try {
    bindToServer(await loadAxios(), server)
    const { ctx, toasts } = await makeCtx()

    const ok = await ctx.refreshHistory()

    assert.equal(ok, false, '失败必须返回 false')
    assert.deepEqual(toasts.map((t) => t.type), ['error'], '只该有一条失败提示')
    assert.ok(!toasts.some((t) => /已刷新/.test(t.message)), '不许报「已刷新」')
    assert.equal(ctx.historyWeeks.value.length, 0, '视图保持原样')
  } finally {
    await stopServer(server)
  }
})

test('周列表为空 → 清零视图并报「已刷新」（空状态不是失败）', async () => {
  const server = await startServer((req, res) => json(res, 200, []))
  try {
    bindToServer(await loadAxios(), server)
    const { ctx, toasts } = await makeCtx()
    // 先放一份旧快照：列表空时必须被清掉，否则刷新后还显示上一周
    ctx.historyCurrentWeek.value = '2026-11-23'
    ctx.historySnapshot.value = { cells: [[{ course: '数学' }]] }
    ctx.historyCells.value = [[{ course: '数学' }]]

    const ok = await ctx.refreshHistory()

    assert.equal(ok, true)
    assert.deepEqual(toasts.map((t) => t.type), ['success'])
    assert.ok(/已刷新历史课表记录/.test(toasts[0].message))
    assert.equal(ctx.historyWeeks.value.length, 0)
    assert.equal(ctx.historyCurrentWeek.value, '', '选中周被清空')
    assert.equal(ctx.historySnapshot.value, null, '旧快照必须清掉')
    assert.deepEqual(ctx.historyCells.value, [])
  } finally {
    await stopServer(server)
  }
})

test('周列表成功但快照 500 → 仍算失败，不许报「已刷新」', async () => {
  const server = await startServer((req, res) => {
    if (req.url === '/api/schedule/history') return json(res, 200, [{ week_start: '2026-11-30' }])
    return json(res, 500, { error: 'boom' })
  })
  try {
    bindToServer(await loadAxios(), server)
    const { ctx, toasts } = await makeCtx()

    const ok = await ctx.refreshHistory()

    assert.equal(ok, false, '快照没取到就是没刷新成功')
    assert.deepEqual(toasts.map((t) => t.type), ['error'])
    assert.ok(!toasts.some((t) => /已刷新/.test(t.message)))
    assert.equal(ctx.historyWeeks.value.length, 1, '周列表本身是拿到了的')
    assert.equal(ctx.historyLoading.value, false, '失败也要收掉加载指示器')
  } finally {
    await stopServer(server)
  }
})
