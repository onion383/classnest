// =========================================================================
// update-notify.test.js —— 「发现新版本」提示条 + 待办中心的去重/忽略判据
//
// 需求：启动后检查到新版本，弹一次提示条 + 待办中心常驻一条；
//       用户没看到提示条也能在标题栏胶囊（N 项待处理）里找到；
//       点「忽略此版本」后这版不再提示，但出新版仍会重新提醒。
//
// 判据分三段：
//   A. 真跑 updateToastOnce：提示条按版本只弹一次、换版再弹、空版本不弹；
//   B. 真跑 useTodoCenter 的更新待办写入/忽略：忽略后不进 items、新版重来；
//   C. 真跑「去处理」的弹窗意图（序号+消费游标）+ 接线检查 AboutView 在 onActivated 消费。
// 运行：npm run test:units
// =========================================================================
const { test } = require('node:test')
const { abs } = require('#testjs/paths')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const { pathToFileURL } = require('node:url')

const TOAST = abs('student-frontend/src/utils/updateToastOnce.js')
const CENTER = abs('student-frontend/src/composables/useTodoCenter.js')
const APP = abs('student-frontend/src/App.vue')
const DIALOG = abs('student-frontend/src/components/dialogs/TodoCenterDialog.vue')

let toastMod
test.before(async () => {
  toastMod = await import(pathToFileURL(TOAST).href)
})

// 内存版 storage，避免测试污染真实 localStorage
function memStorage() {
  const m = new Map()
  return {
    getItem: (k) => (m.has(k) ? m.get(k) : null),
    setItem: (k, v) => m.set(k, String(v)),
    removeItem: (k) => m.delete(k),
  }
}

// ---- A. 提示条按版本去重 ----

test('[行为] 同一版本提示条只弹一次，换版本再弹，空版本不弹', () => {
  const st = memStorage()
  assert.equal(toastMod.isUpdateToastShown('0.1.1', st), false, '首次应判定未弹过')
  toastMod.markUpdateToastShown('0.1.1', st)
  assert.equal(toastMod.isUpdateToastShown('0.1.1', st), true, '同版再查应已弹过（不重复弹）')
  assert.equal(toastMod.isUpdateToastShown('0.1.2', st), false, '新版本应重新弹')
  toastMod.markUpdateToastShown('0.1.2', st)
  assert.equal(toastMod.isUpdateToastShown('0.1.2', st), true)
  assert.equal(toastMod.isUpdateToastShown('', st), false, '空版本不弹（避免 undefined 版本刷屏）')
})

test('[行为] 存储不可用也不抛错，会话内仍去重', () => {
  const broken = { getItem() { throw new Error('denied') }, setItem() { throw new Error('denied') } }
  assert.equal(toastMod.isUpdateToastShown('0.1.1', broken), false)
  assert.doesNotThrow(() => toastMod.markUpdateToastShown('0.1.1', broken))
  assert.equal(toastMod.isUpdateToastShown('0.1.1', broken), true, '存储禁用时靠会话内记忆仍不重复弹')
})

// ---- B. 真实跑 useTodoCenter 的更新待办写入/忽略（抽函数体注入桩）----

function makeUpdateCenter(ignored = '') {
  const src = fs.readFileSync(CENTER, 'utf8').replace(/\r\n/g, '\n')
  // 抽「忽略版本 key → read/write → set/ignore」整段（含四个函数的相互依赖），
  // 去掉 export（new Function 不接受），注入假的 ref + storage 真跑。
  const keyAt = src.indexOf("const IGNORED_VERSION_KEY")
  const funcs = src.slice(keyAt, src.indexOf('registerUserScopedReset(', keyAt)).replace(/export function/g, 'function')
  // 注入一个假的 updateAvailable ref + 可写 storage
  const store = memStorage()
  if (ignored) store.setItem('ignoredUpdateVersion', ignored)
  const factory = new Function('ref', 'localStorage', `
    const updateAvailable = ref(null)
    ${funcs}
    return { setUpdateAvailable, ignoreUpdateVersion, updateAvailable };
  `)
  const refStub = (v) => ({ get value() { return v }, set value(x) { v = x } })
  const m = factory(refStub, store)
  return { ...m, store }
}

test('[行为] setUpdateAvailable 写入后可被忽略，忽略后清空且不再接收同版', () => {
  const m = makeUpdateCenter()
  m.setUpdateAvailable('0.1.1', '修复若干问题')
  assert.deepEqual(m.updateAvailable.value, { version: '0.1.1', notes: '修复若干问题' })

  m.ignoreUpdateVersion()
  assert.equal(m.updateAvailable.value, null, '忽略后待办数据源应清空')
  assert.equal(m.store.getItem('ignoredUpdateVersion'), '0.1.1', '忽略的版本要记进 localStorage')

  m.setUpdateAvailable('0.1.1', '再次检查到同版')
  assert.equal(m.updateAvailable.value, null, '已忽略的版本再次写入应被挡掉')
})

test('[行为] 出了新版本会重新提醒（忽略只针对那一版）', () => {
  const m = makeUpdateCenter('0.1.1') // 用户之前忽略了 0.1.1
  m.setUpdateAvailable('0.1.2')
  assert.deepEqual(m.updateAvailable.value, { version: '0.1.2', notes: '' }, '新版本不应被旧版本的忽略挡掉')
})

test('[行为] 空版本不写入待办', () => {
  const m = makeUpdateCenter()
  m.setUpdateAvailable('')
  assert.equal(m.updateAvailable.value, null)
})

