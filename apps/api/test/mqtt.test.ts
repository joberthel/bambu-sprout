import type { IClientOptions, MqttClient } from 'mqtt'
import { Buffer } from 'node:buffer'
import { EventEmitter } from 'node:events'
import { describe, expect, it, vi } from 'vitest'
import { BambuBridge, normalizePrintFilePath } from '../src/mqtt.js'

class FakeMqttClient extends EventEmitter {
  subscribe = vi.fn()
  publish = vi.fn()
  end = vi.fn()
}

describe('bambuBridge', () => {
  it('connects over mqtts, subscribes to report topic, and updates telemetry state', () => {
    const fakeClient = new FakeMqttClient()
    let capturedUrl = ''
    let capturedOptions: IClientOptions | undefined

    const bridge = new BambuBridge(
      {
        ip: '192.168.1.42',
        serial: '01P00A0001',
        accessCode: '11223344',
      },
      (url, options) => {
        capturedUrl = url
        capturedOptions = options
        return fakeClient as unknown as MqttClient
      },
    )

    const states: ReturnType<BambuBridge['getState']>[] = []
    bridge.on('state', state => states.push(state))

    bridge.connect()
    bridge.connect()

    expect(capturedUrl).toBe('mqtts://192.168.1.42:8883')
    expect(capturedOptions).toMatchObject({
      username: 'bblp',
      password: '11223344',
      rejectUnauthorized: false,
    })

    fakeClient.emit('connect')
    expect(fakeClient.subscribe).toHaveBeenCalledWith('device/01P00A0001/report')
    expect(bridge.getState().connected).toBe(true)

    const report = {
      print: {
        gcode_state: 'RUNNING',
        mc_percent: 42,
        mc_remaining_time: 18,
        layer_num: 120,
        total_layer_num: 300,
        nozzle_temper: 220.5,
        nozzle_target_temper: 220,
        bed_temper: 60.2,
        bed_target_temper: 60,
        chamber_temper: 34,
        cooling_fan_speed: '15',
        big_fan1_speed: '80',
        big_fan2_speed: 'invalid',
        spd_lvl: 3,
        stg_cur: 0,
        hms: [
          { attr: 0x07002000, code: 0x00020001 },
        ],
        ams: {
          ams: [
            {
              id: '0',
              humidity: '2',
              temp: '24.1',
              tray: [
                {
                  id: '0',
                  tray_type: 'PLA',
                  tray_color: 'FF0000FF',
                  remain: 75,
                },
              ],
            },
          ],
        },
      },
    }

    fakeClient.emit('message', bridge.reportTopic, Buffer.from(JSON.stringify(report)))

    const state = bridge.getState()
    expect(state.gcodeState).toBe('RUNNING')
    expect(state.progressPercent).toBe(42)
    expect(state.nozzleTemp).toBe(220.5)
    expect(state.coolingFanSpeed).toBe(100)
    expect(state.auxFanSpeed).toBe(80)
    expect(state.speedLevel).toBe(3)
    expect(state.hms).toHaveLength(1)
    expect(state.ams[0]?.trays[0]).toEqual({
      id: '0',
      trayType: 'PLA',
      trayColor: 'FF0000FF',
      remain: 75,
    })

    // Partial report keeps existing telemetry values and ignores unknown gcode_state / out-of-range speed
    fakeClient.emit('message', bridge.reportTopic, Buffer.from(JSON.stringify({
      print: {
        gcode_state: 'SOMETHING_NEW',
        spd_lvl: 99,
      },
    })))
    expect(bridge.getState().gcodeState).toBe('RUNNING')
    expect(bridge.getState().progressPercent).toBe(42)
    expect(bridge.getState().speedLevel).toBe(3)

    // Ignores malformed JSON and non-print payloads
    fakeClient.emit('message', bridge.reportTopic, Buffer.from('{bad json'))
    fakeClient.emit('message', bridge.reportTopic, Buffer.from(JSON.stringify({ system: {} })))

    fakeClient.emit('close')
    expect(bridge.getState().connected).toBe(false)

    const errorSpy = vi.fn()
    bridge.on('error', errorSpy)
    fakeClient.emit('error', new Error('tls error'))
    expect(errorSpy).toHaveBeenCalledTimes(1)

    bridge.disconnect()
    bridge.disconnect()
    expect(fakeClient.end).toHaveBeenCalledWith(true)
    expect(states.length).toBeGreaterThanOrEqual(3)
  })

  it('publishes control commands and throws when disconnected', () => {
    const fakeClient = new FakeMqttClient()
    const bridge = new BambuBridge(
      { ip: '192.168.1.42', serial: 'SER1', accessCode: '12345678' },
      () => fakeClient as unknown as MqttClient,
    )

    expect(() => bridge.pause()).toThrow('MQTT client is not connected')

    bridge.connect()
    bridge.pause()
    bridge.resume()
    bridge.stop()
    bridge.setChamberLight('on')
    bridge.setSpeedLevel(4)
    bridge.sendGcode('G28\n')

    expect(fakeClient.publish).toHaveBeenCalledTimes(6)
    const publishedPayloads = fakeClient.publish.mock.calls.map(call => JSON.parse(String(call[1])))
    expect(publishedPayloads[0]).toMatchObject({
      print: { command: 'pause' },
    })
    expect(publishedPayloads[1]).toMatchObject({
      print: { command: 'resume' },
    })
    expect(publishedPayloads[2]).toMatchObject({
      print: { command: 'stop' },
    })
    expect(publishedPayloads[3]).toMatchObject({
      system: { command: 'ledctrl', led_mode: 'on' },
    })
    expect(publishedPayloads[4]).toMatchObject({
      print: { command: 'print_speed', param: '4' },
    })
    expect(publishedPayloads[5]).toMatchObject({
      print: { command: 'gcode_line', param: 'G28\n' },
    })
  })

  it('publishes bounded temperature, fan, jog, and home G-code commands', () => {
    const fakeClient = new FakeMqttClient()
    const bridge = new BambuBridge(
      { ip: '192.168.1.42', serial: 'SER2', accessCode: '12345678' },
      () => fakeClient as unknown as MqttClient,
    )

    bridge.connect()
    bridge.setTemperature('nozzle', 220)
    bridge.setTemperature('bed', 60)
    bridge.setTemperature('nozzle', 0)
    bridge.setFanSpeed('part', 0)
    bridge.setFanSpeed('part', 50)
    bridge.setFanSpeed('aux', 100)
    bridge.setFanSpeed('chamber', 25)
    bridge.jog('X', 10)
    bridge.jog('Y', -0.10000000000000001)
    bridge.jog('Z', 0.10000000000000001)
    bridge.jog('Z', -10, 1200)
    bridge.jog('X', -0)
    bridge.home()

    const params = fakeClient.publish.mock.calls.map(call =>
      (JSON.parse(String(call[1])) as { print: { command: string, param: string } }).print.param,
    )

    expect(params).toEqual([
      'M104 S220\n',
      'M140 S60\n',
      'M104 S0\n',
      'M106 P1 S0\n',
      'M106 P1 S128\n',
      'M106 P2 S255\n',
      'M106 P3 S64\n',
      'G91\nG1 X10 F3000\nG90\n',
      'G91\nG1 Y-0.1 F3000\nG90\n',
      'G91\nG1 Z0.1 F600\nG90\n',
      'G91\nG1 Z-10 F1200\nG90\n',
      'G91\nG1 X0 F3000\nG90\n',
      'G28\n',
    ])
  })

  it('clamps out-of-range finite temperatures and rejects non-finite temperatures in setTemperature', () => {
    const fakeClient = new FakeMqttClient()
    const bridge = new BambuBridge(
      { ip: '192.168.1.42', serial: 'SER3', accessCode: '12345678' },
      () => fakeClient as unknown as MqttClient,
    )

    bridge.connect()
    bridge.setTemperature('nozzle', 450)
    bridge.setTemperature('nozzle', -25)
    bridge.setTemperature('bed', 180)
    bridge.setTemperature('bed', -10)

    expect(() => bridge.setTemperature('nozzle', Number.NaN)).toThrow('Temperature must be a finite number')
    expect(() => bridge.setTemperature('nozzle', Number.POSITIVE_INFINITY)).toThrow('Temperature must be a finite number')
    expect(() => bridge.setTemperature('bed', Number.NEGATIVE_INFINITY)).toThrow('Temperature must be a finite number')

    const params = fakeClient.publish.mock.calls.map(call =>
      (JSON.parse(String(call[1])) as { print: { command: string, param: string } }).print.param,
    )
    expect(params).toEqual([
      'M104 S300\n',
      'M104 S0\n',
      'M140 S110\n',
      'M140 S0\n',
    ])
  })

  it('parses P2S telemetry fields including nested chamber temp, lights, job name, nozzle info, wifi, and stages', () => {
    const fakeClient = new FakeMqttClient()
    const bridge = new BambuBridge(
      { ip: '192.168.1.42', serial: 'P2S001', accessCode: '12345678' },
      () => fakeClient as unknown as MqttClient,
    )

    // Initial defaults
    const initial = bridge.getState()
    expect(initial.stageCurrent).toBe(-1)
    expect(initial.stageLabel).toBe('Idle')
    expect(initial.chamberLightOn).toBe(false)
    expect(initial.jobName).toBe('')
    expect(initial.nozzleType).toBe('')
    expect(initial.nozzleDiameter).toBe('')
    expect(initial.wifiSignal).toBe('')

    // Nested P2S device.ctc.info.temp takes precedence over chamber_temper
    bridge.handleReportMessage(JSON.stringify({
      print: {
        chamber_temper: 28,
        device: {
          ctc: {
            info: {
              temp: 37,
            },
          },
        },
        lights_report: [
          { node: 'work_light', mode: 'off' },
          { node: 'chamber_light', mode: 'on' },
        ],
        subtask_name: 'Gridfinity_Bin.3mf',
        gcode_file: '/data/Metadata/plate_1.gcode',
        nozzle_type: 'hardened_steel',
        nozzle_diameter: '0.4',
        wifi_signal: '-48dBm',
        stg_cur: 1,
      },
    }))

    let state = bridge.getState()
    expect(state.chamberTemp).toBe(37)
    expect(state.chamberLightOn).toBe(true)
    expect(state.jobName).toBe('Gridfinity_Bin.3mf')
    expect(state.nozzleType).toBe('hardened_steel')
    expect(state.nozzleDiameter).toBe('0.4')
    expect(state.wifiSignal).toBe('-48dBm')
    expect(state.stageCurrent).toBe(1)
    expect(state.stageLabel).toBe('Auto Bed Leveling')

    // Falls back to chamber_temper when nested temp is absent, and gcode_file when subtask_name is blank
    bridge.handleReportMessage(JSON.stringify({
      print: {
        chamber_temper: '31.5',
        device: {
          ctc: {
            info: {
              temp: 'not-a-number',
            },
          },
        },
        lights_report: [
          { node: 'chamber_light', mode: 'off' },
        ],
        subtask_name: '   ',
        gcode_file: 'Benchy_Fallback.gcode',
        nozzle_diameter: 0.6,
        wifi_signal: -55,
        stg_cur: 13,
      },
    }))

    state = bridge.getState()
    expect(state.chamberTemp).toBe(31.5)
    expect(state.chamberLightOn).toBe(false)
    expect(state.jobName).toBe('Benchy_Fallback.gcode')
    expect(state.nozzleDiameter).toBe('0.6')
    expect(state.wifiSignal).toBe('-55')
    expect(state.stageCurrent).toBe(13)
    expect(state.stageLabel).toBe('Homing Toolhead')

    // Zero nested chamber temp is respected and partial reports omitting job fields preserve previous values
    bridge.handleReportMessage(JSON.stringify({
      print: {
        chamber_temper: 29,
        device: {
          ctc: {
            info: {
              temp: 0,
            },
          },
        },
        lights_report: [
          { node: 'work_light', mode: 'on' },
        ],
        nozzle_type: '   ',
        stg_cur: 99,
      },
    }))

    state = bridge.getState()
    expect(state.chamberTemp).toBe(0)
    expect(state.chamberLightOn).toBe(false)
    expect(state.jobName).toBe('Benchy_Fallback.gcode')
    expect(state.nozzleType).toBe('hardened_steel')
    expect(state.stageCurrent).toBe(99)
    expect(state.stageLabel).toBe('Stage 99')

    // Explicit empty strings clear jobName
    bridge.handleReportMessage(JSON.stringify({
      print: {
        subtask_name: '',
        gcode_file: '',
      },
    }))

    state = bridge.getState()
    expect(state.jobName).toBe('')
  })

  it('hardens report parsing against malformed payloads, bad lights entries, non-numeric temps, and negative fan values', () => {
    const fakeClient = new FakeMqttClient()
    const bridge = new BambuBridge(
      { ip: '192.168.1.42', serial: 'P2S002', accessCode: '12345678' },
      () => fakeClient as unknown as MqttClient,
    )

    // Seed valid state
    bridge.handleReportMessage(JSON.stringify({
      print: {
        mc_percent: 55,
        mc_remaining_time: 24,
        layer_num: 10,
        total_layer_num: 100,
        nozzle_temper: 215.5,
        nozzle_target_temper: 220,
        bed_temper: 60,
        bed_target_temper: 60,
        cooling_fan_speed: 80,
        big_fan1_speed: 60,
        big_fan2_speed: 40,
        stg_cur: 1,
        lights_report: [
          { node: 'chamber_light', mode: 'on' },
        ],
        hms: [
          { attr: 0x07002000, code: 0x00020001 },
        ],
        ams: {
          ams: [
            {
              id: '0',
              tray: [
                { id: '0', tray_type: 'PLA' },
              ],
            },
          ],
        },
      },
    }))

    const stateSpy = vi.fn()
    bridge.on('state', stateSpy)

    // Null, primitive, and non-object print payloads are ignored without throwing
    expect(() => bridge.handleReportMessage('null')).not.toThrow()
    expect(() => bridge.handleReportMessage('42')).not.toThrow()
    expect(() => bridge.handleReportMessage('"text"')).not.toThrow()
    expect(() => bridge.handleReportMessage(JSON.stringify({ print: null }))).not.toThrow()
    expect(() => bridge.handleReportMessage(JSON.stringify({ print: 'invalid' }))).not.toThrow()
    expect(stateSpy).not.toHaveBeenCalled()

    // Malformed nested fields, non-numeric temps/counters, and negative fan speeds
    expect(() => bridge.handleReportMessage(JSON.stringify({
      print: {
        mc_percent: 'not-a-number',
        mc_remaining_time: null,
        layer_num: '',
        total_layer_num: {},
        nozzle_temper: 'NaN',
        nozzle_target_temper: false,
        bed_temper: 'hot',
        bed_target_temper: null,
        stg_cur: 'invalid',
        cooling_fan_speed: -5,
        big_fan1_speed: '-12',
        big_fan2_speed: null,
        lights_report: [
          null,
          'bad-entry',
          { node: 'chamber_light', mode: 123 },
        ],
        hms: 'not-an-array',
        ams: { ams: 'not-an-array' },
      },
    }))).not.toThrow()

    const state = bridge.getState()
    expect(state.progressPercent).toBe(55)
    expect(state.remainingMinutes).toBe(24)
    expect(state.layerNum).toBe(10)
    expect(state.totalLayerNum).toBe(100)
    expect(state.nozzleTemp).toBe(215.5)
    expect(state.nozzleTargetTemp).toBe(220)
    expect(state.bedTemp).toBe(60)
    expect(state.bedTargetTemp).toBe(60)
    expect(state.stageCurrent).toBe(1)
    expect(state.coolingFanSpeed).toBe(0)
    expect(state.auxFanSpeed).toBe(0)
    expect(state.chamberFanSpeed).toBe(40)
    expect(state.chamberLightOn).toBe(true)
    expect(state.hms).toHaveLength(1)
    expect(state.ams).toHaveLength(1)

    // Non-array unit.tray defaults safely to empty trays
    bridge.handleReportMessage(JSON.stringify({
      print: {
        ams: {
          ams: [
            { id: '1', tray: 'invalid' },
          ],
        },
      },
    }))
    expect(bridge.getState().ams).toEqual([
      {
        id: '1',
        humidity: undefined,
        temp: undefined,
        trays: [],
      },
    ])

    // Malformed HMS entries in an array are filtered out without throwing
    expect(() => bridge.handleReportMessage(JSON.stringify({
      print: {
        hms: [
          null,
          'bad',
          { attr: 'invalid', code: 1 },
          { attr: 0x03000100, code: 0x00010001 },
        ],
      },
    }))).not.toThrow()
    expect(bridge.getState().hms).toEqual([
      {
        id: '0300-0100-0001-0001',
        attr: 0x03000100,
        code: 0x00010001,
        severity: 'error',
        message: 'Heatbed temperature sensor anomaly detected.',
        wikiUrl: 'https://wiki.bambulab.com/en/x1/troubleshooting/hmscode/0300_0100_0001_0001',
      },
    ])

    // Empty HMS array clears previously active HMS alerts
    bridge.handleReportMessage(JSON.stringify({
      print: {
        hms: [],
      },
    }))
    expect(bridge.getState().hms).toEqual([])
  })

  it('parses full P2S AMS 2 Pro telemetry, active tray states, and external spool from vir_slot and vt_tray', () => {
    const fakeClient = new FakeMqttClient()
    const bridge = new BambuBridge(
      { ip: '192.168.1.42', serial: 'P2SAMS1', accessCode: '12345678' },
      () => fakeClient as unknown as MqttClient,
    )

    expect(bridge.getState().activeTrayId).toBeNull()
    expect(bridge.getState().externalSpool).toBeNull()

    // Full P2S AMS 2 Pro report with drying, multi-color cols, RFID + non-RFID trays, and vir_slot
    bridge.handleReportMessage(JSON.stringify({
      print: {
        ams: {
          tray_now: '0',
          ams: [
            {
              id: '0',
              humidity: '2',
              humidity_raw: '36',
              temp: '23.1',
              dry_time: 135,
              tray: [
                {
                  id: '0',
                  tray_type: 'PLA',
                  tray_sub_brands: 'PLA Basic',
                  tray_color: '00AE42FF',
                  cols: ['00AE42FF'],
                  remain: 84,
                  nozzle_temp_min: '190',
                  nozzle_temp_max: '230',
                  drying_temp: '55',
                  drying_time: '8',
                },
                {
                  id: '1',
                  tray_type: 'PLA',
                  tray_sub_brands: 'PLA Silk Dual',
                  tray_color: 'FF6A13FF',
                  cols: ['FF6A13FF', '', null, 123, '7C3AEDFF'],
                  remain: -1,
                  nozzle_temp_min: 200,
                  nozzle_temp_max: 230,
                  drying_temp: 55,
                  drying_time: 8,
                },
                {
                  id: 2,
                  tray_type: 'PETG',
                  tray_sub_brands: 'PETG HF',
                  tray_color: '161616FF',
                  remain: 120,
                  nozzle_temp_min: '230',
                  nozzle_temp_max: '260',
                },
                {
                  id: '3',
                  tray_type: '',
                  tray_color: '',
                  remain: '-1',
                },
              ],
            },
          ],
        },
        vir_slot: [
          null,
          'invalid-entry',
          {
            id: '255',
            tray_type: 'ABS',
          },
          {
            id: '254',
            tray_type: 'TPU',
            tray_sub_brands: 'TPU 95A HF',
            tray_color: '161616FF',
            cols: ['161616FF'],
            remain: -1,
            nozzle_temp_min: '220',
            nozzle_temp_max: '240',
            drying_temp: '70',
            drying_time: '8',
          },
        ],
      },
    }))

    let state = bridge.getState()
    expect(state.activeTrayId).toBe('0')
    expect(state.ams).toEqual([
      {
        id: '0',
        humidity: 2,
        humidityRaw: 36,
        temp: 23.1,
        dryTimeMinutes: 135,
        trays: [
          {
            id: '0',
            trayType: 'PLA',
            traySubBrands: 'PLA Basic',
            trayColor: '00AE42FF',
            cols: ['00AE42FF'],
            remain: 84,
            nozzleTempMin: 190,
            nozzleTempMax: 230,
            dryingTemp: 55,
            dryingTime: 8,
          },
          {
            id: '1',
            trayType: 'PLA',
            traySubBrands: 'PLA Silk Dual',
            trayColor: 'FF6A13FF',
            cols: ['FF6A13FF', '7C3AEDFF'],
            nozzleTempMin: 200,
            nozzleTempMax: 230,
            dryingTemp: 55,
            dryingTime: 8,
          },
          {
            id: '2',
            trayType: 'PETG',
            traySubBrands: 'PETG HF',
            trayColor: '161616FF',
            remain: 100,
            nozzleTempMin: 230,
            nozzleTempMax: 260,
          },
          {
            id: '3',
          },
        ],
      },
    ])
    expect(state.externalSpool).toEqual({
      id: '254',
      trayType: 'TPU',
      traySubBrands: 'TPU 95A HF',
      trayColor: '161616FF',
      cols: ['161616FF'],
      nozzleTempMin: 220,
      nozzleTempMax: 240,
      dryingTemp: 70,
      dryingTime: 8,
    })

    // tray_now '254' maps to 'external' and partial report preserves externalSpool & AMS units
    bridge.handleReportMessage(JSON.stringify({
      print: {
        ams: {
          tray_now: '254',
        },
      },
    }))
    state = bridge.getState()
    expect(state.activeTrayId).toBe('external')
    expect(state.ams).toHaveLength(1)
    expect(state.externalSpool?.trayType).toBe('TPU')

    // tray_now '255' clears activeTrayId to null; numeric tray_now '4' maps to '4'
    bridge.handleReportMessage(JSON.stringify({
      print: {
        ams: { tray_now: '255' },
      },
    }))
    expect(bridge.getState().activeTrayId).toBeNull()

    bridge.handleReportMessage(JSON.stringify({
      print: {
        ams: { tray_now: 4 },
      },
    }))
    expect(bridge.getState().activeTrayId).toBe('4')

    // Invalid tray_now values preserve previous activeTrayId
    for (const invalidTray of ['not-a-number', 1.5, -1, 16, 999]) {
      bridge.handleReportMessage(JSON.stringify({
        print: {
          ams: { tray_now: invalidTray },
        },
      }))
      expect(bridge.getState().activeTrayId).toBe('4')
    }

    // vir_slot without id '254' picks first populated slot
    bridge.handleReportMessage(JSON.stringify({
      print: {
        vir_slot: [
          { id: '0', tray_type: '' },
          {
            id: '1',
            tray_type: 'ASA',
            tray_color: '336699FF',
            remain: 0,
          },
        ],
      },
    }))
    expect(bridge.getState().externalSpool).toEqual({
      id: '1',
      trayType: 'ASA',
      trayColor: '336699FF',
      remain: 0,
    })

    // Empty vir_slot falls back to vt_tray when present
    bridge.handleReportMessage(JSON.stringify({
      print: {
        vir_slot: [
          { id: '254', tray_type: '' },
        ],
        vt_tray: {
          tray_type: 'PLA',
          tray_sub_brands: 'PLA Matte',
          tray_color: 'FFFFFFFF',
          remain: -1,
        },
      },
    }))
    expect(bridge.getState().externalSpool).toEqual({
      id: '254',
      trayType: 'PLA',
      traySubBrands: 'PLA Matte',
      trayColor: 'FFFFFFFF',
    })

    // Unloaded vir_slot without vt_tray clears externalSpool to null
    bridge.handleReportMessage(JSON.stringify({
      print: {
        vir_slot: [
          { id: '254', tray_type: '' },
        ],
      },
    }))
    expect(bridge.getState().externalSpool).toBeNull()

    // Direct vt_tray without vir_slot populates externalSpool and empty vt_tray clears it
    bridge.handleReportMessage(JSON.stringify({
      print: {
        vt_tray: {
          id: '254',
          tray_type: 'PETG',
          tray_color: '0055FFFF',
        },
      },
    }))
    expect(bridge.getState().externalSpool).toEqual({
      id: '254',
      trayType: 'PETG',
      trayColor: '0055FFFF',
    })

    bridge.handleReportMessage(JSON.stringify({
      print: {
        vt_tray: {
          id: '254',
          tray_type: '',
        },
      },
    }))
    expect(bridge.getState().externalSpool).toBeNull()
  })

  it('hardens AMS 2 Pro and external spool parsing against malformed entries and out-of-range values', () => {
    const fakeClient = new FakeMqttClient()
    const bridge = new BambuBridge(
      { ip: '192.168.1.42', serial: 'P2SAMS2', accessCode: '12345678' },
      () => fakeClient as unknown as MqttClient,
    )

    // Seed an external spool first to verify malformed vir_slot does not clobber it
    bridge.handleReportMessage(JSON.stringify({
      print: {
        vir_slot: [
          { id: '254', tray_type: 'PLA' },
        ],
      },
    }))
    expect(bridge.getState().externalSpool?.trayType).toBe('PLA')

    expect(() => bridge.handleReportMessage(JSON.stringify({
      print: {
        ams: {
          ams: [
            null,
            'bad-unit',
            [],
            { id: '   ' },
            {
              id: 0,
              humidity: '0',
              humidity_raw: 150,
              temp: 'not-a-temp',
              dry_time: -20,
              tray: [
                null,
                'bad-tray',
                {},
                { id: '' },
                {
                  id: '0',
                  tray_type: 'PLA',
                  cols: ['', null],
                  remain: -5,
                  nozzle_temp_min: -10,
                  nozzle_temp_max: 'bad',
                  drying_temp: -1,
                  drying_time: 'nan',
                },
              ],
            },
            {
              id: '1',
              humidity: 6,
              humidity_raw: -5,
              temp: 25.5,
              dry_time: 0,
              tray: [],
            },
          ],
        },
        vir_slot: 'not-an-array',
      },
    }))).not.toThrow()

    const state = bridge.getState()
    expect(state.ams).toEqual([
      {
        id: '0',
        trays: [
          {
            id: '0',
            trayType: 'PLA',
          },
        ],
      },
      {
        id: '1',
        temp: 25.5,
        dryTimeMinutes: 0,
        trays: [],
      },
    ])
    expect(state.externalSpool?.trayType).toBe('PLA')
  })

  it('validates and normalizes print file paths and publishes Bambu project_file commands', () => {
    expect(normalizePrintFilePath('/cache/3DBenchy.3mf')).toBe('cache/3DBenchy.3mf')
    expect(normalizePrintFilePath('model/Part_1.gcode')).toBe('model/Part_1.gcode')
    expect(normalizePrintFilePath('/My Model.3MF')).toBe('My Model.3MF')
    expect(normalizePrintFilePath('/userdata/model/history/Long Model Name ....gcode.3mf')).toBe('userdata/model/history/Long Model Name ....gcode.3mf')

    const badPaths = [
      '',
      '   ',
      '/',
      '/cache/',
      '/../secret.3mf',
      'cache/../secret.3mf',
      'cache/./secret.3mf',
      '/cache/.hidden.3mf',
      'cache\\benchy.3mf',
      '/cache//benchy.3mf',
      '/cache/benchy.3mf?foo=bar',
      '/cache/benchy.3mf#plate1',
      '/cache/benchy.3mf\nG28',
      '/cache/benchy.3mf\0.txt',
      '/cache/%2e%2e/benchy.3mf',
      '/cache/user@host/benchy.3mf',
      'evil@host/benchy.3mf',
      '/cache/   /benchy.3mf',
      '/   /benchy.3mf',
      '/cache/notes.txt',
      `${'a'.repeat(510)}.3mf`,
    ]
    for (const path of badPaths)
      expect(normalizePrintFilePath(path)).toBeNull()

    const fakeClient = new FakeMqttClient()
    const bridge = new BambuBridge(
      { ip: '192.168.1.42', serial: 'P2SPRINT1', accessCode: '12345678' },
      () => fakeClient as unknown as MqttClient,
    )

    bridge.connect()

    // Default .3mf options
    bridge.startPrint({ filePath: '/cache/Gridfinity_Bin.3mf' })
    // Custom .3mf options with explicit plate, calibration, timelapse, and AMS mapping
    bridge.startPrint({
      filePath: 'model/MultiPlate.3mf',
      plateNumber: 3,
      bedLeveling: false,
      flowCalibration: true,
      timelapse: true,
      useAms: true,
      amsMapping: [2, 0],
    })
    // Raw .gcode with AMS disabled
    bridge.startPrint({
      filePath: '/Cable_Clip.gcode',
      useAms: false,
    })

    expect(() => bridge.startPrint({ filePath: '../bad.3mf' })).toThrow('Invalid print file path')
    expect(() => bridge.startPrint({ filePath: '/cache/Gridfinity_Bin.3mf', plateNumber: Number.NaN })).toThrow(RangeError)
    expect(() => bridge.startPrint({ filePath: '/cache/Gridfinity_Bin.3mf', plateNumber: Number.POSITIVE_INFINITY })).toThrow(RangeError)
    expect(() => bridge.startPrint({ filePath: '/cache/Gridfinity_Bin.3mf', plateNumber: Number.NEGATIVE_INFINITY })).toThrow(RangeError)

    const payloads = fakeClient.publish.mock.calls.map(call => JSON.parse(String(call[1])) as { print: Record<string, unknown> })
    expect(payloads[0]).toEqual({
      print: {
        sequence_id: '1',
        command: 'project_file',
        param: 'Metadata/plate_1.gcode',
        project_id: '0',
        profile_id: '0',
        task_id: '0',
        subtask_id: '0',
        subtask_name: 'Gridfinity_Bin.3mf',
        file: '',
        url: 'ftp:///cache/Gridfinity_Bin.3mf',
        md5: '',
        bed_type: 'auto',
        bed_levelling: true,
        flow_cali: false,
        vibration_cali: true,
        layer_inspect: false,
        timelapse: false,
        use_ams: true,
        ams_mapping: [0],
      },
    })
    expect(payloads[1]).toEqual({
      print: {
        sequence_id: '2',
        command: 'project_file',
        param: 'Metadata/plate_3.gcode',
        project_id: '0',
        profile_id: '0',
        task_id: '0',
        subtask_id: '0',
        subtask_name: 'MultiPlate.3mf',
        file: '',
        url: 'ftp:///model/MultiPlate.3mf',
        md5: '',
        bed_type: 'auto',
        bed_levelling: false,
        flow_cali: true,
        vibration_cali: true,
        layer_inspect: false,
        timelapse: true,
        use_ams: true,
        ams_mapping: [2, 0],
      },
    })
    expect(payloads[2]).toEqual({
      print: {
        sequence_id: '3',
        command: 'project_file',
        param: 'Cable_Clip.gcode',
        project_id: '0',
        profile_id: '0',
        task_id: '0',
        subtask_id: '0',
        subtask_name: 'Cable_Clip.gcode',
        file: '',
        url: 'ftp:///Cable_Clip.gcode',
        md5: '',
        bed_type: 'auto',
        bed_levelling: true,
        flow_cali: false,
        vibration_cali: true,
        layer_inspect: false,
        timelapse: false,
        use_ams: false,
        ams_mapping: [],
      },
    })

    // Internal storage absolute /userdata/... path uses file:/// URI; relative cache name uses brtc://emmc/
    bridge.startPrint({
      filePath: '/userdata/model/bbl/bbl-n7/3DBenchy.gcode.3mf',
      storage: 'internal',
    })
    bridge.startPrint({
      filePath: 'Spool_Holder.gcode.3mf',
      storage: 'internal',
    })

    const internalPayloads = fakeClient.publish.mock.calls
      .slice(3)
      .map(call => JSON.parse(String(call[1])) as { print: Record<string, unknown> })

    expect(internalPayloads[0]?.print.url).toBe('file:///userdata/model/bbl/bbl-n7/3DBenchy.gcode.3mf')
    expect(internalPayloads[0]?.print.subtask_name).toBe('3DBenchy.gcode.3mf')
    expect(internalPayloads[1]?.print.url).toBe('brtc://emmc/Spool_Holder.gcode.3mf')
  })

  it('parses P2S internal & USB storage capacity telemetry from ipcam and sdcard and preserves values across partial deltas', () => {
    const fakeClient = new FakeMqttClient()
    const bridge = new BambuBridge(
      { ip: '192.168.1.42', serial: 'P2SSTOR1', accessCode: '12345678' },
      () => fakeClient as unknown as MqttClient,
    )

    expect(bridge.getState().storage).toEqual({
      internal: { available: false, freeKb: 0, totalKb: 0 },
      usb: { available: false, freeKb: 0, totalKb: 0 },
    })

    // Full P2S report with internal storage available and no USB stick inserted
    bridge.handleReportMessage(JSON.stringify({
      print: {
        sdcard: false,
        ipcam: {
          tl_internal_free_kb: 898_470,
          tl_internal_total_kb: 962_560,
          tl_external_free_kb: 0,
          tl_external_total_kb: 0,
        },
      },
    }))

    expect(bridge.getState().storage).toEqual({
      internal: { available: true, freeKb: 898_470, totalKb: 962_560 },
      usb: { available: false, freeKb: 0, totalKb: 0 },
    })

    // Partial delta omitting ipcam/sdcard preserves storage telemetry
    bridge.handleReportMessage(JSON.stringify({
      print: {
        nozzle_temper: 45,
      },
    }))

    expect(bridge.getState().storage).toEqual({
      internal: { available: true, freeKb: 898_470, totalKb: 962_560 },
      usb: { available: false, freeKb: 0, totalKb: 0 },
    })

    // USB stick inserted
    bridge.handleReportMessage(JSON.stringify({
      print: {
        sdcard: true,
        ipcam: {
          tl_external_free_kb: 12_400_000,
          tl_external_total_kb: 31_200_000,
        },
      },
    }))

    expect(bridge.getState().storage).toEqual({
      internal: { available: true, freeKb: 898_470, totalKb: 962_560 },
      usb: { available: true, freeKb: 12_400_000, totalKb: 31_200_000 },
    })

    // USB stick removed via sdcard: false delta without ipcam clears USB capacity
    bridge.handleReportMessage(JSON.stringify({
      print: {
        sdcard: false,
      },
    }))

    expect(bridge.getState().storage).toEqual({
      internal: { available: true, freeKb: 898_470, totalKb: 962_560 },
      usb: { available: false, freeKb: 0, totalKb: 0 },
    })

    // External capacity alone marks USB available even without sdcard flag
    bridge.handleReportMessage(JSON.stringify({
      print: {
        ipcam: {
          tl_external_total_kb: 16_000_000,
          tl_external_free_kb: 8_000_000,
        },
      },
    }))
    expect(bridge.getState().storage.usb).toEqual({
      available: true,
      freeKb: 8_000_000,
      totalKb: 16_000_000,
    })
  })
})
