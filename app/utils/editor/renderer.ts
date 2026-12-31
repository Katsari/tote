import {
  type AutoBackdropPalette,
  clampCropRect,
  computeArrowHead,
  computeBackdropCanvasSize,
  enhanceBlurredBackdropRgba,
  extractAutoBackdropFromImageData,
  getCurveMidpoint,
  getItemBounds,
  getTextBounds,
  hexToRgba,
  isArrowCurved,
  isLightHex,
  measureMultilineText,
  stepRadius,
  strokePointsToSvgPath,
  textColorForBadge,
  useDarkTextPillBacking,
} from './geometry'
import {
  type AnnotationItem,
  type MeshBloom,
  type BackdropConfig,
  type CropRect,
  type EditorDocumentState,
  type ExportImageFormat,
  type FreehandStrokeFn,
  type StrokePoint,
  getBackdropGradient,
  getTextStyle,
  resolveTextFontSize,
} from './types'

export interface EyedropperLoupeState {
  imgX: number
  imgY: number
  sampledHex: string
  currentHex: string
}

export interface InteractiveOverlayState {
  selectedIds: ReadonlySet<string>
  editingTextId?: string | null
  marqueeRect?: CropRect | null
  editingCrop?: boolean
  draftCrop?: CropRect | null
  draftTextBox?: CropRect | null
  eyedropperLoupe?: EyedropperLoupeState | null
  accentColor: string
  displayScale: number
  isDarkTheme: boolean
}

export interface RenderLayoutMetrics {
  canvasWidth: number
  canvasHeight: number
  cropOffsetX: number
  cropOffsetY: number
  contentWidth: number
  contentHeight: number
  backdropPadX: number
  backdropPadY: number
  applyCrop: boolean
}

/**
 * Deterministic 3-pass separable box blur (Gaussian approximation) operating directly on RGBA
 * buffers with independent per-axis radii so Linux WebKitGTK and Windows WebView2 render identically
 * even on thin single-line text redactions.
 */
function boxBlurHorizontal(src: Uint8ClampedArray, dst: Uint8ClampedArray, w: number, h: number, r: number) {
  const iarr = 1 / (r + r + 1)
  for (let y = 0; y < h; y++) {
    const row = y * w
    let ri = row
    let li = row
    let ti = row
    const fvR = src[row * 4]!
    const fvG = src[row * 4 + 1]!
    const fvB = src[row * 4 + 2]!
    const fvA = src[row * 4 + 3]!
    const lvIdx = (row + w - 1) * 4
    const lvR = src[lvIdx]!
    const lvG = src[lvIdx + 1]!
    const lvB = src[lvIdx + 2]!
    const lvA = src[lvIdx + 3]!

    let valR = (r + 1) * fvR
    let valG = (r + 1) * fvG
    let valB = (r + 1) * fvB
    let valA = (r + 1) * fvA
    for (let j = 0; j < r; j++) {
      const idx = (row + Math.min(w - 1, j)) * 4
      valR += src[idx]!
      valG += src[idx + 1]!
      valB += src[idx + 2]!
      valA += src[idx + 3]!
    }
    for (let j = 0; j <= r; j++) {
      const rIdx = Math.min(row + w - 1, ri + r) * 4
      ri += 1
      valR += src[rIdx]! - fvR
      valG += src[rIdx + 1]! - fvG
      valB += src[rIdx + 2]! - fvB
      valA += src[rIdx + 3]! - fvA
      const o = ti * 4
      dst[o] = Math.round(valR * iarr)
      dst[o + 1] = Math.round(valG * iarr)
      dst[o + 2] = Math.round(valB * iarr)
      dst[o + 3] = Math.round(valA * iarr)
      ti += 1
    }
    for (let j = r + 1; j < w - r; j++) {
      const rIdx = (ri + r) * 4
      const lIdx = li * 4
      ri += 1
      li += 1
      valR += src[rIdx]! - src[lIdx]!
      valG += src[rIdx + 1]! - src[lIdx + 1]!
      valB += src[rIdx + 2]! - src[lIdx + 2]!
      valA += src[rIdx + 3]! - src[lIdx + 3]!
      const o = ti * 4
      dst[o] = Math.round(valR * iarr)
      dst[o + 1] = Math.round(valG * iarr)
      dst[o + 2] = Math.round(valB * iarr)
      dst[o + 3] = Math.round(valA * iarr)
      ti += 1
    }
    for (let j = w - r; j < w; j++) {
      const lIdx = Math.min(row + w - 1, li) * 4
      li += 1
      valR += lvR - src[lIdx]!
      valG += lvG - src[lIdx + 1]!
      valB += lvB - src[lIdx + 2]!
      valA += lvA - src[lIdx + 3]!
      const o = ti * 4
      dst[o] = Math.round(valR * iarr)
      dst[o + 1] = Math.round(valG * iarr)
      dst[o + 2] = Math.round(valB * iarr)
      dst[o + 3] = Math.round(valA * iarr)
      ti += 1
    }
  }
}

function boxBlurVertical(src: Uint8ClampedArray, dst: Uint8ClampedArray, w: number, h: number, r: number) {
  const iarr = 1 / (r + r + 1)
  for (let x = 0; x < w; x++) {
    let ti = x
    let li = x
    let ri = x + r * w
    const fvIdx = x * 4
    const fvR = src[fvIdx]!
    const fvG = src[fvIdx + 1]!
    const fvB = src[fvIdx + 2]!
    const fvA = src[fvIdx + 3]!
    const lvIdx = ((h - 1) * w + x) * 4
    const lvR = src[lvIdx]!
    const lvG = src[lvIdx + 1]!
    const lvB = src[lvIdx + 2]!
    const lvA = src[lvIdx + 3]!

    let valR = (r + 1) * fvR
    let valG = (r + 1) * fvG
    let valB = (r + 1) * fvB
    let valA = (r + 1) * fvA
    for (let j = 0; j < r; j++) {
      const idx = (Math.min(h - 1, j) * w + x) * 4
      valR += src[idx]!
      valG += src[idx + 1]!
      valB += src[idx + 2]!
      valA += src[idx + 3]!
    }
    for (let j = 0; j <= r; j++) {
      const rIdx = (Math.min(h - 1, Math.floor(ri / w)) * w + x) * 4
      ri += w
      valR += src[rIdx]! - fvR
      valG += src[rIdx + 1]! - fvG
      valB += src[rIdx + 2]! - fvB
      valA += src[rIdx + 3]! - fvA
      const o = ti * 4
      dst[o] = Math.round(valR * iarr)
      dst[o + 1] = Math.round(valG * iarr)
      dst[o + 2] = Math.round(valB * iarr)
      dst[o + 3] = Math.round(valA * iarr)
      ti += w
    }
    for (let j = r + 1; j < h - r; j++) {
      const rIdx = ri * 4
      const lIdx = li * 4
      ri += w
      li += w
      valR += src[rIdx]! - src[lIdx]!
      valG += src[rIdx + 1]! - src[lIdx + 1]!
      valB += src[rIdx + 2]! - src[lIdx + 2]!
      valA += src[rIdx + 3]! - src[lIdx + 3]!
      const o = ti * 4
      dst[o] = Math.round(valR * iarr)
      dst[o + 1] = Math.round(valG * iarr)
      dst[o + 2] = Math.round(valB * iarr)
      dst[o + 3] = Math.round(valA * iarr)
      ti += w
    }
    for (let j = h - r; j < h; j++) {
      const lIdx = Math.min((h - 1) * w + x, li) * 4
      li += w
      valR += lvR - src[lIdx]!
      valG += lvG - src[lIdx + 1]!
      valB += lvB - src[lIdx + 2]!
      valA += lvA - src[lIdx + 3]!
      const o = ti * 4
      dst[o] = Math.round(valR * iarr)
      dst[o + 1] = Math.round(valG * iarr)
      dst[o + 2] = Math.round(valB * iarr)
      dst[o + 3] = Math.round(valA * iarr)
      ti += w
    }
  }
}

function applyDeterministicBlur(canvas: HTMLCanvasElement, radius: number) {
  const w = canvas.width
  const h = canvas.height
  if (w < 3 && h < 3) return
  const rx = Math.min(Math.round(radius), Math.floor((w - 1) / 2))
  const ry = Math.min(Math.round(radius), Math.floor((h - 1) / 2))
  if (rx < 1 && ry < 1) return

  const ctx = canvas.getContext('2d', { willReadFrequently: true })
  if (!ctx) return
  const imgData = ctx.getImageData(0, 0, w, h)
  let src = new Uint8ClampedArray(imgData.data)
  let dst = new Uint8ClampedArray(imgData.data.length)

  for (let pass = 0; pass < 3; pass++) {
    if (rx >= 1) {
      boxBlurHorizontal(src, dst, w, h, rx)
      const tmp = src
      src = dst
      dst = tmp
    }
    if (ry >= 1) {
      boxBlurVertical(src, dst, w, h, ry)
      const tmp = src
      src = dst
      dst = tmp
    }
  }
  imgData.data.set(src)
  ctx.putImageData(imgData, 0, 0)
}

