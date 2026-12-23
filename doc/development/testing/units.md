# 单元测试（`testjs/units/`）

<!-- doc-tree:start -->
## 本篇涉及的文件

只展示本篇会讲到的代码文件；模块内其余文件见同级 README。

```text
classnest/
└── testjs/
    └── units/
        ├── account/
        │   ├── auth-policy.test.js  # 登录保持天数（按账号）：默认 30 天、按账号隔离、派生值自洽（续签窗口必须 < 天数、名单清理期必须 > token 寿命）、改名搬迁、坏文件退回默认
        │   ├── auth-register-resolve.test.js  # 注册建库后定位新账号的窄窗口（V9-K03-05）：重试一次，仍失败回滚建库；真跑 + 两条变异反证
        │   ├── auth-sync.test.js  # 跨窗口登录态同步（v6 · 2-3b）：滑动续期只换 token 不算换人；换号/登出先清用户级缓存再广播 AUTH_CHANGED_EVENT，三个窗口入口共用一份判定
        │   ├── account-data-dialog.test.js  # 查看 AI 记录时管理弹窗必须保留、聊天记录弹窗层级更高
        │   ├── login-contrast.test.js  # 登录页文字对比度按 WCAG 现算：登录页直接压在背景图上、卡片是半透明玻璃，换背景图就可能…
        │   ├── login-file-picker.test.js  # 「从备份包迁移」唯一文件入口：只收 .zip，本页切恢复形态并 peek 包元信息；.db/.json 给提示
        │   ├── restore-view.test.js  # 恢复并回登录页内部形态：选包后 peek 口令框、设密带凭据、残留 token 三处防线
        │   ├── session-revocation.test.js  # 凭证变更 → 全账号会话失效（A1-16）：账号维度必须是 (userId, dbSlug)…
        │   ├── sessions-ttl.test.js  # 会话名单的活动时间与清理（V5-009）：at 改为最后一次活动时间（1 小时节流落盘），否…
        │   ├── token-renewal.test.js  # 滑动续期「换代即作废」（X2-08）：响应合法，唯一线索是「发请求时是哪一代」；代次不符一律…
        │   ├── user-scoped-race.test.js  # 换号后在途请求不得写回（V5-004）：请求发出时记登录代次，响应回来代次变了就丢弃并重拉
        │   ├── account-delete-all-classes.test.js  # 删账号销毁全部班级（1-11 / #4）
        │   ├── account-rename-visibility.test.js  # 多班改名后其它班仍列在登录列表（1-3 / H2）
        │   ├── auth-expired-clears-user.test.js  # 401 失效必须换「人」，不能只丢 token（v7 §5-2）
        │   ├── auth-recover-hash-sync.test.js  # 恢复改密必须同步账号权威哈希（1-1 / #3 / 独立 H1）
        │   ├── auth-recover-multi-class.test.js  # 恢复词定位按账号去重：同账号多班不得当成多个账号（2026-12-14）
        │   ├── auth-recover-revoke-all.test.js  # 恢复改密吊销账号全部班级会话（1-2 / N1 / H7）
        │   ├── auth-recovery-rename-fallback.test.js  # 改名后本机恢复通道仍可用（2-2 / 第二轮 N4）
        │   ├── auth-user-store-sink.test.js  # users 表「登录前路径」的 SQL 出口判据
        │   ├── login-days-sign-key.test.js  # 登录保持天数签发键（2-3 / 第二轮 N3）
        │   ├── logout-toast.test.js  # 主动登出必须是「已退出登录」，不能变成红色「登录已过期」
        │   ├── logout-quiet-window.behavior.test.js  # 登出静默窗口真行为：标记/超时/清窗/setAuth 自动关窗 + 变异反证（V10-U02-02）
        │   ├── privacy-cache-invalidate.test.js  # 1-9 遗留：脱敏映射必须随库内数据自动失效
        │   └── mcp-revoke-failure.test.js  # V12-01：MCP 令牌吊销失败留日志 + 收集受影响 slug，六条响应带 partial 警告
        ├── ai/
        │   ├── ai-doc-transaction.test.js  # AI 单块写入（POST /api/ai/doc）的「校验 + 快照 + 写入」同事务：校验…
        │   ├── ai-limits.test.js  # AI 链路的边界校验与预算闸门：①上游 tool_call 的空 id / 空 name /…
        │   ├── smart-group-student-id.test.js  # 智能分组写回同名定人：emit 带 id 矩阵（组:位置），写回按 id 落，同名两人不同组不合并
        │   ├── smart-group.test.js  # 智能分组算法（SmartGroupDialog.pipeline.js）的回归：这套算法此前…
        │   ├── ai-subagent-live.test.js  # 子助手轨迹实时下发、done 覆盖实时结构、缩进与聊天气泡复制豁免
        │   ├── ai-tool-evidence.test.js  # AI 工具调用证据跨轮可见 + 收尾对账（process_json 必须被读回）
        │   ├── mcp-forwarder-discovery.test.js  # MCP 转发器的后端地址发现：env → 端口发现文件 → 默认端口
        │   ├── ai-batch-cascade-undo.test.js  # AI 批量删学生的级联撤销（1-4 / 第二轮 N2）
        │   ├── text-file-decode.test.js  # AI 附件文本解码：UTF-8 严格解失败回退 GBK（5-7 / 乱码）
        │   ├── ai-batch-rename-cascade.test.js  # AI 批量改学生姓名级联（3-1 / #44 / 独立 M2）
        │   ├── ai-busy-queue.test.js  # 忙碌队列丢附件 + 部分失败无法撤回（3-4 / #17）
        │   ├── ai-live-mirror.test.js  # 悬浮窗同步进行中任务：镜像发布/会话隔离/过期 + 变异反证
        │   ├── ai-incremental-fetch.test.js  # 增量拉取：after_id 真库分页方向 + 接线 + 变异反证
        │   ├── ai-human-request.test.js  # 关窗不停任务：浮窗常驻 + 人工请求弹窗 + 关窗拒绝 + 锁住
        │   ├── ai-checks-read-scope.test.js  # 1-6 遗留：体检 / 冲突 / 指数工具的表级读闸门
        │   ├── ai-memory-load-guard.test.js  # V10-F02-03：记忆读取失败不得静默回空后覆盖（纯函数真跑 + 变异反证）
        │   ├── ai-reasoning-passthrough.test.js  # 思考模式多轮必须回传 reasoning_content（从 process_json 回收 + 变异反证）
        │   ├── ai-upstream-error.test.js  # 上游错误给人话 + code：402 余额不足不给重试（映射真跑 + 变异反证）
        │   ├── ai-privacy-batch3.test.js  # AI 数据保护第 3 批：全出口补齐
        │   ├── ai-privacy-batch4.test.js  # AI 数据保护第 4 批：按表关闭 + web_search 拦截 + 前端设置
        │   ├── ai-privacy-batch5.test.js  # AI 数据保护第 5 批：电话宽松格式校验
        │   ├── ai-privacy-outbound.test.js  # 脱敏异常不发原文 + 附件文件名出站替换（1-9 / #1）
        │   ├── ai-dev-prompt.test.js  # 开发提示词只在源码模式注入：默认生产版 + 打包运行时双保险 + 变异反证
        │   ├── ai-read-tables-known.test.js  # AI 表名单不许手抄出幻觉表（V9-I-75）：三个名单的键都必须在 tableRegistry；每个可读表空库真 SELECT 一次；可写表必须在可读名单里
        │   ├── ai-page-context.test.js  # 页面感知：白名单键才有提示、脏值等于没传；表名与写权限标注和全局名单对账；页面键必须出现在 router 的 name 里
        │   ├── ai-message-page.test.js  # 提问页留档：新库带 page 列、索引库跑同一条版本链不炸、脏值落空串、模型侧读不到这一列
        │   ├── ai-privacy-wiring.test.js  # AI 数据保护第 2 批：存储开关 + 最小闭环接线
        │   ├── ai-privacy.test.js  # AI 数据保护第 1 批：纯模块判据，不接线、零行为变化
        │   ├── ai-read-scope-gate.test.js  # AI 读权限闸门覆盖派生读工具（1-6 / #38）
        │   ├── ai-rollback-busy.test.js  # 回退会话期间忙碌锁（3-3 / #40）
        │   ├── ai-rollback-batch-flip.test.js  # 消息回退三路径走批量撤销：跳过已撤/整批原子 + 提示弹窗接线 + 变异反证
        │   ├── ai-exec-undo-origin.test.js  # AI 提案写数据的撤销 spec 必须带 origin：漏带会被判手改、不折叠（逐项写入 + doc + batch 全路径 + 变异反证）
        │   ├── ai-mcp-single-change-source.test.js  # AI/MCP 单条改动来源：sourceOfOrigin 全形态 + 真库 MCP confirm 落 mcp
        │   ├── ai-single-change-source.test.js  # AI 单条 apply-batch 来源：真库落 ai_assistant，不带 origin 落 manual
        │   ├── ai-score-seat-layout.test.js  # 4-9 / H4：AI 的 score_weights 座位指数
        │   ├── ai-stream-class-scope.test.js  # 切班后旧 AI 流不得在新班执行提案（3-2 / #39）
        │   ├── mcp-auto-exec.test.js  # 「自动执行提案」开关
        │   ├── mcp-cross-class-scope.test.js  # MCP 令牌跨班越权 + 限流原子性（2-10 / #8）
        │   ├── mcp-privacy-split.test.js  # 数据保护「分权」：AI 与 MCP 各一份配置
        │   ├── mcp-privacy.test.js  # U6：数据保护真正作用于 MCP 读写（不是假开关）
        │   ├── mcp-proposal-history.test.js  # 提案的「未处理 / 已处理」两栏与保留条数
        │   ├── mcp-proposal-undo.test.js  # 提案可撤销重做：单条/批量/删除回原值、重复撤销不重复改、入口只给 confirmed、撤销方向由后端下发（重开窗口仍显示已回退）
        │   ├── mcp-rate-limit.test.js  # 方向 B：工具调用频率闸门
        │   ├── mcp-read-scope.test.js  # U7：按表「完全禁止 AI 读取」在 MCP 三处读入口强制执行
        │   ├── mcp-server.test.js  # 方向 B（班集作为 MCP 服务端）端到端验证
        │   ├── mcp-token-copy-status.test.js  # 复制失败不能提示成功（v7 §5-8 / #27b）
        │   ├── mcp-token-store.test.js  # U4：令牌明文可复制（明文存加密班级库，core 只留索引）
        │   └── smart-arrange-save-guard.test.js  # 智能排表保存失败不能提示成功（4-6 / #43）
        ├── album/
        │   ├── album-merge-undo.test.js  # 合并相册的撤销（Q2-09）：建新虚拟相册 + 复制照片索引 + 删掉全部源相册作为一条撤销…
        │   ├── albumScan.test.js  # 相册扫描的「索引被误删/清空」防护
        │   ├── media-credential.test.js  # 静态资源凭据（V5-005）：打包版页面是 file://，取图属跨站，SameSite=L…
        │   ├── photo-info-cache.test.js  # 相册信息缓存（v6 · 1-4）：200 条上限 LRU、命中刷新顺序、换号清空；AlbumView 不再自带无上限 Map
        │   ├── thumb-cache.test.js  # 缩略图缓存三层（合并自 thumb-batch / thumb-cache-policy / thumb-idle）：A 淘汰策略纯函数、B 批量接口失败与「服务端没这张」语义分离（失败不写状态、网络恢复自动拿到 blob）、C 空闲 2 秒收缩集成
        │   ├── album-grid-rows.test.js  # 组内按行虚拟裁剪的算术与接线
        │   ├── album-paging.test.js  # 日期索引 + 日期游标分页，与全量路径同源
        │   ├── album-photo-focus.test.js  # 首页配图点进相册定位到这一张
        │   ├── album-photo-pages.test.js  # 日期分页纯逻辑（日期步进 / 锚点 / 合并已加载组）
        │   ├── album-random-thumb.test.js  # 首页随机配图接口（exclude 退回、X-Photo-Id）
        │   ├── album-resize-throttle.test.js  # 改窗口时别打断正在生成的缩略图
        │   ├── album-scan-incremental-thumb.test.js  # 增量跳过已有 vs 全量无条件重建
        │   ├── album-scan-two-phase.test.js  # 全量扫描先建索引再补缩略图
        │   ├── album-scan-status-failed.test.js  # 扫描状态带出读不出来的张数
        │   ├── album-thumb-priority.test.js  # 缩略图插队的粒度与中断
        │   ├── album-thumb-retry.test.js  # 缩略图 404 之后的自愈重试
        │   ├── album-virtual-all.test.js  # 虚拟相册整册全选（all_from 由后端展开）
        │   ├── thumb-purge.test.js  # 「清理图片微缩图」只删文件
        │   ├── thumb-sweep.test.js  # 「回收孤儿微缩图」的对账与删除
        │   ├── album-delete-compensation.test.js  # 删除照片双写失败补偿（2-5 / #13）
        │   └── album-dead-photo-restore.test.js  # 强杀半状态自愈：索引在、文件已进回收站时读路径搬回；无归档仍 404，不猜不造
        ├── backend/
        │   ├── ai-message-length.test.js  # 带图消息不被纯文本上限拦在库外：按内容形态选上限（20 万 / 12MB）+ 变异反证
        │   ├── api-proxy.test.js  # B1 的 /api 同源代理（v6 · 2-15）：只代 /api 与 /api/*、目标 URL 保留 query、方法/请求体/响应流透传、Host/Content-Length 被清理、后端不可达回 503
        │   ├── mcp-logout-suspend.test.js  # V9-I-22：登出后 MCP 令牌暂时失效（suspended_at），登录自动恢复 + 变异反证
        │   ├── backend-origin.test.js  # B1 地址口径（v6 · 2-15）：apiBaseUrl 永远相对、mediaBaseUrl 打包补后端、三处调用方共用；app:// 协议代理 /api，主窗口/引导/挂件不再换源
        │   ├── api-paths.test.js  # 认证端点路径单一来源：前端 apiPaths.js 的每个常量都在后端真实路由里存在（防止又…
        │   ├── rollcall-candidates.test.js  # 点名候选后端单源：一次请求返回按请假/临时学生开关过滤后的名单，口径与前端 leaveState 一致 + 变异反证
        │   ├── uploads-slug-guard.test.js  # 按班上传目录守卫：URL 班级号 != 媒体凭据 dbSlug 必须 401，防改 URL 串班读收据
        │   ├── undo-file-pending.test.js  # 文件补偿失败落成待办：入队去重、扫描收敛、到顶标 dead、未知 op 留痕
        │   ├── undo-photo-leftover.test.js  # 照片撤销/重做的文件补偿失败必须透传 leftover，不再只打日志
        │   ├── trash-recycle-ops.test.js  # 回收站恢复/删除/打包下载：一次磁盘中转、两处删除都二次确认、服务层不受展示上限
        │   ├── album-trash-restore.test.js  # 相册回收站恢复：按撤销记录还原原路径+索引，无记录时明确失败不造死索引
        │   ├── backend-boundary.test.js  # 写入边界与实际结构脱节：①PATCH /cell 是唯一不经过 normalizeSeats…
        │   ├── backend-consistency.test.js  # 跨库写补偿与信号透传：①PUT /username 的用户名存在两处（index.db 的 …
        │   ├── backend-date.test.js  # 后端日期工具（student-backend/utils/date.js）的回归。这些函数此…
        │   ├── backend-limits.test.js  # 无界资源与入口收敛：①ffmpeg 下载递归跟随重定向无次数上限 → 重定向环会无限递归爆栈…
        │   ├── backend-multiwrite.test.js  # 多步写的一致性保障：逐日/逐条的批量写若没有事务，中途失败会留下半截状态（补存留下部分快照、…
        │   ├── backend-sideeffect.test.js  # 校验阶段的副作用与文件+索引非原子：①assertDutyRefs 在校验阶段就写库（建临时…
        │   ├── route-error-leak.test.js  # 路由 catch 不泄漏内部错误：/db-encryption 的 NDJSON done 帧走 userError 脱敏 + 日志
        │   ├── slug-path-guard.test.js  # 六条 slug 路径入口统一 safeSlug 抛错（旧 default 兜底会静默混桶）
        │   ├── backend.test.js  # 后端数据层与纯逻辑：建表最终形态（四张合并表、旧逻辑名退化为只读视图、播种行数）、domai…
        │   ├── contract.test.js  # 已发布契约冻结（tableRegistry 的 CONTRACT）：32 表 / 15 视图 / 39 中文列 / 7 MCP 工具名只允许新增、不允许删除或重命名，备份包版本与实现一致；另含 JSON_VERSION 登记守卫（ai_settings 的 *_json 列 + 源码 packJson 的字面量键）
        │   ├── diff-schema.test.js  # converge 对账的判定语义真跑：缺表/缺列/缺索引/缺视图 + 同名类型冲突；放宽 hasView 判定的变异反证
        │   ├── batch-delete.test.js  # 批量删除端点（v6 · 1-8）：一次 POST 删 N 条、position 重排、脏 id 整批回滚、minCount 不绕过、单条 DELETE 保留
        │   ├── backup-archive.test.js  # 账号包的写包器「带全了哪些东西」（manifest 不带版本号；N2-02）：库三件套（含 -wal / -shm）+ 长期…
        │   ├── export-verify.test.js  # 导出转正闸：真写包再真回读，清单篡改 / 库截断 / 容器口令错都挡下；摘掉 integrity_check 的变异反证
        │   ├── backup-mutex.test.js  # 导出 / 恢复互斥（v11 · INCR-06 / INCR-13）：第二个人拿不到且知道谁在跑、跨类型也互斥、释放幂等不误删后来者的锁
        │   ├── backup-restore.test.js  # 还原侧的「允许动现有文件的时机」：解包与逐项校验先做完（缺项 / 内容被改 / 名字不安全都…
        │   ├── backup-wal-roundtrip.test.js  # 备份一致性真库往返（v8 · 5-1 / N2-01）：连接常开+WAL尾页复现「刚编辑就备份」——checkpoint 并回主库、恢复侧回放 srcWal
        │   ├── db-size-probe.test.js  # 库体积探针（v6 · 0-4）：明文库读出 page_count/freelist、非法库标 encrypted、目录只认 .db、自证脚本能跑通
        │   ├── db-master-key.test.js  # 数据库主密钥 safeStorage 异步化（Electron 46 适配）的行为回归：①只…
        │   ├── export-filename-header.test.js  # 导出文件名 ASCII 安全：中文塞 filename 会让 setHeader 抛 ERR_INVALID_CHAR
        │   ├── security-transition.test.js  # 安全等级切换的意图标记：主密钥加密落盘、完成标记、原子写 + 变异反证
        │   ├── security-rollback.test.js  # 切换整笔回滚：库/登记/两处密码哈希真还原、幂等、失败保留锚点
        │   ├── security-recovery.test.js  # 启动自愈三分支（无意图/已完成/未完成）+ app.js 监听前调用接线
        │   ├── get-share.test.js  # 通用 GET 在途共享（v6 · 1-7）：同 key 并发只发一次、TTL 复用/过期重发、换号旧响应作废、写操作只清缓存不取消在途、key 判定与上限淘汰
        │   ├── orphan-check.test.js  # 只读孤儿检查器的可信度（v6 §0-4）：一个「永远返回 0」的检查器最容易是假的，所以把 …
        │   ├── overview-endpoints.test.js  # 座位/值日首屏概览（P3-15）：overview 与各单端点逐字段一致、名册只含 id/姓名/学号、前端首屏 1 请求且失败回退
        │   ├── receipt-kind.test.js  # 收据 Office 文件打不开（4-1）：校验层按魔数分出 ooxml / ole，落库前必…
        │   ├── restore-bak-wal.test.js  # 恢复失败回滚壳必须含 WAL 尾页（D-027）：evictConn 前留底侧车、回滚按同 basename 落位重放；真跑 + 落位变异反证
        │   ├── restore-bundle.test.js  # 恢复的完整性预检（V4-B05-13）：先写临时文件 → integrity_chec…
        │   ├── save-outcome.test.js  # save-file 三态判定（V5-002）：ok / fail / canceled 互斥…
        │   ├── schema-foreign-keys.test.js  # 外键声明（N2-03 第一步）：10 处 ON DELETE CASCADE 齐全、3 处（c…
        │   ├── search-limits.test.js  # 全局搜索分页（P3-08）：根因是没有分页而非上限太小 —— LIMIT ? OFFSET …
        │   ├── sequenced-cache.test.js  # 带账号代次的进程内缓存（P0-6）：TTL 复用 + 写入前核对代次 + 失败不缓存；inv…
        │   ├── single-flight.test.js  # 启动单飞守卫（P0-5）：并发调用只跑一次且拿到同一 Promise，同步副作用不延后微任务…
        │   ├── undo-batch-coverage.test.js  # 一次动作改多行必须整批可撤（Q2-04 / Q2-05 / Q2-06）：row_reord…
        │   ├── undo-batch-flip.test.js  # 消息回退批量撤销接口：跳过已撤/失效、其余同一 SAVEPOINT 整批执行；畸形 id、跨状态、变异反证
        │   ├── undo-cascade-same-tx.test.js  # 级联删除与撤销登记同事务（v8 · 5-2 / Q2-01）：删除后 undo_history 立即可见；登记失败连七处清理一起回滚
        │   ├── undo-recorder.test.js  # 撤销登记只能有一个入口（Q2-10）：失败必须弱提示、不许 .catch(() => {})…
        │   ├── leaves-paging.test.js  # 请假列表分页与「今日到班」范围
        │   ├── live-blocks.test.js  # AI 流式渲染按块缓存（切块不改变渲染结果）
        │   ├── undo-retention.test.js  # 撤销记录默认永久保留（不再每 key 50 条自动删）+ retention 接入 undo + key 固定字面量
        │   ├── undo-paging.test.js  # GET /api/undo 分页契约：limit/offset/total、id DESC 新在前、不传 limit 兼容、参数校验 + 变异反证
        │   ├── undo-sql-outlet.test.js  # 撤销域 4 个文件不许有裸 SQL（M12-B8）
        │   ├── undo-replay-sanitize.test.js  # 撤销回放前按列级规则清洗脏值（X3-06）
        │   ├── access-log.test.js  # 数据访问记录（schema.log.js / accessLogStore / 接口）
        │   ├── access-timeline-total.test.js  # 访问记录时间线的「条数口径」（#33）
        │   ├── backend-kill-tree.test.js  # 后端子进程必须整树清理，不留孙进程
        │   ├── backup-key-scrypt.test.js  # 备份包口令派生必须是有 salt 的 scrypt
        │   ├── export-password.test.js  # 导出密码强制独立并满足最低强度（X-04）
        │   ├── cors-origin-null.test.js  # CORS 不许无条件信任 Origin: null（判定函数边界）
        │   ├── cors-mechanism.test.js  # CORS 白名单/暴露头固定机制：AST 抽产品配置 + 真 cors/express 请求，不写死源码文本
        │   ├── data-checks-dangling.test.js  # 数据体检的「孤立数据」规则
        │   ├── date-column-validation.test.js  # 日期列拒绝非法日期（4-2 / #61）
        │   ├── column-rules-ddl-parity.test.js  # 列级规则列名 ↔ 真 DDL（v8 · 5-3 / Q4-01⑤）：PRAGMA 取真列集，规则列拼错/DDL 改名即红
        │   ├── filter-present-identity.test.js  # 点名候选名单按 ID 排除请假，不按姓名（v7 §5-4 / #20）
        │   ├── fk-probe.test.js  # 外键探测（施工清单 P0-1）
        │   ├── import-transaction-rollback.test.js  # 导入失败不留孤儿临时学生（2-1 / #14 / 独立 M3）
        │   ├── import-undo-same-tx.test.js  # 批量导入撤销同事务（V10-K03-01）：五路由 + 前端四调用点
        │   ├── not-found-404.test.js  # PUT/DELETE 不存在的 id 必须 404（4-3）
        │   ├── receipt-attach-rollback.test.js  # 收据关联写库失败要回滚弹窗列表（v7 §5-9 / #28）
        │   ├── receipt-media-token.test.js  # 收据预览/下载要走媒体凭据刷新（v7 §5-9 / #28）
        │   ├── restore-shared-dirs.test.js  # 恢复单班备份不覆盖全局共享文件（1-8 / #11）
        │   ├── restore-stops-scanner.test.js  # 整库恢复前停扫描子进程连接（2-6 / #12）
        │   ├── search-debounce-stale.test.js  # 防抖窗口里旧词的结果不许落地（v7 §5-9 / #28）
        │   ├── duplicate-name-pick.test.js  # 手工填表同名选人：班干部点谁认谁 + 格内候选带学号
        │   ├── import-duplicate-name-pick.test.js  # 批量导入同名逐行选人（弹窗 + 后端按行 id 落库）
        │   ├── undo-result-toast.test.js  # 更改审查：回退/撤销/重做的结果走提示条
        │   ├── undo-rewind.test.js  # 撤销统一 B3 判据：「回退到这条记录之前」原子批量入口
        │   ├── undo-source-converge.test.js  # 撤销统一 B5 判据：三入口收敛到同一原子内核
        │   ├── undo-source-expected.test.js  # 撤销统一 B1+B2 判据
        │   └── write-scope-closed.test.js  # 「完全禁止」必须同时阻断写入（1-5 / #5 / M1）
        ├── desktop/
        │   ├── ipc-binary-payload.test.js  # IPC 大对象载荷（P3-07 / N2-07）：背景图走 ArrayBuffer 不再 base64；业务 ZIP 走磁盘中转且只允许搬临时目录内的 .zip
        │   ├── kill-tree.test.js  # 「杀进程树」端到端（V5-010/011/013）：真实三层进程树（父 → 子 → 孙），W…
        │   ├── main-ipc-contract.test.js  # 主进程 IPC 契约的行为断言：① ok/fail/canceled 三态互斥且带可读 me…
        │   ├── main-env.test.js  # 开发/打包判定（v6 · 2-20）：打包 / Electron45 源码 / 常规源码三种组合；main.env 之外不得再出现 app.isPackaged；关键模块接线
        │   ├── secure-channel-idle-sweep.test.js  # 安全通道空闲清扫（v6 · 1-5）：过期会话清掉、未过期不动；定时器幂等/unref/可停；只有 initMaster 成功才启动
        │   ├── updateIntegrity.test.js  # 更新下载校验：https 强制、大小与 sha256 核对、缺 digest 时降级为仅大小
        │   ├── widget-capture.test.js  # 浮窗截屏必须「自己先藏好」。工具箱浮窗是 transparent: true，Windows…
        │   ├── widget-clock-home.test.js  # 时钟面板轻点跳首页、拖动不误跳：真跑按下/移动/点击链路 + 抹守卫反证
        │   ├── widget-drag-session.test.js  # 悬浮工具箱拖拽收尾幂等：微信截图吞 mouseup 后由 pointercancel/blur/下次按下自愈，真跑状态机 + 变异反证
        │   ├── widget-data-changed.test.js  # 挂件不再只靠 5 分钟轮询（A5-02）：写请求成功后按域广播，基础设施写（聊天/相册/账户…
        │   ├── widget-overview.test.js  # 挂件单请求概览（P3-14）：5 份文档合成 1 条，名册只回 id/姓名
        │   ├── deferred-ipc-startup.test.js  # 延迟 IPC 注册全局化、低配模式已删除
        │   ├── packaged-csp.test.js  # 打包版 CSP 与构建产物内联脚本的对账
        │   ├── ports-config.test.js  # 端口单一口径：ports.json / 环境变量覆盖 / 运行期顺延后，主进程、后端、Vite、CSP 一起变
        │   ├── vite-outdir-empty.test.js  # 构建输出目录的小批量清空
        │   ├── app-wiring-static.test.js  # 后端 app.js 相关静态接线守卫聚合（相册定位/保活超时/收据归一/删学生放行）
        │   ├── dev-subwindow-identity.test.js  # dev 子窗口加载前必须校验页面身份
        │   ├── install-warmup-no-db.test.js  # 安装器预热不许建 index.db（否则跳过首启引导）
        │   ├── recovery-state.test.js  # 启动三分支判定 + 三界面接线守卫（含变异反证）
        │   ├── history-dirs.test.js  # 历史目录列表记录/去重/排序/上限（含变异反证）
        │   ├── history-verify.test.js  # 历史目录两级校验：文件快检 + 目标 key 解密
        │   ├── history-ipc.test.js  # 恢复 IPC handler：校验失败不改、成功才切指向+重启
        │   ├── installer-path-guard.test.js  # 安装路径手输守卫：盘根/系统目录/Program Files 根目录 + 下一步拦截面顺序
        │   ├── secure-channel-smoke-gate.test.js  # 安全通道 smoke 不许凭部分 PASS 假绿
        │   ├── mock-update-server.test.js  # 本地 mock Release：真发 HTTP 请求、核对 digest 与预览包挑选
        │   ├── updater-manual-install.test.js  # 更新链不执行下载的 exe：只定位安装包，由用户双击
        │   ├── usb-auto-open-generation.test.js  # 关闭后迟到探测不开新盘（3-6 / #41）
        │   ├── usb-auto-open-persist.test.js  # USB 开关写盘失败不能假装成功（#46）
        │   ├── widget-apps-edit.test.js  # 常用软件编辑体验：虚影日/夜取色、编辑按钮过渡、删除二次确认（含三处变异反证）
        │   ├── widget-apps-save-queue.test.js  # 桌面挂件「常用软件」保存：连续编辑必须按顺序落库（审查 v7 · #75）
        │   └── write-probe-sweep.test.js  # 数据目录写探针残留清扫（V9-E01-02）：只删 `.write-probe-<纯数字pid>`，用户文件与近似名一律不动；目录不存在不抛、重复清扫幂等
        ├── duty/
        │   ├── duty-config.test.js  # 值日列名按模式分键（daily 星期 / big 分组名 + 全部）后的读写对称：读走 re…
        │   ├── duty-dedupe-whole-table.test.js  # 「整表去重」开关必须真的生效（A3-01）：ctx 里状态都是 ref/computed，r…
        │   ├── duty-dimension-fail-visible.test.js  # 切换分组维度失败要「让用户看见」（V10-F02-06）：真跑 dimension.js，失败必调 showReject + 写 rejectText，成功不弹提示
        │   ├── duty-index.test.js  # 值日指数累加单源化：展示值与排表账本共用 accumulateDutyIndex，只有结算区…
        │   ├── duty-ordered-arrange.test.js  # 独立条件「顺序选项」：行优先 / 列优先与反向只作用于行内、列内，不改变跨行列的填充顺序
        │   ├── duty-packed-arrange.test.js  # 「随机分组」接入流水线：与 duty-packing 分工不同，这里锁「整条 pipelin…
        │   ├── duty-packing.test.js  # 分组装箱 + 整天随机映射内核：intactGroups 必须能从 buckets 反推（不…
        │   ├── duty-save-transaction.test.js  # 建档副作用与写入同事务（N2-06）：PUT /api/duty/save 的 valida…
        │   ├── duty-settings-hydrate.test.js  # 值日设置弹窗「首次打开即初始化」：父组件按 mounted 标记懒挂载，首次挂载时…
        │   ├── duty-slot-warning.test.js  # 「值日位置不足，有 X 人排不进」确认框：X 必须来自 shortageCount 单源；「…
        │   ├── duty-weight-linkage.test.js  # 权重表多子行联动：底层一个项目只有一个权重值，编辑任一子行必须同步到该项目所有天，一维表按均…
        │   ├── leave-state.test.js  # 「今天在不在校」的唯一口径（utils/leaveState.js）。回归首页右上角「请假 …
        │   ├── leave-undo-wiring.test.js  # 请假记录全链路撤销（Q2-05）：新增（弹窗 / 行内）、编辑、删除、销假、撤销销假都要登记…
        │   ├── leave-return-batch.test.js  # 批量销假端点：一次请求写完全部 id，回 updatedIds / missingIds（P3-11）
        │   ├── duty-arrange-scope-labor.test.js  # 值日智能排表的作用域与特殊劳动（v7 §5-5）
        │   ├── duty-cell-undo.test.js  # 值日表「按格撤销」
        │   ├── duty-hitday-backfill.test.js  # 大扫除补存只写命中日（审查 v7 · #79）
        │   ├── duty-ledger-by-id.test.js  # 值日账本按「学生身份」而不是按姓名统计
        │   ├── duty-mode-snapshot.test.js  # 值日切模式不写旧数据到新模式（3-7 / #50）
        │   ├── duty-student-id.test.js  # P2-2：值日格存学生 id
        │   ├── duty-template-delete.test.js  # 删学生要连值日模板一起清（2-11 / #9a）
        │   ├── duty-weight-mode-guard.test.js  # 值日权重表不能与设置抢跑、也不能被旧模式覆盖（v7 §5-7 / #25a）
        │   ├── leave-provisional.test.js  # 请假里的名册外姓名（P0-2 / P0-3 口径对齐）
        │   ├── leave-quick-tomorrow.test.js  # 「明天全天」= 明天 7 点 → 后天 7 点（v7 §5-7 / #25b）
        │   ├── leave-timeline-search.test.js  # 时间轴「任意关键词」搜索的索引边界
        │   └── rollcall-exclude-absent.test.js  # 「点名排除没有在校的同学」开关全链路
        ├── meta/
        │   ├── u02-02-runtime-oracle.test.js  # V10-U02-02 守卫：被点名的 14 个文件必须保留真跑回放或显式 @oracle
        │   ├── about-update-dialog.test.js  # 版本弹窗手动安装入口：两个按钮的模板绑定与 script 定义对账
        │   ├── architecture-guard.test.js  # 架构守卫（v6 · 6-2 / 6-3）：①schema/*.js 的 CREATE TAB…
        │   ├── changelog.test.js  # 更新历史解析：版本标题写法（v 前缀 / · 分隔 / 括号日期）、条目清理、HTML 注释…
        │   ├── docs-counts.test.js  # 文档计数唯一来源（v6 · 5-3）：①9 项计数都能从源码现算，且每份文档里确实存在可替换…
        │   ├── doc-written-style.test.js  # 书面语守卫：词表无重复且每条给出替代写法；正例能命中口语、反例不误伤「跳转/脏值/毛玻璃/分别用」；代码围栏与豁免行不报；全仓文档零命中；docs-verify 接在同一份词表上
        │   ├── mutate-restore.test.js  # 变异脚本 SIGKILL 残留兜底：真跑磁盘快照/恢复/清标记 + 摘掉写回的变异反证
        │   ├── event-loop-stats.test.js  # 主进程事件循环延迟（v6 · 0-7）：ns→ms 口径、空 histogram 返回 null、start 幂等、stop 后不读数；perf-snapshot 带 eventLoop、启动后 3s 观测窗口
        │   ├── first-paint-batching.test.js  # 首屏并发编排（F07-10）：设置页非首屏请求进延迟清单、首帧后逐条发；课表页首屏不拉历史周，切页签仍拉
        │   ├── inp-longtask.test.js  # 主线程长任务观察（v6 · 0-2）：16ms 起记录、不支持时不装配、observe/单条 onRecord 抛错不影响后续；longTasks 必须随 INP_REPORT 落盘且 reset 清空
        │   ├── log-rotator.test.js  # 日志体积收口（v6 · 1-1）：超限只留尾部、串行追加不乱序、四个出口共用轮转器；接线判据锁 backend.log 全程异步
        │   ├── pkg-size-probe.test.js  # 打包体积探针（v6 · 1-12）：字节格式化边界、分桶（asar/根依赖/后端依赖/locales/根二进制）、汇总降序累加、生产依赖全部可解析
        │   ├── probe-gating.test.js  # 探针闸门登记（X1-02）：run-probes 白名单里的脚本必须真实存在；IPC 四件套（guard/policy/usage/contract）必须在白名单里
        │   ├── seed-safety-guard.test.js  # 数据灌库脚本误写保护（C-053）：远程/非默认账号/无 --yes 必须拒绝，子进程真跑四组合
        │   ├── paths-root-probe.test.js  # 测试自举路径（V9-T01-01/02）：找不到项目根时诊断列出每层路径并提示大小写；ROOT 必须是 realpath；_source-scan 不许自己拼根
        │   ├── test-assets.test.js  # 测试资产自身的回归（批 19 B13 5 条 + B14 8 条）：这些修的是测试与工具自己…
        │   ├── about-license-timeout-recover.test.js  # 超时后又加载成功要清掉错误（#48）
        │   ├── async-scope-guard.test.js  # 旧请求覆盖当前状态（3-5 / #18 #45 #55 #27a）
        │   ├── audit-coverage.test.js  # 覆盖矩阵检查器的自测与变异反证
        │   ├── draft-release-assets.test.js  # 草稿发布的产物 glob 必须匹配实际下载层级
        │   ├── fixture-data-dir-isolation.test.js  # 测试夹具不许继承外部 DATA_DIR
        │   ├── frontend-relative-imports.test.js  # 前端相对 import 必须指向真实存在的文件
        │   ├── startup-path-guard.test.js  # 启动期断链：主进程相对 require 与 Vite 预热清单必须指向真实文件
        │   ├── json-version.test.js  # JSON 列的 __v 结构版本标记
        │   ├── smoke-skip-gate.test.js  # CI 不许让关键 smoke 用例静默跳过
        │   └── smoke-truthfulness.test.js  # 四处「测试工具假绿」修复的判据
        ├── runtime/
        │   ├── client-cache.test.js  # 用户作用域缓存：旧令牌必须失效、某个清理函数抛错不能拖垮登出、两个缓存模块确实登记了清理函数
        │   ├── disposables.test.js  # 「资源随作用域释放」底座语义：登记的定时器/周期器在 dispose() 后不再触发、lis…
        │   ├── lifecycle-resources.test.js  # 定时器/监听器配对守卫（v6 · 1-11 + 1-13）：setInterval 必须有 clearInterval 或 d.interval；window/document 级 addEventListener 必须被移除/登记/once/signal 覆盖；豁免表不得过期
        │   ├── perf-mem.test.js  # 导出内存探针（v6 · 0-5）：默认关闭时 snapshot 为 null 且不打日志；PERF_EXPORT=1 时打 rss/heap/external 差值；导出路由 finally 成功/失败都留痕
        │   ├── perf-mark.test.js  # 首屏分段打点（v6 · P1-01）：①perfNow 是 epoch 毫秒、能与后端/主进…
        │   ├── slug-scopes.test.js  # 按库隔离状态底座行为契约：两库同号 id 互不覆盖、totalSize() 为各桶之和、pe…
        │   ├── startup-io.test.js  # 启动期同步 IO 打点（v6 · 1-10）：开关未开不安装、计时不改语义（返回值/异常透传）、重复安装不叠加、summarize 落启动时间线
        │   ├── deferred-route-gate.test.js  # 让路链路由的按需注册门卫：请求命中未挂载前缀就同步挂上再 next（重启后座位表 status 404）+ 变异反证
        │   ├── backend-fail-reason.test.js  # 启动失败页的原因链路：ENOENT / EADDRINUSE / SQLite 锁 → 白名单 kind（A 主进程归一：去栈、脱敏 %USERPROFILE%、截断 200 字）、kind → 标题/建议/折叠详情/可复制文本（B 渲染层），并守卫两边 kind 集合不漂移、广播与失败查询真的带 reason（C 接线）
        │   ├── sweep-fixes-b19.test.js  # 批 19 基础组件与前端工具的回归（表驱动 + 真跑源码）：①写请求重发守卫的默认值必须只放…
        │   ├── sweep-fixes.test.js  # 模式扫描批的行为回归（表驱动，一个文件覆盖一批同款修法）：①日期拼接收口 —— 后端 4 处…
        │   ├── fast-startup.test.js  # 「性能 → 快速启动」开关的两处同时生效
        │   ├── lifecycle-migration.test.js  # §5-17 生命周期批的结构判据
        │   └── perf-gc-all-renderers.test.js  # 「回收全部」要覆盖所有存活 renderer（#42）
        ├── seat/
        │   ├── arrange-datasource.test.js  # 智能排表「选择数据源」：只排当前表已有的人 / 从名册取人两种语义，切换数据源时清掉上一次的…
        │   ├── arrange-desk-mixed.test.js  # 智能排表按「桌号表」工作：混合桌（两列之间是走廊）下同桌判定不能再用列号奇偶，判据换成按桌号…
        │   ├── arrange-grid-boundary.test.js  # 智能排表弹窗的「网格 ↔ dense」边界：库里 seats 是网格（走廊是真实列），算法按…
        │   ├── dashboard-summary.test.js  # 首屏 dashboard 摘要化（v6 · 2-1）：不再下发全量 scores/fees、students 只剩 id+姓名、summary 四个口径与旧 computed 逐项一致、1000 条加分下整包 <30KB
        │   ├── dynamic-table-paging.test.js  # 动态表分页（P3-10）：不传 limit 时整表返回行为不变；limit/offset 按 position 切片并回 total；非法参数 400
        │   ├── seat-ai-align.test.js  # 座位网格与「对外文案 / 快照 / AI 输出」对齐：走廊是 seats 里的真实列，一张 …
        │   ├── seat-aisle-col.test.js  # 整列走廊（列头右键「左/右插入」「删除这条走廊」）：插入不动左右两列、删除逐格还原、cols…
        │   ├── seat-aisle-row.test.js  # 整行走廊（行标签右键「上方/下方插入」「删除这条走廊」）的几何语义：插入 / 删除后行数、t…
        │   ├── seat-cell-write.test.js  # 座位单格写入（PATCH /cell、PATCH /master/cell）：收敛到 ser…
        │   ├── seat-daily-aggregate.test.js  # 座位账本/指数单遍结算（v6 · 1-9）：与改造前两份遍历逐学生等价、两个 to 上限互不串口径、SeatView 只剩一处 /seats/daily
        │   ├── seat-desk-pattern.test.js  # 混合桌：不另存桌型序列，桌型从「走廊在哪」派生 —— 拆桌 = 两列之间插一条走廊，合并 =…
        │   ├── seat-draft-reset.test.js  # 排表草稿的模块级单例跟着账号走（X2-07）：换号既要清值又要作废在途响应，否则 B 打开智…
        │   ├── seat-fair-conservation.test.js  # 位置公平（applyFair）的人数守恒：按目标块位置数遍历落盘时不能多塞或漏人
        │   ├── seat-geometry.test.js  # 座位网格几何的回归锚点：把改造前的旧公式原样冻结在测试里当参考实现，而不是拿新实现跟自己对
        │   ├── seat-hole-paint.test.js  # 「设置空位」画笔：纯函数规则（toggleHole / usableSeatCount / …
        │   ├── seat-types.test.js  # 格子类型矩阵（types）的存取契约：必须穿过 schema、slotStore 白名单、视…
        │   ├── seat-undo-geometry.test.js  # 撤销的几何契约（P0-3 / P0-2）：几何只从快照 types 形状推，前端四元组降级为…
        │   ├── seat-undo-rows.test.js  # 撤销「插入/删除行走廊」时行数必须与 types 一起回写：grid_snapshot 原先…
        │   ├── seat-weight-align.test.js  # 权重表跟随座位表几何：权重矩阵独立存储，划成走廊或挖洞后旧数字仍在，取消走廊时必须重新对齐
        │   ├── week-dates.test.js  # 「星期列 → 具体日期」换算：按星期名取而不按列下标取（表头可拖拽），月和日不补零，非法日期…
        │   ├── custom-scrollbar-reflow.test.js  # 滚动条测量不许制造强制同步布局
        │   ├── dynamic-table-resize-quiet.test.js  # 容器尺寸变化时行高测量必须走「安静窗口」
        │   ├── seat-ai-hole-image.test.js  # AI 座位图必须把「空位」画出来（4-8 / #80）
        │   ├── seat-history-cache-invalidate.test.js  # 快照变更后座位账本/指数缓存必须作废（4-7 / #26）
        │   ├── seat-name-preview.test.js  # AI 写座位表时「认不出的人」必须被说出来
        │   ├── seat-name-provisional.test.js  # 座位格里的姓名要变成「一个人」（P1-5）
        │   ├── seat-same-cell-order.test.js  # 同格快速编辑乱序落库（3-10 / #23）
        │   ├── seat-snapshot-validation.test.js  # 座位快照写接口必须与座位写入口同口径（4-10）
        │   ├── seat-move-occupied.test.js  # 已入座学生候选标位置 + 选中即移动 + 无匹配可新增临时学生
        │   ├── table-drag-select-guard.test.js  # 动态表格的三处交互陷阱（v7 §5-6）
        │   └── seat-move-occupied.test.js  # 候选选中已入座学生：原位清空 + 新位落人
        ├── security/
        │   ├── pathGuard.test.js  # 路径防护：绝对路径校验、系统保护目录/符号链接/junction 拦截、可执行扩展名拒绝、建…
        │   ├── secure-bridge.test.js  # 安全通道握手报文桥（v6 · 2-19）：只转发公钥、非法公钥不发请求、后端非 2xx/缺字段必须报错；授权与 get-master-key 一致
        │   ├── secure-response-serialize.test.js  # 响应只序列化一次（v6 · 1-2）：信封与 JSON.stringify({ d }) 逐字节一致、不再过 res.json；密文可被同一会话密钥解回原对象
        │   ├── secure-retry.test.js  # 安全信道 401 重试的分支判定（N1-02）：凭据降级 / auth-required /…
        │   ├── secure-session-gen.test.js  # 会话过期重置不得推进「代次」：过期走 resetSession、登出才 clearSession（真跑两个重置函数 + 接线 + 变异反证）
        │   ├── secure-strict-no-plaintext.test.js  # 严格模式：安全通道建不起来就拦下请求，凭据/请求体/流式三处都不降级明文（真跑错误构造 + 接线 + 变异反证）
        │   ├── export-password-rule.test.js  # 导出密码规则前后端同源：≥12 位 + 字母/数字/特殊符号，旧 8 位短口令通道已取消（同一组样例喂两侧）
        │   ├── key-pair-prewarm.test.js  # 握手临时密钥对「预生成 + 用后补齐」回归
        │   ├── owned-electron-child.test.js  # 性能探针退出时必须关掉自己启动的 Electron
        │   ├── secure-write-proof.test.js  # 安全信道写请求强制一次性凭据（1-10 / #2）
        │   └── security-level-hash-sync.test.js  # 切换安全等级同步权威凭证（1-12 / #5a）
        ├── storage/
        │   ├── blob-error.test.js  # 二进制下载失败体归一（A4-01）：responseType:'blob' 时 4xx 的 …
        │   ├── bundle-restore.test.js  # 账号包落盘的四种坏情况：包里缺某目录 / 坏包 / 缺库文件时都不许把本机目录清空；替换与…
        │   ├── files-container.test.js  # 照片/收据原件导出加密容器（X-07 B）
        │   ├── unzip-actual-total.test.js  # 解压实际流出字节的跨条目总量闸（D-033）：声明体积可伪造，跨条目累计拦合计写爆磁盘
        │   ├── data-export-zip.test.js  # 数据导出 /api/data/zip 的流式打包（v6 · P2-01）：①收据按磁盘路径流…
        │   ├── dbConnCache.test.js  # 数据库连接 LRU：驱逐跳过在用连接、全部在用时的软超限/硬顶
        │   ├── data-export-tables.test.js  # /api/data/tables 只计数不物化（v6 · 1-3）：计数正确、GET 期间无 SELECT * FROM students、派生表走 build 兜底
        │   ├── refresh-virtual.test.js  # 虚拟相册刷新：按索引更新、补 EXIF/缩略图、源文件缺失保留行、幂等（9 项）
        │   ├── storage-size-probe.test.js  # 目录 / 日志体积探针（v6 · 0-5）：嵌套目录按文件累加、缺失目录标 missing、data/userData 两处日志分别统计、自证脚本能跑通
        │   ├── zip64.test.js  # 备份包 >4GB 的 ZIP64 写出结构：条目 extra / 24 字节描述符 / EOCD64 + locator + 哨兵；写侧与读侧闸值同源
        │   ├── zip-bundle.test.js  # 备份包两块地基（A1-03 / N3-03）：sanitizeEntryName 拦 Zip…
        │   ├── disk-usage.test.js  # 性能面板「空间管理」的磁盘归账
        │   ├── text-head.test.js  # AI 附件只读头部（不为截断整份读入）
        │   ├── zip-peek.test.js  # 「这个备份包要不要口令」的判断必须与真包一致：误判「不用口令」会让用户卡在解不出钥匙，误判「…
        │   ├── refresh-virtual-dir-isolation.test.js  # 虚拟相册刷新测试的目录隔离
        │   ├── scan-task-key.test.js  # 扫描任务键含班级 slug（2-9 / #6）
        │   ├── trash-slug-bucket.test.js  # 全局回收站归档跨班碰撞（2-8 / #7）
        │   ├── unzip-path-conflict.test.js  # 离线恢复 ZIP 路径冲突不崩进程（2-7 / #35）
        │   ├── unzip-safe-test-isolation.test.js  # smoke 测试不许删别人在系统 temp 的文件
        │   └── upload-signature-ftyp.test.js  # 带前置盒的 MP4 不该被判「内容不是有效 mp4」
        ├── student/
        │   ├── group-dimension-delete.test.js  # 分组维度删除的撤销（Q2-08）：维度 + 该维度全部小组 + 全部成员 + 剩余维度重排合…
        │   ├── note-curve.test.js  # 荧光笔笔锋：按点分组描边后线宽确有变化（旧实现整条路径只描一次，宽度被末端值压平 → 此断言…
        │   ├── student-cascade-delete.test.js  # 删除学生的级联撤销（Q2-03）：七处（学生 / 请假 / 加减分 / 小组 / 班干部 /…
        │   ├── student-delete-guard.test.js  # 删学生不许留孤儿（N2-05）：通用删除入口先算关联，有就拒并列出明细，让调用方走「一并删除…
        │   ├── group-manage.test.js  # 分组管理的读写路径（档 C · M12-B1）
        │   ├── group-rename-batch.test.js  # 组名批量改名端点：整批一事务、任一 id 缺失整体回滚（P3-12）
        │   ├── score-paging.test.js  # 成绩列表分页与统计页签全量
        │   ├── score-provisional.test.js  # 加分记录里的名册外姓名
        │   ├── score-import-idempotency.test.js  # 成绩导入幂等（F07-04）：同表重导不新建、force 出口、批次同事务
        │   ├── semester-crud.test.js  # 学期 CRUD 与「当前学期」镜像（档 C · M12-B4）
        │   ├── activities-import-undo-key.test.js  # 切标签撤销记错历史栈（3-9 / #49）
        │   ├── cadre-member-authority.test.js  # cadre_members 的权威字段守门
        │   ├── cadre-import-duplicate-pick.test.js  # 班干部导入同名选人：一行多名的 key（行:slot）、按选中 id 落库、新同学建临时、非法 id 400
        │   ├── cadre-member-provisional.test.js  # 班干部成员自己认人（P1-3）
        │   ├── cadre-tree-member-remove.test.js  # 递归组件的事件转发必须带全参数（#58）
        │   ├── class-scope.test.js  # 「切班不重启」接线判据
        │   ├── e2e-seat-score-undo.test.js  # 端到端流水线：排座→加分→改格→撤销→重做，验跨模块状态一致
        │   ├── group-dim-naming-guard.test.js  # 维度详情加载失败自动命名改错旧维度（3-8 / #51）
        │   ├── group-member-provisional.test.js  # 小组成员的每个写入口都要给姓名建档
        │   ├── group-import-duplicate-pick.test.js  # 分组导入同名选人：按行 studentIds 落 id、新同学建临时、非法 id 400、不传维持旧行为
        │   ├── group-member-student-id.test.js  # P2-1：小组成员指针化（member_name → student_id）
        │   ├── group-rename-undo-ref.test.js  # 撤销「分组页改名」必须按 ID 恢复引用（v7 §5-4 / #57）
        │   ├── multi-class.test.js  # 「一个账号多个班级」接线判据
        │   ├── schedule-cells-validation.test.js  # 课表接口拒绝畸形 cells（4-1 / #60）
        │   ├── schedule-import-save.test.js  # 课表 Excel 导入必须调到真的保存方法（v7 §5-7 / #25）
        │   ├── score-aggregate-identity.test.js  # 成绩统计按身份聚合，不按姓名（v7 §5-4 / #20）
        │   ├── student-list-paging.test.js  # 学生名单首屏分页（V9 · 5-5）：limit/offset、全量补齐、hasMore 变异反证
        │   ├── leave-paging.test.js  # 请假记录游标分页（首屏 50 + scroll-end）、今日 scoped 独立源、统计/时间轴整表快照；纯函数真跑 + 变异反证
        │   ├── fee-stats-backend.test.js  # 班费三张统计卡走后端 SQL 聚合，不再对分页后的已加载行 reduce
        │   ├── student-formal-filter.test.js  # 学生管理只列正式学生（?formal=1）
        │   ├── student-lookup.test.js  # 学生「认人」的单源实现（services/studentLookup.js）
        │   ├── provisional-import-dedup.test.js  # V10-K04-03：导入选人 new 的同名临时学生唯一冲突兜底 + 变异反证
        │   ├── student-provisional-visibility.test.js  # 临时学生在「点名器 / AI 找人 / AI 聚合」里可见
        │   ├── student-ref-frontend-wiring.test.js  # 前端「成员提交口径」（P1-4）
        │   ├── candidate-popup-position.test.js  # 五处共用浮层：定位不受回弹缩放影响（offsetWidth + 中心反推）、flip/clamp 越界、打开等动画/关闭即收起、五处接线 + 变异反证（真跑纯函数）
        │   ├── student-ref-write-paths.test.js  # 「写入路径有没有认人」的验收判据
        │   ├── student-relations-namesake.test.js  # 删学生不误删同名学生的关联（1-7 / #9）
        │   ├── todo-center.test.js  # 标题栏「N 项待处理」胶囊的接线判据
        │   ├── update-notify.test.js  # 发现新版本：提示条按版本只弹一次、待办常驻可忽略，真跑去重/忽略逻辑
        │   ├── todo-realtime.test.js  # 写成功后标题栏待办要立刻重拉，不能等 10 分钟
        │   └── sync-student-names.test.js  # 名册外姓名同步：extractNamesFromRows 返回 Set 时 syncStudentNames 也能消费
        └── ui/
            ├── app-select-esc.test.js  # Esc 让位协议（A5-05）：弹层在下拉展开时消费 Esc（defaultPrevente…
            ├── context-menu-exclusive.test.js  # 右键菜单互斥：座位页行标签与列头是两个组件实例，只能靠模块级登记表让新菜单把旧菜单关掉
            ├── context-menu-transition.test.js  # 右键菜单过渡：先用 visibility: hidden 量尺寸再显示（避免贴边溢出），过渡…
            ├── dialog-stack.test.js  # 弹窗层级栈（V5-003）：openStack 原先写在 里、每个实例一份，抽成模块级后一次…
            ├── frontend.test.js  # 前端纯函数：图表命中（分带/行/饼扇区/图例）、AI 图表数据解析（类型白名单、项数上限、饼…
            ├── settings-view-ctx-binding.test.js  # 设置页模板绑定必须来自解构出的名字
            ├── viewer-pan.test.js  # 查看器放大后拖动平移
            ├── frontend-static-wiring.test.js  # 前端静态接线守卫聚合（导入提示/弹窗动画/splash 撞名/视频兜底）
            ├── undo-batch-fold.test.js  # 更改审查按提交批次固定分组：部分撤销不裂开、全撤销才标记、跨表聚合、重做按 origin + 变异反证
            ├── undo-member-style.test.js  # 批次展开的明细行按正式行排版：text-sm、缩进+竖线、按钮 12px + 变异反证
            ├── undo-keepalive-refresh.test.js  # 设置页 KeepAlive 切回时静默重拉撤销列表（外部写即时可见）+ 保滚动位置 + 变异反证
            ├── undo-lazy-wiring.test.js  # 撤销列表分页懒加载 + 虚拟滚动接线：scroll-end armed 去重、窗口切片、垫片、ResizeObserver + 变异反证
            ├── undo-virtual.test.js  # 虚拟滚动窗口纯函数真跑：行高前缀和、二分查找、窗口切片、垫片、小列表不启用 + 变异反证
            ├── seat-switch-no-hscroll.test.js  # 临时/模板切换横滚闪一下：只收 base 主题网格表横滚皮肤（含变异反证）
            ├── layout-shift-hint.test.js  # 表格冻结期间必须有「正在调整表格布局」状态提示
            ├── layout-shift-resize.test.js  # 拖窗口改大小必须复用同一套表格冻结窗口
            ├── lazy-dialog-first-open.test.js  # v-if 懒挂载弹窗的「首次打开」必须初始化（v7 §5-3）
            ├── record-dialog-load-error.test.js  # 值日/座位历史弹窗学期加载失败：真跑 SFC 的 loadSemesters，失败不清空/不误报「暂无」（V10-F02-04）
            ├── row-focus-cancel-registry.test.js  # 反复跨页定位不能攒住旧闭包与 DOM（v7 §5-9 / #28）
            ├── select-bidi.test.js  # 下拉当前值「天 30」倒装的回归钉子
            ├── sidebar-collapse-freeze.test.js  # 折叠侧栏时表格内部不许逐帧重排
            ├── theme-persist-after-ready.test.js  # 主题备料失败不能留下「持久态分叉」
            ├── theme-token-closure.test.js  # 主题令牌闭环：导出弹窗 focus 不钉近白、glass2 夜间阴影令牌、glass 危险菜单走 ink（V12-02/33/34）
            ├── history-week-refresh.test.js  # 周记录删除后跨页刷新：弹窗 emit+广播、数据页 onDataChanged 重拉历史（V12-45/46）
            ├── load-failure-visible.test.js  # 加载失败必须可见：相册日期、课表历史、今日记录、导出补拉、名册、撤销列表（V12-21/22/24/25/28/30）
            ├── save-failure-rollback.test.js  # 保存失败回滚与孤儿撤销：课表导入、座位权重编辑/交换/算法（V12-23/26/27）
            ├── undo-spec-wiring.test.js  # 写路径同事务登记撤销：倒计时改删、收费增删、请假两处新增（V12-19）
            ├── dead-code-boundary.test.js  # 死代码与边界：拖拽残留、reset 死三元、switchOnly 回车、swap-flip 兜底、单星号、未知保留期（V12-13/14/15/16/17/18）
            ├── sensitive-cleanup.test.js  # 敏感出口清理与混合隐私态恢复：抄写取消/setpass 失败清口令、账号级 privacy 一刀切拦截（V12-20/29）
            ├── setup-preview-guard.test.js  # 浏览器 dev 预览无 preload 时 Setup onMounted 不抛、跳过 IPC 且后续加载照常（V12-31）
            ├── seat-refresh-failure.test.js  # 座位页五条刷新失败不弹「已刷新」（V12-03）
            ├── virtual-rows.test.js  # 已处理列表的行虚拟滚动纯计算
            ├── widget-layout.test.js  # 工具箱「图标 + 面板」联合限位：四向预留区几何同源、贴边选向、放不下挪位
            └── table-filter-search.test.js  # 表头筛选「搜索即筛选」：关键字按列存 Map、与勾选集叠加、关面板不清空
```
<!-- doc-tree:end -->

