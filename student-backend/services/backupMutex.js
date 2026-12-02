// =========================================================================
// backupMutex.js —— 备份类操作（导出 / 恢复）的进程内互斥（V11-INCR-06 / INCR-13）
//
// 为什么必须互斥：
//   · 两个导出并发：逐班 checkpoint + 逐班读文件，两边快照时点交错，同一个班里会出现
//     「主库来自 A 次导出、WAL 来自 B 次导出」这种组合，恢复出来是拼起来的库。
//   · 导出与恢复并发：恢复正在 replaceDir / 换库文件，导出同时在读同一个目录，
//     读到半新半旧甚至 ENOTDIR；反过来恢复也可能拿到正在被读的 .bak。
//   · 两个恢复并发：互相 rename 对方的 .bak，回滚壳指错对象。
//
// 语义是「拒绝并说清谁在跑」，不是排队：
//   · 排队的恢复会让用户在登录页干等，而恢复是急救路径，必须立刻给出确定答复；
//   · 排队的导出会在恢复之后才开始，读到的已经是新数据，用户以为导的是旧状态。
//
// 单进程就够：Electron 只有一个后端进程，跨进程并发不存在（扫描子进程不碰这两条路由）。
// =========================================================================

const inFlight = new Map() // kind -> { kind, user, startedAt }

const KIND_LABEL = { export: '导出备份', restore: '恢复备份' }

function busyInfo() {
  if (!inFlight.size) return null
  const [kind, token] = inFlight.entries().next().value
  return { kind, label: KIND_LABEL[kind] || kind, user: token.user, startedAt: token.startedAt }
}

/**
 * 尝试占用锁。拿不到时返回 { ok:false, reason }，调用方直接回 409。
 * @param {'export'|'restore'} kind
 * @param {string} [user] 账号名，用于「谁在跑」的提示
 * @returns {{ok:true, release:()=>void}|{ok:false, reason:string, busy:object}}
 */
function tryAcquire(kind, user = '') {
  const busy = busyInfo()
  if (busy) {
    const who = busy.user ? `账号「${busy.user}」` : ''
    return { ok: false, busy, reason: `${who}${busy.label}正在进行，请等它结束后再试` }
  }
  const token = { kind, user: String(user || ''), startedAt: Date.now() }
  inFlight.set(kind, token)
  let released = false
  return {
    ok: true,
    release() {
      // 幂等：路由里 res.on('close') 与 finally 都会调，重复释放不能把后来者的锁删掉
      if (released) return
      released = true
      if (inFlight.get(kind) === token) inFlight.delete(kind)
    },
  }
}

// 只给单测用：一个用例污染了锁会让后面所有用例莫名其妙失败
function reset() { inFlight.clear() }

// 恢复是否正在进行（INCR-06 的写闸要问这个）。导出不阻塞业务写 —— 它只读。
function restoreInProgress() { return inFlight.has('restore') }

module.exports = { tryAcquire, busyInfo, reset, restoreInProgress, KIND_LABEL }
