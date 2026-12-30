import {
  type AnnotationItem,
  type BackdropConfig,
  type CropRect,
  getTextStyle,
  resolveTextFontSize,
} from './types'

export function normalizeRect(x1: number, y1: number, x2: number, y2: number): CropRect {
  return {
    x: Math.min(x1, x2),
    y: Math.min(y1, y2),
    w: Math.abs(x2 - x1),
    h: Math.abs(y2 - y1),
  }
}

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

export function constrainRectToAspect(
  anchorX: number,
  anchorY: number,
  x: number,
  y: number,
  aspectRatio: number,
  maxBounds?: { w: number, h: number },
): CropRect {
  if (!Number.isFinite(aspectRatio) || aspectRatio <= 0) {
    return normalizeRect(anchorX, anchorY, x, y)
  }
  const dx = x - anchorX
  const dy = y - anchorY
  const absW = Math.abs(dx)
  const absH = Math.abs(dy)

  let w: number
  let h: number
  if (absW === 0 && absH === 0) {
    return { x: anchorX, y: anchorY, w: 0, h: 0 }
  }
  else if (absW === 0) {
    h = absH
    w = absH * aspectRatio
  }
  else if (absH === 0) {
    w = absW
    h = absW / aspectRatio
  }
  else {
    w = absW
    h = absW / aspectRatio
    if (h > absH) {
      h = absH
      w = absH * aspectRatio
    }
  }

  const signX = dx < 0 ? -1 : 1
  const signY = dy < 0 ? -1 : 1

  if (maxBounds) {
    const availW = signX < 0 ? anchorX : Math.max(0, maxBounds.w - anchorX)
    const availH = signY < 0 ? anchorY : Math.max(0, maxBounds.h - anchorY)
    if (w > availW && availW >= 0) {
      w = availW
      h = w / aspectRatio
    }
    if (h > availH && availH >= 0) {
      h = availH
      w = h * aspectRatio
    }
  }

  return normalizeRect(anchorX, anchorY, anchorX + signX * w, anchorY + signY * h)
}

export function clampCropRect(rect: CropRect, imgW: number, imgH: number): CropRect | null {
  if (![rect.x, rect.y, rect.w, rect.h, imgW, imgH].every(Number.isFinite)) return null
  if (imgW < 8 || imgH < 8) return null
  const x = Math.max(0, Math.min(Math.round(rect.x), imgW - 1))
  const y = Math.max(0, Math.min(Math.round(rect.y), imgH - 1))
  const right = Math.max(x + 1, Math.min(Math.round(rect.x + rect.w), imgW))
  const bottom = Math.max(y + 1, Math.min(Math.round(rect.y + rect.h), imgH))
  const w = right - x
  const h = bottom - y
  if (w < 8 || h < 8) return null
  return { x, y, w, h }
}

export function computeBackdropCanvasSize(
  contentW: number,
  contentH: number,
  backdrop?: BackdropConfig | null,
): { width: number, height: number, padX: number, padY: number, pad: number } {
  if (!backdrop || backdrop.kind === 'none') {
    return { width: contentW, height: contentH, padX: 0, padY: 0, pad: 0 }
  }
  const pad = backdrop.padding
  let width = contentW + pad * 2
  let height = contentH + pad * 2
  const targetRatio = backdrop.frameRatio === '16:9'
    ? 16 / 9
    : backdrop.frameRatio === '4:3'
      ? 4 / 3
      : null
  if (targetRatio) {
    if (width / height < targetRatio) {
      width = Math.ceil(height * targetRatio)
    }
    else {
      height = Math.ceil(width / targetRatio)
    }
  }
  const padX = Math.round((width - contentW) / 2)
  const padY = Math.round((height - contentH) / 2)
  return { width, height, padX, padY, pad }
}

export function stepRadius(size: number): number {
  const safe = Number.isFinite(size) ? size : 6
  return Math.max(14, safe * 2.8)
}

export function nextStepNumber(annotations: readonly AnnotationItem[], minStart = 1): number {
  let max = minStart - 1
  for (const item of annotations) {
    if (item.kind === 'step' && item.number > max) {
      max = item.number
    }
  }
  return Math.max(1, max + 1)
}

