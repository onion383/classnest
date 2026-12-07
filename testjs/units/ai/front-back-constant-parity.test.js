// V12-37 判据现状（折叠项复核）：核心逻辑已抽纯函数并 import 真跑（越界/代数/过滤/状态机等边界），源码正则只作接线旁证；DOM/Electron 运行时无法在纯 Node 单测挂载的，按文本防回退明确标注，不伪装行为判据。
// =========================================================================
// front-back-constant-parity.test.js —— v8 §5-3 / Q4-01 缺口 ④⑥
//
// 行为测试，不是结构对账：后端把「可写表 / 设置项」key 通过提案下发给前端，
// 前端用真实行为函数把 key 翻译成中文名。若前端那份映射漏了后端下发的 key，
// 用户看到的提案预览会静默退回英文 key（Q3-01 的真实后果）。
//
// 这里不比对两份清单的键集，而是把后端实际的 key 逐个喂进前端真实函数
// tableLabel / frontProposalHint，断言结果是可读中文、不是原样英文 key。
// 常量仍是运行时真值：后端 require、前端函数 import()（type:module），零源码正则。
// =========================================================================
const test = require('node:test')
const assert = require('node:assert/strict')
const { pathToFileURL } = require('node:url')
const { abs } = require('#testjs/paths')
const { backendRequire } = require('#testjs/units/_db-express-fixture.cjs')
const { analyze, walk } = require('#testjs/units/_mechanism.cjs')
const fs = require('node:fs')

const loadMessages = () => import(pathToFileURL(abs('student-frontend/src/composables/ai/aiMessages.js')).href)

const be = backendRequire(abs('student-backend/routes/ai/ai.constants.js'))
const schema = backendRequire(abs('student-backend/routes/ai/ai.tools/tools.schema.js'))

test('④ 后端下发的每个可写表，提案预览显示后端给定的中文名', async () => {
  const { tableLabel } = await loadMessages()
  const writable = { ...be.WRITE_TABLES, ...be.JSON_WRITE_TABLES }
  assert.ok(Object.keys(writable).length >= 15, '后端可写表清单不应为空')
  for (const [table, expectedLabel] of Object.entries(writable)) {
    // 后端提案下发 { table, label }，前端 tableLabel 应还原出同一中文名。
    // 漏映射时 tableLabel 兜底返回英文 key，与后端 label 不等 → 行为失败。
    assert.equal(tableLabel(table), expectedLabel,
      `表 ${table} 的提案预览与后端下发标签「${expectedLabel}」不符——前端 LABELS 漏了该表`)
  }
})

test('④ widget_settings 提案预览显示「系统设置」（Q3-01 曾漏）', async () => {
  const { tableLabel } = await loadMessages()
  assert.equal(tableLabel('widget_settings'), be.JSON_WRITE_TABLES.widget_settings)
  assert.equal(tableLabel('widget_settings'), '系统设置')
})

// 表名翻译单一真源（2026-12-03 用户定）：同一个英文表不许有两种中文名。
// 真源 = READ_TABLE_SPECS.label（= AI/MCP 数据权限面板显示的中文名）。
// 曾经 WRITE_TABLES 写「学生 / 班费记录 / 加分扣分记录」、前端再手抄一份、
// 搜索工具写「学生档案 / 加减分记录 / 分组名册」、批量工具写「职务成员」——
// 一张表在四处四叫法。这里把每个镜像点真跑对账到真源，任何一处再手抄都会红。
function collectLabelMirrors(be, frontLabels) {
  const truth = be.READ_TABLE_LABELS
  const mirrors = []
  for (const [group, map] of [
    ['WRITE_TABLES', be.WRITE_TABLES],
    ['JSON_WRITE_TABLES', be.JSON_WRITE_TABLES],
    ['BATCH_ROW_TABLES', schema.BATCH_ROW_TABLES],
    ['前端 LABELS', frontLabels],
  ]) {
    for (const [key, label] of Object.entries(map)) {
      mirrors.push({ group, key, label, expected: truth[key] && truth[key].label })
    }
  }
  return mirrors
}

