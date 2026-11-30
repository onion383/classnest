// =========================================================================
// bundle-restore.test.js —— v3 备份包落盘：能测的必须测到，因为它动的是整库 + 全部文件
//
// 事故面（这条链路最怕的四种）：
//   ① 包里没有某个目录 → 把本机那个目录清空（「只含库文件的小包」= 收据全丢）
//   ② 包是坏的 / 缺库文件 → 已经换掉了一半，新旧混在一起
//   ③ 解不出来就把临时目录留在用户数据目录里（GB 级残留）
//   ④ 登录中恢复和新机恢复各写一份落盘逻辑 → 一份改了、另一份没改
//
// 判据：每个用例都断言「失败时本机数据一格没动」，而不只是「报错了」。
// =========================================================================
const path = require('node:path')
const { abs } = require('#testjs/paths')
const fs = require('node:fs')
const os = require('node:os')
const test = require('node:test')
const assert = require('node:assert/strict')
const { createRequire } = require('node:module')

const backendRequire = createRequire(abs('student-backend/package.json'))

const WORK = fs.mkdtempSync(path.join(os.tmpdir(), 'bundle-restore-'))
// 这个目录只在单个文件进程里用，进程退出时删掉：否则每跑一次 tests 就在 %TEMP% 留一份
// 「解出来的 bundle + 假 db」目录。
process.on('exit', () => {
  try { fs.rmSync(WORK, { recursive: true, force: true }) } catch (_) { /* 仍被占用就留给系统清理 */ }
})
process.env.DB_MASTER_KEY = process.env.DB_MASTER_KEY || 'unit-test-master-key'
process.env.DATA_DIR = WORK

// ---- 假 dbManager：落点全指向 WORK 下的子目录，写库/钥匙解密只记调用 ----
const calls = []
const fakeDbManager = {
  dataDir: WORK,
  uploadsDir: path.join(WORK, 'uploads'),
  uploadsDirFor: (slug) => path.join(WORK, 'uploads', slug),
  trashDir: path.join(WORK, 'album-trash'),
  trashDirFor: (slug) => path.join(WORK, 'album-trash', slug),
  receiptTrashDir: path.join(WORK, 'receipt-trash'),
  receiptTrashDirFor: (slug) => path.join(WORK, 'receipt-trash', slug),
  skillsDir: (slug) => path.join(WORK, 'ai-skills', slug),
  snapshotsDir: (slug) => path.join(WORK, 'snapshots', slug),
  decryptBundleKey: (args) => {
    calls.push({ fn: 'decryptBundleKey', args })
    if (args.password === 'wrong') throw new Error('密码不正确，无法解开备份包')
    return Buffer.from('fake-db-key-32-bytes-long-xxxxx')
  },
  restoreBundle: (args) => {
    calls.push({ fn: 'restoreBundle', args })
    return { slug: args.slug, username: args.username }
  },
  wrapKey: (key) => `wrapped:${key}`,
  registryImportRow: (row) => { calls.push({ fn: 'registryImportRow', row }) },
  accountImportRow: (row) => { calls.push({ fn: 'accountImportRow', row }) },
  linkAccount: (username, hash) => { calls.push({ fn: 'linkAccount', username, hash }); return 1 },
  backfillPasswordHash: () => {},
  registryDelete: () => {},
  evictConn: () => {},
  dbFilePath: (slug) => path.join(WORK, 'core', `${slug}.db`),
  writeMemory: (slug, text) => { calls.push({ fn: 'writeMemory', slug, text }) },
}
const dbManagerPath = require.resolve(abs('student-backend/dbManager/dbManager.js'))
require.cache[dbManagerPath] = {
  id: dbManagerPath,
  filename: dbManagerPath,
  loaded: true,
  exports: fakeDbManager,
}

const { writeBundle } = require('../../../student-backend/services/backupArchive')
const { receiveAndVerify, applyVerifiedAccountBundle, dropTmp, buildRegistryRow } = require('../../../student-backend/services/bundleRestore')

let seq = 0
function dir(name) {
  const p = path.join(WORK, `t${++seq}-${name}`)
  fs.mkdirSync(p, { recursive: true })
  return p
}