export function renumberStepsAfterDelete(
  annotations: readonly AnnotationItem[],
  deletedNumbers: readonly number[],
): AnnotationItem[] {
  if (deletedNumbers.length === 0) return [...annotations]
  const sortedDeleted = [...deletedNumbers].sort((a, b) => a - b)
  return annotations.map((item) => {
    if (item.kind !== 'step') return item
    let shift = 0
    for (const del of sortedDeleted) {
      if (item.number > del) shift += 1
    }
    if (shift === 0) return item
    return { ...item, number: Math.max(1, item.number - shift) }
  })
}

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

export function isArrowCurved(item: Extract<AnnotationItem, { kind: 'line' | 'arrow' }>): boolean {
  return typeof item.cx === 'number' && Number.isFinite(item.cx)
    && typeof item.cy === 'number' && Number.isFinite(item.cy)
}

export function getCurveMidpoint(item: Extract<AnnotationItem, { kind: 'line' | 'arrow' }>): { x: number, y: number } {
  if (isArrowCurved(item)) {
    return {
      x: 0.25 * item.x1 + 0.5 * item.cx! + 0.25 * item.x2,
      y: 0.25 * item.y1 + 0.5 * item.cy! + 0.25 * item.y2,
    }
  }
  return {
    x: (item.x1 + item.x2) / 2,
    y: (item.y1 + item.y2) / 2,
  }
}

export function controlPointFromMidpoint(
  x1: number,
  y1: number,
  x2: number,
  y2: number,
  midX: number,
  midY: number,
): { cx: number, cy: number } {
  return {
    cx: 2 * midX - 0.5 * (x1 + x2),
    cy: 2 * midY - 0.5 * (y1 + y2),
  }
}

export function computeArrowHead(
  x1: number,
  y1: number,
  x2: number,
  y2: number,
  strokeSize: number,
): [number, number][] {
  const angle = Math.atan2(y2 - y1, x2 - x1)
  const headLen = Math.max(15, strokeSize * 3.1)
  const spread = Math.PI / 6.5
  return [
    [x2, y2],
    [x2 - headLen * Math.cos(angle - spread), y2 - headLen * Math.sin(angle - spread)],
    [x2 - headLen * Math.cos(angle + spread), y2 - headLen * Math.sin(angle + spread)],
  ]
}

export function parseHexRgb(hex: string): { r: number, g: number, b: number } | null {
  if (typeof hex !== 'string') return null
  const clean = hex.replace('#', '').trim()
  if (clean.length === 3) {
    const r = Number.parseInt(clean[0]! + clean[0]!, 16)
    const g = Number.parseInt(clean[1]! + clean[1]!, 16)
    const b = Number.parseInt(clean[2]! + clean[2]!, 16)
    return Number.isNaN(r) || Number.isNaN(g) || Number.isNaN(b) ? null : { r, g, b }
  }
  if (clean.length !== 6) return null
  const r = Number.parseInt(clean.slice(0, 2), 16)
  const g = Number.parseInt(clean.slice(2, 4), 16)
  const b = Number.parseInt(clean.slice(4, 6), 16)
  return Number.isNaN(r) || Number.isNaN(g) || Number.isNaN(b) ? null : { r, g, b }
}

export function hexToRgba(hex: string, alpha: number): string {
  const rgb = parseHexRgb(hex)
  if (!rgb) return `rgba(169, 133, 230, ${alpha})`
  return `rgba(${rgb.r}, ${rgb.g}, ${rgb.b}, ${alpha})`
}

export function rgbToHex(r: number, g: number, b: number): string {
  const clamp = (v: number) => Math.max(0, Math.min(255, Math.round(v))).toString(16).padStart(2, '0')
  return `#${clamp(r)}${clamp(g)}${clamp(b)}`
}

function relativeLuminance(rgb: { r: number, g: number, b: number }): number {
  const linearize = (v: number) => {
    const s = v / 255
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4
  }
  return 0.2126 * linearize(rgb.r) + 0.7152 * linearize(rgb.g) + 0.0722 * linearize(rgb.b)
}

function wcagContrastRatio(l1: number, l2: number): number {
  const hi = Math.max(l1, l2)
  const lo = Math.min(l1, l2)
  return (hi + 0.05) / (lo + 0.05)
}

