import { ref } from 'vue'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { HealthStatus } from '~/types/tote'
import type { ToteBridge } from '~/composables/useToteBridge'
import { useToteSettings } from '~/composables/useToteSettings'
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

describe('scheduleAutoUpdateCheck lifecycle', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    const storage = createMemoryStorage()
    vi.stubGlobal('window', { localStorage: storage })
  })

  afterEach(() => {
    vi.useRealTimers()
    vi.unstubAllGlobals()
  })

  it('skips browser preview mode, shows a persistent toast on desktop, and respects dismissal and dispose()', async () => {
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({
      tag_name: 'v0.2.2',
      html_url: 'https://github.com/Katsari/tote/releases/tag/v0.2.2',
      published_at: '2026-12-29T00:00:00Z',
    }), { status: 200 }))
    vi.stubGlobal('fetch', fetchMock)

    const toastAdd = vi.fn()
    const health = ref<HealthStatus | null>({
      app: 'tote',
      version: '0.2.1',
      displayServer: 'browser',
      docked: false,
      globalShortcut: 'CmdOrCtrl+Shift+V',
      shortcutRegistered: false,
      shortcutError: null,
      shortcutOverriddenByEnv: false,
      watcherActive: false,
      clipCount: 0,
      updaterAvailable: false,
    })

    const settings = useToteSettings({
      bridge: {} as ToteBridge,
      toast: { add: toastAdd } as unknown as ReturnType<typeof useToast>,
      docked: ref(false),
      health,
    })

    // 1. Browser preview mode never checks GitHub Releases.
    settings.scheduleAutoUpdateCheck('0.2.1', 50)
    await vi.advanceTimersByTimeAsync(100)
    expect(fetchMock).not.toHaveBeenCalled()

    // 2. Desktop session runs after delay and shows a persistent toast with an Update action.
    health.value = { ...health.value!, displayServer: 'wayland' }
    settings.scheduleAutoUpdateCheck('0.2.1', 50)
    await vi.advanceTimersByTimeAsync(60)

    expect(fetchMock).toHaveBeenCalledTimes(1)
    expect(toastAdd).toHaveBeenCalledTimes(1)
    const toastArg = toastAdd.mock.calls[0]![0] as {
      title: string
      duration: number
      actions?: Array<{ label: string, onClick: () => void }>
    }
    expect(toastArg.title).toBe('Tote v0.2.2 is available')
    expect(toastArg.duration).toBe(0)

    // Clicking Update dismisses that version and opens Settings -> About.
    toastArg.actions?.find(a => a.label === 'Update')?.onClick()
    expect(getDismissedUpdateVersion()).toBe('0.2.2')
    expect(settings.settingsOpen.value).toBe(true)
    expect(settings.settingsSection.value).toBe('about')

    // 3. Within the 24h window, scheduling again is a no-op.
    settings.scheduleAutoUpdateCheck('0.2.1', 50)
    await vi.advanceTimersByTimeAsync(100)
    expect(fetchMock).toHaveBeenCalledTimes(1)

    // 4. Disposing before the timer fires cancels the pending check.
    window.localStorage.removeItem('tote:last-update-check-at')
    settings.scheduleAutoUpdateCheck('0.2.1', 50)
    settings.dispose()
    await vi.advanceTimersByTimeAsync(100)
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })
})
