# 复杂链路与体系专题：搜索、相册扫描、窗口体系、批量导入

<!-- doc-tree:start -->
## 本篇涉及的文件

只展示本篇会讲到的代码文件；逐文件职责见 [backend/services.md](../backend/services.md)、[main-process/modules.md](../main-process/modules.md) 与 [frontend/components/](../frontend/components/README.md)。

```text
classnest/
├── electron/
│   ├── preload.js  # 渲染层唯一出口：只暴露受限的 IPC 接口，不开放 ipcRenderer 本体
│   └── main/
│       ├── main.js  # 主窗口 / 设置窗口 / 迁移窗口的创建与首帧显示
│       ├── main.widget.js  # 工具箱浮窗与桌面挂件：生命周期、拖动、穿透、置底
│       ├── main.desktop-layer.js  # Windows 桌面层：顶层窗口 + z 序插到 Progman 之上
│       ├── main.ipc-auth.js  # 窗口角色登记与通道授权（表外即拒绝）
│       ├── main.web-prefs.js  # webPreferences 的唯一构造入口
│       ├── widget-relay.js  # 主应用 → 两个浮窗的单点扇出
│       └── main.tray.js  # 托盘图标与菜单
├── student-backend/
│   ├── albumExif.js  # 拍摄时间读取（EXIF 优先，文件时间兜底）
│   ├── albumOps.js  # 相册的文件层操作：移动、复制、删除
│   ├── albumScan.js  # 扫描引擎：两阶段、断点、增量与补图（主进程与子进程共用）
│   ├── albumThumbs.js  # 缩略图缓存：按库分目录、内存索引与 LRU
│   ├── scanWorker.js  # 主进程侧的扫描子进程管理：派活、报活、空闲退出、崩溃重建
│   ├── worker.scan.js  # 扫描子进程入口：独立的 libuv 线程池与 V8 堆
│   ├── routes/
│   │   ├── album.js  # 相册接口与预览配额闸
│   │   ├── search.js  # GET /api/search 的 HTTP 形状
│   │   └── scores.js  # 带指纹幂等的成绩导入（其余导入接口同构）
│   └── services/
│       ├── searchQuery.js  # 搜索数据源、排序、分页与派生分组
│       ├── searchLimits.js  # 分页与防失控阈值的唯一来源
│       ├── importBatch.js  # 导入指纹与批次幂等
│       ├── provisionalStudents.js  # 导入认人的单源
│       ├── thumbPurge.js  # 全量清理缩略图文件（不动索引）
│       └── thumbSweep.js  # 按库对账，只删没有索引引用的缩略图
└── student-frontend/
    └── src/
        ├── components/
        │   ├── base/SearchDialog.vue  # 标题栏搜索：本地结果 + 远程结果合并
        │   └── import-export/ImportExcel.vue  # 通用导入：解析、预览、同名选人
        ├── config/searchData.js  # 本地可搜对象与远程接口声明
        ├── utils/importSheet.js  # 表头识别与行映射（纯函数）
        ├── views/AlbumView.vue  # 相册页：扫描入口与网格
        └── subwindows/
            ├── widget/main.js  # 工具箱浮窗入口
            └── desktop-widget/main.js  # 桌面挂件入口
```
<!-- doc-tree:end -->

---

## 专题总览

- **定位**：把四条「跨段、带后台作业或跨进程」的链路放在一起讲——全局搜索、相册扫描与缩略图、窗口体系、批量导入——重点在状态放在哪、中断后怎么续、失败怎么报。
- **边界**：单文件职责不在这里重复，见 [backend/services.md](../backend/services.md)、[main-process/modules.md](../main-process/modules.md) 与 [frontend/components/](../frontend/components/README.md)；导出包与数据目录见 [file-structures.md](./file-structures.md)，撤销与事务语义见 [data-structures-and-algorithms.md](./data-structures-and-algorithms.md)。
- **共同判据一**：状态外置。扫描进度存库表、窗口布局存文件、导入指纹存批次表——进程重启或崩溃后仍能判断「做到哪一步」，内存里的计数只当缓存。
- **共同判据二**：失败要能分辨。四条链路都把「被拒绝」「没数据」「暂时不可用」分成不同结果，而不是统一返回空。
- **共同判据三**：慢的那一段必须能被中断。扫描分阶段、搜索分页、导入按批、窗口按帧——每一段都有明确的结束点。

