<template>
  <div>
    <div class="w-full bg-surface shadow-md rounded-xl mb-6 px-5 py-3 border border-border min-h-[4.5rem] flex items-center justify-between">
      <h1 class="text-2xl font-bold text-text flex items-center gap-2">
        <IconGlyph name="duty" /> 卫生值日
      </h1>
      <AppSelect v-model="dutyMode" aria-label="值日模式" :options="dutyModes" class="w-32" @change="onDutyModeChange" />
    </div>

    <Tabs :tabs="tabItems" v-model="activeTab">
      <template #default="{ activeTab }">
        <div v-if="activeTab === 'manage'">
          <section class="mb-4">
            <!-- 子标题 + 视图切换：当前值日 / 值日模板 -->
            <div class="mb-4 flex items-center gap-3">
              <h2 class="text-xl font-semibold text-text flex items-center gap-2 min-h-7"><IconGlyph name="clipboard" :size="20" /> 值日表</h2>
              <ViewSwitch v-model="dutyView" :options="dutyViewOptions" />
            </div>

            <!-- 工具栏：随切换段变化。「设置」是天数/劳动项目的全局设置，两段都保留；
                 智能排表/导入 两段均可用，顺序与当前值日一致 -->
            <div class="mb-4 flex flex-wrap items-center gap-3 opbar">
              <button @click="settingsVisible = true" @mouseenter="prefetch(loadSettingsDialog)" class="bg-primary text-text-inverse px-4 py-2 rounded flex items-center gap-1.5"><IconGlyph name="settings" :size="14" tint="current" /> 设置</button>
              <button @click="openArrange(dutyView)" @mouseenter="prefetch(loadArrangementDialog)" class="bg-primary text-text-inverse px-4 py-2 rounded flex items-center gap-1.5"><IconGlyph name="brain" :size="14" tint="current" /> 智能排表</button>
              <button @click="dutyView === 'active' ? refreshActive() : refreshMaster()" class="bg-text-muted text-text-inverse px-4 py-2 rounded flex items-center gap-1.5 btn-refresh"><IconGlyph name="refresh" :size="14" tint="current" /> 刷新</button>
              <button @click="openImport(dutyView)" class="bg-primary text-text-inverse px-4 py-2 rounded flex items-center gap-1.5"><IconGlyph name="download" :size="14" tint="current" /> {{ dutyView === 'active' ? '从模板导入' : '从实行导入' }}</button>
              <button @click="openExcelImport(dutyView)" @mouseenter="prefetch(loadImportExcel)" class="bg-warning text-text-inverse px-4 py-2 rounded flex items-center gap-1.5"><IconGlyph name="download" :size="14" tint="current" /> 从表格批量导入</button>
              <button @click="dutyView === 'active' ? openActiveExport() : openMasterExport()" class="bg-warning text-text-inverse px-4 py-2 rounded flex items-center gap-1.5"><IconGlyph name="download" :size="14" tint="current" /> 导出值日表</button>
            </div>

            <!-- 当前值日：表头先行渲染（settingsDays 有默认值），行数据 activeLoaded 后再填，
                 未就绪时不给行，避免空格子被误编辑后覆盖真实值日名单 -->
            <template v-if="dutyView === 'active'">
              <!-- 劳动项目一个都没配置时，buildGridRows 直接返回 [] —— GridView 连行都生成不出来，
                   留在这里就是一片空白网格。这是唯一会「什么都没有」的场景（判定必须带 settingsLoaded，
                   否则设置请求失败也会被误认成「没配项目」），所以换成引导页把人引到设置去。 -->
              <EmptySnapshot
                v-if="settingsLoaded && settingsMissing"
                icon="duty"
                :text="settingsEmptyText"
                min-height="200px"
                action-text="去设置"
                action-icon="settings"
                secondary-action-text="从表格批量导入"
                secondary-action-icon="download"
                @action="settingsVisible = true"
                @secondary-action="openExcelImport('active')"
                @mouseenter="prefetch(loadSettingsDialog)"
              />
              <GridView
                v-else
                :anchor-prefix="'duty:' + dutyMode"
                :col-headers="settingsDays"
                :col-dates="dutyColDates"
                :today-col="todayName"
                :rows="activeLoaded ? dutyActiveRows : []"
                :hide-meta-columns="true"
                :show-row-number="true"
                :disable-row-drag="true"
                row-header-label="劳动项目"
                :enable-candidate="true"
                :candidate-items="allStudents"
                :candidate-exclude-ids="[]"
                candidate-label-field="姓名"
                candidate-id-field="id"
                candidate-placeholder="输入姓名"
                :min-table-height="200"
                :empty-ready="activeLoaded"
                :load-error="activeError"
                error-text="值日表加载失败"
                @update:cells="onActiveCellsUpdate"
                @swap-rows="swapItems"
                @swap-columns="swapDays"
                @retry="loadActive"
              />
              <ExportExcel v-if="activeExportMounted" :is-visible="activeExportVisible" :rows="activeExportRows" :fields="exportFields" defaultFilename="当前值日表" @update:is-visible="activeExportVisible = $event" />
            </template>

            <!-- 值日模板：同当前值日，表头先行、行后填 -->
            <template v-else>
              <!-- 同当前值日：项目没配置 → 没有行，给引导页（模板与当前值日共用同一份全局项目设置） -->
              <EmptySnapshot
                v-if="settingsLoaded && settingsMissing"
                icon="duty"
                :text="settingsEmptyText"
                min-height="200px"
                action-text="去设置"
                action-icon="settings"
                secondary-action-text="从表格批量导入"
                secondary-action-icon="download"
                @action="settingsVisible = true"
                @secondary-action="openExcelImport('master')"
                @mouseenter="prefetch(loadSettingsDialog)"
              />
              <GridView
                v-else
                :anchor-prefix="'dutyt:' + dutyMode"
                :col-headers="settingsDays"
                :col-dates="dutyColDates"
                :today-col="todayName"
                :rows="masterLoaded ? dutyMasterRows : []"
                :hide-meta-columns="true"
                :show-row-number="true"
                :disable-row-drag="true"
                row-header-label="劳动项目"
                :enable-candidate="true"
                :candidate-items="allStudents"
                :candidate-exclude-ids="[]"
                candidate-label-field="姓名"
                candidate-id-field="id"
                candidate-placeholder="输入姓名"
                :min-table-height="200"
                :empty-ready="masterLoaded"
                :load-error="masterError"
                error-text="值日模板加载失败"
                @update:cells="onMasterCellsUpdate"
                @swap-rows="swapItems"
                @swap-columns="swapDays"
                @retry="loadMaster"
              />
              <ExportExcel v-if="masterExportMounted" :is-visible="masterExportVisible" :rows="masterExportRows" :fields="exportFields" defaultFilename="值日模板" @update:is-visible="masterExportVisible = $event" />
            </template>

            <!-- 从表格导入（按「劳动项目 + 星期列」匹配当前显示的值日矩阵） -->
            <ImportExcel
              v-if="importMounted"
              :visible="importVisible"
              :existingFields="importFields"
              :requiredFields="[['项目', '劳动项目', '值日项目', '项目名称', '劳动项目名称']]"
              :templateName="importTarget === 'master' ? '值日模板标准导入表' : '当前值日表标准导入表'"
              previewMode="grid"
              @import-data="onImportData"
              @cancel="importVisible = false"
            />
          </section>

          <!-- 值日项目权重表：一维按项目（单列“权重”）/ 二维按项目×星期，格内填数字权重，热力图展示 -->
          <section class="mb-4">
            <div class="mb-4 flex items-center gap-3">
              <h2 class="text-xl font-semibold text-text flex items-center gap-2 min-h-7"><IconGlyph name="chart" :size="20" /> 值日项目权重表</h2>
            </div>
            <div class="mb-4 flex flex-wrap items-center gap-3 opbar">
              <button @click="openWeightAlgo" @mouseenter="prefetch(loadWeightAlgoDialog)" class="bg-primary text-text-inverse px-4 py-2 rounded flex items-center gap-1.5"><IconGlyph name="settings" :size="14" tint="current" /> 设置</button>
              <button @click="refreshWeight()" class="bg-text-muted text-text-inverse px-4 py-2 rounded flex items-center gap-1.5 btn-refresh"><IconGlyph name="refresh" :size="14" tint="current" /> 刷新</button>
              <button @click="openWeightExport()" class="bg-warning text-text-inverse px-4 py-2 rounded flex items-center gap-1.5"><IconGlyph name="download" :size="14" tint="current" /> 导出 Excel</button>
            </div>
            <!-- 权重表：同上，表头先行、行后填 -->
            <!-- 项目没配置 → 权重矩阵也是空的（weightDisplayRows 完全由 settingsItems 按 count 铺出来），
                 一张没有行也没有列的空网格没有任何可填内容，所以和上面两张表一样换成引导页。
                 判定同样要带 settingsLoaded：设置请求失败时 items 会停在初始 []，否则会误报「没配项目」。 -->
            <EmptySnapshot
              v-if="settingsLoaded && settingsMissing"
              icon="duty"
              :text="settingsEmptyText"
              min-height="200px"
              action-text="去设置"
              action-icon="settings"
              @action="settingsVisible = true"
              @mouseenter="prefetch(loadSettingsDialog)"
            />
            <GridView
              v-else
              :anchor-prefix="'dutyw:' + dutyMode"
              :col-headers="weightColHeaders"
              :rows="weightLoaded ? weightDisplayRows : []"
              :hide-meta-columns="true"
              :show-row-number="true"
              :disable-row-drag="true"
              row-header-label="劳动项目"
              :enable-candidate="false"
              :min-table-height="200"
              :empty-ready="weightLoaded"
              :load-error="weightError"
              error-text="权重表加载失败"
              @update:cells="onWeightCellsUpdate"
              @swap-rows="onWeightSwapRows"
              @swap-columns="onWeightSwapColumns"
              @retry="loadWeight"
            />
            <ExportExcel v-if="weightExportMounted" :is-visible="weightExportVisible" :rows="weightExportRows" :fields="weightExportFields" defaultFilename="值日项目权重表" @update:is-visible="weightExportVisible = $event" />
          </section>
        </div>

        <div v-else-if="activeTab === 'history'" class="relative">
          <!-- 值日指数（公平账本）：每人一根长条，按所做值日项目的权重逐天累加，截至所选周 -->
          <div v-if="historySnapshot" class="mb-8">
            <div class="flex flex-wrap items-center justify-between gap-3 mb-3">
              <h2 class="text-xl font-semibold text-text flex items-center gap-2 min-h-7"><IconGlyph name="chart" :size="20" /> 值日指数</h2>
              <span class="text-xs text-text-muted">按每人所做值日项目的权重逐天累加 · 截至 {{ historySnapDate || '—' }}</span>
            </div>
            <div class="mb-4 flex flex-wrap items-center gap-3 opbar">
              <button @click="openIndexSettings()" @mouseenter="prefetch(loadDutyIndexSettingsDialog)" class="bg-primary text-text-inverse px-4 py-2 rounded flex items-center gap-1.5"><IconGlyph name="settings" :size="14" tint="current" /> 设置</button>
              <button @click="refreshDutyIndex()" class="bg-text-muted text-text-inverse px-4 py-2 rounded flex items-center gap-1.5 btn-refresh"><IconGlyph name="refresh" :size="14" tint="current" /> 刷新</button>
              <button @click="openIndexExport()" class="bg-warning text-text-inverse px-4 py-2 rounded flex items-center gap-1.5"><IconGlyph name="download" :size="14" tint="current" /> 导出 Excel</button>
            </div>
            <div class="bg-surface rounded-lg border border-border p-6">
              <StatBarList :rows="dutyIndexRows" name-key="label" :row-key="(row) => row.key" :bar-width="dutyIndexBarWidth" :value-text="(row) => row.value.toFixed(2)" empty-text="暂无值日指数数据" />
            </div>
            <ExportExcel v-if="indexExportMounted" :is-visible="indexExportVisible" :rows="indexExportRows" :fields="indexExportFields" defaultFilename="值日指数" @update:is-visible="indexExportVisible = $event" />
            <DutyIndexSettingsDialog
              v-if="indexSettingsMounted"
              :visible="indexSettingsVisible"
              :exclude-backfill="excludeBackfill"
              @update:exclude-backfill="excludeBackfill = $event"
              @close="indexSettingsVisible = false"
            />
          </div>

          <!-- 值日记录：标题 + 菜单栏（设置 / 刷新 / 导出 Excel / 补录记录） -->
          <h2 class="text-xl font-semibold text-text flex items-center gap-2 min-h-7 mb-3"><IconGlyph name="calendar" :size="20" /> 值日记录</h2>
          <div class="mb-4 flex flex-wrap items-center gap-3 opbar">
            <button @click="openHistorySettings()" @mouseenter="prefetch(loadDutyRecordSettingsDialog)" class="bg-primary text-text-inverse px-4 py-2 rounded flex items-center gap-1.5"><IconGlyph name="settings" :size="14" tint="current" /> 设置</button>
            <button @click="refreshHistory()" class="bg-text-muted text-text-inverse px-4 py-2 rounded flex items-center gap-1.5 btn-refresh"><IconGlyph name="refresh" :size="14" tint="current" /> 刷新</button>
            <button @click="openHistoryExport()" class="bg-warning text-text-inverse px-4 py-2 rounded flex items-center gap-1.5"><IconGlyph name="download" :size="14" tint="current" /> 导出 Excel</button>
            <button @click="openBackfill()" @mouseenter="prefetch(loadDutyBackfillDialog)" class="bg-primary text-text-inverse px-4 py-2 rounded flex items-center gap-1.5"><IconGlyph name="clock" :size="14" tint="current" /> 补录记录</button>
          </div>

          <!-- 表格过渡容器：用 grid 把新旧表叠放同一格 → 容器高度取两者较大值，
               切换时下方操作栏不会因高度塌陷而跳动；横向 clip 掉平移溢出，避免横向滚动条 -->
          <div class="history-swap">
            <Transition :name="slideDir">
              <div :key="historyCurrentWeek" class="history-content">
                <!-- 表头先行：加载中也渲染 GridView（列头未到位时兜底 settingsDays），
                     仅在「加载完且无快照」时才换 EmptySnapshot -->
                <EmptySnapshot v-if="!historyLoading && !historySnapshot" />
                <GridView
                  v-else
                  :col-headers="historyDays.length ? historyDays : settingsDays"
                  :col-dates="historyColDates"
                  :rows="historySnapshot ? historyRows : []"
                  :hide-meta-columns="true"
                  :show-row-number="true"
                  row-header-label="劳动项目"
                  :min-table-height="200"
                />
              </div>
            </Transition>
          </div>
          <ExportExcel v-if="historyExportMounted" :is-visible="historyExportVisible" :rows="historyExportRows" :fields="historyExportFields" defaultFilename="值日记录" @update:is-visible="historyExportVisible = $event" />
          <!-- 快照菜单栏：周切换 + 下拉框 + 保存/删除按钮，同处一条毛玻璃栏 -->
          <WeekSwitcher
            v-model:currentWeek="historyCurrentWeek"
            :weeks="historyWeeks"
            @update:currentWeek="onWeekChange"
            @direction="onSwitchWeek"
          >
            <template #actions>
              <button
                @click="captureHistorySnapshot"
                class="bg-primary text-text-inverse px-3 py-1.5 rounded whitespace-nowrap cursor-pointer inline-flex items-center gap-1"
              ><IconGlyph name="camera" :size="14" tint="current" /> 补存已过日期</button>
              <button
                @click="requestDeleteHistorySnapshot"
                :disabled="!canDeleteHistorySnapshot"
                class="bg-danger text-text-inverse px-3 py-1.5 rounded whitespace-nowrap cursor-pointer inline-flex items-center gap-1 disabled:opacity-40 disabled:cursor-not-allowed"
              ><IconGlyph name="trash" :size="14" tint="current" /> 删除本周快照</button>
            </template>
          </WeekSwitcher>
        </div>
      </template>
    </Tabs>

    <!-- 删除历史快照确认弹窗 -->
    <ConfirmDialog
      v-if="deleteSnapshotMounted"
      :visible="deleteSnapshotVisible"
      title="删除历史快照"
      :message="deleteSnapshotMessage"
      type="confirm"
      :showCancel="true"
      confirmText="删除"
      @confirm="confirmDeleteHistorySnapshot"
      @cancel="deleteSnapshotVisible = false"
    />

    <!-- 导入确认弹窗（从模板导入 / 从实行导入，内置样式） -->
    <ConfirmDialog
      v-if="importConfirmMounted"
      :visible="importConfirmVisible"
      :title="importConfirmTitle"
      :message="importConfirmMessage"
      type="confirm"
      :showCancel="true"
      confirmText="确定导入"
      @confirm="confirmImport"
      @cancel="importConfirmVisible = false"
    />

    <!-- 值日设置弹窗 -->
    <DutySettingsDialog
      v-if="settingsMounted"
      :visible="settingsVisible"
      :days="settingsDays"
      :items="settingsItems"
      :student-count="allStudents.length"
      :weekday-weighted="isWeekdayWeighted"
      :mode="dutyMode"
      :config="settingsConfig"
      @update:weekday-weighted="onWeekdayWeightedChange"
      @save="saveSettings"
      @cancel="settingsVisible = false"
    />

    <!-- 值日智能排表弹窗 -->
    <DutyArrangementDialog
      v-if="arrangeMounted"
      :visible="arrangeVisible"
      :days="settingsDays"
      :items="settingsItems"
      :students="allStudents"
      :weights="dutyWeights"
      :ledger="dutyLedger"
      :ledger-by-name="dutyLedgerByName"
      :big-cleanup="dutyMode === 'big'"
      :draft="arrangeDraft"
      :base-cells="arrangeTarget === 'master' ? masterCells : activeCells"
      :seat="arrangeSeat"
      @cancel="arrangeVisible = false"
      @confirm="onArrangeConfirm"
      @save-draft="onSaveArrangeDraft"
      @clear-draft="onClearArrangeDraft"
      @open-settings="onOpenSettingsFromArrange"
    />

    <!-- 值日项目权重算法弹窗 -->
    <DutyWeightAlgorithmDialog
      v-if="weightAlgoMounted"
      :visible="weightAlgoVisible"
      :days="settingsDays"
      :items="settingsItems"
      :dimension="weightDimension"
      @update:dimension="onWeightAlgoDimensionChange"
      @cancel="weightAlgoVisible = false"
      @apply="onApplyWeightAlgorithm"
    />
    <!-- 管理周值日记录弹窗：选择学期 + 周列表 + 删除 -->
    <DutyRecordSettingsDialog
      v-if="historySettingsMounted"
      :visible="historySettingsVisible"
      :mode="dutyMode"
      @close="historySettingsVisible = false"
      @changed="fetchHistoryWeeks"
    />

    <!-- 补录记录弹窗：周切换 + 增加周记录（周数与日期双向联动） -->
    <DutyBackfillDialog
      v-if="historyBackfillMounted"
      :visible="historyBackfillVisible"
      :mode="dutyMode"
      @close="historyBackfillVisible = false"
      @changed="onBackfillChanged"
    />
  </div>
