import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import { spawn } from 'node:child_process'

import { fileURLToPath } from 'node:url'

const OUT_PREVIEW = path.dirname(fileURLToPath(import.meta.url))
const REPO_ROOT = path.resolve(OUT_PREVIEW, '../..')
const ICONS_DIR = path.join(REPO_ROOT, 'src-tauri', 'icons')
const PUBLIC_DIR = path.join(REPO_ROOT, 'public')
fs.mkdirSync(PUBLIC_DIR, { recursive: true })
fs.mkdirSync(OUT_PREVIEW, { recursive: true })

// Polished "Layered T" master SVG (exact flush outer edges x=16..84, exact symmetric 7px horizontal gaps, 6px vertical gap).
const APP_ICON_SVG = `<svg xmlns="http://www.w3.org/2000/svg" width="512" height="512" viewBox="0 0 100 100" fill="none">
  <defs>
    <linearGradient id="tote-sq-bg" x1="50" y1="6" x2="50" y2="94" gradientUnits="userSpaceOnUse">
      <stop offset="0" stop-color="#1b221f"/>
      <stop offset="1" stop-color="#121615"/>
    </linearGradient>
    <linearGradient id="tote-sq-border" x1="50" y1="6" x2="50" y2="94" gradientUnits="userSpaceOnUse">
      <stop offset="0" stop-color="#36443e"/>
      <stop offset="1" stop-color="#222b27"/>
    </linearGradient>
  </defs>
  <rect x="6" y="6" width="88" height="88" rx="22" fill="url(#tote-sq-bg)" stroke="url(#tote-sq-border)" stroke-width="1.6"/>
  <g transform="translate(8 8) scale(0.84)">
    <rect x="16" y="18" width="68" height="18" rx="9" fill="#eef1ef"/>
    <rect x="16" y="42" width="18" height="18" rx="9" fill="#eef1ef" opacity="0.32"/>
    <rect x="41" y="42" width="18" height="40" rx="9" fill="#eef1ef"/>
    <rect x="66" y="42" width="18" height="18" rx="9" fill="#4c9a7c"/>
  </g>
</svg>
`

// Crisp 3-shape monochrome tray SVG (stays ultra-legible at 16px-22px in OS top bars).
const TRAY_ICON_SVG = `<svg xmlns="http://www.w3.org/2000/svg" width="64" height="64" viewBox="0 0 100 100" fill="none">
  <rect x="12" y="16" width="76" height="20" rx="10" fill="#eef1ef"/>
  <rect x="40" y="43" width="20" height="42" rx="10" fill="#eef1ef"/>
  <circle cx="78" cy="53" r="10" fill="#eef1ef"/>
</svg>
`

