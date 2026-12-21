# 其他前端模块（stores / router / styles / utils / 指令 / 独立窗口）

<!-- doc-tree:start -->
## 本篇涉及的文件

只展示本篇会讲到的代码文件；模块内其余文件见同级 README。

```text
classnest/
├── student-frontend/
│   ├── src/
│   │   ├── router/
│   │   │   └── index.js  # 路由入口
│   │   ├── stores/
│   │   │   └── theme.js  # 主题 store（唯一 Pinia store）
│   │   ├── styles/
│   │   │   ├── dialog-transition.css  # 弹窗过渡：遮罩淡入 + 卡片 96%→101.5%→100% 回弹
│   │   │   ├── index.css  # 样式入口：导入 Tailwind 与主题、注册 @theme（主题变量声明）、全局 user…
│   │   │   ├── select.css  # AppSelect 的 .av-select 全局样式
│   │   │   ├── theme-base-accent.css  # base 的 B 方案覆盖（深蓝主色 + 工具栏琥珀暖色）；夜间规则已拆到 theme-ba…
│   │   │   ├── theme-base-main.css  # base 日间样式入口：按序导入 theme-base.css + theme-base-accent.css，按需加载
│   │   │   ├── theme-base-night.css  # base 的夜间配色层：全部规则以 :root[data-theme="base"][dat…
│   │   │   ├── theme-base.css  # base 主题日间基础外观：:root 变量与半透明主区
│   │   │   ├── theme-glass-night.css  # glass 的夜间配色层：共用块（.ai-glass-panel / .class-info…
│   │   │   ├── theme-glass.css  # 毛玻璃：蓝灰底 + 薄白玻璃 + 荧光描边 + 光斑/内置背景图
│   │   │   ├── theme-glass2-night.css  # glass2 的夜间配色层：共用块与 glass 那份相同 + glass2 专属块；gla…
│   │   │   ├── theme-glass2.css  # 新毛玻璃：薰衣草冷雾、漂移柔光斑、分层阴影，透明度由 --glass-opacity 驱动
│   │   │   ├── themeLoader.js  # 主题 CSS 按需加载（避免首屏加载全部主题）
│   │   │   ├── themeTransition.js  # 主题切换的过渡控制
│   │   │   └── utilities.css  # 工具类：skeleton-block、glass、transition-theme、cont…
│   │   ├── subwindows/
│   │   │   ├── migration/
│   │   │   │   ├── main.js  # 迁移入口：仅 applyTheme + 挂载
│   │   │   │   └── Migration.vue  # 数据库迁移窗口（进度、失败态、打开目录）
│   │   │   └── setup/
│   │   │       ├── main.js  # 首次引导入口：setupApiClient + applyTheme 后挂载
│   │   │       └── Setup.vue  # 欢迎页 + 分步表单（注册、班级信息、主题）
│   │   └── utils/
│   │       ├── addActionRoute.js  # isAddActionForRoute(route, name)：?action=add 只…
│   │       ├── albumGridRows.js  # 相册「组内按行虚拟裁剪」：visibleGridRows(...) 按视口算出该渲染哪几行（…
│   │       ├── albumMedia.js  # 媒体类型判定、缩略图版本拼接、parseThumbBatch 二进制解析
│   │       ├── apiPaths.js  # 认证端点路径单一来源（AUTH_API）：登出、媒体凭据等端点的真实路径。后端 authRo…
│   │       ├── apiUrl.js  # apiUrl(path)、resourceUrl(path)：补后端地址并为图片/背景追加 …
│   │       ├── authStorage.js  # token / 当前用户的唯一读写点（空值语义、坏 JSON 防御）
│   │       ├── aiMemoryGuard.js  # AI 记忆读取失败态的禁写守卫：失败时不能拿空内容覆盖已有记忆
│   │       ├── authSync.js  # 跨窗口登录态同步的唯一实现：按「账号 + 库 + 会话」判身份（滑动续期不算换人），换号/登…
│   │       ├── backendOrigin.js  # B1 的地址唯一口径：apiBaseUrl() 永远返回相对路径（dev 走 Vite 代理…
│   │       ├── backendFail.js  # 启动失败原因 → 失败页文案（kind → 标题/建议/详情/可复制文本），与主进程 main.backend-fail.js 的 kind 枚举配套
│   │       ├── backendReady.js  # waitForBackendReady(timeoutMs=4000)（等待后端就绪，超时 …
│   │       ├── base64.js  # Uint8Array/Blob → base64（分块拼接，避免大文件参数展开爆栈）
│   │       ├── blobError.js  # 二进制下载的失败原因归一入口：parseBlobError / materializeBlo…
│   │       ├── changelog.js  # parseChangelog(markdown)：把根目录 CHANGELOG.md 解析为…
│   │       ├── chartHit.js  # 图表命中算法（柱/横条/饼扇区/图例）
│   │       ├── chartTheme.js  # 图表配色的主题快照：readChartColors（CSS 变量→调色板，读不到保留旧值）+ observeThemeChange（盯 <html> 的 data-theme/data-mode）
│   │       ├── scrollTarget.js  # 滚动定位：setScrollTop 用 scrollTo({behavior:"instant"}) 压过 CSS scroll-smooth；滑块位移 1:1 换算（clampThumbTop / thumbTopFromPointer / scrollTopFromThumb）
│   │       ├── closeBehavior.js  # 「关闭窗口时」偏好的单一来源：CLOSE_ACTIONS 白名单（main/toolbox/desktop/all），非法值一律当「每次询问」
│   │       ├── clearSensitive.js  # clearRefs(refs)：敏感 ref 统一清空（恢复词/导出口令/新登录密码）
│   │       ├── exportPassword.js  # 独立导出密码强度（前端镜像）：至少 12 位且含字母/数字/特殊符号，弱口令就地拦下不发请求
│   │       ├── safeStorage.js  # localStorage 的安全读写入口（隐私模式/配额耗尽不抛异常）
│   │       ├── keyPairSlot.js  # 握手临时密钥对槽位：预生成一把，取用时补下一把
│   │       ├── receiptAttach.js  # 收据关联的提交/回滚（依赖全注入，可真跑）
│   │       ├── classScope.js  # 切班的渲染代次：classScopeKey 与 bumpClassScope()，作废 Ke…
│   │       ├── closeGuard.js  # 高危操作关窗锁：setCloseGuard(on) 经 set-close-guard 通道让主窗口吞掉 close，不弹关闭菜单
│   │       ├── collator.js  # zhCollator、naturalCollator（复用 Intl.Collator）
│   │       ├── contextMenuRegistry.js  # 右键菜单互斥：claimContextMenu(token, close)（新菜单登记时让上…
│   │       ├── cryptoStat.js  # 安全通道加解密分段计时（v6 · 0-3）：startCryptoStat(log, nam…
│   │       ├── csvCell.js  # CSV 单元格转义（逗号/引号/换行）
│   │       ├── dateTime.js  # pad2 / formatDate / formatDateTime / formatDat…
│   │       ├── dialogOverlayPulse.js  # 遮罩点击提示的全局事件委托（捕获阶段拦截）
│   │       ├── dialogPrefetch.js  # prefetch(loader)：模板 @mouseenter 预取，32ms 防抖（指令已删）
│   │       ├── dataChanged.js  # AI 写入后的数据失效事件：表 key → 页面数据域、window 广播与域过滤
│   │       ├── dialogStack.js  # 弹窗 / 弹层共用的层级栈：pushDialog / removeDialog / isTo…
│   │       ├── disposables.js  # 「资源随作用域释放」登记表（createDisposables() / useDisposa…
│   │       ├── dutyColumns.js  # 前端「值日列名」的唯一来源：ALL_COLUMN（内置「全部」列）、CYCLES、WEEKD…
│   │       ├── dutyGridPreview.js  # 把按模式分键的 cells/settings 还原成 GridView 的「劳动项目 × 星期」行，接受 JSON 文本与逗号分隔姓名
│   │       ├── proposalPreviewRows.js  # 提案预览纯函数：doc 展开、batch 网格 op 挑选、布尔值显示、批量修改 diff、跨表 ops 按表拆表+完整旧行
│   │       ├── dutyIndex.js  # accumulateDutyIndex(dailyRows, weights)：值日指数（公…
│   │       ├── dutyPersonKey.js  # 值日排表里「人」的统一标识：id: 与 name:，只在此处转换
│   │       ├── dutyWeightGroups.js  # 权重表多子行联动：pickEditedText（与旧值逐行比对，挑出用户刚改的那格）、par…
│   │       ├── fastStartup.js  # 「快速启动」偏好的唯一来源：FAST_STARTUP_KEY（fastStartup）、re…
│   │       ├── fileName.js  # 文件名校验/清洗、默认名生成
│   │       ├── getShare.js  # 通用 GET 在途共享 + 短 TTL（v6 · 1-7）：createGetShare({…
│   │       ├── hbSubset.js  # harfbuzz wasm 子集引擎（每次新建实例、用完即弃）
│   │       ├── heatColor.js  # 热力配色（分数/密度映射）
│   │       ├── historyLoadGuard.js  # shouldReloadHistory({ weeks, selectedWeek, mod…
│   │       ├── httpClient.js  # setupApiClient({ baseURL, getToken })、backendB…
│   │       ├── importSheet.js  # Excel/CSV 解析、表头识别与模糊匹配：normalizeLoose（全角/空白/标点…
│   │       ├── inpLongtask.js  # 主线程长任务观察的纯逻辑（v6 · 0-2）：LONG_TASK_MIN（16ms）、isL…
│   │       ├── inpProbe.js  # INP 探针前端打点
│   │       ├── jwt.js  # JWT 解码（base64url，不用 atob）与过期判断
│   │       ├── latestOnly.js  # createLatest()：全库唯一的序号守卫（begin() / isCurrent()…
│   │       ├── leaveState.js  # isOnLeaveOn(leave, date) / leavesOn(leaves, da…
│   │       ├── licenseDocs.js  # 第三方许可证英文原文按需加载：LICENSE_TEXTS（7 份，?raw 构建期内联）。只…
│   │       ├── localRecoverGroups.js  # 本机恢复列表按账号合并：registry 一班一行 → 一条账号，班名摘要用「班级1 等 2 个班」
│   │       ├── localRecover.js  # 本机信息恢复的请求层：fetchLocalAccounts（列出非隐私库账号）、recove…
│   │       ├── numSetting.js  # 数值型 localStorage 设置的唯一解析规则：parseNumSetting(raw…
│   │       ├── pdfFont.js  # 中文 PDF 字体：全量缓存 + 按字符动态子集，失败回退全量
│   │       ├── perfMark.js  # 启动/首屏分段打点（v6 · P1-01）：perfNow（epoch 毫秒，与主进程/后端…
│   │       ├── photoInfoCache.js  # 相册「信息」面板缓存（v6 · 1-4）：getPhotoInfo / setPhotoIn…
│   │       ├── pinyinSearch.js  # 前端「文本 / 拼音」命中的唯一实现（全拼、首字母、多音字）；中文关键字直接 include…
│   │       ├── renameOutcome.js  # readRenameOutcome(res)：把后端改名响应的 renamed.skippe…
│   │       ├── reportError.js  # 统一错误上报/提示（含上下文）
│   │       ├── routePrefetch.js  # prefetchRoute(router, path)：悬停预取目标路由 chunk
│   │       ├── rowReorder.js  # 表格行拖拽按行对象定位落位，过滤或排序后不会改到看不见的行
│   │       ├── rowReuse.js  # 表格行复用与 key 稳定（减少重渲染）
│   │       ├── saveFile.js  # 保存对话框与写文件（经主进程 save-file）
│   │       ├── saveResult.js  # classifySaveResult(res)：主进程 save-file 返回值的三态判定…
│   │       ├── scoreAggregate.js  # 成绩统计按 student_id 认人聚合，历史记录没有 id 时才退回姓名
│   │       ├── searchShortcut.js  # isGlobalSearchShortcut(e)：Ctrl+K（Win/Linux）或 C…
│   │       ├── seatDailyAggregate.js  # 座位账本 / 座位指数单遍结算（v6 · 1-9）：aggregateSeatDaily({…
│   │       ├── semesterStart.js  # 学期开始日/教学周推算
│   │       ├── sequencedCache.js  # createSequencedCache({ load, ttl })：带账号代次的进程内缓…
│   │       ├── serialSaver.js  # 串行保存器：并发合并、失败即停、每轮取最新状态
│   │       ├── studentLabel.js  # formatStudentLabel(name, xuehao) / studentRowL…
│   │       ├── leaveSummary.js  # 请假统计/时间轴的整表派生纯函数（与分页数组分开，不随滚动长大）
│   │       ├── aiFloatingResize.js  # AI 浮窗边缘缩放纯决策：四边/四角尺寸、最小尺寸与视口边界钳制
│   │       ├── tablePaging.js  # 首屏分页的纯决策：limit/offset 参数、hasMore/全量游标
│   │       ├── tableSearch.js  # 表格关键字过滤与「无结果」判定
│   │       ├── textDecode.js  # 文本字节解码：UTF-8 严格解失败回退 GBK（AI 附件读 txt/csv 不乱码）
│   │       ├── thumbCachePolicy.js  # 缩略图缓存淘汰策略：MAX_KEEP（1500 个真 blob）、IDLE_KEEP、MIS…
│   │       ├── todoInvalidator.js  # 写成功后广播事件，通知中心收到即重拉待办，不新增 IPC 通道
│   │       ├── tokenRenewal.js  # absorbRenewalTokens(headers, { generation, set…
│   │       ├── undoRecorder.js  # 撤销登记的唯一入口：校验 spec、发送、失败弱提示（绝不静默）、成功后刷新 Ctrl+Z …
│   │       ├── userScopedCache.js  # 用户作用域缓存：缓存自己登记清理函数，登出时统一清（不点名）—— 三个登出入口不用各记一遍，…
│   │       ├── undoVirtual.js  # 撤销列表虚拟滚动窗口纯决策：行高前缀和、二分查找定位、上下垫片（复用 DynamicTable 算法）
│   │       ├── viewerPan.js  # 查看器拖动平移的纯计算：PAN_MIN_ZOOM、panBounds({ mediaW, m…
│   │       ├── virtualRows.js  # 固定行高的可见行窗口纯计算，供卡片列表虚拟滚动
│   │       ├── weekDates.js  # 「星期列 → 具体日期」的唯一口径：formatDateLabel（2026.3.1，月和日…
│   │       ├── widgetDataChanged.js  # 「主窗口写成功 → 通知挂件刷新」的唯一判定与广播入口：WIDGET_DOMAINS（与挂件…
│   │       └── zipPeek.js  # 只读备份包开头的 bundle.json（peekBundleMeta / bundleNe…
│   ├── dev-vite.js  # Vite 启动器：--vue36 切 Vue 3.6 通道、build 子命令；见
│   ├── resize-bg.mjs  # 背景图压缩（sharp）
│   ├── vite.config.js  # 5 入口构建、非阻塞 CSS、warmup、代理
│   └── vite.perf.config.js  # 性能测量配置（端口 5174/5175，代理 3100）
└── eslint.config.mjs
```
<!-- doc-tree:end -->

