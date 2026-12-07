import type { Duplex, Readable } from 'node:stream'
import type { DownloadPrintFileOptions, PrinterFile, StreamTimelapseOptions, UploadPrintFileOptions } from './ftps.js'
import { Buffer } from 'node:buffer'
import { PassThrough } from 'node:stream'
import tls from 'node:tls'
import { FtpsNotFoundError, isValidPrintFilename, isValidTimelapseFilename } from './ftps.js'
import { normalizePrintFilePath } from './mqtt.js'

export interface TunnelConfig {
  ip: string
  accessCode: string
  port?: number
  timeoutMs?: number
}

export interface TunnelConnectOptions {
  host: string
  port: number
  rejectUnauthorized: boolean
  timeoutMs: number
}

export type TunnelSocketLike = Duplex

export type TunnelConnector = (options: TunnelConnectOptions) => Promise<TunnelSocketLike>

export interface TunnelMediaAbility {
  storage: string[]
  uploadStorage: string[]
}

export const DEFAULT_TUNNEL_PORT = 6000
export const INTERNAL_TIMELAPSE_DIRECTORY = '/userdata/media/timelapse'

export const MAGIC_LOGIN_REQ = 0x0101013F
export const MAGIC_LOGIN_RES = 0x0001013F
export const MAGIC_CTRL_REQ = 0x0102013F
export const MAGIC_CTRL_RES = 0x0002013F

export const MTYPE_CTRL_SETUP = 12291
export const MTYPE_CTRL_JSON = 12289

export const CMD_LIST_INFO = 1
export const CMD_FILE_DOWNLOAD = 4
export const CMD_FILE_UPLOAD = 5
export const CMD_REQUEST_MEDIA_ABILITY = 7

export const RESULT_OK = 0
export const RESULT_CONTINUE = 1
export const RESULT_FILE_READ_WRITE_ERR = 14
export const RESULT_FILE_CHECK_ERR = 15
export const RESULT_STORAGE_UNAVAILABLE = 17

const DEFAULT_TUNNEL_TIMEOUT_MS = 15_000
const DEFAULT_STREAM_STALL_TIMEOUT_MS = 15_000
const DEFAULT_UPLOAD_CHUNK_BYTES = 255 * 1024
const MIN_UPLOAD_CHUNK_BYTES = 1024
const MAX_UPLOAD_CHUNK_BYTES = 4 * 1024 * 1024
const FRAME_HEADER_BYTES = 16
const MAX_FRAME_PAYLOAD_BYTES = 16 * 1024 * 1024
const MAX_LIST_INFO_FRAMES = 1000
const PRINT_FILE_PATTERN = /\.(?:3mf|gcode)$/i
const MD5_HEX_PATTERN = /^[a-f0-9]{32}$/i
const CLIENT_VERSION = '02.03.00.00'

interface TunnelFrame {
  magic: number
  seq: number
  body: Buffer
}

