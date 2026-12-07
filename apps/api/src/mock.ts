import type { Readable } from 'node:stream'
import type { DownloadPrintFileOptions, PrinterFile, StreamTimelapseOptions, UploadPrintFileOptions } from './ftps.js'
import type { HmsRawEntry } from './hms.js'
import type { FanTarget, JogAxis, PrinterState, SpeedLevel, StartPrintOptions, StorageSource, TemperatureTarget } from './mqtt.js'
import type { BridgeLike, FtpsLike } from './server.js'
import { Buffer } from 'node:buffer'
import { EventEmitter } from 'node:events'
import { Readable as NodeReadable } from 'node:stream'
import { zipSync } from 'fflate'
import { FtpsNotFoundError, isValidPrintFilename, isValidTimelapseFilename } from './ftps.js'
import { resolveHmsEntries } from './hms.js'
import { normalizePrintFilePath } from './mqtt.js'
import { resolveStageLabel } from './stages.js'
import { MOCK_THUMBNAIL_PNG } from './thumbnail.js'

export interface MockBridgeOptions {
  tickIntervalMs?: number
  initialState?: Partial<PrinterState>
}

const DEFAULT_TICK_INTERVAL_MS = 3000
const AMBIENT_TEMP = 25

const SAMPLE_HMS_ALERTS: readonly HmsRawEntry[] = [
  { attr: 0x03000200, code: 0x00010001 },
  { attr: 0x07002000, code: 0x00020004 },
]

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value))
}

function stepTemperature(current: number, target: number, maxStep: number): number {
  const effectiveTarget = target > 0
    ? target
    : AMBIENT_TEMP
  const delta = effectiveTarget - current
  if (Math.abs(delta) <= maxStep)
    return effectiveTarget
  return Math.round((current + Math.sign(delta) * maxStep) * 10) / 10
}

export function createMockPrinterState(overrides?: Partial<PrinterState>): PrinterState {
  const stageCurrent = overrides?.stageCurrent ?? 0
  return {
    connected: false,
    updatedAt: null,
    gcodeState: 'RUNNING',
    progressPercent: 42,
    remainingMinutes: 58,
    layerNum: 105,
    totalLayerNum: 250,
    nozzleTemp: 220,
    nozzleTargetTemp: 220,
    bedTemp: 60,
    bedTargetTemp: 60,
    chamberTemp: 34,
    coolingFanSpeed: 80,
    auxFanSpeed: 50,
    chamberFanSpeed: 40,
    speedLevel: 2,
    stageCurrent,
    chamberLightOn: true,
    jobName: '3DBenchy_PLA_18m.3mf',
    nozzleType: 'hardened_steel',
    nozzleDiameter: '0.4',
    wifiSignal: '-52dBm',
    hms: [],
    activeTrayId: '0',
    externalSpool: {
      id: '254',
      trayType: 'TPU',
      traySubBrands: 'TPU 95A HF',
      trayColor: '161616FF',
      nozzleTempMin: 220,
      nozzleTempMax: 240,
      dryingTemp: 70,
      dryingTime: 8,
    },
    ams: [
      {
        id: '0',
        humidity: 2,
        humidityRaw: 36,
        temp: 23.1,
        dryTimeMinutes: 0,
        trays: [
          {
            id: '0',
            trayType: 'PLA',
            traySubBrands: 'PLA Basic',
            trayColor: '00AE42FF',
            remain: 84,
            nozzleTempMin: 190,
            nozzleTempMax: 230,
            dryingTemp: 55,
            dryingTime: 8,
          },
          {
            id: '1',
            trayType: 'PLA',
            traySubBrands: 'PLA Matte',
            trayColor: 'FFFFFFFF',
            remain: 62,
            nozzleTempMin: 190,
            nozzleTempMax: 230,
            dryingTemp: 55,
            dryingTime: 8,
          },
          {
            id: '2',
            trayType: 'PETG',
            traySubBrands: 'PETG HF',
            trayColor: '161616FF',
            remain: 47,
            nozzleTempMin: 230,
            nozzleTempMax: 260,
            dryingTemp: 65,
            dryingTime: 8,
          },
          {
            id: '3',
            trayType: 'PLA',
            traySubBrands: 'PLA Silk Dual',
            trayColor: 'FF6A13FF',
            cols: ['FF6A13FF', '7C3AEDFF'],
            remain: 95,
            nozzleTempMin: 200,
            nozzleTempMax: 230,
            dryingTemp: 55,
            dryingTime: 8,
          },
        ],
      },
    ],
    storage: {
      internal: {
        available: true,
        freeKb: 898_470,
        totalKb: 962_560,
      },
      usb: {
        available: true,
        freeKb: 12_400_000,
        totalKb: 31_200_000,
      },
    },
    ...overrides,
    stageLabel: overrides?.stageLabel ?? resolveStageLabel(stageCurrent),
  }
}

