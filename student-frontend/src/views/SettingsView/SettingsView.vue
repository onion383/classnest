<template>
  <div class="settings-view h-full">
    <!-- 顶部标题栏 -->
    <div class="w-full bg-surface shadow-md rounded-xl mb-6 px-5 py-3 border border-border min-h-[4.5rem] flex items-center justify-between gap-4">
      <div class="flex items-center gap-4 flex-wrap">
        <h1 class="text-2xl font-bold text-text flex items-center gap-2"><IconGlyph name="settings" /> 系统设置</h1>
      </div>

      <!-- 设置项搜索：输入即匹配，结果以悬浮弹窗形式出现在搜索框下方 -->
      <div class="relative flex-shrink-0">
        <input
          ref="settingsSearchInput"
          v-model="settingsSearch"
          type="text"
          aria-label="搜索设置项"
          @focus="onSettingsSearchFocus"
          @blur="onSettingsSearchBlur"
          @keydown.down.prevent="moveSearchActive(1)"
          @keydown.up.prevent="moveSearchActive(-1)"
          @keydown.enter.prevent="confirmSearchActive"
          class="block h-9 w-64 pl-[60px] pr-9 border border-border rounded-lg bg-bg text-sm text-text transition-theme focus:outline-none focus:border-primary"
        />
        <span class="absolute left-3 top-1/2 -translate-y-1/2 text-sm text-text-muted pointer-events-none">搜索</span>
        <span class="absolute left-12 top-1/2 -translate-y-1/2 w-px h-4 bg-border pointer-events-none"></span>
        <span class="absolute right-3 top-1/2 -translate-y-1/2 flex items-center text-text-muted pointer-events-none"><IconGlyph name="search" :size="16" tint="current" /></span>
      </div>

      <!-- 结果悬浮弹窗：与对话框窗口（删除确认 / 数据迁移等）同一套毛玻璃材质，即 .bg-surface 玻璃卡片。
           Teleport 到 body 且行内强制 position: fixed：毛玻璃主题下 .bg-surface 会把 position 设为
           relative 并附加 contain: paint，留在原位置会被裁切、退化为普通流内元素，无法悬浮。 -->
      <Teleport to="body">
        <!-- 空态时把 overflow 锁成 hidden：否则空态块的入场位移会短暂撑出可滚动区域，
             滚动条闪一下再消失，居中的内容跟着横向跳一下。 -->
        <Transition name="settings-search-popup">
          <div
            v-if="settingsSearchOpen"
            ref="settingsSearchPopup"
            class="settings-search-popup fixed z-[10002] bg-surface rounded-lg shadow-card"
            :style="{ position: 'fixed', left: searchPopup.left + 'px', top: searchPopup.top + 'px', width: searchPopup.width + 'px', height: '320px', overflow: settingsSearchResults.length ? 'auto' : 'hidden' }"
          >
            <template v-if="settingsSearchResults.length">
              <div
                v-for="(item, idx) in settingsSearchResults"
                :key="item.id"
                @mousedown.prevent="goToSettingsSection(item)"
                @mouseenter="searchActiveIndex = idx"
                class="settings-search-row px-3 py-2 text-sm text-text cursor-pointer truncate"
                :class="idx === searchActiveIndex ? 'bg-info/20' : 'hover:bg-info/10'"
                :style="{ animationDelay: Math.min(idx, 10) * 30 + 'ms' }"
              >{{ item.label }}</div>
            </template>
            <!-- 无匹配：与全局搜索（SearchDialog）空态同款版式（图标 + 文案 + 清除搜索按钮）。
                 搜不到时最该做的是换个词或清掉重来，给个一键清除的入口比让用户自己退格更快。 -->
            <div v-else class="settings-search-empty">
              <svg class="settings-search-empty-icon" viewBox="0 0 48 48" fill="none" stroke="currentColor" stroke-width="1.5" aria-hidden="true">
                <circle cx="21" cy="21" r="12" opacity="0.75" />
                <path d="M30 30l10 10" stroke-linecap="round" opacity="0.85" />
              </svg>
              <p class="settings-search-empty-text">无匹配的设置项</p>
              <!-- mousedown.prevent：避免按钮按下瞬间输入框先失焦、弹窗被收起，点击就落空了 -->
              <button type="button" class="bg-info text-text-inverse px-4 py-2 rounded flex items-center gap-1.5" @mousedown.prevent @click="clearSettingsSearch">清除搜索</button>
            </div>
          </div>
        </Transition>
      </Teleport>
    </div>

    <!-- ========== 账号管理 ========== -->
    <div class="mb-6">
      <h2 id="settings-section-account" class="text-xl font-semibold text-text mb-4 flex items-center gap-2"><IconGlyph name="user" :size="20" /> 账号管理</h2>

      <div class="bg-surface rounded-lg border border-border p-6">
        <h3 class="text-lg font-semibold text-text mb-4">账号信息</h3>
        <div class="flex items-center justify-between flex-wrap gap-4">
          <div class="space-y-2 text-text-secondary">
            <p><span class="text-text-muted">当前用户：</span>{{ user.username }}</p>
            <p><span class="text-text-muted">权限：</span>{{ user.role === 'teacher' ? '班主任' : '科任老师' }}</p>
            <!-- 当前班级：多班级才给「切换」。点开的和首页齿轮是同一个班级弹窗
                 （下拉切班 + 铅笔改名 + 新建班级），两处不再各做一套。
                 单班账号只显示班名，没有可切的东西。 -->
            <div class="flex items-center gap-2 flex-wrap">
              <span><span class="text-text-muted">当前班级：</span>{{ currentClassName || '—' }}</span>
              <!-- 入口始终显示：单班时也用它打开目录（改名 / 新建班级） -->
              <button type="button" @click="openClassDialog" @mouseenter="prefetch(loadClassInfoDialog)"
                class="glass-switch">管理班级</button>
            </div>
          </div>
          <div class="flex gap-3">
            <button @click="openModal('username')" class="bg-primary hover:bg-primary-hover text-text-inverse px-4 py-2 rounded transition-theme">修改用户名</button>
            <!-- 明文 / 无密码两档没有登录密码，也就没有「修改密码」可改：设密码请走「安全等级」 -->
            <button v-if="hasLoginPassword" @click="openModal('password')" class="bg-info hover:bg-info-hover text-text-inverse px-4 py-2 rounded transition-theme">修改密码</button>
            <button @click="openModal('export')" class="bg-warning hover:bg-warning-hover text-text-inverse px-4 py-2 rounded transition-theme" :disabled="busyExport">导出账号备份</button>
            <button @click="confirmLogout" class="bg-danger hover:bg-danger-hover text-text-inverse px-4 py-2 rounded transition-theme">退出登录</button>
          </div>
        </div>

        <!-- 安全等级：明文 / 免密 / 普通密码 / 超级隐私（明文可升级为加密） -->
        <div class="mt-6 pt-5 border-t border-border">
          <div class="flex items-center gap-4">
            <label class="text-sm font-medium text-text w-40 flex-shrink-0">安全等级</label>
            <div class="w-80">
              <AppSelect
                aria-label="安全等级"
                :model-value="securityLevel"
                :options="securityLevelOptions"
                :disabled="securityLevelLoading || busySecurityLevel"
                @change="onSecurityLevelChange"
              />
            </div>
            <span class="text-xs text-text-muted">{{ securityLevelHint }}</span>
          </div>
        </div>

        <!-- 登录保持：多久不用才需要重新登录（按账号存，同一账号下的多个班共用一套） -->
        <div class="mt-6 pt-5 border-t border-border">
          <div class="flex items-center gap-4">
            <label class="text-sm font-medium text-text w-40 flex-shrink-0">登录保持</label>
            <div class="w-80">
              <AppSelect
                aria-label="登录保持"
                :model-value="loginPolicyDays"
                :options="loginPolicyOptions"
                :disabled="loginPolicyLoading || busyLoginPolicy"
                @change="onLoginPolicyChange"
              />
            </div>
            <span class="text-xs text-text-muted">{{ loginPolicyHint }}</span>
          </div>
        </div>
      </div>
    </div>

    <!-- 切换为超级隐私后的恢复词：与注册共用同一个弹窗，同样强制下载 + 抄写前 3 词 -->
    <RecoveryKeyDialog
      v-if="recoveryMounted"
      :visible="!!privacyPhrase"
      :phrase="privacyPhrase"
      :username="user.username"
      title="保存恢复词"
      description="已切换为超级隐私模式。恢复词是忘记密码时的唯一凭证，只显示这一次；请先下载到本地，再抄写前 3 个词完成确认。"
      confirm-text="我已抄写并保存"
      @confirm="onPrivacyPhraseSaved"
    />

    <!-- 修改密码 → 忘记密码：已登录，账号已知 —— 不列账号，直接用本机库验证当前账号 -->
    <LocalRecoverDialog
      :visible="localRecoverVisible"
      :slug="(user && user.dbSlug) || ''"
      :username="(user && user.username) || ''"
      @done="onLocalRecoverDone"
      @close="localRecoverVisible = false"
    />

    <!-- 内嵌弹窗：切换安全等级 -->
    <DialogShell :visible="securityDialog.open" :z-index="10001" @overlay="closeSecurityDialog">
        <div class="dialog-card bg-surface rounded-lg p-6 w-[26rem] border border-border shadow-lg">
          <h3 class="text-lg font-bold text-text mb-3">切换安全等级</h3>
          <p class="text-sm text-text-secondary mb-4">{{ securityDialogMessage }}</p>
          <input v-pwd v-if="securityNeedsCurrent" v-model="securityDialog.password" type="password" placeholder="当前登录密码" autocomplete="current-password" class="border border-border bg-surface text-text p-2 w-full mb-3 rounded" aria-label="当前登录密码"/>
          <input v-pwd v-if="securityNeedsNew" v-model="securityDialog.newPassword" type="password" placeholder="新登录密码（至少 6 位）" autocomplete="new-password" class="border border-border bg-surface text-text p-2 w-full mb-3 rounded" aria-label="新登录密码（至少 6 位）"/>
          <!-- 二次确认：首次设密码打错一个字就进不去自己刚设的墙。普通密码还能在原机走本机信息恢复，
               超级隐私只有恢复词，所以提示语按目标等级分开（见 securityNewPwdHint） -->
          <input v-pwd v-if="securityNeedsNew" v-model="securityDialog.confirmPassword" type="password" placeholder="再次输入新登录密码" autocomplete="new-password" class="border border-border bg-surface text-text p-2 w-full mb-1 rounded" aria-label="再次输入新登录密码"/>
          <!-- 同样不在输入过程提示「一致 / 不一致」，只保留按目标等级区分的说明 -->
          <p v-if="securityNeedsNew" class="text-xs text-text-muted mb-3">{{ securityNewPwdHint }}</p>
          <p v-if="securityDialog.error" class="text-sm text-danger mb-3">{{ securityDialog.error }}</p>
          <div class="flex justify-end gap-2">
            <button @click="closeSecurityDialog" class="bg-surface-hover text-text px-4 py-2 rounded border border-border transition-theme">取消</button>
            <button @click="confirmSecurityLevel" :disabled="busySecurityLevel" class="bg-primary hover:bg-primary-hover text-text-inverse px-4 py-2 rounded transition-theme disabled:opacity-50">{{ busySecurityLevel ? '切换中…' : '确认切换' }}</button>
          </div>
        </div>
    </DialogShell>

    <!-- ========== 学期设置 ========== -->
    <div class="mb-6">
      <div class="flex items-center justify-between mb-4">
        <h2 id="settings-section-semester" class="text-xl font-semibold text-text flex items-center gap-2"><IconGlyph name="calendar" :size="20" /> 学期设置<AppHelp text="座位快照按天补存与座位指数结算均以当前学期范围为准" aria-label="学期范围说明" /></h2>
        <button
          @click="openAddSemester"
          :disabled="busySemester"
          class="bg-primary hover:bg-primary-hover text-text-inverse px-4 py-2 rounded transition-theme disabled:opacity-40 disabled:cursor-not-allowed"
        >新建学期</button>
      </div>

      <div class="bg-surface rounded-lg border border-border p-6">
        <div class="flex items-center gap-4 mb-6">
          <label class="text-sm font-medium text-text w-40 flex-shrink-0">选择学期</label>
          <div class="w-64">
            <AppSelect aria-label="选择学期" :model-value="semesterId" :options="semesterOptions" placeholder="选择学期" @change="onSelectSemester" />
          </div>
          <button
            @click="openRenameSemester"
            :disabled="!semesterId"
            class="bg-surface-hover text-text border border-border px-4 py-2 rounded transition-theme disabled:opacity-40 disabled:cursor-not-allowed"
          >重命名学期</button>
          <button
            @click="requestDeleteSemester"
            :disabled="!semesterId || busySemester"
            class="bg-danger text-text-inverse px-4 py-2 rounded transition-theme disabled:opacity-40 disabled:cursor-not-allowed"
          >删除学期</button>
        </div>
        <div class="flex items-center gap-4 mb-2">
          <label class="text-sm font-medium text-text w-40 flex-shrink-0">学期开始时间</label>
          <input
            type="date"
            v-model="semesterStart"
            @input="semesterDateErrorText = ''"
            aria-label="学期开始时间"
            :class="{ 'border-danger': semesterDateError || semesterDateErrorText }"
            class="border border-border bg-bg text-text px-3 py-2 rounded-lg"
          />
        </div>
        <div class="flex items-center gap-4 mb-2">
          <label class="text-sm font-medium text-text w-40 flex-shrink-0">学期结束时间</label>
          <input
            type="date"
            v-model="semesterEnd"
            @input="semesterDateErrorText = ''"
            aria-label="学期结束时间"
            :class="{ 'border-danger': semesterDateError || semesterDateErrorText }"
            class="border border-border bg-bg text-text px-3 py-2 rounded-lg"
          />
        </div>
        <!-- 校验错误：结束早于开始。存反了会让值日/座位的快照补存整段跳过（范围上界 < 下界），
             而结束日期正是那两处的补存范围上界 —— 必须在写库前拦住。 -->
        <p v-if="semesterDateError || semesterDateErrorText" class="text-sm text-danger mb-2 ml-44">
          {{ semesterDateErrorText || semesterDateError }}
        </p>
        <div class="flex items-center gap-4 mb-2">
          <label class="text-sm font-medium text-text w-40 flex-shrink-0">本学期时长</label>
          <span class="text-sm text-text-secondary">{{ semesterWeeks ? `共 ${semesterWeeks} 周` : '—' }}</span>
        </div>
        <div class="flex items-center gap-4 mb-4">
          <div class="w-40 flex-shrink-0"></div>
          <button
            @click="saveSemesterSettings"
            :disabled="!semesterId || !semesterDatesDirty || busySemesterDate || !!semesterDateError"
            class="bg-primary hover:bg-primary-hover text-text-inverse px-4 py-2 rounded transition-theme disabled:opacity-40 disabled:cursor-not-allowed"
          >{{ busySemesterDate ? '保存中…' : '保存日期' }}</button>
          <span v-if="!semesterDatesDirty && !busySemesterDate" class="text-xs text-text-muted">日期未改动</span>
        </div>
      </div>
    </div>

    <!-- 增加学期（小弹窗：输入学期名；起止日期由后端按当前月份推算，之后可在上面调整） -->
    <DialogShell :visible="showAddSemester" :z-index="10003" overlay-class="bg-black/40" @overlay="showAddSemester = false">
          <div class="bg-surface p-6 rounded-xl w-[26rem] shadow-card dialog-card border border-border">
            <h3 class="text-lg font-bold text-text mb-4">新建学期</h3>
            <input
              v-model="newSemesterName"
              placeholder="请输入学期名，如：2026秋季学期"
              class="border border-border bg-surface text-text px-3 py-2 rounded w-full mb-4"
              @keydown.enter="confirmAddSemester" aria-label="请输入学期名，如：2026秋季学期"/>
            <div class="flex justify-end gap-2">
              <button @click="showAddSemester = false" class="bg-surface-hover text-text border border-border px-4 py-2 rounded transition-theme cursor-pointer">取消</button>
              <button @click="confirmAddSemester" class="bg-primary hover:bg-primary-hover text-text-inverse px-4 py-2 rounded transition-theme cursor-pointer">保存</button>
            </div>
          </div>
    </DialogShell>

    <!-- 修改学期名（小弹窗：输入新名字，确定后即时保存） -->
    <DialogShell :visible="showRenameSemester" :z-index="10003" overlay-class="bg-black/40" @overlay="showRenameSemester = false">
          <div class="bg-surface p-6 rounded-xl w-[26rem] shadow-card dialog-card border border-border">
            <h3 class="text-lg font-bold text-text mb-4">重命名学期</h3>
            <input
              v-model="semesterNameDraft"
              placeholder="如：2026秋季学期"
              class="border border-border bg-surface text-text px-3 py-2 rounded w-full mb-4"
              @keydown.enter="saveSemesterName" aria-label="如：2026秋季学期"/>
            <div class="flex justify-end gap-2">
              <button @click="showRenameSemester = false" class="bg-surface-hover text-text border border-border px-4 py-2 rounded transition-theme cursor-pointer">取消</button>
              <button @click="saveSemesterName" class="bg-primary hover:bg-primary-hover text-text-inverse px-4 py-2 rounded transition-theme cursor-pointer">保存</button>
            </div>
          </div>
    </DialogShell>

    <!-- 删除学期确认 -->
    <ConfirmDialog
      :visible="showDeleteSemester"
      title="删除学期"
      :message="deleteSemesterMessage"
      confirm-text="删除"
      cancel-text="取消"
      :show-cancel="true"
      @confirm="confirmDeleteSemester"
      @cancel="showDeleteSemester = false"
    />

    <!-- ========== 更改审查 / 撤销 ========== -->
    <div class="mb-6">
      <div class="flex items-center justify-between mb-4 flex-wrap gap-2">
        <h2 id="settings-section-undo" class="text-xl font-semibold text-text flex items-center gap-2">
          <IconGlyph name="undo" :size="20" /> 更改审查
          <AppHelp aria-label="更改审查说明" text="实心 = 这一步仍生效，空心 = 已撤销；记录跨重启保留。&#10;&#10;默认永久保留，系统不会自动删除；右侧可改保留期（改短会立刻清掉超期记录）。&#10;&#10;格子 / 行类只撤这一条；整块快照（智能排表、模板导入、编辑权重）会连同它之后的所有改动一起退回。&#10;&#10;「已失效」= 之后又被别的路径改过，撤掉那次改动即可恢复；Ctrl+Z 先提示原因，再按一次跳过。" />
        </h2>
        <div class="flex items-center gap-3">
          <!-- 保留期 + 总条数：这块面板就是这份数据本身。用户看不到「会不会被自动删」，
               只能自己猜——而撤销是唯一的后悔药，猜错代价是拿不回来。
               档位改小会真的删超期记录，所以走 changeUndoRetention（先按后端口径预览、再确认）。
               与「账号数据管理」里的「撤销记录」是同一个策略值（/api/retention 的 undo 档）。 -->
          <div class="text-xs text-text-muted flex items-center gap-1.5">
            <span>保留</span>
            <AppSelect :model-value="undoRetention" aria-label="更改记录保留期" :options="RETENTION_OPTIONS"
              compact class="w-24" @change="changeUndoRetention" />
          </div>
          <!-- 条数常驻：只要有记录就一直占着这一格。以前只写 !undoLoading，动作后重拉会把它
               临时卸掉，同行右侧的「来源」「清空」跟着左跳再弹回 —— 就是「点撤销上面那块跳闪」。
               现在重拉一律静默（见 SettingsView.data.js 的 loadUndo 注释），这里再兜一道：
               有记录就渲染，不让工具栏的宽度取决于「正在读」。 -->
          <span v-if="!undoLoading || hasUndoRecords" class="text-xs text-text-muted whitespace-nowrap tabular-nums">已记 {{ undoPage.total }} 条</span>
          <!-- 来源筛选：与其他下拉同一套组件（原生 select 的箭头/圆角/毛玻璃都对不齐，
               而且它是浏览器原生弹层，glass 主题压不到它） -->
          <div class="text-xs text-text-muted flex items-center gap-1.5">
            <span>来源</span>
            <AppSelect v-model="undoSourceFilter" aria-label="撤销来源筛选" :options="undoSourceOptions" compact class="w-28" />
          </div>
          <button
            v-if="hasUndoRecords"
            @click="clearUndo"
            class="btn-plain undo-clear-btn text-danger disabled:opacity-40"
            :disabled="busyUndo"
          >清空所有记录</button>
        </div>
      </div>

      <div class="bg-surface rounded-lg border border-border p-6 relative">
        <!-- 文件补偿没收尾：只在自动重试也修不好时出现（文件不在原位多半是被手动删了/
             回收站被清空）。一行事实 + 一个动作，不用弹窗打断撤销。 -->
        <div v-if="undoPendingFile" class="flex items-center gap-2 mb-3 text-xs text-danger">
          <span>{{ undoPendingFile }} 条文件操作未收尾</span>
          <button class="btn-plain text-primary disabled:opacity-40" :disabled="busyUndo" @click="retryPendingFile">重试</button>
          <AppHelp aria-label="文件补偿说明" text="撤销/重做照片时，文件已搬动但索引没写回。程序会自动重试；仍失败说明文件被移动或删除，放回原处后点「重试」。" />
        </div>
        <div v-if="undoError" class="text-sm text-text-muted text-center py-8">
          更改记录加载失败
          <button class="btn-plain text-primary ml-2" @click="loadUndo()">重试</button>
        </div>
        <div v-else-if="!hasUndoRecords" class="text-sm text-text-muted text-center py-8">
          <template v-if="undoLoading">正在读取记录…</template>
          <template v-else>暂无编辑记录。在表格中修改数据后，这里会记录该次操作，之后可一键退回、跨重启保留。</template>
        </div>
        <div v-else-if="!filteredUndoGroups.length" class="text-sm text-text-muted text-center py-8">
          该来源下暂无记录。
        </div>

        <!-- 表格标签就是这一块的「标题」：一张表一个标签（带可退回步数），点选切换。
             下面直接是内容，外面只套一层毛玻璃（ai-glass-panel = 夜间统一转深玻璃的标记类），
             不再有「表名 + 条数」的二级标题行 —— 那行和标签重复，白占一层高度。 -->
        <div v-else-if="undoActiveGroup">
          <div class="undo-tabs-row">
            <div class="undo-tabs" role="tablist" aria-label="按表格切换更改记录">
              <button
                v-for="g in filteredUndoGroups"
                :key="g.key"
                type="button"
                role="tab"
                class="undo-tab"
                :class="g.key === undoActiveGroup.key
                  ? 'undo-tab-on ai-glass-panel bg-white/55 backdrop-blur-md text-text font-medium'
                  : 'text-text-muted hover:text-text'"
                :aria-selected="g.key === undoActiveGroup.key"
                @click="selectUndoGroup(g.key)"
              >
                <span class="undo-tab-name" :title="groupLabel(g.key)">{{ groupLabel(g.key) }}</span>
                <span class="undo-tab-count">{{ undoableCount(g) }}</span>
              </button>
            </div>
            <!-- 去掉二级标题行后，把「几张表 / 合计几步」挪到标签行右侧，信息不丢也不多占一层 -->
            <span class="undo-tabs-meta">{{ filteredUndoGroups.length }} 张表 · 合计 {{ undoTotalSteps }} 步可退回</span>
          </div>

          <div class="undo-glass ai-glass-panel bg-white/55 backdrop-blur-md border border-border rounded-lg overflow-hidden">
            <!-- 时间轴：一「行」= 一步动作（同一次改动登记的多条折成一行）。
                 左侧竖线 + 圆点表达「先后」：实心点 = 这条仍生效，空心点 = 已撤销。
                 回退语义是「退到这条为止、连同它之后」，所以列表从新到旧读下来，
                 越往下越早；圆点由实变空的位置就是当前停在的时间点。 -->
            <ul ref="undoListRef" class="undo-tl h-full overflow-y-auto app-custom-scroll" @scroll="onUndoTlScroll">
              <!-- 虚拟滚动上下垫片：撑出真实总高，滚动条长度不随窗口跳动 -->
              <li v-if="undoVirtual.padTop" class="undo-vpad" :style="{ height: undoVirtual.padTop + 'px' }" aria-hidden="true"></li>
              <li v-for="ent in undoRenderEntries" :key="ent.key" :data-undo-key="ent.key" class="undo-tl-row transition-theme">
                <span class="undo-tl-gutter">
                  <span class="undo-tl-dot" :class="{ 'is-undone': ent.dir === 0 }"></span>
                </span>
                <div class="min-w-0 flex-1">
                  <div class="flex items-center gap-2 min-w-0">
                    <span class="text-xs text-text-muted flex-shrink-0">{{ fmtTs(ent.ts) }}</span>
                    <span class="src-chip flex-shrink-0" :class="sourceBadgeClass(ent.source)">{{ sourceLabel(ent.source) }}</span>
                    <span class="text-sm truncate" :class="ent.dir === 0 ? 'text-text-muted' : 'text-text'">{{ ent.label }}</span>
                    <span v-if="ent.dir === 0" class="text-[11px] text-text-muted flex-shrink-0">已撤销</span>
                    <!-- 失效 = 记录还在，但数据被别的路径改过，这一刻退不了。
                         现算的：把那次改动撤回去，这条会自动变回可撤销。 -->
                    <span v-else-if="ent.stale" class="text-[11px] text-warning flex-shrink-0" :title="ent.stale">已失效</span>
                    <!-- 同一次保存改了多格：点开逐条看，每条可单独退 -->
                    <button
                      v-if="(ent.members || []).length > 1"
                      type="button"
                      class="undo-expand flex-shrink-0"
                      @click="toggleUndoExpand(ent.key)"
                    >{{ isUndoExpanded(ent.key) ? '收起' : `展开 ${ent.members.length} 条` }}</button>
                  </div>
                  <Transition name="undo-expand" @after-enter="scrollUndoRowToTop(ent.key)">
                    <div v-if="(ent.members || []).length > 1 && isUndoExpanded(ent.key)" class="undo-expand-wrap">
                      <!-- 内层负责展开动画裁剪；明细 ul 限高滚动，100 行也能滚着看完 -->
                      <div class="undo-expand-inner">
                        <ul class="undo-members">
                          <!-- 批次明细按正式行排版：时间 + 来源标签 + 内容 + 单条按钮，前面缩进表示归属 -->
                          <li v-for="m in ent.members" :key="m.id" class="undo-member">
                            <span class="text-xs text-text-muted flex-shrink-0">{{ fmtTs(m.ts) }}</span>
                            <span class="src-chip flex-shrink-0" :class="sourceBadgeClass(ent.source)">{{ sourceLabel(ent.source) }}批量</span>
                            <span class="text-sm truncate min-w-0 flex-1" :class="m.dir === 0 ? 'text-text-muted' : 'text-text'">{{ m.label }}</span>
                            <button
                              v-if="m.canOnly && m.dir === 1"
                              type="button"
                              class="undo-only flex-shrink-0"
                              :disabled="busyUndo || !!m.stale"
                              :title="m.stale || ''"
                              @click="undoMember(m)"
                            >{{ m.stale ? '已失效' : '撤销这一条' }}</button>
                          </li>
                        </ul>
                      </div>
                    </div>
                  </Transition>
                </div>
                <div class="flex-shrink-0">
                  <button
                    v-if="ent.dir === 1"
                    @click="undoRow(ent)"
                    :title="ent.stale || (ent.canOnly || (ent.origin && ent.count > 1) ? '' : '会连同这一步之后的改动一起退回')"
                    class="bg-warning hover:bg-warning-hover text-text-inverse text-xs px-3 py-1 rounded transition-theme disabled:opacity-40"
                    :disabled="busyUndo || !!ent.stale"
                  >{{ ent.stale ? '无法撤销' : undoActionLabel(ent) }}</button>
                  <button
                    v-else
                    @click="redoEntry(ent)"
                    class="bg-info hover:bg-info-hover text-text-inverse text-xs px-3 py-1 rounded transition-theme disabled:opacity-40"
                    :disabled="busyUndo"
                  >重做到此</button>
                </div>
              </li>
              <li v-if="undoVirtual.padBottom" class="undo-vpad" :style="{ height: undoVirtual.padBottom + 'px' }" aria-hidden="true"></li>
            </ul>
          </div>
        </div>
        <!-- 撤销记录：细滑块 + 淡入；卡片 relative，覆盖层落在右侧内边距里 -->
        <CustomScrollbar :target="undoListRef" compact :arrows="false" auto-hide :min-thumb="22" />

      </div>
    </div>

    <!-- ========== 主题设置 ========== -->
    <div class="mb-6">
      <h2 id="settings-section-theme" class="text-xl font-semibold text-text mb-4 flex items-center gap-2"><IconGlyph name="palette" :size="20" /> 主题设置</h2>

      <div class="bg-surface rounded-lg border border-border p-6">
          <!-- 主题设置区：主题选择 + 图标样式 -->
          <div class="flex items-center gap-4 mb-6">
            <label class="text-sm font-medium text-text w-16 flex-shrink-0">主题</label>
            <AppSelect
              v-model="selectedThemeId"
              aria-label="主题"
              @change="onThemeSelect"
              :options="themeOptions"
              class="w-56"
            />
          </div>

          <!-- 图标样式切换 -->
          <div class="flex items-center gap-4 mb-6">
            <label class="text-sm font-medium text-text w-16 flex-shrink-0">图标样式</label>
            <AppSelect
              v-model="iconStyle"
              aria-label="图标样式"
              @change="onIconStyleChange"
              :options="iconStyleOptions"
              class="w-56"
            />
            <AppHelp text="影响侧边栏导航图标显示风格" aria-label="图标样式说明" />
          </div>

          <!-- 日夜模式 + 跟随系统（同一组：组内紧凑，上下留白更大，与相邻设置分开；仅支持夜间配色的主题显示） -->
          <div v-if="nightSupported" class="py-6 my-8 space-y-4">
            <div class="flex items-center gap-4">
              <label class="text-sm font-medium text-text w-16 flex-shrink-0">日夜模式</label>
              <ViewSwitch :modelValue="pendingMode" :options="modeSwitchOptions" @update:modelValue="onSelectMode" />
              <AppHelp text="当前主题支持夜间配色" aria-label="日夜模式说明" />
            </div>
            <div class="flex items-center gap-4">
              <label class="text-sm font-medium text-text w-16 flex-shrink-0">跟随系统</label>
              <AppSwitch :model-value="followSystem" aria-label="跟随系统" @change="onFollowSystemChange" />
              <AppHelp text="开启后按操作系统的深色/浅色偏好自动切换" aria-label="跟随系统说明" />
            </div>
          </div>

          <!-- 提示合并 -->
          <div class="flex items-center gap-4 mb-6">
            <label class="text-sm font-medium text-text w-16 flex-shrink-0">提示合并</label>
            <AppSwitch :model-value="mergeNotifications" aria-label="提示合并" @change="onMergeNotificationsChange" />
            <AppHelp text="相同类型的重复提示合并为一条并计数，避免遮挡页面" aria-label="提示合并说明" />
          </div>

          <!-- 动画效果总开关 -->
          <div class="flex items-center gap-4 mb-6">
            <label class="text-sm font-medium text-text w-16 flex-shrink-0">动画效果</label>
            <AppSwitch :model-value="animationsEnabled" aria-label="动画效果" @change="onAnimationsChange" />
            <AppHelp text="关闭后禁用全部过渡与动画（含窗口淡入淡出、弹窗与列表动效）" aria-label="动画效果说明" />
          </div>

          <!-- 背景图片（毛玻璃系主题：glass / glass2） -->
          <div v-if="isGlassTheme" class="border-t border-border pt-6 mt-6">
            <h3 class="text-lg font-semibold text-text mb-4 flex items-center gap-2"><IconGlyph name="image" :size="18" /> 背景图片 <AppHelp text="支持 JPG / PNG / GIF / WebP，留空使用默认弥散光斑" aria-label="背景图片说明" /></h3>
            <div class="flex items-center gap-3 mb-2">
              <input
                ref="bgImageInput"
                type="file"
                accept="image/*"
                @change="onBgImageFileChange"
                class="hidden"
              />
              <button @click="pickBgImage" class="bg-info hover:bg-info-hover text-text-inverse px-4 py-2 rounded transition-theme whitespace-nowrap flex items-center gap-1.5"><IconGlyph name="folder" :size="14" tint="current" /> 选择本地图片</button>
              <span v-if="bgImageFileName" class="text-sm text-text-secondary">已选: {{ bgImageFileName }}</span>
              <button v-if="bgImageUrl" @click="clearBgImage" class="text-sm text-danger hover:underline">清除</button>
            </div>
            <div v-if="bgImageUrl" class="mt-3">
              <img :src="bgImagePreviewUrl" class="max-h-40 rounded border border-border object-cover shadow-sm" />
            </div>
          </div>

          <!-- 透明度设置（毛玻璃系主题：glass / glass2） -->
          <div v-if="isGlassTheme" class="border-t border-border pt-6 mt-6">
            <h3 class="text-lg font-semibold text-text mb-4 flex items-center gap-2"><IconGlyph name="sliders" :size="18" /> 透明度设置</h3>
            <div class="space-y-5">
              <div>
                <div class="flex items-center justify-between mb-1">
                  <div class="flex items-center gap-1.5 min-w-0">
                    <label class="text-sm font-medium text-text">背景遮罩层（有自定义背景图时）</label>
                    <AppHelp text="数值越高，背景图越不明显；越低，背景图越清晰" aria-label="背景遮罩层说明" />
                  </div>
                  <span class="text-xs text-text-muted">{{ Math.round(bgMaskOpacity * 100) }}%</span>
                </div>
                <input
                  type="range"
                  min="0"
                  max="1"
                  step="0.01"
                  aria-label="背景遮罩层"
                  :value="bgMaskOpacity"
                  @input="onBgMaskOpacityChange"
                  class="w-full"
                />
              </div>
              <div>
                <div class="flex items-center justify-between mb-1">
                  <div class="flex items-center gap-1.5 min-w-0">
                    <label class="text-sm font-medium text-text">组件透明玻璃层</label>
                    <AppHelp text="控制卡片、表格、通知弹窗等玻璃层的透明度" aria-label="组件透明玻璃层说明" />
                  </div>
                  <span class="text-xs text-text-muted">{{ Math.round(glassOpacity * 100) }}%</span>
                </div>
                <input
                  type="range"
                  min="0"
                  max="1"
                  step="0.01"
                  aria-label="组件透明玻璃层"
                  :value="glassOpacity"
                  @input="onGlassOpacityChange"
                  class="w-full"
                />
              </div>
            </div>
          </div>
        </div>
      </div>

    <!-- ========== 工具设置（桌面小组件 + 悬浮工具箱 + 其他工具） ==========
         原来「工具箱设置」和「桌面小组件设置」是两个并列分区，各自一张玻璃卡，
         但两者都是「这台电脑上除了主窗口之外还跑着什么」，合并成一节后按窗口分三小节：
         桌面小组件 / 悬浮工具箱 / 其他工具。三块共用一张玻璃，小节之间用分隔线断开。 -->
    <div class="mb-6">
      <h2 id="settings-section-tools" class="text-xl font-semibold text-text mb-4 flex items-center gap-2"><IconGlyph name="toolbox" :size="20" /> 工具设置</h2>
      <div class="bg-surface rounded-lg border border-border p-6 space-y-6">

        <!-- 桌面小组件 -->
        <div>
          <h3 class="text-lg font-semibold text-text">桌面小组件设置</h3>
          <p class="text-xs text-text-muted mt-1">
            固定在桌面图标之上，不会被其它窗口遮住；位置会记住，下次启动回到原处。
          </p>
          <div class="flex items-center gap-4 mt-4">
            <div class="w-40 flex-shrink-0 flex items-center gap-1.5">
              <label class="text-sm font-medium text-text">启用桌面小组件</label>
              <AppHelp text="关闭后立即关闭窗口，下次启动也不再创建；开启立即显示。" aria-label="启用桌面小组件说明" />
            </div>
            <AppSwitch :model-value="desktopWidgetEnabled" aria-label="启用桌面小组件" @change="onDesktopWidgetChange" />
          </div>
        </div>

        <!-- 悬浮工具箱：开关 + 点名器的取人范围 -->
        <div class="border-t border-border pt-6">
          <h3 class="text-lg font-semibold text-text">悬浮工具箱设置</h3>
          <div class="flex items-center gap-4 mt-4">
            <div class="w-40 flex-shrink-0 flex items-center gap-1.5">
              <label class="text-sm font-medium text-text">是否启用工具箱</label>
              <AppHelp text="关闭后立即隐藏并释放窗口，下次启动也不再显示；开启立即显示。" aria-label="是否启用工具箱说明" />
            </div>
            <AppSwitch :model-value="toolboxEnabled" aria-label="是否启用工具箱" @change="onToolboxChange" />
          </div>
          <div class="flex items-center gap-4 mt-6">
            <div class="w-40 flex-shrink-0 flex items-center gap-1.5">
              <label class="text-sm font-medium text-text">点名排除不在校同学</label>
              <AppHelp text="只从今天在校的同学里抽人，请假且覆盖今天的学生会被排除。下次打开点名器生效。" aria-label="点名排除不在校同学说明" />
            </div>
            <AppSwitch :model-value="rollcallExcludeAbsent" aria-label="点名排除不在校同学" @change="onRollcallExcludeAbsentChange" />
          </div>
          <div class="flex items-center gap-4 mt-6">
            <div class="w-40 flex-shrink-0 flex items-center gap-1.5">
              <label class="text-sm font-medium text-text">点名包含临时学生</label>
              <AppHelp text="只从正式学生里抽人；开启后，值日/座位自动建的临时学生也参与。下次打开点名器生效。" aria-label="点名包含临时学生说明" />
            </div>
            <AppSwitch :model-value="rollcallIncludeProvisional" aria-label="点名包含临时学生" @change="onRollcallIncludeProvisionalChange" />
          </div>
        </div>

        <!-- 其他工具 -->
        <div class="border-t border-border pt-6">
          <h3 class="text-lg font-semibold text-text">其他工具设置</h3>
          <div class="flex items-center gap-4 mt-4">
            <div class="w-40 flex-shrink-0 flex items-center gap-1.5">
              <label class="text-sm font-medium text-text">新U盘插入自动打开</label>
              <AppHelp text="插入新U盘时自动用文件资源管理器打开（仅Windows，即时生效）" aria-label="新U盘插入自动打开说明" />
            </div>
            <AppSwitch :model-value="usbAutoOpen" aria-label="新U盘插入自动打开" @change="onUsbAutoOpenChange" />
          </div>
          <!-- 关闭窗口时的行为：与关闭菜单里的「下次不再提示」写同一个 key（utils/closeBehavior.js），
               这里是唯一的「改回来」入口 —— 勾选记住之后菜单不再弹出，没有它就只能清 localStorage。 -->
          <div class="flex items-center gap-4 mt-6">
            <div class="w-40 flex-shrink-0 flex items-center gap-1.5">
              <label class="text-sm font-medium text-text">关闭窗口时</label>
              <AppHelp text="选「每次询问」会弹出选择菜单；选其它项后点关闭直接按此处理，不再询问，可随时在这里改回。&#10;&#10;「连同工具箱 / 桌面组件一起关闭」需要先启用对应窗口，未启用时该项不可选。" aria-label="关闭窗口时说明" />
            </div>
            <AppSelect
              :model-value="closeAction"
              :options="closeActionOptions"
              aria-label="关闭窗口时"
              class="w-56"
              @update:model-value="onCloseActionChange"
            />
          </div>
        </div>
      </div>
    </div>

    <!-- ========== 性能 ========== -->
    <div class="mb-6">
      <h2 id="settings-section-perf" class="text-xl font-semibold text-text mb-4 flex items-center gap-2"><IconGlyph name="sliders" :size="20" /> 性能</h2>
      <div class="bg-surface rounded-lg border border-border p-6">
        <!-- 四列等宽：前端 / 后端 / 小组件 / 全局（名称 / 状态 / 按钮 纵向排列） -->
        <div class="grid grid-cols-4 gap-4">
          <div class="flex flex-col items-center gap-2 rounded-lg border border-border bg-bg p-4">
            <span class="text-sm text-text-muted">前端</span>
            <span class="text-sm font-medium" :class="perfAlive.front ? 'text-text' : 'text-text-muted'">{{ perfAlive.front ? '正常' : '未运行' }}</span>
            <button @click="restartFrontend" class="bg-info hover:bg-info-hover text-text-inverse border border-border px-3 py-1.5 rounded text-sm transition-theme">重启前端</button>
          </div>
          <div class="flex flex-col items-center gap-2 rounded-lg border border-border bg-bg p-4">
            <span class="text-sm text-text-muted">后端</span>
            <span class="text-sm font-medium" :class="perfAlive.backend ? 'text-text' : 'text-text-muted'">{{ perfAlive.backend ? '正常' : '未运行' }}</span>
            <button @click="restartBackend" :disabled="busyRestartBackend" class="bg-info hover:bg-info-hover text-text-inverse border border-border px-3 py-1.5 rounded text-sm transition-theme disabled:opacity-50">{{ busyRestartBackend ? '重启中…' : '重启后端' }}</button>
          </div>
          <div class="flex flex-col items-center gap-2 rounded-lg border border-border bg-bg p-4">
            <span class="text-sm text-text-muted">小组件</span>
            <span class="text-sm font-medium" :class="perfAlive.widget ? 'text-text' : 'text-text-muted'">{{ perfAlive.widget ? '正常' : '未运行' }}</span>
            <button @click="restartWidget" :disabled="busyRestartWidget" class="bg-info hover:bg-info-hover text-text-inverse border border-border px-3 py-1.5 rounded text-sm transition-theme disabled:opacity-50">{{ busyRestartWidget ? '重启中…' : '重启小组件' }}</button>
          </div>
          <div class="flex flex-col items-center gap-2 rounded-lg border border-border bg-bg p-4">
            <span class="text-sm text-text-muted">全局</span>
            <span class="text-sm font-medium" :class="perfAllAlive ? 'text-text' : 'text-text-muted'">{{ perfAllAlive ? '正常' : '部分未启动' }}</span>
            <button @click="restartAll" :disabled="busyRestartAll" class="bg-info hover:bg-info-hover text-text-inverse border border-border px-3 py-1.5 rounded text-sm transition-theme disabled:opacity-50">{{ busyRestartAll ? '重启中…' : '全部重启' }}</button>
          </div>
        </div>

        <!-- 内存占用：顶部为总计/平均/最高汇总，下方逐进程一条，条形宽度带过渡 -->
        <div class="border-t border-border pt-6 mt-6">
          <div class="flex items-center justify-between mb-3">
            <span class="text-sm font-medium text-text">内存占用</span>
            <button @click="recycleAll" :disabled="busyGc" class="w-24 text-center bg-primary hover:bg-primary-hover text-text-inverse px-4 py-1.5 rounded text-sm transition-theme disabled:opacity-50">{{ busyGc ? '回收中…' : '回收' }}</button>
          </div>
          <div class="flex items-center justify-between gap-x-2 mb-4 text-sm text-text text-center" style="font-variant-numeric: tabular-nums;">
            <span>总计 {{ fmtMem(perfTotal) }}</span>
            <span class="text-text-muted">|</span>
            <span>平均 {{ fmtMem(perfAvg) }}</span>
            <span class="text-text-muted">|</span>
            <span>最高 {{ fmtMem(perfMax) }}</span>
            <span class="text-text-muted">|</span>
            <span>前端 {{ fmtMem(perfFront) }}</span>
            <span class="text-text-muted">|</span>
            <span>后端 {{ fmtMem(perfBackend) }}</span>
            <span class="text-text-muted">|</span>
            <span>其他 {{ fmtMem(perfOther) }}</span>
          </div>
          <div class="space-y-3">
            <div v-for="row in perfRows" :key="row.key" class="flex items-center gap-3">
              <span class="w-32 flex-shrink-0 truncate text-sm text-text-secondary" :title="row.name">{{ row.name }}</span>
              <div class="flex-1 h-2.5 rounded-full bg-bg border border-border overflow-hidden">
                <div class="h-full rounded-full perf-bar" :style="{ width: barPct(row.memKB) + '%', transition: 'width 480ms cubic-bezier(0.4, 0, 0.2, 1), background-color 250ms' }"></div>
              </div>
              <span class="w-20 flex-shrink-0 text-right text-sm text-text" style="font-variant-numeric: tabular-nums;">{{ fmtMem(row.memKB) }}</span>
            </div>
          </div>
        </div>

        <!-- 启动相关：快速启动开关 + 上次启动耗时（同一区块，共用一条分隔线） -->
        <div class="border-t border-border pt-6 mt-6 space-y-4">
          <div class="flex items-center gap-4">
            <div class="w-40 flex-shrink-0 flex items-center gap-1.5">
              <span class="text-sm font-medium text-text">快速启动</span>
              <AppHelp
                text="开启：界面就绪即显示首页，数据边加载边显示；关闭：等数据全部返回再显示。下次启动生效。"
                aria-label="快速启动说明"
              />
            </div>
            <AppSwitch :model-value="fastStartup" aria-label="快速启动" @change="onFastStartupChange" />
            <span class="text-xs text-text-muted">下次启动生效</span>
          </div>
          <div class="flex items-center gap-4">
            <div class="flex items-center gap-1.5">
              <span class="text-sm text-text-muted">上次启动耗时</span>
              <AppHelp text="进程启动 → 首屏内容真正绘制完成；与 startup.log 同口径。" aria-label="启动耗时口径说明" :size="13" />
            </div>
            <span class="text-sm font-medium text-text" style="font-variant-numeric: tabular-nums;">{{ (perfStartupTotal / 1000).toFixed(3) }} s</span>
          </div>
        </div>
      </div>
    </div>

    <!-- ========== 路径设置 ========== -->
    <!-- 数据目录是根、两处截图位置是它下面的分支，本质都是「文件写到哪儿」。
         原来分成「保存路径设置」「数据目录设置」两个分区，改一处要滚过另一处去对照；
         合并成一块玻璃后，一次就能看清全部落盘位置。 -->
    <div class="mb-6">
      <h2 id="settings-section-paths" class="text-xl font-semibold text-text mb-4 flex items-center gap-2"><IconGlyph name="folder" :size="20" /> 路径设置</h2>
      <div class="bg-surface rounded-lg border border-border p-6 space-y-6">
        <!-- 数据目录：全部数据的唯一根，改动会整体搬迁 -->
        <div>
          <div class="flex items-center gap-4 mb-2">
            <div class="w-40 flex-shrink-0 flex items-center gap-1.5">
              <label class="text-sm font-medium text-text">数据目录</label>
              <AppHelp text="目录下按用途分四层：core（数据库与密钥）、content（上传图片、AI 技能、快照）、cache（相册缩略图等可再生缓存）、logs（运行日志）。" aria-label="数据目录分层说明" />
            </div>
            <div class="flex-1 min-w-0">
              <div class="truncate text-sm text-text-secondary border border-border bg-bg px-3 py-2 rounded-lg" :title="dataDir">
                {{ dataDir || '加载中…' }}
              </div>
            </div>
            <button @click="changeDataDir" :disabled="busyDataDir" class="bg-info hover:bg-info-hover text-text-inverse px-4 py-2 rounded transition-theme disabled:opacity-50 whitespace-nowrap">
              {{ busyDataDir ? '搬迁中…' : '修改' }}
            </button>
            <button @click="openDir(dataDir)" :disabled="busyDataDir" class="bg-success hover:bg-success-hover text-text-inverse px-4 py-2 rounded transition-theme disabled:opacity-50 whitespace-nowrap">打开文件夹</button>
          </div>
          <p class="text-xs text-text-muted ml-40">全部本机数据的唯一根目录，修改会整体搬迁并重启应用服务。</p>
        </div>

        <!-- 日志路径：位置由数据目录决定（<dataDir>\logs），不单独可配 —— 所以没有「修改」。
             用户需要它的场景只有两个：反馈问题时贴路径、出问题时直接翻日志。
             **为什么是「外部打开」而不是应用内预览**：查日志的典型时机正是「应用已经不正常」——
             组件崩了、界面白屏、登录进不去；应用内预览器与出问题的界面同属一个渲染进程，会一起失效，
             而记事本/编辑器不依赖本应用。观察者不能依赖被观察的系统。 -->
        <div class="border-t border-border pt-6">
          <div class="flex items-center gap-4 mb-2">
            <div class="w-40 flex-shrink-0 flex items-center gap-1.5">
              <label class="text-sm font-medium text-text">日志路径</label>
              <AppHelp text="运行日志固定放在数据目录下的 logs 里，不能单独修改。遇到问题时把 startup.log、backend.log 发给开发者即可" aria-label="日志路径说明" />
            </div>
            <div class="flex-1 min-w-0">
              <div class="truncate text-sm text-text-secondary border border-border bg-bg px-3 py-2 rounded-lg" :title="logsDir">{{ logsDir || '加载中…' }}</div>
            </div>
            <button @click="copyPath(logsDir)" :disabled="!logsDir" class="bg-info hover:bg-info-hover text-text-inverse px-4 py-2 rounded transition-theme disabled:opacity-50 whitespace-nowrap">复制路径</button>
            <button @click="openLogsDir" :disabled="!logsDir" class="bg-success hover:bg-success-hover text-text-inverse px-4 py-2 rounded transition-theme disabled:opacity-50 whitespace-nowrap">打开文件夹</button>
          </div>
          <p class="text-xs text-text-muted ml-40">随数据目录走，不能单独修改；反馈问题时把这里的日志附上。</p>
        </div>

        <!-- 截图落点：留空则用默认目录，只影响截图，不动数据目录 -->
        <div class="border-t border-border pt-6 space-y-6">
          <div>
            <div class="flex items-center gap-4 mb-2">
              <div class="w-40 flex-shrink-0 flex items-center gap-1.5">
                <label class="text-sm font-medium text-text">注释截屏保存位置</label>
                <AppHelp text="注释工具保存截图的目录，留空则使用默认位置" aria-label="注释截屏保存位置说明" />
              </div>
              <div class="flex-1 min-w-0">
                <div class="truncate text-sm text-text-secondary border border-border bg-bg px-3 py-2 rounded-lg" :title="noteSavePath || screenshotDir">{{ noteSavePath || screenshotDir }}</div>
              </div>
              <button @click="selectFolder('note')" class="bg-info hover:bg-info-hover text-text-inverse px-4 py-2 rounded transition-theme whitespace-nowrap">修改</button>
              <button @click="openDir(noteSavePath || screenshotDir)" class="bg-success hover:bg-success-hover text-text-inverse px-4 py-2 rounded transition-theme whitespace-nowrap">打开文件夹</button>
            </div>
          </div>
          <div>
            <div class="flex items-center gap-4 mb-2">
              <div class="w-40 flex-shrink-0 flex items-center gap-1.5">
                <label class="text-sm font-medium text-text">一键截屏保存位置</label>
                <AppHelp text="一键截屏工具保存截图的目录，留空则使用默认位置" aria-label="一键截屏保存位置说明" />
              </div>
              <div class="flex-1 min-w-0">
                <div class="truncate text-sm text-text-secondary border border-border bg-bg px-3 py-2 rounded-lg" :title="screenshotSavePath || screenshotDir">
                  {{ screenshotSavePath || screenshotDir }}
                </div>
              </div>
              <button @click="selectFolder('screenshot')" class="bg-info hover:bg-info-hover text-text-inverse px-4 py-2 rounded transition-theme whitespace-nowrap">修改</button>
              <button @click="openDir(screenshotSavePath || screenshotDir)" class="bg-success hover:bg-success-hover text-text-inverse px-4 py-2 rounded transition-theme whitespace-nowrap">打开文件夹</button>
            </div>
          </div>
        </div>
      </div>
    </div>

    <!-- ========== 数据管理 ========== -->
    <div class="mb-6">
      <h2 id="settings-section-data" class="text-xl font-semibold text-text mb-4 flex items-center gap-2"><IconGlyph name="database" :size="20" /> 数据管理</h2>
      <div class="space-y-6">
        <DataExportPanel />

        <!-- 空间管理：磁盘占用彩条（一段一类）+ 图例给数值与占比 -->
        <div class="bg-surface rounded-lg border border-border p-6">
          <div class="flex items-center justify-between mb-3">
            <div class="flex items-center gap-1.5">
              <h3 class="text-base font-semibold text-text">空间管理</h3>
              <AppHelp
                text="统计只读，不会删除文件。「清理」删全部缩略图缓存（下次查看自动重建）；「回收」只删无索引引用的孤儿图，先报数再确认。&#10;&#10;口径：软件本体＝安装目录；账号数据＝库文件；图片微缩图＝缩略图目录；其他＝附件 / 回收站 / 快照 / 日志。"
                aria-label="空间管理统计口径说明"
                :size="13"
              />
            </div>
            <div class="flex items-center gap-2">
              <button
                @click="accountDataVisible = true"
                class="bg-bg hover:bg-surface-hover text-text border border-border px-4 py-1.5 rounded text-sm transition-theme"
                title="管理 AI 聊天记录与历史快照的保留与清除；默认永久保存，程序不会自动删除数据"
              >管理</button>
              <button
                @click="loadDiskUsage(true)"
                :disabled="busyDisk"
                class="w-24 text-center bg-bg hover:bg-surface-hover text-text border border-border px-4 py-1.5 rounded text-sm transition-theme disabled:opacity-50"
              >{{ busyDisk ? '统计中…' : '重新统计' }}</button>
            </div>
          </div>
          <div v-if="diskSegments.length" class="space-y-3">
            <div class="flex items-center gap-3">
              <!-- key 用统计时间：每次「重新统计」换一份彩条，入场展开动画重播一次 -->
              <div
                :key="diskUsage.at"
                class="disk-bar flex-1 h-5 rounded-full overflow-hidden flex bg-bg border border-border"
                @mouseleave="hideDiskTip()"
              >
                <div
                  v-for="seg in diskSegments"
                  :key="seg.key"
                  class="h-full disk-seg"
                  :class="selectedDiskSegment && selectedDiskSegment.key === seg.key ? 'disk-seg-active' : (selectedDiskSegment ? 'disk-seg-dim' : '')"
                  :style="{ flex: `0 0 ${seg.pct}%`, background: seg.color }"
                  :title="`${seg.label} ${fmtBytes(seg.bytes)}（${seg.pctText}）`"
                  @mousemove="showDiskTip(seg, $event)"
                  @click="selectDiskSegment(seg.key)"
                ></div>
              </div>
              <span class="w-20 flex-shrink-0 text-right text-sm text-text" style="font-variant-numeric: tabular-nums;">{{ fmtBytes(diskUsage.total) }}</span>
            </div>
            <!-- 跟随鼠标的悬浮详情：Teleport 到 body + 行内 fixed（毛玻璃主题会改 .bg-surface 定位），
                 pointer-events-none 免得浮层吞掉 mousemove 造成闪烁 -->
            <Teleport to="body">
              <div
                v-if="diskTip"
                class="disk-tip fixed z-[10002] bg-surface rounded-lg shadow-card border border-border px-3 py-2 pointer-events-none"
                :style="{ position: 'fixed', left: diskTip.x + 'px', top: diskTip.y + 'px', width: '216px' }"
              >
                <div class="flex items-center gap-2">
                  <span class="w-2.5 h-2.5 rounded-sm flex-shrink-0" :style="{ background: diskTip.seg.color }"></span>
                  <span class="min-w-0 truncate text-sm font-medium text-text" :title="diskTip.seg.label">{{ diskTip.seg.label }}</span>
                </div>
                <div class="flex items-baseline justify-between mt-1.5">
                  <span class="text-xl font-medium text-text" style="font-variant-numeric: tabular-nums;">{{ diskTip.seg.pctText }}</span>
                  <span class="text-sm text-text-secondary" style="font-variant-numeric: tabular-nums;">{{ fmtBytes(diskTip.seg.bytes) }}</span>
                </div>
                <div class="h-1 rounded-full bg-border overflow-hidden mt-2">
                  <div class="h-full rounded-full" :style="{ width: diskTip.seg.pct + '%', background: diskTip.seg.color }"></div>
                </div>
                <div class="text-xs text-text-muted mt-1.5">共 {{ fmtBytes(diskUsage.total) }}</div>
              </div>
            </Teleport>
            <div class="grid grid-cols-2 gap-x-6 gap-y-2">
              <!-- 按钮紧跟文字（清的是文件不是索引，album_photos 一行不动），
                   后面用可伸缩空白把数值/占比顶到行尾，保证左右两列仍然对齐。
                   整行可点选，按钮用 .stop 免得顺带改变选中项。 -->
              <div
                v-for="seg in diskSegments"
                :key="seg.key"
                class="disk-legend-row flex items-center gap-2 min-w-0 rounded px-1 -mx-1 cursor-pointer hover:bg-surface-hover"
                :class="selectedDiskSegment && selectedDiskSegment.key === seg.key ? 'bg-surface-hover' : ''"
                @mousemove="showDiskTip(seg, $event)"
                @mouseleave="hideDiskTip()"
                @click="selectDiskSegment(seg.key)"
              >
                <span class="w-2.5 h-2.5 rounded-sm flex-shrink-0" :style="{ background: seg.color }"></span>
                <span class="min-w-0 truncate text-sm text-text-secondary" :title="seg.label">{{ seg.label }}</span>
                <button
                  v-if="seg.key === 'thumbs'"
                  @click.stop="purgeThumbs"
                  :disabled="busyPurgeThumbs || busyDisk"
                  class="flex-shrink-0 whitespace-nowrap text-xs px-1.5 py-0.5 rounded border border-border bg-bg hover:bg-surface-hover text-text-secondary hover:text-text transition-theme disabled:opacity-50"
                  title="删除所有账号的图片微缩图缓存文件；照片与相册索引不受影响，下次查看时自动重建。旁边的「整理」只删孤儿、保留正在用的图"
                >{{ busyPurgeThumbs ? '清理中' : '清理' }}</button>
                <button
                  v-if="seg.key === 'thumbs'"
                  @click.stop="sweepThumbs"
                  :disabled="busySweepThumbs || busyPurgeThumbs || busyDisk"
                  class="flex-shrink-0 whitespace-nowrap text-xs px-1.5 py-0.5 rounded border border-border bg-bg hover:bg-surface-hover text-text-secondary hover:text-text transition-theme disabled:opacity-50"
                  title="只整理没有索引引用的孤儿微缩图；正在使用的缩略图、照片和索引都不受影响"
                >{{ busySweepThumbs ? '整理中' : '整理' }}</button>
                <button
                  v-if="seg.key === 'logs'"
                  @click.stop="clearLogs"
                  :disabled="busyLogs || busyDisk"
                  class="flex-shrink-0 whitespace-nowrap text-xs px-1.5 py-0.5 rounded border border-border bg-bg hover:bg-surface-hover text-text-secondary hover:text-text transition-theme disabled:opacity-50"
                  title="清空后端、启动、INP、桌面挂件四个日志文件（只截断不删文件）；不影响任何数据和照片，运行期的日志会继续照常写入"
                >{{ busyLogs ? '清理中' : '清理' }}</button>
                <button
                  v-if="seg.key === 'cache'"
                  @click.stop="clearCache"
                  :disabled="busyCache || busyDisk"
                  class="flex-shrink-0 whitespace-nowrap text-xs px-1.5 py-0.5 rounded border border-border bg-bg hover:bg-surface-hover text-text-secondary hover:text-text transition-theme disabled:opacity-50"
                  title="删除可再生的 Electron 缓存（界面渲染与代码编译缓存）；登录态、主题、数据与照片都不受影响，下次启动会稍慢"
                >{{ busyCache ? '清理中' : '清理' }}</button>
                <button
                  v-if="seg.key === 'currentAccount'"
                  @click.stop="vacuumDb"
                  :disabled="busyVacuum || busyDisk"
                  class="flex-shrink-0 whitespace-nowrap text-xs px-1.5 py-0.5 rounded border border-border bg-bg hover:bg-surface-hover text-text-secondary hover:text-text transition-theme disabled:opacity-50"
                  title="整理当前账号的库文件：把删除记录后留下的空闲页真正还给磁盘（VACUUM）；整理期间应用会短暂无响应，数据与照片都不受影响"
                >{{ busyVacuum ? '整理中' : '整理' }}</button>
                <span class="flex-1"></span>
                <span class="text-sm text-text" style="font-variant-numeric: tabular-nums;">{{ fmtBytes(seg.bytes) }}</span>
                <span class="w-11 text-right text-xs text-text-muted" style="font-variant-numeric: tabular-nums;">{{ seg.pctText }}</span>
              </div>
            </div>
          </div>
          <p v-else class="text-sm text-text-muted">{{ busyDisk ? '正在统计磁盘占用…' : (diskUsageError || '暂无数据') }}</p>
        </div>

        <!-- MCP 服务管理：一个启用开关 + 令牌 / 数据权限 / 提案三行「管理 ›」（卡片自带标题与边框） -->
        <McpSettingsPanel />
      </div>
    </div>

    <!-- ========== 危险操作 ========== -->
    <div class="mb-6">
      <h2 id="settings-section-danger" class="text-xl font-semibold text-text mb-4 flex items-center gap-2"><IconGlyph name="trash" :size="20" /> 危险操作</h2>
      <div class="bg-surface rounded-lg border border-border p-6 space-y-5">
        <div class="flex items-center justify-between flex-wrap gap-4">
          <div class="space-y-2 text-text-secondary">
            <p class="font-medium text-text">删除账号</p>
            <p class="text-sm text-text-muted">删除当前账号及其全部数据，不可恢复。</p>
          </div>
          <button @click="openDeleteAccount" class="bg-danger hover:bg-danger-hover text-text-inverse px-4 py-2 rounded transition-theme">删除账号</button>
        </div>
        <!-- 删除单个班级：常显，不按班级数量藏。它是「销毁一整套数据」，所以和删账号同列在危险区。
             只剩一个班时按钮照样在，点下去由 openDeleteClass 当场弹提示（一个账号必须保留一个班），
             不开倒计时——藏起来会让用户以为功能没了，也不知道「为什么别人有这个按钮」。
             样式与「删除账号」完全一致（同一套 bg-danger/hover/圆角/内边距）——
             两个都是不可恢复的破坏性操作，视觉上不该做出「一个更重一个更轻」的暗示。 -->
        <div class="flex items-center justify-between flex-wrap gap-4 border-t border-border pt-5">
          <div class="space-y-2 text-text-secondary">
            <p class="font-medium text-text">删除该班级</p>
            <p class="text-sm text-text-muted">
              只删当前班级的数据（学生、成绩、班费、相册等），其它班级不受影响，不可恢复。
            </p>
          </div>
          <button @click="openDeleteClass"
            class="bg-danger hover:bg-danger-hover text-text-inverse px-4 py-2 rounded transition-theme">删除该班级</button>
        </div>
      </div>
    </div>

    <!-- 账号数据管理：空间管理区「管理」入口打开（默认永久，删除全部需显式点击） -->
    <AccountDataDialog v-model:visible="accountDataVisible" @view="openDataManageFromSettings" @view-snapshots="openSnapshotPickerFromSettings" @view-trash="openTrashPreview" @changed="onAccountDataChanged" />
    <!-- 回收站预览：挂载与显隐分开。以前是 v-if + :visible="true"，关的时候整块被卸载，
         DialogShell 的离场动画根本没机会跑（两个回收站窗口「啪」一下就没了，无关闭动画）。
         现在首次打开才挂载（异步组件仍懒加载），之后用 :visible 控制，关闭动画能走完；
         kind 保留上一次的值，关闭那 0.2 秒里标题不会先变空。 -->
    <TrashPreviewDialog v-if="trashPreviewMounted" :visible="trashPreviewOpen" :kind="trashPreviewKind" :z-index="10014" @close="trashPreviewOpen = false" @changed="loadDiskUsage(true)" />
    <!-- 四层：管理 10012 → 选择/数据管理 10014 → 具体快照管理 10016 → 内部确认 10017 -->
    <DataManageDialog v-if="dataManageOpened" v-model:visible="dataManageOpen" :z-index="10014" />
    <SnapshotPickerDialog v-if="snapshotPickerOpened" :visible="snapshotPickerOpen" :z-index="10014" @close="snapshotPickerOpen = false" @pick="openSnapshotDialog" />
    <!-- 三域的记录管理：同样「首次打开才挂载、之后用 :visible 控制」——
         原来写 v-if="snapshotDialog === 'x'" + :visible="true"，关闭即卸载，无离场动画。 -->
    <SeatRecordSettingsDialog v-if="snapshotDialogMounted.seat" :visible="snapshotDialog === 'seat'" :z-index="10016" @close="snapshotDialog = ''" />
    <DutyRecordSettingsDialog v-if="snapshotDialogMounted.duty" :visible="snapshotDialog === 'duty'" :z-index="10016" @close="snapshotDialog = ''" />
    <ScheduleRecordDialog v-if="snapshotDialogMounted.schedule" :visible="snapshotDialog === 'schedule'" :z-index="10016" @close="snapshotDialog = ''" />

    <!-- 内嵌弹窗：修改用户名 -->
    <DialogShell :visible="modalType === 'username'" :z-index="10001" @overlay="closeModal">
        <div class="dialog-card bg-surface rounded-lg p-6 w-96 border border-border shadow-lg">
            <h3 class="text-lg font-bold text-text mb-4">修改用户名</h3>
            <input v-model="newUsername" placeholder="新用户名" class="border border-border bg-surface text-text p-2 w-full mb-3 rounded" @keydown.enter="changeUsername" aria-label="新用户名"/>
            <!-- 明文 / 无密码两档没有登录密码可校验，这两档下不出现密码框（后端对空 password 本就直接放行） -->
            <input v-pwd v-if="hasLoginPassword" v-model="usernamePassword" type="password" placeholder="当前密码" autocomplete="current-password" class="border border-border bg-surface text-text p-2 w-full mb-3 rounded" @keydown.enter="changeUsername" aria-label="当前密码"/>
            <p v-if="usernameError" class="text-sm text-danger mb-3">{{ usernameError }}</p>
            <div class="flex justify-end gap-2">
              <button @click="closeModal" :disabled="busyUsername" class="bg-surface-hover text-text px-4 py-2 rounded border border-border transition-theme disabled:opacity-50">取消</button>
              <button @click="changeUsername" :disabled="busyUsername" class="bg-primary hover:bg-primary-hover text-text-inverse px-4 py-2 rounded transition-theme disabled:opacity-50">{{ busyUsername ? '提交中…' : '确认修改' }}</button>
            </div>
        </div>
    </DialogShell>

    <!-- 内嵌弹窗：修改密码 -->
    <DialogShell :visible="modalType === 'password'" :z-index="10001" @overlay="closeModal">
        <div class="dialog-card bg-surface rounded-lg p-6 w-96 border border-border shadow-lg">
            <h3 class="text-lg font-bold text-text mb-4">修改密码</h3>
            <input v-pwd v-model="oldPassword" type="password" placeholder="原密码" autocomplete="current-password" class="border border-border bg-surface text-text p-2 w-full mb-3 rounded" @keydown.enter="changePassword" aria-label="原密码"/>
            <input v-pwd v-model="newPassword" type="password" placeholder="新密码（至少 6 位）" autocomplete="new-password" class="border border-border bg-surface text-text p-2 w-full mb-3 rounded" @keydown.enter="changePassword" aria-label="新密码（至少 6 位）"/>
            <!-- 二次确认：打错一个字就要走找回流程，挡的是手误；提示语按当前等级分开
                 （普通密码可在原机本机信息恢复，超级隐私只有恢复词，见 changePwdHint） -->
            <input v-pwd v-model="confirmPassword" type="password" placeholder="再次输入新密码" autocomplete="new-password" class="border border-border bg-surface text-text p-2 w-full mb-1 rounded" @keydown.enter="changePassword" aria-label="再次输入新密码"/>
            <!-- 输入过程不实时提示「一致 / 不一致」：边打字边跳色的提示太吵，只在提交时校验 -->
            <p class="text-xs text-text-muted mb-3">{{ changePwdHint }}</p>
            <!-- 服务端错误就地显示：用 alert 会把用户弹出的输入内容一起清掉，得从头再填一遍 -->
            <p v-if="pwdError" class="text-sm text-danger mb-3">{{ pwdError }}</p>
            <div class="flex items-center justify-between gap-2">
              <!-- 忘记密码：已登录但记不住原密码时的退路。入口只在有登录密码的档位出现
                   （与「修改密码」按钮同条件），点了不列账号，直接验证当前账号的本机库 -->
              <button type="button" @click="openLocalRecover" class="text-xs text-text-muted underline hover:text-text transition-theme">忘记密码？</button>
              <div class="flex gap-2">
                <button @click="closeModal" :disabled="busyPwd" class="bg-surface-hover text-text px-4 py-2 rounded border border-border transition-theme disabled:opacity-50">取消</button>
                <button @click="changePassword" :disabled="busyPwd" class="bg-info hover:bg-info-hover text-text-inverse px-4 py-2 rounded transition-theme disabled:opacity-50">{{ busyPwd ? '提交中…' : '确认修改' }}</button>
              </div>
            </div>
        </div>
    </DialogShell>

    <!-- 内嵌弹窗：导出账号备份（一个账号的全部班级） -->
    <DialogShell :visible="modalType === 'export'" :z-index="10001" @overlay="closeModal">
        <div class="dialog-card bg-surface rounded-lg p-6 w-96 border border-border shadow-lg">
          <h3 class="text-lg font-bold text-text mb-4">导出账号备份</h3>
          <p class="text-xs text-text-muted mb-3">导出当前账号所有班级的业务数据与收据原件为 ZIP 备份包；主题与本机设置不含在内。</p>
          <!-- 无密码账号（明文 / 免密）不设密码，摆一个密码框只会让人以为「必须填点什么」 -->
          <input v-pwd v-if="hasLoginPassword" v-model="exportPassword" type="password" placeholder="登录密码（只有本人能导出）" autocomplete="current-password" class="border border-border bg-surface text-text p-2 w-full mb-3 rounded" aria-label="登录密码（只有本人能导出）"/>
          <!-- 明文库也能加密备份包：它没有库钥匙可包裹，改为整包加密。 -->
          <div class="mb-4">
            <label class="flex items-center gap-2 text-sm text-text mb-2 cursor-pointer select-none">
              <input type="checkbox" v-model="exportEncrypt" class="w-4 h-4 accent-warning" />
              加密导出备份包
              <AppHelp text="已加密库：加密库钥匙与照片、收据、快照、技能、AI 记忆；明文库：整包加密（普通解压打不开）。&#10;&#10;导出密码至少 12 位，且需包含字母、数字和特殊符号，不能与登录密码相同；请勿外发。" aria-label="加密导出说明" :z-index="10002" />
            </label>
            <!-- 勾选后两个密码框是「长出来」的：内层 max-height 过渡带动弹窗高度连续变化。
                 不能把过渡加在弹窗根上 —— 那里高度是 auto，CSS 过渡对 auto 无效。 -->
            <Transition name="export-pwd">
              <div v-if="exportEncrypt">
                <!-- 独立导出密码是换机恢复的唯一凭证：打错一次，备份包就废了。强制输两遍。 -->
                <input v-pwd v-model="exportDbPwd" type="password" placeholder="独立导出密码（≥12 位，含字母、数字、符号）" autocomplete="new-password" class="border border-border bg-surface text-text p-2 w-full rounded" aria-label="独立导出密码（至少 12 位，含字母、数字和特殊符号）"/>
                <input v-pwd v-model="exportDbPwdConfirm" type="password" placeholder="再输一次导出密码" autocomplete="new-password" class="border border-border bg-surface text-text mt-2 p-2 w-full rounded" aria-label="再输一次导出密码"/>
                <!-- 导出密码是换机恢复的**唯一凭证**；包里不存它，丢了就打不开 -->
                <p class="text-xs text-text-muted mt-2">导出密码不会存进备份包，换机恢复时要用它解开 —— 请记牢。</p>
              </div>
            </Transition>
          </div>
          <div class="flex justify-end gap-2">
            <button @click="closeModal" class="bg-surface-hover text-text px-4 py-2 rounded border border-border transition-theme">取消</button>
            <button @click="exportDb" :disabled="busyExport" class="bg-warning hover:bg-warning-hover text-text-inverse px-4 py-2 rounded transition-theme disabled:opacity-50">
              {{ busyExport ? (exportProgress ? `导出中… ${(exportProgress / 1048576).toFixed(1)} MB` : '导出中…') : '导出备份' }}
            </button>
          </div>
        </div>
    </DialogShell>

    <ConfirmDialog
      v-if="dialogMounted"
      :visible="dialog.visible"
      :title="dialog.title"
      :message="dialog.message"
      :type="dialog.type"
      :showCancel="dialog.showCancel"
      :confirmText="dialog.confirmText"
      :confirmDisabled="dialog.confirmDisabled"
      @confirm="onDialogConfirm"
      @cancel="onDialogCancel"
    />

    <!-- 整理数据库期间：复用统一的确认框外壳（不另写遮罩），只做进度提示。
         「取消」只关进度框、不中止后端 —— VACUUM 是 better-sqlite3 的同步原生调用，
         执行期间后端连 IPC 都处理不了，真正可中止只能把 VACUUM 放进 worker 线程后强杀，
         代价是留下需要回滚的热日志，暂不做；所以按钮文案是「取消」而非「停止」。
         关掉后 busyVacuum 仍为 true，整理按钮保持禁用，避免再排一次整理。 -->
    <ConfirmDialog
      v-if="vacuumMounted"
      :visible="vacuumDialog"
      title="正在整理数据库"
      :message="vacuumProgressText"
      :showCancel="true"
      cancelText="取消"
      :confirmDisabled="true"
      confirmText="整理中…"
      @cancel="cancelVacuumWait"
    />

    <!-- 班级切换弹窗：与首页齿轮打开的是同一个组件，但这里是「只做切换」——
         口号/班风/学风是首页展示文案，从设置页点「切换」时摆出来是多余的。
         首次打开才加载，打开过之后保持挂载以保留关闭动画。 -->
    <ClassInfoDialog
      v-if="classDialogEverOpened"
      :visible="classDialogVisible"
      :class-data="classInfo"
      :classes="classList"
      :current-slug="currentSlug"
      :switching="switchingClass"
      switch-only
      @confirm="saveClassInfoFromSettings"
      @cancel="classDialogVisible = false"
      @switch-class="switchClassFromSettings"
      @create-class="createClassFromSettings"
      @rename-class="renameClassFromSettings"
    />
    <!-- 切到隐私班要密码：复用首页同一个解锁弹窗，挂过常驻、只切 visible 保留离场动画。 -->
    <ClassUnlockDialog
      v-if="unlockDialogEverOpened"
      ref="unlockDialogRef"
      :visible="unlockDialogOpen"
      @unlock="submitClassUnlock"
      @cancel="closeClassUnlock"
    />
  </div>
