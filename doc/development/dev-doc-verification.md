# 文档写作、更新与校验

本页分三块：**写作标准**、**更新流程**、**校验方法**。写作与更新规则只有本页一份；用户手册的专用规则见 [user-doc-verification.md](user-doc-verification.md)。

---
## 一、文档写作标准

### 1. 文件模板

#### 1.1 子文档模板（多文件篇目）

```text
# 标题（`模块/目录`）
## 本篇涉及的文件      ← doc-trees.mjs 生成
## 综合概述            ← **定位** / **公共逻辑** / **局限**
## 详细说明            ← 逐文件条目
## 注意事项            ← 跨文件风险
```

逐文件条目统一采用 5 段结构，全文一致：

| 段 | 内容要求 |
| --- | --- |
| 定位 | 简述职责，以及在界面或流程中的位置 |
| 对外接口 | 组件：Props / Emits / Slots / Expose；函数：签名与返回；路由：方法 + 路径 + 入参/出参；模块：导出清单 |
| 内部实现 | 关键函数或处理步骤（函数名、入参、作用），不逐行解释 |
| 依赖与调用方 | 依赖关系与调用来源 |
| 注意点 | 注意事项、约束、红线 |

- 「综合概述」只写文件夹级共性：定位（覆盖哪类文件、属于哪一层）、公共逻辑（共享流程 / 数据流 / composable / store / 接口）、局限（本篇不覆盖的内容，并链接兄弟文档）；不重复模块 README 的整体机制。
- 「注意事项」只写跨文件风险：事务顺序、撤销登记、鉴权挂载、公共接口变更影响、产物顺序、环境依赖等；单个文件自己的注意点留在该文件条目里；没有跨文件风险就不加这一节。
- 单文件、纯清单篇目可只保留目录树与明细，不为结构凑数。

#### 1.2 子模块模板（模块级 README）

```text
# 模块名（`目录/`）
整体机制        ← 职责、运行方式、关键机制（跨文件部分）
文件索引        ← 目录树 + 子文档表（链接到子文档）
模块标准        ← 该层必须遵守的约束
维护入口        ← 指向本页
```

适用对象：[main-process/README.md](./main-process/README.md)、[backend/README.md](./backend/README.md)、[frontend/README.md](./frontend/README.md)、[testing/README.md](./testing/README.md)。

#### 1.3 专题类模板

```text
# 专题名
## 本篇涉及的文件                          ← doc-trees.mjs 生成
## 整体设计 / 专题总览                     ← 设计 / 规范类用前者，机制 / 测量 / 流程类用后者
## 详细设计 / 详细说明                     ← 按子主题分组，不按文件罗列
## 验证与注意事项
```

- 实现位置就近写进对应子主题，文末不再放全量索引表；细则见 [topics/README.md](./topics/README.md)。
- 分层文档只写清单与标准，跨层机制写进 `topics/`，同一件事只写一遍。

### 2. 写作规则

#### 2.1 词语与链接规则

