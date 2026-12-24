import type { Clip, McpAuditEntry, McpClient, Scratchpad } from '~/types/tote'

// Minimal SVG-encoded preview graphic for browser dev mode (never hits network).
const SAMPLE_SCREENSHOT_DATA_URI =
  'data:image/svg+xml;utf8,' +
  encodeURIComponent(
    '<svg xmlns="http://www.w3.org/2000/svg" width="640" height="360" viewBox="0 0 640 360">' +
      '<rect width="640" height="360" fill="#1c1b1a"/>' +
      '<rect x="24" y="24" width="592" height="312" rx="8" fill="#141413" stroke="#2c2a27"/>' +
      '<text x="48" y="68" fill="#f3f1ec" font-family="monospace" font-size="14">psql: migration_2026_12_17.sql</text>' +
      '<text x="48" y="108" fill="#f87171" font-family="monospace" font-size="13">ERROR: duplicate key value violates unique constraint</text>' +
      '<text x="48" y="132" fill="#a19b90" font-family="monospace" font-size="13">DETAIL: Key (content_hash)=(9f86d08...) already exists.</text>' +
      '<text x="48" y="172" fill="#4c9a7c" font-family="monospace" font-size="13">HINT: use ON CONFLICT(content_hash) DO UPDATE</text>' +
      '<rect x="48" y="210" width="240" height="8" rx="4" fill="#2c2a27"/>' +
      '<rect x="48" y="232" width="380" height="8" rx="4" fill="#2c2a27"/>' +
      '<rect x="48" y="254" width="190" height="8" rx="4" fill="#2c2a27"/>' +
      '</svg>',
  )

