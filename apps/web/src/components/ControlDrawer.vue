<script setup lang="ts">
import type { PrinterTelemetry } from '@/composables/usePrinterWs'
import {
  AlertCircle,
  ArrowDown,
  ArrowLeft,
  ArrowRight,
  ArrowUp,
  Fan,
  Flame,
  Gauge,
  Home,
  Lightbulb,
  Lock,
  Move,
  Pause,
  Play,
  SlidersHorizontal,
  Snowflake,
  Square,
  Thermometer,
  WifiOff,
  X,
} from '@lucide/vue'
import { computed, onBeforeUnmount, ref, useId, watch } from 'vue'
import AlertDialog from '@/components/ui/AlertDialog.vue'
import Button from '@/components/ui/Button.vue'
import Card from '@/components/ui/Card.vue'
import Drawer from '@/components/ui/Drawer.vue'
import Slider from '@/components/ui/Slider.vue'

type PendingAction
  = | 'pause'
    | 'resume'
    | 'stop'
    | 'light'
    | 'speed'
    | 'temperature'
    | 'fan'
    | 'jog'
    | 'home'
    | null

type TemperatureTarget = 'nozzle' | 'bed'
type FanTarget = 'part' | 'aux' | 'chamber'
type JogAxis = 'X' | 'Y' | 'Z'
type JogStep = 0.1 | 1 | 10 | 50

interface ApiErrorPayload {
  error?: unknown
}

interface PrinterCommandRequest {
  endpoint: string
  body?: Record<string, unknown>
}

interface TemperaturePreset {
  id: string
  label: string
  nozzle: number
  bed: number
  isCooldown?: boolean
}

const props = withDefaults(defineProps<{
  telemetry: PrinterTelemetry
  printerConnected: boolean
  readOnly?: boolean
}>(), {
  readOnly: false,
})

const ERROR_DISMISS_MS = 6_000
const NOZZLE_MAX_TEMP = 300
const BED_MAX_TEMP = 110

const speedOptions: ReadonlyArray<{ level: 1 | 2 | 3 | 4, label: string }> = [
  { level: 1, label: 'Silent' },
  { level: 2, label: 'Standard' },
  { level: 3, label: 'Sport' },
  { level: 4, label: 'Ludicrous' },
]

const temperaturePresets: ReadonlyArray<TemperaturePreset> = [
  {
    id: 'pla',
    label: 'PLA',
    nozzle: 220,
    bed: 60,
  },
  {
    id: 'petg',
    label: 'PETG',
    nozzle: 250,
    bed: 75,
  },
  {
    id: 'abs',
    label: 'ABS',
    nozzle: 270,
    bed: 100,
  },
  {
    id: 'cooldown',
    label: 'Cooldown',
    nozzle: 0,
    bed: 0,
    isCooldown: true,
  },
]

const fanControls: ReadonlyArray<{ key: FanTarget, label: string }> = [
  { key: 'part', label: 'Cooling Fan' },
  { key: 'aux', label: 'Auxiliary Fan' },
  { key: 'chamber', label: 'Chamber Fan' },
]

const stepOptions: ReadonlyArray<JogStep> = [0.1, 1, 10, 50]

const baseId = useId()
const nozzleInputId = `${baseId}-nozzle-temp`
const bedInputId = `${baseId}-bed-temp`

const pendingAction = ref<PendingAction>(null)
const stopDialogOpen = ref(false)
const drawerOpen = ref(false)
const feedbackError = ref<string | null>(null)
const selectedStep = ref<JogStep>(10)

const nozzleInput = ref<string | number>(String(props.telemetry.nozzleTargetTemp))
const bedInput = ref<string | number>(String(props.telemetry.bedTargetTemp))
const dirtyTargets = ref<Record<TemperatureTarget, boolean>>({
  nozzle: false,
  bed: false,
})

const fanDrafts = ref<Record<FanTarget, number>>({
  part: props.telemetry.coolingFanSpeed,
  aux: props.telemetry.auxFanSpeed,
  chamber: props.telemetry.chamberFanSpeed,
})

const draggingFans = ref<Record<FanTarget, boolean>>({
  part: false,
  aux: false,
  chamber: false,
})

const committingFans = ref<Record<FanTarget, boolean>>({
  part: false,
  aux: false,
  chamber: false,
})

