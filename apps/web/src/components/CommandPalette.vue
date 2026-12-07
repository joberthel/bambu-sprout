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
    title="Command Palette"
    description="Quickly switch tabs or trigger printer actions."
  >
    <CommandInput placeholder="Type a command or search..." />
    <CommandList>
      <CommandEmpty>No matching commands found.</CommandEmpty>

      <CommandGroup heading="Navigation">
        <CommandItem
          value="tab-live"
          @select="navigateTo('live')"
        >
          <Activity class="size-4" />
          <span>Live</span>
          <CommandShortcut>Tab 1</CommandShortcut>
        </CommandItem>
        <CommandItem
          value="tab-slice"
          @select="navigateTo('slice')"
        >
          <Scissors class="size-4" />
          <span>Slice &amp; Print</span>
          <CommandShortcut>Tab 2</CommandShortcut>
        </CommandItem>
        <CommandItem
          value="tab-files"
          @select="navigateTo('files')"
        >
          <FolderOpen class="size-4" />
          <span>Dateien &amp; Media</span>
          <CommandShortcut>Tab 3</CommandShortcut>
        </CommandItem>
        <CommandItem
          value="tab-control"
          @select="navigateTo('control')"
        >
          <SlidersHorizontal class="size-4" />
          <span>Steuerung &amp; AMS</span>
          <CommandShortcut>Tab 4</CommandShortcut>
        </CommandItem>
      </CommandGroup>

      <CommandSeparator />

      <CommandGroup heading="Printer Actions">
        <CommandItem
          value="toggle-light"
          :disabled="controlsDisabled"
          @select="runAction(() => setChamberLight(telemetry.chamberLightOn ? 'off' : 'on'))"
        >
          <Lightbulb class="size-4" />
          <span>{{ telemetry.chamberLightOn ? 'Licht ausschalten' : 'Licht einschalten' }}</span>
        </CommandItem>

        <CommandItem
          v-if="isRunningOrPreparing"
          value="pause-print"
          :disabled="!canPauseOrResume"
          @select="runAction(() => pausePrint())"
        >
          <Pause class="size-4" />
          <span>Druck pausieren</span>
        </CommandItem>

        <CommandItem
          v-else-if="isPaused"
          value="resume-print"
          :disabled="!canPauseOrResume"
          @select="runAction(() => resumePrint())"
        >
          <Play class="size-4" />
          <span>Druck fortsetzen</span>
        </CommandItem>

        <CommandItem
          value="home-all-axes"
          :disabled="!canHome"
          @select="runAction(() => homePrinterAxes())"
        >
          <Home class="size-4" />
          <span>Home All Axes</span>
        </CommandItem>
      </CommandGroup>

      <CommandSeparator />

      <CommandGroup heading="Temperature Presets">
        <CommandItem
          value="preheat-pla"
          :disabled="controlsDisabled"
          @select="runAction(() => applyTemperaturePreset(plaPreset))"
        >
          <Flame class="size-4 text-orange-400" />
          <span>Vorheizen PLA</span>
          <CommandShortcut>220°C / 60°C</CommandShortcut>
        </CommandItem>
        <CommandItem
          value="preheat-petg"
          :disabled="controlsDisabled"
          @select="runAction(() => applyTemperaturePreset(petgPreset))"
        >
          <Flame class="size-4 text-orange-400" />
          <span>Vorheizen PETG</span>
          <CommandShortcut>250°C / 75°C</CommandShortcut>
        </CommandItem>
        <CommandItem
          value="cooldown"
          :disabled="controlsDisabled"
          @select="runAction(() => applyTemperaturePreset(cooldownPreset))"
        >
          <Snowflake class="size-4 text-sky-400" />
          <span>Cooldown</span>
          <CommandShortcut>0°C / 0°C</CommandShortcut>
        </CommandItem>
      </CommandGroup>
    </CommandList>
  </CommandDialog>
</template>
