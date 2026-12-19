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

const HERO_ONLY = process.argv.includes('--hero-only')
if (!HERO_ONLY) {
  for (const f of fs.readdirSync(OUT_DIR)) {
    if (f.endsWith('.png')) fs.unlinkSync(path.join(OUT_DIR, f))
  }
}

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
console.log('Serving Tote v0.4.0 SPA at', BASE_URL, `with ${Object.keys(LUCIDE).length} official Lucide icons`)

function dataUri(filename) {
  return 'data:image/png;base64,' + fs.readFileSync(path.join(SHOTS_DIR, filename)).toString('base64')
}
const SHOT_URIS = {
  checkout: dataUri('loom-checkout-shot.png'),
  palette: dataUri('loom-brand-palette.png'),
  terminal: dataUri('loom-inventory-terminal.png'),
  storefront: dataUri('loom-storefront-card.png'),
}

const TAURI_MOCK_SCRIPT = `
(() => {
  const LUCIDE = ${JSON.stringify(LUCIDE)};
  function svgUrl(name) {
    const body = LUCIDE[name];
    if (!body) return null;
    const maskBody = body.replace(/currentColor/g, 'black');
    const svg = '<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24" fill="none">' + maskBody + '</svg>';
    return 'url("data:image/svg+xml,' + encodeURIComponent(svg) + '")';
  }
  function injectIconCss() {
    if (document.getElementById('tote-film-lucide')) return;
    const style = document.createElement('style');
    style.id = 'tote-film-lucide';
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

  const IMAGE_BASE = '/home/elena/.local/share/dev.tote.desktop/images/';
  const SHOT_PATHS = {
    checkout: IMAGE_BASE + 'loom-checkout-shot.png',
    palette: IMAGE_BASE + 'loom-brand-palette.png',
    terminal: IMAGE_BASE + 'loom-inventory-terminal.png',
    storefront: IMAGE_BASE + 'loom-storefront-card.png',
  };

  const state = {
    docked: false,
    clips: ${JSON.stringify([
      {
        id: 'clip-notes', kind: 'code', language: 'MD',
        content: '# Weekly Notes\n\nQuick reminders before Friday afternoon.\n\n- [x] Send updated invoice to Maya\n- [x] Book train tickets to Portland\n- [ ] Pick up coffee beans and olive oil\n- [ ] Share checkout screenshots with the team',
        preview: '# Weekly Notes: Quick reminders before Friday afternoon.',
        imagePath: null, width: null, height: null, byteSize: 214, ocrText: null,
        sourceApp: 'Notes', contentHash: 'hash-notes',
        pinned: true, collection: 'Personal', mcpShared: false,
        expiresAt: null, createdAt: -1, updatedAt: -1,
      },
      {
        id: 'clip-shipping', kind: 'code', language: 'TS',
        content: "const FREE_SHIPPING_THRESHOLD_CENTS = 40_00\nconst STANDARD_RATE_CENTS = 5_00\nconst HEAVY_PARCEL_SURCHARGE_CENTS = 4_50\n\nexport function calculateShipping(input: ShippingQuoteInput): ShippingQuote {\n  const { subtotalCents, totalWeightGrams, zone } = input\n  if (subtotalCents < 0 || totalWeightGrams < 0) {\n    throw new RangeError('Cart values must be non-negative')\n  }\n  if (zone === 'domestic' && subtotalCents >= FREE_SHIPPING_THRESHOLD_CENTS) {\n    return { currency: 'USD', amountCents: 0, tier: 'free' }\n  }\n  const surcharge = totalWeightGrams > 1500 ? HEAVY_PARCEL_SURCHARGE_CENTS : 0\n  return { currency: 'USD', amountCents: STANDARD_RATE_CENTS + surcharge, tier: 'standard' }\n}",
        preview: 'export function calculateShipping(input: ShippingQuoteInput): ShippingQuote { ... }',
        imagePath: null, width: null, height: null, byteSize: 542, ocrText: null,
        sourceApp: 'Cursor', contentHash: 'hash-shipping',
        pinned: true, collection: 'Loom/Checkout', mcpShared: true,
        expiresAt: null, createdAt: -2, updatedAt: -2,
      },
      {
        id: 'clip-color-terracotta', kind: 'color', language: 'HEX', content: '#1B4332', preview: '#1B4332',
        imagePath: null, width: null, height: null, byteSize: 7, ocrText: null,
        sourceApp: 'Figma', contentHash: 'hash-color-forest',
        pinned: true, collection: 'Loom/Brand', mcpShared: false,
        expiresAt: null, createdAt: -3, updatedAt: -3,
      },
      {
        id: 'clip-file-spec', kind: 'file', language: 'PDF',
        content: '/Users/elena/loom-carry/specs/canvas-tote-spec.pdf',
        preview: 'canvas-tote-spec.pdf',
        imagePath: null, width: null, height: null, byteSize: 284160, ocrText: null,
        sourceApp: 'Files', contentHash: 'hash-file-spec',
        pinned: false, collection: 'Loom/Specs', mcpShared: false,
        expiresAt: null, createdAt: -4, updatedAt: -4,
      },
      {
        id: 'clip-json', kind: 'code', language: 'JSON',
        content: '{\n  "store": "loomcarry.shop",\n  "event": "order.checkout_failed",\n  "sku": "LC-TOTE-14",\n  "email": "orders@loomcarry.shop",\n  "apiKey": "sk-live-94f2a8c1e7b03d6e529c",\n  "ip": "203.0.113.42"\n}',
        preview: '{ "store": "loomcarry.shop", "sku": "LC-TOTE-14", "apiKey": "sk-live-94f2a8c1...", "ip": "203.0.113.42" }',
        imagePath: null, width: null, height: null, byteSize: 186, ocrText: null,
        sourceApp: 'Ghostty', contentHash: 'hash-json',
        pinned: false, collection: 'Loom/Checkout', mcpShared: false,
        expiresAt: null, createdAt: -5, updatedAt: -5,
      },
      {
        id: 'clip-img-checkout', kind: 'image', language: 'IMG',
        content: 'loom-checkout-shot.png', preview: 'Loom & Carry Order Checkout (1280x800)',
        imagePath: '__SHOT_CHECKOUT__', width: 1280, height: 800, byteSize: 142800,
        ocrText: 'Loom & Carry Checkout, Order #LC-4092\nMarket Tote 14 oz, Natural Ecru\nSKU LC-TOTE-14, Qty 2, $44.00\nPromo code: CARRY15 (Invalid code)\nStandard shipping (free over $40): $5.00\nTotal: $49.00',
        sourceApp: 'Firefox', contentHash: 'hash-img-checkout',
        pinned: false, collection: 'Loom/Checkout', mcpShared: true,
        expiresAt: null, createdAt: -7, updatedAt: -7,
      },
      {
        id: 'clip-md-policy', kind: 'code', language: 'MD',
        content: '# Shipping and Returns\n\nDomestic orders over **$40 USD** ship free.\n\n- **Market Tote (14 oz):** ships in 1 to 2 business days\n- **Studio Carry (16 oz):** waxed canvas, hand-finished\n- [x] Free domestic shipping threshold verified\n- [ ] Fix promo code `CARRY15` on 14 oz totes',
        preview: '# Shipping and Returns: Domestic orders over $40 USD ship free.',
        imagePath: null, width: null, height: null, byteSize: 248, ocrText: null,
        sourceApp: 'Obsidian', contentHash: 'hash-md-policy',
        pinned: false, collection: 'Loom/Docs', mcpShared: true,
        expiresAt: null, createdAt: -9, updatedAt: -9,
      },
      {
        id: 'clip-img-terminal', kind: 'image', language: 'IMG',
        content: 'loom-inventory-terminal.png', preview: 'Vitest shipping failure (1280x800)',
        imagePath: '__SHOT_TERMINAL__', width: 1280, height: 800, byteSize: 118400,
        ocrText: 'FAIL src/lib/shipping.test.ts > waives domestic shipping at $40.00 subtotal\nSKU: LC-TOTE-14 (Market Tote 14 oz x 2, subtotalCents: 4400)\nExpected: 0  Received: 500\nat calculateShipping (src/lib/shipping.ts:24:12)',
        sourceApp: 'Ghostty', contentHash: 'hash-img-terminal',
        pinned: false, collection: 'Loom/Checkout', mcpShared: true,
        expiresAt: null, createdAt: -11, updatedAt: -11,
      },
      {
        id: 'clip-img-palette', kind: 'image', language: 'IMG',
        content: 'loom-brand-palette.png', preview: 'Loom & Carry colorways spec (1280x800)',
        imagePath: '__SHOT_PALETTE__', width: 1280, height: 800, byteSize: 158900,
        ocrText: 'Loom & Carry colorways and fabric spec\nForest Canvas #1B4332\nSlate Webbing #3F4752\nMarket Tote LC-TOTE-14 14 oz duck',
        sourceApp: 'Figma', contentHash: 'hash-img-palette',
        pinned: false, collection: 'Loom/Brand', mcpShared: false,
        expiresAt: null, createdAt: -14, updatedAt: -14,
      },
      {
        id: 'clip-img-storefront', kind: 'image', language: 'IMG',
        content: 'loom-storefront-card.png', preview: 'Loom & Carry storefront (1280x800)',
        imagePath: '__SHOT_STOREFRONT__', width: 1280, height: 800, byteSize: 168200,
        ocrText: 'Loom & Carry Heavyweight canvas, built for daily carry\nMarket Tote 14 oz LC-TOTE-14 $22\nStudio Carry 16 oz LC-TOTE-16 $32\nEveryday Carry 12 oz LC-TOTE-12 $18',
        sourceApp: 'Figma', contentHash: 'hash-img-storefront',
        pinned: false, collection: 'Loom/Brand', mcpShared: false,
        expiresAt: null, createdAt: -18, updatedAt: -18,
      },
      {
        id: 'clip-color-mauve', kind: 'color', language: 'HEX', content: '#A985E6', preview: '#A985E6',
        imagePath: null, width: null, height: null, byteSize: 7, ocrText: null,
        sourceApp: 'Figma', contentHash: 'hash-color-mauve',
        pinned: false, collection: 'Loom/Brand', mcpShared: false,
        expiresAt: null, createdAt: -21, updatedAt: -21,
      },
      {
        id: 'clip-sql', kind: 'code', language: 'SQL',
        content: "SELECT sku, title, stock_qty\nFROM inventory_items\nWHERE category = 'canvas-tote'\n  AND stock_qty < 25\nORDER BY stock_qty ASC;",
        preview: "SELECT sku, title, stock_qty FROM inventory_items WHERE category = 'canvas-tote'",
        imagePath: null, width: null, height: null, byteSize: 118, ocrText: null,
        sourceApp: 'MCP Agent', contentHash: 'hash-sql',
        pinned: false, collection: 'Loom/Checkout', mcpShared: false,
        expiresAt: null, createdAt: -24, updatedAt: -24,
      },
      {
        id: 'clip-otp', kind: 'text', language: null, content: '619482', preview: '619482',
        imagePath: null, width: null, height: null, byteSize: 6, ocrText: null,
        sourceApp: 'Firefox', contentHash: 'hash-otp',
        pinned: false, collection: null, mcpShared: false,
        expiresAt: 104000, createdAt: -26, updatedAt: -26,
      },
    ])}.map((c) => ({
      ...c,
      imagePath: c.imagePath === '__SHOT_CHECKOUT__' ? SHOT_PATHS.checkout
        : c.imagePath === '__SHOT_TERMINAL__' ? SHOT_PATHS.terminal
        : c.imagePath === '__SHOT_PALETTE__' ? SHOT_PATHS.palette
        : c.imagePath === '__SHOT_STOREFRONT__' ? SHOT_PATHS.storefront
        : c.imagePath,
      createdAt: mins(Math.abs(c.createdAt)),
      updatedAt: mins(Math.abs(c.updatedAt)),
      expiresAt: c.expiresAt ? NOW + c.expiresAt : null,
    })),
    scratchpads: ${JSON.stringify([
      {
        id: 'pad-1', title: 'Checkout Fix',
        content: "# Context Bundle: Checkout Shipping Fix\n\nTwo bugs spotted on `LC-TOTE-14` ($96.00 subtotal):\n\n```ts\nif (zone === 'domestic' && subtotalCents >= FREE_SHIPPING_THRESHOLD_CENTS) {\n  return { currency: 'USD', amountCents: 0, tier: 'free' }\n}\n```\n\n- [x] Redacted `API_KEY`, `EMAIL`, and `IP` from webhook log\n- [x] Pixelated customer address on `loom-checkout-shot.png`\n- [ ] Allow `CARRY15` on 14 oz Market Tote\n",
        pinned: true, createdAt: -80, updatedAt: -4,
      },
      { id: 'pad-2', title: 'Release', content: '## v0.4.0 Storefront Checklist\n- Update shipping threshold\n- Verify Stripe webhook signature\n', pinned: false, createdAt: -65, updatedAt: -25 },
      { id: 'pad-3', title: 'Scratch', content: '', pinned: false, createdAt: -40, updatedAt: -40 },
    ])}.map((p) => ({ ...p, createdAt: mins(Math.abs(p.createdAt)), updatedAt: mins(Math.abs(p.updatedAt)) })),
    mcpClients: [
      { id: 'mcp-1', name: 'Claude Code', approved: true, createdAt: NOW - 86400000 * 5 },
      { id: 'mcp-2', name: 'Cursor Agent', approved: true, createdAt: NOW - 86400000 * 2 },
    ],
    mcpAuditLog: [
      { id: 'audit-3', timestamp: mins(1), clientName: 'Claude Code', toolName: 'tote_bundle', outcome: 'success', clipCount: 3, reason: 'redacted 3 secrets', prevHash: 'a94f3c81e2d0b4f18e76c29d12ab4409', entryHash: 'f12c9e047b55a882d390e66b1c84fa12' },
      { id: 'audit-2', timestamp: mins(6), clientName: 'Cursor Agent', toolName: 'tote_search', outcome: 'success', clipCount: 2, reason: 'query: LC-TOTE-14', prevHash: '38bc11d7fa049e526b3a172844c09ef1', entryHash: 'a94f3c81e2d0b4f18e76c29d12ab4409' },
      { id: 'audit-1', timestamp: mins(14), clientName: 'Claude Code', toolName: 'tote_read_latest', outcome: 'denied', clipCount: 0, reason: 'tote_read_latest is disabled by default', prevHash: '0'.repeat(64), entryHash: '38bc11d7fa049e526b3a172844c09ef1' },
    ],
    appSettings: {
      globalShortcut: 'Super+Alt+V', openAtCursor: true, launchAtLogin: true,
      ignoredApps: ['1Password', 'Bitwarden', 'KeePassXC'], mcpAllowReadLatest: false,
      aiEnabled: false, aiProvider: 'openai', aiBaseUrl: '', aiModel: '', aiApiKey: '',
    },
    activeBundle: null,
    collectionOrder: ['Loom', 'Loom/Checkout', 'Loom/Brand', 'Loom/Specs', 'Loom/Docs'],
  };
  window.__toteState = state;

  function toSummary(clip) {
    return {
      ...clip,
      content: clip.kind === 'color' || clip.kind === 'file' ? clip.content : '',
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
        const hay = [c.content, c.preview, c.ocrText, c.sourceApp, c.collection, c.language].filter(Boolean).join(' ').toLowerCase();
        return terms.every(t => hay.includes(t));
      });
    }
    return list.sort((a, b) => b.updatedAt - a.updatedAt).map(c => ({ ...c }));
  }

  let nextCbId = 1;
  window.__TAURI_INTERNALS__ = {
    metadata: { currentWindow: { label: 'main' }, currentWebview: { label: 'main' } },
    convertFileSrc: (p) => {
      if (typeof p === 'string' && p.startsWith(IMAGE_BASE)) {
        return ${JSON.stringify(BASE_URL)} + '/shots/' + p.slice(IMAGE_BASE.length);
      }
      return p;
    },
    transformCallback: () => nextCbId++,
    unregisterCallback: () => {},
    invoke: async (cmd, args = {}) => {
      switch (cmd) {
        case 'get_health':
          return { app: 'tote', version: '0.5.0', displayServer: 'x11', docked: state.docked, globalShortcut: 'Super+Alt+V', shortcutRegistered: true, shortcutError: null, shortcutOverriddenByEnv: false, watcherActive: true, clipCount: state.clips.length };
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
        case 'create_bundle_clip': {
          const content = (args.markdown || '').trim() + '\\n';
          state.activeBundle = content;
          const now = Date.now();
          const created = {
            id: 'clip-bundle-' + now,
            kind: 'code',
            language: 'MD',
            content,
            preview: '# Context Bundle',
            imagePath: null,
            width: null,
            height: null,
            byteSize: content.length,
            ocrText: null,
            sourceApp: 'Tote',
            contentHash: 'hash-bundle-' + now,
            pinned: false,
            collection: 'Bundles',
            mcpShared: true,
            expiresAt: null,
            createdAt: now,
            updatedAt: now,
          };
          state.clips.unshift(created);
          return { ...created };
        }
        case 'get_ocr_status': return { available: true, status: 'ready', engine: 'pp-ocrv5', modelDir: '~/.local/share/tote/models/pp-ocrv5', onnxModelsPresent: true, tesseractAvailable: false, hint: null };
        case 'fetch_url_preview': return { url: args.url, domain: 'loomcarry.shop', siteName: 'Loom & Carry', title: 'Natural Canvas Tote — 14 oz', description: 'Heavyweight 14 oz cotton duck canvas tote with reinforced box-X handles.', skippedReason: null };
        case 'read_clip_image_bytes': return null;
        case 'set_window_mode': state.docked = !!args.docked; return state.docked;
        case 'set_editor_expanded': return null;
        case 'hide_window': return null;
        case 'set_drag_active': return null;
        case 'log_client_event': return null;
        case 'copy_text': return null;
        case 'paste_clip': return { pasted: true, copied: true, reason: null };
        case 'detect_language': return 'MD';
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

const tmpProfile = fs.mkdtempSync(path.join(os.tmpdir(), 'tote-cap4-'))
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

const dismissToasts = async () => {
  await page.eval(`(() => {
    document.querySelectorAll('[data-slot="close"], button[aria-label="Close"], [role="status"] button').forEach(b => b.click());
  })()`)
  await page.wait(200)
}
const selectClip = async (id) => {
  await page.clickEl(`#tote-clip-${id}`)
  await page.wait(350)
}