let feedbackTimer: ReturnType<typeof setTimeout> | null = null
let activeAbortController: AbortController | null = null
let disposed = false

const controlsDisabled = computed(() =>
  !props.printerConnected || props.readOnly || pendingAction.value !== null,
)

const isRunningOrPreparing = computed(() =>
  props.telemetry.gcodeState === 'RUNNING' || props.telemetry.gcodeState === 'PREPARE',
)

const isPaused = computed(() =>
  props.telemetry.gcodeState === 'PAUSE',
)

const isJobActive = computed(() =>
  isRunningOrPreparing.value || isPaused.value,
)

const pauseResumeMode = computed<'pause' | 'resume' | 'idle'>(() => {
  if (isRunningOrPreparing.value)
    return 'pause'
  if (isPaused.value)
    return 'resume'
  return 'idle'
})

const pauseResumeLabel = computed(() => {
  if (pauseResumeMode.value === 'pause') {
    return pendingAction.value === 'pause'
      ? 'Pausing...'
      : 'Pause'
  }
  if (pauseResumeMode.value === 'resume') {
    return pendingAction.value === 'resume'
      ? 'Resuming...'
      : 'Resume'
  }
  return 'No active print'
})

const pauseResumeDisabled = computed(() =>
  controlsDisabled.value || pauseResumeMode.value === 'idle',
)

const stopDisabled = computed(() =>
  controlsDisabled.value || !isJobActive.value,
)

const axesDisabled = computed(() =>
  controlsDisabled.value || isJobActive.value || props.telemetry.gcodeState === 'UNKNOWN',
)

const axesLockReason = computed<string | null>(() => {
  if (props.readOnly)
    return 'Disabled in read-only mode'
  if (!props.printerConnected)
    return 'Printer offline'
  if (isJobActive.value)
    return 'Locked while printing'
  if (props.telemetry.gcodeState === 'UNKNOWN')
    return 'Waiting for printer state'
  return null
})

function telemetryFanSpeed(fan: FanTarget): number {
  if (fan === 'part')
    return props.telemetry.coolingFanSpeed
  if (fan === 'aux')
    return props.telemetry.auxFanSpeed
  return props.telemetry.chamberFanSpeed
}

function syncDraftsFromTelemetry(): void {
  if (!dirtyTargets.value.nozzle)
    nozzleInput.value = String(props.telemetry.nozzleTargetTemp)
  if (!dirtyTargets.value.bed)
    bedInput.value = String(props.telemetry.bedTargetTemp)

  for (const control of fanControls) {
    if (!draggingFans.value[control.key] && !committingFans.value[control.key])
      fanDrafts.value[control.key] = telemetryFanSpeed(control.key)
  }
}

watch(
  () => isJobActive.value && props.printerConnected && !props.readOnly,
  (canStop) => {
    if (!canStop && stopDialogOpen.value && pendingAction.value !== 'stop')
      stopDialogOpen.value = false
  },
)

watch(
  () => [
    props.telemetry.nozzleTargetTemp,
    props.telemetry.bedTargetTemp,
    props.telemetry.coolingFanSpeed,
    props.telemetry.auxFanSpeed,
    props.telemetry.chamberFanSpeed,
  ],
  () => {
    syncDraftsFromTelemetry()
  },
)

watch(drawerOpen, (open) => {
  dirtyTargets.value = { nozzle: false, bed: false }
  draggingFans.value = { part: false, aux: false, chamber: false }
  if (open)
    syncDraftsFromTelemetry()
})

function clearFeedbackTimer(): void {
  if (feedbackTimer !== null) {
    clearTimeout(feedbackTimer)
    feedbackTimer = null
  }
}

function dismissFeedback(): void {
  clearFeedbackTimer()
  feedbackError.value = null
}

function showError(message: string): void {
  clearFeedbackTimer()
  feedbackError.value = message
  feedbackTimer = setTimeout(() => {
    feedbackTimer = null
    feedbackError.value = null
  }, ERROR_DISMISS_MS)
}

async function parseErrorMessage(response: Response): Promise<string> {
  try {
    const payload = await response.json() as ApiErrorPayload
    if (typeof payload.error === 'string' && payload.error.trim().length > 0)
      return payload.error.trim()
  }
  catch {
    // Non-JSON response body; fall back to HTTP status message
  }
  return `Command failed (${response.status})`
}

