// =========================================================================
// zip-peek.test.js —— 「这个备份包要不要口令」的判断必须和真包对得上
//
// 判据的价值全在「猜错」的代价上：
//   · 误判「不用口令」→ 输入框藏了，后端解不出钥匙 → 用户卡住且不知道该填什么
//   · 误判「要口令」  → 多问一句，最多少一次点击
// 所以解析不出来时必须降级成「要」。
// =========================================================================
const path = require('node:path')
const { abs } = require('#testjs/paths')
const { extractFunctionInner } = require('#testjs/units/_mechanism.cjs')
const fs = require('node:fs')
const os = require('node:os')
const test = require('node:test')
const assert = require('node:assert/strict')

const { writeBundle } = require('../../../student-backend/services/backupArchive')
const { peekBundleMeta, bundleNeedsSecret, bundleSecretFields, isEncryptedMeta, bundleNeedsNewPassword } = require('../../../student-frontend/src/utils/zipPeek.js')

const WORK = fs.mkdtempSync(path.join(os.tmpdir(), 'zippeek-'))
let seq = 0
const tmp = (name) => path.join(WORK, `${++seq}-${name}`)

// 造一个真包：bundle.json + 可选的一个大文件（用来证「只读开头就够」）
async function makeZip(meta, { withBigFile = false } = {}) {
  const plan = { meta }
  if (withBigFile) {
    const big = tmp('big.bin')
    fs.writeFileSync(big, Buffer.alloc(2 * 1024 * 1024, 7)) // 2MB，远超 peek 的 64KB
    plan.files = [{ name: 'uploads/big.bin', path: big }]
  }
  const zipPath = tmp('b.zip')
  const ws = fs.createWriteStream(zipPath)
  await writeBundle(plan, ws)
  ws.end()
  await new Promise((r) => ws.on('close', r))
  const buf = fs.readFileSync(zipPath)
  return new Blob([buf])
}

const SLUG = '@a1b2c3d4e5f6'

test('能读出声明的账号与库标识（不必读整个包）', async () => {
  const blob = await makeZip({ version: 3, slug: SLUG, username: '张三', encrypted: true, key: 'K' }, { withBigFile: true })
  const meta = await peekBundleMeta(blob)
  assert.equal(meta.slug, SLUG)
  assert.equal(meta.username, '张三')
})

test('明文库包：不用任何口令', async () => {
  const blob = await makeZip({ version: 3, slug: SLUG, username: '张三', encrypted: false, key: null })
  assert.equal(bundleNeedsSecret(await peekBundleMeta(blob)), false)
})

test('加密库 + 钥匙明文随包：换机免密恢复，也不用口令', async () => {
  const blob = await makeZip({ version: 3, slug: SLUG, username: '张三', encrypted: true, key: 'plain-key-in-package' })
  assert.equal(bundleNeedsSecret(await peekBundleMeta(blob)), false)
})

test('只给了 wrappedByPassword：必须输密码', async () => {
  const blob = await makeZip({ version: 3, slug: SLUG, username: '张三', encrypted: true, wrappedByPassword: { s: 1, i: 2, c: 'xx' } })
  assert.equal(bundleNeedsSecret(await peekBundleMeta(blob)), true)
})

test('只给了 wrappedByMnemonic：也必须输（助记词）', async () => {
  const blob = await makeZip({ version: 3, slug: SLUG, username: '张三', encrypted: true, wrappedByMnemonic: { s: 1, i: 2, c: 'xx' } })
  assert.equal(bundleNeedsSecret(await peekBundleMeta(blob)), true)
})

test('encrypted 写成 0 / "0" 也算明文（与后端口径一致）', async () => {
  for (const v of [0, '0', false]) {
    assert.equal(isEncryptedMeta({ encrypted: v }), false, `encrypted=${JSON.stringify(v)} 应判为明文`)
  }
  for (const v of [1, '1', true, undefined]) {
    assert.equal(isEncryptedMeta({ encrypted: v }), true, `encrypted=${JSON.stringify(v)} 应判为加密（未标注按加密，兼容旧包）`)
  }
})

test('解析不出来时保守地要求口令（不是「不用」）', async () => {
  assert.equal(bundleNeedsSecret(null), true)
  assert.equal(bundleNeedsSecret({}), true, '空 meta：不知道有没有钥匙 → 要问')
  assert.equal(bundleNeedsSecret({ encrypted: true }), true)
})

test('不是 ZIP / 不是我们的包 → null', async () => {
  assert.equal(await peekBundleMeta(new Blob([Buffer.from('这不是压缩包，只是一段文本内容而已')])), null)
  assert.equal(await peekBundleMeta(new Blob([])), null)
  assert.equal(await peekBundleMeta(null), null)
})

test('第一个条目不是 bundle.json → null（格式变了就别猜）', async () => {
  const zipPath = tmp('other.zip')
  const ws = fs.createWriteStream(zipPath)
  const { writeZip } = require('../../../student-backend/services/zipStream')
  await writeZip([{ name: 'other.json', data: JSON.stringify({ slug: SLUG }) }], ws)
  ws.end()
  await new Promise((r) => ws.on('close', r))
  const blob = new Blob([fs.readFileSync(zipPath)])
  assert.equal(await peekBundleMeta(blob), null)
})

test('v5 账号包：任一班要密码就显示密码框，任一班要助记词就显示助记词框', () => {
  const meta = {
    version: 5,
    username: '张老师',
    classes: [
      { slug: '@aaaaaaaaaaaa', encrypted: true, wrappedByPassword: 'p' },
      { slug: '@bbbbbbbbbbbb', encrypted: true, wrappedByMnemonic: 'm' },
    ],
  }
  assert.deepEqual(bundleSecretFields(meta), { password: true, mnemonic: true })
  assert.equal(bundleNeedsSecret(meta), true)
})

