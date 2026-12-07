import type { PrinterState } from '../src/mqtt.js'
import type { PushSender, WebPushSubscription } from '../src/push.js'
import { EventEmitter } from 'node:events'
import { mkdtemp, rm } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { PushService } from '../src/push.js'
import { buildServer } from '../src/server.js'

const SAMPLE_SUB: WebPushSubscription = {
  endpoint: 'https://push.example.com/sub/1',
  expirationTime: null,
  keys: {
    p256dh: 'BNcRdreALRFXTkOOUHK1EtK2wtaz5Ry4YfYCA_0QTpQtUbVlUls0VJXg7A8u-Ts1XbjhazAkj7I99e8QcYP7DkM',
    auth: 'tBHItJI5svbpez7KI4CCXg',
  },
}

const SAMPLE_SUB_2: WebPushSubscription = {
  endpoint: 'https://push.example.com/sub/2',
  expirationTime: null,
  keys: {
    p256dh: 'BNcRdreALRFXTkOOUHK1EtK2wtaz5Ry4YfYCA_0QTpQtUbVlUls0VJXg7A8u-Ts1XbjhazAkj7I99e8QcYP7DkM',
    auth: 'tBHItJI5svbpez7KI4CCXg',
  },
}

function makePrinterState(overrides: Partial<PrinterState> = {}): PrinterState {
  return {
    connected: true,
    updatedAt: '2026-12-07T18:00:00.000Z',
    gcodeState: 'IDLE',
    progressPercent: 0,
    remainingMinutes: 0,
    layerNum: 0,
    totalLayerNum: 0,
    nozzleTemp: 25,
    nozzleTargetTemp: 0,
    bedTemp: 25,
    bedTargetTemp: 0,
    chamberTemp: 25,
    coolingFanSpeed: 0,
    auxFanSpeed: 0,
    chamberFanSpeed: 0,
    speedLevel: 2,
    stageCurrent: 0,
    stageLabel: '',
    chamberLightOn: false,
    jobName: 'benchy.gcode.3mf',
    nozzleType: 'hardened_steel',
    nozzleDiameter: '0.4',
    wifiSignal: '-52dBm',
    hms: [],
    ams: [],
    activeTrayId: null,
    externalSpool: null,
    storage: {
      internalAvailable: true,
      usbAvailable: true,
    },
    ...overrides,
  }
}

describe('pushService', () => {
  const tempDirs: string[] = []

  afterEach(async () => {
    await Promise.all(tempDirs.map(dir => rm(dir, { recursive: true, force: true })))
    tempDirs.length = 0
  })

  it('auto-generates and persists VAPID keys and subscriptions across restarts', async () => {
    const dataDir = await mkdtemp(path.join(os.tmpdir(), 'bambu-push-test-'))
    tempDirs.push(dataDir)

    const sender = vi.fn<PushSender>().mockResolvedValue({})
    const service1 = new PushService({ dataDir, sender })
    const key1 = await service1.getPublicKey()
    expect(key1.length).toBeGreaterThan(20)

    await service1.subscribe(SAMPLE_SUB, {
      onPrintFinished: true,
      onProblem: false,
      minSeverity: 'error',
    })

    const service2 = new PushService({ dataDir, sender })
    const key2 = await service2.getPublicKey()
    expect(key2).toBe(key1)
    expect(service2.getSubscriptionPreferences(SAMPLE_SUB.endpoint)).toEqual({
      onPrintFinished: true,
      onProblem: false,
      minSeverity: 'error',
    })
  })

  it('notifies on print finish and print failure according to preferences', async () => {
    const sender = vi.fn<PushSender>().mockResolvedValue({})
    const service = new PushService({ sender })

    await service.subscribe(SAMPLE_SUB, {
      onPrintFinished: true,
      onProblem: false,
      minSeverity: 'warning',
    })
    await service.subscribe(SAMPLE_SUB_2, {
      onPrintFinished: false,
      onProblem: true,
      minSeverity: 'warning',
    })

    // Initial state should not fire
    await service.handleStateUpdate(makePrinterState({ gcodeState: 'FINISH' }))
    expect(sender).not.toHaveBeenCalled()

    // Active print -> FINISH notifies only SAMPLE_SUB
    await service.handleStateUpdate(makePrinterState({ gcodeState: 'RUNNING' }))
    await service.handleStateUpdate(makePrinterState({ gcodeState: 'FINISH', jobName: 'voron_cube.3mf' }))
    expect(sender).toHaveBeenCalledTimes(1)
    expect(sender.mock.calls[0]![0].endpoint).toBe(SAMPLE_SUB.endpoint)
    expect(JSON.parse(sender.mock.calls[0]![1])).toMatchObject({
      event: 'print_finished',
      title: 'Druck abgeschlossen',
      body: 'voron_cube.3mf ist fertig.',
    })

    // Active print -> FAILED notifies only SAMPLE_SUB_2
    sender.mockClear()
    await service.handleStateUpdate(makePrinterState({ gcodeState: 'RUNNING' }))
    await service.handleStateUpdate(makePrinterState({ gcodeState: 'FAILED', jobName: 'voron_cube.3mf' }))
    expect(sender).toHaveBeenCalledTimes(1)
    expect(sender.mock.calls[0]![0].endpoint).toBe(SAMPLE_SUB_2.endpoint)
    expect(JSON.parse(sender.mock.calls[0]![1])).toMatchObject({
      event: 'print_failed',
      title: 'Druck fehlgeschlagen',
    })
  })

  it('filters HMS alerts by minSeverity and avoids duplicate alerts for persistent HMS entries', async () => {
    const sender = vi.fn<PushSender>().mockResolvedValue({})
    const service = new PushService({ sender })

    await service.subscribe(SAMPLE_SUB, {
      onPrintFinished: true,
      onProblem: true,
      minSeverity: 'warning',
    })
    await service.subscribe(SAMPLE_SUB_2, {
      onPrintFinished: true,
      onProblem: true,
      minSeverity: 'error',
    })

    // Baseline state
    await service.handleStateUpdate(makePrinterState({ hms: [] }))

    const warningEntry = {
      id: '0300-1200-0002-0001',
      attr: 0x0300_1200,
      code: 0x0002_0001,
      severity: 'warning' as const,
      message: 'Possible nozzle clog detected.',
      wikiUrl: 'https://wiki.bambulab.com',
    }

    // Warning notifies SAMPLE_SUB (minSeverity: warning) but not SAMPLE_SUB_2 (minSeverity: error)
    await service.handleStateUpdate(makePrinterState({
      hms: [warningEntry],
    }))
    expect(sender).toHaveBeenCalledTimes(1)
    expect(sender.mock.calls[0]![0].endpoint).toBe(SAMPLE_SUB.endpoint)

    // Subsequent tick with the same HMS entry does not re-notify
    sender.mockClear()
    await service.handleStateUpdate(makePrinterState({
      hms: [warningEntry],
    }))
    expect(sender).not.toHaveBeenCalled()

    // New fatal HMS entry notifies both
    const fatalEntry = {
      id: '0300-0200-0001-0006',
      attr: 0x0300_0200,
      code: 0x0001_0006,
      severity: 'fatal' as const,
      message: 'Nozzle over-temperature protection triggered.',
      wikiUrl: 'https://wiki.bambulab.com',
    }
    await service.handleStateUpdate(makePrinterState({
      hms: [warningEntry, fatalEntry],
    }))
    expect(sender).toHaveBeenCalledTimes(2)
  })

  it('removes expired subscriptions when push endpoint returns 410 Gone', async () => {
    const sender = vi.fn<PushSender>().mockRejectedValue({ statusCode: 410 })
    const service = new PushService({ sender })
    await service.subscribe(SAMPLE_SUB)

    const result = await service.sendTest(SAMPLE_SUB.endpoint)
    expect(result).toEqual({ ok: false, reason: 'expired' })
    expect(service.listSubscriptions()).toHaveLength(0)
  })
})

