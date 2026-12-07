import { toast } from 'vue-sonner'

export type TemperatureTarget = 'nozzle' | 'bed'
export type FanTarget = 'part' | 'aux' | 'chamber'
export type JogAxis = 'X' | 'Y' | 'Z'
export type JogStep = 0.1 | 1 | 10 | 50
export type PrintSpeedLevel = 1 | 2 | 3 | 4

export interface TemperaturePreset {
  id: string
  label: string
  nozzle: number
  bed: number
  isCooldown?: boolean
}

interface ApiErrorPayload {
  error?: unknown
}

export const NOZZLE_MAX_TEMP = 300
export const BED_MAX_TEMP = 110

export const SPEED_OPTIONS: ReadonlyArray<{ level: PrintSpeedLevel, label: string }> = [
  { level: 1, label: 'Silent' },
  { level: 2, label: 'Standard' },
  { level: 3, label: 'Sport' },
  { level: 4, label: 'Ludicrous' },
]

export const TEMPERATURE_PRESETS: ReadonlyArray<TemperaturePreset> = [
  {
    id: 'pla',
    label: 'PLA',
    nozzle: 220,
    bed: 60,
  },
  {
    id: 'petg',
    label: 'PETG',
    nozzle: 250,
    bed: 75,
  },
  {
    id: 'abs',
    label: 'ABS',
    nozzle: 270,
    bed: 100,
  },
  {
    id: 'cooldown',
    label: 'Cooldown',
    nozzle: 0,
    bed: 0,
    isCooldown: true,
  },
]

export const FAN_CONTROLS: ReadonlyArray<{ key: FanTarget, label: string, shortLabel: string }> = [
  { key: 'part', label: 'Cooling Fan', shortLabel: 'Cooling' },
  { key: 'aux', label: 'Auxiliary Fan', shortLabel: 'Aux' },
  { key: 'chamber', label: 'Chamber Fan', shortLabel: 'Chamber' },
]

export const JOG_STEP_OPTIONS: ReadonlyArray<JogStep> = [0.1, 1, 10, 50]

async function parseErrorMessage(response: Response): Promise<string> {
  try {
    const payload = await response.json() as ApiErrorPayload
    if (typeof payload.error === 'string' && payload.error.trim().length > 0)
      return payload.error.trim()
  }
  catch {
    // Non-JSON response body; fall back to HTTP status message
  }
  return `Command failed (${response.status})`
}

export function validateTemperature(
  target: TemperatureTarget,
  value: unknown,
): { ok: true, celsius: number } | { ok: false, error: string } {
  const maxTemp = target === 'nozzle'
    ? NOZZLE_MAX_TEMP
    : BED_MAX_TEMP
  const trimmed = String(value ?? '').trim()
  const parsed = Number(trimmed)

  if (trimmed.length === 0 || !Number.isInteger(parsed) || parsed < 0 || parsed > maxTemp) {
    const label = target === 'nozzle'
      ? 'Nozzle'
      : 'Heatbed'
    return {
      ok: false,
      error: `${label} temperature must be a whole number between 0 and ${maxTemp}°C`,
    }
  }

  return { ok: true, celsius: parsed }
}

async function sendPrinterRequest(
  endpoint: string,
  body?: Record<string, unknown>,
  signal?: AbortSignal,
): Promise<{ ok: true } | { ok: false, error: string, aborted?: boolean }> {
  try {
    const response = await fetch(endpoint, {
      method: 'POST',
      headers: body
        ? { 'content-type': 'application/json' }
        : undefined,
      body: body
        ? JSON.stringify(body)
        : undefined,
      signal,
    })

    if (!response.ok) {
      const error = await parseErrorMessage(response)
      return { ok: false, error }
    }

    return { ok: true }
  }
  catch {
    if (signal?.aborted)
      return { ok: false, error: 'Request cancelled', aborted: true }
    return { ok: false, error: 'Unable to reach printer server' }
  }
}