// ---- C. 接线检查（源码形态，防逻辑改了但没接上）----

test('[接线] 待办中心有更新待办 + 忽略按钮，App 接好提示条与跳转', () => {
  const center = fs.readFileSync(CENTER, 'utf8')
  // @pin student-frontend/src/composables/useTodoCenter.js#setUpdateAvailable
  assert.match(center, /export function setUpdateAvailable/, '待办中心要导出写入口')
  // @pin student-frontend/src/composables/useTodoCenter.js#ignoreUpdateVersion
  assert.match(center, /export function ignoreUpdateVersion/, '待办中心要导出忽略入口')
  // @pin student-frontend/src/composables/useTodoCenter.js#*
  assert.match(center, /key: 'update'/, '要有 update 这条待办')
  // @pin student-frontend/src/composables/useTodoCenter.js#*
  assert.match(center, /dismissible: true/, '更新待办要可忽略')

  const app = fs.readFileSync(APP, 'utf8')
  // @pin student-frontend/src/App.vue#*
  assert.match(app, /setUpdateAvailable\(latest, s\.releaseNotes\)/, 'available 时写入待办数据源')
  // @pin student-frontend/src/App.vue#*
  assert.match(app, /isUpdateToastShown\(latest\)/, '提示条按版本去重')
  // @pin student-frontend/src/App.vue#*
  assert.match(app, /markUpdateToastShown\(latest\)/, '弹过后要记下来')
  // @pin student-frontend/src/App.vue#*
  assert.match(app, /action: \{ label: '去更新'/, '提示条带「去更新」动作')
  // @pin student-frontend/src/App.vue#*
  assert.match(app, /key === 'update'/, 'goToTodo 要处理 update 跳转')
  // @pin student-frontend/src/App.vue#*
  assert.match(app, /@ignore="onTodoIgnore"/, '待办中心的忽略事件要接到 App')

  const dialog = fs.readFileSync(DIALOG, 'utf8')
  // @pin student-frontend/src/App.vue#*
  assert.match(dialog, /it\.dismissible/, '只有可忽略的待办才显示忽略按钮')
  // @pin student-frontend/src/App.vue#*
  assert.match(dialog, /忽略此版本/, '忽略按钮文案')
})

// ---- C. 「去处理」直接弹更新窗口：意图序号 + 消费游标（真跑） ----

test('[行为] 更新窗口意图：发一次弹一次、同序号不重弹、新一轮再弹', async () => {
  const navPath = abs('student-frontend/src/utils/todoNavigation.js')
  const nav = await import(pathToFileURL(navPath).href + '?t=' + Date.now())
  assert.equal(nav.takeUpdateDialogIntent(), false, '没发意图时不应弹')
  nav.requestUpdateDialog()
  // @pin student-frontend/src/utils/todoNavigation.js#*
  assert.equal(nav.takeUpdateDialogIntent(), true, '第一次取出应命中')
  // @pin student-frontend/src/utils/todoNavigation.js#*
  assert.equal(nav.takeUpdateDialogIntent(), false, '同一序号不能重复弹')
  nav.requestUpdateDialog()
  // @pin student-frontend/src/utils/todoNavigation.js#*
  assert.equal(nav.takeUpdateDialogIntent(), true, '新一轮请求要能再弹')
})

test('[接线] 去处理发意图 + AboutView 在 onActivated 消费直接弹窗', () => {
  const app = fs.readFileSync(APP, 'utf8')
  // @pin student-frontend/src/App.vue#*
  assert.match(app, /requestUpdateDialog\(\)[\s\S]{0,120}router\.push\('\/about'\)/,
    'update 待办：先发更新窗口意图再跳关于页')
  // @pin student-frontend/src/App.vue#*
  assert.match(app, /requestUpdateDialog/g, '必须 import 并发意图')
  const about = fs.readFileSync(abs('student-frontend/src/views/AboutView.vue'), 'utf8')
  // @pin student-frontend/src/views/AboutView.vue#*
  assert.match(about, /onActivated\(\(\) => \{[\s\S]{0,200}takeUpdateDialogIntent\(\)[\s\S]{0,120}dialogUpdate\.value = true[\s\S]{0,80}checkUpdate\(\)/,
    'AboutView 必须在 onActivated 消费意图、直接弹更新窗口并触发检查（KeepAlive 缓存页不能靠 onMounted）')
})

// ---- 变异反证 ----

test('[变异反证] 提示条去重改回恒 false，判据必须红', async () => {
  const src = fs.readFileSync(TOAST, 'utf8')
  const broken = src.replace('return read(storage) === v', 'return false')
  assert.notEqual(broken, src, '变异未匹配')
  const st = memStorage()
  const tmp = TOAST + '.mutant.mjs'
  fs.writeFileSync(tmp, broken, 'utf8')
  try {
    const bad = await import(pathToFileURL(tmp).href + '?t=' + Date.now())
    bad.markUpdateToastShown('0.1.1', st)
    assert.equal(bad.isUpdateToastShown('0.1.1', st), false, '变异后确实不再去重')
    assert.equal(toastMod.isUpdateToastShown('0.1.1', (() => {
      const s2 = memStorage(); toastMod.markUpdateToastShown('0.1.1', s2); return s2
    })()), true, '真实现仍去重（判据能区分）')
  } finally {
    fs.unlinkSync(tmp)
  }
})
