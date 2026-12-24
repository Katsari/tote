const PLACEHOLDER_RE = /\{\{\s*([a-zA-Z][a-zA-Z0-9_.-]{0,39})\s*\}\}/g

export const BUILTIN_TEMPLATE_TOKENS = new Set(['date', 'time', 'datetime', 'clipboard'])

export interface TemplateBuiltins {
  now?: Date
  clipboard?: string
}

export function extractTemplateVariables(content: string): string[] {
  const seen = new Set<string>()
  const names: string[] = []
  for (const match of content.matchAll(PLACEHOLDER_RE)) {
    const name = match[1]
    if (!name || BUILTIN_TEMPLATE_TOKENS.has(name.toLowerCase()) || seen.has(name)) {
      continue
    }
    seen.add(name)
    names.push(name)
  }
  return names
}

export function hasTemplatePlaceholders(content: string): boolean {
  PLACEHOLDER_RE.lastIndex = 0
  return PLACEHOLDER_RE.test(content)
}

function formatDatePart(date: Date): string {
  const yyyy = date.getFullYear()
  const mm = String(date.getMonth() + 1).padStart(2, '0')
  const dd = String(date.getDate()).padStart(2, '0')
  return `${yyyy}-${mm}-${dd}`
}

function formatTimePart(date: Date): string {
  const hh = String(date.getHours()).padStart(2, '0')
  const min = String(date.getMinutes()).padStart(2, '0')
  return `${hh}:${min}`
}

export function renderTemplate(
  content: string,
  values: Record<string, string>,
  builtins: TemplateBuiltins = {},
): string {
  const now = builtins.now ?? new Date()
  const clipboard = builtins.clipboard ?? ''

  return content.replace(PLACEHOLDER_RE, (fullMatch, rawName: string) => {
    const lower = rawName.toLowerCase()
    if (lower === 'date') return formatDatePart(now)
    if (lower === 'time') return formatTimePart(now)
    if (lower === 'datetime') return `${formatDatePart(now)} ${formatTimePart(now)}`
    if (lower === 'clipboard') return clipboard
    if (Object.prototype.hasOwnProperty.call(values, rawName)) {
      return values[rawName] ?? ''
    }
    return fullMatch
  })
}