| 链路 | 入口 | 跨的边界 | 状态真源 | 中断后 |
| --- | --- | --- | --- | --- |
| 全局搜索 | 标题栏 [`SearchDialog.vue`](../../../student-frontend/src/components/base/SearchDialog.vue) | 渲染层 → HTTP → SQL 与内存分源 | 无（无状态请求） | 下次输入重查 |
| 相册扫描 | 相册页「全量更新」 | 主进程 ↔ 扫描子进程 ↔ 磁盘 | `album_scan_tasks` 表 | 按 `phase` 与 `done_path`（断点路径）续扫 |
| 窗口体系 | 主进程启动、托盘 | 主进程 ↔ 各类渲染窗口 ↔ Win32 桌面层 | 窗口对象 + 布局文件 | 崩溃重建、首帧后再显示 |
| 批量导入 | 各业务页「导入」 | 渲染层解析 → HTTP 批写 → 单事务 | `import_batches` 表（当前仅成绩） | 指纹命中返回上批，否则可重导 |

四条链路各自独立，共同点是「状态与进程分离」。下文的每一节都按「入口 → 分段 → 状态 → 失败形态」展开。

---

## 详细说明

### 1. 全局搜索

#### 1.1 一次输入经过两段

| 段 | 实现 | 说明 |
| --- | --- | --- |
| 本地 | [`config/searchData.js`](../../../student-frontend/src/config/searchData.js) 的页面与设置清单 | 同步过滤，不占网络；命中后按 `to` 直接跳转 |
| 远程 | `GET /api/search?q=` | 输入后约 250 ms 才发（`debounce`，防抖）；结果与本地合并展示 |

- 关闭弹窗等于结束本次检索：撤掉待发的定时器并 `abort`（中止）在途请求，避免旧结果写回已关闭的面板。
- 翻页只追加，不重查前面：每页固定 12 条，`page` 递增，响应带回 `meta`（分页信息）。
- 结果跳转靠 `focus` 前缀，而不是猜页面状态：`tl:` 定位请假时间轴、`countdown:` 先切页签、`cadre:` 定位职务、`dim:` 切分组维度、`semester` 直达设置分区。

#### 1.2 十个源与「一组一表」口径

[`searchQuery.js`](../../../student-backend/services/searchQuery.js) 的 `SOURCES`（数据源表）共 10 项：学生、请假记录、加扣分记录、班费记录、班级活动、倒计时、分组、相册、班干部职务、学期。

每个源声明四件事：

| 字段 | 作用 | 判据 |
| --- | --- | --- |
| `primary`（主列） | 排序加权；拼音只对这一列做 | 主列命中排在前面，避免「备注里提到一次」压过姓名 |
| `match`（可匹配列） | 白名单，拼进 SQL 的只有这些列名 | 列名写死在源里，不接受请求参数 |
| `dynamic`（动态列） | 允许用户自加的列也参与搜索 | 只对学生与班费开放；列名从 `table_meta` 读回后仍要过 `COLUMN_NAME_RE`（列名规则）再拼 SQL |
| `focus`（跳转定位） | 生成目标页能识别的定位值 | 目标页靠前缀决定「先切页签还是直接定位」 |

两类派生分组不在 `SOURCES` 里，由查询阶段现算：值日项目（按日常 / 大扫除两种模式分别成组）与班干部任职（按担任学生名反查职务）。派生组没有独立的表开关，因此被表级权限过滤时不能误伤。

#### 1.3 分页取代阈值

上一版把 `PER_GROUP=12`、`MAX_TERMS=5`、`PINYIN_VALUES=400` 当成了产品语义，结果是第 13 条命中、第 6 个关键词静默消失，前端连「还有更多」都不知道。根因不是数字太小，而是**没有分页**——一次查询必须定死上限，放大上限只是把天花板往外挪。

现在的口径集中在 [`searchLimits.js`](../../../student-backend/services/searchLimits.js)：

| 量 | 值 | 性质 |
| --- | --- | --- |
| 每组每页 | 12 | 产品语义，**不接受请求覆盖** |
| 最大页码 | 1000 | 防失控 |
| 关键词数 | 默认 12，硬顶 20 | 防失控，可按请求调 |
| 拼音候选值 | 默认 400，硬顶 5000 | 防失控，可按请求调 |

