import { afterEach, describe, expect, it, vi } from 'vitest'
import { MockBambuBridge, MockFtpsClient } from '../src/mock.js'

describe('mockBambuBridge', () => {
  afterEach(() => {
    vi.useRealTimers()
  })

  it('initializes with realistic P2S and AMS 2 Pro telemetry and returns cloned state', () => {
    const bridge = new MockBambuBridge()
    const state = bridge.getState()

    expect(state.connected).toBe(false)
    expect(state.gcodeState).toBe('RUNNING')
    expect(state.nozzleTemp).toBe(220)
    expect(state.nozzleTargetTemp).toBe(220)
    expect(state.bedTemp).toBe(60)
    expect(state.bedTargetTemp).toBe(60)
    expect(state.chamberTemp).toBe(34)
    expect(state.ams).toHaveLength(1)
    expect(state.ams[0]?.humidity).toBe('2')
    expect(state.ams[0]?.temp).toBe('23.1')
    expect(state.ams[0]?.trays).toHaveLength(4)

    state.nozzleTemp = 999
    expect(bridge.getState().nozzleTemp).toBe(220)
  })

  it('connects, ticks progress gently, finishes at 100%, and cleans up on disconnect', () => {
    vi.useFakeTimers()
    const bridge = new MockBambuBridge({
      tickIntervalMs: 1000,
      initialState: {
        progressPercent: 98,
        remainingMinutes: 2,
        layerNum: 245,
        totalLayerNum: 250,
      },
    })
    const events: number[] = []
    bridge.on('state', (next) => {
      events.push(next.progressPercent)
    })

    bridge.connect()
    bridge.connect() // idempotent
    expect(bridge.getState().connected).toBe(true)
    expect(events).toEqual([98])

    vi.advanceTimersByTime(1000)
    expect(bridge.getState().progressPercent).toBe(99)
    expect(bridge.getState().remainingMinutes).toBe(1)

    vi.advanceTimersByTime(1000)
    const finished = bridge.getState()
    expect(finished.progressPercent).toBe(100)
    expect(finished.gcodeState).toBe('FINISH')
    expect(finished.layerNum).toBe(250)
    expect(finished.remainingMinutes).toBe(0)
    expect(finished.nozzleTargetTemp).toBe(0)
    expect(finished.bedTargetTemp).toBe(0)

    // Subsequent tick cools temperatures down toward ambient
    vi.advanceTimersByTime(1000)
    expect(bridge.getState().nozzleTemp).toBeLessThan(220)
    expect(bridge.getState().bedTemp).toBeLessThan(60)
    expect(bridge.getState().chamberTemp).toBeLessThan(34)

    const countBeforeDisconnect = events.length
    bridge.disconnect()
    expect(bridge.getState().connected).toBe(false)
    expect(events.length).toBe(countBeforeDisconnect + 1)

    // No further ticks or duplicate disconnect events after disconnect
    vi.advanceTimersByTime(5000)
    bridge.disconnect()
    expect(events.length).toBe(countBeforeDisconnect + 1)
  })

  it('mutates state and emits immediately for pause, resume, stop, light, and speed commands', () => {
    const bridge = new MockBambuBridge()
    const states: string[] = []
    bridge.on('state', next => states.push(next.gcodeState))

    bridge.pause()
    expect(bridge.getState().gcodeState).toBe('PAUSE')

    bridge.resume()
    expect(bridge.getState().gcodeState).toBe('RUNNING')

    bridge.setChamberLight('off')
    expect(bridge.getChamberLightMode()).toBe('off')
    bridge.setChamberLight('on')
    expect(bridge.getChamberLightMode()).toBe('on')

    bridge.setSpeedLevel(4)
    expect(bridge.getState().speedLevel).toBe(4)

    bridge.stop()
    const stopped = bridge.getState()
    expect(stopped.gcodeState).toBe('IDLE')
    expect(stopped.progressPercent).toBe(0)
    expect(stopped.remainingMinutes).toBe(0)
    expect(stopped.layerNum).toBe(0)
    expect(stopped.nozzleTargetTemp).toBe(0)
    expect(stopped.bedTargetTemp).toBe(0)
    expect(stopped.coolingFanSpeed).toBe(0)
    expect(stopped.auxFanSpeed).toBe(0)
    expect(stopped.chamberFanSpeed).toBe(0)
    expect(stopped.stageCurrent).toBe(-1)

    expect(states).toHaveLength(6)
  })

  it('parses temperature and fan G-code commands and records last G-code', () => {
    const bridge = new MockBambuBridge()
    const listener = vi.fn()
    bridge.on('state', listener)

    bridge.sendGcode([
      '; heat and fans',
      'M104 S245',
      'M140 S85',
      'M106 P1 S128',
      'M106 P2 S255',
      'M106 P3 S64',
      'G28',
    ].join('\n'))

    const state = bridge.getState()
    expect(state.nozzleTargetTemp).toBe(245)
    expect(state.bedTargetTemp).toBe(85)
    expect(state.coolingFanSpeed).toBe(50)
    expect(state.auxFanSpeed).toBe(100)
    expect(state.chamberFanSpeed).toBe(25)
    expect(bridge.getLastGcode()).toContain('G28')
    expect(listener).toHaveBeenCalledOnce()

    // Clamps extreme G-code values safely
    bridge.sendGcode('M109 S999\nM190 S500')
    expect(bridge.getState().nozzleTargetTemp).toBe(300)
    expect(bridge.getState().bedTargetTemp).toBe(110)
  })

  it('resolves and clears simulated HMS alerts via setHmsAlerts', () => {
    const bridge = new MockBambuBridge()
    const listener = vi.fn()
    bridge.on('state', listener)

    bridge.setHmsAlerts([
      { attr: 0x07002000, code: 0x00020001 },
    ])

    expect(bridge.getState().hms).toEqual([
      expect.objectContaining({
        id: '0700-2000-0002-0001',
        severity: 'warning',
      }),
    ])
    expect(listener).toHaveBeenCalledOnce()

    bridge.setHmsAlerts([])
    expect(bridge.getState().hms).toEqual([])
    expect(listener).toHaveBeenCalledTimes(2)
  })
})

describe('mockFtpsClient', () => {
  it('returns sample print files and timelapses with normalized paths', async () => {
    const ftps = new MockFtpsClient()

    const prints = await ftps.listPrintFiles()
    expect(prints.length).toBeGreaterThanOrEqual(2)
    expect(prints.some(file => file.name.endsWith('.3mf'))).toBe(true)
    expect(prints.some(file => file.name.endsWith('.gcode'))).toBe(true)
    expect(prints[0]?.path).toBe(`/${prints[0]?.name}`)

    const cachedPrints = await ftps.listPrintFiles('/cache')
    expect(cachedPrints[0]?.path).toBe(`/cache/${cachedPrints[0]?.name}`)

    const timelapses = await ftps.listTimelapses()
    expect(timelapses.length).toBeGreaterThanOrEqual(1)
    expect(timelapses.every(file => file.name.endsWith('.mp4'))).toBe(true)
    expect(timelapses[0]?.path).toBe(`/timelapse/${timelapses[0]?.name}`)
  })
})
