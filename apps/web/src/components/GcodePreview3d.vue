<script setup lang="ts">
import type { WebGLPreview } from 'gcode-preview'
import {
  ChevronLeft,
  ChevronRight,
  Layers,
  Pause,
  Play,
  RotateCcw,
} from '@lucide/vue'
import { init as initGcodePreview } from 'gcode-preview'
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Slider } from '@/components/ui/slider'
import { Toggle } from '@/components/ui/toggle'
import {
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
} from '@/components/ui/tooltip'
import { normalizeBambuGcodeForPreview } from '@/lib/gcodeNormalize'

export interface PreviewToolLegendItem {
  slotIndex: number
  label: string
  colorHex: string
}

const props = withDefaults(defineProps<{
  gcode: string
  toolColors?: Record<number, string>
  legend?: PreviewToolLegendItem[]
  buildVolume?: { x: number, y: number, z: number }
}>(), {
  toolColors: () => ({ 0: '#10b981' }),
  legend: () => [],
  buildVolume: () => ({ x: 256, y: 256, z: 256 }),
})

const { t } = useI18n()
const canvasRef = ref<HTMLCanvasElement | null>(null)
const containerRef = ref<HTMLDivElement | null>(null)

const totalLayers = ref(1)
const currentLayer = ref(1)
const singleLayerMode = ref(false)
const showTravel = ref(false)
const renderTubes = ref(false)
const isPlaying = ref(false)
const webglError = ref<string | null>(null)

let preview: WebGLPreview | null = null
let resizeObserver: ResizeObserver | null = null
let playTimer: ReturnType<typeof setInterval> | null = null

const normalized = computed(() => normalizeBambuGcodeForPreview(props.gcode))

const extrusionColors = computed<string | string[]>(() => {
  const entries = Object.entries(props.toolColors)
    .map(([key, color]) => [
      Number(key),
      color,
    ] as const)
    .filter(([idx, color]) => Number.isInteger(idx) && idx >= 0 && Boolean(color))
    .sort((a, b) => a[0] - b[0])

  if (entries.length === 0)
    return '#10b981'

  const maxIdx = entries.at(-1)![0]
  if (maxIdx === 0)
    return entries[0]![1]

  const palette = Array.from({ length: maxIdx + 1 }, () => entries[0]![1])
  for (const [idx, color] of entries)
    palette[idx] = color
  return palette
})

const currentLayerHeightMm = computed(() => {
  if (!preview || preview.layers.length === 0)
    return null
  const idx = Math.max(0, Math.min(preview.layers.length - 1, currentLayer.value - 1))
  const layer = preview.layers[idx]
  if (!layer)
    return null
  let zVal: number | null = null
  for (const cmd of layer.commands) {
    if (typeof cmd.params?.z === 'number' && Number.isFinite(cmd.params.z))
      zVal = cmd.params.z
  }
  return zVal
})

function stopAnimation(): void {
  if (playTimer !== null) {
    clearInterval(playTimer)
    playTimer = null
  }
  isPlaying.value = false
}

function togglePlayback(): void {
  if (isPlaying.value) {
    stopAnimation()
    return
  }
  if (totalLayers.value <= 1)
    return
  if (currentLayer.value >= totalLayers.value)
    currentLayer.value = 1

  isPlaying.value = true
  playTimer = setInterval(() => {
    if (currentLayer.value >= totalLayers.value) {
      stopAnimation()
      return
    }
    currentLayer.value += 1
  }, 180)
}

function stepLayer(delta: number): void {
  stopAnimation()
  currentLayer.value = Math.max(1, Math.min(totalLayers.value, currentLayer.value + delta))
}

function resetCamera(): void {
  if (!preview)
    return
  preview.camera.position.set(170, 175, 220)
  preview.controls.target.set(0, 6, 0)
  preview.controls.update()
}

function applyRenderState(): void {
  if (!preview)
    return
  preview.startLayer = 1
  preview.endLayer = currentLayer.value
  preview.singleLayerMode = singleLayerMode.value
  preview.renderTravel = showTravel.value
  preview.renderTubes = renderTubes.value
  preview.render()
}

