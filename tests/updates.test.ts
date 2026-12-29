import { describe, expect, it } from 'vitest'
import { formatUserError } from '../app/utils/format'
import {
  checkForUpdates,
  compareVersions,
  dismissUpdateVersion,
  getAutoUpdateCheckEnabled,
  getDismissedUpdateVersion,
  markUpdateChecked,
  setAutoUpdateCheckEnabled,
  shouldNotifyUpdate,
  shouldRunAutoUpdateCheck,
  UPDATE_CHECK_INTERVAL_MS,
} from '../app/utils/updates'

function createMemoryStorage() {
  const data = new Map<string, string>()
  return {
    getItem: (key: string) => data.get(key) ?? null,
    setItem: (key: string, value: string) => {
      data.set(key, value)
    },
    removeItem: (key: string) => {
      data.delete(key)
    },
  }
}

describe('updates', () => {
  it('compares semantic versions with or without a leading v', () => {
    expect(compareVersions('0.5.3', 'v0.6.0')).toBe(1)
    expect(compareVersions('0.5.3', '0.5.4')).toBe(1)
    expect(compareVersions('v0.5.3', '0.5.3')).toBe(0)
    expect(compareVersions('0.6.0', '0.5.3')).toBe(-1)
  })

  it('reports an available update from a mocked GitHub Releases response', async () => {
    const fakeFetch = (async () => new Response(JSON.stringify({
      tag_name: 'v0.6.0',
      html_url: 'https://github.com/Katsari/tote/releases/tag/v0.6.0',
      published_at: '2026-12-22T00:00:00Z',
    }), { status: 200 })) as unknown as typeof fetch

    const res = await checkForUpdates('0.5.3', fakeFetch)
    expect(res.updateAvailable).toBe(true)
    expect(res.latestVersion).toBe('0.6.0')
    expect(res.releaseUrl).toBe('https://github.com/Katsari/tote/releases/tag/v0.6.0')
  })

  it('reports up to date when latest matches current', async () => {
    const fakeFetch = (async () => new Response(JSON.stringify({
      tag_name: 'v0.5.3',
    }), { status: 200 })) as unknown as typeof fetch

    const res = await checkForUpdates('0.5.3', fakeFetch)
    expect(res.updateAvailable).toBe(false)
  })

  it('formats Rust updater and unsupported errors cleanly for Settings UI', () => {
    expect(
      formatUserError('updater error: signature verification failed', 'Download the .msi instead.'),
    ).toBe('Signature verification failed. Download the .msi instead.')
    expect(
      formatUserError('unsupported: In-app updates are not configured in this build.', ''),
    ).toBe('In-app updates are not configured in this build.')
  })

  it('throttles automatic update checks to once every 24 hours and respects the opt-out toggle', () => {
    const storage = createMemoryStorage()
    const t0 = 1_700_000_000_000

    expect(getAutoUpdateCheckEnabled(storage)).toBe(true)
    expect(shouldRunAutoUpdateCheck(t0, storage)).toBe(true)

    markUpdateChecked(t0, storage)
    expect(shouldRunAutoUpdateCheck(t0 + UPDATE_CHECK_INTERVAL_MS - 1_000, storage)).toBe(false)
    expect(shouldRunAutoUpdateCheck(t0 + UPDATE_CHECK_INTERVAL_MS, storage)).toBe(true)

    setAutoUpdateCheckEnabled(false, storage)
    expect(getAutoUpdateCheckEnabled(storage)).toBe(false)
    expect(shouldRunAutoUpdateCheck(t0 + UPDATE_CHECK_INTERVAL_MS * 2, storage)).toBe(false)
  })

  it('remembers dismissed update versions without hiding newer releases', () => {
    const storage = createMemoryStorage()
    const v021 = {
      currentVersion: '0.2.0',
      latestVersion: '0.2.1',
      updateAvailable: true,
      releaseUrl: 'https://github.com/Katsari/tote/releases/tag/v0.2.1',
      publishedAt: null,
    }
    const v022 = {
      ...v021,
      latestVersion: '0.2.2',
      releaseUrl: 'https://github.com/Katsari/tote/releases/tag/v0.2.2',
    }

    expect(shouldNotifyUpdate(v021, storage)).toBe(true)
    dismissUpdateVersion('v0.2.1', storage)
    expect(getDismissedUpdateVersion(storage)).toBe('0.2.1')
    expect(shouldNotifyUpdate(v021, storage)).toBe(false)
    expect(shouldNotifyUpdate(v022, storage)).toBe(true)
  })
})