/**
 * Generates a tiny deterministic 128x128 tileable film-grain pattern (zero Math.random drift)
 * to eliminate 8-bit gradient banding on X/Twitter compression and add studio print tactility.
 */
let cachedGrainTile: HTMLCanvasElement | null = null
function getStudioGrainTile(): HTMLCanvasElement {
  if (cachedGrainTile) return cachedGrainTile
  const size = 128
  const c = document.createElement('canvas')
  c.width = size
  c.height = size
  const ctx = c.getContext('2d')
  if (ctx) {
    const imgData = ctx.createImageData(size, size)
    const d = imgData.data
    let seed = 0x9E3779B9
    for (let i = 0; i < d.length; i += 4) {
      seed = (seed * 1664525 + 1013904223) >>> 0
      const v = (seed >>> 24) & 0xFF
      d[i] = v
      d[i + 1] = v
      d[i + 2] = v
      d[i + 3] = 10 // ~3.9% subtle anti-banding grain
    }
    ctx.putImageData(imgData, 0, 0)
  }
  cachedGrainTile = c
  return c
}

interface StrokeCacheEntry {
  kind: 'pen' | 'highlighter'
  size: number
  len: number
  firstX: number
  firstY: number
  lastX: number
  lastY: number
  lastP: number
  path: Path2D
}

function releaseCanvas(canvas: HTMLCanvasElement | null): null {
  if (canvas) {
    canvas.width = 0
    canvas.height = 0
  }
  return null
}

function redactionsSignature(items: readonly AnnotationItem[]): string {
  let sig = ''
  for (const it of items) {
    if (it.kind === 'redact') {
      sig += `${it.id}:${it.mode}:${it.strength}:${it.color ?? ''}:${Math.round(it.x)},${Math.round(it.y)},${Math.round(it.w)},${Math.round(it.h)}|`
    }
  }
  return sig
}

function spotlightsSignature(items: readonly AnnotationItem[]): string {
  let sig = ''
  for (const it of items) {
    if (it.kind === 'spotlight') {
      sig += `${it.id}:${it.shape}:${it.dimOpacity ?? 0.56}:${Math.round(it.x)},${Math.round(it.y)},${Math.round(it.w)},${Math.round(it.h)}|`
    }
  }
  return sig
}

export class EditorRendererCache {
  private strokePaths = new WeakMap<StrokePoint[], StrokeCacheEntry>()
  private redactedBase: { key: string, canvas: HTMLCanvasElement } | null = null
  private spotlightBase: { key: string, canvas: HTMLCanvasElement } | null = null
  private spotlightMaskCanvas: HTMLCanvasElement | null = null
  private backdropLayer: { key: string, canvas: HTMLCanvasElement, isLight: boolean } | null = null
  private autoPaletteCache: { key: string, palette: AutoBackdropPalette } | null = null
  private workCanvas: HTMLCanvasElement | null = null

  getStrokePath(
    item: Extract<AnnotationItem, { kind: 'pen' | 'highlighter' }>,
    getStrokeFn: FreehandStrokeFn,
  ): Path2D | null {
    if (item.points.length === 0) return null
    const first = item.points[0]!
    const last = item.points[item.points.length - 1]!
    const cached = this.strokePaths.get(item.points)
    if (
      cached
      && cached.kind === item.kind
      && cached.size === item.size
      && cached.len === item.points.length
      && cached.firstX === first[0]
      && cached.firstY === first[1]
      && cached.lastX === last[0]
      && cached.lastY === last[1]
      && cached.lastP === last[2]
    ) {
      return cached.path
    }
    const isHighlight = item.kind === 'highlighter'
    const outline = getStrokeFn(item.points, {
      size: isHighlight ? item.size * 3.4 : item.size * 1.4,
      thinning: isHighlight ? 0.05 : 0.45,
      smoothing: 0.55,
      streamline: 0.5,
    })
    const d = strokePointsToSvgPath(outline)
    if (!d) return null
    const path = new Path2D(d)
    this.strokePaths.set(item.points, {
      kind: item.kind,
      size: item.size,
      len: item.points.length,
      firstX: first[0],
      firstY: first[1],
      lastX: last[0],
      lastY: last[1],
      lastP: last[2],
      path,
    })
    return path
  }

  /**
   * Returns a cached full-resolution base canvas containing `img` + all `redact` items,
   * avoiding per-frame CPU blur/pixelate readbacks during unrelated pointer drags.
   */
  getRedactedBase(
    img: HTMLImageElement,
    annotations: readonly AnnotationItem[],
    redactSig: string,
  ): HTMLCanvasElement {
    const naturalW = img.naturalWidth
    const naturalH = img.naturalHeight
    const key = `${img.src}|${naturalW}x${naturalH}|${redactSig}`
    if (this.redactedBase && this.redactedBase.key === key) {
      return this.redactedBase.canvas
    }
    const canvas = this.redactedBase?.canvas ?? document.createElement('canvas')
    if (canvas.width !== naturalW || canvas.height !== naturalH) {
      canvas.width = naturalW
      canvas.height = naturalH
    }
    const ctx = canvas.getContext('2d')
    if (ctx) {
      ctx.clearRect(0, 0, naturalW, naturalH)
      ctx.drawImage(img, 0, 0, naturalW, naturalH)
      for (const item of annotations) {
        if (item.kind === 'redact') {
          drawRedactItem(ctx, canvas, item, naturalW, naturalH)
        }
      }
    }
    this.redactedBase = { key, canvas }
    return canvas
  }

  /**
   * Returns a cached base canvas with redactions + spotlight dim mask applied.
   * Magnifiers sample from this cached canvas with zero per-frame 4K allocations.
   */
  getSpotlightedBase(
    redactedCanvas: HTMLCanvasElement,
    redactedKey: string,
    annotations: readonly AnnotationItem[],
    spotSig: string,
  ): HTMLCanvasElement {
    if (!spotSig) return redactedCanvas
    const key = `${redactedKey}|${spotSig}`
    if (this.spotlightBase && this.spotlightBase.key === key) {
      return this.spotlightBase.canvas
    }
    const naturalW = redactedCanvas.width
    const naturalH = redactedCanvas.height
    const canvas = this.spotlightBase?.canvas ?? document.createElement('canvas')
    if (canvas.width !== naturalW || canvas.height !== naturalH) {
      canvas.width = naturalW
      canvas.height = naturalH
    }
    const ctx = canvas.getContext('2d')
    if (ctx) {
      ctx.clearRect(0, 0, naturalW, naturalH)
      ctx.drawImage(redactedCanvas, 0, 0)
      const spotlights = annotations.filter(
        (item): item is Extract<AnnotationItem, { kind: 'spotlight' }> => item.kind === 'spotlight',
      )
      if (!this.spotlightMaskCanvas) {
        this.spotlightMaskCanvas = document.createElement('canvas')
      }
      drawSpotlightMask(ctx, this.spotlightMaskCanvas, spotlights, naturalW, naturalH)
    }
    this.spotlightBase = { key, canvas }
    return canvas
  }

  getCroppedAutoPalette(
    redactedCanvas: HTMLCanvasElement,
    cropOffsetX: number,
    cropOffsetY: number,
    contentW: number,
    contentH: number,
    cacheKey: string,
  ): AutoBackdropPalette {
    if (contentW <= 0 || contentH <= 0) {
      return extractAutoBackdropFromImageData(new Uint8ClampedArray(0), 0, 0)
    }
    if (this.autoPaletteCache && this.autoPaletteCache.key === cacheKey) {
      return this.autoPaletteCache.palette
    }
    const sampleW = Math.min(96, Math.max(8, Math.round(contentW)))
    const sampleH = Math.min(96, Math.max(8, Math.round(contentH)))
    const c = document.createElement('canvas')
    c.width = sampleW
    c.height = sampleH
    const ctx = c.getContext('2d', { willReadFrequently: true })
    if (!ctx) return extractAutoBackdropFromImageData(new Uint8ClampedArray(0), 0, 0)
    ctx.drawImage(redactedCanvas, cropOffsetX, cropOffsetY, contentW, contentH, 0, 0, sampleW, sampleH)
    const palette = extractAutoBackdropFromImageData(ctx.getImageData(0, 0, sampleW, sampleH).data, sampleW, sampleH)
    this.autoPaletteCache = { key: cacheKey, palette }
    return palette
  }

