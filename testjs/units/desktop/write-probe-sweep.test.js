// =========================================================================
// write-probe-sweep.test.js —— 数据目录写探针残留的清扫
//
// 要锁的是「只按精确命名规则删」：数据目录里放的是用户的班级库与附件，
// 正则一旦放宽（`.write-probe-` 前缀匹配），用户碰巧同前缀的文件就会被静默删掉。
//
// 变异反证：把 main.write-probe.js 的 WRITE_PROBE_RE 从 /^\.write-probe-\d+$/ 放宽成
// /^\.write-probe-/，第一条用例必须红（`.write-probe-abc` 会被删走）。
// =========================================================================
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')

const { sweepStaleWriteProbes, WRITE_PROBE_RE } = require('../../../electron/main/main.write-probe.js')

function makeDataDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'cn-write-probe-'))
}

function names(dir) {
  return fs.readdirSync(dir).sort()
}

test('只清 pid 形态的写探针，用户文件与近似名一律不动', () => {
  const dir = makeDataDir()
  try {
    const leftovers = ['.write-probe-1234', '.write-probe-9']
    const keep = [
      '.write-probe-abc',      // pid 段不是数字：可能是用户文件
      '.write-probe-.bak',     // 同上
      '.write-probe-12.db',    // 有扩展名，不是探针
      '学生.db',               // 正经用户数据
      '.sessions.json',
    ]
    for (const n of [...leftovers, ...keep]) fs.writeFileSync(path.join(dir, n), '')

    const removed = sweepStaleWriteProbes(dir)

    assert.equal(removed, 2, '只应删掉两条 pid 形态的探针')
    assert.deepEqual(names(dir), [...keep].sort(), '其余文件一个都不许动')
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('目录不存在时不抛，返回 0（交给调用方的写探针去报错）', () => {
  const missing = path.join(os.tmpdir(), 'cn-write-probe-not-exist-' + Date.now())
  assert.equal(sweepStaleWriteProbes(missing), 0)
})

test('重复清扫是幂等的：第二次一条都删不到', () => {
  const dir = makeDataDir()
  try {
    fs.writeFileSync(path.join(dir, '.write-probe-42'), '')
    assert.equal(sweepStaleWriteProbes(dir), 1)
    assert.equal(sweepStaleWriteProbes(dir), 0)
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('正则是纯数字 pid 段，不是前缀匹配', () => {
  // 这条锁的是规则本身：上面三条用例只观察删除结果，这里直接盯正则边界，
  // 日后有人把 \d+ 改成 .* 会立刻红，不必等某个近似文件名恰好出现。
  assert.ok(WRITE_PROBE_RE.test('.write-probe-1'))
  assert.ok(WRITE_PROBE_RE.test('.write-probe-999999'))
  assert.ok(!WRITE_PROBE_RE.test('.write-probe-'))
  assert.ok(!WRITE_PROBE_RE.test('.write-probe-abc'))
  assert.ok(!WRITE_PROBE_RE.test('.write-probe-1.bak'))
  assert.ok(!WRITE_PROBE_RE.test('write-probe-1'), '缺前导点不算探针')
})
