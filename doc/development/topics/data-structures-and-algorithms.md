# 数据结构与算法专题：多库、表、事务、撤销与智能排表

<!-- doc-tree:start -->
## 本篇涉及的文件

只展示本篇会讲到的代码文件；逐文件清单见 [backend/README.md](../backend/README.md) 与 [frontend/composables.md](../frontend/composables.md)。

```text
classnest/
├── student-backend/
│   ├── dbManager/
│   │   ├── dbManager.js  # 聚合入口：多库核心的导出面
│   │   ├── dbManager.base.js  # 主密钥、数据目录、密钥包裹、index 登记
│   │   ├── dbManager.conn.js  # 连接缓存、withDb 与上下文绑定、暖机、锁库
│   │   └── dbManager.account.js  # 账号与班级的定位、新建、隐私解锁
│   ├── routes/
│   │   └── undo/
│   │       ├── undo.executors.js  # 23 种撤销 type 的执行器注册表
│   │       └── undo.expected.js   # 行级撤销的前态校验
│   ├── schema/
│   │   ├── foreignKeySpec.js  # 外键声明唯一契约：10 条声明 + 2 处刻意不加
│   │   ├── tableRegistry.js   # 物理表/逻辑表/白名单唯一来源
│   │   └── schema.js          # initSchema 建表入口
│   └── services/
│       ├── writeWithUndo.js      # 写与撤销登记同事务
│       ├── undoStore.js          # 撤销记录的 SQL 出口与批量回退边界
│       ├── businessRules.js      # 跨表一致性校验入口
│       ├── studentRename.js      # 改名级联六处联写同事务
│       ├── provisionalStudents.js  # 认人单源：临时学生建档与认人不造
│       ├── sessions.js           # 会话名单（sid）与保留期、最后活动时间
│       ├── authPolicy.js         # 按账号名的登录保持天数与续期窗口
│       ├── loginThrottle.js      # 登录失败限流与锁定
│       └── recoveryKey.js        # 12 词恢复密钥与哈希校验
└── student-frontend/
    └── src/
        ├── composables/
        │   └── useSeatGrid.geometry.js  # 座位网格几何唯一来源
        ├── utils/
        │   ├── dutyPersonKey.js  # 值日格的 id/姓名统一 key
        │   ├── classScope.js     # 切班时作废 KeepAlive 视图实例的代次
        │   ├── userScopedCache.js  # 用户级缓存注册表与登录代次
        │   └── authSync.js       # 跨窗口登录态同步（账号 + 库 + 会话）
        └── components/
            └── dialogs/
                ├── SmartArrangementDialog/
                │   └── SmartArrangementDialog.pipeline.js  # 智能座位统一条件流水线
                ├── SmartGroupDialog/
                │   └── SmartGroupDialog.preview.js         # 智能分组生成预览
                └── DutyArrangementDialog/
                    ├── DutyArrangementDialog.pipeline.js   # 值日排表槽位模型与条件流水线
                    └── DutyArrangementDialog.packing.js    # 分组装箱与桶随机映射
```
<!-- doc-tree:end -->

---

## 专题总览

- **定位**：把一个账号下的多个班级库拆成五条主线——库如何定位、表如何组织、写如何保护、撤销如何回放、排表如何计算——并说明各层机制的取舍理由与相互约束。
- **边界**：逐表 DDL 与字段盘点属于《数据结构评估-文档型关系库》（不入库），文件级清单归 [backend/README.md](../backend/README.md) 与 [frontend/composables.md](../frontend/composables.md)；本篇只给跨层结论与调用链。
- **前提**：一个班级的全部数据存放在单个加密 SQLite 文件中，一个账号可以有多个班、每班一个库；主体是行式记录，座位、值日、课表是二维网格，配置是单行文档；数据量在数千行量级，使用场景是单进程桌面应用。
- **核心取舍一**：一次请求只绑定一个库。库由令牌里的 `dbSlug`（库标识）决定，经 `withDb` 写进异步上下文，不设全局当前库；跨库操作按「先主后补、失败可清扫」处理，不声称原子（见第 3 节）。
- **核心取舍二**：关系只用在真正需要约束处。10 条外键集中在学生引用、分组层级、相册、职务、AI 会话五类关系上，其余表以 JSON 文档或单例行存在，判定标准见第 1 节。
- **核心取舍三**：撤销不是事后补登。业务写与撤销登记落在同一事务，响应带回 `undoId`（撤销记录标识），从根上消除「有数据、撤销栈却没有」的窗口。
- **核心取舍四**：三个智能排表（座位 / 分组 / 值日）共享一套条件流水线：条件按列表顺序执行，越靠后越重要；差异集中在操作单元与作用域的物理含义。
- 本文结论均对应当前实现；改动相关代码后按文末「验证与注意事项」复测。

读、写、撤销、排布四条路径的分工：

```mermaid
flowchart LR
  A["前端请求"] --> B["auth 鉴权"]
  B --> C["dbManager.withDb<br/>按 slug 绑定当前库"]
  C --> D["sanitize<br/>单列形状校验"]
  D --> E["businessRules.validateRow<br/>跨表一致性校验"]
  E --> F{"读还是写"}
  F -->|读| G["slotStore.getDoc / db.prepare<br/>视图只读"]
  F -->|写| H["writeWithUndo<br/>同事务：写数据 + 撤销登记"]
  H --> I["落库"]
  I --> J["undo_history<br/>一次写一条，dir 可翻转"]
  J --> K["撤销/重做<br/>执行器按 type 分派"]
  L["智能排表三对话框"] -->|条件流水线| M["dense 空间排布 + 装箱"]
  M -->|整块快照| H
```

图中「整块快照」指排表结果以一份完整网格（某一时刻一块网格的完整值）写入，并作为一条撤销记录登记；因此一次排表在撤销面板中只占一条，回退时整体还原。

---

## 详细说明

本节按「库如何定位 → 表如何组织 → 写如何保护 → 学生引用如何统一 → 撤销如何回放 → 排表如何计算」的顺序展开，每一节先给结论，再给实现位置与失败形态。

### 1. 表的数据结构与关联

#### 1.1 三类表：语义区分与后果

库中的表按用途分为三类。这一分类不是命名习惯，而是决定了每张表能获得哪一层保护。