// 造一个真 zip：db/ 下放个假库文件，按需附带若干用户目录
async function makeBundle({ slug = '@aaaaaaaaaaaa', username = '张三', encrypted = true, dirs = [] } = {}) {
  const src = dir('src')
  const dbFile = path.join(src, 'x.db')
  fs.writeFileSync(dbFile, '假库内容')
  const base = `classes/${slug}`
  const plan = {
    meta: {
      version: 5,
      slug,
      username,
      account: { username, passwordHash: 'hash', role: 'teacher' },
      classes: [{ slug, className: '测试班', encrypted, key: 'k', registry: { protect: 0, class_name: '测试班' } }],
    },
    files: [{ name: `${base}/db/x.db`, path: dbFile }],
    texts: [{ name: `${base}/memory.md`, data: '# 记忆' }],
    dirs: dirs.map((d) => ({ prefix: `${base}/${d.prefix}`, dir: d.dir })),
  }
  const zipPath = path.join(src, 'bundle.zip')
  const ws = fs.createWriteStream(zipPath)
  await writeBundle(plan, ws)
  ws.end()
  await new Promise((r) => ws.on('close', r))
  return zipPath
}

// 模拟 multer 的落地上传文件
function asUpload(zipPath) {
  const p = dir('upload') + '/file.zip'
  fs.copyFileSync(zipPath, p)
  return { path: p, originalname: 'backup.zip' }
}

async function unpack(zipPath) {
  const recv = await receiveAndVerify(asUpload(zipPath))
  return recv
}

function seed(dirPath, files) {
  fs.mkdirSync(dirPath, { recursive: true })
  for (const [name, body] of Object.entries(files)) fs.writeFileSync(path.join(dirPath, name), body)
}

// ---------------------------------------------------------------------------
// ① 正常包：库、目录、记忆全落盘，旧目录进 .bak
// ---------------------------------------------------------------------------
test('正常包：库写入、按班目录整份替换（旧文件进 .bak 可回滚）、memory 覆盖', async () => {
  calls.length = 0
  const up = dir('bundle-uploads')
  seed(up, { '收据A.pdf': '新收据' })
  const zip = await makeBundle({ dirs: [{ prefix: 'uploads', dir: up }] })
  // 本机该班已有旧收据：按班隔离后整份替换，旧文件进 .bak（C-041 可回滚）
  seed(fakeDbManager.uploadsDirFor('@aaaaaaaaaaaa'), { '旧收据.pdf': '旧内容' })

  const recv = await unpack(zip)
  const out = await applyVerifiedAccountBundle({ ...recv, body: {} })

  assert.equal(fs.readFileSync(path.join(fakeDbManager.uploadsDirFor('@aaaaaaaaaaaa'), '收据A.pdf'), 'utf8'), '新收据', '包内文件合入')
  assert.ok(!fs.existsSync(path.join(fakeDbManager.uploadsDirFor('@aaaaaaaaaaaa'), '旧收据.pdf')),
    '按班整份替换：旧收据不再留在位（已进 .bak，可回滚）')
  assert.equal(out.classes[0].dirs, 1, '应只替换 uploads 一个目录')
  const dest = fakeDbManager.uploadsDirFor('@aaaaaaaaaaaa')
  const bakDirs = fs.readdirSync(path.dirname(dest)).filter((n) => n.startsWith(path.basename(dest) + '.bak-'))
  assert.ok(bakDirs.some((n) => fs.existsSync(path.join(path.dirname(dest), n, '旧收据.pdf'))),
    '旧文件必须进 .bak，失败可整体回滚（C-041）')

  const restored = calls.find((c) => c.fn === 'restoreBundle')
  assert.ok(restored, '必须调用 restoreBundle 落库')
  assert.equal(restored.args.slug, '@aaaaaaaaaaaa')
  // 2-11 之后：传 srcPath（解包目录里现成的库文件），不再读进内存转 base64
  assert.ok(typeof restored.args.srcPath === 'string', '应传 srcPath 而不是 base64')
  assert.equal(fs.readFileSync(restored.args.srcPath, 'utf8'), '假库内容', '库内容要逐字节带过去')
  assert.equal(restored.args.data, undefined, '不再走 base64 中转（100MB 库会白占约 230MB 堆）')
  assert.ok(restored.args.dbKey, '加密包必须解出库钥匙')
  assert.equal(calls.filter((c) => c.fn === 'writeMemory').length, 1)
  dropTmp(recv.tmpDir, null)
})

