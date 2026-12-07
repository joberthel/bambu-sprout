import type { PrinterFile, UploadPrintFileOptions } from '../src/ftps.js'
import type { StorageSourceClient } from '../src/storage.js'
import { Buffer } from 'node:buffer'
import { Readable } from 'node:stream'
import { describe, expect, it, vi } from 'vitest'
import { FtpsNotFoundError } from '../src/ftps.js'
import { PrinterStorageClient } from '../src/storage.js'

function createMockSource(overrides?: Partial<StorageSourceClient>): StorageSourceClient {
  return {
    listPrintFiles: vi.fn().mockResolvedValue([]),
    listTimelapses: vi.fn().mockResolvedValue([]),
    streamTimelapse: vi.fn().mockRejectedValue(new FtpsNotFoundError('missing.mp4')),
    uploadPrintFile: vi.fn(async (options: UploadPrintFileOptions) => ({
      name: options.filename,
      path: `/${options.filename}`,
      size: options.size,
      modifiedAt: '2026-04-01T00:00:00.000Z',
      storage: options.storage ?? 'usb',
    })),
    ...overrides,
  }
}

async function readStreamToBuffer(stream: NodeJS.ReadableStream): Promise<Buffer> {
  const chunks: Buffer[] = []
  for await (const chunk of stream) {
    chunks.push(Buffer.isBuffer(chunk)
      ? chunk
      : Buffer.from(chunk))
  }
  return Buffer.concat(chunks)
}

