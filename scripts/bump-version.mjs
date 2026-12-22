#!/usr/bin/env node
import { readFileSync, writeFileSync } from 'node:fs'
import { resolve } from 'node:path'

const ROOT = resolve(import.meta.dirname, '..')
const SEMVER_RE = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/

const FILES = {
  packageJson: resolve(ROOT, 'package.json'),
  tauriConf: resolve(ROOT, 'src-tauri/tauri.conf.json'),
  cargoToml: resolve(ROOT, 'src-tauri/Cargo.toml'),
  cargoLock: resolve(ROOT, 'src-tauri/Cargo.lock'),
  pkgbuild: resolve(ROOT, 'packaging/aur/PKGBUILD'),
}

function normalizeVersion(raw) {
  return raw.trim().replace(/^v/, '')
}

function readWorkspaceCargoVersion(content) {
  const match = content.match(
    /(\[workspace\.package\][\s\S]*?^version\s*=\s*")([^"]+)(")/m,
  )
  return match?.[2] ?? null
}

function writeWorkspaceCargoVersion(content, nextVersion) {
  const re = /(\[workspace\.package\][\s\S]*?^version\s*=\s*")([^"]+)(")/m
  if (!re.test(content)) {
    throw new Error('Could not find [workspace.package] version in src-tauri/Cargo.toml')
  }
  return content.replace(re, `$1${nextVersion}$3`)
}

function readCargoLockPackageVersion(content, pkgName) {
  const re = new RegExp(
    `\\[\\[package\\]\\]\\nname = "${pkgName}"\\nversion = "([^"]+)"`,
  )
  return content.match(re)?.[1] ?? null
}

function writeCargoLockPackageVersion(content, pkgName, nextVersion) {
  const re = new RegExp(
    `(\\[\\[package\\]\\]\\nname = "${pkgName}"\\nversion = ")([^"]+)(")`,
  )
  if (!re.test(content)) {
    throw new Error(`Could not find package "${pkgName}" in src-tauri/Cargo.lock`)
  }
  return content.replace(re, `$1${nextVersion}$3`)
}

function readPkgbuildVersion(content) {
  return content.match(/^pkgver=([^\s]+)/m)?.[1] ?? null
}

function writePkgbuildVersion(content, nextVersion) {
  const current = readPkgbuildVersion(content)
  if (!current) {
    throw new Error('Could not find pkgver= in packaging/aur/PKGBUILD')
  }
  let updated = content.replace(/^pkgver=[^\s]+/m, `pkgver=${nextVersion}`)
  if (current !== nextVersion) {
    updated = updated.replace(/^pkgrel=\d+/m, 'pkgrel=1')
  }
  return updated
}

function readAllVersions() {
  const pkg = JSON.parse(readFileSync(FILES.packageJson, 'utf8'))
  const tauri = JSON.parse(readFileSync(FILES.tauriConf, 'utf8'))
  const cargoToml = readFileSync(FILES.cargoToml, 'utf8')
  const cargoLock = readFileSync(FILES.cargoLock, 'utf8')
  const pkgbuild = readFileSync(FILES.pkgbuild, 'utf8')

  return [
    ['package.json', pkg.version],
    ['src-tauri/tauri.conf.json', tauri.version],
    ['src-tauri/Cargo.toml [workspace.package]', readWorkspaceCargoVersion(cargoToml)],
    ['src-tauri/Cargo.lock (tote)', readCargoLockPackageVersion(cargoLock, 'tote')],
    ['src-tauri/Cargo.lock (tote-core)', readCargoLockPackageVersion(cargoLock, 'tote-core')],
    ['packaging/aur/PKGBUILD', readPkgbuildVersion(pkgbuild)],
  ]
}

function checkVersions(expectedRaw) {
  const entries = readAllVersions()
  const expected = expectedRaw ? normalizeVersion(expectedRaw) : entries[0][1]
  const mismatches = entries.filter(([, ver]) => ver !== expected)

  if (mismatches.length > 0) {
    console.error(`Version mismatch (expected ${expected}):`)
    for (const [label, ver] of entries) {
      const marker = ver === expected ? 'ok' : 'MISMATCH'
      console.error(`  [${marker}] ${label}: ${ver ?? '<missing>'}`)
    }
    process.exit(1)
  }

  console.log(`All version files are in sync at ${expected}:`)
  for (const [label] of entries) {
    console.log(`  - ${label}`)
  }
}

function bumpVersions(nextRaw) {
  const next = normalizeVersion(nextRaw)
  if (!SEMVER_RE.test(next)) {
    console.error(`Invalid semver version: "${nextRaw}". Example: 0.6.0`)
    process.exit(1)
  }

  const pkg = JSON.parse(readFileSync(FILES.packageJson, 'utf8'))
  pkg.version = next
  writeFileSync(FILES.packageJson, `${JSON.stringify(pkg, null, 2)}\n`)

  const tauri = JSON.parse(readFileSync(FILES.tauriConf, 'utf8'))
  tauri.version = next
  writeFileSync(FILES.tauriConf, `${JSON.stringify(tauri, null, 2)}\n`)

  const cargoToml = readFileSync(FILES.cargoToml, 'utf8')
  writeFileSync(FILES.cargoToml, writeWorkspaceCargoVersion(cargoToml, next))

  let cargoLock = readFileSync(FILES.cargoLock, 'utf8')
  cargoLock = writeCargoLockPackageVersion(cargoLock, 'tote', next)
  cargoLock = writeCargoLockPackageVersion(cargoLock, 'tote-core', next)
  writeFileSync(FILES.cargoLock, cargoLock)

  const pkgbuild = readFileSync(FILES.pkgbuild, 'utf8')
  writeFileSync(FILES.pkgbuild, writePkgbuildVersion(pkgbuild, next))

  console.log(`Updated Tote version to ${next}:`)
  for (const [label] of readAllVersions()) {
    console.log(`  - ${label}`)
  }
  console.log('Settings and mock bridge read runtimeConfig.public.appVersion from package.json,')
  console.log('and Tauri/MCP read CARGO_PKG_VERSION from src-tauri/Cargo.toml automatically.')
}

const args = process.argv.slice(2)
if (args[0] === '--check') {
  checkVersions(args[1])
}
else if (args[0] && !args[0].startsWith('-')) {
  bumpVersions(args[0])
}
else {
  console.error('Usage:')
  console.error('  pnpm version:bump <semver>      Update all Tote version files')
  console.error('  pnpm version:check [semver]     Verify all version files match')
  process.exit(1)
}
