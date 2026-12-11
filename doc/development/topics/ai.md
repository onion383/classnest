# AI 专题：前端组件 ↔ 后端工具链

<!-- doc-tree:start -->
## 本篇涉及的文件

只展示本篇会讲到的代码文件；模块内其余文件见同级 README。

```text
classnest/
├── student-backend/
│   ├── mcp-forwarder.cjs  # stdio 转发器：把 /mcp 的工具镜像给只支持 stdio 的客户端
│   ├── mcpForwarderDiscovery.cjs  # 转发器的后端地址发现（环境变量 → 运行端口文件 → 默认端口）
│   ├── routes/
│   │   └── ai/
│   │       ├── ai.tools/
│   │       │   ├── tools.executors/
│   │       │   │   ├── executors.checks.js  # 数据体检、排布冲突检测、座位/值日权重评分
│   │       │   │   ├── executors.common.js  # 日期解析、JSON 安全解析、拼音、值日模式解包、学生 id→姓名
│   │       │   │   ├── executors.image.js  # 课表/座位/值日 → 前端渲染规格
│   │       │   │   ├── executors.js  # 执行器门面：展示类工具（record/chart/ask/技能/导出规格/字段字典/教学周次…
│   │       │   │   ├── executors.proposal.js  # 写提案归一化与写入前校验（含旧值→新值 diff）
│   │       │   │   └── executors.query.js  # 查询/聚合/姓名拼音匹配/撤销栈/跨表检索
│   │       │   ├── tools.js  # 工具注册表门面：runTool 分发、TOOL_INFO、批量上限、快照工具、子代理工具
│   │       │   ├── tools.schema.js  # 各工具 JSON schema 与枚举（CHART_TYPES、AGG_FNS、MAX_BA…
│   │       │   └── tools.subagent.js  # 只读子代理（子模型执行子任务）
│   │       ├── mcp/
│   │       │   ├── mcp.routes.js  # 老师侧管理接口：提案、令牌、MCP 数据权限
│   │       │   └── mcp.server.js  # POST /mcp：外部客户端的工具注册、鉴权与限流闸门
│   │       ├── ai.config.js  # 模型配置（OpenAI 兼容、多提供商、激活/发现/连通测试）、resolveEndpoin…
│   │       ├── ai.constants.js  # READ_TABLES / WRITE_TABLES / JSON_WRITE_TABLES…
│   │       ├── ai.conversations.js
│   │       ├── ai.dataRoutes.js  # 表数据读取、批量提案落库（/apply-batch）、快照创建/恢复
│   │       ├── ai.helpers.js  # 列元数据与取值归一化
│   │       ├── ai.js
│   │       ├── ai.llm.js  # 系统提示、callLLM、consumeStream、主/子代理工具集装配
│   │       ├── ai.memory.js  # 长期记忆读写 + 长对话压缩（CONTEXT_COMPRESS_AT）
│   │       ├── ai.skills.js  # 技能 md 文件 CRUD（聊天输入 / 匹配）
│   │       └── ai.upload.js  # 附件解析：文本/PDF/Word/PPT/Excel，临时文件用完即删
│   └── services/
│       ├── mcpTokenStore.js  # 令牌索引（只存 hash）、库内明文、撤销/挂起/孤儿清扫
│       ├── mcpRateLimit.js  # 读/搜索/写三个限流桶与待确认积压
│       ├── mcpTools.js  # 工具实现：读表、搜索、建提案、查提案结果
│       ├── mcpProposalStore.js  # 提案持久层：状态机、原子抢占、过期与裁剪
│       ├── mcpProposalExec.js  # 确认执行：同事务写入 + 撤销登记 + 定稿
│       └── mcpProposalView.js  # 提案的人读视图：中文表名与字段级 diff
└── student-frontend/
    └── src/
        ├── components/
        │   ├── ai/
        │   │   ├── AiComposer/
        │   │   │   └── AiComposer.vue  # 输入器：附件、/ 技能、权限模式、模型选择、ask 分步表单
        │   │   ├── AiChangePanel.vue  # 变更/提案面板：单条与批量的 diff、跳转定位
        │   │   ├── AiChatMessages.vue  # 消息流：Markdown、推理段、工具块、提案块、重试/回滚/撤销/跳转
        │   │   ├── AiConversationPanel.vue  # 会话列表：新建/切换/删除/分页
        │   │   ├── AiLinkPanel.vue  # 链接预览与外部打开
        │   │   └── AiStreamTail.vue  # 流式文本尾巴（分段淡入）
        │   ├── data-manage/
        │   │   ├── McpSettingsPanel.vue  # MCP 总开关、自动执行、提案保留数
        │   │   ├── McpTokensDialog.vue  # 令牌生成/复制/撤销与客户端配置片段
        │   │   ├── McpProposalsDialog.vue  # 待确认与已处理提案、逐条 diff
        │   │   └── McpPermissionsDialog.vue  # 按表关闭读取、按表只读
        │   ├── tables/
        │   │   ├── AiGridPreview.vue  # 课表/座位/值日排布预览
        │   │   ├── AiProposalTable.vue  # 提案明细（含技能 md 行级 diff）
        │   │   └── AiRecordTable.vue  # 查询结果记录预览
        │   └── AiChart.vue  # 柱/横条/饼/折线图表
        └── views/
            └── AiAssistant.vue
```
<!-- doc-tree:end -->

