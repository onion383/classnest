// =========================================================================
// installer-path-guard.test.js —— 安装器路径守卫（V11-F-01 / F-02）
//
// setup.iss 的向导回调不能在本机真跑，判据改成「结构检查器可真跑 + 变异反证」：
// 每条修复都对应一次「摘掉就红」的样本，避免只钉一段源码文本。
// =========================================================================
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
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
