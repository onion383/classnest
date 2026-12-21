# 文件结构专题：源码、备份包、导出包与数据目录

<!-- doc-tree:start -->
## 本篇涉及的文件

只展示本篇会讲到的代码文件；逐文件清单见 [backend/README.md](../backend/README.md)、[frontend/README.md](../frontend/README.md) 与 [main-process/README.md](../main-process/README.md)。

```text
classnest/
├── electron/
│   └── main/
│       └── main.config.js  # 数据根目录解析（app-config.json）与 ensureDataDirs 建四层
├── student-backend/
│   ├── dbManager/
│   │   └── dbManager.paths.js  # 本地数据目录四层的唯一定义与 slug 白名单
│   ├── routes/
│   │   ├── account.js      # 账号备份导出 v5 与登录页离线恢复
│   │   └── dataExport.js   # 数据表清单、取数（{fields, rows}）、zip 打包与落盘中转
│   └── services/
│       ├── backupArchive.js  # 备份包写入、解包校验（清单双向核对）、目录替换
│       ├── bundleRestore.js  # 已校验的 v5 包落盘与失败回滚
│       ├── exportCleanup.js  # 导出临时目录与孤儿清扫
│       ├── exportVerify.js   # 导出转正闸：回读刚写出的包（清单 + 库完整性 + 容器 tag）才放行
│       ├── zipStream.js      # 流式 zip 写入器（条目边读边写）
│       └── zipWriter.js      # 条目名清洗与密码加密零件
└── student-frontend/
    └── src/
        └── components/
            ├── data-manage/
            │   └── DataExportPanel.vue          # 批量导出：选表、密码、收据开关
            └── import-export/
                └── ExportExcel/
                    └── ExportExcel.exporters.js  # 八种格式的写文件实现
```
<!-- doc-tree:end -->

---

## 专题总览

- **定位**：并置讨论四类「结构」——源码目录的分层、账号备份包的条目、批量导出包的条目、本地数据目录的分层——重点在命名规则、可再生的边界与跨进程的落点，不逐文件罗列。
- **边界**：每个文件的职责与接口归分层文档（[backend/README.md](../backend/README.md)、[frontend/README.md](../frontend/README.md)、[main-process/README.md](../main-process/README.md)）；表结构归 [backend/data-layer.md](../backend/data-layer.md)；数据目录的安全视角（密钥、账号、缓存）归 [security.md](./security.md) 第 5 节。
- **结构原则一（唯一来源）**：目录名与文件名只在一处定义。数据目录集中在 [`dbManager.paths.js`](../../../student-backend/dbManager/dbManager.paths.js)，导出表清单集中在 `TABLES`（[`dataExport.js`](../../../student-backend/routes/dataExport.js)），篇首树由 `doc-trees.mjs` 生成；其它模块只 import，不再拼第二份路径。
- **结构原则二（按身份分桶）**：凡是有可能被多个班主任共用的内容，一律按 `slug`（库标识，形如 `@` + 12 位十六进制）分子目录，恢复 A 班不会覆盖 B 班的文件。
- **结构原则三（可再生与不可再生分开）**：数据目录分四层，`core/` 与 `content/` 不可再生，进入备份包；`cache/` 与 `logs/` 可删除重建，不进备份包。包内遵守同一分界：缩略图不入备份，但写进清单的 `omitted`。
- **结构原则四（包内自描述）**：备份包用 `bundle.json`（包身份清单）与 `manifest.json`（文件清单）自证内容，恢复端不靠目录命名习惯猜版本、猜班级。

四类结构的对照：

| 结构 | 根 | 命名主体 | 是否可重建 | 校验方式 |
| --- | --- | --- | --- | --- |
| 源码目录 | 仓库根 | 层（`electron/`、`student-backend/`、`student-frontend/`、`testjs/`） | 不适用 | `npm run lint` + 文档覆盖（`npm run docs:verify`） |
| 账号备份包 | 一个 ZIP | `账号备份-<用户名>-<日期>.zip` | 否（用户唯一副本） | `manifest.json` 逐项 `sha256`（内容哈希） |
| 批量导出包 | 一个 ZIP | `<自定义名>_<日期>.zip` | 是（可重新导出） | 无清单，按文件数核对 |
| 本地数据目录 | 用户配置的数据根 | 四层 + `slug` 子目录 | `cache/`、`logs/` 可重建 | 路径闸与 `slug` 白名单 |

