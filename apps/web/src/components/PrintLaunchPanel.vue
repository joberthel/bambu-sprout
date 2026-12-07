<script setup lang="ts">
import { computed, useId } from 'vue'
import {
  Accordion,
  AccordionContent,
  AccordionItem,
  AccordionTrigger,
} from '@/components/ui/accordion'
import { Label } from '@/components/ui/label'
import {
  NumberField,
  NumberFieldContent,
  NumberFieldDecrement,
  NumberFieldIncrement,
  NumberFieldInput,
} from '@/components/ui/number-field'
import { Switch } from '@/components/ui/switch'

interface ToggleOption {
  id: string
  label: string
  description: string
  modelValue: boolean
  onUpdate: (value: boolean) => void
}

const props = withDefaults(defineProps<{
  isThreeMf?: boolean
  plateNumber?: string | number
  plateError?: string | null
  bedLeveling: boolean
  flowCalibration: boolean
  recordTimelapse?: boolean
  useAms: boolean
  hasAms?: boolean
  showTimelapse?: boolean
  disabled?: boolean
}>(), {
  isThreeMf: false,
  plateNumber: '1',
  plateError: null,
  recordTimelapse: false,
  hasAms: false,
  showTimelapse: true,
  disabled: false,
})

const emit = defineEmits<{
  'update:plateNumber': [value: string | number]
  'update:bedLeveling': [value: boolean]
  'update:flowCalibration': [value: boolean]
  'update:recordTimelapse': [value: boolean]
  'update:useAms': [value: boolean]
}>()

const baseId = useId()
const plateInputId = `${baseId}-plate`
const plateErrorId = `${baseId}-plate-error`

const numericPlateModel = computed<number | undefined>({
  get() {
    if (typeof props.plateNumber === 'number') {
      return Number.isFinite(props.plateNumber)
        ? props.plateNumber
        : undefined
    }
    const trimmed = String(props.plateNumber ?? '').trim()
    if (!trimmed)
      return undefined
    const parsed = Number(trimmed)
    return Number.isFinite(parsed)
      ? parsed
      : undefined
  },
  set(value) {
    if (value === undefined || !Number.isFinite(value)) {
      emit('update:plateNumber', '')
      return
    }
    emit('update:plateNumber', value)
  },
})

const activeSummary = computed(() => {
  const parts: string[] = []
  if (props.isThreeMf && numericPlateModel.value !== undefined)
    parts.push(`Plate ${numericPlateModel.value}`)
  if (props.bedLeveling)
    parts.push('Auto Leveling')
  if (props.flowCalibration)
    parts.push('Flow Cal.')
  if (props.showTimelapse && props.recordTimelapse)
    parts.push('Timelapse')
  if (props.useAms)
    parts.push('AMS')
  return parts.length > 0
    ? parts.join(' · ')
    : 'None'
})

const toggleOptions = computed<ToggleOption[]>(() => {
  const options: ToggleOption[] = [
    {
      id: `${baseId}-bed-leveling`,
      label: 'Auto Bed Leveling',
      description: 'Probe bed mesh before starting',
      modelValue: props.bedLeveling,
      onUpdate: value => emit('update:bedLeveling', value),
    },
    {
      id: `${baseId}-flow-calibration`,
      label: 'Flow Dynamics Calibration',
      description: 'Run extrusion flow calibration',
      modelValue: props.flowCalibration,
      onUpdate: value => emit('update:flowCalibration', value),
    },
  ]

  if (props.showTimelapse) {
    options.push({
      id: `${baseId}-record-timelapse`,
      label: 'Record Timelapse',
      description: 'Capture timelapse video to printer storage',
      modelValue: props.recordTimelapse,
      onUpdate: value => emit('update:recordTimelapse', value),
    })
  }

  options.push({
    id: `${baseId}-use-ams`,
    label: 'Use AMS',
    description: props.hasAms
      ? 'Feed filament from connected AMS unit'
      : 'No AMS detected — will use external spool if off',
    modelValue: props.useAms,
    onUpdate: value => emit('update:useAms', value),
  })

  return options
})
</script>

<template>
  <Accordion
    type="single"
    collapsible
    class="rounded-xl border border-border bg-muted/25 px-3"
  >
    <AccordionItem value="print-options">
      <AccordionTrigger class="items-center gap-2 py-2.5 text-xs font-medium text-foreground hover:no-underline">
        <div class="flex min-w-0 flex-1 items-center justify-between gap-2">
          <span class="shrink-0">Print Options</span>
          <span
            class="truncate text-[11px] font-normal"
            :class="plateError ? 'text-destructive' : 'text-muted-foreground'"
          >
            {{ plateError ? 'Invalid plate' : activeSummary }}
          </span>
        </div>
      </AccordionTrigger>

      <AccordionContent class="space-y-2 pb-3 pt-0.5">
        <div
          v-if="isThreeMf"
          class="space-y-1.5 rounded-xl border border-border bg-background/50 px-3 py-2.5"
        >
          <div class="flex items-center justify-between gap-3">
            <div>
              <Label :for="plateInputId" class="text-xs font-medium text-foreground">
                Build Plate
              </Label>
              <p class="text-[11px] text-muted-foreground">
                Plate index inside the .3mf project (1–32)
              </p>
            </div>
            <NumberField
              :id="plateInputId"
              v-model="numericPlateModel"
              :min="1"
              :max="32"
              :step="1"
              :disabled="disabled"
              class="w-28"
            >
              <NumberFieldContent>
                <NumberFieldDecrement />
                <NumberFieldInput
                  :aria-invalid="plateError ? 'true' : undefined"
                  :aria-describedby="plateError ? plateErrorId : undefined"
                  class="h-9 text-xs font-semibold tabular-nums md:text-xs"
                />
                <NumberFieldIncrement />
              </NumberFieldContent>
            </NumberField>
          </div>
          <p
            v-if="plateError"
            :id="plateErrorId"
            role="alert"
            class="text-[11px] text-destructive"
          >
            {{ plateError }}
          </p>
        </div>

        <Label
          v-for="option in toggleOptions"
          :key="option.id"
          :for="option.id"
          class="cursor-pointer justify-between gap-3 rounded-xl border border-border bg-background/50 px-3 py-2.5"
        >
          <div class="space-y-0.5">
            <span class="block text-xs font-medium text-foreground">{{ option.label }}</span>
            <span class="block text-[11px] font-normal text-muted-foreground">{{ option.description }}</span>
          </div>
          <Switch
            :id="option.id"
            :model-value="option.modelValue"
            :disabled="disabled"
            @update:model-value="option.onUpdate"
          />
        </Label>
      </AccordionContent>
    </AccordionItem>
  </Accordion>
</template>