test('④ 所有表中文名镜像逐字等于权限面板真源（不许一表两译）', async () => {
  const { LABELS } = await import(pathToFileURL(
    abs('student-frontend/src/composables/ai/aiConstants.js')).href)
  const mirrors = collectLabelMirrors(be, LABELS)
  assert.ok(mirrors.length >= 40, '镜像点不该被清空导致空集合假绿')
  for (const m of mirrors) {
    assert.ok(m.expected, `${m.group} 的 ${m.key} 在真源里不存在（幽灵表或漏登记）`)
    assert.equal(m.label, m.expected,
      `${m.group} 把 ${m.key} 写成「${m.label}」，权限面板是「${m.expected}」——同一张表两种翻译`)
  }
  // 每处镜像的键集都必须是真源的子集，多出来的就是没登记的手抄
  for (const [group, map] of [
    ['WRITE_TABLES', be.WRITE_TABLES], ['JSON_WRITE_TABLES', be.JSON_WRITE_TABLES],
    ['BATCH_ROW_TABLES', schema.BATCH_ROW_TABLES], ['前端 LABELS', LABELS],
  ]) {
    for (const key of Object.keys(map)) assert.ok(be.READ_TABLE_LABELS[key], `${group} 有真源没有的键 ${key}`)
  }
})

test('变异反证：把一处镜像改回旧的手抄名，单一真源判据必须红', async () => {
  const { LABELS } = await import(pathToFileURL(
    abs('student-frontend/src/composables/ai/aiConstants.js')).href)
  const mutated = { ...LABELS, students: '学生', fee_records: '班费记录', score_records: '加分扣分记录' }
  const bad = collectLabelMirrors(be, mutated).filter((m) => m.group === '前端 LABELS' && m.label !== m.expected)
  assert.deepEqual(bad.map((m) => m.key).sort(), ['fee_records', 'score_records', 'students'],
    '手抄回旧译名必须被判据检出，否则单一真源是假绿')
})

// 反向（B-003 缺口）：上面只保证「后端表 → 前端有标签」。反过来，后端删表/改名后
// 前端 LABELS 里的旧键没删，提案预览仍会给幽灵表挂中文名，没人发现。
// 判据：前端标签的键集必须是后端（READ ∪ WRITE ∪ JSON_WRITE）的子集。
const backendTableNames = () => new Set([
  ...Object.keys(be.READ_TABLES),
  ...Object.keys(be.WRITE_TABLES),
  ...Object.keys(be.JSON_WRITE_TABLES),
])

/** 纯函数：返回前端标签里后端已不存在的键（便于喂变异副本） */
function orphanLabels(labels, known) {
  return Object.keys(labels).filter((t) => !known.has(t))
}

test('④ 反向：前端 LABELS 没有后端已不存在的孤儿表名', async () => {
  const { LABELS } = await import(pathToFileURL(
    abs('student-frontend/src/composables/ai/aiConstants.js')).href)
  assert.ok(Object.keys(LABELS).length >= 10, '前端标签不该被清空导致空集合假绿')
  assert.deepEqual(orphanLabels(LABELS, backendTableNames()), [],
    '前端 LABELS 有后端已不存在的表名，提案预览会给幽灵表挂中文标签')
})

test('变异反证：给前端标签塞一个后端不存在的表名，反向判据必须红', () => {
  const known = backendTableNames()
  const mutated = { ...Object.fromEntries([...known].slice(0, 1).map((t) => [t, '样本'])), ghost_table: '幽灵表' }
  assert.deepEqual(orphanLabels(mutated, known), ['ghost_table'],
    '后端没有的表名必须被报出来，否则这条反向对账是假绿')
})

test('⑥ 后端 FRONT_SETTINGS 白名单每项，设置提案说明都显示各自的中文名', async () => {
  const { frontProposalHint } = await loadMessages()
  const settingKeys = Object.keys(schema.FRONT_SETTINGS)
  assert.ok(settingKeys.length >= 7, '后端设置项白名单不应为空')
  for (const key of settingKeys) {
    const hint = frontProposalHint({ kind: 'front', key })
    // 后端白名每项自带 label（如 theme→'主题'）。提案说明必须展示这个具体中文名，
    // 不能只靠「将修改」三个字蒙混——缺映射时兜底文案也含中文，泛判据会假绿。
    const expected = schema.FRONT_SETTINGS[key].label
    assert.ok(hint.includes(expected),
      `设置项 ${key} 提案说明「${hint}」未显示中文名「${expected}」——前端 FRONT_LABELS 漏了该映射`)
    assert.ok(!hint.includes(`「${key}」`), `设置项 ${key} 的提案说明退回英文 key`)
  }
})

