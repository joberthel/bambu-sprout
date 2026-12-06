<script setup lang="ts">
import type { PrinterTelemetry } from '@/composables/usePrinterWs'
import Button from '@/components/ui/Button.vue'
import Card from '@/components/ui/Card.vue'

defineProps<{
  telemetry: PrinterTelemetry
}>()

const speedOptions: Array<{ level: 1 | 2 | 3 | 4, label: string }> = [
  { level: 1, label: 'Silent' },
  { level: 2, label: 'Standard' },
  { level: 3, label: 'Sport' },
  { level: 4, label: 'Ludicrous' },
]

async function sendAction(endpoint: string, body?: Record<string, unknown>): Promise<void> {
  await fetch(endpoint, {
    method: 'POST',
    headers: body
      ? { 'content-type': 'application/json' }
      : undefined,
    body: body
      ? JSON.stringify(body)
      : undefined,
  })
}
</script>

<template>
  <Card class="space-y-4">
    <div class="flex items-center justify-between">
      <h2 class="text-sm font-semibold text-zinc-200">
        Printer Controls
      </h2>
      <div class="flex gap-2">
        <Button size="sm" variant="secondary" @click="sendAction('/api/printer/light', { mode: 'on' })">
          Light On
        </Button>
        <Button size="sm" variant="ghost" @click="sendAction('/api/printer/light', { mode: 'off' })">
          Light Off
        </Button>
      </div>
    </div>

    <div class="grid grid-cols-3 gap-2">
      <Button variant="secondary" @click="sendAction('/api/printer/pause')">
        Pause
      </Button>
      <Button @click="sendAction('/api/printer/resume')">
        Resume
      </Button>
      <Button variant="destructive" @click="sendAction('/api/printer/stop')">
        Stop
      </Button>
    </div>

    <div class="space-y-2">
      <p class="text-xs text-zinc-400">
        Print Speed
      </p>
      <div class="grid grid-cols-4 gap-2">
        <Button
          v-for="option in speedOptions"
          :key="option.level"
          size="sm"
          :variant="telemetry.speedLevel === option.level ? 'default' : 'secondary'"
          @click="sendAction('/api/printer/speed', { level: option.level })"
        >
          {{ option.label }}
        </Button>
      </div>
    </div>

    <div class="space-y-2">
      <p class="text-xs text-zinc-400">
        Axes
      </p>
      <div class="grid grid-cols-3 gap-2">
        <Button size="sm" variant="secondary" @click="sendAction('/api/printer/gcode', { gcode: 'G28\n' })">
          Home All
        </Button>
        <Button size="sm" variant="secondary" @click="sendAction('/api/printer/gcode', { gcode: 'G91\nG1 Z10 F600\nG90\n' })">
          Z +10mm
        </Button>
        <Button size="sm" variant="secondary" @click="sendAction('/api/printer/gcode', { gcode: 'G91\nG1 Z-10 F600\nG90\n' })">
          Z -10mm
        </Button>
      </div>
    </div>
  </Card>
</template>