</template>

<script setup vapor>
import { getCurrentUser } from '../../utils/authStorage.js'
import { ref, reactive, computed, watch, nextTick, onMounted, onActivated, onDeactivated, onBeforeUnmount, defineAsyncComponent } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import AppHelp from '../../components/base/AppHelp.vue'
import DialogShell from '../../components/base/DialogShell.vue'
import CustomScrollbar from '../../components/base/CustomScrollbar.vue'
import AppSelect from '../../components/base/AppSelect.vue'
// 班级切换弹窗不在设置页首屏：首次点开时再加载（与首页共用同一个异步 chunk）。
// 悬停入口按钮时用 dialogPrefetch 预热一次，真正点击时几乎即时。
const loadClassInfoDialog = () => import('../../components/dialogs/ClassInfoDialog.vue')
const ClassInfoDialog = defineAsyncComponent(loadClassInfoDialog)
import ClassUnlockDialog from '../../components/dialogs/ClassUnlockDialog.vue'
import AppSwitch from '../../components/base/AppSwitch.vue'
import { readCloseAction, writeCloseAction, clearCloseAction } from '../../utils/closeBehavior.js'
import ViewSwitch from '../../components/base/ViewSwitch.vue'
import DataExportPanel from '../../components/data-manage/DataExportPanel.vue'
// 方向 B：MCP 服务端设置（令牌 / 外部写提案确认），独立面板，避免把逻辑塞进本文件
import McpSettingsPanel from '../../components/data-manage/McpSettingsPanel.vue'
// 账号数据管理（AI 聊天记录 / 历史快照）：默认永久保留，删除全部需用户显式点击
import AccountDataDialog from '../../components/dialogs/AccountDataDialog.vue'
import { useThemeStore } from '../../stores/theme'
import { storeToRefs } from 'pinia'
import { resourceUrl } from '../../utils/apiUrl'
// 班级弹窗的显隐跨视图重建保留（切班/建班会重建整个视图，见 utils/classScope.js）
import { settingsClassDialogOpen } from '../../utils/classScope.js'
import { readFastStartup } from '../../utils/fastStartup.js'
import { useDisposables } from '../../utils/disposables.js'
import { replayCssAnimations } from '../../utils/replayCssAnimations.js'
import { prefetch } from '../../utils/dialogPrefetch'
import { pinyinHit } from '../../utils/pinyinSearch.js'
import '../../styles/dialog-transition.css'
import { useSettingsSearch } from './SettingsView.search.js'
import { useSettingsData, undoRowScrollTarget } from './SettingsView.data.js'
import { RETENTION_OPTIONS } from '../../utils/retentionPolicy.js'
import { undoVirtualWindow } from '../../utils/undoVirtual.js'
import { useSettingsAppearance } from './SettingsView.appearance.js'
import { RECEIVE } from '../../electronChannels.js'
import { useNotification } from '../../composables/useNotification.js'

