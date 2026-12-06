<script setup lang="ts">
import { X } from '@lucide/vue'
import { nextTick, onBeforeUnmount, ref, useId, watch } from 'vue'
import { cn } from '@/lib/utils'

const props = withDefaults(defineProps<{
  open: boolean
  title?: string
  description?: string
  class?: string
}>(), {
  title: undefined,
  description: undefined,
  class: undefined,
})

const emit = defineEmits<{
  'update:open': [value: boolean]
  'close': []
}>()

const baseId = useId()
const titleId = `${baseId}-title`
const descriptionId = `${baseId}-description`
const panelRef = ref<HTMLElement | null>(null)

let previousActiveElement: HTMLElement | null = null
let previousOverflow: string | null = null

function closeDrawer(): void {
  emit('update:open', false)
  emit('close')
}

function handleKeydown(event: KeyboardEvent): void {
  if (event.key === 'Escape') {
    event.preventDefault()
    closeDrawer()
  }
}

function lockDocument(): void {
  if (typeof document === 'undefined')
    return
  previousActiveElement = document.activeElement instanceof HTMLElement
    ? document.activeElement
    : null
  if (previousOverflow === null) {
    previousOverflow = document.body.style.overflow
    document.body.style.overflow = 'hidden'
  }
  document.addEventListener('keydown', handleKeydown)
}

function unlockDocument(restoreFocus: boolean): void {
  if (typeof document === 'undefined')
    return
  document.removeEventListener('keydown', handleKeydown)
  if (previousOverflow !== null) {
    document.body.style.overflow = previousOverflow
    previousOverflow = null
  }
  if (restoreFocus && previousActiveElement && previousActiveElement.isConnected)
    previousActiveElement.focus()
  previousActiveElement = null
}

watch(() => props.open, async (isOpen, wasOpen) => {
  if (isOpen) {
    lockDocument()
    await nextTick()
    panelRef.value?.focus()
  }
  else if (wasOpen) {
    unlockDocument(true)
  }
}, { immediate: true })

onBeforeUnmount(() => {
  unlockDocument(false)
})
</script>

<template>
  <Teleport to="body">
    <Transition
      enter-active-class="transition duration-200 ease-out"
      enter-from-class="opacity-0"
      enter-to-class="opacity-100"
      leave-active-class="transition duration-150 ease-in"
      leave-from-class="opacity-100"
      leave-to-class="opacity-0"
    >
      <div
        v-if="open"
        class="fixed inset-0 z-50 flex items-end justify-center"
      >
        <div
          aria-hidden="true"
          class="fixed inset-0 bg-black/75 backdrop-blur-xs"
          @click="closeDrawer"
        />

        <div
          ref="panelRef"
          role="dialog"
          aria-modal="true"
          :aria-labelledby="title ? titleId : undefined"
          :aria-describedby="description ? descriptionId : undefined"
          tabindex="-1"
          :class="cn(
            'relative z-10 flex max-h-[85dvh] w-full max-w-2xl flex-col rounded-t-2xl border-t border-x border-zinc-800 bg-zinc-950 shadow-2xl focus:outline-none',
            props.class,
          )"
        >
          <div class="sticky top-0 z-10 rounded-t-2xl border-b border-zinc-800/80 bg-zinc-950/95 px-4 pt-3 pb-3 backdrop-blur-sm">
            <div
              aria-hidden="true"
              class="mx-auto mb-3 h-1 w-10 rounded-full bg-zinc-700"
            />
            <div class="flex items-start justify-between gap-3">
              <div class="min-w-0">
                <h2
                  v-if="title"
                  :id="titleId"
                  class="truncate text-base font-semibold text-zinc-100"
                >
                  {{ title }}
                </h2>
                <p
                  v-if="description"
                  :id="descriptionId"
                  class="mt-0.5 text-xs text-zinc-400"
                >
                  {{ description }}
                </p>
              </div>
              <button
                type="button"
                aria-label="Close drawer"
                class="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg border border-zinc-800 bg-zinc-900 text-zinc-300 transition hover:bg-zinc-800 hover:text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-500"
                @click="closeDrawer"
              >
                <X class="h-4 w-4" />
              </button>
            </div>
          </div>

          <div class="overflow-y-auto px-4 pt-4 pb-[max(1.25rem,env(safe-area-inset-bottom))]">
            <slot />
          </div>
        </div>
      </div>
    </Transition>
  </Teleport>
</template>