| 类型 | 代表 | 存储方式 | 关联方式 | 调用特点 |
| --- | --- | --- | --- | --- |
| 行式业务表 | `students`、`fee_records`、`score_records`、`leave_records` | 一行一条业务记录，列语义明确 | 外键或姓名快照 | 走通用 CRUD 与分页；`students` 另有认人单源 |
| 物理槽位表 | `seat_slots`、`schedule_slots`、`duty_slots` | 一张物理表用 `kind`（槽位类别）分多类槽位，主体是 JSON 矩阵列 | 逻辑名映射（[`slotStore`](../../../student-backend/services/slotStore.js) 的访问名），无外键 | 写入统一走 `slotStore`，逻辑名只读视图 |
| 单例文档表 | `ai_settings`、`widget_settings` | `CHECK (id = 1)`（单行约束）保证只有一行 | 无 | 整行读写，JSON 列带版本号 |

三类表的分界带来三种能力差异，后续所有机制都由这里派生：

- **行式表可以精确定位到单个单元格**。有主键、有真实列，因此撤销可以只回放一格（`cell_update`），外键与跨表校验也能覆盖到它。
- **槽位表只能整块覆盖**。网格形状随学期调整频繁变化（插走廊列、改行列数），若按行式建模会出现列数爆炸与跨行更新；改为整块 JSON 后，一次 `UPDATE` 即完成写入，原子性天然成立，代价是撤销只能整块回放（`grid_snapshot` / `grid_cell`）。
- **单例文档表没有行的概念**。撤销与读取都以整行为单位，JSON 列通过 `__v` 版本号区分形状代次（数组形态的列无法携带字段，只能靠迁移脚本判断，见文末「已知软点」）。

**实现位置**：表语义的机器口径在 [`schema/tableRegistry.js`](../../../student-backend/schema/tableRegistry.js)，建表形态在 [`schema/schema.js`](../../../student-backend/schema/schema.js)。物理表名与逻辑表名必须分开存放，混用会写到错误的表：`isKnownName`（表名判定函数）同时识别两类名字与三张历史视图，白名单中出现其他名字即视为手写副本。

#### 1.2 外键：10 条声明、5 条父子链、2 处刻意留空

[`foreignKeySpec.js`](../../../student-backend/schema/foreignKeySpec.js) 是外键声明的唯一契约，DDL、探测器与单元测试共用同一份清单。10 条声明分布在 5 条父子链上：

```text
students ─┬─ score_records.student_id
          ├─ leave_records.student_id
          ├─ cadre_members.student_id
          └─ group_members.student_id
cadres ← cadre_members.cadre_id
group_dimensions ← groups.dimension_id ← group_members.group_id
albums ← album_photos.album_id / album_scan_tasks.album_id
ai_conversations ← ai_messages.conversation_id
```

单独成文件的原因是此前清单只存在于 `schema/*.js` 的 DDL 文本中，探测代码与测试各抄一份，加外键时只改 DDL 会导致「探测报不完整、测试仍然通过」的相反结论。契约文件只放数据、不 `require` 任何模块，因此纯计算场景（探测器、单测、AI 表结构描述）引用它不会把 `db` 或 `electron` 拖进来。

三条设计约束：

- **父列固定为主键 `id`**。全库没有指向业务列的先例。引用始终是一个整数，业务字段改名不会使引用失效。
- **全部使用 `ON DELETE CASCADE`**。删除父行时级联删除子行；应用层只负责补上外键无法覆盖的 JSON 域（座位、值日、历史快照）。
- **两处刻意不加**，原因写在契约文件里，目的是让后来者先读到理由，而不是直接补一条：

  | 位置 | 不加的原因 |
  | --- | --- |
  | `cadres.parent_id` | `0` 是「无上级」哨兵（用特殊取值表示「没有」），而 `0` 不是任何 `cadres.id`；插入即违反约束。要加外键必须先把哨兵改成 `NULL`，属于数据改造 |
  | `group_members.member_name` | 这是快照列，权威引用是同表的 `student_id`；姓名在 `students` 中不唯一（同名学生合法），而 SQLite 外键要求父列为主键或唯一列 |

#### 1.3 新增一条外键的固定流程

顺序不可调换：先在 `schema/<域>.js` 写 `REFERENCES`（外键引用子句），再在契约文件登记一条，最后跑 `fk-probe` 单元测试。第三步包含「清单 ↔ DDL」双向对账，漏登记会在当场失败，而不是等到线上出现悬空引用。

### 2. 数据调用链与写保护

#### 2.1 三条路径的分层职责

三条路径的总览见「专题总览」的流程图，此处说明每一步的职责与失败表现。

- **读路径**：请求 → 鉴权 → [`dbManager.withDb`](../../../student-backend/dbManager/dbManager.conn.js)（按库标识绑定当前连接）→ 数据库代理对象转发到当前连接 → SQL 执行。
  连接按库标识绑定在 `AsyncLocalStorage`（异步上下文存储）中。未绑定库时 `current()`（取当前连接）直接抛错，而不是返回空数据——返回空数据会让「未登录访问」表现为「这个班没有学生」，与真实故障难以区分。
- **写路径**：路由 → [`sanitize`](../../../student-backend/services/sanitize.js)（单列清洗）→ [`businessRules`](../../../student-backend/services/businessRules.js)（跨表校验）→ [`writeWithUndo`](../../../student-backend/services/writeWithUndo.js)（写与登记同事务）→ 落库。
  三层的判据不同，不可互相替代：
  - `sanitize`：单列自身的形状、类型、范围（如 `seats` 必须是二维数组、金额在允许区间）。
  - `businessRules.validateRow`：这一列的内容与库中其他表是否对得上（如座位里的学生 id 是否真实存在、请假时间段是否倒置）。
  - `writeWithUndo`：写与撤销登记的原子性，不关心业务语义。
- **槽位路径**：逻辑名视图只读，写入统一走 `slotStore.getDoc/setDoc`。绕过 store 直接写 SQL 会造成两处写同一份 JSON，后写者覆盖先写者且不报错。

#### 2.2 表与调用方矩阵

评估改动影响面时，先确定一张表被谁读写。下表按业务域列出主要调用方（同一张表通常被多处共用）：