// 弹窗类组件懒加载：打开时才加载对应 chunk
const ConfirmDialog = defineAsyncComponent(() => import('../../components/base/ConfirmDialog.vue'))
// 恢复词弹窗：注册与「切到超级隐私」共用，同样按 chunk 懒加载（只有切等级时才会用到）
const RecoveryKeyDialog = defineAsyncComponent(() => import('../../components/dialogs/RecoveryKeyDialog.vue'))
// 忘记密码弹窗：只有点「修改密码 → 忘记密码？」时才需要，同样懒加载
const LocalRecoverDialog = defineAsyncComponent(() => import('../../components/dialogs/LocalRecoverDialog.vue'))
// 数据管理弹窗：账号数据管理里点「查看 AI 聊天记录」才加载
const DataManageDialog = defineAsyncComponent(() => import('../../components/data-manage/DataManageDialog.vue'))
// 三域快照管理弹窗：从账号数据管理按「管理（xx 快照）」直达，首次打开才加载
const SeatRecordSettingsDialog = defineAsyncComponent(() => import('../../components/dialogs/SeatRecordSettingsDialog.vue'))
const DutyRecordSettingsDialog = defineAsyncComponent(() => import('../../components/dialogs/DutyRecordSettingsDialog.vue'))
const ScheduleRecordDialog = defineAsyncComponent(() => import('../../components/dialogs/ScheduleRecordDialog.vue'))
// 快照选择弹窗：账号数据管理「查看」后单独一层，再进具体域
const SnapshotPickerDialog = defineAsyncComponent(() => import('../../components/dialogs/SnapshotPickerDialog.vue'))
// 回收站预览弹窗：相册/收据回收站「查看 / 恢复」直达
const TrashPreviewDialog = defineAsyncComponent(() => import('../../components/dialogs/TrashPreviewDialog.vue'))