/**
 * Picks dark vs light pill backing for Badge/Mono text using exact WCAG contrast ratio
 * so Mauve (#a985e6), Emerald (#10b981), Sky Blue (#0ea5e9), and Carbon Ink (#18191b)
 * always exceed 4.5:1 contrast.
 */
export function useDarkTextPillBacking(textHex: string): boolean {
  const rgb = parseHexRgb(textHex)
  if (!rgb) return true
  const lum = relativeLuminance(rgb)
  const darkLum = relativeLuminance({ r: 18, g: 20, b: 24 })
  const lightLum = relativeLuminance({ r: 255, g: 255, b: 255 })
  return wcagContrastRatio(lum, darkLum) >= wcagContrastRatio(lum, lightLum)
}

export function textColorForBadge(hex: string): string {
  const rgb = parseHexRgb(hex)
  if (!rgb) return '#ffffff'
  const lum = (0.299 * rgb.r + 0.587 * rgb.g + 0.114 * rgb.b) / 255
  return lum > 0.65 ? '#18191b' : '#ffffff'
}

export function mixHex(hexA: string, hexB: string, ratioB: number): string {
  const a = parseHexRgb(hexA) ?? { r: 24, g: 25, b: 27 }
  const b = parseHexRgb(hexB) ?? { r: 255, g: 255, b: 255 }
  const t = Math.max(0, Math.min(1, ratioB))
  return rgbToHex(
    a.r * (1 - t) + b.r * t,
    a.g * (1 - t) + b.g * t,
    a.b * (1 - t) + b.b * t,
  )
}

export function measureMultilineText(
  text: string,
  fontSize: number,
  styleId?: Extract<AnnotationItem, { kind: 'text' }>['textStyle'],
  ctx?: CanvasRenderingContext2D | null,
): { lines: string[], width: number, height: number, lineHeight: number } {
  const lines = (text || ' ').split('\n')
  const lineHeight = Math.round(fontSize * 1.28)
  const style = getTextStyle(styleId)
  let maxW = 0
  if (ctx) {
    ctx.save()
    ctx.font = `${style.fontWeight} ${fontSize}px ${style.fontFamily}`
    for (const line of lines) {
      maxW = Math.max(maxW, ctx.measureText(line || ' ').width)
    }
    ctx.restore()
  }
  else {
    for (const line of lines) {
      maxW = Math.max(maxW, Math.max(1, line.length) * fontSize * 0.58)
    }
  }
  return {
    lines,
    width: Math.max(20, maxW),
    height: Math.max(lineHeight, lines.length * lineHeight),
    lineHeight,
  }
}

export function getTextPadding(
  fontSize: number,
  styleId?: Extract<AnnotationItem, { kind: 'text' }>['textStyle'],
): { padX: number, padY: number } {
  const style = getTextStyle(styleId)
  return {
    padX: style.hasBacking ? Math.round(fontSize * 0.36) : Math.max(4, Math.round(fontSize * 0.16)),
    padY: style.hasBacking ? Math.round(fontSize * 0.22) : Math.max(3, Math.round(fontSize * 0.12)),
  }
}

export function getTextBounds(
  item: Extract<AnnotationItem, { kind: 'text' }>,
  ctx?: CanvasRenderingContext2D | null,
): CropRect {
  const fs = resolveTextFontSize(item)
  const m = measureMultilineText(item.text, fs, item.textStyle, ctx)
  const { padX, padY } = getTextPadding(fs, item.textStyle)
  return {
    x: item.x - padX,
    y: item.y - padY,
    w: m.width + padX * 2,
    h: m.height + padY * 2,
  }
}

function quadBezierExtrema(p0: number, c: number, p2: number): number[] {
  const vals = [p0, p2]
  const denom = p0 - 2 * c + p2
  if (Math.abs(denom) > 1e-6) {
    const t = (p0 - c) / denom
    if (t > 0 && t < 1) {
      const mt = 1 - t
      vals.push(mt * mt * p0 + 2 * mt * t * c + t * t * p2)
    }
  }
  return vals
}