本篇收拢前端其余基础设施：状态（仅一个 store）、路由、主题样式、工具函数、指令、引导 / 迁移窗口、静态资源与构建配置。页面与组件本身的职责见 [views.md](./views.md) 与 [components/README.md](./components/README.md)。

---

## 综合概述

- **定位**：前端公共基础设施层（`stores/`（状态目录）、`router/`（路由目录）、`styles/`（样式目录）、`utils/`（工具函数目录）、`subwindows/setup|migration`（首次引导 / 数据库迁移窗口）、`public/`（静态资源）与构建配置），被所有页面、组件与独立窗口共用。
- **公共逻辑**：主题只有一个 store（`useThemeStore().applyTheme()`（主题仓库的应用主题方法）统一下发 `data-theme`（主题标识属性）/ CSS 变量 / 背景图）；请求统一经 `setupApiClient`（axios 装配函数，带 token、退避重试与安全通道）；token 与当前用户只经 `authStorage`（登录态唯一读写模块）读写；主题样式按需加载（`themeLoader.js`（主题样式加载器））。
- **局限**：不展开页面与组件的内部实现，也不展开工具箱 / 桌面小组件（见 [widgets.md](../widgets.md)）；构建与分支细节见 [topics/build-and-branches.md](../topics/build-and-branches.md)。

---

## 详细说明

### 1. 状态管理（`src/stores/`）

#### [`theme.js`](../../../student-frontend/src/stores/theme.js) · 主题 store（唯一 Pinia store）
- 内部：`PRESETS`（预设主题列表）为 `base`（彩色色块）/ `glass`（毛玻璃）/ `glass2`（新毛玻璃）；状态 `currentTheme`（当前主题）/ `backgroundImage`（背景图）/ `bgMaskOpacity`（背景遮罩不透明度）/ `glassOpacity`（玻璃层透明度）/ `iconStyle`（图标样式）/ `animationsEnabled`（动画开关）。
- `applyTheme()`（应用主题函数）：写 `data-theme`（主题标识）、`no-animations`（关闭动画类）、CSS 变量与背景图，并 `theme-chrome`（主题窗口外观）IPC（进程间通信）通知主进程。
- **调用方**：`App.vue`、`Sidebar.vue`、`IconGlyph.vue`、各入口 `main.js`、`SettingsView`。

### 2. 路由（`src/router/`）

#### [`index.js`](../../../student-frontend/src/router/index.js) · 路由入口
- 路由表 15 页 + `/account → /settings` 重定向 + 兜底重定向；`PROD`（生产环境）用 `createWebHashHistory`（哈希路由），`dev`（开发环境）用 `createWebHistory`（普通 URL 路由）。
- `beforeEach`（路由前置守卫）：本地校验 `JWT`（登录令牌）`exp`（过期时间）、无 `token` 跳 `/login`、首次请求 `/api/me`、进首页 `ensureDashboardData()`（确保首页数据）。
- 导出 `prefetchRoutes()`（预取路由）：空闲时逐条预热懒加载 `chunk`（代码分包）。