- `hasMore`（是否还有下一页）用「每源多取一条」判断，不跑 `COUNT`：十几个源各扫一次表只为算总数，比多读一行贵得多。
- 翻页是 `LIMIT/OFFSET`，不是「拉一千行再在 JS 里切片」。前者成本恒定，后者随命中数线性上涨。
- 一旦允许 `perGroup` 随请求放大，就又退回「放大阈值」那条老路，因此这个值不开放。

#### 1.4 同步驱动下的性能取舍

`better-sqlite3`（同步 SQLite 驱动）在一个请求里阻塞整个进程，因此搜索的每一步都要按「一次慢查询会卡住所有人」来设计：

- 排序交给 SQL：主列命中优先 + `id` 倒序，只取当前页。
- 拼音只对主列的 **distinct 值**做（班级数据里姓名只有几十个不同值），不拉宽记录逐列转拼音。
- 拼音补扫只在模糊匹配命中不足时才做；中文查询通常第一次就够数，直接跳过。
- `pinyin-match`（拼音匹配库）懒加载：首次真正需要时才 `require`，加载失败退化为纯模糊匹配。
- 自定义列排除 `id` / `position` / `收据`：收据存的是文件路径，搜「jpg」会命中半张表。

#### 1.5 失败形态

| 触发 | 表现 | 处理 |
| --- | --- | --- |
| 关键词过多 | 超过硬顶的部分被丢弃 | 响应 `meta` 带出实际生效的词数 |
| 命中超过一页 | 只返回 12 条 + `hasMore` | 前端继续翻页，不再「看起来只有 12 条」 |
| 自定义列读不到 | 退化为静态白名单 | 不影响其它分组 |
| 表被 AI / MCP 按表关闭 | 搜索源本身不过滤，由调用方过滤分组 | MCP 侧在 `mcpTools` 里过滤，避免把内置助手的开关带进来 |

**实现位置**：HTTP 形状在 [`routes/search.js`](../../../student-backend/routes/search.js)，查询与分组在 [`searchQuery.js`](../../../student-backend/services/searchQuery.js)，阈值在 [`searchLimits.js`](../../../student-backend/services/searchLimits.js)，界面在 [`SearchDialog.vue`](../../../student-frontend/src/components/base/SearchDialog.vue)。

### 2. 相册扫描与缩略图

#### 2.1 扫描放在独立进程

`sharp`（图像处理库）的解码与重采样跑在 libuv 线程池上。与 HTTP 接口同进程时，扫描会占满这个池子（默认 4 个线程），其它接口的异步文件操作只能排队，表现为「一扫描全站变慢」。

用 `worker_threads`（工作线程）解决不了：线程池是**进程级**全局静态，所有 Worker 共用同一个池；Worker 只能隔离 V8 堆与 JS CPU，而重活在原生线程池上。只有独立进程才有自己的 libuv 池、V8 堆与 GC。

分工因此固定：

| 角色 | 职责 | 入口 |
| --- | --- | --- |
| 主进程 | 只跑 HTTP 接口与「少量补图」 | [`scanWorker.js`](../../../student-backend/scanWorker.js) 派活 |
| 扫描子进程 | 全量 / 增量扫描、批量生成缩略图 | [`worker.scan.js`](../../../student-backend/worker.scan.js) |
| 共用引擎 | 扫描逻辑本身不依赖 Express，两边都能跑 | [`albumScan.js`](../../../student-backend/albumScan.js) |

子进程的生命周期：懒启动（第一个扫描请求才 `fork`）、空闲一分钟后退出、崩溃后延迟重建并限制每分钟重建次数。主动退出走消息而不是 `kill`，否则会留下半截事务；Windows 上主动 `kill` 的退出码与崩溃难以区分，因此用「是不是我们叫它退的」标志区分，避免主进程退出后重建出孤儿进程。

#### 2.2 全量扫描分两阶段

实测 1000 张 4000×3000 手机原图：建索引（`stat` + 读 EXIF + 写库）约 4.8 ms/张，合计 5 秒；生成缩略图（解码 + 缩放 + 写盘）约 83 ms/张，合计 83 秒。两者交替时用户要等 88 秒才能看到完整网格。

