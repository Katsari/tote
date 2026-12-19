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

function jpgDataUri(filename) {
  return 'data:image/jpeg;base64,' + fs.readFileSync(path.join(OUT_DIR, filename)).toString('base64')
}

const PHOTO_NATURAL = jpgDataUri('photo-tote-natural.jpg')
const PHOTO_FOREST = jpgDataUri('photo-tote-forest.jpg')
const PHOTO_SLATE = jpgDataUri('photo-tote-slate.jpg')

const pages = {
  // 1. Realistic modern e-commerce checkout (gallery white + architectural stone, zero fake tokens, zero em dashes/dots)
  'loom-checkout-shot.png': `<!doctype html><html><head><meta charset="utf-8"><style>
    ${fontFaces}
    * { box-sizing: border-box; margin: 0; padding: 0; }
    body { width: 1280px; height: 800px; background: #ffffff; color: #111827; font-family: 'Inter', sans-serif; display: grid; grid-template-columns: 1.15fr 0.85fr; font-variant-numeric: tabular-nums; }
    .left { padding: 40px 64px 44px; display: flex; flex-direction: column; justify-content: space-between; border-right: 1px solid #e5e7eb; }
    .right { background: #f5f6f7; padding: 40px 56px 44px; display: flex; flex-direction: column; justify-content: space-between; }
    .brand { font-size: 20px; font-weight: 600; letter-spacing: -0.025em; color: #111827; display: flex; align-items: center; justify-content: space-between; padding-bottom: 24px; border-bottom: 1px solid #e5e7eb; }
    .back { font-size: 14px; font-weight: 400; color: #4b5563; }
    h1 { font-size: 24px; font-weight: 600; letter-spacing: -0.02em; margin-top: 24px; margin-bottom: 20px; }
    .section { margin-bottom: 22px; }
    .label { font-size: 13px; font-weight: 500; color: #374151; margin-bottom: 7px; display: flex; justify-content: space-between; }
    .err-text { color: #b91c1c; font-weight: 500; }
    .field { height: 46px; border: 1px solid #d1d5db; border-radius: 8px; padding: 0 14px; display: flex; align-items: center; justify-content: space-between; font-size: 15px; color: #111827; background: #ffffff; }
    .field.error { border-color: #dc2626; background: #fef2f2; }
    .field-stack { border: 1px solid #d1d5db; border-radius: 8px; padding: 12px 14px; font-size: 15px; line-height: 1.5; color: #111827; background: #ffffff; }
    .muted { color: #6b7280; font-size: 14px; }
    .promo-row { display: flex; gap: 10px; }
    .apply-btn { height: 46px; padding: 0 20px; border-radius: 8px; border: 1px solid #d1d5db; background: #ffffff; font-size: 14px; font-weight: 500; color: #111827; display: flex; align-items: center; }
    .summary-title { font-size: 18px; font-weight: 600; letter-spacing: -0.015em; padding-bottom: 20px; border-bottom: 1px solid #e5e7eb; }
    .item { display: flex; gap: 18px; align-items: center; padding: 24px 0; border-bottom: 1px solid #e5e7eb; }
    .thumb { width: 88px; height: 88px; border-radius: 8px; object-fit: cover; background: #eef0f2; flex-shrink: 0; }
    .item-name { font-size: 16px; font-weight: 600; margin-bottom: 4px; color: #111827; }
    .item-meta { font-size: 14px; color: #4b5563; }
    .item-price { margin-left: auto; font-size: 16px; font-weight: 600; color: #111827; }
    .totals { padding: 24px 0; display: flex; flex-direction: column; gap: 14px; }
    .trow { display: flex; justify-content: space-between; font-size: 15px; color: #4b5563; }
    .trow strong { font-weight: 500; color: #111827; }
    .grand { display: flex; justify-content: space-between; align-items: baseline; padding-top: 18px; margin-top: 6px; border-top: 1px solid #d1d5db; font-size: 18px; font-weight: 600; color: #111827; }
    .grand span:last-child { font-size: 24px; letter-spacing: -0.02em; }
    .cta { height: 52px; border-radius: 8px; background: #1b4332; color: #ffffff; font-size: 15px; font-weight: 600; display: flex; align-items: center; justify-content: center; margin-top: 20px; }
    .foot { font-size: 13px; color: #6b7280; margin-top: 14px; text-align: center; }
  </style></head><body>
    <div class="left">
      <div>
        <div class="brand"><span>Loom &amp; Carry</span><span class="back">Order #LC-4092</span></div>
        <h1>Checkout</h1>

        <div class="section">
          <div class="label"><span>Promo code</span><span class="err-text">Not eligible for 14 oz Market Tote</span></div>
          <div class="promo-row">
            <div class="field error" style="flex:1;"><span>CARRY15</span><span style="color:#b91c1c;font-size:13px;">Invalid code</span></div>
            <div class="apply-btn">Apply</div>
          </div>
        </div>

        <div class="section">
          <div class="label"><span>Customer contact and delivery</span></div>
          <div class="field-stack">
            <div>maya.chen@example.com</div>
            <div class="muted">Maya Chen, 418 Mercer St, Apt 4B, Seattle, WA 98109</div>
          </div>
        </div>

        <div class="section" style="margin-bottom:0;">
          <div class="label"><span>Payment method</span></div>
          <div class="field"><span>Visa ending in 4242</span><span class="muted">Expires 09/28</span></div>
        </div>
      </div>
      <div class="muted">loomcarry.shop/checkout</div>
    </div>

    <div class="right">
      <div>
        <div class="summary-title">Order summary</div>
        <div class="item">
          <img class="thumb" src="${PHOTO_NATURAL}" alt="Market Tote 14 oz" />
          <div>
            <div class="item-name">Market Tote 14 oz</div>
            <div class="item-meta">Natural Ecru, SKU LC-TOTE-14</div>
            <div class="item-meta">Qty 2</div>
          </div>
          <div class="item-price">$44.00</div>
        </div>
        <div class="totals">
          <div class="trow"><span>Subtotal</span><strong>$44.00</strong></div>
          <div class="trow"><span>Standard shipping (free over $40)</span><strong>$5.00</strong></div>
          <div class="trow"><span>Estimated tax</span><strong>$0.00</strong></div>
          <div class="grand"><span>Total</span><span>$49.00</span></div>
        </div>
      </div>
      <div>
        <div class="cta">Pay $49.00</div>
        <div class="foot">Encrypted checkout via Stripe</div>
      </div>
    </div>
  </body></html>`,

  // 2. Editorial storefront using all 3 studio-photographed canvas tote bags (gallery white, zero card cages, zero badges)
  'loom-storefront-card.png': `<!doctype html><html><head><meta charset="utf-8"><style>
    ${fontFaces}
    * { box-sizing: border-box; margin: 0; padding: 0; }
    body { width: 1280px; height: 800px; background: #ffffff; color: #111827; font-family: 'Inter', sans-serif; padding: 0 64px 48px; display: flex; flex-direction: column; font-variant-numeric: tabular-nums; }
    header { height: 76px; display: flex; align-items: center; justify-content: space-between; border-bottom: 1px solid #e5e7eb; }
    .wordmark { font-size: 21px; font-weight: 600; letter-spacing: -0.025em; }
    nav { display: flex; gap: 32px; font-size: 14px; color: #4b5563; }
    nav span:first-child { color: #111827; font-weight: 500; }
    .intro { display: flex; justify-content: space-between; align-items: flex-end; padding: 34px 0 28px; }
    h1 { font-size: 40px; font-weight: 600; letter-spacing: -0.03em; line-height: 1.08; }
    .sub { font-size: 15px; color: #4b5563; max-width: 340px; line-height: 1.45; text-align: right; }
    .grid { display: grid; grid-template-columns: repeat(3, 1fr); gap: 28px; flex: 1; }
    .item { display: flex; flex-direction: column; }
    .photo-wrap { width: 100%; height: 420px; background: #eef0f2; overflow: hidden; margin-bottom: 14px; }
    .photo-wrap img { width: 100%; height: 100%; object-fit: cover; display: block; }
    .meta-top { display: flex; justify-content: space-between; align-items: baseline; margin-bottom: 4px; }
    .name { font-size: 16px; font-weight: 600; color: #111827; }
    .price { font-size: 15px; font-weight: 500; color: #111827; }
    .desc { font-size: 14px; color: #6b7280; }
  </style></head><body>
    <header>
      <div class="wordmark">Loom &amp; Carry</div>
      <nav><span>Shop</span><span>Materials</span><span>Journal</span><span>Bag (2)</span></nav>
    </header>
    <div class="intro">
      <h1>Heavyweight canvas,<br>built for daily carry</h1>
      <p class="sub">Unbleached duck and waxed cotton totes sewn in small batches. Free domestic shipping over $40.</p>
    </div>
    <div class="grid">
      <div class="item">
        <div class="photo-wrap"><img src="${PHOTO_NATURAL}" alt="Market Tote 14 oz" /></div>
        <div class="meta-top"><span class="name">Market Tote 14 oz</span><span class="price">$22</span></div>
        <div class="desc">Natural ecru cotton duck, SKU LC-TOTE-14</div>
      </div>
      <div class="item">
        <div class="photo-wrap"><img src="${PHOTO_FOREST}" alt="Studio Carry 16 oz" /></div>
        <div class="meta-top"><span class="name">Studio Carry 16 oz</span><span class="price">$32</span></div>
        <div class="desc">Deep forest waxed canvas, SKU LC-TOTE-16</div>
      </div>
      <div class="item">
        <div class="photo-wrap"><img src="${PHOTO_SLATE}" alt="Everyday Carry 12 oz" /></div>
        <div class="meta-top"><span class="name">Everyday Carry 12 oz</span><span class="price">$18</span></div>
        <div class="desc">Slate charcoal twill pocket, SKU LC-TOTE-12</div>
      </div>
    </div>
  </body></html>`,

  // 3. Clean design-system colorways & fabric specification sheet (gallery stone, zero em dashes/dots)
  'loom-brand-palette.png': `<!doctype html><html><head><meta charset="utf-8"><style>
    ${fontFaces}
    * { box-sizing: border-box; margin: 0; padding: 0; }
    body { width: 1280px; height: 800px; background: #f5f6f7; color: #111827; font-family: 'Inter', sans-serif; padding: 52px 60px; display: flex; flex-direction: column; justify-content: space-between; font-variant-numeric: tabular-nums; }
    .top { display: flex; justify-content: space-between; align-items: baseline; border-bottom: 1px solid #d1d5db; padding-bottom: 22px; }
    h1 { font-size: 32px; font-weight: 600; letter-spacing: -0.025em; }
    .meta { font-size: 14px; color: #4b5563; }
    .grid { display: grid; grid-template-columns: repeat(4, 1fr); gap: 22px; margin: 28px 0; }
    .sw { background: #ffffff; border: 1px solid #e5e7eb; border-radius: 10px; overflow: hidden; }
    .color { height: 176px; }
    .info { padding: 16px 18px; }
    .name { font-size: 15px; font-weight: 600; margin-bottom: 4px; }
    .hex { font-family: 'JetBrains Mono', monospace; font-size: 13px; color: #4b5563; }
    .bottom { display: grid; grid-template-columns: 1.15fr 1fr; gap: 24px; }
    .panel { background: #ffffff; border: 1px solid #e5e7eb; border-radius: 10px; padding: 24px 28px; }
    h2 { font-size: 16px; font-weight: 600; margin-bottom: 14px; color: #111827; }
    .row { display: flex; justify-content: space-between; padding: 11px 0; border-bottom: 1px solid #f3f4f6; font-size: 14px; }
    .row:last-child { border-bottom: none; }
    .val { color: #4b5563; font-family: 'JetBrains Mono', monospace; font-size: 13px; }
  </style></head><body>
    <div class="top">
      <h1>Loom &amp; Carry colorways and fabric spec</h1>
      <span class="meta">Season 04, WCAG AA verified</span>
    </div>
    <div class="grid">
      <div class="sw"><div class="color" style="background:#1b4332"></div><div class="info"><div class="name">Forest Canvas</div><div class="hex">#1B4332 (11.4:1 on white)</div></div></div>
      <div class="sw"><div class="color" style="background:#3f4752"></div><div class="info"><div class="name">Slate Webbing</div><div class="hex">#3F4752 (9.2:1 on white)</div></div></div>
      <div class="sw"><div class="color" style="background:#e8e2d5"></div><div class="info"><div class="name">Natural Ecru</div><div class="hex">#E8E2D5 (14 oz duck)</div></div></div>
      <div class="sw"><div class="color" style="background:#111827"></div><div class="info"><div class="name">Deep Ink</div><div class="hex">#111827 (body text)</div></div></div>
    </div>
    <div class="bottom">
      <div class="panel">
        <h2>Bag dimensions and weights</h2>
        <div class="row"><span>Market Tote (LC-TOTE-14)</span><span class="val">14 oz duck, 38 x 42 cm</span></div>
        <div class="row"><span>Studio Carry (LC-TOTE-16)</span><span class="val">16 oz waxed, 40 x 34 cm</span></div>
        <div class="row"><span>Everyday Carry (LC-TOTE-12)</span><span class="val">12 oz twill, 36 x 40 cm</span></div>
      </div>
      <div class="panel">
        <h2>Storefront UI tokens</h2>
        <div class="row"><span>Primary action</span><span class="val">#1B4332 / #FFFFFF</span></div>
        <div class="row"><span>Free shipping threshold</span><span class="val">$40.00 domestic</span></div>
        <div class="row"><span>Surface stone</span><span class="val">#F5F6F7 / #E5E7EB</span></div>
      </div>
    </div>
  </body></html>`,

  // 4. Realistic Vitest terminal failure testing integer-cents calculateShipping()
  'loom-inventory-terminal.png': `<!doctype html><html><head><meta charset="utf-8"><style>
    ${fontFaces}
    * { box-sizing: border-box; margin: 0; padding: 0; }
    body { width: 1280px; height: 800px; background: #121316; color: #e4e6eb; font-family: 'JetBrains Mono', monospace; padding: 48px 56px; display: flex; flex-direction: column; gap: 22px; }
    .bar { display: flex; justify-content: space-between; color: #7e8591; font-size: 14px; border-bottom: 1px solid #262932; padding-bottom: 16px; }
    .cmd { font-size: 18px; color: #f0f1f2; }
    .prompt { color: #a985e6; }
    .block { background: #181a1f; border: 1px solid #2a2e38; border-radius: 10px; padding: 24px 28px; font-size: 15px; line-height: 1.85; }
    .pass { color: #86efac; }
    .fail { color: #f87171; font-weight: 600; }
    .dim { color: #8b929e; }
    .hl { color: #cbb0f7; }
    .num { color: #fbbf24; }
  </style></head><body>
    <div class="bar"><span>ghostty: ~/projects/loom-carry</span><span>vitest 3.2, node 26</span></div>
    <div class="cmd"><span class="prompt">$</span> pnpm test src/lib/shipping.test.ts</div>
    <div class="block">
      <div><span class="pass">PASS</span> src/lib/shipping.test.ts &gt; applies $5.00 standard rate under 1500g <span class="dim">(3ms)</span></div>
      <div><span class="pass">PASS</span> src/lib/shipping.test.ts &gt; adds heavy parcel surcharge over 1500g <span class="dim">(2ms)</span></div>
      <div style="margin-top:12px;"><span class="fail">FAIL</span> src/lib/shipping.test.ts &gt; waives domestic shipping at $40.00 subtotal</div>
      <div style="margin-top:8px;" class="dim">AssertionError: expected shipping quote amountCents to equal 0</div>
      <div>  SKU: <span class="hl">LC-TOTE-14</span> (Market Tote 14 oz x 2, subtotalCents: <span class="num">4400</span>)</div>
      <div>  Expected: <span class="pass">0</span></div>
      <div>  Received: <span class="fail">500</span></div>
      <div style="margin-top:14px;" class="dim">  at calculateShipping (src/lib/shipping.ts:24:12)</div>
    </div>
    <div class="block" style="display:flex;justify-content:space-between;">
      <span>Tests: <span class="fail">1 failed</span>, <span class="pass">14 passed</span>, 15 total</span>
      <span class="dim">Duration 214ms</span>
    </div>
  </body></html>`,
}

