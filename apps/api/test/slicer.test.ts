import { Buffer } from 'node:buffer'
import { EventEmitter } from 'node:events'
import { strToU8, zipSync } from 'fflate'
import { describe, expect, it, vi } from 'vitest'
import { parseEnv } from '../src/env.js'
import { MockBambuBridge, MockStorageClient } from '../src/mock.js'
import { createInitialPrinterState } from '../src/mqtt.js'
import { buildServer } from '../src/server.js'
import {
  findBestFilamentProfile,
  HttpSlicerClient,
  matchPrinterFilamentsToProfiles,
  MockSlicerClient,
} from '../src/slicer.js'

function createIdleConnectedBridge() {
  return new MockBambuBridge({
    initialState: {
      connected: true,
      gcodeState: 'IDLE',
      progressPercent: 0,
      remainingMinutes: 0,
    },
  })
}

function createStubBridge(connected = true, gcodeState: 'IDLE' | 'RUNNING' = 'IDLE') {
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

describe('slicer client & API routes', () => {
  it('parses optional SLICER_URL in env', () => {
    const live = parseEnv({
      BAMBU_IP: '192.168.1.50',
      BAMBU_SERIAL: '01P00A123456789',
      BAMBU_ACCESS_CODE: '12345678',
      SLICER_URL: 'http://bambu-slicer:3002',
    })
    expect(live.SLICER_URL).toBe('http://bambu-slicer:3002')

    const blank = parseEnv({
      BAMBU_MOCK: 'true',
      SLICER_URL: '   ',
    })
    expect(blank.SLICER_URL).toBeUndefined()
  })

  it('matches AMS 2 Pro trays and external spool to Bambu Studio filament profiles', async () => {
    const mockSlicer = new MockSlicerClient()
    const profiles = await mockSlicer.getProfiles()
    const bridge = createIdleConnectedBridge()
    const state = bridge.getState()

    const matched = matchPrinterFilamentsToProfiles(state, profiles.filaments)
    expect(matched.map(item => item.slotCode)).toEqual(['A1', 'A2', 'A3', 'A4', 'EXT'])
    expect(matched[0]?.matchedProfileId).toBe('Bambu PLA Basic @BBL P2S')
    expect(matched[1]?.matchedProfileId).toBe('Bambu PLA Matte @BBL P2S')
    expect(matched[2]?.matchedProfileId).toBe('Bambu PETG HF @BBL P2S')
    expect(matched[3]?.matchedProfileId).toBe('Bambu PLA Silk @BBL P2S')
    expect(matched[4]?.matchedProfileId).toBe('Generic TPU @BBL P2S')

    expect(findBestFilamentProfile({ trayType: 'ABS' }, profiles.filaments)?.id).toBe('Bambu ABS @BBL P2S')
    expect(findBestFilamentProfile({ traySubBrands: 'Generic PETG' }, profiles.filaments)?.id).toBe('Generic PETG @BBL P2S')
    expect(findBestFilamentProfile({ trayType: 'UNKNOWN' }, profiles.filaments)?.id).toBe(profiles.filaments[0]?.id)
    expect(findBestFilamentProfile({ trayType: 'PLA' }, [])).toBeNull()
  })

  it('supports mock slicing, G-code preview, multi-material 3MF inspection, and print upload', async () => {
    const bridge = createIdleConnectedBridge()
    const storage = new MockStorageClient()
    const app = await buildServer({
      bridge,
      storage,
      go2rtcUrl: 'http://127.0.0.1:1984',
      mock: true,
    })

    const profilesRes = await app.inject({ method: 'GET', url: '/api/slicer/profiles' })
    expect(profilesRes.statusCode).toBe(200)
    const profilesPayload = profilesRes.json()
    expect(profilesPayload.available).toBe(true)
    expect(profilesPayload.amsFilaments.length).toBeGreaterThanOrEqual(4)

    const multi3mf = zipSync({
      'Metadata/model_settings.config': strToU8(`
        <config>
          <object id="1">
            <part id="1"><metadata key="extruder" value="1" /></part>
            <part id="2"><metadata key="extruder" value="2" /></part>
          </object>
        </config>
      `),
    })

    const inspectRes = await app.inject({
      method: 'POST',
      url: '/api/slicer/inspect?filename=multi.3mf',
      headers: { 'content-type': 'application/octet-stream' },
      payload: Buffer.from(multi3mf),
    })
    expect(inspectRes.statusCode).toBe(200)
    expect(inspectRes.json().isMultiMaterial).toBe(true)
    expect(inspectRes.json().filamentSlots).toHaveLength(2)

    const sliceRes = await app.inject({
      method: 'POST',
      url: '/api/slicer/jobs',
      headers: {
        'content-type': 'application/octet-stream',
        'x-slice-config': JSON.stringify({
          filename: 'multi.3mf',
          filaments: [
            { profileId: 'Bambu PLA Basic @BBL P2S', colorHex: '#00AE42', amsSlotIndex: 0 },
            { profileId: 'Bambu PLA Matte @BBL P2S', colorHex: '#FFFFFF', amsSlotIndex: 1 },
          ],
          overrides: {
            brimType: 'outer_only',
            brimWidth: 6,
            layerHeight: 0.16,
            infillDensity: 25,
            wallLoops: 4,
            supportEnabled: true,
            supportType: 'tree(auto)',
            supportFilamentSlot: 2,
          },
        }),
      },
      payload: Buffer.from(multi3mf),
    })
    expect(sliceRes.statusCode).toBe(202)
    const job = sliceRes.json()
    expect(job.status).toBe('completed')
    expect(job.summary.layerCount).toBeGreaterThan(10)
    expect(job.summary.filaments).toHaveLength(2)

    const statusRes = await app.inject({ method: 'GET', url: `/api/slicer/jobs/${job.id}` })
    expect(statusRes.statusCode).toBe(200)
    expect(statusRes.json().id).toBe(job.id)

    const gcodeRes = await app.inject({ method: 'GET', url: `/api/slicer/jobs/${job.id}/gcode` })
    expect(gcodeRes.statusCode).toBe(200)
    expect(gcodeRes.body).toContain('M620 S1A')
    expect(gcodeRes.body).toContain('; FEATURE: Brim')
    expect(gcodeRes.body).toContain('; FEATURE: Support')

    const fileRes = await app.inject({ method: 'GET', url: `/api/slicer/jobs/${job.id}/file` })
    expect(fileRes.statusCode).toBe(200)

    const thumbMissing = await app.inject({ method: 'GET', url: `/api/slicer/jobs/${job.id}/thumbnail` })
    expect(thumbMissing.statusCode).toBe(404)

    const printRes = await app.inject({
      method: 'POST',
      url: `/api/printer/slicer-jobs/${job.id}`,
      payload: {
        storage: 'usb',
        startPrint: true,
        plateNumber: 1,
        bedLeveling: true,
        flowCalibration: false,
        timelapse: false,
        useAms: true,
        amsMapping: [0, 1],
      },
    })
    expect(printRes.statusCode).toBe(201)
    expect(printRes.json().startedPrint).toBe(true)
    expect(bridge.getLastStartPrint()?.amsMapping).toEqual([0, 1])

    // Upload without starting print
    const uploadOnlyRes = await app.inject({
      method: 'POST',
      url: `/api/printer/slicer-jobs/${job.id}`,
      payload: {
        storage: 'internal',
        startPrint: false,
      },
    })
    expect(uploadOnlyRes.statusCode).toBe(201)
    expect(uploadOnlyRes.json().startedPrint).toBe(false)

    await app.close()
  })

  it('covers MockSlicerClient single-material, inner brim, no brim, and format variations', async () => {
    const client = new MockSlicerClient()
    expect((await client.inspectModel('part.obj', new Uint8Array([1]))).format).toBe('obj')
    expect((await client.inspectModel('part.step', new Uint8Array([1]))).format).toBe('step')
    expect((await client.inspectModel('part.stl', new Uint8Array([1]))).format).toBe('stl')
    expect((await client.inspectModel('bad.3mf', new Uint8Array([1, 2, 3]))).isMultiMaterial).toBe(false)

    const empty3mf = zipSync({
      '3D/3dmodel.model': strToU8('<model />'),
    })
    expect((await client.inspectModel('empty.3mf', empty3mf)).filamentSlots).toHaveLength(1)

    const noBrimJob = await client.createJob({
      filename: 'cube.stl',
      filaments: [
        { profileId: 'Bambu PLA Basic @BBL P2S' },
      ],
      overrides: {
        brimType: 'no_brim',
        infillDensity: 0,
        supportEnabled: false,
      },
    })
    const noBrimGcode = await client.getJobGcode(noBrimJob.id)
    expect(noBrimGcode).not.toContain('; FEATURE: Brim')
    expect(noBrimGcode).not.toContain('; FEATURE: Sparse infill')

    const innerBrimJob = await client.createJob({
      filename: 'ring.stl',
      filaments: [
        { profileId: 'Bambu PLA Basic @BBL P2S' },
      ],
      overrides: {
        brimType: 'inner_only',
        brimWidth: 4,
      },
    })
    expect(await client.getJobGcode(innerBrimJob.id)).toContain('; FEATURE: Brim')
    expect(await client.getJob('missing')).toBeNull()
    expect(await client.getJobGcode('missing')).toBeNull()
    expect(await client.getJobFile('missing')).toBeNull()
  })

  it('validates slicer HTTP requests and error responses in server.ts', async () => {
    const bridge = createStubBridge(true, 'RUNNING')
    const storage = new MockStorageClient()
    const failingSlicer = new HttpSlicerClient({
      baseUrl: 'http://127.0.0.1:9',
      fetchImpl: vi.fn(async (input: string | URL | Request) => {
        const url = typeof input === 'string'
          ? input
          : input.toString()
        if (url.endsWith('/thumbnail'))
          return new Response(new Uint8Array([0x89, 0x50, 0x4E, 0x47]), { status: 200 })
        if (url.includes('/jobs/22222222-2222-2222-2222-222222222222/file'))
          return new Response(new Uint8Array([1, 2, 3]), { status: 200 })
        if (url.endsWith('/jobs/22222222-2222-2222-2222-222222222222')) {
          return new Response(JSON.stringify({
            id: '22222222-2222-2222-2222-222222222222',
            filename: 'bad.stl',
            outputFilename: 'bad.gcode.3mf',
            status: 'completed',
            createdAt: '2026-01-01',
            startedAt: '2026-01-01',
            completedAt: '2026-01-01',
            plateNumber: 1,
            summary: null,
            error: null,
            hasThumbnail: true,
            outputSizeBytes: 3,
          }), { status: 200 })
        }
        return new Response(JSON.stringify({ error: 'Upstream boom' }), { status: 500 })
      }) as unknown as typeof fetch,
    })

    const app = await buildServer({
      bridge,
      storage,
      go2rtcUrl: 'http://127.0.0.1:1984',
      slicer: failingSlicer,
      maxUploadBytes: 32,
    })

    expect((await app.inject({ method: 'POST', url: '/api/slicer/inspect?filename=bad.txt' })).statusCode).toBe(400)
    expect((await app.inject({ method: 'POST', url: '/api/slicer/inspect?filename=cube.stl', payload: {} })).statusCode).toBe(415)
    expect((await app.inject({
      method: 'POST',
      url: '/api/slicer/inspect?filename=cube.stl',
      headers: { 'content-type': 'application/octet-stream' },
      payload: Buffer.alloc(0),
    })).statusCode).toBe(400)
    expect((await app.inject({
      method: 'POST',
      url: '/api/slicer/inspect?filename=cube.stl',
      headers: { 'content-type': 'application/octet-stream' },
      payload: Buffer.alloc(64, 1),
    })).statusCode).toBe(413)
    expect((await app.inject({
      method: 'POST',
      url: '/api/slicer/inspect?filename=cube.stl',
      headers: { 'content-type': 'application/octet-stream' },
      payload: Buffer.from('solid'),
    })).statusCode).toBe(502)

    expect((await app.inject({ method: 'POST', url: '/api/slicer/jobs' })).statusCode).toBe(400)
    expect((await app.inject({
      method: 'POST',
      url: '/api/slicer/jobs',
      headers: { 'x-slice-config': '{bad' },
    })).statusCode).toBe(400)
    expect((await app.inject({
      method: 'POST',
      url: '/api/slicer/jobs',
      headers: {
        'x-slice-config': JSON.stringify({ filename: 'bad.txt' }),
      },
    })).statusCode).toBe(400)
    expect((await app.inject({
      method: 'POST',
      url: '/api/slicer/jobs',
      headers: {
        'content-type': 'application/json',
        'x-slice-config': JSON.stringify({
          filename: 'cube.stl',
          filaments: [
            { profileId: 'Bambu PLA Basic @BBL P2S' },
          ],
        }),
      },
      payload: {},
    })).statusCode).toBe(415)
    expect((await app.inject({
      method: 'POST',
      url: '/api/slicer/jobs',
      headers: {
        'content-type': 'application/octet-stream',
        'x-slice-config': JSON.stringify({
          filename: 'cube.stl',
          filaments: [
            { profileId: 'Bambu PLA Basic @BBL P2S' },
          ],
        }),
      },
      payload: Buffer.alloc(0),
    })).statusCode).toBe(400)
    expect((await app.inject({
      method: 'POST',
      url: '/api/slicer/jobs',
      headers: {
        'content-type': 'application/octet-stream',
        'x-slice-config': JSON.stringify({
          filename: 'cube.stl',
          filaments: [
            { profileId: 'Bambu PLA Basic @BBL P2S' },
          ],
        }),
      },
      payload: Buffer.alloc(64, 1),
    })).statusCode).toBe(413)
    expect((await app.inject({
      method: 'POST',
      url: '/api/slicer/jobs',
      headers: {
        'content-type': 'application/octet-stream',
        'x-slice-config': JSON.stringify({
          filename: 'cube.stl',
          filaments: [
            { profileId: 'Bambu PLA Basic @BBL P2S' },
          ],
        }),
      },
      payload: Buffer.from('solid'),
    })).statusCode).toBe(502)

    expect((await app.inject({ method: 'GET', url: '/api/slicer/jobs/bad_id!' })).statusCode).toBe(400)
    expect((await app.inject({ method: 'GET', url: '/api/slicer/jobs/bad_id!/gcode' })).statusCode).toBe(400)
    expect((await app.inject({ method: 'GET', url: '/api/slicer/jobs/bad_id!/thumbnail' })).statusCode).toBe(400)
    expect((await app.inject({ method: 'GET', url: '/api/slicer/jobs/bad_id!/file' })).statusCode).toBe(400)

    expect((await app.inject({ method: 'GET', url: '/api/slicer/jobs/11111111-1111-1111-1111-111111111111' })).statusCode).toBe(502)
    expect((await app.inject({ method: 'GET', url: '/api/slicer/jobs/11111111-1111-1111-1111-111111111111/gcode' })).statusCode).toBe(502)
    expect((await app.inject({ method: 'GET', url: '/api/slicer/jobs/11111111-1111-1111-1111-111111111111/file' })).statusCode).toBe(502)

    const thumbOk = await app.inject({ method: 'GET', url: '/api/slicer/jobs/22222222-2222-2222-2222-222222222222/thumbnail' })
    expect(thumbOk.statusCode).toBe(200)

    expect((await app.inject({
      method: 'POST',
      url: '/api/printer/slicer-jobs/bad_id!',
      payload: { storage: 'usb', startPrint: false },
    })).statusCode).toBe(400)
    expect((await app.inject({
      method: 'POST',
      url: '/api/printer/slicer-jobs/22222222-2222-2222-2222-222222222222',
      payload: { storage: 'invalid' },
    })).statusCode).toBe(400)
    expect((await app.inject({
      method: 'POST',
      url: '/api/printer/slicer-jobs/22222222-2222-2222-2222-222222222222',
      payload: { storage: 'usb', startPrint: true },
    })).statusCode).toBe(409)
    expect((await app.inject({
      method: 'POST',
      url: '/api/printer/slicer-jobs/11111111-1111-1111-1111-111111111111',
      payload: { storage: 'usb', startPrint: false },
    })).statusCode).toBe(502)

    await app.close()
  })

  it('enforces BAMBU_READ_ONLY and unconfigured slicer errors cleanly', async () => {
    const fakeBridge = createStubBridge(true, 'IDLE')

    const appNoSlicer = await buildServer({
      bridge: fakeBridge,
      storage: new MockStorageClient(),
      go2rtcUrl: 'http://127.0.0.1:1984',
      readOnly: true,
    })

    const profiles = await appNoSlicer.inject({ method: 'GET', url: '/api/slicer/profiles' })
    expect(profiles.statusCode).toBe(200)
    expect(profiles.json().available).toBe(false)

    const blockedInspect = await appNoSlicer.inject({
      method: 'POST',
      url: '/api/slicer/inspect?filename=cube.stl',
      headers: { 'content-type': 'application/octet-stream' },
      payload: Buffer.from('solid'),
    })
    expect(blockedInspect.statusCode).toBe(503)

    const blockedSlice = await appNoSlicer.inject({
      method: 'POST',
      url: '/api/slicer/jobs',
      headers: {
        'content-type': 'application/octet-stream',
        'x-slice-config': JSON.stringify({
          filename: 'cube.stl',
          filaments: [
            { profileId: 'Bambu PLA Basic @BBL P2S' },
          ],
        }),
      },
      payload: Buffer.from('solid cube\n'),
    })
    expect(blockedSlice.statusCode).toBe(503)

    expect((await appNoSlicer.inject({ method: 'GET', url: '/api/slicer/jobs/11111111-1111-1111-1111-111111111111' })).statusCode).toBe(503)
    expect((await appNoSlicer.inject({ method: 'GET', url: '/api/slicer/jobs/11111111-1111-1111-1111-111111111111/gcode' })).statusCode).toBe(503)
    expect((await appNoSlicer.inject({ method: 'GET', url: '/api/slicer/jobs/11111111-1111-1111-1111-111111111111/thumbnail' })).statusCode).toBe(503)
    expect((await appNoSlicer.inject({ method: 'GET', url: '/api/slicer/jobs/11111111-1111-1111-1111-111111111111/file' })).statusCode).toBe(503)

    const blockedReadOnlyPrint = await appNoSlicer.inject({
      method: 'POST',
      url: '/api/printer/slicer-jobs/11111111-1111-1111-1111-111111111111',
      payload: { storage: 'usb', startPrint: true },
    })
    expect(blockedReadOnlyPrint.statusCode).toBe(403)

    await appNoSlicer.close()
  })

  it('handles HttpSlicerClient upstream calls, failures, and invalid job IDs safely', async () => {
    const validId = '12345678-1234-1234-1234-1234567890ab'
    const fetchMock = vi.fn(async (input: string | URL | Request) => {
      const url = typeof input === 'string'
        ? input
        : input.toString()
      if (url.endsWith('/profiles')) {
        return new Response(JSON.stringify({
          source: 'bambu-studio',
          machines: [],
          processes: [],
          filaments: [],
        }), { status: 200 })
      }
      if (url.includes('/inspect')) {
        return new Response(JSON.stringify({
          format: 'stl',
          plateCount: 1,
          isMultiMaterial: false,
          filamentSlots: [],
          objects: [],
        }), { status: 200 })
      }
      if (url.endsWith('/jobs')) {
        return new Response(JSON.stringify({
          id: validId,
          filename: 'cube.stl',
          outputFilename: 'cube.gcode.3mf',
          status: 'completed',
          createdAt: '2026-01-01',
          startedAt: '2026-01-01',
          completedAt: '2026-01-01',
          plateNumber: 1,
          summary: null,
          error: null,
          hasThumbnail: true,
          outputSizeBytes: 5,
        }), { status: 202 })
      }
      if (url.endsWith(`/jobs/${validId}`)) {
        return new Response(JSON.stringify({
          id: validId,
          filename: 'cube.stl',
          outputFilename: 'cube.gcode.3mf',
          status: 'completed',
          createdAt: '2026-01-01',
          startedAt: '2026-01-01',
          completedAt: '2026-01-01',
          plateNumber: 1,
          summary: null,
          error: null,
          hasThumbnail: true,
          outputSizeBytes: 5,
        }), { status: 200 })
      }
      if (url.endsWith(`/jobs/${validId}/gcode`))
        return new Response('G1 X1 Y1', { status: 200 })
      if (url.endsWith(`/jobs/${validId}/thumbnail`))
        return new Response(new Uint8Array([1, 2]), { status: 200 })
      if (url.endsWith(`/jobs/${validId}/file`))
        return new Response(new Uint8Array([3, 4, 5]), { status: 200 })
      return new Response('Not Found', { status: 404 })
    }) as unknown as typeof fetch

    const client = new HttpSlicerClient({
      baseUrl: 'http://bambu-slicer:3002/',
      fetchImpl: fetchMock,
    })

    const profiles = await client.getProfiles()
    expect(profiles.available).toBe(true)
    expect(profiles.source).toBe('bambu-studio')
    expect((await client.inspectModel('cube.stl', new Uint8Array([1]))).format).toBe('stl')
    expect((await client.createJob({
      filename: 'cube.stl',
      filaments: [
        { profileId: 'Bambu PLA Basic @BBL P2S' },
      ],
      overrides: {},
    }, new Uint8Array([1]))).id).toBe(validId)
    expect(await client.getJobGcode(validId)).toBe('G1 X1 Y1')
    expect(await client.getJobThumbnail(validId)).toEqual(Buffer.from([1, 2]))
    expect((await client.getJobFile(validId))?.filename).toBe('cube.gcode.3mf')

    expect(await client.getJob('../bad')).toBeNull()
    expect(await client.getJobGcode('../bad')).toBeNull()
    expect(await client.getJobThumbnail('../bad')).toBeNull()
    expect(await client.getJobFile('../bad')).toBeNull()
    expect(await client.getJob('99999999-9999-9999-9999-999999999999')).toBeNull()
    expect(await client.getJobGcode('99999999-9999-9999-9999-999999999999')).toBeNull()
    expect(await client.getJobThumbnail('99999999-9999-9999-9999-999999999999')).toBeNull()

    const downClient = new HttpSlicerClient({
      baseUrl: 'http://bambu-slicer:3002',
      fetchImpl: vi.fn().mockRejectedValue(new Error('ECONNREFUSED')) as unknown as typeof fetch,
    })
    expect((await downClient.getProfiles()).available).toBe(false)
  })

  it('supports /api/slicer/slice with multi-object files and plateObjects (copies & rotation)', async () => {
    const bridge = createIdleConnectedBridge()
    const storage = new MockStorageClient()
    const app = await buildServer({
      bridge,
      storage,
      go2rtcUrl: 'http://127.0.0.1:1984',
      mock: true,
    })

    const form = new FormData()
    form.append('files', new Blob(['solid cube\nendsolid cube\n']), 'cube.stl')
    form.append('files', new Blob(['v 0 0 0\nv 1 0 0\nv 0 1 0\nf 1 2 3\n']), 'bracket.obj')
    form.append('config', JSON.stringify({
      filename: 'cube.stl',
      filaments: [
        { profileId: 'Bambu PLA Basic @BBL P2S', colorHex: '#00AE42', amsSlotIndex: 0 },
      ],
      overrides: { layerHeight: 0.2, infillDensity: 15, wallLoops: 2 },
    }))
    form.append('plateObjects', JSON.stringify([
      {
        fileIndex: 0,
        copies: 2,
        rotationX: 0,
        rotationY: 0,
        rotationZ: 90,
      },
      {
        fileIndex: 1,
        copies: 1,
        rotationX: 0,
        rotationY: 90,
        rotationZ: 0,
      },
    ]))

    const req = new Request('http://localhost/api/slicer/slice', { method: 'POST', body: form })
    const body = Buffer.from(await req.arrayBuffer())
    const res = await app.inject({
      method: 'POST',
      url: '/api/slicer/slice',
      headers: {
        'content-type': req.headers.get('content-type')!,
      },
      payload: body,
    })
    expect(res.statusCode).toBe(202)
    const job = res.json()
    expect(job.status).toBe('completed')
    expect(job.summary.estimatedSeconds).toBeGreaterThan(0)

    // Backwards-compatible single `file` upload without config
    const singleForm = new FormData()
    singleForm.append('file', new Blob(['solid single\nendsolid single\n']), 'single.stl')
    const singleReq = new Request('http://localhost/api/slicer/slice', { method: 'POST', body: singleForm })
    const singleBody = Buffer.from(await singleReq.arrayBuffer())
    const singleRes = await app.inject({
      method: 'POST',
      url: '/api/slicer/slice',
      headers: {
        'content-type': singleReq.headers.get('content-type')!,
      },
      payload: singleBody,
    })
    expect(singleRes.statusCode).toBe(202)
    expect(singleRes.json().outputFilename).toBe('single.gcode.3mf')

    await app.close()
  })
})
