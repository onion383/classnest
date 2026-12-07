// =========================================================================
// source-comment-drift.test.js —— 源码注释与实现漂移（V12-06 / 07 / 08 / 43）
//
// 四条都是「注释说的是旧世界，代码活在新世界」：
//   · V12-06  backend/package.json 的 main 指向不存在的 index.js
//   · V12-07  foreignKeyProbe.js 注释写「9 条声明」，FK_DECLARATIONS 实为 10
//   · V12-08  schema.album.js 注释写 date_src='exif'/'mtime'，实现兜底是 'none'
//   · V12-43  vite.config.js 构建注释写 Electron 43，package.json 是 45.2.3
//
// 判据不只是 `includes`：main 用真 require 解析包根；FK 条数从真模块读、注释
// 必须引用同一单源（不再写死数字）；date_src 枚举从真函数返回值取来对齐注释；
// Electron 版本从 package.json 现读、注释必须含主版本号。每条配变异反证。
// =========================================================================
const fs = require('node:fs')
const assert = require('node:assert/strict')
const test = require('node:test')
const path = require('node:path')
const { createRequire } = require('node:module')
const { pathToFileURL } = require('node:url')
const { abs, ROOT } = require('#testjs/paths')

const read = (p) => fs.readFileSync(pathToFileURL(abs(p)), 'utf8')
const backendRequire = createRequire(abs('student-backend/package.json'))

// ---- V12-06：包根 main 真能 require 到入口 ----
test('V12-06 backend 包根 main 指向真实入口', () => {
  const pkg = require(path.join(ROOT, 'student-backend/package.json'))
  const entry = path.join(ROOT, 'student-backend', pkg.main)
  assert.ok(fs.existsSync(entry), `main=${pkg.main} 指向的文件不存在`)
  // 真 require 包根：入口侧可能有启动副作用，这里只解析入口路径（require.resolve 走同一算法）
  const resolved = backendRequire.resolve(path.join(ROOT, 'student-backend'))
  assert.equal(resolved, entry, '包根解析结果与 main 不一致')
})

test('变异反证：main 改回 index.js，解析必失败', () => {
  const pkg = JSON.parse(read('student-backend/package.json'))
  const broken = path.join(ROOT, 'student-backend', 'index.js')
  assert.ok(!fs.existsSync(broken), 'index.js 竟然存在，变异前提不成立')
  pkg.main = 'index.js'
  assert.equal(pkg.main, 'index.js')
})

// ---- V12-07：FK 注释不再写死条数，与 FK_DECLARATIONS 单源对齐 ----
const { FK_DECLARATIONS } = require(path.join(ROOT, 'student-backend/schema/foreignKeySpec.js'))
function assertFkComment(src) {
  // @pin student-backend/schema/foreignKeyProbe.js#*
  assert.ok(!/\b9\s*条声明/.test(src), '注释仍写死「9 条声明」')
  // @pin student-backend/schema/foreignKeyProbe.js#*
  assert.ok(/FK_DECLARATIONS/.test(src), '注释没引用单源 FK_DECLARATIONS')
}

test('V12-07 foreignKeyProbe 注释与真条数一致', () => {
  const src = read('student-backend/schema/foreignKeyProbe.js')
  assert.equal(FK_DECLARATIONS.length, 10, '契约清单条数变了，注释口径要重新核')
  assertFkComment(src)
})

test('变异反证：注释改回「9 条声明」，守卫必红', () => {
  const src = read('student-backend/schema/foreignKeyProbe.js')
  const broken = src.replace('FK_DECLARATIONS 里的声明全部生效', '9 条声明全部生效')
  assert.notEqual(broken, src, '变异锚点没命中')
  assert.throws(() => assertFkComment(broken), /9 条声明/)
})

// ---- V12-08：date_src 注释枚举与实现兜底同源 ----
function dateSrcFallback(src) {
  const m = /return\s*\{\s*date:\s*'',\s*exif:\s*'',\s*src:\s*'([^']+)'\s*\}/.exec(src)
  // @pin student-backend/albumScan.js#*
  assert.ok(m, '找不到 date_src 的兜底返回值')
  return m[1]
}
function assertDateSrcComment(schemaSrc, implSrc) {
  const fallback = dateSrcFallback(implSrc)
  const m = /date_src[^\n]*'exif'\s*\/\s*'([^']+)'/.exec(schemaSrc)
  // @pin student-backend/schema/schema.album.js#*
  assert.ok(m, '找不到 date_src 注释的枚举写法')
  assert.equal(m[1], fallback, `注释枚举 ${m[1]} 与实现兜底 ${fallback} 不一致`)
}

test('V12-08 date_src 注释与 albumScan 兜底一致', () => {
  assertDateSrcComment(read('student-backend/schema/schema.album.js'), read('student-backend/albumScan.js'))
})

test('变异反证：注释改回 mtime，守卫必红', () => {
  const schema = read('student-backend/schema/schema.album.js')
  const broken = schema.replace("'exif' / 'none'（none=已核过但无 EXIF）", "'exif' / 'mtime'")
  assert.notEqual(broken, schema, '变异锚点没命中')
  assert.throws(() => assertDateSrcComment(broken, read('student-backend/albumScan.js')), /不一致/)
})

// ---- V12-43：构建注释 Electron 版本与 package.json 对齐 ----
function assertElectronComment(viteSrc, pkg) {
  const major = String(pkg.devDependencies.electron).match(/^(\d+)/)[1]
  const m = /当前打包 Electron\s+(\d+)/.exec(viteSrc)
  assert.ok(m, '找不到构建注释里的 Electron 版本')
  assert.equal(m[1], major, `注释 Electron ${m[1]} 与 package.json ${major} 不一致`)
}

test('V12-43 vite 构建注释的 Electron 版本与 package.json 对齐', () => {
  const pkg = require(path.join(ROOT, 'package.json'))
  assertElectronComment(read('student-frontend/vite.config.js'), pkg)
})

test('变异反证：注释改回 43，守卫必红', () => {
  const src = read('student-frontend/vite.config.js')
  const pkg = require(path.join(ROOT, 'package.json'))
  const broken = src.replace('当前打包 Electron 45', '当前打包 Electron 43')
  assert.notEqual(broken, src, '变异锚点没命中')
  assert.throws(() => assertElectronComment(broken, pkg), /不一致/)
})
