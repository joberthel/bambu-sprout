<script setup lang="ts">
import type { ComponentPublicInstance } from 'vue'
import type { TabItem } from '@/components/ui/Tabs.vue'
import {
  AlertCircle,
  CheckCircle2,
  Download,
  FileBox,
  Film,
  Folder,
  Play,
  RefreshCw,
  Search,
  X,
} from '@lucide/vue'
import { computed, onBeforeUnmount, onMounted, ref, useId, watch } from 'vue'
import Badge from '@/components/ui/Badge.vue'
import Button from '@/components/ui/Button.vue'
import Card from '@/components/ui/Card.vue'
import Drawer from '@/components/ui/Drawer.vue'
import Tabs from '@/components/ui/Tabs.vue'

export interface SdCardFile {
  name: string
  path: string
  size: number
  modifiedAt: string
}

interface FilesResponse {
  prints?: SdCardFile[]
  timelapses?: SdCardFile[]
  error?: unknown
}

interface ApiErrorPayload {
  error?: unknown
}

type ActiveTab = 'prints' | 'timelapses'

const props = withDefaults(defineProps<{
  gcodeState?: string
  printerConnected?: boolean
  readOnly?: boolean
  hasAms?: boolean
}>(), {
  gcodeState: 'UNKNOWN',
  printerConnected: false,
  readOnly: false,
  hasAms: false,
})

const BUSY_OR_UNKNOWN_STATES = new Set([
  'RUNNING',
  'PREPARE',
  'PAUSE',
  'UNKNOWN',
])
const FEEDBACK_DISMISS_MS = 6_000

const baseId = useId()
const searchInputId = `${baseId}-search`
const plateInputId = `${baseId}-plate`
const plateErrorId = `${baseId}-plate-error`

const activeTab = ref<ActiveTab>('prints')
const searchQuery = ref('')
const prints = ref<SdCardFile[]>([])
const timelapses = ref<SdCardFile[]>([])
const loading = ref(false)
const loadError = ref<string | null>(null)
const previewFilename = ref<string | null>(null)
const previewVideoEl = ref<HTMLVideoElement | null>(null)

// Remote print modal state
const selectedPrintFile = ref<SdCardFile | null>(null)
const printDrawerOpen = ref(false)
const plateNumber = ref<string | number>('1')
const bedLeveling = ref(true)
const flowCalibration = ref(false)
const recordTimelapse = ref(false)
const useAms = ref(props.hasAms)
const startingPrint = ref(false)
const printError = ref<string | null>(null)
const printSuccess = ref<string | null>(null)

let listAbortController: AbortController | null = null
let printAbortController: AbortController | null = null
let successTimer: ReturnType<typeof setTimeout> | null = null
let previewVideoOwner: string | null = null

const tabs = computed<TabItem[]>(() => [
  { value: 'prints', label: 'Prints', count: prints.value.length },
  { value: 'timelapses', label: 'Timelapses', count: timelapses.value.length },
])

const isPrinterBusyOrUnknown = computed(() =>
  BUSY_OR_UNKNOWN_STATES.has(props.gcodeState),
)

const canStartPrint = computed(() =>
  props.printerConnected && !props.readOnly && !isPrinterBusyOrUnknown.value,
)

const printDisabledReason = computed(() => {
  if (props.readOnly)
    return 'Disabled in read-only mode'
  if (!props.printerConnected)
    return 'Printer is offline'
  if (props.gcodeState === 'UNKNOWN')
    return 'Waiting for printer state'
  if (isPrinterBusyOrUnknown.value)
    return 'Finish or stop the active print first'
  return ''
})

const isSelectedThreeMf = computed(() =>
  selectedPrintFile.value !== null && /\.3mf$/i.test(selectedPrintFile.value.name),
)

function parsePlateNumber(raw: string | number): number | null {
  const trimmed = String(raw).trim()
  if (!/^\d+$/.test(trimmed))
    return null
  const parsed = Number.parseInt(trimmed, 10)
  if (!Number.isSafeInteger(parsed) || parsed < 1 || parsed > 32)
    return null
  return parsed
}

const parsedPlateNumber = computed(() => parsePlateNumber(plateNumber.value))

const plateValidationError = computed(() => {
  if (!isSelectedThreeMf.value)
    return null
  return parsedPlateNumber.value === null
    ? 'Enter a whole build plate number between 1 and 32.'
    : null
})