interface ParsedTunnelBody {
  json: Record<string, unknown> | null
  binary: Buffer
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function createAbortError(signal?: AbortSignal): Error {
  const reason: unknown = signal?.reason
  if (reason instanceof Error)
    return reason
  const err = new Error('Tunnel operation aborted')
  err.name = 'AbortError'
  return err
}

export function encodeTunnelFrame(magic: number, seq: number, payload: Buffer): Buffer {
  const frame = Buffer.allocUnsafe(FRAME_HEADER_BYTES + payload.length)
  frame.writeUInt32LE(payload.length, 0)
  frame.writeUInt32LE(magic >>> 0, 4)
  frame.writeUInt32LE(seq >>> 0, 8)
  frame.writeUInt32LE(0, 12)
  if (payload.length > 0)
    payload.copy(frame, FRAME_HEADER_BYTES)
  return frame
}

export function buildLoginPayload(username: string, accessCode: string): Buffer {
  const payload = Buffer.alloc(16, 0)
  payload.write(username.slice(0, 8), 0, 8, 'ascii')
  payload.write(accessCode.slice(0, 8), 8, 8, 'ascii')
  return payload
}

function findJsonPrefixEnd(data: Buffer): number | null {
  if (data.length === 0 || data[0] !== 0x7B) // '{'
    return null

  let depth = 0
  let inString = false
  let escaped = false

  for (let i = 0; i < data.length; i += 1) {
    const byte = data[i]
    if (inString) {
      if (escaped)
        escaped = false
      else if (byte === 0x5C) // '\\'
        escaped = true
      else if (byte === 0x22) // '"'
        inString = false
      continue
    }

    if (byte === 0x22) {
      inString = true
    }
    else if (byte === 0x7B) {
      depth += 1
    }
    else if (byte === 0x7D) { // '}'
      depth -= 1
      if (depth === 0)
        return i + 1
    }
  }

  return null
}

export function splitTunnelBody(body: Buffer): ParsedTunnelBody {
  if (body.length === 0) {
    return {
      json: null,
      binary: Buffer.alloc(0),
    }
  }

  const jsonEnd = findJsonPrefixEnd(body)
  if (jsonEnd === null)
    return { json: null, binary: body }

  let parsed: unknown
  try {
    parsed = JSON.parse(body.subarray(0, jsonEnd).toString('utf8'))
  }
  catch {
    return { json: null, binary: body }
  }

  if (!isRecord(parsed))
    return { json: null, binary: body }

  let binaryOffset = jsonEnd
  if (
    binaryOffset + 1 < body.length
    && body[binaryOffset] === 0x0A
    && body[binaryOffset + 1] === 0x0A
  ) {
    binaryOffset += 2
  }
  else if (
    binaryOffset + 3 < body.length
    && body[binaryOffset] === 0x0D
    && body[binaryOffset + 1] === 0x0A
    && body[binaryOffset + 2] === 0x0D
    && body[binaryOffset + 3] === 0x0A
  ) {
    binaryOffset += 4
  }

  return {
    json: parsed,
    binary: body.subarray(binaryOffset),
  }
}

function parseEpochToIso(rawTime: unknown): string {
  const numeric = typeof rawTime === 'number'
    ? rawTime
    : typeof rawTime === 'string' && rawTime.trim().length > 0
      ? Number(rawTime)
      : Number.NaN
  if (!Number.isFinite(numeric) || numeric <= 0)
    return ''
  return new Date(Math.round(numeric) * 1000).toISOString()
}

function parseStringArray(raw: unknown): string[] {
  if (!Array.isArray(raw))
    return []
  return raw.filter((item): item is string => typeof item === 'string' && item.trim().length > 0)
}

function parseFiniteInt(raw: unknown): number | undefined {
  const numeric = typeof raw === 'number'
    ? raw
    : typeof raw === 'string' && raw.trim().length > 0
      ? Number(raw)
      : Number.NaN
  if (!Number.isSafeInteger(numeric))
    return undefined
  return numeric
}

function parseListInfoEntries(reply: Record<string, unknown>): Array<{
  name: string
  path: string
  size: number
  modifiedAt: string
}> {
  const rawList = reply.file_lists
  if (!Array.isArray(rawList))
    return []

  const entries: Array<{ name: string, path: string, size: number, modifiedAt: string }> = []
  for (const item of rawList) {
    if (!isRecord(item))
      continue
    const name = typeof item.name === 'string'
      ? item.name.trim()
      : ''
    const filePath = typeof item.path === 'string'
      ? item.path.trim()
      : ''
    if (!name || !filePath)
      continue
    const rawSize = typeof item.size === 'number'
      ? item.size
      : Number(item.size ?? 0)
    const size = Number.isFinite(rawSize) && rawSize >= 0
      ? Math.round(rawSize)
      : 0
    entries.push({
      name,
      path: filePath,
      size,
      modifiedAt: parseEpochToIso(item.time),
    })
  }
  return entries
}

function defaultTunnelConnector(options: TunnelConnectOptions): Promise<TunnelSocketLike> {
  return new Promise<TunnelSocketLike>((resolve, reject) => {
    let settled = false
    const socket = tls.connect({
      host: options.host,
      port: options.port,
      rejectUnauthorized: options.rejectUnauthorized,
    })

    const timer = setTimeout(() => {
      if (settled)
        return
      settled = true
      cleanup()
      socket.destroy()
      reject(new Error('Tunnel TLS connection timed out'))
    }, options.timeoutMs)
    timer.unref()

    const onSecureConnect = (): void => {
      if (settled)
        return
      settled = true
      cleanup()
      resolve(socket)
    }

    const onError = (err: Error): void => {
      if (settled)
        return
      settled = true
      cleanup()
      socket.destroy()
      reject(err)
    }

    const onClose = (): void => {
      if (settled)
        return
      settled = true
      cleanup()
      reject(new Error('Tunnel TLS connection closed before handshake completed'))
    }

    function cleanup(): void {
      clearTimeout(timer)
      socket.off('secureConnect', onSecureConnect)
      socket.off('error', onError)
      socket.off('close', onClose)
    }

    socket.once('secureConnect', onSecureConnect)
    socket.once('error', onError)
    socket.once('close', onClose)
  })
}

class TunnelSession {
  private readonly socket: TunnelSocketLike
  private rxBuffer: Buffer = Buffer.alloc(0)
  private readonly readyFrames: TunnelFrame[] = []
  private waiter: {
    resolve: (frame: TunnelFrame) => void
    reject: (err: Error) => void
  } | null = null

  private terminalError: Error | null = null
  private closed = false
  private frameSeq = 1
  private cmdSeq = 0

  constructor(socket: TunnelSocketLike) {
    this.socket = socket
    socket.on('data', this.handleData)
    socket.on('error', this.handleError)
    socket.on('close', this.handleClose)
    socket.on('end', this.handleClose)
  }

  nextCmdSeq(): number {
    this.cmdSeq += 1
    return this.cmdSeq
  }

  sendFrame(magic: number, payload: Buffer): void {
    if (this.closed || this.terminalError)
      throw this.terminalError ?? new Error('Tunnel session is closed')
    const seq = this.frameSeq
    this.frameSeq += 1
    const frame = encodeTunnelFrame(magic, seq, payload)
    this.socket.write(frame)
  }

