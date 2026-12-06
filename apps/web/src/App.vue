<script setup lang="ts">
import type { BadgeVariant } from '@/components/ui/Badge.vue'
import { Clock, Fan, Flame, Layers, Thermometer, Wifi, WifiOff } from '@lucide/vue'
import { computed, onBeforeUnmount, onMounted, ref } from 'vue'
import AmsStatus from '@/components/AmsStatus.vue'
import CameraFeed from '@/components/CameraFeed.vue'
import ControlDrawer from '@/components/ControlDrawer.vue'
import FileBrowser from '@/components/FileBrowser.vue'
import HmsBanner from '@/components/HmsBanner.vue'
import SlicerDrawer from '@/components/SlicerDrawer.vue'
import Badge from '@/components/ui/Badge.vue'
import Card from '@/components/ui/Card.vue'
import Progress from '@/components/ui/Progress.vue'
import { usePrinterWs } from '@/composables/usePrinterWs'

const { telemetry, wsConnected, reconnecting, serverMeta } = usePrinterWs()
const fileBrowserRef = ref<InstanceType<typeof FileBrowser> | null>(null)
const togglingMockHms = ref(false)
const isOffline = ref(typeof navigator !== 'undefined' && !navigator.onLine)

function handleOnline(): void {
  isOffline.value = false
}

function handleOffline(): void {
  isOffline.value = true
}

onMounted(() => {
  isOffline.value = !navigator.onLine
  window.addEventListener('online', handleOnline)
  window.addEventListener('offline', handleOffline)
})

onBeforeUnmount(() => {
  window.removeEventListener('online', handleOnline)
  window.removeEventListener('offline', handleOffline)
})

async function toggleMockHmsAlert(): Promise<void> {
  if (!serverMeta.value.mock || togglingMockHms.value)
    return
  togglingMockHms.value = true
  try {
    await fetch('/api/mock/hms', { method: 'POST' })
  }
  catch {
    // Ignore transient dev toggle network errors
  }
  finally {
    togglingMockHms.value = false
  }
}

const clampedProgress = computed(() =>
  Math.max(0, Math.min(100, Math.round(telemetry.value.progressPercent))),
)

const formattedEta = computed(() => {
  const minutes = Math.round(telemetry.value.remainingMinutes)
  if (minutes <= 0)
    return '--'
  const hours = Math.floor(minutes / 60)
  const mins = minutes % 60
  if (hours > 0) {
    return mins > 0
      ? `${hours}h ${mins}m`
      : `${hours}h`
  }
  return `${mins}m`
})

const layerSummary = computed(() => {
  if (telemetry.value.totalLayerNum <= 0)
    return '--'
  return `${telemetry.value.layerNum} / ${telemetry.value.totalLayerNum}`
})

const nozzleSpec = computed(() => {
  const diameter = telemetry.value.nozzleDiameter.trim()
  const rawType = telemetry.value.nozzleType.trim()
  const formattedType = rawType
    ? rawType
        .split('_')
        .filter(Boolean)
        .map(part => part.charAt(0).toUpperCase() + part.slice(1))
        .join(' ')
    : ''

  if (diameter && formattedType)
    return `${diameter}mm ${formattedType}`
  if (diameter)
    return `${diameter}mm`
  return formattedType
})

const gcodeStateBadgeVariant = computed<BadgeVariant>(() => {
  switch (telemetry.value.gcodeState) {
    case 'RUNNING':
      return 'success'
    case 'PAUSE':
      return 'warning'
    case 'FAILED':
      return 'destructive'
    default:
      return 'secondary'
  }
})

const gcodeStateBadgeClass = computed(() => {
  switch (telemetry.value.gcodeState) {
    case 'PREPARE':
      return 'shrink-0 border-sky-500/30 bg-sky-500/15 text-sky-400'
    case 'FINISH':
      return 'shrink-0 border-teal-500/30 bg-teal-500/15 text-teal-300'
    default:
      return 'shrink-0'
  }
})

const progressBarClass = computed(() => {
  switch (telemetry.value.gcodeState) {
    case 'PAUSE':
      return 'bg-amber-400'
    case 'PREPARE':
      return 'bg-sky-400'
    case 'FAILED':
      return 'bg-rose-500'
    default:
      return 'bg-emerald-500'
  }
})
</script>