const normalizedQuery = computed(() => searchQuery.value.trim().toLowerCase())

const filteredPrints = computed(() => {
  const query = normalizedQuery.value
  if (!query)
    return prints.value
  return prints.value.filter(file =>
    file.name.toLowerCase().includes(query) || file.path.toLowerCase().includes(query),
  )
})

const filteredTimelapses = computed(() => {
  const query = normalizedQuery.value
  if (!query)
    return timelapses.value
  return timelapses.value.filter(file =>
    file.name.toLowerCase().includes(query),
  )
})

function formatFileSize(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0)
    return '0 B'
  if (bytes < 1024)
    return `${Math.round(bytes)} B`
  const kb = bytes / 1024
  if (kb < 1024) {
    return `${kb < 10
      ? kb.toFixed(1)
      : Math.round(kb)} KB`
  }
  const mb = kb / 1024
  if (mb < 1024) {
    return `${mb < 10
      ? mb.toFixed(1)
      : Math.round(mb)} MB`
  }
  return `${(mb / 1024).toFixed(2)} GB`
}

function getFolderLabel(filePath: string): string {
  const lastSlash = filePath.lastIndexOf('/')
  if (lastSlash <= 0)
    return '/'
  return filePath.slice(0, lastSlash)
}

function getExtensionBadge(filename: string): string {
  const dot = filename.lastIndexOf('.')
  return dot >= 0
    ? filename.slice(dot + 1).toUpperCase()
    : 'FILE'
}

function timelapsePreviewUrl(filename: string): string {
  return `/api/timelapses/${encodeURIComponent(filename)}`
}

function timelapseDownloadUrl(filename: string): string {
  return `/api/timelapses/${encodeURIComponent(filename)}?download=1`
}

function setPreviewVideoRef(filename: string, el: Element | ComponentPublicInstance | null): void {
  if (el instanceof HTMLVideoElement) {
    previewVideoEl.value = el
    previewVideoOwner = filename
  }
  else if (previewVideoOwner === filename) {
    previewVideoEl.value = null
    previewVideoOwner = null
  }
}

function teardownPreviewVideo(): void {
  const video = previewVideoEl.value
  previewVideoEl.value = null
  previewVideoOwner = null
  if (!video)
    return
  video.pause()
  video.removeAttribute('src')
  video.load()
}

function togglePreview(filename: string): void {
  teardownPreviewVideo()
  previewFilename.value = previewFilename.value === filename
    ? null
    : filename
}

function showSuccessMessage(message: string): void {
  printSuccess.value = message
  if (successTimer)
    clearTimeout(successTimer)
  successTimer = setTimeout(() => {
    printSuccess.value = null
    successTimer = null
  }, FEEDBACK_DISMISS_MS)
}

async function readErrorMessage(response: Response, fallback: string): Promise<string> {
  try {
    const payload = await response.json() as ApiErrorPayload
    if (typeof payload.error === 'string' && payload.error.trim().length > 0)
      return payload.error
  }
  catch {
    // Response may not be JSON
  }
  return fallback
}

async function refresh(): Promise<void> {
  listAbortController?.abort()
  const controller = new AbortController()
  listAbortController = controller

  loading.value = true
  loadError.value = null

  try {
    const response = await fetch('/api/files', { signal: controller.signal })
    if (!response.ok) {
      const msg = await readErrorMessage(response, 'Failed to read files from printer storage')
      throw new Error(msg)
    }
    const data = await response.json() as FilesResponse
    prints.value = Array.isArray(data.prints)
      ? data.prints
      : []
    timelapses.value = Array.isArray(data.timelapses)
      ? data.timelapses
      : []

    if (
      previewFilename.value
      && !timelapses.value.some(file => file.name === previewFilename.value)
    ) {
      teardownPreviewVideo()
      previewFilename.value = null
    }
  }
  catch (err) {
    if (controller.signal.aborted)
      return
    loadError.value = err instanceof Error
      ? err.message
      : 'Unable to reach printer FTPS'
  }
  finally {
    if (listAbortController === controller) {
      listAbortController = null
      loading.value = false
    }
  }
}

function openPrintModal(file: SdCardFile): void {
  if (!canStartPrint.value)
    return
  selectedPrintFile.value = file
  plateNumber.value = '1'
  bedLeveling.value = true
  flowCalibration.value = false
  recordTimelapse.value = false
  useAms.value = props.hasAms
  printError.value = null
  printDrawerOpen.value = true
}

