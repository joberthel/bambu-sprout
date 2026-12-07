import type { AccessOptions, FileInfo } from 'basic-ftp'
import type { Readable, Writable } from 'node:stream'
import type { StorageSource } from './mqtt.js'
import { Buffer } from 'node:buffer'
import { Writable as NodeWritable, PassThrough } from 'node:stream'
import { Client } from 'basic-ftp'
import { isValidPrintFilename, normalizePrintFilePath } from './mqtt.js'

export { isValidPrintFilename }
export type { StorageSource }

export interface FtpsConfig {
  ip: string
  accessCode: string
  port?: number
  timeoutMs?: number
}

export interface PrinterFile {
  name: string
  path: string
  size: number
  modifiedAt: string
  storage: StorageSource
}

export interface FtpClientLike {
  access: (options: AccessOptions) => Promise<unknown>
  list: (path?: string) => Promise<Pick<FileInfo, 'name' | 'size' | 'rawModifiedAt' | 'isFile'>[]>
  downloadTo: (destination: Writable, fromRemotePath: string) => Promise<unknown>
  uploadFrom?: (source: Readable | string, toRemotePath: string) => Promise<unknown>
  close: () => void
}

export interface StreamTimelapseOptions {
  directory?: string
  storage?: StorageSource
  signal?: AbortSignal
  stallTimeoutMs?: number
}

export interface UploadPrintFileOptions {
  filename: string
  size: number
  md5: string
  storage?: StorageSource
  directory?: string
  signal?: AbortSignal
  openStream: () => Readable
}

export interface DownloadPrintFileOptions {
  storage?: StorageSource
  signal?: AbortSignal
  maxBytes?: number
}

export class FtpsNotFoundError extends Error {
  readonly code = 550

  constructor(resource: string) {
    super(`FTPS resource not found: ${resource}`)
    this.name = 'FtpsNotFoundError'
  }
}

export const DEFAULT_PRINT_DIRECTORIES = ['/', '/cache', '/model'] as const
export const DEFAULT_TIMELAPSE_DIRECTORY = '/timelapse'

const DEFAULT_FTPS_PORT = 990
const DEFAULT_FTPS_TIMEOUT_MS = 15_000
const DEFAULT_STREAM_STALL_TIMEOUT_MS = 15_000
const DEFAULT_MAX_DOWNLOAD_BYTES = 128 * 1024 * 1024
const PRINT_FILE_PATTERN = /\.(?:3mf|gcode)$/i
const TIMELAPSE_FILENAME_PATTERN = /^[\w.-]+\.mp4$/

function createAbortError(signal?: AbortSignal): Error {
  const reason: unknown = signal?.reason
  if (reason instanceof Error)
    return reason
  const err = new Error('Timelapse stream aborted')
  err.name = 'AbortError'
  return err
}

export function isValidTimelapseFilename(name: string): boolean {
  if (name.length === 0 || name.length > 255 || name.startsWith('.') || name.includes('..'))
    return false
  return TIMELAPSE_FILENAME_PATTERN.test(name)
}

export function isFtpNotFoundError(err: unknown): boolean {
  if (err instanceof FtpsNotFoundError)
    return true
  return typeof err === 'object'
    && err !== null
    && 'code' in err
    && (err as { code?: unknown }).code === 550
}

function normalizeDirectory(directory: string): string {
  const trimmed = directory.trim().replace(/\/+$/g, '')
  if (trimmed.length === 0 || trimmed === '/')
    return '/'
  return trimmed.startsWith('/')
    ? trimmed
    : `/${trimmed}`
}

function joinRemotePath(directory: string, filename: string): string {
  const normalizedDir = normalizeDirectory(directory)
  return normalizedDir === '/'
    ? `/${filename}`
    : `${normalizedDir}/${filename}`
}

export class BambuFtpsClient {
  private readonly config: Required<FtpsConfig>
  private readonly createClient: () => FtpClientLike
  private queue: Promise<void> = Promise.resolve()

  constructor(config: FtpsConfig, createClient?: () => FtpClientLike) {
    this.config = {
      ip: config.ip,
      accessCode: config.accessCode,
      port: config.port ?? DEFAULT_FTPS_PORT,
      timeoutMs: config.timeoutMs ?? DEFAULT_FTPS_TIMEOUT_MS,
    }
    this.createClient = createClient ?? (() => new Client(this.config.timeoutMs))
  }