  async sendFrameWithBackpressure(magic: number, payload: Buffer, signal?: AbortSignal): Promise<void> {
    if (signal?.aborted)
      throw createAbortError(signal)
    if (this.closed || this.terminalError)
      throw this.terminalError ?? new Error('Tunnel session is closed')

    const seq = this.frameSeq
    this.frameSeq += 1
    const frame = encodeTunnelFrame(magic, seq, payload)
    const ok = this.socket.write(frame)
    if (ok)
      return

    await new Promise<void>((resolve, reject) => {
      const socket = this.socket
      let settled = false
      const onDrain = (): void => {
        if (settled)
          return
        settled = true
        cleanup()
        resolve()
      }
      const onClose = (): void => {
        if (settled)
          return
        settled = true
        cleanup()
        reject(this.terminalError ?? new Error('Tunnel connection closed during write'))
      }
      const onError = (err: Error): void => {
        if (settled)
          return
        settled = true
        cleanup()
        reject(err)
      }
      const onAbort = (): void => {
        if (settled)
          return
        settled = true
        cleanup()
        reject(createAbortError(signal))
      }

      function cleanup(): void {
        socket.off('drain', onDrain)
        socket.off('close', onClose)
        socket.off('error', onError)
        signal?.removeEventListener('abort', onAbort)
      }

      socket.once('drain', onDrain)
      socket.once('close', onClose)
      socket.once('error', onError)
      signal?.addEventListener('abort', onAbort, { once: true })
    })
  }

  sendCtrlJson(body: Record<string, unknown>): void {
    const payload = Buffer.from(JSON.stringify(body), 'utf8')
    this.sendFrame(MAGIC_CTRL_REQ, payload)
  }

  readFrame(timeoutMs: number, signal?: AbortSignal): Promise<TunnelFrame> {
    if (signal?.aborted)
      return Promise.reject(createAbortError(signal))

    const queued = this.readyFrames.shift()
    if (queued)
      return Promise.resolve(queued)

    if (this.terminalError)
      return Promise.reject(this.terminalError)
    if (this.closed)
      return Promise.reject(new Error('Tunnel connection closed unexpectedly'))

    return new Promise<TunnelFrame>((resolve, reject) => {
      let settled = false
      let timer: ReturnType<typeof setTimeout> | null = null
      let waiterEntry: {
        resolve: (frame: TunnelFrame) => void
        reject: (err: Error) => void
      } | null = null

      const cleanup = (): void => {
        if (timer) {
          clearTimeout(timer)
          timer = null
        }
        signal?.removeEventListener('abort', onAbort)
        if (waiterEntry && this.waiter === waiterEntry)
          this.waiter = null
      }

      function onAbort(): void {
        if (settled)
          return
        settled = true
        cleanup()
        reject(createAbortError(signal))
      }

      timer = setTimeout(() => {
        if (settled)
          return
        settled = true
        cleanup()
        reject(new Error('Tunnel frame read timed out'))
      }, timeoutMs)
      timer.unref()

      waiterEntry = {
        resolve: (frame: TunnelFrame) => {
          if (settled)
            return
          settled = true
          cleanup()
          resolve(frame)
        },
        reject: (err: Error) => {
          if (settled)
            return
          settled = true
          cleanup()
          reject(err)
        },
      }

      this.waiter = waiterEntry
      signal?.addEventListener('abort', onAbort, { once: true })
    })
  }

  async readMatchingCtrlFrame(
    cmdtype: number,
    sequence: number,
    timeoutMs: number,
    signal?: AbortSignal,
  ): Promise<ParsedTunnelBody & { json: Record<string, unknown> }> {
    return this.readMatchingCtrlJson(
      json => json.cmdtype === cmdtype && json.sequence === sequence,
      timeoutMs,
      signal,
    )
  }

  async readMatchingCtrlSetup(
    timeoutMs: number,
    signal?: AbortSignal,
  ): Promise<ParsedTunnelBody & { json: Record<string, unknown> }> {
    return this.readMatchingCtrlJson(
      json => json.mtype === MTYPE_CTRL_SETUP,
      timeoutMs,
      signal,
    )
  }

  private async readMatchingCtrlJson(
    predicate: (json: Record<string, unknown>) => boolean,
    timeoutMs: number,
    signal?: AbortSignal,
  ): Promise<ParsedTunnelBody & { json: Record<string, unknown> }> {
    const deadline = Date.now() + timeoutMs
    while (true) {
      const remaining = deadline - Date.now()
      if (remaining <= 0)
        throw new Error('Tunnel RPC timed out waiting for matching response')
      const frame = await this.readFrame(remaining, signal)
      if (frame.magic !== MAGIC_CTRL_RES)
        continue
      const parsed = splitTunnelBody(frame.body)
      if (!parsed.json)
        continue
      if (predicate(parsed.json)) {
        return {
          json: parsed.json,
          binary: parsed.binary,
        }
      }
    }
  }

