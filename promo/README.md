# ClassNest 宣传片工程（HyperFrames）

**正式版为 09 Window Soft**。本机交付文件 [ClassNest.mp4](out/Official/ClassNest.mp4)，浏览器预览 [ClassNest.webm](out/Official/ClassNest.webm)。完整混音与校验说明见 [全片配音](docs/FILM-AUDIO.md)。

本目录是 ClassNest 宣传片的**制作工程源码**。仓库**只收录源码与文档**，不收录任何图片、视频、音频、字体等二进制素材（详见下方"素材不入库"）。

配乐与音效说明见 [全片音频](docs/FILM-AUDIO.md)，完整文档索引见 [文档目录](docs/README.md)。本机参考文件放在 `assets/audio/pace/` 与 `assets/audio/film/`，不随 Git 分发。

## 目录结构

```
promo/
├── README.md             本文件
├── index.html            主 composition（整片时间轴、各镜头挂载与时长）
├── compositions/         各镜头源码（*.html，含暂未挂载的 speed.html）
│   └── components/       复用组件
├── assets/               源码资源（gsap / 字体许可证）+ 素材占位目录
├── hyperframes.json      渲染配置
├── docs/                 分镜脚本、设计、素材与音频说明
└── package.json          脚本（hyperframes check / render 等）

历史版本镜头、早期截图脚本、小样片段等未入库，本地留档于 `其他东西/`。
```

## 时间轴（当前）

整片 **199.9 秒 / 1920×1080 / 60fps**，镜头顺序见 `index.html`：
启动(2.9s) → 首页(5.5s) → 丰富功能(12.5s) → 桌面工具(13s) → AI 助手(58.5s) → 全局搜索(33.5s) → 排表(23s) → 主题(14s) → 导出(25s) → 片尾(12s)。
（启动速度镜 `speed.html`、排表分屏镜 `arrange-split.html`、安全镜 `security.html` 源码保留但未挂载，供备份留档。）

## 素材不入库

宣传片依赖的二进制素材**全部不在本仓库**。原因：① 体积（图片/录屏合计上百 MB）；② 字体与音频的再分发授权需单独确认；③ 源码对开源读者的价值有限。

素材按引用路径清晰分层，clone 后需自行补齐到对应目录才能渲染。清单如下。

### 字体（`assets/fonts/`）
| 文件 | 用途 | 授权 |
|---|---|---|
| `NotoSansSC-{Regular,Medium,Bold,Black}.otf` | 全片中文字体（思源黑体，加粗 800 映射到 Bold） | SIL OFL 1.1（LICENSE 已附） |

### 音频（`assets/audio/`）
| 文件 | 用途 |
|---|---|
| `transition-soft.wav` | 转场 |
| `whoosh-fast.wav` | 穿梭/落位 |
| `sparkle.wav` | 数据卡点缀 |

### 界面截图与录屏（`assets/classnest/`）
- `logo.png`、`launch.mp4`、`launch-freeze.png`、`home.png`、`桌面挂件.png`
- `features/功能-01班级概览.png` ～ `功能-11班级活动.png`（功能镜 11 张）
- `exports/导出-{单表,多表,备份}录屏{,-2x}.mp4` + `导出-占位-*.jpg`（导出镜）
- `toolbox/工具箱-{面板,计时器,点名器,截屏,注释}.png`（桌面工具镜）
- `themes/主题-{彩色色块-日间,新毛玻璃-日间,毛玻璃-暖黄日间,夜间}.png`（主题镜）
- `search-demo.mp4`（全局搜索镜录屏）
- `arrange/排表-{座位,值日}-2x.mp4` + `arrange/排表-占位-{座位,值日}.jpg`（智能排表镜两段录屏与占位图）
- `ai/AI-{设置,随时帮助,多文件,权限}-2x.mp4` + `ai/AI-占位-{设置,帮助,多文件,权限}.jpg` + `ai/AI-MCP截图.png`（AI 助手镜五段素材）
- `cursor.png`（鼠标指针）

### 源码资源（已入库，非二进制素材）
`assets/vendor/gsap.min.js`（动画库，index.html 依赖）、`assets/fonts/LICENSE`（思源黑体 OFL 授权）。

完整的素材清单见 [素材清单](docs/ASSETS.md)，音频构成见 [全片音频](docs/FILM-AUDIO.md)。

## 输出目录约定

- `tmp/` —— 测试渲染、抽帧、单镜头草稿（**不入库**）。验证用的产物都放这里。
- `out/` —— 只有**成片**（**不入库**）。定稿的完整片放这里。

两个目录都已被 `.gitignore` 排除。

## 渲染

```bash
cd promo
# 需先按上文补齐素材到 assets/ 对应目录
npx hyperframes@0.10.45 check
# 分镜 / 测试渲染 → tmp/
npx hyperframes@0.10.45 render --start=0 --end=3 -o tmp/launch-draft.mp4
# 成片 → out/
npx hyperframes@0.10.45 render -o out/ClassNest-promo.mp4
```
