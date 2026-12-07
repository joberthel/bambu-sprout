import type { FastifyInstance } from 'fastify'
import type { SlicerExecutor } from './runner.js'
import { Buffer } from 'node:buffer'
import { existsSync } from 'node:fs'
import path from 'node:path'
import process from 'node:process'
import { fileURLToPath } from 'node:url'
import Fastify from 'fastify'
import { z } from 'zod'
import { inspectModelBuffer } from './archive.js'
import { loadProfileCatalog } from './profiles.js'
import { resolveBambuStudioBinary, SliceJobManager } from './runner.js'

const VALID_MODEL_EXT = /\.(?:stl|3mf|obj|step|stp)$/i
const HEX_COLOR_RE = /^#?[0-9a-f]{6}(?:[0-9a-f]{2})?$/i

export const sliceOverridesSchema = z.object({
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

export const plateObjectSchema = z.object({
  fileIndex: z.number().int().min(0).max(100),
  copies: z.number().int().min(1).max(50).default(1),
  rotationX: z.number().min(-360).max(360).default(0),
  rotationY: z.number().min(-360).max(360).default(0),
  rotationZ: z.number().min(-360).max(360).default(0),
})

export const sliceJobConfigSchema = z.object({
  filename: z.string().min(1).max(255).refine(name => VALID_MODEL_EXT.test(name), {
    message: 'Model file must be .stl, .3mf, .obj, .step, or .stp',
  }),
  machineId: z.string().min(1).max(200).optional(),
  processId: z.string().min(1).max(200).optional(),
  nozzleDiameter: z.string().min(1).max(16).optional(),
  plateNumber: z.number().int().min(1).max(32).optional(),
  filaments: z.array(z.object({
    profileId: z.string().min(1).max(200),
    colorHex: z.string().regex(HEX_COLOR_RE).optional(),
  })).min(1).max(16),
  overrides: sliceOverridesSchema.default({}),
  plateObjects: z.array(plateObjectSchema).max(100).optional(),
})

export interface SlicerServerOptions {
  profilesDir?: string
  executor?: SlicerExecutor
  logger?: boolean
  maxModelBytes?: number
}

const DEFAULT_MAX_MODEL_BYTES = 256 * 1024 * 1024

export async function buildSlicerServer(options: SlicerServerOptions = {}): Promise<{
  app: FastifyInstance
  manager: SliceJobManager
}> {
  const catalog = await loadProfileCatalog(options.profilesDir)
  const manager = new SliceJobManager({
    catalog,
    executor: options.executor,
  })
  const maxModelBytes = options.maxModelBytes ?? DEFAULT_MAX_MODEL_BYTES

  const app = Fastify({
    logger: options.logger ?? false,
    bodyLimit: maxModelBytes,
  })

  app.addContentTypeParser(
    'application/octet-stream',
    { parseAs: 'buffer' },
    (_request, body, done) => {
      done(null, body)
    },
  )

  app.addContentTypeParser(
    'multipart/form-data',
    { parseAs: 'buffer' },
    (_request, body, done) => {
      done(null, body)
    },
  )

  app.addHook('onClose', async () => {
    await manager.dispose()
  })

  app.get('/health', async () => {
    const binary = resolveBambuStudioBinary()
    return {
      status: 'ok',
      profileSource: catalog.source,
      binaryAvailable: existsSync(binary),
    }
  })

  app.get('/profiles', async () => ({
    source: catalog.source,
    machines: catalog.machines,
    processes: catalog.processes,
    filaments: catalog.filaments,
  }))

  app.post('/inspect', async (request, reply) => {
    const query = request.query as { filename?: string }
    const filename = (query.filename ?? '').trim()
    if (!filename || !VALID_MODEL_EXT.test(filename))
      return reply.code(400).send({ error: 'Invalid or unsupported model filename' })

    if (!Buffer.isBuffer(request.body) || request.body.length === 0)
      return reply.code(400).send({ error: 'Model binary body is required' })

    return inspectModelBuffer(filename, new Uint8Array(request.body))
  })

  app.post('/jobs', async (request, reply) => {
    const rawHeader = request.headers['x-slice-config']
    const configText = Array.isArray(rawHeader)
      ? rawHeader[0]
      : rawHeader

    if (!configText)
      return reply.code(400).send({ error: 'Missing x-slice-config header' })

    let parsedJson: unknown
    try {
      parsedJson = JSON.parse(configText)
    }
    catch {
      return reply.code(400).send({ error: 'Invalid x-slice-config JSON' })
    }

    const parsedConfig = sliceJobConfigSchema.safeParse(parsedJson)
    if (!parsedConfig.success) {
      return reply.code(400).send({
        error: 'Invalid slice configuration',
        details: parsedConfig.error.flatten(),
      })
    }

    if (!Buffer.isBuffer(request.body) || request.body.length === 0)
      return reply.code(400).send({ error: 'Model binary body is required' })

    const config = parsedConfig.data
    const job = await manager.createJob({
      filename: config.filename,
      modelBuffer: new Uint8Array(request.body),
      machineId: config.machineId,
      processId: config.processId,
      nozzleDiameter: config.nozzleDiameter,
      plateNumber: config.plateNumber,
      filaments: config.filaments,
      overrides: config.overrides,
      plateObjects: config.plateObjects,
    })

    return reply.code(202).send(job)
  })

  app.post('/slice', async (request, reply) => {
    const contentType = String(request.headers['content-type'] ?? '')

    if (contentType.startsWith('multipart/form-data')) {
      if (!Buffer.isBuffer(request.body) || request.body.length === 0)
        return reply.code(400).send({ error: 'Multipart body is required' })

      let formData: FormData
      try {
        formData = await new Response(new Uint8Array(request.body), {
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
      const uploadedFiles: Array<{ filename: string, modelBuffer: Uint8Array }> = []
      for (const entry of rawEntries) {
        if (typeof entry === 'string')
          continue
        const name = entry.name || 'model.stl'
        if (!VALID_MODEL_EXT.test(name))
          return reply.code(400).send({ error: `Unsupported model file extension: ${name}` })
        const ab = await entry.arrayBuffer()
        if (ab.byteLength === 0)
          return reply.code(400).send({ error: `Uploaded model file is empty: ${name}` })
        uploadedFiles.push({
          filename: name,
          modelBuffer: new Uint8Array(ab),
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
        const defaultFilament = catalog.filaments[0]?.id ?? 'Bambu PLA Basic @BBL P2S'
        baseConfig.filaments = [
          { profileId: defaultFilament },
        ]
      }

      const parsedConfig = sliceJobConfigSchema.safeParse(baseConfig)
      if (!parsedConfig.success) {
        return reply.code(400).send({
          error: 'Invalid slice configuration',
          details: parsedConfig.error.flatten(),
        })
      }

      const config = parsedConfig.data
      if (config.plateObjects) {
        for (const obj of config.plateObjects) {
          if (obj.fileIndex < 0 || obj.fileIndex >= uploadedFiles.length) {
            return reply.code(400).send({
              error: `plateObjects fileIndex ${obj.fileIndex} out of range (0..${uploadedFiles.length - 1})`,
            })
          }
        }
      }

      const job = await manager.createJob({
        filename: config.filename,
        modelBuffer: uploadedFiles[0]!.modelBuffer,
        files: uploadedFiles,
        plateObjects: config.plateObjects,
        machineId: config.machineId,
        processId: config.processId,
        nozzleDiameter: config.nozzleDiameter,
        plateNumber: config.plateNumber,
        filaments: config.filaments,
        overrides: config.overrides,
      })

      return reply.code(202).send(job)
    }

    // Backwards-compatible application/octet-stream fallback
    const rawHeader = request.headers['x-slice-config']
    const configText = Array.isArray(rawHeader)
      ? rawHeader[0]
      : rawHeader
    if (!configText)
      return reply.code(400).send({ error: 'Missing x-slice-config header' })

    let parsedJson: unknown
    try {
      parsedJson = JSON.parse(configText)
    }
    catch {
      return reply.code(400).send({ error: 'Invalid x-slice-config JSON' })
    }

    const parsedConfig = sliceJobConfigSchema.safeParse(parsedJson)
    if (!parsedConfig.success) {
      return reply.code(400).send({
        error: 'Invalid slice configuration',
        details: parsedConfig.error.flatten(),
      })
    }

    if (!Buffer.isBuffer(request.body) || request.body.length === 0)
      return reply.code(400).send({ error: 'Model binary body is required' })

    const config = parsedConfig.data
    const job = await manager.createJob({
      filename: config.filename,
      modelBuffer: new Uint8Array(request.body),
      plateObjects: config.plateObjects,
      machineId: config.machineId,
      processId: config.processId,
      nozzleDiameter: config.nozzleDiameter,
      plateNumber: config.plateNumber,
      filaments: config.filaments,
      overrides: config.overrides,
    })

    return reply.code(202).send(job)
  })

  app.get('/jobs/:id', async (request, reply) => {
    const { id } = request.params as { id: string }
    const job = manager.getJob(id)
    if (!job)
      return reply.code(404).send({ error: 'Slice job not found' })
    return job
  })

  app.get('/jobs/:id/gcode', async (request, reply) => {
    const { id } = request.params as { id: string }
    const job = manager.getJob(id)
    if (!job)
      return reply.code(404).send({ error: 'Slice job not found' })
    if (job.status !== 'completed')
      return reply.code(409).send({ error: `Slice job is ${job.status}` })

    const gcode = await manager.readJobGcode(id)
    if (!gcode)
      return reply.code(404).send({ error: 'G-code artifact not found' })

    reply.header('content-type', 'text/plain; charset=utf-8')
    return reply.send(gcode)
  })

  app.get('/jobs/:id/thumbnail', async (request, reply) => {
    const { id } = request.params as { id: string }
    const job = manager.getJob(id)
    if (!job)
      return reply.code(404).send({ error: 'Slice job not found' })
    if (job.status !== 'completed')
      return reply.code(409).send({ error: `Slice job is ${job.status}` })

    const png = await manager.readJobThumbnail(id)
    if (!png)
      return reply.code(404).send({ error: 'Thumbnail not available' })

    reply.header('content-type', 'image/png')
    return reply.send(png)
  })

  app.get('/jobs/:id/file', async (request, reply) => {
    const { id } = request.params as { id: string }
    const job = manager.getJob(id)
    if (!job)
      return reply.code(404).send({ error: 'Slice job not found' })
    if (job.status !== 'completed')
      return reply.code(409).send({ error: `Slice job is ${job.status}` })

    const archive = await manager.readJobArchive(id)
    if (!archive)
      return reply.code(404).send({ error: 'Sliced 3MF file not found' })

    reply.header('content-type', 'application/octet-stream')
    reply.header('content-disposition', `attachment; filename="${archive.filename}"`)
    return reply.send(archive.buffer)
  })

  return { app, manager }
}

/* v8 ignore start */
async function start(): Promise<void> {
  const port = Number(process.env.PORT || 3002)
  const host = process.env.HOST || '0.0.0.0'
  const { app } = await buildSlicerServer({ logger: true })
  await app.listen({ port, host })
}

const isEntrypoint = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)
if (isEntrypoint) {
  start().catch((error: unknown) => {
    console.error(error)
    process.exit(1)
  })
}
/* v8 ignore stop */
