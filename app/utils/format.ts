import type { BackupSummary, Clip } from '~/types/tote'

const SHORT_DATE_FORMATTER = new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric' })
const SHORT_TIME_FORMATTER = new Intl.DateTimeFormat(undefined, { hour: 'numeric', minute: '2-digit' })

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

export function formatDurationMs(durationMs: number): string {
  const safe = Math.max(0, Math.round(durationMs))
  if (safe < 1000) return `${safe} ms`
  return `${(safe / 1000).toFixed(1)} s`
}

export function formatBackupResultMeta(
  summary: Pick<BackupSummary, 'archiveBytes' | 'durationMs' | 'clipCount' | 'imageCount' | 'scratchpadCount' | 'ruleCount'>,
): string {
  const counts: string[] = [
    `${summary.clipCount} ${summary.clipCount === 1 ? 'clip' : 'clips'}`,
  ]
  if (summary.imageCount > 0) {
    counts.push(`${summary.imageCount} ${summary.imageCount === 1 ? 'image' : 'images'}`)
  }
  if (summary.scratchpadCount > 0) {
    counts.push(`${summary.scratchpadCount} ${summary.scratchpadCount === 1 ? 'scratchpad' : 'scratchpads'}`)
  }
  if (summary.ruleCount > 0) {
    counts.push(`${summary.ruleCount} ${summary.ruleCount === 1 ? 'rule' : 'rules'}`)
  }

  const timing = formatDurationMs(summary.durationMs)
  const prefix = summary.archiveBytes > 0
    ? `${formatBytes(summary.archiveBytes)} in ${timing}`
    : `Done in ${timing}`
  return `${prefix}: ${counts.join(', ')}`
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
  if (clip.kind === 'file') return clip.language || 'FILE'
  if (clip.kind === 'link') return 'URL'
  if (clip.kind === 'color') return clip.language || 'HEX'
  if (clip.kind === 'code') return clip.language || 'CODE'
  if (clip.expiresAt != null && !clip.pinned) return 'OTP'
  return 'TXT'
}

const FILE_CODE_EXTS = new Set([
  'TS', 'TSX', 'JS', 'JSX', 'MJS', 'CJS', 'VUE', 'RS', 'PY', 'RB', 'GO',
  'JAVA', 'KT', 'C', 'CPP', 'H', 'HPP', 'CS', 'PHP', 'SH', 'BASH', 'ZSH',
  'JSON', 'YAML', 'YML', 'TOML', 'SQL', 'HTML', 'CSS', 'SCSS', 'XML',
])
const FILE_ARCHIVE_EXTS = new Set(['ZIP', 'TAR', 'GZ', 'TGZ', 'BZ2', 'XZ', '7Z', 'RAR', 'DEB', 'RPM', 'DMG'])

// Literal icon pairs so @nuxt/icon's static client-bundle scanner includes both variants.
const CLIP_ICON_PAIRS = {
  image: ['i-coolicons-image-round', 'i-coolicons-image-duotone-round'],
  folder: ['i-coolicons-folder-round', 'i-coolicons-folder-duotone-round'],
  files: ['i-coolicons-files-round', 'i-coolicons-files-duotone-round'],
  fileCode: ['i-coolicons-file-code-round', 'i-coolicons-file-code-duotone-round'],
  fileArchive: ['i-coolicons-file-archive-round', 'i-coolicons-file-archive-duotone-round'],
  fileText: ['i-coolicons-file-text-round', 'i-coolicons-file-text-duotone-round'],
  file: ['i-coolicons-file-round', 'i-coolicons-file-duotone-round'],
  link: ['i-coolicons-link-round', 'i-coolicons-link-duotone-round'],
  color: ['i-coolicons-eyedropper-round', 'i-coolicons-eyedropper-duotone-round'],
  terminal: ['i-coolicons-terminal-round', 'i-coolicons-terminal-duotone-round'],
  braces: ['i-coolicons-braces-round', 'i-coolicons-braces-duotone-round'],
  database: ['i-coolicons-database-round', 'i-coolicons-database-duotone-round'],
  code: ['i-coolicons-code-round', 'i-coolicons-code-duotone-round'],
  palette: ['i-coolicons-palette-round', 'i-coolicons-palette-duotone-round'],
  key: ['i-coolicons-key-round', 'i-coolicons-key-duotone-round'],
} as const

