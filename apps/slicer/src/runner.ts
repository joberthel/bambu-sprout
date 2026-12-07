import type { Buffer } from 'node:buffer'
import type { ExtractedSlicedArtifacts, SliceMetadataSummary } from './archive.js'
import type { FilamentSlotInput, ProfileCatalog, SliceOverrides } from './profiles.js'
import { spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { existsSync } from 'node:fs'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import { extractSlicedArtifacts } from './archive.js'
import {
  pickDefaultMachineId,
  pickDefaultProcessId,
  writeResolvedSliceConfigFiles,
} from './profiles.js'

export type SliceJobStatus = 'queued' | 'slicing' | 'completed' | 'failed'

export interface PlateObjectInput {
  fileIndex: number
  copies: number
  rotationX: number
  rotationY: number
  rotationZ: number
}

export interface SliceJobFileInput {
  filename: string
  modelBuffer: Uint8Array
}

export interface SliceJobInput {
  filename: string
  modelBuffer: Uint8Array
  files?: SliceJobFileInput[]
  plateObjects?: PlateObjectInput[]
  machineId?: string
  processId?: string
  nozzleDiameter?: string
  plateNumber?: number
  filaments: FilamentSlotInput[]
  overrides: SliceOverrides
}

export interface SliceJobRecord {
  id: string
  filename: string
  outputFilename: string
  status: SliceJobStatus
  createdAt: string
  startedAt: string | null
  completedAt: string | null
  plateNumber: number
  summary: SliceMetadataSummary | null
  error: string | null
  hasThumbnail: boolean
  outputSizeBytes: number | null
  workDir: string
  outputPath: string | null
  gcodePath: string | null
  thumbnailPath: string | null
}

export interface SliceJobPublicView {
  id: string
  filename: string
  outputFilename: string
  status: SliceJobStatus
  createdAt: string
  startedAt: string | null
  completedAt: string | null
  plateNumber: number
  summary: SliceMetadataSummary | null
  error: string | null
  hasThumbnail: boolean
  outputSizeBytes: number | null
}

export interface SlicerExecArgs {
  workDir: string
  inputPath: string
  inputPaths: string[]
  arrange: boolean
  plateObjects?: PlateObjectInput[]
  outputPath: string
  machinePath: string
  processPath: string
  filamentPaths: string[]
  plateNumber: number
  timeoutMs: number
}

export type SlicerExecutor = (args: SlicerExecArgs) => Promise<void>

export interface SliceJobManagerOptions {
  catalog: ProfileCatalog
  executor?: SlicerExecutor
  timeoutMs?: number
  jobTtlMs?: number
  maxRetainedJobs?: number
}

const DEFAULT_SLICE_TIMEOUT_MS = 10 * 60 * 1000
const DEFAULT_JOB_TTL_MS = 60 * 60 * 1000
const DEFAULT_MAX_RETAINED_JOBS = 20

function toPublicView(job: SliceJobRecord): SliceJobPublicView {
  return {
    id: job.id,
    filename: job.filename,
    outputFilename: job.outputFilename,
    status: job.status,
    createdAt: job.createdAt,
    startedAt: job.startedAt,
    completedAt: job.completedAt,
    plateNumber: job.plateNumber,
    summary: job.summary,
    error: job.error,
    hasThumbnail: job.hasThumbnail,
    outputSizeBytes: job.outputSizeBytes,
  }
}

function sanitizeModelPart(value: string): string {
  return value
    .replace(/[^\w.-]+/g, '_')
    .replace(/^_+|_+$/g, '')
}

export function buildOutputGcode3mfFilename(inputFilename: string): string {
  const base = sanitizeModelPart(
    path.basename(inputFilename).replace(/\.(?:gcode\.3mf|3mf|stl|obj|step|stp)$/i, ''),
  )
  const safeBase = base.length > 0
    ? base.slice(0, 120)
    : 'model'
  return `${safeBase}.gcode.3mf`
}

export function resolveBambuStudioBinary(): string {
  const candidates = [
    process.env.BAMBU_STUDIO_BIN,
    '/opt/bambu-studio/AppRun',
    '/opt/squashfs-root/AppRun',
    '/usr/local/bin/bambu-studio',
  ].filter((value): value is string => Boolean(value && value.trim().length > 0))

  return candidates.find(candidate => existsSync(candidate)) ?? candidates[0] ?? 'bambu-studio'
}

export function createCliSlicerExecutor(): SlicerExecutor {
  return async (args: SlicerExecArgs): Promise<void> => {
    const binary = resolveBambuStudioBinary()
    const useXvfb = process.env.BAMBU_USE_XVFB !== 'false'

    const inputArgs = args.inputPaths.length > 0
      ? args.inputPaths
      : [args.inputPath]

    const cliArgs = [
      '--load-settings',
      `${args.machinePath};${args.processPath}`,
      ...(args.filamentPaths.length > 0
        ? [
            '--load-filaments',
            args.filamentPaths.join(';'),
          ]
        : []),
      ...(args.arrange || inputArgs.length > 1
        ? ['--arrange', '1']
        : []),
      '--slice',
      '0',
      '--outputdir',
      path.dirname(args.outputPath),
      '--export-3mf',
      path.basename(args.outputPath),
      ...inputArgs,
    ]

    const xdgRuntimeDir = path.join(args.workDir, '.xdg-runtime')
    await mkdir(xdgRuntimeDir, { recursive: true, mode: 0o700 })

    const command = useXvfb
      ? 'xvfb-run'
      : binary
    const commandArgs = useXvfb
      ? [
          '-a',
          '-s',
          '-screen 0 1280x800x24',
          binary,
          ...cliArgs,
        ]
      : cliArgs

    await new Promise<void>((resolve, reject) => {
      const child = spawn(command, commandArgs, {
        cwd: args.workDir,
        env: {
          ...process.env,
          HOME: args.workDir,
          XDG_CONFIG_HOME: path.join(args.workDir, '.config'),
          XDG_DATA_HOME: path.join(args.workDir, '.local', 'share'),
          XDG_RUNTIME_DIR: xdgRuntimeDir,
          GDK_BACKEND: 'x11',
          LIBGL_ALWAYS_SOFTWARE: '1',
        },
        stdio: ['ignore', 'pipe', 'pipe'],
      })

      let stderr = ''
      let stdout = ''
      let settled = false

      const timer = setTimeout(() => {
        if (settled)
          return
        settled = true
        child.kill('SIGKILL')
        reject(new Error(`Slicing timed out after ${Math.round(args.timeoutMs / 1000)}s`))
      }, args.timeoutMs)
      timer.unref()

      child.stdout.on('data', (chunk: Buffer | string) => {
        if (stdout.length < 16_384)
          stdout += chunk.toString()
      })
      child.stderr.on('data', (chunk: Buffer | string) => {
        if (stderr.length < 16_384)
          stderr += chunk.toString()
      })

      child.on('error', (err) => {
        if (settled)
          return
        settled = true
        clearTimeout(timer)
        reject(new Error(`Failed to start Bambu Studio CLI (${command}): ${err.message}`))
      })

      child.on('close', (code) => {
        if (settled)
          return
        settled = true
        clearTimeout(timer)
        if (code !== 0) {
          const detail = (stderr || stdout).trim().split(/\r?\n/).slice(-5).join(' ')
          reject(new Error(`Bambu Studio exited with code ${code}${detail
            ? `: ${detail}`
            : ''}`))
          return
        }
        if (!existsSync(args.outputPath)) {
          reject(new Error('Bambu Studio completed without producing an output .3mf file'))
          return
        }
        resolve()
      })
    })
  }
}

export class SliceJobManager {
  private readonly catalog: ProfileCatalog
  private readonly executor: SlicerExecutor
  private readonly timeoutMs: number
  private readonly jobTtlMs: number
  private readonly maxRetainedJobs: number
  private readonly jobs = new Map<string, SliceJobRecord>()
  private readonly queue: Array<() => Promise<void>> = []
  private running = false

  constructor(options: SliceJobManagerOptions) {
    this.catalog = options.catalog
    this.executor = options.executor ?? createCliSlicerExecutor()
    this.timeoutMs = options.timeoutMs ?? DEFAULT_SLICE_TIMEOUT_MS
    this.jobTtlMs = options.jobTtlMs ?? DEFAULT_JOB_TTL_MS
    this.maxRetainedJobs = options.maxRetainedJobs ?? DEFAULT_MAX_RETAINED_JOBS
  }

  getCatalog(): ProfileCatalog {
    return this.catalog
  }

  async createJob(input: SliceJobInput): Promise<SliceJobPublicView> {
    await this.pruneExpiredJobs()

    const id = randomUUID()
    const workDir = await mkdtemp(path.join(os.tmpdir(), 'bambu-sprout-slice-'))
    const sourceFiles: SliceJobFileInput[] = input.files && input.files.length > 0
      ? input.files
      : [
          { filename: input.filename, modelBuffer: input.modelBuffer },
        ]

    const writtenPaths: string[] = []
    for (let index = 0; index < sourceFiles.length; index += 1) {
      const sourceFile = sourceFiles[index]!
      const safeName = sanitizeModelPart(path.basename(sourceFile.filename)) || `model_${index}.stl`
      const diskName = sourceFiles.length > 1
        ? `${index}_${safeName}`
        : safeName
      const filePath = path.join(workDir, diskName)
      await writeFile(filePath, sourceFile.modelBuffer)
      writtenPaths.push(filePath)
    }

    const inputPaths: string[] = []
    if (input.plateObjects && input.plateObjects.length > 0) {
      for (const obj of input.plateObjects) {
        const targetPath = writtenPaths[obj.fileIndex]
        if (!targetPath)
          continue
        const copies = Math.max(1, Math.min(50, Math.round(obj.copies || 1)))
        for (let copy = 0; copy < copies; copy += 1)
          inputPaths.push(targetPath)
      }
    }
    if (inputPaths.length === 0)
      inputPaths.push(...writtenPaths)

    const inputPath = inputPaths[0]!
    const outputFilename = buildOutputGcode3mfFilename(input.filename)
    const outputDir = path.join(workDir, 'out')
    const outputPath = path.join(outputDir, outputFilename)
    const plateNumber = input.plateNumber ?? 1

    const job: SliceJobRecord = {
      id,
      filename: input.filename,
      outputFilename,
      status: 'queued',
      createdAt: new Date().toISOString(),
      startedAt: null,
      completedAt: null,
      plateNumber,
      summary: null,
      error: null,
      hasThumbnail: false,
      outputSizeBytes: null,
      workDir,
      outputPath: null,
      gcodePath: null,
      thumbnailPath: null,
    }
    this.jobs.set(id, job)

    const machineId = input.machineId ?? pickDefaultMachineId(this.catalog, input.nozzleDiameter)
    const processId = input.processId ?? pickDefaultProcessId(this.catalog, machineId)
    const filaments = input.filaments.length > 0
      ? input.filaments
      : [
          { profileId: this.catalog.filaments[0]!.id },
        ]

    this.enqueue(async () => {
      job.status = 'slicing'
      job.startedAt = new Date().toISOString()

      try {
        const { mkdir } = await import('node:fs/promises')
        await mkdir(outputDir, { recursive: true })
        const configPaths = await writeResolvedSliceConfigFiles({
          workDir,
          catalog: this.catalog,
          machineId,
          processId,
          filaments,
          overrides: input.overrides,
        })

        await this.executor({
          workDir,
          inputPath,
          inputPaths,
          arrange: inputPaths.length > 1 || Boolean(input.plateObjects && input.plateObjects.length > 0),
          plateObjects: input.plateObjects,
          outputPath,
          machinePath: configPaths.machinePath,
          processPath: configPaths.processPath,
          filamentPaths: configPaths.filamentPaths,
          plateNumber,
          timeoutMs: this.timeoutMs,
        })

        const archiveBytes = new Uint8Array(await readFile(outputPath))
        const extracted: ExtractedSlicedArtifacts = extractSlicedArtifacts(archiveBytes, plateNumber)

        const gcodePath = path.join(workDir, 'plate.gcode')
        await writeFile(gcodePath, extracted.gcode, 'utf8')

        let thumbnailPath: string | null = null
        if (extracted.thumbnailPng && extracted.thumbnailPng.length > 0) {
          thumbnailPath = path.join(workDir, 'plate.png')
          await writeFile(thumbnailPath, extracted.thumbnailPng)
        }

        job.outputPath = outputPath
        job.gcodePath = gcodePath
        job.thumbnailPath = thumbnailPath
        job.hasThumbnail = thumbnailPath !== null
        job.outputSizeBytes = archiveBytes.byteLength
        job.summary = extracted.summary
        job.status = 'completed'
        job.completedAt = new Date().toISOString()
      }
      catch (err) {
        job.status = 'failed'
        job.completedAt = new Date().toISOString()
        job.error = err instanceof Error
          ? err.message
          : 'Unknown slicing failure'
      }
    })

    return toPublicView(job)
  }

  getJob(id: string): SliceJobPublicView | null {
    const job = this.jobs.get(id)
    return job
      ? toPublicView(job)
      : null
  }

  async readJobGcode(id: string): Promise<string | null> {
    const job = this.jobs.get(id)
    if (!job || job.status !== 'completed' || !job.gcodePath)
      return null
    return readFile(job.gcodePath, 'utf8')
  }

  async readJobThumbnail(id: string): Promise<Buffer | null> {
    const job = this.jobs.get(id)
    if (!job || job.status !== 'completed' || !job.thumbnailPath)
      return null
    return readFile(job.thumbnailPath)
  }

  async readJobArchive(id: string): Promise<{ filename: string, buffer: Buffer } | null> {
    const job = this.jobs.get(id)
    if (!job || job.status !== 'completed' || !job.outputPath)
      return null
    const buffer = await readFile(job.outputPath)
    return {
      filename: job.outputFilename,
      buffer,
    }
  }

  async dispose(): Promise<void> {
    const dirs = [
      ...this.jobs.values(),
    ].map(job => job.workDir)
    this.jobs.clear()
    this.queue.length = 0
    await Promise.all(dirs.map(dir => rm(dir, { recursive: true, force: true }).catch(() => undefined)))
  }

  private enqueue(task: () => Promise<void>): void {
    this.queue.push(task)
    if (!this.running)
      void this.drainQueue()
  }

  private async drainQueue(): Promise<void> {
    this.running = true
    try {
      while (this.queue.length > 0) {
        const next = this.queue.shift()
        if (next)
          await next()
      }
    }
    finally {
      this.running = false
    }
  }

  private async pruneExpiredJobs(): Promise<void> {
    const now = Date.now()
    for (const [id, job] of this.jobs.entries()) {
      if (job.status === 'queued' || job.status === 'slicing')
        continue
      const age = now - Date.parse(job.createdAt)
      if (age > this.jobTtlMs) {
        this.jobs.delete(id)
        await rm(job.workDir, { recursive: true, force: true }).catch(() => undefined)
      }
    }

    while (this.jobs.size >= this.maxRetainedJobs) {
      const oldest = [
        ...this.jobs.values(),
      ].find(
        job => job.status !== 'queued' && job.status !== 'slicing',
      )
      if (!oldest)
        break
      this.jobs.delete(oldest.id)
      await rm(oldest.workDir, { recursive: true, force: true }).catch(() => undefined)
    }
  }
}
