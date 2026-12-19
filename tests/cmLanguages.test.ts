import { describe, expect, it } from 'vitest'
import { hasMarkdownSyntax, normalizeEditorLang } from '~/utils/cmLanguages'

describe('normalizeEditorLang', () => {
  it('maps short and full language tags case-insensitively', () => {
    expect(normalizeEditorLang('JSON')).toBe('json')
    expect(normalizeEditorLang('ts')).toBe('typescript')
    expect(normalizeEditorLang('py')).toBe('python')
    expect(normalizeEditorLang('rb')).toBe('ruby')
    expect(normalizeEditorLang('bash')).toBe('shell')
    expect(normalizeEditorLang('rs')).toBe('rust')
    expect(normalizeEditorLang('yml')).toBe('yaml')
    expect(normalizeEditorLang('MD')).toBe('markdown')
    expect(normalizeEditorLang('unknown-lang')).toBeNull()
    expect(normalizeEditorLang(null)).toBeNull()
  })
})

describe('hasMarkdownSyntax', () => {
  it('distinguishes explicit Markdown from plain prose', () => {
    expect(hasMarkdownSyntax('')).toBe(false)
    expect(hasMarkdownSyntax('Just a quick note about tomorrow.')).toBe(false)
    expect(hasMarkdownSyntax('# Title\n\nBody text')).toBe(true)
    expect(hasMarkdownSyntax('- First item\n- Second item')).toBe(true)
    expect(hasMarkdownSyntax('Use **bold** or `code`.')).toBe(true)
    expect(hasMarkdownSyntax('See [Tote](https://tote.dev).')).toBe(true)
    expect(hasMarkdownSyntax('> Quoted line')).toBe(true)
    expect(hasMarkdownSyntax('```ts\nconst x = 1\n```')).toBe(true)
  })
})
