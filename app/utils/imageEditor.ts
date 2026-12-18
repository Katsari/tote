export type AnnotationTool =
  | 'pen'
  | 'highlighter'
  | 'arrow'
  | 'line'
  | 'rect'
  | 'step'
  | 'text'
  | 'pixelate'
  | 'crop'

export type StrokePoint = [number, number, number]

export interface CropRect {
  x: number
  y: number
  w: number
  h: number
}

export type TextStyleId = 'clean' | 'badge' | 'code' | 'editorial'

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

export function getTextStyle(id?: TextStyleId): TextStyleDefinition {
  return EDITOR_TEXT_STYLES.find(s => s.id === id) ?? EDITOR_TEXT_STYLES[0]!
}

export type BackdropKind = 'none' | 'blur' | 'gradient' | 'solid'
export type BackdropShadow = 'none' | 'soft' | 'deep'

export interface BackdropGradientPreset {
  id: string
  label: string
  stops: [string, string, string]
  css: string
}

export interface BackdropConfig {
  kind: BackdropKind
  gradientId: string
  solidColor: string
  padding: 32 | 64 | 96
  radius: 0 | 12 | 20
  shadow: BackdropShadow
}

export const BACKDROP_GRADIENTS: readonly BackdropGradientPreset[] = [
  {
    id: 'pine',
    label: 'Botanical Pine',
    stops: ['#1a2f28', '#3a7a63', '#cfe2da'],
    css: 'linear-gradient(135deg, #1a2f28 0%, #3a7a63 55%, #cfe2da 100%)',
  },
  {
    id: 'slate',
    label: 'Nordic Slate',
    stops: ['#1e293b', '#475569', '#cbd5e1'],
    css: 'linear-gradient(135deg, #1e293b 0%, #475569 55%, #cbd5e1 100%)',
  },
  {
    id: 'parchment',
    label: 'Warm Parchment',
    stops: ['#e8e0d4', '#d2c2ad', '#b59f84'],
    css: 'linear-gradient(135deg, #e8e0d4 0%, #d2c2ad 55%, #b59f84 100%)',
  },
  {
    id: 'alpine',
    label: 'Alpine Dusk',
    stops: ['#172554', '#2563eb', '#93c5fd'],
    css: 'linear-gradient(135deg, #172554 0%, #2563eb 55%, #93c5fd 100%)',
  },
  {
    id: 'clay',
    label: 'Sunset Clay',
    stops: ['#431407', '#c2410c', '#fbbf24'],
    css: 'linear-gradient(135deg, #431407 0%, #c2410c 55%, #fbbf24 100%)',
  },
  {
    id: 'rose',
    label: 'Rose Quartz',
    stops: ['#3b0764', '#a855f7', '#fda4af'],
    css: 'linear-gradient(135deg, #3b0764 0%, #a855f7 55%, #fda4af 100%)',
  },
] as const

export const DEFAULT_BACKDROP: BackdropConfig = {
  kind: 'none',
  gradientId: 'pine',
  solidColor: '#293d37',
  padding: 64,
  radius: 12,
  shadow: 'soft',
}

export function getBackdropGradient(id: string): BackdropGradientPreset {
  return BACKDROP_GRADIENTS.find(g => g.id === id) ?? BACKDROP_GRADIENTS[0]!
}

export function computeBackdropCanvasSize(
  contentW: number,
  contentH: number,
  backdrop?: BackdropConfig | null,
): { width: number, height: number, pad: number } {
  if (!backdrop || backdrop.kind === 'none') {
    return { width: contentW, height: contentH, pad: 0 }
  }
  const pad = backdrop.padding
  return {
    width: contentW + pad * 2,
    height: contentH + pad * 2,
    pad,
  }
}

