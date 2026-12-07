import type { AmsTrayState, PrinterState } from './mqtt.js'
import { Buffer } from 'node:buffer'
import { randomUUID } from 'node:crypto'
import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate'

export type BrimType = 'auto' | 'no_brim' | 'outer_only' | 'inner_only' | 'outer_and_inner'
export type SupportType = 'normal(auto)' | 'tree(auto)'
export type BedType = 'Textured PEI Plate' | 'High Temp Plate' | 'Engineering Plate' | 'Cool Plate' | 'Supertack Plate'

export interface MachineProfileSummary {
  id: string
  name: string
  nozzleDiameter: string
  printerModel: string
}

export interface ProcessProfileSummary {
  id: string
  name: string
  layerHeight: string
  compatiblePrinters: string[]
}

export interface FilamentProfileSummary {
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
  nozzleTempMin?: number
  nozzleTempMax?: number
  matchedProfileId: string | null
  matchedProfileName: string | null
}

export interface SlicerProfilesPayload {
  available: boolean
  source: 'bambu-studio' | 'fallback' | 'mock' | 'unavailable'
  machines: MachineProfileSummary[]
  processes: ProcessProfileSummary[]
  filaments: FilamentProfileSummary[]
  amsFilaments: MatchedAmsFilament[]
}

export interface InspectedFilamentSlot {
  slotIndex: number
  label: string
  filamentType?: string
  colorHex?: string
}

export interface ModelInspectionResult {
  format: '3mf' | 'stl' | 'obj' | 'step'
  plateCount: number
  isMultiMaterial: boolean
  filamentSlots: InspectedFilamentSlot[]
  objects: string[]
}

export interface SliceOverrides {
  bedType?: BedType
  brimType?: BrimType
  brimWidth?: number
  layerHeight?: number
  infillDensity?: number
  wallLoops?: number
  supportEnabled?: boolean
  supportType?: SupportType
  supportFilamentSlot?: number
  supportInterfaceFilamentSlot?: number
}

export interface SliceFilamentInput {
  profileId: string
  colorHex?: string
  amsSlotIndex?: number
}

export interface PlateObjectInput {
  fileIndex: number
  copies: number
  rotationX: number
  rotationY: number
  rotationZ: number
}

export interface SliceFileInput {
  filename: string
  buffer: Uint8Array
}

export interface SliceJobRequest {
  filename: string
  machineId?: string
  processId?: string
  nozzleDiameter?: string
  plateNumber?: number
  filaments: SliceFilamentInput[]
  overrides: SliceOverrides
  plateObjects?: PlateObjectInput[]
}

export interface SlicedFilamentUsage {
  slotIndex: number
  filamentType?: string
  colorHex?: string
  usedMeters?: number
  usedGrams?: number
}

export interface SliceMetadataSummary {
  plateNumber: number
  estimatedSeconds: number | null
  layerCount: number | null
  filamentUsedGrams: number | null
  filamentUsedMeters: number | null
  filaments: SlicedFilamentUsage[]
}

export type SliceJobStatus = 'queued' | 'slicing' | 'completed' | 'failed'

export interface SliceJobView {
  id: string
  filename: string
  outputFilename: string
  status: SliceJobStatus
  createdAt: string
  startedAt: string | null
  completedAt: string | null
  plateNumber: number
  summary: SliceMetadataSummary | null
  error: string | null
  hasThumbnail: boolean
  outputSizeBytes: number | null
}

export interface SlicerLike {
  getProfiles: () => Promise<{
    available: boolean
    source: 'bambu-studio' | 'fallback' | 'mock' | 'unavailable'
    machines: MachineProfileSummary[]
    processes: ProcessProfileSummary[]
    filaments: FilamentProfileSummary[]
  }>
  inspectModel: (filename: string, buffer: Uint8Array, signal?: AbortSignal) => Promise<ModelInspectionResult>
  createJob: (config: SliceJobRequest, modelBuffer: Uint8Array, signal?: AbortSignal) => Promise<SliceJobView>
  createMultiJob?: (config: SliceJobRequest, files: SliceFileInput[], signal?: AbortSignal) => Promise<SliceJobView>
  getJob: (id: string, signal?: AbortSignal) => Promise<SliceJobView | null>
  getJobGcode: (id: string, signal?: AbortSignal) => Promise<string | null>
  getJobThumbnail: (id: string, signal?: AbortSignal) => Promise<Buffer | null>
  getJobFile: (id: string, signal?: AbortSignal) => Promise<{ filename: string, buffer: Buffer } | null>
}

