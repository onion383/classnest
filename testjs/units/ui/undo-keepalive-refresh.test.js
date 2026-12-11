// =========================================================================
// undo-keepalive-refresh.test.js —— 设置页被 KeepAlive 缓存，切走期间
// MCP / AI / 别的窗口写入的数据，切回来要能看到（类似 AI 消息的增量补新）。
//
// 撤销列表与 AI 消息不同：撤销会翻 dir（同一条 1→0），无法只追加，
// 所以走「全量重拉 + 保住滚动位置 + 静默不闪 loading」，做到无感刷新。
//
// 判据：onActivated 接线（跳过首次 / 静默 / 保滚动 / isConnected 守卫）、
//       loadUndo 的 silent 参数只压 undoLoading、变异反证。
// =========================================================================
const test = require('node:test')
const { abs } = require('#testjs/paths')
const assert = require('node:assert/strict')
const fs = require('node:fs')

const VUE = fs.readFileSync(abs('student-frontend/src/views/SettingsView/SettingsView.vue'), 'utf8')
const DATA = fs.readFileSync(abs('student-frontend/src/views/SettingsView/SettingsView.data.js'), 'utf8')

test('onActivated 切回时静默重拉撤销列表，跳过首次', () => {
  const at = VUE.indexOf('onActivated(() => {')
  const block = VUE.slice(at, VUE.indexOf('\n})', at))
  assert.match(block, /if \(undoMountedOnce\)/, '只在首次之后重拉')
  assert.match(block, /else undoMountedOnce = true/, '首次标记跳过')
  assert.match(block, /ctx\.loadUndo\(\{ silent: true, mode: 'full' \}\)/, '静默全量刷新（不闪 loading）')
})

test('切回刷新保住滚动位置：保存 scrollTop → 重拉后恢复', () => {
  const at = VUE.indexOf('onActivated(() => {')
  const block = VUE.slice(at, VUE.indexOf('\n})', at))
  assert.match(block, /const keepTop = box \? box\.scrollTop : 0/, '重拉前记下滚动位置')
  assert.match(block, /Promise\.resolve\(ctx\.loadUndo\(\{ silent: true, mode: 'full' \}\)\)\.then\(/, '等重拉完成再恢复')
  assert.match(block, /if \(box && box\.isConnected\) box\.scrollTop = keepTop/, '容器仍在 DOM 才恢复')
})

test('onMounted 首拉后置标记，避免 onActivated 重复请求', () => {
  // 首拉之后可以夹别的首屏请求（如读保留期下拉的真值），但标记必须紧跟这次首拉，
  // 不能跑到 onActivated 里——否则切回来时会先用空列表渲染一次再补拉。
  const m = /ctx\.loadUndo\(\)([\s\S]{0,240}?)undoMountedOnce = true/.exec(VUE)
  assert.ok(m && !/onActivated/.test(m[1]), '首拉后立刻置标记')
  assert.match(VUE, /ctx\.loadUndoRetention\(\)/, '保留期随首屏一起读（下拉不能先显示假值）')
  assert.match(VUE, /let undoMountedOnce = false/, '标记初始为 false')
})

test('loadUndo({silent,mode})：静默时不置 undoLoading，正常时置', () => {
  assert.match(DATA, /async loadUndo\(\{ silent = false, mode = 'replace' \} = \{\}\)/, 'loadUndo 接受选项对象')
  assert.match(DATA, /if \(!silent\) ctx\.undoLoading\.value = true/, '只有非静默才闪读取态')
  assert.match(DATA, /ctx\.undoLoading\.value = false/, '两种路径都在 finally 收尾')
})

test('动作后的重拉一律静默（否则工具栏跟着跳）', () => {
  // 工具栏里「已记 N 条」按 !undoLoading 挂载：撤销/重做后若走非静默重拉，它先消失再出现，
  // 同一行的「来源」「清空所有记录」跟着左跳再弹回 —— 用户 2026-12-11 报的「上面那块跳闪」。
  // 只有 onMounted 首拉允许非静默（那时列表本来就是空的，不存在宽度变化）。
  assert.equal((VUE.match(/ctx\.loadUndo\(\)/g) || []).length, 1, '除首拉外不许有非静默的裸调用')
  assert.equal((DATA.match(/await ctx\.loadUndo\(\)/g) || []).length, 0, '动作后的重拉必须带 silent:true')
  assert.match(VUE, /v-if="!undoLoading \|\| hasUndoRecords"/, '条数要常驻：工具栏宽度不能取决于「正在读」')
})

test('[变异反证] 去掉静默参数 / 去掉保滚动，接线判据必红', () => {
  const at = VUE.indexOf('onActivated(() => {')
  const block = VUE.slice(at, VUE.indexOf('\n})', at))
  const noSilent = block.replace("ctx.loadUndo({ silent: true, mode: 'full' })", 'ctx.loadUndo()')
  assert.ok(!/ctx\.loadUndo\(\{ silent: true, mode: 'full' \}\)/.test(noSilent), '变异后 onActivated 不再静默')
  const noKeep = VUE.replace('if (box && box.isConnected) box.scrollTop = keepTop', '')
  assert.ok(!/box\.scrollTop = keepTop/.test(noKeep), '变异后不再恢复滚动位置')
  const noSkip = VUE.replace('if (undoMountedOnce)', 'if (false)')
  assert.ok(!/if \(undoMountedOnce\)/.test(noSkip), '变异后不再跳过首次')
})

test('真跑撤销分组：foldUndoEntries 把同 origin 的记录聚成一行', () => {
  const at = DATA.indexOf('function foldUndoEntries(')
  assert.ok(at >= 0, 'foldUndoEntries 要存在')
  const open = DATA.indexOf('{', at)
  let depth = 0, end = 0
  const body = DATA.slice(open)
  for (let i = 0; i < body.length; i++) {
    if (body[i] === '{') depth++
    else if (body[i] === '}' && --depth === 0) { end = i; break }
  }
  const toMember = (rec) => ({ dir: rec.dir, canOnly: true })
  const fold = new Function('toMember', 'records', body.slice(0, end + 1))
  const rows = [
    { id: 1, origin: 'batch-1', dir: 1, label: '甲', source: 'ai', ts: '1' },
    { id: 2, origin: 'batch-1', dir: 1, label: '乙', source: 'ai', ts: '1' },
    { id: 3, dir: 0, label: '丙', source: 'manual', ts: '2' },
  ]
  const out = fold(toMember, rows)
  assert.strictEqual(out.length, 2, '同 origin 两条 + 单条 = 两行')
  assert.strictEqual(out[0].count, 2, '批次聚合为 2 项')
  assert.strictEqual(out[0].label, '一次改动（2 项）', '多条用统一文案')
  assert.strictEqual(out[1].dir, 0, '单条已撤销显示撤销态')
})
