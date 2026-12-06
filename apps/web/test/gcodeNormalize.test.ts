import { describe, expect, it } from 'vitest'
import { normalizeBambuGcodeForPreview } from '../src/lib/gcodeNormalize.js'

describe('normalizeBambuGcodeForPreview', () => {
  it('injects T<n> tool changes for Bambu M620 commands when missing and preserves existing T<n>', () => {
    const raw = [
      '; LAYER_CHANGE',
      'M620 S0A',
      'G1 X10 Y10 E0.5',
      '; LAYER_CHANGE',
      'M620 S2A',
      'G1 X20 Y20 E0.8',
      'M620 S255',
      'M620 S1A',
      'T1',
      'G1 X30 Y30 E1.2',
    ].join('\n')

    const result = normalizeBambuGcodeForPreview(raw)
    expect(result.layerCountEstimate).toBe(2)
    expect(result.toolIndices).toEqual([0, 1, 2])
    expect(result.gcode).toContain('M620 S0A\nT0\nG1 X10 Y10 E0.5')
    expect(result.gcode).toContain('M620 S2A\nT2\nG1 X20 Y20 E0.8')
    expect(result.gcode).not.toContain('T255')
    expect(result.gcode).toContain('M620 S1A\nT1\nG1 X30 Y30 E1.2')
  })
})
