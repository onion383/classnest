// =========================================================================
// ipc-policy-probe.cjs —— IPC 授权表回归探针
//
// 断言（全部失败即退出码 1）：
//   1) ipc-channels.json（通道名单）与 ipc-policy.json（授权表）**一一对应**：
//      名单里有的通道必须有授权，授权表里有的通道必须在名单里。
//   2) 每条通道的授权角色**必须覆盖**静态 import 图算出的真实调用方
//      （漏授权 = 功能被拦；多授权 = 权限过宽）。
//   3) 敏感通道（能改数据目录 / 加密 / 拿密钥 / 装更新 / 退应用）必须**只**授权给主窗口。
//   4) 表外通道必须被判定为拒绝（fail-closed），而不是默认放行。
//   5) 角色裁剪后的 preload 白名单必须真的不含越权通道。
//
// 为什么要有这个探针：授权表是「谁能调哪条通道」的唯一判据。
// 有了它，「新增通道忘了登记」「角色写宽了」这两类错误会在 CI 里立刻暴露，
// 而不是等到用户点一下发现功能没反应。
//
// 运行：node testjs/probe/ipc-policy-probe.cjs
// =========================================================================

const fs = require('fs')
const path = require('path')

// V11.2-28：允许测试用 IPC_PROBE_ROOT 指向隔离的临时仓库根，造幽灵 IPC / 缺项变异；
// 正常跑（CI / npm test）不设这个变量时行为完全不变。
const ROOT = process.env.IPC_PROBE_ROOT ? path.resolve(process.env.IPC_PROBE_ROOT) : path.resolve(__dirname, '..', '..')
const auth = require(path.join(ROOT, 'electron/main/main.ipc-auth.js'))
const channels = require(path.join(ROOT, 'electron/ipc-channels.json'))
const policy = require(path.join(ROOT, 'electron/ipc-policy.json'))

let failed = 0
const failures = []
function assert(cond, msg) {
  if (!cond) { failed++; failures.push(msg) }
}

// ---------- 1) 名单与授权表一一对应 ----------
const listed = new Set([...(channels.send || []), ...(channels.invoke || [])])
const authorized = Object.keys(policy).filter((k) => !k.startsWith('_'))
for (const c of listed) {
  assert(authorized.includes(c), `通道「${c}」在 ipc-channels.json 里但没有授权记录（会被 fail-closed 拦掉，调用方拿不到结果）`)
}
for (const c of authorized) {
  assert(listed.has(c), `通道「${c}」有授权记录但不在 ipc-channels.json 里（授权表与名单脱节）`)
}
for (const c of authorized) {
  const roles = policy[c]
  assert(Array.isArray(roles) && roles.length > 0, `通道「${c}」的授权角色为空（等于对所有窗口关闭）`)
  for (const r of roles) {
    assert(auth.ALL_ROLES.includes(r), `通道「${c}」的授权角色「${r}」不是已知角色`)
  }
}

// ---------- 2) 授权必须覆盖真实调用方（用生成器同源的判定逻辑重算） ----------
// 这里不重跑整个静态图（慢且依赖前端源码树），而是用「保守并集」校验：
// 凡是在 ipc-channels.json 里、且前端任何文件里出现过调用痕迹的通道，
// 其授权不得为空。真正的「精确到角色」的核对由 ipc-policy-gen.mjs 负责，
// 它在生成时就会把偏差暴露出来（生成结果与手改不一致 = 有问题）。
const FRONTEND = path.join(ROOT, 'student-frontend/src')
function walk(dir, out = []) {
  let es
  try { es = fs.readdirSync(dir, { withFileTypes: true }) } catch (_) { return out }
  for (const e of es) {
    const p = path.join(dir, e.name)
    if (e.isDirectory()) walk(p, out)
    else if (/\.(js|vue|mjs)$/.test(e.name)) out.push(p)
  }
  return out
}
const frontendFiles = walk(FRONTEND)
// 反向扫一遍：先把「前端实际调用过哪些通道」收集成集合，再对照授权表。
// 原来是「每条通道 × 每个文件」跑正则（200 × 283 = 5.6 万次 test，实测 6s），
// 反过来只需 283 个文件各扫两遍（<0.3s），语义完全等价。
const frontendSources = frontendFiles
  .filter((f) => path.basename(f) !== 'electronChannels.js') // 常量表，不是调用点
  .map((f) => {
    try { return { f, src: fs.readFileSync(f, 'utf8') } } catch (_) { return null }
  })
  .filter(Boolean)
