import type { IClientOptions, MqttClient } from 'mqtt'
import type { Buffer } from 'node:buffer'
import type { HmsResolvedEntry } from './hms.js'
import { EventEmitter } from 'node:events'
import mqtt from 'mqtt'
import { resolveHmsEntries } from './hms.js'
import { resolveStageLabel } from './stages.js'

export type GcodeState = 'IDLE' | 'PREPARE' | 'RUNNING' | 'PAUSE' | 'FINISH' | 'FAILED' | 'UNKNOWN'
export type SpeedLevel = 1 | 2 | 3 | 4
export type TemperatureTarget = 'nozzle' | 'bed'
export type FanTarget = 'part' | 'aux' | 'chamber'
export type JogAxis = 'X' | 'Y' | 'Z'
export type StorageSource = 'internal' | 'usb'

export interface StoragePoolState {
  available: boolean
  freeKb: number
  totalKb: number
}

export interface PrinterStorageState {
  internal: StoragePoolState
  usb: StoragePoolState
}

export interface StartPrintOptions {
  filePath: string
  storage?: StorageSource
  plateNumber?: number
  bedLeveling?: boolean
  flowCalibration?: boolean
  timelapse?: boolean
  useAms?: boolean
  amsMapping?: number[]
}

const PRINT_FILE_EXTENSION = /\.(?:3mf|gcode)$/i
const THREE_MF_EXTENSION = /\.3mf$/i
const UNSAFE_PRINT_PATH_CHARS = /[\\?#:"<>|%@]/

function hasControlChar(value: string): boolean {
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i)
    if (code <= 0x1F || code === 0x7F)
      return true
  }
  return false
}

export function isValidPrintFilename(name: string): boolean {
  if (name.length === 0 || name.length > 200)
    return false
  if (name !== name.trim())
    return false
  if (hasControlChar(name) || UNSAFE_PRINT_PATH_CHARS.test(name))
    return false
  if (name.includes('/') || name.includes('\\') || name.startsWith('.') || name.includes('..'))
    return false
  return PRINT_FILE_EXTENSION.test(name)
}

export function normalizePrintFilePath(rawPath: string): string | null {
  const trimmed = rawPath.trim()
  if (trimmed.length === 0 || trimmed.length > 512)
    return null
  if (hasControlChar(trimmed) || UNSAFE_PRINT_PATH_CHARS.test(trimmed))
    return null
  if (trimmed.includes('//'))
    return null

  const withoutLeadingSlash = trimmed.startsWith('/')
    ? trimmed.slice(1)
    : trimmed
  if (withoutLeadingSlash.length === 0 || withoutLeadingSlash.endsWith('/'))
    return null

  const segments = withoutLeadingSlash.split('/')
  for (const segment of segments) {
    if (segment.trim().length === 0 || segment === '.' || segment === '..' || segment.startsWith('.'))
      return null
  }

  const basename = segments.at(-1)
  if (!basename || !PRINT_FILE_EXTENSION.test(basename))
    return null

  return segments.join('/')
}

const DEFAULT_JOG_FEEDRATE: Record<JogAxis, number> = {
  X: 3000,
  Y: 3000,
  Z: 600,
}

const FAN_GCODE_INDEX: Record<FanTarget, number> = {
  part: 1,
  aux: 2,
  chamber: 3,
}

const MAX_TEMPERATURE_CELSIUS: Record<TemperatureTarget, number> = {
  nozzle: 300,
  bed: 110,
}

function formatGcodeNumber(value: number): string {
  const rounded = Math.round(value * 1000) / 1000
  return Object.is(rounded, -0)
    ? '0'
    : String(rounded)
}

export interface AmsTrayState {
  id: string
  trayType?: string
  traySubBrands?: string
  trayColor?: string
  cols?: string[]
  remain?: number
  nozzleTempMin?: number
  nozzleTempMax?: number
  dryingTemp?: number
  dryingTime?: number
}

export interface AmsUnitState {
  id: string
  humidity?: number
  humidityRaw?: number
  temp?: number
  dryTimeMinutes?: number
  trays: AmsTrayState[]
}

