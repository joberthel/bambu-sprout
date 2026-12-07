<script setup lang="ts">
import type {
  FilamentProfile,
  MatchedAmsFilament,
  SlotAssignment,
} from './types'
import { Check, ChevronsUpDown, Plus, RefreshCw, Trash2 } from '@lucide/vue'
import { computed, useId } from 'vue'
import { useI18n } from 'vue-i18n'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import {
  Combobox,
  ComboboxAnchor,
  ComboboxEmpty,
  ComboboxGroup,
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

const props = defineProps<{
  slotAssignments: SlotAssignment[]
  amsFilaments: MatchedAmsFilament[]
  availableMaterialFamilies: string[]
  loadingProfiles: boolean
  getFilteredFilamentsForSlot: (slot: SlotAssignment) => {
    bambu: FilamentProfile[]
    other: FilamentProfile[]
  }
  formatFilamentOptionLabel: (fil: FilamentProfile) => string
  formatProfileMetaSummary: (profileId: string) => string | null
}>()

const emit = defineEmits<{
  refresh: []
  addSlot: []
  removeSlot: [slotIndex: number]
  amsChange: [slot: SlotAssignment, amsSlotId: string]
  materialChange: [slot: SlotAssignment, family: string]
  profileChange: [slot: SlotAssignment, profileId: string]
  colorChange: [slot: SlotAssignment, colorHex: string]
}>()

const { t } = useI18n()
const baseId = useId()

const validAmsFilaments = computed(() =>
  props.amsFilaments.filter(item => Boolean(item.slotId)),
)

function getSelectedProfileLabel(slot: SlotAssignment): string {
  const { bambu, other } = props.getFilteredFilamentsForSlot(slot)
  const found = [
    ...bambu,
    ...other,
  ].find(f => f.id === slot.profileId)
  return found
    ? props.formatFilamentOptionLabel(found)
    : (slot.profileId || t('slicer.filament.profilePlaceholder'))
}
</script>

<template>
  <section class="space-y-3">
    <div class="flex items-center justify-between gap-2">
      <h3 class="text-xs font-semibold uppercase tracking-wider text-muted-foreground">
        {{ t('slicer.filament.heading') }}
      </h3>
      <div class="flex shrink-0 items-center gap-1.5">
        <Button
          size="icon-sm"
          variant="ghost"
          :disabled="loadingProfiles"
          :title="t('slicer.filament.refreshTitle')"
          :aria-label="t('slicer.filament.refreshAria')"
          @click="emit('refresh')"
        >
          <RefreshCw class="h-3.5 w-3.5" :class="{ 'animate-spin': loadingProfiles }" />
        </Button>
        <Button
          size="sm"
          variant="secondary"
          class="h-7 gap-1 px-2 text-xs"
          :disabled="slotAssignments.length >= 8"
          @click="emit('addSlot')"
        >
          <Plus class="h-3.5 w-3.5" />
          <span>{{ t('slicer.filament.addSlot') }}</span>
        </Button>
      </div>
    </div>

    <div class="space-y-3">
      <div
        v-for="slot in slotAssignments"
        :key="slot.slotIndex"
        class="space-y-3 rounded-xl border border-border bg-card/60 p-3.5"
      >
        <div class="flex items-center justify-between gap-2">
          <div class="flex items-center gap-2">
            <label
              class="relative flex h-5 w-5 cursor-pointer items-center justify-center overflow-hidden rounded-full border border-border ring-1 ring-white/15 focus-within:ring-2 focus-within:ring-ring"
              :style="{ backgroundColor: slot.colorHex }"
              :title="t('slicer.filament.pickColorTitle')"
            >
              <input
                :value="slot.colorHex"
                type="color"
                :aria-label="t('slicer.filament.colorInputAria', { label: slot.label })"
                class="absolute inset-0 h-full w-full cursor-pointer opacity-0"
                @input="emit('colorChange', slot, ($event.target as HTMLInputElement).value)"
              >
            </label>
            <span class="text-xs font-semibold text-foreground">
              {{ slot.label }}
            </span>
            <span class="font-mono text-[10px] text-muted-foreground">
              {{ slot.colorHex }}
            </span>
          </div>

          <Button
            v-if="slotAssignments.length > 1"
            type="button"
            variant="ghost"
            size="icon-xs"
            :aria-label="t('slicer.filament.removeSlotAria')"
            class="text-muted-foreground hover:text-destructive"
            @click="emit('removeSlot', slot.slotIndex)"
          >
            <Trash2 class="h-3.5 w-3.5" />
          </Button>
        </div>

        <!-- Visual AMS Spool Cards -->
        <div
          v-if="validAmsFilaments.length > 0"
          class="space-y-1.5"
        >
          <Label class="text-[11px] font-normal text-muted-foreground">
            {{ t('slicer.filament.amsSpoolsLabel') }}
          </Label>
          <div class="grid grid-cols-2 gap-1.5 sm:grid-cols-3 lg:grid-cols-5">
            <button
              v-for="amsItem in validAmsFilaments"
              :key="amsItem.slotId"
              type="button"
              class="flex items-center gap-2 rounded-lg border px-2.5 py-2 text-left transition"
              :class="slot.amsSlotId === amsItem.slotId
                ? 'border-primary bg-primary/10 ring-1 ring-primary/40'
                : 'border-border bg-background/50 hover:border-muted-foreground/50'"
              @click="emit('amsChange', slot, amsItem.slotId)"
            >
              <span
                class="h-3.5 w-3.5 shrink-0 rounded-full border border-white/20"
                :style="{ backgroundColor: amsItem.colorHex }"
              />
              <div class="min-w-0 flex-1">
                <div class="flex items-center justify-between gap-1">
                  <span class="text-[11px] font-semibold text-foreground">
                    {{ amsItem.slotCode }}
                  </span>
                  <Badge
                    v-if="amsItem.remain !== undefined"
                    variant="secondary"
                    class="h-4 px-1 text-[9px] tabular-nums"
                  >
                    {{ amsItem.remain }}%
                  </Badge>
                </div>
                <p class="truncate text-[10px] text-muted-foreground">
                  {{ amsItem.traySubBrands || amsItem.trayType }}
                </p>
              </div>
            </button>

            <button
              type="button"
              class="flex items-center justify-center rounded-lg border px-2.5 py-2 text-[11px] font-medium transition"
              :class="slot.amsSlotId === 'custom'
                ? 'border-primary bg-primary/10 text-primary ring-1 ring-primary/40'
                : 'border-dashed border-border bg-background/30 text-muted-foreground hover:border-muted-foreground/50 hover:text-foreground'"
              @click="emit('amsChange', slot, 'custom')"
            >
              {{ t('slicer.filament.manual') }}
            </button>
          </div>
        </div>

        <!-- Material Family Filter & Searchable Filament Profile Combobox -->
        <div class="grid grid-cols-1 gap-2 sm:grid-cols-12">
          <div class="space-y-1 sm:col-span-4">
            <Label
              :for="`${baseId}-material-${slot.slotIndex}`"
              class="text-[11px] font-normal text-muted-foreground"
            >
              {{ t('slicer.filament.materialFamilyLabel') }}
            </Label>
            <Select
              :model-value="slot.materialFamily || undefined"
              @update:model-value="(val) => { if (typeof val === 'string') emit('materialChange', slot, val) }"
            >
              <SelectTrigger
                :id="`${baseId}-material-${slot.slotIndex}`"
                class="w-full text-xs"
              >
                <SelectValue :placeholder="t('slicer.filament.materialPlaceholder')" />
              </SelectTrigger>
              <SelectContent>
                <SelectItem
                  v-for="family in availableMaterialFamilies"
                  :key="family"
                  :value="family"
                >
                  {{ family === 'All' ? t('slicer.filament.allFamilies') : family }}
                </SelectItem>
              </SelectContent>
            </Select>
          </div>

          <div class="space-y-1 sm:col-span-8">
            <Label
              :for="`${baseId}-profile-${slot.slotIndex}`"
              class="text-[11px] font-normal text-muted-foreground"
            >
              {{ t('slicer.filament.profileLabel') }}
            </Label>
            <Combobox
              :model-value="slot.profileId"
              by="id"
              @update:model-value="(val) => { if (typeof val === 'string') emit('profileChange', slot, val) }"
            >
              <ComboboxAnchor as-child>
                <ComboboxTrigger
                  :id="`${baseId}-profile-${slot.slotIndex}`"
                  class="flex h-9 w-full items-center justify-between gap-2 rounded-md border border-input bg-background px-3 py-1.5 text-left text-xs shadow-xs transition-colors hover:bg-accent/40 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
                >
                  <span class="truncate">{{ getSelectedProfileLabel(slot) }}</span>
                  <ChevronsUpDown class="h-3.5 w-3.5 shrink-0 opacity-50" />
                </ComboboxTrigger>
              </ComboboxAnchor>

              <ComboboxList class="w-[var(--reka-combobox-trigger-width)] min-w-64">
                <ComboboxInput :placeholder="t('slicer.filament.profileSearchPlaceholder')" />
                <ComboboxEmpty>{{ t('slicer.filament.noProfileFound') }}</ComboboxEmpty>
                <ComboboxViewport class="max-h-60">
                  <ComboboxGroup
                    v-if="getFilteredFilamentsForSlot(slot).bambu.length > 0"
                    :heading="t('slicer.filament.vendorBambu')"
                  >
                    <ComboboxItem
                      v-for="fil in getFilteredFilamentsForSlot(slot).bambu"
                      :key="fil.id"
                      :value="fil.id"
                      class="text-xs"
                    >
                      <span class="truncate">{{ formatFilamentOptionLabel(fil) }}</span>
                      <ComboboxItemIndicator class="ml-auto">
                        <Check class="h-3.5 w-3.5" />
                      </ComboboxItemIndicator>
                    </ComboboxItem>
                  </ComboboxGroup>
                  <ComboboxGroup
                    v-if="getFilteredFilamentsForSlot(slot).other.length > 0"
                    :heading="t('slicer.filament.vendorOther')"
                  >
                    <ComboboxItem
                      v-for="fil in getFilteredFilamentsForSlot(slot).other"
                      :key="fil.id"
                      :value="fil.id"
                      class="text-xs"
                    >
                      <span class="truncate">{{ formatFilamentOptionLabel(fil) }}</span>
                      <ComboboxItemIndicator class="ml-auto">
                        <Check class="h-3.5 w-3.5" />
                      </ComboboxItemIndicator>
                    </ComboboxItem>
                  </ComboboxGroup>
                </ComboboxViewport>
              </ComboboxList>
            </Combobox>
          </div>
        </div>

        <p
          v-if="formatProfileMetaSummary(slot.profileId)"
          class="text-[11px] text-muted-foreground"
        >
          {{ formatProfileMetaSummary(slot.profileId) }}
        </p>
      </div>
    </div>
  </section>
</template>
