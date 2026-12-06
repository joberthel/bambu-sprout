import type { IClientOptions, MqttClient } from 'mqtt'
import type { Buffer } from 'node:buffer'
import type { HmsRawEntry, HmsResolvedEntry } from './hms.js'
import { EventEmitter } from 'node:events'
import mqtt from 'mqtt'
import { resolveHmsEntries } from './hms.js'

export type GcodeState = 'IDLE' | 'PREPARE' | 'RUNNING' | 'PAUSE' | 'FINISH' | 'FAILED' | 'UNKNOWN'
export type SpeedLevel = 1 | 2 | 3 | 4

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

interface RawPrintReport {
  gcode_state?: string
  mc_percent?: number
  mc_remaining_time?: number
  layer_num?: number
  total_layer_num?: number
  nozzle_temper?: number
  nozzle_target_temper?: number
  bed_temper?: number
  bed_target_temper?: number
  chamber_temper?: number
  cooling_fan_speed?: string | number
  big_fan1_speed?: string | number
  big_fan2_speed?: string | number
  spd_lvl?: number
  stg_cur?: number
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
    stageCurrent: 0,
    hms: [],
    ams: [],
  }
}

function parseFanPercent(raw: string | number | undefined, fallback: number): number {
  if (raw === undefined)
    return fallback
  const numeric = typeof raw === 'string'
    ? Number.parseInt(raw, 10)
    : raw
  if (Number.isNaN(numeric))
    return fallback
  if (numeric <= 15)
    return Math.round((numeric / 15) * 100)
  return Math.max(0, Math.min(100, Math.round(numeric)))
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
    let parsed: { print?: RawPrintReport }
    try {
      parsed = JSON.parse(rawPayload) as { print?: RawPrintReport }
    }
    catch {
      return
    }

    const report = parsed.print
    if (!report)
      return

    this.state = {
      ...this.state,
      updatedAt: new Date().toISOString(),
      gcodeState: parseGcodeState(report.gcode_state, this.state.gcodeState),
      progressPercent: report.mc_percent ?? this.state.progressPercent,
      remainingMinutes: report.mc_remaining_time ?? this.state.remainingMinutes,
      layerNum: report.layer_num ?? this.state.layerNum,
      totalLayerNum: report.total_layer_num ?? this.state.totalLayerNum,
      nozzleTemp: report.nozzle_temper ?? this.state.nozzleTemp,
      nozzleTargetTemp: report.nozzle_target_temper ?? this.state.nozzleTargetTemp,
      bedTemp: report.bed_temper ?? this.state.bedTemp,
      bedTargetTemp: report.bed_target_temper ?? this.state.bedTargetTemp,
      chamberTemp: report.chamber_temper ?? this.state.chamberTemp,
      coolingFanSpeed: parseFanPercent(report.cooling_fan_speed, this.state.coolingFanSpeed),
      auxFanSpeed: parseFanPercent(report.big_fan1_speed, this.state.auxFanSpeed),
      chamberFanSpeed: parseFanPercent(report.big_fan2_speed, this.state.chamberFanSpeed),
      speedLevel: report.spd_lvl && report.spd_lvl >= 1 && report.spd_lvl <= 4
        ? (report.spd_lvl as SpeedLevel)
        : this.state.speedLevel,
      stageCurrent: report.stg_cur ?? this.state.stageCurrent,
      hms: report.hms
        ? resolveHmsEntries(report.hms)
        : this.state.hms,
      ams: report.ams?.ams
        ? report.ams.ams.map(unit => ({
            id: unit.id,
            humidity: unit.humidity,
            temp: unit.temp,
            trays: (unit.tray ?? []).map(tray => ({
              id: tray.id,
              trayType: tray.tray_type,
              trayColor: tray.tray_color,
              remain: tray.remain,
            })),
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
