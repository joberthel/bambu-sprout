<script setup lang="ts">
import type { SliceJobView } from './types'
import type { PreviewToolLegendItem } from '@/components/GcodePreview3d.vue'
import type { StorageSource } from '@/lib/printerFiles'
import {
  AlertCircle,
  CheckCircle2,
  Download,
  HardDrive,
  Play,
  Upload,
  Usb,
} from '@lucide/vue'
import { useId } from 'vue'
import { useI18n } from 'vue-i18n'
import GcodePreview3d from '@/components/GcodePreview3d.vue'
import PrintLaunchPanel from '@/components/PrintLaunchPanel.vue'
import { Alert, AlertDescription } from '@/components/ui/alert'
import { Button, buttonVariants } from '@/components/ui/button'
import { Label } from '@/components/ui/label'
import { Separator } from '@/components/ui/separator'
import { Switch } from '@/components/ui/switch'
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group'

defineProps<{
  activeJob: SliceJobView
  slicedGcode: string
  formattedSliceTime: string
  previewToolColors: Record<number, string>
  previewLegend: PreviewToolLegendItem[]
  targetStorage: StorageSource
  startAfterUpload: boolean
  useAms: boolean
  bedLeveling: boolean
  flowCalibration: boolean
  hasAms?: boolean
  canAutoStartPrint: boolean
  canSendToPrinter: boolean
  readOnly: boolean
  sendingToPrinter: boolean
  printerFeedbackError: string | null
  printerFeedbackSuccess: string | null
}>()

const emit = defineEmits<{
  'update:targetStorage': [value: StorageSource]
  'update:startAfterUpload': [value: boolean]
  'update:useAms': [value: boolean]
  'update:bedLeveling': [value: boolean]
  'update:flowCalibration': [value: boolean]
  'sendToPrinter': []
}>()

const { t } = useI18n()
const baseId = useId()
</script>

