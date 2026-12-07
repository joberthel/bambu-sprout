import { toast } from 'vue-sonner'
import { i18n } from '../i18n'

export type TemperatureTarget = 'nozzle' | 'bed'
export type FanTarget = 'part' | 'aux' | 'chamber'
export type JogAxis = 'X' | 'Y' | 'Z'
export type JogStep = 0.1 | 1 | 10 | 50
export type PrintSpeedLevel = 1 | 2 | 3 | 4

export interface TemperaturePreset {
  id: string
  label: string
  labelKey: string
  nozzle: number
  bed: number
  isCooldown?: boolean
}

interface ApiErrorPayload {
  error?: unknown
}

export const NOZZLE_MAX_TEMP = 300
export const BED_MAX_TEMP = 110

export const SPEED_OPTIONS: ReadonlyArray<{ level: PrintSpeedLevel, label: string, labelKey: string }> = [
  { level: 1, label: 'Silent', labelKey: 'api.speed.silent' },
  { level: 2, label: 'Standard', labelKey: 'api.speed.standard' },
  { level: 3, label: 'Sport', labelKey: 'api.speed.sport' },
  { level: 4, label: 'Ludicrous', labelKey: 'api.speed.ludicrous' },
]

export const TEMPERATURE_PRESETS: ReadonlyArray<TemperaturePreset> = [
  {
    id: 'pla',
    label: 'PLA',
    labelKey: 'api.presets.pla',
    nozzle: 220,
    bed: 60,
  },
  {
    id: 'petg',
    label: 'PETG',
    labelKey: 'api.presets.petg',
    nozzle: 250,
    bed: 75,
  },
  {
    id: 'abs',
    label: 'ABS',
    labelKey: 'api.presets.abs',
    nozzle: 270,
    bed: 100,
  },
  {
    id: 'cooldown',
    label: 'Cooldown',
    labelKey: 'api.presets.cooldown',
    nozzle: 0,
    bed: 0,
    isCooldown: true,
  },
]

export const FAN_CONTROLS: ReadonlyArray<{ key: FanTarget, label: string, labelKey: string, shortLabel: string, shortLabelKey: string }> = [
  {
    key: 'part',
    label: 'Cooling Fan',
    labelKey: 'api.fans.part.label',
    shortLabel: 'Cooling',
    shortLabelKey: 'api.fans.part.short',
  },
  {
    key: 'aux',
    label: 'Auxiliary Fan',
    labelKey: 'api.fans.aux.label',
    shortLabel: 'Aux',
    shortLabelKey: 'api.fans.aux.short',
  },
  {
    key: 'chamber',
    label: 'Chamber Fan',
    labelKey: 'api.fans.chamber.label',
    shortLabel: 'Chamber',
    shortLabelKey: 'api.fans.chamber.short',
  },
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
  return i18n.global.t('api.commandFailed', { status: response.status })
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
    const targetLabel = target === 'nozzle'
      ? i18n.global.t('api.targets.nozzle')
      : i18n.global.t('api.targets.bed')
    return {
      ok: false,
      error: i18n.global.t('api.validation.temperatureRange', {
        target: targetLabel,
        max: maxTemp,
      }),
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
    if (signal?.aborted) {
      return {
        ok: false,
        error: i18n.global.t('api.requestCancelled'),
        aborted: true,
      }
    }
    return {
      ok: false,
      error: i18n.global.t('api.serverUnreachable'),
    }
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
  return executeCommand('/api/printer/pause', undefined, i18n.global.t('api.toasts.printPaused'), signal)
}

export async function resumePrint(signal?: AbortSignal): Promise<boolean> {
  return executeCommand('/api/printer/resume', undefined, i18n.global.t('api.toasts.printResumed'), signal)
}

export async function stopPrint(signal?: AbortSignal): Promise<boolean> {
  return executeCommand('/api/printer/stop', undefined, i18n.global.t('api.toasts.printStopped'), signal)
}

export async function setPrintSpeed(level: PrintSpeedLevel, signal?: AbortSignal): Promise<boolean> {
  const option = SPEED_OPTIONS.find(item => item.level === level)
  const label = option
    ? i18n.global.t(option.labelKey)
    : i18n.global.t('api.speed.levelFallback', { level })
  return executeCommand('/api/printer/speed', { level }, i18n.global.t('api.toasts.speedSet', { label }), signal)
}

export async function setTemperature(
  target: TemperatureTarget,
  celsius: number,
  signal?: AbortSignal,
): Promise<boolean> {
  const targetLabel = target === 'nozzle'
    ? i18n.global.t('api.targets.nozzle')
    : i18n.global.t('api.targets.bed')
  const message = celsius === 0
    ? i18n.global.t('api.toasts.tempOff', { target: targetLabel })
    : i18n.global.t('api.toasts.tempSet', { target: targetLabel, celsius })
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
    ? i18n.global.t('api.toasts.cooldownStarted')
    : i18n.global.t('api.toasts.preheatSet', {
        label: i18n.global.t(preset.labelKey),
        nozzle: preset.nozzle,
        bed: preset.bed,
      })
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
  const label = control
    ? i18n.global.t(control.labelKey)
    : fan
  return executeCommand('/api/printer/fan', { fan, percent: clamped }, i18n.global.t('api.toasts.fanSet', { label, percent: clamped }), signal)
}

export async function jogPrinterAxis(
  axis: JogAxis,
  distance: number,
  signal?: AbortSignal,
): Promise<boolean> {
  const formatted = distance > 0
    ? `+${distance}`
    : `${distance}`
  return executeCommand('/api/printer/jog', { axis, distance }, i18n.global.t('api.toasts.jogged', { axis, distance: formatted }), signal)
}

export async function homePrinterAxes(signal?: AbortSignal): Promise<boolean> {
  return executeCommand('/api/printer/home', undefined, i18n.global.t('api.toasts.homing'), signal)
}

export async function setChamberLight(mode: 'on' | 'off', signal?: AbortSignal): Promise<boolean> {
  return executeCommand(
    '/api/printer/light',
    { mode },
    mode === 'on'
      ? i18n.global.t('api.toasts.lightOn')
      : i18n.global.t('api.toasts.lightOff'),
    signal,
  )
}
