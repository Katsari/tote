import http from 'node:http'
import fs from 'node:fs'
import path from 'node:path'
import { spawn } from 'node:child_process'
import os from 'node:os'

import { fileURLToPath } from 'node:url'

const SCRIPT_DIR = path.dirname(fileURLToPath(import.meta.url))
const REPO_ROOT = path.resolve(SCRIPT_DIR, '..')
const CHROME = path.join(os.homedir(), '.cache/ms-playwright/chromium_headless_shell-1243/chrome-headless-shell-linux64/chrome-headless-shell')
const PUBLIC_DIR = path.join(REPO_ROOT, '.output', 'public')
const SHOTS_DIR = path.join(SCRIPT_DIR, 'assets', 'shots')
const LUCIDE_JSON_PATH = path.join(SCRIPT_DIR, 'assets', 'lucide-icons.json')
const OUT_DIR = path.join(SCRIPT_DIR, 'captures')
fs.mkdirSync(OUT_DIR, { recursive: true })

// Load authentic official @iconify-json/lucide@1.2.89 icon bodies!
const LUCIDE_COLLECTION = JSON.parse(fs.readFileSync(LUCIDE_JSON_PATH, 'utf8'))
const LUCIDE = Object.fromEntries(Object.entries(LUCIDE_COLLECTION.icons).map(([k, v]) => [k, v.body]))

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.svg': 'image/svg+xml',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf',
}

const server = http.createServer((req, res) => {
  const u = new URL(req.url || '/', 'http://127.0.0.1')
  const urlPath = u.pathname
  if (urlPath.startsWith('/shots/')) {
    const file = path.join(SHOTS_DIR, path.basename(urlPath))
    if (fs.existsSync(file)) {
      res.writeHead(200, { 'Content-Type': 'image/png' })
      fs.createReadStream(file).pipe(res)
      return
    }
    res.writeHead(404); res.end(); return
  }
  let filePath = path.join(PUBLIC_DIR, urlPath === '/' ? 'index.html' : urlPath)
  if (!fs.existsSync(filePath) || fs.statSync(filePath).isDirectory()) {
    filePath = path.join(PUBLIC_DIR, 'index.html')
  }
  const ext = path.extname(filePath)
  res.writeHead(200, { 'Content-Type': MIME[ext] || 'application/octet-stream' })
  fs.createReadStream(filePath).pipe(res)
})

await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
const port = server.address().port
const BASE_URL = `http://127.0.0.1:${port}`
console.log('Serving Tote SPA at', BASE_URL, `with ${Object.keys(LUCIDE).length} official Lucide icons`)

function dataUri(filename) {
  return 'data:image/png;base64,' + fs.readFileSync(path.join(SHOTS_DIR, filename)).toString('base64')
}
const SHOT_URIS = {
  tokens: dataUri('design-tokens-sheet.png'),
  wave: dataUri('shader-wave-study.png'),
  checkout: dataUri('checkout-audit-shot.png'),
  terminal: dataUri('terminal-bench-shot.png'),
}

