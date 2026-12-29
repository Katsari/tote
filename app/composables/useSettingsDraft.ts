import { nextTick, ref, watch, type ComputedRef, type Ref } from 'vue'
import type { AppSettings } from '~/types/tote'
import { DEFAULT_APP_SETTINGS, resolveProviderBaseUrl } from '~/utils/aiConfig'

export interface UseSettingsDraftDeps {
  open: Ref<boolean> | ComputedRef<boolean>
  appSettings: Ref<AppSettings>
  settingsLoaded: Ref<boolean>
  refreshAppSettings: () => Promise<AppSettings | null>
  saveAppSettings: (next: AppSettings, opts?: { silent?: boolean }) => Promise<boolean>
  onOpen?: () => void
  onClose?: () => void
  debounceMs?: number
  savedBadgeMs?: number
}

function cloneSettings(source: AppSettings): AppSettings {
  return {
    ...source,
    aiCustomActions: (source.aiCustomActions ?? []).map(action => ({ ...action })),
  }
}

export function useSettingsDraft({
  open,
  appSettings,
  settingsLoaded,
  refreshAppSettings,
  saveAppSettings,
  onOpen,
  onClose,
  debounceMs = 450,
  savedBadgeMs = 1500,
}: UseSettingsDraftDeps) {
  const draft = ref<AppSettings>(cloneSettings(DEFAULT_APP_SETTINGS))
  const saveState = ref<'idle' | 'saving' | 'saved' | 'error'>('idle')

  let hydratingDraft = false
  let draftHydrated = false
  let localSaveCount = 0
  let lastSavedSnapshot = ''
  let debounceTimer: ReturnType<typeof setTimeout> | null = null
  let savedBadgeTimer: ReturnType<typeof setTimeout> | null = null
  let saveQueue: Promise<void> = Promise.resolve()

  function clearDraftTimers() {
    if (debounceTimer) {
      clearTimeout(debounceTimer)
      debounceTimer = null
    }
    if (savedBadgeTimer) {
      clearTimeout(savedBadgeTimer)
      savedBadgeTimer = null
    }
  }

  function prepareDraft(source: AppSettings): AppSettings {
    const next = cloneSettings(source)
    if (next.aiProvider !== 'disabled' && next.aiBaseUrl.trim()) {
      next.aiBaseUrl = resolveProviderBaseUrl(next.aiProvider, next.aiBaseUrl)
    }
    return next
  }

  function hydrateDraftFrom(source: AppSettings) {
    const next = prepareDraft(source)
    const encoded = JSON.stringify(next)
    if (draftHydrated && encoded === lastSavedSnapshot && JSON.stringify(cloneSettings(draft.value)) === lastSavedSnapshot) {
      return
    }
    hydratingDraft = true
    draft.value = next
    lastSavedSnapshot = encoded
    draftHydrated = true
    nextTick(() => {
      hydratingDraft = false
    })
  }

  function persistDraft(): Promise<void> {
    if (!draftHydrated || !settingsLoaded.value) return saveQueue
    const encoded = JSON.stringify(cloneSettings(draft.value))
    if (encoded === lastSavedSnapshot) return saveQueue

    localSaveCount += 1
    saveQueue = saveQueue.then(async () => {
      const latest = cloneSettings(draft.value)
      const latestEncoded = JSON.stringify(latest)
      if (latestEncoded === lastSavedSnapshot) return
      saveState.value = 'saving'
      if (savedBadgeTimer) {
        clearTimeout(savedBadgeTimer)
        savedBadgeTimer = null
      }
      const ok = await saveAppSettings(latest, { silent: true })
      if (ok) {
        lastSavedSnapshot = latestEncoded
        saveState.value = 'saved'
        savedBadgeTimer = setTimeout(() => {
          if (saveState.value === 'saved') saveState.value = 'idle'
          savedBadgeTimer = null
        }, savedBadgeMs)
      }
      else {
        saveState.value = 'error'
        // Revert system-level fields that can reject the whole save so unrelated edits
        // (AI key, history limit, etc.) remain saveable without reopening Settings.
        if (
          draft.value.globalShortcut !== appSettings.value.globalShortcut
          || draft.value.autostart !== appSettings.value.autostart
        ) {
          hydratingDraft = true
          draft.value.globalShortcut = appSettings.value.globalShortcut
          draft.value.autostart = appSettings.value.autostart
          nextTick(() => {
            hydratingDraft = false
          })
        }
      }
    })
    return saveQueue
  }

  function flushPendingSave(): Promise<void> {
    if (debounceTimer) {
      clearTimeout(debounceTimer)
      debounceTimer = null
      return persistDraft()
    }
    return saveQueue
  }

  function scheduleDebouncedSave() {
    if (hydratingDraft || !draftHydrated || !settingsLoaded.value || !open.value) return
    if (debounceTimer) clearTimeout(debounceTimer)
    debounceTimer = setTimeout(() => {
      debounceTimer = null
      void persistDraft()
    }, debounceMs)
  }

  watch(open, (isOpen) => {
    if (isOpen) {
      clearDraftTimers()
      saveState.value = 'idle'
      draftHydrated = false
      localSaveCount = 0
      onOpen?.()
      if (settingsLoaded.value) {
        hydrateDraftFrom(appSettings.value)
      }
      const openSaveCount = localSaveCount
      void refreshAppSettings().then((fresh) => {
        if (!open.value || !fresh || localSaveCount !== openSaveCount) return
        const isClean = !draftHydrated || JSON.stringify(cloneSettings(draft.value)) === lastSavedSnapshot
        if (isClean) {
          hydrateDraftFrom(fresh)
        }
      })
    }
    else {
      onClose?.()
      void flushPendingSave()
    }
  }, { immediate: true })

  // Instant auto-save for toggles, selects, and recorded global shortcuts.
  watch(
    () => [
      draft.value.aiProvider,
      draft.value.aiEffortQuick,
      draft.value.aiEffortComplex,
      draft.value.aiTranslateTarget,
      draft.value.globalShortcut,
      draft.value.historyLimit,
      draft.value.clipSortOrder,
      draft.value.autostart,
      draft.value.openAtCursor,
      draft.value.showShortcutBar,
      draft.value.clickToCopy,
      draft.value.mcpAllowReadLatest,
    ],
    () => {
      if (hydratingDraft || !draftHydrated || !settingsLoaded.value || !open.value) return
      if (debounceTimer) {
        clearTimeout(debounceTimer)
        debounceTimer = null
      }
      void persistDraft()
    },
  )

  // Debounced auto-save for free-text inputs (flushed on blur, close, or unmount).
  watch(
    () => [
      draft.value.aiApiKey,
      draft.value.aiBaseUrl,
      draft.value.aiModel,
      draft.value.aiModelQuick,
      draft.value.aiModelComplex,
      draft.value.ignoredApps,
    ],
    () => {
      scheduleDebouncedSave()
    },
  )

  function dispose() {
    void flushPendingSave()
    clearDraftTimers()
  }

  return {
    draft,
    saveState,
    hydrateDraftFrom,
    persistDraft,
    flushPendingSave,
    dispose,
  }
}