| 表 | 主要写方 | 主要读方 | 备注 |
| --- | --- | --- | --- |
| `students` | 名册 CRUD、AI 提案、临时学生建档 | 点名器候选、分组、班干部、请假/成绩对话框、仪表盘、AI 预览、数据导出 | 仅学生表使用分页，其余调用方取全量；认人统一走 `provisionalStudents`（认人单源） |
| `score_records` / `leave_records` | 各自 CRUD、导入、AI 提案 | 成绩表、请假视图、仪表盘摘要、点名候选（请假）、数据导出 | 外键指向 `students`，删学生级联 |
| `fee_records` | 班费 CRUD、导入 | 班费页、仪表盘收支摘要、导出侧 `collectReceiptGroups`（收据分组） | 收据为 JSON 列，兼容两种历史形状 |
| `seat_slots` / `duty_slots` / `schedule_slots` | `slotStore` + 整块撤销快照 | 逻辑名只读视图（`seat_layout` 等）、座位/值日/课表页、全局搜索 | `kind` 分行（current/template/draft/weight），写入一律经由 store |
| `group_dimensions` / `groups` / `group_members` | 分组管理、智能分组、AI 提案 | 分组页、班干部、智能值日（按组抽取单元） | 三层外键级联；`member_name` 是快照，`student_id` 是权威 |
| `cadres` / `cadre_members` | 班干部管理、导入 | 班干部页、搜索 | `parent_id` 无外键（`0` 哨兵） |
| `albums` / `album_photos` / `album_scan_tasks` | 相册 CRUD、扫描器、移动 | 相册页、仪表盘封面、导出 | 文件系统副作用与索引分离，删照片走回收站 |
| `ai_conversations` / `ai_messages` / `ai_settings` | AI 对话与配置 | AI 助手页 | 消息外键指向会话；配置是 `CHECK (id = 1)` 单例 |
| `undo_history` | `writeWithUndo` + 撤销执行器 | 撤销面板、访问时间线、AI 助手 | 只增改方向，用户不直接写 |
| `domain_history` | 三域快照写入 | 座位/值日指数、历史只读视图 | 按 `domain` 列区分 seat/duty/score |

#### 2.3 现状边界

- 跨库两写（账号改名、MCP 令牌）无法放进同一个事务，只能采用补偿：先写一个库，失败时反向撤销已成功的一侧。
- `students.学号` 没有唯一约束，按学号查询必须当作数组处理，恰好一条时才能确定学生；指向不存在学生的幽灵 id 统一按 400 返回，不显示为服务器错误。

#### 2.4 原子性保护的三层分界

写操作的原子性并非一层事务即可覆盖，而是按「一次操作需要跨多远」分为三层：

| 层 | 机制 | 保护范围 | 未采用更简方案的原因 |
| --- | --- | --- | --- |
| 写与登记 | [`writeWithUndo.js`](../../../student-backend/services/writeWithUndo.js) | 一次请求内：写数据与撤销登记处于同一事务（一组数据库操作的整体提交单元，任一步失败则全部回滚） | 若改为「先写数据、响应后前端再发一次登记请求」，两次请求之间崩溃或第二次失败，会留下「有数据、撤销栈没有」的状态，用户按下撤销才发现无法回退 |
| 复合动作 | `db.transaction`（数据库事务包装器） | 一个 service 内的多步写（删维度连带小组与成员、相册合并、学生级联删除） | 多步写分次提交时，中途任一步失败会留下半成品，例如成员行已删、小组行仍在 |
| 跨异步批量 | [`undoStore.js`](../../../student-backend/services/undoStore.js) 的 `SAVEPOINT`（SQLite 事务保存点） | 一次回退多条撤销记录 | `db.transaction` 是同步包装器，函数内一旦 `await`（异步等待）会在 `await` 前提交、`await` 后落库，事务边界被撕开；`SAVEPOINT` 是连接级状态，可跨 `await` 保持 |

`writeWithUndo` 的具体做法是：前端把撤销规格随写请求一起发送（`body._undoSpec`），后端在同一个事务中依次执行「写数据 → `undoStore.push(spec)` → 提交」，响应带回 `undoId`（撤销记录标识）；前端见到 `undoId` 后不再发送第二次登记请求。撤销负载仍由前端提供，因为单元格旧值、拖拽前后顺序、整块网格快照只有界面知道；后端保证的是「登记与写入共存亡」这一原子性，不猜测负载内容。

批量回退另有两处约束：

- **只接受纯数据库执行器**。`prepareBatch`（批量预检）遇到异步执行器（含文件搬移，如照片回收站、缩略图删除）时直接拒绝，提示逐条撤销。原因是文件操作无法随 `SAVEPOINT` 一起回滚，整批回滚会留下「数据库已回滚、文件已移动」的不一致状态。
- **批次之间必须串行**。`SAVEPOINT` 是连接级状态，两个并发批次会互相嵌套，`ROLLBACK TO`（回滚到保存点）可能回滚对方的写入。因此批量入口用 Promise 链串行化，并保证失败不会中断该链。

#### 2.5 四条不变式及其失败形态

上表三层机制要成立，依赖以下不变式。每条不变式都对应一类具体故障：

- **嵌套事务退化为 `SAVEPOINT`**。外层 `writeWithUndo` 已开启事务、内层 `tableService`（通用表服务）自己又开事务时，内层失败仍回滚整笔。失败形态：内层独立提交，外层后续失败只回滚外层，留下部分数据。
- **一写多登记**。一次业务写需要产生多条撤销记录时（如改职务同时改姓名与名额），规格以数组传入，全部在同一事务内登记，响应返回 `undoIds`。依赖写结果的负载由后端在同事务内用 `buildPayload`（按写结果生成负载）生成，不留跨请求窗口。失败形态：第二次登记失败，前一条记录仍在，撤销时只回退了一半。
- **规格非法不阻断业务写**。缺少 `key`（资源标识）/ `type`（撤销类型）/ `payload`（撤销负载）时按「无登记」处理并记录日志。撤销能力不应反过来导致正常写入失败，因此这里选择降级而非报错。
- **几何同源**。座位插入或删除走廊行列时，`seats` / `types` 与 `rows` / `cols` 必须在同一笔提交中写入。失败形态：几何列已更新、矩阵仍是旧尺寸，读取时按新几何裁剪矩阵，学生被静默截掉。

### 3. 多账号与多班级库

同一台机器、同一个数据目录里装着多个账号；一个账号可以拥有多个班，每个班是一个独立的加密库。本节说明「一次请求落到哪个库」如何被确定，以及跨库操作的边界。表结构见第 1 节，写保护见第 2 节。