---

## 详细说明

### 1. 源码目录结构

仓库顶部按**运行位置**切层，而不是按功能切：

```text
classnest/
├── electron/          主进程：窗口、IPC 授权、后端 fork、托盘、协议、更新
│   ├── main/          main.*.js 一文件一职责
│   ├── preload.js     渲染层唯一入口（白名单 IPC）
│   ├── inno/          Inno Setup 脚本与素材
│   └── ipc-channels.json / ipc-policy.json   通道与授权的唯一来源
├── student-backend/   Express 子进程：HTTP、表结构、业务服务、加密库
│   ├── routes/        按域分文件（students / scores / account / dataExport …）
│   ├── services/      跨路由复用的业务与 SQL 出口
│   ├── schema/        DDL、外键契约、表名注册表
│   ├── dbManager/     连接、密钥、备份、路径
│   ├── middleware/    鉴权与会话
│   └── migrations/    同版本内的结构演进
├── student-frontend/  Vue 3 渲染层
│   └── src/           views（页面）/ components（按域）/ composables / utils / subwindows
├── testjs/            units（按业务域）/ behavior / smoke / probe / tools
├── config/            端口等启动配置（ports.json + ports.cjs）
├── resources/         随包二进制（ffmpeg 仅 LGPL 构建）
└── doc/               开发文档与用户手册
```

这一分层对应真实的运行时边界：主进程用 `child_process.fork` 拉起后端，渲染层只能经 [`preload.js`](../../../electron/preload.js) 的 IPC（进程间通信）白名单找主进程，前后端之间只走本机回环 HTTP。**按功能垂直切目录（`features/student/{main,backend,vue}`）会把同一条功能的三个进程代码放进同一个目录，反而让「这条代码不许 require 那个模块」的约束变得不可见**，因此本项目选择水平分层。

各层的子目录职责与命名规则：

| 层 | 子目录 | 命名规则 | 约束 |
| --- | --- | --- | --- |
| 主进程 | `electron/main/` | `main.<职责>.js`，职责段两段式（如 [`main.update-integrity.js`](../../../electron/main/main.update-integrity.js)） | 模块顶层不 `require('electron')`；跨窗口能力只经 IPC |
| 后端 | `routes/`、`services/` | `routes/<域>.js` 只做参数与响应；`services/<域>.js` 放 SQL 与事务 | 单表查询进 `services/*Store`；路由不直接持 SQL |
| 前端 | `components/<域>/` | 组件 `X.vue`；组件私有逻辑下沉为 `X.<职责>.js` | `.vue` 只保留与视图绑定的方法；纯逻辑进 composable 或点分文件 |
| 测试 | `testjs/units/<业务域>/` | `<关注点>.test.js` | 引用公共件用 `#testjs/units/*` 别名，不写 `../` |

两条与「拆包」直接相关的经验规则：

- **分包只做一层，包内平铺**。`components/dialogs/<对话框名>/` 是常见上限；再往下拆会让「这个文件属于哪个组件」必须翻目录才能回答。`routes/ai/ai.tools/tools.executors/` 是唯一的深例外，因为工具执行器本身按查询、提案、体检、图片四类分开维护。
- **文件名用点分表达「主体 + 职责」，不超过两段**。[`SmartArrangementDialog.pipeline.js`](../../../student-frontend/src/components/dialogs/SmartArrangementDialog/SmartArrangementDialog.pipeline.js)、[`dbManager.account.js`](../../../student-backend/dbManager/dbManager.account.js)、[`undo.records.js`](../../../student-backend/routes/undo/undo.records.js) 都是这一形式；第三段（如 `.pipeline.helpers.js`）说明职责未拆清，应合并或提升为独立模块。

依赖方向是单向的，反向引用一律视为结构错误：

```mermaid
flowchart LR
  FE["student-frontend<br/>（渲染层）"] -->|"IPC 白名单（preload）"| EL["electron<br/>（主进程）"]
  EL -->|"fork + 环境变量"| BE["student-backend<br/>（子进程）"]
  FE -->|"本机回环 HTTP"| BE
  TEST["testjs<br/>（测试与探针）"] -->|"只读引用"| FE
  TEST --> BE
  TEST --> EL
```

