export type AnnotationTool =
  | 'select'
  | 'rect'
  | 'ellipse'
  | 'arrow'
  | 'line'
  | 'pen'
  | 'highlighter'
  | 'step'
  | 'text'
  | 'redact'
  | 'spotlight'
  | 'magnifier'
  | 'crop'

export type StrokePoint = [number, number, number]

export interface CropRect {
  x: number
  y: number
  w: number
  h: number
}

export type CropAspectId = 'free' | '16:9' | '4:3' | '1:1'

export interface CropAspectPreset {
  id: CropAspectId
  label: string
  ratio: number | null
}

export const CROP_ASPECT_PRESETS: readonly CropAspectPreset[] = [
  { id: 'free', label: 'Free', ratio: null },
  { id: '16:9', label: '16:9', ratio: 16 / 9 },
  { id: '4:3', label: '4:3', ratio: 4 / 3 },
  { id: '1:1', label: '1:1', ratio: 1 },
] as const

export type RedactMode = 'blur' | 'pixelate' | 'solid'
export type StepStyleId = 'tinted' | 'solid' | 'ring'
export type TextStyleId = 'clean' | 'badge' | 'code' | 'editorial'
export type SpotlightShape = 'rect' | 'ellipse'
export type MagnifierZoom = 2 | 2.5 | 3
export type ExportImageFormat = 'png' | 'webp' | 'jpg'

export interface TextStyleDefinition {
  id: TextStyleId
  label: string
  fontFamily: string
  fontWeight: number
  hasBacking: boolean
}

export const EDITOR_TEXT_STYLES: readonly TextStyleDefinition[] = [
  {
    id: 'clean',
    label: 'Clean',
    fontFamily: 'Inter, ui-sans-serif, system-ui, sans-serif',
    fontWeight: 600,
    hasBacking: false,
  },
  {
    id: 'badge',
    label: 'Badge',
    fontFamily: 'Inter, ui-sans-serif, system-ui, sans-serif',
    fontWeight: 600,
    hasBacking: true,
  },
  {
    id: 'code',
    label: 'Mono',
    fontFamily: '"JetBrains Mono", ui-monospace, SFMono-Regular, Menlo, monospace',
    fontWeight: 500,
    hasBacking: true,
  },
  {
    id: 'editorial',
    label: 'Serif',
    fontFamily: 'Georgia, "Charter", ui-serif, serif',
    fontWeight: 600,
    hasBacking: false,
  },
] as const

export const EDITOR_STEP_STYLES: readonly { id: StepStyleId, label: string }[] = [
  { id: 'tinted', label: 'Tinted' },
  { id: 'solid', label: 'Solid' },
  { id: 'ring', label: 'Halo' },
] as const

export const EDITOR_REDACT_MODES: readonly { id: RedactMode, label: string }[] = [
  { id: 'blur', label: 'Blur' },
  { id: 'pixelate', label: 'Pixelate' },
  { id: 'solid', label: 'Solid' },
] as const

export const EDITOR_REDACT_STRENGTHS: readonly { id: string, label: string, value: number }[] = [
  { id: 'sm', label: 'S', value: 8 },
  { id: 'md', label: 'M', value: 14 },
  { id: 'lg', label: 'L', value: 22 },
] as const

export function getTextStyle(id?: TextStyleId): TextStyleDefinition {
  return EDITOR_TEXT_STYLES.find(s => s.id === id) ?? EDITOR_TEXT_STYLES[0]!
}

export type BackdropKind = 'none' | 'blur' | 'gradient' | 'solid' | 'auto'
export type BackdropShadow = 'none' | 'soft' | 'deep'
export type BackdropFrameRatio = 'auto' | '16:9' | '4:3'

export interface MeshBloom {
  /** Normalized 0..1 center X */
  x: number
  /** Normalized 0..1 center Y */
  y: number
  /** Normalized radius relative to max(width, height) */
  r: number
  color: string
  alpha: number
}

export interface BackdropGradientPreset {
  id: string
  label: string
  /** Directional base gradient stops */
  stops: [string, string, string]
  /** Soft overlapping atmospheric radial blooms */
  blooms: readonly MeshBloom[]
  /** CSS preview matching the multi-layer Canvas mesh */
  css: string
  /** True when the backdrop is predominantly light (tunes inner border highlight) */
  isLight?: boolean
}