const route = useRoute()
const router = useRouter()
const themeStore = useThemeStore()
const { currentTheme, allThemes, bgMaskOpacity, glassOpacity, iconStyle, animationsEnabled, pendingMode, nightSupported, followSystem } = storeToRefs(themeStore)

// 模板 ref（搜索输入/弹窗、背景图 file input）
const settingsSearchInput = ref(null)
const settingsSearchPopup = ref(null)
const bgImageInput = ref(null)
// 触发隐藏的背景图 file input（「选择本地图片」按钮）：走模板 ref 变量，不用 $refs
function pickBgImage() {
  const el = bgImageInput.value
  if (el) el.click()
}

// 设置项搜索：输入即匹配，结果以悬浮弹窗显示在搜索框下方，点击滚动到对应设置区
const settingsSearch = ref('')
const settingsSearchOpen = ref(false)
// 悬浮弹窗的视口坐标（Teleport 到 body 后用 fixed 定位，需要手动计算）
const searchPopup = ref({ left: 0, top: 0, width: 0 })
// 搜索弹窗当前高亮项下标（方向键上下切换、回车跳转）
const searchActiveIndex = ref(0)
// py 为标题拼音首字母，让单个字母（如 z → 主题设置）也能命中
const settingsSections = ref([
  { key: 'account',  label: '账号管理',       py: 'zhgl' },
  { key: 'semester', label: '学期设置',       py: 'xqsz' },
  { key: 'undo',     label: '更改审查',       py: 'cxjl' },
  { key: 'theme',    label: '主题设置',       py: 'ztsz' },
  { key: 'tools',    label: '工具设置',       py: 'gjxszzmxjjsz' },
  { key: 'perf',     label: '性能',           py: 'xn' },
  { key: 'paths',    label: '路径设置',       py: 'ljsz' },
  { key: 'data',     label: '数据管理',       py: 'sjgl' },
  { key: 'mcp',      label: 'MCP 服务管理',   py: 'mcpfw' },
  { key: 'danger',   label: '危险操作',       py: 'wxcz' },
])
// 分区内的具体设置项：命中后滚动到该设置行（py 为标签拼音首字母）
const settingsItems = ref([
  { label: '选择学期',                 section: 'semester', py: 'xzq' },
  { label: '学期开始时间',             section: 'semester', py: 'xqkssj' },
  { label: '学期结束时间',             section: 'semester', py: 'xqjssj' },
  { label: '本学期时长',               section: 'semester', py: 'bxqsc' },
  { label: '主题',                     section: 'theme',    py: 'zt' },
  { label: '图标样式',                 section: 'theme',    py: 'tbys' },
  { label: '日夜模式',                 section: 'theme',    py: 'ryms' },
  { label: '跟随系统',                 section: 'theme',    py: 'gsxt' },
  { label: '提示合并',                 section: 'theme',    py: 'tshb' },
  { label: '动画效果',                 section: 'theme',    py: 'dhxg' },
  { label: '背景遮罩层（有自定义背景图时）', section: 'theme', py: 'bjzzc' },
  { label: '组件透明玻璃层',           section: 'theme',    py: 'zjtmlbl' },
  { label: '是否启用工具箱',           section: 'tools',    py: 'sfqygjx' },
  { label: '点名排除不在校同学',       section: 'tools',    py: 'dmpcbzxtx' },
  { label: '点名包含临时学生',         section: 'tools',    py: 'dmbhlsx' },
  { label: '新U盘插入自动打开',        section: 'tools',    py: 'xupcrzddk' },
  { label: '启用桌面小组件',           section: 'tools',    py: 'qyzmxjjs' },
  { label: '数据目录',                 section: 'paths',    py: 'sjml' },
  { label: '注释截屏保存位置',         section: 'paths',    py: 'zsjpbcwz' },
  { label: '一键截屏保存位置',         section: 'paths',    py: 'yjjpbcwz' },
  { label: '安全等级',                 section: 'account',  py: 'aqdj' },
  { label: '登录保持',                 section: 'account',  py: 'dlbc' },
  { label: '数据导出',                 section: 'data',     py: 'sjdc' },
  { label: '导出格式',                 section: 'data',     py: 'dcgs' },
  { label: 'zip 密码',                 section: 'data',     py: 'zipmm' },
  { label: 'MCP 令牌',                 section: 'mcp',      py: 'mcplp' },
  { label: 'MCP 数据权限',             section: 'mcp',      py: 'mcpsjqx' },
  { label: 'MCP 提案',                 section: 'mcp',      py: 'mcpta' },
  { label: 'MCP 访问记录',             section: 'mcp',      py: 'mcpfwjl' },
])
// 图标样式选项：彩色图标 / Emoji
const iconStyleOptions = [
  { value: 'color', label: '彩色图标' },
  { value: 'emoji', label: 'Emoji' },
]
// 日夜模式切换：日间 / 夜间（图标为标题栏同款太阳 / 月亮）
const modeSwitchOptions = [
  { value: 'day', label: '日间', icon: 'sun' },
  { value: 'night', label: '夜间', icon: 'moon' },
]
// Modal
const modalType = ref('')
const newUsername = ref('')
const usernamePassword = ref('')
const oldPassword = ref('')
const newPassword = ref('')
// 修改密码的三件配套：二次确认输入、弹窗内联错误、提交中锁。
// 打错一个字就得走找回流程（普通密码靠本机信息恢复、超级隐私只能靠恢复词），
// 这三样缺一都会让手误变成一次不必要的找回。
const confirmPassword = ref('')
const pwdError = ref('')
const busyPwd = ref(false)
// 修改用户名同样缺提交锁：点了没反应时用户会连点，请求发两次
const usernameError = ref('')
const busyUsername = ref(false)
// Export database
const exportPassword = ref('')
const exportEncrypt = ref(true)
const exportDbPwd = ref('')
const exportDbPwdConfirm = ref('')
const busyExport = ref(false)
// 导出是流式的、没有 Content-Length（边扫边写），所以报不了百分比；
// 但至少要把「已经写出多少」显示出来 —— 否则 GB 级备份期间用户会当成卡死并强杀进程。
const exportProgress = ref(0)
// 学期设置（多学期列表 + 当前学期；起止日期供座位快照按天结算）
const semesters = ref([])
const semesterId = ref(null)
const semesterNameDraft = ref('')
const showRenameSemester = ref(false)
const newSemesterName = ref('')
const showAddSemester = ref(false)
const showDeleteSemester = ref(false)
const busySemester = ref(false)
// 保存学期日期的独立 busy 标志：与 busySemester（增删学期）分开，
// 否则「保存日期」和「删除学期」会互相把对方的按钮置灰
const busySemesterDate = ref(false)
const semesterStart = ref('')
const semesterEnd = ref('')
// 学期日期的内联错误文案（保存失败时显示在输入框下方，不只靠 toast）
const semesterDateErrorText = ref('')
// Dialog
const dialog = ref({
  visible: false,
  message: '',
  type: 'alert',
  showCancel: false,
})
const dialogMounted = ref(false)
const dialogCallback = ref(null)
// 「删除账号」倒计时定时器
const deleteTimer = ref(null)
// 账号信息区的「当前班级」：列表与当前 slug 同一次请求拿回来，
// 切换时只换 slug，不重新拉列表（切完会重建视图，onMounted 再拉一次）。
const classList = ref([])
const currentSlug = ref('')
const switchingClass = ref(false)
// 隐私班切班解锁：与首页同款，挂过常驻 + visible 控显隐，密码提交后带 password 重发。
const unlockDialogEverOpened = ref(false)
const unlockDialogOpen = ref(false)
const unlockDialogRef = ref(null)
// pendingUnlockSlug 存在 ctx 上（data.js 与模板共用同一份），声明见下方 ctx 袋。
const currentClassName = computed(
  () => classList.value.find((c) => c.slug === currentSlug.value)?.className || ''
)
// 班级弹窗（与首页齿轮打开的是同一个组件）：显隐 + 弹窗里的班名/口号等。
// 显隐同步到模块级状态：切班/建班会重建整个视图，新实例靠它恢复弹窗；
// 与首页那份分开记，两边互不覆盖（见 utils/classScope.js 的说明）。
const classDialogVisible = ref(false)
// 首次打开后保持挂载：关闭动画需要组件还在 DOM 里，不能一关就卸载。
const classDialogEverOpened = ref(false)
watch(classDialogVisible, (v) => {
  settingsClassDialogOpen.value = v
  if (v) classDialogEverOpened.value = true
})
// 账号数据管理弹窗（空间管理区「管理」入口）
const accountDataVisible = ref(false)
// 「查看 AI 聊天记录」→ 已有的数据管理弹窗（首次打开才加载），与 AiAssistant 同款懒加载
const dataManageOpened = ref(false)
const dataManageOpen = ref(false)
function openDataManageFromSettings() {
  dataManageOpened.value = true
  dataManageOpen.value = true
}
// 快照选择弹窗（账号数据管理「查看」→ 单独一层选择 → 再进具体域）
const snapshotPickerOpened = ref(false)
const snapshotPickerOpen = ref(false)
function openSnapshotPickerFromSettings() {
  snapshotPickerOpened.value = true
  snapshotPickerOpen.value = true
}
// 按域打开快照管理；上层弹窗保持打开，关掉子弹窗后能回到它。
// kind 记住上一次的域（关闭动画期间标题还在），显隐单独一个开关。
const trashPreviewKind = ref('albumTrash')
const trashPreviewOpen = ref(false)
const trashPreviewMounted = ref(false)
function openTrashPreview(kind) {
  if (!['albumTrash', 'receiptTrash'].includes(kind)) return
  trashPreviewKind.value = kind
  trashPreviewMounted.value = true
  trashPreviewOpen.value = true
}
const snapshotDialog = ref('')
// 每个域单独记「挂过没有」：首次打开才挂载（异步组件仍懒加载），之后一直挂着，
// 关闭只把 snapshotDialog 清空 → :visible 变 false，离场动画才跑得完。
const snapshotDialogMounted = ref({ seat: false, duty: false, schedule: false })
function openSnapshotDialog(domain) {
  if (!['seat', 'duty', 'schedule'].includes(domain)) return
  snapshotPickerOpen.value = false
  snapshotDialogMounted.value[domain] = true
  snapshotDialog.value = domain
}
const classInfo = ref({ name: '', motto: '', mottoStyle: '', xuefeng: '' })
// 工具箱设置
const toolboxEnabled = ref(true)
// 点名器排除「今天不在校」的学生：默认关，保持原有全员点名行为
const rollcallExcludeAbsent = ref(false)
// 点名器是否包含临时学生：默认关（只点正式学生），与排除不在校同为设置页可选项
const rollcallIncludeProvisional = ref(false)
const noteSavePath = ref('')
const screenshotSavePath = ref('')
const screenshotDir = ref('')
const usbAutoOpen = ref(false)
// 关闭窗口时的行为：'' = 每次询问，其余为记住的动作（与关闭菜单的勾选框共用同一个 key）。
// 这里只做读写与展示，真正执行在 electron/main/main.tray.js 的 closeMainWith。
const closeAction = ref(readCloseAction())
// 未启用的窗口对应项置灰：与关闭菜单里的 disabled 保持一致，避免「选了却什么也没关」。
const closeActionOptions = computed(() => [
  { value: '', label: '每次询问' },
  { value: 'main', label: '直接关闭主窗口' },
  { value: 'toolbox', label: '连同工具箱一起关闭', disabled: !toolboxEnabled.value },
  { value: 'desktop', label: '连同桌面组件一起关闭', disabled: !desktopWidgetEnabled.value },
  { value: 'all', label: '完全退出' },
])
function onCloseActionChange(v) {
  const next = String(v || '')
  closeAction.value = next
  if (next) writeCloseAction(next)
  else clearCloseAction()
}
// 桌面小组件启用状态：localStorage 持久化，默认启用（主进程据此按需创建桌面小组件窗口）
const desktopWidgetEnabled = ref((localStorage.getItem('desktopWidgetEnabled') ?? '0') !== '0')
const loaded = ref(false)
const _fromMainHandler = ref(null)
// 数据目录（唯一可配置的目录）
const dataDir = ref('')
// 运行日志目录（主进程算好的绝对路径，见 get-data-directories 的 logsDir）。
// 渲染层不自己拼 `${dataDir}\logs`：dataDir 可被改到别的盘，拼错了会静默打开一个不存在的目录。
const logsDir = ref('')
const busyDataDir = ref(false)
// 安全等级（仅当前账号）：plain / nopass / password / privacy
const securityLevel = ref('')
const securityLevelLoading = ref(true)
const busySecurityLevel = ref(false)
// 逐班安全态（V11.2-08/09）：账号级聚合为 plain/privacy 时，界面要能按班说清，
// 不把「某班明文」说成全账号明文、也不把「某班加密但未开隐私」说成只能恢复词找回。
const classSecurity = ref([])
// 登录保持天数（按账号）：后端是唯一判定方，这里只放展示值 + 可选项
const loginPolicyDays = ref(30)
const loginPolicyOptions = ref([])
const loginPolicyLoading = ref(true)
const busyLoginPolicy = ref(false)
const securityDialog = ref({ open: false, target: '', password: '', newPassword: '', confirmPassword: '', error: '' })
const privacyPhrase = ref('')
// 恢复词弹窗按需挂载：没切过超级隐私就不加载它的 chunk；一旦挂载则保留（关闭走 visible，留住退场动画）
const recoveryMounted = ref(false)
watch(() => privacyPhrase.value, (v) => { if (v) recoveryMounted.value = true })
// 撤销记录
const undoGroups = ref([])
// 分页懒加载（学生管理页同款）：undoRecords 是已加载的扁平记录（新→旧），
// 每次拉完从它重算 groups，跨页同批次自动合并。undoPage 存游标，undoPaging 可关（拉全量）。
const undoRecords = ref([])
const undoPageSize = 50
const undoPaging = true
const undoPage = reactive({ offset: 0, total: 0, hasMore: false, loading: false })
// 虚拟滚动：实测行高（key→px）+ 版本号触发重算；scrollTop/viewport 由滚动与 ResizeObserver 喂。
const undoRowHeights = new Map()
const undoHeightsRev = ref(0)
const undoScrollTop = ref(0)
const undoViewportH = ref(300)
let undoResizeObs = null
// 测当前 DOM 里所有已渲染行的高度（含展开后的），喂给虚拟窗口。
function measureUndoRows() {
  const box = undoListRef.value
  if (!box) return
  let changed = false
  for (const el of box.querySelectorAll('li[data-undo-key]')) {
    const key = el.getAttribute('data-undo-key')
    const h = el.getBoundingClientRect().height
    if (h > 0 && undoRowHeights.get(key) !== h) { undoRowHeights.set(key, h); changed = true }
  }
  if (changed) undoHeightsRev.value++
}
// 还没收尾的文件补偿条数（撤销/重做照片时文件搬了、索引没写回）。
// 后端在列表请求里已经自动扫过一遍，所以这里 >0 就是「自动修不掉，要人看一眼」。
const undoPendingFile = ref(0)
// 来源筛选：all / manual / ai_assistant / mcp。只过滤展示，不改回退的全局作用域。
const undoSourceFilter = ref('all')
// 下拉选项与 undoSourceFilter 的取值一一对应；标签文案和 sourceLabel() 保持一致
const undoSourceOptions = [
  { value: 'all', label: '全部' },
  { value: 'manual', label: '手改' },
  { value: 'ai_assistant', label: 'AI 助手' },
  { value: 'mcp', label: 'MCP' },
]
// 按来源过滤后的分组（组里没有匹配的条目就整组隐藏）
const filteredUndoGroups = computed(() => {
  const f = undoSourceFilter.value
  if (f === 'all') return undoGroups.value
  return undoGroups.value
    .map(g => ({ ...g, entries: (g.entries || []).filter(e => (e.source || 'manual') === f) }))
    .filter(g => g.entries.length > 0)
})
// 当前选中的表格标签（key 为空、或该表被来源筛掉时回退到第一张表，
// 这样切换「来源」后标签高亮不会停在一张已经不在列表里的表上）
const undoActiveKey = ref('')
const undoActiveGroup = computed(() => {
  const list = filteredUndoGroups.value
  if (!list.length) return null
  return list.find(g => g.key === undoActiveKey.value) || list[0]
})
// 虚拟滚动窗口：当前表的折叠行做窗口化，行高不固定（展开会变高）用实测 Map + 估算兜底。
const undoVirtual = computed(() => {
  void undoHeightsRev.value // Map 本身非响应式，靠这个版本号触发重算
  return undoVirtualWindow({
    rows: (undoActiveGroup.value && undoActiveGroup.value.entries) || [],
    heights: undoRowHeights,
    estH: 40,
    scrollTop: undoScrollTop.value,
    viewportH: undoViewportH.value,
    overscan: 6,
    virtualFrom: 60,
  })
})
// 真正渲染的行：窗口化时是切片，否则整表（零拷贝）。
const undoRenderEntries = computed(() => {
  const all = (undoActiveGroup.value && undoActiveGroup.value.entries) || []
  const w = undoVirtual.value
  return w.active ? all.slice(w.start, w.end) : all
})
// 行渲染/翻页后测一次高度（requestAnimationFrame 等 DOM 落定），行高变化驱动虚拟窗口重算。
watch(undoRenderEntries, () => requestAnimationFrame(measureUndoRows))
// 标签行右侧的合计：口径与标签上的数字一致（都是「步」，不是「条」），随来源筛选一起变
const undoTotalSteps = computed(() =>
  filteredUndoGroups.value.reduce((s, g) => s + (g.entries || []).filter(e => e.dir === 1).length, 0)
)
// 撤销记录列表滚动容器（自定义滚动条的目标）
const undoListRef = ref(null)
// 撤销记录的保留期（'forever' | '7d' | '30d' | '180d'）。默认永久 —— 与后端
// retentionStore.DEFAULTS.undo 一致；真值进页面时从 /api/retention 读，不在前端写死。
const undoRetention = ref('forever')
const busyUndo = ref(false)
// 撤销列表首屏：空列表和「还在读」是两件事，不能都显示「暂无记录」（会闪一下假空态）
const undoLoading = ref(true)
const undoError = ref(false)
// KeepAlive 首次激活紧跟 onMounted，已经拉过一次；标记让 onActivated 跳过首次、只在其后切回时重拉。
let undoMountedOnce = false
// 展开「一次改动（N 项）」里的逐条明细：只有同一批次（同一次保存）改了多格时才有意义。
// 展开后每条自带「只撤这一条」——值日/座位这类单格记录可以跳过后面的记录单独退
// （整块快照类型不给这个按钮，后端也会拒绝）。
const undoExpanded = reactive({})
function toggleUndoExpand(key) {
  undoExpanded[key] = !undoExpanded[key]
}
// 展开动画结束后由 <Transition @after-enter> 调用：此时 DOM 高度已就位，
// scrollHeight 才包含明细，定位不会被钳住；瞬时赋值避免 smooth 与动画抢布局卡住。
function scrollUndoRowToTop(key) {
  measureUndoRows() // 展开后行高变了，先测再定位（虚拟窗口才能算准）
  const box = undoListRef.value
  const row = box && box.querySelector(`[data-undo-key="${CSS.escape(key)}"]`)
  const top = undoRowScrollTarget(box, row)
  if (top != null) box.scrollTop = top
}
function isUndoExpanded(key) {
  return !!undoExpanded[key]
}
// 账号数据管理弹窗改了保留档位/删了数据：重扫占用，并刷新撤销列表
// （撤销记录可能被删，面板要跟着更新）。
function onAccountDataChanged() {
  loadDiskUsage(true)
  ctx.loadUndo({ silent: true, mode: 'full' })
}

