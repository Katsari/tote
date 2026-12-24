import { describe, expect, it } from 'vitest'
import {
  DEFAULT_BACKDROP,
  clampCropRect,
  clampTextFontSize,
  computeArrowHead,
  computeBackdropCanvasSize,
  constrainLineToAngle,
  constrainRectToSquare,
  getBackdropGradient,
  nextStepNumber,
  normalizeRect,
  resolveTextFontSize,
  strokePointsToSvgPath,
  textColorForBadge,
} from '~/utils/imageEditor'

describe('imageEditor helpers', () => {
  it('normalizes drag rectangles regardless of direction', () => {
    expect(normalizeRect(100, 80, 40, 20)).toEqual({ x: 40, y: 20, w: 60, h: 60 })
  })

  it('clamps crop rectangles within image bounds and rejects tiny crops', () => {
    expect(clampCropRect({ x: -10, y: 5, w: 200, h: 150 }, 160, 120)).toEqual({
      x: 0,
      y: 5,
      w: 160,
      h: 115,
    })
    expect(clampCropRect({ x: 10, y: 10, w: 4, h: 4 }, 160, 120)).toBeNull()
  })

  it('auto-increments step numbers from existing step badges', () => {
    expect(nextStepNumber([])).toBe(1)
    expect(
      nextStepNumber([
        { id: '1', kind: 'step', color: '#ef4444', size: 6, x: 10, y: 10, number: 1 },
        { id: '2', kind: 'step', color: '#ef4444', size: 6, x: 40, y: 40, number: 3 },
      ]),
    ).toBe(4)
  })

  it('builds closed SVG paths and arrowhead vertices', () => {
    const path = strokePointsToSvgPath([
      [0, 0],
      [10, 0],
      [10, 10],
    ])
    expect(path.startsWith('M 0.0 0.0')).toBe(true)
    expect(path.endsWith('Z')).toBe(true)

    const head = computeArrowHead(0, 0, 100, 0, 6)
    expect(head).toHaveLength(3)
    expect(head[0]).toEqual([100, 0])
  })

  it('chooses readable contrast text for light and dark badge colors', () => {
    expect(textColorForBadge('#295244')).toBe('#ffffff')
    expect(textColorForBadge('#ffffff')).toBe('#1b211f')
  })

  it('clamps and resolves explicit or fallback text font sizes', () => {
    expect(clampTextFontSize(4)).toBe(12)
    expect(clampTextFontSize(200)).toBe(96)
    expect(resolveTextFontSize({ size: 6, fontSize: 32 })).toBe(32)
    expect(resolveTextFontSize({ size: 6 })).toBe(20)
  })

  it('snaps lines to 45-degree increments and rectangles to squares under Shift', () => {
    const horiz = constrainLineToAngle(0, 0, 100, 8)
    expect(Math.round(horiz.y2)).toBe(0)
    expect(Math.round(horiz.x2)).toBe(100)

    const diag = constrainLineToAngle(0, 0, 70, 68)
    expect(Math.round(diag.x2)).toBe(Math.round(diag.y2))

    const sq = constrainRectToSquare(10, 20, 60, 45)
    expect(sq).toEqual({ x: 10, y: 20, w: 50, h: 50 })
  })

  it('computes backdrop padded dimensions and resolves gradient presets', () => {
    expect(computeBackdropCanvasSize(400, 300, DEFAULT_BACKDROP)).toEqual({
      width: 400,
      height: 300,
      pad: 0,
    })
    expect(computeBackdropCanvasSize(400, 300, { ...DEFAULT_BACKDROP, kind: 'gradient', padding: 64 })).toEqual({
      width: 528,
      height: 428,
      pad: 64,
    })
    expect(getBackdropGradient('pine').id).toBe('pine')
    expect(getBackdropGradient('unknown').id).toBe('pine')
  })
})
