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
  // 阶段①在临时目录里写新密码：假连接接受 prepare/pragma/close，并记下写的哈希。
  openFile: (dbPath, dbKey, encrypted) => ({
    prepare(sql) {
      return {
        get: () => ({ id: 7 }),
        run: (hash, id) => calls.push({ fn: 'tempWritePassword', dbPath, hash, id }),
      }
    },
    pragma: () => {},
    close: () => {},
  }),
  serializeScryptParams: (p) => JSON.stringify(p),
  wrapKeyByPrivacySecret: (key, secret, salt) => `wrapped:${key}:${secret}:${salt}`,
  restoreBundle: (args) => {
    calls.push({ fn: 'restoreBundle', args })
    return { slug: args.slug, username: args.username }
  },
  wrapKey: (key) => `wrapped:${key}`,
  derivePrivacyKey: (pwd, salt) => require('node:crypto').createHash('sha256').update(String(pwd) + String(salt)).digest(),
  newPrivacySalt: () => 'test-salt',
  SCRYPT_PARAMS: { N: 1024, r: 8, p: 1 },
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
const { createFilesContainer, createBundleContainer } = require('../../../student-backend/services/filesContainer')

// 恢复现在必须同时给新登录密码：统一通过这里注入，避免 14 个调用点各自补参数。
const NEW_PASSWORD = 'new-login-password'
const NEW_HASH = 'hash:new-login-password'
function apply(args) {
  return applyVerifiedAccountBundle({ newPassword: NEW_PASSWORD, newHash: NEW_HASH, ...args })
}

let seq = 0
function dir(name) {
  const p = path.join(WORK, `t${++seq}-${name}`)
  fs.mkdirSync(p, { recursive: true })
  return p
}