async function sendRequests(
  action: Exclude<PendingAction, null>,
  requests: ReadonlyArray<PrinterCommandRequest>,
): Promise<boolean> {
  if (controlsDisabled.value || requests.length === 0)
    return false

  dismissFeedback()
  pendingAction.value = action

  activeAbortController?.abort()
  const controller = new AbortController()
  activeAbortController = controller

  try {
    for (const req of requests) {
      const response = await fetch(req.endpoint, {
        method: 'POST',
        headers: req.body
          ? { 'content-type': 'application/json' }
          : undefined,
        body: req.body
          ? JSON.stringify(req.body)
          : undefined,
        signal: controller.signal,
      })

      if (!response.ok) {
        const errorMessage = await parseErrorMessage(response)
        if (!disposed)
          showError(errorMessage)
        return false
      }
    }

    return true
  }
  catch {
    if (!disposed && !controller.signal.aborted)
      showError('Unable to reach printer server')
    return false
  }
  finally {
    if (activeAbortController === controller)
      activeAbortController = null
    if (!disposed)
      pendingAction.value = null
  }
}

async function sendAction(
  action: Exclude<PendingAction, null>,
  endpoint: string,
  body?: Record<string, unknown>,
): Promise<boolean> {
  return sendRequests(action, [
    { endpoint, body },
  ])
}

async function handlePauseResume(): Promise<void> {
  if (pauseResumeMode.value === 'pause')
    await sendAction('pause', '/api/printer/pause')
  else if (pauseResumeMode.value === 'resume')
    await sendAction('resume', '/api/printer/resume')
}

function openStopDialog(): void {
  if (stopDisabled.value)
    return
  stopDialogOpen.value = true
}

async function confirmStop(): Promise<void> {
  if (!isJobActive.value || controlsDisabled.value)
    return
  await sendAction('stop', '/api/printer/stop')
  if (!disposed)
    stopDialogOpen.value = false
}

async function toggleChamberLight(): Promise<void> {
  const nextMode = props.telemetry.chamberLightOn ? 'off' : 'on'
  await sendAction('light', '/api/printer/light', { mode: nextMode })
}

async function selectSpeed(level: 1 | 2 | 3 | 4): Promise<void> {
  await sendAction('speed', '/api/printer/speed', { level })
}

async function applyTemperaturePreset(preset: TemperaturePreset): Promise<void> {
  const ok = await sendRequests('temperature', [
    {
      endpoint: '/api/printer/temperature',
      body: { target: 'nozzle', celsius: preset.nozzle },
    },
    {
      endpoint: '/api/printer/temperature',
      body: { target: 'bed', celsius: preset.bed },
    },
  ])
  if (ok && !disposed) {
    nozzleInput.value = String(preset.nozzle)
    bedInput.value = String(preset.bed)
    dirtyTargets.value = { nozzle: false, bed: false }
  }
}

async function applyCustomTemperature(target: TemperatureTarget): Promise<void> {
  if (controlsDisabled.value)
    return

  const rawValue = target === 'nozzle'
    ? nozzleInput.value
    : bedInput.value
  const maxTemp = target === 'nozzle'
    ? NOZZLE_MAX_TEMP
    : BED_MAX_TEMP
  const trimmed = String(rawValue).trim()
  const parsed = Number(trimmed)

  if (trimmed.length === 0 || !Number.isInteger(parsed) || parsed < 0 || parsed > maxTemp) {
    const label = target === 'nozzle'
      ? 'Nozzle'
      : 'Bed'
    showError(`${label} temperature must be a whole number between 0 and ${maxTemp}°C`)
    return
  }

  const ok = await sendAction('temperature', '/api/printer/temperature', {
    target,
    celsius: parsed,
  })
  if (ok && !disposed) {
    if (target === 'nozzle')
      nozzleInput.value = String(parsed)
    else
      bedInput.value = String(parsed)
    dirtyTargets.value[target] = false
  }
}

function handleFanInput(fan: FanTarget, value: number): void {
  draggingFans.value[fan] = true
  fanDrafts.value[fan] = value
}

function releaseFanDrag(fan: FanTarget): void {
  if (!draggingFans.value[fan])
    return
  draggingFans.value[fan] = false
}

function cancelFanDrag(fan: FanTarget): void {
  draggingFans.value[fan] = false
  if (!committingFans.value[fan])
    fanDrafts.value[fan] = telemetryFanSpeed(fan)
}

