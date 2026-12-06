import type { BridgeLike, FtpsLike } from '../src/server.js'
import { EventEmitter } from 'node:events'
import { describe, expect, it, vi } from 'vitest'
import { parseEnv } from '../src/env.js'
import { BambuFtpsClient } from '../src/ftps.js'
import { MockBambuBridge, MockFtpsClient } from '../src/mock.js'
import { BambuBridge, createInitialPrinterState } from '../src/mqtt.js'
import { buildServer, createPrinterClients } from '../src/server.js'

function createFakeBridge(): BridgeLike & EventEmitter {
  const emitter = new EventEmitter()
  const state = createInitialPrinterState()
  state.connected = true
  state.gcodeState = 'RUNNING'

  return Object.assign(emitter, {
    getState: () => structuredClone(state),
    pause: vi.fn(),
    resume: vi.fn(),
    stop: vi.fn(),
    setChamberLight: vi.fn(),
    setSpeedLevel: vi.fn(),
    sendGcode: vi.fn(),
  })
}

function createFakeFtps(): FtpsLike {
  return {
    listPrintFiles: vi.fn().mockResolvedValue([
      {
        name: 'benchy.3mf',
        path: '/benchy.3mf',
        size: 1234,
        modifiedAt: '2026-01-01',
      },
    ]),
    listTimelapses: vi.fn().mockResolvedValue([]),
  }
}