```mermaid
flowchart LR
  A["收集文件清单"] --> B["阶段 1 index<br/>stat + EXIF + 写 album_photos"]
  B --> C["网格可完整显示<br/>能排序、能滚动、张数正确"]
  C --> D["阶段 2 thumb<br/>逐张生成缩略图"]
  D --> E["缩略图补齐<br/>失败单张不影响整批"]
```

拆开后 5 秒就有完整索引，图在后面补。这个中间状态是系统本来就支持的：缩略图缺失时，批量接口会现场生成，续扫也会回头补，因此不会留下不可恢复的半成品。

- 全量扫描的阶段 2 **无条件重建**每一张缩略图：用户点「全量更新」就是来刷缓存的，文件损坏、源图被换但修改时间没变这些情况，靠版本号兜不住。
- 增量扫描不拆阶段：清单只有变动的文件，量小，拆开反而多一轮遍历。
- 收集阶段被停止时不返回空清单，而是返回 `null` 让本轮直接放弃——空清单会让续扫的断点定位失效、从头再来。
- 「索引有、磁盘无」的清理用显式的 `loopCompleted`（遍历是否完整跑完）判断，而不是拿进度数去推断：单个文件失败会让计数永远差一点，清理门就永不成立。

#### 2.3 断点与状态真源

扫描进度存在 `album_scan_tasks` 表，而不是内存：`phase`（阶段）、`done_path`（断点路径）、`state`（运行 / 暂停 / 停止）、`token`（本次扫描的归属标识）。

| 规则 | 实现 | 目的 |
| --- | --- | --- |
| 暂停 / 停止写表 | 主进程改 `state`，子进程在每个文件前读表 | IPC 短暂不可用也不丢指令 |
| 断点带 token | 读写都以 `token` 限定 | 两次扫描不串扰 |
| 续扫不预删索引 | 续扫从 `done_path` 的下一个继续 | 中断时相册不会变空 |
| 主进程写状态行 | 子进程只推进断点，不写 `state` | 否则会把「停止」指令抹掉 |

#### 2.4 缩略图的三笔账

[`albumThumbs.js`](../../../student-backend/albumThumbs.js) 承担三件事，每一件都对应一个实测问题：

| 问题 | 做法 |
| --- | --- |
| 多库串图 | 各库 `album_photos.id` 都从 1 自增，扁平命名会互相覆盖；改为 `{缩略图根}/{slug}/{id}.jpg`，按库分目录 |
| 查找太慢 | 每张图原本要 `existsSync`（100~524 µs，同步 IO 阻塞事件循环）+ 读盘；改为内存索引 `thumbIndex`（兼作存在性判据）+ 内容 `thumbBuf` 的 LRU（按字节封顶） |
| 批量传输 | 二进制定长前缀拼接比逐张并发快约 1.4 倍；`base64` 方案因体积膨胀 33% 且多一次 JSON 解析而无收益，只保留二进制 |

尺寸与版本：缩略图 256 像素、质量固定；`THUMB_VERSION`（缓存版本号）写进 `album_photos.thumb_v`，改尺寸或质量必须把版本号加一，旧图会在下次请求时自动重建，不需要手动清缓存。

#### 2.5 预览配额：排队深度不是并发数

[`routes/album.js`](../../../student-backend/routes/album.js) 的预览闸门有三个数字：

| 常量 | 值 | 含义 |
| --- | --- | --- |
| `PREVIEW_LIMIT`（排队深度） | 48 | 允许同时排队的预览生成数，**不看扫描状态** |
| `PREVIEW_WAIT_MS`（等待上限） | 400 | 额度不够时先等一会儿，不立刻返回 404 |
| `GEN_BATCH`（批大小） | 8 | 一批 8 张，批与批之间才能检查客户端是否还在 |

- 早期把额度绑在「扫描中 = 8」上，实测一屏 40 张时有 59 张 404，整屏显示「生成微缩图失败」。而 CPU 实际上不缺：扫描在子进程，主进程另有自己的并发闸（4），16 核跑 4+4 路绰绰有余。这个额度管的是「允许多少张排队」。
- 已转交子进程的 id 只做去重记账，**不再占额度**：否则滚几屏攒够 48 个待生成，主进程就不再生成任何图，所有请求恒 404。待生成记录带 60 秒过期，失败（源文件被删、文件损坏）不会永久占位。
- 待生成集合必须按 `slug` 分桶：各库 id 独立自增，裸 id 做键会让 A 库的 id=5 覆盖 B 库的 id=5，且 A 库回报时会删掉 B 库同号的记录。

