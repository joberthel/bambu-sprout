import type { Readable, Writable } from 'node:stream'
import type { FtpClientLike } from '../src/ftps.js'
import { Buffer } from 'node:buffer'
import process from 'node:process'
import { Readable as NodeReadable, PassThrough } from 'node:stream'
import { describe, expect, it, vi } from 'vitest'
import {
  BambuFtpsClient,
  FtpsNotFoundError,
  isFtpNotFoundError,
  isValidPrintFilename,
  isValidTimelapseFilename,
} from '../src/ftps.js'

function createNotFoundFtpError(message = '550 No such file or directory'): Error & { code: number } {
  return Object.assign(new Error(message), { code: 550 })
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

describe('isValidTimelapseFilename', () => {
  it('accepts safe .mp4 filenames and rejects traversal, hidden, and non-mp4 names', () => {
    expect(isValidTimelapseFilename('timelapse_2026-04-01_14-22-10.mp4')).toBe(true)
    expect(isValidTimelapseFilename('video.01-a_B.mp4')).toBe(true)
    expect(isValidTimelapseFilename('_clip.mp4')).toBe(true)

    const invalidNames = [
      '',
      '.mp4',
      '.hidden.mp4',
      '../secret.mp4',
      '..\\secret.mp4',
      'foo..bar.mp4',
      'sub/video.mp4',
      'sub\\video.mp4',
      'video.mp4\0.jpg',
      '%2e%2e.mp4',
      'notes.txt',
      'video.MP4',
      'video with spaces.mp4',
      `${'a'.repeat(252)}.mp4`,
    ]

    for (const name of invalidNames)
      expect(isValidTimelapseFilename(name)).toBe(false)
  })
})

describe('isFtpNotFoundError', () => {
  it('detects FtpsNotFoundError and FTP 550 errors', () => {
    expect(isFtpNotFoundError(new FtpsNotFoundError('clip.mp4'))).toBe(true)
    expect(isFtpNotFoundError(createNotFoundFtpError())).toBe(true)
    expect(isFtpNotFoundError(Object.assign(new Error('530'), { code: 530 }))).toBe(false)
    expect(isFtpNotFoundError(new Error('ECONNREFUSED'))).toBe(false)
    expect(isFtpNotFoundError(null)).toBe(false)
  })
})

describe('bambuFtpsClient', () => {
  it('scans default P2S print directories in one session, skips 550 directories, deduplicates, and closes cleanly', async () => {
    const access = vi.fn().mockResolvedValue(undefined)
    const list = vi.fn(async (dir?: string) => {
      if (dir === '/') {
        return [
          {
            name: 'benchy.3mf',
            size: 1024,
            rawModifiedAt: '2026-01-01',
            isFile: true,
          },
          {
            name: 'notes.txt',
            size: 10,
            rawModifiedAt: '2026-01-02',
            isFile: true,
          },
          {
            name: 'cache',
            size: 0,
            rawModifiedAt: '2026-01-02',
            isFile: false,
          },
        ]
      }
      if (dir === '/cache') {
        return [
          {
            name: 'gridfinity.3mf',
            size: 2048,
            rawModifiedAt: '2026-01-03',
            isFile: true,
          },
          {
            name: 'gridfinity.3mf',
            size: 2048,
            rawModifiedAt: '2026-01-03',
            isFile: true,
          },
          {
            name: 'test.gcode',
            size: 512,
            rawModifiedAt: '2026-01-04',
            isFile: true,
          },
        ]
      }
      if (dir === '/model')
        throw createNotFoundFtpError('550 Failed to open /model')
      if (dir === '/timelapse') {
        return [
          {
            name: 'video_01.mp4',
            size: 4096,
            rawModifiedAt: '2026-01-05',
            isFile: true,
          },
          {
            name: '.hidden.mp4',
            size: 100,
            rawModifiedAt: '2026-01-05',
            isFile: true,
          },
          {
            name: 'thumb.jpg',
            size: 200,
            rawModifiedAt: '2026-01-05',
            isFile: true,
          },
        ]
      }
      return []
    })
    const downloadTo = vi.fn().mockResolvedValue(undefined)
    const close = vi.fn()

    const fakeClient: FtpClientLike = { access, list, downloadTo, close }
    const ftps = new BambuFtpsClient(
      { ip: '192.168.1.50', accessCode: '12345678' },
      () => fakeClient,
    )

    const prints = await ftps.listPrintFiles()
    expect(access).toHaveBeenCalledTimes(1)
    expect(access).toHaveBeenCalledWith({
      host: '192.168.1.50',
      port: 990,
      user: 'bblp',
      password: '12345678',
      secure: 'implicit',
      secureOptions: { rejectUnauthorized: false },
    })
    expect(list.mock.calls.map(call => call[0])).toEqual(['/', '/cache', '/model'])
    expect(prints).toEqual([
      {
        name: 'benchy.3mf',
        path: '/benchy.3mf',
        size: 1024,
        modifiedAt: '2026-01-01',
        storage: 'usb',
      },
      {
        name: 'gridfinity.3mf',
        path: '/cache/gridfinity.3mf',
        size: 2048,
        modifiedAt: '2026-01-03',
        storage: 'usb',
      },
      {
        name: 'test.gcode',
        path: '/cache/test.gcode',
        size: 512,
        modifiedAt: '2026-01-04',
        storage: 'usb',
      },
    ])

    const singleDir = await ftps.listPrintFiles('cache/')
    expect(singleDir).toHaveLength(2)

    const timelapses = await ftps.listTimelapses()
    expect(timelapses).toEqual([
      {
        name: 'video_01.mp4',
        path: '/timelapse/video_01.mp4',
        size: 4096,
        modifiedAt: '2026-01-05',
        storage: 'usb',
      },
    ])
    expect(close).toHaveBeenCalledTimes(3)
  })

  it('returns empty array when /timelapse does not exist (550) and rethrows non-550 errors', async () => {
    const list = vi.fn()
      .mockRejectedValueOnce(createNotFoundFtpError())
      .mockRejectedValueOnce(new Error('ECONNRESET'))
      .mockRejectedValueOnce(new Error('530 Login incorrect'))
    const close = vi.fn()

    const ftps = new BambuFtpsClient(
      { ip: '192.168.1.50', accessCode: '12345678' },
      () => ({
        access: vi.fn().mockResolvedValue(undefined),
        list,
        downloadTo: vi.fn().mockResolvedValue(undefined),
        close,
      }),
    )

    expect(await ftps.listTimelapses()).toEqual([])
    await expect(ftps.listTimelapses()).rejects.toThrow('ECONNRESET')
    await expect(ftps.listPrintFiles('/')).rejects.toThrow('530 Login incorrect')
    expect(close).toHaveBeenCalledTimes(3)
  })

  it('serializes concurrent FTPS operations so sessions never overlap and recovers after errors', async () => {
    let activeSessions = 0
    let maxConcurrentSessions = 0
    const events: string[] = []

    let releaseFirstList!: () => void
    const firstListGate = new Promise<void>((resolve) => {
      releaseFirstList = resolve
    })

    let sessionIndex = 0
    const ftps = new BambuFtpsClient(
      { ip: '192.168.1.50', accessCode: '12345678' },
      () => {
        sessionIndex += 1
        const id = sessionIndex
        return {
          access: vi.fn(async () => {
            activeSessions += 1
            maxConcurrentSessions = Math.max(maxConcurrentSessions, activeSessions)
            events.push(`open:${id}`)
          }),
          list: vi.fn(async (dir?: string) => {
            events.push(`list:${id}:${dir}`)
            if (id === 1)
              await firstListGate
            if (id === 2)
              throw new Error('transient network failure')
            return [
              {
                name: 'clip.mp4',
                size: 512,
                rawModifiedAt: '2026-04-01',
                isFile: true,
              },
            ]
          }),
          downloadTo: vi.fn().mockResolvedValue(undefined),
          close: vi.fn(() => {
            activeSessions -= 1
            events.push(`close:${id}`)
          }),
        }
      },
    )

    const p1 = ftps.listPrintFiles('/')
    const p2 = ftps.listTimelapses('/timelapse')
    const p3 = ftps.listTimelapses('/timelapse')

    // Wait a tick and confirm only session 1 has opened
    await new Promise(resolve => setTimeout(resolve, 10))
    expect(events).toEqual(['open:1', 'list:1:/'])
    expect(maxConcurrentSessions).toBe(1)

    releaseFirstList()
    const [res1, res2, res3] = await Promise.allSettled([p1, p2, p3])

    expect(res1.status).toBe('fulfilled')
    expect(res2.status).toBe('rejected')
    expect(res3.status).toBe('fulfilled')
    if (res3.status === 'fulfilled')
      expect(res3.value[0]?.name).toBe('clip.mp4')

    expect(maxConcurrentSessions).toBe(1)
    expect(events).toEqual([
      'open:1',
      'list:1:/',
      'close:1',
      'open:2',
      'list:2:/timelapse',
      'close:2',
      'open:3',
      'list:3:/timelapse',
      'close:3',
    ])
  })

  it('downloads and streams timelapses safely, mapping 550 to FtpsNotFoundError and aborting on client close', async () => {
    const payload = Buffer.from('000000186674797069736f6d', 'hex')
    const downloadCalls: string[] = []
    const close = vi.fn()

    const ftps = new BambuFtpsClient(
      { ip: '192.168.1.50', accessCode: '12345678' },
      () => ({
        access: vi.fn().mockResolvedValue(undefined),
        list: vi.fn().mockResolvedValue([]),
        downloadTo: vi.fn(async (destination: Writable, remotePath: string) => {
          downloadCalls.push(remotePath)
          if (remotePath.endsWith('missing.mp4'))
            throw createNotFoundFtpError()
          if (remotePath.endsWith('network_err.mp4'))
            throw new Error('ECONNRESET')
          if (remotePath.endsWith('empty.mp4')) {
            destination.end()
            return
          }
          destination.write(payload)
          destination.end()
        }),
        close,
      }),
    )

    // Invalid filenames rejected before opening FTPS
    await expect(ftps.downloadTimelapse('../secret.mp4', new PassThrough())).rejects.toThrow('Invalid timelapse filename')
    await expect(ftps.streamTimelapse('../secret.mp4')).rejects.toThrow('Invalid timelapse filename')
    expect(downloadCalls).toEqual([])

    // downloadTimelapse happy path + 550 + generic error
    const dest = new PassThrough()
    await ftps.downloadTimelapse('clip.mp4', dest)
    expect(await readStreamToBuffer(dest)).toEqual(payload)
    await expect(ftps.downloadTimelapse('missing.mp4', new PassThrough())).rejects.toBeInstanceOf(FtpsNotFoundError)
    await expect(ftps.downloadTimelapse('network_err.mp4', new PassThrough())).rejects.toThrow('ECONNRESET')

    // streamTimelapse happy path, 0-byte file, 550 not found, and generic failure
    const stream = await ftps.streamTimelapse('clip.mp4')
    expect(await readStreamToBuffer(stream)).toEqual(payload)

    const emptyStream = await ftps.streamTimelapse('empty.mp4')
    expect((await readStreamToBuffer(emptyStream)).length).toBe(0)

    await expect(ftps.streamTimelapse('missing.mp4')).rejects.toBeInstanceOf(FtpsNotFoundError)
    await expect(ftps.streamTimelapse('network_err.mp4')).rejects.toThrow('ECONNRESET')
    expect(downloadCalls[0]).toBe('/timelapse/clip.mp4')
    expect(close).toHaveBeenCalledTimes(7)
  })

  it('aborts FTPS client when consumer destroys timelapse stream mid-transfer and propagates mid-stream errors', async () => {
    // Case 1: Consumer destroys stream while transfer is still open
    let abortDownload!: () => void
    const closeSpy = vi.fn(() => {
      abortDownload?.()
    })

    const abortFtps = new BambuFtpsClient(
      { ip: '192.168.1.50', accessCode: '12345678' },
      () => ({
        access: vi.fn().mockResolvedValue(undefined),
        list: vi.fn().mockResolvedValue([]),
        downloadTo: vi.fn((destination: Writable) => new Promise<void>((_resolve, reject) => {
          destination.write(Buffer.from('chunk-1'))
          abortDownload = () => reject(new Error('Client closed'))
        })),
        close: closeSpy,
      }),
    )

    const activeStream = await abortFtps.streamTimelapse('long.mp4')
    activeStream.destroy()
    await new Promise(resolve => setTimeout(resolve, 10))
    expect(closeSpy).toHaveBeenCalled()

    // Case 2: Mid-stream FTPS failure after initial bytes were emitted
    let failMidStream!: () => void
    const midStreamFtps = new BambuFtpsClient(
      { ip: '192.168.1.50', accessCode: '12345678' },
      () => ({
        access: vi.fn().mockResolvedValue(undefined),
        list: vi.fn().mockResolvedValue([]),
        downloadTo: vi.fn((destination: Writable) => new Promise<void>((_resolve, reject) => {
          destination.write(Buffer.from('first-chunk'))
          failMidStream = () => reject(new Error('data socket dropped'))
        })),
        close: vi.fn(),
      }),
    )

    const failingStream = await midStreamFtps.streamTimelapse('drop.mp4')
    const streamError = new Promise<Error>((resolve) => {
      failingStream.once('error', resolve)
    })
    failMidStream()
    expect((await streamError).message).toBe('data socket dropped')
  })

  it('guards against unhandled error events when downloadTo fails right after first chunk before caller attaches listener', async () => {
    const uncaughtSpy = vi.fn()
    process.on('uncaughtException', uncaughtSpy)

    try {
      // Case 1: Caller attaches error listener after a macrotask delay and still receives the deferred error
      const immediateFailFtps = new BambuFtpsClient(
        { ip: '192.168.1.50', accessCode: '12345678' },
        () => ({
          access: vi.fn().mockResolvedValue(undefined),
          list: vi.fn().mockResolvedValue([]),
          downloadTo: vi.fn((destination: Writable) => new Promise<void>((_resolve, reject) => {
            destination.write(Buffer.from('initial-chunk'))
            process.nextTick(() => {
              reject(new Error('immediate mid-stream failure'))
            })
          })),
          close: vi.fn(),
        }),
      )

      const stream = await immediateFailFtps.streamTimelapse('race.mp4')
      await new Promise(resolve => setTimeout(resolve, 15))
      const deferredError = await new Promise<Error>((resolve) => {
        stream.once('error', resolve)
      })
      expect(deferredError.message).toBe('immediate mid-stream failure')

      // Case 2: Caller never attaches an error listener at all — must not crash process
      const unlistenedStream = await immediateFailFtps.streamTimelapse('unlistened.mp4')
      await new Promise(resolve => setTimeout(resolve, 15))
      expect(unlistenedStream.destroyed).toBe(true)
      expect(uncaughtSpy).not.toHaveBeenCalled()
    }
    finally {
      process.off('uncaughtException', uncaughtSpy)
    }
  })

  it('skips opening FTPS for pre-aborted or queued-aborted signals and aborts mid-transfer cleanly', async () => {
    const createClient = vi.fn()
    const preAbortedFtps = new BambuFtpsClient(
      { ip: '192.168.1.50', accessCode: '12345678' },
      createClient,
    )

    // Pre-aborted signal with default AbortError and custom Error reason
    const preAborted = new AbortController()
    preAborted.abort()
    await expect(preAbortedFtps.streamTimelapse('clip.mp4', { signal: preAborted.signal })).rejects.toThrow('aborted')

    const customAborted = new AbortController()
    customAborted.abort(new Error('Request cancelled'))
    await expect(preAbortedFtps.streamTimelapse('clip.mp4', { signal: customAborted.signal })).rejects.toThrow('Request cancelled')
    expect(createClient).not.toHaveBeenCalled()

    // Queued request aborted before its turn never opens an FTPS session
    let releaseBlocker!: () => void
    const blockerGate = new Promise<void>((resolve) => {
      releaseBlocker = resolve
    })
    let openedSessions = 0
    const queueFtps = new BambuFtpsClient(
      { ip: '192.168.1.50', accessCode: '12345678' },
      () => {
        openedSessions += 1
        return {
          access: vi.fn().mockResolvedValue(undefined),
          list: vi.fn(async () => {
            await blockerGate
            return []
          }),
          downloadTo: vi.fn().mockResolvedValue(undefined),
          close: vi.fn(),
        }
      },
    )

    const blockingList = queueFtps.listPrintFiles('/')
    await new Promise(resolve => setTimeout(resolve, 10))
    const queuedController = new AbortController()
    const queuedStream = queueFtps.streamTimelapse('queued.mp4', { signal: queuedController.signal })
    queuedController.abort(new Error('Shutdown before start'))
    await expect(queuedStream).rejects.toThrow('Shutdown before start')
    releaseBlocker()
    await blockingList
    await new Promise(resolve => setTimeout(resolve, 10))
    expect(openedSessions).toBe(1)

    // Mid-transfer signal abort closes FTPS client, destroys stream cleanly, and releases the queue
    let rejectDownload!: (err: Error) => void
    let midTransferOpened = 0
    const closeSpy = vi.fn(() => {
      rejectDownload?.(new Error('Client closed'))
    })

    const midAbortFtps = new BambuFtpsClient(
      { ip: '192.168.1.50', accessCode: '12345678' },
      () => {
        midTransferOpened += 1
        const id = midTransferOpened
        return {
          access: vi.fn().mockResolvedValue(undefined),
          list: vi.fn().mockResolvedValue([
            {
              name: 'next.3mf',
              size: 100,
              rawModifiedAt: '2026-04-01',
              isFile: true,
            },
          ]),
          downloadTo: vi.fn((destination: Writable) => new Promise<void>((_resolve, reject) => {
            if (id === 1) {
              destination.write(Buffer.from('chunk-1'))
              rejectDownload = reject
            }
          })),
          close: closeSpy,
        }
      },
    )

    const midController = new AbortController()
    const activeStream = await midAbortFtps.streamTimelapse('long.mp4', { signal: midController.signal })
    const queuedListAfterAbort = midAbortFtps.listPrintFiles('/')
    midController.abort(new Error('Client disconnected'))

    const filesAfterAbort = await queuedListAfterAbort
    expect(filesAfterAbort[0]?.name).toBe('next.3mf')
    expect(activeStream.destroyed).toBe(true)
    expect(closeSpy).toHaveBeenCalled()
  })

  it('aborts stalled backpressured timelapse transfers via watchdog so the FTPS queue never deadlocks', async () => {
    let rejectStalledDownload!: (err: Error) => void
    const closeSpy = vi.fn(() => {
      rejectStalledDownload?.(new Error('Client closed on stall'))
    })
    let sessionCount = 0

    const ftps = new BambuFtpsClient(
      { ip: '192.168.1.50', accessCode: '12345678' },
      () => {
        sessionCount += 1
        const id = sessionCount
        return {
          access: vi.fn().mockResolvedValue(undefined),
          list: vi.fn().mockResolvedValue([
            {
              name: 'unblocked.3mf',
              size: 256,
              rawModifiedAt: '2026-04-05',
              isFile: true,
            },
          ]),
          downloadTo: vi.fn((destination: Writable) => new Promise<void>((resolve, reject) => {
            if (id === 1) {
              // Write >16KB to trigger PassThrough backpressure without ending
              destination.write(Buffer.alloc(32 * 1024, 0xAB))
              rejectStalledDownload = reject
              return
            }
            // Active consumer case: drip two chunks within stall timeout
            destination.write(Buffer.from('part-1:'))
            setTimeout(() => {
              destination.write(Buffer.from('part-2'))
              destination.end()
              resolve()
            }, 25)
          })),
          close: closeSpy,
        }
      },
    )

    // Consumer receives stream (like <video preload="metadata">) and never drains it
    const stalledStream = await ftps.streamTimelapse('stalled.mp4', { stallTimeoutMs: 40 })
    const nextListPromise = ftps.listPrintFiles('/')

    const nextFiles = await nextListPromise
    expect(nextFiles[0]?.name).toBe('unblocked.3mf')
    expect(stalledStream.destroyed).toBe(true)
    expect(closeSpy).toHaveBeenCalled()

    // Actively draining consumer completes normally without being killed by watchdog
    const healthyStream = await ftps.streamTimelapse('healthy.mp4', { stallTimeoutMs: 80 })
    const result = await readStreamToBuffer(healthyStream)
    expect(result.toString('utf8')).toBe('part-1:part-2')
  })

  it('validates print filenames and uploads sliced files via FTPS with abort and error handling', async () => {
    expect(isValidPrintFilename('Benchy.3mf')).toBe(true)
    expect(isValidPrintFilename('Part_1 (PLA).gcode.3mf')).toBe(true)
    expect(isValidPrintFilename('test.GCODE')).toBe(true)
    for (const invalid of [
      '',
      ' ',
      ' Benchy.3mf',
      '.hidden.3mf',
      '../evil.3mf',
      'sub/file.3mf',
      'a..b.3mf',
      'bad#name.3mf',
      'notes.txt',
      'bad\x00.3mf',
      `${'a'.repeat(197)}.3mf`,
    ])
      expect(isValidPrintFilename(invalid)).toBe(false)

    const uploadedPayloads: Array<{ remotePath: string, data: Buffer }> = []
    const closeSpy = vi.fn()
    const ftps = new BambuFtpsClient(
      { ip: '192.168.1.50', accessCode: '12345678' },
      () => ({
        access: vi.fn().mockResolvedValue(undefined),
        list: vi.fn().mockResolvedValue([]),
        downloadTo: vi.fn().mockResolvedValue(undefined),
        uploadFrom: vi.fn(async (source: Readable | string, remotePath: string) => {
          if (remotePath.endsWith('fail.3mf'))
            throw new Error('FTPS disk full')
          const buf = typeof source === 'string'
            ? Buffer.from(source)
            : await readStreamToBuffer(source)
          uploadedPayloads.push({ remotePath, data: buf })
        }),
        close: closeSpy,
      }),
    )

    const content = Buffer.from('PK-3mf-sliced-bytes')
    const uploaded = await ftps.uploadPrintFile({
      filename: 'Plate_1.gcode.3mf',
      size: content.length,
      md5: 'd41d8cd98f00b204e9800998ecf8427e',
      openStream: () => NodeReadable.from([content]),
    })
    expect(uploaded).toMatchObject({
      name: 'Plate_1.gcode.3mf',
      path: '/Plate_1.gcode.3mf',
      size: content.length,
      storage: 'usb',
    })
    expect(uploadedPayloads).toEqual([
      { remotePath: '/Plate_1.gcode.3mf', data: content },
    ])

    const customDirUpload = await ftps.uploadPrintFile({
      filename: 'part.gcode',
      directory: '/cache',
      size: content.length,
      md5: 'd41d8cd98f00b204e9800998ecf8427e',
      openStream: () => NodeReadable.from([content]),
    })
    expect(customDirUpload.path).toBe('/cache/part.gcode')

    // Validation failures before connecting
    await expect(ftps.uploadPrintFile({
      filename: '../escape.3mf',
      size: 10,
      md5: 'd41d8cd98f00b204e9800998ecf8427e',
      openStream: () => NodeReadable.from([content]),
    })).rejects.toThrow('Invalid print filename')
    await expect(ftps.uploadPrintFile({
      filename: 'empty.3mf',
      size: 0,
      md5: 'd41d8cd98f00b204e9800998ecf8427e',
      openStream: () => NodeReadable.from([]),
    })).rejects.toThrow('greater than zero')

    // Pre-aborted signal
    const preAborted = new AbortController()
    preAborted.abort(new Error('Upload cancelled'))
    await expect(ftps.uploadPrintFile({
      filename: 'aborted.3mf',
      size: 10,
      md5: 'd41d8cd98f00b204e9800998ecf8427e',
      signal: preAborted.signal,
      openStream: () => NodeReadable.from([content]),
    })).rejects.toThrow('Upload cancelled')

    // FTPS error propagation
    await expect(ftps.uploadPrintFile({
      filename: 'fail.3mf',
      size: content.length,
      md5: 'd41d8cd98f00b204e9800998ecf8427e',
      openStream: () => NodeReadable.from([content]),
    })).rejects.toThrow('FTPS disk full')

    // Mid-transfer abort closes client and destroys stream
    let rejectUpload!: (err: Error) => void
    const midCloseSpy = vi.fn(() => rejectUpload?.(new Error('Client closed')))
    const midAbortFtps = new BambuFtpsClient(
      { ip: '192.168.1.50', accessCode: '12345678' },
      () => ({
        access: vi.fn().mockResolvedValue(undefined),
        list: vi.fn().mockResolvedValue([]),
        downloadTo: vi.fn().mockResolvedValue(undefined),
        uploadFrom: vi.fn((_source: Readable | string) => new Promise<void>((_resolve, reject) => {
          rejectUpload = reject
        })),
        close: midCloseSpy,
      }),
    )
    const midAbort = new AbortController()
    const midPromise = midAbortFtps.uploadPrintFile({
      filename: 'mid.3mf',
      size: content.length,
      md5: 'd41d8cd98f00b204e9800998ecf8427e',
      signal: midAbort.signal,
      openStream: () => new PassThrough(),
    })
    await new Promise(resolve => setTimeout(resolve, 10))
    midAbort.abort(new Error('Client disconnected'))
    await expect(midPromise).rejects.toThrow('Client disconnected')
    expect(midCloseSpy).toHaveBeenCalled()

    // Missing uploadFrom support
    const noUploadFtps = new BambuFtpsClient(
      { ip: '192.168.1.50', accessCode: '12345678' },
      () => ({
        access: vi.fn().mockResolvedValue(undefined),
        list: vi.fn().mockResolvedValue([]),
        downloadTo: vi.fn().mockResolvedValue(undefined),
        close: vi.fn(),
      }),
    )
    await expect(noUploadFtps.uploadPrintFile({
      filename: 'ok.3mf',
      size: 5,
      md5: 'd41d8cd98f00b204e9800998ecf8427e',
      openStream: () => NodeReadable.from([
        Buffer.from('hello'),
      ]),
    })).rejects.toThrow('does not support file uploads')
  })
})