// 滚到列表底部附近加载下一页（学生管理页同款 nearBottom + armed 去重）。
// 到底后继续滚会持续触发 scroll，没有 armed 标志会刷出一串请求。
let undoScrollArmed = true
function onUndoTlScroll() {
  const el = undoListRef.value
  if (!el) return
  undoScrollTop.value = el.scrollTop // 虚拟窗口定位
  const nearBottom = el.scrollHeight - el.scrollTop - el.clientHeight < 120
  if (nearBottom) {
    if (undoScrollArmed) { undoScrollArmed = false; ctx.loadMoreUndo() }
  } else {
    undoScrollArmed = true
  }
}
// 点标签切表：内容整体换掉，滚动位置必须回到顶部，
// 否则新表会停在上一张表留下的中间位置，看着像「没切过去」。
function selectUndoGroup(key) {
  if (undoActiveKey.value === key) return
  undoActiveKey.value = key
  const el = undoListRef.value
  if (el) el.scrollTop = 0
  undoScrollTop.value = 0 // 虚拟窗口跟着回顶
  undoScrollArmed = true
  // 失效状态只算当前这张表：切表再取，不在进入页面时把所有表都算一遍
  ctx.loadUndoStale(key)
}
// 来源筛选把当前表筛掉时，active 会回落到第一张 —— 新表的失效状态要跟着换
watch(() => undoActiveGroup.value && undoActiveGroup.value.key, (k) => {
  if (k) ctx.loadUndoStale(k)
})
// Theme
const selectedThemeId = ref('')
// 是否合并相同内容的重复提示
const mergeNotifications = ref(true)
// Background image
const bgImageUrl = ref('')
const bgImageFileName = ref('')
// 性能面板：逐进程内存列表 + 三个重启目标的存活状态
const perfProcs = ref([])
// 首位进程条形的目标占比（0.85~0.95）：让最高占用不固定满格，每次采样小幅跳动更自然
const perfTopRatio = ref(0.9)
const perfAlive = ref({ front: false, backend: false, widget: false })
// 性能面板：内存总计 / 近一分钟平均 / 自启动最高（均来自主进程采样，单位 KB）
// null 表示尚无数据，展示为占位符，避免出现误导性的 0 MB
const perfTotal = ref(null)
const perfAvg = ref(null)
const perfMax = ref(null)
// 按用途分组：前端（主窗口渲染进程）/ 后端 / 其他
const perfFront = ref(null)
const perfBackend = ref(null)
const perfOther = ref(null)
const perfStartupTotal = ref(0)
// 快速启动：占位页是否等首页数据（下次启动生效）。初值直接读 localStorage，
// 避免进页面先显示默认值再跳一下；读写单源见 utils/fastStartup.js。
const fastStartup = ref(readFastStartup())
// 空间管理：磁盘占用统计（主进程只读扫描，按四类 + 其他归账），null 表示还没扫过
const diskUsage = ref(null)
const diskUsageError = ref('')
const busyDisk = ref(false)
// 「清理微缩图」进行中：删几千个文件要几秒，期间按钮禁用避免重复点
const busyPurgeThumbs = ref(false)
const busySweepThumbs = ref(false)
// 「整理数据库」进行中：VACUUM 会独占库文件并阻塞后端，期间按钮禁用避免重复点
const busyVacuum = ref(false)
// 进度框是否可见：点「取消」只关它，busyVacuum 继续为 true（后台还在整理）
const vacuumDialog = ref(false)
// 挂载与显隐分开：v-if 跟着 vacuumDialog 走的话，点「取消」那一瞬整块被卸载，
// DialogShell 的离场动画跑不出来（与回收站预览、数据导出弹窗同一根因）。
const vacuumMounted = ref(false)
watch(vacuumDialog, (v) => { if (v) vacuumMounted.value = true })
// 「清理日志」进行中：四个日志文件逐个截断，期间按钮禁用避免重复点
const busyLogs = ref(false)
const busyCache = ref(false)
// 整理进度文案：ConfirmDialog 是 whitespace-pre-line，换行必须用 \n 而不是 <br>
const vacuumProgressText = '耗时与库大小成正比（约 3 秒/GB）。\n期间请勿操作，数据与照片不会丢失，完成后会自动刷新占用。'
const busyGc = ref(false)
const busyRestartBackend = ref(false)
const busyRestartWidget = ref(false)
const busyRestartAll = ref(false)
const _perfTimer = ref(null)