### 3. 样式（`src/styles/`，16 个文件：14 个 CSS + 2 个 JS）

| 文件 | 作用 |
| --- | --- |
| [`index.css`](../../../student-frontend/src/styles/index.css) | 样式入口：导入 Tailwind 与主题、注册 `@theme`（主题变量声明）、全局 `user-select:none`（禁止选中文本）、复选框动画、`no-animations`（关闭动画类）开关、number spinner（数字输入框上下箭头）淡入规则 |
| [`theme-base.css`](../../../student-frontend/src/styles/theme-base.css) | base 主题日间基础外观：`:root` 变量与半透明主区；由 `theme-base-main.css` 在「当前主题为 base」时按需加载 |
| [`theme-base-accent.css`](../../../student-frontend/src/styles/theme-base-accent.css) | base 的 B 方案覆盖（深蓝主色 + 工具栏琥珀暖色）；与 `theme-base.css` 一起由 `theme-base-main.css` 按序加载，夜间规则已拆到 `theme-base-night.css` |
| [`theme-base-main.css`](../../../student-frontend/src/styles/theme-base-main.css) | base 日间样式入口：按序 `@import` `theme-base.css` + `theme-base-accent.css`，由 `themeLoader.js` 作为一个动态 CSS chunk 按需加载 |
| [`theme-glass.css`](../../../student-frontend/src/styles/theme-glass.css) | 毛玻璃：蓝灰底 + 薄白玻璃 + 荧光描边 + 光斑/内置背景图 |
| [`theme-glass2.css`](../../../student-frontend/src/styles/theme-glass2.css) | 新毛玻璃：薰衣草冷雾、漂移柔光斑、分层阴影，透明度由 `--glass-opacity` 驱动 |
| [`theme-base-night.css`](../../../student-frontend/src/styles/theme-base-night.css) | base 的夜间配色层：全部规则以 `:root[data-theme="base"][data-mode="night"]` 限定，日间与其它主题不生效；自包含（硬编码色值，无外部 var/url），加载顺序不影响结果 |
| [`theme-glass-night.css`](../../../student-frontend/src/styles/theme-glass-night.css) | glass 的夜间配色层：共用块（`.ai-glass-panel` / `.class-info-card` / 退出确认弹窗等）+ glass 专属块；glass2 专属块已移除 |
| [`theme-glass2-night.css`](../../../student-frontend/src/styles/theme-glass2-night.css) | glass2 的夜间配色层：共用块与 glass 那份相同 + glass2 专属块；glass 专属块已移除 |
| [`utilities.css`](../../../student-frontend/src/styles/utilities.css) | 工具类：`skeleton-block`、`glass`、`transition-theme`、`content-visibility-auto`、`.btn-plain`、`.dlg-close`、基础/极简主题下的遮罩模糊 |
| [`select.css`](../../../student-frontend/src/styles/select.css) | `AppSelect` 的 `.av-select` 全局样式 |
| [`dialog-transition.css`](../../../student-frontend/src/styles/dialog-transition.css) | 弹窗过渡：遮罩淡入 + 卡片 96%→101.5%→100% 回弹 |
| [`themeLoader.js`](../../../student-frontend/src/styles/themeLoader.js) | 主题 CSS 按需加载（避免首屏加载全部主题） |
| [`themeTransition.js`](../../../student-frontend/src/styles/themeTransition.js) | 主题切换的过渡控制 |

### 4. 工具（`src/utils/`，103 个）

