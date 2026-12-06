export type HmsSeverity = 'info' | 'warning' | 'error' | 'fatal'

export interface HmsRawEntry {
  attr: number
  code: number
}

export interface HmsResolvedEntry {
  id: string
  attr: number
  code: number
  severity: HmsSeverity
  message: string
  wikiUrl: string
}

const HMS_WIKI_BASE_URL = 'https://wiki.bambulab.com/en/x1/troubleshooting/hmscode'

export const HMS_CATALOG: Record<string, { severity: HmsSeverity, message: string }> = {
  // Heatbed temperature sensor & heating anomalies
  '0300-0100-0001-0001': {
    severity: 'error',
    message: 'Heatbed temperature sensor anomaly detected.',
  },
  '0300-0100-0001-0002': {
    severity: 'error',
    message: 'Heatbed temperature sensor short circuit detected.',
  },
  '0300-0100-0001-0003': {
    severity: 'error',
    message: 'Heatbed temperature sensor open circuit detected.',
  },
  '0300-0100-0001-0004': {
    severity: 'error',
    message: 'Heatbed failed to reach target temperature; heating abnormal.',
  },
  '0300-0100-0001-0006': {
    severity: 'fatal',
    message: 'Heatbed over-temperature protection triggered.',
  },

  // Nozzle temperature, heating, thermistor & clog anomalies
  '0300-0200-0001-0001': {
    severity: 'error',
    message: 'Nozzle temperature abnormal or heating failed.',
  },
  '0300-0200-0001-0002': {
    severity: 'error',
    message: 'Nozzle temperature sensor short circuit detected.',
  },
  '0300-0200-0001-0003': {
    severity: 'error',
    message: 'Nozzle thermistor open circuit detected; check toolhead connector.',
  },
  '0300-0200-0001-0004': {
    severity: 'error',
    message: 'Nozzle failed to heat up; check heater and thermistor wiring.',
  },
  '0300-0200-0001-0006': {
    severity: 'fatal',
    message: 'Nozzle over-temperature protection triggered.',
  },
  '0300-0200-0002-0001': {
    severity: 'warning',
    message: 'Nozzle temperature fluctuates abnormally; inspect silicone sock and thermistor.',
  },
  '0300-1200-0002-0001': {
    severity: 'warning',
    message: 'Possible nozzle clog or excessive extrusion resistance detected.',
  },

  // Hotend, part cooling, auxiliary & chamber fan speed anomalies
  '0300-0300-0001-0001': {
    severity: 'error',
    message: 'Hotend cooling fan speed is abnormal; check fan blades and connector.',
  },
  '0300-0300-0001-0002': {
    severity: 'warning',
    message: 'Part cooling fan speed is abnormal.',
  },
  '0300-0300-0002-0001': {
    severity: 'warning',
    message: 'Auxiliary part cooling fan speed is abnormal.',
  },
  '0300-0300-0002-0002': {
    severity: 'warning',
    message: 'Chamber exhaust fan speed is abnormal.',
  },

  // Bed leveling, homing & Z-axis force sensor anomalies
  '0300-0800-0001-0001': {
    severity: 'error',
    message: 'Heatbed Z-axis force sensor anomaly detected during probing.',
  },
  '0300-0D00-0001-0001': {
    severity: 'error',
    message: 'Z-axis homing failed; check bed obstructions and lead screws.',
  },
  '0300-0D00-0001-0003': {
    severity: 'error',
    message: 'XY-axis homing failed; check toolhead movement and belts.',
  },
  '0300-0E00-0001-0001': {
    severity: 'error',
    message: 'Auto bed leveling failed; verify build plate placement and clean nozzle.',
  },
  '0300-1000-0002-0001': {
    severity: 'warning',
    message: 'Heatbed homing sensitivity abnormal; ensure build plate is seated flat.',
  },

  // Filament cutter stuck / failed to cut
  '0300-0C00-0001-0001': {
    severity: 'error',
    message: 'Filament cutter is stuck; inspect cutter lever and blade.',
  },
  '0700-4000-0002-0001': {
    severity: 'warning',
    message: 'Failed to cut filament; check the filament cutter mechanism.',
  },

  // Front cover & chamber door
  '0300-4000-0002-0001': {
    severity: 'warning',
    message: 'Front cover fell off or is not properly seated.',
  },
  '0300-1200-0002-0002': {
    severity: 'warning',
    message: 'Toolhead front cover detached; reattach cover before resuming.',
  },
  '0300-4000-0002-0002': {
    severity: 'warning',
    message: 'Chamber front door is open during print.',
  },
  '0500-0300-0002-0001': {
    severity: 'warning',
    message: 'Chamber door opened; close door to maintain stable chamber temperature.',
  },

  // MQTT, MicroSD card & storage alerts
  '0500-0100-0002-0001': {
    severity: 'warning',
    message: 'MicroSD card not detected or read/write error occurred.',
  },
  '0500-0100-0002-0002': {
    severity: 'warning',
    message: 'MicroSD card storage is nearly full; free space for prints and timelapses.',
  },
  '0500-0400-0002-0001': {
    severity: 'warning',
    message: 'Internal printer storage space is running low.',
  },
  '0500-0500-0001-0007': {
    severity: 'warning',
    message: 'MQTT command rejected or printer is busy.',
  },

  // AMS filament feed, runout, tangle, pullback & assist motor alerts
  '0700-0100-0002-0001': {
    severity: 'warning',
    message: 'AMS slot filament has run out; load a replacement spool.',
  },
  '0700-2000-0002-0001': {
    severity: 'warning',
    message: 'AMS filament ran out or failed to feed.',
  },
  '0700-2000-0002-0002': {
    severity: 'warning',
    message: 'AMS failed to pull back filament; check PTFE tube and spool.',
  },
  '0700-2000-0002-0003': {
    severity: 'warning',
    message: 'AMS failed to feed filament into the toolhead extruder.',
  },
  '0700-2000-0002-0004': {
    severity: 'warning',
    message: 'AMS assist motor overloaded; check filament tangle.',
  },
  '0700-2000-0002-0005': {
    severity: 'warning',
    message: 'AMS filament slot is tangled or jammed.',
  },
  '0700-4500-0002-0001': {
    severity: 'warning',
    message: 'AMS failed to unload filament from the extruder.',
  },
  '0700-8000-0002-0001': {
    severity: 'warning',
    message: 'AMS communication or filament hub sensor anomaly detected.',
  },

  // First-layer, spaghetti & build plate inspection warnings
  '0C00-0300-0002-0001': {
    severity: 'warning',
    message: 'Possible spaghetti or print failure detected by camera inspection.',
  },
  '0C00-0300-0002-0002': {
    severity: 'warning',
    message: 'First layer inspection detected a potential print defect.',
  },
  '0C00-0300-0002-0004': {
    severity: 'warning',
    message: 'Build plate localization marker not detected or plate mismatched.',
  },
  '0C00-0300-0003-0001': {
    severity: 'info',
    message: 'Build plate inspection skipped due to insufficient lighting.',
  },
}

