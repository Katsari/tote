import http from 'node:http'
import fs from 'node:fs'
import path from 'node:path'
import { spawn } from 'node:child_process'
import os from 'node:os'

import { fileURLToPath } from 'node:url'

const SCRIPT_DIR = path.dirname(fileURLToPath(import.meta.url))
const CHROME = path.join(os.homedir(), '.cache/ms-playwright/chromium_headless_shell-1243/chrome-headless-shell-linux64/chrome-headless-shell')
const OUT_DIR = path.join(SCRIPT_DIR, 'assets', 'shots')
fs.mkdirSync(OUT_DIR, { recursive: true })

const FONT_INTER_REG = path.join(os.homedir(), '.local/share/fonts/inter/Inter_28pt-Regular.ttf')
const FONT_INTER_MED = path.join(os.homedir(), '.local/share/fonts/inter/Inter_28pt-Medium.ttf')
const FONT_INTER_SEMI = path.join(os.homedir(), '.local/share/fonts/inter/Inter_28pt-SemiBold.ttf')
const FONT_MONO = path.join(os.homedir(), '.local/share/fonts/JetBrainsMono-Regular.ttf')

const fontFaces = `
  @font-face { font-family: 'Inter'; font-weight: 400; src: url('file://${FONT_INTER_REG}') format('truetype'); }
  @font-face { font-family: 'Inter'; font-weight: 500; src: url('file://${FONT_INTER_MED}') format('truetype'); }
  @font-face { font-family: 'Inter'; font-weight: 600; src: url('file://${FONT_INTER_SEMI}') format('truetype'); }
  @font-face { font-family: 'JetBrains Mono'; font-weight: 400; src: url('file://${FONT_MONO}') format('truetype'); }
`

