<script setup lang="ts">
import type { PrinterStorageState } from '@/composables/usePrinterWs'
import type { PrinterFile, StorageSource } from '@/lib/printerFiles'
import {
  AlertCircle,
  FileBox,
  HardDrive,
  Play,
  Upload,
  Usb,
  X,
} from '@lucide/vue'
import { computed, onBeforeUnmount, ref, useId, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import PrintLaunchPanel from '@/components/PrintLaunchPanel.vue'
import { Alert, AlertDescription } from '@/components/ui/alert'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import {
  Drawer,
  DrawerContent,
  DrawerDescription,
  DrawerFooter,
  DrawerHeader,
  DrawerTitle,
} from '@/components/ui/drawer'
import { Label } from '@/components/ui/label'
import { Progress } from '@/components/ui/progress'
import { Separator } from '@/components/ui/separator'
import { Switch } from '@/components/ui/switch'
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group'
import {
  BUSY_OR_UNKNOWN_STATES,
  formatCapacityKb,
  formatFileSize,
  getExtensionBadge,
  parsePlateNumber,
  sanitizeUploadFilename,
} from '@/lib/printerFiles'

interface UploadResponsePayload {
  ok?: boolean
  file?: PrinterFile
  error?: unknown
}

interface ApiErrorPayload {
  error?: unknown
}

const props = withDefaults(defineProps<{
  open: boolean
  gcodeState?: string
  printerConnected?: boolean
  readOnly?: boolean
  hasAms?: boolean
  storage?: PrinterStorageState
  preferredStorage?: StorageSource
}>(), {
  gcodeState: 'UNKNOWN',
  printerConnected: false,
  readOnly: false,
  hasAms: false,
  storage: () => ({
    internal: { available: false, freeKb: 0, totalKb: 0 },
    usb: { available: false, freeKb: 0, totalKb: 0 },
  }),
  preferredStorage: undefined,
})

const emit = defineEmits<{
  'update:open': [value: boolean]
  'uploaded': [payload: { file: PrinterFile, startedPrint: boolean }]
}>()

const { t } = useI18n()
const baseId = useId()
const fileInputId = `${baseId}-file`
const startAfterUploadId = `${baseId}-start-after-upload`

const fileInputRef = ref<HTMLInputElement | null>(null)
const selectedFile = ref<File | null>(null)
const targetFilename = ref('')
const targetStorage = ref<StorageSource>('usb')
const isDragging = ref(false)

const startAfterUpload = ref(false)
const plateNumber = ref<string | number>('1')
const bedLeveling = ref(true)
const flowCalibration = ref(false)
const recordTimelapse = ref(false)
const useAms = ref(props.hasAms)

const uploading = ref(false)
const uploadPercent = ref(0)
const uploadPhase = ref<'sending' | 'transferring' | 'starting'>('sending')
const uploadError = ref<string | null>(null)

let activeXhr: XMLHttpRequest | null = null
let printAbortController: AbortController | null = null

const canUpload = computed(() =>
  props.printerConnected && !props.readOnly,
)

const isPrinterBusyOrUnknown = computed(() =>
  BUSY_OR_UNKNOWN_STATES.has(props.gcodeState),
)

const canAutoStartPrint = computed(() =>
  canUpload.value && !isPrinterBusyOrUnknown.value,
)

const isSelectedThreeMf = computed(() =>
  /\.3mf$/i.test(targetFilename.value),
)

const parsedPlateNumber = computed(() => parsePlateNumber(plateNumber.value))

const plateValidationError = computed(() => {
  if (!startAfterUpload.value || !isSelectedThreeMf.value)
    return null
  return parsedPlateNumber.value === null
    ? t('common.validation.plateNumber')
    : null
})

const selectedStoragePool = computed(() =>
  targetStorage.value === 'internal'
    ? props.storage.internal
    : props.storage.usb,
)

const hasAnyAvailableStorage = computed(() =>
  props.storage.internal.available || props.storage.usb.available,
)

const storageCapacityWarning = computed(() => {
  const file = selectedFile.value
  const pool = selectedStoragePool.value
  if (!file || !pool.available || pool.totalKb <= 0)
    return null
  if (file.size > pool.freeKb * 1024) {
    return t('files.upload.capacityWarning', {
      fileSize: formatFileSize(file.size),
      freeSpace: formatCapacityKb(pool.freeKb),
      storage: targetStorage.value === 'internal'
        ? t('common.storage.internalStorage')
        : t('common.storage.usbStick'),
    })
  }
  return null
})

const wasFilenameSanitized = computed(() =>
  selectedFile.value !== null && targetFilename.value !== selectedFile.value.name,
)

const uploadPhaseLabel = computed(() => {
  if (uploadPhase.value === 'starting')
    return t('files.upload.phases.starting')
  if (uploadPhase.value === 'transferring') {
    return t('files.upload.phases.writing', {
      storage: targetStorage.value === 'internal'
        ? t('common.storage.internalStorage')
        : t('common.storage.usbStick'),
    })
  }
  return t('files.upload.phases.uploading', { percent: uploadPercent.value })
})

function resolveDefaultStorage(): StorageSource {
  if (props.preferredStorage) {
    const preferredAvailable = props.preferredStorage === 'internal'
      ? props.storage.internal.available
      : props.storage.usb.available
    if (preferredAvailable)
      return props.preferredStorage
  }
  if (props.storage.internal.available)
    return 'internal'
  if (props.storage.usb.available)
    return 'usb'
  return 'usb'
}

function resetState(): void {
  selectedFile.value = null
  targetFilename.value = ''
  targetStorage.value = resolveDefaultStorage()
  isDragging.value = false
  startAfterUpload.value = false
  plateNumber.value = '1'
  bedLeveling.value = true
  flowCalibration.value = false
  recordTimelapse.value = false
  useAms.value = props.hasAms
  uploadPercent.value = 0
  uploadPhase.value = 'sending'
  uploadError.value = null
  if (fileInputRef.value)
    fileInputRef.value.value = ''
}

function clearSelectedFile(): void {
  if (uploading.value)
    return
  selectedFile.value = null
  targetFilename.value = ''
  uploadError.value = null
  if (fileInputRef.value)
    fileInputRef.value.value = ''
}

function handlePickedFile(file: File | null | undefined): void {
  uploadError.value = null
  if (!file)
    return

  const sanitized = sanitizeUploadFilename(file.name)
  if (!sanitized) {
    selectedFile.value = null
    targetFilename.value = ''
    uploadError.value = t('files.upload.errors.invalidFileType')
    return
  }

  if (file.size <= 0) {
    selectedFile.value = null
    targetFilename.value = ''
    uploadError.value = t('files.upload.errors.emptyFile')
    return
  }

  selectedFile.value = file
  targetFilename.value = sanitized
}

function onFileInputChange(event: Event): void {
  const input = event.target as HTMLInputElement | null
  handlePickedFile(input?.files?.[0])
}

function onDrop(event: DragEvent): void {
  isDragging.value = false
  if (uploading.value)
    return
  handlePickedFile(event.dataTransfer?.files?.[0])
}

function handleTargetStorageChange(value: unknown): void {
  if (value === 'internal' || value === 'usb')
    targetStorage.value = value
}

function cancelActiveRequests(): void {
  if (activeXhr) {
    activeXhr.abort()
    activeXhr = null
  }
  if (printAbortController) {
    printAbortController.abort()
    printAbortController = null
  }
}

function closeDrawer(): void {
  if (uploading.value)
    cancelActiveRequests()
  emit('update:open', false)
}

function uploadFileViaXhr(file: File, filename: string, storage: StorageSource): Promise<PrinterFile> {
  return new Promise<PrinterFile>((resolve, reject) => {
    const xhr = new XMLHttpRequest()
    activeXhr = xhr

    const url = `/api/printer/files?filename=${encodeURIComponent(filename)}&storage=${encodeURIComponent(storage)}`
    xhr.open('POST', url)
    xhr.setRequestHeader('content-type', 'application/octet-stream')
    xhr.responseType = 'text'

    xhr.upload.onprogress = (event) => {
      if (!event.lengthComputable || event.total <= 0)
        return
      const pct = Math.max(0, Math.min(100, Math.round((event.loaded / event.total) * 100)))
      uploadPercent.value = pct
      if (pct >= 100)
        uploadPhase.value = 'transferring'
    }

    xhr.upload.onload = () => {
      uploadPercent.value = 100
      uploadPhase.value = 'transferring'
    }

    xhr.onload = () => {
      if (activeXhr === xhr)
        activeXhr = null

      let payload: UploadResponsePayload | null = null
      try {
        payload = JSON.parse(xhr.responseText || '{}') as UploadResponsePayload
      }
      catch {
        payload = null
      }

      if (xhr.status >= 200 && xhr.status < 300 && payload?.file) {
        resolve(payload.file)
        return
      }

      const errorMessage = typeof payload?.error === 'string' && payload.error.trim().length > 0
        ? payload.error
        : t('files.upload.errors.uploadFailed', { status: xhr.status })
      reject(new Error(errorMessage))
    }

    xhr.onerror = () => {
      if (activeXhr === xhr)
        activeXhr = null
      reject(new Error(t('files.upload.errors.networkError')))
    }

    xhr.onabort = () => {
      if (activeXhr === xhr)
        activeXhr = null
      reject(new DOMException(t('files.upload.errors.uploadCancelled'), 'AbortError'))
    }

    xhr.send(file)
  })
}

async function readApiError(response: Response, fallback: string): Promise<string> {
  try {
    const payload = await response.json() as ApiErrorPayload
    if (typeof payload.error === 'string' && payload.error.trim().length > 0)
      return payload.error
  }
  catch {
    // Ignore non-JSON error body
  }
  return fallback
}

async function submitUpload(): Promise<void> {
  const file = selectedFile.value
  const filename = targetFilename.value
  if (!file || !filename || uploading.value || !canUpload.value || !selectedStoragePool.value.available)
    return

  let validatedPlate = 1
  if (startAfterUpload.value && isSelectedThreeMf.value) {
    const parsedPlate = parsePlateNumber(plateNumber.value)
    if (parsedPlate === null) {
      uploadError.value = t('common.validation.plateNumber')
      return
    }
    validatedPlate = parsedPlate
  }

  uploading.value = true
  uploadPercent.value = 0
  uploadPhase.value = 'sending'
  uploadError.value = null

  let uploadedFile: PrinterFile | null = null
  try {
    uploadedFile = await uploadFileViaXhr(file, filename, targetStorage.value)

    if (startAfterUpload.value) {
      if (!canAutoStartPrint.value)
        throw new Error(t('files.upload.errors.printerBusyAfterUpload'))

      uploadPhase.value = 'starting'
      const controller = new AbortController()
      printAbortController = controller

      const response = await fetch('/api/printer/print', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          filePath: uploadedFile.path,
          storage: uploadedFile.storage,
          plateNumber: validatedPlate,
          bedLeveling: bedLeveling.value,
          flowCalibration: flowCalibration.value,
          timelapse: recordTimelapse.value,
          useAms: useAms.value,
        }),
        signal: controller.signal,
      })

      if (!response.ok) {
        const msg = await readApiError(response, t('files.browser.errors.startPrintFailed'))
        throw new Error(t('files.upload.errors.startFailedAfterUpload', { message: msg }))
      }
    }

    emit('uploaded', {
      file: uploadedFile,
      startedPrint: startAfterUpload.value,
    })
    emit('update:open', false)
  }
  catch (err) {
    if (uploadedFile) {
      emit('uploaded', {
        file: uploadedFile,
        startedPrint: false,
      })
    }
    if (err instanceof DOMException && err.name === 'AbortError')
      return
    uploadError.value = err instanceof Error
      ? err.message
      : t('files.upload.errors.genericUploadFailed')
  }
  finally {
    printAbortController = null
    uploading.value = false
  }
}

