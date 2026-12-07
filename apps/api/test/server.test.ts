import type { UploadPrintFileOptions } from '../src/ftps.js'
import type { GcodeState } from '../src/mqtt.js'
import type { BridgeLike, FtpsLike } from '../src/server.js'
import { Buffer } from 'node:buffer'
import { createHash } from 'node:crypto'
import { EventEmitter } from 'node:events'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import { Readable } from 'node:stream'
import fastifyWebsocket from '@fastify/websocket'
import Fastify from 'fastify'
import { describe, expect, it, vi } from 'vitest'
import { parseEnv } from '../src/env.js'
import { FtpsNotFoundError } from '../src/ftps.js'
import { MockBambuBridge, MockFtpsClient, MockStorageClient } from '../src/mock.js'
import { BambuBridge, createInitialPrinterState } from '../src/mqtt.js'
import { buildServer, createPrinterClients, registerShutdownHandlers } from '../src/server.js'
import { PrinterStorageClient } from '../src/storage.js'

function createFakeBridge(connected = true, gcodeState: GcodeState = 'RUNNING'): BridgeLike & EventEmitter {
  const emitter = new EventEmitter()
  const state = createInitialPrinterState()
  state.connected = connected
  state.gcodeState = gcodeState

  return Object.assign(emitter, {
    getState: () => structuredClone(state),
    pause: vi.fn(),
    resume: vi.fn(),
    stop: vi.fn(),
    setChamberLight: vi.fn(),
    setSpeedLevel: vi.fn(),
    setTemperature: vi.fn(),
    setFanSpeed: vi.fn(),
    jog: vi.fn(),
    home: vi.fn(),
    startPrint: vi.fn(),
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
        storage: 'usb',
      },
    ]),
    listTimelapses: vi.fn().mockResolvedValue([]),
    streamTimelapse: vi.fn().mockImplementation(async () => Readable.from([
      Buffer.from('mp4-stream-data'),
    ])),
    uploadPrintFile: vi.fn().mockImplementation(async (options: UploadPrintFileOptions) => {
      const stream = options.openStream()
      const chunks: Buffer[] = []
      for await (const chunk of stream) {
        chunks.push(Buffer.isBuffer(chunk)
          ? chunk
          : Buffer.from(chunk))
      }
      const buf = Buffer.concat(chunks)
      return {
        name: options.filename,
        path: options.storage === 'internal'
          ? `/userdata/model/history/${options.filename}`
          : `/${options.filename}`,
        size: buf.length,
        modifiedAt: '2026-04-05T12:00:00.000Z',
        storage: options.storage ?? 'usb',
      }
    }),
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

  it('proxies camera fMP4 stream with AbortSignal and returns 502 on upstream failure', async () => {
    const bridge = createFakeBridge()
    const ftps = createFakeFtps()
    const fetchImpl = vi.fn()
      .mockResolvedValueOnce(new Response('mp4-bytes', {
        status: 200,
        headers: { 'content-type': 'video/mp4' },
      }))
      .mockResolvedValueOnce(new Response(null, { status: 503 }))
      .mockRejectedValueOnce(new Error('ECONNREFUSED'))

    const app = await buildServer({
      bridge,
      ftps,
      go2rtcUrl: 'http://127.0.0.1:1984',
      fetchImpl: fetchImpl as unknown as typeof fetch,
    })

    const okRes = await app.inject({ method: 'GET', url: '/api/camera/stream.mp4' })
    expect(okRes.statusCode).toBe(200)
    expect(okRes.headers['content-type']).toContain('video/mp4')
    expect(okRes.headers['cache-control']).toBe('no-store, no-transform')
    expect(okRes.body).toBe('mp4-bytes')

    const [firstUrl, firstInit] = fetchImpl.mock.calls[0] as [URL, RequestInit]
    expect(firstUrl.toString()).toBe('http://127.0.0.1:1984/api/stream.mp4?src=bambu')
    expect(firstInit.signal).toBeInstanceOf(AbortSignal)
    expect(firstInit.signal?.aborted).toBe(false)

    const badStatusRes = await app.inject({ method: 'GET', url: '/api/camera/stream.mp4' })
    expect(badStatusRes.statusCode).toBe(502)
    expect(badStatusRes.json()).toEqual({ error: 'Camera stream unavailable' })

    const networkErrRes = await app.inject({ method: 'GET', url: '/api/camera/stream.mp4' })
    expect(networkErrRes.statusCode).toBe(502)
    expect(networkErrRes.json()).toEqual({ error: 'Camera stream unavailable' })

    await app.close()
  })

  it('returns 504 and aborts upstream fetch when camera stream times out', async () => {
    const bridge = createFakeBridge()
    const ftps = createFakeFtps()
    let capturedSignal: AbortSignal | undefined

    const fetchImpl = vi.fn((_input: URL | RequestInfo, init?: RequestInit) => {
      capturedSignal = init?.signal ?? undefined
      return new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () => {
          reject(init.signal?.reason ?? new Error('Aborted'))
        }, { once: true })
      })
    })

    const app = await buildServer({
      bridge,
      ftps,
      go2rtcUrl: 'http://127.0.0.1:1984',
      cameraTimeoutMs: 30,
      fetchImpl: fetchImpl as unknown as typeof fetch,
    })

    const res = await app.inject({ method: 'GET', url: '/api/camera/stream.mp4' })
    expect(res.statusCode).toBe(504)
    expect(res.json()).toEqual({ error: 'Camera stream timed out' })
    expect(capturedSignal?.aborted).toBe(true)

    await app.close()
  })

  it('aborts upstream camera stream fetch when client disconnects before or during streaming', async () => {
    const bridge = createFakeBridge()
    const ftps = createFakeFtps()

    // Case 1: client disconnects while upstream fetch is pending
    let pendingFetchStarted!: () => void
    const pendingFetchReady = new Promise<void>((resolve) => {
      pendingFetchStarted = resolve
    })
    let pendingSignalAborted!: () => void
    const pendingAbortedPromise = new Promise<void>((resolve) => {
      pendingSignalAborted = resolve
    })

    // Case 2: client disconnects after stream starts delivering chunks
    let streamSignalAborted!: () => void
    const streamAbortedPromise = new Promise<void>((resolve) => {
      streamSignalAborted = resolve
    })
    let streamCancelled!: () => void
    const streamCancelledPromise = new Promise<void>((resolve) => {
      streamCancelled = resolve
    })

    let callIndex = 0
    const fetchImpl = vi.fn((_input: URL | RequestInfo, init?: RequestInit) => {
      callIndex += 1
      if (callIndex === 1) {
        pendingFetchStarted()
        return new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener('abort', () => {
            pendingSignalAborted()
            reject(init.signal?.reason ?? new Error('Aborted'))
          }, { once: true })
        })
      }

      init?.signal?.addEventListener('abort', () => {
        streamSignalAborted()
      }, { once: true })

      const body = new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(new Uint8Array([0x00, 0x00, 0x00, 0x18]))
        },
        cancel() {
          streamCancelled()
        },
      })

      return Promise.resolve(new Response(body, {
        status: 200,
        headers: { 'content-type': 'video/mp4' },
      }))
    })

    const app = await buildServer({
      bridge,
      ftps,
      go2rtcUrl: 'http://127.0.0.1:1984',
      cameraTimeoutMs: 5_000,
      fetchImpl: fetchImpl as unknown as typeof fetch,
    })

    const address = await app.listen({ port: 0, host: '127.0.0.1' })

    // Disconnect while fetch is still pending
    const req1 = http.get(`${address}/api/camera/stream.mp4`)
    req1.on('error', () => {})
    await pendingFetchReady
    req1.destroy()
    await pendingAbortedPromise

    // Disconnect mid-stream after receiving initial bytes
    await new Promise<void>((resolve) => {
      const req2 = http.get(`${address}/api/camera/stream.mp4`, (res) => {
        res.once('data', () => {
          req2.destroy()
          resolve()
        })
      })
      req2.on('error', () => {})
    })

    await Promise.all([streamAbortedPromise, streamCancelledPromise])

    await app.close()
  })

  it('proxies camera snapshot JPEG and handles upstream errors and timeouts', async () => {
    const bridge = createFakeBridge()
    const ftps = createFakeFtps()
    const jpegBytes = new Uint8Array([0xFF, 0xD8, 0xFF, 0xE0, 0x00, 0x10])

    let timeoutSignal: AbortSignal | undefined
    const fetchImpl = vi.fn()
      .mockResolvedValueOnce(new Response(jpegBytes, {
        status: 200,
        headers: { 'content-type': 'image/jpeg' },
      }))
      .mockResolvedValueOnce(new Response(null, { status: 503 }))
      .mockRejectedValueOnce(new Error('ECONNREFUSED'))
      .mockImplementationOnce((_input: URL | RequestInfo, init?: RequestInit) => {
        timeoutSignal = init?.signal ?? undefined
        return new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener('abort', () => {
            reject(init.signal?.reason ?? new Error('Aborted'))
          }, { once: true })
        })
      })

    const app = await buildServer({
      bridge,
      ftps,
      go2rtcUrl: 'http://127.0.0.1:1984',
      cameraTimeoutMs: 30,
      fetchImpl: fetchImpl as unknown as typeof fetch,
    })

    const okRes = await app.inject({ method: 'GET', url: '/api/camera/snapshot.jpg' })
    expect(okRes.statusCode).toBe(200)
    expect(okRes.headers['content-type']).toBe('image/jpeg')
    expect(okRes.headers['cache-control']).toBe('no-store')
    expect(okRes.rawPayload).toEqual(Buffer.from(jpegBytes))

    const [snapUrl, snapInit] = fetchImpl.mock.calls[0] as [URL, RequestInit]
    expect(snapUrl.toString()).toBe('http://127.0.0.1:1984/api/frame.jpeg?src=bambu')
    expect(snapInit.signal).toBeInstanceOf(AbortSignal)

    const badStatusRes = await app.inject({ method: 'GET', url: '/api/camera/snapshot.jpg' })
    expect(badStatusRes.statusCode).toBe(502)
    expect(badStatusRes.json()).toEqual({ error: 'Camera snapshot unavailable' })

    const networkErrRes = await app.inject({ method: 'GET', url: '/api/camera/snapshot.jpg' })
    expect(networkErrRes.statusCode).toBe(502)
    expect(networkErrRes.json()).toEqual({ error: 'Camera snapshot unavailable' })

    const timeoutRes = await app.inject({ method: 'GET', url: '/api/camera/snapshot.jpg' })
    expect(timeoutRes.statusCode).toBe(504)
    expect(timeoutRes.json()).toEqual({ error: 'Camera snapshot timed out' })
    expect(timeoutSignal?.aborted).toBe(true)

    await app.close()
  })

  it('aborts upstream camera snapshot fetch when client disconnects', async () => {
    const bridge = createFakeBridge()
    const ftps = createFakeFtps()

    let disconnectFetchStarted!: () => void
    const disconnectFetchReady = new Promise<void>((resolve) => {
      disconnectFetchStarted = resolve
    })
    let disconnectSignalAborted!: () => void
    const disconnectAbortedPromise = new Promise<void>((resolve) => {
      disconnectSignalAborted = resolve
    })

    const fetchImpl = vi.fn((_input: URL | RequestInfo, init?: RequestInit) => {
      disconnectFetchStarted()
      return new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () => {
          disconnectSignalAborted()
          reject(init.signal?.reason ?? new Error('Aborted'))
        }, { once: true })
      })
    })

    const app = await buildServer({
      bridge,
      ftps,
      go2rtcUrl: 'http://127.0.0.1:1984',
      cameraTimeoutMs: 5_000,
      fetchImpl: fetchImpl as unknown as typeof fetch,
    })

    const address = await app.listen({ port: 0, host: '127.0.0.1' })
    const req = http.get(`${address}/api/camera/snapshot.jpg`)
    req.on('error', () => {})
    await disconnectFetchReady
    req.destroy()
    await disconnectAbortedPromise

    await app.close()
  })

  it('serves camera stream and snapshot over real HTTP with an async delayed upstream', async () => {
    const bridge = createFakeBridge()
    const ftps = createFakeFtps()
    const mp4Payload = Buffer.from('0000001866747970', 'hex')
    const jpegPayload = Buffer.from('ffd8ffe00010ffd9', 'hex')
    const signals: Array<AbortSignal | null | undefined> = []

    const fetchImpl = vi.fn(async (input: URL | RequestInfo, init?: RequestInit) => {
      signals.push(init?.signal)
      await new Promise(resolve => setTimeout(resolve, 25))
      const url = String(input)
      if (url.includes('/api/stream.mp4')) {
        return new Response(mp4Payload, {
          status: 200,
          headers: { 'content-type': 'video/mp4' },
        })
      }
      return new Response(jpegPayload, {
        status: 200,
        headers: { 'content-type': 'image/jpeg' },
      })
    })

    const app = await buildServer({
      bridge,
      ftps,
      go2rtcUrl: 'http://127.0.0.1:1984',
      cameraTimeoutMs: 5_000,
      fetchImpl: fetchImpl as unknown as typeof fetch,
    })

    const address = await app.listen({ port: 0, host: '127.0.0.1' })

    const httpGet = (url: string): Promise<{ statusCode: number | undefined, headers: http.IncomingHttpHeaders, body: Buffer }> =>
      new Promise((resolve, reject) => {
        const req = http.get(url, (res) => {
          const chunks: Buffer[] = []
          res.on('data', (chunk: Buffer) => {
            chunks.push(chunk)
          })
          res.on('end', () => {
            resolve({
              statusCode: res.statusCode,
              headers: res.headers,
              body: Buffer.concat(chunks),
            })
          })
          res.on('error', reject)
        })
        req.on('error', reject)
      })

    const streamRes = await httpGet(`${address}/api/camera/stream.mp4`)
    expect(streamRes.statusCode).toBe(200)
    expect(streamRes.headers['content-type']).toBe('video/mp4')
    expect(streamRes.headers['cache-control']).toBe('no-store, no-transform')
    expect(streamRes.body).toEqual(mp4Payload)

    const snapshotRes = await httpGet(`${address}/api/camera/snapshot.jpg`)
    expect(snapshotRes.statusCode).toBe(200)
    expect(snapshotRes.headers['content-type']).toBe('image/jpeg')
    expect(snapshotRes.headers['cache-control']).toBe('no-store')
    expect(snapshotRes.body).toEqual(jpegPayload)

    expect(signals).toHaveLength(2)
    expect(signals[0]?.aborted).toBe(false)
    expect(signals[1]?.aborted).toBe(false)

    await app.close()
  })

  it('aborts active camera streams during graceful server shutdown without hanging', async () => {
    const bridge = createFakeBridge()
    const ftps = createFakeFtps()

    let streamAborted!: () => void
    const streamAbortedPromise = new Promise<void>((resolve) => {
      streamAborted = resolve
    })
    let streamCancelled!: () => void
    const streamCancelledPromise = new Promise<void>((resolve) => {
      streamCancelled = resolve
    })

    const fetchImpl = vi.fn((_input: URL | RequestInfo, init?: RequestInit) => {
      init?.signal?.addEventListener('abort', () => {
        streamAborted()
      }, { once: true })

      const body = new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(new Uint8Array([0x00, 0x00, 0x00, 0x18]))
        },
        cancel() {
          streamCancelled()
        },
      })

      return Promise.resolve(new Response(body, {
        status: 200,
        headers: { 'content-type': 'video/mp4' },
      }))
    })

    const app = await buildServer({
      bridge,
      ftps,
      go2rtcUrl: 'http://127.0.0.1:1984',
      cameraTimeoutMs: 5_000,
      fetchImpl: fetchImpl as unknown as typeof fetch,
    })

    const address = await app.listen({ port: 0, host: '127.0.0.1' })

    const activeReq = await new Promise<http.ClientRequest>((resolve, reject) => {
      const req = http.get(`${address}/api/camera/stream.mp4`, (res) => {
        res.on('error', () => {})
        res.once('data', () => {
          resolve(req)
        })
      })
      req.on('error', (err) => {
        if (!req.destroyed)
          reject(err)
      })
    })
    activeReq.removeAllListeners('error')
    activeReq.on('error', () => {})

    await app.close()
    await Promise.all([streamAbortedPromise, streamCancelledPromise])
    activeReq.destroy()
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
        url: '/api/printer/temperature',
        payload: { target: 'nozzle', celsius: 220 },
      },

      {
        url: '/api/printer/fan',
        payload: { fan: 'part', percent: 50 },
      },

      {
        url: '/api/printer/jog',
        payload: { axis: 'X', distance: 10 },
      },

      { url: '/api/printer/home' },

      {
        url: '/api/printer/print',
        payload: { filePath: '/benchy.3mf' },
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
    expect(bridge.setTemperature).not.toHaveBeenCalled()
    expect(bridge.setFanSpeed).not.toHaveBeenCalled()
    expect(bridge.jog).not.toHaveBeenCalled()
    expect(bridge.home).not.toHaveBeenCalled()
    expect(bridge.startPrint).not.toHaveBeenCalled()
    expect(bridge.sendGcode).not.toHaveBeenCalled()

    await app.close()
  })

  it('returns 503 for all mutating printer endpoints when disconnected while keeping read routes available', async () => {
    const bridge = createFakeBridge(false)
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
      printerConnected: false,
      readOnly: false,
      mock: false,
    })

    const stateRes = await app.inject({ method: 'GET', url: '/api/printer/state' })
    expect(stateRes.statusCode).toBe(200)
    expect(stateRes.json().connected).toBe(false)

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
        url: '/api/printer/temperature',
        payload: { target: 'bed', celsius: 60 },
      },
      {
        url: '/api/printer/fan',
        payload: { fan: 'aux', percent: 75 },
      },
      {
        url: '/api/printer/jog',
        payload: { axis: 'Z', distance: -10 },
      },
      { url: '/api/printer/home' },
      {
        url: '/api/printer/print',
        payload: { filePath: '/benchy.3mf' },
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
      expect(res.statusCode).toBe(503)
      expect(res.json()).toEqual({ error: 'Printer is not connected' })
    }

    expect(bridge.pause).not.toHaveBeenCalled()
    expect(bridge.resume).not.toHaveBeenCalled()
    expect(bridge.stop).not.toHaveBeenCalled()
    expect(bridge.setChamberLight).not.toHaveBeenCalled()
    expect(bridge.setSpeedLevel).not.toHaveBeenCalled()
    expect(bridge.setTemperature).not.toHaveBeenCalled()
    expect(bridge.setFanSpeed).not.toHaveBeenCalled()
    expect(bridge.jog).not.toHaveBeenCalled()
    expect(bridge.home).not.toHaveBeenCalled()
    expect(bridge.startPrint).not.toHaveBeenCalled()
    expect(bridge.sendGcode).not.toHaveBeenCalled()

    await app.close()
  })

  it('prioritizes 403 read-only guard over 503 when printer is disconnected', async () => {
    const bridge = createFakeBridge(false)
    const ftps = createFakeFtps()
    const app = await buildServer({
      bridge,
      ftps,
      go2rtcUrl: 'http://127.0.0.1:1984',
      readOnly: true,
    })

    const mutations = [
      { url: '/api/printer/pause' },
      { url: '/api/printer/resume' },
      { url: '/api/printer/stop' },
      {
        url: '/api/printer/light',
        payload: { mode: 'off' },
      },
      {
        url: '/api/printer/speed',
        payload: { level: 2 },
      },
      {
        url: '/api/printer/temperature',
        payload: { target: 'nozzle', celsius: 200 },
      },
      {
        url: '/api/printer/fan',
        payload: { fan: 'chamber', percent: 40 },
      },
      {
        url: '/api/printer/jog',
        payload: { axis: 'Y', distance: 1 },
      },
      { url: '/api/printer/home' },
      {
        url: '/api/printer/print',
        payload: { filePath: '/benchy.3mf' },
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
    expect(bridge.setTemperature).not.toHaveBeenCalled()
    expect(bridge.setFanSpeed).not.toHaveBeenCalled()
    expect(bridge.jog).not.toHaveBeenCalled()
    expect(bridge.home).not.toHaveBeenCalled()
    expect(bridge.startPrint).not.toHaveBeenCalled()
    expect(bridge.sendGcode).not.toHaveBeenCalled()

    await app.close()
  })

  it('returns clean 503 without leaking error details if a bridge command throws during a disconnect race', async () => {
    const bridge = createFakeBridge(true)
    const disconnectError = new Error('MQTT client is not connected: internal details')
    vi.mocked(bridge.pause).mockImplementation(() => {
      throw disconnectError
    })
    vi.mocked(bridge.setChamberLight).mockImplementation(() => {
      throw disconnectError
    })
    vi.mocked(bridge.setSpeedLevel).mockImplementation(() => {
      throw disconnectError
    })
    vi.mocked(bridge.sendGcode).mockImplementation(() => {
      throw disconnectError
    })

    const ftps = createFakeFtps()
    const app = await buildServer({
      bridge,
      ftps,
      go2rtcUrl: 'http://127.0.0.1:1984',
    })
    const warnSpy = vi.spyOn(app.log, 'warn')

    const responses = await Promise.all([
      app.inject({ method: 'POST', url: '/api/printer/pause' }),

      app.inject({
        method: 'POST',
        url: '/api/printer/light',
        payload: { mode: 'on' },
      }),

      app.inject({
        method: 'POST',
        url: '/api/printer/speed',
        payload: { level: 4 },
      }),

      app.inject({
        method: 'POST',
        url: '/api/printer/gcode',
        payload: { gcode: 'G28' },
      }),
    ])

    for (const res of responses) {
      expect(res.statusCode).toBe(503)
      expect(res.json()).toEqual({ error: 'Printer is not connected' })
      expect(res.body).not.toContain('internal details')
    }
    expect(warnSpy).toHaveBeenCalledTimes(4)
    expect(warnSpy).toHaveBeenCalledWith({ err: disconnectError }, 'Printer command failed')

    await app.close()
  })

  it('validates bounds on temperature, fan, jog, and home endpoints and forwards valid commands', async () => {
    const bridge = createFakeBridge(true, 'IDLE')
    const ftps = createFakeFtps()
    const app = await buildServer({
      bridge,
      ftps,
      go2rtcUrl: 'http://127.0.0.1:1984',
    })

    // Valid temperature commands
    const nozzleOk = await app.inject({
      method: 'POST',
      url: '/api/printer/temperature',
      payload: { target: 'nozzle', celsius: 220 },
    })
    expect(nozzleOk.statusCode).toBe(200)
    expect(nozzleOk.json()).toEqual({ ok: true })
    expect(bridge.setTemperature).toHaveBeenCalledWith('nozzle', 220)

    const nozzleZero = await app.inject({
      method: 'POST',
      url: '/api/printer/temperature',
      payload: { target: 'nozzle', celsius: 0 },
    })
    expect(nozzleZero.statusCode).toBe(200)
    expect(bridge.setTemperature).toHaveBeenCalledWith('nozzle', 0)

    const bedOk = await app.inject({
      method: 'POST',
      url: '/api/printer/temperature',
      payload: { target: 'bed', celsius: 110 },
    })
    expect(bedOk.statusCode).toBe(200)
    expect(bridge.setTemperature).toHaveBeenCalledWith('bed', 110)

    // Invalid / out-of-range temperature payloads
    const badTemps = [
      { target: 'nozzle', celsius: 350 },
      { target: 'nozzle', celsius: -1 },
      { target: 'nozzle', celsius: 220.5 },
      { target: 'bed', celsius: 120 },
      { target: 'bed', celsius: -5 },
      { target: 'chamber', celsius: 40 },
      { target: 'nozzle', celsius: '220' },
      {},
    ]
    for (const payload of badTemps) {
      const res = await app.inject({
        method: 'POST',
        url: '/api/printer/temperature',
        payload,
      })
      expect(res.statusCode).toBe(400)
      expect(res.json()).toEqual({ error: 'Invalid temperature payload' })
    }

    // Valid fan commands
    for (const [fan, percent] of [
      ['part', 0],
      ['aux', 50],
      ['chamber', 100],
    ] as const) {
      const res = await app.inject({
        method: 'POST',
        url: '/api/printer/fan',
        payload: { fan, percent },
      })
      expect(res.statusCode).toBe(200)
      expect(bridge.setFanSpeed).toHaveBeenCalledWith(fan, percent)
    }

    // Invalid / out-of-range fan payloads
    const badFans = [
      { fan: 'part', percent: 101 },
      { fan: 'part', percent: -1 },
      { fan: 'aux', percent: 55.5 },
      { fan: 'extruder', percent: 50 },
      { fan: 'chamber' },
    ]
    for (const payload of badFans) {
      const res = await app.inject({
        method: 'POST',
        url: '/api/printer/fan',
        payload,
      })
      expect(res.statusCode).toBe(400)
      expect(res.json()).toEqual({ error: 'Invalid fan payload' })
    }

    // Valid jog commands (default and custom feedrate, decimal steps, negative steps)
    const jogDefault = await app.inject({
      method: 'POST',
      url: '/api/printer/jog',
      payload: { axis: 'X', distance: 0.1 },
    })
    expect(jogDefault.statusCode).toBe(200)
    expect(bridge.jog).toHaveBeenCalledWith('X', 0.1, undefined)

    const jogCustom = await app.inject({
      method: 'POST',
      url: '/api/printer/jog',
      payload: { axis: 'Z', distance: -50, feedrate: 600 },
    })
    expect(jogCustom.statusCode).toBe(200)
    expect(bridge.jog).toHaveBeenCalledWith('Z', -50, 600)

    const jogZMaxFeedrate = await app.inject({
      method: 'POST',
      url: '/api/printer/jog',
      payload: { axis: 'Z', distance: 10, feedrate: 1200 },
    })
    expect(jogZMaxFeedrate.statusCode).toBe(200)
    expect(bridge.jog).toHaveBeenCalledWith('Z', 10, 1200)

    const jogXYMaxFeedrate = await app.inject({
      method: 'POST',
      url: '/api/printer/jog',
      payload: { axis: 'Y', distance: -0.1, feedrate: 6000 },
    })
    expect(jogXYMaxFeedrate.statusCode).toBe(200)
    expect(bridge.jog).toHaveBeenCalledWith('Y', -0.1, 6000)

    // Invalid / out-of-range jog payloads
    const badJogs = [
      { axis: 'X', distance: 0 },
      { axis: 'X', distance: 0.0001 },
      { axis: 'Y', distance: -0.05 },
      { axis: 'X', distance: 100 },
      { axis: 'Y', distance: -51 },
      { axis: 'E', distance: 10 },
      { axis: 'Z', distance: 10, feedrate: 1201 },
      { axis: 'Z', distance: 10, feedrate: 3000 },
      { axis: 'Z', distance: 10, feedrate: 9999 },
      { axis: 'X', distance: 10, feedrate: 6001 },
      { axis: 'Z', distance: 10, feedrate: 30 },
      { axis: 'Z', distance: 10, feedrate: 600.5 },
      { axis: 'X', distance: '10' },
    ]
    for (const payload of badJogs) {
      const res = await app.inject({
        method: 'POST',
        url: '/api/printer/jog',
        payload,
      })
      expect(res.statusCode).toBe(400)
      expect(res.json()).toEqual({ error: 'Invalid jog payload' })
    }

    // Valid home command
    const homeOk = await app.inject({ method: 'POST', url: '/api/printer/home' })
    expect(homeOk.statusCode).toBe(200)
    expect(homeOk.json()).toEqual({ ok: true })
    expect(bridge.home).toHaveBeenCalledOnce()

    await app.close()
  })

  it('rejects jog and home with 409 when printer is active or state is unknown, and allows FINISH/FAILED states', async () => {
    const lockedStates: GcodeState[] = [
      'RUNNING',
      'PREPARE',
      'PAUSE',
      'UNKNOWN',
    ]
    for (const state of lockedStates) {
      const bridge = createFakeBridge(true, state)
      const ftps = createFakeFtps()
      const app = await buildServer({
        bridge,
        ftps,
        go2rtcUrl: 'http://127.0.0.1:1984',
      })

      const jogRes = await app.inject({
        method: 'POST',
        url: '/api/printer/jog',
        payload: { axis: 'X', distance: 10 },
      })
      expect(jogRes.statusCode).toBe(409)
      expect(jogRes.json()).toEqual({
        error: 'Cannot move axes while printer is active or state is unknown',
      })

      const homeRes = await app.inject({
        method: 'POST',
        url: '/api/printer/home',
      })
      expect(homeRes.statusCode).toBe(409)
      expect(homeRes.json()).toEqual({
        error: 'Cannot move axes while printer is active or state is unknown',
      })

      expect(bridge.jog).not.toHaveBeenCalled()
      expect(bridge.home).not.toHaveBeenCalled()

      await app.close()
    }

    const allowedStates: GcodeState[] = ['IDLE', 'FINISH', 'FAILED']
    for (const state of allowedStates) {
      const bridge = createFakeBridge(true, state)
      const ftps = createFakeFtps()
      const app = await buildServer({
        bridge,
        ftps,
        go2rtcUrl: 'http://127.0.0.1:1984',
      })

      const jogRes = await app.inject({
        method: 'POST',
        url: '/api/printer/jog',
        payload: { axis: 'Y', distance: -1 },
      })
      expect(jogRes.statusCode).toBe(200)
      expect(bridge.jog).toHaveBeenCalledWith('Y', -1, undefined)

      const homeRes = await app.inject({ method: 'POST', url: '/api/printer/home' })
      expect(homeRes.statusCode).toBe(200)
      expect(bridge.home).toHaveBeenCalledOnce()

      await app.close()
    }
  })

  it('exposes POST /api/mock/hms strictly in mock mode with MockBambuBridge and returns 404 in live mode', async () => {
    // Active in mock mode with MockBambuBridge
    const mockBridge = new MockBambuBridge()
    const mockApp = await buildServer({
      bridge: mockBridge,
      ftps: createFakeFtps(),
      go2rtcUrl: 'http://127.0.0.1:1984',
      mock: true,
    })

    const toggleOn = await mockApp.inject({ method: 'POST', url: '/api/mock/hms' })
    expect(toggleOn.statusCode).toBe(200)
    const onPayload = toggleOn.json() as { ok: boolean, active: boolean, hms: Array<{ id: string, wikiUrl: string }> }
    expect(onPayload.ok).toBe(true)
    expect(onPayload.active).toBe(true)
    expect(onPayload.hms.length).toBeGreaterThanOrEqual(1)
    expect(onPayload.hms[0]?.wikiUrl).toMatch(/^https:\/\/wiki\.bambulab\.com\/en\/x1\/troubleshooting\/hmscode\//)

    const stateAfterOn = await mockApp.inject({ method: 'GET', url: '/api/printer/state' })
    expect(stateAfterOn.json().hms).toEqual(onPayload.hms)

    const toggleOff = await mockApp.inject({ method: 'POST', url: '/api/mock/hms' })
    expect(toggleOff.statusCode).toBe(200)
    expect(toggleOff.json()).toEqual({ ok: true, active: false, hms: [] })
    await mockApp.close()

    // Returns 404 when mock: false (even with MockBambuBridge or fake bridge)
    const liveApp = await buildServer({
      bridge: createFakeBridge(),
      ftps: createFakeFtps(),
      go2rtcUrl: 'http://127.0.0.1:1984',
      mock: false,
    })
    const liveRes = await liveApp.inject({ method: 'POST', url: '/api/mock/hms' })
    expect(liveRes.statusCode).toBe(404)
    await liveApp.close()

    const liveWithMockBridgeApp = await buildServer({
      bridge: new MockBambuBridge(),
      ftps: createFakeFtps(),
      go2rtcUrl: 'http://127.0.0.1:1984',
      mock: false,
    })
    const liveWithMockBridgeRes = await liveWithMockBridgeApp.inject({ method: 'POST', url: '/api/mock/hms' })
    expect(liveWithMockBridgeRes.statusCode).toBe(404)
    await liveWithMockBridgeApp.close()

    // Returns 404 when mock: true but bridge is not a MockBambuBridge
    const nonMockBridgeApp = await buildServer({
      bridge: createFakeBridge(),
      ftps: createFakeFtps(),
      go2rtcUrl: 'http://127.0.0.1:1984',
      mock: true,
    })
    const nonMockBridgeRes = await nonMockBridgeApp.inject({ method: 'POST', url: '/api/mock/hms' })
    expect(nonMockBridgeRes.statusCode).toBe(404)
    await nonMockBridgeApp.close()
  })

  it('validates POST /api/printer/print payloads, enforces active-job 409 lock, and forwards valid commands', async () => {
    const lockedStates: GcodeState[] = [
      'RUNNING',
      'PREPARE',
      'PAUSE',
      'UNKNOWN',
    ]
    for (const state of lockedStates) {
      const bridge = createFakeBridge(true, state)
      const app = await buildServer({
        bridge,
        ftps: createFakeFtps(),
        go2rtcUrl: 'http://127.0.0.1:1984',
      })

      const res = await app.inject({
        method: 'POST',
        url: '/api/printer/print',
        payload: { filePath: '/cache/benchy.3mf' },
      })
      expect(res.statusCode).toBe(409)
      expect(res.json()).toEqual({
        error: 'Cannot start a print while another job is active or state is unknown',
      })
      expect(bridge.startPrint).not.toHaveBeenCalled()
      await app.close()
    }

    const bridge = createFakeBridge(true, 'IDLE')
    const app = await buildServer({
      bridge,
      ftps: createFakeFtps(),
      go2rtcUrl: 'http://127.0.0.1:1984',
    })

    // Valid .3mf with defaults
    const okThreeMf = await app.inject({
      method: 'POST',
      url: '/api/printer/print',
      payload: { filePath: '/cache/Gridfinity.3mf' },
    })
    expect(okThreeMf.statusCode).toBe(200)
    expect(okThreeMf.json()).toEqual({ ok: true })
    expect(bridge.startPrint).toHaveBeenCalledWith({
      filePath: '/cache/Gridfinity.3mf',
      plateNumber: 1,
      bedLeveling: true,
      flowCalibration: false,
      timelapse: false,
      useAms: true,
    })

    // Valid .gcode with custom options
    const okGcode = await app.inject({
      method: 'POST',
      url: '/api/printer/print',
      payload: {
        filePath: 'model/Cable_Clip.gcode',
        storage: 'internal',
        plateNumber: 2,
        bedLeveling: false,
        flowCalibration: true,
        timelapse: true,
        useAms: false,
        amsMapping: [-1, 0],
      },
    })
    expect(okGcode.statusCode).toBe(200)
    expect(bridge.startPrint).toHaveBeenLastCalledWith({
      filePath: 'model/Cable_Clip.gcode',
      storage: 'internal',
      plateNumber: 2,
      bedLeveling: false,
      flowCalibration: true,
      timelapse: true,
      useAms: false,
      amsMapping: [-1, 0],
    })

    // Invalid payloads rejected with 400
    const badPayloads = [
      {},
      { filePath: '' },
      { filePath: '/cache/benchy.3mf', storage: 'sdcard' },
      { filePath: '../secret.3mf' },
      { filePath: '/cache/../../etc/passwd.3mf' },
      { filePath: 'cache\\benchy.3mf' },
      { filePath: '/cache/benchy.3mf?x=1' },
      { filePath: '/cache/benchy.3mf#frag' },
      { filePath: '/cache/benchy.3mf\nG28' },
      { filePath: '/cache/user@host/benchy.3mf' },
      { filePath: '/cache/   /benchy.3mf' },
      { filePath: '/cache/notes.txt' },
      { filePath: '/cache/benchy.3mf', plateNumber: 0 },
      { filePath: '/cache/benchy.3mf', plateNumber: 33 },
      { filePath: '/cache/benchy.3mf', plateNumber: 1.5 },
      { filePath: '/cache/benchy.3mf', plateNumber: 'NaN' },
      { filePath: '/cache/benchy.3mf', plateNumber: null },
      {
        filePath: '/cache/benchy.3mf',
        amsMapping: [-2],
      },
      {
        filePath: '/cache/benchy.3mf',
        amsMapping: [16],
      },
      {
        filePath: '/cache/benchy.3mf',
        amsMapping: Array.from({ length: 17 }).fill(0),
      },
    ]
    for (const payload of badPayloads) {
      const res = await app.inject({
        method: 'POST',
        url: '/api/printer/print',
        payload,
      })
      expect(res.statusCode).toBe(400)
      expect(res.json()).toEqual({ error: 'Invalid print start payload' })
    }

    await app.close()
  })

  it('streams timelapses safely, rejects traversal with 400, maps 404/502, and sanitizes /api/files errors', async () => {
    const mp4Bytes = Buffer.from('000000186674797069736f6d', 'hex')
    const ftps = createFakeFtps()
    vi.mocked(ftps.streamTimelapse)
      .mockResolvedValueOnce(Readable.from([mp4Bytes]))
      .mockResolvedValueOnce(Readable.from([mp4Bytes]))
      .mockRejectedValueOnce(new FtpsNotFoundError('missing.mp4'))
      .mockRejectedValueOnce(new Error('FTPS internal ip 10.0.0.5 timeout'))

    vi.mocked(ftps.listPrintFiles).mockRejectedValueOnce(new Error('FTPS internal password leak'))

    const app = await buildServer({
      bridge: createFakeBridge(true, 'IDLE'),
      ftps,
      go2rtcUrl: 'http://127.0.0.1:1984',
    })

    // Sanitized 502 on GET /api/files
    const filesErr = await app.inject({ method: 'GET', url: '/api/files' })
    expect(filesErr.statusCode).toBe(502)
    expect(filesErr.json()).toEqual({ error: 'Failed to read files from printer storage' })
    expect(filesErr.body).not.toContain('password')

    // Valid inline timelapse stream
    const inlineRes = await app.inject({
      method: 'GET',
      url: '/api/timelapses/timelapse_2026-04-01.mp4',
    })
    expect(inlineRes.statusCode).toBe(200)
    expect(inlineRes.headers['content-type']).toBe('video/mp4')
    expect(inlineRes.headers['content-disposition']).toBe('inline; filename="timelapse_2026-04-01.mp4"')
    expect(inlineRes.headers['cache-control']).toBe('private, max-age=300')
    expect(inlineRes.rawPayload).toEqual(mp4Bytes)
    expect(ftps.streamTimelapse).toHaveBeenCalledWith(
      'timelapse_2026-04-01.mp4',
      expect.objectContaining({
        signal: expect.any(AbortSignal),
      }),
    )

    // Valid download attachment header with explicit internal storage query
    const downloadRes = await app.inject({
      method: 'GET',
      url: '/api/timelapses/timelapse_2026-04-01.mp4?download=1&storage=internal',
    })
    expect(downloadRes.statusCode).toBe(200)
    expect(downloadRes.headers['content-disposition']).toBe('attachment; filename="timelapse_2026-04-01.mp4"')
    expect(ftps.streamTimelapse).toHaveBeenLastCalledWith(
      'timelapse_2026-04-01.mp4',
      expect.objectContaining({
        signal: expect.any(AbortSignal),
        storage: 'internal',
      }),
    )

    // Invalid storage query parameter rejected with 400
    const badStorageRes = await app.inject({
      method: 'GET',
      url: '/api/timelapses/timelapse_2026-04-01.mp4?storage=sdcard',
    })
    expect(badStorageRes.statusCode).toBe(400)
    expect(badStorageRes.json()).toEqual({ error: 'Invalid timelapse query parameters' })

    // 404 when file does not exist
    const notFoundRes = await app.inject({
      method: 'GET',
      url: '/api/timelapses/missing.mp4',
    })
    expect(notFoundRes.statusCode).toBe(404)
    expect(notFoundRes.json()).toEqual({ error: 'Timelapse not found' })

    // 502 without leaking internal error details
    const ftpsErrRes = await app.inject({
      method: 'GET',
      url: '/api/timelapses/broken.mp4',
    })
    expect(ftpsErrRes.statusCode).toBe(502)
    expect(ftpsErrRes.json()).toEqual({ error: 'Failed to stream timelapse from printer' })
    expect(ftpsErrRes.body).not.toContain('10.0.0.5')

    // Traversal and invalid filename rejections (never call ftps.streamTimelapse)
    const callsBeforeInvalid = vi.mocked(ftps.streamTimelapse).mock.calls.length
    const badUrls = [
      '/api/timelapses/..%2Fsecret.mp4',
      '/api/timelapses/%2e%2e.mp4',
      '/api/timelapses/video%2emp4',
      '/api/timelapses/.hidden.mp4',
      '/api/timelapses/foo..bar.mp4',
      '/api/timelapses/notes.txt',
      '/api/timelapses/clip.MP4',
    ]
    for (const url of badUrls) {
      const res = await app.inject({ method: 'GET', url })
      expect(res.statusCode).toBe(400)
      expect(res.json()).toEqual({ error: 'Invalid timelapse filename' })
    }
    expect(vi.mocked(ftps.streamTimelapse).mock.calls.length).toBe(callsBeforeInvalid)

    await app.close()
  })

  it('destroys timelapse stream and aborts signal when HTTP client disconnects mid-download', async () => {
    let streamDestroyed!: () => void
    const streamDestroyedPromise = new Promise<void>((resolve) => {
      streamDestroyed = resolve
    })
    let signalAborted!: () => void
    const signalAbortedPromise = new Promise<void>((resolve) => {
      signalAborted = resolve
    })

    const ftps = createFakeFtps()
    vi.mocked(ftps.streamTimelapse).mockImplementationOnce(async (_name, options) => {
      options?.signal?.addEventListener('abort', () => {
        signalAborted()
      }, { once: true })
      const stream = new Readable({
        read() {},
        destroy(err, callback) {
          streamDestroyed()
          callback(err)
        },
      })
      stream.push(Buffer.from('0000001866747970', 'hex'))
      return stream
    })

    const app = await buildServer({
      bridge: createFakeBridge(true, 'IDLE'),
      ftps,
      go2rtcUrl: 'http://127.0.0.1:1984',
    })
    const address = await app.listen({ port: 0, host: '127.0.0.1' })

    await new Promise<void>((resolve) => {
      const req = http.get(`${address}/api/timelapses/long_clip.mp4`, (res) => {
        res.once('data', () => {
          req.destroy()
          resolve()
        })
      })
      req.on('error', () => {})
    })

    await Promise.all([streamDestroyedPromise, signalAbortedPromise])
    await app.close()
  })

  it('aborts active and queued timelapse streams during graceful server shutdown without hanging', async () => {
    let activeSignalAborted!: () => void
    const activeSignalAbortedPromise = new Promise<void>((resolve) => {
      activeSignalAborted = resolve
    })
    let activeStreamDestroyed!: () => void
    const activeStreamDestroyedPromise = new Promise<void>((resolve) => {
      activeStreamDestroyed = resolve
    })
    let pendingRequestStarted!: () => void
    const pendingRequestReady = new Promise<void>((resolve) => {
      pendingRequestStarted = resolve
    })
    let pendingSignalAborted!: () => void
    const pendingSignalAbortedPromise = new Promise<void>((resolve) => {
      pendingSignalAborted = resolve
    })

    const ftps = createFakeFtps()
    vi.mocked(ftps.streamTimelapse)
      .mockImplementationOnce(async (_name, options) => {
        options?.signal?.addEventListener('abort', () => {
          activeSignalAborted()
        }, { once: true })
        const stream = new Readable({
          read() {},
          destroy(err, callback) {
            activeStreamDestroyed()
            callback(err)
          },
        })
        stream.push(Buffer.from('0000001866747970', 'hex'))
        return stream
      })
      .mockImplementationOnce((_name, options) => {
        pendingRequestStarted()
        return new Promise<Readable>((_resolve, reject) => {
          options?.signal?.addEventListener('abort', () => {
            pendingSignalAborted()
            reject(options.signal?.reason ?? new Error('Aborted'))
          }, { once: true })
        })
      })

    const app = await buildServer({
      bridge: createFakeBridge(true, 'IDLE'),
      ftps,
      go2rtcUrl: 'http://127.0.0.1:1984',
    })
    const address = await app.listen({ port: 0, host: '127.0.0.1' })

    const activeReq = await new Promise<http.ClientRequest>((resolve, reject) => {
      const req = http.get(`${address}/api/timelapses/active.mp4`, (res) => {
        res.on('error', () => {})
        res.once('data', () => {
          resolve(req)
        })
      })
      req.on('error', (err) => {
        if (!req.destroyed)
          reject(err)
      })
    })
    activeReq.removeAllListeners('error')
    activeReq.on('error', () => {})

    const pendingReq = http.get(`${address}/api/timelapses/queued.mp4`)
    pendingReq.on('error', () => {})
    await pendingRequestReady

    await app.close()
    await Promise.all([
      activeSignalAbortedPromise,
      activeStreamDestroyedPromise,
      pendingSignalAbortedPromise,
    ])
    activeReq.destroy()
    pendingReq.destroy()
  })

  it('serves static assets, falls back to index.html for client routes, and keeps 404 JSON for unknown /api and /ws paths', async () => {
    const tempDir = await mkdtemp(path.join(os.tmpdir(), 'bambu-sprout-static-'))
    const indexHtml = '<!doctype html><html><body><div id="app">Bambu Sprout</div></body></html>'
    const appJs = 'console.log("bambu-sprout-asset")\n'
    let app: Awaited<ReturnType<typeof buildServer>> | undefined

    try {
      await mkdir(path.join(tempDir, 'assets'), { recursive: true })
      await writeFile(path.join(tempDir, 'index.html'), indexHtml, 'utf8')
      await writeFile(path.join(tempDir, 'assets', 'app.js'), appJs, 'utf8')

      app = await buildServer({
        bridge: createFakeBridge(),
        ftps: createFakeFtps(),
        go2rtcUrl: 'http://127.0.0.1:1984',
        publicDir: tempDir,
      })

      const rootRes = await app.inject({ method: 'GET', url: '/' })
      expect(rootRes.statusCode).toBe(200)
      expect(rootRes.headers['content-type']).toContain('text/html')
      expect(rootRes.body).toBe(indexHtml)

      const assetRes = await app.inject({ method: 'GET', url: '/assets/app.js' })
      expect(assetRes.statusCode).toBe(200)
      expect(assetRes.headers['content-type']).toContain('javascript')
      expect(assetRes.body).toBe(appJs)

      for (const clientRoute of ['/api-docs', '/workspace', '/some/client/route']) {
        const spaRes = await app.inject({ method: 'GET', url: clientRoute })
        expect(spaRes.statusCode).toBe(200)
        expect(spaRes.headers['content-type']).toContain('text/html')
        expect(spaRes.body).toBe(indexHtml)
      }

      const headSpaRes = await app.inject({ method: 'HEAD', url: '/some/client/route' })
      expect(headSpaRes.statusCode).toBe(200)
      expect(headSpaRes.headers['content-type']).toContain('text/html')

      const postSpaRes = await app.inject({ method: 'POST', url: '/some/client/route' })
      expect(postSpaRes.statusCode).toBe(404)
      expect(postSpaRes.json()).toEqual({ error: 'Not Found' })

      const reservedPaths = [
        '/api',
        '/api?foo=1',
        '/ws/',
        '/api/unknown',
        '/ws/unknown',
      ]
      for (const reservedPath of reservedPaths) {
        const reservedNotFound = await app.inject({ method: 'GET', url: reservedPath })
        expect(reservedNotFound.statusCode).toBe(404)
        expect(reservedNotFound.json()).toEqual({ error: 'Not Found' })
      }
    }
    finally {
      if (app)
        await app.close()
      await rm(tempDir, { recursive: true, force: true })
    }
  })
})

describe('createPrinterClients', () => {
  it('selects MockBambuBridge and MockStorageClient when BAMBU_MOCK is true', () => {
    const env = parseEnv({ BAMBU_MOCK: 'true' })
    const { bridge, storage, ftps } = createPrinterClients(env)

    expect(bridge).toBeInstanceOf(MockBambuBridge)
    expect(storage).toBeInstanceOf(MockStorageClient)
    expect(ftps).toBeInstanceOf(MockFtpsClient)
    expect(storage).toBe(ftps)
  })

  it('selects real BambuBridge and unified PrinterStorageClient when BAMBU_MOCK is false', () => {
    const env = parseEnv({
      BAMBU_MOCK: 'false',
      BAMBU_IP: '192.168.1.50',
      BAMBU_SERIAL: '01P00A123456789',
      BAMBU_ACCESS_CODE: '12345678',
    })
    const { bridge, storage, ftps } = createPrinterClients(env)

    expect(bridge).toBeInstanceOf(BambuBridge)
    expect(storage).toBeInstanceOf(PrinterStorageClient)
    expect(ftps).toBe(storage)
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

describe('camera websocket proxy', () => {
  it('relays text and binary messages between the browser and go2rtc', async () => {
    const upstream = Fastify()
    await upstream.register(fastifyWebsocket)
    const received: string[] = []
    upstream.get('/api/ws', { websocket: true }, (socket, request) => {
      expect((request.query as { src?: string }).src).toBe('bambu')
      socket.on('message', (data: Buffer) => {
        received.push(data.toString())
        socket.send('{"type":"mse","value":"video/mp4; codecs=\\"avc1.640029\\""}')
        socket.send(Buffer.from([1, 2, 3]), { binary: true })
      })
    })
    const upstreamAddress = await upstream.listen({ port: 0, host: '127.0.0.1' })

    const app = await buildServer({
      bridge: createFakeBridge(),
      ftps: createFakeFtps(),
      go2rtcUrl: upstreamAddress,
    })
    const address = await app.listen({ port: 0, host: '127.0.0.1' })

    const client = new WebSocket(`${address.replace('http', 'ws')}/api/camera/ws`)
    client.binaryType = 'arraybuffer'
    const messages: unknown[] = []
    const done = new Promise<void>((resolve, reject) => {
      client.addEventListener('open', () => client.send('{"type":"mse","value":"avc1.640029"}'))
      client.addEventListener('message', (event) => {
        messages.push(event.data)
        if (messages.length === 2)
          resolve()
      })
      client.addEventListener('error', () => reject(new Error('ws error')))
    })

    try {
      await done
      expect(received).toEqual(['{"type":"mse","value":"avc1.640029"}'])
      expect(messages[0]).toContain('"type":"mse"')
      expect([
        ...new Uint8Array(messages[1] as ArrayBuffer),
      ]).toEqual([1, 2, 3])
    }
    finally {
      client.close()
      await app.close()
      await upstream.close()
    }
  })
})

describe('pOST /api/printer/files', () => {
  it('streams sliced print files to printer storage with MD5 verification and enforces guards', async () => {
    const bridge = createFakeBridge()
    const ftps = createFakeFtps()
    const app = await buildServer({
      bridge,
      ftps,
      go2rtcUrl: 'http://127.0.0.1:1984',
      maxUploadBytes: 64,
    })

    const payload = Buffer.from('PK\x03\x04-sliced-3mf-payload')
    const expectedMd5 = createHash('md5').update(payload).digest('hex')

    const usbRes = await app.inject({
      method: 'POST',
      url: '/api/printer/files?filename=Benchy.gcode.3mf&storage=usb',
      headers: { 'content-type': 'application/octet-stream' },
      payload,
    })
    expect(usbRes.statusCode).toBe(201)
    expect(usbRes.json()).toEqual({
      ok: true,
      file: {
        name: 'Benchy.gcode.3mf',
        path: '/Benchy.gcode.3mf',
        size: payload.length,
        modifiedAt: '2026-04-05T12:00:00.000Z',
        storage: 'usb',
      },
    })
    expect(ftps.uploadPrintFile).toHaveBeenCalledWith(expect.objectContaining({
      filename: 'Benchy.gcode.3mf',
      storage: 'usb',
      size: payload.length,
      md5: expectedMd5,
    }))

    const internalRes = await app.inject({
      method: 'POST',
      url: '/api/printer/files?filename=Part.3mf&storage=internal',
      headers: { 'content-type': 'application/octet-stream' },
      payload,
    })
    expect(internalRes.statusCode).toBe(201)
    expect(internalRes.json().file.storage).toBe('internal')

    // Invalid filename / traversal / empty / oversize / wrong content-type
    const badName = await app.inject({
      method: 'POST',
      url: '/api/printer/files?filename=../evil.3mf&storage=usb',
      headers: { 'content-type': 'application/octet-stream' },
      payload,
    })
    expect(badName.statusCode).toBe(400)

    const badExt = await app.inject({
      method: 'POST',
      url: '/api/printer/files?filename=notes.txt&storage=usb',
      headers: { 'content-type': 'application/octet-stream' },
      payload,
    })
    expect(badExt.statusCode).toBe(400)

    const emptyRes = await app.inject({
      method: 'POST',
      url: '/api/printer/files?filename=empty.3mf&storage=usb',
      headers: { 'content-type': 'application/octet-stream' },
      payload: Buffer.alloc(0),
    })
    expect(emptyRes.statusCode).toBe(400)

    const tooLarge = await app.inject({
      method: 'POST',
      url: '/api/printer/files?filename=large.3mf&storage=usb',
      headers: { 'content-type': 'application/octet-stream' },
      payload: Buffer.alloc(128, 0x41),
    })
    expect(tooLarge.statusCode).toBe(413)

    const wrongType = await app.inject({
      method: 'POST',
      url: '/api/printer/files?filename=wrong.3mf&storage=usb',
      headers: { 'content-type': 'application/json' },
      payload: { hello: 'world' },
    })
    expect(wrongType.statusCode).toBe(415)

    // Backend storage error -> 502
    vi.mocked(ftps.uploadPrintFile!).mockRejectedValueOnce(new Error('Internal storage is unavailable'))
    const unavailableRes = await app.inject({
      method: 'POST',
      url: '/api/printer/files?filename=part.3mf&storage=internal',
      headers: { 'content-type': 'application/octet-stream' },
      payload,
    })
    expect(unavailableRes.statusCode).toBe(502)
    expect(unavailableRes.json()).toEqual({ error: 'Internal storage is unavailable' })

    await app.close()
  })

  it('rejects uploads with 403 in read-only mode, 503 when disconnected, and 501 when unsupported', async () => {
    const readOnlyApp = await buildServer({
      bridge: createFakeBridge(true),
      ftps: createFakeFtps(),
      go2rtcUrl: 'http://127.0.0.1:1984',
      readOnly: true,
    })
    const roRes = await readOnlyApp.inject({
      method: 'POST',
      url: '/api/printer/files?filename=test.3mf&storage=usb',
      headers: { 'content-type': 'application/octet-stream' },
      payload: Buffer.from('abc'),
    })
    expect(roRes.statusCode).toBe(403)
    await readOnlyApp.close()

    const disconnectedApp = await buildServer({
      bridge: createFakeBridge(false),
      ftps: createFakeFtps(),
      go2rtcUrl: 'http://127.0.0.1:1984',
    })
    const offlineRes = await disconnectedApp.inject({
      method: 'POST',
      url: '/api/printer/files?filename=test.3mf&storage=usb',
      headers: { 'content-type': 'application/octet-stream' },
      payload: Buffer.from('abc'),
    })
    expect(offlineRes.statusCode).toBe(503)
    await disconnectedApp.close()

    const noUploadFtps = createFakeFtps()
    delete noUploadFtps.uploadPrintFile
    const unsupportedApp = await buildServer({
      bridge: createFakeBridge(true),
      ftps: noUploadFtps,
      go2rtcUrl: 'http://127.0.0.1:1984',
    })
    const unsupportedRes = await unsupportedApp.inject({
      method: 'POST',
      url: '/api/printer/files?filename=test.3mf&storage=usb',
      headers: { 'content-type': 'application/octet-stream' },
      payload: Buffer.from('abc'),
    })
    expect(unsupportedRes.statusCode).toBe(501)
    await unsupportedApp.close()
  })

  it('handles bridge error events without crashing and detaches listener on close', async () => {
    const bridge = createFakeBridge(false)
    const app = await buildServer({
      bridge,
      ftps: createFakeFtps(),
      go2rtcUrl: 'http://127.0.0.1:1984',
    })

    expect(bridge.listenerCount('error')).toBe(1)
    expect(() => bridge.emit('error', new Error('connack timeout'))).not.toThrow()

    const healthRes = await app.inject({ method: 'GET', url: '/api/health' })
    expect(healthRes.statusCode).toBe(200)

    await app.close()
    expect(bridge.listenerCount('error')).toBe(0)
  })
})
