// =========================================================================
// diskSpace.js —— 落盘前的磁盘余量预检（V11-INCR-11）
//
// 恢复/导出在 commit 阶段才开始往数据目录写：库文件、WAL、整份用户文件目录。
// 以前没有任何预检，空间不够只会在写到一半时以 ENOSPC 暴露 —— 那时旧目录
// 已经改名成 .bak、旧库已经 evict 掉了，用户看到的是「恢复失败 + 数据没了」。
//
// 这里只做一件事：**动现有数据之前**问一次「盘够不够」。
// 判据必须留出余量，否则「刚好够」的账算完仍是 ENOSPC：
//   · 计算值 × SAFETY_RATIO：目录遍历统计与真实写入之间有元数据/对齐误差；
//   · MIN_MARGIN_BYTES 固定余量：SQLite 写库还要建 -wal / -shm / journal。
// =========================================================================
const fs = require('node:fs')

// SQLite 写一个库除了 .db 还要建 WAL/SHM，恢复过程中还有临时库副本；
// 32MB 是「小账号 + 一个库」也不会被困住的下限，不是上限保护。
const MIN_MARGIN_BYTES = 32 * 1024 * 1024
const SAFETY_RATIO = 1.05

/**
 * 目录所在卷的可用字节数。
 * 用 bavail（非特权用户可用块）而不是 bfree：bfree 含 root 保留区，
 * 按它判会「预检通过、写的时候 ENOSPC」。
 * @param {string} dir 已存在的目录（statfs 不接受不存在的路径）
 * @param {Function} [statfs] 便于真跑判据注入（默认用真 fs.statfsSync）
 */
function freeBytes(dir, statfs = fs.statfsSync) {
  const st = statfs(dir)
  const avail = Number(st.bavail) * Number(st.bsize)
  if (!Number.isFinite(avail) || avail < 0) throw new Error('无法读取磁盘剩余空间')
  return avail
}

/** 把「要写的字节数」折算成需要预留的额度（含安全系数与固定余量） */
function requiredBytes(sizes) {
  const total = (Array.isArray(sizes) ? sizes : [])
    .reduce((s, n) => s + (Number(n) > 0 ? Number(n) : 0), 0)
  return Math.ceil(total * SAFETY_RATIO) + MIN_MARGIN_BYTES
}

/**
 * 空间不够就抛（带 code=ENOSPC_PREFLIGHT，调用方可区分「包坏了」和「盘满了」）。
 * @returns {{freeBytes:number, needBytes:number, ok:true}}
 */
function assertEnoughSpace(dir, needBytes, opts = {}) {
  const free = freeBytes(dir, opts.statfs)
  const need = Number(needBytes) > 0 ? Number(needBytes) : 0
  if (free < need) {
    const mb = (n) => `${(n / 1024 / 1024).toFixed(1)} MB`
    const err = new Error(`磁盘剩余空间不足：本次恢复需要约 ${mb(need)}，当前可用 ${mb(free)}`)
    err.code = 'ENOSPC_PREFLIGHT'
    err.freeBytes = free
    err.needBytes = need
    throw err
  }
  return { freeBytes: free, needBytes: need, ok: true }
}

module.exports = { freeBytes, requiredBytes, assertEnoughSpace, MIN_MARGIN_BYTES, SAFETY_RATIO }
