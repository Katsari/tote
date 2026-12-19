import type { Extension } from '@codemirror/state'

export type EditorLang =
  | 'markdown'
  | 'json'
  | 'javascript'
  | 'typescript'
  | 'jsx'
  | 'tsx'
  | 'python'
  | 'ruby'
  | 'shell'
  | 'sql'
  | 'html'
  | 'css'
  | 'yaml'
  | 'rust'
  | 'toml'

export type EditorLangMode = 'auto' | EditorLang

export const EDITOR_LANG_LABELS: Record<EditorLang, string> = {
  markdown: 'Markdown',
  json: 'JSON',
  javascript: 'JavaScript',
  typescript: 'TypeScript',
  jsx: 'JSX',
  tsx: 'TSX',
  python: 'Python',
  ruby: 'Ruby',
  shell: 'Shell',
  sql: 'SQL',
  html: 'HTML',
  css: 'CSS',
  yaml: 'YAML',
  rust: 'Rust',
  toml: 'TOML',
}

export const EDITOR_LANG_ORDER: EditorLang[] = [
  'markdown',
  'json',
  'typescript',
  'javascript',
  'python',
  'ruby',
  'shell',
  'sql',
  'html',
  'css',
  'yaml',
  'rust',
  'toml',
  'jsx',
  'tsx',
]

const LANG_ALIAS_MAP: Record<string, EditorLang> = {
  md: 'markdown',
  markdown: 'markdown',
  json: 'json',
  jsonc: 'json',
  js: 'javascript',
  javascript: 'javascript',
  mjs: 'javascript',
  cjs: 'javascript',
  ts: 'typescript',
  typescript: 'typescript',
  mts: 'typescript',
  jsx: 'jsx',
  tsx: 'tsx',
  py: 'python',
  python: 'python',
  rb: 'ruby',
  ruby: 'ruby',
  sh: 'shell',
  bash: 'shell',
  zsh: 'shell',
  shell: 'shell',
  shellscript: 'shell',
  sql: 'sql',
  html: 'html',
  htm: 'html',
  xml: 'html',
  svg: 'html',
  css: 'css',
  scss: 'css',
  yml: 'yaml',
  yaml: 'yaml',
  rs: 'rust',
  rust: 'rust',
  toml: 'toml',
}

export function normalizeEditorLang(raw: string | null | undefined): EditorLang | null {
  if (!raw) return null
  const key = raw.trim().toLowerCase()
  return LANG_ALIAS_MAP[key] ?? null
}

/**
 * Lightweight, deterministic language guesser for scratchpad tabs and untagged clips.
 * Falls back to `markdown` so plain notes and fenced code blocks highlight cleanly.
 */
