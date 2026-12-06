export const STAGE_LABELS: Readonly<Record<number, string>> = {
  [-1]: 'Idle',
  0: 'Printing',
  1: 'Auto Bed Leveling',
  2: 'Heatbed Preheating',
  3: 'Sweeping XY Mech Mode',
  4: 'Changing Filament',
  5: 'M400 Pause',
  6: 'Paused (Filament Runout)',
  7: 'Heating Hotend',
  8: 'Calibrating Extrusion',
  9: 'Scanning Bed Surface',
  10: 'Inspecting First Layer',
  11: 'Identifying Build Plate',
  13: 'Homing Toolhead',
  14: 'Cleaning Nozzle Tip',
  15: 'Checking Extruder Temp',
  17: 'Paused (Front Cover)',
  19: 'Calibrating Extrusion Flow',
  22: 'Filament Unloading',
  24: 'Filament Loading',
  25: 'Calibrating Motor Noise',
  255: 'Idle',
}

export function resolveStageLabel(stage: number): string {
  return STAGE_LABELS[stage] ?? `Stage ${stage}`
}