export class MockBambuBridge extends EventEmitter implements BridgeLike {
  private readonly tickIntervalMs: number
  private state: PrinterState
  private timer: ReturnType<typeof setInterval> | null = null
  private chamberLightMode: 'on' | 'off' = 'on'
  private lastGcode: string | null = null
  private lastStartPrint: StartPrintOptions | null = null

  constructor(options: MockBridgeOptions = {}) {
    super()
    const requestedInterval = options.tickIntervalMs
    this.tickIntervalMs = requestedInterval !== undefined && Number.isFinite(requestedInterval) && requestedInterval > 0
      ? requestedInterval
      : DEFAULT_TICK_INTERVAL_MS
    this.state = structuredClone(createMockPrinterState(options.initialState))
    this.chamberLightMode = this.state.chamberLightOn
      ? 'on'
      : 'off'
  }

  getState(): PrinterState {
    return structuredClone(this.state)
  }

  getChamberLightMode(): 'on' | 'off' {
    return this.chamberLightMode
  }

  getLastGcode(): string | null {
    return this.lastGcode
  }

  getLastStartPrint(): StartPrintOptions | null {
    return this.lastStartPrint
      ? structuredClone(this.lastStartPrint)
      : null
  }

  connect(): void {
    if (this.timer)
      return

    this.state.connected = true
    this.emitState()

    this.timer = setInterval(() => {
      this.tick()
    }, this.tickIntervalMs)
    this.timer.unref()
  }

  disconnect(): void {
    if (this.timer) {
      clearInterval(this.timer)
      this.timer = null
    }

    if (this.state.connected) {
      this.state.connected = false
      this.emitState()
    }
  }

  pause(): void {
    if (this.state.gcodeState !== 'RUNNING' && this.state.gcodeState !== 'PREPARE')
      return
    this.state.gcodeState = 'PAUSE'
    this.state.stageCurrent = 5
    this.state.stageLabel = resolveStageLabel(5)
    this.emitState()
  }

  resume(): void {
    if (this.state.gcodeState !== 'PAUSE')
      return
    this.state.gcodeState = 'RUNNING'
    this.state.stageCurrent = 0
    this.state.stageLabel = resolveStageLabel(0)
    this.emitState()
  }

  stop(): void {
    this.state.gcodeState = 'IDLE'
    this.state.progressPercent = 0
    this.state.remainingMinutes = 0
    this.state.layerNum = 0
    this.state.nozzleTargetTemp = 0
    this.state.bedTargetTemp = 0
    this.state.coolingFanSpeed = 0
    this.state.auxFanSpeed = 0
    this.state.chamberFanSpeed = 0
    this.state.stageCurrent = -1
    this.state.stageLabel = resolveStageLabel(-1)
    this.state.jobName = ''
    this.emitState()
  }

  setChamberLight(mode: 'on' | 'off'): void {
    this.chamberLightMode = mode
    this.state.chamberLightOn = mode === 'on'
    this.emitState()
  }