// 造一个真 zip：db/ 下放个假库文件，按需附带若干用户目录
async function makeBundle({ slug = '@aaaaaaaaaaaa', username = '张三', encrypted = true, dirs = [], account, fileEntries = [], filesMode = 'plain' } = {}) {
  const src = dir('src')
  const dbFile = path.join(src, 'x.db')
  fs.writeFileSync(dbFile, '假库内容')
  const base = `classes/${slug}`
  const plan = {
    meta: {
      version: 5,
      filesMode,
      slug,
      username,
      account: account || { username, passwordHashOmitted: true, role: 'teacher' },
      classes: [{ slug, className: '测试班', encrypted, key: 'k', registry: { protect: 0, class_name: '测试班' } }],
    },
    files: [{ name: `${base}/db/x.db`, path: dbFile }, ...fileEntries],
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
  const out = await apply({ ...recv, body: {} })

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
  // @pin student-backend/services/bundleRestore.js#restoreBundle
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
  const out = await apply({ ...recv, body: {} })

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
  await apply({ ...recv, body: {} })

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
      version: 5, filesMode: 'plain', slug: '@aaaaaaaaaaaa', username: '张三',
      account: { username: '张三', passwordHashOmitted: true, role: 'teacher' },
      classes: [{ slug: '@aaaaaaaaaaaa', encrypted: false, registry: { class_name: '测试班' } }],
    },
    files: [{ name: 'classes/@aaaaaaaaaaaa/db/x.db', path: dbFile }],
  }, ws)
  ws.end()
  await new Promise((r) => ws.on('close', r))

  const recv = await receiveAndVerify(asUpload(zipPath))
  await apply({ ...recv, body: {} })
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
      version: 5, filesMode: 'plain', slug: '@aaaaaaaaaaaa', username: '张三',
      account: { username: '张三', passwordHashOmitted: true, role: 'teacher' },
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
    () => apply({ ...recv, body: {} }),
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
    () => apply({ ...recv, body: { password: 'wrong' } }),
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
      filesMode: 'plain',
      username: '张老师',
      account: { username: '张老师', passwordHashOmitted: true, role: 'teacher' },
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
  const out = await apply({ ...recv, body: {} })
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
  assert.equal(acc.row.password_hash, NEW_HASH, '恢复即设密：账号直接写真哈希，没有待设密中间态')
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
  // @pin student-backend/routes/account.js#applyVerifiedAccountBundle
  assert.match(src, /require\('\.\.\/services\/bundleRestore'\)/, '必须引用共享 service')
  // X2-02：登录态 /restore-zip 已下线（前端零调用），仅剩离线入口；
  // 判据从「两个入口各一次」收紧为「唯一入口各一次」，仍不许任何一处自己实现。
  assert.equal((src.match(/applyVerifiedAccountBundle\(/g) || []).length, 2,
    '预检 + 恢复各一次，都走同一个 service，不许路由自己写库')
  assert.equal((src.match(/receiveAndVerify\(/g) || []).length, 2, '预检与恢复共用同一份解包校验')
  const precheckAt = src.indexOf("router.post('/restore-zip-offline/precheck'")
  const restoreAt = src.indexOf("router.post('/restore-zip-offline'", precheckAt + 1)
  assert.ok(precheckAt > 0 && restoreAt > precheckAt, '路由定位变了，需同步改测试')
  // @pin student-backend/routes/account.js#applyVerifiedAccountBundle
  assert.match(src.slice(precheckAt, restoreAt), /verifyKeysOnly: true/, '预检那一趟不能落盘')
  assert.equal(src.slice(restoreAt).includes('verifyKeysOnly: true'), false, '真正恢复必须落盘')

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

// ---------------------------------------------------------------------------
// ⑥ X-01/X-02：新版包不携带登录哈希 → 恢复后落「待设密」哨兵
// ---------------------------------------------------------------------------
test('新版包恢复后直接写新登录密码哈希，没有待设密哨兵', async () => {
  calls.length = 0
  const zip = await makeBundle({
    account: { username: '张三', passwordHashOmitted: true, role: 'teacher' },
  })
  const recv = await unpack(zip)
  const out = await apply({ ...recv, body: {} })

  const row = calls.find((c) => c.fn === 'accountImportRow').row
  assert.equal(row.password_hash, NEW_HASH, '恢复即设密，账号立即可用')
  assert.notEqual(row.password_hash, '', '空 hash 会被判成免密账号（V11-Q-03）')
  assert.equal(out.pendingPassword, undefined, '不再有待设密标记')
  dropTmp(recv.tmpDir, null)
})

test('⑥b 明文/免密档包恢复后仍是免密：不写哈希、不往库里塞密码', async () => {
  for (const level of ['plain', 'nopass']) {
    calls.length = 0
    const zip = await makeBundle({
      account: { username: '张三', passwordHashOmitted: true, level, role: 'teacher' },
    })
    const recv = await unpack(zip)
    // 没有新密码/哈希也要能恢复：这两档本来就没有登录密码
    const out = await applyVerifiedAccountBundle({ ...recv, body: {} })
    const row = calls.find((c) => c.fn === 'accountImportRow').row
    assert.equal(row.password_hash, '', `${level} 档不能写出登录哈希`)
    assert.equal(calls.find((c) => c.fn === 'linkAccount').hash, '', `${level} 档账号表哈希也要空`)
    assert.equal(calls.some((c) => c.fn === 'tempWritePassword'), false, `${level} 档不能往库里写密码`)
    assert.equal(out.pendingPassword, undefined)
    dropTmp(recv.tmpDir, null)
  }
})

test('[变异反证] 免密档也写库内密码：明文包被升级成密码模式 → 判据必须红', async () => {
  const svcPath = abs('student-backend/services/bundleRestore.js')
  const original = fs.readFileSync(svcPath, 'utf8')
  const guard = "      if (needsNewPassword) tmpConn.prepare('UPDATE users SET password = ? WHERE id = ?').run(newHash, u.id)"
  const mutant = original.replace(guard,
    "      tmpConn.prepare('UPDATE users SET password = ? WHERE id = ?').run(newHash, u.id)")
  assert.notEqual(mutant, original, '变异没匹配到免密档跳过写密码的守卫，需同步改测试')
  const mutantPath = svcPath + '.nopass-mutant.cjs'
  fs.writeFileSync(mutantPath, mutant)
  try {
    const mod = require(mutantPath)
    const zip = await makeBundle({
      account: { username: '张三', passwordHashOmitted: true, level: 'plain', role: 'teacher' },
    })
    const recv = await unpack(zip)
    calls.length = 0
    await mod.applyVerifiedAccountBundle({ ...recv, body: {} })
    assert.equal(calls.some((c) => c.fn === 'tempWritePassword'), true,
      '摘掉守卫后明文包也被写密码 —— 判据必须抓到')
    dropTmp(recv.tmpDir, null)
  } finally {
    fs.rmSync(mutantPath, { force: true })
  }
})

test('老包（没有 passwordHashOmitted 标记）直接被拒，不做兼容', async () => {
  calls.length = 0
  const zip = await makeBundle({ account: { username: '张三', passwordHash: 'hash', role: 'teacher' } })
  const recv = await unpack(zip)
  await assert.rejects(() => apply({ ...recv, body: {} }), /新版账号标记/)
  assert.equal(calls.some((c) => c.fn === 'accountImportRow'), false, '老包不能被悄悄导进去')
  dropTmp(recv.tmpDir, null)
})

test('[变异反证] 抹掉老包拒绝守卫：老包会被导入，判据必须抓到', async () => {
  const svcPath = abs('student-backend/services/bundleRestore.js')
  const original = fs.readFileSync(svcPath, 'utf8')
  const guard = "  if (!meta.account || meta.account.passwordHashOmitted !== true) {\n    throw new Error('备份包缺少新版账号标记，请用新版导出账号备份')\n  }\n"
  const mutant = original.replace(guard, '')
  assert.notEqual(mutant, original, '变异没匹配到老包拒绝守卫，需同步改测试')
  const mutantPath = svcPath + '.mutant.cjs'
  fs.writeFileSync(mutantPath, mutant)
  try {
    const mod = require(mutantPath)
    const zip = await makeBundle({ account: { username: '张三', passwordHash: 'hash', role: 'teacher' } })
    const recv = await unpack(zip)
    calls.length = 0
    await mod.applyVerifiedAccountBundle({ newPassword: NEW_PASSWORD, newHash: NEW_HASH, ...recv, body: {} })
    assert.equal(calls.find((c) => c.fn === 'accountImportRow').row.password_hash, NEW_HASH,
      '守卫摘掉后老包应被导入 —— 判据必须抓到')
    dropTmp(recv.tmpDir, null)
  } finally {
    fs.rmSync(mutantPath, { force: true })
  }
})

// ---------------------------------------------------------------------------
// ⑦ X-07 B：外层只有 files.bin，恢复时解密解压回按班目录
// ---------------------------------------------------------------------------
test('files.bin 容器：外层看不到照片，恢复后照片/收据按班还原', async () => {
  calls.length = 0
  const srcUploads = dir('encrypted-uploads')
  seed(srcUploads, { '照片.jpg': '加密照片内容' })
  const container = await createFilesContainer(
    [{ prefix: 'classes/@aaaaaaaaaaaa/uploads', dir: srcUploads }], 'export-password')
  try {
    const zip = await makeBundle({
      encrypted: false,
      filesMode: 'encrypted',
      fileEntries: [{ name: 'classes/@aaaaaaaaaaaa/files.bin', path: container.file }],
    })
    const recv = await unpack(zip)
    const raw = fs.readFileSync(path.join(recv.tmpDir, 'classes/@aaaaaaaaaaaa/files.bin'))
    assert.equal(raw.includes(Buffer.from('照片.jpg')), false, '外层包内必须是密文')

    const dest = fakeDbManager.uploadsDirFor('@aaaaaaaaaaaa')
    seed(dest, { '旧照片.jpg': '旧内容' })
    const out = await apply({ ...recv, body: { password: 'export-password' } })
    assert.equal(out.classes[0].dirs, 1, '容器里的目录也要按一份落位')
    assert.equal(fs.readFileSync(path.join(dest, '照片.jpg'), 'utf8'), '加密照片内容')
    assert.ok(!fs.existsSync(path.join(dest, '旧照片.jpg')), '整份替换仍按 C-041 回滚壳语义')
    dropTmp(recv.tmpDir, null)
  } finally {
    container.cleanup()
  }
})

test('files.bin 口令不对：恢复失败且不替换任何目录', async () => {
  calls.length = 0
  const srcUploads = dir('encrypted-uploads-wrong')
  seed(srcUploads, { '照片.jpg': '加密照片内容' })
  const container = await createFilesContainer(
    [{ prefix: 'classes/@aaaaaaaaaaaa/uploads', dir: srcUploads }], 'export-password')
  try {
    const zip = await makeBundle({
      encrypted: false,
      filesMode: 'encrypted',
      fileEntries: [{ name: 'classes/@aaaaaaaaaaaa/files.bin', path: container.file }],
    })
    const recv = await unpack(zip)
    const dest = fakeDbManager.uploadsDirFor('@aaaaaaaaaaaa')
    seed(dest, { '旧照片.jpg': '不能丢' })
    await assert.rejects(() => apply({ ...recv, body: { password: 'wrong' } }), /auth|decrypt|解密/i)
    assert.equal(fs.readFileSync(path.join(dest, '旧照片.jpg'), 'utf8'), '不能丢', '解密失败时本机照片不能被替换')
    dropTmp(recv.tmpDir, null)
  } finally {
    container.cleanup()
  }
})

test('不兼容过渡包：缺 filesMode 标记 / 标记加密却缺 files.bin 都拒', async () => {
  // 缺标记：makeBundle 显式写空串绕过默认值
  const noMode = await makeBundle({ filesMode: '' })
  let recv = await unpack(noMode)
  await assert.rejects(() => apply({ ...recv, body: {} }), /文件模式标记/)
  dropTmp(recv.tmpDir, null)

  // 标记加密但没有容器：不能退回「从解包目录读明文目录」的旧行为
  const noContainer = await makeBundle({ filesMode: 'encrypted' })
  recv = await unpack(noContainer)
  await assert.rejects(() => apply({ ...recv, body: { password: 'x' } }), /照片加密容器/)
  dropTmp(recv.tmpDir, null)
})

// ---------------------------------------------------------------------------
// 两阶段提交：密码与隐私钥匙在临时目录写好/验证，全部成功后才动现有数据。
// 用户拍板：中途退出或任何失败，旧账号必须照常可用。
// ---------------------------------------------------------------------------
test('新密码先在临时库写好，之后才 restoreBundle 落盘（顺序不能反）', async () => {
  calls.length = 0
  const zip = await makeBundle()
  const recv = await unpack(zip)
  await apply({ ...recv, body: {} })
  const write = calls.findIndex((c) => c.fn === 'tempWritePassword')
  const commit = calls.findIndex((c) => c.fn === 'restoreBundle')
  const account = calls.findIndex((c) => c.fn === 'accountImportRow')
  assert.ok(write >= 0 && commit >= 0 && account >= 0, '三步都要发生')
  assert.ok(write < commit, '必须先在临时目录写新密码，再落盘')
  assert.ok(commit < account, '账号凭证最后写')
  assert.equal(calls.find((c) => c.fn === 'tempWritePassword').hash, NEW_HASH)
  dropTmp(recv.tmpDir, null)
})

test('临时库写密码失败：不落盘、不写账号，现有数据不动', async () => {
  calls.length = 0
  const zip = await makeBundle()
  const recv = await unpack(zip)
  // 让 openFile 抛错，模拟「临时库写不进新密码」
  const original = fakeDbManager.openFile
  fakeDbManager.openFile = () => { throw new Error('临时库无法写入') }
  try {
    await assert.rejects(() => apply({ ...recv, body: {} }), /临时库无法写入/)
    assert.equal(calls.filter((c) => c.fn === 'restoreBundle').length, 0, '落盘一步都不能发生')
    assert.equal(calls.filter((c) => c.fn === 'accountImportRow').length, 0, '账号不能被改')
    assert.equal(calls.filter((c) => c.fn === 'replaceDir').length, 0, '用户目录不能被换')
  } finally {
    fakeDbManager.openFile = original
    dropTmp(recv.tmpDir, null)
  }
})

test('[变异反证] 把写密码挪到落盘之后：顺序判据必须红', async () => {
  const svcPath = abs('student-backend/services/bundleRestore.js')
  const original = fs.readFileSync(svcPath, 'utf8')
  // 把阶段①里的 UPDATE 整段注释掉（模拟先落盘、后写密码的旧行为）
  const mutant = original.replace(
    "      if (needsNewPassword) tmpConn.prepare('UPDATE users SET password = ? WHERE id = ?').run(newHash, u.id)",
    '      // 变异：不写密码就落盘')
  assert.notEqual(mutant, original, '变异没匹配到临时库写密码，需同步改测试')
  const mutantPath = svcPath + '.order-mutant.cjs'
  fs.writeFileSync(mutantPath, mutant)
  try {
    const mod = require(mutantPath)
    const zip = await makeBundle()
    const recv = await unpack(zip)
    calls.length = 0
    await mod.applyVerifiedAccountBundle({ newPassword: NEW_PASSWORD, newHash: NEW_HASH, ...recv, body: {} })
    assert.equal(calls.findIndex((c) => c.fn === 'tempWritePassword'), -1,
      '摘掉写密码后临时库不再有新哈希 —— 判据必须抓到')
    dropTmp(recv.tmpDir, null)
  } finally {
    fs.rmSync(mutantPath, { force: true })
  }
})

// ---------------------------------------------------------------------------
// ⑧ 明文库整包加密：外层是 CNFC 容器，必须先解出内层 zip 再走原来的校验流程。
// ---------------------------------------------------------------------------
async function checkContainerRestore(mod, container) {
  const recv = await mod.receiveAndVerify(asUpload(container.file), { password: 'export-pass' })
  assert.equal(recv.meta.account.level, 'plain', '解出的 meta 要带原档位')
  assert.ok(recv.manifest, '解出后照原路径逐项校验清单')
  dropTmp(recv.tmpDir, null)
}

test('⑧ 整包加密包：正确口令解出内层包，错口令在替换前失败', async () => {
  const zip = await makeBundle({
    account: { username: '张三', passwordHashOmitted: true, level: 'plain', role: 'teacher' },
  })
  const container = await createBundleContainer(zip, 'export-pass', { username: '张三', level: 'plain' })
  try {
    calls.length = 0
    await checkContainerRestore({ receiveAndVerify }, container)
    await assert.rejects(
      () => receiveAndVerify(asUpload(container.file), { password: 'wrong' }),
      /unable to authenticate|auth|decrypt|解密|导出密码/i, '错口令必须在落盘前失败')
    assert.equal(calls.some((c) => c.fn === 'restoreBundle'), false, '错口令不能动任何现有数据')
  } finally {
    container.cleanup()
  }
})

test('[变异反证] 跳过外层解密：容器被当 zip 解包 → 判据必须红', async () => {
  const svcPath = abs('student-backend/services/bundleRestore.js')
  const original = fs.readFileSync(svcPath, 'utf8')
  const mutant = original.replace('    if (container) {', '    if (false) {')
  assert.notEqual(mutant, original, '变异没匹配到外层容器解密分支，需同步改测试')
  const mutantPath = svcPath + '.container-mutant.cjs'
  fs.writeFileSync(mutantPath, mutant)
  const zip = await makeBundle({
    account: { username: '张三', passwordHashOmitted: true, level: 'plain', role: 'teacher' },
  })
  const container = await createBundleContainer(zip, 'export-pass', { username: '张三', level: 'plain' })
  try {
    const mod = require(mutantPath)
    await assert.rejects(() => checkContainerRestore(mod, container),
      /解包|zip|格式|解密|auth/i, '摘掉解密后正确口令也解不出 —— 判据必须抓到')
  } finally {
    fs.rmSync(mutantPath, { force: true })
    container.cleanup()
  }
})

// ---------------------------------------------------------------------------
// ⑨ 预检只验库钥匙：大库最重的 files.bin 解密留到真正恢复时只跑一遍。
// ---------------------------------------------------------------------------
test('⑨ verifyKeysOnly：错口令立刻失败，不落盘、不解密文件容器', async () => {
  const zip = await makeBundle()
  const recv = await unpack(zip)
  calls.length = 0
  await assert.rejects(
    () => applyVerifiedAccountBundle({ ...recv, body: { password: 'wrong' }, verifyKeysOnly: true }),
    /密码不正确|无法解开备份包/)
  assert.equal(calls.some((c) => c.fn === 'restoreBundle'), false, '预检不落盘')
  assert.equal(calls.some((c) => c.fn === 'accountImportRow'), false, '预检不写账号')
  assert.equal(calls.some((c) => c.fn === 'tempWritePassword'), false, '预检不写新密码')
  dropTmp(recv.tmpDir, null)
})

test('⑨b verifyKeysOnly 成功：真解了库钥匙，但不碰临时库', async () => {
  const zip = await makeBundle()
  const recv = await unpack(zip)
  calls.length = 0
  const out = await applyVerifiedAccountBundle({ ...recv, body: {}, verifyKeysOnly: true })
  assert.equal(out.verifyKeysOnly, true)
  assert.equal(calls.filter((c) => c.fn === 'decryptBundleKey').length, 1, '只解库钥匙验证口令')
  assert.equal(calls.some((c) => c.fn === 'restoreBundle'), false)
  assert.equal(calls.some((c) => c.fn === 'tempWritePassword'), false)
  dropTmp(recv.tmpDir, null)
})

test('⑨c verifyKeysOnly 不解 files.bin：缺容器的包也能预检口令', async () => {
  // 声明 filesMode=encrypted 却不放 files.bin —— 只验钥匙时应照常通过；
  // 一旦有人把预检改回完整 prepare，这里会因「缺少照片加密容器」失败。
  const zip = await makeBundle({ filesMode: 'encrypted' })
  const recv = await unpack(zip)
  calls.length = 0
  const out = await applyVerifiedAccountBundle({ ...recv, body: {}, verifyKeysOnly: true })
  assert.equal(out.verifyKeysOnly, true, '预检不该去解 files.bin')
  dropTmp(recv.tmpDir, null)
})

test('[变异反证] 预检退化成完整 prepare：会解 files.bin → 判据必须红', async () => {
  const svcPath = abs('student-backend/services/bundleRestore.js')
  const original = fs.readFileSync(svcPath, 'utf8')
  const at = original.indexOf('  if (verifyKeysOnly) {')
  const end = original.indexOf('  // ---------- 阶段① prepare', at)
  assert.ok(at > 0 && end > at, 'verifyKeysOnly 提前返回段变了，需同步改测试')
  const mutant = original.replace(original.slice(at, end), '')
  assert.notEqual(mutant, original, '变异没匹配到 verifyKeysOnly 提前返回')
  const mutantPath = svcPath + '.verify-keys-mutant.cjs'
  fs.writeFileSync(mutantPath, mutant)
  try {
    const mod = require(mutantPath)
    const zip = await makeBundle({ filesMode: 'encrypted' })
    const recv = await unpack(zip)
    calls.length = 0
    await assert.rejects(
      () => mod.applyVerifiedAccountBundle({
        ...recv, body: {}, verifyKeysOnly: true, newPassword: NEW_PASSWORD, newHash: NEW_HASH,
      }),
      /缺少照片加密容器/, '摘掉提前返回后会去解 files.bin —— 判据必须抓到')
    dropTmp(recv.tmpDir, null)
  } finally {
    fs.rmSync(mutantPath, { force: true })
  }
})