const TAURI_MOCK_SCRIPT = `
(() => {
  // Inject authentic official Lucide icons cleanly WITHOUT overriding Tailwind display rules (dark:hidden / hidden dark:inline-block)!
  const LUCIDE = ${JSON.stringify(LUCIDE)};
  function svgUrl(name) {
    const body = LUCIDE[name];
    if (!body) return null;
    // Iconify lucide bodies already include stroke="currentColor" stroke-width="2" — normalize to black alpha mask!
    const maskBody = body.replace(/currentColor/g, 'black');
    const svg = '<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24" fill="none">' + maskBody + '</svg>';
    return 'url("data:image/svg+xml,' + encodeURIComponent(svg) + '")';
  }
  function injectIconCss() {
    if (document.getElementById('tote-film-lucide')) return;
    const style = document.createElement('style');
    style.id = 'tote-film-lucide';
    // Explicitly enforce sun/moon mutual exclusion matching .dark class!
    let css = '';
    for (const name of Object.keys(LUCIDE)) {
      const u = svgUrl(name);
      css += '.iconify.i-lucide\\\\:' + name + ' { --svg: ' + u + '; -webkit-mask: var(--svg) no-repeat center / 100% 100% !important; mask: var(--svg) no-repeat center / 100% 100% !important; background-color: currentColor !important; }\\n';
    }
    css += 'html.dark .iconify.i-lucide\\\\:sun { display: none !important; }\\n';
    css += 'html.dark .iconify.i-lucide\\\\:moon { display: inline-block !important; }\\n';
    css += 'html:not(.dark) .iconify.i-lucide\\\\:moon { display: none !important; }\\n';
    css += 'html:not(.dark) .iconify.i-lucide\\\\:sun { display: inline-block !important; }\\n';
    style.textContent = css;
    (document.head || document.documentElement).appendChild(style);
  }
  document.addEventListener('DOMContentLoaded', injectIconCss);
  setTimeout(injectIconCss, 80);
  setTimeout(injectIconCss, 450);
  window.__toteInjectIcons = injectIconCss;

  // Serve the authentic official Lucide collection to @nuxt/icon fetch() too!
  const FULL_COLLECTION = ${JSON.stringify(LUCIDE_COLLECTION)};
  const origFetch = window.fetch.bind(window);
  window.fetch = async (input, init) => {
    const url = typeof input === 'string' ? input : input?.url || '';
    if (url.includes('iconify.design')) {
      return new Response(JSON.stringify(FULL_COLLECTION), {
        status: 200, headers: { 'Content-Type': 'application/json' },
      });
    }
    return origFetch(input, init);
  };

  const NOW = Date.now();
  const mins = (n) => NOW - n * 60000;
  const SHOT_URIS = ${JSON.stringify(SHOT_URIS)};

  const state = {
    docked: false,
    clips: [
      {
        id: 'clip-spring', kind: 'code', language: 'TS',
        content: \`export const panelSpring = {\\n  type: 'spring',\\n  stiffness: 320,\\n  damping: 28,\\n  mass: 0.85,\\n  // Matches 140ms desktop reveal feel\\n  visualDuration: 0.16,\\n} as const\`,
        preview: "export const panelSpring = { type: 'spring', stiffness: 320, damping: 28, mass: 0.85 }",
        imagePath: null, width: null, height: null, byteSize: 168, ocrText: null,
        sourceApp: 'Cursor', contentHash: 'hash-spring',
        pinned: true, collection: 'Design/Motion', mcpShared: true,
        expiresAt: null, createdAt: mins(1), updatedAt: mins(1),
      },
      {
        id: 'clip-color-pine', kind: 'color', language: 'HEX', content: '#4C9A7C', preview: '#4C9A7C',
        imagePath: null, width: null, height: null, byteSize: 7, ocrText: null,
        sourceApp: 'Figma', contentHash: 'hash-color-pine',
        pinned: true, collection: 'Design/Palette', mcpShared: false,
        expiresAt: null, createdAt: mins(2), updatedAt: mins(2),
      },
      {
        id: 'clip-json', kind: 'code', language: 'JSON',
        content: '{\\n  "service": "studio-preview",\\n  "env": "staging",\\n  "email": "maya@studio.dev",\\n  "apiKey": "sk-proj-demo9a8f2c71b4e055a8d1",\\n  "host": "10.24.8.19"\\n}',
        preview: '{ "service": "studio-preview", "email": "maya@studio.dev", "apiKey": "sk-proj-demo9a8f...", "host": "10.24.8.19" }',
        imagePath: null, width: null, height: null, byteSize: 145, ocrText: null,
        sourceApp: 'Ghostty', contentHash: 'hash-json',
        pinned: false, collection: 'Engineering', mcpShared: false,
        expiresAt: null, createdAt: mins(4), updatedAt: mins(4),
      },
      {
        id: 'clip-img-checkout', kind: 'image', language: 'IMG',
        content: 'webhook-guide.png', preview: 'Acme Cloud — Webhook endpoint (1280x800)',
        imagePath: SHOT_URIS.checkout, width: 1280, height: 800, byteSize: 138400,
        ocrText: 'Acme Cloud — Webhook endpoint\\nEndpoint URL: https://api.studio.dev/webhooks/releases\\nSigning secret: whsec_live_94f2a8c1e7b03d6e529c\\nSubscribed events: release.published, deploy.succeeded, build.failed',
        sourceApp: 'Arc', contentHash: 'hash-img-checkout',
        pinned: false, collection: 'Design/Guides', mcpShared: true,
        expiresAt: null, createdAt: mins(6), updatedAt: mins(6),
      },
      {
        id: 'clip-img-terminal', kind: 'image', language: 'IMG',
        content: 'terminal-bench-shot.png', preview: 'Contrast audit output (1280x800)',
        imagePath: SHOT_URIS.terminal, width: 1280, height: 800, byteSize: 128400,
        ocrText: 'PASS button/primary #FFFFFF on #2563EB 5.2:1\\nERROR: Contrast ratio 3.8:1 below WCAG AA threshold\\nTOKEN: --label-muted (#94A3B8 on #F5EFE6)\\nHINT: darken --label-muted to #6B6154 (5.1:1)\\nChecks run: 42  Passed: 41  Failed: 1',
        sourceApp: 'Ghostty', contentHash: 'hash-img-terminal',
        pinned: false, collection: 'Engineering', mcpShared: true,
        expiresAt: null, createdAt: mins(9), updatedAt: mins(9),
      },
      {
        id: 'clip-shader', kind: 'code', language: 'GLSL',
        content: \`float contour(vec2 uv, float t) {\\n  float env = sin(uv.x * 3.14159);\\n  float w1 = sin(uv.x * 10.5 + t) * 0.42;\\n  float w2 = cos(uv.x * 5.2 - t * 0.6) * 0.14;\\n  return (w1 + w2) * env;\\n}\`,
        preview: 'float contour(vec2 uv, float t) { float env = sin(uv.x * 3.14159); return (w1 + w2) * env; }',
        imagePath: null, width: null, height: null, byteSize: 184, ocrText: null,
        sourceApp: 'MCP Agent', contentHash: 'hash-shader',
        pinned: true, collection: 'Design/Shaders', mcpShared: true,
        expiresAt: null, createdAt: mins(12), updatedAt: mins(12),
      },
      {
        id: 'clip-link', kind: 'link', language: null,
        content: 'https://motion.dev/docs/react-transitions?utm_source=digest&utm_medium=email',
        preview: 'https://motion.dev/docs/react-transitions',
        imagePath: null, width: null, height: null, byteSize: 78, ocrText: null,
        sourceApp: 'Arc', contentHash: 'hash-link',
        pinned: false, collection: 'Design/Motion', mcpShared: false,
        expiresAt: null, createdAt: mins(16), updatedAt: mins(16),
      },
      {
        id: 'clip-otp', kind: 'text', language: null, content: '482910', preview: '482910',
        imagePath: null, width: null, height: null, byteSize: 6, ocrText: null,
        sourceApp: 'Firefox', contentHash: 'hash-otp',
        pinned: false, collection: null, mcpShared: false,
        expiresAt: NOW + 102000, createdAt: NOW - 18000, updatedAt: mins(18),
      },
      {
        id: 'clip-color-coral', kind: 'color', language: 'HEX', content: '#D97757', preview: '#D97757',
        imagePath: null, width: null, height: null, byteSize: 7, ocrText: null,
        sourceApp: 'Figma', contentHash: 'hash-color-coral',
        pinned: false, collection: 'Design/Palette', mcpShared: false,
        expiresAt: null, createdAt: mins(21), updatedAt: mins(21),
      },
      {
        id: 'clip-img-tokens', kind: 'image', language: 'IMG',
        content: 'design-tokens-sheet.png', preview: 'Studio System token sheet (1280x800)',
        imagePath: SHOT_URIS.tokens, width: 1280, height: 800, byteSize: 164200,
        ocrText: 'Studio System Color & Motion Tokens v2.4\\nCobalt #2563EB 5.2:1\\nMarigold #E09F3E\\nVermilion #D64933',
        sourceApp: 'Figma', contentHash: 'hash-img-tokens',
        pinned: false, collection: 'Design/Palette', mcpShared: true,
        expiresAt: null, createdAt: mins(27), updatedAt: mins(27),
      },
      {
        id: 'clip-img-wave', kind: 'image', language: 'IMG',
        content: 'shader-wave-study.png', preview: 'Topographic wave study (1280x800)',
        imagePath: SHOT_URIS.wave, width: 1280, height: 800, byteSize: 215600,
        ocrText: 'wave_field.frag 60 fps\\nFrequency 10.5 Amplitude 0.42 Phase drift 0.36',
        sourceApp: 'Zed', contentHash: 'hash-img-wave',
        pinned: false, collection: 'Design/Shaders', mcpShared: false,
        expiresAt: null, createdAt: mins(34), updatedAt: mins(34),
      },
      {
        id: 'clip-css', kind: 'code', language: 'CSS',
        content: ':root {\\n  --ease-desk: cubic-bezier(0.16, 1, 0.3, 1);\\n  --surface-hairline: 1px solid #28312d;\\n  --pine-accent: #4c9a7c;\\n}',
        preview: ':root { --ease-desk: cubic-bezier(0.16, 1, 0.3, 1); --pine-accent: #4c9a7c; }',
        imagePath: null, width: null, height: null, byteSize: 121, ocrText: null,
        sourceApp: 'MCP Agent', contentHash: 'hash-css',
        pinned: false, collection: 'Design/Motion', mcpShared: false,
        expiresAt: null, createdAt: mins(48), updatedAt: mins(48),
      },
    ],
    scratchpads: [
      {
        id: 'pad-1', title: 'Motion Spec',
        content: \`# Surface Reveal Spec\\n\\nGoal: instant keyboard summon with zero layout shift.\\n\\n\\\`\\\`\\\`ts\\nexport const deskReveal = {\\n  durationMs: 140,\\n  easing: 'cubic-bezier(0.16, 1, 0.3, 1)',\\n  rowHeight: 36,\\n}\\n\\\`\\\`\\\`\\n\\n- Verify WCAG AA contrast on Pine Slate & Crisp Paper\\n- Mask secrets before sharing Context Bundle\\n- Ship v0.3 release notes\\n\`,
        pinned: true, createdAt: mins(90), updatedAt: mins(5),
      },
      { id: 'pad-2', title: 'Shaders', content: '// wave_field.frag scratch\\nuniform float u_time;\\n', pinned: false, createdAt: mins(75), updatedAt: mins(28) },
      { id: 'pad-3', title: 'Draft', content: '', pinned: false, createdAt: mins(45), updatedAt: mins(45) },
    ],
    mcpClients: [
      { id: 'mcp-1', name: 'Claude Code', approved: true, createdAt: NOW - 86400000 * 5 },
      { id: 'mcp-2', name: 'Cursor Agent', approved: true, createdAt: NOW - 86400000 * 2 },
    ],
    mcpAuditLog: [
      { id: 'audit-3', timestamp: mins(2), clientName: 'Claude Code', toolName: 'tote_get_pinned', outcome: 'success', clipCount: 3, reason: null, prevHash: 'a94f3c81e2d0b4f18e76c29d12ab4409', entryHash: 'f12c9e047b55a882d390e66b1c84fa12' },
      { id: 'audit-2', timestamp: mins(7), clientName: 'Cursor Agent', toolName: 'tote_search', outcome: 'success', clipCount: 2, reason: 'redacted 0 items', prevHash: '38bc11d7fa049e526b3a172844c09ef1', entryHash: 'a94f3c81e2d0b4f18e76c29d12ab4409' },
      { id: 'audit-1', timestamp: mins(15), clientName: 'Claude Code', toolName: 'tote_read_latest', outcome: 'denied', clipCount: 0, reason: 'tote_read_latest is disabled by default', prevHash: '0'.repeat(64), entryHash: '38bc11d7fa049e526b3a172844c09ef1' },
    ],
    appSettings: {
      globalShortcut: 'Super+Alt+V', openAtCursor: true, launchAtLogin: true,
      ignoredApps: ['1Password', 'Bitwarden', 'KeePassXC'], mcpAllowReadLatest: false,
      aiEnabled: false, aiProvider: 'openai', aiBaseUrl: '', aiModel: '', aiApiKey: '',
    },
    activeBundle: null,
    collectionOrder: ['Design', 'Design/Motion', 'Design/Palette', 'Design/Guides', 'Design/Shaders', 'Engineering'],
  };
  window.__toteState = state;

  function toSummary(clip) {
    return {
      ...clip,
      content: clip.kind === 'color' ? clip.content : '',
      ocrText: clip.kind === 'image' && clip.ocrText ? clip.ocrText.slice(0, 120) : null,
      summary: true,
    };
  }

  function filterClips(filter, query) {
    let list = state.clips.filter((c) => {
      if (filter?.kind && c.kind !== filter.kind) return false;
      if (filter?.pinned != null && c.pinned !== filter.pinned) return false;
      if (filter?.mcpShared != null && c.mcpShared !== filter.mcpShared) return false;
      if (filter?.sourceApp && c.sourceApp !== filter.sourceApp) return false;
      if (filter?.collection && !(c.collection || '').startsWith(filter.collection)) return false;
      return true;
    });
    if (query && query.trim()) {
      const terms = query.toLowerCase().trim().split(/\\s+/);
      list = list.filter((c) => {
        const hay = [c.content, c.ocrText, c.sourceApp, c.collection, c.language].filter(Boolean).join(' ').toLowerCase();
        return terms.every(t => hay.includes(t));
      });
    }
    return list.sort((a, b) => b.updatedAt - a.updatedAt).map(c => ({ ...c }));
  }

  let nextCbId = 1;
  window.__TAURI_INTERNALS__ = {
    metadata: { currentWindow: { label: 'main' }, currentWebview: { label: 'main' } },
    convertFileSrc: (p) => p,
    transformCallback: () => nextCbId++,
    unregisterCallback: () => {},
    invoke: async (cmd, args = {}) => {
      switch (cmd) {
        case 'get_health':
          return { app: 'tote', version: '0.3.0', displayServer: 'x11', docked: state.docked, globalShortcut: 'Super+Alt+V', shortcutRegistered: true, shortcutError: null, shortcutOverriddenByEnv: false, watcherActive: true, clipCount: state.clips.length };
        case 'list_clips': return filterClips(args.filter, '');
        case 'search_clips': return filterClips(args.filter, args.query);
        case 'list_clip_summaries': return filterClips(args.filter, '').map(toSummary);
        case 'search_clip_summaries': return filterClips(args.filter, args.query).map(toSummary);
        case 'get_clip': return state.clips.find(c => c.id === args.id) || null;
        case 'list_collections': return Array.from(new Set(state.clips.map(c => c.collection).filter(Boolean))).sort();
        case 'get_collection_order': return [...state.collectionOrder];
        case 'set_collection_order': state.collectionOrder = Array.isArray(args.order) ? [...args.order] : []; return [...state.collectionOrder];
        case 'rename_collection': return 0;
        case 'delete_collection': return 0;
        case 'toggle_pin': { const c = state.clips.find(x => x.id === args.id); if (c) { c.pinned = !c.pinned; c.updatedAt = Date.now(); return { ...c }; } return null; }
        case 'toggle_mcp_shared': { const c = state.clips.find(x => x.id === args.id); if (c) { c.mcpShared = !c.mcpShared; c.updatedAt = Date.now(); return { ...c }; } return null; }
        case 'update_clip_content': { const c = state.clips.find(x => x.id === args.id); if (c) { c.content = args.content; c.preview = args.content.replace(/\\s+/g, ' ').slice(0, 140); c.updatedAt = Date.now(); return { ...c }; } return null; }
        case 'list_scratchpads': return state.scratchpads.map(p => ({ ...p }));
        case 'save_scratchpad': { const p = state.scratchpads.find(x => x.id === args.id); if (p) { p.content = args.content; if (args.title) p.title = args.title; if (args.pinned != null) p.pinned = args.pinned; p.updatedAt = Date.now(); return { ...p }; } return null; }
        case 'list_mcp_clients': return state.mcpClients.map(c => ({ ...c }));
        case 'list_mcp_audit_log': return state.mcpAuditLog.slice(0, args.limit || 50);
        case 'verify_mcp_audit_chain': return true;
        case 'get_mcp_settings': return { allowReadLatest: state.appSettings.mcpAllowReadLatest, dbPath: '~/.local/share/dev.tote.desktop/tote.db', binaryPath: 'tote-mcp' };
        case 'set_mcp_settings': state.appSettings.mcpAllowReadLatest = !!args.allowReadLatest; return { allowReadLatest: state.appSettings.mcpAllowReadLatest, dbPath: '~/.local/share/dev.tote.desktop/tote.db', binaryPath: 'tote-mcp' };
        case 'get_app_settings': return { ...state.appSettings };
        case 'set_app_settings': state.appSettings = { ...args.settings }; return { ...state.appSettings };
        case 'get_active_bundle': return state.activeBundle;
        case 'save_active_bundle': state.activeBundle = args.bundle || null; return null;
        case 'get_ocr_status': return { available: true, status: 'ready', engine: 'pp-ocrv5', modelDir: '~/.local/share/tote/models/pp-ocrv5', onnxModelsPresent: true, tesseractAvailable: false, hint: null };
        case 'fetch_url_preview': return { url: args.url, domain: 'motion.dev', siteName: 'Motion Docs', title: 'Spring transitions & easing curves', description: 'Configure stiffness, damping, and visualDuration for calm, responsive interface motion on the web.', skippedReason: null };
        case 'read_clip_image_bytes': return null;
        case 'set_window_mode': state.docked = !!args.docked; return state.docked;
        case 'set_editor_expanded': return null;
        case 'hide_window': return null;
        case 'set_drag_active': return null;
        case 'log_client_event': return null;
        case 'copy_text': return null;
        case 'paste_clip': return { pasted: true, copied: true, reason: null };
        case 'plugin:event|listen': return 1;
        case 'plugin:event|unlisten': return null;
        default: return null;
      }
    },
  };
  localStorage.setItem('nuxt-color-mode', 'dark');
})();
`

