// =========================================================================
// ai-tool-single-source.test.js —— AI 侧三处「手抄镜像」的单一来源（v11 · V9-I-31 / I-75）
//
// 背景（两处都是同一类病）：
//   · V9-I-31 前端设置项的取值枚举抄了三份：schema 的 enum、工具描述散文、系统提示散文。
//     新增/改名一个设置项时漏改一处，模型就会被告知一个 schema 里不存在的 key，
//     或反过来拒掉一个合法取值 —— 而两层都不会报错。
//   · V9-I-75 可读表的「模型说明」与「人读标签」是两份并列 map，键集靠人工对齐。
//
// 判据是**真的把生成结果和两处文案对上**（不是比对两份手写清单）：
//   · 工具描述必须原样含有 describeFrontSettings() 的完整输出；
//   · 系统提示必须原样含有 describeFrontSettingsCompact() 的完整输出；
//   · 两处文案里出现的每个 key 都必须在 FRONT_SETTINGS 里（反向也不许多）；
//   · READ_TABLES / READ_TABLE_LABELS 每个视图项都必须等于规格里那一条（视图是派生的，不是另写的）。
// 变异反证：往 FRONT_SETTINGS 里加一项后，生成串变长而两处文案没变 → 上面前两条立刻红。
// =========================================================================
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const { abs } = require('#testjs/paths')
const { createBackendDb } = require('#testjs/units/_db-express-fixture.cjs')

// ai.llm 的 require 链依赖 DB_MASTER_KEY / DATA_DIR，fixture 负责注入
const fx = createBackendDb({ label: 'ai-tool-single-source' })
const schema = require(abs('student-backend/routes/ai/ai.tools/tools.schema.js'))
const constants = require(abs('student-backend/routes/ai/ai.constants.js'))
const llm = require(abs('student-backend/routes/ai/ai.llm.js'))

test.after(() => fx.close())

const TOOL_DESC = schema.frontSettingTool.function.description

// 从「key（…）」形式里把 key 抽出来，用于反向检查（文案里不许出现 schema 没有的 key）
function keysInText(text) {
  const out = new Set()
  for (const m of text.matchAll(/([A-Za-z][A-Za-z0-9_]*)（/g)) out.add(m[1])
  return out
}

test('V9-I-31 工具描述就是 FRONT_SETTINGS 生成的那一段（不是另手写一份）', () => {
  const rendered = schema.describeFrontSettings()
  assert.ok(rendered.length > 50, '生成结果不应为空')
  assert.ok(TOOL_DESC.includes(rendered),
    '工具描述里必须原样含有 describeFrontSettings() 的输出 —— 手写清单会在增项时漂移')
  // 反向：描述里点到名的每个 key 都必须在 schema 里
  for (const key of keysInText(rendered)) {
    assert.ok(key in schema.FRONT_SETTINGS, `工具描述里出现了 schema 没有的设置项「${key}」`)
  }
  assert.ok(TOOL_DESC.includes('背景图片、账号与密钥不在可改范围'), '范围声明不能丢')
})

test('V9-I-31 系统提示里的 key 清单同样是生成的紧凑版', () => {
  const compact = schema.describeFrontSettingsCompact()
  assert.ok(llm.SYSTEM_PROMPT.includes(compact),
    '系统提示必须原样含有 describeFrontSettingsCompact() 的输出')
})

test('V9-I-31 schema 的 enum 与 FRONT_SETTINGS 的键、值域同源', () => {
  const keyEnum = schema.frontSettingTool.function.parameters.properties.key.enum
  assert.deepEqual(keyEnum, Object.keys(schema.FRONT_SETTINGS), 'enum 必须是键集合本身')
  for (const [key, spec] of Object.entries(schema.FRONT_SETTINGS)) {
    if (spec.type !== 'enum') continue
    assert.ok(Array.isArray(spec.values) && spec.values.length >= 2, `${key} 的枚举取值缺失`)
    for (const v of spec.values) {
      assert.ok(schema.describeFrontSettingsCompact().includes(`${key}（${v}`) ||
        schema.describeFrontSettingsCompact().includes(`/${v}`),
        `${key} 的取值 ${v} 没进紧凑版文案`)
      // 详细版必须把每个取值的解释写全，模型才知道 base / night 具体是什么
      if (spec.notes) {
        assert.ok(schema.describeFrontSettings().includes(`${v} ${spec.notes[v]}`) ||
          !spec.notes[v], `${key}=${v} 的解释没进详细版文案`)
      }
    }
  }
})

