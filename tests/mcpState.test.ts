import { ref } from 'vue'
import { describe, expect, it, vi } from 'vitest'
import type { Clip, HealthStatus, McpAuditEntry, ToteTab } from '~/types/tote'
import type { ToteBridge } from '~/composables/useToteBridge'
import { mergeMcpReadableClips, useToteSettings } from '~/composables/useToteSettings'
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

describe('mergeMcpReadableClips', () => {
  it('merges mcpShared and pinned clips without duplicates and orders newest first', () => {
    const sharedOnly = makeClip({ id: 'a', mcpShared: true, updatedAt: 100 })
    const both = makeClip({ id: 'b', mcpShared: true, pinned: true, updatedAt: 300 })
    const pinnedOnly = makeClip({ id: 'c', pinned: true, updatedAt: 200 })

    const merged = mergeMcpReadableClips([sharedOnly, both], [both, pinnedOnly])
    expect(merged.map(c => c.id)).toEqual(['b', 'c', 'a'])
  })
})

describe('useToteSettings MCP refresh efficiency', () => {
  it('fetches summaries and skips redundant audit chain verification while audit head is unchanged', async () => {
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

    // First refresh verifies the chain and loads summaries (never full listClips).
    await store.refreshMcpData({ verifyChain: true })
    expect(listClips).not.toHaveBeenCalled()
    expect(listClipSummaries).toHaveBeenCalledTimes(3)
    expect(verifyMcpAuditChain).toHaveBeenCalledTimes(1)
    expect(store.allMcpSharedClips.value.map(c => c.id)).toEqual(['p1', 's1'])

    // Background poll with unchanged audit head does not re-hash the full audit chain.
    await store.refreshMcpData({ notifyNewAgentClips: true })
    expect(verifyMcpAuditChain).toHaveBeenCalledTimes(1)

    // New audit head triggers re-verification automatically.
    currentAudit = [makeAudit('a2', 2000), makeAudit('a1', 1000)]
    await store.refreshMcpData({ notifyNewAgentClips: true })
    expect(verifyMcpAuditChain).toHaveBeenCalledTimes(2)
  })
})

describe('useToteScratchpad active bundle clear with Undo', () => {
  it('clears activeBundle and restores it when the user clicks Undo on the toast', async () => {
    const saveActiveBundle = vi.fn(async () => {})
    const toastAdd = vi.fn()
    const bridge = {
      saveActiveBundle,
      getActiveBundle: vi.fn(async () => null),
      listScratchpads: vi.fn(async () => []),
    } as unknown as ToteBridge

    const pad = useToteScratchpad({
      bridge,
      toast: { add: toastAdd } as unknown as ReturnType<typeof useToast>,
      getClipById: () => undefined,
      activeTab: ref<ToteTab>('mcp'),
      onBundleClipCreated: vi.fn(),
    })

    pad.activeBundle.value = '# Context Bundle\n\n## Clip 1 - TEXT\n\nhello\n'
    await pad.clearActiveBundle()

    expect(pad.activeBundle.value).toBeNull()
    expect(saveActiveBundle).toHaveBeenLastCalledWith('')
    expect(toastAdd).toHaveBeenCalledTimes(1)

    const toastPayload = toastAdd.mock.calls[0]![0] as { actions?: Array<{ label: string, onClick: () => void }> }
    const undoAction = toastPayload.actions?.find(a => a.label === 'Undo')
    expect(undoAction).toBeDefined()

    undoAction!.onClick()
    await vi.waitFor(() => {
      expect(pad.activeBundle.value).toBe('# Context Bundle\n\n## Clip 1 - TEXT\n\nhello\n')
    })
    expect(saveActiveBundle).toHaveBeenLastCalledWith('# Context Bundle\n\n## Clip 1 - TEXT\n\nhello\n')
  })
})
