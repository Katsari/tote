import type { Clip } from '~/types/tote'
import { redactSecrets, wrapInCodeFence } from '~/utils/transforms'

export interface CompiledBundle {
  markdown: string
  clipCount: number
  redactedCount: number
}

type GroupableKind = 'link' | 'color' | 'file'

function isMarkdownClip(clip: Clip): boolean {
  return clip.kind === 'code' && (clip.language?.trim().toUpperCase() || '') === 'MD'
}

function isGroupableKind(kind: Clip['kind']): kind is GroupableKind {
  return kind === 'link' || kind === 'color' || kind === 'file'
}

interface BundleBlock {
  kind: 'note' | 'text' | 'code' | 'image' | 'group'
  content: string
  multiParagraph?: boolean
}

/**
 * Compiles selected clips and an optional note into clean, boilerplate-free Markdown.
 * Adjacent links, colors, and files group into bullet lists in the order added;
 * code stays fenced, text clips stay plain (with `---` only between multi-paragraph
 * text clips), and screenshots include their Image ID/path for MCP tools.
 */
export function compileContextBundle(clips: Clip[], note?: string): CompiledBundle {
  const blocks: BundleBlock[] = []
  let redactedCount = 0

  const trimmedNote = note?.trim()
  if (trimmedNote) {
    const redactedNote = redactSecrets(trimmedNote)
    redactedCount += redactedNote.count
    blocks.push({
      kind: 'note',
      content: redactedNote.output,
      multiParagraph: redactedNote.output.includes('\n\n'),
    })
  }

  let i = 0
  while (i < clips.length) {
    const clip = clips[i]!

    if (isGroupableKind(clip.kind)) {
      const groupKind = clip.kind
      const items: string[] = []
      while (i < clips.length && clips[i]!.kind === groupKind) {
        const item = clips[i]!
        const redacted = redactSecrets(item.content)
        redactedCount += redacted.count
        if (groupKind === 'link') {
          const clean = redacted.output.trim()
          if (clean) items.push(clean)
        }
        else if (groupKind === 'color') {
          const clean = redacted.output.trim()
          if (clean) items.push(`\`${clean}\``)
        }
        else {
          const paths = redacted.output
            .split(/\r?\n/)
            .map(l => l.trim())
            .filter(Boolean)
          for (const p of paths) {
            items.push(`\`${p}\``)
          }
        }
        i += 1
      }
      if (items.length === 1) {
        blocks.push({ kind: 'group', content: items[0]! })
      }
      else if (items.length > 1) {
        blocks.push({ kind: 'group', content: items.map(v => `- ${v}`).join('\n') })
      }
      continue
    }

    if (clip.kind === 'image') {
      const lines: string[] = ['**Screenshot**', `- Image ID: \`${clip.id}\``]
      if (clip.imagePath && !clip.imagePath.startsWith('data:')) {
        lines.push(`- Image path: \`${clip.imagePath}\``)
      }
      else {
        lines.push('- Image: inline capture')
      }
      if (clip.width && clip.height) {
        lines.push(`- Dimensions: ${clip.width}x${clip.height}`)
      }
      if (clip.ocrText?.trim()) {
        const redactedOcr = redactSecrets(clip.ocrText.trim())
        redactedCount += redactedOcr.count
        if (!redactedOcr.output.includes('\n') && redactedOcr.output.length <= 120) {
          lines.push(`- OCR text: ${redactedOcr.output}`)
        }
        else {
          lines.push('', redactedOcr.output)
        }
      }
      blocks.push({ kind: 'image', content: lines.join('\n') })
      i += 1
      continue
    }

    const redacted = redactSecrets(clip.content)
    redactedCount += redacted.count

    if (isMarkdownClip(clip)) {
      blocks.push({ kind: 'code', content: wrapInCodeFence(redacted.output, 'markdown') })
    }
    else if (clip.kind === 'code') {
      blocks.push({ kind: 'code', content: wrapInCodeFence(redacted.output, clip.language) })
    }
    else {
      const cleanText = redacted.output.trim()
      if (cleanText) {
        blocks.push({
          kind: 'text',
          content: cleanText,
          multiParagraph: cleanText.includes('\n\n'),
        })
      }
    }

    i += 1
  }

  let markdown = ''
  for (let idx = 0; idx < blocks.length; idx += 1) {
    const cur = blocks[idx]!
    if (idx > 0) {
      const prev = blocks[idx - 1]!
      const needsDivider
        = (prev.kind === 'text' && cur.kind === 'text' && (prev.multiParagraph || cur.multiParagraph))
          || (prev.kind === 'note' && cur.kind === 'text' && (prev.multiParagraph || cur.multiParagraph))
      markdown += needsDivider ? '\n\n---\n\n' : '\n\n'
    }
    markdown += cur.content
  }

  return {
    markdown: markdown ? `${markdown}\n` : '',
    clipCount: clips.length,
    redactedCount,
  }
}

