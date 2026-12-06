<script setup lang="ts">
import type { PreviewToolLegendItem } from '@/components/GcodePreview3d.vue'
import type { TabItem } from '@/components/ui/Tabs.vue'
import type { PrinterStorageState } from '@/composables/usePrinterWs'
import type { PrinterFile, StorageSource } from '@/lib/printerFiles'
import {
  AlertCircle,
  CheckCircle2,
  Download,
  FileBox,
  HardDrive,
  Layers,
  Play,
  Plus,
  RefreshCw,
  Scissors,
  Trash2,
  Upload,
  Usb,
  X,
} from '@lucide/vue'
import { computed, onBeforeUnmount, onMounted, ref, useId, watch } from 'vue'
import GcodePreview3d from '@/components/GcodePreview3d.vue'
import Badge from '@/components/ui/Badge.vue'
import Button from '@/components/ui/Button.vue'
import Card from '@/components/ui/Card.vue'
import Drawer from '@/components/ui/Drawer.vue'
import Slider from '@/components/ui/Slider.vue'
import Tabs from '@/components/ui/Tabs.vue'
import {
  BUSY_OR_UNKNOWN_STATES,
  formatFileSize,
} from '@/lib/printerFiles'

type BrimType = 'auto' | 'no_brim' | 'outer_only' | 'inner_only' | 'outer_and_inner'
type SupportType = 'normal(auto)' | 'tree(auto)'
type BedType = 'Textured PEI Plate' | 'High Temp Plate' | 'Engineering Plate' | 'Cool Plate' | 'Supertack Plate'

interface MachineProfile {
  id: string
  name: string
  nozzleDiameter: string
  printerModel: string
}

interface ProcessProfile {
  id: string
  name: string
  layerHeight: string
  compatiblePrinters: string[]
}

interface FilamentProfile {
  id: string
  name: string
  filamentType: string
  vendor: string
  colorHex: string | null
  nozzleTempMin: number | null
  nozzleTempMax: number | null
  bedTemp: number | null
  compatiblePrinters: string[]
}

interface MatchedAmsFilament {
  slotId: string
  slotCode: string
  globalSlotIndex: number
  label: string
  trayType: string
  traySubBrands: string
  colorHex: string
  cols: string[]
  remain?: number
  matchedProfileId: string | null
  matchedProfileName: string | null
}

interface ProfilesResponse {
  available: boolean
  source: 'bambu-studio' | 'fallback' | 'mock' | 'unavailable'
  machines: MachineProfile[]
  processes: ProcessProfile[]
  filaments: FilamentProfile[]
  amsFilaments: MatchedAmsFilament[]
}

interface ModelInspectionResult {
  format: '3mf' | 'stl' | 'obj' | 'step'
  plateCount: number
  isMultiMaterial: boolean
  filamentSlots: Array<{
    slotIndex: number
    label: string
    filamentType?: string
    colorHex?: string
  }>
  objects: string[]
}

interface SliceJobView {
  id: string
  filename: string
  outputFilename: string
  status: 'queued' | 'slicing' | 'completed' | 'failed'
  plateNumber: number
  summary: {
    plateNumber: number
    estimatedSeconds: number | null
    layerCount: number | null
    filamentUsedGrams: number | null
    filamentUsedMeters: number | null
    filaments: Array<{
      slotIndex: number
      filamentType?: string
      colorHex?: string
      usedMeters?: number
      usedGrams?: number
    }>
  } | null
  error: string | null
  hasThumbnail: boolean
  outputSizeBytes: number | null
}

interface SlotAssignment {
  slotIndex: number
  label: string
  amsSlotId: string
  globalSlotIndex: number
  materialFamily: string
  profileId: string
  colorHex: string
}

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

const brimOptions: ReadonlyArray<{ value: BrimType, label: string }> = [
  { value: 'auto', label: 'Auto' },
  { value: 'no_brim', label: 'None' },
  { value: 'outer_only', label: 'Outer' },
  { value: 'inner_only', label: 'Inner' },
  { value: 'outer_and_inner', label: 'Both' },
]

const bedTypeOptions: ReadonlyArray<{ value: BedType, label: string }> = [
  { value: 'Textured PEI Plate', label: 'Textured PEI Plate' },
  { value: 'High Temp Plate', label: 'High Temp / Smooth PEI' },
  { value: 'Engineering Plate', label: 'Engineering Plate' },
  { value: 'Supertack Plate', label: 'Cool Plate SuperTack' },
  { value: 'Cool Plate', label: 'Cool Plate' },
]