async function handleFanCommit(fan: FanTarget, value: number): Promise<void> {
  draggingFans.value[fan] = false
  const percent = Math.max(0, Math.min(100, Math.round(value)))
  fanDrafts.value[fan] = percent
  committingFans.value[fan] = true

  try {
    const ok = await sendAction('fan', '/api/printer/fan', { fan, percent })
    if (!ok && !disposed)
      fanDrafts.value[fan] = telemetryFanSpeed(fan)
  }
  finally {
    if (!disposed)
      committingFans.value[fan] = false
  }
}

async function jogAxis(axis: JogAxis, direction: 1 | -1): Promise<void> {
  if (axesDisabled.value)
    return
  const distance = Math.round(selectedStep.value * direction * 1000) / 1000
  await sendAction('jog', '/api/printer/jog', { axis, distance })
}

async function homeAllAxes(): Promise<void> {
  if (axesDisabled.value)
    return
  await sendAction('home', '/api/printer/home')
}

onBeforeUnmount(() => {
  disposed = true
  clearFeedbackTimer()
  activeAbortController?.abort()
  activeAbortController = null
})
</script>

<template>
  <Card class="space-y-4">
    <div class="flex items-center justify-between gap-2">
      <h2 class="text-sm font-semibold text-zinc-200">
        Printer Controls
      </h2>
      <Button
        size="sm"
        variant="secondary"
        aria-label="Chamber light"
        :aria-pressed="telemetry.chamberLightOn"
        :disabled="controlsDisabled"
        class="h-9 gap-1.5 px-3"
        :class="telemetry.chamberLightOn
          ? 'border border-amber-400/40 bg-amber-500/20 text-amber-200 hover:bg-amber-500/30'
          : 'border border-zinc-700/80'"
        @click="toggleChamberLight"
      >
        <Lightbulb class="h-3.5 w-3.5" />
        <span>{{ telemetry.chamberLightOn ? 'Light On' : 'Light Off' }}</span>
      </Button>
    </div>

    <div
      v-if="readOnly"
      role="status"
      class="flex items-center gap-2 rounded-lg border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-xs text-amber-200"
    >
      <Lock class="h-3.5 w-3.5 shrink-0 text-amber-300" />
      <span>Read-only mode is active. Printer controls are disabled.</span>
    </div>

    <div
      v-else-if="!printerConnected"
      role="status"
      class="flex items-center gap-2 rounded-lg border border-zinc-800 bg-zinc-950/70 px-3 py-2 text-xs text-zinc-400"
    >
      <WifiOff class="h-3.5 w-3.5 shrink-0 text-zinc-500" />
      <span>Printer is offline. Controls will unlock when connected.</span>
    </div>

    <div
      v-if="feedbackError && !drawerOpen"
      role="alert"
      class="flex items-center justify-between gap-2 rounded-lg border border-rose-500/35 bg-rose-500/10 px-3 py-2 text-xs text-rose-200"
    >
      <div class="flex min-w-0 items-center gap-2">
        <AlertCircle class="h-3.5 w-3.5 shrink-0 text-rose-400" />
        <span class="break-words">{{ feedbackError }}</span>
      </div>
      <button
        type="button"
        aria-label="Dismiss error"
        class="flex h-8 w-8 shrink-0 items-center justify-center rounded-md text-rose-300 transition hover:bg-rose-500/20 hover:text-rose-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-rose-400"
        @click="dismissFeedback"
      >
        <X class="h-3.5 w-3.5" />
      </button>
    </div>

    <div class="grid grid-cols-2 gap-2.5">
      <Button
        :variant="pauseResumeMode === 'idle' ? 'secondary' : 'default'"
        :disabled="pauseResumeDisabled"
        class="h-11 gap-2"
        @click="handlePauseResume"
      >
        <Pause
          v-if="pauseResumeMode === 'pause'"
          class="h-4 w-4"
        />
        <Play
          v-else-if="pauseResumeMode === 'resume'"
          class="h-4 w-4"
        />
        <span>{{ pauseResumeLabel }}</span>
      </Button>

      <Button
        variant="destructive"
        :disabled="stopDisabled"
        class="h-11 gap-2"
        @click="openStopDialog"
      >
        <Square class="h-3.5 w-3.5" />
        <span>Stop</span>
      </Button>
    </div>

    <div class="space-y-2">
      <p class="flex items-center gap-1.5 text-xs text-zinc-400">
        <Gauge class="h-3.5 w-3.5 text-zinc-500" />
        <span>Print Speed</span>
      </p>
      <div class="grid grid-cols-2 gap-2 sm:grid-cols-4">
        <Button
          v-for="option in speedOptions"
          :key="option.level"
          size="sm"
          :variant="telemetry.speedLevel === option.level ? 'default' : 'secondary'"
          :aria-pressed="telemetry.speedLevel === option.level"
          :disabled="controlsDisabled"
          class="h-10"
          @click="selectSpeed(option.level)"
        >
          {{ option.label }}
        </Button>
      </div>
    </div>

    <div class="border-t border-zinc-800/80 pt-3">
      <Button
        variant="secondary"
        class="h-11 w-full justify-between border border-zinc-700/80 bg-zinc-900/90 px-3.5 hover:bg-zinc-800"
        @click="drawerOpen = true"
      >
        <span class="flex items-center gap-2 text-sm font-medium text-zinc-100">
          <SlidersHorizontal class="h-4 w-4 text-emerald-400" />
          <span>Advanced Controls</span>
        </span>
        <span class="text-xs font-normal text-zinc-400">
          Jog, Temps &amp; Fans
        </span>
      </Button>
    </div>

    <Drawer
      v-model:open="drawerOpen"
      title="Advanced Controls"
      description="Bounded temperatures, cooling fans, and XY/Z motion."
    >
      <div class="space-y-6">
        <div
          v-if="readOnly"
          role="status"
          class="flex items-center gap-2 rounded-lg border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-xs text-amber-200"
        >
          <Lock class="h-3.5 w-3.5 shrink-0 text-amber-300" />
          <span>Read-only mode is active. Controls are locked.</span>
        </div>

        <div
          v-else-if="!printerConnected"
          role="status"
          class="flex items-center gap-2 rounded-lg border border-zinc-800 bg-zinc-900/70 px-3 py-2 text-xs text-zinc-400"
        >
          <WifiOff class="h-3.5 w-3.5 shrink-0 text-zinc-500" />
          <span>Printer is offline. Controls will unlock when connected.</span>
        </div>

        <div
          v-if="feedbackError"
          role="alert"
          class="sticky top-0 z-20 rounded-lg border border-rose-500/40 bg-zinc-950/95 shadow-md shadow-black/40 backdrop-blur-sm"
        >
          <div class="flex items-center justify-between gap-2 rounded-lg bg-rose-500/15 px-3 py-2 text-xs text-rose-200">
            <div class="flex min-w-0 items-center gap-2">
              <AlertCircle class="h-3.5 w-3.5 shrink-0 text-rose-400" />
              <span class="break-words">{{ feedbackError }}</span>
            </div>
            <button
              type="button"
              aria-label="Dismiss error"
              class="flex h-8 w-8 shrink-0 items-center justify-center rounded-md text-rose-300 transition hover:bg-rose-500/20 hover:text-rose-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-rose-400"
              @click="dismissFeedback"
            >
              <X class="h-3.5 w-3.5" />
            </button>
          </div>
        </div>

        <!-- Temperatures -->
        <section class="space-y-3">
          <div class="flex items-center justify-between gap-2">
            <h3 class="flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wider text-zinc-400">
              <Thermometer class="h-3.5 w-3.5 text-orange-400" />
              <span>Temperatures</span>
            </h3>
            <span class="text-[11px] tabular-nums text-zinc-500">
              Nozzle 0–{{ NOZZLE_MAX_TEMP }}°C · Bed 0–{{ BED_MAX_TEMP }}°C
            </span>
          </div>

          <div class="grid grid-cols-2 gap-2 sm:grid-cols-4">
            <Button
              v-for="preset in temperaturePresets"
              :key="preset.id"
              variant="secondary"
              :disabled="controlsDisabled"
              class="h-auto flex-col items-start gap-0.5 border border-zinc-800 bg-zinc-900/90 px-3 py-2 text-left hover:bg-zinc-800"
              @click="applyTemperaturePreset(preset)"
            >
              <span class="flex items-center gap-1 text-xs font-semibold text-zinc-100">
                <Snowflake
                  v-if="preset.isCooldown"
                  class="h-3.5 w-3.5 text-sky-400"
                />
                <Flame
                  v-else
                  class="h-3.5 w-3.5 text-orange-400"
                />
                <span>{{ preset.label }}</span>
              </span>
              <span class="text-[11px] font-normal tabular-nums text-zinc-400">
                {{ preset.nozzle }}°C / {{ preset.bed }}°C
              </span>
            </Button>
          </div>

          <div class="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <form
              novalidate
              class="space-y-2 rounded-xl border border-zinc-800/90 bg-zinc-900/60 p-3"
              @submit.prevent="applyCustomTemperature('nozzle')"
            >
              <div class="flex items-baseline justify-between gap-2">
                <label
                  :for="nozzleInputId"
                  class="text-xs font-medium text-zinc-200"
                >
                  Nozzle Target
                </label>
                <span class="text-[11px] tabular-nums text-zinc-400">
                  {{ telemetry.nozzleTemp.toFixed(1) }}°C / {{ telemetry.nozzleTargetTemp }}°C
                </span>
              </div>
              <div class="flex items-center gap-2">
                <input
                  :id="nozzleInputId"
                  v-model="nozzleInput"
                  type="number"
                  inputmode="numeric"
                  min="0"
                  :max="NOZZLE_MAX_TEMP"
                  step="1"
                  :disabled="controlsDisabled"
                  class="h-10 min-w-0 flex-1 rounded-lg border border-zinc-700 bg-zinc-950 px-3 text-sm tabular-nums text-zinc-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-500 disabled:cursor-not-allowed disabled:opacity-50"
                  @input="dirtyTargets.nozzle = true"
                >
                <Button
                  type="submit"
                  size="sm"
                  :disabled="controlsDisabled"
                  class="h-10 px-3.5"
                >
                  Apply
                </Button>
              </div>
            </form>

            <form
              novalidate
              class="space-y-2 rounded-xl border border-zinc-800/90 bg-zinc-900/60 p-3"
              @submit.prevent="applyCustomTemperature('bed')"
            >
              <div class="flex items-baseline justify-between gap-2">
                <label
                  :for="bedInputId"
                  class="text-xs font-medium text-zinc-200"
                >
                  Heatbed Target
                </label>
                <span class="text-[11px] tabular-nums text-zinc-400">
                  {{ telemetry.bedTemp.toFixed(1) }}°C / {{ telemetry.bedTargetTemp }}°C
                </span>
              </div>
              <div class="flex items-center gap-2">
                <input
                  :id="bedInputId"
                  v-model="bedInput"
                  type="number"
                  inputmode="numeric"
                  min="0"
                  :max="BED_MAX_TEMP"
                  step="1"
                  :disabled="controlsDisabled"
                  class="h-10 min-w-0 flex-1 rounded-lg border border-zinc-700 bg-zinc-950 px-3 text-sm tabular-nums text-zinc-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-500 disabled:cursor-not-allowed disabled:opacity-50"
                  @input="dirtyTargets.bed = true"
                >
                <Button
                  type="submit"
                  size="sm"
                  :disabled="controlsDisabled"
                  class="h-10 px-3.5"
                >
                  Apply
                </Button>
              </div>
            </form>
          </div>
        </section>

        <!-- Fans -->
        <section class="space-y-3 border-t border-zinc-800/80 pt-5">
          <h3 class="flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wider text-zinc-400">
            <Fan class="h-3.5 w-3.5 text-sky-400" />
            <span>Fans</span>
          </h3>

          <div class="space-y-3 rounded-xl border border-zinc-800/90 bg-zinc-900/60 p-3.5">
            <Slider
              v-for="fan in fanControls"
              :key="fan.key"
              :model-value="fanDrafts[fan.key]"
              :label="fan.label"
              unit="%"
              :min="0"
              :max="100"
              :step="1"
              :disabled="controlsDisabled"
              @update:model-value="value => handleFanInput(fan.key, value)"
              @change="value => handleFanCommit(fan.key, value)"
              @pointerup="releaseFanDrag(fan.key)"
              @pointercancel="cancelFanDrag(fan.key)"
              @focusout="releaseFanDrag(fan.key)"
            />
          </div>
        </section>

        <!-- Jog-Dial & Homing -->
        <section class="space-y-3 border-t border-zinc-800/80 pt-5">
          <div class="flex items-center justify-between gap-2">
            <h3 class="flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wider text-zinc-400">
              <Move class="h-3.5 w-3.5 text-emerald-400" />
              <span>Jog &amp; Homing</span>
            </h3>
            <span
              v-if="axesLockReason"
              class="text-[11px] font-medium text-amber-300/90"
            >
              {{ axesLockReason }}
            </span>
          </div>

          <div class="space-y-2">
            <p class="text-xs text-zinc-400">
              Step size
            </p>
            <div class="grid grid-cols-4 gap-2">
              <Button
                v-for="step in stepOptions"
                :key="step"
                size="sm"
                :variant="selectedStep === step ? 'default' : 'secondary'"
                :aria-pressed="selectedStep === step"
                :disabled="axesDisabled"
                class="h-10 tabular-nums"
                @click="selectedStep = step"
              >
                {{ step }} mm
              </Button>
            </div>
          </div>

          <div class="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-4 rounded-xl border border-zinc-800/90 bg-zinc-900/60 p-3.5">
            <div class="mx-auto grid w-full max-w-[240px] grid-cols-3 gap-2">
              <div />
              <Button
                variant="secondary"
                :disabled="axesDisabled"
                :aria-label="`Move Y +${selectedStep} mm`"
                class="h-12 flex-col gap-0.5 px-2"
                @click="jogAxis('Y', 1)"
              >
                <ArrowUp class="h-4 w-4" />
                <span class="text-[10px] leading-none text-zinc-300">+Y</span>
              </Button>
              <div />

              <Button
                variant="secondary"
                :disabled="axesDisabled"
                :aria-label="`Move X -${selectedStep} mm`"
                class="h-12 flex-col gap-0.5 px-2"
                @click="jogAxis('X', -1)"
              >
                <ArrowLeft class="h-4 w-4" />
                <span class="text-[10px] leading-none text-zinc-300">-X</span>
              </Button>

              <Button
                variant="default"
                :disabled="axesDisabled"
                aria-label="Home all axes"
                class="h-12 flex-col gap-0.5 px-2"
                @click="homeAllAxes"
              >
                <Home class="h-4 w-4" />
                <span class="text-[10px] leading-none">Home</span>
              </Button>

              <Button
                variant="secondary"
                :disabled="axesDisabled"
                :aria-label="`Move X +${selectedStep} mm`"
                class="h-12 flex-col gap-0.5 px-2"
                @click="jogAxis('X', 1)"
              >
                <ArrowRight class="h-4 w-4" />
                <span class="text-[10px] leading-none text-zinc-300">+X</span>
              </Button>

              <div />
              <Button
                variant="secondary"
                :disabled="axesDisabled"
                :aria-label="`Move Y -${selectedStep} mm`"
                class="h-12 flex-col gap-0.5 px-2"
                @click="jogAxis('Y', -1)"
              >
                <ArrowDown class="h-4 w-4" />
                <span class="text-[10px] leading-none text-zinc-300">-Y</span>
              </Button>
              <div />
            </div>

            <div class="flex flex-col items-center gap-2 border-l border-zinc-800 pl-4">
              <Button
                variant="secondary"
                :disabled="axesDisabled"
                :aria-label="`Move Z +${selectedStep} mm`"
                class="h-12 w-16 flex-col gap-0.5 px-2"
                @click="jogAxis('Z', 1)"
              >
                <ArrowUp class="h-4 w-4" />
                <span class="text-[10px] leading-none text-zinc-300">Z+</span>
              </Button>

              <span class="flex h-12 items-center justify-center text-xs font-medium tabular-nums text-zinc-400">
                Z
              </span>

              <Button
                variant="secondary"
                :disabled="axesDisabled"
                :aria-label="`Move Z -${selectedStep} mm`"
                class="h-12 w-16 flex-col gap-0.5 px-2"
                @click="jogAxis('Z', -1)"
              >
                <ArrowDown class="h-4 w-4" />
                <span class="text-[10px] leading-none text-zinc-300">Z-</span>
              </Button>
            </div>
          </div>
        </section>
      </div>
    </Drawer>

    <AlertDialog
      v-model:open="stopDialogOpen"
      title="Stop current print?"
      description="This cannot be resumed. The active print job will be canceled immediately."
      confirm-label="Stop Print"
      cancel-label="Keep Printing"
      confirm-variant="destructive"
      :loading="pendingAction === 'stop'"
      :disabled="controlsDisabled || !isJobActive"
      @confirm="confirmStop"
    />
  </Card>
</template>
