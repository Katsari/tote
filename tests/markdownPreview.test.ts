import { describe, expect, it } from 'vitest'
import { normalizeTaskListMarkdown } from '../app/utils/markdownPreview'

describe('normalizeTaskListMarkdown', () => {
  it('replaces checked and unchecked GFM task-list items with checkbox glyphs and hard breaks', () => {
    const input = [
      '- [x] Ship release',
      '- [X] Tag commit',
      '- [ ] Update notes',
    ].join('\n')

    expect(normalizeTaskListMarkdown(input)).toBe([
      '☑ Ship release  ',
      '☑ Tag commit  ',
      '☐ Update notes',
    ].join('\n'))
  })

  it('keeps regular unordered and ordered lists untouched', () => {
    const input = [
      '- First item',
      '* Second item',
      '+ Third item',
      '1. Numbered item',
    ].join('\n')

    expect(normalizeTaskListMarkdown(input)).toBe(input)
  })

  it('separates mixed task items and regular list items so bullets stay intact', () => {
    const input = [
      '- [x] Done task',
      '- [ ] Open task',
      '- Regular bullet',
      '- [ ] Trailing task',
    ].join('\n')

    expect(normalizeTaskListMarkdown(input)).toBe([
      '☑ Done task  ',
      '☐ Open task',
      '',
      '- Regular bullet',
      '',
      '☐ Trailing task',
    ].join('\n'))
  })

  it('preserves inline markdown inside task items', () => {
    const input = '- [x] Review `ToteMarkdownPreview.vue` and **verify** [docs](https://example.com)'
    expect(normalizeTaskListMarkdown(input)).toBe(
      '☑ Review `ToteMarkdownPreview.vue` and **verify** [docs](https://example.com)',
    )
  })

  it('preserves nesting indentation and blockquote prefixes', () => {
    const input = [
      '- [x] Parent task',
      '  - [ ] Nested task',
      '> - [x] Quoted task',
    ].join('\n')

    expect(normalizeTaskListMarkdown(input)).toBe([
      '☑ Parent task  ',
      '\u00a0\u00a0☐ Nested task  ',
      '> ☑ Quoted task',
    ].join('\n'))
  })

  it('does not rewrite task-list syntax inside fenced code blocks', () => {
    const input = [
      '```markdown',
      '- [x] Example checked',
      '- [ ] Example unchecked',
      '```',
      '',
      '- [ ] Real task',
    ].join('\n')

    expect(normalizeTaskListMarkdown(input)).toBe([
      '```markdown',
      '- [x] Example checked',
      '- [ ] Example unchecked',
      '```',
      '',
      '☐ Real task',
    ].join('\n'))
  })

  it('handles tilde fences, alternate list markers, and empty task items', () => {
    const input = [
      '~~~md',
      '- [ ] Inside tilde fence',
      '~~~',
      '* [x] Star task',
      '+ [ ]',
    ].join('\n')

    expect(normalizeTaskListMarkdown(input)).toBe([
      '~~~md',
      '- [ ] Inside tilde fence',
      '~~~',
      '☑ Star task  ',
      '☐',
    ].join('\n'))
  })
})
