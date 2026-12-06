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
import Button from '@/components/ui/Button.vue'
import Slider from '@/components/ui/Slider.vue'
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
      : '3D WebGL preview is unavailable on this device.'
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
      class="relative h-72 w-full overflow-hidden rounded-xl border border-zinc-800 bg-zinc-900 sm:h-80"
    >
      <canvas
        ref="canvasRef"
        class="block h-full w-full touch-none"
        aria-label="Interactive 3D G-code layer preview"
      />

      <div
        v-if="webglError"
        class="absolute inset-0 flex items-center justify-center bg-zinc-950/90 p-4 text-center text-xs text-rose-300"
      >
        {{ webglError }}
      </div>

      <div class="pointer-events-none absolute top-2.5 left-2.5 flex flex-wrap items-center gap-1.5">
        <span class="inline-flex items-center gap-1 rounded-md border border-zinc-800 bg-zinc-950/85 px-2 py-1 text-[11px] font-medium tabular-nums text-zinc-200 backdrop-blur-xs">
          <Layers class="h-3 w-3 text-emerald-400" />
          <span>Layer {{ currentLayer }} / {{ totalLayers }}</span>
          <span
            v-if="currentLayerHeightMm !== null"
            class="text-zinc-400"
          >
            ({{ currentLayerHeightMm.toFixed(2) }}mm)
          </span>
        </span>
      </div>

      <div class="absolute top-2.5 right-2.5 flex items-center gap-1.5">
        <button
          type="button"
          title="Reset 3D camera"
          aria-label="Reset 3D camera"
          class="flex h-8 w-8 items-center justify-center rounded-lg border border-zinc-800 bg-zinc-950/85 text-zinc-300 backdrop-blur-xs transition hover:border-zinc-700 hover:text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-500"
          @click="resetCamera"
        >
          <RotateCcw class="h-3.5 w-3.5" />
        </button>
      </div>

      <div class="pointer-events-none absolute bottom-2 left-2.5 rounded bg-zinc-950/75 px-2 py-0.5 text-[10px] text-zinc-400">
        Drag to orbit · Pinch / scroll to zoom
      </div>
    </div>

    <!-- Layer scrubber & playback -->
    <div class="space-y-2.5 rounded-xl border border-zinc-800/80 bg-zinc-900/50 p-3">
      <div class="flex items-center gap-2">
        <Button
          size="sm"
          variant="secondary"
          class="h-8 w-8 shrink-0 px-0"
          aria-label="Previous layer"
          :disabled="currentLayer <= 1"
          @click="stepLayer(-1)"
        >
          <ChevronLeft class="h-4 w-4" />
        </Button>

        <div class="min-w-0 flex-1">
          <Slider
            v-model="currentLayer"
            :min="1"
            :max="totalLayers"
            :step="1"
            aria-label="Preview layer"
            @input="stopAnimation"
          />
        </div>

        <Button
          size="sm"
          variant="secondary"
          class="h-8 w-8 shrink-0 px-0"
          aria-label="Next layer"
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
          <span>{{ isPlaying ? 'Pause' : 'Play' }}</span>
        </Button>
      </div>

      <div class="flex flex-wrap items-center justify-between gap-2 pt-1 text-xs">
        <div class="flex flex-wrap items-center gap-2">
          <button
            type="button"
            :aria-pressed="singleLayerMode"
            class="rounded-md border px-2.5 py-1 text-[11px] font-medium transition-colors"
            :class="singleLayerMode
              ? 'border-emerald-500/40 bg-emerald-500/15 text-emerald-300'
              : 'border-zinc-800 bg-zinc-950/70 text-zinc-400 hover:text-zinc-200'"
            @click="singleLayerMode = !singleLayerMode"
          >
            Single Layer Only
          </button>

          <button
            type="button"
            :aria-pressed="showTravel"
            class="rounded-md border px-2.5 py-1 text-[11px] font-medium transition-colors"
            :class="showTravel
              ? 'border-sky-500/40 bg-sky-500/15 text-sky-300'
              : 'border-zinc-800 bg-zinc-950/70 text-zinc-400 hover:text-zinc-200'"
            @click="showTravel = !showTravel"
          >
            Travel Moves
          </button>

          <button
            type="button"
            :aria-pressed="renderTubes"
            class="rounded-md border px-2.5 py-1 text-[11px] font-medium transition-colors"
            :class="renderTubes
              ? 'border-emerald-500/40 bg-emerald-500/15 text-emerald-300'
              : 'border-zinc-800 bg-zinc-950/70 text-zinc-400 hover:text-zinc-200'"
            @click="renderTubes = !renderTubes"
          >
            3D Extrusion
          </button>
        </div>

        <div
          v-if="legend.length > 0"
          class="flex flex-wrap items-center gap-2"
        >
          <span
            v-for="item in legend"
            :key="item.slotIndex"
            class="inline-flex items-center gap-1.5 text-[11px] text-zinc-300"
          >
            <span
              class="h-2.5 w-2.5 rounded-full border border-white/20"
              :style="{ backgroundColor: item.colorHex }"
            />
            <span>{{ item.label }}</span>
          </span>
        </div>
      </div>
    </div>
  </div>
</template>