export function createSeedClips(count?: number): Clip[] {
  const now = Date.now()
  const mins = (n: number) => now - n * 60_000

  const seed: Clip[] = [
    {
      id: 'clip-1',
      kind: 'code',
      language: 'TS',
      content: `export function scrollToActive(index: number) {\n  virtualizer.value.scrollToIndex(index, { align: 'auto' })\n}`,
      preview: `export function scrollToActive(index: number) { virtualizer.value.scrollToIndex(index, { align: 'auto' }) }`,
      imagePath: null,
      width: null,
      height: null,
      byteSize: 109,
      ocrText: null,
      sourceApp: 'Cursor',
      contentHash: 'seed-1',
      pinned: true,
      collection: 'Work',
      mcpShared: true,
      expiresAt: null,
      createdAt: mins(1),
      updatedAt: mins(1),
    },
    {
      id: 'clip-2',
      kind: 'code',
      language: 'SQL',
      content: `SELECT id, preview, source_app\nFROM clips\nWHERE pinned = 1 OR mcp_shared = 1\nORDER BY updated_at DESC\nLIMIT 25;`,
      preview: 'SELECT id, preview, source_app FROM clips WHERE pinned = 1 OR mcp_shared = 1 ORDER BY updated_at DESC LIMIT 25;',
      imagePath: null,
      width: null,
      height: null,
      byteSize: 111,
      ocrText: null,
      sourceApp: 'MCP Agent',
      contentHash: 'seed-2',
      pinned: true,
      collection: 'SQL',
      mcpShared: true,
      expiresAt: null,
      createdAt: mins(3),
      updatedAt: mins(3),
    },
    {
      id: 'clip-3',
      kind: 'image',
      language: 'IMG',
      content: 'Image 640x360',
      preview: 'Migration error screenshot (640x360)',
      imagePath: SAMPLE_SCREENSHOT_DATA_URI,
      width: 640,
      height: 360,
      byteSize: 18_420,
      ocrText: 'ERROR: duplicate key value violates unique constraint\nDETAIL: Key (content_hash)=(9f86d08...) already exists.\nHINT: use ON CONFLICT(content_hash) DO UPDATE',
      sourceApp: 'Ghostty',
      contentHash: 'seed-3',
      pinned: false,
      collection: null,
      mcpShared: true,
      expiresAt: null,
      createdAt: mins(5),
      updatedAt: mins(5),
    },
    {
      id: 'clip-4',
      kind: 'text',
      language: null,
      content: '482910',
      preview: '482910',
      imagePath: null,
      width: null,
      height: null,
      byteSize: 6,
      ocrText: null,
      sourceApp: 'Firefox',
      contentHash: 'seed-4',
      pinned: false,
      collection: null,
      mcpShared: false,
      expiresAt: now + 95_000,
      createdAt: now - 25_000,
      updatedAt: mins(6),
    },
    {
      id: 'clip-5',
      kind: 'code',
      language: 'JSON',
      content: `{"service":"billing","email":"ops@example.com","apiKey":"sk-proj-demo1234567890abcdef123456","host":"10.0.4.18"}`,
      preview: '{"service":"billing","email":"ops@example.com","apiKey":"sk-proj-demo1234567890abcdef123456","host":"10.0.4.18"}',
      imagePath: null,
      width: null,
      height: null,
      byteSize: 112,
      ocrText: null,
      sourceApp: 'Ghostty',
      contentHash: 'seed-5',
      pinned: false,
      collection: null,
      mcpShared: false,
      expiresAt: null,
      createdAt: mins(9),
      updatedAt: mins(9),
    },
    {
      id: 'clip-6',
      kind: 'link',
      language: null,
      content: 'https://ui.nuxt.com/components/command-palette?utm_source=newsletter&utm_medium=email&tab=usage',
      preview: 'https://ui.nuxt.com/components/command-palette?utm_source=newsletter&utm_medium=email&tab=usage',
      imagePath: null,
      width: null,
      height: null,
      byteSize: 95,
      ocrText: null,
      sourceApp: 'Firefox',
      contentHash: 'seed-6',
      pinned: false,
      collection: 'Work',
      mcpShared: false,
      expiresAt: null,
      createdAt: mins(14),
      updatedAt: mins(14),
    },
    {
      id: 'clip-7',
      kind: 'color',
      language: 'HEX',
      content: '#295244',
      preview: '#295244',
      imagePath: null,
      width: null,
      height: null,
      byteSize: 7,
      ocrText: null,
      sourceApp: 'Figma',
      contentHash: 'seed-7',
      pinned: false,
      collection: null,
      mcpShared: false,
      expiresAt: null,
      createdAt: mins(19),
      updatedAt: mins(19),
    },
    {
      id: 'clip-8',
      kind: 'code',
      language: 'RS',
      content: `pub fn prune_expired(&self, now: i64) -> ToteResult<usize> {\n    let deleted = self.conn.execute(\n        "DELETE FROM clips WHERE expires_at IS NOT NULL AND expires_at <= ?1 AND pinned = 0",\n        params![now],\n    )?;\n    Ok(deleted)\n}`,
      preview: 'pub fn prune_expired(&self, now: i64) -> ToteResult<usize> { let deleted = self.conn.execute("DELETE FROM clips...',
      imagePath: null,
      width: null,
      height: null,
      byteSize: 235,
      ocrText: null,
      sourceApp: 'MCP Agent',
      contentHash: 'seed-8',
      pinned: false,
      collection: null,
      mcpShared: false,
      expiresAt: null,
      createdAt: mins(26),
      updatedAt: mins(26),
    },
    {
      id: 'clip-9',
      kind: 'code',
      language: 'SH',
      content: 'cargo test --manifest-path src-tauri/Cargo.toml --lib --bins',
      preview: 'cargo test --manifest-path src-tauri/Cargo.toml --lib --bins',
      imagePath: null,
      width: null,
      height: null,
      byteSize: 60,
      ocrText: null,
      sourceApp: 'Ghostty',
      contentHash: 'seed-9',
      pinned: true,
      collection: 'Commands',
      mcpShared: false,
      expiresAt: null,
      createdAt: mins(42),
      updatedAt: mins(42),
    },
    {
      id: 'clip-10',
      kind: 'code',
      language: 'HTML',
      content: '<h2>Release Checklist</h2><ul><li>Run <strong>cargo test</strong></li><li>Verify <code>pnpm build</code></li></ul>',
      preview: '<h2>Release Checklist</h2><ul><li>Run <strong>cargo test</strong></li><li>Verify <code>pnpm build</code></li></ul>',
      imagePath: null,
      width: null,
      height: null,
      byteSize: 117,
      ocrText: null,
      sourceApp: 'Firefox',
      contentHash: 'seed-10',
      pinned: false,
      collection: null,
      mcpShared: false,
      expiresAt: null,
      createdAt: mins(65),
      updatedAt: mins(65),
    },
    {
      id: 'clip-11',
      kind: 'text',
      language: null,
      content: 'Follow up with the team on the Wayland copy-only paste fallback before Friday.',
      preview: 'Follow up with the team on the Wayland copy-only paste fallback before Friday.',
      imagePath: null,
      width: null,
      height: null,
      byteSize: 78,
      ocrText: null,
      sourceApp: 'Slack',
      contentHash: 'seed-11',
      pinned: false,
      collection: null,
      mcpShared: false,
      expiresAt: null,
      createdAt: mins(130),
      updatedAt: mins(130),
    },
    {
      id: 'clip-12',
      kind: 'color',
      language: 'HEX',
      content: '#141413',
      preview: '#141413',
      imagePath: null,
      width: null,
      height: null,
      byteSize: 7,
      ocrText: null,
      sourceApp: 'Cursor',
      contentHash: 'seed-12',
      pinned: false,
      collection: null,
      mcpShared: false,
      expiresAt: null,
      createdAt: mins(240),
      updatedAt: mins(240),
    },
  ]

  if (!count || count <= seed.length) return seed
  return [...seed, ...generateExtraMockClips(count - seed.length, now, seed.length + 1)]
}