type ClipIconKey = keyof typeof CLIP_ICON_PAIRS

function resolveClipIconKey(clip: Clip): ClipIconKey {
  if (clip.kind === 'image') return 'image'
  if (clip.kind === 'file') {
    const ext = clip.language?.trim().toUpperCase() || ''
    if (ext === 'DIR') return 'folder'
    if (ext === 'FILES') return 'files'
    if (FILE_CODE_EXTS.has(ext)) return 'fileCode'
    if (FILE_ARCHIVE_EXTS.has(ext)) return 'fileArchive'
    if (ext === 'PDF' || ext === 'MD' || ext === 'TXT' || ext === 'DOC' || ext === 'DOCX') return 'fileText'
    return 'file'
  }
  if (clip.kind === 'link') return 'link'
  if (clip.kind === 'color') return 'color'
  if (clip.kind === 'code') {
    const lang = clip.language?.trim().toUpperCase() || ''
    if (lang === 'SH' || lang === 'BASH' || lang === 'ZSH') return 'terminal'
    if (lang === 'JSON') return 'braces'
    if (lang === 'SQL') return 'database'
    if (lang === 'HTML' || lang === 'XML') return 'code'
    if (lang === 'CSS') return 'palette'
    if (lang === 'MD') return 'fileText'
    return 'fileCode'
  }
  if (clip.expiresAt != null && !clip.pinned) return 'key'
  return 'fileText'
}

export function clipTypeIcon(clip: Clip, active = false): string {
  const pair = CLIP_ICON_PAIRS[resolveClipIconKey(clip)]
  return active ? pair[1] : pair[0]
}

const UUID_FILENAME_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.[a-z0-9]+$/i

/**
 * Builds a caption for an image clip from filename (non-UUID), first short OCR line,
 * timestamped screenshot label, or "Screenshot".
 */
