import type { Clip } from '~/types/tote'
import { isTauri } from '~/composables/useToteBridge'

// 16x16 pine-green rounded badge PNG used as the native GTK/OS drag icon for text/link clips.
const TEXT_DRAG_ICON_DATA_URL =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAABAAAAAQCAYAAAAf8/9hAAAAKUlEQVR4nGNg+M/A8J+BgYGBgYGRgYHhP50ZDFQApgYGBgYGBgZGBkYGAJw2A/8z3b3RAAAAAElFTkSuQmCC'

/**
 * Initiates a drag-out operation for a clipboard item so users can drag
 * text, links, code, or image files straight from Tote into external apps.
 */
export function handleClipDragStart(clip: Clip, event: DragEvent) {
  const dt = event.dataTransfer
  if (!dt) return

  dt.effectAllowed = 'copy'

  if (isTauri()) {
    event.preventDefault()
    void startNativeDrag(clip)
    return
  }

  // Browser dev preview fallback.
  if (clip.kind === 'image' && clip.imagePath) {
    dt.setData('text/plain', clip.ocrText || clip.content || clip.imagePath)
    return
  }
  dt.setData('text/plain', clip.content)
  if (clip.kind === 'link') {
    dt.setData('text/uri-list', clip.content)
  }
}

async function startNativeDrag(clip: Clip) {
  const { Channel, invoke } = await import('@tauri-apps/api/core')
  let finished = false
  const clearDrag = () => {
    if (finished) return
    finished = true
    void invoke('set_drag_active', { active: false }).catch(() => {})
  }

  // Safety timeout in case the OS cancels drag without firing the callback.
  const safetyTimer = setTimeout(clearDrag, 15_000)

  try {
    await invoke('set_drag_active', { active: true })

    const onEvent = new Channel<{ result: string, cursorPos: { x: number, y: number } }>()
    onEvent.onmessage = () => {
      clearTimeout(safetyTimer)
      clearDrag()
    }

    const path = clip.imagePath?.trim() ?? ''
    const isLocalImage = clip.kind === 'image'
      && path.length > 0
      && !path.startsWith('data:')
      && !path.startsWith('http://')
      && !path.startsWith('https://')

    if (isLocalImage) {
      await invoke('plugin:drag|start_drag', {
        item: [path],
        image: path,
        options: { mode: 'copy' },
        onEvent,
      })
    }
    else {
      const types = clip.kind === 'link'
        ? ['text/uri-list', 'text/plain;charset=utf-8', 'text/plain', 'UTF8_STRING']
        : ['text/plain;charset=utf-8', 'text/plain', 'UTF8_STRING']
      await invoke('plugin:drag|start_drag', {
        item: {
          data: clip.content,
          types,
        },
        image: TEXT_DRAG_ICON_DATA_URL,
        options: { mode: 'copy' },
        onEvent,
      })
    }
  }
  catch {
    clearTimeout(safetyTimer)
    clearDrag()
  }
}
