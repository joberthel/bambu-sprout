<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, ref, useId, useSlots, watch } from 'vue'
import Button from '@/components/ui/Button.vue'

const props = withDefaults(defineProps<{
  open: boolean
  title: string
  description?: string
  confirmLabel?: string
  cancelLabel?: string
  confirmVariant?: 'default' | 'secondary' | 'destructive' | 'ghost'
  loading?: boolean
  disabled?: boolean
}>(), {
  description: undefined,
  confirmLabel: 'Confirm',
  cancelLabel: 'Cancel',
  confirmVariant: 'destructive',
  loading: false,
  disabled: false,
})

const emit = defineEmits<{
  'update:open': [value: boolean]
  'confirm': []
  'cancel': []
}>()

const slots = useSlots()
const baseId = useId()
const titleId = `${baseId}-title`
const descriptionId = `${baseId}-description`
const dialogRef = ref<HTMLElement | null>(null)

let previousActiveElement: HTMLElement | null = null
let previousOverflow: string | null = null

const hasDescription = computed(() => Boolean(props.description || slots.description))

function requestCancel(): void {
  if (props.loading)
    return
  emit('cancel')
  emit('update:open', false)
}

function requestConfirm(): void {
  if (props.loading || props.disabled)
    return
  emit('confirm')
}

function handleKeydown(event: KeyboardEvent): void {
  if (event.key === 'Escape') {
    event.preventDefault()
    requestCancel()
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
    dialogRef.value?.focus()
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
      enter-active-class="transition duration-150 ease-out"
      enter-from-class="opacity-0"
      enter-to-class="opacity-100"
      leave-active-class="transition duration-120 ease-in"
      leave-from-class="opacity-100"
      leave-to-class="opacity-0"
    >
      <div
        v-if="open"
        class="fixed inset-0 z-50 flex items-center justify-center p-4"
      >
        <div
          aria-hidden="true"
          class="fixed inset-0 bg-black/75 backdrop-blur-xs"
          @click="requestCancel"
        />

        <div
          ref="dialogRef"
          role="alertdialog"
          aria-modal="true"
          :aria-labelledby="titleId"
          :aria-describedby="hasDescription ? descriptionId : undefined"
          tabindex="-1"
          class="relative z-10 w-full max-w-sm rounded-2xl border border-zinc-800 bg-zinc-950 p-5 shadow-2xl focus:outline-none"
        >
          <div class="space-y-2">
            <h2
              :id="titleId"
              class="text-base font-semibold text-zinc-100"
            >
              {{ title }}
            </h2>
            <p
              v-if="hasDescription"
              :id="descriptionId"
              class="text-sm leading-relaxed text-zinc-400"
            >
              <slot name="description">
                {{ description }}
              </slot>
            </p>
          </div>

          <div class="mt-5 flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
            <slot
              name="footer"
              :cancel="requestCancel"
              :confirm="requestConfirm"
              :loading="loading"
              :disabled="disabled"
            >
              <Button
                variant="secondary"
                class="h-10 w-full sm:w-auto"
                :disabled="loading"
                @click="requestCancel"
              >
                {{ cancelLabel }}
              </Button>
              <Button
                :variant="confirmVariant"
                class="h-10 w-full sm:w-auto"
                :disabled="loading || disabled"
                @click="requestConfirm"
              >
                {{ loading ? 'Working...' : confirmLabel }}
              </Button>
            </slot>
          </div>
        </div>
      </div>
    </Transition>
  </Teleport>
</template>
