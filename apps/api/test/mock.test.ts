import { Buffer } from 'node:buffer'
import { Readable } from 'node:stream'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { FtpsNotFoundError } from '../src/ftps.js'
import { MockBambuBridge, MockFtpsClient, MockStorageClient } from '../src/mock.js'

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
    expect(state.stageCurrent).toBe(0)
    expect(state.stageLabel).toBe('Printing')
    expect(state.chamberLightOn).toBe(true)
    expect(state.jobName).toBe('3DBenchy_PLA_18m.3mf')
    expect(state.nozzleType).toBe('hardened_steel')
    expect(state.nozzleDiameter).toBe('0.4')
    expect(state.wifiSignal).toBe('-52dBm')
    expect(state.ams).toHaveLength(1)
    expect(state.ams[0]?.humidity).toBe(2)
    expect(state.ams[0]?.humidityRaw).toBe(36)
    expect(state.ams[0]?.temp).toBe(23.1)
    expect(state.ams[0]?.dryTimeMinutes).toBe(0)
    expect(state.ams[0]?.trays).toHaveLength(4)
    expect(state.ams[0]?.trays[0]?.traySubBrands).toBe('PLA Basic')
    expect(state.ams[0]?.trays[3]?.cols).toEqual(['FF6A13FF', '7C3AEDFF'])
    expect(state.activeTrayId).toBe('0')
    expect(state.externalSpool).toMatchObject({
      id: '254',
      trayType: 'TPU',
      traySubBrands: 'TPU 95A HF',
    })
    expect(state.storage).toEqual({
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
    })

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
    expect(finished.coolingFanSpeed).toBe(0)
    expect(finished.auxFanSpeed).toBe(0)
    expect(finished.chamberFanSpeed).toBe(0)
    expect(finished.stageCurrent).toBe(-1)
    expect(finished.stageLabel).toBe('Idle')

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
    expect(bridge.getState().stageCurrent).toBe(5)
    expect(bridge.getState().stageLabel).toBe('M400 Pause')

    bridge.resume()
    expect(bridge.getState().gcodeState).toBe('RUNNING')
    expect(bridge.getState().stageCurrent).toBe(0)
    expect(bridge.getState().stageLabel).toBe('Printing')

    bridge.setChamberLight('off')
    expect(bridge.getChamberLightMode()).toBe('off')
    expect(bridge.getState().chamberLightOn).toBe(false)
    bridge.setChamberLight('on')
    expect(bridge.getChamberLightMode()).toBe('on')
    expect(bridge.getState().chamberLightOn).toBe(true)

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
    expect(stopped.stageLabel).toBe('Idle')
    expect(stopped.jobName).toBe('')

    expect(states).toHaveLength(6)
  })

  it('ignores pause/resume transitions from invalid states and allows pause from PREPARE', () => {
    const idleBridge = new MockBambuBridge({
      initialState: { gcodeState: 'IDLE' },
    })
    const idleListener = vi.fn()
    idleBridge.on('state', idleListener)

    idleBridge.pause()
    idleBridge.resume()
    expect(idleBridge.getState().gcodeState).toBe('IDLE')
    expect(idleListener).not.toHaveBeenCalled()

    const finishBridge = new MockBambuBridge({
      initialState: { gcodeState: 'FINISH' },
    })
    const finishListener = vi.fn()
    finishBridge.on('state', finishListener)

    finishBridge.pause()
    finishBridge.resume()
    expect(finishBridge.getState().gcodeState).toBe('FINISH')
    expect(finishListener).not.toHaveBeenCalled()

    const prepareBridge = new MockBambuBridge({
      initialState: { gcodeState: 'PREPARE' },
    })
    prepareBridge.resume()
    expect(prepareBridge.getState().gcodeState).toBe('PREPARE')

    prepareBridge.pause()
    expect(prepareBridge.getState().gcodeState).toBe('PAUSE')

    prepareBridge.resume()
    expect(prepareBridge.getState().gcodeState).toBe('RUNNING')

    const runningListener = vi.fn()
    prepareBridge.on('state', runningListener)
    prepareBridge.resume()
    expect(runningListener).not.toHaveBeenCalled()
  })

  it('ignores malformed or empty G-code parameter values without zeroing targets', () => {
    const bridge = new MockBambuBridge()
    bridge.sendGcode('M104 S\nM140 S\nM106 P1 S\nM104 Snotanumber\nM106 P S128')

    const state = bridge.getState()
    expect(state.nozzleTargetTemp).toBe(220)
    expect(state.bedTargetTemp).toBe(60)
    expect(state.coolingFanSpeed).toBe(80)
  })

  it('clones initialState overrides and falls back to default interval for invalid tickIntervalMs', () => {
    vi.useFakeTimers()
    const customAms = [
      {
        id: '0',
        humidity: 3,
        humidityRaw: 29,
        temp: 24.0,
        dryTimeMinutes: 0,
        trays: [
          {
            id: '0',
            trayType: 'ABS',
            trayColor: 'FF0000FF',
            remain: 50,
          },
        ],
      },
    ]

    for (const badInterval of [
      0,
      -100,
      Number.NaN,
      Number.POSITIVE_INFINITY,
    ]) {
      const bridge = new MockBambuBridge({
        tickIntervalMs: badInterval,
        initialState: {
          progressPercent: 10,
          ams: customAms,
        },
      })

      customAms[0]!.humidity = 5
      expect(bridge.getState().ams[0]?.humidity).toBe(3)
      customAms[0]!.humidity = 3

      bridge.connect()
      vi.advanceTimersByTime(2999)
      expect(bridge.getState().progressPercent).toBe(10)

      vi.advanceTimersByTime(1)
      expect(bridge.getState().progressPercent).toBe(11)

      bridge.disconnect()
    }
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
        wikiUrl: 'https://wiki.bambulab.com/en/x1/troubleshooting/hmscode/0700_2000_0002_0001',
      }),
    ])
    expect(listener).toHaveBeenCalledOnce()

    bridge.setHmsAlerts([])
    expect(bridge.getState().hms).toEqual([])
    expect(listener).toHaveBeenCalledTimes(2)
  })

  it('toggles realistic sample HMS alerts on and off via toggleSampleHmsAlert', () => {
    const bridge = new MockBambuBridge()
    const listener = vi.fn()
    bridge.on('state', listener)

    expect(bridge.getState().hms).toEqual([])

    const activated = bridge.toggleSampleHmsAlert()
    expect(activated).toBe(true)
    expect(listener).toHaveBeenCalledTimes(1)

    const activeAlerts = bridge.getState().hms
    expect(activeAlerts.length).toBeGreaterThanOrEqual(1)
    for (const alert of activeAlerts) {
      expect(alert.id).toMatch(/^[0-9A-F]{4}-[0-9A-F]{4}-[0-9A-F]{4}-[0-9A-F]{4}$/)
      expect(alert.message.length).toBeGreaterThan(5)
      expect(alert.wikiUrl).toMatch(/^https:\/\/wiki\.bambulab\.com\/en\/x1\/troubleshooting\/hmscode\//)
    }

    const cleared = bridge.toggleSampleHmsAlert()
    expect(cleared).toBe(false)
    expect(bridge.getState().hms).toEqual([])
    expect(listener).toHaveBeenCalledTimes(2)
  })

  it('syncs chamberLightMode and stageLabel from initialState overrides', () => {
    const bridge = new MockBambuBridge({
      initialState: {
        chamberLightOn: false,
        stageCurrent: 1,
      },
    })

    expect(bridge.getChamberLightMode()).toBe('off')
    expect(bridge.getState().chamberLightOn).toBe(false)
    expect(bridge.getState().stageLabel).toBe('Auto Bed Leveling')
  })

  it('updates state and emits immediately for setTemperature, setFanSpeed, jog, and home', () => {
    const bridge = new MockBambuBridge()
    const listener = vi.fn()
    bridge.on('state', listener)

    bridge.setTemperature('nozzle', 250)
    expect(bridge.getState().nozzleTargetTemp).toBe(250)
    expect(bridge.getLastGcode()).toBe('M104 S250\n')

    bridge.setTemperature('nozzle', 999)
    expect(bridge.getState().nozzleTargetTemp).toBe(300)

    bridge.setTemperature('bed', 75)
    expect(bridge.getState().bedTargetTemp).toBe(75)
    expect(bridge.getLastGcode()).toBe('M140 S75\n')

    bridge.setTemperature('bed', -10)
    expect(bridge.getState().bedTargetTemp).toBe(0)

    bridge.setFanSpeed('part', 65)
    expect(bridge.getState().coolingFanSpeed).toBe(65)
    expect(bridge.getLastGcode()).toBe('M106 P1 S166\n')

    bridge.setFanSpeed('aux', 100)
    expect(bridge.getState().auxFanSpeed).toBe(100)
    expect(bridge.getLastGcode()).toBe('M106 P2 S255\n')

    bridge.setFanSpeed('chamber', 30)
    expect(bridge.getState().chamberFanSpeed).toBe(30)
    expect(bridge.getLastGcode()).toBe('M106 P3 S77\n')

    bridge.setFanSpeed('chamber', 150)
    expect(bridge.getState().chamberFanSpeed).toBe(100)

    bridge.jog('X', 0.10000000000000001)
    expect(bridge.getLastGcode()).toBe('G91\nG1 X0.1 F3000\nG90\n')

    bridge.jog('Z', -10)
    expect(bridge.getLastGcode()).toBe('G91\nG1 Z-10 F600\nG90\n')

    bridge.jog('Y', 50, 2400)
    expect(bridge.getLastGcode()).toBe('G91\nG1 Y50 F2400\nG90\n')

    bridge.jog('X', -0)
    expect(bridge.getLastGcode()).toBe('G91\nG1 X0 F3000\nG90\n')

    bridge.home()
    expect(bridge.getLastGcode()).toBe('G28\n')

    expect(listener).toHaveBeenCalledTimes(13)
  })

  it('transitions to PREPARE on startPrint, advances to RUNNING on tick, and rejects invalid paths', () => {
    vi.useFakeTimers()
    const bridge = new MockBambuBridge({
      tickIntervalMs: 1000,
      initialState: {
        gcodeState: 'IDLE',
        jobName: '',
        progressPercent: 0,
        layerNum: 0,
        remainingMinutes: 0,
      },
    })
    const listener = vi.fn()
    bridge.on('state', listener)
    bridge.connect()

    expect(bridge.getLastStartPrint()).toBeNull()
    expect(() => bridge.startPrint({ filePath: '../bad.3mf' })).toThrow('Invalid print file path')
    expect(() => bridge.startPrint({ filePath: '/cache/Gridfinity_2x3_Bin.3mf', plateNumber: Number.NaN })).toThrow(RangeError)

    bridge.startPrint({
      filePath: '/cache/Gridfinity_2x3_Bin.3mf',
      plateNumber: 2,
      bedLeveling: true,
      flowCalibration: true,
      timelapse: true,
      useAms: true,
      amsMapping: [1],
    })

    const preparing = bridge.getState()
    expect(preparing.gcodeState).toBe('PREPARE')
    expect(preparing.jobName).toBe('Gridfinity_2x3_Bin.3mf')
    expect(preparing.progressPercent).toBe(0)
    expect(preparing.layerNum).toBe(0)
    expect(preparing.remainingMinutes).toBe(45)
    expect(preparing.stageCurrent).toBe(1)
    expect(preparing.stageLabel).toBe('Auto Bed Leveling')
    expect(bridge.getLastStartPrint()).toMatchObject({
      filePath: 'cache/Gridfinity_2x3_Bin.3mf',
      plateNumber: 2,
      flowCalibration: true,
      timelapse: true,
      amsMapping: [1],
    })

    vi.advanceTimersByTime(1000)
    const running = bridge.getState()
    expect(running.gcodeState).toBe('RUNNING')
    expect(running.stageCurrent).toBe(0)
    expect(running.stageLabel).toBe('Printing')

    vi.advanceTimersByTime(1000)
    expect(bridge.getState().progressPercent).toBe(1)

    bridge.disconnect()
  })
})