export interface PrinterState {
  connected: boolean
  updatedAt: string | null
  gcodeState: GcodeState
  progressPercent: number
  remainingMinutes: number
  layerNum: number
  totalLayerNum: number
  nozzleTemp: number
  nozzleTargetTemp: number
  bedTemp: number
  bedTargetTemp: number
  chamberTemp: number
  coolingFanSpeed: number
  auxFanSpeed: number
  chamberFanSpeed: number
  speedLevel: SpeedLevel
  stageCurrent: number
  stageLabel: string
  chamberLightOn: boolean
  jobName: string
  nozzleType: string
  nozzleDiameter: string
  wifiSignal: string
  hms: HmsResolvedEntry[]
  ams: AmsUnitState[]
  activeTrayId: string | null
  externalSpool: AmsTrayState | null
  storage: PrinterStorageState
}

export interface BambuBridgeConfig {
  ip: string
  serial: string
  accessCode: string
  port?: number
}

export type MqttConnector = (brokerUrl: string, options: IClientOptions) => MqttClient

interface RawLightReportEntry {
  node?: string
  mode?: string
}

interface RawPrintReport {
  gcode_state?: string
  mc_percent?: number | string
  mc_remaining_time?: number | string
  layer_num?: number | string
  total_layer_num?: number | string
  nozzle_temper?: number | string
  nozzle_target_temper?: number | string
  bed_temper?: number | string
  bed_target_temper?: number | string
  chamber_temper?: number | string
  device?: {
    ctc?: {
      info?: {
        temp?: number | string
      }
    }
  }
  lights_report?: RawLightReportEntry[]
  subtask_name?: string
  gcode_file?: string
  nozzle_type?: string
  nozzle_diameter?: string | number
  wifi_signal?: string | number
  cooling_fan_speed?: string | number
  big_fan1_speed?: string | number
  big_fan2_speed?: string | number
  spd_lvl?: number
  stg_cur?: number | string
  hms?: unknown[]
  ams?: unknown
  vir_slot?: unknown
  vt_tray?: unknown
  sdcard?: unknown
  ipcam?: unknown
}

