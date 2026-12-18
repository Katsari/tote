import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import { spawn } from 'node:child_process'

import { fileURLToPath } from 'node:url'

const OUT = path.dirname(fileURLToPath(import.meta.url))
const REPO_ROOT = path.resolve(OUT, '../..')
fs.mkdirSync(OUT, { recursive: true })

const CHROME = path.join(os.homedir(), '.cache/ms-playwright/chromium_headless_shell-1243/chrome-headless-shell-linux64/chrome-headless-shell')
const CUR_ICON_URI = 'data:image/png;base64,' + fs.readFileSync(path.join(REPO_ROOT, 'src-tauri', 'icons', 'icon.png')).toString('base64')
const FONT_REG = path.join(os.homedir(), '.local/share/fonts/inter/Inter_28pt-Regular.ttf')
const FONT_MED = path.join(os.homedir(), '.local/share/fonts/inter/Inter_28pt-Medium.ttf')
const FONT_SEMI = path.join(os.homedir(), '.local/share/fonts/inter/Inter_28pt-SemiBold.ttf')

// 4 original, crisp, geometric SVG marks (viewBox 0 0 100 100) engineered for 512px down to 16px tray icons.
const CONCEPTS = [
  {
    id: '01-stacked-shelf',
    name: '01 · Stacked Shelf',
    desc: 'Open carry tray holding stacked clips, with the active clip gently lifted in pine green.',
    // Color dark-bg version
    dark: `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100" fill="none">
      <rect x="26" y="20" width="48" height="10" rx="5" fill="#4c9a7c"/>
      <rect x="22" y="36" width="56" height="11" rx="5.5" fill="#eef1ef" opacity="0.58"/>
      <rect x="18" y="53" width="64" height="12" rx="6" fill="#eef1ef"/>
      <path d="M16 58v12c0 8.837 7.163 16 16 16h36c8.837 0 16-7.163 16-16V58" stroke="#eef1ef" stroke-width="7.5" stroke-linecap="round"/>
    </svg>`,
    // Color light-bg version
    light: `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100" fill="none">
      <rect x="26" y="20" width="48" height="10" rx="5" fill="#295244"/>
      <rect x="22" y="36" width="56" height="11" rx="5.5" fill="#1b211f" opacity="0.34"/>
      <rect x="18" y="53" width="64" height="12" rx="6" fill="#1b211f"/>
      <path d="M16 58v12c0 8.837 7.163 16 16 16h36c8.837 0 16-7.163 16-16V58" stroke="#1b211f" stroke-width="7.5" stroke-linecap="round"/>
    </svg>`,
    // Pure monochrome (tray icon / 16px)
    mono: (c) => `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100" fill="none">
      <rect x="26" y="21" width="48" height="10.5" rx="5.25" fill="${c}"/>
      <rect x="21" y="39" width="58" height="11.5" rx="5.75" fill="${c}"/>
      <path d="M16 54v16c0 8.837 7.163 16 16 16h36c8.837 0 16-7.163 16-16V54" stroke="${c}" stroke-width="8.5" stroke-linecap="round"/>
    </svg>`,
  },
  {
    id: '02-monogram-t',
    name: '02 · Layered T',
    desc: 'Geometric T built from a top clip bar, pine accent node, and clean stacked card stem.',
    dark: `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100" fill="none">
      <rect x="16" y="18" width="68" height="18" rx="9" fill="#eef1ef"/>
      <rect x="41" y="42" width="18" height="40" rx="9" fill="#eef1ef"/>
      <rect x="65" y="42" width="18" height="18" rx="9" fill="#4c9a7c"/>
      <rect x="17" y="42" width="18" height="18" rx="9" fill="#eef1ef" opacity="0.28"/>
    </svg>`,
    light: `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100" fill="none">
      <rect x="16" y="18" width="68" height="18" rx="9" fill="#1b211f"/>
      <rect x="41" y="42" width="18" height="40" rx="9" fill="#1b211f"/>
      <rect x="65" y="42" width="18" height="18" rx="9" fill="#295244"/>
      <rect x="17" y="42" width="18" height="18" rx="9" fill="#1b211f" opacity="0.22"/>
    </svg>`,
    mono: (c) => `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100" fill="none">
      <rect x="16" y="18" width="68" height="18" rx="9" fill="${c}"/>
      <rect x="41" y="43" width="18" height="39" rx="9" fill="${c}"/>
      <circle cx="74" cy="52" r="9" fill="${c}"/>
    </svg>`,
  },
  {
    id: '03-layered-sheets',
    name: '03 · Index Cards',
    desc: 'Two crisp offset cards recalling clips and scratchpad sheets — folded notch marks the active copy.',
    dark: `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100" fill="none">
      <rect x="30" y="16" width="52" height="58" rx="11" fill="#4c9a7c"/>
      <rect x="18" y="28" width="52" height="58" rx="11" fill="#eef1ef"/>
      <rect x="29" y="44" width="30" height="7" rx="3.5" fill="#121514"/>
      <rect x="29" y="57" width="21" height="7" rx="3.5" fill="#121514" opacity="0.5"/>
    </svg>`,
    light: `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100" fill="none">
      <rect x="30" y="16" width="52" height="58" rx="11" fill="#295244"/>
      <rect x="18" y="28" width="52" height="58" rx="11" fill="#1b211f"/>
      <rect x="29" y="44" width="30" height="7" rx="3.5" fill="#f7f8f6"/>
      <rect x="29" y="57" width="21" height="7" rx="3.5" fill="#f7f8f6" opacity="0.55"/>
    </svg>`,
    mono: (c) => `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100" fill="none">
      <path d="M36 16h34a11 11 0 0 1 11 11v34a11 11 0 0 1-11 11h-3V31a9 9 0 0 0-9-9H25v-1a5 5 0 0 1 11-5Z" fill="${c}" opacity="0.45"/>
      <path fill-rule="evenodd" clip-rule="evenodd" d="M29 28h30a11 11 0 0 1 11 11v36a11 11 0 0 1-11 11H29a11 11 0 0 1-11-11V39a11 11 0 0 1 11-11Zm0 17a3.5 3.5 0 0 0 0 7h28a3.5 3.5 0 1 0 0-7H29Zm0 13a3.5 3.5 0 0 0 0 7h19a3.5 3.5 0 1 0 0-7H29Z" fill="${c}"/>
    </svg>`,
  },
  {
    id: '04-angled-clip',
    name: '04 · Lifted Clip',
    desc: 'An active sheet lifting cleanly out of a precision slot — zero padlock feel, built for motion.',
    dark: `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100" fill="none">
      <g transform="rotate(-10 50 48)">
        <rect x="28" y="18" width="44" height="46" rx="10" fill="#4c9a7c"/>
      </g>
      <rect x="22" y="34" width="56" height="48" rx="12" fill="#eef1ef"/>
      <rect x="34" y="49" width="32" height="6.5" rx="3.25" fill="#121514"/>
      <rect x="34" y="61" width="20" height="6.5" rx="3.25" fill="#121514" opacity="0.48"/>
    </svg>`,
    light: `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100" fill="none">
      <g transform="rotate(-10 50 48)">
        <rect x="28" y="18" width="44" height="46" rx="10" fill="#295244"/>
      </g>
      <rect x="22" y="34" width="56" height="48" rx="12" fill="#1b211f"/>
      <rect x="34" y="49" width="32" height="6.5" rx="3.25" fill="#f7f8f6"/>
      <rect x="34" y="61" width="20" height="6.5" rx="3.25" fill="#f7f8f6" opacity="0.52"/>
    </svg>`,
    mono: (c) => `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100" fill="none">
      <g transform="rotate(-11 48 44)">
        <rect x="27" y="16" width="44" height="42" rx="9" fill="${c}" opacity="0.45"/>
      </g>
      <path fill-rule="evenodd" clip-rule="evenodd" d="M34 34h32c6.627 0 12 5.373 12 12v24c0 6.627-5.373 12-12 12H34c-6.627 0-12-5.373-12-12V46c0-6.627 5.373-12 12-12Zm2 15a3.25 3.25 0 0 0 0 6.5h28a3.25 3.25 0 0 0 0-6.5H36Zm0 12a3.25 3.25 0 0 0 0 6.5h18a3.25 3.25 0 0 0 0-6.5H36Z" fill="${c}"/>
    </svg>`,
  },
]