  /**
   * Caches the static backdrop + atmospheric mesh + grain + cutout elevation shadow so 60fps
   * pointer drags never recompute 4K mesh gradients or shadowBlur passes.
   */
  getBackdropLayer(
    redactedCanvas: HTMLCanvasElement,
    layout: RenderLayoutMetrics,
    backdrop: BackdropConfig,
    baseKey: string,
  ): { canvas: HTMLCanvasElement, isLight: boolean } {
    const key = [
      baseKey,
      layout.canvasWidth,
      layout.canvasHeight,
      layout.cropOffsetX,
      layout.cropOffsetY,
      layout.contentWidth,
      layout.contentHeight,
      layout.backdropPadX,
      layout.backdropPadY,
      backdrop.kind,
      backdrop.gradientId,
      backdrop.solidColor,
      backdrop.radius,
      backdrop.shadow,
      backdrop.grain !== false ? 'g1' : 'g0',
    ].join('|')

    if (this.backdropLayer && this.backdropLayer.key === key) {
      return { canvas: this.backdropLayer.canvas, isLight: this.backdropLayer.isLight }
    }

    const bgW = layout.canvasWidth
    const bgH = layout.canvasHeight
    const padX = layout.backdropPadX
    const padY = layout.backdropPadY
    const canvas = this.backdropLayer?.canvas ?? document.createElement('canvas')
    if (canvas.width !== bgW || canvas.height !== bgH) {
      canvas.width = bgW
      canvas.height = bgH
    }
    let isLightBackdrop = false
    const ctx = canvas.getContext('2d')
    if (ctx) {
      ctx.clearRect(0, 0, bgW, bgH)

      const paintMesh = (stops: readonly [string, string, string], blooms: readonly MeshBloom[]) => {
        const baseGrad = ctx.createLinearGradient(0, 0, bgW, bgH)
        baseGrad.addColorStop(0, stops[0])
        baseGrad.addColorStop(0.52, stops[1])
        baseGrad.addColorStop(1, stops[2])
        ctx.fillStyle = baseGrad
        ctx.fillRect(0, 0, bgW, bgH)

        const maxDim = Math.max(bgW, bgH)
        for (const bloom of blooms) {
          const cx = bloom.x * bgW
          const cy = bloom.y * bgH
          const rad = Math.max(1, bloom.r * maxDim)
          const rg = ctx.createRadialGradient(cx, cy, 0, cx, cy, rad)
          rg.addColorStop(0, hexToRgba(bloom.color, bloom.alpha))
          rg.addColorStop(0.45, hexToRgba(bloom.color, bloom.alpha * 0.42))
          rg.addColorStop(1, hexToRgba(bloom.color, 0))
          ctx.fillStyle = rg
          ctx.fillRect(0, 0, bgW, bgH)
        }
      }

      if (backdrop.kind === 'solid') {
        ctx.fillStyle = backdrop.solidColor
        ctx.fillRect(0, 0, bgW, bgH)
        isLightBackdrop = isLightHex(backdrop.solidColor)
      }
      else if (backdrop.kind === 'auto') {
        const autoKey = `${baseKey}|${layout.cropOffsetX},${layout.cropOffsetY},${layout.contentWidth},${layout.contentHeight}`
        const palette = this.getCroppedAutoPalette(
          redactedCanvas,
          layout.cropOffsetX,
          layout.cropOffsetY,
          layout.contentWidth,
          layout.contentHeight,
          autoKey,
        )
        paintMesh(palette.stops, palette.blooms)
        isLightBackdrop = palette.isLight
      }
      else if (backdrop.kind === 'gradient') {
        const preset = getBackdropGradient(backdrop.gradientId)
        paintMesh(preset.stops, preset.blooms)
        isLightBackdrop = Boolean(preset.isLight)
      }
      else if (backdrop.kind === 'blur') {
        // Strictly sample the cropped redacted base so cropped-out pixels never leak into the frame.
        const smallW = Math.min(180, Math.max(40, Math.round(bgW / 6)))
        const smallH = Math.min(180, Math.max(40, Math.round(bgH / 6)))
        const tmp = document.createElement('canvas')
        tmp.width = smallW
        tmp.height = smallH
        const tctx = tmp.getContext('2d', { willReadFrequently: true })
        if (tctx) {
          // 28% zoom bleed pushes interior accents out toward the visible frame border
          // and hides outer window chrome before blurring into pure color atmosphere.
          const bleedX = Math.round(smallW * 0.28)
          const bleedY = Math.round(smallH * 0.28)
          tctx.drawImage(
            redactedCanvas,
            layout.cropOffsetX,
            layout.cropOffsetY,
            layout.contentWidth,
            layout.contentHeight,
            -bleedX,
            -bleedY,
            smallW + bleedX * 2,
            smallH + bleedY * 2,
          )
          applyDeterministicBlur(tmp, Math.max(10, Math.round(Math.min(smallW, smallH) * 0.18)))
          const imgData = tctx.getImageData(0, 0, smallW, smallH)
          const enhanced = enhanceBlurredBackdropRgba(imgData.data)
          tctx.putImageData(imgData, 0, 0)
          isLightBackdrop = enhanced.isLight
        }
        ctx.imageSmoothingEnabled = true
        ctx.imageSmoothingQuality = 'high'
        ctx.drawImage(tmp, 0, 0, bgW, bgH)
      }

      // Subtle tactile film grain eliminates 8-bit banding on X/Twitter uploads.
      if (backdrop.grain !== false) {
        const pattern = ctx.createPattern(getStudioGrainTile(), 'repeat')
        if (pattern) {
          ctx.save()
          ctx.fillStyle = pattern
          ctx.fillRect(0, 0, bgW, bgH)
          ctx.restore()
        }
      }

      // Two-layer soft elevation shadow (ambient key + tight contact shadow), punched out in
      // the interior so transparent PNGs never bleed black.
      const r = backdrop.radius
      if (backdrop.shadow !== 'none') {
        const shadowCanvas = document.createElement('canvas')
        shadowCanvas.width = bgW
        shadowCanvas.height = bgH
        const sctx = shadowCanvas.getContext('2d')
        if (sctx) {
          const isDeep = backdrop.shadow === 'deep'
          const ambientAlpha = isLightBackdrop
            ? (isDeep ? 0.30 : 0.18)
            : (isDeep ? 0.54 : 0.32)
          const contactAlpha = isLightBackdrop
            ? (isDeep ? 0.20 : 0.12)
            : (isDeep ? 0.34 : 0.22)

          sctx.save()
          sctx.shadowColor = `rgba(10, 12, 18, ${ambientAlpha})`
          sctx.shadowBlur = isDeep ? 52 : 30
          sctx.shadowOffsetX = 0
          sctx.shadowOffsetY = isDeep ? 22 : 13
          sctx.fillStyle = '#000000'
          sctx.beginPath()
          sctx.roundRect(padX, padY, layout.contentWidth, layout.contentHeight, r)
          sctx.fill()
          sctx.restore()

          sctx.save()
          sctx.shadowColor = `rgba(10, 12, 18, ${contactAlpha})`
          sctx.shadowBlur = isDeep ? 14 : 9
          sctx.shadowOffsetX = 0
          sctx.shadowOffsetY = isDeep ? 5 : 3
          sctx.fillStyle = '#000000'
          sctx.beginPath()
          sctx.roundRect(padX, padY, layout.contentWidth, layout.contentHeight, r)
          sctx.fill()
          sctx.restore()

          // Punch out the interior so semi-transparent screenshots show the backdrop cleanly.
          sctx.save()
          sctx.globalCompositeOperation = 'destination-out'
          sctx.fillStyle = '#000000'
          sctx.beginPath()
          sctx.roundRect(padX, padY, layout.contentWidth, layout.contentHeight, r)
          sctx.fill()
          sctx.restore()

          ctx.drawImage(shadowCanvas, 0, 0)
        }
      }
    }

    this.backdropLayer = { key, canvas, isLight: isLightBackdrop }
    return { canvas, isLight: isLightBackdrop }
  }

  getWorkCanvas(w: number, h: number): HTMLCanvasElement {
    if (!this.workCanvas) {
      this.workCanvas = document.createElement('canvas')
    }
    if (this.workCanvas.width !== w || this.workCanvas.height !== h) {
      this.workCanvas.width = w
      this.workCanvas.height = h
    }
    return this.workCanvas
  }

  clear() {
    this.redactedBase = this.redactedBase ? (releaseCanvas(this.redactedBase.canvas), null) : null
    this.spotlightBase = this.spotlightBase ? (releaseCanvas(this.spotlightBase.canvas), null) : null
    this.spotlightMaskCanvas = releaseCanvas(this.spotlightMaskCanvas)
    this.backdropLayer = this.backdropLayer ? (releaseCanvas(this.backdropLayer.canvas), null) : null
    this.workCanvas = releaseCanvas(this.workCanvas)
    this.autoPaletteCache = null
  }
}