async function executeCommand(
  endpoint: string,
  body: Record<string, unknown> | undefined,
  successMessage: string,
  signal?: AbortSignal,
): Promise<boolean> {
  const result = await sendPrinterRequest(endpoint, body, signal)
  if (result.ok) {
    toast.success(successMessage)
    return true
  }
  if (!result.aborted)
    toast.error(result.error)
  return false
}

export async function pausePrint(signal?: AbortSignal): Promise<boolean> {
  return executeCommand('/api/printer/pause', undefined, 'Print paused', signal)
}

export async function resumePrint(signal?: AbortSignal): Promise<boolean> {
  return executeCommand('/api/printer/resume', undefined, 'Print resumed', signal)
}

export async function stopPrint(signal?: AbortSignal): Promise<boolean> {
  return executeCommand('/api/printer/stop', undefined, 'Print stopped', signal)
}

export async function setPrintSpeed(level: PrintSpeedLevel, signal?: AbortSignal): Promise<boolean> {
  const option = SPEED_OPTIONS.find(item => item.level === level)
  const label = option
    ? option.label
    : `Level ${level}`
  return executeCommand('/api/printer/speed', { level }, `Print speed set to ${label}`, signal)
}

export async function setTemperature(
  target: TemperatureTarget,
  celsius: number,
  signal?: AbortSignal,
): Promise<boolean> {
  const label = target === 'nozzle'
    ? 'Nozzle'
    : 'Heatbed'
  const message = celsius === 0
    ? `${label} target turned off (0°C)`
    : `${label} target set to ${celsius}°C`
  return executeCommand('/api/printer/temperature', { target, celsius }, message, signal)
}

export async function applyTemperaturePreset(
  preset: TemperaturePreset,
  signal?: AbortSignal,
): Promise<boolean> {
  const nozzleRes = await sendPrinterRequest(
    '/api/printer/temperature',
    { target: 'nozzle', celsius: preset.nozzle },
    signal,
  )
  if (!nozzleRes.ok) {
    if (!nozzleRes.aborted)
      toast.error(nozzleRes.error)
    return false
  }

  const bedRes = await sendPrinterRequest(
    '/api/printer/temperature',
    { target: 'bed', celsius: preset.bed },
    signal,
  )
  if (!bedRes.ok) {
    if (!bedRes.aborted)
      toast.error(bedRes.error)
    return false
  }

  const message = preset.isCooldown
    ? 'Cooldown started (Nozzle 0°C, Bed 0°C)'
    : `${preset.label} preheat set (${preset.nozzle}°C / ${preset.bed}°C)`
  toast.success(message)
  return true
}

export async function setFanSpeed(
  fan: FanTarget,
  percent: number,
  signal?: AbortSignal,
): Promise<boolean> {
  const clamped = Math.max(0, Math.min(100, Math.round(percent)))
  const control = FAN_CONTROLS.find(item => item.key === fan)
  const label = control ? control.label : fan
  return executeCommand('/api/printer/fan', { fan, percent: clamped }, `${label} set to ${clamped}%`, signal)
}

export async function jogPrinterAxis(
  axis: JogAxis,
  distance: number,
  signal?: AbortSignal,
): Promise<boolean> {
  const formatted = distance > 0
    ? `+${distance}`
    : `${distance}`
  return executeCommand('/api/printer/jog', { axis, distance }, `Moved ${axis} ${formatted} mm`, signal)
}

export async function homePrinterAxes(signal?: AbortSignal): Promise<boolean> {
  return executeCommand('/api/printer/home', undefined, 'Homing all axes', signal)
}

export async function setChamberLight(mode: 'on' | 'off', signal?: AbortSignal): Promise<boolean> {
  return executeCommand(
    '/api/printer/light',
    { mode },
    mode === 'on'
      ? 'Chamber light turned on'
      : 'Chamber light turned off',
    signal,
  )
}
