import { describe, expect, it } from 'vitest'
import {
  TRANSFORMS,
  containsHtmlMarkup,
  decodeBase64,
  decodeUrl,
  fixWrappedLines,
  formatRedactionSummary,
  htmlToMarkdown,
  looksLikeTsvTable,
  looksWrappedTerminalText,
  prettyJson,
  redactSecrets,
  runTransform,
  sortAndDedupeLines,
  stripAnsi,
  stripTrackingParams,
  toPlainText,
  wrapInCodeFence,
} from '~/utils/transforms'

describe('redactSecrets', () => {
  it('masks API keys, bearer tokens, JWTs, and Stripe keys while preserving emails and IPs', () => {
    const jwt = 'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTYifQ.signature_part_1234'
    const sample = [
      'key=sk-proj-abc1234567890abcdef12345',
      'stripe=sk_live_abc1234567890xyz',
      'Authorization: Bearer super_secret_token_987654',
      `jwt=${jwt}`,
      'contact: alice@example.com',
      'repo: git@github.com:Katsari/tote.git',
      'server: 127.0.0.1:5432 192.168.1.42 v19.0.1.0',
    ].join('\n')

    const res = redactSecrets(sample)
    expect(res.output).toContain('[API_KEY redacted]')
    expect(res.output).toContain('Bearer [BEARER_TOKEN redacted]')
    expect(res.output).toContain('[JWT redacted]')
    expect(res.output).not.toContain('sk-proj-abc')
    expect(res.output).not.toContain('sk_live_abc')
    expect(res.output).not.toContain('super_secret_token')
    expect(res.output).toContain('alice@example.com')
    expect(res.output).toContain('git@github.com:Katsari/tote.git')
    expect(res.output).toContain('127.0.0.1:5432 192.168.1.42 v19.0.1.0')
    expect(res.count).toBe(4)
  })

  it('masks URL passwords and PEM private keys', () => {
    const input = 'postgres://admin:hunter2pass@db.internal:5432/app\n-----BEGIN RSA PRIVATE KEY-----\nMIIEowIBAAK\n-----END RSA PRIVATE KEY-----'
    const res = redactSecrets(input)
    expect(res.output).toContain('postgres://admin:[URL_PASSWORD redacted]@db.internal:5432/app')
    expect(res.output).toContain('[PRIVATE_KEY redacted]')
  })

  it('leaves clean text untouched with zero count', () => {
    const res = redactSecrets('Hello world, version 1.2.3 is ready.')
    expect(res.output).toBe('Hello world, version 1.2.3 is ready.')
    expect(res.count).toBe(0)
  })

  it('matches Rust shared redaction-rules.json fixture across all 7 credential categories', () => {
    const input = [
      '-----BEGIN RSA PRIVATE KEY-----\nMIIEowIBAAK\n-----END RSA PRIVATE KEY-----',
      'Authorization: Bearer abcdef1234567890xyz',
      'Authorization: Basic dXNlcjpzdXBlcnNlY3JldA==',
      'jwt=eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.signature12345',
      'openai_key=sk-proj-demo1234567890abcdef123456',
      'db=postgres://admin:supersecret99@10.0.4.18:5432/tote',
      'APP_PASSWORD="hunter222"',
      'contact=ops@example.com',
      'repo=git@github.com:Katsari/tote.git',
      'local=http://127.0.0.1:5432 v19.0.1.0',
      'API_KEY=[API_KEY redacted]',
    ].join('\n')

    const expected = [
      '[PRIVATE_KEY redacted]',
      'Authorization: Bearer [BEARER_TOKEN redacted]',
      'Authorization: Basic [BASIC_AUTH redacted]',
      'jwt=[JWT redacted]',
      'openai_key=[API_KEY redacted]',
      'db=postgres://admin:[URL_PASSWORD redacted]@10.0.4.18:5432/tote',
      'APP_PASSWORD="[SECRET redacted]"',
      'contact=ops@example.com',
      'repo=git@github.com:Katsari/tote.git',
      'local=http://127.0.0.1:5432 v19.0.1.0',
      'API_KEY=[API_KEY redacted]',
    ].join('\n')

    const res = redactSecrets(input)
    expect(res.output).toBe(expected)
    expect(res.count).toBe(7)
    expect(res.categories).toEqual([
      'PRIVATE_KEY',
      'BEARER_TOKEN',
      'BASIC_AUTH',
      'JWT',
      'API_KEY',
      'URL_PASSWORD',
      'SECRET',
    ])
  })

  it('formats redaction summaries for zero, singular, plural, deduped, and unknown categories', () => {
    expect(formatRedactionSummary(0, [])).toBe('No secrets found')
    expect(formatRedactionSummary(1, ['API_KEY'])).toBe('Masked 1 item: API key')
    expect(formatRedactionSummary(3, ['API_KEY', 'JWT', 'API_KEY', 'CUSTOM_RULE'])).toBe(
      'Masked 3 items: API key, JWT, CUSTOM_RULE',
    )
    expect(formatRedactionSummary(2, [])).toBe('Masked 2 items')
  })

  it('catches modern cloud/AI keys and .env/connection-string secrets without false positives on code or URLs', () => {
    const secrets = [
      'hf_AbCdEfGhIjKlMnOpQrStUvWxYz',
      'gsk_AbCdEfGhIjKlMnOpQrStUvWxYz',
      'r8_AbCdEfGhIjKlMnOpQrStUvWxYz',
      'rpa_AbCdEfGhIjKlMnOpQrStUvWxYz',
      'pplx-AbCdEfGhIjKlMnOpQrStUvWxYz',
      'xai-AbCdEfGhIjKlMnOpQrStUvWxYz',
      'ASIA1234567890ABCDEF',
      'whsec_1234567890abcdef123456',
      'tskey-auth-k1234567890abcdef1234',
      'pypi-AgEI1234567890abcdefghijklm',
      'dckr_pat_1234567890abcdefghijklm',
      'cfut_1234567890abcdefghijklm',
      'sbp_0123456789abcdef0123456789abcdef',
      'SG.abcdefghijklmnop.qrstuvwxyz123456',
      '123456789:AAHdqTcvCH1vGWJxfSeofSAs0K5PALDsaw',
      'AWS_SECRET_ACCESS_KEY=wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY',
      'export CLOUDFLARE_API_TOKEN="cf-real-token-value-99"',
      'DB_PASSWORD=supersecret99',
    ]
    for (const s of secrets) {
      const res = redactSecrets(s)
      expect(res.count, `should redact ${s}`).toBeGreaterThanOrEqual(1)
      expect(redactSecrets(res.output)).toMatchObject({ output: res.output, count: 0 })
    }

    const safe = [
      'password: string',
      'const password = req.body.password',
      'api_key = get_api_key()',
      'secret: z.string()',
      'api_key: Option<String>',
      '{"password": "string", "api_key": "placeholder"}',
      'api_key = os.getenv("OPENAI_API_KEY")',
      'jwt_secret = process.env.JWT_SECRET',
      'GITHUB_TOKEN=$GITHUB_TOKEN',
      'OPENAI_API_KEY=<your-key-here>',
      'TOKEN_URL=https://oauth2.googleapis.com/token',
      'pwd=C:\\Users\\dany\\tote',
      'private_key = ~/.ssh/id_ed25519',
      'http://localhost:3000/users/alice@example.com',
      'https://registry.npmjs.org:443/@nuxt/ui',
      'Basic authentication configuration for 127.0.0.1:5432',
      'const token = "hello_world"',
      'pk_live_51PublicFrontendStripeKey123456',
    ]
    for (const text of safe) {
      const res = redactSecrets(text)
      expect(res.output, `should not redact ${text}`).toBe(text)
      expect(res.count).toBe(0)
    }
  })
})