export const MIN_BACKDROP_PADDING = 16
export const MAX_BACKDROP_PADDING = 180

export function clampBackdropPadding(value: number): number {
  if (!Number.isFinite(value)) return 64
  return Math.max(MIN_BACKDROP_PADDING, Math.min(MAX_BACKDROP_PADDING, Math.round(value)))
}

export interface BackdropConfig {
  kind: BackdropKind
  gradientId: string
  solidColor: string
  padding: number
  radius: 0 | 12 | 20
  shadow: BackdropShadow
  frameRatio?: BackdropFrameRatio
  innerBorder?: boolean
  grain?: boolean
}

export const BACKDROP_GRADIENTS: readonly BackdropGradientPreset[] = [
  {
    id: 'mauve',
    label: 'Mauve Mist',
    stops: ['#110e19', '#251a3b', '#171326'],
    blooms: [
      { x: 0.16, y: 0.18, r: 0.68, color: '#a985e6', alpha: 0.58 },
      { x: 0.86, y: 0.24, r: 0.58, color: '#cbb0f7', alpha: 0.36 },
      { x: 0.72, y: 0.88, r: 0.66, color: '#6d47b8', alpha: 0.54 },
      { x: 0.22, y: 0.86, r: 0.52, color: '#3b2469', alpha: 0.45 },
    ],
    css: 'radial-gradient(circle at 16% 18%, rgba(169,133,230,0.62) 0%, transparent 62%), radial-gradient(circle at 86% 24%, rgba(203,176,247,0.38) 0%, transparent 56%), radial-gradient(circle at 72% 88%, rgba(109,71,184,0.58) 0%, transparent 62%), linear-gradient(135deg, #110e19 0%, #251a3b 52%, #171326 100%)',
  },
  {
    id: 'obsidian',
    label: 'Obsidian Studio',
    stops: ['#0d0f13', '#181c24', '#101217'],
    blooms: [
      { x: 0.18, y: 0.14, r: 0.72, color: '#64748b', alpha: 0.34 },
      { x: 0.84, y: 0.82, r: 0.64, color: '#475569', alpha: 0.28 },
      { x: 0.54, y: 0.46, r: 0.58, color: '#94a3b8', alpha: 0.12 },
    ],
    css: 'radial-gradient(circle at 18% 14%, rgba(100,116,139,0.38) 0%, transparent 65%), radial-gradient(circle at 84% 82%, rgba(71,85,105,0.32) 0%, transparent 60%), linear-gradient(135deg, #0d0f13 0%, #181c24 55%, #101217 100%)',
  },
  {
    id: 'linen',
    label: 'Archival Linen',
    stops: ['#ede9e1', '#f6f4ef', '#e5dfd4'],
    blooms: [
      { x: 0.14, y: 0.16, r: 0.72, color: '#ffffff', alpha: 0.82 },
      { x: 0.85, y: 0.22, r: 0.62, color: '#dfd2be', alpha: 0.55 },
      { x: 0.74, y: 0.86, r: 0.64, color: '#cbb9e6', alpha: 0.26 },
      { x: 0.20, y: 0.88, r: 0.55, color: '#e6d7c3', alpha: 0.45 },
    ],
    css: 'radial-gradient(circle at 14% 16%, rgba(255,255,255,0.84) 0%, transparent 64%), radial-gradient(circle at 85% 22%, rgba(223,210,190,0.58) 0%, transparent 58%), radial-gradient(circle at 74% 86%, rgba(203,185,230,0.30) 0%, transparent 58%), linear-gradient(135deg, #ede9e1 0%, #f6f4ef 55%, #e5dfd4 100%)',
    isLight: true,
  },
  {
    id: 'aurora',
    label: 'Twilight Aurora',
    stops: ['#080d1a', '#101d3b', '#0b1428'],
    blooms: [
      { x: 0.15, y: 0.20, r: 0.68, color: '#3b82f6', alpha: 0.54 },
      { x: 0.84, y: 0.18, r: 0.62, color: '#38bdf8', alpha: 0.42 },
      { x: 0.76, y: 0.86, r: 0.66, color: '#8b5cf6', alpha: 0.46 },
      { x: 0.24, y: 0.84, r: 0.54, color: '#0ea5e9', alpha: 0.30 },
    ],
    css: 'radial-gradient(circle at 15% 20%, rgba(59,130,246,0.58) 0%, transparent 62%), radial-gradient(circle at 84% 18%, rgba(56,189,248,0.45) 0%, transparent 58%), radial-gradient(circle at 76% 86%, rgba(139,92,246,0.48) 0%, transparent 62%), linear-gradient(135deg, #080d1a 0%, #101d3b 55%, #0b1428 100%)',
  },
  {
    id: 'amber',
    label: 'Amber Horizon',
    stops: ['#1a0e0a', '#31170e', '#1e1112'],
    blooms: [
      { x: 0.18, y: 0.22, r: 0.66, color: '#ea580c', alpha: 0.54 },
      { x: 0.82, y: 0.24, r: 0.62, color: '#f59e0b', alpha: 0.46 },
      { x: 0.72, y: 0.84, r: 0.64, color: '#e11d48', alpha: 0.34 },
      { x: 0.26, y: 0.82, r: 0.52, color: '#b45309', alpha: 0.38 },
    ],
    css: 'radial-gradient(circle at 18% 22%, rgba(234,88,12,0.58) 0%, transparent 62%), radial-gradient(circle at 82% 24%, rgba(245,158,11,0.48) 0%, transparent 58%), radial-gradient(circle at 72% 84%, rgba(225,29,72,0.36) 0%, transparent 60%), linear-gradient(135deg, #1a0e0a 0%, #31170e 55%, #1e1112 100%)',
  },
  {
    id: 'sage',
    label: 'Botanical Sage',
    stops: ['#0c1714', '#162c26', '#0e1d1a'],
    blooms: [
      { x: 0.16, y: 0.22, r: 0.68, color: '#10b981', alpha: 0.42 },
      { x: 0.84, y: 0.20, r: 0.60, color: '#5eead4', alpha: 0.32 },
      { x: 0.72, y: 0.86, r: 0.66, color: '#0d9488', alpha: 0.44 },
      { x: 0.22, y: 0.84, r: 0.54, color: '#1e3a34', alpha: 0.45 },
    ],
    css: 'radial-gradient(circle at 16% 22%, rgba(16,185,129,0.44) 0%, transparent 62%), radial-gradient(circle at 84% 20%, rgba(94,234,212,0.34) 0%, transparent 56%), radial-gradient(circle at 72% 86%, rgba(13,148,136,0.48) 0%, transparent 62%), linear-gradient(135deg, #0c1714 0%, #162c26 55%, #0e1d1a 100%)',
  },
  {
    id: 'rose',
    label: 'Rose Velvet',
    stops: ['#190c1b', '#2e1433', '#1c0e1c'],
    blooms: [
      { x: 0.18, y: 0.20, r: 0.68, color: '#c084fc', alpha: 0.50 },
      { x: 0.84, y: 0.26, r: 0.62, color: '#fb7185', alpha: 0.46 },
      { x: 0.68, y: 0.86, r: 0.64, color: '#f472b6', alpha: 0.38 },
      { x: 0.20, y: 0.84, r: 0.54, color: '#7e22ce', alpha: 0.40 },
    ],
    css: 'radial-gradient(circle at 18% 20%, rgba(192,132,252,0.52) 0%, transparent 62%), radial-gradient(circle at 84% 26%, rgba(251,113,133,0.48) 0%, transparent 58%), radial-gradient(circle at 68% 86%, rgba(244,114,182,0.40) 0%, transparent 60%), linear-gradient(135deg, #190c1b 0%, #2e1433 55%, #1c0e1c 100%)',
  },
  {
    id: 'ice',
    label: 'Nordic Ice',
    stops: ['#e4ecf7', '#eef3fb', '#dde6f5'],
    blooms: [
      { x: 0.16, y: 0.18, r: 0.72, color: '#ffffff', alpha: 0.85 },
      { x: 0.84, y: 0.22, r: 0.64, color: '#93c5fd', alpha: 0.48 },
      { x: 0.74, y: 0.86, r: 0.64, color: '#c4b5fd', alpha: 0.44 },
      { x: 0.22, y: 0.84, r: 0.56, color: '#bae6fd', alpha: 0.42 },
    ],
    css: 'radial-gradient(circle at 16% 18%, rgba(255,255,255,0.88) 0%, transparent 64%), radial-gradient(circle at 84% 22%, rgba(147,197,253,0.52) 0%, transparent 58%), radial-gradient(circle at 74% 86%, rgba(196,181,253,0.46) 0%, transparent 58%), linear-gradient(135deg, #e4ecf7 0%, #eef3fb 55%, #dde6f5 100%)',
    isLight: true,
  },
] as const

