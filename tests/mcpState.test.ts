import { ref } from 'vue'
import { describe, expect, it, vi } from 'vitest'
import type { AppSettings, Clip, HealthStatus, McpAuditEntry, ToteTab } from '~/types/tote'
import type { ToteBridge } from '~/composables/useToteBridge'
import { DEFAULT_APP_SETTINGS } from '~/utils/aiConfig'
import { useToteSettings } from '~/composables/useToteSettings'
import { useToteScratchpad } from '~/composables/useToteScratchpad'

vi.mock('evlog/client', () => ({
  log: {
    debug: vi.fn(),
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
  },
}))

function makeClip(overrides: Partial<Clip>): Clip {
  return {
    id: 'c1',
    kind: 'text',
    content: '',
    preview: 'sample',
    language: null,
    imagePath: null,
    width: null,
    height: null,
    byteSize: 6,
    ocrText: null,
    sourceApp: 'Ghostty',
    contentHash: 'h1',
    pinned: false,
    collection: null,
    mcpShared: false,
    expiresAt: null,
    createdAt: 1000,
    updatedAt: 1000,
    summary: true,
    ...overrides,
  }
}

function makeAudit(id: string, timestamp: number): McpAuditEntry {
  return {
    id,
    timestamp,
    clientName: 'Claude Code',
    toolName: 'tote_search',
    outcome: 'success',
    clipCount: 1,
    reason: null,
    prevHash: '0'.repeat(64),
    entryHash: `hash-${id}`,
  }
}

describe('useToteSettings MCP refresh efficiency', () => {
  it('fetches only explicitly shared summaries and skips redundant audit chain verification while audit head is unchanged', async () => {
    let currentAudit: McpAuditEntry[] = [makeAudit('a1', 1000)]

    const listClipSummaries = vi.fn(async (filter?: { mcpShared?: boolean, pinned?: boolean, sourceApp?: string }) => {
      if (filter?.mcpShared) return [makeClip({ id: 's1', mcpShared: true, updatedAt: 200 })]
      if (filter?.pinned) return [makeClip({ id: 'p1', pinned: true, updatedAt: 300 })]
      if (filter?.sourceApp === 'MCP Agent') return [makeClip({ id: 'ag1', sourceApp: 'MCP Agent', updatedAt: 400 })]
      return []
    })
    const listClips = vi.fn()
    const verifyMcpAuditChain = vi.fn(async () => true)
    const bridge = {
      listClipSummaries,
      listClips,
      listMcpClients: vi.fn(async () => []),
      listMcpAuditLog: vi.fn(async () => currentAudit),
      verifyMcpAuditChain,
      getMcpSettings: vi.fn(async () => ({
        allowReadLatest: false,
        dbPath: '/tmp/tote.db',
        binaryPath: 'tote-mcp',
      })),
    } as unknown as ToteBridge

    const toast = { add: vi.fn() } as unknown as ReturnType<typeof useToast>
    const store = useToteSettings({
      bridge,
      toast,
      docked: ref(false),
      health: ref<HealthStatus | null>(null),
    })

    // First refresh verifies the chain and loads shared + agent summaries (never pinned-only or full listClips).
    await store.refreshMcpData({ verifyChain: true })
    expect(listClips).not.toHaveBeenCalled()
    expect(listClipSummaries).toHaveBeenCalledTimes(2)
    expect(verifyMcpAuditChain).toHaveBeenCalledTimes(1)
    expect(store.allMcpSharedClips.value.map(c => c.id)).toEqual(['s1'])

    // Background poll with unchanged audit head does not re-hash the full audit chain.
    await store.refreshMcpData({ notifyNewAgentClips: true })
    expect(verifyMcpAuditChain).toHaveBeenCalledTimes(1)

    // New audit head triggers re-verification automatically.
    currentAudit = [makeAudit('a2', 2000), makeAudit('a1', 1000)]
    await store.refreshMcpData({ notifyNewAgentClips: true })
    expect(verifyMcpAuditChain).toHaveBeenCalledTimes(2)
  })
})

