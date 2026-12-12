// =========================================================================
// exportCleanup.js —— 导出 ZIP 临时落盘目录的孤儿清扫
//
// 背景：/zip-to-file 把整包先写到系统临时目录的 classnest-export/，主进程
// 选定保存路径后搬走。正常流程会移走文件，但强杀 / 断电 / 蓝屏时进程走不到
// 那一步，就留下 export_<时间戳>_<pid>.zip 的孤儿（V9-E01-01）。
//
// 原实现把清扫写在 dataExport.js 里、只在下次导出请求时调用（惰性）——如果用户
// 从此不再导出，孤儿就永远留着。抽成独立纯模块后：
//   · 后端 /zip-to-file 继续在导出前调用（消灭上一批孤儿）；
//   · 主进程启动时也调用一次（消灭强杀遗留的孤儿）；
//   · 单测能脱离 Express 真跑（dataExport.js 顶层依赖路由，测不了）。
//
// 安全：只删严格符合 export_<数字>_<数字>.zip 与 trash_<数字>_<数字>.zip 的文件，
// 且只删超过 maxAgeMs 的；目录里若有用户自己放的东西一律不动（宁可留垃圾，绝不误删）。
// trash_ 前缀来自 routes/retention.js 的回收站打包（/zip-to-file），与 export_ 一样
// 落在本目录、一样由主进程搬走，中断后同样是孤儿 —— 白名单必须覆盖，否则永不清扫。
// =========================================================================
const fs = require('fs')
const path = require('path')
const os = require('os')

const EXPORT_TMP_DIR = path.join(os.tmpdir(), 'classnest-export')
const DEFAULT_MAX_AGE_MS = 2 * 60 * 60 * 1000 // 与后端原实现一致：2 小时
// 两个前缀：export_（班级资料导出）与 trash_（回收站打包）。
const EXPORT_FILE_RE = /^(?:export|trash)_\d+_\d+\.zip$/

/**
 * 清扫导出临时目录里的过期孤儿。
 * @param {string} dir 导出临时目录（缺省为本机 classnest-export）
 * @param {number} now 当前时间戳（毫秒，可注入以便单测控制时间）
 * @param {number} maxAgeMs 超过多久算孤儿（缺省 2 小时）
 * @returns {number} 实际删掉的条数（供单测与诊断）
 */
function sweepExportTmp(dir = EXPORT_TMP_DIR, now = Date.now(), maxAgeMs = DEFAULT_MAX_AGE_MS) {
  let names = []
  try {
    names = fs.readdirSync(dir)
  } catch (_) {
    return 0 // 目录不存在 / 无权限：不影响导出，也不影响启动
  }
  let removed = 0
  for (const name of names) {
    if (!EXPORT_FILE_RE.test(name)) continue // 不是本应用命名规则的文件，绝不动
    const p = path.join(dir, name)
    try {
      if (fs.statSync(p).mtimeMs < now - maxAgeMs) {
        fs.unlinkSync(p)
        removed += 1
      }
    } catch (_) { /* best-effort: 文件被占用 / 刚被搬走：留到下次 */ }
  }
  return removed
}

module.exports = { EXPORT_TMP_DIR, EXPORT_FILE_RE, DEFAULT_MAX_AGE_MS, sweepExportTmp }
