import { describe, expect, it } from 'vitest'
import {
  buildHmsWikiUrl,
  formatHmsId,
  HMS_CATALOG,
  inferHmsSeverity,
  resolveHmsEntries,
} from '../src/hms.js'

describe('hms', () => {
  it('formats attr and code into Bambu HMS hex notation', () => {
    expect(formatHmsId({ attr: 0x07002000, code: 0x00020001 })).toBe('0700-2000-0002-0001')
    expect(formatHmsId({ attr: 0x0C000300, code: 0x00020002 })).toBe('0C00-0300-0002-0002')
  })

  it('builds Bambu Wiki troubleshooting URLs using underscored and encoded HMS codes', () => {
    expect(buildHmsWikiUrl('0300-0100-0001-0001')).toBe(
      'https://wiki.bambulab.com/en/x1/troubleshooting/hmscode/0300_0100_0001_0001',
    )
    expect(buildHmsWikiUrl(' 0c00-0300-0002-0002 ')).toBe(
      'https://wiki.bambulab.com/en/x1/troubleshooting/hmscode/0C00_0300_0002_0002',
    )
    expect(buildHmsWikiUrl('0300-0100/../../evil?x=1#y')).toBe(
      'https://wiki.bambulab.com/en/x1/troubleshooting/hmscode/0300_0100%2F..%2F..%2FEVIL%3FX%3D1%23Y',
    )
  })

  it('resolves known catalog entries across all P2S and AMS alert categories with Wiki URLs', () => {
    const samples = [
      // Heatbed
      {
        attr: 0x03000100,
        code: 0x00010001,
        expectedId: '0300-0100-0001-0001',
        expectedSeverity: 'error',
        match: /heatbed/i,
      },
      {
        attr: 0x03000100,
        code: 0x00010006,
        expectedId: '0300-0100-0001-0006',
        expectedSeverity: 'fatal',
        match: /over-temperature/i,
      },
      // Nozzle & clog
      {
        attr: 0x03000200,
        code: 0x00010003,
        expectedId: '0300-0200-0001-0003',
        expectedSeverity: 'error',
        match: /thermistor/i,
      },
      {
        attr: 0x03001200,
        code: 0x00020001,
        expectedId: '0300-1200-0002-0001',
        expectedSeverity: 'warning',
        match: /clog/i,
      },
      // Fans
      {
        attr: 0x03000300,
        code: 0x00010001,
        expectedId: '0300-0300-0001-0001',
        expectedSeverity: 'error',
        match: /hotend cooling fan/i,
      },
      {
        attr: 0x03000300,
        code: 0x00010002,
        expectedId: '0300-0300-0001-0002',
        expectedSeverity: 'warning',
        match: /part cooling fan/i,
      },
      // Leveling / homing / Z force sensor
      {
        attr: 0x03000800,
        code: 0x00010001,
        expectedId: '0300-0800-0001-0001',
        expectedSeverity: 'error',
        match: /force sensor/i,
      },
      {
        attr: 0x03000E00,
        code: 0x00010001,
        expectedId: '0300-0E00-0001-0001',
        expectedSeverity: 'error',
        match: /bed leveling/i,
      },
      // Cutter
      {
        attr: 0x03000C00,
        code: 0x00010001,
        expectedId: '0300-0C00-0001-0001',
        expectedSeverity: 'error',
        match: /cutter/i,
      },
      {
        attr: 0x07004000,
        code: 0x00020001,
        expectedId: '0700-4000-0002-0001',
        expectedSeverity: 'warning',
        match: /cut filament/i,
      },
      // Front cover & chamber door
      {
        attr: 0x03004000,
        code: 0x00020001,
        expectedId: '0300-4000-0002-0001',
        expectedSeverity: 'warning',
        match: /front cover/i,
      },
      {
        attr: 0x03004000,
        code: 0x00020002,
        expectedId: '0300-4000-0002-0002',
        expectedSeverity: 'warning',
        match: /door/i,
      },
      // AMS
      {
        attr: 0x07002000,
        code: 0x00020001,
        expectedId: '0700-2000-0002-0001',
        expectedSeverity: 'warning',
        match: /ams filament ran out/i,
      },
      {
        attr: 0x07002000,
        code: 0x00020002,
        expectedId: '0700-2000-0002-0002',
        expectedSeverity: 'warning',
        match: /pull back/i,
      },
      {
        attr: 0x07002000,
        code: 0x00020004,
        expectedId: '0700-2000-0002-0004',
        expectedSeverity: 'warning',
        match: /assist motor/i,
      },
      {
        attr: 0x07002000,
        code: 0x00020005,
        expectedId: '0700-2000-0002-0005',
        expectedSeverity: 'warning',
        match: /tangled/i,
      },
      // First-layer / spaghetti / build plate
      {
        attr: 0x0C000300,
        code: 0x00020001,
        expectedId: '0C00-0300-0002-0001',
        expectedSeverity: 'warning',
        match: /spaghetti/i,
      },
      {
        attr: 0x0C000300,
        code: 0x00020002,
        expectedId: '0C00-0300-0002-0002',
        expectedSeverity: 'warning',
        match: /first layer/i,
      },
      {
        attr: 0x0C000300,
        code: 0x00030001,
        expectedId: '0C00-0300-0003-0001',
        expectedSeverity: 'info',
        match: /build plate inspection/i,
      },
      // MQTT / Internal Storage
      {
        attr: 0x05000100,
        code: 0x00020001,
        expectedId: '0500-0100-0002-0001',
        expectedSeverity: 'warning',
        match: /internal storage/i,
      },
      {
        attr: 0x05000500,
        code: 0x00010007,
        expectedId: '0500-0500-0001-0007',
        expectedSeverity: 'warning',
        match: /mqtt/i,
      },
    ] as const

    const resolved = resolveHmsEntries(samples.map(({ attr, code }) => ({ attr, code })))
    expect(resolved).toHaveLength(samples.length)

    for (const [index, sample] of samples.entries()) {
      const entry = resolved[index]
      expect(entry).toMatchObject({
        id: sample.expectedId,
        attr: sample.attr,
        code: sample.code,
        severity: sample.expectedSeverity,
        wikiUrl: buildHmsWikiUrl(sample.expectedId),
      })
      expect(entry?.message).toMatch(sample.match)
    }

    // Ensure every catalog key follows the 4x4 uppercase hex format
    for (const [id, meta] of Object.entries(HMS_CATALOG)) {
      expect(id).toMatch(/^[0-9A-F]{4}-[0-9A-F]{4}-[0-9A-F]{4}-[0-9A-F]{4}$/)
      expect(meta.message.length).toBeGreaterThan(5)
    }
  })

  it('falls back gracefully for unknown alerts with inferred severity and Wiki URL', () => {
    const resolved = resolveHmsEntries([
      { attr: 0x01000001, code: 0x00010009 },
      { attr: 0x01000002, code: 0x00020009 },
      { attr: 0x01000003, code: 0x00030009 },
      { attr: 0x01000004, code: 0x00040009 },
    ])

    expect(resolved).toEqual([
      {
        id: '0100-0001-0001-0009',
        attr: 0x01000001,
        code: 0x00010009,
        severity: 'fatal',
        message: 'Unknown HMS alert (0100-0001-0001-0009)',
        wikiUrl: 'https://wiki.bambulab.com/en/x1/troubleshooting/hmscode/0100_0001_0001_0009',
      },
      {
        id: '0100-0002-0002-0009',
        attr: 0x01000002,
        code: 0x00020009,
        severity: 'error',
        message: 'Unknown HMS alert (0100-0002-0002-0009)',
        wikiUrl: 'https://wiki.bambulab.com/en/x1/troubleshooting/hmscode/0100_0002_0002_0009',
      },
      {
        id: '0100-0003-0003-0009',
        attr: 0x01000003,
        code: 0x00030009,
        severity: 'warning',
        message: 'Unknown HMS alert (0100-0003-0003-0009)',
        wikiUrl: 'https://wiki.bambulab.com/en/x1/troubleshooting/hmscode/0100_0003_0003_0009',
      },
      {
        id: '0100-0004-0004-0009',
        attr: 0x01000004,
        code: 0x00040009,
        severity: 'info',
        message: 'Unknown HMS alert (0100-0004-0004-0009)',
        wikiUrl: 'https://wiki.bambulab.com/en/x1/troubleshooting/hmscode/0100_0004_0004_0009',
      },
    ])
  })

  it('infers severity levels from upper code bytes following Bambu HMS protocol', () => {
    expect(inferHmsSeverity(0x00000000)).toBe('info')
    expect(inferHmsSeverity(0x00010000)).toBe('fatal')
    expect(inferHmsSeverity(0x00020000)).toBe('error')
    expect(inferHmsSeverity(0x00030000)).toBe('warning')
    expect(inferHmsSeverity(0x00040000)).toBe('info')
    expect(inferHmsSeverity(0x00050000)).toBe('info')
  })

  it('safely filters malformed, non-integer, or out-of-range uint32 HMS entries without throwing', () => {
    const resolved = resolveHmsEntries([
      null,
      undefined,
      'invalid',
      42,
      [],
      {},
      { attr: 0x03000100 },
      { code: 0x00010001 },
      { attr: '03000100', code: 0x00010001 },
      { attr: 0x03000100, code: '00010001' },
      { attr: Number.NaN, code: 0x00010001 },
      { attr: 0x03000100, code: Number.POSITIVE_INFINITY },
      { attr: Number.NEGATIVE_INFINITY, code: 0x00010001 },
      { attr: -1, code: 0x00010001 },
      { attr: 0x03000100, code: -1 },
      { attr: 1.5, code: 0x00010001 },
      { attr: 0x03000100, code: 2.25 },
      { attr: 0x100000000, code: 0x00010001 },
      { attr: 0x03000100, code: 0x100000000 },
      { attr: 0x07002000, code: 0x00020001 },
    ])

    expect(resolved).toEqual([
      {
        id: '0700-2000-0002-0001',
        attr: 0x07002000,
        code: 0x00020001,
        severity: 'warning',
        message: 'AMS filament ran out or failed to feed.',
        wikiUrl: 'https://wiki.bambulab.com/en/x1/troubleshooting/hmscode/0700_2000_0002_0001',
      },
    ])
  })
})