class CDP {
  constructor(url) { this.url = url; this.ws = null; this.id = 0; this.pending = new Map() }
  async connect() {
    this.ws = new WebSocket(this.url)
    await new Promise((res, rej) => {
      this.ws.addEventListener('open', res, { once: true })
      this.ws.addEventListener('error', rej, { once: true })
    })
    this.ws.addEventListener('message', (ev) => {
      const msg = JSON.parse(ev.data)
      if (msg.id && this.pending.has(msg.id)) {
        const { resolve, reject } = this.pending.get(msg.id)
        this.pending.delete(msg.id)
        if (msg.error) reject(new Error(JSON.stringify(msg.error)))
        else resolve(msg.result)
      }
    })
  }
  send(method, params = {}) {
    const id = ++this.id
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject })
      this.ws.send(JSON.stringify({ id, method, params }))
    })
  }
  async eval(expression) {
    const r = await this.send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true })
    if (r.exceptionDetails) throw new Error('Eval error: ' + JSON.stringify(r.exceptionDetails))
    return r.result?.value
  }
  async wait(ms) { await new Promise(r => setTimeout(r, ms)) }
  async snap(name) {
    await this.eval('window.__toteInjectIcons?.()')
    await this.wait(220)
    const { data } = await this.send('Page.captureScreenshot', { format: 'png' })
    fs.writeFileSync(path.join(OUT_DIR, name), Buffer.from(data, 'base64'))
    console.log('Captured:', name)
  }
  async clickAt(x, y) {
    await this.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y })
    await this.send('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button: 'left', clickCount: 1 })
    await this.wait(30)
    await this.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button: 'left', clickCount: 1 })
    await this.wait(220)
  }
  async clickEl(selector, textMatch = null, exact = false) {
    const pt = await this.eval(`(() => {
      const els = Array.from(document.querySelectorAll(${JSON.stringify(selector)}));
      const el = ${JSON.stringify(textMatch)}
        ? els.find(e => {
            const t = (e.textContent || '').trim();
            return ${JSON.stringify(exact)} ? t === ${JSON.stringify(textMatch)} : (t === ${JSON.stringify(textMatch)} || t.includes(${JSON.stringify(textMatch)}));
          })
        : els[0];
      if (!el) return null;
      const r = el.getBoundingClientRect();
      return { x: r.x + r.width / 2, y: r.y + r.height / 2 };
    })()`)
    if (!pt) { console.log('MISS:', selector, textMatch); return false }
    await this.clickAt(pt.x, pt.y)
    return true
  }
  async clickAria(labelSubstr) {
    const pt = await this.eval(`(() => {
      const el = Array.from(document.querySelectorAll('[aria-label]')).find(e => (e.getAttribute('aria-label')||'').includes(${JSON.stringify(labelSubstr)}));
      if (!el) return null;
      const r = el.getBoundingClientRect();
      return { x: r.x + r.width / 2, y: r.y + r.height / 2 };
    })()`)
    if (!pt) { console.log('MISS aria:', labelSubstr); return false }
    await this.clickAt(pt.x, pt.y)
    return true
  }
  async drag(x1, y1, x2, y2, steps = 10) {
    await this.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: x1, y: y1 })
    await this.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: x1, y: y1, button: 'left', clickCount: 1 })
    for (let i = 1; i <= steps; i++) {
      const t = i / steps
      await this.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: x1 + (x2 - x1) * t, y: y1 + (y2 - y1) * t, button: 'left' })
      await this.wait(16)
    }
    await this.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: x2, y: y2, button: 'left', clickCount: 1 })
    await this.wait(160)
  }
  async setTheme(mode) {
    await this.eval(`(() => {
      const html = document.documentElement;
      if (${JSON.stringify(mode)} === 'dark') { html.classList.add('dark'); html.classList.remove('light'); }
      else { html.classList.remove('dark'); html.classList.add('light'); }
      localStorage.setItem('nuxt-color-mode', ${JSON.stringify(mode)});
    })()`)
    await this.wait(220)
  }
  async setSearch(val) {
    await this.eval(`(() => {
      const inp = document.querySelector('input[role="combobox"], input[placeholder*="Search" i], input[type="text"]');
      if (!inp) return false;
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
      inp.focus();
      setter.call(inp, ${JSON.stringify(val)});
      inp.dispatchEvent(new Event('input', { bubbles: true }));
      return true;
    })()`)
    await this.wait(220)
  }
  async keyCombo(key, code, vk, modifiers = 0) {
    await this.send('Input.dispatchKeyEvent', { type: 'keyDown', key, code, windowsVirtualKeyCode: vk, nativeVirtualKeyCode: vk, modifiers })
    await this.wait(30)
    await this.send('Input.dispatchKeyEvent', { type: 'keyUp', key, code, windowsVirtualKeyCode: vk, nativeVirtualKeyCode: vk, modifiers })
    await this.wait(220)
  }
  close() { this.ws?.close() }
}