export function createInitialPrinterState(): PrinterState {
  return {
    connected: false,
    updatedAt: null,
    gcodeState: 'UNKNOWN',
    progressPercent: 0,
    remainingMinutes: 0,
    layerNum: 0,
    totalLayerNum: 0,
    nozzleTemp: 0,
    nozzleTargetTemp: 0,
    bedTemp: 0,
    bedTargetTemp: 0,
    chamberTemp: 0,
    coolingFanSpeed: 0,
    auxFanSpeed: 0,
    chamberFanSpeed: 0,
    speedLevel: 2,
    stageCurrent: -1,
    stageLabel: resolveStageLabel(-1),
    chamberLightOn: false,
    jobName: '',
    nozzleType: '',
    nozzleDiameter: '',
    wifiSignal: '',
    hms: [],
    ams: [],
    activeTrayId: null,
    externalSpool: null,
    storage: {
      internal: {
        available: false,
        freeKb: 0,
        totalKb: 0,
      },
      usb: {
        available: false,
        freeKb: 0,
        totalKb: 0,
      },
    },
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function parseFiniteNumber(raw: unknown): number | undefined {
  if (typeof raw === 'number' && Number.isFinite(raw))
    return raw
  if (typeof raw === 'string' && raw.trim().length > 0) {
    const parsed = Number(raw)
    if (Number.isFinite(parsed))
      return parsed
  }
  return undefined
}

function parseOptionalTrimmedString(raw: unknown): string | undefined {
  if (typeof raw !== 'string')
    return undefined
  const trimmed = raw.trim()
  return trimmed.length > 0
    ? trimmed
    : undefined
}

function parseOptionalId(raw: unknown): string | undefined {
  if (typeof raw === 'string') {
    const trimmed = raw.trim()
    return trimmed.length > 0
      ? trimmed
      : undefined
  }
  if (typeof raw === 'number' && Number.isFinite(raw))
    return String(raw)
  return undefined
}

function parseOptionalNonNegativeNumber(raw: unknown): number | undefined {
  const parsed = parseFiniteNumber(raw)
  if (parsed === undefined || parsed < 0)
    return undefined
  return parsed
}

function parseOptionalRemain(raw: unknown): number | undefined {
  const parsed = parseFiniteNumber(raw)
  if (parsed === undefined || parsed < 0)
    return undefined
  return Math.min(100, Math.round(parsed))
}

function parseOptionalCols(raw: unknown): string[] | undefined {
  if (!Array.isArray(raw))
    return undefined
  const cols = raw
    .map(item => parseOptionalTrimmedString(item))
    .filter((item): item is string => item !== undefined)
  return cols.length > 0
    ? cols
    : undefined
}

function parseAmsTray(raw: unknown, fallbackId?: string): AmsTrayState | null {
  if (!isRecord(raw))
    return null
  const id = parseOptionalId(raw.id) ?? fallbackId
  if (!id)
    return null

  const tray: AmsTrayState = { id }
  const trayType = parseOptionalTrimmedString(raw.tray_type)
  const traySubBrands = parseOptionalTrimmedString(raw.tray_sub_brands)
  const trayColor = parseOptionalTrimmedString(raw.tray_color)
  const cols = parseOptionalCols(raw.cols)
  const remain = parseOptionalRemain(raw.remain)
  const nozzleTempMin = parseOptionalNonNegativeNumber(raw.nozzle_temp_min)
  const nozzleTempMax = parseOptionalNonNegativeNumber(raw.nozzle_temp_max)
  const dryingTemp = parseOptionalNonNegativeNumber(raw.drying_temp)
  const dryingTime = parseOptionalNonNegativeNumber(raw.drying_time)

  if (trayType !== undefined)
    tray.trayType = trayType
  if (traySubBrands !== undefined)
    tray.traySubBrands = traySubBrands
  if (trayColor !== undefined)
    tray.trayColor = trayColor
  if (cols !== undefined)
    tray.cols = cols
  if (remain !== undefined)
    tray.remain = remain
  if (nozzleTempMin !== undefined)
    tray.nozzleTempMin = nozzleTempMin
  if (nozzleTempMax !== undefined)
    tray.nozzleTempMax = nozzleTempMax
  if (dryingTemp !== undefined)
    tray.dryingTemp = dryingTemp
  if (dryingTime !== undefined)
    tray.dryingTime = dryingTime

  return tray
}

function parseAmsHumidity(raw: unknown): number | undefined {
  const parsed = parseFiniteNumber(raw)
  if (parsed === undefined)
    return undefined
  const rounded = Math.round(parsed)
  if (rounded < 1 || rounded > 5)
    return undefined
  return rounded
}

function parseAmsHumidityRaw(raw: unknown): number | undefined {
  const parsed = parseFiniteNumber(raw)
  if (parsed === undefined || parsed < 0 || parsed > 100)
    return undefined
  return parsed
}

function parseDryTimeMinutes(raw: unknown): number | undefined {
  const parsed = parseFiniteNumber(raw)
  if (parsed === undefined || parsed < 0)
    return undefined
  return Math.round(parsed)
}

function parseAmsUnit(raw: unknown): AmsUnitState | null {
  if (!isRecord(raw))
    return null
  const id = parseOptionalId(raw.id)
  if (!id)
    return null

  const trays = Array.isArray(raw.tray)
    ? raw.tray
        .map(entry => parseAmsTray(entry))
        .filter((entry): entry is AmsTrayState => entry !== null)
    : []

  const unit: AmsUnitState = { id, trays }
  const humidity = parseAmsHumidity(raw.humidity)
  const humidityRaw = parseAmsHumidityRaw(raw.humidity_raw)
  const temp = parseFiniteNumber(raw.temp)
  const dryTimeMinutes = parseDryTimeMinutes(raw.dry_time)

  if (humidity !== undefined)
    unit.humidity = humidity
  if (humidityRaw !== undefined)
    unit.humidityRaw = humidityRaw
  if (temp !== undefined)
    unit.temp = temp
  if (dryTimeMinutes !== undefined)
    unit.dryTimeMinutes = dryTimeMinutes

  return unit
}

function parseAmsUnits(rawAms: unknown, fallback: AmsUnitState[]): AmsUnitState[] {
  if (!isRecord(rawAms) || !Array.isArray(rawAms.ams))
    return fallback
  return rawAms.ams
    .map(unit => parseAmsUnit(unit))
    .filter((unit): unit is AmsUnitState => unit !== null)
}

function parseActiveTrayId(rawAms: unknown, fallback: string | null): string | null {
  if (!isRecord(rawAms) || rawAms.tray_now === undefined)
    return fallback
  const parsed = parseFiniteNumber(rawAms.tray_now)
  if (parsed === undefined || !Number.isInteger(parsed))
    return fallback
  if (parsed === 255)
    return null
  if (parsed === 254)
    return 'external'
  if (parsed >= 0 && parsed <= 15)
    return String(parsed)
  return fallback
}

function isPopulatedTray(tray: AmsTrayState): boolean {
  return Boolean(tray.trayType || tray.traySubBrands)
}

function parseExternalSpool(report: RawPrintReport, fallback: AmsTrayState | null): AmsTrayState | null {
  const hasVirSlot = report.vir_slot !== undefined
  const hasVtTray = report.vt_tray !== undefined
  if (!hasVirSlot && !hasVtTray)
    return fallback

  let sawValidContainer = false

  if (Array.isArray(report.vir_slot)) {
    sawValidContainer = true
    const parsedSlots = report.vir_slot
      .map(entry => parseAmsTray(entry))
      .filter((entry): entry is AmsTrayState => entry !== null)
    const preferredSlot = parsedSlots.find(slot => slot.id === '254' && isPopulatedTray(slot))
      ?? parsedSlots.find(slot => isPopulatedTray(slot))
    if (preferredSlot)
      return preferredSlot
  }

  if (isRecord(report.vt_tray)) {
    sawValidContainer = true
    const vtTray = parseAmsTray(report.vt_tray, '254')
    if (vtTray && isPopulatedTray(vtTray))
      return vtTray
  }

  return sawValidContainer
    ? null
    : fallback
}

function parseStorageState(report: RawPrintReport, fallback: PrinterStorageState): PrinterStorageState {
  const ipcam = isRecord(report.ipcam)
    ? report.ipcam
    : null
  const rawInternalFree = ipcam
    ? parseOptionalNonNegativeNumber(ipcam.tl_internal_free_kb)
    : undefined
  const rawInternalTotal = ipcam
    ? parseOptionalNonNegativeNumber(ipcam.tl_internal_total_kb)
    : undefined
  const rawExternalFree = ipcam
    ? parseOptionalNonNegativeNumber(ipcam.tl_external_free_kb)
    : undefined
  const rawExternalTotal = ipcam
    ? parseOptionalNonNegativeNumber(ipcam.tl_external_total_kb)
    : undefined
  const hasSdcard = typeof report.sdcard === 'boolean'

  if (
    rawInternalFree === undefined
    && rawInternalTotal === undefined
    && rawExternalFree === undefined
    && rawExternalTotal === undefined
    && !hasSdcard
  ) {
    return fallback
  }

  const internalTotalKb = rawInternalTotal !== undefined
    ? Math.round(rawInternalTotal)
    : fallback.internal.totalKb
  const internalFreeKb = rawInternalFree !== undefined
    ? Math.round(rawInternalFree)
    : fallback.internal.freeKb
  const internalAvailable = rawInternalTotal !== undefined
    ? internalTotalKb > 0
    : fallback.internal.available

  let usbTotalKb: number
  let usbFreeKb: number
  let usbAvailable: boolean

  if (hasSdcard && !report.sdcard && rawExternalTotal === undefined && rawExternalFree === undefined) {
    usbTotalKb = 0
    usbFreeKb = 0
    usbAvailable = false
  }
  else {
    usbTotalKb = rawExternalTotal !== undefined
      ? Math.round(rawExternalTotal)
      : fallback.usb.totalKb
    usbFreeKb = rawExternalFree !== undefined
      ? Math.round(rawExternalFree)
      : fallback.usb.freeKb
    const sdcardPresent = hasSdcard
      ? Boolean(report.sdcard)
      : fallback.usb.available
    usbAvailable = sdcardPresent || usbTotalKb > 0
  }

  return {
    internal: {
      available: internalAvailable,
      freeKb: internalFreeKb,
      totalKb: internalTotalKb,
    },
    usb: {
      available: usbAvailable,
      freeKb: usbFreeKb,
      totalKb: usbTotalKb,
    },
  }
}

function parseChamberTemp(report: RawPrintReport, fallback: number): number {
  const ctcTemp = parseFiniteNumber(report.device?.ctc?.info?.temp)
  if (ctcTemp !== undefined)
    return ctcTemp
  const legacyTemp = parseFiniteNumber(report.chamber_temper)
  if (legacyTemp !== undefined)
    return legacyTemp
  return fallback
}

function parseChamberLight(lightsReport: RawLightReportEntry[] | undefined, fallback: boolean): boolean {
  if (!Array.isArray(lightsReport))
    return fallback
  const entry = lightsReport.find(item => item != null && typeof item === 'object' && item.node === 'chamber_light')
  if (!entry || typeof entry.mode !== 'string')
    return fallback
  return entry.mode.toLowerCase() === 'on'
}

function parseJobName(subtaskName: string | undefined, gcodeFile: string | undefined, fallback: string): string {
  if (subtaskName === undefined && gcodeFile === undefined)
    return fallback
  const trimmedSubtask = typeof subtaskName === 'string'
    ? subtaskName.trim()
    : ''
  if (trimmedSubtask.length > 0)
    return trimmedSubtask
  const trimmedGcode = typeof gcodeFile === 'string'
    ? gcodeFile.trim()
    : ''
  if (trimmedGcode.length > 0)
    return trimmedGcode
  return ''
}

function parseStringField(raw: string | number | undefined, fallback: string): string {
  if (typeof raw === 'string') {
    const trimmed = raw.trim()
    return trimmed.length > 0
      ? trimmed
      : fallback
  }
  if (typeof raw === 'number' && Number.isFinite(raw))
    return String(raw)
  return fallback
}

function parseFanPercent(raw: string | number | undefined, fallback: number): number {
  if (raw === undefined)
    return fallback
  const numeric = typeof raw === 'string'
    ? Number.parseInt(raw, 10)
    : raw
  if (!Number.isFinite(numeric))
    return fallback
  if (numeric <= 0)
    return 0
  if (numeric <= 15)
    return Math.round((numeric / 15) * 100)
  return Math.min(100, Math.round(numeric))
}

function parseGcodeState(raw: string | undefined, fallback: GcodeState): GcodeState {
  switch (raw) {
    case 'IDLE':
    case 'PREPARE':
    case 'RUNNING':
    case 'PAUSE':
    case 'FINISH':
    case 'FAILED':
      return raw
    default:
      return fallback
  }
}

export class BambuBridge extends EventEmitter {
  private readonly config: Required<BambuBridgeConfig>
  private readonly connector: MqttConnector
  private client: MqttClient | null = null
  private state: PrinterState = createInitialPrinterState()
  private sequenceCounter = 0

  constructor(config: BambuBridgeConfig, connector: MqttConnector = mqtt.connect) {
    super()
    this.config = {
      ...config,
      port: config.port ?? 8883,
    }
    this.connector = connector
  }

  get reportTopic(): string {
    return `device/${this.config.serial}/report`
  }

  get requestTopic(): string {
    return `device/${this.config.serial}/request`
  }

  getState(): PrinterState {
    return structuredClone(this.state)
  }

  connect(): void {
    if (this.client)
      return

    const brokerUrl = `mqtts://${this.config.ip}:${this.config.port}`
    const client = this.connector(brokerUrl, {
      username: 'bblp',
      password: this.config.accessCode,
      rejectUnauthorized: false,
      reconnectPeriod: 5000,
    })

    this.client = client

    client.on('connect', () => {
      this.state.connected = true
      this.state.updatedAt = new Date().toISOString()
      client.subscribe(this.reportTopic)
      this.requestPushAll()
      this.emit('state', this.getState())
    })

    client.on('close', () => {
      this.state.connected = false
      this.state.updatedAt = new Date().toISOString()
      this.emit('state', this.getState())
    })

    client.on('error', (error: Error) => {
      this.emit('error', error)
    })

    client.on('message', (_topic: string, payload: Buffer) => {
      this.handleReportMessage(payload.toString('utf8'))
    })
  }

  disconnect(): void {
    if (!this.client)
      return
    this.client.end(true)
    this.client = null
    this.state.connected = false
  }

  handleReportMessage(rawPayload: string): void {
    let parsed: { print?: RawPrintReport } | null
    try {
      parsed = JSON.parse(rawPayload) as { print?: RawPrintReport } | null
    }
    catch {
      return
    }

    if (!parsed || typeof parsed !== 'object' || !parsed.print || typeof parsed.print !== 'object')
      return

    const report = parsed.print
    const nextStageCurrent = parseFiniteNumber(report.stg_cur) ?? this.state.stageCurrent

    this.state = {
      ...this.state,
      updatedAt: new Date().toISOString(),
      gcodeState: parseGcodeState(report.gcode_state, this.state.gcodeState),
      progressPercent: parseFiniteNumber(report.mc_percent) ?? this.state.progressPercent,
      remainingMinutes: parseFiniteNumber(report.mc_remaining_time) ?? this.state.remainingMinutes,
      layerNum: parseFiniteNumber(report.layer_num) ?? this.state.layerNum,
      totalLayerNum: parseFiniteNumber(report.total_layer_num) ?? this.state.totalLayerNum,
      nozzleTemp: parseFiniteNumber(report.nozzle_temper) ?? this.state.nozzleTemp,
      nozzleTargetTemp: parseFiniteNumber(report.nozzle_target_temper) ?? this.state.nozzleTargetTemp,
      bedTemp: parseFiniteNumber(report.bed_temper) ?? this.state.bedTemp,
      bedTargetTemp: parseFiniteNumber(report.bed_target_temper) ?? this.state.bedTargetTemp,
      chamberTemp: parseChamberTemp(report, this.state.chamberTemp),
      coolingFanSpeed: parseFanPercent(report.cooling_fan_speed, this.state.coolingFanSpeed),
      auxFanSpeed: parseFanPercent(report.big_fan1_speed, this.state.auxFanSpeed),
      chamberFanSpeed: parseFanPercent(report.big_fan2_speed, this.state.chamberFanSpeed),
      speedLevel: report.spd_lvl && report.spd_lvl >= 1 && report.spd_lvl <= 4
        ? (report.spd_lvl as SpeedLevel)
        : this.state.speedLevel,
      stageCurrent: nextStageCurrent,
      stageLabel: resolveStageLabel(nextStageCurrent),
      chamberLightOn: parseChamberLight(report.lights_report, this.state.chamberLightOn),
      jobName: parseJobName(report.subtask_name, report.gcode_file, this.state.jobName),
      nozzleType: parseStringField(report.nozzle_type, this.state.nozzleType),
      nozzleDiameter: parseStringField(report.nozzle_diameter, this.state.nozzleDiameter),
      wifiSignal: parseStringField(report.wifi_signal, this.state.wifiSignal),
      hms: Array.isArray(report.hms)
        ? resolveHmsEntries(report.hms)
        : this.state.hms,
      ams: parseAmsUnits(report.ams, this.state.ams),
      activeTrayId: parseActiveTrayId(report.ams, this.state.activeTrayId),
      externalSpool: parseExternalSpool(report, this.state.externalSpool),
      storage: parseStorageState(report, this.state.storage),
    }

    this.emit('state', this.getState())
  }

  publishCommand(payload: Record<string, unknown>): void {
    if (!this.client)
      throw new Error('MQTT client is not connected')
    this.client.publish(this.requestTopic, JSON.stringify(payload))
  }

  requestPushAll(): void {
    this.publishCommand({
      pushing: {
        sequence_id: this.nextSequenceId(),
        command: 'pushall',
      },
    })
  }

  pause(): void {
    this.publishCommand({
      print: {
        sequence_id: this.nextSequenceId(),
        command: 'pause',
      },
    })
  }

  resume(): void {
    this.publishCommand({
      print: {
        sequence_id: this.nextSequenceId(),
        command: 'resume',
      },
    })
  }

  stop(): void {
    this.publishCommand({
      print: {
        sequence_id: this.nextSequenceId(),
        command: 'stop',
      },
    })
  }

  setChamberLight(mode: 'on' | 'off'): void {
    this.publishCommand({
      system: {
        sequence_id: this.nextSequenceId(),
        command: 'ledctrl',
        led_node: 'chamber_light',
        led_mode: mode,
        led_on_time: 500,
        led_off_time: 500,
        loop_times: 0,
        interval_time: 0,
      },
    })
  }

  setSpeedLevel(level: SpeedLevel): void {
    this.publishCommand({
      print: {
        sequence_id: this.nextSequenceId(),
        command: 'print_speed',
        param: String(level),
      },
    })
  }

  setTemperature(target: TemperatureTarget, celsius: number): void {
    if (!Number.isFinite(celsius))
      throw new TypeError('Temperature must be a finite number')
    const command = target === 'nozzle'
      ? 'M104'
      : 'M140'
    const maxTemp = MAX_TEMPERATURE_CELSIUS[target]
    const temp = Math.max(0, Math.min(maxTemp, Math.round(celsius)))
    this.sendGcode(`${command} S${temp}\n`)
  }

  setFanSpeed(fan: FanTarget, percent: number): void {
    const clampedPercent = Math.max(0, Math.min(100, percent))
    const pwm = Math.round((clampedPercent / 100) * 255)
    const fanIndex = FAN_GCODE_INDEX[fan]
    this.sendGcode(`M106 P${fanIndex} S${pwm}\n`)
  }

  jog(axis: JogAxis, distance: number, feedrate?: number): void {
    const resolvedFeedrate = Math.round(feedrate ?? DEFAULT_JOG_FEEDRATE[axis])
    const formattedDistance = formatGcodeNumber(distance)
    this.sendGcode(`G91\nG1 ${axis}${formattedDistance} F${resolvedFeedrate}\nG90\n`)
  }

  home(): void {
    this.sendGcode('G28\n')
  }

  startPrint(options: StartPrintOptions): void {
    const normalizedPath = normalizePrintFilePath(options.filePath)
    if (!normalizedPath)
      throw new TypeError('Invalid print file path')

    const rawPlateNumber = options.plateNumber ?? 1
    if (!Number.isFinite(rawPlateNumber))
      throw new RangeError('Plate number must be a finite number')

    const basename = normalizedPath.split('/').at(-1) ?? normalizedPath
    const isThreeMf = THREE_MF_EXTENSION.test(basename)
    const plateNumber = Math.max(1, Math.min(32, Math.round(rawPlateNumber)))
    const useAms = options.useAms ?? true
    const amsMapping = options.amsMapping !== undefined
      ? [...options.amsMapping]
      : (useAms
          ? [0]
          : [])

    const storage = options.storage ?? 'usb'
    const url = storage === 'internal'
      ? (normalizedPath.startsWith('userdata/')
          ? `file:///${normalizedPath}`
          : `brtc://emmc/${normalizedPath}`)
      : `ftp:///${normalizedPath}`

    // Bambu LAN project_file selects storage via URL scheme:
    // - USB / FTPS volume: ftp:///<relativePath>
    // - Internal Storage: file:///userdata/... for explicit printer paths or brtc://emmc/<name> for cache names
    // For .3mf archives, param targets the sliced plate inside the archive; for raw .gcode, param is the file path.
    this.publishCommand({
      print: {
        sequence_id: this.nextSequenceId(),
        command: 'project_file',
        param: isThreeMf
          ? `Metadata/plate_${plateNumber}.gcode`
          : normalizedPath,
        project_id: '0',
        profile_id: '0',
        task_id: '0',
        subtask_id: '0',
        subtask_name: basename,
        file: '',
        url,
        md5: '',
        bed_type: 'auto',
        bed_levelling: options.bedLeveling ?? true,
        flow_cali: options.flowCalibration ?? false,
        vibration_cali: true,
        layer_inspect: false,
        timelapse: options.timelapse ?? false,
        use_ams: useAms,
        ams_mapping: amsMapping,
      },
    })
  }

  sendGcode(param: string): void {
    this.publishCommand({
      print: {
        sequence_id: this.nextSequenceId(),
        command: 'gcode_line',
        param,
      },
    })
  }

  private nextSequenceId(): string {
    this.sequenceCounter += 1
    return String(this.sequenceCounter)
  }
}
