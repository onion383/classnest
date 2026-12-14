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
const { peekBundleMeta, bundleNeedsSecret, bundleSecretFields, isEncryptedClass, bundleNeedsNewPassword } = require('../../../student-frontend/src/utils/zipPeek.js')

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

// 旧 v3 单班包夹具（明文库免密 / 钥匙随包 / wrappedBy*）已随兼容分支一起删除：
// 后端只收 v1 账号包，那些场景由下面几条 v1 classes[] 用例覆盖。
test('能读出声明的账号与库标识（不必读整个包）', async () => {
  const blob = await makeZip({
    version: 1, slug: SLUG, username: '张三',
    account: { username: '张三', level: 'password', passwordHashOmitted: true },
    filesMode: 'plain', classes: [{ slug: SLUG, encrypted: false }],
  }, { withBigFile: true })
  const meta = await peekBundleMeta(blob)
  assert.equal(meta.slug, SLUG)
  assert.equal(meta.username, '张三')
})

// isEncryptedClass 是账号包逐班判断的活代码（后端 bundleRestore.js 同源），口径 0/"0"/false = 明文。
test('encrypted 写成 0 / "0" / false 也算明文（与后端口径一致）', () => {
  for (const v of [0, '0', false]) {
    assert.equal(isEncryptedClass({ encrypted: v }), false, `encrypted=${JSON.stringify(v)} 应判为明文`)
  }
  for (const v of [1, '1', true, undefined]) {
    assert.equal(isEncryptedClass({ encrypted: v }), true, `encrypted=${JSON.stringify(v)} 应判为加密（未标注按加密，兼容旧包）`)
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

// 账号包认 classes[] 结构、不认 version：真实产出的包版本已归零为 1。
// 这两条夹具用 v1，正是线上真实形态（曾用 version:5，与后端 BUNDLE_VERSION=1 脱节而漏判）。
test('v1 账号包：任一班要密码就显示密码框，任一班要助记词就显示助记词框', () => {
  const meta = {
    version: 1,
    username: '张老师',
    classes: [
      { slug: '@aaaaaaaaaaaa', encrypted: true, wrappedByPassword: 'p' },
      { slug: '@bbbbbbbbbbbb', encrypted: true, wrappedByMnemonic: 'm' },
    ],
  }
  assert.deepEqual(bundleSecretFields(meta), { password: true, mnemonic: true })
  assert.equal(bundleNeedsSecret(meta), true)
})

test('v1 账号包：全是明文库或钥匙明文随包 → 不用输任何口令', () => {
  const meta = {
    version: 1,
    classes: [
      { slug: '@aaaaaaaaaaaa', encrypted: false },
      { slug: '@bbbbbbbbbbbb', encrypted: true, key: 'plain-key' },
    ],
  }
  assert.deepEqual(bundleSecretFields(meta), { password: false, mnemonic: false })
})

// 归零前这条是 v5 专属：版本换成 1 后若还用 version===5 判账号包，就会掉进
// 单班分支、误判成「两个口令框都要」。用 v1 真包形态钉死零口令，正是用户截图那个包。
test('不加密账号包（v1、每班钥匙明文随包）：零口令框，不再多要密码/助记词', () => {
  const meta = {
    version: 1,
    account: { username: '模拟测试账号', level: 'password' },
    classes: [
      { slug: '@aaa', encrypted: true, filesMode: 'plain', key: 'k1' },
      { slug: '@bbb', encrypted: true, filesMode: 'plain', key: 'k2' },
    ],
  }
  assert.deepEqual(bundleSecretFields(meta), { password: false, mnemonic: false },
    '钥匙随包的账号包不该再要口令')
  assert.equal(bundleNeedsSecret(meta), false)
})

// 真包端到端：上一条喂的是构造 meta，这条用后端 writeBundle（与真实导出同一个写包器）
// 真写一个 v1 包，再走 peekBundleMeta 读开头。写包侧/读包侧对不上就会红 ——
// 这次 bug 能溜过 CI，正是缺这条「真包」判据：夹具构造的 meta 和真实产出的包脱节。
test('真包往返：writeBundle 写出的不加密账号包 → peek 判定零口令框', async () => {
  const blob = await makeZip({
    version: 1,
    appVersion: '',
    filesMode: 'plain',
    packageEncrypted: false,
    username: '模拟测试账号',
    slug: '@00c3f811dc88',
    account: { username: '模拟测试账号', passwordHashOmitted: true, level: 'password', role: 'teacher' },
    classes: [
      { slug: '@00c3f811dc88', className: '班级1', encrypted: true, filesMode: 'plain', key: 'k1' },
      { slug: '@44282593f976', className: '班级2', encrypted: true, filesMode: 'plain', key: 'k2' },
    ],
    prefs: { days: 180 },
  })
  const meta = await peekBundleMeta(blob)
  assert.ok(meta, '真实写出的包必须能 peek 到 bundle.json')
  assert.equal(meta.version, 1)
  assert.equal(meta.classes.length, 2)
  assert.deepEqual(bundleSecretFields(meta), { password: false, mnemonic: false },
    '真包往返后不该冒出口令框')
  assert.equal(bundleNeedsSecret(meta), false)
})

// 删掉 v3/v4 单班兼容后：顶层 encrypted/key 那套口径不再认，结构不认识就保守要口令。
// 变异反证见下面「认 classes 结构」用例。
test('无 classes[] 的包（旧单班口径/结构不认识）：保守要口令，不误判免密', () => {
  assert.deepEqual(bundleSecretFields({ version: 1, encrypted: true, key: 'legacy' }),
    { password: true, mnemonic: true })
  assert.deepEqual(bundleSecretFields({ version: 1, encrypted: false }),
    { password: true, mnemonic: true })
})

// 明文/免密档不能被恢复流程偷偷升级成密码模式：
// 包内档位说「免密」，前端就不能再摆新密码框、后端也不能写哈希。
test('账号包档位决定要不要设新登录密码：明文/免密跳过，密码/隐私要设', () => {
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

test('整包加密容器：peek 读头部档位，只显示导出密码框、明文库仍免密', async () => {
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
    return new Function('isEncryptedClass', `return function(meta){${body}};`)(
      (c) => !(c.encrypted === false || c.encrypted === 0 || c.encrypted === '0'))
  }
  const meta = { version: 1, packageEncrypted: true, account: { level: 'plain' }, classes: [] }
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
