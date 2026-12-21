# 班集宣传片镜头参考清单（HyperFrames × video-shotcraft 卡片）

- 卡片来源：`promo/video-shotcraft`（commit `16e66b0`，Apache-2.0）的 `references/shots/`，共 124 张、10 类。
- 用法：**只借动效思路 / 节奏参数 / 能量编排**，全部用 HyperFrames 的 HTML + CSS + GSAP 重写；不搬其中的 Remotion/TSX 参考实现、Ink Press 模板、workbench 与剪映导出。
- 视觉基线：蓝紫 `#265FEE → #7357F6`、正文 `#102644`、玻璃暖白底（已由 9 秒小样 `promo/output/ClassNest-HyperFrames-sample.mp4` 验证）。卡片里的暗场霓虹/纸墨色都需换成这套。
- 能量曲线：低开（开场、读数字）→ 中（首页、座位）→ 一次小高点（优化段）→ 收束（结尾卡）。每段只留一个主运动，避免"吵"。

时间轴按 **33.4 秒主方案**（0–5.5 开场 / 5.5–10 成绩 / 10–15.5 首页 / 15.5–20.9 座位 / 20.9–27.9 优化 / 27.9–33.4 结尾，对应已归档的 33.4s 试剪结构）；括号里是若最终守 22 秒版的对应区间。

---

## ① 品牌开场　0–5.5s（22s 版：0–4s）

| 项 | 内容 |
|---|---|
| 推荐主卡 | **`opening/brand-ink-open`** — 十字准星描画 → 字标逐字压印 → 打字机副标 → 完整 hold 1 秒（约 2.8s，低能量） |
| 备选 | `opening/letterspace-materialize`（字标描画"结晶"，3–4s，静谧）；`opening/orbit-ring-title-open`（椭圆环上 8 张卡公转 + 标题，5s，适合开场后半"产品有一整套"的预告） |
| 为什么 | 开场能量必须低起步；`brand-ink-open` 的"先立名号、停足一秒、再交给产品"正好服务 5.5s 的主题开场。9 秒小样目前是简化版（logo 块弹入 + 字标 + 标语），可按此卡升级为准星描画/逐字压印/打字机。 |
| 落成 HyperFrames | 描线用 SVG `stroke-dashoffset` 或拆成多段 `scaleX/width` 动画（先验证 GSAP 属性在 HyperFrames 的 seek 支持）；字标压印用 `scale + opacity + y`，副标可做逐字符 `opacity`；hold ≥ 30f（1s）。整体蓝紫光晕 + 玻璃 logo 块。 |
| 声音 | 开场落定一处 transition-soft；转入产品段一处 whoosh-fast；避免重鼓。 |

## ② 启动成绩　5.5–10s（22s 版：4–7.75s）

| 项 | 内容 |
|---|---|
| 推荐主卡 | **`data/gauge-readout-moves` B 式 `tape-scroll-fixed-pointer`**（针不动、刻度带滚过 + 冲刺刹车，中高能量）→ 改造成三条成绩读数：`1 s`、`0.5 s`、`370 ms` 依次滚动落定 |
| 配合 | **`typography/blur-slide`** 做标题「启动有多快？」（y + blur + opacity 同一条 ease-out）；第三张卡用蓝色强调（对应 370 ms 热启动） |
| 备选 | `ui-entrance/value-stagger-gradient`（16 根柱参数梯度，偏抽象）；`typography/type-rhythm-sync` B（随鼓点填色，需等原创配乐定稿后钉拍）；`typography/paper-title-card`（1.7–1.8s 呼吸字卡，33s 版可在成绩前插一张） |
| 为什么 | 三张成绩卡是全片唯一的"数字主角"，用指针/滚带的机械仪式感比飞入卡片更克制，也不与后面的页面巡游抢戏。 |
| 落成 HyperFrames | 滚带 = 等宽数字行做 `y` 位移 + 窗口裁剪；三组错峰约 0.15–0.25s；底部必须保留「开发机实测最快成绩…设备差异」说明（≥28px，HyperFrames check 会查字号/停留时长）。 |
| 注意 | 1 s / 0.5 s / 370 ms 的口径与机器配置仍需你确认；不要改数字。 |

## ③ 班级首页　10–15.5s（22s 版：7.75–12.44s）

