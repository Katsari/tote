#!/usr/bin/env node
/**
 * On-demand visual & desktop verification for Tote using Daytona Computer Use sandboxes.
 * Follows the official Daytona v0 (Windows + Linux) and v2 (Linux) `@daytona/sdk@2` APIs.
 *
 * Local examples:
 *   DAYTONA_API_KEY=... pnpm verify:daytona -- --os windows --artifact ./dist-release/windows/Tote_0.3.1_x64.msi
 *   DAYTONA_API_KEY=... pnpm verify:daytona -- --os windows --artifact ./dist-release/windows/tote-0.3.1-windows-x86_64.zip
 *   DAYTONA_API_KEY=... pnpm verify:daytona -- --os linux --platform v2 --artifact ./dist-release/linux/Tote_0.3.1_amd64.deb
 *
 * Safe dry run (no sandbox created, zero credits used):
 *   pnpm verify:daytona -- --dry-run --os windows --artifact /tmp/Tote.msi
 */

import fs from 'node:fs'
import path from 'node:path'
import { parseArgs } from 'node:util'

const MCP_PROBE_LINES = [
  '{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-03-26","capabilities":{},"clientInfo":{"name":"daytona","version":"1.0"}}}',
  '{"jsonrpc":"2.0","id":2,"method":"tools/list","params":{}}',
]

const HELP_TEXT = `Usage: node scripts/daytona-verify.mjs [options]

Options:
  --os <windows|linux>       Target OS sandbox (default: windows)
  --platform <auto|v0|v2>    Daytona platform version (default: auto -> v0 for Linux and Windows)
  --artifact <path|url>      Path or HTTPS URL to Tote installer (.msi, .zip, or .deb)
  --snapshot <name>          Optional Daytona snapshot/image override (default: windows-small on v0 windows)
  --output <dir>             Output directory for screenshots & summary (default: tmp/daytona-verify/<os>-<ts>)
  --dry-run                  Validate arguments without creating a Daytona sandbox
  -h, --help                 Show this help message

Environment:
  DAYTONA_API_KEY            Required unless --dry-run is set
  DAYTONA_PLATFORM           Optional default for --platform (v0 or v2)
  DAYTONA_TARGET             Optional v0 target / v2 region
`

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms))

function parseCli(argv) {
  const { values } = parseArgs({
    args: argv.filter(a => a !== '--'),
    strict: true,
    options: {
      os: { type: 'string', default: 'windows' },
      platform: { type: 'string', default: process.env.DAYTONA_PLATFORM || 'auto' },
      artifact: { type: 'string', default: '' },
      snapshot: { type: 'string', default: '' },
      output: { type: 'string', default: '' },
      'dry-run': { type: 'boolean', default: false },
      help: { type: 'boolean', short: 'h', default: false },
    },
  })
  return {
    os: values.os.toLowerCase(),
    platform: values.platform.toLowerCase(),
    artifact: values.artifact,
    snapshot: values.snapshot,
    output: values.output,
    dryRun: values['dry-run'],
    help: values.help,
  }
}

function resolveTarget(opts) {
  if (opts.os !== 'windows' && opts.os !== 'linux') {
    throw new Error(`Unsupported --os: ${opts.os} (expected windows or linux)`)
  }
  if (!['auto', 'v0', 'v2'].includes(opts.platform)) {
    throw new Error(`Unsupported --platform: ${opts.platform} (expected auto, v0, or v2)`)
  }
  const platform = opts.platform === 'auto' ? 'v0' : opts.platform
  if (opts.os === 'windows' && platform === 'v2') {
    throw new Error('Daytona v2 Windows sandboxes are not generally available yet; use --platform v0 for Windows.')
  }
  if (!opts.artifact) {
    throw new Error('Missing required --artifact <path-or-url> argument.')
  }
  const lower = opts.artifact.toLowerCase().split('?')[0]
  const artifactKind =
    opts.os === 'windows'
      ? lower.endsWith('.msi') ? 'msi' : lower.endsWith('.zip') ? 'zip' : null
      : lower.endsWith('.deb') ? 'deb' : null
  if (!artifactKind) {
    throw new Error(`Artifact '${opts.artifact}' does not match --os ${opts.os}`)
  }
  const snapshot = opts.snapshot || (platform === 'v0' ? (opts.os === 'windows' ? 'windows-small' : 'daytona-medium') : '')
  return { platform, artifactKind, snapshot }
}

async function loadArtifactBytes(artifactRef) {
  if (/^https?:\/\//i.test(artifactRef)) {
    const res = await fetch(artifactRef)
    if (!res.ok) throw new Error(`Artifact download failed (${res.status}): ${artifactRef}`)
    return {
      bytes: Buffer.from(await res.arrayBuffer()),
      filename: path.basename(new URL(artifactRef).pathname) || 'tote-artifact',
    }
  }
  const resolved = path.resolve(artifactRef)
  if (!fs.existsSync(resolved)) throw new Error(`Artifact not found: ${resolved}`)
  return { bytes: fs.readFileSync(resolved), filename: path.basename(resolved) }
}

