<script setup lang="ts">
import type { PrinterTelemetry } from '@/composables/usePrinterWs'
import type {
  FanTarget,
  JogAxis,
  JogStep,
  PrintSpeedLevel,
  TemperaturePreset,
  TemperatureTarget,
} from '@/lib/printerApi'
import {
  ArrowDown,
  ArrowLeft,
  ArrowRight,
  ArrowUp,
  Fan,
  Flame,
  Gauge,
  Home,
  Lock,
  Move,
  Snowflake,
  Thermometer,
  WifiOff,
} from '@lucide/vue'
import { computed, onBeforeUnmount, ref, useId, watch } from 'vue'
import { toast } from 'vue-sonner'
import {
  Alert,
  AlertDescription,
} from '@/components/ui/alert'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import {
  Card,
  CardContent,
  CardHeader,
  CardTitle,
} from '@/components/ui/card'
import { Label } from '@/components/ui/label'
import {
  NumberField,
  NumberFieldContent,
  NumberFieldDecrement,
  NumberFieldIncrement,
  NumberFieldInput,
} from '@/components/ui/number-field'
import { Separator } from '@/components/ui/separator'
import { Slider } from '@/components/ui/slider'
import {
  ToggleGroup,
  ToggleGroupItem,
} from '@/components/ui/toggle-group'
import {
  applyTemperaturePreset as applyTempPresetApi,
  BED_MAX_TEMP,
  FAN_CONTROLS,
  homePrinterAxes,
  JOG_STEP_OPTIONS,
  jogPrinterAxis,
  NOZZLE_MAX_TEMP,
  setFanSpeed,
  setPrintSpeed,
  setTemperature,
  SPEED_OPTIONS,
  TEMPERATURE_PRESETS,
  validateTemperature,
} from '@/lib/printerApi'

type PendingAction
  = | 'speed'
    | 'temperature'
    | 'fan'
    | 'jog'
    | 'home'
    | null

const props = withDefaults(defineProps<{
  telemetry: PrinterTelemetry
  printerConnected: boolean
  readOnly?: boolean
}>(), {
  readOnly: false,
})

const baseId = useId()
const nozzleInputId = `${baseId}-nozzle-temp`
const bedInputId = `${baseId}-bed-temp`

const pendingAction = ref<PendingAction>(null)
const selectedStep = ref<JogStep>(10)

const nozzleInput = ref<number>(Math.round(props.telemetry.nozzleTargetTemp))
const bedInput = ref<number>(Math.round(props.telemetry.bedTargetTemp))
const dirtyTargets = ref<Record<TemperatureTarget, boolean>>({
  nozzle: false,
  bed: false,
})

const fanDrafts = ref<Record<FanTarget, number>>({
  part: props.telemetry.coolingFanSpeed,
  aux: props.telemetry.auxFanSpeed,
  chamber: props.telemetry.chamberFanSpeed,
})

const draggingFans = ref<Record<FanTarget, boolean>>({
  part: false,
  aux: false,
  chamber: false,
})

const committingFans = ref<Record<FanTarget, boolean>>({
  part: false,
  aux: false,
  chamber: false,
})

let activeAbortController: AbortController | null = null
let disposed = false

const controlsDisabled = computed(() =>
  !props.printerConnected || props.readOnly || pendingAction.value !== null,
)

const isJobActive = computed(() =>
  props.telemetry.gcodeState === 'RUNNING'
  || props.telemetry.gcodeState === 'PREPARE'
  || props.telemetry.gcodeState === 'PAUSE',
)

const axesDisabled = computed(() =>
  controlsDisabled.value || isJobActive.value || props.telemetry.gcodeState === 'UNKNOWN',
)

const axesLockReason = computed<string | null>(() => {
  if (props.readOnly)
    return 'Disabled in read-only mode'
  if (!props.printerConnected)
    return 'Printer offline'
  if (isJobActive.value)
    return 'Locked while printing'
  if (props.telemetry.gcodeState === 'UNKNOWN')
    return 'Waiting for printer state'
  return null
})

function telemetryFanSpeed(fan: FanTarget): number {
  if (fan === 'part')
    return props.telemetry.coolingFanSpeed
  if (fan === 'aux')
    return props.telemetry.auxFanSpeed
  return props.telemetry.chamberFanSpeed
}