  setSpeedLevel(level: SpeedLevel): void {
    this.state.speedLevel = level
    this.emitState()
  }

  setTemperature(target: TemperatureTarget, celsius: number): void {
    if (target === 'nozzle') {
      const temp = clamp(Math.round(celsius), 0, 300)
      this.state.nozzleTargetTemp = temp
      this.lastGcode = `M104 S${temp}\n`
    }
    else {
      const temp = clamp(Math.round(celsius), 0, 110)
      this.state.bedTargetTemp = temp
      this.lastGcode = `M140 S${temp}\n`
    }
    this.emitState()
  }

  setFanSpeed(fan: FanTarget, percent: number): void {
    const clamped = clamp(Math.round(percent), 0, 100)
    const pwm = Math.round((clamped / 100) * 255)
    if (fan === 'part') {
      this.state.coolingFanSpeed = clamped
      this.lastGcode = `M106 P1 S${pwm}\n`
    }
    else if (fan === 'aux') {
      this.state.auxFanSpeed = clamped
      this.lastGcode = `M106 P2 S${pwm}\n`
    }
    else {
      this.state.chamberFanSpeed = clamped
      this.lastGcode = `M106 P3 S${pwm}\n`
    }
    this.emitState()
  }

  jog(axis: JogAxis, distance: number, feedrate?: number): void {
    const resolvedFeedrate = Math.round(feedrate ?? (axis === 'Z'
      ? 600
      : 3000))
    const roundedDistance = Math.round(distance * 1000) / 1000
    const formattedDistance = Object.is(roundedDistance, -0)
      ? '0'
      : String(roundedDistance)
    this.lastGcode = `G91\nG1 ${axis}${formattedDistance} F${resolvedFeedrate}\nG90\n`
    this.emitState()
  }

  home(): void {
    this.lastGcode = 'G28\n'
    this.emitState()
  }

  startPrint(options: StartPrintOptions): void {
    const normalizedPath = normalizePrintFilePath(options.filePath)
    if (!normalizedPath)
      throw new TypeError('Invalid print file path')
    if (options.plateNumber !== undefined && !Number.isFinite(options.plateNumber))
      throw new RangeError('Plate number must be a finite number')

    const basename = normalizedPath.split('/').at(-1) ?? normalizedPath
    this.lastStartPrint = {
      ...options,
      filePath: normalizedPath,
    }
    this.state.gcodeState = 'PREPARE'
    this.state.jobName = basename
    this.state.progressPercent = 0
    this.state.layerNum = 0
    this.state.totalLayerNum = 250
    this.state.remainingMinutes = 45
    this.state.nozzleTargetTemp = 220
    this.state.bedTargetTemp = 60
    this.state.stageCurrent = 1
    this.state.stageLabel = resolveStageLabel(1)
    this.emitState()
  }

  sendGcode(param: string): void {
    this.lastGcode = param
    const lines = param.split(/\r?\n/)
    for (const rawLine of lines) {
      const line = rawLine.split(';')[0]?.trim().toUpperCase() ?? ''
      if (!line)
        continue

      const tokens = line.split(/\s+/)
      const command = tokens[0]
      const readParam = (prefix: string): number | undefined => {
        const token = tokens.slice(1).find(item => item.startsWith(prefix))
        if (!token)
          return undefined
        const raw = token.slice(prefix.length)
        if (raw.length === 0)
          return undefined
        const parsed = Number(raw)
        if (!Number.isFinite(parsed))
          return undefined
        return parsed
      }

      if (command === 'M104' || command === 'M109') {
        const temp = readParam('S')
        if (temp !== undefined)
          this.state.nozzleTargetTemp = clamp(Math.round(temp), 0, 300)
      }
      else if (command === 'M140' || command === 'M190') {
        const temp = readParam('S')
        if (temp !== undefined)
          this.state.bedTargetTemp = clamp(Math.round(temp), 0, 110)
      }
      else if (command === 'M106') {
        const fanIndex = readParam('P')
        const rawSpeed = readParam('S')
        if (fanIndex !== undefined && rawSpeed !== undefined) {
          const percent = clamp(Math.round((rawSpeed / 255) * 100), 0, 100)
          if (fanIndex === 1)
            this.state.coolingFanSpeed = percent
          else if (fanIndex === 2)
            this.state.auxFanSpeed = percent
          else if (fanIndex === 3)
            this.state.chamberFanSpeed = percent
        }
      }
    }

    this.emitState()
  }