</template>

<script setup vapor>
import { prefetch } from '../utils/dialogPrefetch.js'
import { isAddActionForRoute } from '../utils/addActionRoute.js'
import { ref, computed, watch, onMounted, onActivated, defineAsyncComponent } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { dutySettingsIntent, takeDutySettingsIntent } from '../utils/todoNavigation.js'
import axios from 'axios'
import { shiftDateStr, localDateStr } from '../utils/dateTime.js'
import { shouldReloadHistory } from '../utils/historyLoadGuard.js'
import { buildWeekDateMap } from '../utils/weekDates.js'
import { useWeekDates } from '../composables/useWeekDates.js'
import { getSemesterStart } from '../utils/semesterStart.js'
import { accumulateDutyIndex } from '../utils/dutyIndex.js'
import { unionCutoff } from '../utils/seatDailyAggregate.js'
import { createSerialSaver } from '../utils/serialSaver.js'
import { createLatest } from '../utils/latestOnly.js'
import Tabs from '../components/base/Tabs.vue'
import ViewSwitch from '../components/base/ViewSwitch.vue'
import EmptySnapshot from '../components/base/EmptySnapshot.vue'
import GridView from '../components/tables/GridView/GridView.vue'
import WeekSwitcher from '../components/base/WeekSwitcher.vue'
import AppSelect from '../components/base/AppSelect.vue'
import StatBarList from '../components/base/StatBarList.vue'
import { useNotification } from '../composables/useNotification.js'
import { useUndoShortcut, recordGridSnapshotUndo, recordDutyCellUndo, newUndoBatchId, flushUndoStatus } from '../composables/useUndo.js'
import { syncStudentNamesFromRows, syncStudentNames } from '../composables/useSyncStudentNames.js'
import { createRowReuseCache } from '../utils/rowReuse.js'
import { applyRouteRowFocus, createRowFocusHost } from '../composables/useRowFocus.js'
import { weightHeatRgb, weightHeatFg } from '../utils/heatColor.js'
import { resolveWeightGroups } from '../utils/dutyWeightGroups.js'
// 大扫除的列名由「任务分组 + 数量」派生（规则与后端 dutyConfig.bigColumnNames 一致）
import { bigColumnNames } from '../utils/dutyColumns.js'
import { resolveHeader, matchCandidate } from '../utils/importSheet.js'

// 弹窗类组件懒加载：打开时才加载对应 chunk。loader 抽出为命名函数，
// 可用 @mouseenter="prefetch(loadXxx)" 在悬停按钮时预取，点击时即时弹出。
const loadSettingsDialog = () => import('../components/dialogs/DutySettingsDialog.vue')
const DutySettingsDialog = defineAsyncComponent(loadSettingsDialog)
const loadArrangementDialog = () => import('../components/dialogs/DutyArrangementDialog/DutyArrangementDialog.vue')
const DutyArrangementDialog = defineAsyncComponent(loadArrangementDialog)
const loadWeightAlgoDialog = () => import('../components/dialogs/DutyWeightAlgorithmDialog.vue')
const DutyWeightAlgorithmDialog = defineAsyncComponent(loadWeightAlgoDialog)
const ExportExcel = defineAsyncComponent(() => import('../components/import-export/ExportExcel/ExportExcel.vue'))
const loadImportExcel = () => import('../components/import-export/ImportExcel.vue')
const ImportExcel = defineAsyncComponent(loadImportExcel)
const ConfirmDialog = defineAsyncComponent(() => import('../components/base/ConfirmDialog.vue'))
const loadDutyRecordSettingsDialog = () => import('../components/dialogs/DutyRecordSettingsDialog.vue')
const DutyRecordSettingsDialog = defineAsyncComponent(loadDutyRecordSettingsDialog)
const loadDutyBackfillDialog = () => import('../components/dialogs/DutyBackfillDialog.vue')
const DutyBackfillDialog = defineAsyncComponent(loadDutyBackfillDialog)
const loadDutyIndexSettingsDialog = () => import('../components/dialogs/DutyIndexSettingsDialog.vue')
const DutyIndexSettingsDialog = defineAsyncComponent(loadDutyIndexSettingsDialog)

const API_BASE = '/api'
const route = useRoute()
const router = useRouter()
// 行定位宿主：显式传路由对象（身份稳定供 useRowFocus 记签名；不再经实例代理）
const rowFocusHost = createRowFocusHost(route, router)
const { success: notifySuccess, error: notifyError } = useNotification()