describe('printerStorageClient', () => {
  it('merges and deduplicates print files and timelapses from internal and USB storage', async () => {
    const internalPrint: PrinterFile = {
      name: '3DBenchy.gcode.3mf',
      path: '/userdata/model/bbl/bbl-n7/3DBenchy.gcode.3mf',
      size: 798_181,
      modifiedAt: '2026-04-01T10:00:00.000Z',
      storage: 'internal',
    }
    const usbPrint: PrinterFile = {
      name: 'Gridfinity.3mf',
      path: '/cache/Gridfinity.3mf',
      size: 4_521_088,
      modifiedAt: '2026-04-02T10:00:00.000Z',
      storage: 'usb',
    }
    const internalTimelapse: PrinterFile = {
      name: 'video_2026-12-05_07-25-01.mp4',
      path: '/userdata/media/timelapse/video_2026-12-05_07-25-01.mp4',
      size: 1_084_475,
      modifiedAt: '2026-12-05T07:25:01.000Z',
      storage: 'internal',
    }
    const usbTimelapse: PrinterFile = {
      name: 'timelapse_2026-04-01_14-22-10.mp4',
      path: '/timelapse/timelapse_2026-04-01_14-22-10.mp4',
      size: 18_432_000,
      modifiedAt: '2026-04-01T14:22:10.000Z',
      storage: 'usb',
    }

    const internal = createMockSource({
      listPrintFiles: vi.fn().mockResolvedValue([internalPrint, internalPrint]),
      listTimelapses: vi.fn().mockResolvedValue([internalTimelapse]),
    })
    const usb = createMockSource({
      listPrintFiles: vi.fn().mockResolvedValue([usbPrint]),
      listTimelapses: vi.fn().mockResolvedValue([usbTimelapse]),
    })

    const storage = new PrinterStorageClient({ internal, usb })

    expect(await storage.listPrintFiles()).toEqual([internalPrint, usbPrint])
    expect(await storage.listTimelapses()).toEqual([internalTimelapse, usbTimelapse])
  })

  it('returns files from the surviving source when one storage pool fails, and throws only if both fail', async () => {
    const internalPrint: PrinterFile = {
      name: 'InternalOnly.3mf',
      path: '/userdata/model/history/InternalOnly.3mf',
      size: 1000,
      modifiedAt: '2026-04-01T00:00:00.000Z',
      storage: 'internal',
    }
    const usbTimelapse: PrinterFile = {
      name: 'usb_clip.mp4',
      path: '/timelapse/usb_clip.mp4',
      size: 2000,
      modifiedAt: '2026-04-02T00:00:00.000Z',
      storage: 'usb',
    }

    // Internal works, USB fails
    const storageInternalOnly = new PrinterStorageClient({
      internal: createMockSource({
        listPrintFiles: vi.fn().mockResolvedValue([internalPrint]),
        listTimelapses: vi.fn().mockRejectedValue(new Error('tunnel unavailable')),
      }),
      usb: createMockSource({
        listPrintFiles: vi.fn().mockRejectedValue(new Error('no USB stick')),
        listTimelapses: vi.fn().mockResolvedValue([usbTimelapse]),
      }),
    })

    expect(await storageInternalOnly.listPrintFiles()).toEqual([internalPrint])
    expect(await storageInternalOnly.listTimelapses()).toEqual([usbTimelapse])

    // Both fail
    const storageBothBroken = new PrinterStorageClient({
      internal: createMockSource({
        listPrintFiles: vi.fn().mockRejectedValue(new Error('tunnel down')),
        listTimelapses: vi.fn().mockRejectedValue(new Error('tunnel down')),
      }),
      usb: createMockSource({
        listPrintFiles: vi.fn().mockRejectedValue(new Error('ftps down')),
        listTimelapses: vi.fn().mockRejectedValue(new Error('ftps down')),
      }),
    })

    await expect(storageBothBroken.listPrintFiles()).rejects.toThrow('tunnel down')
    await expect(storageBothBroken.listTimelapses()).rejects.toThrow('tunnel down')
  })

  it('routes streamTimelapse by explicit storage, falls back internal -> usb when omitted, and rejects invalid/aborted requests', async () => {
    const internalBytes = Buffer.from('internal-mp4')
    const usbBytes = Buffer.from('usb-mp4')

    const internal = createMockSource({
      streamTimelapse: vi.fn(async (name: string) => {
        if (name === 'internal.mp4')
          return Readable.from([internalBytes])
        if (name === 'transport_err.mp4')
          throw new Error('tunnel reset')
        throw new FtpsNotFoundError(name)
      }),
    })
    const usb = createMockSource({
      streamTimelapse: vi.fn(async (name: string) => {
        if (name === 'usb.mp4')
          return Readable.from([usbBytes])
        if (name === 'usb_err.mp4')
          throw new Error('ftps timeout')
        throw new FtpsNotFoundError(name)
      }),
    })

    const storage = new PrinterStorageClient({ internal, usb })

    // Invalid filename rejected before calling either backend
    await expect(storage.streamTimelapse('../bad.mp4')).rejects.toThrow('Invalid timelapse filename')
    expect(internal.streamTimelapse).not.toHaveBeenCalled()
    expect(usb.streamTimelapse).not.toHaveBeenCalled()

    // Pre-aborted signal rejected before calling either backend
    const preAborted = new AbortController()
    preAborted.abort(new Error('Cancelled'))
    await expect(storage.streamTimelapse('internal.mp4', { signal: preAborted.signal })).rejects.toThrow('Cancelled')

    const preAbortedNonError = new AbortController()
    preAbortedNonError.abort('cancelled-by-caller')
    await expect(storage.streamTimelapse('internal.mp4', { signal: preAbortedNonError.signal })).rejects.toThrow('Timelapse stream aborted')

    // Explicit internal routing
    const explicitInternal = await storage.streamTimelapse('internal.mp4', { storage: 'internal' })
    expect(await readStreamToBuffer(explicitInternal)).toEqual(internalBytes)
    expect(usb.streamTimelapse).not.toHaveBeenCalled()

    // Explicit USB routing
    const explicitUsb = await storage.streamTimelapse('usb.mp4', { storage: 'usb' })
    expect(await readStreamToBuffer(explicitUsb)).toEqual(usbBytes)

    // Omitted storage checks internal first, falls back to USB
    const fallbackUsb = await storage.streamTimelapse('usb.mp4')
    expect(await readStreamToBuffer(fallbackUsb)).toEqual(usbBytes)

    // Missing in both -> FtpsNotFoundError
    await expect(storage.streamTimelapse('missing.mp4')).rejects.toBeInstanceOf(FtpsNotFoundError)

    // Internal transport error + USB not found -> preserves internal transport error
    await expect(storage.streamTimelapse('transport_err.mp4')).rejects.toThrow('tunnel reset')

    // Internal not found + USB transport error -> preserves USB transport error
    await expect(storage.streamTimelapse('usb_err.mp4')).rejects.toThrow('ftps timeout')

    // Mid-lookup abort stops fallback to USB
    const midAbort = new AbortController()
    vi.mocked(internal.streamTimelapse).mockImplementationOnce(async () => {
      midAbort.abort(new Error('Client gone'))
      throw new Error('Client gone')
    })
    const usbCallsBeforeAbort = vi.mocked(usb.streamTimelapse).mock.calls.length
    await expect(storage.streamTimelapse('usb.mp4', { signal: midAbort.signal })).rejects.toThrow('Client gone')
    expect(vi.mocked(usb.streamTimelapse).mock.calls.length).toBe(usbCallsBeforeAbort)
  })

  it('routes uploadPrintFile strictly to internal or usb storage and validates inputs before dispatching', async () => {
    const internal = createMockSource()
    const usb = createMockSource()
    const storage = new PrinterStorageClient({ internal, usb })

    const makeOptions = (overrides?: Partial<UploadPrintFileOptions>): UploadPrintFileOptions => ({
      filename: 'Plate.3mf',
      size: 128,
      md5: 'd41d8cd98f00b204e9800998ecf8427e',
      openStream: () => Readable.from([
        Buffer.alloc(128),
      ]),
      ...overrides,
    })

    await expect(storage.uploadPrintFile(makeOptions({ filename: '../bad.3mf' }))).rejects.toThrow('Invalid print filename')
    await expect(storage.uploadPrintFile(makeOptions({ size: 0 }))).rejects.toThrow('greater than zero')

    const preAborted = new AbortController()
    preAborted.abort(new Error('Aborted upload'))
    await expect(storage.uploadPrintFile(makeOptions({ signal: preAborted.signal }))).rejects.toThrow('Aborted upload')
    expect(internal.uploadPrintFile).not.toHaveBeenCalled()
    expect(usb.uploadPrintFile).not.toHaveBeenCalled()

    await storage.uploadPrintFile(makeOptions({ storage: 'internal' }))
    expect(internal.uploadPrintFile).toHaveBeenCalledOnce()
    expect(usb.uploadPrintFile).not.toHaveBeenCalled()

    await storage.uploadPrintFile(makeOptions({ storage: 'usb' }))
    await storage.uploadPrintFile(makeOptions())
    expect(usb.uploadPrintFile).toHaveBeenCalledTimes(2)
  })

  it('routes downloadPrintFile by explicit storage, falls back internal -> usb, and handles errors and aborts', async () => {
    const internalBytes = Buffer.from('internal-3mf')
    const usbBytes = Buffer.from('usb-3mf')

    const internal = createMockSource({
      downloadPrintFile: vi.fn(async (filePath: string) => {
        if (filePath === 'internal.3mf')
          return internalBytes
        if (filePath === 'transport_err.3mf')
          throw new Error('tunnel reset')
        throw new FtpsNotFoundError(filePath)
      }),
    })
    const usb = createMockSource({
      downloadPrintFile: vi.fn(async (filePath: string) => {
        if (filePath === 'usb.3mf')
          return usbBytes
        if (filePath === 'usb_err.3mf')
          throw new Error('ftps timeout')
        throw new FtpsNotFoundError(filePath)
      }),
    })

    const storage = new PrinterStorageClient({ internal, usb })

    await expect(storage.downloadPrintFile('../bad.3mf')).rejects.toThrow('Invalid print file path')

    const preAborted = new AbortController()
    preAborted.abort(new Error('Cancelled'))
    await expect(storage.downloadPrintFile('/internal.3mf', { signal: preAborted.signal })).rejects.toThrow('Cancelled')

    expect(await storage.downloadPrintFile('/internal.3mf', { storage: 'internal' })).toEqual(internalBytes)
    expect(await storage.downloadPrintFile('/usb.3mf', { storage: 'usb' })).toEqual(usbBytes)
    expect(await storage.downloadPrintFile('/usb.3mf')).toEqual(usbBytes)

    await expect(storage.downloadPrintFile('/missing.3mf')).rejects.toBeInstanceOf(FtpsNotFoundError)
    await expect(storage.downloadPrintFile('/transport_err.3mf')).rejects.toThrow('tunnel reset')
    await expect(storage.downloadPrintFile('/usb_err.3mf')).rejects.toThrow('ftps timeout')

    const midAbort = new AbortController()
    vi.mocked(internal.downloadPrintFile!).mockImplementationOnce(async () => {
      midAbort.abort(new Error('Client gone'))
      throw new Error('Client gone')
    })
    const usbCallsBeforeAbort = vi.mocked(usb.downloadPrintFile!).mock.calls.length
    await expect(storage.downloadPrintFile('/usb.3mf', { signal: midAbort.signal })).rejects.toThrow('Client gone')
    expect(vi.mocked(usb.downloadPrintFile!).mock.calls.length).toBe(usbCallsBeforeAbort)

    const unsupportedStorage = new PrinterStorageClient({
      internal: createMockSource(),
      usb: createMockSource(),
    })
    await expect(unsupportedStorage.downloadPrintFile('/internal.3mf', { storage: 'internal' })).rejects.toThrow(
      'Print file download is not supported by storage backend',
    )
  })
})