// Save each standalone vector SVG (dark icon squircle + transparent mono)
for (const c of CONCEPTS) {
  const fullDarkSvg = `<svg xmlns="http://www.w3.org/2000/svg" width="512" height="512" viewBox="0 0 100 100">
  <rect x="4" y="4" width="92" height="92" rx="22" fill="#161b19" stroke="#2c3833" stroke-width="1.5"/>
  <g transform="translate(8 8) scale(0.84)">${c.dark.replace(/<\/?svg[^>]*>/g, '')}</g>
</svg>`
  fs.writeFileSync(path.join(OUT, `${c.id}.svg`), fullDarkSvg, 'utf8')
  fs.writeFileSync(path.join(OUT, `${c.id}-tray.svg`), c.mono('#eef1ef'), 'utf8')
}

const html = `<!doctype html><html><head><meta charset="utf-8"><style>
  @font-face { font-family: 'Inter'; font-weight: 400; src: url('file://${FONT_REG}') format('truetype'); }
  @font-face { font-family: 'Inter'; font-weight: 500; src: url('file://${FONT_MED}') format('truetype'); }
  @font-face { font-family: 'Inter'; font-weight: 600; src: url('file://${FONT_SEMI}') format('truetype'); }
  * { box-sizing: border-box; margin: 0; padding: 0; }
  body { width: 1600px; height: 1020px; background: #0e1110; color: #eef1ef; font-family: 'Inter', sans-serif; padding: 48px 56px; display: flex; flex-direction: column; gap: 30px; }
  .top { display: flex; justify-content: space-between; align-items: flex-end; border-bottom: 1px solid #26302c; padding-bottom: 22px; }
  h1 { font-size: 32px; font-weight: 600; letter-spacing: -0.02em; }
  .sub { font-size: 15px; color: #98a49e; margin-top: 6px; }
  .current { display: flex; align-items: center; gap: 14px; background: #161b19; border: 1px solid #28312d; padding: 10px 16px; border-radius: 12px; }
  .current img { width: 40px; height: 40px; }
  .current-txt { font-size: 12px; color: #98a49e; line-height: 1.4; }
  .current-txt strong { display: block; color: #eef1ef; font-size: 13px; font-weight: 500; }
  .grid { display: grid; grid-template-columns: repeat(4, 1fr); gap: 22px; flex: 1; }
  .card { background: #141917; border: 1px solid #26302c; border-radius: 16px; padding: 24px; display: flex; flex-direction: column; gap: 20px; }
  .name { font-size: 16px; font-weight: 600; letter-spacing: -0.01em; color: #eef1ef; }
  .desc { font-size: 13px; color: #98a49e; line-height: 1.48; min-height: 58px; }
  .hero-row { display: grid; grid-template-columns: 1fr 1fr; gap: 12px; }
  .tile { aspect-ratio: 1; border-radius: 14px; display: flex; align-items: center; justify-content: center; padding: 14px; }
  .tile-dark { background: #121514; border: 1px solid #28312d; }
  .tile-light { background: #f7f8f6; border: 1px solid #d5dcd8; }
  .squircle { width: 108px; height: 108px; border-radius: 26px; display: flex; align-items: center; justify-content: center; }
  .sq-dark { background: #181e1c; border: 1px solid #2f3b36; }
  .sq-light { background: #ffffff; border: 1px solid #d8dfdb; box-shadow: 0 2px 10px rgba(27,33,31,0.06); }
  .squircle svg { width: 78px; height: 78px; }
  .section-lbl { font-size: 11px; text-transform: uppercase; letter-spacing: 0.08em; color: #7c8983; font-weight: 600; margin-bottom: 8px; }
  .header-sim { border-radius: 10px; padding: 10px 14px; display: flex; align-items: center; justify-content: space-between; font-size: 14px; }
  .hs-dark { background: #191e1c; border: 1px solid #28312d; color: #eef1ef; }
  .hs-light { background: #ffffff; border: 1px solid #e1e5e2; color: #1b211f; }
  .brand-lock { display: inline-flex; align-items: center; gap: 8px; font-weight: 600; letter-spacing: -0.015em; }
  .brand-lock svg { width: 18px; height: 18px; }
  .pills { display: inline-flex; gap: 6px; font-size: 11px; opacity: 0.65; }
  .sizes { display: flex; align-items: center; justify-content: space-between; background: #101413; border: 1px solid #222a26; border-radius: 10px; padding: 14px 18px; }
  .sz-item { display: flex; flex-direction: column; align-items: center; gap: 8px; font-size: 11px; color: #7c8983; }
  .tray-pill { background: #262f2b; border-radius: 6px; padding: 5px 8px; display: inline-flex; align-items: center; justify-content: center; }
</style></head><body>
  <div class="top">
    <div>
      <h1>Tote Logo Concepts</h1>
      <div class="sub">Four geometric vector marks tested in dark mode, light mode, app header lockup, and 16–32 px monochrome tray sizes.</div>
    </div>
    <div class="current">
      <img src="${CUR_ICON_URI}" alt="Current icon">
      <div class="current-txt"><strong>Current icon</strong>Reads slightly like a padlock at 16–32 px</div>
    </div>
  </div>
  <div class="grid">
    ${CONCEPTS.map(c => `
      <div class="card">
        <div>
          <div class="name">${c.name}</div>
          <div class="desc">${c.desc}</div>
        </div>
        <div class="hero-row">
          <div class="tile tile-dark"><div class="squircle sq-dark">${c.dark}</div></div>
          <div class="tile tile-light"><div class="squircle sq-light">${c.light}</div></div>
        </div>
        <div>
          <div class="section-lbl">Top-Left Header Lockup (Inter 600, 14 px)</div>
          <div style="display:flex;flex-direction:column;gap:8px">
            <div class="header-sim hs-dark"><span class="brand-lock">${c.dark}<span>Tote</span></span><span class="pills"><span>Clips</span><span>Scratchpad</span></span></div>
            <div class="header-sim hs-light"><span class="brand-lock">${c.light}<span>Tote</span></span><span class="pills"><span>Clips</span><span>Scratchpad</span></span></div>
          </div>
        </div>
        <div>
          <div class="section-lbl">Tray & Small Scale Check</div>
          <div class="sizes">
            <div class="sz-item"><div style="width:40px;height:40px">${c.mono('#eef1ef')}</div><span>40px</span></div>
            <div class="sz-item"><div style="width:24px;height:24px">${c.mono('#eef1ef')}</div><span>24px</span></div>
            <div class="sz-item"><div class="tray-pill"><div style="width:16px;height:16px">${c.mono('#eef1ef')}</div></div><span>16px tray</span></div>
          </div>
        </div>
      </div>
    `).join('')}
  </div>
</body></html>`

