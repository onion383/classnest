// =========================================================================
// V11 · F 类「入参与字段校验」统一判据
//
// 病根：上限/白名单/类型归一漏在个别路由与列 —— 小组名不设长、reorder ids 不过滤、
// 点名日期非法静默退化为「无人请假」、导出条目数无上限、cadres 两列没规则。
// 收口到三处单源：utils/inputRules.js（请求入口）、COLUMN_RULES（列级）、
// businessRules.validateRow（跨行引用）。scrypt 上界与 Windows 保留名各一处。
// =========================================================================
const test = require('node:test')
const assert = require('node:assert/strict')
const path = require('node:path')
const { pathToFileURL } = require('node:url')
const { abs, read } = require('#testjs/paths')
const { createBackendDb } = require('#testjs/units/_db-express-fixture.cjs')
const { extractFunctionInner } = require('#testjs/units/_mechanism.cjs')

const fx = createBackendDb({ label: 'input-rules' })
test.after(() => fx.close())

const { shortName, positiveIds, dayParam, assertEntryLimit, MAX_SHORT_NAME, MAX_ZIP_ENTRIES } =
  require('../../../student-backend/utils/inputRules')
const { sanitizeField, COLUMN_RULES } = require('../../../student-backend/services/sanitize')
const { assertCadreParent, assertCadreTree, ValidationError } = require('../../../student-backend/services/businessRules')
const { normalizeScryptParams, SCRYPT_PARAMS } = require('../../../student-backend/dbManager/dbManager.base')

test('入口规则真跑：短名清洗+截断、id 列表正整数/去重/上限、严格日期、条目上限', () => {
  assert.equal(shortName('  张三\u0000  ', '小组'), '张三')
  assert.equal(shortName('x'.repeat(200), '小组').length, MAX_SHORT_NAME)
  assert.equal(shortName('', '小组', '默认'), '默认')
  assert.deepEqual(positiveIds(['1', 2, '03']), [1, 2, 3])
  for (const bad of [[0], [-1], [1.5], ['abc'], [1, 1], [], '1']) {
    assert.throws(() => positiveIds(bad), /ids/, `应拒绝 ${JSON.stringify(bad)}`)
  }
  assert.throws(() => positiveIds(Array.from({ length: 2001 }, (_, i) => i + 1)), /不能超过/)
  assert.equal(dayParam(''), '')
  assert.equal(dayParam('2026-12-01'), '2026-12-01')
  for (const bad of ['2026-13-45', '2026/12/01', '2026-2-3', 'abc', '2026-12-01T00:00']) {
    assert.throws(() => dayParam(bad), /YYYY-MM-DD|有效日期/, `应拒绝 ${bad}`)
  }
  assert.equal(assertEntryLimit([1, 2]), 2)
  assert.throws(() => assertEntryLimit(Array(MAX_ZIP_ENTRIES + 1).fill(1)), /不能超过/)
})

test('cadres 列级规则：负数/小数/非数值被拒，0 与正整数放行', () => {
  assert.ok(COLUMN_RULES.cadres, 'cadres 必须进规则表，AI 整块写入才受管')
  for (const col of ['max_count', 'parent_id']) {
    assert.equal(sanitizeField(3, 'cadres', col), 3)
    assert.equal(sanitizeField(0, 'cadres', col), 0)
    for (const bad of [-1, 1.5, 'abc']) {
      assert.throws(() => sanitizeField(bad, 'cadres', col), /字段/, `${col} 不应接受 ${bad}`)
    }
  }
})

test('职务父引用纯函数：顶级放行、悬挂父/自引用/成环被拒', () => {
  const rows = [{ id: 1, parent_id: 0 }, { id: 2, parent_id: 1 }, { id: 3, parent_id: 2 }]
  assert.doesNotThrow(() => assertCadreParent(0, 4, rows), '0 是顶级哨兵')
  assert.doesNotThrow(() => assertCadreParent(2, 4, rows))
  assert.throws(() => assertCadreParent(99, 4, rows), /不存在/)
  assert.throws(() => assertCadreParent(2, 2, rows), /成环/)
  assert.throws(() => assertCadreParent(1, 3, [{ id: 1, parent_id: 3 }, { id: 3, parent_id: 1 }]), /成环/)
  assert.throws(() => assertCadreParent(-1, 4, rows), ValidationError)
})

test('V11.2-03 真跑：整表验环——正常树放行、批量互改成环/悬空被拒', () => {
  // @pin student-backend/services/businessRules.js#assertCadreTree
  assert.doesNotThrow(() => assertCadreTree([
    { id: 1, parent_id: 0 }, { id: 2, parent_id: 1 }, { id: 3, parent_id: 2 },
  ]), '正常树必须放行')
  assert.throws(() => assertCadreTree([
    { id: 1, parent_id: 2 }, { id: 2, parent_id: 1 },
  ]), /成环/, 'A→B、B→A 互指必须在提交前抓到')
  assert.throws(() => assertCadreTree([
    { id: 1, parent_id: 0 }, { id: 2, parent_id: 99 },
  ]), /不存在/, '悬空父也要抓')
})

