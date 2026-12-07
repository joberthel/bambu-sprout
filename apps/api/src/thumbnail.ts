import { Buffer } from 'node:buffer'
import { unzipSync } from 'fflate'

/** Valid 1x1 PNG image used for mock-mode .3mf thumbnail responses. */
export const MOCK_THUMBNAIL_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
  'base64',
)

const DEFAULT_MAX_CACHE_ENTRIES = 50
export const MAX_ARCHIVE_BYTES = 100 * 1024 * 1024
export const MAX_THUMBNAIL_BYTES = 5 * 1024 * 1024
const PLATE_THUMBNAIL_RE = /^metadata\/plate_[^/]+\.png$/

function normalizeArchiveEntryName(name: string): string {
  return name.replace(/^\/+/, '').replace(/^\.\//, '').toLowerCase()
}

function isThumbnailCandidate(name: string): boolean {
  const normalized = normalizeArchiveEntryName(name)
  return normalized === 'metadata/plate_1.png'
    || normalized === 'metadata/top_1.png'
    || PLATE_THUMBNAIL_RE.test(normalized)
}

/**
 * Extracts the embedded plate thumbnail PNG from a `.3mf` / `.gcode.3mf` ZIP archive.
 * Preference order: `Metadata/plate_1.png`, `Metadata/top_1.png`, then the first `Metadata/plate_*.png`.
 */
export function extractThreeMfThumbnail(archiveBytes: Uint8Array): Buffer | null {
  if (archiveBytes.length === 0 || archiveBytes.length > MAX_ARCHIVE_BYTES)
    return null

  let entries: Record<string, Uint8Array>
  try {
    entries = unzipSync(archiveBytes, {
      filter: file => isThumbnailCandidate(file.name) && file.originalSize <= MAX_THUMBNAIL_BYTES,
    })
  }
  catch {
    return null
  }

  const byNormalizedName = new Map<string, Uint8Array>()
  for (const [rawName, data] of Object.entries(entries)) {
    if (data.length === 0 || data.length > MAX_THUMBNAIL_BYTES)
      continue
    const normalized = normalizeArchiveEntryName(rawName)
    if (!byNormalizedName.has(normalized))
      byNormalizedName.set(normalized, data)
  }

  const plate1 = byNormalizedName.get('metadata/plate_1.png')
  if (plate1)
    return Buffer.from(plate1)

  const top1 = byNormalizedName.get('metadata/top_1.png')
  if (top1)
    return Buffer.from(top1)

  const fallbackKey = [
    ...byNormalizedName.keys(),
  ]
    .filter(name => PLATE_THUMBNAIL_RE.test(name))
    .sort((a, b) => a.localeCompare(b, undefined, { numeric: true }))[0]

  if (!fallbackKey)
    return null

  const fallback = byNormalizedName.get(fallbackKey)
  return fallback
    ? Buffer.from(fallback)
    : null
}

/** Bounded in-memory LRU cache for extracted thumbnail PNG buffers. */
export class ThumbnailCache {
  private readonly maxEntries: number
  private readonly entries = new Map<string, Buffer>()

  constructor(maxEntries = DEFAULT_MAX_CACHE_ENTRIES) {
    this.maxEntries = Math.max(1, maxEntries)
  }

  get(key: string): Buffer | null {
    const hit = this.entries.get(key)
    if (!hit)
      return null
    this.entries.delete(key)
    this.entries.set(key, hit)
    return hit
  }

  set(key: string, value: Buffer): void {
    if (this.entries.has(key)) {
      this.entries.delete(key)
    }
    else if (this.entries.size >= this.maxEntries) {
      const oldestKey = this.entries.keys().next().value
      if (oldestKey !== undefined)
        this.entries.delete(oldestKey)
    }
    this.entries.set(key, value)
  }

  get size(): number {
    return this.entries.size
  }

  clear(): void {
    this.entries.clear()
  }
}