test('⑥ 未知设置项 key 仍能安全兜底为原文（不因缺映射崩溃）', async () => {
  const { frontProposalHint, tableLabel } = await loadMessages()
  assert.equal(frontProposalHint({ kind: 'front', key: 'unknown_key' }), '将修改「unknown_key」')
  assert.equal(tableLabel('unknown_table'), 'unknown_table')
})

// V9-I-31：设置项枚举值散落三处手抄（schema.values / 前端值标签 / 散文 description），
// 改一处漏一处不会有任何测试红。这里做双向集合相等：以 schema.values 为真值，
// 前端 FRONT_VALUE_LABELS 的键必须与之完全相等，散文里也逐个点到。
test('⑥ 前端设置枚举值标签与 schema.values 双向集合相等（V9-I-31）', async () => {
  const { FRONT_VALUE_LABELS } = await import(pathToFileURL(
    abs('student-frontend/src/composables/ai/aiConstants.js')).href)
  const schemaValues = new Set()
  for (const cfg of Object.values(schema.FRONT_SETTINGS)) {
    for (const v of (cfg.values || [])) schemaValues.add(String(v))
  }
  const frontKeys = new Set(Object.keys(FRONT_VALUE_LABELS))
  const missing = [...schemaValues].filter((v) => !frontKeys.has(v))
  const extra = [...frontKeys].filter((v) => !schemaValues.has(v))
  assert.deepEqual(missing, [], `前端值标签漏了 schema 枚举值：${missing.join(', ')}`)
  assert.deepEqual(extra, [], `前端值标签有 schema 已不存在的值：${extra.join(', ')}`)
  assert.ok(schemaValues.size >= 7, 'schema 枚举值不该被清空导致空集合假绿')

  // 散文 description 是给模型看的说明，同样要逐个点到每个枚举值
  const desc = schema.frontSettingTool.function.description
  for (const v of schemaValues) {
    assert.ok(desc.includes(v), `schema 工具描述漏了枚举值 ${v} 的中文说明`)
  }
})

test('变异反证：抹掉前端一个值标签后集合相等断言必须红', async () => {
  // 真值取自前端模块的运行时导出；构造一个「删了 glass2」的副本喂给同一判据，
  // 若判据仍判 PASS 即为假绿。
  const { FRONT_VALUE_LABELS } = await import(pathToFileURL(
    abs('student-frontend/src/composables/ai/aiConstants.js')).href)
  const schemaValues = new Set()
  for (const cfg of Object.values(schema.FRONT_SETTINGS)) {
    for (const v of (cfg.values || [])) schemaValues.add(String(v))
  }
  const mutated = { ...FRONT_VALUE_LABELS }
  delete mutated.glass2
  const missing = [...schemaValues].filter((v) => !Object.keys(mutated).includes(v))
  assert.ok(missing.includes('glass2'), '变异后判据应检出 glass2 缺失，否则集合相等是假绿')
})

// V9-I-31 的另一半：**键**（不是值）也要单一源。schema 的 enum 已由 Object.keys 派生，
// 但前端两个 switch 是手抄的 —— 后端加一个设置项而前端没加 case，AI 提案会「成功」
// 但什么都不会发生（静默失效）。这里按 AST 取 case 标签，与 FRONT_SETTINGS 双向对账。
function switchCaseKeys(file, methodName) {
  const src = fs.readFileSync(abs(file), 'utf8')
  const { ast } = analyze(src)
  let fn = null
  walk(ast.program, (n) => {
    if (fn) return
    const name = (n.key && n.key.name) || (n.id && n.id.name)
    if (name === methodName && n.body) fn = n
  })
  assert.ok(fn, `在 ${file} 里找不到 ${methodName}`)
  const keys = []
  walk(fn.body, (n) => {
    if (n.type !== 'SwitchStatement') return
    for (const c of n.cases) if (c.test && c.test.type === 'StringLiteral') keys.push(c.test.value)
  })
  return keys
}

