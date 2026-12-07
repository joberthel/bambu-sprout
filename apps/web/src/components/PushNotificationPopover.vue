<script setup lang="ts">
import type { PushMinSeverity } from '@/composables/usePushNotifications'
import { Bell, BellOff, BellRing, Send } from '@lucide/vue'
import { computed } from 'vue'
import { useI18n } from 'vue-i18n'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from '@/components/ui/popover'
import { Separator } from '@/components/ui/separator'
import { Switch } from '@/components/ui/switch'
import { usePushNotifications } from '@/composables/usePushNotifications'

const { t } = useI18n()

const SEVERITY_OPTIONS: ReadonlyArray<{ value: PushMinSeverity, labelKey: string }> = [
  { value: 'warning', labelKey: 'push.events.minSeverity.warning' },
  { value: 'error', labelKey: 'push.events.minSeverity.error' },
  { value: 'fatal', labelKey: 'push.events.minSeverity.fatal' },
]

const {
  isBrowserSupported,
  swAvailable,
  isDenied,
  isSubscribed,
  isBusy,
  isTesting,
  preferences,
  toggleEnabled,
  updatePreferences,
  sendTestNotification,
} = usePushNotifications()

const statusBadge = computed(() => {
  if (!isBrowserSupported) {
    return {
      label: t('push.status.unsupported'),
      class: 'border-border bg-muted/40 text-muted-foreground',
    }
  }
  if (isDenied.value) {
    return {
      label: t('push.status.blocked'),
      class: 'border-red-500/30 bg-red-500/15 text-red-300',
    }
  }
  if (isSubscribed.value) {
    return {
      label: t('push.status.active'),
      class: 'border-emerald-500/30 bg-emerald-500/15 text-emerald-300',
    }
  }
  return {
    label: t('push.status.off'),
    class: 'border-border bg-muted/40 text-muted-foreground',
  }
})
</script>

<template>
  <Popover>
    <PopoverTrigger as-child>
      <Button
        type="button"
        variant="outline"
        size="sm"
        class="relative h-8 w-8 rounded-full bg-card/80 p-0 text-foreground/90"
        :aria-label="t('push.configureAriaLabel')"
      >
        <BellOff
          v-if="isDenied || !isBrowserSupported"
          class="size-3.5 text-muted-foreground"
        />
        <BellRing
          v-else-if="isSubscribed"
          class="size-3.5 text-emerald-400"
        />
        <Bell
          v-else
          class="size-3.5 text-muted-foreground"
        />
        <span
          v-if="isSubscribed"
          class="absolute top-1 right-1 size-1.5 rounded-full bg-emerald-400"
          aria-hidden="true"
        />
      </Button>
    </PopoverTrigger>

    <PopoverContent
      align="end"
      class="w-80 space-y-3 p-3.5 text-xs"
    >
      <div class="flex items-center justify-between gap-2">
        <p class="text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">
          {{ t('push.title') }}
        </p>
        <Badge
          variant="outline"
          class="px-1.5 py-0 text-[10px]"
          :class="statusBadge.class"
        >
          {{ statusBadge.label }}
        </Badge>
      </div>

      <div
        v-if="!isBrowserSupported"
        class="rounded-md border border-border/60 bg-muted/30 p-2.5 text-[11px] leading-relaxed text-muted-foreground"
      >
        {{ t('push.unsupportedMessage') }}
      </div>

      <template v-else>
        <div class="flex items-center justify-between gap-3">
          <div class="space-y-0.5">
            <p class="font-medium text-foreground">
              {{ t('push.enable.title') }}
            </p>
            <p class="text-[11px] text-muted-foreground">
              {{ t('push.enable.description') }}
            </p>
          </div>
          <Switch
            :model-value="isSubscribed"
            :disabled="isBusy || isDenied || !swAvailable"
            :aria-label="t('push.enable.ariaLabel')"
            @update:model-value="(val) => { void toggleEnabled(Boolean(val)) }"
          />
        </div>

        <div
          v-if="isDenied"
          class="rounded-md border border-red-500/30 bg-red-500/10 p-2.5 text-[11px] leading-relaxed text-red-200"
        >
          {{ t('push.blockedMessage') }}
        </div>

        <div
          v-else-if="!swAvailable"
          class="rounded-md border border-amber-500/30 bg-amber-500/10 p-2.5 text-[11px] leading-relaxed text-amber-200"
        >
          {{ t('push.swUnavailableMessage') }}
        </div>

        <Separator />

        <div class="space-y-2.5">
          <p class="text-[11px] font-medium text-muted-foreground">
            {{ t('push.events.heading') }}
          </p>

          <div class="flex items-center justify-between gap-3">
            <div class="space-y-0.5">
              <p class="font-medium text-foreground">
                {{ t('push.events.printFinished.title') }}
              </p>
              <p class="text-[11px] text-muted-foreground">
                {{ t('push.events.printFinished.description') }}
              </p>
            </div>
            <Switch
              :model-value="preferences.onPrintFinished"
              :aria-label="t('push.events.printFinished.ariaLabel')"
              @update:model-value="(val) => { void updatePreferences({ onPrintFinished: Boolean(val) }) }"
            />
          </div>

          <div class="flex items-center justify-between gap-3">
            <div class="space-y-0.5">
              <p class="font-medium text-foreground">
                {{ t('push.events.problems.title') }}
              </p>
              <p class="text-[11px] text-muted-foreground">
                {{ t('push.events.problems.description') }}
              </p>
            </div>
            <Switch
              :model-value="preferences.onProblem"
              :aria-label="t('push.events.problems.ariaLabel')"
              @update:model-value="(val) => { void updatePreferences({ onProblem: Boolean(val) }) }"
            />
          </div>

          <div
            v-if="preferences.onProblem"
            class="space-y-1.5 pt-0.5"
          >
            <p class="text-[11px] text-muted-foreground">
              {{ t('push.events.minSeverity.label') }}
            </p>
            <div
              role="group"
              :aria-label="t('push.events.minSeverity.ariaLabel')"
              class="grid grid-cols-3 gap-1 rounded-md border border-border/60 bg-muted/30 p-1"
            >
              <button
                v-for="option in SEVERITY_OPTIONS"
                :key="option.value"
                type="button"
                class="rounded px-2 py-1 text-[11px] font-medium transition-colors"
                :class="preferences.minSeverity === option.value
                  ? 'bg-background text-foreground shadow-xs'
                  : 'text-muted-foreground hover:text-foreground'"
                @click="() => { void updatePreferences({ minSeverity: option.value }) }"
              >
                {{ t(option.labelKey) }}
              </button>
            </div>
          </div>
        </div>

        <template v-if="isSubscribed">
          <Separator />
          <Button
            type="button"
            variant="outline"
            size="xs"
            class="w-full gap-1.5"
            :disabled="isTesting"
            @click="() => { void sendTestNotification() }"
          >
            <Send class="size-3" />
            {{ isTesting ? t('push.test.sending') : t('push.test.send') }}
          </Button>
        </template>
      </template>
    </PopoverContent>
  </Popover>
</template>
