import { strToU8, zipSync } from 'fflate'
import { describe, expect, it } from 'vitest'
import { extractSlicedArtifacts, inspectModelBuffer } from '../src/archive.js'

describe('slicer archive inspection & extraction', () => {
  it('inspects multi-material 3mf slots and project settings', () => {
    const model3mf = zipSync({
      'Metadata/model_settings.config': strToU8(`
        <config>
          <object id="1">
            <metadata key="name" value="DualBadge" />
            <part id="1"><metadata key="extruder" value="1" /></part>
            <part id="2"><metadata key="extruder" value="2" /></part>
          </object>
          <plate><metadata key="index" value="1" /></plate>
        </config>
      `),
      'Metadata/project_settings.config': strToU8(JSON.stringify({
        filament_type: ['PLA', 'PETG'],
        filament_colour: ['#00AE42', '#FFFFFF'],
      })),
    })

    const result = inspectModelBuffer('badge.3mf', model3mf)
    expect(result.format).toBe('3mf')
    expect(result.isMultiMaterial).toBe(true)
    expect(result.filamentSlots).toEqual([
      {
        slotIndex: 0,
        label: 'Slot 1',
        filamentType: 'PLA',
        colorHex: '#00AE42',
      },
      {
        slotIndex: 1,
        label: 'Slot 2',
        filamentType: 'PETG',
        colorHex: '#FFFFFF',
      },
    ])
    expect(result.objects).toEqual(['DualBadge'])
  })

  it('extracts gcode, slice_info summary, and plate thumbnail from .gcode.3mf', () => {
    const sampleGcode = [
      '; total layer number: 3',
      '; LAYER_CHANGE',
      'G1 Z0.2 F1200',
      'G1 X10 Y10 E1.2',
      '; LAYER_CHANGE',
      'G1 Z0.4 F1200',
      '; LAYER_CHANGE',
      'G1 Z0.6 F1200',
    ].join('\n')

    const sliced3mf = zipSync({
      'Metadata/slice_info.config': strToU8(`
        <config>
          <plate>
            <metadata key="index" value="1" />
            <metadata key="prediction" value="1420" />
            <metadata key="weight" value="18.45" />
            <filament id="1" type="PLA" color="#00AE42" used_m="4.12" used_g="12.3" />
            <filament id="2" type="PLA" color="#FFFFFF" used_m="2.05" used_g="6.15" />
          </plate>
        </config>
      `),
      'Metadata/plate_1.gcode': strToU8(sampleGcode),
      'Metadata/plate_1.png': new Uint8Array([0x89, 0x50, 0x4E, 0x47]),
    })

    const extracted = extractSlicedArtifacts(sliced3mf, 1)
    expect(extracted.gcode).toBe(sampleGcode)
    expect(extracted.thumbnailPng).toEqual(new Uint8Array([0x89, 0x50, 0x4E, 0x47]))
    expect(extracted.summary).toEqual({
      plateNumber: 1,
      estimatedSeconds: 1420,
      layerCount: 3,
      filamentUsedGrams: 18.45,
      filamentUsedMeters: 6.17,
      filaments: [
        {
          slotIndex: 0,
          filamentType: 'PLA',
          colorHex: '#00AE42',
          usedMeters: 4.12,
          usedGrams: 12.3,
        },
        {
          slotIndex: 1,
          filamentType: 'PLA',
          colorHex: '#FFFFFF',
          usedMeters: 2.05,
          usedGrams: 6.15,
        },
      ],
    })
  })
})