// ---------------------------------------------------------------------------
// ② 包里没有这个目录 → 本机那个目录原样保留（最典型的静默数据丢失）
// ---------------------------------------------------------------------------
test('包里没有 uploads → 本机 uploads 原样保留，绝不清空', async () => {
  calls.length = 0
  const zip = await makeBundle({ dirs: [] })
  seed(fakeDbManager.uploadsDirFor('@aaaaaaaaaaaa'), { '现有的.pdf': '不能丢' })

  const recv = await unpack(zip)
  const out = await applyVerifiedAccountBundle({ ...recv, body: {} })

  assert.equal(fs.readFileSync(path.join(fakeDbManager.uploadsDirFor('@aaaaaaaaaaaa'), '现有的.pdf'), 'utf8'), '不能丢')
  assert.equal(out.classes[0].dirs, 0, '没内容就不该报告替换过')
  dropTmp(recv.tmpDir, null)
})

test('包里 uploads 是空目录 → 同样不替换（空目录等于没有）', async () => {
  calls.length = 0
  const empty = dir('empty-uploads')
  const zip = await makeBundle({ dirs: [{ prefix: 'uploads', dir: empty }] })
  seed(fakeDbManager.uploadsDirFor('@aaaaaaaaaaaa'), { '现有的.pdf': '不能丢' })

  const recv = await unpack(zip)
  await applyVerifiedAccountBundle({ ...recv, body: {} })

  assert.equal(fs.readFileSync(path.join(fakeDbManager.uploadsDirFor('@aaaaaaaaaaaa'), '现有的.pdf'), 'utf8'), '不能丢')
  dropTmp(recv.tmpDir, null)
})
// 注：ZIP 本身不保存空目录条目，所以「空目录」在真实包里表现为路径压根不存在，
// `length > 0` 与只判 isDirectory() 在这条用例上是**等价变异**（删掉前者不会变红）。
// 保留 length > 0 是为了手工构造的包（或未来改用别的归档格式）也不清空现有目录。

test('包里没有 memory.md → 不覆盖现有记忆（别把 AI 记忆清空）', async () => {
  calls.length = 0
  const src = dir('no-memory')
  const dbFile = path.join(src, 'x.db')
  fs.writeFileSync(dbFile, '假库内容')
  const zipPath = path.join(src, 'b.zip')
  const ws = fs.createWriteStream(zipPath)
  await writeBundle({
    meta: {
      version: 5, slug: '@aaaaaaaaaaaa', username: '张三',
      account: { username: '张三', passwordHash: 'hash', role: 'teacher' },
      classes: [{ slug: '@aaaaaaaaaaaa', encrypted: false, registry: { class_name: '测试班' } }],
    },
    files: [{ name: 'classes/@aaaaaaaaaaaa/db/x.db', path: dbFile }],
  }, ws)
  ws.end()
  await new Promise((r) => ws.on('close', r))

  const recv = await receiveAndVerify(asUpload(zipPath))
  await applyVerifiedAccountBundle({ ...recv, body: {} })
  assert.equal(calls.filter((c) => c.fn === 'writeMemory').length, 0, '包里没有记忆就不该调 writeMemory')
  dropTmp(recv.tmpDir, null)
})