const activeTab = ref('manage')
const settingsVisible = ref(false)
const arrangeVisible = ref(false)
// 智能排表目标：'active' 当前值日 / 'master' 值日模板
const arrangeTarget = ref('active')
const arrangeDraft = ref({ exists: false })
// 智能排表用的座位表快照：用于从座位几何抽取同桌/六位/一列等学生分组
const arrangeSeat = ref({ rows: 0, cols: 0, mode: 'single', seats: [] })
// 排表弹窗里提示人数不足 → 关掉排表并打开值日设置
function onOpenSettingsFromArrange() {
  arrangeVisible.value = false
  settingsVisible.value = true
}
async function openArrange(target) {
  arrangeTarget.value = target
  // 账本（公平算法需要）、草稿、座位表分组数据一起准备
  const seatTask = axios.get(`${API_BASE}/seats`)
    .then(res => { arrangeSeat.value = res.data || { rows: 0, cols: 0, mode: 'single', seats: [] } })
    .catch(() => { arrangeSeat.value = { rows: 0, cols: 0, mode: 'single', seats: [] } })
  await Promise.all([loadDutyLedger(), loadArrangeDraft(), seatTask])
  arrangeVisible.value = true
}
async function loadArrangeDraft() {
  try {
    const res = await axios.get(`${API_BASE}/duty/draft?mode=${dutyMode.value}`)
    arrangeDraft.value = res.data || { exists: false }
  } catch (e) { arrangeDraft.value = { exists: false }; console.error(e) }
}
function onSaveArrangeDraft({ cells, conditions }) {
  axios.put(`${API_BASE}/duty/draft`, { cells, conditions, mode: dutyMode.value })
    .then(res => {
      arrangeDraft.value = { exists: true, cells, conditions, savedAt: res.data.savedAt }
      notifySuccess('草稿已保存')
    })
    .catch(e => { notifyError('保存草稿失败'); console.error(e) })
}
function onClearArrangeDraft() {
  axios.delete(`${API_BASE}/duty/draft`)
    .then(() => {
      arrangeDraft.value = { exists: false }
      notifySuccess('草稿已清除')
    })
    .catch(e => { notifyError('清除草稿失败'); console.error(e) })
}

// 导出弹窗可见状态（受控模式配合 v-if 实现懒加载）
const activeExportVisible = ref(false)
const masterExportVisible = ref(false)

// 懒加载弹窗保活：首次打开后保持挂载，关闭只降 visible，保留退出动画
const settingsMounted = ref(false)
const activeExportMounted = ref(false)
const masterExportMounted = ref(false)
const arrangeMounted = ref(false)
watch(() => settingsVisible.value, v => { if (v) settingsMounted.value = true })
watch(() => activeExportVisible.value, v => { if (v) activeExportMounted.value = true })
watch(() => masterExportVisible.value, v => { if (v) masterExportMounted.value = true })
watch(() => arrangeVisible.value, v => { if (v) arrangeMounted.value = true })
const deleteSnapshotVisible = ref(false)
const deleteSnapshotMounted = ref(false)
watch(() => deleteSnapshotVisible.value, v => { if (v) deleteSnapshotMounted.value = true })
const tabItems = [
  { label: '值日管理', value: 'manage' },
  { label: '历史记录', value: 'history' }
]

// 值日管理内部的视图切换：当前值日 / 值日模板
const dutyView = ref('active')
const dutyViewOptions = [
  { value: 'active', label: '当前值日' },
  { value: 'master', label: '值日模板' }
]

// ==================== 全局设置（时间 + 劳动项目） ====================
const settingsDays = ref(['周一', '周二', '周三', '周四', '周五'])
// ---- 列头的日期副行（星期名下面标出这一周的具体日期）----
// 当前值日 / 值日模板：按「今天所在的自然周」（值日表是循环排的，问「这一栏是几号」
//   只能对自然周，对不上学期周次）。
// 值日项目权重表不加 —— 它是「项目 × 权重」的对照表，不是某一周的日程。
const { monday, todayName } = useWeekDates()
const dutyColDates = computed(() => buildWeekDateMap(monday.value, settingsDays.value))
const settingsItems = ref([])
// 大扫除的模式配置（周期 / 星期几 / 所用的分组维度 id）。日常值日没有这个配置。
const settingsConfig = ref({})
// 设置是否「确实读到了」。只有为真时才允许把「项目为空」判成「没配置」并显示引导页 ——
// 首次进入若 settings 请求失败，settingsItems 会停留在初始的 []，不设这道闸就会误报「没配项目」。
const settingsLoaded = ref(false)

// 设置已读回来，但「列名」或「劳动项目」为空：值日表没有可排的格子，统一出引导页。
// 列名为空必须当异常态处理 —— 后端只认设置里的列，界面若自己造出周一~周五，
// 每次保存都会被拒（见上面 fetchSettings 的说明）。
const settingsMissing = computed(() => !settingsItems.value.length || !settingsDays.value.length)
const settingsEmptyText = computed(() => (settingsDays.value.length ? '还没有值日设置' : '设置里还没有值日列'))

// 学生名单（用于网格候选选择姓名）
const allStudents = ref([])

// id → {姓名, 学号}。值日格存的是学生 id（新数据）时，靠它把 id 换成人名显示；
// 指数列表还要用学号把两个同名学生区分开（否则两行一模一样的名字，看不出谁是谁）。
// 直接按 id 建 Map 而不是每次 find：值日表可能有几十行 × 五列，遍历名册会变 O(n²)。
const studentInfoById = computed(() => {
  const m = new Map()
  for (const s of allStudents.value || []) {
    if (s && s.id != null) {
      m.set(Number(s.id), {
        姓名: String(s.姓名 == null ? '' : s.姓名),
        学号: String(s.学号 == null ? '' : s.学号),
      })
    }
  }
  return m
})
const studentNameById = computed(() => {
  const m = new Map()
  for (const [id, s] of studentInfoById.value) m.set(id, s.姓名)
  return m
})

// 姓名 → 学生 id，**只放唯一命中的名字**。
// 指数要按身份归集，而历史快照里的格子存的是姓名字符串（老数据）；要把它们折算成 id，
// 就得知道「这个名字对应哪一个人」。同名两人时无法判断，宁可不放（→ 归到 unresolved），
// 也不能随便挑一个 —— 挑错等于把 A 的值日记到 B 头上，数字还看着很正常。
const studentIdByName = computed(() => {
  const m = new Map()
  const dup = new Set()
  for (const [id, s] of studentInfoById.value) {
    const n = s.姓名.trim()
    if (!n) continue
    if (m.has(n)) dup.add(n)
    else m.set(n, id)
  }
  for (const n of dup) m.delete(n)
  return m
})

// 名册里每个姓名出现几次（指数榜判断「要不要补学号区分」用）
const rosterNameCount = computed(() => {
  const m = new Map()
  for (const s of studentInfoById.value.values()) {
    const n = s.姓名.trim()
    if (n) m.set(n, (m.get(n) || 0) + 1)
  }
  return m
})

// 把格子里的值统一成「显示用姓名」：id 查名册，字符串原样。
// 查不到姓名（学生已删/名册还没加载）时就显示 id 本身 —— 宁可界面上出现一个数字，
// 也不要静默变成空格：空格看起来像「这里本来没人」，用户会重新填一遍，把真实引用覆盖掉。
function cellDisplayName(v) {
  if (typeof v === 'number') return studentNameById.value.get(v) ?? String(v)
  return String(v == null ? '' : v)
}

// 格子值 → 学生 id（指数按身份归集用）：数字直接用，姓名按唯一命中折算，认不出返回 null。
function cellStudentId(v) {
  if (typeof v === 'number') return v
  const s = String(v == null ? '' : v).trim()
  if (!s) return null
  return studentIdByName.value.get(s) ?? null
}

// 库里的一个格子 → GridView 的单元格对象。
// 三种形态都要认：空、学生 id（新写入）、姓名字符串（老数据与名册外的人）。
function dutyCell(v) {
  if (v === undefined || v === null || v === '') return { course: '' }
  if (typeof v === 'number') return { course: cellDisplayName(v), _studentId: v }
  if (typeof v === 'object') {
    // 历史对象格（{student_id,name} / {id,姓名}）：有 id 就带上，没有就只显示名字
    const id = Number(v.student_id ?? v.id)
    const nm = v.name ?? v['姓名']
    if (Number.isInteger(id) && id > 0) {
      return { course: nm != null ? String(nm) : cellDisplayName(id), _studentId: id }
    }
    return { course: String(nm == null ? '' : nm) }
  }
  return { course: String(v) }
}

// 构建网状表格的 rows：每个劳动项目按「人数」拆成多行（每行一个人），首列跨行合并居中显示项目名，单元格存单个姓名
function buildGridRows(cells, items, days, readonly = false) {
  const list = items && items.length ? items : settingsItems.value
  const dayList = days && days.length ? days : settingsDays.value
  if (!list.length) return []
  const rows = []
  list.forEach(it => {
    const n = Math.max(1, Number(it.count) || 1)
    for (let k = 0; k < n; k++) {
      rows.push({
        _lessonIdx: rows.length,
        _rowKey: `it_${it.name}_${k}`,
        label: it.name,
        _isReadonly: readonly,
        _rowHeaderRowSpan: k === 0 ? n : 0, // 首子行跨行合并，其余隐藏占位
        // 格子值可能是学生 id（新数据）或姓名（老数据）。
        // 显示一律用姓名，但 id 必须留在 _studentId 上 —— 保存时靠它写回 id，
        // 否则「加载时 id→姓名、保存时姓名→id」这一来一回又会按姓名猜一遍，
        // 同名两人当场退化成分不清。
        cells: dayList.map(day => dutyCell(cells[it.name]?.[day]?.[k]))
      })
    }
  })
  return rows
}

// 把 GridView 返回的多行子行表格，按「项目名」分组回写为 cells[项目][星期] = [多个人名]
function reconstructCells(newRows, dayList) {
  const days = dayList && dayList.length ? dayList : settingsDays.value
  const groups = {}
  newRows.forEach(row => {
    if (row.label && !row._isSeparator && !row._isPodium) {
      if (!groups[row.label]) groups[row.label] = []
      groups[row.label].push(row.cells)
    }
  })
  const cells = {}
  Object.keys(groups).forEach(label => {
    cells[label] = {}
    const arr = groups[label]
    days.forEach((day, i) => {
      cells[label][day] = arr.map(c => {
        const cell = c[i]
        if (!cell) return ''
        // 从候选里选中过学生 → 写 id（改名不用再动值日表、删学生能精确到人）；
        // 手输的姓名没有 _studentId，仍然写字符串，交给后端按姓名解析建档。
        if (cell._studentId != null) return Number(cell._studentId)
        return cell.course || ''
      })
    })
  })
  return cells
}

// 设置读取与 loadWeight 是并发发出的，两者都按 dutyMode 取数：快速切模式时先发的
// 响应后回来，会把新模式的列名/项目/权重覆盖成旧模式的（#25a）。各自一张「只认最后一次」守卫。
const settingsLoadGuard = createLatest()
async function fetchSettings() {
  const token = settingsLoadGuard.begin()
  try {
    const res = await axios.get(`${API_BASE}/duty/settings?mode=${dutyMode.value}`)
    if (!settingsLoadGuard.isCurrent(token)) return
    // 列名按模式不同：日常值日=星期几，大扫除=分组名+全部。
    // 大扫除的列名由后端返回（后端保证内置的「全部」列在末尾），这里原样采用。
    // 设置读回来就**如实采用**（含空数组）：空代表「没有值日列」，由页面出引导页。
    // 不能再兜底成周一~周五 —— 后端以设置为唯一真相，会把这些兜底列当非法列拒绝整表保存，
    // 用户看到的就是「怎么填都提示保存失败」（真实故障，见 backend.log 的
    // 「值日列「周一」不在设置的列名列表里」）。首屏未就绪时仍用初始默认值撑住表头。
    settingsDays.value = Array.isArray(res.data.days) ? res.data.days : []
    // 只接受数组：items 契约是 [{name,difficulty,count}]，形状异常时不覆盖现有设置（避免 {} 把 forEach 带崩）
    settingsItems.value = Array.isArray(res.data.items) ? res.data.items : []
    // 大扫除的模式配置（周期 / 星期几 / 分组维度）
    settingsConfig.value = (res.data.config && typeof res.data.config === 'object') ? res.data.config : {}
    settingsLoaded.value = true
  } catch (e) { console.error(e) }
}

// ==================== 模式：日常值日 / 大扫除（数据各自独立） ====================
const dutyModes = [
  { value: 'daily', label: '日常值日' },
  { value: 'big', label: '大扫除' },
]
const dutyMode = ref(localStorage.getItem('class-duty-mode') || 'daily')
function onDutyModeChange() {
  localStorage.setItem('class-duty-mode', dutyMode.value)
  reloadAll()
}
async function reloadAll() {
  // 加载期间行保持可见（骨架屏移除后 loaded 只在首次就绪前为假），数据到位后原地替换，
  // 避免下方表格出现"清空→内容"的闪动
  // 四项互不依赖，一并并发，省掉原先 fetchSettings 单独先跑的一个来回；
  // 权重空表的初始矩阵要读设置，把这份设置 promise 交给它自己等（见 loadWeight）
  const settingsReady = fetchSettings()
  await Promise.all([settingsReady, loadActive(), loadMaster(), loadWeight(settingsReady)])
}