本层的可信范围与局限，见 [testing/README.md](./README.md) 的「各层的可信范围与局限」。

---

## 综合概述

- **定位**：单元测试层（`testjs/units/`），542 个 `node:test`（Node 内置测试框架）文件，覆盖纯函数与内存库上的数据层逻辑。
- **公共逻辑**：零第三方依赖（`node:test`（Node 内置测试框架）+ `node:assert`（Node 内置校验库）），不启动后端与前端；失败退出码非 0，可直接接 CI。运行：`npm run test:units`（支持 `--only=`（只跑指定文件）/ `--skip=`（跳过指定文件）/ `--bail`（首个失败即停）/ `--list`（只列用例不执行））。
- **公共夹具**：后端路由测试统一用 `testjs/units/_db-express-fixture.cjs`，不要各自再抄「env 兜底 → 内存库 → 换 `db.js` 的 Proxy → `express.listen(0)`」。它提供 `createBackendDb({ label, dataDir, extraDbExports })`、`fx.reset()`（每个用例换干净库，`db.js` 的导出是转发到当前库的 Proxy，模块顶层 require 的引用才不会失效）、`fx.mount(path, routerOrRel)`（可多次挂不同前缀，也接受 `createDynamicTableRouter(...)` 这类实例）、`fx.call(method, path, body)`（返回 `{ status, text, json }`，`path` 可写相对挂载点或 `/api/...` 绝对路径）。`getFields` 默认按 `table_meta` 真查；`renumber` 这类闭包导出用 `extraDbExports` 覆盖。要测「多步写中途失败」时给 `createBackendDb` 加 `faults: true`，再用 `fx.inject({ failAt: N })`（第 N 次 `run()` 抛错）或 `fx.inject({ failMatch: /表名/i, failAtMatch: N })`（按 SQL 锁定注入点，业务新增一次写也不会把故障落错步骤）；`reset()` 会清掉注入。`test-assets.test.js` 有一条守卫：旧样板文件数必须为 0（历史 21 个已全部迁到夹具），新写的测试自己再抄一份 `require.cache[dbPath].exports` 就会红。
- **局限**：不覆盖 UI、进程间链路与真实数据目录；部分数据层用例会用「内存库 + 真 Express router」跑 HTTP（如座位单格写入、分组维度删除、相册合并）。分层说明见 [testing/README.md](./README.md) 的「各层的可信范围与局限」。

