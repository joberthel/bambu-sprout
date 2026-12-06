<script setup lang="ts">
import type { ComponentPublicInstance } from 'vue'
import type { TabItem } from '@/components/ui/Tabs.vue'
import type { PrinterStorageState, StoragePoolState } from '@/composables/usePrinterWs'
import type { PrinterFile, StorageSource } from '@/lib/printerFiles'
import {
  AlertCircle,
  CheckCircle2,
  Download,
  FileBox,
  Film,
  Folder,
  HardDrive,
  Play,
  RefreshCw,
  Search,
  Upload,
  Usb,
  X,
} from '@lucide/vue'
import { computed, onBeforeUnmount, onMounted, ref, useId, watch } from 'vue'
import Badge from '@/components/ui/Badge.vue'
import Button from '@/components/ui/Button.vue'
import Card from '@/components/ui/Card.vue'
import Drawer from '@/components/ui/Drawer.vue'
import Tabs from '@/components/ui/Tabs.vue'
import UploadPrintDrawer from '@/components/UploadPrintDrawer.vue'
import {
  BUSY_OR_UNKNOWN_STATES,
  formatCapacityKb,
  formatFileSize,
  getExtensionBadge,
  parsePlateNumber,
} from '@/lib/printerFiles'

export type { PrinterFile, StorageSource }

interface FilesResponse {
  prints?: PrinterFile[]
  timelapses?: PrinterFile[]
  error?: unknown
}

interface ApiErrorPayload {
  error?: unknown
}

type ActiveTab = 'prints' | 'timelapses'
type StorageFilter = 'all' | StorageSource

const props = withDefaults(defineProps<{
  gcodeState?: string
  printerConnected?: boolean
  readOnly?: boolean
  hasAms?: boolean
  storage?: PrinterStorageState
}>(), {
  gcodeState: 'UNKNOWN',
  printerConnected: false,
  readOnly: false,
  hasAms: false,
  storage: () => ({
    internal: { available: false, freeKb: 0, totalKb: 0 },
    usb: { available: false, freeKb: 0, totalKb: 0 },
  }),
})

const FEEDBACK_DISMISS_MS = 6_000

const baseId = useId()
const searchInputId = `${baseId}-search`
const plateInputId = `${baseId}-plate`
const plateErrorId = `${baseId}-plate-error`

const activeTab = ref<ActiveTab>('prints')
const storageFilter = ref<StorageFilter>('all')
const searchQuery = ref('')
const prints = ref<PrinterFile[]>([])
const timelapses = ref<PrinterFile[]>([])
const loading = ref(false)
const loadError = ref<string | null>(null)
const previewKey = ref<string | null>(null)
const previewVideoEl = ref<HTMLVideoElement | null>(null)

// Remote print modal state
const selectedPrintFile = ref<PrinterFile | null>(null)
const printDrawerOpen = ref(false)
const uploadDrawerOpen = ref(false)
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

const activeFiles = computed(() =>
  activeTab.value === 'prints'
    ? prints.value
    : timelapses.value,
)

const storageFilterOptions = computed<Array<{ value: StorageFilter, label: string, count: number }>>(() => {
  const files = activeFiles.value
  let internalCount = 0
  let usbCount = 0
  for (const file of files) {
    if (file.storage === 'internal')
      internalCount += 1
    else
      usbCount += 1
  }
  return [
    { value: 'all', label: 'All', count: files.length },
    { value: 'internal', label: 'Internal', count: internalCount },
    { value: 'usb', label: 'USB', count: usbCount },
  ]
})

const isPrinterBusyOrUnknown = computed(() =>
  BUSY_OR_UNKNOWN_STATES.has(props.gcodeState),
)

const canUploadFile = computed(() =>
  props.printerConnected && !props.readOnly,
)

const uploadDisabledReason = computed(() => {
  if (props.readOnly)
    return 'Disabled in read-only mode'
  if (!props.printerConnected)
    return 'Printer is offline'
  return ''
})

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

