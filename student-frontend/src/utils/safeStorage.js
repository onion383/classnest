// localStorage 的安全读写入口（v11 · K 类）
//
// 隐私模式 / 禁用第三方存储 / 配额耗尽时，localStorage 的读写会直接抛 SecurityError，
// 裸读会让整条链路断掉（媒体凭据拼不出来 → 图片全 401；数值设置读不到 → 界面卡默认）。
// 这里统一吞掉存储层异常，调用方只拿到「没读到」的语义；写入失败同理不阻断业务流程。

export function readStorage(key, fallback = '') {
  try {
    const v = localStorage.getItem(key)
    return v === null ? fallback : v
  } catch (_) {
    return fallback
  }
}

export function writeStorage(key, value) {
  try { localStorage.setItem(key, value); return true } catch (_) { return false }
}

export function removeStorage(key) {
  try { localStorage.removeItem(key); return true } catch (_) { return false }
}
