<script setup lang="ts">
import type { AppTab } from '@/components/CommandPalette.vue'
import {
  Activity,
  ChevronDown,
  Command as CommandIcon,
  FolderOpen,
  Scissors,
  SlidersHorizontal,
  Wifi,
  WifiOff,
} from '@lucide/vue'
import { computed, onBeforeUnmount, onMounted, ref } from 'vue'
import { useI18n } from 'vue-i18n'
import AmsStatus from '@/components/AmsStatus.vue'
import CommandPalette from '@/components/CommandPalette.vue'
import ControlDrawer from '@/components/ControlDrawer.vue'
import FileBrowser from '@/components/FileBrowser.vue'
import HmsBanner from '@/components/HmsBanner.vue'
import LiveDashboard from '@/components/LiveDashboard.vue'
import PushNotificationPopover from '@/components/PushNotificationPopover.vue'
import SlicerDrawer from '@/components/SlicerDrawer.vue'
import { Alert, AlertDescription } from '@/components/ui/alert'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from '@/components/ui/popover'
import { Separator } from '@/components/ui/separator'
import { Toaster } from '@/components/ui/sonner'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { TooltipProvider } from '@/components/ui/tooltip'
import { usePrinterWs } from '@/composables/usePrinterWs'

interface NavTabItem {
  id: AppTab
  labelKey: string
  mobileLabelKey: string
  icon: typeof Activity
}

const NAV_TABS: ReadonlyArray<NavTabItem> = [
  {
    id: 'live',
    labelKey: 'app.nav.live',
    mobileLabelKey: 'app.nav.liveMobile',
    icon: Activity,
  },
  {
    id: 'slice',
    labelKey: 'app.nav.slice',
    mobileLabelKey: 'app.nav.sliceMobile',
    icon: Scissors,
  },
  {
    id: 'files',
    labelKey: 'app.nav.files',
    mobileLabelKey: 'app.nav.filesMobile',
    icon: FolderOpen,
  },
  {
    id: 'control',
    labelKey: 'app.nav.control',
    mobileLabelKey: 'app.nav.controlMobile',
    icon: SlidersHorizontal,
  },
]

const { t } = useI18n()
const { telemetry, wsConnected, reconnecting, serverMeta } = usePrinterWs()
const activeTab = ref<AppTab>('live')
const commandPaletteOpen = ref(false)
const fileBrowserRef = ref<InstanceType<typeof FileBrowser> | null>(null)
const togglingMockHms = ref(false)
const isOffline = ref(typeof navigator !== 'undefined' && !navigator.onLine)

function handleOnline(): void {
  isOffline.value = false
}

function handleOffline(): void {
  isOffline.value = true
}

onMounted(() => {
  isOffline.value = !navigator.onLine
  window.addEventListener('online', handleOnline)
  window.addEventListener('offline', handleOffline)
})

onBeforeUnmount(() => {
  window.removeEventListener('online', handleOnline)
  window.removeEventListener('offline', handleOffline)
})

async function toggleMockHmsAlert(): Promise<void> {
  if (!serverMeta.value.mock || togglingMockHms.value)
    return
  togglingMockHms.value = true
  try {
    await fetch('/api/mock/hms', { method: 'POST' })
  }
  catch {
    // Ignore transient dev toggle network errors
  }
  finally {
    togglingMockHms.value = false
  }
}

const connectionSummary = computed(() => {
  if (wsConnected.value && telemetry.value.connected) {
    return {
      label: t('common.status.connected'),
      dotClass: 'bg-emerald-400',
    }
  }
  if (reconnecting.value || wsConnected.value) {
    return {
      label: reconnecting.value
        ? t('common.status.reconnecting')
        : t('app.connection.printerOffline'),
      dotClass: reconnecting.value ? 'animate-pulse bg-amber-400' : 'bg-amber-400',
    }
  }
  return {
    label: t('common.status.offline'),
    dotClass: 'bg-muted-foreground/50',
  }
})
</script>

