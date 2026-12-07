// V12-38 判据定性（文本防回退守卫，非真跑）：被测对象是渲染层/主进程的 IPC 载荷形态，
// 依赖 Electron 的 ipcRenderer/ipcMain 运行时，纯 Node 单测无法真发大对象；本文件用 AST
// 切片钉住「二进制直传、无 base64 中转」的源码形态防回退，不伪装成行为判据。
// =========================================================================
// ipc-binary-payload.test.js —— IPC 大对象载荷（v8 · P3-07 / N2-07）
//
// 事故面：
//   ① 背景图大于 2MB 时前端 FileReader 读成 base64 再 invoke —— 字符串凭空放大 4/3，
//      主进程还要再解码出一份等量 Buffer，峰值内存 ≈ 原件 × 3。
//   ② 业务 ZIP 整包经 SAVE_FILE 进 IPC，50MB 以上直接被拒，且整包要过两次拷贝。
// 判据：
//   ① 背景图走 ArrayBuffer（二进制），main 只接受 ArrayBuffer/TypedArray，且不再出现 base64；
//   ② 业务 ZIP 走磁盘中转：后端落临时目录 → 主进程只搬文件，且只允许搬该目录内的 .zip。
// =========================================================================
const test = require('node:test')
const { abs } = require('#testjs/paths')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')

const { ROOT } = require('#testjs/units/_db-express-fixture.cjs')
const { analyze, walk } = require('#testjs/source-scan')

/** 找到 IPC.handle(CH.<name>, handler) 的 handler 实参范围。 */
function handlerRange(srcAst, src, channelName) {
  let found = null
  walk(srcAst, (node) => {
    if (found) return
    if (node.type !== 'CallExpression') return
    const callee = node.callee
    if (callee.type !== 'MemberExpression' || callee.property.name !== 'handle') return
    const first = node.arguments[0]
    const handler = node.arguments[node.arguments.length - 1]
    if (!first || !handler || first.start == null) return
    if (src.slice(first.start, first.end).includes(channelName)) {
      found = { start: handler.start, end: handler.end }
    }
  })
  return found
}

test('背景图：大于 2MB 走 ArrayBuffer，主进程拒收非二进制', () => {
  const front = fs.readFileSync(path.join(
    ROOT, 'student-frontend/src/views/SettingsView/SettingsView.appearance.js'), 'utf8')
  assert.ok(front.includes('buffer: await file.arrayBuffer()'), '大图必须直接传 ArrayBuffer')
  assert.ok(!front.includes('base64Data'), '大图分支不能再出现 base64 中转')

  const main = fs.readFileSync(abs('electron/main/main.dialogs.js'), 'utf8')
  const range = handlerRange(analyze(main).ast, main, 'SAVE_BACKGROUND_IMAGE')
  assert.ok(range, '找不到 SAVE_BACKGROUND_IMAGE 处理器')
  const body = main.slice(range.start, range.end)
  assert.match(body, /buffer instanceof ArrayBuffer/, '必须以 ArrayBuffer 为入参')
  assert.ok(!body.includes('base64'), '处理器里不能再解 base64')
})

test('业务 ZIP：磁盘中转 + 只允许搬导出临时目录内的 .zip', () => {
  const backend = fs.readFileSync(abs('student-backend/routes/dataExport.js'), 'utf8')
  assert.ok(backend.includes("'/zip-to-file'"), '后端必须提供磁盘中转端点')
  // 目录常量已抽到共享模块（V9-E01-01 启动清扫复用），两边 require 同一常量比字面量同名更强
  assert.match(backend, /require\(['"]\.\.\/services\/exportCleanup['"]\)/, '后端要用共享导出目录常量')
  assert.match(backend, /EXPORT_TMP_DIR/, '后端要用共享常量命名临时目录')

  const saveFile = fs.readFileSync(abs('student-frontend/src/utils/saveFile.js'), 'utf8')
  assert.ok(saveFile.includes('/api/data/zip-to-file'), '前端必须调用中转端点')
  assert.ok(saveFile.includes('SAVE_FILE_FROM_PATH'), '前端必须用搬文件通道而不是 SAVE_FILE')

  const main = fs.readFileSync(abs('electron/main/main.dialogs.js'), 'utf8')
  const range = handlerRange(analyze(main).ast, main, 'SAVE_FILE_FROM_PATH')
  assert.ok(range, '找不到 SAVE_FILE_FROM_PATH 处理器')
  const body = main.slice(range.start, range.end)
  assert.match(main, /classnest-export/, '主进程临时目录名仍须是 classnest-export')
  assert.match(body, /path\.resolve\(EXPORT_TMP_DIR\)/, '必须用同一临时目录做白名单')
  assert.match(body, /startsWith\(tmpRoot \+ path\.sep\)/, '必须限制源路径在临时目录内')
  assert.match(body, /!== '\.zip'/, '只允许搬 zip')
  assert.ok(!body.includes('MAX_WRITE_BYTES'), '磁盘中转不应再受 50MB IPC 上限')
})

test('V9-E01-03：跨盘复制失败不留半截 zip——排他创建 + 失败删目标', () => {
  const main = fs.readFileSync(abs('electron/main/main.dialogs.js'), 'utf8')
  const range = handlerRange(analyze(main).ast, main, 'SAVE_FILE_FROM_PATH')
  const body = main.slice(range.start, range.end)
  // 流式复制必须排他创建（不覆盖用户既有文件），且失败分支要删掉本次新建的目标
  // @pin electron/main/main.dialogs.js#SAVE_FILE_FROM_PATH
  assert.match(body, /createWriteStream\(target, \{ flags: 'wx' \}\)/, '目标必须排他创建')
  const catchAt = body.indexOf('} catch (copyErr) {')
  assert.ok(catchAt > 0, '流式复制必须有独立失败分支')
  const failBranch = body.slice(catchAt, body.indexOf('throw copyErr', catchAt))
  // @pin electron/main/main.dialogs.js#SAVE_FILE_FROM_PATH
  assert.match(failBranch, /fsp\.unlink\(target\)/, '失败要删掉半截目标')

  // 变异反证：去掉删除半截目标的分支后，判据必须红
  const broken = body.replace(/try \{ await fsp\.unlink\(target\) \}[^\n]*\n\s*throw copyErr/, 'throw copyErr')
  assert.notEqual(broken, body, '变异锚点必须命中失败清理')
  const brokenFail = broken.slice(broken.indexOf('} catch (copyErr) {'), broken.indexOf('throw copyErr', broken.indexOf('} catch (copyErr) {')))
  assert.doesNotMatch(brokenFail, /fsp\.unlink\(target\)/, '变异后不再清理，判据要能抓到')
})

test('V9-E01-01：导出孤儿清扫已接入后端导出前与主进程首屏可见后清理', () => {
  const { read } = require('#testjs/paths')
  const exp = read('student-backend/routes/dataExport.js')
  const backend = read('electron/main/main.backend.js')
  // @pin student-backend/services/exportCleanup.js#sweepExportTmp
  assert.match(exp, /require\(['"]\.\.\/services\/exportCleanup['"]\)/, '后端要引用共享清扫')
  assert.match(exp, /sweepExportTmp\(\)/, '导出前仍要调用')
  // @pin electron/main/main.backend.js#sweepExportTmp
  assert.match(backend, /require\(['"]\.\.\/\.\.\/student-backend\/services\/exportCleanup['"]\)/, '主进程要引用（electron/main/ 到仓库根须上跳两级）')
  assert.match(backend, /sweepExportTmp\(\)/, '首屏可见后的延迟清理仍要调用')
})
