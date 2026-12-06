<script setup lang="ts">
import type { BadgeVariants } from '@/components/ui/badge'
import { Clock, Fan, Flame, Layers, Thermometer, Wifi, WifiOff } from '@lucide/vue'
import { computed, onBeforeUnmount, onMounted, ref } from 'vue'
import AmsStatus from '@/components/AmsStatus.vue'
import CameraFeed from '@/components/CameraFeed.vue'
import ControlDrawer from '@/components/ControlDrawer.vue'
import FileBrowser from '@/components/FileBrowser.vue'
import HmsBanner from '@/components/HmsBanner.vue'
import SlicerDrawer from '@/components/SlicerDrawer.vue'
import { Alert, AlertDescription } from '@/components/ui/alert'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Card, CardAction, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { Progress } from '@/components/ui/progress'
import { Separator } from '@/components/ui/separator'
import { TooltipProvider } from '@/components/ui/tooltip'
import { usePrinterWs } from '@/composables/usePrinterWs'

type BadgeVariant = NonNullable<BadgeVariants['variant']>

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
    case 'FAILED':
      return 'destructive'
    case 'RUNNING':
    case 'PAUSE':
    case 'PREPARE':
    case 'FINISH':
      return 'outline'
    default:
      return 'secondary'
  }
})

const gcodeStateBadgeClass = computed(() => {
  switch (telemetry.value.gcodeState) {
    case 'RUNNING':
      return 'shrink-0 border-emerald-500/30 bg-emerald-500/15 text-emerald-400'
    case 'PAUSE':
      return 'shrink-0 border-amber-500/30 bg-amber-500/15 text-amber-400'
    case 'PREPARE':
      return 'shrink-0 border-sky-500/30 bg-sky-500/15 text-sky-400'
    case 'FINISH':
      return 'shrink-0 border-teal-500/30 bg-teal-500/15 text-teal-300'
    case 'FAILED':
      return 'shrink-0 border-destructive/30'
    default:
      return 'shrink-0'
  }
})

const progressBarClass = computed(() => {
  switch (telemetry.value.gcodeState) {
    case 'PAUSE':
      return '**:data-[slot=progress-indicator]:bg-amber-400'
    case 'PREPARE':
      return '**:data-[slot=progress-indicator]:bg-sky-400'
    case 'FAILED':
      return '**:data-[slot=progress-indicator]:bg-rose-500'
    default:
      return '**:data-[slot=progress-indicator]:bg-emerald-500'
  }
})
</script>

