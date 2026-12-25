# 素材清单

本工程仅将源码与文档纳入版本库；图片、视频、音频、字体等二进制素材由 `.gitignore` 排除，不随仓库分发。克隆后须按下列路径自行补齐素材方可渲染。字体与音频的再分发授权需单独确认，公开使用前应核实素材中姓名、通知与账号信息均为虚构或已获授权。

素材集中存放于 `assets/`，按镜头分目录组织，路径相对 `promo/` 计。

## 界面截图与录屏（`assets/classnest/`）

| 目录 / 文件 | 用途 |
| --- | --- |
| `logo.png`、`launch.mp4`、`launch-freeze.png` | 片头字标、双击穿过字标录屏及定格兜底帧 |
| `home.png`、`seats.png` | 班级首页整屏截图、座位表截图（首页镜） |
| `桌面挂件.png` | 桌面小挂件竖版截图（桌面工具镜） |
| `cursor.png` | 鼠标指针 |
| `features/功能-01班级概览.png` ～ `功能-11班级活动.png` | 功能镜 11 张截图，与滚轮标签一一对应 |
| `toolbox/工具箱-{面板,计时器,点名器,截屏,注释}.png` | 悬浮工具箱及四个工具截图（桌面工具镜） |
| `ai/AI-{设置,随时帮助,多文件,权限}-2x.mp4` | AI 助手镜四段 2 倍速录屏 |
| `ai/AI-占位-{设置,帮助,多文件,权限}.jpg` | 上述录屏首帧占位图 |
| `ai/AI-MCP截图.png` | MCP 服务管理界面截图 |
| `search-demo.mp4` | 全局搜索镜录屏 |
| `arrange/排表-{值日,座位}-2x.mp4` | 排表镜值日录屏、座位录屏 |
| `arrange/排表-截屏-{座位,分组}.png` | 排表镜座位、智能分组截屏 |
| `arrange/排表-占位-{值日,座位}.jpg` | 录屏首帧占位图 |
| `themes/主题-{彩色色块-日间,新毛玻璃-日间,毛玻璃-暖黄日间,夜间}.png` | 主题镜四张主题截图 |
| `exports/导出-{单表,多表,备份}录屏{,-2x}.mp4` | 导出镜三段录屏（原速与 2 倍速） |
| `exports/导出-占位-{单表,多表,备份}.jpg` | 三段录屏首帧占位图 |
| `exports/导出-安全等级.png` | 安全等级截图，供未挂载的安全镜备份使用 |

## 音频（`assets/audio/`）

| 目录 / 文件 | 用途 |
| --- | --- |
| `pace/Pace.wav`、`PaceMix.wav` | 20.9 秒配乐基准与含操作声的混音 |
| `film/Reprise.wav`、`Single.wav`、`Finale.wav`、`FindPlan.wav`、`DeskAI.wav`、`FlowLanding.wav` | 历次配乐与续写素材 |
| `film/window-kit.wav` | 窗口交互音效包（附 `.json`、`.cues.json`） |
| `film/{Key.wav,click_001.ogg,click_003.ogg,close_001.ogg,confirmation_001.ogg,drop_002.ogg}` | 输入、点击、弹窗等界面音效 |
| `transition-soft.wav`、`whoosh-fast.wav`、`sparkle.wav` | 转场、掠过与点缀音效 |

正式版所用配乐、音效与混音构成见 [全片音频](FILM-AUDIO.md)；历史试听与配乐续写记录已移至 `其他东西/旧文档/`。

## 字体与源码资源（已入库）

`assets/fonts/NotoSansSC-{Regular,Medium,Bold,Black}.otf` 为全片中文字体，采用 SIL OFL 1.1 授权，授权文本见同目录 `LICENSE`；`assets/vendor/gsap.min.js` 为动画库，`index.html` 直接依赖。二者属源码资源，随仓库分发。
