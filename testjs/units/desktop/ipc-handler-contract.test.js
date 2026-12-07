// =========================================================================
// V12-38 判据定性（文本防回退守卫，非真跑）：被测对象是主进程 ipcMain.handle 的错误包装，
// 需真 Electron 渲染进程 invoke 才能验错误形态，纯 Node 单测不具备该运行时；本文件只钉
// 「每个 handler 都走统一出口」的源码形态防回退，不伪装成行为判据；错误三态语义由
// account/* 的 ok()/fail()/canceled() 行为判据覆盖。
// ipc-handler-contract.test.js —— 主进程 invoke 处理器必须有统一错误出口
//
// 为什么钉住：渲染层拿到的错误形态取决于主进程写法。没有包装时，处理器里抛出的
// 异常会变成 "Error invoking remote method ..." 这种带内部栈的串；有包装时统一是
// ok()/fail() 对象或可读 message。新增通道漏包装很难在代码评审里看出来，用探针兜住。
//
// 例外白名单只有两类（与 E01-03 / X1-04 的结论一致）：
//   1) 纯内存 getter：不碰磁盘/网络，正常路径不会抛；
//   2) 文件内已自带 try/catch（自己 return fail/ok）。
// 新增例外必须在这里登记并写理由，否则测试失败。
// =========================================================================
const test = require('node:test')
const { abs } = require('#testjs/paths')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')

const MAIN_DIR = abs('electron/main')

// 例外通道 → 理由
const ALLOW = new Map([
  ['BACKEND_FAILURE', '纯内存 getter'],
  ['BACKEND_STATUS', '纯内存 getter'],
  ['BOOT_STATUS', '纯内存 getter'],
  ['GET_MCP_LAUNCH_INFO', '纯内存 getter'],
  ['GET_DATA_DIRECTORIES', '纯内存 getter'],
  ['OPEN_EXTERNAL', 'shell.openExternal 自带 .catch'],
  ['GET_MASTER_KEY', '纯内存 getter'],
  ['SET_CONTENT_PROTECTION', '内部原生调用已 try/catch'],
  ['GET_PENDING_NOTIFICATION', '纯内存 getter'],
  ['LAUNCH_PLAN', '纯内存 getter'],
  ['GET_SETUP_WARMUP', '纯内存 getter'],
  ['PERF_RESTART_FRONTEND', '纯内存/窗口调用，异常可忽略'],
  ['PERF_RESTART_WIDGET', '内部重建已 try/catch'],
  ['PERF_RELAUNCH_APP', 'app.relaunch/quit 无异步失败面'],
  ['PERF_STARTUP', '纯内存 getter'],
  ['GET_APP_VERSION', '纯内存 getter'],
  ['GET_USB_AUTO_OPEN', '纯内存 getter'],
  ['GET_DESKTOP_LAYER_STATE', '纯内存 getter'],
  ['GET_SESSION_WIDGET_VISIBLE', '纯内存 getter'],
  ['SECURE_HANDSHAKE', '内部 try/catch 后 return fail'],
  ['PERF_DISK_USAGE', '内部 try/catch 后 return fail'],
  ['PERF_LOGS_CLEAR', '内部逐文件 try/catch，整体再兜一层'],
  ['PERF_CACHE_CLEAR', '内部逐目录 try/catch，整体再兜一层'],
])

