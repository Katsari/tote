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

export interface BackdropSolidSwatch {
  label: string
  hex: string
}

export const BACKDROP_SOLID_SWATCHES: readonly BackdropSolidSwatch[] = [
  { label: 'Alabaster', hex: '#f2efe9' },
  { label: 'Frosted Sky', hex: '#e4ecf8' },
  { label: 'Soft Lilac', hex: '#dfd6f5' },
  { label: 'Slate', hex: '#475569' },
  { label: 'Deep Mauve', hex: '#3c2b63' },
  { label: 'Charcoal', hex: '#1e222a' },
] as const

export const BACKDROP_GRADIENTS: readonly BackdropGradientPreset[] = [
  {
    id: 'mauve',
    label: 'Mauve',
    stops: ['#2b1d4e', '#442878', '#2a1e47'],
    blooms: [
      { x: 0.08, y: 0.12, r: 0.58, color: '#d8b4fe', alpha: 0.72 },
      { x: 0.92, y: 0.14, r: 0.56, color: '#a855f7', alpha: 0.68 },
      { x: 0.86, y: 0.92, r: 0.58, color: '#f472b6', alpha: 0.52 },
      { x: 0.10, y: 0.90, r: 0.56, color: '#6366f1', alpha: 0.58 },
    ],
    css: 'radial-gradient(circle at 8% 12%, rgba(216,180,254,0.72) 0%, transparent 56%), radial-gradient(circle at 92% 14%, rgba(168,85,247,0.68) 0%, transparent 56%), radial-gradient(circle at 86% 92%, rgba(244,114,182,0.52) 0%, transparent 58%), radial-gradient(circle at 10% 90%, rgba(99,102,241,0.58) 0%, transparent 56%), linear-gradient(135deg, #2b1d4e 0%, #442878 52%, #2a1e47 100%)',
  },
  {
    id: 'graphite',
    label: 'Graphite',
    stops: ['#1f2530', '#343e4f', '#1d222c'],
    blooms: [
      { x: 0.08, y: 0.10, r: 0.56, color: '#cbd5e1', alpha: 0.46 },
      { x: 0.92, y: 0.18, r: 0.52, color: '#94a3b8', alpha: 0.34 },
      { x: 0.84, y: 0.92, r: 0.58, color: '#64748b', alpha: 0.42 },
      { x: 0.14, y: 0.88, r: 0.54, color: '#475569', alpha: 0.45 },
    ],
    css: 'radial-gradient(circle at 8% 10%, rgba(203,213,225,0.46) 0%, transparent 55%), radial-gradient(circle at 92% 18%, rgba(148,163,184,0.34) 0%, transparent 52%), radial-gradient(circle at 84% 92%, rgba(100,116,139,0.42) 0%, transparent 58%), radial-gradient(circle at 14% 88%, rgba(71,85,105,0.45) 0%, transparent 54%), linear-gradient(135deg, #1f2530 0%, #343e4f 52%, #1d222c 100%)',
  },
  {
    id: 'linen',
    label: 'Warm Linen',
    stops: ['#ebe3d6', '#f5efe6', '#e2d5c4'],
    blooms: [
      { x: 0.10, y: 0.10, r: 0.58, color: '#fffcf7', alpha: 0.90 },
      { x: 0.92, y: 0.16, r: 0.56, color: '#e8d0b4', alpha: 0.72 },
      { x: 0.84, y: 0.92, r: 0.58, color: '#d6baa8', alpha: 0.62 },
      { x: 0.14, y: 0.90, r: 0.54, color: '#d8c6ec', alpha: 0.38 },
    ],
    css: 'radial-gradient(circle at 10% 10%, rgba(255,252,247,0.92) 0%, transparent 56%), radial-gradient(circle at 92% 16%, rgba(232,208,180,0.72) 0%, transparent 56%), radial-gradient(circle at 84% 92%, rgba(214,186,168,0.62) 0%, transparent 58%), radial-gradient(circle at 14% 90%, rgba(216,198,236,0.38) 0%, transparent 54%), linear-gradient(135deg, #ebe3d6 0%, #f5efe6 52%, #e2d5c4 100%)',
    isLight: true,
  },
  {
    id: 'ocean',
    label: 'Ocean',
    stops: ['#0f2547', '#1d3f7a', '#1e1f54'],
    blooms: [
      { x: 0.08, y: 0.12, r: 0.58, color: '#38bdf8', alpha: 0.72 },
      { x: 0.92, y: 0.16, r: 0.58, color: '#6366f1', alpha: 0.74 },
      { x: 0.84, y: 0.92, r: 0.58, color: '#a855f7', alpha: 0.60 },
      { x: 0.12, y: 0.88, r: 0.54, color: '#0ea5e9', alpha: 0.58 },
    ],
    css: 'radial-gradient(circle at 8% 12%, rgba(56,189,248,0.72) 0%, transparent 56%), radial-gradient(circle at 92% 16%, rgba(99,102,241,0.74) 0%, transparent 58%), radial-gradient(circle at 84% 92%, rgba(168,85,247,0.60) 0%, transparent 58%), radial-gradient(circle at 12% 88%, rgba(14,165,233,0.58) 0%, transparent 54%), linear-gradient(135deg, #0f2547 0%, #1d3f7a 52%, #1e1f54 100%)',
  },
  {
    id: 'sunset',
    label: 'Sunset',
    stops: ['#6b2135', '#9a3428', '#5e1d3b'],
    blooms: [
      { x: 0.08, y: 0.14, r: 0.58, color: '#fb923c', alpha: 0.82 },
      { x: 0.92, y: 0.16, r: 0.58, color: '#f43f5e', alpha: 0.74 },
      { x: 0.82, y: 0.92, r: 0.56, color: '#fbbf24', alpha: 0.62 },
      { x: 0.14, y: 0.88, r: 0.56, color: '#be185d', alpha: 0.58 },
    ],
    css: 'radial-gradient(circle at 8% 14%, rgba(251,146,60,0.82) 0%, transparent 56%), radial-gradient(circle at 92% 16%, rgba(244,63,94,0.74) 0%, transparent 58%), radial-gradient(circle at 82% 92%, rgba(251,191,36,0.62) 0%, transparent 56%), radial-gradient(circle at 14% 88%, rgba(190,24,93,0.58) 0%, transparent 56%), linear-gradient(135deg, #6b2135 0%, #9a3428 52%, #5e1d3b 100%)',
  },
  {
    id: 'emerald',
    label: 'Emerald',
    stops: ['#113832', '#1c5a4d', '#123638'],
    blooms: [
      { x: 0.10, y: 0.12, r: 0.58, color: '#6ee7b7', alpha: 0.68 },
      { x: 0.92, y: 0.18, r: 0.56, color: '#2dd4bf', alpha: 0.58 },
      { x: 0.84, y: 0.92, r: 0.56, color: '#10b981', alpha: 0.58 },
      { x: 0.12, y: 0.88, r: 0.56, color: '#145344', alpha: 0.72 },
    ],
    css: 'radial-gradient(circle at 10% 12%, rgba(110,231,183,0.68) 0%, transparent 56%), radial-gradient(circle at 92% 18%, rgba(45,212,191,0.58) 0%, transparent 56%), radial-gradient(circle at 84% 92%, rgba(16,185,129,0.58) 0%, transparent 56%), radial-gradient(circle at 12% 88%, rgba(20,83,68,0.72) 0%, transparent 56%), linear-gradient(135deg, #113832 0%, #1c5a4d 52%, #123638 100%)',
  },
  {
    id: 'berry',
    label: 'Berry',
    stops: ['#43184a', '#6d235c', '#3a194d'],
    blooms: [
      { x: 0.08, y: 0.12, r: 0.58, color: '#f472b6', alpha: 0.76 },
      { x: 0.92, y: 0.18, r: 0.56, color: '#c084fc', alpha: 0.74 },
      { x: 0.84, y: 0.92, r: 0.56, color: '#fb92a0', alpha: 0.62 },
      { x: 0.14, y: 0.88, r: 0.56, color: '#7e22ce', alpha: 0.64 },
    ],
    css: 'radial-gradient(circle at 8% 12%, rgba(244,114,182,0.76) 0%, transparent 56%), radial-gradient(circle at 92% 18%, rgba(192,132,252,0.74) 0%, transparent 56%), radial-gradient(circle at 84% 92%, rgba(251,146,160,0.62) 0%, transparent 56%), radial-gradient(circle at 14% 88%, rgba(126,34,206,0.64) 0%, transparent 56%), linear-gradient(135deg, #43184a 0%, #6d235c 52%, #3a194d 100%)',
  },
  {
    id: 'frost',
    label: 'Frost',
    stops: ['#d7e4f7', '#e5eefb', '#d8d9f5'],
    blooms: [
      { x: 0.10, y: 0.12, r: 0.58, color: '#dbeafe', alpha: 0.88 },
      { x: 0.92, y: 0.16, r: 0.58, color: '#93c5fd', alpha: 0.72 },
      { x: 0.84, y: 0.92, r: 0.58, color: '#c4b5fd', alpha: 0.68 },
      { x: 0.14, y: 0.88, r: 0.54, color: '#a5f3fc', alpha: 0.58 },
    ],
    css: 'radial-gradient(circle at 10% 12%, rgba(219,234,254,0.88) 0%, transparent 56%), radial-gradient(circle at 92% 16%, rgba(147,197,253,0.72) 0%, transparent 58%), radial-gradient(circle at 84% 92%, rgba(196,181,253,0.68) 0%, transparent 58%), radial-gradient(circle at 14% 88%, rgba(165,243,252,0.58) 0%, transparent 54%), linear-gradient(135deg, #d7e4f7 0%, #e5eefb 52%, #d8d9f5 100%)',
    isLight: true,
  },
] as const

export const DEFAULT_BACKDROP: BackdropConfig = {
  kind: 'none',
  gradientId: 'mauve',
  solidColor: '#475569',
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
