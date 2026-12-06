<script setup lang="ts">
import { computed, onBeforeUpdate, ref, useId } from 'vue'
import { cn } from '@/lib/utils'

export interface TabItem {
  value: string
  label: string
  count?: number
  disabled?: boolean
}

const props = withDefaults(defineProps<{
  modelValue: string
  tabs: ReadonlyArray<TabItem>
  ariaLabel?: string
  class?: string
}>(), {
  ariaLabel: 'Tabs',
  class: undefined,
})

const emit = defineEmits<{
  'update:modelValue': [value: string]
}>()

const baseId = useId()
const tabButtonRefs = ref<Array<HTMLButtonElement | null>>([])

const focusableIndex = computed(() => {
  const activeIndex = props.tabs.findIndex(tab => tab.value === props.modelValue && !tab.disabled)
  if (activeIndex >= 0)
    return activeIndex
  return props.tabs.findIndex(tab => !tab.disabled)
})

function setTabButtonRef(el: unknown, index: number): void {
  tabButtonRefs.value[index] = el instanceof HTMLButtonElement
    ? el
    : null
}

onBeforeUpdate(() => {
  tabButtonRefs.value = []
})

function selectTab(value: string): void {
  if (value !== props.modelValue)
    emit('update:modelValue', value)
}

function focusAndSelect(index: number): void {
  const target = props.tabs[index]
  if (!target || target.disabled)
    return
  selectTab(target.value)
  tabButtonRefs.value[index]?.focus()
}

function findNextEnabledIndex(startIndex: number, step: 1 | -1): number {
  const total = props.tabs.length
  for (let offset = 1; offset <= total; offset += 1) {
    const candidateIndex = (startIndex + offset * step + total) % total
    if (!props.tabs[candidateIndex]?.disabled)
      return candidateIndex
  }
  return startIndex
}

function handleKeydown(event: KeyboardEvent, index: number): void {
  if (props.tabs.length === 0)
    return

  if (event.key === 'ArrowRight') {
    event.preventDefault()
    focusAndSelect(findNextEnabledIndex(index, 1))
  }
  else if (event.key === 'ArrowLeft') {
    event.preventDefault()
    focusAndSelect(findNextEnabledIndex(index, -1))
  }
  else if (event.key === 'Home') {
    event.preventDefault()
    const firstEnabled = props.tabs.findIndex(tab => !tab.disabled)
    if (firstEnabled >= 0)
      focusAndSelect(firstEnabled)
  }
  else if (event.key === 'End') {
    event.preventDefault()
    for (let i = props.tabs.length - 1; i >= 0; i -= 1) {
      if (!props.tabs[i]?.disabled) {
        focusAndSelect(i)
        break
      }
    }
  }
}
</script>

<template>
  <div
    role="tablist"
    :aria-label="ariaLabel"
    :class="cn('inline-flex w-full items-center gap-1 rounded-xl border border-zinc-800 bg-zinc-950/80 p-1', props.class)"
  >
    <button
      v-for="(tab, index) in tabs"
      :id="`${baseId}-tab-${tab.value}`"
      :key="tab.value"
      :ref="(el) => { setTabButtonRef(el, index) }"
      type="button"
      role="tab"
      :disabled="tab.disabled"
      :aria-selected="tab.value === modelValue"
      :tabindex="index === focusableIndex ? 0 : -1"
      class="flex flex-1 items-center justify-center gap-1.5 rounded-lg px-3 py-2 text-xs font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-500 disabled:pointer-events-none disabled:opacity-45"
      :class="tab.value === modelValue
        ? 'bg-zinc-800 text-zinc-100 shadow-xs'
        : 'text-zinc-400 hover:text-zinc-200'"
      @click="selectTab(tab.value)"
      @keydown="handleKeydown($event, index)"
    >
      <span>{{ tab.label }}</span>
      <span
        v-if="tab.count !== undefined"
        class="rounded-full px-1.5 py-0.5 text-[10px] tabular-nums"
        :class="tab.value === modelValue
          ? 'bg-zinc-700 text-zinc-200'
          : 'bg-zinc-900 text-zinc-500'"
      >
        {{ tab.count }}
      </span>
    </button>
  </div>
</template>