<template>
  <TooltipProvider>
    <main class="safe-area-shell mx-auto flex min-h-dvh max-w-5xl flex-col gap-4 pb-[calc(5.5rem+env(safe-area-inset-bottom,0px))] md:pb-6">
      <Alert
        role="status"
        aria-live="polite"
        :class="isOffline
          ? 'items-center border-amber-500/30 bg-amber-500/10 px-3 py-2 text-amber-200'
          : 'sr-only'"
      >
        <WifiOff
          v-if="isOffline"
          class="size-3.5 text-amber-400"
          aria-hidden="true"
        />
        <AlertDescription
          v-if="isOffline"
          class="text-xs text-amber-200"
        >
          {{ t('app.offlineBanner') }}
        </AlertDescription>
      </Alert>

      <Tabs
        v-model="activeTab"
        class="flex flex-col gap-4"
      >
        <header class="flex flex-col gap-3">
          <div class="flex items-center justify-between gap-2">
            <div class="flex min-w-0 items-center gap-2.5">
              <h1 class="truncate text-lg font-semibold tracking-tight text-foreground">
                {{ t('app.title') }}
              </h1>
            </div>

            <div class="flex shrink-0 items-center gap-2">
              <PushNotificationPopover />

              <!-- Consolidated Connection Status Popover -->
              <Popover>
                <PopoverTrigger as-child>
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    class="h-8 gap-1.5 rounded-full bg-card/80 px-2.5 text-xs font-normal text-foreground/90"
                    :aria-label="t('app.connection.ariaLabel')"
                  >
                    <span
                      class="size-2 shrink-0 rounded-full"
                      :class="connectionSummary.dotClass"
                    />
                    <span class="hidden sm:inline">{{ connectionSummary.label }}</span>
                    <span
                      v-if="serverMeta.mock || serverMeta.readOnly"
                      class="hidden text-[10px] text-muted-foreground sm:inline"
                    >
                      · {{ serverMeta.mock ? t('app.connection.mockBadgeShort') : t('app.connection.readOnlyBadgeShort') }}
                    </span>
                    <ChevronDown class="size-3 text-muted-foreground" />
                  </Button>
                </PopoverTrigger>

                <PopoverContent
                  align="end"
                  class="w-72 space-y-3 p-3.5 text-xs"
                >
                  <div class="space-y-2">
                    <p class="text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">
                      {{ t('app.connection.title') }}
                    </p>

                    <div class="flex items-center justify-between">
                      <span class="text-muted-foreground">{{ t('app.connection.websocket') }}</span>
                      <span class="flex items-center gap-1.5 font-medium text-foreground">
                        <span
                          class="size-2 rounded-full"
                          :class="wsConnected
                            ? 'bg-emerald-400'
                            : reconnecting
                              ? 'animate-pulse bg-amber-400'
                              : 'bg-muted-foreground/50'"
                        />
                        {{ wsConnected ? t('common.status.connected') : reconnecting ? t('common.status.reconnecting') : t('common.status.offline') }}
                      </span>
                    </div>

                    <div class="flex items-center justify-between">
                      <span class="text-muted-foreground">{{ t('app.connection.printerMqtt') }}</span>
                      <span class="flex items-center gap-1.5 font-medium text-foreground">
                        <span
                          class="size-2 rounded-full"
                          :class="wsConnected && telemetry.connected ? 'bg-emerald-400' : 'bg-muted-foreground/50'"
                        />
                        {{ !wsConnected ? t('common.status.unknown') : telemetry.connected ? t('common.status.connected') : t('common.status.offline') }}
                      </span>
                    </div>

                    <div
                      v-if="telemetry.wifiSignal"
                      class="flex items-center justify-between"
                    >
                      <span class="text-muted-foreground">{{ t('app.connection.wifiSignal') }}</span>
                      <span class="flex items-center gap-1.5 font-medium tabular-nums text-foreground">
                        <Wifi class="size-3.5 text-emerald-400" />
                        {{ telemetry.wifiSignal }}
                      </span>
                    </div>
                  </div>

                  <template v-if="serverMeta.mock || serverMeta.readOnly">
                    <Separator />
                    <div class="space-y-2">
                      <div class="flex flex-wrap items-center gap-1.5">
                        <Badge
                          v-if="serverMeta.mock"
                          variant="outline"
                          class="border-violet-500/30 bg-violet-500/15 px-2 py-0.5 text-[11px] text-violet-300"
                        >
                          {{ t('app.connection.mockMode') }}
                        </Badge>
                        <Badge
                          v-if="serverMeta.readOnly"
                          variant="outline"
                          class="border-amber-500/30 bg-amber-500/15 px-2 py-0.5 text-[11px] text-amber-300"
                        >
                          {{ t('app.connection.readOnly') }}
                        </Badge>
                      </div>

                      <Button
                        v-if="serverMeta.mock"
                        type="button"
                        variant="outline"
                        size="xs"
                        :disabled="togglingMockHms"
                        class="w-full border-violet-500/30 bg-violet-500/10 text-violet-300 hover:bg-violet-500/20 hover:text-violet-200"
                        @click="toggleMockHmsAlert"
                      >
                        {{ telemetry.hms.length > 0 ? t('app.connection.clearSampleHms') : t('app.connection.testSampleHms') }}
                      </Button>
                    </div>
                  </template>
                </PopoverContent>
              </Popover>

              <!-- Command Palette Trigger (Desktop only) -->
              <Button
                type="button"
                variant="outline"
                size="sm"
                class="hidden h-8 gap-1 px-2.5 text-xs text-muted-foreground hover:text-foreground md:inline-flex"
                :aria-label="t('app.commandPalette.openAriaLabel')"
                @click="commandPaletteOpen = true"
              >
                <CommandIcon class="size-3.5" />
                <span class="font-mono text-[11px]">K</span>
              </Button>
            </div>
          </div>

          <!-- Desktop Tab Navigation -->
          <div class="hidden md:flex md:items-center md:justify-between">
            <TabsList class="grid w-full max-w-xl grid-cols-4">
              <TabsTrigger
                v-for="tab in NAV_TABS"
                :key="tab.id"
                :value="tab.id"
                class="gap-1.5 text-xs"
              >
                <component
                  :is="tab.icon"
                  class="size-3.5"
                />
                <span>{{ t(tab.labelKey) }}</span>
              </TabsTrigger>
            </TabsList>
          </div>
        </header>

        <!-- HMS Banner visible above all tabs -->
        <HmsBanner
          v-if="telemetry.hms.length > 0"
          :alerts="telemetry.hms"
        />

        <TabsContent
          value="live"
          class="mt-0 focus-visible:outline-none"
        >
          <LiveDashboard
            :telemetry="telemetry"
            :printer-connected="telemetry.connected && wsConnected"
            :read-only="serverMeta.readOnly"
            @navigate="(tab) => { activeTab = tab }"
          />
        </TabsContent>

        <TabsContent
          value="slice"
          class="mt-0 focus-visible:outline-none"
        >
          <SlicerDrawer
            :gcode-state="telemetry.gcodeState"
            :printer-connected="telemetry.connected && wsConnected"
            :read-only="serverMeta.readOnly"
            :has-ams="telemetry.ams.length > 0"
            :nozzle-diameter="telemetry.nozzleDiameter"
            :storage="telemetry.storage"
            @uploaded="fileBrowserRef?.refresh()"
          />
        </TabsContent>

        <TabsContent
          value="files"
          class="mt-0 focus-visible:outline-none"
        >
          <FileBrowser
            ref="fileBrowserRef"
            :gcode-state="telemetry.gcodeState"
            :printer-connected="telemetry.connected && wsConnected"
            :read-only="serverMeta.readOnly"
            :has-ams="telemetry.ams.length > 0"
            :storage="telemetry.storage"
          />
        </TabsContent>

        <TabsContent
          value="control"
          class="mt-0 focus-visible:outline-none"
        >
          <div class="grid grid-cols-1 gap-4 lg:grid-cols-12 lg:items-start">
            <div class="lg:col-span-7">
              <ControlDrawer
                :telemetry="telemetry"
                :printer-connected="telemetry.connected && wsConnected"
                :read-only="serverMeta.readOnly"
              />
            </div>
            <div class="lg:col-span-5">
              <AmsStatus
                :units="telemetry.ams"
                :active-tray-id="telemetry.activeTrayId"
                :external-spool="telemetry.externalSpool"
              />
            </div>
          </div>
        </TabsContent>
      </Tabs>
    </main>

    <!-- Mobile Fixed Bottom Navigation Bar -->
    <nav
      :aria-label="t('app.nav.primaryAriaLabel')"
      class="fixed inset-x-0 bottom-0 z-40 border-t border-border bg-background/95 backdrop-blur-md md:hidden pb-[env(safe-area-inset-bottom,0px)]"
    >
      <div class="mx-auto grid max-w-5xl grid-cols-4">
        <button
          v-for="tab in NAV_TABS"
          :key="tab.id"
          type="button"
          :aria-current="activeTab === tab.id ? 'page' : undefined"
          class="flex flex-col items-center justify-center gap-1 py-2.5 text-[11px] font-medium transition-colors"
          :class="activeTab === tab.id
            ? 'text-primary'
            : 'text-muted-foreground hover:text-foreground'"
          @click="activeTab = tab.id"
        >
          <component
            :is="tab.icon"
            class="size-4"
          />
          <span>{{ t(tab.mobileLabelKey) }}</span>
        </button>
      </div>
    </nav>

    <CommandPalette
      v-model:open="commandPaletteOpen"
      :telemetry="telemetry"
      :printer-connected="telemetry.connected && wsConnected"
      :read-only="serverMeta.readOnly"
      @navigate="(tab) => { activeTab = tab }"
    />

    <Toaster theme="dark" />
  </TooltipProvider>
</template>
