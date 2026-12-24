import type { Clip } from '~/types/tote'
import { isTauri } from '~/composables/useToteBridge'

// 16x16 PNG drag icon kept small so X11/GTK never allocates a full-screen drag pixbuf window.
const DRAG_ICON_DATA_URL =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAABAAAAAQCAYAAAAf8/9hAAAAKUlEQVR4nGNg+M/A8J+BgYGBgYGRgYHhP50ZDFQApgYGBgYGBgZGBkYGAJw2A/8z3b3RAAAAAElFTkSuQmCC'

let nativeDragInFlight = false

function extractLocalDragPaths(clip: Clip): string[] | null {
  if (clip.kind === 'image') {
    const path = clip.imagePath?.trim() ?? ''
    if (path && !path.startsWith('data:') && !path.startsWith('http://') && !path.startsWith('https://')) {
      return [path]
    }
    return null
  }
  if (clip.kind === 'file') {
    const paths = clip.content
      .split('\n')
      .map(line => line.trim())
      .filter(line => line.length > 0 && !line.startsWith('http://') && !line.startsWith('https://'))
    return paths.length > 0 ? paths : null
  }
  return null
}

/** Starts a native file drag for image/file clips, or HTML5 drag for text/link clips. */
export function handleClipDragStart(clip: Clip, event: DragEvent) {
  const dt = event.dataTransfer
  if (!dt) return

  dt.effectAllowed = 'copy'

  if (isTauri()) {
    const localPaths = extractLocalDragPaths(clip)
    if (localPaths) {
      event.preventDefault()
      if (!nativeDragInFlight) {
        void startNativeFileDrag(localPaths)
      }
      return
    }
    // `drag` v2 does not support DragItem::Data on Linux GTK or Windows (it starts a
    // dummy empty native drag and can destabilize GTK when triggered during clicks).
    // Let WebKitGTK / WebView2 handle text and link drag-out natively via DataTransfer.
    trackWebviewDrag(event.currentTarget)
  }

  if (clip.kind === 'image' && clip.imagePath) {
    dt.setData('text/plain', clip.ocrText || clip.content || clip.imagePath)
    return
  }
  dt.setData('text/plain', clip.content)
  if (clip.kind === 'link') {
    dt.setData('text/uri-list', clip.content)
  }
}

function trackWebviewDrag(target: EventTarget | null) {
  let finished = false
  const finish = () => {
    if (finished) return
    finished = true
    clearTimeout(safetyTimer)
    if (target instanceof EventTarget) {
      target.removeEventListener('dragend', finish)
    }
    void import('@tauri-apps/api/core')
      .then(({ invoke }) => invoke('set_drag_active', { active: false }))
      .catch(() => {})
  }

  const safetyTimer = setTimeout(finish, 15_000)
  if (target instanceof EventTarget) {
    target.addEventListener('dragend', finish, { once: true })
  }
  void import('@tauri-apps/api/core')
    .then(({ invoke }) => invoke('set_drag_active', { active: true }))
    .catch(() => {})
}

async function startNativeFileDrag(paths: string[]) {
  if (nativeDragInFlight) return
  nativeDragInFlight = true

  const { Channel, invoke } = await import('@tauri-apps/api/core')
  let finished = false
  const clearDrag = () => {
    if (finished) return
    finished = true
    nativeDragInFlight = false
    void invoke('set_drag_active', { active: false }).catch(() => {})
  }

  // Reset drag state if the OS cancels without firing the callback.
  const safetyTimer = setTimeout(clearDrag, 15_000)

  try {
    await invoke('set_drag_active', { active: true })

    const onEvent = new Channel<{ result: string, cursorPos: { x: number, y: number } }>()
    onEvent.onmessage = () => {
      clearTimeout(safetyTimer)
      clearDrag()
    }

    await invoke('plugin:drag|start_drag', {
      item: paths,
      image: DRAG_ICON_DATA_URL,
      options: { mode: 'copy' },
      onEvent,
    })
  }
  catch {
    clearTimeout(safetyTimer)
    clearDrag()
  }
}
