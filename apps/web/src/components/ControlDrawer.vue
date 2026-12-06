<script setup lang="ts">
import type { PrinterTelemetry } from '@/composables/usePrinterWs'
import { AlertCircle, Gauge, Lightbulb, Lock, Pause, Play, Square, WifiOff, X } from '@lucide/vue'
import { computed, onBeforeUnmount, ref, watch } from 'vue'
import AlertDialog from '@/components/ui/AlertDialog.vue'
import Button from '@/components/ui/Button.vue'
import Card from '@/components/ui/Card.vue'

type PendingAction = 'pause' | 'resume' | 'stop' | 'light' | 'speed' | 'gcode' | null

interface ApiErrorPayload {
  error?: unknown
}

const props = withDefaults(defineProps<{
  telemetry: PrinterTelemetry
  printerConnected: boolean
  readOnly?: boolean
}>(), {
  readOnly: false,
})

const ERROR_DISMISS_MS = 6_000

const speedOptions: ReadonlyArray<{ level: 1 | 2 | 3 | 4, label: string }> = [
  { level: 1, label: 'Silent' },
  { level: 2, label: 'Standard' },
  { level: 3, label: 'Sport' },
  { level: 4, label: 'Ludicrous' },
]

const pendingAction = ref<PendingAction>(null)
const stopDialogOpen = ref(false)
const feedbackError = ref<string | null>(null)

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

watch(
  () => isJobActive.value && props.printerConnected && !props.readOnly,
  (canStop) => {
    if (!canStop && stopDialogOpen.value && pendingAction.value !== 'stop')
      stopDialogOpen.value = false
  },
)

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

async function sendAction(
  action: Exclude<PendingAction, null>,
  endpoint: string,
  body?: Record<string, unknown>,
): Promise<boolean> {
  if (controlsDisabled.value)
    return false

  dismissFeedback()
  pendingAction.value = action

  activeAbortController?.abort()
  const controller = new AbortController()
  activeAbortController = controller

  try {
    const response = await fetch(endpoint, {
      method: 'POST',
      headers: body
        ? { 'content-type': 'application/json' }
        : undefined,
      body: body
        ? JSON.stringify(body)
        : undefined,
      signal: controller.signal,
    })

    if (!response.ok) {
      const errorMessage = await parseErrorMessage(response)
      if (!disposed)
        showError(errorMessage)
      return false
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

async function sendAxisGcode(gcode: string): Promise<void> {
  if (axesDisabled.value)
    return
  await sendAction('gcode', '/api/printer/gcode', { gcode })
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
      v-if="feedbackError"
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
        class="flex h-6 w-6 shrink-0 items-center justify-center rounded-md text-rose-300 transition hover:bg-rose-500/20 hover:text-rose-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-rose-400"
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

    <div class="space-y-2">
      <div class="flex items-center justify-between gap-2 text-xs text-zinc-400">
        <span>Axes</span>
        <span
          v-if="isJobActive"
          class="text-[11px] text-zinc-500"
        >
          Locked while printing
        </span>
        <span
          v-else-if="printerConnected && telemetry.gcodeState === 'UNKNOWN'"
          class="text-[11px] text-zinc-500"
        >
          Waiting for state
        </span>
      </div>
      <div class="grid grid-cols-3 gap-2">
        <Button
          size="sm"
          variant="secondary"
          :disabled="axesDisabled"
          class="h-9"
          @click="sendAxisGcode('G28\n')"
        >
          Home All
        </Button>
        <Button
          size="sm"
          variant="secondary"
          :disabled="axesDisabled"
          class="h-9"
          @click="sendAxisGcode('G91\nG1 Z10 F600\nG90\n')"
        >
          Z +10mm
        </Button>
        <Button
          size="sm"
          variant="secondary"
          :disabled="axesDisabled"
          class="h-9"
          @click="sendAxisGcode('G91\nG1 Z-10 F600\nG90\n')"
        >
          Z -10mm
        </Button>
      </div>
    </div>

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
