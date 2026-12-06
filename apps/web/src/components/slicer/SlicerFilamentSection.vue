<script setup lang="ts">
import type {
  FilamentProfile,
  MatchedAmsFilament,
  SlotAssignment,
} from './types'
import { Plus, RefreshCw, Trash2 } from '@lucide/vue'
import { computed, useId } from 'vue'
import { Button } from '@/components/ui/button'
import { Label } from '@/components/ui/label'
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectLabel,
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

const baseId = useId()

const validAmsFilaments = computed(() =>
  props.amsFilaments.filter(item => Boolean(item.slotId)),
)
</script>

<template>
  <section class="space-y-2.5">
    <div class="flex items-center justify-between gap-2">
      <div>
        <h3 class="text-xs font-semibold uppercase tracking-wider text-muted-foreground">
          2. Filaments (AMS 2 Pro &amp; Bambu Studio Profiles)
        </h3>
        <p class="text-[11px] text-muted-foreground">
          Matched automatically from loaded AMS 2 Pro spools — override or add slots for multi-material prints.
        </p>
      </div>
      <div class="flex shrink-0 items-center gap-1.5">
        <Button
          size="icon-sm"
          variant="ghost"
          :disabled="loadingProfiles"
          title="Refresh AMS filaments & profiles"
          aria-label="Refresh AMS filaments and profiles"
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
          <span>Add Slot</span>
        </Button>
      </div>
    </div>

    <div class="space-y-2">
      <div
        v-for="slot in slotAssignments"
        :key="slot.slotIndex"
        class="space-y-2.5 rounded-xl border border-border bg-card/60 p-3"
      >
        <div class="flex items-center justify-between gap-2">
          <div class="flex items-center gap-2">
            <label
              class="relative flex h-5 w-5 cursor-pointer items-center justify-center overflow-hidden rounded-full border border-border ring-1 ring-white/15 focus-within:ring-2 focus-within:ring-ring"
              :style="{ backgroundColor: slot.colorHex }"
              title="Pick filament preview color"
            >
              <input
                :value="slot.colorHex"
                type="color"
                :aria-label="`Color for ${slot.label}`"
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
            aria-label="Remove filament slot"
            class="text-muted-foreground hover:text-destructive"
            @click="emit('removeSlot', slot.slotIndex)"
          >
            <Trash2 class="h-3.5 w-3.5" />
          </Button>
        </div>

        <div class="grid grid-cols-1 gap-2 sm:grid-cols-12">
          <div class="space-y-1 sm:col-span-5">
            <Label
              :for="`${baseId}-ams-${slot.slotIndex}`"
              class="text-[11px] font-normal text-muted-foreground"
            >
              AMS 2 Pro Spool
            </Label>
            <Select
              :model-value="slot.amsSlotId || undefined"
              @update:model-value="(val) => { if (typeof val === 'string') emit('amsChange', slot, val) }"
            >
              <SelectTrigger
                :id="`${baseId}-ams-${slot.slotIndex}`"
                class="w-full text-xs"
              >
                <SelectValue placeholder="Select AMS spool" />
              </SelectTrigger>
              <SelectContent>
                <SelectItem
                  v-for="amsItem in validAmsFilaments"
                  :key="amsItem.slotId"
                  :value="amsItem.slotId"
                >
                  {{ amsItem.label }}{{ amsItem.remain !== undefined ? ` (${amsItem.remain}%)` : '' }}
                </SelectItem>
                <SelectItem value="custom">
                  Custom / Manual Filament
                </SelectItem>
              </SelectContent>
            </Select>
          </div>

          <div class="space-y-1 sm:col-span-2">
            <Label
              :for="`${baseId}-material-${slot.slotIndex}`"
              class="text-[11px] font-normal text-muted-foreground"
            >
              Material
            </Label>
            <Select
              :model-value="slot.materialFamily || undefined"
              @update:model-value="(val) => { if (typeof val === 'string') emit('materialChange', slot, val) }"
            >
              <SelectTrigger
                :id="`${baseId}-material-${slot.slotIndex}`"
                class="w-full text-xs"
              >
                <SelectValue placeholder="Material" />
              </SelectTrigger>
              <SelectContent>
                <SelectItem
                  v-for="family in availableMaterialFamilies"
                  :key="family"
                  :value="family"
                >
                  {{ family }}
                </SelectItem>
              </SelectContent>
            </Select>
          </div>

          <div class="space-y-1 sm:col-span-5">
            <Label
              :for="`${baseId}-profile-${slot.slotIndex}`"
              class="text-[11px] font-normal text-muted-foreground"
            >
              Bambu Studio Profile
            </Label>
            <Select
              :model-value="slot.profileId || undefined"
              @update:model-value="(val) => { if (typeof val === 'string') emit('profileChange', slot, val) }"
            >
              <SelectTrigger
                :id="`${baseId}-profile-${slot.slotIndex}`"
                class="w-full text-xs"
              >
                <SelectValue placeholder="Select filament profile" />
              </SelectTrigger>
              <SelectContent>
                <SelectGroup v-if="getFilteredFilamentsForSlot(slot).bambu.length > 0">
                  <SelectLabel>Bambu Lab</SelectLabel>
                  <SelectItem
                    v-for="fil in getFilteredFilamentsForSlot(slot).bambu"
                    :key="fil.id"
                    :value="fil.id"
                  >
                    {{ formatFilamentOptionLabel(fil) }}
                  </SelectItem>
                </SelectGroup>
                <SelectGroup v-if="getFilteredFilamentsForSlot(slot).other.length > 0">
                  <SelectLabel>Generic / Third-Party</SelectLabel>
                  <SelectItem
                    v-for="fil in getFilteredFilamentsForSlot(slot).other"
                    :key="fil.id"
                    :value="fil.id"
                  >
                    {{ formatFilamentOptionLabel(fil) }}
                  </SelectItem>
                </SelectGroup>
              </SelectContent>
            </Select>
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