// 0. README Hero plates: Weekly Notes rendered Markdown (pixel-locked Dark + Light twins!)
await page.keyCombo(' ', 'Space', 32, 2)
await page.wait(500)
await selectClip('clip-notes')
await page.wait(450)
await page.snap('00_readme_hero_notes.png')
await page.setTheme('light')
await page.wait(380)
await page.snap('00_readme_hero_notes_light.png')
if (HERO_ONLY) {
  page.close(); cdp.close(); chrome.kill(); server.close()
  fs.rmSync(tmpProfile, { recursive: true, force: true })
  console.log('DONE hero-only dark+light captures!')
  process.exit(0)
}
await page.setTheme('dark')
await page.wait(300)

// Close preview for Compact View (Dark)
await page.keyCombo(' ', 'Space', 32, 2)
await page.wait(280)
await page.snap('01_clips_dark_compact.png')

// 2. Split Preview on calculateShipping (TS)
await page.keyCombo(' ', 'Space', 32, 2)
await page.wait(500)
await selectClip('clip-shipping')
await page.snap('03_preview_ts_dark.png')

// 3. File Clip Preview (v0.4.0!)
await selectClip('clip-file-spec')
await page.snap('04_preview_file_dark.png')

// 4. Rendered Markdown Preview (v0.3.0!)
await selectClip('clip-md-policy')
await page.wait(450)
await page.snap('05_preview_md_dark.png')

