// 搜索结果行的「逐条错开浮入」需要每次搜索都从头播一遍。
//
// 历史做法是把搜索词掺进 v-for 的 :key，让整批行重挂载来触发 CSS 动画；
// V4-B08-05 判过这个做法：每击键全量重建 DOM（性能 + 滚动位置丢失），
// 现在 SearchDialog / SettingsView 的 :key 都只用稳定 id。
//
// 稳定 key 下 DOM 会被复用，CSS 动画不会自动重播。这里用 Web Animations API
// 把已有的 CSSAnimation 的 currentTime 拨回 0 —— 不碰 DOM、不重建节点，
// animation-delay 仍然生效（错开节奏保留）。
//
// 注意 scoped <style> 会把 @keyframes 名字编译成 `${name}-${hash}`（实测
// settingsSearchRowIn → settingsSearchRowIn-cb4cfc49），运行时 animationName 带后缀，
// 所以既要吃精确名（非 scoped / 全局样式），也要吃 `${name}-` 前缀（scoped 编译）。
function matches(name, target) {
  return name === target || (typeof name === 'string' && name.startsWith(target + '-'))
}

export function replayCssAnimations(root, animationName) {
  if (!root || typeof root.getAnimations !== 'function' || !animationName) return 0
  let count = 0
  for (const anim of root.getAnimations({ subtree: true })) {
    if (!matches(anim.animationName, animationName)) continue
    anim.currentTime = 0
    count++
  }
  return count
}