function closePrintModal(): void {
  if (startingPrint.value)
    return
  printDrawerOpen.value = false
  printError.value = null
}

function handleTabChange(value: string): void {
  if (value === 'prints' || value === 'timelapses') {
    if (value !== 'timelapses') {
      teardownPreviewVideo()
      previewFilename.value = null
    }
    activeTab.value = value
  }
}

async function submitStartPrint(): Promise<void> {
  const file = selectedPrintFile.value
  if (!file || startingPrint.value || !canStartPrint.value)
    return

  let validatedPlate = 1
  if (isSelectedThreeMf.value) {
    const parsedPlate = parsePlateNumber(plateNumber.value)
    if (parsedPlate === null) {
      printError.value = 'Enter a whole build plate number between 1 and 32.'
      return
    }
    validatedPlate = parsedPlate
  }

  printAbortController?.abort()
  const controller = new AbortController()
  printAbortController = controller

  startingPrint.value = true
  printError.value = null

  try {
    const response = await fetch('/api/printer/print', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
      },
      body: JSON.stringify({
        filePath: file.path,
        plateNumber: validatedPlate,
        bedLeveling: bedLeveling.value,
        flowCalibration: flowCalibration.value,
        timelapse: recordTimelapse.value,
        useAms: useAms.value,
      }),
      signal: controller.signal,
    })

    if (!response.ok) {
      const msg = await readErrorMessage(response, 'Failed to start print')
      throw new Error(msg)
    }

    printDrawerOpen.value = false
    showSuccessMessage(`Print started: ${file.name}`)
  }
  catch (err) {
    if (controller.signal.aborted)
      return
    printError.value = err instanceof Error
      ? err.message
      : 'Failed to start print'
  }
  finally {
    if (printAbortController === controller) {
      printAbortController = null
      startingPrint.value = false
    }
  }
}

watch(canStartPrint, (allowed) => {
  if (!allowed && printDrawerOpen.value && !startingPrint.value) {
    printDrawerOpen.value = false
    printError.value = null
  }
})

watch(plateNumber, () => {
  if (printError.value)
    printError.value = null
})

watch(filteredTimelapses, (visibleFiles) => {
  if (
    previewFilename.value
    && !visibleFiles.some(file => file.name === previewFilename.value)
  ) {
    teardownPreviewVideo()
    previewFilename.value = null
  }
})

watch(
  () => props.hasAms,
  (nextHasAms) => {
    if (!printDrawerOpen.value)
      useAms.value = nextHasAms
  },
)

onMounted(refresh)

onBeforeUnmount(() => {
  teardownPreviewVideo()
  listAbortController?.abort()
  printAbortController?.abort()
  if (successTimer)
    clearTimeout(successTimer)
})
</script>

