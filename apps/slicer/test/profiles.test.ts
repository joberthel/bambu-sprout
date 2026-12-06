import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  applyProcessOverrides,
  loadProfileCatalog,
  pickDefaultMachineId,
  pickDefaultProcessId,
  resolveProfileInheritance,
  writeResolvedSliceConfigFiles,
} from '../src/profiles.js'

describe('slicer profiles', () => {
  it('resolves inheritance chains and detects cycles safely', () => {
    const map = new Map<string, Record<string, unknown>>([
      [
        'base',
        { name: 'base', a: '1', b: '2' },
      ],
      [
        'child',
        {
          name: 'child',
          inherits: 'base',
          b: '3',
          c: '4',
        },
      ],
      [
        'loopA',
        { name: 'loopA', inherits: 'loopB' },
      ],
      [
        'loopB',
        { name: 'loopB', inherits: 'loopA' },
      ],
    ])

    expect(resolveProfileInheritance('child', map)).toEqual({
      name: 'child',
      a: '1',
      b: '3',
      c: '4',
    })
    expect(resolveProfileInheritance('loopA', map)).toEqual({
      name: 'loopA',
    })
  })

  it('loads and resolves vendor profile directories with overrides', async () => {
    const tempDir = await mkdtemp(path.join(os.tmpdir(), 'bambu-profiles-test-'))
    try {
      await mkdir(path.join(tempDir, 'machine'), { recursive: true })
      await mkdir(path.join(tempDir, 'process'), { recursive: true })
      await mkdir(path.join(tempDir, 'filament'), { recursive: true })

      await writeFile(path.join(tempDir, 'machine/common.json'), JSON.stringify({
        name: 'fdm_machine_common',
        instantiation: 'false',
        gcode_flavor: 'marlin',
      }))
      await writeFile(path.join(tempDir, 'machine/p2s.json'), JSON.stringify({
        name: 'Bambu Lab P2S 0.4 nozzle',
        inherits: 'fdm_machine_common',
        instantiation: 'true',
        printer_model: 'Bambu Lab P2S',
        nozzle_diameter: ['0.4'],
      }))
      await writeFile(path.join(tempDir, 'process/common.json'), JSON.stringify({
        name: 'fdm_process_common',
        instantiation: 'false',
        wall_loops: '2',
      }))
      await writeFile(path.join(tempDir, 'process/standard.json'), JSON.stringify({
        name: '0.20mm Standard @BBL P2S',
        inherits: 'fdm_process_common',
        instantiation: 'true',
        layer_height: '0.2',
        compatible_printers: ['Bambu Lab P2S 0.4 nozzle'],
      }))
      await writeFile(path.join(tempDir, 'filament/pla.json'), JSON.stringify({
        name: 'Bambu PLA Basic @BBL P2S',
        instantiation: 'true',
        filament_type: ['PLA'],
        filament_vendor: ['Bambu'],
        default_filament_colour: ['#00AE42'],
        nozzle_temperature_range_low: ['190'],
        nozzle_temperature_range_high: ['240'],
        hot_plate_temp: ['55'],
        compatible_printers: ['Bambu Lab P2S 0.4 nozzle'],
      }))

      const catalog = await loadProfileCatalog(tempDir)
      expect(catalog.source).toBe('bambu-studio')
      expect(catalog.machines).toHaveLength(1)
      expect(catalog.processes).toHaveLength(1)
      expect(catalog.filaments).toHaveLength(1)

      const machineId = pickDefaultMachineId(catalog, '0.4')
      const processId = pickDefaultProcessId(catalog, machineId)
      expect(machineId).toBe('Bambu Lab P2S 0.4 nozzle')
      expect(processId).toBe('0.20mm Standard @BBL P2S')

      const written = await writeResolvedSliceConfigFiles({
        workDir: tempDir,
        catalog,
        machineId,
        processId,
        filaments: [
          { profileId: 'Bambu PLA Basic @BBL P2S', colorHex: '#ff6a13' },
        ],
        overrides: {
          brimType: 'outer_only',
          brimWidth: 6,
          layerHeight: 0.16,
          infillDensity: 25,
          wallLoops: 4,
          supportEnabled: true,
          supportType: 'tree(auto)',
        },
      })

      expect(written.filamentPaths).toHaveLength(1)
    }
    finally {
      await rm(tempDir, { recursive: true, force: true })
    }
  })

  it('applies stringified Bambu Studio process overrides correctly', () => {
    const merged = applyProcessOverrides({ wall_loops: '2' }, {
      brimType: 'outer_and_inner',
      brimWidth: 8,
      layerHeight: 0.12,
      infillDensity: 35,
      wallLoops: 5,
      supportEnabled: true,
      supportType: 'tree(auto)',
      supportFilamentSlot: 2,
      supportInterfaceFilamentSlot: 2,
    })

    expect(merged).toEqual({
      curr_bed_type: 'Textured PEI Plate',
      wall_loops: '5',
      brim_type: 'outer_and_inner',
      brim_width: '8',
      layer_height: '0.12',
      sparse_infill_density: '35%',
      enable_support: '1',
      support_type: 'tree(auto)',
      support_filament: '2',
      support_interface_filament: '2',
    })

    expect(applyProcessOverrides({}, { bedType: 'High Temp Plate' }).curr_bed_type).toBe('High Temp Plate')
  })
})
