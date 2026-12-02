// =========================================================================
// etag-check.cjs —— etag-revalidate-probe 的唯一判据
//
// 为什么单独成文件：探针必须在 Electron 里真跑，但判据本身是纯函数。
// 抽出来后可以用假数据真跑（含「旧版恒真写法必红」的变异反证），
// 不再靠读探针源码的正则证明「有断言」。
// =========================================================================

function validTimes(times, len) {
  return Array.isArray(times)
    && times.length === len
    && times.every((t) => typeof t === 'number' && Number.isFinite(t) && t >= 0)
}

function evaluate({ a, b, hitsAfterA, hits, fatal }) {
  const checks = [
    {
      name: '主流程未抛异常',
      ok: !fatal,
      extra: fatal ? (fatal.message || String(fatal)) : '',
    },
    {
      name: '段 A 两次加载都成功显示',
      // 旧写法 times[1] >= 0 会被字符串/多填一项蒙混过关；这里只认两个合法数字。
      ok: validTimes(a && a.times, 2),
      extra: a && a.times ? `times=${a.times.join(',')}` : '',
    },
    {
      name: '段 A 只发了 1 次请求（内存缓存直接命中，ETag 未参与）',
      ok: Array.isArray(hitsAfterA) && hitsAfterA.length === 1,
      extra: `实际 ${hitsAfterA && hitsAfterA.length} 次`,
    },
    {
      name: '段 B 发了请求（内存缓存已失效）',
      ok: Array.isArray(hits) && hits.length >= 1,
      extra: `实际 ${hits && hits.length} 次`,
    },
    {
      name: '段 B 带上了 If-None-Match',
      ok: !!(hits && hits[0] && hits[0].ifNoneMatch),
      extra: hits && hits[0] ? hits[0].ifNoneMatch : '',
    },
    {
      name: '段 B 命中 ETag → 服务端回 304',
      ok: !!(hits && hits[0] && hits[0].matched),
      extra: '',
    },
    {
      name: '段 B 图片仍正常显示（304 后浏览器用磁盘副本）',
      ok: !!(b && validTimes(b.times, 1) && b.times[0] >= 0),
      extra: b && b.times ? `${b.times[0]}ms` : '',
    },
  ]
  const pass = checks.filter((c) => c.ok).length
  const total = checks.length
  return { checks, pass, total, allPass: pass === total }
}

module.exports = { evaluate, validTimes }