async function createSession(daytona, { platform, os, snapshot }) {
  const target = process.env.DAYTONA_TARGET || undefined
  const writePng = (outDir, name, b64) => {
    if (!b64) throw new Error(`Daytona screenshot '${name}' returned empty image data`)
    const dest = path.join(outDir, `${name}.png`)
    fs.writeFileSync(dest, Buffer.from(b64.replace(/^data:image\/\w+;base64,/, ''), 'base64'))
    console.log(`Saved screenshot: ${dest}`)
    return dest
  }

  if (platform === 'v0') {
    const envVars = os === 'windows' ? { DAYTONA_SHELL: 'powershell.exe' } : { VNC_RESOLUTION: '1280x720' }
    const sandbox = await daytona.v0.create({
      snapshot,
      ephemeral: true,
      ttlMinutes: 15,
      envVars,
      ...(target ? { target } : {}),
    })
    return {
      id: sandbox.id,
      upload: (bytes, remotePath) => sandbox.fs.uploadFile(bytes, remotePath),
      exec: async cmd => {
        const res = await sandbox.process.executeCommand(cmd)
        return { exitCode: res?.exitCode ?? 0, output: String(res?.result ?? '') }
      },
      startDesktop: async () => {
        await sandbox.computerUse.start()
        await sleep(2000)
      },
      displaySize: async () => {
        const info = await sandbox.computerUse.display.getInfo()
        const d = info?.primary_display ?? info?.displays?.[0]
        const width = Number(d?.width) > 0 ? Number(d.width) : 1280
        const height = Number(d?.height) > 0 ? Number(d.height) : 720
        return { width, height }
      },
      screenshot: async (outDir, name, region) => {
        const res = region
          ? await sandbox.computerUse.screenshot.takeRegion(region)
          : await sandbox.computerUse.screenshot.takeFullScreen()
        return writePng(outDir, name, res?.screenshot)
      },
      windowTitles: async () => {
        const res = await sandbox.computerUse.display.getWindows()
        return (res?.windows ?? []).map(w => w.title).filter(Boolean)
      },
      destroy: () => sandbox.delete(60, true),
    }
  }

  // Daytona v2 (Linux Firecracker VM with XFCE desktop)
  const createOpts = {
    resources: { cpu: 1, memoryMib: 4096, diskMib: 20480 },
    desktop: { environment: 'xfce', resolution: { width: 1280, height: 720 } },
    lifecyclePolicy: { timeoutSeconds: 900, onTimeout: 'delete' },
    ...(target ? { region: target } : {}),
  }
  const sandbox = snapshot
    ? await daytona.v2.create(snapshot, createOpts)
    : await daytona.v2.create(createOpts)
  if (sandbox.state !== 'started') {
    await sandbox.wait({ until: 'started', timeoutSeconds: 60 })
  }
  return {
    id: sandbox.id,
    upload: (bytes, remotePath) => sandbox.fs.writeBytes(remotePath, bytes),
    exec: async cmd => {
      const res = await sandbox.process.run(cmd)
      const exitCode = res?.reason === 'exited' && typeof res?.exitCode === 'number' ? res.exitCode : 1
      const output = String(res?.output || res?.stderr || res?.stdout || (res?.reason ? `process ${res.reason}` : ''))
      return { exitCode, output }
    },
    startDesktop: async () => {
      await sandbox.computerUse.start()
      for (let i = 0; i < 20; i += 1) {
        const st = await sandbox.computerUse.status()
        if (st?.desktop === 'ready') return
        if (st?.desktop === 'failed') {
          throw new Error(`Daytona v2 desktop failed: ${st.cause?.code} ${st.cause?.message}`)
        }
        await sleep(500)
      }
    },
    displaySize: async () => {
      const info = await sandbox.computerUse.display.info()
      const d = info?.displays?.[0]
      const width = Number(d?.width) > 0 ? Number(d.width) : 1280
      const height = Number(d?.height) > 0 ? Number(d.height) : 720
      return { width, height }
    },
    screenshot: async (outDir, name, region) => {
      const res = await sandbox.computerUse.screen.screenshot(region ? { region } : undefined)
      return writePng(outDir, name, res?.screenshot)
    },
    windowTitles: async () => {
      const res = await sandbox.computerUse.display.windows()
      return (res?.windows ?? []).map(w => w.title).filter(Boolean)
    },
    destroy: () => sandbox.delete(),
  }
}

