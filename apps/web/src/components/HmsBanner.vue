<script setup lang="ts">
import type { Component } from 'vue'
import type { HmsAlert, HmsSeverity } from '@/composables/usePrinterWs'
import { AlertOctagon, AlertTriangle, ChevronDown, ExternalLink, Info } from '@lucide/vue'
import { computed, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { Alert, AlertAction, AlertDescription, AlertTitle } from '@/components/ui/alert'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible'

const props = defineProps<{
  alerts: HmsAlert[]
}>()

const { t } = useI18n()
const expanded = ref(false)

const SEVERITY_RANK: Record<HmsSeverity, number> = {
  info: 1,
  warning: 2,
  error: 3,
  fatal: 4,
}

const SEVERITY_LABEL_KEY: Record<HmsSeverity, string> = {
  info: 'dashboard.hms.severity.info',
  warning: 'dashboard.hms.severity.warning',
  error: 'dashboard.hms.severity.error',
  fatal: 'dashboard.hms.severity.fatal',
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
    container: 'border-rose-400/70 bg-rose-950/75 text-rose-50',
    icon: 'text-rose-300',
    badge: 'border-rose-400/70 bg-rose-500/30 text-rose-100',
    divider: 'border-rose-400/40',
    focusRing: 'focus-visible:ring-rose-300',
    link: 'text-rose-200 hover:text-rose-50 focus-visible:ring-rose-300',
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

function isKnownSeverity(severity: unknown): severity is HmsSeverity {
  return typeof severity === 'string' && Object.hasOwn(SEVERITY_THEMES, severity)
}

function getSeverityTheme(severity: unknown): SeverityTheme {
  return isKnownSeverity(severity)
    ? SEVERITY_THEMES[severity]
    : SEVERITY_THEMES.info
}

function getSeverityLabel(severity: unknown): string {
  return isKnownSeverity(severity)
    ? t(SEVERITY_LABEL_KEY[severity])
    : t(SEVERITY_LABEL_KEY.info)
}

function getSeverityRank(severity: unknown): number {
  return isKnownSeverity(severity)
    ? SEVERITY_RANK[severity]
    : 0
}

function getSeverityIcon(severity: HmsSeverity): Component {
  if (severity === 'fatal' || severity === 'error')
    return AlertOctagon
  if (severity === 'warning')
    return AlertTriangle
  return Info
}

function isSafeWikiUrl(url: string | undefined): boolean {
  if (typeof url !== 'string')
    return false
  try {
    const parsed = new URL(url)
    return parsed.protocol === 'https:' && parsed.hostname === 'wiki.bambulab.com'
  }
  catch {
    return false
  }
}

const sortedAlerts = computed<HmsAlert[]>(() =>
  [...props.alerts].sort((a, b) => getSeverityRank(b.severity) - getSeverityRank(a.severity)),
)

const primaryAlert = computed<HmsAlert | undefined>(() => sortedAlerts.value[0])

const highestSeverity = computed<HmsSeverity>(() => {
  const severity = primaryAlert.value?.severity
  return isKnownSeverity(severity)
    ? severity
    : 'info'
})

const bannerTheme = computed<SeverityTheme>(() => getSeverityTheme(highestSeverity.value))

const bannerIcon = computed<Component>(() => getSeverityIcon(highestSeverity.value))

const isUrgent = computed(() =>
  highestSeverity.value === 'fatal' || highestSeverity.value === 'error',
)

const alertCountLabel = computed(() => {
  const count = sortedAlerts.value.length
  return count === 1
    ? t('dashboard.hms.activeAlertOne')
    : t('dashboard.hms.activeAlertMany', { count })
})

watch(() => props.alerts.length, (nextLength) => {
  if (nextLength === 0)
    expanded.value = false
})
</script>

<template>
  <Collapsible
    v-if="primaryAlert"
    v-model:open="expanded"
    as="section"
    :aria-label="t('dashboard.hms.sectionAriaLabel')"
    class="overflow-hidden rounded-xl border shadow-sm transition-colors"
    :class="bannerTheme.container"
  >
    <Alert
      :role="isUrgent ? 'alert' : 'status'"
      :aria-live="isUrgent ? 'assertive' : 'polite'"
      class="gap-y-1 border-0 bg-transparent px-4 py-3 text-inherit shadow-none has-[>svg]:gap-x-3 has-data-[slot=alert-action]:pr-14 sm:has-data-[slot=alert-action]:pr-24"
    >
      <component
        :is="bannerIcon"
        class="size-5 shrink-0"
        :class="bannerTheme.icon"
        aria-hidden="true"
      />

      <AlertTitle class="flex flex-wrap items-center gap-2 font-normal">
        <Badge
          variant="outline"
          class="h-auto px-2 py-0.5 text-[11px] font-semibold uppercase tracking-wide"
          :class="bannerTheme.badge"
        >
          {{ getSeverityLabel(highestSeverity) }}
        </Badge>
        <span class="text-xs font-medium opacity-85">
          {{ alertCountLabel }}
        </span>
      </AlertTitle>

      <AlertDescription class="text-sm font-medium leading-snug text-current">
        {{ primaryAlert.message }}
      </AlertDescription>

      <AlertAction class="top-2.5 right-3">
        <CollapsibleTrigger as-child>
          <Button
            type="button"
            variant="ghost"
            size="xs"
            class="gap-1 text-current opacity-85 hover:bg-white/[0.08] hover:text-current hover:opacity-100"
            :class="bannerTheme.focusRing"
          >
            <span class="sr-only sm:not-sr-only">{{ expanded ? t('common.actions.hide') : t('common.actions.details') }}</span>
            <ChevronDown
              class="size-4 transition-transform duration-200"
              :class="expanded ? 'rotate-180' : ''"
              aria-hidden="true"
            />
          </Button>
        </CollapsibleTrigger>
      </AlertAction>
    </Alert>

    <CollapsibleContent
      class="border-t bg-background/45 px-4 py-3"
      :class="bannerTheme.divider"
    >
      <ul class="space-y-2.5">
        <li
          v-for="(alert, index) in sortedAlerts"
          :key="`${alert.id}-${index}`"
          class="rounded-lg border bg-background/60 p-3"
          :class="getSeverityTheme(alert.severity).divider"
        >
          <div class="flex flex-wrap items-center justify-between gap-2">
            <div class="flex flex-wrap items-center gap-2">
              <Badge
                variant="outline"
                class="h-auto px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wide"
                :class="getSeverityTheme(alert.severity).badge"
              >
                {{ getSeverityLabel(alert.severity) }}
              </Badge>
              <code class="rounded bg-muted px-1.5 py-0.5 font-mono text-[11px] text-foreground/90">
                HMS_{{ alert.id }}
              </code>
            </div>

            <Button
              v-if="isSafeWikiUrl(alert.wikiUrl)"
              as="a"
              variant="link"
              size="xs"
              :href="alert.wikiUrl"
              target="_blank"
              rel="noopener noreferrer"
              :aria-label="t('dashboard.hms.wikiAriaLabel', { id: alert.id })"
              class="h-auto gap-1 px-1.5 py-0.5 text-xs"
              :class="getSeverityTheme(alert.severity).link"
            >
              <span>{{ t('dashboard.hms.wikiLabel') }}</span>
              <ExternalLink class="size-3.5" aria-hidden="true" />
            </Button>
          </div>

          <p class="mt-2 text-xs leading-relaxed text-foreground/90">
            {{ alert.message }}
          </p>
        </li>
      </ul>
    </CollapsibleContent>
  </Collapsible>
</template>
