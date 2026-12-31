import { describe, expect, it } from 'vitest'
import {
  BACKDROP_GRADIENTS,
  BACKDROP_SOLID_SWATCHES,
  DEFAULT_BACKDROP,
  EDITOR_COLOR_PRESETS,
  type AnnotationItem,
  clampBackdropPadding,
  clampCropRect,
  clampOpacity,
  clampTextFontSize,
  computeArrowHead,
  computeBackdropCanvasSize,
  constrainLineToAngle,
  constrainRectToAspect,
  constrainRectToSquare,
  controlPointFromMidpoint,
  createEmptyDocument,
  createHistory,
  duplicateItem,
  enhanceBlurredBackdropRgba,
  extractAutoBackdropFromImageData,
  getBackdropGradient,
  getCurveMidpoint,
  hitTestAnnotations,
  isLightHex,
  nextStepNumber,
  normalizeRect,
  parseEditorState,
  parseHexRgb,
  pushHistory,
  redoHistory,
  renumberStepsAfterDelete,
  resolveTextFontSize,
  rgbToHsl,
  sampleEdgeColorFromImageData,
  serializeEditorState,
  strokePointsToSvgPath,
  textColorForBadge,
  translateItem,
  undoHistory,
  useDarkTextPillBacking,
} from '~/utils/imageEditor'