async function runChecked(session, cmd, label) {
  const res = await session.exec(cmd)
  if (res.exitCode !== 0) {
    throw new Error(`${label} failed (exit ${res.exitCode}): ${res.output.trim()}`)
  }
  return res.output.trim()
}

async function verifyWindows(session, { bytes, filename, artifactKind, outDir }) {
  // DAYTONA_SHELL=powershell.exe is configured on create, so commands run natively in PowerShell.
  const remoteArtifact = `C:\\tote-verify\\${filename}`
  const fixturePath = 'C:\\tote-verify\\My Folder, Shots\\sample, shot.txt'
  await runChecked(
    session,
    `New-Item -ItemType Directory -Force -Path 'C:\\tote-verify','C:\\tote-verify\\My Folder, Shots' | Out-Null`,
    'create verify folders',
  )
  await session.upload(bytes, remoteArtifact)

  let installDir = 'C:\\tote-verify\\portable'
  if (artifactKind === 'msi') {
    await runChecked(
      session,
      `$p = Start-Process msiexec.exe -ArgumentList '/i','"${remoteArtifact}"','/qn','/norestart' -Wait -PassThru; exit $p.ExitCode`,
      'Windows MSI install',
    )
    installDir = await runChecked(
      session,
      `$d = @((Join-Path $env:ProgramFiles 'Tote'),(Join-Path $env:LOCALAPPDATA 'Programs\\Tote')) | Where-Object { Test-Path (Join-Path $_ 'tote.exe') } | Select-Object -First 1; if (-not $d) { exit 1 }; Write-Output $d`,
      'locate installed Tote',
    )
  } else {
    await runChecked(
      session,
      `Expand-Archive -Path '${remoteArtifact}' -DestinationPath '${installDir}' -Force`,
      'extract Windows portable zip',
    )
  }

  const toteExe = `${installDir}\\tote.exe`
  const mcpExe = `${installDir}\\tote-mcp.exe`
  const psProbe = MCP_PROBE_LINES.map(l => `'${l}'`).join(',')
  await runChecked(
    session,
    `$out = (@(${psProbe}) -join [Environment]::NewLine) | & '${mcpExe}'; if ($LASTEXITCODE -ne 0) { Write-Error "exit $LASTEXITCODE: $out"; exit 1 }; $tools = $out | Where-Object { $_.Trim().StartsWith('{') } | ForEach-Object { $_ | ConvertFrom-Json } | Where-Object { $_.id -eq 2 } | Select-Object -First 1; if (-not $tools -or -not ($tools.result.tools.name -contains 'tote_read_latest')) { Write-Error $out; exit 1 }`,
    'Windows tote-mcp handshake',
  )

  await runChecked(
    session,
    `Set-Content -Path '${fixturePath}' -Value 'Tote Daytona test' -Encoding utf8; Set-Clipboard -Value 'Tote Daytona clipboard'; Start-Process -FilePath '${toteExe}' -ArgumentList '--hidden'`,
    'launch Tote hidden',
  )
  await sleep(4000)
  await runChecked(
    session,
    `if (-not (Get-Process -Name tote -ErrorAction SilentlyContinue)) { Write-Error 'Tote background process exited before --show'; exit 1 }`,
    'verify Tote running on Windows',
  )
  await session.screenshot(outDir, '01-windows-desktop')

  const { width, height } = await session.displaySize()
  const trayW = Math.min(360, width)
  const trayH = Math.min(64, height)
  await session.screenshot(outDir, '01b-windows-tray-closeup', {
    x: Math.max(0, width - trayW),
    y: Math.max(0, height - trayH),
    width: trayW,
    height: trayH,
  })

  await runChecked(
    session,
    `$p = Start-Process -FilePath '${toteExe}' -ArgumentList '--show' -PassThru; if (-not $p.WaitForExit(15000)) { Stop-Process -Id $p.Id -Force -ErrorAction SilentlyContinue; Write-Error 'tote --show timed out'; exit 1 }; exit $p.ExitCode`,
    'show Tote window',
  )
  await sleep(2500)
  await session.screenshot(outDir, '02-windows-tote-window')

  await runChecked(
    session,
    `$p = Start-Process -FilePath '${toteExe}' -ArgumentList '--reveal','"${fixturePath}"' -PassThru; if (-not $p.WaitForExit(15000)) { Stop-Process -Id $p.Id -Force -ErrorAction SilentlyContinue; Write-Error 'tote --reveal timed out'; exit 1 }; exit $p.ExitCode`,
    'Windows tote --reveal',
  )
  await sleep(3000)
  await session.screenshot(outDir, '03-windows-explorer-reveal')
  const windows = await session.windowTitles()
  if (!windows.some(t => t.includes('My Folder, Shots'))) {
    throw new Error(`Expected Explorer window for 'My Folder, Shots', saw: ${JSON.stringify(windows)}`)
  }
  return windows
}