function loadGcodeIntoPreview(): void {
  if (!preview)
    return
  stopAnimation()
  preview.clear()
  preview.extrusionColor = extrusionColors.value
  preview.processGCode(normalized.value.gcode)
  const parsedLayerCount = Math.max(1, preview.layers.length)
  totalLayers.value = parsedLayerCount
  currentLayer.value = parsedLayerCount
  applyRenderState()
}

function hasMeasurableCanvasSize(): boolean {
  const canvas = canvasRef.value
  return Boolean(canvas && canvas.offsetWidth > 0 && canvas.offsetHeight > 0)
}

function initPreviewInstance(): void {
  const canvas = canvasRef.value
  if (!canvas || !hasMeasurableCanvasSize())
    return

  if (preview) {
    preview.dispose()
    preview = null
  }

  try {
    webglError.value = null
    preview = initGcodePreview({
      canvas,
      buildVolume: props.buildVolume,
      backgroundColor: '#111113',
      extrusionColor: extrusionColors.value,
      disableGradient: true,
      travelColor: '#38bdf8',
      renderExtrusion: true,
      renderTravel: showTravel.value,
      renderTubes: renderTubes.value,
      extrusionWidth: 0.45,
      initialCameraPosition: [170, 175, 220],
    })
    preview.controls.target.set(0, 6, 0)
    preview.controls.update()
    loadGcodeIntoPreview()
  }
  catch (err) {
    webglError.value = err instanceof Error
      ? err.message
      : t('files.gcodePreview.webglUnavailable')
  }
}

watch(
  () => [props.gcode, props.toolColors] as const,
  () => {
    if (!preview) {
      initPreviewInstance()
      return
    }
    loadGcodeIntoPreview()
  },
  { deep: true },
)

watch(
  [
    currentLayer,
    singleLayerMode,
    showTravel,
    renderTubes,
  ],
  () => {
    applyRenderState()
  },
)

onMounted(() => {
  initPreviewInstance()
  if (containerRef.value && typeof ResizeObserver !== 'undefined') {
    resizeObserver = new ResizeObserver(() => {
      if (!hasMeasurableCanvasSize())
        return
      if (!preview) {
        initPreviewInstance()
        return
      }
      preview.resize()
      preview.render()
    })
    resizeObserver.observe(containerRef.value)
  }
})

onBeforeUnmount(() => {
  stopAnimation()
  resizeObserver?.disconnect()
  resizeObserver = null
  preview?.dispose()
  preview = null
})
</script>

