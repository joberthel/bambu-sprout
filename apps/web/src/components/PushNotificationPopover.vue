<script setup lang="ts">
import type { PushMinSeverity } from '@/composables/usePushNotifications'
import { Bell, BellOff, BellRing, Send } from '@lucide/vue'
import { computed } from 'vue'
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

const SEVERITY_OPTIONS: ReadonlyArray<{ value: PushMinSeverity, label: string }> = [
  { value: 'warning', label: 'Warnung' },
  { value: 'error', label: 'Fehler' },
  { value: 'fatal', label: 'Kritisch' },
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
      label: 'Nicht unterstützt',
      class: 'border-border bg-muted/40 text-muted-foreground',
    }
  }
  if (isDenied.value) {
    return {
      label: 'Blockiert',
      class: 'border-red-500/30 bg-red-500/15 text-red-300',
    }
  }
  if (isSubscribed.value) {
    return {
      label: 'Aktiv',
      class: 'border-emerald-500/30 bg-emerald-500/15 text-emerald-300',
    }
  }
  return {
    label: 'Aus',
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
        aria-label="Push-Benachrichtigungen konfigurieren"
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
          Push-Benachrichtigungen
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
        Web Push wird in diesem Browser nicht unterstützt. Auf iOS muss die App zuerst zum Home-Bildschirm hinzugefügt werden.
      </div>

      <template v-else>
        <div class="flex items-center justify-between gap-3">
          <div class="space-y-0.5">
            <p class="font-medium text-foreground">
              Push aktivieren
            </p>
            <p class="text-[11px] text-muted-foreground">
              Benachrichtigungen auch im Hintergrund
            </p>
          </div>
          <Switch
            :model-value="isSubscribed"
            :disabled="isBusy || isDenied || !swAvailable"
            aria-label="Push-Benachrichtigungen aktivieren"
            @update:model-value="(val) => { void toggleEnabled(Boolean(val)) }"
          />
        </div>

        <div
          v-if="isDenied"
          class="rounded-md border border-red-500/30 bg-red-500/10 p-2.5 text-[11px] leading-relaxed text-red-200"
        >
          Benachrichtigungen wurden im Browser blockiert. Bitte in den Website-Einstellungen erlauben.
        </div>

        <div
          v-else-if="!swAvailable"
          class="rounded-md border border-amber-500/30 bg-amber-500/10 p-2.5 text-[11px] leading-relaxed text-amber-200"
        >
          Service Worker nicht aktiv. Push-Benachrichtigungen funktionieren im Production-Build bzw. in der installierten PWA.
        </div>

        <Separator />

        <div class="space-y-2.5">
          <p class="text-[11px] font-medium text-muted-foreground">
            Ereignisse
          </p>

          <div class="flex items-center justify-between gap-3">
            <div class="space-y-0.5">
              <p class="font-medium text-foreground">
                Druck abgeschlossen
              </p>
              <p class="text-[11px] text-muted-foreground">
                Wenn ein Druckauftrag fertig ist
              </p>
            </div>
            <Switch
              :model-value="preferences.onPrintFinished"
              aria-label="Bei abgeschlossenem Druck benachrichtigen"
              @update:model-value="(val) => { void updatePreferences({ onPrintFinished: Boolean(val) }) }"
            />
          </div>

          <div class="flex items-center justify-between gap-3">
            <div class="space-y-0.5">
              <p class="font-medium text-foreground">
                Probleme &amp; Fehler
              </p>
              <p class="text-[11px] text-muted-foreground">
                Bei Druckabbruch oder HMS-Meldungen
              </p>
            </div>
            <Switch
              :model-value="preferences.onProblem"
              aria-label="Bei Problemen und Fehlern benachrichtigen"
              @update:model-value="(val) => { void updatePreferences({ onProblem: Boolean(val) }) }"
            />
          </div>

          <div
            v-if="preferences.onProblem"
            class="space-y-1.5 pt-0.5"
          >
            <p class="text-[11px] text-muted-foreground">
              Mindest-Schweregrad (HMS)
            </p>
            <div
              role="group"
              aria-label="Mindest-Schweregrad"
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
                {{ option.label }}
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
            {{ isTesting ? 'Sende Test...' : 'Test-Benachrichtigung senden' }}
          </Button>
        </template>
      </template>
    </PopoverContent>
  </Popover>
</template>
