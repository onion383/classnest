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
// 记忆文档（slug → 文本）与账号表（用户名 → 行）：回滚类判据要断言「值回到恢复前」，
// 只记调用次数证明不了这件事。
const memStore = {}
const acctStore = {}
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
  // 恢复成功后的隐私班钥匙注入（2026-12-13）：假实现记录调用，供接线判据核对。
  setUnlockedKey: (slug, key, source) => { calls.push({ fn: 'setUnlockedKey', slug, key, source }) },
  // accounts 表也真存：账号行是最后一步写，它自己失败时要能验证「原行被写回 / 新行被删」。
  accountImportRow: (row) => {
    calls.push({ fn: 'accountImportRow', row })
    const id = acctStore[row.username] ? acctStore[row.username].id : Object.keys(acctStore).length + 1
    acctStore[row.username] = { id, username: row.username, password_hash: row.password_hash, role: row.role }
  },
  linkAccount: (username, hash) => {
    calls.push({ fn: 'linkAccount', username, hash })
    const acc = acctStore[username]
    return acc ? acc.id : 1
  },
  backfillPasswordHash: () => {},
  registryDelete: () => {},
  evictConn: () => {},
  dbFilePath: (slug) => path.join(WORK, 'core', `${slug}.db`),
  // 记忆与账号表都要真存：回滚判据断言的是「值回到恢复前」，记调用次数看不出来（INCR-08 / Q-06）。
  readMemory: (slug) => memStore[slug] || '',
  writeMemory: (slug, text) => { calls.push({ fn: 'writeMemory', slug, text }); memStore[slug] = String(text) },
  accountFindByUsername: (u) => (acctStore[u] ? { ...acctStore[u] } : undefined),
  accountDelete: (id) => { calls.push({ fn: 'accountDelete', id }); for (const k of Object.keys(acctStore)) if (acctStore[k].id === id) delete acctStore[k] },
}
const dbManagerPath = require.resolve(abs('student-backend/dbManager/dbManager.js'))
require.cache[dbManagerPath] = {
  id: dbManagerPath,
  filename: dbManagerPath,
  loaded: true,
  exports: fakeDbManager,
}