#### 3.1 三个对象

| 对象 | 落点 | 关键字段 | 说明 |
| --- | --- | --- | --- |
| 账号 | `index.db` 的 `registry` 行 | `slug` / `username` / `wrapped_key` / `encrypted` | 账号是「在多库之间定位」的索引，不是业务表 |
| 班级库 | `core/<slug>.db` | 业务表 + `users` 副本 + 设置 | 自含：数据、设置、账号副本同库 |
| 会话 | `core/.sessions.json` 与 JWT | `sid` / `userId` / `dbSlug` | 名单在服务端，令牌只带 sid 与归属 |

- `slug`（库标识）形如 `@` 加 12 位十六进制，一个班一个；同一账号的多个班就是多行同 `username`、不同 `slug`。
- 登录保持天数按**账号名**存（`core/.auth-policy.json`），不按 `slug`：否则在班级切换器里换个班，设置会像被重置。
- 库内 `users` 表只是账号副本（新建班级时写入 `id=1`），不作为校验依据；密码与恢复词校验以账号表与库钥匙为准。

#### 3.2 一次一库：withDb 与异步上下文

- 鉴权中间件解析令牌拿到 `dbSlug`，用 `withDb(slug, next)`（按库绑定并继续）把连接放进 `AsyncLocalStorage`（异步上下文存储），后续 `db.prepare` 与各 store 都命中这个库。
- 不用全局「当前库」变量：同一进程内有多个窗口的请求、扫描子进程与后台任务并发，全局指针会被互相改写，出现「A 班读到 B 班的数据」。
- 未绑定就取连接直接抛错，不返回空结果：空结果会让「未登录访问」看起来像「这个班没有学生」。
- 连接按 slug 缓存并做 LRU（最近最少使用）淘汰；`holdConnUntilResponse`（持有连接直到响应结束）把「在用」计数延长到响应结束。`withDb` 只能看到 `next()` 的同步返回，路由还在 `await` 时计数就归零，驱逐会关掉正在使用的连接。
- 扫描子进程没有请求上下文，走 `openFile`（直接打开库文件）自开连接，不经过 `withDb`。

#### 3.3 切班：换一整套物理数据

`POST /switch-class`（切换班级）做四件事，顺序不可交换：

1. **校验归属**：目标 slug 必须登记过，且 `username` 与当前会话一致；「不存在」与「不属于自己」都回 404，避免用这个接口探测别人的班级。
2. **确认能打开**：真正打开一次目标库，失败回 409；隐私库在本次会话未解锁时回 403 并带 `CLASS_NEEDS_PASSWORD`（需要密码），前端转去要密码。
3. **同步会话名单**：把该 `sid`（会话标识）的 `dbSlug` 改成目标库。改密吊销按「用户 + 库」匹配，两边不一致会让这个 sid 在吊销时被漏掉。
4. **重签令牌**：鉴权直接用令牌里的 `dbSlug` 选库，换班只能通过新令牌表达；同时重签媒体凭据。

不吊销会话是刻意取舍：`sid` 同时绑着媒体凭据（`<img>` 的令牌用同一个 sid），吊销会让切班后图片全部裂开。

前端切班不重载页面：`classScopeKey`（班级代次）递增作废 `KeepAlive` 里的视图实例，`resetUserScopedCaches()`（清用户级缓存）清模块级缓存并递增登录代次。两者互补，只做其中一个会留下「组件仍是旧班数据」或「在途响应写回新班」。

#### 3.4 会话与凭证的时限

- 令牌只带 `sid`，服务端按 `.sessions.json` 名单校验：退出即从名单删除，原令牌下一次请求就验不过。
- 名单保留期等于该账号登录天数加 5 天。余量不是凑整：保留期必须严格大于令牌寿命，否则活跃用户会在名单被清掉那天被强制登出。
- 名单里的 `at`（最后活动时间）在每次校验时刷新，落盘节流 1 小时。若 `at` 只是登录时间，持续使用的会话会在下一次清理时被当成弃用。
- 名单容量上限 200，超出按「最久未出现」淘汰，防止脚本反复登录把文件撑大。
- 滑动续期只换令牌字符串、不换 `sid`：前端据此区分「续期」与「换人」，身份判定键是「账号 + 库 + 会话」三项。
- 登录失败限流：15 分钟窗口内 5 次触发 30 秒软锁、10 次触发 15 分钟硬锁；账号探测另限 60 次/分钟。
- 忘记密码：普通密码账号可走 `POST /auth/db-recover`；`privacy`（超级隐私）库只认 12 词恢复密钥（约 91.5 bit 熵），服务端只存哈希。

#### 3.5 跨库操作只能补偿

账号名、MCP 令牌、删账号都会同时碰到「core 文件 / `index.db` / 班级库」中的两份以上，没有统一事务，只能按固定顺序写并补偿：

| 操作 | 顺序 | 失败与补偿 |
| --- | --- | --- |
| 改账号名 | 先改当前班的 `registry` 行，再写当前库 `users`；其余班与账号表在成功之后补齐 | 当前库写失败时把 `registry` 改回旧名，回滚前先确认它仍是新名（否则会盖掉并发改名）；其余班补齐失败只记日志，不回滚 |
| 建 MCP 令牌 | 先写库内明文，再写 core 索引 | 索引失败删明文；两步之间崩溃留孤儿明文，启动后清扫 |
| 删班级 | 先强制关连接，再删库文件，最后删登记 | 顺序反了会留下指向已删文件的登记行 |
| 删账号 | 先收集全部 slug，逐班删除，再清登录策略，最后按全部班级吊销会话 | 中途失败留下部分班级与仍在的策略键；按剩余登记重试 |

判据：凡跨库两写，都不能声称原子；要么可重入（重试收敛），要么有清扫。

#### 3.6 预热与连接回收

- `warmup`（暖机）在后端 `listen` 就绪后执行一次，把打开 `index.db` 与加载原生模块的成本挪出首个请求。
- `warmupMostRecent`（预热最近使用的库）只预热 `.last-db` 记录的库，幂等、已在缓存则跳过；隐私库跳过——它的钥匙只在本次登录的内存里。
- `evictConn`（驱逐连接）默认不关闭仍被请求使用的连接，交给 LRU 在计数归零后回收。强制关闭只用于恢复备份、加密转换、删账号、登出锁库这些维护窗口。
- 备份前 `checkpointForBackup`（备份前合并 WAL）把 WAL 尾页合并回主库；合并不成就必须连同 `-wal` / `-shm` 一起打包，由恢复侧重放。

