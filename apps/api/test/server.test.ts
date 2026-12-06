import type { BridgeLike, FtpsLike } from '../src/server.js'
import { EventEmitter } from 'node:events'
import http from 'node:http'
import { describe, expect, it, vi } from 'vitest'
import { parseEnv } from '../src/env.js'
import { BambuFtpsClient } from '../src/ftps.js'
import { MockBambuBridge, MockFtpsClient } from '../src/mock.js'
import { BambuBridge, createInitialPrinterState } from '../src/mqtt.js'
import { buildServer, createPrinterClients, registerShutdownHandlers } from '../src/server.js'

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

  it('streams initial state with meta and updated printer state over WebSocket', async () => {
    const bridge = createFakeBridge()
    const ftps = createFakeFtps()
    const app = await buildServer({
      bridge,
      ftps,
      go2rtcUrl: 'http://127.0.0.1:1984',
      readOnly: true,
      mock: true,
    })

    const address = await app.listen({ port: 0, host: '127.0.0.1' })
    const wsUrl = `${address.replace('http://', 'ws://')}/ws`

    interface WsPayload {
      type: string
      data: { progressPercent: number }
      meta?: { readOnly: boolean, mock: boolean }
    }

    const received: WsPayload[] = []
    await new Promise<void>((resolve, reject) => {
      const ws = new WebSocket(wsUrl)
      ws.addEventListener('error', reject)
      ws.addEventListener('message', (event) => {
        const msg = JSON.parse(String(event.data)) as WsPayload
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
    expect(received[0]?.meta).toEqual({ readOnly: true, mock: true })
    expect(received[1]?.data.progressPercent).toBe(77)

    await app.close()
  })

  it('terminates unresponsive WebSocket clients on missed heartbeat while keeping responsive clients alive', async () => {
    const bridge = createFakeBridge()
    const ftps = createFakeFtps()
    const app = await buildServer({
      bridge,
      ftps,
      go2rtcUrl: 'http://127.0.0.1:1984',
      wsHeartbeatMs: 35,
    })

    const address = await app.listen({ port: 0, host: '127.0.0.1' })
    const url = new URL(address)
    const wsUrl = `${address.replace('http://', 'ws://')}/ws`

    // Healthy client responds to ping frames automatically
    const healthyWs = new WebSocket(wsUrl)
    await new Promise<void>((resolve, reject) => {
      healthyWs.addEventListener('error', reject)
      healthyWs.addEventListener('message', () => resolve(), { once: true })
    })

    // Unresponsive client upgrades to WebSocket over raw TCP and never replies to ping frames
    const deadSocketClosed = new Promise<void>((resolve, reject) => {
      const req = http.request({
        host: url.hostname,
        port: Number(url.port),
        path: '/ws',
        headers: {
          'Connection': 'Upgrade',
          'Upgrade': 'websocket',
          'Sec-WebSocket-Key': 'dGhlIHNhbXBsZSBub25jZQ==',
          'Sec-WebSocket-Version': '13',
        },
      })

      req.on('error', reject)
      req.on('upgrade', (_res, socket) => {
        // Drain incoming frames (initial payload + ping) without ever sending a pong
        socket.resume()
        socket.once('close', () => resolve())
      })
      req.end()
    })

    await deadSocketClosed

    // Wait an extra heartbeat cycle and confirm healthy client still receives live updates
    await new Promise(resolve => setTimeout(resolve, 60))
    const nextUpdate = new Promise<number>((resolve, reject) => {
      healthyWs.addEventListener('error', reject, { once: true })
      healthyWs.addEventListener('message', (event) => {
        const msg = JSON.parse(String(event.data)) as { data: { progressPercent: number } }
        resolve(msg.data.progressPercent)
      }, { once: true })
    })

    const updated = bridge.getState()
    updated.progressPercent = 88
    bridge.emit('state', updated)

    expect(await nextUpdate).toBe(88)
    healthyWs.close()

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

describe('registerShutdownHandlers', () => {
  it('disconnects bridge, closes app, and exits cleanly once on SIGINT/SIGTERM', async () => {
    const target = new EventEmitter()
    let resolveClose!: () => void
    const close = vi.fn(() => new Promise<void>((resolve) => {
      resolveClose = resolve
    }))
    const disconnect = vi.fn()
    const onExit = vi.fn()

    const unregister = registerShutdownHandlers({ close }, { disconnect }, { target, onExit })

    target.emit('SIGINT')
    target.emit('SIGTERM') // duplicate signal while shutdown is in flight

    expect(disconnect).toHaveBeenCalledOnce()
    expect(close).toHaveBeenCalledOnce()

    resolveClose()
    await new Promise(resolve => setTimeout(resolve, 0))
    expect(onExit).toHaveBeenCalledWith(0)

    unregister()
    expect(target.listenerCount('SIGINT')).toBe(0)
    expect(target.listenerCount('SIGTERM')).toBe(0)
  })

  it('exits with code 1 when shutdown throws', async () => {
    const target = new EventEmitter()
    const close = vi.fn().mockRejectedValue(new Error('close failed'))
    const disconnect = vi.fn()
    const onExit = vi.fn()

    const unregister = registerShutdownHandlers({ close }, { disconnect }, { target, onExit })
    target.emit('SIGTERM')

    await new Promise(resolve => setTimeout(resolve, 0))
    expect(disconnect).toHaveBeenCalledOnce()
    expect(close).toHaveBeenCalledOnce()
    expect(onExit).toHaveBeenCalledWith(1)

    unregister()
  })

  it('still closes app and exits with code 1 when bridge.disconnect() throws', async () => {
    const target = new EventEmitter()
    const close = vi.fn().mockResolvedValue(undefined)
    const disconnect = vi.fn(() => {
      throw new Error('mqtt disconnect failed')
    })
    const onExit = vi.fn()

    const unregister = registerShutdownHandlers({ close }, { disconnect }, { target, onExit })
    target.emit('SIGINT')

    await new Promise(resolve => setTimeout(resolve, 0))
    expect(disconnect).toHaveBeenCalledOnce()
    expect(close).toHaveBeenCalledOnce()
    expect(onExit).toHaveBeenCalledWith(1)

    unregister()
  })
})