describe('useToteScratchpad opt-in Context Bundle sharing', () => {
  it('keeps newly created bundles local by default and offers one-click sharing from the toast', async () => {
    const clipA = makeClip({ id: 'c1', content: 'first note', summary: false })
    const clipB = makeClip({ id: 'c2', content: 'second note', summary: false })
    const createdBundle = makeClip({
      id: 'bundle-1',
      kind: 'code',
      content: 'first note\n\nsecond note\n',
      sourceApp: 'Context Bundle',
      mcpShared: false,
      summary: false,
    })
    const createBundleClip = vi.fn(async () => createdBundle)
    const onBundleClipCreated = vi.fn()
    const onShareBundleClip = vi.fn(async () => {})
    const toastAdd = vi.fn()
    const bridge = {
      createBundleClip,
      getClip: vi.fn(async (id: string) => (id === 'c1' ? clipA : clipB)),
    } as unknown as ToteBridge

    const pad = useToteScratchpad({
      bridge,
      toast: { add: toastAdd } as unknown as ReturnType<typeof useToast>,
      getClipById: (id: string) => (id === 'c1' ? clipA : id === 'c2' ? clipB : undefined),
      activeTab: ref<ToteTab>('clips'),
      onBundleClipCreated,
      onShareBundleClip,
    })

    pad.toggleBundleClip(clipA)
    pad.toggleBundleClip(clipB)
    await pad.compileAndSaveBundle()

    expect(createBundleClip).toHaveBeenCalledTimes(1)
    expect(onShareBundleClip).not.toHaveBeenCalled()

    const toastPayload = toastAdd.mock.calls[0]![0] as { actions?: Array<{ label: string, onClick: () => void }> }
    const shareAction = toastPayload.actions?.find(a => a.label === 'Share with agents')
    expect(shareAction).toBeDefined()
    shareAction!.onClick()
    expect(onShareBundleClip).toHaveBeenCalledWith(createdBundle)
  })

  it('does not toggle sharing off when bundle toast action is clicked after already sharing', async () => {
    const clipA = makeClip({ id: 'c1', content: 'first note', summary: false })
    const clipB = makeClip({ id: 'c2', content: 'second note', summary: false })
    const createdBundle = makeClip({
      id: 'bundle-2',
      kind: 'code',
      content: 'first note\n\nsecond note\n',
      sourceApp: 'Context Bundle',
      mcpShared: false,
      summary: false,
    })
    const onShareBundleClip = vi.fn(async () => {})
    const toastAdd = vi.fn()
    const bridge = {
      createBundleClip: vi.fn(async () => createdBundle),
      getClip: vi.fn(async (id: string) => (id === 'c1' ? clipA : clipB)),
    } as unknown as ToteBridge

    let sharedViaToolbar = false
    const pad = useToteScratchpad({
      bridge,
      toast: { add: toastAdd } as unknown as ReturnType<typeof useToast>,
      getClipById: (id: string) => {
        if (id === 'bundle-2') return { ...createdBundle, mcpShared: sharedViaToolbar }
        return id === 'c1' ? clipA : id === 'c2' ? clipB : undefined
      },
      activeTab: ref<ToteTab>('clips'),
      onBundleClipCreated: vi.fn(),
      onShareBundleClip,
    })

    pad.toggleBundleClip(clipA)
    pad.toggleBundleClip(clipB)
    await pad.compileAndSaveBundle()

    sharedViaToolbar = true
    const toastPayload = toastAdd.mock.calls[0]![0] as { actions?: Array<{ label: string, onClick: () => void }> }
    toastPayload.actions?.find(a => a.label === 'Share with agents')?.onClick()
    expect(onShareBundleClip).not.toHaveBeenCalled()
  })
})