const parsedPlateNumber = computed(() => parsePlateNumber(plateNumber.value))

const plateValidationError = computed(() => {
  if (!isSelectedThreeMf.value)
    return null
  return parsedPlateNumber.value === null
    ? 'Enter a whole build plate number between 1 and 32.'
    : null
})

const normalizedQuery = computed(() => searchQuery.value.trim().toLowerCase())

function matchesStorageFilter(file: PrinterFile): boolean {
  return storageFilter.value === 'all' || file.storage === storageFilter.value
}

const filteredPrints = computed(() => {
  const query = normalizedQuery.value
  return prints.value.filter((file) => {
    if (!matchesStorageFilter(file))
      return false
    if (!query)
      return true
    return file.name.toLowerCase().includes(query) || file.path.toLowerCase().includes(query)
  })
})

const filteredTimelapses = computed(() => {
  const query = normalizedQuery.value
  return timelapses.value.filter((file) => {
    if (!matchesStorageFilter(file))
      return false
    if (!query)
      return true
    return file.name.toLowerCase().includes(query)
  })
})

function formatStorageSummary(pool: StoragePoolState, unavailableLabel: string): string {
  if (!pool.available)
    return unavailableLabel
  if (pool.totalKb <= 0)
    return 'Available'
  return `${formatCapacityKb(pool.freeKb)} free / ${formatCapacityKb(pool.totalKb)}`
}

function getStorageUsedPercent(pool: StoragePoolState): number {
  if (!pool.available || pool.totalKb <= 0)
    return 0
  const used = Math.max(0, pool.totalKb - pool.freeKb)
  return Math.max(0, Math.min(100, Math.round((used / pool.totalKb) * 100)))
}

function getStorageLabel(source: StorageSource): string {
  return source === 'internal'
    ? 'Internal'
    : 'USB'
}

function getFolderLabel(file: PrinterFile): string {
  if (file.storage === 'internal') {
    if (file.path.startsWith('/userdata/model/history/'))
      return 'History'
    if (file.path.startsWith('/userdata/model/bbl/'))
      return 'Built-in'
  }
  const lastSlash = file.path.lastIndexOf('/')
  if (lastSlash <= 0)
    return '/'
  return file.path.slice(0, lastSlash)
}

function fileItemKey(file: PrinterFile): string {
  return `${file.storage}:${file.path}`
}

function timelapseKey(file: PrinterFile): string {
  return `${file.storage}:${file.name}`
}

function timelapsePreviewUrl(file: PrinterFile): string {
  return `/api/timelapses/${encodeURIComponent(file.name)}?storage=${encodeURIComponent(file.storage)}`
}

function timelapseDownloadUrl(file: PrinterFile): string {
  return `/api/timelapses/${encodeURIComponent(file.name)}?download=1&storage=${encodeURIComponent(file.storage)}`
}

function normalizeFileEntry(raw: Partial<PrinterFile>): PrinterFile | null {
  if (typeof raw.name !== 'string' || typeof raw.path !== 'string')
    return null
  const storage: StorageSource = raw.storage === 'internal'
    ? 'internal'
    : 'usb'
  return {
    name: raw.name,
    path: raw.path,
    size: typeof raw.size === 'number' && Number.isFinite(raw.size)
      ? raw.size
      : 0,
    modifiedAt: typeof raw.modifiedAt === 'string'
      ? raw.modifiedAt
      : '',
    storage,
  }
}

