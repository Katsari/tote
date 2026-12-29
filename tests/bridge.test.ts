import { afterEach, describe, expect, it, vi } from 'vitest'

const invokeMock = vi.fn<(...args: unknown[]) => Promise<unknown>>()
const listenMock = vi.fn<(...args: unknown[]) => Promise<() => void>>()

vi.mock('@tauri-apps/api/core', () => ({
  invoke: invokeMock,
  convertFileSrc: (p: string) => p,
}))

vi.mock('@tauri-apps/api/event', () => ({
  listen: listenMock,
}))

afterEach(() => {
  invokeMock.mockReset()
  listenMock.mockReset()
})

describe('writeSystemClipboard', () => {
  it('uses native Tauri copy_text IPC instead of navigator.clipboard inside Tauri', async () => {
    const browserWriteText = vi.fn().mockRejectedValue(
      new DOMException('The request is not allowed by the user agent', 'NotAllowedError'),
    )
    vi.stubGlobal('window', { __TAURI_INTERNALS__: {} })
    vi.stubGlobal('navigator', { clipboard: { writeText: browserWriteText } })
    invokeMock.mockResolvedValueOnce(undefined)

    const { writeSystemClipboard } = await import('~/composables/useToteBridge')
    await writeSystemClipboard('transformed output after async work')

    expect(invokeMock).toHaveBeenCalledWith('copy_text', {
      text: 'transformed output after async work',
    })
    expect(browserWriteText).not.toHaveBeenCalled()
  })

  it('falls back to navigator.clipboard.writeText in browser preview mode', async () => {
    const browserWriteText = vi.fn().mockResolvedValue(undefined)
    vi.stubGlobal('window', {})
    vi.stubGlobal('navigator', { clipboard: { writeText: browserWriteText } })

    const { writeSystemClipboard } = await import('~/composables/useToteBridge')
    await writeSystemClipboard('browser clipboard text')

    expect(invokeMock).not.toHaveBeenCalled()
    expect(browserWriteText).toHaveBeenCalledWith('browser clipboard text')
  })
})

describe('in-app updater bridge', () => {
  it('invokes install_app_update and listens to tote://update-progress inside Tauri', async () => {
    vi.stubGlobal('window', { __TAURI_INTERNALS__: {} })
    invokeMock.mockResolvedValueOnce({ status: 'installed', version: '0.3.0' })
    const unlisten = vi.fn()
    listenMock.mockResolvedValueOnce(unlisten)

    const { useToteBridge } = await import('~/composables/useToteBridge')
    const bridge = useToteBridge()

    const stop = await bridge.onUpdateProgress(() => {})
    const res = await bridge.installAppUpdate()

    expect(listenMock).toHaveBeenCalledWith('tote://update-progress', expect.any(Function))
    expect(invokeMock).toHaveBeenCalledWith('install_app_update', undefined)
    expect(res).toEqual({ status: 'installed', version: '0.3.0' })
    stop()
    expect(unlisten).toHaveBeenCalled()
  })

  it('rejects installAppUpdate cleanly in browser preview mode', async () => {
    vi.stubGlobal('window', {})

    const { useToteBridge } = await import('~/composables/useToteBridge')
    const bridge = useToteBridge()

    await expect(bridge.installAppUpdate()).rejects.toThrow('Windows desktop app')
    const stop = await bridge.onUpdateProgress(() => {})
    expect(typeof stop).toBe('function')
    expect(listenMock).not.toHaveBeenCalled()
  })
})