describe('deterministic offline transforms', () => {
  it('pretty-prints JSON and rejects invalid JSON', () => {
    const raw = '{"b":2,"a":[1,3]}'
    expect(prettyJson(raw)).toBe('{\n  "b": 2,\n  "a": [\n    1,\n    3\n  ]\n}')
    expect(() => prettyJson('{bad')).toThrow()
  })

  it('strips ANSI escape codes via helper', () => {
    expect(stripAnsi('\u001B[31mERROR\u001B[0m: build failed')).toBe('ERROR: build failed')
  })

  it('strips URL tracking params while keeping meaningful params, trailing punctuation, and leaving clean URLs untouched', () => {
    const input = 'Check https://example.com/docs?id=42&utm_source=x&fbclid=123&gclid=abc&tab=api.'
    expect(stripTrackingParams(input)).toBe('Check https://example.com/docs?id=42&tab=api.')
    expect(stripTrackingParams('Visit https://example.com')).toBe('Visit https://example.com')
  })

  it('decodes standard UTF-8 Base64 and URL-safe unpadded JWT segments', () => {
    const standard = Buffer.from('Tote café 123', 'utf8').toString('base64')
    expect(decodeBase64(standard)).toBe('Tote café 123')

    const jwtPayload = Buffer.from('{"sub":"user_42","scope":"read/write+admin"}', 'utf8')
      .toString('base64url')
    expect(decodeBase64(jwtPayload)).toBe('{"sub":"user_42","scope":"read/write+admin"}')

    expect(() => decodeBase64('not valid base64!!!')).toThrow(/not valid Base64/i)
    expect(() => decodeBase64('a')).toThrow(/not valid Base64/i)
    expect(() => decodeBase64('KEY=VALU')).toThrow(/not valid Base64/i)
    expect(() => decodeBase64('===')).toThrow(/not valid Base64/i)
  })

  it('decodes percent-encoded URLs and rejects malformed sequences', () => {
    expect(decodeUrl('https://example.com/docs?q=hello%20world%20%26%20foo%3Dbar')).toBe(
      'https://example.com/docs?q=hello world & foo=bar',
    )
    expect(decodeUrl('   ')).toBe('')
    expect(() => decodeUrl('50% off')).toThrow(/invalid percent-encoding/i)
  })

  it('sorts naturally, trims lines, drops blanks, and removes duplicates', () => {
    const input = '\n  item10  \nitem2\n\nApple\nbanana\nitem2\n  \n'
    expect(sortAndDedupeLines(input)).toBe('Apple\nbanana\nitem2\nitem10')
  })

  it('wraps in fenced code block using language tag and adaptive tilde fences', () => {
    expect(wrapInCodeFence('const x = 1', 'TS')).toBe('```ts\nconst x = 1\n```')
    expect(wrapInCodeFence('```js\nx\n```')).toBe('~~~~\n```js\nx\n```\n~~~~')
    expect(wrapInCodeFence('~~~~\n```js\nx\n```\n~~~~')).toBe('~~~~~\n~~~~\n```js\nx\n```\n~~~~\n~~~~~')
  })

  it('converts captured webpage HTML, GFM tables, raw HTML, and TSV tables to Markdown', async () => {
    // Captured clipboard HTML takes priority over plain text copy.
    const fromCapturedHtml = await htmlToMarkdown(
      'Release notes\nCheck docs',
      '<style>.x{color:red}</style><h2>Release notes</h2><p>Check <a href="https://tote.dev"><strong>docs</strong></a> and <del>old</del>.</p><script>alert(1)</script>',
    )
    expect(fromCapturedHtml).toContain('## Release notes')
    expect(fromCapturedHtml).toContain('[**docs**](https://tote.dev)')
    expect(fromCapturedHtml).toContain('~~old~~')
    expect(fromCapturedHtml).not.toContain('color:red')
    expect(fromCapturedHtml).not.toContain('alert(1)')

    // Complex HTML table with nested list + script must not leak script or joplin wrapper.
    const complexTable = await htmlToMarkdown(
      'Col',
      '<table><tr><th>Col</th></tr><tr><td><ul><li>Item</li></ul><script>evil()</script></td></tr></table>',
    )
    expect(complexTable).not.toContain('evil()')
    expect(complexTable).not.toContain('joplin-table-wrapper')

    // GFM HTML table conversion via @joplin/turndown-plugin-gfm.
    const fromHtmlTable = await htmlToMarkdown(
      'Name Role',
      '<table><thead><tr><th>Name</th><th>Role</th></tr></thead><tbody><tr><td>Tote</td><td>Shelf</td></tr></tbody></table>',
    )
    expect(fromHtmlTable).toContain('| Name | Role |')
    expect(fromHtmlTable).toContain('| Tote | Shelf |')

    // Raw HTML directly in clip text.
    expect(await htmlToMarkdown('<h2>Title</h2><p>Hello <strong>world</strong></p>')).toBe(
      '## Title\n\nHello **world**',
    )

    // Intraword underscores (env vars, identifiers) stay unescaped while boundary underscores stay escaped.
    expect(await htmlToMarkdown('API_KEY=abc', '<p>API_KEY=abc</p>')).toBe('API_KEY=abc')
    expect(await htmlToMarkdown('foo_bar_baz and a__b', '<p>foo_bar_baz and a__b and _literal_</p>')).toBe(
      'foo_bar_baz and a__b and \\_literal\\_',
    )

    // TSV spreadsheet fallback with pipe escaping, jagged row padding, and leading-tab pivot headers.
    expect(await htmlToMarkdown('Name\tNotes\tOwner\nTote\tFast | local\nOnly one')).toBe(
      '| Name | Notes | Owner |\n| --- | --- | --- |\n| Tote | Fast \\| local |  |\n| Only one |  |  |',
    )
    expect(await htmlToMarkdown('\tQ1\tQ2\nSales\t100\t200')).toBe(
      '|  | Q1 | Q2 |\n| --- | --- | --- |\n| Sales | 100 | 200 |',
    )
    expect(looksLikeTsvTable('Name\tRole\nTote\tShelf')).toBe(true)
    expect(looksLikeTsvTable('Single line\twith tab')).toBe(false)
    expect(containsHtmlMarkup('`<div>` inside code')).toBe(false)
    expect(containsHtmlMarkup('Option<P> and Vec<I> and x<a && b>y')).toBe(false)
    expect(containsHtmlMarkup('<p>real html</p>')).toBe(true)
  })

  it('preserves plain text and Markdown with angle-bracket placeholders intact', async () => {
    const sample = [
      '# Deploy n-bis',
      'Actualizar odoo-gnr-addons en Odoo.sh',
      '',
      '## Sintaxis general',
      './update-submodule.sh <repo-path> [submodule] [opciones]',
      '',
      '## Qué hace el script',
      'Actualiza el submódulo con fetch, checkout <rama> y pull.',
      'Menciona `<div>` dentro de código inline.',
    ].join('\n')

    const result = await htmlToMarkdown(sample)
    expect(result).toBe(sample)
    expect(result).toContain('<repo-path>')
    expect(result).toContain('<rama>')
    expect(result).toContain('[submodule] [opciones]')
    expect(result).not.toContain('\\#')
    expect(result).not.toContain('\\[')
  })

  it('converts rich HTML documents and lists cleanly while remaining idempotent on Markdown', async () => {
    const html = '<!DOCTYPE html><h1>Release</h1><ul><li>First <a href="https://tote.dev">link</a></li><li>Second</li></ul>'
    const md = await htmlToMarkdown(html)
    expect(md).toContain('# Release')
    expect(md).toContain('[link](https://tote.dev)')
    expect(await htmlToMarkdown(md)).toBe(md)
  })

  it('runs all safe transforms on Markdown and plain text without corrupting or throwing', async () => {
    const strictInputOnly = new Set(['json-pretty', 'base64-decode', 'url-decode'])
    const sample = '# Heading\n\nRun `./cmd <arg> [opt]` with https://example.com/?a=1&utm_source=test'

    expect(TRANSFORMS.map(t => t.id)).toEqual([
      'html-to-markdown',
      'plain-text',
      'fix-wrapped-lines',
      'json-pretty',
      'redact-secrets',
      'strip-tracking',
      'wrap-code-fence',
      'sort-dedupe-lines',
      'url-decode',
      'base64-decode',
    ])
    expect(TRANSFORMS.find(t => t.id === 'redact-secrets')?.shortcut).toBeUndefined()
    expect(TRANSFORMS.find(t => t.id === 'html-to-markdown')?.shortcut).toEqual(['meta', 'M'])

    for (const spec of TRANSFORMS) {
      if (strictInputOnly.has(spec.id)) continue
      const out = await runTransform(spec.id, sample, { language: 'MD' })
      expect(typeof out).toBe('string')
      expect(out.length).toBeGreaterThan(0)
    }
  })

  it('strips Markdown, HTML, strikethrough, and blockquotes without mangling snake_case or URLs', () => {
    expect(
      toPlainText('# Hello\n> Quoted\n<p><strong>Bold</strong>, ~~old~~, &amp; [link](https://example.com/foo_bar_baz)</p>\nmy_var_name and __init__'),
    ).toBe('Hello\nQuoted\nBold, old, & link\n\nmy_var_name and init')
  })

  it('dispatches via runTransform including captured htmlContent', async () => {
    expect(await runTransform('redact-secrets', 'token: ghp_1234567890abcdefghij12345')).toBe('token: [API_KEY redacted]')
    expect(await runTransform('fix-wrapped-lines', 'foo/\n    bar')).toBe('foo/bar')
    expect(
      await runTransform('html-to-markdown', 'Hello world', {
        htmlContent: '<p>Hello <em>world</em></p>',
      }),
    ).toBe('Hello _world_')
  })
})