export function getItemBounds(item: AnnotationItem, ctx?: CanvasRenderingContext2D | null): CropRect {
  if (item.kind === 'rect' || item.kind === 'ellipse' || item.kind === 'redact' || item.kind === 'spotlight') {
    return { x: item.x, y: item.y, w: item.w, h: item.h }
  }
  if (item.kind === 'line' || item.kind === 'arrow') {
    const xs = isArrowCurved(item) ? quadBezierExtrema(item.x1, item.cx!, item.x2) : [item.x1, item.x2]
    const ys = isArrowCurved(item) ? quadBezierExtrema(item.y1, item.cy!, item.y2) : [item.y1, item.y2]
    const minX = Math.min(...xs)
    const maxX = Math.max(...xs)
    const minY = Math.min(...ys)
    const maxY = Math.max(...ys)
    return { x: minX, y: minY, w: Math.max(4, maxX - minX), h: Math.max(4, maxY - minY) }
  }
  if (item.kind === 'pen' || item.kind === 'highlighter') {
    if (item.points.length === 0) return { x: 0, y: 0, w: 0, h: 0 }
    let minX = Infinity
    let minY = Infinity
    let maxX = -Infinity
    let maxY = -Infinity
    for (const [px, py] of item.points) {
      if (px < minX) minX = px
      if (py < minY) minY = py
      if (px > maxX) maxX = px
      if (py > maxY) maxY = py
    }
    const pad = item.kind === 'highlighter' ? item.size * 1.8 : item.size * 0.9
    return {
      x: minX - pad,
      y: minY - pad,
      w: Math.max(8, maxX - minX + pad * 2),
      h: Math.max(8, maxY - minY + pad * 2),
    }
  }
  if (item.kind === 'step') {
    const r = stepRadius(item.size)
    return { x: item.x - r, y: item.y - r, w: r * 2, h: r * 2 }
  }
  if (item.kind === 'magnifier') {
    return {
      x: item.x - item.radius,
      y: item.y - item.radius,
      w: item.radius * 2,
      h: item.radius * 2,
    }
  }
  if (item.kind === 'text') {
    return getTextBounds(item, ctx)
  }
  return { x: 0, y: 0, w: 0, h: 0 }
}

function pointToSegmentDist(px: number, py: number, x1: number, y1: number, x2: number, y2: number): number {
  const dx = x2 - x1
  const dy = y2 - y1
  const lenSq = dx * dx + dy * dy
  if (lenSq < 0.0001) return Math.hypot(px - x1, py - y1)
  const t = Math.max(0, Math.min(1, ((px - x1) * dx + (py - y1) * dy) / lenSq))
  return Math.hypot(px - (x1 + t * dx), py - (y1 + t * dy))
}

