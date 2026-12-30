export interface ParsedColor {
  hex: string
  rgb: string
  hsl: string
}

export interface ParsedColorDetails extends ParsedColor {
  baseHex: string
  alpha: number
  cssRgba: string
}

export type WcagGrade = 'AAA' | 'AA' | 'AA Large' | 'Fail'

export interface ContrastReadout {
  ratio: number
  formatted: string
  grade: WcagGrade
  summary: string
}

export interface ColorSurfaceContrast {
  obsidian: ContrastReadout
  paper: ContrastReadout
}

// Carbon Graphite (#111214) and Archival Paper (#f7f7f5) base surfaces.
const CARBON_GRAPHITE_RGB: [number, number, number] = [17, 18, 20]
const ARCHIVAL_PAPER_RGB: [number, number, number] = [247, 247, 245]

function clampAlpha(value: number): number {
  if (!Number.isFinite(value)) return 1
  return Math.max(0, Math.min(1, Math.round(value * 100) / 100))
}

function parseRgbaTuple(input: string): [number, number, number, number] | null {
  const s = input.trim()
  let r: number | null = null
  let g: number | null = null
  let b: number | null = null
  let a = 1

  if (s.startsWith('#')) {
    const raw = s.slice(1)
    if (raw.length === 3 || raw.length === 4) {
      r = Number.parseInt(raw[0]! + raw[0]!, 16)
      g = Number.parseInt(raw[1]! + raw[1]!, 16)
      b = Number.parseInt(raw[2]! + raw[2]!, 16)
      if (raw.length === 4) {
        const alphaByte = Number.parseInt(raw[3]! + raw[3]!, 16)
        if (!Number.isNaN(alphaByte)) a = clampAlpha(alphaByte / 255)
      }
    }
    else if (raw.length === 6 || raw.length === 8) {
      r = Number.parseInt(raw.slice(0, 2), 16)
      g = Number.parseInt(raw.slice(2, 4), 16)
      b = Number.parseInt(raw.slice(4, 6), 16)
      if (raw.length === 8) {
        const alphaByte = Number.parseInt(raw.slice(6, 8), 16)
        if (!Number.isNaN(alphaByte)) a = clampAlpha(alphaByte / 255)
      }
    }
  }
  else {
    const rgbMatch = s.match(/^rgba?\(\s*(\d{1,3})[\s,]+(\d{1,3})[\s,]+(\d{1,3})(?:[\s,/]+(\d*\.?\d+%?))?\s*\)$/i)
    if (rgbMatch) {
      r = Math.min(255, Number(rgbMatch[1]))
      g = Math.min(255, Number(rgbMatch[2]))
      b = Math.min(255, Number(rgbMatch[3]))
      if (rgbMatch[4]) {
        const rawAlpha = rgbMatch[4].trim()
        a = rawAlpha.endsWith('%')
          ? clampAlpha(Number.parseFloat(rawAlpha) / 100)
          : clampAlpha(Number.parseFloat(rawAlpha))
      }
    }
  }

  if (r === null || g === null || b === null || Number.isNaN(r) || Number.isNaN(g) || Number.isNaN(b)) {
    return null
  }
  return [r, g, b, a]
}

function blendOverSurface(
  fg: [number, number, number],
  bg: [number, number, number],
  alpha: number,
): [number, number, number] {
  return [
    Math.round(fg[0] * alpha + bg[0] * (1 - alpha)),
    Math.round(fg[1] * alpha + bg[1] * (1 - alpha)),
    Math.round(fg[2] * alpha + bg[2] * (1 - alpha)),
  ]
}

function relativeLuminance([r, g, b]: [number, number, number]): number {
  const toLinear = (channel: number) => {
    const c = channel / 255
    return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4
  }
  return 0.2126 * toLinear(r) + 0.7152 * toLinear(g) + 0.0722 * toLinear(b)
}

function buildContrastReadout(
  fg: [number, number, number],
  bg: [number, number, number],
  alpha = 1,
): ContrastReadout {
  const effective = alpha < 1 ? blendOverSurface(fg, bg, alpha) : fg
  const l1 = relativeLuminance(effective)
  const l2 = relativeLuminance(bg)
  const ratio = (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05)
  const rounded = Math.round(ratio * 10) / 10
  const grade: WcagGrade = ratio >= 7 ? 'AAA' : ratio >= 4.5 ? 'AA' : ratio >= 3 ? 'AA Large' : 'Fail'
  const summary = grade === 'AAA'
    ? 'Great for any text'
    : grade === 'AA'
      ? 'Readable body text'
      : grade === 'AA Large'
        ? 'Headings & icons only'
        : 'Too low for text'
  return {
    ratio,
    formatted: `${rounded.toFixed(1)}:1`,
    grade,
    summary,
  }
}

export function getColorSurfaceContrast(input: string, alphaOverride?: number): ColorSurfaceContrast | null {
  const tuple = parseRgbaTuple(input)
  if (!tuple) return null
  const [r, g, b, parsedAlpha] = tuple
  const alpha = alphaOverride === undefined ? parsedAlpha : clampAlpha(alphaOverride)
  return {
    obsidian: buildContrastReadout([r, g, b], CARBON_GRAPHITE_RGB, alpha),
    paper: buildContrastReadout([r, g, b], ARCHIVAL_PAPER_RGB, alpha),
  }
}

export function parseColorDetails(input: string, alphaOverride?: number): ParsedColorDetails | null {
  const tuple = parseRgbaTuple(input)
  if (!tuple) return null
  const [r, g, b, parsedAlpha] = tuple
  const alpha = alphaOverride === undefined ? parsedAlpha : clampAlpha(alphaOverride)

  const baseHex = `#${[r, g, b].map(v => v.toString(16).padStart(2, '0')).join('')}`
  const alphaByte = Math.round(alpha * 255).toString(16).padStart(2, '0')
  const alphaText = Number(alpha.toFixed(2)).toString()
  const hex = alpha < 1 ? `${baseHex}${alphaByte}` : baseHex
  const rgb = alpha < 1 ? `rgba(${r}, ${g}, ${b}, ${alphaText})` : `rgb(${r}, ${g}, ${b})`
  const cssRgba = `rgba(${r}, ${g}, ${b}, ${alphaText})`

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

  const hsl = alpha < 1
    ? `hsla(${h}, ${Math.round(sat * 100)}%, ${Math.round(l * 100)}%, ${alphaText})`
    : `hsl(${h}, ${Math.round(sat * 100)}%, ${Math.round(l * 100)}%)`
  return { hex, baseHex, rgb, hsl, alpha, cssRgba }
}

export function parseColorFormats(input: string, alphaOverride?: number): ParsedColor | null {
  const details = parseColorDetails(input, alphaOverride)
  if (!details) return null
  return { hex: details.hex, rgb: details.rgb, hsl: details.hsl }
}