| 项 | 内容 |
|---|---|
| 推荐主卡 | **`camera/cursor-flyover`** — 整页俯瞰 → 相机依次飞到功能区特写，SVG 光标先走一步、点击留涟漪并触发界面响应，最后拉回俯瞰（原 8s，压成 3 站约 5s） |
| 备选 | `opening/spotlight-hero-card`（单卡聚光 + 弹起悬浮，质感最高但慢，压到 3s 只保留 spotlight + lift）；`effects/scanline-annotate-focus`（扫描线逐块框注，适合"首页里有什么"）；`camera/graze-face-tour`（大倾角贴面，需改亮场，不优先） |
| 为什么 | 首页是班集的核心卖点（课程/值日/请假一屏看清）；`cursor-flyover` 的"光标当导游"天然对应「打开首页，一目了然」。9 秒小样只做了静态 2.5D 倾斜卡，升级成 3 站巡游即可撑满 5.5s。 |
| 落成 HyperFrames | 截图作世界画布（1600×1001 或补 2x 截图），写 `CAMS` 表做 `translate + scale` 相机；光标固定屏幕空间 40px；点击用 `scale(0.84→1)` + 涟漪（scale + opacity）；悬浮玻璃标签沿用 9 秒小样。左栏标题用 `blur-slide`。 |
| 注意 | 首页截图里含人名/班级数据，只可内部小样；公开前换独立测试数据或脱敏。 |

## ④ 座位管理　15.5–20.9s（22s 版：12.44–15.25s）

| 项 | 内容 |
|---|---|
| 推荐主卡 | **`effects/scanline-assemble-flyin`**（蓝图网格 + 匀速扫描线，扫到哪个槽位组件就飞入贴合，约 5.2s，中高）→ 改成"蓝紫扫描线自上而下，座位格/行逐个落位" |
| 备选 | `ui-entrance/wall-reveal-moves` A 式 bento 逐格点亮（更克制、性能友好）；`ui-entrance/row-embed`（行列逐条嵌入，2s，可做开头几行）；`camera/overhead-camera-moves` A 俯仰抬正；`ui-entrance/draw-svg-trace` 圈注单个座位/讲台 |
| 为什么 | 旧 33.4s 参考版在座位表段有约 5.4s 近乎静止，是本片最空的一段；扫描装配/逐格点亮能把 960×470 的座位图变成有节奏的主运动，再加一次光标点选/交换座位作操作拍点。 |
| 落成 HyperFrames | 用整张 `assets/seats.png` 或预切行列小图；扫描线 = 1px 高渐变条做 `y`，虚线槽位用 border-dashed 静态底；每格落位 `scale 1.06→1 + opacity`；底部保留「组件演示 · 虚构数据」。 |
| 注意 | 座位格数多，别每格单独 DOM + 阴影；控制在 60fps/30fps 都能稳跑。 |

## ⑤ 启动与加载优化示意　20.9–27.9s（22s 版：15.25–22s）

| 项 | 内容 |
|---|---|
| 推荐主卡 | **`data/timeline-travel`**（横向刻度轴 + 卡片依次弹立 + 末刻度急停，4–5s，中高）→ 改成 5 节点启动流程：创建窗口 → 启动后端 → 后端就绪 → 请求首屏数据 → 首页呈现；随后接 **`ui-entrance/wall-reveal-moves` A** 三张机制卡（按需加载 / 空闲预取 / 悬停预取）逐格点亮 |
| 备选 | `ui-entrance/bezier-source-converge-merge`（"后台预热与路由注册"收束到首页）、`effects/scanline-annotate-focus`（节点逐框标注）、`ui-entrance/list-reveal`（低能量稳定节拍版） |
| 为什么 | 5 节点流程天然是"横向时间轴"；三张机制卡信息密度高，用逐格点亮不会再加噪声，正好对上"热闹段热闹、其余低节奏"。 |
| 落成 HyperFrames | 流程线用 `width` 从 0→100% 匀速；节点 `scale + opacity` 回弹落定（back.out）；三卡 `y + opacity` 错峰 0.12–0.18s；示意图必须注明"示意"，不能写实测句。 |
| 注意 | 20.93s 是全片重拍位，开场可用一次 `rhythm/beat-cut-moves` 的三连闪/推进（选 1 拍即可，别全程闪）。 |

## ⑥ 结尾卡　27.9–33.4s（22s 版无此段）

