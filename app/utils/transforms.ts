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

interface RawRedactionRule {
  category: string
  pattern: string
  flags: string
  replacement: string
  skipIfGroupStartsWith?: {
    group: number
    prefix: string
  }
}

interface CompiledRedactionRule {
  category: string
  pattern: RegExp
  replacement: string
  skipIfGroupStartsWith?: {
    group: number
    prefix: string
  }
}

const REDACTION_RULES: CompiledRedactionRule[] = (rawRedactionRules as RawRedactionRule[]).map(rule => ({
  category: rule.category,
  pattern: new RegExp(rule.pattern, rule.flags),
  replacement: rule.replacement,
  skipIfGroupStartsWith: rule.skipIfGroupStartsWith,
}))

const EVLOG_REDACT_CONFIG = resolveRedactConfig({
  builtins: ['creditCard', 'iban', 'secrets', 'apiKeys', 'jwt', 'bearer', 'privateKey', 'urlPassword'],
  replacement: '[SECRET redacted]',
})

/**
 * Redacts secrets and PII deterministically in 0ms using shared rules from
 * `shared/redaction-rules.json` (kept in lockstep with `src-tauri/src/redact.rs`)
 * paired with `evlog`'s redaction pipeline for structured JSON keys and extra
 * built-in credentials.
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
      if (rule.skipIfGroupStartsWith) {
        const val = groups[rule.skipIfGroupStartsWith.group - 1] ?? ''
        if (val.startsWith(rule.skipIfGroupStartsWith.prefix)) return match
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

  // Also pass through evlog's redactEvent for structured JSON keys (e.g. credit cards,
  // IBANs, or nested keys ending in secret/token/password).
  if (EVLOG_REDACT_CONFIG) {
    const trimmed = output.trim()
    if ((trimmed.startsWith('{') && trimmed.endsWith('}')) || (trimmed.startsWith('[') && trimmed.endsWith(']'))) {
      try {
        const parsed = JSON.parse(trimmed) as unknown
        if (parsed && typeof parsed === 'object') {
          const wrapped = redactEvent({ payload: parsed }, EVLOG_REDACT_CONFIG)
          const serialized = JSON.stringify(wrapped.payload, null, trimmed.includes('\n') ? 2 : 0)
          if (serialized && serialized !== JSON.stringify(parsed, null, trimmed.includes('\n') ? 2 : 0)) {
            output = serialized
            if (count === 0) count += 1
            categories.add('SECRET')
          }
        }
      }
      catch {
        // Non-JSON text: fall through to string-level evlog pass below.
      }
    }

    const evResult = redactEvent({ text: output }, EVLOG_REDACT_CONFIG)
    if (typeof evResult.text === 'string' && evResult.text !== output) {
      output = evResult.text
      if (count === 0) count += 1
      categories.add('PII')
    }
  }

  return {
    output,
    count,
    categories: Array.from(categories),
  }
}

export function prettyJson(input: string): string {
  const parsed = JSON.parse(input) as unknown
  return JSON.stringify(parsed, null, 2)
}

export function minifyJson(input: string): string {
  const parsed = JSON.parse(input) as unknown
  return JSON.stringify(parsed)
}

export function stripAnsi(input: string): string {
  // Matches CSI, OSC, and single-char ANSI escape sequences.
  // eslint-disable-next-line no-control-regex
  return input.replace(/[\u001B\u009B][[\]()#;?]*(?:(?:(?:(?:;[-a-zA-Z\d/#&.:=?%@~_]+)*|[a-zA-Z\d]+(?:;[-a-zA-Z\d/#&.:=?%@~_]*)*)?\u0007)|(?:(?:\d{1,4}(?:;\d{0,4})*)?[\dA-PR-TZcf-nq-uy=><~]))/g, '')
}

const WRAP_COLUMN_HINT = 60
const SHELL_COMMAND_PREFIX_RE = /^(?:\$\s+|sudo\s+|apt(?:-get)?\s+|dpkg\s+|git\s+|gh\s+|docker\s+|podman\s+|kubectl\s+|cargo\s+|rustc\s+|pnpm\s+|npm\s+|yarn\s+|bun\s+|npx\s+|uv\s+|pip3?\s+|python3?\s+|ssh\s+|scp\s+|rsync\s+|curl\s+|wget\s+|tar\s+|chmod\s+|chown\s+|systemctl\s+|journalctl\s+|brew\s+|pacman\s+|dnf\s+|nix\s+|make\s+|cmake\s+|go\s+|rg\s+|fd\s+|find\s+|grep\s+|sed\s+|awk\s+|cat\s+|cp\s+|mv\s+|rm\s+|mkdir\s+|cd\s+|\.\/|\/[a-z])/i
const CODE_STATEMENT_PREFIX_RE = /^\s*(?:import|export|function|class|interface|type|const|let|var|def|fn|pub|struct|enum|impl|if|else|elif|for|while|switch|case|return|try|catch|except|finally)\b/
const YAML_KEY_LINE_RE = /^\s*[A-Za-z0-9_.-]+:(?:\s|$)/

function isShellLineContinuation(prevRaw: string): boolean {
  return /(?:^|\s)\\$/.test(prevRaw)
}

function isMidTokenBreak(prevRaw: string, nextTrimmed: string): boolean {
  const prevTrimmed = prevRaw.trim()
  if (!prevTrimmed || !nextTrimmed) return false
  if (isShellLineContinuation(prevRaw)) return false

  if (/[/=~_]$/.test(prevTrimmed)) return true
  if (/\S-$/.test(prevTrimmed)) return true
  if (/\S\.$/.test(prevTrimmed) && /^[a-z0-9]/.test(nextTrimmed)) return true

  const lastToken = prevTrimmed.split(/\s+/).pop() ?? ''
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

/**
 * Rejoins terminal-wrapped lines while stripping ANSI escapes and preserving
 * blank-line paragraph breaks.
 */
