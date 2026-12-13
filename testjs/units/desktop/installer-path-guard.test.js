// =========================================================================
// installer-path-guard.test.js —— 安装器路径守卫（V11-F-01 / F-02）
//
// setup.iss 的向导回调不能在本机真跑，判据改成「结构检查器可真跑 + 变异反证」：
// 每条修复都对应一次「摘掉就红」的样本，避免只钉一段源码文本。
// =========================================================================
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const { abs } = require('#testjs/paths')
const { check, checkCi } = require(abs('testjs/tools/inno-guard-check.cjs'))

const ISS = abs('electron/inno/setup.iss')
const CI = abs('.github/workflows/ci.yml')
const src = fs.readFileSync(ISS, 'utf8').replace(/\r\n/g, '\n')
const ciSrc = fs.readFileSync(CI, 'utf8').replace(/\r\n/g, '\n')

function mutatedCi(old, next) {
  const out = ciSrc.replace(old, next)
  assert.notEqual(out, ciSrc, `CI 变异没命中：${old.slice(0, 60)}`)
  return out
}

function mutated(old, next) {
  const out = src.replace(old, next)
  assert.notEqual(out, src, `变异没命中源码：${old.slice(0, 60)}`)
  return out
}

test('安装器路径守卫结构对账：当前源码必须全过', () => {
  const r = check(src)
  assert.equal(r.ok, true, r.failures.join('；'))
})

test('变异反证 M1：NextButtonClick 不校验手工输入必须红', () => {
  const bad = mutated('    if IsUnsafeInstallDir(PathEdit.Text) then', '    if False then')
  assert.equal(check(bad).ok, false)
})

test('变异反证 M2：校验失败仍放行必须红', () => {
  const bad = mutated(
    '      Result := False;\n      Exit;\n    end;\n    { 把我们自绘的输入框内容同步给真正的安装目录控件 }',
    '      Result := True;\n      Exit;\n    end;\n    { 把我们自绘的输入框内容同步给真正的安装目录控件 }'
  )
  assert.equal(check(bad).ok, false)
})

test('变异反证 M3：只挡 64 位 Program Files 根目录不够', () => {
  const bad = mutated("ExpandConstant('{pf32}')", "ExpandConstant('{tmp}')")
  assert.equal(check(bad).ok, false)
})

test('变异反证 M4：卸载侧不再挡系统目录必须红', () => {
  const bad = mutated('(not IsProtectedDir(DataDir))', 'True')
  assert.equal(check(bad).ok, false)
})

test('变异反证 M5：免提权注释回潮必须红', () => {
  const bad = mutated('安装包以管理员权限运行（PrivilegesRequired=admin）', '安装包已改为免提权运行')
  assert.equal(check(bad).ok, false)
})

test('CI 下载校验：当前 sha256 与执行顺序必须全过', () => {
  const r = checkCi(ciSrc)
  assert.equal(r.ok, true, r.failures.join('；'))
})

test('变异反证 M6：官方 sha256 被改掉必须红', () => {
  const bad = mutatedCi(
    "INNO_SETUP_SHA256: '8a5a6711c3766a6e5fb74f280ba0e3551e719ce94538d901fdbd1f8f9920b3f0'",
    "INNO_SETUP_SHA256: '0000000000000000000000000000000000000000000000000000000000000000'"
  )
  assert.equal(checkCi(bad).ok, false)
})

test('变异反证 M7：算哈希的对象不是下载物必须红', () => {
  const bad = mutatedCi('Get-FileHash -Path $installer', 'Get-FileHash -Path $env:TEMP')
  assert.equal(checkCi(bad).ok, false)
})

test('变异反证 M8：先验哈希再执行被写反必须红', () => {
  const rejectBlock = `          if ($actualHash -ne $expectedHash) {
            throw "Inno Setup 下载校验失败：期望 $expectedHash，实际 $actualHash"
          }
`
  const exitLine = '          if ($proc.ExitCode -ne 0) { throw "Inno Setup 安装失败，退出码 $($proc.ExitCode)" }'
  const bad = ciSrc.replace(rejectBlock, '').replace(exitLine, exitLine + '\n' + rejectBlock)
  assert.notEqual(bad, ciSrc, 'M8 必须命中源码')
  assert.equal(checkCi(bad).ok, false)
})