---

## 专题总览

- **定位**：AI 专题：前端组件 ↔ 后端工具链的一次完整对话链路与能力边界。
- **边界**：组件接口与路由清单不在这里重复，见 [frontend/components/ai.md](../frontend/components/ai.md) 与 [backend/routes.md](../backend/routes.md)。
- 模型**只读**：`query`（查询）/ `aggregate`（聚合统计）/ `resolve_student`（解析学生）/ `search_all`（全表搜索）等工具只查表。
- 模型**不直接写库**：所有写操作都生成**提案**，前端展示「旧值 → 新值」，用户确认后才调用既有 `CRUD`（增删改查，`/api/students`、`/api/fee-records` 等）。写类工具共 8 个，以 `tools.schema.js` 为准：`propose_write`（单条）/ `propose_add_many`（批量新增）/ `propose_update_many`（批量修改）/ `propose_delete_many`（批量删除）/ `propose_batch`（跨表一次确认）/ `propose_json_write`（整块 JSON）/ `propose_frontend_setting`（外观设置）/ `propose_skill`（技能）。
- 后端负责：配置、会话、提示词、工具 `schema`（数据结构）、提案归一化与落库前校验、快照、记忆、技能。系统提示已写死座位几何口径（走廊是真列、seats/types 同下标、cols 含走廊、0/1/2 与 mode 枚举、改几何必须与权重同写），模型不得拿这些已定死的事反问老师；截图认出的姓名仍须逐条确认。
- 前端负责：对话 UI（界面）、流式渲染、提案确认、调用既有 CRUD、登记撤销。
- **对外**：同一套工具面还以 MCP 形式开给外部客户端（Claude Desktop / Cursor），写操作同样只建提案、由老师确认；令牌按班级库绑定，权限与内置助手各存一份（见第 6 节）。

---

## 详细说明

### 1. 前端构成

页面：[`views/AiAssistant.vue`](../../../student-frontend/src/views/AiAssistant.vue)。组件逐个见 [frontend/components/ai.md](../frontend/components/ai.md)：

| 组件 | 作用 |
| --- | --- |
| [`AiConversationPanel.vue`](../../../student-frontend/src/components/ai/AiConversationPanel.vue) | 会话列表：新建/切换/删除/分页 |
| [`AiChatMessages.vue`](../../../student-frontend/src/components/ai/AiChatMessages.vue) | 消息流：Markdown、推理段、工具块、提案块、重试/回滚/撤销/跳转 |
| [`AiStreamTail.vue`](../../../student-frontend/src/components/ai/AiStreamTail.vue) | 流式文本尾巴（分段淡入） |
| [`AiComposer.vue`](../../../student-frontend/src/components/ai/AiComposer/AiComposer.vue) | 输入器：附件、`/` 技能、权限模式、模型选择、`ask` 分步表单 |
| [`AiChangePanel.vue`](../../../student-frontend/src/components/ai/AiChangePanel.vue) | 变更/提案面板：单条与批量的 diff、跳转定位 |
| [`AiLinkPanel.vue`](../../../student-frontend/src/components/ai/AiLinkPanel.vue) | 链接预览与外部打开 |
| [`AiProposalTable.vue`](../../../student-frontend/src/components/tables/AiProposalTable.vue) | 提案明细（含技能 md 行级 diff） |
| [`AiRecordTable.vue`](../../../student-frontend/src/components/tables/AiRecordTable.vue) | 查询结果记录预览 |
| [`AiGridPreview.vue`](../../../student-frontend/src/components/tables/AiGridPreview.vue) | 课表/座位/值日排布预览 |
| [`AiChart.vue`](../../../student-frontend/src/components/AiChart.vue) | 柱/横条/饼/折线图表 |

