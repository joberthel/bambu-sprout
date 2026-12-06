import { strFromU8, unzipSync } from 'fflate'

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

export interface ExtractedSlicedArtifacts {
  summary: SliceMetadataSummary
  gcode: string
  thumbnailPng: Uint8Array | null
}

function getModelFormat(filename: string): ModelInspectionResult['format'] {
  const lower = filename.toLowerCase()
  if (lower.endsWith('.3mf'))
    return '3mf'
  if (lower.endsWith('.obj'))
    return 'obj'
  if (lower.endsWith('.step') || lower.endsWith('.stp'))
    return 'step'
  return 'stl'
}

function parseXmlAttributes(rawAttrs: string): Record<string, string> {
  const attrs: Record<string, string> = {}
  const attrRegex = /([\w:-]+)\s*=\s*"([^"]*)"/g
  for (const match of rawAttrs.matchAll(attrRegex)) {
    const key = match[1]?.trim()
    const value = match[2] ?? ''
    if (key)
      attrs[key] = value
  }
  return attrs
}

function parseOptionalNumber(raw?: string): number | undefined {
  if (!raw)
    return undefined
  const parsed = Number(raw)
  return Number.isFinite(parsed)
    ? parsed
    : undefined
}

function normalizeColor(raw?: string): string | undefined {
  if (!raw)
    return undefined
  const cleaned = raw.trim().replace(/^#/, '')
  if (!/^[0-9a-f]{6}(?:[0-9a-f]{2})?$/i.test(cleaned))
    return undefined
  return `#${cleaned.slice(0, 6).toUpperCase()}`
}

export function inspectModelBuffer(filename: string, buffer: Uint8Array): ModelInspectionResult {
  const format = getModelFormat(filename)
  if (format !== '3mf') {
    return {
      format,
      plateCount: 1,
      isMultiMaterial: false,
      filamentSlots: [
        { slotIndex: 0, label: 'Slot 1' },
      ],
      objects: [filename],
    }
  }

  let entries: Record<string, Uint8Array>
  try {
    entries = unzipSync(buffer)
  }
  catch {
    return {
      format,
      plateCount: 1,
      isMultiMaterial: false,
      filamentSlots: [
        { slotIndex: 0, label: 'Slot 1' },
      ],
      objects: [filename],
    }
  }

  const slotIndices = new Set<number>()
  const objects = new Set<string>()
  let plateCount = 0

  const modelSettingsBytes = entries['Metadata/model_settings.config']
  if (modelSettingsBytes) {
    const xml = strFromU8(modelSettingsBytes)
    for (const match of xml.matchAll(/<metadata\s([^>]*)>/gi)) {
      const attrs = parseXmlAttributes(match[1] ?? '')
      if (attrs.key === 'extruder' && attrs.value) {
        const idx = Number.parseInt(attrs.value, 10)
        if (Number.isInteger(idx) && idx >= 1 && idx <= 16)
          slotIndices.add(idx - 1)
      }
      else if (attrs.key === 'name' && attrs.value) {
        objects.add(attrs.value)
      }
    }
    const plateMatches = xml.match(/<plate\b/gi)
    if (plateMatches)
      plateCount = Math.max(plateCount, plateMatches.length)
  }

  const projectSettingsBytes = entries['Metadata/project_settings.config']
  let projectColors: string[] = []
  let projectTypes: string[] = []
  if (projectSettingsBytes) {
    try {
      const parsed = JSON.parse(strFromU8(projectSettingsBytes)) as Record<string, unknown>
      if (Array.isArray(parsed.filament_colour))
        projectColors = parsed.filament_colour.filter((v): v is string => typeof v === 'string')
      if (Array.isArray(parsed.filament_type))
        projectTypes = parsed.filament_type.filter((v): v is string => typeof v === 'string')
    }
    catch {
      // Ignore malformed optional project settings JSON
    }
  }

  // Fallback: inspect 3D/3dmodel.model paint_color or pid attributes if model_settings omitted extruder keys
  if (slotIndices.size === 0) {
    const modelBytes = entries['3D/3dmodel.model']
    if (modelBytes) {
      const xml = strFromU8(modelBytes)
      for (const match of xml.matchAll(/paint_color="([0-9A-F]+)"/gi)) {
        if (match[1] && match[1].length > 0)
          slotIndices.add(0)
      }
    }
  }

  if (slotIndices.size === 0) {
    const count = Math.max(1, projectTypes.length)
    for (let i = 0; i < count; i += 1)
      slotIndices.add(i)
  }

  const sortedIndices = [...slotIndices].sort((a, b) => a - b)
  const filamentSlots: InspectedFilamentSlot[] = sortedIndices.map((slotIndex) => {
    const slot: InspectedFilamentSlot = {
      slotIndex,
      label: `Slot ${slotIndex + 1}`,
    }
    const filamentType = projectTypes[slotIndex]?.trim()
    if (filamentType)
      slot.filamentType = filamentType
    const colorHex = normalizeColor(projectColors[slotIndex])
    if (colorHex)
      slot.colorHex = colorHex
    return slot
  })

  return {
    format,
    plateCount: Math.max(1, plateCount),
    isMultiMaterial: filamentSlots.length > 1,
    filamentSlots,
    objects: objects.size > 0
      ? [...objects]
      : [filename],
  }
}

export function parseSliceInfoConfig(xmlText: string, preferredPlate = 1): Omit<SliceMetadataSummary, 'layerCount'> {
  const plateBlocks = [
    ...xmlText.matchAll(/<plate\b[^>]*>([\s\S]*?)<\/plate>/gi),
  ]
  let selectedBlock = plateBlocks[0]?.[1] ?? xmlText
  let resolvedPlateNumber = preferredPlate

  for (const match of plateBlocks) {
    const body = match[1] ?? ''
    const indexMatch = body.match(/<metadata\s+key="index"\s+value="(\d+)"/i)
    const idx = indexMatch?.[1]
      ? Number.parseInt(indexMatch[1], 10)
      : undefined
    if (idx === preferredPlate) {
      selectedBlock = body
      resolvedPlateNumber = idx
      break
    }
  }

  let estimatedSeconds: number | null = null
  let totalWeight: number | null = null

  for (const match of selectedBlock.matchAll(/<metadata\s([^>]*)>/gi)) {
    const attrs = parseXmlAttributes(match[1] ?? '')
    if (attrs.key === 'prediction') {
      const sec = parseOptionalNumber(attrs.value)
      if (sec !== undefined && sec >= 0)
        estimatedSeconds = Math.round(sec)
    }
    else if (attrs.key === 'weight') {
      const weight = parseOptionalNumber(attrs.value)
      if (weight !== undefined && weight >= 0)
        totalWeight = Math.round(weight * 100) / 100
    }
    else if (attrs.key === 'index') {
      const plate = parseOptionalNumber(attrs.value)
      if (plate !== undefined && plate >= 1)
        resolvedPlateNumber = Math.round(plate)
    }
  }

  const filaments: SlicedFilamentUsage[] = []
  for (const match of selectedBlock.matchAll(/<filament\s([^>]*)>/gi)) {
    const attrs = parseXmlAttributes(match[1] ?? '')
    const rawId = parseOptionalNumber(attrs.id)
    const slotIndex = rawId !== undefined && rawId >= 1
      ? Math.round(rawId) - 1
      : filaments.length
    const usedMeters = parseOptionalNumber(attrs.used_m)
    const usedGrams = parseOptionalNumber(attrs.used_g)
    if (usedGrams !== undefined && usedGrams <= 0 && usedMeters !== undefined && usedMeters <= 0)
      continue
    filaments.push({
      slotIndex,
      ...(attrs.type
        ? { filamentType: attrs.type }
        : {}),
      ...(normalizeColor(attrs.color)
        ? {
            colorHex: normalizeColor(attrs.color),
          }
        : {}),
      ...(usedMeters !== undefined
        ? { usedMeters: Math.round(usedMeters * 100) / 100 }
        : {}),
      ...(usedGrams !== undefined
        ? { usedGrams: Math.round(usedGrams * 100) / 100 }
        : {}),
    })
  }

  const summedGrams = filaments.reduce((sum, item) => sum + (item.usedGrams ?? 0), 0)
  const summedMeters = filaments.reduce((sum, item) => sum + (item.usedMeters ?? 0), 0)

  return {
    plateNumber: resolvedPlateNumber,
    estimatedSeconds,
    filamentUsedGrams: totalWeight ?? (summedGrams > 0
      ? Math.round(summedGrams * 100) / 100
      : null),
    filamentUsedMeters: summedMeters > 0
      ? Math.round(summedMeters * 100) / 100
      : null,
    filaments,
  }
}

export function countGcodeLayers(gcode: string): number {
  let layerMarkers = 0
  const lines = gcode.split(/\r?\n/)
  for (const line of lines) {
    if (line.startsWith('; LAYER_CHANGE') || line.startsWith(';LAYER:'))
      layerMarkers += 1
  }
  if (layerMarkers > 0)
    return layerMarkers

  // Fallback for G-code without Bambu/Orca layer markers
  const zSet = new Set<string>()
  for (const line of lines) {
    if (!line.startsWith('G0 ') && !line.startsWith('G1 '))
      continue
    const zMatch = line.match(/\sZ(\d+(?:\.\d+)?)/)
    if (zMatch?.[1])
      zSet.add(zMatch[1])
  }
  return zSet.size
}

export function extractSlicedArtifacts(
  archiveBuffer: Uint8Array,
  preferredPlate = 1,
): ExtractedSlicedArtifacts {
  const entries = unzipSync(archiveBuffer)

  const gcodeNames = Object.keys(entries)
    .filter(name => /^Metadata\/plate_\d+\.gcode$/i.test(name))
    .sort((a, b) => a.localeCompare(b, undefined, { numeric: true }))

  const preferredGcodeName = `Metadata/plate_${preferredPlate}.gcode`
  const gcodeKey = entries[preferredGcodeName]
    ? preferredGcodeName
    : gcodeNames[0]

  if (!gcodeKey || !entries[gcodeKey])
    throw new Error('Sliced archive does not contain plate G-code')

  const gcode = strFromU8(entries[gcodeKey])
  const plateMatch = gcodeKey.match(/plate_(\d+)\.gcode$/i)
  const resolvedPlate = plateMatch?.[1]
    ? Number.parseInt(plateMatch[1], 10)
    : preferredPlate

  const sliceInfoBytes = entries['Metadata/slice_info.config']
  const baseSummary = sliceInfoBytes
    ? parseSliceInfoConfig(strFromU8(sliceInfoBytes), resolvedPlate)
    : {
        plateNumber: resolvedPlate,
        estimatedSeconds: null,
        filamentUsedGrams: null,
        filamentUsedMeters: null,
        filaments: [],
      }

  const totalLayerHeader = gcode.match(/;\s*total layer number:\s*(\d+)/i)
  const layerCount = totalLayerHeader?.[1]
    ? Number.parseInt(totalLayerHeader[1], 10)
    : countGcodeLayers(gcode)

  const thumbnailKey = `Metadata/plate_${resolvedPlate}.png`
  const fallbackThumbKey = Object.keys(entries).find(name => /^Metadata\/plate_\d+\.png$/i.test(name))
  const thumbnailPng = entries[thumbnailKey] ?? (fallbackThumbKey
    ? entries[fallbackThumbKey] ?? null
    : null)

  return {
    summary: {
      ...baseSummary,
      layerCount: layerCount > 0
        ? layerCount
        : null,
    },
    gcode,
    thumbnailPng,
  }
}