export function fixWrappedLines(input: string): string {
  const cleaned = stripAnsi(input).replace(/\r\n/g, '\n').trim()
  if (!cleaned) return ''

  const paragraphs = cleaned.split(/\n[ \t]*\n+/)
  const joined: string[] = []

  for (const paragraph of paragraphs) {
    const lines = paragraph
      .split('\n')
      .map(line => line.replace(/[ \t]+$/, ''))
      .filter(line => line.trim().length > 0)
    if (lines.length === 0) continue

    let acc = lines[0]!.trim()
    let prevRaw = lines[0]!

    for (let i = 1; i < lines.length; i += 1) {
      const nextRaw = lines[i]!
      const nextTrimmed = nextRaw.trim()
      if (isShellLineContinuation(prevRaw)) {
        acc = `${acc.replace(/\s*\\$/, '')} ${nextTrimmed}`
      }
      else if (isMidTokenBreak(prevRaw, nextTrimmed)) {
        acc += nextTrimmed
      }
      else {
        acc += ` ${nextTrimmed}`
      }
      prevRaw = nextRaw
    }

    joined.push(acc)
  }

  return joined.join('\n\n')
}

/**
 * Detects multi-line text or code clips that look like terminal-wrapped lines
 * (for example, broken paths/words or indented continuations after a long or
 * command-like line) while rejecting single-line text, JSON, YAML, and normal
 * indented code blocks.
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

      const isIndented = /^[ \t]{2,}\S/.test(next)
      if (isIndented && !/[:{([\],;]$/.test(prev)) {
        if (prev.length >= WRAP_COLUMN_HINT || looksCommandLike(prev)) return true
      }
    }
  }

  return false
}

export function stripTrackingParams(input: string): string {
  return input.replace(/https?:\/\/[^\s"'<>()]+/gi, (rawUrl) => {
    try {
      const url = new URL(rawUrl)
      const toDelete: string[] = []
      for (const key of url.searchParams.keys()) {
        const lower = key.toLowerCase()
        if (lower.startsWith('utm_') || TRACKING_PARAMS.has(lower)) {
          toDelete.push(key)
        }
      }
      for (const key of toDelete) {
        url.searchParams.delete(key)
      }
      return url.toString()
    }
    catch {
      return rawUrl
    }
  })
}

export function encodeBase64(input: string): string {
  const bytes = new TextEncoder().encode(input)
  let binary = ''
  for (const b of bytes) {
    binary += String.fromCharCode(b)
  }
  return btoa(binary)
}

export function decodeBase64(input: string): string {
  const normalized = input.trim().replace(/\s+/g, '')
  const binary = atob(normalized)
  const bytes = new Uint8Array(binary.length)
  for (let i = 0; i < binary.length; i += 1) {
    bytes[i] = binary.charCodeAt(i)
  }
  return new TextDecoder().decode(bytes)
}

export function encodeUrl(input: string): string {
  return encodeURIComponent(input)
}

export function decodeUrl(input: string): string {
  return decodeURIComponent(input.trim())
}

function splitWords(input: string): string[] {
  return input
    .trim()
    .replace(/([a-z\d])([A-Z])/g, '$1 $2')
    .replace(/([A-Z]+)([A-Z][a-z])/g, '$1 $2')
    .replace(/[_\-./]+/g, ' ')
    .split(/\s+/)
    .filter(Boolean)
    .map(w => w.toLowerCase())
}

export function toSnakeCase(input: string): string {
  return input
    .split('\n')
    .map(line => (line.trim() ? splitWords(line).join('_') : ''))
    .join('\n')
}

export function toCamelCase(input: string): string {
  return input
    .split('\n')
    .map((line) => {
      const words = splitWords(line)
      return words
        .map((w, i) => (i === 0 ? w : w.charAt(0).toUpperCase() + w.slice(1)))
        .join('')
    })
    .join('\n')
}

export function toKebabCase(input: string): string {
  return input
    .split('\n')
    .map(line => (line.trim() ? splitWords(line).join('-') : ''))
    .join('\n')
}

export function sortAndDedupeLines(input: string): string {
  const seen = new Set<string>()
  const unique: string[] = []
  for (const line of input.split(/\r?\n/)) {
    if (!seen.has(line)) {
      seen.add(line)
      unique.push(line)
    }
  }
  return unique.sort((a, b) => a.localeCompare(b)).join('\n')
}

export function extractUrlsAndEmails(input: string): string {
  const matches = new Set<string>()
  const urlRe = /https?:\/\/[^\s"'<>()]+/gi
  const emailRe = /\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/g

  for (const m of input.matchAll(urlRe)) {
    matches.add(m[0].replace(/[.,;:]+$/, ''))
  }
  for (const m of input.matchAll(emailRe)) {
    matches.add(m[0])
  }
  return Array.from(matches).join('\n')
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
  const tag = language ? (LANG_FENCE_MAP[language.toUpperCase()] ?? language.toLowerCase()) : ''
  let fence = '```'
  if (input.includes('```')) {
    const tildeRuns = input.match(/~+/g)
    const maxTildes = tildeRuns ? Math.max(...tildeRuns.map(run => run.length)) : 0
    fence = '~'.repeat(Math.max(4, maxTildes + 1))
  }
  return `${fence}${tag}\n${input.replace(/\n$/, '')}\n${fence}`
}

type TurndownCtor = new (options?: TurndownService.Options) => TurndownService

let turndownCtorPromise: Promise<TurndownCtor> | null = null

const HTML_MARKUP_RE = /<!doctype\s+html\b|<\/?(?:a|abbr|address|article|aside|b|blockquote|body|br|caption|cite|code|col|colgroup|dd|del|details|dfn|div|dl|dt|em|figcaption|figure|footer|h[1-6]|head|header|hr|html|i|img|ins|kbd|li|main|mark|nav|ol|p|pre|q|s|samp|section|small|span|strong|sub|summary|sup|table|tbody|td|tfoot|th|thead|time|tr|u|ul|var)(?:\s[^>]*)?\/?>/i

function containsHtmlMarkup(input: string): boolean {
  // Ignore angle brackets inside fenced or inline Markdown code spans so
  // Markdown docs mentioning HTML tags aren't flattened by Turndown.
  const withoutCode = input
    .replace(/```[\s\S]*?```/g, '')
    .replace(/~~~[\s\S]*?~~~/g, '')
    .replace(/`[^`\n]+`/g, '')
  return HTML_MARKUP_RE.test(withoutCode)
}

export async function htmlToMarkdown(input: string): Promise<string> {
  const trimmed = input.trim()
  if (!trimmed) return ''

  const hasHtml = containsHtmlMarkup(trimmed)

  // If input looks like TSV (spreadsheet cells), convert to a Markdown table.
  if (!hasHtml && trimmed.includes('\t')) {
    const rows = trimmed.split(/\r?\n/).map(r => r.split('\t').map(c => c.trim()))
    if (rows.length >= 2 && rows[0] && rows[0].length >= 2) {
      const header = `| ${rows[0].join(' | ')} |`
      const sep = `| ${rows[0].map(() => '---').join(' | ')} |`
      const body = rows.slice(1).map(r => `| ${r.join(' | ')} |`).join('\n')
      return `${header}\n${sep}\n${body}`
    }
  }

  // Plain text or already-Markdown input must not be parsed as HTML by Turndown,
  // which would collapse newlines, escape `#`/`[...]`, and strip `<placeholder>` tokens.
  if (!hasHtml) {
    return trimmed
      .replace(/\r\n/g, '\n')
      .replace(/[ \t]+$/gm, '')
      .replace(/\n{3,}/g, '\n\n')
  }

  if (!turndownCtorPromise) {
    turndownCtorPromise = import('turndown').then(
      m => ((m as unknown as { default?: TurndownCtor }).default ?? (m as unknown as TurndownCtor)),
    )
  }
  const TurndownService = await turndownCtorPromise
  const service = new TurndownService({
    headingStyle: 'atx',
    codeBlockStyle: 'fenced',
    bulletListMarker: '-',
  })
  return service.turndown(trimmed).trim()
}

export function toPlainText(input: string): string {
  return stripAnsi(input)
    .replace(/<style[\s\S]*?<\/style>/gi, '')
    .replace(/<script[\s\S]*?<\/script>/gi, '')
    .replace(/<[^>]+>/g, ' ')
    .replace(/```[\s\S]*?```/g, block => block.replace(/^```[^\n]*\n?/, '').replace(/\n?```$/, ''))
    .replace(/`([^`]+)`/g, '$1')
    .replace(/!\[([^\]]*)\]\([^)]+\)/g, '$1')
    .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
    .replace(/(\*\*|__)(.*?)\1/g, '$2')
    .replace(/(\*|_)(.*?)\1/g, '$2')
    .replace(/^#{1,6}\s+/gm, '')
    .replace(/\r\n/g, '\n')
    .replace(/[ \t]{2,}/g, ' ')
    .replace(/^[ \t]+|[ \t]+$/gm, '')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
}

export const TRANSFORMS: TransformEntry[] = [
  {
    id: 'redact-secrets',
    label: 'Redact secrets',
    description: 'Mask API keys and tokens',
    group: 'Privacy',
    icon: 'i-lucide-shield-check',
    keywords: ['evlog', 'mask', 'token', 'key', 'password', 'email', 'ip'],
    shortcut: ['meta', 'R'],
    run: input => redactSecrets(input).output,
  },
  {
    id: 'strip-tracking',
    label: 'Clean tracking links',
    description: 'Remove utm and referral params',
    group: 'Privacy',
    icon: 'i-lucide-link-2-off',
    keywords: ['utm', 'clean', 'url', 'link', 'query'],
    run: stripTrackingParams,
  },
  {
    id: 'fix-wrapped-lines',
    label: 'Unwrap lines',
    description: 'Join broken terminal or PDF line wraps',
    group: 'Format',
    icon: 'i-lucide-wrap-text',
    keywords: ['unwrap', 'terminal', 'pdf', 'join', 'linebreak', 'wrap', 'command', 'lines'],
    run: fixWrappedLines,
  },
  {
    id: 'json-pretty',
    label: 'Format JSON',
    description: 'Format with 2-space indent',
    group: 'Format',
    icon: 'i-lucide-braces',
    keywords: ['format', 'beautify', 'indent', 'json'],
    run: prettyJson,
  },
  {
    id: 'json-minify',
    label: 'Compact JSON',
    description: 'Compact to one line',
    group: 'Format',
    icon: 'i-lucide-minimize-2',
    keywords: ['compact', 'compress', 'minify', 'json'],
    run: minifyJson,
  },
  {
    id: 'html-to-markdown',
    label: 'To Markdown',
    description: 'HTML or TSV to Markdown',
    group: 'Format',
    icon: 'i-lucide-file-text',
    keywords: ['turndown', 'html', 'table', 'md'],
    shortcut: ['meta', 'M'],
    run: htmlToMarkdown,
  },
  {
    id: 'plain-text',
    label: 'Plain text',
    description: 'Remove HTML and Markdown',
    group: 'Format',
    icon: 'i-lucide-remove-formatting',
    keywords: ['clean', 'unformat', 'text'],
    run: toPlainText,
  },
  {
    id: 'base64-encode',
    label: 'Base64 encode',
    description: 'Encode text as Base64',
    group: 'Encode',
    icon: 'i-lucide-binary',
    keywords: ['b64', 'encode'],
    run: encodeBase64,
  },
  {
    id: 'base64-decode',
    label: 'Base64 decode',
    description: 'Decode Base64 to text',
    group: 'Encode',
    icon: 'i-lucide-binary',
    keywords: ['b64', 'decode'],
    run: decodeBase64,
  },
  {
    id: 'url-encode',
    label: 'URL encode',
    description: 'Encode special URL characters',
    group: 'Encode',
    icon: 'i-lucide-percent',
    keywords: ['uri', 'escape', 'encode'],
    run: encodeUrl,
  },
  {
    id: 'url-decode',
    label: 'URL decode',
    description: 'Decode percent-encoded URLs',
    group: 'Encode',
    icon: 'i-lucide-percent',
    keywords: ['uri', 'unescape', 'decode'],
    run: decodeUrl,
  },
  {
    id: 'strip-ansi',
    label: 'Clean terminal colors',
    description: 'Remove terminal color codes',
    group: 'Text & Code',
    icon: 'i-lucide-terminal',
    keywords: ['ansi', 'color', 'terminal', 'log', 'escape'],
    run: stripAnsi,
  },
  {
    id: 'case-snake',
    label: 'snake_case',
    description: 'Convert lines to snake_case',
    group: 'Text & Code',
    icon: 'i-lucide-case-lower',
    keywords: ['case', 'snake'],
    run: toSnakeCase,
  },
  {
    id: 'case-camel',
    label: 'camelCase',
    description: 'Convert lines to camelCase',
    group: 'Text & Code',
    icon: 'i-lucide-case-sensitive',
    keywords: ['case', 'camel'],
    run: toCamelCase,
  },
  {
    id: 'case-kebab',
    label: 'kebab-case',
    description: 'Convert lines to kebab-case',
    group: 'Text & Code',
    icon: 'i-lucide-minus',
    keywords: ['case', 'kebab', 'slug'],
    run: toKebabCase,
  },
  {
    id: 'sort-dedupe-lines',
    label: 'Sort & remove duplicates',
    description: 'Sort lines and drop duplicates',
    group: 'Text & Code',
    icon: 'i-lucide-arrow-down-a-z',
    keywords: ['unique', 'sort', 'lines', 'dedupe'],
    run: sortAndDedupeLines,
  },
  {
    id: 'extract-urls-emails',
    label: 'Extract links & emails',
    description: 'Pull unique links and emails',
    group: 'Text & Code',
    icon: 'i-lucide-at-sign',
    keywords: ['extract', 'links', 'emails', 'parse'],
    run: extractUrlsAndEmails,
  },
  {
    id: 'wrap-code-fence',
    label: 'Wrap as code block',
    description: 'Wrap in fenced code block',
    group: 'Text & Code',
    icon: 'i-lucide-code-xml',
    keywords: ['markdown', 'fence', 'code'],
    run: (input, opts) => wrapInCodeFence(input, opts?.language),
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