/** Counts logical items inside a compiled Context Bundle (clean, Smart Markdown, or legacy). */
export function countBundleItems(markdown: string): number {
  const legacyMatches = markdown.match(/^## Clip \d+/gm)
  if (legacyMatches && legacyMatches.length > 0) {
    return legacyMatches.length
  }

  // Previous Smart Markdown format (`# Context` + `## ...` headings).
  if (/^# Context\r?\n/.test(markdown)) {
    let count = 0
    let inBulletGroup = false
    let inFence = false
    for (const rawLine of markdown.split(/\r?\n/)) {
      const line = rawLine.trim()
      if (line.startsWith('```') || line.startsWith('~~~')) {
        inFence = !inFence
        continue
      }
      if (inFence) continue
      if (line.startsWith('## ')) {
        if (line === '## Links' || line === '## Colors' || line === '## Files') {
          inBulletGroup = true
        }
        else if (line === '## Note') {
          inBulletGroup = false
        }
        else {
          inBulletGroup = false
          count += 1
        }
        continue
      }
      if (inBulletGroup && line.startsWith('- ')) {
        count += 1
      }
    }
    return count
  }

  // Clean adaptive format: fenced blocks, **Screenshot** blocks, bullet items, and text blocks.
  let count = 0
  let fenceChar = ''
  let fenceLen = 0
  let inScreenshot = false
  let inParagraph = false
  let hasDivider = false

  const matchFenceOpen = (line: string): [string, number] | null => {
    const ch = line[0]
    if (ch !== '`' && ch !== '~') return null
    let len = 0
    while (len < line.length && line[len] === ch) len += 1
    return len >= 3 ? [ch, len] : null
  }
  const isFenceClose = (line: string, ch: string, minLen: number): boolean => {
    let len = 0
    while (len < line.length && line[len] === ch) len += 1
    return len >= minLen && line.slice(len).trim() === ''
  }

  const lines = markdown.split(/\r?\n/)
  let scanChar = ''
  let scanLen = 0
  for (const rawLine of lines) {
    const line = rawLine.trim()
    if (scanLen > 0) {
      if (isFenceClose(line, scanChar, scanLen)) {
        scanChar = ''
        scanLen = 0
      }
      continue
    }
    const open = matchFenceOpen(line)
    if (open) {
      scanChar = open[0]
      scanLen = open[1]
      continue
    }
    if (line === '---') {
      hasDivider = true
      break
    }
  }

  // If `---` dividers separate multi-paragraph text blocks, count per non-empty section
  // while still counting bullet items, code fences, and screenshots individually.
  let inDividedText = false
  for (const rawLine of lines) {
    const line = rawLine.trim()
    if (fenceLen > 0) {
      if (isFenceClose(line, fenceChar, fenceLen)) {
        fenceChar = ''
        fenceLen = 0
      }
      continue
    }
    const open = matchFenceOpen(line)
    if (open) {
      fenceChar = open[0]
      fenceLen = open[1]
      inScreenshot = false
      inParagraph = false
      inDividedText = false
      count += 1
      continue
    }
    if (line === '---') {
      inScreenshot = false
      inParagraph = false
      inDividedText = false
      continue
    }
    if (line === '**Screenshot**') {
      inScreenshot = true
      inParagraph = false
      inDividedText = false
      count += 1
      continue
    }
    if (line === '') {
      inParagraph = false
      if (!inScreenshot) continue
      // A blank line inside a screenshot may precede multi-line OCR text; stop screenshot mode on next non-bullet.
      continue
    }
    if (inScreenshot && (line.startsWith('- Image ') || line.startsWith('- Dimensions:') || line.startsWith('- OCR text:'))) {
      continue
    }
    inScreenshot = false
    if (line.startsWith('- ')) {
      inParagraph = false
      inDividedText = false
      count += 1
      continue
    }
    if (hasDivider) {
      if (!inDividedText) {
        count += 1
        inDividedText = true
      }
    }
    else if (!inParagraph) {
      count += 1
      inParagraph = true
    }
  }
  return count
}