export function computeRenderLayout(
  naturalW: number,
  naturalH: number,
  crop: CropRect | null,
  backdrop: BackdropConfig,
  editingCrop = false,
): RenderLayoutMetrics {
  const clampedCrop = !editingCrop && crop ? clampCropRect(crop, naturalW, naturalH) : null
  const contentWidth = clampedCrop ? clampedCrop.w : naturalW
  const contentHeight = clampedCrop ? clampedCrop.h : naturalH
  const cropOffsetX = clampedCrop ? clampedCrop.x : 0
  const cropOffsetY = clampedCrop ? clampedCrop.y : 0
  const effectiveBackdrop = editingCrop ? null : backdrop
  const bg = computeBackdropCanvasSize(contentWidth, contentHeight, effectiveBackdrop)
  return {
    canvasWidth: bg.width,
    canvasHeight: bg.height,
    cropOffsetX,
    cropOffsetY,
    contentWidth,
    contentHeight,
    backdropPadX: bg.padX,
    backdropPadY: bg.padY,
    applyCrop: clampedCrop !== null,
  }
}

function drawRedactItem(
  ctx: CanvasRenderingContext2D,
  sourceCanvas: HTMLCanvasElement,
  item: Extract<AnnotationItem, { kind: 'redact' }>,
  naturalW: number,
  naturalH: number,
) {
  const clamped = clampCropRect(item, naturalW, naturalH)
  if (!clamped) return

  if (item.mode === 'solid') {
    ctx.save()
    ctx.fillStyle = item.color || '#18191b'
    ctx.beginPath()
    ctx.roundRect(clamped.x, clamped.y, clamped.w, clamped.h, 3)
    ctx.fill()
    ctx.restore()
    return
  }

  if (item.mode === 'pixelate') {
    const block = Math.max(6, Math.round(item.strength || 14))
    const smallW = Math.max(1, Math.ceil(clamped.w / block))
    const smallH = Math.max(1, Math.ceil(clamped.h / block))
    const tmp = document.createElement('canvas')
    tmp.width = smallW
    tmp.height = smallH
    const tctx = tmp.getContext('2d')
    if (!tctx) return
    tctx.imageSmoothingEnabled = false
    tctx.drawImage(sourceCanvas, clamped.x, clamped.y, clamped.w, clamped.h, 0, 0, smallW, smallH)

    ctx.save()
    ctx.beginPath()
    ctx.roundRect(clamped.x, clamped.y, clamped.w, clamped.h, 2)
    ctx.clip()
    ctx.imageSmoothingEnabled = false
    ctx.drawImage(tmp, 0, 0, smallW, smallH, clamped.x, clamped.y, clamped.w, clamped.h)
    ctx.restore()
    return
  }

  // Deterministic Gaussian-like blur via downscale + per-axis 3-pass box blur.
  const downscale = Math.max(2, Math.min(4, Math.round((item.strength || 14) / 5)))
  const patchW = Math.max(3, Math.ceil(clamped.w / downscale))
  const patchH = Math.max(3, Math.ceil(clamped.h / downscale))
  const tmp = document.createElement('canvas')
  tmp.width = patchW
  tmp.height = patchH
  const tctx = tmp.getContext('2d', { willReadFrequently: true })
  if (!tctx) return
  tctx.drawImage(sourceCanvas, clamped.x, clamped.y, clamped.w, clamped.h, 0, 0, patchW, patchH)
  applyDeterministicBlur(tmp, Math.max(2, Math.round((item.strength || 14) / downscale)))

  ctx.save()
  ctx.beginPath()
  ctx.roundRect(clamped.x, clamped.y, clamped.w, clamped.h, 3)
  ctx.clip()
  ctx.imageSmoothingEnabled = true
  ctx.imageSmoothingQuality = 'high'
  ctx.drawImage(tmp, 0, 0, patchW, patchH, clamped.x, clamped.y, clamped.w, clamped.h)
  ctx.restore()
}

function drawSpotlightMask(
  ctx: CanvasRenderingContext2D,
  maskCanvas: HTMLCanvasElement,
  spotlights: Extract<AnnotationItem, { kind: 'spotlight' }>[],
  naturalW: number,
  naturalH: number,
) {
  if (spotlights.length === 0) return
  const dim = spotlights[spotlights.length - 1]?.dimOpacity ?? 0.56

  if (maskCanvas.width !== naturalW || maskCanvas.height !== naturalH) {
    maskCanvas.width = naturalW
    maskCanvas.height = naturalH
  }
  const mctx = maskCanvas.getContext('2d')
  if (!mctx) return

  // Fill dark scrim, then punch out each spotlight cleanly with destination-out so
  // overlapping spotlights remain illuminated instead of inverting under evenodd.
  mctx.clearRect(0, 0, naturalW, naturalH)
  mctx.fillStyle = `rgba(11, 13, 16, ${dim})`
  mctx.fillRect(0, 0, naturalW, naturalH)

  mctx.save()
  mctx.globalCompositeOperation = 'destination-out'
  mctx.fillStyle = '#000000'
  for (const s of spotlights) {
    if (s.w < 4 || s.h < 4) continue
    mctx.beginPath()
    if (s.shape === 'ellipse') {
      mctx.ellipse(s.x + s.w / 2, s.y + s.h / 2, s.w / 2, s.h / 2, 0, 0, Math.PI * 2)
    }
    else {
      mctx.roundRect(s.x, s.y, s.w, s.h, 8)
    }
    mctx.fill()
  }
  mctx.restore()

  ctx.drawImage(maskCanvas, 0, 0)

  // Crisp subtle highlight rim on each spotlight window.
  ctx.save()
  ctx.strokeStyle = 'rgba(255, 255, 255, 0.34)'
  ctx.lineWidth = 1.5
  for (const s of spotlights) {
    if (s.w < 4 || s.h < 4) continue
    ctx.beginPath()
    if (s.shape === 'ellipse') {
      ctx.ellipse(s.x + s.w / 2, s.y + s.h / 2, s.w / 2, s.h / 2, 0, 0, Math.PI * 2)
    }
    else {
      ctx.roundRect(s.x, s.y, s.w, s.h, 8)
    }
    ctx.stroke()
  }
  ctx.restore()
}

function drawMagnifierItem(
  ctx: CanvasRenderingContext2D,
  baseCanvas: HTMLCanvasElement,
  item: Extract<AnnotationItem, { kind: 'magnifier' }>,
) {
  const r = Math.max(24, item.radius)
  const offsetDist = Math.hypot(item.x - item.srcX, item.y - item.srcY)
  const srcR = r / Math.max(1, item.zoom)
  const rimColor = item.borderColor || '#ffffff'

  ctx.save()
  if (offsetDist > 6) {
    const angle = Math.atan2(item.y - item.srcY, item.x - item.srcX)
    const startX = item.srcX + Math.cos(angle) * srcR
    const startY = item.srcY + Math.sin(angle) * srcR
    const endX = item.x - Math.cos(angle) * r
    const endY = item.y - Math.sin(angle) * r

    ctx.save()
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.85)'
    ctx.lineWidth = 1.75
    ctx.shadowColor = 'rgba(0, 0, 0, 0.45)'
    ctx.shadowBlur = 4
    ctx.beginPath()
    ctx.arc(item.srcX, item.srcY, Math.max(8, srcR), 0, Math.PI * 2)
    ctx.stroke()

    if (offsetDist > r + srcR) {
      ctx.beginPath()
      ctx.moveTo(startX, startY)
      ctx.lineTo(endX, endY)
      ctx.stroke()
    }
    ctx.restore()
  }

  // Elevation shadow behind lens.
  ctx.save()
  ctx.shadowColor = 'rgba(0, 0, 0, 0.42)'
  ctx.shadowBlur = 22
  ctx.shadowOffsetX = 0
  ctx.shadowOffsetY = 8
  ctx.fillStyle = '#111214'
  ctx.beginPath()
  ctx.arc(item.x, item.y, r, 0, Math.PI * 2)
  ctx.fill()
  ctx.restore()

  // Clipped magnified view with strictly clamped source rect (prevents WebKitGTK stretch bug).
  ctx.save()
  ctx.beginPath()
  ctx.arc(item.x, item.y, r, 0, Math.PI * 2)
  ctx.clip()
  ctx.fillStyle = '#111214'
  ctx.fillRect(item.x - r, item.y - r, r * 2, r * 2)

  const rawSx = item.srcX - srcR
  const rawSy = item.srcY - srcR
  const rawSize = srcR * 2
  const sx = Math.max(0, rawSx)
  const sy = Math.max(0, rawSy)
  const sRight = Math.min(baseCanvas.width, rawSx + rawSize)
  const sBottom = Math.min(baseCanvas.height, rawSy + rawSize)
  const sw = sRight - sx
  const sh = sBottom - sy

  if (sw > 0 && sh > 0) {
    const scale = (r * 2) / rawSize
    const dx = (item.x - r) + (sx - rawSx) * scale
    const dy = (item.y - r) + (sy - rawSy) * scale
    ctx.imageSmoothingEnabled = true
    ctx.imageSmoothingQuality = 'high'
    ctx.drawImage(baseCanvas, sx, sy, sw, sh, dx, dy, sw * scale, sh * scale)
  }
  ctx.restore()

  // Crisp double-contrast rim (works on dark and light screenshots).
  ctx.beginPath()
  ctx.arc(item.x, item.y, r, 0, Math.PI * 2)
  ctx.lineWidth = 3
  ctx.strokeStyle = rimColor
  ctx.stroke()

  ctx.beginPath()
  ctx.arc(item.x, item.y, r + 1.5, 0, Math.PI * 2)
  ctx.lineWidth = 1
  ctx.strokeStyle = 'rgba(0, 0, 0, 0.32)'
  ctx.stroke()
  ctx.restore()
}