function syncDraftsFromTelemetry(): void {
  if (!dirtyTargets.value.nozzle)
    nozzleInput.value = Math.round(props.telemetry.nozzleTargetTemp)
  if (!dirtyTargets.value.bed)
    bedInput.value = Math.round(props.telemetry.bedTargetTemp)

  for (const control of FAN_CONTROLS) {
    if (!draggingFans.value[control.key] && !committingFans.value[control.key])
      fanDrafts.value[control.key] = telemetryFanSpeed(control.key)
  }
}

watch(
  () => [
    props.telemetry.nozzleTargetTemp,
    props.telemetry.bedTargetTemp,
    props.telemetry.coolingFanSpeed,
    props.telemetry.auxFanSpeed,
    props.telemetry.chamberFanSpeed,
  ],
  () => {
    syncDraftsFromTelemetry()
  },
)

function beginSignal(): AbortController {
  activeAbortController?.abort()
  const controller = new AbortController()
  activeAbortController = controller
  return controller
}

function endSignal(controller: AbortController): void {
  if (activeAbortController === controller)
    activeAbortController = null
  if (!disposed)
    pendingAction.value = null
}

async function selectSpeed(level: PrintSpeedLevel): Promise<void> {
  if (controlsDisabled.value)
    return
  pendingAction.value = 'speed'
  const controller = beginSignal()
  try {
    await setPrintSpeed(level, controller.signal)
  }
  finally {
    endSignal(controller)
  }
}

async function applyPreset(preset: TemperaturePreset): Promise<void> {
  if (controlsDisabled.value)
    return
  pendingAction.value = 'temperature'
  const controller = beginSignal()
  try {
    const ok = await applyTempPresetApi(preset, controller.signal)
    if (ok && !disposed) {
      nozzleInput.value = preset.nozzle
      bedInput.value = preset.bed
      dirtyTargets.value = { nozzle: false, bed: false }
    }
  }
  finally {
    endSignal(controller)
  }
}

async function applyCustomTemperature(target: TemperatureTarget): Promise<void> {
  if (controlsDisabled.value)
    return

  const rawValue = target === 'nozzle'
    ? nozzleInput.value
    : bedInput.value
  const validation = validateTemperature(target, rawValue)
  if (!validation.ok) {
    toast.error(validation.error)
    return
  }

  pendingAction.value = 'temperature'
  const controller = beginSignal()
  try {
    const ok = await setTemperature(target, validation.celsius, controller.signal)
    if (ok && !disposed) {
      if (target === 'nozzle')
        nozzleInput.value = validation.celsius
      else
        bedInput.value = validation.celsius
      dirtyTargets.value[target] = false
    }
  }
  finally {
    endSignal(controller)
  }
}

function handleFanInput(fan: FanTarget, value: number): void {
  if (committingFans.value[fan])
    return
  draggingFans.value[fan] = true
  fanDrafts.value[fan] = value
}

function releaseFanDrag(fan: FanTarget): void {
  if (!draggingFans.value[fan])
    return
  draggingFans.value[fan] = false
}

function cancelFanDrag(fan: FanTarget): void {
  draggingFans.value[fan] = false
  if (!committingFans.value[fan])
    fanDrafts.value[fan] = telemetryFanSpeed(fan)
}

async function handleFanCommit(fan: FanTarget, value: number): Promise<void> {
  draggingFans.value[fan] = false
  const percent = Math.max(0, Math.min(100, Math.round(value)))
  fanDrafts.value[fan] = percent
  committingFans.value[fan] = true
  pendingAction.value = 'fan'
  const controller = beginSignal()

  try {
    const ok = await setFanSpeed(fan, percent, controller.signal)
    if (!ok && !disposed)
      fanDrafts.value[fan] = telemetryFanSpeed(fan)
  }
  finally {
    if (!disposed)
      committingFans.value[fan] = false
    endSignal(controller)
  }
}

async function jogAxis(axis: JogAxis, direction: 1 | -1): Promise<void> {
  if (axesDisabled.value)
    return
  const distance = Math.round(selectedStep.value * direction * 1000) / 1000
  pendingAction.value = 'jog'
  const controller = beginSignal()
  try {
    await jogPrinterAxis(axis, distance, controller.signal)
  }
  finally {
    endSignal(controller)
  }
}