watch(
  () => props.open,
  (isOpen) => {
    if (isOpen)
      resetState()
    else
      cancelActiveRequests()
  },
)

watch(canUpload, (allowed) => {
  if (!allowed && props.open && !uploading.value)
    emit('update:open', false)
})

watch(canAutoStartPrint, (allowed) => {
  if (!allowed && startAfterUpload.value && !uploading.value)
    startAfterUpload.value = false
})

watch(
  () => [props.storage.internal.available, props.storage.usb.available] as const,
  ([internalAvail, usbAvail]) => {
    if (uploading.value)
      return
    if (targetStorage.value === 'internal' && !internalAvail && usbAvail)
      targetStorage.value = 'usb'
    else if (targetStorage.value === 'usb' && !usbAvail && internalAvail)
      targetStorage.value = 'internal'
  },
)

watch(plateNumber, () => {
  if (uploadError.value)
    uploadError.value = null
})

onBeforeUnmount(() => {
  cancelActiveRequests()
})
</script>

<template>
  <Drawer
    :open="open"
    @update:open="(next) => { if (!next) closeDrawer() }"
  >
    <DrawerContent class="mx-auto max-w-2xl max-h-[85dvh]">
      <DrawerHeader>
        <DrawerTitle>{{ t('files.upload.title') }}</DrawerTitle>
        <DrawerDescription>
          {{ t('files.upload.description') }}
        </DrawerDescription>
      </DrawerHeader>

      <form
        novalidate
        class="overflow-y-auto px-4 pb-[max(1.25rem,env(safe-area-inset-bottom))]"
        @submit.prevent="submitUpload"
      >
        <div class="space-y-4">
          <!-- File Picker / Dropzone -->
          <div>
            <input
              :id="fileInputId"
              ref="fileInputRef"
              type="file"
              accept=".3mf,.gcode"
              class="sr-only"
              :disabled="uploading"
              @change="onFileInputChange"
            >

            <div
              v-if="!selectedFile"
              class="rounded-xl border border-dashed p-5 text-center transition-colors"
              :class="isDragging
                ? 'border-primary bg-primary/10'
                : 'border-border bg-muted/30 hover:border-muted-foreground/50'"
              @dragover.prevent="isDragging = true"
              @dragleave.prevent="isDragging = false"
              @drop.prevent="onDrop"
            >
              <Upload class="mx-auto size-6 text-primary" aria-hidden="true" />
              <p class="mt-2 text-xs font-medium text-foreground">
                {{ t('files.upload.dropTitle') }}
              </p>
              <p class="mt-0.5 text-[11px] text-muted-foreground">
                {{ t('files.upload.dropSubtitle') }}
              </p>
              <Button
                type="button"
                variant="secondary"
                size="sm"
                class="mt-3"
                @click="fileInputRef?.click()"
              >
                {{ t('files.upload.browseFiles') }}
              </Button>
            </div>

            <div
              v-else
              class="space-y-1.5 rounded-xl border border-border bg-muted/40 px-3 py-2.5"
            >
              <div class="flex items-center justify-between gap-2">
                <div class="flex min-w-0 items-center gap-2">
                  <FileBox class="size-4 shrink-0 text-primary" aria-hidden="true" />
                  <span class="truncate text-xs font-medium text-foreground" :title="targetFilename">
                    {{ targetFilename }}
                  </span>
                </div>
                <Button
                  type="button"
                  variant="ghost"
                  size="icon-xs"
                  :aria-label="t('files.upload.removeFileAria')"
                  :disabled="uploading"
                  class="shrink-0 text-muted-foreground"
                  @click="clearSelectedFile"
                >
                  <X class="size-3.5" />
                </Button>
              </div>
              <div class="flex flex-wrap items-center gap-1.5 text-[11px] text-muted-foreground">
                <Badge variant="secondary" class="h-auto px-1.5 py-0 text-[10px] font-medium">
                  {{ getExtensionBadge(targetFilename) }}
                </Badge>
                <span class="tabular-nums">{{ formatFileSize(selectedFile.size) }}</span>
              </div>
              <p v-if="wasFilenameSanitized" class="text-[11px] text-amber-600 dark:text-amber-300/90">
                {{ t('files.upload.filenameAdjusted', { name: selectedFile.name }) }}
              </p>
            </div>
          </div>

          <!-- Target Storage -->
          <div class="space-y-1.5">
            <span class="block text-xs font-medium text-foreground">
              {{ t('files.upload.targetStorage') }}
            </span>
            <ToggleGroup
              type="single"
              :model-value="targetStorage"
              variant="outline"
              :spacing="2"
              :aria-label="t('files.upload.targetStorageAria')"
              class="grid w-full grid-cols-1 gap-2 sm:grid-cols-2"
              @update:model-value="handleTargetStorageChange"
            >
              <ToggleGroupItem
                value="internal"
                :disabled="uploading || !storage.internal.available"
                class="h-auto w-full justify-start rounded-xl px-3 py-2.5 text-left data-[state=on]:border-sky-500/50 data-[state=on]:bg-sky-500/10 data-[state=on]:text-foreground"
              >
                <span class="flex items-center gap-2">
                  <HardDrive class="size-4 shrink-0 text-sky-400" aria-hidden="true" />
                  <span>
                    <span class="block text-xs font-medium">{{ t('common.storage.internalStorage') }}</span>
                    <span class="block text-[11px] font-normal text-muted-foreground">
                      {{ storage.internal.available
                        ? (storage.internal.totalKb > 0 ? t('common.storage.freeShort', { free: formatCapacityKb(storage.internal.freeKb) }) : t('common.storage.available'))
                        : t('common.storage.unavailable') }}
                    </span>
                  </span>
                </span>
              </ToggleGroupItem>

              <ToggleGroupItem
                value="usb"
                :disabled="uploading || !storage.usb.available"
                class="h-auto w-full justify-start rounded-xl px-3 py-2.5 text-left data-[state=on]:border-emerald-500/50 data-[state=on]:bg-emerald-500/10 data-[state=on]:text-foreground"
              >
                <span class="flex items-center gap-2">
                  <Usb class="size-4 shrink-0 text-emerald-400" aria-hidden="true" />
                  <span>
                    <span class="block text-xs font-medium">{{ t('common.storage.usbStick') }}</span>
                    <span class="block text-[11px] font-normal text-muted-foreground">
                      {{ storage.usb.available
                        ? (storage.usb.totalKb > 0 ? t('common.storage.freeShort', { free: formatCapacityKb(storage.usb.freeKb) }) : t('common.storage.available'))
                        : t('common.storage.notInserted') }}
                    </span>
                  </span>
                </span>
              </ToggleGroupItem>
            </ToggleGroup>

            <Alert
              v-if="!hasAnyAvailableStorage"
              class="border-amber-500/30 bg-amber-500/10 text-amber-700 dark:text-amber-300"
            >
              <AlertCircle class="size-4" />
              <AlertDescription class="text-xs text-current">
                {{ t('files.upload.noStorageAlert') }}
              </AlertDescription>
            </Alert>
            <Alert
              v-else-if="storageCapacityWarning"
              class="border-amber-500/30 bg-amber-500/10 text-amber-700 dark:text-amber-300"
            >
              <AlertCircle class="size-4" />
              <AlertDescription class="text-xs text-current">
                {{ storageCapacityWarning }}
              </AlertDescription>
            </Alert>
          </div>

          <Separator />

          <!-- Optional Direct Print Start -->
          <div class="space-y-2">
            <Label
              :for="startAfterUploadId"
              class="justify-between gap-3 rounded-xl border border-border bg-muted/30 px-3 py-2.5"
              :class="canAutoStartPrint && !uploading ? 'cursor-pointer' : 'cursor-not-allowed opacity-60'"
            >
              <div class="space-y-0.5">
                <span class="block text-xs font-medium text-foreground">{{ t('files.upload.startAfterUpload.title') }}</span>
                <span class="block text-[11px] font-normal text-muted-foreground">
                  {{ canAutoStartPrint
                    ? t('files.upload.startAfterUpload.readyHint')
                    : t('files.upload.startAfterUpload.busyHint') }}
                </span>
              </div>
              <Switch
                :id="startAfterUploadId"
                v-model="startAfterUpload"
                :disabled="uploading || !canAutoStartPrint"
              />
            </Label>

            <PrintLaunchPanel
              v-if="startAfterUpload && canAutoStartPrint"
              v-model:plate-number="plateNumber"
              v-model:bed-leveling="bedLeveling"
              v-model:flow-calibration="flowCalibration"
              v-model:record-timelapse="recordTimelapse"
              v-model:use-ams="useAms"
              :is-three-mf="isSelectedThreeMf"
              :plate-error="plateValidationError"
              :has-ams="hasAms"
              :disabled="uploading"
            />
          </div>

          <!-- Progress -->
          <div v-if="uploading" class="space-y-1.5 rounded-xl border border-border bg-muted/30 px-3 py-2.5">
            <div class="flex items-center justify-between text-xs">
              <span class="text-muted-foreground">{{ uploadPhaseLabel }}</span>
              <span class="font-semibold tabular-nums text-foreground">{{ uploadPercent }}%</span>
            </div>
            <Progress
              :model-value="uploadPercent"
              :aria-label="t('files.upload.progressAria')"
              class="h-1.5 **:data-[slot=progress-indicator]:bg-emerald-500"
            />
          </div>

          <Alert
            v-if="uploadError"
            variant="destructive"
            class="border-destructive/30 bg-destructive/10"
          >
            <AlertCircle class="size-4" />
            <AlertDescription class="text-xs">
              {{ uploadError }}
            </AlertDescription>
          </Alert>
        </div>

        <DrawerFooter class="mt-4 flex-col-reverse px-0 pt-1 pb-0 sm:flex-row sm:justify-end">
          <Button
            type="button"
            variant="secondary"
            class="h-10 w-full sm:w-auto"
            @click="closeDrawer"
          >
            {{ uploading ? t('files.upload.buttons.cancelUpload') : t('common.actions.cancel') }}
          </Button>
          <Button
            type="submit"
            variant="default"
            class="h-10 w-full gap-1.5 sm:w-auto"
            :disabled="uploading || !selectedFile || !canUpload || !selectedStoragePool.available || Boolean(plateValidationError)"
          >
            <Play v-if="startAfterUpload" class="size-3.5" />
            <Upload v-else class="size-3.5" />
            <span>
              {{ uploading
                ? (startAfterUpload ? t('files.upload.buttons.uploadingAndStarting') : t('files.upload.buttons.uploading'))
                : (startAfterUpload ? t('files.upload.buttons.uploadAndPrint') : t('files.upload.buttons.uploadFile')) }}
            </span>
          </Button>
        </DrawerFooter>
      </form>
    </DrawerContent>
  </Drawer>
</template>
