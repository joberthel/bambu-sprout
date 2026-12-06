import type { IClientOptions, MqttClient } from 'mqtt'
import type { Buffer } from 'node:buffer'
import type { HmsRawEntry, HmsResolvedEntry } from './hms.js'
import { EventEmitter } from 'node:events'
import mqtt from 'mqtt'
import { resolveHmsEntries } from './hms.js'
import { resolveStageLabel } from './stages.js'

export type GcodeState = 'IDLE' | 'PREPARE' | 'RUNNING' | 'PAUSE' | 'FINISH' | 'FAILED' | 'UNKNOWN'
export type SpeedLevel = 1 | 2 | 3 | 4
export type TemperatureTarget = 'nozzle' | 'bed'
export type FanTarget = 'part' | 'aux' | 'chamber'
export type JogAxis = 'X' | 'Y' | 'Z'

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
  trayColor?: string
  remain?: number
}

export interface AmsUnitState {
  id: string
  humidity?: string
  temp?: string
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
  hms?: HmsRawEntry[]
  ams?: {
    ams?: Array<{
      id: string
      humidity?: string
      temp?: string
      tray?: Array<{
        id: string
        tray_type?: string
        tray_color?: string
        remain?: number
      }>
    }>
  }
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
  }
}

function parseFiniteNumber(raw: number | string | undefined): number | undefined {
  if (typeof raw === 'number' && Number.isFinite(raw))
    return raw
  if (typeof raw === 'string' && raw.trim().length > 0) {
    const parsed = Number(raw)
    if (Number.isFinite(parsed))
      return parsed
  }
  return undefined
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
      ams: Array.isArray(report.ams?.ams)
        ? report.ams.ams.map(unit => ({
            id: unit.id,
            humidity: unit.humidity,
            temp: unit.temp,
            trays: Array.isArray(unit.tray)
              ? unit.tray.map(tray => ({
                  id: tray.id,
                  trayType: tray.tray_type,
                  trayColor: tray.tray_color,
                  remain: tray.remain,
                }))
              : [],
          }))
        : this.state.ams,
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