图中没有回指的箭头：产品代码不引用 `testjs/`，后端不引用前端源码，渲染层不直接拿 Node 能力。测试可以读产品代码，是因为它要跑真实实现；反过来引用会让打包产物带上测试代码。

### 2. 账号备份包

一个账号一个包，包内按班级分目录：

```text
账号备份-<用户名>-<YYYY-MM-DD>.zip
├── bundle.json                      包身份（第一个条目，不压缩）
├── manifest.json                    文件清单（最后写）
└── classes/
    └── <slug>/
        ├── db/
        │   ├── <slug>.db            加密库主文件
        │   ├── <slug>.db-wal        预写日志边车
        │   └── <slug>.db-shm        共享内存索引
        ├── memory.md                AI 长期记忆
        ├── uploads/                 收据等上传原件
        ├── ai-skills/               AI 技能 md
        ├── album-trash/             相册回收站
        ├── receipt-trash/           收据回收站
        └── snapshots/               整库快照
```

`bundle.json` 承载包身份、班级清单与库钥匙的携带形态：

| 字段 | 内容 |
| --- | --- |
| `version` | 当前 `1`（发布前归零的基线，见 `backupArchive.BUNDLE_VERSION`）；读包按区间校验：低于 `MIN_VERSION` 提示重新导出，高于 `CURRENT_VERSION` 提示升级程序。**前端判断要不要口令不看这个数**，看的是下面这些结构标记 |
| `username` / `slug` | 账号名与默认班标识（后者只用于展示，恢复按 `classes[]` 走） |
| `account` | `username` / `passwordHashOmitted: true`（不把口令哈希带进包）/ `level` / `role` |
| `classes[]` | 每班一条：`slug`、`className`、`encrypted`、`registry`（整行登记：班名、`protect`、密码与恢复词包裹、KDF 盐与参数、账号归属） |
| `classes[].key` 或 `classes[].wrappedByPassword` | 库钥匙的两种携带形态，见下表 |
| `prefs` | 账号偏好白名单 + 登录保持天数 |

库钥匙按导出选项分三种形态，恢复端据此决定要不要口令：

| 形态 | 触发条件 | 包内字段 | 恢复时是否需要口令 |
| --- | --- | --- | --- |
| 明文库 | 源库本身未加密 | `key: null` | 不需要 |
| 密码包裹 | 勾选加密且源库加密 | `wrappedByPassword` + `passwordSalt` + `kdfParamsPassword` | 需要导出密码（`scrypt`（密钥派生函数）派生钥匙） |
| 明文随包 | 不勾选加密 | `key` 明文 | 不需要（换机免密，代价是包本身不设防） |

`manifest.json` 是「包内实际有哪些文件」的唯一凭据，恢复前逐项核对：

- `files[]`：`{ path, size, sha256 }`，按路径排序，两次备份的清单可以直接 diff。
- `fileCount` / `totalBytes`：条目数与字节总数。
- `omitted[]`：刻意不入包的目录。`album-thumbs`（相册缩略图）属派生数据，可由原图重建，体积又大，因此不入包——但必须登记，否则容易被判断为备份漏了文件。

导出与恢复的路径如下：

```mermaid
flowchart TD
  A["POST /api/account/export-zip<br/>按账号遍历 listClasses"] --> B["逐班 checkpointForBackup<br/>库 + WAL + SHM 三件套入包"]
  B --> C["writeBundle 写临时 zip<br/>bundle.json → 文件 → manifest.json"]
  C --> V["导出转正闸：回读刚写出的包<br/>manifest sha256 + 逐班 integrity_check + 容器 tag"]
  V -->|"不通过"| X["400 EXPORT_VERIFY_FAILED<br/>坏包绝不推给用户"]
  V -->|"通过"| D["推流下载<br/>无 Content-Length"]
  D --> E["恢复：解包到 .restore-时间戳 目录"]
  E --> F{"manifest 双向核对<br/>条目名 / 大小 / sha256"}
  F -->|"不通过"| G["整包拒绝<br/>现有数据不动"]
  F -->|"通过"| H["逐班替换库与 content 目录<br/>旧目录改名 .bak-<stamp>"]
  H --> I["最后写 accounts 凭证<br/>失败按班逆序回滚"]
```

