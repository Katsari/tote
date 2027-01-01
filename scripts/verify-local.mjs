#!/usr/bin/env node
import { spawnSync } from 'node:child_process'
import { mkdirSync } from 'node:fs'
import { resolve } from 'node:path'

const ROOT = resolve(import.meta.dirname, '..')
const IS_WIN = process.platform === 'win32'

function parseArgs(argv) {
  let frontendOnly = false
  let rustOnly = false
  let fast = false

  for (const arg of argv) {
    if (arg === '--frontend') {
      frontendOnly = true
    } else if (arg === '--rust') {
      rustOnly = true
    } else if (arg === '--fast') {
      fast = true
    } else if (arg === '--help' || arg === '-h') {
      console.log(`Usage: node scripts/verify-local.mjs [--frontend] [--rust] [--fast]

Runs Tote's local CI checks with per-step timing:
  --frontend  Run frontend lint, syntax checks, typecheck, tests, and build
  --rust      Run cargo fmt, clippy, and workspace unit tests
  --fast      Skip the static frontend build (nuxt generate)`)
      process.exit(0)
    } else {
      console.error(`Unknown option: ${arg}`)
      process.exit(2)
    }
  }

  if (frontendOnly && rustOnly) {
    console.error('Use either --frontend or --rust, not both.')
    process.exit(2)
  }

  return {
    runFrontend: !rustOnly,
    runRust: !frontendOnly,
    fast,
  }
}

function localBin(name) {
  return resolve(ROOT, 'node_modules', '.bin', IS_WIN ? `${name}.cmd` : name)
}

function formatDuration(ms) {
  if (ms < 1000) return `${ms}ms`
  return `${(ms / 1000).toFixed(2)}s`
}

function runStep(step) {
  console.log(`\n==> ${step.label}`)
  const start = Date.now()
  if (step.before) step.before()

  const result = spawnSync(step.cmd, step.args, {
    cwd: ROOT,
    stdio: 'inherit',
    env: { ...process.env, ...step.env },
    shell: IS_WIN && step.cmd.endsWith('.cmd'),
  })

  const elapsedMs = Date.now() - start
  if (result.error) {
    console.error(`Failed to start "${step.label}": ${result.error.message}`)
    return { label: step.label, ok: false, elapsedMs }
  }
  if (result.status !== 0) {
    return { label: step.label, ok: false, elapsedMs, status: result.status }
  }
  return { label: step.label, ok: true, elapsedMs }
}

const { runFrontend, runRust, fast } = parseArgs(process.argv.slice(2))
const steps = []

if (runFrontend) {
  steps.push({
    label: 'Frontend lint (oxlint)',
    cmd: localBin('oxlint'),
    args: ['--deny-warnings', 'app', 'tests'],
  })

  if (!IS_WIN) {
    steps.push(
      {
        label: 'Shell syntax (packaging/install.sh)',
        cmd: 'sh',
        args: ['-n', 'packaging/install.sh'],
      },
      {
        label: 'Shell syntax (scripts/visual-verify-linux.sh)',
        cmd: 'bash',
        args: ['-n', 'scripts/visual-verify-linux.sh'],
      },
    )
  }

  steps.push(
    {
      label: 'Daytona script dry-run',
      cmd: process.execPath,
      args: [
        'scripts/daytona-verify.mjs',
        '--dry-run',
        '--os',
        IS_WIN ? 'windows' : 'linux',
        '--artifact',
        IS_WIN ? 'C:\\temp\\fake.msi' : '/tmp/fake.deb',
      ],
    },
    {
      label: 'Typecheck (nuxt typecheck)',
      cmd: localBin('nuxt'),
      args: ['typecheck'],
      env: { NUXT_TELEMETRY_DISABLED: '1' },
    },
    {
      label: 'Frontend unit tests (vitest)',
      cmd: localBin('vitest'),
      args: ['run'],
    },
  )

  if (!fast) {
    steps.push({
      label: 'Frontend static build (nuxt generate)',
      cmd: localBin('nuxt'),
      args: ['generate'],
      env: { NUXT_TELEMETRY_DISABLED: '1' },
    })
  }
}

if (runRust) {
  const ensureFrontendDist = () => {
    mkdirSync(resolve(ROOT, '.output', 'public'), { recursive: true })
  }

  steps.push(
    {
      label: 'Rust formatting (cargo fmt --check)',
      cmd: 'cargo',
      args: ['fmt', '--manifest-path', 'src-tauri/Cargo.toml', '--all', '--', '--check'],
    },
    {
      label: 'Rust lint (cargo clippy)',
      cmd: 'cargo',
      args: [
        'clippy',
        '--manifest-path',
        'src-tauri/Cargo.toml',
        '--workspace',
        '--all-targets',
        '--',
        '-D',
        'warnings',
      ],
      before: ensureFrontendDist,
    },
    {
      label: 'Rust unit tests (cargo test)',
      cmd: 'cargo',
      args: ['test', '--manifest-path', 'src-tauri/Cargo.toml', '--workspace', '--lib', '--bins'],
      before: ensureFrontendDist,
    },
  )
}

const results = []
let failed = false

for (const step of steps) {
  const outcome = runStep(step)
  results.push(outcome)
  if (!outcome.ok) {
    failed = true
    break
  }
}

const totalMs = results.reduce((sum, item) => sum + item.elapsedMs, 0)
console.log('\nVerification summary:')
for (const item of results) {
  const status = item.ok ? 'PASS' : 'FAIL'
  console.log(`  [${status}] ${item.label.padEnd(42)} ${formatDuration(item.elapsedMs)}`)
}
console.log(`  Total: ${formatDuration(totalMs)}`)

if (failed) {
  process.exit(1)
}