---

## 详细说明

| 文件 | 覆盖点 | 前置 / 写法 |
| --- | --- | --- |
| [`backend.test.js`](../../../testjs/units/backend/backend.test.js) | 后端数据层与纯逻辑：建表最终形态（四张合并表、旧逻辑名退化为只读视图、播种行数）、`domain_history` payload → 三域历史视图的 JSON 映射、二次 `initSchema` 幂等、`slotStore` 逻辑名/可写列映射、`sanitize` 系列、恢复密钥归一化/哈希/常数时间比较、请假时间窗与 SQL 时间戳、`dutyMode` 解包（items 空值必须回数组） | 需 `student-backend` 依赖，用 `createRequire(path.join(ROOT,'student-backend/package.json'))` 解析 |
| [`backend-multiwrite.test.js`](../../../testjs/units/backend/backend-multiwrite.test.js) | **多步写的一致性保障**：逐日/逐条的批量写若没有事务，中途失败会留下半截状态（补存留下部分快照、排序只改了一半、「确保默认维度存在」这个隐藏写凭空留下一个维度）。手法：把 `student-backend/db.js` 的 `db` 导出换成「代理到真内存库 + 第 K 次写抛错」的代理，再在**同进程**起 Express 挂真实 router、用 `fetch` 打真实 HTTP —— 路由、slotStore、SQLite、事务全是真的，只有「写」这一下是注入的故障（隔离后端是独立子进程，注入不进，这层只能在同进程做） | 需 `student-backend` 依赖；`require.cache` 换掉 `db.js` 的 `db` 导出（**必须早于 require 路由/slotStore**，它们解构捕获 `db`）；4 条用例 |
| [`backend-boundary.test.js`](../../../testjs/units/backend/backend-boundary.test.js) | **写入边界与实际结构脱节**：①`PATCH /cell` 是唯一不经过 `normalizeSeats` 的座位写入口 —— 只校全局上限 50×30 时，单格提交能把 seats 撑出当前布局之外的多余行（前端按 rows/cols 渲染，多出来的行永远看不见，下一次整块 PUT 又会被 `slice(0, rows)` 静默丢掉）；②改名级联的**六处联写匹配口径不一致**（值日/座位/四张 SQL 表有的 trim 比、有的严格比）→ 同一个带空格的旧名只在一部分表被改，同一学生在不同表里名字对不上。手法同 `backend-multiwrite`（`require.cache` 换 `db.js` 的 `db` + `getFields`，同进程真 HTTP）；删除学生路径（`studentRelations`）的口径一并覆盖 | 需 `student-backend` 依赖；`require.cache` 换 `db.js` 的 `db` **与 `getFields`**（后者不走 `db` 导出、直接读 dbManager 的 ALS 上下文，不换会报「未绑定数据库连接」）；10 条用例 |
| [`backend-consistency.test.js`](../../../testjs/units/backend/backend-consistency.test.js) | **跨库写补偿与信号透传**：①`PUT /username` 的用户名存在两处（`index.db` 的 registry + 业务库 `users`），两个 SQLite 文件事务无法跨库 → 业务库写失败时必须**补偿**（把 registry 改回旧名，且回滚前确认 registry 当前仍是本次写入的新名，否则会覆盖并发改名）；②`album` 的 `DELETE /:id` 两条 DELETE 各自提交 → 中途失败留下「照片索引已删、相册还在」的半截状态；③改名跳过级联时后端已回 `skipped='duplicate-name'`，前端必须消费并提示 | 需 `student-backend` 依赖；`require.cache` 换 `db.js` 的 `db`（第 K 次写抛错）+ `getFields`；11 条用例 |
| [`backend-limits.test.js`](../../../testjs/units/backend/backend-limits.test.js) | **无界资源与入口收敛**：①`ffmpeg` 下载递归跟随重定向**无次数上限** → 重定向环会无限递归爆栈；②`sessions` 的 sid 名单**无 TTL / 无容量上限** → `.sessions.json` 单调增长，登出只删一个 sid；③恢复词哈希**没有版本标识** → 将来换算法时无法区分新旧哈希（台账说的「确认门熵不足」在代码里并不存在）；④`undo` 路由的 `:id` 未按项目既有口径收敛整数 | 需 `student-backend` 依赖；`require.cache` 换 `db.js` 的 `db` 导出（**必须早于 require 路由/slotStore**，它们解构捕获 `db`） |
| [`backend-sideeffect.test.js`](../../../testjs/units/backend/backend-sideeffect.test.js) | **校验阶段的副作用与文件+索引非原子**：①`assertDutyRefs` 在**校验阶段**就写库（建临时学生），而 `resolveNames` 自带事务 → 提前提交，后续 `setDoc` 失败救不回来 → 名册凭空多一个学生、值日表却没存（孤儿）；②`photo_trash` 的 undo 先搬文件再插索引，两步非原子 → 中间态「文件在、索引不在」，用户看不到照片但文件已归位 | 需 `student-backend` 依赖；`require.cache` 换 `db.js` 的 `db` 导出 + `getFields`，同进程起 Express 打真实 HTTP |
| [`diff-schema.test.js`](../../../testjs/units/backend/diff-schema.test.js) | **converge 对账的判定语义**（预读 Map 改造的守卫）：用 `node:sqlite` 真跑 `diffSchema`——缺表进 blocked、缺列可加进 missing/不可加进 blocked、缺索引/缺视图进 missing、extra 只提示不改。关键是**同名对象类型冲突**（索引名冒充视图、视图名冒充索引）区分三种判定：把 `hasView` 从 `meta.get(name)==='view'` 放宽成 `meta.has(name)` 时第 2 条用例变红，已做变异反证。此前文档误指向 `lifecycle-migration.test.js`（实际只覆盖 disposables），已更正 | 真跑 `node:sqlite`，5 条用例 |
| [`migration-engine.test.js`](../../../testjs/units/backend/migration-engine.test.js) | **迁移引擎在真库上的行为**（v1 空基线接线后补）：①一次运行写账本 + 把 `user_version` 推到 1，二次运行 `skipped` 且不改写 `applied_at`/`checksum`；②库版本高于程序 → 抛错并提示升级/恢复；③账本 checksum 被篡改 → 抛错并说明原因；④结构声明只给列名（无定义）→ 抛错并说明原因；⑤`STEPS` 必须含 v1 基线且版本号是整数 —— 这几条是「启动被拒」的前置契约，改回 `STEPS = []` 就会红 | 需 `student-backend` 依赖；内存库夹具 `createBackendDb`，每个用例先 `DROP TABLE schema_migrations` + `user_version = 0` 回到未升级态；5 条用例 |
| [`restore-sidecar-order.test.js`](../../../testjs/units/backend/restore-sidecar-order.test.js) | **恢复换库后旧 `-wal` / `-shm` 必须紧跟 `rename` 清掉**：清侧车循环原来在 `try/finally` 之外，中间隔着 `cleanPending` / `pruneDbBackups` / `cleanTmp` → 强杀落进「新库已 `rename`、旧 WAL 还在」的窗口，下次启动 SQLite 把旧日志重放到新库（加密库报 `file is not a database`；明文库**静默回到恢复前的数据**，`integrity_check` 仍报 ok）。判据真跑：在 `rename` 的瞬间制造一份旧 WAL 残留，断言 `pruneDbBackups` 介入时侧车已被清掉；反证：把循环挪回 `finally` 之后，`prune` 时 WAL 必在 | 需 `student-backend` 依赖；临时 `DATA_DIR` + 运行时改写 `dbManager.backup.js` 源码做变异反证；2 条用例 |
| [`ai-limits.test.js`](../../../testjs/units/ai/ai-limits.test.js) | **AI 链路的边界校验与预算闸门**：①上游 tool_call 的空 id / 空 name / 重复 id 必须收口（空 `tool_call_id` 会让上游 400），且工具名分片下发与整名重复下发都要拼对；②快照标识必须唯一（同毫秒创建不互相覆盖）且列表按真实时间排序；③「会话不存在」与「没有会话」两种语义必须区分 —— 前者明确报错、前端自愈，不能静默回退；④`web_search` 要接客户端取消信号（用户中断后不必等满 30s）；⑤统一预算闸门：子助手的 `usage` 必须记进共享账本（原先被直接丢弃）、超限即拦 | 需 `student-backend` 依赖；桩掉 `fetch` 跑真实 `consumeStream`，桩掉 `fs.readdirSync` 跑真实 `snapshotFiles`，桩掉 `consumeStream` 跑真实 `runOneSubagent`；21 条用例 |
| [`ai-read-tables-known.test.js`](../../../testjs/units/ai/ai-read-tables-known.test.js) | AI 表名单是 `tableRegistry` 之外的第二份手抄清单（`ai.constants.js` 全文件零 require）——表改名/删除后模型会照广告去查不存在的表。判据：三个名单每个键都必须 `isKnownName()`，每个可读表在空库上真 `SELECT` 一次（视图也要能查），可写表必须也在可读名单里 | 真库夹具；3 条用例 + 塞假表名的变异反证 |
| [`api-proxy.test.js`](../../../testjs/units/backend/api-proxy.test.js) | B1 的 `/api` 同源代理（v6 · 2-15）：只代 `/api` 与 `/api/*`，静态路径返回 null；目标 URL 保留 path/query；方法、请求体流、响应流原样透传；Host/Content-Length 等帧级头被清理；后端不可达回 503 | 纯逻辑 + 注入假 fetch；5 条用例 |
| [`backend-origin.test.js`](../../../testjs/units/backend/backend-origin.test.js) | B1 地址口径（v6 · 2-15）：`apiBaseUrl()` 永远相对路径、`mediaBaseUrl()` 打包补后端绝对地址；httpClient/apiUrl/secureChannel 共用一份；`app://` 协议必须代理 `/api`，主窗口/引导/挂件保持 `app://local` 不换源 | 前端 ESM 动态 `import()` + 源码接线判据；4 条用例 |
| [`frontend.test.js`](../../../testjs/units/ui/frontend.test.js) | 前端纯函数：图表命中（分带/行/饼扇区/图例）、AI 图表数据解析（类型白名单、项数上限、饼图 Top N + 其他）、热力配色、`collectPdfText` 边界（循环引用/超深递归/空输入）、表格关键字过滤与「无结果」判定 | 前端是 ESM，用 `pathToFileURL` + 动态 `import()` |
| [`sweep-fixes-b19.test.js`](../../../testjs/units/runtime/sweep-fixes-b19.test.js) | **批 19 基础组件与前端工具的回归**（表驱动 + 真跑源码）：①写请求重发守卫的默认值必须只放行 GET/HEAD（子窗口没传守卫时，写请求在后端重连期间不能重发，否则重复落库）；②字体必须走 `new URL(..., import.meta.url)`（`public/` 下的资源 Vite 不加 content hash → 换字体后仍命中旧缓存）；③明文模式不把登录 JWT 拼进图片 URL（改靠 httpOnly Cookie 同源带凭据）；④`serialSaver` 的静默期要合并连续输入，且 `dirty` 必须在等待**之后**清（反了会多存一轮）；⑤`tableSearch` 的小写缓存必须按原值失效（只看关键字命中会让改过的值搜不到）；⑥`IconGlyph` 的 84 项 `MAP` 不能在 `<script setup>` 里（每实例重建）；⑦`AppSelect` 键盘打开要先初始化 `hoverIdx`（否则二次 Enter 变成 `commit(-1)`）；⑧`rowHeights` 只删失效键、不清空（清空会让滚动位置跳变）；⑨请假编辑模式 `student_id` 为空时不发起保存；⑩`undo_history` 与 `album_photos` 的覆盖索引要真建出来 | 静态形态用 `STATIC_CASES` 表驱动（`forbid` 去注释后匹配、`mustHave` 看全文、`mustNotBeInSetup` 只切 `<script setup>` 块、`minCount` 防「只改一处」）；行为侧用 `new Function` 抽出 `defaultWriteRetryGuard` 的真实函数体、用 `import()` 真跑 `tableSearch` / `serialSaver`；18 条用例 |
| [`backend-date.test.js`](../../../testjs/units/backend/backend-date.test.js) | **后端日期工具（`student-backend/utils/date.js`）的回归**。这些函数此前在 `routes/duty.js`、`routes/seats.js` 各有一份逐字重复的私有副本，`ai.dataRoutes.js` 还有第三份 `mondayOf`——三份拷贝、零测试。本文件锁三件事：①本地时区口径（`toISOString` 是 UTC，东八区 00:00–08:00 会得到「昨天」）；②`mondayOf` 的周一归属（周日归**上一周**），且传 `Date` 时**不得就地改写**调用方对象（`snapshotBeforeWrite` 后面还要用同一个 `Date` 取快照日期）；③静态守卫——路由层不许再复制一份日期函数，草稿 `savedAt` 必须是 ISO 8601 UTC（带 Z），不许退回本地无后缀串（2026-12-11 统一时间戳口径，展示层 `new Date()` 转本地） |
| [`leave-state.test.js`](../../../testjs/units/duty/leave-state.test.js) | **「今天在不在校」的唯一口径**（`utils/leaveState.js`）。回归首页右上角「请假 N」和下面「今日请假」卡片对不上的问题：数字数的是「所有 状态=请假中」（不看日期），卡片筛的是「开始时间=今天」，跨天假只进数字不进卡片。归一后为「状态=请假中 且 开始时间 ≤ 今天 ≤ 结束时间（首尾都算）」，并覆盖提前登记（不算）、过期未销假（不算）、`Date`/带时间串入参、脏数据。末尾静态守卫：首页与桌面挂件都不许再自己写 `状态 === '请假中'` |
| [`widget-capture.test.js`](../../../testjs/units/desktop/widget-capture.test.js) | **浮窗截屏必须「自己先藏好」**。工具箱浮窗是 `transparent: true`，Windows 上 `setOpacity` 对透明窗口不生效——主进程 `hideWidget`（`setOpacity(0)` + 等 150ms）等于没做，便签窗口那张「加载中」卡片就这样被拍进了自己的注释背景。判据锁调用形态（画面没法在单测里验）：所有浮窗截屏调用方都必须 `from './captureHide.js'` 引入并用 `hideForCapture/restoreAfterCapture`，且传 `hideWidget:false`，不许自己再写一份 `documentElement.style.visibility` |
| [`widget-drag-session.test.js`](../../../testjs/units/desktop/widget-drag-session.test.js) | **悬浮工具箱拖拽收尾回归**：微信截图开全屏置顶窗抢走鼠标后，浮窗收不到 `document.mouseup`，旧的单一收尾让 `draggingWidget` 永久卡 true、穿透判定冻结，表现为「点不开也移不动」（桌面组件有 pointercancel 兜底故免疫）。真跑 `widgetDragSession` 状态机验证收尾幂等、mouseup/pointercancel/blur/下一次按下四条自愈路、打断不误切菜单不误摆位；接线判据守两处拖拽的 begin/pointercancel 与 blur settle；含变异反证；9 条用例 |
| [`smart-group.test.js`](../../../testjs/units/ai/smart-group.test.js) | **智能分组算法（`SmartGroupDialog.pipeline.js`）的回归**：这套算法此前一条单测都没有，于是 `single` 模式在男女比例悬殊时会**静默丢学生**（4 男 4 女分 3 组少 1 人、10 男 1 女分 3 组少 2 人，界面上完全看不出来）。三条判据：①**守恒** —— 任意人数/组数组合下，分配后人数必须恰好等于名册人数；②**语义** —— `G ≥ 2` 时不能出现混性别组；③**均匀** —— 同一性别池内各组人数差 ≤ 1（跨池不能比：5 男 1 女分 3 组时男生组必然 5 人、女生组 1 人）。另含 `G = 1` 边界（男女混合物理上分不开 → 全部塞进唯一那组、满足率如实记 0 而不是谎报 100%）与 1~12 人 × 1~5 组笛卡尔积穷举 | 用 `{ value }` 形状模拟组件的 ref 上下文，经 `pathToFileURL + import()` 真跑源码；判据能区分「改了」与「没改」——把容量退回全局 `target`、把丢弃 `break` 加回去、删掉 `G < 2` 特判，三者都会让测试变红（见 `mutate-sweep-b19.cjs` 的同类做法）；13 条用例 |
| [`test-assets.test.js`](../../../testjs/units/meta/test-assets.test.js) | **测试资产自身的回归**（批 19 B13 5 条 + B14 8 条）：这些修的是**测试与工具自己**的毛病 —— ①设置探针的用例必须三元组（缺 `expected` 时断言恒真 = 空串边界假覆盖）；②临时库目录要删（`dataDir` 在仓库里，不删会进 `git status`）；③页面探针要轮询而非死等 5 秒（写完了立刻走，超时才兜底）；④`pathGuard` 的临时目录统一登记、`after` 一次清（原来 6 个用例只有一个清了）；⑤错误边界扫描要认跨行空 `catch`、且 `.catch(` 不计入分母；⑥嵌入 Python 的路径用正斜杠（反斜杠翻倍会让 `r''` 里出现两个）；⑦关服务要 `await closeServer`；⑧结束 dev server 要杀进程树；⑨Electron 子进程要有超时上限；⑩撤销用例的断言标签要与逻辑一致；⑪未捕获异常要记日志后退出；⑫`run-smoke` 要有单脚本超时与统一临时根目录 | 静态：`CASES` 表驱动 `includes` 判据（`forbid` 精确到断言调用形式，**不用裸标签** —— 修复注释里写着旧标签，会命中自己）；行为：①从源码里抽出 `EMPTY_CATCH_BLOCK` / `CATCH_KEYWORD` 正则真跑（单行版正则同样含这两个词，只判词是假绿），②解析 7 个文件头部注释里的 `node testjs/...` 路径并逐个 `existsSync`；14 条用例 |
| [`mutate-restore.test.js`](../../../testjs/units/meta/mutate-restore.test.js) | **变异脚本 SIGKILL 残留的磁盘兜底**（V9-I-63）：两个 `mutate-sweep` 原先只靠 `exit` / 信号钩子还原，SIGKILL 会把坏代码留在工作树。共享工具在变异前原子落盘快照，下次启动先恢复。本文件真跑「落盘 → 模拟残留 → 恢复 → 清标记」，并验损坏标记/异工具标记不碰工作树；5 条用例，含「摘掉写回」的变异反证 | 真文件系统 + 临时目录；`loadMutated` 变异反证 |
| [`sweep-fixes.test.js`](../../../testjs/units/runtime/sweep-fixes.test.js) | **模式扫描批的行为回归**（表驱动，一个文件覆盖一批同款修法）：①日期拼接收口 —— 后端 4 处 + 前端 4 处统一走 `localDateStr`，前后端同一 `Date` 必须得同一结果；②下载 Blob 后 `revokeObjectURL` 必须延迟（同步撤销 → 0 字节文件）；③附件/粘贴 `readFile` 必须包 try（两处都要有，只改一处 = 改坏）；④`normalizeExifDate` 必须往返校验月日（2/31 不再滚到 3/2）；⑤`IconGlyph` 旋转选择器必须写成 `.icon-loading:deep(svg)`；⑥`duration=0` 常驻通知不能被 `setTimeout(remove,0)` 误杀；⑦`VideoThumb` 的 `ok` 必须随 `src` 复位；⑧Setup 只能在「用户从未选过主题」时落默认；⑨倒计时时长为 0 必须给可见提示；⑩`executeProposal` 必须 `await` 完才把 `busy` 置 false（否则并发写同表）；⑪`albumScan` 的 ffmpeg 抓帧必须带超时（否则坏视频 → 槽位永不释放 → 扫描 worker 无响应）；⑫挂载链与补发凭据的 promise 必须接住失败 | 表驱动：`STATIC_CASES` 数组逐条断言（`forbid` 去注释后匹配、`mustHave` 看全文、`minCount` 防「只改一处」）；前端 ESM 用 `file:///` URL 动态 `import()`；22 条用例 |
| [`changelog.test.js`](../../../testjs/units/meta/changelog.test.js) | 更新历史解析：版本标题写法（v 前缀 / `·` 分隔 / 括号日期）、条目清理、HTML 注释里的示例条目忽略、CRLF、日期倒序，并校验仓库真实 `CHANGELOG.md` | 前端是 ESM，用 `pathToFileURL` + 动态 `import()`；真实文件按相对路径读取 |
| [`albumScan.test.js`](../../../testjs/units/album/albumScan.test.js) | 相册扫描的「索引被误删/清空」防护 | 纯函数 + 内存库 |
| [`etag-check.test.js`](../../../testjs/units/album/etag-check.test.js) | ETag 再验证探针的判据真跑（V11-J-03）：主流程异常单独计失败、段 A 两次耗时必须是合法数字且恰好两项、段 B 必须带 If-None-Match 并回 304；四条变异反证证明旧 `times[1] >= 0` 恒真写法放过的坏样本会被新判据抓住 | 纯函数 + 源码接线旁证；6 条用例 |
| [`api-paths.test.js`](../../../testjs/units/backend/api-paths.test.js) | 认证端点路径单一来源（前端 `apiPaths.js` 常量 ↔ 后端真实路由，防 `/api/auth/logout` 错串）+ 前端全部静态 API 路径 vs 后端真实挂载（v8 · 5-4 / G10）：从 `app.js` 现读挂载前缀 + 直挂路由 + auth router，断言 92 条前端静态路径都落在已知挂载下，抓幽灵端点。清单对账（真跑 404 需鉴权/数据/写库）；前缀匹配抓不到同 router 内拼写错 | 源码解析 + 集合对账；6 条用例 |
| [`rollcall-candidates.test.js`](../../../testjs/units/backend/rollcall-candidates.test.js) | 点名候选名单的后端单源：一次返回按 `rollcall_exclude_absent` / `rollcall_include_provisional` 与请假表过滤后的候选，口径与前端 `utils/leaveState.js` 逐项对照；设置读不到必须抛错（不许 `|| {}` 兜成全员点到请假的人）；含前后端口径对照 / 日期边界 / 前端接线 / 变异反证 | 依赖注入真跑（service 用 `opts.db`/`opts.readSettings`），不连真库 |
| [`uploads-slug-guard.test.js`](../../../testjs/units/backend/uploads-slug-guard.test.js) | 按班上传目录守卫：`checkUploadSlug` 比对 URL 班级号与媒体凭据 dbSlug，不符 401；去掉班级号比对后串班路径被放行的变异反证 | 纯函数 + 变异反证 |
| [`undo-file-pending.test.js`](../../../testjs/units/backend/undo-file-pending.test.js) | 文件补偿失败必须有持久待办（v11 · V9-I-30）：`flip` 把执行器的 `compensation` 落进 `undo_file_pending`；同记录同动作只排一条；扫描成功即出队且真的补回索引；文件不在原位不凭空补索引、计数到顶标 `dead` 仍计入提示；未知 `op` 留痕不静默跳过；`rearm` 后可显式重试 | 真跑 `flip` + 真 sqlite + 真文件系统（`originalFileExists` 走 fs，不 stub）+ 真 express |
| [`undo-photo-leftover.test.js`](../../../testjs/units/backend/undo-photo-leftover.test.js) | 照片撤销/重做的文件补偿失败必须抛 `fileLeftover()`（带 `leftover:true`）并透传成 `400`，不再只 `console.error`；测跨 async 两写失败、补偿成功不标、批量入口拒绝异步执行器 | 真跑执行器 + 路由透传 |
| [`client-cache.test.js`](../../../testjs/units/runtime/client-cache.test.js) | 用户作用域缓存：旧令牌必须失效、某个清理函数抛错不能拖垮登出、两个缓存模块确实登记了清理函数 | 纯函数 |
| [`note-curve.test.js`](../../../testjs/units/student/note-curve.test.js) | 荧光笔笔锋：按点分组描边后线宽确有变化（旧实现整条路径只描一次，宽度被末端值压平 → 此断言在旧实现上必挂） | 纯函数 |
| [`slug-scopes.test.js`](../../../testjs/units/runtime/slug-scopes.test.js) | 按库隔离状态底座行为契约：两库同号 id 互不覆盖、`totalSize()` 为各桶之和、`peek` 不建空桶、交错 `push` 后 `flush(A)` 只发 A 的条目（旧全局数组实现必挂）、达到 limit 自动发自己库、发送失败不残留、`clearAllForSlug` 只清该库 | 纯函数 |
| [`thumb-cache.test.js`](../../../testjs/units/album/thumb-cache.test.js) | 缩略图缓存三层：淘汰策略按真 blob 数（含「几千个 miss 标记不许误撤 blob」回归）、批量接口失败与「服务端确实没这张」语义分离（失败不写状态）、空闲 2 秒主动收缩集成 | 纯函数 + Vite SSR（集成） |
| [`refresh-virtual.test.js`](../../../testjs/units/storage/refresh-virtual.test.js) | 虚拟相册刷新：按索引更新、补 EXIF/缩略图、源文件缺失保留行、幂等（9 项） | 需先 `claimScanTask`（否则 `waitWhilePaused` 误判取消） |
| [`dbConnCache.test.js`](../../../testjs/units/storage/dbConnCache.test.js) | 数据库连接 LRU：驱逐跳过在用连接、全部在用时的软超限/硬顶 | 内存连接桩 |
| [`pathGuard.test.js`](../../../testjs/units/security/pathGuard.test.js) | 路径防护：绝对路径校验、系统保护目录/符号链接/junction 拦截、可执行扩展名拒绝、建议文件名压平 | 纯函数 |
| [`updateIntegrity.test.js`](../../../testjs/units/desktop/updateIntegrity.test.js) | 更新下载校验：https 强制、大小与 sha256 核对、缺 digest 时降级为仅大小；本地 mock 只放行回环 http | 纯函数 |
| [`updater-manual-install.test.js`](../../../testjs/units/desktop/updater-manual-install.test.js) | 更新链不再静默执行未签名安装包：源解析 / 安装动作两个纯函数，真跑 UPDATE_INSTALL handler 的打开与 mock 定位两条路径、复核失败分支 | 注入假 electron 加载真实模块 + 抽 handler body 执行 |
| [`about-update-dialog.test.js`](../../../testjs/units/meta/about-update-dialog.test.js) | 版本弹窗「定位安装包 / 去发布页下载」模板绑定与 script 定义对账，未签名提示与 opened 文案 | 源码判据 |
| [`mock-update-server.test.js`](../../../testjs/units/desktop/mock-update-server.test.js) | 本地 mock Release：真启动服务、真发 HTTP，核对 digest 与实际内容一致、预览包干扰项不被选中 | 临时端口 + 真 HTTP |
| [`seat-move-occupied.test.js`](../../../testjs/units/seat/seat-move-occupied.test.js) | 候选选中已入座学生：原位清空 + 新位落人；座号按整列判座位（首行走廊不丢号，V12-32） | 真跑 + 变异反证 |
| [`candidate-popup-position.test.js`](../../../testjs/units/student/candidate-popup-position.test.js) | 五处共用学生候选浮层：①回弹缩放期间宽度/位置恒定（offsetWidth + 中心反推）；②座位表贴底 vs 其余上翻、右越界左移；③打开时等祖先弹窗 WAAPI/CSS 动画结束、行内输入立即放行；④关闭时 `dialog-leave-*` 一启动就收起浮层并作废在途定位（Teleport 不跟弹窗缩小，留着会打架）；⑤五处都挂公共组件、无内联浮层；⑥逐条浮入动画。含变异反证 | 真跑定位纯函数 + 公共组件接线判据 |
| [`close-guard.test.js`](../../../testjs/units/desktop/close-guard.test.js) | 高危操作关窗锁：真跑 `main.tray.js` 的 `handleMainClose` + `set-close-guard` 通道，验证未加锁照旧弹菜单、加锁后只广播 `close-guard-blocked`（不弹菜单）、释放后恢复、非主窗口不能锁主窗口；变异反证摘掉守卫分支即红。前端接线判据覆盖四个高危入口（加密等级 / 数据目录 / 导出 / 恢复）在 `finally` 释放，以及主入口监听广播弹提示条 | 假 electron 模块 + 变异反证；4 条用例 |
| [`main-ipc-contract.test.js`](../../../testjs/units/desktop/main-ipc-contract.test.js) | 主进程 IPC 契约的**行为**断言：① `ok`/`fail`/`canceled` 三态互斥且带可读 message；② `safe()` 把异常转成失败**返回值**、`safeReject()` 保留 reject 语义；③ `save-file` 真写盘失败（指向不存在的目录触发 ENOENT）必须回 `fail` 而不是伪装成取消；④ 选区会话残留时「先还原再重新开始」、看门狗常量存在且被调用；⑤ `normalizeAssetFileName` 挡住 `'.'` / `'..'` / 含分隔符的名字，且归一化后仍落在缓存目录内；⑥ 导航等待在窗口销毁 / 超时两条路都会收尾；⑦ 鼠标穿透态挂在窗口实例上；⑧ 前端 `saveFile.js` 对「失败」抛错、对「取消」返回空串 | 用 `require.cache` 注入假 electron，**直接 require 真实模块**（不复现逻辑），前端部分走 ESM 动态 `import()` |
| [`disposables.test.js`](../../../testjs/units/runtime/disposables.test.js) | 「资源随作用域释放」底座语义：登记的定时器/周期器在 `dispose()` 后不再触发、`listen` 与 `removeEventListener` 严格配对（capture 选项原样传回）、`defer` 是可替换的防抖语义（连排三次只触发一次）、`dispose` 幂等且单个清理函数抛错不连累其它资源、作用域停止后定时器确实不再触发（用 Vue `effectScope` 模拟组件卸载） | 前端是 ESM，用 `pathToFileURL` + 动态 `import()` |
| [`backend-fail-reason.test.js`](../../../testjs/units/runtime/backend-fail-reason.test.js) | **启动失败页的原因链路**（2026-12-04）：后端起不来时页面只有「后台启动失败」，真因（spawn ENOENT / EADDRINUSE / SQLite 锁）只在 `backend.log` 里，用户报「打不开」只能让他去翻 `%APPDATA%`。A 段测主进程归一：ENOENT→`spawn_missing`、EADDRINUSE→`port_in_use`、`database is locked`/EBUSY→`file_locked`、ENOSPC→`disk_full`、调用点已知语义（超时/崩溃循环/起来就退）直采 code；栈与换行必须剥掉、`C:\Users\张三`→`%USERPROFILE%`、超长截到 200 字、结果只含白名单字段。B 段测文案：每个 kind 都有标题+建议、不出现「后台/undefined」，空原因回落兜底，详情只在有值时出项、`copyText` 带日志路径。C 段是接线守卫：广播带 `reason`、失败查询返回 `{ failed, reason }`、Channel closed 被过滤、两处页面都消费 reason、失败页不许 `.innerHTML=` 写入（错误串可能带尖括号）。变异反证：去掉脱敏 → 用户目录用例红；接线改回单参数 → 接线用例红 | 主进程纯函数 `require` + 前端 ESM 动态 `import()` + 源码接线判据；19 条用例 |
| [`db-master-key.test.js`](../../../testjs/units/backend/db-master-key.test.js) | **数据库主密钥 safeStorage 异步化（Electron 46 适配）的行为回归**：①只用异步 API（替身故意不提供同步方法，退回同步必挂）；②并发取钥匙靠单飞 Promise 只解析一次 —— 异步化后若两处 fork 各生成一把新钥匙，后者写回文件会让旧加密库再也打不开；③旧密文二次加载必须复用同一把钥匙；④ `shouldReEncrypt` 时明文不变、先备份再用新密文写回；⑤解密失败时备份成功才重新生成，备份失败绝不覆盖原密文；⑥异步解密返回空结果当失败处理，不许拿空密钥去起后端；⑦静态对账 fork 两条分支都用预取的 `dbKey`、入口有 ready 后预热 | `require.cache` 注入假 electron + 真跑 `electron/main/main.config.js`（不复现逻辑）；每个用例独立 userData 临时目录并在 `after` 清理；变异验证（可用性检查改回同步 API）会让 6 条用例变红；⑧非解密类意外 IO 错误但密钥文件已存在时同样拒绝启动、不写新钥匙（V12-35，与解密失败分支「绝不覆盖」口径对齐），全新库仍可回退随机值，抽 catch 体变异反证；13 条用例 |
| [`data-export-zip.test.js`](../../../testjs/units/storage/data-export-zip.test.js) | **数据导出 `/api/data/zip` 的流式打包**（v6 · P2-01）：①收据按磁盘路径流式读，Spy 住 `readFileSync` 断言整文件没被读进内存；②响应不预置 `Content-Length`（预置就必须先拼出整包）；③出来的包能被标准解压器逐字节读回，缺文件只跳过该条目，密码确实置上加密位。变异反证：把收据改回 `readFileSync`、或让加密条目开数据描述符，都会让本文件变红 | 真 `DATA_DIR`（临时目录）+ 真 Express router + 真 HTTP + `yauzl` 读回；`process.env.DATA_DIR` 必须在 require 路由之前设置（dbManager 加载时就算好目录）；3 条用例 |
| [`db-size-probe.test.js`](../../../testjs/units/backend/db-size-probe.test.js) | 库体积探针（v6 · 0-4）：明文库能读出 `page_count` / `freelist_count` / 文件与 WAL 体积；非法库必须标 `encrypted=true` 而不是静默 0 页；目录扫描只认 `.db`；`--selftest` 自证两类样本都能跑通 | 临时明文库 + 随机字节文件；4 条用例 |
| [`storage-size-probe.test.js`](../../../testjs/units/storage/storage-size-probe.test.js) | 目录 / 日志体积探针（v6 · 0-5）：嵌套目录按文件字节累加、缺失目录标 `missing`、`dataDir` 与 `userData` 两处日志分别统计且合计一致 | 临时目录；4 条用例 |
| [`perf-mem.test.js`](../../../testjs/units/runtime/perf-mem.test.js) | 导出内存探针（v6 · 0-5）：默认关闭时 `memSnapshot()` 返回 `null` 且不产出日志；`PERF_EXPORT=1` 时才打 rss / heap / external 差值；没有 before 时不采样；导出路由必须在 `finally` 里记录，成功/失败都留痕 | 环境变量切换 + 源码接线判据；4 条用例 |
| [`perf-mark.test.js`](../../../testjs/units/runtime/perf-mark.test.js) | **首屏分段打点**（v6 · P1-01）：①`perfNow` 是 epoch 毫秒、能与后端/主进程日志直接相减；②一条汇总里同时有总耗时与各段（排队 / 凭据 / 加密 / 发送 / 解密），并带 `@epoch` 兼容启动探针；③没有 `__perf` 的普通请求完全空转、`console.log` 抛错也不影响请求；④关键接线段真的插上了（含 Dashboard 的 `nextTick` 渲染段）。**注意**：它验证的是「打点接好了」，不是「首屏变快」——95ms 归因仍要真机跑 `measure-startup.mjs` 取数 | 直接 `import()` 前端 ESM（`student-frontend` 是 `type: module`），无需浏览器；4 条用例 |
| [`crypto-stat.test.js`](../../../testjs/units/security/crypto-stat.test.js) | 安全通道加解密分段计时（v6 · 0-3）：无收集器时空转、只结算一次、收集器抛错静默；三段打点必须挂在 `encryptAuthProof` / `encryptBody` / `decryptBody` 原语上，前后端接线齐全 | 前端 ESM 动态 `import()`；5 条用例 |
| [`docs-counts.test.js`](../../../testjs/units/meta/docs-counts.test.js) | **文档计数唯一来源**（v6 · 5-3）：①9 项计数都能从源码现算，且每份文档里确实存在可替换的数字位置；②`replaceCount` 只替换捕获到的数字、前后缀原样保留、同值幂等；③文档结构变了匹配不到时必须返回 null（让 `docs:sync` 报错，而不是静默跳过）。它锁的是「验数」与「改数」共用一张表，不锁具体数值（数值由 `docs:verify` 对账） | 直接 `import()` ESM 工具模块；3 条用例 |
| [`event-loop-stats.test.js`](../../../testjs/units/meta/event-loop-stats.test.js) | 主进程事件循环延迟（v6 · 0-7）：`statsFromHistogram` 的 ns→ms 口径、空 histogram 返回 `null`、`start` 幂等、`stop` 后不再读数；接线判据锁 `perf-snapshot` 带 `eventLoop`、启动后 3s 有观测窗口、内存首采延后且计耗时 | 真 `perf_hooks` + 假 histogram；4 条用例 |
| [`measure-startup-tool.test.js`](../../../testjs/units/meta/measure-startup-tool.test.js) | **启动测量脚本自洽性**（V9-I-62）：①`--help` 里出现的每个 `testjs/*.mjs` 路径都必须真实存在（脚本从 `testjs/` 挪到 `testjs/tools/` 后帮助未跟改 → 照抄即 MODULE_NOT_FOUND）；②`--print-config` 的 electron / npm 二进制名按平台分（`win32→electron.exe`、`posix→electron`），不许写死 Windows | 真跑脚本子进程（`execFileSync`）；2 条用例；两处变异反证（改回旧路径、写死 `electron.exe`） |
| [`tool-usage-paths.test.js`](../../../testjs/units/meta/tool-usage-paths.test.js) | **工具头注用法路径守卫**（V9-T02b-04 同族）：脚本在 `testjs/` 下搬过家（扁平 → tools/probe/smoke），头注里的 `node testjs/xxx.js` 没人跟着改，照抄就是找不到文件。判据扫三个目录每个脚本的头注，把 `node [--flag] <path>` 提取出来逐个 `existsSync`（跳过不入库的 `testjs/tmp`） | 源码头注扫描 + 解析函数自证；2 条用例；变异反证（改回漂移路径即红） |
| [`no-node-modules-path.test.js`](../../../testjs/units/meta/no-node-modules-path.test.js) | **测试脚本不许拼 `node_modules` 死路径 require**（D-007）：三类写法全拦 —— 行内 `require(path.join(…,'node_modules',…))`、变量形式（`const BM = path.join(BACKEND,'node_modules')` 后 `require(BM…)`）、模板串 `require(\`${X}/pkg\`)`。正解是 `createRequire(<pkg>/package.json)`。不靠 grep 的原因：变量拼接时 `require(.*node_modules/` 是 0 命中，「已清零」曾被写成事实 | 扫描 `testjs/smoke|probe|tools` + 合成源码自检（三类写法必须报出、正解必须放过）；2 条用例；变异反证（往 smoke 里塞回直拼即红，并点名文件） |
| [`startup-path-guard.test.js`](../../../testjs/units/meta/startup-path-guard.test.js) | **启动期两类断链**（2026-11-30 启动报错）：主进程 `electron/main/**` 的相对 `require` 用 Node 真解析（`../` 少写一级直接弹 JS error）；Vite `warmup.clientFiles` 里删掉的 `theme-night.css` 必须被抓出，且要覆盖 `themeLoader` 拆好的三份夜间 CSS | `createRequire().resolve()` 真解析 + 清单对账；2 条用例；两处变异反证（路径回退、清单回退） |
| [`source-scan-sfc.test.js`](../../../testjs/units/meta/source-scan-sfc.test.js) | **SFC script 块切分必须用真扫描**（V9-I-49 残留）：脚本里出现字符串字面量 `'</script>'` 时，正则版会提前截断、后半段代码整段丢失（判据在那段上永远「找不到」而假绿）；`@vue/compiler-sfc` 的 parse 同样是正则切块，故改为引号/注释感知扫描器 | 合成 SFC + 旧正则实现当对照 oracle（旧实现必须失手，否则判据没有区分力）；3 条用例 |
| [`local-recover-groups.test.js`](../../../testjs/units/account/local-recover-groups.test.js) | 本机恢复列表按账号合并：同账号两个班只列一条、slug 取最早班、摘要「班级1 等 2 个班」；单班显班名不再露 `@slug.db`；隐私行过滤且不同账号不合并。另有一条真库判据锁 `registryListValid` 带回 `account_id` / `class_name`（否则前端拿不到分组依据） | 前端 ESM 纯函数 + 真 index.db；3 条用例 |
| [`multi-class-registry-real.test.js`](../../../testjs/units/account/multi-class-registry-real.test.js) | 多班级登记表的**真行为**（v11 · V10-U02-02）：建班把班名写进 registry 并归属到账号（登录列表看得到）、不传班名落默认值、`registrySetClassName` 后登录列表立刻改名、改名覆盖全部班且旧名无残留。原来这些只有源码文本断言，接线被旁路照样绿 | 真 index.db + 真库文件（`DATA_DIR` 隔离并 assert 生效）；两处变异反证（不写班名 / 不做 linkAccount） |
| [`u02-02-runtime-oracle.test.js`](../../../testjs/units/meta/u02-02-runtime-oracle.test.js) | **不得退回纯静态**（v11 · V10-U02-02）：审查点名的 14 个测试文件要么自己用 `new Function` / `AsyncFunction` / 动态 `import` / 真 express 执行产品代码，要么用 `@oracle <路径>` 指名一个**自己确实在真跑**的文件代管；`@oracle` 指向不存在或另一个纯静态文件都红。判定抽成纯函数，喂「抹掉回放」「假代管」两种变异文本反证 | 读测试文件 + 纯函数判定；5 条用例 |
| [`architecture-guard.test.js`](../../../testjs/units/meta/architecture-guard.test.js) | **架构守卫**（v6 · 6-2 / 6-3）：①`schema/*.js` 的 `CREATE TABLE` 与 `schema/tableRegistry.js` 双向一致（多一张、少一张、分组写错都红）；②`slotStore` 的逻辑表名与 `registry.LOGICAL` 完全一致且都指向真实物理表；③业务层没有表名字面量数组；④`electron` 里的通道名全部在 `ipc-channels.json` 里、`preload` 直接引用该文件。检查函数都接收源码文本，测试同时喂真实文件与注入的违规片段 —— 只跑真实文件的话，正则写错（永远匹配不到）也会一直绿 | 源码文本扫描；8 条用例 |
| [`seed-safety-guard.test.js`](../../../testjs/units/meta/seed-safety-guard.test.js) | **数据灌库脚本误写保护**（C-053）：`seed-test-data.js` 会覆盖运行后端的座位/课表/值日等数据且无回滚入口，必须对「远程后端 / 非默认账号 / 无 `--yes`」拒绝写入。子进程真跑四种组合（双拒绝 + `--yes` 与 `SEED_ASSUME_YES=1` 放行），拒绝文案带目标地址与指引；放行场景用回环死端口避免外网依赖 | 子进程真跑（行为判据）；4 条用例 |
| [`ai-doc-transaction.test.js`](../../../testjs/units/ai/ai-doc-transaction.test.js) | AI 单块写入（`POST /api/ai/doc`）的「校验 + 快照 + 写入」同事务：校验阶段建的临时学生不许在写入失败后留在名册（v6 · Q4-01） | 内存库 + 真 router；3 条用例 |
| [`album-merge-undo.test.js`](../../../testjs/units/album/album-merge-undo.test.js) | 合并相册的撤销（Q2-09）：建新虚拟相册 + 复制照片索引 + 删掉全部源相册作为**一条**撤销登记，撤回来不能只剩半套 | 内存库 + 真 router；4 条用例 |
| [`app-select-esc.test.js`](../../../testjs/units/ui/app-select-esc.test.js) | Esc 让位协议（A5-05）：弹层在下拉展开时消费 Esc（`defaultPrevented`），父弹窗不再被连带关闭；判据锁「生产端统一走 `consumeEscape`」，不逐个弹层手写 | 前端 ESM 动态 `import()`；4 条用例 |
| [`arrange-datasource.test.js`](../../../testjs/units/seat/arrange-datasource.test.js) | 智能排表「选择数据源」：只排当前表已有的人 / 从名册取人两种语义，切换数据源时清掉上一次的落位与 `allowNew` | 纯函数；4 条用例 |
| [`arrange-desk-mixed.test.js`](../../../testjs/units/seat/arrange-desk-mixed.test.js) | 智能排表按「桌号表」工作：混合桌（两列之间是走廊）下同桌判定不能再用列号奇偶，判据换成按桌号成组 | 纯函数；4 条用例 |
| [`arrange-grid-boundary.test.js`](../../../testjs/units/seat/arrange-grid-boundary.test.js) | 智能排表弹窗的「网格 ↔ dense」边界：库里 `seats` 是网格（走廊是真实列），算法按 dense 下标工作，出入两向都必须映射，不能把走廊当座位 | 纯函数；4 条用例 |
| [`auth-register-resolve.test.js`](../../../testjs/units/account/auth-register-resolve.test.js) | 注册建库后定位新账号的窄窗口（V9-K03-05）：`resolveByUsername` 偶发 null 曾直接解引用 → 500 且留半成品库。真跑抽出的纯函数（可注入 fake manager）：重试一次成功、仍失败回滚建库并抛明确错误；3 条用例含「去掉重试」「不回滚」两条变异反证 | CJS 真跑 + `loadMutated` 变异反证 |
| [`auth-sync.test.js`](../../../testjs/units/account/auth-sync.test.js) | 跨窗口登录态同步（v6 · 2-3b）：按「账号 + 库 + 会话」判身份，滑动续期不算换人（否则每次续期都误清缓存）；换号/登出先换代次再广播；三个窗口入口都必须走 `installAuthSync` | 前端 ESM 动态 `import()`；8 条用例 |
| [`backup-archive.test.js`](../../../testjs/units/backend/backup-archive.test.js) | 账号包的写包器「带全了哪些东西」（manifest 不带版本号；N2-02）：库三件套（含 `-wal` / `-shm`）+ 长期记忆 + 五个目录 + 清单；缩略图不入包但必须写进 `omitted` | 临时目录 + 真 `writeBundle`；2 条用例 |
| [`export-verify.test.js`](../../../testjs/units/backend/export-verify.test.js) | **导出转正闸**（你拿到的包往往是唯一副本）：真写包再真回读，好包放行；manifest 哈希被改、库被截断但清单一致、加密容器口令错都被挡下；变异反证摘掉逐班 `integrity_check` 后坏库放行 → 判据必须红；路由接线锁「校验 → setHeader → 推流」顺序与 `EXPORT_VERIFY_FAILED` 错误码 | 临时目录 + 真 `writeBundle` + 真 SQLite + `loadMutated`；7 条用例 |
| [`backup-mutex.test.js`](../../../testjs/units/backend/backup-mutex.test.js) | 导出 / 恢复互斥（v11 · INCR-06 / INCR-13）：占锁期间第二个人拿不到且提示要说出「谁在占用」、导出与恢复跨类型也互斥、`release` 幂等（重复释放不能删掉后来者的锁）；恢复进行中还要真跑写闸中间件 —— 写请求 503、读请求放行、恢复自身两个 POST 入口放行、导出占锁不挡写。缺互斥的后果不是慢，而是「包是拼起来的」——两次导出交错会产出「主库来自 A 次、WAL 来自 B 次」的组合 | 真跑锁状态机 + 真跑中间件 + 变异反证 + 路由接线；9 条用例 |
| [`backup-restore.test.js`](../../../testjs/units/backend/backup-restore.test.js) | 还原侧的「允许动现有文件的时机」：解包与逐项校验先做完（缺项 / 内容被改 / 名字不安全都在这步失败），校验通过才换目录，旧目录改名 `.bak-<stamp>` 不删。v11 · INCR-07 补：跨卷（`EXDEV`）时退化成复制再删源，且替换中途失败必须把旧目录自还原（调用方的 `done` 里还没有这一项，不自还原就永久少掉这个目录） | 临时目录 + 真 zip + patch `fs.renameSync` 造 EXDEV/EPERM；11 条用例 |
| [`backup-wal-roundtrip.test.js`](../../../testjs/units/backend/backup-wal-roundtrip.test.js) | 备份一致性真库往返（v8 · 5-1 / N2-01）：连接常开 + WAL 尾页复现「刚编辑就备份」生产常态——① 导出前 `checkpointForBackup` 把尾页并回主库，只拷主库仍能读到最近提交；② checkpoint 失败退回三件套时恢复侧落位并回放 `srcWal`，WAL 里的提交不丢。生产修复已在 fc41e39 落地，本测试是行为守卫（SQLite online backup API 因加密库目标不带 key 被否决，见 snapshot.js 注释） | 真库 + 常驻连接 + WAL 尾页；2 条用例 |
| [`undo-cascade-same-tx.test.js`](../../../testjs/units/backend/undo-cascade-same-tx.test.js) | 级联删除与撤销登记同事务（v8 · 5-2 / Q2-01）：服务端 `deleteStudentCascade` 把七处清理 + 删学生 + `undoStore.push` 收进一个事务，① 删除后 `undo_history` 立即可见（无第二次请求）、② 让撤销 INSERT 失败则七处一起回滚、③ 前端消费响应 `undoId` 不再二次登记 | 真内存库 + 故障注入 + 接线断言；3 条用例 |
| [`blob-error.test.js`](../../../testjs/units/storage/blob-error.test.js) | 二进制下载失败体归一（A4-01）：`responseType:'blob'` 时 4xx 的 `data` 也是 Blob，必须还原成对象，既有 `err.response?.data?.error` 才能拿到后端原因 | 前端 ESM 动态 `import()`；4 条用例 |
| [`bundle-restore.test.js`](../../../testjs/units/storage/bundle-restore.test.js) | 账号包落盘的四种坏情况：包里缺某目录 / 坏包 / 缺库文件时**都不许**把本机目录清空；替换与备份目录成对，失败不留一半。另含 v11 · V11-Q-07：加密包的 AI 长期记忆在 `files.bin` 里，恢复端要从容器解出来再写回（读不到 = 加密导出静默丢记忆），容器里没有记忆时不许把本机记忆写成空。v11 再补三条失败语义：磁盘余量不足在动数据之前中止（INCR-11）、记忆文档随库一起回滚（INCR-08）、失败时给出「卡在哪个班 / 哪几个班已撤回」的明细并回滚账号行（Q-06） | 临时目录 + 真包 + 假 dbManager（真存记忆与 accounts 行）；48 条用例 |
| [`files-container.test.js`](../../../testjs/units/storage/files-container.test.js) | 照片/收据加密容器（X-07 B）：外层看不到文件名与明文、口令错误或密文被改一律 GCM 失败、导出加密时照片不进明文目录。v11 · V11-Q-07 补：AI 长期记忆（文本条目）也必须进容器 —— 外面既看不到内容也看不到条目名，正确口令能解回原路径；守卫变异（抹掉加密分支 / 加密支漏掉记忆）各红。v11 · INCR-04 补：认证通过前不落明文 —— patch `fs.createWriteStream` 证明错口令时一个临时文件都没创建 | 真 scrypt + 真 AES-GCM + 变异反证；10 条用例 |
| [`unzip-actual-total.test.js`](../../../testjs/units/storage/unzip-actual-total.test.js) | **解压实际流出字节的跨条目总量闸**（V9-K05-02 / D-033）：ZIP 头声明体积可伪造、单条目闸每条重置，N 个条目合计写爆磁盘。真跑 `loadMutated` 把总量阈值调到 10 字节并去掉声明闸，三个各 6 字节的条目第三个必被拒；变异反证删掉累计那行 → 三条目全过 → 红 | `loadMutated` 真编译 + 真解压；正常路径与变异反证 |
| [`context-menu-exclusive.test.js`](../../../testjs/units/ui/context-menu-exclusive.test.js) | 右键菜单互斥：座位页行标签与列头是**两个组件实例**，只能靠模块级登记表让新菜单把旧菜单关掉 | 前端 ESM 动态 `import()`；4 条用例 |
| [`context-menu-transition.test.js`](../../../testjs/units/ui/context-menu-transition.test.js) | 右键菜单过渡：先用 `visibility: hidden` 量尺寸再显示（避免贴边溢出），过渡结束态必须与量尺寸时的定位一致 | 前端 ESM 动态 `import()`；3 条用例 |
| [`crypto-stat.test.js`](../../../testjs/units/security/crypto-stat.test.js) | 安全通道加解密分段计时（v6 · 0-3）：无收集器时完全空转、只结算一次、收集器抛错静默；三段打点必须挂在 `encryptAuthProof` / `encryptBody` / `decryptBody` 原语上，前后端接线齐全 | 前端 ESM 动态 `import()`；5 条用例 |
| [`dialog-stack.test.js`](../../../testjs/units/ui/dialog-stack.test.js) | 弹窗层级栈（V5-003）：`openStack` 原先写在 `<script setup>` 里、每个实例一份，抽成模块级后一次 Esc 只关最上层 | 前端 ESM 动态 `import()`；4 条用例 |
| [`account-data-dialog.test.js`](../../../testjs/units/account/account-data-dialog.test.js) | 「查看 AI 记录」时账号数据管理弹窗必须保留：`view()` 只 emit view 不 close；聊天记录弹窗层级走 `zIndex` prop 且设置页传值高于管理弹窗；`v-if` 懒挂载需 immediate watcher 保证首开有数据；档位草稿/预览确认/关闭按钮主题适配；历史快照选择层与四层弹窗层级；回收站两行档位接线、dirty/预览覆盖四类、撤销影响文案 | 源码判据；11 条用例 |
| [`account-prefs-parity.test.js`](../../../testjs/units/account/account-prefs-parity.test.js) | 账号偏好白名单前后端对账（v5 账号备份）：导出端收集与恢复端过滤必须是同一份键集，漂移会让「偏好跟账号走」变成假承诺；含白名单外键丢弃与删项变异反证 | 运行时真值（后端 require + 前端 ESM import）；3 条用例 |
| [`receipt-download-all.test.js`](../../../testjs/units/backend/receipt-download-all.test.js) | 「管理收据 → 下载全部」必须一次打 ZIP：`downloadAll` 把当前列表交给 `saveZipWithDialog` 的 `receiptGroups`，不逐条弹保存框；取消不提示、失败才提示；变异成逐条保存必须红 | 源码判据；4 条用例 |
| [`duplicate-name-pick.test.js`](../../../testjs/units/backend/duplicate-name-pick.test.js) | 手工填表同名选人：班干部 `pickCandidate` 必须记住选中对象（同名不按姓名取第一个）、手输同名提示；座位/值日格内候选显示「姓名 · 学号」，课表候选不受影响 | 源码判据 + 变异反证；2 条用例 |
| [`import-duplicate-name-pick.test.js`](../../../testjs/units/backend/import-duplicate-name-pick.test.js) | 批量导入同名选人：后端按行 `studentIds` 落指定 id（不存在 400）、`new` 建临时学生、不传保持旧行为；前端只在传名册时检测、弹窗默认第一位、确认后才 emit | 内存库 + 源码判据 + 变异反证；5 条用例 |
| [`cadre-import-duplicate-pick.test.js`](../../../testjs/units/student/cadre-import-duplicate-pick.test.js) | 班干部导入同名选人：「担任学生」列一行多名，key 用 `${行}:${slot}`；按选中 id 落库且姓名以库为准、`new` 建临时、非法 id 400 整批回滚、不传维持旧行为；前端传名册+列名+多名标记并透传 `studentIds` | 内存库 + 源码判据 + 变异反证；7 条用例 |
| [`group-import-duplicate-pick.test.js`](../../../testjs/units/student/group-import-duplicate-pick.test.js) | 分组导入同名选人：按行 `studentIds` 落指定 id、`new` 建临时、非法 id 400 整批回滚、不传维持旧行为；前端传名册并透传 `studentIds` | 内存库 + 源码判据 + 变异反证；5 条用例 |
| [`smart-group-student-id.test.js`](../../../testjs/units/ai/smart-group-student-id.test.js) | 智能分组写回同名定人：`emit('confirm')` 带 `studentIds` 矩阵（key = 组:位置），后端按 id 落权威字段，同名两人分不同组各自独立、非法 id 400 整批回滚、不传维持按姓名认人 | 内存库 + 源码判据 + 变异反证；6 条用例 |
| [`seat-move-occupied.test.js`](../../../testjs/units/seat/seat-move-occupied.test.js) | 座位候选不再剔除已入座学生：标「已排座：第X行第Y座」，选中后 `relocateDuplicateSeats` 清旧格；姓名串不参与；无匹配时给「新增临时学生」入口且只对落 id 的候选 | 纯函数 + 源码判据 + 变异反证；6 条用例 |
| [`duty-config.test.js`](../../../testjs/units/duty/duty-config.test.js) | 值日列名按模式分键（`daily` 星期 / `big` 分组名 + 全部）后的读写对称：读走 `readDays`、写走 `writeDays`，模式配置落 `settings`，不得退回单一全局列名 | 内存库；4 条用例 |
| [`duty-enum-roundtrip.test.js`](../../../testjs/units/duty/duty-enum-roundtrip.test.js) | 值日周期/星期枚举前后端一致性（v8 · 5-4 / G11）的**行为测试**：把前端设置弹窗每个选项经后端 `writeConfig`→`readConfig` 真库往返，断言原样取回；两侧枚举漂移时后端会把界面能选的值静默退回默认 | 真库往返 + 前端 ESM 动态 `import()`；2 条用例 |
| [`duty-dedupe-whole-table.test.js`](../../../testjs/units/duty/duty-dedupe-whole-table.test.js) | 「整表去重」开关必须真的生效（A3-01）：`ctx` 里状态都是 ref/computed，`ref(true) === true` 恒为 false，判据必须解包后再比较 | 纯函数；4 条用例 |
| [`duty-dimension-fail-visible.test.js`](../../../testjs/units/duty/duty-dimension-fail-visible.test.js) | 切换分组维度失败必须「让用户看见」（V10-F02-06）：`loadDimensionGroups` 的 catch 只 `console.error` 时，界面会停在旧维度的分组名单上，用户以为切过去了、接着排表就排到错的人。真跑 `dimension.js`（esbuild 打单文件 ESM、只把 axios 换成桩），失败必调 `showReject()` 且写 `rejectText`，成功不弹提示 | 真跑（桩替 axios）；2 条用例 + 摘掉 `showReject` 的变异反证 |
| [`duty-index.test.js`](../../../testjs/units/duty/duty-index.test.js) | 值日指数累加单源化：展示值与排表账本共用 `accumulateDutyIndex`，只有结算区间不同；刷新必须同时刷两处 | 前端 ESM 动态 `import()`；4 条用例 |
| [`duty-ordered-arrange.test.js`](../../../testjs/units/duty/duty-ordered-arrange.test.js) | 独立条件「顺序选项」：行优先 / 列优先与反向只作用于行内、列内，不改变跨行列的填充顺序 | 纯函数；4 条用例 |
| [`duty-packed-arrange.test.js`](../../../testjs/units/duty/duty-packed-arrange.test.js) | 「随机分组」接入流水线：与 `duty-packing` 分工不同，这里锁「整条 pipeline 真的调用了装箱内核」，而不是内核本身 | 前端 ESM 动态 `import()`；4 条用例 |
| [`duty-packing.test.js`](../../../testjs/units/duty/duty-packing.test.js) | 分组装箱 + 整天随机映射内核：`intactGroups` 必须能从 buckets 反推（不许「显示 100% 但组被拆」），已满足的组不再打乱 | 前端 ESM 动态 `import()`；4 条用例 |
| [`duty-save-transaction.test.js`](../../../testjs/units/duty/duty-save-transaction.test.js) | 建档副作用与写入同事务（N2-06）：`PUT /api/duty/save` 的 `validateRow` 挪进事务，避免「值日表回滚了、临时学生已提交」；另锁「名册外姓名照常建档」不被修死 | 内存库 + 真 router；3 条用例 |
| [`duty-slot-warning.test.js`](../../../testjs/units/duty/duty-slot-warning.test.js) | 「值日位置不足，有 X 人排不进」确认框：X 必须来自 `shortageCount` 单源；「重复值日」那一支方向相反，不能被新文案吞掉 | 前端 ESM 动态 `import()`；3 条用例 |
| [`duty-settings-hydrate.test.js`](../../../testjs/units/duty/duty-settings-hydrate.test.js) | 值日设置弹窗「首次打开即初始化」：父组件 `v-if="settingsMounted"` 懒挂载，首次挂载时 `visible` 已为 true，`watch` 不带 `immediate` 就一次都不跑 → 重启后首次打开星期与劳动项目全空（真实故障）；权重算法弹窗同理。判据已升级为真跑 `watchVisibleHydrate`（v11 · H-08） | Node 里真跑 Vue `watch`（不依赖 DOM）；4 条用例 |
| [`duty-weight-linkage.test.js`](../../../testjs/units/duty/duty-weight-linkage.test.js) | 权重表多子行联动：底层一个项目只有一个权重值，编辑任一子行必须同步到该项目所有天，一维表按均值口径比对 | 前端 ESM 动态 `import()`；4 条用例 |
| [`group-dimension-delete.test.js`](../../../testjs/units/student/group-dimension-delete.test.js) | 分组维度删除的撤销（Q2-08）：维度 + 该维度全部小组 + 全部成员 + 剩余维度重排合成一条撤销，不许留下只能手工重建的状态 | 内存库 + 真 router；4 条用例 |
| [`kill-tree.test.js`](../../../testjs/units/desktop/kill-tree.test.js) | 「杀进程树」端到端（V5-010/011/013）：真实三层进程树（父 → 子 → 孙），Windows 与 POSIX 分支都不许留孤儿 | 真子进程；3 条用例 |
| [`write-probe-sweep.test.js`](../../../testjs/units/desktop/write-probe-sweep.test.js) | 数据目录写探针残留清扫（V9-E01-02）：强杀/断电会让 `.write-probe-<pid>` 空文件留在数据目录且再无入口清它。判据锁「只删 pid 形态」——用户文件与 `.write-probe-abc` / `.write-probe-12.db` 这类近似名一律不动；目录不存在不抛、重复清扫幂等 | 临时目录真跑；4 条用例 + 放宽正则的变异反证 |
| [`leave-undo-wiring.test.js`](../../../testjs/units/duty/leave-undo-wiring.test.js) | 请假记录全链路撤销（Q2-05）：新增（弹窗 / 行内）、编辑、删除、销假、撤销销假都要登记，不能只有单元格编辑可撤 | 内存库 + 真 router；4 条用例 |
| [`login-contrast.test.js`](../../../testjs/units/account/login-contrast.test.js) | 登录页文字对比度按 WCAG 现算：登录页直接压在背景图上、卡片是半透明玻璃，换背景图就可能从「能看清」变成「整片糊」 | 前端 ESM 动态 `import()`；4 条用例 |
| [`inp-longtask.test.js`](../../../testjs/units/meta/inp-longtask.test.js) | 主线程长任务观察（v6 · 0-2）：16ms 起记录、不支持 `longtask` 时不装配、`observe` 抛错返回 `null`、单条 `onRecord` 抛错不影响后续；渲染层必须把 `longTasks` 汇总进 `dump` 并落 `inp.log`，`reset` 清空 | 前端 ESM 动态 `import()`；6 条用例 |
| [`ipc-binary-payload.test.js`](../../../testjs/units/desktop/ipc-binary-payload.test.js) | IPC 大对象载荷（P3-07 / N2-07）：背景图 >2MB 直接传 `ArrayBuffer`（主进程拒收非二进制、不再解 base64）；业务 ZIP 走磁盘中转，主进程只搬 `classnest-export/` 内的 `.zip`、不设 50MB 上限 | AST 取处理器范围；2 条用例 |
| [`login-file-picker.test.js`](../../../testjs/units/account/login-file-picker.test.js) | 「从备份包迁移」唯一文件入口：一个 `<input type="file" accept=".zip">`，选后本页切 `mode='restore'` 并 peek 包元信息；`.db` / `.json` 只给可读提示、不发 db-login | 抽真函数 + 变异反证；9 条用例 |
| [`restore-view.test.js`](../../../testjs/units/account/restore-view.test.js) | 恢复形态并回登录页：选包后必须 peek（否则口令框不出现）、残留 token 三处防线（守卫清 / 首屏探测豁免 / 401 白名单）、守卫不再自我重定向；不再有 `/restore` 路由 | 抽真函数 + 变异反证；14 条用例 |
| [`media-credential.test.js`](../../../testjs/units/album/media-credential.test.js) | 静态资源凭据（V5-005）：打包版页面是 `file://`，取图属跨站，`SameSite=Lax` 的 httpOnly Cookie 不随 `<img>` 发送，两种模式都必须用 `scope=media` 受限凭据 | 纯函数；3 条用例 |
| [`orphan-check.test.js`](../../../testjs/units/backend/orphan-check.test.js) | 只读孤儿检查器的可信度（v6 §0-4）：一个「永远返回 0」的检查器最容易是假的，所以把 `--selftest`（种 6 条已知孤儿）挂进 CI，改坏判定就变红 | 临时明文库；2 条用例 |
| [`overview-endpoints.test.js`](../../../testjs/units/backend/overview-endpoints.test.js) | 座位/值日首屏概览（P3-15）：`/seats/overview` 与三个单端点、`/duty/overview` 与四个单端点逐字段一致；名册只含 id/姓名/学号；两个前端首屏只发 1 个请求且失败回退单端点 | 内存库 + 真 router；4 条用例 |
| [`receipt-kind.test.js`](../../../testjs/units/backend/receipt-kind.test.js) | 收据 Office 文件打不开（4-1）：校验层按魔数分出 `ooxml` / `ole`，落库前必须归一成 `office`，前端 `viewMode` 同时兼容旧值 | 内存库 + 真 router；4 条用例 |
| [`restore-bak-wal.test.js`](../../../testjs/units/backend/restore-bak-wal.test.js) | **恢复回滚壳的 WAL 尾页**（D-027 / V9-K01-03）：`evictConn(force)` 只 close、不保证 checkpoint，旧库尾页可能只在 `-wal`；修复在 evict 前留底侧车、回滚时按同 basename 落位重放。真跑明文库 + 常驻连接写尾页 → 恢复 → 回滚 → 独立连接读到最近提交；变异去掉落位则侧车不出现 | 真库 + 临时目录；2 条用例（含落位变异反证） |
| [`restore-bundle.test.js`](../../../testjs/units/backend/restore-bundle.test.js) | 恢复的完整性预检（V4-B05-13）：先写临时文件 → `integrity_check` 通过才覆盖，坏包不许毁掉本来能用的旧库 | 临时目录；2 条用例 |
| [`save-outcome.test.js`](../../../testjs/units/backend/save-outcome.test.js) | `save-file` 三态判定（V5-002）：`ok` / `fail` / `canceled` 互斥，写盘失败不能被当成用户取消；前端对「失败」抛错、对「取消」返回空串 | 纯函数 + 前端 ESM；4 条用例 |
| [`schema-foreign-keys.test.js`](../../../testjs/units/backend/schema-foreign-keys.test.js) | 外键声明（N2-03 第一步）：10 处 `ON DELETE CASCADE` 齐全、3 处（`cadres.parent_id` / 组员姓名 / 多态 `target_id`）故意不加；新建库立即受约束，旧库不回填也不报错 | 内存库；4 条用例 |
| [`source-comment-drift.test.js`](../../../testjs/units/backend/source-comment-drift.test.js) | 源码注释与实现漂移（V12-06/07/08/43）：后端包根 `main` 真解析到入口、`foreignKeyProbe` 注释引用 `FK_DECLARATIONS` 单源不再写死条数、`date_src` 注释枚举与 `albumScan` 兜底同源、vite 构建注释的 Electron 主版本与 `package.json` 对齐；四条变异反证 | 真 `require.resolve` + 真模块读数 + 文件 URL 读源码；8 条用例 |
| [`slug-path-guard.test.js`](../../../testjs/units/backend/slug-path-guard.test.js) | 六条 slug 路径入口同一口径（V12-05）：原先 `snapshotsDir`/`skillsDir` 非法静默兜底 `default`、其余四入口抛错，脏 slug 会把 A 班数据写进公共桶没人察觉；统一 `safeSlug` 抛错后合法各自分桶、非法全拒；变异改回 `default` 兜底必红 | 隔离 `DATA_DIR` 真 require paths 模块 + 抽函数体变异；3 条用例 |
| [`search-limits.test.js`](../../../testjs/units/backend/search-limits.test.js) | 全局搜索分页（P3-08）：根因是没有分页而非上限太小 —— `LIMIT ? OFFSET ?` 真翻页、`hasMore` 由每源多取一条精确判定、页参数不接受请求放大 | 纯函数；4 条用例 |
| [`dynamic-table-paging.test.js`](../../../testjs/units/seat/dynamic-table-paging.test.js) | 动态表分页（P3-10）：不传 `limit` 时整表返回、不多回分页字段（行为不变）；`limit/offset` 按 position 切片并回 `total`；`limit` 0/非整数/超 5000 与负 `offset` 一律 400 | 内存库 + 真 router；3 条用例 |
| [`first-paint-batching.test.js`](../../../testjs/units/meta/first-paint-batching.test.js) | 首屏并发编排（F07-10）：设置页把 U 盘/目录/安全级别/登录策略/启动耗时/磁盘占用移入延迟清单，首帧后逐条发；课表页 onMounted 不再拉历史周，切到「历史」页签仍会拉 | 前端 AST；2 条用例 |
| [`seat-ai-align.test.js`](../../../testjs/units/seat/seat-ai-align.test.js) | 座位网格与「对外文案 / 快照 / AI 输出」对齐：走廊是 `seats` 里的真实列，一张 7 座位列的表网格宽 13，任何「第几列」都必须走 `columnLabels`，不能用网格下标 | 内存库 + 真 router；4 条用例 |
| [`seat-aisle-col.test.js`](../../../testjs/units/seat/seat-aisle-col.test.js) | 整列走廊（列头右键「左/右插入」「删除这条走廊」）：插入不动左右两列、删除逐格还原、`cols` 跟着变 | 纯函数；4 条用例 |
| [`seat-aisle-row.test.js`](../../../testjs/units/seat/seat-aisle-row.test.js) | 整行走廊（行标签右键「上方/下方插入」「删除这条走廊」）的几何语义：插入 / 删除后行数、`types`、`seats` 三者同步 | 纯函数；4 条用例 |
| [`seat-cell-write.test.js`](../../../testjs/units/seat/seat-cell-write.test.js) | 座位单格写入（`PATCH /cell`、`PATCH /master/cell`）：收敛到 `services/seatWrite.js` 后，洞 / 走廊 / 不存在的学生 id / 一人占两座都拒绝；整表 PUT 与单格判据同源、业务校验失败都回 400 | 内存库 + 真 router + 真 HTTP；15 条用例 |
| [`seat-desk-pattern.test.js`](../../../testjs/units/seat/seat-desk-pattern.test.js) | 混合桌：不另存桌型序列，桌型从「走廊在哪」派生 —— 拆桌 = 两列之间插一条走廊，合并 = 删掉中间那条；另钉座位设置弹窗的模式选择走内置 `AppSelect`（不得退回浏览器原生 `<select>`），并留换回原生控件的变异反证 | 纯函数 + 源码接线 + 变异反证；15 条用例 |
| [`seat-draft-reset.test.js`](../../../testjs/units/seat/seat-draft-reset.test.js) | 排表草稿的模块级单例跟着账号走（X2-07）：换号既要清值又要作废在途响应，否则 B 打开智能排表看到 A 的草稿 | 前端 ESM + 拦截器桩；4 条用例 |
| [`seat-fair-conservation.test.js`](../../../testjs/units/seat/seat-fair-conservation.test.js) | 位置公平（`applyFair`）的人数守恒：按目标块位置数遍历落盘时不能多塞或漏人 | 纯函数；4 条用例 |
| [`seat-geometry.test.js`](../../../testjs/units/seat/seat-geometry.test.js) | 座位网格几何的回归锚点：把改造前的旧公式**原样冻结**在测试里当参考实现，而不是拿新实现跟自己对 | 纯函数；4 条用例 |
| [`seat-hole-paint.test.js`](../../../testjs/units/seat/seat-hole-paint.test.js) | 「设置空位」画笔：纯函数规则（`toggleHole` / `usableSeatCount` / `clearHoles`）+ 真实写入口（能存空位；默认不直接挖占用格，老师确认后走 `forceHole` 连学生一起清）+ `confirmHoleMode` 整块保存与撤销接线 | 纯函数 + 内存库 + 真 router + 源码接线；24 条用例 |
| [`seat-settings-rollback.test.js`](../../../testjs/units/seat/seat-settings-rollback.test.js) | 改座位行数/列数落库失败必须回滚界面几何（v11 · B-02）：否则界面显示新尺寸、库里还是旧的，之后读回/撤销/权重重排都按库里那套下标解释界面上的座位。真 HTTP 跑 500 与 200 两条路径，成功路径不许被一并否掉 | 前端 ESM + 真 axios + 真 HTTP；2 条用例 |
| [`seat-types.test.js`](../../../testjs/units/seat/seat-types.test.js) | 格子类型矩阵（`types`）的存取契约：必须穿过 schema、`slotStore` 白名单、视图三层，漏一层就是「PUT 不报错、GET 读到旧值」 | 内存库；4 条用例 |
| [`seat-undo-geometry.test.js`](../../../testjs/units/seat/seat-undo-geometry.test.js) | 撤销的几何契约（P0-3 / P0-2）：几何只从快照 `types` 形状推，前端四元组降级为漂移告警；漏 `cols` 会让座位图整体错列 | 内存库；4 条用例 |
| [`seat-undo-rows.test.js`](../../../testjs/units/seat/seat-undo-rows.test.js) | 撤销「插入/删除行走廊」时行数必须与 `types` 一起回写：`grid_snapshot` 原先只回写 JSON 列，会留下「`types` 少一行、`rows` 还是多的」 | 内存库；4 条用例 |
| [`seat-weight-align.test.js`](../../../testjs/units/seat/seat-weight-align.test.js) | 权重表跟随座位表几何：权重矩阵独立存储，划成走廊或挖洞后旧数字仍在，取消走廊时必须重新对齐 | 内存库；4 条用例 |
| [`secure-retry.test.js`](../../../testjs/units/security/secure-retry.test.js) | 安全信道 401 重试的分支判定（N1-02）：凭据降级 / `auth-required` / `session-expired` 三个分支抽成纯函数后可单测，不再只靠需要 Vite + Electron 的冒烟脚本 | 纯函数 + 前端 ESM；4 条用例 |
| [`secure-session-gen.test.js`](../../../testjs/units/security/secure-session-gen.test.js) | 会话过期重置**不得**推进「代次」：`sessionGen` 只表达「用户换了」，拿它兼职标记「会话过期」会让后端一重启就出现「各请求并发清会话 → 互相把在途握手判成旧用户 → 降级明文 → 必然 401」。过期走 `resetSession()`、登出/换号走 `clearSession()`；两个函数从源码抽出真跑，含接线与变异反证 | 前端 ESM；5 条用例 |
| [`secure-strict-no-plaintext.test.js`](../../../testjs/units/security/secure-strict-no-plaintext.test.js) | 严格模式：安全通道建不起来就「不发」。安全模式下后端只认 `X-Auth-Proof`（`resolveAuth` 在 `hasMaster()` 为真时把明文 `Authorization` 丢成 `token: null`），降级明文的收益是 0，代价是登录 token 与整份请求体（成绩 / 学生名单 / 请假记录）裸放在回环上。守三条：凭据失败抛、请求体加密失败抛、流式请求失败抛；请求层认出 `code` 后不套「不可达探测 + 重试」 | 前端 ESM；6 条用例 |
| [`export-password-rule.test.js`](../../../testjs/units/security/export-password-rule.test.js) | 「独立导出密码」强度规则前后端同源：至少 12 位且同时含字母/数字/特殊符号，旧的「8 位含三类字符」短口令通道已取消（8 位样例专门锁这一点）。规则实现成两份（后端 CJS + 前端 ESM 不能共享文件），任一侧单独改动都会造成「前端放行、后端拒绝后清空输入框」，所以用同一组样例同时喂两边逐条比对，并锁 `account.js` 不再内联旧规则 | 纯函数 + 前端 ESM；3 条用例 |
| [`undo-table-labels.test.js`](../../../testjs/units/backend/undo-table-labels.test.js) | 撤销面板「更改审查」的分组标题不能把内部 key 甩给用户：撤销 key 有两套命名空间（数据表 key + 页面级 key），漏映射时前端原样显示「group_manage 11」。守四条：页面级 key 必须有中文名、任何标题都不能是纯英文、前端所有 `useUndoShortcut` 的 key 都在映射里、`系统设置` 不得回流成独立 key（已统一到 `widget_settings`）；另有一条静态断言锁 `undo.js` 真的把 `utils/undoLabels.js` 合并进 `TABLE_LABELS`（否则内容判据是假绿） | 纯常量拼接 + 源码断言；4 条用例 |
| [`sequenced-cache.test.js`](../../../testjs/units/backend/sequenced-cache.test.js) | 带账号代次的进程内缓存（P0-6）：TTL 复用 + 写入前核对代次 + 失败不缓存；`invalidate()` 同时清值并作废在途，`clear()` 只清值 | 前端 ESM；4 条用例 |
| [`session-revocation.test.js`](../../../testjs/units/account/session-revocation.test.js) | 凭证变更 → 全账号会话失效（A1-16）：账号维度必须是 `(userId, dbSlug)` 双键（各库 `users.id` 都可能是 1）；改密后走响应头换发新凭据，图片不裂 | 真 `sessions` + 隔离 `dataDir`；4 条用例 |
| [`mcp-revoke-failure.test.js`](../../../testjs/units/account/mcp-revoke-failure.test.js) | V12-01：改密 / 恢复词 / 删号时 MCP 令牌吊销失败不再静默 —— 抽 `revokeAccountSessions` 函数体真跑（注入 sessions / require / console），断言 core 索引写失败时逐班留日志并收集 slug、成功时不收集；两条变异反证（摘日志 / 摘收集）必红。六条凭证变更响应带 partial 警告，文案与 `credentialChange.mcpRevokeWarning` 权威口径一致；原始错误只进日志不回前端 | 函数体真跑 + 接线守卫；4 条用例 |
| [`auth-policy.test.js`](../../../testjs/units/account/auth-policy.test.js) | **登录保持天数（按账号）**：这套配置在每个鉴权请求的路径上（签发 / 续期 / 名单清理都读它），三类错必须被挡住 —— ①默认值错 → 老用户升级后行为突变；②按账号隔离失效 → 键用错维度（`dbSlug` vs `username`）时，切个班设置就丢；③派生值不自洽 → 续签窗口 ≥ 天数（每个请求都重签，慢而无报错）、名单清理期 ≤ token 寿命（活跃用户被踢下线，V5-009 同类）。另含坏文件退回默认、改名搬迁、按班级 slug 反查账号 | 临时 `dataDir`；10 条用例 |
| [`sessions-ttl.test.js`](../../../testjs/units/account/sessions-ttl.test.js) | 会话名单的活动时间与清理（V5-009）：`at` 改为最后一次活动时间（1 小时节流落盘），否则持续使用的会话会在下一次 prune 时被当成弃用踢掉；另含「清理期按账号算」——1 天配置（6 天 TTL）的会话先被清，默认账号（35 天）不受影响 | 临时状态文件；8 条用例 |
| [`single-flight.test.js`](../../../testjs/units/backend/single-flight.test.js) | 启动单飞守卫（P0-5）：并发调用只跑一次且拿到同一 Promise，同步副作用不延后微任务，失败后可重试 | 纯 Promise；4 条用例 |
| [`student-cascade-delete.test.js`](../../../testjs/units/student/student-cascade-delete.test.js) | 删除学生的级联撤销（Q2-03）：七处（学生 / 请假 / 加减分 / 小组 / 班干部 / 座位 / 值日）合成**一条**撤销，不许按七次撤、也不许留半个 | 内存库 + 真 router；4 条用例 |
| [`student-delete-guard.test.js`](../../../testjs/units/student/student-delete-guard.test.js) | 删学生不许留孤儿（N2-05）：通用删除入口先算关联，有就拒并列出明细，让调用方走「一并删除」（偷偷清会绕过撤销登记） | 内存库；4 条用例 |
| [`token-renewal.test.js`](../../../testjs/units/account/token-renewal.test.js) | 滑动续期「换代即作废」（X2-08）：响应合法，唯一线索是「发请求时是哪一代」；代次不符一律丢弃，缺参数抛 `TypeError` | 纯函数（依赖注入）；4 条用例 |
| [`undo-recorder.test.js`](../../../testjs/units/backend/undo-recorder.test.js) | 撤销登记只能有一个入口（Q2-10）：失败必须弱提示、不许 `.catch(() => {})`；成功后刷新 Ctrl+Z 可用态，批次不逐条刷 | 前端 ESM；4 条用例 |
| [`user-scoped-race.test.js`](../../../testjs/units/account/user-scoped-race.test.js) | 换号后在途请求不得写回（V5-004）：请求发出时记登录代次，响应回来代次变了就丢弃并重拉 | 前端 ESM；4 条用例 |
| [`week-dates.test.js`](../../../testjs/units/seat/week-dates.test.js) | 「星期列 → 具体日期」换算：按星期名取而不按列下标取（表头可拖拽），月和日不补零，非法日期返回空串 | 前端 ESM 动态 `import()`；4 条用例 |
| [`seat-switch-no-hscroll.test.js`](../../../testjs/units/ui/seat-switch-no-hscroll.test.js) | 座位临时/模板表切换完成后横向滚动条闪一下：base 主题 10px 横滚皮肤在表格挂载那一帧显形，glass/glass2 低对比看不见；只收 base 网格表横滚皮肤，滚动能力保留 | 从 CSS 现取规则并真解析声明块；3 条用例 + 两处变异反证 |
| [`widget-apps-edit.test.js`](../../../testjs/units/desktop/widget-apps-edit.test.js) | 常用软件编辑体验：虚影按组件日/夜取色（不受主窗口主题变量影响）、编辑按钮过渡、删除二次确认 | 抽 `.vue` 真函数体与真 CSS 规则；9 条用例 + 三处变异反证 |
| [`widget-clock-home.test.js`](../../../testjs/units/desktop/widget-clock-home.test.js) | 桌面组件时钟面板：轻点唤醒主窗口并跳首页，按住拖动只搬窗口不误跳 | 抽 `.vue` 真函数体注入假事件/IPC；5 条用例 + 抹守卫反证 |
| [`widget-data-changed.test.js`](../../../testjs/units/desktop/widget-data-changed.test.js) | 挂件不再只靠 5 分钟轮询（A5-02）：写请求成功后按域广播，基础设施写（聊天/相册/账户/导出/握手）排除，未知业务写保守全量失效 | 前端 ESM；4 条用例 |
| [`widget-overview.test.js`](../../../testjs/units/desktop/widget-overview.test.js) | 挂件单请求概览（P3-14）：一次回 5 项、名册只含 id/姓名、单项失败不影响其余、前端每轮只发 1 个请求 | 内存库 + 真 router |
| [`zip-bundle.test.js`](../../../testjs/units/storage/zip-bundle.test.js) | 备份包两块地基（A1-03 / N3-03）：`sanitizeEntryName` 拦 Zip Slip（`../` 与盘符），`writeZip` 流式打包后能被标准解压器逐项读回（名字、内容、CRC / 尺寸都对得上） | `yauzl` 读回；4 条用例 |
| [`zip64.test.js`](../../../testjs/units/storage/zip64.test.js) | 备份包**统一 ZIP64** 的写出结构：条目本地头 extra（0x0001/16）/ 24 字节 64 位数据描述符 / 中央目录 extra（0x0001/24）/ EOCD64 + locator + 经典 EOCD 哨兵；小包也写 ZIP64 且能被 yauzl 原样读回（结构统一不牺牲可读性）；写侧与读侧闸值（解包 + 上传）统一从 `ZIP64_LIMITS` 派生 | 稀疏 >4GB 源 + 丢弃型 sink（不落盘、只留结构字节）+ 落盘小包 yauzl 往返；4 条用例 |
| [`zip-peek.test.js`](../../../testjs/units/storage/zip-peek.test.js) | 「这个备份包要不要口令」的判断必须与真包一致：误判「不用口令」会让用户卡在解不出钥匙，误判「要口令」只多问一句 | 前端 ESM + 真 zip；4 条用例 |
| [`undo-batch-coverage.test.js`](../../../testjs/units/backend/undo-batch-coverage.test.js) | 一次动作改多行必须整批可撤（Q2-04 / Q2-05 / Q2-06）：`row_reorder` / `rows_batch_insert` / `rows_batch_delete` 真能回滚；导入端点与 `tableService.importRows` 都回传完整 `created`（否则几百行会被「每 key 50 条」上限截断） | 内存库 + 真 router；3 条用例 |
| [`undo-batch-flip.test.js`](../../../testjs/units/backend/undo-batch-flip.test.js) | 消息「回退」批量撤销接口 `POST /batch-flip`：一批里某条已被手动撤销时跳过它、其余整批撤销，不再半截中断；redo 对称、畸形/重复 id、坏 payload 跳过、默认 mode；真跑 EXPRESS 路由 | 真内存库 + 真 router + 真 HTTP；5 条用例 |
| [`undo-batch-fold.test.js`](../../../testjs/units/ui/undo-batch-fold.test.js) | 更改审查按提交批次固定分组（origin）：一批里部分撤销不再裂成多行、全撤销才标记已撤销、跨表聚合、重做按 origin 走 `redoBatch`；变异反证按 dir 拆必红 | 抽真函数执行 + 源码判据；5 条用例 |
| [`undo-member-style.test.js`](../../../testjs/units/ui/undo-member-style.test.js) | 批次展开的明细行按正式撤销行排版：时间 + `AI助手批量` 标签 + 内容 `text-sm` + 「撤销这一条」、缩进+竖线；展开动画 0.12s、限高滚动、`@after-enter` 滚到顶（空间够不滚）、展示新→旧；变异反证多组 | 模板 + CSS + 纯函数真跑判据；11 条用例 |
| [`undo-keepalive-refresh.test.js`](../../../testjs/units/ui/undo-keepalive-refresh.test.js) | 设置页 KeepAlive 切回时静默全量重拉撤销列表（MCP/AI/他窗口外部写即时可见）：跳过首次、silent 不闪 loading、保滚动位置、`isConnected` 守卫；变异反证必红 | 源码接线判据；5 条用例 |
| [`undo-lazy-wiring.test.js`](../../../testjs/units/ui/undo-lazy-wiring.test.js) | 撤销列表分页懒加载 + 虚拟滚动接线：API 带 limit/offset、复用 nextPageState、首屏 50 + append 去重、scroll-end armed 去重、窗口切片 + 上下垫片 + ResizeObserver；变异反证必红 | 源码接线判据；6 条用例 |
| [`undo-virtual.test.js`](../../../testjs/units/ui/undo-virtual.test.js) | 撤销列表虚拟滚动窗口纯函数真跑：行高前缀和（实测 Map + 估算）、二分查找定位、窗口切片 + 上下垫片、小列表不启用、实测高行影响窗口；变异反证去 overscan 必红 | 抽真函数执行；6 条用例 |
| [`ai-rollback-batch-flip.test.js`](../../../testjs/units/ai/ai-rollback-batch-flip.test.js) | 消息回退三路径（回退/撤销回退/重做回退）统一走 `batchFlip`、mode 正确、`snap.undoIds` 只记实际翻转成功的 id、有跳过项弹窗告知；变异反证换回逐条必红 | 源码静态判据；5 条用例 |
| [`ai-exec-undo-origin.test.js`](../../../testjs/units/ai/ai-exec-undo-origin.test.js) | AI 提案写数据时撤销 spec 必须带 `origin`：逐项写入/doc/batch 全路径都带、后端 `writeWithUndo` 透传；漏带则同事务登记的撤销记录被判「手改」不折叠（用户实测 bug）；变异反证删 origin 必红 | 源码静态判据；4 条用例 |
| [`ai-mcp-single-change-source.test.js`](../../../testjs/units/ai/ai-mcp-single-change-source.test.js) | AI/MCP 单条改动来源：`sourceOfOrigin` 覆盖全部实际形态（32位hex→mcp / ai- 与 子agent→AI / op- 与空→手改），真库跑 MCP 单条 `confirm` 落 `source=mcp`；变异反证 hex 改判必红 | 真函数 + 真库 + 真 proposalExec；3 条用例 |
| [`ai-single-change-source.test.js`](../../../testjs/units/ai/ai-single-change-source.test.js) | AI 单条 `apply-batch` 带 origin 落 `source=ai_assistant`、不带落 manual（对照）；与静态判据互补，验「origin 带对后后端确实落对来源」 | 真 router + 真内存库；2 条用例 |
| [`import-undo-same-tx.test.js`](../../../testjs/units/backend/import-undo-same-tx.test.js) | 批量导入撤销同事务（V10-K03-01）：五个导入端点都 `takeUndoSpec` + `writeWithUndo` 同事务登记、响应带 `undoId`，前端四调用点把 undoId 透传给 `recordRowsBatchInsert` 跳过第二次 POST；真跑导入断言 undo_history 有记录 + 变异反证 | 真 router + 内存库 + 源码判据；5 条用例 |
| [`log-rotator.test.js`](../../../testjs/units/meta/log-rotator.test.js) | 日志体积收口（v6 · 1-1）：`rotateIfNeeded` 对不存在/未超限的文件不动，超限只留「提示行 + 最近尾部」且不整份读入内存；`appendWithRotation` 自动建目录、同一文件串行追加（20 行不乱序不丢行）、超限前先截断；接线判据锁 `backend.log` 建流与截断全程异步（不再有 `fs.appendFileSync`）、`inp.log` / `desktop-layer.log` 共用同一出口、运行期有 5 分钟低频巡检 | 临时目录；3 条用例 |
| [`secure-bridge.test.js`](../../../testjs/units/security/secure-bridge.test.js) | 安全通道握手报文桥（v6 · 2-19）：请求体只有 `{ pub }`、URL 固定指向后端握手端点；公钥形状非法时不发出任何请求；后端非 2xx、响应缺 `sessionId`、响应非 JSON 都必须报错；接线判据锁 `ipc-channels.json` 已登记、授权与 `get-master-key` **完全一致**、渲染层走 IPC 且保留纯浏览器下的 `fetch` 兜底、私钥从不导出 | 注入 fake `fetchImpl`；4 条用例 |
| [`photo-info-cache.test.js`](../../../testjs/units/album/photo-info-cache.test.js) | 相册「信息」缓存封顶（v6 · 1-4）：超过 200 条淘汰最久未使用、命中会刷新顺序；模块加载时已登记用户级清理（登出/换号后为空）；接线判据锁 `AlbumView` 不再自带无上限 `Map`、读写与卸载都走该模块 | 前端 ESM 动态 `import()`；3 条用例 |
| [`secure-channel-idle-sweep.test.js`](../../../testjs/units/desktop/secure-channel-idle-sweep.test.js) | 安全通道空闲清扫（v6 · 1-5）：`now` 可注入 → 推进到 TTL 之后会话必被清、未过期不动；清扫定时器幂等、`unref`（不拖住进程退出）、可停；接线判据锁「只有 `initMaster` 成功才启动」且握手/凭据路径上的兜底清扫仍在 | 真 `node:crypto` 生成公钥；3 条用例 |
| [`secure-response-serialize.test.js`](../../../testjs/units/security/secure-response-serialize.test.js) | 响应只序列化一次（v6 · 1-2）：加密分支信封与 `JSON.stringify({ d })` **逐字节一致**且不再经过 `res.json`；密文能被同一会话密钥解回原对象；非加密 / 豁免路径 / 会话失效仍走 `res.json` 原路；`no-store` 头保留 | 假 `req`/`res` + 真 seal/open；3 条用例 |
| [`lifecycle-resources.test.js`](../../../testjs/units/runtime/lifecycle-resources.test.js) | 定时器/监听器「创建处 = 销毁处」守卫（v6 · 1-11 + 1-13）：全量扫描 `src/**`，`setInterval` 必须有 `clearInterval` 或 `d.interval`；`window`/`document` 级 `addEventListener` 必须被移除、`.listen()`、`{ once: true }` 或 `{ signal }` 覆盖（元素级监听随元素销毁不计）；豁免表每项都必须仍需要豁免（防止过期白名单）；并用注入样本自证规则真的会判红 | 源码文本审计；4 条用例 |
| [`data-export-tables.test.js`](../../../testjs/units/storage/data-export-tables.test.js) | `/api/data/tables` 只计数不物化（v6 · 1-3）：内存库 + 真 router，插入 3 名学生 / 2 个活动后计数正确；用 SQL spy 断言整个 GET 期间**没有任何** `SELECT * FROM students\\|activities`、且确实走了 `COUNT(*)`；没有物理表的「应用设置」仍走 `build` 兜底；再按源码判据锁「除派生表外每张表都配了 count」 | 内存库 + `require.cache` 替换 `../db` + 真 HTTP；2 条用例 |
| [`pkg-size-probe.test.js`](../../../testjs/units/meta/pkg-size-probe.test.js) | 打包体积探针（v6 · 1-12）：`fmtBytes` 的 B/KB/MB 边界与异常值；分桶把 asar / 根依赖 / 作用域依赖 / 后端依赖 / 语言包 / 根目录二进制分开（resources 下的 ffmpeg 不混进主程序）；汇总同桶累加并按体积降序；`package.json` 的每个生产依赖都必须能 `require.resolve` | 纯函数 + 真实 package.json；4 条用例 |
| [`probe-gating.test.js`](../../../testjs/units/meta/probe-gating.test.js) | 探针闸门登记（X1-02）：`run-probes.cjs` 白名单里的脚本都必须真实存在；IPC 四件套（`ipc-guard` / `ipc-policy` / `ipc-usage` / `main-ipc-contract`）必须在白名单里，否则失败不会让 `npm test` 变红 | 纯静态解析白名单；2 条用例 |
| [`paths-root-probe.test.js`](../../../testjs/units/meta/paths-root-probe.test.js) | 测试自举路径（V9-T01-01/02）：`_paths.cjs` 找不到项目根时要把爬过的每一层都打出来并提示目录名大小写，`ROOT` 必须是 `realpath` 归一后的值；`_source-scan.cjs` 必须走 `_paths` 的单一根探测，不许自己按 `__dirname` 向上拼根 | 复制 `_paths.cjs` 到临时目录真跑抛错；4 条用例 + 两处变异反证 |
| [`get-share.test.js`](../../../testjs/units/backend/get-share.test.js) | 通用 GET 在途共享（v6 · 1-7）：同 key 并发只调一次底层请求且两个调用方拿同一份响应；成功后 TTL 内复用、过期重发；换号后旧响应 reject 成 `ERR_CANCELED` 且不写缓存；写操作 `markDirty` 只清缓存、不取消在途，写后新调用重新发请求；`keyOf` 只认普通 GET（写 / blob / `signal` / `__noShare` 均不共享）；条目超上限淘汰最旧；接线判据锁 `httpClient` 装适配器 + 登记换号清理 + 写成功 `markDirty` | 前端 ESM 动态 `import()` + 注入时钟/代次；7 条用例 |
| [`seat-daily-aggregate.test.js`](../../../testjs/units/seat/seat-daily-aggregate.test.js) | 座位账本 / 座位指数单遍结算（v6 · 1-9）：5 组确定性随机快照下，单遍合并结果与改造前「loadSeatLedger + seatIndexRows」两份遍历逐学生 `deepEqual`；账本不含今日、指数不含所选周之后（并集多拉的天数不能串口径）；`indexTo` 为空表示不设上限；`unionCutoff` 的 `''` 语义；接线判据锁 `SeatView` 只剩 1 处 `/seats/daily`、缓存命中 + 在途复用、旧的 `seatIndexDaily` 已移除 | 前端 ESM 动态 `import()`；5 条用例 |
| [`batch-delete.test.js`](../../../testjs/units/backend/batch-delete.test.js) | 批量删除端点（v6 · 1-8）：内存库 + 真 router，一次 `POST /batch-delete` 删 2 条并去重、position 重排连续；夹一个不存在的 id → 400 且合法那条也没被删（真事务回滚）；`minCount=1` 时删空 → 400 一行不掉；单条 `DELETE /:id` 仍可用；缺 ids / 全非法 id 直接拒绝；源码判据锁前端两处删除各只发 1 个 `batch-delete`、不再逐条 DELETE | 内存库 + `require.cache` 替换 `../db` + 真 HTTP；6 条用例 |
| [`startup-io.test.js`](../../../testjs/units/runtime/startup-io.test.js) | 启动期同步 IO 打点（v6 · 1-10）：`PERF_STARTUP` 未开时一个 fs 方法都不替换；开启后按方法计数且返回值/异常原样透传（计时不能改语义）；重复 `install` 不叠加；`summarize` 打印合计并把 mark 写进启动时间线；未安装时空转；接线判据锁 `main.js` 的安装早于首个同步 IO、`summarize` 早于 `report` | 注入假 fs；5 条用例 |
| [`deferred-route-gate.test.js`](../../../testjs/units/runtime/deferred-route-gate.test.js) | 让路链（`deferredLoaders`）的按需注册门卫：后端 listen 完立刻广播「就绪」，而这 15 个路由一个 tick 挂一个；重启时页面停在 /seats、/undo 上会立刻重拉数据，撞上还没挂上的前缀 → Express 默认 404，而 404 在客户端表示「接口不存在」不会重试，那块数据就一直是空的（实测座位表撤销状态连续 404）。守：每个步骤都登记前缀且与 `app.use` 一致、命中即挂载且不吞请求、前缀边界（`/api/undo` 不吃 `/api/undoable`）、登记函数幂等且挂完摘表 | 前端 ESM + AST；4 条用例 |
| [`dashboard-summary.test.js`](../../../testjs/units/seat/dashboard-summary.test.js) | 首屏 dashboard 摘要化（v6 · 2-1）：内存库 + 真 router 造 45 人 / 1000 条加减分 / 7 条班费 —— 响应里不再有全量 `scores`/`fees`、`students` 只剩 `id+姓名`；`summary` 的 Top4（含扣分转负、小组名）与班费三口径与改造前 `DashboardView` 的 computed 逐项一致；同数据量下整包 < 30KB（改造前 358.8KB）；并锁前端不再读 `d.scores`/`d.fees`、造数工具改读 `summary` | 内存库 + `require.cache` 替换 `../db` + 真 HTTP；4 条用例 |
| [`main-env.test.js`](../../../testjs/units/desktop/main-env.test.js) | 开发/打包模式判定唯一口径（v6 · 2-20）：Electron 45 下 `app.isPackaged` 在源码模式误报 true，用 `process.defaultApp` 纠正；三种组合（打包 / Electron45 源码 / 常规源码）逐一断言；`electron/main/*.js`（除 `main.env.js`）不得再出现 `app.isPackaged`；`main.*.js` 都从 `main.env` 取值、更新入口用 `isPackaged` 挡住开发环境 | 注入假 electron + 改写 `process.defaultApp`；5 条用例 |
| [`undo-sql-outlet.test.js`](../../../testjs/units/backend/undo-sql-outlet.test.js) | 撤销域的 SQL 出口（档 C · M12-B8）：`undo.*` 的 4 个文件都不许有 `db.prepare(`、不许持有 db；`undoStore` 必须承担记录表的插入与方向 CAS、每 key 淘汰；执行器的 8 个复合动作必须真的经 store。**这条判据锁的是双份口径**：同一条 `undo_history` 查询原先抄在入口与记录两处，一处改了另一处没改，表现是「面板里有记录、Ctrl+Z 说没有」 | 源码判据 |
| [`undo-replay-sanitize.test.js`](../../../testjs/units/backend/undo-replay-sanitize.test.js) | 撤销回放前按列级规则清洗脏值（X3-06）：`insertRow` / `updateRowById` / `setCellValue` 三条路径都对声明了规则的标量列过 `sanitizeField`（脏格式日期归一），无规则列与 JSON 列跳过（避免合法数字被 String 化、`[object Object]`），清洗抛错时保留原值——恢复语义优先，撤销按钮不能失效 | 内存库 |
| [`ai-subagent-live.test.js`](../../../testjs/units/ai/ai-subagent-live.test.js) | 子助手轨迹**实时下发**：一份轨迹源同时供增量事件与最终全量步骤使用，`done` 事件整体覆盖实时结构（不重复、不跳变）；缩进与聊天气泡的复制豁免不外溢。修的是「子助手做完才冒出来」 | 桩 `fetch` 跑真实 `consumeStream` + 前端 ESM |
| [`ai-tool-evidence.test.js`](../../../testjs/units/ai/ai-tool-evidence.test.js) | **AI 工具调用证据跨轮可见**：工具调用与 tool 角色结果原先只活在单次请求里，`loadConversationContext` 连 `process_json` 都没 `SELECT` → 下一轮模型不知道自己调过哪些工具。判据锁读回与收尾对账，并锁写入侧仍走 `aiConversationStore` | 内存库 + 真 router |
| [`album-grid-rows.test.js`](../../../testjs/units/album/album-grid-rows.test.js) | 相册「组内按行虚拟滚动」：A 行裁剪的算术（位置、切片、高度预留、边界）；B 接线（`AlbumView` 只渲染可见行、几何常量取自同一处，不再整组 `v-for`） | 纯函数 + 源码判据 |
| [`album-paging.test.js`](../../../testjs/units/album/album-paging.test.js) | 相册照片分页（v6 性能专题 · 2-23）：日期索引 `/:id/dates` 与「日期游标」分页；**全量与分页必须同源**（列与排序只有一份）；分页只对列表 opt-in（导出、删前快照、首页随机图仍要全量）；末尾一条 SQL 出口判据锁 `albumStore` | 内存库 + 真 router |
| [`album-photo-focus.test.js`](../../../testjs/units/album/album-photo-focus.test.js) | 首页配图点进相册的定位链路：`GET /random-photo/thumb` 的 `X-Photo-Id` → `/album?photo=<id>` → `GET /photo/:id/locate` 查到相册与日期 → 滚到那一天并打开查看器。锁「定位只读索引一行」，不 stat 源文件、不拉整册分页 | 内存库 + 真 router + 前端源码判据 |
| [`album-photo-pages.test.js`](../../../testjs/units/album/album-photo-pages.test.js) | 日期分页的纯逻辑：日期步进差一天会让同一页反复请求；锚点落在已加载组上会白拿整页；合并时连已加载组一起覆盖会让对象 URL 失效、画面闪白。另锁「组头张数取后端日期计数」与未知时间组永远在最后 | 纯函数 |
| [`album-random-thumb.test.js`](../../../testjs/units/album/album-random-thumb.test.js) | 首页随机配图接口：`exclude` 排掉当前张、排除后查不到要**退回不排除**（不能回 404，否则首页会清掉现有配图）；`X-Photo-Id` 随图带回；不再让前端遍历各相册拉全量列表 | 内存库 + 真 router |
| [`album-resize-throttle.test.js`](../../../testjs/units/album/album-resize-throttle.test.js) | 改窗口时不要反复掐断在途缩略图：`resizing` 安静窗口只冻结**视口重测**，布局本身照常跟随；否则每帧 abort 一次生成请求，越拖越卡 | 纯函数 + 源码判据 |
| [`album-scan-incremental-thumb.test.js`](../../../testjs/units/album/album-scan-incremental-thumb.test.js) | 两套刻意相反的语义（别合并）：增量「已有就跳过、只补丢的」按文件存在判定、不读内容；全量「无条件重建」是修坏图与刷缓存的唯一入口 | 内存库 + 临时目录 |
| [`album-scan-two-phase.test.js`](../../../testjs/units/album/album-scan-two-phase.test.js) | 全量扫描的**两阶段**：先建索引（stat + EXIF），再逐张生成缩略图；阶段名 `phase`（`index` / `thumb`），续扫分支不许覆盖 phase；直接调 `fullScan` 前必须先 `claimScanTask` | 内存库 |
| [`album-scan-status-failed.test.js`](../../../testjs/units/album/album-scan-status-failed.test.js) | 单文件 stat/EXIF/写库失败不再被 `catch(_)` 吞掉：扫描侧计 `failed` 并经进度回报，接口层 `GET /api/album/:id/status` 与 `/tasks` 必须带出（缺省 0），否则「跑完了」实际上少了几张也看不出来 | 真 Express 挂载 + 桩 `scanWorker.getActive`；3 条用例 |
| [`album-thumb-priority.test.js`](../../../testjs/units/album/album-thumb-priority.test.js) | 缩略图「插队」的粒度与中断：粒度是**行**（用户看到的这几行）而不是整天；新请求到达时旧请求 abort；重复 id 去重；断开立刻归还尚未开工的额度 | 纯函数 + 源码判据 |
| [`album-thumb-retry.test.js`](../../../testjs/units/album/album-thumb-retry.test.js) | 缩略图 404 **不等于**没图：前端按 `THUMB_RETRY_MAX` 退避重试并在 URL 上带 `&r=N`，否则 Vapor 下不碰 DOM，空白永不恢复；失败立刻盖占位层但**不用 `v-if` 移除** `img` | 纯函数 + 前端源码判据 |
| [`album-virtual-all.test.js`](../../../testjs/units/album/album-virtual-all.test.js) | 虚拟相册「整册全选」：前端只交 `all_from` + 排除集，由后端展开；锁排除生效、源相册不存在 404、虚拟相册取索引而不重复行、只从虚拟源移除索引 | 内存库 + 真 router |
| [`deferred-ipc-startup.test.js`](../../../testjs/units/desktop/deferred-ipc-startup.test.js) | 延迟 IPC 注册全局化，以及「低配模式」已删除的回归：真机 2 核 4GB 的 21 段 startup.log 证明按核数错峰无可测收益（开/关中位差 11ms，落在噪声内），模式连同开关与通道一起删掉，不许长回来 | 源码判据 + 启动时间线解析 |
| [`disk-usage.test.js`](../../../testjs/units/storage/disk-usage.test.js) | 性能面板「空间管理」的磁盘归账：A `classifyEntry` 纯函数（库 / 缩略图 / 上传 / 日志 / 其他）；B `scanDiskUsage` 真扫临时目录，七类字节数与合计；缩略图与日志目录在数据目录之外时补扫且不重复计 | 纯函数 + 临时目录 |
| [`fast-startup.test.js`](../../../testjs/units/runtime/fast-startup.test.js) | 「性能 → 快速启动」开关：`main.js` 必须在启动关键路径上**同步**读 localStorage（走接口会变成「先等一个接口才知道要不要等接口」），设置页负责写，默认开启；两处共用 `utils/fastStartup.js` 的 key | 源码判据 + 桩 localStorage |
| [`group-manage.test.js`](../../../testjs/units/student/group-manage.test.js) | 分组管理读写路径（档 C · M12-B1）：默认维度自动建且不重复、组数增减连带成员、**宿舍改组保留组 id 与成员**（全删重建会清空全班分配）、维度排序边界、成员增删改移与满员拒绝、智能分组写回、导入合并追加/跳过重名；末尾一条 SQL 出口判据 | 内存库 + 真 router |
| [`group-rename-batch.test.js`](../../../testjs/units/student/group-rename-batch.test.js) | 组名批量改名端点（P3-12）：一次请求改完全部、重复 id 去重、任一 id 不存在整批回滚、非法/空/超量 400、路由不被 `/groups/:id` 抢走；前端接线只发 1 个请求 | 内存库 + 真 router |
| [`leaves-paging.test.js`](../../../testjs/units/backend/leaves-paging.test.js) | 请假列表分页与「今日到班」范围：全量语义保留（挂件、导出、AI 工具依赖）；`hasMore` 用「多取一条」不跑 COUNT；`scope=today` 单独取「请假中 + 今天已返校」两类；末尾一条 SQL 出口判据锁 `leaveStore` | 内存库 + 真 router |
| [`leave-return-batch.test.js`](../../../testjs/units/duty/leave-return-batch.test.js) | 批量销假端点（P3-11）：一次请求写完全部 id、重复去重、缺失 id 只进 `missingIds`、非法/空/超量 400 不写库、单条端点保留、前端「全部销假」只发 1 个请求 | 内存库 + 真 router |
| [`live-blocks.test.js`](../../../testjs/units/backend/live-blocks.test.js) | AI 流式渲染分块（v6 性能专题 · 2-4）：原实现每跨一行就重跑整段 `marked.parse` + `DOMPurify.sanitize`（O(n²)，500 行时单次 47.9ms）。按块缓存后每块只算一次，判据锁「切块不改变渲染结果」 | 前端 ESM |
| [`mcp-forwarder-discovery.test.js`](../../../testjs/units/ai/mcp-forwarder-discovery.test.js) | MCP 转发器在后端端口顺延后怎么找到后端：候选顺序 `env CLASSNEST_MCP_URL` → `runtime-port.json` → 默认端口、同一地址不重复试连、文件半写入/损坏/缺失一律当没有；另有接线判据（主进程写文件、设置页传 `CLASSNEST_RUNTIME_FILE`、转发器不再顶层解析一次地址） | 纯函数 + 接线判据 |
| [`packaged-csp.test.js`](../../../testjs/units/desktop/packaged-csp.test.js) | 打包版 CSP 与构建产物内联脚本的对账：入口 CSS 的 `onload`、启动页脚本、PDF 字体子集化的 `wasm-unsafe-eval` 三类 hash 必须同时留在 `script-src`，且 style 标签要的 `unsafe-hashes` 不能删；改 CSP 就要重算 hash | 真实构建产物 + 源码对账 |
| [`ports-config.test.js`](../../../testjs/units/desktop/ports-config.test.js) | 端口单一口径的变异反证：`config/ports.json` 改一处，主进程代理 / 后端 fork / Vite 代理 / CSP / 渲染层媒体地址同时跟着变；环境变量覆盖与 `BACKEND_PORT > PORT` 优先级在子进程里重读配置验证；另测运行期顺延后 getter 与代理目标同步变化、dev 就绪判据能命中真实 `index.html` | 子进程重载配置 + 源码接线判据 |
| [`score-paging.test.js`](../../../testjs/units/student/score-paging.test.js) | 成绩列表分页与首页聚合：列表按页取、统计页签仍走全量（它要汇总而不是逐条）；首页摘要与旧 `computed` 逐项一致；分页只对列表 opt-in | 内存库 + 真 router |
| [`student-list-paging.test.js`](../../../testjs/units/student/student-list-paging.test.js) | 学生名单首屏分页（V9 · 5-5）：首屏 `limit=50` 且保留 `formal=1`，滚到底 offset 递增；导出/定位的全量请求不带 limit、补过全量后刷新不缩回第一页；`hasMore` 边界与全量模式恒 false；三条变异反证真改源码执行 | 纯函数真执行 + 变异反证 |
| [`leave-paging.test.js`](../../../testjs/units/student/leave-paging.test.js) | 请假记录游标分页：首屏 50 + scroll-end 追加、今日页/铃铛走 `scope=today` 独立小集合、统计/时间轴读独立全量快照；游标状态机与统计/时间轴派生纯函数真跑，变异反证 + 组件接线断言 | 纯函数真执行 + 变异反证 |
| [`fee-stats-backend.test.js`](../../../testjs/units/student/fee-stats-backend.test.js) | 班费统计走后端：真库验 `feeSummary` 聚合口径（支出记负、按月前缀），接线判据锁 `/fee-records/stats` 与前端三张卡改读聚合值且不再 reduce 已加载行、班费开分页并补齐导出/去重/定位；三条真源码变异反证 | 内存库真跑 + 源码判据 + 变异反证 |
| [`score-provisional.test.js`](../../../testjs/units/student/score-provisional.test.js) | 加分记录里的名册外姓名：允许直接写名字，由后端走与值日/座位/分组同一套 `provisionalStudents`（建 `is_provisional=1` 并回填 `student_id`）；转正只改状态位，引用不断 | 内存库 + 真 router |
| [`score-import-idempotency.test.js`](../../../testjs/units/student/score-import-idempotency.test.js) | 成绩导入幂等（F07-04）：同一份表重导 `alreadyImported` 不新建、回原结果供撤销；`force=true` 强制新建并更新批次；内容不同算另一份表；批次与写记录同事务（中途失败不留半条）；指纹稳定 hash（键序无关、内容变即变）；前端提示分支不登记撤销 + 「仍然新建」出口 | 内存库 + 真 router + 前端接线判据 |
| [`semester-crud.test.js`](../../../testjs/units/student/semester-crud.test.js) | 学期 CRUD 与「当前学期」镜像（档 C · M12-B4）：新增即当前且当前唯一、列表把空日期排最后、切换互斥、删当前自动补选、**只传 `semester_start` 不能清空 `end_date`**（结束日期是快照补存的上界）、旧库无 `is_current` 时回退最新；另含两条 SQL 出口判据 | 内存库 + 真 router |
| [`settings-view-ctx-binding.test.js`](../../../testjs/units/ui/settings-view-ctx-binding.test.js) | 设置页「模板绑定必须真的可见」：`SettingsView.vue` 把状态与方法拆在三个逻辑模块里经 `ctx` 袋互调，模板只认 `<script setup>` 的顶层绑定 —— **漏解构在 Vapor 下静默无反应**，判据逐个比对模板用到的名字与解构清单 | 源码判据 |
| [`text-head.test.js`](../../../testjs/units/storage/text-head.test.js) | AI 附件只读头部（v6 性能专题 · 2-12）：大文件只读 `maxChars*4` 字节（`bytesRead` 可证）、末尾不完整多字节序列被裁掉不产生 U+FFFD、空文件与纯 ASCII 边界、接线锁上传解析走 `readTextHead` | 临时文件 |
| [`thumb-purge.test.js`](../../../testjs/units/album/thumb-purge.test.js) | 「清理图片微缩图」：只删缩略图文件，索引（`album_photos` 行、`thumb_path`、`thumb_v`）一概不动；按库目录与旧扁平结构都要清；不存在的文件跳过不报错 | 临时目录 |
| [`thumb-sweep.test.js`](../../../testjs/units/album/thumb-sweep.test.js) | 「回收孤儿微缩图」：默认只读（只报数一个不删），`apply=true` 只删「确定没人引用」的 jpg —— 库能打开时按 `album_photos.id` 集合比对，无主账号目录与旧扁平残留单独判定，库打不开的 slug 整目录跳过 | 临时目录 |
| [`retention.test.js`](../../../testjs/units/backend/retention.test.js) | 账号数据管理保留策略：默认五类全永久、坏配置不意外开删、写策略只记偏好不删数据；回收站两类走当前班桶、按目录 `mtime`：预览只读、确定只清超期、不碰另一类、清空保留目录且符号链接不跟随不删除 | 内存库 + 临时目录；17 条用例 |
| [`retention-cross-class.test.js`](../../../testjs/units/backend/retention-cross-class.test.js) | 回收站七个文件出口按当前登录班分桶（V11-P-01）：跨班 key 的定位/预览/恢复一律 403，`list`/`stats`/`preview`/`clear`/`applyNow` 只作用本班桶；服务层与 express 路由真跑，三处变异反证（首段守卫、桶遍历、路由 slug） | 内存库 + 临时目录 + 真路由 + 变异反证 |
| [`account-level-aggregate.test.js`](../../../testjs/units/account/account-level-aggregate.test.js) | 账号级语义不能只看首班（V11-INCR-03/31/33）：隐私判定任一班即生效、改密/隐私开关逐班且先全解开再统一写、任一明文班按 plain 显示；多处变异反证 | 真跑账号层函数 + 依赖注入 + 变异反证 |
| [`security-level-multiclass.test.js`](../../../testjs/units/account/security-level-multiclass.test.js) | 切换安全等级作用于账号下所有班（V11-INCR-33）：真跑 express 路由断言 convertDbEncryption 逐班调用；变异反证改回单班必红 | 真路由 + 依赖注入 + 变异反证 |
| [`restore-ownership.test.js`](../../../testjs/units/account/restore-ownership.test.js) | 离线恢复判重核对班级归属（V11-Q-01）：同账号才走确认覆盖、他人账号命中直接拒绝并报出真实归属；变异反证 | 真跑判重函数 + 变异反证 |
| [`restore-account-id.test.js`](../../../testjs/units/backend/restore-account-id.test.js) | 离线恢复后的登录 userId（v11 · INCR-09）：原先在动数据前查 accounts、查不到就兜底成 1，本机已有别的账号时新账号 id 不是 1 → 会话绑到别人身上；真跑 dbManager 证明前提成立，并钉住路由「落库后回查 + 拿不到就报错」 | 真跑 dbManager + 接线判据 + 变异反证；3 条 |
| [`import-sanitize.test.js`](../../../testjs/units/backend/import-sanitize.test.js) | 请假/加分导入与手动录入共用列级清洗（V11-D-01/02）：零宽/控制字符被清、非法电话被拒；两处变异反证 | 真路由 + 内存库 + 变异反证 |
| [`conversation-shell-retention.test.js`](../../../testjs/units/backend/conversation-shell-retention.test.js) | AI 会话空壳纳入保留期（V9 · 5-6）：默认 forever 且写入路径 `autoClean` 不删；占用统计/明细只数无消息空壳；`deleteAll` 与 `applyNow` 都只清空壳，`ON DELETE CASCADE` 不会带走用户消息；变异反证真改源码抹掉 `SHELL_ONLY`，证明 4 个会话连 2 条消息一起被删正是所防的数据丢失 | 真库行为 + 真变异反证 |
| [`scan-worker-lock-ack.test.js`](../../../testjs/units/backend/scan-worker-lock-ack.test.js) | 锁库回执的真 IPC 往返（V9 · 2-3）：真 fork `worker.scan.js`，验 `lock → locked` 往返与非法 slug 拒绝；变异反证真改 worker 源码让它不发回执，等待方必须超时失败（防「消息发了但子进程没处理」） | 真子进程 IPC + 变异反证 |
| [`undo-retention.test.js`](../../../testjs/units/backend/undo-retention.test.js) | 撤销记录改为默认永久保留：写 60 条全留、超龄不自动删、retentionStore 的 undo kind 默认 forever 且用 ts 列判超期、key 仍是固定字面量；变异反证恢复每 key 50 条裁剪必红 | 内存库 + 真路由；5 条用例 |
| [`undo-paging.test.js`](../../../testjs/units/backend/undo-paging.test.js) | `GET /api/undo` 分页契约：传 limit 按 id DESC 取最新一页、多回 total/limit/offset；不传 limit 整表 id ASC 兼容；参数校验 400；变异反证改 ASC 必红 | 真内存库 + 真 HTTP；5 条用例 |
| [`viewer-pan.test.js`](../../../testjs/units/ui/viewer-pan.test.js) | 查看器「放大之后能拖动平移」：`translate` 必须在 `rotate` / `scale` 之前（写在后面位移会被倍率再乘一遍）；平移量夹在可露出余量内，缩小/转正/改窗口都要重新夹；旋转 90/270 时宽高互换 | 纯函数 + 前端 ESM |
| [`vite-outdir-empty.test.js`](../../../testjs/units/desktop/vite-outdir-empty.test.js) | 构建输出目录的「小批量清空」：Vite 自带的 `emptyOutDir` 是一次递归删除，`dist/assets` 上百文件时会撞上宿主环境的删目录失败；改为分批删并保留非构建产物 | 临时目录 |
| [`a11y-contract.test.js`](../../../testjs/units/ui/a11y-contract.test.js) | 可访问性回归（档 C-3）：Tabs / MediaViewer / ClippedText / AppSelect / ContextMenu / DialogShell / NotificationToast 的角色与键盘操作、表单可访问名、`div` 做链接、页面 `lang` | 前端 ESM + 从 `.vue` 抽函数体执行 |
| [`about-deps-inventory.test.js`](../../../testjs/units/meta/about-deps-inventory.test.js) | 关于页「使用的开源项目」清单完整性：新增运行时依赖必须进 `libGroups`，否则随包分发却缺许可证展示 | 读三份 `package.json`；纯函数 |
| [`add-action-route-scope.test.js`](../../../testjs/units/ui/add-action-route-scope.test.js) | 首页 `?action=add` 只在本页命中：KeepAlive 缓存页 `deactivated` 后 watcher 仍在，裸判 `action` 会同时打开别页新增弹窗 | 纯函数 + 7 页接线判据 |
| [`ai-egress.test.js`](../../../testjs/units/ai/ai-egress.test.js) | AI 出站地址白名单（N3-08 / v11 · R-01~R-04）：只放行 http/https、拒绝 `file:`/`ftp:`/云元数据，localhost / 局域网仍可用；IPv4-mapped（含 `::ffff:a9fe:a9fe` 十六进制写法）、NAT64、6to4 一律先归一成字节再判；临时白名单只在测试连接 / 发现模型时给，对话主路径拿不到；白名单域名解析到私网要留 warn | 纯函数 + 真跑 MockAgent + 接线判据；22 条 |
| [`ai-egress-lookup.test.js`](../../../testjs/units/ai/ai-egress-lookup.test.js) | 出站连接层 DNS 回调契约：undici 以 `all:true` 调 `lookup` 时必须回地址数组，否则 `ERR_INVALID_IP_ADDRESS` 让所有 AI 请求只报「fetch failed」；旧判据全注入 MockAgent dispatcher，恰好跳过这一层 | 本地 server 真跑 + 变异反证 + 组内私网地址安全反证；3 条 |
| [`atomic-write.test.js`](../../../testjs/units/backend/atomic-write.test.js) | 主进程配置/状态文件原子写（E01-05 / E02-01 / N3-15）：正常写入不残留临时文件、中途失败保留旧内容、异步版语义一致 | 临时目录 |
| [`cache-guards.test.js`](../../../testjs/units/runtime/cache-guards.test.js) | 缓存 / 代次 / 变更判据（B-7）：删当前会话作废在途、`useAccessLog`/`usePrivacyConfig`/`useSeatGrid` 代次、限流桶回收、列名缓存硬顶、ffmpeg 旧版本清理 | 源码结构 + 纯函数 |
| [`cadre-tab-no-flicker.test.js`](../../../testjs/units/student/cadre-tab-no-flicker.test.js) | 班干部 tab 来回切不闪空态：改用 `v-show` 保活（Vapor 下 KeepAlive 包 `v-if` 异步组件会崩），选中/折叠/滚动不丢、不重复拉取 | 源码文本判据 |
| [`ctx-shape.test.js`](../../../testjs/units/ui/ctx-shape.test.js) | `ctx` 共享上下文形状判据：全仓不得 `delete ctx.xxx` 或 `ctx[...]`（否则对象永久进入字典模式）；表格组件的 `ctx._` 运行时字段必须先在字面量 / 模块返回对象里声明，交互期不再新增键；附「扫到 0 个赋值即判据失效」自检 | 源码文本审计；3 条用例 |
| [`e2e-seat-score-undo.test.js`](../../../testjs/units/student/e2e-seat-score-undo.test.js) | 端到端流水线（真 HTTP）：排座 → 加分 → 改座位格 → 撤销 → 重做；守跨模块边界——撤销一格不误伤成绩/学生/其它格。两种变异反证通过 | 真内存库 + 3 路由 + fetch；1 条用例 |
| [`error-leak.test.js`](../../../testjs/units/backend/error-leak.test.js) | 5xx 不回传内部细节（N3-09）：4xx 保留业务文案，5xx 只回通用文案，原始 message 只进日志，例外需 `err.expose` | 纯函数 + 中间件 |
| [`route-error-boundary.test.js`](../../../testjs/units/backend/route-error-boundary.test.js) | 路由错误出口统一（v11 · D 类）：原生异常 500 通用文案、业务校验 400 原文案；真跑技能/活动/座位路由注入原生异常断言不泄漏，接线扫清 400 直出；两条变异反证 | 真路由 + 纯函数 + 变异反证；9 条 |
| [`register-confirm-rollback.test.js`](../../../testjs/units/account/register-confirm-rollback.test.js) | 注册确认失败必须撤掉刚建的班（v11 · D-03）：userRow 为空不再解引用，库/registry/accounts 一起回滚，同名可重注册；真跑 express 路由 + 变异反证 | 真路由 + 真 sqlite + 变异反证；3 条 |
| [`input-rules.test.js`](../../../testjs/units/backend/input-rules.test.js) | 入参与列级校验收口（v11 · F 类）：请求入口规则、cadres 列规则与职务树父引用、scrypt 参数上界、Windows 保留设备名；真跑规则函数 + 两条变异反证 | 纯函数真跑 + ESM 真跑 + 变异反证；8 条 |
| [`frontend-robustness.test.js`](../../../testjs/units/ui/frontend-robustness.test.js) | 前端单点健壮性（v11 · K 类）：安全存储读取、NaN 权重色、会话切换失败回滚、启动报错/脚本路径/横滚提示；真跑函数体 + 变异反证 | ESM 真跑 + 函数体真跑 + 变异反证；7 条 |
| [`sensitive-ref-clear.test.js`](../../../testjs/units/ui/sensitive-ref-clear.test.js) | 敏感 ref 统一清理（v11 · I 类）：恢复词/导出口令/新登录密码的清理由 clearRefs 单源提供，登录页与设置页所有出口复用；真跑 ESM + 抽函数体变异反证 + 接线扫 | ESM 真跑 + 变异反证 + 接线；4 条 |