describe('settings persistence safety', () => {
  it('loads persisted settings before applying single-field updates so AI keys are never overwritten', async () => {
    const persisted: AppSettings = {
      ...DEFAULT_APP_SETTINGS,
      aiProvider: 'openai',
      aiApiKey: 'sk-test-saved-key',
      aiModel: 'gpt-5-mini',
      clipSortOrder: 'pinned-first',
    }
    const getAppSettings = vi.fn(async () => ({ ...persisted }))
    const setAppSettings = vi.fn(async (next: AppSettings) => ({ ...next }))
    const bridge = {
      getAppSettings,
      setAppSettings,
      getHealth: vi.fn(async () => null),
    } as unknown as ToteBridge

    const store = useToteSettings({
      bridge,
      toast: { add: vi.fn() } as unknown as ReturnType<typeof useToast>,
      docked: ref(false),
      health: ref<HealthStatus | null>(null),
    })

    // Trigger a quick UI toggle before init() has populated appSettings.
    await store.setClipSortOrder('recent')

    expect(getAppSettings).toHaveBeenCalledTimes(1)
    expect(setAppSettings).toHaveBeenCalledTimes(1)
    const written = setAppSettings.mock.calls[0]![0]
    expect(written.aiProvider).toBe('openai')
    expect(written.aiApiKey).toBe('sk-test-saved-key')
    expect(written.clipSortOrder).toBe('recent')
  })

  it('refuses to overwrite SQLite settings when initial load fails', async () => {
    const getAppSettings = vi.fn(async () => {
      throw new Error('db busy')
    })
    const setAppSettings = vi.fn()
    const bridge = {
      getAppSettings,
      setAppSettings,
    } as unknown as ToteBridge

    const store = useToteSettings({
      bridge,
      toast: { add: vi.fn() } as unknown as ReturnType<typeof useToast>,
      docked: ref(false),
      health: ref<HealthStatus | null>(null),
    })

    await store.setShowShortcutBar(false)
    const saved = await store.saveAppSettings({ ...DEFAULT_APP_SETTINGS, historyLimit: 100 })
    expect(saved).toBe(false)
    expect(setAppSettings).not.toHaveBeenCalled()
  })

  it('prevents a stale refreshAppSettings call from overwriting a newer settings write', async () => {
    const initial: AppSettings = {
      ...DEFAULT_APP_SETTINGS,
      aiApiKey: 'sk-old',
      historyLimit: 500,
    }
    const updated: AppSettings = {
      ...initial,
      aiApiKey: 'sk-new',
      historyLimit: 1000,
    }

    let resolveStale!: (value: AppSettings) => void
    let callCount = 0
    const getAppSettings = vi.fn(() => {
      callCount += 1
      if (callCount === 1) return Promise.resolve(initial)
      return new Promise<AppSettings>((resolve) => {
        resolveStale = resolve
      })
    })
    const setAppSettings = vi.fn(async (next: AppSettings) => ({ ...next }))
    const bridge = {
      getAppSettings,
      setAppSettings,
      getHealth: vi.fn(async () => null),
    } as unknown as ToteBridge

    const store = useToteSettings({
      bridge,
      toast: { add: vi.fn() } as unknown as ReturnType<typeof useToast>,
      docked: ref(false),
      health: ref<HealthStatus | null>(null),
    })

    await store.refreshAppSettings()
    expect(store.appSettings.value.aiApiKey).toBe('sk-old')

    // Start a slow background refresh, then commit a newer write before it resolves.
    const staleRefresh = store.refreshAppSettings()
    const ok = await store.saveAppSettings(updated, { silent: true })
    expect(ok).toBe(true)
    expect(store.appSettings.value.aiApiKey).toBe('sk-new')

    resolveStale(initial)
    await staleRefresh
    expect(store.appSettings.value.aiApiKey).toBe('sk-new')
    expect(store.appSettings.value.historyLimit).toBe(1000)
  })
})