const STRESS_COLLECTIONS = [
  'Work',
  'Work/Client A',
  'Work/Client A/SQL',
  'Work/Client B',
  'Work/Meetings',
  'SQL',
  'SQL/Migrations',
  'SQL/Reports',
  'Commands',
  'Commands/Docker',
  'Commands/Git',
  'Prompts',
  'Prompts/Review',
  'Design',
  null,
  null,
  null,
] as const

const STRESS_APPS = ['Cursor', 'Ghostty', 'Firefox', 'Slack', 'Figma', 'DataGrip', 'Code', 'MCP Agent'] as const
const STRESS_COLORS = ['#295244', '#4c9a7c', '#121514', '#f7f8f6', '#b91c1c', '#2563eb', '#d97706', '#7c3aed'] as const
const STRESS_LANGS = ['TS', 'SQL', 'SH', 'JSON', 'RS', 'PY', 'HTML', 'CSS'] as const

const STRESS_THUMB_DATA_URI =
  'data:image/svg+xml;utf8,'
  + encodeURIComponent(
    '<svg xmlns="http://www.w3.org/2000/svg" width="320" height="200" viewBox="0 0 320 200">'
    + '<rect width="320" height="200" fill="#191e1c"/>'
    + '<rect x="16" y="16" width="288" height="168" rx="6" fill="#121514" stroke="#28312d"/>'
    + '<rect x="32" y="40" width="120" height="10" rx="3" fill="#4c9a7c"/>'
    + '<rect x="32" y="66" width="240" height="8" rx="3" fill="#2d3934"/>'
    + '<rect x="32" y="84" width="190" height="8" rx="3" fill="#2d3934"/>'
    + '<rect x="32" y="114" width="220" height="8" rx="3" fill="#262f2b"/>'
    + '<rect x="32" y="132" width="160" height="8" rx="3" fill="#262f2b"/>'
    + '</svg>',
  )

