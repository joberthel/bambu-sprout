import type { FtpClientLike } from '../src/ftps.js'
import { describe, expect, it, vi } from 'vitest'
import { BambuFtpsClient } from '../src/ftps.js'

describe('bambuFtpsClient', () => {
  it('lists print files and timelapses over implicit FTPS and always closes connection', async () => {
    const access = vi.fn().mockResolvedValue(undefined)
    const list = vi.fn()
      .mockResolvedValueOnce([
        {
          name: 'benchy.3mf',
          size: 1024,
          rawModifiedAt: '2026-01-01',
          isFile: true,
        },
        {
          name: 'test.gcode',
          size: 512,
          rawModifiedAt: '2026-01-02',
          isFile: true,
        },
        {
          name: 'notes.txt',
          size: 10,
          rawModifiedAt: '2026-01-02',
          isFile: true,
        },
        {
          name: 'cache',
          size: 0,
          rawModifiedAt: '2026-01-02',
          isFile: false,
        },
      ])
      .mockResolvedValueOnce([
        {
          name: 'video_01.mp4',
          size: 4096,
          rawModifiedAt: '2026-01-03',
          isFile: true,
        },
        {
          name: 'thumb.jpg',
          size: 200,
          rawModifiedAt: '2026-01-03',
          isFile: true,
        },
      ])
    const close = vi.fn()

    const fakeClient: FtpClientLike = { access, list, close }
    const ftps = new BambuFtpsClient(
      { ip: '192.168.1.50', accessCode: '12345678' },
      () => fakeClient,
    )

    const prints = await ftps.listPrintFiles()
    expect(access).toHaveBeenCalledWith({
      host: '192.168.1.50',
      port: 990,
      user: 'bblp',
      password: '12345678',
      secure: 'implicit',
      secureOptions: { rejectUnauthorized: false },
    })
    expect(prints).toEqual([
      {
        name: 'benchy.3mf',
        path: '/benchy.3mf',
        size: 1024,
        modifiedAt: '2026-01-01',
      },
      {
        name: 'test.gcode',
        path: '/test.gcode',
        size: 512,
        modifiedAt: '2026-01-02',
      },
    ])

    const timelapses = await ftps.listTimelapses()
    expect(timelapses).toEqual([
      {
        name: 'video_01.mp4',
        path: '/timelapse/video_01.mp4',
        size: 4096,
        modifiedAt: '2026-01-03',
      },
    ])
    expect(close).toHaveBeenCalledTimes(2)
  })
})
