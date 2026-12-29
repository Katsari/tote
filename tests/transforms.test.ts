import { describe, expect, it } from 'vitest'
import {
  TRANSFORMS,
  decodeBase64,
  decodeUrl,
  encodeBase64,
  encodeUrl,
  extractUrlsAndEmails,
  fixWrappedLines,
  htmlToMarkdown,
  looksWrappedTerminalText,
  minifyJson,
  prettyJson,
  redactSecrets,
  runTransform,
  sortAndDedupeLines,
  stripAnsi,
  stripTrackingParams,
  toCamelCase,
  toKebabCase,
  toPlainText,
  toSnakeCase,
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

describe('deterministic developer transforms', () => {
  it('pretty-prints and minifies JSON', () => {
    const raw = '{"b":2,"a":[1,3]}'
    const pretty = prettyJson(raw)
    expect(pretty).toBe('{\n  "b": 2,\n  "a": [\n    1,\n    3\n  ]\n}')
    expect(minifyJson(pretty)).toBe(raw)
    expect(() => prettyJson('{bad')).toThrow()
  })

  it('strips ANSI escape codes', () => {
    expect(stripAnsi('\u001B[31mERROR\u001B[0m: build failed')).toBe('ERROR: build failed')
  })

  it('strips URL tracking params while keeping meaningful params', () => {
    const input = 'Check https://example.com/docs?id=42&utm_source=x&fbclid=123&gclid=abc&tab=api'
    expect(stripTrackingParams(input)).toBe('Check https://example.com/docs?id=42&tab=api')
  })

  it('encodes and decodes UTF-8 Base64', () => {
    const text = 'Tote — café 123'
    const encoded = encodeBase64(text)
    expect(decodeBase64(encoded)).toBe(text)
  })

  it('encodes and decodes URLs', () => {
    const text = 'hello world & foo=bar'
    expect(decodeUrl(encodeUrl(text))).toBe(text)
  })

  it('converts case across snake_case, camelCase, and kebab-case', () => {
    expect(toSnakeCase('clipBoardItem\nXMLHttpRequest')).toBe('clip_board_item\nxml_http_request')
    expect(toCamelCase('clip_board-item')).toBe('clipBoardItem')
    expect(toKebabCase('clipBoardItem')).toBe('clip-board-item')
  })

  it('sorts and deduplicates lines', () => {
    expect(sortAndDedupeLines('banana\napple\nbanana\ncherry')).toBe('apple\nbanana\ncherry')
  })

  it('extracts unique URLs and emails', () => {
    const input = 'See https://tote.dev. Also email hi@tote.dev or hi@tote.dev and http://localhost:1420.'
    expect(extractUrlsAndEmails(input)).toBe('https://tote.dev\nhttp://localhost:1420\nhi@tote.dev')
  })

  it('wraps in fenced code block using language tag', () => {
    expect(wrapInCodeFence('const x = 1', 'TS')).toBe('```ts\nconst x = 1\n```')
    expect(wrapInCodeFence('```js\nx\n```')).toBe('~~~~\n```js\nx\n```\n~~~~')
    expect(wrapInCodeFence('~~~~\n```js\nx\n```\n~~~~')).toBe('~~~~~\n~~~~\n```js\nx\n```\n~~~~\n~~~~~')
  })

  it('converts HTML and TSV to Markdown', async () => {
    expect(await htmlToMarkdown('<h2>Title</h2><p>Hello <strong>world</strong></p>')).toBe(
      '## Title\n\nHello **world**',
    )
    expect(await htmlToMarkdown('Name\tRole\nTote\tShelf')).toBe(
      '| Name | Role |\n| --- | --- |\n| Tote | Shelf |',
    )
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
    // Running To Markdown a second time on the generated Markdown should not corrupt it.
    expect(await htmlToMarkdown(md)).toBe(md)
  })

  it('runs all safe transforms on Markdown and plain text without corrupting or throwing', async () => {
    const strictInputOnly = new Set(['json-pretty', 'json-minify', 'base64-decode', 'url-decode'])
    const sample = '# Heading\n\nRun `./cmd <arg> [opt]` with https://example.com/?a=1&utm_source=test'

    for (const spec of TRANSFORMS) {
      if (strictInputOnly.has(spec.id)) continue
      const out = await runTransform(spec.id, sample, 'MD')
      expect(typeof out).toBe('string')
      expect(out.length).toBeGreaterThan(0)
    }
  })

  it('strips formatting to plain text', () => {
    expect(toPlainText('# Hello\n<p><strong>Bold</strong> and [link](https://example.com)</p>')).toBe(
      'Hello\nBold and link',
    )
  })

  it('dispatches via runTransform', async () => {
    expect(await runTransform('case-kebab', 'helloWorld')).toBe('hello-world')
    expect(await runTransform('redact-secrets', 'token: ghp_1234567890abcdefghij12345')).toBe('token: [API_KEY redacted]')
    expect(await runTransform('fix-wrapped-lines', 'foo/\n    bar')).toBe('foo/bar')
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
  it('exposes all 18 transforms with user-friendly labels and searchable ansi keyword', () => {
    expect(TRANSFORMS).toHaveLength(18)
    const labels = Object.fromEntries(TRANSFORMS.map(t => [t.id, t.label]))
    expect(labels).toEqual({
      'fix-wrapped-lines': 'Unwrap lines',
      'redact-secrets': 'Redact secrets',
      'strip-tracking': 'Clean tracking links',
      'json-pretty': 'Format JSON',
      'json-minify': 'Compact JSON',
      'html-to-markdown': 'To Markdown',
      'plain-text': 'Plain text',
      'strip-ansi': 'Clean terminal colors',
      'sort-dedupe-lines': 'Sort & remove duplicates',
      'wrap-code-fence': 'Wrap as code block',
      'extract-urls-emails': 'Extract links & emails',
      'case-snake': 'snake_case',
      'case-camel': 'camelCase',
      'case-kebab': 'kebab-case',
      'base64-encode': 'Base64 encode',
      'base64-decode': 'Base64 decode',
      'url-encode': 'URL encode',
      'url-decode': 'URL decode',
    })
    const stripAnsiEntry = TRANSFORMS.find(t => t.id === 'strip-ansi')
    expect(stripAnsiEntry?.keywords).toContain('ansi')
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
})