function drawStepBadge(
  ctx: CanvasRenderingContext2D,
  item: Extract<AnnotationItem, { kind: 'step' }>,
) {
  const radius = stepRadius(item.size)
  const style = item.stepStyle ?? 'tinted'
  const isLightColor = textColorForBadge(item.color) === '#18191b'

  ctx.save()
  if (style === 'solid') {
    ctx.shadowColor = 'rgba(0, 0, 0, 0.36)'
    ctx.shadowBlur = Math.max(8, radius * 0.6)
    ctx.shadowOffsetY = Math.max(2, radius * 0.16)
    ctx.beginPath()
    ctx.arc(item.x, item.y, radius, 0, Math.PI * 2)
    ctx.fillStyle = item.color
    ctx.fill()

    ctx.shadowColor = 'transparent'
    ctx.lineWidth = Math.max(2, radius * 0.13)
    ctx.strokeStyle = isLightColor ? 'rgba(24, 25, 27, 0.38)' : 'rgba(255, 255, 255, 0.94)'
    ctx.stroke()

    drawCenteredStepNumber(ctx, item.x, item.y, radius, item.number, textColorForBadge(item.color))
  }
  else if (style === 'ring') {
    ctx.beginPath()
    ctx.arc(item.x, item.y, radius + Math.max(3, radius * 0.18), 0, Math.PI * 2)
    ctx.fillStyle = hexToRgba(item.color, 0.24)
    ctx.fill()

    ctx.shadowColor = 'rgba(0, 0, 0, 0.38)'
    ctx.shadowBlur = Math.max(8, radius * 0.6)
    ctx.shadowOffsetY = Math.max(2, radius * 0.16)
    ctx.beginPath()
    ctx.arc(item.x, item.y, radius, 0, Math.PI * 2)
    ctx.fillStyle = isLightColor ? '#17191c' : '#ffffff'
    ctx.fill()

    ctx.shadowColor = 'transparent'
    ctx.lineWidth = Math.max(2.2, radius * 0.15)
    ctx.strokeStyle = item.color
    ctx.stroke()

    drawCenteredStepNumber(ctx, item.x, item.y, radius, item.number, isLightColor ? '#f0f1f2' : '#18191b')
  }
  else {
    const surfaceBg = isLightColor
      ? mixHex('#ffffff', item.color, 0.22)
      : mixHex('#18191b', item.color, 0.32)
    const textInk = isLightColor
      ? mixHex('#18191b', item.color, 0.15)
      : mixHex('#ffffff', item.color, 0.18)

    ctx.shadowColor = 'rgba(0, 0, 0, 0.34)'
    ctx.shadowBlur = Math.max(9, radius * 0.62)
    ctx.shadowOffsetY = Math.max(2, radius * 0.16)
    ctx.beginPath()
    ctx.arc(item.x, item.y, radius, 0, Math.PI * 2)
    ctx.fillStyle = surfaceBg
    ctx.fill()

    ctx.shadowColor = 'transparent'
    ctx.save()
    ctx.beginPath()
    ctx.arc(item.x, item.y, Math.max(1, radius - 1.5), Math.PI * 1.12, Math.PI * 1.88)
    ctx.strokeStyle = isLightColor ? 'rgba(255, 255, 255, 0.7)' : 'rgba(255, 255, 255, 0.22)'
    ctx.lineWidth = 1.25
    ctx.stroke()
    ctx.restore()

    ctx.beginPath()
    ctx.arc(item.x, item.y, radius, 0, Math.PI * 2)
    ctx.lineWidth = Math.max(1.8, radius * 0.11)
    ctx.strokeStyle = item.color
    ctx.stroke()

    drawCenteredStepNumber(ctx, item.x, item.y, radius, item.number, textInk)
  }
  ctx.restore()
}

function drawCenteredStepNumber(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  radius: number,
  num: number,
  fill: string,
) {
  const label = String(num)
  const fontScale = num >= 10 ? 0.92 : 1.05
  ctx.fillStyle = fill
  ctx.font = `700 ${Math.round(radius * fontScale)}px Inter, ui-sans-serif, system-ui, sans-serif`
  ctx.textAlign = 'center'
  ctx.textBaseline = 'alphabetic'
  const metrics = ctx.measureText(label)
  const ascent = metrics.actualBoundingBoxAscent || radius * 0.72
  const descent = metrics.actualBoundingBoxDescent || 0
  ctx.fillText(label, x, y + (ascent - descent) / 2)
}

function drawVectorAnnotation(
  ctx: CanvasRenderingContext2D,
  item: AnnotationItem,
  getStrokeFn: FreehandStrokeFn | null,
  cache: EditorRendererCache,
) {
  if (item.kind === 'redact' || item.kind === 'spotlight' || item.kind === 'magnifier') return
  ctx.save()
  const itemOpacity = typeof item.opacity === 'number' && Number.isFinite(item.opacity)
    ? Math.max(0.1, Math.min(1, item.opacity))
    : 1
  if (itemOpacity < 1) {
    ctx.globalAlpha = itemOpacity
  }

  if (item.kind === 'pen' || item.kind === 'highlighter') {
    if (!getStrokeFn) {
      ctx.restore()
      return
    }
    const path = cache.getStrokePath(item, getStrokeFn)
    if (path) {
      if (item.kind === 'highlighter') {
        // Use clean translucent source-over so highlights remain visible on both dark terminals
        // and light pages (including white/amber markers) without turning dark screenshots black.
        ctx.globalAlpha = 0.36 * itemOpacity
      }
      ctx.fillStyle = item.color
      ctx.fill(path)
    }
  }
  else if (item.kind === 'rect') {
    const r = Math.min(item.cornerRadius ?? 0, item.w / 2, item.h / 2)
    ctx.beginPath()
    if (r > 0) ctx.roundRect(item.x, item.y, item.w, item.h, r)
    else ctx.rect(item.x, item.y, item.w, item.h)
    if (item.fillTint) {
      ctx.fillStyle = hexToRgba(item.color, 0.14)
      ctx.fill()
    }
    ctx.strokeStyle = item.color
    ctx.lineWidth = item.size
    ctx.lineJoin = 'round'
    if (item.dashed) ctx.setLineDash([item.size * 2.4, item.size * 1.5])
    ctx.stroke()
  }
  else if (item.kind === 'ellipse') {
    const rx = Math.max(0.5, item.w / 2)
    const ry = Math.max(0.5, item.h / 2)
    ctx.beginPath()
    ctx.ellipse(item.x + rx, item.y + ry, rx, ry, 0, 0, Math.PI * 2)
    if (item.fillTint) {
      ctx.fillStyle = hexToRgba(item.color, 0.14)
      ctx.fill()
    }
    ctx.strokeStyle = item.color
    ctx.lineWidth = item.size
    if (item.dashed) ctx.setLineDash([item.size * 2.4, item.size * 1.5])
    ctx.stroke()
  }
  else if (item.kind === 'line') {
    ctx.strokeStyle = item.color
    ctx.lineWidth = item.size
    ctx.lineCap = 'round'
    if (item.dashed) ctx.setLineDash([item.size * 2.4, item.size * 1.5])
    ctx.beginPath()
    ctx.moveTo(item.x1, item.y1)
    if (isArrowCurved(item)) {
      ctx.quadraticCurveTo(item.cx!, item.cy!, item.x2, item.y2)
    }
    else {
      ctx.lineTo(item.x2, item.y2)
    }
    ctx.stroke()
  }
  else if (item.kind === 'arrow') {
    const curved = isArrowCurved(item)
    const rawTanDist = curved ? Math.hypot(item.x2 - item.cx!, item.y2 - item.cy!) : 0
    const useCurveTangent = curved && rawTanDist >= 0.5
    const tanX = useCurveTangent ? item.cx! : item.x1
    const tanY = useCurveTangent ? item.cy! : item.y1
    const segLen = Math.hypot(item.x2 - tanX, item.y2 - tanY)
    const angle = Math.atan2(item.y2 - tanY, item.x2 - tanX)
    const shorten = Math.min(segLen, Math.max(9, item.size * 1.8))
    const endX = item.x2 - shorten * Math.cos(angle)
    const endY = item.y2 - shorten * Math.sin(angle)
    const head = computeArrowHead(tanX, tanY, item.x2, item.y2, item.size)

    ctx.strokeStyle = item.color
    ctx.fillStyle = item.color
    ctx.lineWidth = item.size
    ctx.lineCap = 'round'
    if (item.dashed) ctx.setLineDash([item.size * 2.4, item.size * 1.5])
    ctx.beginPath()
    ctx.moveTo(item.x1, item.y1)
    if (curved) {
      ctx.quadraticCurveTo(item.cx!, item.cy!, endX, endY)
    }
    else {
      ctx.lineTo(endX, endY)
    }
    ctx.stroke()

    ctx.setLineDash([])
    ctx.beginPath()
    ctx.moveTo(head[0]![0], head[0]![1])
    ctx.lineTo(head[1]![0], head[1]![1])
    ctx.lineTo(head[2]![0], head[2]![1])
    ctx.closePath()
    ctx.fill()
  }
  else if (item.kind === 'step') {
    drawStepBadge(ctx, item)
  }
  else if (item.kind === 'text' && item.text.trim()) {
    const fontSize = resolveTextFontSize(item)
    const style = getTextStyle(item.textStyle)
    const m = measureMultilineText(item.text, fontSize, item.textStyle, ctx)

    if (style.hasBacking) {
      const box = getTextBounds(item, ctx)
      const darkPill = useDarkTextPillBacking(item.color)
      ctx.save()
      ctx.shadowColor = 'rgba(0, 0, 0, 0.24)'
      ctx.shadowBlur = 10
      ctx.shadowOffsetY = 2
      ctx.fillStyle = darkPill ? 'rgba(18, 20, 24, 0.90)' : 'rgba(255, 255, 255, 0.94)'
      ctx.beginPath()
      ctx.roundRect(box.x, box.y, box.w, box.h, 6)
      ctx.fill()
      ctx.strokeStyle = darkPill ? 'rgba(255, 255, 255, 0.14)' : 'rgba(24, 25, 27, 0.12)'
      ctx.lineWidth = 1
      ctx.stroke()
      ctx.restore()
    }

    ctx.font = `${style.fontWeight} ${fontSize}px ${style.fontFamily}`
    ctx.textBaseline = 'top'
    ctx.fillStyle = item.color
    for (let i = 0; i < m.lines.length; i++) {
      ctx.fillText(m.lines[i]!, item.x, item.y + i * m.lineHeight)
    }
  }

  ctx.restore()
}