export type AnnotationItem =
  | {
    id: string
    kind: 'pen' | 'highlighter'
    color: string
    size: number
    points: StrokePoint[]
  }
  | {
    id: string
    kind: 'line' | 'arrow'
    color: string
    size: number
    x1: number
    y1: number
    x2: number
    y2: number
  }
  | {
    id: string
    kind: 'rect'
    color: string
    size: number
    x: number
    y: number
    w: number
    h: number
  }
  | {
    id: string
    kind: 'step'
    color: string
    size: number
    x: number
    y: number
    number: number
  }
  | {
    id: string
    kind: 'text'
    color: string
    size: number
    fontSize?: number
    textStyle?: TextStyleId
    x: number
    y: number
    text: string
  }
  | {
    id: string
    kind: 'pixelate'
    x: number
    y: number
    w: number
    h: number
    blockSize: number
  }

export const EDITOR_COLOR_PRESETS = [
  '#ef4444', // Signal Red
  '#f59e0b', // Amber
  '#295244', // Botanical Pine
  '#0ea5e9', // Sky Blue
  '#1b211f', // Deep Ink
  '#ffffff', // Crisp Paper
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
  return Math.max(MIN_TEXT_FONT_SIZE, Math.min(MAX_TEXT_FONT_SIZE, Math.round(size)))
}

export function resolveTextFontSize(item: Pick<Extract<AnnotationItem, { kind: 'text' }>, 'fontSize' | 'size'>): number {
  if (typeof item.fontSize === 'number' && Number.isFinite(item.fontSize)) {
    return clampTextFontSize(item.fontSize)
  }
  return clampTextFontSize(Math.max(16, item.size * 3.4))
}

export function normalizeRect(x1: number, y1: number, x2: number, y2: number): CropRect {
  return {
    x: Math.min(x1, x2),
    y: Math.min(y1, y2),
    w: Math.abs(x2 - x1),
    h: Math.abs(y2 - y1),
  }
}

/**
 * Snaps a line or arrow endpoint to the nearest 45-degree angle when Shift is held.
 */
export function constrainLineToAngle(
  x1: number,
  y1: number,
  x2: number,
  y2: number,
): { x2: number, y2: number } {
  const dx = x2 - x1
  const dy = y2 - y1
  const len = Math.hypot(dx, dy)
  if (len < 0.001) return { x2, y2 }
  const step = Math.PI / 4
  const snapped = Math.round(Math.atan2(dy, dx) / step) * step
  return {
    x2: x1 + Math.cos(snapped) * len,
    y2: y1 + Math.sin(snapped) * len,
  }
}

/**
 * Snaps a dragged rectangle to a perfect square anchored at (anchorX, anchorY) when Shift is held.
 */
export function constrainRectToSquare(
  anchorX: number,
  anchorY: number,
  x: number,
  y: number,
): CropRect {
  const dx = x - anchorX
  const dy = y - anchorY
  const side = Math.max(Math.abs(dx), Math.abs(dy))
  const endX = anchorX + (dx < 0 ? -side : side)
  const endY = anchorY + (dy < 0 ? -side : side)
  return normalizeRect(anchorX, anchorY, endX, endY)
}

export function clampCropRect(rect: CropRect, imgW: number, imgH: number): CropRect | null {
  const x = Math.max(0, Math.min(Math.round(rect.x), imgW - 1))
  const y = Math.max(0, Math.min(Math.round(rect.y), imgH - 1))
  const right = Math.max(x + 1, Math.min(Math.round(rect.x + rect.w), imgW))
  const bottom = Math.max(y + 1, Math.min(Math.round(rect.y + rect.h), imgH))
  const w = right - x
  const h = bottom - y
  if (w < 8 || h < 8) return null
  return { x, y, w, h }
}

export function nextStepNumber(annotations: readonly AnnotationItem[]): number {
  let max = 0
  for (const item of annotations) {
    if (item.kind === 'step' && item.number > max) {
      max = item.number
    }
  }
  return max + 1
}

/**
 * Converts a polygon outline from `perfect-freehand` into a smooth closed SVG path.
 */