  async listPrintFiles(directories: string | readonly string[] = DEFAULT_PRINT_DIRECTORIES): Promise<PrinterFile[]> {
    const rawDirs = typeof directories === 'string'
      ? [directories]
      : directories
    const normalizedDirs = [
      ...new Set(rawDirs.map(normalizeDirectory)),
    ]

    return this.withClient(async (client) => {
      const filesByPath = new Map<string, PrinterFile>()

      for (const directory of normalizedDirs) {
        let entries: Pick<FileInfo, 'name' | 'size' | 'rawModifiedAt' | 'isFile'>[]
        try {
          entries = await client.list(directory)
        }
        catch (err) {
          if (isFtpNotFoundError(err))
            continue
          throw err
        }

        for (const entry of entries) {
          if (!entry.isFile || !PRINT_FILE_PATTERN.test(entry.name))
            continue
          const filePath = joinRemotePath(directory, entry.name)
          if (!filesByPath.has(filePath)) {
            filesByPath.set(filePath, {
              name: entry.name,
              path: filePath,
              size: entry.size,
              modifiedAt: entry.rawModifiedAt,
              storage: 'usb',
            })
          }
        }
      }

      return [
        ...filesByPath.values(),
      ]
    })
  }

  async listTimelapses(directory = DEFAULT_TIMELAPSE_DIRECTORY): Promise<PrinterFile[]> {
    const normalizedDir = normalizeDirectory(directory)

    return this.withClient(async (client) => {
      let entries: Pick<FileInfo, 'name' | 'size' | 'rawModifiedAt' | 'isFile'>[]
      try {
        entries = await client.list(normalizedDir)
      }
      catch (err) {
        if (isFtpNotFoundError(err))
          return []
        throw err
      }

      return entries
        .filter(entry => entry.isFile && isValidTimelapseFilename(entry.name))
        .map(entry => ({
          name: entry.name,
          path: joinRemotePath(normalizedDir, entry.name),
          size: entry.size,
          modifiedAt: entry.rawModifiedAt,
          storage: 'usb' as const,
        }))
    })
  }

  async downloadTimelapse(
    filename: string,
    destination: Writable,
    directory = DEFAULT_TIMELAPSE_DIRECTORY,
  ): Promise<void> {
    if (!isValidTimelapseFilename(filename))
      throw new Error('Invalid timelapse filename')

    const remotePath = joinRemotePath(directory, filename)
    await this.withClient(async (client) => {
      try {
        await client.downloadTo(destination, remotePath)
      }
      catch (err) {
        if (isFtpNotFoundError(err))
          throw new FtpsNotFoundError(filename)
        throw err
      }
    })
  }

  async downloadPrintFile(
    filePath: string,
    options: DownloadPrintFileOptions = {},
  ): Promise<Buffer> {
    const normalizedPath = normalizePrintFilePath(filePath)
    if (!normalizedPath)
      throw new Error('Invalid print file path')
    if (options.signal?.aborted)
      throw createAbortError(options.signal)

    const maxBytes = options.maxBytes ?? DEFAULT_MAX_DOWNLOAD_BYTES
    const remotePath = `/${normalizedPath}`
    const chunks: Buffer[] = []
    let totalBytes = 0

    const destination = new NodeWritable({
      write(chunk, _encoding, callback) {
        const buf = Buffer.isBuffer(chunk)
          ? chunk
          : Buffer.from(chunk)
        totalBytes += buf.length
        if (totalBytes > maxBytes) {
          callback(new Error(`Downloaded file exceeds maximum allowed size (${maxBytes} bytes)`))
          return
        }
        chunks.push(buf)
        callback()
      },
    })

    await this.withClient(async (client) => {
      if (options.signal?.aborted)
        throw createAbortError(options.signal)
      try {
        await client.downloadTo(destination, remotePath)
      }
      catch (err) {
        if (isFtpNotFoundError(err))
          throw new FtpsNotFoundError(filePath)
        throw err
      }
    })

    return Buffer.concat(chunks)
  }

