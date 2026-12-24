import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join, relative, resolve } from 'node:path'
import { describe, expect, it } from 'vitest'

const ROOT = resolve(__dirname, '..')

function walkFiles(dir: string, exts: string[]): string[] {
  const results: string[] = []
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry)
    const stat = statSync(full)
    if (stat.isDirectory()) {
      results.push(...walkFiles(full, exts))
    } else if (exts.some(ext => full.endsWith(ext))) {
      results.push(full)
    }
  }
  return results
}

describe('repository guardrails', () => {
  it('routes all clipboard writes through writeSystemClipboard (no direct navigator.clipboard)', () => {
    const appFiles = walkFiles(join(ROOT, 'app'), ['.ts', '.vue'])
    const offenders: string[] = []

    for (const file of appFiles) {
      const rel = relative(ROOT, file)
      if (rel === 'app/composables/useToteBridge.ts') continue
      const content = readFileSync(file, 'utf8')
      if (/navigator\.clipboard\b/.test(content)) {
        offenders.push(rel)
      }
    }

    expect(offenders).toEqual([])
  })

  it('registers every frontend Tauri IPC command in src-tauri/src/lib.rs', () => {
    const bridge = readFileSync(join(ROOT, 'app/composables/useToteBridge.ts'), 'utf8')
    const libRs = readFileSync(join(ROOT, 'src-tauri/src/lib.rs'), 'utf8')

    const invokedCommands = new Set<string>()
    for (const match of bridge.matchAll(/tauriInvoke(?:<[^>]+>)?\(\s*'([a-z0-9_]+)'/g)) {
      if (match[1]) invokedCommands.add(match[1])
    }

    const registeredCommands = new Set<string>()
    for (const match of libRs.matchAll(/commands::([a-z0-9_]+)/g)) {
      if (match[1]) registeredCommands.add(match[1])
    }

    expect(invokedCommands.size).toBeGreaterThan(10)
    const missing = [...invokedCommands].filter(cmd => !registeredCommands.has(cmd))
    expect(missing).toEqual([])
  })

  it('keeps version numbers in sync across all manifests and Cargo.lock', () => {
    const pkg = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8')) as { version: string }
    const tauriConf = JSON.parse(readFileSync(join(ROOT, 'src-tauri/tauri.conf.json'), 'utf8')) as {
      version: string
    }
    const cargoToml = readFileSync(join(ROOT, 'src-tauri/Cargo.toml'), 'utf8')
    const cargoVersion = cargoToml.match(
      /\[workspace\.package\][\s\S]*?^version\s*=\s*"([^"]+)"/m,
    )?.[1]
    const cargoLock = readFileSync(join(ROOT, 'src-tauri/Cargo.lock'), 'utf8')
    const toteLockVersion = cargoLock.match(
      /\[\[package\]\]\nname = "tote"\nversion = "([^"]+)"/,
    )?.[1]
    const coreLockVersion = cargoLock.match(
      /\[\[package\]\]\nname = "tote-core"\nversion = "([^"]+)"/,
    )?.[1]

    expect(cargoVersion).toBe(pkg.version)
    expect(tauriConf.version).toBe(pkg.version)
    expect(toteLockVersion).toBe(pkg.version)
    expect(coreLockVersion).toBe(pkg.version)
  })

  it('does not conflict pnpm/action-setup version with package.json packageManager in GitHub workflows', () => {
    const pkg = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8')) as {
      packageManager?: string
    }
    if (!pkg.packageManager?.startsWith('pnpm@')) return

    const workflowFiles = walkFiles(join(ROOT, '.github/workflows'), ['.yml', '.yaml'])
    const conflicts: string[] = []

    for (const file of workflowFiles) {
      const content = readFileSync(file, 'utf8')
      if (/uses:\s*pnpm\/action-setup@[^\n]+\n\s+with:\s*\n\s+version:/m.test(content)) {
        conflicts.push(relative(ROOT, file))
      }
    }

    expect(conflicts).toEqual([])
  })

  it('stamps GPG fingerprint once in packaging/install.sh without disabling verify_key', () => {
    const installSh = readFileSync(join(ROOT, 'packaging/install.sh'), 'utf8')
    const placeholderMatches = installSh.match(/@TOTE_GPG_FINGERPRINT@/g) ?? []
    expect(placeholderMatches).toHaveLength(1)

    const stamped = installSh.replaceAll('@TOTE_GPG_FINGERPRINT@', 'DEADBEEF1234567890')
    expect(stamped).toContain('KEY_FINGERPRINT="DEADBEEF1234567890"')
    expect(stamped).not.toMatch(/""\s*\|\s*"?DEADBEEF1234567890"?\)/)
    expect(installSh).toContain('Architectures: amd64')
    expect(installSh).toContain('DPkg::Lock::Timeout=60')
    expect(installSh).toContain('</dev/null')
  })
})
