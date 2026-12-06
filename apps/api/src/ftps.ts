import type { AccessOptions, FileInfo } from 'basic-ftp'
import type { Readable, Writable } from 'node:stream'
import { PassThrough } from 'node:stream'
import { Client } from 'basic-ftp'

export interface FtpsConfig {
  ip: string
  accessCode: string
  port?: number
  timeoutMs?: number
}

export interface SdCardFile {
  name: string
  path: string
  size: number
  modifiedAt: string
}

export interface FtpClientLike {
  access: (options: AccessOptions) => Promise<unknown>
  list: (path?: string) => Promise<Pick<FileInfo, 'name' | 'size' | 'rawModifiedAt' | 'isFile'>[]>
  downloadTo: (destination: Writable, fromRemotePath: string) => Promise<unknown>
  close: () => void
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
const PRINT_FILE_PATTERN = /\.(?:3mf|gcode)$/i
const TIMELAPSE_FILENAME_PATTERN = /^[\w.-]+\.mp4$/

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

  async listPrintFiles(directories: string | readonly string[] = DEFAULT_PRINT_DIRECTORIES): Promise<SdCardFile[]> {
    const rawDirs = typeof directories === 'string'
      ? [directories]
      : directories
    const normalizedDirs = [
      ...new Set(rawDirs.map(normalizeDirectory)),
    ]

    return this.withClient(async (client) => {
      const filesByPath = new Map<string, SdCardFile>()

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
            })
          }
        }
      }

      return [
        ...filesByPath.values(),
      ]
    })
  }

  async listTimelapses(directory = DEFAULT_TIMELAPSE_DIRECTORY): Promise<SdCardFile[]> {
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

  async streamTimelapse(
    filename: string,
    directory = DEFAULT_TIMELAPSE_DIRECTORY,
  ): Promise<Readable> {
    if (!isValidTimelapseFilename(filename))
      throw new Error('Invalid timelapse filename')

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

      void this.enqueue(async () => {
        const client = this.createClient()
        const passThrough = new PassThrough()
        const onAbort = (): void => {
          client.close()
        }

        passThrough.once('close', onAbort)
        passThrough.once('readable', () => {
          settleResolve(passThrough)
        })

        try {
          await this.connectClient(client)
          await client.downloadTo(passThrough, remotePath)
          if (!passThrough.writableEnded && !passThrough.destroyed)
            passThrough.end()
          settleResolve(passThrough)
        }
        catch (err) {
          const mappedErr = isFtpNotFoundError(err)
            ? new FtpsNotFoundError(filename)
            : err
          if (!settled) {
            passThrough.off('close', onAbort)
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
          passThrough.off('close', onAbort)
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