  setHmsAlerts(entries: readonly HmsRawEntry[]): void {
    this.state.hms = resolveHmsEntries(entries)
    this.emitState()
  }

  toggleSampleHmsAlert(): boolean {
    const active = this.state.hms.length === 0
    this.setHmsAlerts(active
      ? SAMPLE_HMS_ALERTS
      : [])
    return active
  }

  private tick(): void {
    this.state.nozzleTemp = stepTemperature(this.state.nozzleTemp, this.state.nozzleTargetTemp, 5)
    this.state.bedTemp = stepTemperature(this.state.bedTemp, this.state.bedTargetTemp, 2)

    const targetChamberTemp = this.state.gcodeState === 'RUNNING'
      || this.state.gcodeState === 'PREPARE'
      || this.state.gcodeState === 'PAUSE'
      ? 34
      : AMBIENT_TEMP
    this.state.chamberTemp = stepTemperature(this.state.chamberTemp, targetChamberTemp, 0.5)

    if (this.state.gcodeState === 'PREPARE') {
      this.state.gcodeState = 'RUNNING'
      this.state.stageCurrent = 0
      this.state.stageLabel = resolveStageLabel(0)
    }
    else if (this.state.gcodeState === 'RUNNING') {
      this.state.progressPercent = Math.min(100, this.state.progressPercent + 1)
      this.state.layerNum = Math.min(
        this.state.totalLayerNum,
        Math.round((this.state.progressPercent / 100) * this.state.totalLayerNum),
      )
      this.state.remainingMinutes = Math.max(0, this.state.remainingMinutes - 1)

      if (this.state.progressPercent >= 100) {
        this.state.gcodeState = 'FINISH'
        this.state.remainingMinutes = 0
        this.state.layerNum = this.state.totalLayerNum
        this.state.nozzleTargetTemp = 0
        this.state.bedTargetTemp = 0
        this.state.coolingFanSpeed = 0
        this.state.auxFanSpeed = 0
        this.state.chamberFanSpeed = 0
        this.state.stageCurrent = -1
        this.state.stageLabel = resolveStageLabel(-1)
      }
    }

    this.emitState()
  }

  private emitState(): void {
    this.state.updatedAt = new Date().toISOString()
    this.emit('state', this.getState())
  }
}

interface SamplePrintEntry extends Omit<PrinterFile, 'path'> {
  defaultDir: string
}

interface SampleTimelapseEntry extends Omit<PrinterFile, 'path'> {
  defaultDir: string
}

const SAMPLE_PRINT_FILES: ReadonlyArray<SamplePrintEntry> = [
  {
    name: '3DBenchy_PLA_18m.3mf',
    defaultDir: '/',
    size: 1_842_910,
    modifiedAt: '2026-04-01T14:20:00.000Z',
    storage: 'usb',
  },
  {
    name: 'Gridfinity_2x3_Bin.3mf',
    defaultDir: '/cache',
    size: 4_521_088,
    modifiedAt: '2026-04-02T09:10:00.000Z',
    storage: 'usb',
  },
  {
    name: 'Cable_Clip_PETG.gcode',
    defaultDir: '/model',
    size: 742_155,
    modifiedAt: '2026-04-03T18:45:00.000Z',
    storage: 'usb',
  },
  {
    name: 'Spool_Holder_P2S.gcode.3mf',
    defaultDir: '/userdata/model/history',
    size: 2_494_371,
    modifiedAt: '2026-04-04T11:30:00.000Z',
    storage: 'internal',
  },
  {
    name: 'Bed_Scraper.gcode.3mf',
    defaultDir: '/userdata/model/bbl/bbl-n7',
    size: 427_088,
    modifiedAt: '2026-04-01T08:00:00.000Z',
    storage: 'internal',
  },
]

