import { describe, expect, it } from 'vitest'
import {
  formatCapacityKb,
  formatFileSize,
  getExtensionBadge,
  parsePlateNumber,
  sanitizeUploadFilename,
} from '../src/lib/printerFiles.js'

describe('printerFiles helpers', () => {
  it('sanitizes upload filenames and rejects unsupported extensions', () => {
    expect(sanitizeUploadFilename('3DBenchy_PLA_18m.3mf')).toBe('3DBenchy_PLA_18m.3mf')
    expect(sanitizeUploadFilename('Part_1 (PETG).gcode.3mf')).toBe('Part_1 (PETG).gcode.3mf')
    expect(sanitizeUploadFilename('C:\\fakepath\\Model #1?.gcode.3mf')).toBe('Model _1_.gcode.3mf')
    expect(sanitizeUploadFilename('..hidden..part.3mf')).toBe('hidden.part.3mf')
    expect(sanitizeUploadFilename('notes.txt')).toBe('')
    expect(sanitizeUploadFilename('model.stl')).toBe('')
    expect(sanitizeUploadFilename('.3mf')).toBe('')

    const longName = `${'a'.repeat(230)}.gcode.3mf`
    const truncated = sanitizeUploadFilename(longName)
    expect(truncated.length).toBeLessThanOrEqual(200)
    expect(truncated.endsWith('.gcode.3mf')).toBe(true)
  })

  it('validates plate numbers and formats sizes', () => {
    expect(parsePlateNumber('1')).toBe(1)
    expect(parsePlateNumber(32)).toBe(32)
    expect(parsePlateNumber('0')).toBeNull()
    expect(parsePlateNumber('33')).toBeNull()
    expect(parsePlateNumber('1.5')).toBeNull()

    expect(formatFileSize(0)).toBe('0 B')
    expect(formatFileSize(512)).toBe('512 B')
    expect(formatFileSize(2048)).toBe('2.0 KB')
    expect(formatFileSize(5 * 1024 * 1024)).toBe('5.0 MB')
    expect(formatCapacityKb(512 * 1024)).toBe('512 MB')
    expect(formatCapacityKb(2 * 1024 * 1024)).toBe('2.0 GB')
    expect(getExtensionBadge('test.gcode.3mf')).toBe('3MF')
  })
})