// 向导图不是「好看与否」的问题：
//   · 大图必须**只有一张**、且尺寸 = Inno 7 modern 图片区的逻辑尺寸 220x432 —— 2026-12-13
//     用 Inno 7.1.1 在 125% 屏实测：WizardImageFile 写逗号列表时图片只覆盖上半截、下方露黑块，
//     给大于图片区的图同样出黑块；单张等尺寸 + Stretch=yes 才完整铺满；
//   · 220x432 而不是 Inno 6 的 164x314：7.x 的图片区逻辑尺寸大了 1.34 倍，沿用旧尺寸会被放大，
//     logo 和字跟着变大（历史「字太大」反馈即此）；
//   · 小图必须带 alpha —— 它贴在窗体背景上，留底色就是一个方块；
//   · TBitmapImage.BackColor 默认 clBtnFace（灰），凡是加载透明 PNG 的控件都要显式 clNone，
//     否则 Stretch 时透明区域会补出一整块灰方块（自定义页中央 logo 就是这么露灰的）。
test('向导图：大图单张且等于图片区逻辑尺寸，小图带 alpha，控件背景置空', () => {
  const valueOf = (key) => {
    const m = src.match(new RegExp(`^${key}=(.+)$`, 'm'))
    assert.ok(m, `setup.iss 缺少 ${key}`)
    return m[1].trim()
  }
  const dir = path.dirname(ISS)
  const largeRaw = valueOf('WizardImageFile')
  // @pin electron/inno/setup.iss#*
  assert.ok(
    !largeRaw.includes(','),
    `WizardImageFile 只能给一张（Inno 7.1.1 多图列表会渲染成半截 + 黑块）：${largeRaw}`,
  )
  const largeFile = path.join(dir, largeRaw)
  // @pin electron/inno/setup.iss#*
  assert.ok(fs.existsSync(largeFile), `WizardImageFile 指向的文件不存在：${largeRaw}`)
  const b = fs.readFileSync(largeFile)
  assert.equal(b.slice(0, 8).toString('hex'), '89504e470d0a1a0a', `${largeRaw} 必须是 PNG`)
  const w = b.readUInt32BE(16)
  const h = b.readUInt32BE(20)
  assert.equal(b[24], 8, `${largeRaw} 必须是 8bit 色深`)
  assert.equal(b[25], 2, `${largeRaw} 必须是不透明 RGB（colorType 2），否则卡片底下又露白`)
  // 逻辑图片区 220x432：Stretch 在 125%/150% 下按 1.25/1.5 放大，尺寸不符就会缩放内容
  assert.equal(`${w}x${h}`, '220x432', `大图必须是 220x432（Inno 7 modern 图片区逻辑尺寸）：现有 ${w}x${h}`)

  const smallName = valueOf('WizardSmallImageFile')
  const smallFile = path.join(dir, smallName)
  assert.ok(fs.existsSync(smallFile), `WizardSmallImageFile 指向的文件不存在：${smallName}`)
  const sb = fs.readFileSync(smallFile)
  assert.equal(sb.slice(0, 8).toString('hex'), '89504e470d0a1a0a', `${smallName} 必须是 PNG`)
  assert.equal(sb[24], 8, `${smallName} 必须是 8bit 色深`)
  assert.equal(sb[25], 6, `${smallName} 必须是 RGBA（colorType 6），否则透明底不生效`)
  assert.ok(
    sb.readUInt32BE(16) >= 55 && sb.readUInt32BE(20) >= 55,
    `${smallName} 至少要 55x55（100% DPI 的图片区）`,
  )

  // @pin electron/inno/setup.iss#*
  assert.match(src, /^WizardImageStretch=yes$/m, '必须拉伸填满图片区，否则高 DPI 下留半截白')

  // 每个加载 PNG 的 TBitmapImage 都必须把 BackColor 设成 clNone（默认 clBtnFace 会露灰）
  const pngLoads = (src.match(/PngImage\.LoadFromFile/g) || []).length
  const noBack = (src.match(/BackColor := clNone/g) || []).length
  assert.ok(pngLoads > 0, 'setup.iss 里应当有 PNG 图片加载')
  assert.ok(
    noBack >= pngLoads,
    `有 ${pngLoads} 处 PngImage.LoadFromFile，但只有 ${noBack} 处 BackColor := clNone：未设的控件会露出灰方块`,
  )
})