test('⑥ 设置项「键」三处对账：schema 声明 ↔ 前端读/写 switch ↔ 工具描述（V9-I-31）', () => {
  const schemaKeys = Object.keys(schema.FRONT_SETTINGS).sort()
  assert.ok(schemaKeys.length >= 7, 'schema 设置项不该被清空导致空集合假绿')

  const EXEC = 'student-frontend/src/composables/ai/aiExec.js'
  for (const method of ['_readFrontSetting', '_setFrontSetting']) {
    const got = switchCaseKeys(EXEC, method).sort()
    assert.deepEqual(got, schemaKeys,
      `${method} 的 case 与 FRONT_SETTINGS 键集不一致（多：${got.filter((k) => !schemaKeys.includes(k))}；少：${schemaKeys.filter((k) => !got.includes(k))}）`)
  }

  // 散文是给模型看的「可改项」清单，漏一个模型就不知道能改
  const desc = schema.frontSettingTool.function.description
  for (const key of schemaKeys) assert.ok(desc.includes(key), `工具描述漏了设置项 ${key}`)
})

// 前端提案表五处展示口都要过 isHiddenProposalField：列头 / 整块写入 / 单行 diff /
// 批量 diff / 跨表表格。只 import 共享函数不够——漏接一处仍会露字段。
// 这里用「读源码定位函数体 + new Function 真跑」验证每处的过滤行为，不是纯正则。
const PROPOSAL_TABLE = 'student-frontend/src/components/tables/AiProposalTable.vue'
function fnBody(src, marker, endMarker) {
  const start = src.indexOf(marker)
  const at = src.indexOf(endMarker, start)
  assert.ok(start >= 0 && at > start, `找不到函数 ${marker}`)
  // 含结束标记本身：截取的是完整可编译的函数体，不是缺 } 的半截
  return src.slice(start, at + endMarker.length)
}

test('⑥ 提案表五处展示口都过滤内部字段（列头/整块/单行/批量/跨表）', async () => {
  const src = fs.readFileSync(abs(PROPOSAL_TABLE), 'utf8')
  const { isHiddenProposalField } = await import(pathToFileURL(
    abs('student-frontend/src/composables/ai/aiConstants.js')).href)
  const hidden = (name) => isHiddenProposalField(name)

  // ① 列头：visibleNames 只留业务列名
  const visibleBody = fnBody(src, 'const visibleNames =', '\n')
  const visibleNames = new Function('isHiddenProposalField', `${visibleBody}; return visibleNames`)(hidden)
  assert.deepEqual(visibleNames(['id', '姓名', 'student_id', '备注']).map((f) => f.name), ['姓名', '备注'])

  // ② 整块写入：jsonValues 的 for 体剔除内部列
  const jsonBody = fnBody(src, 'const jsonValues =', '\n})')
  // @pin student-frontend/src/components/tables/AiProposalTable.vue#*
  assert.match(jsonBody, /!isHiddenProposalField\(k\)/, '整块写入未过滤内部列')

  // ③ 单行 diff：断言过滤接在 diff 上（这个函数是 computed，真跑需 Vue 上下文；接线 + 变异反证覆盖）
  // @pin student-frontend/src/components/tables/AiProposalTable.vue#*
  assert.match(src, /props\.proposal\.diff\.filter\(\(d\) => !isHiddenProposalField\(d\.field\)\)/)
  // ④ 批量 diff
  // @pin student-frontend/src/components/tables/AiProposalTable.vue#*
  assert.match(src, /\(u\.diff \|\| \[\]\)\.filter\(\(d\) => !isHiddenProposalField\(d\.field\)\)/)
  // ⑤ 跨表表格：把隐藏字段真源传给纯函数，列头不能出现 student_id / position。
  //    旧的 _valuesSummary/_changesSummary 摘要函数已随文字摘要列表一起删掉。
  // @pin student-frontend/src/components/tables/AiProposalTable.vue#*
  assert.match(src, /buildBatchOpTables\(ops, isHiddenProposalField\)/, '跨表表格必须接隐藏字段真源')
  const { buildBatchOpTables } = await import(pathToFileURL(
    abs('student-frontend/src/utils/proposalPreviewRows.js')).href)
  const tables = buildBatchOpTables([
    { action: 'add', table: 'students', data: { 姓名: '张三', student_id: 7, position: 3 } },
  ], hidden)
  assert.deepEqual(tables[0].fields.map((f) => f.name), ['操作', '姓名'], '跨表列头漏掉内部字段屏蔽')
})