const pages = {
  'design-tokens-sheet.png': `<!doctype html><html><head><meta charset="utf-8"><style>
    ${fontFaces}
    * { box-sizing: border-box; margin: 0; padding: 0; }
    body { width: 1280px; height: 800px; background: #f5efe6; color: #1c1917; font-family: 'Inter', sans-serif; padding: 56px; display: flex; flex-direction: column; justify-content: space-between; }
    .top { display: flex; justify-content: space-between; align-items: baseline; border-bottom: 1px solid #dfd5c7; padding-bottom: 24px; }
    h1 { font-size: 36px; font-weight: 600; letter-spacing: -0.025em; color: #1c1917; }
    .meta { font-family: 'JetBrains Mono', monospace; font-size: 16px; color: #6b6154; }
    .grid { display: grid; grid-template-columns: repeat(4, 1fr); gap: 20px; margin: 36px 0; }
    .sw { border: 1px solid #dfd5c7; border-radius: 12px; overflow: hidden; background: #ffffff; }
    .color { height: 152px; }
    .info { padding: 16px; font-family: 'JetBrains Mono', monospace; font-size: 14px; }
    .name { font-family: 'Inter', sans-serif; font-size: 16px; font-weight: 600; margin-bottom: 6px; color: #1c1917; }
    .hex { color: #6b6154; }
    .bottom { display: grid; grid-template-columns: 1.4fr 1fr; gap: 24px; }
    .card { border: 1px solid #dfd5c7; border-radius: 12px; background: #ffffff; padding: 28px; }
    .label { font-family: 'JetBrains Mono', monospace; font-size: 13px; color: #2563eb; text-transform: uppercase; letter-spacing: 0.06em; margin-bottom: 16px; font-weight: 600; }
    .curve-row { display: flex; justify-content: space-between; align-items: center; padding: 12px 0; border-bottom: 1px solid #eee7dc; font-size: 15px; }
    .curve-row:last-child { border-bottom: none; }
    .mono { font-family: 'JetBrains Mono', monospace; color: #44403c; font-size: 14px; }
  </style></head><body>
    <div class="top">
      <h1>Studio System Color & Motion Tokens</h1>
      <span class="meta">v2.4 — WCAG AA verified</span>
    </div>
    <div class="grid">
      <div class="sw"><div class="color" style="background:#2563eb"></div><div class="info"><div class="name">Cobalt</div><div class="hex">#2563EB — 5.2:1</div></div></div>
      <div class="sw"><div class="color" style="background:#e09f3e"></div><div class="info"><div class="name">Marigold</div><div class="hex">#E09F3E — Accent</div></div></div>
      <div class="sw"><div class="color" style="background:#d64933"></div><div class="info"><div class="name">Vermilion</div><div class="hex">#D64933 — Alert</div></div></div>
      <div class="sw"><div class="color" style="background:#1c1917"></div><div class="info"><div class="name">Warm Ink</div><div class="hex">#1C1917 — Type</div></div></div>
    </div>
    <div class="bottom">
      <div class="card">
        <div class="label">Spring Easing Curve</div>
        <svg viewBox="0 0 640 160" width="100%" height="150">
          <line x1="0" y1="30" x2="640" y2="30" stroke="#e7dfd3" stroke-dasharray="4 6"/>
          <line x1="0" y1="130" x2="640" y2="130" stroke="#d6ccb9"/>
          <path d="M0,130 C90,130 110,12 190,18 C250,23 280,36 360,30 C440,29 520,30 640,30" fill="none" stroke="#2563eb" stroke-width="4"/>
          <circle cx="190" cy="18" r="6.5" fill="#d64933"/>
          <circle cx="360" cy="30" r="5.5" fill="#e09f3e"/>
        </svg>
      </div>
      <div class="card">
        <div class="label">Timing Spec</div>
        <div class="curve-row"><span>Reveal</span><span class="mono">140ms ease-out</span></div>
        <div class="curve-row"><span>Stiffness</span><span class="mono">320 / damp 28</span></div>
        <div class="curve-row"><span>Grid unit</span><span class="mono">4px baseline</span></div>
        <div class="curve-row"><span>Radius scale</span><span class="mono">4 / 8 / 12px</span></div>
      </div>
    </div>
  </body></html>`,

  'shader-wave-study.png': `<!doctype html><html><head><meta charset="utf-8"><style>
    ${fontFaces}
    * { box-sizing: border-box; margin: 0; padding: 0; }
    body { width: 1280px; height: 800px; background: #0c0f1f; color: #f1f5f9; font-family: 'Inter', sans-serif; display: grid; grid-template-columns: 1fr 340px; }
    .canvas { position: relative; background: radial-gradient(circle at 42% 46%, #241b4e 0%, #0c0f1f 72%); overflow: hidden; display: flex; align-items: center; justify-content: center; }
    .hud { position: absolute; top: 32px; left: 36px; font-family: 'JetBrains Mono', monospace; font-size: 14px; color: #94a3b8; }
    .hud strong { color: #f8fafc; font-weight: 500; }
    .panel { background: #12162b; border-left: 1px solid #262e4f; padding: 40px 28px; display: flex; flex-direction: column; gap: 28px; }
    h2 { font-size: 20px; font-weight: 600; letter-spacing: -0.01em; color: #f8fafc; }
    .sub { font-size: 13px; color: #94a3b8; margin-top: 6px; }
    .ctrl { display: flex; flex-direction: column; gap: 10px; }
    .row { display: flex; justify-content: space-between; font-size: 13px; }
    .val { font-family: 'JetBrains Mono', monospace; color: #38bdf8; }
    .track { height: 6px; background: #222947; border-radius: 3px; position: relative; }
    .fill { height: 100%; background: linear-gradient(90deg, #8b5cf6, #38bdf8); border-radius: 3px; }
    .thumb { width: 14px; height: 14px; background: #f8fafc; border-radius: 50%; position: absolute; top: -4px; }
    .code { margin-top: auto; background: #0c0f1f; border: 1px solid #262e4f; border-radius: 8px; padding: 16px; font-family: 'JetBrains Mono', monospace; font-size: 12px; line-height: 1.65; color: #cbd5e1; }
    .kw { color: #a78bfa; } .fn { color: #38bdf8; } .nu { color: #f472b6; }
  </style></head><body>
    <div class="canvas">
      <div class="hud"><strong>wave_field.frag</strong> — 60 fps &nbsp; 1280×800</div>
      <svg viewBox="0 0 940 800" width="940" height="800">
        ${Array.from({ length: 18 }, (_, i) => {
          const y0 = 165 + i * 26
          const amp = 28 + Math.sin(i * 0.45) * 22
          const pts = []
          for (let x = 0; x <= 940; x += 20) {
            const p = x / 940
            const env = Math.sin(p * Math.PI)
            const y = y0 + Math.sin(p * 10.5 + i * 0.36) * amp * env + Math.cos(p * 5.2 - i * 0.2) * 14 * env
            pts.push(`${x},${y.toFixed(1)}`)
          }
          const alpha = (0.24 + (i / 17) * 0.72).toFixed(2)
          const stroke = i === 11 ? '#f472b6' : (i % 2 === 0 ? '#38bdf8' : '#8b5cf6')
          const width = i === 11 ? '2.8' : '1.7'
          return `<polyline points="${pts.join(' ')}" fill="none" stroke="${stroke}" stroke-opacity="${alpha}" stroke-width="${width}"/>`
        }).join('\n')}
      </svg>
    </div>
    <div class="panel">
      <div><h2>Topographic Wave</h2><div class="sub">Fragment shader parameters</div></div>
      <div class="ctrl"><div class="row"><span>Frequency</span><span class="val">10.5</span></div><div class="track"><div class="fill" style="width:68%"></div><div class="thumb" style="left:66%"></div></div></div>
      <div class="ctrl"><div class="row"><span>Amplitude</span><span class="val">0.42</span></div><div class="track"><div class="fill" style="width:42%"></div><div class="thumb" style="left:40%"></div></div></div>
      <div class="ctrl"><div class="row"><span>Phase drift</span><span class="val">0.36</span></div><div class="track"><div class="fill" style="width:55%"></div><div class="thumb" style="left:53%"></div></div></div>
      <div class="ctrl"><div class="row"><span>Highlight line</span><span class="val" style="color:#f472b6">#F472B6</span></div><div class="track"><div class="fill" style="width:100%;background:#f472b6"></div></div></div>
      <div class="code"><span class="kw">float</span> <span class="fn">contour</span>(vec2 p) {<br>&nbsp;&nbsp;<span class="kw">return</span> <span class="fn">sin</span>(p.x * <span class="nu">10.5</span> + u_time);<br>}</div>
    </div>
  </body></html>`,

  'checkout-audit-shot.png': `<!doctype html><html><head><meta charset="utf-8"><style>
    ${fontFaces}
    * { box-sizing: border-box; margin: 0; padding: 0; }
    body { width: 1280px; height: 800px; background: #f3f5f8; color: #0f172a; font-family: 'Inter', sans-serif; display: grid; grid-template-columns: 248px 1fr; }
    .side { background: #ffffff; border-right: 1px solid #e2e8f0; padding: 36px 24px; display: flex; flex-direction: column; gap: 6px; }
    .ws { display: flex; align-items: center; gap: 10px; font-size: 16px; font-weight: 600; color: #0f172a; margin-bottom: 28px; padding: 0 10px; letter-spacing: -0.015em; }
    .dot { width: 26px; height: 26px; border-radius: 7px; background: #2563eb; color: #ffffff; display: inline-flex; align-items: center; justify-content: center; font-size: 13px; font-weight: 700; }
    .nav { padding: 10px 12px; border-radius: 8px; font-size: 14px; font-weight: 500; color: #64748b; }
    .nav.active { background: #eff6ff; color: #1d4ed8; font-weight: 600; }
    .sep { height: 1px; background: #f1f5f9; margin: 14px 10px; }
    .main { padding: 48px 64px; display: flex; flex-direction: column; }
    .crumb { font-size: 13px; color: #64748b; margin-bottom: 10px; }
    .head { display: flex; justify-content: space-between; align-items: center; margin-bottom: 32px; }
    h1 { font-size: 28px; font-weight: 600; letter-spacing: -0.02em; color: #0f172a; }
    .badge { background: #ecfdf5; color: #047857; border: 1px solid #a7f3d0; font-size: 13px; font-weight: 600; padding: 6px 14px; border-radius: 999px; }
    .card { background: #ffffff; border: 1px solid #e2e8f0; border-radius: 14px; padding: 34px 38px; box-shadow: 0 1px 3px rgba(15,23,42,0.04); display: flex; flex-direction: column; gap: 26px; }
    .field { display: flex; flex-direction: column; gap: 8px; }
    .lbl { font-size: 14px; font-weight: 600; color: #1e293b; }
    .hint { font-size: 13px; color: #64748b; }
    .inp { background: #f8fafc; border: 1px solid #cbd5e1; border-radius: 9px; padding: 14px 16px; font-family: 'JetBrains Mono', monospace; font-size: 15px; color: #0f172a; }
    .events { display: grid; grid-template-columns: repeat(2, 1fr); gap: 12px; margin-top: 4px; }
    .ev { display: flex; align-items: center; gap: 10px; padding: 12px 14px; border: 1px solid #e2e8f0; border-radius: 9px; font-size: 14px; color: #334155; background: #ffffff; }
    .chk { width: 16px; height: 16px; border-radius: 4px; background: #2563eb; display: inline-flex; align-items: center; justify-content: center; color: #fff; font-size: 11px; font-weight: 700; }
    .chk.off { background: #fff; border: 1.5px solid #cbd5e1; }
    .foot { display: flex; justify-content: flex-end; gap: 12px; border-top: 1px solid #f1f5f9; padding-top: 24px; margin-top: 4px; }
    .btn-ghost { padding: 12px 20px; border-radius: 9px; border: 1px solid #cbd5e1; background: #fff; color: #334155; font-size: 14px; font-weight: 500; }
    .btn-pri { padding: 12px 24px; border-radius: 9px; background: #2563eb; color: #ffffff; font-size: 14px; font-weight: 600; }
  </style></head><body>
    <aside class="side">
      <div class="ws"><span class="dot">A</span><span>Acme Cloud</span></div>
      <div class="nav">Overview</div>
      <div class="nav">Deployments</div>
      <div class="nav">Analytics</div>
      <div class="sep"></div>
      <div class="nav">General</div>
      <div class="nav">API keys</div>
      <div class="nav active">Webhooks</div>
      <div class="nav">Team</div>
      <div class="nav">Billing</div>
    </aside>
    <main class="main">
      <div class="crumb">Settings &nbsp;/&nbsp; Developers &nbsp;/&nbsp; Webhooks</div>
      <div class="head">
        <h1>Webhook endpoint</h1>
        <span class="badge">Active</span>
      </div>
      <section class="card">
        <div class="field">
          <span class="lbl">Endpoint URL</span>
          <span class="hint">Receives signed JSON event payloads over HTTPS.</span>
          <div class="inp">https://api.studio.dev/webhooks/releases</div>
        </div>
        <div class="field">
          <span class="lbl">Signing secret</span>
          <span class="hint">Verify each request header before processing.</span>
          <div class="inp">whsec_live_94f2a8c1e7b03d6e529c</div>
        </div>
        <div class="field">
          <span class="lbl">Subscribed events</span>
          <div class="events">
            <div class="ev"><span class="chk">✓</span>release.published</div>
            <div class="ev"><span class="chk">✓</span>deploy.succeeded</div>
            <div class="ev"><span class="chk">✓</span>build.failed</div>
            <div class="ev"><span class="chk off"></span>member.invited</div>
          </div>
        </div>
        <div class="foot">
          <div class="btn-ghost">Send test event</div>
          <div class="btn-pri">Save endpoint</div>
        </div>
      </section>
    </main>
  </body></html>`,

  'terminal-bench-shot.png': `<!doctype html><html><head><meta charset="utf-8"><style>
    ${fontFaces}
    * { box-sizing: border-box; margin: 0; padding: 0; }
    body { width: 1280px; height: 800px; background: #1e1e2e; color: #cdd6f4; font-family: 'JetBrains Mono', monospace; padding: 52px 58px; font-size: 20px; line-height: 1.72; }
    .hdr { display: flex; justify-content: space-between; color: #9399b2; font-size: 16px; border-bottom: 1px solid #313244; padding-bottom: 18px; margin-bottom: 34px; }
    .dim { color: #7f849c; }
    .ok { color: #a6e3a1; }
    .err { color: #f38ba8; }
    .warn { color: #f9e2af; }
    .hi { background: #313244; color: #89b4fa; padding: 2px 10px; border-radius: 5px; }
    .box { margin-top: 32px; border: 1px solid #45475a; background: #181825; border-radius: 10px; padding: 26px 30px; }
  </style></head><body>
    <div class="hdr"><span>ghostty — ~/projects/studio-ui</span><span>pnpm test:a11y</span></div>
    <div><span class="dim">$</span> pnpm run check:contrast</div>
    <div style="margin-top:16px"><span class="ok">PASS</span> button/primary &nbsp; <span class="dim">#FFFFFF on #2563EB</span> &nbsp; 5.2:1</div>
    <div><span class="ok">PASS</span> text/heading &nbsp;&nbsp;&nbsp; <span class="dim">#1C1917 on #FAF8F4</span> &nbsp; 16.4:1</div>
    <div><span class="ok">PASS</span> border/subtle &nbsp;&nbsp; <span class="dim">#D6D0C4 on #FFFFFF</span> &nbsp; AA UI</div>
    <div style="margin-top:20px"><span class="err">ERROR:</span> Contrast ratio 3.8:1 below WCAG AA threshold</div>
    <div><span class="warn">TOKEN:</span> --label-muted (#94A3B8 on #F5EFE6)</div>
    <div><span class="hi">HINT:</span> &nbsp;darken --label-muted to #6B6154 (5.1:1)</div>
    <div class="box">
      <div class="dim">Summary</div>
      <div style="margin-top:8px">Checks run: 42 &nbsp;&nbsp; Passed: 41 &nbsp;&nbsp; Failed: 1</div>
      <div>Duration: &nbsp;&nbsp;184ms (offline static scan)</div>
    </div>
  </body></html>`,
}

