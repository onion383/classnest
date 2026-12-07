// export-verify.test.js —— 导出转正闸：写完的包必须回读验过才交给用户
//
// 事故面：导出本身有 bug 产出坏包，用户拿去换机恢复才发现，旧数据已删。
// 判据真跑 writeBundle → verifyExportedBundle 全链路，不是只扫源码文本：
//   ① 好包放行；② manifest 被改 / 库逻辑损坏 / 加密容器口令错都被挡；
//   ③ 变异反证：摘掉逐班 integrity_check 后坏库会被放行 → 判据必须红；
//   ④ 接线：路由必须先校验再 setHeader 再推流，失败回 JSON 不推包。
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { finished } = require('node:stream/promises')
const { abs, read } = require('#testjs/paths')
const { loadMutated } = require('#testjs/units/_mechanism.cjs')

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'export-verify-'))
process.env.DB_MASTER_KEY = process.env.DB_MASTER_KEY || 'export-verify-test-key'
process.env.DATA_DIR = process.env.DATA_DIR || path.join(root, 'data')
fs.mkdirSync(process.env.DATA_DIR, { recursive: true })

const { writeBundle } = require(abs('student-backend/services/backupArchive.js'))
const { createZipWriter } = require(abs('student-backend/services/zipStream.js'))
const { createFilesContainer, createBundleContainer } = require(abs('student-backend/services/filesContainer.js'))
const { verifyExportedBundle } = require(abs('student-backend/services/exportVerify.js'))
const { getDatabase } = require(abs('student-backend/dbManager/dbManager.base.js'))

const SLUG = '@abc123456789'
test.after(() => { try { fs.rmSync(root, { recursive: true, force: true }) } catch (_) { /* best-effort */ } })

function makeDb(dir, { truncate = false } = {}) {
  fs.mkdirSync(dir, { recursive: true })
  const file = path.join(dir, `${SLUG}.db`)
  const Database = getDatabase()
  const conn = new Database(file)
  conn.exec("CREATE TABLE t(id INTEGER PRIMARY KEY, v TEXT); INSERT INTO t(v) VALUES ('hello');")
  conn.close()
  if (truncate) {
    // manifest 会按「实际写进去的字节」算 sha256，所以内容校验照样过；
    // 只有 integrity_check 能发现这个库已经被截断了 —— 正是最阴的那种坏包。
    const buf = fs.readFileSync(file)
    fs.writeFileSync(file, buf.subarray(0, 5000))
  }
  return file
}

async function zipOf(plan, out) {
  const ws = fs.createWriteStream(out)
  await writeBundle(plan, ws)
  ws.end()
  await finished(ws)
  return out
}

function goodPlan(dbFile) {
  return {
    meta: { version: 5, username: 'tester', classes: [{ slug: SLUG, filesMode: 'plain' }] },
    files: [{ name: `classes/${SLUG}/db/${SLUG}.db`, path: dbFile }],
    omitted: [],
  }
}

function verify(zip, opts = {}) {
  return verifyExportedBundle({
    bundlePath: zip,
    classes: [{ slug: SLUG, key: null }],
    tmpRoot: root,
    ...opts,
  })
}

async function fakeManifestZip(out, dbFile) {
  const ws = fs.createWriteStream(out)
  const zip = createZipWriter(ws)
  await zip.add({ name: 'bundle.json', data: JSON.stringify({ version: 5, classes: [{ slug: SLUG }] }) })
  const rec = await zip.add({ name: `classes/${SLUG}/db/${SLUG}.db`, path: dbFile })
  await zip.add({
    name: 'manifest.json',
    data: JSON.stringify({
      version: 3,
      files: [{ path: rec.name, size: rec.size, sha256: '0'.repeat(64) }],
      fileCount: 1,
      totalBytes: rec.size,
    }),
  })
  await zip.close()
  ws.end()
  await finished(ws)
  return out
}

test('好包放行：按恢复端同一套判据回读 + 逐班 integrity_check', async () => {
  const db = makeDb(path.join(root, 'good', 'db'))
  const zip = await zipOf(goodPlan(db), path.join(root, 'good.zip'))
  const out = await verify(zip)
  assert.equal(out.meta.version, 5)
  assert.equal(out.manifest.fileCount, 1)
})