| 项 | 内容 |
|---|---|
| 推荐主卡 | **`outro/logo-shrink-wordmark-lockup`**（满屏图形能量收束 → 图标让位 → 字标逐字落定 → 标语收尾，4.4s，中）→ 蓝紫版：光晕/圆环收束进玻璃 logo 块，`班集 ClassNest` + 「让班级管理，简单一点。」+ GitHub URL 胶囊 |
| 备选 | `outro/ui-to-brand-morph`（UI→品牌变形，4.3–5.6s，适合表达"你每天用的 UI 就是这个品牌"）；`transition/white-flash-logo-simplify-cut` 可压缩成 0.4–0.6s 白闪转场接结尾；`outro/outro-group-photo-launch`（元素合影，需大量素材，偏满，不优先） |
| 为什么 | 33.4s 比 22s 多出的正是一段完整的品牌落款；9 秒小样已做了简化结尾卡，升级成"收束→落位"更有收尾仪式感。 |
| 落成 HyperFrames | 环/光晕用 `scale + opacity`；logo 块 `scale(0.55→1) back.out`；字标 `y + opacity`；标语/URL 依次进场；末尾 hold ≥1.2s，最好让「班集 / ClassNest / 标语」各停 ≥2s 以满足 HyperFrames 的 line_unread 检查（33.4s 结尾约 5s 足够）。 |

---

## 贯穿全片的字卡 / 转场 / 节奏

- **字卡**：`typography/paper-title-card`（1.7–1.8s 低能量呼吸位，最多插 1–2 张）；标题默认 `typography/blur-slide`；强调词点睛可用 `typography/marker-underline-title`（1–1.5s）。
- **转场**：接缝优先用 `transition/shot-transitions`（推进流白 / whip-pan / mask-wipe）；想用一个"招牌转场"可选 `transition/line-carry-transition`（进度条延伸成卡框，但 6.3s 太长，压到 1.2–1.5s）；9 秒小样的闪白保留 6–10f 即可；不要堆 `wipe-transitions` / `page-turn-transitions`。
- **重拍/节奏**：`rhythm/beat-cut-moves` 只在 20.9s 这种副歌位用一次；`typography/type-rhythm-sync` B（卡拉 OK 填色）等原创配乐重拍定型后再考虑；`rhythm/quad-split-parallel-scenes`、`trailer-grammar-moves` 全程密度太高，不用。
- **和音乐的分工**：先把配乐定稿（建议基于 G v2 的全程基础律动 + 15.5 / 20.9 / 28.3 三个抬升点），再用 `npx hyperframes beats` / `audio` 抓重拍，把上面各段的落定帧钉到拍点上；画面本身不要再自己造一个高频节奏，避免"吵"。

## 不建议直接用的卡（与班集调性冲突或太重）

- 暗场霓虹系：`neon-frame-forerun`、`neon-frame-orbit-drop`、`glow-flyline-moves`、`spotlight-sweep-moves`、`steep-tilt-glide`（要改亮场才能用，工作量大）。
- 高噪/故障/夸张系：`glitch-cycle`、`tear-streak-transitions`、`fracture`、`magician-card-flourish`、`outro-group-photo-launch`。
- 依赖大量暗色卡片/真实多页素材：`deck-deal-flyin`、`research-card-stack-scroll`、`carousel-3d`。
- Remotion 专属：模板工程、workbench、剪映导出、所有 `demos/*.tsx` 参考实现都不搬。

## 排期建议（如果时间有限）

1. **P0（先做）**：`brand-ink-open`（开场升级）、`cursor-flyover`（首页三站）、`scanline-assemble-flyin`/`wall-reveal-moves`（座位段补运动 + 点选交互）、`timeline-travel` + `wall-reveal-moves`（优化段）、`logo-shrink-wordmark-lockup`（结尾卡升级）。
2. **P1**：`gauge-readout-moves`（成绩滚带）、`line-carry-transition` 或白闪转场、`paper-title-card`/`blur-slide` 字卡。
3. **P2**：光扫/描线/字重脉冲等点缀。

## 9 秒小样已覆盖 vs 待补

| 33.4s 段落 | 9 秒小样状态 | 下一步 |
|---|---|---|
| 品牌开场 | ✅ 简化版（logo 块 + 字标 + 标语） | 按 `brand-ink-open` 升级描画/压印，补足 hold |
| 启动成绩 | ❌ 未做 | 新建 `gauge-readout-moves` B 式三读数卡 + 说明 |
| 班级首页 | ⚠️ 静态 2.5D 卡 + 悬浮标签 | 升级为 `cursor-flyover` 三站巡游（课程/值日/请假） |
| 座位管理 | ⚠️ 倾斜卡 + 虚构数据标注 | 加 `scanline-assemble-flyin`/逐格点亮 + 点选/交换 |
| 优化示意 | ❌ 未做 | 新建 `timeline-travel` 五节点 + 三张机制卡 |
| 结尾卡 | ⚠️ 简化版（logo + 标语 + URL） | 升级 `logo-shrink-wordmark-lockup`，留足 hold |
| 声音 | ✅ 自合成 4 个 SFX（WAV） | 等原创 33.4s 配乐定稿后按重拍钉帧 |