#### 3.7 已知软点

- `.auth-policy.json` 不进备份包：换机恢复后登录保持天数回默认值，需要重选。
- 隐私库锁库期间，MCP 孤儿明文清扫会跳过该库，等解锁后再清。
- 切班只换 `dbSlug`，不改账号级设置（登录保持天数、隐私等级）；同一个班的设置也不随账号改名迁移。

**实现位置**：连接与上下文在 [`dbManager.conn.js`](../../../student-backend/dbManager/dbManager.conn.js)，账号与班级定位在 [`dbManager.account.js`](../../../student-backend/dbManager/dbManager.account.js)，登记表与密钥在 [`dbManager.base.js`](../../../student-backend/dbManager/dbManager.base.js)，聚合导出在 [`dbManager.js`](../../../student-backend/dbManager/dbManager.js)；会话在 [`sessions.js`](../../../student-backend/services/sessions.js)，时限在 [`authPolicy.js`](../../../student-backend/services/authPolicy.js)，限流在 [`loginThrottle.js`](../../../student-backend/services/loginThrottle.js)，恢复词在 [`recoveryKey.js`](../../../student-backend/services/recoveryKey.js)；前端切班与换人在 [`classScope.js`](../../../student-frontend/src/utils/classScope.js)、[`userScopedCache.js`](../../../student-frontend/src/utils/userScopedCache.js) 与 [`authSync.js`](../../../student-frontend/src/utils/authSync.js)。

### 4. 贯穿多表的学生引用

#### 4.1 矛盾的来源

该机制贯穿多张表，是隐蔽脏数据的高发点，因此单独成节。需要调和的矛盾有三层：

1. 界面按姓名展示，而姓名可变，且允许重复。
2. 外键只能指向 `id`，但座位、值日与历史快照等 JSON 域中存的是姓名。
3. 这些 JSON 域由手工录入，历史数据可能带有首尾空格。

三者叠加的后果是：改名、同名、手工录入任意一处处理不当，都会让同一个学生在不同表中表现为不同的人，而界面不会报出任何错误。

#### 4.2 核心口径

`student_id` 是权威引用，姓名只是展示快照。认人时按 id 优先、姓名兜底；姓名不唯一，因此按学号或姓名查询一律当作数组处理，恰好一条时才能确定学生。查不到对应 id 的引用按 400 处理，不伪装成服务器错误。

#### 4.3 认人单源与解析顺序

[`provisionalStudents.js`](../../../student-backend/services/provisionalStudents.js) 的 `resolveOne(name, { create })`（按姓名解析为一名学生）是所有写入口的认人处。名册外的姓名在 `create: true` 时建临时学生，撤销回放时使用 `create: false`，只认不改——撤销不应凭空创建学生。

解析顺序固定为四步，顺序本身即是语义：

| 步骤 | 条件 | 结果 |
| --- | --- | --- |
| 1 | 正式学生中精确同名恰好 1 个 | 使用该学生 |
| 2 | 正式学生中同名 ≥ 2 个 | 返回候选列表，不建临时学生（重名是名册本身的问题，不能代替用户选择） |
| 3 | 已存在同名临时学生 | 使用该临时学生（部分唯一索引保证最多一条） |
| 4 | 以上均不满足且 `create: true` | 建临时学生（`is_provisional = 1`，临时学生标记） |

临时学生与正式学生共用 `students.id`，转正只是把状态位改回 0，所有引用不需要重指向。批量解析 `resolveNames`（按姓名批量解析）将整批放入一个事务，避免「查询—插入」之间被其他请求插入同名记录；唯一索引冲突时重新按名查回既有临时学生，而不是把约束违约抛给调用方。

写学生的每条入口都必须经过认人，只是时机不同：

- 编辑学生时，仅在改动姓名时重新认人；
- 导入时走 `tryResolve`；
- AI 行式写入通过 `ROW_STUDENT_REFS` 按表映射姓名列与 id 列；
- AI 整块座位写入在 `validateRow` 之前先执行 `resolveNameCells`（按姓名解析整块座位中的学生）。

`applyRowStudentRef` 处理行式表时的两条规则值得注意：给了有效 id 时，姓名一律以 `students.姓名` 为准（快照不得覆盖权威）；id 指向不存在的学生时直接抛错并带 `status = 400`，宁可整批失败，也不写入一行断链快照。

#### 4.4 改名级联的六处联写

[`studentRename.js`](../../../student-backend/services/studentRename.js) 的 `renameStudentRefs(旧名, 新名, id)` 在六处联写，且必须在同一事务内完成（被外层事务调用时会降级为 `SAVEPOINT`）：

| 位置 | 存储形态 | 处理方式 |
| --- | --- | --- |
| 值日 `duty_layout.cells` / `duty_template.cells` | `{项目: {星期: [姓名或 id]}}` | 按 id 存储的格子无需改名；按姓名存储的格子同名时无从区分，因此仅在旧名已无人使用时修改 |
| 座位 `seat_layout.seats` / `seat_template.seats` | 字符串、id、`{student_id, name}`、`{姓名}` 四种形态 | 字符串与对象形态参与改名；匹配前 `TRIM`（去除首尾空格），写回统一写规范名，不保留原空格；id 形态无需改名 |
| `score_records.姓名` | 姓名快照 | 先按 `student_id` 精确修改，再对 `student_id IS NULL` 的历史行按姓名兜底 |
| `leave_records.姓名` | 同上 | 同上 |
| `group_members.member_name` | 同上 | 同上 |
| `cadre_members.student_name` | 同上 | 同上 |

两处细节决定了该函数的可靠性：

- **当前表与模板表都要改**。模板会在「当前表为空时回退」或「应用模板」时被复制回当前表，只改当前表会让旧名在应用模板后重新出现。
- **同名保护是前置条件，不是事后补救**。`nameStillUsedByOthers` 在调用点已经改完 `students` 行之后执行，因此它查到的就是「其余同名者」。存在同名者时，按姓名兜底的分支整体跳过，函数返回 `skipped: 'duplicate-name'`，调用方必须把这个事实告知用户——按 id 修改的部分是准确的，但「只存姓名、id 为空」的历史行刻意未动，用户不能误以为全部同步完成。

