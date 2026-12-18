import { createSharedComposable } from '@vueuse/core'
import type { Clip, HealthStatus, ToteTab } from '~/types/tote'
import { logClientEvent } from '~/utils/logger'
import { preloadImageResolver, useToteBridge } from '~/composables/useToteBridge'
import { useToteClips } from '~/composables/useToteClips'
import { useToteScratchpad } from '~/composables/useToteScratchpad'
import { useToteSettings } from '~/composables/useToteSettings'

export const useToteStore = createSharedComposable(() => {
  const bridge = useToteBridge()
  const toast = useToast()

  const activeTab = ref<ToteTab>('clips')
  const docked = ref(false)
  const health = ref<HealthStatus | null>(null)
  const previewOpen = ref(false)
  const paletteOpen = ref(false)
  const collectionPickerClip = ref<Clip | null>(null)
  const editingClip = ref(false)
  const revealTick = ref(0)
  const liveAnnouncement = ref('')

  let announceTimer: ReturnType<typeof setTimeout> | null = null
  let announceRafId: number | null = null

  function clearAnnounceTimers() {
    if (announceTimer) {
      clearTimeout(announceTimer)
      announceTimer = null
    }
    if (announceRafId !== null && typeof cancelAnimationFrame === 'function') {
      cancelAnimationFrame(announceRafId)
      announceRafId = null
    }
  }

  function announce(message: string) {
    clearAnnounceTimers()
    // Clear first so screen readers re-announce identical consecutive messages (e.g. "Copied").
    liveAnnouncement.value = ''
    const commit = () => {
      announceRafId = null
      liveAnnouncement.value = message
      announceTimer = setTimeout(() => {
        if (liveAnnouncement.value === message) liveAnnouncement.value = ''
        announceTimer = null
      }, 1500)
    }
    if (typeof requestAnimationFrame === 'function') {
      announceRafId = requestAnimationFrame(commit)
    }
    else {
      commit()
    }
  }

  const settingsStore = useToteSettings({
    bridge,
    toast,
    docked,
    health,
    onHistoryLimitChanged: () => void clipsStore.refreshClips(),
  })
  const clipsStore = useToteClips({
    bridge,
    toast,
    previewOpen,
    announce,
    onBundleRemove: clipId => scratchpadStore.removeBundleClip(clipId),
    onMcpChanged: () => void settingsStore.refreshMcpData(),
  })
  const scratchpadStore = useToteScratchpad({
    bridge,
    toast,
    clips: clipsStore.clips,
    activeTab,
  })

  let initialized = false
  let initSeq = 0
  let unlisteners: Array<() => void> = []

  async function init() {
    if (initialized) return
    initialized = true
    const seq = ++initSeq
    await preloadImageResolver()
    if (seq !== initSeq) return

    const [h, settings, savedBundle, ocr] = await Promise.all([
      bridge.getHealth().catch(() => null),
      bridge.getAppSettings().catch(() => null),
      bridge.getActiveBundle().catch(() => null),
      bridge.getOcrStatus().catch(() => null),
      clipsStore.refreshClips(),
      clipsStore.refreshCollections(),
      scratchpadStore.loadScratchpads(),
      settingsStore.refreshMcpData(),
    ])
    if (seq !== initSeq) return
    if (h) {
      health.value = h
      docked.value = h.docked
    }
    if (settings) {
      settingsStore.appSettings.value = settings
    }
    scratchpadStore.activeBundle.value = savedBundle
    if (ocr) {
      clipsStore.ocrStatus.value = ocr
    }

    const listeners = await Promise.all([
      bridge.onClipAdded((clip) => {
        logClientEvent('clip.captured', {
          clip: {
            id: clip.id,
            kind: clip.kind,
            byteSize: clip.byteSize,
            hasExpiry: clip.expiresAt != null,
          },
          sourceApp: clip.sourceApp ?? undefined,
        }, 'debug')
        void clipsStore.refreshClips()
        void settingsStore.refreshMcpData()
      }),
      bridge.onWindowShown(() => {
        revealTick.value += 1
        void clipsStore.refreshClips()
      }),
      bridge.onWindowModeChanged((isDocked) => {
        docked.value = isDocked
      }),
    ])
    if (seq !== initSeq) {
      for (const off of listeners) off()
      return
    }
    unlisteners = listeners
  }

  function dispose() {
    initSeq += 1
    clearAnnounceTimers()
    clipsStore.dispose()
    for (const off of unlisteners) off()
    unlisteners = []
    initialized = false
  }

  const { dispose: _disposeClips, ...clipsApi } = clipsStore
  const { removeBundleClip: _removeBundleClip, ...scratchpadApi } = scratchpadStore

  return {
    activeTab,
    docked,
    health,
    previewOpen,
    paletteOpen,
    collectionPickerClip,
    openCollectionPicker: (clip: Clip) => {
      collectionPickerClip.value = clip
    },
    editingClip,
    revealTick,
    liveAnnouncement,
    announce,
    ...clipsApi,
    ...scratchpadApi,
    ...settingsStore,
    init,
    dispose,
  }
})
