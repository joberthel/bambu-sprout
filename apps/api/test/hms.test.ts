import { describe, expect, it } from 'vitest'
import { formatHmsId, inferHmsSeverity, resolveHmsEntries } from '../src/hms.js'

describe('hms', () => {
  it('formats attr and code into Bambu HMS hex notation', () => {
    expect(formatHmsId({ attr: 0x07002000, code: 0x00020001 })).toBe('0700-2000-0002-0001')
  })

  it('resolves known catalog entries and falls back for unknown alerts', () => {
    const resolved = resolveHmsEntries([
      { attr: 0x07002000, code: 0x00020001 },
      { attr: 0x01000001, code: 0x00030009 },
    ])

    expect(resolved[0]).toMatchObject({
      id: '0700-2000-0002-0001',
      severity: 'warning',
      message: 'AMS filament ran out or failed to feed.',
    })
    expect(resolved[1]).toMatchObject({
      id: '0100-0001-0003-0009',
      severity: 'error',
      message: 'Unknown HMS alert (0100-0001-0003-0009)',
    })
  })

  it('infers severity levels from upper code bytes', () => {
    expect(inferHmsSeverity(0x00010000)).toBe('info')
    expect(inferHmsSeverity(0x00020000)).toBe('warning')
    expect(inferHmsSeverity(0x00030000)).toBe('error')
    expect(inferHmsSeverity(0x00040000)).toBe('fatal')
  })
})