<template>
  <section class="space-y-3">
    <div class="flex flex-wrap items-center justify-between gap-2">
      <h3 class="text-xs font-semibold uppercase tracking-wider text-muted-foreground">
        {{ t('slicer.preview.heading') }}
      </h3>
      <a
        :href="`/api/slicer/jobs/${encodeURIComponent(activeJob.id)}/file`"
        :download="activeJob.outputFilename"
        :class="buttonVariants({ variant: 'outline', size: 'sm' })"
      >
        <Download class="h-3.5 w-3.5" />
        <span>{{ t('slicer.preview.download3mf') }}</span>
      </a>
    </div>

    <!-- Summary metrics -->
    <div class="grid grid-cols-3 gap-2 text-center">
      <div class="rounded-lg border border-border bg-card/60 p-2">
        <p class="text-[11px] text-muted-foreground">
          {{ t('slicer.preview.estTime') }}
        </p>
        <p class="mt-0.5 text-sm font-semibold tabular-nums text-foreground">
          {{ formattedSliceTime }}
        </p>
      </div>
      <div class="rounded-lg border border-border bg-card/60 p-2">
        <p class="text-[11px] text-muted-foreground">
          {{ t('slicer.preview.layers') }}
        </p>
        <p class="mt-0.5 text-sm font-semibold tabular-nums text-foreground">
          {{ activeJob.summary?.layerCount ?? '--' }}
        </p>
      </div>
      <div class="rounded-lg border border-border bg-card/60 p-2">
        <p class="text-[11px] text-muted-foreground">
          {{ t('slicer.preview.filament') }}
        </p>
        <p class="mt-0.5 text-sm font-semibold tabular-nums text-foreground">
          {{ activeJob.summary?.filamentUsedGrams !== null && activeJob.summary?.filamentUsedGrams !== undefined
            ? `${activeJob.summary.filamentUsedGrams.toFixed(1)} ${t('common.units.grams')}`
            : '--' }}
        </p>
      </div>
    </div>

    <GcodePreview3d
      :gcode="slicedGcode"
      :tool-colors="previewToolColors"
      :legend="previewLegend"
    />

    <!-- Send to Printer -->
    <div class="space-y-3 rounded-xl border border-border bg-card/50 p-3.5">
      <div class="flex items-center justify-between gap-2">
        <h4 class="text-xs font-semibold text-foreground">
          {{ t('slicer.preview.sendHeading') }}
        </h4>
        <span class="truncate text-[11px] text-muted-foreground">
          {{ activeJob.outputFilename }}
        </span>
      </div>

      <ToggleGroup
        type="single"
        variant="outline"
        size="default"
        :spacing="2"
        :model-value="targetStorage"
        :disabled="sendingToPrinter"
        :aria-label="t('slicer.preview.targetStorageAria')"
        class="grid w-full grid-cols-2 gap-2"
        @update:model-value="(val) => { if (val === 'internal' || val === 'usb') emit('update:targetStorage', val) }"
      >
        <ToggleGroupItem
          value="internal"
          class="w-full justify-center gap-1.5 text-xs data-[state=on]:border-sky-500/50 data-[state=on]:bg-sky-500/15 data-[state=on]:text-sky-600 dark:data-[state=on]:text-sky-200"
        >
          <HardDrive class="h-3.5 w-3.5" />
          <span>{{ t('common.storage.internal') }}</span>
        </ToggleGroupItem>
        <ToggleGroupItem
          value="usb"
          class="w-full justify-center gap-1.5 text-xs data-[state=on]:border-emerald-500/50 data-[state=on]:bg-emerald-500/15 data-[state=on]:text-emerald-600 dark:data-[state=on]:text-emerald-200"
        >
          <Usb class="h-3.5 w-3.5" />
          <span>{{ t('common.storage.usbStick') }}</span>
        </ToggleGroupItem>
      </ToggleGroup>

      <Separator />

      <div class="space-y-2.5">
        <div class="flex items-center justify-between gap-2 rounded-lg border border-border bg-background/50 px-3 py-2">
          <Label
            :for="`${baseId}-start-after-upload`"
            class="cursor-pointer text-xs font-normal text-foreground"
          >
            {{ t('slicer.preview.startImmediately') }}
          </Label>
          <Switch
            :id="`${baseId}-start-after-upload`"
            :model-value="startAfterUpload"
            :disabled="!canAutoStartPrint || sendingToPrinter"
            @update:model-value="val => emit('update:startAfterUpload', val)"
          />
        </div>

        <PrintLaunchPanel
          :bed-leveling="bedLeveling"
          :flow-calibration="flowCalibration"
          :use-ams="useAms"
          :has-ams="hasAms"
          :show-timelapse="false"
          :disabled="sendingToPrinter"
          @update:bed-leveling="val => emit('update:bedLeveling', val)"
          @update:flow-calibration="val => emit('update:flowCalibration', val)"
          @update:use-ams="val => emit('update:useAms', val)"
        />
      </div>

      <Alert
        v-if="printerFeedbackError"
        variant="destructive"
      >
        <AlertCircle class="h-4 w-4" />
        <AlertDescription class="text-xs">
          {{ printerFeedbackError }}
        </AlertDescription>
      </Alert>

      <Alert
        v-if="printerFeedbackSuccess"
        role="status"
        class="border-emerald-500/30 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300"
      >
        <CheckCircle2 class="h-4 w-4 text-emerald-500 dark:text-emerald-400" />
        <AlertDescription class="text-xs text-emerald-700 dark:text-emerald-300">
          {{ printerFeedbackSuccess }}
        </AlertDescription>
      </Alert>

      <Button
        size="default"
        variant="default"
        class="w-full gap-2"
        :disabled="!canSendToPrinter || sendingToPrinter"
        @click="emit('sendToPrinter')"
      >
        <Play v-if="startAfterUpload && canAutoStartPrint" class="h-4 w-4" />
        <Upload v-else class="h-4 w-4" />
        <span>
          {{ !canSendToPrinter
            ? (readOnly ? t('common.locks.readOnly') : t('common.locks.printerOfflineShort'))
            : sendingToPrinter
              ? t('slicer.preview.sending')
              : (startAfterUpload && canAutoStartPrint ? t('slicer.preview.uploadAndPrintNow') : t('slicer.preview.uploadToStorage')) }}
        </span>
      </Button>
    </div>
  </section>
</template>