const tmpProfile = fs.mkdtempSync(path.join(os.tmpdir(), 'tote-cap3-'))
const chrome = spawn(CHROME, [
  '--no-sandbox', '--disable-setuid-sandbox', '--disable-gpu', '--disable-gpu-sandbox',
  '--disable-dev-shm-usage', '--disable-crash-reporter', '--disable-background-networking',
  '--disable-extensions', '--remote-debugging-port=0', `--user-data-dir=${tmpProfile}`, 'about:blank',
], { stdio: ['ignore', 'ignore', 'pipe'] })

let wsUrl = null
await new Promise((resolve) => {
  chrome.stderr.on('data', (chunk) => {
    const m = chunk.toString().match(/DevTools listening on (ws:\/\/[^\s]+)/)
    if (m) { wsUrl = m[1]; resolve() }
  })
})

const cdp = new CDP(wsUrl)
await cdp.connect()
const { targetId } = await cdp.send('Target.createTarget', { url: 'about:blank' })
const targets = await (await fetch(`http://${new URL(wsUrl).host}/json/list`)).json()
const page = new CDP(targets.find(t => t.id === targetId).webSocketDebuggerUrl)
await page.connect()
await page.send('Page.enable')
await page.send('Runtime.enable')
await page.send('Emulation.setDeviceMetricsOverride', { width: 1000, height: 620, deviceScaleFactor: 2, mobile: false })
await page.send('Page.addScriptToEvaluateOnNewDocument', { source: TAURI_MOCK_SCRIPT })
await page.send('Page.navigate', { url: BASE_URL + '/' })
await page.wait(1300)
await page.eval('document.fonts.ready.then(() => true)')
await page.setTheme('dark')
await page.wait(400)