#### 2.6 删除与清扫是两件事

| 工具 | 动作 | 不动的部分 |
| --- | --- | --- |
| [`thumbPurge.js`](../../../student-backend/services/thumbPurge.js) | 逐个删缩略图文件，如实回报释放字节 | 不删 `album_photos` 行、不清 `thumb_path`：索引重建要重扫整个文件夹，而删了文件后接口会现场重建 |
| [`thumbSweep.js`](../../../student-backend/services/thumbSweep.js) | 按库对账，只删没有索引引用的文件 | 库打不开、登记丢了、非 `.jpg` 一律跳过；默认只读，必须显式 `apply` 才删除 |

清扫覆盖的漏网来源：删账号只删库文件不删缩略图目录、Windows 上文件被占用导致删除静默失败、进程被强杀留下的临时文件、早期扁平结构。临时文件只有超过年龄阈值才删，避免误删正在生成的。

#### 2.7 失败形态

| 触发 | 表现 | 处理 |
| --- | --- | --- |
| 单个文件读不出来 | 计入 `failed` 并留前几个样本 | 进度继续，`/status` 能说明「有 3 张读不出来」 |
| 扫描中预览请求过多 | 最多等 400 ms，再按额度分配 | 不再整屏 404 |
| 预览生成失败 | 下次请求重新走预览路径 | 待生成记录 60 秒后过期，不会永久占位 |
| 子进程崩溃 | 主进程延迟重建并限流 | 状态表里仍是断点，重启后从断点续扫 |
| 恢复备份 / 登出时正在扫描 | 主进程发锁库指令，等子进程回执再覆盖文件 | 不带着活着的扫描去覆盖库文件 |

**实现位置**：引擎在 [`albumScan.js`](../../../student-backend/albumScan.js)，子进程管理在 [`scanWorker.js`](../../../student-backend/scanWorker.js) 与 [`worker.scan.js`](../../../student-backend/worker.scan.js)，缓存与清扫在 [`albumThumbs.js`](../../../student-backend/albumThumbs.js)、[`thumbPurge.js`](../../../student-backend/services/thumbPurge.js)、[`thumbSweep.js`](../../../student-backend/services/thumbSweep.js)，接口与配额在 [`routes/album.js`](../../../student-backend/routes/album.js)。

### 3. 窗口体系

#### 3.1 五个窗口角色

窗口不是「一个主窗 + 若干弹窗」，而是五类角色，各自的通道权限不同：

| 角色 | 窗口 | 创建点 | 特点 |
| --- | --- | --- | --- |
| `main` | 主窗口 | [`main.js`](../../../electron/main/main.js) | 无边框 + 系统材质，最小 1200×600 DIP（设备无关像素） |
| `widget` | 工具箱浮窗 | [`main.widget.js`](../../../electron/main/main.widget.js) | 置顶、跳过任务栏、固定尺寸、可鼠标穿透 |
| `desktop-widget` | 桌面挂件 | 同上 | 320 宽、透明、可选「常驻最底层」 |
| `setup` | 首次引导 / 低版本提示 | [`main.js`](../../../electron/main/main.js) | 单一窗口两态复用，不可缩放 |
| `migration` | 数据迁移进度 | 同上 | 固定 460×280，迁移期间禁止关闭 |

角色登记在 [`main.ipc-auth.js`](../../../electron/main/main.ipc-auth.js)：通道到角色的授权表来自 `electron/ipc-policy.json`，**表外通道一律拒绝**。渲染层统一经 [`preload.js`](../../../electron/preload.js) 暴露，`webPreferences` 只在 [`main.web-prefs.js`](../../../electron/main/main.web-prefs.js) 构造一次。

#### 3.2 桌面层：顶层窗口 + z 序，不用 SetParent

