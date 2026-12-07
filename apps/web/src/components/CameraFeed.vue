<script setup lang="ts">
import type { MseStreamHandle } from '@/lib/mseStream'
import { Lightbulb, Maximize2, Minimize2, RefreshCw, VideoOff } from '@lucide/vue'
import { computed, nextTick, onBeforeUnmount, onMounted, ref } from 'vue'
import { useI18n } from 'vue-i18n'
import { Alert, AlertDescription } from '@/components/ui/alert'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Card } from '@/components/ui/card'
import {
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
} from '@/components/ui/tooltip'
import { isMseSupported, startMseStream } from '@/lib/mseStream'

type PlaybackState = 'loading' | 'live' | 'reconnecting' | 'error'

interface WebkitVideoElement extends HTMLVideoElement {
  webkitEnterFullscreen?: () => void
}

const props = withDefaults(defineProps<{
  chamberLightOn: boolean
  printerConnected: boolean
  readOnly?: boolean
}>(), {
  readOnly: false,
})

const { t } = useI18n()

const STALL_RECOVERY_MS = 6_000
const LOAD_WATCHDOG_MS = 12_000
const ENDED_BACKOFF_BASE_MS = 1_000
const MAX_RETRIES = 4
const LIGHT_ERROR_DISMISS_MS = 3_500

const initiallyVisible = typeof document === 'undefined' || document.visibilityState === 'visible'
const initialStamp = Date.now()
const containerRef = ref<HTMLElement | null>(null)
const videoRef = ref<HTMLVideoElement | null>(null)

// MSE (websocket) gives low latency; progressive MP4 stays as fallback for browsers without MediaSource.
const useMse = isMseSupported()
let mseHandle: MseStreamHandle | null = null

const playbackState = ref<PlaybackState>(initiallyVisible ? 'loading' : 'reconnecting')
const streamKey = ref(0)
const streamUrl = ref<string | undefined>(
  initiallyVisible
    ? `/api/camera/stream.mp4?t=${initialStamp}`
    : undefined,
)
const posterUrl = ref(`/api/camera/snapshot.jpg?t=${initialStamp}`)
const isFullscreen = ref(false)
const lightPending = ref(false)
const lightError = ref<string | null>(null)

let stallTimer: ReturnType<typeof setTimeout> | null = null
let loadWatchdogTimer: ReturnType<typeof setTimeout> | null = null
let endedRetryTimer: ReturnType<typeof setTimeout> | null = null
let lightErrorTimer: ReturnType<typeof setTimeout> | null = null
let lightAbortController: AbortController | null = null
let consecutiveRetryCount = 0
let disposed = false

const lightDisabled = computed(() =>
  !props.printerConnected || props.readOnly || lightPending.value,
)

const fullscreenDisabled = computed(() =>
  playbackState.value === 'error' && !isFullscreen.value,
)

const lightAriaLabel = computed(() => {
  if (props.readOnly)
    return t('controls.camera.lightReadOnly')
  if (!props.printerConnected)
    return t('controls.camera.lightOffline')
  return t('controls.camera.light')
})

const statusBadgeLabel = computed(() => {
  switch (playbackState.value) {
    case 'live':
      return t('controls.camera.live')
    case 'reconnecting':
      return t('common.status.reconnectingEllipsis')
    case 'error':
      return t('common.status.offline')
    default:
      return t('common.status.connectingEllipsis')
  }
})

const statusDotClass = computed(() => {
  switch (playbackState.value) {
    case 'live':
      return 'bg-emerald-400'
    case 'error':
      return 'bg-rose-400'
    default:
      return 'animate-pulse bg-amber-400'
  }
})

const statusTextClass = computed(() => {
  switch (playbackState.value) {
    case 'live':
      return 'text-emerald-300 tracking-wide'
    case 'error':
      return 'text-rose-300'
    default:
      return 'text-amber-200'
  }
})

function clearStallTimer(): void {
  if (stallTimer !== null) {
    clearTimeout(stallTimer)
    stallTimer = null
  }
}

function clearLoadWatchdogTimer(): void {
  if (loadWatchdogTimer !== null) {
    clearTimeout(loadWatchdogTimer)
    loadWatchdogTimer = null
  }
}

function clearEndedRetryTimer(): void {
  if (endedRetryTimer !== null) {
    clearTimeout(endedRetryTimer)
    endedRetryTimer = null
  }
}

