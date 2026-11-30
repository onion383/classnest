// =========================================================================
// no-node-modules-path.test.js —— 测试脚本不许拼 node_modules 死路径 require 第三方包
//
// 为什么要有这条：smoke/probe/tools 早期直接 `require(path.join(BACKEND, 'node_modules', 'express'))`，
// 绕开包的 exports/nested 解析。依赖一旦被提升到上层或改成嵌套安装，这些脚本就
// MODULE_NOT_FOUND —— 而它们恰是「产品坏了才红」的那层闸门。
//
// 更麻烦的是它对审计不友好：路径由变量（BACKEND_MODULES / BM / NM / MODULES）拼出，
// 用 `grep "require(.*node_modules/"` 查是 0 命中，于是「已清零」被写成事实（D-007 假绿）。
// 所以这里按**语义**扫：
//   ① 行内直拼：`require(path.join(<任意>, 'node_modules', '<pkg>'))`
//   ② 变量直拼：先 `const X = path.join(..., 'node_modules')`，随后 `require(X)` 或
//      `require(path.join(X, '<pkg>'))`
//   ③ 模板串直拼：`require(\`${X}/<pkg>\`)`
// 正解是 `createRequire(<backend|frontend>/package.json)`，与产品代码同一套解析规则。
//
// 例外：`path.join(ROOT, 'node_modules', 'electron', ...)` 这种**定位二进制文件**的
// 路径不是 require，不受本条约束（measure-startup.mjs 就是这么找 electron 的）。
//
// 变异反证：往任一 smoke 脚本里塞回 `require(path.join(BACKEND,'node_modules','express'))`
// 或变量形式，本用例必须红（见文末自检样本，同判据喂合成源码双向验证）。
// =========================================================================
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const { ROOT } = require('#testjs/paths')

const DIRS = ['testjs/smoke', 'testjs/probe', 'testjs/tools']

function scriptsIn(dir) {
  const abs = path.join(ROOT, dir)
  if (!fs.existsSync(abs)) return []
  const out = []
  for (const entry of fs.readdirSync(abs, { withFileTypes: true })) {
    if (entry.isDirectory()) continue
    if (!/\.(cjs|mjs|js)$/.test(entry.name)) continue
    out.push(path.join(dir, entry.name).split(path.sep).join('/'))
  }
  return out
}

/** 扫一份源码里的三类直拼写法，返回问题描述数组 */
function problemsOf(rel, src) {
  const bad = []
  // ① 行内直拼（允许中间夹更多段：path.join(BACKEND, 'node_modules', 'express')）
  if (/require\(\s*path\.join\([^)\n]*'node_modules'/.test(src)) {
    bad.push(`${rel}: require(path.join(…, 'node_modules', …))`)
  }
  // ② 变量直拼：变量定义必须自己含 'node_modules'，否则是产品代码路径（合法）
  for (const m of src.matchAll(/const\s+([A-Za-z_$][\w$]*)\s*=\s*path\.join\([^)\n]*'node_modules'[^)\n]*\)/g)) {
    const v = m[1]
    if (v === 'ELECTRON_EXE') continue // 定位二进制而非 require，见头注「例外」
    const usesIt = new RegExp(`require\\(\\s*(?:path\\.join\\(\\s*)?${v}\\b`)
    if (usesIt.test(src)) bad.push(`${rel}: ${v} = path.join(…, 'node_modules') 之后被 require`)
  }
  // ③ 模板串直拼
  if (/require\(\s*`\$\{[^}]+\}\//.test(src)) bad.push(`${rel}: require(\`\${…}/<pkg>\`)`)
  return bad
}

test('smoke / probe / tools 不得拼 node_modules 死路径 require 第三方包', () => {
  const files = DIRS.flatMap(scriptsIn)
  assert.ok(files.length >= 30, `只扫到 ${files.length} 个脚本，目录口径可能失效`)
  const bad = []
  for (const rel of files) {
    bad.push(...problemsOf(rel, fs.readFileSync(path.join(ROOT, rel), 'utf8')))
  }
  assert.deepEqual(bad, [],
    '以下脚本仍拼 node_modules 死路径，改用 createRequire(<pkg>/package.json)：\n' + bad.join('\n'))
})

// 判据自检：同一函数喂合成源码，必须分别报出/放过。
// 只跑真实树不够 —— 全仓恰好干净时，「函数根本不认这种写法」也是绿的。
test('自检：三类直拼写法都能报出，正解写法必须放过', () => {
  const cases = [
    ["const x = require(path.join(BACKEND, 'node_modules', 'express'))", true],
    ["const BM = path.join(BACKEND, 'node_modules')\nconst e = require(path.join(BM, 'sharp'))", true],
    ["const NM = path.join(BACKEND, 'node_modules')\nconst j = require(NM)", true],
    ['const e = require(`${BACKEND}/express`)', true],
    ["const { createRequire } = require('node:module')\nconst br = createRequire(path.join(BACKEND, 'package.json'))\nconst e = br('express')", false],
    ["const router = require(path.join(BACKEND, 'routes', 'album'))", false],
    ["const ELECTRON_EXE = path.join(ROOT, 'node_modules', 'electron', 'dist', 'electron.exe')", false],
  ]
  for (const [src, shouldFlag] of cases) {
    const got = problemsOf('sample.cjs', src).length > 0
    assert.equal(got, shouldFlag, `判据对样本判断错误（期望 ${shouldFlag ? '报出' : '放过'}）：\n${src}`)
  }
})
