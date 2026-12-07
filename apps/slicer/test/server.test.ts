import { Buffer } from 'node:buffer'
import { writeFile } from 'node:fs/promises'
import { strToU8, zipSync } from 'fflate'
import { describe, expect, it } from 'vitest'
import { buildSlicerServer } from '../src/server.js'

describe('slicer server', () => {
  it('lists profiles, inspects models, runs queued slice jobs, and serves artifacts', async () => {
    const sliced3mf = zipSync({
      'Metadata/slice_info.config': strToU8(`
        <config>
          <plate>
            <metadata key="index" value="1" />
            <metadata key="prediction" value="600" />
            <metadata key="weight" value="8.5" />
            <filament id="1" type="PLA" color="#00AE42" used_m="2.8" used_g="8.5" />
          </plate>
        </config>
      `),
      'Metadata/plate_1.gcode': strToU8('; total layer number: 2\n; LAYER_CHANGE\nG1 X10 Y10 E1\n; LAYER_CHANGE\nG1 Z0.4\n'),
      'Metadata/plate_1.png': new Uint8Array([1, 2, 3, 4]),
    })

    let capturedFilaments: string[] = []
    const { app } = await buildSlicerServer({
      executor: async (args) => {
        capturedFilaments = args.filamentPaths
        await writeFile(args.outputPath, sliced3mf)
      },
    })

    const profilesRes = await app.inject({ method: 'GET', url: '/profiles' })
    expect(profilesRes.statusCode).toBe(200)
    expect(profilesRes.json().machines[0].id).toContain('P2S')

    const inspectRes = await app.inject({
      method: 'POST',
      url: '/inspect?filename=cube.stl',
      headers: { 'content-type': 'application/octet-stream' },
      payload: Buffer.from('solid cube\nendsolid cube\n'),
    })
    expect(inspectRes.statusCode).toBe(200)
    expect(inspectRes.json().format).toBe('stl')

    const createRes = await app.inject({
      method: 'POST',
      url: '/jobs',
      headers: {
        'content-type': 'application/octet-stream',
        'x-slice-config': JSON.stringify({
          filename: 'cube.stl',
          filaments: [
            { profileId: 'Bambu PLA Basic @BBL P2S', colorHex: '#00AE42' },
          ],
          overrides: {
            brimType: 'outer_only',
            brimWidth: 5,
            wallLoops: 3,
            infillDensity: 20,
          },
        }),
      },
      payload: Buffer.from('solid cube\nendsolid cube\n'),
    })
    expect(createRes.statusCode).toBe(202)
    const created = createRes.json()
    expect(created.outputFilename).toBe('cube.gcode.3mf')

    // Wait briefly for microtask/async queue completion
    let jobStatus = created
    for (let i = 0; i < 20 && (jobStatus.status === 'queued' || jobStatus.status === 'slicing'); i += 1) {
      await new Promise(resolve => setTimeout(resolve, 15))
      const poll = await app.inject({ method: 'GET', url: `/jobs/${created.id}` })
      jobStatus = poll.json()
    }

    expect(jobStatus.status).toBe('completed')
    expect(jobStatus.summary.estimatedSeconds).toBe(600)
    expect(capturedFilaments).toHaveLength(1)

    const gcodeRes = await app.inject({ method: 'GET', url: `/jobs/${created.id}/gcode` })
    expect(gcodeRes.statusCode).toBe(200)
    expect(gcodeRes.body).toContain('; LAYER_CHANGE')

    const thumbRes = await app.inject({ method: 'GET', url: `/jobs/${created.id}/thumbnail` })
    expect(thumbRes.statusCode).toBe(200)

    const fileRes = await app.inject({ method: 'GET', url: `/jobs/${created.id}/file` })
    expect(fileRes.statusCode).toBe(200)
    expect(fileRes.rawPayload.length).toBeGreaterThan(0)

    await app.close()
  })

  it('supports /slice with single file (backwards-compatible) and multiple files with plateObjects copies & rotation', async () => {
    const sliced3mf = zipSync({
      'Metadata/slice_info.config': strToU8(`
        <config>
          <plate>
            <metadata key="index" value="1" />
            <metadata key="prediction" value="900" />
            <metadata key="weight" value="14.2" />
            <filament id="1" type="PLA" color="#00AE42" used_m="4.7" used_g="14.2" />
          </plate>
        </config>
      `),
      'Metadata/plate_1.gcode': strToU8('; total layer number: 2\n; LAYER_CHANGE\nG1 X10 Y10 E1\n'),
    })

    const capturedRuns: Array<{ inputPaths: string[], arrange: boolean, plateObjects?: unknown }> = []
    const { app } = await buildSlicerServer({
      executor: async (args) => {
        capturedRuns.push({
          inputPaths: args.inputPaths,
          arrange: args.arrange,
          plateObjects: args.plateObjects,
        })
        await writeFile(args.outputPath, sliced3mf)
      },
    })

    // 1. Single `file` backwards-compatible multipart upload
    const singleForm = new FormData()
    singleForm.append('file', new Blob(['solid single\nendsolid single\n']), 'single.stl')
    const singleReq = new Request('http://localhost/slice', { method: 'POST', body: singleForm })
    const singleBody = Buffer.from(await singleReq.arrayBuffer())
    const singleRes = await app.inject({
      method: 'POST',
      url: '/slice',
      headers: {
        'content-type': singleReq.headers.get('content-type')!,
      },
      payload: singleBody,
    })
    expect(singleRes.statusCode).toBe(202)
    const singleJob = singleRes.json()
    expect(singleJob.outputFilename).toBe('single.gcode.3mf')

    // 2. Multi-file upload with plateObjects (copies > 1 & rotation)
    const multiForm = new FormData()
    multiForm.append('files', new Blob(['solid partA\nendsolid partA\n']), 'partA.stl')
    multiForm.append('files', new Blob(['solid partB\nendsolid partB\n']), 'partB.obj')
    multiForm.append('config', JSON.stringify({
      filename: 'partA.stl',
      filaments: [
        { profileId: 'Bambu PLA Basic @BBL P2S', colorHex: '#00AE42' },
      ],
      overrides: { layerHeight: 0.2 },
    }))
    multiForm.append('plateObjects', JSON.stringify([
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
        rotationX: 180,
        rotationY: 0,
        rotationZ: 45,
      },
    ]))

    const multiReq = new Request('http://localhost/slice', { method: 'POST', body: multiForm })
    const multiBody = Buffer.from(await multiReq.arrayBuffer())
    const multiRes = await app.inject({
      method: 'POST',
      url: '/slice',
      headers: {
        'content-type': multiReq.headers.get('content-type')!,
      },
      payload: multiBody,
    })
    expect(multiRes.statusCode).toBe(202)
    const multiJob = multiRes.json()

    let status = multiJob
    for (let i = 0; i < 30 && (status.status === 'queued' || status.status === 'slicing'); i += 1) {
      await new Promise(resolve => setTimeout(resolve, 15))
      const poll = await app.inject({ method: 'GET', url: `/jobs/${multiJob.id}` })
      status = poll.json()
    }
    expect(status.status).toBe('completed')
    expect(capturedRuns.length).toBe(2)
    const multiRun = capturedRuns[1]!
    expect(multiRun.arrange).toBe(true)
    expect(multiRun.inputPaths).toHaveLength(3)
    expect(multiRun.inputPaths[0]).toContain('partA.stl')
    expect(multiRun.inputPaths[1]).toContain('partA.stl')
    expect(multiRun.inputPaths[2]).toContain('partB.obj')
    expect(multiRun.plateObjects).toEqual([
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
        rotationX: 180,
        rotationY: 0,
        rotationZ: 45,
      },
    ])

    await app.close()
  })
})
