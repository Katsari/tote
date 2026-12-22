import type { UpdateCheckResult } from '~/types/tote'

export const GITHUB_RELEASES_API = 'https://api.github.com/repos/Katsari/tote/releases/latest'
export const GITHUB_RELEASES_URL = 'https://github.com/Katsari/tote/releases/latest'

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

/**
 * Compares two semantic version strings (accepting an optional `v` prefix).
 * Returns `1` when `latest` is newer than `current`, `0` when equal, and `-1` otherwise.
 */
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

/**
 * Queries the GitHub Releases API once on explicit user action to check
 * whether a newer version of Tote is available.
 */
export async function checkForUpdates(
  currentVersion: string,
  fetchFn: typeof fetch = fetch,
): Promise<UpdateCheckResult> {
  const response = await fetchFn(GITHUB_RELEASES_API, {
    headers: { Accept: 'application/vnd.github+json' },
    signal: AbortSignal.timeout(10_000),
  })
  if (!response.ok) {
    throw new Error(`Could not reach GitHub Releases (HTTP ${response.status}). Try again later.`)
  }
  const data = (await response.json()) as {
    tag_name?: string
    html_url?: string
    published_at?: string
  }
  const latestVersion = (data.tag_name ?? '').trim().replace(/^v/i, '')
  if (!latestVersion) {
    throw new Error('Release feed returned an empty version tag. Check GitHub Releases directly.')
  }
  return {
    currentVersion: currentVersion.trim().replace(/^v/i, ''),
    latestVersion,
    updateAvailable: compareVersions(currentVersion, latestVersion) > 0,
    releaseUrl: data.html_url || GITHUB_RELEASES_URL,
    publishedAt: data.published_at ?? null,
  }
}
