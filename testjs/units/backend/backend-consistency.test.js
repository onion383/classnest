// =========================================================================
// backend-consistency.test.js —— 「跨库多步写」与「信号透传」的行为断言
//
// 覆盖 v4 台账 B02-05 / B02-03 / B02-06（批 15）：
//   · B02-05 PUT /username：用户名存在**两处** —— index.db 的 registry 登记表
//     （跨库的登录真源）与业务库的 users 表。两个 SQLite 文件，事务无法跨库，
//     所以只能**显式补偿**：业务库写失败时把 registry 改回旧名，让「旧名仍可登录」
//     重新成立。原实现只改 registry 就返回 500，users 写失败 → 新旧两个名字都登不进去。
//   · B02-03 改名跳过级联时后端已回 skipped='duplicate-name'，前端**完全没消费**
//     → 用户以为改名全部生效，实际关联表还挂着旧名。
//   · B02-06 album 的 DELETE /:id：两条 DELETE 各自提交 → 中途失败留「照片索引已删、
//     相册还在」的半截状态。
//
// 运行：npm run test:units
// =========================================================================
const test = require('node:test')
const { abs } = require('#testjs/paths')
const assert = require('node:assert/strict')
const { pathToFileURL } = require('node:url')

const { createBackendDb, ROOT } = require('#testjs/units/_db-express-fixture.cjs')
const { loadMutated } = require('#testjs/units/_mechanism.cjs')

const fx = createBackendDb({
  label: 'consistency',
  faults: true,
  extraDbExports: { renumber: () => {} },
})

const { renameUsernameWithCompensation } = require('../../../student-backend/services/accountRename')
const albumStore = require('../../../student-backend/services/albumStore')

test.before(() => fx.mount('/api/album', 'student-backend/routes/album.js'))
test.after(() => fx.close())

// ---------------------------------------------------------------------------
// B02-05：跨库两写的补偿
// ---------------------------------------------------------------------------

// 一个内存版的 registry（模拟 index.db），行为与 dbManager.registryRename 一致
function makeRegistry(initial) {
  const rows = new Map(initial.map((r) => [r.slug, { ...r }]))
  return {
    rows,
    findBySlug(slug) { return rows.get(slug) || null },
    rename(slug, name) {
      const r = rows.get(slug)
      if (!r) return 0
      r.username = name
      return 1
    },
  }
}

test('accountRename：业务库写失败时必须把 registry 改回旧名（旧名要仍能登录）', () => {
  const registry = makeRegistry([{ slug: 's1', username: 'oldName' }])
  const result = renameUsernameWithCompensation({
    registry,
    slug: 's1',
    newName: 'newName',
    fallbackOldName: 'oldName',
    applyUsersUpdate: () => { throw new Error('磁盘满') },
  })
  assert.equal(result.ok, false, '业务库写失败时不得报成功')
  assert.equal(result.reason, 'users-update-failed', '失败原因应明确（实际 ' + JSON.stringify(result) + '）')
  assert.equal(result.compensated, true, '应当完成补偿（实际 ' + JSON.stringify(result) + '）')
  assert.equal(
    registry.findBySlug('s1').username, 'oldName',
    'registry 必须改回旧名，否则新旧两个名字都登不进去（实际 ' + registry.findBySlug('s1').username + '）'
  )
})

test('accountRename：业务库写失败但补偿期间 registry 被并发改过 → 不得覆盖它', () => {
  const registry = makeRegistry([{ slug: 's1', username: 'oldName' }])
  const result = renameUsernameWithCompensation({
    registry,
    slug: 's1',
    newName: 'newName',
    fallbackOldName: 'oldName',
    applyUsersUpdate: () => {
      // 模拟：写业务库的同时，另一个窗口把 registry 改成了别的名字
      registry.rows.get('s1').username = 'otherName'
      throw new Error('磁盘满')
    },
  })
  assert.equal(result.ok, false, '业务库写失败时不得报成功')
  assert.equal(result.compensated, false, '并发改名时不得执行补偿（实际 ' + JSON.stringify(result) + '）')
  assert.equal(
    registry.findBySlug('s1').username, 'otherName',
    '并发写入的新名必须保留，不能被补偿覆盖成旧名'
  )
})

