// =========================================================================
// measure-startup-tool.test.js —— 启动测量脚本的自洽性（V9-I-62）
//
// 为什么真跑而不是切源码：
//   ① 头注/帮助里写的用法路径必须真的存在 —— 脚本从 testjs/ 挪到 testjs/tools/ 后，
//      帮助里 13 行仍写 testjs/measure-startup.mjs，照抄就报 MODULE_NOT_FOUND。
//      切源码只能固定字符串，跑一遍 --help 再逐个 stat 才真的是「文档说的能跑」。
//   ② electron 二进制名/npm 命令曾经写死 Windows（electron.exe / npm.cmd），
//      macOS/Linux 上 --dev 直接报「未找到 electron」。--print-config 把两套平台取值
//      都打出来，断言才与宿主平台无关。
// =========================================================================
const test = require('node:test')
const { ROOT, abs } = require('#testjs/paths')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const { execFileSync } = require('node:child_process')

const TOOL = abs('testjs/tools/measure-startup.mjs')

function runTool(args) {
  return execFileSync(process.execPath, [TOOL, ...args], { encoding: 'utf8', cwd: ROOT })
}

test('--help 里出现的每个 testjs/*.mjs 路径都真实存在', () => {
  const help = runTool(['--help'])
  const paths = [...help.matchAll(/testjs\/[\w./-]+\.mjs/g)].map((m) => m[0])
  assert.ok(paths.length >= 5, `帮助里应列多条用法，实际只找到 ${paths.length} 条`)
  for (const p of new Set(paths)) {
    assert.ok(fs.existsSync(path.join(ROOT, p)), `帮助里写的路径不存在：${p}（照抄会报找不到文件）`)
  }
})

test('--print-config：electron / npm 的二进制名按平台分，不写死 Windows', () => {
  const cfg = JSON.parse(runTool(['--print-config']))
  assert.equal(cfg.binaryNames.win32, 'electron.exe', 'Windows 用 electron.exe')
  assert.equal(cfg.binaryNames.posix, 'electron', 'macOS/Linux 是 electron，不能带 .exe')
  assert.equal(cfg.npmNames.win32, 'npm.cmd')
  assert.equal(cfg.npmNames.posix, 'npm')
  // 宿主平台取到的应是上面两套之一，且必须落在 node_modules/electron/dist 下
  const expected = cfg.platform === 'win32' ? cfg.binaryNames.win32 : cfg.binaryNames.posix
  assert.equal(path.basename(cfg.electronExe), expected, '宿主平台应取对应的二进制名')
  assert.equal(path.dirname(cfg.electronExe), path.join(ROOT, 'node_modules', 'electron', 'dist'))
})