export function detectEditorLanguage(content: string): EditorLang {
  const trimmed = content.trim()
  if (!trimmed) return 'markdown'

  // 1. JSON: valid object/array or starts cleanly like JSON with quoted keys.
  if (
    (trimmed.startsWith('{') && trimmed.endsWith('}'))
    || (trimmed.startsWith('[') && trimmed.endsWith(']'))
  ) {
    try {
      const parsed: unknown = JSON.parse(trimmed)
      if (parsed !== null && typeof parsed === 'object') {
        return 'json'
      }
    }
    catch {
      // Fall through to partial JSON heuristic.
    }
  }
  if (/^\{\s*"[^"\n]+"\s*:/.test(trimmed) || /^\[\s*\{\s*"[^"\n]+"\s*:/.test(trimmed)) {
    return 'json'
  }

  // 2. Shebang -> shell (or python / ruby if explicit).
  if (/^#!\/(?:usr\/bin\/env\s+|bin\/|usr\/bin\/)(?:ba|z|da|k|a)?sh\b/.test(trimmed)) {
    return 'shell'
  }
  if (/^#!\/(?:usr\/bin\/env\s+|bin\/|usr\/bin\/)python[0-9.]*\b/.test(trimmed)) {
    return 'python'
  }
  if (/^#!\/(?:usr\/bin\/env\s+|bin\/|usr\/bin\/)ruby\b/.test(trimmed)) {
    return 'ruby'
  }

  // 3. HTML.
  if (/^<!DOCTYPE\s+html\b/i.test(trimmed) || /^<(?:html|head|body|div|section|main|header|footer|article|nav|ul|ol|table|form|template|script|style)\b[^>]*>/i.test(trimmed)) {
    return 'html'
  }

  // 4. SQL.
  if (/^\s*(?:WITH\s+\w+\s+AS\s*\(|SELECT\b[\s\S]+\bFROM\b|INSERT\s+INTO\b|UPDATE\s+\w+\s+SET\b|DELETE\s+FROM\b|CREATE\s+(?:OR\s+REPLACE\s+)?(?:TABLE|VIEW|INDEX|FUNCTION)\b|ALTER\s+TABLE\b|DROP\s+TABLE\b)/i.test(trimmed)) {
    return 'sql'
  }

  // 5. Markdown guard: if it begins with a clear Markdown heading or fenced code block, keep markdown.
  if (/^#{1,6}\s+\S/.test(trimmed) || /^```/.test(trimmed)) {
    return 'markdown'
  }

  // 6. Rust.
  if (/(?:^|\n)\s*(?:pub\s+)?(?:async\s+)?fn\s+\w+\s*\(/.test(trimmed)
    || /(?:^|\n)\s*impl(?:<[^>]+>)?\s+\w+/.test(trimmed)
    || /\blet\s+mut\s+\w+/.test(trimmed)
    || /(?:^|\n)\s*use\s+[a-z_][a-z0-9_]*::/.test(trimmed)) {
    return 'rust'
  }

  // 7. Python.
  if (/(?:^|\n)\s*(?:async\s+)?def\s+\w+\s*\([^)]*\)\s*(?:->\s*[^:\n]+)?:\s*(?:\n|$)/.test(trimmed)
    || /(?:^|\n)\s*from\s+[\w.]+\s+import\s+/.test(trimmed)
    || /(?:^|\n)\s*elif\s+.+:/.test(trimmed)
    || /(?:^|\n)\s*class\s+\w+(?:\([^)]*\))?:\s*(?:\n|$)/.test(trimmed)
    || /(?:^|\n)\s*import\s+[\w.]+(?:\s+as\s+\w+)?\s*(?:\n|$)/.test(trimmed)) {
    return 'python'
  }

  // 8. Ruby.
  if (/(?:^|\n)\s*def\s+\w+[!?]?(?:\([^)]*\))?\s*\n[\s\S]*\n\s*end\b/.test(trimmed)
    || /(?:^|\n)\s*require(?:_relative)?\s+['"][^'"]+['"]/.test(trimmed)
    || /(?:^|\n)\s*puts\s+/.test(trimmed)
    || /\bdo\s*\|[^|]+\|/.test(trimmed)) {
    return 'ruby'
  }

  // 9. TypeScript / JavaScript.
  if (/(?:^|\n)\s*(?:export\s+)?interface\s+\w+/.test(trimmed)
    || /(?:^|\n)\s*(?:export\s+)?type\s+\w+\s*=/.test(trimmed)
    || /\b(?:const|let|var)\s+\w+\s*:\s*(?:string|number|boolean|unknown|any|Record<|Array<)/.test(trimmed)) {
    return 'typescript'
  }
  if (/(?:^|\n)\s*(?:export\s+(?:default\s+)?)?(?:async\s+)?function\s+\w+\s*\(/.test(trimmed)
    || /(?:^|\n)\s*export\s+(?:const|let|default)\b/.test(trimmed)
    || /(?:^|\n)\s*import\s+(?:type\s+)?[\w{*\s,]+\s+from\s+['"][^'"]+['"]/.test(trimmed)
    || (/\b(?:const|let)\s+[\w{[]/.test(trimmed) && /=>/.test(trimmed))) {
    return 'javascript'
  }

  // 10. CSS.
  if (/(?:^|\n)\s*(?:[.#][\w-]+|:root|@media|@import|@keyframes|@theme)\b[^{]*\{[\s\S]*:[ \t]*[^;{}]+;/.test(trimmed)) {
    return 'css'
  }

  // 11. TOML (section header + key = value).
  if (/(?:^|\n)\s*\[[A-Za-z0-9_.-]+\]\s*\n[\s\S]*?(?:^|\n)\s*[A-Za-z0-9_-]+\s*=\s*/.test(trimmed)) {
    return 'toml'
  }

  // 12. YAML (at least 2 `key:` or `key: value` lines, avoiding URLs/prose).
  const yamlLines = trimmed.split('\n').filter(line => /^\s*[A-Za-z_][A-Za-z0-9_.-]*:(?:\s+\S.*|\s*)$/.test(line))
  if (yamlLines.length >= 2 && !trimmed.includes('://')) {
    return 'yaml'
  }

  // 13. Shell commands (multi-line or obvious export/pipe patterns).
  if (/(?:^|\n)\s*export\s+[A-Z_][A-Z0-9_]*=/.test(trimmed)
    || /(?:^|\n)\s*set\s+-[a-zA-Z]*[euo]/.test(trimmed)
    || /(?:^|\n)\s*(?:curl|grep|rg|awk|sed|kubectl|docker|systemctl|git|pnpm|npm|cargo)\s+.*\|/.test(trimmed)) {
    return 'shell'
  }

  return 'markdown'
}

const MARKDOWN_SYNTAX_RE = /(?:^#{1,6}\s+\S|^```|^~~~|^[-*+]\s+\S|^\d+\.\s+\S|^>\s+\S|^(?:---+|\*\*\*+)\s*$|\*\*[^*\n]+\*\*|`[^`\n]+`|\[[^\]\n]+\]\([^)\s]+\))/m

/** Returns true when text contains explicit Markdown structure or inline formatting. */
export function hasMarkdownSyntax(text: string): boolean {
  const trimmed = text.trim()
  if (!trimmed) return false
  return MARKDOWN_SYNTAX_RE.test(trimmed)
}

export async function loadEditorLanguageExtension(lang: EditorLang): Promise<Extension> {
  switch (lang) {
    case 'json': {
      const { json } = await import('@codemirror/lang-json')
      return json()
    }
    case 'javascript': {
      const { javascript } = await import('@codemirror/lang-javascript')
      return javascript()
    }
    case 'typescript': {
      const { javascript } = await import('@codemirror/lang-javascript')
      return javascript({ typescript: true })
    }
    case 'jsx': {
      const { javascript } = await import('@codemirror/lang-javascript')
      return javascript({ jsx: true })
    }
    case 'tsx': {
      const { javascript } = await import('@codemirror/lang-javascript')
      return javascript({ typescript: true, jsx: true })
    }
    case 'python': {
      const { python } = await import('@codemirror/lang-python')
      return python()
    }
    case 'sql': {
      const { sql } = await import('@codemirror/lang-sql')
      return sql()
    }
    case 'html': {
      const { html } = await import('@codemirror/lang-html')
      return html()
    }
    case 'css': {
      const { css } = await import('@codemirror/lang-css')
      return css()
    }
    case 'yaml': {
      const { yaml } = await import('@codemirror/lang-yaml')
      return yaml()
    }
    case 'rust': {
      const { rust } = await import('@codemirror/lang-rust')
      return rust()
    }
    case 'ruby': {
      const [{ StreamLanguage }, { ruby }] = await Promise.all([
        import('@codemirror/language'),
        import('@codemirror/legacy-modes/mode/ruby'),
      ])
      return StreamLanguage.define(ruby)
    }
    case 'shell': {
      const [{ StreamLanguage }, { shell }] = await Promise.all([
        import('@codemirror/language'),
        import('@codemirror/legacy-modes/mode/shell'),
      ])
      return StreamLanguage.define(shell)
    }
    case 'toml': {
      const [{ StreamLanguage }, { toml }] = await Promise.all([
        import('@codemirror/language'),
        import('@codemirror/legacy-modes/mode/toml'),
      ])
      return StreamLanguage.define(toml)
    }
    case 'markdown':
    default: {
      const [{ markdown, markdownLanguage }, { LanguageDescription, LanguageSupport, StreamLanguage }] = await Promise.all([
        import('@codemirror/lang-markdown'),
        import('@codemirror/language'),
      ])
      const codeLanguages = [
        LanguageDescription.of({ name: 'json', alias: ['jsonc'], load: async () => (await import('@codemirror/lang-json')).json() }),
        LanguageDescription.of({ name: 'javascript', alias: ['js', 'mjs', 'cjs'], load: async () => (await import('@codemirror/lang-javascript')).javascript() }),
        LanguageDescription.of({ name: 'typescript', alias: ['ts', 'mts'], load: async () => (await import('@codemirror/lang-javascript')).javascript({ typescript: true }) }),
        LanguageDescription.of({ name: 'jsx', load: async () => (await import('@codemirror/lang-javascript')).javascript({ jsx: true }) }),
        LanguageDescription.of({ name: 'tsx', load: async () => (await import('@codemirror/lang-javascript')).javascript({ typescript: true, jsx: true }) }),
        LanguageDescription.of({ name: 'python', alias: ['py'], load: async () => (await import('@codemirror/lang-python')).python() }),
        LanguageDescription.of({ name: 'ruby', alias: ['rb'], load: async () => new LanguageSupport(StreamLanguage.define((await import('@codemirror/legacy-modes/mode/ruby')).ruby)) }),
        LanguageDescription.of({ name: 'shell', alias: ['sh', 'bash', 'zsh', 'shellscript'], load: async () => new LanguageSupport(StreamLanguage.define((await import('@codemirror/legacy-modes/mode/shell')).shell)) }),
        LanguageDescription.of({ name: 'sql', load: async () => (await import('@codemirror/lang-sql')).sql() }),
        LanguageDescription.of({ name: 'html', alias: ['htm', 'xml', 'svg'], load: async () => (await import('@codemirror/lang-html')).html() }),
        LanguageDescription.of({ name: 'css', alias: ['scss'], load: async () => (await import('@codemirror/lang-css')).css() }),
        LanguageDescription.of({ name: 'yaml', alias: ['yml'], load: async () => (await import('@codemirror/lang-yaml')).yaml() }),
        LanguageDescription.of({ name: 'rust', alias: ['rs'], load: async () => (await import('@codemirror/lang-rust')).rust() }),
        LanguageDescription.of({ name: 'toml', load: async () => new LanguageSupport(StreamLanguage.define((await import('@codemirror/legacy-modes/mode/toml')).toml)) }),
      ]
      return markdown({ base: markdownLanguage, codeLanguages })
    }
  }
}
