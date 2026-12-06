<script setup lang="ts">
import type { ComponentPublicInstance } from 'vue'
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
import { Alert, AlertAction, AlertDescription } from '@/components/ui/alert'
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
  Drawer,
  DrawerClose,
  DrawerContent,
  DrawerDescription,
  DrawerFooter,
  DrawerHeader,
  DrawerTitle,
} from '@/components/ui/drawer'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Progress } from '@/components/ui/progress'
import { Switch } from '@/components/ui/switch'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group'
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
const bedLevelingId = `${baseId}-bed-leveling`
const flowCalibrationId = `${baseId}-flow-calibration`
const recordTimelapseId = `${baseId}-record-timelapse`
const useAmsId = `${baseId}-use-ams`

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

function handlePrintDrawerOpenChange(next: boolean, details?: { cancel: () => void }): void {
  if (next)
    return
  if (startingPrint.value) {
    details?.cancel()
    return
  }
  closePrintModal()
}

function handleTabChange(value: string | number): void {
  if (value === 'prints' || value === 'timelapses') {
    if (value !== 'timelapses') {
      teardownPreviewVideo()
      previewKey.value = null
    }
    activeTab.value = value
  }
}

function handleStorageFilterChange(value: unknown): void {
  if (value === 'all' || value === 'internal' || value === 'usb')
    storageFilter.value = value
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
  <Card class="gap-3">
    <CardHeader class="gap-1">
      <CardTitle class="text-sm font-semibold">
        Printer Storage
      </CardTitle>
      <CardDescription class="text-[11px]">
        Internal Storage &amp; USB Stick models and timelapses
      </CardDescription>
      <CardAction class="flex shrink-0 items-center gap-1.5">
        <Button
          size="sm"
          variant="default"
          :disabled="!canUploadFile"
          :title="canUploadFile ? 'Upload sliced .3mf or .gcode file' : uploadDisabledReason"
          class="gap-1.5"
          @click="uploadDrawerOpen = true"
        >
          <Upload class="size-3.5" />
          <span>Upload</span>
        </Button>
        <Button
          size="sm"
          variant="secondary"
          :disabled="loading"
          class="gap-1.5"
          @click="refresh"
        >
          <RefreshCw class="size-3.5" :class="{ 'animate-spin': loading }" />
          <span>{{ loading ? 'Loading...' : 'Refresh' }}</span>
        </Button>
      </CardAction>
    </CardHeader>

    <CardContent class="space-y-3">
      <!-- Storage Capacity Strip -->
      <div class="grid grid-cols-1 gap-2 sm:grid-cols-2">
        <div class="rounded-lg border border-border bg-muted/40 px-3 py-2">
          <div class="flex items-center justify-between gap-2 text-xs">
            <span class="flex items-center gap-1.5 font-medium text-foreground">
              <HardDrive class="size-3.5 text-sky-400" aria-hidden="true" />
              <span>Internal Storage</span>
            </span>
            <span
              class="truncate text-[11px] tabular-nums"
              :class="storage.internal.available ? 'text-foreground/85' : 'text-muted-foreground'"
            >
              {{ formatStorageSummary(storage.internal, 'Unavailable') }}
            </span>
          </div>
          <Progress
            v-if="storage.internal.available && storage.internal.totalKb > 0"
            :model-value="getStorageUsedPercent(storage.internal)"
            aria-label="Internal storage used"
            class="mt-1.5 h-1.5 **:data-[slot=progress-indicator]:bg-sky-400"
          />
        </div>

        <div class="rounded-lg border border-border bg-muted/40 px-3 py-2">
          <div class="flex items-center justify-between gap-2 text-xs">
            <span class="flex items-center gap-1.5 font-medium text-foreground">
              <Usb class="size-3.5 text-emerald-400" aria-hidden="true" />
              <span>USB Stick</span>
            </span>
            <span
              class="truncate text-[11px] tabular-nums"
              :class="storage.usb.available ? 'text-foreground/85' : 'text-muted-foreground'"
            >
              {{ formatStorageSummary(storage.usb, 'Not inserted') }}
            </span>
          </div>
          <Progress
            v-if="storage.usb.available && storage.usb.totalKb > 0"
            :model-value="getStorageUsedPercent(storage.usb)"
            aria-label="USB stick storage used"
            class="mt-1.5 h-1.5 **:data-[slot=progress-indicator]:bg-emerald-400"
          />
        </div>
      </div>

      <Tabs
        :model-value="activeTab"
        class="gap-3"
        @update:model-value="handleTabChange"
      >
        <TabsList aria-label="Printer storage sections" class="grid w-full grid-cols-2">
          <TabsTrigger value="prints" class="gap-1.5 text-xs">
            <span>Prints</span>
            <Badge variant="secondary" class="h-4 min-w-4 px-1.5 text-[10px] tabular-nums">
              {{ prints.length }}
            </Badge>
          </TabsTrigger>
          <TabsTrigger value="timelapses" class="gap-1.5 text-xs">
            <span>Timelapses</span>
            <Badge variant="secondary" class="h-4 min-w-4 px-1.5 text-[10px] tabular-nums">
              {{ timelapses.length }}
            </Badge>
          </TabsTrigger>
        </TabsList>

        <!-- Storage Filter Pills -->
        <ToggleGroup
          type="single"
          :model-value="storageFilter"
          variant="outline"
          size="sm"
          :spacing="1"
          aria-label="Filter by storage source"
          class="flex w-full flex-wrap items-center gap-1.5"
          @update:model-value="handleStorageFilterChange"
        >
          <ToggleGroupItem
            v-for="option in storageFilterOptions"
            :key="option.value"
            :value="option.value"
            class="gap-1.5 rounded-full px-2.5 text-[11px] data-[state=on]:border-primary/40 data-[state=on]:bg-primary/15 data-[state=on]:text-primary"
          >
            <span>{{ option.label }}</span>
            <span class="tabular-nums opacity-75">
              {{ option.count }}
            </span>
          </ToggleGroupItem>
        </ToggleGroup>

        <!-- Search Input -->
        <div class="relative">
          <Label :for="searchInputId" class="sr-only">
            Filter {{ activeTab === 'prints' ? 'print files' : 'timelapses' }}
          </Label>
          <Search
            aria-hidden="true"
            class="pointer-events-none absolute top-1/2 left-3 size-3.5 -translate-y-1/2 text-muted-foreground"
          />
          <Input
            :id="searchInputId"
            :model-value="searchQuery"
            type="search"
            :placeholder="activeTab === 'prints' ? 'Search .3mf or .gcode files...' : 'Search timelapses...'"
            class="h-9 pr-8 pl-8 text-xs md:text-xs"
            @update:model-value="val => searchQuery = String(val)"
          />
          <Button
            v-if="searchQuery.length > 0"
            type="button"
            variant="ghost"
            size="icon-xs"
            aria-label="Clear search"
            class="absolute top-1/2 right-1.5 -translate-y-1/2 text-muted-foreground"
            @click="searchQuery = ''"
          >
            <X class="size-3" />
          </Button>
        </div>

        <Alert
          v-if="printSuccess"
          role="status"
          class="border-emerald-500/30 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300"
        >
          <CheckCircle2 class="size-4" />
          <AlertDescription class="truncate text-xs text-current">
            {{ printSuccess }}
          </AlertDescription>
          <AlertAction>
            <Button
              type="button"
              variant="ghost"
              size="icon-xs"
              aria-label="Dismiss notification"
              class="text-current hover:bg-emerald-500/15"
              @click="printSuccess = null"
            >
              <X class="size-3.5" />
            </Button>
          </AlertAction>
        </Alert>

        <Alert
          v-if="loadError"
          class="border-amber-500/30 bg-amber-500/10 text-amber-700 dark:text-amber-300"
        >
          <AlertCircle class="size-4" />
          <AlertDescription class="truncate text-xs text-current">
            {{ loadError }}
          </AlertDescription>
          <AlertAction>
            <Button
              type="button"
              size="xs"
              variant="ghost"
              class="text-current hover:bg-amber-500/15"
              @click="refresh"
            >
              Retry
            </Button>
          </AlertAction>
        </Alert>

        <!-- Prints Tab -->
        <TabsContent value="prints">
          <p
            v-if="!loadError && !loading && prints.length === 0"
            class="rounded-lg border border-dashed border-border py-6 text-center text-xs text-muted-foreground"
          >
            No .3mf or .gcode files found on printer storage.
          </p>
          <p
            v-else-if="!loadError && filteredPrints.length === 0 && prints.length > 0"
            class="py-4 text-center text-xs text-muted-foreground"
          >
            {{ normalizedQuery
              ? `No print files match "${searchQuery.trim()}".`
              : `No print files found on ${storageFilter === 'internal' ? 'Internal' : 'USB'} storage.` }}
          </p>

          <ul v-else-if="filteredPrints.length > 0" class="divide-y divide-border">
            <li
              v-for="file in filteredPrints"
              :key="fileItemKey(file)"
              class="flex items-center justify-between gap-3 py-2.5 first:pt-1 last:pb-0"
            >
              <div class="min-w-0 flex-1 space-y-1">
                <div class="flex items-center gap-1.5">
                  <FileBox class="size-3.5 shrink-0 text-emerald-500 dark:text-emerald-400" />
                  <span
                    class="truncate text-xs font-medium text-foreground"
                    :title="file.name"
                  >
                    {{ file.name }}
                  </span>
                </div>
                <div class="flex flex-wrap items-center gap-1.5 text-[11px] text-muted-foreground">
                  <Badge
                    variant="outline"
                    class="h-auto px-1.5 py-0 text-[10px] font-medium"
                    :class="file.storage === 'internal'
                      ? 'border-sky-500/30 bg-sky-500/10 text-sky-600 dark:text-sky-300'
                      : 'border-emerald-500/30 bg-emerald-500/10 text-emerald-600 dark:text-emerald-300'"
                  >
                    <HardDrive v-if="file.storage === 'internal'" class="size-2.5" aria-hidden="true" />
                    <Usb v-else class="size-2.5" aria-hidden="true" />
                    <span>{{ getStorageLabel(file.storage) }}</span>
                  </Badge>
                  <Badge
                    variant="outline"
                    class="h-auto px-1.5 py-0 text-[10px] font-normal text-muted-foreground"
                    :title="file.path"
                  >
                    <Folder class="size-2.5" aria-hidden="true" />
                    <span>{{ getFolderLabel(file) }}</span>
                  </Badge>
                  <Badge
                    variant="secondary"
                    class="h-auto px-1.5 py-0 text-[10px] font-medium"
                  >
                    {{ getExtensionBadge(file.name) }}
                  </Badge>
                  <span class="tabular-nums text-muted-foreground">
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
                <Play class="size-3" />
                <span>Print</span>
              </Button>
            </li>
          </ul>

          <p
            v-if="!canStartPrint && prints.length > 0"
            class="mt-2.5 text-[11px] text-muted-foreground"
          >
            {{ printDisabledReason }}
          </p>
        </TabsContent>

        <!-- Timelapses Tab -->
        <TabsContent value="timelapses">
          <p
            v-if="!loadError && !loading && timelapses.length === 0"
            class="rounded-lg border border-dashed border-border py-6 text-center text-xs text-muted-foreground"
          >
            No timelapse videos found on printer storage.
          </p>
          <p
            v-else-if="!loadError && filteredTimelapses.length === 0 && timelapses.length > 0"
            class="py-4 text-center text-xs text-muted-foreground"
          >
            {{ normalizedQuery
              ? `No timelapses match "${searchQuery.trim()}".`
              : `No timelapses found on ${storageFilter === 'internal' ? 'Internal' : 'USB'} storage.` }}
          </p>

          <ul v-else-if="filteredTimelapses.length > 0" class="divide-y divide-border">
            <li
              v-for="file in filteredTimelapses"
              :key="fileItemKey(file)"
              class="space-y-2.5 py-2.5 first:pt-1 last:pb-0"
            >
              <div class="flex items-center justify-between gap-2">
                <div class="min-w-0 flex-1 space-y-1">
                  <div class="flex items-center gap-1.5">
                    <Film class="size-3.5 shrink-0 text-sky-500 dark:text-sky-400" />
                    <span
                      class="truncate text-xs font-medium text-foreground"
                      :title="file.name"
                    >
                      {{ file.name }}
                    </span>
                  </div>
                  <div class="flex flex-wrap items-center gap-1.5 text-[11px]">
                    <Badge
                      variant="outline"
                      class="h-auto px-1.5 py-0 text-[10px] font-medium"
                      :class="file.storage === 'internal'
                        ? 'border-sky-500/30 bg-sky-500/10 text-sky-600 dark:text-sky-300'
                        : 'border-emerald-500/30 bg-emerald-500/10 text-emerald-600 dark:text-emerald-300'"
                    >
                      <HardDrive v-if="file.storage === 'internal'" class="size-2.5" aria-hidden="true" />
                      <Usb v-else class="size-2.5" aria-hidden="true" />
                      <span>{{ getStorageLabel(file.storage) }}</span>
                    </Badge>
                    <span class="tabular-nums text-muted-foreground">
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
                    <Play v-if="previewKey !== timelapseKey(file)" class="size-3" />
                    <X v-else class="size-3" />
                    <span>{{ previewKey === timelapseKey(file) ? 'Hide' : 'Preview' }}</span>
                  </Button>
                  <Button
                    as="a"
                    :href="timelapseDownloadUrl(file)"
                    :download="file.name"
                    variant="secondary"
                    size="sm"
                    :aria-label="`Download ${file.name}`"
                    class="h-8 gap-1 px-2.5 text-xs"
                  >
                    <Download class="size-3" />
                    <span>Download</span>
                  </Button>
                </div>
              </div>

              <div
                v-if="previewKey === timelapseKey(file)"
                class="overflow-hidden rounded-xl border border-border bg-black"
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
        </TabsContent>
      </Tabs>
    </CardContent>

    <!-- Print Confirmation & Options Drawer -->
    <Drawer
      :open="printDrawerOpen"
      @update:open="handlePrintDrawerOpenChange"
    >
      <DrawerContent class="mx-auto max-w-2xl max-h-[85dvh]">
        <DrawerHeader>
          <DrawerTitle>Start Print</DrawerTitle>
          <DrawerDescription>
            {{ selectedPrintFile ? selectedPrintFile.name : 'Configure print options' }}
          </DrawerDescription>
        </DrawerHeader>

        <form
          v-if="selectedPrintFile"
          novalidate
          class="overflow-y-auto px-4 pb-[max(1.25rem,env(safe-area-inset-bottom))]"
          @submit.prevent="submitStartPrint"
        >
          <div class="space-y-4">
            <div class="flex flex-wrap items-center gap-2 rounded-xl border border-border bg-muted/40 px-3 py-2.5 text-xs">
              <Badge
                variant="outline"
                class="h-auto px-2 py-0.5 text-[11px]"
                :class="selectedPrintFile.storage === 'internal'
                  ? 'border-sky-500/30 bg-sky-500/10 text-sky-600 dark:text-sky-300'
                  : 'border-emerald-500/30 bg-emerald-500/10 text-emerald-600 dark:text-emerald-300'"
              >
                <HardDrive v-if="selectedPrintFile.storage === 'internal'" class="size-3" aria-hidden="true" />
                <Usb v-else class="size-3" aria-hidden="true" />
                <span>{{ getStorageLabel(selectedPrintFile.storage) }}</span>
              </Badge>
              <Badge variant="outline" class="h-auto max-w-full truncate px-2 py-0.5 text-[11px]">
                <Folder class="size-3 shrink-0" aria-hidden="true" />
                <span class="truncate">{{ selectedPrintFile.path }}</span>
              </Badge>
              <span class="tabular-nums text-muted-foreground">
                {{ formatFileSize(selectedPrintFile.size) }}
              </span>
            </div>

            <div v-if="isSelectedThreeMf" class="space-y-1.5 rounded-xl border border-border bg-muted/30 px-3 py-2.5">
              <div class="flex items-center justify-between gap-3">
                <div>
                  <Label :for="plateInputId" class="text-xs font-medium text-foreground">
                    Build Plate
                  </Label>
                  <p class="text-[11px] text-muted-foreground">
                    Plate index inside the .3mf project (1–32)
                  </p>
                </div>
                <Input
                  :id="plateInputId"
                  v-model="plateNumber"
                  type="number"
                  inputmode="numeric"
                  min="1"
                  max="32"
                  step="1"
                  :disabled="startingPrint"
                  :aria-invalid="plateValidationError ? 'true' : undefined"
                  :aria-describedby="plateValidationError ? plateErrorId : undefined"
                  class="h-9 w-20 text-center text-xs font-semibold tabular-nums md:text-xs"
                />
              </div>
              <p
                v-if="plateValidationError"
                :id="plateErrorId"
                role="alert"
                class="text-[11px] text-destructive"
              >
                {{ plateValidationError }}
              </p>
            </div>

            <div class="space-y-2">
              <Label
                :for="bedLevelingId"
                class="cursor-pointer justify-between gap-3 rounded-xl border border-border bg-muted/30 px-3 py-2.5"
              >
                <div class="space-y-0.5">
                  <span class="block text-xs font-medium text-foreground">Auto Bed Leveling</span>
                  <span class="block text-[11px] font-normal text-muted-foreground">Probe bed mesh before starting</span>
                </div>
                <Switch :id="bedLevelingId" v-model="bedLeveling" :disabled="startingPrint" />
              </Label>

              <Label
                :for="flowCalibrationId"
                class="cursor-pointer justify-between gap-3 rounded-xl border border-border bg-muted/30 px-3 py-2.5"
              >
                <div class="space-y-0.5">
                  <span class="block text-xs font-medium text-foreground">Flow Dynamics Calibration</span>
                  <span class="block text-[11px] font-normal text-muted-foreground">Run extrusion flow calibration</span>
                </div>
                <Switch :id="flowCalibrationId" v-model="flowCalibration" :disabled="startingPrint" />
              </Label>

              <Label
                :for="recordTimelapseId"
                class="cursor-pointer justify-between gap-3 rounded-xl border border-border bg-muted/30 px-3 py-2.5"
              >
                <div class="space-y-0.5">
                  <span class="block text-xs font-medium text-foreground">Record Timelapse</span>
                  <span class="block text-[11px] font-normal text-muted-foreground">Capture timelapse video to printer storage</span>
                </div>
                <Switch :id="recordTimelapseId" v-model="recordTimelapse" :disabled="startingPrint" />
              </Label>

              <Label
                :for="useAmsId"
                class="cursor-pointer justify-between gap-3 rounded-xl border border-border bg-muted/30 px-3 py-2.5"
              >
                <div class="space-y-0.5">
                  <span class="block text-xs font-medium text-foreground">Use AMS</span>
                  <span class="block text-[11px] font-normal text-muted-foreground">
                    {{ hasAms ? 'Feed filament from connected AMS unit' : 'No AMS detected — will use external spool if off' }}
                  </span>
                </div>
                <Switch :id="useAmsId" v-model="useAms" :disabled="startingPrint" />
              </Label>
            </div>

            <Alert
              v-if="printError"
              variant="destructive"
              class="border-destructive/30 bg-destructive/10"
            >
              <AlertCircle class="size-4" />
              <AlertDescription class="text-xs">
                {{ printError }}
              </AlertDescription>
            </Alert>
          </div>

          <DrawerFooter class="mt-4 flex-col-reverse px-0 pt-1 pb-0 sm:flex-row sm:justify-end">
            <DrawerClose as-child>
              <Button
                type="button"
                variant="secondary"
                class="h-10 w-full sm:w-auto"
                :disabled="startingPrint"
                @click="closePrintModal"
              >
                Cancel
              </Button>
            </DrawerClose>
            <Button
              type="submit"
              variant="default"
              class="h-10 w-full gap-1.5 sm:w-auto"
              :disabled="startingPrint || !canStartPrint || Boolean(plateValidationError)"
            >
              <Play class="size-3.5" />
              <span>{{ startingPrint ? 'Starting...' : 'Start Print' }}</span>
            </Button>
          </DrawerFooter>
        </form>
      </DrawerContent>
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
