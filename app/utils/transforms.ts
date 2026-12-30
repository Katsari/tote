import type TurndownService from 'turndown'
import { redactEvent, resolveRedactConfig } from 'evlog/toolkit'
import rawRedactionRules from '../../shared/redaction-rules.json'
import type { RedactionResult, TransformEntry, TransformId, TransformOptions } from '~/types/tote'

const TRACKING_PARAMS = new Set([
  'fbclid',
  'gclid',
  'dclid',
  'gbraid',
  'wbraid',
  'msclkid',
  'mc_cid',
  'mc_eid',
  'igshid',
  'ref',
  'ref_src',
  'si',
  'spm',
  'yclid',
  '_hsenc',
  '_hsmi',
  'mkt_tok',
])

interface SkipCondition {
  group: number
  prefixes?: string[]
}

interface RawRedactionRule {
  category: string
  pattern: string
  flags: string
  replacement: string
  skipIfGroup?: SkipCondition
}

interface CompiledRedactionRule {
  category: string
  pattern: RegExp
  replacement: string
  skipGroup?: number
  skipPrefixes: string[]
}

const REDACTION_RULES: CompiledRedactionRule[] = (rawRedactionRules as RawRedactionRule[]).map(rule => ({
  category: rule.category,
  pattern: new RegExp(rule.pattern, rule.flags),
  replacement: rule.replacement,
  skipGroup: rule.skipIfGroup?.group,
  skipPrefixes: rule.skipIfGroup?.prefixes ?? [],
}))

// Keep evlog focused on payment identifiers (Luhn credit cards, IBANs) so
// shared/redaction-rules.json remains the single source of truth for secrets.
const EVLOG_REDACT_CONFIG = resolveRedactConfig({
  builtins: ['creditCard', 'iban'],
  replacement: '[SECRET redacted]',
})

const NATURAL_COLLATOR = new Intl.Collator(undefined, {
  numeric: true,
  sensitivity: 'base',
})
const UTF8_DECODER = new TextDecoder('utf-8', { fatal: false })

/**
 * Redacts credentials using `shared/redaction-rules.json` (shared 1:1 with
 * `tote-core/src/redact.rs`) plus `evlog`'s payment identifier pass.
 */
export function redactSecrets(input: string): RedactionResult {
  let output = input
  let count = 0
  const categories = new Set<string>()

  for (const rule of REDACTION_RULES) {
    rule.pattern.lastIndex = 0
    output = output.replace(rule.pattern, (...args: unknown[]) => {
      const match = String(args[0])
      const groups = args.slice(1, -2).map(v => (v === undefined ? '' : String(v)))
      if (rule.skipGroup !== undefined) {
        const val = groups[rule.skipGroup - 1] ?? ''
        if (rule.skipPrefixes.some(p => val.startsWith(p))) {
          return match
        }
      }
      const replacement = rule.replacement.replace(
        /\$(\d+)/g,
        (_, idx: string) => groups[Number(idx) - 1] ?? '',
      )
      if (replacement !== match) {
        count += 1
        categories.add(rule.category)
      }
      return replacement
    })
  }

  if (EVLOG_REDACT_CONFIG) {
    const evResult = redactEvent({ text: output }, EVLOG_REDACT_CONFIG)
    if (typeof evResult.text === 'string' && evResult.text !== output) {
      output = evResult.text
      count += 1
      categories.add('PAYMENT')
    }
  }

  return {
    output,
    count,
    categories: Array.from(categories),
  }
}

const REDACTION_CATEGORY_LABELS: Record<string, string> = {
  PRIVATE_KEY: 'private key',
  BEARER_TOKEN: 'bearer token',
  BASIC_AUTH: 'Basic auth',
  JWT: 'JWT',
  API_KEY: 'API key',
  URL_PASSWORD: 'URL password',
  SECRET: 'secret',
  PAYMENT: 'payment info',
}

export function formatRedactionSummary(count: number, categories: string[]): string {
  if (count === 0) return 'No secrets found'
  const noun = count === 1 ? 'item' : 'items'
  const uniqueCats = Array.from(new Set(categories)).map(cat => REDACTION_CATEGORY_LABELS[cat] ?? cat)
  return uniqueCats.length > 0
    ? `Masked ${count} ${noun}: ${uniqueCats.join(', ')}`
    : `Masked ${count} ${noun}`
}

