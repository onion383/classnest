// V10-U02-01 已结案：变异反证抽真函数体 + 假依赖回放；静态源码判据只作旁证。
// // 行为归属：维度详情加载失败后的命名污染需真后端 + UI，由 GUI 联调覆盖；本文件钉 selectDim 返回值与 applyAddDimNames 前置校验的接线。
// =========================================================================
// group-dim-naming-guard.test.js —— 维度详情加载失败自动命名改错旧维度（3-8 / #51）
//
// 原缺陷：submitAddDim 里 await selectDim(data.id) 后直接 applyAddDimNames，但 selectDim
// 加载失败时 active 仍是旧维度 → applyAddDimNames 读旧维度 groups 去改名，污染旧记录。
// 修法：selectDim 返回成功状态；submitAddDim 据此决定是否 apply；applyAddDimNames
// 命名前校验 current.id === dimId。
//
// 判据：源码接线 + 变异反证。
// =========================================================================
const test = require('node:test')
const { abs } = require('#testjs/paths')
const { extractFunctionDecl } = require('#testjs/units/_mechanism.cjs')
const assert = require('node:assert/strict')
const fs = require('node:fs')

const src = fs.readFileSync(abs('student-frontend/src/views/GroupManageView.vue'), 'utf8')

function bodyOf(name, source = src) {
  // 按 AST 取：旧的 indexOf('\n}') 在函数缩进后（<script setup> 里）返回 -1，
  // slice(i, -1) 把几乎整份文件当成函数体，判据会跨函数命中。
  return extractFunctionDecl(source, name)
}

test('selectDim 成功/失败/过期都返回状态', () => {
  const b = bodyOf('selectDim')
  assert.match(b, /return true/, '成功要返回 true')
  assert.ok((b.match(/return false/g) || []).length >= 2, '过期 + 失败两条路径都要返回 false')
})

test('submitAddDim 据 selectDim 结果决定是否自动命名', () => {
  const b = bodyOf('submitAddDim')
  assert.match(b, /if \(await selectDim\(data\.id\)\) await applyAddDimNames\(data\.id\)/,
    '详情加载失败时不能自动命名')
})

test('applyAddDimNames 命名前校验当前维度是目标维度', () => {
  const b = bodyOf('applyAddDimNames')
  assert.match(b, /String\(current\.id\) !== String\(dimId\)/, '未校验当前维度归属')
  assert.match(b, /const current = active\.value\?\.dimension/, '未取当前维度详情')
})

test('变异反证：真跑去掉维度校验/加载状态判断的源码，旧维度确实被改名', async () => {
  const mutated = src
    .replace(/if \(!current \|\| String\(current\.id\) !== String\(dimId\)\) return;/, '/* 去掉校验 */')
    .replace('if (await selectDim(data.id)) await applyAddDimNames(data.id);', 'await selectDim(data.id); await applyAddDimNames(data.id);')
  assert.ok(mutated !== src, '变异没匹配到守卫')

  const applied = []
  const rename = new Function('addDimForm', 'active', 'buildGroupNames', 'applyGroupNames', 'selectDim',
    `${bodyOf('applyAddDimNames', mutated)}\nreturn applyAddDimNames;`)(
    { name_rule: 'prefix', name: '组', group_count: 3 },
    { value: { dimension: { id: 99 }, groups: [{ id: 'g1' }, { id: 'g2' }] } },
    () => ['一组', '二组'],
    async (groups, names) => applied.push([groups, names]),
    async () => true,
  )
  await rename(7)
  assert.equal(applied.length, 1, '去掉校验后真的把旧维度 99 的组改名了 —— 判据必须抓到')

  const called = []
  const submit = new Function('addDimForm', 'api', 'showAddDim', 'success', 'error', 'selectDim', 'applyAddDimNames',
    `${bodyOf('submitAddDim', mutated)}\nreturn submitAddDim;`)(
    { name: '新维度', members_per_group: 0, group_count: 0 },
    async () => ({ id: 7 }),
    { value: false }, () => {}, (m) => { throw new Error(m) },
    async () => false,
    async (id) => called.push(id),
  )
  await submit()
  assert.deepEqual(called, [7], '详情加载失败后仍真的调用了自动命名 —— 判据必须抓到')
})

// ---- B-004：selectDim / applyAddDimNames 从静态正则升级为真跑行为回放 ----
test('B-004 行为回放：selectDim 过期响应丢弃、成功更新、失败返回 false', async () => {
  const decl = bodyOf('selectDim')
  const run = (delay = 0, fail = false) => {
    const state = { activeDimId: { value: '' }, dimensions: { value: [] }, active: { value: null } }
    const seq = { value: 0 }
    const errs = []
    const factory = new Function('dimDetailSeq', 'activeDimId', 'api', 'dimensions', 'active', 'error',
      `${decl}\nreturn selectDim;`)
    // dimDetailSeq 用闭包变量模拟：用对象包一层不便（源码是 ++），改用 getter/setter 不行；
    // 直接传一个可变数字，借函数外层再包一层完成 ++ 语义。
    let detailSeq = seq.value
    const wrapped = new Function('api', 'activeDimId', 'dimensions', 'active', 'error',
      `let dimDetailSeq = 0;\n${decl}\nreturn { selectDim, bump: () => ++dimDetailSeq };`)
    const inst = wrapped(
      () => new Promise((res, rej) => setTimeout(() => fail ? rej(new Error('boom')) : res({
        dimensions: [{ id: 1 }], dimension: { id: 7 }, groups: [{ id: 'g1' }],
      }), delay)),
      state.activeDimId, state.dimensions, state.active, (m) => errs.push(m),
    )
    return { inst, state, errs }
  }
  // 成功：状态更新，返回 true
  const s = run(0)
  assert.equal(await s.inst.selectDim(7), true)
  assert.deepEqual(s.state.active.value.dimension, { id: 7 })
  // 过期：发起后立刻 bump 代次，响应回来应丢弃
  const o = run(20)
  const p = o.inst.selectDim(7)
  o.inst.bump()
  assert.equal(await p, false, '过期响应必须丢弃')
  assert.equal(o.state.active.value, null, '过期响应不能写状态')
  // 失败：返回 false 并提示
  const f = run(0, true)
  assert.equal(await f.inst.selectDim(7), false)
  assert.equal(f.errs.length, 1)
})

test('B-004 行为回放：当前维度不是目标维度时不改名（防写错维度）', async () => {
  const decl = bodyOf('applyAddDimNames')
  const run = (currentId) => {
    const applied = []
    const selected = []
    const factory = new Function('addDimForm', 'active', 'buildGroupNames', 'applyGroupNames', 'selectDim',
      `${decl}\nreturn applyAddDimNames;`)
    const fn = factory(
      { name_rule: 'prefix', name: '组', group_count: 3 },
      { value: { dimension: { id: currentId }, groups: [{ id: 'g1' }, { id: 'g2' }] } },
      () => ['一组', '二组'],
      async (groups, names) => applied.push([groups, names]),
      async (id) => selected.push(id),
    )
    return fn(7).then(() => applied)
  }
  assert.deepEqual(await run(99), [], '当前是旧维度 99 时不能给新维度 7 改名')
  assert.deepEqual(await run(7), [[[{ id: 'g1' }, { id: 'g2' }], ['一组', '二组']]], '当前就是目标维度才改名')
})
