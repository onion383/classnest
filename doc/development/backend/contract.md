# 已发布契约（`CONTRACT`）

> 代码：[`schema/tableRegistry.js`](../../../student-backend/schema/tableRegistry.js) · 守卫：[`testjs/units/backend/contract.test.js`](../../../testjs/units/backend/contract.test.js)

## 概述

自 0.1.0 发布起，用户本机已存在实际数据。此后若删除数据表、重命名中文列或变更 MCP 工具名，将导致旧库数据无法读取、外部客户端既有调用静默失效，且不产生任何报错。

为此，`schema/tableRegistry.js` 以常量 `CONTRACT` 记录该版本的结构快照，由 `testjs/units/backend/contract.test.js` 校验。校验方向为单向：**允许新增，不允许删除或重命名**。

---

## 冻结范围

| 类别 | 数量 | 校验来源 | 变更后果 |
| --- | --- | --- | --- |
| `tables` | 32 张物理表 | `migrations/snapshot.js` 的 `EXPECTED.tables` | 旧库数据即存于该表 |
| `views` | 15 个视图 | `EXPECTED.views` | AI 与撤销均按视图名读写，改名即中断 |
| `chineseColumns` | 39 个中文列（`表.列`） | `EXPECTED.tables` 中的非 ASCII 列名 | 旧库数据存于原列名之下 |
| `mcpTools` | 7 个 MCP 工具名 | `mcp.server.js` 中实际的 `registerTool('…')` | 外部客户端脚本静默失效 |
| `backup` | 包 v1 | `backupArchive.BUNDLE_VERSION` | 用户持有的旧备份包无法读取 |

`EXPECTED` 已由 `npm run check:schema` 对真实建库结果做双向核对，因此契约测试无需连接数据库：

```text
DDL（schema/*.js） ──check:schema──> EXPECTED ──contract.test──> CONTRACT
```

---

## 变更规则

1. **允许新增，不允许删除。** 测试断言为「清单中的每一项在当前结构中仍然存在」，即 `contract ⊆ current`，而非相等。若写成相等，每次正常新增数据表都需修改测试，久而久之测试将被习惯性修改，守卫随之失去意义。
2. **各项均以字面量逐条书写。** 不得写作 `[...ALL_PHYSICAL]`：该写法以自身校验自身，删除数据表时 `PHYSICAL` 与清单同步减少，测试恒为通过。
3. **每次发版更新 `version` 与 `frozenAt`。** 清单是当前版本的完整快照，而非相对上一版本的增量，因此不存在 `FROZEN_V1` 与 `FROZEN_V2` 并存的情形。

---

## 常见场景

| 需求 | 改动位置 | 预期结果 |
| --- | --- | --- |
| 新增数据表（如 `exams`） | 编写 DDL → 重新生成 `EXPECTED` → 加入 `CONTRACT.tables` | 通过 |
| 新增列（如 `students.是否住校`） | `ALTER TABLE ... ADD COLUMN` → 更新 `EXPECTED` → 加入 `CONTRACT.chineseColumns` | 通过 |
| 新增 MCP 工具 | 调用 `registerTool('…')` → 加入 `CONTRACT.mcpTools` | 通过 |
| 新增索引或视图 | 同上，并同步 `CONTRACT.views` | 通过 |
| 删除数据表、删除列、重命名列、重命名工具 | 见下 | 校验失败 |

确需删除或重命名时（情形罕见，但需保留处理路径）：

1. 编写迁移：先建新列，迁移数据，**旧列在本版本内保留**（本版本只增不改）；
2. 隔一至两个版本，确认已无回退需求后，在迁移中执行 `DROP COLUMN`，并从 `CONTRACT` 中移除；
3. 提升备份包的 `MIN_VERSION`：不再接受旧包，并明确提示用户「请用新版重新导出」。

该策略的代价是列会逐步累积；其收益是旧用户数据在任何版本升级后都不会变成空白。

---

## 报错含义

```text
以下表在契约里冻结过，但当前结构里已不存在：activities
```

该表已被删除或重命名。若为重命名，应将 `CONTRACT.tables` 恢复为原名称，或按上节三步处理。

```text
以下中文列在契约里冻结过，但当前结构里已不存在：activities.主题、activities.时间
```

该列已被重命名或删除。中文列名即用户所见的数据字段，变更后旧库数据将无法读取。

```text
以下工具名在契约里冻结过，但当前没有注册：read_doc
```

`mcp.server.js` 中的 `registerTool` 名称已变更。外部客户端按原名称调用将失败。

---

## 自检方法

```bash
# 正常运行（应 7 条全部通过）
export PATH="/d/software/nodejs:$PATH"
node testjs/run-units.js --only=backend/contract
```

反向验证一：在 `CONTRACT.tables` 中追加一个不存在的 `exams`，执行上述命令，应报告该表已不存在。

反向验证二：删除 `EXPECTED.tables` 中的 `activities` 整段（模拟删表后重新生成快照），执行上述命令，应同时报告数据表与中文列两处失败。

反向验证完成后应还原改动，不得将变异留在工作区。

---

## 五处易错点

1. **`[...ALL_PHYSICAL]` 属于自证式守卫**：删除数据表时两侧同步减少，测试恒为通过。必须逐条书写 32 个字面量。
2. **15 个视图的校验来源不是 `HISTORY_VIEWS`**：该常量仅含 3 张历史视图，以其校验 15 个视图将失败 12 条，应使用 `EXPECTED.views`。
3. **中文列不得写作裸列名**：裸列名（如 `'主题'`）在「表.列」集合中永不匹配，等同于未冻结。测试同时断言每一项确为「表.列」形式，且其所属表存在于 `tables`。
4. **`backup.bundle` 为 1，而非 5**：版本号已归零至 v1 基线。测试读取 `BUNDLE_VERSION` 常量比对，不写死数字。
5. **不得为便于测试而改动业务文件**：MCP 工具名由测试静态扫描 `registerTool('…')` 取得，无需在 `mcp.server.js` 中导出常量。

---

## 守卫范围之外

- **JSON 内部结构**：`utils/json.js` 的 `__v` 已承担版本标记（写入时自动附加、读取时自动剥离），无需另建机制。
- **数据目录布局与密码哈希算法**：仅能依靠「变更时保留旧分支」处理。
- **迁移本身是否可执行**：由 `migration-engine.test.js` 负责，本守卫仅关注名称是否存在。

_最后核对：2026-12-12，对应 `CONTRACT.version = 0.1.0`。_

---