// 跨页定位：标题栏全局搜索 / AI 改动明细点「值日」结果跳转 /duty?focus=duty:<mode>:<行>:<列>
// 前缀：duty=当前值日 / dutyt=值日模板 / dutyw=权重表；mode=日常值日(daily)/大扫除(big)。
// 目标模式与当前模式不符时先切模式并重载数据（本次返回空值交由 useRowFocus 重试），
// 再等对应表格数据就绪，最后滚动到该格子并闪动高亮。
function _applyRowFocus() {
  applyRouteRowFocus(rowFocusHost, {
    parse: (key) => {
      const m = /^(duty|dutyt|dutyw):(daily|big):\d+:\d+$/.exec(key)
      if (!m) return null
      activeTab.value = 'manage'
      if (dutyMode.value !== m[2]) {
        dutyMode.value = m[2]
        localStorage.setItem('class-duty-mode', dutyMode.value)
        // 置为未加载，避免用旧模式数据误判就绪；reloadAll 完成后各自置回 true
        activeLoaded.value = false
        masterLoaded.value = false
        weightLoaded.value = false
        reloadAll()
        return null
      }
      if (m[1] === 'duty') {
        dutyView.value = 'active'
        if (!activeLoaded.value) return null
      } else if (m[1] === 'dutyt') {
        dutyView.value = 'master'
        if (!masterLoaded.value) return null
      } else if (!weightLoaded.value) return null
      return key
    }
  })
}
watch(() => route.query.focus, _applyRowFocus)
onActivated(_applyRowFocus)
// 首页空态「去设置值日」：?action=add 直接打开值日设置弹窗，随后清 query 防重复触发（KeepAlive 缓存页）
watch(() => route.query.action, () => {
  if (!isAddActionForRoute(route, 'duty')) return
  router.replace({ path: route.path, query: { ...route.query, action: undefined } })
  settingsVisible.value = true
}, { immediate: true })

// 通知中心「值日不足 → 去处理」：直接弹值日设置改项目人数 / 天数。
// watch 覆盖已在值日页时的点击，onMounted 补住从别页跳进来时已递增的那一次。
function openDutySettingsFromTodo() {
  if (!takeDutySettingsIntent()) return
  settingsVisible.value = true
}
watch(dutySettingsIntent, openDutySettingsFromTodo)

// 学生名册是否已就绪。未就绪时同步值日人名会把已有学生误判为「新名字」逐个提交，
// 故同步前必须先补齐；并发调用共用同一个请求
let studentsLoaded = false
let studentsPrime = null
async function fetchAllStudents() {
  try {
    const res = await axios.get(`${API_BASE}/students`)
    // 同 SeatView：只接受数组或 {data:数组}，异常响应不覆盖现有名册（避免 {d:密文} 把界面带崩）
    const list = Array.isArray(res.data) ? res.data : (res.data && Array.isArray(res.data.data) ? res.data.data : null)
    if (!list) { console.error('[students] 响应形状异常', res.data); return }
    allStudents.value = list
    studentsLoaded = true
  } catch (e) { console.error(e) }
}
// 首次加载学生名册（并发调用共用同一请求）；返回后以 studentsLoaded 判断是否可用
function primeStudentsOnce() {
  if (studentsLoaded) return Promise.resolve()
  if (!studentsPrime) studentsPrime = fetchAllStudents().finally(() => { studentsPrime = null })
  return studentsPrime
}

// 值日 cells 是 {项目:{星期:[人名]}} 对象，扫描其中所有人名，同步给学生管理
async function syncCellsNames(cellsObj) {
  const names = []
  Object.values(cellsObj || {}).forEach(dayObj =>
    Object.values(dayObj || {}).forEach(list =>
      (list || []).forEach(n => n && names.push(String(n).trim()))
    )
  )
  const unique = [...new Set(names)]
  if (!unique.length) return
  if (!studentsLoaded) await primeStudentsOnce()
  if (!studentsLoaded) return // 名册读取失败：本轮不同步，避免把已有学生误判为新名字
  syncStudentNames(unique, {
    getKnown: () => allStudents.value,
    refresh: fetchAllStudents,
    notify: notifySuccess
  })
}

// ==================== 当前值日表 ====================
const activeCells = ref({})
// loaded 只表示「首次数据已就绪」（供行后填与跨页定位判断），刷新/重载不再回退成假，
// 避免加载期间行被清空闪一下；模式切换路径会显式置假（见 _applyRowFocus）
const activeLoaded = ref(false)
// 加载失败：驱动表格的「加载失败态」（告警 + 重试）。和 activeLoaded 分开 ——
// 后者在 finally 里一律置 true（成功失败都算「试过了」），没法区分「空数据」和「加载失败」。
const activeError = ref(false)
// 读取侧的「只认最后一次」守卫：快速切模式（实行/一般）时，先发的请求后回来
// 会把新模式的表覆盖成旧模式的内容 —— 界面上是「切了但没切」。
const activeLoadGuard = createLatest()
const loadActive = async () => {
  const token = activeLoadGuard.begin()
  try {
    const res = await axios.get(`${API_BASE}/duty?mode=${dutyMode.value}`)
    if (!activeLoadGuard.isCurrent(token)) return
    activeCells.value = res.data.cells || {}
    syncCellsNames(activeCells.value) // 加载后检测未收录姓名
    activeError.value = false
  } catch (e) {
    if (!activeLoadGuard.isCurrent(token)) return
    console.error(e)
    activeError.value = true
  } finally { activeLoaded.value = true }
}
// 行对象复用缓存：编辑一格时只重建真正变化的那一行，避免整表重画
const reuseActiveRows = createRowReuseCache()
const reuseMasterRows = createRowReuseCache()
const dutyActiveRows = computed(() => reuseActiveRows(buildGridRows(activeCells.value)))

// ==================== 值日模板 ====================
const masterCells = ref({})
const masterLoaded = ref(false)
const masterError = ref(false)
const masterLoadGuard = createLatest()
const loadMaster = async () => {
  const token = masterLoadGuard.begin()
  try {
    const res = await axios.get(`${API_BASE}/duty/template?mode=${dutyMode.value}`)
    if (!masterLoadGuard.isCurrent(token)) return
    masterCells.value = res.data.cells || {}
    syncCellsNames(masterCells.value) // 加载后检测未收录姓名
    masterError.value = false
  } catch (e) {
    if (!masterLoadGuard.isCurrent(token)) return
    console.error(e)
    masterError.value = true
  } finally { masterLoaded.value = true }
}
const dutyMasterRows = computed(() => reuseMasterRows(buildGridRows(masterCells.value)))

// ==================== 网格编辑回写 ====================
// 值日 cells 是 {项目:{星期:[人名]}} 对象，无法按行/列坐标拆格，因此用整块快照撤销：
// 逐个列出这次保存动过的格子：{ item, day, index, oldValue, newValue }。
// 记到「格」是刻意的 —— 一次改三格就落三条记录（同一批次），更改审查里才能单独撤其中一格。
// 快照记录只用于整块操作（智能排表 / 导入 / 权重），那些改动没有「一格」的语义。
function diffCellPatches(prev, next) {
  const out = []
  const items = new Set([...Object.keys(prev || {}), ...Object.keys(next || {})])
  for (const item of items) {
    const pd = (prev || {})[item] || {}
    const nd = (next || {})[item] || {}
    const days = new Set([...Object.keys(pd), ...Object.keys(nd)])
    for (const day of days) {
      const pa = pd[day] || []
      const na = nd[day] || []
      const len = Math.max(pa.length, na.length)
      for (let i = 0; i < len; i += 1) {
        const a = pa[i] == null ? '' : pa[i]
        const b = na[i] == null ? '' : na[i]
        if (String(a) !== String(b)) out.push({ item, day, index: i, oldValue: a, newValue: b })
      }
    }
  }
  return out
}
// 值日表格中出现的人名，若不在学生管理中，交给后端解析/建档（临时学生），复用共享工具
function syncNewNamesFromRows(newRows) {
  return syncStudentNamesFromRows(newRows, {
    getKnown: () => allStudents.value,
    refresh: fetchAllStudents,
    notify: notifySuccess
  })
}

// GridView 保存/编辑单元格后会 emit 新的多行子行表格，按「项目名」分组回写
function makeCellsUpdate(cellsRef, persist, table) {
  return async (newRows) => {
    // 先等解析/建档完成：候选人名要先进 allStudents，后续候选框和值日指数才认得到它
    await syncNewNamesFromRows(newRows)
    // 旧值会被整体替换为新对象，无需深拷贝即可作为撤销快照（登记时同步序列化，不受后续就地修改影响）
    const prev = cellsRef.value
    const next = reconstructCells(newRows, settingsDays.value)
    cellsRef.value = next
    // 逐格登记（同一批次）：一次改三格 = 三条记录 + 一个批次，
    // 既能整批退（Ctrl+Z / 退回到此），也能在更改审查里挑一格单独退。
    const patches = diffCellPatches(prev, next)
    if (patches.length) {
      const batch = newUndoBatchId()
      for (const p of patches) recordDutyCellUndo(table, p, batch, dutyMode.value)
      flushUndoStatus()
    }
    persist()
  }
}
const onActiveCellsUpdate = makeCellsUpdate(activeCells, persistActive, 'duty_layout')
const onMasterCellsUpdate = makeCellsUpdate(masterCells, persistMaster, 'duty_template')

// Ctrl+Z / Ctrl+Shift+Z / Ctrl+Y 撤销/重做值日（当前页，含当前+模板两张表）
useUndoShortcut('值日表', {
  domains: ['duty'],
  // 删周记录会广播 duty：当前表 + 历史周列表都要重拉，否则周下拉留着已删的周
  onDataChanged: () => Promise.all([loadActive(), loadMaster(), fetchHistoryWeeks()]),
  onAfterUndo: async (label) => { await loadActive(); await loadMaster(); notifySuccess(label ? `已撤销：${label}` : '已撤销') },
  onAfterRedo: async (label) => { await loadActive(); await loadMaster(); notifySuccess(label ? `已重做：${label}` : '已重做') }
})

// 保存器：连续编辑时保证「同一时刻只有一个 PUT 在途」，在途期间的改动合并成一轮、
// 用**最新状态**再存一次。不能只靠请求序号——保存是写操作，两个 PUT 都会落库，
// 先发后到就会把新数据覆盖成旧的（序号只能丢弃响应，拦不住写）。
// saveFn 用 request 时传入的快照，不在防抖后重读全局 —— 切模式期间 reloadAll 会改
// cells/mode，延迟读会把旧编辑写成新模式（#50）。无快照时（兼容旧调用）退回读全局。
const activeSaver = createSerialSaver((snap) => axios.put(`${API_BASE}/duty`,
  snap || { cells: activeCells.value, mode: dutyMode.value }))
const masterSaver = createSerialSaver((snap) => axios.put(`${API_BASE}/duty/template`,
  snap || { cells: masterCells.value, mode: dutyMode.value }))
const weightSaver = createSerialSaver((snap) => axios.put(`${API_BASE}/duty/weight`,
  snap || { weights: dutyWeights.value, mode: dutyMode.value }))

// 保存当前值日表。
// 失败时界面已就地改过、库里没改 —— 必须重新拉取把界面拉回真实状态，
// 否则用户以为保存成功，刷新后改动「凭空消失」（与 persistSettingsSafe 同一口径）。
// 已知取舍：撤销记录不会跟着撤掉（useUndo 没有删除入口），用户点撤销会发现「没变化」。
async function persistActive(action = '保存') {
  // 快照固定提交那一刻的 cells + mode：切模式期间 reloadAll 会改全局，不能延迟读
  const ok = await activeSaver.request({ cells: activeCells.value, mode: dutyMode.value })
  if (ok) return true
  console.error('[duty] 保存失败', activeSaver.error)
  notifyError(`${action}失败，改动未保存`)
  try { await loadActive() } catch (_) { /* best-effort: 回滚也失败时保持提示，不叠加错误 */ }
  return false
}