function clearTimers(): void {
  clearStallTimer()
  clearLoadWatchdogTimer()
  clearEndedRetryTimer()
}

function clearLightErrorTimer(): void {
  if (lightErrorTimer !== null) {
    clearTimeout(lightErrorTimer)
    lightErrorTimer = null
  }
}

function attachMseStream(): void {
  const generation = streamKey.value
  void nextTick(() => {
    const video = videoRef.value
    if (!useMse || disposed || !video || generation !== streamKey.value || !streamUrl.value)
      return
    mseHandle?.close()
    mseHandle = startMseStream(video, {
      onFailure: () => {
        mseHandle = null
        retryOrFail()
      },
    })
  })
}

function releaseActiveVideo(): void {
  mseHandle?.close()
  mseHandle = null
  const video = videoRef.value
  if (!video)
    return
  video.pause()
  video.removeAttribute('src')
  video.load()
}

function retryOrFail(): void {
  if (disposed || document.visibilityState !== 'visible')
    return
  if (consecutiveRetryCount >= MAX_RETRIES) {
    clearTimers()
    streamUrl.value = undefined
    releaseActiveVideo()
    playbackState.value = 'error'
    return
  }
  consecutiveRetryCount += 1
  reloadStream('reconnecting')
}

function startLoadWatchdog(): void {
  clearLoadWatchdogTimer()
  if (disposed || document.visibilityState !== 'visible')
    return

  loadWatchdogTimer = setTimeout(() => {
    loadWatchdogTimer = null
    if (disposed || document.visibilityState !== 'visible')
      return
    if (playbackState.value === 'loading' || playbackState.value === 'reconnecting')
      retryOrFail()
  }, LOAD_WATCHDOG_MS)
}

function reloadStream(nextState: 'loading' | 'reconnecting' = 'loading'): void {
  if (disposed)
    return
  clearTimers()
  streamUrl.value = undefined
  releaseActiveVideo()
  playbackState.value = nextState
  const stamp = Date.now()
  posterUrl.value = `/api/camera/snapshot.jpg?t=${stamp}`
  streamUrl.value = `/api/camera/stream.mp4?t=${stamp}`
  streamKey.value += 1
  attachMseStream()
  startLoadWatchdog()
}

function handleManualReload(): void {
  consecutiveRetryCount = 0
  reloadStream('loading')
}

function scheduleStallRecovery(): void {
  if (disposed || document.visibilityState !== 'visible' || playbackState.value !== 'live' || stallTimer !== null)
    return
  playbackState.value = 'reconnecting'

  stallTimer = setTimeout(() => {
    stallTimer = null
    if (!disposed && document.visibilityState === 'visible' && playbackState.value === 'reconnecting')
      retryOrFail()
  }, STALL_RECOVERY_MS)
}

function handlePlaying(event: Event): void {
  if (disposed || event.target !== videoRef.value)
    return
  clearTimers()
  consecutiveRetryCount = 0
  playbackState.value = 'live'
}

function handleWaitingOrStalled(event: Event): void {
  if (disposed || event.target !== videoRef.value)
    return
  scheduleStallRecovery()
}

function handleEnded(event: Event): void {
  if (disposed || event.target !== videoRef.value || document.visibilityState !== 'visible' || playbackState.value === 'error')
    return
  if (endedRetryTimer !== null)
    return

  clearTimers()
  if (consecutiveRetryCount >= MAX_RETRIES) {
    streamUrl.value = undefined
    releaseActiveVideo()
    playbackState.value = 'error'
    return
  }

  const delayMs = ENDED_BACKOFF_BASE_MS * (2 ** consecutiveRetryCount)
  consecutiveRetryCount += 1
  playbackState.value = 'reconnecting'
  endedRetryTimer = setTimeout(() => {
    endedRetryTimer = null
    if (!disposed && document.visibilityState === 'visible' && playbackState.value !== 'error')
      reloadStream('reconnecting')
  }, delayMs)
}

function handleError(event: Event): void {
  if (disposed || event.target !== videoRef.value || !streamUrl.value)
    return
  clearTimers()
  playbackState.value = 'error'
}

function handleWebkitEndFullscreen(event: Event): void {
  if (disposed || event.target !== videoRef.value)
    return
  void videoRef.value?.play().catch(() => {
    if (!disposed && document.visibilityState === 'visible')
      reloadStream('reconnecting')
  })
}

