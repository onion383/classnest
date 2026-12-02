// =========================================================================
// lifecycle-cleanup.test.js —— v8 审查 B-2（RC-LIFECYCLE）资源/会话/监听器生命周期
//
// 覆盖：
//   E01-06 主密钥备份轮转、K01-18 连接硬顶摘除即 close、K05-04 撤销记录 TTL（行为在
//   undo-retention）、P2-02 信道会话硬顶、P2-03 扫描计数 TTL、P2-04 取消条目宽限回收、
//   X3-15 登出销毁信道会话、F01-08 CadreManage 代次、F02-05 手写弹窗 Esc、
//   F02-12 关窗后泵停止、F04-04 waitScan 可 settle、F04-09 轮询资源随账号释放、
//   F06-04 拖拽卸载回收、F06-09 懒加载重试/rAF 回收、T02/T03 测试资产不落仓库。
// 变异反证：去掉任一清理点，对应断言即红。
// =========================================================================
const test = require('node:test')
const { read, abs } = require('#testjs/paths')
const fs = require('node:fs')
const path = require('node:path')
const assert = require('node:assert/strict')


test('E01-06：主密钥备份保留最近 N 份，两条备份路径都轮转', () => {
  const src = read('electron/main/main.config.js')
  assert.match(src, /const KEY_BACKUP_KEEP = 5/)
  // @pin electron/main/main.config.js#pruneKeyBackups
  assert.match(src, /function pruneKeyBackups\(keyFile\)/)
  const calls = src.match(/^\s+pruneKeyBackups\(keyFile\)/gm) || []
  assert.ok(calls.length >= 2, `重加密与解密失败两条路径都要轮转，实际 ${calls.length} 处`)
})

test('K01-18：连接硬顶摘除当前连接时先 close', () => {
  const src = read('student-backend/dbManager/dbManager.base.js')
  const i = src.indexOf('if (connCache.size > CONN_CACHE_HARD_MAX)')
  assert.ok(i > 0, '找不到硬顶分支')
  const end = src.indexOf("throw new Error('同时打开的数据库连接过多", i)
  assert.ok(end > i, '硬顶分支结构变了')
  const seg = src.slice(i, end)
  assert.match(seg, /connCache\.delete\(slug\)/)
  assert.match(seg, /conn\.close\(\)/, '摘除不 close 会把句柄留在悬空态')
})

test('P2-02 / X3-15：信道会话有条数硬顶，登出后销毁当前信道', () => {
  const sc = read('student-backend/services/secureChannel.js')
  assert.match(sc, /const SESSION_MAX = 2000/)
  assert.match(sc, /while \(sessions\.size > SESSION_MAX\)/)
  const auth = read('student-backend/routes/auth.js')
  assert.match(auth, /secureChannel\.destroySession\(channelSid\)/, '登出后不能只解绑、不销毁')
})

test('P2-03 / P2-04：扫描计数与取消条目都有回收路径', () => {
  const scan = read('student-backend/albumScan.js')
  assert.match(scan, /PERSIST_COUNTER_TTL_MS/)
  assert.match(scan, /for \(const \[k, v\] of persistCounters\)/)
  const worker = read('student-backend/scanWorker.js')
  assert.match(worker, /CANCEL_LINGER_MS/)
  assert.match(worker, /if \(active\.get\(key\) === t && t\.cancelled\) active\.delete\(key\)/)
})

test('F01-08：CadreManage 两条加载都有代次守卫，学生列表失败不再静默', () => {
  const src = read('student-frontend/src/components/CadreManage.vue')
  assert.match(src, /const treeSeq = createLatest\(\)/)
  assert.match(src, /const studentsSeq = createLatest\(\)/)
  assert.match(src, /if \(!treeSeq\.isCurrent\(my\)\) return false/)
  assert.match(src, /if \(!studentsSeq\.isCurrent\(my\)\) return/)
  assert.match(src, /学生列表加载失败/, '失败不能与「名册为空」共用空态')
})

test('F02-05：六个弹窗都走 DialogShell 的 Esc 关闭（dialogStack 判最上层）', () => {
  const files = [
    'student-frontend/src/components/data-manage/DataManageDialog.vue',
    'student-frontend/src/components/data-manage/ExportChatDialog.vue',
    'student-frontend/src/components/data-manage/ExportMarkdownDialog.vue',
    'student-frontend/src/components/data-manage/MarkdownEditDialog.vue',
    'student-frontend/src/components/dialogs/ProvisionalStudentsDialog.vue',
    'student-frontend/src/components/dialogs/ReceiptDialog.vue',
  ]
  for (const f of files) {
    const src = read(f)
    // 手写遮罩已全量迁到 DialogShell（useDialogEscape 死代码已删）；
    // @overlay 让 Esc 与点遮罩同义，由 dialogStack 判最上层。
    const viaShell = /<DialogShell[^>]*@overlay=/.test(src)
    assert.ok(viaShell, `${f} 未接 Esc`)
    // @pin student-frontend/src/components/base/DialogShell.vue#overlayEl
    assert.ok(!/useDialogEscape/.test(src), `${f} 不应再引用已删的 useDialogEscape`)
  }
})

