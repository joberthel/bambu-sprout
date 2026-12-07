<script setup lang="ts">
import type {
  BedType,
  BrimType,
  MachineProfile,
  ProcessProfile,
  SlotAssignment,
  SupportType,
} from './types'
import { AlertCircle, Check, ChevronsUpDown, Layers } from '@lucide/vue'
import { computed, ref, useId, watch } from 'vue'
import {
  Accordion,
  AccordionContent,
  AccordionItem,
  AccordionTrigger,
} from '@/components/ui/accordion'
import { Alert, AlertDescription } from '@/components/ui/alert'
import { Button } from '@/components/ui/button'
import {
  Combobox,
  ComboboxAnchor,
  ComboboxEmpty,
  ComboboxInput,
  ComboboxItem,
  ComboboxItemIndicator,
  ComboboxList,
  ComboboxTrigger,
  ComboboxViewport,
} from '@/components/ui/combobox'
import { Label } from '@/components/ui/label'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import { Separator } from '@/components/ui/separator'
import { Slider } from '@/components/ui/slider'
import { Switch } from '@/components/ui/switch'
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group'
import {
  BED_TYPE_OPTIONS,
  BRIM_OPTIONS,
  LAYER_HEIGHT_PRESETS,
} from './types'

const props = withDefaults(defineProps<{
  machines: MachineProfile[]
  compatibleProcesses: ProcessProfile[]
  slotAssignments: SlotAssignment[]
  selectedMachineId: string
  selectedProcessId: string
  bedType: BedType
  layerHeight: number
  infillDensity: number
  wallLoops: number
  brimType: BrimType
  brimWidth: number
  supportEnabled: boolean
  supportType: SupportType
  supportFilamentSlot: number
  sliceError: string | null
  slicing: boolean
  canSlice: boolean
  expertMode?: boolean
}>(), {
  expertMode: false,
})

const emit = defineEmits<{
  'update:selectedMachineId': [value: string]
  'processPresetChange': [processId: string]
  'update:bedType': [value: BedType]
  'update:layerHeight': [value: number]
  'update:infillDensity': [value: number]
  'update:wallLoops': [value: number]
  'update:brimType': [value: BrimType]
  'update:brimWidth': [value: number]
  'update:supportEnabled': [value: boolean]
  'update:supportType': [value: SupportType]
  'update:supportFilamentSlot': [value: number]
  'runSlice': []
}>()

const baseId = useId()

const validMachines = computed(() =>
  props.machines.filter(m => Boolean(m.id)),
)

const validProcesses = computed(() =>
  props.compatibleProcesses.filter(p => Boolean(p.id)),
)

const selectedProcessLabel = computed(() => {
  const found = validProcesses.value.find(p => p.id === props.selectedProcessId)
  return found
    ? found.name
    : (props.selectedProcessId || 'Process-Preset wählen...')
})

const matchedLayerHeightPreset = computed<string | undefined>(() => {
  const match = LAYER_HEIGHT_PRESETS.find(
    preset => Math.abs(props.layerHeight - preset) < 0.005,
  )
  return match !== undefined
    ? match.toFixed(2)
    : undefined
})

const openFineSettings = ref<string | undefined>(props.expertMode ? 'fine-settings' : undefined)

watch(
  () => props.expertMode,
  (isExpert) => {
    openFineSettings.value = isExpert ? 'fine-settings' : undefined
  },
)
</script>

