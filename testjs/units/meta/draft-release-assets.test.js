// V9 测试守卫批次：静态/副本变异判据为旁证；真行为覆盖见 logout-quiet-window.behavior.test.js 与 ai-read-scope-gate.test.js 的 loadMutated 范式。
// =========================================================================
// draft-release-assets.test.js —— 草稿发布的产物 glob 必须匹配实际下载层级
//
// 根因：upload-artifact 上传 release/*.exe 与 release36/*.exe 时保留了子目录，
// download-artifact 下载到 artifacts/ 后实际是 artifacts/release/*.exe；
// 草稿发布却用 artifacts/*.exe（只匹配根层），永远找不到文件。
// 修法：不写死层级，用 find 递归收集 exe/zip/sha256，空产物显式失败。
//
// 判据：①静态核验 ci.yml 不再有 artifacts/*.exe 这类根层 glob，且有递归收集 + 空判失败；
//       ②真跑 same find 命令，验子目录里的产物被收集、非产物文件被排除。
// =========================================================================
const test = require('node:test')
const { abs } = require('#testjs/paths')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')

const CI = abs('.github/workflows/ci.yml')

test('ci.yml：草稿发布不再用根层 glob，改为递归收集且空产物判失败', () => {
  const ci = fs.readFileSync(CI, 'utf8')
  const draft = ci.slice(ci.indexOf('创建或更新草稿发布'), ci.indexOf('# ------', ci.indexOf('创建或更新草稿发布')) > 0
    ? ci.indexOf('# ------', ci.indexOf('创建或更新草稿发布')) : undefined)
  assert.ok(!/artifacts\/\*\.(exe|zip|sha256)/.test(draft), '不许再用只匹配根层的 artifacts/*.exe')
  assert.ok(/find artifacts[\s\S]{0,200}name .*\.exe/.test(draft), '必须递归找 exe')
  assert.ok(draft.includes("-name '*.zip'"), '必须收集 zip')
  assert.ok(draft.includes("-name '*.sha256'"), '必须收集 sha256')
  assert.match(draft, /mapfile -t ASSETS/, '收集到的产物要进数组')
  assert.match(draft, /\$\{ASSETS\[@\]\}/, 'create/upload 都要用数组展开')
  assert.ok(draft.includes('ASSETS[@]} -eq 0') && /exit 1/.test(draft.slice(draft.indexOf('ASSETS[@]} -eq 0'), draft.indexOf('ASSETS[@]} -eq 0') + 160)), '空产物必须让 CI 失败')
  const createAt = draft.indexOf('gh release create')
  const uploadAt = draft.indexOf('gh release upload')
  assert.ok(createAt > 0 && draft.slice(createAt, createAt + 100).includes('${ASSETS[@]}'), 'create 必须用收集到的资产')
  assert.ok(uploadAt > 0 && draft.slice(uploadAt, uploadAt + 100).includes('${ASSETS[@]}'), 'upload 必须用收集到的资产')
})

test('ci.yml：正式与预览分两个 Release，正式资产不许混入 release36', () => {
  const ci = fs.readFileSync(CI, 'utf8')
  const draft = ci.slice(ci.indexOf('创建或更新草稿发布'))
  // 通道隔离的真值在 /releases/latest 上：它跳过 pre-release。所以预览必须独立发布，
  // 一旦混进正式 Release，正式版用户的「最新版」就会带上写着「仅供体验」的安装包。
  assert.match(draft, /PTAG="v\$\{VERSION\}-vue36"/, '预览通道要有独立 tag')
  assert.ok(
    draft.includes("-not -path '*/release36/*'"),
    '正式资产必须用 -not -path 排除 release36，否则预览包会漏进正式 Release',
  )
  assert.ok(
    draft.includes("-path '*/release36/*'"),
    '预览资产必须用 -path 只收 release36',
  )
  assert.match(draft, /--prerelease/, '预览 Release 必须带 --prerelease，否则会被 /releases/latest 选中')
  assert.match(draft, /mapfile -t PREVIEW_ASSETS/, '预览资产要独立成数组')
  // 两侧都不许退化成「一个数组全挂上去」
  assert.ok(
    !/mapfile -t ASSETS < <\(find artifacts -type f [^)]*\) -print\)/.test(draft),
    '正式数组不许不带路径过滤（否则两个通道又合并了）',
  )
})