export const DEFAULT_BACKDROP: BackdropConfig = {
  kind: 'none',
  gradientId: 'mauve',
  solidColor: '#282d33',
  padding: 64,
  radius: 12,
  shadow: 'soft',
  frameRatio: 'auto',
  innerBorder: true,
  grain: true,
}

export function getBackdropGradient(id: string): BackdropGradientPreset {
  return BACKDROP_GRADIENTS.find(g => g.id === id) ?? BACKDROP_GRADIENTS[0]!
}

export const MIN_ANNOTATION_OPACITY = 0.1

export function clampOpacity(value: number): number {
  if (!Number.isFinite(value)) return 1
  return Math.max(MIN_ANNOTATION_OPACITY, Math.min(1, Math.round(value * 100) / 100))
}

export type AnnotationItem =
  | {
    id: string
    kind: 'pen' | 'highlighter'
    color: string
    size: number
    opacity?: number
    points: StrokePoint[]
  }
  | {
    id: string
    kind: 'line' | 'arrow'
    color: string
    size: number
    opacity?: number
    x1: number
    y1: number
    x2: number
    y2: number
    cx?: number
    cy?: number
    dashed?: boolean
  }
  | {
    id: string
    kind: 'rect' | 'ellipse'
    color: string
    size: number
    opacity?: number
    x: number
    y: number
    w: number
    h: number
    fillTint?: boolean
    dashed?: boolean
    cornerRadius?: number
  }
  | {
    id: string
    kind: 'step'
    color: string
    size: number
    opacity?: number
    x: number
    y: number
    number: number
    stepStyle?: StepStyleId
  }
  | {
    id: string
    kind: 'text'
    color: string
    size: number
    opacity?: number
    fontSize?: number
    textStyle?: TextStyleId
    x: number
    y: number
    text: string
  }
  | {
    id: string
    kind: 'redact'
    x: number
    y: number
    w: number
    h: number
    mode: RedactMode
    strength: number
    color?: string
  }
  | {
    id: string
    kind: 'spotlight'
    x: number
    y: number
    w: number
    h: number
    shape: SpotlightShape
    dimOpacity?: number
  }
  | {
    id: string
    kind: 'magnifier'
    srcX: number
    srcY: number
    x: number
    y: number
    radius: number
    zoom: MagnifierZoom
    borderColor?: string
  }

