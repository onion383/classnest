// V12-37 判据现状（折叠项复核）：核心逻辑已抽纯函数并 import 真跑（越界/代数/过滤/状态机等边界），源码正则只作接线旁证；DOM/Electron 运行时无法在纯 Node 单测挂载的，按文本防回退明确标注，不伪装行为判据。
// =========================================================================
// ai-bulk-gate.test.js —— 完全权限下的「大批量改动」闸门
//
// 原缺陷：permissionMode='full' 时提案在流结束就自动执行，删 1 行与删 50 行
//   待遇相同，界面上一个字都不问；单次提问可删 50 条（propose_delete_many 上限），
//   多问几轮就能把整个班清空。写提案工具自己的说明写着「此调用不会真的改数据」，
//   而完全权限把这个承诺绕过了。
//
// 修法：超过 BULK_CONFIRM_ROWS 的提案不自动执行，置 needConfirm 退回待确认卡；
//   needConfirm 随过程块落库，刷新后待确认状态不丢。整库还原（不可撤销）一律确认。
//
// 判据分两层：
//   [行为] 用 loadBundledEsm 加载真模块跑真函数，每条配变异反证；
//   [接线] 扫源码确认「拦下来 → 落库 → 卡片显示」三段没断，每条配变异反证。
// =========================================================================
const test = require('node:test')
const assert = require('node:assert/strict')
const { read, loadBundledEsm } = require('#testjs/units/_mechanism.cjs')

const SCALE = 'student-frontend/src/composables/ai/aiProposalScale.js'
const CHAT = 'student-frontend/src/composables/ai/aiChat.js'
const CONVERSATIONS = 'student-frontend/src/composables/ai/aiConversations.js'
const COMPOSER = 'student-frontend/src/components/ai/AiComposer/AiComposer.vue'

// ---- 构造各类提案形状（与后端 tools.js 里 proposal 字段一致）----
const delMany = (n) => ({ operation: 'delete', batch: true, table: 'students', data: { ids: Array.from({ length: n }, (_, i) => i + 1) } })
const addMany = (n) => ({ operation: 'add', batch: true, table: 'students', data: { rows: Array.from({ length: n }, () => ({ 姓名: 'x' })) } })
const updMany = (n) => ({ operation: 'update', batch: true, table: 'leaves', data: { updates: Array.from({ length: n }, (_, i) => ({ id: i + 1, changes: {} })) } })
const batchOps = (total, deletes) => ({
  kind: 'batch_ops',
  ops: Array.from({ length: total }, (_, i) => ({ action: i < deletes ? 'delete' : 'update', table: 'students', data: {} })),
})

test('[行为] 单表批量：按 ids / rows / updates 长度算条数', async () => {
  const { proposalScale, needsManualConfirm } = await loadBundledEsm(SCALE)
  assert.deepEqual(proposalScale(delMany(50)), { rows: 50, deletes: 50, kind: 'delete' })
  assert.deepEqual(proposalScale(addMany(30)), { rows: 30, deletes: 0, kind: 'add' })
  assert.deepEqual(proposalScale(updMany(25)), { rows: 25, deletes: 0, kind: 'update' })
  // 阈值是「超过」而不是「达到」：正好 20 条仍自动执行
  assert.equal(needsManualConfirm(delMany(20)), false)
  assert.equal(needsManualConfirm(delMany(21)), true)
})

test('[行为] 跨表批量按 ops 条数算，并单独统计删除数', async () => {
  const { proposalScale, needsManualConfirm } = await loadBundledEsm(SCALE)
  assert.deepEqual(proposalScale(batchOps(25, 3)), { rows: 25, deletes: 3, kind: 'batch' })
  assert.equal(needsManualConfirm(batchOps(25, 0)), true)
  // 常见的「新增一个转学生」只有 3~5 项，不该被挡
  assert.equal(needsManualConfirm(batchOps(4, 0)), false)
})

test('[行为] 整块表写入不计条数，整库还原永远要确认', async () => {
  const { proposalScale, needsManualConfirm } = await loadBundledEsm(SCALE)
  // 座位表/课表是按 id 覆盖若干列，条数没有意义，靠卡里的表格预览判断
  assert.equal(needsManualConfirm({ kind: 'json', table: 'seat_table', id: 1, values: { seats: [] } }), false)
  // 还原会覆盖全部数据且不可撤销（原注释写着「须老师已确认」，全权限下却会自动跑）
  assert.equal(needsManualConfirm({ kind: 'snapshot_restore', snapshot: 's1' }), true)
  assert.equal(proposalScale(null).rows, 0)
  assert.equal(needsManualConfirm(null), false)
})

