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

    // Zero nested chamber temp is respected and partial reports preserve previous values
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
        subtask_name: '',
        gcode_file: '',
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
  })
})