export interface EditorDocumentState {
  version: 2
  annotations: AnnotationItem[]
  crop: CropRect | null
  backdrop: BackdropConfig
}

export const EDITOR_COLOR_PRESETS = [
  '#a985e6', // Catppuccin Mauve
  '#ef4444', // Signal Red
  '#f59e0b', // Amber
  '#10b981', // Emerald
  '#0ea5e9', // Sky Blue
  '#18191b', // Carbon Ink
  '#ffffff', // Archival White
] as const

export const EDITOR_STROKE_SIZES = [
  { id: 'sm', label: 'S', value: 3 },
  { id: 'md', label: 'M', value: 6 },
  { id: 'lg', label: 'L', value: 11 },
] as const

export const DEFAULT_TEXT_FONT_SIZE = 24
export const MIN_TEXT_FONT_SIZE = 12
export const MAX_TEXT_FONT_SIZE = 96

export function clampTextFontSize(size: number): number {
  if (!Number.isFinite(size)) return DEFAULT_TEXT_FONT_SIZE
  return Math.max(MIN_TEXT_FONT_SIZE, Math.min(MAX_TEXT_FONT_SIZE, Math.round(size)))
}

export function resolveTextFontSize(item: Pick<Extract<AnnotationItem, { kind: 'text' }>, 'fontSize' | 'size'>): number {
  if (typeof item.fontSize === 'number' && Number.isFinite(item.fontSize)) {
    return clampTextFontSize(item.fontSize)
  }
  const base = Number.isFinite(item.size) ? item.size : 6
  return clampTextFontSize(Math.max(16, base * 3.4))
}

export type FreehandStrokeFn = (points: StrokePoint[], options?: Record<string, unknown>) => number[][]

export function createEmptyDocument(): EditorDocumentState {
  return {
    version: 2,
    annotations: [],
    crop: null,
    backdrop: { ...DEFAULT_BACKDROP },
  }
}
