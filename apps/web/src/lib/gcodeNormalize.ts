export interface NormalizedGcodeResult {
  gcode: string
  toolIndices: number[]
  layerCountEstimate: number
}

const M620_TOOL_RE = /^M620\s+S(\d+)([A-Z])?(?:\s*;.*)?$/i
const STANDARD_TOOL_RE = /^T(\d+)(?:\s*;.*)?$/i

export function normalizeBambuGcodeForPreview(rawGcode: string): NormalizedGcodeResult {
  const lines = rawGcode.split(/\r?\n/)
  const outLines: string[] = []
  const tools = new Set<number>()
  let layerMarkers = 0
  let pendingToolSwitch: number | null = null

  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i] ?? ''
    const trimmed = line.trim()

    if (trimmed.startsWith('; LAYER_CHANGE') || trimmed.startsWith(';LAYER:'))
      layerMarkers += 1

    const m620Match = trimmed.match(M620_TOOL_RE)
    if (m620Match?.[1]) {
      const slot = Number.parseInt(m620Match[1], 10)
      if (Number.isInteger(slot) && slot >= 0 && slot <= 7) {
        tools.add(slot)
        pendingToolSwitch = slot
      }
      outLines.push(line)
      continue
    }

    const toolMatch = trimmed.match(STANDARD_TOOL_RE)
    if (toolMatch?.[1]) {
      const slot = Number.parseInt(toolMatch[1], 10)
      if (Number.isInteger(slot) && slot >= 0 && slot <= 7)
        tools.add(slot)
      pendingToolSwitch = null
      outLines.push(line)
      continue
    }

    // If Bambu Studio emitted M620 S<n>A without a following T<n>, inject T<n> right after M620.1/T or before next move.
    if (pendingToolSwitch !== null && (trimmed.startsWith('G0 ') || trimmed.startsWith('G1 ') || trimmed === 'M620.1')) {
      outLines.push(`T${pendingToolSwitch}`)
      pendingToolSwitch = null
    }

    outLines.push(line)
  }

  if (tools.size === 0)
    tools.add(0)

  return {
    gcode: outLines.join('\n'),
    toolIndices: [...tools].sort((a, b) => a - b),
    layerCountEstimate: layerMarkers,
  }
}