- **所有代码文件引用都写成 Markdown 链接**（路径相对当前文档所在目录），不只写文件名；函数名、常量、IPC 通道等仍用反引号。
- **英文代码标识就在原处配中文说明**：首次出现时紧跟括号写清含义（如 `data-theme`（主题标识）、`applyTheme()`（应用主题函数））；同一文档重复出现可简化。不要集中做英文对照表，读者应当在该标识出现的同一句里就能看到中文。代码围栏外的正文行若出现反引号标识，整行不能只有英文（`dependencies/licenses.md` 的许可证原文豁免）。
- **书面语**：设问式与模糊表述、泛化口语动词、句尾语气词一律不用；词表见 `testjs/tools/written-style.cjs`，由 `docs:verify` 与 `units/meta/doc-written-style.test.js` 共同执行。命中后按提示改写为「动作 / 设计理由 / 校验项 / 标准」等具体说法。
- **字段标签统一加粗**：条目内的「定位」「对外接口」「内部实现」「使用方」「入参」「校验」「撤销」等标签写成 `**定位**：` / `**对外接口**：`，全文一致。
- **模块之间与文末都加分隔线**：每个 `##` 模块（第一个除外）之前空一行、写 `---`、再空一行；文件末尾也以空行 + `---` 收尾。由校验脚本检查。
- **前端组件的「对外接口」不能只列名字**：`props` / `emits` / `slots` / `expose` 每个都要用中文说明用途，`props` 标默认值，`emits` 标 payload 形状；内部实现只写会影响外部行为的交互机制（滚动、键盘/IME、拖拽、时序、清理），纯展示组件可只写定位、接口与使用方。示范见 [components/ai.md](./frontend/components/ai.md) 的 `AiComposer`。
- **后端路由写「处理标准」，不写源码翻译**：每个接口至少写方法 / 路径 / 职责；写操作标注「涉及的表 / 是否登记撤销」。复杂接口（注册登录、导出恢复、加密转换、AI、撤销等）按「入参校验 → 写表与事务 → 撤销 → 副作用 → 失败与局限」展开；跨层机制只给链接，不逐行解释源码。示范见 [backend/routes.md](./backend/routes.md) 的 `POST /register`。
- **内容须与源码一致**：无法从源码确认的内容不写入。

#### 2.2 图表规则

