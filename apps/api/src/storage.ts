import type { Buffer } from 'node:buffer'
import type { Readable } from 'node:stream'
import type { DownloadPrintFileOptions, PrinterFile, StreamTimelapseOptions, UploadPrintFileOptions } from './ftps.js'
import type { FtpsLike } from './server.js'
import { FtpsNotFoundError, isFtpNotFoundError, isValidPrintFilename, isValidTimelapseFilename } from './ftps.js'
import { normalizePrintFilePath } from './mqtt.js'

export interface StorageSourceClient {
  listPrintFiles: () => Promise<PrinterFile[]>
  listTimelapses: () => Promise<PrinterFile[]>
  streamTimelapse: (filename: string, options?: StreamTimelapseOptions) => Promise<Readable>
  uploadPrintFile: (options: UploadPrintFileOptions) => Promise<PrinterFile>
  downloadPrintFile?: (filePath: string, options?: DownloadPrintFileOptions) => Promise<Buffer>
}

export interface PrinterStorageClientOptions {
  internal: StorageSourceClient
  usb: StorageSourceClient
}

function mergeFiles(internalFiles: PrinterFile[], usbFiles: PrinterFile[]): PrinterFile[] {
  const seen = new Set<string>()
  const merged: PrinterFile[] = []

  for (const file of [
    ...internalFiles,
    ...usbFiles,
  ]) {
    const key = `${file.storage}:${file.path}`
    if (seen.has(key))
      continue
    seen.add(key)
    merged.push(file)
  }

  return merged
}

function createAbortError(signal?: AbortSignal): Error {
  const reason: unknown = signal?.reason
  if (reason instanceof Error)
    return reason
  const err = new Error('Timelapse stream aborted')
  err.name = 'AbortError'
  return err
}

export class PrinterStorageClient implements FtpsLike {
  private readonly internal: StorageSourceClient
  private readonly usb: StorageSourceClient

  constructor(options: PrinterStorageClientOptions) {
    this.internal = options.internal
    this.usb = options.usb
  }

  async listPrintFiles(): Promise<PrinterFile[]> {
    const [internalRes, usbRes] = await Promise.allSettled([
      this.internal.listPrintFiles(),
      this.usb.listPrintFiles(),
    ])

    if (internalRes.status === 'rejected' && usbRes.status === 'rejected')
      throw internalRes.reason

    const internalFiles = internalRes.status === 'fulfilled'
      ? internalRes.value
      : []
    const usbFiles = usbRes.status === 'fulfilled'
      ? usbRes.value
      : []

    return mergeFiles(internalFiles, usbFiles)
  }

  async listTimelapses(): Promise<PrinterFile[]> {
    const [internalRes, usbRes] = await Promise.allSettled([
      this.internal.listTimelapses(),
      this.usb.listTimelapses(),
    ])

    if (internalRes.status === 'rejected' && usbRes.status === 'rejected')
      throw internalRes.reason

    const internalFiles = internalRes.status === 'fulfilled'
      ? internalRes.value
      : []
    const usbFiles = usbRes.status === 'fulfilled'
      ? usbRes.value
      : []

    return mergeFiles(internalFiles, usbFiles)
  }

  async uploadPrintFile(options: UploadPrintFileOptions): Promise<PrinterFile> {
    if (!isValidPrintFilename(options.filename))
      throw new Error('Invalid print filename')
    if (!Number.isSafeInteger(options.size) || options.size <= 0)
      throw new Error('Print file size must be greater than zero')

    if (options.signal?.aborted)
      throw createAbortError(options.signal)

    if (options.storage === 'internal')
      return this.internal.uploadPrintFile(options)

    return this.usb.uploadPrintFile(options)
  }

  async streamTimelapse(filename: string, options: StreamTimelapseOptions = {}): Promise<Readable> {
    if (!isValidTimelapseFilename(filename))
      throw new Error('Invalid timelapse filename')

    if (options.signal?.aborted)
      throw createAbortError(options.signal)

    if (options.storage === 'internal')
      return this.internal.streamTimelapse(filename, options)
    if (options.storage === 'usb')
      return this.usb.streamTimelapse(filename, options)

    let internalErr: unknown
    try {
      return await this.internal.streamTimelapse(filename, options)
    }
    catch (err) {
      if (options.signal?.aborted)
        throw err
      internalErr = err
    }

    try {
      return await this.usb.streamTimelapse(filename, options)
    }
    catch (usbErr) {
      if (isFtpNotFoundError(internalErr) && isFtpNotFoundError(usbErr))
        throw new FtpsNotFoundError(filename)
      if (isFtpNotFoundError(usbErr) && !isFtpNotFoundError(internalErr))
        throw internalErr
      throw usbErr
    }
  }

  async downloadPrintFile(filePath: string, options: DownloadPrintFileOptions = {}): Promise<Buffer> {
    const normalizedPath = normalizePrintFilePath(filePath)
    if (!normalizedPath)
      throw new Error('Invalid print file path')

    if (options.signal?.aborted)
      throw createAbortError(options.signal)

    const downloadFrom = async (client: StorageSourceClient): Promise<Buffer> => {
      if (!client.downloadPrintFile)
        throw new Error('Print file download is not supported by storage backend')
      return client.downloadPrintFile(normalizedPath, options)
    }

    if (options.storage === 'internal')
      return downloadFrom(this.internal)
    if (options.storage === 'usb')
      return downloadFrom(this.usb)

    let internalErr: unknown
    try {
      return await downloadFrom(this.internal)
    }
    catch (err) {
      if (options.signal?.aborted)
        throw err
      internalErr = err
    }

    try {
      return await downloadFrom(this.usb)
    }
    catch (usbErr) {
      if (isFtpNotFoundError(internalErr) && isFtpNotFoundError(usbErr))
        throw new FtpsNotFoundError(filePath)
      if (isFtpNotFoundError(usbErr) && !isFtpNotFoundError(internalErr))
        throw internalErr
      throw usbErr
    }
  }
}
