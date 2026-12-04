<template>
  <!-- 重复筛选组件 -->
  <DialogShell :visible="visible" :z-index="10001" overlay-class="bg-black/50" @overlay="cancel">
    <div class="bg-surface p-5 rounded-lg w-[900px] max-h-[85vh] flex flex-col shadow-card dialog-card">
      <h3 class="text-lg font-bold mb-3">重复数据管理</h3>

      <template v-if="flatRows.length > 0">
        <div class="flex items-center justify-between mb-2">
          <p class="text-sm text-text">
            共发现 {{ totalDuplicateRows }} 行重复数据（涉及 {{ groupedRows.length }} 组）。
          </p>
          <button
            @click="toggleAllSelect"
            class="dup-link-btn"
          >
            {{ isAllSelected ? '取消全选' : '全选可删除行' }}
          </button>
        </div>

        <div class="flex-1 overflow-auto border border-border rounded">
          <DynamicTable
            ref="dupTable"
            :fields="localFields"
            :rows="flatRows"
            :hideSelectAll="true"
            hideEditButton
            hideMoveButtons
            hideAddRow
            emptyActionText=""
            :sortField="sortField"
            :sortOrder="sortOrder"
            @toggleSort="toggleSort"
            @swapColumns="onSwapColumns"
            @selectionChange="onSelectionChangeFromTable"
            @contextmenu="(e) => e.preventDefault()"
            @search="() => {}"
            @saveNewRow="() => {}"
            @cancelNewRow="() => {}"
            @startEdit="() => {}"
            @saveCell="() => {}"
            @moveRow="() => {}"
            @deleteRow="() => {}"
            @addNewRowAtBottom="() => {}"
            @updateNewRow="() => {}"
            @manageReceipt="() => {}"
            @swapRows="() => {}"
            @moveSelectedRows="() => {}"
          />
        </div>
        <div class="flex justify-between items-center mt-4">
          <span class="text-sm text-text">已选择 {{ selectedCount }} 行</span>
          <div class="flex gap-2">
            <button @click="cancel" class="bg-surface-hover px-4 py-1.5 rounded text-text">取消</button>
            <button
              @click="confirmDelete"
              :disabled="selectedCount === 0"
              class="bg-danger text-text-inverse px-4 py-1.5 rounded"
            >
              删除选中行
            </button>
          </div>
        </div>
      </template>

      <template v-else>
        <div class="text-center py-8 text-text-muted font-semibold flex items-center justify-center gap-1.5">
          <IconGlyph name="check" :size="16" tint="current" /> 没有发现重复数据。
        </div>
        <div class="flex justify-center mt-4">
          <button @click="cancel" class="bg-surface-hover px-4 py-1.5 rounded text-text">关闭</button>
        </div>
      </template>
    </div>
    <ConfirmDialog
      :visible="askFullDelete"
      :z-index="10011"
      title="整组删除确认"
      message="你同时勾选了一组中的所有数据，继续删除会导致数据丢失，请问要继续吗？"
      show-cancel
      confirm-text="继续删除"
      @confirm="doDeleteRows"
      @cancel="askFullDelete = false"
    />
  </DialogShell>
</template>

<script setup vapor>
import DynamicTable from '../tables/DynamicTable/DynamicTable.vue';
import { ref, computed, watch, nextTick } from 'vue'
import '../../styles/dialog-transition.css'
import DialogShell from '../base/DialogShell.vue'
import ConfirmDialog from '../base/ConfirmDialog.vue'
import IconGlyph from '../base/IconGlyph.vue'

defineOptions({ name: 'DeduplicateDialog' })

const props = defineProps({
  visible: Boolean,
  // 修复 1：去掉 required，提供默认空数组
  rows: {
    type: Array,
    default: () => []
  },
  fields: {
    type: Array,
    default: () => []
  }
})
const emit = defineEmits(['delete-rows', 'cancel'])

const localFields = ref([]);
const sortField = ref('');
const sortOrder = ref('asc');
const selectedRowKeys = ref([]);
const updatingFromTable = ref(false);
const dupTable = ref(null);
const askFullDelete = ref(false);

