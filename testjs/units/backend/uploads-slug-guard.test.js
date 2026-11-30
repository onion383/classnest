// =========================================================================
// uploads-slug-guard.test.js —— 收据静态路径按班隔离闸门（C-041 按班分目录的安全前提）
//
// URL 带班级号后，静态服务若只按 URL 取文件，拿到自己令牌的人改一下班级号就能读别班收据。
// 闸门必须比对 URL 班级号 == 令牌 dbSlug，不一致拒绝。
// =========================================================================
const test = require('node:test')
const { abs } = require('#testjs/paths')
const assert = require('node:assert/strict')
const { loadMutated } = require('#testjs/units/_mechanism.cjs')

const REL = 'student-backend/services/uploadsSlugGuard.js'
const guard = require(abs(REL))

test('同班路径放行，rest 是去掉班级号后的子路径', () => {
  assert.deepEqual(guard.checkUploadSlug('/@classA/1728-123.jpg', '@classA'),
    { ok: true, slug: '@classA', rest: '/1728-123.jpg' })
  assert.deepEqual(guard.checkUploadSlug('@classA/1728-123.pdf', '@classA'),
    { ok: true, slug: '@classA', rest: '/1728-123.pdf' })
})

test('串班：URL 班级号与令牌不符，必须拒绝', () => {
  const r = guard.checkUploadSlug('/@classB/secret.jpg', '@classA')
  assert.equal(r.ok, false, '拿到 A 班令牌改 URL 成 B 班必须读不到')
  // @pin student-backend/services/uploadsSlugGuard.js#checkUploadSlug
  assert.equal(r.slug, '')
})

test('全局背景区不能被当成班级号绕过', () => {
  assert.equal(guard.checkUploadSlug('/background/x.jpg', 'background').ok, false,
    'background 是全局区，不能当班级号取文件')
})

test('非法班级号（../、斜杠、空白）一律拒绝', () => {
  for (const p of ['/../etc/passwd', '/@classA/sub/x.jpg'.replace('@classA', '@bad name'), '//double.jpg']) {
    assert.equal(guard.checkUploadSlug(p, '@classA').ok, false, `应拒绝非法路径：${p}`)
  }
})

test('[变异反证] 真编译去掉「URL 班级号 == 令牌」比对的闸门后，串班路径被放行', () => {
  // @pin student-backend/services/uploadsSlugGuard.js#checkUploadSlug
  const orig = "if (!SLUG_RE.test(urlSlug) || urlSlug === 'background' || urlSlug !== token) {"
  assert.ok(require('node:fs').readFileSync(abs(REL), 'utf8').includes(orig), '变异锚点变了，同步改测试')
  const mut = loadMutated(REL, (s) => s.replace(orig, 'if (false) {'))
  // 变异后：A 班令牌读 B 班路径被放行 —— 判据必须抓到
  const broken = mut.checkUploadSlug('/@classB/secret.jpg', '@classA')
  assert.equal(broken.ok, true, '变异后串班被放行 —— 判据若仍绿就是假绿')
  assert.equal(broken.slug, '@classA', '变异后仍按令牌选目录，但 URL 班级号已不再校验')
  // 真模块仍拒绝
  assert.equal(guard.checkUploadSlug('/@classB/secret.jpg', '@classA').ok, false)
})
