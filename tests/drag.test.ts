import { describe, expect, it, vi } from 'vitest'
import type { Clip } from '~/types/tote'

const invokeMock = vi.fn<(...args: unknown[]) => Promise<unknown>>()

class MockChannel<T> {
  onmessage?: (message: T) => void
}

vi.mock('@tauri-apps/api/core', () => ({
  invoke: invokeMock,
  Channel: MockChannel,
  convertFileSrc: (p: string) => p,
}))

function makeClip(overrides: Partial<Clip>): Clip {
  return {
    id: 'clip-1',
    kind: 'text',
    content: 'hello world',
    preview: 'hello world',
    language: null,
    imagePath: null,
    width: null,
    height: null,
    byteSize: 11,
    ocrText: null,
    sourceApp: 'Ghostty',
    contentHash: 'hash-1',
    pinned: false,
    collection: null,
    mcpShared: false,
    expiresAt: null,
    createdAt: 1000,
    updatedAt: 1000,
    ...overrides,
  }
}

function makeDragEvent(target: EventTarget | null = null) {
  const data = new Map<string, string>()
  const preventDefault = vi.fn()
  const event = {
    dataTransfer: {
      effectAllowed: 'none',
      setData: (type: string, value: string) => {
        data.set(type, value)
      },
    },
    currentTarget: target,
    preventDefault,
  } as unknown as DragEvent
  return { event, data, preventDefault }
}

describe('handleClipDragStart', () => {
  it('uses native HTML5 DataTransfer for text and link clips inside Tauri without calling plugin:drag', async () => {
    vi.stubGlobal('window', { __TAURI_INTERNALS__: {} })
    invokeMock.mockResolvedValue(undefined)

    const { handleClipDragStart } = await import('~/utils/drag')
    const target = new EventTarget()
    const { event, data, preventDefault } = makeDragEvent(target)

    handleClipDragStart(
      makeClip({ kind: 'link', content: 'https://github.com/Katsari/tote' }),
      event,
    )

    expect(preventDefault).not.toHaveBeenCalled()
    expect(data.get('text/plain')).toBe('https://github.com/Katsari/tote')
    expect(data.get('text/uri-list')).toBe('https://github.com/Katsari/tote')
    await vi.waitFor(() => {
      expect(invokeMock).toHaveBeenCalledWith('set_drag_active', { active: true })
    })
    expect(invokeMock).not.toHaveBeenCalledWith('plugin:drag|start_drag', expect.anything())

    target.dispatchEvent(new Event('dragend'))
    await vi.waitFor(() => {
      expect(invokeMock).toHaveBeenCalledWith('set_drag_active', { active: false })
    })
  })

  it('uses plugin:drag with a small PNG icon for local image clips (Linux and Windows paths) and prevents overlapping drags', async () => {
    vi.stubGlobal('window', { __TAURI_INTERNALS__: {} })

    let capturedChannel: MockChannel<{ result: string, cursorPos: { x: number, y: number } }> | null = null
    invokeMock.mockImplementation(async (cmd: unknown, payload: unknown) => {
      if (cmd === 'plugin:drag|start_drag') {
        capturedChannel = (payload as { onEvent: MockChannel<{ result: string, cursorPos: { x: number, y: number } }> }).onEvent
      }
      return undefined
    })

    const { handleClipDragStart } = await import('~/utils/drag')
    const winImgClip = makeClip({
      kind: 'image',
      content: 'Image 1600x900',
      imagePath: 'C:\\Users\\gaby\\AppData\\Roaming\\dev.tote.desktop\\images\\shot.png',
    })

    const first = makeDragEvent()
    handleClipDragStart(winImgClip, first.event)
    expect(first.preventDefault).toHaveBeenCalledTimes(1)

    // A second dragstart while the first native drag is still active is ignored.
    const second = makeDragEvent()
    handleClipDragStart(winImgClip, second.event)
    expect(second.preventDefault).toHaveBeenCalledTimes(1)

    await vi.waitFor(() => {
      expect(invokeMock).toHaveBeenCalledWith('plugin:drag|start_drag', expect.anything())
    })

    const startDragCalls = invokeMock.mock.calls.filter(([cmd]) => cmd === 'plugin:drag|start_drag')
    expect(startDragCalls).toHaveLength(1)
    const args = startDragCalls[0]![1] as { item: string[], image: string }
    expect(args.item).toEqual(['C:\\Users\\gaby\\AppData\\Roaming\\dev.tote.desktop\\images\\shot.png'])
    expect(args.image).toMatch(/^data:image\/png;base64,/)

    // Completing the drag clears the guard and resets drag state.
    capturedChannel?.onmessage?.({ result: 'Cancel', cursorPos: { x: 0, y: 0 } })
    await vi.waitFor(() => {
      expect(invokeMock).toHaveBeenCalledWith('set_drag_active', { active: false })
    })
  })
})