export function hitTestItem(
  item: AnnotationItem,
  x: number,
  y: number,
  tolerance: number,
  ctx?: CanvasRenderingContext2D | null,
): boolean {
  if (item.kind === 'redact') {
    return x >= item.x - tolerance && x <= item.x + item.w + tolerance
      && y >= item.y - tolerance && y <= item.y + item.h + tolerance
  }
  if (item.kind === 'spotlight') {
    if (item.shape === 'ellipse') {
      const rx = Math.max(1, item.w / 2) + tolerance
      const ry = Math.max(1, item.h / 2) + tolerance
      const dx = x - (item.x + item.w / 2)
      const dy = y - (item.y + item.h / 2)
      return (dx * dx) / (rx * rx) + (dy * dy) / (ry * ry) <= 1
    }
    return x >= item.x - tolerance && x <= item.x + item.w + tolerance
      && y >= item.y - tolerance && y <= item.y + item.h + tolerance
  }
  if (item.kind === 'rect') {
    const pad = Math.max(tolerance, item.size * 0.75)
    const inOuter = x >= item.x - pad && x <= item.x + item.w + pad
      && y >= item.y - pad && y <= item.y + item.h + pad
    if (!inOuter) return false
    if (item.fillTint) return true
    const inInner = x > item.x + pad && x < item.x + item.w - pad
      && y > item.y + pad && y < item.y + item.h - pad
    return !inInner
  }
  if (item.kind === 'ellipse') {
    const rx = Math.max(1, item.w / 2)
    const ry = Math.max(1, item.h / 2)
    const cx = item.x + rx
    const cy = item.y + ry
    const dx = x - cx
    const dy = y - cy
    const pad = Math.max(tolerance, item.size * 0.75)
    const outer = (dx * dx) / ((rx + pad) * (rx + pad)) + (dy * dy) / ((ry + pad) * (ry + pad))
    if (outer > 1) return false
    if (item.fillTint) return true
    const irx = Math.max(1, rx - pad)
    const iry = Math.max(1, ry - pad)
    if (rx <= pad || ry <= pad) return true
    const inner = (dx * dx) / (irx * irx) + (dy * dy) / (iry * iry)
    return inner >= 1
  }
  if (item.kind === 'line' || item.kind === 'arrow') {
    const hitTol = Math.max(tolerance, item.size * 0.9 + 5)
    if (isArrowCurved(item)) {
      const steps = 16
      let prevX = item.x1
      let prevY = item.y1
      for (let i = 1; i <= steps; i++) {
        const t = i / steps
        const mt = 1 - t
        const nx = mt * mt * item.x1 + 2 * mt * t * item.cx! + t * t * item.x2
        const ny = mt * mt * item.y1 + 2 * mt * t * item.cy! + t * t * item.y2
        if (pointToSegmentDist(x, y, prevX, prevY, nx, ny) <= hitTol) return true
        prevX = nx
        prevY = ny
      }
      return false
    }
    return pointToSegmentDist(x, y, item.x1, item.y1, item.x2, item.y2) <= hitTol
  }
  if (item.kind === 'pen' || item.kind === 'highlighter') {
    const b = getItemBounds(item)
    if (x < b.x - tolerance || x > b.x + b.w + tolerance || y < b.y - tolerance || y > b.y + b.h + tolerance) {
      return false
    }
    const strokeTol = Math.max(tolerance, item.kind === 'highlighter' ? item.size * 1.9 : item.size * 1.1 + 4)
    const pts = item.points
    if (pts.length === 1) {
      return Math.hypot(x - pts[0]![0], y - pts[0]![1]) <= strokeTol
    }
    for (let i = 1; i < pts.length; i++) {
      if (pointToSegmentDist(x, y, pts[i - 1]![0], pts[i - 1]![1], pts[i]![0], pts[i]![1]) <= strokeTol) {
        return true
      }
    }
    return false
  }
  if (item.kind === 'step') {
    return Math.hypot(x - item.x, y - item.y) <= stepRadius(item.size) + tolerance
  }
  if (item.kind === 'magnifier') {
    return Math.hypot(x - item.x, y - item.y) <= item.radius + tolerance
  }
  if (item.kind !== 'text') return false
  const tb = getTextBounds(item, ctx)
  return x >= tb.x - tolerance && x <= tb.x + tb.w + tolerance
    && y >= tb.y - tolerance && y <= tb.y + tb.h + tolerance
}

function paintLayerRank(kind: AnnotationItem['kind']): number {
  if (kind === 'redact') return 0
  if (kind === 'spotlight') return 1
  if (kind === 'magnifier') return 2
  return 3
}

/**
 * Hit-tests annotations in reverse visual paint z-order (vectors -> magnifiers -> spotlights -> redactions)
 * so spotlights or redactions drawn later never trap earlier callouts underneath them.
 */
export function hitTestAnnotations(
  annotations: readonly AnnotationItem[],
  x: number,
  y: number,
  tolerance: number,
  ctx?: CanvasRenderingContext2D | null,
): AnnotationItem | null {
  for (let rank = 3; rank >= 0; rank--) {
    for (let i = annotations.length - 1; i >= 0; i--) {
      const item = annotations[i]!
      if (paintLayerRank(item.kind) !== rank) continue
      if (hitTestItem(item, x, y, tolerance, ctx)) return item
    }
  }
  return null
}

export function rectsIntersect(a: CropRect, b: CropRect): boolean {
  return a.x <= b.x + b.w && a.x + a.w >= b.x && a.y <= b.y + b.h && a.y + a.h >= b.y
}

function clampUniformDelta(
  minX: number,
  maxX: number,
  minY: number,
  maxY: number,
  dx: number,
  dy: number,
  boundsW: number,
  boundsH: number,
): { cdx: number, cdy: number } {
  const cdx = Math.max(-minX, Math.min(boundsW - maxX, dx))
  const cdy = Math.max(-minY, Math.min(boundsH - maxY, dy))
  return {
    cdx: Number.isFinite(cdx) ? cdx : 0,
    cdy: Number.isFinite(cdy) ? cdy : 0,
  }
}