<template>
  <div class="space-y-3">
    <div
      ref="containerRef"
      data-reka-swipe-ignore
      class="relative h-72 w-full overflow-hidden rounded-xl border border-border bg-zinc-900 sm:h-80"
    >
      <canvas
        ref="canvasRef"
        data-reka-swipe-ignore
        class="block h-full w-full touch-none"
        :aria-label="t('files.gcodePreview.canvasAria')"
      />

      <div
        v-if="webglError"
        class="absolute inset-0 flex items-center justify-center bg-background/90 p-4 text-center text-xs text-destructive"
      >
        {{ webglError }}
      </div>

      <div class="pointer-events-none absolute top-2.5 left-2.5 flex flex-wrap items-center gap-1.5">
        <Badge
          variant="outline"
          class="border-zinc-800 bg-zinc-950/85 px-2 py-1 text-[11px] font-medium tabular-nums text-zinc-200 backdrop-blur-xs"
        >
          <Layers class="h-3 w-3 text-emerald-400" />
          <span>{{ t('files.gcodePreview.layerBadge', { current: currentLayer, total: totalLayers }) }}</span>
          <span
            v-if="currentLayerHeightMm !== null"
            class="text-zinc-400"
          >
            ({{ currentLayerHeightMm.toFixed(2) }}mm)
          </span>
        </Badge>
      </div>

      <div class="absolute top-2.5 right-2.5 flex items-center gap-1.5">
        <TooltipProvider>
          <Tooltip>
            <TooltipTrigger as-child>
              <Button
                type="button"
                variant="outline"
                size="icon"
                :aria-label="t('files.gcodePreview.resetCameraAria')"
                class="border-zinc-800 bg-zinc-950/85 text-zinc-300 backdrop-blur-xs hover:border-zinc-700 hover:bg-zinc-900 hover:text-white"
                @click="resetCamera"
              >
                <RotateCcw class="h-3.5 w-3.5" />
              </Button>
            </TooltipTrigger>
            <TooltipContent>
              {{ t('files.gcodePreview.resetCameraAria') }}
            </TooltipContent>
          </Tooltip>
        </TooltipProvider>
      </div>

      <div class="pointer-events-none absolute bottom-2 left-2.5 rounded bg-zinc-950/75 px-2 py-0.5 text-[10px] text-zinc-400">
        {{ t('files.gcodePreview.controlsHint') }}
      </div>
    </div>

    <!-- Layer scrubber & playback -->
    <div
      data-reka-swipe-ignore
      class="space-y-2.5 rounded-xl border border-border bg-card/60 p-3"
    >
      <div class="flex items-center gap-2">
        <Button
          size="icon"
          variant="secondary"
          class="shrink-0"
          :aria-label="t('files.gcodePreview.previousLayerAria')"
          :disabled="currentLayer <= 1"
          @click="stepLayer(-1)"
        >
          <ChevronLeft class="h-4 w-4" />
        </Button>

        <div
          data-reka-swipe-ignore
          class="min-w-0 flex-1 px-1"
        >
          <Slider
            :model-value="[currentLayer]"
            :min="1"
            :max="Math.max(2, totalLayers)"
            :step="1"
            :disabled="totalLayers <= 1"
            :aria-label="t('files.gcodePreview.layerSliderAria')"
            @update:model-value="(val) => { if (val?.[0] !== undefined) { stopAnimation(); currentLayer = val[0] } }"
          />
        </div>

        <Button
          size="icon"
          variant="secondary"
          class="shrink-0"
          :aria-label="t('files.gcodePreview.nextLayerAria')"
          :disabled="currentLayer >= totalLayers"
          @click="stepLayer(1)"
        >
          <ChevronRight class="h-4 w-4" />
        </Button>

        <Button
          size="sm"
          variant="secondary"
          class="h-8 shrink-0 gap-1 px-2.5 text-xs"
          :disabled="totalLayers <= 1"
          @click="togglePlayback"
        >
          <Pause v-if="isPlaying" class="h-3.5 w-3.5" />
          <Play v-else class="h-3.5 w-3.5" />
          <span>{{ isPlaying ? t('common.actions.pause') : t('common.actions.play') }}</span>
        </Button>
      </div>

      <div class="flex flex-wrap items-center justify-between gap-2 pt-1 text-xs">
        <div class="flex flex-wrap items-center gap-2">
          <Toggle
            v-model="singleLayerMode"
            variant="outline"
            size="sm"
            class="text-[11px] data-[state=on]:border-emerald-500/40 data-[state=on]:bg-emerald-500/15 data-[state=on]:text-emerald-600 dark:data-[state=on]:text-emerald-300"
          >
            {{ t('files.gcodePreview.singleLayerOnly') }}
          </Toggle>

          <Toggle
            v-model="showTravel"
            variant="outline"
            size="sm"
            class="text-[11px] data-[state=on]:border-sky-500/40 data-[state=on]:bg-sky-500/15 data-[state=on]:text-sky-600 dark:data-[state=on]:text-sky-300"
          >
            {{ t('files.gcodePreview.travelMoves') }}
          </Toggle>

          <Toggle
            v-model="renderTubes"
            variant="outline"
            size="sm"
            class="text-[11px] data-[state=on]:border-emerald-500/40 data-[state=on]:bg-emerald-500/15 data-[state=on]:text-emerald-600 dark:data-[state=on]:text-emerald-300"
          >
            {{ t('files.gcodePreview.extrusion3d') }}
          </Toggle>
        </div>

        <div
          v-if="legend.length > 0"
          class="flex flex-wrap items-center gap-2"
        >
          <span
            v-for="item in legend"
            :key="item.slotIndex"
            class="inline-flex items-center gap-1.5 text-[11px] text-muted-foreground"
          >
            <span
              class="h-2.5 w-2.5 rounded-full border border-border"
              :style="{ backgroundColor: item.colorHex }"
            />
            <span>{{ item.label }}</span>
          </span>
        </div>
      </div>
    </div>
  </div>
</template>
