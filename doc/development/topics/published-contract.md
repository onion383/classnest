# 已发布契约（0.1.0 起）：不可变更的标识符与变更路径

<!-- doc-tree:start -->

---

## 本篇涉及的文件

```text
classnest/
├── student-backend/
│   ├── migrations/
│   │   └── snapshot.js        # EXPECTED：32 表 / 24 索引 / 15 视图，assertConverged 的基准
│   ├── routes/
│   │   ├── account.js         # 账号备份包 bundle.json 的 version：取 backupArchive.BUNDLE_VERSION（当前 1）
│   │   └── ai/
│   │       └── mcp/
│   │           └── mcp.server.js  # 7 个 registerTool，MCP 对外工具名的唯一定义
│   ├── schema/
│   │   └── tableRegistry.js   # ALL_PHYSICAL（32 张物理表）、HISTORY_VIEWS
│   ├── services/
│   │   └── backupArchive.js   # BUNDLE_VERSION（bundle.json 包版本，当前 1）；manifest.json 不带版本号
│   └── utils/
│       └── json.js            # JSON_VERSION：11 个 JSON 列各自的内部结构版本
```
<!-- doc-tree:end -->

> **状态：手写快照（2026-12-11）。**
> 计划改为生成物：以 `tableRegistry.js` 的 `FROZEN_V1` 为唯一源，由 `testjs/tools/frozen-contract-doc.cjs` 生成本文，
> 并在 CI 以 `--check` 阻止「代码已改而本文未重新生成」的提交。**在该机制落地之前，修改结构必须同时修订本文**：
> 与代码不一致的清单比缺失清单更具误导性。
>
> 取数口径：`snapshot.js` 的 `EXPECTED`（32 表 / 24 索引 / 15 视图）、`tableRegistry.js` 的 `ALL_PHYSICAL`、
> `mcp.server.js` 的 `registerTool`、`backupArchive.js` 的 `BUNDLE_VERSION`（包，当前 1）、
> `utils/json.js` 的 `JSON_VERSION`。`manifest.json` 不带版本号，其字段布局由 `verifyManifest` 逐项校验。

---

## 本篇的定位

机器校验只能判定违规事实，无法覆盖以下三类判断，而这三类正是实际执行中最先遇到阻碍的地方。

| 判断类型 | 对应章节 |
|---|---|
| 新增表、列、视图、工具的可接受范围 | 第二节 |
| 重命名与类型变更的执行路径 | 第四节（**AI 协作最需要此节**：仅有失败断言、没有合规路径时，改动容易转向修改断言或删除列） |
| 禁止项的来历与理由 | 第三节「理由」列 |

---

## 一、契约本体

### 1.1 物理表（32 张）

「物理表」指在 SQLite 中实际存在的 `CREATE TABLE`；视图不计入，见 1.2。

| 域 | 表 |
|---|---|
| 账号与权限（4） | `users`、`access_log`、`mcp_tokens`、`mcp_proposals` |
| 学生与班级组织（6） | `students`、`cadres`、`cadre_members`、`groups`、`group_members`、`group_dimensions` |
| 成绩与日常事务（6） | `score_records`、`fee_records`、`leave_records`、`activities`、`countdowns`、`import_batches` |
| 座位 / 值日 / 日程（4） | `seat_slots`、`duty_slots`、`schedule_slots`、`semesters` |
| 相册（3） | `albums`、`album_photos`、`album_scan_tasks` |
| AI 配置（4） | `ai_settings`、`ai_models`、`ai_conversations`、`ai_messages` |
| 撤销与历史（3） | `undo_history`、`undo_file_pending`、`domain_history` |
| 元数据与外观（2） | `table_meta`、`widget_settings` |

> 合计 32 张。表名的权威清单为 `tableRegistry.js` 的 `ALL_PHYSICAL`；本文与之不一致时以代码为准，并同步修订本文。

### 1.2 视图（15 个）

视图是由物理表派生的读模型，自 0.1.0 起同属契约：删除视图将导致用户端已存在的旧库在下次启动时结构对账失败。

| 组 | 视图 |
|---|---|
| 座位（5） | `seat_layout`、`seat_template`、`seat_weight`、`seat_draft`、`seat_draft_master` |
| 值日（5） | `duty_layout`、`duty_template`、`duty_weight`、`duty_settings`、`duty_draft` |
| 日程（2） | `schedule`、`master_schedule` |
| 历史（3） | `schedule_history`、`duty_history`、`seat_history` |

> 权威清单为 `migrations/snapshot.js` 的 `EXPECTED.views`。
> `tableRegistry.js` 的 `HISTORY_VIEWS` 仅含 3 个 `*_history` 视图，并非视图全集；以其校验 15 个视图将直接失败。

### 1.3 中文业务列（39 个，6 张表）