test('accountRename：业务库 UPDATE 没命中任何行也算失败（不得留下半改状态）', () => {
  const registry = makeRegistry([{ slug: 's1', username: 'oldName' }])
  const result = renameUsernameWithCompensation({
    registry,
    slug: 's1',
    newName: 'newName',
    fallbackOldName: 'oldName',
    // users 行已被并发删掉 → changes = 0
    applyUsersUpdate: () => ({ changes: 0 }),
  })
  assert.equal(result.ok, false, 'changes=0 必须当失败处理（实际 ' + JSON.stringify(result) + '）')
  assert.equal(result.compensated, true, '应当完成补偿')
  assert.equal(registry.findBySlug('s1').username, 'oldName', 'registry 应改回旧名')
})

test('accountRename：两处都写成功时不得做任何补偿', () => {
  const registry = makeRegistry([{ slug: 's1', username: 'oldName' }])
  const result = renameUsernameWithCompensation({
    registry,
    slug: 's1',
    newName: 'newName',
    fallbackOldName: 'oldName',
    applyUsersUpdate: () => ({ changes: 1 }),
  })
  assert.equal(result.ok, true, '两处都写成功应报成功（实际 ' + JSON.stringify(result) + '）')
  assert.equal(registry.findBySlug('s1').username, 'newName', 'registry 应是新名')
  assert.equal(result.compensated, undefined, '成功路径不得有补偿标记')
})

test('accountRename：registry 本身写失败时不得动业务库', () => {
  const registry = makeRegistry([{ slug: 's1', username: 'oldName' }])
  registry.rename = () => 0
  let usersCalled = false
  const result = renameUsernameWithCompensation({
    registry,
    slug: 's1',
    newName: 'newName',
    fallbackOldName: 'oldName',
    applyUsersUpdate: () => { usersCalled = true; return { changes: 1 } },
  })
  assert.equal(result.ok, false, 'registry 写失败应报失败')
  assert.equal(result.reason, 'registry-update-failed', '失败原因应明确')
  assert.equal(usersCalled, false, 'registry 没写成时不得去写业务库')
})

test('accountRename：补偿回滚本身抛错时，日志与 compensationError 都看得见（V12-10）', () => {
  const registry = makeRegistry([{ slug: 's1', username: 'oldName' }])
  const boom = new Error('补偿写盘失败')
  const findBySlug = registry.findBySlug.bind(registry)
  let calls = 0
  // 第一次（函数开头取旧名）正常返回；第二次（补偿阶段）抛错
  registry.findBySlug = (slug) => (++calls === 1 ? findBySlug(slug) : (() => { throw boom })())
  const logs = []
  const origError = console.error
  console.error = (...args) => logs.push(args)
  let result
  try {
    result = renameUsernameWithCompensation({
      registry,
      slug: 's1',
      newName: 'newName',
      fallbackOldName: 'oldName',
      applyUsersUpdate: () => { throw new Error('磁盘满') },
    })
  } finally {
    console.error = origError
  }
  assert.equal(result.ok, false)
  assert.equal(result.compensated, false, '补偿失败不得报已补偿')
  assert.equal(result.compensationError, boom, '原始补偿错误必须随返回值上报')
  assert.ok(logs.some((a) => a.includes(boom)), '补偿失败必须进日志，不能空 catch 吞掉')
})

// ---------------------------------------------------------------------------
// B02-03：前端必须消费改名跳过信号
// ---------------------------------------------------------------------------

