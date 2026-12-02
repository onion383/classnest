// =========================================================================
// inno-guard-check.cjs —— 安装器供应链与路径守卫的结构对账（V11-F-01 / F-02 / F-04）
//
// setup.iss 是 Inno Setup 的 Pascal 脚本，CI 下载的是即将执行的安装器，
// 两者都不能在本机 Node 里真跑。这里把「函数体存在 + 调用顺序 + 权限声明」
// 与「先验 sha256 再执行安装器」做成可真跑、可变异反证的结构判据：
// 喂故意改坏的样本必须红，而不是只钉一段源码文本。
// =========================================================================

function funcBody(src, name) {
  // 签名与 begin 之间可能有 var 声明，不能假设紧邻；再按 begin/end 配平取函数体。
  const sig = new RegExp(`\\bfunction\\s+${name}\\s*\\([^)]*\\)(?:\\s*:[^;]+)?;`).exec(src)
  if (!sig) return null
  const marker = '\nbegin\n'
  const from = src.indexOf(marker, sig.index + sig[0].length)
  if (from < 0) return null
  const start = from + marker.length
  let depth = 1
  const re = /\b(begin|end)\b/g
  re.lastIndex = start
  let m
  while ((m = re.exec(src))) {
    if (m[1] === 'begin') depth++
    else if (--depth === 0) return src.slice(start, m.index)
  }
  return null
}

function check(src) {
  const failures = []
  const expect = (ok, msg) => { if (!ok) failures.push(msg) }

  const install = funcBody(src, 'IsUnsafeInstallDir')
  expect(!!install, '缺少 IsUnsafeInstallDir 函数体')

  if (install) {
    expect(/Length\(U\) <= 3/.test(install), '没挡盘根')
    expect(/Pos\(':\\WINDOWS', U\) = 2/.test(install), '没挡 Windows 目录')
    expect(/Pos\(':\\PROGRAMDATA', U\) = 2/.test(install), '没挡 ProgramData')
    expect(/ExpandConstant\('\{pf\}'\)/.test(install), '没挡 Program Files 根目录（64 位）')
    expect(/ExpandConstant\('\{pf32\}'\)/.test(install), '没挡 Program Files 根目录（32 位）')
  }

  const next = funcBody(src, 'NextButtonClick')
  expect(!!next, '缺少 NextButtonClick 函数体')
  if (next) {
    const guard = next.indexOf('IsUnsafeInstallDir(PathEdit.Text)')
    const reject = next.indexOf('Result := False;', guard + 1)
    const sync = next.indexOf('WizardForm.DirEdit.Text := PathEdit.Text')
    expect(guard >= 0, 'NextButtonClick 没校验手工输入的路径')
    expect(guard >= 0 && reject > guard, '校验失败后必须 Result := False')
    expect(guard >= 0 && sync > guard, '危险路径不许先同步给真正安装目录控件')
  }

  // 卸载侧继续共用盘根 / 系统目录口径，别为了安装守卫把删除保护删掉
  expect(/function IsProtectedDir\(/.test(src), '卸载侧 IsProtectedDir 消失')
  expect(/not IsProtectedDir\(DataDir\)/.test(src), '卸载侧不再调用 IsProtectedDir')
  expect(/PrivilegesRequired=admin/.test(src), '权限声明与默认安装到 Program Files 不一致')
  expect(!/免提权运行/.test(src), '「免提权运行」注释与 PrivilegesRequired=admin 矛盾')

  return { ok: failures.length === 0, failures }
}

// jrsoftware/issrc release is-7_1_1 资产 innosetup-7.1.1-x64.exe 的 GitHub digest。
// 升级 INNO_SETUP_VERSION 必须同步改这里和 ci.yml，否则 checkCi 直接失败。
const OFFICIAL_INNO_SHA256 = '8a5a6711c3766a6e5fb74f280ba0e3551e719ce94538d901fdbd1f8f9920b3f0'

function checkCi(src) {
  const failures = []
  const expect = (ok, msg) => { if (!ok) failures.push(msg) }

  const ver = /INNO_SETUP_VERSION:\s*'([^']+)'/.exec(src)
  const hash = /INNO_SETUP_SHA256:\s*'([^']+)'/.exec(src)
  expect(!!ver, 'CI 缺 INNO_SETUP_VERSION')
  expect(!!hash, 'CI 缺 INNO_SETUP_SHA256')
  expect(!!hash && hash[1] === OFFICIAL_INNO_SHA256,
    `CI 的 sha256 与官方 release digest 不符（应为 ${OFFICIAL_INNO_SHA256}）`)

  const stepAt = src.indexOf('name: 安装 Inno Setup 7 并定位 ISCC')
  expect(stepAt >= 0, 'CI 找不到 Inno Setup 安装步骤')
  let block = ''
  if (stepAt >= 0) {
    const nextStep = src.indexOf('\n      - name:', stepAt + 1)
    block = src.slice(stepAt, nextStep < 0 ? src.length : nextStep)
  }
  const download = block.indexOf('Invoke-WebRequest')
  const hashed = block.indexOf('Get-FileHash -Path $installer')
  const rejected = block.indexOf('Inno Setup 下载校验失败')
  const executed = block.indexOf('Start-Process')
  expect(download >= 0, '找不到下载步骤')
  expect(hashed > download, '没对下载物算 sha256')
  expect(rejected > hashed, '哈希不符时没有抛错')
  expect(executed > rejected, '必须先校验哈希再执行安装器')
  expect(/throw 'INNO_SETUP_SHA256 缺失/.test(block), '哈希未配置/格式不对时必须 fail-closed')

  return { ok: failures.length === 0, failures }
}

if (require.main === module) {
  const fs = require('node:fs')
  const path = require('node:path')
  const root = path.resolve(__dirname, '..', '..')
  const iss = fs.readFileSync(path.join(root, 'electron/inno/setup.iss'), 'utf8')
  const ci = fs.readFileSync(path.join(root, '.github/workflows/ci.yml'), 'utf8')
  const results = [
    { label: '安装器路径守卫', r: check(iss) },
    { label: 'CI 下载校验', r: checkCi(ci) },
  ]
  for (const { label, r } of results) {
    for (const f of r.failures) console.error(`FAIL  ${label}：${f}`)
  }
  const failures = results.reduce((n, x) => n + x.r.failures.length, 0)
  console.log(failures === 0 ? 'PASS  安装器路径守卫 + CI 下载校验' : `结果：${failures} 项失败`)
  process.exit(failures === 0 ? 0 : 1)
}

module.exports = { check, checkCi, funcBody, OFFICIAL_INNO_SHA256 }