中文列名同时承担三种对外表现：导出 xlsx 的表头、AI 读表的字段名、用户界面可见的文字。修改列名即同时改变这三处。

| 表 | 中文列（个数） |
|---|---|
| `students` | `学号` `年级` `班级` `姓名` `年龄` `家长联系电话` `学生联系电话` `备注`（8） |
| `fee_records` | `收支编码` `收支类型` `收支金额` `收支时间` `备注` `收据`（6） |
| `leave_records` | `姓名` `类型` `开始时间` `结束时间` `家长联系电话` `学生联系电话` `状态` `返校时间` `备注`（9） |
| `score_records` | `姓名` `学号` `类型` `项目` `分值` `原因` `加分时间` `成员数`（8） |
| `activities` | `时间` `主题` `地点` `简介` `参与人员`（5） |
| `countdowns` | `名称` `截止日` `包含这一天`（3） |

> 合计 39。其余业务列使用英文名（`id`、`position`、`kind`、`status`、`created_at`、`student_id`、`group_name` 等），
> 同样受契约约束。本文单列中文列，原因在于它们最易被视为「措辞问题」而调整。

### 1.4 MCP 工具名（7 个）

外部 AI 客户端（Claude Desktop 等）以字符串形式调用工具名，重命名将使其既有配置失效。

工具名（7 个）：`list_tables` · `read_table` · `read_doc` · `search` · `propose_write` · `propose_batch` · `get_proposal_result`

> 权威定义为 `routes/ai/mcp/mcp.server.js` 中的 7 处 `server.registerTool`。
> 代码中**不存在**集中常量，校验需先以 `MCP_TOOL_NAMES` 数组收拢工具名，否则只能依赖正则扫描源码。

### 1.5 JSON 列与内部结构版本（11 个）

标记为 JSON 的列，其值内含 `__v` 版本标记（写入时附加、读取时剥离）。新增 JSON 列**必须**在 `JSON_VERSION` 登记，否则版本号回退为 1，旧数据将按新结构解析，静默读出 `NULL`。

列名（11 个）：`settings` · `conditions` · `groups_config` · `privacy_json` · `mcp_privacy_json` · `mcp_prefs_json` · `log_json` · `class_info` · `payload` · `undo_payload` · `proposal_payload`

> **JSON 内部字段**（键名与嵌套结构）不在机器校验范围，见第六节。

### 1.6 账号备份包格式

| 部件 | 版本 | 位置 | 约束 |
|---|---|---|---|
| `bundle.json`（包身份：slug / 用户名 / 是否加密 / 钥匙包裹） | **5** | `routes/account.js` | 必须为 zip 的**首个**条目且不压缩（前端仅读开头 64KB 判断是否需口令）；升号后旧包必须在解包阶段被拒，不允许静默兼容 |
| `manifest.json`（文件清单与校验） | 无版本号 | `services/backupArchive.js` | 字段布局由 `verifyManifest` 逐项校验（缺项 / 大小 / sha256 / 未登记文件四类都整包拒绝），不单设版本号 |

---

## 二、允许新增（新增后校验须通过）

| 操作 | 校验结果 | 需同步执行的改动 |
|---|---|---|
| 新增一张表 | 通过 | ①`schema/` 建表 DDL；②`tableRegistry.js` 的 `PHYSICAL` 追加；③重新生成 `migrations/snapshot.js`（`node testjs/tools/schema-snapshot-gen.cjs`）；④补索引与文档 |
| 新增一列（中文或英文） | 通过 | 旧库已含该表时：**必须**追加一条带 `structure` 声明的 `STEPS`，使旧库补列；否则 `assertConverged` 将在用户端拒绝启动 |
| 新增索引 | 通过 | 同上，重新生成快照 |
| 新增视图 | 通过 | SQLite 不支持 `CREATE VIEW IF NOT EXISTS`，实现方式为「先 DROP 再 CREATE」，因此视图定义变更本身是安全的 |
| 新增 MCP 工具 | 通过 | 在 `mcp.server.js` 追加 `registerTool`，并更新 1.4 |
| 修改 JSON 列的**内部**字段 | 通过 | 该列 `JSON_VERSION` 升号，读取处兼容旧结构（`__v` 已提供标记） |
| 将表加入 `AI_SEARCH_TABLES` 等白名单 | 通过 | 同步 `AI_TABLE_DOMAINS`，否则 AI 写入后界面不刷新 |

**判据**：只增不减、只加不改，校验恒为通过。

---

## 三、禁止改动（改动后校验必失败）

