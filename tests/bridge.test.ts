import { describe, expect, it, vi } from 'vitest'

const invokeMock = vi.fn<(...args: unknown[]) => Promise<unknown>>()

vi.mock('@tauri-apps/api/core', () => ({
  invoke: invokeMock,
  convertFileSrc: (p: string) => p,
}))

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