后果最重的环节是值日指数：账本按姓名归集，改名后历史值日仍挂在旧名下，新名字从零开始计算，界面不会报错。这也是六处必须同事务的原因——分成六次提交时，任一步失败都会留下「同一学生在值日表叫新名、在加减分表叫旧名」的状态。

#### 4.5 值日与统计中的统一 key

值日格中 id 与姓名并存，[`utils/dutyPersonKey.js`](../../../student-frontend/src/utils/dutyPersonKey.js) 将两种形态归一为同一 key，避免「同一人时而按 id、时而按姓名」造成统计分裂：

- `id:<学生id>`：名册内的人（含临时学生），身份明确，同名两人互不干扰；
- `name:<姓名>`：名册外的人，或历史数据中同名无法区分的字符串。

转换只在「读格子、写格子、显示」三个边界发生，函数只此一份。`buildIdByName` 只收录唯一命中的姓名：同名两人无从判断，宁可退回 `name:` 形态，也不能任意选择一人——选错等于把 A 的值日记到 B 头上，而统计数字仍然正常。

#### 4.6 已知软点

姓名快照散落在座位、值日与 `domain_history` 中，改名依赖手工级联而非外键，漏掉一处不会报错。这是评估文档中「弱引用」隐患的落地形态，也是 `renameStudentRefs` 必须六处同事务的直接原因。

### 5. 撤销子系统

#### 5.1 记录的生命周期

撤销表 `undo_history` 围绕「一次写一条记录、方向可翻转」设计。六个环节构成完整生命周期：

- **入栈**：`push` 在同一事务内完成三步——清空全部 redo 记录、清理超过 30 天的记录、插入新记录并按 `key` 淘汰超过 50 条的最旧记录。只清理本 `key` 的 redo 会在跨 `key` 批次中留下「另一半仍可重做」的残尾，因此清理范围是全表。
  两个上限的含义不同：50 条是每个资源保留的条数（撤销面板不分页，完全建立在该上限上），30 天是时间保留期（某个资源此后不再编辑时，其快照不会永久留存）。
- **方向 CAS**：每条记录有 `dir`（1 表示待撤销，0 表示待重做）。`claimDir` 采用「只有仍处于 `fromDir` 才能切换到 `toDir`」的比较并交换，防止同一方向被重复执行；执行失败时用 `releaseDir` 改回原方向，记录仍可重试。
- **来源分类**：`sourceOfOrigin`（来源判定）按 `origin`（来源批次标识）的形态区分来源。32 位十六进制是 MCP 提案 id，`ai-` 或 `子agent` 前缀是 AI 助手批次，其余（如 `op-` 前缀，教师一次操作的批次）是手工修改。不能只判断 `origin` 是否非空——助手批次与 MCP 提案的 `origin` 都非空，会把外部工具的改动当成助手自己的改动回退。
- **批量选行**：时间线回退用 `idsFromBoundary`（按边界取记录标识），撤销时逆序（后执行的先回退）、重做时正序；批次回退用 `idsByOrigin`（按来源批次取记录标识）。两种查询的 `op`（比较运算符）与 `order`（排序方向）由后端固定，不接受前端传入字符串——这两个值会拼入 SQL。
- **负载回放**：`payload`（撤销负载）打包时带上 `__v`（版本号标记），回放前按当前列级规则清洗标量列；JSON 与结构化列跳过清洗（直接将对象绑定为列值会被序列化为 `[object Object]`）；清洗抛错时保留原值。这里的取舍是「撤销按钮始终可用」优先于「回放值绝对干净」。
- **文件副作用**：照片移入回收站、删除缩略图等带顺序的操作留在执行器内，不搬进服务层（服务层只提供纯 SQL 方法）。补偿失败时抛出 `fileLeftover()`（文件残留异常），路由以 400 返回并附带 `leftover` 标记，前端据此提示「文件仍在原位置，可稍后重试」。

#### 5.2 一次撤销的执行顺序

单条撤销/重做的执行顺序固定，每一步失败都停止后续步骤：

```mermaid
flowchart TD
  S["取记录"] --> C{"dir 与预期方向一致"}
  C -->|否| E1["拒绝：已无可撤销 / 已无可重做"]
  C -->|是| X{"存在执行器"}
  X -->|否| E2["拒绝：不支持的记录类型"]
  X -->|是| V["validate：参数校验"]
  V --> P["checkExpected：前态校验"]
  P -->|不一致| E3["拒绝：请先撤销后面的改动"]
  P -->|一致| D["claimDir：CAS 抢占方向"]
  D --> R["执行执行器（可能含文件操作）"]
  R -->|失败| B["releaseDir：方向改回，记录仍可重试"]
  R -->|成功| OK["返回 label 与结构化变更"]
```

整体效果是：任何一步拒绝都停在原地，记录保持可再次尝试。两个顺序细节具有明确目的：

- **前态校验放在抢占方向之前**。校验失败时不翻转 `dir`、不执行补偿，记录保持原样可重试；若先翻方向再校验，失败会留下方向已改却未执行的记录。
- **先抢占方向再执行副作用**。若改为「执行成功后才改方向」，方向更新失败时会允许同一记录被再次执行。

#### 5.3 撤销载荷的四个族

每条记录的 `type`（撤销类型）决定执行器如何回放。[`undo.executors.js`](../../../student-backend/routes/undo/undo.executors.js) 共登记 23 种，按回放方式分为四族：

| 族 | type | 回放方式 |
| --- | --- | --- |
| 行级单条 | `cell_update`、`row_insert`、`row_update`、`row_delete`、`doc_update` | 按主键定位单行或单列；[`undo.expected.js`](../../../student-backend/routes/undo/undo.expected.js)（前态校验）确认当前值仍是预期态后才回放 |
| 行级批量 | `row_reorder`、`rows_batch_insert`、`rows_batch_delete` | 一批 `position`（行内排序序号）或整批行，`applyRowPositions`（按 position 回写行序）与批量插删在同一事务内完成 |
| 网格文档 | `grid_cell`、`duty_cell`、`grid_snapshot`、`album_order` | 经 `slotStore` 整块覆盖；`grid_snapshot` 携带几何 `{seats, types}`，与 `rows` / `cols` 同笔写入 |
| 复合与文件 | `group_snapshot`、`group_dimension_delete`、`album_merge`、`cadre_delete`、`cadre_order`、`cadre_import`、`student_cascade_delete`、`photo_trash`、`album_delete`、`album_add`、`album_photo_move` | 多表联写并可能带文件系统副作用 |