// 非响应式实例状态（动画帧/定时器句柄与搜索闪动标记）挂在 ctx 上单源共享

const user = computed(() => {
  return getCurrentUser()
})
// 安全等级下拉选项（与引导页同一套文案）
const securityLevelOptions = computed(() => {
  return [
    { value: 'plain', label: '明文模式（不加密）' },
    { value: 'nopass', label: '无密码模式（加密，免密登录）' },
    { value: 'password', label: '普通密码模式（加密 + 登录密码）' },
    { value: 'privacy', label: '超级隐私模式（密码 + 恢复词）' },
  ]
})
const securityLevelHint = computed(() => {
  if (securityLevelLoading.value) return '加载中…'
  if (busySecurityLevel.value) return '切换中…'
  if (securityLevel.value === 'plain') {
    // 列出明文班（V11.2-08）：只说「当前为明文」用户不知道是哪几个班要补加密。
    const plain = classSecurity.value.filter((c) => c.encrypted === false)
    if (plain.length) return `以下班级为明文：${plain.map((c) => c.className || c.slug).join('、')}`
    return '当前为明文，可升级为加密'
  }
  return ''
})
// 登录保持的右侧提示：只表达状态，天数本身已经在左侧下拉里
const loginPolicyHint = computed(() => {
  if (loginPolicyLoading.value) return '加载中…'
  if (busyLoginPolicy.value) return '保存中…'
  return '期间使用会自动顺延'
})
// 兼容导出弹窗：除明文外都视为加密库
const dbEncrypted = computed(() => {
  return securityLevel.value !== 'plain'
})
// 当前等级是否需要登录密码：明文 / 无密码两档在切换时后端会把 users.password 置空
// （见 account.js 的 security-level 分支），因此没有「当前密码」可比对，也没有「修改密码」
// 这个动作可做（设密码的唯一入口是切换安全等级）。
// securityLevel 加载完成前是 ''，此时按「有密码」处理，避免界面先闪一下无密码态。
const hasLoginPassword = computed(() => {
  const lv = securityLevel.value
  return lv !== 'plain' && lv !== 'nopass'
})
const securityNeedsCurrent = computed(() => {
  return securityLevel.value === 'password' || securityLevel.value === 'privacy'
})
const securityNeedsNew = computed(() => {
  const t = securityDialog.value.target
  return !securityNeedsCurrent.value && (t === 'password' || t === 'privacy')
})
const securityDialogMessage = computed(() => {
  switch (securityDialog.value.target) {
    case 'plain':
      return '关闭加密后数据库将以明文保存，任何能访问该文件的程序都能直接读取其中数据；重新加密无法回退这段时间的暴露风险。'
    case 'nopass':
      return '改为无密码模式：数据库仍然加密，但登录不再需要密码，换机或换 Windows 账户后仍无法打开。'
    case 'password':
      return '改为普通密码模式：使用登录密码登录，数据库由本机主密钥自动解锁，不再需要恢复词。'
    case 'privacy':
      return '开启超级隐私模式后，库密钥只由「登录密码 + 12 词恢复词」包裹，忘记两者将永久无法恢复数据。'
    default:
      return ''
  }
})
// 忘记密码的退路随等级不同，两档不能共用一句提示：
// 普通密码库由本机主密钥包裹，可在原机走「忘记密码 → 使用本机信息恢复」（auth.js 的 db-recover，
// 要求原机 + 原 Windows 用户 + 库文件仍在）；超级隐私库没有主密钥包裹，本机恢复不适用，
// 唯一退路是恢复词。把这两档说成一样，会让用户误以为超级隐私也有本机退路。
const securityNewPwdHint = computed(() => (
  securityDialog.value.target === 'privacy'
    ? '恢复词只显示一次，务必先下载保存；密码与恢复词同时丢失将无法恢复数据。'
    : '请记牢：忘记密码可在原机走「忘记密码 → 使用本机信息恢复」；换机后无法找回。'
))
const changePwdHint = computed(() => {
  if (securityLevel.value !== 'privacy') return '忘记密码可以点击下面的按钮尝试恢复。'
  // 混合态（V11.2-09）：任一班开隐私 → 账号级显示 privacy，但另有 encrypted=1/protect=0
  // 的班仍可由本机主密钥解锁，不能一刀切说「只能用恢复词找回」。
  const nonPrivacy = classSecurity.value.filter((c) => c.encrypted === true && c.protect === false)
  if (nonPrivacy.length) return '部分班级仍由本机主密钥保护，可在原机恢复；开启超级隐私的班级忘记密码只能用恢复词找回。'
  return '改完请记牢：超级隐私模式忘记密码只能用恢复词找回。'
})
// 主题下拉与主题选择器共用 store 的 allThemes，避免两处列表漂移
const themeOptions = computed(() => {
  return allThemes.value.map(t => ({ value: t.id, label: t.name }))
})
// 玻璃系主题（旧毛玻璃 / 新毛玻璃）共用「背景图片 + 透明度」两组设置
const isGlassTheme = computed(() => {
  return currentTheme.value === 'glass' || currentTheme.value === 'glass2'
})
// 设置项搜索结果：分区标题 + 分区内的具体设置项；关键字为空时全部列出
// 关键字按「标题文本 / 拼音首字母」匹配，单个汉字或单个字母都会即时搜索
// 渲染顺序为「先分区标题、再设置项」，逐条错开延迟直接取渲染下标 idx（见模板），
// 这样整份结果是一条连续的错开序列；行的 key 带关键字，每次搜索整批重新挂载，不会重启个别行。
const settingsSearchResults = computed(() => {
  const q = settingsSearch.value.trim().toLowerCase()
  // 文本 / 手写首字母 / pinyin-match 三路同口径（Q1-07）
  const hit = (label, py) => !q || label.toLowerCase().includes(q) || String(py || '').includes(q) || pinyinHit(label, q)
  const sections = settingsSections.value
    .filter(s => hit(s.label, s.py))
    .map(s => ({ id: 'section:' + s.key, label: s.label, key: s.key, section: '' }))
  const items = settingsItems.value
    .filter(i => hit(i.label, i.py))
    .map(i => ({ id: 'item:' + i.section + ':' + i.label, label: i.label, key: i.section, section: i.section }))
  return [...sections, ...items]
})
// 学期下拉：值为学期 id，标签为学期名
const semesterOptions = computed(() => {
  return semesters.value.map(s => ({ value: s.id, label: s.name || '未命名学期' }))
})
// 当前选中的学期对象（未选中时取列表第一条）
const activeSemester = computed(() => {
  return semesters.value.find(s => s.id === semesterId.value) || semesters.value[0] || null
})
// 删除学期确认文案：点明删的是哪个学期，删的是当前学期时额外提示会自动切到其它学期
const deleteSemesterMessage = computed(() => {
  const cur = activeSemester.value
  if (!cur) return ''
  const name = cur.name || '未命名学期'
  // ConfirmDialog 用 whitespace-pre-line 渲染纯文本：换行用 \n，不能写 <br>
  const tail = cur.is_current && semesters.value.length > 1
    ? '\n它是当前学期，删除后会自动切换到其它学期。'
    : ''
  return `确定删除学期「${name}」吗？删除后不可恢复。${tail}`
})
// 本学期时长（按天数折算周数，只读展示）
const semesterWeeks = computed(() => {
  if (!semesterStart.value || !semesterEnd.value) return 0
  const days = Math.round((new Date(semesterEnd.value) - new Date(semesterStart.value)) / 86400000) + 1
  return days > 0 ? Math.round(days / 7) : 0
})
// 学期起止日期的合法性：结束不能早于开始。
// 存反了不是显示问题 —— 值日/座位的快照补存拿 semesterRange() 当范围上界，
// 上界小于下界时那边会直接判「学期范围外」整段跳过，用户看到的是「历史记录一直是空的」。
// 两端都留空是允许的（表示不限），只有一端有值也不校验。
const semesterDateError = computed(() => {
  const s = semesterStart.value
  const e = semesterEnd.value
  if (!s || !e) return ''
  if (e < s) return '结束日期不能早于开始日期'
  return ''
})
// 有没有改动过日期（决定「保存」按钮是否可点）
const semesterDatesDirty = computed(() => {
  const cur = activeSemester.value
  if (!cur) return false
  return (cur.start_date || '') !== semesterStart.value || (cur.end_date || '') !== semesterEnd.value
})
// 预览图走 resourceUrl：补完整后端地址并追加 ?token=，保证打包版 file:// 下能通过鉴权
const bgImagePreviewUrl = computed(() => {
  return bgImageUrl.value ? resourceUrl(bgImageUrl.value) : ''
})
const hasUndoRecords = computed(() => {
  return undoGroups.value.length > 0
})
// 表中文名由后端 /api/undo 下发，与 AI/MCP 权限表同源（READ_TABLE_LABELS）。
// 前端不再写第二份映射——以前这里写死「学生表/收费记录/成绩记录」，
// 和权限表的「学生名单/班费收支/加分扣分」对不上，同一张表两种叫法。
// 不在映射里的历史分组名（如「班干部」）原样显示。
const undoTableLabels = ref({})
// 性能面板：全局存活状态——三个目标全部存活才算「正常」，否则「部分未启动」
const perfAllAlive = computed(() => {
  const a = perfAlive.value
  return !!(a.front && a.backend && a.widget)
})
// 性能面板：逐进程内存行，按占用从高到低排序
// 占用优先取 privWsKB（专用工作集，与任务管理器「进程」页口径一致）；
// 取不到（非 Windows / 计数器不可用）时回退到 privateKB（私有提交量）
const perfRows = computed(() => {
  const rows = perfProcs.value.map(p => ({
    key: p.key,
    name: p.name,
    memKB: typeof p.privWsKB === 'number'
      ? p.privWsKB
      : (typeof p.privateKB === 'number' ? p.privateKB : null),
  }))
  rows.sort((a, b) => (b.memKB || 0) - (a.memKB || 0))
  return rows
})
// 条形相对比例的分母：让占用最高的进程对应 perfTopRatio（85%~95%）而非满格，
// 其余进程按同比例缩放；分母取 top/ratio 保证首位不恒定 100%
const perfMaxKB = computed(() => {
  const top = perfRows.value[0]
  const topKB = Math.max(1, (top && top.memKB) || 0)
  return topKB / (perfTopRatio.value || 0.9)
})
// 空间管理：彩条分段。颜色是固定的图表色板，不走主题变量 ——
// 四套主题里 --color-primary / --color-info 有重合（base-accent 下两者同值），
// 用主题色会出现「软件本体」和「其他账号」同色的情况，图例就失去意义。
const DISK_CATEGORIES = [
  { key: 'app', label: '软件本体', color: '#5b8def' },
  { key: 'currentAccount', label: '该账号数据', color: '#22c55e' },
  { key: 'otherAccounts', label: '其他账号数据', color: '#f59e0b' },
  { key: 'uploads', label: '上传文件（各账号共享）', color: '#14b8a6' },
  { key: 'thumbs', label: '图片微缩图', color: '#a855f7' },
  { key: 'logs', label: '日志', color: '#64748b' },
  { key: 'cache', label: 'Electron 缓存', color: '#ec4899' },
  { key: 'other', label: '其他', color: '#94a3b8' },
]
// 空间管理：当前选中的分类（null = 未选中），点彩条或图例走同一入口，再点一次取消
const selectedDiskKey = ref(null)
// 悬浮详情：{ x, y, seg }，鼠标在彩条/图例上移动时更新，移出即清空
const diskTip = ref(null)
// 点别处退出后先抑制浮窗，直到鼠标离开彩条/图例再恢复，免得鼠标没动就立刻弹回来
const diskTipSuppressed = ref(false)
// 百分比按各段合计（= 磁盘上属于本软件的全部体积）算，图例里的占比加起来是 100%
const diskSegments = computed(() => {
  const u = diskUsage.value
  if (!u) return []
  const total = Number(u.total) || 0
  return DISK_CATEGORIES.map((c) => {
    const bytes = Number(u[c.key]) || 0
    const pct = total > 0 ? (bytes / total) * 100 : 0
    return {
      ...c,
      bytes,
      pct,
      pctText: pct >= 9.95 ? `${Math.round(pct)}%` : (pct > 0 ? `${pct.toFixed(1)}%` : '0%'),
    }
  }).filter((s) => s.bytes > 0)
})
// 选中详情以 diskSegments 为唯一真源：重新统计后该分类消失就自动回到未选中态
const selectedDiskSegment = computed(() =>
  selectedDiskKey.value ? diskSegments.value.find((s) => s.key === selectedDiskKey.value) || null : null,
)

