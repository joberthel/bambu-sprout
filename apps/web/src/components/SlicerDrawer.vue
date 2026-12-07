<script setup lang="ts">
import type { PreviewToolLegendItem } from '@/components/GcodePreview3d.vue'
import type {
  BedType,
  BrimType,
  FilamentProfile,
  ModelInspectionResult,
  PlateObject,
  ProcessProfile,
  ProfilesResponse,
  SliceJobView,
  SlotAssignment,
  SupportType,
} from '@/components/slicer/types'
import type { PrinterStorageState } from '@/composables/usePrinterWs'
import type { PrinterFile, StorageSource } from '@/lib/printerFiles'
import {
  AlertCircle,
  ArrowLeft,
  ArrowRight,
  CopyPlus,
  FileBox,
  Layers,
  Plus,
  Scissors,
  Sliders,
  Trash2,
  Zap,
} from '@lucide/vue'
import { computed, onBeforeUnmount, onMounted, ref, useId, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import BuildPlatePreview3d from '@/components/slicer/BuildPlatePreview3d.vue'
import SlicerFilamentSection from '@/components/slicer/SlicerFilamentSection.vue'
import SlicerPreviewSection from '@/components/slicer/SlicerPreviewSection.vue'
import SlicerSettingsSection from '@/components/slicer/SlicerSettingsSection.vue'
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import {
  Card,
  CardContent,
  CardHeader,
  CardTitle,
} from '@/components/ui/card'
import {
  Stepper,
  StepperDescription,
  StepperIndicator,
  StepperItem,
  StepperSeparator,
  StepperTitle,
  StepperTrigger,
} from '@/components/ui/stepper'
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group'
import {
  BUSY_OR_UNKNOWN_STATES,
  formatFileSize,
} from '@/lib/printerFiles'

const props = withDefaults(defineProps<{
  gcodeState?: string
  printerConnected?: boolean
  readOnly?: boolean
  hasAms?: boolean
  nozzleDiameter?: string
  storage?: PrinterStorageState
}>(), {
  gcodeState: 'UNKNOWN',
  printerConnected: false,
  readOnly: false,
  hasAms: false,
  nozzleDiameter: '0.4',
  storage: () => ({
    internal: { available: false, freeKb: 0, totalKb: 0 },
    usb: { available: false, freeKb: 0, totalKb: 0 },
  }),
})

const emit = defineEmits<{
  uploaded: [payload: { file: PrinterFile, startedPrint: boolean }]
}>()

const VALID_MODEL_EXT = /\.(?:stl|3mf|obj|step|stp)$/i

const { t } = useI18n()
const baseId = useId()
const fileInputId = `${baseId}-model-file`

const currentStep = ref(1)
const slicerMode = ref<'quick' | 'expert'>('quick')
const loadingProfiles = ref(false)
const profiles = ref<ProfilesResponse>({
  available: false,
  source: 'unavailable',
  machines: [],
  processes: [],
  filaments: [],
  amsFilaments: [],
})

const plateObjects = ref<PlateObject[]>([])
const selectedObjectId = ref<string | null>(null)
const isDragging = ref(false)
const fileInputRef = ref<HTMLInputElement | null>(null)
const inspectingModel = ref(false)
const inspectionResult = ref<ModelInspectionResult | null>(null)

const selectedMachineId = ref('')
const selectedProcessId = ref('')
const slotAssignments = ref<SlotAssignment[]>([])

const bedType = ref<BedType>('Textured PEI Plate')
const brimType = ref<BrimType>('auto')
const brimWidth = ref(5)
const layerHeight = ref(0.2)
const infillDensity = ref(15)
const wallLoops = ref(2)
const supportEnabled = ref(false)
const supportType = ref<SupportType>('normal(auto)')
const supportFilamentSlot = ref(0)

const slicing = ref(false)
const sliceError = ref<string | null>(null)
const activeJob = ref<SliceJobView | null>(null)
const slicedGcode = ref<string | null>(null)

const targetStorage = ref<StorageSource>('usb')
const startAfterUpload = ref(false)
const bedLeveling = ref(true)
const flowCalibration = ref(false)
const recordTimelapse = ref(false)
const useAms = ref(true)
const sendingToPrinter = ref(false)
const printerFeedbackError = ref<string | null>(null)
const printerFeedbackSuccess = ref<string | null>(null)

let pollAbortController: AbortController | null = null
let inspectAbortController: AbortController | null = null
let nextObjectSeq = 1

const MATERIAL_FAMILY_ORDER = [
  'PLA',
  'PETG',
  'ABS',
  'ASA',
  'TPU',
  'PA',
  'PC',
  'Support',
  'Other',
] as const

function getMaterialFamily(profile: Pick<FilamentProfile, 'name' | 'filamentType'>): string {
  if (/support|\bpva\b|\bbvoh\b|\bhips\b/i.test(profile.name) || ['PVA', 'BVOH', 'HIPS'].includes(profile.filamentType))
    return 'Support'
  const base = profile.filamentType.split(/[-_]/)[0]?.toUpperCase() ?? ''
  if (base === 'PLA' || base === 'PHA')
    return 'PLA'
  if (base === 'PETG' || base === 'PCTG')
    return 'PETG'
  if (base === 'ABS')
    return 'ABS'
  if (base === 'ASA')
    return 'ASA'
  if (base === 'TPU')
    return 'TPU'
  if (base === 'PA' || base === 'PPA')
    return 'PA'
  if (base === 'PC')
    return 'PC'
  return 'Other'
}

function getProfileById(id: string): FilamentProfile | undefined {
  return profiles.value.filaments.find(f => f.id === id)
}

function resolveMaterialFamilyForProfile(profileId: string): string {
  const profile = getProfileById(profileId)
  return profile
    ? getMaterialFamily(profile)
    : 'All'
}

const compatibleProcesses = computed<ProcessProfile[]>(() => {
  const machineId = selectedMachineId.value
  const list = machineId
    ? profiles.value.processes.filter(
        p => p.compatiblePrinters.length === 0 || p.compatiblePrinters.includes(machineId),
      )
    : profiles.value.processes

  const seenNames = new Set<string>()
  return list.filter((proc) => {
    if (seenNames.has(proc.name))
      return false
    seenNames.add(proc.name)
    return true
  })
})

const compatibleFilaments = computed<FilamentProfile[]>(() => {
  const machineId = selectedMachineId.value
  const list = machineId
    ? profiles.value.filaments.filter(
        f => f.compatiblePrinters.length === 0 || f.compatiblePrinters.includes(machineId),
      )
    : profiles.value.filaments

  const byName = new Map<string, FilamentProfile>()
  for (const fil of list) {
    const existing = byName.get(fil.name)
    if (!existing || (existing.compatiblePrinters.length === 0 && fil.compatiblePrinters.length > 0))
      byName.set(fil.name, fil)
  }
  return [
    ...byName.values(),
  ].sort((a, b) => a.name.localeCompare(b.name))
})

const availableMaterialFamilies = computed<string[]>(() => {
  const present = new Set(compatibleFilaments.value.map(getMaterialFamily))
  const ordered = MATERIAL_FAMILY_ORDER.filter(family => present.has(family))
  return ['All', ...ordered]
})

function getFilteredFilamentsForSlot(slot: SlotAssignment): {
  bambu: FilamentProfile[]
  other: FilamentProfile[]
} {
  const family = slot.materialFamily
  const matching = family === 'All'
    ? compatibleFilaments.value
    : compatibleFilaments.value.filter(f => getMaterialFamily(f) === family)

  const current = getProfileById(slot.profileId)
  const list = (current && !matching.some(f => f.id === current.id)
    ? [current, ...matching]
    : matching).filter(item => Boolean(item.id))

  const bambu: FilamentProfile[] = []
  const other: FilamentProfile[] = []
  for (const item of list) {
    if (item.vendor.toLowerCase().includes('bambu'))
      bambu.push(item)
    else
      other.push(item)
  }
  return { bambu, other }
}

function formatFilamentOptionLabel(fil: FilamentProfile): string {
  const typeSuffix = fil.filamentType && !fil.name.toUpperCase().includes(fil.filamentType.toUpperCase())
    ? ` (${fil.filamentType})`
    : ''
  const tempSuffix = fil.nozzleTempMin !== null && fil.nozzleTempMax !== null
    ? ` · ${fil.nozzleTempMin}–${fil.nozzleTempMax}°C`
    : ''
  return `${fil.name}${typeSuffix}${tempSuffix}`
}

function formatProfileMetaSummary(profileId: string): string | null {
  const fil = getProfileById(profileId)
  if (!fil)
    return null
  const parts: string[] = [fil.vendor]
  if (fil.nozzleTempMin !== null && fil.nozzleTempMax !== null)
    parts.push(t('slicer.filament.metaNozzle', { min: fil.nozzleTempMin, max: fil.nozzleTempMax }))
  if (fil.bedTemp !== null && fil.bedTemp > 0)
    parts.push(t('slicer.filament.metaBed', { temp: fil.bedTemp }))
  return parts.join(' · ')
}

const isPrinterBusyOrUnknown = computed(() =>
  BUSY_OR_UNKNOWN_STATES.has(props.gcodeState),
)

const canSendToPrinter = computed(() =>
  props.printerConnected && !props.readOnly,
)

const canAutoStartPrint = computed(() =>
  canSendToPrinter.value && !isPrinterBusyOrUnknown.value,
)

const previewToolColors = computed<Record<number, string>>(() => {
  const map: Record<number, string> = {}
  for (const slot of slotAssignments.value)
    map[slot.slotIndex] = slot.colorHex
  if (Object.keys(map).length === 0)
    map[0] = '#10b981'
  return map
})

const previewLegend = computed<PreviewToolLegendItem[]>(() =>
  slotAssignments.value.map((slot) => {
    const profileName = profiles.value.filaments.find(f => f.id === slot.profileId)?.name ?? slot.profileId
    const amsItem = profiles.value.amsFilaments.find(a => a.slotId === slot.amsSlotId)
    return {
      slotIndex: slot.slotIndex,
      label: amsItem
        ? `${amsItem.slotCode} (${profileName})`
        : `${t('slicer.filament.defaultSlotLabel', { num: slot.slotIndex + 1 })} (${profileName})`,
      colorHex: slot.colorHex,
    }
  }),
)

const formattedSliceTime = computed(() => {
  const sec = activeJob.value?.summary?.estimatedSeconds
  if (sec === null || sec === undefined || sec <= 0)
    return '--'
  const totalMinutes = Math.max(1, Math.round(sec / 60))
  const hours = Math.floor(totalMinutes / 60)
  const mins = totalMinutes % 60
  if (hours > 0) {
    return mins > 0
      ? `${hours}h ${mins}m`
      : `${hours}h`
  }
  return `${mins}m`
})

const hasCompletedSlice = computed(() =>
  Boolean(activeJob.value && activeJob.value.status === 'completed' && slicedGcode.value),
)

const totalPlateInstances = computed(() =>
  plateObjects.value.reduce((sum, obj) => sum + Math.max(1, obj.copies), 0),
)

const slicerBadgeText = computed(() => {
  if (!profiles.value.available)
    return t('slicer.badge.unavailable')
  if (profiles.value.source === 'mock')
    return t('slicer.badge.mock')
  if (profiles.value.source === 'bambu-studio')
    return t('slicer.badge.bambuStudio')
  return t('slicer.badge.ready')
})

function resolveDefaultStorage(): StorageSource {
  if (props.storage.internal.available)
    return 'internal'
  if (props.storage.usb.available)
    return 'usb'
  return 'usb'
}

function buildDefaultSlotAssignment(
  slotIndex: number,
  label: string,
  preferredType?: string,
  preferredColor?: string,
): SlotAssignment {
  const amsList = profiles.value.amsFilaments
  const matchingAms = preferredType
    ? amsList.find(a => a.trayType.toLowerCase() === preferredType.toLowerCase())
    : undefined
  const fallbackAms = matchingAms ?? amsList[slotIndex % Math.max(1, amsList.length)]
  const pool = compatibleFilaments.value.length > 0
    ? compatibleFilaments.value
    : profiles.value.filaments
  const fallbackFilament = pool[0]

  if (fallbackAms) {
    const matchedInPool = fallbackAms.matchedProfileId
      ? (pool.find(f => f.id === fallbackAms.matchedProfileId)
        ?? pool.find(f => f.name === fallbackAms.matchedProfileName)
        ?? getProfileById(fallbackAms.matchedProfileId))
      : undefined
    const profileId = matchedInPool?.id ?? fallbackFilament?.id ?? ''
    return {
      slotIndex,
      label,
      amsSlotId: fallbackAms.slotId,
      globalSlotIndex: fallbackAms.globalSlotIndex,
      materialFamily: resolveMaterialFamilyForProfile(profileId),
      profileId,
      colorHex: preferredColor ?? fallbackAms.colorHex,
    }
  }

  const profileId = fallbackFilament?.id ?? ''
  return {
    slotIndex,
    label,
    amsSlotId: 'custom',
    globalSlotIndex: -1,
    materialFamily: resolveMaterialFamilyForProfile(profileId),
    profileId,
    colorHex: preferredColor ?? fallbackFilament?.colorHex ?? '#10B981',
  }
}

function syncSlotsFromInspection(result: ModelInspectionResult | null): void {
  const inspected = result?.filamentSlots.length
    ? result.filamentSlots
    : [
        {
          slotIndex: 0,
          label: t('slicer.filament.defaultSlotLabel', { num: 1 }),
        },
      ]

  slotAssignments.value = inspected.map(slot =>
    buildDefaultSlotAssignment(slot.slotIndex, slot.label, slot.filamentType, slot.colorHex),
  )
}

async function fetchProfiles(): Promise<void> {
  loadingProfiles.value = true
  try {
    const res = await fetch('/api/slicer/profiles', { cache: 'no-store' })
    if (!res.ok)
      return
    const data = await res.json() as ProfilesResponse
    profiles.value = data

    if (!selectedMachineId.value && data.machines.length > 0) {
      const nozzle = props.nozzleDiameter.trim() || '0.4'
      const matchedMachine = data.machines.find(m => m.nozzleDiameter === nozzle) ?? data.machines[0]!
      selectedMachineId.value = matchedMachine.id
    }
    if (!selectedProcessId.value && compatibleProcesses.value.length > 0) {
      const standard = compatibleProcesses.value.find(p => p.id.includes('0.20mm Standard'))
        ?? compatibleProcesses.value[0]!
      selectedProcessId.value = standard.id
    }

    if (slotAssignments.value.length === 0)
      syncSlotsFromInspection(inspectionResult.value)
  }
  catch {
    // Keep existing availability state on transient fetch errors
  }
  finally {
    loadingProfiles.value = false
  }
}

async function inspectPrimaryFile(file: File): Promise<void> {
  inspectingModel.value = true
  inspectAbortController?.abort()
  const controller = new AbortController()
  inspectAbortController = controller

  try {
    const res = await fetch(`/api/slicer/inspect?filename=${encodeURIComponent(file.name)}`, {
      method: 'POST',
      headers: { 'content-type': 'application/octet-stream' },
      body: file,
      signal: controller.signal,
    })
    if (controller.signal.aborted)
      return
    if (res.ok) {
      const inspected = await res.json() as ModelInspectionResult
      inspectionResult.value = inspected
      syncSlotsFromInspection(inspected)
    }
    else {
      inspectionResult.value = null
      syncSlotsFromInspection(null)
    }
  }
  catch {
    if (controller.signal.aborted)
      return
    inspectionResult.value = null
    syncSlotsFromInspection(null)
  }
  finally {
    if (inspectAbortController === controller) {
      inspectAbortController = null
      inspectingModel.value = false
    }
  }
}

async function handleFilesPicked(fileList: FileList | File[] | null | undefined): Promise<void> {
  sliceError.value = null
  printerFeedbackError.value = null
  printerFeedbackSuccess.value = null
  if (!fileList || fileList.length === 0)
    return

  const validFiles: File[] = []
  for (const file of Array.from(fileList)) {
    if (!VALID_MODEL_EXT.test(file.name)) {
      sliceError.value = t('slicer.errors.unsupportedFile', { name: file.name })
      continue
    }
    if (file.size <= 0) {
      sliceError.value = t('slicer.errors.emptyFile', { name: file.name })
      continue
    }
    validFiles.push(file)
  }

  if (validFiles.length === 0)
    return

  const wasEmpty = plateObjects.value.length === 0
  for (const file of validFiles) {
    const id = `obj-${nextObjectSeq++}`
    plateObjects.value.push({
      id,
      file,
      name: file.name,
      copies: 1,
      rotationX: 0,
      rotationY: 0,
      rotationZ: 0,
    })
    selectedObjectId.value = id
  }

  activeJob.value = null
  slicedGcode.value = null

  if (wasEmpty && validFiles[0])
    await inspectPrimaryFile(validFiles[0])
}

function onFileChange(event: Event): void {
  const input = event.target as HTMLInputElement | null
  void handleFilesPicked(input?.files)
  if (input)
    input.value = ''
}

function onDrop(event: DragEvent): void {
  isDragging.value = false
  if (slicing.value)
    return
  void handleFilesPicked(event.dataTransfer?.files)
}

function duplicatePlateObject(id: string): void {
  const target = plateObjects.value.find(o => o.id === id)
  if (!target)
    return
  target.copies = Math.min(50, target.copies + 1)
  selectedObjectId.value = id
}

function removePlateObject(id: string): void {
  plateObjects.value = plateObjects.value.filter(o => o.id !== id)
  if (selectedObjectId.value === id)
    selectedObjectId.value = plateObjects.value[0]?.id ?? null
  if (plateObjects.value.length === 0) {
    inspectionResult.value = null
    activeJob.value = null
    slicedGcode.value = null
    syncSlotsFromInspection(null)
  }
}

function updateObjectRotation(payload: { id: string, rotationX: number, rotationY: number, rotationZ: number }): void {
  const target = plateObjects.value.find(o => o.id === payload.id)
  if (!target)
    return
  target.rotationX = payload.rotationX
  target.rotationY = payload.rotationY
  target.rotationZ = payload.rotationZ
}

function clearAllModels(): void {
  inspectAbortController?.abort()
  inspectAbortController = null
  inspectingModel.value = false
  plateObjects.value = []
  selectedObjectId.value = null
  inspectionResult.value = null
  activeJob.value = null
  slicedGcode.value = null
  currentStep.value = 1
  sliceError.value = null
  syncSlotsFromInspection(null)
  if (fileInputRef.value)
    fileInputRef.value.value = ''
}

function onSlotAmsChange(slot: SlotAssignment, amsSlotId: string): void {
  slot.amsSlotId = amsSlotId
  if (amsSlotId === 'custom') {
    slot.globalSlotIndex = -1
    return
  }
  const matchedAms = profiles.value.amsFilaments.find(item => item.slotId === amsSlotId)
  if (!matchedAms)
    return
  slot.globalSlotIndex = matchedAms.globalSlotIndex
  slot.colorHex = matchedAms.colorHex
  if (matchedAms.matchedProfileId) {
    const pool = compatibleFilaments.value.length > 0
      ? compatibleFilaments.value
      : profiles.value.filaments
    const matchedInPool = pool.find(f => f.id === matchedAms.matchedProfileId)
      ?? pool.find(f => f.name === matchedAms.matchedProfileName)
    slot.profileId = matchedInPool?.id ?? matchedAms.matchedProfileId
    slot.materialFamily = resolveMaterialFamilyForProfile(slot.profileId)
  }
}

function onSlotMaterialChange(slot: SlotAssignment, family: string): void {
  slot.materialFamily = family
  const { bambu, other } = getFilteredFilamentsForSlot(slot)
  const candidates = [
    ...bambu,
    ...other,
  ].filter(
    f => family === 'All' || getMaterialFamily(f) === family,
  )
  const currentMatches = candidates.some(f => f.id === slot.profileId)
  if (!currentMatches && candidates[0])
    slot.profileId = candidates[0].id
}

function onSlotProfileChange(slot: SlotAssignment, profileId: string): void {
  slot.profileId = profileId
  slot.materialFamily = resolveMaterialFamilyForProfile(profileId)
  if (slot.amsSlotId === 'custom') {
    const profile = getProfileById(profileId)
    if (profile?.colorHex)
      slot.colorHex = profile.colorHex
  }
}

function onSlotColorChange(slot: SlotAssignment, colorHex: string): void {
  slot.colorHex = colorHex
}

watch(selectedMachineId, () => {
  const procs = compatibleProcesses.value
  if (procs.length > 0 && !procs.some(p => p.id === selectedProcessId.value)) {
    const currentProcName = profiles.value.processes.find(p => p.id === selectedProcessId.value)?.name
    const matchingProc = (currentProcName
      ? procs.find(p => p.name === currentProcName)
      : undefined)
    ?? procs.find(p => p.id.includes('Standard'))
    ?? procs[0]!
    onProcessPresetChange(matchingProc.id)
  }

  const fils = compatibleFilaments.value
  if (fils.length > 0) {
    for (const slot of slotAssignments.value) {
      if (fils.some(f => f.id === slot.profileId))
        continue
      const currentName = getProfileById(slot.profileId)?.name
      const replacement = (currentName
        ? fils.find(f => f.name === currentName)
        : undefined)
      ?? fils.find(f => getMaterialFamily(f) === slot.materialFamily)
      ?? fils[0]!
      slot.profileId = replacement.id
      slot.materialFamily = resolveMaterialFamilyForProfile(replacement.id)
    }
  }
})

function addExtraFilamentSlot(): void {
  const nextIndex = slotAssignments.value.length
  if (nextIndex >= 8)
    return
  slotAssignments.value.push(
    buildDefaultSlotAssignment(nextIndex, `Slot ${nextIndex + 1}`),
  )
}

function removeFilamentSlot(slotIndex: number): void {
  if (slotAssignments.value.length <= 1)
    return
  const removedOneBased = slotIndex + 1
  slotAssignments.value = slotAssignments.value
    .filter(item => item.slotIndex !== slotIndex)
    .map((item, idx) => ({
      ...item,
      slotIndex: idx,
      label: `Slot ${idx + 1}`,
    }))
  if (supportFilamentSlot.value === removedOneBased)
    supportFilamentSlot.value = 0
  else if (supportFilamentSlot.value > removedOneBased)
    supportFilamentSlot.value -= 1
}

function onProcessPresetChange(processId: string): void {
  selectedProcessId.value = processId
  const proc = profiles.value.processes.find(p => p.id === processId)
  const parsedHeight = proc
    ? Number(proc.layerHeight)
    : Number.NaN
  if (Number.isFinite(parsedHeight) && parsedHeight >= 0.04 && parsedHeight <= 0.6)
    layerHeight.value = parsedHeight
}

async function runSlice(): Promise<void> {
  if (plateObjects.value.length === 0 || slicing.value)
    return
  if (slotAssignments.value.length === 0 || slotAssignments.value.some(s => !s.profileId)) {
    sliceError.value = t('slicer.errors.missingFilamentProfile')
    return
  }

  slicing.value = true
  sliceError.value = null
  printerFeedbackError.value = null
  printerFeedbackSuccess.value = null
  slicedGcode.value = null
  activeJob.value = null

  pollAbortController?.abort()
  const controller = new AbortController()
  pollAbortController = controller

  try {
    const primaryObject = plateObjects.value[0]!
    const uniqueFiles: File[] = []
    const fileIndexMap = new Map<File, number>()
    for (const obj of plateObjects.value) {
      if (!fileIndexMap.has(obj.file)) {
        fileIndexMap.set(obj.file, uniqueFiles.length)
        uniqueFiles.push(obj.file)
      }
    }

    const plateObjectsPayload = plateObjects.value.map(obj => ({
      fileIndex: fileIndexMap.get(obj.file) ?? 0,
      copies: obj.copies,
      rotationX: obj.rotationX,
      rotationY: obj.rotationY,
      rotationZ: obj.rotationZ,
    }))

    const sliceConfig = {
      filename: primaryObject.name,
      ...(selectedMachineId.value
        ? { machineId: selectedMachineId.value }
        : {}),
      ...(selectedProcessId.value
        ? { processId: selectedProcessId.value }
        : {}),
      nozzleDiameter: props.nozzleDiameter || '0.4',
      plateNumber: 1,
      filaments: slotAssignments.value.map(slot => ({
        profileId: slot.profileId,
        colorHex: slot.colorHex,
        amsSlotIndex: slot.globalSlotIndex,
      })),
      overrides: {
        bedType: bedType.value,
        brimType: brimType.value,
        brimWidth: brimType.value === 'no_brim'
          ? 0
          : brimWidth.value,
        layerHeight: layerHeight.value,
        infillDensity: infillDensity.value,
        wallLoops: wallLoops.value,
        supportEnabled: supportEnabled.value,
        supportType: supportType.value,
        ...(supportEnabled.value && supportFilamentSlot.value > 0
          ? {
              supportFilamentSlot: supportFilamentSlot.value,
              supportInterfaceFilamentSlot: supportFilamentSlot.value,
            }
          : {}),
      },
      plateObjects: plateObjectsPayload,
    }

    const formData = new FormData()
    for (const file of uniqueFiles)
      formData.append('files', file, file.name)
    formData.append('config', JSON.stringify(sliceConfig))
    formData.append('plateObjects', JSON.stringify(plateObjectsPayload))

    const res = await fetch('/api/slicer/slice', {
      method: 'POST',
      body: formData,
      signal: controller.signal,
    })

    if (!res.ok) {
      const payload = await res.json().catch(() => null) as { error?: string } | null
      throw new Error(payload?.error || t('slicer.errors.sliceRequestFailed', { status: res.status }))
    }

    let job = await res.json() as SliceJobView
    activeJob.value = job

    let consecutivePollErrors = 0
    while (job.status === 'queued' || job.status === 'slicing') {
      await new Promise(resolve => setTimeout(resolve, 600))
      if (controller.signal.aborted)
        return
      let pollRes: Response
      try {
        pollRes = await fetch(`/api/slicer/jobs/${encodeURIComponent(job.id)}`, {
          signal: controller.signal,
          cache: 'no-store',
        })
      }
      catch (pollErr) {
        if (controller.signal.aborted)
          return
        if (consecutivePollErrors < 5) {
          consecutivePollErrors += 1
          continue
        }
        throw pollErr
      }
      if (!pollRes.ok) {
        if (pollRes.status >= 500 && consecutivePollErrors < 5) {
          consecutivePollErrors += 1
          continue
        }
        throw new Error(t('slicer.errors.pollSliceFailed', { status: pollRes.status }))
      }
      consecutivePollErrors = 0
      job = await pollRes.json() as SliceJobView
      activeJob.value = job
    }

    if (job.status === 'failed')
      throw new Error(job.error || t('slicer.errors.slicingFailed'))

    const gcodeRes = await fetch(`/api/slicer/jobs/${encodeURIComponent(job.id)}/gcode`, {
      signal: controller.signal,
      cache: 'no-store',
    })
    if (!gcodeRes.ok)
      throw new Error(t('slicer.errors.loadGcodeFailed'))

    slicedGcode.value = await gcodeRes.text()
    currentStep.value = 3
  }
  catch (err) {
    if (controller.signal.aborted)
      return
    sliceError.value = err instanceof Error
      ? err.message
      : t('slicer.errors.slicingFailed')
  }
  finally {
    if (pollAbortController === controller) {
      pollAbortController = null
      slicing.value = false
    }
  }
}

async function sendSlicedToPrinter(): Promise<void> {
  const job = activeJob.value
  if (!job || job.status !== 'completed' || sendingToPrinter.value || !canSendToPrinter.value)
    return

  const shouldStart = startAfterUpload.value && canAutoStartPrint.value
  sendingToPrinter.value = true
  printerFeedbackError.value = null
  printerFeedbackSuccess.value = null

  try {
    const amsMapping = useAms.value
      ? slotAssignments.value.map(slot => slot.globalSlotIndex)
      : undefined

    const res = await fetch(`/api/printer/slicer-jobs/${encodeURIComponent(job.id)}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        storage: targetStorage.value,
        startPrint: shouldStart,
        plateNumber: job.plateNumber,
        bedLeveling: bedLeveling.value,
        flowCalibration: flowCalibration.value,
        timelapse: recordTimelapse.value,
        useAms: useAms.value,
        ...(amsMapping !== undefined
          ? { amsMapping }
          : {}),
      }),
    })

    if (!res.ok) {
      const payload = await res.json().catch(() => null) as { error?: string } | null
      throw new Error(payload?.error || t('slicer.errors.uploadFailed', { status: res.status }))
    }

    const payload = await res.json() as { file: PrinterFile, startedPrint: boolean }
    printerFeedbackSuccess.value = payload.startedPrint
      ? t('slicer.success.uploadedAndStarted', { name: payload.file.name })
      : t('slicer.success.uploadedTo', {
          storage: targetStorage.value === 'internal'
            ? t('common.storage.internalStorage')
            : t('common.storage.usbStick'),
          name: payload.file.name,
        })
    emit('uploaded', payload)
  }
  catch (err) {
    printerFeedbackError.value = err instanceof Error
      ? err.message
      : t('slicer.errors.sendFailed')
  }
  finally {
    sendingToPrinter.value = false
  }
}

function handleStepChange(step: number | undefined): void {
  if (typeof step !== 'number')
    return
  if (step === 2 && plateObjects.value.length === 0)
    return
  if (step === 3 && !hasCompletedSlice.value)
    return
  currentStep.value = step
}

watch(
  () => props.hasAms,
  (nextHasAms) => {
    useAms.value = nextHasAms
  },
  { immediate: true },
)

onMounted(() => {
  targetStorage.value = resolveDefaultStorage()
  void fetchProfiles()
})

onBeforeUnmount(() => {
  inspectAbortController?.abort()
  pollAbortController?.abort()
})
</script>

<template>
  <Card class="overflow-hidden">
    <CardHeader class="border-b border-border pb-4">
      <div class="flex flex-wrap items-center justify-between gap-3">
        <div>
          <CardTitle class="flex items-center gap-2 text-base">
            <Scissors class="h-4 w-4 text-primary" />
            <span>{{ t('slicer.title') }}</span>
            <Badge
              v-if="profiles.available"
              variant="outline"
              class="border-emerald-500/30 bg-emerald-500/10 text-[10px] text-emerald-600 dark:text-emerald-300"
            >
              {{ slicerBadgeText }}
            </Badge>
          </CardTitle>
        </div>

        <!-- Quick Mode vs. Expert Mode -->
        <ToggleGroup
          type="single"
          variant="outline"
          size="sm"
          :model-value="slicerMode"
          :aria-label="t('slicer.mode.ariaLabel')"
          @update:model-value="(val) => { if (val === 'quick' || val === 'expert') slicerMode = val }"
        >
          <ToggleGroupItem value="quick" class="gap-1.5 text-xs">
            <Zap class="h-3.5 w-3.5" />
            <span>{{ t('slicer.mode.quick') }}</span>
          </ToggleGroupItem>
          <ToggleGroupItem value="expert" class="gap-1.5 text-xs">
            <Sliders class="h-3.5 w-3.5" />
            <span>{{ t('slicer.mode.expert') }}</span>
          </ToggleGroupItem>
        </ToggleGroup>
      </div>

      <!-- 3-Step Stepper -->
      <Stepper
        :model-value="currentStep"
        class="mt-4 flex w-full items-start justify-between gap-2"
        @update:model-value="handleStepChange"
      >
        <StepperItem
          :step="1"
          class="relative flex flex-1 flex-col items-center text-center"
        >
          <StepperTrigger class="flex flex-col items-center gap-1.5 rounded-lg p-1.5">
            <StepperIndicator>1</StepperIndicator>
            <div class="space-y-0.5">
              <StepperTitle class="text-xs font-semibold">
                {{ t('slicer.steps.plate.title') }}
              </StepperTitle>
              <StepperDescription class="hidden text-[11px] sm:block">
                {{ t('slicer.steps.plate.description') }}
              </StepperDescription>
            </div>
          </StepperTrigger>
          <StepperSeparator class="hidden sm:block" />
        </StepperItem>

        <StepperItem
          :step="2"
          :disabled="plateObjects.length === 0"
          class="relative flex flex-1 flex-col items-center text-center"
        >
          <StepperTrigger class="flex flex-col items-center gap-1.5 rounded-lg p-1.5">
            <StepperIndicator>2</StepperIndicator>
            <div class="space-y-0.5">
              <StepperTitle class="text-xs font-semibold">
                {{ t('slicer.steps.settings.title') }}
              </StepperTitle>
              <StepperDescription class="hidden text-[11px] sm:block">
                {{ t('slicer.steps.settings.description') }}
              </StepperDescription>
            </div>
          </StepperTrigger>
          <StepperSeparator class="hidden sm:block" />
        </StepperItem>

        <StepperItem
          :step="3"
          :disabled="!hasCompletedSlice"
          class="relative flex flex-1 flex-col items-center text-center"
        >
          <StepperTrigger class="flex flex-col items-center gap-1.5 rounded-lg p-1.5">
            <StepperIndicator>3</StepperIndicator>
            <div class="space-y-0.5">
              <StepperTitle class="text-xs font-semibold">
                {{ t('slicer.steps.preview.title') }}
              </StepperTitle>
              <StepperDescription class="hidden text-[11px] sm:block">
                {{ t('slicer.steps.preview.description') }}
              </StepperDescription>
            </div>
          </StepperTrigger>
        </StepperItem>
      </Stepper>
    </CardHeader>

    <CardContent class="space-y-4 pt-4">
      <!-- Slicer unavailable banner -->
      <Alert
        v-if="!loadingProfiles && !profiles.available"
        class="border-amber-500/30 bg-amber-500/10 text-amber-800 dark:text-amber-200"
      >
        <AlertCircle class="h-4 w-4 text-amber-500 dark:text-amber-400" />
        <AlertTitle class="text-xs font-medium">
          {{ t('slicer.unavailable.title') }}
        </AlertTitle>
        <AlertDescription class="text-[11px] text-amber-700/90 dark:text-amber-200/80">
          {{ t('slicer.unavailable.descriptionPrefix') }} <code class="font-mono">SLICER_URL</code> {{ t('slicer.unavailable.descriptionOrRun') }} <code class="font-mono">bambu-slicer</code> {{ t('slicer.unavailable.descriptionService') }} <code class="font-mono">BAMBU_MOCK=true</code>).
        </AlertDescription>
      </Alert>

      <!-- STEP 1: Build Plate & 3D-Ausrichtung -->
      <div v-show="currentStep === 1" class="space-y-4">
        <input
          :id="fileInputId"
          ref="fileInputRef"
          type="file"
          multiple
          accept=".stl,.3mf,.obj,.step,.stp"
          class="sr-only"
          @change="onFileChange"
        >

        <div class="grid grid-cols-1 gap-4 lg:grid-cols-12 lg:items-start">
          <!-- Left: Dropzone & Object List -->
          <div class="space-y-3 lg:col-span-5">
            <div
              class="rounded-xl border border-dashed p-4 text-center transition"
              :class="isDragging
                ? 'border-primary bg-primary/10'
                : 'border-border bg-card/50 hover:border-muted-foreground/50'"
              @dragover.prevent="isDragging = true"
              @dragleave.prevent="isDragging = false"
              @drop.prevent="onDrop"
            >
              <FileBox class="mx-auto h-6 w-6 text-muted-foreground" />
              <p class="mt-1.5 text-xs font-medium text-foreground">
                {{ t('slicer.step1.dropTitle') }}
              </p>
              <p class="mt-0.5 text-[11px] text-muted-foreground">
                {{ t('slicer.step1.dropSubtitle') }}
              </p>
              <Button
                type="button"
                size="sm"
                variant="secondary"
                class="mt-2.5 gap-1.5"
                :disabled="slicing"
                @click="fileInputRef?.click()"
              >
                <Plus class="h-3.5 w-3.5" />
                <span>{{ plateObjects.length > 0 ? t('slicer.step1.addObject') : t('slicer.step1.selectModels') }}</span>
              </Button>
            </div>

            <!-- Compact Object List -->
            <div v-if="plateObjects.length > 0" class="space-y-2">
              <div class="flex items-center justify-between gap-2">
                <h3 class="text-xs font-semibold uppercase tracking-wider text-muted-foreground">
                  {{ t('slicer.step1.objectsHeading', { count: plateObjects.length, instances: totalPlateInstances }) }}
                </h3>
                <Button
                  type="button"
                  variant="ghost"
                  size="xs"
                  class="text-muted-foreground hover:text-foreground"
                  :disabled="slicing"
                  @click="clearAllModels"
                >
                  {{ t('slicer.step1.clearAll') }}
                </Button>
              </div>

              <div class="space-y-1.5">
                <div
                  v-for="obj in plateObjects"
                  :key="obj.id"
                  class="flex items-center justify-between gap-2 rounded-xl border px-3 py-2 transition cursor-pointer"
                  :class="selectedObjectId === obj.id
                    ? 'border-primary bg-primary/10'
                    : 'border-border bg-card/60 hover:border-muted-foreground/50'"
                  @click="selectedObjectId = obj.id"
                >
                  <div class="min-w-0 flex-1">
                    <div class="flex items-center gap-1.5">
                      <span class="truncate text-xs font-semibold text-foreground">
                        {{ obj.name }}
                      </span>
                      <Badge variant="secondary" class="h-4 px-1.5 text-[10px] tabular-nums">
                        {{ obj.copies }}×
                      </Badge>
                    </div>
                    <p class="text-[11px] text-muted-foreground">
                      {{ formatFileSize(obj.file.size) }}
                      <template v-if="obj.rotationX || obj.rotationY || obj.rotationZ">
                        · {{ obj.rotationX }}°/{{ obj.rotationY }}°/{{ obj.rotationZ }}°
                      </template>
                    </p>
                  </div>

                  <div class="flex shrink-0 items-center gap-1" @click.stop>
                    <Button
                      type="button"
                      variant="outline"
                      size="xs"
                      class="gap-1 px-2 text-[11px]"
                      :title="t('slicer.step1.duplicateTitle')"
                      :disabled="slicing"
                      @click="duplicatePlateObject(obj.id)"
                    >
                      <CopyPlus class="h-3 w-3" />
                      <span>+1</span>
                    </Button>
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon-xs"
                      :aria-label="t('slicer.step1.removeObjectAria')"
                      class="text-muted-foreground hover:text-destructive"
                      :disabled="slicing"
                      @click="removePlateObject(obj.id)"
                    >
                      <Trash2 class="h-3.5 w-3.5" />
                    </Button>
                  </div>
                </div>
              </div>
            </div>

            <Alert v-if="sliceError" variant="destructive">
              <AlertCircle class="h-4 w-4" />
              <AlertDescription class="text-xs">
                {{ sliceError }}
              </AlertDescription>
            </Alert>
          </div>

          <!-- Right: Pre-Slice 3D Build Plate -->
          <div class="lg:col-span-7">
            <BuildPlatePreview3d
              :objects="plateObjects"
              :selected-object-id="selectedObjectId"
              @update:selected-object-id="(id) => { selectedObjectId = id }"
              @update-rotation="updateObjectRotation"
            />
          </div>
        </div>

        <div class="flex items-center justify-end pt-1">
          <Button
            type="button"
            size="default"
            class="gap-2"
            :disabled="plateObjects.length === 0"
            @click="currentStep = 2"
          >
            <span>{{ t('slicer.step1.nextButton') }}</span>
            <ArrowRight class="h-4 w-4" />
          </Button>
        </div>
      </div>

      <!-- STEP 2: Material & Settings -->
      <div v-show="currentStep === 2" class="space-y-4">
        <div class="flex items-center justify-between gap-2">
          <Button
            type="button"
            variant="outline"
            size="sm"
            class="gap-1.5"
            @click="currentStep = 1"
          >
            <ArrowLeft class="h-3.5 w-3.5" />
            <span>{{ t('slicer.step2.backToPlate') }}</span>
          </Button>
          <span class="text-xs text-muted-foreground">
            {{ totalPlateInstances === 1 ? t('slicer.step2.objectsOnPlateOne') : t('slicer.step2.objectsOnPlateMany', { count: totalPlateInstances }) }}
          </span>
        </div>

        <SlicerFilamentSection
          :slot-assignments="slotAssignments"
          :ams-filaments="profiles.amsFilaments"
          :available-material-families="availableMaterialFamilies"
          :loading-profiles="loadingProfiles"
          :get-filtered-filaments-for-slot="getFilteredFilamentsForSlot"
          :format-filament-option-label="formatFilamentOptionLabel"
          :format-profile-meta-summary="formatProfileMetaSummary"
          @refresh="fetchProfiles"
          @add-slot="addExtraFilamentSlot"
          @remove-slot="removeFilamentSlot"
          @ams-change="onSlotAmsChange"
          @material-change="onSlotMaterialChange"
          @profile-change="onSlotProfileChange"
          @color-change="onSlotColorChange"
        />

        <SlicerSettingsSection
          v-model:selected-machine-id="selectedMachineId"
          v-model:bed-type="bedType"
          v-model:layer-height="layerHeight"
          v-model:infill-density="infillDensity"
          v-model:wall-loops="wallLoops"
          v-model:brim-type="brimType"
          v-model:brim-width="brimWidth"
          v-model:support-enabled="supportEnabled"
          v-model:support-type="supportType"
          v-model:support-filament-slot="supportFilamentSlot"
          :machines="profiles.machines"
          :compatible-processes="compatibleProcesses"
          :slot-assignments="slotAssignments"
          :selected-process-id="selectedProcessId"
          :slice-error="sliceError"
          :slicing="slicing"
          :can-slice="plateObjects.length > 0 && profiles.available && !slicing"
          :expert-mode="slicerMode === 'expert'"
          @process-preset-change="onProcessPresetChange"
          @run-slice="runSlice"
        />
      </div>

      <!-- STEP 3: 3D Layer Preview & Start Print -->
      <div v-show="currentStep === 3" class="space-y-4">
        <div class="flex items-center justify-between gap-2">
          <Button
            type="button"
            variant="outline"
            size="sm"
            class="gap-1.5"
            @click="currentStep = 2"
          >
            <ArrowLeft class="h-3.5 w-3.5" />
            <span>{{ t('slicer.step3.backToSettings') }}</span>
          </Button>
          <Button
            type="button"
            variant="ghost"
            size="sm"
            class="gap-1.5 text-xs"
            @click="currentStep = 1"
          >
            <Layers class="h-3.5 w-3.5" />
            <span>{{ t('slicer.step3.editPlate') }}</span>
          </Button>
        </div>

        <SlicerPreviewSection
          v-if="activeJob && activeJob.status === 'completed' && slicedGcode"
          v-model:target-storage="targetStorage"
          v-model:start-after-upload="startAfterUpload"
          v-model:use-ams="useAms"
          v-model:bed-leveling="bedLeveling"
          v-model:flow-calibration="flowCalibration"
          :active-job="activeJob"
          :sliced-gcode="slicedGcode"
          :formatted-slice-time="formattedSliceTime"
          :preview-tool-colors="previewToolColors"
          :preview-legend="previewLegend"
          :can-auto-start-print="canAutoStartPrint"
          :can-send-to-printer="canSendToPrinter"
          :has-ams="hasAms"
          :read-only="readOnly"
          :sending-to-printer="sendingToPrinter"
          :printer-feedback-error="printerFeedbackError"
          :printer-feedback-success="printerFeedbackSuccess"
          @send-to-printer="sendSlicedToPrinter"
        />
      </div>
    </CardContent>
  </Card>
</template>