桌面挂件要「永远在所有应用窗口之下、仍可点击拖动」。早期做法是用 `SetParent`（设置父窗口）把窗口挂到桌面壳 `Progman` 之下，做成子窗口——在 Electron 上不可用：只要这个子窗口被移动（真实拖动或外部程序移动都算），宿主进程就以 `0xC000041D` 原生崩溃，日志表现为「拖动后几十毫秒进程消失，8~10 秒后自动重建」。

试过且无效的缓解手段：拖动前释放鼠标捕获、去掉圆角区域、每次移动后重裁、抑制窗口位置变化消息、主进程轮询搬窗口——只能降低概率。同一套移动代码作用在普通顶层窗口上连续 200 帧完全稳定，差异就在「跨进程父窗口」。

现方案（[`main.desktop-layer.js`](../../../electron/main/main.desktop-layer.js)）：

```mermaid
flowchart TB
  A["隐藏创建窗口"] --> B["等首帧绘制完成"]
  B --> C["attach：把 z 序插到 Progman 之上、普通窗口之下"]
  C --> D{"校验通过"}
  D -->|是| E["show"]
  D -->|否| F["退回普通顶层窗口"]
  E --> G["focus / blur / 拖动结束后 reassert（重新压回底层）"]
```

两条铁律：**先成为底层窗口再显示**（反过来会先以普通窗口闪一下）；**每次被激活或拖动结束后重新压回底层**（用户点击会让 Windows 把窗口抬到最前）。非 Windows、FFI 库缺失或找不到 `Progman` 时，`attach` 返回失败，窗口退回普通顶层窗口——可用，只是不再常驻最底层。

#### 3.3 挂件合并回主进程的原因

桌面挂件曾经是独立进程，目的只是隔离「跨进程子窗口被移动导致原生崩溃」这一类问题。置底改成「顶层窗口 + z 序」之后，这个诱因消失了，独立进程的代价就变成了净成本：多一个 Chromium browser / GPU 进程、一整套派生与重建逻辑、会话快照。

合并后的代价是 browser 进程级崩溃不再隔离（与工具箱同等风险），渲染进程崩溃仍然隔离，并用 `render-process-gone` 自动重载兜底。

#### 3.4 跨窗口数据只扇出一次

主应用改完数据后，要通知两个浮窗刷新。[`widget-relay.js`](../../../electron/main/widget-relay.js) 是唯一发送实现：把「工具箱 + 桌面挂件」放在同一张表里一起发，新增订阅窗口只需往数组加一项。

在此之前，消息只扇出到工具箱，挂件收不到任何跨窗口业务消息，只能靠 5 分钟轮询发现数据变化——表现为「主窗改了课表，桌面挂件十分钟后才动」。中继是纯模块（不 `require('electron')`），窗口对象由调用方注入，因此能在普通 node 单测里真跑。

#### 3.5 材质与尺寸

| 窗口 | 方案 | 原因 |
| --- | --- | --- |
| 主窗 / 设置 / 迁移 | `transparent: false` + `backgroundMaterial: 'acrylic'`（亚克力材质） | `transparent: true` 会禁用系统材质，`backdrop-filter`（背景模糊）没有可模糊的底，卡片会整体全透明 |
| 工具箱 / 桌面挂件 | `transparent: true` + 透明底色，圆角由页面 CSS 绘制 | 逐像素圆角必须透明窗口；这两个窗口不需要系统材质 |

尺寸一律写 DIP，不写物理像素：125% 缩放下 1200 DIP 会渲染成 1500 物理像素，布局只认 DIP，换屏幕或换缩放不会出现「这台刚好、那台折行」。

#### 3.6 失败形态

| 触发 | 表现 | 处理 |
| --- | --- | --- |
| 置底调用失败 | 窗口仍是普通顶层窗口 | 功能可用，不再常驻底层 |
| 窗口被点击抬到最前 | 压在其它窗口之上 | `focus` / `blur` 与拖动结束后 `reassert` |
| 渲染进程崩溃 | 白屏 | `render-process-gone` 自动重载 |
| 主进程退出时子进程仍在 | 可能留下孤儿扫描进程 | 主动退出发消息，靠回执区分「我们叫它退的」 |
| 通道未在授权表里 | 调用被拒绝 | 新增通道必须先改 `ipc-channels.json` 与授权表 |

