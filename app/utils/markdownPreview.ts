const FENCE_OPEN_RE = /^[ ]{0,3}(`{3,}|~{3,})/
const TASK_LIST_LINE_RE = /^((?:>[ \t]*)*)([ \t]*)[-+*][ \t]+\[([ xX])\](?:[ \t]+(.*)|[ \t]*)$/
const REGULAR_LIST_LINE_RE = /^((?:>[ \t]*)*)([ \t]*)(?:[-+*]|\d+[.)])[ \t]+/

interface OpenFence {
  char: '`' | '~'
  length: number
}

function getIndentPrefix(indent: string): string {
  const expanded = indent.replace(/\t/g, '  ')
  const spaces = expanded.length
  return spaces > 0 ? '\u00a0'.repeat(spaces) : ''
}

function isClosingFence(line: string, fence: OpenFence): boolean {
  const trimmed = line.replace(/^[ ]{0,3}/, '')
  if (!trimmed.startsWith(fence.char)) return false
  let count = 0
  while (count < trimmed.length && trimmed[count] === fence.char) {
    count += 1
  }
  return count >= fence.length && trimmed.slice(count).trim() === ''
}

/**
 * Normalizes GFM task-list items (`- [x]`, `- [ ]`) before passing Markdown to
 * Nuxt UI's `UEditor`. Without TipTap's optional TaskList/TaskItem extensions,
 * `@tiptap/markdown` drops the `checkbox` token and calls
 * `ensureLeadingParagraph()`, which produces an empty `<p></p>` bullet line
 * above each task item's text.
 *
 * Rewriting task-list items to explicit checkbox glyphs preserves checked and
 * unchecked state, inline formatting, nesting, and standard bullet lists while
 * leaving fenced code blocks untouched.
 */
export function normalizeTaskListMarkdown(markdown: string): string {
  if (!markdown || !/\[[ xX]\]/.test(markdown)) return markdown

  const lines = markdown.split(/\r?\n/)
  const output: string[] = []
  let openFence: OpenFence | null = null
  let prevKind: 'task' | 'list' | 'other' = 'other'
  let changed = false

  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i]!

    if (openFence) {
      output.push(line)
      if (isClosingFence(line, openFence)) {
        openFence = null
      }
      prevKind = 'other'
      continue
    }

    const fenceMatch = line.match(FENCE_OPEN_RE)
    if (fenceMatch) {
      const marker = fenceMatch[1]!
      openFence = { char: marker[0] as '`' | '~', length: marker.length }
      output.push(line)
      prevKind = 'other'
      continue
    }

    const taskMatch = line.match(TASK_LIST_LINE_RE)
    if (taskMatch) {
      changed = true
      const quotePrefix = taskMatch[1] ?? ''
      const indent = getIndentPrefix(taskMatch[2] ?? '')
      const checked = taskMatch[3]?.toLowerCase() === 'x'
      const text = taskMatch[4] ?? ''
      const glyph = checked ? '☑' : '☐'
      const formatted = text ? `${quotePrefix}${indent}${glyph} ${text}` : `${quotePrefix}${indent}${glyph}`

      if (prevKind === 'list') {
        output.push('')
      }

      // Add a hard break when the previous line was also a task item so
      // consecutive task items stay on separate lines instead of collapsing.
      if (prevKind === 'task' && output.length > 0) {
        output[output.length - 1] = `${output[output.length - 1]}  `
      }

      output.push(formatted)
      prevKind = 'task'
      continue
    }

    const isRegularList = REGULAR_LIST_LINE_RE.test(line)
    if (isRegularList) {
      if (prevKind === 'task') {
        output.push('')
      }
      output.push(line)
      prevKind = 'list'
      continue
    }

    output.push(line)
    prevKind = 'other'
  }

  return changed ? output.join('\n') : markdown
}