const safeFields = computed(() => {
  if (!props.fields) return [];
  return props.fields.filter(f => f.name !== 'id' && f.name !== 'position');
})
const mappedRows = computed(() => {
  if (!props.rows) return [];
  return props.rows.map(r => ({ ...r, _rowKey: r.id, _isNew: false }));
})
const groupedRows = computed(() => {
  const fields = safeFields.value;
  if (!fields.length || !mappedRows.value.length) return [];

  const map = new Map();
  for (const row of mappedRows.value) {
    const key = fields.map(f => row[f.name] ?? '').join('|||');
    if (!map.has(key)) map.set(key, []);
    map.get(key).push(row);
  }

  const groups = [];
  for (const group of map.values()) {
    if (group.length > 1) groups.push(group);
  }
  // 排序必须真的作用在这里：sortField/sortOrder 原先只被 toggleSort 更新，
  // 没有一个读取点，于是点表头箭头/筛选项毫无反应（审查 v4 · B07-05）。
  // 分组是「同值成组」，所以按每组首行的字段值比较；组内顺序保持不变。
  const dir = sortOrder.value === 'desc' ? -1 : 1;
  const field = sortField.value;
  const collator = new Intl.Collator('zh-Hans-CN', { numeric: true, sensitivity: 'base' });
  groups.sort((a, b) => {
    if (field) {
      const va = a[0] ? a[0][field] : '';
      const vb = b[0] ? b[0][field] : '';
      const na = Number(va);
      const nb = Number(vb);
      const bothNum = va != null && vb != null && va !== '' && vb !== '' && Number.isFinite(na) && Number.isFinite(nb);
      const r = bothNum ? na - nb : collator.compare(String(va ?? ''), String(vb ?? ''));
      if (r) return r * dir;
    }
    // 同值（或未指定列）时按 id 稳定排列，保证两次渲染顺序一致
    return a[0].id - b[0].id;
  });
  return groups;
})
const flatRows = computed(() => {
  const rows = [];
  for (let gIdx = 0; gIdx < groupedRows.value.length; gIdx++) {
    const group = groupedRows.value[gIdx];
    rows.push(...group);
    if (gIdx < groupedRows.value.length - 1) {
      rows.push({
        _rowKey: `sep_${gIdx}`,
        _isSeparator: true,
        _isNew: false,
        ...Object.fromEntries(safeFields.value.map(f => [f.name, ''])),
        _displayIndex: 0
      });
    }
  }
  return rows;
})
const totalDuplicateRows = computed(() => {
  return groupedRows.value.reduce((sum, g) => sum + g.length, 0);
})
// 一键「全选可删除行」只选每组第 2 行起（保留首行）——一键去重不误删。
const duplicateIds = computed(() => {
  const ids = [];
  for (const group of groupedRows.value) {
    for (let i = 1; i < group.length; i++) ids.push(group[i].id);
  }
  return ids;
})
// 手动勾选时所有重复行都可删（含每组首行）：勾整组时 ConfirmDialog 拦一道数据丢失风险。
const deletableIds = computed(() => groupedRows.value.flat().map(r => r.id))
const isAllSelected = computed(() => {
  const quick = duplicateIds.value;
  return quick.length > 0 && quick.every(id => selectedRowKeys.value.includes(id));
})
const selectedCount = computed(() => {
  return selectedRowKeys.value.length;
})

// immediate 不能省：宿主 v-if 懒挂载时 visible 已经是 true，非 immediate 的 watcher
// 建立时已错过这次变化 —— 首次打开字段列表为空、全选状态不重置（v7 §5-3）。
watch(() => props.visible, (val) => {
  if (val) {
    localFields.value = props.fields.filter(f => f.name !== 'id' && f.name !== 'position');
    sortField.value = '';
    sortOrder.value = 'asc';
    selectedRowKeys.value = [];
  }
}, { immediate: true })

function toggleAllSelect() {
  if (isAllSelected.value) {
    selectedRowKeys.value = [];
  } else {
    selectedRowKeys.value = [...duplicateIds.value];
  }
  syncTableSelection();
}
function onSelectionChangeFromTable({ keys }) {
  if (updatingFromTable.value) return;
  const validKeys = keys.filter(k => !String(k).startsWith('sep_'));
  const finalKeys = new Set(validKeys);
  // 整组全选现在允许了（删除前 ConfirmDialog 拦一道），这里不再强行留首行。
  const newSelected = Array.from(finalKeys);
  if (JSON.stringify(newSelected) !== JSON.stringify(selectedRowKeys.value)) {
    updatingFromTable.value = true;
    selectedRowKeys.value = newSelected;
    nextTick(() => {
      syncTableSelection();
      updatingFromTable.value = false;
    });
  }
}
function syncTableSelection() {
  const table = dupTable.value;
  if (!table) return;
  table.setSelection([...selectedRowKeys.value]);
}
function onSwapColumns(fromIndex, toIndex) {
  const arr = [...localFields.value];
  const [moved] = arr.splice(fromIndex, 1);
  arr.splice(toIndex, 0, moved);
  localFields.value = arr;
}
// order 可显式指定方向（表头筛选面板的升序/降序按钮）；不传则沿用翻转语义
function toggleSort(field, order) {
  if (order === 'asc' || order === 'desc') {
    sortField.value = field;
    sortOrder.value = order;
  } else if (sortField.value === field) {
    sortOrder.value = sortOrder.value === 'asc' ? 'desc' : 'asc';
  } else {
    sortField.value = field;
    sortOrder.value = 'asc';
  }
}
function fullGroupSelected() {
  return groupedRows.value.some(g => g.every(r => selectedRowKeys.value.includes(r.id)))
}
function confirmDelete() {
  const deletable = new Set(deletableIds.value);
  const idsToDelete = selectedRowKeys.value.filter(id => deletable.has(id));
  if (idsToDelete.length === 0) return;
  if (fullGroupSelected()) {
    askFullDelete.value = true;
    return;
  }
  emit('delete-rows', idsToDelete);
}
function doDeleteRows() {
  askFullDelete.value = false;
  const deletable = new Set(deletableIds.value);
  const idsToDelete = selectedRowKeys.value.filter(id => deletable.has(id));
  if (idsToDelete.length) emit('delete-rows', idsToDelete);
}
function cancel() {
  emit('cancel');
}
</script>

<style scoped>
/* 「全选可删除行」链接按钮：带毛玻璃边框的轻按钮，统一各主题观感 */
.dup-link-btn {
  font-size: 14px;
  color: var(--color-info, #2563eb);
  padding: 5px 12px;
  border: 1px solid var(--color-info, #2563eb);
  border-radius: var(--radius-control);
  background: transparent;
  cursor: pointer;
  transition: background-color 0.2s, color 0.2s, box-shadow 0.2s;
}
.dup-link-btn:hover {
  color: var(--color-info, #2563eb);
  background: color-mix(in srgb, var(--color-info, #2563eb) 12%, transparent);
  box-shadow: 0 0 12px color-mix(in srgb, var(--color-info, #2563eb) 20%, transparent);
}
.dup-link-btn:active {
  transform: translateY(1px);
}
</style>