// =========================================================================
// paths-root-probe.test.js —— 测试自举路径（_paths.cjs / _source-scan.cjs）
//
// 这两条锁的是「测试基础设施自己出错时能不能说清原因」：
//   · _paths.cjs 找不到项目根时，旧实现只抛一句「向上找不到项目根」，
//     在别人的机器上没法判断是跑错盘、还是目录名大小写不一致（V9-T01-01）；
//   · _source-scan.cjs 曾自己 path.resolve(__dirname,'..','student-frontend') 拼根，
//     绕过 _paths.cjs 的单一根探测，把文件挪一层就会指向错误的 parser（V9-T01-02）。
//
// 变异反证：把 _paths.cjs 里 throw 的诊断拼装删成单句，第一条红；
// 把 _source-scan.cjs 的根改回 `path.resolve(__dirname, '..')`，第四条红。
// =========================================================================
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')

const { ROOT, read, abs } = require('#testjs/paths')
// 真跑被测模块本身：别名入口（#testjs/paths）与直接 require 必须拿到同一个根，
// 否则下面这些「按 ROOT 拼路径」的判据扫的就不是产品实际使用的那棵树。
const pathsModule = require(abs('testjs/_paths.cjs'))

test('找不到项目根时：诊断列出每一层检查路径，而不是一句模糊错误', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cn-paths-'))
  try {
    const copy = path.join(dir, '_paths_copy.cjs')
    fs.copyFileSync(abs('testjs/_paths.cjs'), copy)
    assert.throws(
      () => require(copy),
      (err) => {
        assert.match(err.message, /已检查（自下而上）/, '要给出检查过的路径列表')
        assert.match(err.message, /大小写/, '要提示目录名大小写的坑')
        assert.ok(err.message.includes(dir), '要包含起始目录的真实路径')
        return true
      },
    )
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('ROOT 是真实路径：符号链接与大小写都按磁盘上的实际值归一', () => {
  // findRoot 先 realpathSync 再向上找，所以拿到的 ROOT 必须与 realpath 一致。
  // 不归一化时，同一份代码会算出两种 ROOT，abs() 拼出来的串与磁盘上的不是同一个。
  assert.equal(fs.realpathSync(ROOT), ROOT)
})

test('direct require 与 #testjs/paths 别名拿到同一个根（判据没扫错树）', () => {
  assert.equal(pathsModule.ROOT, ROOT, '两套入口算出不同 ROOT，按 ROOT 拼出来的判据全是空转')
  assert.equal(pathsModule.abs('testjs/_paths.cjs'), abs('testjs/_paths.cjs'))
})

test('_source-scan.cjs 走 _paths.cjs 的单一根探测，不再自己拼根', () => {
  const src = read('testjs/_source-scan.cjs')
  // @pin testjs/_paths.cjs#findRoot
  assert.match(src, /require\('\.\/_paths\.cjs'\)/, '根必须来自 _paths.cjs')
  // @pin testjs/_paths.cjs#findRoot
  assert.ok(!/path\.resolve\(__dirname/.test(src), '不许再用 __dirname 自己推算根（挪一层就错）')
  // @pin testjs/_paths.cjs#findRoot
  assert.ok(!/const FRONTEND = path\.resolve/.test(src), '旧的 FRONTEND 常量必须已经删掉')
})

test('_source-scan.cjs 仍能正常解析源码（改动后功能没退化）', () => {
  const { analyze, findFunction } = require('#testjs/source-scan')
  const { ast } = analyze('function a(x){ return x + 1 }')
  assert.ok(findFunction(ast, 'a'), '能从源码里找到具名函数')
})
