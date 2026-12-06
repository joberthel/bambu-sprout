<script setup lang="ts">
import { onMounted, ref } from 'vue'
import Button from '@/components/ui/Button.vue'
import Card from '@/components/ui/Card.vue'

interface SdCardFile {
  name: string
  path: string
  size: number
  modifiedAt: string
}

const prints = ref<SdCardFile[]>([])
const loading = ref(false)
const error = ref<string | null>(null)

async function refresh(): Promise<void> {
  loading.value = true
  error.value = null
  try {
    const response = await fetch('/api/files')
    if (!response.ok)
      throw new Error('Failed to load SD card files')
    const data = await response.json() as { prints: SdCardFile[] }
    prints.value = data.prints
  }
  catch (err) {
    error.value = err instanceof Error
      ? err.message
      : 'Unable to reach printer FTPS'
  }
  finally {
    loading.value = false
  }
}

onMounted(refresh)
</script>

<template>
  <Card class="space-y-3">
    <div class="flex items-center justify-between">
      <h2 class="text-sm font-semibold text-zinc-200">
        MicroSD Files
      </h2>
      <Button size="sm" variant="secondary" :disabled="loading" @click="refresh">
        {{ loading ? 'Loading...' : 'Refresh' }}
      </Button>
    </div>

    <p v-if="error" class="text-xs text-amber-400">
      {{ error }}
    </p>
    <p v-else-if="prints.length === 0" class="text-xs text-zinc-400">
      No .3mf or .gcode files found.
    </p>

    <ul v-else class="divide-y divide-zinc-800 text-xs">
      <li
        v-for="file in prints"
        :key="file.path"
        class="flex items-center justify-between py-2"
      >
        <span class="truncate pr-2 font-medium text-zinc-200">{{ file.name }}</span>
        <span class="shrink-0 text-zinc-400">{{ Math.round(file.size / 1024) }} KB</span>
      </li>
    </ul>
  </Card>
</template>