test('F02-12：AlbumTaskDialog 卸载后泵不再提交/回写', () => {
  const src = read('student-frontend/src/components/dialogs/AlbumTaskDialog.vue')
  assert.match(src, /let disposed = false/)
  assert.match(src, /while \(queue\.value\.length && !disposed\)/)
  // @pin student-frontend/src/components/dialogs/AlbumTaskDialog.vue#fetchTasks
  assert.match(src, /if \(!disposed\) fetchTasks\(\)/)
  assert.match(src, /onBeforeUnmount\(\(\) => \{\s*disposed = true/)
})

// V11-H-13：真跑 waitScan/stopAll，验证卸载时在途 Promise 真 settle、定时器真摘
async function loadScanComposable() {
  const fs = require('node:fs')
  const src = fs.readFileSync(abs('student-frontend/src/composables/useAlbumScan.js'), 'utf8')
  const stripped = src.replace(/^import .*$/gm, '')
    .replace(/^const authHeaders = .*$/m, '')
    .replace(/^const POLL_INTERVAL = .*$/m, '')
  const timers = new Set()
  let cleared = 0
  const mod = 'data:text/javascript;base64,' + Buffer.from(`
const axios = { get: async () => ({ data: { scanning: true } }) };
const authHeaders = () => ({});
const POLL_INTERVAL = 100;
const setInterval = (fn) => { const id = { fn }; globalThis.__timers.add(id); return id };
const clearInterval = (id) => { globalThis.__cleared++; globalThis.__timers.delete(id) };
` + stripped).toString('base64')
  globalThis.__timers = timers
  globalThis.__cleared = 0
  const { useAlbumScan } = await import(mod)
  return { useAlbumScan, timers, cleared: () => globalThis.__cleared }
}

test('V11-H-13 真跑：stopAll 让在途 waitScan settle 并摘掉全部定时器', async () => {
  const { useAlbumScan, timers, cleared } = await loadScanComposable()
  const scan = useAlbumScan()
  let settled = false
  const p = scan.waitScan(1).then(() => { settled = true })
  await Promise.resolve()
  assert.equal(timers.size, 1, 'waitScan 起了一个轮询定时器')
  assert.equal(settled, false)

  scan.stopAll()
  await p
  assert.equal(settled, true, '卸载后 await waitScan 必须继续，不能永久悬挂')
  assert.equal(timers.size, 0, '定时器必须摘掉')
  assert.ok(cleared() >= 1, '定时器必须被 clearInterval 摘掉（done 与 stopAll 可能各清一次）')

  // 变异：stopAll 不 settle pendingDones，真跑必须红
  const fs = require('node:fs')
  const src = fs.readFileSync(abs('student-frontend/src/composables/useAlbumScan.js'), 'utf8')
  const broken = src.replace('for (const done of Array.from(pendingDones)) done()', '')
  assert.notEqual(broken, src, '变异锚点没命中')
  const badMod = 'data:text/javascript;base64,' + Buffer.from(`
const axios = { get: async () => ({ data: { scanning: true } }) };
const authHeaders = () => ({});
const POLL_INTERVAL = 100;
const setInterval = (fn) => { const id = {}; globalThis.__timers.add(id); return id };
const clearInterval = (id) => { globalThis.__cleared++; globalThis.__timers.delete(id) };
` + broken.replace(/^import .*$/gm, '').replace(/^const authHeaders = .*$/m, '').replace(/^const POLL_INTERVAL = .*$/m, '')).toString('base64')
  globalThis.__timers = new Set()
  const { useAlbumScan: badUse } = await import(badMod)
  const badScan = badUse()
  let badSettled = false
  const badP = badScan.waitScan(1).then(() => { badSettled = true })
  await Promise.resolve()
  badScan.stopAll()
  await Promise.race([badP, new Promise((r) => setTimeout(r, 20))])
  assert.equal(badSettled, false, '摘掉 settle 后 await 永久悬挂 → 原判据确实在防这件事')
})

test('F04-04 / F04-09：轮询 Promise 可 settle，账号级资源随登出释放', () => {
  const scan = read('student-frontend/src/composables/useAlbumScan.js')
  assert.match(scan, /const pendingDones = new Set\(\)/)
  assert.match(scan, /for \(const done of Array\.from\(pendingDones\)\) done\(\)/)
  for (const f of ['student-frontend/src/composables/useTodoCenter.js', 'student-frontend/src/composables/useOverdueLeaveBadge.js']) {
    const src = read(f)
    assert.match(src, /if \(disposables\) \{ disposables\.dispose\(\); disposables = null \}/, `${f} 未释放定时器/监听`)
  }
})

test('F06-04 / F06-09：拖拽与懒加载定时器在卸载时回收', () => {
  const group = read('student-frontend/src/views/GroupManageView.vue')
  assert.match(group, /function disposeMemberDrag\(\)/)
  assert.match(group, /onBeforeUnmount\(disposeMemberDrag\)/)
  assert.match(group, /d\.ghost\.remove\(\)/)
  const ai = read('student-frontend/src/views/AiAssistant.vue')
  assert.match(ai, /const _lazyTimers = new Set\(\)/)
  assert.match(ai, /for \(const t of _lazyTimers\) clearTimeout\(t\)/)
  assert.match(ai, /cancelAnimationFrame\(_scrollRaf\)/)
})

test('T02/T03：测试资产的临时产物不落仓库、失败路径有清理', () => {
  assert.match(read('testjs/probe/_sample-big.cjs'), /os\.tmpdir\(\), 'classnest-probe'/)
  assert.match(read('testjs/tools/vapor-bench.mjs'), /OUT_DIR = path\.join\(os\.tmpdir\(\), 'classnest-probe'\)/)
  assert.match(read('testjs/smoke/pdf-subset-verify.mjs'), /os\.tmpdir\(\), 'classnest-smoke'/)
  assert.match(read('testjs/smoke/pptx-guard-test.cjs'), /process\.on\('exit', \(\) => \{ try \{ fs\.rmSync\(TMP/)
  assert.match(read('testjs/tools/mutate-sweep.cjs'), /for \(const sig of \['SIGINT', 'SIGTERM'\]\)/)
  assert.match(read('testjs/smoke/album-scan-two-phase-test.cjs'), /失败路径也要回收隔离数据目录/)
})