function handleVisibilityChange(): void {
  if (disposed)
    return
  if (document.visibilityState === 'hidden') {
    clearTimers()
    streamUrl.value = undefined
    releaseActiveVideo()
    playbackState.value = 'reconnecting'
    return
  }
  if (document.visibilityState === 'visible') {
    consecutiveRetryCount = 0
    reloadStream('reconnecting')
  }
}

function handleFullscreenChange(): void {
  isFullscreen.value = containerRef.value !== null && document.fullscreenElement === containerRef.value
}

async function toggleFullscreen(): Promise<void> {
  if (fullscreenDisabled.value)
    return

  try {
    if (document.fullscreenElement) {
      if (typeof document.exitFullscreen === 'function')
        await document.exitFullscreen()
      return
    }

    const container = containerRef.value
    if (container && typeof container.requestFullscreen === 'function') {
      await container.requestFullscreen()
      return
    }

    const video = videoRef.value as WebkitVideoElement | null
    if (video && typeof video.webkitEnterFullscreen === 'function')
      video.webkitEnterFullscreen()
  }
  catch {
    // Ignore browser fullscreen rejection (e.g. unsupported device or policy)
  }
}

function showLightError(message: string): void {
  clearLightErrorTimer()
  lightError.value = message
  lightErrorTimer = setTimeout(() => {
    lightErrorTimer = null
    lightError.value = null
  }, LIGHT_ERROR_DISMISS_MS)
}

async function toggleChamberLight(): Promise<void> {
  if (lightDisabled.value)
    return

  lightPending.value = true
  clearLightErrorTimer()
  lightError.value = null

  lightAbortController?.abort()
  const controller = new AbortController()
  lightAbortController = controller

  const nextMode = props.chamberLightOn ? 'off' : 'on'
  try {
    const response = await fetch('/api/printer/light', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
      },
      body: JSON.stringify({ mode: nextMode }),
      signal: controller.signal,
    })

    if (!response.ok && !disposed)
      showLightError('Unable to toggle chamber light')
  }
  catch {
    if (!disposed && !controller.signal.aborted)
      showLightError('Unable to reach printer')
  }
  finally {
    if (lightAbortController === controller)
      lightAbortController = null
    if (!disposed)
      lightPending.value = false
  }
}

onMounted(() => {
  document.addEventListener('visibilitychange', handleVisibilityChange)
  document.addEventListener('fullscreenchange', handleFullscreenChange)
  handleFullscreenChange()
  if (document.visibilityState === 'visible') {
    attachMseStream()
    startLoadWatchdog()
  }
})

onBeforeUnmount(() => {
  disposed = true
  clearTimers()
  clearLightErrorTimer()
  document.removeEventListener('visibilitychange', handleVisibilityChange)
  document.removeEventListener('fullscreenchange', handleFullscreenChange)
  lightAbortController?.abort()
  lightAbortController = null
  releaseActiveVideo()
})
</script>