// ===== ctx 袋：三个逻辑模块经它互调 =====
const ctx = {
  // 状态 ref（.value 访问）
  settingsSearch, settingsSearchOpen, searchPopup, searchActiveIndex, settingsSections, settingsItems,
  modalType, newUsername, usernamePassword, oldPassword, newPassword, confirmPassword, pwdError, busyPwd,
  usernameError, busyUsername, exportPassword, exportEncrypt, exportDbPwd, exportDbPwdConfirm, busyExport, exportProgress,
  semesters, semesterId, semesterNameDraft, showRenameSemester, newSemesterName, showAddSemester,
  showDeleteSemester, busySemester, busySemesterDate, semesterStart, semesterEnd, semesterDateErrorText,
  dialog, dialogMounted, dialogCallback, deleteTimer, classList, currentSlug, currentClassName, switchingClass, classDialogVisible, classInfo, toolboxEnabled, rollcallExcludeAbsent, rollcallIncludeProvisional, noteSavePath, screenshotSavePath,
  unlockDialogEverOpened, unlockDialogOpen, unlockDialogRef,
  pendingUnlockSlug: '',
  screenshotDir, usbAutoOpen, desktopWidgetEnabled, loaded, _fromMainHandler, dataDir, logsDir,
  busyDataDir, securityLevel, securityLevelLoading, busySecurityLevel,
  securityDialog, privacyPhrase, undoGroups, undoRecords, undoTableLabels, undoPaging, undoPageSize, undoPage, undoPendingFile, undoSourceFilter, filteredUndoGroups, undoActiveKey, busyUndo, undoLoading, undoError, undoRetention, selectedThemeId, mergeNotifications,
  bgImageUrl, bgImageFileName, perfProcs, perfTopRatio, perfAlive, perfTotal, perfAvg, perfMax,
  perfFront, perfBackend, perfOther, perfStartupTotal, fastStartup, busyGc, busyRestartBackend, busyRestartWidget,
  busyRestartAll, _perfTimer, diskUsage, diskUsageError, busyDisk, busyPurgeThumbs, busySweepThumbs, busyVacuum, vacuumDialog, busyLogs, busyCache,
  selectedDiskKey, diskTip, diskTipSuppressed,
  // storeToRefs（也是 ref）
  currentTheme, bgMaskOpacity, glassOpacity, iconStyle, animationsEnabled, pendingMode,
  nightSupported, followSystem,
  // computed（ref）
  user, securityLevelOptions, securityLevelHint, dbEncrypted, hasLoginPassword, securityNeedsCurrent, securityNeedsNew,
  loginPolicyDays, loginPolicyOptions, loginPolicyHint, loginPolicyLoading, busyLoginPolicy,
  securityDialogMessage, themeOptions, isGlassTheme, settingsSearchResults, semesterOptions, activeSemester,
  deleteSemesterMessage, semesterWeeks, semesterDateError, semesterDatesDirty, bgImagePreviewUrl,
  hasUndoRecords, perfAllAlive, perfRows, perfMaxKB, diskSegments,
  // store / router（普通对象）
  themeStore, route, router,
  // 模板 ref
  settingsSearchInput, settingsSearchPopup, bgImageInput,
  // 非响应式临时字段
  _flashTimer: null, _flashRaf: null, _focusSig: null, _diskAt: 0,
}

// 迟绑定：三个逻辑模块的方法回填进 ctx（互相调用在运行时经 ctx 解析）
Object.assign(ctx, useSettingsSearch(ctx), useSettingsData(ctx), useSettingsAppearance(ctx))

// 点彩条/图例以外的地方 → 退出悬浮详情与选中预览。监听器随组件作用域自动释放。
const diskDisposables = useDisposables()
diskDisposables.listen(document, 'click', (ev) => ctx.onDiskOutsideClick(ev))

// ===== 模板顶层绑定：由逻辑模块提供、模板用到的方法 =====
const {
  barPct, changeDataDir, changePassword, changeUsername, changeUndoRetention,
  clearBgImage, clearSettingsSearch, clearUndo, closeModal, closeSecurityDialog,
  confirmAddSemester, confirmDeleteSemester, confirmLogout, confirmSearchActive, confirmSecurityLevel,
  exportDb, fmtBytes, fmtMem, fmtTs, goToSettingsSection, groupLabel, hideDiskTip, loadDiskUsage, moveSearchActive,
  onAnimationsChange, onBgImageFileChange, onBgMaskOpacityChange, onDesktopWidgetChange,
  onDialogCancel, onDialogConfirm, onFastStartupChange, onFollowSystemChange, onGlassOpacityChange, onIconStyleChange,
  onMergeNotificationsChange, onPrivacyPhraseSaved, onRollcallExcludeAbsentChange, onRollcallIncludeProvisionalChange, onSecurityLevelChange, onLoginPolicyChange, onSelectMode, onSelectSemester,
  onSettingsSearchBlur, onSettingsSearchFocus, onThemeSelect, onToolboxChange,
  onUsbAutoOpenChange, openAddSemester, openClassDialog, openDeleteAccount, openDeleteClass, openDir, openLogsDir, copyPath, openModal, openRenameSemester,
  purgeThumbs, sweepThumbs, vacuumDb, cancelVacuumWait, clearLogs, clearCache,
  recycleAll, redoEntry, requestDeleteSemester, restartAll, restartBackend, restartFrontend,
  restartWidget, renameClassFromSettings, saveClassInfoFromSettings, saveSemesterName, saveSemesterSettings, selectDiskSegment, selectFolder, showDiskTip,
  sourceBadgeClass, sourceLabel, switchClassFromSettings, createClassFromSettings, undoableCount, undoMember, undoRow, undoActionLabel, retryPendingFile,
  submitClassUnlock, closeClassUnlock,
  loadUndo,
} = ctx

// 「修改密码 → 忘记密码？」：已登录且账号已知，所以不列账号列表，直接拿当前账号的库文件验证。
// 验证通过后设新密码（后端换发常规 token），具体流程在 LocalRecoverDialog 里。
const localRecoverVisible = ref(false)
function openLocalRecover() {
  // 账号级是 privacy 也可能是混合态：仍有非超级隐私班（本机主密钥包裹）可恢复。
  // 不能按账号级一刀切拦死（V12-29）；弹窗/后端会按班校验，选到隐私班自然走不通。
  const hasRecoverable = classSecurity.value.some((c) => c.protect === false)
  if (securityLevel.value === 'privacy' && !hasRecoverable) {
    useNotification().warning('超级隐私模式没有本机恢复通道：忘记密码只能用 12 词恢复词在登录页重置。')
    return
  }
  localRecoverVisible.value = true
}
function onLocalRecoverDone() {
  localRecoverVisible.value = false
  closeModal()   // 底下的修改密码弹窗还留着上一次填的旧密码，一起关掉，避免误提交
  useNotification().success('密码已重设，下次登录请使用新密码')
}

// 懒加载弹窗保活：首次打开后保持挂载，关闭只降 visible，保留退出动画
watch(() => dialog.value.visible, (n) => { if (n) dialogMounted.value = true })
// 关键字变化时高亮回到第一条（回车默认跳第一个）
watch(settingsSearch, () => {
  searchActiveIndex.value = 0
  // 结果行 :key 保持 item.id（V4-B08-05：掺搜索词会每击键全量重挂载 DOM），
  // 所以复用节点的浮入动画不会自动重播；把动画拨回 0，逐条错开的节奏照旧。
  nextTick(() => replayCssAnimations(settingsSearchPopup.value, 'settingsSearchRowIn'))
})
// 跨页定位：其他页面（如标题栏全局搜索）跳转到 /settings?focus=... 时定位到目标设置
watch(() => route.query.focus, () => { ctx._applyRouteFocus() })

// F07-10：首屏只发渲染立刻要用的请求；其余非首屏区块（U 盘自动打开、数据目录、
// 安全级别、登录保持、启动耗时、磁盘用量）等首帧画完再逐条发，
// 避免挂载同 tick 十几条请求一起排队，把首屏 INP 拖长。
function runAfterFirstPaint(fn) {
  if (typeof window.requestIdleCallback === 'function') window.requestIdleCallback(fn, { timeout: 1500 })
  else setTimeout(fn, 50)
}
function runDeferredLoads(tasks) {
  let i = 0
  const next = () => {
    if (i >= tasks.length) return
    try { tasks[i++]() } catch (_) { /* 单项失败不阻断后续 */ }
    if (i < tasks.length) runAfterFirstPaint(next)
  }
  runAfterFirstPaint(next)
}

// 非首屏区块的读取清单：首帧后逐条发（P3-15/F07-10）。
const deferredSettingsLoads = [
  ctx.loadUsbAutoOpen,
  ctx.loadDataDirs,
  ctx.loadSecurityLevel,
  ctx.loadLoginPolicy,
  ctx.loadStartup,
  // 空间管理：磁盘占用不进轮询（目录遍历代价大），首帧后再扫，20s 内重复进入复用上次结果
  () => ctx.loadDiskUsage(),
]

onMounted(() => {
  selectedThemeId.value = currentTheme.value
  bgImageUrl.value = themeStore.backgroundImage
  mergeNotifications.value = (localStorage.getItem('mergeNotifications') ?? '1') === '1'
  ctx.loadUndo()
  // 保留期是「会不会被自动删」的唯一依据：进页面读一次，不在前端猜默认值
  ctx.loadUndoRetention()
  undoMountedOnce = true
  // 虚拟滚动：观察容器可视高度；行高在列表渲染后测（ResizeObserver 会随展开收起自动回调）。
  if (typeof ResizeObserver !== 'undefined') {
    undoResizeObs = new ResizeObserver(() => {
      const box = undoListRef.value
      if (box) undoViewportH.value = box.clientHeight || 300
      measureUndoRows()
    })
    if (undoListRef.value) undoResizeObs.observe(undoListRef.value)
  }
  ctx.loadSemesterSettings()
  ctx.loadWidgetSettings()
  // 班级列表：账号信息区的「当前班级」和危险区的删班入口都要用，进页面拉一次。
  // 如果是从切班 / 建班的重建中回来（弹窗原本开着），顺带把班级信息一起拉回来再重开。
  // 顺序与首页一致：先填后显 —— ClassInfoDialog 只在 visible 由 false→true 时初始化
  // 表单，先开再填会得到一个字段全空的表单，数据回来也不会补。
  if (settingsClassDialogOpen.value) {
    Promise.all([ctx.loadClassInfo(), ctx.loadClasses()]).finally(() => { classDialogVisible.value = true })
  } else {
    ctx.loadClasses()
  }
  runDeferredLoads(deferredSettingsLoads)
  ctx._startPerfPolling()
  _fromMainHandler.value = window.electron?.on(RECEIVE.FROM_MAIN, (data) => {
    // 浮窗右键「关闭工具箱」会把持久化开关置 false，这里刷新一下开关状态
    if (data && data.type === 'toolbox-close-request') ctx.loadWidgetSettings()
  })
})
// 设置页被 KeepAlive 缓存：切走页面走 deactivated 而非 beforeUnmount，
// 必须在这里停掉轮询，否则离开设置页后仍会每 1.8s 采样一次（常驻开销）。
onActivated(() => {
  ctx._startPerfPolling()
  // 页面被 KeepAlive 缓存：MCP / AI / 另一个窗口在页面停留期间写的数据，
  // 切回来时静默重拉一次撤销列表（onMounted 已拉过首次，这里跳过避免重复请求）。
  // 类似 AI 消息的增量补新：但撤销会因 dir 翻转需要整体重算，所以全量重拉 +
  // 保住滚动位置，做到无感——用户看着还是原来那一行，新记录自己冒出来。
  if (undoMountedOnce) {
    const box = undoListRef.value
    const keepTop = box ? box.scrollTop : 0
    Promise.resolve(ctx.loadUndo({ silent: true, mode: 'full' })).then(() => {
      if (box && box.isConnected) box.scrollTop = keepTop
    })
    // 保留期可能刚在「账号数据管理」里被改过（同一个策略值），切回来要重读，
    // 否则下拉显示的还是上次进页面时的档位。
    ctx.loadUndoRetention()
  } else undoMountedOnce = true
  // 从别的页面切回来时库文件可能已经变大，重扫一次（20s 节流在方法内）
  ctx.loadDiskUsage()
  // 关闭菜单里的「下次不再提示」勾选框写的是同一个 key：切回来时重读一次，
  // 否则下拉显示的还是上次进页面时的值（KeepAlive 不重建 setup）。
  closeAction.value = readCloseAction()
  // KeepAlive 恢复时若恢复词仍在展示，重新开启屏幕捕获保护
  ctx.syncPrivacyPhraseGuard(!!privacyPhrase.value)
  // 首次进入（或被缓存的页被重新激活）时若 URL 带 focus，定位到目标设置
  ctx._applyRouteFocus()
})
onDeactivated(() => {
  ctx._stopPerfPolling()
  // 离开设置页时关闭屏幕捕获保护（恢复词区块已不可见）
  ctx.syncPrivacyPhraseGuard(false)
  // 离开设置页时收起搜索弹窗并解除滚动监听，避免弹窗残留在 body 上
  ctx._removeSearchPopupListeners()
  settingsSearchOpen.value = false
  clearTimeout(ctx._flashTimer)
  cancelAnimationFrame(ctx._flashRaf)
})
onBeforeUnmount(() => {
  if (undoResizeObs) { undoResizeObs.disconnect(); undoResizeObs = null }
  ctx.syncPrivacyPhraseGuard(false)
  ctx.clearDeleteTimer()
  ctx._stopPerfPolling()
  ctx._removeSearchPopupListeners()
  clearTimeout(ctx._flashTimer)
  cancelAnimationFrame(ctx._flashRaf)
  if (_fromMainHandler.value) {
    window.electron?.off(RECEIVE.FROM_MAIN, _fromMainHandler.value)
  }
})
</script>