  async uploadPrintFile(options: UploadPrintFileOptions): Promise<PrinterFile> {
    if (!isValidPrintFilename(options.filename))
      throw new Error('Invalid print filename')
    if (!Number.isSafeInteger(options.size) || options.size <= 0)
      throw new Error('Print file size must be greater than zero')

    const { signal } = options
    if (signal?.aborted)
      throw createAbortError(signal)

    const remotePath = joinRemotePath(options.directory ?? '/', options.filename)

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

        const client = this.createClient()
        if (!client.uploadFrom) {
          settleReject(new Error('FTPS client does not support file uploads'))
          return
        }

        let stream: Readable | null = null
        let aborted = false
        const swallowStreamError = (): void => {}

        const onSignalAbort = (): void => {
          if (aborted)
            return
          aborted = true
          client.close()
          if (stream && !stream.destroyed)
            stream.destroy()
          settleReject(createAbortError(signal))
        }

        signal?.addEventListener('abort', onSignalAbort, { once: true })

        try {
          await this.connectClient(client)
          if (signal?.aborted) {
            onSignalAbort()
            return
          }

          stream = options.openStream()
          stream.on('error', swallowStreamError)
          await client.uploadFrom(stream, remotePath)

          if (aborted || signal?.aborted) {
            settleReject(createAbortError(signal))
            return
          }

          settleResolve({
            name: options.filename,
            path: remotePath,
            size: options.size,
            modifiedAt: new Date().toISOString(),
            storage: 'usb',
          })
        }
        catch (err) {
          if (aborted || signal?.aborted) {
            settleReject(createAbortError(signal))
            return
          }
          settleReject(err)
        }
        finally {
          signal?.removeEventListener('abort', onSignalAbort)
          if (stream) {
            stream.off('error', swallowStreamError)
            if (!stream.destroyed)
              stream.destroy()
          }
          client.close()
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

    const directory = options.directory ?? DEFAULT_TIMELAPSE_DIRECTORY
    const stallTimeoutMs = options.stallTimeoutMs !== undefined
      && Number.isFinite(options.stallTimeoutMs)
      && options.stallTimeoutMs > 0
      ? options.stallTimeoutMs
      : DEFAULT_STREAM_STALL_TIMEOUT_MS
    const remotePath = joinRemotePath(directory, filename)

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

        const client = this.createClient()
        const passThrough = new PassThrough()
        let aborted = false
        let stalled = false
        let stallTimer: ReturnType<typeof setTimeout> | null = null
        let deferredStreamError: Error | null = null
        let errorGuardAttached = true

        const clearStallTimer = (): void => {
          if (stallTimer) {
            clearTimeout(stallTimer)
            stallTimer = null
          }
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
            client.close()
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
          clearStallTimer()
          client.close()
        }

        const onSignalAbort = (): void => {
          if (aborted)
            return
          aborted = true
          clearStallTimer()
          if (!settled)
            settleReject(createAbortError(signal))
          client.close()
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

        passThrough.on('error', internalErrorGuard)
        passThrough.on('newListener', onNewListener)
        passThrough.once('close', cleanupErrorGuard)
        passThrough.once('close', onPassThroughClose)
        passThrough.once('readable', onReadable)
        passThrough.on('drain', onConsumerProgress)
        passThrough.on('resume', onConsumerResume)
        signal?.addEventListener('abort', onSignalAbort, { once: true })

        try {
          await this.connectClient(client)
          if (signal?.aborted) {
            onSignalAbort()
            return
          }
          await client.downloadTo(passThrough, remotePath)
          if (!passThrough.writableEnded && !passThrough.destroyed)
            passThrough.end()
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

          const mappedErr = isFtpNotFoundError(err)
            ? new FtpsNotFoundError(filename)
            : err
          if (!settled) {
            passThrough.off('close', onPassThroughClose)
            passThrough.off('newListener', onNewListener)
            passThrough.destroy()
            settleReject(mappedErr)
          }
          else if (!passThrough.destroyed) {
            passThrough.destroy(mappedErr instanceof Error
              ? mappedErr
              : new Error('Timelapse stream failed'))
          }
        }
        finally {
          clearStallTimer()
          signal?.removeEventListener('abort', onSignalAbort)
          passThrough.off('close', onPassThroughClose)
          passThrough.off('readable', onReadable)
          passThrough.off('data', onConsumerProgress)
          passThrough.off('drain', onConsumerProgress)
          passThrough.off('resume', onConsumerResume)
          client.close()
        }
      })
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

  private async connectClient(client: FtpClientLike): Promise<void> {
    await client.access({
      host: this.config.ip,
      port: this.config.port,
      user: 'bblp',
      password: this.config.accessCode,
      secure: 'implicit',
      secureOptions: {
        rejectUnauthorized: false,
      },
    })
  }

  private async withClient<T>(fn: (client: FtpClientLike) => Promise<T>): Promise<T> {
    return this.enqueue(async () => {
      const client = this.createClient()
      try {
        await this.connectClient(client)
        return await fn(client)
      }
      finally {
        client.close()
      }
    })
  }
}
