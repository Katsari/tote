import type { UpdateCheckResult } from '~/types/tote'

export const GITHUB_RELEASES_API = 'https://api.github.com/repos/Katsari/tote/releases/latest'
export const GITHUB_RELEASES_URL = 'https://github.com/Katsari/tote/releases/latest'
export const UPDATE_CHECK_INTERVAL_MS = 24 * 60 * 60 * 1000
export const UPDATE_CHECK_DELAY_MS = 15_000

const AUTO_UPDATE_CHECK_KEY = 'tote:auto-update-check'
const LAST_UPDATE_CHECK_AT_KEY = 'tote:last-update-check-at'
const DISMISSED_UPDATE_VERSION_KEY = 'tote:dismissed-update-version'

type StorageLike = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>

function resolveStorage(storage?: StorageLike | null): StorageLike | null {
  if (storage !== undefined) return storage
  if (typeof window === 'undefined') return null
  try {
    return window.localStorage ?? null
  }
  catch {
    return null
  }
}

function normalizeVersion(raw: string): string {
  return raw.trim().replace(/^v/i, '')
}

export function getAutoUpdateCheckEnabled(storage?: StorageLike | null): boolean {
  const store = resolveStorage(storage)
  if (!store) return true
  try {
    return store.getItem(AUTO_UPDATE_CHECK_KEY) !== 'false'
  }
  catch {
    return true
  }
}

export function setAutoUpdateCheckEnabled(enabled: boolean, storage?: StorageLike | null): void {
  const store = resolveStorage(storage)
  if (!store) return
  try {
    store.setItem(AUTO_UPDATE_CHECK_KEY, enabled ? 'true' : 'false')
  }
  catch {}
}

export function getLastUpdateCheckAt(storage?: StorageLike | null): number | null {
  const store = resolveStorage(storage)
  if (!store) return null
  try {
    const raw = store.getItem(LAST_UPDATE_CHECK_AT_KEY)
    if (!raw) return null
    const parsed = Number(raw)
    return Number.isFinite(parsed) && parsed > 0 ? parsed : null
  }
  catch {
    return null
  }
}

export function markUpdateChecked(nowMs = Date.now(), storage?: StorageLike | null): void {
  const store = resolveStorage(storage)
  if (!store) return
  try {
    store.setItem(LAST_UPDATE_CHECK_AT_KEY, String(Math.floor(nowMs)))
  }
  catch {}
}

export function shouldRunAutoUpdateCheck(nowMs = Date.now(), storage?: StorageLike | null): boolean {
  if (!getAutoUpdateCheckEnabled(storage)) return false
  const lastAt = getLastUpdateCheckAt(storage)
  if (lastAt === null) return true
  return nowMs - lastAt >= UPDATE_CHECK_INTERVAL_MS
}

export function getDismissedUpdateVersion(storage?: StorageLike | null): string | null {
  const store = resolveStorage(storage)
  if (!store) return null
  try {
    const raw = store.getItem(DISMISSED_UPDATE_VERSION_KEY)
    return raw ? normalizeVersion(raw) : null
  }
  catch {
    return null
  }
}

export function dismissUpdateVersion(version: string, storage?: StorageLike | null): void {
  const store = resolveStorage(storage)
  const normalized = normalizeVersion(version)
  if (!store || !normalized) return
  try {
    store.setItem(DISMISSED_UPDATE_VERSION_KEY, normalized)
  }
  catch {}
}

export function shouldNotifyUpdate(result: UpdateCheckResult, storage?: StorageLike | null): boolean {
  if (!result.updateAvailable) return false
  const dismissed = getDismissedUpdateVersion(storage)
  return dismissed !== normalizeVersion(result.latestVersion)
}

function parseSemver(raw: string): [number, number, number] | null {
  const clean = raw.trim().replace(/^v/i, '').split('-')[0] ?? ''
  const parts = clean.split('.')
  if (parts.length < 2 || parts.length > 3) return null
  const major = Number(parts[0])
  const minor = Number(parts[1])
  const patch = parts[2] !== undefined ? Number(parts[2]) : 0
  if (!Number.isInteger(major) || !Number.isInteger(minor) || !Number.isInteger(patch)) {
    return null
  }
  if (major < 0 || minor < 0 || patch < 0) return null
  return [major, minor, patch]
}

export function compareVersions(current: string, latest: string): number {
  const a = parseSemver(current)
  const b = parseSemver(latest)
  if (!a || !b) return 0
  for (let i = 0; i < 3; i++) {
    if (b[i]! > a[i]!) return 1
    if (b[i]! < a[i]!) return -1
  }
  return 0
}

export async function checkForUpdates(
  currentVersion: string,
  fetchFn: typeof fetch = fetch,
): Promise<UpdateCheckResult> {
  const response = await fetchFn(GITHUB_RELEASES_API, {
    headers: { Accept: 'application/vnd.github+json' },
    signal: AbortSignal.timeout(10_000),
  })
  if (!response.ok) {
    throw new Error(`Could not reach GitHub Releases (HTTP ${response.status}).`)
  }
  const data = (await response.json()) as {
    tag_name?: string
    html_url?: string
    published_at?: string
  }
  const latestVersion = (data.tag_name ?? '').trim().replace(/^v/i, '')
  if (!latestVersion) {
    throw new Error('Release feed returned an empty version tag.')
  }
  return {
    currentVersion: currentVersion.trim().replace(/^v/i, ''),
    latestVersion,
    updateAvailable: compareVersions(currentVersion, latestVersion) > 0,
    releaseUrl: data.html_url || GITHUB_RELEASES_URL,
    publishedAt: data.published_at ?? null,
  }
}
