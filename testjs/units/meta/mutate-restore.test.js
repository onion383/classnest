// =========================================================================
// mutate-restore.test.js —— 变异脚本 SIGKILL 残留的磁盘兜底（V9-I-63）
//
// 真跑共享工具：落盘快照 → 模拟进程被杀后文件残留 → 下次启动恢复。
// 判据不是读源码正则；把"写回"摘掉，本文件必须红。
// =========================================================================
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { abs } = require('#testjs/paths')
const { loadMutated } = require('#testjs/units/_mechanism.cjs')

const TOOL = 'testjs/tools/mutate-restore.cjs'
const mod = require(abs(TOOL))
const FILES = { a: 'src/a.js', b: 'src/b.js' }
const ORIG_A = 'const a = 1\n'
const ORIG_B = 'const b = 2\n'

function sandbox() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'mutate-restore-'))
  fs.mkdirSync(path.join(root, 'src'), { recursive: true })
  fs.writeFileSync(path.join(root, FILES.a), ORIG_A)
  fs.writeFileSync(path.join(root, FILES.b), ORIG_B)
  return root
}

function recoveryGuard(target) {
  const root = sandbox()
  try {
    target.createBackup(root, 'sweep', FILES)
    fs.writeFileSync(path.join(root, FILES.a), 'MUTATED')
    fs.writeFileSync(path.join(root, FILES.b), 'MUTATED')
    assert.equal(target.recoverIfNeeded(root, 'sweep', FILES), true, '有残留时应报告已恢复')
    assert.equal(fs.readFileSync(path.join(root, FILES.a), 'utf8'), ORIG_A, '残留必须被写回')
    assert.equal(fs.readFileSync(path.join(root, FILES.b), 'utf8'), ORIG_B, '残留必须被写回')
    assert.equal(fs.existsSync(target.backupPath(root, 'sweep')), false, '恢复后标记必须清掉')
  } finally {
    fs.rmSync(root, { recursive: true, force: true })
  }
}

test('SIGKILL 残留：下次启动按磁盘快照恢复并清标记', () => {
  // @pin testjs/tools/mutate-restore.cjs#recoverIfNeeded
  recoveryGuard(mod)
})

test('损坏的备份标记不当真：不碰工作树，只清标记', () => {
  // @pin testjs/tools/mutate-restore.cjs#recoverIfNeeded
  const root = sandbox()
  try {
    fs.mkdirSync(path.join(root, 'testjs', 'tmp'), { recursive: true })
    fs.writeFileSync(mod.backupPath(root, 'sweep'), '{broken json')
    fs.writeFileSync(path.join(root, FILES.a), 'KEEP_ME')
    assert.equal(mod.recoverIfNeeded(root, 'sweep', FILES), false)
    assert.equal(fs.readFileSync(path.join(root, FILES.a), 'utf8'), 'KEEP_ME', '坏标记不得写回任何文件')
    assert.equal(fs.existsSync(mod.backupPath(root, 'sweep')), false)
  } finally {
    fs.rmSync(root, { recursive: true, force: true })
  }
})

test('label 不匹配不动工作树：别人的快照不拿来覆盖', () => {
  // @pin testjs/tools/mutate-restore.cjs#recoverIfNeeded
  const root = sandbox()
  try {
    mod.createBackup(root, 'other-tool', FILES)
    fs.writeFileSync(path.join(root, FILES.a), 'KEEP_ME')
    assert.equal(mod.recoverIfNeeded(root, 'sweep', FILES), false)
    assert.equal(fs.readFileSync(path.join(root, FILES.a), 'utf8'), 'KEEP_ME')
    assert.equal(fs.existsSync(mod.backupPath(root, 'sweep')), false)
  } finally {
    fs.rmSync(root, { recursive: true, force: true })
  }
})

test('clearBackup 只清自己的标记', () => {
  // @pin testjs/tools/mutate-restore.cjs#clearBackup
  const root = sandbox()
  try {
    mod.createBackup(root, 'sweep', FILES)
    assert.equal(fs.existsSync(mod.backupPath(root, 'sweep')), true)
    mod.clearBackup(root, 'sweep')
    assert.equal(fs.existsSync(mod.backupPath(root, 'sweep')), false)
  } finally {
    fs.rmSync(root, { recursive: true, force: true })
  }
})

test('变异反证：recoverIfNeeded 去掉写回 → 判据红', () => {
  // @pin testjs/tools/mutate-restore.cjs#recoverIfNeeded
  const broken = loadMutated(TOOL,
    (s) => s.replace('fs.writeFileSync(path.join(root, rel), content)', '// 变异：不写回'))
  assert.throws(() => recoveryGuard(broken), /残留必须被写回/,
    '恢复函数不写回还判绿 = SIGKILL 兜底是假绿')
})
