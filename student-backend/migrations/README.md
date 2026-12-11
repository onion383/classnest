# 数据库迁移体系

打开每个库时跑一遍版本链：`user_version` 只前进不后退，账本 `schema_migrations` 记下跑过哪些。
设计依据见 `doc/开发文档/数据迁移体系-设计草案.md`（不入库）。

> **本文在 2026-12-11 更新。** 早先这里写着「预置件，尚未接入、STEPS 是空数组」——那段已经过期：
> 现在 `dbManager.conn.js` 打开班级库、`dbManager.base.js` 打开索引库时都在调 `runMigrations`，
> `STEPS` 有 v1 基线。照着旧文去「接入」会做出第二套调用。

## 现在的库是什么状态

第一版还没发出去，所以没有历史包袱：`schema/schema.*.js` 直接按**最终形态**建表，
原来散在各处的 `if (cols.has(...)) ALTER TABLE` 已经删掉，补列统一交给 `converge`。

库结构版本与包格式版本两套编号都归在 **v1 基线**（发布前归零，没有正式用户库）：
当前 `STEPS = [v1]`，只做「账本记一行 + `user_version = 1`」。

**发布之后新增步骤从 v2 起，已记账的步骤不许再改**（见下方硬规矩 2）。

## 里面都是什么

| 文件 | 职责 | 会被谁调用 |
| --- | --- | --- |
| `index.js` | 运行器：版本闸门、备份、跑步骤、保底、终检。`STEPS` 目前只有 v1 基线 | `dbManager.conn.js`（班级库）、`dbManager.base.js`（索引库） |
| `ledger.js` | 账本表 `schema_migrations` 的读写、脚本指纹 `checksum` | `index.js` |
| `converge.js` | 结构对账（`diffSchema`）、自愈（`converge`）、终检（`assertConverged`） | `index.js`、体检脚本 |
| `snapshot.js` | 结构清单 `EXPECTED`：32 张表 / 258 列 / 24 索引 / 14 视图。**脚本生成，不要手改** | `index.js`、体检脚本 |
| `README.md` | 本文 | — |

目录外还有两个工具（放在 `testjs/tools/`，因为它们属于开发期，不属于运行时）：

| 工具 | 干什么 |
| --- | --- |
| `schema-snapshot-gen.cjs` | 空库跑一遍真实建表，重新生成 `snapshot.js` |
| `schema-drift-check.cjs` | 空库跑建表，和 `snapshot.js` 对账，有差异退出码 1 |

```bash
node testjs/tools/schema-snapshot-gen.cjs   # 改了 schema 之后重跑
node testjs/tools/schema-drift-check.cjs    # 体检：清单和建库结果一致吗
```

## 一条步骤长什么样

`index.js` 里的 `STEPS` 是唯一要手写的地方。**每一条只声明它自己那一版新增的东西**，
绝不引用「当前全量清单」——否则半年前的第 7 条会用今天的清单跑，源码没改、checksum 也不报，
但语义已经漂了。

**碰业务表结构的步骤一律写 `data` 并自检表在不在，不要写 `structure`。** 原因见硬规矩 1。

```js
// 加一列（唯一推荐的写法）
{
  version: 2,                       // 整数，与 user_version 同口径
  name: 'students-show-column',     // 账本里给人看，写完别再改
  data(db) {
    if (!db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'students'").get()) return
    const cols = new Set(db.prepare('PRAGMA table_info(students)').all().map((c) => c.name))
    if (cols.has('是否住校')) return        // 必须幂等：靠列集合判断，不靠版本号
    db.exec("ALTER TABLE students ADD COLUMN 是否住校 TEXT NOT NULL DEFAULT ''")
  },
}

// 搬数据：认数据特征，不认版本号
{
  version: 3,
  name: 'seat-grid',
  data(db) {
    if (!db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'seat_slots'").get()) return
    const rows = db.prepare('SELECT kind, seats, types FROM seat_slots').all()
    for (const r of rows) {
      if (isFullMatrix(r.types)) continue
      rewrite(r)
    }
  },
}
```

`structure` 字段仍然支持（值要写成 ADD COLUMN 能直接用的定义片段：类型 + `NOT NULL` + `DEFAULT`），
但它只在「每个库都一定有这张表」时才安全。**索引库里没有任何业务表，所以现实里用不到它。**

## 版本号为什么是整数

草案里写的是 `'0002'` 这种字符串，那是**文件名**给人看的顺序。落库时用的是数字部分，
因为 SQLite 的 `user_version` 是库头里一个 32 位整数，存不了字符串。

```
文件名 0002-mcp-privacy.js  →  { version: 2, ... }  →  PRAGMA user_version = 2
```

## 什么时候跑

**打开某个库的那一刻，而且只在那里。**

| 库 | 时机 | `expected` |
| --- | --- | --- |
| 账号索引库（`index.db`） | 应用启动时，`ensureIndex()` 之后 | `null`（没有业务表，不做保底与终检） |
| 班级库 | 第一次切到那个班、懒打开库时 | `EXPECTED`（全量清单，保底补列 + 终检） |

**这条差异是硬规矩 1 的来源**：索引库与班级库跑的是同一条版本链，但索引库只有账本表。
`expected` 传 `null` 只跳过保底与终检，**不会跳过步骤本身** —— 步骤里写 `structure` 照样会在索引库炸。

不要放在写请求路径（半路失败会留下改了一半的业务表）、退出路径（用户可能强杀）、
定时器里（跑的时候另一个窗口正在读）。