function setPreviewVideoRef(key: string, el: Element | ComponentPublicInstance | null): void {
  if (el instanceof HTMLVideoElement) {
    previewVideoEl.value = el
    previewVideoOwner = key
  }
  else if (previewVideoOwner === key) {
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

function togglePreview(file: PrinterFile): void {
  const key = timelapseKey(file)
  teardownPreviewVideo()
  previewKey.value = previewKey.value === key
    ? null
    : key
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
          .map(entry => normalizeFileEntry(entry))
          .filter((entry): entry is PrinterFile => entry !== null)
      : []
    timelapses.value = Array.isArray(data.timelapses)
      ? data.timelapses
          .map(entry => normalizeFileEntry(entry))
          .filter((entry): entry is PrinterFile => entry !== null)
      : []

    if (
      previewKey.value
      && !timelapses.value.some(file => timelapseKey(file) === previewKey.value)
    ) {
      teardownPreviewVideo()
      previewKey.value = null
    }
  }
  catch (err) {
    if (controller.signal.aborted)
      return
    loadError.value = err instanceof Error
      ? err.message
      : 'Unable to reach printer storage'
  }
  finally {
    if (listAbortController === controller) {
      listAbortController = null
      loading.value = false
    }
  }
}

function openPrintModal(file: PrinterFile): void {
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
      previewKey.value = null
    }
    activeTab.value = value
  }
}