<template>
  <section class="space-y-3 rounded-xl border border-border bg-card/40 p-3.5">
    <h3 class="text-xs font-semibold uppercase tracking-wider text-muted-foreground">
      Druckeinstellungen
    </h3>

    <div class="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
      <div class="space-y-1">
        <Label
          :for="`${baseId}-machine`"
          class="text-[11px] font-normal text-muted-foreground"
        >
          Drucker / Düse
        </Label>
        <Select
          :model-value="selectedMachineId || undefined"
          @update:model-value="(val) => { if (typeof val === 'string') emit('update:selectedMachineId', val) }"
        >
          <SelectTrigger
            :id="`${baseId}-machine`"
            class="w-full text-xs"
          >
            <SelectValue placeholder="Drucker / Düse wählen" />
          </SelectTrigger>
          <SelectContent>
            <SelectItem
              v-for="machine in validMachines"
              :key="machine.id"
              :value="machine.id"
            >
              {{ machine.name }}
            </SelectItem>
          </SelectContent>
        </Select>
      </div>

      <div class="space-y-1">
        <Label
          :for="`${baseId}-process`"
          class="text-[11px] font-normal text-muted-foreground"
        >
          Process-Preset
        </Label>
        <Combobox
          :model-value="selectedProcessId"
          @update:model-value="(val) => { if (typeof val === 'string') emit('processPresetChange', val) }"
        >
          <ComboboxAnchor as-child>
            <ComboboxTrigger
              :id="`${baseId}-process`"
              class="flex h-9 w-full items-center justify-between gap-2 rounded-md border border-input bg-background px-3 py-1.5 text-left text-xs shadow-xs transition-colors hover:bg-accent/40 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
            >
              <span class="truncate">{{ selectedProcessLabel }}</span>
              <ChevronsUpDown class="h-3.5 w-3.5 shrink-0 opacity-50" />
            </ComboboxTrigger>
          </ComboboxAnchor>

          <ComboboxList class="w-[var(--reka-combobox-trigger-width)] min-w-60">
            <ComboboxInput placeholder="Process-Preset suchen..." />
            <ComboboxEmpty>Kein Preset gefunden.</ComboboxEmpty>
            <ComboboxViewport class="max-h-60">
              <ComboboxItem
                v-for="proc in validProcesses"
                :key="proc.id"
                :value="proc.id"
                class="text-xs"
              >
                <span class="truncate">{{ proc.name }}</span>
                <ComboboxItemIndicator class="ml-auto">
                  <Check class="h-3.5 w-3.5" />
                </ComboboxItemIndicator>
              </ComboboxItem>
            </ComboboxViewport>
          </ComboboxList>
        </Combobox>
      </div>
    </div>

    <div class="space-y-1">
      <Label
        :for="`${baseId}-bed-type`"
        class="text-[11px] font-normal text-muted-foreground"
      >
        Druckplatte (Build Plate)
      </Label>
      <Select
        :model-value="bedType"
        @update:model-value="(val) => { if (typeof val === 'string') emit('update:bedType', val as BedType) }"
      >
        <SelectTrigger
          :id="`${baseId}-bed-type`"
          class="w-full text-xs"
        >
          <SelectValue placeholder="Druckplatte wählen" />
        </SelectTrigger>
        <SelectContent>
          <SelectItem
            v-for="plate in BED_TYPE_OPTIONS"
            :key="plate.value"
            :value="plate.value"
          >
            {{ plate.label }}
          </SelectItem>
        </SelectContent>
      </Select>
    </div>

    <Separator />

    <!-- Layer Height -->
    <div class="space-y-1.5">
      <div class="flex items-center justify-between text-xs">
        <Label class="text-xs font-medium text-foreground">
          Schichthöhe (Layer Height)
        </Label>
        <span class="font-semibold tabular-nums text-foreground">
          {{ layerHeight.toFixed(2) }} mm
        </span>
      </div>
      <ToggleGroup
        type="single"
        variant="outline"
        size="sm"
        :spacing="1"
        :model-value="matchedLayerHeightPreset"
        aria-label="Layer height presets"
        class="grid w-full grid-cols-3 gap-1.5 sm:grid-cols-6"
        @update:model-value="(val) => { if (typeof val === 'string' && val) emit('update:layerHeight', Number(val)) }"
      >
        <ToggleGroupItem
          v-for="preset in LAYER_HEIGHT_PRESETS"
          :key="preset"
          :value="preset.toFixed(2)"
          class="w-full justify-center text-xs tabular-nums data-[state=on]:border-primary/50 data-[state=on]:bg-primary/15 data-[state=on]:text-primary"
        >
          {{ preset.toFixed(2) }}
        </ToggleGroupItem>
      </ToggleGroup>
    </div>

    <!-- Fine settings Accordion (collapsed in Schnell-Modus, expanded in Experten-Modus) -->
    <Accordion
      v-model="openFineSettings"
      type="single"
      collapsible
      class="rounded-lg border border-border bg-muted/20 px-3"
    >
      <AccordionItem value="fine-settings" class="border-b-0">
        <AccordionTrigger class="py-2.5 text-xs font-medium hover:no-underline">
          <span>Feineinstellungen (Infill {{ infillDensity }}% · {{ wallLoops }} Wände · Brim · Supports)</span>
        </AccordionTrigger>
        <AccordionContent class="space-y-3 pb-3 pt-1">
          <!-- Infill & Wall Loops -->
          <div class="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div
              data-reka-swipe-ignore
              class="space-y-2.5 rounded-lg border border-border bg-muted/30 p-3"
            >
              <div class="flex items-center justify-between text-xs">
                <Label class="text-xs font-medium text-foreground">
                  Infill Density
                </Label>
                <span class="font-semibold tabular-nums text-foreground">
                  {{ infillDensity }}%
                </span>
              </div>
              <Slider
                :model-value="[infillDensity]"
                :min="0"
                :max="100"
                :step="5"
                aria-label="Infill Density"
                @update:model-value="(val) => { if (val?.[0] !== undefined) emit('update:infillDensity', val[0]) }"
              />
            </div>

            <div class="flex flex-col justify-between rounded-lg border border-border bg-muted/30 p-3">
              <div class="flex items-center justify-between text-xs">
                <Label class="text-xs font-medium text-foreground">
                  Wall Loops
                </Label>
                <span class="font-semibold tabular-nums text-foreground">
                  {{ wallLoops }}
                </span>
              </div>
              <div class="mt-2 flex items-center gap-1.5">
                <Button
                  size="sm"
                  variant="secondary"
                  class="h-8 flex-1"
                  aria-label="Decrease wall loops"
                  :disabled="wallLoops <= 1"
                  @click="emit('update:wallLoops', Math.max(1, wallLoops - 1))"
                >
                  -
                </Button>
                <Button
                  size="sm"
                  variant="secondary"
                  class="h-8 flex-1"
                  aria-label="Increase wall loops"
                  :disabled="wallLoops >= 12"
                  @click="emit('update:wallLoops', Math.min(12, wallLoops + 1))"
                >
                  +
                </Button>
              </div>
            </div>
          </div>

          <!-- Brim -->
          <div class="space-y-2.5 rounded-lg border border-border bg-muted/30 p-3">
            <div class="flex items-center justify-between text-xs">
              <Label class="text-xs font-medium text-foreground">
                Brim
              </Label>
              <span class="text-[11px] text-muted-foreground">
                {{ brimType === 'no_brim' ? 'Disabled' : `${brimType.replace(/_/g, ' ')} · ${brimWidth} mm` }}
              </span>
            </div>
            <ToggleGroup
              type="single"
              variant="outline"
              size="sm"
              :spacing="1"
              :model-value="brimType"
              aria-label="Brim type"
              class="grid w-full grid-cols-5 gap-1"
              @update:model-value="(val) => { if (typeof val === 'string' && val) emit('update:brimType', val as BrimType) }"
            >
              <ToggleGroupItem
                v-for="option in BRIM_OPTIONS"
                :key="option.value"
                :value="option.value"
                class="w-full justify-center px-1.5 text-[11px] data-[state=on]:border-primary/50 data-[state=on]:bg-primary/15 data-[state=on]:text-primary"
              >
                {{ option.label }}
              </ToggleGroupItem>
            </ToggleGroup>

            <div
              v-if="brimType !== 'no_brim'"
              data-reka-swipe-ignore
              class="space-y-2 pt-1"
            >
              <div class="flex items-center justify-between text-xs">
                <Label class="text-xs font-medium text-foreground">
                  Brim Width
                </Label>
                <span class="font-semibold tabular-nums text-foreground">
                  {{ brimWidth }} mm
                </span>
              </div>
              <Slider
                :model-value="[brimWidth]"
                :min="1"
                :max="20"
                :step="1"
                aria-label="Brim Width"
                @update:model-value="(val) => { if (val?.[0] !== undefined) emit('update:brimWidth', val[0]) }"
              />
            </div>
          </div>

          <!-- Support -->
          <div class="space-y-2.5 rounded-lg border border-border bg-muted/30 p-3">
            <div class="flex items-center justify-between gap-2">
              <div class="space-y-0.5">
                <Label
                  :for="`${baseId}-support-enabled`"
                  class="cursor-pointer text-xs font-medium text-foreground"
                >
                  Generate Supports
                </Label>
                <p class="text-[11px] text-muted-foreground">
                  Add breakaway or tree scaffolding under overhangs
                </p>
              </div>
              <Switch
                :id="`${baseId}-support-enabled`"
                :model-value="supportEnabled"
                @update:model-value="val => emit('update:supportEnabled', val)"
              />
            </div>

            <div
              v-if="supportEnabled"
              class="grid grid-cols-1 gap-2 pt-1 sm:grid-cols-2"
            >
              <div class="space-y-1">
                <Label
                  :for="`${baseId}-support-style`"
                  class="text-[11px] font-normal text-muted-foreground"
                >
                  Support Style
                </Label>
                <Select
                  :model-value="supportType"
                  @update:model-value="(val) => { if (typeof val === 'string') emit('update:supportType', val as SupportType) }"
                >
                  <SelectTrigger
                    :id="`${baseId}-support-style`"
                    class="w-full text-xs"
                  >
                    <SelectValue placeholder="Support style" />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="normal(auto)">
                      Normal (Auto)
                    </SelectItem>
                    <SelectItem value="tree(auto)">
                      Tree (Auto)
                    </SelectItem>
                  </SelectContent>
                </Select>
              </div>

              <div class="space-y-1">
                <Label
                  :for="`${baseId}-support-filament`"
                  class="text-[11px] font-normal text-muted-foreground"
                >
                  Support Filament
                </Label>
                <Select
                  :model-value="String(supportFilamentSlot)"
                  @update:model-value="(val) => { if (typeof val === 'string') emit('update:supportFilamentSlot', Number(val)) }"
                >
                  <SelectTrigger
                    :id="`${baseId}-support-filament`"
                    class="w-full text-xs"
                  >
                    <SelectValue placeholder="Support filament" />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="0">
                      Same as Object
                    </SelectItem>
                    <SelectItem
                      v-for="slot in slotAssignments"
                      :key="slot.slotIndex"
                      :value="String(slot.slotIndex + 1)"
                    >
                      {{ slot.label }}
                    </SelectItem>
                  </SelectContent>
                </Select>
              </div>
            </div>
          </div>
        </AccordionContent>
      </AccordionItem>
    </Accordion>

    <Alert
      v-if="sliceError"
      variant="destructive"
    >
      <AlertCircle class="h-4 w-4" />
      <AlertDescription class="text-xs">
        {{ sliceError }}
      </AlertDescription>
    </Alert>

    <div class="sticky bottom-2 z-10 pt-1">
      <Button
        size="lg"
        variant="default"
        class="w-full gap-2 shadow-lg"
        :disabled="!canSlice"
        @click="emit('runSlice')"
      >
        <Layers class="h-4 w-4" :class="{ 'animate-pulse': slicing }" />
        <span>{{ slicing ? 'Slicing in Bambu Studio...' : 'Slice & Preview' }}</span>
      </Button>
    </div>
  </section>
</template>