function drawHandleBox(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  size: number,
  accent: string,
  shape: 'square' | 'circle' | 'diamond' = 'square',
) {
  ctx.save()
  ctx.fillStyle = '#ffffff'
  ctx.strokeStyle = accent
  ctx.lineWidth = Math.max(1.5, size * 0.22)
  ctx.shadowColor = 'rgba(0, 0, 0, 0.28)'
  ctx.shadowBlur = size * 0.45
  ctx.beginPath()
  if (shape === 'circle') {
    ctx.arc(x, y, size * 0.52, 0, Math.PI * 2)
  }
  else if (shape === 'diamond') {
    const r = size * 0.62
    ctx.moveTo(x, y - r)
    ctx.lineTo(x + r, y)
    ctx.lineTo(x, y + r)
    ctx.lineTo(x - r, y)
    ctx.closePath()
  }
  else {
    ctx.roundRect(x - size / 2, y - size / 2, size, size, size * 0.22)
  }
  ctx.fill()
  ctx.stroke()
  ctx.restore()
}

function drawInteractiveChrome(
  ctx: CanvasRenderingContext2D,
  doc: EditorDocumentState,
  naturalW: number,
  naturalH: number,
  layout: RenderLayoutMetrics,
  overlay: InteractiveOverlayState,
) {
  const inv = 1 / Math.max(0.08, overlay.displayScale)
  const handleSize = 9 * inv
  const strokeW = 1.5 * inv
  const accent = overlay.accentColor

  ctx.save()
  ctx.translate(layout.backdropPadX - layout.cropOffsetX, layout.backdropPadY - layout.cropOffsetY)

  for (const item of doc.annotations) {
    if (!overlay.selectedIds.has(item.id) || item.id === overlay.editingTextId) continue
    ctx.save()
    ctx.strokeStyle = accent
    ctx.lineWidth = strokeW

    if (item.kind === 'rect' || item.kind === 'ellipse' || item.kind === 'redact' || item.kind === 'spotlight') {
      ctx.setLineDash([5 * inv, 3 * inv])
      ctx.strokeRect(item.x, item.y, item.w, item.h)
      ctx.setLineDash([])
      if (overlay.selectedIds.size === 1) {
        drawHandleBox(ctx, item.x, item.y, handleSize, accent)
        drawHandleBox(ctx, item.x + item.w, item.y, handleSize, accent)
        drawHandleBox(ctx, item.x, item.y + item.h, handleSize, accent)
        drawHandleBox(ctx, item.x + item.w, item.y + item.h, handleSize, accent)
      }
    }
    else if (item.kind === 'line' || item.kind === 'arrow') {
      if (overlay.selectedIds.size === 1) {
        drawHandleBox(ctx, item.x1, item.y1, handleSize, accent, 'circle')
        drawHandleBox(ctx, item.x2, item.y2, handleSize, accent, 'circle')
        const mid = getCurveMidpoint(item)
        drawHandleBox(ctx, mid.x, mid.y, handleSize * 0.92, accent, 'diamond')
      }
      else {
        const b = getItemBounds(item, ctx)
        ctx.setLineDash([5 * inv, 3 * inv])
        ctx.strokeRect(b.x, b.y, b.w, b.h)
      }
    }
    else if (item.kind === 'step') {
      const r = stepRadius(item.size)
      ctx.setLineDash([4 * inv, 3 * inv])
      ctx.beginPath()
      ctx.arc(item.x, item.y, r + 4 * inv, 0, Math.PI * 2)
      ctx.stroke()
      ctx.setLineDash([])
      if (overlay.selectedIds.size === 1) {
        drawHandleBox(ctx, item.x + r * 0.72, item.y + r * 0.72, handleSize, accent)
      }
    }
    else if (item.kind === 'magnifier') {
      ctx.setLineDash([4 * inv, 3 * inv])
      ctx.beginPath()
      ctx.arc(item.x, item.y, item.radius + 5 * inv, 0, Math.PI * 2)
      ctx.stroke()
      ctx.setLineDash([])
      if (overlay.selectedIds.size === 1) {
        drawHandleBox(ctx, item.x + item.radius * 0.72, item.y + item.radius * 0.72, handleSize, accent)
        drawHandleBox(ctx, item.srcX, item.srcY, handleSize * 0.92, accent, 'diamond')
      }
    }
    else if (item.kind === 'text') {
      const box = getTextBounds(item, ctx)
      ctx.fillStyle = hexToRgba(accent, 0.1)
      ctx.setLineDash([5 * inv, 3 * inv])
      ctx.beginPath()
      ctx.roundRect(box.x, box.y, box.w, box.h, 4 * inv)
      ctx.fill()
      ctx.stroke()
      ctx.setLineDash([])
      if (overlay.selectedIds.size === 1) {
        drawHandleBox(ctx, box.x + box.w, box.y + box.h, handleSize, accent)
      }
    }
    else {
      const b = getItemBounds(item, ctx)
      ctx.setLineDash([5 * inv, 3 * inv])
      ctx.strokeRect(b.x, b.y, b.w, b.h)
    }
    ctx.restore()
  }

  if (overlay.draftTextBox && (overlay.draftTextBox.w > 4 || overlay.draftTextBox.h > 4)) {
    ctx.save()
    ctx.fillStyle = hexToRgba(accent, 0.1)
    ctx.strokeStyle = accent
    ctx.lineWidth = strokeW
    ctx.setLineDash([5 * inv, 3 * inv])
    ctx.beginPath()
    ctx.roundRect(overlay.draftTextBox.x, overlay.draftTextBox.y, overlay.draftTextBox.w, overlay.draftTextBox.h, 4 * inv)
    ctx.fill()
    ctx.stroke()
    ctx.restore()
  }

  if (overlay.marqueeRect && (overlay.marqueeRect.w > 3 || overlay.marqueeRect.h > 3)) {
    ctx.save()
    ctx.fillStyle = hexToRgba(accent, 0.14)
    ctx.strokeStyle = accent
    ctx.lineWidth = strokeW
    ctx.beginPath()
    ctx.rect(overlay.marqueeRect.x, overlay.marqueeRect.y, overlay.marqueeRect.w, overlay.marqueeRect.h)
    ctx.fill()
    ctx.stroke()
    ctx.restore()
  }

  const cropRect = overlay.editingCrop ? (overlay.draftCrop ?? doc.crop) : null
  if (overlay.editingCrop && cropRect) {
    ctx.save()
    ctx.beginPath()
    ctx.rect(0, 0, naturalW, naturalH)
    ctx.rect(cropRect.x, cropRect.y, cropRect.w, cropRect.h)
    ctx.fillStyle = 'rgba(11, 13, 16, 0.58)'
    ctx.fill('evenodd')

    ctx.strokeStyle = 'rgba(255, 255, 255, 0.28)'
    ctx.lineWidth = 1 * inv
    for (let i = 1; i <= 2; i++) {
      const gx = cropRect.x + (cropRect.w * i) / 3
      const gy = cropRect.y + (cropRect.h * i) / 3
      ctx.beginPath()
      ctx.moveTo(gx, cropRect.y)
      ctx.lineTo(gx, cropRect.y + cropRect.h)
      ctx.moveTo(cropRect.x, gy)
      ctx.lineTo(cropRect.x + cropRect.w, gy)
      ctx.stroke()
    }

    ctx.strokeStyle = '#ffffff'
    ctx.lineWidth = 1.75 * inv
    ctx.strokeRect(cropRect.x, cropRect.y, cropRect.w, cropRect.h)

    const cx = cropRect.x + cropRect.w / 2
    const cy = cropRect.y + cropRect.h / 2
    const r = cropRect.x + cropRect.w
    const b = cropRect.y + cropRect.h
    drawHandleBox(ctx, cropRect.x, cropRect.y, handleSize, accent)
    drawHandleBox(ctx, r, cropRect.y, handleSize, accent)
    drawHandleBox(ctx, cropRect.x, b, handleSize, accent)
    drawHandleBox(ctx, r, b, handleSize, accent)
    drawHandleBox(ctx, cx, cropRect.y, handleSize * 0.85, accent)
    drawHandleBox(ctx, cx, b, handleSize * 0.85, accent)
    drawHandleBox(ctx, cropRect.x, cy, handleSize * 0.85, accent)
    drawHandleBox(ctx, r, cy, handleSize * 0.85, accent)

    const dimLabel = `${Math.round(cropRect.w)} × ${Math.round(cropRect.h)}`
    const fontPx = Math.round(11 * inv)
    ctx.font = `500 ${fontPx}px "JetBrains Mono", ui-monospace, monospace`
    const tw = ctx.measureText(dimLabel).width
    const px = 7 * inv
    const py = 4 * inv
    const pillW = tw + px * 2
    const pillH = fontPx + py * 2
    const pillX = Math.max(4 * inv, Math.min(naturalW - pillW - 4 * inv, cropRect.x))
    const pillY = cropRect.y - pillH - 6 * inv >= 4 * inv ? cropRect.y - pillH - 6 * inv : cropRect.y + 6 * inv
    ctx.fillStyle = 'rgba(23, 25, 28, 0.92)'
    ctx.beginPath()
    ctx.roundRect(pillX, pillY, pillW, pillH, 4 * inv)
    ctx.fill()
    ctx.fillStyle = '#f0f1f2'
    ctx.textBaseline = 'top'
    ctx.fillText(dimLabel, pillX + px, pillY + py)
    ctx.restore()
  }

  ctx.restore()
}