  close(): void {
    this.rxBuffer = Buffer.alloc(0)
    this.readyFrames.length = 0
    if (this.closed)
      return
    this.closed = true
    this.socket.off('data', this.handleData)
    this.socket.off('error', this.handleError)
    this.socket.off('close', this.handleClose)
    this.socket.off('end', this.handleClose)
    if (!this.socket.destroyed)
      this.socket.destroy()
    this.failWaiter(new Error('Tunnel session closed'))
  }

  private readonly handleData = (chunk: Buffer | string): void => {
    const buf = Buffer.isBuffer(chunk)
      ? chunk
      : Buffer.from(chunk)
    this.rxBuffer = this.rxBuffer.length === 0
      ? buf
      : Buffer.concat([this.rxBuffer, buf])

    while (this.rxBuffer.length >= FRAME_HEADER_BYTES) {
      const payloadLen = this.rxBuffer.readUInt32LE(0)
      if (payloadLen > MAX_FRAME_PAYLOAD_BYTES) {
        this.terminalError = new Error(`Tunnel frame payload exceeds safety limit (${payloadLen} bytes)`)
        this.failWaiter(this.terminalError)
        this.close()
        return
      }
      const frameLen = FRAME_HEADER_BYTES + payloadLen
      if (this.rxBuffer.length < frameLen)
        break

      const magic = this.rxBuffer.readUInt32LE(4)
      const seq = this.rxBuffer.readUInt32LE(8)
      const body = Buffer.from(this.rxBuffer.subarray(FRAME_HEADER_BYTES, frameLen))
      this.rxBuffer = this.rxBuffer.subarray(frameLen)

      const frame: TunnelFrame = { magic, seq, body }
      if (this.waiter) {
        const waiter = this.waiter
        this.waiter = null
        waiter.resolve(frame)
      }
      else {
        this.readyFrames.push(frame)
      }
    }
  }

  private readonly handleError = (err: Error): void => {
    if (!this.terminalError)
      this.terminalError = err
    this.failWaiter(err)
  }

  private readonly handleClose = (): void => {
    this.closed = true
    this.failWaiter(this.terminalError ?? new Error('Tunnel connection closed by printer'))
  }

  private failWaiter(err: Error): void {
    if (this.waiter) {
      const waiter = this.waiter
      this.waiter = null
      waiter.reject(err)
    }
  }
}

export class BambuTunnelClient {
  private readonly config: Required<TunnelConfig>
  private readonly connector: TunnelConnector
  private queue: Promise<void> = Promise.resolve()

  constructor(config: TunnelConfig, connector: TunnelConnector = defaultTunnelConnector) {
    this.config = {
      ip: config.ip,
      accessCode: config.accessCode,
      port: config.port ?? DEFAULT_TUNNEL_PORT,
      timeoutMs: config.timeoutMs ?? DEFAULT_TUNNEL_TIMEOUT_MS,
    }
    this.connector = connector
  }

  async getMediaAbility(): Promise<TunnelMediaAbility> {
    return this.withSession(async (session) => {
      const sequence = session.nextCmdSeq()
      session.sendCtrlJson({
        mtype: MTYPE_CTRL_JSON,
        cmdtype: CMD_REQUEST_MEDIA_ABILITY,
        sequence,
        req: {
          peer: 'studio',
          api_version: 2,
        },
      })

      const { json } = await session.readMatchingCtrlFrame(
        CMD_REQUEST_MEDIA_ABILITY,
        sequence,
        this.config.timeoutMs,
      )
      if (json.result !== RESULT_OK)
        throw new Error(`Tunnel media ability failed (result=${String(json.result)})`)

      const reply = isRecord(json.reply)
        ? json.reply
        : {}
      return {
        storage: parseStringArray(reply.storage),
        uploadStorage: parseStringArray(reply.upload_storage),
      }
    })
  }

  async listPrintFiles(): Promise<PrinterFile[]> {
    return this.withSession(async (session) => {
      const entries = await this.listInfoEntries(session, 'model', 'listPrintFiles')
      const filesByPath = new Map<string, PrinterFile>()
      for (const entry of entries) {
        if (!PRINT_FILE_PATTERN.test(entry.name))
          continue
        if (!filesByPath.has(entry.path)) {
          filesByPath.set(entry.path, {
            ...entry,
            storage: 'internal',
          })
        }
      }
      return [
        ...filesByPath.values(),
      ]
    })
  }

  async listTimelapses(): Promise<PrinterFile[]> {
    return this.withSession(async (session) => {
      const entries = await this.listInfoEntries(session, 'timelapse', 'listTimelapses')
      return entries
        .filter(entry => isValidTimelapseFilename(entry.name))
        .map(entry => ({
          ...entry,
          storage: 'internal' as const,
        }))
    })
  }

