import type { TunnelConnectOptions, TunnelSocketLike } from '../src/tunnel.js'
import { Buffer } from 'node:buffer'
import { createHash } from 'node:crypto'
import { Duplex, Readable } from 'node:stream'
import { describe, expect, it, vi } from 'vitest'
import { FtpsNotFoundError } from '../src/ftps.js'
import {
  BambuTunnelClient,
  buildLoginPayload,
  CMD_FILE_DOWNLOAD,
  CMD_FILE_UPLOAD,
  CMD_LIST_INFO,
  CMD_REQUEST_MEDIA_ABILITY,
  encodeTunnelFrame,
  INTERNAL_TIMELAPSE_DIRECTORY,
  MAGIC_CTRL_REQ,
  MAGIC_CTRL_RES,
  MAGIC_LOGIN_REQ,
  MAGIC_LOGIN_RES,
  MTYPE_CTRL_JSON,
  MTYPE_CTRL_SETUP,
  RESULT_CONTINUE,
  RESULT_FILE_CHECK_ERR,
  RESULT_FILE_READ_WRITE_ERR,
  RESULT_OK,
  RESULT_STORAGE_UNAVAILABLE,
  splitTunnelBody,
} from '../src/tunnel.js'

interface DecodedClientFrame {
  magic: number
  seq: number
  body: Buffer
}

class FakeTunnelSocket extends Duplex {
  private txBuffer: Buffer = Buffer.alloc(0)
  readonly receivedFrames: DecodedClientFrame[] = []
  private readonly onClientFrame: (frame: DecodedClientFrame, socket: FakeTunnelSocket) => void

  constructor(onClientFrame: (frame: DecodedClientFrame, socket: FakeTunnelSocket) => void) {
    super()
    this.onClientFrame = onClientFrame
  }

  override _read(): void {
    // Data is pushed asynchronously by test handlers
  }

  override _write(chunk: Buffer | string, _encoding: BufferEncoding, callback: (error?: Error | null) => void): void {
    const buf = Buffer.isBuffer(chunk)
      ? chunk
      : Buffer.from(chunk)
    this.txBuffer = this.txBuffer.length === 0
      ? buf
      : Buffer.concat([this.txBuffer, buf])

    while (this.txBuffer.length >= 16) {
      const payloadLen = this.txBuffer.readUInt32LE(0)
      if (this.txBuffer.length < 16 + payloadLen)
        break
      const magic = this.txBuffer.readUInt32LE(4)
      const seq = this.txBuffer.readUInt32LE(8)
      const body = Buffer.from(this.txBuffer.subarray(16, 16 + payloadLen))
      this.txBuffer = this.txBuffer.subarray(16 + payloadLen)

      const frame: DecodedClientFrame = { magic, seq, body }
      this.receivedFrames.push(frame)
      this.onClientFrame(frame, this)
    }

    callback()
  }

  sendServerFrame(magic: number, payload: Buffer, seq = 1): void {
    if (!this.destroyed)
      this.push(encodeTunnelFrame(magic, seq, payload))
  }

  sendServerJson(json: Record<string, unknown>, binary?: Buffer, seq = 1): void {
    const textBuf = Buffer.from(JSON.stringify(json), 'utf8')
    const payload = binary
      ? Buffer.concat([
          textBuf,
          Buffer.from('\n\n', 'ascii'),
          binary,
        ])
      : textBuf
    this.sendServerFrame(MAGIC_CTRL_RES, payload, seq)
  }
}

