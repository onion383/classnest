const { contextBridge, ipcRenderer, webUtils } = require('electron')

// ===== 启动归因（默认组，随 startup.log 落盘）=====
// document-start 是「渲染进程已创建、导航已开始、HTML 头部已解析」的最早可观测点。
// performance.timeOrigin 为 navigationStart 的 epoch 毫秒，与主进程 Date.now() 同一把钟：
//   主进程「loadURL 已发起」→ 本条 = 渲染进程创建 + 导航排队
//   本条 → 渲染层入口的「背景图 URL」 = HTML 剩余解析 + 模块图加载 / V8 求值
// 刻意不走 Resource Timing：它在 Electron 下 fetchStart / responseStart / responseEnd
// 恒为 0（2026-12-02 实测，与 v6 0-1 的结论一致），拿不到任何分段。
// 尾巴必须带 @<epoch>：主进程按它打点，否则会把跨进程投递延迟算进来（startup-io 判据会拦）。
try {
  const used = performance.now()
  console.log(`[startup] preload 就绪 导航已用 ${Math.round(used)}ms @${Math.round(performance.timeOrigin + used)}`)
} catch (_) { /* best-effort: 打点失败绝不能影响 preload 注入 */ }

// 阻止把页面内的链接/图片拖出窗口（拖到桌面/浏览器会生成快捷方式或交给外部程序打开）。
// 仅在拖拽源为 <a> 或 <img>（含其子元素）时取消 dragstart；不影响表格排序等
// 由 mousedown/mousemove 自实现的拖拽交互。
window.addEventListener(
  'dragstart',
  (e) => {
    const t = e.target
    if (!t || typeof t.closest !== 'function') return
    if (t.closest('a, img')) e.preventDefault()
  },
  true
)

// 三份白名单与渲染层共用同一来源 electron/ipc-channels.json：主进程读取该文件后经
// additionalArguments 以 `--ipc-channels=<json>` 注入渲染进程 argv（见 main.web-prefs.js）。
// 注意：preload 运行在 sandbox 里，require 只能加载 electron 等少数内置模块，无法 require
// 本地文件，因此这里从 process.argv 解析，而不是直接 require 该 JSON。
//   send    —— 渲染层 -> 主进程 单向发送
//   invoke  —— 渲染层 -> 主进程 请求-响应（对应 ipcMain.handle）
//   receive —— 主进程 -> 渲染层 推送
function readIpcChannels() {
  const prefix = '--ipc-channels='
  const arg = (process.argv || []).find((a) => typeof a === 'string' && a.startsWith(prefix))
  if (!arg) return { send: [], invoke: [], receive: [] }
  try {
    return JSON.parse(arg.slice(prefix.length))
  } catch (_) {
    return { send: [], invoke: [], receive: [] }
  }
}
const {
  send: validSendChannels = [],
  invoke: validInvokeChannels = [],
  receive: validReceiveChannels = [],
} = readIpcChannels()

// 监听器缓存：channel -> (原始callback -> wrapper)
// 作用：on 注册时保存「用户 callback」与「实际注册到 ipcRenderer 的 wrapper」的映射，
// off 时据此取出真正的 wrapper 才能 removeListener，避免因引用不同而无法解绑（内存泄漏）。
//
// on 与 once 必须各自一张表：共用同一张表时，同一个 callback 先 on 再 once
// 会取到并摘掉前一个 wrapper、再覆盖映射 —— 持续订阅被静默改成一次性订阅
// （审查 v5 · V5-050）。
const listenerMap = new Map()
const onceMap = new Map()

// 渲染进程全局标记：主进程通过 additionalArguments 传入 --secure-channel。
// 前端只在置位后才对业务 JSON API 启用加密传输（见 composables/secureAxios.js）。
contextBridge.exposeInMainWorld('__SECURE_CHANNEL__', process.argv.includes('--secure-channel'))
// 打包版长任务采样开关：主进程在 PERF_LONG_TASK=1 时注入该参数，渲染层据此安装观察器。
contextBridge.exposeInMainWorld('__PERF_LONG_TASK__', process.argv.includes('--perf-long-task'))
// 后端 origin 由主进程从 config/ports.cjs 注入；sandbox 下 preload 不能 require 本地文件，
// 所以与 IPC 白名单同款走 argv。渲染层 backendOrigin.js 优先读它。
const backendOriginArg = (process.argv || []).find((a) => typeof a === 'string' && a.startsWith('--backend-origin='))
const backendOrigin = backendOriginArg ? backendOriginArg.slice('--backend-origin='.length) : ''
if (backendOrigin) contextBridge.exposeInMainWorld('__BACKEND_ORIGIN__', backendOrigin)

// 请求-响应式 IPC 的唯一出口（对应 ipcMain.handle）。白名单外的通道一律拒绝调用。
// 预取主密钥等 preload 内部调用也必须走这里，不能绕开白名单直连 ipcRenderer（N3-06）。
const invokeWhitelisted = (channel, ...args) => {
  if (!validInvokeChannels.includes(channel)) {
    return Promise.reject(new Error(`Invalid invoke channel: ${channel}`))
  }
  return ipcRenderer.invoke(channel, ...args)
}