async function homeAllAxes(): Promise<void> {
  if (axesDisabled.value)
    return
  pendingAction.value = 'home'
  const controller = beginSignal()
  try {
    await homePrinterAxes(controller.signal)
  }
  finally {
    endSignal(controller)
  }
}

onBeforeUnmount(() => {
  disposed = true
  activeAbortController?.abort()
  activeAbortController = null
})
</script>

<template>
  <Card>
    <CardHeader>
      <CardTitle class="text-sm font-semibold">
        Printer Controls
      </CardTitle>
    </CardHeader>

    <CardContent class="space-y-6">
      <Alert
        v-if="readOnly"
        role="status"
        class="border-amber-500/30 bg-amber-500/10 text-amber-200"
      >
        <Lock class="size-3.5 text-amber-300" />
        <AlertDescription class="text-xs text-amber-200">
          Read-only mode is active. Printer controls are disabled.
        </AlertDescription>
      </Alert>

      <Alert
        v-else-if="!printerConnected"
        role="status"
        class="border-border bg-muted/50 text-muted-foreground"
      >
        <WifiOff class="size-3.5 text-muted-foreground" />
        <AlertDescription class="text-xs">
          Printer is offline. Controls will unlock when connected.
        </AlertDescription>
      </Alert>

      <!-- Temperatures -->
      <section class="space-y-3">
        <div class="flex items-center justify-between gap-2">
          <h3 class="flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wider text-muted-foreground">
            <Thermometer class="size-3.5 text-orange-400" />
            <span>Temperatures</span>
          </h3>
          <Badge
            variant="secondary"
            class="font-normal tabular-nums text-muted-foreground"
          >
            Nozzle 0–{{ NOZZLE_MAX_TEMP }}°C · Bed 0–{{ BED_MAX_TEMP }}°C
          </Badge>
        </div>

        <div class="grid grid-cols-2 gap-2 sm:grid-cols-4">
          <Button
            v-for="preset in TEMPERATURE_PRESETS"
            :key="preset.id"
            variant="outline"
            :disabled="controlsDisabled"
            class="h-auto flex-col items-start gap-0.5 px-3 py-2 text-left"
            @click="applyPreset(preset)"
          >
            <span class="flex items-center gap-1 text-xs font-semibold text-foreground">
              <Snowflake
                v-if="preset.isCooldown"
                class="size-3.5 text-sky-400"
              />
              <Flame
                v-else
                class="size-3.5 text-orange-400"
              />
              <span>{{ preset.label }}</span>
            </span>
            <span class="text-[11px] font-normal tabular-nums text-muted-foreground">
              {{ preset.nozzle }}°C / {{ preset.bed }}°C
            </span>
          </Button>
        </div>

        <div class="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <form
            novalidate
            class="space-y-2 rounded-xl border border-border bg-muted/40 p-3"
            @submit.prevent="applyCustomTemperature('nozzle')"
          >
            <div class="flex items-baseline justify-between gap-2">
              <Label
                :for="nozzleInputId"
                class="text-xs font-medium text-foreground"
              >
                Nozzle Target
              </Label>
              <span class="text-[11px] tabular-nums text-muted-foreground">
                {{ telemetry.nozzleTemp.toFixed(1) }}°C / {{ telemetry.nozzleTargetTemp }}°C
              </span>
            </div>
            <div class="flex items-center gap-2">
              <NumberField
                :model-value="nozzleInput"
                :min="0"
                :max="NOZZLE_MAX_TEMP"
                :step="1"
                :disabled="controlsDisabled"
                class="min-w-0 flex-1"
                @update:model-value="(val) => { if (typeof val === 'number') { nozzleInput = val; dirtyTargets.nozzle = true } }"
              >
                <NumberFieldContent>
                  <NumberFieldDecrement />
                  <NumberFieldInput
                    :id="nozzleInputId"
                    class="h-10 bg-background tabular-nums"
                  />
                  <NumberFieldIncrement />
                </NumberFieldContent>
              </NumberField>
              <Button
                type="submit"
                size="sm"
                :disabled="controlsDisabled"
                class="h-10 px-3.5"
              >
                Apply
              </Button>
            </div>
          </form>

          <form
            novalidate
            class="space-y-2 rounded-xl border border-border bg-muted/40 p-3"
            @submit.prevent="applyCustomTemperature('bed')"
          >
            <div class="flex items-baseline justify-between gap-2">
              <Label
                :for="bedInputId"
                class="text-xs font-medium text-foreground"
              >
                Heatbed Target
              </Label>
              <span class="text-[11px] tabular-nums text-muted-foreground">
                {{ telemetry.bedTemp.toFixed(1) }}°C / {{ telemetry.bedTargetTemp }}°C
              </span>
            </div>
            <div class="flex items-center gap-2">
              <NumberField
                :model-value="bedInput"
                :min="0"
                :max="BED_MAX_TEMP"
                :step="1"
                :disabled="controlsDisabled"
                class="min-w-0 flex-1"
                @update:model-value="(val) => { if (typeof val === 'number') { bedInput = val; dirtyTargets.bed = true } }"
              >
                <NumberFieldContent>
                  <NumberFieldDecrement />
                  <NumberFieldInput
                    :id="bedInputId"
                    class="h-10 bg-background tabular-nums"
                  />
                  <NumberFieldIncrement />
                </NumberFieldContent>
              </NumberField>
              <Button
                type="submit"
                size="sm"
                :disabled="controlsDisabled"
                class="h-10 px-3.5"
              >
                Apply
              </Button>
            </div>
          </form>
        </div>
      </section>

      <Separator />

      <!-- Print Speed -->
      <section class="space-y-2">
        <h3 class="flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wider text-muted-foreground">
          <Gauge class="size-3.5" />
          <span>Print Speed</span>
        </h3>
        <ToggleGroup
          type="single"
          variant="outline"
          :spacing="2"
          :model-value="String(telemetry.speedLevel)"
          :disabled="controlsDisabled"
          aria-label="Print speed"
          class="grid w-full grid-cols-2 gap-2 sm:grid-cols-4"
          @update:model-value="(v) => { if (v) selectSpeed(Number(v) as PrintSpeedLevel) }"
        >
          <ToggleGroupItem
            v-for="option in SPEED_OPTIONS"
            :key="option.level"
            :value="String(option.level)"
            class="h-10 w-full border-border bg-secondary/40 text-foreground hover:bg-secondary data-[state=on]:border-primary data-[state=on]:bg-primary data-[state=on]:text-primary-foreground data-[state=on]:hover:bg-primary/90 data-[state=on]:hover:text-primary-foreground"
          >
            {{ option.label }}
          </ToggleGroupItem>
        </ToggleGroup>
      </section>

      <Separator />

      <!-- Fans -->
      <section class="space-y-3">
        <h3 class="flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wider text-muted-foreground">
          <Fan class="size-3.5 text-sky-400" />
          <span>Fans</span>
        </h3>

        <div class="space-y-4 rounded-xl border border-border bg-muted/40 p-3.5">
          <div
            v-for="fan in FAN_CONTROLS"
            :key="fan.key"
            class="space-y-2.5"
          >
            <div class="flex items-center justify-between gap-2 text-xs">
              <span class="font-medium text-foreground">
                {{ fan.label }}
              </span>
              <span class="font-semibold tabular-nums text-foreground">
                {{ fanDrafts[fan.key] }}%
              </span>
            </div>
            <Slider
              :model-value="[fanDrafts[fan.key]]"
              :min="0"
              :max="100"
              :step="1"
              :disabled="controlsDisabled"
              :aria-label="fan.label"
              @update:model-value="(val) => { if (val?.[0] !== undefined) handleFanInput(fan.key, val[0]) }"
              @value-commit="(val) => { if (val[0] !== undefined) handleFanCommit(fan.key, val[0]) }"
              @pointerup="releaseFanDrag(fan.key)"
              @pointercancel="cancelFanDrag(fan.key)"
              @focusout="releaseFanDrag(fan.key)"
            />
          </div>
        </div>
      </section>

      <Separator />

      <!-- Jog-Dial & Homing -->
      <section class="space-y-3">
        <div class="flex items-center justify-between gap-2">
          <h3 class="flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wider text-muted-foreground">
            <Move class="size-3.5 text-primary" />
            <span>Jog &amp; Homing</span>
          </h3>
          <Badge
            v-if="axesLockReason"
            variant="outline"
            class="border-amber-500/35 bg-amber-500/10 text-amber-200"
          >
            {{ axesLockReason }}
          </Badge>
        </div>

        <div class="space-y-2">
          <p class="text-xs text-muted-foreground">
            Step size
          </p>
          <ToggleGroup
            type="single"
            variant="outline"
            :spacing="2"
            :model-value="String(selectedStep)"
            :disabled="axesDisabled"
            aria-label="Jog step size"
            class="grid w-full grid-cols-4 gap-2"
            @update:model-value="(v) => { if (v) selectedStep = Number(v) as JogStep }"
          >
            <ToggleGroupItem
              v-for="step in JOG_STEP_OPTIONS"
              :key="step"
              :value="String(step)"
              class="h-10 w-full border-border bg-secondary/40 tabular-nums text-foreground hover:bg-secondary data-[state=on]:border-primary data-[state=on]:bg-primary data-[state=on]:text-primary-foreground data-[state=on]:hover:bg-primary/90 data-[state=on]:hover:text-primary-foreground"
            >
              {{ step }} mm
            </ToggleGroupItem>
          </ToggleGroup>
        </div>

        <div class="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-4 rounded-xl border border-border bg-muted/40 p-3.5">
          <div class="mx-auto grid w-full max-w-[240px] grid-cols-3 gap-2">
            <div />
            <Button
              variant="secondary"
              :disabled="axesDisabled"
              :aria-label="`Move Y +${selectedStep} mm`"
              class="h-12 flex-col gap-0.5 px-2"
              @click="jogAxis('Y', 1)"
            >
              <ArrowUp class="size-4" />
              <span class="text-[10px] leading-none text-muted-foreground">+Y</span>
            </Button>
            <div />

            <Button
              variant="secondary"
              :disabled="axesDisabled"
              :aria-label="`Move X -${selectedStep} mm`"
              class="h-12 flex-col gap-0.5 px-2"
              @click="jogAxis('X', -1)"
            >
              <ArrowLeft class="size-4" />
              <span class="text-[10px] leading-none text-muted-foreground">-X</span>
            </Button>

            <Button
              variant="default"
              :disabled="axesDisabled"
              aria-label="Home all axes"
              class="h-12 flex-col gap-0.5 px-2"
              @click="homeAllAxes"
            >
              <Home class="size-4" />
              <span class="text-[10px] leading-none">Home</span>
            </Button>

            <Button
              variant="secondary"
              :disabled="axesDisabled"
              :aria-label="`Move X +${selectedStep} mm`"
              class="h-12 flex-col gap-0.5 px-2"
              @click="jogAxis('X', 1)"
            >
              <ArrowRight class="size-4" />
              <span class="text-[10px] leading-none text-muted-foreground">+X</span>
            </Button>

            <div />
            <Button
              variant="secondary"
              :disabled="axesDisabled"
              :aria-label="`Move Y -${selectedStep} mm`"
              class="h-12 flex-col gap-0.5 px-2"
              @click="jogAxis('Y', -1)"
            >
              <ArrowDown class="size-4" />
              <span class="text-[10px] leading-none text-muted-foreground">-Y</span>
            </Button>
            <div />
          </div>

          <div class="flex flex-col items-center gap-2 border-l border-border pl-4">
            <Button
              variant="secondary"
              :disabled="axesDisabled"
              :aria-label="`Move Z +${selectedStep} mm`"
              class="h-12 w-16 flex-col gap-0.5 px-2"
              @click="jogAxis('Z', 1)"
            >
              <ArrowUp class="size-4" />
              <span class="text-[10px] leading-none text-muted-foreground">Z+</span>
            </Button>

            <span class="flex h-12 items-center justify-center text-xs font-medium tabular-nums text-muted-foreground">
              Z
            </span>

            <Button
              variant="secondary"
              :disabled="axesDisabled"
              :aria-label="`Move Z -${selectedStep} mm`"
              class="h-12 w-16 flex-col gap-0.5 px-2"
              @click="jogAxis('Z', -1)"
            >
              <ArrowDown class="size-4" />
              <span class="text-[10px] leading-none text-muted-foreground">Z-</span>
            </Button>
          </div>
        </div>
      </section>
    </CardContent>
  </Card>
</template>