describe('buildServer', () => {
  it('serves health, state, control commands, and file listings', async () => {
    const bridge = createFakeBridge()
    const ftps = createFakeFtps()
    const app = await buildServer({
      bridge,
      ftps,
      go2rtcUrl: 'http://127.0.0.1:1984',
    })

    const health = await app.inject({ method: 'GET', url: '/api/health' })
    expect(health.statusCode).toBe(200)
    expect(health.json()).toEqual({
      status: 'ok',
      printerConnected: true,
      readOnly: false,
      mock: false,
    })

    const state = await app.inject({ method: 'GET', url: '/api/printer/state' })
    expect(state.statusCode).toBe(200)
    expect(state.json().gcodeState).toBe('RUNNING')

    expect((await app.inject({ method: 'POST', url: '/api/printer/pause' })).statusCode).toBe(200)
    expect((await app.inject({ method: 'POST', url: '/api/printer/resume' })).statusCode).toBe(200)
    expect((await app.inject({ method: 'POST', url: '/api/printer/stop' })).statusCode).toBe(200)
    expect(bridge.pause).toHaveBeenCalledOnce()
    expect(bridge.resume).toHaveBeenCalledOnce()
    expect(bridge.stop).toHaveBeenCalledOnce()

    const lightOk = await app.inject({
      method: 'POST',
      url: '/api/printer/light',
      payload: { mode: 'on' },
    })
    expect(lightOk.statusCode).toBe(200)
    expect(bridge.setChamberLight).toHaveBeenCalledWith('on')

    const lightBad = await app.inject({
      method: 'POST',
      url: '/api/printer/light',
      payload: { mode: 'blink' },
    })
    expect(lightBad.statusCode).toBe(400)

    const speedOk = await app.inject({
      method: 'POST',
      url: '/api/printer/speed',
      payload: { level: 3 },
    })
    expect(speedOk.statusCode).toBe(200)
    expect(bridge.setSpeedLevel).toHaveBeenCalledWith(3)

    const speedBad = await app.inject({
      method: 'POST',
      url: '/api/printer/speed',
      payload: { level: 9 },
    })
    expect(speedBad.statusCode).toBe(400)

    const gcodeOk = await app.inject({
      method: 'POST',
      url: '/api/printer/gcode',
      payload: { gcode: 'G28' },
    })
    expect(gcodeOk.statusCode).toBe(200)
    expect(bridge.sendGcode).toHaveBeenCalledWith('G28')

    const gcodeBad = await app.inject({
      method: 'POST',
      url: '/api/printer/gcode',
      payload: { gcode: '' },
    })
    expect(gcodeBad.statusCode).toBe(400)

    const files = await app.inject({ method: 'GET', url: '/api/files' })
    expect(files.statusCode).toBe(200)
    expect(files.json().prints).toHaveLength(1)

    await app.close()
  })

  it('proxies camera fMP4 stream and returns 502 on upstream failure', async () => {
    const bridge = createFakeBridge()
    const ftps = createFakeFtps()
    const fetchImpl = vi.fn()
      .mockResolvedValueOnce(new Response('mp4-bytes', {
        status: 200,
        headers: { 'content-type': 'video/mp4' },
      }))
      .mockResolvedValueOnce(new Response(null, { status: 503 }))

    const app = await buildServer({
      bridge,
      ftps,
      go2rtcUrl: 'http://127.0.0.1:1984',
      fetchImpl: fetchImpl as unknown as typeof fetch,
    })

    const okRes = await app.inject({ method: 'GET', url: '/api/camera/stream.mp4' })
    expect(okRes.statusCode).toBe(200)
    expect(okRes.headers['content-type']).toContain('video/mp4')
    expect(okRes.body).toBe('mp4-bytes')

    const failRes = await app.inject({ method: 'GET', url: '/api/camera/stream.mp4' })
    expect(failRes.statusCode).toBe(502)

    await app.close()
  })

  it('streams initial and updated printer state over WebSocket', async () => {
    const bridge = createFakeBridge()
    const ftps = createFakeFtps()
    const app = await buildServer({
      bridge,
      ftps,
      go2rtcUrl: 'http://127.0.0.1:1984',
    })

    const address = await app.listen({ port: 0, host: '127.0.0.1' })
    const wsUrl = `${address.replace('http://', 'ws://')}/ws`

    const received: Array<{ type: string, data: { progressPercent: number } }> = []
    await new Promise<void>((resolve, reject) => {
      const ws = new WebSocket(wsUrl)
      ws.addEventListener('error', reject)
      ws.addEventListener('message', (event) => {
        const msg = JSON.parse(String(event.data)) as { type: string, data: { progressPercent: number } }
        received.push(msg)
        if (received.length === 1) {
          const nextState = bridge.getState()
          nextState.progressPercent = 77
          bridge.emit('state', nextState)
        }
        else if (received.length >= 2) {
          ws.close()
          resolve()
        }
      })
    })

    expect(received[0]?.type).toBe('state')
    expect(received[1]?.data.progressPercent).toBe(77)

    await app.close()
  })

  it('blocks all mutating printer endpoints with 403 when readOnly is true and exposes flags in health', async () => {
    const bridge = createFakeBridge()
    const ftps = createFakeFtps()
    const app = await buildServer({
      bridge,
      ftps,
      go2rtcUrl: 'http://127.0.0.1:1984',
      readOnly: true,
      mock: true,
    })

    const health = await app.inject({ method: 'GET', url: '/api/health' })
    expect(health.statusCode).toBe(200)
    expect(health.json()).toEqual({
      status: 'ok',
      printerConnected: true,
      readOnly: true,
      mock: true,
    })

    // Read-only routes still work
    expect((await app.inject({ method: 'GET', url: '/api/printer/state' })).statusCode).toBe(200)
    expect((await app.inject({ method: 'GET', url: '/api/files' })).statusCode).toBe(200)

    const mutations = [
      { url: '/api/printer/pause' },
      { url: '/api/printer/resume' },
      { url: '/api/printer/stop' },

      {
        url: '/api/printer/light',
        payload: { mode: 'on' },
      },

      {
        url: '/api/printer/speed',
        payload: { level: 3 },
      },

      {
        url: '/api/printer/gcode',
        payload: { gcode: 'G28' },
      },
    ]

    for (const req of mutations) {
      const res = await app.inject({
        method: 'POST',
        url: req.url,
        payload: req.payload,
      })
      expect(res.statusCode).toBe(403)
      expect(res.json()).toEqual({ error: 'Printer is in read-only mode' })
    }

    expect(bridge.pause).not.toHaveBeenCalled()
    expect(bridge.resume).not.toHaveBeenCalled()
    expect(bridge.stop).not.toHaveBeenCalled()
    expect(bridge.setChamberLight).not.toHaveBeenCalled()
    expect(bridge.setSpeedLevel).not.toHaveBeenCalled()
    expect(bridge.sendGcode).not.toHaveBeenCalled()

    await app.close()
  })
})

describe('createPrinterClients', () => {
  it('selects MockBambuBridge and MockFtpsClient when BAMBU_MOCK is true', () => {
    const env = parseEnv({ BAMBU_MOCK: 'true' })
    const { bridge, ftps } = createPrinterClients(env)

    expect(bridge).toBeInstanceOf(MockBambuBridge)
    expect(ftps).toBeInstanceOf(MockFtpsClient)
  })

  it('selects real BambuBridge and BambuFtpsClient when BAMBU_MOCK is false', () => {
    const env = parseEnv({
      BAMBU_MOCK: 'false',
      BAMBU_IP: '192.168.1.50',
      BAMBU_SERIAL: '01P00A123456789',
      BAMBU_ACCESS_CODE: '12345678',
    })
    const { bridge, ftps } = createPrinterClients(env)

    expect(bridge).toBeInstanceOf(BambuBridge)
    expect(ftps).toBeInstanceOf(BambuFtpsClient)
  })
})
