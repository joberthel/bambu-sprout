<script setup lang="ts">
import { computed, useId } from 'vue'
import { cn } from '@/lib/utils'

const props = withDefaults(defineProps<{
  modelValue: number
  min?: number
  max?: number
  step?: number
  label?: string
  unit?: string
  disabled?: boolean
  ariaLabel?: string
  id?: string
  class?: string
}>(), {
  min: 0,
  max: 100,
  step: 1,
  label: undefined,
  unit: '',
  disabled: false,
  ariaLabel: undefined,
  id: undefined,
  class: undefined,
})

const emit = defineEmits<{
  'update:modelValue': [value: number]
  'change': [value: number]
}>()

const fallbackId = useId()
const inputId = computed(() => props.id ?? fallbackId)

function parseInputValue(event: Event): number {
  const target = event.target as HTMLInputElement
  const numeric = Number(target.value)
  return Number.isFinite(numeric)
    ? numeric
    : props.min
}

function handleInput(event: Event): void {
  emit('update:modelValue', parseInputValue(event))
}

function handleChange(event: Event): void {
  emit('change', parseInputValue(event))
}
</script>

<template>
  <div :class="cn('space-y-2', props.class)">
    <div
      v-if="label"
      class="flex items-center justify-between gap-2 text-xs"
    >
      <label
        :for="inputId"
        class="font-medium text-zinc-300"
      >
        {{ label }}
      </label>
      <span class="font-semibold tabular-nums text-zinc-100">
        {{ modelValue }}{{ unit }}
      </span>
    </div>

    <input
      :id="inputId"
      type="range"
      :min="min"
      :max="max"
      :step="step"
      :value="modelValue"
      :disabled="disabled"
      :aria-label="!label ? (ariaLabel ?? 'Slider') : undefined"
      :aria-valuetext="unit ? `${modelValue}${unit}` : undefined"
      class="h-9 w-full cursor-pointer appearance-none rounded-lg bg-transparent py-2 accent-emerald-500 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-500 disabled:cursor-not-allowed disabled:opacity-50 [&::-webkit-slider-runnable-track]:h-2 [&::-webkit-slider-runnable-track]:rounded-full [&::-webkit-slider-runnable-track]:bg-zinc-800 [&::-webkit-slider-thumb]:-mt-1.5 [&::-webkit-slider-thumb]:h-5 [&::-webkit-slider-thumb]:w-5 [&::-webkit-slider-thumb]:appearance-none [&::-webkit-slider-thumb]:rounded-full [&::-webkit-slider-thumb]:border-2 [&::-webkit-slider-thumb]:border-zinc-950 [&::-webkit-slider-thumb]:bg-emerald-500 [&::-webkit-slider-thumb]:shadow-sm [&::-moz-range-track]:h-2 [&::-moz-range-track]:rounded-full [&::-moz-range-track]:bg-zinc-800 [&::-moz-range-thumb]:h-5 [&::-moz-range-thumb]:w-5 [&::-moz-range-thumb]:rounded-full [&::-moz-range-thumb]:border-2 [&::-moz-range-thumb]:border-zinc-950 [&::-moz-range-thumb]:bg-emerald-500 [&::-moz-range-thumb]:shadow-sm"
      @input="handleInput"
      @change="handleChange"
    >
  </div>
</template>