const VALID_JOB_ID_RE = /^[a-f0-9-]+$/i

function isValidJobId(id: string): boolean {
  return id.length > 0 && id.length <= 64 && VALID_JOB_ID_RE.test(id)
}

function normalizeHex(raw?: string | null): string | null {
  if (!raw)
    return null
  const clean = raw.trim().replace(/^#/, '')
  if (!/^[0-9a-f]{6}(?:[0-9a-f]{2})?$/i.test(clean))
    return null
  return `#${clean.slice(0, 6).toUpperCase()}`
}

function normalizeToken(value: string): string {
  return value.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim()
}

function isBambuVendor(vendor: string): boolean {
  return vendor.toLowerCase().includes('bambu')
}

function isStandardNozzleProfile(id: string): boolean {
  return !/\b0\.[268]\s+nozzle\b/i.test(id)
}

export function findBestFilamentProfile(
  tray: Pick<AmsTrayState, 'trayType' | 'traySubBrands'>,
  filaments: ReadonlyArray<FilamentProfileSummary>,
): FilamentProfileSummary | null {
  if (filaments.length === 0)
    return null

  const sorted = [...filaments].sort((a, b) =>
    Number(isStandardNozzleProfile(b.id)) - Number(isStandardNozzleProfile(a.id)),
  )

  const subBrand = normalizeToken(tray.traySubBrands ?? '')
  const trayType = normalizeToken(tray.trayType ?? '')

  // 1. Exact or strong sub-brand match preferring Bambu profiles (e.g. "PLA Basic" -> "Bambu PLA Basic")
  if (subBrand) {
    const bambuSubExact = sorted.find(
      f => isBambuVendor(f.vendor) && normalizeToken(f.name) === `bambu ${subBrand}`,
    )
    if (bambuSubExact)
      return bambuSubExact

    const subContains = sorted.find(
      f => isBambuVendor(f.vendor) && normalizeToken(f.name).includes(subBrand),
    )
    if (subContains)
      return subContains

    const anySubContains = sorted.find(
      f => normalizeToken(f.name).includes(subBrand),
    )
    if (anySubContains)
      return anySubContains

    const subTokens = subBrand.split(' ').filter(Boolean)
    let bestTokenMatch: FilamentProfileSummary | null = null
    let bestScore = 0
    for (const candidate of sorted) {
      const candidateTokens = new Set(normalizeToken(candidate.name).split(' ').filter(Boolean))
      let overlap = 0
      for (const token of subTokens) {
        if (candidateTokens.has(token))
          overlap += 1
      }
      if (overlap >= 2) {
        const score = overlap * 10
          + (isBambuVendor(candidate.vendor)
            ? 2
            : 0)
          + (isStandardNozzleProfile(candidate.id)
            ? 1
            : 0)
        if (score > bestScore) {
          bestScore = score
          bestTokenMatch = candidate
        }
      }
    }
    if (bestTokenMatch)
      return bestTokenMatch
  }

  // 2. Match by base material type ("PLA", "PETG", "ABS", "ASA", "TPU", "PA", "PC")
  if (trayType) {
    const bambuBasicType = sorted.find(
      f => isBambuVendor(f.vendor)
        && normalizeToken(f.filamentType) === trayType
        && normalizeToken(f.name).includes('basic'),
    )
    if (bambuBasicType)
      return bambuBasicType

    const bambuAnyType = sorted.find(
      f => isBambuVendor(f.vendor) && normalizeToken(f.filamentType) === trayType,
    )
    if (bambuAnyType)
      return bambuAnyType

    const genericType = sorted.find(
      f => normalizeToken(f.filamentType) === trayType,
    )
    if (genericType)
      return genericType
  }

  return sorted[0] ?? null
}

function buildMatchedTray(options: {
  slotId: string
  slotCode: string
  globalSlotIndex: number
  tray: AmsTrayState
  filaments: ReadonlyArray<FilamentProfileSummary>
}): MatchedAmsFilament | null {
  const trayType = options.tray.trayType?.trim() ?? ''
  const traySubBrands = options.tray.traySubBrands?.trim() ?? ''
  if (!trayType && !traySubBrands)
    return null

  const cols = Array.isArray(options.tray.cols)
    ? options.tray.cols
        .map(c => normalizeHex(c))
        .filter((c): c is string => c !== null)
    : []
  const primaryColor = normalizeHex(options.tray.trayColor) ?? cols[0] ?? '#A1A1AA'
  const matched = findBestFilamentProfile(options.tray, options.filaments)
  const label = traySubBrands || trayType

  return {
    slotId: options.slotId,
    slotCode: options.slotCode,
    globalSlotIndex: options.globalSlotIndex,
    label: `${options.slotCode} · ${label}`,
    trayType: trayType || label,
    traySubBrands: traySubBrands || trayType,
    colorHex: primaryColor,
    cols: cols.length > 0
      ? cols
      : [primaryColor],
    ...(options.tray.remain !== undefined
      ? { remain: options.tray.remain }
      : {}),
    ...(options.tray.nozzleTempMin !== undefined
      ? { nozzleTempMin: options.tray.nozzleTempMin }
      : {}),
    ...(options.tray.nozzleTempMax !== undefined
      ? { nozzleTempMax: options.tray.nozzleTempMax }
      : {}),
    matchedProfileId: matched?.id ?? null,
    matchedProfileName: matched?.name ?? null,
  }
}

export function matchPrinterFilamentsToProfiles(
  state: PrinterState,
  filaments: ReadonlyArray<FilamentProfileSummary>,
): MatchedAmsFilament[] {
  const results: MatchedAmsFilament[] = []

  for (let unitIdx = 0; unitIdx < state.ams.length; unitIdx += 1) {
    const unit = state.ams[unitIdx]!
    const parsedUnit = Number.parseInt(unit.id, 10)
    const unitNumber = Number.isInteger(parsedUnit) && parsedUnit >= 0
      ? parsedUnit
      : unitIdx
    const unitLetter = unitNumber < 26
      ? String.fromCharCode(65 + unitNumber)
      : `U${unitNumber + 1}`

    for (let trayIdx = 0; trayIdx < unit.trays.length; trayIdx += 1) {
      const tray = unit.trays[trayIdx]!
      const parsedTray = Number.parseInt(tray.id, 10)
      const trayNumber = Number.isInteger(parsedTray) && parsedTray >= 0 && parsedTray < 4
        ? parsedTray
        : trayIdx
      const globalSlotIndex = unitNumber * 4 + trayNumber
      const slotCode = `${unitLetter}${trayNumber + 1}`

      const matched = buildMatchedTray({
        slotId: String(globalSlotIndex),
        slotCode,
        globalSlotIndex,
        tray,
        filaments,
      })
      if (matched)
        results.push(matched)
    }
  }

  if (state.externalSpool) {
    const ext = buildMatchedTray({
      slotId: 'external',
      slotCode: 'EXT',
      globalSlotIndex: -1,
      tray: state.externalSpool,
      filaments,
    })
    if (ext)
      results.push(ext)
  }

  return results
}

export class HttpSlicerClient implements SlicerLike {
  private readonly baseUrl: string
  private readonly fetchImpl: typeof fetch

  constructor(options: { baseUrl: string, fetchImpl?: typeof fetch }) {
    this.baseUrl = options.baseUrl.replace(/\/+$/, '')
    this.fetchImpl = options.fetchImpl ?? fetch
  }

  async getProfiles(): Promise<{
    available: boolean
    source: 'bambu-studio' | 'fallback' | 'mock' | 'unavailable'
    machines: MachineProfileSummary[]
    processes: ProcessProfileSummary[]
    filaments: FilamentProfileSummary[]
  }> {
    try {
      const res = await this.fetchImpl(`${this.baseUrl}/profiles`, {
        signal: AbortSignal.timeout(5000),
      })
      if (!res.ok)
        throw new Error(`Slicer profiles failed (${res.status})`)
      const data = await res.json() as {
        source?: 'bambu-studio' | 'fallback'
        machines?: MachineProfileSummary[]
        processes?: ProcessProfileSummary[]
        filaments?: FilamentProfileSummary[]
      }
      return {
        available: true,
        source: data.source ?? 'bambu-studio',
        machines: data.machines ?? [],
        processes: data.processes ?? [],
        filaments: data.filaments ?? [],
      }
    }
    catch {
      return {
        available: false,
        source: 'unavailable',
        machines: [],
        processes: [],
        filaments: [],
      }
    }
  }

  async inspectModel(filename: string, buffer: Uint8Array, signal?: AbortSignal): Promise<ModelInspectionResult> {
    const url = `${this.baseUrl}/inspect?filename=${encodeURIComponent(filename)}`
    const res = await this.fetchImpl(url, {
      method: 'POST',
      headers: {
        'content-type': 'application/octet-stream',
      },
      body: Buffer.from(buffer),
      signal,
    })
    if (!res.ok) {
      const errText = await res.text().catch(() => '')
      throw new Error(errText || `Model inspection failed (${res.status})`)
    }
    return await res.json() as ModelInspectionResult
  }

  async createJob(config: SliceJobRequest, modelBuffer: Uint8Array, signal?: AbortSignal): Promise<SliceJobView> {
    const res = await this.fetchImpl(`${this.baseUrl}/jobs`, {
      method: 'POST',
      headers: {
        'content-type': 'application/octet-stream',
        'x-slice-config': JSON.stringify(config),
      },
      body: Buffer.from(modelBuffer),
      signal,
    })
    if (!res.ok) {
      const payload = await res.json().catch(() => null) as { error?: string } | null
      throw new Error(payload?.error || `Slicer job creation failed (${res.status})`)
    }
    return await res.json() as SliceJobView
  }

  async createMultiJob(config: SliceJobRequest, files: SliceFileInput[], signal?: AbortSignal): Promise<SliceJobView> {
    const formData = new FormData()
    for (const file of files) {
      formData.append('files', new Blob([
        Buffer.from(file.buffer),
      ]), file.filename)
    }
    formData.append('config', JSON.stringify(config))
    if (config.plateObjects)
      formData.append('plateObjects', JSON.stringify(config.plateObjects))

    const res = await this.fetchImpl(`${this.baseUrl}/slice`, {
      method: 'POST',
      body: formData,
      signal,
    })
    if (!res.ok) {
      const payload = await res.json().catch(() => null) as { error?: string } | null
      throw new Error(payload?.error || `Slicer job creation failed (${res.status})`)
    }
    return await res.json() as SliceJobView
  }

  async getJob(id: string, signal?: AbortSignal): Promise<SliceJobView | null> {
    if (!isValidJobId(id))
      return null
    const res = await this.fetchImpl(`${this.baseUrl}/jobs/${encodeURIComponent(id)}`, { signal })
    if (res.status === 404)
      return null
    if (!res.ok)
      throw new Error(`Failed to read slice job (${res.status})`)
    return await res.json() as SliceJobView
  }

  async getJobGcode(id: string, signal?: AbortSignal): Promise<string | null> {
    if (!isValidJobId(id))
      return null
    const res = await this.fetchImpl(`${this.baseUrl}/jobs/${encodeURIComponent(id)}/gcode`, { signal })
    if (res.status === 404 || res.status === 409)
      return null
    if (!res.ok)
      throw new Error(`Failed to fetch sliced G-code (${res.status})`)
    return await res.text()
  }

  async getJobThumbnail(id: string, signal?: AbortSignal): Promise<Buffer | null> {
    if (!isValidJobId(id))
      return null
    const res = await this.fetchImpl(`${this.baseUrl}/jobs/${encodeURIComponent(id)}/thumbnail`, { signal })
    if (res.status === 404 || res.status === 409)
      return null
    if (!res.ok)
      throw new Error(`Failed to fetch slice thumbnail (${res.status})`)
    return Buffer.from(await res.arrayBuffer())
  }

  async getJobFile(id: string, signal?: AbortSignal): Promise<{ filename: string, buffer: Buffer } | null> {
    if (!isValidJobId(id))
      return null
    const job = await this.getJob(id, signal)
    if (!job || job.status !== 'completed')
      return null
    const res = await this.fetchImpl(`${this.baseUrl}/jobs/${encodeURIComponent(id)}/file`, { signal })
    if (!res.ok)
      return null
    return {
      filename: job.outputFilename,
      buffer: Buffer.from(await res.arrayBuffer()),
    }
  }
}

const MOCK_MACHINES: MachineProfileSummary[] = [
  {
    id: 'Bambu Lab P2S 0.4 nozzle',
    name: 'Bambu Lab P2S 0.4 nozzle',
    nozzleDiameter: '0.4',
    printerModel: 'Bambu Lab P2S',
  },
  {
    id: 'Bambu Lab P2S 0.2 nozzle',
    name: 'Bambu Lab P2S 0.2 nozzle',
    nozzleDiameter: '0.2',
    printerModel: 'Bambu Lab P2S',
  },
  {
    id: 'Bambu Lab P2S 0.6 nozzle',
    name: 'Bambu Lab P2S 0.6 nozzle',
    nozzleDiameter: '0.6',
    printerModel: 'Bambu Lab P2S',
  },
]

const MOCK_PROCESSES: ProcessProfileSummary[] = [
  {
    id: '0.20mm Standard @BBL P2S',
    name: '0.20mm Standard',
    layerHeight: '0.20',
    compatiblePrinters: ['Bambu Lab P2S 0.4 nozzle'],
  },
  {
    id: '0.16mm Optimal @BBL P2S',
    name: '0.16mm Optimal',
    layerHeight: '0.16',
    compatiblePrinters: ['Bambu Lab P2S 0.4 nozzle'],
  },
  {
    id: '0.12mm Fine @BBL P2S',
    name: '0.12mm Fine',
    layerHeight: '0.12',
    compatiblePrinters: ['Bambu Lab P2S 0.4 nozzle'],
  },
  {
    id: '0.28mm Extra Draft @BBL P2S',
    name: '0.28mm Extra Draft',
    layerHeight: '0.28',
    compatiblePrinters: ['Bambu Lab P2S 0.4 nozzle'],
  },
]

const MOCK_FILAMENTS: FilamentProfileSummary[] = [
  {
    id: 'Bambu PLA Basic @BBL P2S',
    name: 'Bambu PLA Basic',
    filamentType: 'PLA',
    vendor: 'Bambu',
    colorHex: '#00AE42',
    nozzleTempMin: 190,
    nozzleTempMax: 240,
    bedTemp: 55,
    compatiblePrinters: ['Bambu Lab P2S 0.4 nozzle'],
  },
  {
    id: 'Bambu PLA Matte @BBL P2S',
    name: 'Bambu PLA Matte',
    filamentType: 'PLA',
    vendor: 'Bambu',
    colorHex: '#FFFFFF',
    nozzleTempMin: 190,
    nozzleTempMax: 230,
    bedTemp: 55,
    compatiblePrinters: ['Bambu Lab P2S 0.4 nozzle'],
  },
  {
    id: 'Bambu PLA Silk @BBL P2S',
    name: 'Bambu PLA Silk',
    filamentType: 'PLA',
    vendor: 'Bambu',
    colorHex: '#FF6A13',
    nozzleTempMin: 200,
    nozzleTempMax: 230,
    bedTemp: 55,
    compatiblePrinters: ['Bambu Lab P2S 0.4 nozzle'],
  },
  {
    id: 'Bambu PETG HF @BBL P2S',
    name: 'Bambu PETG HF',
    filamentType: 'PETG',
    vendor: 'Bambu',
    colorHex: '#161616',
    nozzleTempMin: 230,
    nozzleTempMax: 260,
    bedTemp: 70,
    compatiblePrinters: ['Bambu Lab P2S 0.4 nozzle'],
  },
  {
    id: 'Bambu ABS @BBL P2S',
    name: 'Bambu ABS',
    filamentType: 'ABS',
    vendor: 'Bambu',
    colorHex: '#E11D48',
    nozzleTempMin: 240,
    nozzleTempMax: 280,
    bedTemp: 90,
    compatiblePrinters: ['Bambu Lab P2S 0.4 nozzle'],
  },
  {
    id: 'Bambu Support For PLA @BBL P2S',
    name: 'Bambu Support For PLA',
    filamentType: 'PLA-S',
    vendor: 'Bambu',
    colorHex: '#38BDF8',
    nozzleTempMin: 190,
    nozzleTempMax: 230,
    bedTemp: 55,
    compatiblePrinters: ['Bambu Lab P2S 0.4 nozzle'],
  },
  {
    id: 'Generic PLA @BBL P2S',
    name: 'Generic PLA',
    filamentType: 'PLA',
    vendor: 'Generic',
    colorHex: '#A1A1AA',
    nozzleTempMin: 190,
    nozzleTempMax: 240,
    bedTemp: 55,
    compatiblePrinters: ['Bambu Lab P2S 0.4 nozzle'],
  },
  {
    id: 'Generic PETG @BBL P2S',
    name: 'Generic PETG',
    filamentType: 'PETG',
    vendor: 'Generic',
    colorHex: '#71717A',
    nozzleTempMin: 220,
    nozzleTempMax: 270,
    bedTemp: 70,
    compatiblePrinters: ['Bambu Lab P2S 0.4 nozzle'],
  },
  {
    id: 'Generic TPU @BBL P2S',
    name: 'Generic TPU',
    filamentType: 'TPU',
    vendor: 'Generic',
    colorHex: '#27272A',
    nozzleTempMin: 200,
    nozzleTempMax: 250,
    bedTemp: 35,
    compatiblePrinters: ['Bambu Lab P2S 0.4 nozzle'],
  },
]

interface MockJobRecord {
  view: SliceJobView
  gcode: string
  archive: Buffer
}

function buildMockGcodeAndSummary(config: SliceJobRequest): {
  gcode: string
  summary: SliceMetadataSummary
} {
  const layerHeight = config.overrides.layerHeight ?? 0.2
  const wallLoops = config.overrides.wallLoops ?? 2
  const infillDensity = config.overrides.infillDensity ?? 15
  const brimType = config.overrides.brimType ?? 'auto'
  const brimWidth = brimType === 'no_brim'
    ? 0
    : (config.overrides.brimWidth ?? 5)
  const supportEnabled = config.overrides.supportEnabled ?? false
  const slotCount = Math.max(1, config.filaments.length)
  const totalHeightMm = 14
  const layerCount = Math.max(8, Math.round(totalHeightMm / layerHeight))
  const cx = 128
  const cy = 128
  const halfSize = 26

  const lines: string[] = [
    '; Bambu Studio Mock Slicer Output',
    `; total layer number: ${layerCount}`,
    'G21',
    'G90',
    'M83',
    'G28',
    'M620 S0A',
    'T0',
  ]

  let eAccum = 0
  const emitSquare = (half: number, feed = 2400): void => {
    const x0 = cx - half
    const y0 = cy - half
    const x1 = cx + half
    const y1 = cy + half
    lines.push(`G0 X${x0.toFixed(2)} Y${y0.toFixed(2)} F6000`)
    const segLen = half * 2
    const eSeg = Number((segLen * 0.035).toFixed(4))
    lines.push(`G1 X${x1.toFixed(2)} Y${y0.toFixed(2)} E${eSeg} F${feed}`)
    lines.push(`G1 X${x1.toFixed(2)} Y${y1.toFixed(2)} E${eSeg}`)
    lines.push(`G1 X${x0.toFixed(2)} Y${y1.toFixed(2)} E${eSeg}`)
    lines.push(`G1 X${x0.toFixed(2)} Y${y0.toFixed(2)} E${eSeg}`)
    eAccum += eSeg * 4
  }

  for (let layer = 0; layer < layerCount; layer += 1) {
    const z = Number(((layer + 1) * layerHeight).toFixed(3))
    lines.push('; LAYER_CHANGE')
    lines.push(`; Z_HEIGHT: ${z}`)
    lines.push(`G0 Z${z} F1200`)

    // Multi-material band switching every few layers when multiple filaments are assigned
    const activeSlot = slotCount > 1
      ? Math.floor((layer / layerCount) * slotCount) % slotCount
      : 0
    if (layer > 0 && slotCount > 1 && Math.floor(((layer - 1) / layerCount) * slotCount) % slotCount !== activeSlot) {
      lines.push(`M620 S${activeSlot}A`)
      lines.push(`T${activeSlot}`)
    }

    // Brim on layer 0
    if (layer === 0 && brimWidth > 0) {
      lines.push('; FEATURE: Brim')
      const brimRings = Math.max(2, Math.min(8, Math.round(brimWidth / 0.8)))
      for (let ring = brimRings; ring >= 1; ring -= 1) {
        const offset = ring * 0.55
        if (brimType !== 'inner_only')
          emitSquare(halfSize + offset, 1800)
        if (brimType === 'inner_only' || brimType === 'outer_and_inner')
          emitSquare(Math.max(4, 12 - offset * 0.4), 1800)
      }
    }

    // Outer & inner walls
    lines.push('; FEATURE: Outer wall')
    for (let wall = 0; wall < Math.min(wallLoops, 6); wall += 1) {
      const inset = wall * 0.45
      emitSquare(Math.max(6, halfSize - inset), 3000)
    }

    // Sparse infill
    if (infillDensity > 0) {
      lines.push('; FEATURE: Sparse infill')
      const innerHalf = Math.max(4, halfSize - wallLoops * 0.45 - 0.6)
      const infillPasses = Math.max(2, Math.min(12, Math.round(infillDensity / 8)))
      const step = (innerHalf * 2) / (infillPasses + 1)
      for (let pass = 1; pass <= infillPasses; pass += 1) {
        const offset = -innerHalf + pass * step
        if (layer % 2 === 0) {
          lines.push(`G0 X${(cx - innerHalf).toFixed(2)} Y${(cy + offset).toFixed(2)} F6000`)
          lines.push(`G1 X${(cx + innerHalf).toFixed(2)} Y${(cy + offset).toFixed(2)} E${(innerHalf * 0.06).toFixed(4)} F3600`)
        }
        else {
          lines.push(`G0 X${(cx + offset).toFixed(2)} Y${(cy - innerHalf).toFixed(2)} F6000`)
          lines.push(`G1 X${(cx + offset).toFixed(2)} Y${(cy + innerHalf).toFixed(2)} E${(innerHalf * 0.06).toFixed(4)} F3600`)
        }
        eAccum += innerHalf * 0.06
      }
    }

    // Optional support pillars outside the core part
    if (supportEnabled && layer < Math.floor(layerCount * 0.7)) {
      const supportSlot = config.overrides.supportFilamentSlot && config.overrides.supportFilamentSlot > 0
        ? Math.min(slotCount - 1, config.overrides.supportFilamentSlot - 1)
        : activeSlot
      if (supportSlot !== activeSlot) {
        lines.push(`M620 S${supportSlot}A`)
        lines.push(`T${supportSlot}`)
      }
      lines.push('; FEATURE: Support')
      const sx = cx + halfSize + 6
      const sy = cy
      lines.push(`G0 X${(sx - 4).toFixed(2)} Y${(sy - 4).toFixed(2)} F6000`)
      lines.push(`G1 X${(sx + 4).toFixed(2)} Y${(sy - 4).toFixed(2)} E0.28 F2400`)
      lines.push(`G1 X${(sx + 4).toFixed(2)} Y${(sy + 4).toFixed(2)} E0.28`)
      lines.push(`G1 X${(sx - 4).toFixed(2)} Y${(sy + 4).toFixed(2)} E0.28`)
      lines.push(`G1 X${(sx - 4).toFixed(2)} Y${(sy - 4).toFixed(2)} E0.28`)
      eAccum += 1.12
      if (supportSlot !== activeSlot) {
        lines.push(`M620 S${activeSlot}A`)
        lines.push(`T${activeSlot}`)
      }
    }
  }

  lines.push('M400')
  const gcode = lines.join('\n')
  const totalInstances = config.plateObjects && config.plateObjects.length > 0
    ? config.plateObjects.reduce((sum, obj) => sum + Math.max(1, obj.copies), 0)
    : 1
  const totalMeters = Math.max(0.8, Math.round((eAccum / 1000) * totalInstances * 100) / 100)
  const totalGrams = Math.round(totalMeters * 2.98 * 100) / 100
  const estimatedSeconds = Math.round(
    layerCount * totalInstances * (18 + wallLoops * 4 + infillDensity * 0.25 + (supportEnabled ? 8 : 0)),
  )

  const filaments: SlicedFilamentUsage[] = config.filaments.map((fil, index) => {
    const share = 1 / config.filaments.length
    return {
      slotIndex: index,
      filamentType: fil.profileId.split(' ')[1] ?? 'PLA',
      colorHex: normalizeHex(fil.colorHex) ?? '#00AE42',
      usedMeters: Math.round(totalMeters * share * 100) / 100,
      usedGrams: Math.round(totalGrams * share * 100) / 100,
    }
  })

  return {
    gcode,
    summary: {
      plateNumber: config.plateNumber ?? 1,
      estimatedSeconds,
      layerCount,
      filamentUsedGrams: totalGrams,
      filamentUsedMeters: totalMeters,
      filaments,
    },
  }
}

export class MockSlicerClient implements SlicerLike {
  private readonly jobs = new Map<string, MockJobRecord>()

  async getProfiles() {
    return {
      available: true,
      source: 'mock' as const,
      machines: MOCK_MACHINES,
      processes: MOCK_PROCESSES,
      filaments: MOCK_FILAMENTS,
    }
  }

  async inspectModel(filename: string, buffer: Uint8Array): Promise<ModelInspectionResult> {
    const lower = filename.toLowerCase()
    if (!lower.endsWith('.3mf')) {
      return {
        format: lower.endsWith('.obj')
          ? 'obj'
          : (lower.endsWith('.step') || lower.endsWith('.stp'))
              ? 'step'
              : 'stl',
        plateCount: 1,
        isMultiMaterial: false,
        filamentSlots: [
          { slotIndex: 0, label: 'Slot 1' },
        ],
        objects: [filename],
      }
    }

    try {
      const entries = unzipSync(buffer)
      const slotSet = new Set<number>()
      const modelSettings = entries['Metadata/model_settings.config']
      if (modelSettings) {
        const xml = strFromU8(modelSettings)
        for (const match of xml.matchAll(/key="extruder"\s+value="(\d+)"/gi)) {
          const parsed = Number.parseInt(match[1] ?? '', 10)
          if (Number.isInteger(parsed) && parsed >= 1 && parsed <= 16)
            slotSet.add(parsed - 1)
        }
      }
      if (slotSet.size === 0)
        slotSet.add(0)
      const slots = [...slotSet].sort((a, b) => a - b).map(slotIndex => ({
        slotIndex,
        label: `Slot ${slotIndex + 1}`,
      }))
      return {
        format: '3mf',
        plateCount: 1,
        isMultiMaterial: slots.length > 1,
        filamentSlots: slots,
        objects: [filename],
      }
    }
    catch {
      return {
        format: '3mf',
        plateCount: 1,
        isMultiMaterial: false,
        filamentSlots: [
          { slotIndex: 0, label: 'Slot 1' },
        ],
        objects: [filename],
      }
    }
  }

  async createMultiJob(config: SliceJobRequest, files: SliceFileInput[]): Promise<SliceJobView> {
    const primaryFilename = config.filename || files[0]?.filename || 'model.stl'
    return this.createJob({
      ...config,
      filename: primaryFilename,
    })
  }

  async createJob(config: SliceJobRequest): Promise<SliceJobView> {
    const id = randomUUID()
    const base = config.filename.replace(/\.(?:gcode\.3mf|3mf|stl|obj|step|stp)$/i, '')
    const outputFilename = `${base || 'model'}.gcode.3mf`
    const { gcode, summary } = buildMockGcodeAndSummary(config)

    const sliceInfoXml = [
      '<config>',
      '  <plate>',
      `    <metadata key="index" value="${summary.plateNumber}" />`,
      `    <metadata key="prediction" value="${summary.estimatedSeconds ?? 0}" />`,
      `    <metadata key="weight" value="${summary.filamentUsedGrams ?? 0}" />`,
      ...summary.filaments.map(f =>
        `    <filament id="${f.slotIndex + 1}" type="${f.filamentType ?? 'PLA'}" color="${f.colorHex ?? '#00AE42'}" used_m="${f.usedMeters ?? 0}" used_g="${f.usedGrams ?? 0}" />`,
      ),
      '  </plate>',
      '</config>',
    ].join('\n')

    const archive = Buffer.from(zipSync({
      'Metadata/plate_1.gcode': strToU8(gcode),
      'Metadata/slice_info.config': strToU8(sliceInfoXml),
    }))

    const now = new Date().toISOString()
    const view: SliceJobView = {
      id,
      filename: config.filename,
      outputFilename,
      status: 'completed',
      createdAt: now,
      startedAt: now,
      completedAt: now,
      plateNumber: summary.plateNumber,
      summary,
      error: null,
      hasThumbnail: false,
      outputSizeBytes: archive.byteLength,
    }

    this.jobs.set(id, { view, gcode, archive })
    return view
  }

  async getJob(id: string): Promise<SliceJobView | null> {
    return this.jobs.get(id)?.view ?? null
  }

  async getJobGcode(id: string): Promise<string | null> {
    return this.jobs.get(id)?.gcode ?? null
  }

  async getJobThumbnail(): Promise<Buffer | null> {
    return null
  }

  async getJobFile(id: string): Promise<{ filename: string, buffer: Buffer } | null> {
    const record = this.jobs.get(id)
    if (!record)
      return null
    return {
      filename: record.view.outputFilename,
      buffer: record.archive,
    }
  }
}