图里的顺序是安全边界：解包与校验只在临时目录进行，**校验通过之前不碰任何现有文件**；账号凭证放到最后写，是因为库与文件都落位后账号才「存在」，中途失败还能靠反向回滚把整班退回恢复前。

恢复时的落点与数据目录一一对应：`classes/<slug>/db/*` 回到 `core/<slug>.db`（含 `-wal` / `-shm`），`uploads` / `ai-skills` / `album-trash` / `receipt-trash` / `snapshots` 回到 `content/` 下对应的按班目录，`memory.md` 回到 AI 记忆目录。替换采用同卷 `rename`，旧目录改名成 `<目标>.bak-<时间戳>` 保留，但只留最近两代——反复恢复不会攒出 N 份完整旧目录。

#### 设置存在哪：数据库 / 备份包 / 本机 localStorage 的分界

上面 `bundle.json` 的 `prefs` 字段只带一类设置。判断一个设置该存哪，唯一标准是「**换电脑后它该不该跟着账号走**」：

| 去处 | 作用域 | 典型内容 | 换机 / 换账号 |
| --- | --- | --- | --- |
| 数据库（业务表 / `widget_settings`） | 班级业务数据、桌面组件详细配置 | 学生、座位、值日，桌面组件布局与内容 | 随班走，按 `slug` 分库 |
| 备份包 `prefs` 白名单 | 账号的使用习惯 | 值日模式与权重维度、通知合并、班费显示、侧边栏折叠、AI 权限与联网、登录保持天数 | 随账号走（平时在 localStorage，导出时按白名单收集、恢复时写回） |
| 本机 localStorage | 这台电脑 / 这次安装 | 主题、日夜、背景、透明度、动画、快速启动、桌面组件开关、窗口与关闭行为、搜索历史、更新提示记录 | 不跟账号走，换机不迁移 |

两个容易混淆的点：

- **桌面组件开关（`desktopWidgetEnabled`）在本机，详细配置在数据库**。开关是「这台电脑要不要显示」，属设备级；组件的配置内容与摆放位置是业务数据，进 `widget_settings`。
- **更新提示记录（`updateToastShownVersion` / `ignoredUpdateVersion`）在本机**。它记的是「这台电脑这个版本提示过没有」，与账号无关；且启动时 8 秒的后台检查可能发生在登录之前，那时没有数据库上下文。放 localStorage 才能同步读写。

`prefs` 白名单的**唯一真源**是 [`utils/accountPrefs.js`](../../../student-frontend/src/utils/accountPrefs.js) 与 [`services/accountPrefs.js`](../../../student-backend/services/accountPrefs.js)（前后端同名、逐字比对判据）。这里只讲判断原则，不抄键名——抄一份就会和代码漂移。设备级设置刻意不进备份包：换机时把另一台电脑的布局盖过来是干扰，不是迁移。

### 3. 批量导出包

批量导出的用途是把业务数据交付给他人查看或用其他软件读取，形态为「一张表一个文件」：

```text
<自定义名>_<YYYY-MM-DD>.zip
├── 学生名单.xlsx
├── 成绩记录.xlsx
├── 班费记录.xlsx
├── 座位表.xlsx
├── 值日表.xlsx
├── 课程表.xlsx
├── …
└── 收据文件/
    └── <收支编码>/
        ├── 收据-001.jpg
        └── 发票.pdf
```

三类内容各自有明确的来源与展平规则：

| 类别 | 表 | 取数方式 |
| --- | --- | --- |
| 行式表 | 学生名单、成绩、班费、请假、学期、小组、班干、活动、倒计时、相册索引、照片清单、历史、撤销记录、AI 对话与消息 | 直接 `SELECT`，列名即表头 |
| 整块 JSON 表 | 座位表、值日表（日常 / 大扫除）、课程表 | 把 JSON 展平成「一行一条记录」的明细（座位按行 × 座位列，值日按项目 × 星期，课表按星期 × 节次），导出的列与页面表格可一一对应 |
| 派生表 | 应用设置 | 从单例文档拆成「设置项 / 值」两列，密钥类只写「已设置（不导出）」 |