| 文件 | 导出 / 职责 | 调用方 |
| --- | --- | --- |
| [`apiPaths.js`](../../../student-frontend/src/utils/apiPaths.js) | 认证端点路径**单一来源**（`AUTH_API`）：登出、媒体凭据等端点的真实路径。后端 `authRoutes` 挂在 `/api` 下，**没有 `/api/auth` 这一层** —— 写成 `/api/auth/logout` 会恒 404 且被 `.catch(() => {})` 吞掉（登出看着成功、服务端 session 没吊销） | `AccountDialog`、`SettingsView`、`apiUrl.js` |
| [`apiUrl.js`](../../../student-frontend/src/utils/apiUrl.js) | `apiUrl(path)`、`resourceUrl(path)`：补后端地址并为图片/背景追加 token | 各视图的资源显示处 |
| [`httpClient.js`](../../../student-frontend/src/utils/httpClient.js) | `setupApiClient({ baseURL, getToken })`、`backendBaseUrl()`：各窗口共用的 axios 装配（token、退避重试、安全通道） | `subwindows/setup`、`widget`、`desktop-widget` 的 `main.js` |
| [`backendReady.js`](../../../student-frontend/src/utils/backendReady.js) | `waitForBackendReady(timeoutMs=4000)`（等待后端就绪，超时 4 秒）、`isBackendReady()`（是否已就绪） | `httpClient`、`main.js` |
| [`backendFail.js`](../../../student-frontend/src/utils/backendFail.js) | `describeBackendFail(reason)`：把主进程给的 `{ kind, message, at, logPath }` 翻成 `{ title, hint, detail, copyText }`。失败页只显示标题（现象）+ 建议（用户下一步动作），错误码/路径收进折叠详情；`copyText` 供「复制诊断信息」。kind 枚举与 `electron/main/main.backend-fail.js` 一一对应，新增 kind 两边都要补（单测已守卫） | 启动占位页（`main.js`）、运行期异常层（`App.vue`） |
| [`backendOrigin.js`](../../../student-frontend/src/utils/backendOrigin.js) | B1 的地址唯一口径：`apiBaseUrl()` 永远返回相对路径（dev 走 Vite 代理，打包走 `app://local/api` 协议代理）；`mediaBaseUrl()` 在打包版补全后端回环地址（默认 `127.0.0.1:38120`，端口顺延后由主进程广播更新），保证图片/视频的 Cookie、媒体凭据与 Range 语义不变。三个调用方（`httpClient` / `apiUrl` / `secureChannel`）共用这一份，避免再出现「页面跨源、API 同源」两套域 | `httpClient`、`apiUrl`、`secureChannel` |
| [`changelog.js`](../../../student-frontend/src/utils/changelog.js) | `parseChangelog(markdown)`：把根目录 `CHANGELOG.md` 解析为 `{ version, date, notes }` 列表（按日期倒序、兼容 v 前缀与多种分隔符） | `AboutView`、`testjs/units/changelog.test.js` |
| [`jwt.js`](../../../student-frontend/src/utils/jwt.js) | JWT 解码（base64url，不用 `atob`）与过期判断 | `router/index.js`、`authStorage` |
| [`authStorage.js`](../../../student-frontend/src/utils/authStorage.js) | token / 当前用户的唯一读写点（空值语义、坏 JSON 防御） | 全局 |
| [`authSync.js`](../../../student-frontend/src/utils/authSync.js) | 跨窗口登录态同步的唯一实现：按「账号 + 库 + 会话」判身份（滑动续期不算换人），换号/登出时清用户级缓存并广播 `AUTH_CHANGED_EVENT`；三个窗口入口共用一份判定 | `main.js`、`subwindows/{widget,desktop-widget}/main.js` |
| [`localRecoverGroups.js`](../../../student-frontend/src/utils/localRecoverGroups.js) | `groupLocalAccounts(rows)`：把 registry 的「一班一行」按 `account_id`（老数据退回用户名）并成一条账号记录；保留最早的班 slug 供恢复定位，第二行显示班名摘要（单班 `班级1`，多班 `班级1 等 2 个班`）。隐私行先过滤掉。纯函数、不 import axios/localStorage，单测可直接跑 | `localRecover`、`Login.vue` |
| [`localRecover.js`](../../../student-frontend/src/utils/localRecover.js) | 本机信息恢复的请求层：`fetchLocalAccounts`（列出非隐私库账号）、`recoverFromLocalDb`（拼 `<slug>.db` 并落 token）、`submitRecoveredPassword`（换发常规 token）。登录页与「设置 → 修改密码 → 忘记密码」**共用一份**，避免两边对 `mustChangePassword` 的处理分叉成「一边卡在设密码、一边拿 recover 态调业务接口被 401」 | `Login`、`LocalRecoverDialog` |
| [`dateTime.js`](../../../student-frontend/src/utils/dateTime.js) | `pad2 / formatDate / formatDateTime / formatDateTimeLocal` | 各弹窗、`AnimatedClock`、工具箱 `Timer` |
| [`photoInfoCache.js`](../../../student-frontend/src/utils/photoInfoCache.js) | 相册「信息」面板缓存（v6 · 1-4）：`getPhotoInfo` / `setPhotoInfo` / `clearPhotoInfo`，200 条上限的 LRU（命中刷新顺序、超限淘汰最久未用），模块加载时登记用户级清理 | `AlbumView` |
| [`getShare.js`](../../../student-frontend/src/utils/getShare.js) | 通用 GET 在途共享 + 短 TTL（v6 · 1-7）：`createGetShare({ ttl, maxEntries })` → `keyOf`（只认普通 GET：写请求 / `responseType` 非 json / 带 `signal` / `__noShare` 一律返回 `null`）、`run`（同 key 并发共用一个 Promise，成功后 `ttl` 内复用）、`reset`（换号：清值 + 作废在途，旧响应 reject 成 `ERR_CANCELED`）、`markDirty`（写成功：只清缓存、不取消在途） | `httpClient`（适配器层） |
| [`seatDailyAggregate.js`](../../../student-frontend/src/utils/seatDailyAggregate.js) | 座位账本 / 座位指数**单遍结算**（v6 · 1-9）：`aggregateSeatDaily({ days, weights, ledgerTo, indexTo, studentName })` 一次 `D×R×C` 同时产出「学号 → 账本」与「姓名 → 指数」；两个消费方的 `to` 上限分别传入（账本到昨日、指数到所选周），`unionCutoff` 取区间并集（`''` = 不设上限） | `SeatView` |
| [`closeGuard.js`](../../../student-frontend/src/utils/closeGuard.js) | `setCloseGuard(on)` / `releaseCloseGuard()`：高危操作期间经 `SEND.SET_CLOSE_GUARD` 让主窗口吞掉 close（不弹关闭菜单并弹提示条）。模块内用计数而非布尔：两个操作重叠时先结束的那个不会误放锁；调用方必须在 `finally` 里释放 | `SettingsView.appearance`（加密等级切换 / 数据目录搬迁）、`SettingsView.data`（导出备份）、`Login`（从备份恢复） |
| [`collator.js`](../../../student-frontend/src/utils/collator.js) | `zhCollator`、`naturalCollator`（复用 `Intl.Collator`） | 表格排序、文件名自然排序 |
| [`numSetting.js`](../../../student-frontend/src/utils/numSetting.js) | 数值型 `localStorage` 设置的**唯一解析规则**：`parseNumSetting(raw, fallback)`（`Number.isFinite` 判定，`0` 是合法值）、`readNumSetting(key, fallback)`。**不能用 `parseFloat(x) || 默认值`**：透明度滑块 `min=0`，`0` 是 falsy 会被当成「没读到」→ 重载后变回默认值。入口 `main.js`、主题 store 与回归探针共用同一份，避免各写副本后漂移 | `main.js`、`stores/theme.js`、`testjs/smoke/theme-setting-probe.mjs` |
| [`saveFile.js`](../../../student-frontend/src/utils/saveFile.js) | 保存对话框与写文件（经主进程 `save-file`） | 导出组件 |
| [`zipStore.js`](../../../student-frontend/src/utils/zipStore.js) | 最小 ZIP 写入器（store 不压缩）：`buildStoreZip(entries)` 自己拼本地头 / 中央目录 / EOCD，文件名置 UTF-8 标志位（否则 Windows 解压中文名乱码），同名条目自动加序号。给「AI 一回合导出多个文件时打成一个 zip」用——字节都在渲染层，传后端再打包是白跑一趟 | `aiFiles`（AI 导出） |
| [`base64.js`](../../../student-frontend/src/utils/base64.js) | Uint8Array/Blob → base64（分块拼接，避免大文件参数展开爆栈） | 数据管理导出、班费导出 |
| [`renameOutcome.js`](../../../student-frontend/src/utils/renameOutcome.js) | `readRenameOutcome(res)`：把后端改名响应的 `renamed.skipped` 翻译成可展示提示。学生改名时后端会一并级联「只存姓名」的关联表，旧名有同名学生时跳过级联（宁可不同步也不能改错人）；此前前端**完全不看这个字段** → 用户以为改名全部生效，实际值日表/座位表还挂着旧名，历史值日指数从此归不到他名下，且界面不报错 | `useTableCRUD` 的单格保存 |
| [`fileName.js`](../../../student-frontend/src/utils/fileName.js) | 文件名校验/清洗、默认名生成 | 导出组件 |
| [`csvCell.js`](../../../student-frontend/src/utils/csvCell.js) | CSV 单元格转义（逗号/引号/换行） | CSV 导出 |
| [`importSheet.js`](../../../student-frontend/src/utils/importSheet.js) | Excel/CSV 解析、表头识别与模糊匹配：`normalizeLoose`（全角/空白/标点/星期写法归一）、`matchCandidate`（编辑距离 + 包含关系，同分返回候选）、`resolveHeader`（按同义词顺序解析实际列名） | `ImportExcel`、`DutyView`、`DutySettingsDialog` |
| [`tableSearch.js`](../../../student-frontend/src/utils/tableSearch.js) | 表格关键字过滤与「无结果」判定 | `useTableCRUD`、`DynamicTable` |
| [`textDecode.js`](../../../student-frontend/src/utils/textDecode.js) | `decodeTextBuffer`：按 UTF-8 严格解、失败回退 GBK，判断依据是「能否合法翻译完」而非「像不像乱码」 | `aiFiles`（AI 附件读取 txt/csv） |
| [`albumMedia.js`](../../../student-frontend/src/utils/albumMedia.js) | 媒体类型判定、缩略图版本拼接、`parseThumbBatch` 二进制解析 | `AlbumView`、`useThumbBatch` |
| [`heatColor.js`](../../../student-frontend/src/utils/heatColor.js) | 热力配色（分数/密度映射） | `DashboardView`、`ScoreManagement` |
| [`chartHit.js`](../../../student-frontend/src/utils/chartHit.js) | 图表命中算法（柱/横条/饼扇区/图例） | `AiChart` |
| [`chartTheme.js`](../../../student-frontend/src/utils/chartTheme.js) | 图表配色的主题快照：`readChartColors` 把 CSS 变量摊成调色板（读不到保留旧值，内联 `fill=""` 会让图元变黑）；`observeThemeChange` 盯 `<html>` 的 `data-theme`/`data-mode` —— 不能 watch 主题 store，切主题走 View Transition，store 状态先变、属性后落 | `AiChart` |
| [`scrollTarget.js`](../../../student-frontend/src/utils/scrollTarget.js) | 滚动条跟手的纯函数：`setScrollTop` 必须走 `scrollTo({ behavior: "instant" })` —— 容器上挂 `scroll-behavior: smooth` 时直接赋 `scrollTop` 会被接管成动画（实测拖 80px 内容只走 4px）；`thumbTopFromPointer` 把鼠标位移 1:1 写进滑块，`scrollTopFromThumb` 按比例换算（maxTop=0 时不除零） | `CustomScrollbar`、`AboutView` |
| [`closeBehavior.js`](../../../student-frontend/src/utils/closeBehavior.js) | 「关闭窗口时」行为偏好的**单一来源**：两处写同一个 `localStorage` 键（关闭菜单里的「下次不再提示」勾选、设置页的下拉），必须共用这里的常量与读写函数。白名单外的值一律当「没记住」（= 每次询问），避免旧版本残留脏值把关闭行为变得不可预期；存储被禁时也回落到「每次询问」——那是最安全的一侧，不会静默关窗 | `App.vue`、`SettingsView` |
| [`clearSensitive.js`](../../../student-frontend/src/utils/clearSensitive.js) | `clearRefs(refs)` 把一组 ref 统一置空，跳过空位并返回清空个数。登录/恢复/导出页的成功、失败、取消、换包出口都经它，新增敏感字段只改一处 | `Login.vue`、`SettingsView.data.js` |
| [`exportPassword.js`](../../../student-frontend/src/utils/exportPassword.js) | 「独立导出密码」强度规则的前端镜像：`exportPasswordError(pwd)` 返回 `null` 或提示文案（至少 12 位，且必须同时含字母、数字、特殊符号；空白不算符号）。**先拦一次** —— 弱口令发出去只会走导出失败的 catch，把登录密码/导出密码/确认三格一起清空，用户得从头再输两遍。与后端 `utils/exportPassword.js` 同规则，由 `security/export-password-rule.test.js` 用同一组样例锁一致 | `SettingsView.data.js`（`exportDb`） |
| [`safeStorage.js`](../../../student-frontend/src/utils/safeStorage.js) | localStorage 的安全读写入口：存储被禁用/配额耗尽时读回退默认值、写删返回 false，不打断业务流程 | `apiUrl.js`、`numSetting.js` |
| [`keyPairSlot.js`](../../../student-frontend/src/utils/keyPairSlot.js) | 握手临时密钥对的槽位：`prewarm()` 幂等预热、`take()` 取走当前那把并立刻补下一把、`peek()` 诊断用。补的这把必须写回槽位，否则第二次握手退回现生成（22~37ms）还白算一把；失败只清自己那一把（按引用比对） | `secureChannel` / `key-pair-prewarm` |
| [`receiptAttach.js`](../../../student-frontend/src/utils/receiptAttach.js) | 收据关联的提交与回滚：只有成功分支才更新 `row["收据"]`，失败先还原列表再提示（顺序有意义），磁盘清理放在写库成功之后。依赖（put/trash/normalize/notifyError）全部注入，便于真跑 | `FeeManagement` |
| [`aiMemoryGuard.js`](../../../student-frontend/src/utils/aiMemoryGuard.js) | AI 记忆「读取失败不能拿空内容覆盖」的纯守卫：`memorySaveGuard({ target, loadFailed, content })`，失败态禁写并给可读原因；技能文件走自己的读取路径，不受影响 | `DataManageDialog`（编辑/保存/导出三处） |
| [`pdfFont.js`](../../../student-frontend/src/utils/pdfFont.js) | 中文 PDF 字体：全量缓存 + 按字符动态子集，失败回退全量 | `exportFormats` |
| [`perfMark.js`](../../../student-frontend/src/utils/perfMark.js) | 启动/首屏**分段打点**（v6 · P1-01）：`perfNow`（epoch 毫秒，与主进程/后端同一时钟）、`createPhaseLog` / `markSince` / `phase`（挂在 axios config 的 `__perf` 上累积各段）、`logSummary`（汇总成一条，带 `@epoch` 兼容启动探针）。**没有 `__perf` 时全部空转**（普通请求零开销），打点抛错也静默、绝不影响请求 | `useDashboardData`、`secureAxios`、`httpClient`、`DashboardView` |
| [`hbSubset.js`](../../../student-frontend/src/utils/hbSubset.js) | harfbuzz wasm 子集引擎（每次新建实例、用完即弃） | `pdfFont` |
| [`semesterStart.js`](../../../student-frontend/src/utils/semesterStart.js) | 学期开始日/教学周推算 | `ScheduleView`、AI 工具 |
| [`serialSaver.js`](../../../student-frontend/src/utils/serialSaver.js) | 串行保存器：并发合并、失败即停、每轮取最新状态 | 设置页写入 |
| [`rowReuse.js`](../../../student-frontend/src/utils/rowReuse.js) | 表格行复用与 key 稳定（减少重渲染） | `DynamicTable` |
| [`tablePaging.js`](../../../student-frontend/src/utils/tablePaging.js) | 首屏分页的纯决策：`buildListParams`（分页带 limit/offset、全量不带）、`nextPageState`（total 口径）与 `nextHasMoreState` + `shouldLoadMore`（后端回 hasMore 的口径，请假/加分用） | `useTableCRUD`、请假记录页 |
| [`leaveSummary.js`](../../../student-frontend/src/utils/leaveSummary.js) | 请假统计/时间轴的整表派生纯函数：`buildLeaveStats`（按身份汇总、同名补 #id）、`buildLeaveTimeline`（申请/离开/返校节点）；读独立全量快照、不读分页数组 | `LeaveManagement` |
| [`dialogPrefetch.js`](../../../student-frontend/src/utils/dialogPrefetch.js) | `prefetch(loader)`：模板 `@mouseenter` 预取弹窗 chunk（32ms 防抖、同一 loader 不重复）；Vapor 不用自定义指令 | 各视图按钮 |
| [`dialogOverlayPulse.js`](../../../student-frontend/src/utils/dialogOverlayPulse.js) | 遮罩点击提示的全局事件委托（捕获阶段拦截） | `main.js` |
| [`routePrefetch.js`](../../../student-frontend/src/utils/routePrefetch.js) | `prefetchRoute(router, path)`：悬停预取目标路由 chunk | `Sidebar` |
| [`reportError.js`](../../../student-frontend/src/utils/reportError.js) | 统一错误上报/提示（含上下文） | 各 composable/视图 |
| [`inpProbe.js`](../../../student-frontend/src/utils/inpProbe.js) | INP 探针前端打点 | 仅调试构建 |
| [`inpLongtask.js`](../../../student-frontend/src/utils/inpLongtask.js) | 主线程长任务观察的**纯逻辑**（v6 · 0-2）：`LONG_TASK_MIN`（16ms）、`isLongTask`、`longTaskRow`（时长/名称/路由/目标）、`createLongtaskObserver({ Observer, supported, onRecord, warn })`。不支持 `longtask` 或 `observe` 抛错时返回 `null`，单条归属失败不影响后续；具体装配留在 `inpProbe`（DEV 门控与 dump 汇总） | `inpProbe.installInpProbe` |
| [`cryptoStat.js`](../../../student-frontend/src/utils/cryptoStat.js) | 安全通道加解密**分段计时**（v6 · 0-3）：`startCryptoStat(log, name)` 返回 `end(bytes?)`，向 `perfMark` 的 `phases` 追加「名称 耗时/字节数」；没有收集器时返回空操作，且只允许结算一次。打点挂在 `encryptAuthProof` / `encryptBody` / `decryptBody` 原语上，SSE、重试、错误解密自动覆盖 | `secureChannel` 的凭据/请求/响应三段 |
| [`latestOnly.js`](../../../student-frontend/src/utils/latestOnly.js) | `createLatest()`：**全库唯一**的序号守卫（`begin()` / `isCurrent()` / `current()` / `invalidate()`）。语义 = 「异步结果回来时假定世界没变」。手写 `let seq=0` 抄三遍容易把比较写反。原先还有一份 `composables/useSeq.js`（`take()` / `isLatest()`），语义相同 → 2026-11-04 合并到本文件，旧文件删除；**别再新建第二份** | 值日模式切换、相册选择器、表格刷新、AI 模型识别、每日回填、历史快照 |
| [`leaveState.js`](../../../student-frontend/src/utils/leaveState.js) | `isOnLeaveOn(leave, date)` / `leavesOn(leaves, date)`：**「今天在不在校」的唯一口径** = 状态「请假中」且 开始时间 ≤ 今天 ≤ 结束时间（首尾都算；结束时间为空按「请到销假为止」；还没开始的假不算；`date` 可传 `Date` 或带时间的日期串，按本地日期比）。此前这个口径在 4 处以不同写法各写一遍：首页右上角数字数「所有请假中」（不看日期）、首页「今日请假」卡片筛「开始时间=今天」→ 同一屏两个数字互相矛盾（跨天假只进数字不进卡片）；桌面挂件是第三份；请假管理的「当前请假中」是第四份（但它是**管理视角**，含过期未销假，别硬套本文件） | 首页 `attendance` 与「今日请假」卡片、桌面挂件 `attendance` |
| [`userScopedCache.js`](../../../student-frontend/src/utils/userScopedCache.js) | 用户作用域缓存：缓存自己登记清理函数，登出时统一清（**不点名**）—— 三个登出入口不用各记一遍，下次加缓存也不会漏 | 学期开始日缓存、仪表盘快照 |
| [`disposables.js`](../../../student-frontend/src/utils/disposables.js) | 「资源随作用域释放」登记表（`createDisposables()` / `useDisposables()`）：定时器、事件监听器、AbortController **就地登记**，作用域结束时统一释放。资源创建处与销毁处本来隔着几百行，靠人脑配对必然漏（审查 v4 批 11 的根因修复）。`useDisposables()` 用 `getCurrentScope` + `onScopeDispose`，**不用组件实例代理**（本项目已全库清零） | 搜索弹窗的远程检索、便签窗口的拖拽与截屏链、迁移窗的完成定时器、桌面挂件的窗口级监听、表格行定位的重试链 |
| [`blobError.js`](../../../student-frontend/src/utils/blobError.js) | 二进制下载的**失败原因归一入口**：`parseBlobError` / `materializeBlobError` / `friendlyError` / `installBlobErrorNormalizer`。`responseType: 'blob'` 时后端 `{ error }` 也被包成 Blob → `err.response.data.error` 恒空、界面只剩「导出失败」；这里把失败体还原成对象并补 `friendlyMessage` / `message`，全库既有 `err.response?.data?.error` 写法自动生效。**必须注册在安全通道拦截器之前**（安全通道靠 `err.response.data.d` 判会话过期，Blob 形状下会误判） | `httpClient` 装配；导出 / 收据下载 / 相册另存的 catch |
| [`undoVirtual.js`](../../../student-frontend/src/utils/undoVirtual.js) | 撤销列表虚拟滚动的纯决策（复用 DynamicTable 算法但适配 `ul/li` + 行高可变）：`heightPrefix`（实测 Map + 估算值）、`rowAtOffset`（二分查找）、`undoVirtualWindow`（窗口 `[start,end)` + 上下垫片，小列表 `virtualFrom` 以下整表渲染）。行高由 ResizeObserver 实测回喂 | `SettingsView.vue` 撤销列表窗口化渲染 |
| [`widgetDataChanged.js`](../../../student-frontend/src/utils/widgetDataChanged.js) | 「主窗口写成功 → 通知挂件刷新」的**唯一判定与广播入口**：`WIDGET_DOMAINS`（与挂件 5 个 GET 一一对应）、`normalizeApiPath`、判定函数。写请求默认通知，明确无关的基础设施写（聊天/相册/账户/导出/握手）排除，撤销/还原/AI 落表等未知业务写**保守全量失效**；复用既有 `to-widget` 通道、不新增 IPC 通道名，5 分钟轮询保留兜底 | `httpClient` 成功拦截器（仅主窗口开启） |
| [`replayCssAnimations.js`](../../../student-frontend/src/utils/replayCssAnimations.js) | `replayCssAnimations(root, animationName)`：用 Web Animations API 把已有 CSS 动画的 `currentTime` 拨回 0，**不重建 DOM、保留 animation-delay 错开节奏**。此前靠「`:key` 掺搜索词」重挂载结果行来重播浮入动画，被 V4-B08-05 判为每击键全量重建 DOM；稳定 `:key` 下 DOM 复用、动画不会自动重启，改用本工具 | 全局搜索 `SearchDialog`、设置项搜索 `SettingsView` |
| [`contextMenuRegistry.js`](../../../student-frontend/src/utils/contextMenuRegistry.js) | 右键菜单互斥：`claimContextMenu(token, close)`（新菜单登记时让上一个自行 `emit('close')`，同实例重新定位不关自己）返回 `release`（仅在自己仍是当前菜单时清空）。座位页行标签与列头是两个组件实例，模块级登记表让四个使用点自动互斥 | 各 `ContextMenu` 使用点 |
| [`dataChanged.js`](../../../student-frontend/src/utils/dataChanged.js) | AI 写入后的**数据失效事件单源**：`DATA_CHANGED_EVENT`、`AI_TABLE_DOMAINS`（表 key → 页面数据域）、`domainsForProposal`（批量按 op 去重 / 整库还原 `'*'`）、`shouldRefresh`、`dispatchDataChanged`。此前 AI 落库只记撤销 + 发反馈，KeepAlive 缓存的业务页收不到任何信号，用户必须手动点刷新；现在 aiExec 成功/部分失败时广播，各页在挂载时订阅并按域重拉（取消激活不摘，后台页也更新） | `aiExec`、`useUndoShortcut` 与九个业务页 |
| [`dialogStack.js`](../../../student-frontend/src/utils/dialogStack.js) | 弹窗 / 弹层**共用的层级栈**：`pushDialog` / `removeDialog` / `isTopDialog`（幂等）、`pushEscLayer` / `removeEscLayer`、`consumeEscape(e, { open, self })`（同一事件只消费一次，`WeakSet` 记录）。原先 `openStack` 写在 `<script setup>` 里，每个实例各一份 → 一次 Esc 连带关掉父弹窗 | `DialogShell`、`AppSelect`、`AppHelp`、表头筛选面板 |
| [`saveResult.js`](../../../student-frontend/src/utils/saveResult.js) | `classifySaveResult(res)`：主进程 `save-file` 返回值的三态判定（`ok` / `fail` / `canceled`），兼容旧形状（`canceled` / `success:false` / 只有 `filePath`），脏输入一律按失败。此前多个调用点只判 `canceled`，写盘失败会被当成「已保存」 | `saveFile.js`、`AiChart`、`RecoveryKeyDialog` |
| [`zipPeek.js`](../../../student-frontend/src/utils/zipPeek.js) | 只读备份包开头（`peekBundleMeta` / `bundleNeedsSecret` / `bundleSecretFields` / `bundleNeedsNewPassword` / `isEncryptedClass`）：读前 64KB 的 `bundle.json` 判断恢复时**要不要输口令、要不要设新登录密码**（认结构标记 `classes[]` / `packageEncrypted` 与 `account.level`，明文/免密档跳过设密，**不依赖包版本号**）；外层是 CNFC 整包加密容器时从明文头部读账号/档位，只显示导出密码框。解析不出来一律保守多问。`isEncryptedClass` 必须与后端 `bundleRestore.js` 逐字一致 | `Login.vue` 选到 `.zip` 后立刻调用，决定口令框与恢复步骤 |
| [`sequencedCache.js`](../../../student-frontend/src/utils/sequencedCache.js) | `createSequencedCache({ load, ttl })`：**带账号代次的进程内缓存**。TTL 复用 + 写入前核对代次（`createLatest`）+ 失败不缓存；`invalidate()` 同时清值并作废在途，`clear()` 只清值不动代次。解决「登出清了缓存、在途响应又把 A 的数据写回来」的跨账号泄漏 | `AiGridPreview` 的学生姓名表 |
| [`tokenRenewal.js`](../../../student-frontend/src/utils/tokenRenewal.js) | `absorbRenewalTokens(headers, { generation, setToken, storeMediaToken })`：滑动续期凭据的**落盘判定**，代次不符（期间登出/换号）一律丢弃；`generation` 必传，缺省抛 `TypeError`（否则会静默停掉续期）。代次复用 `userScopedGeneration()`，不另立第二份「换人」信号 | `apiUrl.absorbRenewal`、`httpClient` 与 `secureAxios` 拦截器 |
| [`undoRecorder.js`](../../../student-frontend/src/utils/undoRecorder.js) | 撤销登记的**唯一入口**：校验 spec、发送、失败弱提示（绝不静默）、成功后刷新 Ctrl+Z 可用态、批次不逐条刷；另有 `newUndoBatchId`、`rowSnapshot`（从全表快照取完整行）。此前全库 6 种写法各自决定失败反馈，三条写成 `.catch(() => {})` | 所有写路径（`useUndo`、`useTableCRUD`、各业务组件） |
| [`updateToastOnce.js`](../../../student-frontend/src/utils/updateToastOnce.js) | 「发现新版本」提示条按版本只弹一次：`isUpdateToastShown` / `markUpdateToastShown(version, storage?)`，用 localStorage 记已弹过的版本号（应用级、跨启动），同版不重复弹、出新版再弹；存储被禁时降级为会话内记忆，不抛错。与「忽略此版本」（`useTodoCenter`，连待办一起移除）是两件事 | `App.vue` 的 `update-state` 处理 |
| [`weekDates.js`](../../../student-frontend/src/utils/weekDates.js) | 「星期列 → 具体日期」的唯一口径：`formatDateLabel`（`2026.3.1`，月和日不补零；非法与不存在日期返回空串）、`buildWeekDateMap(baseMonday, days)`、`currentWeekDateMap`、`weekdayNameOf`。**按星期名取而不按列下标取**（表头可拖拽，按下标会在拖完对不上） | `GridView` 列头、课表页、值日页 |
| [`scrollFollow.js`](../../../student-frontend/src/utils/scrollFollow.js) | 流式文本块「内容在长、视口要不要跟着走」的纯判定：`isNearBottom(metrics, eps=16)`、`resolveStick({ live, stick, metrics, source })`。**只有滚动事件才重新判定位置**，长高阶段沿用意图 —— 若拿长高后的实时距离判定，第一帧就会被误判成「用户翻上去了」，跟随当场断掉。全页消息列表与思考链小窗共用同一套口径 | `v-follow-scroll`（`directives/followScroll.js`） |
| [`composerHeight.js`](../../../student-frontend/src/utils/composerHeight.js) | AI 输入框「1 行起步、最多 4 行、再多内部滚动」的高度口径：`composerMaxHeight({ lineHeight, paddingV, borderV })`（行数常量 `INPUT_MAX_ROWS=4`）、`fitComposerHeight(contentHeight, maxHeight)` → `{ height, overflow }`。高度必须写成具体像素才能走公共 `.anim-height` 过渡（auto 之间没有插值），所以每次输入都按内容重算；行高/内边距/边框从 `getComputedStyle` 现读，不写死 | `AiComposer`（镜像 textarea 量内容高度） |
| [`dutyColumns.js`](../../../student-frontend/src/utils/dutyColumns.js) | 前端「值日列名」的唯一来源：`ALL_COLUMN`（内置「全部」列）、`CYCLES`、`WEEKDAYS`、`GROUP_TYPES`、`MAX_GROUPS`、`cleanColumns`、`bigColumnNames(groupType, count)`（由「任务分组 + 数量」派生，不落库）、`withoutAllColumn`。另含值日 `cells/settings` 的按模式拆包 `unpackDutyModeField(field, mode)`、提案标题判模式 `dutyModeFromLabel(label)`、预览模式选择 `pickDutyPreviewMode(field, preferred)`（与后端 `services/dutyMode.js` 同口径；AI 预览漏拆包会把 daily/big 当成劳动项目）。列名规则必须与后端 `services/dutyConfig.js` 一致 | 值日设置、值日页、大扫除、AI 提案网格预览 |
| [`dutyIndex.js`](../../../student-frontend/src/utils/dutyIndex.js) | `accumulateDutyIndex(dailyRows, weights)`：值日指数（公平账本）的**唯一累加口径**。逐日快照按「项目 × 星期」乘权重记到姓名下，非数字 / 缺失权重整格跳过；展示值与排表账本只差结算区间，不许各写一遍 | `DutyView` 的两个消费点、公平账本 |
| [`dutyGridPreview.js`](../../../student-frontend/src/utils/dutyGridPreview.js) | `buildDutyGrid(cellsField, settingsField, mode)`：AI 提案预览把值日文档还原成 GridView 的纯函数。先按 `{daily,big}` 拆包（字段本身及模式值都可能是 JSON 文本），再按「劳动项目 × 星期」生成行，一天多人拆多行并首行跨行合并；姓名既接受数组也接受「张三、李四」文本。**没有这个函数时预览会把 daily/big 当项目、岗位名当星期，或者直接渲染成空网格** | `AiGridPreview`、`duty/duty-enum-roundtrip.test.js` |
| [`proposalPreviewRows.js`](../../../student-frontend/src/utils/proposalPreviewRows.js) | 五个纯函数：① `buildDocPreviewRows(values, before)` 把 doc 类整块写入（settings/cells/items）按「字段 → daily/big 模式 → 第一层项」拆成 `{field, mode, item, from, to}` 行，模式值为空时不出行，JSON 文本也能解开；② `selectBatchGridDocOps(ops, gridTables)` 从 `propose_batch` 里挑出 `action:'doc'` 且属于网格家族的 op 交给 `AiGridPreview`，设置表/行式 op 不误入网格。③ `displayProposalField(field, value)` 只把清单里的布尔字段（`包含这一天`）从 1/0、true/false 转成「是/否」，不改 proposal.payload；④ `buildBatchUpdateTable(diffs)` 把 `propose_update_many` 的逐记录 diff 转成「列 = 变更字段并集、行 = 记录」的表格数据，单元格带 `{from,to,changed}` 供 `DynamicTable` 的 `batchDiffCell` 插槽显示划线旧值 → 新值并高亮。⑤ `buildBatchOpTables(ops, isHidden)` 把 `propose_batch` 的跨表 op 按表分组，列 = 操作/记录/业务字段并集，行 = 每条 op；`update` 读**顶层 `op.changes`**（旧 bug 误读 `op.data.changes`，导致「无改动字段」）；列取 `before + 新值` 并集，所以删除/修改也展示完整旧行，改过的字段由 `op.diff` 生成 `{from,to,changed}` 走 `batchDiffCell` 高亮。真源 `GRID_TABLES` 与隐藏字段表都由调用方传入，不在这里抄第二份。**此前直接 `JSON.stringify(values)` 输出 `settings {"daily":{},"big":{...}}` 整块原始 JSON，批量里的 `duty_layout` 只显示截断摘要，倒计时布尔列裸显 `1`，批量修改是纵向 diff 列表，跨表操作只是截断摘要** | `AiProposalTable`、`ai/doc-proposal-preview.test.js` |
| [`dutyWeightGroups.js`](../../../student-frontend/src/utils/dutyWeightGroups.js) | 权重表**多子行联动**：`pickEditedText`（与旧值逐行比对，挑出用户刚改的那格）、`parseWeightText`（空/非数字 → 0，越界夹到 `[min,max]`）、`resolveWeightGroups`（把改动同步到该项目所有天；一维按均值口径比对）。底层一个项目只有一个权重值，多行只是同一值的展示 | `DutyView` 权重表 |
| [`licenseDocs.js`](../../../student-frontend/src/utils/licenseDocs.js) | 第三方许可证**英文原文**按需加载：`LICENSE_TEXTS`（7 份，`?raw` 构建期内联）。只含英文原文，**不许手写或翻译正文**（译文不具法律效力，中文说明在 `AboutView` 的 `LICENSE_ZH`） | `AboutView` 的协议弹窗（动态 import） |
| [`albumGridRows.js`](../../../student-frontend/src/utils/albumGridRows.js) | 相册「组内按行虚拟裁剪」：`visibleGridRows(...)` 按视口算出该渲染哪几行（每行一个绝对定位容器），把「一天几千张」从整组 `v-for` 降到一屏。**只裁到日期组不够** —— 组内仍是全量渲染时，改窗口、每 80ms 量一次视口、FLIP 都要遍历全部格子，这正是「一天照片多就无响应」的根因 | `AlbumView` |
| [`fastStartup.js`](../../../student-frontend/src/utils/fastStartup.js) | 「快速启动」偏好的唯一来源：`FAST_STARTUP_KEY`（`fastStartup`）、`readFastStartup`（默认开）、`writeFastStartup`。`main.js` 在启动关键路径上**同步**读 localStorage（走接口会变成「先等一个接口才知道要不要等接口」），设置页性能面板负责写；读写共用这里的 key | `main.js`、`SettingsView` 性能面板、`DashboardView` |
| [`accountPrefs.js`](../../../student-frontend/src/utils/accountPrefs.js) | v5 账号备份里「随账号走的显示偏好」白名单：`collectAccountPrefs` 导出时收集、`applyAccountPrefs` 恢复时按白名单写回。主题、背景、快速启动、桌面组件、U 盘等**设备级**设置刻意不进包；后端白名单在 `services/accountPrefs.js`，两份清单由对账判据锁住 | `SettingsView.exportDb`、`Login.restoreFromZip` |
| [`thumbCachePolicy.js`](../../../student-frontend/src/utils/thumbCachePolicy.js) | 缩略图缓存淘汰策略：`MAX_KEEP`（1500 个真 blob）、`IDLE_KEEP`、`MISS_MAX`（3000 个空标记）、`IDLE_AFTER_MS`、`planEviction({ urls, keepIds, liveCount, lastUsed, idle })`。**判据只看真 blob 数**，`''` 标记按条数单独封顶 —— 混在一起算时，攒够几千个空标记后每次滚动都会把几乎所有非可见 blob 撤光，滚回去重新 `createObjectURL` 就是一串闪动 | `useThumbBatch` |
| [`aiFloatingResize.js`](../../../student-frontend/src/utils/aiFloatingResize.js) | AI 助手浮窗边缘缩放的纯决策：`resizePanelRect({dir,left,top,width,height}, dx, dy, viewport)` 处理四边/四角，左/上边拖动保持对侧不动；`PANEL_MIN_W/H` 与 CSS `maxWidth/maxHeight` 同口径钳制，尺寸/位置一律取整避免逐帧抖动；`AI_PANEL_HANDLES` 给模板八个手柄的方向与光标 | `App.vue` 的浮窗手柄、`ui/ai-floating-resize.test.js` |
| [`viewerPan.js`](../../../student-frontend/src/utils/viewerPan.js) | 查看器拖动平移的纯计算：`PAN_MIN_ZOOM`、`panBounds({ mediaW, mediaH, stageW, stageH, zoom, rotation })`、`clampPanValue(x, y, bounds)`。图片在 flex 里居中，两侧可露出余量 = （缩放后尺寸 − 舞台尺寸）÷ 2；旋转 90/270 时视觉宽高互换，要换着算 | `useViewerPan` |
| [`classScope.js`](../../../student-frontend/src/utils/classScope.js) | 切班的渲染代次：`classScopeKey` 与 `bumpClassScope()`，作废 KeepAlive 缓存实例 | 各业务视图的 KeepAlive key |
| [`dutyPersonKey.js`](../../../student-frontend/src/utils/dutyPersonKey.js) | 值日排表里「人」的统一标识：`id:<学生id>` 与 `name:<姓名>`，只在此处转换 | 值日排表、指数账本 |
| [`studentLabel.js`](../../../student-frontend/src/utils/studentLabel.js) | `formatStudentLabel(name, xuehao)` / `studentRowLabel(student)`：候选显示「姓名 · 学号」，无学号标「临时」。只管显示、不参与写入；同名靠学号区分 | 加减分/请假候选、班干部候选、座位与值日格内候选、导入同名弹窗 |
| [`candidatePopupPosition.js`](../../../student-frontend/src/utils/candidatePopupPosition.js) | 五处学生候选浮层统一定位纯函数：`computeCandidatePopupPos(rect, layoutW, layoutH, opts)` 宽取 `offsetWidth`（不受弹窗回弹 scale 影响）、中心反推边缘、`overflowY: flip`(上翻)/`clamp`(座位表贴底)；`positionCandidatePopup(el)` 从 DOM 取尺寸；`afterDialogAnimations(el)` 等祖先 `.dialog-card` 的 WAAPI/CSS 动画结束 | `StudentCandidatePopup`、`candidate-popup-position.test.js` |
| [`studentDeleteMessage.js`](../../../student-frontend/src/utils/studentDeleteMessage.js) | `studentDeleteMessage(name, rel)`：删除确认文案单源，有引用时逐行列影响并写明「提示条 / 设置页更改审查」两个撤销途径，无引用时短文案 | `ProvisionalStudentsDialog`、`ClassroomView` 的级联删除确认 |
| [`todoNavigation.js`](../../../student-frontend/src/utils/todoNavigation.js) | 通知中心「去处理」的模块级意图序号，与 URL query 解耦，解决同路由重复点时 router 判 duplicated、watch 不触发的问题：`requestProvisionalPanel()` / `provisionalIntent` 开临时学生弹窗；`requestSeatSettings()` + `takeSeatSettingsIntent()` 开临时表设置（游标保证一次点击只弹一次，挂载时已递增的那次也能补上） | `App.vue` 的 `goToTodo`、`ClassroomView` 的临时学生弹窗 watch、`SeatView` 的设置弹窗 watch + onMounted |
| [`rowReorder.js`](../../../student-frontend/src/utils/rowReorder.js) | 表格行拖拽按行对象定位落位，过滤或排序后不会改到看不见的行 | `DynamicTable` 的父级 |
| [`scoreAggregate.js`](../../../student-frontend/src/utils/scoreAggregate.js) | 成绩统计按 `student_id` 认人聚合，历史记录没有 id 时才退回姓名 | 成绩统计、首页人数 |
| [`todoInvalidator.js`](../../../student-frontend/src/utils/todoInvalidator.js) | 写成功后广播事件，通知中心收到即重拉待办，不新增 IPC 通道 | `httpClient` 成功拦截器 |
| [`virtualRows.js`](../../../student-frontend/src/utils/virtualRows.js) | 固定行高的可见行窗口纯计算，供卡片列表虚拟滚动 | 相册等长列表 |
| [`addActionRoute.js`](../../../student-frontend/src/utils/addActionRoute.js) | `isAddActionForRoute(route, name)`：`?action=add` 只在本页命中。KeepAlive 缓存页的 `watch` 在 `deactivated` 后仍活着，只判 `action` 会让「去登记请假」同时打开班费/值日/加分的新增弹窗 | 7 个带 `action` watcher 的页面 |
| [`historyLoadGuard.js`](../../../student-frontend/src/utils/historyLoadGuard.js) | `shouldReloadHistory({ weeks, selectedWeek, mode, loadedMode })`：历史 tab「数据已在就不再重复拉」的纯判定；周列表为空、选中周失效、值日维度变了才拉，避免「管理 ↔ 历史」来回切反复请求 | `SeatView`、`DutyView` |
| [`pinyinSearch.js`](../../../student-frontend/src/utils/pinyinSearch.js) | 前端「文本 / 拼音」命中的唯一实现（全拼、首字母、多音字）；中文关键字直接 `includes`，字母才走 `pinyin-match`，设置页 / 导出面板 / 表格搜索共用 | `SearchDialog`、设置页、导出面板、表格搜索 |
| [`searchShortcut.js`](../../../student-frontend/src/utils/searchShortcut.js) | `isGlobalSearchShortcut(e)`：Ctrl+K（Win/Linux）或 Cmd+K（macOS）触发全局搜索的纯判定，不抢 Shift/Alt 组合 | `App.vue` |

