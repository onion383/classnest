# 工程与复现

## 环境与依赖

渲染引擎为 HyperFrames 0.10.45，依赖声明见 `package.json`，渲染配置见 `hyperframes.json`（blocks 指向 `compositions/`，components 指向 `compositions/components/`，assets 指向 `assets/`）。依赖锁定在 `package-lock.json`，`node_modules` 留在 `promo/` 根目录。本机渲染需注入 FFmpeg 与 FFprobe 路径：

```bash
export HYPERFRAMES_FFMPEG_PATH=/d/code/Webapp/classnest/promo/node_modules/@ffmpeg-installer/win32-x64/ffmpeg.exe
export HYPERFRAMES_FFPROBE_PATH=/d/software/EVCapture/ffprobe.exe
```

上述路径为当前开发机配置，换机时按实际安装位置替换。所有命令在 `promo/` 目录下执行。

## 常用命令

```bash
# 工程校验（布局、重叠、时间轴等）
npx hyperframes check

# 实时播放预览（免渲染，按时间轴直接播放整片）
npx hyperframes play --no-open --port 3003

# 分段或全片渲染；--fps、--quality 可按需指定
npx hyperframes render --start=0 --end=3 --fps=20 --quality=draft -o tmp/launch-draft.mp4
npx hyperframes render --fps=60 --quality=delivery -o out/ClassNest-promo.mp4
```

修改镜头后无需重新渲染即可查看效果：运行 `hyperframes play` 后在浏览器刷新页面即载入最新源码。渲染质量档位包括 `draft`、`looks`、`delivery`；多线程由 `--workers` 控制，默认自动。

## 时间轴实现

`index.html` 是整片时间轴的唯一来源，其 `#root` 的 `data-duration="199.9"`、各子 composition 的 `data-start` 与 `data-duration`、全局进度条以及镜头过渡均集中于此：

- **全局进度条**：`#main-progressBar` 挂在主时间轴 `window.__timelines["main"]` 上，0 至 199.9 秒宽度线性增长至 1920px；不与单个镜头耦合。
- **镜头过渡**：主时间轴遍历 `CUTS` 数组，在每镜结束前 `FADE = 0.32` 秒对容器施加 `opacity: 1→0`（`power2.in`）；`#root` 底色设为与各镜同款渐变，保证淡出时背景连续。片尾不淡出。
- **镜头动画**：各 composition 以 `gsap.timeline({ paused: true })` 注册到 `window.__timelines`，由 HyperFrames 按全局时间驱动。

因此调整总时长需同步修改 `#root` 的 `data-duration`、进度条动画时长以及 `CUTS` 中受影响的切点；调整镜头顺序则改动子 composition 的 `data-start` 与 `CUTS` 顺序。文字与样式约定见 [视觉规范](DESIGN.md)，各镜时点见 [分镜脚本](STORYBOARD.md)。

## 目录约定

| 目录 | 用途 | 入库 |
| --- | --- | --- |
| `index.html`、`compositions/` | 主 composition 与各镜头源码 | 是 |
| `docs/`、`assets/README.md`、`README.md` | 工程文档与素材说明 | 是 |
| `assets/vendor/`、`assets/fonts/LICENSE` | 动画库与字体授权等源码资源 | 是 |
| `assets/classnest/`、`assets/audio/`、字体文件 | 二进制素材 | 否 |
| `tmp/` | 测试渲染、抽帧、单镜草稿 | 否 |
| `out/` | 成片交付 | 否 |
| `其他东西/` | 历史脚本、早期小样与过时的旧文档留档 | 否 |

正式版交付文件保存在 `out/Official/`，校验值见 [正式版校验清单](official-09.json)。
