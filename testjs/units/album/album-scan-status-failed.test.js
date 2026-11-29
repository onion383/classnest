// =========================================================================
// album-scan-status-failed.test.js —— 扫描状态要报「有多少张读不出来」（D-029）
//
// 背景：扫描循环里那句 `catch (_) {}` 会把 stat / 读 EXIF / 写库失败一起吞掉。
// 文件既没进索引、也没有任何提示，用户只会看到「照片少了」。
// 扫描侧已改成计数并随进度回报（albumScan.test.js 里真跑校验），
// 这里校验**接口层**：计数确实一路穿到 GET /api/album/:id/status 与 /tasks。
// 否则扫描记了数、界面上还是看不见，等于没修。
// =========================================================================
const test = require('node:test')
const assert = require('node:assert/strict')
const { abs } = require('#testjs/paths')
const { createBackendDb, backendRequire } = require('#testjs/units/_db-express-fixture.cjs')

const fx = createBackendDb({ label: 'album-scan-status-failed' })
const scanWorker = backendRequire(abs('student-backend/scanWorker.js'))

// 把「在跑任务」直接塞进去：这里验的是接口怎么把这个字段带出去，
// 不是 scanWorker 怎么维护 active（那部分有自己的用例）。
const FAKE_TASK = {
  albumId: 1,
  slug: 'testslug',
  token: 7,
  mode: 'full',
  phase: 'index',
  scanned: 12,
  total: 20,
  paused: false,
  cancelled: false,
  failed: 3,
  failedSamples: [{ name: 'a.jpg', reason: 'EBUSY' }],
  startedAt: '2026-11-29T00:00:00.000Z',
}
const realGetActive = scanWorker.getActive
const realListActive = scanWorker.listActive
scanWorker.getActive = () => ({ ...FAKE_TASK })
scanWorker.listActive = () => [{ ...FAKE_TASK }]

let base
test.before(async () => {
  base = await fx.mount('/api/album', 'student-backend/routes/album.js')
})
test.after(() => {
  scanWorker.getActive = realGetActive
  scanWorker.listActive = realListActive
  fx.close()
})

test('/status 必须带 failed（读不出来的张数）', async () => {
  const r = await fetch(`${base}/1/status`)
  assert.equal(r.status, 200)
  const j = await r.json()
  assert.equal(j.scanning, true)
  assert.equal(j.failed, 3,
    '接口没带 failed —— 扫描侧计数了但界面拿不到，用户仍然不知道少了哪几张（D-029 原症状）')
  // 顺带确认既有字段没被这次改动碰坏
  assert.equal(j.scanned, 12)
  assert.equal(j.total, 20)
  assert.equal(j.phase, 'index')
})

test('/tasks 列表同样要带 failed', async () => {
  const j = await (await fetch(`${base}/tasks`)).json()
  assert.equal(j.data.length, 1)
  assert.equal(j.data[0].failed, 3, '任务管理里也要能看到「3 张读不出来」')
})

test('没有失败时是 0 而不是 undefined（前端直接显示不会出现 NaN/空白）', async () => {
  scanWorker.getActive = () => ({ ...FAKE_TASK, failed: undefined })
  const j = await (await fetch(`${base}/1/status`)).json()
  assert.equal(j.failed, 0)
  scanWorker.getActive = () => ({ ...FAKE_TASK })
})
