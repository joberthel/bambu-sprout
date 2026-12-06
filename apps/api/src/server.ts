import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify'
import type { WebSocket } from 'ws'
import type { AppEnv } from './env.js'
import type { SdCardFile } from './ftps.js'
import type { PrinterState, SpeedLevel } from './mqtt.js'
import { existsSync } from 'node:fs'
import path from 'node:path'
import process from 'node:process'
import { Readable } from 'node:stream'
import { fileURLToPath } from 'node:url'
import fastifyStatic from '@fastify/static'
import fastifyWebsocket from '@fastify/websocket'
import { config as loadDotenv } from 'dotenv'
import Fastify from 'fastify'
import { z } from 'zod'
import { parseEnv } from './env.js'
import { BambuFtpsClient } from './ftps.js'
import { MockBambuBridge, MockFtpsClient } from './mock.js'
import { BambuBridge } from './mqtt.js'

export interface BridgeLike {
  getState: () => PrinterState
  on: (event: 'state', listener: (state: PrinterState) => void) => unknown
  off: (event: 'state', listener: (state: PrinterState) => void) => unknown
  pause: () => void
  resume: () => void
  stop: () => void
  setChamberLight: (mode: 'on' | 'off') => void
  setSpeedLevel: (level: SpeedLevel) => void
  sendGcode: (param: string) => void
}

export interface ConnectableBridge extends BridgeLike {
  connect: () => void
  disconnect: () => void
}

export interface FtpsLike {
  listPrintFiles: (directory?: string) => Promise<SdCardFile[]>
  listTimelapses: (directory?: string) => Promise<SdCardFile[]>
}

export interface ServerOptions {
  bridge: BridgeLike
  ftps: FtpsLike
  go2rtcUrl: string
  publicDir?: string
  fetchImpl?: typeof fetch
  logger?: boolean
  readOnly?: boolean
  mock?: boolean
}

export function createPrinterClients(env: AppEnv): { bridge: ConnectableBridge, ftps: FtpsLike } {
  if (env.BAMBU_MOCK) {
    return {
      bridge: new MockBambuBridge(),
      ftps: new MockFtpsClient(),
    }
  }

  return {
    bridge: new BambuBridge({
      ip: env.BAMBU_IP,
      serial: env.BAMBU_SERIAL,
      accessCode: env.BAMBU_ACCESS_CODE,
    }),
    ftps: new BambuFtpsClient({
      ip: env.BAMBU_IP,
      accessCode: env.BAMBU_ACCESS_CODE,
    }),
  }
}

const lightBodySchema = z.object({
  mode: z.enum(['on', 'off']),
})

const speedBodySchema = z.object({
  level: z.union([
    z.literal(1),
    z.literal(2),
    z.literal(3),
    z.literal(4),
  ]),
})

const gcodeBodySchema = z.object({
  gcode: z.string().min(1).max(2048),
})

