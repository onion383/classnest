# 全片音频

## 正式版 09 · Window Soft

正式版为试听室第 09 版「Window Soft」，对应全片 199.9 秒、1920×1080、60 fps，与当前 `index.html` 时间轴一致。本机交付文件位于 `out/Official/`：

- `ClassNest.mp4`：成片视频
- `ClassNest.webm`：浏览器预览
- `ClassNest-Mix.wav`：48 kHz 立体声混音

三份文件的字节数与 SHA-256 见 [正式版校验清单](official-09.json)，`out/Official/SHA256.txt` 亦留存校验记录。二进制文件仅保存在本机、不入库，备份时须包含 `out/Official/` 与 `assets/audio/`。

配乐使用 Flow，片尾使用 Landing，窗口交互使用 Window Soft 音效包。历史版本与早期试听记录独立保留，不在正式成片中启用；调整镜头或时间轴后须重新核对声音事件时点。

## 配乐与音效构成

- **配乐**：以 Flow 为主线，按章节起点分段铺陈；片尾接 Landing。历史配乐基准与续写素材（Pace、Single、Reprise、FindPlan、DeskAI、Finale 等）仍存于 `assets/audio/`，供后续改版取用。
- **界面音效**：文字输入取 `Key.wav`；鼠标单击取 `click_003.ogg`；弹窗、关闭、完成分别取 `drop_002.ogg`、`close_001.ogg`、`confirmation_001.ogg`；标题移动与落位取 `whoosh-fast.wav` 及扫动音效。窗口交互使用 `window-kit.wav`（附 `.json`、`.cues.json`）。转场与点缀另用 `transition-soft.wav`、`sparkle.wav`。
- **授权**：`click_001`、`click_003`、`close_001`、`confirmation_001`、`drop_002` 五个 OGG 取自 Kenney Interface Sounds（CC0，可商用）；其余音效含合成事件与自录素材。CC0 说明仅适用于上述五个文件。

## 混音与重建

混音脚本位于 `audio/`，其中 `audio/build.ps1` 为早期 Reprise 试验流程，不用于重建现行定稿；现行定稿以 `out/Official/` 的既有交付为准。如后续改动镜头导致时间轴变化，须按新时点重新编排配乐剪辑与音效事件，并重新核对跨接点、双击无重影、低频不盖旋律及接缝无突跳，确认后再更新正式版与校验清单。

现行镜头顺序与起止秒见 [分镜脚本](STORYBOARD.md)；早期 A–G 试听、Pace 续写记录及旧版混音说明已移至 `其他东西/旧文档/`，仅供追溯。