**实现位置**：窗口创建在 [`main.js`](../../../electron/main/main.js) 与 [`main.widget.js`](../../../electron/main/main.widget.js)，置底在 [`main.desktop-layer.js`](../../../electron/main/main.desktop-layer.js)，授权在 [`main.ipc-auth.js`](../../../electron/main/main.ipc-auth.js)，扇出在 [`widget-relay.js`](../../../electron/main/widget-relay.js)。

### 4. 批量导入

#### 4.1 解析在渲染层完成

[`ImportExcel.vue`](../../../student-frontend/src/components/import-export/ImportExcel.vue) 负责「文件 → 字段 + 行」，后端只接收结构化数据：

- 表格库 `xlsx`（SheetJS）懒加载：只有真正选文件时才加载，不随页面一起进首屏。
- 文件上限 10 MB：再大解析会长时间卡住渲染进程，直接拒绝并提示。
- 表头按**名称**识别，不按列序：[`utils/importSheet.js`](../../../student-frontend/src/utils/importSheet.js) 的 `parseSheet`（解析表格）负责列映射与必填校验，Excel 里列顺序可以任意调整。
- 模板下载用 `exceljs`：SheetJS 社区版写不出单元格样式与合并，模板需要样式。
- 预览只渲染前若干行：10 MB 表格可能几万行，全量铺进 DOM 会无响应。

#### 4.2 同名选人在导入前解决

名册里同名 ≥ 2 的学生，导入时无法按姓名确定是哪一位。处理放在前端、写库之前：

| 步骤 | 做法 |
| --- | --- |
| 分桶 | 只对**正式学生**按姓名分桶；临时学生同名不参与，避免自建歧义 |
| 多值单元格 | 一格多名时按槽位拆开（`multiNamePerRow`），键为 `行:槽`，否则为 `行` |
| 逐组确认 | 一组确认完自动弹下一组，全部处理完才 `emit`（抛出）导入数据 |
| 结果 | `studentIds` 映射：选中的 id，或 `'new'` 表示名册外新同学 |

#### 4.3 后端的三道保障

以成绩导入为例（[`routes/scores.js`](../../../student-backend/routes/scores.js)），其余导入接口同构：

1. **认人**：优先用 `studentIds` 里用户选过的结果（选中 id 或新建），否则 `resolveOne`（解析单个姓名）按名册解析；名册外姓名建临时学生。学号不唯一，只有「恰好 1 条」才能定人。
2. **单事务**：认人建档、校验、写记录在同一个事务里。原因很具体：`resolveOne` 在 `rows.map` 阶段就会插入临时学生，若在事务外，后面某行校验抛错会让整批 400，而前面建的临时学生残留、无法撤销。
3. **行号错误**：校验失败抛「第 N 行缺少姓名」这类文案，而不是一句「导入失败」。

批内还做了解析缓存：学号与姓名各解析一次后缓存，避免每行 1~2 次点查（千行导入时是 2N 次）。缓存必须在事务内构建，因为认人可能写入临时学生，回滚时要一起回滚。

#### 4.4 幂等只在成绩导入落地

`append-only`（只追加）的表重复导入会产生重复记录，但「重复」没有天然的业务定义——同一学生同一天同一项目加两次分是合法的。因此不按内容去重，改按「是不是同一份文件」：

- [`importBatch.js`](../../../student-backend/services/importBatch.js) 对 `fields` / `rows` / `mode` / `studentIds` 做稳定序列化（对象键递归排序、`NaN` 归一）后取 SHA-256 指纹。
- 命中批次表就返回上次新建的行，不重复插入；`force`（强制重导）是用户明确要再导一次的出口。
- 批次表只保留最近 200 条：它只用于「同一份表再导一次」的判断，不是导入历史台账，长期不清理会无限膨胀。
- 目前只有成绩导入接入指纹；其余表重复导入仍会重复插入，属已知边界。

七个导入入口的差异：

| 入口 | 认人 | 事务 | 撤销登记 | 指纹幂等 |
| --- | --- | --- | --- | --- |
| 成绩 `/api/scores/import` | 有 | 有 | 有 | 有 |
| 请假 `/api/leaves/import` | 有 | 有 | 有 | 无 |
| 班干部 `/api/cadres/import` | 有 | 有 | 有 | 无 |
| 班级活动 `/api/activities/import` | 无 | 有 | 有 | 无 |
| 倒计时 / 动态表 | 无 | 有 | 有 | 无 |
| 分组 `/api/group-manage/dimensions/:dimId/import` | 有 | 有 | 有 | 无 |