const tmpProfile = fs.mkdtempSync(path.join(os.tmpdir(), 'tote-logos-'))
const htmlFile = path.join(tmpProfile, 'compare.html')
fs.writeFileSync(htmlFile, html, 'utf8')

const chrome = spawn(CHROME, [
  '--no-sandbox', '--disable-setuid-sandbox', '--disable-gpu', '--disable-gpu-sandbox',
  '--disable-dev-shm-usage', '--disable-crash-reporter', '--allow-file-access-from-files',
  '--remote-debugging-port=0', `--user-data-dir=${tmpProfile}`, 'about:blank',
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
await send('Emulation.setDeviceMetricsOverride', { width: 1600, height: 1020, deviceScaleFactor: 2, mobile: false })
await send('Page.navigate', { url: 'file://' + htmlFile })
await new Promise(r => setTimeout(r, 600))
await send('Runtime.evaluate', { expression: 'document.fonts.ready.then(() => true)', awaitPromise: true })
await new Promise(r => setTimeout(r, 200))
const { data } = await send('Page.captureScreenshot', { format: 'png' })
fs.writeFileSync(path.join(OUT, 'compare.png'), Buffer.from(data, 'base64'))
ws.close(); chrome.kill(); fs.rmSync(tmpProfile, { recursive: true, force: true })
console.log('Wrote logo comparison sheet ->', path.join(OUT, 'compare.png'))
