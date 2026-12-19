import type { Clip } from '~/types/tote'
import { redactSecrets, wrapInCodeFence } from '~/utils/transforms'

export interface CompiledBundle {
  markdown: string
  clipCount: number
  redactedCount: number
}

/**
 * Compiles 1-4 selected clips and an optional note into a redacted Markdown bundle
 * ready to paste into a coding agent or expose via MCP `tote_bundle`.
 */
export function compileContextBundle(clips: Clip[], note?: string): CompiledBundle {
  const sections: string[] = ['# Context Bundle']
  let redactedCount = 0

  const trimmedNote = note?.trim()
  if (trimmedNote) {
    const redactedNote = redactSecrets(trimmedNote)
    redactedCount += redactedNote.count
    sections.push(`## Note\n\n${redactedNote.output}`)
  }

  clips.forEach((clip, index) => {
    const langUpper = clip.language?.trim().toUpperCase() || ''
    const isMarkdownClip = clip.kind === 'code' && langUpper === 'MD'
    const headingParts = [`Clip ${index + 1}`]
    if (isMarkdownClip) {
      headingParts.push('MD')
    }
    else {
      headingParts.push(clip.kind.toUpperCase())
      if (langUpper && clip.kind === 'code') {
        headingParts.push(langUpper)
      }
    }
    const sourceApp = clip.sourceApp?.trim()
    if (sourceApp) {
      headingParts.push(sourceApp)
    }

    const header = `## ${headingParts.join(' - ')}`

    if (clip.kind === 'image') {
      const lines: string[] = []
      if (clip.width && clip.height) {
        lines.push(`- Dimensions: ${clip.width}x${clip.height}`)
      }
      if (clip.imagePath && !clip.imagePath.startsWith('data:')) {
        lines.push(`- Image path: \`${clip.imagePath}\``)
      }
      else {
        lines.push('- Image: inline capture')
      }
      if (clip.ocrText?.trim()) {
        const redactedOcr = redactSecrets(clip.ocrText.trim())
        redactedCount += redactedOcr.count
        lines.push('', '### OCR text', '', redactedOcr.output)
      }
      else {
        lines.push('- OCR text: none')
      }
      sections.push(`${header}\n\n${lines.join('\n')}`)
      return
    }

    const redacted = redactSecrets(clip.content)
    redactedCount += redacted.count

    if (clip.kind === 'code') {
      sections.push(`${header}\n\n${wrapInCodeFence(redacted.output, clip.language)}`)
    }
    else if (clip.kind === 'link') {
      sections.push(`${header}\n\n<${redacted.output.trim()}>`)
    }
    else if (clip.kind === 'color') {
      sections.push(`${header}\n\n\`${redacted.output.trim()}\``)
    }
    else {
      sections.push(`${header}\n\n${redacted.output}`)
    }
  })

  return {
    markdown: `${sections.join('\n\n')}\n`,
    clipCount: clips.length,
    redactedCount,
  }
}