test('renameOutcome：后端回 skipped=duplicate-name 时必须产出可展示的提示', async () => {
  const { readRenameOutcome } = await import(
    pathToFileURL(abs('student-frontend/src/utils/renameOutcome.js')).href
  )
  const out = readRenameOutcome({
    data: { renamed: { changed: false, skipped: 'duplicate-name', counts: { duty: 0, seat: 0 } } },
  })
  assert.equal(out.skipped, true, '必须识别出「级联被跳过」（实际 ' + JSON.stringify(out) + '）')
  assert.ok(out.message && out.message.length > 0, '必须给出可展示的提示文案（实际 ' + JSON.stringify(out) + '）')
  assert.ok(
    out.message.includes('同名') || out.message.includes('关联'),
    '提示应说明「同名 / 关联记录未同步」（实际 ' + out.message + '）'
  )
})

test('renameOutcome：正常改名（无 skipped）不得误报', async () => {
  const { readRenameOutcome } = await import(
    pathToFileURL(abs('student-frontend/src/utils/renameOutcome.js')).href
  )
  const out = readRenameOutcome({ data: { renamed: { changed: true, counts: { duty: 3, seat: 1 } } } })
  assert.equal(out.skipped, false, '正常改名不得误报（实际 ' + JSON.stringify(out) + '）')
  assert.equal(out.message, '', '正常改名不得弹提示')
  assert.equal(out.counts.duty, 3, 'counts 仍应透出（供调用方按需使用）')
})

test('renameOutcome：响应里没有 renamed 字段时不得报错（其他表的 PUT 也有这个接口）', async () => {
  const { readRenameOutcome } = await import(
    pathToFileURL(abs('student-frontend/src/utils/renameOutcome.js')).href
  )
  const out = readRenameOutcome({ data: { message: '修改成功' } })
  assert.equal(out.skipped, false, '无 renamed 字段时应安静通过')
  assert.equal(out.message, '')
})

test('album 改名：相册名与路径必须清洗（零宽字符/控制字符不能原样落库）', async () => {
  const conn = fx.reset()
  conn.prepare(
    "INSERT INTO albums (id, name, folder_path, kind, sort_order, created_at, updated_at) VALUES (1, '相册甲', 'C:/x', 'folder', 0, '', '')"
  ).run()

  // 名字里塞零宽字符（U+200B）与控制字符，路径里塞首尾空格
  const r = albumStore.updateAlbumFieldsChecked(1, {
    name: '相\u200b册\u0007甲',
    folderPath: '  C:/x  ',
    kind: 'folder',
  }, '')
  assert.equal(r.ok, true, '清洗后应能写入')

  const row = conn.prepare('SELECT name, folder_path FROM albums WHERE id = 1').get()
  assert.ok(
    !/[\u200b\u0007]/.test(row.name),
    '零宽字符/控制字符不能落库（实际 ' + JSON.stringify(row.name) + '）'
  )
  assert.equal(row.name, '相册甲', '名字应清洗成正常文本（实际 ' + JSON.stringify(row.name) + '）')
  assert.equal(row.folder_path, 'C:/x', '路径应去掉首尾空格（实际 ' + JSON.stringify(row.folder_path) + '）')
})

test('album 改名：清洗后为空的名字必须被拒（不能写进空名相册）', async () => {
  const conn = fx.reset()
  conn.prepare(
    "INSERT INTO albums (id, name, folder_path, kind, sort_order, created_at, updated_at) VALUES (1, '相册甲', 'C:/x', 'folder', 0, '', '')"
  ).run()

  const r = albumStore.updateAlbumFieldsChecked(1, { name: '   ', kind: 'folder' }, '')
  assert.equal(r.ok, false, '空名应被拒')
  const row = conn.prepare('SELECT name FROM albums WHERE id = 1').get()
  assert.equal(row.name, '相册甲', '原名不该被覆盖（实际 ' + JSON.stringify(row.name) + '）')
})

