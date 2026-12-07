<script setup lang="ts">
import type { CSSProperties } from 'vue'
import type { AmsTrayState, AmsUnitState } from '@/composables/usePrinterWs'
import { Disc3, Droplets, Flame, Thermometer } from '@lucide/vue'
import { computed } from 'vue'
import { useI18n } from 'vue-i18n'
import { Badge } from '@/components/ui/badge'
import {
  Card,
  CardAction,
  CardContent,
  CardHeader,
  CardTitle,
} from '@/components/ui/card'
import { Progress } from '@/components/ui/progress'
import {
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
} from '@/components/ui/tooltip'

const props = defineProps<{
  units: AmsUnitState[]
  activeTrayId: string | null
  externalSpool: AmsTrayState | null
}>()

const { t } = useI18n()

const STRICT_HEX_COLOR_RE = /^[0-9a-f]{6}(?:[0-9a-f]{2})?$/i
const NON_NEGATIVE_INT_RE = /^\d+$/

function parseNonNegativeInt(raw: string): number | null {
  if (!NON_NEGATIVE_INT_RE.test(raw))
    return null
  const parsed = Number(raw)
  return Number.isSafeInteger(parsed)
    ? parsed
    : null
}

function normalizeHexColor(raw?: string): string | null {
  if (!raw)
    return null
  const stripped = raw.trim().replace(/^#/, '')
  if (!STRICT_HEX_COLOR_RE.test(stripped))
    return null
  return `#${stripped.slice(0, 6).toUpperCase()}`
}

function getValidSwatchColors(tray: AmsTrayState): string[] {
  const fromCols = Array.isArray(tray.cols)
    ? tray.cols
        .map(color => normalizeHexColor(color))
        .filter((color): color is string => color !== null)
    : []

  if (fromCols.length >= 2)
    return fromCols

  const primary = normalizeHexColor(tray.trayColor)
  if (primary)
    return [primary]

  return fromCols
}

function isTrayPopulated(tray: AmsTrayState): boolean {
  return Boolean(tray.trayType?.trim() || tray.traySubBrands?.trim())
}

function formatPrimaryLabel(tray: AmsTrayState, emptyLabel: string): string {
  return tray.trayType?.trim() || tray.traySubBrands?.trim() || emptyLabel
}

function getSwatchStyle(tray: AmsTrayState): CSSProperties {
  if (!isTrayPopulated(tray))
    return {}

  const colors = getValidSwatchColors(tray)
  if (colors.length >= 2) {
    const stops = colors
      .map((hex, index) => `${hex} ${Math.round((index / (colors.length - 1)) * 100)}%`)
      .join(', ')
    return {
      backgroundImage: `linear-gradient(135deg, ${stops})`,
    }
  }

  if (colors.length === 1) {
    return {
      backgroundColor: colors[0],
    }
  }

  return {
    backgroundColor: '#3f3f46',
  }
}

function formatUnitTitle(unit: AmsUnitState, unitIndex: number): string {
  const parsed = parseNonNegativeInt(unit.id)
  const displayNum = parsed !== null
    ? parsed + 1
    : unitIndex + 1
  return t('controls.ams.unitTitle', { num: displayNum })
}

function getGlobalSlotId(unit: AmsUnitState, tray: AmsTrayState): string | null {
  const parsedUnit = parseNonNegativeInt(unit.id)
  const parsedTray = parseNonNegativeInt(tray.id)
  if (parsedUnit === null || parsedTray === null || parsedTray >= 4)
    return null
  const globalSlotId = parsedUnit * 4 + parsedTray
  if (!Number.isSafeInteger(globalSlotId))
    return null
  return String(globalSlotId)
}

function isTrayActive(unit: AmsUnitState, tray: AmsTrayState): boolean {
  if (props.activeTrayId === null)
    return false
  const slotId = getGlobalSlotId(unit, tray)
  return slotId !== null && slotId === props.activeTrayId
}

function formatSlotCode(unit: AmsUnitState, unitIndex: number, tray: AmsTrayState, trayIndex: number): string {
  const parsedUnit = parseNonNegativeInt(unit.id)
  const parsedTray = parseNonNegativeInt(tray.id)
  const resolvedUnit = parsedUnit !== null
    ? parsedUnit
    : unitIndex
  const resolvedTray = parsedTray !== null
    ? parsedTray
    : trayIndex

  if (resolvedUnit >= 0 && resolvedUnit < 26)
    return `${String.fromCharCode(65 + resolvedUnit)}${resolvedTray + 1}`
  return `#${resolvedTray + 1}`
}

function getHumidityMeta(level?: number): { label: string, badgeClass: string } {
  const base = 'h-auto px-2 py-0.5 text-[11px] tabular-nums'
  switch (level) {
    case 1:
      return {
        label: t('controls.ams.humidity.wet'),
        badgeClass: `${base} border-rose-500/30 bg-rose-500/15 text-rose-600 dark:text-rose-400`,
      }
    case 2:
      return {
        label: t('controls.ams.humidity.moderate'),
        badgeClass: `${base} border-amber-500/30 bg-amber-500/15 text-amber-600 dark:text-amber-300`,
      }
    case 3:
      return {
        label: t('controls.ams.humidity.good'),
        badgeClass: `${base} border-sky-500/30 bg-sky-500/15 text-sky-600 dark:text-sky-300`,
      }
    case 4:
    case 5:
      return {
        label: t('controls.ams.humidity.dry'),
        badgeClass: `${base} border-emerald-500/30 bg-emerald-500/15 text-emerald-600 dark:text-emerald-400`,
      }
    default:
      return {
        label: t('controls.ams.humidity.unknown'),
        badgeClass: `${base} border-border bg-muted text-muted-foreground`,
      }
  }
}

function formatActiveTraySummary(activeTrayId: string | null): string | null {
  if (activeTrayId === null)
    return null
  if (activeTrayId === 'external')
    return t('controls.ams.externalLoaded')
  const parsed = parseNonNegativeInt(activeTrayId)
  if (parsed === null)
    return null
  const unitIdx = Math.floor(parsed / 4)
  const trayIdx = parsed % 4
  if (unitIdx < 26)
    return t('controls.ams.slotLoaded', { slot: `${String.fromCharCode(65 + unitIdx)}${trayIdx + 1}` })
  return t('controls.ams.slotNumberLoaded', { num: parsed + 1 })
}

const activeTraySummary = computed(() => formatActiveTraySummary(props.activeTrayId))

function formatHumidityText(unit: AmsUnitState): string {
  const { humidityRaw, humidity } = unit
  if (humidityRaw !== undefined && humidity !== undefined) {
    return t('controls.ams.humidityLevelRh', {
      rh: Math.round(humidityRaw),
      level: humidity,
    })
  }
  if (humidityRaw !== undefined) {
    return t('controls.ams.humidityRh', {
      rh: Math.round(humidityRaw),
    })
  }
  if (humidity !== undefined)
    return t('controls.ams.humidityLevel', { level: humidity, label: getHumidityMeta(humidity).label })
  return ''
}

function formatDryTime(minutes: number): string {
  const total = Math.max(0, Math.round(minutes))
  const hours = Math.floor(total / 60)
  const mins = total % 60
  if (hours > 0) {
    return mins > 0
      ? `${hours}h ${mins}m`
      : `${hours}h`
  }
  return `${mins}m`
}

function formatNozzleTempRange(tray: AmsTrayState): string | null {
  if (!isTrayPopulated(tray))
    return null
  const min = tray.nozzleTempMin
  const max = tray.nozzleTempMax
  if (
    min !== undefined
    && max !== undefined
    && Number.isFinite(min)
    && Number.isFinite(max)
    && min > 0
    && max >= min
  ) {
    return `${Math.round(min)}–${Math.round(max)}°C`
  }
  return null
}

function formatSubBrand(tray: AmsTrayState): string | null {
  const primaryType = tray.trayType?.trim()
  if (!primaryType)
    return null
  const sub = tray.traySubBrands?.trim()
  if (!sub)
    return null
  if (sub.toLowerCase() === primaryType.toLowerCase())
    return null
  return sub
}

function getRemainBarClass(remain: number): string {
  if (remain <= 15)
    return '**:data-[slot=progress-indicator]:bg-rose-500'
  if (remain <= 35)
    return '**:data-[slot=progress-indicator]:bg-amber-400'
  return '**:data-[slot=progress-indicator]:bg-emerald-500'
}
</script>

<template>
  <Card>
    <CardHeader class="items-center">
      <CardTitle class="flex items-center gap-1.5 text-sm font-semibold">
        <Disc3 class="h-4 w-4 text-muted-foreground" />
        <span>{{ t('controls.ams.title') }}</span>
      </CardTitle>
      <CardAction v-if="activeTraySummary" class="self-center">
        <span class="text-[11px] font-medium text-emerald-600 dark:text-emerald-400">
          {{ activeTraySummary }}
        </span>
      </CardAction>
    </CardHeader>

    <CardContent class="space-y-4">
      <p v-if="units.length === 0 && !externalSpool" class="text-xs text-muted-foreground">
        {{ t('controls.ams.noTelemetry') }}
      </p>

      <TooltipProvider>
        <div v-for="(unit, unitIndex) in units" :key="unit.id" class="space-y-2.5">
          <div class="flex flex-wrap items-center justify-between gap-2">
            <div class="flex flex-wrap items-center gap-2">
              <span class="text-xs font-semibold text-foreground">
                {{ formatUnitTitle(unit, unitIndex) }}
              </span>

              <Badge
                v-if="unit.dryTimeMinutes !== undefined && Number.isFinite(unit.dryTimeMinutes) && Math.round(unit.dryTimeMinutes) > 0"
                variant="outline"
                class="h-auto border-orange-500/35 bg-orange-500/15 px-2 py-0.5 text-[11px] text-orange-600 dark:text-orange-300"
              >
                <Flame class="h-3 w-3 shrink-0 text-orange-500 dark:text-orange-400" />
                <span>{{ t('controls.ams.dryingLeft', { time: formatDryTime(unit.dryTimeMinutes) }) }}</span>
              </Badge>
            </div>

            <div class="flex flex-wrap items-center gap-1.5 text-[11px]">
              <Tooltip v-if="unit.humidity !== undefined || unit.humidityRaw !== undefined">
                <TooltipTrigger as-child>
                  <Badge
                    as="button"
                    type="button"
                    variant="outline"
                    :class="getHumidityMeta(unit.humidity).badgeClass"
                  >
                    <Droplets class="h-3 w-3 shrink-0" />
                    <span>{{ formatHumidityText(unit) }}</span>
                  </Badge>
                </TooltipTrigger>
                <TooltipContent>
                  {{ unit.humidity !== undefined ? t('controls.ams.humidityTooltip', { label: getHumidityMeta(unit.humidity).label, level: unit.humidity }) : t('controls.ams.relativeHumidity') }}
                </TooltipContent>
              </Tooltip>

              <Badge
                v-if="unit.temp !== undefined && Number.isFinite(unit.temp)"
                variant="outline"
                class="h-auto bg-muted/50 px-2 py-0.5 text-[11px] font-normal tabular-nums text-foreground/80"
              >
                <Thermometer class="h-3 w-3 shrink-0 text-muted-foreground" />
                <span>{{ unit.temp.toFixed(1) }}°C</span>
              </Badge>
            </div>
          </div>

          <div class="grid grid-cols-2 gap-2.5 sm:grid-cols-4">
            <div
              v-for="(tray, trayIndex) in unit.trays"
              :key="tray.id"
              class="flex flex-col justify-between gap-2 rounded-xl border p-2.5 transition-colors"
              :class="isTrayActive(unit, tray)
                ? 'border-emerald-500/60 bg-emerald-500/5 ring-1 ring-emerald-500/40'
                : 'border-border bg-muted/40'"
            >
              <div class="flex items-center justify-between gap-1">
                <span class="text-[11px] font-medium tabular-nums text-muted-foreground">
                  {{ formatSlotCode(unit, unitIndex, tray, trayIndex) }}
                </span>
                <Badge
                  v-if="isTrayActive(unit, tray)"
                  variant="outline"
                  class="h-4 border-emerald-500/35 bg-emerald-500/15 px-1.5 py-0 text-[10px] leading-4 text-emerald-600 dark:text-emerald-400"
                >
                  {{ t('common.status.active') }}
                </Badge>
              </div>

              <div class="flex flex-col items-center gap-1 text-center">
                <span
                  class="h-7 w-7 rounded-full border shadow-inner"
                  :class="isTrayPopulated(tray)
                    ? 'border-border'
                    : 'border-dashed border-border bg-muted'"
                  :style="getSwatchStyle(tray)"
                  :aria-label="isTrayPopulated(tray) ? t('controls.ams.swatchAriaLabel', { label: formatPrimaryLabel(tray, t('controls.ams.filamentFallback')) }) : t('controls.ams.emptySlotAriaLabel')"
                />

                <span
                  class="max-w-full truncate text-xs font-semibold"
                  :class="isTrayPopulated(tray) ? 'text-foreground' : 'text-muted-foreground'"
                >
                  {{ formatPrimaryLabel(tray, t('common.status.empty')) }}
                </span>

                <span
                  v-if="formatSubBrand(tray)"
                  class="max-w-full truncate text-[11px] text-muted-foreground"
                  :title="formatSubBrand(tray) ?? undefined"
                >
                  {{ formatSubBrand(tray) }}
                </span>

                <span
                  v-if="formatNozzleTempRange(tray)"
                  class="text-[10px] tabular-nums text-muted-foreground"
                >
                  {{ formatNozzleTempRange(tray) }}
                </span>
              </div>

              <div class="space-y-1 pt-0.5">
                <template v-if="isTrayPopulated(tray) && tray.remain !== undefined && Number.isFinite(tray.remain) && tray.remain >= 0">
                  <div class="flex items-center justify-between text-[10px] tabular-nums">
                    <span class="text-muted-foreground">{{ t('controls.ams.rfid') }}</span>
                    <span class="font-medium text-foreground">{{ Math.min(100, tray.remain) }}%</span>
                  </div>
                  <Progress
                    :model-value="Math.min(100, tray.remain)"
                    :aria-label="t('controls.ams.remainingFilamentAriaLabel', { slot: formatSlotCode(unit, unitIndex, tray, trayIndex) })"
                    class="h-1.5"
                    :class="getRemainBarClass(tray.remain)"
                  />
                </template>
                <p
                  v-else
                  class="text-center text-[11px] tabular-nums text-muted-foreground"
                >
                  —
                </p>
              </div>
            </div>
          </div>
        </div>
      </TooltipProvider>

      <div
        v-if="externalSpool"
        class="rounded-xl border p-3 transition-colors"
        :class="activeTrayId === 'external'
          ? 'border-emerald-500/60 bg-emerald-500/5 ring-1 ring-emerald-500/40'
          : 'border-border bg-muted/40'"
      >
        <div class="flex items-center justify-between gap-3">
          <div class="flex min-w-0 items-center gap-3">
            <span
              class="h-8 w-8 shrink-0 rounded-full border border-border shadow-inner"
              :style="getSwatchStyle(externalSpool)"
              :aria-label="t('controls.ams.externalSwatchAriaLabel', { label: formatPrimaryLabel(externalSpool, t('controls.ams.externalSpool')) })"
            />
            <div class="min-w-0">
              <div class="flex flex-wrap items-center gap-1.5">
                <span class="text-[11px] font-medium uppercase tracking-wider text-muted-foreground">
                  {{ t('controls.ams.externalSpool') }}
                </span>
                <Badge
                  v-if="activeTrayId === 'external'"
                  variant="outline"
                  class="h-4 border-emerald-500/35 bg-emerald-500/15 px-1.5 py-0 text-[10px] leading-4 text-emerald-600 dark:text-emerald-400"
                >
                  {{ t('common.status.active') }}
                </Badge>
              </div>
              <div class="flex flex-wrap items-baseline gap-x-2 gap-y-0.5">
                <span class="truncate text-xs font-semibold text-foreground">
                  {{ formatPrimaryLabel(externalSpool, t('controls.ams.externalSpoolLoaded')) }}
                </span>
                <span
                  v-if="formatSubBrand(externalSpool)"
                  class="truncate text-[11px] text-muted-foreground"
                >
                  {{ formatSubBrand(externalSpool) }}
                </span>
                <span
                  v-if="formatNozzleTempRange(externalSpool)"
                  class="text-[11px] tabular-nums text-muted-foreground"
                >
                  {{ formatNozzleTempRange(externalSpool) }}
                </span>
              </div>
            </div>
          </div>

          <div class="w-20 shrink-0">
            <template v-if="isTrayPopulated(externalSpool) && externalSpool.remain !== undefined && Number.isFinite(externalSpool.remain) && externalSpool.remain >= 0">
              <div class="mb-1 flex items-center justify-between text-[10px] tabular-nums">
                <span class="text-muted-foreground">{{ t('controls.ams.rfid') }}</span>
                <span class="font-medium text-foreground">{{ Math.min(100, externalSpool.remain) }}%</span>
              </div>
              <Progress
                :model-value="Math.min(100, externalSpool.remain)"
                :aria-label="t('controls.ams.externalRemainingAriaLabel')"
                class="h-1.5"
                :class="getRemainBarClass(externalSpool.remain)"
              />
            </template>
            <p v-else class="text-right text-xs tabular-nums text-muted-foreground">
              —
            </p>
          </div>
        </div>
      </div>
    </CardContent>
  </Card>
</template>