<template>
  <main class="safe-area-shell mx-auto flex min-h-dvh max-w-2xl flex-col gap-4">
    <div
      role="status"
      aria-live="polite"
      :class="isOffline
        ? 'flex items-center gap-2 rounded-lg border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-xs text-amber-200'
        : 'sr-only'"
    >
      <template v-if="isOffline">
        <WifiOff
          class="h-3.5 w-3.5 shrink-0 text-amber-400"
          aria-hidden="true"
        />
        <span>Device is offline. Live telemetry and controls will resume when connectivity returns.</span>
      </template>
    </div>

    <header class="flex flex-col gap-2.5">
      <div class="flex items-center justify-between gap-2">
        <div class="flex min-w-0 items-center gap-2">
          <h1 class="truncate text-lg font-semibold tracking-tight text-white">
            Bambu Sprout
          </h1>
          <Badge
            v-if="serverMeta.mock"
            variant="outline"
            class="border-violet-500/30 bg-violet-500/15 px-2 py-0.5 text-[11px] text-violet-300"
          >
            Mock
          </Badge>
          <Badge
            v-if="serverMeta.readOnly"
            variant="warning"
            class="px-2 py-0.5 text-[11px]"
          >
            Read-Only
          </Badge>
        </div>

        <Badge
          :variant="gcodeStateBadgeVariant"
          :class="gcodeStateBadgeClass"
        >
          {{ telemetry.gcodeState }}
        </Badge>
      </div>

      <div class="flex flex-wrap items-center gap-2 text-xs">
        <span
          class="inline-flex items-center gap-1.5 rounded-full border border-zinc-800 bg-zinc-900/80 px-2.5 py-1 text-zinc-300"
        >
          <span
            class="h-2 w-2 rounded-full"
            :class="wsConnected
              ? 'bg-emerald-400'
              : reconnecting
                ? 'animate-pulse bg-amber-400'
                : 'bg-zinc-600'"
          />
          <span>
            WS: {{ wsConnected ? 'Connected' : reconnecting ? 'Reconnecting' : 'Offline' }}
          </span>
        </span>

        <span
          class="inline-flex items-center gap-1.5 rounded-full border border-zinc-800 bg-zinc-900/80 px-2.5 py-1 transition-opacity"
          :class="wsConnected ? 'text-zinc-300' : 'text-zinc-500 opacity-70'"
        >
          <span
            class="h-2 w-2 rounded-full"
            :class="wsConnected && telemetry.connected ? 'bg-emerald-400' : 'bg-zinc-600'"
          />
          <span>
            Printer: {{ !wsConnected ? 'Unknown' : telemetry.connected ? 'Connected' : 'Offline' }}
          </span>
        </span>

        <button
          v-if="serverMeta.mock"
          type="button"
          :disabled="togglingMockHms"
          class="inline-flex items-center gap-1.5 rounded-full border border-violet-500/30 bg-violet-500/10 px-2.5 py-1 text-violet-300 transition-colors hover:bg-violet-500/20 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-violet-400 disabled:opacity-50"
          @click="toggleMockHmsAlert"
        >
          {{ telemetry.hms.length > 0 ? 'Clear Sample HMS' : 'Test Sample HMS' }}
        </button>
      </div>
    </header>

    <HmsBanner :alerts="telemetry.hms" />

    <CameraFeed
      :chamber-light-on="telemetry.chamberLightOn"
      :printer-connected="telemetry.connected && wsConnected"
      :read-only="serverMeta.readOnly"
    />

    <Card class="space-y-3">
      <div class="flex items-start justify-between gap-3">
        <div class="min-w-0">
          <p class="text-[11px] uppercase tracking-wider text-zinc-500">
            Print Status
          </p>
          <h2
            class="truncate text-sm font-semibold text-zinc-100"
            :title="telemetry.jobName || 'No active job'"
          >
            {{ telemetry.jobName || 'No active job' }}
          </h2>
        </div>
        <Badge
          variant="secondary"
          class="shrink-0 rounded-md px-2 py-1"
        >
          {{ telemetry.stageLabel }}
        </Badge>
      </div>

      <div class="space-y-1.5">
        <div class="flex items-center justify-between text-xs">
          <span class="text-zinc-400">Progress</span>
          <span class="font-semibold tabular-nums text-zinc-100">{{ clampedProgress }}%</span>
        </div>
        <Progress
          :model-value="clampedProgress"
          aria-label="Print progress"
          :indicator-class="progressBarClass"
        />
      </div>

      <div class="grid grid-cols-2 gap-3 border-t border-zinc-800/80 pt-3 text-xs">
        <div class="flex items-center gap-2">
          <Clock class="h-3.5 w-3.5 shrink-0 text-zinc-400" />
          <div class="min-w-0">
            <p class="text-[11px] text-zinc-500">
              ETA
            </p>
            <p class="font-medium tabular-nums text-zinc-200">
              {{ formattedEta }}
            </p>
          </div>
        </div>
        <div class="flex items-center gap-2">
          <Layers class="h-3.5 w-3.5 shrink-0 text-zinc-400" />
          <div class="min-w-0">
            <p class="text-[11px] text-zinc-500">
              Layer
            </p>
            <p class="font-medium tabular-nums text-zinc-200">
              {{ layerSummary }}
            </p>
          </div>
        </div>
      </div>
    </Card>

    <Card class="space-y-3">
      <div class="flex items-center justify-between gap-2">
        <h2 class="flex items-center gap-1.5 text-sm font-semibold text-zinc-200">
          <Thermometer class="h-4 w-4 text-zinc-400" />
          <span>Temperatures</span>
        </h2>
        <span
          v-if="nozzleSpec"
          class="truncate text-[11px] text-zinc-400"
        >
          {{ nozzleSpec }}
        </span>
      </div>

      <div class="grid grid-cols-3 gap-2.5 text-center">
        <div class="rounded-lg border border-zinc-800/80 bg-zinc-950/60 p-2.5">
          <p class="flex items-center justify-center gap-1 text-xs text-zinc-400">
            <Flame class="h-3 w-3 text-orange-400" />
            <span>Nozzle</span>
          </p>
          <p class="mt-1 text-base font-semibold tabular-nums text-zinc-100">
            {{ telemetry.nozzleTemp.toFixed(1) }}°C
          </p>
          <p class="text-[11px] tabular-nums text-zinc-500">
            Target {{ telemetry.nozzleTargetTemp }}°C
          </p>
        </div>

        <div class="rounded-lg border border-zinc-800/80 bg-zinc-950/60 p-2.5">
          <p class="text-xs text-zinc-400">
            Heatbed
          </p>
          <p class="mt-1 text-base font-semibold tabular-nums text-zinc-100">
            {{ telemetry.bedTemp.toFixed(1) }}°C
          </p>
          <p class="text-[11px] tabular-nums text-zinc-500">
            Target {{ telemetry.bedTargetTemp }}°C
          </p>
        </div>

        <div class="rounded-lg border border-zinc-800/80 bg-zinc-950/60 p-2.5">
          <p class="text-xs text-zinc-400">
            Chamber
          </p>
          <p class="mt-1 text-base font-semibold tabular-nums text-zinc-100">
            {{ telemetry.chamberTemp.toFixed(1) }}°C
          </p>
          <p class="text-[11px] text-zinc-500">
            Enclosure
          </p>
        </div>
      </div>
    </Card>

    <Card class="p-3">
      <div
        class="grid gap-2 text-center"
        :class="telemetry.wifiSignal ? 'grid-cols-2 sm:grid-cols-4' : 'grid-cols-3'"
      >
        <div class="rounded-lg border border-zinc-800/70 bg-zinc-950/50 px-2 py-2">
          <p class="flex items-center justify-center gap-1 text-[11px] text-zinc-400">
            <Fan class="h-3 w-3 text-sky-400" />
            <span>Cooling</span>
          </p>
          <p class="mt-0.5 text-sm font-semibold tabular-nums text-zinc-100">
            {{ telemetry.coolingFanSpeed }}%
          </p>
        </div>

        <div class="rounded-lg border border-zinc-800/70 bg-zinc-950/50 px-2 py-2">
          <p class="flex items-center justify-center gap-1 text-[11px] text-zinc-400">
            <Fan class="h-3 w-3 text-zinc-400" />
            <span>Aux</span>
          </p>
          <p class="mt-0.5 text-sm font-semibold tabular-nums text-zinc-100">
            {{ telemetry.auxFanSpeed }}%
          </p>
        </div>

        <div class="rounded-lg border border-zinc-800/70 bg-zinc-950/50 px-2 py-2">
          <p class="flex items-center justify-center gap-1 text-[11px] text-zinc-400">
            <Fan class="h-3 w-3 text-zinc-400" />
            <span>Chamber</span>
          </p>
          <p class="mt-0.5 text-sm font-semibold tabular-nums text-zinc-100">
            {{ telemetry.chamberFanSpeed }}%
          </p>
        </div>

        <div
          v-if="telemetry.wifiSignal"
          class="rounded-lg border border-zinc-800/70 bg-zinc-950/50 px-2 py-2"
        >
          <p class="flex items-center justify-center gap-1 text-[11px] text-zinc-400">
            <Wifi class="h-3 w-3 text-emerald-400" />
            <span>Wi-Fi</span>
          </p>
          <p class="mt-0.5 truncate text-sm font-semibold tabular-nums text-zinc-100">
            {{ telemetry.wifiSignal }}
          </p>
        </div>
      </div>
    </Card>

    <ControlDrawer
      :telemetry="telemetry"
      :printer-connected="telemetry.connected && wsConnected"
      :read-only="serverMeta.readOnly"
    />
    <AmsStatus
      :units="telemetry.ams"
      :active-tray-id="telemetry.activeTrayId"
      :external-spool="telemetry.externalSpool"
    />
    <SlicerDrawer
      :gcode-state="telemetry.gcodeState"
      :printer-connected="telemetry.connected && wsConnected"
      :read-only="serverMeta.readOnly"
      :has-ams="telemetry.ams.length > 0"
      :nozzle-diameter="telemetry.nozzleDiameter"
      :storage="telemetry.storage"
      @uploaded="fileBrowserRef?.refresh()"
    />
    <FileBrowser
      ref="fileBrowserRef"
      :gcode-state="telemetry.gcodeState"
      :printer-connected="telemetry.connected && wsConnected"
      :read-only="serverMeta.readOnly"
      :has-ams="telemetry.ams.length > 0"
      :storage="telemetry.storage"
    />
  </main>
</template>