test('v5 账号包：全是明文库或钥匙明文随包 → 不用输任何口令', () => {
  const meta = {
    version: 5,
    classes: [
      { slug: '@aaaaaaaaaaaa', encrypted: false },
      { slug: '@bbbbbbbbbbbb', encrypted: true, key: 'plain-key' },
    ],
  }
  assert.deepEqual(bundleSecretFields(meta), { password: false, mnemonic: false })
})

// 明文/免密档不能被恢复流程偷偷升级成密码模式：
// 包内档位说「免密」，前端就不能再摆新密码框、后端也不能写哈希。
test('v5 包档位决定要不要设新登录密码：明文/免密跳过，密码/隐私要设', () => {
  for (const level of ['plain', 'nopass']) {
    assert.equal(bundleNeedsNewPassword({ account: { level } }), false, `${level} 档本来就没有登录密码`)
  }
  for (const level of ['password', 'privacy', undefined]) {
    assert.equal(bundleNeedsNewPassword({ account: { level } }), true, `${level} 档必须设新密码`)
  }
  assert.equal(bundleNeedsNewPassword(null), true, '读不到档位时保守多问一句')
})

test('[变异反证] 摘掉免密两档判断：明文包也会被要求设密码 → 判据必须红', () => {
  const src = fs.readFileSync(abs('student-frontend/src/utils/zipPeek.js'), 'utf8')
  const at = src.indexOf('export function bundleNeedsNewPassword')
  const body = src.slice(src.indexOf('{', at) + 1, src.indexOf('\n}', at))
  const mutant = body.replace("level === 'plain' || level === 'nopass'", 'false')
  assert.notEqual(mutant, body, '变异没匹配到档位判断，需同步改测试')
  const fn = new Function('meta', mutant)
  assert.equal(fn({ account: { level: 'plain' } }), true, '摘掉判断后明文包要设密码 —— 判据必须抓到')
})

// 明文库整包加密后外层不是 zip：前端靠容器头明文带出的账号/档位判口令框与设密步骤。
function containerBlob(account) {
  const header = Buffer.from(JSON.stringify({ version: 1, kind: 'bundle', account }))
  const len = Buffer.alloc(4)
  len.writeUInt32BE(header.length, 0)
  return new Blob([Buffer.concat([Buffer.from('CNFC'), len, header, Buffer.alloc(64, 7)])])
}

test('v5 整包加密容器：peek 读头部档位，只显示导出密码框、明文库仍免密', async () => {
  const meta = await peekBundleMeta(containerBlob({ username: '张三', level: 'plain' }))
  assert.equal(meta.packageEncrypted, true)
  assert.deepEqual(meta.account, { username: '张三', level: 'plain' })
  assert.deepEqual(bundleSecretFields(meta), { password: true, mnemonic: false }, '整包加密没有助记词框')
  assert.equal(bundleNeedsNewPassword(meta), false, '明文库不能被悄悄升级成密码模式')
})

test('[变异反证] 容器不看 packageEncrypted：两个口令框都冒出来 → 判据必须红', () => {
  const src = fs.readFileSync(abs('student-frontend/src/utils/zipPeek.js'), 'utf8')
  const guard = "  if (meta.packageEncrypted) return { password: true, mnemonic: false }\n"
  const mutant = src.replace(guard, '')
  assert.notEqual(mutant, src, '变异没匹配到整包加密口令判据，需同步改测试')
  const load = (code) => {
    const at = code.indexOf('export function bundleSecretFields')
    const body = code.slice(code.indexOf('{', at) + 1, code.indexOf('\n}', at))
    return new Function('isEncryptedClass', 'isEncryptedMeta', `return function(meta){${body}};`)(
      (c) => !(c.encrypted === false || c.encrypted === 0 || c.encrypted === '0'),
      (m) => !!(m && m.encrypted !== false && m.encrypted !== 0 && m.encrypted !== '0'))
  }
  const meta = { version: 5, packageEncrypted: true, account: { level: 'plain' }, classes: [] }
  assert.deepEqual(load(mutant)(meta), { password: true, mnemonic: true },
    '摘掉守卫后两个框都显示 —— 判据必须抓到')
})

test('INCR-25 口径对账：前后端 isEncryptedClass 真跑结果必须逐样本一致', () => {
  const front = fs.readFileSync(abs('student-frontend/src/utils/zipPeek.js'), 'utf8')
  const back = fs.readFileSync(abs('student-backend/services/bundleRestore.js'), 'utf8')
  const compile = (src) => new Function(`return function isEncryptedClass(c) {${extractFunctionInner(src, 'isEncryptedClass')}};`)()
  const f = compile(front)
  const b = compile(back)
  const samples = [
    { encrypted: false }, { encrypted: 0 }, { encrypted: '0' },
    { encrypted: true }, { encrypted: 1 }, { encrypted: '1' }, {},
  ]
  for (const s of samples) {
    assert.strictEqual(f(s), b(s), `样本 ${JSON.stringify(s)} 前后端口径不同：输入框藏了但后端要密码`)
  }

  // 变异：只把后端那侧改歪，真跑必须出现分歧（字符串 includes 抓不到这种改写）
  const mutant = back.replace("c.encrypted === '0'", "c.encrypted === '00'")
  assert.notEqual(mutant, back, '变异锚点没命中')
  const bm = compile(mutant)
  assert.notStrictEqual(bm({ encrypted: '0' }), f({ encrypted: '0' }),
    '后端口径改歪必须被真跑对账抓住')
})

test.after(() => {
  try { fs.rmSync(WORK, { recursive: true, force: true }) } catch (_) { /* 清理失败不影响结论 */ }
})
