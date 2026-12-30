import { createSharedComposable } from '@vueuse/core'
import type { AiActionId, Clip, HealthStatus, PasteOptions, ToteTab, TransformTarget } from '~/types/tote'
import { logClientEvent } from '~/utils/logger'
import { preloadImageResolver, useToteBridge, writeSystemClipboard } from '~/composables/useToteBridge'
import { useToteClips } from '~/composables/useToteClips'
import { useToteScratchpad } from '~/composables/useToteScratchpad'
import { useToteSettings } from '~/composables/useToteSettings'

export const useToteStore = createSharedComposable(() => {
  const bridge = useToteBridge()
  const rawToast = useToast()
  const toast: ReturnType<typeof useToast> = {
    ...rawToast,
    add(item) {
      if (item.id !== undefined) {
        return rawToast.add(item)
      }
      const key = `${item.color ?? 'default'}:${item.title ?? ''}:${item.description ?? ''}`
      return rawToast.add({ ...item, id: key })
    },
  }
  const runtimeConfig = useRuntimeConfig()

  const activeTab = ref<ToteTab>('clips')
  const docked = ref(false)
  const targetApp = ref<string | null>(null)
  const health = ref<HealthStatus | null>(null)
  const previewOpen = ref(false)
  const paletteOpen = ref(false)
  const aiPreviewOpen = ref(false)
  const aiPreviewRequest = ref<{
    seq: number
    actionId: AiActionId
    label: string
    icon: string
    target: TransformTarget
    customPrompt?: string
  } | null>(null)
  let aiPreviewSeq = 0
  const collectionPickerClip = ref<Clip | null>(null)
  const collectionManagerOpen = ref(false)
  const templateFillClip = ref<Clip | null>(null)
  const templateFillOptions = ref<PasteOptions | undefined>(undefined)
  const editingClip = ref(false)
  const revealTick = ref(0)
  const scrollTopTick = ref(0)
  const liveAnnouncement = ref('')

  watch([previewOpen, activeTab], ([isPreviewOpen, tab]) => {
    if (!isPreviewOpen || tab !== 'clips') {
      editingClip.value = false
    }
  })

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
    onClipSortOrderChanged: () => clipsStore.reorderClips(),
  })
  const clipsStore = useToteClips({
    bridge,
    toast,
    previewOpen,
    clipSortOrder: settingsStore.clipSortOrder,
    announce,
    onBundleRemove: clipId => scratchpadStore.removeBundleClip(clipId),
    onMcpChanged: () => {
      if (activeTab.value === 'mcp') {
        void settingsStore.refreshMcpData()
      }
    },
    onTemplateFillRequested: (clip, options) => {
      templateFillClip.value = clip
      templateFillOptions.value = options
    },
  })
  const scratchpadStore = useToteScratchpad({
    bridge,
    toast,
    getClipById: clipsStore.getClipById,
    activeTab,
    onBundleClipCreated: (clip) => {
      clipsStore.prependOrBumpClip(clip)
      clipsStore.selectedClipId.value = clip.id
      previewOpen.value = true
      activeTab.value = 'clips'
    },
    onShareBundleClip: async (clip) => {
      await clipsStore.toggleMcpShared(clip)
    },
  })

  let initialized = false
  let initSeq = 0
  let unlisteners: Array<() => void> = []

  async function init() {
    if (initialized) return
    initialized = true
    const seq = ++initSeq

    // Run image resolver preload and primary queries concurrently so the clip list
    // paints on the first frame without waiting on OCR probing or secondary tabs.
    const [h, settings] = await Promise.all([
      bridge.getHealth().catch(() => null),
      settingsStore.refreshAppSettings(),
      preloadImageResolver(),
      clipsStore.refreshClips(),
      clipsStore.refreshCollections(),
      clipsStore.refreshCollectionOrder(),
      settingsStore.refreshMcpClients(),
    ])
    if (seq !== initSeq) return
    if (h) {
      health.value = h
      docked.value = h.docked
      targetApp.value = h.targetApp ?? null
    }
    const appVersion = h?.version || runtimeConfig.public.appVersion
    settingsStore.scheduleAutoUpdateCheck(appVersion)
    if (settings) {
      clipsStore.reorderClips()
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
        if (!clipsStore.prependOrBumpClip(clip)) {
          void clipsStore.refreshClips()
        }
        if (clip.collection) {
          void clipsStore.refreshCollections()
        }
        if (activeTab.value === 'mcp' && (clip.mcpShared || clip.sourceApp === 'MCP Agent')) {
          void settingsStore.refreshMcpData()
        }
      }),
      bridge.onWindowShown((payload) => {
        if (payload && 'targetApp' in payload) {
          targetApp.value = payload.targetApp ?? null
        }
        const shouldResetToTop = !docked.value
          && !editingClip.value
          && !settingsStore.settingsOpen.value
          && !settingsStore.helpOpen.value
          && !paletteOpen.value
          && !aiPreviewOpen.value
          && collectionPickerClip.value === null
          && !collectionManagerOpen.value
          && templateFillClip.value === null
        if (shouldResetToTop) {
          clipsStore.selectFirstClip()
          scrollTopTick.value += 1
        }
        revealTick.value += 1
        void clipsStore.refreshClips({ resetSelection: shouldResetToTop })
        void settingsStore.refreshMcpClients()
        settingsStore.scheduleAutoUpdateCheck(health.value?.version || runtimeConfig.public.appVersion, 3_000)
      }),
      bridge.onWindowModeChanged((isDocked) => {
        docked.value = isDocked
      }),
      bridge.onMcpUpdated(() => {
        void clipsStore.refreshClips()
        if (activeTab.value === 'scratchpad') {
          void scratchpadStore.loadScratchpads()
        }
        if (activeTab.value === 'mcp') {
          void settingsStore.refreshMcpData({ notifyNewAgentClips: true })
        }
        else {
          void settingsStore.refreshMcpClients()
        }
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
    scratchpadStore.dispose()
    settingsStore.dispose()
    for (const off of unlisteners) off()
    unlisteners = []
    initialized = false
  }

  async function saveGeneratedClip(markdown: string, sourceApp: string, toastTitle: string): Promise<Clip | null> {
    try {
      const created = await bridge.createGeneratedClip(markdown, sourceApp)
      clipsStore.prependOrBumpClip(created)
      clipsStore.selectedClipId.value = created.id
      previewOpen.value = true
      activeTab.value = 'clips'
      let copied = false
      try {
        await writeSystemClipboard(created.content)
        clipsStore.triggerClipPulse(created.id)
        clipsStore.triggerClipCopied(created.id)
        copied = true
      }
      catch {
        copied = false
      }
      toast.add({ title: copied ? `${toastTitle} and copied` : toastTitle })
      return created
    }
    catch {
      return null
    }
  }

  async function pasteFilledTemplate(text: string) {
    const clip = templateFillClip.value
    templateFillClip.value = null
    templateFillOptions.value = undefined
    try {
      await writeSystemClipboard(text)
      if (clip) {
        clipsStore.triggerClipPulse(clip.id)
        clipsStore.triggerClipCopied(clip.id)
      }
      announce('Filled snippet copied')
      toast.add({ title: 'Filled snippet copied' })
    }
    catch {
      toast.add({ title: 'Could not copy filled snippet', color: 'error' })
    }
  }

  const activeTransformTarget = computed<TransformTarget | null>(() => {
    if (activeTab.value === 'scratchpad') {
      const pad = scratchpadStore.activeScratchpad.value
      const content = scratchpadStore.activeScratchpadContent.value
      if (!pad || !content.trim()) return null
      return {
        kind: 'scratchpad',
        id: pad.id,
        title: pad.title,
        content,
      }
    }
    if (activeTab.value === 'clips') {
      const clip = clipsStore.selectedClip.value
      if (!clip || clip.kind === 'image' || clip.kind === 'file') return null
      return { kind: 'clip', clip }
    }
    return null
  })

  const { dispose: _disposeClips, ...clipsApi } = clipsStore
  const { removeBundleClip: _removeBundleClip, dispose: _disposeScratchpad, ...scratchpadApi } = scratchpadStore
  const { dispose: _disposeSettings, ...settingsApi } = settingsStore

  return {
    activeTab,
    activeTransformTarget,
    docked,
    targetApp,
    health,
    previewOpen,
    paletteOpen,
    aiPreviewOpen,
    aiPreviewRequest,
    requestAiPreview: (payload: {
      actionId: AiActionId
      label: string
      icon: string
      target?: TransformTarget
      clip?: Clip
      customPrompt?: string
    }) => {
      const target: TransformTarget | null = payload.target
        ?? (payload.clip ? { kind: 'clip', clip: payload.clip } : null)
      if (!target) return
      aiPreviewSeq += 1
      aiPreviewRequest.value = {
        seq: aiPreviewSeq,
        actionId: payload.actionId,
        label: payload.label,
        icon: payload.icon,
        target,
        customPrompt: payload.customPrompt,
      }
    },
    collectionPickerClip,
    collectionManagerOpen,
    templateFillClip,
    templateFillOptions,
    openCollectionPicker: (clip: Clip) => {
      collectionPickerClip.value = clip
    },
    saveGeneratedClip,
    pasteFilledTemplate,
    openClipInPreview: async (clip: Clip) => {
      clipsStore.searchQuery.value = ''
      clipsStore.quickFilter.value = 'all'
      clipsStore.selectedCollection.value = null
      activeTab.value = 'clips'
      previewOpen.value = true
      await clipsStore.refreshClips()
      clipsStore.selectedClipId.value = clip.id
    },
    editingClip,
    revealTick,
    scrollTopTick,
    liveAnnouncement,
    announce,
    ...clipsApi,
    ...scratchpadApi,
    ...settingsApi,
    init,
    dispose,
  }
})