  private async listInfoEntries(
    session: TunnelSession,
    type: 'model' | 'timelapse',
    operationName: string,
  ): Promise<Array<{ name: string, path: string, size: number, modifiedAt: string }>> {
    const sequence = session.nextCmdSeq()
    session.sendCtrlJson({
      mtype: MTYPE_CTRL_JSON,
      cmdtype: CMD_LIST_INFO,
      sequence,
      req: {
        type,
        api_version: 2,
        notify: 'DETAIL',
        storage: 'internal',
      },
    })

    const entries: Array<{ name: string, path: string, size: number, modifiedAt: string }> = []
    for (let frameCount = 0; frameCount < MAX_LIST_INFO_FRAMES; frameCount += 1) {
      const { json } = await session.readMatchingCtrlFrame(
        CMD_LIST_INFO,
        sequence,
        this.config.timeoutMs,
      )
      if (json.result === RESULT_STORAGE_UNAVAILABLE)
        return []
      if (json.result !== RESULT_OK && json.result !== RESULT_CONTINUE)
        throw new Error(`Tunnel ${operationName} failed (result=${String(json.result)})`)

      const reply = isRecord(json.reply)
        ? json.reply
        : {}
      entries.push(...parseListInfoEntries(reply))

      if (json.result === RESULT_OK)
        return entries
    }

    throw new Error(`Tunnel ${operationName} exceeded maximum frame limit`)
  }

  async uploadPrintFile(options: UploadPrintFileOptions): Promise<PrinterFile> {
    if (!isValidPrintFilename(options.filename))
      throw new Error('Invalid print filename')
    if (!Number.isSafeInteger(options.size) || options.size <= 0)
      throw new Error('Print file size must be greater than zero')
    if (!MD5_HEX_PATTERN.test(options.md5))
      throw new Error('Invalid file MD5 checksum')

    const normalizedMd5 = options.md5.toLowerCase()
    const { signal } = options
    if (signal?.aborted)
      throw createAbortError(signal)

    return new Promise<PrinterFile>((resolveUpload, rejectUpload) => {
      let settled = false
      const settleResolve = (file: PrinterFile): void => {
        if (settled)
          return
        settled = true
        resolveUpload(file)
      }
      const settleReject = (err: unknown): void => {
        if (settled)
          return
        settled = true
        rejectUpload(err)
      }

      const onPreStartAbort = (): void => {
        settleReject(createAbortError(signal))
      }
      signal?.addEventListener('abort', onPreStartAbort, { once: true })

      void this.enqueue(async () => {
        signal?.removeEventListener('abort', onPreStartAbort)
        if (signal?.aborted) {
          settleReject(createAbortError(signal))
          return
        }

        let session: TunnelSession | null = null
        let stream: Readable | null = null
        const swallowStreamError = (): void => {}

        const onSignalAbort = (): void => {
          session?.close()
          if (stream && !stream.destroyed)
            stream.destroy()
          settleReject(createAbortError(signal))
        }
        signal?.addEventListener('abort', onSignalAbort, { once: true })

        try {
          session = await this.openSession(signal)
          if (signal?.aborted) {
            settleReject(createAbortError(signal))
            return
          }

          const sequence = session.nextCmdSeq()
          session.sendCtrlJson({
            mtype: MTYPE_CTRL_JSON,
            cmdtype: CMD_FILE_UPLOAD,
            sequence,
            req: {
              type: 'model',
              storage: 'emmc',
              path: options.filename,
              total: options.size,
            },
          })

          const { json: initJson } = await session.readMatchingCtrlFrame(
            CMD_FILE_UPLOAD,
            sequence,
            this.config.timeoutMs,
            signal,
          )
          if (initJson.result === RESULT_STORAGE_UNAVAILABLE)
            throw new Error('Internal storage is unavailable')
          if (initJson.result !== RESULT_CONTINUE && initJson.result !== RESULT_OK)
            throw new Error(`Tunnel file upload init failed (result=${String(initJson.result)})`)

          const initReply = isRecord(initJson.reply)
            ? initJson.reply
            : {}
          const rawChunkSize = parseFiniteInt(initReply.chunk_size)
          const chunkSizeBytes = rawChunkSize !== undefined && rawChunkSize > 0
            ? Math.min(
                MAX_UPLOAD_CHUNK_BYTES,
                Math.max(MIN_UPLOAD_CHUNK_BYTES, rawChunkSize <= 1024
                  ? rawChunkSize * 1024
                  : rawChunkSize),
              )
            : DEFAULT_UPLOAD_CHUNK_BYTES

          const startOffset = parseFiniteInt(initReply.offset) ?? 0
          if (startOffset < 0 || startOffset > options.size)
            throw new Error(`Invalid tunnel upload offset (${startOffset})`)

          let finalReply: Record<string, unknown> = initReply

          if (!(initJson.result === RESULT_OK && startOffset === options.size)) {
            stream = options.openStream()
            stream.on('error', swallowStreamError)

            let streamPosition = 0
            let offset = startOffset
            let fragId = 0
            const pendingChunks: Buffer[] = []
            let pendingBytes = 0

            const sendChunk = async (chunkOffset: number, chunk: Buffer, isLast: boolean): Promise<void> => {
              const req: Record<string, unknown> = {
                frag_id: fragId,
                offset: chunkOffset,
                size: chunk.length,
              }
              if (isLast)
                req.file_md5 = normalizedMd5

              const header = Buffer.from(JSON.stringify({
                mtype: MTYPE_CTRL_JSON,
                cmdtype: CMD_FILE_UPLOAD,
                sequence,
                req,
              }), 'utf8')
              const payload = Buffer.concat([
                header,
                Buffer.from('\n\n', 'ascii'),
                chunk,
              ])
              await session!.sendFrameWithBackpressure(MAGIC_CTRL_REQ, payload, signal)
              fragId += 1
            }

            for await (const rawPiece of stream) {
              if (signal?.aborted)
                throw createAbortError(signal)
              let piece = Buffer.isBuffer(rawPiece)
                ? rawPiece
                : Buffer.from(rawPiece)

              if (streamPosition + piece.length <= startOffset) {
                streamPosition += piece.length
                continue
              }
              if (streamPosition < startOffset) {
                const skip = startOffset - streamPosition
                piece = piece.subarray(skip)
                streamPosition += skip
              }
              streamPosition += piece.length
              pendingChunks.push(piece)
              pendingBytes += piece.length

              while (pendingBytes >= chunkSizeBytes) {
                const combined = pendingChunks.length === 1
                  ? pendingChunks[0]!
                  : Buffer.concat(pendingChunks, pendingBytes)
                const chunk = combined.subarray(0, chunkSizeBytes)
                const remainder = combined.subarray(chunkSizeBytes)
                pendingChunks.length = 0
                if (remainder.length > 0)
                  pendingChunks.push(remainder)
                pendingBytes = remainder.length

                const isLast = offset + chunk.length >= options.size
                await sendChunk(offset, chunk, isLast)
                offset += chunk.length
              }
            }

            if (signal?.aborted)
              throw createAbortError(signal)

            if (pendingBytes > 0) {
              const chunk = pendingChunks.length === 1
                ? pendingChunks[0]!
                : Buffer.concat(pendingChunks, pendingBytes)
              const isLast = offset + chunk.length >= options.size
              await sendChunk(offset, chunk, isLast)
              offset += chunk.length
            }

            if (offset !== options.size)
              throw new Error(`Upload stream size mismatch (expected ${options.size} bytes, got ${offset})`)

            while (true) {
              const { json: doneJson } = await session.readMatchingCtrlFrame(
                CMD_FILE_UPLOAD,
                sequence,
                this.config.timeoutMs,
                signal,
              )
              if (doneJson.result === RESULT_CONTINUE)
                continue
              if (doneJson.result !== RESULT_OK)
                throw new Error(`Tunnel file upload failed (result=${String(doneJson.result)})`)
              if (isRecord(doneJson.reply))
                finalReply = doneJson.reply
              break
            }
          }

          const resolvedPath = typeof finalReply.path === 'string' && finalReply.path.trim().length > 0
            ? finalReply.path.trim()
            : options.filename

          settleResolve({
            name: options.filename,
            path: resolvedPath,
            size: options.size,
            modifiedAt: new Date().toISOString(),
            storage: 'internal',
          })
        }
        catch (err) {
          if (signal?.aborted)
            settleReject(createAbortError(signal))
          else
            settleReject(err)
        }
        finally {
          signal?.removeEventListener('abort', onSignalAbort)
          if (stream) {
            stream.off('error', swallowStreamError)
            if (!stream.destroyed)
              stream.destroy()
          }
          session?.close()
        }
      })
    })
  }