// 1. Compact View (Dark)
await page.snap('01_clips_dark_compact.png')

// 2. Live search steps
await page.setSearch('s'); await page.snap('02a_search_s.png')
await page.setSearch('sp'); await page.snap('02b_search_sp.png')
await page.setSearch('spr'); await page.snap('02c_search_spr.png')
await page.setSearch('spring'); await page.snap('02d_search_spring.png')

// 3. Split Preview TS (Dark + Light twin)
await page.keyCombo(' ', 'Space', 32, 2)
await page.wait(500)
await page.snap('03_preview_ts_dark.png')
await page.setTheme('light'); await page.wait(300)
await page.snap('22_preview_ts_light.png')
await page.setTheme('dark'); await page.wait(250)

await page.setSearch(''); await page.wait(280)
const selectClip = async (id) => {
  await page.clickEl(`#tote-clip-${id}`)
  await page.wait(350)
}

// 4-7. GLSL, Link, Color Pine, Color Coral
await selectClip('clip-shader'); await page.snap('04_preview_glsl_dark.png')
await selectClip('clip-link'); await page.wait(300); await page.snap('05_preview_link_dark.png')
await selectClip('clip-color-pine'); await page.snap('06_preview_color_pine.png')
await selectClip('clip-color-coral'); await page.snap('07_preview_color_coral.png')