// 智能排表确认：按目标写回当前值日表或值日模板（当前模式）
async function onArrangeConfirm({ cells }) {
  if (!cells || !Object.keys(cells).length) { notifyError('请先点击「开始排表」生成结果'); return }
  const toMaster = arrangeTarget.value === 'master'
  const target = toMaster ? masterCells : activeCells
  const table = toMaster ? 'duty_template' : 'duty_layout'
  const before = JSON.parse(JSON.stringify(target.value))
  const next = JSON.parse(JSON.stringify(cells))
  target.value = next
  recordGridSnapshotUndo('值日表', table, before, next, '智能排表')
  // 先等保存结果再报成功：原来先弹「已应用」再静默失败，用户以为排表生效了
  const ok = toMaster ? await persistMaster('应用排表结果') : await persistActive('应用排表结果')
  arrangeVisible.value = false
  if (ok) notifySuccess('已应用智能排表')
}

// 保存值日模板（口径同 persistActive）
async function persistMaster(action = '保存') {
  const ok = await masterSaver.request({ cells: masterCells.value, mode: dutyMode.value })
  if (ok) return true
  console.error('[duty] 模板保存失败', masterSaver.error)
  notifyError(`${action}失败，改动未保存`)
  try { await loadMaster() } catch (_) { /* best-effort: 回滚也失败时保持提示，不叠加错误 */ }
  return false
}

// ==================== 行/列拖拽 & 删除（作用于设置） ====================
function persistSettings(extra) {
  // 单请求：后端 /duty/save 用一个事务依次写 duty_settings / duty_layout / duty_template，
  // 省去原先 3 个并发请求的往返与重复提交；active/master 仅在需要时附加。
  const payload = { items: settingsItems.value, mode: dutyMode.value }
  // 日常值日：传勾选的星期；大扫除：列名由后端按组数派生，不传 days
  if (dutyMode.value === 'daily') payload.days = settingsDays.value
  // 大扫除的模式配置（周期 / 星期几 / 两组数量）一并带上
  if (dutyMode.value === 'big') payload.config = settingsConfig.value
  if (extra && extra.active !== undefined) payload.active = activeCells.value
  if (extra && extra.master !== undefined) payload.master = masterCells.value
  return axios.put(`${API_BASE}/duty/save`, payload)
}

// 失败后把界面整体拉回库里的真实状态（设置 + 实行/模板 + 权重）。
// 设置类改动往往「就地改过界面」（改表头、删项目、pruneCells 删格子），
// 只提示不回滚的话，用户继续编辑就会把没保存成功的中间状态一起写进库里。
async function reloadAllFromServer() {
  const settingsReady = fetchSettings()
  await Promise.all([settingsReady, loadActive(), loadMaster(), loadWeight(settingsReady)])
}

// 拖拽排序后的即时保存：原来是 fire-and-forget，请求失败时界面已改、库里没改，
// 用户以为成功，刷新后改动「凭空消失」。这里统一 await + 失败提示 + 重新拉取回滚界面。
async function persistSettingsSafe(extra, action) {
  try {
    await persistSettings(extra)
  } catch (e) {
    notifyError(`${action}失败，改动未保存`)
    console.error(e)
    try { await reloadAllFromServer() } catch (_) { /* best-effort: 回滚也失败时保持提示，不再叠加错误 */ }
  }
}

function swapItems(oldIndex, newIndex) {
  if (oldIndex === newIndex) return
  const arr = [...settingsItems.value]
  if (!arr[oldIndex]) return
  // 移动语义（与拖动预览一致）：取出源项目插入目标位置，中间项目顺移
  const [moved] = arr.splice(oldIndex, 1)
  arr.splice(newIndex, 0, moved)
  settingsItems.value = arr
  persistSettingsSafe({}, '调整项目顺序')
}

// 把「按 keys 顺序排好的值」从 from 移到 to（移动语义），键（表头）保持不动。
// 值日的数据是按星期名做 key 的（cells[项目][星期]），所以只能挪值、不能改键。
function moveDataInKeyedCells(cells, keys, from, to) {
  const src = cells || {}
  const next = {}
  for (const item of Object.keys(src)) {
    const row = src[item] || {}
    const vals = keys.map(k => row[k])
    const [moved] = vals.splice(from, 1)
    vals.splice(to, 0, moved)
    const nr = {}
    keys.forEach((k, i) => { nr[k] = vals[i] })
    next[item] = nr
  }
  return next
}

function swapDays(oldIndex, newIndex) {
  if (oldIndex === newIndex) return
  const keys = settingsDays.value
  if (oldIndex < 0 || newIndex < 0 || oldIndex >= keys.length || newIndex >= keys.length) return
  // 表头固定：不重排 settingsDays，只把这两天的值日名单按「移动」重排
  activeCells.value = moveDataInKeyedCells(activeCells.value, keys, oldIndex, newIndex)
  masterCells.value = moveDataInKeyedCells(masterCells.value, keys, oldIndex, newIndex)
  persistSettingsSafe({ active: true, master: true }, '调整星期顺序')
}

// ==================== 保存设置 ====================
async function saveSettings({ days, items, config }) {
  settingsItems.value = items
  // 大扫除：列名由「任务分组 + 数量」派生（前端不传 days）—— 派生规则与后端 dutyConfig.bigColumnNames 一致
  if (config) {
    settingsConfig.value = { ...config }
    settingsDays.value = bigColumnNames(config.groupType, config.groupCount)
  } else {
    settingsDays.value = days
  }
  // 注意：下面这步会就地删掉「不在 items / days 里」的格子数据。
  // 因此保存失败时必须整体回滚，否则这些删除会留在界面里，用户继续编辑就把丢数据的状态存进库了。
  pruneCells(activeCells.value)
  pruneCells(masterCells.value)
  try {
    await persistSettings({ active: true, master: true })
    settingsVisible.value = false
    notifySuccess('设置已保存')
  } catch (e) {
    notifyError('保存失败，改动未保存')
    console.error(e)
    try { await reloadAllFromServer() } catch (_) { /* best-effort: 回滚也失败时保持提示，不叠加错误 */ }
  }
}

function pruneCells(cells) {
  const itemNameSet = new Set(settingsItems.value.map(it => it.name))
  for (const itemName of Object.keys(cells)) {
    if (!itemNameSet.has(itemName)) { delete cells[itemName]; continue }
    for (const day of Object.keys(cells[itemName])) {
      if (!settingsDays.value.includes(day)) delete cells[itemName][day]
    }
  }
}

// ==================== 刷新 / 从模板导入 ====================
async function refreshActive() { await loadActive(); notifySuccess('已刷新值日表') }
async function refreshMaster() { await loadMaster(); notifySuccess('已刷新值日表模板') }

// 导入确认弹窗（从模板导入 / 从实行导入 共用内置样式）
const importConfirmVisible = ref(false)
const importConfirmMounted = ref(false)
const importConfirmAction = ref('active')
watch(() => importConfirmVisible.value, v => { if (v) importConfirmMounted.value = true })
const importConfirmTitle = computed(() => (importConfirmAction.value === 'master' ? '从实行导入' : '从模板导入'))
const importConfirmMessage = computed(() => (importConfirmAction.value === 'master'
  ? '确定用当前值日表覆盖值日模板吗？覆盖后可用 Ctrl+Z 撤销。'
  : '确定用值日模板覆盖当前值日表吗？覆盖后可用 Ctrl+Z 撤销。'))
function openImport(target) {
  importConfirmAction.value = target
  importConfirmVisible.value = true
}
function confirmImport() {
  importConfirmVisible.value = false
  if (importConfirmAction.value === 'master') doApplyActiveToMaster()
  else doApplyMasterToActive()
}

async function doApplyMasterToActive() {
  try {
    const before = JSON.parse(JSON.stringify(activeCells.value))
    await axios.post(`${API_BASE}/duty/apply-master?mode=${dutyMode.value}`)
    await loadActive()
    recordGridSnapshotUndo('值日表', 'duty_layout', before, JSON.parse(JSON.stringify(activeCells.value)), '从模板导入')
    notifySuccess('已应用模板')
  } catch (e) { notifyError('应用失败'); console.error(e) }
}

// 反向：把当前值日表整块导入到值日模板（纯前端复制，无后端接口）
async function doApplyActiveToMaster() {
  try {
    const before = JSON.parse(JSON.stringify(masterCells.value))
    const next = JSON.parse(JSON.stringify(activeCells.value))
    masterCells.value = next
    const ok = await persistMaster('导入到模板')
    // persistMaster 内部已提示失败并把界面拉回真实状态：
    // 这里不能再报成功，也不该登记一条根本没生效的撤销
    if (!ok) return
    recordGridSnapshotUndo('值日表', 'duty_template', before, next, '从实行导入')
    notifySuccess('已从当前值日表导入')
  } catch (e) { notifyError('导入失败'); console.error(e) }
}

// ==================== 导出（列为劳动项目 + 各星期） ====================
// 列名直接用星期名：以前拼的 'd_周一' 是内部键，导出器拿 field.name 当表头，
// 于是 d_ 会原样出现在表头、字段勾选框和所有导出格式里。导入端 normalizeLoose /
// gridPreviewHeaders 仍保留剥 d_ 的逻辑，用来兼容历史导出的旧文件（旧表头照样能导回来）。
const exportFields = computed(() => [
  { name: '项目', label: '劳动项目' },
  ...settingsDays.value.map(d => ({ name: d }))
])

function buildExportRows(cells) {
  return settingsItems.value.map(it => {
    const row = { 项目: it.name }
    settingsDays.value.forEach(d => {
      const names = cells[it.name]?.[d]
      row[d] = Array.isArray(names) ? names.filter(Boolean).join('、') : (names || '')
    })
    return row
  })
}
const activeExportRows = computed(() => buildExportRows(activeCells.value))
const masterExportRows = computed(() => buildExportRows(masterCells.value))

// 值日单元格里是否有实际安排（项目行始终存在，不能用行数判空）
function hasDutyData(cells) {
  return Object.values(cells || {}).some(byDay =>
    byDay && Object.values(byDay).some(v =>
      Array.isArray(v) ? v.some(Boolean) : String(v ?? '').trim() !== ''))
}
// 导出值日表：无数据时直接提示，不弹导出选项弹窗
function openActiveExport() {
  if (!hasDutyData(activeCells.value)) return useNotification().info('暂无值日数据可导出')
  activeExportVisible.value = true
}
function openMasterExport() {
  if (!hasDutyData(masterCells.value)) return useNotification().info('值日模板为空，无法导出')
  masterExportVisible.value = true
}

