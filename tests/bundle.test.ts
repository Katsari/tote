import { describe, expect, it } from 'vitest'
import type { Clip } from '~/types/tote'
import { compileContextBundle } from '~/utils/bundle'

function makeClip(overrides: Partial<Clip>): Clip {
  return {
    id: 'clip-1',
    kind: 'text',
    content: 'hello',
    preview: 'hello',
    language: null,
    imagePath: null,
    width: null,
    height: null,
    byteSize: 5,
    ocrText: null,
    sourceApp: 'Ghostty',
    contentHash: 'hash',
    pinned: false,
    collection: null,
    mcpShared: false,
    expiresAt: null,
    createdAt: 1000,
    updatedAt: 1000,
    ...overrides,
  }
}

describe('compileContextBundle', () => {
  it('wraps code in fences, formats images with OCR, and redacts secrets', () => {
    const codeClip = makeClip({
      id: 'c1',
      kind: 'code',
      language: 'TS',
      content: 'const key = "sk-proj-secret1234567890abcdef123456"',
      sourceApp: 'Cursor',
    })
    const imageClip = makeClip({
      id: 'c2',
      kind: 'image',
      content: 'Image 640x360',
      imagePath: '/home/user/.local/share/dev.tote.desktop/images/c2.png',
      width: 640,
      height: 360,
      ocrText: 'ERROR: auth failed for ops@example.com',
      sourceApp: 'Ghostty',
    })
    const linkClip = makeClip({
      id: 'c3',
      kind: 'link',
      content: 'https://example.com/docs',
      sourceApp: 'Firefox',
    })
    const colorClip = makeClip({
      id: 'c4',
      kind: 'color',
      content: '#d97706',
      sourceApp: 'Figma',
    })

    const result = compileContextBundle(
      [codeClip, imageClip, linkClip, colorClip],
      'Investigate login failure with Bearer eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxIn0.sig',
    )

    expect(result.clipCount).toBe(4)
    expect(result.redactedCount).toBeGreaterThanOrEqual(3)
    expect(result.markdown).toContain('# Context Bundle')
    expect(result.markdown).toContain('## Note')
    expect(result.markdown).toContain('## Clip 1 - CODE - TS - Cursor')
    expect(result.markdown).not.toContain('·')
    expect(result.markdown).toContain('```ts')
    expect(result.markdown).toContain('/home/user/.local/share/dev.tote.desktop/images/c2.png')
    expect(result.markdown).toContain('### OCR text')
    expect(result.markdown).toContain('<https://example.com/docs>')
    expect(result.markdown).toContain('`#d97706`')
    expect(result.markdown).not.toContain('sk-proj-secret1234567890abcdef123456')
    expect(result.markdown).not.toContain('ops@example.com')
    expect(result.markdown).not.toContain('eyJhbGciOiJIUzI1NiJ9')
  })

  it('omits the Note section when note is empty or whitespace', () => {
    const result = compileContextBundle([makeClip({ content: 'plain note' })], '   ')
    expect(result.markdown).not.toContain('## Note')
    expect(result.redactedCount).toBe(0)
  })

  it('handles empty clips array, whitespace content, long tokens, emoji, CJK, and RTL', () => {
    const empty = compileContextBundle([])
    expect(empty.clipCount).toBe(0)
    expect(empty.redactedCount).toBe(0)
    expect(empty.markdown).toContain('# Context Bundle')

    const longToken = 'z'.repeat(240)
    const result = compileContextBundle(
      [
        makeClip({ id: 'e1', content: '   \n\t  ', sourceApp: null }),
        makeClip({ id: 'e2', content: longToken, sourceApp: '日本語アプリ' }),
        makeClip({ id: 'e3', content: 'مرحبا بالعالم 👨‍👩‍👧‍👦 🇻🇪', sourceApp: 'محرر' }),
      ],
      'ملاحظة 日本語 ops@example.com',
    )

    expect(result.clipCount).toBe(3)
    expect(result.redactedCount).toBe(1)
    expect(result.markdown).toContain(longToken)
    expect(result.markdown).toContain('日本語アプリ')
    expect(result.markdown).toContain('مرحبا بالعالم 👨‍👩‍👧‍👦 🇻🇪')
    expect(result.markdown).toContain('محرر')
    expect(result.markdown).toContain('[EMAIL redacted]')
    expect(result.markdown).not.toContain('ops@example.com')
  })

  it('labels Markdown clips as MD instead of CODE - MD and trims sourceApp', () => {
    const mdClip = makeClip({
      id: 'm1',
      kind: 'code',
      language: 'MD',
      content: '# Heading\n\nBody text',
      sourceApp: '  Obsidian  ',
    })
    const result = compileContextBundle([mdClip])
    expect(result.markdown).toContain('## Clip 1 - MD - Obsidian')
    expect(result.markdown).not.toContain('CODE - MD')
    expect(result.markdown).toContain('```markdown')
  })
})