const server = http.createServer((req, res) => {
  const name = path.basename(req.url || '')
  if (pages[name]) {
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' })
    res.end(pages[name])
    return
  }
  res.writeHead(404); res.end()
})

await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
const port = server.address().port
const tmpProfile = fs.mkdtempSync(path.join(os.tmpdir(), 'tote-shots-'))

const chrome = spawn(CHROME, [
  '--remote-debugging-port=0',
  `--user-data-dir=${tmpProfile}`,
  '--window-size=1280,800',
  '--disable-gpu',
  '--no-sandbox',
  'about:blank',
], { stdio: ['ignore', 'pipe', 'pipe'] })

const wsUrl = await new Promise((resolve, reject) => {
  let buf = ''
  chrome.stderr.on('data', (chunk) => {
    buf += chunk.toString()
    const m = buf.match(/DevTools listening on (ws:\/\/[^\s]+)/)
    if (m) resolve(m[1])
  })
  chrome.on('exit', (code) => reject(new Error(`chrome exited ${code}: ${buf}`)))
})

const ws = new WebSocket(wsUrl)
await new Promise((res, rej) => { ws.addEventListener('open', res, { once: true }); ws.addEventListener('error', rej, { once: true }) })
let nextId = 1
const pending = new Map()
ws.addEventListener('message', (ev) => {
  const m = JSON.parse(ev.data)
  if (m.id && pending.has(m.id)) {
    const { resolve, reject } = pending.get(m.id)
    pending.delete(m.id)
    m.error ? reject(new Error(m.error.message)) : resolve(m.result)
  }
})
const send = (method, params = {}, sessionId) => new Promise((resolve, reject) => {
  const id = nextId++
  pending.set(id, { resolve, reject })
  const payload = { id, method, params }
  if (sessionId) payload.sessionId = sessionId
  ws.send(JSON.stringify(payload))
})

const { targetInfos } = await send('Target.getTargets')
const target = targetInfos.find(t => t.type === 'page')
const { sessionId } = await send('Target.attachToTarget', { targetId: target.targetId, flatten: true })
await send('Page.enable', {}, sessionId)
await send('Emulation.setDeviceMetricsOverride', { width: 1280, height: 800, deviceScaleFactor: 1, mobile: false }, sessionId)

for (const filename of Object.keys(pages)) {
  await send('Page.navigate', { url: `http://127.0.0.1:${port}/${filename}` }, sessionId)
  await new Promise(r => setTimeout(r, 400))
  const { data } = await send('Page.captureScreenshot', { format: 'png' }, sessionId)
  fs.writeFileSync(path.join(OUT_DIR, filename), Buffer.from(data, 'base64'))
  console.log('Generated', filename)
}

ws.close()
chrome.kill()
server.close()
fs.rmSync(tmpProfile, { recursive: true, force: true })
console.log('Done generating realistic Loom & Carry shots!')