<template>
  <TooltipProvider>
    <main class="safe-area-shell mx-auto flex min-h-dvh max-w-2xl flex-col gap-4">
      <Alert
        role="status"
        aria-live="polite"
        :class="isOffline
          ? 'items-center border-amber-500/30 bg-amber-500/10 px-3 py-2 text-amber-200'
          : 'sr-only'"
      >
        <WifiOff
          v-if="isOffline"
          class="size-3.5 text-amber-400"
          aria-hidden="true"
        />
        <AlertDescription
          v-if="isOffline"
          class="text-xs text-amber-200"
        >
          Device is offline. Live telemetry and controls will resume when connectivity returns.
        </AlertDescription>
      </Alert>

      <header class="flex flex-col gap-2.5">
        <div class="flex items-center justify-between gap-2">
          <div class="flex min-w-0 items-center gap-2">
            <h1 class="truncate text-lg font-semibold tracking-tight text-foreground">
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
              variant="outline"
              class="border-amber-500/30 bg-amber-500/15 px-2 py-0.5 text-[11px] text-amber-300"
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
          <Badge
            variant="outline"
            class="h-6 gap-1.5 bg-card/80 px-2.5 text-xs font-normal text-foreground/90"
          >
            <span
              class="h-2 w-2 rounded-full"
              :class="wsConnected
                ? 'bg-emerald-400'
                : reconnecting
                  ? 'animate-pulse bg-amber-400'
                  : 'bg-muted-foreground/50'"
            />
            <span>
              WS: {{ wsConnected ? 'Connected' : reconnecting ? 'Reconnecting' : 'Offline' }}
            </span>
          </Badge>

          <Badge
            variant="outline"
            class="h-6 gap-1.5 bg-card/80 px-2.5 text-xs font-normal transition-opacity"
            :class="wsConnected ? 'text-foreground/90' : 'text-muted-foreground opacity-70'"
          >
            <span
              class="h-2 w-2 rounded-full"
              :class="wsConnected && telemetry.connected ? 'bg-emerald-400' : 'bg-muted-foreground/50'"
            />
            <span>
              Printer: {{ !wsConnected ? 'Unknown' : telemetry.connected ? 'Connected' : 'Offline' }}
            </span>
          </Badge>

          <Button
            v-if="serverMeta.mock"
            type="button"
            variant="outline"
            size="xs"
            :disabled="togglingMockHms"
            class="rounded-full border-violet-500/30 bg-violet-500/10 px-2.5 text-violet-300 hover:bg-violet-500/20 hover:text-violet-200 focus-visible:ring-violet-400"
            @click="toggleMockHmsAlert"
          >
            {{ telemetry.hms.length > 0 ? 'Clear Sample HMS' : 'Test Sample HMS' }}
          </Button>
        </div>
      </header>

      <HmsBanner :alerts="telemetry.hms" />

      <CameraFeed
        :chamber-light-on="telemetry.chamberLightOn"
        :printer-connected="telemetry.connected && wsConnected"
        :read-only="serverMeta.readOnly"
      />

      <Card>
        <CardHeader>
          <CardDescription class="text-[11px] uppercase tracking-wider">
            Print Status
          </CardDescription>
          <CardTitle
            class="truncate text-sm font-semibold"
            :title="telemetry.jobName || 'No active job'"
          >
            {{ telemetry.jobName || 'No active job' }}
          </CardTitle>
          <CardAction>
            <Badge
              variant="secondary"
              class="shrink-0 rounded-md px-2 py-1"
            >
              {{ telemetry.stageLabel }}
            </Badge>
          </CardAction>
        </CardHeader>

        <CardContent class="space-y-3">
          <div class="space-y-1.5">
            <div class="flex items-center justify-between text-xs">
              <span class="text-muted-foreground">Progress</span>
              <span class="font-semibold tabular-nums text-foreground">{{ clampedProgress }}%</span>
            </div>
            <Progress
              :model-value="clampedProgress"
              aria-label="Print progress"
              class="h-2"
              :class="progressBarClass"
            />
          </div>

          <Separator />

          <div class="grid grid-cols-2 gap-3 text-xs">
            <div class="flex items-center gap-2">
              <Clock class="h-3.5 w-3.5 shrink-0 text-muted-foreground" />
              <div class="min-w-0">
                <p class="text-[11px] text-muted-foreground">
                  ETA
                </p>
                <p class="font-medium tabular-nums text-foreground">
                  {{ formattedEta }}
                </p>
              </div>
            </div>
            <div class="flex items-center gap-2">
              <Layers class="h-3.5 w-3.5 shrink-0 text-muted-foreground" />
              <div class="min-w-0">
                <p class="text-[11px] text-muted-foreground">
                  Layer
                </p>
                <p class="font-medium tabular-nums text-foreground">
                  {{ layerSummary }}
                </p>
              </div>
            </div>
          </div>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle class="flex items-center gap-1.5 text-sm font-semibold">
            <Thermometer class="h-4 w-4 text-muted-foreground" />
            <span>Temperatures</span>
          </CardTitle>
          <CardAction v-if="nozzleSpec">
            <span class="truncate text-[11px] text-muted-foreground">
              {{ nozzleSpec }}
            </span>
          </CardAction>
        </CardHeader>

        <CardContent>
          <div class="grid grid-cols-3 gap-2.5 text-center">
            <div class="rounded-lg border border-border/80 bg-muted/40 p-2.5">
              <p class="flex items-center justify-center gap-1 text-xs text-muted-foreground">
                <Flame class="h-3 w-3 text-orange-400" />
                <span>Nozzle</span>
              </p>
              <p class="mt-1 text-base font-semibold tabular-nums text-foreground">
                {{ telemetry.nozzleTemp.toFixed(1) }}°C
              </p>
              <p class="text-[11px] tabular-nums text-muted-foreground">
                Target {{ telemetry.nozzleTargetTemp }}°C
              </p>
            </div>

            <div class="rounded-lg border border-border/80 bg-muted/40 p-2.5">
              <p class="text-xs text-muted-foreground">
                Heatbed
              </p>
              <p class="mt-1 text-base font-semibold tabular-nums text-foreground">
                {{ telemetry.bedTemp.toFixed(1) }}°C
              </p>
              <p class="text-[11px] tabular-nums text-muted-foreground">
                Target {{ telemetry.bedTargetTemp }}°C
              </p>
            </div>

            <div class="rounded-lg border border-border/80 bg-muted/40 p-2.5">
              <p class="text-xs text-muted-foreground">
                Chamber
              </p>
              <p class="mt-1 text-base font-semibold tabular-nums text-foreground">
                {{ telemetry.chamberTemp.toFixed(1) }}°C
              </p>
              <p class="text-[11px] text-muted-foreground">
                Enclosure
              </p>
            </div>
          </div>
        </CardContent>
      </Card>

      <Card size="sm">
        <CardContent>
          <div
            class="grid gap-2 text-center"
            :class="telemetry.wifiSignal ? 'grid-cols-2 sm:grid-cols-4' : 'grid-cols-3'"
          >
            <div class="rounded-lg border border-border/70 bg-muted/35 px-2 py-2">
              <p class="flex items-center justify-center gap-1 text-[11px] text-muted-foreground">
                <Fan class="h-3 w-3 text-sky-400" />
                <span>Cooling</span>
              </p>
              <p class="mt-0.5 text-sm font-semibold tabular-nums text-foreground">
                {{ telemetry.coolingFanSpeed }}%
              </p>
            </div>

            <div class="rounded-lg border border-border/70 bg-muted/35 px-2 py-2">
              <p class="flex items-center justify-center gap-1 text-[11px] text-muted-foreground">
                <Fan class="h-3 w-3 text-muted-foreground" />
                <span>Aux</span>
              </p>
              <p class="mt-0.5 text-sm font-semibold tabular-nums text-foreground">
                {{ telemetry.auxFanSpeed }}%
              </p>
            </div>

            <div class="rounded-lg border border-border/70 bg-muted/35 px-2 py-2">
              <p class="flex items-center justify-center gap-1 text-[11px] text-muted-foreground">
                <Fan class="h-3 w-3 text-muted-foreground" />
                <span>Chamber</span>
              </p>
              <p class="mt-0.5 text-sm font-semibold tabular-nums text-foreground">
                {{ telemetry.chamberFanSpeed }}%
              </p>
            </div>

            <div
              v-if="telemetry.wifiSignal"
              class="rounded-lg border border-border/70 bg-muted/35 px-2 py-2"
            >
              <p class="flex items-center justify-center gap-1 text-[11px] text-muted-foreground">
                <Wifi class="h-3 w-3 text-emerald-400" />
                <span>Wi-Fi</span>
              </p>
              <p class="mt-0.5 truncate text-sm font-semibold tabular-nums text-foreground">
                {{ telemetry.wifiSignal }}
              </p>
            </div>
          </div>
        </CardContent>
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
  </TooltipProvider>
</template>
