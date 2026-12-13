// =========================================================================
// save-outcome.test.js —— save-file 三态判定（V5-002）正反用例
//
// 报告 V5-002 的根因：判定逻辑散落在多个消费点，AiChart 只判 `result.canceled`，
// 主进程写盘失败（outcome='fail', canceled=false）被当成「已保存」。
// 本用例锁两件事：
//   1) 判函数本身：正常 / 取消 / 失败 / 旧形状 / 脏输入 都必须判对；
//   2) 消费点必须复用判函数，不允许再手写「只判 canceled」的副本。
// =========================================================================

const test = require('node:test')
const { abs } = require('#testjs/paths')
const assert = require('node:assert')
const fs = require('node:fs')
const { pathToFileURL } = require('node:url')

const CLASSIFY_SRC = abs('student-frontend/src/utils/saveResult.js')

let seq = 0
async function loadClassify() {
  // 纯函数模块零依赖，可直接在 Node 里跑；用自增序号保证每个用例独立实例
  seq += 1
  const mod = await import(pathToFileURL(CLASSIFY_SRC).href + '?case=' + seq)
  return mod.classifySaveResult
}

test('新契约三态：正常 / 取消 / 失败 各判各的', async () => {
  const classify = await loadClassify()
  assert.strictEqual(classify({ outcome: 'ok', success: true, filePath: '/x.png' }), 'ok')
  assert.strictEqual(classify({ outcome: 'canceled', success: false, canceled: true, error: null }), 'canceled')
  // 关键反例：写盘失败曾被当成取消/成功
  assert.strictEqual(classify({ outcome: 'fail', success: false, canceled: false, error: '磁盘已满' }), 'fail')
})

test('旧形状兼容：canceled / success:false / 只有 filePath', async () => {
  const classify = await loadClassify()
  assert.strictEqual(classify({ canceled: true }), 'canceled')
  assert.strictEqual(classify({ success: false, error: '写入失败' }), 'fail')
  assert.strictEqual(classify({ filePath: '/x.png' }), 'ok')
})

test('脏输入一律按失败：不能静默放行', async () => {
  const classify = await loadClassify()
  for (const bad of [null, undefined, 0, '', 'canceled', [], true]) {
    assert.strictEqual(classify(bad), 'fail', `脏输入 ${String(bad)} 应判 fail`)
  }
})

// 引导页恢复备份的「保存恢复密钥」卡死（2026-12-13）：save-file 写死 getMainWindow()，
// 而恢复成功前主窗口还没创建 → handler 直接返回 fail('主窗口不可用')，保存对话框根本弹不出来，
// RecoveryKeyDialog 的 downloaded 永远是 false，用户被反复挡在「请先保存到本地」。
// 修法与 select-folder 同款：父窗口取调用方（dialogParent(event)），没有主窗口也能弹。
const DIALOGS = abs('electron/main/main.dialogs.js')
function saveFileHandlerBlock(src, channel) {
  const re = new RegExp(`IPC\\.handle\\(CH\\.${channel}[\\s\\S]*?\\n  \\}\\)\\)`)
  const m = src.match(re)
  assert.ok(m, `找不到 ${channel} 的 handler 块`)
  return m[0]
}

test('save-file / save-file-from-path 父窗口取调用方，不写死主窗口', () => {
  const src = fs.readFileSync(DIALOGS, 'utf8')
  // 共用的 dialogParent(event)：sender 优先、主窗口兜底
  // @pin electron/main/main.dialogs.js#dialogParent
  assert.match(src, /function dialogParent\(event\)/, '缺少共用的父窗口解析函数')
  // @pin electron/main/main.dialogs.js#dialogParent
  assert.match(src, /BrowserWindow\.fromWebContents\(event\.sender\)/, 'dialogParent 必须从 sender 取窗口')

  for (const ch of ['SAVE_FILE', 'SAVE_FILE_FROM_PATH']) {
    const block = saveFileHandlerBlock(src, ch)
    assert.match(block, /dialogParent\(event\)/, `${ch} 必须用调用方窗口作父窗口`)
    assert.doesNotMatch(block, /主窗口不可用/, `${ch} 不许再因主窗口缺失提前失败`)
    assert.doesNotMatch(block, /showSaveDialog\(mainWindow/, `${ch} 不许写死主窗口作对话框父窗口`)
  }
})

test('[变异反证] save-file 退回写死主窗口后 guard 必须红', () => {
  const norm = fs.readFileSync(DIALOGS, 'utf8')
  // 模拟回归：把 save-file handler 里的父窗口换回写死的主窗口 + 提前失败
  const broken = norm.replace(
    /IPC\.handle\(CH\.SAVE_FILE,[\s\S]*?const parent = dialogParent\(event\)/,
    (m) => m.replace('const parent = dialogParent(event)', "const mainWindow = getMainWindow()\n    if (!mainWindow || mainWindow.isDestroyed()) return contract.fail('主窗口不可用')\n    const parent = mainWindow")
  )
  assert.notEqual(broken, norm, '变异没匹配到 save-file 的父窗口行')
  const block = saveFileHandlerBlock(broken, 'SAVE_FILE')
  assert.throws(
    () => assert.doesNotMatch(block, /主窗口不可用/),
    undefined,
    '退回写死主窗口后判据仍绿 = 假绿'
  )
})

test('消费点复用统一判定，不允许只判 canceled', async () => {
  const aiChart = fs.readFileSync(abs('student-frontend/src/components/AiChart.vue'), 'utf8')
  assert.ok(/classifySaveResult/.test(aiChart), 'AiChart 必须复用统一判定')
  assert.ok(!/result\.canceled/.test(aiChart), 'AiChart 不允许再只判 result.canceled')

  const recovery = fs.readFileSync(abs('student-frontend/src/components/dialogs/RecoveryKeyDialog.vue'), 'utf8')
  assert.ok(/classifySaveResult/.test(recovery), 'RecoveryKeyDialog 必须复用统一判定')
  assert.ok(!/res\.canceled/.test(recovery), 'RecoveryKeyDialog 不允许再只判 res.canceled')

  const saveFile = fs.readFileSync(abs('student-frontend/src/utils/saveFile.js'), 'utf8')
  assert.ok(/classifySaveResult/.test(saveFile), 'saveFile 必须复用统一判定')
})
