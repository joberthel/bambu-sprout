<script setup lang="ts">
import type { TemperaturePreset, TemperatureTarget } from '@/lib/printerApi'
import { ChevronDown, Flame, Snowflake, Thermometer, X } from '@lucide/vue'
import { createReusableTemplate, useMediaQuery } from '@vueuse/core'
import { computed, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { Button } from '@/components/ui/button'
import {
  Drawer,
  DrawerClose,
  DrawerContent,
  DrawerDescription,
  DrawerHeader,
  DrawerTitle,
} from '@/components/ui/drawer'
import {
  NumberField,
  NumberFieldContent,
  NumberFieldDecrement,
  NumberFieldIncrement,
  NumberFieldInput,
} from '@/components/ui/number-field'
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from '@/components/ui/popover'
import {
  BED_MAX_TEMP,
  NOZZLE_MAX_TEMP,
  setTemperature,
  TEMPERATURE_PRESETS,
} from '@/lib/printerApi'

const props = withDefaults(defineProps<{
  target: TemperatureTarget
  label: string
  currentTemp: number
  targetTemp: number
  disabled?: boolean
  subtitle?: string
}>(), {
  disabled: false,
  subtitle: '',
})

const { t } = useI18n()
const isDesktop = useMediaQuery('(min-width: 768px)', { ssrWidth: 1024 })
const [DefineTrigger, ReuseTrigger] = createReusableTemplate()
const [DefineControls, ReuseControls] = createReusableTemplate()

const open = ref(false)
const pending = ref(false)
const draftTemp = ref<number>(Math.round(props.targetTemp))

const maxTemp = computed(() =>
  props.target === 'nozzle'
    ? NOZZLE_MAX_TEMP
    : BED_MAX_TEMP,
)

const isHeating = computed(() => props.targetTemp > 0)

watch(open, (isOpen) => {
  if (isOpen)
    draftTemp.value = Math.max(0, Math.min(maxTemp.value, Math.round(props.targetTemp)))
})

watch(() => props.targetTemp, (nextTarget) => {
  if (!open.value)
    draftTemp.value = Math.max(0, Math.min(maxTemp.value, Math.round(nextTarget)))
})

function presetTempForTarget(preset: TemperaturePreset): number {
  return props.target === 'nozzle'
    ? preset.nozzle
    : preset.bed
}

async function applyTargetTemp(celsius: number): Promise<void> {
  if (props.disabled || pending.value)
    return
  const clamped = Math.max(0, Math.min(maxTemp.value, Math.round(celsius)))
  pending.value = true
  try {
    const ok = await setTemperature(props.target, clamped)
    if (ok)
      open.value = false
  }
  finally {
    pending.value = false
  }
}
</script>

<template>
  <DefineTrigger>
    <button
      type="button"
      :disabled="disabled"
      :data-state="open ? 'open' : 'closed'"
      class="group flex w-full flex-col items-start justify-between gap-1 rounded-xl border border-border/80 bg-card/80 px-3 py-2.5 text-left transition-colors hover:border-border hover:bg-muted/60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-not-allowed disabled:opacity-60"
      @click="!isDesktop && !disabled ? (open = true) : undefined"
    >
      <div class="flex w-full items-center justify-between gap-1.5">
        <span class="flex items-center gap-1.5 text-xs font-medium text-muted-foreground">
          <Flame
            v-if="target === 'nozzle'"
            class="size-3.5"
            :class="isHeating ? 'text-orange-400' : 'text-muted-foreground'"
          />
          <Thermometer
            v-else
            class="size-3.5"
            :class="isHeating ? 'text-amber-400' : 'text-muted-foreground'"
          />
          <span>{{ label }}</span>
        </span>
        <ChevronDown class="size-3.5 text-muted-foreground/70 transition-transform group-data-[state=open]:rotate-180" />
      </div>

      <div class="flex w-full items-baseline justify-between gap-2">
        <span class="text-base font-semibold tabular-nums text-foreground">
          {{ currentTemp.toFixed(1) }}°C
        </span>
        <span
          class="text-[11px] tabular-nums"
          :class="isHeating ? 'text-orange-300' : 'text-muted-foreground'"
        >
          {{ targetTemp > 0 ? `→ ${targetTemp}°C` : t('common.status.off') }}
        </span>
      </div>

      <span
        v-if="subtitle"
        class="truncate text-[10px] text-muted-foreground"
      >
        {{ subtitle }}
      </span>
    </button>
  </DefineTrigger>

  <DefineControls>
    <div class="grid grid-cols-2 gap-2">
      <Button
        v-for="preset in TEMPERATURE_PRESETS"
        :key="preset.id"
        type="button"
        variant="outline"
        size="sm"
        :disabled="disabled || pending"
        class="h-10 justify-between px-3 text-xs md:h-8 md:px-2.5"
        @click="applyTargetTemp(presetTempForTarget(preset))"
      >
        <span class="flex items-center gap-1.5">
          <Snowflake
            v-if="preset.isCooldown"
            class="size-3.5 text-sky-400 md:size-3"
          />
          <Flame
            v-else
            class="size-3.5 text-orange-400 md:size-3"
          />
          <span>{{ t(preset.labelKey) }}</span>
        </span>
        <span class="tabular-nums text-muted-foreground">
          {{ presetTempForTarget(preset) }}°C
        </span>
      </Button>
    </div>

    <form
      class="flex items-center gap-2"
      @submit.prevent="applyTargetTemp(draftTemp)"
    >
      <NumberField
        v-model="draftTemp"
        :min="0"
        :max="maxTemp"
        :step="1"
        :disabled="disabled || pending"
        class="flex-1"
      >
        <NumberFieldContent>
          <NumberFieldDecrement class="h-10 w-10 md:h-9 md:w-8" />
          <NumberFieldInput
            :aria-label="t('dashboard.temperatures.targetAriaLabel', { label })"
            class="h-10 text-sm tabular-nums md:h-9"
          />
          <NumberFieldIncrement class="h-10 w-10 md:h-9 md:w-8" />
        </NumberFieldContent>
      </NumberField>
      <Button
        type="submit"
        size="sm"
        :disabled="disabled || pending"
        class="h-10 px-4 md:h-9 md:px-3"
      >
        {{ t('common.actions.set') }}
      </Button>
    </form>
  </DefineControls>

  <!-- Desktop: Inline Popover -->
  <Popover
    v-if="isDesktop"
    v-model:open="open"
  >
    <PopoverTrigger as-child>
      <ReuseTrigger />
    </PopoverTrigger>

    <PopoverContent
      align="start"
      class="w-72 space-y-3 p-3.5"
    >
      <div>
        <p class="text-xs font-semibold text-foreground">
          {{ t('dashboard.temperatures.title', { label }) }}
        </p>
        <p class="text-[11px] tabular-nums text-muted-foreground">
          {{ t('dashboard.temperatures.currentAndMax', { current: currentTemp.toFixed(1), max: maxTemp }) }}
        </p>
      </div>

      <ReuseControls />
    </PopoverContent>
  </Popover>

  <!-- Mobile: Bottom Drawer -->
  <template v-else>
    <ReuseTrigger />

    <Drawer v-model:open="open">
      <DrawerContent class="mx-auto max-w-2xl">
        <DrawerHeader class="flex-row items-start justify-between gap-3 border-b border-border pb-3 text-left">
          <div class="space-y-0.5">
            <DrawerTitle>{{ t('dashboard.temperatures.title', { label }) }}</DrawerTitle>
            <DrawerDescription class="tabular-nums">
              {{ t('dashboard.temperatures.currentAndMax', { current: currentTemp.toFixed(1), max: maxTemp }) }}
            </DrawerDescription>
          </div>
          <DrawerClose as-child>
            <Button
              type="button"
              variant="ghost"
              size="icon-sm"
              :aria-label="t('common.actions.close')"
            >
              <X class="size-4" />
            </Button>
          </DrawerClose>
        </DrawerHeader>

        <div class="space-y-4 px-4 pt-4 pb-[max(1.5rem,env(safe-area-inset-bottom))]">
          <ReuseControls />
        </div>
      </DrawerContent>
    </Drawer>
  </template>
</template>