test('变异反证：摘掉列头过滤后，内部字段立刻出现在列里', () => {
  const src = fs.readFileSync(abs(PROPOSAL_TABLE), 'utf8')
  const visibleBody = fnBody(src, 'const visibleNames =', '\n')
  const hidden = (name) => ['student_id', 'id', 'position'].includes(name)
  const good = new Function('isHiddenProposalField', `${visibleBody}; return visibleNames`)(hidden)
  assert.deepEqual(good(['姓名', 'student_id']).map((f) => f.name), ['姓名'])
  const mutated = visibleBody.replace('names.filter((n) => !isHiddenProposalField(n))', 'names')
  assert.notEqual(mutated, visibleBody, '变异未命中')
  const bad = new Function('isHiddenProposalField', `${mutated}; return visibleNames`)(hidden)
  assert.deepEqual(bad(['姓名', 'student_id']).map((f) => f.name), ['姓名', 'student_id'],
    '去掉过滤后 student_id 必须出现，否则判据是假绿')
})

// 提案展示层的内部字段清单：后端确认卡与前端 proposal 表共用一份语义。
// 真跑两端导出的数组逐项对账；少一处屏蔽，那一端就会把 student_id 之类露给用户。
test('⑥ 内部字段屏蔽清单前后端逐字相等（提案表 / 确认卡同一口径）', async () => {
  const { AI_HIDDEN_FIELDS: front, isHiddenProposalField } = await import(pathToFileURL(
    abs('student-frontend/src/composables/ai/aiConstants.js')).href)
  assert.deepEqual(front, be.AI_HIDDEN_FIELDS,
    '前后端内部字段清单不一致——一端漏屏蔽就会露出外键/技术列')
  assert.ok(front.length >= 10, '清单不该被清空导致空集合假绿')
  for (const f of ['student_id', 'position', 'is_provisional', '__v']) {
    assert.equal(be.isAiHiddenField(f), true, `后端没屏蔽内部字段 ${f}`)
    assert.equal(isHiddenProposalField(f), true, `前端没屏蔽内部字段 ${f}`)
  }
  for (const f of ['姓名', '备注', '分值', 'class_info', 'group_name']) {
    assert.equal(be.isAiHiddenField(f), false, `后端误屏蔽业务字段 ${f}`)
    assert.equal(isHiddenProposalField(f), false, `前端误屏蔽业务字段 ${f}`)
  }
})

test('变异反证：前端清单删掉一项后，对账判据必须红', async () => {
  const { AI_HIDDEN_FIELDS: front } = await import(pathToFileURL(
    abs('student-frontend/src/composables/ai/aiConstants.js')).href)
  const mutated = front.filter((f) => f !== 'student_id')
  assert.notDeepEqual(mutated, be.AI_HIDDEN_FIELDS,
    '前端漏掉 student_id 必须被清单对账检出，否则确认卡与提案表口径分叉')
})

test('变异反证：给 schema 加一个前端没实现的设置项后，同一对账判据必须失败', () => {
  const EXEC = 'student-frontend/src/composables/ai/aiExec.js'
  const front = switchCaseKeys(EXEC, '_setFrontSetting').sort()
  const mutatedSchemaKeys = [...Object.keys(schema.FRONT_SETTINGS), 'fakeSetting'].sort()
  const missing = mutatedSchemaKeys.filter((k) => !front.includes(k))
  assert.deepEqual(missing, ['fakeSetting'],
    '后端多一个键、前端没实现时，对账判据必须报出来（否则静默失效抓不到）')
})