| [`history-load-guard.test.js`](../../../testjs/units/backend/history-load-guard.test.js) | 历史 tab「数据已在就不再重复拉」：周列表为空 / 选中周失效 / 值日维度变了才拉；SeatView、DutyView 必须经该判定 | 纯函数 + 接线判据 |
| [`schedule-history-refresh.test.js`](../../../testjs/units/backend/schedule-history-refresh.test.js) | 历史课表刷新失败不许报「已刷新」（v11 · B-05）：周列表 500 / 快照 500 都要提示失败，只有真读到才报成功；周列表为空仍算成功但必须清掉旧快照 | 前端 ESM + 真 axios + 真 HTTP；3 条用例 |
| [`interaction-safety.test.js`](../../../testjs/units/ui/interaction-safety.test.js) | 交互安全接线（A-4）：破坏性动作必须经确认层、提交按钮必须绑在途态（F02-01/03/07/08/11、F06-10） | 源码结构断言 |
| [`settings-dialog-title.test.js`](../../../testjs/units/ui/settings-dialog-title.test.js) | 复用的设置弹窗标题带表名：座位设置 / 作息时间设置都由 `title` prop 给出，四个调用点分别传「实行表 / 模板表」；两条变异反证（标题写死 / 调用点传错表名）都必须红 | 源码接线 + 变异反证；3 条用例 |
| [`duty-capacity-todo.test.js`](../../../testjs/units/duty/duty-capacity-todo.test.js) | 值日位置不足：真 HTTP 验 `GET /api/duty/capacity` 单/双模式形状（列数 × 每项人数，与设置弹窗同口径）；接线守通知中心 `duty_shortage` 常驻待办（铃铛按 1 条）、去处理发意图弹值日设置、确认文案写明缺几人；三条变异反证（摘待办 / 去处理不发意图 / 容量不乘列数）都必须红 | 真 HTTP + 源码接线 + 变异反证；7 条用例 |
| [`ipc-coverage.test.js`](../../../testjs/units/desktop/ipc-coverage.test.js) | IPC 包装层覆盖（档 C-5）：`ipcMain.once` 也过守卫、preload 预取主密钥走白名单、widget 两条通道有第二道 sender 闸 | 静态形态 + 假 `ipcMain` |
| [`ipc-handler-contract.test.js`](../../../testjs/units/desktop/ipc-handler-contract.test.js) | 主进程 `IPC.handle` 统一错误出口（档 B-3 E01-03/X1-04）：例外白名单逐条写理由且不得留过期项 | 源码扫描 + 白名单对账 |
| [`native-context-menu.test.js`](../../../testjs/units/desktop/native-context-menu.test.js) | 原生右键菜单模板（v11 收尾）：项集合固定为撤销/重做/剪切/复制/粘贴/全选，`label` 必须全中文（role 默认文案跟系统语言走，打包机没中文包就是英文），且不得再出现链接相关的「在浏览器中打开 / 复制链接地址」（外链只走页面自己的 `openExternal`） | 前端 ESM 真跑 `buildNativeContextMenu()`；5 条 |
| [`installer-path-guard.test.js`](../../../testjs/units/desktop/installer-path-guard.test.js) | 安装器路径守卫与 CI 供应链（V11-F-01 / F-02 / F-04）：`IsUnsafeInstallDir` 挡盘根 / Windows / ProgramData / Program Files 根目录（默认子目录仍合法），`NextButtonClick` 先拦再同步，卸载侧 `IsProtectedDir` 不回退；CI 下载 Inno 安装器按官方 release digest 验 sha256，且必须先验后执行。八条变异反证逐项证明摘掉修复必红 | 结构检查器真跑；10 条用例 |
| [`lifecycle-cleanup.test.js`](../../../testjs/units/runtime/lifecycle-cleanup.test.js) | 资源 / 会话 / 监听器生命周期（B-2）：连接硬顶摘除即关、撤销 TTL、信道会话硬顶、扫描计数 TTL、登出销毁会话、弹窗 Esc、轮询与拖拽回收等 | 源码 + 行为 |
| [`scanworker-graceful-shutdown.test.js`](../../../testjs/units/runtime/scanworker-graceful-shutdown.test.js) | SIGTERM 优雅退出（V9-K01-05）：`shutdown()` 返回 Promise 等 worker 真 exit（或 2s 兜底强杀）才 resolve，SIGTERM 的 `finish()` 先 await 再 `process.exit(0)`，避免 worker 成孤儿继续扫库写库。`exit` 钩子里的同步 best-effort 调用保持不变 | `loadMutated` 真编译 + stub fork 假 child 时序断言 + 变异反证；4 条用例 |
| [`login-throttle.test.js`](../../../testjs/units/account/login-throttle.test.js) | 登录失败节流与 `/accounts` 频控（F06-01 / N3-02）：同账号 + IP 失败 5 次锁 30 秒、10 次锁 15 分钟，成功清零 | 纯函数，显式 `now` 推时间 |
| [`registry-parity.test.js`](../../../testjs/units/backend/registry-parity.test.js) | 注册表 / 名单对账（B-3）：凡是表名清单都必须落在 `tableRegistry` 的已知名字里；历史只读视图可查询 | 内存库 + 枚举 |
| [`front-back-constant-parity.test.js`](../../../testjs/units/ai/front-back-constant-parity.test.js) | 前后端 AI 常量一致性（v8 · 5-3 / Q4-01 缺口 ④⑥）的**行为测试**：把后端提案下发的每个可写表 / 设置项 key 喂给前端真实函数 `tableLabel` / `frontProposalHint`，断言显示的是后端给定中文名而非静默退回的英文 key。不比对清单键集——前端漏映射时行为失败，正是 Q3-01 的用户可见后果 | 前端 ESM 动态 `import()` 真跑函数 + 后端 `require` 取下发值；4 条用例 |
| [`ai-tool-single-source.test.js`](../../../testjs/units/ai/ai-tool-single-source.test.js) | AI 侧手抄镜像的单一来源（v11 · V9-I-31 / V9-I-75）：设置项的 enum 与两处散文（工具描述、系统提示）都从 `FRONT_SETTINGS` 生成，判据是「文案里必须原样含有生成结果」而不是比对两份手写清单；可读表的模型说明与人读标签合并成 `READ_TABLE_SPECS`，两个导出是它的派生视图；另钉死座位几何口径（走廊是真列、seats/types 同下标、0/1/2 与 mode 枚举、几何与权重必须同写）已进系统提示，避免 AI 再拿这些已定死的事反问老师 | 真加载 schema / constants / SYSTEM_PROMPT；8 条用例（含加项、塞幽灵表、摘 types 取值三处变异反证） |
| [`ai-dev-prompt.test.js`](../../../testjs/units/ai/ai-dev-prompt.test.js) | AI 开发提示词只在源码开发模式注入：无标志 / `'0'` / 任意非 `'1'` 值一律当生产版，打包运行时（`ELECTRON_RUN_AS_NODE=1`）即使标志被误设也不注入；`SYSTEM_PROMPT` 常量本身不含开发句。三处变异反证（删注入分支 / 把开发句塞回常量 / 摘掉打包双保险）都必须红 | 真跑 `buildSystemPrompt`（stub 记忆与脱敏）+ `loadMutated` 真编译变异源码；9 条用例 |
| [`text-file-decode.test.js`](../../../testjs/units/ai/text-file-decode.test.js) | AI 附件文本解码（5-7 残留）：真 import 前端纯函数 `decodeTextBuffer`，喂真实 UTF-8 / GBK 字节断言解码正确；变异反证真编译「删 GBK 回退 / 关 fatal」的源码，确认判据会红 | 前端 ESM 动态 `import()` 真跑 + data URL 编译变异源码；5 条用例 |
| [`subagent-tool-dispatch.test.js`](../../../testjs/units/ai/subagent-tool-dispatch.test.js) | 子助手工具白名单无幽灵工具（v8 · 5-4 / G9）的**行为测试**：真跑 `getSubagentTools()` 拿实际下发清单，断言白名单每个工具都被真的下发、且下发工具都过执行侧校验 | 真跑后端函数（fixture 注入主密钥）；2 条用例 |
| [`resource-bounds.test.js`](../../../testjs/units/backend/resource-bounds.test.js) | 资源上限 / 往返（B-4）：首屏聚合下推、访问时间线下推、解压闸、AI 上下文裁剪、排座 id 索引、点名并行 | 源码 + 行为 |
| [`export-filename-header.test.js`](../../../testjs/units/backend/export-filename-header.test.js) | 账号备份导出的 Content-Disposition ASCII 安全：中文用户名塞进 `filename="..."` 会让 Node 的 `setHeader` 抛 `ERR_INVALID_CHAR`，整个导出变 500（打包版复现）；中文名只放 RFC 5987 的 `filename*`，与 dataExport.js 口径一致 | 真起 Node HTTP 服务实测 setHeader 行为 + 真加载 account 路由 + 接线断言；4 条用例 |
| [`export-cleanup.test.js`](../../../testjs/units/backend/export-cleanup.test.js) | 导出 ZIP 临时目录孤儿清扫（V9-E01-01）：真造临时目录/时间戳，只删过期且符合命名规则的导出包，近似名与新文件不动；目录不存在/重复清扫幂等 | 真跑纯模块 + 变异反证 |
| [`security-transition.test.js`](../../../testjs/units/backend/security-transition.test.js) | 安全等级切换的意图标记：`begin` 用主密钥 AES-GCM 包住整份老状态快照（口令哈希/用户名不落明文）、新一轮先清旧完成标记、备份路径落在 core；密文损坏返回 null 不误回滚 | 固定临时 DATA_DIR 真跑模块 + 2 条变异反证（去加密、不清完成标记）；9 条用例 |
| [`security-rollback.test.js`](../../../testjs/units/backend/security-rollback.test.js) | 切换整笔回滚执行器：真建库 → 真改登记/两处密码哈希 → 真跑 rollback，断言库仍是合法 SQLite、登记与密码语义还原、标记清除；幂等（二次调用安全返回）；失败时保留意图供下次启动再试 | 真建临时库 + 显式 conn 写密码 + 2 条变异反证；5 条用例 |
| [`security-recovery.test.js`](../../../testjs/units/backend/security-recovery.test.js) | 启动自愈三分支：无意图不动作、有意图+完成标记只清备份、有意图无完成标记整笔回滚；接线断言 app.js 在 `startServer` 之前同步调用且异常不阻断启动 | 固定临时 DATA_DIR 真跑 sweep + 源码接线断言；4 条用例 |
| [`score-full-inflight.test.js`](../../../testjs/units/student/score-full-inflight.test.js) | 加分统计整表拉取的在途单飞：同一 mode 并发只发一次，`finally` 清槽可重试，`resetPaging` 不复用旧 Promise | 源码判据 |
| [`search-shortcut.test.js`](../../../testjs/units/backend/search-shortcut.test.js) | 全局搜索快捷键 Ctrl/Cmd+K 的纯判定与 `App.vue` 接线（不抢 Shift/Alt） | 纯函数 + 接线 |
| [`secure-no-token-plaintext.test.js`](../../../testjs/units/security/secure-no-token-plaintext.test.js) | 无登录态请求必须走明文：加密拦截器不得把无 token 的公开写请求封包，否则登录/注册/恢复等接口全部 401 | 纯函数 + 接线 |
| [`shape-errors.test.js`](../../../testjs/units/backend/shape-errors.test.js) | 响应形状 / 失败与空结果区分（B-5）：关联预览失败不当无关联、`DB_LOCKED`→401、不存在 id→404、座位快照带 `types` | 内存库 |
| [`export-password.test.js`](../../../testjs/units/backend/export-password.test.js) | 导出密码强制独立（X-04）：不回退登录密码、长句口令≥12 码点或短口令≥8 位含三类、不得与登录密码相同；两条变异反证 | 抽真函数 + 变异反证 |
| [`silent-failure.test.js`](../../../testjs/units/backend/silent-failure.test.js) | 静默失败 / 假成功（A-5）：失败必须可见反馈、不关闭弹窗、回传真实条数（E02-07 / F02-02/06/10 / K03-14） | 源码判据 |
| [`state-lifecycle.test.js`](../../../testjs/units/runtime/state-lifecycle.test.js) | 模块状态 / 用户级重置（B-6）：撤销状态换号复位、退出先收子进程、取消保留续扫断点、探活结果必判、活动加载只认最后一次等 | 源码 + 行为 |
| [`sweep-fixes-c2.test.js`](../../../testjs/units/runtime/sweep-fixes-c2.test.js) | 档 C-2 业务规则与算法单点：满组跨组交换兜底、空命题不误报、装饰字段保留、分组快照回填 `student_id`、课表几何越界、`restartWindow` 顺序、`ai.config` 双挂载 | 算法真跑 + 真内存库 |
| [`tab-chunk-split.test.js`](../../../testjs/units/ui/tab-chunk-split.test.js) | tab 内容分块（异步组件 + hover 预取）接线：两个分支都换子组件、`defineAsyncComponent` 包命名 loader、`tabCtx` 透传 | 源码文本判据 |
| [`tmp-sweep.test.js`](../../../testjs/units/storage/tmp-sweep.test.js) | 启动期回收崩溃遗留临时文件（P2-08）：四类位置（AI 附件 / 还原上传 / OCR 中转 / 解包目录），只删超龄孤儿 | 临时目录 |
| [`tx-boundaries.test.js`](../../../testjs/units/backend/tx-boundaries.test.js) | 事务边界（B-9）：活动导入同事务、模型插入后收敛 active、会话名单 tmp+rename、批量写逐项绑 `undoId` | 源码结构 + 行为 |
| [`write-with-undo.test.js`](../../../testjs/units/backend/write-with-undo.test.js) | 写与撤销登记同事务（V9-I-13）：`writeWithUndo` 写+登记回 `undoId`、失败整笔回滚、`_undoSpec` 保留字段不落库；真跑 EXPRESS 路由 + 无事务变异反证 | 真内存库 + 真 router + 真 HTTP |
| [`write-undo-second-post-fail.test.js`](../../../testjs/units/backend/write-undo-second-post-fail.test.js) | 验收①（V9 2-5）：真库注入「写入成功、第二次登记 POST 失败」，带 spec 的新模式撤销栈仍在、老两写模式则空 —— 证明记录来自同事务 | 真库 + 真 HTTP + 注入失败 |
| [`ai-batch-undo-same-tx.test.js`](../../../testjs/units/ai/ai-batch-undo-same-tx.test.js) | AI 写（`apply-batch` / `doc`）的撤销同事务：带 `_undoSpec` 时后端用写结果生成 payload 并登记、响应回 `undoId(s)`；单一 fixture 实例 | 真内存库 + 真 router |
| [`group-snapshot-same-tx.test.js`](../../../testjs/units/backend/group-snapshot-same-tx.test.js) | `group_snapshot` 写后补登记收口：`apply-grouping` 带 before spec，后端同事务用写后结构生成 after 并登记，撤销 payload 前后态正确 | 真内存库 + 真 router |
| [`group-structure-snapshot.test.js`](../../../testjs/units/backend/group-structure-snapshot.test.js) | `structureSnapshot` 与前端 `buildGroupSnapshot` 同构：字段一致、成员 id 保留、`sort_order` 按组内序号，才能被执行器按 id 回插 | 真内存库 |
| [`activity-countdown-undo-same-tx.test.js`](../../../testjs/units/backend/activity-countdown-undo-same-tx.test.js) | 活动/倒计时 PUT/DELETE 同事务（保留 404 语义）：带 spec 回 `undoId`、`changes===0` 不登记、无 spec 变异反证；守卫钉的 `changes===0→404` 复核 | 真内存库 + 真 router + 真 HTTP；7 条 |
| [`score-leave-undo-same-tx.test.js`](../../../testjs/units/backend/score-leave-undo-same-tx.test.js) | 成绩/请假 PUT/DELETE 同事务：`cell_update` 逐字段与 `row_delete` 整行 payload 按前端 spec 原样登记、404 不登记、无 spec 变异反证 | 真内存库 + 真 router + 真 HTTP；5 条 |
| [`seat-cell-undo-same-tx.test.js`](../../../testjs/units/seat/seat-cell-undo-same-tx.test.js) | 座位单格 PATCH 同事务：带 spec 回 `undoId`、`grid_cell` payload 原样保留、洞里塞人被拒不登记、几何（types/rows/cols）不动、无 spec 变异反证 | 真内存库 + 真 router + 真 HTTP；4 条 |
| [`group-dimension-settings-same-tx.test.js`](../../../testjs/units/student/group-dimension-settings-same-tx.test.js) | 899 维度设置：组名批量改 + 结构快照同事务 —— `groupRenames` 合进 dimensions PUT，撤销 `newValue` 是改名后组名；去掉改名则保留旧名（变异反证） | 真内存库 + 真 router + 真 HTTP；2 条 |
| [`chart-theme-follow.test.js`](../../../testjs/units/ui/chart-theme-follow.test.js) | AI 图表配色跟随主题/日夜间（v11 · A-01）：调色板从 CSS 变量摊平、读不到时保留旧值；观察点必须是 `<html>` 的 `data-theme`/`data-mode` 而不是主题 store（切主题走 View Transition，状态先变属性后落） | 前端 ESM（纯函数 + 注入假 Observer）；5 条用例 |
| [`password-reveal.test.js`](../../../testjs/units/ui/password-reveal.test.js) | 密码框「小眼睛」（`v-pwd`）：状态机 `nextPwdState` 与定位 `eyeOffset` 都是纯函数直接跑 —— 用布局值（offset/client）而不是 rect，弹窗入场 `transform: scale()` 期间量到的偏差不保留；父级不是定位元素时临时补 `position: relative`、卸载还原；限宽输入框不得把按钮挤出框外（写死 `right: 6px` 的场景必须红） | 前端 ESM 真跑纯函数 + 变异反证；7 条 |
| [`scrollbar-drag-instant.test.js`](../../../testjs/units/ui/scrollbar-drag-instant.test.js) | 滚动条拖动跟手：`setScrollTop` 必须把 `behavior` 显式设成 `instant`（旧写法直接赋 `scrollTop` 会红，变异反证）；`thumbTopFromPointer` 位移与鼠标 1:1、`scrollTopFromThumb` 按比例且 `maxTop=0` 不除零 | 前端 ESM 真跑纯函数 + 变异反证；7 条 |
| [`theme-contrast.test.js`](../../../testjs/units/ui/theme-contrast.test.js) | 主题文字对比度闸门（WCAG AAA 三级梯度）：7 个场景三档文字过 7:1 且梯度不塌，玻璃主题按滑块 0/40/100% 三档取最差值；色值从产品 CSS 现读、按 WCAG 公式实算；另守主题文件里用 `!important` 覆盖 `.text-*` 时也必须走 ink 档（v11 · B-03/B-04）| 读 CSS + 对比度实算；23 条 |
| [`theme-token-closure.test.js`](../../../testjs/units/ui/theme-token-closure.test.js) | 主题令牌闭环（V12-02/33/34）：三个导出弹窗 focus 不再写死近白（夜间浅字白底约 1.1:1）、glass2 夜间 `--g2-shadow-3` 引用的 `alpha-black-32/55` 必须定义、glass 危险菜单走 `--color-danger-ink`；CSS 变量表递归解析，未定义即红；三条变异反证 | 读文件 URL + 令牌递归解析；6 条用例 |
| [`history-week-refresh.test.js`](../../../testjs/units/ui/history-week-refresh.test.js) | 周记录删除后的跨页刷新闭环（V12-45/46）：值日/课表/座位三个弹窗删除成功必须 emit changed + 广播 dataChanged，失败都不发；三个数据页 `onDataChanged` 必须重拉历史周列表（设置页打开时宿主没有周下拉，只有广播能刷新 KeepAlive 后台页）；四条变异反证 | 抽 SFC 删除函数体真跑（注入假 axios/emit/广播）+ 接线守卫；11 条用例 |
| [`load-failure-visible.test.js`](../../../testjs/units/ui/load-failure-visible.test.js) | 加载失败必须可见（V12-21/22/24/25/28/30）：相册 `/dates` 失败不再并回「暂无匹配相册」、课表历史 watch 两条失败路径都提示、今日记录失败提示、补拉失败不导出截断文件、名册失败提示、撤销列表失败态区分空态；三条变异反证。DOM 联动类按 `@oracle` 代管为接线判据 | 接线守卫 + 抽函数体；8 条用例 |
| [`save-failure-rollback.test.js`](../../../testjs/units/ui/save-failure-rollback.test.js) | 保存失败必须回滚、不留假成功/孤儿撤销（V12-23/26/27）：课表导入失败回滚 target、座位权重编辑/移动行/交换列/算法四处先 saveWeight 成功再登记撤销与报成功；三条变异反证 | 抽真函数体 new Function 执行 + 注入假 saver/undo/notify；7 条用例 |
| [`undo-spec-wiring.test.js`](../../../testjs/units/ui/undo-spec-wiring.test.js) | 写路径同事务登记撤销（V12-19）：倒计时改/删、收费增/删、请假两处新增都随请求下发 `_undoSpec` 并读回 `undoId`（后端 takeUndoSpec + writeWithUndo 已支持），不再退化成二次 POST；逐对核对请求与 recordRow* 并配变异反证 | 抽函数体 + 接线守卫；4 条用例 |
| [`dead-code-boundary.test.js`](../../../testjs/units/ui/dead-code-boundary.test.js) | 死代码与边界清理（V12-13/14/15/16/17/18）：班干部树裸 children 访问与未用拖拽函数、reset 死三元、switchOnly 回车误发 confirm、swap-flip 缺 transitionend 兜底、cleanNote 残留单星号、未知保留期回落「永久」；纯函数真 import + 接线守卫 + 变异反证 | ESM 真跑 + 抽函数体；9 条用例 |
| [`sensitive-cleanup.test.js`](../../../testjs/units/ui/sensitive-cleanup.test.js) | 敏感出口清理与混合隐私态恢复入口（V12-20/29）：抄写取消与 setpass 失败都清口令/恢复词；`openLocalRecover` 按 classSecurity 逐班判定，混合态不再被账号级 privacy 一刀切拦死（privacy 库无主密钥包裹、其余档可 db-recover）；抽函数体三档真跑 + 变异反证 | 抽函数体 + 接线守卫；5 条用例 |
| [`setup-preview-guard.test.js`](../../../testjs/units/ui/setup-preview-guard.test.js) | 浏览器 dev 预览路径兜底（V12-31）：Setup 的 `window.electron` 缺失时 `onMounted` 不抛、跳过 IPC 订阅且 warmup/目录/主题加载照常，有 electron 时订阅一次并通知就绪；变异把 `if (api)` 改成 `if (true)` 必红 | 抽 onMounted 回调体真跑（注入假 window/loader/themeStore）+ 接线守卫；4 条用例 |
| [`seat-refresh-failure.test.js`](../../../testjs/units/ui/seat-refresh-failure.test.js) | 座位页五条刷新路径失败不弹「已刷新」（V12-03）：底层 load 吞错只置错误态，五条包装改查 activeError/masterError/weightError/seatIndexError/historyLoadError，失败只报失败、成功才报成功；变异恢复无条件 notifySuccess 必红 | 抽五条 refresh 函数体真跑（注入假 load 与错误态 ref）+ 接线守卫；11 条用例 |
| [`widget-layout.test.js`](../../../testjs/units/ui/widget-layout.test.js) | 工具箱「图标 + 面板」联合限位：面板预留区与 CSS 定位 / 主进程窗口尺寸同源；四角贴边选得出放得下面板的方向，四向都不够时把图标挪到最近可行位置；组件接线判据 + 变异反证 | 前端 ESM 动态 `import()` + 读 CSS 实算；7 条 |
| [`button-swap-width.test.js`](../../../testjs/units/ui/button-swap-width.test.js) | 文案切换时按钮宽度平滑过渡（公用 `useButtonSwapWidth`）：canvas 量两段文案 → 写死 width + inline transition（CSS 不能 transition `width:auto`）；ExportExcel 「导出 ↔ 导出中 N%」与数据管理「全部导出 ↔ 导出筛选的 N 张」都接上、不留重复实现；变异反证摘接线必红 | 前端 ESM 真跑 composable + 源码接线判据；6 条用例 |