### 2. 一次对话的数据流

1. `POST /api/ai/chat/stream`（`fetch`（浏览器原生请求函数）流式读取，不是 `axios`（HTTP 客户端））：请求体含会话 id、消息、模型、权限模式、是否联网。
2. 后端 [`ai.conversations.js`](../../../student-backend/routes/ai/ai.conversations.js) 组装系统提示（`ai.llm.buildSystemPrompt`，构建系统提示）→ 调模型 → 以 `SSE`（Server-Sent Events，服务器持续推送）回传 `reasoning`（推理段）/ `content`（正文）/ `tool_call`（工具调用）/ `tool_result`（工具结果）/ `proposal`（提案）/ `done`（结束）等事件。
3. 工具调用循环：`runTool` 按 schema 分发；`query` 类直接回结果；`propose_*` 类只生成提案（`executors.proposal.js` 归一化 + 写前校验）。
4. 前端收到 `proposal` 后渲染 `AiProposalTable` / `AiChangePanel`；用户点「应用」→ 前端调用既有 CRUD → 调 `/api/undo` 登记 → 把结果回填到消息。
5. 支持回滚最后一条助手消息（`DELETE /conversations/:id/messages/last-assistant`）与撤销（`runUndoChange`）。

一次对话的时序：

```mermaid
sequenceDiagram
  participant FE as AiComposer（前端输入区）
  participant API as 后端对话接口
  participant LLM as callLLM（模型调用）
  participant TOOL as runTool（工具分发）
  participant DB as 业务库（当前账号库）

  FE->>API: fetch 流式请求（会话 id、消息、模型、权限模式、是否联网）
  API->>LLM: buildSystemPrompt（构建系统提示）与对话上下文
  LLM-->>API: SSE 事件流（reasoning / content / tool_call / tool_result / proposal / done）
  API->>TOOL: 按 schema（工具参数结构）分发 tool_call
  alt query 类（只读）
    TOOL->>DB: 查询
    DB-->>TOOL: 结果
    TOOL-->>API: tool_result（工具结果）
  else propose_* 类（只生成提案）
    TOOL-->>API: proposal（提案，归一化 + 写前校验）
  end
  API-->>FE: SSE 持续推送事件
  FE->>FE: 渲染 AiProposalTable / AiChangePanel
  FE->>API: 用户点「应用」→ 既有 CRUD + /api/undo 登记
  API-->>FE: 结果回填到消息
```

### 3. 后端文件