导出链路的共同数据模型是 `{ fields, rows }`，与 [`ExportExcel.exporters.js`](../../../student-frontend/src/components/import-export/ExportExcel/ExportExcel.exporters.js) 要求的形状完全一致，因此设置页不需要重写第二份格式逻辑：

- **命名**：包内每个文件叫 `<表名>.<扩展名>`，扩展名由所选格式决定（`xlsx` / `csv` / `json` / `md` / `txt` / `html`）；包名是 `<自定义名>_<本地日期>.zip`。
- **目录层级只有两层**：表格文件平铺在根，收据单独进 `收据文件/<收支编码>/`。按表类型再分子目录，会让解压后定位文件多出一层判断。
- **空表也出文件**：只写表头的文件让用户能确认「这张表确实是空的」，否则包内缺少该文件，容易被误判为漏导。
- **收据按收支编码分组**：编码为空落到「未编号」；文件名只取 `basename`，路径穿越被挡在打包之前。

内存与落盘策略同样是结构问题：取数接口按表逐块序列化写响应（同一时刻只驻留一张表），打包接口把 ZIP 先写到 `os.tmpdir()/classnest-export/`，再由主进程搬到用户选定路径，避开 `SAVE_FILE` 通道 50MB 的上限。该临时目录由 [`exportCleanup.js`](../../../student-backend/services/exportCleanup.js) 在每次导出前与主进程首屏可见后的延迟清理中清扫，只删超过 2 小时、且严格匹配 `export_<数字>_<数字>.zip` 的孤儿。

两者的定位差异决定了不能互相替代：

| 维度 | 账号备份包 | 批量导出包 |
| --- | --- | --- |
| 目的 | 换机 / 灾备，能原样恢复 | 给人看、给别的软件读 |
| 内容 | 加密库、全部文件、账号凭证 | 展平后的业务表 + 可选收据原件 |
| 可恢复性 | 是（含清单校验与回滚） | 否（不设计导入路径） |
| 体积 | 与相册 / 收据总量同阶 | 与表格行数同阶 |

### 4. 本地数据目录

数据根目录只有一个，位置可配（`app-config.json` 的 `dataDir`，默认 `<userData>/data`，打包版由主进程经 `DATA_DIR` 传给后端）。根下固定四层：

```text
<数据根>/
├── core/          不可再生：库、主密钥、登录凭据
│   ├── index.db                 账号登记表（registry）
│   ├── <slug>.db (+ -wal / -shm)  加密库主文件与边车
│   ├── db-master.key            主密钥密文（随目录迁移）
│   ├── .jwt-secret / .sessions.json / .auth-policy.json   登录凭据与保持策略
│   └── .last-db                 启动预热用的上次库标识
├── content/       用户内容：随备份包走
│   ├── uploads/<slug>/          收据等原件（背景图仍全局共享）
│   ├── snapshots/<slug>/        整库快照
│   ├── ai-memory/               长期记忆
│   ├── ai-skills/<slug>/
│   ├── album-trash/<slug>/      相册回收站
│   └── receipt-trash/<slug>/    收据回收站
├── cache/         可再生：删掉只会触发重建
│   ├── album-thumbs/<slug>/     缩略图
│   └── ffmpeg/                  视频组件缓存
└── logs/          backend.log / startup.log / inp.log
```

四层的分界决定了可再生的边界、是否进入备份包以及清理责任，取值时按这张表判断，不凭目录名推断：

| 层 | 可再生 | 进备份包 | 由谁创建 | 由谁清理 |
| --- | --- | --- | --- | --- |
| `core/` | 否 | 部分：库三件套以 `classes/<slug>/db/` 进包，`index.db`、主密钥与登录凭据不进 | 后端启动 `ensureDir` | 仅删账号时按库删 |
| `content/` | 否 | 是 | 后端启动 / 首次写入 | 回收站与快照各自保留策略 |
| `cache/` | 是 | 否（`manifest.omitted` 登记） | 首次用到时 | 用户清理 / 重建 |
| `logs/` | 是 | 否 | 进程启动 | 日志轮转 |

目录与备份包的映射是固定的，恢复侧据此落盘：

