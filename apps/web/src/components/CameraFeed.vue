<script setup lang="ts">
import { ref } from 'vue'
import Card from '@/components/ui/Card.vue'

const streamError = ref(false)
const streamUrl = ref('/api/camera/stream.mp4')

function reloadStream(): void {
  streamError.value = false
  streamUrl.value = `/api/camera/stream.mp4?t=${Date.now()}`
}
</script>

<template>
  <Card class="overflow-hidden p-0">
    <div class="relative aspect-video w-full bg-black">
      <video
        v-if="!streamError"
        :src="streamUrl"
        autoplay
        muted
        playsinline
        class="h-full w-full object-contain"
        @error="streamError = true"
      />
      <div
        v-else
        class="flex h-full w-full flex-col items-center justify-center gap-2 text-sm text-zinc-400"
      >
        <span>Camera stream unavailable</span>
        <button
          type="button"
          class="rounded-md bg-zinc-800 px-3 py-1 text-xs text-zinc-200 hover:bg-zinc-700"
          @click="reloadStream"
        >
          Retry
        </button>
      </div>
    </div>
  </Card>
</template>
