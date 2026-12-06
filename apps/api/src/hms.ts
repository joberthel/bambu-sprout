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
}

export const HMS_CATALOG: Record<string, { severity: HmsSeverity, message: string }> = {
  '0300-0100-0001-0001': {
    severity: 'error',
    message: 'Heatbed temperature sensor anomaly detected.',
  },
  '0300-0200-0001-0001': {
    severity: 'error',
    message: 'Nozzle temperature abnormal or heating failed.',
  },
  '0300-4000-0002-0001': {
    severity: 'warning',
    message: 'Front cover fell off or is not properly seated.',
  },
  '0500-0500-0001-0007': {
    severity: 'warning',
    message: 'MQTT command rejected or printer is busy.',
  },
  '0700-2000-0002-0001': {
    severity: 'warning',
    message: 'AMS filament ran out or failed to feed.',
  },
  '0700-2000-0002-0004': {
    severity: 'warning',
    message: 'AMS assist motor overloaded; check filament tangle.',
  },
  '0C00-0300-0002-0002': {
    severity: 'warning',
    message: 'First layer inspection detected a potential print defect.',
  },
}

function toHexGroup(value: number): [string, string] {
  const hex = (value >>> 0).toString(16).toUpperCase().padStart(8, '0')
  return [
    hex.slice(0, 4),
    hex.slice(4, 8),
  ]
}

export function formatHmsId(entry: HmsRawEntry): string {
  const [a1, a2] = toHexGroup(entry.attr)
  const [c1, c2] = toHexGroup(entry.code)
  return `${a1}-${a2}-${c1}-${c2}`
}

export function inferHmsSeverity(code: number): HmsSeverity {
  const level = (code >>> 16) & 0xFFFF
  if (level >= 4)
    return 'fatal'
  if (level === 3)
    return 'error'
  if (level === 2)
    return 'warning'
  return 'info'
}

export function resolveHmsEntries(entries: HmsRawEntry[]): HmsResolvedEntry[] {
  return entries.map((entry) => {
    const id = formatHmsId(entry)
    const known = HMS_CATALOG[id]
    return {
      id,
      attr: entry.attr,
      code: entry.code,
      severity: known?.severity ?? inferHmsSeverity(entry.code),
      message: known?.message ?? `Unknown HMS alert (${id})`,
    }
  })
}
