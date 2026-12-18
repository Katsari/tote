import { describe, expect, it } from 'vitest'
import { getColorSurfaceContrast, parseColorFormats } from '~/utils/colors'

describe('parseColorFormats', () => {
  it('parses short and full hex values', () => {
    expect(parseColorFormats('#fff')).toEqual({
      hex: '#ffffff',
      rgb: 'rgb(255, 255, 255)',
      hsl: 'hsl(0, 0%, 100%)',
    })
    expect(parseColorFormats('#d97706')).toEqual({
      hex: '#d97706',
      rgb: 'rgb(217, 119, 6)',
      hsl: 'hsl(32, 95%, 44%)',
    })
  })

  it('parses rgb() and returns null for invalid input', () => {
    expect(parseColorFormats('rgb(0, 0, 0)')?.hex).toBe('#000000')
    expect(parseColorFormats('not-a-color')).toBeNull()
  })
})

describe('getColorSurfaceContrast', () => {
  it('rates white as AAA on Warm Obsidian and Fail on Warm Paper', () => {
    const result = getColorSurfaceContrast('#ffffff')
    expect(result).not.toBeNull()
    expect(result!.obsidian.grade).toBe('AAA')
    expect(result!.obsidian.ratio).toBeGreaterThan(15)
    expect(result!.paper.grade).toBe('Fail')
    expect(result!.paper.ratio).toBeLessThan(1.5)
  })

  it('rates black as Fail on Warm Obsidian and AAA on Warm Paper', () => {
    const result = getColorSurfaceContrast('#000000')
    expect(result).not.toBeNull()
    expect(result!.obsidian.grade).toBe('Fail')
    expect(result!.paper.grade).toBe('AAA')
    expect(result!.paper.ratio).toBeGreaterThan(18)
  })

  it('formats contrast ratios with one decimal place and :1 suffix', () => {
    const result = getColorSurfaceContrast('#d97706')
    expect(result).not.toBeNull()
    expect(result!.obsidian.formatted).toMatch(/^\d+\.\d:1$/)
    expect(result!.paper.formatted).toMatch(/^\d+\.\d:1$/)
    expect(result!.obsidian.grade).toBe('AA')
    expect(result!.paper.grade).toBe('Fail')
  })

  it('returns null for unsupported color inputs', () => {
    expect(getColorSurfaceContrast('invalid')).toBeNull()
  })
})