contextBridge.exposeInMainWorld('electron', {
  // 向主进程发送消息（单向）
  send: (channel, ...args) => {
    if (validSendChannels.includes(channel)) {
      ipcRenderer.send(channel, ...args)
    }
  },

  // 接收主进程消息。返回 wrapper 供上层等值调用 off。
  on: (channel, callback) => {
    if (!validReceiveChannels.includes(channel) || typeof callback !== 'function') return null
    if (!listenerMap.has(channel)) listenerMap.set(channel, new Map())
    const m = listenerMap.get(channel)
    // 同一 callback 重复 on() 时先摘掉旧 wrapper：否则映射被覆盖后旧监听仍挂在
    // ipcRenderer 上，既重复触发又永远 off 不掉（典型的内存泄漏/重复回调来源）。
    const prev = m.get(callback)
    if (prev) ipcRenderer.removeListener(channel, prev)
    const wrapper = (event, ...args) => callback(...args)
    m.set(callback, wrapper)
    ipcRenderer.on(channel, wrapper)
    return wrapper
  },

  // 取消监听。只接受 on()/once() 返回的 wrapper（上层把返回值存下来当订阅句柄）。
  off: (channel, wrapper) => {
    if (!validReceiveChannels.includes(channel)) return
    // 两张表都要查：on 与 once 各自独立登记（V5-050）
    for (const table of [listenerMap, onceMap]) {
      const m = table.get(channel)
      if (!m) continue
      for (const [orig, w] of m) {
        if (w === wrapper) {
          ipcRenderer.removeListener(channel, w)
          m.delete(orig)
          if (m.size === 0) table.delete(channel)
          return
        }
      }
    }
  },

  // 一次性监听（仅白名单内通道启用）
  //
  // ⚠️ 必须与 on() 走同一套登记（审查 v4 · B01-13）：
  //   原实现直接 ipcRenderer.once(channel, 匿名 wrapper)，
  //   那个 wrapper **不进 listenerMap** → off() 根本找不到它 → 事件不触发时
  //   （通道永不来的场景）监听常驻渲染进程，且上层拿不到句柄、无法解绑。
  //
  // 现在：wrapper 登记进 onceMap（与 on 同构、互不覆盖），并返回句柄供上层 off；
  // 事件真的触发时，ipcRenderer.once 会自动摘掉监听，此时同步把登记也清掉，
  // 避免映射表里留下指向已死监听的条目。
  once: (channel, callback) => {
    if (!validReceiveChannels.includes(channel) || typeof callback !== 'function') return null
    // once 用独立的 onceMap：与 on 的登记互不覆盖（V5-050）。
    if (!onceMap.has(channel)) onceMap.set(channel, new Map())
    const m = onceMap.get(channel)
    // 同一 callback 重复 once() 时先摘掉旧 wrapper：
    // 否则 ipcRenderer.once 会累积两个监听 → 回调触发两次，
    // 且旧的 wrapper 已不在映射表里 → 永远 off 不掉（与 on() 的同一类问题）。
    const prev = m.get(callback)
    if (prev) {
      try { ipcRenderer.removeListener(channel, prev) } catch (_) { /* best-effort: 已结束 */ }
    }
    const wrapper = (event, ...args) => {
      // 先摘登记再回调：回调里可能再 off 同一个句柄
      try {
        ipcRenderer.removeListener(channel, wrapper)
        m.delete(callback)
        if (m.size === 0) onceMap.delete(channel)
      } catch (_) { /* best-effort: 已结束 */ }
      callback(...args)
    }
    m.set(callback, wrapper)
    ipcRenderer.once(channel, wrapper)
    return wrapper
  },

  // 请求-响应式 IPC（对应 ipcMain.handle）。白名单外的通道一律拒绝调用。
  invoke: invokeWhitelisted,

  // 取拖入文件的真实路径（Electron 32 起 File.path 已移除，必须走 webUtils）。
  // 失败返回空串，调用方按「取不到路径」处理。
  getPathForFile: (file) => {
    try {
      return webUtils.getPathForFile(file) || ''
    } catch (_) {
      return ''
    }
  },
})

// --- 主密钥预取（启动期握手优化）---
// 渲染层首次握手要用 get-master-key 取回 K_master，那是一次跨进程 IPC（实测 18~30ms）。
// 放在页面模块顶层 fire-and-forget 时，结果仍未必赶得上握手；这里提前到 document-start
// 发起（早于任何渲染层脚本），并把同一个 promise 暴露给页面复用。
// 不新增 IPC 通道（仍是已有的 get-master-key handle），不改 ipc-policy.json。
// 与 main/channels.js 的 CH.GET_MASTER_KEY 必须一致（preload 在 sandbox 里无法 require
// 本地模块，只能在这里保留一份字面量）。改通道名时两处要一起改，否则预取会静默失效。
const GET_MASTER_KEY_CHANNEL = 'get-master-key'
let masterKeyPromise = null
const preloadMasterKey = () => {
  if (!masterKeyPromise) {
    // 白名单外的窗口不发起。失败时收敛成 null 并清空缓存，允许后续重试；
    // 同时避免「没人 await 的 rejected promise」变成 unhandled rejection。
    masterKeyPromise = validInvokeChannels.includes(GET_MASTER_KEY_CHANNEL)
      ? invokeWhitelisted(GET_MASTER_KEY_CHANNEL).catch(() => { masterKeyPromise = null; return null })
      : Promise.resolve(null)
  }
  return masterKeyPromise
}
preloadMasterKey()
contextBridge.exposeInMainWorld('__MASTER_KEY__', { get: preloadMasterKey })
