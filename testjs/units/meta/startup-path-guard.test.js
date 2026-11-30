// =========================================================================
// startup-path-guard.test.js —— 启动期两类断链：主进程相对 require、Vite 预热清单
//
// 根因（2026-11-30 启动报错）：
//   ① main.backend.js 从 electron/main/ 只上跳一级去找 student-backend/（实际要两级），
//      主进程 require 顶层就炸，Electron 直接弹「A JavaScript error occurred」；
//   ② theme-night.css 早在主题拆分时删除，但 vite.config.js 的 warmup.clientFiles
//      还写着它，Vite 启动即报 Failed to load url。
// 两者共同点：都是「写错相对路径 / 文件删了引用没跟上」，语法检查和不加载模块的
// 静态扫描都放得过。这里用 Node 真实的 require.resolve 验路径，且把 themeLoader
// 的动态 CSS 清单与预热清单对账，拆主题时漏改就会红。
// =========================================================================
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const { createRequire } = require('node:module')
const { abs } = require('#testjs/paths')

const MAIN_BACKEND = abs('electron/main/main.backend.js')
const VITE_CONFIG = abs('student-frontend/vite.config.js')
const THEME_LOADER = abs('student-frontend/src/styles/themeLoader.js')

/** 真跑 Node 的模块解析：找不到就返回 null，而不是靠肉眼数 ../ */
function resolveLikeNode(fromFile, spec) {
  try { return createRequire(fromFile).resolve(spec) } catch { return null }
}

function sourceFiles(dir, out = []) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, e.name)
    if (e.isDirectory()) sourceFiles(full, out)
    else if (/\.(js|cjs|mjs)$/.test(e.name)) out.push(full)
  }
  return out
}

function warmupEntries() {
  const config = fs.readFileSync(VITE_CONFIG, 'utf8')
  const block = config.match(/warmup:\s*\{[\s\S]*?clientFiles:\s*\[([\s\S]*?)\]/)
  assert.ok(block, 'vite.config.js 的 warmup.clientFiles 结构变了，判据定位不到清单')
  return [...block[1].matchAll(/['"](\.\/[^'"]+)['"]/g)].map((m) => m[1])
}

test('主进程所有相对 require 都能解析到真实文件', () => {
  const files = sourceFiles(abs('electron/main'))
  const broken = []
  for (const file of files) {
    const code = fs.readFileSync(file, 'utf8')
    for (const m of code.matchAll(/require\s*\(\s*['"](\.[^'"]+)['"]\s*\)/g)) {
      if (!resolveLikeNode(file, m[1])) {
        broken.push(`${path.relative(abs('electron/main'), file)} -> ${m[1]}`)
      }
    }
  }
  // @pin electron/main/main.backend.js#*
  assert.deepEqual(broken, [], `主进程启动会 require 不到的路径：\n${broken.join('\n')}`)

  // 变异反证：写错一级就是断链，写对两级才解析得到导出清扫模块。
  // @pin electron/main/main.backend.js#*
  assert.equal(resolveLikeNode(MAIN_BACKEND, '../student-backend/services/exportCleanup'), null,
    '一级相对路径必须判为断链（这正是本次启动报错的写法）')
  // @pin electron/main/main.backend.js#*
  assert.ok(resolveLikeNode(MAIN_BACKEND, '../../student-backend/services/exportCleanup'),
    '两级相对路径必须能解析到 services/exportCleanup.js')
})

test('Vite 预热清单全部存在，且覆盖 themeLoader 的所有动态 CSS', () => {
  const entries = warmupEntries()
  const broken = entries.filter((spec) => !resolveLikeNode(VITE_CONFIG, spec))
  // @pin student-frontend/vite.config.js#*
  assert.deepEqual(broken, [], `预热清单里的断链：${broken.join(', ')}`)

  const loader = fs.readFileSync(THEME_LOADER, 'utf8')
  const cssEntries = [...loader.matchAll(/import\(['"]\.\/([\w-]+\.css)['"]\)/g)]
    .map((m) => `./src/styles/${m[1]}`)
  // @pin student-frontend/src/styles/themeLoader.js#*
  assert.ok(cssEntries.length >= 5, 'themeLoader 的动态 CSS 条目变少了，对账口径要重看')
  const missing = cssEntries.filter((spec) => !entries.includes(spec))
  // @pin student-frontend/vite.config.js#*
  assert.deepEqual(missing, [], `themeLoader 会加载但没预热的 CSS：${missing.join(', ')}`)

  // 变异反证：已删除的旧文件必须判为断链。
  // @pin student-frontend/vite.config.js#*
  assert.equal(resolveLikeNode(VITE_CONFIG, './src/styles/theme-night.css'), null,
    'theme-night.css 已删，清单里再出现必须被判据抓住')
})
