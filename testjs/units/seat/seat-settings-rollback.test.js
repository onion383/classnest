// =========================================================================
// seat-settings-rollback.test.js —— 座位设置落库失败必须回滚界面几何（V11-B-02）
//
// 背景：saveSettings 先按新行数/列数改内存里的 rows/cols/types/seats，再 PUT 整块落库。
// 落库失败时原来什么都不做 —— 界面显示「8 行 5 座」，库里还是「6 行 7 座」，
// 之后每一次读回、撤销、权重重排都按库里那套几何解释界面上的下标（座位错位）。
//
// 这里用**真 HTTP 服务 + 真 axios + 真 useSeatGrid**跑两条路径：
//   反例：PUT 500 → 返回 false、几何逐项回到调用前、用户看到失败提示
//   正例：PUT 200 → 返回 true、几何变成新的（守卫不能把成功路径也一起否掉）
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
// 每个用例一份全新的 useSeatGrid（串行保存器 / 代次守卫都是模块内状态）
const fresh = (rel) => import(urlOf(rel) + '?case=' + (++seq))

async function loadAxios() {
  return (await import(urlOf('node_modules/axios/index.js'))).default
}

// 通知是模块级共享数组，必须与 useSeatGrid 内部 import 到的是同一个实例 ——
// 所以这里**不带** cache-busting 参数
const loadNotifications = () => import(urlOf('src/composables/useNotification.js'))

function startServer(handler) {
  return new Promise((resolve) => {
    const s = http.createServer(handler)
    s.listen(0, '127.0.0.1', () => resolve(s))
  })
}

function stopServer(server) {
  return new Promise((resolve) => server.close(resolve))
}

// 见 user-scoped-race.test.js：keepAlive 的全局 agent 会让上个用例的 socket 被复用
function bindToServer(axios, server) {
  axios.defaults.baseURL = 'http://127.0.0.1:' + server.address().port
  axios.defaults.httpAgent = new http.Agent({ keepAlive: false })
}

// 造一份和「已经从库读上来」等价的内存状态（hydrate 走的是 load 的同一套落值口径）。
// types 全给「座位」，这样网格列数等于座位列数，断言不必去猜走廊列。
function seed(g, mod, { rows = 6, cols = 7, mode = 'single' } = {}) {
  const types = Array.from({ length: rows }, () => new Array(cols).fill(mod.CELL.SEAT))
  g.hydrate({ rows, cols, mode, seats: types.map((l) => l.map(() => null)), types })
}

const snapOf = (g) => ({
  rows: g.rows.value,
  cols: g.cols.value,
  mode: g.mode.value,
  seats: JSON.stringify(g.seats.value),
  types: JSON.stringify(g.types.value),
})

test('反例：PUT 失败 → 返回 false、几何回到调用前、提示用户未保存', async () => {
  const server = await startServer((req, res) => {
    res.writeHead(500, { 'content-type': 'application/json' })
    res.end(JSON.stringify({ error: 'boom' }))
  })
  try {
    const axios = await loadAxios()
    bindToServer(axios, server)
    const mod = await fresh('src/composables/useSeatGrid.js')
    const { notifications } = (await loadNotifications()).useNotification()
    notifications.splice(0)
    const g = mod.useSeatGrid('/api/seats/master')
    seed(g, mod, { mode: 'group' })
    const before = snapOf(g)

    const ok = await g.saveSettings({ rows: 8, cols: 5, mode: 'single' })

    assert.equal(ok, false, '落库失败必须返回 false，调用方才知道没生效')
    assert.deepEqual(snapOf(g), before, '失败后 rows/cols/mode/seats/types 都必须是调用前那一套')
    assert.ok(
      notifications.some((n) => n.type === 'error' && n.message === '座位保存失败，改动未保存'),
      '用户必须被明确告知改动没保存'
    )
  } finally {
    await stopServer(server)
  }
})

test('正例：PUT 成功 → 返回 true、几何换成新尺寸并整块落库（不能把成功也否掉）', async () => {
  let payload = null
  const server = await startServer((req, res) => {
    let raw = ''
    req.on('data', (c) => { raw += c })
    req.on('end', () => {
      payload = JSON.parse(raw || '{}')
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(JSON.stringify({ ok: true }))
    })
  })
  try {
    const axios = await loadAxios()
    bindToServer(axios, server)
    const mod = await fresh('src/composables/useSeatGrid.js')
    const { notifications } = (await loadNotifications()).useNotification()
    notifications.splice(0)
    const g = mod.useSeatGrid('/api/seats/master')
    seed(g, mod)

    const ok = await g.saveSettings({ rows: 8, cols: 5, mode: 'single' })

    assert.equal(ok, true)
    assert.equal(g.rows.value, 8, '内存几何必须是新行数')
    // 设置里的「座位列数」→ 网格总列数由 seatColsToGrid 换算（single 桌型每列后带走廊），
    // 所以这里比「座位列数」而不是网格列数，免得把换算规则抄进断言
    assert.equal(mod.gridColsToSeat(g.cols.value, g.types.value), 5, '内存几何必须是新座位列数')
    assert.ok(payload, '必须真的发出 PUT')
    assert.equal(payload.rows, 8, '提交的 rows 是新值')
    assert.equal(payload.cols, g.cols.value, '提交的网格列数与内存几何一致')
    assert.equal(mod.gridColsToSeat(payload.cols, payload.types), 5, '提交的座位列数是新值')
    assert.equal(payload.seats.length, 8, '提交的 seats 行数与 rows 一致')
    assert.ok(
      !notifications.some((n) => n.message === '座位保存失败，改动未保存'),
      '成功路径不该弹「未保存」'
    )
  } finally {
    await stopServer(server)
  }
})
