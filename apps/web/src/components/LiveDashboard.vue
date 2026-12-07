<script setup lang="ts">
import type { AmsTrayState, PrinterTelemetry } from '@/composables/usePrinterWs'
import type { PrintSpeedLevel } from '@/lib/printerApi'
import {
  CheckCircle2,
  ChevronRight,
  Clock,
  Disc3,
  Fan,
  FolderOpen,
  Gauge,
  Layers,
  Pause,
  Play,
  Printer,
  Scissors,
  SlidersHorizontal,
  Square,
  Thermometer,
} from '@lucide/vue'
import { computed, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import CameraFeed from '@/components/CameraFeed.vue'
import TemperaturePillPopover from '@/components/TemperaturePillPopover.vue'
import {
  AlertDialog,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import {
  Card,
  CardAction,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from '@/components/ui/card'
import {
  Empty,
  EmptyContent,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from '@/components/ui/empty'
import { Progress } from '@/components/ui/progress'
import { Separator } from '@/components/ui/separator'
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group'
import {
  pausePrint,
  resumePrint,
  setPrintSpeed,
  SPEED_OPTIONS,
  stopPrint,
} from '@/lib/printerApi'

const props = withDefaults(defineProps<{
  telemetry: PrinterTelemetry
  printerConnected: boolean
  readOnly?: boolean
}>(), {
  readOnly: false,
})

const emit = defineEmits<{
  navigate: [tab: 'slice' | 'files' | 'control']
}>()

const { t } = useI18n()

const ACTIVE_STATES = new Set([
  'RUNNING',
  'PREPARE',
  'PAUSE',
  'FAILED',
])
const STRICT_HEX_COLOR_RE = /^[0-9a-f]{6}(?:[0-9a-f]{2})?$/i

const pendingAction = ref<'pause' | 'resume' | 'stop' | 'speed' | null>(null)
const stopDialogOpen = ref(false)

const isActiveMode = computed(() =>
  ACTIVE_STATES.has(props.telemetry.gcodeState),
)

const isRunningOrPreparing = computed(() =>
  props.telemetry.gcodeState === 'RUNNING' || props.telemetry.gcodeState === 'PREPARE',
)

const isPaused = computed(() =>
  props.telemetry.gcodeState === 'PAUSE',
)

const canPauseOrResume = computed(() =>
  isRunningOrPreparing.value || isPaused.value,
)

const controlsDisabled = computed(() =>
  !props.printerConnected || props.readOnly || pendingAction.value !== null,
)

const clampedProgress = computed(() =>
  Math.max(0, Math.min(100, Math.round(props.telemetry.progressPercent))),
)

const formattedEta = computed(() => {
  const minutes = Math.round(props.telemetry.remainingMinutes)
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
  if (props.telemetry.totalLayerNum <= 0)
    return '--'
  return `${props.telemetry.layerNum} / ${props.telemetry.totalLayerNum}`
})

const nozzleSpec = computed(() => {
  const diameter = props.telemetry.nozzleDiameter.trim()
  const rawType = props.telemetry.nozzleType.trim()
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

const progressBarClass = computed(() => {
  switch (props.telemetry.gcodeState) {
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

function normalizeHex(raw?: string): string | null {
  if (!raw)
    return null
  const stripped = raw.trim().replace(/^#/, '')
  if (!STRICT_HEX_COLOR_RE.test(stripped))
    return null
  return `#${stripped.slice(0, 6).toUpperCase()}`
}

function formatTrayName(tray: AmsTrayState): string {
  return tray.traySubBrands?.trim() || tray.trayType?.trim() || t('common.status.empty')
}

function isTrayPopulated(tray: AmsTrayState): boolean {
  return Boolean(tray.trayType?.trim() || tray.traySubBrands?.trim())
}

interface ActiveFilamentInfo {
  slotLabel: string
  material: string
  colorHex: string | null
  remain: number | null
}

const activeFilament = computed<ActiveFilamentInfo | null>(() => {
  const activeId = props.telemetry.activeTrayId
  if (activeId) {
    for (const unit of props.telemetry.ams) {
      const unitIndex = Number.parseInt(unit.id, 10)
      const unitLetter = Number.isSafeInteger(unitIndex) && unitIndex >= 0
        ? String.fromCharCode(65 + (unitIndex % 26))
        : unit.id
      const tray = unit.trays.find(t => t.id === activeId)
      if (tray && isTrayPopulated(tray)) {
        const slotIndex = Number.parseInt(tray.id, 10)
        const slotNum = Number.isSafeInteger(slotIndex)
          ? (slotIndex % 4) + 1
          : tray.id
        return {
          slotLabel: `${unitLetter}${slotNum}`,
          material: formatTrayName(tray),
          colorHex: normalizeHex(tray.trayColor),
          remain: typeof tray.remain === 'number' && tray.remain >= 0
            ? tray.remain
            : null,
        }
      }
    }
  }

  const ext = props.telemetry.externalSpool
  if (ext && isTrayPopulated(ext)) {
    return {
      slotLabel: t('dashboard.amsOverview.externalShort'),
      material: formatTrayName(ext),
      colorHex: normalizeHex(ext.trayColor),
      remain: typeof ext.remain === 'number' && ext.remain >= 0
        ? ext.remain
        : null,
    }
  }

  return null
})

watch(
  () => isActiveMode.value && props.printerConnected && !props.readOnly,
  (canStop) => {
    if (!canStop && stopDialogOpen.value && pendingAction.value !== 'stop')
      stopDialogOpen.value = false
  },
)

async function handlePauseResume(): Promise<void> {
  if (controlsDisabled.value || !canPauseOrResume.value)
    return
  if (isRunningOrPreparing.value) {
    pendingAction.value = 'pause'
    try {
      await pausePrint()
    }
    finally {
      pendingAction.value = null
    }
  }
  else if (isPaused.value) {
    pendingAction.value = 'resume'
    try {
      await resumePrint()
    }
    finally {
      pendingAction.value = null
    }
  }
}

async function confirmStop(): Promise<void> {
  if (controlsDisabled.value || !isActiveMode.value)
    return
  pendingAction.value = 'stop'
  try {
    const ok = await stopPrint()
    if (ok)
      stopDialogOpen.value = false
  }
  finally {
    pendingAction.value = null
  }
}

async function handleSpeedChange(level: PrintSpeedLevel): Promise<void> {
  if (controlsDisabled.value)
    return
  pendingAction.value = 'speed'
  try {
    await setPrintSpeed(level)
  }
  finally {
    pendingAction.value = null
  }
}
</script>

<template>
  <div class="space-y-4">
    <!-- Top 2-column grid: Camera + Status-Adaptive HUD or Ready Hub -->
    <div class="grid grid-cols-1 gap-4 lg:grid-cols-12 lg:items-stretch">
      <div class="lg:col-span-7">
        <CameraFeed
          :chamber-light-on="telemetry.chamberLightOn"
          :printer-connected="printerConnected"
          :read-only="readOnly"
        />
      </div>

      <!-- ACTIVE PRINT HUD -->
      <div
        v-if="isActiveMode"
        class="lg:col-span-5"
      >
        <Card class="flex h-full flex-col justify-between">
          <CardHeader>
            <CardDescription class="text-[11px] uppercase tracking-wider">
              {{ t('dashboard.activeJob.heading') }}
            </CardDescription>
            <CardTitle
              class="truncate text-base font-semibold"
              :title="telemetry.jobName || t('dashboard.activeJob.fallbackTitle')"
            >
              {{ telemetry.jobName || t('dashboard.activeJob.fallbackTitle') }}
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

          <CardContent class="flex flex-1 flex-col justify-between gap-4">
            <div class="space-y-3">
              <div class="space-y-1.5">
                <div class="flex items-center justify-between text-xs">
                  <span class="text-muted-foreground">{{ t('dashboard.activeJob.progress') }}</span>
                  <span class="font-semibold tabular-nums text-foreground">{{ clampedProgress }}%</span>
                </div>
                <Progress
                  :model-value="clampedProgress"
                  :aria-label="t('dashboard.activeJob.progressAriaLabel')"
                  class="h-2.5"
                  :class="progressBarClass"
                />
              </div>

              <div class="grid grid-cols-2 gap-3 rounded-lg border border-border/70 bg-muted/35 p-2.5 text-xs">
                <div class="flex items-center gap-2">
                  <Clock class="size-3.5 shrink-0 text-muted-foreground" />
                  <div class="min-w-0">
                    <p class="text-[11px] text-muted-foreground">
                      {{ t('dashboard.activeJob.eta') }}
                    </p>
                    <p class="font-medium tabular-nums text-foreground">
                      {{ formattedEta }}
                    </p>
                  </div>
                </div>
                <div class="flex items-center gap-2">
                  <Layers class="size-3.5 shrink-0 text-muted-foreground" />
                  <div class="min-w-0">
                    <p class="text-[11px] text-muted-foreground">
                      {{ t('dashboard.activeJob.layer') }}
                    </p>
                    <p class="font-medium tabular-nums text-foreground">
                      {{ layerSummary }}
                    </p>
                  </div>
                </div>
              </div>
            </div>

            <div class="space-y-3">
              <Separator />

              <div class="grid grid-cols-2 gap-2">
                <Button
                  v-if="canPauseOrResume"
                  :variant="isPaused ? 'default' : 'secondary'"
                  :disabled="controlsDisabled"
                  class="h-10 gap-2"
                  @click="handlePauseResume"
                >
                  <Pause
                    v-if="isRunningOrPreparing"
                    class="size-4"
                  />
                  <Play
                    v-else
                    class="size-4"
                  />
                  <span>
                    {{ pendingAction === 'pause'
                      ? t('dashboard.activeJob.pausing')
                      : pendingAction === 'resume'
                        ? t('dashboard.activeJob.resuming')
                        : isPaused
                          ? t('common.actions.resume')
                          : t('common.actions.pause') }}
                  </span>
                </Button>

                <Button
                  variant="destructive"
                  :disabled="controlsDisabled"
                  class="h-10 gap-2"
                  :class="canPauseOrResume ? '' : 'col-span-2'"
                  @click="stopDialogOpen = true"
                >
                  <Square class="size-3.5" />
                  <span>{{ t('common.actions.stop') }}</span>
                </Button>
              </div>

              <div class="space-y-1.5">
                <p class="flex items-center gap-1.5 text-[11px] text-muted-foreground">
                  <Gauge class="size-3.5" />
                  <span>{{ t('dashboard.activeJob.printSpeed') }}</span>
                </p>
                <ToggleGroup
                  type="single"
                  variant="outline"
                  :spacing="1"
                  :model-value="String(telemetry.speedLevel)"
                  :disabled="controlsDisabled"
                  :aria-label="t('dashboard.activeJob.printSpeedAriaLabel')"
                  class="grid w-full grid-cols-4 gap-1.5"
                  @update:model-value="(v) => { if (v) handleSpeedChange(Number(v) as PrintSpeedLevel) }"
                >
                  <ToggleGroupItem
                    v-for="option in SPEED_OPTIONS"
                    :key="option.level"
                    :value="String(option.level)"
                    class="h-8 w-full border-border bg-secondary/40 px-1.5 text-xs text-foreground hover:bg-secondary data-[state=on]:border-primary data-[state=on]:bg-primary data-[state=on]:text-primary-foreground"
                  >
                    {{ t(option.labelKey) }}
                  </ToggleGroupItem>
                </ToggleGroup>
              </div>
            </div>
          </CardContent>
        </Card>
      </div>

      <!-- IDLE / READY-STATE ACTION HUB -->
      <div
        v-else
        class="lg:col-span-5"
      >
        <Empty class="h-full gap-4 border border-border bg-card p-4 sm:p-6">
          <EmptyHeader class="gap-1.5">
            <EmptyMedia variant="icon" class="mb-0.5">
              <CheckCircle2
                v-if="telemetry.gcodeState === 'FINISH'"
                class="size-5 text-emerald-400"
              />
              <Printer
                v-else
                class="size-5 text-primary"
              />
            </EmptyMedia>
            <EmptyTitle>
              {{ telemetry.gcodeState === 'FINISH' ? t('dashboard.idleHub.printFinished') : t('dashboard.idleHub.printerReady') }}
            </EmptyTitle>
          </EmptyHeader>

          <EmptyContent class="w-full max-w-none gap-2.5">
            <Button
              type="button"
              class="h-11 w-full justify-between px-4 text-sm font-medium"
              @click="emit('navigate', 'slice')"
            >
              <span class="flex items-center gap-2.5">
                <Scissors class="size-4 shrink-0" />
                <span>{{ t('dashboard.idleHub.sliceAndPrint') }}</span>
              </span>
              <ChevronRight class="size-4 shrink-0 opacity-75" />
            </Button>

            <div class="grid w-full grid-cols-2 gap-2">
              <Button
                type="button"
                variant="secondary"
                class="h-11 w-full justify-center gap-2 px-3 text-xs font-medium"
                @click="emit('navigate', 'files')"
              >
                <FolderOpen class="size-4 shrink-0" />
                <span class="truncate">{{ t('dashboard.idleHub.printFile') }}</span>
              </Button>

              <Button
                type="button"
                variant="outline"
                class="h-11 w-full justify-center gap-2 px-3 text-xs font-medium"
                @click="emit('navigate', 'control')"
              >
                <SlidersHorizontal class="size-4 shrink-0" />
                <span class="truncate">{{ t('dashboard.idleHub.controls') }}</span>
              </Button>
            </div>
          </EmptyContent>
        </Empty>
      </div>
    </div>

    <!-- Interactive Temperature Pills + Chamber -->
    <div class="grid grid-cols-2 gap-2.5 sm:grid-cols-3">
      <TemperaturePillPopover
        target="nozzle"
        :label="t('dashboard.temperatures.nozzle')"
        :current-temp="telemetry.nozzleTemp"
        :target-temp="telemetry.nozzleTargetTemp"
        :disabled="!printerConnected || readOnly"
        :subtitle="nozzleSpec"
      />

      <TemperaturePillPopover
        target="bed"
        :label="t('dashboard.temperatures.heatbed')"
        :current-temp="telemetry.bedTemp"
        :target-temp="telemetry.bedTargetTemp"
        :disabled="!printerConnected || readOnly"
      />

      <div class="col-span-2 flex flex-col justify-between gap-1 rounded-xl border border-border/80 bg-card/80 px-3 py-2.5 sm:col-span-1">
        <span class="flex items-center gap-1.5 text-xs font-medium text-muted-foreground">
          <Thermometer class="size-3.5 text-muted-foreground" />
          <span>{{ t('dashboard.temperatures.chamber') }}</span>
        </span>
        <div class="flex items-baseline justify-between gap-2">
          <span class="text-base font-semibold tabular-nums text-foreground">
            {{ telemetry.chamberTemp.toFixed(1) }}°C
          </span>
          <span class="text-[11px] text-muted-foreground">
            {{ t('dashboard.temperatures.enclosure') }}
          </span>
        </div>
      </div>
    </div>

    <!-- Active Print: Fans + Active Filament Chip -->
    <div
      v-if="isActiveMode"
      class="flex flex-wrap items-center justify-between gap-2.5 rounded-xl border border-border/80 bg-card/80 px-3.5 py-2.5"
    >
      <div class="flex flex-wrap items-center gap-3 text-xs">
        <span class="flex items-center gap-1.5 text-muted-foreground">
          <Fan class="size-3.5 text-sky-400" />
          <span>{{ t('dashboard.fans.cooling') }}</span>
          <span class="font-semibold tabular-nums text-foreground">{{ telemetry.coolingFanSpeed }}%</span>
        </span>
        <span class="flex items-center gap-1.5 text-muted-foreground">
          <Fan class="size-3.5" />
          <span>{{ t('dashboard.fans.aux') }}</span>
          <span class="font-semibold tabular-nums text-foreground">{{ telemetry.auxFanSpeed }}%</span>
        </span>
        <span class="flex items-center gap-1.5 text-muted-foreground">
          <Fan class="size-3.5" />
          <span>{{ t('dashboard.fans.chamber') }}</span>
          <span class="font-semibold tabular-nums text-foreground">{{ telemetry.chamberFanSpeed }}%</span>
        </span>
      </div>

      <Badge
        v-if="activeFilament"
        variant="secondary"
        class="h-7 gap-2 px-2.5 text-xs font-medium"
      >
        <span
          class="size-2.5 shrink-0 rounded-full border border-white/20"
          :style="activeFilament.colorHex ? { backgroundColor: activeFilament.colorHex } : undefined"
        />
        <span>{{ activeFilament.slotLabel }} · {{ activeFilament.material }}</span>
        <span
          v-if="activeFilament.remain !== null"
          class="tabular-nums text-muted-foreground"
        >
          {{ activeFilament.remain }}%
        </span>
      </Badge>
    </div>

    <!-- Idle Mode: Compact AMS Overview -->
    <Card
      v-else
      size="sm"
    >
      <CardHeader class="pb-2">
        <CardTitle class="flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wider text-muted-foreground">
          <Disc3 class="size-3.5 text-primary" />
          <span>{{ t('dashboard.amsOverview.title') }}</span>
        </CardTitle>
        <CardAction>
          <Button
            type="button"
            variant="ghost"
            size="xs"
            class="h-7 text-xs text-muted-foreground hover:text-foreground"
            @click="emit('navigate', 'control')"
          >
            {{ t('common.actions.details') }}
          </Button>
        </CardAction>
      </CardHeader>
      <CardContent>
        <div
          v-if="telemetry.ams.length > 0 || telemetry.externalSpool"
          class="flex flex-wrap items-center gap-2"
        >
          <template
            v-for="unit in telemetry.ams"
            :key="unit.id"
          >
            <div
              v-for="(tray, idx) in unit.trays"
              :key="`${unit.id}-${tray.id}`"
              class="flex items-center gap-2 rounded-lg border px-2.5 py-1.5 text-xs"
              :class="telemetry.activeTrayId === tray.id
                ? 'border-primary/50 bg-primary/10 text-foreground'
                : 'border-border/70 bg-muted/35 text-muted-foreground'"
            >
              <span
                class="size-2.5 shrink-0 rounded-full border border-white/20"
                :style="isTrayPopulated(tray) && normalizeHex(tray.trayColor)
                  ? { backgroundColor: normalizeHex(tray.trayColor)! }
                  : undefined"
              />
              <span class="font-medium text-foreground">
                {{ String.fromCharCode(65 + (Number.parseInt(unit.id, 10) || 0)) }}{{ idx + 1 }}
              </span>
              <span class="truncate max-w-24">
                {{ formatTrayName(tray) }}
              </span>
            </div>
          </template>

          <div
            v-if="telemetry.externalSpool && isTrayPopulated(telemetry.externalSpool)"
            class="flex items-center gap-2 rounded-lg border border-border/70 bg-muted/35 px-2.5 py-1.5 text-xs text-muted-foreground"
          >
            <span
              class="size-2.5 shrink-0 rounded-full border border-white/20"
              :style="normalizeHex(telemetry.externalSpool.trayColor)
                ? { backgroundColor: normalizeHex(telemetry.externalSpool.trayColor)! }
                : undefined"
            />
            <span class="font-medium text-foreground">{{ t('dashboard.amsOverview.externalShort') }}</span>
            <span class="truncate max-w-24">
              {{ formatTrayName(telemetry.externalSpool) }}
            </span>
          </div>
        </div>

        <p
          v-else
          class="text-xs text-muted-foreground"
        >
          {{ t('dashboard.amsOverview.emptyMessage') }}
        </p>
      </CardContent>
    </Card>

    <!-- Stop Print Confirmation -->
    <AlertDialog
      :open="stopDialogOpen"
      @update:open="(v) => { if (pendingAction !== 'stop') stopDialogOpen = v }"
    >
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>{{ t('dashboard.stopDialog.title') }}</AlertDialogTitle>
          <AlertDialogDescription>
            {{ t('dashboard.stopDialog.description') }}
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel :disabled="pendingAction === 'stop'">
            {{ t('dashboard.stopDialog.keepPrinting') }}
          </AlertDialogCancel>
          <Button
            variant="destructive"
            :disabled="pendingAction === 'stop' || controlsDisabled || !isActiveMode"
            @click="confirmStop"
          >
            {{ pendingAction === 'stop' ? t('dashboard.stopDialog.stopping') : t('dashboard.stopDialog.confirmStop') }}
          </Button>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  </div>
</template>
