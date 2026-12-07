import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify'
import type { WebSocket } from 'ws'
import type { AppEnv } from './env.js'
import type { DownloadPrintFileOptions, PrinterFile, StreamTimelapseOptions, UploadPrintFileOptions } from './ftps.js'
import type { FanTarget, GcodeState, JogAxis, PrinterState, SpeedLevel, StartPrintOptions, TemperatureTarget } from './mqtt.js'
import type { SlicerLike } from './slicer.js'
import { Buffer } from 'node:buffer'
import { createHash } from 'node:crypto'
import { createReadStream, existsSync } from 'node:fs'
import { mkdtemp, open, readFile, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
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
import { BambuFtpsClient, isFtpNotFoundError, isValidPrintFilename, isValidTimelapseFilename } from './ftps.js'
import { MockBambuBridge, MockStorageClient } from './mock.js'
import { BambuBridge, normalizePrintFilePath } from './mqtt.js'
import { pushPreferencesPatchSchema, pushPreferencesSchema, PushService, webPushSubscriptionSchema } from './push.js'
import { HttpSlicerClient, matchPrinterFilamentsToProfiles, MockSlicerClient } from './slicer.js'
import { PrinterStorageClient } from './storage.js'
import { extractThreeMfThumbnail, MOCK_THUMBNAIL_PNG, ThumbnailCache } from './thumbnail.js'
import { BambuTunnelClient } from './tunnel.js'

export interface BridgeLike {
  getState: () => PrinterState
  on: ((event: 'state', listener: (state: PrinterState) => void) => unknown)
    & ((event: 'error', listener: (error: Error) => void) => unknown)
  off: ((event: 'state', listener: (state: PrinterState) => void) => unknown)
    & ((event: 'error', listener: (error: Error) => void) => unknown)
  pause: () => void
  resume: () => void
  stop: () => void
  setChamberLight: (mode: 'on' | 'off') => void
  setSpeedLevel: (level: SpeedLevel) => void
  setTemperature: (target: TemperatureTarget, celsius: number) => void
  setFanSpeed: (fan: FanTarget, percent: number) => void
  jog: (axis: JogAxis, distance: number, feedrate?: number) => void
  home: () => void
  startPrint: (options: StartPrintOptions) => void
  sendGcode: (param: string) => void
}

export interface ConnectableBridge extends BridgeLike {
  connect: () => void
  disconnect: () => void
}

export interface FtpsLike {
  listPrintFiles: (directory?: string | readonly string[]) => Promise<PrinterFile[]>
  listTimelapses: (directory?: string) => Promise<PrinterFile[]>
  streamTimelapse: (filename: string, options?: StreamTimelapseOptions) => Promise<Readable>
  uploadPrintFile?: (options: UploadPrintFileOptions) => Promise<PrinterFile>
  downloadPrintFile?: (filePath: string, options?: DownloadPrintFileOptions) => Promise<Buffer>
}

export type StorageLike = FtpsLike

export type ServerStorageOptions
  = | { storage: StorageLike, ftps?: FtpsLike }
    | { storage?: StorageLike, ftps: FtpsLike }

export type ServerOptions = ServerStorageOptions & {
  bridge: BridgeLike
  go2rtcUrl: string
  slicer?: SlicerLike
  slicerUrl?: string
  publicDir?: string
  dataDir?: string
  push?: PushService
  fetchImpl?: typeof fetch
  logger?: boolean
  readOnly?: boolean
  mock?: boolean
  wsHeartbeatMs?: number
  cameraTimeoutMs?: number
  maxUploadBytes?: number
}

export interface ShutdownTarget {
  on: (event: 'SIGINT' | 'SIGTERM', listener: () => void) => unknown
  off: (event: 'SIGINT' | 'SIGTERM', listener: () => void) => unknown
}

export interface ShutdownOptions {
  target?: ShutdownTarget
  onExit?: (code: number) => void
}

const DEFAULT_WS_HEARTBEAT_MS = 30_000
const DEFAULT_CAMERA_TIMEOUT_MS = 10_000
const DEFAULT_MAX_UPLOAD_BYTES = 512 * 1024 * 1024

class UploadTooLargeError extends Error {
  constructor(maxBytes: number) {
    super(`Uploaded file exceeds maximum allowed size (${maxBytes} bytes)`)
    this.name = 'UploadTooLargeError'
  }
}

async function saveUploadStreamToTempFile(
  stream: Readable,
  maxBytes: number,
  signal: AbortSignal,
): Promise<{ tempDir: string, filePath: string, size: number, md5: string }> {
  const tempDir = await mkdtemp(path.join(os.tmpdir(), 'bambu-sprout-upload-'))
  const filePath = path.join(tempDir, 'upload.bin')
  const hash = createHash('md5')
  let totalBytes = 0
  let handle: Awaited<ReturnType<typeof open>> | null = null

  try {
    handle = await open(filePath, 'w')
    for await (const rawChunk of stream) {
      if (signal.aborted) {
        throw signal.reason instanceof Error
          ? signal.reason
          : new Error('Upload aborted')
      }
      const chunk = Buffer.isBuffer(rawChunk)
        ? rawChunk
        : Buffer.from(rawChunk)
      totalBytes += chunk.length
      if (totalBytes > maxBytes)
        throw new UploadTooLargeError(maxBytes)
      hash.update(chunk)
      await handle.write(chunk)
    }

    await handle.close()
    handle = null
    return {
      tempDir,
      filePath,
      size: totalBytes,
      md5: hash.digest('hex'),
    }
  }
  catch (err) {
    if (handle)
      await handle.close().catch(() => undefined)
    await rm(tempDir, { recursive: true, force: true }).catch(() => undefined)
    throw err
  }
}

export function registerShutdownHandlers(
  app: Pick<FastifyInstance, 'close'>,
  bridge: Pick<ConnectableBridge, 'disconnect'>,
  options: ShutdownOptions = {},
): () => void {
  const target = options.target ?? process
  const onExit = options.onExit ?? ((code: number) => {
    process.exit(code)
  })
  let shuttingDown = false

  const shutdown = async (): Promise<void> => {
    if (shuttingDown)
      return
    shuttingDown = true
    let failed = false

    try {
      bridge.disconnect()
    }
    catch {
      failed = true
    }

    try {
      await app.close()
    }
    catch {
      failed = true
    }

    onExit(failed ? 1 : 0)
  }

  const handleSignal = (): void => {
    void shutdown()
  }

  target.on('SIGINT', handleSignal)
  target.on('SIGTERM', handleSignal)

  return () => {
    target.off('SIGINT', handleSignal)
    target.off('SIGTERM', handleSignal)
  }
}

export function createPrinterClients(env: AppEnv): {
  bridge: ConnectableBridge
  storage: StorageLike
  ftps: FtpsLike
} {
  if (env.BAMBU_MOCK) {
    const storage = new MockStorageClient()
    return {
      bridge: new MockBambuBridge(),
      storage,
      ftps: storage,
    }
  }

  const storage = new PrinterStorageClient({
    internal: new BambuTunnelClient({
      ip: env.BAMBU_IP,
      accessCode: env.BAMBU_ACCESS_CODE,
    }),
    usb: new BambuFtpsClient({
      ip: env.BAMBU_IP,
      accessCode: env.BAMBU_ACCESS_CODE,
    }),
  })

  return {
    bridge: new BambuBridge({
      ip: env.BAMBU_IP,
      serial: env.BAMBU_SERIAL,
      accessCode: env.BAMBU_ACCESS_CODE,
    }),
    storage,
    ftps: storage,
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

const storageSourceSchema = z.enum(['internal', 'usb'])

const startPrintBodySchema = z.object({
  filePath: z.string().min(1).max(512).refine(
    value => normalizePrintFilePath(value) !== null,
    { message: 'Invalid print file path' },
  ),
  storage: storageSourceSchema.optional(),
  plateNumber: z.number().int().min(1).max(32).default(1),
  bedLeveling: z.boolean().default(true),
  flowCalibration: z.boolean().default(false),
  timelapse: z.boolean().default(false),
  useAms: z.boolean().default(true),
  amsMapping: z.array(z.number().int().min(-1).max(15)).max(16).optional(),
})

const timelapseQuerySchema = z.object({
  download: z.string().optional(),
  storage: storageSourceSchema.optional(),
})

const uploadFileQuerySchema = z.object({
  filename: z.string().min(1).max(200),
  storage: storageSourceSchema.default('usb'),
})

const thumbnailQuerySchema = z.object({
  path: z.string().min(1).max(512),
  storage: storageSourceSchema.optional(),
})

const timelapseThumbnailQuerySchema = z.object({
  storage: storageSourceSchema.optional(),
})

const VALID_SLICE_MODEL_EXT = /\.(?:stl|3mf|obj|step|stp)$/i
const VALID_HEX_COLOR_RE = /^#?[0-9a-f]{6}(?:[0-9a-f]{2})?$/i
const VALID_SLICER_JOB_ID_RE = /^[a-f0-9-]+$/i

const inspectModelQuerySchema = z.object({
  filename: z.string().min(1).max(255).refine(
    value => VALID_SLICE_MODEL_EXT.test(value),
    { message: 'Model file must be .stl, .3mf, .obj, .step, or .stp' },
  ),
})

const sliceOverridesSchema = z.object({
  bedType: z.enum([
    'Textured PEI Plate',
    'High Temp Plate',
    'Engineering Plate',
    'Cool Plate',
    'Supertack Plate',
  ]).optional(),
  brimType: z.enum([
    'auto',
    'no_brim',
    'outer_only',
    'inner_only',
    'outer_and_inner',
  ]).optional(),
  brimWidth: z.number().min(0).max(50).optional(),
  layerHeight: z.number().min(0.04).max(0.6).optional(),
  infillDensity: z.number().min(0).max(100).optional(),
  wallLoops: z.number().int().min(1).max(20).optional(),
  supportEnabled: z.boolean().optional(),
  supportType: z.enum(['normal(auto)', 'tree(auto)']).optional(),
  supportFilamentSlot: z.number().int().min(0).max(16).optional(),
  supportInterfaceFilamentSlot: z.number().int().min(0).max(16).optional(),
})

const plateObjectSchema = z.object({
  fileIndex: z.number().int().min(0).max(100),
  copies: z.number().int().min(1).max(50).default(1),
  rotationX: z.number().min(-360).max(360).default(0),
  rotationY: z.number().min(-360).max(360).default(0),
  rotationZ: z.number().min(-360).max(360).default(0),
})

const sliceJobConfigSchema = z.object({
  filename: z.string().min(1).max(255).refine(
    value => VALID_SLICE_MODEL_EXT.test(value),
    { message: 'Model file must be .stl, .3mf, .obj, .step, or .stp' },
  ),
  machineId: z.string().min(1).max(200).optional(),
  processId: z.string().min(1).max(200).optional(),
  nozzleDiameter: z.string().min(1).max(16).optional(),
  plateNumber: z.number().int().min(1).max(32).optional(),
  filaments: z.array(z.object({
    profileId: z.string().min(1).max(200),
    colorHex: z.string().regex(VALID_HEX_COLOR_RE).optional(),
    amsSlotIndex: z.number().int().min(-1).max(15).optional(),
  })).min(1).max(16),
  overrides: sliceOverridesSchema.default({}),
  plateObjects: z.array(plateObjectSchema).max(100).optional(),
})

const slicerUploadPrintBodySchema = z.object({
  storage: storageSourceSchema.default('usb'),
  startPrint: z.boolean().default(false),
  plateNumber: z.number().int().min(1).max(32).default(1),
  bedLeveling: z.boolean().default(true),
  flowCalibration: z.boolean().default(false),
  timelapse: z.boolean().default(false),
  useAms: z.boolean().default(true),
  amsMapping: z.array(z.number().int().min(-1).max(15)).max(16).optional(),
})

const temperatureBodySchema = z.discriminatedUnion('target', [
  z.object({
    target: z.literal('nozzle'),
    celsius: z.number().int().min(0).max(300),
  }),
  z.object({
    target: z.literal('bed'),
    celsius: z.number().int().min(0).max(110),
  }),
])

const fanBodySchema = z.object({
  fan: z.enum(['part', 'aux', 'chamber']),
  percent: z.number().int().min(0).max(100),
})

const jogDistanceSchema = z.number().finite().min(-50).max(50).refine(value => Math.abs(value) >= 0.1)

const jogBodySchema = z.discriminatedUnion('axis', [
  z.object({
    axis: z.literal('X'),
    distance: jogDistanceSchema,
    feedrate: z.number().int().min(60).max(6000).optional(),
  }),
  z.object({
    axis: z.literal('Y'),
    distance: jogDistanceSchema,
    feedrate: z.number().int().min(60).max(6000).optional(),
  }),
  z.object({
    axis: z.literal('Z'),
    distance: jogDistanceSchema,
    feedrate: z.number().int().min(60).max(1200).optional(),
  }),
])

const AXIS_LOCKED_STATES: ReadonlySet<GcodeState> = new Set([
  'RUNNING',
  'PREPARE',
  'PAUSE',
  'UNKNOWN',
])

function isAxisMoveBlocked(gcodeState: GcodeState): boolean {
  return AXIS_LOCKED_STATES.has(gcodeState)
}

export async function buildServer(options: ServerOptions): Promise<FastifyInstance> {
  const app = Fastify({ logger: options.logger ?? false })
  const storageClient: StorageLike = options.storage ?? options.ftps!
  const fetchImpl = options.fetchImpl ?? fetch
  const readOnly = options.readOnly ?? false
  const mock = options.mock ?? false
  const thumbnailCache = new ThumbnailCache(50)
  const pushService = options.push ?? new PushService({
    dataDir: options.dataDir,
    logger: app.log,
  })
  await pushService.init()
  const slicerClient: SlicerLike | null = options.slicer
    ?? (options.slicerUrl
      ? new HttpSlicerClient({ baseUrl: options.slicerUrl, fetchImpl })
      : (mock
          ? new MockSlicerClient()
          : null))
  const wsHeartbeatMs = options.wsHeartbeatMs !== undefined
    && Number.isFinite(options.wsHeartbeatMs)
    && options.wsHeartbeatMs > 0
    ? options.wsHeartbeatMs
    : DEFAULT_WS_HEARTBEAT_MS
  const cameraTimeoutMs = options.cameraTimeoutMs !== undefined
    && Number.isFinite(options.cameraTimeoutMs)
    && options.cameraTimeoutMs > 0
    ? options.cameraTimeoutMs
    : DEFAULT_CAMERA_TIMEOUT_MS
  const maxUploadBytes = options.maxUploadBytes !== undefined
    && Number.isFinite(options.maxUploadBytes)
    && options.maxUploadBytes > 0
    ? Math.floor(options.maxUploadBytes)
    : DEFAULT_MAX_UPLOAD_BYTES
  const sockets = new Set<WebSocket>()
  const socketAlive = new Map<WebSocket, boolean>()
  const activeStreamTeardowns = new Set<() => void>()

  const cleanupSocket = (socket: WebSocket): void => {
    sockets.delete(socket)
    socketAlive.delete(socket)
  }

  const safeSend = (socket: WebSocket, payload: string): void => {
    if (socket.readyState !== 1)
      return
    try {
      socket.send(payload)
    }
    catch {
      cleanupSocket(socket)
    }
  }

  await app.register(fastifyWebsocket)

  const heartbeatTimer = setInterval(() => {
    for (const socket of sockets) {
      if (socketAlive.get(socket) === false) {
        cleanupSocket(socket)
        socket.terminate()
        continue
      }

      socketAlive.set(socket, false)
      if (socket.readyState === 1) {
        try {
          socket.ping()
        }
        catch {
          cleanupSocket(socket)
        }
      }
    }
  }, wsHeartbeatMs)
  heartbeatTimer.unref()

  const handleStateUpdate = (state: PrinterState): void => {
    const payload = JSON.stringify({ type: 'state', data: state })
    for (const socket of sockets)
      safeSend(socket, payload)
    void pushService.handleStateUpdate(state)
  }

  const handleBridgeError = (err: Error): void => {
    app.log.warn({ err }, 'Printer MQTT bridge error')
  }

  options.bridge.on('state', handleStateUpdate)
  options.bridge.on('error', handleBridgeError)
  app.addHook('preClose', async () => {
    const teardowns = [...activeStreamTeardowns]
    activeStreamTeardowns.clear()
    for (const teardown of teardowns)
      teardown()
  })

  app.addHook('onClose', async () => {
    clearInterval(heartbeatTimer)
    options.bridge.off('state', handleStateUpdate)
    options.bridge.off('error', handleBridgeError)
    for (const socket of sockets)
      socket.close()
    sockets.clear()
    socketAlive.clear()
  })

  app.addHook('preHandler', async (request: FastifyRequest, reply: FastifyReply): Promise<FastifyReply | undefined> => {
    const isPrinterMutation = request.method !== 'GET'
      && request.method !== 'HEAD'
      && request.url.startsWith('/api/printer/')
    if (!isPrinterMutation)
      return undefined

    if (readOnly)
      return reply.code(403).send({ error: 'Printer is in read-only mode' })

    if (!options.bridge.getState().connected)
      return reply.code(503).send({ error: 'Printer is not connected' })

    return undefined
  })

  const runPrinterCommand = (reply: FastifyReply, action: () => void): FastifyReply | { ok: true } => {
    try {
      action()
      return { ok: true }
    }
    catch (err) {
      app.log.warn({ err }, 'Printer command failed')
      return reply.code(503).send({ error: 'Printer is not connected' })
    }
  }

  app.get('/api/health', async () => ({
    status: 'ok',
    printerConnected: options.bridge.getState().connected,
    readOnly,
    mock,
  }))

  app.get('/api/printer/state', async () => options.bridge.getState())

  app.post('/api/printer/pause', async (_request, reply) =>
    runPrinterCommand(reply, () => {
      options.bridge.pause()
    }))

  app.post('/api/printer/resume', async (_request, reply) =>
    runPrinterCommand(reply, () => {
      options.bridge.resume()
    }))

  app.post('/api/printer/stop', async (_request, reply) =>
    runPrinterCommand(reply, () => {
      options.bridge.stop()
    }))

  app.post('/api/printer/light', async (request, reply) => {
    const parsed = lightBodySchema.safeParse(request.body)
    if (!parsed.success)
      return reply.code(400).send({ error: 'Invalid light mode' })

    return runPrinterCommand(reply, () => {
      options.bridge.setChamberLight(parsed.data.mode)
    })
  })

  app.post('/api/printer/speed', async (request, reply) => {
    const parsed = speedBodySchema.safeParse(request.body)
    if (!parsed.success)
      return reply.code(400).send({ error: 'Invalid speed level' })

    return runPrinterCommand(reply, () => {
      options.bridge.setSpeedLevel(parsed.data.level)
    })
  })

  app.post('/api/printer/temperature', async (request, reply) => {
    const parsed = temperatureBodySchema.safeParse(request.body)
    if (!parsed.success)
      return reply.code(400).send({ error: 'Invalid temperature payload' })

    return runPrinterCommand(reply, () => {
      options.bridge.setTemperature(parsed.data.target, parsed.data.celsius)
    })
  })

  app.post('/api/printer/fan', async (request, reply) => {
    const parsed = fanBodySchema.safeParse(request.body)
    if (!parsed.success)
      return reply.code(400).send({ error: 'Invalid fan payload' })

    return runPrinterCommand(reply, () => {
      options.bridge.setFanSpeed(parsed.data.fan, parsed.data.percent)
    })
  })

  app.post('/api/printer/jog', async (request, reply) => {
    const parsed = jogBodySchema.safeParse(request.body)
    if (!parsed.success)
      return reply.code(400).send({ error: 'Invalid jog payload' })

    if (isAxisMoveBlocked(options.bridge.getState().gcodeState))
      return reply.code(409).send({ error: 'Cannot move axes while printer is active or state is unknown' })

    return runPrinterCommand(reply, () => {
      options.bridge.jog(parsed.data.axis, parsed.data.distance, parsed.data.feedrate)
    })
  })

  app.post('/api/printer/home', async (_request, reply) => {
    if (isAxisMoveBlocked(options.bridge.getState().gcodeState))
      return reply.code(409).send({ error: 'Cannot move axes while printer is active or state is unknown' })

    return runPrinterCommand(reply, () => {
      options.bridge.home()
    })
  })

  app.post('/api/printer/print', async (request, reply) => {
    const parsed = startPrintBodySchema.safeParse(request.body)
    if (!parsed.success)
      return reply.code(400).send({ error: 'Invalid print start payload' })

    if (isAxisMoveBlocked(options.bridge.getState().gcodeState))
      return reply.code(409).send({ error: 'Cannot start a print while another job is active or state is unknown' })

    return runPrinterCommand(reply, () => {
      options.bridge.startPrint({
        filePath: parsed.data.filePath,
        ...(parsed.data.storage !== undefined
          ? { storage: parsed.data.storage }
          : {}),
        plateNumber: parsed.data.plateNumber,
        bedLeveling: parsed.data.bedLeveling,
        flowCalibration: parsed.data.flowCalibration,
        timelapse: parsed.data.timelapse,
        useAms: parsed.data.useAms,
        ...(parsed.data.amsMapping !== undefined
          ? { amsMapping: parsed.data.amsMapping }
          : {}),
      })
    })
  })

  app.post('/api/printer/gcode', async (request, reply) => {
    const parsed = gcodeBodySchema.safeParse(request.body)
    if (!parsed.success)
      return reply.code(400).send({ error: 'Invalid G-code payload' })

    return runPrinterCommand(reply, () => {
      options.bridge.sendGcode(parsed.data.gcode)
    })
  })

  if (mock && options.bridge instanceof MockBambuBridge) {
    const mockBridge = options.bridge
    app.post('/api/mock/hms', async () => {
      const active = mockBridge.toggleSampleHmsAlert()
      return {
        ok: true,
        active,
        hms: mockBridge.getState().hms,
      }
    })
  }

  app.get('/api/files', async (_request, reply) => {
    try {
      const [prints, timelapses] = await Promise.all([
        storageClient.listPrintFiles(),
        storageClient.listTimelapses(),
      ])
      return { prints, timelapses }
    }
    catch (err) {
      app.log.warn({ err }, 'Failed to read files from printer storage')
      return reply.code(502).send({ error: 'Failed to read files from printer storage' })
    }
  })

  app.get('/api/printer/files/thumbnail', async (request, reply) => {
    const parsedQuery = thumbnailQuerySchema.safeParse(request.query)
    if (!parsedQuery.success)
      return reply.code(400).send({ error: 'Invalid print file path or storage target' })

    const normalizedPath = normalizePrintFilePath(parsedQuery.data.path)
    if (!normalizedPath)
      return reply.code(400).send({ error: 'Invalid print file path or storage target' })

    if (!normalizedPath.toLowerCase().endsWith('.3mf'))
      return reply.code(404).send({ error: 'Thumbnail not available for .gcode files' })

    const storage = parsedQuery.data.storage
    const cacheKey = `${storage ?? 'default'}:${normalizedPath}`
    const cached = thumbnailCache.get(cacheKey)
    if (cached) {
      reply.header('content-type', 'image/png')
      reply.header('cache-control', 'private, max-age=300')
      return reply.send(cached)
    }

    let thumbnail: Buffer | null = null
    if (storageClient.downloadPrintFile) {
      let archiveBytes: Buffer
      try {
        archiveBytes = await storageClient.downloadPrintFile(normalizedPath, {
          ...(storage !== undefined
            ? { storage }
            : {}),
        })
      }
      catch (err) {
        if (isFtpNotFoundError(err))
          return reply.code(404).send({ error: 'Print file not found' })
        app.log.warn({ err, path: normalizedPath, storage }, 'Failed to download print file for thumbnail')
        return reply.code(502).send({ error: 'Failed to read print file from printer storage' })
      }
      thumbnail = extractThreeMfThumbnail(archiveBytes)
    }
    else if (mock) {
      thumbnail = MOCK_THUMBNAIL_PNG
    }
    else {
      return reply.code(501).send({ error: 'Print file download is not supported by storage backend' })
    }

    if (!thumbnail)
      return reply.code(404).send({ error: 'Thumbnail not found in 3mf archive' })

    thumbnailCache.set(cacheKey, thumbnail)
    reply.header('content-type', 'image/png')
    reply.header('cache-control', 'private, max-age=300')
    return reply.send(thumbnail)
  })

  await app.register(async (uploadScope) => {
    uploadScope.addContentTypeParser('application/octet-stream', (_request, payload, done) => {
      done(null, payload)
    })
    uploadScope.addContentTypeParser('multipart/form-data', (_request, payload, done) => {
      done(null, payload)
    })

    uploadScope.post('/api/printer/files', async (request, reply) => {
      if (!storageClient.uploadPrintFile)
        return reply.code(501).send({ error: 'Print file upload is not supported by storage backend' })

      const parsedQuery = uploadFileQuerySchema.safeParse(request.query)
      if (!parsedQuery.success || !isValidPrintFilename(parsedQuery.data.filename)) {
        if (request.body instanceof Readable && !request.body.destroyed)
          request.body.destroy()
        return reply.code(400).send({ error: 'Invalid print filename or storage target' })
      }

      if (!(request.body instanceof Readable))
        return reply.code(415).send({ error: 'Content-Type must be application/octet-stream' })

      const payloadStream = request.body
      const { filename, storage } = parsedQuery.data
      const controller = new AbortController()
      let clientDisconnected = false

      const cleanup = (): void => {
        reply.raw.off('close', onClientClose)
        activeStreamTeardowns.delete(abortUpload)
      }

      function abortUpload(): void {
        if (clientDisconnected)
          return
        clientDisconnected = true
        cleanup()
        controller.abort(new Error('Client disconnected'))
        if (!payloadStream.destroyed)
          payloadStream.destroy()
        if (!reply.raw.writableEnded && !reply.raw.destroyed)
          reply.raw.destroy()
      }

      function onClientClose(): void {
        if (reply.raw.writableEnded || clientDisconnected)
          return
        abortUpload()
      }

      activeStreamTeardowns.add(abortUpload)
      reply.raw.on('close', onClientClose)

      let tempDir: string | null = null
      try {
        const saved = await saveUploadStreamToTempFile(payloadStream, maxUploadBytes, controller.signal)
        tempDir = saved.tempDir

        if (clientDisconnected) {
          reply.hijack()
          return
        }

        if (saved.size === 0)
          return reply.code(400).send({ error: 'Uploaded file is empty' })

        const file = await storageClient.uploadPrintFile({
          filename,
          storage,
          size: saved.size,
          md5: saved.md5,
          signal: controller.signal,
          openStream: () => createReadStream(saved.filePath),
        })

        if (clientDisconnected) {
          reply.hijack()
          return
        }

        return reply.code(201).send({ ok: true, file })
      }
      catch (err) {
        if (clientDisconnected) {
          reply.hijack()
          return
        }
        if (err instanceof UploadTooLargeError)
          return reply.code(413).send({ error: err.message })
        app.log.warn({ err, filename, storage }, 'Failed to upload print file to printer storage')
        const message = err instanceof Error && err.message === 'Internal storage is unavailable'
          ? err.message
          : 'Failed to upload file to printer storage'
        return reply.code(502).send({ error: message })
      }
      finally {
        cleanup()
        if (tempDir)
          await rm(tempDir, { recursive: true, force: true }).catch(() => undefined)
      }
    })

    uploadScope.post('/api/slicer/inspect', async (request, reply) => {
      if (!slicerClient) {
        if (request.body instanceof Readable && !request.body.destroyed)
          request.body.destroy()
        return reply.code(503).send({ error: 'Slicer service is not configured' })
      }

      const parsedQuery = inspectModelQuerySchema.safeParse(request.query)
      if (!parsedQuery.success) {
        if (request.body instanceof Readable && !request.body.destroyed)
          request.body.destroy()
        return reply.code(400).send({ error: 'Invalid or unsupported model filename' })
      }

      if (!(request.body instanceof Readable))
        return reply.code(415).send({ error: 'Content-Type must be application/octet-stream' })

      const controller = new AbortController()
      let tempDir: string | null = null
      try {
        const saved = await saveUploadStreamToTempFile(request.body, maxUploadBytes, controller.signal)
        tempDir = saved.tempDir
        if (saved.size === 0)
          return reply.code(400).send({ error: 'Uploaded model file is empty' })
        const buffer = await readFile(saved.filePath)
        return await slicerClient.inspectModel(parsedQuery.data.filename, buffer, controller.signal)
      }
      catch (err) {
        if (err instanceof UploadTooLargeError)
          return reply.code(413).send({ error: err.message })
        app.log.warn({ err }, 'Failed to inspect model file')
        return reply.code(502).send({ error: 'Failed to inspect model file' })
      }
      finally {
        if (tempDir)
          await rm(tempDir, { recursive: true, force: true }).catch(() => undefined)
      }
    })

    uploadScope.post('/api/slicer/jobs', async (request, reply) => {
      if (!slicerClient) {
        if (request.body instanceof Readable && !request.body.destroyed)
          request.body.destroy()
        return reply.code(503).send({ error: 'Slicer service is not configured' })
      }

      const rawHeader = request.headers['x-slice-config']
      const configText = Array.isArray(rawHeader)
        ? rawHeader[0]
        : rawHeader
      if (!configText) {
        if (request.body instanceof Readable && !request.body.destroyed)
          request.body.destroy()
        return reply.code(400).send({ error: 'Missing x-slice-config header' })
      }

      let parsedConfigJson: unknown
      try {
        parsedConfigJson = JSON.parse(configText)
      }
      catch {
        if (request.body instanceof Readable && !request.body.destroyed)
          request.body.destroy()
        return reply.code(400).send({ error: 'Invalid x-slice-config JSON' })
      }

      const parsedConfig = sliceJobConfigSchema.safeParse(parsedConfigJson)
      if (!parsedConfig.success) {
        if (request.body instanceof Readable && !request.body.destroyed)
          request.body.destroy()
        return reply.code(400).send({ error: 'Invalid slice configuration' })
      }

      if (!(request.body instanceof Readable))
        return reply.code(415).send({ error: 'Content-Type must be application/octet-stream' })

      const controller = new AbortController()
      let tempDir: string | null = null
      try {
        const saved = await saveUploadStreamToTempFile(request.body, maxUploadBytes, controller.signal)
        tempDir = saved.tempDir
        if (saved.size === 0)
          return reply.code(400).send({ error: 'Uploaded model file is empty' })
        const buffer = await readFile(saved.filePath)
        const job = await slicerClient.createJob(parsedConfig.data, buffer, controller.signal)
        return reply.code(202).send(job)
      }
      catch (err) {
        if (err instanceof UploadTooLargeError)
          return reply.code(413).send({ error: err.message })
        app.log.warn({ err }, 'Failed to submit slice job')
        const message = err instanceof Error
          ? err.message
          : 'Failed to submit slice job'
        return reply.code(502).send({ error: message })
      }
      finally {
        if (tempDir)
          await rm(tempDir, { recursive: true, force: true }).catch(() => undefined)
      }
    })

    uploadScope.post('/api/slicer/slice', async (request, reply) => {
      if (!slicerClient) {
        if (request.body instanceof Readable && !request.body.destroyed)
          request.body.destroy()
        return reply.code(503).send({ error: 'Slicer service is not configured' })
      }

      if (!(request.body instanceof Readable))
        return reply.code(415).send({ error: 'Content-Type must be multipart/form-data or application/octet-stream' })

      const contentType = String(request.headers['content-type'] ?? '')
      const controller = new AbortController()
      let tempDir: string | null = null
      try {
        const saved = await saveUploadStreamToTempFile(request.body, maxUploadBytes, controller.signal)
        tempDir = saved.tempDir
        if (saved.size === 0)
          return reply.code(400).send({ error: 'Uploaded payload is empty' })
        const rawBuffer = await readFile(saved.filePath)

        if (contentType.startsWith('multipart/form-data')) {
          let formData: FormData
          try {
            formData = await new Response(new Uint8Array(rawBuffer), {
              headers: { 'content-type': contentType },
            }).formData()
          }
          catch {
            return reply.code(400).send({ error: 'Invalid multipart/form-data payload' })
          }

          const rawEntries = [
            ...formData.getAll('files'),
            ...formData.getAll('file'),
          ]
          const uploadedFiles: Array<{ filename: string, buffer: Uint8Array }> = []
          for (const entry of rawEntries) {
            if (typeof entry === 'string')
              continue
            const name = entry.name || 'model.stl'
            if (!VALID_SLICE_MODEL_EXT.test(name))
              return reply.code(400).send({ error: `Unsupported model file extension: ${name}` })
            const ab = await entry.arrayBuffer()
            if (ab.byteLength === 0)
              return reply.code(400).send({ error: `Uploaded model file is empty: ${name}` })
            uploadedFiles.push({
              filename: name,
              buffer: new Uint8Array(ab),
            })
          }

          if (uploadedFiles.length === 0)
            return reply.code(400).send({ error: 'At least one model file (file or files) is required' })

          const rawConfig = formData.get('config') ?? request.headers['x-slice-config']
          const configText = typeof rawConfig === 'string'
            ? rawConfig
            : Array.isArray(rawConfig)
              ? rawConfig[0]
              : undefined

          let baseConfig: Record<string, unknown> = {}
          if (configText) {
            try {
              const parsed = JSON.parse(configText) as unknown
              if (parsed && typeof parsed === 'object' && !Array.isArray(parsed))
                baseConfig = parsed as Record<string, unknown>
              else
                return reply.code(400).send({ error: 'Invalid slice config JSON' })
            }
            catch {
              return reply.code(400).send({ error: 'Invalid slice config JSON' })
            }
          }

          const rawPlateObjects = formData.get('plateObjects')
          if (typeof rawPlateObjects === 'string' && rawPlateObjects.trim().length > 0) {
            try {
              baseConfig.plateObjects = JSON.parse(rawPlateObjects) as unknown
            }
            catch {
              return reply.code(400).send({ error: 'Invalid plateObjects JSON' })
            }
          }

          if (!baseConfig.filename)
            baseConfig.filename = uploadedFiles[0]!.filename
          if (!baseConfig.filaments) {
            baseConfig.filaments = [
              { profileId: 'Bambu PLA Basic @BBL P2S' },
            ]
          }

          const parsedConfig = sliceJobConfigSchema.safeParse(baseConfig)
          if (!parsedConfig.success)
            return reply.code(400).send({ error: 'Invalid slice configuration' })

          if (parsedConfig.data.plateObjects) {
            for (const obj of parsedConfig.data.plateObjects) {
              if (obj.fileIndex < 0 || obj.fileIndex >= uploadedFiles.length) {
                return reply.code(400).send({
                  error: `plateObjects fileIndex ${obj.fileIndex} out of range`,
                })
              }
            }
          }

          const job = slicerClient.createMultiJob
            ? await slicerClient.createMultiJob(parsedConfig.data, uploadedFiles, controller.signal)
            : await slicerClient.createJob(parsedConfig.data, uploadedFiles[0]!.buffer, controller.signal)
          return reply.code(202).send(job)
        }

        // Backwards-compatible application/octet-stream
        const rawHeader = request.headers['x-slice-config']
        const configText = Array.isArray(rawHeader)
          ? rawHeader[0]
          : rawHeader
        if (!configText)
          return reply.code(400).send({ error: 'Missing x-slice-config header' })

        let parsedConfigJson: unknown
        try {
          parsedConfigJson = JSON.parse(configText)
        }
        catch {
          return reply.code(400).send({ error: 'Invalid x-slice-config JSON' })
        }

        const parsedConfig = sliceJobConfigSchema.safeParse(parsedConfigJson)
        if (!parsedConfig.success)
          return reply.code(400).send({ error: 'Invalid slice configuration' })

        const job = await slicerClient.createJob(parsedConfig.data, rawBuffer, controller.signal)
        return reply.code(202).send(job)
      }
      catch (err) {
        if (err instanceof UploadTooLargeError)
          return reply.code(413).send({ error: err.message })
        app.log.warn({ err }, 'Failed to submit multi-object slice job')
        const message = err instanceof Error
          ? err.message
          : 'Failed to submit slice job'
        return reply.code(502).send({ error: message })
      }
      finally {
        if (tempDir)
          await rm(tempDir, { recursive: true, force: true }).catch(() => undefined)
      }
    })
  })

  app.get('/api/slicer/profiles', async () => {
    const state = options.bridge.getState()
    if (!slicerClient) {
      return {
        available: false,
        source: 'unavailable' as const,
        machines: [],
        processes: [],
        filaments: [],
        amsFilaments: matchPrinterFilamentsToProfiles(state, []),
      }
    }

    const profiles = await slicerClient.getProfiles()
    return {
      ...profiles,
      amsFilaments: matchPrinterFilamentsToProfiles(state, profiles.filaments),
    }
  })

  app.get('/api/slicer/jobs/:id', async (request, reply) => {
    if (!slicerClient)
      return reply.code(503).send({ error: 'Slicer service is not configured' })
    const { id } = request.params as { id?: string }
    if (!id || !VALID_SLICER_JOB_ID_RE.test(id))
      return reply.code(400).send({ error: 'Invalid slice job ID' })
    try {
      const job = await slicerClient.getJob(id)
      if (!job)
        return reply.code(404).send({ error: 'Slice job not found' })
      return job
    }
    catch (err) {
      app.log.warn({ err, id }, 'Failed to read slice job')
      return reply.code(502).send({ error: 'Failed to read slice job' })
    }
  })

  app.get('/api/slicer/jobs/:id/gcode', async (request, reply) => {
    if (!slicerClient)
      return reply.code(503).send({ error: 'Slicer service is not configured' })
    const { id } = request.params as { id?: string }
    if (!id || !VALID_SLICER_JOB_ID_RE.test(id))
      return reply.code(400).send({ error: 'Invalid slice job ID' })
    try {
      const gcode = await slicerClient.getJobGcode(id)
      if (!gcode)
        return reply.code(404).send({ error: 'Sliced G-code not available' })
      reply.header('content-type', 'text/plain; charset=utf-8')
      return reply.send(gcode)
    }
    catch (err) {
      app.log.warn({ err, id }, 'Failed to read sliced G-code')
      return reply.code(502).send({ error: 'Failed to read sliced G-code' })
    }
  })

  app.get('/api/slicer/jobs/:id/thumbnail', async (request, reply) => {
    if (!slicerClient)
      return reply.code(503).send({ error: 'Slicer service is not configured' })
    const { id } = request.params as { id?: string }
    if (!id || !VALID_SLICER_JOB_ID_RE.test(id))
      return reply.code(400).send({ error: 'Invalid slice job ID' })
    try {
      const png = await slicerClient.getJobThumbnail(id)
      if (!png)
        return reply.code(404).send({ error: 'Slice thumbnail not available' })
      reply.header('content-type', 'image/png')
      return reply.send(png)
    }
    catch (err) {
      app.log.warn({ err, id }, 'Failed to read slice thumbnail')
      return reply.code(502).send({ error: 'Failed to read slice thumbnail' })
    }
  })

  app.get('/api/slicer/jobs/:id/file', async (request, reply) => {
    if (!slicerClient)
      return reply.code(503).send({ error: 'Slicer service is not configured' })
    const { id } = request.params as { id?: string }
    if (!id || !VALID_SLICER_JOB_ID_RE.test(id))
      return reply.code(400).send({ error: 'Invalid slice job ID' })
    try {
      const file = await slicerClient.getJobFile(id)
      if (!file)
        return reply.code(404).send({ error: 'Sliced 3MF file not available' })
      reply.header('content-type', 'application/octet-stream')
      reply.header('content-disposition', `attachment; filename="${file.filename}"`)
      return reply.send(file.buffer)
    }
    catch (err) {
      app.log.warn({ err, id }, 'Failed to download sliced 3MF file')
      return reply.code(502).send({ error: 'Failed to download sliced 3MF file' })
    }
  })

  app.post('/api/printer/slicer-jobs/:id', async (request, reply) => {
    if (!slicerClient)
      return reply.code(503).send({ error: 'Slicer service is not configured' })
    if (!storageClient.uploadPrintFile)
      return reply.code(501).send({ error: 'Print file upload is not supported by storage backend' })

    const { id } = request.params as { id?: string }
    if (!id || !VALID_SLICER_JOB_ID_RE.test(id))
      return reply.code(400).send({ error: 'Invalid slice job ID' })

    const parsedBody = slicerUploadPrintBodySchema.safeParse(request.body ?? {})
    if (!parsedBody.success)
      return reply.code(400).send({ error: 'Invalid upload/print payload' })

    const body = parsedBody.data
    if (body.startPrint && isAxisMoveBlocked(options.bridge.getState().gcodeState))
      return reply.code(409).send({ error: 'Cannot start a print while another job is active or state is unknown' })

    let sliced: { filename: string, buffer: Buffer } | null
    try {
      sliced = await slicerClient.getJobFile(id)
    }
    catch (err) {
      app.log.warn({ err, id }, 'Failed to retrieve sliced file from slicer')
      return reply.code(502).send({ error: 'Failed to retrieve sliced file from slicer' })
    }

    if (!sliced)
      return reply.code(404).send({ error: 'Sliced 3MF file not available' })

    if (!isValidPrintFilename(sliced.filename))
      return reply.code(400).send({ error: 'Invalid sliced print filename' })

    let tempDir: string | null = null
    try {
      tempDir = await mkdtemp(path.join(os.tmpdir(), 'bambu-sprout-sliced-upload-'))
      const filePath = path.join(tempDir, sliced.filename)
      await writeFile(filePath, sliced.buffer)
      const md5 = createHash('md5').update(sliced.buffer).digest('hex')

      const uploaded = await storageClient.uploadPrintFile({
        filename: sliced.filename,
        storage: body.storage,
        size: sliced.buffer.length,
        md5,
        openStream: () => createReadStream(filePath),
      })

      if (body.startPrint) {
        options.bridge.startPrint({
          filePath: uploaded.path,
          storage: body.storage,
          plateNumber: body.plateNumber,
          bedLeveling: body.bedLeveling,
          flowCalibration: body.flowCalibration,
          timelapse: body.timelapse,
          useAms: body.useAms,
          ...(body.amsMapping !== undefined
            ? { amsMapping: body.amsMapping }
            : {}),
        })
      }

      return reply.code(201).send({
        ok: true,
        file: uploaded,
        startedPrint: body.startPrint,
      })
    }
    catch (err) {
      app.log.warn({ err, id }, 'Failed to upload sliced file to printer storage')
      const message = err instanceof Error && err.message === 'Internal storage is unavailable'
        ? err.message
        : 'Failed to upload sliced file to printer storage'
      return reply.code(502).send({ error: message })
    }
    finally {
      if (tempDir)
        await rm(tempDir, { recursive: true, force: true }).catch(() => undefined)
    }
  })

  app.get('/api/timelapses/:name', async (request, reply) => {
    const params = request.params as { name?: string }
    const parsedQuery = timelapseQuerySchema.safeParse(request.query)
    if (!parsedQuery.success)
      return reply.code(400).send({ error: 'Invalid timelapse query parameters' })

    const query = parsedQuery.data
    const name = params.name ?? ''
    const rawPathWithoutQuery = request.url.split('?')[0] ?? ''
    const rawNameSegment = rawPathWithoutQuery.slice('/api/timelapses/'.length)
    const hasEncodedTraversal = /%(?:2e|2f|5c|00)/i.test(rawNameSegment)

    if (hasEncodedTraversal || !isValidTimelapseFilename(name))
      return reply.code(400).send({ error: 'Invalid timelapse filename' })

    const controller = new AbortController()
    let clientDisconnected = false
    let activeStream: Readable | null = null

    const cleanup = (): void => {
      reply.raw.off('close', onClientClose)
      activeStreamTeardowns.delete(abortTimelapse)
    }

    function abortTimelapse(): void {
      if (clientDisconnected)
        return
      clientDisconnected = true
      cleanup()
      controller.abort(new Error('Client disconnected'))
      if (activeStream && !activeStream.destroyed)
        activeStream.destroy()
      if (!reply.raw.writableEnded && !reply.raw.destroyed)
        reply.raw.destroy()
    }

    function onClientClose(): void {
      if (reply.raw.writableEnded || clientDisconnected)
        return
      abortTimelapse()
    }

    activeStreamTeardowns.add(abortTimelapse)
    reply.raw.on('close', onClientClose)

    let stream: Readable
    try {
      stream = await storageClient.streamTimelapse(name, {
        signal: controller.signal,
        ...(query.storage !== undefined
          ? { storage: query.storage }
          : {}),
      })
    }
    catch (err) {
      cleanup()
      if (clientDisconnected) {
        reply.hijack()
        return
      }
      if (isFtpNotFoundError(err))
        return reply.code(404).send({ error: 'Timelapse not found' })
      app.log.warn({ err }, 'Failed to stream timelapse from printer')
      return reply.code(502).send({ error: 'Failed to stream timelapse from printer' })
    }

    activeStream = stream
    if (clientDisconnected) {
      cleanup()
      if (!stream.destroyed)
        stream.destroy()
      reply.hijack()
      return
    }

    stream.once('close', cleanup)
    stream.once('end', cleanup)
    stream.once('error', cleanup)

    const disposition = query.download === '1'
      ? 'attachment'
      : 'inline'

    reply.header('content-type', 'video/mp4')
    reply.header('content-disposition', `${disposition}; filename="${name}"`)
    reply.header('cache-control', 'private, max-age=300')
    return reply.send(stream)
  })

  app.get('/api/timelapses/:name/thumbnail', async (request, reply) => {
    const params = request.params as { name?: string }
    const parsedQuery = timelapseThumbnailQuerySchema.safeParse(request.query)
    if (!parsedQuery.success)
      return reply.code(400).send({ error: 'Invalid timelapse query parameters' })

    const name = params.name ?? ''
    const rawPathWithoutQuery = request.url.split('?')[0] ?? ''
    const rawNameSegment = rawPathWithoutQuery
      .slice('/api/timelapses/'.length)
      .replace(/\/thumbnail$/, '')
    const hasEncodedTraversal = /%(?:2e|2f|5c|00)/i.test(rawNameSegment)

    if (hasEncodedTraversal || !isValidTimelapseFilename(name))
      return reply.code(400).send({ error: 'Invalid timelapse filename' })

    return reply.code(404).send({ error: 'Timelapse thumbnail not found' })
  })

  app.get('/api/camera/stream.mp4', async (_request, reply) => {
    const streamUrl = new URL('/api/stream.mp4?src=bambu', options.go2rtcUrl)
    const controller = new AbortController()
    let timedOut = false
    let clientDisconnected = false
    let upstreamStream: Readable | null = null

    const timeoutHandle = setTimeout(() => {
      timedOut = true
      controller.abort(new Error('Camera stream timeout'))
    }, cameraTimeoutMs)
    timeoutHandle.unref()

    const cleanup = (): void => {
      reply.raw.off('close', onClientClose)
      activeStreamTeardowns.delete(abortStream)
    }

    function abortStream(): void {
      clientDisconnected = true
      clearTimeout(timeoutHandle)
      cleanup()
      controller.abort(new Error('Client disconnected'))
      if (upstreamStream && !upstreamStream.destroyed)
        upstreamStream.destroy()
      if (!reply.raw.writableEnded && !reply.raw.destroyed)
        reply.raw.destroy()
    }

    function onClientClose(): void {
      if (reply.raw.writableEnded || clientDisconnected)
        return
      abortStream()
    }

    activeStreamTeardowns.add(abortStream)
    reply.raw.on('close', onClientClose)

    let upstream: Response
    try {
      upstream = await fetchImpl(streamUrl, { signal: controller.signal })
    }
    catch {
      clearTimeout(timeoutHandle)
      cleanup()
      if (clientDisconnected) {
        reply.hijack()
        return
      }
      if (timedOut)
        return reply.code(504).send({ error: 'Camera stream timed out' })
      return reply.code(502).send({ error: 'Camera stream unavailable' })
    }

    clearTimeout(timeoutHandle)

    if (clientDisconnected) {
      cleanup()
      await upstream.body?.cancel().catch(() => undefined)
      reply.hijack()
      return
    }

    if (!upstream.ok || !upstream.body) {
      cleanup()
      await upstream.body?.cancel().catch(() => undefined)
      return reply.code(502).send({ error: 'Camera stream unavailable' })
    }

    const contentType = upstream.headers.get('content-type') ?? 'video/mp4'
    reply.header('content-type', contentType)
    // no-transform + x-accel-buffering keep proxies (Cloudflare, nginx) from buffering the live stream.
    reply.header('cache-control', 'no-store, no-transform')
    reply.header('x-accel-buffering', 'no')

    const nodeStream = Readable.fromWeb(upstream.body as Parameters<typeof Readable.fromWeb>[0])
    upstreamStream = nodeStream
    nodeStream.once('close', cleanup)
    nodeStream.once('end', cleanup)
    nodeStream.once('error', cleanup)

    return reply.send(nodeStream)
  })

  // Low-latency live view: relays go2rtc's MSE websocket (fragmented MP4 over WS) to the browser.
  app.get('/api/camera/ws', { websocket: true }, (socket) => {
    const upstreamUrl = new URL('/api/ws?src=bambu', options.go2rtcUrl)
    upstreamUrl.protocol = upstreamUrl.protocol === 'https:'
      ? 'wss:'
      : 'ws:'

    const upstream = new globalThis.WebSocket(upstreamUrl)
    upstream.binaryType = 'arraybuffer'
    const pending: string[] = []
    let closed = false

    function teardown(): void {
      if (closed)
        return
      closed = true
      activeStreamTeardowns.delete(teardown)
      pending.length = 0
      try {
        upstream.close()
      }
      catch {}
      if (socket.readyState === socket.OPEN || socket.readyState === socket.CONNECTING)
        socket.close()
    }

    activeStreamTeardowns.add(teardown)

    upstream.addEventListener('open', () => {
      for (const message of pending.splice(0))
        upstream.send(message)
    })
    upstream.addEventListener('message', (event) => {
      if (closed || socket.readyState !== socket.OPEN)
        return
      if (typeof event.data === 'string')
        socket.send(event.data)
      else
        socket.send(Buffer.from(event.data as ArrayBuffer), { binary: true })
    })
    upstream.addEventListener('close', teardown)
    upstream.addEventListener('error', teardown)

    socket.on('message', (data, isBinary) => {
      // Only the text control messages (e.g. {"type":"mse"}) travel upstream.
      if (isBinary || closed)
        return
      const message = data.toString()
      if (message.length > 4096)
        return
      if (upstream.readyState === upstream.OPEN)
        upstream.send(message)
      else
        pending.push(message)
    })
    socket.on('close', teardown)
    socket.on('error', teardown)
  })

  app.get('/api/camera/snapshot.jpg', async (_request, reply) => {
    const snapshotUrl = new URL('/api/frame.jpeg?src=bambu', options.go2rtcUrl)
    const controller = new AbortController()
    let timedOut = false
    let clientDisconnected = false

    const timeoutHandle = setTimeout(() => {
      timedOut = true
      controller.abort(new Error('Camera snapshot timeout'))
    }, cameraTimeoutMs)
    timeoutHandle.unref()

    const cleanup = (): void => {
      reply.raw.off('close', onClientClose)
      activeStreamTeardowns.delete(abortSnapshot)
    }

    function abortSnapshot(): void {
      clientDisconnected = true
      clearTimeout(timeoutHandle)
      cleanup()
      controller.abort(new Error('Client disconnected'))
      if (!reply.raw.writableEnded && !reply.raw.destroyed)
        reply.raw.destroy()
    }

    function onClientClose(): void {
      if (reply.raw.writableEnded || clientDisconnected)
        return
      abortSnapshot()
    }

    activeStreamTeardowns.add(abortSnapshot)
    reply.raw.on('close', onClientClose)

    try {
      const upstream = await fetchImpl(snapshotUrl, { signal: controller.signal })
      if (clientDisconnected) {
        await upstream.body?.cancel().catch(() => undefined)
        reply.hijack()
        return
      }
      if (!upstream.ok) {
        await upstream.body?.cancel().catch(() => undefined)
        return reply.code(502).send({ error: 'Camera snapshot unavailable' })
      }

      const imageBuffer = Buffer.from(await upstream.arrayBuffer())
      if (clientDisconnected) {
        reply.hijack()
        return
      }

      const contentType = upstream.headers.get('content-type') ?? 'image/jpeg'
      reply.header('content-type', contentType)
      reply.header('cache-control', 'no-store')
      return reply.send(imageBuffer)
    }
    catch {
      if (clientDisconnected) {
        reply.hijack()
        return
      }
      if (timedOut)
        return reply.code(504).send({ error: 'Camera snapshot timed out' })
      return reply.code(502).send({ error: 'Camera snapshot unavailable' })
    }
    finally {
      clearTimeout(timeoutHandle)
      cleanup()
    }
  })

  const pushEndpointBodySchema = z.object({
    endpoint: z.string().url().max(2048),
  })

  const pushSubscribeBodySchema = z.object({
    subscription: webPushSubscriptionSchema,
    preferences: pushPreferencesSchema.partial().optional(),
  })

  const pushPreferencesUpdateBodySchema = z.object({
    endpoint: z.string().url().max(2048),
    preferences: pushPreferencesPatchSchema,
  })

  app.get('/api/push/config', async () => {
    const publicKey = await pushService.getPublicKey()
    return {
      supported: true,
      publicKey,
    }
  })

  app.post('/api/push/status', async (request, reply) => {
    const parsed = pushEndpointBodySchema.safeParse(request.body)
    if (!parsed.success)
      return reply.code(400).send({ error: 'Invalid push endpoint' })

    const preferences = pushService.getSubscriptionPreferences(parsed.data.endpoint)
    return {
      subscribed: preferences !== null,
      preferences,
    }
  })

  app.post('/api/push/subscribe', async (request, reply) => {
    const parsed = pushSubscribeBodySchema.safeParse(request.body)
    if (!parsed.success)
      return reply.code(400).send({ error: 'Invalid push subscription payload' })

    const record = await pushService.subscribe(
      parsed.data.subscription,
      parsed.data.preferences,
    )
    return {
      ok: true,
      preferences: record.preferences,
    }
  })

  app.patch('/api/push/preferences', async (request, reply) => {
    const parsed = pushPreferencesUpdateBodySchema.safeParse(request.body)
    if (!parsed.success)
      return reply.code(400).send({ error: 'Invalid push preferences payload' })

    const updated = await pushService.updatePreferences(
      parsed.data.endpoint,
      parsed.data.preferences,
    )
    if (!updated)
      return reply.code(404).send({ error: 'Push subscription not found' })

    return {
      ok: true,
      preferences: updated.preferences,
    }
  })

  app.post('/api/push/unsubscribe', async (request, reply) => {
    const parsed = pushEndpointBodySchema.safeParse(request.body)
    if (!parsed.success)
      return reply.code(400).send({ error: 'Invalid push endpoint' })

    const removed = await pushService.unsubscribe(parsed.data.endpoint)
    return { ok: true, removed }
  })

  app.post('/api/push/test', async (request, reply) => {
    const parsed = pushEndpointBodySchema.safeParse(request.body)
    if (!parsed.success)
      return reply.code(400).send({ error: 'Invalid push endpoint' })

    const result = await pushService.sendTest(parsed.data.endpoint)
    if (!result.ok) {
      if (result.reason === 'not_found')
        return reply.code(404).send({ error: 'Push subscription not found' })
      if (result.reason === 'expired')
        return reply.code(410).send({ error: 'Push subscription expired' })
      return reply.code(502).send({ error: 'Failed to send test push notification' })
    }

    return { ok: true }
  })

  app.get('/ws', { websocket: true }, (socket) => {
    sockets.add(socket)
    socketAlive.set(socket, true)

    socket.on('pong', () => {
      if (sockets.has(socket))
        socketAlive.set(socket, true)
    })

    socket.on('close', () => {
      cleanupSocket(socket)
    })

    socket.on('error', () => {
      cleanupSocket(socket)
    })

    safeSend(socket, JSON.stringify({
      type: 'state',
      data: options.bridge.getState(),
      meta: {
        readOnly,
        mock,
      },
    }))
  })

  if (options.publicDir && existsSync(options.publicDir)) {
    await app.register(fastifyStatic, {
      root: options.publicDir,
      prefix: '/',
    })

    app.setNotFoundHandler((request, reply) => {
      const pathname = request.url.split('?')[0] ?? request.url
      const isReservedPath = /^\/(?:api|ws|assets)(?:\/|$)/.test(pathname)
      if ((request.method !== 'GET' && request.method !== 'HEAD') || isReservedPath)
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
  const { bridge, storage } = createPrinterClients(env)

  const defaultPublicDir = path.resolve(currentDir, '../public')
  const defaultDataDir = path.resolve(currentDir, '../data')
  const pushService = new PushService({
    dataDir: env.DATA_DIR ?? defaultDataDir,
    vapidPublicKey: env.VAPID_PUBLIC_KEY,
    vapidPrivateKey: env.VAPID_PRIVATE_KEY,
    vapidSubject: env.VAPID_SUBJECT,
  })

  const app = await buildServer({
    bridge,
    storage,
    push: pushService,
    go2rtcUrl: env.GO2RTC_URL,
    slicerUrl: env.SLICER_URL,
    publicDir: env.PUBLIC_DIR ?? defaultPublicDir,
    logger: true,
    readOnly: env.BAMBU_READ_ONLY,
    mock: env.BAMBU_MOCK,
  })

  registerShutdownHandlers(app, bridge)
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
