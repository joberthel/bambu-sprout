import type { FtpsLike } from '../src/server.js'
import { Buffer } from 'node:buffer'
import { Readable } from 'node:stream'
import { strToU8, zipSync } from 'fflate'
import { describe, expect, it, vi } from 'vitest'
import { FtpsNotFoundError } from '../src/ftps.js'
import { MockBambuBridge, MockStorageClient } from '../src/mock.js'
import { buildServer } from '../src/server.js'
import { extractThreeMfThumbnail, MAX_ARCHIVE_BYTES, MAX_THUMBNAIL_BYTES, MOCK_THUMBNAIL_PNG, ThumbnailCache } from '../src/thumbnail.js'

const PNG_MAGIC = Buffer.from([0x89, 0x50, 0x4E, 0x47])

function makeBridge() {
  return new MockBambuBridge({ tickIntervalMs: 60_000 })
}

describe('extractThreeMfThumbnail', () => {
  it('prefers Metadata/plate_1.png over top_1.png and plate_2.png', () => {
    const plate1 = Buffer.from('plate-1-bytes')
    const top1 = Buffer.from('top-1-bytes')
    const plate2 = Buffer.from('plate-2-bytes')
    const archive = zipSync({
      'Metadata/top_1.png': top1,
      'Metadata/plate_2.png': plate2,
      'Metadata/plate_1.png': plate1,
      'Metadata/plate_1.gcode': strToU8('G28\n'),
    })

    expect(extractThreeMfThumbnail(archive)).toEqual(plate1)
  })

  it('falls back to Metadata/top_1.png and then Metadata/plate_*.png', () => {
    const top1 = Buffer.from('top-1-bytes')
    const plate2 = Buffer.from('plate-2-bytes')

    const withTop = zipSync({
      'Metadata/plate_2.png': plate2,
      'Metadata/top_1.png': top1,
    })
    expect(extractThreeMfThumbnail(withTop)).toEqual(top1)

    const withPlate2Only = zipSync({
      'Metadata/plate_10.png': Buffer.from('plate-10'),
      'Metadata/plate_2.png': plate2,
    })
    expect(extractThreeMfThumbnail(withPlate2Only)).toEqual(plate2)
  })

  it('returns null for archives without thumbnails or invalid bytes', () => {
    const emptyThreeMf = zipSync({
      '3D/3dmodel.model': strToU8('<model />'),
    })
    expect(extractThreeMfThumbnail(emptyThreeMf)).toBeNull()
    expect(extractThreeMfThumbnail(Buffer.from('not-a-zip'))).toBeNull()
    expect(extractThreeMfThumbnail(Buffer.alloc(0))).toBeNull()
  })

  it('rejects oversized thumbnail entries and oversized archives', () => {
    const oversizedEntryArchive = zipSync({
      'Metadata/plate_1.png': Buffer.alloc(MAX_THUMBNAIL_BYTES + 1, 0x41),
    })
    expect(extractThreeMfThumbnail(oversizedEntryArchive)).toBeNull()

    const oversizedArchive = new Uint8Array(MAX_ARCHIVE_BYTES + 1)
    expect(extractThreeMfThumbnail(oversizedArchive)).toBeNull()
  })
})

describe('thumbnailCache', () => {
  it('evicts the least recently used entry when full', () => {
    const cache = new ThumbnailCache(2)
    cache.set('a', Buffer.from('1'))
    cache.set('b', Buffer.from('2'))
    // Touch 'a' so 'b' becomes LRU
    expect(cache.get('a')).toEqual(Buffer.from('1'))
    cache.set('c', Buffer.from('3'))

    expect(cache.size).toBe(2)
    expect(cache.get('b')).toBeNull()
    expect(cache.get('a')).toEqual(Buffer.from('1'))
    expect(cache.get('c')).toEqual(Buffer.from('3'))
  })
})

