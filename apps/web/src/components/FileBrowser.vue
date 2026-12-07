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
import { useI18n } from 'vue-i18n'
import PrintLaunchPanel from '@/components/PrintLaunchPanel.vue'
import { Alert, AlertAction, AlertDescription } from '@/components/ui/alert'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import {
  Card,
  CardAction,
  CardContent,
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
import {
  Pagination,
  PaginationContent,
  PaginationEllipsis,
  PaginationItem,
  PaginationNext,
  PaginationPrevious,
} from '@/components/ui/pagination'
import { Progress } from '@/components/ui/progress'
import { Skeleton } from '@/components/ui/skeleton'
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

const { t } = useI18n()
const FEEDBACK_DISMISS_MS = 6_000
const ITEMS_PER_PAGE = 12

const baseId = useId()
const searchInputId = `${baseId}-search`

const activeTab = ref<ActiveTab>('prints')
const storageFilter = ref<StorageFilter>('all')
const searchQuery = ref('')
const currentPage = ref(1)
const prints = ref<PrinterFile[]>([])
const timelapses = ref<PrinterFile[]>([])
const loading = ref(false)
const loadError = ref<string | null>(null)
const previewKey = ref<string | null>(null)
const previewVideoEl = ref<HTMLVideoElement | null>(null)
const failedThumbnails = ref<Record<string, boolean>>({})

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
    {
      value: 'all',
      label: t('files.browser.filters.all'),
      count: files.length,
    },
    {
      value: 'internal',
      label: t('files.browser.filters.internal'),
      count: internalCount,
    },
    {
      value: 'usb',
      label: t('files.browser.filters.usb'),
      count: usbCount,
    },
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
    return t('common.locks.readOnly')
  if (!props.printerConnected)
    return t('common.locks.printerOffline')
  return ''
})

const canStartPrint = computed(() =>
  props.printerConnected && !props.readOnly && !isPrinterBusyOrUnknown.value,
)