test('[行为] 单条写入不挡', async () => {
  const { needsManualConfirm } = await loadBundledEsm(SCALE)
  assert.equal(needsManualConfirm({ operation: 'delete', table: 'leaves', data: { id: 7 } }), false)
  assert.equal(needsManualConfirm({ operation: 'add', table: 'leaves', data: { 学号: '001' } }), false)
})

test('[行为] 提示文案区分「全删」与「混改」，未触发时为空', async () => {
  const { bulkConfirmNote } = await loadBundledEsm(SCALE)
  assert.match(bulkConfirmNote(delMany(50)), /将删除 50 条/)
  assert.match(bulkConfirmNote(batchOps(25, 3)), /将改动 25 条.*含删除 3 条/)
  assert.match(bulkConfirmNote({ kind: 'snapshot_restore', snapshot: 's1' }), /无法撤销/)
  assert.equal(bulkConfirmNote(delMany(3)), '', '没超阈值就不该冒提示')
})

// ---- 变异反证：判据必须真的约束行为，而不是永远为真 ----

test('[反证] 阈值比较被改坏后，大批量删除不再被拦', async () => {
  const real = await loadBundledEsm(SCALE)
  assert.equal(real.needsManualConfirm(delMany(50)), true)
  const broken = await loadBundledEsm(SCALE, (s) => s.replace('return proposalScale(p).rows > threshold', 'return false'))
  assert.equal(broken.needsManualConfirm(delMany(50)), false, '变异体仍判true，说明判据没约束力')
})

test('[反证] 删除分支不计条数时，删除提案会被判成 0 条', async () => {
  const real = await loadBundledEsm(SCALE)
  assert.equal(real.proposalScale(delMany(50)).rows, 50)
  const broken = await loadBundledEsm(SCALE, (s) => s.replace('const n = Array.isArray(d.ids) ? d.ids.length : 0', 'const n = 0'))
  assert.equal(broken.proposalScale(delMany(50)).rows, 0, '变异体仍算 50 条')
})

// ---- 接线守卫：拦下来 → 落库 → 卡片显示 ----

const GUARDS = [
  {
    name: '全权限自动执行前先过量级闸门',
    file: CHAT, src: () => read(CHAT),
    ok: (s) => /if \(needsManualConfirm\(last\.proposal\)\) \{/.test(s)
      && /last\.proposal\.needConfirm = true/.test(s)
      // 自动执行必须落在 else 分支：否则拦下来又照跑，闸门等于没写
      && /\} else \{\s*try \{\s*await ctx\.executeProposal\(last\)/.test(s),
    mutate: (s) => s.replace('} else {\n            try {\n              await ctx.executeProposal(last)', '}\n            try {\n              await ctx.executeProposal(last)'),
  },
  {
    name: '闸门命中后把待确认状态落库（刷新不丢）',
    file: CHAT, src: () => read(CHAT),
    ok: (s) => /last\.proposal\.needConfirmRows = Number\.isFinite\(scale\.rows\) \? scale\.rows : 0/.test(s)
      && /await ctx\.updateMessage\(last\._id, last\.content \|\| '', ctx\._buildProc\(last\)\)/.test(s),
    mutate: (s) => s.replace("await ctx.updateMessage(last._id, last.content || '', ctx._buildProc(last))", 'void 0'),
  },
  {
    name: '待确认卡在完全权限下也要认 needConfirm',
    file: CONVERSATIONS, src: () => read(CONVERSATIONS),
    ok: (s) => /AI_PERMISSION_FULL && p\.kind !== 'skill' && !p\.needConfirm\) return null/.test(s),
    mutate: (s) => s.replace("&& !p.needConfirm) return null", ') return null'),
  },
  {
    name: '确认卡上写明「为什么停下来」',
    file: COMPOSER, src: () => read(COMPOSER),
    ok: (s) => /v-if="pendingProposal\.needConfirm"/.test(s) && /bulkConfirmNote\(pendingProposal\)/.test(s),
    mutate: (s) => s.replace('v-if="pendingProposal.needConfirm"', 'v-if="false"'),
  },
]

for (const g of GUARDS) {
  test(`[接线] ${g.name}`, () => {
    const src = g.src()
    assert.ok(g.ok(src), `${g.file} 缺少${g.name}的接线`)
    // 变异反证：把守护改坏后同一判据必须判红，避免「永远为真」的假绿
    const broken = g.mutate(src)
    assert.notEqual(broken, src, '变异体未生效（replace 没命中）')
    assert.ok(!g.ok(broken), `变异体仍被判绿：${g.name} 的判据没有实际约束力`)
  })
}