#### 4.5 失败形态

| 触发 | 表现 | 处理 |
| --- | --- | --- |
| 表头缺必填列 | 解析阶段拒绝 | 提示缺哪一列，不进入预览 |
| 文件超过 10 MB | 解析前拒绝 | 提示拆分或另存 |
| 同名未确认 | 不进入导入 | 逐组弹窗，全部确认后才提交 |
| 第 N 行校验失败 | 整批回滚 | 报出行号与原因 |
| 同一份成绩表再导一次 | 返回上次结果 | 不再新建；要重导走 `force` |
| 名册外姓名 | 建临时学生 | 撤销时按 `create: false` 只认不建 |

**实现位置**：界面与解析在 [`ImportExcel.vue`](../../../student-frontend/src/components/import-export/ImportExcel.vue) 与 [`importSheet.js`](../../../student-frontend/src/utils/importSheet.js)，认人在 [`provisionalStudents.js`](../../../student-backend/services/provisionalStudents.js)，幂等在 [`importBatch.js`](../../../student-backend/services/importBatch.js)，代表实现见 [`routes/scores.js`](../../../student-backend/routes/scores.js)。

---

## 验证与注意事项

- **搜索阈值单源**：分页与硬顶只在 [`searchLimits.js`](../../../student-backend/services/searchLimits.js) 改。`perGroup` 不接受请求覆盖；一旦开放，等于退回「放大阈值」。
- **新增搜索源要登记**：`SOURCES` 的表名必须来自 `schema/tableRegistry.js` 的名单，否则启动即失败——这是防止出现第三份表名清单的守卫。
- **缩略图参数一改就要升版本**：改尺寸或质量必须 `THUMB_VERSION` 加一，否则旧图不会重建；`PREVIEW_LIMIT` 是排队深度，不是并发数，不要拿它当 CPU 配额。
- **新增删除路径要接清扫**：任何删照片、删账号、删库的路径都可能漏删缩略图；漏掉的由 `thumbSweep` 按库对账兜住，判据保守（读不到就跳过）。
- **窗口两条铁律**：置底窗口必须「先 attach 再 show」；focus / blur / 拖动结束后要 `reassert`。新增窗口必须登记角色并改 `ipc-policy.json`，表外通道一律拒绝。
- **主进程不跑重活**：扫描、解压、图像处理都不放主进程；子进程崩溃要有重建限流。
- **新导入接口三件套**：认人与写库同事务、失败报文带行号、写入登记撤销。漏掉事务会让临时学生残留，漏掉撤销会让老师无法整批回退。
- **幂等不是通用能力**：指纹目前只覆盖成绩导入，其它表重复导入会重复插；把某个导入改成可重放前，先确认业务上「重复两次」确实是错误。

### 验证

- 搜索：`search-limits`、`search-debounce-stale`、`leave-timeline-search`（[`testjs/units/backend/search-limits.test.js`](../../../testjs/units/backend/search-limits.test.js) 等）。
- 相册：`album-scan-two-phase`、`album-scan-incremental-thumb`、`album-scan-status-failed`、`thumb-cache`、`thumb-sweep`（[`testjs/units/album/album-scan-two-phase.test.js`](../../../testjs/units/album/album-scan-two-phase.test.js) 等）。
- 窗口：`widget-layout`、`widget-data-changed`、`widget-capture`（[`testjs/units/ui/widget-layout.test.js`](../../../testjs/units/ui/widget-layout.test.js) 等）。
- 导入：`import-transaction-rollback`、`import-undo-same-tx`、`score-import-idempotency`、`import-duplicate-name-pick`、`activities-import-undo-key`（[`testjs/units/backend/import-transaction-rollback.test.js`](../../../testjs/units/backend/import-transaction-rollback.test.js) 等）。
- 手工：搜索翻到底一页确认 `hasMore` 收敛；相册全量扫描中途停止再续扫，确认张数不为 0；两个浮窗同时开着改一次数据，确认都刷新；成绩表同一文件导两次，确认第二次返回「已导入过」。

---
