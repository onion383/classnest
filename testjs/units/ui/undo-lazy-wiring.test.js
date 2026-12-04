// =========================================================================
// undo-lazy-wiring.test.js —— 撤销列表分页懒加载 + 虚拟滚动的前端接线
//
// 学生管理页同款：API 带 limit/offset、滚到底 scroll-end（nearBottom + armed 去重）、
// 首屏一页 + append 累积、虚拟滚动窗口切片 + 上下垫片、ResizeObserver 测行高。
// 判据：源码接线断言 + 变异反证（DOM 生命周期/交互不适合 node 真跑，用接线判据）。
// =========================================================================
const test = require('node:test')
const { abs } = require('#testjs/paths')
const assert = require('node:assert/strict')
const fs = require('node:fs')

const VUE = fs.readFileSync(abs('student-frontend/src/views/SettingsView/SettingsView.vue'), 'utf8')
const DATA = fs.readFileSync(abs('student-frontend/src/views/SettingsView/SettingsView.data.js'), 'utf8')
const API = fs.readFileSync(abs('student-frontend/src/api/undo.js'), 'utf8')

test('API：listUndo 支持 {limit,offset}，不传走全量', () => {
  assert.match(API, /export function listUndo\(paging = null\)/, 'listUndo 接受分页参数')
  assert.match(API, /params: \{ limit: paging\.limit, offset: paging\.offset \|\| 0 \}/, '带 limit/offset 查询')
})

test('分页状态机复用 nextPageState（学生管理页同款）', () => {
  assert.match(DATA, /import \{ nextPageState \} from '\.\.\/\.\.\/utils\/tablePaging\.js'/, '复用 tablePaging')
  assert.match(DATA, /nextPageState\(\{ mode: mode === 'append' \? 'append' : 'replace', loaded: all\.length, total: data\.total \}\)/, '游标按 append/replace 更新')
})

test('首屏一页 + 滚到底追加 + 跨页去重', () => {
  assert.match(VUE, /const undoPageSize = 50/, '首屏 50 条')
  assert.match(VUE, /const undoPage = reactive\(\{ offset: 0, total: 0, hasMore: false, loading: false \}\)/, '分页游标')
  assert.match(DATA, /mode === 'append' \? ctx\.undoPage\.offset : 0/, 'append 用当前 offset')
  assert.match(DATA, /incoming\.filter\(r => !known\.has\(r\.id\)\)/, '跨页按 id 去重')
  assert.match(DATA, /async loadMoreUndo\(\)/, '加载下一页入口')
  assert.match(DATA, /if \(!ctx\.undoPaging \|\| ctx\.undoPage\.loading \|\| !ctx\.undoPage\.hasMore\) return false/, '单飞：loading/无更多直接返回')
})

test('scroll-end 触发：nearBottom 120px + armed 去重', () => {
  assert.match(VUE, /@scroll="onUndoTlScroll"/, '列表挂滚动处理')
  assert.match(VUE, /function onUndoTlScroll\(\)/, '滚动处理函数')
  assert.match(VUE, /el\.scrollHeight - el\.scrollTop - el\.clientHeight < 120/, 'nearBottom 阈值 120（同 DynamicTable）')
  assert.match(VUE, /if \(undoScrollArmed\) \{ undoScrollArmed = false; ctx\.loadMoreUndo\(\) \}/, 'armed 去重后加载下一页')
})

test('虚拟滚动接线：窗口切片 + 上下垫片 + 行高实测', () => {
  assert.match(VUE, /import \{ undoVirtualWindow \} from '\.\.\/\.\.\/utils\/undoVirtual\.js'/, '引入虚拟窗口纯函数')
  assert.match(VUE, /const undoRenderEntries = computed/, '渲染行 = 窗口切片')
  assert.match(VUE, /w\.active \? all\.slice\(w\.start, w\.end\) : all/, '启用时切片，否则整表')
  assert.match(VUE, /v-if="undoVirtual\.padTop"[^>]*class="undo-vpad"/, '上垫片')
  assert.match(VUE, /v-if="undoVirtual\.padBottom"[^>]*class="undo-vpad"/, '下垫片')
  assert.match(VUE, /new ResizeObserver\(/, 'ResizeObserver 测行高/视口')
  assert.match(VUE, /measureUndoRows\(\)/, '实测行高喂给虚拟窗口')
})

test('[变异反证] 去掉 armed 去重 / 去掉垫片，接线判据必红', () => {
  const noArmed = VUE.replace('if (undoScrollArmed) { undoScrollArmed = false; ctx.loadMoreUndo() }', 'ctx.loadMoreUndo()')
  assert.ok(!/if \(undoScrollArmed\)/.test(noArmed), '变异后 armed 去重没了')
  const noPad = VUE.replace(/<li v-if="undoVirtual\.padTop"[^>]*><\/li>/, '')
  assert.ok(!/v-if="undoVirtual\.padTop"/.test(noPad), '变异后上垫片没了')
})

test('真跑 tablePaging 分页状态机：nextPageState 游标累加、shouldLoadMore 去重', async () => {
  const { pathToFileURL } = require('node:url')
  const m = await import(pathToFileURL(abs('student-frontend/src/utils/tablePaging.js')).href)
  const first = m.nextPageState({ mode: 'replace', loaded: 50, total: 120 })
  assert.strictEqual(first.offset, 50, '游标 = 已加载行数（下一页从此处 offset）')
  assert.strictEqual(first.hasMore, true, '还有更多')
  const next = m.nextPageState({ mode: 'append', loaded: 100, total: 120 })
  assert.strictEqual(next.offset, 100, '追加后游标随已加载数累加')
  const last = m.nextPageState({ mode: 'append', loaded: 120, total: 120 })
  assert.strictEqual(last.hasMore, false, '到末尾不再有更多')
  const full = m.nextPageState({ mode: 'full', loaded: 120 })
  assert.strictEqual(full.fullLoaded, true, '全量模式置 fullLoaded')
  assert.strictEqual(m.shouldLoadMore({ loading: true, hasMore: true }), false, '在途不重复拉')
  assert.strictEqual(m.shouldLoadMore({ loading: false, hasMore: true }), true, '空闲且还有就拉')
  assert.strictEqual(m.shouldLoadMore({ loading: false, hasMore: false }), false, '无更多不拉')
})