### 5. 指令

- [`passwordReveal.js`](../../../student-frontend/src/directives/passwordReveal.js) · `v-pwd`：密码框右侧的「小眼睛」，点一下明文、再点一下还原。给任意 `<input type="password">` 加一个 `v-pwd` 即可，所有页面（登录 / 设置 / 引导 / 恢复 / 导出 / API Key）共用一套。主入口与引导窗口入口都要 `app.directive('pwd', vPwd)`。
  - **只追加按钮，绝不改 DOM 结构**：最初把 input 包进 `<span>` 再放按钮，Vapor 的 `v-if` 锚点会断 —— 切换登录/注册形态后输入框再也回不来（对照实验：去掉指令一切正常）。现在按钮作为绝对定位节点追加到 input 的父级，父子关系一概不动。
  - 因此位置不能用 CSS `right: 6px`（限宽输入框会跑框外），由 `eyeOffset()` 按 input 与父级 padding box 的实际矩形算，`ResizeObserver` 跟随尺寸变化。
  - 父级为 `static` 时临时补 `position: relative`，卸载时还原（`data-pwd-parent` 标记），不影响别的绝对定位元素。
- [`followScroll.js`](../../../student-frontend/src/directives/followScroll.js) · `v-follow-scroll`：流式文本块的滚动跟随（AI 思考链 / 子助手轨迹这类 `max-h-40 overflow-auto` 小窗）。内容长高时把视口带到最新一行；用户上滑即停、滑回底部再恢复；绑定值为 `false`（历史会话 / 本轮已结束）时永不自动滚，打开就停在开头。判定复用 [`scrollFollow.js`](../../../student-frontend/src/utils/scrollFollow.js)，收缩与 `MutationObserver` 全部登记在 `createDisposables()`，卸载即释放。
  - **不能只监听 scroll 或只监听尺寸**：逐字追加改的是文本节点（`characterData`），不是子元素；且长高本身会把视口「推离」底部，所以只有 scroll 事件才重判位置。
  - 内层 CSS 必须配 `overflow-anchor: none`：否则 Chromium 的滚动锚定会自己微调 `scrollTop` 去稳住头部，和指令写的值互相打架（表现为抖动）。