export function prettyJson(input: string): string {
  const parsed = JSON.parse(input) as unknown
  return JSON.stringify(parsed, null, 2)
}

export function stripAnsi(input: string): string {
  if (!input.includes('\u001B') && !input.includes('\u009B')) return input
  // Matches CSI, OSC, and single-char ANSI escape sequences.
  // eslint-disable-next-line no-control-regex
  return input.replace(/[\u001B\u009B][[\]()#;?]*(?:(?:(?:(?:;[-a-zA-Z\d/#&.:=?%@~_]+)*|[a-zA-Z\d]+(?:;[-a-zA-Z\d/#&.:=?%@~_]*)*)?\u0007)|(?:(?:\d{1,4}(?:;\d{0,4})*)?[\dA-PR-TZcf-nq-uy=><~]))/g, '')
}

const WRAP_COLUMN_HINT = 60
const SHELL_COMMAND_PREFIX_RE = /^(?:\$\s+|sudo\s+|apt(?:-get)?\s+|dpkg\s+|git\s+|gh\s+|docker\s+|podman\s+|kubectl\s+|cargo\s+|rustc\s+|pnpm\s+|npm\s+|yarn\s+|bun\s+|npx\s+|uv\s+|pip3?\s+|python3?\s+|ssh\s+|scp\s+|rsync\s+|curl\s+|wget\s+|tar\s+|chmod\s+|chown\s+|systemctl\s+|journalctl\s+|brew\s+|pacman\s+|dnf\s+|nix\s+|make\s+|cmake\s+|go\s+|rg\s+|fd\s+|find\s+|grep\s+|sed\s+|awk\s+|cat\s+|cp\s+|mv\s+|rm\s+|mkdir\s+|cd\s+|\.\/|\/[a-z])/i
const CODE_STATEMENT_PREFIX_RE = /^\s*(?:import|export|function|class|interface|type|const|let|var|def|fn|pub|struct|enum|impl|if|else|elif|for|while|switch|case|return|try|catch|except|finally)\b/
const YAML_KEY_LINE_RE = /^\s*[A-Za-z0-9_.-]+:(?:\s|$)/
const LIST_ITEM_PREFIX_RE = /^(?:\d+[.)]|[-*+•◦○●▪▸▹‣⁃])\s+/
const HEADING_OR_QUOTE_PREFIX_RE = /^(?:#{1,6}\s+|>\s?)/
const HORIZONTAL_RULE_RE = /^(?:---+|\*\*\*+|___+|[─━═┄┈]{3,})$/
const FENCE_DELIMITER_RE = /^(?:`{3,}|~{3,})/

function isShellLineContinuation(prevRaw: string): boolean {
  return /(?:^|\s)\\$/.test(prevRaw)
}

function startsNewBlockLine(trimmed: string): boolean {
  return (
    LIST_ITEM_PREFIX_RE.test(trimmed)
    || HEADING_OR_QUOTE_PREFIX_RE.test(trimmed)
    || HORIZONTAL_RULE_RE.test(trimmed)
  )
}

function endsOwnBlockLine(trimmed: string): boolean {
  return /^#{1,6}\s+/.test(trimmed) || HORIZONTAL_RULE_RE.test(trimmed)
}

function isMidTokenBreak(prevRaw: string, nextTrimmed: string): boolean {
  const prevTrimmed = prevRaw.trim()
  if (!prevTrimmed || !nextTrimmed) return false
  if (isShellLineContinuation(prevRaw)) return false
  if (startsNewBlockLine(nextTrimmed)) return false

  if (/[/=~_]$/.test(prevTrimmed)) return true
  if (/\S-$/.test(prevTrimmed)) return true

  const lastToken = prevTrimmed.split(/\s+/).pop() ?? ''
  if (/\S\.$/.test(prevTrimmed) && /^[a-z0-9]/.test(nextTrimmed)) {
    const looksIdentifierOrPath = !prevTrimmed.includes(' ')
      || /[/_:=]/.test(lastToken)
      || /\.\S+\.$/.test(lastToken)
    if (looksIdentifierOrPath) return true
  }

  if (prevRaw.length >= WRAP_COLUMN_HINT) {
    if (/^https?:\/\//i.test(lastToken) && nextTrimmed.startsWith('/')) return true
    const startsNewArg = /^(?:\/|\.\.?\/|-)/.test(nextTrimmed)
    if (!startsNewArg && /[/=]/.test(lastToken) && /^[a-z0-9._]/i.test(nextTrimmed)) return true
    if (/[a-z0-9]$/i.test(prevTrimmed) && /^[a-z0-9]{1,4}$/.test(nextTrimmed)) return true
  }

  return false
}

function looksCommandLike(line: string): boolean {
  const trimmed = line.trim()
  return SHELL_COMMAND_PREFIX_RE.test(trimmed) || /\s(?:--[a-z0-9-]|\||&&)/i.test(trimmed)
}

function dedentCommonMargin(lines: string[]): string[] {
  let minIndent = Number.POSITIVE_INFINITY
  for (const line of lines) {
    if (line.trim().length === 0) continue
    const match = /^[ \t]*/.exec(line)
    const indent = match ? match[0].length : 0
    if (indent < minIndent) minIndent = indent
  }
  if (!Number.isFinite(minIndent) || minIndent === 0) return lines
  return lines.map(line => (line.trim().length === 0 ? '' : line.slice(minIndent)))
}

/**
 * Rejoins terminal-wrapped lines, strips ANSI escapes, and preserves blank-line
 * paragraph breaks, list items, headings, blockquotes, and fenced code blocks.
 */
export function fixWrappedLines(input: string): string {
  const rawLines = stripAnsi(input)
    .replace(/\r\n/g, '\n')
    .split('\n')
    .map(line => line.replace(/[ \t]+$/, ''))

  let start = 0
  let end = rawLines.length
  while (start < end && rawLines[start]!.trim().length === 0) start += 1
  while (end > start && rawLines[end - 1]!.trim().length === 0) end -= 1
  if (start >= end) return ''

  const trimmedLines = rawLines.slice(start, end)
  const out: string[] = []
  let fenceMarker: string | null = null
  let block: string[] = []

  const flushBlock = () => {
    if (block.length === 0) return
    const dedented = dedentCommonMargin(block)
    block = []
    let activeLine: string | null = null
    let prevRaw = ''

    const flushActive = () => {
      if (activeLine !== null) {
        out.push(activeLine)
        activeLine = null
        prevRaw = ''
      }
    }

    for (const line of dedented) {
      const trimmed = line.trim()
      if (activeLine === null) {
        activeLine = startsNewBlockLine(trimmed) ? line : trimmed
        prevRaw = line
        continue
      }

      if (isShellLineContinuation(prevRaw)) {
        activeLine = `${activeLine.replace(/\s*\\$/, '')} ${trimmed}`
        prevRaw = line
        continue
      }

      if (startsNewBlockLine(trimmed) || endsOwnBlockLine(prevRaw.trim())) {
        flushActive()
        activeLine = startsNewBlockLine(trimmed) ? line : trimmed
        prevRaw = line
        continue
      }

      if (isMidTokenBreak(prevRaw, trimmed)) {
        activeLine += trimmed
      }
      else {
        activeLine += ` ${trimmed}`
      }
      prevRaw = line
    }

    flushActive()
  }

  let pendingBlank = false

  for (const line of trimmedLines) {
    const trimmed = line.trim()

    if (fenceMarker !== null) {
      out.push(line)
      if (trimmed.startsWith(fenceMarker) && trimmed.slice(fenceMarker.length).trim().length === 0) {
        fenceMarker = null
      }
      continue
    }

    if (trimmed.length === 0) {
      flushBlock()
      if (out.length > 0) pendingBlank = true
      continue
    }

    const fenceMatch = FENCE_DELIMITER_RE.exec(trimmed)
    if (fenceMatch) {
      flushBlock()
      if (pendingBlank) {
        out.push('')
        pendingBlank = false
      }
      fenceMarker = fenceMatch[0]![0]!.repeat(3)
      out.push(line)
      continue
    }

    if (pendingBlank) {
      out.push('')
      pendingBlank = false
    }

    block.push(line)
  }

  flushBlock()
  return out.join('\n')
}

/**
 * Returns true when multi-line text looks terminal-wrapped rather than
 * normal prose, JSON, YAML, or indented code.
 */
export function looksWrappedTerminalText(input: string): boolean {
  const cleaned = stripAnsi(input).replace(/\r\n/g, '\n').trim()
  if (!cleaned || !cleaned.includes('\n')) return false

  if (
    (cleaned.startsWith('{') && cleaned.endsWith('}'))
    || (cleaned.startsWith('[') && cleaned.endsWith(']'))
  ) {
    return false
  }

  const allLines = cleaned
    .split('\n')
    .map(line => line.replace(/[ \t]+$/, ''))
  const nonEmpty = allLines.filter(line => line.trim().length > 0)
  if (nonEmpty.length < 2) return false

  if (nonEmpty.some(line => CODE_STATEMENT_PREFIX_RE.test(line))) return false
  if (nonEmpty.some(line => /[{};]$/.test(line))) return false
  if (nonEmpty.filter(line => YAML_KEY_LINE_RE.test(line)).length >= 2) return false

  for (const paragraph of cleaned.split(/\n[ \t]*\n+/)) {
    const lines = paragraph
      .split('\n')
      .map(line => line.replace(/[ \t]+$/, ''))
      .filter(line => line.trim().length > 0)

    for (let i = 0; i < lines.length - 1; i += 1) {
      const prev = lines[i]!
      const next = lines[i + 1]!
      const nextTrimmed = next.trim()

      if (isShellLineContinuation(prev) || isMidTokenBreak(prev, nextTrimmed)) return true
      if (startsNewBlockLine(nextTrimmed)) continue

      const isIndented = /^[ \t]{2,}\S/.test(next)
      if (isIndented && !/[:{([\],;]$/.test(prev)) {
        if (prev.length >= WRAP_COLUMN_HINT || looksCommandLike(prev)) return true
      }
    }
  }

  return false
}

export function stripTrackingParams(input: string): string {
  return input.replace(/https?:\/\/[^\s"'<>()]+/gi, (rawMatch) => {
    const trailingMatch = rawMatch.match(/[.,;:!?]+$/)
    const trailing = trailingMatch ? trailingMatch[0] : ''
    const rawUrl = trailing ? rawMatch.slice(0, -trailing.length) : rawMatch
    try {
      const url = new URL(rawUrl)
      const toDelete: string[] = []
      for (const key of url.searchParams.keys()) {
        const lower = key.toLowerCase()
        if (lower.startsWith('utm_') || TRACKING_PARAMS.has(lower)) {
          toDelete.push(key)
        }
      }
      if (toDelete.length === 0) return rawMatch
      for (const key of toDelete) {
        url.searchParams.delete(key)
      }
      return `${url.toString()}${trailing}`
    }
    catch {
      return rawMatch
    }
  })
}

const BASE64_BODY_RE = /^[A-Za-z0-9+/_-]+={0,2}$/

/**
 * Decodes standard or URL-safe Base64 (including unpadded JWT payload segments)
 * as UTF-8 text.
 */
export function decodeBase64(input: string): string {
  const compact = input.trim().replace(/\s+/g, '')
  if (!compact || !BASE64_BODY_RE.test(compact)) {
    throw new Error('Clip is not valid Base64.')
  }
  const standard = compact.replace(/-/g, '+').replace(/_/g, '/')
  const unpadded = standard.replace(/=+$/, '')
  const padLen = standard.length - unpadded.length
  if (!unpadded || padLen > 2 || unpadded.length % 4 === 1) {
    throw new Error('Clip is not valid Base64.')
  }
  const remainder = unpadded.length % 4
  const padded = remainder === 0 ? unpadded : unpadded + '='.repeat(4 - remainder)
  let binary: string
  try {
    binary = atob(padded)
  }
  catch {
    throw new Error('Clip is not valid Base64.')
  }
  const bytes = new Uint8Array(binary.length)
  for (let i = 0; i < binary.length; i += 1) {
    bytes[i] = binary.charCodeAt(i)
  }
  return UTF8_DECODER.decode(bytes)
}

export function decodeUrl(input: string): string {
  const trimmed = input.trim()
  if (!trimmed) return ''
  try {
    return decodeURIComponent(trimmed)
  }
  catch {
    throw new Error('Clip contains invalid percent-encoding.')
  }
}

/**
 * Trims lines, drops blank lines, removes duplicates, and sorts naturally
 * (numeric + case-insensitive) so `item2` comes before `item10`.
 */
export function sortAndDedupeLines(input: string): string {
  const seen = new Set<string>()
  const unique: string[] = []
  for (const rawLine of input.split(/\r?\n/)) {
    const line = rawLine.trim()
    if (!line || seen.has(line)) continue
    seen.add(line)
    unique.push(line)
  }
  return unique.sort((a, b) => NATURAL_COLLATOR.compare(a, b)).join('\n')
}

const LANG_FENCE_MAP: Record<string, string> = {
  TS: 'ts',
  RS: 'rust',
  PY: 'python',
  SQL: 'sql',
  JSON: 'json',
  SH: 'bash',
  CSS: 'css',
  HTML: 'html',
  MD: 'markdown',
}

export function wrapInCodeFence(input: string, language?: string | null): string {
  const normalized = input.replace(/\r\n?/g, '\n').replace(/\n$/, '')
  const tag = language ? (LANG_FENCE_MAP[language.toUpperCase()] ?? language.toLowerCase()) : ''
  let fence = '```'
  if (normalized.includes('```')) {
    let maxTildes = 0
    for (const m of normalized.matchAll(/~+/g)) {
      if (m[0].length > maxTildes) maxTildes = m[0].length
    }
    fence = '~'.repeat(Math.max(4, maxTildes + 1))
  }
  return `${fence}${tag}\n${normalized}\n${fence}`
}

type TurndownCtor = new (options?: TurndownService.Options) => TurndownService

let turndownServicePromise: Promise<TurndownService> | null = null

const HTML_ATTRS = '(?:\\s+[a-zA-Z_:][\\w:.-]*(?:\\s*=\\s*(?:"[^"]*"|\'[^\']*\'|[^\\s"\'=<>`]+))?)*\\s*\\/?>'
const MULTI_CHAR_HTML_TAG_RE = new RegExp(
  `<!doctype\\s+html\\b|<\\/?(?:abbr|address|article|aside|blockquote|body|br|caption|cite|code|col|colgroup|dd|del|details|dfn|div|dl|dt|em|figcaption|figure|footer|h[1-6]|head|header|hr|html|img|ins|kbd|li|main|mark|nav|ol|pre|samp|section|small|span|strong|sub|summary|sup|table|tbody|td|tfoot|th|thead|time|tr|ul|var)(?=${HTML_ATTRS.replace('\\s*\\/?>', '')}|[\\s/>])${HTML_ATTRS}`,
  'i',
)
const SINGLE_CHAR_HTML_CLOSE_RE = /<\/(?:a|b|i|p|q|s|u)\s*>/i
const SINGLE_CHAR_HTML_OPEN_WITH_ATTR_RE = new RegExp(
  `<(?:a|b|i|p|q|s|u)\\s+[a-zA-Z_:][\\w:.-]*\\s*=\\s*(?:"[^"]*"|'[^']*'|[^\\s"'=<>` + '`' + `]+)${HTML_ATTRS}`,
  'i',
)
const DANGEROUS_HTML_BLOCKS_RE = /<(script|style|noscript|template|title)\b[^>]*>[\s\S]*?<\/\1>/gi
const JOPLIN_WRAPPER_OPEN_RE = /<div\s+class="joplin-table-wrapper">/gi
const DIV_TAG_RE = /<\/?div(?:\s[^>]*)?>/gi

function unwrapJoplinTableWrappers(markdown: string): string {
  if (!markdown.includes('joplin-table-wrapper')) return markdown
  let out = ''
  let cursor = 0
  JOPLIN_WRAPPER_OPEN_RE.lastIndex = 0
  let match: RegExpExecArray | null
  while ((match = JOPLIN_WRAPPER_OPEN_RE.exec(markdown)) !== null) {
    const openStart = match.index
    const contentStart = openStart + match[0].length
    DIV_TAG_RE.lastIndex = contentStart
    let depth = 1
    let closeStart = -1
    let closeEnd = -1
    let tagMatch: RegExpExecArray | null
    while ((tagMatch = DIV_TAG_RE.exec(markdown)) !== null) {
      if (tagMatch[0].startsWith('</')) {
        depth -= 1
        if (depth === 0) {
          closeStart = tagMatch.index
          closeEnd = closeStart + tagMatch[0].length
          break
        }
      }
      else {
        depth += 1
      }
    }
    if (closeStart === -1) break
    out += markdown.slice(cursor, openStart) + markdown.slice(contentStart, closeStart)
    cursor = closeEnd
    JOPLIN_WRAPPER_OPEN_RE.lastIndex = closeEnd
  }
  return out + markdown.slice(cursor)
}

export function containsHtmlMarkup(input: string): boolean {
  if (!input.includes('<')) return false
  // Ignore angle brackets in code spans so Markdown docs are not flattened by Turndown.
  const withoutCode = input
    .replace(/```[\s\S]*?```/g, '')
    .replace(/~~~[\s\S]*?~~~/g, '')
    .replace(/`[^`\n]+`/g, '')
  return (
    MULTI_CHAR_HTML_TAG_RE.test(withoutCode)
    || SINGLE_CHAR_HTML_CLOSE_RE.test(withoutCode)
    || SINGLE_CHAR_HTML_OPEN_WITH_ATTR_RE.test(withoutCode)
  )
}

function stripOuterBlankLines(input: string): string {
  return input.replace(/^(?:[ \t]*\r?\n)+|(?:\r?\n[ \t]*)+$/g, '')
}

export function looksLikeTsvTable(input: string): boolean {
  if (!input.includes('\t')) return false
  const cleaned = stripOuterBlankLines(input)
  if (!cleaned) return false
  const lines = cleaned.split(/\r?\n/).filter(l => l.trim().length > 0)
  if (lines.length < 2) return false
  let tabbedLines = 0
  let maxCols = 0
  for (const line of lines) {
    if (line.includes('\t')) {
      tabbedLines += 1
      const cols = line.split('\t').length
      if (cols > maxCols) maxCols = cols
    }
  }
  return maxCols >= 2 && tabbedLines >= Math.ceil(lines.length / 2)
}

function tsvToMarkdownTable(input: string): string | null {
  const cleaned = stripOuterBlankLines(input)
  const lines = cleaned
    .split(/\r?\n/)
    .filter(line => line.trim().length > 0)
  if (lines.length < 2) return null

  const rows = lines.map(row =>
    row.split('\t').map(cell => cell.trim().replace(/\|/g, '\\|')),
  )
  let colCount = 0
  for (const row of rows) {
    if (row.length > colCount) colCount = row.length
  }
  if (colCount < 2) return null

  const padRow = (row: string[]) => {
    const padded = row.slice()
    while (padded.length < colCount) padded.push('')
    return `| ${padded.join(' | ')} |`
  }

  const header = padRow(rows[0]!)
  const sep = `| ${Array.from({ length: colCount }, () => '---').join(' | ')} |`
  const body = rows.slice(1).map(padRow).join('\n')
  return `${header}\n${sep}\n${body}`
}

async function getTurndownService(): Promise<TurndownService> {
  if (!turndownServicePromise) {
    turndownServicePromise = Promise.all([
      import('turndown'),
      import('@joplin/turndown-plugin-gfm'),
    ]).then(([turndownMod, gfmMod]) => {
      const TurndownCtor = (turndownMod as unknown as { default?: TurndownCtor }).default
        ?? (turndownMod as unknown as TurndownCtor)
      const gfmPlugin = (gfmMod as unknown as { gfm?: TurndownService.Plugin, default?: { gfm?: TurndownService.Plugin } }).gfm
        ?? (gfmMod as unknown as { default?: { gfm?: TurndownService.Plugin } }).default?.gfm

      const service = new TurndownCtor({
        headingStyle: 'atx',
        codeBlockStyle: 'fenced',
        bulletListMarker: '-',
      })
      // CommonMark and GFM never parse intraword underscores (such as API_KEY or snake_case)
      // as emphasis, so keep those unescaped while preserving escaping at word boundaries.
      const defaultEscape = service.escape.bind(service)
      service.escape = (text: string) =>
        defaultEscape(text).replace(
          /(?<=[\p{L}\p{N}])(?:\\_)+(?=[\p{L}\p{N}])/gu,
          match => match.replace(/\\_/g, '_'),
        )
      service.remove(['script', 'style', 'noscript', 'template', 'title'])
      if (gfmPlugin) {
        service.use(gfmPlugin)
      }
      return service
    }).catch((err) => {
      turndownServicePromise = null
      throw err
    })
  }
  return turndownServicePromise
}

async function runTurndownSafe(html: string): Promise<string> {
  const sanitized = html.replace(DANGEROUS_HTML_BLOCKS_RE, '')
  const service = await getTurndownService()
  return unwrapJoplinTableWrappers(service.turndown(sanitized))
    .replace(/\r\n?/g, '\n')
    .trim()
}

export async function htmlToMarkdown(input: string, htmlContent?: string | null): Promise<string> {
  const capturedHtml = htmlContent?.trim() ?? ''
  if (capturedHtml && containsHtmlMarkup(capturedHtml)) {
    const converted = await runTurndownSafe(capturedHtml)
    if (converted) return converted
  }

  if (!input.trim()) return ''

  const hasHtml = containsHtmlMarkup(input)

  // Convert spreadsheet TSV cells to a GFM pipe table when no HTML is present.
  if (!hasHtml && looksLikeTsvTable(input)) {
    const table = tsvToMarkdownTable(input)
    if (table) return table
  }

  // Avoid running Turndown on plain text or Markdown; it collapses newlines and escapes syntax.
  if (!hasHtml) {
    return input
      .trim()
      .replace(/\r\n?/g, '\n')
      .replace(/[ \t]+$/gm, '')
      .replace(/\n{3,}/g, '\n\n')
  }

  return runTurndownSafe(input.trim())
}

const HTML_TAG_STRIP_RE = /<\/?[a-zA-Z][a-zA-Z0-9-]*(?:\s+[^<>]*)?\/?>/g
const HTML_ENTITIES: Record<string, string> = {
  '&amp;': '&',
  '&lt;': '<',
  '&gt;': '>',
  '&quot;': '"',
  '&#39;': '\'',
  '&apos;': '\'',
  '&nbsp;': ' ',
}

export function toPlainText(input: string): string {
  return stripAnsi(input)
    .replace(/\r\n?/g, '\n')
    .replace(/```[^\n]*\n?([\s\S]*?)\n?```/g, '$1')
    .replace(/~~~[^\n]*\n?([\s\S]*?)\n?~~~/g, '$1')
    .replace(/`([^`\n]+)`/g, '$1')
    .replace(/<style[\s\S]*?<\/style>/gi, '')
    .replace(/<script[\s\S]*?<\/script>/gi, '')
    .replace(/<(?:br|hr)\s*\/?>/gi, '\n')
    .replace(/<\/(?:td|th)>/gi, ' ')
    .replace(/<\/(?:p|div|li|tr|h[1-6]|blockquote)>/gi, '\n')
    .replace(HTML_TAG_STRIP_RE, '')
    .replace(/&(?:amp|lt|gt|quot|#39|apos|nbsp);/gi, m => HTML_ENTITIES[m.toLowerCase()] ?? m)
    .replace(/!\[([^\]]*)\]\([^)]+\)/g, '$1')
    .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
    .replace(/~~([^~]+)~~/g, '$1')
    .replace(/\*\*([^*\n]+)\*\*/g, '$1')
    .replace(/(^|[^\w])__([^_\n]+)__(?=[^\w]|$)/g, '$1$2')
    .replace(/\*([^*\n]+)\*/g, '$1')
    .replace(/(^|[^\w])_([^_\n]+)_(?=[^\w]|$)/g, '$1$2')
    .replace(/^#{1,6}\s+/gm, '')
    .replace(/^>\s?/gm, '')
    .replace(/[ \t]{2,}/g, ' ')
    .replace(/^[ \t]+|[ \t]+$/gm, '')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
}

// Ordered by everyday clipboard usefulness (most frequent first).
export const TRANSFORMS: TransformEntry[] = [
  {
    id: 'html-to-markdown',
    label: 'To Markdown',
    description: 'Copied HTML or tables to Markdown',
    icon: 'i-coolicons-file-text-round',
    keywords: ['turndown', 'html', 'table', 'tsv', 'webpage', 'md', 'markdown'],
    shortcut: ['meta', 'M'],
    run: (input, opts) => htmlToMarkdown(input, opts?.htmlContent),
  },
  {
    id: 'plain-text',
    label: 'Strip Markdown & HTML',
    description: 'Remove formatting and tags',
    icon: 'i-coolicons-eraser-round',
    keywords: ['plain', 'clean', 'unformat', 'text', 'markdown', 'html', 'ansi'],
    run: toPlainText,
  },
  {
    id: 'fix-wrapped-lines',
    label: 'Unwrap lines',
    description: 'Join broken terminal or PDF line wraps',
    icon: 'i-coolicons-text-wrap-round',
    keywords: ['unwrap', 'terminal', 'pdf', 'join', 'linebreak', 'wrap', 'command', 'lines', 'ansi'],
    run: fixWrappedLines,
  },
  {
    id: 'json-pretty',
    label: 'Format JSON',
    description: 'Format with 2-space indent',
    icon: 'i-coolicons-braces-round',
    keywords: ['format', 'beautify', 'indent', 'json'],
    run: prettyJson,
  },
  {
    id: 'redact-secrets',
    label: 'Redact secrets',
    description: 'Mask API keys, tokens, and passwords',
    icon: 'i-coolicons-shield-check-round',
    keywords: ['redact', 'secret', 'mask', 'token', 'api', 'key', 'password', 'jwt'],
    run: input => redactSecrets(input).output,
  },
  {
    id: 'strip-tracking',
    label: 'Clean tracking links',
    description: 'Remove UTM and tracking parameters',
    icon: 'i-coolicons-link-break-round',
    keywords: ['utm', 'clean', 'url', 'link', 'query'],
    run: stripTrackingParams,
  },
  {
    id: 'wrap-code-fence',
    label: 'Wrap as code block',
    description: 'Surround with Markdown ``` fences',
    icon: 'i-coolicons-code-round',
    keywords: ['markdown', 'fence', 'code'],
    run: (input, opts) => wrapInCodeFence(input, opts?.language),
  },
  {
    id: 'sort-dedupe-lines',
    label: 'Sort & remove duplicates',
    description: 'Sort A-Z (with numbers in order) and remove blank or duplicate lines',
    icon: 'i-coolicons-sort-a-z-round',
    keywords: ['unique', 'sort', 'lines', 'dedupe'],
    run: sortAndDedupeLines,
  },
  {
    id: 'url-decode',
    label: 'URL decode',
    description: 'Decode %20 and escaped URL characters',
    icon: 'i-coolicons-percent-round',
    keywords: ['uri', 'unescape', 'decode', 'url'],
    run: decodeUrl,
  },
  {
    id: 'base64-decode',
    label: 'Base64 decode',
    description: 'Decode standard or URL-safe Base64',
    icon: 'i-coolicons-code-block-round',
    keywords: ['b64', 'jwt', 'decode', 'base64'],
    run: decodeBase64,
  },
]

const TRANSFORM_REGISTRY = new Map<TransformId, TransformEntry>(
  TRANSFORMS.map(entry => [entry.id, entry]),
)

export async function runTransform(
  id: TransformId,
  input: string,
  opts?: TransformOptions,
): Promise<string> {
  const entry = TRANSFORM_REGISTRY.get(id)
  if (!entry) {
    throw new Error(`Unknown transform: ${id}`)
  }
  return entry.run(input, opts)
}
