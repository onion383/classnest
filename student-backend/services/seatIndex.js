// =========================================================================
// seatIndex.js —— 座位指数 / 位置公平账本的服务端结算
//
// 与 student-frontend/src/utils/seatDailyAggregate.js 逐行同源（改造前的算法快照
// 在 testjs/units/seat/seat-index-backend.test.js 里对拍，改任一处都要跑它）。
//
// 前端只上传「当前这一刻」的运行时状态：types 几何、weights 矩阵、两个截止日。
// 历史快照从 domain_history 直接读，不跟着上传；学生 id→姓名从 students 表取。
// 几何重映射（历史坐标 → 逻辑座位 → 当前布局）必须在服务端复刻，否则改过走廊
// 之后指数会和界面上的座位表对不上。
// =========================================================================
const { db } = require('../db')
const slotStore = require('./slotStore')

const AISLE = 1

// —— 与 useSeatGrid.geometry.js 同口径的三件纯函数（只取本服务需要的） ——
function columnKinds(cols, types) {
  const arr = Array.isArray(types) ? types : []
  const kinds = []
  for (let c = 0; c < cols; c++) {
    let allAisle = arr.length > 0
    for (let r = 0; r < arr.length; r++) {
      if (!Array.isArray(arr[r]) || arr[r][c] !== AISLE) { allAisle = false; break }
    }
    kinds.push(allAisle ? 'aisle' : 'seat')
  }
  return kinds
}

function seatColumnIndices(cols, types) {
  const kinds = columnKinds(cols, types)
  const out = []
  for (let c = 0; c < cols; c++) if (kinds[c] === 'seat') out.push(c)
  return out
}

function rowIsAisle(types, r) {
  const line = Array.isArray(types) ? types[r] : null
  if (!Array.isArray(line) || !line.length) return false
  return line.every((v) => v === AISLE)
}

function axisMaps(rowsLen, colsLen, types) {
  const rowOrd = new Array(Math.max(0, rowsLen)).fill(-1)
  let ord = 0
  for (let r = 0; r < rowOrd.length; r += 1) {
    if (rowIsAisle(types, r)) continue
    rowOrd[r] = ord
    ord += 1
  }
  const colOrd = new Array(Math.max(0, colsLen)).fill(-1)
  seatColumnIndices(colsLen, types).forEach((c, k) => {
    if (c >= 0 && c < colOrd.length) colOrd[c] = k
  })
  return { rowOrd, colOrd }
}

function ordToGrid(ordArr) {
  const out = []
  ordArr.forEach((ord, grid) => { if (ord >= 0) out[ord] = grid })
  return out
}

function unionCutoff(a, b) {
  if (!a || !b) return ''
  return a > b ? a : b
}

function studentNames() {
  const out = {}
  for (const row of db.prepare('SELECT id, 姓名 FROM students').all()) {
    out[Number(row.id)] = String(row.姓名 == null ? '' : row.姓名)
  }
  return out
}

// 纯结算：days 已经按并集区间取好，两个上限分别截断。
function aggregate({
  days = [], weights = [], weightsRows = 0, weightsCols = 0, weightsTypes = [],
  ledgerTo = '', indexTo = '', studentName = () => '',
} = {}) {
  const ledger = {}
  const acc = {}
  const accName = {}
  if (!Array.isArray(weights) || !Array.isArray(days) || !days.length) return { ledger, acc, accName }

  const matrixRows = weights.length
  const matrixCols = weights.reduce((mx, row) => Math.max(mx, Array.isArray(row) ? row.length : 0), 0)
  const curRows = Math.max(Number(weightsRows) || 0, matrixRows)
  const curCols = Math.max(Number(weightsCols) || 0, matrixCols)
  const curMaps = axisMaps(curRows, curCols, weightsTypes || [])
  const curRowGrid = ordToGrid(curMaps.rowOrd)
  const curColGrid = ordToGrid(curMaps.colOrd)

  for (const day of days) {
    const d = (day && day.snap_date) || ''
    const forLedger = !!ledgerTo && (!d || d <= ledgerTo)
    const forIndex = !indexTo || !d || d <= indexTo
    if (!forLedger && !forIndex) continue

    const seats = (day && day.seats) || []
    const histCols = Math.max(Number(day && day.cols) || 0,
      seats.reduce((mx, row) => Math.max(mx, Array.isArray(row) ? row.length : 0), 0))
    const histMaps = axisMaps(seats.length, histCols, (day && day.types) || [])

    for (let r = 0; r < seats.length; r++) {
      const sRow = seats[r]
      if (!Array.isArray(sRow)) continue
      const rowOrd = histMaps.rowOrd[r]
      if (rowOrd < 0) continue
      const gr = curRowGrid[rowOrd]
      if (gr === undefined) continue
      const wRow = weights[gr]
      if (!Array.isArray(wRow)) continue
      for (let c = 0; c < sRow.length; c++) {
        const colOrd = c < histMaps.colOrd.length ? histMaps.colOrd[c] : -1
        if (colOrd < 0) continue
        const gc = curColGrid[colOrd]
        if (gc === undefined) continue
        const w = wRow[gc]
        if (typeof w !== 'number') continue
        const val = sRow[c]
        if (forLedger && typeof val === 'number') ledger[val] = (ledger[val] || 0) + w
        if (!forIndex) continue
        if (val === null || val === undefined || val === '') continue
        if (typeof val === 'number') {
          const name = studentName(val)
          if (!name) continue
          const key = `id:${val}`
          acc[key] = (acc[key] || 0) + w
          if (!accName[key]) accName[key] = name
          continue
        }
        const nm = String(val).trim()
        if (!nm) continue
        const key = `name:${nm}`
        acc[key] = (acc[key] || 0) + w
        accName[key] = nm
      }
    }
  }

  const nameCount = new Map()
  for (const k of Object.keys(acc)) {
    const n = accName[k]
    nameCount.set(n, (nameCount.get(n) || 0) + 1)
  }
  for (const k of Object.keys(acc)) {
    if (nameCount.get(accName[k]) <= 1) continue
    if (k.startsWith('id:')) accName[k] = `${accName[k]}（#${k.slice(3)}）`
  }
  return { ledger, acc, accName }
}

// 取并集区间快照 + 结算。前端不传历史快照，避免几 MB 数据回传。
// excludeBackfill=true 只剔除自动补存的 backfill 快照（与值日指数同口径）；
// 手动补录 manual 与没有 origin 的老快照按 real 处理，不动快照本身。
function calculate({ types = [], weights = [], rows = 0, cols = 0, ledgerTo = '', indexTo = '', excludeBackfill = false } = {}) {
  const to = unionCutoff(indexTo, ledgerTo)
  const from = slotStore.semesterRange().start || ''
  const days = slotStore.histDaily('seat', { from: from || undefined, to: to || undefined })
    .filter((rec) => !excludeBackfill || (rec.origin || 'real') !== 'backfill')
    .map((rec) => {
    const p = rec.payload || {}
    return {
      snap_date: rec.snap_date,
      rows: p.rows,
      cols: p.cols,
      seats: p.seats || [],
      types: p.types || [],
    }
  })
  const names = studentNames()
  return aggregate({
    days,
    weights,
    weightsRows: rows,
    weightsCols: cols,
    weightsTypes: types,
    ledgerTo,
    indexTo,
    studentName: (id) => names[Number(id)] || '',
  })
}

module.exports = { aggregate, calculate, unionCutoff, axisMaps, seatColumnIndices, rowIsAisle }