function handleFileUploaded(payload: { file: PrinterFile, startedPrint: boolean }): void {
  teardownPreviewVideo()
  previewKey.value = null
  activeTab.value = 'prints'
  const targetLabel = getStorageLabel(payload.file.storage)
  showSuccessMessage(
    payload.startedPrint
      ? `Uploaded & started print: ${payload.file.name}`
      : `Uploaded to ${targetLabel}: ${payload.file.name}`,
  )
  void refresh()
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
        storage: file.storage,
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
    previewKey.value
    && !visibleFiles.some(file => timelapseKey(file) === previewKey.value)
  ) {
    teardownPreviewVideo()
    previewKey.value = null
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

defineExpose({ refresh })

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
          Printer Storage
        </h2>
        <p class="text-[11px] text-zinc-500">
          Internal Storage &amp; USB Stick models and timelapses
        </p>
      </div>
      <div class="flex shrink-0 items-center gap-1.5">
        <Button
          size="sm"
          variant="default"
          :disabled="!canUploadFile"
          :title="canUploadFile ? 'Upload sliced .3mf or .gcode file' : uploadDisabledReason"
          class="gap-1.5"
          @click="uploadDrawerOpen = true"
        >
          <Upload class="h-3.5 w-3.5" />
          <span>Upload</span>
        </Button>
        <Button
          size="sm"
          variant="secondary"
          :disabled="loading"
          class="gap-1.5"
          @click="refresh"
        >
          <RefreshCw class="h-3.5 w-3.5" :class="{ 'animate-spin': loading }" />
          <span>{{ loading ? 'Loading...' : 'Refresh' }}</span>
        </Button>
      </div>
    </div>

    <!-- Storage Capacity Strip -->
    <div class="grid grid-cols-1 gap-2 sm:grid-cols-2">
      <div class="rounded-lg border border-zinc-800/80 bg-zinc-950/60 px-3 py-2">
        <div class="flex items-center justify-between gap-2 text-xs">
          <span class="flex items-center gap-1.5 font-medium text-zinc-200">
            <HardDrive class="h-3.5 w-3.5 text-sky-400" aria-hidden="true" />
            <span>Internal Storage</span>
          </span>
          <span
            class="truncate text-[11px] tabular-nums"
            :class="storage.internal.available ? 'text-zinc-300' : 'text-zinc-500'"
          >
            {{ formatStorageSummary(storage.internal, 'Unavailable') }}
          </span>
        </div>
        <div
          v-if="storage.internal.available && storage.internal.totalKb > 0"
          class="mt-1.5 h-1.5 w-full overflow-hidden rounded-full bg-zinc-800"
        >
          <div
            class="h-full rounded-full bg-sky-400/80 transition-all"
            :style="{ width: `${getStorageUsedPercent(storage.internal)}%` }"
          />
        </div>
      </div>

      <div class="rounded-lg border border-zinc-800/80 bg-zinc-950/60 px-3 py-2">
        <div class="flex items-center justify-between gap-2 text-xs">
          <span class="flex items-center gap-1.5 font-medium text-zinc-200">
            <Usb class="h-3.5 w-3.5 text-emerald-400" aria-hidden="true" />
            <span>USB Stick</span>
          </span>
          <span
            class="truncate text-[11px] tabular-nums"
            :class="storage.usb.available ? 'text-zinc-300' : 'text-zinc-500'"
          >
            {{ formatStorageSummary(storage.usb, 'Not inserted') }}
          </span>
        </div>
        <div
          v-if="storage.usb.available && storage.usb.totalKb > 0"
          class="mt-1.5 h-1.5 w-full overflow-hidden rounded-full bg-zinc-800"
        >
          <div
            class="h-full rounded-full bg-emerald-400/80 transition-all"
            :style="{ width: `${getStorageUsedPercent(storage.usb)}%` }"
          />
        </div>
      </div>
    </div>

    <Tabs
      :model-value="activeTab"
      :tabs="tabs"
      aria-label="Printer storage sections"
      @update:model-value="handleTabChange"
    />

    <!-- Storage Filter Pills -->
    <div
      role="group"
      aria-label="Filter by storage source"
      class="flex flex-wrap items-center gap-1.5"
    >
      <button
        v-for="option in storageFilterOptions"
        :key="option.value"
        type="button"
        :aria-pressed="storageFilter === option.value"
        class="inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-[11px] font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-500"
        :class="storageFilter === option.value
          ? 'border-emerald-500/40 bg-emerald-500/15 text-emerald-300'
          : 'border-zinc-800 bg-zinc-950/70 text-zinc-400 hover:border-zinc-700 hover:text-zinc-200'"
        @click="storageFilter = option.value"
      >
        <span>{{ option.label }}</span>
        <span
          class="tabular-nums"
          :class="storageFilter === option.value ? 'text-emerald-200/80' : 'text-zinc-500'"
        >
          {{ option.count }}
        </span>
      </button>
    </div>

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
        {{ normalizedQuery
          ? `No print files match "${searchQuery.trim()}".`
          : `No print files found on ${storageFilter === 'internal' ? 'Internal' : 'USB'} storage.` }}
      </p>

      <ul v-else-if="filteredPrints.length > 0" class="divide-y divide-zinc-800/80">
        <li
          v-for="file in filteredPrints"
          :key="fileItemKey(file)"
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
                class="px-1.5 py-0 text-[10px] font-medium"
                :class="file.storage === 'internal'
                  ? 'border-sky-500/30 bg-sky-500/10 text-sky-300'
                  : 'border-emerald-500/30 bg-emerald-500/10 text-emerald-300'"
              >
                <HardDrive v-if="file.storage === 'internal'" class="h-2.5 w-2.5" aria-hidden="true" />
                <Usb v-else class="h-2.5 w-2.5" aria-hidden="true" />
                <span>{{ getStorageLabel(file.storage) }}</span>
              </Badge>
              <Badge
                variant="outline"
                class="px-1.5 py-0 text-[10px] font-normal text-zinc-400"
                :title="file.path"
              >
                <Folder class="h-2.5 w-2.5" aria-hidden="true" />
                <span>{{ getFolderLabel(file) }}</span>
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
        No timelapse videos found on printer storage.
      </p>
      <p
        v-else-if="!loadError && filteredTimelapses.length === 0 && timelapses.length > 0"
        class="py-4 text-center text-xs text-zinc-400"
      >
        {{ normalizedQuery
          ? `No timelapses match "${searchQuery.trim()}".`
          : `No timelapses found on ${storageFilter === 'internal' ? 'Internal' : 'USB'} storage.` }}
      </p>

      <ul v-else-if="filteredTimelapses.length > 0" class="divide-y divide-zinc-800/80">
        <li
          v-for="file in filteredTimelapses"
          :key="fileItemKey(file)"
          class="space-y-2.5 py-2.5 first:pt-1 last:pb-0"
        >
          <div class="flex items-center justify-between gap-2">
            <div class="min-w-0 flex-1 space-y-1">
              <div class="flex items-center gap-1.5">
                <Film class="h-3.5 w-3.5 shrink-0 text-sky-400/80" />
                <span
                  class="truncate text-xs font-medium text-zinc-100"
                  :title="file.name"
                >
                  {{ file.name }}
                </span>
              </div>
              <div class="flex flex-wrap items-center gap-1.5 text-[11px]">
                <Badge
                  variant="outline"
                  class="px-1.5 py-0 text-[10px] font-medium"
                  :class="file.storage === 'internal'
                    ? 'border-sky-500/30 bg-sky-500/10 text-sky-300'
                    : 'border-emerald-500/30 bg-emerald-500/10 text-emerald-300'"
                >
                  <HardDrive v-if="file.storage === 'internal'" class="h-2.5 w-2.5" aria-hidden="true" />
                  <Usb v-else class="h-2.5 w-2.5" aria-hidden="true" />
                  <span>{{ getStorageLabel(file.storage) }}</span>
                </Badge>
                <span class="tabular-nums text-zinc-500">
                  {{ formatFileSize(file.size) }}
                </span>
              </div>
            </div>

            <div class="flex shrink-0 items-center gap-1.5">
              <Button
                size="sm"
                :variant="previewKey === timelapseKey(file) ? 'default' : 'secondary'"
                :aria-expanded="previewKey === timelapseKey(file)"
                :aria-label="previewKey === timelapseKey(file) ? `Hide preview for ${file.name}` : `Preview ${file.name}`"
                class="h-8 gap-1 px-2.5 text-xs"
                @click="togglePreview(file)"
              >
                <Play v-if="previewKey !== timelapseKey(file)" class="h-3 w-3" />
                <X v-else class="h-3 w-3" />
                <span>{{ previewKey === timelapseKey(file) ? 'Hide' : 'Preview' }}</span>
              </Button>
              <a
                :href="timelapseDownloadUrl(file)"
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
            v-if="previewKey === timelapseKey(file)"
            class="overflow-hidden rounded-xl border border-zinc-800 bg-black"
          >
            <video
              :ref="el => setPreviewVideoRef(timelapseKey(file), el)"
              controls
              playsinline
              preload="metadata"
              :src="timelapsePreviewUrl(file)"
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
          <Badge
            variant="outline"
            class="px-2 py-0.5 text-[11px]"
            :class="selectedPrintFile.storage === 'internal'
              ? 'border-sky-500/30 bg-sky-500/10 text-sky-300'
              : 'border-emerald-500/30 bg-emerald-500/10 text-emerald-300'"
          >
            <HardDrive v-if="selectedPrintFile.storage === 'internal'" class="h-3 w-3" aria-hidden="true" />
            <Usb v-else class="h-3 w-3" aria-hidden="true" />
            <span>{{ getStorageLabel(selectedPrintFile.storage) }}</span>
          </Badge>
          <Badge variant="outline" class="max-w-full truncate px-2 py-0.5 text-[11px]">
            <Folder class="h-3 w-3 shrink-0" aria-hidden="true" />
            <span class="truncate">{{ selectedPrintFile.path }}</span>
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
              <span class="block text-[11px] text-zinc-500">Capture timelapse video to printer storage</span>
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

    <UploadPrintDrawer
      :open="uploadDrawerOpen"
      :gcode-state="gcodeState"
      :printer-connected="printerConnected"
      :read-only="readOnly"
      :has-ams="hasAms"
      :storage="storage"
      :preferred-storage="storageFilter === 'all' ? undefined : storageFilter"
      @update:open="uploadDrawerOpen = $event"
      @uploaded="handleFileUploaded"
    />
  </Card>
</template>
