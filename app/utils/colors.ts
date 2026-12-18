export interface ParsedColor {
  hex: string
  rgb: string
  hsl: string
}

export type WcagGrade = 'AAA' | 'AA' | 'AA Large' | 'Fail'

export interface ContrastReadout {
  ratio: number
  formatted: string
  grade: WcagGrade
}

export interface ColorSurfaceContrast {
  obsidian: ContrastReadout
  paper: ContrastReadout
}

// Warm Obsidian (#141413) and Warm Paper (#f8f7f4) base surfaces.
const WARM_OBSIDIAN_RGB: [number, number, number] = [20, 20, 19]
const WARM_PAPER_RGB: [number, number, number] = [248, 247, 244]

function parseRgbTuple(input: string): [number, number, number] | null {
  const s = input.trim()
  let r: number | null = null
  let g: number | null = null
  let b: number | null = null

  if (s.startsWith('#')) {
    const raw = s.slice(1)
    if (raw.length === 3 || raw.length === 4) {
      r = Number.parseInt(raw[0]! + raw[0]!, 16)
      g = Number.parseInt(raw[1]! + raw[1]!, 16)
      b = Number.parseInt(raw[2]! + raw[2]!, 16)
    }
    else if (raw.length === 6 || raw.length === 8) {
      r = Number.parseInt(raw.slice(0, 2), 16)
      g = Number.parseInt(raw.slice(2, 4), 16)
      b = Number.parseInt(raw.slice(4, 6), 16)
    }
  }
  else {
    const rgbMatch = s.match(/^rgba?\(\s*(\d{1,3})[\s,]+(\d{1,3})[\s,]+(\d{1,3})/i)
    if (rgbMatch) {
      r = Math.min(255, Number(rgbMatch[1]))
      g = Math.min(255, Number(rgbMatch[2]))
      b = Math.min(255, Number(rgbMatch[3]))
    }
  }

  if (r === null || g === null || b === null || Number.isNaN(r) || Number.isNaN(g) || Number.isNaN(b)) {
    return null
  }
  return [r, g, b]
}

function relativeLuminance([r, g, b]: [number, number, number]): number {
  const toLinear = (channel: number) => {
    const c = channel / 255
    return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4
  }
  return 0.2126 * toLinear(r) + 0.7152 * toLinear(g) + 0.0722 * toLinear(b)
}

function buildContrastReadout(fg: [number, number, number], bg: [number, number, number]): ContrastReadout {
  const l1 = relativeLuminance(fg)
  const l2 = relativeLuminance(bg)
  const ratio = (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05)
  const rounded = Math.round(ratio * 10) / 10
  const grade: WcagGrade = ratio >= 7 ? 'AAA' : ratio >= 4.5 ? 'AA' : ratio >= 3 ? 'AA Large' : 'Fail'
  return {
    ratio,
    formatted: `${rounded.toFixed(1)}:1`,
    grade,
  }
}

export function getColorSurfaceContrast(input: string): ColorSurfaceContrast | null {
  const tuple = parseRgbTuple(input)
  if (!tuple) return null
  return {
    obsidian: buildContrastReadout(tuple, WARM_OBSIDIAN_RGB),
    paper: buildContrastReadout(tuple, WARM_PAPER_RGB),
  }
}

export function parseColorFormats(input: string): ParsedColor | null {
  const tuple = parseRgbTuple(input)
  if (!tuple) return null
  const [r, g, b] = tuple

  const hex = `#${[r, g, b].map(v => v.toString(16).padStart(2, '0')).join('')}`
  const rgb = `rgb(${r}, ${g}, ${b})`

  const rn = r / 255
  const gn = g / 255
  const bn = b / 255
  const max = Math.max(rn, gn, bn)
  const min = Math.min(rn, gn, bn)
  const d = max - min
  const l = (max + min) / 2
  let h = 0
  let sat = 0

  if (d !== 0) {
    sat = d / (1 - Math.abs(2 * l - 1))
    switch (max) {
      case rn:
        h = ((gn - bn) / d) % 6
        break
      case gn:
        h = (bn - rn) / d + 2
        break
      default:
        h = (rn - gn) / d + 4
        break
    }
    h = Math.round(h * 60)
    if (h < 0) h += 360
  }

  const hsl = `hsl(${h}, ${Math.round(sat * 100)}%, ${Math.round(l * 100)}%)`
  return { hex, rgb, hsl }
}