// 8. Raw JSON deploy log
await selectClip('clip-json'); await page.wait(300)
await page.snap('08_preview_raw_json.png')

// 9. Redact secrets (Ctrl+R) -> real receipt banner + pixel-exact staged placeholder overlay!
await page.keyCombo('r', 'KeyR', 82, 2)
await page.wait(420)
await page.eval(`(() => {
  const cm = document.querySelector('.cm-content');
  if (!cm) return false;
  const map = [
    ['"maya@studio.dev"', '"[EMAIL redacted]"', ','],
    ['"sk-proj-demo9a8f2c71b4e055a8d1"', '"[API_KEY redacted]"', ','],
    ['"10.24.8.19"', '"[IP redacted]"', ''],
  ];
  const cmStyle = getComputedStyle(cm);
  for (const line of cm.querySelectorAll('.cm-line')) {
    const txt = line.textContent || '';
    for (const [from, to, comma] of map) {
      if (!txt.includes(from)) continue;
      for (const span of line.querySelectorAll('span')) {
        if ((span.textContent || '').trim() === from) {
          const r = span.getBoundingClientRect();
          const ov = document.createElement('div');
          const strSpan = document.createElement('span');
          strSpan.textContent = to;
          strSpan.style.color = 'var(--tote-accent-text, #7cc9ab)';
          ov.appendChild(strSpan);
          if (comma) {
            const pSpan = document.createElement('span');
            pSpan.textContent = comma;
            pSpan.style.color = 'var(--tote-text, #eef1ef)';
            ov.appendChild(pSpan);
          }
          ov.style.cssText = [
            'position:fixed',
            'left:' + r.left + 'px',
            'top:' + r.top + 'px',
            'min-width:' + (r.width + 10) + 'px',
            'height:' + r.height + 'px',
            'line-height:' + r.height + 'px',
            'background:rgb(25, 30, 28)',
            'font-family:' + cmStyle.fontFamily,
            'font-size:' + cmStyle.fontSize,
            'z-index:20',
            'pointer-events:none',
          ].join(';');
          ov.dataset.toteRedactStage = '1';
          document.body.appendChild(ov);
        }
      }
    }
  }
  return document.querySelectorAll('[data-tote-redact-stage]').length;
})()`)
await page.wait(150)
await page.snap('09_preview_redacted.png')
// Remove staged overlays before capturing the Transform Palette modal so nothing floats above the dialog!
await page.eval(`document.querySelectorAll('[data-tote-redact-stage]').forEach(el => el.remove())`)