test('V9-I-31 变异反证：加一个设置项后两处文案若没跟着变就必须红', () => {
  const renderedBefore = schema.describeFrontSettings()
  const compactBefore = schema.describeFrontSettingsCompact()
  schema.FRONT_SETTINGS.__probeSetting = { label: '探针项', type: 'boolean' }
  try {
    const renderedAfter = schema.describeFrontSettings()
    const compactAfter = schema.describeFrontSettingsCompact()
    assert.notEqual(renderedAfter, renderedBefore, '生成结果必须随规格变化')
    assert.notEqual(compactAfter, compactBefore, '紧凑版也必须随规格变化')
    // 而模块加载时算好的两处文案不会变 —— 正因如此，用「文案里含生成结果」做判据能抓到漂移
    assert.ok(!TOOL_DESC.includes(renderedAfter), '旧文案不该包含新增项（否则它根本不是生成的）')
    assert.ok(!llm.SYSTEM_PROMPT.includes(compactAfter), '旧提示词同理')
  } finally {
    delete schema.FRONT_SETTINGS.__probeSetting
  }
})

test('V9-I-75 可读表：模型说明与人读标签是同一份规格的两个视图', () => {
  const specs = constants.READ_TABLE_SPECS
  const specKeys = Object.keys(specs)
  assert.ok(specKeys.length >= 25, `可读表数量异常：${specKeys.length}`)
  assert.deepEqual(Object.keys(constants.READ_TABLES), specKeys, 'READ_TABLES 的键集/顺序必须与规格一致')
  assert.deepEqual(Object.keys(constants.READ_TABLE_LABELS), specKeys, '人读目录的键集/顺序必须与规格一致')

  for (const key of specKeys) {
    const spec = specs[key]
    assert.equal(constants.READ_TABLES[key], spec.model, `${key} 的模型说明必须取自规格`)
    assert.equal(constants.READ_TABLE_LABELS[key].label, spec.label, `${key} 的中文名必须取自规格`)
    assert.equal(constants.READ_TABLE_LABELS[key].hint, spec.hint, `${key} 的解释必须取自规格`)
    // 两段文字用途不同，都不许空：model 给模型读，label/hint 给老师看
    assert.ok(String(spec.model || '').trim().length > 6, `${key} 缺模型说明`)
    assert.ok(String(spec.label || '').trim().length > 0, `${key} 缺中文名`)
    assert.ok(String(spec.hint || '').trim().length > 0, `${key} 缺人读解释`)
  }
})

test('V9-I-75 反向：标签里不许有规格之外的幽灵表', () => {
  const specKeys = new Set(Object.keys(constants.READ_TABLE_SPECS))
  for (const key of Object.keys(constants.READ_TABLE_LABELS)) {
    assert.ok(specKeys.has(key), `人读目录里多出一张规格里没有的表「${key}」`)
  }
  for (const key of Object.keys(constants.READ_TABLES)) {
    assert.ok(specKeys.has(key), `可读表里多出一张规格里没有的表「${key}」`)
  }
})

// 事故（2026-12-04）：AI 写座位表时反问老师「mode 取值和 types 里 0/1 是什么意思」。
// 这些口径早已在业务层定死，只是没进系统提示；模型查库看到 mode='single'、types 与 seats
// 列数不齐就误以为是未知格式。提示词必须把几何口径写全，避免用 ask_user 问已定死的事。
const checkSeatGeometryPrompt = (text) => {
  for (const phrase of [
    '走廊是真实列',
    'seats 与 types 同下标',
    'cols 是网格总列数（含走廊，不是座位列数）',
    '0=座位、1=走廊、2=空位',
    'single 单人桌 / double 双人桌 / mixed 混合桌',
    '不能只改 seats 不改 types',
    '权重没读到或计算失败就不许回写几何',
  ]) {
    assert.ok(text.includes(phrase), `系统提示缺座位几何口径：${phrase}`)
  }
}

test('座位几何口径已进系统提示：模型不该再问 mode/types 含义', () => {
  checkSeatGeometryPrompt(llm.SYSTEM_PROMPT)
  // 几何不用问，但截图认出的姓名仍必须逐条确认，不能被这段覆盖掉
  assert.ok(llm.SYSTEM_PROMPT.includes('seat_name_check'))
})

test('[变异反证] 摘掉 types 取值口径，判据必须红', () => {
  const src = fs.readFileSync(abs('student-backend/routes/ai/ai.llm.js'), 'utf8')
  const broken = src.replace('0=座位、1=走廊、2=空位', '0/1/2 的含义省略')
  assert.notEqual(broken, src, '变异未命中')
  assert.throws(() => checkSeatGeometryPrompt(broken), /0=座位、1=走廊、2=空位/)
})
