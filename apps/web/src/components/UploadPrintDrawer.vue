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
import Badge from '@/components/ui/Badge.vue'
import Button from '@/components/ui/Button.vue'
import Drawer from '@/components/ui/Drawer.vue'
import Progress from '@/components/ui/Progress.vue'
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

const baseId = useId()
const fileInputId = `${baseId}-file`
const plateInputId = `${baseId}-plate`
const plateErrorId = `${baseId}-plate-error`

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
    ? 'Enter a whole build plate number between 1 and 32.'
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
    return `File (${formatFileSize(file.size)}) exceeds free space (${formatCapacityKb(pool.freeKb)}) on ${targetStorage.value === 'internal'
      ? 'Internal Storage'
      : 'USB Stick'}.`
  }
  return null
})

const wasFilenameSanitized = computed(() =>
  selectedFile.value !== null && targetFilename.value !== selectedFile.value.name,
)

const uploadPhaseLabel = computed(() => {
  if (uploadPhase.value === 'starting')
    return 'Starting print...'
  if (uploadPhase.value === 'transferring') {
    return targetStorage.value === 'internal'
      ? 'Writing to Internal Storage...'
      : 'Writing to USB Stick...'
  }
  return `Uploading... ${uploadPercent.value}%`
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
    uploadError.value = 'Select a sliced .3mf, .gcode.3mf, or .gcode file.'
    return
  }

  if (file.size <= 0) {
    selectedFile.value = null
    targetFilename.value = ''
    uploadError.value = 'The selected file is empty.'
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
        : `Upload failed (${xhr.status})`
      reject(new Error(errorMessage))
    }

    xhr.onerror = () => {
      if (activeXhr === xhr)
        activeXhr = null
      reject(new Error('Network error while uploading file'))
    }

    xhr.onabort = () => {
      if (activeXhr === xhr)
        activeXhr = null
      reject(new DOMException('Upload cancelled', 'AbortError'))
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
      uploadError.value = 'Enter a whole build plate number between 1 and 32.'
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
        throw new Error('File uploaded, but the printer is currently busy or offline and cannot start printing.')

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
        const msg = await readApiError(response, 'Failed to start print')
        throw new Error(`File uploaded, but failed to start print: ${msg}`)
      }
    }

    emit('uploaded', {
      file: uploadedFile,
      startedPrint: startAfterUpload.value,
    })
    emit('update:open', false)
  }
  catch (err) {
    if (err instanceof DOMException && err.name === 'AbortError')
      return
    if (uploadedFile) {
      emit('uploaded', {
        file: uploadedFile,
        startedPrint: false,
      })
    }
    uploadError.value = err instanceof Error
      ? err.message
      : 'Failed to upload file'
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
    title="Upload Sliced File"
    description="Send a .3mf, .gcode.3mf, or .gcode file to printer storage"
    @update:open="(next) => { if (!next) closeDrawer() }"
  >
    <form
      novalidate
      class="space-y-4"
      @submit.prevent="submitUpload"
    >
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
            ? 'border-emerald-500 bg-emerald-500/10'
            : 'border-zinc-700 bg-zinc-900/40 hover:border-zinc-600'"
          @dragover.prevent="isDragging = true"
          @dragleave.prevent="isDragging = false"
          @drop.prevent="onDrop"
        >
          <Upload class="mx-auto h-6 w-6 text-emerald-400" aria-hidden="true" />
          <p class="mt-2 text-xs font-medium text-zinc-200">
            Choose or drop a sliced file
          </p>
          <p class="mt-0.5 text-[11px] text-zinc-500">
            Supports .3mf, .gcode.3mf, and .gcode
          </p>
          <label
            :for="fileInputId"
            class="mt-3 inline-flex h-8 cursor-pointer items-center justify-center gap-1.5 rounded-lg bg-zinc-800 px-3 text-xs font-medium text-zinc-100 transition hover:bg-zinc-700 focus-within:ring-2 focus-within:ring-emerald-500"
          >
            Browse Files
          </label>
        </div>

        <div
          v-else
          class="space-y-1.5 rounded-xl border border-zinc-800/80 bg-zinc-900/60 px-3 py-2.5"
        >
          <div class="flex items-center justify-between gap-2">
            <div class="flex min-w-0 items-center gap-2">
              <FileBox class="h-4 w-4 shrink-0 text-emerald-400" aria-hidden="true" />
              <span class="truncate text-xs font-medium text-zinc-100" :title="targetFilename">
                {{ targetFilename }}
              </span>
            </div>
            <button
              type="button"
              aria-label="Remove selected file"
              :disabled="uploading"
              class="flex h-6 w-6 shrink-0 items-center justify-center rounded text-zinc-400 hover:bg-zinc-800 hover:text-zinc-200 disabled:opacity-40"
              @click="clearSelectedFile"
            >
              <X class="h-3.5 w-3.5" />
            </button>
          </div>
          <div class="flex flex-wrap items-center gap-1.5 text-[11px] text-zinc-400">
            <Badge variant="secondary" class="px-1.5 py-0 text-[10px] font-medium">
              {{ getExtensionBadge(targetFilename) }}
            </Badge>
            <span class="tabular-nums">{{ formatFileSize(selectedFile.size) }}</span>
          </div>
          <p v-if="wasFilenameSanitized" class="text-[11px] text-amber-300/90">
            Filename adjusted from "{{ selectedFile.name }}" for printer compatibility.
          </p>
        </div>
      </div>

      <!-- Target Storage -->
      <div class="space-y-1.5">
        <span class="block text-xs font-medium text-zinc-300">
          Target Storage
        </span>
        <div
          role="radiogroup"
          aria-label="Target printer storage"
          class="grid grid-cols-1 gap-2 sm:grid-cols-2"
        >
          <button
            type="button"
            role="radio"
            :aria-checked="targetStorage === 'internal'"
            :disabled="uploading || !storage.internal.available"
            class="flex items-center justify-between gap-2 rounded-xl border px-3 py-2.5 text-left transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-500 disabled:cursor-not-allowed disabled:opacity-50"
            :class="targetStorage === 'internal'
              ? 'border-sky-500/50 bg-sky-500/10 text-zinc-100'
              : 'border-zinc-800 bg-zinc-900/40 text-zinc-300 hover:border-zinc-700'"
            @click="targetStorage = 'internal'"
          >
            <span class="flex items-center gap-2">
              <HardDrive class="h-4 w-4 shrink-0 text-sky-400" aria-hidden="true" />
              <span>
                <span class="block text-xs font-medium">Internal Storage</span>
                <span class="block text-[11px] text-zinc-400">
                  {{ storage.internal.available
                    ? (storage.internal.totalKb > 0 ? `${formatCapacityKb(storage.internal.freeKb)} free` : 'Available')
                    : 'Unavailable' }}
                </span>
              </span>
            </span>
          </button>

          <button
            type="button"
            role="radio"
            :aria-checked="targetStorage === 'usb'"
            :disabled="uploading || !storage.usb.available"
            class="flex items-center justify-between gap-2 rounded-xl border px-3 py-2.5 text-left transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-500 disabled:cursor-not-allowed disabled:opacity-50"
            :class="targetStorage === 'usb'
              ? 'border-emerald-500/50 bg-emerald-500/10 text-zinc-100'
              : 'border-zinc-800 bg-zinc-900/40 text-zinc-300 hover:border-zinc-700'"
            @click="targetStorage = 'usb'"
          >
            <span class="flex items-center gap-2">
              <Usb class="h-4 w-4 shrink-0 text-emerald-400" aria-hidden="true" />
              <span>
                <span class="block text-xs font-medium">USB Stick</span>
                <span class="block text-[11px] text-zinc-400">
                  {{ storage.usb.available
                    ? (storage.usb.totalKb > 0 ? `${formatCapacityKb(storage.usb.freeKb)} free` : 'Available')
                    : 'Not inserted' }}
                </span>
              </span>
            </span>
          </button>
        </div>

        <p v-if="!hasAnyAvailableStorage" class="text-[11px] text-amber-300">
          No printer storage detected. Wait for telemetry or insert a USB stick.
        </p>
        <p v-else-if="storageCapacityWarning" class="text-[11px] text-amber-300">
          {{ storageCapacityWarning }}
        </p>
      </div>

      <!-- Optional Direct Print Start -->
      <div class="space-y-2">
        <label
          class="flex items-center justify-between gap-3 rounded-xl border border-zinc-800/80 bg-zinc-900/40 px-3 py-2.5"
          :class="canAutoStartPrint && !uploading ? 'cursor-pointer' : 'cursor-not-allowed opacity-60'"
        >
          <div>
            <span class="block text-xs font-medium text-zinc-200">Start print after upload</span>
            <span class="block text-[11px] text-zinc-500">
              {{ canAutoStartPrint
                ? 'Automatically launch this job once uploaded'
                : 'Finish or stop the active print first to auto-start' }}
            </span>
          </div>
          <input
            v-model="startAfterUpload"
            type="checkbox"
            :disabled="uploading || !canAutoStartPrint"
            class="h-4 w-4 rounded border-zinc-700 bg-zinc-950 accent-emerald-500"
          >
        </label>

        <div v-if="startAfterUpload && canAutoStartPrint" class="space-y-2 rounded-xl border border-zinc-800/80 bg-zinc-950/60 p-3">
          <div v-if="isSelectedThreeMf" class="space-y-1.5">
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
                :disabled="uploading"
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

          <label class="flex cursor-pointer items-center justify-between gap-3 py-1">
            <span class="text-xs text-zinc-200">Auto Bed Leveling</span>
            <input
              v-model="bedLeveling"
              type="checkbox"
              :disabled="uploading"
              class="h-4 w-4 rounded border-zinc-700 bg-zinc-950 accent-emerald-500"
            >
          </label>

          <label class="flex cursor-pointer items-center justify-between gap-3 py-1">
            <span class="text-xs text-zinc-200">Flow Dynamics Calibration</span>
            <input
              v-model="flowCalibration"
              type="checkbox"
              :disabled="uploading"
              class="h-4 w-4 rounded border-zinc-700 bg-zinc-950 accent-emerald-500"
            >
          </label>

          <label class="flex cursor-pointer items-center justify-between gap-3 py-1">
            <span class="text-xs text-zinc-200">Record Timelapse</span>
            <input
              v-model="recordTimelapse"
              type="checkbox"
              :disabled="uploading"
              class="h-4 w-4 rounded border-zinc-700 bg-zinc-950 accent-emerald-500"
            >
          </label>

          <label class="flex cursor-pointer items-center justify-between gap-3 py-1">
            <span class="text-xs text-zinc-200">
              Use AMS
              <span v-if="!hasAms" class="text-[11px] text-zinc-500">(external spool if off)</span>
            </span>
            <input
              v-model="useAms"
              type="checkbox"
              :disabled="uploading"
              class="h-4 w-4 rounded border-zinc-700 bg-zinc-950 accent-emerald-500"
            >
          </label>
        </div>
      </div>

      <!-- Progress -->
      <div v-if="uploading" class="space-y-1.5 rounded-xl border border-zinc-800 bg-zinc-900/50 px-3 py-2.5">
        <div class="flex items-center justify-between text-xs">
          <span class="text-zinc-300">{{ uploadPhaseLabel }}</span>
          <span class="font-semibold tabular-nums text-zinc-100">{{ uploadPercent }}%</span>
        </div>
        <Progress
          :model-value="uploadPercent"
          aria-label="Upload progress"
          indicator-class="bg-emerald-500"
        />
      </div>

      <div
        v-if="uploadError"
        role="alert"
        class="flex items-center gap-2 rounded-lg border border-rose-500/30 bg-rose-500/10 px-3 py-2 text-xs text-rose-300"
      >
        <AlertCircle class="h-3.5 w-3.5 shrink-0" />
        <span>{{ uploadError }}</span>
      </div>

      <div class="flex flex-col-reverse gap-2 pt-1 sm:flex-row sm:justify-end">
        <Button
          variant="secondary"
          class="h-10 w-full sm:w-auto"
          @click="closeDrawer"
        >
          {{ uploading ? 'Cancel Upload' : 'Cancel' }}
        </Button>
        <Button
          type="submit"
          variant="default"
          class="h-10 w-full gap-1.5 sm:w-auto"
          :disabled="uploading || !selectedFile || !canUpload || !selectedStoragePool.available || Boolean(plateValidationError)"
        >
          <Play v-if="startAfterUpload" class="h-3.5 w-3.5" />
          <Upload v-else class="h-3.5 w-3.5" />
          <span>
            {{ uploading
              ? (startAfterUpload ? 'Uploading & Starting...' : 'Uploading...')
              : (startAfterUpload ? 'Upload & Print' : 'Upload File') }}
          </span>
        </Button>
      </div>
    </form>
  </Drawer>
</template>
