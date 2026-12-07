<script setup lang="ts">
import type { PrinterTelemetry } from '@/composables/usePrinterWs'
import {
  Activity,
  Flame,
  FolderOpen,
  Home,
  Lightbulb,
  Pause,
  Play,
  Scissors,
  SlidersHorizontal,
  Snowflake,
} from '@lucide/vue'
import { computed, onBeforeUnmount, onMounted } from 'vue'
import { useI18n } from 'vue-i18n'
import {
  CommandDialog,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
  CommandSeparator,
  CommandShortcut,
} from '@/components/ui/command'
import {
  applyTemperaturePreset,
  homePrinterAxes,
  pausePrint,
  resumePrint,
  setChamberLight,
  TEMPERATURE_PRESETS,
} from '@/lib/printerApi'

export type AppTab = 'live' | 'slice' | 'files' | 'control'

const props = withDefaults(defineProps<{
  telemetry: PrinterTelemetry
  printerConnected: boolean
  readOnly?: boolean
}>(), {
  readOnly: false,
})

const emit = defineEmits<{
  navigate: [tab: AppTab]
}>()

const open = defineModel<boolean>('open', { default: false })
const { t } = useI18n()

const controlsDisabled = computed(() =>
  !props.printerConnected || props.readOnly,
)

const isRunningOrPreparing = computed(() =>
  props.telemetry.gcodeState === 'RUNNING' || props.telemetry.gcodeState === 'PREPARE',
)

const isPaused = computed(() =>
  props.telemetry.gcodeState === 'PAUSE',
)

const canPauseOrResume = computed(() =>
  !controlsDisabled.value && (isRunningOrPreparing.value || isPaused.value),
)

const canHome = computed(() =>
  !controlsDisabled.value
  && !isRunningOrPreparing.value
  && !isPaused.value
  && props.telemetry.gcodeState !== 'UNKNOWN',
)

const plaPreset = TEMPERATURE_PRESETS.find(p => p.id === 'pla')!
const petgPreset = TEMPERATURE_PRESETS.find(p => p.id === 'petg')!
const cooldownPreset = TEMPERATURE_PRESETS.find(p => p.id === 'cooldown')!

function handleKeydown(event: KeyboardEvent): void {
  if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'k') {
    event.preventDefault()
    open.value = !open.value
  }
}

onMounted(() => {
  window.addEventListener('keydown', handleKeydown)
})

onBeforeUnmount(() => {
  window.removeEventListener('keydown', handleKeydown)
})

function navigateTo(tab: AppTab): void {
  open.value = false
  emit('navigate', tab)
}

async function runAction(fn: () => Promise<unknown>): Promise<void> {
  open.value = false
  await fn()
}
</script>

<template>
  <CommandDialog
    v-model:open="open"
    :title="t('app.commandPalette.title')"
    :description="t('app.commandPalette.description')"
  >
    <CommandInput :placeholder="t('app.commandPalette.placeholder')" />
    <CommandList>
      <CommandEmpty>{{ t('app.commandPalette.empty') }}</CommandEmpty>

      <CommandGroup :heading="t('app.commandPalette.groups.navigation')">
        <CommandItem
          value="tab-live"
          @select="navigateTo('live')"
        >
          <Activity class="size-4" />
          <span>{{ t('app.nav.live') }}</span>
          <CommandShortcut>{{ t('app.commandPalette.shortcuts.tab1') }}</CommandShortcut>
        </CommandItem>
        <CommandItem
          value="tab-slice"
          @select="navigateTo('slice')"
        >
          <Scissors class="size-4" />
          <span>{{ t('app.nav.slice') }}</span>
          <CommandShortcut>{{ t('app.commandPalette.shortcuts.tab2') }}</CommandShortcut>
        </CommandItem>
        <CommandItem
          value="tab-files"
          @select="navigateTo('files')"
        >
          <FolderOpen class="size-4" />
          <span>{{ t('app.nav.files') }}</span>
          <CommandShortcut>{{ t('app.commandPalette.shortcuts.tab3') }}</CommandShortcut>
        </CommandItem>
        <CommandItem
          value="tab-control"
          @select="navigateTo('control')"
        >
          <SlidersHorizontal class="size-4" />
          <span>{{ t('app.nav.control') }}</span>
          <CommandShortcut>{{ t('app.commandPalette.shortcuts.tab4') }}</CommandShortcut>
        </CommandItem>
      </CommandGroup>

      <CommandSeparator />

      <CommandGroup :heading="t('app.commandPalette.groups.printerActions')">
        <CommandItem
          value="toggle-light"
          :disabled="controlsDisabled"
          @select="runAction(() => setChamberLight(telemetry.chamberLightOn ? 'off' : 'on'))"
        >
          <Lightbulb class="size-4" />
          <span>{{ telemetry.chamberLightOn ? t('app.commandPalette.actions.lightOff') : t('app.commandPalette.actions.lightOn') }}</span>
        </CommandItem>

        <CommandItem
          v-if="isRunningOrPreparing"
          value="pause-print"
          :disabled="!canPauseOrResume"
          @select="runAction(() => pausePrint())"
        >
          <Pause class="size-4" />
          <span>{{ t('app.commandPalette.actions.pausePrint') }}</span>
        </CommandItem>

        <CommandItem
          v-else-if="isPaused"
          value="resume-print"
          :disabled="!canPauseOrResume"
          @select="runAction(() => resumePrint())"
        >
          <Play class="size-4" />
          <span>{{ t('app.commandPalette.actions.resumePrint') }}</span>
        </CommandItem>

        <CommandItem
          value="home-all-axes"
          :disabled="!canHome"
          @select="runAction(() => homePrinterAxes())"
        >
          <Home class="size-4" />
          <span>{{ t('app.commandPalette.actions.homeAllAxes') }}</span>
        </CommandItem>
      </CommandGroup>

      <CommandSeparator />

      <CommandGroup :heading="t('app.commandPalette.groups.temperaturePresets')">
        <CommandItem
          value="preheat-pla"
          :disabled="controlsDisabled"
          @select="runAction(() => applyTemperaturePreset(plaPreset))"
        >
          <Flame class="size-4 text-orange-400" />
          <span>{{ t('app.commandPalette.actions.preheatPla') }}</span>
          <CommandShortcut>220°C / 60°C</CommandShortcut>
        </CommandItem>
        <CommandItem
          value="preheat-petg"
          :disabled="controlsDisabled"
          @select="runAction(() => applyTemperaturePreset(petgPreset))"
        >
          <Flame class="size-4 text-orange-400" />
          <span>{{ t('app.commandPalette.actions.preheatPetg') }}</span>
          <CommandShortcut>250°C / 75°C</CommandShortcut>
        </CommandItem>
        <CommandItem
          value="cooldown"
          :disabled="controlsDisabled"
          @select="runAction(() => applyTemperaturePreset(cooldownPreset))"
        >
          <Snowflake class="size-4 text-sky-400" />
          <span>{{ t('app.commandPalette.actions.cooldown') }}</span>
          <CommandShortcut>0°C / 0°C</CommandShortcut>
        </CommandItem>
      </CommandGroup>
    </CommandList>
  </CommandDialog>
</template>
