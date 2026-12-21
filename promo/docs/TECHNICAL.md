# 复现

Windows x64，在 promo 目录执行 npm ci。**所有脚本一律从 promo 根目录运行**（路径按运行目录解析）。依赖锁定在 package-lock.json，node_modules 留在 promo 根目录。使用 Windows 微软雅黑、Node Canvas 逐帧绘制，独立 FFmpeg 编码 H.264 / AAC。无需改动应用构建。

目录：`scripts/` 生成脚本、`output/` 产物、`assets/` 输入素材、`docs/` 文档。

## 镜头化渲染（当前主链路）
- **出完整片**：`node scripts/index.cjs`（先 `node scripts/score.cjs` 生成配乐）→ 读 `scripts/shots/timeline.cjs` 的全部镜头，产出 `output/ClassNest.mp4` + poster.jpg + preview.webm。
- **单独出一个镜头**：`node scripts/shots/01-speed.cjs`（00–04 任选）→ 只渲染该段，产出 `output/shots/01-speed.mp4`（无配乐）。画面按绝对时间绘制，逐帧与全片同区间一致。
- **改统一风格**：只改 `scripts/lib/common.cjs`（配色 T、字体、缓动 ease/cubic/back、页眉 header、进度条 progress）——所有镜头共用。
- **改时间轴**：只改 `scripts/shots/timeline.cjs` 的 TOTAL 与 segments 区间。
- 每个镜头脚本导出 `{id, section, draw(g,t,assets,total)}`，t 为绝对时间；`renderer.cjs` 负责按 t 分派镜头并编码，根脚本与单镜头走同一引擎。
- 拆分前的单体脚本 `render.cjs` / `music-cut.cjs` 已移至 `其他东西/` 归档；出片以 `index.cjs` 为准。

## 核对依据
- ../../doc/development/topics/performance.md 第 1 节及 ../../electron/main/main.js。启动图省略协议、握手等节点。
- ../../student-frontend/src/router/index.js 的 SeatView 动态导入，App.vue 的 prefetchRoutes。
- Sidebar.vue 的 onNavOver 调用 utils/routePrefetch.js。80 ms 是防抖延迟，不能代表加载耗时。缓存命中时可能没有新请求。

正式录制前在隔离配置中，用开发工具记录第一次停留和再次访问的模块请求，不在性能计时中开启调试工具。另用发行构建录制实际画面。
## 第二版
在 promo 目录运行 node scripts/v2.cjs 即可使用 assets/seats.png 合成 output/ClassNest-V2.mp4。保留第一版。重新拍摄组件时依次运行 node scripts/grid.mjs 和 node ../node_modules/electron/cli.js scripts/capture.cjs。使用项目 GridView、样式与独立演示数据，不接入业务数据库。

0–3 秒交错滑动首页与座位表，3–8 秒依次呈现三种最快成绩，8–13 秒跟随启动节点，13–16 秒首页卡片分层，16–19.5 秒悬停示意，最后展示独立渲染的座位组件。悬停光标和路径均为后期，未实测页面打开耗时。音轨由 v2.cjs 合成，每半秒一拍。
