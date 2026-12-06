<script setup lang="ts">
import type { AmsUnitState } from '@/composables/usePrinterWs'
import Card from '@/components/ui/Card.vue'

defineProps<{
  units: AmsUnitState[]
}>()

function formatSwatch(hex?: string): string {
  if (!hex)
    return '#3f3f46'
  const clean = hex.replace(/^#/, '').slice(0, 6)
  return `#${clean}`
}
</script>

<template>
  <Card class="space-y-3">
    <h2 class="text-sm font-semibold text-zinc-200">
      AMS Filament Status
    </h2>

    <p v-if="units.length === 0" class="text-xs text-zinc-400">
      No AMS telemetry received yet.
    </p>

    <div v-for="unit in units" :key="unit.id" class="space-y-2">
      <div class="flex items-center justify-between text-xs text-zinc-400">
        <span>AMS #{{ Number(unit.id) + 1 }}</span>
        <span v-if="unit.humidity">Humidity Level: {{ unit.humidity }}/5</span>
      </div>
      <div class="grid grid-cols-4 gap-2">
        <div
          v-for="tray in unit.trays"
          :key="tray.id"
          class="flex flex-col items-center gap-1 rounded-lg border border-zinc-800 bg-zinc-950/60 p-2 text-center"
        >
          <span
            class="h-5 w-5 rounded-full border border-zinc-700"
            :style="{ backgroundColor: formatSwatch(tray.trayColor) }"
          />
          <span class="text-xs font-medium text-zinc-200">
            {{ tray.trayType || 'Empty' }}
          </span>
          <span v-if="tray.remain !== undefined" class="text-[11px] text-zinc-400">
            {{ tray.remain }}%
          </span>
        </div>
      </div>
    </div>
  </Card>
</template>