- 弹窗预取没有指令：用 [`dialogPrefetch.js`](../../../student-frontend/src/utils/dialogPrefetch.js) 的 `prefetch(loader)`，模板写 `@mouseenter="prefetch(loadXxxDialog)"`（32ms 防抖）；指令方案在 Vapor 下签名不兼容，已全量迁走。
- 遮罩点击提示不是指令，而是 [`dialogOverlayPulse.js`](../../../student-frontend/src/utils/dialogOverlayPulse.js) 的全局事件委托。

### 6. 独立窗口（引导 / 迁移）

| 文件 | 职责 |
| --- | --- |
| [`subwindows/setup/main.js`](../../../student-frontend/src/subwindows/setup/main.js) | 首次引导入口：`setupApiClient` + `applyTheme` 后挂载 |
| [`subwindows/setup/Setup.vue`](../../../student-frontend/src/subwindows/setup/Setup.vue) | 欢迎页 + 分步表单（注册、班级信息、主题） |
| [`subwindows/migration/main.js`](../../../student-frontend/src/subwindows/migration/main.js) | 迁移入口：仅 `applyTheme` + 挂载 |
| [`subwindows/migration/Migration.vue`](../../../student-frontend/src/subwindows/migration/Migration.vue) | 数据库迁移窗口（进度、失败态、打开目录） |

