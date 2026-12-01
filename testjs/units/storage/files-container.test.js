// =========================================================================
// files-container.test.js —— X-07 B：照片/收据原件导出加密容器
//
// 判据：① 外层 files.bin 里看不到任何文件名或明文；② 正确口令能解回全部文件；
// ③ 错口令 / 被改坏的密文一律 GCM 校验失败；④ 摘掉口令参与派生后判据必须红。
// =========================================================================
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { read, abs } = require('#testjs/paths')
const { loadMutated } = require('#testjs/units/_mechanism.cjs')

const WORK = fs.mkdtempSync(path.join(os.tmpdir(), 'files-container-'))
process.on('exit', () => { try { fs.rmSync(WORK, { recursive: true, force: true }) } catch (_) { /* best-effort */ } })
process.env.DATA_DIR = WORK
process.env.DB_MASTER_KEY = 'files-container-key'
const REL = 'student-backend/services/filesContainer.js'
const { createFilesContainer, extractFilesContainer, createBundleContainer, extractBundleContainer, readContainerHeader, MAGIC } = require(abs(REL))

const PASSWORD = '独立导出口令ABC123!'

function seedDirs() {
  const a = path.join(WORK, 'uploads')
  const b = path.join(WORK, 'receipt-trash')
  fs.mkdirSync(path.join(a, '2026'), { recursive: true })
  fs.mkdirSync(b, { recursive: true })
  fs.writeFileSync(path.join(a, '2026', '照片.jpg'), 'PHOTO-BYTES')
  fs.writeFileSync(path.join(b, '收据.pdf'), 'RECEIPT-BYTES')
  return [
    { prefix: 'classes/@aaaaaaaaaaaa/uploads', dir: a },
    { prefix: 'classes/@aaaaaaaaaaaa/receipt-trash', dir: b },
  ]
}

test('① 容器是密文：看不到文件名与明文，正确口令能逐文件解回', async () => {
  const container = await createFilesContainer(seedDirs(), PASSWORD)
  try {
    const buf = fs.readFileSync(container.file)
    assert.ok(buf.subarray(0, 4).equals(MAGIC), '容器头要有魔数')
    assert.equal(buf.includes(Buffer.from('照片.jpg')), false, '文件名不能出现在容器里')
    assert.equal(buf.includes(Buffer.from('PHOTO-BYTES')), false, '明文不能出现在容器里')
    const dest = path.join(WORK, 'restored')
    await extractFilesContainer(container.file, PASSWORD, dest)
    assert.equal(fs.readFileSync(path.join(dest, 'classes/@aaaaaaaaaaaa/uploads/2026/照片.jpg'), 'utf8'), 'PHOTO-BYTES')
    assert.equal(fs.readFileSync(path.join(dest, 'classes/@aaaaaaaaaaaa/receipt-trash/收据.pdf'), 'utf8'), 'RECEIPT-BYTES')
  } finally {
    container.cleanup()
  }
})

test('② 错口令 / 密文被改：GCM 校验失败，不返回残缺文件', async () => {
  const container = await createFilesContainer(seedDirs(), PASSWORD)
  try {
    await assert.rejects(() => extractFilesContainer(container.file, 'wrong-password', path.join(WORK, 'bad-pwd')),
      /unable to authenticate|auth|decrypt|解密/i, '口令错误必须报错')
    const buf = fs.readFileSync(container.file)
    const tampered = path.join(WORK, 'tampered.bin')
    buf[buf.length - 20] ^= 0xff
    fs.writeFileSync(tampered, buf)
    await assert.rejects(() => extractFilesContainer(tampered, PASSWORD, path.join(WORK, 'bad-tag')),
      /unable to authenticate|auth|decrypt|解密/i, '密文被改必须报错')
  } finally {
    container.cleanup()
  }
})

test('[变异反证] 口令不参与派生：任何口令都能解开，判据必须抓到', async () => {
  const original = read(REL).replace(/\r\n/g, '\n')
  const mutant = original.replace(
    'return dbManager.derivePrivacyKey(password, header.salt, header.kdf)',
    "return dbManager.derivePrivacyKey('fixed-key', header.salt, header.kdf)")
  assert.notEqual(mutant, original, '变异没匹配到口令派生，需同步改测试')
  const mutated = loadMutated(REL, () => mutant)
  const container = await mutated.createFilesContainer(seedDirs(), PASSWORD)
  try {
    const dest = path.join(WORK, 'mutant-restored')
    await mutated.extractFilesContainer(container.file, 'wrong-password', dest)
    assert.equal(fs.readFileSync(path.join(dest, 'classes/@aaaaaaaaaaaa/uploads/2026/照片.jpg'), 'utf8'), 'PHOTO-BYTES',
      '摘掉口令后错误口令也能解开 —— 判据必须抓到')
  } finally {
    container.cleanup()
  }
})

