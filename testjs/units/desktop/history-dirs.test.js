// =========================================================================
// history-dirs.test.js —— 历史目录列表纯逻辑的真跑判据
//   ①记录 / 去重（大小写不敏感）/ 排序 / 上限
//   ②防御性清洗坏条目
//   ③变异反证：去过去重 / 去掉排序 / 去掉上限，对应用例必须红
// =========================================================================
const test = require('node:test')
const assert = require('node:assert/strict')
const { abs } = require('#testjs/paths')
const P = require('node:path').win32

const MOD = abs('electron/main/main.history-dirs.js')
const H = require(MOD)

test('记录一条：取文件夹名、带时间戳', () => {
  const list = H.recordHistoryDir([], 'C:\\Users\\x\\Downloads\\新建文件夹', { now: 100, pathApi: P })
  assert.deepEqual(list, [{ path: 'C:\\Users\\x\\Downloads\\新建文件夹', name: '新建文件夹', at: 100 }])
})

test('去重：同路径（大小写不敏感、尾斜杠）只保留一条并更新时间', () => {
  let list = H.recordHistoryDir([], 'C:\\Data\\Class', { now: 100, pathApi: P })
  list = H.recordHistoryDir(list, 'c:\\data\\class\\', { now: 200, pathApi: P })
  assert.equal(list.length, 1)
  assert.equal(list[0].at, 200)
  assert.equal(list[0].path, 'c:\\data\\class')
})

test('排序：最近用的在前', () => {
  let list = []
  list = H.recordHistoryDir(list, 'C:\\A', { now: 100, pathApi: P })
  list = H.recordHistoryDir(list, 'C:\\B', { now: 300, pathApi: P })
  list = H.recordHistoryDir(list, 'C:\\C', { now: 200, pathApi: P })
  assert.deepEqual(list.map((e) => e.path), ['C:\\B', 'C:\\C', 'C:\\A'])
})

test('上限：超过 20 条丢最旧的', () => {
  let list = []
  for (let i = 0; i < 25; i++) list = H.recordHistoryDir(list, `C:\\D${i}`, { now: i, pathApi: P })
  assert.equal(list.length, H.HISTORY_LIMIT)
  assert.equal(list[0].path, 'C:\\D24')
  assert.equal(list[list.length - 1].path, 'C:\\D5')
})

test('不改入参：返回新数组', () => {
  const origin = [{ path: 'C:\\X', name: 'X', at: 1 }]
  const snapshot = JSON.stringify(origin)
  H.recordHistoryDir(origin, 'C:\\Y', { now: 2, pathApi: P })
  assert.equal(JSON.stringify(origin), snapshot)
})

test('清洗：丢坏条目、去重、缺失 name 从路径补', () => {
  const dirty = [
    null,
    { path: '' },
    { path: 'C:\\A', name: 'A', at: 10 },
    { path: 'c:\\a\\', at: 20 },
    { path: 'C:\\B', at: 5 },
    { path: 123 },
  ]
  const out = H.sanitizeHistoryList(dirty, P)
  assert.deepEqual(out.map((e) => e.path.toLowerCase()), ['c:\\a', 'c:\\b'])
  assert.equal(out[0].at, 20, '重复项保留较新的 at（含其路径写法）')
  assert.equal(out[1].name, 'B', '缺 name 从路径补')
})

test('applyDirChange：目录真变化记旧目录 + 新目录，没变则不动', () => {
  const opts = { pathApi: P, now: 100 }
  let list = H.applyDirChange([], 'C:\\Old', 'C:\\New', opts)
  // 新目录排最前（最近用的在前），旧目录也要在——首次切换后退出不会丢新目录（V12.1-39）
  assert.deepEqual(list.map((e) => e.path), ['C:\\New', 'C:\\Old'])
  assert.equal(list[0].at, 100)
  assert.equal(list[1].at, 100)
  const same = H.applyDirChange(list, 'C:\\New', 'c:\\new\\', { pathApi: P, now: 200 })
  assert.deepEqual(same, list, '同一目录（大小写/尾斜杠）不记')
  const onlyOld = H.applyDirChange([], 'C:\\Old', '', opts)
  assert.deepEqual(onlyOld, [{ path: 'C:\\Old', name: 'Old', at: 100 }], '移除配置（newDir 空）只记旧目录')
})