class CDP {
  constructor(url) {
    this.url = url
    this.ws = null
    this.id = 0
    this.pending = new Map()
  }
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
  close() { this.ws?.close() }
}

const tmpProfile = fs.mkdtempSync(path.join(os.tmpdir(), 'tote-shots-'))
const chrome = spawn(CHROME, [
  '--no-sandbox',
  '--disable-setuid-sandbox',
  '--disable-gpu',
  '--disable-gpu-sandbox',
  '--disable-dev-shm-usage',
  '--disable-crash-reporter',
  '--disable-background-networking',
  '--disable-extensions',
  '--allow-file-access-from-files',
  '--remote-debugging-port=0',
  `--user-data-dir=${tmpProfile}`,
  'about:blank',
], { stdio: ['ignore', 'ignore', 'pipe'] })

let wsUrl = null
let stderrBuf = ''
await new Promise((resolve, reject) => {
  const timeout = setTimeout(() => reject(new Error('Chrome startup timeout: ' + stderrBuf)), 15000)
  chrome.stderr.on('data', (chunk) => {
    const s = chunk.toString()
    stderrBuf += s
    const m = s.match(/DevTools listening on (ws:\/\/[^\s]+)/)
    if (m) {
      wsUrl = m[1]
      clearTimeout(timeout)
      resolve()
    }
  })
  chrome.on('exit', (code, signal) => {
    clearTimeout(timeout)
    reject(new Error(`Chrome exited early: code=${code} signal=${signal} stderr=${stderrBuf}`))
  })
})