// Favicon SVG (works cleanly in light & dark browser tabs via prefers-color-scheme).
const FAVICON_SVG = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100" fill="none">
  <style>
    .bg { fill: #f7f8f6; stroke: #c8d0cc; }
    .fg { fill: #1b211f; }
    .ac { fill: #295244; }
    @media (prefers-color-scheme: dark) {
      .bg { fill: #141917; stroke: #2f3b36; }
      .fg { fill: #eef1ef; }
      .ac { fill: #4c9a7c; }
    }
  </style>
  <rect class="bg" x="4" y="4" width="92" height="92" rx="22" stroke-width="2"/>
  <g transform="translate(8 8) scale(0.84)">
    <rect class="fg" x="16" y="18" width="68" height="18" rx="9"/>
    <rect class="fg" x="16" y="42" width="18" height="18" rx="9" opacity="0.3"/>
    <rect class="fg" x="41" y="42" width="18" height="40" rx="9"/>
    <rect class="ac" x="66" y="42" width="18" height="18" rx="9"/>
  </g>
</svg>
`

// Save master SVGs
fs.writeFileSync(path.join(ICONS_DIR, 'icon.svg'), APP_ICON_SVG, 'utf8')
fs.writeFileSync(path.join(ICONS_DIR, 'tray-icon.svg'), TRAY_ICON_SVG, 'utf8')
fs.writeFileSync(path.join(PUBLIC_DIR, 'favicon.svg'), FAVICON_SVG, 'utf8')
fs.writeFileSync(path.join(OUT_PREVIEW, '02-monogram-t-polished.svg'), APP_ICON_SVG, 'utf8')

// Render exact transparent RGBA PNGs via headless Chromium
const CHROME = path.join(os.homedir(), '.cache/ms-playwright/chromium_headless_shell-1243/chrome-headless-shell-linux64/chrome-headless-shell')
const tmpProfile = fs.mkdtempSync(path.join(os.tmpdir(), 'tote-export-'))
const chrome = spawn(CHROME, [
  '--no-sandbox', '--disable-setuid-sandbox', '--disable-gpu', '--disable-gpu-sandbox',
  '--disable-dev-shm-usage', '--disable-crash-reporter', '--remote-debugging-port=0',
  `--user-data-dir=${tmpProfile}`, 'about:blank',
], { stdio: ['ignore', 'ignore', 'pipe'] })

const wsUrl = await new Promise((res) => chrome.stderr.on('data', (d) => {
  const m = d.toString().match(/DevTools listening on (ws:\/\/[^\s]+)/)
  if (m) res(m[1])
}))
const targets = await (await fetch(`http://${new URL(wsUrl).host}/json/list`)).json()
const ws = new WebSocket(targets[0].webSocketDebuggerUrl)
await new Promise(r => ws.addEventListener('open', r, { once: true }))
let id = 0
const send = (m, p = {}) => new Promise(res => {
  const my = ++id
  const h = e => { const d = JSON.parse(e.data); if (d.id === my) { ws.removeEventListener('message', h); res(d.result) } }
  ws.addEventListener('message', h)
  ws.send(JSON.stringify({ id: my, method: m, params: p }))
})

await send('Page.enable')
await send('Emulation.setDefaultBackgroundColorOverride', { color: { r: 0, g: 0, b: 0, a: 0 } })

async function rasterize(svgStr, size, outPath) {
  await send('Emulation.setDeviceMetricsOverride', { width: size, height: size, deviceScaleFactor: 1, mobile: false })
  const html = `<!doctype html><html><head><style>*{margin:0;padding:0}html,body{width:${size}px;height:${size}px;background:transparent;overflow:hidden}svg{width:${size}px;height:${size}px;display:block}</style></head><body>${svgStr}</body></html>`
  const file = path.join(tmpProfile, `r-${size}-${path.basename(outPath)}.html`)
  fs.writeFileSync(file, html, 'utf8')
  await send('Page.navigate', { url: 'file://' + file })
  await new Promise(r => setTimeout(r, 120))
  const { data } = await send('Page.captureScreenshot', { format: 'png', omitBackground: true })
  fs.writeFileSync(outPath, Buffer.from(data, 'base64'))
  console.log('Exported:', path.basename(outPath), `(${size}x${size})`)
}

await rasterize(APP_ICON_SVG, 512, path.join(ICONS_DIR, 'icon.png'))
await rasterize(APP_ICON_SVG, 256, path.join(ICONS_DIR, '128x128@2x.png'))
await rasterize(APP_ICON_SVG, 128, path.join(ICONS_DIR, '128x128.png'))
await rasterize(APP_ICON_SVG, 32, path.join(ICONS_DIR, '32x32.png'))
await rasterize(TRAY_ICON_SVG, 64, path.join(ICONS_DIR, 'tray-icon.png'))

// Also render a crisp proof sheet showing dark/light header + icon sizes
const FONT_SEMI = path.join(os.homedir(), '.local/share/fonts/inter/Inter_28pt-SemiBold.ttf')
const FONT_REG = path.join(os.homedir(), '.local/share/fonts/inter/Inter_28pt-Regular.ttf')
const proofHtml = `<!doctype html><html><head><style>
  @font-face { font-family: 'Inter'; font-weight: 400; src: url('file://${FONT_REG}') format('truetype'); }
  @font-face { font-family: 'Inter'; font-weight: 600; src: url('file://${FONT_SEMI}') format('truetype'); }
  *{box-sizing:border-box;margin:0;padding:0}
  body{width:1200px;height:620px;background:#0e1110;color:#eef1ef;font-family:'Inter',sans-serif;padding:44px 52px;display:flex;flex-direction:column;gap:28px}
  h1{font-size:26px;font-weight:600;letter-spacing:-0.02em}
  .sub{font-size:14px;color:#98a49e;margin-top:4px}
  .row{display:flex;gap:28px;align-items:center}
  .box{background:#141917;border:1px solid #26302c;border-radius:14px;padding:26px;display:flex;align-items:center;gap:28px;flex:1}
  .lbl{font-size:11px;color:#7c8983;text-transform:uppercase;letter-spacing:0.08em;font-weight:600;margin-top:10px;text-align:center}
  .hdr{border-radius:10px;padding:12px 18px;display:flex;align-items:center;justify-content:space-between;flex:1}
  .hd{background:#191e1c;border:1px solid #28312d;color:#eef1ef}
  .hl{background:#ffffff;border:1px solid #e1e5e2;color:#1b211f}
  .mark{display:inline-flex;align-items:center;gap:8px;font-size:14px;font-weight:600;letter-spacing:-0.015em}
  .tabs{font-size:12px;opacity:.55;display:inline-flex;gap:14px}
</style></head><body>
  <div><h1>Tote — Layered T (Polished Final)</h1><div class="sub">Flush outer edges (x=16..84), symmetric 7px gaps, subtle pine gradient squircle, 3-shape monochrome tray icon.</div></div>
  <div class="box">
    <div><div style="width:180px;height:180px">${APP_ICON_SVG.replace('width="512" height="512"', 'width="180" height="180"')}</div><div class="lbl">512px Master</div></div>
    <div><div style="width:112px;height:112px">${APP_ICON_SVG.replace('width="512" height="512"', 'width="112" height="112"')}</div><div class="lbl">128px Dock</div></div>
    <div><div style="width:64px;height:64px">${APP_ICON_SVG.replace('width="512" height="512"', 'width="64" height="64"')}</div><div class="lbl">64px</div></div>
    <div><div style="width:32px;height:32px">${APP_ICON_SVG.replace('width="512" height="512"', 'width="32" height="32"')}</div><div class="lbl">32px</div></div>
    <div style="width:1px;height:120px;background:#26302c;margin:0 8px"></div>
    <div><div style="width:48px;height:48px;background:#202724;border-radius:10px;display:flex;align-items:center;justify-content:center">${TRAY_ICON_SVG.replace('width="64" height="64"', 'width="32" height="32"')}</div><div class="lbl">Tray 32px</div></div>
    <div><div style="width:36px;height:36px;background:#202724;border-radius:8px;display:flex;align-items:center;justify-content:center">${TRAY_ICON_SVG.replace('width="64" height="64"', 'width="16" height="16"')}</div><div class="lbl">Tray 16px</div></div>
  </div>
  <div class="row">
    <div class="hdr hd"><span class="mark"><svg viewBox="0 0 100 100" width="18" height="18" fill="none"><rect x="16" y="18" width="68" height="18" rx="9" fill="#eef1ef"/><rect x="16" y="42" width="18" height="18" rx="9" fill="#eef1ef" opacity="0.32"/><rect x="41" y="42" width="18" height="40" rx="9" fill="#eef1ef"/><rect x="66" y="42" width="18" height="18" rx="9" fill="#4c9a7c"/></svg>Tote</span><span class="tabs"><span>Clips</span><span>Scratchpad</span><span>MCP</span></span></div>
    <div class="hdr hl"><span class="mark"><svg viewBox="0 0 100 100" width="18" height="18" fill="none"><rect x="16" y="18" width="68" height="18" rx="9" fill="#1b211f"/><rect x="16" y="42" width="18" height="18" rx="9" fill="#1b211f" opacity="0.28"/><rect x="41" y="42" width="18" height="40" rx="9" fill="#1b211f"/><rect x="66" y="42" width="18" height="18" rx="9" fill="#295244"/></svg>Tote</span><span class="tabs"><span>Clips</span><span>Scratchpad</span><span>MCP</span></span></div>
  </div>
</body></html>`
await send('Emulation.setDefaultBackgroundColorOverride', { color: { r: 14, g: 17, b: 16, a: 1 } })
await send('Emulation.setDeviceMetricsOverride', { width: 1200, height: 620, deviceScaleFactor: 2, mobile: false })
const pf = path.join(tmpProfile, 'proof.html')
fs.writeFileSync(pf, proofHtml, 'utf8')
await send('Page.navigate', { url: 'file://' + pf })
await new Promise(r => setTimeout(r, 450))
await send('Runtime.evaluate', { expression: 'document.fonts.ready.then(() => true)', awaitPromise: true })
const { data } = await send('Page.captureScreenshot', { format: 'png' })
fs.writeFileSync(path.join(OUT_PREVIEW, 'layered-t-final.png'), Buffer.from(data, 'base64'))
console.log('Wrote proof -> layered-t-final.png')

ws.close(); chrome.kill(); fs.rmSync(tmpProfile, { recursive: true, force: true })