export function strokePointsToSvgPath(outline: number[][]): string {
  if (outline.length === 0) return ''
  if (outline.length === 1) {
    const [x, y] = outline[0]!
    return `M ${x!.toFixed(1)} ${y!.toFixed(1)} Z`
  }

  const first = outline[0]!
  const second = outline[1]!
  const parts: string[] = [
    `M ${first[0]!.toFixed(1)} ${first[1]!.toFixed(1)}`,
    `Q ${first[0]!.toFixed(1)} ${first[1]!.toFixed(1)} ${((first[0]! + second[0]!) / 2).toFixed(1)} ${((first[1]! + second[1]!) / 2).toFixed(1)}`,
  ]

  for (let i = 1; i < outline.length; i++) {
    const curr = outline[i]!
    const next = outline[(i + 1) % outline.length]!
    const mx = (curr[0]! + next[0]!) / 2
    const my = (curr[1]! + next[1]!) / 2
    parts.push(`Q ${curr[0]!.toFixed(1)} ${curr[1]!.toFixed(1)} ${mx.toFixed(1)} ${my.toFixed(1)}`)
  }
  parts.push('Z')
  return parts.join(' ')
}

export function computeArrowHead(
  x1: number,
  y1: number,
  x2: number,
  y2: number,
  strokeSize: number,
): [number, number][] {
  const angle = Math.atan2(y2 - y1, x2 - x1)
  const headLen = Math.max(14, strokeSize * 3.2)
  const spread = Math.PI / 6.5
  return [
    [x2, y2],
    [x2 - headLen * Math.cos(angle - spread), y2 - headLen * Math.sin(angle - spread)],
    [x2 - headLen * Math.cos(angle + spread), y2 - headLen * Math.sin(angle + spread)],
  ]
}

export function textColorForBadge(hex: string): string {
  const clean = hex.replace('#', '')
  if (clean.length !== 6) return '#ffffff'
  const r = Number.parseInt(clean.slice(0, 2), 16)
  const g = Number.parseInt(clean.slice(2, 4), 16)
  const b = Number.parseInt(clean.slice(4, 6), 16)
  const lum = (0.299 * r + 0.587 * g + 0.114 * b) / 255
  return lum > 0.65 ? '#1b211f' : '#ffffff'
}