export function translateItem(
  item: AnnotationItem,
  dx: number,
  dy: number,
  maxW: number,
  maxH: number,
): AnnotationItem {
  if (item.kind === 'rect' || item.kind === 'ellipse' || item.kind === 'redact' || item.kind === 'spotlight') {
    const { cdx, cdy } = clampUniformDelta(item.x, item.x + item.w, item.y, item.y + item.h, dx, dy, maxW, maxH)
    return { ...item, x: item.x + cdx, y: item.y + cdy }
  }
  if (item.kind === 'line' || item.kind === 'arrow') {
    const minX = Math.min(item.x1, item.x2)
    const maxX = Math.max(item.x1, item.x2)
    const minY = Math.min(item.y1, item.y2)
    const maxY = Math.max(item.y1, item.y2)
    const { cdx, cdy } = clampUniformDelta(minX, maxX, minY, maxY, dx, dy, maxW, maxH)
    return {
      ...item,
      x1: item.x1 + cdx,
      y1: item.y1 + cdy,
      x2: item.x2 + cdx,
      y2: item.y2 + cdy,
      ...(isArrowCurved(item) ? { cx: item.cx! + cdx, cy: item.cy! + cdy } : {}),
    }
  }
  if (item.kind === 'pen' || item.kind === 'highlighter') {
    if (item.points.length === 0) return item
    let minX = Infinity
    let maxX = -Infinity
    let minY = Infinity
    let maxY = -Infinity
    for (const [px, py] of item.points) {
      if (px < minX) minX = px
      if (px > maxX) maxX = px
      if (py < minY) minY = py
      if (py > maxY) maxY = py
    }
    const { cdx, cdy } = clampUniformDelta(minX, maxX, minY, maxY, dx, dy, maxW, maxH)
    return {
      ...item,
      points: item.points.map(([px, py, p]) => [px + cdx, py + cdy, p]),
    }
  }
  if (item.kind === 'magnifier') {
    const minX = Math.min(item.x, item.srcX)
    const maxX = Math.max(item.x, item.srcX)
    const minY = Math.min(item.y, item.srcY)
    const maxY = Math.max(item.y, item.srcY)
    const { cdx, cdy } = clampUniformDelta(minX, maxX, minY, maxY, dx, dy, maxW, maxH)
    return {
      ...item,
      srcX: item.srcX + cdx,
      srcY: item.srcY + cdy,
      x: item.x + cdx,
      y: item.y + cdy,
    }
  }
  if (item.kind === 'step' || item.kind === 'text') {
    return {
      ...item,
      x: Math.max(0, Math.min(Math.max(0, maxW - 8), item.x + dx)),
      y: Math.max(0, Math.min(Math.max(0, maxH - 8), item.y + dy)),
    }
  }
  return item
}

export function duplicateItem(
  item: AnnotationItem,
  offset: number,
  maxW: number,
  maxH: number,
  nextStepNum: number,
  newId: string,
): AnnotationItem {
  const moved = translateItem(item, offset, offset, maxW, maxH)
  if (moved.kind === 'step') {
    return { ...moved, id: newId, number: nextStepNum }
  }
  return { ...moved, id: newId }
}

export function sampleEdgeColorFromImageData(data: Uint8ClampedArray, w: number, h: number): string {
  if (w <= 0 || h <= 0 || data.length < 4) return '#282d33'
  let rSum = 0
  let gSum = 0
  let bSum = 0
  let count = 0
  const stepX = Math.max(1, Math.floor(w / 32))
  const stepY = Math.max(1, Math.floor(h / 32))

  const sampleAt = (px: number, py: number) => {
    const idx = (py * w + px) * 4
    if (idx + 3 >= data.length || data[idx + 3]! < 32) return
    rSum += data[idx]!
    gSum += data[idx + 1]!
    bSum += data[idx + 2]!
    count += 1
  }

  for (let x = 0; x < w; x += stepX) {
    sampleAt(x, 0)
    sampleAt(x, h - 1)
  }
  for (let y = 0; y < h; y += stepY) {
    sampleAt(0, y)
    sampleAt(w - 1, y)
  }
  if (count === 0) return '#282d33'
  return rgbToHex(rSum / count, gSum / count, bSum / count)
}
