// =========================================================================
// main.write-probe.js —— 数据目录「可写」预检留下的残留清扫
//
// 背景：启动前要在数据目录写一个探针文件再删，用来证明「目录不只是存在、而且真能写」
// （只读目录、断开的网盘、权限受限都可能 mkdir 成功但写失败）。探针名是
// `.write-probe-<pid>`，正常路径写完立刻删掉。
//
// 但强杀 / 断电 / 蓝屏时进程走不到删除那一步，就会在数据目录留下 0 字节文件，
// 之后没有任何入口会清它（V9-E01-02）。于是启动时按命名规则扫一遍。
//
// 为什么单独成模块而不是留在 main.backend.js：那段逻辑只依赖 fs/path，
// 抽出来才能在单测里真跑（main.backend.js 顶层 require('electron')，单测加载不了）。
// =========================================================================
const fs = require('fs')
const path = require('path')

// 只认 `.write-probe-<纯数字 pid>`。pid 段必须全是数字 ——
// 放宽成 `.write-probe-` 前缀会把用户自己碰巧同前缀的文件当残留删掉。
const WRITE_PROBE_RE = /^\.write-probe-\d+$/

/**
 * 删掉数据目录里历史遗留的写探针空文件。
 * 删除失败不抛：这次启动还要靠后面的写探针去判定目录是否可写，
 * 不能因为「清不掉一个旧残留」就把启动挡住。
 * @param {string} dataDir 数据根目录
 * @returns {number} 实际删掉的条数（供单测与诊断使用）
 */
function sweepStaleWriteProbes(dataDir) {
  let names = []
  try {
    names = fs.readdirSync(dataDir)
  } catch (_) {
    return 0 // 目录读不了就让调用方的写探针去报「数据目录不可写」，这里不抢错误
  }
  let removed = 0
  for (const name of names) {
    if (!WRITE_PROBE_RE.test(name)) continue
    try {
      fs.rmSync(path.join(dataDir, name), { force: true })
      removed += 1
    } catch (_) { /* best-effort：删不掉（被占用）不影响本次启动，下次启动再清 */ }
  }
  return removed
}

module.exports = { sweepStaleWriteProbes, WRITE_PROBE_RE }