| 备份包内 | 本机落点 |
| --- | --- |
| `classes/<slug>/db/<slug>.db(-wal/-shm)` | `core/<slug>.db(-wal/-shm)`（加密库主文件与边车） |
| `classes/<slug>/uploads/` | `content/uploads/<slug>/`（收据与上传原件） |
| `classes/<slug>/ai-skills/` | `content/ai-skills/<slug>/`（AI 技能文件） |
| `classes/<slug>/snapshots/` | `content/snapshots/<slug>/`（整库快照） |
| `classes/<slug>/album-trash/`、`receipt-trash/` | `content/album-trash|receipt-trash/<slug>/`（两个回收站） |
| `classes/<slug>/memory.md` | AI 记忆目录 |

路径安全的结构性保证有三道，缺一道都可能让 `../` 拼出数据根之外：

1. **`slug` 白名单**：`dbFilePath` 与各 `*DirFor` 都只接受 `[A-Za-z0-9_@-]+`，非法直接抛错，绝不进入 `path.join`。
2. **恢复侧更严**：包内班级标识必须匹配 `^@[0-9a-f]{12}$`，比写入侧白名单更窄，防止构造包塞进奇怪目录名。
3. **条目名闸**：解包时拒绝盘符、绝对路径、`.` 与 `..` 段，并二次校验解析后的绝对路径仍在目标根内。

数据根下还会临时出现两类目录，它们都不属于结构的一部分：`.restore-<时间戳>/`（解包校验用，成功或失败都会被删）与 `<目标>.bak-<时间戳>/`（目录替换的旧副本，只留两代）。真正的临时 ZIP 不放在数据根，而在系统临时目录的 `classnest-export/`。

---

## 验证与注意事项

- 改数据目录布局时只改 [`dbManager.paths.js`](../../../student-backend/dbManager/dbManager.paths.js)，并同步 [security.md](./security.md) 第 5 节的树；运行 `npm run lint`，以及 `storage/` 下与路径相关的单测。
- 改备份包结构时同步 [`backupArchive.js`](../../../student-backend/services/backupArchive.js)、[`exportVerify.js`](../../../student-backend/services/exportVerify.js)（导出自检）与 [`bundleRestore.js`](../../../student-backend/services/bundleRestore.js) 三侧，并跑 [`zip-bundle`](../../../testjs/units/storage/zip-bundle.test.js)、[`backup-archive`](../../../testjs/units/backend/backup-archive.test.js)、[`export-verify`](../../../testjs/units/backend/export-verify.test.js)、[`bundle-restore`](../../../testjs/units/storage/bundle-restore.test.js)、[`restore-shared-dirs`](../../../testjs/units/backend/restore-shared-dirs.test.js)、[`zip64`](../../../testjs/units/storage/zip64.test.js) 与 `unzip-*` 相关单测；`version` 变动走 `backupArchive.js` 的 `MIN_VERSION` / `CURRENT_VERSION` 区间校验：低于下限提示重新导出、高于上限提示升级程序，两个方向文案分开，不静默兼容。**前端摆哪些口令框不看这个数**，看 `classes[]` / `packageEncrypted` 这些结构标记。
- 改导出表清单时同步 `TABLES`（键、显示名、拼音首字母、行数口径）与 [`DataExportPanel.vue`](../../../student-frontend/src/components/data-manage/DataExportPanel.vue) 的默认勾选，跑 [`data-export-tables`](../../../testjs/units/storage/data-export-tables.test.js) 与 [`data-export-zip`](../../../testjs/units/storage/data-export-zip.test.js)。
- 新增篇首目录树或搬动代码文件后，跑 `node testjs/tools/doc-trees.mjs` 刷新各篇「本篇涉及的文件」，再跑 `npm run docs:verify`。
- **红线**：`slug` 白名单不得放宽；`.restore-*` 与 `.bak-*` 不得进入任何包；`album-thumbs` 不入包但必须写进 `manifest.omitted`；`bundle.json` 必须是第一个条目且不压缩（前端只读开头 64KB 判断要不要口令）；导出条目名不得携带路径分隔符。
- **已知软点**：批量导出包不含相册原图与缩略图（只导索引与清单）；备份包不含 `cache/` 与 `logs/`；收据路径按班分桶后，旧的无班级号路径不做兼容读取，导出时直接跳过。

---
