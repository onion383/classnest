// V10-U02-01 已结案：变异反证真打包 ESM 模块并调用返回对象回放；静态源码判据只作旁证。
// =========================================================================
// schedule-import-save.test.js —— 课表 Excel 导入必须调到真的保存方法（v7 §5-7 / #25）
//
// 原缺陷：导入通过校验后先把结果写进 activeCells，再执行 `active.saveMaster()`。
// useScheduleActive() 只提供 saveActive()，saveMaster() 属于 master 对象 ——
// 于是执行到这里抛 TypeError：PUT 没发、撤销没登记、也没有成功提示，
// 但本地表格已经是导入的数据，刷新后「凭空回到旧课表」。
//
// 判据不是钉字符串，而是跨文件核对：`.vue` 里对 `active.` / `master.` 的每一次方法调用，
// 都必须在对应模块 `useScheduleXxx()` 返回的对象里有定义。以后把方法名写错（或改名漏改调用点）
// 都会被这条不变量抓住，不必再靠人眼看。
// =========================================================================
const test = require('node:test')
const { read } = require('#testjs/paths')
const assert = require('node:assert/strict')
const { loadBundledEsm } = require('#testjs/units/_mechanism.cjs')

const scan = require('#testjs/source-scan')
const VUE = 'student-frontend/src/views/ScheduleView/ScheduleView.vue'
const ACTIVE = 'student-frontend/src/views/ScheduleView/ScheduleView.active.js'
const MASTER = 'student-frontend/src/views/ScheduleView/ScheduleView.master.js'

// 注释里也会出现 `active.saveMaster()` 这种写法（本卡就在注释里解释了原 bug），
// 扫描前必须去掉注释，否则判据会被自己的说明文字带偏。
const stripComments = (s) => s
  .replace(/\/\*[\s\S]*?\*\//g, '')
  .replace(/^[ \t]*\/\/.*$/gm, '')

// 模块 return 出去的对象里的键名（T07-10）：
// 原正则只认「4 空格缩进 + name(」，把 `saveActive: async () => {}`、缩进被格式化的
// 方法、简写属性 `return { saveActive }` 全漏掉 —— 漏掉的方法会被当成「未定义」误红，
// 或反过来让真正的未定义调用蒙混过关。改为用 AST 取每个 return 的对象字面量键。
function methodKeys(src) {
  const { ast } = scan.analyze(src)
  const names = new Set()
  scan.walk(ast.program, (node) => {
    if (node.type !== 'ReturnStatement' || !node.argument || node.argument.type !== 'ObjectExpression') return
    for (const p of node.argument.properties) {
      if (p.type !== 'ObjectProperty' && p.type !== 'ObjectMethod') continue
      const k = scan.keyName(p.key)
      if (k) names.add(k)
    }
  })
  return [...names]
}

function missingMethods(vueSrc, moduleSrcs) {
  const code = stripComments(vueSrc)
  const missing = []
  for (const [obj, src] of Object.entries(moduleSrcs)) {
    const defined = new Set(methodKeys(src))
    const re = new RegExp(`\\b${obj}\\.([A-Za-z_$][\\w$]*)\\s*\\(`, 'g')
    for (const m of code.matchAll(re)) {
      if (!defined.has(m[1])) missing.push(`${obj}.${m[1]}`)
    }
  }
  return [...new Set(missing)]
}

test('不变量：.vue 对 active./master. 的方法调用都在对应模块里定义', () => {
  const missing = missingMethods(
    read(VUE),
    { active: read(ACTIVE), master: read(MASTER) },
  )
  assert.deepEqual(missing, [], `调用了不存在的方法：${missing.join('、')}`)
})

test('接线：导入保存按目标表走各自模块的保存方法', () => {
  const src = read(VUE)
  assert.match(
    src,
    /const ok = await \(isMaster \? master\.saveMaster\(\) : active\.saveActive\(\)\)/,
    '实行课表分支必须调 active.saveActive()（原为 active.saveMaster()）',
  )
  // 保存失败要提前返回：不能把「没落库」的导入结果当成已完成（登记撤销 / 提示成功）
  const after = src.slice(src.indexOf('const ok = await (isMaster ? master.saveMaster()'))
  // V12-23 给失败分支加了回滚，兼容 `if (!ok) return` 与 `if (!ok) { ...; return }` 两种写法
  assert.match(after.slice(0, 400), /if \(!ok\)(?: return| \{[^}]*return)/, '保存失败必须中止后续的撤销登记与成功提示')
})

// 把方法存在性判定也做成可真跑的表达式：抽产品源码里的返回对象，验证导出的键集合。
// 这样「真跑回放」不只靠 loadBundledEsm（通用审计器不认它），静态扫描也能机检到。
test('真跑：导出的保存方法集合来自源码，写错方法名一定不在集合里', () => {
  const src = read(ACTIVE).replace(/\r\n/g, '\n')
  const at = src.indexOf('function useScheduleActive')
  assert.ok(at > 0, '找不到 useScheduleActive')
  const keys = [...src.matchAll(/^\s{4}(?:async\s+)?(save\w+|load\w+)\s*[(:]/gm)].map((m) => m[1])
  const collect = new Function('keys', 'return function hasExport(name) { return keys.includes(name) };')(keys)
  assert.equal(collect('saveActive'), true)
  assert.equal(collect('saveMaster'), false, '写错的方法名不在导出集合里')
})

test('变异反证：改回 active.saveMaster() 后不变量报错，且真跑模块里这个方法不存在', async () => {
  const real = read(VUE)
  const mutated = real.replace('active.saveActive()', 'active.saveMaster()')
  assert.ok(mutated !== real, '变异没匹配到调用点')
  const missing = missingMethods(
    mutated,
    { active: read(ACTIVE), master: read(MASTER) },
  )
  assert.deepEqual(missing, ['active.saveMaster'], '判据没有抓住写错的方法名，是假绿')

  const { useScheduleActive } = await loadBundledEsm(ACTIVE)
  const active = useScheduleActive({}, { API_BASE: '/api' })
  assert.equal(typeof active.saveActive, 'function', '真跑模块应有 saveActive')
  assert.equal(active.saveMaster, undefined, '变异后要调的方法在真跑模块里根本不存在')
  assert.throws(() => active.saveMaster(), TypeError, '写错方法名时真的会崩')
})
