// =========================================================================
// mutate-restore —— mutate-sweep* 的磁盘级还原兜底
//
// 根因：两个 sweep 直接改写工作树源文件，只靠 process.on('exit') + SIGINT/SIGTERM
// 还原。SIGKILL / 硬崩溃拦不住，坏代码会留在工作树里（V9-I-63）。
//
// 做法：变异开始前把原文件内容原子落盘到 testjs/tmp/mutate-restore-<label>.json；
// 下次启动任何 sweep 先 recoverIfNeeded —— 有上次残留就把文件写回去再清标记。
// 进程内 exit / 信号钩子照旧保留，这里是它们拦不住时的最后一道。
// =========================================================================
const fs = require('node:fs')
const path = require('node:path')

function backupPath(root, label) {
  const dir = path.join(root, 'testjs', 'tmp')
  fs.mkdirSync(dir, { recursive: true })
  return path.join(dir, `mutate-restore-${label}.json`)
}

/** 原子落盘：先写 .tmp 再 rename，避免进程在写一半时被杀留下半截 JSON。 */
function createBackup(root, label, files) {
  const target = backupPath(root, label)
  const payload = { label, savedAt: Date.now(), files: {} }
  for (const [key, rel] of Object.entries(files)) {
    payload.files[rel] = fs.readFileSync(path.join(root, rel), 'utf8')
  }
  const tmp = `${target}.tmp`
  fs.writeFileSync(tmp, JSON.stringify(payload))
  fs.renameSync(tmp, target)
  return target
}

/**
 * 启动期恢复：有上次崩溃残留就写回并清标记；无标记 / 标记不属于本工具 / JSON 损坏
 * 都只清自己的标记并返回 false，不碰工作树，避免把无关文件写坏。
 */
function recoverIfNeeded(root, label, files) {
  const target = backupPath(root, label)
  if (!fs.existsSync(target)) return false
  let payload = null
  try {
    payload = JSON.parse(fs.readFileSync(target, 'utf8'))
  } catch (_) {
    fs.unlinkSync(target)
    return false
  }
  if (!payload || payload.label !== label) {
    fs.unlinkSync(target)
    return false
  }
  let recovered = false
  // files 是 { key: 相对路径 }，要按路径值取回快照；按 key 取会永远空转返回 false。
  for (const rel of Object.values(files)) {
    const content = payload.files[rel]
    if (typeof content !== 'string') continue
    fs.writeFileSync(path.join(root, rel), content)
    recovered = true
  }
  fs.unlinkSync(target)
  return recovered
}

function clearBackup(root, label) {
  const target = backupPath(root, label)
  if (fs.existsSync(target)) fs.unlinkSync(target)
}

module.exports = { backupPath, createBackup, recoverIfNeeded, clearBackup }