describe('fixWrappedLines and looksWrappedTerminalText', () => {
  it('rejoins hard-wrapped terminal commands with broken paths', () => {
    const wrapped = [
      'sudo apt install',
      '    /home/user/projects/tote/src-tauri/target/release/bundle/deb/Tote_0.1.0_amd64.de',
      '    b',
    ].join('\n')

    expect(fixWrappedLines(wrapped)).toBe(
      'sudo apt install /home/user/projects/tote/src-tauri/target/release/bundle/deb/Tote_0.1.0_amd64.deb',
    )
    expect(looksWrappedTerminalText(wrapped)).toBe(true)
  })

  it('joins mid-token slash breaks without a space and preserves separate args', () => {
    expect(fixWrappedLines('foo/\n    bar')).toBe('foo/bar')
    expect(fixWrappedLines('curl -fsSL https://example.com/install.sh \\\n    | sh')).toBe(
      'curl -fsSL https://example.com/install.sh | sh',
    )
    expect(fixWrappedLines('cp /tmp/a\n    /tmp/b')).toBe('cp /tmp/a /tmp/b')
  })

  it('preserves blank-line paragraph breaks and strips ANSI codes', () => {
    const input = [
      '\u001B[32mfirst paragraph line\u001B[0m   ',
      '    \u001B[36mcontinued here\u001B[0m',
      '',
      'second paragraph line',
      '    also continued',
    ].join('\n')

    expect(fixWrappedLines(input)).toBe(
      'first paragraph line continued here\n\nsecond paragraph line also continued',
    )
  })

  it('preserves numbered lists, nested bullets, headings, and fenced code when unwrapping terminal output', () => {
    const terminalList = [
      '  Qué hacer ahora mismo',
      '',
      '  1. Avisa en el foro explicando que ya descartaste a cavymaster (y si quedó herido, ofrézcanle',
      '  vendaje/disculpa para que no te denuncien) y que por el Anuario de las 16:23 es 100% seguro',
      '  RemusEverlost o Zeranual.',
      '  2. Que alguien sano del pueblo con 5 PA ataque a RemusEverlost HOY (antes del ataque nocturno, para',
      '  que mañana Día 8 no devore a nadie):',
      '      • Si muere: listo, caso cerrado, era RemusEverlost.',
      '      • Si sobrevive: queda confirmado al 100% por descarte que es Zeranual, y otro ciudadano lo remata',
      '      con 5 PA hoy mismo.',
    ].join('\n')

    const unwrapped = fixWrappedLines(terminalList)
    expect(unwrapped).toBe([
      'Qué hacer ahora mismo',
      '',
      '1. Avisa en el foro explicando que ya descartaste a cavymaster (y si quedó herido, ofrézcanle vendaje/disculpa para que no te denuncien) y que por el Anuario de las 16:23 es 100% seguro RemusEverlost o Zeranual.',
      '2. Que alguien sano del pueblo con 5 PA ataque a RemusEverlost HOY (antes del ataque nocturno, para que mañana Día 8 no devore a nadie):',
      '    • Si muere: listo, caso cerrado, era RemusEverlost.',
      '    • Si sobrevive: queda confirmado al 100% por descarte que es Zeranual, y otro ciudadano lo remata con 5 PA hoy mismo.',
    ].join('\n'))
    expect(looksWrappedTerminalText(terminalList)).toBe(true)
    expect(looksWrappedTerminalText(unwrapped)).toBe(false)
  })

  it('preserves multi-level nested bullets, box-drawing rules, and TUI status lines', () => {
    const sample = [
      '  1. #1 cavymaster (apenas entre al pueblo):',
      '      • Sigue siendo el perfil más fuerte: 505 canibalismos, Vodka, 2 denuncias ("Juega siempre solo"),',
      '      online exacto a las 16:20.',
      '',
      '  ──────',
      '  En resumen',
      '',
      '  No gastes tus PA todavía. Guarda 5 PA, coordina en el foro para tener respaldo, vigila si cavymaster',
      '  entra al pueblo.',
      '',
      '────────────────────────────────────────────────────────────',
      '> perfecto. otra cosa, hay dos ghoul, no? Alostsoul11 murio hoy o ayer?',
      '  ▸ 📎 3 image(s) (107 KB)  (ctrl+o to expand)',
      '',
      '○ Thought for 18.3s (Initial hypothesis...)',
      '● Explored 1 file (LogController.php) (ctrl+o to expand)',
      '',
      '  1. Alostsoul11 murió HOY (Día 7) a las 2:08 en [-1/3].',
      '      • En el Optimizer aparece bajo "DÍA 6" porque ese listado muestra los días sobrevividos (Día',
      '      actual - 1 = 6). Las 3 muertes de esa lista ocurrieron hoy Día 7:',
      '          • 2:08 — Alostsoul11 devorado en [-1/3].',
      '          • 5:08 — OreoMcflurry ejecutado como ghoul por cavymaster en el pueblo.',
    ].join('\n')

    expect(fixWrappedLines(sample)).toBe([
      '1. #1 cavymaster (apenas entre al pueblo):',
      '    • Sigue siendo el perfil más fuerte: 505 canibalismos, Vodka, 2 denuncias ("Juega siempre solo"), online exacto a las 16:20.',
      '',
      '──────',
      'En resumen',
      '',
      'No gastes tus PA todavía. Guarda 5 PA, coordina en el foro para tener respaldo, vigila si cavymaster entra al pueblo.',
      '',
      '────────────────────────────────────────────────────────────',
      '> perfecto. otra cosa, hay dos ghoul, no? Alostsoul11 murio hoy o ayer?',
      '  ▸ 📎 3 image(s) (107 KB)  (ctrl+o to expand)',
      '',
      '○ Thought for 18.3s (Initial hypothesis...)',
      '● Explored 1 file (LogController.php) (ctrl+o to expand)',
      '',
      '1. Alostsoul11 murió HOY (Día 7) a las 2:08 en [-1/3].',
      '    • En el Optimizer aparece bajo "DÍA 6" porque ese listado muestra los días sobrevividos (Día actual - 1 = 6). Las 3 muertes de esa lista ocurrieron hoy Día 7:',
      '        • 2:08 — Alostsoul11 devorado en [-1/3].',
      '        • 5:08 — OreoMcflurry ejecutado como ghoul por cavymaster en el pueblo.',
    ].join('\n'))
  })

  it('keeps spaces after sentence periods before numbers while still joining broken file extensions', () => {
    expect(fixWrappedLines('Finished in 2025.\n2026 started well.')).toBe('Finished in 2025. 2026 started well.')
    expect(fixWrappedLines('Tote_0.1.0.\ndeb')).toBe('Tote_0.1.0.deb')
    expect(fixWrappedLines('# Title\nFirst paragraph\nline two\n```sh\necho one\necho two\n```')).toBe(
      '# Title\nFirst paragraph line two\n```sh\necho one\necho two\n```',
    )
  })

  it('detects terminal-wrapped text and rejects single lines, JSON, YAML, and code', () => {
    expect(looksWrappedTerminalText('foo/\n    bar')).toBe(true)
    expect(
      looksWrappedTerminalText(
        'A very long terminal output line that definitely wraps past sixty columns\n    and continues indented here',
      ),
    ).toBe(true)
    expect(looksWrappedTerminalText('sudo apt install\n    /tmp/Tote.deb')).toBe(true)

    expect(looksWrappedTerminalText('sudo apt install /tmp/Tote.deb')).toBe(false)
    expect(looksWrappedTerminalText('{\n  "name": "tote",\n  "version": "0.1.0"\n}')).toBe(false)
    expect(looksWrappedTerminalText('[\n  1,\n  2\n]')).toBe(false)
    expect(looksWrappedTerminalText('name: tote\nversion: 0.1.0\nprivate: true')).toBe(false)
    expect(looksWrappedTerminalText('def greet(name):\n    return name')).toBe(false)
    expect(looksWrappedTerminalText('function add(a, b) {\n  return a + b;\n}')).toBe(false)
    expect(looksWrappedTerminalText('apples\nbananas\noranges')).toBe(false)
  })
})

