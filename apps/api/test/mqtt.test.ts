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
})
