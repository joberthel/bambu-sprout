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
      class="h-2 w-full cursor-pointer appearance-none rounded-full bg-zinc-800 accent-emerald-500 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-500 disabled:cursor-not-allowed disabled:opacity-50"
      @input="handleInput"
      @change="handleChange"
    >
  </div>
</template>