test('清单哈希对不上就挡下（与恢复预检同一份 extractAndVerify）', async () => {
  const db = makeDb(path.join(root, 'tamper', 'db'))
  const zip = await fakeManifestZip(path.join(root, 'tamper.zip'), db)
  await assert.rejects(verify(zip), /内容校验失败|大小不符/)
})

test('库被截断但清单一致：integrity_check 挡下这一类的坏包', async () => {
  const db = makeDb(path.join(root, 'broken-db', 'db'), { truncate: true })
  const zip = await zipOf(goodPlan(db), path.join(root, 'broken-db.zip'))
  await assert.rejects(verify(zip), /数据库完整性校验未通过/)
})

test('变异反证：摘掉逐班 integrity_check，截断库就被放行 → 判据必须红', async () => {
  const broken = loadMutated('student-backend/services/exportVerify.js', (src) => {
    const out = src.replace(/    \/\/ 逐班验库内容[\s\S]*?\n    \}\n    return verified/, '    return verified')
    if (out === src) throw new Error('变异未匹配到逐班验库分支')
    return out
  })
  const db = makeDb(path.join(root, 'mut-db', 'db'), { truncate: true })
  const zip = await zipOf(goodPlan(db), path.join(root, 'mut-db.zip'))
  await assert.doesNotReject(
    broken.verifyExportedBundle({ bundlePath: zip, classes: [{ slug: SLUG, key: null }], tmpRoot: root }),
    '守卫被摘掉后坏库照过 —— 这才证明上面的断言有区分力')
})

test('加密文件容器：口令错在导出侧就被挡下，正确口令放行', async () => {
  const db = makeDb(path.join(root, 'enc-files', 'db'))
  const enc = await createFilesContainer([], 'right-pwd', [
    { name: `classes/${SLUG}/memory.md`, data: 'secret' },
  ])
  try {
    const plan = {
      meta: { version: 5, classes: [{ slug: SLUG, filesMode: 'encrypted' }] },
      files: [
        { name: `classes/${SLUG}/db/${SLUG}.db`, path: db },
        { name: `classes/${SLUG}/files.bin`, path: enc.file },
      ],
    }
    const zip = await zipOf(plan, path.join(root, 'enc-files.zip'))
    await assert.rejects(verify(zip, { exportPwd: 'wrong-pwd' }), /Unsupported state|authenticate|格式|密码|口令/)
    await verify(zip, { exportPwd: 'right-pwd' })
  } finally {
    enc.cleanup()
  }
})

test('整包加密容器：GCM tag 验过才放行，口令错不推包', async () => {
  const db = makeDb(path.join(root, 'bundle-enc', 'db'))
  const plain = await zipOf(goodPlan(db), path.join(root, 'bundle-enc-plain.zip'))
  const container = await createBundleContainer(plain, 'right-pwd', { username: 'tester', level: 'plain' })
  try {
    const common = { bundlePath: plain, containerPath: container.file, tmpRoot: root }
    await assert.rejects(
      verifyExportedBundle({ ...common, exportPwd: 'wrong-pwd', classes: [{ slug: SLUG, key: null }] }),
      /Unsupported state|authenticate|格式|密码|口令/)
    const out = await verifyExportedBundle({ ...common, exportPwd: 'right-pwd', classes: [{ slug: SLUG, key: null }] })
    assert.equal(out.meta.version, 5)
  } finally {
    container.cleanup()
  }
})

test('接线：先回读校验，再 setHeader 再推流；失败回 JSON 不推坏包', () => {
  const src = read('student-backend/routes/account.js').replace(/\r\n/g, '\n')
  const start = src.indexOf("router.post('/export-zip'")
  const next = src.indexOf("router.post('/restore-zip-offline/precheck'", start)
  assert.ok(start > 0 && next > start, '导出路由块定位失败，同步改测试')
  const block = src.slice(start, next)
  // @pin student-backend/routes/account.js#localDateStr
  const v = block.indexOf('await verifyExportedBundle(')
  const h = block.indexOf("res.setHeader('Content-Type'")
  const p = block.indexOf('await pipeline(fsx.createReadStream(deliverPath), res)')
  assert.ok(v > 0 && h > v && p > h, '顺序必须是 回读校验 → 响应头 → 推流')
  assert.doesNotMatch(block, /writeBundle\(plan,\s*res\)/, '不许再直接把包写进响应流')
  assert.match(block, /EXPORT_VERIFY_FAILED/, '校验失败必须回明确错误码，让前端显示原因')
})