describe('TRANSFORMS registry', () => {
  it('exposes the 10 curated transforms with clear user-facing labels', () => {
    expect(TRANSFORMS).toHaveLength(10)
    const labels = Object.fromEntries(TRANSFORMS.map(t => [t.id, t.label]))
    expect(labels).toEqual({
      'fix-wrapped-lines': 'Unwrap lines',
      'redact-secrets': 'Redact secrets',
      'strip-tracking': 'Clean tracking links',
      'json-pretty': 'Format JSON',
      'html-to-markdown': 'To Markdown',
      'plain-text': 'Strip Markdown & HTML',
      'sort-dedupe-lines': 'Sort & remove duplicates',
      'wrap-code-fence': 'Wrap as code block',
      'base64-decode': 'Base64 decode',
      'url-decode': 'URL decode',
    })
    const mdEntry = TRANSFORMS.find(t => t.id === 'html-to-markdown')
    expect(mdEntry?.description).toBe('Copied HTML or tables to Markdown')
  })
})

describe('extreme-input edge cases', () => {
  const longToken = 'x'.repeat(240)
  const emojiText = 'Family 👨‍👩‍👧‍👦 flag 🇻🇪 rocket 🚀'
  const cjkText = '日本語テストとクリップボード履歴'
  const rtlText = 'مرحبا بالعالم من Tote'
  const zwnjText = 'می\u200Cخواهم تست کنم'

  it('handles empty and whitespace-only strings', () => {
    expect(fixWrappedLines('')).toBe('')
    expect(fixWrappedLines('   \n\t  \r\n ')).toBe('')
    expect(looksWrappedTerminalText('')).toBe(false)
    expect(looksWrappedTerminalText('   \n\t  ')).toBe(false)

    expect(redactSecrets('')).toEqual({ output: '', count: 0, categories: [] })
    expect(redactSecrets('   \n\t  ')).toEqual({ output: '   \n\t  ', count: 0, categories: [] })

    expect(toPlainText('')).toBe('')
    expect(toPlainText('   \n\t  ')).toBe('')
  })

  it('preserves 200+ char unbroken tokens without crashing or truncating', () => {
    expect(fixWrappedLines(longToken)).toBe(longToken)
    expect(redactSecrets(longToken)).toEqual({ output: longToken, count: 0, categories: [] })
    expect(toPlainText(longToken)).toBe(longToken)
  })

  it('preserves emoji, ZWJ sequences, CJK, RTL/Arabic, and Persian ZWNJ', () => {
    for (const sample of [emojiText, cjkText, rtlText, zwnjText]) {
      expect(fixWrappedLines(sample)).toBe(sample)
      expect(redactSecrets(sample)).toEqual({ output: sample, count: 0, categories: [] })
      expect(toPlainText(`**${sample}**`)).toBe(sample)
    }

    const rtlWithSecret = 'مرحبا sk-proj-demo1234567890abcdef123456 🚀'
    const redacted = redactSecrets(rtlWithSecret)
    expect(redacted.output).toBe('مرحبا [API_KEY redacted] 🚀')
    expect(redacted.count).toBe(1)
  })

  it('redacts indented secrets, preserves nested-div HTML tables, handles uppercase tags, and separates table cells in plain text', async () => {
    const indented = redactSecrets('  DB_PASSWORD=supersecret99\n\texport API_KEY="my-indented-secret-99"')
    expect(indented.output).toBe('  DB_PASSWORD=[SECRET redacted]\n\texport API_KEY="[SECRET redacted]"')
    expect(indented.count).toBe(2)

    const nestedDivTable = '<table><tr><th>Col</th></tr><tr><td><div>Inner</div><ul><li>Item</li></ul></td></tr></table>'
    const md = await htmlToMarkdown('Col\nInner', nestedDivTable)
    expect(md).not.toContain('joplin-table-wrapper')
    expect(md).toContain('<div>Inner</div>')
    expect(md).not.toMatch(/<\/table>\s*<\/div>/)

    expect(containsHtmlMarkup('<P class="lead">Hello')).toBe(true)
    expect(toPlainText('<table><tr><th>Name</th><th>Role</th></tr><tr><td>Alice</td><td>Admin</td></tr></table>')).toBe(
      'Name Role\nAlice Admin',
    )
  })
})
