// =========================================================================
// seat-geometry-independent.test.js —— 临时表 / 模板表几何独立
//
// 原来三件事把两张表绑死：①设置保存同时 reshape 两张；②插删走廊同时写两张；
// ③启动时以临时表为准把模板统一回去。外加权重跟随当前视图。几何独立后改成：
// 设置/插删只写目标表、启动不再纠正、权重固定跟临时表、模板跳过容量确认。
//
// 变异反证：把任一处改回旧行为都必须红 ——  otherwise 只是文档说独立，代码仍共享。
// =========================================================================
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const { abs } = require('#testjs/paths')

const read = () => fs.readFileSync(abs('student-frontend/src/views/SeatView.vue'), 'utf8').replace(/\r\n/g, '\n')

function checkIndependent(src) {
  // ① 启动时不得再「统一三张表设置」
  assert.doesNotMatch(src, /统一三张表设置|applySharedSettings/,
    '启动时按临时表重写模板会让独立设置下次进页面被抹掉')
  const mount = src.slice(src.indexOf('onMounted(async () => {'))
  assert.match(mount, /不再「以临时表为准」统一模板/, '启动注释要写明不再统一')

  // ② 设置保存按目标表，容量确认只对临时表
  assert.match(src, /const saveActiveSettings = \(s\) => requestSaveSettings\('active', s\)/)
  assert.match(src, /const saveMasterSettings = \(s\) => requestSaveSettings\('master', s\)/)
  assert.match(src, /if \(target === 'master'\) \{ applySettingsFor\('master', settings\); return \}/,
    '模板是布局样板，不该被容量守卫拦')
  assert.match(src, /if \(hasTrimmedData\(grid, settings\)\)/, '裁数据确认只看目标表，别被另一张表连坐')

  // ③ 插删走廊只写当前视图那张
  for (const fn of ['applyAisleInsert', 'applyAisleRemove', 'applyAisleColInsert', 'applyAisleColRemove']) {
    const at = src.indexOf(`function ${fn}`)
    assert.ok(at > 0, `${fn} 必须存在`)
    const body = src.slice(at, src.indexOf('\nfunction ', at + 10))
    assert.match(body, /const g = (rowMenuGrid|colMenuGrid)\.value/, `${fn} 要按右键菜单目标选表`)
    assert.equal((body.match(/\.insertAisleRowAt\(|\.removeRowAt\(|\.insertAisleColAt\(|\.removeColAt\(/g) || []).length, 1,
      `${fn} 只能写一表`)
    assert.doesNotMatch(body, /Promise\.all\(\[/, `${fn} 不该再并发写两张表`)
  }

  // ④ 权重固定绑临时表
  for (const [name, field] of [['weightRows', 'activeRows'], ['weightCols', 'activeCols'],
    ['weightMode', 'activeMode'], ['weightTypes', 'activeTypes'], ['weightColHeaders', 'activeColHeaders']]) {
    assert.match(src, new RegExp(`const ${name} = computed\\(\\(\\) => ${field}\\.value\\)`),
      `${name} 必须固定取 ${field}`)
  }
  assert.doesNotMatch(src, /const weight[A-Za-z]+ = computed\(\(\) => \(seatView/,
    '权重不得随视图切换')
}

test('临时表 / 模板表几何独立：设置、插删、启动、权重四处都不共享', () => {
  checkIndependent(read())
})

test('[变异反证] 恢复启动统一：判据必红', () => {
  const src = read()
  const broken = src.replace(
    '  // 临时表 / 模板表几何各自独立：启动时不再「以临时表为准」统一模板，\n  // 否则用户单独设置的模板几何下次进页面会被静默改回去。',
    '  await applySharedSettings({ rows: activeRows.value, cols: activeCols.value, mode: activeMode.value })')
  assert.notEqual(broken, src, '变异锚点未命中')
  assert.throws(() => checkIndependent(broken), /抹掉|统一/)
})

test('[变异反证] 设置写回两张表：判据必红', () => {
  const src = read()
  const broken = src.replace(
    "const saveMasterSettings = (s) => requestSaveSettings('master', s)",
    "const saveMasterSettings = (s) => requestSaveSettings('active', s)")
  assert.notEqual(broken, src, '变异锚点未命中')
  assert.throws(() => checkIndependent(broken), /saveMasterSettings/)
})

test('[变异反证] 权重改回随视图切换：判据必红', () => {
  const src = read()
  const broken = src.replace(
    'const weightTypes = computed(() => activeTypes.value)',
    "const weightTypes = computed(() => (seatView.value === 'active' ? activeTypes.value : masterTypes.value))")
  assert.notEqual(broken, src, '变异锚点未命中')
  assert.throws(() => checkIndependent(broken), /weightTypes/)
})

test('[变异反证] 插行改回并发写两张：判据必红', () => {
  const src = read()
  const broken = src.replace(
    'const res = await g.insertAisleRowAt(at, { capacityAck: ack })',
    'const res = await Promise.all([activeGrid.insertAisleRowAt(at, { capacityAck: ack }), masterGrid.insertAisleRowAt(at, { capacityAck: ack })])')
  assert.notEqual(broken, src, '变异锚点未命中')
  assert.throws(() => checkIndependent(broken), /只能写一表|Promise\.all/)
})

test('真跑几何独立校验：从 pathToFileURL 读产品 SeatView.vue', () => {
  const { pathToFileURL } = require('node:url')
  const src = fs.readFileSync(pathToFileURL(abs('student-frontend/src/views/SeatView.vue')), 'utf8')
    .replace(/\r\n/g, '\n')
  checkIndependent(src)
})