test('所有 IPC.handle 处理器要么走 safe/safeReject，要么在例外白名单里', () => {
  const bare = []
  let total = 0
  for (const file of fs.readdirSync(MAIN_DIR)) {
    if (!file.endsWith('.js')) continue
    const src = fs.readFileSync(path.join(MAIN_DIR, file), 'utf8')
    const re = /IPC\.handle\(\s*CH\.([A-Z0-9_]+)\s*,\s*([^\n]*)/g
    let m
    while ((m = re.exec(src))) {
      total += 1
      const [, channel, handler] = m
      if (/contract\.safe|safeReject|\bsafe\(/.test(handler)) continue
      if (ALLOW.has(channel)) continue
      bare.push(`${file}:${channel}`)
    }
  }
  assert.ok(total >= 40, `只扫到 ${total} 个处理器，扫描规则可能失效`)
  assert.deepEqual(bare, [], `以下处理器没有统一错误出口：\n${bare.join('\n')}`)
})

test('例外白名单没有过期项（避免删了通道还留着豁免）', () => {
  const seen = new Set()
  for (const file of fs.readdirSync(MAIN_DIR)) {
    if (!file.endsWith('.js')) continue
    const src = fs.readFileSync(path.join(MAIN_DIR, file), 'utf8')
    for (const m of src.matchAll(/IPC\.handle\(\s*CH\.([A-Z0-9_]+)/g)) seen.add(m[1])
  }
  const stale = [...ALLOW.keys()].filter((k) => !seen.has(k))
  assert.deepEqual(stale, [], `白名单里的通道已不存在：${stale.join(', ')}`)
})

// ---------------------------------------------------------------------------
// 例外白名单「自证」：ALLOW 里的理由以前只是一句注释承诺 ——
// 谁把 handler 里那段 try/catch 删了，豁免照样生效，守卫静默放行（C-039 / C-059 的
// 原症状就是「一部分 handler 没统一出口」）。这里按理由去核代码：
//   · 理由含 try/catch 或 .catch → handler 体内必须真的有 try 或 .catch(
//   · 理由含「纯内存」→ handler 体内不许出现 await / fsp.（那已经不是纯内存了）
// 这样「例外」不是永久免检，而是可被代码推翻的断言。
// ---------------------------------------------------------------------------
function handlerBodies(src) {
  const out = new Map()
  for (const m of src.matchAll(/IPC\.handle\(\s*CH\.([A-Z0-9_]+)\s*,/g)) {
    const start = m.index + m[0].length
    let depth = 0
    let quote = null
    let i = start
    for (; i < src.length; i += 1) {
      const c = src[i]
      if (quote) {
        if (c === '\\') { i += 1; continue }
        if (c === quote) quote = null
        continue
      }
      if (c === '"' || c === "'" || c === '`') { quote = c; continue }
      if (c === '(') depth += 1
      else if (c === ')') {
        if (depth === 0) break
        depth -= 1
      }
    }
    out.set(m[1], src.slice(start, i))
  }
  return out
}

test('例外白名单的「内部已兜住」必须与代码一致（不是注释承诺）', () => {
  const bodies = new Map()
  for (const file of fs.readdirSync(MAIN_DIR)) {
    if (!file.endsWith('.js')) continue
    for (const [k, v] of handlerBodies(fs.readFileSync(path.join(MAIN_DIR, file), 'utf8'))) {
      bodies.set(k, v)
    }
  }
  const broken = []
  for (const [channel, reason] of ALLOW) {
    const body = bodies.get(channel)
    if (body == null) { broken.push(`${channel}：找不到 handler 体`); continue }
    if (/try\/catch|\.catch/.test(reason)) {
      if (!/\btry\s*\{/.test(body) && !/\.catch\(/.test(body)) {
        broken.push(`${channel}：白名单说「${reason}」，但 handler 里既没有 try 也没有 .catch —— 豁免应撤销`)
      }
    }
    if (/纯内存/.test(reason)) {
      if (/\bawait\b|\bfsp\.|\bfetch\(/.test(body)) {
        broken.push(`${channel}：白名单说「${reason}」，但 handler 里有异步/磁盘调用 —— 已经不是纯内存`)
      }
    }
  }
  assert.deepEqual(broken, [], broken.join('\n'))
})

test('V9-F06-02：数据目录初始化失败要弹可读错误框，不再只写日志', () => {
  const src = fs.readFileSync(path.join(MAIN_DIR, 'main.js'), 'utf8')
  const at = src.indexOf('ensureDataDirs()')
  assert.ok(at >= 0, '找不到数据目录初始化 catch')
  const block = src.slice(at, at + 700)
  // @pin electron/main/main.js#ensureDataDirs
  assert.match(block, /dialog\.showErrorBox\('数据目录初始化失败'/, '启动早期没有窗口，必须弹原生框')
  assert.match(block, /原因：\$\{err\?\.message \|\| err\}/, '错误框要带可读原因')
  // @pin electron/main/main.js#showErrorBox
  assert.match(src, /dialog \} = require\('electron'\)/, 'main.js 需引入 dialog')
})

test('V9-F01-02：班干部导入回包过代次守卫，切页后旧回包不写状态', () => {
  const src = fs.readFileSync(abs('student-frontend/src/components/CadreManage.vue'), 'utf8')
  const at = src.indexOf('async function onImportData(')
  const fn = src.slice(at, at + 1400)
  // @pin student-frontend/src/components/CadreManage.vue#treeSeq
  assert.match(fn, /const my = treeSeq\.begin\(\)/, '导入请求要占一个代次')
  assert.match(fn, /if \(!treeSeq\.isCurrent\(my\)\) return/, '成功回包与失败回包都要过守卫')
  assert.equal((fn.match(/if \(!treeSeq\.isCurrent\(my\)\) return/g) || []).length, 2,
    '成功与 catch 两处都要挡，只挡一处仍会写状态')
})