export async function renderAnnotatedPng(
  img: HTMLImageElement,
  annotations: readonly AnnotationItem[],
  crop: CropRect | null,
  getStrokeFn: (points: StrokePoint[], options?: Record<string, unknown>) => number[][],
  backdrop?: BackdropConfig | null,
): Promise<{ bytes: Uint8Array, width: number, height: number }> {
  const naturalW = img.naturalWidth
  const naturalH = img.naturalHeight
  const activeCrop = crop ? clampCropRect(crop, naturalW, naturalH) : null

  // First composite on full-resolution offscreen canvas so pixelate & vectors align 1:1.
  const fullCanvas = document.createElement('canvas')
  fullCanvas.width = naturalW
  fullCanvas.height = naturalH
  const ctx = fullCanvas.getContext('2d')
  if (!ctx) {
    throw new Error('Could not initialize 2D canvas context')
  }

  ctx.drawImage(img, 0, 0, naturalW, naturalH)

  // 1. Apply pixelate redactions first so vectors can still annotate on top if needed.
  for (const item of annotations) {
    if (item.kind !== 'pixelate') continue
    const clamped = clampCropRect(item, naturalW, naturalH)
    if (!clamped) continue
    const block = Math.max(6, Math.round(item.blockSize))
    const smallW = Math.max(1, Math.ceil(clamped.w / block))
    const smallH = Math.max(1, Math.ceil(clamped.h / block))

    const tmp = document.createElement('canvas')
    tmp.width = smallW
    tmp.height = smallH
    const tctx = tmp.getContext('2d')
    if (!tctx) continue
    tctx.imageSmoothingEnabled = false
    tctx.drawImage(fullCanvas, clamped.x, clamped.y, clamped.w, clamped.h, 0, 0, smallW, smallH)

    ctx.save()
    ctx.imageSmoothingEnabled = false
    ctx.drawImage(tmp, 0, 0, smallW, smallH, clamped.x, clamped.y, clamped.w, clamped.h)
    ctx.restore()
  }

  // 2. Render vector annotations.
  for (const item of annotations) {
    if (item.kind === 'pixelate') continue
    ctx.save()
    if (item.kind === 'pen' || item.kind === 'highlighter') {
      const isHighlight = item.kind === 'highlighter'
      const outline = getStrokeFn(item.points, {
        size: isHighlight ? item.size * 3.4 : item.size * 1.4,
        thinning: isHighlight ? 0.05 : 0.45,
        smoothing: 0.55,
        streamline: 0.5,
      })
      const d = strokePointsToSvgPath(outline)
      if (d) {
        ctx.globalAlpha = isHighlight ? 0.38 : 1
        ctx.fillStyle = item.color
        ctx.fill(new Path2D(d))
      }
    }
    else if (item.kind === 'rect') {
      ctx.strokeStyle = item.color
      ctx.lineWidth = item.size
      ctx.lineJoin = 'round'
      ctx.strokeRect(item.x, item.y, item.w, item.h)
    }
    else if (item.kind === 'line') {
      ctx.strokeStyle = item.color
      ctx.lineWidth = item.size
      ctx.lineCap = 'round'
      ctx.beginPath()
      ctx.moveTo(item.x1, item.y1)
      ctx.lineTo(item.x2, item.y2)
      ctx.stroke()
    }
    else if (item.kind === 'arrow') {
      const head = computeArrowHead(item.x1, item.y1, item.x2, item.y2, item.size)
      const angle = Math.atan2(item.y2 - item.y1, item.x2 - item.x1)
      const shorten = Math.max(8, item.size * 1.8)
      ctx.strokeStyle = item.color
      ctx.fillStyle = item.color
      ctx.lineWidth = item.size
      ctx.lineCap = 'round'
      ctx.beginPath()
      ctx.moveTo(item.x1, item.y1)
      ctx.lineTo(item.x2 - shorten * Math.cos(angle), item.y2 - shorten * Math.sin(angle))
      ctx.stroke()

      ctx.beginPath()
      ctx.moveTo(head[0]![0], head[0]![1])
      ctx.lineTo(head[1]![0], head[1]![1])
      ctx.lineTo(head[2]![0], head[2]![1])
      ctx.closePath()
      ctx.fill()
    }
    else if (item.kind === 'step') {
      const radius = Math.max(14, item.size * 2.8)
      ctx.beginPath()
      ctx.arc(item.x, item.y, radius, 0, Math.PI * 2)
      ctx.fillStyle = item.color
      ctx.fill()
      ctx.lineWidth = Math.max(2, radius * 0.14)
      ctx.strokeStyle = textColorForBadge(item.color) === '#ffffff' ? 'rgba(255,255,255,0.9)' : 'rgba(27,33,31,0.35)'
      ctx.stroke()

      const label = String(item.number)
      const fontScale = item.number >= 10 ? 0.96 : 1.08
      ctx.fillStyle = textColorForBadge(item.color)
      ctx.font = `700 ${Math.round(radius * fontScale)}px Inter, ui-sans-serif, system-ui, sans-serif`
      ctx.textAlign = 'center'
      ctx.textBaseline = 'alphabetic'
      const metrics = ctx.measureText(label)
      const ascent = metrics.actualBoundingBoxAscent || radius * 0.72
      const descent = metrics.actualBoundingBoxDescent || 0
      const opticalY = item.y + (ascent - descent) / 2
      ctx.fillText(label, item.x, opticalY)
    }
    else if (item.kind === 'text' && item.text.trim()) {
      const fontSize = resolveTextFontSize(item)
      const style = getTextStyle(item.textStyle)
      ctx.font = `${style.fontWeight} ${fontSize}px ${style.fontFamily}`
      ctx.textBaseline = 'top'
      if (style.hasBacking) {
        const metrics = ctx.measureText(item.text)
        const padX = Math.round(fontSize * 0.35)
        const padY = Math.round(fontSize * 0.2)
        const boxW = metrics.width + padX * 2
        const boxH = fontSize * 1.25 + padY * 2

        const isLightText = textColorForBadge(item.color) === '#1b211f'
        ctx.fillStyle = isLightText ? 'rgba(18, 21, 20, 0.84)' : 'rgba(255, 255, 255, 0.9)'
        ctx.beginPath()
        ctx.roundRect(item.x - padX, item.y - padY, boxW, boxH, 5)
        ctx.fill()
      }

      ctx.fillStyle = item.color
      ctx.fillText(item.text, item.x, item.y)
    }
    ctx.restore()
  }

  // 3. Apply crop if active.
  let outCanvas = fullCanvas
  if (activeCrop) {
    outCanvas = document.createElement('canvas')
    outCanvas.width = activeCrop.w
    outCanvas.height = activeCrop.h
    const octx = outCanvas.getContext('2d')
    if (!octx) {
      throw new Error('Could not initialize crop canvas')
    }
    octx.drawImage(
      fullCanvas,
      activeCrop.x,
      activeCrop.y,
      activeCrop.w,
      activeCrop.h,
      0,
      0,
      activeCrop.w,
      activeCrop.h,
    )
  }

  // 4. Composite optional backdrop (ambient blur, gradient, or solid color + rounded frame & shadow).
  let finalCanvas = outCanvas
  if (backdrop && backdrop.kind !== 'none') {
    const { width: bgW, height: bgH, pad } = computeBackdropCanvasSize(
      outCanvas.width,
      outCanvas.height,
      backdrop,
    )
    const bgCanvas = document.createElement('canvas')
    bgCanvas.width = bgW
    bgCanvas.height = bgH
    const bctx = bgCanvas.getContext('2d')
    if (!bctx) {
      throw new Error('Could not initialize backdrop canvas')
    }

    if (backdrop.kind === 'solid') {
      bctx.fillStyle = backdrop.solidColor
      bctx.fillRect(0, 0, bgW, bgH)
    }
    else if (backdrop.kind === 'gradient') {
      const preset = getBackdropGradient(backdrop.gradientId)
      const grad = bctx.createLinearGradient(0, 0, bgW, bgH)
      grad.addColorStop(0, preset.stops[0])
      grad.addColorStop(0.55, preset.stops[1])
      grad.addColorStop(1, preset.stops[2])
      bctx.fillStyle = grad
      bctx.fillRect(0, 0, bgW, bgH)
    }
    else if (backdrop.kind === 'blur') {
      // Draw the screenshot scaled slightly beyond canvas edges with heavy blur so edges stay rich.
      const bleed = Math.max(48, Math.round(pad * 1.1))
      bctx.save()
      bctx.filter = 'blur(36px) saturate(1.25) brightness(0.92)'
      bctx.drawImage(outCanvas, -bleed, -bleed, bgW + bleed * 2, bgH + bleed * 2)
      bctx.restore()
    }

    const r = backdrop.radius
    if (backdrop.shadow !== 'none') {
      bctx.save()
      bctx.shadowColor = backdrop.shadow === 'deep' ? 'rgba(0, 0, 0, 0.48)' : 'rgba(0, 0, 0, 0.28)'
      bctx.shadowBlur = backdrop.shadow === 'deep' ? 42 : 24
      bctx.shadowOffsetX = 0
      bctx.shadowOffsetY = backdrop.shadow === 'deep' ? 18 : 10
      bctx.fillStyle = '#000000'
      bctx.beginPath()
      bctx.roundRect(pad, pad, outCanvas.width, outCanvas.height, r)
      bctx.fill()
      bctx.restore()
    }

    bctx.save()
    bctx.beginPath()
    bctx.roundRect(pad, pad, outCanvas.width, outCanvas.height, r)
    bctx.clip()
    bctx.drawImage(outCanvas, pad, pad)
    bctx.restore()

    finalCanvas = bgCanvas
  }

  const blob = await new Promise<Blob>((resolve, reject) => {
    finalCanvas.toBlob((b) => {
      if (b) resolve(b)
      else reject(new Error('Could not encode annotated PNG'))
    }, 'image/png')
  })
  const buf = await blob.arrayBuffer()
  return {
    bytes: new Uint8Array(buf),
    width: finalCanvas.width,
    height: finalCanvas.height,
  }
}
