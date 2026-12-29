import { nextTick, ref } from 'vue'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { AppSettings } from '~/types/tote'
import { DEFAULT_APP_SETTINGS } from '~/utils/aiConfig'
import { useSettingsDraft } from '~/composables/useSettingsDraft'

function makeSettings(overrides: Partial<AppSettings> = {}): AppSettings {
  return {
    ...DEFAULT_APP_SETTINGS,
    aiCustomActions: [],
    ...overrides,
  }
}

describe('useSettingsDraft', () => {
  beforeEach(() => {
    vi.useFakeTimers()
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  it('blocks saves until initial settings load, then hydrates cleanly from refreshAppSettings', async () => {
    const persisted = makeSettings({
      aiProvider: 'openai',
      aiApiKey: 'sk-existing-secret',
      aiModel: 'gpt-5-mini',
    })

    let resolveRefresh!: (val: AppSettings | null) => void
    const refreshAppSettings = vi.fn(() => new Promise<AppSettings | null>((resolve) => {
      resolveRefresh = resolve
    }))
    const saveAppSettings = vi.fn(async () => true)

    const open = ref(true)
    const appSettings = ref(makeSettings())
    const settingsLoaded = ref(false)

    const { draft, dispose } = useSettingsDraft({
      open,
      appSettings,
      settingsLoaded,
      refreshAppSettings,
      saveAppSettings,
    })

    // User edits before SQLite settings finish loading — must never flush default values.
    draft.value.aiApiKey = 'sk-premature-edit'
    draft.value.clickToCopy = true
    await nextTick()
    vi.advanceTimersByTime(1000)
    expect(saveAppSettings).not.toHaveBeenCalled()

    // Initial settings load resolves and populates the draft without triggering a save.
    appSettings.value = persisted
    settingsLoaded.value = true
    resolveRefresh(persisted)
    await Promise.resolve()
    await nextTick()
    await nextTick()

    expect(draft.value.aiProvider).toBe('openai')
    expect(draft.value.aiApiKey).toBe('sk-existing-secret')
    expect(saveAppSettings).not.toHaveBeenCalled()

    dispose()
  })

  it('flushes debounced API key edits immediately on dispose/unmount before the debounce expires', async () => {
    const persisted = makeSettings({ aiProvider: 'openai', aiApiKey: '' })
    const open = ref(true)
    const appSettings = ref(persisted)
    const settingsLoaded = ref(true)
    const saveAppSettings = vi.fn(async (next: AppSettings) => {
      appSettings.value = next
      return true
    })

    const { draft, dispose } = useSettingsDraft({
      open,
      appSettings,
      settingsLoaded,
      refreshAppSettings: vi.fn(async () => persisted),
      saveAppSettings,
    })

    await nextTick()
    draft.value.aiApiKey = 'sk-typed-just-before-close'
    await nextTick()

    // Still within the 450ms debounce window.
    expect(saveAppSettings).not.toHaveBeenCalled()

    dispose()
    await Promise.resolve()

    expect(saveAppSettings).toHaveBeenCalledTimes(1)
    expect(saveAppSettings.mock.calls[0]![0].aiApiKey).toBe('sk-typed-just-before-close')
  })

  it('ignores a stale refreshAppSettings response that resolves after a local toggle save', async () => {
    const initial = makeSettings({ openAtCursor: true })
    let resolveRefresh!: (val: AppSettings | null) => void
    const refreshAppSettings = vi.fn(() => new Promise<AppSettings | null>((resolve) => {
      resolveRefresh = resolve
    }))

    const open = ref(true)
    const appSettings = ref(initial)
    const settingsLoaded = ref(true)
    const saveAppSettings = vi.fn(async (next: AppSettings) => {
      appSettings.value = next
      return true
    })

    const { draft, dispose } = useSettingsDraft({
      open,
      appSettings,
      settingsLoaded,
      refreshAppSettings,
      saveAppSettings,
    })

    await nextTick()
    draft.value.openAtCursor = false
    await nextTick()
    await Promise.resolve()

    expect(saveAppSettings).toHaveBeenCalledTimes(1)
    expect(draft.value.openAtCursor).toBe(false)

    // Stale refresh from modal open resolves late with the old `openAtCursor: true`.
    resolveRefresh(initial)
    await Promise.resolve()
    await nextTick()

    expect(draft.value.openAtCursor).toBe(false)
    dispose()
  })

  it('reverts a rejected globalShortcut on save failure so subsequent unrelated edits still save', async () => {
    const initial = makeSettings({ globalShortcut: 'CmdOrCtrl+Shift+V', historyLimit: 500 })
    const open = ref(true)
    const appSettings = ref(initial)
    const settingsLoaded = ref(true)
    const saveAppSettings = vi.fn(async (next: AppSettings) => {
      if (next.globalShortcut === 'Invalid+Key') return false
      appSettings.value = next
      return true
    })

    const { draft, saveState, dispose } = useSettingsDraft({
      open,
      appSettings,
      settingsLoaded,
      refreshAppSettings: vi.fn(async () => initial),
      saveAppSettings,
    })

    await nextTick()
    draft.value.globalShortcut = 'Invalid+Key'
    await nextTick()
    await Promise.resolve()
    await nextTick()

    expect(saveState.value).toBe('error')
    expect(draft.value.globalShortcut).toBe('CmdOrCtrl+Shift+V')

    // Subsequent unrelated change should succeed with the reverted valid shortcut.
    draft.value.historyLimit = 1000
    await nextTick()
    await Promise.resolve()
    await nextTick()

    expect(saveAppSettings).toHaveBeenCalledTimes(2)
    expect(saveAppSettings.mock.calls[1]![0].globalShortcut).toBe('CmdOrCtrl+Shift+V')
    expect(saveAppSettings.mock.calls[1]![0].historyLimit).toBe(1000)
    expect(saveState.value).toBe('saved')

    dispose()
  })
})