const layerHeightPresets = [0.08, 0.12, 0.16, 0.2, 0.24, 0.28]

const baseId = useId()
const fileInputId = `${baseId}-model-file`

const drawerOpen = ref(false)
const activeDrawerTab = ref<'configure' | 'preview'>('configure')
const loadingProfiles = ref(false)
const profiles = ref<ProfilesResponse>({
  available: false,
  source: 'unavailable',
  machines: [],
  processes: [],
  filaments: [],
  amsFilaments: [],
})

const selectedFile = ref<File | null>(null)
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
  const list = current && !matching.some(f => f.id === current.id)
    ? [current, ...matching]
    : matching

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
    parts.push(`Nozzle ${fil.nozzleTempMin}–${fil.nozzleTempMax}°C`)
  if (fil.bedTemp !== null && fil.bedTemp > 0)
    parts.push(`Bed ${fil.bedTemp}°C`)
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
        : `Slot ${slot.slotIndex + 1} (${profileName})`,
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

const drawerTabs = computed<TabItem[]>(() => [
  { value: 'configure', label: 'Configure & Slice' },
  { value: 'preview', label: '3D Preview & Print', disabled: !hasCompletedSlice.value },
])

function handleDrawerTabChange(value: string): void {
  if (value === 'configure' || (value === 'preview' && hasCompletedSlice.value))
    activeDrawerTab.value = value
}

