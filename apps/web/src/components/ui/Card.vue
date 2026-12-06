<script setup lang="ts">
import { cn } from '@/lib/utils'

defineProps<{
  class?: string
}>()
</script>

<template>
  <section :class="cn('rounded-xl border border-zinc-800 bg-zinc-900/70 p-4 shadow-sm', $props.class)">
    <slot />
  </section>
</template>