test('③ 导出路由：加密时只写 files.bin，明文时仍逐目录入包', async () => {
  const routeSrc = read('student-backend/routes/account.js').replace(/\r\n/g, '\n')
  const start = routeSrc.indexOf('    const userDirs = [')
  assert.ok(start > 0, '导出路由的用户目录段变了，需同步改测试')
  const end = routeSrc.indexOf('\n  }\n\n  // 明文库勾了加密', start)
  const snippet = routeSrc.slice(start, end)

  function run(block, wrapPwd) {
    const dirs = []
    const files = []
    const tempContainers = []
    const fn = new Function('dbManager', 'base', 'slug', 'keying', 'dirs', 'files', 'tempContainers', 'createFilesContainer',
      `return async function () {${block}};`)
    return fn(
      { uploadsDirFor: () => '/a', skillsDir: () => '/b', trashDirFor: () => '/c', receiptTrashDirFor: () => '/d', snapshotsDir: () => '/e' },
      'classes/@aaaaaaaaaaaa', '@aaaaaaaaaaaa',
      { wrapPwd }, dirs, files, tempContainers,
      async () => ({ file: '/tmp/files.bin', cleanup: () => {} })
    )().then(() => ({ dirs, files }))
  }

  const encrypted = await run(snippet, PASSWORD)
  assert.deepEqual(encrypted.files.map((f) => f.name), ['classes/@aaaaaaaaaaaa/files.bin'])
  assert.equal(encrypted.dirs.length, 0, '加密导出不能再把照片当明文条目塞进外层包')
  const plain = await run(snippet, null)
  assert.equal(plain.files.length, 0)
  assert.equal(plain.dirs.length, 5, '明文导出保持原样')

  const mutant = snippet.replace('if (keying.wrapPwd) {', 'if (false) {')
  assert.notEqual(mutant, snippet, '变异没匹配到加密分支，需同步改测试')
  const broken = await run(mutant, PASSWORD)
  assert.equal(broken.files.length, 0, '守卫摘掉后照片会明文入包 —— 判据必须抓到')
  assert.equal(broken.dirs.length, 5)
})

// ---------------------------------------------------------------------------
// ④ 明文库整包加密：没有库钥匙可包裹，但备份包本身仍可用独立口令整体加密。
//    头部带账号/档位，前端只读头就能判口令框与是否设新登录密码。
// ---------------------------------------------------------------------------
test('④ 整包容器：密文不露包内容，头部带账号/档位，正确口令原样解回', async () => {
  const src = path.join(WORK, 'bundle-src.zip')
  fs.writeFileSync(src, 'BUNDLE-ZIP-BYTES')
  const container = await createBundleContainer(src, PASSWORD, { username: '张三', level: 'plain' })
  try {
    const buf = fs.readFileSync(container.file)
    assert.ok(buf.subarray(0, 4).equals(MAGIC))
    assert.equal(buf.includes(Buffer.from('BUNDLE-ZIP-BYTES')), false, '整包内容不能明文出现')
    const info = readContainerHeader(container.file)
    assert.equal(info.header.kind, 'bundle')
    assert.deepEqual(info.header.account, { username: '张三', level: 'plain' })
    const dest = path.join(WORK, 'bundle-dec.zip')
    await extractBundleContainer(container.file, PASSWORD, dest)
    assert.equal(fs.readFileSync(dest, 'utf8'), 'BUNDLE-ZIP-BYTES')
    await assert.rejects(
      () => extractBundleContainer(container.file, 'wrong-password', path.join(WORK, 'bundle-bad.zip')),
      /unable to authenticate|auth|decrypt|解密/i, '错口令必须失败')
  } finally {
    container.cleanup()
  }
})

test('④b 普通 zip 不被误判成容器（恢复侧照原路径解包）', async () => {
  const zip = path.join(WORK, 'plain.zip')
  fs.writeFileSync(zip, Buffer.from([0x50, 0x4b, 0x03, 0x04, ...Buffer.alloc(200, 0)]))
  assert.equal(readContainerHeader(zip), null)
})
