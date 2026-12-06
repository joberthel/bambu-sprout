<script setup lang="ts">
import AmsStatus from '@/components/AmsStatus.vue'
import CameraFeed from '@/components/CameraFeed.vue'
import ControlDrawer from '@/components/ControlDrawer.vue'
import FileBrowser from '@/components/FileBrowser.vue'
import Card from '@/components/ui/Card.vue'
import { usePrinterWs } from '@/composables/usePrinterWs'

const { telemetry, wsConnected } = usePrinterWs()
</script>

<template>
  <main class="mx-auto flex min-h-screen max-w-2xl flex-col gap-4 px-4 py-5">
    <header class="flex items-center justify-between">
      <div>
        <h1 class="text-lg font-semibold tracking-tight text-white">
          Bambu Sprout
        </h1>
        <p class="text-xs text-zinc-400">
          LAN Mode Dashboard
        </p>
      </div>
      <span
        class="rounded-full px-2.5 py-1 text-xs font-medium"
        :class="telemetry.connected && wsConnected
          ? 'bg-emerald-500/15 text-emerald-400'
          : 'bg-zinc-800 text-zinc-400'"
      >
        {{ telemetry.connected && wsConnected ? telemetry.gcodeState : 'Offline' }}
      </span>
    </header>

    <CameraFeed />

    <Card class="grid grid-cols-3 gap-3 text-center">
      <div>
        <p class="text-xs text-zinc-400">
          Nozzle
        </p>
        <p class="text-base font-semibold text-zinc-100">
          {{ telemetry.nozzleTemp.toFixed(1) }}°C
        </p>
        <p class="text-[11px] text-zinc-500">
          Target {{ telemetry.nozzleTargetTemp }}°C
        </p>
      </div>
      <div>
        <p class="text-xs text-zinc-400">
          Heatbed
        </p>
        <p class="text-base font-semibold text-zinc-100">
          {{ telemetry.bedTemp.toFixed(1) }}°C
        </p>
        <p class="text-[11px] text-zinc-500">
          Target {{ telemetry.bedTargetTemp }}°C
        </p>
      </div>
      <div>
        <p class="text-xs text-zinc-400">
          Progress
        </p>
        <p class="text-base font-semibold text-zinc-100">
          {{ telemetry.progressPercent }}%
        </p>
        <p class="text-[11px] text-zinc-500">
          Layer {{ telemetry.layerNum }}/{{ telemetry.totalLayerNum }}
        </p>
      </div>
    </Card>

    <ControlDrawer :telemetry="telemetry" />
    <AmsStatus :units="telemetry.ams" />
    <FileBrowser />
  </main>
</template>