describe('push HTTP routes in buildServer', () => {
  it('supports config, subscribe, status, preferences update, test, and unsubscribe', async () => {
    const sender = vi.fn<PushSender>().mockResolvedValue({})
    const push = new PushService({ sender })
    const emitter = new EventEmitter()
    let currentState = makePrinterState()

    const bridge = {
      getState: () => currentState,
      on: (event: 'state', listener: (state: PrinterState) => void) => emitter.on(event, listener),
      off: (event: 'state', listener: (state: PrinterState) => void) => emitter.off(event, listener),
      pause: () => {},
      resume: () => {},
      stop: () => {},
      setChamberLight: () => {},
      setSpeedLevel: () => {},
      setTemperature: () => {},
      setFanSpeed: () => {},
      jog: () => {},
      home: () => {},
      startPrint: () => {},
      sendGcode: () => {},
    }

    const storage = {
      listPrintFiles: async () => [],
      listTimelapses: async () => [],
      streamTimelapse: async () => {
        throw new Error('not used')
      },
    }

    const app = await buildServer({
      bridge,
      storage,
      go2rtcUrl: 'http://127.0.0.1:1984',
      push,
    })

    try {
      const configRes = await app.inject({ method: 'GET', url: '/api/push/config' })
      expect(configRes.statusCode).toBe(200)
      expect(configRes.json()).toMatchObject({ supported: true })

      const subRes = await app.inject({
        method: 'POST',
        url: '/api/push/subscribe',
        payload: {
          subscription: SAMPLE_SUB,
          preferences: { onPrintFinished: true, onProblem: true, minSeverity: 'warning' },
        },
      })
      expect(subRes.statusCode).toBe(200)

      const statusRes = await app.inject({
        method: 'POST',
        url: '/api/push/status',
        payload: { endpoint: SAMPLE_SUB.endpoint },
      })
      expect(statusRes.statusCode).toBe(200)
      expect(statusRes.json()).toEqual({
        subscribed: true,
        preferences: { onPrintFinished: true, onProblem: true, minSeverity: 'warning' },
      })

      const patchRes = await app.inject({
        method: 'PATCH',
        url: '/api/push/preferences',
        payload: {
          endpoint: SAMPLE_SUB.endpoint,
          preferences: { onPrintFinished: false, minSeverity: 'error' },
        },
      })
      expect(patchRes.statusCode).toBe(200)
      expect(patchRes.json().preferences).toEqual({
        onPrintFinished: false,
        onProblem: true,
        minSeverity: 'error',
      })

      const testRes = await app.inject({
        method: 'POST',
        url: '/api/push/test',
        payload: { endpoint: SAMPLE_SUB.endpoint },
      })
      expect(testRes.statusCode).toBe(200)
      expect(sender).toHaveBeenCalledTimes(1)

      // State transition via bridge triggers push
      sender.mockClear()
      currentState = makePrinterState({ gcodeState: 'RUNNING' })
      emitter.emit('state', currentState)
      currentState = makePrinterState({ gcodeState: 'FAILED' })
      emitter.emit('state', currentState)
      await new Promise(resolve => setTimeout(resolve, 20))
      expect(sender).toHaveBeenCalledTimes(1)

      const unsubRes = await app.inject({
        method: 'POST',
        url: '/api/push/unsubscribe',
        payload: { endpoint: SAMPLE_SUB.endpoint },
      })
      expect(unsubRes.statusCode).toBe(200)
      expect(unsubRes.json()).toEqual({ ok: true, removed: true })
    }
    finally {
      await app.close()
    }
  })
})