// 5. Color Picker (Terracotta -> Mauve)
await selectClip('clip-color-terracotta')
await page.snap('06_preview_color_terracotta.png')
await selectClip('clip-color-mauve')
await page.snap('07_preview_color_mauve.png')

// 6. Raw Webhook JSON + Ctrl+R Secret Redaction (Carbon Graphite + Mauve receipt!)
await selectClip('clip-json')
await page.wait(300)
await page.snap('08_preview_raw_json.png')

await page.keyCombo('r', 'KeyR', 82, 2)
await page.wait(420)
await page.eval(`(() => {
  const cm = document.querySelector('.cm-content');
  if (!cm) return false;
  const map = [
    ['"orders@loomcarry.shop"', '"[EMAIL redacted]"', ','],
    ['"sk-live-94f2a8c1e7b03d6e529c"', '"[API_KEY redacted]"', ','],
    ['"203.0.113.42"', '"[IP redacted]"', ''],
  ];
  const cmStyle = getComputedStyle(cm);
  const bg = '#17191c';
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
          strSpan.style.color = 'var(--tote-accent-text, #cbb0f7)';
          ov.appendChild(strSpan);
          if (comma) {
            const pSpan = document.createElement('span');
            pSpan.textContent = comma;
            pSpan.style.color = 'var(--tote-text, #f0f1f2)';
            ov.appendChild(pSpan);
          }
          ov.style.cssText = [
            'position:fixed',
            'left:' + (r.left - 2) + 'px',
            'top:' + (r.top - 1) + 'px',
            'min-width:' + (r.width + 28) + 'px',
            'height:' + (r.height + 2) + 'px',
            'line-height:' + (r.height + 2) + 'px',
            'padding-left:2px',
            'background:' + bg,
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
await page.eval(`document.querySelectorAll('[data-tote-redact-stage]').forEach(el => el.remove())`)
await dismissToasts()

// 7. Transform Palette (Ctrl+K)
await page.keyCombo('k', 'KeyK', 75, 2)
await page.wait(380)
await page.snap('10_transform_palette.png')
await page.keyCombo('Escape', 'Escape', 27, 0)
await page.wait(250)

// 8. Images Gallery (borderless 4-shot Loom & Carry gallery!)
await page.keyCombo(' ', 'Space', 32, 2)
await page.wait(250)
await page.clickAria('Filter by clip type')
await page.wait(220)
await page.clickEl('[role="dialog"] button, [data-reka-popper-content-wrapper] button, button', 'Images', true)
await page.wait(450)
await page.snap('11_images_gallery.png')

// 9. Edge-to-Edge Annotator on loom-checkout-shot.png (3-step bug report!)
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

  // Step 1: Rectangle around CARRY15 Promo code input + Step badge 1
  await page.clickAria('Rectangle (R)'); await page.wait(100)
  await page.clickEl('button', 'L', true); await page.wait(80)
  await page.drag(px(0.045), py(0.224), px(0.458), py(0.295), 10)
  await page.clickAria('Step number (N)'); await page.wait(100)
  await page.clickEl('button', 'L', true); await page.wait(80)
  await page.clickAt(px(0.024), py(0.260))
  await page.snap('13_annotate_step1.png')

  // Step 2: Pixelate customer email & street address + Step badge 2
  await page.clickAria('Pixelate'); await page.wait(100)
  await page.drag(px(0.056), py(0.354), px(0.365), py(0.422), 10)
  await page.clickAria('Step number (N)'); await page.wait(100)
  await page.clickEl('button', 'L', true); await page.wait(80)
  await page.clickAt(px(0.024), py(0.388))
  await page.snap('14_annotate_step2.png')

  // Step 3: Bold Arrow pointing straight at Standard shipping $9.50 + Step badge 3
  await page.clickAria('Arrow (A)'); await page.wait(100)
  await page.clickEl('button', 'L', true); await page.wait(80)
  await page.drag(px(0.785), py(0.575), px(0.925), py(0.376), 10)
  await page.clickAria('Step number (N)'); await page.wait(100)
  await page.clickEl('button', 'L', true); await page.wait(80)
  await page.clickAt(px(0.760), py(0.598))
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

// 10. Local Offline OCR search for SKU "LC-TOTE-14"
await page.setSearch('LC-TOTE-14')
await page.wait(350)
await selectClip('clip-img-checkout')
await page.wait(400)
await page.snap('16_preview_ocr_dark.png')
await page.setSearch(''); await page.wait(250)

// 11. Context Bundle Multi-Select (Ctrl+B on 3 clips) -> REALLY click "Create bundle"!
await selectClip('clip-shipping'); await page.keyCombo('b', 'KeyB', 66, 2); await page.wait(160)
await selectClip('clip-json'); await page.keyCombo('b', 'KeyB', 66, 2); await page.wait(160)
await selectClip('clip-img-checkout'); await page.keyCombo('b', 'KeyB', 66, 2); await page.wait(250)
await dismissToasts()
await page.snap('17a_bundle_select.png')

// Click Tote's REAL "Create bundle" button so compileContextBundle() produces the authentic output!
await page.clickEl('button', 'Create bundle', true)
await page.wait(650)
await page.snap('17b_bundle_created_preview.png')
// Scroll the preview slightly to show Clip 2 (redacted JSON) + Clip 3 (Image path & OCR)
await page.eval(`(() => {
  const sc = Array.from(document.querySelectorAll('div.overflow-y-auto, section.overflow-y-auto')).find(el => el.scrollHeight > el.clientHeight + 40 && el.getBoundingClientRect().left > 350);
  if (sc) sc.scrollTop = sc.scrollHeight;
})()`)
await page.wait(300)
await dismissToasts()
await page.snap('17c_bundle_created_lower.png')

// 12. Scratchpad (Dark Edit + Rendered Markdown Preview!)
await page.clickEl('header [role="tab"]', 'Scratchpad')
await page.wait(700)
await page.snap('17_scratchpad_dark.png')
await page.clickEl('button', 'Preview', true)
await page.wait(550)
await page.snap('17b_scratchpad_preview_dark.png')
await page.clickEl('button', 'Edit', true)
await page.wait(200)

// 13. MCP Tab (Keep open ON, toast-free top + scrolled Audit log)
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

// 14. Pixel-locked Dark Graphite <-> Archival Paper Light twins!
await page.clickEl('header [role="tab"]', 'Clips')
await page.wait(400)
await selectClip('clip-shipping')
await page.wait(350)
await dismissToasts()
await page.snap('19_clips_dark_twin.png')
await page.setTheme('light'); await page.wait(380)
await dismissToasts()
await page.snap('20_clips_light_twin.png')

page.close(); cdp.close(); chrome.kill(); server.close()
fs.rmSync(tmpProfile, { recursive: true, force: true })
console.log('DONE v4 Tote captures with Loom & Carry dataset!')
