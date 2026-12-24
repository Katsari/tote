import type { Clip } from '~/types/tote'
import { redactSecrets, wrapInCodeFence } from '~/utils/transforms'

export interface CompiledBundle {
  markdown: string
  clipCount: number
  redactedCount: number
}

const LANGUAGE_LABELS: Record<string, string> = {
  TS: 'TypeScript',
  TSX: 'TypeScript',
  JS: 'JavaScript',
  JSX: 'JavaScript',
  PY: 'Python',
  RS: 'Rust',
  RB: 'Ruby',
  GO: 'Go',
  SH: 'Shell',
  BASH: 'Bash',
  ZSH: 'Zsh',
  SQL: 'SQL',
  JSON: 'JSON',
  YAML: 'YAML',
  YML: 'YAML',
  TOML: 'TOML',
  HTML: 'HTML',
  CSS: 'CSS',
  SCSS: 'SCSS',
  XML: 'XML',
  MD: 'Markdown',
  VUE: 'Vue',
  JAVA: 'Java',
  KT: 'Kotlin',
  CS: 'C#',
  CPP: 'C++',
  PHP: 'PHP',
}

type GroupableKind = 'link' | 'color' | 'file'
type RichBucket = 'text' | 'markdown' | 'code' | 'image'

function isMarkdownClip(clip: Clip): boolean {
  return clip.kind === 'code' && (clip.language?.trim().toUpperCase() || '') === 'MD'
}

function isGroupableKind(kind: Clip['kind']): kind is GroupableKind {
  return kind === 'link' || kind === 'color' || kind === 'file'
}

function richBucketOf(clip: Clip): RichBucket {
  if (clip.kind === 'image') return 'image'
  if (isMarkdownClip(clip)) return 'markdown'
  if (clip.kind === 'code') return 'code'
  return 'text'
}

function formatLanguageLabel(raw?: string | null): string | null {
  const upper = raw?.trim().toUpperCase()
  if (!upper) return null
  return LANGUAGE_LABELS[upper] ?? upper
}

function formatRichHeading(
  base: string,
  indexInBucket: number,
  totalInBucket: number,
  metaParts: Array<string | null | undefined>,
): string {
  const title = totalInBucket > 1 ? `${base} ${indexInBucket}` : base
  const cleanMeta = metaParts.map(p => p?.trim()).filter((p): p is string => Boolean(p))
  return cleanMeta.length > 0 ? `## ${title} (${cleanMeta.join(', ')})` : `## ${title}`
}

const GROUP_HEADINGS: Record<GroupableKind, string> = {
  link: '## Links',
  color: '## Colors',
  file: '## Files',
}

/**
 * Compiles selected clips and an optional note into clean Smart Markdown for AI
 * agents and human readers. Adjacent links, colors, and files group into bullet
 * lists in the exact order added; rich items get plain semantic headings.
 */
export function compileContextBundle(clips: Clip[], note?: string): CompiledBundle {
  const sections: string[] = ['# Context']
  let redactedCount = 0

  const trimmedNote = note?.trim()
  if (trimmedNote) {
    const redactedNote = redactSecrets(trimmedNote)
    redactedCount += redactedNote.count
    sections.push(`## Note\n\n${redactedNote.output}`)
  }

  const bucketTotals: Record<RichBucket, number> = {
    text: 0,
    markdown: 0,
    code: 0,
    image: 0,
  }
  for (const clip of clips) {
    if (!isGroupableKind(clip.kind)) {
      bucketTotals[richBucketOf(clip)] += 1
    }
  }

  const bucketSeen: Record<RichBucket, number> = {
    text: 0,
    markdown: 0,
    code: 0,
    image: 0,
  }

  let i = 0
  while (i < clips.length) {
    const clip = clips[i]!

    if (isGroupableKind(clip.kind)) {
      const groupKind = clip.kind
      const bullets: string[] = []
      while (i < clips.length && clips[i]!.kind === groupKind) {
        const item = clips[i]!
        const redacted = redactSecrets(item.content)
        redactedCount += redacted.count
        if (groupKind === 'link') {
          bullets.push(`- ${redacted.output.trim()}`)
        }
        else if (groupKind === 'color') {
          bullets.push(`- \`${redacted.output.trim()}\``)
        }
        else {
          const paths = redacted.output
            .split(/\r?\n/)
            .map(l => l.trim())
            .filter(Boolean)
          for (const p of paths) {
            bullets.push(`- \`${p}\``)
          }
        }
        i += 1
      }
      sections.push(`${GROUP_HEADINGS[groupKind]}\n\n${bullets.join('\n')}`)
      continue
    }

    const bucket = richBucketOf(clip)
    bucketSeen[bucket] += 1
    const seq = bucketSeen[bucket]
    const total = bucketTotals[bucket]
    const sourceApp = clip.sourceApp?.trim() || null

    if (bucket === 'image') {
      const header = formatRichHeading('Screenshot', seq, total, [sourceApp])
      const lines: string[] = [`- Image ID: \`${clip.id}\``]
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
          lines.push('', '### OCR text', '', redactedOcr.output)
        }
      }
      sections.push(`${header}\n\n${lines.join('\n')}`)
      i += 1
      continue
    }

    const redacted = redactSecrets(clip.content)
    redactedCount += redacted.count

    if (bucket === 'markdown') {
      const header = formatRichHeading('Markdown', seq, total, [sourceApp])
      sections.push(`${header}\n\n${wrapInCodeFence(redacted.output, 'markdown')}`)
    }
    else if (bucket === 'code') {
      const langLabel = formatLanguageLabel(clip.language)
      const header = formatRichHeading('Code', seq, total, [langLabel, sourceApp])
      sections.push(`${header}\n\n${wrapInCodeFence(redacted.output, clip.language)}`)
    }
    else {
      const header = formatRichHeading('Text', seq, total, [sourceApp])
      sections.push(`${header}\n\n${redacted.output}`)
    }

    i += 1
  }

  return {
    markdown: `${sections.join('\n\n')}\n`,
    clipCount: clips.length,
    redactedCount,
  }
}

/** Counts logical items inside a compiled Smart Markdown or legacy Context Bundle. */
export function countBundleItems(markdown: string): number {
  const legacyMatches = markdown.match(/^## Clip \d+/gm)
  if (legacyMatches && legacyMatches.length > 0) {
    return legacyMatches.length
  }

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