// 与 ci.yml 的 find 同款递归收集，但用 Node 实现（V9-U03-04）：
// 原来无 bash 就 `return` 静默跳过，测试假绿；这里跨平台真跑，永远执行。
function collectAssets(root, dir = 'artifacts', out = []) {
  const full = path.join(root, dir)
  for (const ent of fs.readdirSync(full, { withFileTypes: true })) {
    const rel = path.posix.join(dir, ent.name)
    if (ent.isDirectory()) collectAssets(root, rel, out)
    else if (/\.(exe|zip|sha256)$/.test(ent.name)) out.push(rel)
  }
  return out
}

test('真跑递归收集：子目录里的 exe/zip/sha256 全被收集，无关文件排除', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'draft-assets-'))
  const expected = [
    'release/ClassNest-Setup-1.0.0.exe',
    'release/ClassNest-Portable-1.0.0.zip',
    'release36/ClassNest-Vue36-Setup-1.0.0.exe',
    'release36/ClassNest-Vue36-Setup-1.0.0.exe.sha256',
  ]
  try {
    for (const rel of expected) {
      const p = path.join(tmp, 'artifacts', rel)
      fs.mkdirSync(path.dirname(p), { recursive: true })
      fs.writeFileSync(p, 'x')
    }
    fs.writeFileSync(path.join(tmp, 'artifacts', 'notes.txt'), 'not an asset')
    const got = collectAssets(tmp).sort()
    assert.deepEqual(got, expected.map((e) => 'artifacts/' + e).sort(), '子目录产物必须全被收集')
    assert.ok(!got.some((p) => p.includes('notes.txt')), '非产物文件不能混入')
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true })
  }
})

// 同一套「按通道分拣」的语义，用 Node 复刻 ci.yml 的两条 find 过滤：
// 正式 = 除 release36 目录外全部；预览 = 仅 release36 目录。
// 归一成 / 再判断，因为 Windows 下 path.join 产出反斜杠，直接 includes('*/release36/*')
// 会假阴性 —— 这正是照抄 find 写法时最容易踩的坑。
function collectByChannel(root, channel) {
  return collectAssets(root)
    .map((p) => [p, p.split(path.sep).join('/')])
    .filter(([, posix]) => (channel === 'preview') === posix.includes('/release36/'))
    .map(([p]) => p)
}

test('按通道分拣：正式不含 release36 目录，预览只含它，前缀同名文件不算', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'draft-split-'))
  const files = [
    'release/ClassNest-Setup-1.0.0-win-x64.exe',
    'release/ClassNest-Portable-1.0.0-win-x64.zip',
    'release/ClassNest-Source-1.0.0.zip',
    'release36/ClassNest-Vue36-Setup-1.0.0-win-x64.exe',
    'release36/ClassNest-Vue36-Portable-1.0.0-win-x64.zip',
    // 根层「前缀相同但不是目录」的干扰项：必须留在正式通道
    'release36-notes.zip',
  ]
  try {
    for (const rel of files) {
      const p = path.join(tmp, 'artifacts', rel)
      fs.mkdirSync(path.dirname(p), { recursive: true })
      fs.writeFileSync(p, 'x')
    }
    const stable = collectByChannel(tmp, 'stable')
      .map((p) => p.split(path.sep).join('/').replace(/^artifacts\//, ''))
      .sort()
    const preview = collectByChannel(tmp, 'preview')
      .map((p) => p.split(path.sep).join('/').replace(/^artifacts\//, ''))
      .sort()
    assert.deepEqual(stable, [
      'release/ClassNest-Portable-1.0.0-win-x64.zip',
      'release/ClassNest-Setup-1.0.0-win-x64.exe',
      'release/ClassNest-Source-1.0.0.zip',
      'release36-notes.zip',
    ], '正式通道 = 除 release36 目录外的全部产物')
    assert.deepEqual(preview, [
      'release36/ClassNest-Vue36-Portable-1.0.0-win-x64.zip',
      'release36/ClassNest-Vue36-Setup-1.0.0-win-x64.exe',
    ], '预览通道只收 release36 目录里的产物')
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true })
  }
})
