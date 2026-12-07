export type BrimType = 'auto' | 'no_brim' | 'outer_only' | 'inner_only' | 'outer_and_inner'
export type SupportType = 'normal(auto)' | 'tree(auto)'
export type BedType = 'Textured PEI Plate' | 'High Temp Plate' | 'Engineering Plate' | 'Cool Plate' | 'Supertack Plate'

export interface MachineProfile {
  id: string
  name: string
  nozzleDiameter: string
  printerModel: string
}

export interface ProcessProfile {
  id: string
  name: string
  layerHeight: string
  compatiblePrinters: string[]
}

export interface FilamentProfile {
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

export interface MatchedAmsFilament {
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

export interface ProfilesResponse {
  available: boolean
  source: 'bambu-studio' | 'fallback' | 'mock' | 'unavailable'
  machines: MachineProfile[]
  processes: ProcessProfile[]
  filaments: FilamentProfile[]
  amsFilaments: MatchedAmsFilament[]
}

export interface ModelInspectionResult {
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

export interface SliceJobView {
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

export interface PlateObject {
  id: string
  file: File
  name: string
  copies: number
  rotationX: number
  rotationY: number
  rotationZ: number
}

export interface SlotAssignment {
  slotIndex: number
  label: string
  amsSlotId: string
  globalSlotIndex: number
  materialFamily: string
  profileId: string
  colorHex: string
}

export const BRIM_OPTIONS: ReadonlyArray<{ value: BrimType, label: string, labelKey: string }> = [
  { value: 'auto', label: 'Auto', labelKey: 'slicer.brimOptions.auto' },
  { value: 'no_brim', label: 'None', labelKey: 'slicer.brimOptions.no_brim' },
  { value: 'outer_only', label: 'Outer', labelKey: 'slicer.brimOptions.outer_only' },
  { value: 'inner_only', label: 'Inner', labelKey: 'slicer.brimOptions.inner_only' },
  { value: 'outer_and_inner', label: 'Both', labelKey: 'slicer.brimOptions.outer_and_inner' },
]

export const BED_TYPE_OPTIONS: ReadonlyArray<{ value: BedType, label: string, labelKey: string }> = [
  { value: 'Textured PEI Plate', label: 'Textured PEI Plate', labelKey: 'slicer.bedTypes.texturedPei' },
  { value: 'High Temp Plate', label: 'High Temp / Smooth PEI', labelKey: 'slicer.bedTypes.highTemp' },
  { value: 'Engineering Plate', label: 'Engineering Plate', labelKey: 'slicer.bedTypes.engineering' },
  { value: 'Supertack Plate', label: 'Cool Plate SuperTack', labelKey: 'slicer.bedTypes.supertack' },
  { value: 'Cool Plate', label: 'Cool Plate', labelKey: 'slicer.bedTypes.cool' },
]

export const LAYER_HEIGHT_PRESETS = [0.08, 0.12, 0.16, 0.2, 0.24, 0.28] as const
