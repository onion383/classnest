// =========================================================================
// seat-same-cell-order.test.js —— 同格快速编辑乱序落库（3-10 / #23）
//
// 原缺陷：onCellsUpdate 每次调用各自起 IIFE 并发 PATCH，同一格两次编辑 slow-first /
// fast-second 时后端先收新值再收旧值，最终库里是旧值；且 next 是 seats.value 引用，
// 排队期间被后续编辑改写，撤销记录也错。
// 修法：commitQueue 把每次提交串行化 + next 用快照。
//
// 判据（v11 · I-03 改造）：**真跑** —— 真 HTTP 服务记录 PATCH 到达顺序、并发度与载荷，
// 真 useSeatGrid 连发两次同格编辑，断言：
//   ① 同一时刻只有一个 PATCH 在途（队列真的串行）；
//   ② 载荷顺序是「先旧值后新值」，最终落库是后一次编辑；
//   ③ 撤销记录的 oldValue/newValue 取自各自那一拍的快照（next 退回引用就会写成后值）。
// 原来这几条是读 useSeatGrid 源码做正则匹配（commitQueue 写法 / next 是否 map）：
// 队列退回并发、next 退回 seats.value 引用而片段写法保留时，判据照绿。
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
const stopServer = (s) => new Promise((resolve) => s.close(resolve))

function bindToServer(axios, server) {
  axios.defaults.baseURL = 'http://127.0.0.1:' + server.address().port
  axios.defaults.httpAgent = new http.Agent({ keepAlive: false })
}

const CELL_SEAT = 0 // 全「座位」的 types，避免走廊把格子跳过
const emptySeats = (rows, cols) => Array.from({ length: rows }, () => new Array(cols).fill(null))
const seatTypes = (rows, cols) => Array.from({ length: rows }, () => new Array(cols).fill(CELL_SEAT))

// 一次编辑：只带一行（applyEditedRows 按 _lessonIdx 对齐，不传的行不动）
function editOneRow(rowIdx, cols, overrides) {
  const cells = Array.from({ length: cols }, () => ({ course: '' }))
  for (const [c, name] of Object.entries(overrides)) cells[Number(c)].course = name
  return [{ _lessonIdx: rowIdx, cells }]
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

test('真跑：两次同格编辑串行提交，后到值胜出（队列 + 快照）', async () => {
  const patches = []          // 按到达顺序记 PATCH 载荷
  const undoPosts = []        // 撤销登记请求（每格的 oldValue/newValue）
  let inflight = 0
  let maxInflight = 0
  let stored = null           // 服务端「库」里这一格的值
  const server = await startServer((req, res) => {
    let raw = ''
    req.on('data', (c) => { raw += c })
    req.on('end', async () => {
      const body = JSON.parse(raw || '{}')
      if (req.method !== 'PATCH') {
        // 撤销登记（recordGridCellUndo → POST /api/undo）
        undoPosts.push(body)
        res.writeHead(200, { 'content-type': 'application/json' })
        res.end(JSON.stringify({ id: 1 }))
        return
      }
      patches.push(body)
      inflight++
      maxInflight = Math.max(maxInflight, inflight)
      // 第一次故意慢：客户端没串行的话，第二次会在这 150ms 里挤进来
      await sleep(patches.length === 1 ? 150 : 10)
      stored = body.value
      inflight--
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(JSON.stringify({ ok: true, undoId: null }))
    })
  })
  try {
    bindToServer(await loadAxios(), server)
    const mod = await fresh('src/composables/useSeatGrid.js')
    const g = mod.useSeatGrid('/api/seats/master', {
      cellBase: '/api/seats/master/cell',
      undo: { key: '座位表', table: 'seat_layout' },
    })
    g.hydrate({
      rows: 6, cols: 7, mode: 'single',
      seats: emptySeats(6, 7), types: seatTypes(6, 7),
    })

    // 连发两次同格编辑，不等第一次完成（就是「快速改两下」的样子）
    const p1 = g.onCellsUpdate(editOneRow(2, 7, { 3: '张三' }))
    const p2 = g.onCellsUpdate(editOneRow(2, 7, { 3: '李四' }))
    await Promise.all([p1, p2])
    // 队列在后台跑，等两次 PATCH 与两次撤销登记都回来
    for (let i = 0; i < 100 && (patches.length < 2 || undoPosts.length < 2); i++) await sleep(20)
    await sleep(50)

    assert.equal(patches.length, 2, `应发出两次 PATCH，实际 ${patches.length}`)
    assert.equal(maxInflight, 1, '同一时刻只允许一个 PATCH 在途（并发就会乱序落库）')
    assert.deepEqual(patches.map((p) => p.value), ['张三', '李四'],
      '载荷顺序必须是先旧值后新值 —— 顺序反了库里就留下旧值')
    assert.equal(stored, '李四', '最终落库的是后一次编辑')
    // 撤销记录必须基于**各自调用时**拍下的 prev/next 快照：
    // 若 next 退回 seats.value 引用，第一次的记录会写成「李四」（后来才设的值）。
    assert.equal(undoPosts.length, 2, `应登记两条撤销记录，实际 ${undoPosts.length}`)
    assert.deepEqual(
      undoPosts.map((u) => [u.payload.oldValue, u.payload.newValue]),
      [[null, '张三'], ['张三', '李四']],
      '撤销记录的旧值/新值必须是各自那一拍的快照'
    )
  } finally {
    await stopServer(server)
  }
})

test('真跑：不同格的两处编辑也不并发（一条队列，不是按格分队列）', async () => {
  let inflight = 0
  let maxInflight = 0
  const server = await startServer((req, res) => {
    let raw = ''
    req.on('data', (c) => { raw += c })
    req.on('end', async () => {
      if (req.method !== 'PATCH') {
        res.writeHead(200, { 'content-type': 'application/json' })
        res.end(JSON.stringify({ id: 1 }))
        return
      }
      inflight++
      maxInflight = Math.max(maxInflight, inflight)
      await sleep(80)
      inflight--
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(JSON.stringify({ ok: true }))
    })
  })
  try {
    bindToServer(await loadAxios(), server)
    const mod = await fresh('src/composables/useSeatGrid.js')
    const g = mod.useSeatGrid('/api/seats/master', { cellBase: '/api/seats/master/cell' })
    g.hydrate({
      rows: 6, cols: 7, mode: 'single',
      seats: emptySeats(6, 7), types: seatTypes(6, 7),
    })

    await Promise.all([
      g.onCellsUpdate(editOneRow(0, 7, { 0: '甲' })),
      g.onCellsUpdate(editOneRow(1, 7, { 1: '乙' })),
    ])
    await sleep(300)
    assert.equal(maxInflight, 1, '不同格也必须串行：并发 PATCH 到达顺序不定，撤销记录会错位')
  } finally {
    await stopServer(server)
  }
})