其中 `photo_trash`、`album_delete`、`album_add`、`album_photo_move` 涉及文件搬移，补偿失败的处理见第 5 节；其余为纯数据库操作。执行器按 `rec.type`（记录的类型字段）分派，缺少执行器的记录在回放时按「不支持」拒绝，不会静默跳过。

复合族的回放顺序由语义决定，不能随意调整。例如删除学生的撤销必须先插入主表行、再插入四类关联行（否则外键约束立即失败）；删除分组维度的撤销必须按「维度 → 小组 → 成员」插入、最后回滚全部维度排序；删除职务的重做则按「删成员 → 下级上移 → 删职务行」执行，避免父行先消失导致下级短暂悬空。

#### 5.4 撤销前的前态校验

撤销记录保存的是每一步的整行前后快照。若跳过中间记录直接撤销旧记录（例如 A 新增、B 改名、手工修改、C 再改，却直接撤销 B），执行器会盲目回写 B 的旧行，把手工修改与 C 的改动无声吞没。因此[`undo.expected.js`](../../../student-backend/routes/undo/undo.expected.js) 在翻转方向之前先确认「当前数据仍是这条记录写入后留下的样子」，不一致则拒绝并提示先撤销后面的改动。

校验分三类，覆盖不同载荷形态：

- **行式快照比对**（`row_insert` / `row_update` / `row_delete`）：逐字段比较快照与当前行。只比较「快照中有、当前行也有」的键，因此前端附带的行内字段（如 `_rowKey`）与老快照缺失的列都不会造成误判；全部键都缺失时放行，避免残缺快照被误杀。
- **格子当前值比对**（`cell_update` / `grid_cell` / `duty_cell`）：执行器提供 `currentValue`（读取当前值），撤销时要求当前值等于这一步写入后的值，重做时要求等于写入前的值。
- **复合回插的 id 占用检查**：按显式 id 回插前，先确认该 id 未被新数据占用。否则结果为两种，均不可接受：主键冲突导致整批失败，或与后来补齐的数据叠加。整块重建类（`group_snapshot`、`cadre_order`）不加此检查，因为不存在显式 id 冲突，加了反而误杀。

### 6. 智能排表算法

#### 6.1 共性框架

三个对话框（座位、分组、值日）面向的对象不同，但共用一套骨架：

| 共性环节 | 做法 | 这样做的原因 |
| --- | --- | --- |
| 条件列表 | 一层平铺，一行一条件，可拖拽排序、可重复添加、不限数量 | 不用树形嵌套：排表偏好是「尽量满足」的并列要求，嵌套层级对用户没有意义 |
| 执行顺序 | 按列表依次执行，越靠后越重要，可部分覆盖前面的结果 | 后执行的条件拥有更高优先级，用户通过上下移动调整权重，无需设置数值 |
| 作用域切块 | 先按 `scope` 把区域切成作用块，条件在每个块内生效 | 「仅对第一组生效」这类需求通过切块表达，不需要额外的过滤语法 |
| 操作单元 | 再按 `unit` 把学生切成不可拆的组，整组移动 | 同桌、六人组是物理约束，拆开后即使结果更均匀也不可用 |
| 随机性 | Fisher-Yates 洗牌（原地随机置换算法）；「换一换」用 guard 循环保证与上次不同 | 洗牌均匀性依赖该算法；guard 循环避免点击后无变化 |
| 几何来源 | 座位在 dense 空间（只保留座位列、下标连续的坐标空间）运行，压/展开由调用方完成 | 走廊不是座位，但必须占真实列；算法内部只处理座位，避免每条条件都判断走廊 |

座位的唯一几何来源是 [`useSeatGrid.geometry.js`](../../../student-frontend/src/composables/useSeatGrid.geometry.js)。`seats` 与 `types` 同下标，`types` 取值 `0 = 座位 / 1 = 走廊 / 2 = 空位`；`cols` 是网格总列数（含走廊列），与设置界面的「座位列数」不是同一概念，两个上限常量不可混用。

#### 6.2 「条件即句子」的三层结构

三个对话框采用同一种表达方式：每条条件由若干片段拼成一句可读的话，例如「在[范围]内 按照[单位]为操作单元 随机排布」。

这句话同时承担两个用途：它既是给用户看的说明，也是算法的输入。实现上分为三层：

| 层 | 文件 | 职责 |
| --- | --- | --- |
| 片段与选项 | `*.options.js` | 每个下拉框的可选值（如「同桌 / 相邻四位 / 相邻六位」） |
| 执行函数 | `*.pipeline.js` | 每类条件对应的算法实现 |
| 注册表 | 对话框主文件中的 `CONDITION_REGISTRY`（条件注册表） | 把 `key`（条件标识）、语义句片段、默认参数与执行方法名绑定在一起 |

新增一类条件时只需在三处各加一项，无需改动其他条件；语义句与算法实现也不会分叉，因为片段与执行方法在同一处登记。

**实现位置**：座位 [`SmartArrangementDialog.pipeline.js`](../../../student-frontend/src/components/dialogs/SmartArrangementDialog/SmartArrangementDialog.pipeline.js)、值日 [`DutyArrangementDialog.pipeline.js`](../../../student-frontend/src/components/dialogs/DutyArrangementDialog/DutyArrangementDialog.pipeline.js)、分组 [`SmartGroupDialog.preview.js`](../../../student-frontend/src/components/dialogs/SmartGroupDialog/SmartGroupDialog.preview.js)。

#### 6.3 智能座位：六类条件

座位排表有六类条件，各自解决一类偏好：

| 条件 key | 语义 | 实现要点 |
| --- | --- | --- |
| `relation` | 使两名指定学生成为同桌、前后、附近，或避开这些关系 | 以「尽量满足」为准，冲突时不影响其他学生落位 |
| `group` | 按同桌、相邻四位、六位为一组交换 | 混合桌下「2 列」可能是双人桌，也可能是两张单人桌；块宽固定 2 列会切错同桌，因此按桌号表判断 |
| `random` | 按单位随机排布 | 基础洗牌；区域内只有一块时退化为逐人洗牌，保证「换一换」仍能产生不同结果 |
| `lock-deskmate` | 同桌整体保留，组内可交换或不交换 | 从原座位表提取既有同桌对；字符串格与对象格不参与配对 |
| `gender` | 按同桌同性别或异性别 | 以同桌为最小单元，单人桌单独处理 |
| `fair` | 整体调整使位置更公平，可选是否调整组内顺序 | 公平度按座位位置权重计算 |