const cdp = new CDP(wsUrl)
await cdp.connect()
const { targetId } = await cdp.send('Target.createTarget', { url: 'about:blank' })
const listResp = await fetch(`http://${new URL(wsUrl).host}/json/list`)
const targets = await listResp.json()
const pageTarget = targets.find(t => t.id === targetId)
const page = new CDP(pageTarget.webSocketDebuggerUrl)
await page.connect()
await page.send('Page.enable')
await page.send('Emulation.setDeviceMetricsOverride', { width: 1280, height: 800, deviceScaleFactor: 2, mobile: false })

for (const [filename, html] of Object.entries(pages)) {
  const htmlFile = path.join(tmpProfile, filename + '.html')
  fs.writeFileSync(htmlFile, html, 'utf8')
  await page.send('Page.navigate', { url: 'file://' + htmlFile })
  await new Promise(r => setTimeout(r, 450))
  await page.send('Runtime.evaluate', { expression: 'document.fonts.ready.then(() => true)', awaitPromise: true })
  await new Promise(r => setTimeout(r, 150))
  const { data } = await page.send('Page.captureScreenshot', { format: 'png' })
  fs.writeFileSync(path.join(OUT_DIR, filename), Buffer.from(data, 'base64'))
  console.log('Generated:', filename)
}

page.close()
cdp.close()
chrome.kill()
fs.rmSync(tmpProfile, { recursive: true, force: true })
