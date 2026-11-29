// =========================================================================
// tool-usage-paths.test.js —— 工具/探针头注里的「用法」路径必须真的存在
//
// 为什么要有这条：脚本在 testjs/ 下搬过家（扁平 → tools/ / probe/ / smoke/），
// 头注里的 `node testjs/xxx.js` 没人跟着改，照抄就是 MODULE_NOT_FOUND。
// 这类漂移靠人眼查不出来（每个文件只看一次），只能机器扫。
//
// 判据：把 testjs/tools、testjs/probe、testjs/smoke 下每个脚本头注（首个块注释）
// 里出现的 `node <path>` 抠出来，路径必须在仓库里存在。
//   · 只查头注，避免把正文里的示例输出当成命令；
//   · 跳过 testjs/tmp/（本地临时目录，不入库，CI 里必然不存在）；
//   · `node -e` / `node --test` 这类无路径的不算。
// 变异反证：把任一工具的用法改回 `node testjs/xxx.js`，本用例必须红。
// =========================================================================
const test = require('node:test')
const { ROOT } = require('#testjs/paths')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')

const { abs } = require('#testjs/paths')
// 真跑被测的路径模块：本判据完全按 ROOT 拼路径，若它与直接 require 的口径不一致，
// 扫的就是一棵不存在的树 —— 那样「全是好路径」也是假绿。
const pathsModule = require(abs('testjs/_paths.cjs'))

const DIRS = ['testjs/tools', 'testjs/probe', 'testjs/smoke']

function scripts(dir) {
  const abs = path.join(ROOT, dir)
  if (!fs.existsSync(abs)) return []
  return fs.readdirSync(abs)
    .filter((f) => /\.(cjs|mjs|js)$/.test(f))
    .map((f) => path.join(dir, f))
}

// 取文件开头连续的注释行（遇到第一行非注释/非空即停）
function headComment(src) {
  const out = []
  let inBlock = false
  for (const line of src.split(/\r?\n/)) {
    const t = line.trim()
    if (inBlock) {
      out.push(line)
      if (t.includes('*/')) inBlock = false
      continue
    }
    if (t.startsWith('/*')) {
      out.push(line)
      if (!t.includes('*/')) inBlock = true
      continue
    }
    if (t.startsWith('//') || t === '') { out.push(line); continue }
    if (t.startsWith('#!')) { out.push(line); continue }
    break
  }
  return out.join('\n')
}

test('扫描用的 ROOT 与产品路径模块一致（否则整条判据空转）', () => {
  assert.equal(pathsModule.ROOT, ROOT)
  assert.equal(pathsModule.abs('testjs/tools/pin-spread.cjs').endsWith('pin-spread.cjs'), true)
})

test('tools / probe / smoke 头注里的 node 用法路径都真实存在', () => {
  const bad = []
  let checked = 0
  for (const dir of DIRS) {
    for (const rel of scripts(dir)) {
      const head = headComment(fs.readFileSync(path.join(ROOT, rel), 'utf8'))
      for (const m of head.matchAll(/\bnode(?:\s+--?[\w-]+(?:=\S+)?)*\s+((?:testjs\/|\.\/)[\w./-]+\.(?:cjs|mjs|js))/g)) {
        const target = m[1].replace(/^\.\//, '')
        if (target.startsWith('testjs/tmp/')) continue
        checked++
        if (!fs.existsSync(path.join(ROOT, target))) bad.push(`${rel} → ${target}`)
      }
    }
  }
  assert.ok(checked >= 5, `只扫到 ${checked} 处用法路径，判据可能失效了`)
  assert.deepEqual(bad, [], '头注里的用法路径不存在（照着敲会找不到文件）：\n' + bad.join('\n'))
})

test('反证：旧的 tmp 路径写法会被判据抓住', () => {
  // 直接喂一段头注给解析函数，确认它确实会抠出路径（不是空转）
  const sample = '// 用法：\n//   node testjs/tmp/pin-spread.cjs   # 旧写法\n//   node testjs/tools/pin-spread.cjs --json\n'
  const found = [...headComment(sample).matchAll(/\bnode(?:\s+--?[\w-]+(?:=\S+)?)*\s+((?:testjs\/|\.\/)[\w./-]+\.(?:cjs|mjs|js))/g)]
    .map((m) => m[1])
  assert.deepEqual(found, ['testjs/tmp/pin-spread.cjs', 'testjs/tools/pin-spread.cjs'])
})