  async streamTimelapse(
    filename: string,
    options: StreamTimelapseOptions = {},
  ): Promise<Readable> {
    if (!isValidTimelapseFilename(filename))
      throw new Error('Invalid timelapse filename')

    const { signal } = options
    if (signal?.aborted)
      throw createAbortError(signal)

    const stallTimeoutMs = options.stallTimeoutMs !== undefined
      && Number.isFinite(options.stallTimeoutMs)
      && options.stallTimeoutMs > 0
      ? options.stallTimeoutMs
      : DEFAULT_STREAM_STALL_TIMEOUT_MS
    const remotePath = `${INTERNAL_TIMELAPSE_DIRECTORY}/${filename}`

    return new Promise<Readable>((resolveStream, rejectStream) => {
      let settled = false
      const settleResolve = (stream: Readable): void => {
        if (settled)
          return
        settled = true
        resolveStream(stream)
      }
      const settleReject = (err: unknown): void => {
        if (settled)
          return
        settled = true
        rejectStream(err)
      }

      const onPreStartAbort = (): void => {
        settleReject(createAbortError(signal))
      }
      signal?.addEventListener('abort', onPreStartAbort, { once: true })

      void this.enqueue(async () => {
        signal?.removeEventListener('abort', onPreStartAbort)
        if (signal?.aborted) {
          settleReject(createAbortError(signal))
          return
        }

        const passThrough = new PassThrough()
        let session: TunnelSession | null = null
        let aborted = false
        let stalled = false
        let stallTimer: ReturnType<typeof setTimeout> | null = null
        let deferredStreamError: Error | null = null
        let errorGuardAttached = true
        let drainAbort: (() => void) | null = null

        const clearStallTimer = (): void => {
          if (stallTimer) {
            clearTimeout(stallTimer)
            stallTimer = null
          }
        }

        const closeSessionAndStream = (): void => {
          clearStallTimer()
          session?.close()
          drainAbort?.()
        }

        const armStallTimer = (): void => {
          clearStallTimer()
          if (aborted || stalled || passThrough.destroyed || passThrough.writableEnded)
            return
          stallTimer = setTimeout(() => {
            stallTimer = null
            if (aborted || stalled || passThrough.destroyed || passThrough.writableEnded)
              return
            if (!passThrough.writableNeedDrain && passThrough.readableLength === 0) {
              armStallTimer()
              return
            }
            stalled = true
            closeSessionAndStream()
            if (!passThrough.destroyed)
              passThrough.destroy()
          }, stallTimeoutMs)
          stallTimer.unref()
        }

        const internalErrorGuard = (err: Error): void => {
          if (!deferredStreamError)
            deferredStreamError = err
          errorGuardAttached = false
          passThrough.off('error', internalErrorGuard)
        }

        const onNewListener = (event: string | symbol, listener: (...args: unknown[]) => void): void => {
          if (event !== 'error' || listener === internalErrorGuard)
            return
          if (errorGuardAttached) {
            errorGuardAttached = false
            passThrough.off('error', internalErrorGuard)
          }
          passThrough.off('newListener', onNewListener)
          if (deferredStreamError) {
            const pending = deferredStreamError
            deferredStreamError = null
            queueMicrotask(() => {
              if (passThrough.listenerCount('error') > 0)
                passThrough.emit('error', pending)
            })
          }
        }

        const cleanupErrorGuard = (): void => {
          if (errorGuardAttached) {
            errorGuardAttached = false
            passThrough.off('error', internalErrorGuard)
            passThrough.off('newListener', onNewListener)
          }
        }

        const onPassThroughClose = (): void => {
          closeSessionAndStream()
        }

        const onSignalAbort = (): void => {
          if (aborted)
            return
          aborted = true
          closeSessionAndStream()
          if (!settled)
            settleReject(createAbortError(signal))
          if (!passThrough.destroyed)
            passThrough.destroy()
        }

        let dataProgressAttached = false
        const onConsumerProgress = (): void => {
          armStallTimer()
        }

        const onConsumerResume = (): void => {
          armStallTimer()
          if (!dataProgressAttached) {
            dataProgressAttached = true
            passThrough.on('data', onConsumerProgress)
          }
        }

        const onReadable = (): void => {
          settleResolve(passThrough)
          armStallTimer()
        }

        const writeChunk = async (chunk: Buffer): Promise<void> => {
          if (aborted || stalled || passThrough.destroyed)
            return
          const ok = passThrough.write(chunk)
          if (ok)
            return
          await new Promise<void>((resolve) => {
            const done = (): void => {
              passThrough.off('drain', done)
              passThrough.off('close', done)
              drainAbort = null
              resolve()
            }
            drainAbort = done
            passThrough.once('drain', done)
            passThrough.once('close', done)
          })
        }

        passThrough.on('error', internalErrorGuard)
        passThrough.on('newListener', onNewListener)
        passThrough.once('close', cleanupErrorGuard)
        passThrough.once('close', onPassThroughClose)
        passThrough.once('readable', onReadable)
        passThrough.on('drain', onConsumerProgress)
        passThrough.on('resume', onConsumerResume)
        signal?.addEventListener('abort', onSignalAbort, { once: true })

        try {
          session = await this.openSession(signal)
          if (aborted || stalled || signal?.aborted || passThrough.destroyed) {
            if (!settled)
              settleReject(createAbortError(signal))
            return
          }

          const sequence = session.nextCmdSeq()
          session.sendCtrlJson({
            mtype: MTYPE_CTRL_JSON,
            cmdtype: CMD_FILE_DOWNLOAD,
            sequence,
            req: {
              path: remotePath,
              offset: 0,
            },
          })

          while (true) {
            if (aborted || stalled || passThrough.destroyed)
              break

            const { json, binary } = await session.readMatchingCtrlFrame(
              CMD_FILE_DOWNLOAD,
              sequence,
              this.config.timeoutMs,
              signal,
            )

            const result = json.result
            if (result === RESULT_FILE_READ_WRITE_ERR || result === RESULT_FILE_CHECK_ERR)
              throw new FtpsNotFoundError(filename)
            if (result !== RESULT_CONTINUE && result !== RESULT_OK)
              throw new Error(`Tunnel file download failed (result=${String(result)})`)

            const reply = isRecord(json.reply)
              ? json.reply
              : {}
            const isMetaParamChunk = typeof reply.mem_dl_param_size === 'number' && reply.mem_dl_param_size > 0
            if (binary.length > 0 && !isMetaParamChunk)
              await writeChunk(binary)

            if (result === RESULT_OK)
              break
          }

          if (!aborted && !stalled && !passThrough.writableEnded && !passThrough.destroyed)
            passThrough.end()
          if (!aborted && !stalled)
            settleResolve(passThrough)
        }
        catch (err) {
          if (aborted || stalled) {
            if (!settled)
              settleReject(createAbortError(signal))
            if (!passThrough.destroyed)
              passThrough.destroy()
            return
          }

          if (!settled) {
            passThrough.off('close', onPassThroughClose)
            passThrough.off('newListener', onNewListener)
            passThrough.destroy()
            settleReject(err)
          }
          else if (!passThrough.destroyed) {
            passThrough.destroy(err instanceof Error
              ? err
              : new Error('Tunnel timelapse stream failed'))
          }
        }
        finally {
          clearStallTimer()
          drainAbort = null
          signal?.removeEventListener('abort', onSignalAbort)
          passThrough.off('close', onPassThroughClose)
          passThrough.off('readable', onReadable)
          passThrough.off('data', onConsumerProgress)
          passThrough.off('drain', onConsumerProgress)
          passThrough.off('resume', onConsumerResume)
          session?.close()
        }
      })
    })
  }