入口 [`routes/ai/ai.js`](../../../student-backend/routes/ai/ai.js) 只做聚合，接口清单见 [backend/routes.md](../backend/routes.md#8-ai)。

| 文件 | 作用 |
| --- | --- |
| [`ai.config.js`](../../../student-backend/routes/ai/ai.config.js) | 模型配置（OpenAI 兼容、多提供商、激活/发现/连通测试）、`resolveEndpoint`、`reasoningParams` |
| [`ai.conversations.js`](../../../student-backend/routes/ai/ai.conversations.js) | 对话、SSE、消息 CRUD、工具循环编排 |
| [`ai.llm.js`](../../../student-backend/routes/ai/ai.llm.js) | 系统提示、`callLLM`、`consumeStream`、主/子代理工具集装配 |
| [`ai.constants.js`](../../../student-backend/routes/ai/ai.constants.js) | `READ_TABLES` / `WRITE_TABLES` / `JSON_WRITE_TABLES` 白名单与中文说明 |
| [`ai.dataRoutes.js`](../../../student-backend/routes/ai/ai.dataRoutes.js) | 表数据读取、批量提案落库（`/apply-batch`）、快照创建/恢复 |
| [`ai.memory.js`](../../../student-backend/routes/ai/ai.memory.js) | 长期记忆读写 + 长对话压缩（`CONTEXT_COMPRESS_AT`） |
| [`ai.skills.js`](../../../student-backend/routes/ai/ai.skills.js) | 技能 md 文件 CRUD（聊天输入 `/` 匹配） |
| [`ai.upload.js`](../../../student-backend/routes/ai/ai.upload.js) | 附件解析：文本/PDF/Word/PPT/Excel，临时文件用完即删 |
| [`ai.helpers.js`](../../../student-backend/routes/ai/ai.helpers.js) | 列元数据与取值归一化 |

### 4. 工具链（`routes/ai/ai.tools/`）

| 文件 | 内容 |
| --- | --- |
| [`tools.js`](../../../student-backend/routes/ai/ai.tools/tools.js) | 工具注册表门面：`runTool` 分发、`TOOL_INFO`、批量上限、快照工具、子代理工具 |
| [`tools.schema.js`](../../../student-backend/routes/ai/ai.tools/tools.schema.js) | 各工具 JSON schema 与枚举（`CHART_TYPES`、`AGG_FNS`、`MAX_BATCH_OPS` 等） |
| [`tools.executors/executors.js`](../../../student-backend/routes/ai/ai.tools/tools.executors/executors.js) | 执行器门面：展示类工具（record/chart/ask/技能/导出规格/字段字典/教学周次/联网搜索/撤销）与过程块文案 |
| [`executors.proposal.js`](../../../student-backend/routes/ai/ai.tools/tools.executors/executors.proposal.js) | 写提案归一化与写入前校验（含旧值→新值 diff） |
| [`executors.query.js`](../../../student-backend/routes/ai/ai.tools/tools.executors/executors.query.js) | 查询/聚合/姓名拼音匹配/撤销栈/跨表检索 |
| [`executors.checks.js`](../../../student-backend/routes/ai/ai.tools/tools.executors/executors.checks.js) | 数据体检、排布冲突检测、座位/值日权重评分 |
| [`executors.image.js`](../../../student-backend/routes/ai/ai.tools/tools.executors/executors.image.js) | 课表/座位/值日 → 前端渲染规格 |
| [`executors.common.js`](../../../student-backend/routes/ai/ai.tools/tools.executors/executors.common.js) | 日期解析、JSON 安全解析、拼音、值日模式解包、学生 id→姓名 |
| [`tools.subagent.js`](../../../student-backend/routes/ai/ai.tools/tools.subagent.js) | 只读子代理（子模型执行子任务） |

### 5. 记忆、技能、子代理

- **记忆**：`GET/PUT /api/ai/memory`，目录固定（`dbManager.memoryDir`），不随设置搬迁；长对话超过阈值时压缩（`compressConversation`），压缩状态用 `compressingConvs` 去重。
- **技能**：md 文件固定存 `<数据目录>/content/ai-skills/<slug>/`，随数据根目录一起搬迁、随备份包一起带走；接口 `GET/POST/PUT/DELETE /api/ai/skills`；聊天输入 `/` 触发匹配。
- **子代理**：`subagentTool` 派生只读子任务，工具集由 `getSubagentTools()` 提供，不授予写权限。

### 6. 外部接入（MCP）

前五节讲班集内置助手的链路。班集同时可以把本班数据以工具形式交给**其他 AI 客户端**：走 MCP（Model Context Protocol，模型上下文协议）暴露工具，由 Claude Desktop、Cursor 这类客户端调用。代码集中在 `routes/ai/mcp/` 与 `services/mcp*.js`，与内置助手共用表白名单、隐私分级与「写只建提案」的原则，但**权限各存一份**——给外部客户端关掉的表，不会连带锁住内置助手。

#### 6.1 两条通道与一次调用

| 通道 | 客户端形态 | 入口 | 代价 |
| --- | --- | --- | --- |
| 直连 | 支持 Streamable HTTP 的客户端 | `POST /mcp` | 客户端自行保存 URL 与 token |
| 转发 | 只支持 stdio 的客户端 | [`mcp-forwarder.cjs`](../../../student-backend/mcp-forwarder.cjs)（stdio 转 HTTP） | 多一个常驻子进程 |

转发器是薄客户端：只持有 URL 与 token，作为 MCP 客户端连本机 `/mcp`，把后端工具清单原样镜像到 stdio 侧，再把调用转发过去。主密钥与 secureChannel 密钥不出应用进程。

一次外部调用的分工：

```mermaid
sequenceDiagram
  participant C as 外部客户端
  participant G as /mcp 网关
  participant T as mcpTools 工具实现
  participant P as 提案表
  participant U as 班集界面
  C->>G: POST /mcp（Bearer token）
  G->>G: 令牌 → 库开关 → 表级权限 → 限流闸门
  G->>T: withDb(token 绑定的 slug)
  alt 读类
    T-->>C: 结果（脱敏后）
  else 写类
    T->>P: 建提案（pending）
    P-->>C: proposal_id
    U->>P: 老师确认（原子抢占）
    P->>P: 同事务：写入 + 登记撤销 + 定稿
    C->>G: get_proposal_result
    G-->>C: confirmed / failed
  end
```

两侧各管一段：token 只决定进哪个库，提案只表达想改哪些行，真正的写入发生在老师确认那一刻；与内置助手的 `propose_*` 是同一原则。

#### 6.2 工具面

| 工具 | 作用 | 限流桶 |
| --- | --- | --- |
| `list_tables` | 列出可读表，并标注是否可写 | 读 |
| `read_table` | 按行读一张行式表，可翻页 | 读 |
| `read_doc` | 读整块 JSON 表（课表 / 座位 / 值日等） | 读 |
| `search` | 跨表搜索，口径与标题栏搜索一致 | 搜索 |
| `propose_write` | 提交单条增删改提案 | 写 |
| `propose_batch` | 提交整批提案，老师确认一次 | 写 |
| `get_proposal_result` | 查询提案是否已被处理 | 无 |

- 单页上限 `MAX_ROWS`（单页行数）200，单批上限 `MAX_BATCH_OPS`（单批操作数）200：一次导入一个班约 50 人，余量足够，又不至于让老师在一次确认里签下几千行。
- 批量工具不是便利项而是必需项：没有它，「40 个学生 = 40 条提案 = 点 40 次」，审核会被人肉绕过。
- 首版只放行行式表（`WRITE_TABLES` 白名单）；整块 JSON 表涉及快照与几何联动，未通过 MCP 开放。

#### 6.3 鉴权三关

1. **令牌**：`Authorization: Bearer` 或 `MCP-Auth-Token` 头；无效或已撤销回 401。
2. **库级开关**：token 合法还不够，它绑定的班级库必须显式开启 MCP（默认关闭，装了服务不等于对外开放）。没开回 403，与「token 无效」区分开。
3. **表级权限**：老师在「MCP 数据权限」里关掉的表，猜到表名也读不到。报错文案必须指出设置位置，否则模型会把「被关掉」当成「没有数据」。

两个实现约束：

- **slug 不进工具参数**。它由 token 绑定，经 `AsyncLocalStorage`（异步上下文存储）传给工具层，外部客户端无法在参数里伪造 slug 越权访问别的班。
- **请求体解析排在鉴权之后**，上限 1 MiB。鉴权前解析等于让没有 token 的请求也能分配整份请求体内存。

#### 6.4 令牌存在哪

| 位置 | 内容 | 保护方式 |
| --- | --- | --- |
| `core/.mcp-tokens.json` | hash → slug 索引、有效期、撤销与挂起时间 | 文件权限 0600，临时文件 + 改名原子替换 |
| 绑定班级库 `mcp_tokens` 表 | 令牌明文 | 随班级库一起加密（主密钥包裹库钥匙） |

- 鉴权只读 core 索引：请求进门就能判断真假与绑定库，不必打开加密库。
- 「复制令牌」要明文，必须 `withDb(slug)` 读绑定库，并校验调用方 slug 与记录一致，防止拿 A 班的 id 读 B 班明文。
- 有效期只认五档（1 / 2 / 30 / 180 / 365 天），其它取值按「不过期」处理；字段缺失或不可解析同样按不过期，避免老令牌被误杀。
- 登出只挂起（`suspended_at`），重新登录自动恢复；改密、重置恢复词、删账号才按班级整批撤销。
- 删除记录只允许针对已撤销或已过期的令牌，活令牌必须先撤销，保留追溯。

跨库两写给这条链路留下两个特有故障：

- **创建中途崩溃**：先写库内明文、再写 core 索引；索引失败会补偿删明文，进程在两步之间被强杀则留下「库里有、索引没有」的孤儿明文。启动后延迟 4 秒异步清扫，判据只认这一个方向——反过来「索引有、库内无」是合法状态（老令牌没有明文副本，鉴权仍可用）。
- **撤销时库打不开**：core 已标记撤销，鉴权层立即生效；库内明文删除失败不阻断撤销，等库下一次可写时再清。

#### 6.5 限流与积压

| 桶 | 额度 | 依据 |
| --- | --- | --- |
| 读 | 160 次/分钟 | 「把全班过一遍」约 20~25 次，留 5 倍余量 |
| 搜索 | 60 次/分钟 | 跨表模糊匹配是最贵的读，正常一次对话 2~5 次 |
| 写 | 10 条/分钟 | 批量导入 50 人只算 1 条，正常碰不到 |
| 待确认积压 | 30 条 | 只限速率挡不住「每分钟 9 条刷一小时」 |

- 写操作唯一的闸门是老师那一下确认，排队堆到几百条时只能闭眼点：技术防线没破，人的注意力先崩。
- 额度在工具执行前**原子预占**（同步完成，中间无 `await`）。参数错、积压满、建提案失败都回退预占，否则 AI 改两遍字段名就把自己锁死。
- 被拒也写访问记录，否则页面只显示「AI 今天没干活」，看不到被挡了几百次。
- 分桶键是「库标识 + 桶名」，不同班级互不牵连；固定 60 秒窗口在跨窗口边界最坏放过 2 倍流量，本地单用户场景不值得引入滑动窗口的记账成本。
- 刻意不做成用户可配：这是护栏不是偏好，调低会削弱自身防护，设成 0 等于开洞。

#### 6.6 提案状态机

`pending`（待确认）→ `processing`（已被某次确认抢占）→ `confirmed` / `failed` / `rejected` / `expired`。

| 环节 | 实现 | 保证 |
| --- | --- | --- |
| 创建 | 建之前再数一次 24 小时内的 `pending` | 与限流的积压闸门对齐，最后一道原子防线 |
| 抢占 | 一条 `UPDATE` 把 `pending` 改成 `processing` | 并发两次确认只有一次能往下走 |
| 执行 | 事务内逐条写 → 登记撤销 → 定稿 | 崩溃整批回滚，状态停在 `processing` |
| 重抢 | `processing` 超过 10 分钟允许再抢 | 无响应的提案不会既不能确认也不能拒绝 |
| 过期 | 读取时惰性把 24 小时前的 `pending` 标为 `expired` | 陈旧的写意图不无限期悬着 |
| 裁剪 | 只删已处理历史，`pending` / `processing` 不参与 | 少一条等于吞掉一次外部写入意图 |

- 批量提案在同一事务内执行，任一条失败抛错整批回滚。必须抛错而不是返回错误对象：返回对象时事务照常提交，前面几条已经落库，「整批不生效」就成了假话。
- 撤销登记与写入同事务，`origin`（撤销批次标识）用提案 id：一次确认的多条操作天然成一批，可按批回退，跨会话与重启都还在。
- 自动执行是显式开关（默认关闭），读开关失败一律当关闭；即使开启也走完整确认链路（认人、改名级联、删学生连带清理、撤销登记），不另写一份写入逻辑。

#### 6.7 脱敏与出站口径

- **出站**：先剥掉 `__v`（库内版本标记，外部模型会当成真实列照抄），再按 MCP 那份隐私配置替换成 `S-` / `P-` 代号。替换失败**不返回原文**，改为「本次结果暂不可用」——把真名真号交给外部模型正是这道开关要防的事。
- **入站**：写回前把代号还原成真值；还原不掉的代号直接拒绝，绝不落库。
- **错误**：完整现场只进本地日志；返回给客户端的文案走 `publicToolError`（对外错误文案），业务错误原样给出，SQL、文件路径、堆栈一律换通用文案。转发器复用同一份函数，避免两处正则漂移。
- **访问记录**：读只落元信息（表名、行数、成败），不复制数据内容；被表级权限拒绝单独记 `denied`，这是权限确实生效的证据。

#### 6.8 转发器的地址发现

客户端配置里的 URL 是复制那一刻的快照，而后端首选端口被占用时会顺延。转发器按「环境变量 → 运行端口文件 → 默认端口」逐个试连，第一个连上为准；运行端口文件接受 `mcpUrl`、`origin`、`port` 三种形态，半截 JSON 与权限错误一律当「没有」，继续试下一个。老配置没有该环境变量时，按三个常见 userData 目录名猜一次。

stdout 是 JSON-RPC 通道，任何日志必须走 stderr；启动失败时 stderr 直接进客户端日志。

#### 6.9 失败形态

| 触发 | 表现 | 处理 |
| --- | --- | --- |
| token 有效但库未开启 MCP | 403 | 提示去设置里开启，不当作 token 失效 |
| 表被老师关闭 | 工具返回「已在设置中关闭」 | 文案带设置路径，避免模型以为数据为空 |
| 提案超 24 小时未处理 | 惰性标为 `expired`，确认被拒 | 外部客户端重新提交 |
| 确认时进程崩溃 | 写入回滚，状态停在 `processing` | 10 分钟后可重抢，不会写两遍 |
| 批量第 N 条失败 | 整批回滚，回执带失败序号 | 修正后重提，不原样重试 |
| 脱敏替换失败 | 返回「结果暂不可用」 | 不降级为原文输出 |
| 后端端口变化 | 转发器试连下一个候选 | 已配好的客户端不必重配 |

**实现位置**：网关与工具注册在 [`mcp.server.js`](../../../student-backend/routes/ai/mcp/mcp.server.js)，管理接口在 [`mcp.routes.js`](../../../student-backend/routes/ai/mcp/mcp.routes.js)，工具实现在 [`mcpTools.js`](../../../student-backend/services/mcpTools.js)，提案在 [`mcpProposalStore.js`](../../../student-backend/services/mcpProposalStore.js) 与 [`mcpProposalExec.js`](../../../student-backend/services/mcpProposalExec.js)，令牌在 [`mcpTokenStore.js`](../../../student-backend/services/mcpTokenStore.js)，限流在 [`mcpRateLimit.js`](../../../student-backend/services/mcpRateLimit.js)。

---

## 验证与注意事项

- **表白名单**：`READ_TABLES` / `WRITE_TABLES` 是唯一可触达的表；新增表必须两边同步，否则工具不可见。
- **字段消毒**：提案落库前统一走 `services/sanitize` 与 `ai.helpers.normColVal`，禁止直接拼 SQL。
- **提案需确认**：`permissionMode='approve'`（默认）时前端必须二次确认；自动模式仍走同一套校验。
- **快照兜底**：批量写前可 `POST /api/ai/snapshot`，失败可 `POST /api/ai/snapshot/restore`。
- **撤销联动**：写操作后登记 `/api/undo`，`runUndoChange` 让模型也能撤销自己刚做的事。
- **文件上传**：临时目录 `os.tmpdir()/ai-uploads`，解析完成即删；超大文本截断 100000 字符。
- **MCP 默认关闭**：库级开关未开启时一律 403；令牌与内置助手的 JWT 互不通用，撤销令牌不影响登录。
- **MCP 写入只走提案**：`propose_*` 不落库，确认入口只有 `McpProposalsDialog` 与显式开启的自动执行；新增可写表要同时改 `WRITE_TABLES` 与权限面板。
- **脱敏失败不降级**：出站替换抛错时返回「结果暂不可用」，不得回退成原文——否则开关等于没开。

### 验证

- 单测：`testjs/units/frontend.test.js`（图表解析、`collectPdfText` 边界）。
- MCP 单测：`testjs/units/ai/` 下 `mcp-*.test.js` 共 13 个（服务端鉴权、限流、令牌存储、提案历史、跨班越权、错误脱敏、转发器地址发现），另有 `testjs/units/backend/mcp-logout-suspend.test.js`（登出挂起）。
- 冒烟：`testjs/smoke/pptx-guard-test.cjs`、`testjs/smoke/api-routes-test.cjs`（含 AI 路由）。
- 手工：设置页「测试连通」→ 发一条只读提问 → 一条写提案（确认后检查撤销栈）。

---