- **流程图统一用 Mermaid**：流程、时序、架构关系写成 ` ```mermaid ` 代码块（GitHub 在 README / Issue / PR / Wiki 中原生渲染），图内节点文字用中文；每张图前后保留一句中文说明，保证在不支持 Mermaid 的渲染器（终端、部分简易预览器）里仍能读懂主干。
- **跨文件篇目开头画「本篇涉及的文件」目录树**：只列本篇涉及的代码文件，从仓库根目录一路画到文件；单文件篇目同样从仓库根画到该文件。由 [`doc-trees.mjs`](../../testjs/tools/doc-trees.mjs) 生成，标记 `<!-- doc-tree:start/end -->` 之间可重复刷新。
- **目录树、组件层级清单用等宽文本树**：Mermaid 没有目录树类型，硬画可读性更差。

---
## 二、文档更新

### 1. 文档更新流程

**维护标准**：

- 新增、改名、删除文档时**必须**同步更新 [README.md](./README.md) 的目录与交叉链接，不留死链；尚未创建的文档只写路径并标「规划中」，不加链接。
- 跨层标准变更（IPC 通道名、HTTP 路由、安全通道协议）需要三层文档同批更新。
- 依赖增删要同步 `dependencies/`；新增测试脚本要同步 `testing/`；细节口径分别以各包 `package.json` 与 `testjs/README.md` 为准。
- 新增/删除/移动代码文件后重跑 `node testjs/tools/doc-trees.mjs`，刷新各篇「本篇涉及的文件」树。
- 用户手册的写法与维护另见 [user-doc-verification.md](user-doc-verification.md)。

**执行顺序**：

1. **改代码前**：在 `doc/README.md` 目录里找到对应文档，先读现状。
2. **改代码后**：按下方映射表更新文档的清单 / 标准；新增、删除或移动代码文件后，跑 `node testjs/tools/doc-trees.mjs`。
3. **跑校验**：`npm run docs:verify`；失败项会直接指出「哪个文件未覆盖 / 哪个路由缺 / 哪个依赖版本不符」。若是数量类计数漂移，先跑 `npm run docs:sync` 按源码现算值改写（`--dry` 可预览），再复检。
4. **补叙述**：行为、时序、注意事项这类内容人工补（脚本不管）。
5. **记账**：在「维护记录」追加一行日期 + commit + 改动内容。
6. **提交前**：`npm run docs:verify` 必须为 0；建议接入 CI 或 pre-push。

### 2. 文档更新映射表

| 改动类型 | 需同步更新 |
| --- | --- |
| 新增/删除/改名 `.vue` 组件 | `frontend/components/<对应子页>.md` + `components/README.md` 索引 |
| 新增/删除页面或页面拆分模块 | `frontend/views.md`、`frontend/README.md` 路由表与目录树 |
| 新增/删除 composable 或改返回字段 | `frontend/composables.md` |
| 新增/删除 util、指令、样式 | `frontend/misc.md` |
| 新增/删除后端路由或改方法/路径 | `backend/routes.md`（接口表）+ `frontend/views.md` 接口列 |
| 新增/删除 service、改导出 | `backend/services.md` |
| 改表结构、连接/密钥策略 | `backend/data-layer.md`、`topics/security.md` |
| 新增/删除主进程模块、改 IPC 通道 | `main-process/README.md`（模块表 + 通道）+ `topics/security.md` |
| 改打包/裁剪/双通道 | `topics/build-and-branches.md`、`dependencies/desktop.md` |
| 改主题、令牌、夜间配色、图标、排版、弹窗或动效 | `topics/design-and-interaction.md`；主题文件清单同步 `frontend/misc.md`，组件标准同步 `frontend/components/` |
| 改启动流程/内存口径/优化 | `topics/performance.md` |
| 新增/升级/删除依赖 | `dependencies/`（含 `licenses.md` 与 `licenses/*.txt`） |
| 新增测试/探针/工具 | `testing/` 对应子页 |
| 改 AI 工具、读写表白名单、子代理 | `topics/ai.md`、`backend/routes.md` |
| 改启动顺序、打包步骤、握手流程、主题切换时序 | 对应文档里的 Mermaid 图（`flowchart`（流程图）/ `sequenceDiagram`（时序图））+ 图下文字说明 |
| 改环境变量、端口、启动脚本 | 根 `README.md` |
| 搬迁文档目录（如把开发文档移入 `doc/development/`、新增 `doc/user/`） | `doc/README.md` 索引、根 README 文档入口、`docs-verify.mjs` 里 `DOC_DIR` 的子路径前缀；移动后必须重算相对链接并跑一次校验 |
| 新增/删除/移动代码文件（目录调整、文件改名） | 对应文档条目 + `testing/tools.md`（若动的是工具脚本）；跑 `node testjs/tools/doc-trees.mjs` 刷新篇首目录树 |

---
## 三、文档校验

### 1. 可信度说明

| 层      | 内容                                                                 | 证明方式                                                       | 现状                   |
| ------ | ------------------------------------------------------------------ | ---------------------------------------------------------- | -------------------- |
| A. 事实层 | 文件是否存在、组件/页面/composable 清单、HTTP 路由、依赖版本与许可、关键计数、IPC 通道、npm 脚本、环境变量 | `npm run docs:verify`（机器，可复现）                              | 全绿                   |
| B. 标准层 | Props / Emits / 导出函数名 / 返回字段 / 默认值 / 调用方                           | 源码抽取 + 手动比对（`defineProps`、`module.exports`、`return {...}`） | 已逐个核对，脚本未覆盖          |
| C. 叙述层 | 实现理由、问题成因、时序 / 范围                                                  | 只能手动阅读源码与历史记录                                              | 按模块逐步核对，仍有不足（见第 3 节） |

**说明**：A 层可被机器证明；B 层是「抽取值 + 抽查」；C 层是「手动判断」，受到体量和更新周期的影响不能保证 100%与源码的情况相同，如果遇到文档和源码冲突的情况，请按照源码为准。

### 2. 自动化校验

```powershell
npm run docs:verify            # 30 类校验；失败退出码 1
npm run docs:sync              # 数量类计数按源码现算值改写（只改数字；--dry 预览）
node testjs/tools/docs-verify.mjs --json   # 机器可读
```

`docs-verify` 读源码 / 读配置，**不修改任何文件**；`docs:sync` 是唯一会写文档的脚本，且只改数量类计数里的数字。

#### 2.1 格式自动化校验（8 类）

| 校验项 | 检查内容 |
| --- | --- |
| 文档内部链接 | 80 份（`doc/` 下 79 份 + 根 README）的相对链接目标都存在 |
| Mermaid 图结构 | 代码块围栏成对；` ```mermaid ` 块首行必须是 GitHub 支持的图表类型；图内必须有中文节点文字 |
| doc-tree 结构 | 31 份文档的篇首树：标记成对、缩进合法、树内路径真实存在 |
| 文档书面语 | 词表见 `testjs/tools/written-style.cjs`：通用口语词、开发文档专用词、句尾语气词；命中 0 处 |
| 英文标识配中文 | 代码围栏外正文行带反引号时必须同行出现中文；`licenses.md` 豁免 |
| 字段标签加粗 | 固定标签必须是 `**定位**：` / `**对外接口**：` 形式 |
| 模块与文末分隔线 | 每个 `##`（除首个）前、以及文件末尾，都必须有一行 `---` |
| 用户手册结构 | 32 篇必须依次是 `## 前言` / `## 具体方法` / `## 相关篇目` / `## 维护记录`；前言三行齐全，块间与文末有 `---`，维护记录含版本/改动列 |

#### 2.2 内容一致性校验（22 类）

| 校验项 | 覆盖对象 |
| --- | --- |
| 源码覆盖（7 类） | 组件 81、页面 22（含拆分模块）、composable 29、utils 50、后端 121、主进程 39 + `inno/` 与安装器素材、构建配置 5 个，逐个在文档中出现 |
| 路由校验 | `routes/**` 实际注册的 228 条 `METHOD path`（含 `historyRoutes` 工厂） |
| 依赖校验 | 40 个直接依赖的名称 / 声明版本或安装版本 / 许可证标识 |
| 关键计数（9 类） | 组件 81 / 组合式 29 / utils 50 / `main.*.js` 24 / 后端依赖 12 / 页面 15 / 导出表 20 / 单元测试文件 97 / 后端路由 228，与源码统计比对（口径集中在 `testjs/tools/docs-counts.mjs`，`docs:sync` 共用） |
| npm 脚本 | 24 个脚本全部在根 README 出现 |
| 环境变量（2 类） | `.env` 键在 README 有说明；文档声明的 7 个运行时变量在源码里确实被 `process.env` 读取 |
| IPC 通道 | `ipc-channels.json` 的 82 个通道全部写入文档 |
| 用户手册索引 | `doc/user/` 32 篇（除 README）全部写入 `user/README.md` |
| 工具脚本覆盖 | `testjs/tools/` 20 个脚本全部写入 `testing/tools.md` |
| 测试脚本覆盖 | `testjs/units`、`behavior`、`smoke`、`probe` 共 180 个脚本全部写入 `testing/` 对应子页 |

### 3. 自动化校验的不足和注意事项

- 只证明**结构与清单**正确，不保证**叙述性描述**（例如某个函数的重试时机）准确。
- 新增/删除文件、新增路由、升级依赖后必须重跑；脚本失败会以非 0 退出码阻断。
- 发现的文档错误应当**同时修脚本覆盖不到的地方**（人工复核叙述），脚本只保证不再漂移。

| 位置 | 情况 | 后续动作 |
| --- | --- | --- |
| `backend/routes.md` 处理要点 | 路径/方法已对齐源码；**每个 handler 的校验顺序**是归纳描述 | 需要时按单接口深读 |
| `frontend/components/*` 内部函数 | Props/Emits 为源码抽取；内部行为部分是人工总结 | 改动这些组件时一并补充 |
| `testing/probe.md` | 用途按脚本名与 README 归纳，未逐个读文件头 | 需要复跑某探针时以文件头为准 |
| `topics/performance.md` | 数值是**历史实测**，本次未复测 | 改性能相关代码后跑 `testjs/probe` 更新 |
| `topics/design-and-interaction.md` | 设计取舍来自 CSS 注释与源码，动效时长按源码抄录；**没有截图视觉回归** | 改主题/动效后人工看一遍目标主题，或补截图基准 |
| `widgets.md` | 主体沿用既有文档，本次只做链接化与失效文件标注 | 改小组件时逐段复核 |
| Mermaid 图 | 只校验围栏闭合与首行图表类型，**不校验图内语法与语义** | 改图后在 GitHub 或支持 Mermaid 的编辑器里预览一次 |
| doc-tree 目录树 | 只校验标记、缩进与路径存在，**不校验描述文字与分组是否合理** | 改篇首树的说明文字时人工看一遍 |

### 4. 维护记录

| 日期 | 基线 commit | 动作 | 结果 |
| --- | --- | --- | --- |
| 2026-11-02 | `d3ec28d`（工作区未提交） | 全量重写 + 三轮源码复核；新增 `docs-verify` 脚本 | 19 类校验全 PASS；修正路由/导出/计数/依赖版本等数十处 |
| 2026-11-02 | 同上 | 新增 `topics/design-and-interaction.md`（主题/夜间/图标/排版/弹窗/动效），同步目录与前端主题说明 | 40 份文档、0 死链；19 类校验全 PASS |
| 2026-11-02 | 同上 | 流程图改 Mermaid（三层架构、启动链路、打包流程、请求处理链、数据层链路、主题切换时序）并新增握手 / AI 对话时序图；`docs-verify` 增加 Mermaid 结构校验 | 8 张图全部通过；20 类校验全 PASS |
| 2026-11-02 | 同上 | 文档目录拆分：开发文档迁入 `doc/development/`（39 份），新建 `doc/user/` 占位；重算跨目录相对链接（文档内 822 条 + 根 README 25 条），`docs-verify` 子路径加 `development/` 前缀 | 41 份文档、0 死链；20 类校验全 PASS |
| 2026-11-02 | 同上 | 用户手册 32 篇落地（`doc/user/`）；新增 `frontend/entry.md`、`main-process/files.md`、`topics/README.md`；`docs-verify` 增加「用户手册索引 / 工具脚本覆盖 / 测试脚本覆盖 / doc-tree 结构」四项校验 | 77 份文档、0 死链；24 类校验全 PASS |
| 2026-11-02 | 同上 | 拆分 `main-process/files.md` 为 `entry.md`（`main.js`）、`modules.md`（21 个 `main.*.js`）、`root-files.md`（根文件与安装器素材）；README 索引、`docs-verify` 的 IPC/覆盖路径与 `doc-trees` 目标同步 | 79 份文档、0 死链；31 份目录树；24 类校验全 PASS |
| 2026-11-02 | 同上 | 新增「禁用词 / 英文标识配中文 / 字段标签加粗」三项校验；清理旧术语并补 `entry.md` 的标识中文说明 | 27 类校验全 PASS；禁用词命中 0，裸英文行 0，未加粗标签 0 |
| 2026-11-02 | 同上 | 维护内容归位：用户手册写法/维护标准移入 `development/user-doc-verification.md`；开发 README 只留写作规范，维护标准并入本页 | 80 份文档、0 死链；27 类校验全 PASS |
| 2026-11-02 | 同上 | 文档写作标准（5 段结构 + 附加规则）从开发 README 迁入本页 | 80 份文档、0 死链；27 类校验全 PASS |
| 2026-11-02 | 同上 | 本页按「写作标准 / 文档更新 / 文档校验」三块重组：模板拆成子文档、子模块、专题三类，校验拆成格式 6 类与内容 21 类 | 80 份文档、0 死链；27 类校验全 PASS |
| 2026-11-02 | 同上 | 新增「模块间 + 文末 `---`」规则与校验：14 个文件补模块分隔线、5 个文件补文末收尾 | 80 份文档、0 死链；28 类校验全 PASS |
| 2026-11-02 | 同上 | 用户手册 32 篇按「前言 / 具体方法 / 相关篇目 / 维护记录」重组并统一分隔线；新增用户手册结构断言、构建配置（含 `inno/`、安装器素材）覆盖与 Mermaid 图内中文校验 | 80 份文档、0 死链；30 类校验全 PASS |
| 2026-11-07 | 工作区未提交 | 启动归因与本轮优化落文档：`topics/performance.md` 补第 6 节（双峰判据、独立探针、打包实测、否掉的两项、电源事件判据）并更新前后端优化表与启动链路图；`backend/README.md` 启动时序改为让路链与首屏路由提前注册；更正 `main-process/entry.md`、`widgets.md` 的回环地址描述；`main-process/root-files.md`、`frontend/composables.md`、`topics/security.md` 补 preload 主密钥预取；同步 `doc/开发文档/优化文档.md` 的 4.3 与新增 4.6 | 禁用词 / 英文标识配中文 / 字段标签加粗 / Mermaid / doc-tree / 模块分隔线 / 死链等本轮相关校验全 PASS；「测试脚本覆盖」等既有缺口属并行会话，未处理 |
| 2026-11-09 | 工作区未提交 | 同步 11-09 相位竞态复测结论：`topics/performance.md` 第 6 节两条「仍待运行时验证」改为已验证、新增第 7 节（三包排除预连接、裸 `fetch` 早于 `listen` 的固定退避、`waitForBackendReady(1500)` 修法、7 批验证数据、645ms 新基线与未定位项），前端优化表把「回环预连接同源」改为已撤回、补「握手前等后端就绪」行并给主密钥预取加相位副作用；`frontend/composables.md`、`topics/security.md` 补配套等待与安全中性结论；`doc/开发文档/优化文档.md` 4.6 待验证清单改为已验证并新增 4.7 过程记录 | 禁用词 / 英文标识配中文 / 字段标签加粗 / Mermaid / doc-tree / 模块分隔线 / 死链等格式类校验无新增 FAIL；「组合式函数覆盖」等 5 类 FAIL 为并行会话既有缺口，未处理 |
| 2026-11-09 | 工作区未提交 | Electron 45 保留定案 + 为 46 做安全存储异步化：`main.config.js` / `main.backend.js` / `main.js` 改造后，同步 `main-process/README.md`、`main-process/entry.md`、`main-process/modules.md`、`backend/data-layer.md` 的可用性时序与方法名；`topics/performance.md` 第 7 节补 45 的 A/B 定案；`testing/units.md` 登记新增 `db-master-key.test.js`；`index.html` 作废注释清理与 `dev-vite.js` 过时注释更正 | 禁用词 / 英文标识配中文 / 字段标签加粗 / Mermaid / doc-tree / 模块分隔线 / 死链等格式类校验无新增 FAIL；「测试脚本覆盖」缺口回到基线 21；5 类 FAIL 均为并行会话既有缺口 |
| 2026-11-11 | 工作区未提交 | 审查修复台账三张卡落地并同步文档：4-11 导出 ZIP 改纯流式（`services.zipStream` 成唯一入口，`zipWriter` 只留 CRC/路径净化/加密零件），4-10 首屏分段打点（新增 `utils/perfMark.js` 与 `__perf` 传参链，`useDashboardData` 汇总一条 `[startup]`），5-3 计数单一来源（新增 `testjs/tools/docs-counts.mjs` 与 `docs-sync.mjs`，`docs-verify` 改为共用同一张表，新增 `npm run docs:sync`）；`backend/services.md`、`backend/routes.md`、`testing/units.md`、`testing/tools.md`、`frontend/misc.md`、`frontend/README.md`、`development/README.md`、根 `README.md` 同步条目与计数 | 9 类关键计数全 PASS；工具脚本覆盖 0 FAIL；npm 脚本 24 个全部写入根 README |
| 2026-11-11 | 工作区未提交 | 5-2 覆盖类缺口清零：`frontend/misc.md` 补 14 个 utils、`frontend/composables.md` 补 2 个 composable 并修正 `useSeatGrid` 旧导出叙述、`backend/services.md` 补 9 个 service 与 `sessions` 新导出、`backend/data-layer.md` 补 `schema/seatGridMigration.js`、`backend/routes.md` 补 4 条路由、`main-process/modules.md` 补 2 个模块、`frontend/components/{base,dialogs}.md` 补 `MediaViewer` 与 `ReceiptDialog`、`testing/{units,behavior,smoke}.md` 补 68 条测试脚本；重跑 `doc-trees.mjs` 刷新 30 份篇首树 | `npm run docs:verify` **33 类校验 0 FAIL**（覆盖类、关键计数、死链、禁用词、doc-tree 全绿） |
| 2026-11-11 | 工作区未提交 | §6 守卫：新增 `student-backend/schema/tableRegistry.js` 作表名唯一名单（物理表按 schema 分组 + 逻辑表 + 四份白名单），5 个调用点改为 import；`data-layer.md` 补该文件条目，`testing/units.md` 补 `architecture-guard.test.js` 行；`eslint.config.mjs` 增加业务层两条架构规则 | 后端文件覆盖 121、单元测试文件 96、测试脚本覆盖 179 均由源码现算对齐；`npm run docs:verify` **33 类 0 FAIL**；全量单测 96 文件 / 953 条全绿；ESLint 0 error |
| 2026-11-11 | 工作区未提交 | 2-3b 跨窗口登录态收口：新增 `student-frontend/src/utils/authSync.js`（按「账号 + 库 + 会话」判身份，滑动续期不算换人；换号/登出先清用户级缓存再广播 `AUTH_CHANGED_EVENT`），主窗口 / 工具箱 / 桌面组件三个入口改走 `installAuthSync`，删掉桌面组件自解析 JWT 与工具箱「只看 key 就 reset」；`frontend/misc.md`、`testing/units.md` 补条目，`lifecycle-dispose-probe.cjs` 判据改锁统一入口；另修 `PUT /api/seats` 业务校验失败回 500 的不一致（`businessRules` 抛 `ValidationError`（status=400），座位保存路由按 `err.status` 映射；`backend/services.md` 补错误语义） | utils 50、单元测试文件 97、测试脚本 180 由源码现算对齐；`npm run docs:verify` **33 类 0 FAIL**；全量单测 97 文件 / 961 条全绿；ESLint 0 error；`npm run build` 通过 |
| 2026-11-11 | 工作区未提交 | 修「值日设置弹窗重启后首次打开是空的」：父组件 `v-if="settingsMounted"` 懒挂载，而该标记在 `visible` 变 true 的同一 flush 置真 → 首次挂载时 `props.visible` 已是 true，不带 `immediate` 的 watch 一次都不跑，本地副本停在空数组；`DutySettingsDialog` 与 `DutyWeightAlgorithmDialog` 的 visible watch 补 `{ immediate: true }`；新增 `duty-settings-hydrate.test.js` 3 条（含「父组件确实懒挂载」前提断言），变异去掉 immediate 即红 | 全量单测 98 文件 / 964 条全绿；ESLint 0 error；`docs:verify` 33 类 0 FAIL |
| 2026-11-11 | 工作区未提交 | 修「主窗口改数据后桌面挂件不刷新」（用户报新增课表/值日项目挂件不动）：`desktop-layer.log` 里每次收到通知都 `Uncaught Error: scheduleDataRefresh.schedule is not a function` —— `disposables.defer()` 返回的就是调度函数本身，首版却按 `{ schedule }` 对象调用；改为 `scheduleDataRefresh(() => loadAll(), 200)`，接线测试补「禁止 `.schedule(`」断言 | 全量单测 97 文件 / 961 条全绿；ESLint 0 error |
| 2026-11-11 | 工作区未提交 | 排查「值日表怎么填都保存失败」（用户报「不支持临时学生」）：从 `backend.log` 取到 400「值日列「周一」不在设置的列名列表里」，根因是旧/扁平 `days` 被 `unpackMode` 读空 → 前端兜底造列 → 后端以设置为唯一真相拒存。保留的正确性修复：`DutyView` 设置读回后不再兜底造列、缺列出引导页，`DutySettingsDialog` 禁止日常值日保存 0 列；**旧结构兼容层经用户确认已回退**（发布前不积累兼容代码），`toModeMap`/`unpackMode`/`dutyCells` 恢复只认 `{daily,big}`，`backend.test.js` 旧口径一并还原，`duty-save-transaction.test.js` 回到 3 条 | 全量单测 97 文件 / 961 条全绿；`docs:verify` 33 类 0 FAIL；ESLint 0 error |

---