  async downloadPrintFile(
    filePath: string,
    options: DownloadPrintFileOptions = {},
  ): Promise<Buffer> {
    const normalizedPath = normalizePrintFilePath(filePath)
    if (!normalizedPath)
      throw new Error('Invalid print file path')

    const { signal } = options
    if (signal?.aborted)
      throw createAbortError(signal)

    const maxBytes = options.maxBytes ?? 128 * 1024 * 1024
    const remotePath = `/${normalizedPath}`

    return this.enqueue(async () => {
      const session = await this.openSession(signal)
      try {
        const sequence = session.nextCmdSeq()
        session.sendCtrlJson({
          mtype: MTYPE_CTRL_JSON,
          cmdtype: CMD_FILE_DOWNLOAD,
          sequence,
          req: {
            path: remotePath,
            offset: 0,
          },
        })

        const chunks: Buffer[] = []
        let totalBytes = 0

        while (true) {
          if (signal?.aborted)
            throw createAbortError(signal)

          const { json, binary } = await session.readMatchingCtrlFrame(
            CMD_FILE_DOWNLOAD,
            sequence,
            this.config.timeoutMs,
            signal,
          )

          const result = json.result
          if (result === RESULT_FILE_READ_WRITE_ERR || result === RESULT_FILE_CHECK_ERR)
            throw new FtpsNotFoundError(filePath)
          if (result !== RESULT_CONTINUE && result !== RESULT_OK)
            throw new Error(`Tunnel file download failed (result=${String(result)})`)

          const reply = isRecord(json.reply)
            ? json.reply
            : {}
          const isMetaParamChunk = typeof reply.mem_dl_param_size === 'number' && reply.mem_dl_param_size > 0
          if (binary.length > 0 && !isMetaParamChunk) {
            totalBytes += binary.length
            if (totalBytes > maxBytes)
              throw new Error(`Downloaded file exceeds maximum allowed size (${maxBytes} bytes)`)
            chunks.push(binary)
          }

          if (result === RESULT_OK)
            break
        }

        return Buffer.concat(chunks)
      }
      finally {
        session.close()
      }
    })
  }