function toHexGroup(value: number): [string, string] {
  const hex = (value >>> 0).toString(16).toUpperCase().padStart(8, '0')
  return [
    hex.slice(0, 4),
    hex.slice(4, 8),
  ]
}

export function buildHmsWikiUrl(id: string): string {
  const normalized = id.trim().toUpperCase().replaceAll('-', '_')
  return `${HMS_WIKI_BASE_URL}/${encodeURIComponent(normalized)}`
}

export function formatHmsId(entry: HmsRawEntry): string {
  const [a1, a2] = toHexGroup(entry.attr)
  const [c1, c2] = toHexGroup(entry.code)
  return `${a1}-${a2}-${c1}-${c2}`
}

export function inferHmsSeverity(code: number): HmsSeverity {
  const level = (code >>> 16) & 0xFFFF
  if (level === 1)
    return 'fatal'
  if (level === 2)
    return 'error'
  if (level === 3)
    return 'warning'
  return 'info'
}

function isValidUint32(value: unknown): value is number {
  return typeof value === 'number'
    && Number.isInteger(value)
    && value >= 0
    && value <= 0xFFFFFFFF
}

function isValidHmsRawEntry(entry: unknown): entry is HmsRawEntry {
  if (typeof entry !== 'object' || entry === null)
    return false
  if (!('attr' in entry) || !('code' in entry))
    return false
  return isValidUint32(entry.attr) && isValidUint32(entry.code)
}

export function resolveHmsEntries(entries: readonly unknown[]): HmsResolvedEntry[] {
  const resolved: HmsResolvedEntry[] = []
  for (const entry of entries) {
    if (!isValidHmsRawEntry(entry))
      continue
    const id = formatHmsId(entry)
    const known = HMS_CATALOG[id]
    resolved.push({
      id,
      attr: entry.attr,
      code: entry.code,
      severity: known?.severity ?? inferHmsSeverity(entry.code),
      message: known?.message ?? `Unknown HMS alert (${id})`,
      wikiUrl: buildHmsWikiUrl(id),
    })
  }
  return resolved
}