新增：在 `units/` 建 `*.test.js`，用 `node:test` 的 `test()` 编写，无需改配置。

---

## 注意事项

- **分层不要混写**：纯算法留在本层；组件行为语义放 [behavior.md](./behavior.md)，HTTP ↔ 前后端链路放 [smoke.md](./smoke.md)。
- **不碰真实数据**：本层只用内存库、连接桩与纯函数；需要启动真实后端或真实 `DATA_DIR`（数据目录）的用例不属于这一层。
- **`_vue-loader.cjs` 不是用例**：它是加载 `.vue` 单文件组件的辅助（编译模板后交给 ESM 动态 `import()`），供需要真跑组件脚本的用例复用；新增这类辅助仍沿用 `_` 前缀。

---
| [`mcp-error-redaction.test.js`](../../../testjs/units/ai/mcp-error-redaction.test.js) | MCP 外部错误文案统一脱敏（V9-K02-01）：server 与 stdio 转发器共用 `publicToolError`，SQL / 路径不进响应 | 真跑共享函数 + 接线判据 |
| [`mcp-pending-guard.test.js`](../../../testjs/units/ai/mcp-pending-guard.test.js) | MCP 提案积压原子守卫（V9-I-05/06）：create 内同步计数，并发都过闸门时仍能拦住第 31 条 | 真库 + 行为 |
| [`student-candidate-filter.test.js`](../../../testjs/units/ui/student-candidate-filter.test.js) | 学生候选下拉统一口径（V9-I-11/12）：归一化 + 拼音，四处下拉共用 `studentCandidateHit` | 真跑共享函数 + 接线判据 |
| [`v11201-mnemonic-rewrap.test.js`](../../../testjs/units/account/v11201-mnemonic-rewrap.test.js) | 恢复词改密断（V11.2-01）：多班隐私账号用恢复词/记忆钥匙改密时，非首班缺内存钥匙导致「密码错误」。修法是 `rewrapPassword` 加 mnemonic 入参逐班兜底解锁（两阶段写不变）、恢复词登录时 `unlockAllPrivacyWithMnemonic` 逐班把钥匙装内存。两入口路由接线 + 逐班兜底 + 变异反证 | 抽真函数 + 依赖注入 + 变异反证；8 条用例 |
| [`score-group-name-length.test.js`](../../../testjs/units/student/score-group-name-length.test.js) | 加分组名三条写入口径统一（V11.2-07）：单条录入静默截断 50 / 编辑无上限 / 导入上限 10000 导致同名归集对不上。三条统一 `strictShortName`（>50 抛 400），真挂路由验单条与编辑、导入接线旁证 + 变异反证 | 真 express 路由 + 真库 + 变异反证；4 条用例 |
| [`route-error-leak.test.js`](../../../testjs/units/backend/route-error-leak.test.js) | 路由 catch 不泄漏内部错误（V12-09）：`/db-encryption` 的 NDJSON done 帧原先直回 `err.message`（SQL / 路径 / 堆栈都回给前端）；改为 `userError` 脱敏 + `console.error` 只进日志；变异改回直回必红 | 抽真 catch 体 new Function 执行 + 注入假 write/console；2 条用例 |
| [`ai-restore-lock-client-error.test.js`](../../../testjs/units/ai/ai-restore-lock-client-error.test.js) | 快照还原并发守卫的错误码（V11.2-05）：扫描子进程未确认停止此前抛普通 Error 被 sendError 当 500 通用文案吞掉 reason，改抛 clientError(400) 让原因回前端 | 抽守卫分支真跑 + 变异反证；2 条用例 |
| [`settings-class-security.test.js`](../../../testjs/units/ui/settings-class-security.test.js) | 设置页按班说清安全态（V11.2-08/09）：明文聚合时列出哪几个班明文、privacy 混合态不一刀切说「只能恢复词找回」。后端 listClasses 回 encrypted、前端两个 computed 按班标注 | 真跑函数 + 变异反证；5 条用例 |
| [`theme-glass2-select-menu.test.js`](../../../testjs/units/ui/theme-glass2-select-menu.test.js) | glass2 下拉菜单可读性：日间钉在 `--alpha-white-92`（≥0.9）、夜间深玻璃（≥0.85），不得复用随「组件透明玻璃层」滑块变透的面板色令牌；防的是「源码修了但安装版没重新打包」之外，规则本身被改回去 | 读 CSS 解令牌 + 变异反证；4 条用例 |
| [`search-row-animation.test.js`](../../../testjs/units/ui/search-row-animation.test.js) | 搜索结果行逐条错开浮入的「每次搜索都从头播」：`replayCssAnimations` 只把同名 CSSAnimation 的 `currentTime` 拨回 0（不碰 transition、不重建 DOM）；全局搜索 / 设置搜索都要在 `nextTick` 后回放，`:key` 仍只用稳定 id；变异反证去掉过滤或回放调用必红 | 真跑工具函数 + 源码接线判据；4 条用例 |
| [`theme-sticky-header.test.js`](../../../testjs/units/ui/theme-sticky-header.test.js) | 列表表格首行吸顶：glass2 的 `table{overflow:hidden}` 让 `<table>` 自成滚动容器、`thead th` 的 sticky 失效（glass 早有例外、glass2 漏了）；守 `.table-scroll-wrapper > table{overflow:visible}`。网状表格按决定不改；另守 glass2 底部渐隐雾面条隐藏（滚动会跑上去、夜间像荧光） | 读 CSS + 变异反证；5 条用例 |
| [`theme-toolbar-night.test.js`](../../../testjs/units/ui/theme-toolbar-night.test.js) | glass2 夜间工具栏配色一致性：bg-warning（导入/导出）、bg-primary（添加学生）被 A9b 悬浮冻结规则钉成实心亮色，与同排 .btn-search 深琥珀不统一；补夜间半透明配方（同 glass 主题）；「更多操作」下拉浮层改深玻璃而非白底 | 读 CSS + 变异反证；5 条用例 |
| [`ai-floating-resize.test.js`](../../../testjs/units/ui/ai-floating-resize.test.js) | AI 助手悬浮窗边缘缩放与提案展示：真跑 `resizePanelRect` 的四边/四角/最小尺寸/视口边界，变异体摘掉左缘分支必须红；接线守 App 八个手柄与监听器撤销、主窗口提案浮层高度自适应内容、上限约 30rem（不能写固定 height，一行表格也必须矮；悬浮窗仍 16rem）+内容独立滚动、只读表格最小宽度触发横向滚动、提案表格通过 `hideFilter` 关闭列头搜索；变异体退回 28rem / 摘掉关闭搜索都必须红 | 真跑 ESM 工具 + 源码接线判据；6 条用例 |
| [`ai-composer-input.test.js`](../../../testjs/units/ui/ai-composer-input.test.js) | AI 输入框自动长高 + 附件长在输入框里：真跑 `composerHeight.js` 的四行上限公式与 `fitComposerHeight`（一行起步 / 四行封顶 / 第五行标 overflow / 空内容不压没），变异反证钉住上限行数与 overflow 标记；接线守输入框挂公共 `.anim-height`、量高度走镜像 textarea（不许把真元素设 `height:auto`：过渡起点会被改成内容高度、1→2 行不产生动画，压到 0 量还会把 scrollTop 打回顶部）、镜像的隐藏样式必须内联（scoped 命中不了 JS 创建的节点，漏了会多出「第二个输入框」）、高度变化中关滚动条、窗口变宽变窄重算；附件行与 textarea 同处 `.composer-field` 一个边框（内层 textarea 的皮肤在**非 scoped** 块里剥掉，重复类名抬特异性才压得过主题的 !important）、文件名前置省略号（外层 rtl + 内层强制 LTR）、下载/删除按钮、单击预览三档（图片进媒体查看器、PDF/文本进内置灯箱、Office 给「无法预览」提示）、空输入框退格删附件、拖文件进框即附件 | 真跑 ESM 纯函数 + 源码接线判据；12 条用例 |
| [`ai-thinking-scroll-collapse.test.js`](../../../testjs/units/ui/ai-thinking-scroll-collapse.test.js) | AI 思考链的「跟滚 + 公用折叠动画」：真跑 `scrollFollow.js` 的 `isNearBottom` / `resolveStick` —— 贴底才跟随、用户上滑即停、滑回底部恢复、历史消息永不自动滚，且**长高阶段不能拿实时距离判定**（否则第一帧就断跟随），变异体改回实时距离必红；另守 `v-follow-scroll` 注册与三处限高小窗接线、`.ai-inline-scroll` 的 `overflow-anchor: none`、思考链五处展开/收起都走 `anim-collapse` 且都带 inner 层；`autoOpenProcess` 真跑「正文已开始 / 用户手动收起后不再弹开」，守回复末尾不再「展开又关闭」的闪动 | 真跑 ESM 纯函数 + 抽函数体真跑 + 源码接线判据；11 条用例 |
| [`doc-proposal-preview.test.js`](../../../testjs/units/ai/doc-proposal-preview.test.js) | doc 类写入提案预览不再整块 JSON.stringify：`buildDocPreviewRows` 真跑按模式展开 settings 的旧值→新值、JSON 文本与姓名数组；`selectBatchGridDocOps` 真跑只挑网格家族的 doc op，排除 `duty_settings` 与行式 op；`displayProposalField` 真跑把 `包含这一天` 的 1/0、true/false 转成是/否且不动普通字段；`buildBatchUpdateTable` 真跑把逐记录 diff 转成变更字段并集列 + 记录行，布尔字段同样转是/否；`buildBatchOpTables` 真跑把跨表 op 按表拆成三张表数据，并钉住 `update` 读顶层 `changes`；七个变异体（去掉模式判定 / 去掉 `action:'doc'` 判定 / 摘掉布尔字段清单 / 摘掉列并集 / update 改回读 `data.changes` / 跨表只取新值丢掉旧行 / 删除提案摘掉 before）都必须红；接线守提案表走展开函数、批量网格 op 交给 `AiGridPreview` 且不重复进摘要、跨表每个表组各自一个 `DynamicTable`、新增/修改/批量/差异都过布尔转译，批量修改和跨表 update 都用 `DynamicTable` 的 `batchDiffCell` 插槽显示划线旧值 → 新值并高亮，后端跨表 delete/update 提案带完整 `before` 与 `diff`；另钉死三张提案表都用 DynamicTable 的 `fit-content` 按内容自然长、超过 320px 才滚动，不按行数写死高度也不传 0（传 0 会把容器压成 0px，表格整块消失） | 真跑 ESM 工具 + 源码接线判据；19 条用例 |
| [`ai-mcp-changes-visible.test.js`](../../../testjs/units/ai/ai-mcp-changes-visible.test.js) | `list_changes` 要看得见 MCP 通道写入，但不给撤销权：store 拆出 `listVisibleRows`（ai_assistant + mcp）与只认 AI 的 `listAiRows`，展示层标 `source`/`undoable`，撤销链仍不碰 mcp；真跑路由 + 变异反证 | 真内存库 + 真路由 + 变异反证；6 条用例 |
| [`ai-widget-field-denylist.test.js`](../../../testjs/units/ai/ai-widget-field-denylist.test.js) | AI 可写字段的字段级黑名单（P0-1）：表级白名单放开 `widget_settings` 后，`note_save_path` / `screenshot_save_path` / `desktop_apps` 会在提案阶段与 `POST /api/ai/doc` 落库阶段各挡一次，`class_info` 等同类字段仍可写；两处守卫任一摘掉必红 | 常量真跑 + 路由接线 + 变异反证；4 条用例 |
| [`album-ruler-label.test.js`](../../../testjs/units/album/album-ruler-label.test.js) | 年份尺轴标换行口径：四位年份「2026」保持一行，汉字标签「未知时间」折两行；规则放 `AlbumYearRuler.math.js` 与组件共用，避免测试写对组件仍旧逻辑 | 前端 ESM 真跑纯函数 + 组件接线；5 条用例 |
| [`undo-insert-position.test.js`](../../../testjs/units/backend/undo-insert-position.test.js) | 撤销快照必须记住服务端分配的 `position`：`insertRow` 回传真实槽位进 `row_insert` payload，撤销回放按该槽位插回不漂到 SQLite `DEFAULT 1`；去掉 `buildPayload` 的 position 必红 | 真路由 + 真撤销回放 + 变异反证；3 条用例 |
| [`widget-settings-bool.test.js`](../../../testjs/units/backend/widget-settings-bool.test.js) | 设置 PUT 的 bool 统一走 `normBool`：字符串 `"0"` / `"false"` 落 0，`true` / `"true"` 落 1，非法值 400 且不落库；换回 `x ? 1 : 0` 会让「关掉工具箱」刷新后弹回 | 真路由 + 源码接线 + 变异反证；4 条用例 |
| [`cadre-tree-drag.test.js`](../../../testjs/units/student/cadre-tree-drag.test.js) | 班干部职务树指针拖拽：块级 `measurePitch`（相邻块 top 差，不是行高）、带死区的 `insertIndexAt`、块铺开与落点 payload 全部真跑；变异体改坏算法必红，另钉手柄走指针拖拽、块标记在位 | 前端 ESM 真跑纯函数 + 变异反证 + 组件接线；9 条用例 |
| [`zip-store.test.js`](../../../testjs/units/ui/zip-store.test.js) | 渲染层最小 zip 写入器（`utils/zipStore.js`）：AI 一回合导出多个文件时打成一个包一次保存。用后端已有的 yauzl 真解压读回条目名与内容（中文名靠 0x0800 标志位，不能乱码）、同名条目自动加序号（包里出现两个同名条目 = 解压时后者覆盖前者，静默丢文件）、空列表直接报错；中央目录的 CRC-32 与 node 自带 `zlib.crc32` 独立实现对账；变异反证改坏中央目录签名，解压器必须拒绝打开 | 真跑 ESM 工具 + 真解压器读回 + 变异反证；5 条用例 |
| [`dedupe-selection-sync.test.js`](../../../testjs/units/ui/dedupe-selection-sync.test.js) | 去重弹窗「已选 N 行」必须和复选框一致：`DynamicTable` 暴露 `setSelection(keys)` 写内部 ref，弹窗改调方法；原来给实例赋未暴露的 `selectedRowKeys` 会出现计数 50 行、复选框一个没勾 | 抽函数体真跑 + 源码接线判据；9 条用例 |
| [`import-preview-no-add-row.test.js`](../../../testjs/units/ui/import-preview-no-add-row.test.js) | 导入预览表不显示「＋ 点击添加一行」：文件里的行才是导入来源，手动加行不参与合并保存；接线守 `ImportExcel` 的 `DynamicTable` 传 `hideAddRow` | 静态接线判据；3 条用例 |
| [`opacity-clamp.test.js`](../../../testjs/units/ui/opacity-clamp.test.js) | 透明度三入口共用 `clampNumSetting`：越界夹回 [0,1]、0/1 端点保留、非数值回落默认；启动读取 / store setter / AI 执行三处都过闸，任一处摘掉必红（AI 传 1.5 曾把遮罩写全遮） | 纯函数真跑 + 源码接线 + 变异反证；5 条用例 |
| [`ai-data-changed.test.js`](../../../testjs/units/ai/ai-data-changed.test.js) | AI 写入后页面必须自动重拉：真跑 `domainsForProposal` 的表→域映射（批量按 op 去重、整库还原 `'*'`）、`shouldRefresh` 域过滤与 `dispatchDataChanged` 的 `CustomEvent.detail`；接线守 aiExec 成功/部分失败两条路径都在发反馈前广播、`useUndoShortcut` 挂载订阅且取消激活不摘、九个业务页都声明域并给 `onDataChanged`；三条变异反证（摘广播 / 摘订阅 / 摘课表回调）都必须红 | 真跑 ESM 纯函数 + 源码接线 + 变异反证；10 条用例 |
| [`seat-capacity-confirm.test.js`](../../../testjs/units/seat/seat-capacity-confirm.test.js) | 座位不足从硬拦截改成确认后放行 + 持续提醒：真跑 `GET /api/seats/capacity`、无凭证 400 / 匹配凭证 200 / 旧数字不认；`forceHole` 真跑占用格清空 + 挖洞；接线守指定确认文案、`useSeatGrid` 把 `usable/students` 凭证带到 PUT、通知中心常驻 `seat_shortage` 待办（铃铛按 1 条问题算）且接 AI `data-changed` 刷新；四条变异反证（去凭证判定 / 退回硬拦 / 去凭证传递 / 去待办）都必须红 | 真 HTTP + 真 ESM 纯函数 + 源码接线 + 变异反证；10 条用例 |
| [`table-filter-search.test.js`](../../../testjs/units/ui/table-filter-search.test.js) | 表头筛选「搜索即筛选」：真跑 `DynamicTable.filterMatch.js` 的纯函数（搜索关键字与勾选集按列叠加、关面板不清空、值列表与表格一致、大小写不敏感、多列 AND），接线守关键字按列存 Map、`closeFilter` 不清空 | 真跑 ESM 纯函数 + 源码接线判据；6 条用例 |
| [`sync-student-names.test.js`](../../../testjs/units/student/sync-student-names.test.js) | 名册外姓名同步吃 Set：`extractNamesFromRows` 返回 Set 时 `syncStudentNames` 用 `Array.from` 兼容，真跑注入假 axios 验解析新名字并刷新通知 | 真跑 ESM + 假 axios；行为判据 |
| [`seat-draft-split.test.js`](../../../testjs/units/seat/seat-draft-split.test.js) | 智能排表草稿按目标表拆两份：真 HTTP 验证 `PUT/GET/DELETE /draft` 与 `?target=master` 互不干扰，后端白名单/视图/AI 可读名单一处不缺；接线守前端 `useSeatDraft` 按 active/master 分桶、弹窗按 `arrangeTarget` 读写；三条变异反证（去 `?target` / 弹窗不传 target / 后端退回单槽位）都必须红 | 真 HTTP + 源码接线 + 变异反证；6 条用例 |
| [`seat-geometry-independent.test.js`](../../../testjs/units/seat/seat-geometry-independent.test.js) | 临时表 / 模板表几何独立：设置只写目标表且容量确认只对临时表、插删走廊只写右键菜单所在那张表（单笔撤销，不再跨表批次）、启动不再以临时表为准统一模板、权重固定绑临时表不随视图切换；四条变异反证（恢复启动统一 / 设置写回两张 / 权重跟随视图 / 插行并发两表）都必须红 | 源码接线 + 变异反证；5 条用例 |
| [`seat-apply-master-capacity.test.js`](../../../testjs/units/seat/seat-apply-master-capacity.test.js) | 从模板导入到实行表也要过容量守卫：真 HTTP 验证 `GET /capacity?target=master` 现算模板容量、无凭证 400 且整单回滚、伪造凭证不认 / 匹配凭证 200 落库、够坐不误拦、整表覆盖不看旧表（模板比当前多 1 座仍拦）、凭证只豁免容量（脏模板走廊有人照样 400）；接线守后端覆盖专用守卫 + `validateRow`、前端确认框文案与 `_capacityAck`；六条变异反证（摘守卫 / 去凭证 / 去 target 分流 / 退回旧守卫 / 前端去凭证 / 去文案）都必须红 | 真 HTTP + 源码接线 + 变异反证；10 条用例 |
| [`group-capacity-guard.test.js`](../../../testjs/units/student/group-capacity-guard.test.js) | 分组容量：提醒与写回校验各管各的。容量口径收在 `groupDim.capacityOf`（实际组数 × 每组上限）；真 HTTP 验 `/capacity` 两种形状、容量不足但每组合规照常写回、超上限一律 400（带 `_capacityAck` 也不放行）、缺口提醒不随写回消失；两条变异反证（摘单组上限 / 容量不乘组数）都必须红 | 真 HTTP + 变异反证；6 条用例 |
| [`group-capacity-todo.test.js`](../../../testjs/units/student/group-capacity-todo.test.js) | 分组容量不足的落选告知与常驻提醒：真跑通知中心 `group_shortage` 待办（铃铛按 1 条问题算）与 `requestGroupSettings` 消费游标；真跑 `capacityShortage`/`capacityNoticeMessage` 与首次排表按钮逻辑（容量不足先弹提示、确认后才生成预览，容量够/没设每组人数/换一换都不弹）；接线守 App 先发意图再跳分组页、设置弹窗容量不足只提示不拦保存、全程不带放行凭证；四条变异反证（摘待办 / 不传每组人数 / 去意图 / 去掉首次提示）都必须红 | 真跑 ESM 模块 + 源码接线 + 变异反证；10 条用例 |
| [`activity-timeline-search.test.js`](../../../testjs/units/ui/activity-timeline-search.test.js) | 活动时间轴与设置搜索同款交互：活动页搜索占位文案、固定窗格、逐条浮入回放；「查看相册」按活动日期定位（`goAlbum` 取 `时间` 前 10 位跳 `/album?date=`，日期缺失不乱跳），`pickAlbumForDate` 以当前相册优先找含那天的相册；三处变异反证必红 | 抽函数体真跑 + 源码接线 + 变异反证；8 条用例 |
| [`capacity-prompt-consistency.test.js`](../../../testjs/units/ui/capacity-prompt-consistency.test.js) | 三表容量提示交互对齐（2026-12-05）：值日排表/设置、分组设置、座位设置与智能排表在人数不足时都给行内提示 + 确定告知框，但**不拦截设置与排表**（确认后照常保存/照排），后端守卫与截断语义不变；真跑座位的 `formulaTypes` + `usableSeatCount`（`localCols` 是先经 `seatColsToGrid` 转网格列才喂公式）；五件事的接线 + 两处变异反证 | 源码接线 + 前端几何纯函数真跑 + 变异反证；11 条用例 |

