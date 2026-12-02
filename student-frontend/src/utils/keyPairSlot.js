// 握手临时密钥对的「槽位」：预生成一把给首个握手，取用时同步在后台补下一把。
//
// 为什么单独成模块：这段必须能被**真跑**（审查 v11 · I-04）。原来的守卫是在
// secureChannel.js 源码上正则匹配 `keyPairSlot = startKeyPair()`，于是
// 「补钥没写回槽位」「两次握手共用同一把密钥」只要写法不变就照绿 —— 而前向保密
// 靠的正是「每次握手各一把」。抽出来后用真 webcrypto 在 Node 里跑一遍即可判定。
//
// generate：真正生成密钥对的函数（浏览器与 Node 都是 subtle.generateKey）。
// 返回：
//   prewarm() 幂等预热：已有槽位直接返回那个 promise，不白算一把
//   take()    取走当前那把，并立刻补下一把放回槽位
//   peek()    当前槽位（诊断/单测用；正常业务代码不该读它）
export function createKeyPairSlot(generate) {
  let slot = null

  // 生成并挂上失败清理：失败时清空槽位，别让下一次复用一个已 reject 的 promise。
  // 清空前按引用比对 —— 只清自己那一把，避免把别人在途补的那把清掉。
  function start() {
    let p
    try {
      p = Promise.resolve(generate())
    } catch (err) {
      p = Promise.reject(err)
    }
    p.catch(() => { if (slot === p) slot = null })
    return p
  }

  return {
    prewarm() {
      if (slot) return slot
      slot = start()
      return slot
    },
    take() {
      const p = slot || start()
      // 补的这把必须写回槽位：只发起不赋值的话，第二次握手（换号 / 重连）
      // 又会退回现生成（打包版实测 22~37ms），还白算一把没人用的密钥。
      slot = start()
      return p
    },
    peek() {
      return slot
    },
  }
}
