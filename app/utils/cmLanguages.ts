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

const MARKDOWN_SYNTAX_RE = /(?:^#{1,6}\s+\S|^```|^~~~|^[-*+]\s+\S|^\d+\.\s+\S|^>\s+\S|^(?:---+|\*\*\*+)\s*$|\*\*[^*\n]+\*\*|`[^`\n]+`|\[[^\]\n]+\]\([^)\s]+\))/m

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