describe('imageEditor helpers', () => {
  it('normalizes drag rectangles regardless of direction', () => {
    expect(normalizeRect(100, 80, 20, 10)).toEqual({ x: 20, y: 10, w: 80, h: 70 })
  })

  it('clamps crop rectangles within image bounds and rejects tiny crops', () => {
    expect(clampCropRect({ x: -10, y: 5, w: 500, h: 400 }, 200, 150)).toEqual({
      x: 0,
      y: 5,
      w: 200,
      h: 145,
    })
    expect(clampCropRect({ x: 10, y: 10, w: 3, h: 40 }, 200, 150)).toBeNull()
    expect(clampCropRect({ x: Number.NaN, y: 0, w: 100, h: 100 }, 200, 150)).toBeNull()
    expect(clampCropRect({ x: 0, y: 0, w: Number.POSITIVE_INFINITY, h: 100 }, 200, 150)).toBeNull()
  })

  it('auto-increments and auto-renumbers step badges cleanly', () => {
    const items: AnnotationItem[] = [
      { id: '1', kind: 'step', color: '#ef4444', size: 6, x: 10, y: 10, number: 1, stepStyle: 'tinted' },
      { id: '2', kind: 'step', color: '#ef4444', size: 6, x: 20, y: 20, number: 2, stepStyle: 'tinted' },
      { id: '3', kind: 'step', color: '#ef4444', size: 6, x: 30, y: 30, number: 3, stepStyle: 'tinted' },
    ]
    expect(nextStepNumber(items)).toBe(4)
    expect(nextStepNumber([], 5)).toBe(5)

    const remaining = renumberStepsAfterDelete(
      items.filter(it => it.id !== '2'),
      [2],
    )
    expect(remaining.map(it => it.kind === 'step' ? it.number : 0)).toEqual([1, 2])
    expect(nextStepNumber(remaining)).toBe(3)
  })

  it('builds closed SVG paths and arrowhead vertices', () => {
    const d = strokePointsToSvgPath([
      [0, 0],
      [10, 0],
      [10, 10],
    ])
    expect(d.startsWith('M 0.0 0.0')).toBe(true)
    expect(d.endsWith('Z')).toBe(true)

    const head = computeArrowHead(0, 0, 100, 0, 6)
    expect(head).toHaveLength(3)
    expect(head[0]).toEqual([100, 0])
    expect(head[1]![0]).toBeLessThan(100)
    expect(head[2]![0]).toBeLessThan(100)
  })

  it('computes curved arrow midpoints and quadratic control points', () => {
    const ctrl = controlPointFromMidpoint(0, 0, 100, 0, 50, 40)
    expect(ctrl).toEqual({ cx: 50, cy: 80 })
    const arrow: AnnotationItem = {
      id: 'a1',
      kind: 'arrow',
      color: '#a985e6',
      size: 6,
      x1: 0,
      y1: 0,
      x2: 100,
      y2: 0,
      cx: ctrl.cx,
      cy: ctrl.cy,
    }
    expect(getCurveMidpoint(arrow)).toEqual({ x: 50, y: 40 })
  })

  it('chooses readable contrast text for light and dark badge colors and WCAG pill backing', () => {
    expect(textColorForBadge('#ffffff')).toBe('#18191b')
    expect(textColorForBadge('#18191b')).toBe('#ffffff')
    expect(textColorForBadge('#a985e6')).toBe('#ffffff')

    // Medium saturation presets (Mauve, Emerald, Sky Blue) need dark pill backing for >= 4.5:1 WCAG AA contrast.
    expect(useDarkTextPillBacking('#a985e6')).toBe(true)
    expect(useDarkTextPillBacking('#10b981')).toBe(true)
    expect(useDarkTextPillBacking('#0ea5e9')).toBe(true)
    expect(useDarkTextPillBacking('#ffffff')).toBe(true)
    expect(useDarkTextPillBacking('#18191b')).toBe(false)
  })

  it('uses 8 studio atmospheric mesh presets and 6 solid swatches with clean IDs', () => {
    expect(EDITOR_COLOR_PRESETS).not.toContain('#295244')
    expect(EDITOR_COLOR_PRESETS[0]).toBe('#a985e6')
    expect(BACKDROP_GRADIENTS).toHaveLength(8)
    expect(BACKDROP_GRADIENTS.map(g => g.id)).toEqual([
      'mauve',
      'graphite',
      'linen',
      'ocean',
      'sunset',
      'emerald',
      'berry',
      'frost',
    ])
    for (const preset of BACKDROP_GRADIENTS) {
      expect(preset.blooms.length).toBeGreaterThanOrEqual(3)
      expect(preset.css).toContain('radial-gradient')
    }
    expect(BACKDROP_SOLID_SWATCHES).toHaveLength(6)
    expect(isLightHex('#f2efe9')).toBe(true)
    expect(isLightHex('#1e222a')).toBe(false)
  })

  it('clamps and resolves explicit, fallback, and NaN text font sizes', () => {
    expect(clampTextFontSize(4)).toBe(12)
    expect(clampTextFontSize(200)).toBe(96)
    expect(clampTextFontSize(Number.NaN)).toBe(24)
    expect(resolveTextFontSize({ size: 6, fontSize: 32 })).toBe(32)
    expect(resolveTextFontSize({ size: 6 })).toBe(20)
    expect(resolveTextFontSize({ size: Number.NaN })).toBe(20)
  })

  it('snaps lines to 45-degree increments and constrains rectangles to squares and aspect ratios symmetrically', () => {
    const horizontal = constrainLineToAngle(0, 0, 100, 12)
    expect(Math.round(horizontal.x2)).toBe(101)
    expect(Math.round(horizontal.y2)).toBe(0)

    const diagonal = constrainLineToAngle(0, 0, 80, 74)
    expect(Math.abs(diagonal.x2 - diagonal.y2)).toBeLessThan(0.01)

    expect(constrainRectToSquare(50, 50, 110, 80)).toEqual({ x: 50, y: 50, w: 60, h: 60 })
    const r169 = constrainRectToAspect(0, 0, 160, 120, 16 / 9)
    expect(Math.round(r169.w)).toBe(160)
    expect(Math.round(r169.h)).toBe(90)
    // Pure vertical drag should also drive width symmetrically instead of collapsing to 0.
    const vert169 = constrainRectToAspect(100, 100, 100, 190, 16 / 9, { w: 400, h: 400 })
    expect(Math.round(vert169.h)).toBe(90)
    expect(Math.round(vert169.w)).toBe(160)
  })

  it('computes backdrop padded dimensions including 16:9 and 4:3 framing', () => {
    expect(computeBackdropCanvasSize(800, 600, DEFAULT_BACKDROP)).toEqual({
      width: 800,
      height: 600,
      padX: 0,
      padY: 0,
      pad: 0,
    })
    const gradientBackdrop = { ...DEFAULT_BACKDROP, kind: 'gradient' as const, padding: 64 as const }
    expect(computeBackdropCanvasSize(800, 600, gradientBackdrop)).toEqual({
      width: 928,
      height: 728,
      padX: 64,
      padY: 64,
      pad: 64,
    })
    const framed169 = computeBackdropCanvasSize(600, 600, { ...gradientBackdrop, frameRatio: '16:9' })
    expect(Math.abs(framed169.width / framed169.height - 16 / 9)).toBeLessThan(0.01)
    const framed43 = computeBackdropCanvasSize(900, 400, { ...gradientBackdrop, frameRatio: '4:3' })
    expect(Math.abs(framed43.width / framed43.height - 4 / 3)).toBeLessThan(0.01)
    expect(clampBackdropPadding(8)).toBe(16)
    expect(clampBackdropPadding(120)).toBe(120)
    expect(clampBackdropPadding(400)).toBe(180)
    expect(clampBackdropPadding(Number.NaN)).toBe(64)
    expect(getBackdropGradient('unknown').id).toBe(BACKDROP_GRADIENTS[0]!.id)
  })

  it('hit-tests in paint z-order so vectors beat spotlights and redactions drawn underneath', () => {
    const items: AnnotationItem[] = [
      { id: 'arrow-early', kind: 'arrow', color: '#a985e6', size: 6, x1: 100, y1: 100, x2: 200, y2: 100 },
      { id: 'spot-later', kind: 'spotlight', x: 80, y: 80, w: 140, h: 60, shape: 'rect', dimOpacity: 0.56 },
      { id: 'pen1', kind: 'pen', color: '#ef4444', size: 4, points: [[10, 10, 0.5], [50, 10, 0.5], [90, 10, 0.5]] },
      { id: 'oval1', kind: 'ellipse', color: '#0ea5e9', size: 6, x: 100, y: 200, w: 80, h: 60, fillTint: true },
      { id: 'mag1', kind: 'magnifier', srcX: 220, srcY: 220, x: 260, y: 240, radius: 36, zoom: 2 },
    ]
    // Even though spotlight was created later, vectors paint above spotlights so clicking the arrow selects it.
    expect(hitTestAnnotations(items, 150, 100, 8)?.id).toBe('arrow-early')
    expect(hitTestAnnotations(items, 50, 12, 8)?.id).toBe('pen1')
    expect(hitTestAnnotations(items, 140, 230, 6)?.id).toBe('oval1')
    expect(hitTestAnnotations(items, 260, 240, 4)?.id).toBe('mag1')
    expect(hitTestAnnotations(items, 400, 400, 6)).toBeNull()
  })

  it('translates freehand strokes and arrows uniformly without squashing at canvas edges', () => {
    const pen: AnnotationItem = {
      id: 'p1',
      kind: 'pen',
      color: '#a985e6',
      size: 6,
      points: [[10, 20, 0.5], [30, 40, 0.5]],
    }
    const moved = translateItem(pen, 15, -5, 500, 500)
    expect(moved.kind === 'pen' && moved.points[0]).toEqual([25, 15, 0.5])

    // Dragging past left edge should stop the whole stroke intact (width 20 preserved).
    const clamped = translateItem(pen, -50, 0, 500, 500)
    expect(clamped.kind === 'pen' && clamped.points[0]?.[0]).toBe(0)
    expect(clamped.kind === 'pen' && clamped.points[1]?.[0]).toBe(20)

    const dup = duplicateItem(pen, 12, 500, 500, 2, 'p2')
    expect(dup.id).toBe('p2')
    expect(dup.kind === 'pen' && dup.points[0]).toEqual([22, 32, 0.5])
  })

  it('supports true snapshot undo/redo across moves, deletes, crops, and serialization round-trip', () => {
    const doc0 = createEmptyDocument()
    const pen: AnnotationItem = {
      id: 'p1',
      kind: 'pen',
      color: '#a985e6',
      size: 6,
      points: [[10, 10, 0.5], [40, 40, 0.5]],
    }
    let h = createHistory(doc0)
    h = pushHistory(h, { ...doc0, annotations: [pen] })
    const movedPen = translateItem(pen, 20, 10, 400, 400)
    h = pushHistory(h, { ...h.present, annotations: [movedPen] })
    // Delete item
    h = pushHistory(h, { ...h.present, annotations: [] })
    expect(h.present.annotations).toHaveLength(0)

    // First undo restores deleted pen at moved position
    h = undoHistory(h)
    expect(h.present.annotations).toHaveLength(1)
    expect(h.present.annotations[0]?.kind === 'pen' && h.present.annotations[0].points[0]).toEqual([30, 20, 0.5])

    // Second undo restores pre-move position
    h = undoHistory(h)
    expect(h.present.annotations[0]?.kind === 'pen' && h.present.annotations[0].points[0]).toEqual([10, 10, 0.5])

    // Redo moves forward again
    h = redoHistory(h)
    expect(h.present.annotations[0]?.kind === 'pen' && h.present.annotations[0].points[0]).toEqual([30, 20, 0.5])

    // Serialization round-trip & legacy pixelate upgrade
    const json = serializeEditorState({ ...h.present, crop: { x: 10, y: 10, w: 120, h: 80 } })
    const restored = parseEditorState(json)
    expect(restored.annotations).toHaveLength(1)
    expect(restored.crop).toEqual({ x: 10, y: 10, w: 120, h: 80 })

    const legacy = parseEditorState(JSON.stringify({
      annotations: [{ id: 'old1', kind: 'pixelate', x: 5, y: 6, w: 50, h: 20, blockSize: 12 }],
    }))
    expect(legacy.annotations[0]).toEqual({
      id: 'old1',
      kind: 'redact',
      x: 5,
      y: 6,
      w: 50,
      h: 20,
      mode: 'pixelate',
      strength: 12,
    })

    // Corrupted/malformed items and invalid backdrop settings are safely dropped/sanitized.
    const corrupted = parseEditorState(JSON.stringify({
      annotations: [
        { id: 'bad-pen', kind: 'pen', color: '#fff', size: 4, points: 'not-an-array' },
        { id: 'bad-rect', kind: 'rect', color: '#fff', size: 4, x: 'oops', y: 0, w: 10, h: 10 },
        { id: 'good-step', kind: 'step', color: '#a985e6', size: 6, x: 20, y: 30, number: 1, stepStyle: 'tinted' },
      ],
      backdrop: { kind: 'gradient', gradientId: 'ocean', padding: 120, radius: 20, shadow: 'deep', frameRatio: '4:3', grain: false },
    }))
    expect(corrupted.annotations).toHaveLength(1)
    expect(corrupted.annotations[0]?.id).toBe('good-step')
    expect(corrupted.backdrop.padding).toBe(120)
    expect(corrupted.backdrop.frameRatio).toBe('4:3')
    expect(corrupted.backdrop.grain).toBe(false)

    // Opacity clamps cleanly and omits 100% default on parse.
    expect(clampOpacity(0.02)).toBe(0.1)
    expect(clampOpacity(0.65)).toBe(0.65)
    expect(clampOpacity(1.4)).toBe(1)
    expect(clampOpacity(Number.NaN)).toBe(1)
    const withOpacity = parseEditorState(JSON.stringify({
      annotations: [
        { id: 'r1', kind: 'rect', color: '#a985e6', size: 4, opacity: 0.45, x: 0, y: 0, w: 40, h: 30 },
        { id: 'r2', kind: 'rect', color: '#a985e6', size: 4, opacity: 1, x: 0, y: 0, w: 40, h: 30 },
      ],
    }))
    expect(withOpacity.annotations[0]?.kind === 'rect' && withOpacity.annotations[0].opacity).toBe(0.45)
    expect(withOpacity.annotations[1]?.kind === 'rect' && withOpacity.annotations[1].opacity).toBeUndefined()
  })

  it('samples average edge color from image pixel buffers', () => {
    // 2x2 solid #204060 image
    const data = new Uint8ClampedArray([
      32, 64, 96, 255,
      32, 64, 96, 255,
      32, 64, 96, 255,
      32, 64, 96, 255,
    ])
    expect(sampleEdgeColorFromImageData(data, 2, 2)).toBe('#204060')
  })

  it('extracts interior chromatic accents for Auto backdrops and contrasts monochrome edges', () => {
    // 16x16 dark charcoal screenshot (#141416) with a Mauve (#a985e6) center block.
    const w = 16
    const h = 16
    const data = new Uint8ClampedArray(w * h * 4)
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const idx = (y * w + x) * 4
        const isCenter = x >= 5 && x <= 10 && y >= 5 && y <= 10
        data[idx] = isCenter ? 0xA9 : 0x14
        data[idx + 1] = isCenter ? 0x85 : 0x14
        data[idx + 2] = isCenter ? 0xE6 : 0x16
        data[idx + 3] = 255
      }
    }
    const autoPalette = extractAutoBackdropFromImageData(data, w, h)
    expect(autoPalette.blooms).toHaveLength(4)
    const primaryRgb = parseHexRgb(autoPalette.blooms[0]!.color)!
    const primaryHsl = rgbToHsl(primaryRgb.r, primaryRgb.g, primaryRgb.b)
    // Primary bloom should carry the purple/mauve hue (~262 deg) with strong saturation and lifted lightness.
    expect(primaryHsl.h).toBeGreaterThan(240)
    expect(primaryHsl.h).toBeLessThan(285)
    expect(primaryHsl.s).toBeGreaterThan(0.55)
    expect(primaryHsl.l).toBeGreaterThan(0.6)

    // Monochrome dark screenshot flips to a light high-contrast studio mesh.
    const monoDark = new Uint8ClampedArray(16 * 16 * 4)
    for (let i = 0; i < monoDark.length; i += 4) {
      monoDark[i] = 20; monoDark[i + 1] = 20; monoDark[i + 2] = 22; monoDark[i + 3] = 255
    }
    expect(extractAutoBackdropFromImageData(monoDark, 16, 16).isLight).toBe(true)

    // Monochrome light screenshot flips to a dark high-contrast studio mesh.
    const monoLight = new Uint8ClampedArray(16 * 16 * 4)
    for (let i = 0; i < monoLight.length; i += 4) {
      monoLight[i] = 248; monoLight[i + 1] = 248; monoLight[i + 2] = 246; monoLight[i + 3] = 255
    }
    expect(extractAutoBackdropFromImageData(monoLight, 16, 16).isLight).toBe(false)
  })

  it('enhances blurred backdrop saturation and avoids muddy darkening on bright screenshots', () => {
    // Dark blurred buffer with faint purple tint should lift luminance and boost purple chroma.
    const darkBuf = new Uint8ClampedArray([24, 18, 36, 255, 24, 18, 36, 255])
    const darkRes = enhanceBlurredBackdropRgba(darkBuf)
    expect(darkRes.isLight).toBe(false)
    expect(darkBuf[2]!).toBeGreaterThan(45)
    expect(darkBuf[2]! - darkBuf[1]!).toBeGreaterThan(18)

    // Light blurred buffer should remain bright and report isLight = true.
    const lightBuf = new Uint8ClampedArray([235, 232, 244, 255, 235, 232, 244, 255])
    const lightRes = enhanceBlurredBackdropRgba(lightBuf)
    expect(lightRes.isLight).toBe(true)
    expect(lightBuf[0]!).toBeGreaterThan(220)
  })
})