// ==================== 从表格导入（按「劳动项目 + 星期列」匹配当前显示的值日矩阵） ====================
// 只覆盖文件里出现的「项目 × 星期」格：多人用顿号/逗号/空格分隔；
// 文件里空白的格子会清空该格名单，未出现在文件里的项目保持原样。
const importVisible = ref(false)
const importMounted = ref(false)
const importTarget = ref('active')
watch(importVisible, (n) => { if (n) importMounted.value = true })
const importFields = computed(() => [{ name: '项目' }, ...settingsDays.value.map(d => ({ name: d }))])
function openExcelImport(target) {
  // 空态里的第二入口没有鼠标悬停预取，点击时先拉起导入弹窗 chunk 再打开
  prefetch(loadImportExcel)
  importTarget.value = target
  importVisible.value = true
}
// 表头/项目名做宽松匹配：允许「劳动项目 / 项目名称」「d_周一 / 星期一 / 周一」等写法，
// 以及项目名里多空格、全角括号、后缀说明等常见的手工表格差异。
function dayHeaderAliases(day) {
  const week = day.replace(/^周/, '星期')
  const worship = day.replace(/^周/, '礼拜')
  return [day, week, worship]
}
async function onImportData({ fields, rows }) {
  importVisible.value = false
  const isMaster = importTarget.value === 'master'
  const cellsRef = isMaster ? masterCells : activeCells
  const itemNames = settingsItems.value.map(it => String(it.name ?? '').trim()).filter(Boolean)
  const itemSet = new Set(itemNames)
  const projectHeader = resolveHeader(fields, ['项目', '劳动项目', '值日项目', '项目名称', '劳动项目名称'])
  // 先把每个设置里的星期映射到文件里的实际列名，避免逐行重复匹配
  const dayHeaders = new Map(settingsDays.value.map(day => [day, resolveHeader(fields, dayHeaderAliases(day))]))
  const objects = rows.map(row => {
    const obj = {}
    fields.forEach((name, i) => { obj[name] = String(row[i] ?? '').trim() })
    return obj
  })

  const errors = []
  const fuzzyNotes = []
  const next = JSON.parse(JSON.stringify(cellsRef.value || {}))
  // 同一「项目 · 星期」出现在多行时（手工表格常见：项目行下按人数拆多行）要合并人名，
  // 不能后一行覆盖前一行；这个集合记录本次导入已经写过的格子。
  const seenItemDay = new Set()
  let lastItem = ''
  let touched = 0
  objects.forEach((obj, idx) => {
    if (!projectHeader) return
    const rawItem = obj[projectHeader]
    // 网格预览里的讲台行是装饰行，不参与值日项目匹配
    if (rawItem === '讲台') return
    // 项目名只在首行写、下面合并留空的手工表：该行有星期内容时沿用上一行的项目
    const hasDayValue = settingsDays.value.some(day => {
      const header = dayHeaders.get(day)
      return header && obj[header] !== undefined && obj[header] !== ''
    })
    const itemRaw = rawItem || (hasDayValue ? lastItem : '')
    if (!itemRaw) return
    let item = itemRaw
    if (!itemSet.has(item)) {
      const hit = matchCandidate(itemRaw, itemNames, { threshold: 0.72 })
      if (hit && hit.value) {
        item = hit.value
        fuzzyNotes.push(`${itemRaw}→${item}`)
      } else {
        const near = hit && hit.ambiguous ? `（相近项目：${hit.ambiguous.join('、')}）` : ''
        errors.push(`第 ${idx + 1} 行：劳动项目「${itemRaw}」不在当前值日设置里${near}`)
        return
      }
    }
    lastItem = item
    if (!next[item] || typeof next[item] !== 'object') next[item] = {}
    settingsDays.value.forEach(day => {
      const header = dayHeaders.get(day)
      if (!header) return
      const raw = obj[header]
      if (raw === undefined) return
      const names = raw
        ? raw.split(/[、,，;；/|\s]+/).map(s => s.trim()).filter(Boolean)
        : []
      const key = `${item}\u0000${day}`
      if (seenItemDay.has(key)) {
        // 同一项目的后续行：追加并去重，避免把上面几行的人名覆盖掉
        next[item][day] = [...new Set([...(next[item][day] || []), ...names])]
      } else {
        next[item][day] = names
        seenItemDay.add(key)
      }
      touched += 1
    })
  })

  if (errors.length) {
    notifyError(errors[0] + (errors.length > 1 ? `（共 ${errors.length} 处不匹配）` : ''))
    return
  }
  if (touched === 0) {
    notifyError('没有匹配到可导入的项目与星期，请检查表头是否与页面一致')
    return
  }

  const prev = cellsRef.value
  cellsRef.value = next
  const ok = isMaster ? await persistMaster('从表格导入') : await persistActive('从表格导入')
  if (!ok) return
  recordGridSnapshotUndo('值日表', isMaster ? 'duty_template' : 'duty_layout', prev, next, '从表格导入')
  const matchedTip = fuzzyNotes.length
    ? `（已自动匹配：${fuzzyNotes.slice(0, 3).join('、')}${fuzzyNotes.length > 3 ? ' 等' : ''}）`
    : ''
  notifySuccess(`已从表格导入${isMaster ? '值日模板' : '当前值日表'}${matchedTip}`)
}

// ==================== 历史记录 ====================
const historyWeeks = ref([])
// 周列表是按哪个 mode 拉的：切 mode 后周列表属旧维度，必须重拉（接口带 ?mode=）
// 用 ref 而非普通变量，是为了让 guard 判定与响应式状态同源、避免闭包读到旧值
const historyWeeksScope = ref('')
const historyCurrentWeek = ref('')
const historySnapshot = ref(null)
const historyLoading = ref(false)
// 周切换滑动方向：上一周="prev" 从右滑入，下一周="next" 从左滑入（应用于历史表格）
const slideDir = ref('next')
function onSwitchWeek(dir) { slideDir.value = dir }
const historyItems = ref([])
const historyDays = ref([])
const historyCells = ref({})
// 所选周代表日期（该周最后一天的快照日期），用于值日指数的"截至"日期显示
const historySnapDate = computed(() => {
  if (!historySnapshot.value) return ''
  return historySnapshot.value.snap_date || historyCurrentWeek.value
})

const historyRows = computed(() => buildGridRows(historyCells.value, historyItems.value, historyDays.value, true))
// 历史记录的日期副行：按所选那一周算。
// historyCurrentWeek 就是那一周的周一（后端按 week_start 聚合，取该周最后一天的快照），
// 直接当基准即可。列头未就绪时先按当前周算，列头到位后自动跟着变。
const historyColDates = computed(() => buildWeekDateMap(
  historyCurrentWeek.value || monday.value,
  historyDays.value.length ? historyDays.value : settingsDays.value
))

// ==================== 值日项目权重表 ====================
// 结构：{ 项目名: { 星期几: 权重值 } }。与值日表同构，供指数与权重公平算法使用。
const dutyWeights = ref({})
const weightLoaded = ref(false)
const weightError = ref(false)
const WEIGHT_MIN = 0
const WEIGHT_MAX = 1
// 权重维度：一维按项目（默认，所有天同权重）/ 二维按项目×星期。按模式分别记忆。
const WEIGHT_DIM_KEY_PREFIX = 'class-duty-weight-dim-'
function readWeightDimension(mode) {
  return localStorage.getItem(WEIGHT_DIM_KEY_PREFIX + mode) === '2d' ? '2d' : '1d'
}
const weightDimension = ref(readWeightDimension(dutyMode.value))
const isWeekdayWeighted = computed({
  get: () => weightDimension.value === '2d',
  set: (v) => {
    weightDimension.value = v ? '2d' : '1d'
    localStorage.setItem(WEIGHT_DIM_KEY_PREFIX + dutyMode.value, weightDimension.value)
  }
})
// 切换日常/大扫除时，各自沿用自己上次的维度选择
watch(dutyMode, (mode) => { weightDimension.value = readWeightDimension(mode) })
// 权重算法弹窗里的「开启星期权重」开关 → 与值日设置弹窗里的开关是同一个状态
function onWeightAlgoDimensionChange(v) {
  isWeekdayWeighted.value = v === '2d'
}
// 值日设置弹窗里的「开启星期权重」开关 → 同一个状态（write-through，点了立刻生效）
function onWeekdayWeightedChange(v) {
  isWeekdayWeighted.value = v
}
const weightLoadGuard = createLatest()
// settingsReady：本次 reloadAll/onMounted 同时发出的设置读取 promise。
// 权重为空时要按 items[].difficulty × days 铺初始矩阵，不先等设置落定就会用
// 空 items/空 days 生成空矩阵（冷启动几乎必现，#25a）。刷新类调用不用传：那时设置早已在。
async function loadWeight(settingsReady) {
  const token = weightLoadGuard.begin()
  try {
    const res = await axios.get(`${API_BASE}/duty/weight?mode=${dutyMode.value}`)
    if (!weightLoadGuard.isCurrent(token)) return
    const w = (res.data && res.data.weights) || {}
    if (Object.keys(w).length > 0) {
      dutyWeights.value = w
    } else {
      // 首次加载：用 items[].difficulty 铺出初始权重矩阵（整行同权重，按 difficulty）
      if (settingsReady) { try { await settingsReady } catch (_) { /* best-effort: 设置失败：按当前（可能为空的）设置铺 */ } }
      // 等设置的这段时间里可能已经切了模式：此时 items/days 已换成新模式，不能再写
      if (!weightLoadGuard.isCurrent(token)) return
      const init = {}
      settingsItems.value.forEach(it => {
        init[it.name] = {}
        const d = Number(it.difficulty)
        settingsDays.value.forEach(day => { init[it.name][day] = isNaN(d) ? 0.5 : d })
      })
      dutyWeights.value = init
    }
    weightError.value = false
  } catch (e) {
    if (!weightLoadGuard.isCurrent(token)) return
    console.error(e); weightError.value = true
  } finally {
    if (weightLoadGuard.isCurrent(token)) weightLoaded.value = true
  }
}
async function refreshWeight() {
  try { await loadWeight(); notifySuccess('已刷新值日项目权重表') } catch (_) { /* best-effort: 已在 load 内处理 */ }
}
// 保存权重表。
// 原来失败只 console.error：用户既看不到提示、界面也保持已改的样子，刷新后才发现丢了。
// 现在与 persistActive 同口径：串行保存 + 失败提示 + 重新拉取回滚。
async function saveWeight() {
  const ok = await weightSaver.request({ weights: dutyWeights.value, mode: dutyMode.value })
  if (ok) return true
  console.error('[duty] 权重保存失败', weightSaver.error)
  notifyError('权重保存失败，改动未保存')
  try { await loadWeight() } catch (_) { /* best-effort: 回滚也失败时保持提示，不叠加错误 */ }
  return false
}
// 一维模式下每个项目的代表权重：多天取平均（二维数据切到一维时只用于展示，不写回）
function weightItemValue(name) {
  const days = dutyWeights.value[name] || {}
  const nums = settingsDays.value
    .map(day => days[day])
    .filter(v => typeof v === 'number' && Number.isFinite(v))
  if (!nums.length) return null
  return nums.reduce((a, b) => a + b, 0) / nums.length
}
// 表内最大值：热力图按「当前表内最大值」做相对映射（表内最高值最深蓝）
const weightMax = computed(() => {
  if (!isWeekdayWeighted.value) {
    let m = 0
    settingsItems.value.forEach(it => {
      const v = weightItemValue(it.name)
      if (v != null && v > m) m = v
    })
    return m
  }
  let m = 0
  for (const item of Object.keys(dutyWeights.value)) {
    const days = dutyWeights.value[item] || {}
    for (const day of Object.keys(days)) {
      const v = days[day]
      if (typeof v === 'number' && v > m) m = v
    }
  }
  return m
})
// 权重表表头：一维只有「权重」一列，二维按星期展开
const weightColHeaders = computed(() => (isWeekdayWeighted.value ? settingsDays.value : ['权重']))