<template>
  <Card class="overflow-hidden p-0">
    <div
      ref="containerRef"
      class="relative w-full bg-black"
      :class="isFullscreen ? 'flex h-full items-center justify-center' : 'aspect-video'"
    >
      <video
        v-if="playbackState !== 'error'"
        :key="streamKey"
        ref="videoRef"
        :src="useMse ? undefined : streamUrl"
        :poster="posterUrl"
        autoplay
        muted
        playsinline
        class="h-full w-full object-contain"
        @playing="handlePlaying"
        @waiting="handleWaitingOrStalled"
        @stalled="handleWaitingOrStalled"
        @ended="handleEnded"
        @error="handleError"
        @webkitendfullscreen="handleWebkitEndFullscreen"
      />

      <div
        v-else
        class="flex h-full w-full flex-col items-center justify-center gap-3 px-6 text-center"
      >
        <div class="flex h-10 w-10 items-center justify-center rounded-full border border-zinc-800 bg-zinc-900/80 text-zinc-400">
          <VideoOff class="h-5 w-5" />
        </div>
        <div class="space-y-1">
          <p class="text-sm font-medium text-zinc-200">
            {{ t('controls.camera.unavailableTitle') }}
          </p>
          <p class="max-w-xs text-xs leading-relaxed text-zinc-400">
            {{ t('controls.camera.unavailableHint') }}
          </p>
        </div>
        <Button
          type="button"
          variant="outline"
          size="sm"
          class="border-zinc-700 bg-zinc-800 text-zinc-100 hover:bg-zinc-700 hover:text-zinc-100 dark:border-zinc-700 dark:bg-zinc-800 dark:hover:bg-zinc-700"
          @click="handleManualReload"
        >
          <RefreshCw class="h-3.5 w-3.5" />
          <span>{{ t('controls.camera.retryStream') }}</span>
        </Button>
      </div>

      <!-- Top-left stream state pill -->
      <Badge
        variant="outline"
        class="pointer-events-none absolute top-2.5 left-2.5 h-auto gap-1.5 border-white/10 bg-zinc-950/75 px-2.5 py-1 text-[11px] font-medium backdrop-blur-sm"
      >
        <span
          class="h-2 w-2 rounded-full"
          :class="statusDotClass"
        />
        <span :class="statusTextClass">{{ statusBadgeLabel }}</span>
      </Badge>

      <!-- Top-right quick controls -->
      <TooltipProvider>
        <div class="absolute top-2.5 right-2.5 flex items-center gap-1.5">
          <Tooltip>
            <TooltipTrigger as-child>
              <Button
                type="button"
                variant="outline"
                size="icon"
                :disabled="lightDisabled"
                :aria-label="lightAriaLabel"
                :aria-pressed="chamberLightOn"
                class="size-9 rounded-full backdrop-blur-sm"
                :class="[
                  chamberLightOn
                    ? 'border-amber-400/50 bg-amber-500/25 text-amber-300 shadow-[0_0_12px_rgba(251,191,36,0.35)] hover:bg-amber-500/35 hover:text-amber-200 dark:border-amber-400/50 dark:bg-amber-500/25 dark:hover:bg-amber-500/35'
                    : 'border-white/15 bg-zinc-950/70 text-zinc-200 hover:bg-zinc-900/90 hover:text-zinc-100 dark:border-white/15 dark:bg-zinc-950/70 dark:hover:bg-zinc-900/90',
                ]"
                @click="toggleChamberLight"
              >
                <Lightbulb class="h-4 w-4" />
              </Button>
            </TooltipTrigger>
            <TooltipContent>{{ lightAriaLabel }}</TooltipContent>
          </Tooltip>

          <Tooltip>
            <TooltipTrigger as-child>
              <Button
                type="button"
                variant="outline"
                size="icon"
                :aria-label="t('controls.camera.reloadStream')"
                class="size-9 rounded-full border-white/15 bg-zinc-950/70 text-zinc-200 backdrop-blur-sm hover:bg-zinc-900/90 hover:text-zinc-100 dark:border-white/15 dark:bg-zinc-950/70 dark:hover:bg-zinc-900/90"
                @click="handleManualReload"
              >
                <RefreshCw
                  class="h-4 w-4"
                  :class="playbackState === 'loading' || playbackState === 'reconnecting' ? 'animate-spin' : ''"
                />
              </Button>
            </TooltipTrigger>
            <TooltipContent>{{ t('controls.camera.reloadStream') }}</TooltipContent>
          </Tooltip>

          <Tooltip>
            <TooltipTrigger as-child>
              <Button
                type="button"
                variant="outline"
                size="icon"
                :disabled="fullscreenDisabled"
                :aria-label="isFullscreen ? t('controls.camera.exitFullscreen') : t('controls.camera.enterFullscreen')"
                class="size-9 rounded-full border-white/15 bg-zinc-950/70 text-zinc-200 backdrop-blur-sm hover:bg-zinc-900/90 hover:text-zinc-100 dark:border-white/15 dark:bg-zinc-950/70 dark:hover:bg-zinc-900/90"
                @click="toggleFullscreen"
              >
                <Minimize2
                  v-if="isFullscreen"
                  class="h-4 w-4"
                />
                <Maximize2
                  v-else
                  class="h-4 w-4"
                />
              </Button>
            </TooltipTrigger>
            <TooltipContent>{{ isFullscreen ? t('controls.camera.exitFullscreen') : t('controls.camera.enterFullscreen') }}</TooltipContent>
          </Tooltip>
        </div>
      </TooltipProvider>

      <!-- Subtle inline light feedback toast -->
      <Alert
        v-if="lightError"
        variant="destructive"
        role="status"
        class="pointer-events-none absolute right-2.5 bottom-2.5 w-auto rounded-md border-rose-500/30 bg-zinc-950/85 px-2.5 py-1 text-rose-300 backdrop-blur-sm"
      >
        <AlertDescription class="text-[11px] font-medium text-rose-300">
          {{ lightError }}
        </AlertDescription>
      </Alert>
    </div>
  </Card>
</template>
