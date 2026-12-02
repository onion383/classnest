import { watch } from 'vue'

// 懒挂载弹窗的「首次打开即初始化」。
//
// 父组件用 `v-if="xxxMounted"` 懒挂载，而那个标记是在 visible 变 true 的同一个 flush 里
// 置真的 —— 首次挂载时 props.visible 已经是 true，没有 false→true 的变化，不带 immediate
// 的 watch 一次都不会跑，本地副本停在空数组。真实故障（2026-11-11）：重启后第一次打开
// 「值日设置」，星期一个都没勾、劳动项目全空，关掉再开一次就正常。
//
// 抽成 composable 是为了能**真跑**（审查 v11 · H-08）：原本的判据只是正则匹配 .vue 里的
// `{ immediate: true }`，immediate 被删掉但 watch 写法没变时照样绿；而这条 immediate 一旦
// 丢了，用户看到的就是一整页空设置。Vue 的 watch 不依赖 DOM，在 Node 里可以直接执行。
//
// source：要盯的值（通常 () => props.visible）
// hydrate：visible 为真时执行的初始化（每次打开都重跑，保证与父级最新数据一致）
export function watchVisibleHydrate(source, hydrate) {
  return watch(source, (visible) => { if (visible) hydrate() }, { immediate: true })
}