test('变异反证：applyDirChange 退回只记旧目录 → 新目录丢失，判据必须红', () => {
  const src = require('node:fs').readFileSync(MOD, 'utf8')
  const needle = 'return newDir ? recordHistoryDir(withOld, newDir, opts) : withOld'
  assert.equal(src.split(needle).length - 1, 1, '变异锚点必须唯一（改了记账逻辑要同步这里）')
  const mutant = src.replace(needle, 'return withOld')
  const box = { exports: {} }
  new Function('module', 'exports', 'require', mutant)(box, box.exports, require)
  const list = box.exports.applyDirChange([], 'C:\\Old', 'C:\\New', { pathApi: P, now: 100 })
  assert.deepEqual(list.map((e) => e.path), ['C:\\Old'], '退回只记旧目录 = 守卫确实在守新目录这条')
  assert.deepEqual(H.applyDirChange([], 'C:\\Old', 'C:\\New', { pathApi: P, now: 100 }).map((e) => e.path), ['C:\\New', 'C:\\Old'])
})

test('removeHistoryDir：按路径删一条、大小写不敏感、幂等、不改入参', () => {
  const list = [
    { path: 'C:\\A', name: 'A', at: 10 },
    { path: 'C:\\B', name: 'B', at: 5 },
  ]
  const snapshot = JSON.stringify(list)
  const out = H.removeHistoryDir(list, 'c:\\a\\', { pathApi: P })
  assert.deepEqual(out.map((e) => e.path), ['C:\\B'])
  assert.equal(JSON.stringify(list), snapshot, '不改入参')
  assert.deepEqual(H.removeHistoryDir(out, 'C:\\不存在', { pathApi: P }), out, '删不存在的目录幂等')
})

test('变异反证：removeHistoryDir 不去重/不按 key 删 → 目标仍在', () => {
  const src = require('node:fs').readFileSync(MOD, 'utf8')
  const mutant = src.replace('return base.filter((e) => normKey(e.path, pathApi) !== key)', 'return base')
  assert.notEqual(mutant, src, '变异必须命中')
  const box = { exports: {} }
  new Function('module', 'exports', 'require', mutant)(box, box.exports, require)
  const list = [{ path: 'C:\\A', name: 'A', at: 10 }]
  assert.equal(box.exports.removeHistoryDir(list, 'C:\\A', { pathApi: P }).length, 1, '摘掉删除后目标仍在')
  assert.equal(H.removeHistoryDir(list, 'C:\\A', { pathApi: P }).length, 0)
})

test('变异反证：去过去重 → 同路径出现两条', () => {
  const src = require('node:fs').readFileSync(MOD, 'utf8')
  const mutant = src.replace('list.filter((e) => e && normKey(e.path, pathApi) !== key)', 'list.slice()')
  assert.notEqual(mutant, src, '变异必须命中')
  const box = { exports: {} }
  new Function('module', 'exports', 'require', mutant)(box, box.exports, require)
  let list = box.exports.recordHistoryDir([], 'C:\\A', { now: 100, pathApi: P })
  list = box.exports.recordHistoryDir(list, 'c:\\a\\', { now: 200, pathApi: P })
  assert.equal(list.length, 2, '去过去重后应出现两条')
})

test('变异反证：去掉上限 → 超过 20 条不截断', () => {
  const src = require('node:fs').readFileSync(MOD, 'utf8')
  const mutant = src.replace('return next.slice(0, limit)', 'return next')
  assert.notEqual(mutant, src, '变异必须命中')
  const box = { exports: {} }
  new Function('module', 'exports', 'require', mutant)(box, box.exports, require)
  let list = []
  for (let i = 0; i < 25; i++) list = box.exports.recordHistoryDir(list, `C:\\D${i}`, { now: i, pathApi: P })
  assert.equal(list.length, 25)
})