const slicerBadgeText = computed(() => {
  if (!profiles.value.available)
    return 'Unavailable'
  if (profiles.value.source === 'mock')
    return 'Mock Slicer'
  if (profiles.value.source === 'bambu-studio')
    return 'Bambu Studio'
  return 'Slicer Ready'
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
        { slotIndex: 0, label: 'Slot 1' },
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

async function handleModelPicked(file: File | null | undefined): Promise<void> {
  sliceError.value = null
  printerFeedbackError.value = null
  printerFeedbackSuccess.value = null
  if (!file)
    return

  if (!VALID_MODEL_EXT.test(file.name)) {
    sliceError.value = 'Select a .stl, .3mf, .obj, or .step/.stp model file.'
    return
  }

  if (file.size <= 0) {
    sliceError.value = 'The selected model file is empty.'
    return
  }

  selectedFile.value = file
  activeJob.value = null
  slicedGcode.value = null
  activeDrawerTab.value = 'configure'
  inspectingModel.value = true

  try {
    const res = await fetch(`/api/slicer/inspect?filename=${encodeURIComponent(file.name)}`, {
      method: 'POST',
      headers: { 'content-type': 'application/octet-stream' },
      body: file,
    })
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
    inspectionResult.value = null
    syncSlotsFromInspection(null)
  }
  finally {
    inspectingModel.value = false
  }
}

function onFileChange(event: Event): void {
  const input = event.target as HTMLInputElement | null
  void handleModelPicked(input?.files?.[0])
}

function onDrop(event: DragEvent): void {
  isDragging.value = false
  if (slicing.value)
    return
  void handleModelPicked(event.dataTransfer?.files?.[0])
}

function clearModel(): void {
  selectedFile.value = null
  inspectionResult.value = null
  activeJob.value = null
  slicedGcode.value = null
  activeDrawerTab.value = 'configure'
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
  slotAssignments.value = slotAssignments.value
    .filter(item => item.slotIndex !== slotIndex)
    .map((item, idx) => ({
      ...item,
      slotIndex: idx,
      label: `Slot ${idx + 1}`,
    }))
  if (supportFilamentSlot.value > slotAssignments.value.length)
    supportFilamentSlot.value = 0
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
  if (!selectedFile.value || slicing.value)
    return
  if (slotAssignments.value.length === 0 || slotAssignments.value.some(s => !s.profileId)) {
    sliceError.value = 'Select a Bambu Studio filament profile for every slot before slicing.'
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
    const sliceConfig = {
      filename: selectedFile.value.name,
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
    }

    const res = await fetch('/api/slicer/jobs', {
      method: 'POST',
      headers: {
        'content-type': 'application/octet-stream',
        'x-slice-config': JSON.stringify(sliceConfig),
      },
      body: selectedFile.value,
      signal: controller.signal,
    })

    if (!res.ok) {
      const payload = await res.json().catch(() => null) as { error?: string } | null
      throw new Error(payload?.error || `Slice request failed (${res.status})`)
    }

    let job = await res.json() as SliceJobView
    activeJob.value = job

    while (job.status === 'queued' || job.status === 'slicing') {
      await new Promise(resolve => setTimeout(resolve, 600))
      if (controller.signal.aborted)
        return
      const pollRes = await fetch(`/api/slicer/jobs/${encodeURIComponent(job.id)}`, {
        signal: controller.signal,
        cache: 'no-store',
      })
      if (!pollRes.ok)
        throw new Error(`Failed to poll slice job (${pollRes.status})`)
      job = await pollRes.json() as SliceJobView
      activeJob.value = job
    }

    if (job.status === 'failed')
      throw new Error(job.error || 'Slicing failed')

    const gcodeRes = await fetch(`/api/slicer/jobs/${encodeURIComponent(job.id)}/gcode`, {
      signal: controller.signal,
      cache: 'no-store',
    })
    if (!gcodeRes.ok)
      throw new Error('Failed to load sliced G-code for 3D preview')

    slicedGcode.value = await gcodeRes.text()
    activeDrawerTab.value = 'preview'
  }
  catch (err) {
    if (controller.signal.aborted)
      return
    sliceError.value = err instanceof Error
      ? err.message
      : 'Slicing failed'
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
      throw new Error(payload?.error || `Upload failed (${res.status})`)
    }

    const payload = await res.json() as { file: PrinterFile, startedPrint: boolean }
    printerFeedbackSuccess.value = payload.startedPrint
      ? `Uploaded & started print: ${payload.file.name}`
      : `Uploaded to ${targetStorage.value === 'internal'
        ? 'Internal Storage'
        : 'USB Stick'}: ${payload.file.name}`
    emit('uploaded', payload)
  }
  catch (err) {
    printerFeedbackError.value = err instanceof Error
      ? err.message
      : 'Failed to send sliced file to printer'
  }
  finally {
    sendingToPrinter.value = false
  }
}

function openDrawer(): void {
  drawerOpen.value = true
  targetStorage.value = resolveDefaultStorage()
  useAms.value = props.hasAms
  void fetchProfiles()
}

watch(
  () => props.hasAms,
  (nextHasAms) => {
    if (!drawerOpen.value)
      useAms.value = nextHasAms
  },
)

onMounted(() => {
  void fetchProfiles()
})

onBeforeUnmount(() => {
  pollAbortController?.abort()
})
</script>

<template>
  <Card class="flex items-center justify-between gap-3">
    <div class="min-w-0">
      <div class="flex items-center gap-2">
        <h2 class="flex items-center gap-1.5 text-sm font-semibold text-zinc-200">
          <Scissors class="h-4 w-4 text-emerald-400" />
          <span>Slicer &amp; 3D Preview</span>
        </h2>
        <Badge
          v-if="profiles.available"
          variant="outline"
          class="border-emerald-500/30 bg-emerald-500/10 px-2 py-0.5 text-[10px] text-emerald-300"
        >
          {{ slicerBadgeText }}
        </Badge>
      </div>
      <p class="mt-0.5 text-[11px] text-zinc-500">
        Slice STL/3MF models with Bambu Studio, AMS 2 Pro filaments &amp; 3D layer preview
      </p>
    </div>

    <Button
      size="sm"
      variant="default"
      class="shrink-0 gap-1.5"
      @click="openDrawer"
    >
      <Scissors class="h-3.5 w-3.5" />
      <span>Slice Model</span>
    </Button>
  </Card>

  <Drawer
    v-model:open="drawerOpen"
    title="Bambu Studio Slicer"
    description="Configure print settings, map AMS 2 Pro filaments, and inspect the 3D G-code layers."
    class="max-h-[92dvh]"
  >
    <div class="space-y-4">
      <Tabs
        :model-value="activeDrawerTab"
        :tabs="drawerTabs"
        aria-label="Slicer workflow tabs"
        @update:model-value="handleDrawerTabChange"
      />

      <!-- Slicer unavailable banner -->
      <div
        v-if="!loadingProfiles && !profiles.available"
        role="alert"
        class="flex items-start gap-2 rounded-lg border border-amber-500/30 bg-amber-500/10 px-3 py-2.5 text-xs text-amber-200"
      >
        <AlertCircle class="mt-0.5 h-4 w-4 shrink-0 text-amber-400" />
        <div>
          <p class="font-medium">
            Slicer container is not reachable
          </p>
          <p class="mt-0.5 text-[11px] text-amber-200/80">
            Configure <code class="font-mono">SLICER_URL</code> (or run the <code class="font-mono">bambu-slicer</code> Docker service, or use <code class="font-mono">BAMBU_MOCK=true</code>).
          </p>
        </div>
      </div>

      <div
        v-show="activeDrawerTab === 'configure'"
        class="space-y-4"
      >
        <!-- 1. Model Picker -->
        <section class="space-y-2">
          <div class="flex items-center justify-between gap-2">
            <h3 class="text-xs font-semibold uppercase tracking-wider text-zinc-400">
              1. 3D Model (.stl / .3mf / .obj / .step)
            </h3>
            <button
              v-if="selectedFile && !slicing"
              type="button"
              class="text-xs text-zinc-400 transition hover:text-zinc-200"
              @click="clearModel"
            >
              Clear
            </button>
          </div>

          <input
            :id="fileInputId"
            ref="fileInputRef"
            type="file"
            accept=".stl,.3mf,.obj,.step,.stp"
            class="sr-only"
            @change="onFileChange"
          >

          <div
            v-if="!selectedFile"
            class="rounded-xl border border-dashed p-5 text-center transition"
            :class="isDragging
              ? 'border-emerald-500 bg-emerald-500/10'
              : 'border-zinc-700 bg-zinc-900/50 hover:border-zinc-600'"
            @dragover.prevent="isDragging = true"
            @dragleave.prevent="isDragging = false"
            @drop.prevent="onDrop"
          >
            <FileBox class="mx-auto h-7 w-7 text-zinc-400" />
            <p class="mt-2 text-sm font-medium text-zinc-200">
              Drop an STL or 3MF file here
            </p>
            <p class="mt-0.5 text-xs text-zinc-500">
              Supports single-part STLs and multi-material 3MF projects
            </p>
            <Button
              size="sm"
              variant="secondary"
              class="mt-3 gap-1.5"
              @click="fileInputRef?.click()"
            >
              <Upload class="h-3.5 w-3.5" />
              <span>Choose Model</span>
            </Button>
          </div>

          <div
            v-else
            class="flex items-center justify-between gap-3 rounded-xl border border-zinc-800 bg-zinc-900/70 px-3 py-2.5"
          >
            <div class="flex min-w-0 items-center gap-2.5">
              <FileBox class="h-5 w-5 shrink-0 text-emerald-400" />
              <div class="min-w-0">
                <p class="truncate text-xs font-semibold text-zinc-100">
                  {{ selectedFile.name }}
                </p>
                <p class="text-[11px] text-zinc-400">
                  {{ formatFileSize(selectedFile.size) }}
                  <template v-if="inspectingModel">
                    · Inspecting model...
                  </template>
                  <template v-else-if="inspectionResult">
                    · {{ inspectionResult.format.toUpperCase() }} · {{ inspectionResult.filamentSlots.length }} material slot{{ inspectionResult.filamentSlots.length === 1 ? '' : 's' }}
                  </template>
                </p>
              </div>
            </div>

            <button
              type="button"
              aria-label="Remove selected model"
              :disabled="slicing"
              class="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg border border-zinc-800 bg-zinc-950 text-zinc-400 transition hover:text-white disabled:opacity-50"
              @click="clearModel"
            >
              <X class="h-4 w-4" />
            </button>
          </div>
        </section>

        <!-- 2. AMS 2 Pro & Filament Mapping -->
        <section class="space-y-2.5">
          <div class="flex items-center justify-between gap-2">
            <div>
              <h3 class="text-xs font-semibold uppercase tracking-wider text-zinc-400">
                2. Filaments (AMS 2 Pro &amp; Bambu Studio Profiles)
              </h3>
              <p class="text-[11px] text-zinc-500">
                Matched automatically from loaded AMS 2 Pro spools — override or add slots for multi-material prints.
              </p>
            </div>
            <div class="flex shrink-0 items-center gap-1.5">
              <Button
                size="sm"
                variant="ghost"
                class="h-7 px-2 text-xs"
                :disabled="loadingProfiles"
                title="Refresh AMS filaments & profiles"
                @click="fetchProfiles"
              >
                <RefreshCw class="h-3.5 w-3.5" :class="{ 'animate-spin': loadingProfiles }" />
              </Button>
              <Button
                size="sm"
                variant="secondary"
                class="h-7 gap-1 px-2 text-xs"
                :disabled="slotAssignments.length >= 8"
                @click="addExtraFilamentSlot"
              >
                <Plus class="h-3.5 w-3.5" />
                <span>Add Slot</span>
              </Button>
            </div>
          </div>

          <div class="space-y-2">
            <div
              v-for="slot in slotAssignments"
              :key="slot.slotIndex"
              class="rounded-xl border border-zinc-800 bg-zinc-900/50 p-3 space-y-2"
            >
              <div class="flex items-center justify-between gap-2">
                <div class="flex items-center gap-2">
                  <label
                    class="relative flex h-5 w-5 cursor-pointer items-center justify-center overflow-hidden rounded-full border border-white/25"
                    :style="{ backgroundColor: slot.colorHex }"
                    title="Pick filament preview color"
                  >
                    <input
                      v-model="slot.colorHex"
                      type="color"
                      :aria-label="`Color for ${slot.label}`"
                      class="absolute inset-0 h-full w-full cursor-pointer opacity-0"
                    >
                  </label>
                  <span class="text-xs font-semibold text-zinc-100">
                    {{ slot.label }}
                  </span>
                  <span class="font-mono text-[10px] text-zinc-400">
                    {{ slot.colorHex }}
                  </span>
                </div>

                <button
                  v-if="slotAssignments.length > 1"
                  type="button"
                  aria-label="Remove filament slot"
                  class="text-zinc-500 transition hover:text-rose-400"
                  @click="removeFilamentSlot(slot.slotIndex)"
                >
                  <Trash2 class="h-3.5 w-3.5" />
                </button>
              </div>

              <div class="grid grid-cols-1 gap-2 sm:grid-cols-12">
                <label class="space-y-1 text-[11px] text-zinc-400 sm:col-span-5">
                  <span>AMS 2 Pro Spool</span>
                  <select
                    :value="slot.amsSlotId"
                    class="w-full rounded-lg border border-zinc-800 bg-zinc-950 px-2.5 py-2 text-xs text-zinc-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-500"
                    @change="onSlotAmsChange(slot, ($event.target as HTMLSelectElement).value)"
                  >
                    <option
                      v-for="amsItem in profiles.amsFilaments"
                      :key="amsItem.slotId"
                      :value="amsItem.slotId"
                    >
                      {{ amsItem.label }}{{ amsItem.remain !== undefined ? ` (${amsItem.remain}%)` : '' }}
                    </option>
                    <option value="custom">Custom / Manual Filament</option>
                  </select>
                </label>

                <label class="space-y-1 text-[11px] text-zinc-400 sm:col-span-2">
                  <span>Material</span>
                  <select
                    :value="slot.materialFamily"
                    class="w-full rounded-lg border border-zinc-800 bg-zinc-950 px-2.5 py-2 text-xs text-zinc-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-500"
                    @change="onSlotMaterialChange(slot, ($event.target as HTMLSelectElement).value)"
                  >
                    <option
                      v-for="family in availableMaterialFamilies"
                      :key="family"
                      :value="family"
                    >
                      {{ family }}
                    </option>
                  </select>
                </label>

                <label class="space-y-1 text-[11px] text-zinc-400 sm:col-span-5">
                  <span>Bambu Studio Profile</span>
                  <select
                    :value="slot.profileId"
                    class="w-full rounded-lg border border-zinc-800 bg-zinc-950 px-2.5 py-2 text-xs text-zinc-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-500"
                    @change="onSlotProfileChange(slot, ($event.target as HTMLSelectElement).value)"
                  >
                    <optgroup
                      v-if="getFilteredFilamentsForSlot(slot).bambu.length > 0"
                      label="Bambu Lab"
                    >
                      <option
                        v-for="fil in getFilteredFilamentsForSlot(slot).bambu"
                        :key="fil.id"
                        :value="fil.id"
                      >
                        {{ formatFilamentOptionLabel(fil) }}
                      </option>
                    </optgroup>
                    <optgroup
                      v-if="getFilteredFilamentsForSlot(slot).other.length > 0"
                      label="Generic / Third-Party"
                    >
                      <option
                        v-for="fil in getFilteredFilamentsForSlot(slot).other"
                        :key="fil.id"
                        :value="fil.id"
                      >
                        {{ formatFilamentOptionLabel(fil) }}
                      </option>
                    </optgroup>
                  </select>
                </label>
              </div>

              <p
                v-if="formatProfileMetaSummary(slot.profileId)"
                class="text-[11px] text-zinc-500"
              >
                {{ formatProfileMetaSummary(slot.profileId) }}
              </p>
            </div>
          </div>
        </section>

        <!-- 3. Slice Configuration -->
        <section class="space-y-3 rounded-xl border border-zinc-800 bg-zinc-900/40 p-3.5">
          <h3 class="text-xs font-semibold uppercase tracking-wider text-zinc-400">
            3. Slice Settings
          </h3>

          <div class="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
            <label class="space-y-1 text-[11px] text-zinc-400">
              <span>Printer / Nozzle</span>
              <select
                v-model="selectedMachineId"
                class="w-full rounded-lg border border-zinc-800 bg-zinc-950 px-2.5 py-2 text-xs text-zinc-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-500"
              >
                <option
                  v-for="machine in profiles.machines"
                  :key="machine.id"
                  :value="machine.id"
                >
                  {{ machine.name }}
                </option>
              </select>
            </label>

            <label class="space-y-1 text-[11px] text-zinc-400">
              <span>Base Process Preset</span>
              <select
                :value="selectedProcessId"
                class="w-full rounded-lg border border-zinc-800 bg-zinc-950 px-2.5 py-2 text-xs text-zinc-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-500"
                @change="onProcessPresetChange(($event.target as HTMLSelectElement).value)"
              >
                <option
                  v-for="proc in compatibleProcesses"
                  :key="proc.id"
                  :value="proc.id"
                >
                  {{ proc.name }}
                </option>
              </select>
            </label>
          </div>

          <label class="block space-y-1 text-[11px] text-zinc-400">
            <span>Build Plate</span>
            <select
              v-model="bedType"
              class="w-full rounded-lg border border-zinc-800 bg-zinc-950 px-2.5 py-2 text-xs text-zinc-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-500"
            >
              <option
                v-for="plate in bedTypeOptions"
                :key="plate.value"
                :value="plate.value"
              >
                {{ plate.label }}
              </option>
            </select>
          </label>

          <!-- Layer Height -->
          <div class="space-y-1.5">
            <div class="flex items-center justify-between text-xs">
              <span class="font-medium text-zinc-300">Layer Height</span>
              <span class="font-semibold tabular-nums text-zinc-100">{{ layerHeight.toFixed(2) }} mm</span>
            </div>
            <div class="grid grid-cols-3 gap-1.5 sm:grid-cols-6">
              <button
                v-for="preset in layerHeightPresets"
                :key="preset"
                type="button"
                class="rounded-lg border px-2 py-1.5 text-xs font-medium tabular-nums transition"
                :class="Math.abs(layerHeight - preset) < 0.005
                  ? 'border-emerald-500/50 bg-emerald-500/15 text-emerald-300'
                  : 'border-zinc-800 bg-zinc-950/70 text-zinc-400 hover:text-zinc-200'"
                @click="layerHeight = preset"
              >
                {{ preset.toFixed(2) }}
              </button>
            </div>
          </div>

          <!-- Infill & Wall Loops -->
          <div class="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div class="rounded-lg border border-zinc-800/80 bg-zinc-950/50 p-2.5">
              <Slider
                v-model="infillDensity"
                :min="0"
                :max="100"
                :step="5"
                label="Infill Density"
                unit="%"
              />
            </div>

            <div class="flex flex-col justify-between rounded-lg border border-zinc-800/80 bg-zinc-950/50 p-2.5">
              <div class="flex items-center justify-between text-xs">
                <span class="font-medium text-zinc-300">Wall Loops</span>
                <span class="font-semibold tabular-nums text-zinc-100">{{ wallLoops }}</span>
              </div>
              <div class="mt-2 flex items-center gap-1.5">
                <Button
                  size="sm"
                  variant="secondary"
                  class="h-8 flex-1"
                  :disabled="wallLoops <= 1"
                  @click="wallLoops = Math.max(1, wallLoops - 1)"
                >
                  -
                </Button>
                <Button
                  size="sm"
                  variant="secondary"
                  class="h-8 flex-1"
                  :disabled="wallLoops >= 12"
                  @click="wallLoops = Math.min(12, wallLoops + 1)"
                >
                  +
                </Button>
              </div>
            </div>
          </div>

          <!-- Brim -->
          <div class="space-y-2 rounded-lg border border-zinc-800/80 bg-zinc-950/50 p-2.5">
            <div class="flex items-center justify-between text-xs">
              <span class="font-medium text-zinc-300">Brim</span>
              <span class="text-[11px] text-zinc-400">
                {{ brimType === 'no_brim' ? 'Disabled' : `${brimType.replace(/_/g, ' ')} · ${brimWidth} mm` }}
              </span>
            </div>
            <div class="grid grid-cols-5 gap-1">
              <button
                v-for="option in brimOptions"
                :key="option.value"
                type="button"
                class="rounded-md border px-1.5 py-1.5 text-[11px] font-medium transition"
                :class="brimType === option.value
                  ? 'border-emerald-500/50 bg-emerald-500/15 text-emerald-300'
                  : 'border-zinc-800 bg-zinc-900/70 text-zinc-400 hover:text-zinc-200'"
                @click="brimType = option.value"
              >
                {{ option.label }}
              </button>
            </div>
            <Slider
              v-if="brimType !== 'no_brim'"
              v-model="brimWidth"
              :min="1"
              :max="20"
              :step="1"
              label="Brim Width"
              unit=" mm"
            />
          </div>

          <!-- Support -->
          <div class="space-y-2.5 rounded-lg border border-zinc-800/80 bg-zinc-950/50 p-2.5">
            <label class="flex cursor-pointer items-center justify-between gap-2">
              <div>
                <span class="text-xs font-medium text-zinc-200">Generate Supports</span>
                <p class="text-[11px] text-zinc-500">Add breakaway or tree scaffolding under overhangs</p>
              </div>
              <input
                v-model="supportEnabled"
                type="checkbox"
                class="h-4 w-4 rounded border-zinc-700 bg-zinc-900 accent-emerald-500"
              >
            </label>

            <div
              v-if="supportEnabled"
              class="grid grid-cols-1 gap-2 pt-1 sm:grid-cols-2"
            >
              <label class="space-y-1 text-[11px] text-zinc-400">
                <span>Support Style</span>
                <select
                  v-model="supportType"
                  class="w-full rounded-lg border border-zinc-800 bg-zinc-900 px-2.5 py-1.5 text-xs text-zinc-100"
                >
                  <option value="normal(auto)">Normal (Auto)</option>
                  <option value="tree(auto)">Tree (Auto)</option>
                </select>
              </label>

              <label class="space-y-1 text-[11px] text-zinc-400">
                <span>Support Filament</span>
                <select
                  v-model.number="supportFilamentSlot"
                  class="w-full rounded-lg border border-zinc-800 bg-zinc-900 px-2.5 py-1.5 text-xs text-zinc-100"
                >
                  <option :value="0">Same as Object</option>
                  <option
                    v-for="slot in slotAssignments"
                    :key="slot.slotIndex"
                    :value="slot.slotIndex + 1"
                  >
                    {{ slot.label }}
                  </option>
                </select>
              </label>
            </div>
          </div>

          <div
            v-if="sliceError"
            role="alert"
            class="flex items-start gap-2 rounded-lg border border-rose-500/30 bg-rose-500/10 px-3 py-2 text-xs text-rose-300"
          >
            <AlertCircle class="mt-0.5 h-4 w-4 shrink-0 text-rose-400" />
            <span>{{ sliceError }}</span>
          </div>

          <Button
            size="default"
            variant="default"
            class="w-full gap-2"
            :disabled="!selectedFile || !profiles.available || slicing"
            @click="runSlice"
          >
            <Layers class="h-4 w-4" :class="{ 'animate-pulse': slicing }" />
            <span>{{ slicing ? 'Slicing in Bambu Studio...' : 'Slice & Preview 3D' }}</span>
          </Button>
        </section>
      </div>

      <!-- 4. 3D Interactive G-Code Preview & Send to Printer -->
      <section
        v-if="activeDrawerTab === 'preview' && activeJob && activeJob.status === 'completed' && slicedGcode"
        class="space-y-3"
      >
        <div class="flex flex-wrap items-center justify-between gap-2">
          <h3 class="text-xs font-semibold uppercase tracking-wider text-zinc-300">
            4. 3D Slice Preview
          </h3>
          <a
            :href="`/api/slicer/jobs/${encodeURIComponent(activeJob.id)}/file`"
            :download="activeJob.outputFilename"
            class="inline-flex items-center gap-1.5 rounded-lg border border-zinc-800 bg-zinc-900 px-2.5 py-1 text-xs font-medium text-zinc-200 transition hover:bg-zinc-800"
          >
            <Download class="h-3.5 w-3.5" />
            <span>Download .gcode.3mf</span>
          </a>
        </div>

        <!-- Summary metrics -->
        <div class="grid grid-cols-3 gap-2 text-center">
          <div class="rounded-lg border border-zinc-800 bg-zinc-900/60 p-2">
            <p class="text-[11px] text-zinc-400">
              Est. Time
            </p>
            <p class="mt-0.5 text-sm font-semibold tabular-nums text-zinc-100">
              {{ formattedSliceTime }}
            </p>
          </div>
          <div class="rounded-lg border border-zinc-800 bg-zinc-900/60 p-2">
            <p class="text-[11px] text-zinc-400">
              Layers
            </p>
            <p class="mt-0.5 text-sm font-semibold tabular-nums text-zinc-100">
              {{ activeJob.summary?.layerCount ?? '--' }}
            </p>
          </div>
          <div class="rounded-lg border border-zinc-800 bg-zinc-900/60 p-2">
            <p class="text-[11px] text-zinc-400">
              Filament
            </p>
            <p class="mt-0.5 text-sm font-semibold tabular-nums text-zinc-100">
              {{ activeJob.summary?.filamentUsedGrams !== null && activeJob.summary?.filamentUsedGrams !== undefined
                ? `${activeJob.summary.filamentUsedGrams.toFixed(1)} g`
                : '--' }}
            </p>
          </div>
        </div>

        <GcodePreview3d
          :gcode="slicedGcode"
          :tool-colors="previewToolColors"
          :legend="previewLegend"
        />

        <!-- Send to Printer -->
        <div class="space-y-3 rounded-xl border border-zinc-800 bg-zinc-900/50 p-3.5">
          <div class="flex items-center justify-between gap-2">
            <h4 class="text-xs font-semibold text-zinc-200">
              Send Sliced Print to Printer
            </h4>
            <span class="text-[11px] text-zinc-400">
              {{ activeJob.outputFilename }}
            </span>
          </div>

          <div class="grid grid-cols-2 gap-2">
            <button
              type="button"
              class="flex items-center justify-center gap-1.5 rounded-lg border px-3 py-2 text-xs font-medium transition"
              :class="targetStorage === 'internal'
                ? 'border-sky-500/50 bg-sky-500/15 text-sky-200'
                : 'border-zinc-800 bg-zinc-950/70 text-zinc-400 hover:text-zinc-200'"
              @click="targetStorage = 'internal'"
            >
              <HardDrive class="h-3.5 w-3.5" />
              <span>Internal</span>
            </button>
            <button
              type="button"
              class="flex items-center justify-center gap-1.5 rounded-lg border px-3 py-2 text-xs font-medium transition"
              :class="targetStorage === 'usb'
                ? 'border-emerald-500/50 bg-emerald-500/15 text-emerald-200'
                : 'border-zinc-800 bg-zinc-950/70 text-zinc-400 hover:text-zinc-200'"
              @click="targetStorage = 'usb'"
            >
              <Usb class="h-3.5 w-3.5" />
              <span>USB Stick</span>
            </button>
          </div>

          <div class="grid grid-cols-2 gap-2 text-xs text-zinc-300">
            <label class="flex items-center gap-2">
              <input v-model="startAfterUpload" type="checkbox" :disabled="!canAutoStartPrint" class="accent-emerald-500">
              <span>Start Print Immediately</span>
            </label>
            <label class="flex items-center gap-2">
              <input v-model="useAms" type="checkbox" class="accent-emerald-500">
              <span>Use AMS Mapping</span>
            </label>
            <label class="flex items-center gap-2">
              <input v-model="bedLeveling" type="checkbox" class="accent-emerald-500">
              <span>Bed Leveling</span>
            </label>
            <label class="flex items-center gap-2">
              <input v-model="flowCalibration" type="checkbox" class="accent-emerald-500">
              <span>Flow Calibration</span>
            </label>
          </div>

          <div
            v-if="printerFeedbackError"
            role="alert"
            class="flex items-start gap-2 rounded-lg border border-rose-500/30 bg-rose-500/10 px-3 py-2 text-xs text-rose-300"
          >
            <AlertCircle class="mt-0.5 h-4 w-4 shrink-0 text-rose-400" />
            <span>{{ printerFeedbackError }}</span>
          </div>

          <div
            v-if="printerFeedbackSuccess"
            role="status"
            class="flex items-start gap-2 rounded-lg border border-emerald-500/30 bg-emerald-500/10 px-3 py-2 text-xs text-emerald-300"
          >
            <CheckCircle2 class="mt-0.5 h-4 w-4 shrink-0 text-emerald-400" />
            <span>{{ printerFeedbackSuccess }}</span>
          </div>

          <Button
            size="default"
            variant="default"
            class="w-full gap-2"
            :disabled="!canSendToPrinter || sendingToPrinter"
            @click="sendSlicedToPrinter"
          >
            <Play v-if="startAfterUpload && canAutoStartPrint" class="h-4 w-4" />
            <Upload v-else class="h-4 w-4" />
            <span>
              {{ !canSendToPrinter
                ? (readOnly ? 'Disabled in Read-Only Mode' : 'Printer Offline')
                : sendingToPrinter
                  ? 'Sending to Printer...'
                  : (startAfterUpload && canAutoStartPrint ? 'Upload & Print Now' : 'Upload to Printer Storage') }}
            </span>
          </Button>
        </div>
      </section>
    </div>
  </Drawer>
</template>