- `ai-attachment-intake.test.js`：AI 附件入口白名单与 10 个上限的行为判据。
- `ai-bulk-gate.test.js`：AI 大批量改动闸门（量级计算 + 确认文案 + 接线）。
- `ai-context-compress-notice.test.js`：上下文压缩结果在过程块可见的接线判据。
- `ai-context-window.test.js`：上下文窗口估算、目录兜底与声明值落库的判据。
- `ai-inject-correction.test.js`：插队纠正的后端注入函数真跑与注入点接线判据。
- `smart-group-dormitory.test.js` / `smart-group-dormitory-ui.test.js`：宿舍智能分池、末段归位与排表前性别提示的判据。
- `column-rename-guard.test.js`：保护列禁止删改的真路由判据与前后端口径一致性。
- `duty-snapshot-origin.test.js`：历史快照来源标记（real/backfill/manual）的真库真路由判据。
- `dashboard-today.test.js`：首页今日 7 派生下沉后端的对拍判据。
- `seat-index-backend.test.js`：座位指数后端聚合与旧前端算法对拍（含走廊列重映射）。
- `group-dorm-gender-guard.test.js`：宿舍分组性别隔离的后端守卫判据。
- `group-member-drag.test.js`：分组子表拖动顺序保存（跨组判定改字符串比较）的真跑判据。
- `leave-overdue.test.js`：逾期请假铃铛新接口的分钟边界与后端口径判据。
- `leave-stats.test.js` / `score-stats.test.js`：请假与加分统计下沉后端的旧算法对拍判据。
- `row-number-column.test.js`：行状表首列序号、拖动让位与虚影刷新的接线 + 真跑纯函数判据。
- `seat-index-exclude-backfill.test.js`：座位指数屏蔽自动补存的真库真路由判据（只滤 backfill、账本同源、开关接线与变异反证）。
---
