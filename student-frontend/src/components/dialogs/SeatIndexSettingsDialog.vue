<template>
  <DialogShell :visible="visible" :z-index="zIndex" label="座位指数设置" @overlay="$emit('close')">
    <div class="bg-surface rounded-lg p-5 shadow-card dialog-card border border-border flex flex-col" style="width: 420px; max-width: 92vw;">
      <h3 class="text-lg font-bold mb-4">座位指数设置</h3>

      <div class="flex items-center justify-between gap-3">
        <div class="flex items-center gap-2">
          <span class="text-sm text-text">屏蔽补存数据</span>
          <AppHelp
            text="开启后，座位指数与位置公平账本都只统计当时保存的快照；「补存已过日期」生成的记录不计入。手动补录的日期仍计入。"
            aria-label="屏蔽补存数据说明"
            :z-index="zIndex + 1"
          />
        </div>
        <AppSwitch
          :model-value="excludeBackfill"
          aria-label="屏蔽补存数据"
          @update:model-value="$emit('update:excludeBackfill', $event)"
        />
      </div>

      <div class="flex justify-end mt-5">
        <button @click="$emit('close')" class="bg-surface-hover px-4 py-2 rounded text-text border border-border">关闭</button>
      </div>
    </div>
  </DialogShell>
</template>

<script setup vapor>
// 座位指数设置：只放一个口径开关，说明收进 ⓘ，不占正文一行。
import DialogShell from '../base/DialogShell.vue'
import AppSwitch from '../base/AppSwitch.vue'
import AppHelp from '../base/AppHelp.vue'

defineOptions({ name: 'SeatIndexSettingsDialog' })

defineProps({
  visible: { type: Boolean, default: false },
  excludeBackfill: { type: Boolean, default: false },
  zIndex: { type: Number, default: 10004 },
})
defineEmits(['close', 'update:excludeBackfill'])
</script>
