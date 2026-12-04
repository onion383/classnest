// =========================================================================
// deferred-route-gate.test.js —— 让路链（deferredLoaders）的「按需注册」门卫
//
// 背景（实测）：后端 listen 完立刻广播「就绪」，而 deferredLoaders 那 15 个路由是
// 一个 tick 挂一个。后端重启时页面停在 /seats、/undo 上会立刻重拉数据，撞上还没挂上的
// 前缀 → Express 默认 404。而 404 在客户端表示「接口不存在」，不会重试，
// 那块数据就一直是空的（实测：座位表撤销状态 status 连续 404）。
//
// 修法：每个让路步骤登记「前缀 → 挂载函数」，请求命中未挂载前缀时同步挂上再 next()。
// 本文件守四件事：
//   ① 每个步骤都登记了前缀，且与它内部 app.use 的前缀一致（防两边写歪）；
//   ② 门卫真的会在命中时挂载，且不吞请求；
//   ③ 前缀边界是「等值 + 前缀/」，/api/undo 不能误吞 /api/undoable；
//   ④ 登记函数幂等 + 挂完摘表（否则门卫每来一个请求就重复 app.use）。
// =========================================================================
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const { abs } = require('#testjs/paths')
const { analyze, walk } = require('#testjs/source-scan')
const { extractFunctionInner } = require('#testjs/units/_mechanism.cjs')

const APP = path.join(abs('student-backend'), 'app.js')
const read = (rel) => fs.readFileSync(rel ? path.join(abs('student-backend'), rel) : APP, 'utf8')

function arrayOf(ast, name) {
  let arr = null
  walk(ast.program, (n) => {
    if (n.type === 'VariableDeclarator' && n.id.type === 'Identifier' && n.id.name === name
      && n.init && n.init.type === 'ArrayExpression') arr = n.init
  })
  return arr
}

// 抽出 deferredStep 工厂真跑：它只碰一个 Map 和闭包，注入即可。
function loadDeferredStep(src = read()) {
  const body = extractFunctionInner(src, 'deferredStep')
  const pending = new Map()
  const fn = new Function('pendingDeferred', `return function deferredStep(prefix, mount) {${body}}`)(pending)
  return { deferredStep: fn, pending }
}

// 抽出「让路链门卫」中间件真跑（三个参数、体内引用 pendingDeferred 的那个）
function loadGate(src = read()) {
  const { ast, code } = analyze(src)
  let fnSrc = null
  walk(ast.program, (n) => {
    if (fnSrc || n.type !== 'CallExpression') return
    if (!n.callee || n.callee.type !== 'MemberExpression') return
    const arg = n.arguments[0]
    if (!arg || arg.type !== 'ArrowFunctionExpression' || arg.params.length !== 3) return
    const text = code.slice(arg.body.start, arg.body.end)
    if (text.includes('pendingDeferred')) fnSrc = code.slice(arg.start, arg.end)
  })
  assert.ok(fnSrc, '找不到让路链门卫（引用 pendingDeferred 的 app.use 中间件）')
  const gate = new Function('flushLateLoaders', 'LATE_PATH_PREFIXES', 'pendingDeferred', 'console', `return ${fnSrc}`)
  return (pending) => gate(null, [], pending, { error() {} })
}

test('[结构] 每个让路步骤都登记了前缀，且与内部 app.use 一致', () => {
  const { ast, code } = analyze(read())
  const arr = arrayOf(ast, 'deferredLoaders')
  assert.ok(arr && arr.elements.length >= 10, 'deferredLoaders 必须还在（15 个路由）')

  const seen = []
  for (const el of arr.elements) {
    assert.equal(el.type, 'CallExpression', '每个步骤都要包 deferredStep(...)，否则门卫不知道它没挂')
    assert.equal(el.callee && el.callee.name, 'deferredStep', '步骤必须走 deferredStep 登记')
    const prefix = el.arguments[0]
    assert.equal(prefix.type, 'StringLiteral', '登记的前缀必须是字面量')
    const mount = code.slice(el.arguments[1].start, el.arguments[1].end)
    assert.ok(mount.includes(`app.use('${prefix.value}'`),
      `${prefix.value} 的登记前缀与 app.use 写的不一致 —— 门卫会永远命中不到它`)
    seen.push(prefix.value)
  }
  assert.equal(new Set(seen).size, seen.length, '前缀不许重复（重复会让后者覆盖前者的挂载函数）')
  // 出事的就是这两个，钉住它们真的在这条链里
  for (const p of ['/api/undo', '/api/seats', '/api/leaves']) {
    assert.ok(seen.includes(p), `${p} 必须在让路链里（重启后立刻重拉的就是它）`)
  }
})

test('[行为] 命中未挂载前缀就同步挂上，且边界不吃相邻路径', () => {
  const { deferredStep, pending } = loadDeferredStep()
  const gate = loadGate()

  let undoCalls = 0
  let undoableCalls = 0
  deferredStep('/api/undo', () => { undoCalls++ })
  deferredStep('/api/undoable', () => { undoableCalls++ })
  const run = gate(pending)

  let nexted = 0
  const next = () => { nexted++ }

  // 子路径要命中 /api/undo，不能误命中 /api/undoable
  run({ path: '/api/undo/table/%E5%BA%A7%E4%BD%8D%E8%A1%A8/status' }, {}, next)
  assert.equal(undoCalls, 1, '命中前缀要立刻挂载，否则这条请求还是 404')
  assert.equal(undoableCalls, 0, '/api/undoable 不该被 /api/undo 的逻辑命中')
  assert.equal(nexted, 1, '门卫不许吞请求：挂完必须 next()')

  // 已经是别的路径：什么都不做
  run({ path: '/api/dashboard' }, {}, next)
  assert.equal(undoCalls, 1, '没命中不许乱挂')
  assert.equal(nexted, 2, '仍然要放行')
})

test('[行为] 登记函数幂等，挂完即摘表', () => {
  const { deferredStep, pending } = loadDeferredStep()
  let calls = 0
  const run = deferredStep('/api/seats', () => { calls++ })

  assert.equal(pending.has('/api/seats'), true, '登记后门卫要能查到')
  run()
  assert.equal(calls, 1)
  assert.equal(pending.has('/api/seats'), false, '挂完必须摘表，否则门卫每次请求都会再查一遍')

  // 链条自己跑到这一步时会再调一次 —— 必须空转，否则同一个路由被 app.use 两次
  run()
  assert.equal(calls, 1, '第二次调用必须空转（幂等）')
})

test('[变异反证] 去掉幂等守卫 / 摘表动作，上面的判据必须红', () => {
  const src = read()

  const noIdempotent = src.replace('    if (done) return;\n', '')
  assert.notEqual(noIdempotent, src, '变异未匹配：deferredStep 的幂等守卫写法变了')
  {
    const { deferredStep } = loadDeferredStep(noIdempotent)
    let calls = 0
    const run = deferredStep('/api/seats', () => { calls++ })
    run(); run()
    assert.equal(calls, 2, '变异生效：没有幂等守卫 → 路由会被重复挂载，原判据确实在防这件事')
  }

  const noDelete = src.replace('    pendingDeferred.delete(prefix);\n', '')
  assert.notEqual(noDelete, src, '变异未匹配：摘表语句变了')
  {
    const { deferredStep, pending } = loadDeferredStep(noDelete)
    const run = deferredStep('/api/seats', () => {})
    run()
    assert.equal(pending.has('/api/seats'), true,
      '变异生效：不摘表 → 表里永远留一条，门卫持续命中，原判据确实在防这件事')
  }
})