工具箱与桌面小组件见 [widgets.md](../widgets.md)。

### 7. 静态资源（`public/`）

| 文件 | 说明 |
| --- | --- |
| `NotoSansSC-6.ttf` / `.ttf.gz` | PDF 中文字体源；`.ttf` 不进安装包，`.gz` 随包 |
| `logo.png` / `logo-icon.png` | 应用 Logo / 图标版 |
| `favicon.svg` | 站点图标 |
| `glass-bg.jpg` / `glass-bg-opt.jpg` | 毛玻璃背景原图与压缩版（长边 2560） |
| `alipay.jpg` / `wechatpay.png` | 关于页收款码 |

### 8. 根目录其他文件

| 文件 | 说明 |
| --- | --- |
| [`dev-vite.js`](../../../student-frontend/dev-vite.js) | Vite 启动器：`--vue36` 切 Vue 3.6 通道、`build` 子命令；见 [build-and-branches.md](../topics/build-and-branches.md) |
| [`vite.config.js`](../../../student-frontend/vite.config.js) | 5 入口构建、非阻塞 CSS、warmup、代理 |
| [`vite.perf.config.js`](../../../student-frontend/vite.perf.config.js) | 性能测量配置（端口 5174/5175，代理 3100） |
| [`resize-bg.mjs`](../../../student-frontend/resize-bg.mjs) | 背景图压缩（sharp） |
| `package.json` | 前端依赖与脚本（`dev` / `build` / `preview`） |

