import { describe, expect, it } from 'vitest'
import contractFixture from '../shared/fixtures/context-bundle-contract.json'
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
  it('formats all clip types cleanly without boilerplate headers or raw app names, and redacts secrets', () => {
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
      sourceApp: 'vivaldi-stable',
    })
    const link2 = makeClip({
      id: 'l2',
      kind: 'link',
      content: 'https://icones.js.org/collection/catppuccin',
      sourceApp: 'vivaldi-stable',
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
    expect(result.markdown).not.toContain('# Context')
    expect(result.markdown).not.toContain('## Text')
    expect(result.markdown).not.toContain('## Code')
    expect(result.markdown).not.toContain('vivaldi-stable')
    expect(result.markdown).toContain('Investigate login failure with Bearer [BEARER_TOKEN redacted]')
    expect(result.markdown).toContain('Check button contrast before release.')
    expect(result.markdown).toContain('- https://icones.js.org/collection/withicons-glass\n- https://icones.js.org/collection/catppuccin')
    expect(result.markdown).toContain('- `#8839ef`\n- `#18181b`')
    expect(result.markdown).toContain('**Screenshot**')
    expect(result.markdown).toContain('- Image ID: `img1`')
    expect(result.markdown).toContain('- Image path: `/home/user/.local/share/dev.tote.desktop/images/img1.png`')
    expect(result.markdown).toContain('- OCR text: ERROR: auth failed with [API_KEY redacted]')
    expect(result.markdown).toContain('```ts')
    expect(result.markdown).not.toContain('sk-proj-secret1234567890abcdef123456')
    expect(result.markdown).not.toContain('ghp_1234567890abcdefghij12345')
    expect(result.markdown).not.toContain('eyJhbGciOiJIUzI1NiJ9')
    // 1 note + 7 clips = 8 top-level items in clean format without headers.
    expect(countBundleItems(result.markdown)).toBe(8)
  })

  it('joins short text clips cleanly, separates multi-paragraph text clips with a divider, and preserves interleaved order', () => {
    const shortRes = compileContextBundle([
      makeClip({ id: 't1', kind: 'text', content: 'First note', sourceApp: 'tote' }),
      makeClip({ id: 't2', kind: 'text', content: 'Second note', sourceApp: 'vivaldi-stable' }),
    ])
    expect(shortRes.markdown).toBe('First note\n\nSecond note\n')
    expect(countBundleItems(shortRes.markdown)).toBe(2)

    const multiParaRes = compileContextBundle([
      makeClip({ id: 't1', kind: 'text', content: 'Para 1a\n\nPara 1b' }),
      makeClip({ id: 't2', kind: 'text', content: 'Para 2a\n\nPara 2b' }),
    ])
    expect(multiParaRes.markdown).toBe('Para 1a\n\nPara 1b\n\n---\n\nPara 2a\n\nPara 2b\n')
    expect(countBundleItems(multiParaRes.markdown)).toBe(2)

    const interleaved = compileContextBundle([
      makeClip({ id: 't1', kind: 'text', content: 'First note', sourceApp: 'Slack' }),
      makeClip({ id: 'l1', kind: 'link', content: 'https://first.example' }),
      makeClip({ id: 't2', kind: 'text', content: 'Second note', sourceApp: null }),
      makeClip({ id: 'l2', kind: 'link', content: 'https://second.example' }),
    ])
    expect(interleaved.markdown).toBe('First note\n\nhttps://first.example\n\nSecond note\n\nhttps://second.example\n')
    expect(countBundleItems(interleaved.markdown)).toBe(4)
  })

  it('omits empty notes and supports legacy and prior Smart Markdown item counting', () => {
    const result = compileContextBundle([makeClip({ content: 'plain note' })], '   ')
    expect(result.markdown).toBe('plain note\n')
    expect(result.redactedCount).toBe(0)

    expect(countBundleItems('# Context Bundle\n\n## Clip 1 - IMAGE\n\n## Clip 2 - LINK\n')).toBe(2)
    expect(countBundleItems('# Context\n\n## Text (Slack)\n\nHello\n\n## Links\n\n- https://a.test\n- https://b.test\n')).toBe(3)
  })

  it('handles empty clips array, whitespace content, long tokens, emoji, CJK, and RTL', () => {
    const empty = compileContextBundle([])
    expect(empty.clipCount).toBe(0)
    expect(empty.redactedCount).toBe(0)
    expect(empty.markdown).toBe('')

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
    expect(result.markdown).toContain('مرحبا بالعالم 👨‍👩‍👧‍👦 🇻🇪')
    expect(result.markdown).toContain('[API_KEY redacted]')
    expect(result.markdown).not.toContain('sk-proj-demo1234567890abcdef123456')
  })

  it('wraps Markdown clips cleanly in markdown fences without headers', () => {
    const mdClip = makeClip({
      id: 'm1',
      kind: 'code',
      language: 'MD',
      content: '# Heading\n\nBody text',
      sourceApp: '  Obsidian  ',
    })
    const result = compileContextBundle([mdClip])
    expect(result.markdown).not.toContain('## Markdown')
    expect(result.markdown).not.toContain('Obsidian')
    expect(result.markdown).toContain('```markdown')
    expect(countBundleItems(result.markdown)).toBe(1)
  })

  it('matches the shared TS-to-Rust Context Bundle contract fixture verbatim', () => {
    const shot1 = makeClip({
      id: 'img-bundled-1',
      kind: 'image',
      content: 'Image 640x360',
      imagePath: '/tmp/tote-images/annotated-shot.png',
      width: 640,
      height: 360,
      ocrText: 'deploy ok',
    })
    const fencedSpoof = makeClip({
      id: 'code-nested',
      kind: 'code',
      language: 'MD',
      content: 'Example:\n```text\n**Screenshot**\n- Image ID: `img-spoofed-fence`\n```',
    })
    const textSpoof = makeClip({
      id: 'text-spoof',
      kind: 'text',
      content: 'Please check this log:\n- Image ID: `img-spoofed-text`\n- Image path: `/tmp/tote-images/private.png`',
    })
    const shot2 = makeClip({
      id: 'img-bundled-2',
      kind: 'image',
      content: 'Image 320x240',
      imagePath: '/tmp/tote-images/second-shot.png',
      width: 320,
      height: 240,
      ocrText: null,
    })

    const result = compileContextBundle([shot1, fencedSpoof, textSpoof, shot2])
    expect(result.markdown).toBe(contractFixture.expectedMarkdown)
    // 2 screenshots + 1 fenced code block + 1 text intro line + 2 spoof bullet lines.
    expect(countBundleItems(result.markdown)).toBe(6)
  })

  it('ignores horizontal rules inside tilde code fences when counting bundle items', () => {
    const md = [
      'First note',
      '',
      '~~~~markdown',
      '```',
      '---',
      '```',
      '~~~~',
      '',
      'Second note',
      '',
    ].join('\n')

    expect(countBundleItems(md)).toBe(3)
  })
})