const printDisabledReason = computed(() => {
  if (props.readOnly)
    return t('common.locks.readOnly')
  if (!props.printerConnected)
    return t('common.locks.printerOffline')
  if (props.gcodeState === 'UNKNOWN')
    return t('common.locks.waitingForState')
  if (isPrinterBusyOrUnknown.value)
    return t('common.locks.finishActivePrintFirst')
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
    ? t('common.validation.plateNumber')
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

const activeFilteredCount = computed(() =>
  activeTab.value === 'prints'
    ? filteredPrints.value.length
    : filteredTimelapses.value.length,
)

const totalPages = computed(() =>
  Math.max(1, Math.ceil(activeFilteredCount.value / ITEMS_PER_PAGE)),
)

const paginatedPrints = computed(() => {
  const start = (currentPage.value - 1) * ITEMS_PER_PAGE
  return filteredPrints.value.slice(start, start + ITEMS_PER_PAGE)
})

const paginatedTimelapses = computed(() => {
  const start = (currentPage.value - 1) * ITEMS_PER_PAGE
  return filteredTimelapses.value.slice(start, start + ITEMS_PER_PAGE)
})

function formatStorageSummary(pool: StoragePoolState, unavailableLabel: string): string {
  if (!pool.available)
    return unavailableLabel
  if (pool.totalKb <= 0)
    return t('common.storage.available')
  return t('common.storage.freeSummary', {
    free: formatCapacityKb(pool.freeKb),
    total: formatCapacityKb(pool.totalKb),
  })
}

function getStorageUsedPercent(pool: StoragePoolState): number {
  if (!pool.available || pool.totalKb <= 0)
    return 0
  const used = Math.max(0, pool.totalKb - pool.freeKb)
  return Math.max(0, Math.min(100, Math.round((used / pool.totalKb) * 100)))
}

function getStorageLabel(source: StorageSource): string {
  return source === 'internal'
    ? t('common.storage.internal')
    : t('common.storage.usb')
}

function getFolderLabel(file: PrinterFile): string {
  if (file.storage === 'internal') {
    if (file.path.startsWith('/userdata/model/history/'))
      return t('files.browser.folders.history')
    if (file.path.startsWith('/userdata/model/bbl/'))
      return t('files.browser.folders.builtIn')
  }
  const lastSlash = file.path.lastIndexOf('/')
  if (lastSlash <= 0)
    return '/'
  return file.path.slice(0, lastSlash)
}

function fileItemKey(file: PrinterFile): string {
  return `${file.storage}:${file.path}`
}

function isThreeMfFile(file: PrinterFile): boolean {
  return /\.3mf$/i.test(file.name)
}

function printThumbnailUrl(file: PrinterFile): string {
  return `/api/printer/files/thumbnail?path=${encodeURIComponent(file.path)}&storage=${encodeURIComponent(file.storage)}`
}

function markThumbnailFailed(file: PrinterFile): void {
  const key = fileItemKey(file)
  if (!failedThumbnails.value[key]) {
    failedThumbnails.value = {
      ...failedThumbnails.value,
      [key]: true,
    }
  }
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
      const msg = await readErrorMessage(response, t('files.browser.errors.readFailed'))
      throw new Error(msg)
    }
    const data = await response.json() as FilesResponse
    failedThumbnails.value = {}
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
      : t('files.browser.errors.storageUnreachable')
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
      ? t('files.browser.success.uploadedAndStarted', { name: payload.file.name })
      : t('files.browser.success.uploadedTo', { storage: targetLabel, name: payload.file.name }),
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
      printError.value = t('common.validation.plateNumber')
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
      const msg = await readErrorMessage(response, t('files.browser.errors.startPrintFailed'))
      throw new Error(msg)
    }

    printDrawerOpen.value = false
    showSuccessMessage(t('files.browser.success.printStarted', { name: file.name }))
  }
  catch (err) {
    if (controller.signal.aborted)
      return
    printError.value = err instanceof Error
      ? err.message
      : t('files.browser.errors.startPrintFailed')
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

watch([searchQuery, storageFilter, activeTab], () => {
  teardownPreviewVideo()
  previewKey.value = null
  currentPage.value = 1
})

watch(currentPage, () => {
  teardownPreviewVideo()
  previewKey.value = null
})

watch(totalPages, (maxPage) => {
  if (currentPage.value > maxPage)
    currentPage.value = maxPage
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
    <CardHeader class="items-center gap-1">
      <CardTitle class="text-sm font-semibold">
        {{ t('files.browser.title') }}
      </CardTitle>
      <CardAction class="flex shrink-0 items-center gap-1.5">
        <Button
          size="sm"
          variant="default"
          :disabled="!canUploadFile"
          :title="canUploadFile ? t('files.browser.uploadTitle') : uploadDisabledReason"
          class="gap-1.5"
          @click="uploadDrawerOpen = true"
        >
          <Upload class="size-3.5" />
          <span>{{ t('files.browser.uploadButton') }}</span>
        </Button>
        <Button
          size="sm"
          variant="secondary"
          :disabled="loading"
          class="gap-1.5"
          @click="refresh"
        >
          <RefreshCw class="size-3.5" :class="{ 'animate-spin': loading }" />
          <span>{{ loading ? t('common.actions.loading') : t('common.actions.refresh') }}</span>
        </Button>
      </CardAction>
    </CardHeader>

    <CardContent class="space-y-3">
      <!-- Compact Storage Capacity Strip -->
      <div class="grid grid-cols-1 gap-1.5 sm:grid-cols-2">
        <div class="rounded-lg border border-border bg-muted/40 px-2.5 py-1.5">
          <div class="flex items-center justify-between gap-2 text-[11px]">
            <span class="flex items-center gap-1.5 font-medium text-foreground">
              <HardDrive class="size-3 text-sky-400" aria-hidden="true" />
              <span>{{ t('common.storage.internal') }}</span>
            </span>
            <span
              class="truncate tabular-nums"
              :class="storage.internal.available ? 'text-foreground/85' : 'text-muted-foreground'"
            >
              {{ formatStorageSummary(storage.internal, t('common.storage.unavailable')) }}
            </span>
          </div>
          <Progress
            v-if="storage.internal.available && storage.internal.totalKb > 0"
            :model-value="getStorageUsedPercent(storage.internal)"
            :aria-label="t('files.browser.internalUsedAria')"
            class="mt-1 h-1 **:data-[slot=progress-indicator]:bg-sky-400"
          />
        </div>

        <div class="rounded-lg border border-border bg-muted/40 px-2.5 py-1.5">
          <div class="flex items-center justify-between gap-2 text-[11px]">
            <span class="flex items-center gap-1.5 font-medium text-foreground">
              <Usb class="size-3 text-emerald-400" aria-hidden="true" />
              <span>{{ t('common.storage.usb') }}</span>
            </span>
            <span
              class="truncate tabular-nums"
              :class="storage.usb.available ? 'text-foreground/85' : 'text-muted-foreground'"
            >
              {{ formatStorageSummary(storage.usb, t('common.storage.notInserted')) }}
            </span>
          </div>
          <Progress
            v-if="storage.usb.available && storage.usb.totalKb > 0"
            :model-value="getStorageUsedPercent(storage.usb)"
            :aria-label="t('files.browser.usbUsedAria')"
            class="mt-1 h-1 **:data-[slot=progress-indicator]:bg-emerald-400"
          />
        </div>
      </div>

      <Tabs
        :model-value="activeTab"
        class="gap-3"
        @update:model-value="handleTabChange"
      >
        <TabsList :aria-label="t('files.browser.sectionsAria')" class="grid w-full grid-cols-2">
          <TabsTrigger value="prints" class="gap-1.5 text-xs">
            <span>{{ t('files.browser.tabs.prints') }}</span>
            <Badge variant="secondary" class="h-4 min-w-4 px-1.5 text-[10px] tabular-nums">
              {{ prints.length }}
            </Badge>
          </TabsTrigger>
          <TabsTrigger value="timelapses" class="gap-1.5 text-xs">
            <span>{{ t('files.browser.tabs.timelapses') }}</span>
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
          :aria-label="t('files.browser.filters.ariaLabel')"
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
            {{ activeTab === 'prints' ? t('files.browser.search.labelPrints') : t('files.browser.search.labelTimelapses') }}
          </Label>
          <Search
            aria-hidden="true"
            class="pointer-events-none absolute top-1/2 left-3 size-3.5 -translate-y-1/2 text-muted-foreground"
          />
          <Input
            :id="searchInputId"
            :model-value="searchQuery"
            type="search"
            :placeholder="activeTab === 'prints' ? t('files.browser.search.placeholderPrints') : t('files.browser.search.placeholderTimelapses')"
            class="h-9 pr-8 pl-8 text-xs md:text-xs"
            @update:model-value="val => searchQuery = String(val)"
          />
          <Button
            v-if="searchQuery.length > 0"
            type="button"
            variant="ghost"
            size="icon-xs"
            :aria-label="t('files.browser.search.clearAria')"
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
              :aria-label="t('files.browser.dismissNotificationAria')"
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
              {{ t('common.actions.retry') }}
            </Button>
          </AlertAction>
        </Alert>

        <!-- Prints Tab -->
        <TabsContent value="prints">
          <ul v-if="loading && prints.length === 0" class="divide-y divide-border" :aria-label="t('files.browser.loadingPrintsAria')">
            <li
              v-for="n in 4"
              :key="`print-skeleton-${n}`"
              class="flex items-center justify-between gap-3 py-2.5 first:pt-1 last:pb-0"
            >
              <div class="flex min-w-0 flex-1 items-center gap-3">
                <Skeleton class="size-12 shrink-0 rounded-lg" />
                <div class="min-w-0 flex-1 space-y-2">
                  <Skeleton class="h-3.5 w-3/5" />
                  <Skeleton class="h-3 w-2/5" />
                </div>
              </div>
              <Skeleton class="h-8 w-16 shrink-0 rounded-md" />
            </li>
          </ul>
          <p
            v-else-if="!loadError && !loading && prints.length === 0"
            class="rounded-lg border border-dashed border-border py-6 text-center text-xs text-muted-foreground"
          >
            {{ t('files.browser.emptyPrints') }}
          </p>
          <p
            v-else-if="!loadError && filteredPrints.length === 0 && prints.length > 0"
            class="py-4 text-center text-xs text-muted-foreground"
          >
            {{ normalizedQuery
              ? t('files.browser.emptyPrintsSearch', { query: searchQuery.trim() })
              : t('files.browser.emptyPrintsStorage', { storage: storageFilter === 'internal' ? t('common.storage.internal') : t('common.storage.usb') }) }}
          </p>

          <ul v-else-if="paginatedPrints.length > 0" class="divide-y divide-border">
            <li
              v-for="file in paginatedPrints"
              :key="fileItemKey(file)"
              class="flex items-center justify-between gap-3 py-2.5 first:pt-1 last:pb-0"
            >
              <div class="flex min-w-0 flex-1 items-center gap-3">
                <div class="flex size-12 shrink-0 items-center justify-center overflow-hidden rounded-lg border border-border bg-muted/50">
                  <img
                    v-if="isThreeMfFile(file) && !failedThumbnails[fileItemKey(file)]"
                    :src="printThumbnailUrl(file)"
                    :alt="t('files.browser.thumbnailAlt', { name: file.name })"
                    loading="lazy"
                    class="size-full object-cover"
                    @error="markThumbnailFailed(file)"
                  >
                  <FileBox
                    v-else
                    class="size-5 text-emerald-500 dark:text-emerald-400"
                    aria-hidden="true"
                  />
                </div>

                <div class="min-w-0 flex-1 space-y-1">
                  <div class="flex items-center gap-1.5">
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
              </div>

              <Button
                size="sm"
                variant="default"
                :disabled="!canStartPrint"
                :aria-label="t('files.browser.printButtonAria', { name: file.name })"
                :title="canStartPrint ? t('files.browser.printButtonAria', { name: file.name }) : printDisabledReason"
                class="h-8 shrink-0 gap-1 px-2.5 text-xs"
                @click="openPrintModal(file)"
              >
                <Play class="size-3" />
                <span>{{ t('files.browser.printButton') }}</span>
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
          <div
            v-if="loading && timelapses.length === 0"
            class="grid grid-cols-1 gap-3 sm:grid-cols-2"
            :aria-label="t('files.browser.loadingTimelapsesAria')"
          >
            <div
              v-for="n in 2"
              :key="`timelapse-skeleton-${n}`"
              class="overflow-hidden rounded-xl border border-border bg-card"
            >
              <Skeleton class="aspect-video w-full rounded-none" />
              <div class="space-y-2 p-3">
                <Skeleton class="h-3.5 w-3/4" />
                <Skeleton class="h-3 w-1/3" />
              </div>
            </div>
          </div>
          <p
            v-else-if="!loadError && !loading && timelapses.length === 0"
            class="rounded-lg border border-dashed border-border py-6 text-center text-xs text-muted-foreground"
          >
            {{ t('files.browser.emptyTimelapses') }}
          </p>
          <p
            v-else-if="!loadError && filteredTimelapses.length === 0 && timelapses.length > 0"
            class="py-4 text-center text-xs text-muted-foreground"
          >
            {{ normalizedQuery
              ? t('files.browser.emptyTimelapsesSearch', { query: searchQuery.trim() })
              : t('files.browser.emptyTimelapsesStorage', { storage: storageFilter === 'internal' ? t('common.storage.internal') : t('common.storage.usb') }) }}
          </p>

          <ul v-else-if="paginatedTimelapses.length > 0" class="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <li
              v-for="file in paginatedTimelapses"
              :key="fileItemKey(file)"
              class="flex flex-col overflow-hidden rounded-xl border border-border bg-card"
            >
              <div class="relative aspect-video overflow-hidden bg-black/90">
                <video
                  v-if="previewKey === timelapseKey(file)"
                  :ref="el => setPreviewVideoRef(timelapseKey(file), el)"
                  controls
                  playsinline
                  preload="metadata"
                  :src="timelapsePreviewUrl(file)"
                  :aria-label="t('files.browser.timelapsePreviewAria', { name: file.name })"
                  class="size-full bg-black object-contain"
                />
                <template v-else>
                  <video
                    preload="metadata"
                    muted
                    playsinline
                    :src="`${timelapsePreviewUrl(file)}#t=0.5`"
                    aria-hidden="true"
                    class="size-full object-cover opacity-90"
                  />
                  <button
                    type="button"
                    :aria-label="t('files.browser.previewTimelapseAria', { name: file.name })"
                    class="absolute inset-0 flex items-center justify-center bg-black/25 transition-colors hover:bg-black/40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                    @click="togglePreview(file)"
                  >
                    <span class="flex size-10 items-center justify-center rounded-full bg-background/90 text-foreground shadow-sm">
                      <Play class="size-4 translate-x-0.5" />
                    </span>
                  </button>
                </template>
              </div>

              <div class="flex flex-1 flex-col justify-between gap-2.5 p-3">
                <div class="space-y-1">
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

                <div class="flex items-center gap-1.5">
                  <Button
                    size="sm"
                    :variant="previewKey === timelapseKey(file) ? 'default' : 'secondary'"
                    :aria-expanded="previewKey === timelapseKey(file)"
                    :aria-label="previewKey === timelapseKey(file) ? t('files.browser.hidePreviewAria', { name: file.name }) : t('files.browser.previewTimelapseAria', { name: file.name })"
                    class="h-8 flex-1 gap-1 px-2.5 text-xs"
                    @click="togglePreview(file)"
                  >
                    <Play v-if="previewKey !== timelapseKey(file)" class="size-3" />
                    <X v-else class="size-3" />
                    <span>{{ previewKey === timelapseKey(file) ? t('common.actions.hide') : t('common.actions.preview') }}</span>
                  </Button>
                  <Button
                    as="a"
                    :href="timelapseDownloadUrl(file)"
                    :download="file.name"
                    variant="secondary"
                    size="sm"
                    :aria-label="t('files.browser.downloadAria', { name: file.name })"
                    class="h-8 flex-1 gap-1 px-2.5 text-xs"
                  >
                    <Download class="size-3" />
                    <span>{{ t('common.actions.download') }}</span>
                  </Button>
                </div>
              </div>
            </li>
          </ul>
        </TabsContent>

        <Pagination
          v-if="totalPages > 1"
          v-slot="{ page }"
          :page="currentPage"
          :total="activeFilteredCount"
          :items-per-page="ITEMS_PER_PAGE"
          :sibling-count="1"
          show-edges
          class="pt-1"
          @update:page="currentPage = $event"
        >
          <PaginationContent v-slot="{ items }">
            <PaginationPrevious />
            <template v-for="(item, index) in items" :key="index">
              <PaginationItem
                v-if="item.type === 'page'"
                :value="item.value"
                :is-active="item.value === page"
              >
                {{ item.value }}
              </PaginationItem>
              <PaginationEllipsis v-else :index="index" />
            </template>
            <PaginationNext />
          </PaginationContent>
        </Pagination>
      </Tabs>
    </CardContent>

    <!-- Print Confirmation & Options Drawer -->
    <Drawer
      :open="printDrawerOpen"
      @update:open="handlePrintDrawerOpenChange"
    >
      <DrawerContent class="mx-auto max-w-2xl max-h-[85dvh]">
        <DrawerHeader>
          <DrawerTitle>{{ t('files.browser.drawer.title') }}</DrawerTitle>
          <DrawerDescription>
            {{ selectedPrintFile ? selectedPrintFile.name : t('files.browser.drawer.fallbackDescription') }}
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

            <PrintLaunchPanel
              v-model:plate-number="plateNumber"
              v-model:bed-leveling="bedLeveling"
              v-model:flow-calibration="flowCalibration"
              v-model:record-timelapse="recordTimelapse"
              v-model:use-ams="useAms"
              :is-three-mf="isSelectedThreeMf"
              :plate-error="plateValidationError"
              :has-ams="hasAms"
              :disabled="startingPrint"
            />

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
                {{ t('common.actions.cancel') }}
              </Button>
            </DrawerClose>
            <Button
              type="submit"
              variant="default"
              class="h-10 w-full gap-1.5 sm:w-auto"
              :disabled="startingPrint || !canStartPrint || Boolean(plateValidationError)"
            >
              <Play class="size-3.5" />
              <span>{{ startingPrint ? t('files.browser.drawer.starting') : t('files.browser.drawer.submit') }}</span>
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