async function verifyLinux(session, { bytes, filename, outDir }) {
  const remoteArtifact = `/tmp/${filename}`
  const fixturePath = '/tmp/tote-verify/My Folder, Shots/sample, shot.txt'
  await session.upload(bytes, remoteArtifact)
  await runChecked(
    session,
    `DEBIAN_FRONTEND=noninteractive sudo apt-get update && DEBIAN_FRONTEND=noninteractive sudo apt-get install -y '${remoteArtifact}'`,
    'Linux .deb install',
  )
  const mcpInput = MCP_PROBE_LINES.join('\\n')
  await runChecked(
    session,
    `MCP_OUT="$(printf '${mcpInput}\\n' | /usr/bin/tote-mcp)" && printf '%s\\n' "$MCP_OUT" | grep -E -q '"id":2.*"tools":\\[.*"tote_read_latest"'`,
    'Linux tote-mcp handshake',
  )
  await runChecked(
    session,
    `mkdir -p '/tmp/tote-verify/My Folder, Shots' && printf 'Tote Daytona test\\n' > '${fixturePath}' && DISPLAY="\${DISPLAY:-:0}" nohup /usr/bin/tote --hidden >/tmp/tote.log 2>&1 &`,
    'launch Tote hidden',
  )
  await sleep(4000)
  await runChecked(
    session,
    `if ! pgrep -x tote >/dev/null 2>&1; then cat /tmp/tote.log >&2 || true; exit 1; fi`,
    'verify Tote running on Linux',
  )
  await session.screenshot(outDir, '01-linux-desktop')

  const { width, height } = await session.displaySize()
  const trayW = Math.min(360, width)
  const trayH = Math.min(48, height)
  await session.screenshot(outDir, '01b-linux-tray-closeup', {
    x: Math.max(0, width - trayW),
    y: 0,
    width: trayW,
    height: trayH,
  })

  await runChecked(
    session,
    `DISPLAY="\${DISPLAY:-:0}" timeout 15 /usr/bin/tote --show`,
    'show Tote window',
  )
  await sleep(2500)
  await session.screenshot(outDir, '02-linux-tote-window')

  await runChecked(
    session,
    `DISPLAY="\${DISPLAY:-:0}" timeout 15 /usr/bin/tote --reveal '${fixturePath}'`,
    'Linux tote --reveal',
  )
  await sleep(3000)
  await session.screenshot(outDir, '03-linux-file-manager-reveal')
  return session.windowTitles()
}

async function main() {
  const opts = parseCli(process.argv.slice(2))
  if (opts.help) {
    console.log(HELP_TEXT)
    return
  }
  const target = resolveTarget(opts)
  const stamp = new Date().toISOString().replaceAll(':', '-').replaceAll('.', '-')
  const outDir = path.resolve(opts.output || path.join('tmp', 'daytona-verify', `${opts.os}-${stamp}`))

  if (opts.dryRun) {
    console.log(JSON.stringify({ mode: 'dry-run', os: opts.os, ...target, artifact: opts.artifact, outputDir: outDir }, null, 2))
    return
  }
  if (!process.env.DAYTONA_API_KEY) {
    throw new Error('DAYTONA_API_KEY environment variable is required.')
  }

  const artifact = await loadArtifactBytes(opts.artifact)
  let Daytona
  try {
    ;({ Daytona } = await import('@daytona/sdk'))
  } catch {
    throw new Error('Missing @daytona/sdk. Install with `npm install --no-save @daytona/sdk@2` and retry.')
  }

  fs.mkdirSync(outDir, { recursive: true })
  const daytona = new Daytona({ apiKey: process.env.DAYTONA_API_KEY })
  console.log(`Creating Daytona ${target.platform} ${opts.os} sandbox (snapshot: ${target.snapshot || 'default'})...`)
  const session = await createSession(daytona, { ...target, os: opts.os })

  try {
    await session.startDesktop()
    const windows =
      opts.os === 'windows'
        ? await verifyWindows(session, { ...artifact, ...target, outDir })
        : await verifyLinux(session, { ...artifact, ...target, outDir })
    fs.writeFileSync(
      path.join(outDir, 'summary.json'),
      `${JSON.stringify({ status: 'ok', os: opts.os, ...target, artifact: artifact.filename, windows, capturedAt: new Date().toISOString() }, null, 2)}\n`,
    )
    console.log(`Verification complete. Outputs saved to: ${outDir}`)
  } finally {
    console.log(`Deleting Daytona sandbox ${session.id ?? ''}...`)
    await session.destroy()
  }
}

main().catch(err => {
  console.error(`daytona-verify failed: ${err instanceof Error ? err.message : String(err)}`)
  process.exit(1)
})
