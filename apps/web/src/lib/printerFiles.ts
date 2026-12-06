export type StorageSource = 'internal' | 'usb'

export interface PrinterFile {
  name: string
  path: string
  size: number
  modifiedAt: string
  storage: StorageSource
}

export const BUSY_OR_UNKNOWN_STATES: ReadonlySet<string> = new Set([
  'RUNNING',
  'PREPARE',
  'PAUSE',
  'UNKNOWN',
])

const PRINT_FILE_EXTENSION = /\.(?:3mf|gcode)$/i
const MAX_UPLOAD_FILENAME_LENGTH = 200

export function formatFileSize(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0)
    return '0 B'
  if (bytes < 1024)
    return `${Math.round(bytes)} B`
  const kb = bytes / 1024
  if (kb < 1024) {
    return `${kb < 10
      ? kb.toFixed(1)
      : Math.round(kb)} KB`
  }
  const mb = kb / 1024
  if (mb < 1024) {
    return `${mb < 10
      ? mb.toFixed(1)
      : Math.round(mb)} MB`
  }
  return `${(mb / 1024).toFixed(2)} GB`
}

export function formatCapacityKb(kb: number): string {
  if (!Number.isFinite(kb) || kb <= 0)
    return '0 MB'
  const mb = kb / 1024
  if (mb < 1024) {
    return `${mb < 10
      ? mb.toFixed(1)
      : Math.round(mb)} MB`
  }
  const gb = mb / 1024
  return `${gb.toFixed(1)} GB`
}

export function getExtensionBadge(filename: string): string {
  const dot = filename.lastIndexOf('.')
  return dot >= 0
    ? filename.slice(dot + 1).toUpperCase()
    : 'FILE'
}

export function parsePlateNumber(raw: string | number): number | null {
  const trimmed = String(raw).trim()
  if (!/^\d+$/.test(trimmed))
    return null
  const parsed = Number.parseInt(trimmed, 10)
  if (!Number.isSafeInteger(parsed) || parsed < 1 || parsed > 32)
    return null
  return parsed
}

export function sanitizeUploadFilename(rawName: string): string {
  const basename = rawName.split(/[/\\]/).pop() ?? ''
  let cleaned = ''
  for (let i = 0; i < basename.length; i += 1) {
    const code = basename.charCodeAt(i)
    const ch = basename[i]!
    if (code <= 0x1F || code === 0x7F || /[\\?#:"<>|%@]/.test(ch))
      cleaned += '_'
    else
      cleaned += ch
  }

  cleaned = cleaned
    .replace(/\.{2,}/g, '.')
    .replace(/^\.+/, '')
    .trim()

  if (!PRINT_FILE_EXTENSION.test(cleaned))
    return ''

  if (cleaned.length > MAX_UPLOAD_FILENAME_LENGTH) {
    const lower = cleaned.toLowerCase()
    const ext = lower.endsWith('.gcode.3mf')
      ? cleaned.slice(-'.gcode.3mf'.length)
      : cleaned.slice(cleaned.lastIndexOf('.'))
    const maxStemLen = MAX_UPLOAD_FILENAME_LENGTH - ext.length
    const stem = cleaned.slice(0, maxStemLen).replace(/\.+$/g, '').trim()
    cleaned = `${stem}${ext}`
  }

  return cleaned
}