座位算法全程在 dense 空间运行：`initGrid`（初始化网格）只处理可用格（`types` 为座位的格子），走廊与空位不参与任何条件的作用域。若把走廊也当作可落位格，「全部同学」补位时会把学生塞进走廊。`initGrid` 还负责容量统计：可用格装不下名册中未入座的学生时，把缺口数暴露给调用方，由界面提示，而不是静默丢弃。

#### 6.4 智能值日：以天、区域、项目为轴

值日的条件面向「天 / 区域 / 项目」，而不是座位几何：

- `random` / `group`：尽量让一组学生在同一天值日。日常值日以「天」为桶（排表的目标容器，容量由当天槽位数决定）；大扫除时改为按工作区域（列）、劳动项目（行）或具体格子（项目 × 列）切桶，由 `axis`（切桶轴）参数决定。
- `relation`：安排或避开两名学生同组。
- `labor`：指定学生做或不做某个项目。
- `fair`：按辛苦度权重整体调整，权重来自历史值日账本。
- `order`：按数据源顺序依次排布，不做随机。

值日表本身没有空间几何。条件中的「同桌 / 相邻四位 / 相邻六位」先从座位表抽取学生分组，再把整组作为不可拆单元放进不同的天。因此使用这些单位时依赖座位表的存在；算法内部仍与座位解耦：值日只读取座位形成的「组」，不读取座位坐标。

值日格的结构是 `{项目: {星期: [人]}}`，没有行列几何，因此撤销时按 `duty_cell` 单格或整块快照处理，而不是按矩阵形状裁剪。

#### 6.5 智能分组与「换一换」

分组预览由 `buildAssignment`（生成分组方案）生成，输出两个结构：成员下标集合与组长下标。重复点击「换一换」时，用 `guard` 循环（循环守卫）重新生成，最多 20 次，直到结果签名（每组排序后的成员下标）与上次不同。

确认阶段输出两份数据：每组按「组长在前」排好序的姓名数组，以及与 `groups` 下标一一对应的 `student_id` 矩阵。二者必须同时提交——只提交姓名会让后端退化为按姓名认人，同名学生被合并为一人；带上 id 后由写回路径直接落权威字段。

#### 6.6 装箱：尽量不拆组

值日排表的核心难题是「把切好的学生组尽量完整地放进同一个桶，确实放不下才拆」，由 [`DutyArrangementDialog.packing.js`](../../../student-frontend/src/components/dialogs/DutyArrangementDialog/DutyArrangementDialog.packing.js) 实现。与「逐组挑一天」的贪心策略不同，它分为两步：

1. **离线装箱**：组数不超过 22 时做精确搜索（深度优先，节点预算 20000）；超预算或超规模时退化为贪心：大组优先，每次放入「能装下且剩余最少」的桶（best-fit decreasing，大件优先的最佳适配）。
2. **整桶随机映射**：仅在桶标签彼此等价时执行。

四条设计要点：

- **主目标是完整组数，次目标是完整组覆盖的人数**。搜索结果按该顺序取最优，因此「保住 3 个完整组、覆盖 9 人」优先于「保住 3 个完整组、覆盖 7 人」。
- **桶等价性决定能否随机映射**。日常值日的「天」彼此等价，整桶随机映射不改变结果质量；大扫除的「项目行 / 格子」不等价，必须关闭映射，否则某些具体项目永远分配不到组。桶容量不相等时同样强制关闭——映射会把内容换到容量不同的下标而撑爆桶。
- **搜索只看剩余容量**。剩余相同的桶在搜索中同构，可据此剪枝；但这一剪枝只在桶标签等价时成立，否则会让具体项目行永远拿不到组。
- **纯函数**。不依赖 Vue 与文档对象模型，随机源可注入，便于确定性单测。

被拆开的组按单人填入剩余空槽，优先填「剩余空位最少」的桶，把碎片集中而非分散。只有总人数真的超过总槽位时才会有学生放不下，此时如实计入 `dropped`（未落位人数），不静默丢弃。

#### 6.7 三个算法的共同思想

座位的「整块位移」、值日的「整组装桶」、分组的「组为单位分配」是同构的：**先确定不可拆单元，再决定如何放置**，而不是先把人打散再逐个填位。

这一顺序的收益是可验证的：完整组数、覆盖人数、满足率都可以作为结果指标输出给用户；若先打散再填，则任何指标都只能反映「人是否坐下」，无法反映「组是否被拆」。

---

## 验证与注意事项

- 改动 `schema/*.js` 的建表或外键后，运行 `npm run check:schema` 与 [`fk-probe`](../../../testjs/units/backend/fk-probe.test.js) 单元测试；新增外键必须同步 [`foreignKeySpec.js`](../../../student-backend/schema/foreignKeySpec.js)，否则 DDL 与契约对账会失败。
- 改动写路径的原子性后，运行撤销相关单元测试（入栈、方向 CAS、批量回退、残留补偿）与 `npm run ci:staged`；涉及文件副作用的补偿必须验证 `leftover` 是否透传为 400。
- 改动三个排表算法后，运行座位几何与排表相关单元测试；随机算法应注入固定随机源，做确定性回归。
- **红线**：`_undoSpec` / `_undoSpecs` 是保留字段，必须在写表前从请求体移除；`idsFromBoundary` 的 `op` / `order` 不接受前端输入；座位 `seats` 与 `types` 必须保持同下标，并与 `rows` / `cols` 同笔提交。
- **已知软点**：数组形态的 JSON 列（如 `seats` / `cells` / `weights`）无法携带版本号，形状变更只能靠迁移脚本判断新旧；弱引用散落在座位、值日与历史的姓名快照中，改名依赖手工级联。
- 相关文档：《数据结构评估-文档型关系库》（不入库）盘点逐表结构；[backend/data-layer.md](../backend/data-layer.md) 说明库与密钥体系；[performance.md](./performance.md) 说明查询与启动的测量口径。

---
