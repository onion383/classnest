// =========================================================================
// undo-table-labels.test.js —— 撤销面板「分组标题」不能把内部 key 甩给用户
//
// 背景：设置页「更改审查」的表名胶囊，标题来自后端 /api/undo 下发的 TABLE_LABELS。
// 它原本只由 READ_TABLE_SPECS（数据表清单）派生，但撤销 key 还有另一套命名空间：
// 页面级 key（group_manage / album）与早期直接写中文的 key（班干部 / 座位表 / …）。
// 没有映射的 key 会被前端原样显示 —— 用户看到的就是「group_manage 11」「album 10」。
//
// 为什么手动拼 TABLE_LABELS：undo.js 顶层 require 会初始化数据库（缺 DB_MASTER_KEY 直接抛），
// 测试没法整份加载。所以这里用两个纯常量文件拼出同一张表，再用一条静态断言锁
// undo.js 真的做了这次合并 —— 否则 undo.js 忘了 assign，内容判据会假绿。
// =========================================================================
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const { abs } = require('#testjs/paths')

const { READ_TABLE_LABELS } = require(abs('student-backend/routes/ai/ai.constants.js'))
const { EXTRA_UNDO_LABELS } = require(abs('student-backend/utils/undoLabels.js'))

const TABLE_LABELS = {
  ...Object.fromEntries(Object.entries(READ_TABLE_LABELS).map(([key, spec]) => [key, spec.label])),
  ...EXTRA_UNDO_LABELS,
}

const HAN = /[\u4e00-\u9fa5]/

test('页面级 key 必须落到中文名，任何标题都不能是纯英文', () => {
  assert.equal(TABLE_LABELS.group_manage, '分组管理', 'group_manage 必须显示中文')
  assert.equal(TABLE_LABELS.album, '班级相册', 'album 必须显示中文')

  const bad = Object.entries(TABLE_LABELS).filter(([, label]) => !HAN.test(String(label)))
  assert.deepEqual(
    bad.map(([k]) => k),
    [],
    `这些 key 没有中文名，面板会把 key 原样显示：${bad.map(([k]) => k).join(', ')}`,
  )
})

test('undo.js 真的把补充映射合并进去了（否则上一条是假绿）', () => {
  const src = fs.readFileSync(abs('student-backend/routes/undo/undo.js'), 'utf8')
  // @pin student-backend/routes/undo/undo.js#TABLE_LABELS
  assert.match(src, /Object\.assign\(TABLE_LABELS, EXTRA_UNDO_LABELS\)/, 'undo.js 必须合并补充映射')
  // @pin student-backend/routes/undo/undo.js#TABLE_LABELS
  assert.match(src, /require\('\.\.\/\.\.\/utils\/undoLabels'\)/, '补充映射必须来自 utils/undoLabels.js')
})

test('「系统设置」不再作为独立 key 存在：已统一到 widget_settings', () => {
  // 早期代码拿页面中文名当 key 写进 undo_history，同一件事在面板里裂成两个胶囊。
  // 已把库里的 key 统一成 widget_settings（payload.table 本来就是它），
  // 所以补充映射里不能再出现「系统设置」—— 出现即说明有人把旧 key 又写回来了。
  assert.equal(
    EXTRA_UNDO_LABELS['系统设置'],
    undefined,
    '「系统设置」已统一到 widget_settings，不要再加回补充映射（会重新裂成两个胶囊）',
  )
  assert.equal(TABLE_LABELS.widget_settings, '系统设置', 'widget_settings 必须显示为「系统设置」')
})

test('前端所有 useUndoShortcut 的 key 都在映射里', () => {
  const keys = new Set()
  const walk = (dir) => {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, e.name)
      if (e.isDirectory()) { walk(full); continue }
      if (!/\.(vue|js)$/.test(e.name)) continue
      const src = fs.readFileSync(full, 'utf8')
      for (const m of src.matchAll(/useUndoShortcut\(\s*'([^']+)'/g)) keys.add(m[1])
    }
  }
  walk(abs('student-frontend/src'))

  assert.ok(keys.size >= 8, `至少应扫到 8 个页面级撤销 key，实际只扫到 ${keys.size} 个`)
  const missing = [...keys].filter((k) => !TABLE_LABELS[k])
  assert.deepEqual(
    missing,
    [],
    `这些撤销 key 没有中文名（新增页面时忘了补 utils/undoLabels.js）：${missing.join(', ')}`,
  )
})