// ---------------------------------------------------------------------------
// ③ 坏包 / 缺库文件：报错，且本机数据一格没动
// ---------------------------------------------------------------------------
test('包里没有 db/ 库文件 → 报错，且一个目录都没替换', async () => {
  calls.length = 0
  const src = dir('no-db')
  const pkgUploads = dir('no-db-package-uploads')
  seed(pkgUploads, { '新.pdf': 'x' })
  const zipPath = path.join(src, 'b.zip')
  const ws = fs.createWriteStream(zipPath)
  // 故意只有 uploads、没有 db/ —— 用来证「先确认库文件存在，再动目录」这个顺序
  await writeBundle({
    meta: {
      version: 5, slug: '@aaaaaaaaaaaa', username: '张三',
      account: { username: '张三', passwordHash: 'hash', role: 'teacher' },
      classes: [{ slug: '@aaaaaaaaaaaa', registry: { class_name: '测试班' } }],
    },
    texts: [{ name: 'classes/@aaaaaaaaaaaa/memory.md', data: 'x' }],
    dirs: [{ prefix: 'classes/@aaaaaaaaaaaa/uploads', dir: pkgUploads }],
  }, ws)
  ws.end()
  await new Promise((r) => ws.on('close', r))

  seed(fakeDbManager.uploadsDirFor('@aaaaaaaaaaaa'), { '现有的.pdf': '不能丢' })

  const recv = await receiveAndVerify(asUpload(zipPath))
  await assert.rejects(
    () => applyVerifiedAccountBundle({ ...recv, body: {} }),
    /缺少数据库文件/,
  )
  assert.equal(fs.readFileSync(path.join(fakeDbManager.uploadsDirFor('@aaaaaaaaaaaa'), '现有的.pdf'), 'utf8'), '不能丢')
  assert.ok(!fs.existsSync(path.join(fakeDbManager.uploadsDirFor('@aaaaaaaaaaaa'), '新.pdf')), '报错前不许替换目录')
  assert.equal(calls.find((c) => c.fn === 'restoreBundle'), undefined, '缺库文件时绝不能先落库')
  dropTmp(recv.tmpDir, null)
})

test('加密包密码错误 → 抛错，库与目录都没动', async () => {
  calls.length = 0
  const up = dir('wrong-pwd-uploads')
  seed(up, { '新.pdf': 'x' })
  const zip = await makeBundle({ dirs: [{ prefix: 'uploads', dir: up }] })
  seed(fakeDbManager.uploadsDirFor('@aaaaaaaaaaaa'), { '现有的.pdf': '不能丢' })

  const recv = await unpack(zip)
  await assert.rejects(
    () => applyVerifiedAccountBundle({ ...recv, body: { password: 'wrong' } }),
    /密码不正确/,
  )
  assert.equal(calls.find((c) => c.fn === 'restoreBundle'), undefined)
  assert.equal(fs.readFileSync(path.join(fakeDbManager.uploadsDirFor('@aaaaaaaaaaaa'), '现有的.pdf'), 'utf8'), '不能丢')
  dropTmp(recv.tmpDir, null)
})

test('包里的文件被篡改 → receiveAndVerify 就失败，本机数据不受影响', async () => {
  const zip = await makeBundle({ dirs: [] })
  // 把 zip 尾部改写：中央目录/条目内容坏掉，校验或解压必然失败
  const buf = fs.readFileSync(zip)
  buf[buf.length - 60] = buf[buf.length - 60] ^ 0xff
  const broken = path.join(dir('broken'), 'b.zip')
  fs.writeFileSync(broken, buf)

  seed(fakeDbManager.uploadsDirFor('@aaaaaaaaaaaa'), { '现有的.pdf': '不能丢' })
  await assert.rejects(() => receiveAndVerify(asUpload(broken)))
  assert.equal(fs.readFileSync(path.join(fakeDbManager.uploadsDirFor('@aaaaaaaaaaaa'), '现有的.pdf'), 'utf8'), '不能丢')
})

// ---------------------------------------------------------------------------
// ④ 临时目录不留在用户数据目录里
// ---------------------------------------------------------------------------
test('解包失败时临时目录被清掉（不在数据目录留 GB 级残骸）', async () => {
  const broken = path.join(dir('bad'), 'b.zip')
  fs.writeFileSync(broken, 'this is not a zip at all')

  const before = fs.readdirSync(WORK).filter((n) => n.startsWith('.restore-'))
  await assert.rejects(() => receiveAndVerify(asUpload(broken)))
  const after = fs.readdirSync(WORK).filter((n) => n.startsWith('.restore-'))
  assert.equal(after.length, before.length, '.restore-* 临时目录必须清干净')
})

test('dropTmp 同时清临时目录与上传文件，且对 null 不抛', () => {
  const t = dir('drop-tmp')
  const f = path.join(dir('drop-file'), 'x.zip')
  fs.writeFileSync(f, 'x')
  dropTmp(t, f)
  assert.ok(!fs.existsSync(t))
  assert.ok(!fs.existsSync(f))
  assert.doesNotThrow(() => dropTmp(null, null))
})