test('V11.2-03 变异反证：去掉整表验环后互指环不再被抓', () => {
  const { read, extractFunctionInner } = require('#testjs/units/_mechanism.cjs')
  const src = read('student-backend/services/businessRules.js')
  const LINE = '      if (seen.has(cur)) throw new ValidationError(`职务上级关系成环（id=${cur}）`);'
  const mutated = src.replace(LINE, '      /* 去掉成环判断 */;')
  assert.notEqual(mutated, src, '变异锚点没命中')
  // 抽变异后的函数体真跑，不 require 整个模块（避免其顶层副作用）。
  // 给 while 加步数上限：变异版去掉成环判断后 A↔B 会无限循环，这里让它走完 10 步退出，
  // 正是「漏判」的表现——不是抛错，而是绕圈直到溢出。
  const runTree = (source) => {
    let body = extractFunctionInner(source, 'assertCadreTree')
    body = body.replace('while (cur !== 0) {', 'while (cur !== 0) { if (--__guard <= 0) return;')
    const fn = new Function('ValidationError',
      `return function assertCadreTree(rows) { let __guard = 10;\n${body}\n};`)(ValidationError)
    return fn
  }
  assert.doesNotThrow(() => runTree(mutated)([
    { id: 1, parent_id: 2 }, { id: 2, parent_id: 1 },
  ]), '去掉成环判断后互指环必须漏判（判据真跑抓到）')
  assert.throws(() => runTree(src)([
    { id: 1, parent_id: 2 }, { id: 2, parent_id: 1 },
  ]), /成环/, '原版必须抓到（对照）')
})

test('V11.2-03 接线：两个批量事务提交前都调用 assertCadreTree', () => {
  // @pin student-backend/services/businessRules.js#assertCadreTree
  const AI = read('student-backend/routes/ai/ai.dataRoutes.js')
  const MCP = read('student-backend/services/mcpProposalExec.js')
  const CALL = 'assertCadreTree(aiStore.listCadresForCycleCheck())'
  assert.ok(AI.includes(CALL), 'AI 批量事务末尾必须整表验环')
  assert.ok(MCP.includes(CALL), 'MCP 批量事务末尾必须整表验环')
  const brokenAI = AI.replace(CALL, '/* no tree check */')
  assert.ok(!brokenAI.includes(CALL), '抹掉接线后判据必须变红')
})

test('scrypt 参数：默认参数仍可用，恶意大参数退回默认且内存有硬顶', () => {
  const d = normalizeScryptParams({ N: SCRYPT_PARAMS.N, r: SCRYPT_PARAMS.r, p: SCRYPT_PARAMS.p })
  assert.equal(d.N, SCRYPT_PARAMS.N)
  assert.equal(d.maxmem, 256 * 1024 * 1024)
  for (const bad of [{ N: 1 << 25, r: 8, p: 1 }, { N: 131072, r: 64, p: 1 }, { N: 131072, r: 8, p: 32 }]) {
    const got = normalizeScryptParams(bad)
    assert.equal(got.N, SCRYPT_PARAMS.N, '超限应退回默认，不是照单全收')
  }
  const max = normalizeScryptParams({ N: 1 << 18, r: 16, p: 4 })
  assert.ok(max.maxmem <= 512 * 1024 * 1024, 'maxmem 必须有硬顶')
})

test('Windows 保留设备名：ESM 真跑 sanitizeFileName', async () => {
  const url = pathToFileURL(path.join(abs('student-frontend'), 'src/utils/fileName.js')).href
  const { sanitizeFileName } = await import(url)
  for (const bad of ['CON', 'con.txt', 'COM1', 'LPT9.csv', 'AUX']) {
    const out = sanitizeFileName(bad)
    assert.notEqual(out.toLowerCase().replace(/\.[^.]*$/, ''), bad.toLowerCase().replace(/\.[^.]*$/, ''),
      `${bad} 不能原样落盘`)
  }
  assert.equal(sanitizeFileName('正常名单.txt'), '正常名单.txt')
})

test('接线：五处入口都调统一规则，不再各写一份', () => {
  const pairs = [
    ['student-backend/routes/scores.js', /strictShortName\(body\.group_name/],
    ['student-backend/routes/groupManage.js', /strictShortName\(req\.body && req\.body\.name|strictShortName\(it && it\.name/],
    ['student-backend/routes/leaves.js', /positiveIds\(req\.body && req\.body\.ids\)/],
    ['student-backend/services/rollcallCandidates.js', /dayParam\(opts\.date\)/],
    ['student-backend/routes/dataExport.js', /assertEntryLimit\(entries\)/],
  ]
  for (const [rel, re] of pairs) {
    // @pin student-backend/utils/inputRules.js#shortName
    assert.match(read(rel), re, `${rel} 未接统一规则`)
  }
})

test('[变异反证] positiveIds 放开 0：真跑变异函数 → 非法 id 被放行，判据红', () => {
  const REL = 'student-backend/utils/inputRules.js'
  const anchor = '!Number.isInteger(n) || n <= 0'
  assert.ok(read(REL).includes(anchor), 'id 校验锚点变了，同步改变异')
  const { loadMutated } = require('#testjs/units/_mechanism.cjs')
  const mut = loadMutated(REL, (s) => s.replace(anchor, '!Number.isInteger(n) || n < 0'))
  // @pin student-backend/utils/inputRules.js#positiveIds
  assert.deepEqual(mut.positiveIds([0, 2]), [0, 2], '变异体放行了 0 —— 正是修复前的 bug')
})

test('[变异反证] 自引用守卫摘掉：真跑变异函数 → 自己当自己的上级被放行，判据红', () => {
  const REL = 'student-backend/services/businessRules.js'
  const anchor = 'if (self) seen.add(self);'
  assert.ok(read(REL).includes(anchor), '自引用锚点变了，同步改变异')
  const { loadMutated } = require('#testjs/units/_mechanism.cjs')
  const mut = loadMutated(REL, (s) => s.replace(anchor, 'if (false) seen.add(self);'))
  const rows = [{ id: 1, parent_id: 0 }, { id: 2, parent_id: 1 }]
  // @pin student-backend/services/businessRules.js#assertCadreParent
  assert.doesNotThrow(() => mut.assertCadreParent(2, 2, rows), '变异体放行了自引用 —— 正是修复前的 bug')
})