// 单元格：数字才做热力图，空值/非数字保持纯文本。
// 注意：热力图色值必须**直接摊在 cell 上**（_bg/_fg），不能塞进 cell.extra ——
// GridView 读的是 cell._bg / cell._fg（座位表靠 useSeatGrid 摊平 extra，值日表没有这一步，
// 塞进 extra 就等于没设色 → 输入数字保存后格子不变色）。
function weightCell(raw) {
  const val = (raw == null || raw === '') ? '' : String(raw)
  const num = val === '' ? null : Number(val)
  if (num == null || !Number.isFinite(num)) return { course: val }
  const t = weightMax.value > 0 ? num / weightMax.value : 0
  return { course: val, _bg: `rgb(${weightHeatRgb(t).join(', ')})`, _fg: weightHeatFg(t) }
}
// 权重表的 GridView 行：与值日表同构（项目按 count 拆多子行），首子行跨行合并，
// 同一项目的所有子行共用相同权重值（count>1 时视觉上是一行大单元格）。
// 联动机制：子行各自独立建 cells，编辑任一子行后 dutyWeights 变化 → 本 computed 重算
// → 所有子行都拿到新值 → 界面上多个子行同步更新。
const weightDisplayRows = computed(() => {
  const items = settingsItems.value
  const days = settingsDays.value
  const w = dutyWeights.value
  const rows = []
  items.forEach(it => {
    const n = Math.max(1, Number(it.count) || 1)
    for (let k = 0; k < n; k++) {
      let cells
      if (isWeekdayWeighted.value) {
        cells = days.map(day => weightCell(w[it.name]?.[day]))
      } else {
        const v = weightItemValue(it.name)
        cells = [weightCell(v == null ? '' : Math.round(v * 1000) / 1000)]
      }
      rows.push({
        _lessonIdx: rows.length,
        _rowKey: `w_${it.name}_${k}`,
        label: it.name,
        _isReadonly: false,
        _rowHeaderRowSpan: k === 0 ? n : 0,
        cells
      })
    }
  })
  return rows
})
// 编辑权重：把 GridView 的行还原回 {项目:{星期:数值}}，非数字/超范围做容错。
// 同一项目的人数 > 1 时，权重表里是多个子行，但底层一个项目只有一个权重值 ——
// 所以子行之间是**联动**的：改任意一格 → 整个项目的权重一起变。
// GridView 的编辑事件只换掉被编辑的那一格，其余子行仍是旧值，
// 因此要拿改动前的值当参照逐行比对，定位「用户刚改的那一格」（见 utils/dutyWeightGroups.js）。
async function onWeightCellsUpdate(newRows) {
  const prev = JSON.parse(JSON.stringify(dutyWeights.value))
  const days = settingsDays.value
  const groups = {}
  newRows.forEach(row => {
    if (row.label && !row._isSeparator) {
      if (!groups[row.label]) groups[row.label] = []
      groups[row.label].push(row.cells)
    }
  })
  const next = resolveWeightGroups({
    groups,
    prevWeights: prev,
    days,
    weekdayWeighted: isWeekdayWeighted.value,
    // 一维的显示值是各天权重的均值，且表格里显示的是保留 3 位的小数 —— 参照值必须同口径
    avgOf: (name) => {
      const v = weightItemValue(name)
      return v == null ? '' : Math.round(v * 1000) / 1000
    },
    min: WEIGHT_MIN,
    max: WEIGHT_MAX,
  })
  dutyWeights.value = next
  // 先落库，成功才登记撤销：保存失败时 saveWeight 已提示并回滚，
  // 此时再登记一条「从未生效」的快照只会让撤销面板多一条死记录（F06-02 同族）。
  if (await saveWeight()) recordGridSnapshotUndo('值日表', 'duty_weight', prev, next, '编辑权重')
}
function onWeightSwapRows(oldIndex, newIndex) {
  if (oldIndex === newIndex) return
  const arr = [...settingsItems.value]
  if (!arr[oldIndex]) return
  // 移动语义（与拖动预览一致）：取出源项目插入目标位置
  const [moved] = arr.splice(oldIndex, 1)
  arr.splice(newIndex, 0, moved)
  settingsItems.value = arr
  // 同步重排权重表的项目顺序（用项目名映射，保持原有权重**值**不变）。
  // 注意：行顺序实际由 settingsItems 决定（见 weightDisplayRows），这里重排键只是为了
  // 让库里的 weights 与 items 同序、便于人工查看，不影响渲染。
  const prev = JSON.parse(JSON.stringify(dutyWeights.value))
  const next = {}
  arr.forEach(it => { next[it.name] = prev[it.name] || {} })
  dutyWeights.value = next
  // 只保存设置，不再调 saveWeight()：
  // 权重值没变，那次 PUT 是多余的；而且它会和 persistSettingsSafe 失败时的
  // reloadAll 抢时序 —— 一边在回滚拉旧数据、一边在写新顺序，最终库里与界面对不上。
  persistSettingsSafe({ active: true, master: true }, '调整权重表顺序')
}
function onWeightSwapColumns(oldIndex, newIndex) {
  // 一维只有「权重」一列，没有可交换的星期列
  if (!isWeekdayWeighted.value) return
  if (oldIndex === newIndex) return
  const keys = settingsDays.value
  if (oldIndex < 0 || newIndex < 0 || oldIndex >= keys.length || newIndex >= keys.length) return
  // 表头固定：只按「移动」重排这几天各项目的权重值，settingsDays 顺序不动
  dutyWeights.value = moveDataInKeyedCells(dutyWeights.value, keys, oldIndex, newIndex)
  saveWeight()
}

// ---------- 权重表导出 ----------
const weightExportVisible = ref(false)
const weightExportMounted = ref(false)
watch(() => weightExportVisible.value, v => { if (v) weightExportMounted.value = true })
// 导出列跟着维度走：一维只有「权重」，二维按星期展开
const weightExportFields = computed(() => isWeekdayWeighted.value
  ? exportFields.value
  : [{ name: '项目', label: '劳动项目' }, { name: '权重', label: '权重' }])
const weightExportRows = computed(() => {
  if (!isWeekdayWeighted.value) {
    return settingsItems.value.map(it => {
      const v = weightItemValue(it.name)
      return { 项目: it.name, 权重: v == null ? '' : Number(v.toFixed(3)) }
    })
  }
  return settingsItems.value.map(it => {
    const row = { 项目: it.name }
    settingsDays.value.forEach(d => {
      const v = dutyWeights.value[it.name]?.[d]
      row[d] = (v == null || v === '') ? '' : String(v)
    })
    return row
  })
})
function openWeightExport() {
  const hasData = Object.values(dutyWeights.value || {}).some(days =>
    days && Object.values(days).some(v => v != null && v !== ''))
  if (!hasData) return useNotification().info('暂无权重数据可导出')
  weightExportVisible.value = true
}

// ---------- 权重算法设置弹窗 ----------
const weightAlgoVisible = ref(false)
const weightAlgoMounted = ref(false)
watch(() => weightAlgoVisible.value, v => { if (v) weightAlgoMounted.value = true })
function openWeightAlgo() { weightAlgoVisible.value = true }
async function onApplyWeightAlgorithm(weights) {
  const prev = JSON.parse(JSON.stringify(dutyWeights.value))
  dutyWeights.value = weights
  weightAlgoVisible.value = false
  // 不判 saveWeight 返回值就弹「已生成并应用」，保存失败时用户看到的是假成功（F06-02）。
  // saveWeight 内部已负责错误提示与回滚，这里只在成功后登记撤销 + 报成功。
  if (!(await saveWeight())) return
  recordGridSnapshotUndo('值日表', 'duty_weight', prev, weights, '生成中心权重')
  notifySuccess('已生成并应用权重')
}

// ==================== 值日指数（公平账本） ====================
// 逐天累加：对每一天的每个值日槽位，取 dutyWeights[项目][星期] 累加到该学生名下
// 「屏蔽补存数据」是前端口径开关：不动快照本身，只让展示指数与排表账本都不吃 backfill 推定值。
const DUTY_INDEX_EXCLUDE_KEY = 'class-duty-index-exclude-backfill'
const excludeBackfill = ref(localStorage.getItem(DUTY_INDEX_EXCLUDE_KEY) === '1')
const excludedOrigins = computed(() => (excludeBackfill.value ? ['backfill'] : []))
watch(excludeBackfill, (v) => {
  localStorage.setItem(DUTY_INDEX_EXCLUDE_KEY, v ? '1' : '0')
  // 指数与排表账本都是 computed，读到同一份快照后自己按新过滤条件重算，不用重取。
})

// 展示指数截止「所选周代表日」，排表账本截止「昨日」。原来这两处各拉一次
// /duty/daily，区间高度重叠；这里按并集只拉一次，再用各自上限截取，口径不变。
// 与 SeatView 的 unionCutoff 同一规则：任一端为空 = 不设上限，并集也取空。
let dutyDailyKey = ''
let dutyDailyInflight = null
let dutyDailyInflightKey = ''
const dutyDailyRows = ref([])
const dutyLedgerTo = ref('')
function dutyRowsUpTo(to) {
  const rows = dutyDailyRows.value
  if (!to) return rows
  return rows.filter(r => !r || !r.snap_date || r.snap_date <= to)
}
async function loadDutyDailyUnion({ force = false } = {}) {
  const ledgerTo = shiftDateStr(localDateStr(new Date()), -1)
  const indexTo = historySnapDate.value || ''
  const to = unionCutoff(indexTo, ledgerTo)
  const from = await getSemesterStart().catch(() => '')
  const key = `${dutyMode.value}|${from}|${to}`
  if (!force) {
    if (dutyDailyKey === key) return
    if (dutyDailyInflight && dutyDailyInflightKey === key) return dutyDailyInflight
  }
  const run = (async () => {
    try {
      const params = { mode: dutyMode.value }
      if (from) params.from = from
      if (to) params.to = to
      const res = await axios.get(`${API_BASE}/duty/daily`, { params })
      dutyDailyRows.value = res.data || []
      dutyLedgerTo.value = ledgerTo
      dutyDailyKey = key
    } catch (e) { console.error(e) } finally {
      if (dutyDailyInflight === run) {
        dutyDailyInflight = null
        dutyDailyInflightKey = ''
      }
    }
  })()
  dutyDailyInflight = run
  dutyDailyInflightKey = key
  return run
}
async function loadDutyIndex() {
  if (!historyCurrentWeek.value) return
  await loadDutyDailyUnion()
}
const dutyIndexDaily = computed(() => dutyRowsUpTo(historySnapDate.value || ''))
const dutyIndexRows = computed(() => {
  // 按**学生 id** 归集：两个同名的人各算各的（此前按姓名归集，两人的次数会合并成一个数，
  // 谁都分不清自己做了几次）。历史快照里的姓名字符串按「唯一命中」折算成 id；
  // 折算不了（名册外 / 同名歧义）的归到 unresolved，单独列出来而不是丢掉。
  const { byId, unresolved } = accumulateDutyIndex(dutyIndexDaily.value, dutyWeights.value, {
    resolveName: cellDisplayName,
    resolveId: cellStudentId,
    excludeOrigins: excludedOrigins.value,
  })
  const info = studentInfoById.value
  const rows = []
  for (const key of Object.keys(byId)) {
    const id = Number(key)
    const s = info.get(id)
    const name = s ? s.姓名 : `#${id}`
    // 名册里有同名时补学号，否则指数榜上会出现两行一模一样的名字
    const dup = (rosterNameCount.value.get(name) || 0) > 1
    let label = name
    if (dup) label = s && s.学号 ? `${name}（${s.学号}）` : `${name}（#${id}）`
    rows.push({ key: `id:${id}`, id, name, 学号: s ? s.学号 : '', label, value: byId[key] })
  }
  for (const name of Object.keys(unresolved)) {
    // 认不出是谁的格子：值照算，但标出来源，别让它看起来像某个具体学生的成绩
    rows.push({ key: `name:${name}`, id: null, name, 学号: '', label: `${name}（历史）`, value: unresolved[name] })
  }
  const out = rows.filter(r => r.value !== 0)
  out.sort((a, b) => b.value - a.value)
  const max = Math.max(...out.map(r => Math.abs(r.value)), 0)
  out.forEach(r => { r._max = max || 1 })
  return out
})
function dutyIndexBarWidth(row) {
  return Math.round((Math.abs(row.value) / row._max) * 100)
}
// 刷新值日指数：权重、展示用逐日账本、排表用账本三者一起重取。
// 只刷前两者会让界面上的指数更新、排表仍拿旧账本，口径就此分叉。
async function refreshDutyIndex() {
  try {
    // 指数与账本同源：一份 daily 快照 + 一份权重，不再各拉一次 daily。
    await Promise.all([loadWeight(), loadDutyDailyUnion({ force: true })])
    notifySuccess('已刷新值日指数')
  } catch (e) { notifyError('刷新值日指数失败'); console.error(e) }
}
// ---------- 值日指数导出 ----------
const indexExportVisible = ref(false)
const indexExportMounted = ref(false)
watch(() => indexExportVisible.value, v => { if (v) indexExportMounted.value = true })
const indexExportFields = [
  { name: '姓名' },
  // 指数按学生 id 归集后，两个同名的人会各占一行 —— 没有学号就分不清哪行是谁
  { name: '学号' },
  { name: '值日指数' }
]
const indexExportRows = computed(() =>
  dutyIndexRows.value.map(r => ({ 姓名: r.name, 学号: r.学号, 值日指数: Number(r.value.toFixed(2)) }))
)
function openIndexExport() {
  if (!dutyIndexRows.value.length) return useNotification().info('暂无值日指数可导出')
  indexExportVisible.value = true
}

// 载入「权重公平」所需账本：统计学期范围内、截至昨日每人累计的值日权重
// 排表账本按「昨日」上限从同一份并集快照派生，与展示指数同源但截止日不同。
// 改成 computed 后，切周 / 屏蔽补存 / 权重变化都会自动重算，不必再单独发请求。
async function loadDutyLedger() {
  await loadDutyDailyUnion()
}
const dutyLedgerAccounts = computed(() => accumulateDutyIndex(dutyRowsUpTo(dutyLedgerTo.value), dutyWeights.value, {
  resolveName: cellDisplayName,
  resolveId: cellStudentId,
  excludeOrigins: excludedOrigins.value,
}))
// 账本按**学生身份**给排表用：两个同名的人各算各的，不会再出现「一人做两次、两人都被少排」。
const dutyLedger = computed(() => dutyLedgerAccounts.value.byId)
// 认不出身份的那份（名册外的人 / 历史快照里同名分不清的字符串），排表时按姓名兜底。
// 排表算法内部一律以姓名标识人（participants / assigned / cells 全是姓名），
// 同名两人在这里只能合并计算 —— 按 id 硬拆会把映射不到的人误当「一次没做过」而过量安排。
const dutyLedgerByName = computed(() => dutyLedgerAccounts.value.unresolved)

