// V9 测试守卫批次：静态/副本变异判据为旁证；真行为覆盖见 logout-quiet-window.behavior.test.js 与 ai-read-scope-gate.test.js 的 loadMutated 范式。
// =========================================================================
// docs-counts.test.js —— 文档计数「唯一来源」的可写性与正确性（v6 · 5-3）
//
// 5-1 修掉的是「只检查有没有写」的假绿；这张卡要修「校验算一遍、人手抄一遍」的
// 二次漂移。判据落在 docs-counts.mjs 上：
//   ① 9 项计数都能从源码现算，且文档里确实有可替换的数字位置；
//   ② replaceCount 只替换捕获到的数字，前后缀原样保留、幂等；
//   ③ 文档结构变了（匹配不到）要返回 null，让 sync 报错而不是静默跳过。
// =========================================================================
const test = require('node:test')
const { abs } = require('#testjs/paths')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const { pathToFileURL } = require('node:url')

const urlOf = (rel) => pathToFileURL(abs(rel)).href

test('计数项全部能从源码现算，且每份文档都有可替换的计数位置', async () => {
  const { countExpectations, replaceCount } = await import(urlOf('testjs/tools/docs-counts.mjs'))
  // 故意用桩值而非真实路由数（V9-U03-04）：真实条数由 docs:verify 现算并校验，
  // 这里只验证「调用方传入的值被原样采用」，路由增减不该要求改测试。
  const routeCount = 12345
  const list = countExpectations(routeCount)
  // 20 项 = 原有 13 项 + V11.2-25/26 补的 7 个散落落点（概览/main README/entry/root-files/modules/frontend README）
  assert.equal(list.length, 20, '计数项数量变了就同步更新测试与文档')
  for (const e of list) {
    assert.ok(fs.existsSync(e.file), `${e.name} 的文档不存在：${e.file}`)
    assert.equal(typeof e.actual, 'number', `${e.name} 必须现算出数字`)
    const text = fs.readFileSync(e.file, 'utf8')
    // 结构检查：文档里能定位到数字，sync 才能改写（数值是否一致交给 docs:verify）
    assert.notEqual(replaceCount(text, e.re, e.actual), null, `${e.name} 找不到计数位置（文档结构变了吗）`)
  }
  assert.equal(list.find((e) => e.name === '后端路由数').actual, routeCount, '路由数必须用调用方传入的值')
  assert.notEqual(countExpectations(routeCount + 1).find((e) => e.name === '后端路由数').actual,
    routeCount, '换一个传入值就必须跟着变，不能再钉死某个具体数字')
})

test('replaceCount 只替换捕获到的数字，前后缀原样保留且幂等', async () => {
  const { replaceCount } = await import(urlOf('testjs/tools/docs-counts.mjs'))
  const text = '工具（`src/utils/`，48 个）与其它说明 48 处'
  const re = /工具（`src\/utils\/`，(\d+)\s*个）/
  const next = replaceCount(text, re, 49)
  assert.equal(next, '工具（`src/utils/`，49 个）与其它说明 48 处', '不能动到句子里其它同名数字')
  assert.equal(replaceCount(next, re, 49), next, '同值重复执行必须不变（幂等）')
})

test('匹配不到计数位置时返回 null（禁止静默跳过）', async () => {
  const { replaceCount } = await import(urlOf('testjs/tools/docs-counts.mjs'))
  assert.equal(replaceCount('文档结构变了', /共\s*(\d+)\s*个/, 3), null)
  assert.equal(replaceCount('', /共\s*(\d+)\s*个/, 3), null)
})


test('V11.2-25/26 变异反证：散落落点写回旧数（33/81）时必须被 docs:verify 抓到', async () => {
  const { countExpectations, replaceCount } = await import(urlOf('testjs/tools/docs-counts.mjs'))
  const list = countExpectations(1)
  // 每个新落点：把文档里的正确数字替换为旧数，闸的 replaceCount 必须能定位并改回
  const scattered = [
    ['概览-main 模块数', '33'],
    ['概览-utils 数', '81'],
    ['main README 表格数', '33'],
    ['entry 依赖模块数', '33'],
    ['root-files 模块数', '33'],
    ['modules 定位数', '33'],
    ['frontend README utils 数', '81'],
  ]
  for (const [name, stale] of scattered) {
    const e = list.find((x) => x.name === name)
    assert.ok(e, `计数表里缺 ${name}`)
    const text = fs.readFileSync(e.file, 'utf8')
    const current = e.re.exec(text)
    assert.ok(current, `${name} 的正则没匹配到文档（闸空转）`)
    // 用闸自己的 replaceCount 写回旧数，再确认闸会判「文档 != 源码」
    const drifted = replaceCount(text, e.re, Number(stale))
    assert.notEqual(drifted, text, `${name} 变异没生效`)
    const after = e.re.exec(drifted)
    assert.equal(Number(after[1]), Number(stale), `${name} 旧数应能被读出（这样 verify 才会红）`)
  }
})