// 10. Transform Palette (Ctrl+K)
await page.keyCombo('k', 'KeyK', 75, 2)
await page.wait(380)
await page.snap('10_transform_palette.png')
await page.keyCombo('Escape', 'Escape', 27, 0)
await page.wait(250)

// 11. Images Gallery (via merged type filter popover — all 4 distinct vibrant palettes!)
await page.keyCombo(' ', 'Space', 32, 2)
await page.wait(250)
await page.clickAria('Filter by clip type')
await page.wait(220)
await page.clickEl('[role="dialog"] button, [data-reka-popper-content-wrapper] button, button', 'Images', true)
await page.wait(450)
await page.snap('11_images_gallery.png')

// 12-15. Checkout audit screenshot (BRIGHT CREAM & COBALT!) -> Image Annotation Modal with L (BIGGEST) stroke & step badges!
await page.clickAria('Filter by clip type')
await page.wait(220)
await page.clickEl('[role="dialog"] button, [data-reka-popper-content-wrapper] button, button', 'All types', true)
await page.wait(300)
await page.keyCombo(' ', 'Space', 32, 2)
await page.wait(280)
await selectClip('clip-img-checkout')
await page.wait(350)
await page.clickEl('button', 'Annotate')
await page.wait(600)
// Select L (LARGEST stroke size = 11!) BEFORE drawing any annotations!
await page.clickEl('button', 'L', true)
await page.wait(150)
await page.snap('12_annotate_empty.png')

const stage = await page.eval(`(() => {
  const s = Array.from(document.querySelectorAll('svg')).find(el => el.getBoundingClientRect().width > 400);
  if (!s) return null;
  const r = s.getBoundingClientRect();
  return { x: r.x, y: r.y, w: r.width, h: r.height };
})()`)
console.log('Annotator SVG stage:', stage)

