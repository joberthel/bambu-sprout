import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  applyTemperaturePreset,
  pausePrint,
  setChamberLight,
  setTemperature,
  TEMPERATURE_PRESETS,
  validateTemperature,
} from '../src/lib/printerApi.js'

vi.mock('vue-sonner', () => ({
  toast: {
    success: vi.fn(),
    error: vi.fn(),
  },
}))

describe('printerApi helpers', () => {
  afterEach(() => {
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
  })

  it('validates nozzle and heatbed temperatures within bounds', () => {
    expect(validateTemperature('nozzle', 220)).toEqual({ ok: true, celsius: 220 })
    expect(validateTemperature('nozzle', 300)).toEqual({ ok: true, celsius: 300 })
    expect(validateTemperature('nozzle', 301).ok).toBe(false)
    expect(validateTemperature('nozzle', -1).ok).toBe(false)
    expect(validateTemperature('nozzle', 215.5).ok).toBe(false)

    expect(validateTemperature('bed', 60)).toEqual({ ok: true, celsius: 60 })
    expect(validateTemperature('bed', 110)).toEqual({ ok: true, celsius: 110 })
    expect(validateTemperature('bed', 111).ok).toBe(false)
  })

  it('sends POST commands and handles success and error responses', async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(new Response(null, { status: 200 }))
      .mockResolvedValueOnce(new Response(JSON.stringify({ error: 'Printer busy' }), {
        status: 409,
        headers: { 'content-type': 'application/json' },
      }))
      .mockResolvedValueOnce(new Response(null, { status: 200 }))
      .mockResolvedValueOnce(new Response(null, { status: 200 }))
      .mockResolvedValueOnce(new Response(null, { status: 200 }))

    vi.stubGlobal('fetch', fetchMock)

    expect(await pausePrint()).toBe(true)
    expect(fetchMock).toHaveBeenNthCalledWith(1, '/api/printer/pause', expect.objectContaining({ method: 'POST' }))

    expect(await setTemperature('nozzle', 220)).toBe(false)
    expect(fetchMock).toHaveBeenNthCalledWith(2, '/api/printer/temperature', expect.objectContaining({
      method: 'POST',
      body: JSON.stringify({ target: 'nozzle', celsius: 220 }),
    }))

    expect(await setChamberLight('on')).toBe(true)
    expect(fetchMock).toHaveBeenNthCalledWith(3, '/api/printer/light', expect.objectContaining({
      method: 'POST',
      body: JSON.stringify({ mode: 'on' }),
    }))

    const plaPreset = TEMPERATURE_PRESETS.find(p => p.id === 'pla')!
    expect(await applyTemperaturePreset(plaPreset)).toBe(true)
    expect(fetchMock).toHaveBeenCalledTimes(5)
  })
})
