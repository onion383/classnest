// =========================================================================
// export-cleanup.test.js —— V9-E01-01：导出临时目录的孤儿清扫
//
// 强杀 / 断电时 /zip-to-file 写到系统临时目录的 export_*.zip 来不及搬走，
// 原来只在下次导出前惰性清，用户不再导出就永远留着。现在抽成纯模块，
// 后端导出前 + 主进程启动时都调用。
//
// 判据：真跑清扫函数（造临时目录/文件/时间戳），验证
//   ① 只删符合 export_<数字>_<数字>.zip / trash_<数字>_<数字>.zip 且超过 2 小时的；
//   ② 新文件、近似名、其它文件一律不动（绝不误删用户数据）；
//   ③ 目录不存在 / 重复清扫都不抛。
// 变异反证：把命名正则放宽成前缀匹配 → 近似名的用户文件被删，第一条必须红。
// =========================================================================
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { abs, read } = require('#testjs/paths')

const MOD = abs('student-backend/services/exportCleanup.js')
const { sweepExportTmp, EXPORT_FILE_RE, DEFAULT_MAX_AGE_MS } = require(MOD)
const NOW = 1_700_000_000_000

function makeDir(files) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cn-export-cleanup-'))
  for (const [name, mtimeMs] of files) {
    const p = path.join(dir, name)
    fs.writeFileSync(p, 'x')
    fs.utimesSync(p, mtimeMs / 1000, mtimeMs / 1000)
  }
  return dir
}
const names = (dir) => fs.readdirSync(dir).sort()

test('只删过期且符合命名规则的导出包，其它一律不动', () => {
  const old = NOW - DEFAULT_MAX_AGE_MS - 1000
  const fresh = NOW - 1000
  const dir = makeDir([
    ['export_1700000000000_1234.zip', old],  // 该删
    ['export_1699999000000_9.zip', old],     // 该删
    ['trash_1700000000000_1234.zip', old],   // 回收站打包：同样该删（DS-04）
    ['trash_1700000000000_1234.zip.tmp', old], // 有额外扩展名：不动
    ['trash_abc_1234.zip', old],             // 非数字时间戳：不动
    ['export_1700000000000_1234.zip.tmp', old], // 有额外扩展名：不动
    ['export_abc_1234.zip', old],            // 非数字时间戳：不动
    ['export_1700_1234.ZIP', old],           // 大写扩展名：不匹配规则
    ['classnest-export-user.zip', old],      // 用户文件：不动
    ['export_1700000000000_9999.zip', fresh], // 2 小时内：不动
  ])
  try {
    const removed = sweepExportTmp(dir, NOW)
    assert.equal(removed, 3, '只删三个过期的合法导出包（含 trash_ 前缀）')
    assert.deepEqual(names(dir), [
      'export_1700000000000_1234.zip.tmp',
      'export_1700000000000_9999.zip',
      'export_1700_1234.ZIP',
      'export_abc_1234.zip',
      'trash_1700000000000_1234.zip.tmp',
      'trash_abc_1234.zip',
      'classnest-export-user.zip',
    ].sort(), '近似名、新文件、用户文件一个都不能动')
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('目录不存在不抛、返回 0；重复清扫幂等', () => {
  const missing = path.join(os.tmpdir(), 'cn-export-missing-' + Date.now())
  assert.equal(sweepExportTmp(missing, NOW), 0)
  const dir = makeDir([['export_1_1.zip', NOW - DEFAULT_MAX_AGE_MS - 1]])
  try {
    assert.equal(sweepExportTmp(dir, NOW), 1)
    assert.equal(sweepExportTmp(dir, NOW), 0)
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('命名规则精确：只认 export_ / trash_ 前缀 + <数字>_<数字>.zip', () => {
  assert.ok(EXPORT_FILE_RE.test('export_1700000000000_1234.zip'))
  // @pin student-backend/routes/retention.js#fileName
  assert.ok(EXPORT_FILE_RE.test('trash_1700000000000_1234.zip'), '回收站打包的孤儿也必须能清扫（DS-04）')
  assert.ok(!EXPORT_FILE_RE.test('trash_abc_1234.zip'))
  assert.ok(!EXPORT_FILE_RE.test('export_abc_1234.zip'))
  assert.ok(!EXPORT_FILE_RE.test('export_1_1.zip.bak'))
  assert.ok(!EXPORT_FILE_RE.test('export_1_1.rar'))
  assert.ok(!EXPORT_FILE_RE.test('myexport_1_1.zip'))
  assert.ok(!EXPORT_FILE_RE.test('mytrash_1_1.zip'))
})

test('变异反证：正则放宽成前缀匹配 → 用户近似名文件被误删', () => {
  const dir = makeDir([
    ['export_1_1.zip', NOW - DEFAULT_MAX_AGE_MS - 1],
    ['export_user_backup.zip', NOW - DEFAULT_MAX_AGE_MS - 1],
  ])
  try {
    // 用放宽的正则手工重放清扫逻辑：前缀匹配会把 export_user_backup.zip 也删掉
    const loose = /^export_.*\.zip$/
    let deleted = 0
    for (const n of fs.readdirSync(dir)) {
      if (!loose.test(n)) continue
      const p = path.join(dir, n)
      if (fs.statSync(p).mtimeMs < NOW - DEFAULT_MAX_AGE_MS) { fs.unlinkSync(p); deleted++ }
    }
    assert.equal(deleted, 2, '放宽后两个都被删（证明精确正则的判据真跑）')
    assert.ok(!fs.existsSync(path.join(dir, 'export_user_backup.zip')), '用户文件被误删')
    // 而真实的 sweepExportTmp 用精确正则，只删 1 个
    const dir2 = makeDir([
      ['export_1_1.zip', NOW - DEFAULT_MAX_AGE_MS - 1],
      ['export_user_backup.zip', NOW - DEFAULT_MAX_AGE_MS - 1],
    ])
    try {
      assert.equal(sweepExportTmp(dir2, NOW), 1)
      assert.ok(fs.existsSync(path.join(dir2, 'export_user_backup.zip')), '真实实现绝不能误删用户文件')
    } finally { fs.rmSync(dir2, { recursive: true, force: true }) }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})