describe('mockFtpsClient', () => {
  it('returns sample print files and timelapses across internal and USB storage and streams sample timelapses', async () => {
    const ftps = new MockStorageClient()
    expect(ftps).toBeInstanceOf(MockFtpsClient)

    const prints = await ftps.listPrintFiles()
    expect(prints.length).toBeGreaterThanOrEqual(4)
    expect(prints.some(file => file.name.endsWith('.3mf'))).toBe(true)
    expect(prints.some(file => file.name.endsWith('.gcode'))).toBe(true)
    expect(prints.some(file => file.storage === 'internal')).toBe(true)
    expect(prints.some(file => file.storage === 'usb')).toBe(true)
    expect(prints[0]?.path).toBe(`/${prints[0]?.name}`)

    const cachedPrints = await ftps.listPrintFiles('/cache')
    expect(cachedPrints[0]?.path).toBe(`/cache/${cachedPrints[0]?.name}`)

    const onlyModelPrints = await ftps.listPrintFiles(['/model'])
    expect(onlyModelPrints.every(file => file.path.startsWith('/model/'))).toBe(true)

    const timelapses = await ftps.listTimelapses()
    expect(timelapses.length).toBeGreaterThanOrEqual(2)
    expect(timelapses.every(file => file.name.endsWith('.mp4'))).toBe(true)
    expect(timelapses.some(file => file.storage === 'internal')).toBe(true)
    expect(timelapses.some(file => file.storage === 'usb')).toBe(true)
    expect(timelapses[0]?.path).toBe(`/timelapse/${timelapses[0]?.name}`)

    const internalTimelapse = timelapses.find(file => file.storage === 'internal')!
    const usbTimelapse = timelapses.find(file => file.storage === 'usb')!

    const stream = await ftps.streamTimelapse(internalTimelapse.name, { storage: 'internal' })
    const chunks: Buffer[] = []
    for await (const chunk of stream) {
      chunks.push(Buffer.isBuffer(chunk)
        ? chunk
        : Buffer.from(chunk))
    }
    const bytes = Buffer.concat(chunks)
    expect(bytes.length).toBeGreaterThan(8)
    expect(bytes.subarray(4, 8).toString('ascii')).toBe('ftyp')

    await expect(ftps.streamTimelapse(internalTimelapse.name, { storage: 'usb' })).rejects.toBeInstanceOf(FtpsNotFoundError)
    await expect(ftps.streamTimelapse(usbTimelapse.name, { storage: 'internal' })).rejects.toBeInstanceOf(FtpsNotFoundError)
    await expect(ftps.streamTimelapse('../secret.mp4')).rejects.toThrow('Invalid timelapse filename')
    await expect(ftps.streamTimelapse('nonexistent.mp4')).rejects.toBeInstanceOf(FtpsNotFoundError)

    const aborted = new AbortController()
    aborted.abort(new Error('Cancelled'))
    await expect(ftps.streamTimelapse(timelapses[0]!.name, { signal: aborted.signal })).rejects.toThrow('Cancelled')

    const midController = new AbortController()
    const abortableStream = await ftps.streamTimelapse(timelapses[0]!.name, { signal: midController.signal })
    midController.abort()
    expect(abortableStream.destroyed).toBe(true)

    // Upload sliced print files to USB and Internal storage and list them
    const usbUpload = await ftps.uploadPrintFile({
      filename: 'Mock_Test.gcode.3mf',
      size: 16,
      md5: 'd41d8cd98f00b204e9800998ecf8427e',
      storage: 'usb',
      openStream: () => Readable.from([
        Buffer.alloc(16, 0x55),
      ]),
    })
    expect(usbUpload).toMatchObject({
      name: 'Mock_Test.gcode.3mf',
      path: '/Mock_Test.gcode.3mf',
      size: 16,
      storage: 'usb',
    })

    const internalUpload = await ftps.uploadPrintFile({
      filename: 'Internal_Test.3mf',
      size: 32,
      md5: 'd41d8cd98f00b204e9800998ecf8427e',
      storage: 'internal',
      openStream: () => Readable.from([
        Buffer.alloc(32, 0x66),
      ]),
    })
    expect(internalUpload).toMatchObject({
      name: 'Internal_Test.3mf',
      path: '/userdata/model/history/Internal_Test.3mf',
      size: 32,
      storage: 'internal',
    })

    const updatedPrints = await ftps.listPrintFiles()
    expect(updatedPrints.some(file => file.name === 'Mock_Test.gcode.3mf' && file.storage === 'usb')).toBe(true)
    expect(updatedPrints.some(file => file.name === 'Internal_Test.3mf' && file.storage === 'internal')).toBe(true)

    await expect(ftps.uploadPrintFile({
      filename: '../bad.3mf',
      size: 8,
      md5: 'd41d8cd98f00b204e9800998ecf8427e',
      openStream: () => Readable.from([
        Buffer.alloc(8),
      ]),
    })).rejects.toThrow('Invalid print filename')
    await expect(ftps.uploadPrintFile({
      filename: 'empty.3mf',
      size: 0,
      md5: 'd41d8cd98f00b204e9800998ecf8427e',
      openStream: () => Readable.from([]),
    })).rejects.toThrow('greater than zero')
    await expect(ftps.uploadPrintFile({
      filename: 'aborted.3mf',
      size: 8,
      md5: 'd41d8cd98f00b204e9800998ecf8427e',
      signal: aborted.signal,
      openStream: () => Readable.from([
        Buffer.alloc(8),
      ]),
    })).rejects.toThrow('Cancelled')
  })
})