<template>
  <Card class="space-y-3">
    <div class="flex items-center justify-between gap-2">
      <div class="min-w-0">
        <h2 class="text-sm font-semibold text-zinc-200">
          Storage &amp; Files
        </h2>
        <p class="text-[11px] text-zinc-500">
          USB / MicroSD models and recorded timelapses
        </p>
      </div>
      <Button
        size="sm"
        variant="secondary"
        :disabled="loading"
        class="shrink-0 gap-1.5"
        @click="refresh"
      >
        <RefreshCw class="h-3.5 w-3.5" :class="{ 'animate-spin': loading }" />
        <span>{{ loading ? 'Loading...' : 'Refresh' }}</span>
      </Button>
    </div>

    <Tabs
      :model-value="activeTab"
      :tabs="tabs"
      aria-label="Printer storage sections"
      @update:model-value="handleTabChange"
    />

    <div class="relative">
      <label :for="searchInputId" class="sr-only">
        Filter {{ activeTab === 'prints' ? 'print files' : 'timelapses' }}
      </label>
      <Search
        aria-hidden="true"
        class="pointer-events-none absolute top-1/2 left-3 h-3.5 w-3.5 -translate-y-1/2 text-zinc-500"
      />
      <input
        :id="searchInputId"
        v-model="searchQuery"
        type="search"
        :placeholder="activeTab === 'prints' ? 'Search .3mf or .gcode files...' : 'Search timelapses...'"
        class="h-9 w-full rounded-lg border border-zinc-800 bg-zinc-950/80 pr-8 pl-8 text-xs text-zinc-100 placeholder:text-zinc-500 focus:border-emerald-500/60 focus:outline-none focus:ring-2 focus:ring-emerald-500/30"
      >
      <button
        v-if="searchQuery.length > 0"
        type="button"
        aria-label="Clear search"
        class="absolute top-1/2 right-2 flex h-5 w-5 -translate-y-1/2 items-center justify-center rounded text-zinc-400 hover:bg-zinc-800 hover:text-zinc-200"
        @click="searchQuery = ''"
      >
        <X class="h-3 w-3" />
      </button>
    </div>

    <div
      v-if="printSuccess"
      role="status"
      class="flex items-center justify-between gap-2 rounded-lg border border-emerald-500/30 bg-emerald-500/10 px-3 py-2 text-xs text-emerald-300"
    >
      <span class="flex min-w-0 items-center gap-1.5">
        <CheckCircle2 class="h-3.5 w-3.5 shrink-0" />
        <span class="truncate">{{ printSuccess }}</span>
      </span>
      <button
        type="button"
        aria-label="Dismiss notification"
        class="shrink-0 text-emerald-300/80 hover:text-emerald-200"
        @click="printSuccess = null"
      >
        <X class="h-3.5 w-3.5" />
      </button>
    </div>

    <div
      v-if="loadError"
      role="alert"
      class="flex items-center justify-between gap-2 rounded-lg border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-xs text-amber-300"
    >
      <span class="flex min-w-0 items-center gap-1.5">
        <AlertCircle class="h-3.5 w-3.5 shrink-0" />
        <span class="truncate">{{ loadError }}</span>
      </span>
      <Button size="sm" variant="ghost" class="h-7 shrink-0 px-2 text-amber-200" @click="refresh">
        Retry
      </Button>
    </div>

    <!-- Prints Tab -->
    <div v-if="activeTab === 'prints'" role="tabpanel" aria-label="Prints">
      <p
        v-if="!loadError && !loading && prints.length === 0"
        class="rounded-lg border border-dashed border-zinc-800 py-6 text-center text-xs text-zinc-400"
      >
        No .3mf or .gcode files found on printer storage.
      </p>
      <p
        v-else-if="!loadError && filteredPrints.length === 0 && prints.length > 0"
        class="py-4 text-center text-xs text-zinc-400"
      >
        No print files match "{{ searchQuery.trim() }}".
      </p>

      <ul v-else-if="filteredPrints.length > 0" class="divide-y divide-zinc-800/80">
        <li
          v-for="file in filteredPrints"
          :key="file.path"
          class="flex items-center justify-between gap-3 py-2.5 first:pt-1 last:pb-0"
        >
          <div class="min-w-0 flex-1 space-y-1">
            <div class="flex items-center gap-1.5">
              <FileBox class="h-3.5 w-3.5 shrink-0 text-emerald-400/80" />
              <span
                class="truncate text-xs font-medium text-zinc-100"
                :title="file.name"
              >
                {{ file.name }}
              </span>
            </div>
            <div class="flex flex-wrap items-center gap-1.5 text-[11px] text-zinc-400">
              <Badge
                variant="outline"
                class="px-1.5 py-0 text-[10px] font-normal text-zinc-400"
              >
                <Folder class="h-2.5 w-2.5" />
                <span>{{ getFolderLabel(file.path) }}</span>
              </Badge>
              <Badge
                variant="secondary"
                class="px-1.5 py-0 text-[10px] font-medium"
              >
                {{ getExtensionBadge(file.name) }}
              </Badge>
              <span class="tabular-nums text-zinc-500">
                {{ formatFileSize(file.size) }}
              </span>
            </div>
          </div>

          <Button
            size="sm"
            variant="default"
            :disabled="!canStartPrint"
            :aria-label="`Print ${file.name}`"
            :title="canStartPrint ? `Print ${file.name}` : printDisabledReason"
            class="h-8 shrink-0 gap-1 px-2.5 text-xs"
            @click="openPrintModal(file)"
          >
            <Play class="h-3 w-3" />
            <span>Print</span>
          </Button>
        </li>
      </ul>

      <p
        v-if="!canStartPrint && prints.length > 0"
        class="mt-2.5 text-[11px] text-zinc-500"
      >
        {{ printDisabledReason }}
      </p>
    </div>

    <!-- Timelapses Tab -->
    <div v-else role="tabpanel" aria-label="Timelapses">
      <p
        v-if="!loadError && !loading && timelapses.length === 0"
        class="rounded-lg border border-dashed border-zinc-800 py-6 text-center text-xs text-zinc-400"
      >
        No timelapse videos found in /timelapse.
      </p>
      <p
        v-else-if="!loadError && filteredTimelapses.length === 0 && timelapses.length > 0"
        class="py-4 text-center text-xs text-zinc-400"
      >
        No timelapses match "{{ searchQuery.trim() }}".
      </p>

      <ul v-else-if="filteredTimelapses.length > 0" class="divide-y divide-zinc-800/80">
        <li
          v-for="file in filteredTimelapses"
          :key="file.path"
          class="space-y-2.5 py-2.5 first:pt-1 last:pb-0"
        >
          <div class="flex items-center justify-between gap-2">
            <div class="min-w-0 flex-1 space-y-0.5">
              <div class="flex items-center gap-1.5">
                <Film class="h-3.5 w-3.5 shrink-0 text-sky-400/80" />
                <span
                  class="truncate text-xs font-medium text-zinc-100"
                  :title="file.name"
                >
                  {{ file.name }}
                </span>
              </div>
              <p class="text-[11px] tabular-nums text-zinc-500">
                {{ formatFileSize(file.size) }}
              </p>
            </div>

            <div class="flex shrink-0 items-center gap-1.5">
              <Button
                size="sm"
                :variant="previewFilename === file.name ? 'default' : 'secondary'"
                :aria-expanded="previewFilename === file.name"
                :aria-label="previewFilename === file.name ? `Hide preview for ${file.name}` : `Preview ${file.name}`"
                class="h-8 gap-1 px-2.5 text-xs"
                @click="togglePreview(file.name)"
              >
                <Play v-if="previewFilename !== file.name" class="h-3 w-3" />
                <X v-else class="h-3 w-3" />
                <span>{{ previewFilename === file.name ? 'Hide' : 'Preview' }}</span>
              </Button>
              <a
                :href="timelapseDownloadUrl(file.name)"
                :download="file.name"
                class="inline-flex h-8 items-center justify-center gap-1 rounded-lg bg-zinc-800 px-2.5 text-xs font-medium text-zinc-100 transition hover:bg-zinc-700 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-500"
                :aria-label="`Download ${file.name}`"
              >
                <Download class="h-3 w-3" />
                <span>Download</span>
              </a>
            </div>
          </div>

          <div
            v-if="previewFilename === file.name"
            class="overflow-hidden rounded-xl border border-zinc-800 bg-black"
          >
            <video
              :ref="el => setPreviewVideoRef(file.name, el)"
              controls
              playsinline
              preload="metadata"
              :src="timelapsePreviewUrl(file.name)"
              :aria-label="`Timelapse preview: ${file.name}`"
              class="aspect-video w-full bg-black"
            />
          </div>
        </li>
      </ul>
    </div>

    <!-- Print Confirmation & Options Drawer -->
    <Drawer
      :open="printDrawerOpen"
      title="Start Print"
      :description="selectedPrintFile ? selectedPrintFile.name : undefined"
      @update:open="(next) => { if (!next) closePrintModal() }"
    >
      <form
        v-if="selectedPrintFile"
        novalidate
        class="space-y-4"
        @submit.prevent="submitStartPrint"
      >
        <div class="flex flex-wrap items-center gap-2 rounded-xl border border-zinc-800/80 bg-zinc-900/60 px-3 py-2.5 text-xs">
          <Badge variant="outline" class="px-2 py-0.5 text-[11px]">
            <Folder class="h-3 w-3" />
            <span>{{ selectedPrintFile.path }}</span>
          </Badge>
          <span class="tabular-nums text-zinc-400">
            {{ formatFileSize(selectedPrintFile.size) }}
          </span>
        </div>

        <div v-if="isSelectedThreeMf" class="space-y-1.5 rounded-xl border border-zinc-800/80 bg-zinc-900/40 px-3 py-2.5">
          <div class="flex items-center justify-between gap-3">
            <div>
              <label :for="plateInputId" class="text-xs font-medium text-zinc-200">
                Build Plate
              </label>
              <p class="text-[11px] text-zinc-500">
                Plate index inside the .3mf project (1–32)
              </p>
            </div>
            <input
              :id="plateInputId"
              v-model="plateNumber"
              type="number"
              inputmode="numeric"
              min="1"
              max="32"
              step="1"
              :aria-invalid="plateValidationError ? 'true' : undefined"
              :aria-describedby="plateValidationError ? plateErrorId : undefined"
              class="h-9 w-20 rounded-lg border bg-zinc-950 px-2.5 text-center text-xs font-semibold tabular-nums text-zinc-100 focus:outline-none focus:ring-2"
              :class="plateValidationError
                ? 'border-rose-500/70 focus:border-rose-500 focus:ring-rose-500/30'
                : 'border-zinc-700 focus:border-emerald-500 focus:ring-emerald-500/30'"
            >
          </div>
          <p
            v-if="plateValidationError"
            :id="plateErrorId"
            role="alert"
            class="text-[11px] text-rose-300"
          >
            {{ plateValidationError }}
          </p>
        </div>

        <div class="space-y-2">
          <label class="flex cursor-pointer items-center justify-between gap-3 rounded-xl border border-zinc-800/80 bg-zinc-900/40 px-3 py-2.5">
            <div>
              <span class="block text-xs font-medium text-zinc-200">Auto Bed Leveling</span>
              <span class="block text-[11px] text-zinc-500">Probe bed mesh before starting</span>
            </div>
            <input
              v-model="bedLeveling"
              type="checkbox"
              class="h-4 w-4 rounded border-zinc-700 bg-zinc-950 accent-emerald-500"
            >
          </label>

          <label class="flex cursor-pointer items-center justify-between gap-3 rounded-xl border border-zinc-800/80 bg-zinc-900/40 px-3 py-2.5">
            <div>
              <span class="block text-xs font-medium text-zinc-200">Flow Dynamics Calibration</span>
              <span class="block text-[11px] text-zinc-500">Run extrusion flow calibration</span>
            </div>
            <input
              v-model="flowCalibration"
              type="checkbox"
              class="h-4 w-4 rounded border-zinc-700 bg-zinc-950 accent-emerald-500"
            >
          </label>

          <label class="flex cursor-pointer items-center justify-between gap-3 rounded-xl border border-zinc-800/80 bg-zinc-900/40 px-3 py-2.5">
            <div>
              <span class="block text-xs font-medium text-zinc-200">Record Timelapse</span>
              <span class="block text-[11px] text-zinc-500">Capture timelapse video to storage</span>
            </div>
            <input
              v-model="recordTimelapse"
              type="checkbox"
              class="h-4 w-4 rounded border-zinc-700 bg-zinc-950 accent-emerald-500"
            >
          </label>

          <label class="flex cursor-pointer items-center justify-between gap-3 rounded-xl border border-zinc-800/80 bg-zinc-900/40 px-3 py-2.5">
            <div>
              <span class="block text-xs font-medium text-zinc-200">Use AMS</span>
              <span class="block text-[11px] text-zinc-500">
                {{ hasAms ? 'Feed filament from connected AMS unit' : 'No AMS detected — will use external spool if off' }}
              </span>
            </div>
            <input
              v-model="useAms"
              type="checkbox"
              class="h-4 w-4 rounded border-zinc-700 bg-zinc-950 accent-emerald-500"
            >
          </label>
        </div>

        <div
          v-if="printError"
          role="alert"
          class="flex items-center gap-2 rounded-lg border border-rose-500/30 bg-rose-500/10 px-3 py-2 text-xs text-rose-300"
        >
          <AlertCircle class="h-3.5 w-3.5 shrink-0" />
          <span>{{ printError }}</span>
        </div>

        <div class="flex flex-col-reverse gap-2 pt-1 sm:flex-row sm:justify-end">
          <Button
            variant="secondary"
            class="h-10 w-full sm:w-auto"
            :disabled="startingPrint"
            @click="closePrintModal"
          >
            Cancel
          </Button>
          <Button
            type="submit"
            variant="default"
            class="h-10 w-full gap-1.5 sm:w-auto"
            :disabled="startingPrint || !canStartPrint || Boolean(plateValidationError)"
          >
            <Play class="h-3.5 w-3.5" />
            <span>{{ startingPrint ? 'Starting...' : 'Start Print' }}</span>
          </Button>
        </div>
      </form>
    </Drawer>
  </Card>
</template>