// ---------------------------------------------------------------------------
// ④-b v5 账号包：两个班一次恢复，班名/隐私标记/账号凭证/偏好一起落位
// ---------------------------------------------------------------------------
test('v5 账号包：两个班一次恢复，registry 整行与账号凭证不再靠首次登录补', async () => {
  calls.length = 0
  const slugs = ['@aaaaaaaaaaaa', '@bbbbbbbbbbbb']
  const src = dir('account-src')
  const files = []
  const dirs = []
  for (const slug of slugs) {
    const dbFile = path.join(src, `${slug}.db`)
    fs.writeFileSync(dbFile, `库-${slug}`)
    files.push({ name: `classes/${slug}/db/${slug}.db`, path: dbFile })
    const up = dir(`account-up-${slug}`)
    seed(up, { '收据.txt': slug })
    dirs.push({ prefix: `classes/${slug}/uploads`, dir: up })
  }
  const zipPath = path.join(src, 'account.zip')
  const ws = fs.createWriteStream(zipPath)
  await writeBundle({
    meta: {
      version: 5,
      username: '张老师',
      account: { username: '张老师', passwordHash: 'hash-1', role: 'teacher' },
      classes: slugs.map((slug, i) => ({
        slug,
        encrypted: false,
        className: i === 0 ? '一班' : '二班',
        registry: { class_name: i === 0 ? '一班' : '二班', protect: i === 1 ? 1 : 0, wrapped_by_mnemonic: i === 1 ? 'm-wrap' : '' },
      })),
      prefs: { mergeNotifications: '0', days: 90, evil: 'x' },
    },
    files,
    dirs,
  }, ws)
  ws.end()
  await new Promise((r) => ws.on('close', r))

  const recv = await unpack(zipPath)
  const out = await applyVerifiedAccountBundle({ ...recv, body: {} })
  assert.equal(out.classes.length, 2)
  assert.deepEqual(out.classes.map((c) => c.className), ['一班', '二班'])

  const rows = calls.filter((c) => c.fn === 'restoreBundle').map((c) => c.args.registryRow)
  assert.equal(rows.length, 2, '每个班都要带整行 registry 落库')
  assert.equal(rows[0].class_name, '一班')
  assert.equal(rows[1].class_name, '二班')
  assert.equal(rows[1].protect, 1, '隐私班必须保住 protect')
  assert.equal(rows[1].wrapped_by_mnemonic, 'm-wrap', '隐私包裹原样带回来')

  const acc = calls.find((c) => c.fn === 'accountImportRow')
  assert.ok(acc, '账号凭证必须随包落位，不能等首次登录补建')
  assert.equal(acc.row.passwordHash, 'hash-1')
  assert.ok(calls.find((c) => c.fn === 'linkAccount'), '两班要挂到同一个账号')
  assert.deepEqual(out.prefs, { mergeNotifications: '0', days: 90 }, '字符串偏好走白名单，登录天数单独归一')
  for (const slug of slugs) {
    assert.equal(fs.readFileSync(path.join(fakeDbManager.uploadsDirFor(slug), '收据.txt'), 'utf8'), slug)
  }
  dropTmp(recv.tmpDir, null)
})

test('纯函数 buildRegistryRow：班名 / 隐私标记 / 归属一行不丢', () => {
  const row = buildRegistryRow({
    slug: '@cccccccccccc',
    className: '包内班名',
    registry: {
      class_name: '表内班名', protect: 1, wrapped_key: '', wrapped_by_mnemonic: 'm',
      kdf_salt: 'salt', mnemonic_salt: 'msalt', kdf_params_mnemonic: 'p', account_id: 7,
    },
  }, '张老师', 'key', true)
  assert.equal(row.class_name, '表内班名')
  assert.equal(row.protect, 1)
  assert.equal(row.wrapped_key, '', '隐私班不能落主密钥包裹')
  assert.equal(row.wrapped_by_mnemonic, 'm')
  assert.equal(row.kdf_salt, 'salt')
  assert.equal(row.mnemonic_salt, 'msalt')
  assert.equal(row.account_id, 7)
})