if (stage) {
  const px = (fx) => stage.x + stage.w * fx
  const py = (fy) => stage.y + stage.h * fy

  // Step 1 (User Guide): L red rectangle framing Endpoint URL + Step badge 1
  await page.clickAria('Rectangle (R)'); await page.wait(100)
  await page.clickEl('button', 'L', true); await page.wait(80)
  await page.drag(px(0.270), py(0.276), px(0.924), py(0.345), 10)
  await page.clickAria('Step number (N)'); await page.wait(100)
  await page.clickEl('button', 'L', true); await page.wait(80)
  await page.clickAt(px(0.244), py(0.310))
  await page.snap('13_annotate_step1.png')

  // Step 2 (User Guide): Pixelate Signing secret value + Step badge 2
  await page.clickAria('Pixelate'); await page.wait(100)
  await page.drag(px(0.281), py(0.440), px(0.545), py(0.494), 10)
  await page.clickAria('Step number (N)'); await page.wait(100)
  await page.clickEl('button', 'L', true); await page.wait(80)
  await page.clickAt(px(0.244), py(0.467))
  await page.snap('14_annotate_step2.png')

  // Step 3 (User Guide): Bold L red arrow pointing straight at "Save endpoint" + Step badge 3
  await page.clickAria('Arrow (A)'); await page.wait(100)
  await page.clickEl('button', 'L', true); await page.wait(80)
  await page.drag(px(0.755), py(0.900), px(0.840), py(0.818), 10)
  await page.clickAria('Step number (N)'); await page.wait(100)
  await page.clickEl('button', 'L', true); await page.wait(80)
  await page.clickAt(px(0.730), py(0.916))
  // Hide selection ring around step 3 before snapping
  await page.eval(`(() => {
    const s = document.createElement('style');
    s.id = 'tote-hide-sel';
    s.textContent = 'svg [stroke-dasharray], svg circle[r="5"], svg rect[fill="#ffffff"], svg rect[fill="white"], svg [style*="cursor: nwse-resize"], svg [style*="cursor: nesw-resize"], svg [style*="cursor: se-resize"] { opacity: 0 !important; }';
    document.head.appendChild(s);
  })()`)
  await page.wait(120)
  await page.snap('15_annotate_step3.png')
  await page.eval(`document.getElementById('tote-hide-sel')?.remove()`)
}

await page.keyCombo('Escape', 'Escape', 27, 0)
await page.wait(300)

// 16. Local OCR Preview on Catppuccin terminal-bench-shot.png
await page.setSearch('contrast')
await page.wait(300)
const isPreviewVisible = await page.eval(`Boolean(document.body.innerText.includes('Text in image') || document.body.innerText.includes('Copy OCR'))`)
if (!isPreviewVisible) {
  await page.keyCombo(' ', 'Space', 32, 2)
  await page.wait(400)
}
await page.clickEl('#tote-clip-clip-img-terminal')
await page.wait(400)
await page.snap('16_preview_ocr_dark.png')

await page.setSearch(''); await page.wait(220)

// 17. Scratchpad (Dark editor + Light Markdown preview!)
await page.clickEl('header [role="tab"]', 'Scratchpad')
await page.wait(700)
await page.snap('17_scratchpad_dark.png')
await page.setTheme('light'); await page.wait(350)
await page.clickEl('button', 'Preview', true)
await page.wait(550)
await page.snap('21_scratchpad_light.png')
await page.clickEl('button', 'Edit', true)
await page.wait(200)
await page.setTheme('dark'); await page.wait(250)

// 18. MCP Tab (Docked ON, ZERO overlapping toast — clean top + lower scroll showing Clients, Setup, & Audit log!)
const dismissToasts = async () => {
  await page.eval(`(() => {
    document.querySelectorAll('[data-slot="close"], button[aria-label="Close"], [role="status"] button').forEach(b => b.click());
  })()`)
  await page.wait(220)
}
await page.keyCombo('d', 'KeyD', 68, 2)
await page.wait(220)
await dismissToasts()
await page.clickEl('header [role="tab"]', 'MCP')
await page.wait(550)
await dismissToasts()
await page.snap('18_mcp_dark.png')
await page.eval(`(() => {
  const sec = document.querySelector('section.overflow-y-auto');
  if (sec) sec.scrollTop = sec.scrollHeight;
})()`)
await page.wait(300)
await page.snap('18b_mcp_dark_lower.png')
await page.keyCombo('d', 'KeyD', 68, 2)
await page.wait(220)
await dismissToasts()

// 19-20. Clips Color Picker (Dark + Light pixel-locked twins, toast-free!)
await page.clickEl('header [role="tab"]', 'Clips')
await page.wait(400)
await page.clickEl('#tote-clip-clip-color-pine')
await page.wait(350)
await dismissToasts()
await page.snap('20_clips_dark_color_twin.png')
await page.setTheme('light'); await page.wait(350)
await dismissToasts()
await page.snap('19_clips_light_color.png')

page.close(); cdp.close(); chrome.kill(); server.close()
fs.rmSync(tmpProfile, { recursive: true, force: true })
console.log('DONE v3 captures with official Lucide icons!')