// ---------------------------------------------------------------------------
// B02-06：album 删除的两条 DELETE 必须原子
// ---------------------------------------------------------------------------

test('album 的 DELETE /:id：两条 DELETE 中途失败不能留下「照片没了相册还在」的半截状态', async () => {
  const conn = fx.reset()
  const ins = conn.prepare(
    "INSERT INTO albums (id, name, folder_path, kind, sort_order, created_at, updated_at) VALUES (?, '相册甲', 'C:/x', 'folder', 0, '', '')"
  )
  ins.run(1)
  const insP = conn.prepare(
    "INSERT INTO album_photos (album_id, file_path, file_name, file_size, mtime, photo_date, exif_date, date_src, thumb_path) VALUES (1, 'C:/x/a.jpg', 'a.jpg', 1, 0, '', '', '', '')"
  )
  insP.run()
  // 第 1 次写 = 删 album_photos；第 2 次写 = 删 albums → 在这里失败
  fx.inject({ failAt: 2 })

  const r = await fx.call('DELETE', '/api/album/1')
  assert.ok(r.status >= 400, '删除中途失败应报错（实际 ' + r.status + '：' + r.text.slice(0, 160) + '）')

  const albums = conn.prepare('SELECT COUNT(*) AS c FROM albums').get().c
  const photos = conn.prepare('SELECT COUNT(*) AS c FROM album_photos').get().c
  assert.equal(albums, 1, '相册必须还在（实际删掉了 ' + albums + ' 个）')
  assert.equal(
    photos, 1,
    '照片索引必须还在（实际 ' + photos + ' 条）—— 删一半会让相册变成空壳且再删也删不掉'
  )
})

// ---------------------------------------------------------------------------
// 活动页「查看相册」的前置检查：跨相册按日期查有没有照片
// ---------------------------------------------------------------------------

function seedOnePhoto(conn, date) {
  conn.prepare(
    "INSERT INTO albums (id, name, folder_path, kind, sort_order, created_at, updated_at) VALUES (1, '相册甲', 'C:/x', 'folder', 0, '', '')"
  ).run()
  conn.prepare(
    "INSERT INTO album_photos (album_id, file_path, file_name, file_size, mtime, photo_date, exif_date, date_src, thumb_path) VALUES (1, 'C:/x/a.jpg', 'a.jpg', 1, 0, ?, '', 'exif', '')"
  ).run(date)
}

test('date-exists：有那天的照片才回 true，别的日期回 false，非法日期 400', async () => {
  const conn = fx.reset()
  seedOnePhoto(conn, '2026-11-28')

  const hit = await fx.call('GET', '/api/album/date-exists?date=2026-11-28')
  assert.equal(hit.status, 200, hit.text)
  assert.equal(hit.json.data.exists, true)

  const miss = await fx.call('GET', '/api/album/date-exists?date=2026-12-11')
  assert.equal(miss.status, 200, miss.text)
  assert.equal(miss.json.data.exists, false, '没照片的日期必须回 false，前端才不会跳过去')

  const bad = await fx.call('GET', '/api/album/date-exists?date=oops')
  assert.equal(bad.status, 400)
})

test('[变异反证] 日期过滤被改坏时，photoDateExists 必须给出相反答案', () => {
  const conn = fx.reset()
  seedOnePhoto(conn, '2026-11-28')

  const guard = albumStore.photoDateExists
  assert.equal(guard('2026-11-28'), true)
  const broken = loadMutated('student-backend/services/albumStore.js', (src) => src.replace(
    'SELECT 1 FROM album_photos WHERE photo_date = ? LIMIT 1',
    'SELECT 1 FROM album_photos WHERE photo_date <> ? LIMIT 1',
  ))
  assert.equal(broken.photoDateExists('2026-11-28'), false, '变异后仍与原实现同答案 = 假绿')
  assert.notEqual(broken.photoDateExists('2026-11-27'), guard('2026-11-27'))
})