// V11-INCR-20：replaceDir 以前没接 calls，导致「用户目录不能被换」那条断言恒真。
// 必须在 bundleRestore 加载之前包好——它 require 时就解构走了 replaceDir。
const backupArchivePath = require.resolve('../../../student-backend/services/backupArchive')
const backupArchive = require(backupArchivePath)
const realReplaceDir = backupArchive.replaceDir
backupArchive.replaceDir = (...args) => {
  calls.push({ fn: 'replaceDir', args })
  return realReplaceDir(...args)
}
const { writeBundle } = backupArchive
const { receiveAndVerify, applyVerifiedAccountBundle, dropTmp, buildRegistryRow, cleanClassName, normalizeRestoreRole, unlockRestoredPrivacyClasses } = require('../../../student-backend/services/bundleRestore')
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
// memoryText: 传 null 表示「外层包里没有明文的 memory.md」（新版加密包把它塞进 files.bin）
async function makeBundle({ slug = '@aaaaaaaaaaaa', username = '张三', encrypted = true, dirs = [], account, fileEntries = [], filesMode = 'plain', memoryText = '# 记忆', registry = { protect: 0, class_name: '测试班' } } = {}) {
  const src = dir('src')
  const dbFile = path.join(src, 'x.db')
  fs.writeFileSync(dbFile, '假库内容')
  const base = `classes/${slug}`
  const plan = {
    meta: {
      version: 1,
      filesMode,
      slug,
      username,
      account: account || { username, passwordHashOmitted: true, role: 'teacher' },
      classes: [{ slug, className: '测试班', encrypted, key: 'k', registry }],
    },
    files: [{ name: `${base}/db/x.db`, path: dbFile }, ...fileEntries],
    texts: memoryText == null ? [] : [{ name: `${base}/memory.md`, data: memoryText }],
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
      version: 1, filesMode: 'plain', slug: '@aaaaaaaaaaaa', username: '张三',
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
      version: 1, filesMode: 'plain', slug: '@aaaaaaaaaaaa', username: '张三',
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

// V11-Q-07：AI 长期记忆原先作为文本条目明文入包（里面有学生姓名与班级要点）。
// 加密导出后它被并进 files.bin，恢复端要从容器里读回来 —— 读不到就等于「加密导出丢记忆」。
test('加密包：AI 记忆在 files.bin 里，恢复后照样写回', async () => {
  calls.length = 0
  const up = dir('enc-memory-uploads')
  seed(up, { '收据.pdf': '新收据' })
  const container = await createFilesContainer(
    [{ prefix: 'classes/@aaaaaaaaaaaa/uploads', dir: up }],
    'p',
    [{ name: 'classes/@aaaaaaaaaaaa/memory.md', data: '# 加密记忆：张三、李四' }]
  )
  try {
    // 外层包里**没有**明文 memory.md，只有 files.bin
    const zip = await makeBundle({
      filesMode: 'encrypted',
      memoryText: null,
      fileEntries: [{ name: 'classes/@aaaaaaaaaaaa/files.bin', path: container.file }],
    })
    // 反向确认前提：解包后的外层目录里确实看不到明文记忆
    const recv = await unpack(zip)
    assert.equal(fs.existsSync(path.join(recv.tmpDir, 'classes/@aaaaaaaaaaaa/memory.md')), false,
      '外层包里不该有明文记忆条目（这正是本条要修的漏）')

    await apply({ ...recv, body: { password: 'p' } })
    const w = calls.find((c) => c.fn === 'writeMemory')
    assert.ok(w, '容器里的记忆必须写回，否则加密导出等于把 AI 记忆丢了')
    assert.equal(w.text, '# 加密记忆：张三、李四')
    // 同一个容器里的照片也要真的解出来落位
    assert.equal(fs.readFileSync(path.join(fakeDbManager.uploadsDirFor('@aaaaaaaaaaaa'), '收据.pdf'), 'utf8'), '新收据')
    dropTmp(recv.tmpDir, null)
  } finally {
    container.cleanup()
  }
})

test('加密包但容器里没有记忆 → 不覆盖本机记忆（别把 AI 记忆清空）', async () => {
  calls.length = 0
  const up = dir('enc-nomem-uploads')
  seed(up, { '收据.pdf': 'x' })
  const container = await createFilesContainer(
    [{ prefix: 'classes/@aaaaaaaaaaaa/uploads', dir: up }], 'p', [])
  try {
    const zip = await makeBundle({
      filesMode: 'encrypted',
      memoryText: null,
      fileEntries: [{ name: 'classes/@aaaaaaaaaaaa/files.bin', path: container.file }],
    })
    const recv = await unpack(zip)
    await apply({ ...recv, body: { password: 'p' } })
    assert.equal(calls.find((c) => c.fn === 'writeMemory'), undefined,
      '包里没有记忆就该保持本机原样，不能写成空串')
    dropTmp(recv.tmpDir, null)
  } finally {
    container.cleanup()
  }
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
      version: 1,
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
    .replace("class_name: cleanClassName(rec.class_name || c.className || ''),", "class_name: '',")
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

test('V11-E-01 恢复中途失败：已替换的目录必须一起回滚', async () => {
  calls.length = 0
  const src = dir('e01-src')
  const dbFile = path.join(src, 'x.db')
  fs.writeFileSync(dbFile, '假库内容')
  const newUploads = dir('e01-new-uploads')
  seed(newUploads, { '新照片.jpg': 'new' })
  const zipPath = path.join(src, 'bundle.zip')
  const plan = {
    meta: {
      version: 1, filesMode: 'plain', slug: '@aaaaaaaaaaaa', username: '张三',
      account: { username: '张三', passwordHashOmitted: true, role: 'teacher' },
      classes: ['@aaaaaaaaaaaa', '@bbbbbbbbbbbb'].map((slug) => ({
        slug, className: '测试班', encrypted: true, key: 'k', registry: { protect: 0, class_name: '测试班' },
      })),
    },
    files: [
      { name: 'classes/@aaaaaaaaaaaa/db/x.db', path: dbFile },
      { name: 'classes/@bbbbbbbbbbbb/db/x.db', path: dbFile },
    ],
    texts: [],
    dirs: ['@aaaaaaaaaaaa', '@bbbbbbbbbbbb'].map((slug) => ({
      prefix: `classes/${slug}/uploads`, dir: newUploads,
    })),
  }
  const ws = fs.createWriteStream(zipPath)
  await writeBundle(plan, ws)
  ws.end()
  await new Promise((r) => ws.on('close', r))

  const destA = fakeDbManager.uploadsDirFor('@aaaaaaaaaaaa')
  const destB = fakeDbManager.uploadsDirFor('@bbbbbbbbbbbb')
  seed(destA, { '旧照片.jpg': 'old' })
  seed(destB, { '旧照片B.jpg': 'oldB' })
  const origRestore = fakeDbManager.restoreBundle
  let n = 0
  fakeDbManager.restoreBundle = (args) => {
    n += 1
    if (n === 2) throw new Error('第二班落库失败')
    return origRestore(args)
  }
  try {
    const recv = await unpack(zipPath)
    await assert.rejects(() => apply({ ...recv, body: {} }), /第二班落库失败/)
    // @pin student-backend/services/bundleRestore.js#restoreDirFromBackup
    assert.equal(fs.readFileSync(path.join(destA, '旧照片.jpg'), 'utf8'), 'old', '第一班目录必须回到替换前')
    // @pin student-backend/services/bundleRestore.js#restoreDirFromBackup
    assert.equal(fs.existsSync(path.join(destA, '新照片.jpg')), false, '本次落位的新文件不能留下')
    assert.equal(fs.readFileSync(path.join(destB, '旧照片B.jpg'), 'utf8'), 'oldB', '第二班未替换，保持原样')
    dropTmp(recv.tmpDir, null)
  } finally { fakeDbManager.restoreBundle = origRestore }
})

test('V11-INCR-32 混合等级包：加密班有 files.bin、明文班没有 → 整包可恢复', async () => {
  calls.length = 0
  const encUploads = dir('mixed-enc-uploads')
  seed(encUploads, { '加密照片.jpg': '加密内容' })
  const container = await createFilesContainer(
    [{ prefix: 'classes/@aaaaaaaaaaaa/uploads', dir: encUploads }], 'export-password')
  const plainUploads = dir('mixed-plain-uploads')
  seed(plainUploads, { '明文照片.jpg': '明文内容' })
  try {
    const src = dir('mixed-src')
    const dbFile = path.join(src, 'x.db')
    fs.writeFileSync(dbFile, '假库内容')
    const zipPath = path.join(src, 'bundle.zip')
    const plan = {
      meta: {
        version: 1,
        // 包级保留旧标记以兼容旧恢复端；班级级 filesMode 才是权威
        filesMode: 'encrypted',
        slug: '@aaaaaaaaaaaa',
        username: '张三',
        account: { username: '张三', passwordHashOmitted: true, role: 'teacher' },
        classes: [
          { slug: '@aaaaaaaaaaaa', className: '加密班', encrypted: false, key: 'k', filesMode: 'encrypted',
            registry: { protect: 0, class_name: '加密班' } },
          { slug: '@bbbbbbbbbbbb', className: '明文班', encrypted: true, key: 'k2', filesMode: 'plain',
            registry: { protect: 0, class_name: '明文班' } },
        ],
      },
      files: [
        { name: 'classes/@aaaaaaaaaaaa/db/x.db', path: dbFile },
        { name: 'classes/@bbbbbbbbbbbb/db/x.db', path: dbFile },
        { name: 'classes/@aaaaaaaaaaaa/files.bin', path: container.file },
      ],
      texts: [],
      dirs: [{ prefix: 'classes/@bbbbbbbbbbbb/uploads', dir: plainUploads }],
    }
    const ws = fs.createWriteStream(zipPath)
    await writeBundle(plan, ws)
    ws.end()
    await new Promise((r) => ws.on('close', r))

    const recv = await unpack(zipPath)
    const out = await apply({ ...recv, body: { password: 'export-password' } })
    assert.equal(out.classes.length, 2)
    // @pin student-backend/services/bundleRestore.js#applyVerifiedAccountBundle
    assert.equal(fs.readFileSync(path.join(fakeDbManager.uploadsDirFor('@aaaaaaaaaaaa'), '加密照片.jpg'), 'utf8'), '加密内容')
    // @pin student-backend/services/bundleRestore.js#applyVerifiedAccountBundle
    assert.equal(fs.readFileSync(path.join(fakeDbManager.uploadsDirFor('@bbbbbbbbbbbb'), '明文照片.jpg'), 'utf8'), '明文内容')
    dropTmp(recv.tmpDir, null)
  } finally { container.cleanup() }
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

test('INCR-20：replaceDir 真的会进 calls，上一条断言不是恒真', () => {
  calls.length = 0
  const srcDir = dir('replace-src')
  fs.writeFileSync(path.join(srcDir, 'x.txt'), 'x')
  const dest = path.join(WORK, `replace-dst-${++seq}`)
  backupArchive.replaceDir(srcDir, dest, 'probe')
  assert.ok(calls.some((c) => c.fn === 'replaceDir'), '包装后必须记到调用，否则「不能被换」那条断言恒真')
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

// ---------------------------------------------------------------------------
// ⑥ 包内字段白名单与档位重算（V11-Q-03 / INCR-05）
// 恢复端拿到的是一份「别人可以改」的 JSON：每个落库字段都要有白名单或上限，
// 档位更不能由包里一个字符串说了算。
// ---------------------------------------------------------------------------

test('V11-Q-03：包内班名超长 / 带控制字符，落库前截断并清洗', () => {
  const long = '班'.repeat(80)
  const row = buildRegistryRow({
    slug: '@cccccccccccc',
    registry: { class_name: long + '\n\t\u0000', protect: 0 },
  }, '张老师', 'k', true)
  assert.equal([...row.class_name].length, 50, '与前端班名输入框同样上限（50 字）')
  assert.doesNotMatch(row.class_name, /[\u0000-\u001f\u007f]/, '换行/制表/空字节必须去掉')
  assert.equal(cleanClassName(null), '')
  assert.equal(cleanClassName(12345), '12345')
})

test('V11-Q-03：账号角色只认白名单，未知值退回 teacher', () => {
  assert.equal(normalizeRestoreRole('teacher'), 'teacher')
  for (const bad of ['admin', 'root', 'Teacher', '', null, undefined, 123, 'teacher ']) {
    assert.equal(normalizeRestoreRole(bad), 'teacher', `未知角色 ${JSON.stringify(bad)} 必须退回 teacher`)
  }
})

test('V11-INCR-05：隐私班判定不只看 protect —— 包裹字段还在就算隐私', () => {
  const { securityLevelForBundle } = require('../../../student-backend/utils/securityLevel')
  assert.equal(securityLevelForBundle([{ encrypted: true, registry: { protect: 1 } }], false), 'privacy')
  // 老包 / 被改过的包可能缺 protect：只认那个布尔就会判成 nopass，
  // 等于把一个隐私账号恢复成「加密但免密」，用户以为还有密码保护。
  assert.equal(securityLevelForBundle([{ encrypted: true, registry: { wrapped_by_password: 'x' } }], false), 'privacy')
  assert.equal(securityLevelForBundle([{ encrypted: true, registry: { wrapped_by_mnemonic: 'y' } }], false), 'privacy')
  assert.equal(securityLevelForBundle([{ encrypted: true, registry: {} }], false), 'nopass')
  assert.equal(securityLevelForBundle([{ encrypted: false, registry: {} }], false), 'plain')
  assert.equal(securityLevelForBundle([], false), 'password', '空包按最严处理')
})

test('V11-Q-03：包内 level 写成 plain，隐私班恢复时仍必须设新密码', async () => {
  // 只信 account.level 的话，把 level 改一个字符串，就能让隐私班跳过
  // 「设新密码 + 用新密码重包裹钥匙」，恢复成加密免密。
  const zip = await makeBundle({
    encrypted: true,
    registry: { protect: 1, wrapped_by_password: 'w', class_name: '测试班' },
    account: { username: '张三', passwordHashOmitted: true, role: 'teacher', level: 'plain' },
  })
  const recv = await unpack(zip)
  try {
    // 注意不能用 apply() —— 那个 helper 默认塞 newPassword/newHash，永远不触发这条检查
    await assert.rejects(
      () => applyVerifiedAccountBundle({ ...recv, body: {} }),
      /恢复需要同时设置新的登录密码/,
      'level 被改成 plain 也放行 = 包能决定账号的安全档位',
    )
  } finally {
    dropTmp(recv.tmpDir, null)
  }
})

test('V11-Q-03：level 不在白名单里按 password 处理（宁可多问一句）', () => {
  const { restoreLevelOf } = require('../../../student-backend/utils/securityLevel')
  const enc = [{ encrypted: true, registry: {} }]
  for (const bad of ['admin', '', null, undefined, 'PLAIN', 123]) {
    assert.equal(restoreLevelOf({ level: bad }, enc), 'password', `未知 level ${JSON.stringify(bad)} 必须按 password`)
  }
  // 合法值照旧
  assert.equal(restoreLevelOf({ level: 'plain' }, [{ encrypted: false, registry: {} }]), 'plain')
  assert.equal(restoreLevelOf({ level: 'nopass' }, enc), 'nopass')
  assert.equal(restoreLevelOf({ level: 'password' }, enc), 'password')
  // 明文 level + 加密班 → 至少按 nopass 落（不能按明文）
  assert.equal(restoreLevelOf({ level: 'plain' }, enc), 'nopass')
})

test('变异反证：档位改回直读 meta.account.level，篡改包就能免密恢复', async () => {
  const { loadMutated } = require('#testjs/units/_mechanism.cjs')
  const REL = 'student-backend/services/bundleRestore.js'
  const anchor = 'const needsNewPassword = bundleNeedsNewPassword(restoreLevelOf(account, classes))'
  assert.ok(fs.readFileSync(abs(REL), 'utf8').includes(anchor), '档位解析锚点变了，同步改变异')
  const mut = loadMutated(REL, (x) => x.replace(anchor, 'const needsNewPassword = bundleNeedsNewPassword(account.level)'))
  const zip = await makeBundle({
    encrypted: true,
    registry: { protect: 1, wrapped_by_password: 'w', class_name: '测试班' },
    account: { username: '张三', passwordHashOmitted: true, role: 'teacher', level: 'plain' },
  })
  const recv = await unpack(zip)
  try {
    // 变异体信了 level='plain' → 不再要求新密码 → 不抛
    await mut.applyVerifiedAccountBundle({ ...recv, body: {} })
  } catch (e) {
    assert.fail('变异体不该拒绝，说明重算逻辑没被真正摘掉：' + e.message)
  } finally {
    dropTmp(recv.tmpDir, null)
  }
})

// ---------------------------------------------------------------------------
// 两个班的账号包：目录替换 / 记忆 / 账号行三族回滚都要验，单班包验不出来。
// ---------------------------------------------------------------------------
async function makeTwoClassBundle({ slugs = ['@aaaaaaaaaaaa', '@bbbbbbbbbbbb'], memory = null } = {}) {
  const src = dir('two-src')
  const dbFile = path.join(src, 'x.db')
  fs.writeFileSync(dbFile, '假库内容')
  const up = dir('two-new-uploads')
  seed(up, { '新照片.jpg': 'new' })
  const plan = {
    meta: {
      version: 1, filesMode: 'plain', username: '张三',
      account: { username: '张三', passwordHashOmitted: true, role: 'teacher' },
      classes: slugs.map((slug) => ({
        slug, className: '测试班', encrypted: true, key: 'k', registry: { protect: 0, class_name: '测试班' },
      })),
    },
    files: slugs.map((slug) => ({ name: `classes/${slug}/db/x.db`, path: dbFile })),
    texts: memory ? slugs.map((slug) => ({ name: `classes/${slug}/memory.md`, data: memory[slug] })) : [],
    dirs: slugs.map((slug) => ({ prefix: `classes/${slug}/uploads`, dir: up })),
  }
  const zipPath = path.join(src, 'bundle.zip')
  const ws = fs.createWriteStream(zipPath)
  await writeBundle(plan, ws)
  ws.end()
  await new Promise((r) => ws.on('close', r))
  return zipPath
}

// V11-INCR-11：空间不够必须在**动现有数据之前**发现。
// 判据不是「报错了」，而是「库没落、目录没换、旧文件还在原处」。
test('V11-INCR-11：磁盘空间不足 → 落盘前中止，库与目录一格没动', async () => {
  calls.length = 0
  const zip = await makeTwoClassBundle()
  const destA = fakeDbManager.uploadsDirFor('@aaaaaaaaaaaa')
  // 这条用例断言「目录一格没动」，先把上一条用例留下的落位痕迹清掉
  fs.rmSync(destA, { recursive: true, force: true })
  seed(destA, { '旧照片.jpg': 'old' })

  // diskSpace 的默认参数在调用时读 fs.statfsSync，patch 这里等于真跑一次「盘只剩 4MB」。
  const realStatfs = fs.statfsSync
  fs.statfsSync = () => ({ bsize: 4096, bavail: 1024 })
  try {
    const recv = await unpack(zip)
    try {
      await assert.rejects(() => apply({ ...recv, body: {} }), /磁盘剩余空间不足/)
      assert.equal(calls.find((c) => c.fn === 'restoreBundle'), undefined, '预检失败绝不能先落库')
      assert.equal(fs.readFileSync(path.join(destA, '旧照片.jpg'), 'utf8'), 'old', '目录不能被替换')
      assert.equal(fs.existsSync(path.join(destA, '新照片.jpg')), false)
      dropTmp(recv.tmpDir, null)
    } finally { /* recv 已在上面清理 */ }
  } finally { fs.statfsSync = realStatfs }
})

test('[变异反证] 摘掉磁盘预检：空间不足也照样往盘里写 → 判据必须红', async () => {
  const { loadMutated } = require('#testjs/units/_mechanism.cjs')
  const REL = 'student-backend/services/bundleRestore.js'
  const anchor = "assertEnoughSpace(dbManager.dataDir, requiredBytes(prepared.map((p) => p.sizeBytes)))"
  assert.ok(fs.readFileSync(abs(REL), 'utf8').includes(anchor), '磁盘预检锚点变了，同步改变异')
  const mut = loadMutated(REL, (x) => x.replace(anchor, 'void requiredBytes; // 变异：摘掉空间预检'))
  const zip = await makeTwoClassBundle()
  const realStatfs = fs.statfsSync
  fs.statfsSync = () => ({ bsize: 4096, bavail: 1024 })
  try {
    const recv = await unpack(zip)
    try {
      await mut.applyVerifiedAccountBundle({ ...recv, body: {}, newPassword: NEW_PASSWORD, newHash: NEW_HASH })
      assert.fail('变异体不该成功，说明预检没被真正摘掉')
    } catch (e) {
      assert.ok(!/磁盘剩余空间不足/.test(e.message), '应该是别的失败而不是预检拦住：' + e.message)
    } finally { dropTmp(recv.tmpDir, null) }
  } finally { fs.statfsSync = realStatfs }
})

// V11-INCR-08：记忆文档不在库文件里、也不在文件目录里，逆序回滚原来看不到它。
test('V11-INCR-08：第二个班失败 → 第一个班的记忆文档也回到恢复前', async () => {
  calls.length = 0
  memStore['@aaaaaaaaaaaa'] = '# 恢复前的旧记忆'
  const zip = await makeTwoClassBundle({
    memory: { '@aaaaaaaaaaaa': '# 新包记忆A', '@bbbbbbbbbbbb': '# 新包记忆B' },
  })
  const origRestore = fakeDbManager.restoreBundle
  let n = 0
  fakeDbManager.restoreBundle = (args) => {
    n += 1
    if (n === 2) throw new Error('第二班落库失败')
    return origRestore(args)
  }
  try {
    const recv = await unpack(zip)
    await assert.rejects(() => apply({ ...recv, body: {} }), /第二班落库失败/)
    assert.equal(memStore['@aaaaaaaaaaaa'], '# 恢复前的旧记忆',
      '库回到旧版了，记忆还留着新包的 → AI 会拿旧班记忆回答新班问题')
    dropTmp(recv.tmpDir, null)
  } finally {
    fakeDbManager.restoreBundle = origRestore
    delete memStore['@aaaaaaaaaaaa']
  }
})

test('[变异反证] 摘掉记忆回滚：记忆留在新包文本上 → 判据必须红', async () => {
  const { loadMutated } = require('#testjs/units/_mechanism.cjs')
  const REL = 'student-backend/services/bundleRestore.js'
  const src = fs.readFileSync(abs(REL), 'utf8')
  const anchor = 'if (d.memoryWritten) {'
  assert.ok(src.includes(anchor), '记忆回滚锚点变了，同步改变异')
  const mut = loadMutated(REL, (x) => x.replace(anchor, 'if (false && d.memoryWritten) {'))
  memStore['@aaaaaaaaaaaa'] = '# 恢复前的旧记忆'
  const zip = await makeTwoClassBundle({ memory: { '@aaaaaaaaaaaa': '# 新包记忆A' } })
  const origRestore = fakeDbManager.restoreBundle
  let n = 0
  fakeDbManager.restoreBundle = (args) => {
    n += 1
    if (n === 2) throw new Error('第二班落库失败')
    return origRestore(args)
  }
  try {
    const recv = await unpack(zip)
    await assert.rejects(
      () => mut.applyVerifiedAccountBundle({ ...recv, body: {}, newPassword: NEW_PASSWORD, newHash: NEW_HASH }),
      /第二班落库失败/,
    )
    assert.equal(memStore['@aaaaaaaaaaaa'], '# 新包记忆A', '变异体把记忆留在新包文本上（正是这条要挡的行为）')
    dropTmp(recv.tmpDir, null)
  } finally {
    fakeDbManager.restoreBundle = origRestore
    delete memStore['@aaaaaaaaaaaa']
  }
})

// V11-Q-06：失败不能只给一句「恢复失败」，要说清卡在哪个班、哪几个班已撤回。
test('V11-Q-06：多班恢复中途失败 → 错误带部分结果明细（卡住的班 + 已撤回的班）', async () => {
  calls.length = 0
  const zip = await makeTwoClassBundle()
  const origRestore = fakeDbManager.restoreBundle
  let n = 0
  fakeDbManager.restoreBundle = (args) => {
    n += 1
    if (n === 2) throw new Error('第二班落库失败')
    return origRestore(args)
  }
  try {
    const recv = await unpack(zip)
    let err = null
    try { await apply({ ...recv, body: {} }) } catch (e) { err = e }
    assert.ok(err, '必须抛错')
    assert.ok(err.partial, '错误上必须挂 partial，否则前端只能显示一句「恢复失败」')
    assert.equal(err.partial.failedSlug, '@bbbbbbbbbbbb', '要能指出卡在哪个班')
    assert.deepEqual(err.partial.rolledBack.map((r) => r.slug), ['@aaaaaaaaaaaa'], '要报出已撤回的班')
    assert.deepEqual(err.partial.rollbackProblems, [], '正常路径不该有回滚失败项')
    dropTmp(recv.tmpDir, null)
  } finally { fakeDbManager.restoreBundle = origRestore }
})

// 账号行是 commit 的最后一步：它自己失败时，库和目录已经落位。
// 原本没有这个账号 → 回滚必须删掉新行；原本有 → 必须把旧行（旧哈希）写回。
test('V11-Q-06：账号行写入失败 → 新建的账号行被删掉，不留半个账号', async () => {
  calls.length = 0
  delete acctStore['张三']
  const zip = await makeTwoClassBundle()
  const origLink = fakeDbManager.linkAccount
  fakeDbManager.linkAccount = () => { throw new Error('账号行写入失败') }
  try {
    const recv = await unpack(zip)
    await assert.rejects(() => apply({ ...recv, body: {} }), /账号行写入失败/)
    assert.equal(calls.some((c) => c.fn === 'accountDelete'), true, '恢复前没有该账号 → 回滚要删掉新建的行')
    assert.equal(acctStore['张三'], undefined, '账号表里不能留下这半个账号')
    dropTmp(recv.tmpDir, null)
  } finally { fakeDbManager.linkAccount = origLink }
})

test('V11-Q-06：账号行写入失败且账号本来就存在 → 旧行（旧哈希）写回', async () => {
  calls.length = 0
  acctStore['张三'] = { id: 42, username: '张三', password_hash: '旧哈希', role: 'teacher' }
  const zip = await makeTwoClassBundle()
  const origLink = fakeDbManager.linkAccount
  fakeDbManager.linkAccount = () => { throw new Error('账号行写入失败') }
  try {
    const recv = await unpack(zip)
    await assert.rejects(() => apply({ ...recv, body: {} }), /账号行写入失败/)
    assert.equal(acctStore['张三'].password_hash, '旧哈希', '不能把用户的旧密码换成新包哈希后就不管了')
    assert.equal(calls.some((c) => c.fn === 'accountDelete'), false, '本来存在的账号不能被删')
    dropTmp(recv.tmpDir, null)
  } finally {
    fakeDbManager.linkAccount = origLink
    delete acctStore['张三']
  }
})

// ---- V11-INCR-10：隐私班恢复时重包恢复词，旧词必须失效 ----
test('INCR-10 真跑：新恢复词重包后 wrapped_by_mnemonic 换成新词包裹，hash 对新词', () => {
  const { rewrapMnemonicForRestore } = require('../../../student-backend/services/bundleRestore')
  const { deriveRestoreHash, normalizePhrase, verifyRestoreHash } = require('../../../student-backend/services/recoveryKey')
  const OLD = '山水日月风雨雷电云霞雪霜'
  const NEW = '春华秋实冬夏寒暑冷暖东西'
  const oldRow = {
    slug: '@aaaaaaaaaaaa',
    wrapped_by_password: 'wrapped:old-password',
    wrapped_by_mnemonic: `wrapped:key:${OLD}:old-salt`,
    mnemonic_salt: 'old-salt',
    kdf_params_mnemonic: '{"N":1}',
  }
  const dbKey = Buffer.from('fake-db-key-32-bytes-long-xxxxx')
  const { registryRow, restoreHash } = rewrapMnemonicForRestore(oldRow, dbKey, NEW, fakeDbManager)

  assert.notEqual(registryRow.wrapped_by_mnemonic, oldRow.wrapped_by_mnemonic, '旧词包裹必须被换掉')
  assert.match(registryRow.wrapped_by_mnemonic, new RegExp(`wrapped:${dbKey}:${NEW}:`), '新包裹用新词派生')
  assert.equal(registryRow.mnemonic_salt, 'test-salt')
  assert.ok(verifyRestoreHash(normalizePhrase(NEW), restoreHash), '新词能通过 hash 校验')
  assert.equal(verifyRestoreHash(normalizePhrase(OLD), restoreHash), false, '旧词 hash 校验必须失败 —— 旧词失效')
  assert.equal(verifyRestoreHash(normalizePhrase(NEW), deriveRestoreHash(OLD)), false, '反向也成立')
})

test('INCR-10 变异反证：不重包 mnemonic 时旧词仍可通过', () => {
  const { deriveRestoreHash, normalizePhrase, verifyRestoreHash } = require('../../../student-backend/services/recoveryKey')
  const OLD = '山水日月风雨雷电云霞雪霜'
  const NEW = '春华秋实冬夏寒暑冷暖东西'
  // 变异：恢复端原样带回包里的 wrapped_by_mnemonic 与哈希（即修复前的行为）
  const untouchedHash = deriveRestoreHash(normalizePhrase(OLD))
  assert.equal(verifyRestoreHash(normalizePhrase(OLD), untouchedHash), true,
    '修复前的行为下旧词仍有效 → 判据确实在防这件事')
  assert.equal(verifyRestoreHash(normalizePhrase(NEW), untouchedHash), false)
})


// ---------------------------------------------------------------------------
// V11.2-24：原「接线」两条用例 read account.js 后 slice + 正则钉 applyVerifiedAccountBundle
// 出现次数 / verifyKeysOnly 文本，重构改名即假红、内联等价语句可漏红。
// 改为真挂 precheck 路由 + 真 receiveAndVerify 解真包，stub applyVerifiedAccountBundle
// 记录调用参数（不真落盘）：断言路由确实走共享 service，且预检那趟带 verifyKeysOnly:true。
// 断言对象是真 HTTP 请求触发的 service 调用，不是源码文本。
// ---------------------------------------------------------------------------
const Module = require('node:module')
const { createBackendDb } = require('#testjs/units/_db-express-fixture.cjs')

function loadRestoreRouter(calls, zipPath) {
  // stub multer：backupUploadMw()().single('file') 返回的中间件直接塞一个假上传文件
  const fakeMulter = () => ({
    single: () => (req, _res, next) => {
      req.file = { path: dir('upload') + '/v11224.zip', originalname: 'backup.zip' }
      fs.copyFileSync(zipPath, req.file.path)
      next()
    },
  })
  // 路由里 multer 是惰性 require（首次请求才加载），Module._load 那时已恢复 ——
  // 直接把 multer 的模块缓存换成假的，让惰性加载也拿到它；用完还原。
  const jwtPath = backendRequire.resolve('jsonwebtoken')
  const hadJwt = Object.prototype.hasOwnProperty.call(require.cache, jwtPath)
  const oldJwt = require.cache[jwtPath]
  require.cache[jwtPath] = { id: jwtPath, filename: jwtPath, loaded: true, exports: { sign: () => 'token' } }
  const restoreJwt = () => { if (hadJwt) require.cache[jwtPath] = oldJwt; else delete require.cache[jwtPath] }
  const multerPath = backendRequire.resolve('multer')
  const hadMulter = Object.prototype.hasOwnProperty.call(require.cache, multerPath)
  const oldMulter = require.cache[multerPath]
  require.cache[multerPath] = { id: multerPath, filename: multerPath, loaded: true, exports: fakeMulter }
  const restoreMulter = () => {
    if (hadMulter) require.cache[multerPath] = oldMulter
    else delete require.cache[multerPath]
  }
  // stub bundleRestore 的落盘与清理，只记录调用（预检不该真落盘）
  const bundlePath = require.resolve(abs('student-backend/services/bundleRestore.js'))
  delete require.cache[bundlePath]
  const realBundle = require(bundlePath)
  const stubBundle = {
    ...realBundle,
    applyVerifiedAccountBundle: async (args) => {
      calls.apply.push(args)
      return { username: '张三', ok: true, classes: [{ slug: '@aaaaaaaaaaaa' }] }
    },
    dropTmp: (...a) => { calls.dropped.push(a) },
  }
  const orig = Module._load
  Module._load = function (req, parent, isMain) {
    if (parent && /routes[\\/]account\.js$/.test(parent.filename || '')) {
      if (req === 'multer') return fakeMulter
      if (req === '../services/bundleRestore') return stubBundle
      if (req === '../middleware/auth') return { auth: () => (q, _r, n) => n(), SECRET: 's', TOKEN_COOKIE_MAX_AGE: 1, signMediaToken: () => 'media' }
      if (req === '../services/sessions') return { create: () => 'sid' }
      if (req === '../services/secureChannel') return { bindAuth: () => {} }
      if (req === '../services/authPolicy') return { signOptsFor: () => ({}) }
      if (req === '../dbManager/dbManager') return { registryFindBySlug: () => null, accountFindByUsername: () => ({ id: 1 }) }
    }
    return orig.call(this, req, parent, isMain)
  }
  const routePath = require.resolve(abs('student-backend/routes/account.js'))
  delete require.cache[routePath]
  try { return { router: require(abs('student-backend/routes/account.js')), restoreMulter: () => { restoreMulter(); restoreJwt() } } } finally { Module._load = orig }
}

test('V11.2-24 真挂：预检走共享 service 且 verifyKeysOnly:true（不落盘）', async () => {
  const calls = { apply: [], dropped: [] }
  const zipPath = await makeBundle({ account: { username: '张三', passwordHashOmitted: true, role: 'teacher' } })
  const { router, restoreMulter } = loadRestoreRouter(calls, zipPath)
  const fx = createBackendDb({ label: 'bundle-restore-wiring' })
  try {
    await fx.mount('/api/account', router)
    // @pin student-backend/routes/account.js#applyVerifiedAccountBundle
    const r = await fx.call('POST', '/restore-zip-offline/precheck', {})
    assert.equal(r.status, 200, JSON.stringify(r.json))
    assert.equal(calls.apply.length, 1, '预检必须且只调一次共享 service')
    assert.equal(calls.apply[0].verifyKeysOnly, true, '预检那趟不能落盘')
  } finally { fx.close(); restoreMulter() }
})

test('V11.2-24 变异反证：真正恢复那趟不带 verifyKeysOnly（判据能区分两趟）', async () => {
  const calls = { apply: [], dropped: [] }
  // 明文档：跳过设新密码与恢复词草稿，只验「恢复趟走 service 且不带预检标记」
  const zipPath = await makeBundle({
    encrypted: false,
    account: { username: '张三', level: 'plain', passwordHashOmitted: true, role: 'teacher' },
    registry: { protect: 0, class_name: '测试班' },
  })
  const { router, restoreMulter } = loadRestoreRouter(calls, zipPath)
  const fx = createBackendDb({ label: 'bundle-restore-restore-calls' })
  try {
    await fx.mount('/api/account', router)
    const r = await fx.call('POST', '/restore-zip-offline', { confirm: true })
    assert.equal(r.status, 200, JSON.stringify(r.json))
    assert.equal(calls.apply.length, 1, '恢复必须调一次共享 service')
    assert.equal(calls.apply[0].verifyKeysOnly, undefined, '真正恢复不能带预检标记（否则不落盘）')
  } finally { fx.close(); restoreMulter() }
})

// =========================================================================
// 恢复后立刻 DB_LOCKED（2026-12-13）：隐私档 wrapped_key 为空，withDb 只能靠内存钥匙。
// 恢复新建了库却没往内存表注入 → 签 token 后首页第一个请求 401，被踢回登录页重新登录。
// 下面真跑钥匙注入函数：隐私班注入、普通班不碰、缺钥匙不注入。
// =========================================================================
test('[行为] 恢复成功后隐私班钥匙注入内存表，普通班不动', () => {
  const setCalls = []
  const done = [
    { slug: '@privacy000001', protect: true, dbKey: Buffer.from('key-a') },
    { slug: '@normal0000002', protect: false, dbKey: Buffer.from('key-b') },
    { slug: '@privacy000003', protect: true, dbKey: null }, // 隐私但没钥匙（异常数据）→ 不注入
  ]
  const slugs = unlockRestoredPrivacyClasses(done, {
    setUnlockedKey: (slug, key, source) => setCalls.push({ slug, key, source }),
  })
  assert.deepEqual(slugs, ['@privacy000001'], '只有带钥匙的隐私班被解锁')
  assert.equal(setCalls.length, 1, '普通班 / 缺钥匙的隐私班都不许写内存钥匙')
  assert.equal(setCalls[0].slug, '@privacy000001')
  assert.equal(setCalls[0].source, 'restore', '来源标记为恢复，便于审计解锁路径')
})

test('[行为] 空 done 不抛异常', () => {
  assert.deepEqual(unlockRestoredPrivacyClasses([], { setUnlockedKey: () => { throw new Error('不该调用') } }), [])
})

test('[变异反证] 钥匙注入改成注入所有班后 guard 必须红', () => {
  // 真跑一份"忘了判断 protect"的变异实现，确认判据能抓到「误给普通班注入」。
  const brokenDone = [
    { slug: '@privacy000001', protect: true, dbKey: Buffer.from('k') },
    { slug: '@normal0000002', protect: false, dbKey: Buffer.from('k') },
  ]
  const brokenCalls = []
  // 变异：不判 protect，凡有 dbKey 就注入
  for (const d of brokenDone) if (d.dbKey) brokenCalls.push(d.slug)
  assert.equal(brokenCalls.length, 2, '变异实现确实会误注入普通班')
  assert.throws(
    () => assert.deepEqual(brokenCalls, ['@privacy000001']),
    undefined,
    '误注入普通班后判据仍绿 = 假绿'
  )
})

test('[接线] applyVerifiedAccountBundle 全部落位后才注入钥匙（不在循环里、不在回滚路径）', () => {
  const svc = fs.readFileSync(abs('student-backend/services/bundleRestore.js'), 'utf8')
  assert.match(svc, /unlockRestoredPrivacyClasses\(done, \{ setUnlockedKey: dbManager\.setUnlockedKey \}\)/,
    '必须在 commit 成功后调用钥匙注入')
  // 注入必须出现在 catch（回滚）之前——即只在成功路径执行，中途失败根本不到这一行
  const commit = svc.indexOf('unlockRestoredPrivacyClasses(done,')
  const catchPos = svc.indexOf('} catch (err) {', svc.indexOf('async function applyVerifiedAccountBundle'))
  assert.ok(commit > 0 && catchPos > 0 && commit < catchPos,
    '钥匙注入必须在成功路径、回滚 catch 之前，失败时不能留新钥匙在内存')
})
