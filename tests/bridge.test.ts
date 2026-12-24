import { afterEach, describe, expect, it, vi } from 'vitest'

const invokeMock = vi.fn<(...args: unknown[]) => Promise<unknown>>()

vi.mock('@tauri-apps/api/core', () => ({
  invoke: invokeMock,
  convertFileSrc: (p: string) => p,
}))

describe('writeSystemClipboard', () => {
  const originalWindow = globalThis.window
  const originalNavigator = globalThis.navigator

  afterEach(() => {
    invokeMock.mockReset()
    vi.restoreAllMocks()
    Object.defineProperty(globalThis, 'window', {
      value: originalWindow,
      configurable: true,
      writable: true,
    })
    Object.defineProperty(globalThis, 'navigator', {
      value: originalNavigator,
      configurable: true,
      writable: true,
    })
  })

  it('uses native Tauri copy_text IPC instead of navigator.clipboard inside Tauri', async () => {
    const browserWriteText = vi.fn().mockRejectedValue(
      new DOMException('The request is not allowed by the user agent', 'NotAllowedError'),
    )
    Object.defineProperty(globalThis, 'window', {
      value: { __TAURI_INTERNALS__: {} },
      configurable: true,
      writable: true,
    })
    Object.defineProperty(globalThis, 'navigator', {
      value: { clipboard: { writeText: browserWriteText } },
      configurable: true,
      writable: true,
    })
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
    Object.defineProperty(globalThis, 'window', {
      value: {},
      configurable: true,
      writable: true,
    })
    Object.defineProperty(globalThis, 'navigator', {
      value: { clipboard: { writeText: browserWriteText } },
      configurable: true,
      writable: true,
    })

    const { writeSystemClipboard } = await import('~/composables/useToteBridge')
    await writeSystemClipboard('browser clipboard text')

    expect(invokeMock).not.toHaveBeenCalled()
    expect(browserWriteText).toHaveBeenCalledWith('browser clipboard text')
  })
})
