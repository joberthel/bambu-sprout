<script setup lang="ts">
import { cva } from 'class-variance-authority'
import { computed } from 'vue'
import { cn } from '@/lib/utils'

export type BadgeVariant = 'default' | 'secondary' | 'success' | 'warning' | 'destructive' | 'outline'

const props = withDefaults(defineProps<{
  variant?: BadgeVariant
  class?: string
}>(), {
  variant: 'default',
  class: undefined,
})

const badgeVariants = cva(
  'inline-flex items-center gap-1.5 rounded-full border px-2.5 py-0.5 text-xs font-medium transition-colors',
  {
    variants: {
      variant: {
        default: 'border-emerald-500/30 bg-emerald-500/15 text-emerald-300',
        secondary: 'border-zinc-700 bg-zinc-800 text-zinc-300',
        success: 'border-emerald-500/30 bg-emerald-500/15 text-emerald-400',
        warning: 'border-amber-500/30 bg-amber-500/15 text-amber-300',
        destructive: 'border-rose-500/30 bg-rose-500/15 text-rose-400',
        outline: 'border-zinc-700 bg-transparent text-zinc-300',
      },
    },
    defaultVariants: {
      variant: 'default',
    },
  },
)

const classes = computed(() =>
  cn(badgeVariants({ variant: props.variant }), props.class),
)
</script>

<template>
  <span :class="classes">
    <slot />
  </span>
</template>