describe('gET /api/printer/files/thumbnail', () => {
  it('extracts and caches thumbnail from .3mf and .gcode.3mf files', async () => {
    const archiveBytes = Buffer.from(
      zipSync({
        'Metadata/plate_1.png': MOCK_THUMBNAIL_PNG,
      }),
    )

    const downloadPrintFile = vi.fn().mockResolvedValue(archiveBytes)
    const ftps: FtpsLike = {
      listPrintFiles: vi.fn().mockResolvedValue([]),
      listTimelapses: vi.fn().mockResolvedValue([]),
      streamTimelapse: vi.fn().mockImplementation(async () => Readable.from([])),
      downloadPrintFile,
    }

    const app = await buildServer({
      bridge: makeBridge(),
      ftps,
      go2rtcUrl: 'http://127.0.0.1:1984',
    })

    const first = await app.inject({
      method: 'GET',
      url: '/api/printer/files/thumbnail?path=%2Fcache%2Fbenchy.gcode.3mf&storage=usb',
    })
    expect(first.statusCode).toBe(200)
    expect(first.headers['content-type']).toBe('image/png')
    expect(first.headers['cache-control']).toBe('private, max-age=300')
    expect(first.rawPayload).toEqual(MOCK_THUMBNAIL_PNG)
    expect(downloadPrintFile).toHaveBeenCalledTimes(1)
    expect(downloadPrintFile).toHaveBeenCalledWith('cache/benchy.gcode.3mf', { storage: 'usb' })

    // Second call should be served from in-memory cache
    const second = await app.inject({
      method: 'GET',
      url: '/api/printer/files/thumbnail?path=%2Fcache%2Fbenchy.gcode.3mf&storage=usb',
    })
    expect(second.statusCode).toBe(200)
    expect(second.rawPayload).toEqual(MOCK_THUMBNAIL_PNG)
    expect(downloadPrintFile).toHaveBeenCalledTimes(1)

    await app.close()
  })

  it('returns 404 for .gcode files without downloading', async () => {
    const downloadPrintFile = vi.fn()
    const ftps: FtpsLike = {
      listPrintFiles: vi.fn().mockResolvedValue([]),
      listTimelapses: vi.fn().mockResolvedValue([]),
      streamTimelapse: vi.fn().mockImplementation(async () => Readable.from([])),
      downloadPrintFile,
    }

    const app = await buildServer({
      bridge: makeBridge(),
      ftps,
      go2rtcUrl: 'http://127.0.0.1:1984',
    })

    const res = await app.inject({
      method: 'GET',
      url: '/api/printer/files/thumbnail?path=%2Fmodel%2FCalibration_Cube.gcode&storage=usb',
    })
    expect(res.statusCode).toBe(404)
    expect(downloadPrintFile).not.toHaveBeenCalled()

    await app.close()
  })

  it('returns 404 when .3mf has no thumbnail or file is missing', async () => {
    const noThumbArchive = Buffer.from(zipSync({
      '3D/3dmodel.model': strToU8('<model />'),
    }))
    const downloadPrintFile = vi.fn()
      .mockResolvedValueOnce(noThumbArchive)
      .mockRejectedValueOnce(new FtpsNotFoundError('/missing.3mf'))

    const ftps: FtpsLike = {
      listPrintFiles: vi.fn().mockResolvedValue([]),
      listTimelapses: vi.fn().mockResolvedValue([]),
      streamTimelapse: vi.fn().mockImplementation(async () => Readable.from([])),
      downloadPrintFile,
    }

    const app = await buildServer({
      bridge: makeBridge(),
      ftps,
      go2rtcUrl: 'http://127.0.0.1:1984',
    })

    const noThumbRes = await app.inject({
      method: 'GET',
      url: '/api/printer/files/thumbnail?path=%2Fnothumb.3mf&storage=usb',
    })
    expect(noThumbRes.statusCode).toBe(404)

    const missingRes = await app.inject({
      method: 'GET',
      url: '/api/printer/files/thumbnail?path=%2Fmissing.3mf&storage=usb',
    })
    expect(missingRes.statusCode).toBe(404)

    await app.close()
  })

  it('rejects path traversal and invalid query parameters with 400', async () => {
    const downloadPrintFile = vi.fn()
    const ftps: FtpsLike = {
      listPrintFiles: vi.fn().mockResolvedValue([]),
      listTimelapses: vi.fn().mockResolvedValue([]),
      streamTimelapse: vi.fn().mockImplementation(async () => Readable.from([])),
      downloadPrintFile,
    }

    const app = await buildServer({
      bridge: makeBridge(),
      ftps,
      go2rtcUrl: 'http://127.0.0.1:1984',
    })

    const invalidUrls = [
      '/api/printer/files/thumbnail',
      '/api/printer/files/thumbnail?path=../secret.3mf',
      '/api/printer/files/thumbnail?path=%2Fcache%2F..%2Fsecret.3mf',
      '/api/printer/files/thumbnail?path=%2F.hidden.3mf',
      '/api/printer/files/thumbnail?path=%2Fbenchy.3mf&storage=sd',
      '/api/printer/files/thumbnail?path=%2Fetc%2Fpasswd',
    ]

    for (const url of invalidUrls) {
      const res = await app.inject({ method: 'GET', url })
      expect(res.statusCode).toBe(400)
    }
    expect(downloadPrintFile).not.toHaveBeenCalled()

    await app.close()
  })

  it('serves a valid PNG in mock mode for .3mf files and 404 for .gcode', async () => {
    const storage = new MockStorageClient()
    const app = await buildServer({
      bridge: makeBridge(),
      storage,
      mock: true,
      go2rtcUrl: 'http://127.0.0.1:1984',
    })

    const usbThreeMf = await app.inject({
      method: 'GET',
      url: '/api/printer/files/thumbnail?path=%2F3DBenchy_PLA_18m.3mf&storage=usb',
    })
    expect(usbThreeMf.statusCode).toBe(200)
    expect(usbThreeMf.headers['content-type']).toBe('image/png')
    expect(usbThreeMf.rawPayload.subarray(0, 4)).toEqual(PNG_MAGIC)

    const internalThreeMf = await app.inject({
      method: 'GET',
      url: '/api/printer/files/thumbnail?path=%2Fuserdata%2Fmodel%2Fbbl%2Fbbl-n7%2FBed_Scraper.gcode.3mf&storage=internal',
    })
    expect(internalThreeMf.statusCode).toBe(200)
    expect(internalThreeMf.rawPayload.subarray(0, 4)).toEqual(PNG_MAGIC)

    const gcodeRes = await app.inject({
      method: 'GET',
      url: '/api/printer/files/thumbnail?path=%2Fmodel%2FCalibration_Cube.gcode&storage=usb',
    })
    expect(gcodeRes.statusCode).toBe(404)

    await app.close()
  })
})

describe('gET /api/timelapses/:name/thumbnail', () => {
  it('returns 404 for valid timelapse names and 400 for path traversal', async () => {
    const storage = new MockStorageClient()
    const app = await buildServer({
      bridge: makeBridge(),
      storage,
      mock: true,
      go2rtcUrl: 'http://127.0.0.1:1984',
    })

    const validRes = await app.inject({
      method: 'GET',
      url: '/api/timelapses/timelapse_2026-04-01_14-22-10.mp4/thumbnail?storage=usb',
    })
    expect(validRes.statusCode).toBe(404)

    const traversalRes = await app.inject({
      method: 'GET',
      url: '/api/timelapses/..%2Fsecret.mp4/thumbnail',
    })
    expect(traversalRes.statusCode).toBe(400)

    await app.close()
  })
})