async function fetchHistoryWeeks(options = {}) {
  try {
    const res = await axios.get(`${API_BASE}/duty/history?mode=${dutyMode.value}`)
    historyWeeks.value = res.data || []
    historyWeeksScope.value = dutyMode.value
    if (historyCurrentWeek.value && !historyWeeks.value.some(w => w.week_start === historyCurrentWeek.value)) {
      historyCurrentWeek.value = ''
    }
    if (!historyCurrentWeek.value && historyWeeks.value.length > 0) {
      historyCurrentWeek.value = historyWeeks.value[0].week_start
    }
    if (historyCurrentWeek.value) await loadHistorySnapshot(options)
  } catch (e) { console.error(e) }
}

// 历史快照请求序号：连续切换周时先发的请求可能后到，旧周快照不能覆盖新周（B06-10）
let historySeq = 0

async function loadHistorySnapshot(options = {}) {
  if (!historyCurrentWeek.value) return
  const my = ++historySeq
  // 静默刷新：不动 historyLoading（它现在只决定「空态是否敢下结论」），仅替换数据，
  // 避免表格重建触发动画
  const silent = !!(options && options.silent)
  if (!silent) historyLoading.value = true
  try {
    const res = await axios.get(`${API_BASE}/duty/history/${historyCurrentWeek.value}?mode=${dutyMode.value}`)
    // 期间又切了周：这次响应已过期，丢弃（否则旧周快照会覆盖新周）
    if (my !== historySeq) return
    historySnapshot.value = res.data
    if (res.data) {
      const s = (res.data.settings && res.data.settings) || {}
      historyItems.value = s.items || []
      historyDays.value = (s.days && s.days.length) ? s.days : ['周一', '周二', '周三', '周四', '周五']
      historyCells.value = res.data.cells || {}
    } else {
      historyItems.value = []
      historyDays.value = []
      historyCells.value = {}
    }
    // 切换周后重新结算值日指数
    await loadDutyIndex()
  } catch (e) {
    if (my === historySeq) console.error(e)
  } finally {
    // 只由最新请求关闭 loading，旧请求不能把新请求的加载态提前抹掉
    if (!silent && my === historySeq) historyLoading.value = false
  }
}

// 周切换：静默加载（不动 historyLoading），避免表格区高度先被撑高、
// 数据返回后又回弹，导致下方操作栏出现“往下闪一下”。滑动过渡动画照常由 key 变化触发。
function onWeekChange(week) {
  if (week) historyCurrentWeek.value = week
  loadHistorySnapshot({ silent: true })
}

// 补存已过日期：仅补齐「今天之前」缺失的历史快照（今天由启动时的静默补存负责）
async function captureHistorySnapshot() {
  try {
    const res = await axios.post(`${API_BASE}/duty/snapshot/backfill`, { includeToday: false, mode: dutyMode.value })
    const n = res.data && res.data.inserted
    if (n > 0) notifySuccess(`已补存 ${n} 天的历史快照`)
    else useNotification().info((res.data && res.data.message) || '暂无需要补存的日期')
    await fetchHistoryWeeks()
  } catch (e) { notifyError('补存失败'); console.error(e) }
}

// 删除的是当前下拉框选中的那一周（也就是正在看的那份快照）
const canDeleteHistorySnapshot = computed(() =>
  !!historyCurrentWeek.value && historyWeeks.value.some(w => w.week_start === historyCurrentWeek.value)
)
const deleteSnapshotMessage = computed(() => {
  const w = historyCurrentWeek.value
  if (!w) return ''
  // 日期区间用字符串级偏移：week_start 本身已是 YYYY-MM-DD。
  // 不要绕 new Date + toISOString —— 那是 UTC 口径，UTC 以西的时区会差一天。
  return `确定删除 ${String(w).slice(0, 10)} ~ ${shiftDateStr(w, 6)} 的历史快照吗？删除后不可恢复。`
})
function requestDeleteHistorySnapshot() {
  if (!canDeleteHistorySnapshot.value) return
  deleteSnapshotVisible.value = true
}
async function confirmDeleteHistorySnapshot() {
  deleteSnapshotVisible.value = false
  const week = historyCurrentWeek.value
  if (!week) return
  try {
    await axios.delete(`${API_BASE}/duty/history/${week}?mode=${dutyMode.value}`)
    notifySuccess('该周快照已删除')
    if (historyCurrentWeek.value === week) historySnapshot.value = null
    await fetchHistoryWeeks()
  } catch (e) {
    notifyError('删除快照失败，请重试'); console.error(e)
  }
}

// ==================== 值日指数设置（刷新按钮左侧） ====================
const indexSettingsVisible = ref(false)
const indexSettingsMounted = ref(false)
watch(() => indexSettingsVisible.value, v => { if (v) indexSettingsMounted.value = true })
function openIndexSettings() { indexSettingsVisible.value = true }

// ==================== 值日记录：设置 / 补录 / 导出 / 刷新 ====================
const historySettingsVisible = ref(false)
const historySettingsMounted = ref(false)
watch(() => historySettingsVisible.value, v => { if (v) historySettingsMounted.value = true })
const historyBackfillVisible = ref(false)
const historyBackfillMounted = ref(false)
watch(() => historyBackfillVisible.value, v => { if (v) historyBackfillMounted.value = true })

function openHistorySettings() { historySettingsVisible.value = true }
function openBackfill() { historyBackfillVisible.value = true }
async function refreshHistory() {
  try {
    // 静默刷新：只重取数据，不动 historyLoading / 表格结构，避免重绘动画
    await fetchHistoryWeeks({ silent: true })
    notifySuccess('已刷新值日记录')
  } catch (e) { /* best-effort: 错误已在 fetchHistoryWeeks 内部处理 */ }
}
// 补录完成后重新拉取周列表（保持当前选中周不变）
function onBackfillChanged() { fetchHistoryWeeks() }

// ---------- 值日记录导出（列为劳动项目 + 各星期，取当前所选周快照） ----------
const historyExportVisible = ref(false)
const historyExportMounted = ref(false)
watch(() => historyExportVisible.value, v => { if (v) historyExportMounted.value = true })
const historyExportFields = computed(() => [
  { name: '项目', label: '劳动项目' },
  ...historyDays.value.map(d => ({ name: d }))
])
const historyExportRows = computed(() => historyItems.value.map(it => {
  const row = { 项目: it.name }
  historyDays.value.forEach(d => {
    const names = historyCells.value[it.name]?.[d]
    row[d] = Array.isArray(names) ? names.filter(Boolean).join('、') : (names || '')
  })
  return row
}))
function openHistoryExport() {
  if (!historySnapshot.value || !historyExportRows.value.length) return useNotification().info('暂无值日记录可导出')
  historyExportVisible.value = true
}

// 切到历史页签：数据已在就不重复拉周列表+快照（避免来回切 tab 反复请求）。
// Duty 的周列表按 mode 区分，故判定要带 scope：切 mode 后必须重拉，否则拿旧 mode 的周发新 mode 的请求。
// 刷新按钮仍走 refreshHistory() 强制拉。
watch(activeTab, (newTab) => {
  if (newTab !== 'history') return
  if (shouldReloadHistory({
    weeks: historyWeeks.value,
    currentWeek: historyCurrentWeek.value,
    loadedScope: historyWeeksScope.value,
    scope: dutyMode.value,
  })) {
    fetchHistoryWeeks()
  } else if (!historyCurrentWeek.value || !historyWeeks.value.some(w => w.week_start === historyCurrentWeek.value)) {
    historyCurrentWeek.value = historyWeeks.value[0]?.week_start || ''
    if (historyCurrentWeek.value) loadHistorySnapshot()
  }
})

// 启动时静默补存：把今天及之前的快照补齐（失败静默，不影响正常使用）
async function silentBackfill() {
  try { await axios.post(`${API_BASE}/duty/snapshot/backfill`, { includeToday: true, mode: dutyMode.value }) }
  catch (_) { /* best-effort: 静默失败 */ }
}

// P3-15：值日页首屏改走 /duty/overview（settings + 现行表 + 模板 + 权重 + 名册一次回）。
// 设置先落值再铺权重初始矩阵；任一项缺失或请求失败返回 false，由调用方回退到逐项加载。
async function loadDutyOverview() {
  try {
    const res = await axios.get(`${API_BASE}/duty/overview?mode=${dutyMode.value}`)
    const d = res.data
    if (!d || !d.settings) return false
    // 名册先落：syncCellsNames 需要它判断「是否为新名字」
    if (Array.isArray(d.students)) { allStudents.value = d.students; studentsLoaded = true }
    settingsDays.value = Array.isArray(d.settings.days) ? d.settings.days : []
    settingsItems.value = Array.isArray(d.settings.items) ? d.settings.items : []
    settingsConfig.value = (d.settings.config && typeof d.settings.config === 'object') ? d.settings.config : {}
    settingsLoaded.value = true
    if (d.active) {
      activeCells.value = d.active.cells || {}
      syncCellsNames(activeCells.value)
      activeError.value = false
      activeLoaded.value = true
    }
    if (d.template) {
      masterCells.value = d.template.cells || {}
      syncCellsNames(masterCells.value)
      masterError.value = false
      masterLoaded.value = true
    }
    const w = (d.weight && d.weight.weights) || {}
    if (Object.keys(w).length > 0) dutyWeights.value = w
    else {
      // 与 loadWeight 的空表分支同一口径：items[].difficulty 铺满 days
      const init = {}
      settingsItems.value.forEach(it => {
        init[it.name] = {}
        const diff = Number(it.difficulty)
        settingsDays.value.forEach(day => { init[it.name][day] = isNaN(diff) ? 0.5 : diff })
      })
      dutyWeights.value = init
    }
    weightLoaded.value = true
    weightError.value = false
    return true
  } catch (e) {
    console.error(e)
    return false
  }
}

onMounted(async () => {
  // 从通知中心跳进来时挂载阶段补一次（watch 只覆盖已挂载时的点击）
  openDutySettingsFromTodo()
  const fromOverview = await loadDutyOverview()
  if (!fromOverview) {
    // 概览不可用（老后端 / 请求失败）：回退到逐项加载，行为与改造前一致
    // 学生名册与学生相关请求共用同一批：值日人名同步要先有学生名册才能判断「是否为新名字」
    const settingsReady = fetchSettings()
    await Promise.all([settingsReady, loadActive(), loadMaster(), primeStudentsOnce(), loadWeight(settingsReady)])
  }
  silentBackfill()
  // 跨页定位：带 ?focus= 进入本页时定位到目标格子
  _applyRowFocus()
})
</script>

<style scoped>
/* 历史表格周切换滑动动画：新旧表同向并行滑动（推拉感），不影响 WeekSwitcher */
.history-content { width: 100%; }
/* 过渡容器：grid 叠放新旧表（同一格），容器高度取两者较大值，切换时高度不塌陷、下方操作栏不跳动；
   横向 clip 掉 translateX(±60px) 的溢出，避免出现横向滚动条；overflow-y 保持 visible 不误伤浮层 */
.history-swap { display: grid; grid-template-columns: minmax(0, 1fr); overflow-x: clip; overflow-y: visible; }
.history-swap > * { grid-area: 1 / 1; min-width: 0; }
.next-enter-active, .next-leave-active,
.prev-enter-active, .prev-leave-active {
  transition: transform 0.25s ease, opacity 0.25s ease;
}
/* 进场表置于上层：滑动时新表压在前，退场表在其下层 */
.next-enter-active, .prev-enter-active {
  position: relative;
  z-index: 1;
}
/* 下一周：向右推进（新表从左侧跟进向右移动，旧表向右滑出，同方向） */
.next-enter-from { transform: translateX(-60px); opacity: 0; }
.next-leave-to   { transform: translateX(60px); opacity: 0; }
/* 上一周：向左推进（新表从右侧跟进向左移动，旧表向左滑出，同方向） */
.prev-enter-from { transform: translateX(60px); opacity: 0; }
.prev-leave-to   { transform: translateX(-60px); opacity: 0; }
</style>