function drawEyedropperLoupe(
  ctx: CanvasRenderingContext2D,
  sampleSource: HTMLCanvasElement,
  layout: RenderLayoutMetrics,
  loupe: EyedropperLoupeState,
  displayScale: number,
) {
  const inv = 1 / Math.max(0.08, displayScale)
  const rawCx = loupe.imgX - layout.cropOffsetX + layout.backdropPadX
  const rawCy = loupe.imgY - layout.cropOffsetY + layout.backdropPadY

  const innerR = 34 * inv
  const ringW = 8 * inv
  const outerR = innerR + ringW
  const margin = 8 * inv
  const pillH = 18 * inv
  const pillGap = 5 * inv

  const cx = Math.max(outerR + margin, Math.min(layout.canvasWidth - outerR - margin, rawCx))
  const cy = Math.max(outerR + margin, Math.min(layout.canvasHeight - outerR - pillH - pillGap - margin, rawCy))

  ctx.save()

  // Soft elevation shadow behind the circular loupe.
  ctx.save()
  ctx.shadowColor = 'rgba(0, 0, 0, 0.48)'
  ctx.shadowBlur = 14 * inv
  ctx.shadowOffsetY = 4 * inv
  ctx.beginPath()
  ctx.arc(cx, cy, outerR, 0, Math.PI * 2)
  ctx.fillStyle = '#18191b'
  ctx.fill()
  ctx.restore()

  // Zoomed 9x9 pixel grid inside the inner circle.
  const gridN = 9
  const half = Math.floor(gridN / 2)
  const cell = (innerR * 2) / gridN
  const samplePx = Math.max(0, Math.min(sampleSource.width - 1, Math.round(loupe.imgX)))
  const samplePy = Math.max(0, Math.min(sampleSource.height - 1, Math.round(loupe.imgY)))

  ctx.save()
  ctx.beginPath()
  ctx.arc(cx, cy, innerR, 0, Math.PI * 2)
  ctx.clip()
  ctx.fillStyle = '#111214'
  ctx.fillRect(cx - innerR, cy - innerR, innerR * 2, innerR * 2)

  const rawSx = samplePx - half
  const rawSy = samplePy - half
  const sx = Math.max(0, rawSx)
  const sy = Math.max(0, rawSy)
  const sRight = Math.min(sampleSource.width, rawSx + gridN)
  const sBottom = Math.min(sampleSource.height, rawSy + gridN)
  const sw = sRight - sx
  const sh = sBottom - sy
  if (sw > 0 && sh > 0) {
    ctx.imageSmoothingEnabled = false
    ctx.drawImage(
      sampleSource,
      sx,
      sy,
      sw,
      sh,
      cx - innerR + (sx - rawSx) * cell,
      cy - innerR + (sy - rawSy) * cell,
      sw * cell,
      sh * cell,
    )
  }

  // Subtle pixel gridlines.
  ctx.strokeStyle = 'rgba(255, 255, 255, 0.14)'
  ctx.lineWidth = Math.max(0.5, 0.75 * inv)
  for (let i = 1; i < gridN; i++) {
    ctx.beginPath()
    ctx.moveTo(cx - innerR + i * cell, cy - innerR)
    ctx.lineTo(cx - innerR + i * cell, cy + innerR)
    ctx.moveTo(cx - innerR, cy - innerR + i * cell)
    ctx.lineTo(cx + innerR, cy - innerR + i * cell)
    ctx.stroke()
  }

  // Dual-contrast center target pixel square.
  ctx.strokeStyle = '#ffffff'
  ctx.lineWidth = 1.5 * inv
  ctx.strokeRect(cx - cell / 2, cy - cell / 2, cell, cell)
  ctx.strokeStyle = 'rgba(18, 20, 24, 0.85)'
  ctx.lineWidth = 0.75 * inv
  ctx.strokeRect(cx - cell / 2 - 1 * inv, cy - cell / 2 - 1 * inv, cell + 2 * inv, cell + 2 * inv)
  ctx.restore()

  // Split comparison ring: top half = live sampled pixel, bottom half = current active color.
  ctx.lineWidth = ringW
  ctx.beginPath()
  ctx.arc(cx, cy, innerR + ringW / 2, Math.PI, Math.PI * 2)
  ctx.strokeStyle = loupe.sampledHex
  ctx.stroke()

  ctx.beginPath()
  ctx.arc(cx, cy, innerR + ringW / 2, 0, Math.PI)
  ctx.strokeStyle = loupe.currentHex
  ctx.stroke()

  // Outer white + inner dark hairlines for contrast on both light and dark screenshots.
  ctx.lineWidth = 1.25 * inv
  ctx.strokeStyle = 'rgba(255, 255, 255, 0.88)'
  ctx.beginPath()
  ctx.arc(cx, cy, outerR, 0, Math.PI * 2)
  ctx.stroke()

  ctx.lineWidth = 1 * inv
  ctx.strokeStyle = 'rgba(0, 0, 0, 0.45)'
  ctx.beginPath()
  ctx.arc(cx, cy, innerR, 0, Math.PI * 2)
  ctx.stroke()

  // Compact hex label below the ring.
  const label = loupe.sampledHex.toUpperCase()
  const fontSize = Math.round(11 * inv)
  ctx.font = `600 ${fontSize}px "JetBrains Mono", ui-monospace, SFMono-Regular, monospace`
  const pillW = Math.max(62 * inv, ctx.measureText(label).width + 14 * inv)
  const pillX = cx - pillW / 2
  const pillY = cy + outerR + pillGap

  ctx.fillStyle = 'rgba(18, 20, 24, 0.92)'
  ctx.beginPath()
  ctx.roundRect(pillX, pillY, pillW, pillH, 4 * inv)
  ctx.fill()
  ctx.lineWidth = 1 * inv
  ctx.strokeStyle = 'rgba(255, 255, 255, 0.16)'
  ctx.stroke()

  ctx.fillStyle = '#f0f1f2'
  ctx.textAlign = 'center'
  ctx.textBaseline = 'middle'
  ctx.fillText(label, cx, pillY + pillH / 2 + 0.5 * inv)

  ctx.restore()
}

