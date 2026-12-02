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
const { loadMutated, extractFunctionInner } = require('#testjs/units/_mechanism.cjs')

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

test('①b 文本条目（AI 记忆）也进容器：外面看不到，正确口令能解回', async () => {
  const container = await createFilesContainer(seedDirs(), PASSWORD, [
    { name: 'classes/@aaaaaaaaaaaa/memory.md', data: 'AI 记忆：张三最近请假三次' },
  ])
  try {
    const buf = fs.readFileSync(container.file)
    assert.equal(buf.includes(Buffer.from('张三最近请假')), false,
      'AI 记忆不能明文出现在容器里（里面有学生姓名与班级要点）')
    assert.equal(buf.includes(Buffer.from('memory.md')), false, '条目名也不该露')
    const dest = path.join(WORK, 'restored-with-memory')
    await extractFilesContainer(container.file, PASSWORD, dest)
    assert.equal(fs.readFileSync(path.join(dest, 'classes/@aaaaaaaaaaaa/memory.md'), 'utf8'),
      'AI 记忆：张三最近请假三次', '解出来要和原路径一致，恢复端才找得到')
    // 目录条目照旧一起进去
    assert.equal(fs.readFileSync(path.join(dest, 'classes/@aaaaaaaaaaaa/uploads/2026/照片.jpg'), 'utf8'), 'PHOTO-BYTES')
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

  function run(block, wrapPwd, memory = '') {
    const dirs = []
    const files = []
    const texts = []
    const tempContainers = []
    const containers = []   // 记下每次 createFilesContainer 收到的 extraFiles
    const fn = new Function('dbManager', 'base', 'slug', 'keying', 'dirs', 'files', 'texts', 'tempContainers', 'createFilesContainer', 'memory',
      `return async function () {${block}};`)
    return fn(
      { uploadsDirFor: () => '/a', skillsDir: () => '/b', trashDirFor: () => '/c', receiptTrashDirFor: () => '/d', snapshotsDir: () => '/e' },
      'classes/@aaaaaaaaaaaa', '@aaaaaaaaaaaa',
      { wrapPwd }, dirs, files, texts, tempContainers,
      async (dirsList, pwd, extraFiles) => {
        containers.push({ pwd, extraFiles: extraFiles || [] })
        return { file: '/tmp/files.bin', cleanup: () => {} }
      },
      memory
    )().then(() => ({ dirs, files, texts, containers }))
  }

  const encrypted = await run(snippet, PASSWORD, '记忆内容')
  assert.deepEqual(encrypted.files.map((f) => f.name), ['classes/@aaaaaaaaaaaa/files.bin'])
  assert.equal(encrypted.dirs.length, 0, '加密导出不能再把照片当明文条目塞进外层包')
  assert.equal(encrypted.texts.length, 0, 'AI 记忆也不能落成外层明文条目（V11-Q-07）')
  assert.deepEqual(encrypted.containers[0].extraFiles,
    [{ name: 'classes/@aaaaaaaaaaaa/memory.md', data: '记忆内容' }],
    '记忆必须交给容器，而不是被丢掉')

  // 没有记忆时不该塞空条目
  const encNoMem = await run(snippet, PASSWORD, '')
  assert.deepEqual(encNoMem.containers[0].extraFiles, [])

  const plain = await run(snippet, null, '记忆内容')
  assert.equal(plain.files.length, 0)
  assert.equal(plain.dirs.length, 5, '明文导出保持原样')
  assert.deepEqual(plain.texts.map((t) => t.name), ['classes/@aaaaaaaaaaaa/memory.md'],
    '明文导出（用户明确不加密）仍按原样带上记忆')

  const mutant = snippet.replace('if (keying.wrapPwd) {', 'if (false) {')
  assert.notEqual(mutant, snippet, '变异没匹配到加密分支，需同步改测试')
  const broken = await run(mutant, PASSWORD, '记忆内容')
  assert.equal(broken.files.length, 0, '守卫摘掉后照片会明文入包 —— 判据必须抓到')
  assert.equal(broken.dirs.length, 5)

  // 变异反证②：加密支里漏掉记忆（只加密目录、记忆既不进容器也不进明文）——
  // 这正是本次要修的形态：包能恢复，但 AI 记忆静默丢失。
  const dropMemory = snippet.replace(
    'const containerFiles = memory\n        ? [{ name: `${base}/memory.md`, data: memory }]\n        : [];',
    'const containerFiles = [];')
  assert.notEqual(dropMemory, snippet, '变异没匹配到 containerFiles，需同步改测试')
  const lost = await run(dropMemory, PASSWORD, '记忆内容')
  assert.deepEqual(lost.containers[0].extraFiles, [], '记忆没进容器')
  assert.equal(lost.texts.length, 0, '记忆也没落明文 —— 包恢复后 AI 记忆凭空消失，判据必须抓到')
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

// V11-INCR-04：GCM 只在流结束时验 tag，而静态文件解密只能边解边写 ——
// 单遍写法（口令错 / 密文被改）会把**未认证的明文**先落到临时盘，再在 finally 删。
// 判据不看「有没有报错」（② 已经守了），而是看「失败路径上根本没创建过明文临时文件」。
function spyWriteStream() {
  const seen = []
  const real = fs.createWriteStream
  fs.createWriteStream = (p, opts) => { seen.push(String(p)); return real(p, opts) }
  return { seen, restore: () => { fs.createWriteStream = real } }
}

test('V11-INCR-04 照片容器：错口令时不把未认证明文落到临时盘', async () => {
  const container = await createFilesContainer(seedDirs(), PASSWORD)
  const spy = spyWriteStream()
  try {
    await assert.rejects(
      () => extractFilesContainer(container.file, 'wrong-password', path.join(WORK, 'incr04-out')),
      /unable to authenticate|auth|decrypt|解密/i)
  } finally { spy.restore() }
  try {
    assert.deepEqual(spy.seen, [], `认证失败前不该创建任何明文临时文件，实际创建了：${spy.seen.join(', ')}`)
    assert.equal(fs.existsSync(path.join(WORK, 'incr04-out')), false, '认证失败连目标目录都不该建')
  } finally { container.cleanup() }
})

test('V11-INCR-04 整包容器：错口令时同样不落明文', async () => {
  const src = path.join(WORK, 'incr04-bundle.zip')
  fs.writeFileSync(src, 'BUNDLE-ZIP-BYTES')
  const container = await createBundleContainer(src, PASSWORD, { username: '张三', level: 'plain' })
  const destPath = path.join(WORK, 'incr04-bundle-out.zip')
  const spy = spyWriteStream()
  try {
    await assert.rejects(() => extractBundleContainer(container.file, 'wrong-password', destPath),
      /unable to authenticate|auth|decrypt|解密/i)
  } finally { spy.restore() }
  try {
    assert.deepEqual(spy.seen, [], `认证失败前不该创建明文输出文件，实际创建了：${spy.seen.join(', ')}`)
    assert.equal(fs.existsSync(destPath), false, '失败路径不能留下半截明文包')
  } finally { container.cleanup() }
})

test('[变异反证] 去掉预验 tag 那一遍：错口令仍会先写明文再删 → 判据必须红', async () => {
  const original = read(REL).replace(/\r\n/g, '\n')
  const anchor = 'await drainDecrypt(containerPath, bytes, size - TAG_BYTES - 1, key, Buffer.from(header.iv, \'base64\'), tail)'
  assert.ok(original.includes(anchor), '预验锚点变了，同步改变异')
  const mutated = loadMutated(REL, (x) => x.replace(anchor, '// 变异：跳过预验 tag'))
  const container = await mutated.createFilesContainer(seedDirs(), PASSWORD)
  const spy = spyWriteStream()
  try {
    await assert.rejects(
      () => mutated.extractFilesContainer(container.file, 'wrong-password', path.join(WORK, 'incr04-mut-out')),
      /unable to authenticate|auth|decrypt|解密/i)
  } finally { spy.restore() }
  try {
    assert.ok(spy.seen.some((p) => p.includes('decrypted.zip')),
      '变异体在认证前就创建了明文临时文件（正是这条要挡的行为）')
  } finally { container.cleanup() }
})

// V11-INCR-19：容器头/包内 kdf 参数上界必须真跑，不能只钉源码字面量。
const BASE_SRC = read('student-backend/dbManager/dbManager.base.js').replace(/\r\n/g, '\n')
function loadNormalize(source) {
  const inner = extractFunctionInner(source, 'normalizeScryptParams')
  const SCRYPT_PARAMS = { N: 1 << 17, r: 8, p: 1 }
  return new Function('SCRYPT_PARAMS', `return function normalizeScryptParams(raw) {${inner}};`)(SCRYPT_PARAMS)
}

test('INCR-19：kdf 参数超上界必须退回默认值（真跑）', () => {
  const normalize = loadNormalize(BASE_SRC)
  const expected = { N: 1 << 17, r: 8, p: 1, maxmem: 128 * (1 << 17) * 8 * 2 }
  assert.deepEqual(normalize({ N: 1 << 30, r: 8, p: 1 }), expected, 'N 超上界必须退回默认')
  assert.deepEqual(normalize({ N: 1 << 17, r: 64, p: 1 }), expected, 'r 超上界必须退回默认')
  assert.deepEqual(normalize({ N: 1 << 17, r: 8, p: 16 }), expected, 'p 超上界必须退回默认')
  assert.deepEqual(normalize(JSON.stringify({ N: 1 << 17, r: 8, p: 1 })), expected, '字符串头也要走同一上限')
  assert.equal(normalize({ N: 1 << 18, r: 16, p: 4 }).N, 1 << 18, '上界本身仍可用，不是一律退回')

  const mutant = BASE_SRC.replace('N > MAX_N ||', 'N > Number.MAX_SAFE_INTEGER ||')
  assert.notEqual(mutant, BASE_SRC, '变异锚点没命中')
  const broken = loadNormalize(mutant)
  assert.equal(broken({ N: 1 << 30, r: 8, p: 1 }).N, 1 << 30, '摘掉 N 上界后大参数被放行 → 原判据确实在防这件事')
})