function createHandshakeResponder(
  onRpc: (json: Record<string, unknown>, socket: FakeTunnelSocket, binary: Buffer) => void,
): (frame: DecodedClientFrame, socket: FakeTunnelSocket) => void {
  return (frame, socket) => {
    if (frame.magic === MAGIC_LOGIN_REQ) {
      socket.sendServerFrame(MAGIC_LOGIN_RES, Buffer.alloc(4, 0), frame.seq)
      return
    }
    if (frame.magic === MAGIC_CTRL_REQ) {
      const { json, binary } = splitTunnelBody(frame.body)
      if (!json)
        return
      if (json.mtype === MTYPE_CTRL_SETUP) {
        socket.sendServerJson({
          mtype: MTYPE_CTRL_SETUP,
          sequence: 0,
          result: RESULT_OK,
          reply: {},
        }, undefined, frame.seq)
        return
      }
      onRpc(json, socket, binary)
    }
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

describe('tunnel framing helpers', () => {
  it('encodes 16-byte little-endian frames and NUL-padded login payloads', () => {
    const login = buildLoginPayload('bblp', '12345678')
    expect(login.length).toBe(16)
    expect(login.subarray(0, 8).toString('ascii')).toBe('bblp\0\0\0\0')
    expect(login.subarray(8, 16).toString('ascii')).toBe('12345678')

    const frame = encodeTunnelFrame(MAGIC_LOGIN_REQ, 42, login)
    expect(frame.length).toBe(32)
    expect(frame.readUInt32LE(0)).toBe(16)
    expect(frame.readUInt32LE(4)).toBe(MAGIC_LOGIN_REQ)
    expect(frame.readUInt32LE(8)).toBe(42)
    expect(frame.readUInt32LE(12)).toBe(0)
    expect(frame.subarray(16)).toEqual(login)
  })

  it('splits JSON prefix and binary payload across \\n\\n, \\r\\n\\r\\n, and malformed bodies', () => {
    const rawBin = Buffer.from([
      0x00,
      0x00,
      0x00,
      0x18,
      0x66,
      0x74,
      0x79,
      0x70,
    ])
    const withLf = Buffer.concat([
      Buffer.from('{"result":0,"msg":"a\\"b\\\\c{}"}\n\n', 'utf8'),
      rawBin,
    ])
    const parsedLf = splitTunnelBody(withLf)
    expect(parsedLf.json).toEqual({ result: 0, msg: 'a"b\\c{}' })
    expect(parsedLf.binary).toEqual(rawBin)

    const withCrLf = Buffer.concat([
      Buffer.from('{"result":1}\r\n\r\n', 'utf8'),
      rawBin,
    ])
    const parsedCrLf = splitTunnelBody(withCrLf)
    expect(parsedCrLf.json).toEqual({ result: 1 })
    expect(parsedCrLf.binary).toEqual(rawBin)

    expect(splitTunnelBody(Buffer.alloc(0))).toEqual({
      json: null,
      binary: Buffer.alloc(0),
    })
    expect(splitTunnelBody(Buffer.from('plain binary'))).toEqual({
      json: null,
      binary: Buffer.from('plain binary'),
    })
    expect(splitTunnelBody(Buffer.from('{invalid json}'))).toEqual({
      json: null,
      binary: Buffer.from('{invalid json}'),
    })
    expect(splitTunnelBody(Buffer.from('{"unterminated":1'))).toEqual({
      json: null,
      binary: Buffer.from('{"unterminated":1'),
    })
  })
})

describe('bambuTunnelClient', () => {
  it('performs port-6000 login + setup handshake and queries media ability, internal print files, and timelapses', async () => {
    const connectCalls: TunnelConnectOptions[] = []
    const rpcRequests: Array<Record<string, unknown>> = []

    const connector = vi.fn(async (opts: TunnelConnectOptions): Promise<TunnelSocketLike> => {
      connectCalls.push(opts)
      return new FakeTunnelSocket(createHandshakeResponder((json, socket) => {
        rpcRequests.push(json)
        const seq = Number(json.sequence)

        // Emit an unsolicited notification before the real reply to verify filtering
        socket.sendServerJson({
          mtype: MTYPE_CTRL_JSON,
          cmdtype: 0x0100,
          sequence: 999,
          result: 0,
          reply: {},
        })

        if (json.cmdtype === CMD_REQUEST_MEDIA_ABILITY) {
          socket.sendServerJson({
            mtype: MTYPE_CTRL_JSON,
            cmdtype: CMD_REQUEST_MEDIA_ABILITY,
            sequence: seq,
            result: RESULT_OK,
            reply: {
              api_version: 3,
              storage: ['emmc', 'udisk'],
              upload_storage: ['emmc', 'udisk'],
            },
          })
          return
        }

        if (json.cmdtype === CMD_LIST_INFO) {
          const req = json.req as Record<string, unknown>
          if (req.type === 'model') {
            socket.sendServerJson({
              mtype: MTYPE_CTRL_JSON,
              cmdtype: CMD_LIST_INFO,
              sequence: seq,
              result: RESULT_OK,
              reply: {
                file_lists: [
                  {
                    name: 'Spool Holder.gcode.3mf',
                    path: '/userdata/model/bbl/bbl-n7/Spool Holder.gcode.3mf',
                    size: 1_421_984,
                    time: 1_773_297_494,
                  },
                  {
                    name: 'Spool Holder.gcode.3mf',
                    path: '/userdata/model/bbl/bbl-n7/Spool Holder.gcode.3mf',
                    size: 1_421_984,
                    time: 1_773_297_494,
                  },
                  {
                    name: 'Recent Print ....gcode.3mf',
                    path: '/userdata/model/history/Recent Print ....gcode.3mf',
                    size: '2494371',
                    time: '0',
                  },
                  {
                    name: 'readme.txt',
                    path: '/userdata/model/readme.txt',
                    size: 100,
                    time: 1_773_297_494,
                  },
                  null,
                  { name: '', path: '/empty' },
                ],
              },
            })
          }
          else if (req.type === 'timelapse') {
            socket.sendServerJson({
              mtype: MTYPE_CTRL_JSON,
              cmdtype: CMD_LIST_INFO,
              sequence: seq,
              result: RESULT_OK,
              reply: {
                file_lists: [
                  {
                    name: 'video_2026-12-05_07-25-01.mp4',
                    path: '/userdata/media/timelapse/video_2026-12-05_07-25-01.mp4',
                    size: 1_084_475,
                    time: 1_796_427_676,
                  },
                  {
                    name: '.hidden.mp4',
                    path: '/userdata/media/timelapse/.hidden.mp4',
                    size: 100,
                    time: 1_796_427_676,
                  },
                  {
                    name: 'thumb.jpg',
                    path: '/userdata/media/timelapse/thumb.jpg',
                    size: 500,
                    time: 1_796_427_676,
                  },
                ],
              },
            })
          }
        }
      }))
    })

    const tunnel = new BambuTunnelClient(
      { ip: '192.168.1.50', accessCode: '12345678' },
      connector,
    )

    const ability = await tunnel.getMediaAbility()
    expect(ability).toEqual({
      storage: ['emmc', 'udisk'],
      uploadStorage: ['emmc', 'udisk'],
    })

    const prints = await tunnel.listPrintFiles()
    expect(prints).toEqual([
      {
        name: 'Spool Holder.gcode.3mf',
        path: '/userdata/model/bbl/bbl-n7/Spool Holder.gcode.3mf',
        size: 1_421_984,
        modifiedAt: new Date(1_773_297_494 * 1000).toISOString(),
        storage: 'internal',
      },
      {
        name: 'Recent Print ....gcode.3mf',
        path: '/userdata/model/history/Recent Print ....gcode.3mf',
        size: 2_494_371,
        modifiedAt: '',
        storage: 'internal',
      },
    ])

    const timelapses = await tunnel.listTimelapses()
    expect(timelapses).toEqual([
      {
        name: 'video_2026-12-05_07-25-01.mp4',
        path: '/userdata/media/timelapse/video_2026-12-05_07-25-01.mp4',
        size: 1_084_475,
        modifiedAt: new Date(1_796_427_676 * 1000).toISOString(),
        storage: 'internal',
      },
    ])

    expect(connectCalls[0]).toEqual({
      host: '192.168.1.50',
      port: 6000,
      rejectUnauthorized: false,
      timeoutMs: 15_000,
    })
    expect(rpcRequests[1]?.req).toEqual({
      type: 'model',
      api_version: 2,
      notify: 'DETAIL',
      storage: 'internal',
    })
    expect(rpcRequests[2]?.req).toEqual({
      type: 'timelapse',
      api_version: 2,
      notify: 'DETAIL',
      storage: 'internal',
    })
  })

  it('returns empty arrays on RESULT_STORAGE_UNAVAILABLE and rejects on protocol/auth errors', async () => {
    let mode = 'unavailable'
    const tunnel = new BambuTunnelClient(
      { ip: '192.168.1.50', accessCode: '12345678', timeoutMs: 2000 },
      async () => {
        if (mode === 'bad-login') {
          return new FakeTunnelSocket((frame, socket) => {
            socket.sendServerFrame(0x0003013F, Buffer.alloc(8, 0xFF), frame.seq)
          })
        }
        if (mode === 'bad-setup') {
          return new FakeTunnelSocket((frame, socket) => {
            if (frame.magic === MAGIC_LOGIN_REQ) {
              socket.sendServerFrame(MAGIC_LOGIN_RES, Buffer.alloc(4, 0), frame.seq)
            }
            else {
              socket.sendServerJson({ mtype: MTYPE_CTRL_SETUP, sequence: 0, result: 2 })
            }
          })
        }
        if (mode === 'oversize') {
          return new FakeTunnelSocket((_frame, socket) => {
            const badHdr = Buffer.alloc(16)
            badHdr.writeUInt32LE(32 * 1024 * 1024, 0)
            badHdr.writeUInt32LE(MAGIC_LOGIN_RES, 4)
            socket.push(badHdr)
          })
        }
        return new FakeTunnelSocket(createHandshakeResponder((json, socket) => {
          const seq = Number(json.sequence)
          const result = mode === 'unavailable'
            ? RESULT_STORAGE_UNAVAILABLE
            : 2
          socket.sendServerJson({
            mtype: MTYPE_CTRL_JSON,
            cmdtype: json.cmdtype,
            sequence: seq,
            result,
            reply: {},
          })
        }))
      },
    )

    expect(await tunnel.listPrintFiles()).toEqual([])
    expect(await tunnel.listTimelapses()).toEqual([])

    mode = 'error'
    await expect(tunnel.getMediaAbility()).rejects.toThrow('result=2')
    await expect(tunnel.listPrintFiles()).rejects.toThrow('result=2')
    await expect(tunnel.listTimelapses()).rejects.toThrow('result=2')

    mode = 'bad-login'
    await expect(tunnel.listPrintFiles()).rejects.toThrow('Unexpected tunnel login response magic')

    mode = 'bad-setup'
    await expect(tunnel.listPrintFiles()).rejects.toThrow('Tunnel CTRL setup failed')

    mode = 'oversize'
    await expect(tunnel.listPrintFiles()).rejects.toThrow('exceeds safety limit')
  })

  it('streams multi-chunk internal timelapses, skips metadata blobs, maps 14/15 to FtpsNotFoundError, and validates filenames', async () => {
    const chunk1 = Buffer.from('000000186674797069736f6d', 'hex')
    const chunk2 = Buffer.from('0000020069736f6d6d703431', 'hex')
    const requestedPaths: string[] = []

    const tunnel = new BambuTunnelClient(
      { ip: '192.168.1.50', accessCode: '12345678' },
      async () => new FakeTunnelSocket(createHandshakeResponder((json, socket) => {
        if (json.cmdtype !== CMD_FILE_DOWNLOAD)
          return
        const seq = Number(json.sequence)
        const req = json.req as { path: string }
        requestedPaths.push(req.path)

        if (req.path.endsWith('missing15.mp4')) {
          socket.sendServerJson({
            mtype: MTYPE_CTRL_JSON,
            cmdtype: CMD_FILE_DOWNLOAD,
            sequence: seq,
            result: RESULT_FILE_CHECK_ERR,
            reply: { file: req.path },
          })
          return
        }
        if (req.path.endsWith('missing14.mp4')) {
          socket.sendServerJson({
            mtype: MTYPE_CTRL_JSON,
            cmdtype: CMD_FILE_DOWNLOAD,
            sequence: seq,
            result: RESULT_FILE_READ_WRITE_ERR,
            reply: {},
          })
          return
        }
        if (req.path.endsWith('failed.mp4')) {
          socket.sendServerJson({
            mtype: MTYPE_CTRL_JSON,
            cmdtype: CMD_FILE_DOWNLOAD,
            sequence: seq,
            result: 2,
            reply: {},
          })
          return
        }

        // Optional metadata frame with mem_dl_param_size should be skipped
        socket.sendServerJson({
          mtype: MTYPE_CTRL_JSON,
          cmdtype: CMD_FILE_DOWNLOAD,
          sequence: seq,
          result: RESULT_CONTINUE,
          reply: { mem_dl_param_size: 12, size: 0, total: chunk1.length + chunk2.length },
        }, Buffer.from('{"result":0}', 'utf8'))

        // First real MP4 chunk (split across partial TCP writes to test reassembly)
        const fullFrame1 = encodeTunnelFrame(
          MAGIC_CTRL_RES,
          10,
          Buffer.concat([
            Buffer.from(JSON.stringify({
              mtype: MTYPE_CTRL_JSON,
              cmdtype: CMD_FILE_DOWNLOAD,
              sequence: seq,
              result: RESULT_CONTINUE,
              reply: { offset: 0, size: chunk1.length, total: chunk1.length + chunk2.length },
            }), 'utf8'),
            Buffer.from('\n\n', 'ascii'),
            chunk1,
          ]),
        )
        socket.push(fullFrame1.subarray(0, 10))
        socket.push(fullFrame1.subarray(10))

        // Final MP4 chunk
        socket.sendServerJson({
          mtype: MTYPE_CTRL_JSON,
          cmdtype: CMD_FILE_DOWNLOAD,
          sequence: seq,
          result: RESULT_OK,
          reply: { offset: chunk1.length, size: chunk2.length, total: chunk1.length + chunk2.length },
        }, chunk2, 11)
      })),
    )

    await expect(tunnel.streamTimelapse('../evil.mp4')).rejects.toThrow('Invalid timelapse filename')

    const stream = await tunnel.streamTimelapse('video_2026-12-05_07-25-01.mp4')
    const data = await readStreamToBuffer(stream)
    expect(data).toEqual(Buffer.concat([chunk1, chunk2]))
    expect(requestedPaths[0]).toBe(`${INTERNAL_TIMELAPSE_DIRECTORY}/video_2026-12-05_07-25-01.mp4`)

    await expect(tunnel.streamTimelapse('missing15.mp4')).rejects.toBeInstanceOf(FtpsNotFoundError)
    await expect(tunnel.streamTimelapse('missing14.mp4')).rejects.toBeInstanceOf(FtpsNotFoundError)
    await expect(tunnel.streamTimelapse('failed.mp4')).rejects.toThrow('result=2')
  })

  it('serializes concurrent operations and handles pre-start abort, mid-stream abort, and consumer stall cleanly', async () => {
    let activeSessions = 0
    let maxConcurrent = 0
    let releaseFirstDownload!: () => void
    const firstDownloadGate = new Promise<void>((resolve) => {
      releaseFirstDownload = resolve
    })

    const tunnel = new BambuTunnelClient(
      { ip: '192.168.1.50', accessCode: '12345678', timeoutMs: 2000 },
      async () => {
        activeSessions += 1
        maxConcurrent = Math.max(maxConcurrent, activeSessions)
        const sock = new FakeTunnelSocket(createHandshakeResponder((json, socket) => {
          const seq = Number(json.sequence)
          if (json.cmdtype === CMD_FILE_DOWNLOAD) {
            const req = json.req as { path: string }
            if (req.path.endsWith('slow.mp4')) {
              socket.sendServerJson({
                mtype: MTYPE_CTRL_JSON,
                cmdtype: CMD_FILE_DOWNLOAD,
                sequence: seq,
                result: RESULT_CONTINUE,
                reply: { offset: 0, size: 16 },
              }, Buffer.alloc(16, 0xAB))
              void firstDownloadGate.then(() => {
                if (!socket.destroyed) {
                  socket.sendServerJson({
                    mtype: MTYPE_CTRL_JSON,
                    cmdtype: CMD_FILE_DOWNLOAD,
                    sequence: seq,
                    result: RESULT_OK,
                    reply: { offset: 16, size: 8 },
                  }, Buffer.alloc(8, 0xCD))
                }
              })
              return
            }
            if (req.path.endsWith('stall.mp4')) {
              // Flood large chunks so PassThrough hits highWaterMark and stalls if unconsumed
              for (let i = 0; i < 4; i += 1) {
                socket.sendServerJson({
                  mtype: MTYPE_CTRL_JSON,
                  cmdtype: CMD_FILE_DOWNLOAD,
                  sequence: seq,
                  result: RESULT_CONTINUE,
                  reply: { offset: i * 16_384, size: 16_384 },
                }, Buffer.alloc(16_384, 0xEE))
              }
              return
            }
          }
          if (json.cmdtype === CMD_LIST_INFO) {
            socket.sendServerJson({
              mtype: MTYPE_CTRL_JSON,
              cmdtype: CMD_LIST_INFO,
              sequence: seq,
              result: RESULT_OK,
              reply: { file_lists: [] },
            })
          }
        }))
        let decremented = false
        const origDestroy = sock.destroy.bind(sock)
        sock.destroy = ((error?: Error) => {
          if (!decremented) {
            decremented = true
            activeSessions -= 1
          }
          return origDestroy(error)
        }) as typeof sock.destroy
        return sock
      },
    )

    // Pre-aborted signal rejects immediately without opening a session
    const preAborted = new AbortController()
    preAborted.abort(new Error('Already aborted'))
    await expect(tunnel.streamTimelapse('clip.mp4', { signal: preAborted.signal })).rejects.toThrow('Already aborted')
    expect(maxConcurrent).toBe(0)

    // Mid-stream abort frees the serialized queue for the next caller
    const midAbort = new AbortController()
    const slowStream = await tunnel.streamTimelapse('slow.mp4', { signal: midAbort.signal })
    const queuedList = tunnel.listTimelapses()

    midAbort.abort()
    releaseFirstDownload()
    expect(slowStream.destroyed).toBe(true)
    expect(await queuedList).toEqual([])
    expect(maxConcurrent).toBe(1)

    // Stalled unconsumed stream is destroyed after stallTimeoutMs so queue never deadlocks
    const stalledStream = await tunnel.streamTimelapse('stall.mp4', { stallTimeoutMs: 40 })
    const afterStall = tunnel.listPrintFiles()
    await new Promise(resolve => setTimeout(resolve, 90))
    expect(stalledStream.destroyed).toBe(true)
    expect(await afterStall).toEqual([])
  })

  it('rejects gracefully on frame read timeout, socket error, mid-stream failure, and queued pre-start abort', async () => {
    let mode: 'timeout' | 'close' | 'socket-error' | 'mid-stream-error' = 'timeout'
    let releaseSlow!: () => void
    const slowGate = new Promise<void>((resolve) => {
      releaseSlow = resolve
    })

    const tunnel = new BambuTunnelClient(
      { ip: '192.168.1.50', accessCode: '12345678', timeoutMs: 40 },
      async () => {
        if (mode === 'socket-error') {
          const sock = new FakeTunnelSocket((_frame, socket) => {
            socket.emit('error', new Error('ECONNRESET'))
          })
          return sock
        }
        if (mode === 'mid-stream-error') {
          return new FakeTunnelSocket(createHandshakeResponder((json, socket) => {
            const seq = Number(json.sequence)
            if (json.cmdtype === CMD_FILE_DOWNLOAD) {
              const req = json.req as { path: string }
              if (req.path.endsWith('queued_block.mp4')) {
                void slowGate.then(() => {
                  socket.sendServerJson({
                    mtype: MTYPE_CTRL_JSON,
                    cmdtype: CMD_FILE_DOWNLOAD,
                    sequence: seq,
                    result: RESULT_OK,
                    reply: { offset: 0, size: 4 },
                  }, Buffer.from('mp4!'))
                })
                return
              }
              socket.sendServerJson({
                mtype: MTYPE_CTRL_JSON,
                cmdtype: CMD_FILE_DOWNLOAD,
                sequence: seq,
                result: RESULT_CONTINUE,
                reply: { offset: 0, size: 4 },
              }, Buffer.from('head'))
              setTimeout(() => {
                socket.sendServerJson({
                  mtype: MTYPE_CTRL_JSON,
                  cmdtype: CMD_FILE_DOWNLOAD,
                  sequence: seq,
                  result: 2,
                  reply: {},
                })
              }, 10)
            }
          }))
        }
        return new FakeTunnelSocket((frame, socket) => {
          if (mode === 'close') {
            socket.destroy()
            return
          }
          // Respond to login only, then hang on setup so timeout triggers
          if (frame.magic === MAGIC_LOGIN_REQ)
            socket.sendServerFrame(MAGIC_LOGIN_RES, Buffer.alloc(4, 0), frame.seq)
        })
      },
    )

    await expect(tunnel.listPrintFiles()).rejects.toThrow('Tunnel frame read timed out')

    mode = 'close'
    await expect(tunnel.listTimelapses()).rejects.toThrow('Tunnel connection closed')

    mode = 'socket-error'
    await expect(tunnel.listPrintFiles()).rejects.toThrow('ECONNRESET')

    // Mid-stream failure after stream has already resolved emits error to consumer
    mode = 'mid-stream-error'
    const failingStream = await tunnel.streamTimelapse('mid_fail.mp4')
    await expect(readStreamToBuffer(failingStream)).rejects.toThrow('result=2')

    // Queued stream aborted before it starts rejects cleanly without blocking the queue
    const blockerPromise = tunnel.streamTimelapse('queued_block.mp4')
    const queuedAbort = new AbortController()
    const queuedPromise = tunnel.streamTimelapse('waiting.mp4', { signal: queuedAbort.signal })
    queuedAbort.abort('cancelled-in-queue')
    await expect(queuedPromise).rejects.toThrow('Tunnel operation aborted')

    releaseSlow()
    const blockerStream = await blockerPromise
    expect(await readStreamToBuffer(blockerStream)).toEqual(Buffer.from('mp4!'))
  })

  it('uses default TLS connector and propagates connection errors cleanly against a closed loopback port', async () => {
    const net = await import('node:net')
    const server = net.createServer()
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
    const address = server.address()
    const unusedPort = typeof address === 'object' && address
      ? address.port
      : 1
    await new Promise<void>(resolve => server.close(() => resolve()))

    const tunnel = new BambuTunnelClient({
      ip: '127.0.0.1',
      port: unusedPort,
      accessCode: '12345678',
      timeoutMs: 500,
    })

    await expect(tunnel.listPrintFiles()).rejects.toThrow()
  })

  it('accumulates multi-frame LIST_INFO responses across RESULT_CONTINUE until RESULT_OK and guards against unbounded frames', async () => {
    let infiniteContinue = false
    const tunnel = new BambuTunnelClient(
      { ip: '192.168.1.50', accessCode: '12345678', timeoutMs: 2000 },
      async () => new FakeTunnelSocket(createHandshakeResponder((json, socket) => {
        if (json.cmdtype !== CMD_LIST_INFO)
          return
        const seq = Number(json.sequence)
        const req = json.req as { type: string }

        if (infiniteContinue) {
          for (let i = 0; i < 1000; i += 1) {
            socket.sendServerJson({
              mtype: MTYPE_CTRL_JSON,
              cmdtype: CMD_LIST_INFO,
              sequence: seq,
              result: RESULT_CONTINUE,
              reply: { file_lists: [] },
            })
          }
          return
        }

        if (req.type === 'model') {
          socket.sendServerJson({
            mtype: MTYPE_CTRL_JSON,
            cmdtype: CMD_LIST_INFO,
            sequence: seq,
            result: RESULT_CONTINUE,
            reply: {
              file_lists: [
                {
                  name: 'Part1.gcode.3mf',
                  path: '/userdata/model/Part1.gcode.3mf',
                  size: 1000,
                  time: 1_773_297_494,
                },
                {
                  name: 'Shared.gcode.3mf',
                  path: '/userdata/model/Shared.gcode.3mf',
                  size: 2000,
                  time: 1_773_297_494,
                },
              ],
            },
          })
          socket.sendServerJson({
            mtype: MTYPE_CTRL_JSON,
            cmdtype: CMD_LIST_INFO,
            sequence: seq,
            result: RESULT_CONTINUE,
            reply: {
              file_lists: [
                {
                  name: 'Shared.gcode.3mf',
                  path: '/userdata/model/Shared.gcode.3mf',
                  size: 2000,
                  time: 1_773_297_494,
                },
              ],
            },
          })
          socket.sendServerJson({
            mtype: MTYPE_CTRL_JSON,
            cmdtype: CMD_LIST_INFO,
            sequence: seq,
            result: RESULT_OK,
            reply: {
              file_lists: [
                {
                  name: 'Part2.gcode',
                  path: '/userdata/model/Part2.gcode',
                  size: 3000,
                  time: 1_773_297_500,
                },
              ],
            },
          })
          return
        }

        if (req.type === 'timelapse') {
          socket.sendServerJson({
            mtype: MTYPE_CTRL_JSON,
            cmdtype: CMD_LIST_INFO,
            sequence: seq,
            result: RESULT_CONTINUE,
            reply: {
              file_lists: [
                {
                  name: 'clip_1.mp4',
                  path: '/userdata/media/timelapse/clip_1.mp4',
                  size: 4000,
                  time: 1_796_427_676,
                },
              ],
            },
          })
          socket.sendServerJson({
            mtype: MTYPE_CTRL_JSON,
            cmdtype: CMD_LIST_INFO,
            sequence: seq,
            result: RESULT_OK,
            reply: {
              file_lists: [
                {
                  name: 'clip_2.mp4',
                  path: '/userdata/media/timelapse/clip_2.mp4',
                  size: 5000,
                  time: 1_796_427_700,
                },
              ],
            },
          })
        }
      })),
    )

    const prints = await tunnel.listPrintFiles()
    expect(prints.map(p => p.name)).toEqual([
      'Part1.gcode.3mf',
      'Shared.gcode.3mf',
      'Part2.gcode',
    ])

    const timelapses = await tunnel.listTimelapses()
    expect(timelapses.map(t => t.name)).toEqual([
      'clip_1.mp4',
      'clip_2.mp4',
    ])

    infiniteContinue = true
    await expect(tunnel.listPrintFiles()).rejects.toThrow('exceeded maximum frame limit')
  })

  it('ignores unexpected non-control magic frames and unsolicited control frames before setup and command replies', async () => {
    const tunnel = new BambuTunnelClient(
      { ip: '192.168.1.50', accessCode: '12345678', timeoutMs: 2000 },
      async () => new FakeTunnelSocket((frame, socket) => {
        if (frame.magic === MAGIC_LOGIN_REQ) {
          socket.sendServerFrame(MAGIC_LOGIN_RES, Buffer.alloc(4, 0), frame.seq)
          return
        }
        if (frame.magic !== MAGIC_CTRL_REQ)
          return
        const { json } = splitTunnelBody(frame.body)
        if (!json)
          return

        if (json.mtype === MTYPE_CTRL_SETUP) {
          // Unexpected non-control magic frame even carrying setup-like JSON must be skipped
          socket.sendServerFrame(
            0x0004013F,
            Buffer.from(JSON.stringify({ mtype: MTYPE_CTRL_SETUP, sequence: 0, result: 2 }), 'utf8'),
            frame.seq,
          )
          // Non-JSON control frame must also be skipped cleanly
          socket.sendServerFrame(MAGIC_CTRL_RES, Buffer.from('not-json', 'utf8'), frame.seq)
          // Unsolicited control frame before setup ack must also be skipped
          socket.sendServerJson({
            mtype: MTYPE_CTRL_JSON,
            cmdtype: 0x0100,
            sequence: 999,
            result: 0,
            reply: {},
          })
          socket.sendServerJson({
            mtype: MTYPE_CTRL_SETUP,
            sequence: 0,
            result: RESULT_OK,
            reply: {},
          }, undefined, frame.seq)
          return
        }

        if (json.cmdtype === CMD_REQUEST_MEDIA_ABILITY) {
          const seq = Number(json.sequence)
          // Spoofed/non-control magic frame with matching cmdtype & sequence must be ignored
          socket.sendServerFrame(
            0x0004013F,
            Buffer.from(JSON.stringify({
              mtype: MTYPE_CTRL_JSON,
              cmdtype: CMD_REQUEST_MEDIA_ABILITY,
              sequence: seq,
              result: 2,
            }), 'utf8'),
          )
          socket.sendServerJson({
            mtype: MTYPE_CTRL_JSON,
            cmdtype: CMD_REQUEST_MEDIA_ABILITY,
            sequence: seq,
            result: RESULT_OK,
            reply: {
              storage: ['emmc'],
              upload_storage: ['emmc'],
            },
          })
        }
      }),
    )

    await expect(tunnel.getMediaAbility()).resolves.toEqual({
      storage: ['emmc'],
      uploadStorage: ['emmc'],
    })
  })

  it('guards against unhandled error events when socket fails right after first chunk before caller attaches listener', async () => {
    const uncaughtSpy = vi.fn()
    process.on('uncaughtException', uncaughtSpy)

    try {
      const immediateFailTunnel = new BambuTunnelClient(
        { ip: '192.168.1.50', accessCode: '12345678', timeoutMs: 2000 },
        async () => new FakeTunnelSocket(createHandshakeResponder((json, socket) => {
          if (json.cmdtype !== CMD_FILE_DOWNLOAD)
            return
          const seq = Number(json.sequence)
          socket.sendServerJson({
            mtype: MTYPE_CTRL_JSON,
            cmdtype: CMD_FILE_DOWNLOAD,
            sequence: seq,
            result: RESULT_CONTINUE,
            reply: { offset: 0, size: 13 },
          }, Buffer.from('initial-chunk'))
          process.nextTick(() => {
            socket.emit('error', new Error('immediate mid-stream failure'))
          })
        })),
      )

      // Case 1: Caller attaches error listener after a macrotask delay and still receives the deferred error
      const stream = await immediateFailTunnel.streamTimelapse('race.mp4')
      await new Promise(resolve => setTimeout(resolve, 15))
      const deferredError = await new Promise<Error>((resolve) => {
        stream.once('error', resolve)
      })
      expect(deferredError.message).toBe('immediate mid-stream failure')

      // Case 2: Caller never attaches an error listener at all — must not crash process
      const unlistenedStream = await immediateFailTunnel.streamTimelapse('unlistened.mp4')
      await new Promise(resolve => setTimeout(resolve, 15))
      expect(unlistenedStream.destroyed).toBe(true)
      expect(uncaughtSpy).not.toHaveBeenCalled()
    }
    finally {
      process.off('uncaughtException', uncaughtSpy)
    }
  })

  it('uploads print files in chunks over CMD_FILE_UPLOAD with MD5 verification, resume offset, and error handling', async () => {
    const fileBytes = Buffer.alloc(2500, 0x41)
    fileBytes.write('END-MARKER', 2490, 'ascii')
    const fileMd5 = createHash('md5').update(fileBytes).digest('hex')

    const seenInits: Array<Record<string, unknown>> = []
    const seenFragments: Array<{ req: Record<string, unknown>, binary: Buffer }> = []

    const tunnel = new BambuTunnelClient(
      { ip: '192.168.1.50', accessCode: '12345678', timeoutMs: 2000 },
      async () => new FakeTunnelSocket(createHandshakeResponder((json, socket, binary) => {
        if (json.cmdtype !== CMD_FILE_UPLOAD)
          return
        const seq = Number(json.sequence)
        const req = json.req as Record<string, unknown>

        if (typeof req.total === 'number') {
          seenInits.push(req)
          if (req.path === 'unavailable.3mf') {
            socket.sendServerJson({
              mtype: MTYPE_CTRL_JSON,
              cmdtype: CMD_FILE_UPLOAD,
              sequence: seq,
              result: RESULT_STORAGE_UNAVAILABLE,
              reply: {},
            })
            return
          }
          if (req.path === 'init_err.3mf') {
            socket.sendServerJson({
              mtype: MTYPE_CTRL_JSON,
              cmdtype: CMD_FILE_UPLOAD,
              sequence: seq,
              result: 2,
              reply: {},
            })
            return
          }

          socket.sendServerJson({
            mtype: MTYPE_CTRL_JSON,
            cmdtype: CMD_FILE_UPLOAD,
            sequence: seq,
            result: RESULT_CONTINUE,
            reply: {
              chunk_size: req.path === 'kib_chunk.3mf'
                ? 1
                : 1025,
              offset: req.path === 'resumed.3mf'
                ? 1025
                : 0,
            },
          })
          return
        }

        // Data chunk
        seenFragments.push({
          req,
          binary: Buffer.from(binary),
        })
        const offset = Number(req.offset)
        const size = Number(req.size)
        const expectedTotal = seenInits.at(-1)?.path === 'fail_final.3mf'
          ? 2500
          : fileBytes.length
        if (offset + size >= expectedTotal) {
          if (seenInits.at(-1)?.path === 'fail_final.3mf') {
            socket.sendServerJson({
              mtype: MTYPE_CTRL_JSON,
              cmdtype: CMD_FILE_UPLOAD,
              sequence: seq,
              result: RESULT_FILE_CHECK_ERR,
              reply: {},
            })
            return
          }
          socket.sendServerJson({
            mtype: MTYPE_CTRL_JSON,
            cmdtype: CMD_FILE_UPLOAD,
            sequence: seq,
            result: RESULT_OK,
            reply: seenInits.at(-1)?.path === 'Model_A.gcode.3mf'
              ? { path: '/userdata/model/history/Model_A.gcode.3mf' }
              : {},
          })
        }
      })),
    )

    // Note: chunk_size: 1025 (>1024 -> 1025 bytes) splits 2500 bytes into 1025 + 1025 + 450
    const uploaded = await tunnel.uploadPrintFile({
      filename: 'Model_A.gcode.3mf',
      size: fileBytes.length,
      md5: fileMd5.toUpperCase(),
      openStream: () => Readable.from([
        fileBytes.subarray(0, 700),
        fileBytes.subarray(700, 1800),
        fileBytes.subarray(1800),
      ]),
    })

    expect(uploaded).toMatchObject({
      name: 'Model_A.gcode.3mf',
      path: '/userdata/model/history/Model_A.gcode.3mf',
      size: fileBytes.length,
      storage: 'internal',
    })
    expect(seenInits[0]).toEqual({
      type: 'model',
      storage: 'emmc',
      path: 'Model_A.gcode.3mf',
      total: 2500,
    })
    expect(seenFragments).toHaveLength(3)
    expect(seenFragments[0]?.req).toEqual({ frag_id: 0, offset: 0, size: 1025 })
    expect(seenFragments[1]?.req).toEqual({ frag_id: 1, offset: 1025, size: 1025 })
    expect(seenFragments[2]?.req).toEqual({
      frag_id: 2,
      offset: 2050,
      size: 450,
      file_md5: fileMd5,
    })
    expect(Buffer.concat(seenFragments.map(f => f.binary))).toEqual(fileBytes)

    // Resume offset + default path fallback when reply.path is omitted
    seenFragments.length = 0
    const resumed = await tunnel.uploadPrintFile({
      filename: 'resumed.3mf',
      size: fileBytes.length,
      md5: fileMd5,
      openStream: () => Readable.from([fileBytes]),
    })
    expect(resumed.path).toBe('resumed.3mf')
    expect(seenFragments.map(f => f.req.offset)).toEqual([1025, 2050])

    // Error paths
    await expect(tunnel.uploadPrintFile({
      filename: 'unavailable.3mf',
      size: fileBytes.length,
      md5: fileMd5,
      openStream: () => Readable.from([fileBytes]),
    })).rejects.toThrow('Internal storage is unavailable')

    await expect(tunnel.uploadPrintFile({
      filename: 'init_err.3mf',
      size: fileBytes.length,
      md5: fileMd5,
      openStream: () => Readable.from([fileBytes]),
    })).rejects.toThrow('result=2')

    await expect(tunnel.uploadPrintFile({
      filename: 'fail_final.3mf',
      size: fileBytes.length,
      md5: fileMd5,
      openStream: () => Readable.from([fileBytes]),
    })).rejects.toThrow('result=15')

    // Validation & pre-abort
    await expect(tunnel.uploadPrintFile({
      filename: '../bad.3mf',
      size: 10,
      md5: fileMd5,
      openStream: () => Readable.from([
        Buffer.alloc(10),
      ]),
    })).rejects.toThrow('Invalid print filename')
    await expect(tunnel.uploadPrintFile({
      filename: 'ok.3mf',
      size: 0,
      md5: fileMd5,
      openStream: () => Readable.from([]),
    })).rejects.toThrow('greater than zero')
    await expect(tunnel.uploadPrintFile({
      filename: 'ok.3mf',
      size: 10,
      md5: 'not-md5',
      openStream: () => Readable.from([
        Buffer.alloc(10),
      ]),
    })).rejects.toThrow('Invalid file MD5')

    const aborted = new AbortController()
    aborted.abort(new Error('Cancelled'))
    await expect(tunnel.uploadPrintFile({
      filename: 'ok.3mf',
      size: 10,
      md5: fileMd5,
      signal: aborted.signal,
      openStream: () => Readable.from([
        Buffer.alloc(10),
      ]),
    })).rejects.toThrow('Cancelled')
  })
})