const toKey = (n) => n.replace(/[^a-zA-Z0-9]+/g, '_').toUpperCase()
const keyToChannel = new Map([...listed].map((c) => [toKey(c), c]))
const calledChannels = new Set()
for (const { f, src } of frontendSources) {
  for (const m of src.matchAll(/\b(?:SEND|INVOKE)\.([A-Z][A-Z0-9_]*)\b/g)) {
    const ch = keyToChannel.get(m[1])
    // V11.2-28：前端引用了不存在的常量 → 幽灵 IPC（invoke(undefined) 被 preload 拒，
    // 用户点一下没反应）。以前这里静默丢弃，正是 update-download 那次漏网的形态。
    assert(ch, `前端引用了未登记的通道常量「${m[1]}」（在 ${path.relative(ROOT, f)}），ipc-channels.json 里没有它`)
    if (ch) calledChannels.add(ch)
  }
  for (const m of src.matchAll(/\b(?:invoke|send)\(\s*['"]([a-zA-Z0-9_-]+)['"]/g)) {
    if (Object.prototype.hasOwnProperty.call(policy, m[1]) || listed.has(m[1])) calledChannels.add(m[1])
  }
}
for (const c of calledChannels) {
  assert((policy[c] || []).length > 0, `通道「${c}」前端有调用痕迹但授权为空 → 会被拦截，功能将失效`)
}

// ---------- 3) 敏感通道只能给主窗口 ----------
// 例外通道单独处理（下面有专属断言），不放进 MAIN_ONLY 列表 ——
// 否则「既要求仅主窗口、又要求包含其它角色」两条断言会互相打脸。
// 注意：copy-sensitive-text / save-file / set-close-guard 曾列在这里，但恢复表单抽成
// RestoreBackup.vue 后被引导页也 import 了 —— 引导页恢复要复制恢复词、下载文本、设关闭守卫。
// 这三条改由下面「main + setup」专属断言覆盖，不放进 MAIN_ONLY（否则两条断言互相打架）。
const MAIN_ONLY = [
  'set-data-dir', 'set-db-encryption',
  'set-content-protection',
  'update-install', 'update-check', 'update-download', 'get-app-version',
  'shutdown-action', 'quit-app',
  'win-minimize', 'win-maximize-toggle', 'win-close',
  'restart-backend', 'backend-failure', 'probe-backend',
  'perf-snapshot', 'perf-restart-frontend', 'perf-restart-widget', 'perf-relaunch-app', 'perf-gc', 'perf-startup',
  'get-pending-notification',
  'open-external', 'open-file', 'save-background-image',
]
for (const c of MAIN_ONLY) {
  const roles = policy[c]
  // V11.2-28：缺项不再 continue 跳过 —— 敏感通道从授权表里消失同样该红
  // （少了它 = 该通道对所有窗口 fail-closed，或更糟：将来被误加进宽角色表）。
  assert(Array.isArray(roles) && roles.length > 0,
    `敏感通道「${c}」在 MAIN_ONLY 名单里但 ipc-policy.json 没有授权记录`)
  if (!Array.isArray(roles) || !roles.length) continue
  assert(
    roles.length === 1 && roles[0] === auth.ROLE.MAIN,
    `敏感通道「${c}」的授权不是仅主窗口，而是 [${roles.join(', ')}]`
  )
}
// set-initial-data-dir 是引导窗口专用（首次安装时选数据目录），不是主窗口的
assert(
  (policy['set-initial-data-dir'] || []).length === 1 && policy['set-initial-data-dir'][0] === auth.ROLE.SETUP,
  `set-initial-data-dir 应仅授权给引导窗口，实际 [${(policy['set-initial-data-dir'] || []).join(', ')}]`
)
// 恢复表单被引导页复用后，这三条敏感通道除主窗口外也必须给引导窗：
//   copy-sensitive-text —— 隐私档恢复要下载/复制 12 词恢复词
//   save-file           —— 恢复词文本文件落盘
//   set-close-guard     —— 恢复中禁止误关窗口
// 仍禁止给予 widget / migration 等其它角色：必须恰好是 main + setup 两个。
for (const c of ['copy-sensitive-text', 'save-file', 'set-close-guard']) {
  const roles = policy[c] || []
  const expected = [auth.ROLE.MAIN, auth.ROLE.SETUP]
  assert(roles.length === expected.length && expected.every((r) => roles.includes(r)),
    `敏感通道「${c}」应仅授权 main + setup（恢复表单双宿主），实际 [${roles.join(', ')}]`)
}
// get-master-key 是安全通道的认证锚点：**凡是装了 apiClient 的窗口都要**。
//   setup/main.js 调了 setupApiClient → 内部 setupSecureAxios → 请求时会握手 → 要 master key。
//   widget / desktop-widget / migration 同理（都装 apiClient 且走安全通道）。
//   所以它不能只给主窗口，但也不该给「没装 apiClient 的窗口」——目前 5 个角色都装了。
assert(
  (policy['get-master-key'] || []).includes(auth.ROLE.MAIN),
  'get-master-key 必须授权给主窗口'
)
for (const role of [auth.ROLE.WIDGET, auth.ROLE.DESKTOP_WIDGET, auth.ROLE.SETUP, auth.ROLE.MIGRATION]) {
  assert(
    (policy['get-master-key'] || []).includes(role),
    `get-master-key 应授权给 ${role}（该窗口装了 apiClient，会建安全通道）`
  )
}
// secure-handshake（2-19）与 get-master-key 是同一批窗口的两半：
// 前者发握手报文、后者取主密钥，缺一条该窗口的首屏请求就会 401。
// 两者角色集合必须完全一致 —— 只改一边正是最容易漏的那种错。
const sameRoles = (a, b) => [...(a || [])].sort().join(',') === [...(b || [])].sort().join(',')
assert(
  sameRoles(policy['secure-handshake'], policy['get-master-key']),
  `secure-handshake 的授权必须与 get-master-key 一致，实际 [${(policy['secure-handshake'] || []).join(', ')}] vs [${(policy['get-master-key'] || []).join(', ')}]`
)

// ---------- 4) fail-closed：表外通道一律拒绝 ----------
const fakeEvent = (role) => ({ sender: { __ipcRole: role } })
assert(auth.isAllowed('不存在的通道-xyz', fakeEvent(auth.ROLE.MAIN)) === false,
  '表外通道必须被拒绝（fail-closed），实际放行了')
assert(auth.isAllowed('set-data-dir', fakeEvent(auth.ROLE.WIDGET)) === false,
  'set-data-dir 被 widget 窗口调用时必须拒绝')
assert(auth.isAllowed('set-data-dir', fakeEvent(auth.ROLE.MAIN)) === true,
  'set-data-dir 被主窗口调用时必须放行')
assert(auth.isAllowed('set-data-dir', { sender: {} }) === false,
  '未登记角色的窗口必须被拒绝')

// ---------- 5) 裁剪后的 preload 白名单确实不含越权通道 ----------
const mainChans = auth.channelsForRole(auth.ROLE.MAIN, channels)
const widgetChans = auth.channelsForRole(auth.ROLE.WIDGET, channels)
assert(!mainChans.send.includes('widget-resize'), '主窗口的 preload 白名单不该含 widget-resize')
assert(widgetChans.invoke.includes('set-data-dir') === false,
  '工具箱浮窗的 preload 白名单不该含 set-data-dir')
assert(widgetChans.send.includes('widget-resize'), '工具箱浮窗的 preload 白名单应含 widget-resize')
assert(mainChans.invoke.includes('set-data-dir'), '主窗口的 preload 白名单应含 set-data-dir')
assert(mainChans.send.includes('shutdown-action'), '主窗口的 preload 白名单应含 shutdown-action')
assert(widgetChans.send.includes('shutdown-action') === false,
  '工具箱浮窗的 preload 白名单不该含 shutdown-action')
// receive 方向不按角色裁剪（主进程推给渲染层，不涉及发起资格）
assert(mainChans.receive.includes('from-main') && widgetChans.receive.includes('from-main'),
  'from-main 应对所有角色可见')

// ---------- 6) 每个窗口实际调用的通道，都在该窗口的白名单里 ----------
// 这是「不会误伤功能」的正向保证：授权表按目录归属推导，若某个调用点所在的窗口
// 不在授权角色里，preload 就会拒掉它 → 表现为「点一下没反应」。
// 归属规则：src/subwindows/<role>/** → 该 role；src/** 其余 → main；setup.html → setup。
const ROLE_DIRS = {
  widget: 'src/subwindows/widget',
  'desktop-widget': 'src/subwindows/desktop-widget',
  setup: 'src/subwindows/setup',
  migration: 'src/subwindows/migration',
}
function roleOfRel(rel) {
  for (const [role, dir] of Object.entries(ROLE_DIRS)) if (rel.startsWith(dir + '/')) return role
  if (rel === 'setup.html') return 'setup'
  if (rel.startsWith('src/')) return 'main'
  return null
}
// 注意 rel 的基准是 student-frontend/，不是仓库根 —— ROLE_DIRS 写的是 `src/subwindows/…`。
// 原来用 path.relative(ROOT, f) 得到 `student-frontend/src/…`，永远匹配不上任何角色，
// 于是这条断言对每个文件都 continue：看起来在守卫，实际一次都没校验过（假绿）。
const FRONTEND_ROOT = path.join(ROOT, 'student-frontend')
for (const { f, src } of frontendSources) {
  const rel = path.relative(FRONTEND_ROOT, f).split(path.sep).join('/')
  const role = roleOfRel(rel)
  if (!role) continue
  const chans = new Set()
  for (const m of src.matchAll(/\b(?:SEND|INVOKE)\.([A-Z][A-Z0-9_]*)\b/g)) {
    const ch = keyToChannel.get(m[1])
    if (ch) chans.add(ch)
  }
  for (const m of src.matchAll(/\b(?:invoke|send)\(\s*['"]([a-zA-Z0-9_-]+)['"]/g)) {
    if (Object.prototype.hasOwnProperty.call(policy, m[1]) || listed.has(m[1])) chans.add(m[1])
  }
  for (const c of chans) {
    assert(
      (policy[c] || []).includes(role),
      `${rel}（${role} 窗口）调用了未授权通道「${c}」→ 该窗口 preload 白名单里没有 → 调用会静默失效`
    )
  }
}

// ---------- 输出 ----------
if (failed) {
  console.error(`\n✗ ipc-policy-probe：${failed} 条断言失败\n`)
  for (const f of failures) console.error('  · ' + f)
  process.exit(1)
}
console.log(`✓ ipc-policy-probe：${authorized.length} 条通道、${auth.ALL_ROLES.length} 个角色，断言全过`)
