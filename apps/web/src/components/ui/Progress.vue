<script setup lang="ts">
import { computed } from 'vue'
import { cn } from '@/lib/utils'

const props = withDefaults(defineProps<{
  modelValue?: number
  max?: number
  ariaLabel?: string
  class?: string
  indicatorClass?: string
}>(), {
  modelValue: 0,
  max: 100,
  ariaLabel: 'Progress',
  class: undefined,
  indicatorClass: undefined,
})

const safeMax = computed(() => (
  Number.isFinite(props.max) && props.max > 0
    ? props.max
    : 100
))

const clampedValue = computed(() => {
  const numeric = Number.isFinite(props.modelValue)
    ? props.modelValue
    : 0
  return Math.max(0, Math.min(safeMax.value, Math.round(numeric)))
})

const percentage = computed(() => (clampedValue.value / safeMax.value) * 100)
</script>

<template>
  <div
    role="progressbar"
    :aria-label="ariaLabel"
    :aria-valuenow="clampedValue"
    aria-valuemin="0"
    :aria-valuemax="safeMax"
    :class="cn('h-2 w-full overflow-hidden rounded-full bg-zinc-800', props.class)"
  >
    <div
      :class="cn('h-full rounded-full bg-emerald-500 transition-all duration-300', props.indicatorClass)"
      :style="{ width: `${percentage}%` }"
    />
  </div>
</template>