<style scoped>
/* 导出弹窗勾选「加密导出备份包」后，两个密码框从 0 长到实际高度。
   过渡加在内层 max-height 上，弹窗根高度由内容撑着，会跟着逐帧变化。
   关闭动画时全局 html.no-animations 会把时长压到 0，这里不用另外判断。 */
.export-pwd-enter-active,
.export-pwd-leave-active {
  transition: opacity 0.2s ease, max-height 0.26s cubic-bezier(0.4, 0, 0.2, 1);
  overflow: hidden;
  max-height: 160px;
}
.export-pwd-enter-from,
.export-pwd-leave-to {
  opacity: 0;
  max-height: 0;
}
/* 「当前班级」旁边的「切换」：毛玻璃小胶囊。
   配方与 ClassInfoDialog 的 .glass-cancel 同源（文字色低透明度遮罩 + 背景模糊），
   保证全应用所有毛玻璃按钮观感一致；底色不写死白色，夜间才不会变成刺眼的白块。 */
.glass-switch {
  padding: 2px 10px;
  border-radius: 999px;
  font-size: 12px;
  line-height: 1.6;
  white-space: nowrap;
  color: var(--color-text);
  background-color: color-mix(in srgb, var(--color-text) 10%, transparent);
  backdrop-filter: blur(12px) saturate(1.3);
  /* 只有玻璃自身的内高光，不投外阴影：外投影会让它从账号信息行里"浮起来" */
  box-shadow: inset 0 1px 0 rgba(255, 255, 255, 0.6);
  transition: background-color 0.15s ease;
}
.glass-switch:hover {
  background-color: color-mix(in srgb, var(--color-text) 16%, transparent);
}

/* 内存占用进度条：与开关同属「豁免 AAA 加深」的装饰性蓝色，走 vivid 档 */
.perf-bar {
  background-color: var(--color-primary-vivid, var(--color-primary));
}

/* 设置项搜索跳转锚点：滚动到标题时留出上边距，避免紧贴内容区顶端 */
[id^="settings-section-"] {
  scroll-margin-top: 1.5rem;
}

/* ===== 更改审查：表格标签 + 内容玻璃 =====
   标签行就是这一块的标题（表名 + 可退回步数），右侧挂一句合计；下面直接是记录列表。
   选中标签与下面内容同一套白色毛玻璃配方（ai-glass-panel + bg-white/55 + backdrop-blur-md），
   靠描边区分选中；未选中完全透明，只留文字与悬浮底色。
   毛玻璃主题给每个 button 加了 1px 描边 + 圆角 + ::before 荧光圈（特异性 0,2,1，
   高于 scoped 的 0,2,0），这里必须用 !important 清掉再自己给一套。 */
.undo-tabs-row {
  display: flex;
  align-items: flex-end;
  flex-wrap: wrap;
  gap: 4px 12px;
  margin-bottom: 10px;
}
.undo-tabs {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
  min-width: 0;
}
/* 合计：宽度够时与标签同一行右对齐，标签换行后落到下一行同样贴右 */
.undo-tabs-meta {
  margin-left: auto;
  font-size: 11px;
  line-height: 1.6;
  color: var(--color-text-muted, #9ca3af);
  white-space: nowrap;
}
/* 清空记录：先过 .btn-plain 那一层 —— 毛玻璃主题给「所有 button」加了 1px 描边 +
   圆角 + ::before 荧光环（特异性 0,2,1），裸文字链会被套成一颗发光胶囊，
   比旁边的「来源」下拉还抢眼。这里只补尺寸，颜色留 text-danger：
   它是这块里唯一不可逆的入口，警示只能靠颜色。 */
.undo-clear-btn {
  padding: 3px 10px;
  font-size: 12px;
  line-height: 1.4;
  cursor: pointer;
}
/* 内容玻璃：高度固定，不随「有几条记录」变化 —— 切标签时面板高度不跳，
   内容超出才出滚动条（列表少时下方留白，这是选定高度换来的稳定）。
   圆角用 --radius-card（base/glass2 = 8px，glass = 12px），跟随主题的「内嵌面板」档。 */
.undo-glass {
  height: 22.75rem; /* 320px（原列表上限）+ 44px（原二级标题行），整体高度与改版前一致 */
  border-radius: var(--radius-card, 0.5rem);
}
.undo-tab {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  max-width: 14rem;
  height: 2rem;
  padding: 0 12px;
  font-size: 12px;
  line-height: 1;
  /* 透明描边占位：选中时才显示颜色，避免选中瞬间文字横向跳 1px */
  border: 1px solid transparent !important;
  /* 圆角跟主题控件档（base/glass 6px、glass2 4px），与同页其它小按钮一致 */
  border-radius: var(--radius-control, 6px) !important;
  box-shadow: none !important;
  cursor: pointer;
  transition: background-color 0.2s ease, color 0.2s ease, border-color 0.2s ease;
}
.undo-tab::before { display: none !important; content: none !important; }
/* 选中：白色毛玻璃（bg-white/55 + backdrop-blur-md + ai-glass-panel 在标签上），描边落色 */
.undo-tab-on {
  border-color: var(--color-border) !important;
}
/* 未选中悬浮：只用文字色派生的一层淡底，深色模式自动跟着变，不写死白 */
.undo-tab:not(.undo-tab-on):hover {
  background-color: color-mix(in srgb, var(--color-text, #111827) 6%, transparent);
}
/* 表名可能很长（如「加分扣分记录」），标签宽度封顶后省略，不把整排撑开 */
.undo-tab-name {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
/* 步数胶囊：底色由当前文字色派生，选中（正文色）/ 未选中（辅助色）自动匹配 */
.undo-tab-count {
  min-width: 1.15rem;
  padding: 0 5px;
  font-size: 10px;
  line-height: 1.15rem;
  text-align: center;
  border-radius: 999px;
  background: color-mix(in srgb, currentColor 15%, transparent);
}

/* ===== 更改审查：记录时间轴 =====
   一行 = 一步动作。左侧竖线 + 圆点表达先后，实心 = 仍生效，空心 = 已撤销；
   竖线由每行的 .undo-tl-gutter::before 画（首行从圆点起、末行到圆点止），
   圆点是 gutter 的子元素、天然盖在线上，不需要额外描边处理。
   圆点用 --color-primary 而不是固定蓝色，换主题时跟着主色走。 */
.undo-tl {
  padding: 6px 0;
}
/* 虚拟滚动垫片：只撑高度，不画时间轴竖线 */
.undo-vpad {
  list-style: none;
  flex-shrink: 0;
}
.undo-tl-row {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 9px 16px 9px 0;
  /* 展开后滚到顶时留一点上边距，别让行紧贴容器顶（同设置项搜索的 scroll-margin 思路） */
  scroll-margin-top: 6px;
}
.undo-tl-gutter {
  position: relative;
  align-self: stretch;
  flex: 0 0 34px;
  width: 34px;
  display: flex;
  align-items: center;
  justify-content: center;
}
.undo-tl-gutter::before {
  content: '';
  position: absolute;
  top: 0;
  bottom: 0;
  left: 50%;
  width: 1px;
  margin-left: -0.5px;
  background: var(--color-border, #e5e7eb);
}
.undo-tl-row:first-child .undo-tl-gutter::before { top: 50%; }
.undo-tl-row:last-child .undo-tl-gutter::before { bottom: 50%; }
.undo-tl-row:only-child .undo-tl-gutter::before { display: none; }
.undo-tl-dot {
  position: relative;
  width: 9px;
  height: 9px;
  border-radius: 999px;
  background: var(--color-primary, #3b82f6);
}
/* 已撤销：空心点（底色 + 描边），与仍生效的实心点一眼可分 */
.undo-tl-dot.is-undone {
  background: var(--color-surface, #fff);
  border: 1px solid var(--color-border-strong, #d1d5db);
}
/* 悬浮底色由文字色派生：深色主题自动变浅，不写死白 */
.undo-tl-row:hover {
  background: color-mix(in srgb, var(--color-text, #111827) 4%, transparent);
}

/* ===== 更改审查：一步里改了多格时，展开逐条挑着退 =====
   只有「单格」记录（值日/座位单格、动态表单字段）给「只撤这一条」；
   整块快照类型不展开也无法单独退 —— 单独写回整块快照会把后面几条的改动一起抹掉。 */
.undo-expand {
  font-size: 11px;
  line-height: 1.6;
  padding: 0 7px;
  border: none;
  background: transparent;
  color: var(--color-info, #3b82f6);
  border-radius: 999px;
  cursor: pointer;
}
.undo-expand:hover {
  background: color-mix(in srgb, var(--color-info, #3b82f6) 12%, transparent);
}
/* 批次展开的明细：跟正式撤销行同等字号与行高，不因「被折叠过」就缩成附注。
   前面缩进 + 竖线表明「这几条属于上面那一步」，但排版按正式行来。 */
/* 收起/展开过渡：grid 0fr→1fr 能自适应内容高度，不用写死 max-height。
   内层 min-height:0 + overflow:hidden 才能让 0fr 真的把内容收没。 */
.undo-expand-wrap {
  display: grid;
  grid-template-rows: 1fr;
  transition: grid-template-rows 0.12s ease, opacity 0.12s ease;
}
.undo-expand-enter-from,
.undo-expand-leave-to {
  grid-template-rows: 0fr;
  opacity: 0;
}
.undo-expand-enter-to,
.undo-expand-leave-from {
  grid-template-rows: 1fr;
  opacity: 1;
}
.undo-expand-wrap > :deep(.undo-expand-inner) {
  min-height: 0;
  overflow: hidden;
}
.undo-members {
  display: flex;
  flex-direction: column;
  gap: 1px;
  margin: 6px 0 2px;
  /* 一批几十上百行时明细自己限高滚动，外层 .undo-tl 仍是主滚动容器；
     overscroll-behavior 让明细滚到底不带动外层。 */
  max-height: 12rem;
  overflow-y: auto;
  overscroll-behavior: contain;
}
.undo-member {
  display: flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
  padding: 4px 0 4px 16px;
  /* 竖线 + 缩进：这几条属于上面那一步；实线比虚线更像正式的时间轴延续 */
  border-left: 2px solid color-mix(in srgb, var(--color-border-strong, #d1d5db) 70%, transparent);
}
.undo-only {
  font-size: 12px;
  line-height: 1.6;
  padding: 1px 9px;
  border-radius: 999px;
  border: 1px solid var(--color-border, #e5e7eb);
  background: var(--color-surface, #fff);
  color: var(--color-text-muted, #6b7280);
  cursor: pointer;
  transition: background-color 0.2s ease, color 0.2s ease, border-color 0.2s ease;
}
.undo-only:hover {
  color: var(--color-warning, #f59e0b);
  border-color: color-mix(in srgb, var(--color-warning, #f59e0b) 45%, var(--color-border, #e5e7eb));
}
.undo-only:disabled { opacity: 0.4; cursor: default; }

/* ===== 更改审查：来源色标 =====
   三类来源各占一个语义色：手改 = info 蓝、AI 助手 = success 绿、MCP = warning 橙。
   底色是本色 14%~16% 的淡染，文字把本色与正文色按 7:3 混合：
   浅色主题下混出更深的同色系（11px 小字要够沉才看得清），
   深色主题下正文色是浅的，混出来自动提亮 —— 一套规则同时管日夜，不写两份。
   不用 --color-primary：base 主题的 primary 跟随用户强调色，可能是绿的，会和 AI 撞色。 */
.src-chip {
  display: inline-flex;
  align-items: center;
  padding: 1px 6px;
  font-size: 11px;
  font-weight: 500;
  line-height: 1.5;
  white-space: nowrap;
  border: 1px solid transparent;
  border-radius: 999px;
}
.src-manual {
  color: color-mix(in srgb, var(--color-info, #3b82f6) 70%, var(--color-text, #111827));
  background: color-mix(in srgb, var(--color-info, #3b82f6) 14%, transparent);
  border-color: color-mix(in srgb, var(--color-info, #3b82f6) 30%, transparent);
}
.src-ai {
  color: color-mix(in srgb, var(--color-success, #22c55e) 70%, var(--color-text, #111827));
  background: color-mix(in srgb, var(--color-success, #22c55e) 14%, transparent);
  border-color: color-mix(in srgb, var(--color-success, #22c55e) 30%, transparent);
}
.src-mcp {
  color: color-mix(in srgb, var(--color-warning, #f59e0b) 70%, var(--color-text, #111827));
  background: color-mix(in srgb, var(--color-warning, #f59e0b) 16%, transparent);
  border-color: color-mix(in srgb, var(--color-warning, #f59e0b) 32%, transparent);
}

/* 搜索弹窗：打开自下而上浮入，关闭向下淡出（div 由 <Transition> 包裹）。
   过渡类挂在 .settings-search-popup 前缀上，与基类样式分开，避免入场动画在关闭时被重放。 */
.settings-search-popup-enter-active {
  animation: settingsSearchPopupIn 0.18s ease-out both;
}
.settings-search-popup-leave-active {
  animation: settingsSearchPopupOut 0.16s ease-in both;
  /* 淡出途中不可点，避免误触已经「关闭」的弹窗 */
  pointer-events: none;
}
@keyframes settingsSearchPopupIn {
  from { opacity: 0; transform: translateY(10px); }
  to   { opacity: 1; transform: translateY(0); }
}
@keyframes settingsSearchPopupOut {
  from { opacity: 1; transform: translateY(0); }
  to   { opacity: 0; transform: translateY(10px); }
}

/* 弹窗内每条记录：自下而上浮入，按顺序逐条错开（延迟由行内 animation-delay 控制） */
.settings-search-row {
  animation: settingsSearchRowIn 0.2s ease-out both;
}
@keyframes settingsSearchRowIn {
  from { opacity: 0; transform: translateY(8px); }
  to   { opacity: 1; transform: translateY(0); }
}

/* 搜索无结果：与全局搜索（SearchDialog 的 .sd-empty）同款版式与入场动画
   （0.3s 淡入 + 6px 上浮），撑满弹窗高度、内容垂直居中。
   空态时弹窗的 overflow 已锁成 hidden，位移不会撑出滚动条，所以不会再抖。 */
.settings-search-empty {
  height: 100%;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 14px;
  text-align: center;
  animation: settingsSearchEmptyIn 0.3s ease both;
}
@keyframes settingsSearchEmptyIn {
  from { opacity: 0; transform: translateY(6px); }
  to   { opacity: 1; transform: none; }
}
.settings-search-empty-icon {
  width: 44px;
  height: 44px;
  color: var(--color-text-muted, #94a3b8);
  opacity: 0.9;
}
.settings-search-empty-text {
  margin: 0;
  font-size: 15px;
  letter-spacing: 0.5px;
  color: var(--color-text-muted, #94a3b8);
}
/* 空态按钮走组件上的 bg-info text-text-inverse class（与 EmptySnapshot 同款），
   配色由各主题的 button.bg-info.text-text-inverse 规则决定。 */

/* 搜索跳转后：目标毛玻璃块做一次柔和的蓝色荧光呼吸（2 次）。
   关键帧只改颜色的透明度、不改阴影的模糊/扩散尺寸，再配 ease-in-out，
   让荧光均匀地渐显渐隐（呼吸感），避免"撑开/突然亮起"的突变观感。
   动画期的 box-shadow 会盖过主题里 .bg-surface 的常规 box-shadow（CSS 动画优先级高于普通声明），
   故 keyframe 里带上原内高光，避免闪动时卡片失光。 */
.settings-flash {
  animation: settingsGlowFlash 0.8s ease-in-out 3;
}
@keyframes settingsGlowFlash {
  0%, 100% {
    box-shadow:
      0 0 0 3px rgba(37, 99, 235, 0),
      0 0 26px 8px rgba(37, 99, 235, 0),
      inset 0 1px 0 rgba(255, 255, 255, 0.15);
  }
  50% {
    box-shadow:
      0 0 0 3px rgba(37, 99, 235, 0.55),
      0 0 26px 8px rgba(37, 99, 235, 0.45),
      inset 0 1px 0 rgba(255, 255, 255, 0.15);
  }
}

/* ===== 空间管理：加粗圆角彩条 + 入场展开 + 点选反馈 + 跟随鼠标的悬浮详情 =====
   .no-animations（设置页动画总开关）已在全局把时长压到 0.001ms，这里再兜一层系统偏好。 */
.disk-bar {
  border-radius: 999px;
  animation: diskBarReveal 0.62s cubic-bezier(0.22, 0.8, 0.24, 1) both;
}
@keyframes diskBarReveal {
  from { clip-path: inset(0 100% 0 0); }
  to   { clip-path: inset(0 0 0 0); }
}
/* 圆角只由 .disk-bar 的 overflow-hidden 裁一次：分段保持方角，
   紧贴的交界处才是直线；若给每段也加圆角，相接处会削出透镜状空隙。 */
.disk-seg {
  border-radius: 0;
  cursor: pointer;
  transition: opacity 0.22s ease, filter 0.22s ease, flex-basis 0.48s cubic-bezier(0.4, 0, 0.2, 1);
}
.disk-seg:hover { filter: brightness(1.12); }
.disk-seg-dim { opacity: 0.38; }
.disk-seg-active {
  filter: brightness(1.08);
  box-shadow: inset 0 0 0 2px rgba(255, 255, 255, 0.9), inset 0 0 0 3px rgba(0, 0, 0, 0.18);
}
/* 悬浮只做淡入；位置由 left/top 直接跟鼠标，不加过渡免得拖影 */
.disk-tip {
  animation: diskTipIn 0.14s ease-out both;
}
@keyframes diskTipIn {
  from { opacity: 0; transform: translateY(4px); }
  to   { opacity: 1; transform: translateY(0); }
}
@media (prefers-reduced-motion: reduce) {
  .disk-bar, .disk-tip { animation: none; }
  .disk-seg { transition: none; }
}
</style>