| 禁止操作 | 理由 | 违规后的实际后果 |
|---|---|---|
| 删除已发布的表 | 用户端旧库仍保留该表，代码不再引用，相关数据成为孤立记录 | 校验失败；绕过校验后该部分数据无法读出，且不产生错误提示 |
| 删除列 | 同一理由 | 同上 |
| 修改列名 | 列名属**存储层**标识，非显示层；旧库数据挂在原列名下 | 旧库在该列读出 `NULL`，无错误提示；导出 xlsx 表头随之改变，易被误判为数据丢失 |
| 修改列类型 | SQLite 类型约束宽松，修改声明不报错，但会改变比较与排序行为 | 排序与筛选结果改变，且难以复现定位 |
| 修改 MCP 工具名 | 外部客户端配置中保存的是字符串 | 外部调用返回工具不存在 |
| 修改中文列名 | 同时承担导出表头与 AI 字段名两种身份 | 历史导出文件与既有 AI 提示词中的字段名失配 |
| 修改备份包版本号而不拒绝旧包 | 见 1.6 | 旧包可被部分读出，恢复出的库缺字段且无提示 |

> **「只加不改」的来历**：0.1.0 之前，结构演进依赖「每次启动按最新 schema 重建」，因此不存在「旧库」这一状态。
> 发布之后，用户端出现按旧结构建立的库，代码不得再假设库结构与当前版本一致。

---

## 四、改名与换类型的唯一路径

重命名、拆分、合并一律按以下三步执行，不得直接改动。

以 `score_records` 的中文列 `原因` 更名为 `加分原因` 为例：

1. **新建**：在 `schema/` 中新增 `加分原因` 列，原列保持不变。
2. **写迁移**：在 `migrations/index.js` 的 `STEPS` 追加 `{ version: N, name: 'score-records-reason-rename' }`，于 `data(db)` 中将原列值写入新列：

   ```js
   data(db) {
     db.prepare('UPDATE score_records SET 加分原因 = 原因 WHERE 加分原因 IS NULL').run()
   }
   ```

   带 `data()` 的步骤自动单独开启事务；失败时整批回滚，下次执行从该步骤重新开始。**因此数据迁移步骤必须可重复执行**：先判断目标状态，再写入。
3. **保留至下一个大版本**：原列 `原因` 至少保留至下一个大版本（0.2.0 → 0.3.0 的跨度）方可删除。删除同样通过迁移步骤完成，且须先确认无代码引用。

同一路径适用于：表重命名（新建表并迁移数据）、列类型变更（新建列并在转换后写入）、表拆分与合并。

> **禁止项**：直接执行 `ALTER TABLE RENAME COLUMN`。SQLite 支持该语句，但旧库数据、已导出的 xlsx 表头、
> AI 提示词中的字段名、撤销记录中的字段名四处将同时失配，且仅第一处会产生错误。

---

## 五、校验失败信息的判读

校验落地后（`testjs/units/backend/frozen-contract.test.js`），失败信息将直接指出缺失的标识符，并附本文路径：

```text
已发布表被删除/改名：activities
→ 允许新增，禁止删除或改名；重命名须采用「新建列 + 迁移数据」路径，见
  doc/development/topics/published-contract.md
```

判读顺序：

1. **区分「缺失」与「多余」**：缺失表示删除或改名（违规）；多余表示新增（合规，需同步修订本文）。
2. **误报排查**：若 `ALL_PHYSICAL` 中的表名书写有误，重新生成 `snapshot.js` 后会出现差异；先执行 `node testjs/tools/schema-snapshot-gen.cjs` 查看 diff。
3. **合规改名**：见第四节。

---

## 六、不在机器校验范围

| 项 | 不可校验的原因 | 替代办法 |
|---|---|---|
| JSON 列**内部**字段名与嵌套 | 值为不透明字符串，仅能依靠 `__v` 版本标记 | 修改结构时 `JSON_VERSION` 升号，读取处保留旧分支 |
| 数据目录布局（`core` / `content` / `cache` / `logs`） | 属文件系统布局，不存于库内 | 变更时保留旧路径读取分支，并在 [security.md](./security.md) 第 5 节同步 |
| 密码哈希格式与恢复词派生 | 属安全实现细节，变更后旧账号无法登录 | 同上：保留旧格式校验分支 |
| 导出 xlsx 中表头以外的呈现（列宽、顺序） | 属显示层，不影响数据 | 无需校验，变更前需评估用户既有习惯 |
| 前端组件名、路由路径、IPC 通道名 | 各有独立校验（组件覆盖、通道同源） | 见 [testing/units.md](../testing/units.md) |

---

## 变更记录

| 日期 | 改动 |
|---|---|
| 2026-12-11 | 首版（手写快照），对应 0.1.0 待发布状态 |

---

## 相关文档

- 结构演进与迁移机制：[`migrations/`](../../../student-backend/migrations/) 与 [data-structures-and-algorithms.md](./data-structures-and-algorithms.md)
- 数据位置与备份：[file-structures.md](./file-structures.md)、[security.md](./security.md)
- 单测组织与判据写法：[testing/units.md](../testing/units.md)

---