test('变异反证：删掉班名与隐私保留逻辑，纯函数判据必须红', () => {
  const src = fs.readFileSync(abs('student-backend/services/bundleRestore.js'), 'utf8')
  const body = src.slice(src.indexOf('function buildRegistryRow'), src.indexOf('function findDbFile'))
  const mutatedBody = body
    .replace("wrapped_key: protect ? String(rec.wrapped_key || '') : (encrypted ? dbManager.wrapKey(dbKey) : ''),", "wrapped_key: '',")
    .replace("class_name: String(rec.class_name || c.className || '')", "class_name: ''")
  const mutated = new Function('dbManager', `${mutatedBody}\nreturn buildRegistryRow`)(fakeDbManager)
  const row = mutated({ slug: '@cccccccccccc', registry: { class_name: '班名', protect: 1, wrapped_by_mnemonic: 'm' } }, '张老师', 'key', true)
  assert.equal(row.class_name, '', '变异后班名应被抹掉')
  assert.equal(row.protect, 1)
  assert.equal(row.wrapped_key, '', '变异后主密钥包裹被去掉')
})

// ---------------------------------------------------------------------------
// ⑤ 接线：恢复入口都走 bundleRestore，路由里没有任何自己写库的实现
// ---------------------------------------------------------------------------
test('接线：恢复入口走 bundleRestore，路由里没有任何自己写库的实现', () => {
  const src = fs.readFileSync(abs('student-backend/routes/account.js'), 'utf8')
  assert.match(src, /require\('\.\.\/services\/bundleRestore'\)/, '必须引用共享 service')
  // X2-02：登录态 /restore-zip 已下线（前端零调用），仅剩离线入口；
  // 判据从「两个入口各一次」收紧为「唯一入口各一次」，仍不许任何一处自己实现。
  assert.equal((src.match(/applyVerifiedAccountBundle\(/g) || []).length, 1, '唯一入口调一次，不能有一处自己实现')
  assert.equal((src.match(/receiveAndVerify\(/g) || []).length, 1, '解包校验也必须是同一个入口')

  // v2 的 /restore 与 /restore-offline、登录态 /restore-zip 均已下线。
  // 判据相应收紧：路由层不许再出现任何直接写库的调用，且旧入口不能回潮。
  assert.equal((src.match(/dbManager\.restoreBundle\(/g) || []).length, 0,
    '路由里不许自己写库，必须走 bundleRestore service')
  assert.equal(src.indexOf("router.post('/restore',"), -1, 'v2 /restore 已下线，不应回潮')
  assert.equal(src.indexOf("router.post('/restore-offline'"), -1, 'v2 /restore-offline 已下线，不应回潮')
  assert.equal(src.indexOf("router.post('/restore-zip',"), -1, '登录态 /restore-zip 已下线，不应回潮')
})

test('接线：离线入口在动数据之前卡住 slug 格式与覆盖确认', () => {
  const src = fs.readFileSync(abs('student-backend/routes/account.js'), 'utf8')
  const at = src.indexOf("router.post('/restore-zip-offline'")
  assert.ok(at > 0, '缺少离线恢复路由')
  const applyAt = src.indexOf('applyVerifiedAccountBundle(', at)
  assert.ok(applyAt > at, '离线入口没有调用落盘')
  const head = src.slice(at, applyAt) // 只看「拿到包之后、动数据之前」这一段

  // bundle.json 在用户手里，可以被改。slug 会被拼进 ai-skills/<slug>、snapshots/<slug>，
  // 所以格式校验必须在落盘之前 —— 不能指望下游 restoreBundle 兜底（那是最后一道）。
  assert.match(head, /\^@\[0-9a-f\]\{12\}\$/, '缺少 slug 格式校验：恶意包里可以写 ../../ 之类')
  assert.match(head, /needConfirm/, '缺少覆盖确认：本机已有同账号时不许静默覆盖')
  // v5 改为整行落位保住 protect / 隐私包裹，不再用主密钥重新包裹而降级。
  const svc = fs.readFileSync(abs('student-backend/services/bundleRestore.js'), 'utf8')
  assert.match(svc, /buildRegistryRow\(c, username, dbKey, encrypted\)/, '落库必须走整行构造')
  assert.match(svc, /wrapped_key: protect \?/, '隐私班不能落主密钥包裹')
  const backup = fs.readFileSync(abs('student-backend/dbManager/dbManager.backup.js'), 'utf8')
  assert.match(backup, /registryImportRow\(registryRow\)/, '整行必须真正写回 index.db')
})