function generateExtraMockClips(extraCount: number, now: number, startNum: number): Clip[] {
  const out: Clip[] = Array.from({ length: extraCount })
  // Deterministic LCG for reproducible benchmarks.
  let seed = 0x517CC1B7
  const nextRand = () => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0
    return seed
  }

  for (let i = 0; i < extraCount; i++) {
    const num = startNum + i
    const r = nextRand()
    const bucket = r % 100
    const ageMs = (i + 15) * 72 * 60_000 // spreads across ~100 days
    const ts = now - ageMs
    const sourceApp = STRESS_APPS[r % STRESS_APPS.length]!
    const collection = STRESS_COLLECTIONS[(r >>> 4) % STRESS_COLLECTIONS.length] ?? null
    const pinned = (r % 23) === 0
    const mcpShared = (r % 17) === 0

    let kind: Clip['kind'] = 'text'
    let language: string | null = null
    let content = ''
    let imagePath: string | null = null
    let width: number | null = null
    let height: number | null = null
    let ocrText: string | null = null
    let byteSize = 0

    if (bucket < 36) {
      kind = 'code'
      language = STRESS_LANGS[(r >>> 8) % STRESS_LANGS.length]!
      if (language === 'SQL') {
        content = `SELECT id, customer_name, total_cents, created_at\nFROM orders_2026\nWHERE status = 'paid' AND region = 'us-east-${num % 4}'\nORDER BY created_at DESC\nLIMIT ${25 + (num % 75)};`
      }
      else if (language === 'JSON') {
        content = `{"requestId":"req-${num}","service":"tote-sync","collection":"${collection ?? 'inbox'}","latencyMs":${12 + (num % 180)},"ok":true,"items":[${num % 9},${(num + 1) % 9}]}`
      }
      else if (language === 'SH') {
        content = `pnpm exec vitest run tests/collections.test.ts --reporter=verbose # run ${num}\ncargo test --manifest-path src-tauri/Cargo.toml --lib`
      }
      else if (language === 'RS') {
        content = `pub fn clip_batch_${num}(limit: i64) -> Vec<String> {\n    (0..limit).map(|i| format!("clip-{i}")).collect()\n}`
      }
      else if (language === 'HTML') {
        content = `<section class="panel-${num}"><h2>Release ${num}</h2><p>Updated virtual list recycling and search cancellation.</p></section>`
      }
      else if (language === 'CSS') {
        content = `.row-${num} {\n  contain: strict;\n  height: 36px;\n  background-color: var(--tote-surface);\n}`
      }
      else if (language === 'PY') {
        content = `def summarize_clip_${num}(items: list[dict]) -> int:\n    return sum(item.get("byteSize", 0) for item in items if item.get("pinned"))`
      }
      else {
        content = `export function handleBatch${num}(rows: readonly { id: string, updatedAt: number }[]) {\n  const cutoff = Date.now() - 86_400_000 * ${(num % 14) + 1}\n  return rows.filter(r => r.updatedAt >= cutoff).map(r => r.id)\n}`
      }
      byteSize = content.length
    }
    else if (bucket < 62) {
      kind = 'text'
      content = `Note #${num}: Follow up on performance batch ${num % 12} for ${collection ?? 'general triage'}. Verify scroll smoothness, collection ordering, and keyboard navigation on Linux X11 and Wayland.`
      byteSize = content.length
    }
    else if (bucket < 80) {
      kind = 'link'
      content = `https://docs.example.com/releases/v${num % 9}/notes?item=${num}&utm_source=digest&utm_medium=email`
      byteSize = content.length
    }
    else if (bucket < 92) {
      kind = 'image'
      language = 'IMG'
      imagePath = STRESS_THUMB_DATA_URI
      width = 1280
      height = 720
      byteSize = 24_000 + (num % 80_000)
      ocrText = `Screenshot #${num} from ${sourceApp}\nBuild passed in ${(1.2 + (num % 40) * 0.1).toFixed(1)}s`
      content = `Image 1280x720 #${num}`
    }
    else {
      kind = 'color'
      language = 'HEX'
      content = STRESS_COLORS[num % STRESS_COLORS.length]!
      byteSize = content.length
    }

    const preview = kind === 'image'
      ? `Screenshot #${num} (${sourceApp})`
      : content.replace(/\s+/g, ' ').trim().slice(0, 160)

    out[i] = {
      id: `clip-${num}`,
      kind,
      content,
      preview,
      language,
      imagePath,
      width,
      height,
      byteSize,
      ocrText,
      sourceApp,
      contentHash: `stress-${num}`,
      pinned,
      collection,
      mcpShared,
      expiresAt: null,
      createdAt: ts,
      updatedAt: ts,
    }
  }

  return out
}

export function createSeedScratchpads(): Scratchpad[] {
  const now = Date.now()
  return [
    {
      id: 'pad-1',
      title: 'Notes',
      content: '# Bug #412\n\n- Check `content_hash` upsert collision on inline edit\n- Verify `Super+Shift+V` fallback when shortcut is bound\n',
      pinned: true,
      createdAt: now - 3600_000,
      updatedAt: now - 600_000,
    },
    {
      id: 'pad-2',
      title: 'Draft',
      content: '',
      pinned: false,
      createdAt: now - 3500_000,
      updatedAt: now - 3500_000,
    },
    {
      id: 'pad-3',
      title: 'Scratch',
      content: '',
      pinned: false,
      createdAt: now - 3400_000,
      updatedAt: now - 3400_000,
    },
  ]
}

export function createSeedMcpClients(): McpClient[] {
  const now = Date.now()
  return [
    {
      id: 'mcp-1',
      name: 'Claude Code',
      approved: true,
      canRead: true,
      canPush: true,
      canWriteScratchpad: true,
      allowedCollections: null,
      createdAt: now - 86_400_000 * 3,
    },
    {
      id: 'mcp-2',
      name: 'Local client',
      approved: true,
      canRead: true,
      canPush: false,
      canWriteScratchpad: false,
      allowedCollections: ['Work'],
      createdAt: now - 86_400_000,
    },
  ]
}

export function createSeedMcpAuditLog(): McpAuditEntry[] {
  const now = Date.now()
  return [
    {
      id: 'audit-2',
      timestamp: now - 180_000,
      clientName: 'Claude Code',
      toolName: 'tote_get_pinned',
      outcome: 'success',
      clipCount: 3,
      reason: null,
      prevHash: 'seed-hash-1',
      entryHash: 'seed-hash-2',
    },
    {
      id: 'audit-1',
      timestamp: now - 420_000,
      clientName: 'Claude Code',
      toolName: 'tote_read_latest',
      outcome: 'denied',
      clipCount: 0,
      reason: 'tote_read_latest is disabled',
      prevHash: '0'.repeat(64),
      entryHash: 'seed-hash-1',
    },
  ]
}
