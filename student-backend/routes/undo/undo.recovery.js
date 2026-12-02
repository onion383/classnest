// =========================================================================
// undo.recovery.js —— 文件补偿待办的收敛（启动扫描 / 界面重试）
//
// 撤销/重做里带文件操作的步骤（照片搬回收站）跨不了 SQLite 事务：
// 只能「先做不可逆的那步 + 失败时反向补偿」。补偿再失败时状态停在半途，
// 执行器抛 fileLeftover 带出「还差哪一步才收敛」，flip 把它落成
// undo_file_pending 的一行。本模块负责把这些待办真正做完。
// =========================================================================
const filePending = require('../../services/undoFilePendingStore')
const undoStore = require('../../services/undoStore')
const { originalFileExists } = require('../../albumOps')

// op → 收敛动作。两个约束，缺一不可：
//   · **幂等**：重试可能发生在「其实已经收敛」之后（上次成功了但响应没回来，
//     或进程在删待办前被 kill），动作必须在已收敛状态上什么都不做。
//   · **可解释的失败**：抛出的 message 会进 last_error 给用户看，要说明为什么做不了。
const OPS = {
  // 文件已在原位置、索引缺失 → 补索引。
  // 先确认文件真的在原位：文件被手动删掉或回收站被清空时补索引，等于造一条
  // 指向不存在文件的记录（界面里能看到、点开是坏的）。这种情况不猜，报出去。
  restore_index({ photo }) {
    if (!photo || !Number.isInteger(photo.id)) throw new Error('待办里没有可用的照片信息')
    if (!originalFileExists(photo)) throw new Error('照片文件已不在原位置，无法自动补索引')
    // reconcilePhotoIndex 自身幂等：索引已在就返回 false（什么都不写）
    undoStore.reconcilePhotoIndex(photo)
  },
}

// 跑一条待办。未知 op 一律失败而不是跳过：新增收敛动作却忘了注册时，
// 要留下「这条没人会处理」的痕迹（会一路 attempts 到 dead 并出现在界面提示里），
// 而不是从队列里静默消失。
function runTask(task) {
  const fn = OPS[task.op]
  if (!fn) throw new Error(`未知的文件补偿动作：${task.op || '(空)'}`)
  fn(task.payload || {})
}

// 扫一遍待收敛的待办，逐条重试（串行：都要读写同一个库，并发没有收益）。
// 返回 { done, failed, skipped }：done = 本次收敛成功，failed = 失败（计数 +1），
// skipped = 队列为空时的 0。永不抛错 —— 调用方是启动流程，失败不该拖住启动。
async function sweepPendingFileCompensation() {
  let tasks
  try { tasks = filePending.listRetryable() } catch (err) {
    console.error('[undo] 读取文件补偿待办失败:', err.message)
    return { done: 0, failed: 0, skipped: 0 }
  }
  let done = 0
  let failed = 0
  for (const task of tasks) {
    try {
      runTask(task)
      filePending.remove(task.id)
      done += 1
    } catch (err) {
      failed += 1
      try { filePending.markAttempt(task.id, err.message) } catch (markErr) {
        // 连记账都失败（库不可写）→ 只能留日志，别再往上抛
        console.error('[undo] 文件补偿待办记账失败:', markErr.message)
      }
    }
  }
  if (done || failed) console.log(`[undo] 文件补偿：收敛 ${done} 条，仍失败 ${failed} 条`)
  return { done, failed, skipped: 0 }
}

// 启动时用：待办存在「上次用过的那个班级库」里，而库要靠 withDb 才能解开，
// 所以这里自己开一次（与 warmupMostRecent 打开的是同一个库，命中连接缓存）。
// 隐私库（protect=1）此刻没有解锁钥匙 → withDb 抛 DB_LOCKED，跳过即可：
// 用户登录后打开更改审查面板时还会再收敛一次（GET /api/undo 入口）。
async function sweepRememberedDb() {
  const dbManager = require('../../dbManager/dbManager')
  let slug = ''
  try { slug = dbManager.rememberedDb() } catch (_) { return null } // best-effort: 没有 .last-db 记录 = 首次启动
  if (!slug) return null
  try {
    return await dbManager.withDb(slug, () => sweepPendingFileCompensation())
  } catch (_) {
    // 库已删 / 隐私库锁着 / 打开失败：不影响启动，也不用报错 —— 登录后走面板入口
    return null
  }
}

module.exports = { sweepPendingFileCompensation, sweepRememberedDb, runTask, OPS, filePending }
