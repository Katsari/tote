import { describe, expect, it } from 'vitest'
import { checkForUpdates, compareVersions } from '../app/utils/updates'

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
})