## 结构自愈能做什么、不能做什么

`converge.js` 只做三件事：补列、补索引、补视图。

| 变更 | 自愈能做 | 说明 |
| --- | --- | --- |
| 缺一张表 | ❌ 只报告 | 建表由 `schema/` 的 `CREATE TABLE IF NOT EXISTS` 负责，这里不写第二份 DDL |
| 缺一列 | ✅ `ADD COLUMN` | 定义必须是常量默认值；`NOT NULL` 必须带 `DEFAULT` |
| 缺索引 / 缺视图 | ✅ `CREATE` | 视图已存在时不会更新定义，改视图要自己 DROP 再建 |
| 多一列 | ⚠️ 只提示 | 可能是用户自定义列，也可能是清单漏登记，不当错误 |
| 改类型 / 改默认值 / 加约束 / 删列 | ❌ | SQLite 要重建整表，且无法从声明推导「哪个是对的」 |
| 搬数据 / 改 JSON 形状 | ❌ | 结构可能完全正确，对账什么都看不见 |

做不到的那两类必须写 `data(db)`。这是整套东西唯一不可替代的部分。

## 现在已经接在哪

```js
// dbManager.conn.js —— 班级库
const r = runMigrations(conn, { expected: EXPECTED })

// dbManager.base.js —— 索引库
const r = migrations.runMigrations(db, { expected: null })
```

`onProgress`（「正在升级数据 2/3」）与 `backup`（升级前备份）参数已经留好，**目前都没接**：
现在的步骤只记账，几毫秒就完，接了也是空转。等真出现「要搬几万行数据」的步骤再接。

打包验证：`migrations/` 只有在被 require 之后才会进 `app.bundle.js`。
改了迁移代码后跑一次 `npm run build:backend`，确认 bundle 里有 `schema_migrations` 字样。

## 七条硬规矩

1. **每一步都必须对索引库无害。** `STEPS` 是**全局版本链**，索引库（只有账本表、`expected=null`）
   也在同一条链上跑。碰业务表结构一律用 `data` 自检「表在不在、列有没有」，**不要用 `structure`**：
   缺表会被 `converge` 判成 blocked，错误直接抛到启动路径上。
   > 2026-12-11 实机事故：v2 用 `structure` 给 `ai_messages` 加列 → 索引库没有这张表 →
   > 「迁移 2 的结构声明无法自动执行（ai_messages：缺表）」→ 后端 5 次重连全失败、软件拒启。
2. **迁移目录里不许 `require` 业务代码。** 需要常量就冻结一份进迁移文件。
   否则 `services/` 里某个函数一改，迁移对老数据的解读就跟着变。
3. **已发布的步骤不许改。** 要改就新开一版。账本里的 `checksum` 会算 `version + name + structure + data`
   的指纹，改了会在下一次升级时直接抛错。
4. **备份只做一次，且用 `dbManager.backup.js`。** WAL 模式下自己 `copyFile` 拿到的是残缺快照。
5. **不扫目录，静态注册。** 打包成 `app.bundle.js` 后 `__dirname` 下没有 `migrations/`，
   任何 `readdir` 方案都会在发布版里失效。要加步骤就写进 `STEPS` 数组。
6. **一版一事务，`data` 单独开。** 连续的结构步骤合并成一批（省落盘），
   搬数据的各自单独开（强杀后只损失那一条，下次从它重来）。
7. **库版本高于程序版本时拒启。** 用户回退 exe、或多装一份时，这是唯一能保住数据的选择。
   **不要给这条加「自动降版本号」的后门**：库文件被旧程序打开会静默丢字段，
   开发期自己需要降级时用「备份包 + 重建」，不能靠程序退。

## 还没做的

| 事项 | 说明 |
| --- | --- |
| 单测 | 已有 `testjs/units/backend/migration-engine.test.js`（引擎六条路径）、`testjs/units/runtime/lifecycle-migration.test.js`（启动接线）、`testjs/units/ai/ai-message-page.test.js`（索引库与班级库跑同一条链、账面隔离） |
| 启动页进度 | `onProgress` 已留好，还没接到 `bootStatusText`。现在步骤只记账，几毫秒跑完，暂不需要 |
| `MIN_SUPPORTED` / `legacy/` | 主链超过 20 条时再考虑；现在只有 v1 |
| `security_version` | 密钥算法升级那条独立版本线，见草案 §10.4，不属于这个目录 |
| 备份包里的版本字段 | 老备份恢复时要按「备份里记的参数」解，不能按当前默认参数 |

## 维护动作速查

| 场景 | 做什么 |
| --- | --- |
| 加一列 | 改 `schema/` 的 `CREATE` → 重跑生成器 → 在 `STEPS` 追加一条 **`data` 自检**步骤（表在不在、列有没有）→ 跑对账 |
| 加一张表 | 改 `schema/` 的 `CREATE TABLE IF NOT EXISTS` → 重跑生成器。**不需要迁移步骤**：每次开库都会执行那条 CREATE，老库自然就有这张表 |
| 改列类型 / 删列 | 改 `CREATE` → 生成器 → 追加一条带 `data()` 的步骤（重建表搬数据）→ 跑对账 |
| 只改 JSON 形状 | 追加一条 `data()` 步骤，幂等、认数据特征，不要认版本号 |
| 清单和库对不上 | 先看是「代码漏了列」还是「清单过期」：前者改 `CREATE`，后者重跑生成器 |
