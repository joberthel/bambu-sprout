import type { IClientOptions, MqttClient } from 'mqtt'
import { Buffer } from 'node:buffer'
import { EventEmitter } from 'node:events'
import { describe, expect, it, vi } from 'vitest'
import { BambuBridge } from '../src/mqtt.js'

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
})