const SAMPLE_TIMELAPSE_FILES: ReadonlyArray<SampleTimelapseEntry> = [
  {
    name: 'timelapse_2026-04-01_14-22-10.mp4',
    defaultDir: '/timelapse',
    size: 18_432_000,
    modifiedAt: '2026-04-01T14:38:00.000Z',
    storage: 'usb',
  },
  {
    name: 'timelapse_2026-04-02_09-15-44.mp4',
    defaultDir: '/timelapse',
    size: 27_104_512,
    modifiedAt: '2026-04-02T10:12:00.000Z',
    storage: 'usb',
  },
  {
    name: 'video_2026-04-04_11-35-00.mp4',
    defaultDir: '/userdata/media/timelapse',
    size: 5_825_461,
    modifiedAt: '2026-04-04T12:05:00.000Z',
    storage: 'internal',
  },
]

// Minimal ISO Base Media File Format (MP4 ftyp box) bytes for mock streaming & tests.
const SAMPLE_TIMELAPSE_MP4_BYTES = Buffer.from([
  0x00,
  0x00,
  0x00,
  0x18,
  0x66,
  0x74,
  0x79,
  0x70,
  0x69,
  0x73,
  0x6F,
  0x6D,
  0x00,
  0x00,
  0x02,
  0x00,
  0x69,
  0x73,
  0x6F,
  0x6D,
  0x6D,
  0x70,
  0x34,
  0x31,
])

function normalizeDirectory(directory: string): string {
  const trimmed = directory.trim().replace(/\/+$/g, '')
  if (trimmed.length === 0 || trimmed === '/')
    return '/'
  return trimmed.startsWith('/')
    ? trimmed
    : `/${trimmed}`
}

function joinMockPath(directory: string, filename: string): string {
  const normalized = normalizeDirectory(directory)
  return normalized === '/'
    ? `/${filename}`
    : `${normalized}/${filename}`
}

let cachedMockThreeMfArchive: Buffer | null = null
function getMockThreeMfArchive(): Buffer {
  if (!cachedMockThreeMfArchive) {
    cachedMockThreeMfArchive = Buffer.from(
      zipSync({
        'Metadata/plate_1.png': MOCK_THUMBNAIL_PNG,
      }),
    )
  }
  return cachedMockThreeMfArchive
}

export class MockFtpsClient implements FtpsLike {
  private readonly uploadedPrintFiles = new Map<string, PrinterFile>()

  async listPrintFiles(directory?: string | readonly string[]): Promise<PrinterFile[]> {
    const baseFiles: PrinterFile[] = typeof directory === 'string'
      ? SAMPLE_PRINT_FILES.map(({ defaultDir: _dir, ...file }) => ({
          ...file,
          path: joinMockPath(normalizeDirectory(directory), file.name),
        }))
      : (() => {
          const allowedDirs = directory
            ? new Set(directory.map(normalizeDirectory))
            : null
          return SAMPLE_PRINT_FILES
            .filter(file => !allowedDirs || allowedDirs.has(file.defaultDir))
            .map(({ defaultDir, ...file }) => ({
              ...file,
              path: joinMockPath(defaultDir, file.name),
            }))
        })()

    const merged = new Map<string, PrinterFile>()
    for (const file of baseFiles)
      merged.set(`${file.storage}:${file.path}`, file)
    for (const file of this.uploadedPrintFiles.values())
      merged.set(`${file.storage}:${file.path}`, file)

    return [
      ...merged.values(),
    ]
  }

