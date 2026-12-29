import { describe, expect, it } from 'vitest'
import type { Clip } from '~/types/tote'
import { compileContextBundle, countBundleItems } from '~/utils/bundle'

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
  it('formats all clip types in Smart Markdown, groups adjacent short types in order, and redacts secrets', () => {
    const textClip = makeClip({
      id: 't1',
      kind: 'text',
      content: 'Check button contrast before release.',
      sourceApp: 'Slack',
    })
    const link1 = makeClip({
      id: 'l1',
      kind: 'link',
      content: 'https://icones.js.org/collection/withicons-glass',
      sourceApp: 'Vivaldi',
    })
    const link2 = makeClip({
      id: 'l2',
      kind: 'link',
      content: 'https://icones.js.org/collection/catppuccin',
      sourceApp: 'Vivaldi',
    })
    const color1 = makeClip({
      id: 'col1',
      kind: 'color',
      content: '#8839ef',
      sourceApp: 'Figma',
    })
    const color2 = makeClip({
      id: 'col2',
      kind: 'color',
      content: '#18181b',
      sourceApp: 'Figma',
    })
    const imageClip = makeClip({
      id: 'img1',
      kind: 'image',
      content: 'Image 640x360',
      imagePath: '/home/user/.local/share/dev.tote.desktop/images/img1.png',
      width: 640,
      height: 360,
      ocrText: 'ERROR: auth failed with ghp_1234567890abcdefghij12345',
      sourceApp: 'Vivaldi',
    })
    const codeClip = makeClip({
      id: 'c1',
      kind: 'code',
      language: 'TS',
      content: 'const key = "sk-proj-secret1234567890abcdef123456"',
      sourceApp: 'Cursor',
    })

    const result = compileContextBundle(
      [textClip, link1, link2, color1, color2, imageClip, codeClip],
      'Investigate login failure with Bearer eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxIn0.sig',
    )

    expect(result.clipCount).toBe(7)
    expect(result.redactedCount).toBeGreaterThanOrEqual(3)
    expect(result.markdown).toContain('# Context')
    expect(result.markdown).not.toContain('Clip 1')
    expect(result.markdown).toContain('## Note')
    expect(result.markdown).toContain('## Text (Slack)')
    expect(result.markdown).toContain('## Links\n\n- https://icones.js.org/collection/withicons-glass\n- https://icones.js.org/collection/catppuccin')
    expect(result.markdown).toContain('## Colors\n\n- `#8839ef`\n- `#18181b`')
    expect(result.markdown).toContain('## Screenshot (Vivaldi)')
    expect(result.markdown).toContain('- Image ID: `img1`')
    expect(result.markdown).toContain('- Image path: `/home/user/.local/share/dev.tote.desktop/images/img1.png`')
    expect(result.markdown).toContain('- OCR text: ERROR: auth failed with [API_KEY redacted]')
    expect(result.markdown).toContain('## Code (TypeScript, Cursor)')
    expect(result.markdown).toContain('```ts')
    expect(result.markdown).not.toContain('sk-proj-secret1234567890abcdef123456')
    expect(result.markdown).not.toContain('ghp_1234567890abcdefghij12345')
    expect(result.markdown).not.toContain('eyJhbGciOiJIUzI1NiJ9')
    expect(countBundleItems(result.markdown)).toBe(7)
  })

  it('numbers rich sections only when 2+ of the same type exist and preserves interleaved link order', () => {
    const res = compileContextBundle([
      makeClip({ id: 't1', kind: 'text', content: 'First note', sourceApp: 'Slack' }),
      makeClip({ id: 'l1', kind: 'link', content: 'https://first.example' }),
      makeClip({ id: 't2', kind: 'text', content: 'Second note', sourceApp: null }),
      makeClip({ id: 'l2', kind: 'link', content: 'https://second.example' }),
    ])

    expect(res.markdown).toContain('## Text 1 (Slack)')
    expect(res.markdown).toContain('## Text 2\n\nSecond note')
    expect(res.markdown.indexOf('https://first.example')).toBeLessThan(res.markdown.indexOf('Second note'))
    expect(res.markdown.indexOf('Second note')).toBeLessThan(res.markdown.indexOf('https://second.example'))
    expect(countBundleItems(res.markdown)).toBe(4)
  })

  it('omits the Note section when note is empty or whitespace and supports legacy item counting', () => {
    const result = compileContextBundle([makeClip({ content: 'plain note' })], '   ')
    expect(result.markdown).not.toContain('## Note')
    expect(result.redactedCount).toBe(0)

    expect(countBundleItems('# Context Bundle\n\n## Clip 1 - IMAGE\n\n## Clip 2 - LINK\n')).toBe(2)
  })

  it('handles empty clips array, whitespace content, long tokens, emoji, CJK, and RTL', () => {
    const empty = compileContextBundle([])
    expect(empty.clipCount).toBe(0)
    expect(empty.redactedCount).toBe(0)
    expect(empty.markdown).toContain('# Context')

    const longToken = 'z'.repeat(240)
    const result = compileContextBundle(
      [
        makeClip({ id: 'e1', content: '   \n\t  ', sourceApp: null }),
        makeClip({ id: 'e2', content: longToken, sourceApp: '日本語アプリ' }),
        makeClip({ id: 'e3', content: 'مرحبا بالعالم 👨‍👩‍👧‍👦 🇻🇪', sourceApp: 'محرر' }),
      ],
      'ملاحظة 日本語 sk-proj-demo1234567890abcdef123456',
    )

    expect(result.clipCount).toBe(3)
    expect(result.redactedCount).toBe(1)
    expect(result.markdown).toContain(longToken)
    expect(result.markdown).toContain('日本語アプリ')
    expect(result.markdown).toContain('مرحبا بالعالم 👨‍👩‍👧‍👦 🇻🇪')
    expect(result.markdown).toContain('محرر')
    expect(result.markdown).toContain('[API_KEY redacted]')
    expect(result.markdown).not.toContain('sk-proj-demo1234567890abcdef123456')
  })

  it('labels Markdown clips as Markdown and trims sourceApp', () => {
    const mdClip = makeClip({
      id: 'm1',
      kind: 'code',
      language: 'MD',
      content: '# Heading\n\nBody text',
      sourceApp: '  Obsidian  ',
    })
    const result = compileContextBundle([mdClip])
    expect(result.markdown).toContain('## Markdown (Obsidian)')
    expect(result.markdown).not.toContain('CODE - MD')
    expect(result.markdown).toContain('```markdown')
  })
})