  private enqueue<T>(operation: () => Promise<T>): Promise<T> {
    const run = this.queue.then(operation, operation)
    this.queue = run.then(
      () => undefined,
      () => undefined,
    )
    return run
  }

  private async openSession(signal?: AbortSignal): Promise<TunnelSession> {
    if (signal?.aborted)
      throw createAbortError(signal)

    const socket = await this.connector({
      host: this.config.ip,
      port: this.config.port,
      rejectUnauthorized: false,
      timeoutMs: this.config.timeoutMs,
    })

    const session = new TunnelSession(socket)
    try {
      if (signal?.aborted)
        throw createAbortError(signal)

      // 1. Subchannel 0x01 login
      const loginPayload = buildLoginPayload('bblp', this.config.accessCode)
      session.sendFrame(MAGIC_LOGIN_REQ, loginPayload)
      const loginAck = await session.readFrame(this.config.timeoutMs, signal)
      if (loginAck.magic !== MAGIC_LOGIN_RES)
        throw new Error(`Unexpected tunnel login response magic (0x${loginAck.magic.toString(16)})`)

      // 2. Subchannel 0x02 CTRL setup (StartStreamEx)
      session.sendCtrlJson({
        sequence: 0,
        mtype: MTYPE_CTRL_SETUP,
        req: {
          t_av: 1,
          mtype: MTYPE_CTRL_JSON,
          peer_t: 3,
          pid: '00000001',
          ver: CLIENT_VERSION,
        },
      })
      const { json: setupJson } = await session.readMatchingCtrlSetup(this.config.timeoutMs, signal)
      if (setupJson.result !== RESULT_OK)
        throw new Error('Tunnel CTRL setup failed')

      return session
    }
    catch (err) {
      session.close()
      throw err
    }
  }

  private async withSession<T>(fn: (session: TunnelSession) => Promise<T>): Promise<T> {
    return this.enqueue(async () => {
      const session = await this.openSession()
      try {
        return await fn(session)
      }
      finally {
        session.close()
      }
    })
  }
}