  async uploadPrintFile(options: UploadPrintFileOptions): Promise<PrinterFile> {
    if (!isValidPrintFilename(options.filename))
      throw new Error('Invalid print filename')
    if (!Number.isSafeInteger(options.size) || options.size <= 0)
      throw new Error('Print file size must be greater than zero')

    const { signal } = options
    if (signal?.aborted) {
      const reason: unknown = signal.reason
      if (reason instanceof Error)
        throw reason
      const err = new Error('Print file upload aborted')
      err.name = 'AbortError'
      throw err
    }

    const stream = options.openStream()
    let byteCount = 0
    try {
      for await (const rawChunk of stream) {
        if (signal?.aborted) {
          const reason: unknown = signal.reason
          if (reason instanceof Error)
            throw reason
          const err = new Error('Print file upload aborted')
          err.name = 'AbortError'
          throw err
        }
        const chunk = Buffer.isBuffer(rawChunk)
          ? rawChunk
          : Buffer.from(rawChunk)
        byteCount += chunk.length
      }
    }
    finally {
      if (!stream.destroyed)
        stream.destroy()
    }

    const storage: StorageSource = options.storage ?? 'usb'
    const remotePath = storage === 'internal'
      ? `/userdata/model/history/${options.filename}`
      : joinMockPath(options.directory ?? '/', options.filename)
    const entry: PrinterFile = {
      name: options.filename,
      path: remotePath,
      size: byteCount || options.size,
      modifiedAt: new Date().toISOString(),
      storage,
    }
    this.uploadedPrintFiles.set(`${entry.storage}:${entry.path}`, entry)
    return entry
  }

  async listTimelapses(directory?: string): Promise<PrinterFile[]> {
    const normalized = directory !== undefined
      ? normalizeDirectory(directory)
      : null
    return SAMPLE_TIMELAPSE_FILES.map(({ defaultDir, ...file }) => ({
      ...file,
      path: joinMockPath(normalized ?? defaultDir, file.name),
    }))
  }

  async streamTimelapse(filename: string, options: StreamTimelapseOptions = {}): Promise<Readable> {
    if (!isValidTimelapseFilename(filename))
      throw new Error('Invalid timelapse filename')

    const { signal, storage } = options
    if (signal?.aborted) {
      const reason: unknown = signal.reason
      if (reason instanceof Error)
        throw reason
      const err = new Error('Timelapse stream aborted')
      err.name = 'AbortError'
      throw err
    }

    const match = SAMPLE_TIMELAPSE_FILES.find(file =>
      file.name === filename && (!storage || file.storage === storage),
    )
    if (!match)
      throw new FtpsNotFoundError(filename)

    const stream = NodeReadable.from([SAMPLE_TIMELAPSE_MP4_BYTES])
    if (signal) {
      const onAbort = (): void => {
        if (!stream.destroyed)
          stream.destroy()
      }
      signal.addEventListener('abort', onAbort, { once: true })
      const cleanup = (): void => {
        signal.removeEventListener('abort', onAbort)
      }
      stream.once('close', cleanup)
      stream.once('end', cleanup)
    }

    return stream
  }

  async downloadPrintFile(filePath: string, options: DownloadPrintFileOptions = {}): Promise<Buffer> {
    const normalizedPath = normalizePrintFilePath(filePath)
    if (!normalizedPath)
      throw new Error('Invalid print file path')

    const { signal, storage } = options
    if (signal?.aborted) {
      const reason: unknown = signal.reason
      if (reason instanceof Error)
        throw reason
      const err = new Error('Print file download aborted')
      err.name = 'AbortError'
      throw err
    }

    const targetPath = `/${normalizedPath}`
    const allFiles = await this.listPrintFiles()
    const match = allFiles.find(file =>
      file.path === targetPath && (!storage || file.storage === storage),
    )
    if (!match)
      throw new FtpsNotFoundError(filePath)

    if (/\.3mf$/i.test(match.name))
      return getMockThreeMfArchive()

    return Buffer.from('; mock gcode\n')
  }
}

export const MockStorageClient = MockFtpsClient
export type { StorageSource }