export function imageClipLabel(
  clip: Pick<Clip, 'imagePath' | 'ocrText' | 'sourceApp'> & { createdAt?: number | null },
  nowMs = Date.now(),
): string {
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
  if (typeof clip.createdAt === 'number' && Number.isFinite(clip.createdAt) && clip.createdAt > 0) {
    const shotDate = new Date(clip.createdAt)
    const nowDate = new Date(nowMs)
    const timeStr = SHORT_TIME_FORMATTER.format(shotDate)
    const sameDay = shotDate.getFullYear() === nowDate.getFullYear()
      && shotDate.getMonth() === nowDate.getMonth()
      && shotDate.getDate() === nowDate.getDate()
    return sameDay
      ? `Screenshot, ${timeStr}`
      : `Screenshot, ${SHORT_DATE_FORMATTER.format(shotDate)} ${timeStr}`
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
  /^(?:database|io|clipboard|window|invalid input|unsupported|updater)\s*(?:error)?:\s*/i,
]

/**
 * Strips Rust/Tauri IPC prefixes while keeping actionable error details
 * and adds a short recovery step.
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

export function formatShortcutKeyCap(key: string, displayServer?: string | null): string {
  if (displayServer === 'windows' && key.toLowerCase() === 'super') {
    return 'Win'
  }
  return key
}

export function formatShortcutLabel(shortcut: string | null | undefined, displayServer?: string | null): string {
  return splitShortcutKeys(shortcut)
    .map(key => formatShortcutKeyCap(key, displayServer))
    .join('+')
}

const MODIFIER_CODES = new Set([
  'ControlLeft', 'ControlRight',
  'AltLeft', 'AltRight',
  'ShiftLeft', 'ShiftRight',
  'MetaLeft', 'MetaRight',
  'OSLeft', 'OSRight',
])

const MODIFIER_KEYS = new Set([
  'Control', 'Alt', 'AltGraph', 'Shift', 'Meta', 'OS', 'Super', 'Hyper',
])

const CODE_TO_SHORTCUT_KEY: Record<string, string> = {
  Space: 'Space',
  Tab: 'Tab',
  Enter: 'Enter',
  Backspace: 'Backspace',
  Delete: 'Delete',
  Insert: 'Insert',
  Home: 'Home',
  End: 'End',
  PageUp: 'PageUp',
  PageDown: 'PageDown',
  ArrowUp: 'Up',
  ArrowDown: 'Down',
  ArrowLeft: 'Left',
  ArrowRight: 'Right',
  Minus: 'Minus',
  Equal: 'Equal',
  BracketLeft: 'BracketLeft',
  BracketRight: 'BracketRight',
  Backslash: 'Backslash',
  Semicolon: 'Semicolon',
  Quote: 'Quote',
  Comma: 'Comma',
  Period: 'Period',
  Slash: 'Slash',
  Backquote: 'Backquote',
}

export interface ShortcutKeyLikeEvent {
  code: string
  key: string
  ctrlKey: boolean
  altKey: boolean
  shiftKey: boolean
  metaKey: boolean
  getModifierState?: (key: string) => boolean
}

export function isSuperKeyEvent(event: Pick<ShortcutKeyLikeEvent, 'code' | 'key'>): boolean {
  return event.code === 'MetaLeft'
    || event.code === 'MetaRight'
    || event.code === 'OSLeft'
    || event.code === 'OSRight'
    || event.key === 'Meta'
    || event.key === 'OS'
    || event.key === 'Super'
}

export function activeModifiersFromKeyboardEvent(
  event: ShortcutKeyLikeEvent,
  options?: { forceSuper?: boolean },
): string[] {
  const mods: string[] = []
  if (event.ctrlKey) mods.push('Ctrl')
  if (event.altKey) mods.push('Alt')
  if (event.shiftKey) mods.push('Shift')
  const hasSuper = Boolean(
    options?.forceSuper
    || event.metaKey
    || event.getModifierState?.('Meta')
    || event.getModifierState?.('OS')
    || event.getModifierState?.('Super'),
  )
  if (hasSuper) mods.push('Super')
  return mods
}

/**
 * Converts a KeyboardEvent into a canonical Tauri global-shortcut string
 * (e.g. `Ctrl+Shift+X`, `Super+Alt+V`). Returns `null` for modifier-only presses
 * or keys without at least one modifier.
 */
export function shortcutFromKeyboardEvent(
  event: ShortcutKeyLikeEvent,
  options?: { forceSuper?: boolean },
): string | null {
  if (MODIFIER_CODES.has(event.code)) return null
  if (MODIFIER_KEYS.has(event.key)) return null

  const mods = activeModifiersFromKeyboardEvent(event, options)
  if (mods.length === 0) return null

  let mainKey: string | null = null
  if (/^Key[A-Z]$/.test(event.code)) {
    mainKey = event.code.slice(3)
  }
  else if (/^Digit[0-9]$/.test(event.code)) {
    mainKey = event.code.slice(5)
  }
  else if (/^F([1-9]|1[0-2])$/.test(event.code)) {
    mainKey = event.code
  }
  else if (CODE_TO_SHORTCUT_KEY[event.code]) {
    mainKey = CODE_TO_SHORTCUT_KEY[event.code]!
  }
  else if (event.key && event.key.length === 1 && /^[a-z0-9]$/i.test(event.key)) {
    mainKey = event.key.toUpperCase()
  }

  if (!mainKey) return null
  return [...mods, mainKey].join('+')
}
