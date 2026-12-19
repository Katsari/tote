import type { Clip } from '~/types/tote'

const SHORT_DATE_FORMATTER = new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric' })

export function formatRelativeAge(timestampMs: number, nowMs = Date.now()): string {
  const diffSec = Math.max(0, Math.floor((nowMs - timestampMs) / 1000))
  if (diffSec < 10) return 'now'
  if (diffSec < 60) return `${diffSec}s`
  const diffMin = Math.floor(diffSec / 60)
  if (diffMin < 60) return `${diffMin}m`
  const diffHr = Math.floor(diffMin / 60)
  if (diffHr < 24) return `${diffHr}h`
  const diffDay = Math.floor(diffHr / 24)
  if (diffDay < 14) return `${diffDay}d`
  const diffWeek = Math.floor(diffDay / 7)
  if (diffWeek < 8) return `${diffWeek}w`
  return SHORT_DATE_FORMATTER.format(timestampMs)
}

export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`
  const kb = bytes / 1024
  if (kb < 1024) return `${kb.toFixed(kb >= 100 ? 0 : 1)} KB`
  const mb = kb / 1024
  return `${mb.toFixed(1)} MB`
}

export function formatExpiryRemaining(expiresAtMs: number | null, nowMs = Date.now()): string | null {
  if (expiresAtMs == null) return null
  const remainingSec = Math.max(0, Math.ceil((expiresAtMs - nowMs) / 1000))
  if (remainingSec === 0) return 'expiring'
  const min = Math.floor(remainingSec / 60)
  const sec = remainingSec % 60
  return min > 0 ? `${min}m ${sec}s` : `${sec}s`
}

export function clipTypeLabel(clip: Clip): string {
  if (clip.kind === 'image') return 'IMG'
  if (clip.kind === 'link') return 'URL'
  if (clip.kind === 'color') return clip.language || 'HEX'
  if (clip.kind === 'code') return clip.language || 'CODE'
  if (clip.expiresAt != null && !clip.pinned) return 'OTP'
  return 'TXT'
}

export function clipTypeIcon(clip: Clip): string {
  if (clip.kind === 'image') return 'i-lucide-image'
  if (clip.kind === 'link') return 'i-lucide-link-2'
  if (clip.kind === 'color') return 'i-lucide-pipette'
  if (clip.kind === 'code') {
    const lang = clip.language?.trim().toUpperCase() || ''
    if (lang === 'SH' || lang === 'BASH' || lang === 'ZSH') return 'i-lucide-terminal'
    if (lang === 'JSON') return 'i-lucide-braces'
    if (lang === 'SQL') return 'i-lucide-database'
    if (lang === 'HTML' || lang === 'XML') return 'i-lucide-code-xml'
    if (lang === 'CSS') return 'i-lucide-palette'
    if (lang === 'MD') return 'i-lucide-file-text'
    return 'i-lucide-file-code-2'
  }
  if (clip.expiresAt != null && !clip.pinned) return 'i-lucide-key-round'
  return 'i-lucide-file-text'
}

const UUID_FILENAME_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.[a-z0-9]+$/i

/**
 * Returns a clean human-readable caption for an image clip:
 * original filename when available (non-UUID), otherwise first short OCR line,
 * source app, or "Screenshot" (never raw pixel dimensions like "Image 477x234").
 */
export function imageClipLabel(clip: Pick<Clip, 'imagePath' | 'ocrText' | 'sourceApp'>): string {
  const path = clip.imagePath?.trim()
  if (path && !path.startsWith('data:') && !path.startsWith('http://') && !path.startsWith('https://')) {
    const base = path.split(/[\\/]/).pop()?.trim() ?? ''
    if (base && !UUID_FILENAME_RE.test(base)) {
      return base
    }
  }
  const ocrLine = clip.ocrText
    ?.split(/\r?\n/)
    .map(line => line.trim())
    .find(Boolean)
  if (ocrLine) {
    return ocrLine.length > 42 ? `${ocrLine.slice(0, 41)}…` : ocrLine
  }
  if (clip.sourceApp?.trim()) {
    return clip.sourceApp.trim()
  }
  return 'Screenshot'
}

export function lineCount(text: string): number {
  if (!text) return 0
  return text.split('\n').length
}

const RAW_ERROR_PREFIXES = [
  /^Error invoking ['"]?[^'":]+['"]?:\s*/i,
  /^TauriError:\s*/i,
  /^(?:TypeError|RangeError|SyntaxError|Error):\s*/i,
  /^(?:database|io|clipboard|window|invalid input)\s*(?:error)?:\s*/i,
]

/**
 * Strips raw Rust/Tauri IPC prefixes while preserving meaningful details
 * (such as shortcut conflicts, invalid JSON, or missing API keys), then pairs
 * the message with a plain recovery step.
 */
export function formatUserError(err: unknown, recovery: string): string {
  const raw = err instanceof Error ? err.message : typeof err === 'string' ? err : String(err ?? '')
  let detail = raw.trim()

  if (!detail || detail === 'undefined' || detail === 'null' || detail === '[object Object]') {
    return recovery
  }

  if (/internal state lock poisoned/i.test(detail)) {
    return `Tote hit an internal state issue. ${recovery}`
  }

  let prev = ''
  while (detail && detail !== prev) {
    prev = detail
    for (const pattern of RAW_ERROR_PREFIXES) {
      detail = detail.replace(pattern, '').trim()
    }
  }

  if (!detail) return recovery

  detail = detail.charAt(0).toUpperCase() + detail.slice(1)
  const ended = /[.!?]$/.test(detail) ? detail : `${detail}.`
  if (!recovery || ended.toLowerCase().includes(recovery.toLowerCase().replace(/\.$/, ''))) {
    return ended
  }
  return `${ended} ${recovery}`
}

export function splitShortcutKeys(shortcut: string | null | undefined): string[] {
  if (!shortcut) return ['Super', 'Alt', 'V']
  const parts = shortcut
    .split('+')
    .map(part => part.trim())
    .filter(Boolean)
  return parts.length > 0 ? parts : ['Super', 'Alt', 'V']
}
