<script setup lang="ts">
import type { Component } from 'vue'
import type { HmsAlert, HmsSeverity } from '@/composables/usePrinterWs'
import { AlertOctagon, AlertTriangle, ChevronDown, ExternalLink, Info } from '@lucide/vue'
import { computed, ref, useId, watch } from 'vue'

const props = defineProps<{
  alerts: HmsAlert[]
}>()

const expanded = ref(false)
const detailsId = useId()

const SEVERITY_RANK: Record<HmsSeverity, number> = {
  info: 1,
  warning: 2,
  error: 3,
  fatal: 4,
}

const SEVERITY_LABEL: Record<HmsSeverity, string> = {
  info: 'Info',
  warning: 'Warning',
  error: 'Error',
  fatal: 'Fatal',
}

interface SeverityTheme {
  container: string
  icon: string
  badge: string
  divider: string
  focusRing: string
  link: string
}

const SEVERITY_THEMES: Record<HmsSeverity, SeverityTheme> = {
  fatal: {
    container: 'border-rose-500/45 bg-rose-950/55 text-rose-50',
    icon: 'text-rose-400',
    badge: 'border-rose-500/45 bg-rose-500/20 text-rose-200',
    divider: 'border-rose-500/25',
    focusRing: 'focus-visible:ring-rose-400',
    link: 'text-rose-300 hover:text-rose-100 focus-visible:ring-rose-400',
  },
  error: {
    container: 'border-rose-500/40 bg-rose-950/50 text-rose-50',
    icon: 'text-rose-400',
    badge: 'border-rose-500/40 bg-rose-500/20 text-rose-200',
    divider: 'border-rose-500/25',
    focusRing: 'focus-visible:ring-rose-400',
    link: 'text-rose-300 hover:text-rose-100 focus-visible:ring-rose-400',
  },
  warning: {
    container: 'border-amber-500/40 bg-amber-950/45 text-amber-50',
    icon: 'text-amber-400',
    badge: 'border-amber-500/40 bg-amber-500/20 text-amber-200',
    divider: 'border-amber-500/25',
    focusRing: 'focus-visible:ring-amber-400',
    link: 'text-amber-300 hover:text-amber-100 focus-visible:ring-amber-400',
  },
  info: {
    container: 'border-sky-500/40 bg-sky-950/45 text-sky-50',
    icon: 'text-sky-400',
    badge: 'border-sky-500/40 bg-sky-500/20 text-sky-200',
    divider: 'border-sky-500/25',
    focusRing: 'focus-visible:ring-sky-400',
    link: 'text-sky-300 hover:text-sky-100 focus-visible:ring-sky-400',
  },
}

function getSeverityIcon(severity: HmsSeverity): Component {
  if (severity === 'fatal' || severity === 'error')
    return AlertOctagon
  if (severity === 'warning')
    return AlertTriangle
  return Info
}

function isSafeWikiUrl(url: string | undefined): boolean {
  return typeof url === 'string' && url.startsWith('https://')
}

const sortedAlerts = computed<HmsAlert[]>(() =>
  [...props.alerts].sort((a, b) => (SEVERITY_RANK[b.severity] ?? 0) - (SEVERITY_RANK[a.severity] ?? 0)),
)

const primaryAlert = computed<HmsAlert | undefined>(() => sortedAlerts.value[0])

const highestSeverity = computed<HmsSeverity>(() => primaryAlert.value?.severity ?? 'info')

const bannerTheme = computed<SeverityTheme>(() => SEVERITY_THEMES[highestSeverity.value])

const bannerIcon = computed<Component>(() => getSeverityIcon(highestSeverity.value))

const isUrgent = computed(() =>
  highestSeverity.value === 'fatal' || highestSeverity.value === 'error',
)

const alertCountLabel = computed(() => {
  const count = sortedAlerts.value.length
  return count === 1
    ? '1 active printer alert'
    : `${count} active printer alerts`
})

watch(() => props.alerts.length, (nextLength) => {
  if (nextLength === 0)
    expanded.value = false
})
</script>

<template>
  <section
    v-if="primaryAlert"
    :role="isUrgent ? 'alert' : 'status'"
    :aria-live="isUrgent ? 'assertive' : 'polite'"
    class="overflow-hidden rounded-xl border shadow-sm transition-colors"
    :class="bannerTheme.container"
  >
    <button
      type="button"
      class="flex w-full items-start gap-3 px-4 py-3 text-left transition-colors hover:bg-white/[0.03] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset"
      :class="bannerTheme.focusRing"
      :aria-expanded="expanded"
      :aria-controls="detailsId"
      @click="expanded = !expanded"
    >
      <component
        :is="bannerIcon"
        class="mt-0.5 h-5 w-5 shrink-0"
        :class="bannerTheme.icon"
        aria-hidden="true"
      />

      <div class="min-w-0 flex-1 space-y-1">
        <div class="flex flex-wrap items-center gap-2">
          <span
            class="inline-flex items-center rounded-full border px-2 py-0.5 text-[11px] font-semibold uppercase tracking-wide"
            :class="bannerTheme.badge"
          >
            {{ SEVERITY_LABEL[highestSeverity] }}
          </span>
          <span class="text-xs font-medium opacity-85">
            {{ alertCountLabel }}
          </span>
        </div>

        <p class="text-sm font-medium leading-snug">
          {{ primaryAlert.message }}
        </p>
      </div>

      <span class="mt-0.5 flex shrink-0 items-center gap-1 text-xs font-medium opacity-80">
        <span class="hidden sm:inline">{{ expanded ? 'Hide' : 'Details' }}</span>
        <ChevronDown
          class="h-4 w-4 transition-transform duration-200"
          :class="expanded ? 'rotate-180' : ''"
          aria-hidden="true"
        />
      </span>
    </button>

    <div
      v-if="expanded"
      :id="detailsId"
      class="border-t bg-zinc-950/45 px-4 py-3"
      :class="bannerTheme.divider"
    >
      <ul class="space-y-2.5">
        <li
          v-for="(alert, index) in sortedAlerts"
          :key="`${alert.id}-${index}`"
          class="rounded-lg border bg-zinc-950/60 p-3"
          :class="SEVERITY_THEMES[alert.severity].divider"
        >
          <div class="flex flex-wrap items-center justify-between gap-2">
            <div class="flex flex-wrap items-center gap-2">
              <span
                class="inline-flex items-center rounded-full border px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wide"
                :class="SEVERITY_THEMES[alert.severity].badge"
              >
                {{ SEVERITY_LABEL[alert.severity] }}
              </span>
              <code class="rounded bg-zinc-900 px-1.5 py-0.5 font-mono text-[11px] text-zinc-300">
                HMS_{{ alert.id }}
              </code>
            </div>

            <a
              v-if="isSafeWikiUrl(alert.wikiUrl)"
              :href="alert.wikiUrl"
              target="_blank"
              rel="noopener noreferrer"
              :aria-label="`Open Bambu Wiki guide for HMS_${alert.id}`"
              class="inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-xs font-medium underline-offset-2 hover:underline focus-visible:outline-none focus-visible:ring-2"
              :class="SEVERITY_THEMES[alert.severity].link"
            >
              <span>Bambu Wiki</span>
              <ExternalLink class="h-3.5 w-3.5" aria-hidden="true" />
            </a>
          </div>

          <p class="mt-2 text-xs leading-relaxed text-zinc-200">
            {{ alert.message }}
          </p>
        </li>
      </ul>
    </div>
  </section>
</template>
