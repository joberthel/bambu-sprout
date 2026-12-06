import { existsSync } from 'node:fs'
import { mkdir, readdir, readFile, writeFile } from 'node:fs/promises'
import path from 'node:path'
import process from 'node:process'

export type ProfileKind = 'machine' | 'process' | 'filament'

export type BrimType = 'auto' | 'no_brim' | 'outer_only' | 'inner_only' | 'outer_and_inner'
export type SupportType = 'normal(auto)' | 'tree(auto)'
export type BedType = 'Textured PEI Plate' | 'High Temp Plate' | 'Engineering Plate' | 'Cool Plate' | 'Supertack Plate'

export interface RawProfileRecord {
  id: string
  kind: ProfileKind
  filePath: string
  data: Record<string, unknown>
}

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

export interface ProfileCatalog {
  source: 'bambu-studio' | 'fallback'
  machines: MachineProfileSummary[]
  processes: ProcessProfileSummary[]
  filaments: FilamentProfileSummary[]
  resolveRawProfile: (kind: ProfileKind, id: string) => Record<string, unknown> | null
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

export interface FilamentSlotInput {
  profileId: string
  colorHex?: string
}

const DEFAULT_FALLBACK_MACHINE_ID = 'Bambu Lab P2S 0.4 nozzle'
const DEFAULT_FALLBACK_PROCESS_ID = '0.20mm Standard @BBL P2S'

const FALLBACK_MACHINES: Array<{ summary: MachineProfileSummary, raw: Record<string, unknown> }> = [
  {
    summary: {
      id: 'Bambu Lab P2S 0.4 nozzle',
      name: 'Bambu Lab P2S 0.4 nozzle',
      nozzleDiameter: '0.4',
      printerModel: 'Bambu Lab P2S',
    },
    raw: {
      type: 'machine',
      name: 'Bambu Lab P2S 0.4 nozzle',
      printer_model: 'Bambu Lab P2S',
      nozzle_diameter: ['0.4'],
      printable_area: ['0x0', '256x0', '256x256', '0x256'],
      printable_height: '256',
      gcode_flavor: 'marlin',
    },
  },
]

const FALLBACK_PROCESSES: Array<{ summary: ProcessProfileSummary, raw: Record<string, unknown> }> = [
  {
    summary: {
      id: '0.20mm Standard @BBL P2S',
      name: '0.20mm Standard @BBL P2S',
      layerHeight: '0.20',
      compatiblePrinters: ['Bambu Lab P2S 0.4 nozzle'],
    },
    raw: {
      type: 'process',
      name: '0.20mm Standard @BBL P2S',
      layer_height: '0.2',
      initial_layer_print_height: '0.2',
      wall_loops: '2',
      sparse_infill_density: '15%',
      sparse_infill_pattern: 'grid',
      brim_type: 'auto',
      brim_width: '5',
      enable_support: '0',
      support_type: 'normal(auto)',
    },
  },
  {
    summary: {
      id: '0.16mm Optimal @BBL P2S',
      name: '0.16mm Optimal @BBL P2S',
      layerHeight: '0.16',
      compatiblePrinters: ['Bambu Lab P2S 0.4 nozzle'],
    },
    raw: {
      type: 'process',
      name: '0.16mm Optimal @BBL P2S',
      layer_height: '0.16',
      initial_layer_print_height: '0.2',
      wall_loops: '2',
      sparse_infill_density: '15%',
      sparse_infill_pattern: 'gyroid',
      brim_type: 'auto',
      brim_width: '5',
      enable_support: '0',
      support_type: 'normal(auto)',
    },
  },
  {
    summary: {
      id: '0.12mm Fine @BBL P2S',
      name: '0.12mm Fine @BBL P2S',
      layerHeight: '0.12',
      compatiblePrinters: ['Bambu Lab P2S 0.4 nozzle'],
    },
    raw: {
      type: 'process',
      name: '0.12mm Fine @BBL P2S',
      layer_height: '0.12',
      initial_layer_print_height: '0.2',
      wall_loops: '3',
      sparse_infill_density: '15%',
      sparse_infill_pattern: 'gyroid',
      brim_type: 'auto',
      brim_width: '5',
      enable_support: '0',
      support_type: 'normal(auto)',
    },
  },
]

const FALLBACK_FILAMENTS: Array<{ summary: FilamentProfileSummary, raw: Record<string, unknown> }> = [
  {
    summary: {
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
    raw: {
      type: 'filament',
      name: 'Bambu PLA Basic @BBL P2S',
      filament_type: ['PLA'],
      filament_vendor: ['Bambu'],
      filament_colour: ['#00AE42'],
      nozzle_temperature: ['220'],
      nozzle_temperature_initial_layer: ['220'],
      nozzle_temperature_range_low: ['190'],
      nozzle_temperature_range_high: ['240'],
      hot_plate_temp: ['55'],
      hot_plate_temp_initial_layer: ['55'],
    },
  },
  {
    summary: {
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
    raw: {
      type: 'filament',
      name: 'Bambu PLA Matte @BBL P2S',
      filament_type: ['PLA'],
      filament_vendor: ['Bambu'],
      filament_colour: ['#FFFFFF'],
      nozzle_temperature: ['220'],
      nozzle_temperature_initial_layer: ['220'],
      nozzle_temperature_range_low: ['190'],
      nozzle_temperature_range_high: ['230'],
      hot_plate_temp: ['55'],
      hot_plate_temp_initial_layer: ['55'],
    },
  },
  {
    summary: {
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
    raw: {
      type: 'filament',
      name: 'Bambu PETG HF @BBL P2S',
      filament_type: ['PETG'],
      filament_vendor: ['Bambu'],
      filament_colour: ['#161616'],
      nozzle_temperature: ['245'],
      nozzle_temperature_initial_layer: ['245'],
      nozzle_temperature_range_low: ['230'],
      nozzle_temperature_range_high: ['260'],
      hot_plate_temp: ['70'],
      hot_plate_temp_initial_layer: ['70'],
    },
  },
  {
    summary: {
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
    raw: {
      type: 'filament',
      name: 'Bambu ABS @BBL P2S',
      filament_type: ['ABS'],
      filament_vendor: ['Bambu'],
      filament_colour: ['#E11D48'],
      nozzle_temperature: ['270'],
      nozzle_temperature_initial_layer: ['270'],
      nozzle_temperature_range_low: ['240'],
      nozzle_temperature_range_high: ['280'],
      hot_plate_temp: ['90'],
      hot_plate_temp_initial_layer: ['90'],
    },
  },
  {
    summary: {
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
    raw: {
      type: 'filament',
      name: 'Bambu Support For PLA @BBL P2S',
      filament_type: ['PLA-S'],
      filament_vendor: ['Bambu'],
      filament_colour: ['#38BDF8'],
      nozzle_temperature: ['220'],
      nozzle_temperature_initial_layer: ['220'],
      nozzle_temperature_range_low: ['190'],
      nozzle_temperature_range_high: ['230'],
      hot_plate_temp: ['55'],
      hot_plate_temp_initial_layer: ['55'],
    },
  },
  {
    summary: {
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
    raw: {
      type: 'filament',
      name: 'Generic PLA @BBL P2S',
      filament_type: ['PLA'],
      filament_vendor: ['Generic'],
      filament_colour: ['#A1A1AA'],
      nozzle_temperature: ['220'],
      nozzle_temperature_initial_layer: ['220'],
      nozzle_temperature_range_low: ['190'],
      nozzle_temperature_range_high: ['240'],
      hot_plate_temp: ['55'],
      hot_plate_temp_initial_layer: ['55'],
    },
  },
  {
    summary: {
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
    raw: {
      type: 'filament',
      name: 'Generic PETG @BBL P2S',
      filament_type: ['PETG'],
      filament_vendor: ['Generic'],
      filament_colour: ['#71717A'],
      nozzle_temperature: ['255'],
      nozzle_temperature_initial_layer: ['255'],
      nozzle_temperature_range_low: ['220'],
      nozzle_temperature_range_high: ['270'],
      hot_plate_temp: ['70'],
      hot_plate_temp_initial_layer: ['70'],
    },
  },
  {
    summary: {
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
    raw: {
      type: 'filament',
      name: 'Generic TPU @BBL P2S',
      filament_type: ['TPU'],
      filament_vendor: ['Generic'],
      filament_colour: ['#27272A'],
      nozzle_temperature: ['230'],
      nozzle_temperature_initial_layer: ['230'],
      nozzle_temperature_range_low: ['200'],
      nozzle_temperature_range_high: ['250'],
      hot_plate_temp: ['35'],
      hot_plate_temp_initial_layer: ['35'],
    },
  },
]

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function firstString(value: unknown): string | null {
  if (typeof value === 'string') {
    const trimmed = value.trim()
    return trimmed.length > 0
      ? trimmed
      : null
  }
  if (Array.isArray(value) && value.length > 0 && typeof value[0] === 'string') {
    const trimmed = value[0].trim()
    return trimmed.length > 0
      ? trimmed
      : null
  }
  return null
}

function toStringArray(value: unknown): string[] {
  if (typeof value === 'string') {
    const trimmed = value.trim()
    return trimmed.length > 0
      ? [trimmed]
      : []
  }
  if (!Array.isArray(value))
    return []
  return value
    .filter((item): item is string => typeof item === 'string')
    .map(item => item.trim())
    .filter(Boolean)
}

function firstNumber(value: unknown): number | null {
  const str = firstString(value)
  if (str !== null) {
    const parsed = Number(str)
    return Number.isFinite(parsed)
      ? parsed
      : null
  }
  if (typeof value === 'number' && Number.isFinite(value))
    return value
  return null
}

function normalizeDisplayProfileName(id: string): string {
  const atIndex = id.indexOf(' @')
  return atIndex > 0
    ? id.slice(0, atIndex).trim()
    : id
}

function isUserSelectableProfile(data: Record<string, unknown>): boolean {
  const instantiation = firstString(data.instantiation)
  if (instantiation === 'false')
    return false
  const name = firstString(data.name)
  if (!name)
    return false
  // Base/common templates are only for inheritance resolution, not direct selection.
  if (name.startsWith('fdm_') || name.endsWith('@base'))
    return false
  return true
}

function isP2sOrCompatibleProfile(id: string, compatiblePrinters: string[]): boolean {
  if (id.includes('P2S'))
    return true
  return compatiblePrinters.some(printer => printer.includes('P2S'))
}

async function collectJsonFiles(dir: string): Promise<string[]> {
  if (!existsSync(dir))
    return []
  const entries = await readdir(dir, { withFileTypes: true })
  const results: string[] = []
  for (const entry of entries) {
    const fullPath = path.join(dir, entry.name)
    if (entry.isDirectory())
      results.push(...(await collectJsonFiles(fullPath)))
    else if (entry.isFile() && entry.name.endsWith('.json'))
      results.push(fullPath)
  }
  return results
}

export function resolveProfileInheritance(
  id: string,
  byId: ReadonlyMap<string, Record<string, unknown>>,
  visited: Set<string> = new Set(),
): Record<string, unknown> | null {
  if (visited.has(id))
    return null
  const current = byId.get(id)
  if (!current)
    return null

  const nextVisited = new Set(visited)
  nextVisited.add(id)

  const parentId = firstString(current.inherits)
  const parentResolved = parentId
    ? (resolveProfileInheritance(parentId, byId, nextVisited) ?? {})
    : {}

  const merged: Record<string, unknown> = {
    ...parentResolved,
    ...current,
  }
  delete merged.inherits
  return merged
}

export function createFallbackProfileCatalog(): ProfileCatalog {
  const machineMap = new Map(FALLBACK_MACHINES.map(item => [item.summary.id, item.raw]))
  const processMap = new Map(FALLBACK_PROCESSES.map(item => [item.summary.id, item.raw]))
  const filamentMap = new Map(FALLBACK_FILAMENTS.map(item => [item.summary.id, item.raw]))

  return {
    source: 'fallback',
    machines: FALLBACK_MACHINES.map(item => item.summary),
    processes: FALLBACK_PROCESSES.map(item => item.summary),
    filaments: FALLBACK_FILAMENTS.map(item => item.summary),
    resolveRawProfile(kind, id) {
      const map = kind === 'machine'
        ? machineMap
        : kind === 'process'
          ? processMap
          : filamentMap
      const raw = map.get(id)
      return raw
        ? structuredClone(raw)
        : null
    },
  }
}

export async function loadProfileCatalog(profilesRootDir?: string): Promise<ProfileCatalog> {
  const candidateRoots = [
    profilesRootDir,
    process.env.BAMBU_PROFILES_DIR,
    '/opt/bambu-studio/resources/profiles/BBL',
    '/opt/squashfs-root/resources/profiles/BBL',
  ].filter((value): value is string => Boolean(value && value.trim().length > 0))

  const resolvedRoot = candidateRoots.find(dir => existsSync(dir))
  if (!resolvedRoot)
    return createFallbackProfileCatalog()

  const kinds: readonly ProfileKind[] = ['machine', 'process', 'filament']
  const maps: Record<ProfileKind, Map<string, Record<string, unknown>>> = {
    machine: new Map(),
    process: new Map(),
    filament: new Map(),
  }

  for (const kind of kinds) {
    const kindDir = path.join(resolvedRoot, kind)
    const files = await collectJsonFiles(kindDir)
    for (const filePath of files) {
      try {
        const text = await readFile(filePath, 'utf8')
        const parsed = JSON.parse(text) as unknown
        if (!isRecord(parsed))
          continue
        const id = firstString(parsed.name)
        if (!id)
          continue
        maps[kind].set(id, parsed)
      }
      catch {
        // Ignore malformed profile JSON files in vendor directories
      }
    }
  }

  if (maps.machine.size === 0 || maps.process.size === 0 || maps.filament.size === 0)
    return createFallbackProfileCatalog()

  const resolvedCache: Record<ProfileKind, Map<string, Record<string, unknown>>> = {
    machine: new Map(),
    process: new Map(),
    filament: new Map(),
  }

  const resolveForKind = (kind: ProfileKind, id: string): Record<string, unknown> | null => {
    const cached = resolvedCache[kind].get(id)
    if (cached)
      return structuredClone(cached)
    const resolved = resolveProfileInheritance(id, maps[kind])
    if (!resolved)
      return null
    resolvedCache[kind].set(id, resolved)
    return structuredClone(resolved)
  }

  const allMachines: MachineProfileSummary[] = []
  for (const [id, raw] of maps.machine.entries()) {
    if (!isUserSelectableProfile(raw))
      continue
    const resolved = resolveForKind('machine', id)
    if (!resolved)
      continue
    const printerModel = firstString(resolved.printer_model) ?? id
    const nozzleDiameter = firstString(resolved.nozzle_diameter) ?? '0.4'
    allMachines.push({
      id,
      name: id,
      nozzleDiameter,
      printerModel,
    })
  }

  const p2sMachines = allMachines.filter(machine => machine.id.includes('P2S') || machine.printerModel.includes('P2S'))
  const singleNozzleMachines = p2sMachines.filter(machine => !machine.nozzleDiameter.includes(';'))
  const machines = (singleNozzleMachines.length > 0
    ? singleNozzleMachines
    : p2sMachines.length > 0
      ? p2sMachines
      : allMachines).sort((a, b) => a.name.localeCompare(b.name))

  const allProcesses: ProcessProfileSummary[] = []
  for (const [id, raw] of maps.process.entries()) {
    if (!isUserSelectableProfile(raw))
      continue
    const resolved = resolveForKind('process', id)
    if (!resolved)
      continue
    const compatiblePrinters = toStringArray(resolved.compatible_printers)
    allProcesses.push({
      id,
      name: normalizeDisplayProfileName(id),
      layerHeight: firstString(resolved.layer_height) ?? '0.20',
      compatiblePrinters,
    })
  }

  const p2sProcesses = allProcesses.filter(proc => isP2sOrCompatibleProfile(proc.id, proc.compatiblePrinters))
  const processes = (p2sProcesses.length > 0
    ? p2sProcesses
    : allProcesses).sort((a, b) => a.id.localeCompare(b.id))

  const allFilaments: FilamentProfileSummary[] = []
  for (const [id, raw] of maps.filament.entries()) {
    if (!isUserSelectableProfile(raw))
      continue
    const resolved = resolveForKind('filament', id)
    if (!resolved)
      continue
    const compatiblePrinters = toStringArray(resolved.compatible_printers)
    const filamentType = firstString(resolved.filament_type) ?? 'PLA'
    const vendor = firstString(resolved.filament_vendor) ?? (id.startsWith('Generic')
      ? 'Generic'
      : 'Bambu')
    allFilaments.push({
      id,
      name: normalizeDisplayProfileName(id),
      filamentType,
      vendor,
      colorHex: firstString(resolved.default_filament_colour) ?? firstString(resolved.filament_colour),
      nozzleTempMin: firstNumber(resolved.nozzle_temperature_range_low),
      nozzleTempMax: firstNumber(resolved.nozzle_temperature_range_high),
      bedTemp: firstNumber(resolved.hot_plate_temp),
      compatiblePrinters,
    })
  }

  const p2sFilaments = allFilaments.filter(fil =>
    fil.compatiblePrinters.length === 0 || isP2sOrCompatibleProfile(fil.id, fil.compatiblePrinters),
  )
  const filaments = (p2sFilaments.length > 0
    ? p2sFilaments
    : allFilaments).sort((a, b) => a.id.localeCompare(b.id))

  if (machines.length === 0 || processes.length === 0 || filaments.length === 0)
    return createFallbackProfileCatalog()

  return {
    source: 'bambu-studio',
    machines,
    processes,
    filaments,
    resolveRawProfile: resolveForKind,
  }
}

export function pickDefaultMachineId(catalog: ProfileCatalog, nozzleDiameter = '0.4'): string {
  const normalizedNozzle = nozzleDiameter.trim() || '0.4'
  const p2sMatch = catalog.machines.find(
    m => m.id.includes('P2S') && m.nozzleDiameter === normalizedNozzle,
  )
  if (p2sMatch)
    return p2sMatch.id
  const p2sAny = catalog.machines.find(m => m.id.includes('P2S'))
  if (p2sAny)
    return p2sAny.id
  return catalog.machines[0]?.id ?? DEFAULT_FALLBACK_MACHINE_ID
}

export function pickDefaultProcessId(catalog: ProfileCatalog, machineId?: string): string {
  const standardP2s = catalog.processes.find(
    p => p.id.includes('0.20mm Standard') && (!machineId || p.compatiblePrinters.length === 0 || p.compatiblePrinters.includes(machineId)),
  )
  if (standardP2s)
    return standardP2s.id
  const anyStandard = catalog.processes.find(p => p.id.includes('0.20mm Standard'))
  if (anyStandard)
    return anyStandard.id
  return catalog.processes[0]?.id ?? DEFAULT_FALLBACK_PROCESS_ID
}

export function normalizeHexColor(raw?: string | null): string | null {
  if (!raw)
    return null
  const clean = raw.trim().replace(/^#/, '')
  if (!/^[0-9a-f]{6}(?:[0-9a-f]{2})?$/i.test(clean))
    return null
  return `#${clean.slice(0, 6).toUpperCase()}`
}

export function applyProcessOverrides(
  baseProcess: Record<string, unknown>,
  overrides: SliceOverrides,
): Record<string, unknown> {
  const next: Record<string, unknown> = { ...baseProcess }

  if (overrides.bedType !== undefined) {
    next.curr_bed_type = overrides.bedType
  }
  else if (typeof next.curr_bed_type !== 'string' || next.curr_bed_type.trim().length === 0) {
    next.curr_bed_type = 'Textured PEI Plate'
  }
  if (overrides.brimType !== undefined)
    next.brim_type = overrides.brimType
  if (overrides.brimWidth !== undefined)
    next.brim_width = String(overrides.brimWidth)
  if (overrides.layerHeight !== undefined)
    next.layer_height = String(overrides.layerHeight)
  if (overrides.infillDensity !== undefined)
    next.sparse_infill_density = `${Math.round(overrides.infillDensity)}%`
  if (overrides.wallLoops !== undefined)
    next.wall_loops = String(Math.round(overrides.wallLoops))
  if (overrides.supportEnabled !== undefined) {
    next.enable_support = overrides.supportEnabled
      ? '1'
      : '0'
  }
  if (overrides.supportType !== undefined)
    next.support_type = overrides.supportType
  if (overrides.supportFilamentSlot !== undefined)
    next.support_filament = String(Math.max(0, Math.round(overrides.supportFilamentSlot)))
  if (overrides.supportInterfaceFilamentSlot !== undefined)
    next.support_interface_filament = String(Math.max(0, Math.round(overrides.supportInterfaceFilamentSlot)))

  return next
}

export async function writeResolvedSliceConfigFiles(options: {
  workDir: string
  catalog: ProfileCatalog
  machineId: string
  processId: string
  filaments: FilamentSlotInput[]
  overrides: SliceOverrides
}): Promise<{
  machinePath: string
  processPath: string
  filamentPaths: string[]
}> {
  const configDir = path.join(options.workDir, 'profiles')
  await mkdir(configDir, { recursive: true })

  const rawMachine = options.catalog.resolveRawProfile('machine', options.machineId)
  if (!rawMachine)
    throw new Error(`Unknown machine profile: ${options.machineId}`)

  const rawProcess = options.catalog.resolveRawProfile('process', options.processId)
  if (!rawProcess)
    throw new Error(`Unknown process profile: ${options.processId}`)

  const mergedProcess = applyProcessOverrides(rawProcess, options.overrides)
  const machinePath = path.join(configDir, 'machine.json')
  const processPath = path.join(configDir, 'process.json')

  await writeFile(machinePath, JSON.stringify(rawMachine, null, 2), 'utf8')
  await writeFile(processPath, JSON.stringify(mergedProcess, null, 2), 'utf8')

  const filamentPaths: string[] = []
  for (let index = 0; index < options.filaments.length; index += 1) {
    const slot = options.filaments[index]!
    const rawFilament = options.catalog.resolveRawProfile('filament', slot.profileId)
    if (!rawFilament)
      throw new Error(`Unknown filament profile: ${slot.profileId}`)
    const color = normalizeHexColor(slot.colorHex)
    if (color)
      rawFilament.filament_colour = [color]
    const filamentPath = path.join(configDir, `filament_${index}.json`)
    await writeFile(filamentPath, JSON.stringify(rawFilament, null, 2), 'utf8')
    filamentPaths.push(filamentPath)
  }

  return {
    machinePath,
    processPath,
    filamentPaths,
  }
}