export async function buildServer(options: ServerOptions): Promise<FastifyInstance> {
  const app = Fastify({ logger: options.logger ?? false })
  const fetchImpl = options.fetchImpl ?? fetch
  const readOnly = options.readOnly ?? false
  const mock = options.mock ?? false
  const sockets = new Set<WebSocket>()

  await app.register(fastifyWebsocket)

  const handleStateUpdate = (state: PrinterState): void => {
    const payload = JSON.stringify({ type: 'state', data: state })
    for (const socket of sockets) {
      if (socket.readyState === 1)
        socket.send(payload)
    }
  }

  options.bridge.on('state', handleStateUpdate)
  app.addHook('onClose', async () => {
    options.bridge.off('state', handleStateUpdate)
    for (const socket of sockets)
      socket.close()
    sockets.clear()
  })

  const rejectIfReadOnly = async (_request: FastifyRequest, reply: FastifyReply): Promise<FastifyReply | undefined> => {
    if (readOnly)
      return reply.code(403).send({ error: 'Printer is in read-only mode' })
    return undefined
  }

  app.get('/api/health', async () => ({
    status: 'ok',
    printerConnected: options.bridge.getState().connected,
    readOnly,
    mock,
  }))

  app.get('/api/printer/state', async () => options.bridge.getState())

  app.post('/api/printer/pause', { preHandler: rejectIfReadOnly }, async () => {
    options.bridge.pause()
    return { ok: true }
  })

  app.post('/api/printer/resume', { preHandler: rejectIfReadOnly }, async () => {
    options.bridge.resume()
    return { ok: true }
  })

  app.post('/api/printer/stop', { preHandler: rejectIfReadOnly }, async () => {
    options.bridge.stop()
    return { ok: true }
  })

  app.post('/api/printer/light', { preHandler: rejectIfReadOnly }, async (request, reply) => {
    const parsed = lightBodySchema.safeParse(request.body)
    if (!parsed.success)
      return reply.code(400).send({ error: 'Invalid light mode' })

    options.bridge.setChamberLight(parsed.data.mode)
    return { ok: true }
  })

  app.post('/api/printer/speed', { preHandler: rejectIfReadOnly }, async (request, reply) => {
    const parsed = speedBodySchema.safeParse(request.body)
    if (!parsed.success)
      return reply.code(400).send({ error: 'Invalid speed level' })

    options.bridge.setSpeedLevel(parsed.data.level)
    return { ok: true }
  })

  app.post('/api/printer/gcode', { preHandler: rejectIfReadOnly }, async (request, reply) => {
    const parsed = gcodeBodySchema.safeParse(request.body)
    if (!parsed.success)
      return reply.code(400).send({ error: 'Invalid G-code payload' })

    options.bridge.sendGcode(parsed.data.gcode)
    return { ok: true }
  })

  app.get('/api/files', async () => {
    const [prints, timelapses] = await Promise.all([
      options.ftps.listPrintFiles(),
      options.ftps.listTimelapses(),
    ])
    return { prints, timelapses }
  })

  app.get('/api/camera/stream.mp4', async (_request, reply) => {
    const streamUrl = new URL('/api/stream.mp4?src=bambu', options.go2rtcUrl)
    const upstream = await fetchImpl(streamUrl)

    if (!upstream.ok || !upstream.body)
      return reply.code(502).send({ error: 'Camera stream unavailable' })

    const contentType = upstream.headers.get('content-type') ?? 'video/mp4'
    reply.header('content-type', contentType)
    reply.header('cache-control', 'no-store')
    return reply.send(Readable.fromWeb(upstream.body as Parameters<typeof Readable.fromWeb>[0]))
  })

  app.get('/ws', { websocket: true }, (socket) => {
    sockets.add(socket)
    socket.send(JSON.stringify({
      type: 'state',
      data: options.bridge.getState(),
    }))
    socket.on('close', () => {
      sockets.delete(socket)
    })
  })

  if (options.publicDir && existsSync(options.publicDir)) {
    await app.register(fastifyStatic, {
      root: options.publicDir,
      prefix: '/',
    })

    app.setNotFoundHandler((request, reply) => {
      if (request.url.startsWith('/api') || request.url.startsWith('/ws'))
        return reply.code(404).send({ error: 'Not Found' })
      return reply.sendFile('index.html')
    })
  }

  return app
}

/* v8 ignore start */
async function start(): Promise<void> {
  const currentDir = path.dirname(fileURLToPath(import.meta.url))
  loadDotenv({
    path: path.resolve(currentDir, '../../../.env'),
  })
  loadDotenv({
    path: path.resolve(currentDir, '../.env'),
  })

  const env = parseEnv(process.env)
  const { bridge, ftps } = createPrinterClients(env)

  const defaultPublicDir = path.resolve(currentDir, '../public')
  const app = await buildServer({
    bridge,
    ftps,
    go2rtcUrl: env.GO2RTC_URL,
    publicDir: env.PUBLIC_DIR ?? defaultPublicDir,
    logger: true,
    readOnly: env.BAMBU_READ_ONLY,
    mock: env.BAMBU_MOCK,
  })

  bridge.connect()
  await app.listen({ port: env.PORT, host: env.HOST })
}

const isEntrypoint = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)
if (isEntrypoint) {
  start().catch((error: unknown) => {
    console.error(error)
    process.exit(1)
  })
}
/* v8 ignore stop */