/**
 * Single rendering pipeline shared between live HiDPI canvas display and PNG/WebP/JPEG export.
 * Passing `overlay` draws zoom-invariant interactive chrome; omitting it produces clean exports.
 */
export function renderDocumentToCanvas(
  targetCanvas: HTMLCanvasElement,
  img: HTMLImageElement,
  doc: EditorDocumentState,
  getStrokeFn: FreehandStrokeFn | null,
  cache: EditorRendererCache,
  overlay?: InteractiveOverlayState,
  opaqueBackgroundColor?: string,
): RenderLayoutMetrics {
  const naturalW = img.naturalWidth
  const naturalH = img.naturalHeight
  if (naturalW <= 0 || naturalH <= 0) {
    return {
      canvasWidth: 0,
      canvasHeight: 0,
      cropOffsetX: 0,
      cropOffsetY: 0,
      contentWidth: 0,
      contentHeight: 0,
      backdropPadX: 0,
      backdropPadY: 0,
      applyCrop: false,
    }
  }

  const editingCrop = Boolean(overlay?.editingCrop)
  const layout = computeRenderLayout(naturalW, naturalH, doc.crop, doc.backdrop, editingCrop)

  if (targetCanvas.width !== layout.canvasWidth || targetCanvas.height !== layout.canvasHeight) {
    targetCanvas.width = layout.canvasWidth
    targetCanvas.height = layout.canvasHeight
  }
  const outCtx = targetCanvas.getContext('2d')
  if (!outCtx) return layout

  // Step 1: Cached redacted base + spotlighted base (zero per-frame 4K blur/pixelate/snapshot churn).
  const redactSig = redactionsSignature(doc.annotations)
  const spotSig = spotlightsSignature(doc.annotations)
  const redactedBase = cache.getRedactedBase(img, doc.annotations, redactSig)
  const redactedKey = `${img.src}|${naturalW}x${naturalH}|${redactSig}`
  const spotlightedBase = cache.getSpotlightedBase(redactedBase, redactedKey, doc.annotations, spotSig)

  const workCanvas = cache.getWorkCanvas(naturalW, naturalH)
  const ctx = workCanvas.getContext('2d')
  if (!ctx) return layout

  ctx.clearRect(0, 0, naturalW, naturalH)
  ctx.drawImage(spotlightedBase, 0, 0)

  // Magnifier lenses sample directly from cached spotlightedBase (no per-frame 4K allocation!).
  for (const item of doc.annotations) {
    if (item.kind === 'magnifier') {
      drawMagnifierItem(ctx, spotlightedBase, item)
    }
  }

  // Vector annotations (skipping text currently being edited in the inline textarea).
  for (const item of doc.annotations) {
    if (overlay?.editingTextId && item.id === overlay.editingTextId) continue
    drawVectorAnnotation(ctx, item, getStrokeFn, cache)
  }

  // Step 2: Crop + Cached Atmospheric Mesh Backdrop composition onto targetCanvas.
  outCtx.clearRect(0, 0, layout.canvasWidth, layout.canvasHeight)
  const hasBackdrop = !editingCrop && doc.backdrop.kind !== 'none'

  if (!hasBackdrop) {
    if (opaqueBackgroundColor) {
      outCtx.fillStyle = opaqueBackgroundColor
      outCtx.fillRect(0, 0, layout.canvasWidth, layout.canvasHeight)
    }
    outCtx.drawImage(
      workCanvas,
      layout.cropOffsetX,
      layout.cropOffsetY,
      layout.contentWidth,
      layout.contentHeight,
      0,
      0,
      layout.contentWidth,
      layout.contentHeight,
    )
  }
  else {
    const { canvas: backdropCanvas, isLight: isLightBackdrop } = cache.getBackdropLayer(
      redactedBase,
      layout,
      doc.backdrop,
      redactedKey,
    )
    outCtx.drawImage(backdropCanvas, 0, 0)

    const padX = layout.backdropPadX
    const padY = layout.backdropPadY
    const r = doc.backdrop.radius

    outCtx.save()
    outCtx.beginPath()
    outCtx.roundRect(padX, padY, layout.contentWidth, layout.contentHeight, r)
    outCtx.clip()
    outCtx.drawImage(
      workCanvas,
      layout.cropOffsetX,
      layout.cropOffsetY,
      layout.contentWidth,
      layout.contentHeight,
      padX,
      padY,
      layout.contentWidth,
      layout.contentHeight,
    )
    outCtx.restore()

    if (doc.backdrop.innerBorder !== false) {
      outCtx.save()
      outCtx.beginPath()
      outCtx.roundRect(padX + 0.5, padY + 0.5, layout.contentWidth - 1, layout.contentHeight - 1, r)
      outCtx.strokeStyle = isLightBackdrop ? 'rgba(24, 25, 27, 0.16)' : 'rgba(255, 255, 255, 0.20)'
      outCtx.lineWidth = 1
      outCtx.stroke()
      outCtx.restore()
    }
  }

  // Step 3: Interactive overlay chrome (never emitted on export).
  if (overlay) {
    drawInteractiveChrome(outCtx, doc, naturalW, naturalH, layout, overlay)
    if (overlay.eyedropperLoupe) {
      drawEyedropperLoupe(outCtx, redactedBase, layout, overlay.eyedropperLoupe, overlay.displayScale)
    }
  }

  return layout
}

export async function exportDocumentBytes(
  img: HTMLImageElement,
  doc: EditorDocumentState,
  getStrokeFn: FreehandStrokeFn | null,
  format: ExportImageFormat = 'png',
  quality = 0.92,
  reuseCache?: EditorRendererCache,
): Promise<{ bytes: Uint8Array, width: number, height: number, mime: string }> {
  if (img.naturalWidth <= 0 || img.naturalHeight <= 0) {
    throw new Error('Image is not loaded yet')
  }
  const exportCanvas = document.createElement('canvas')
  const cache = reuseCache ?? new EditorRendererCache()
  // JPEG does not support alpha; composite transparent screenshots onto a clean white surface.
  const opaqueBg = format === 'jpg' ? '#ffffff' : undefined
  const layout = renderDocumentToCanvas(exportCanvas, img, doc, getStrokeFn, cache, undefined, opaqueBg)
  const mime = format === 'webp' ? 'image/webp' : format === 'jpg' ? 'image/jpeg' : 'image/png'

  try {
    const blob = await new Promise<Blob>((resolve, reject) => {
      exportCanvas.toBlob(
        (b) => {
          if (b) resolve(b)
          else reject(new Error(`Could not encode annotated ${format.toUpperCase()}`))
        },
        mime,
        format === 'png' ? undefined : quality,
      )
    })
    const buf = await blob.arrayBuffer()
    return {
      bytes: new Uint8Array(buf),
      width: layout.canvasWidth,
      height: layout.canvasHeight,
      mime,
    }
  }
  finally {
    if (!reuseCache) {
      cache.clear()
    }
    releaseCanvas(exportCanvas)
  }
}

export function samplePixelColorFromImage(img: HTMLImageElement, x: number, y: number): string | null {
  const naturalW = img.naturalWidth
  const naturalH = img.naturalHeight
  if (naturalW <= 0 || naturalH <= 0) return null
  const px = Math.max(0, Math.min(naturalW - 1, Math.round(x)))
  const py = Math.max(0, Math.min(naturalH - 1, Math.round(y)))
  const c = document.createElement('canvas')
  c.width = 1
  c.height = 1
  const ctx = c.getContext('2d', { willReadFrequently: true })
  if (!ctx) return null
  ctx.drawImage(img, px, py, 1, 1, 0, 0, 1, 1)
  const d = ctx.getImageData(0, 0, 1, 1).data
  return `#${[d[0]!, d[1]!, d[2]!].map(v => v.toString(16).padStart(2, '0')).join('')}`
}