### 9. 代码检查

- 根目录 [`eslint.config.mjs`](../../../eslint.config.mjs)，`npm run lint` 一次跑 `student-frontend/src`、`student-backend`、`electron`。
- 只做低级错误护栏：不启用 `eslint:recommended` 与审美类 vue 规则，不挂进 `build`，不扫 `testjs/`。

---

## 注意事项

- **主题只走 store**：切主题统一调 `useThemeStore().applyTheme()`（主题仓库的应用主题方法）（`data-theme`（主题标识属性）/ CSS 变量 / 背景图 / `theme-chrome`（通知主进程换窗口外观的 IPC）一起下发）；各窗口入口都先 `applyTheme()`（应用主题函数）再挂载，否则首帧是默认主题。
- **token 只走 `authStorage`**：`token`（登录令牌）/ `currentUser`（当前用户）的裸存储键只能出现在 `authStorage.js`（登录态唯一读写模块）（`behavior/sfc-conventions.test.js`（架构标准行为测试）会扫全量 SFC（单文件组件）拦截）。
- **请求与资源地址统一封装**：接口经 `setupApiClient`（axios 装配函数，带 token、退避重试与安全通道）装配的实例，图片 / 背景用 `apiUrl`（拼接口地址）/ `resourceUrl`（拼资源地址并附 token）追加 token；直接拼裸地址会漏掉重试与鉴权。
- **主题 CSS 按需加载**：主题样式由 `themeLoader.js`（主题样式加载器）按主题加载。夜间配色按「主题 + 日/夜」精确拆分：`theme-base-night.css` / `theme-glass-night.css` / `theme-glass2-night.css` 三份互不重叠（各自只含共用块 + 本主题专属块），避免任一方白下对方专属段；新增主题或配色要落到对应 `theme-*.css`（各主题样式文件），改完跑 `radius-audit.js`（圆角使用审计脚本）与主题切换检查。
- **新增窗口入口要登记构建**：独立窗口的 HTML 入口必须写进 `vite.config.js`（Vite 构建配置）的 `rollupOptions.input`（Rollup 打包入口清单），否则打包后找不到页面；入口脚本按 `widgets.md` 的做法先 `applyTheme()`（应用主题函数）再挂载。

- `aiFileTypes.js`：AI 附件入口的文件类型白名单与上限（10 个），上传前拦截不支持的格式。
- `retentionPolicy.js`：保留期档位与文案单一来源（7 天 / 一个月 / 半年 / 永久），设置页与账号数据管理弹窗共用。
---
