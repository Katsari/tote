import type {
  AppSettings,
  BackupSummary,
  Clip,
  ClipFilter,
  CollectionRule,
  CollectionRuleInput,
  HealthStatus,
  InstallUpdateResult,
  McpAuditEntry,
  McpClient,
  McpClientPermissions,
  McpSettings,
  OcrStatus,
  PasteOptions,
  PasteResult,
  Scratchpad,
  UpdateProgressEvent,
  UrlPreview,
} from '~/types/tote'
import { DEFAULT_APP_SETTINGS } from '~/utils/aiConfig'
import {
  DEFAULT_COLLECTIONS,
  isDescendantOrSameCollection,
  matchesCollectionFilter,
  normalizeCollectionOrder,
  normalizeCollectionPath,
  rewriteCollectionPrefix,
} from '~/utils/collections'

export function isTauri(): boolean {
  return typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window
}

// Browser-only in-memory store for `pnpm dev` outside Tauri.
let mockClips: Clip[] | null = null
let mockSearchHaystack = new Map<string, string>()
let mockScratchpads: Scratchpad[] | null = null
let mockMcpClients: McpClient[] | null = null
let mockMcpAuditLog: McpAuditEntry[] | null = null
let mockCollectionRules: CollectionRule[] | null = null
let mockAppSettings: AppSettings | null = null
let mockActiveBundle: string | null = null
let mockCollections: Set<string> | null = null
let mockCollectionOrder: string[] = []
let mockDocked = false

function resolveMockClipCount(): number | undefined {
  if (typeof window === 'undefined') return undefined
  const raw = new URLSearchParams(window.location.search).get('mockCount')
  if (!raw) return undefined
  const parsed = Number.parseInt(raw, 10)
  return Number.isFinite(parsed) && parsed > 0 ? Math.min(parsed, 10_000) : undefined
}

function ensureMockCollections(clips: Clip[]): Set<string> {
  if (!mockCollections) {
    mockCollections = new Set<string>(DEFAULT_COLLECTIONS)
    for (const clip of clips) {
      if (clip.collection) mockCollections.add(clip.collection)
    }
  }
  return mockCollections
}

async function ensureMocks() {
  if (!mockClips || !mockScratchpads || !mockMcpClients || !mockMcpAuditLog) {
    const mock = await import('~/utils/mockData')
    if (!mockClips) mockClips = mock.createSeedClips(resolveMockClipCount())
    if (!mockScratchpads) mockScratchpads = mock.createSeedScratchpads()
    if (!mockMcpClients) mockMcpClients = mock.createSeedMcpClients()
    if (!mockMcpAuditLog) mockMcpAuditLog = mock.createSeedMcpAuditLog()
  }
  if (!mockAppSettings) mockAppSettings = { ...DEFAULT_APP_SETTINGS }
  return {
    clips: mockClips,
    scratchpads: mockScratchpads,
    mcpClients: mockMcpClients,
    mcpAuditLog: mockMcpAuditLog,
    appSettings: mockAppSettings,
  }
}

function buildSearchHaystack(clip: Clip): string {
  return [clip.content, clip.ocrText, clip.sourceApp, clip.collection, clip.language]
    .filter(Boolean)
    .join(' ')
    .toLowerCase()
}

function getMockHaystack(clip: Clip): string {
  let cached = mockSearchHaystack.get(clip.id)
  if (cached === undefined) {
    cached = buildSearchHaystack(clip)
    mockSearchHaystack.set(clip.id, cached)
  }
  return cached
}

function applyMockFilter(clips: Clip[], filter?: ClipFilter): Clip[] {
  const now = Date.now()
  const filtered = clips
    .filter((c) => {
      if (c.expiresAt != null && c.expiresAt <= now && !c.pinned) return false
      if (filter?.kind && c.kind !== filter.kind) return false
      if (filter?.pinned != null && c.pinned !== filter.pinned) return false
      if (filter?.collection && !matchesCollectionFilter(c.collection, filter.collection)) return false
      if (filter?.mcpShared != null && c.mcpShared !== filter.mcpShared) return false
      if (filter?.sourceApp && c.sourceApp !== filter.sourceApp) return false
      return true
    })
    .sort((a, b) => b.updatedAt - a.updatedAt)

  const offset = Math.max(0, filter?.offset ?? 0)
  const limit = filter?.limit != null ? Math.max(1, Math.min(2000, filter.limit)) : filtered.length
  return offset === 0 && limit >= filtered.length ? filtered : filtered.slice(offset, offset + limit)
}

let coreModulePromise: Promise<typeof import('@tauri-apps/api/core')> | null = null
let eventModulePromise: Promise<typeof import('@tauri-apps/api/event')> | null = null

function loadTauriCore() {
  if (!coreModulePromise) {
    coreModulePromise = import('@tauri-apps/api/core')
  }
  return coreModulePromise
}

function loadTauriEvent() {
  if (!eventModulePromise) {
    eventModulePromise = import('@tauri-apps/api/event')
  }
  return eventModulePromise
}

async function tauriInvoke<T>(cmd: string, args?: Record<string, unknown>): Promise<T> {
  const { invoke } = await loadTauriCore()
  return invoke<T>(cmd, args)
}

async function tauriInvokeRaw<T>(cmd: string, body: Uint8Array, headers?: Record<string, string>): Promise<T> {
  const { invoke } = await loadTauriCore()
  return invoke<T>(cmd, body, headers ? { headers } : undefined)
}

export async function writeSystemClipboard(text: string): Promise<void> {
  if (isTauri()) {
    await tauriInvoke<void>('copy_text', { text })
    return
  }
  if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
    await navigator.clipboard.writeText(text)
    return
  }
  const textarea = document.createElement('textarea')
  textarea.value = text
  textarea.style.position = 'fixed'
  textarea.style.opacity = '0'
  document.body.appendChild(textarea)
  textarea.select()
  document.execCommand('copy')
  document.body.removeChild(textarea)
}

let cachedConvertFileSrc: ((filePath: string) => string) | null = null

export async function preloadImageResolver(): Promise<void> {
  if (!isTauri() || cachedConvertFileSrc) return
  const { convertFileSrc } = await loadTauriCore()
  cachedConvertFileSrc = convertFileSrc
}

export function resolveImageSrc(imagePath: string | null): string | null {
  if (!imagePath) return null
  if (imagePath.startsWith('data:') || imagePath.startsWith('http://') || imagePath.startsWith('https://')) {
    return imagePath
  }
  if (cachedConvertFileSrc) {
    return cachedConvertFileSrc(imagePath)
  }
  return imagePath
}

export function useToteBridge() {
  async function getHealth(): Promise<HealthStatus> {
    if (isTauri()) return tauriInvoke<HealthStatus>('get_health')
    const { clips } = await ensureMocks()
    return {
      app: 'tote',
      version: useRuntimeConfig().public.appVersion,
      displayServer: 'browser',
      docked: mockDocked,
      globalShortcut: DEFAULT_APP_SETTINGS.globalShortcut,
      shortcutRegistered: false,
      shortcutError: null,
      shortcutOverriddenByEnv: false,
      watcherActive: false,
      clipCount: clips.length,
      targetApp: null,
      updaterAvailable: false,
    }
  }

  async function listClips(filter?: ClipFilter): Promise<Clip[]> {
    if (isTauri()) return tauriInvoke<Clip[]>('list_clips', { filter: filter ?? null })
    const { clips } = await ensureMocks()
    return applyMockFilter(clips, filter).map(c => ({ ...c }))
  }

  async function searchClips(query: string, filter?: ClipFilter): Promise<Clip[]> {
    if (isTauri()) return tauriInvoke<Clip[]>('search_clips', { query, filter: filter ?? null })
    const { clips } = await ensureMocks()
    const terms = query.toLowerCase().trim().split(/\s+/).filter(Boolean)
    if (terms.length === 0) return applyMockFilter(clips, filter).map(c => ({ ...c }))
    const matched = clips.filter((c) => {
      const haystack = getMockHaystack(c)
      return terms.every(t => haystack.includes(t))
    })
    return applyMockFilter(matched, filter).map(c => ({ ...c }))
  }

  function toMockSummary(clip: Clip): Clip {
    return {
      ...clip,
      content: clip.kind === 'color' ? clip.content : '',
      ocrText: clip.kind === 'image' && clip.ocrText ? clip.ocrText.slice(0, 120) : null,
      summary: true,
    }
  }

  async function listClipSummaries(filter?: ClipFilter): Promise<Clip[]> {
    if (isTauri()) return tauriInvoke<Clip[]>('list_clip_summaries', { filter: filter ?? null })
    const { clips } = await ensureMocks()
    return applyMockFilter(clips, filter).map(toMockSummary)
  }

  async function searchClipSummaries(query: string, filter?: ClipFilter): Promise<Clip[]> {
    if (isTauri()) return tauriInvoke<Clip[]>('search_clip_summaries', { query, filter: filter ?? null })
    const { clips } = await ensureMocks()
    const terms = query.toLowerCase().trim().split(/\s+/).filter(Boolean)
    if (terms.length === 0) return applyMockFilter(clips, filter).map(toMockSummary)
    const matched = clips.filter((c) => {
      const haystack = getMockHaystack(c)
      return terms.every(t => haystack.includes(t))
    })
    return applyMockFilter(matched, filter).map(toMockSummary)
  }

  async function getClip(id: string): Promise<Clip | null> {
    if (isTauri()) return tauriInvoke<Clip | null>('get_clip', { id })
    const { clips } = await ensureMocks()
    const found = clips.find(c => c.id === id)
    return found ? { ...found } : null
  }

  async function pasteClip(id: string, options?: PasteOptions): Promise<PasteResult> {
    if (isTauri()) return tauriInvoke<PasteResult>('paste_clip', { id, options: options ?? null })
    const clip = await getClip(id)
    if (!clip) throw new Error('Clip not found')
    try {
      const payload = clip.kind === 'image' && options?.plainText && clip.imagePath
        ? clip.imagePath
        : clip.content
      await writeSystemClipboard(payload)
    }
    catch {
      // Clipboard API may require focus/HTTPS in headless browser.
    }
    return { pasted: false, copied: true, reason: 'browser-clipboard-only' }
  }

  async function deleteClip(id: string): Promise<boolean> {
    if (isTauri()) return tauriInvoke<boolean>('delete_clip', { id })
    const { clips } = await ensureMocks()
    const idx = clips.findIndex(c => c.id === id)
    if (idx === -1) return false
    clips.splice(idx, 1)
    mockSearchHaystack.delete(id)
    return true
  }

  async function cleanupOrphanedImage(imagePath: string): Promise<boolean> {
    if (isTauri()) return tauriInvoke<boolean>('cleanup_orphaned_image', { imagePath })
    return false
  }

  async function restoreClip(clip: Clip): Promise<Clip> {
    if (isTauri()) return tauriInvoke<Clip>('restore_clip', { clip })
    const { clips } = await ensureMocks()
    const existingIdx = clips.findIndex(c => c.id === clip.id || c.contentHash === clip.contentHash)
    if (existingIdx !== -1) {
      clips.splice(existingIdx, 1)
    }
    const restored = { ...clip }
    clips.unshift(restored)
    mockSearchHaystack.set(restored.id, buildSearchHaystack(restored))
    return { ...restored }
  }

  async function togglePin(id: string): Promise<Clip> {
    if (isTauri()) return tauriInvoke<Clip>('toggle_pin', { id })
    const { clips } = await ensureMocks()
    const clip = clips.find(c => c.id === id)
    if (!clip) throw new Error('Clip not found')
    clip.pinned = !clip.pinned
    clip.updatedAt = Date.now()
    return { ...clip }
  }

  async function setCollection(id: string, collection: string | null): Promise<Clip> {
    if (isTauri()) return tauriInvoke<Clip>('set_collection', { id, collection })
    const { clips } = await ensureMocks()
    const clip = clips.find(c => c.id === id)
    if (!clip) throw new Error('Clip not found')
    const clean = normalizeCollectionPath(collection)
    clip.collection = clean
    if (clean) ensureMockCollections(clips).add(clean)
    clip.updatedAt = Date.now()
    mockSearchHaystack.set(clip.id, buildSearchHaystack(clip))
    return { ...clip }
  }

  async function toggleMcpShared(id: string): Promise<Clip> {
    if (isTauri()) return tauriInvoke<Clip>('toggle_mcp_shared', { id })
    const { clips } = await ensureMocks()
    const clip = clips.find(c => c.id === id)
    if (!clip) throw new Error('Clip not found')
    clip.mcpShared = !clip.mcpShared
    clip.updatedAt = Date.now()
    return { ...clip }
  }

  async function updateClipContent(id: string, content: string): Promise<Clip> {
    if (isTauri()) return tauriInvoke<Clip>('update_clip_content', { id, content })
    const { clips } = await ensureMocks()
    const clip = clips.find(c => c.id === id)
    if (!clip) throw new Error('Clip not found')
    clip.content = content
    clip.htmlContent = null
    clip.preview = content.replace(/\s+/g, ' ').trim().slice(0, 160)
    clip.byteSize = new TextEncoder().encode(content).length
    clip.updatedAt = Date.now()
    mockSearchHaystack.set(clip.id, buildSearchHaystack(clip))
    return { ...clip }
  }

  async function listCollections(): Promise<string[]> {
    if (isTauri()) return tauriInvoke<string[]>('list_collections')
    const { clips } = await ensureMocks()
    return Array.from(ensureMockCollections(clips)).sort((a, b) => a.localeCompare(b, undefined, { sensitivity: 'base' }))
  }

  async function getCollectionOrder(): Promise<string[]> {
    if (isTauri()) return tauriInvoke<string[]>('get_collection_order')
    return [...mockCollectionOrder]
  }

  async function setCollectionOrder(order: string[]): Promise<string[]> {
    if (isTauri()) return tauriInvoke<string[]>('set_collection_order', { order })
    mockCollectionOrder = normalizeCollectionOrder(order)
    return [...mockCollectionOrder]
  }

  async function renameCollection(from: string, to: string): Promise<number> {
    if (isTauri()) return tauriInvoke<number>('rename_collection', { from, to })
    const cleanFrom = normalizeCollectionPath(from)
    const cleanTo = normalizeCollectionPath(to)
    if (!cleanFrom || !cleanTo) throw new Error('Collection name cannot be empty')
    if (cleanFrom === cleanTo) return 0
    if (isDescendantOrSameCollection(cleanFrom, cleanTo)) {
      throw new Error('Cannot move a collection inside its own sub-collection')
    }
    const { clips } = await ensureMocks()
    const collections = ensureMockCollections(clips)
    let updated = 0
    for (const clip of clips) {
      if (clip.collection && isDescendantOrSameCollection(cleanFrom, clip.collection)) {
        clip.collection = rewriteCollectionPrefix(clip.collection, cleanFrom, cleanTo)
        mockSearchHaystack.set(clip.id, buildSearchHaystack(clip))
        updated += 1
      }
    }
    const nextCols = new Set<string>()
    for (const col of collections) {
      if (isDescendantOrSameCollection(cleanFrom, col)) {
        nextCols.add(rewriteCollectionPrefix(col, cleanFrom, cleanTo))
      }
      else {
        nextCols.add(col)
      }
    }
    nextCols.add(cleanTo)
    mockCollections = nextCols
    mockCollectionOrder = normalizeCollectionOrder(
      mockCollectionOrder.map(p => rewriteCollectionPrefix(p, cleanFrom, cleanTo)),
    )
    return updated
  }

  async function deleteCollection(path: string): Promise<number> {
    if (isTauri()) return tauriInvoke<number>('delete_collection', { path })
    const clean = normalizeCollectionPath(path)
    if (!clean) return 0
    const { clips } = await ensureMocks()
    const collections = ensureMockCollections(clips)
    let updated = 0
    for (const clip of clips) {
      if (clip.collection && isDescendantOrSameCollection(clean, clip.collection)) {
        clip.collection = null
        mockSearchHaystack.set(clip.id, buildSearchHaystack(clip))
        updated += 1
      }
    }
    for (const col of Array.from(collections)) {
      if (isDescendantOrSameCollection(clean, col)) {
        collections.delete(col)
      }
    }
    mockCollectionOrder = mockCollectionOrder.filter(p => !isDescendantOrSameCollection(clean, p))
    return updated
  }

  async function listScratchpads(): Promise<Scratchpad[]> {
    if (isTauri()) return tauriInvoke<Scratchpad[]>('list_scratchpads')
    return (await ensureMocks()).scratchpads.map(p => ({ ...p }))
  }

  async function saveScratchpad(
    id: string,
    content: string,
    title?: string | null,
    pinned?: boolean | null,
  ): Promise<Scratchpad> {
    if (isTauri()) {
      return tauriInvoke<Scratchpad>('save_scratchpad', {
        id,
        title: title ?? null,
        content,
        pinned: pinned ?? null,
      })
    }
    const { scratchpads } = await ensureMocks()
    const pad = scratchpads.find(p => p.id === id)
    if (!pad) throw new Error('Scratchpad not found')
    pad.content = content
    if (title && title.trim()) pad.title = title.trim()
    if (pinned != null) pad.pinned = pinned
    pad.updatedAt = Date.now()
    return { ...pad }
  }

  async function createScratchpad(title: string): Promise<Scratchpad> {
    if (isTauri()) return tauriInvoke<Scratchpad>('create_scratchpad', { title })
    const { scratchpads } = await ensureMocks()
    const now = Date.now()
    const pad: Scratchpad = {
      id: `pad-${now}`,
      title: title.trim() || 'Untitled',
      content: '',
      pinned: false,
      createdAt: now,
      updatedAt: now,
    }
    scratchpads.push(pad)
    return { ...pad }
  }

  async function deleteScratchpad(id: string): Promise<boolean> {
    if (isTauri()) return tauriInvoke<boolean>('delete_scratchpad', { id })
    const { scratchpads } = await ensureMocks()
    const idx = scratchpads.findIndex(p => p.id === id)
    if (idx === -1) return false
    scratchpads.splice(idx, 1)
    return true
  }

  async function listMcpClients(): Promise<McpClient[]> {
    if (isTauri()) return tauriInvoke<McpClient[]>('list_mcp_clients')
    return (await ensureMocks()).mcpClients.map(c => ({ ...c }))
  }

  async function setMcpClientApproved(id: string, approved: boolean): Promise<McpClient> {
    if (isTauri()) return tauriInvoke<McpClient>('set_mcp_client_approved', { id, approved })
    const { mcpClients, mcpAuditLog } = await ensureMocks()
    const client = mcpClients.find(c => c.id === id)
    if (!client) throw new Error('MCP client not found')
    client.approved = approved
    mcpAuditLog.unshift({
      id: `audit-${Date.now()}`,
      timestamp: Date.now(),
      clientName: client.name,
      toolName: approved ? 'mcp.client.consent' : 'mcp.client.revoke',
      outcome: 'success',
      clipCount: 0,
      reason: null,
      prevHash: mcpAuditLog[0]?.entryHash ?? '0'.repeat(64),
      entryHash: `mock-hash-${Date.now()}`,
    })
    return { ...client }
  }

  async function setMcpClientPermissions(
    id: string,
    permissions: McpClientPermissions,
  ): Promise<McpClient> {
    if (isTauri()) {
      return tauriInvoke<McpClient>('set_mcp_client_permissions', { id, permissions })
    }
    const { mcpClients, mcpAuditLog } = await ensureMocks()
    const client = mcpClients.find(c => c.id === id)
    if (!client) throw new Error('MCP client not found')
    client.canRead = permissions.canRead
    client.canPush = permissions.canPush
    client.canWriteScratchpad = permissions.canWriteScratchpad
    client.allowedCollections = permissions.allowedCollections?.length
      ? [...permissions.allowedCollections]
      : null
    mcpAuditLog.unshift({
      id: `audit-${Date.now()}`,
      timestamp: Date.now(),
      clientName: client.name,
      toolName: 'mcp.client.permissions',
      outcome: 'success',
      clipCount: 0,
      reason: null,
      prevHash: mcpAuditLog[0]?.entryHash ?? '0'.repeat(64),
      entryHash: `mock-hash-${Date.now()}`,
    })
    return { ...client }
  }

  async function listCollectionRules(): Promise<CollectionRule[]> {
    if (isTauri()) return tauriInvoke<CollectionRule[]>('list_collection_rules')
    if (!mockCollectionRules) mockCollectionRules = []
    return mockCollectionRules.map(r => ({ ...r }))
  }

  async function upsertCollectionRule(rule: CollectionRuleInput): Promise<CollectionRule> {
    if (isTauri()) return tauriInvoke<CollectionRule>('upsert_collection_rule', { rule })
    if (!mockCollectionRules) mockCollectionRules = []
    const id = rule.id?.trim() || `rule-${Date.now()}`
    const existingIdx = mockCollectionRules.findIndex(r => r.id === id)
    const next: CollectionRule = {
      id,
      name: rule.name.trim(),
      enabled: rule.enabled,
      matchSourceApp: rule.matchSourceApp?.trim() || null,
      matchUrlDomain: rule.matchUrlDomain?.trim() || null,
      matchRegex: rule.matchRegex?.trim() || null,
      targetCollection: rule.targetCollection?.trim() || null,
      expireAfterMinutes: rule.expireAfterMinutes && rule.expireAfterMinutes > 0 ? rule.expireAfterMinutes : null,
      createdAt: existingIdx >= 0 ? mockCollectionRules[existingIdx]!.createdAt : Date.now(),
    }
    if (existingIdx >= 0) mockCollectionRules[existingIdx] = next
    else mockCollectionRules.push(next)
    return { ...next }
  }

  async function deleteCollectionRule(id: string): Promise<boolean> {
    if (isTauri()) return tauriInvoke<boolean>('delete_collection_rule', { id })
    if (!mockCollectionRules) return false
    const idx = mockCollectionRules.findIndex(r => r.id === id)
    if (idx < 0) return false
    mockCollectionRules.splice(idx, 1)
    return true
  }

  async function exportEncryptedBackup(
    passphrase: string,
    path?: string | null,
    includeUnpinnedImages = true,
  ): Promise<BackupSummary> {
    if (isTauri()) {
      return tauriInvoke<BackupSummary>('export_encrypted_backup', {
        passphrase,
        path: path ?? null,
        includeUnpinnedImages,
      })
    }
    if (passphrase.length < 6) throw new Error('Passphrase must be at least 6 characters.')
    const { clips, scratchpads } = await ensureMocks()
    const includedClips = includeUnpinnedImages
      ? clips
      : clips.filter(c => c.kind !== 'image' || c.pinned || c.mcpShared || Boolean(c.collection?.trim()))
    return {
      clipCount: includedClips.length,
      imageCount: includedClips.filter(c => c.kind === 'image').length,
      scratchpadCount: scratchpads.length,
      ruleCount: mockCollectionRules?.length ?? 0,
      path: path?.trim() || '~/tote-backup-preview.tote-backup',
      archiveBytes: includeUnpinnedImages ? 184_320 : 28_672,
      durationMs: 95,
    }
  }

  async function importEncryptedBackup(
    path: string,
    passphrase: string,
  ): Promise<BackupSummary> {
    if (isTauri()) {
      return tauriInvoke<BackupSummary>('import_encrypted_backup', { path, passphrase })
    }
    if (!path.trim()) throw new Error('Enter the path to a .tote-backup file.')
    if (passphrase.length < 6) throw new Error('Passphrase must be at least 6 characters.')
    return {
      clipCount: 0,
      imageCount: 0,
      scratchpadCount: 0,
      ruleCount: 0,
      path: path.trim(),
      archiveBytes: 0,
      durationMs: 42,
    }
  }

  async function pickBackupSavePath(currentPath?: string | null): Promise<string | null> {
    if (isTauri()) {
      return tauriInvoke<string | null>('pick_backup_save_path', { currentPath: currentPath ?? null })
    }
    return currentPath?.trim() || '~/tote-backup-preview.tote-backup'
  }

  async function pickBackupOpenPath(currentPath?: string | null): Promise<string | null> {
    if (isTauri()) {
      return tauriInvoke<string | null>('pick_backup_open_path', { currentPath: currentPath ?? null })
    }
    return currentPath?.trim() || '~/tote-backup-preview.tote-backup'
  }

  async function openBackupFolder(path: string): Promise<string> {
    if (isTauri()) {
      return tauriInvoke<string>('open_backup_folder', { path })
    }
    return path.trim()
  }

  async function revealInFileManager(path: string): Promise<string> {
    if (isTauri()) {
      return tauriInvoke<string>('reveal_in_file_manager', { path })
    }
    return path.trim()
  }

  async function listMcpAuditLog(limit = 50): Promise<McpAuditEntry[]> {
    if (isTauri()) return tauriInvoke<McpAuditEntry[]>('list_mcp_audit_log', { limit })
    return (await ensureMocks()).mcpAuditLog.slice(0, limit).map(e => ({ ...e }))
  }

  async function verifyMcpAuditChain(): Promise<boolean> {
    if (isTauri()) return tauriInvoke<boolean>('verify_mcp_audit_chain')
    return true
  }

  async function getMcpSettings(): Promise<McpSettings> {
    if (isTauri()) return tauriInvoke<McpSettings>('get_mcp_settings')
    const { appSettings } = await ensureMocks()
    return {
      allowReadLatest: appSettings.mcpAllowReadLatest,
      dbPath: '~/.local/share/dev.tote.desktop/tote.db',
      binaryPath: 'tote-mcp',
    }
  }

  async function setMcpSettings(allowReadLatest: boolean): Promise<McpSettings> {
    if (isTauri()) return tauriInvoke<McpSettings>('set_mcp_settings', { allowReadLatest })
    const { appSettings } = await ensureMocks()
    appSettings.mcpAllowReadLatest = allowReadLatest
    return getMcpSettings()
  }

  async function getAppSettings(): Promise<AppSettings> {
    if (isTauri()) return tauriInvoke<AppSettings>('get_app_settings')
    return { ...(await ensureMocks()).appSettings }
  }

  async function setAppSettings(settings: AppSettings): Promise<AppSettings> {
    if (isTauri()) return tauriInvoke<AppSettings>('set_app_settings', { settings })
    mockAppSettings = { ...settings }
    return { ...mockAppSettings }
  }

  async function saveActiveBundle(bundle: string): Promise<void> {
    if (isTauri()) return tauriInvoke<void>('save_active_bundle', { bundle })
    mockActiveBundle = bundle.trim() ? bundle : null
  }

  async function createBundleClip(markdown: string): Promise<Clip> {
    if (isTauri()) return tauriInvoke<Clip>('create_bundle_clip', { markdown })
    const content = `${markdown.trim()}\n`
    const now = Date.now()
    const created: Clip = {
      id: `bundle-${now}`,
      kind: 'code',
      content,
      preview: content.split('\n').find(l => l.trim())?.trim().slice(0, 140) || 'Context Bundle',
      language: 'MD',
      imagePath: null,
      width: null,
      height: null,
      byteSize: content.length,
      ocrText: null,
      sourceApp: 'Context Bundle',
      contentHash: `bundle-${now}`,
      pinned: false,
      collection: null,
      mcpShared: false,
      expiresAt: null,
      createdAt: now,
      updatedAt: now,
    }
    const { clips } = await ensureMocks()
    clips.unshift(created)
    mockSearchHaystack.set(created.id, buildSearchHaystack(created))
    return { ...created }
  }

  async function createGeneratedClip(markdown: string, sourceApp: string): Promise<Clip> {
    if (isTauri()) return tauriInvoke<Clip>('create_generated_clip', { markdown, sourceApp })
    const content = `${markdown.trim()}\n`
    const now = Date.now()
    const created: Clip = {
      id: `ai-${now}`,
      kind: 'code',
      content,
      preview: content.split('\n').find(l => l.trim())?.trim().slice(0, 140) || sourceApp,
      language: 'MD',
      imagePath: null,
      width: null,
      height: null,
      byteSize: content.length,
      ocrText: null,
      sourceApp,
      contentHash: `ai-${now}`,
      pinned: false,
      collection: null,
      mcpShared: false,
      expiresAt: null,
      createdAt: now,
      updatedAt: now,
    }
    const { clips } = await ensureMocks()
    clips.unshift(created)
    mockSearchHaystack.set(created.id, buildSearchHaystack(created))
    return { ...created }
  }

  async function getActiveBundle(): Promise<string | null> {
    if (isTauri()) return tauriInvoke<string | null>('get_active_bundle')
    return mockActiveBundle
  }

  async function runClipOcr(clipId: string): Promise<Clip> {
    if (isTauri()) return tauriInvoke<Clip>('run_clip_ocr', { clipId })
    const { clips } = await ensureMocks()
    const clip = clips.find(c => c.id === clipId)
    if (!clip) throw new Error('Clip not found')
    if (clip.kind !== 'image') throw new Error('OCR is only supported for image clips')
    clip.ocrText = clip.ocrText || 'Sample OCR output (browser preview mode).'
    clip.updatedAt = Date.now()
    mockSearchHaystack.set(clip.id, buildSearchHaystack(clip))
    return { ...clip }
  }

  async function getOcrStatus(): Promise<OcrStatus> {
    if (isTauri()) return tauriInvoke<OcrStatus>('get_ocr_status')
    return {
      available: false,
      status: 'model_not_installed',
      engine: null,
      modelDir: '~/.local/share/tote/models/pp-ocrv5',
      onnxModelsPresent: false,
      tesseractAvailable: false,
      hint: 'Offline OCR runs in the desktop app with PP-OCRv5 ONNX models or tesseract installed.',
    }
  }

  async function fetchUrlPreview(url: string): Promise<UrlPreview> {
    if (isTauri()) return tauriInvoke<UrlPreview>('fetch_url_preview', { url })
    let domain = ''
    try {
      domain = new URL(url.trim()).hostname.replace(/^www\./, '')
    }
    catch {
      domain = ''
    }
    return {
      url: url.trim(),
      domain,
      title: null,
      description: null,
      siteName: null,
      skippedReason: 'Preview metadata loads in the desktop app.',
    }
  }

  async function readClipImageBytes(clipId: string, original = false): Promise<Uint8Array | null> {
    if (!isTauri()) return null
    const raw = await tauriInvoke<ArrayBuffer | number[]>('read_clip_image_bytes', { clipId, original })
    return new Uint8Array(raw)
  }

  async function saveAnnotatedImage(params: {
    clipId: string
    pngBytes: Uint8Array
    width: number
    height: number
    copyToClipboard: boolean
    pasteAfter: boolean
    annotationsJson?: string | null
    saveAsNewClip?: boolean
    flattenPermanently?: boolean
  }): Promise<Clip> {
    if (isTauri()) {
      return tauriInvoke<Clip>('save_annotated_image', {
        clipId: params.clipId,
        pngBytes: Array.from(params.pngBytes),
        width: params.width,
        height: params.height,
        copyToClipboard: params.copyToClipboard,
        pasteAfter: params.pasteAfter,
        annotationsJson: params.annotationsJson ?? null,
        saveAsNewClip: params.saveAsNewClip ?? false,
        flattenPermanently: params.flattenPermanently ?? false,
      })
    }
    const { clips } = await ensureMocks()
    const clip = clips.find(c => c.id === params.clipId)
    if (!clip) throw new Error('Clip not found')
    const blob = new Blob([new Uint8Array(params.pngBytes)], { type: 'image/png' })
    const nextUrl = URL.createObjectURL(blob)
    if (params.saveAsNewClip) {
      const created: Clip = {
        ...clip,
        id: `img-copy-${Date.now()}`,
        imagePath: nextUrl,
        originalImagePath: null,
        annotationsJson: null,
        width: params.width,
        height: params.height,
        byteSize: params.pngBytes.byteLength,
        createdAt: Date.now(),
        updatedAt: Date.now(),
      }
      clips.unshift(created)
      return { ...created }
    }
    if (params.flattenPermanently) {
      clip.originalImagePath = null
      clip.annotationsJson = null
    }
    else {
      clip.originalImagePath = clip.originalImagePath ?? clip.imagePath
      clip.annotationsJson = params.annotationsJson ?? null
    }
    clip.imagePath = nextUrl
    clip.width = params.width
    clip.height = params.height
    clip.byteSize = params.pngBytes.byteLength
    clip.updatedAt = Date.now()
    return { ...clip }
  }

  async function revertClipImage(clipId: string): Promise<Clip> {
    if (isTauri()) {
      return tauriInvoke<Clip>('revert_clip_image', { clipId })
    }
    const { clips } = await ensureMocks()
    const clip = clips.find(c => c.id === clipId)
    if (!clip || !clip.originalImagePath) throw new Error('Clip has no saved original image')
    clip.imagePath = clip.originalImagePath
    clip.originalImagePath = null
    clip.annotationsJson = null
    clip.updatedAt = Date.now()
    return { ...clip }
  }

  async function copyImageBytes(pngBytes: Uint8Array): Promise<void> {
    if (isTauri()) {
      await tauriInvokeRaw<void>('copy_image_bytes', pngBytes)
      return
    }
    if (typeof navigator !== 'undefined' && navigator.clipboard && 'write' in navigator.clipboard && typeof ClipboardItem !== 'undefined') {
      const blob = new Blob([new Uint8Array(pngBytes)], { type: 'image/png' })
      await navigator.clipboard.write([new ClipboardItem({ 'image/png': blob })])
    }
  }

  async function saveExportedImageFile(params: {
    bytes: Uint8Array
    extension: 'png' | 'webp' | 'jpg'
    suggestedName?: string
  }): Promise<string | null> {
    if (isTauri()) {
      const headers: Record<string, string> = { 'x-tote-ext': params.extension }
      if (params.suggestedName) {
        headers['x-tote-name'] = params.suggestedName.replace(/[^\x20-\x7E]/g, '')
      }
      return tauriInvokeRaw<string | null>('save_exported_image_file', params.bytes, headers)
    }
    const mime = params.extension === 'webp' ? 'image/webp' : params.extension === 'jpg' ? 'image/jpeg' : 'image/png'
    const blob = new Blob([new Uint8Array(params.bytes)], { type: mime })
    const url = URL.createObjectURL(blob)
    const a = document.createElement('a')
    a.href = url
    a.download = `${params.suggestedName || 'tote-screenshot'}.${params.extension}`
    a.click()
    setTimeout(() => URL.revokeObjectURL(url), 1000)
    return a.download
  }

  async function openExternalUrl(url: string): Promise<void> {
    const trimmed = url.trim()
    if (!/^https?:\/\//i.test(trimmed)) return
    if (isTauri()) {
      await tauriInvoke<void>('open_external_url', { url: trimmed })
      return
    }
    window.open(trimmed, '_blank', 'noopener,noreferrer')
  }

  async function setWindowMode(docked: boolean): Promise<boolean> {
    if (isTauri()) return tauriInvoke<boolean>('set_window_mode', { docked })
    mockDocked = docked
    return mockDocked
  }

  async function hideWindow(): Promise<void> {
    if (isTauri()) return tauriInvoke<void>('hide_window')
  }

  async function setEditorExpanded(expanded: boolean): Promise<void> {
    if (isTauri()) return tauriInvoke<void>('set_editor_expanded', { expanded })
  }

  async function onClipAdded(handler: (clip: Clip) => void): Promise<() => void> {
    if (!isTauri()) return () => {}
    const { listen } = await loadTauriEvent()
    return listen<Clip>('tote://clip-added', event => handler(event.payload))
  }

  async function onWindowShown(handler: (payload?: { targetApp?: string | null }) => void): Promise<() => void> {
    if (!isTauri()) return () => {}
    const { listen } = await loadTauriEvent()
    return listen<{ targetApp?: string | null } | null>('tote://window-shown', (event) => {
      const payload = event.payload
      if (payload && typeof payload === 'object') {
        handler(payload)
      }
      else {
        handler(undefined)
      }
    })
  }

  async function onWindowModeChanged(handler: (docked: boolean) => void): Promise<() => void> {
    if (!isTauri()) return () => {}
    const { listen } = await loadTauriEvent()
    return listen<{ mode?: 'docked' | 'floating' } | boolean>('tote://window-mode-changed', (event) => {
      const payload = event.payload
      if (typeof payload === 'boolean') {
        handler(payload)
      }
      else if (payload && typeof payload === 'object' && typeof payload.mode === 'string') {
        handler(payload.mode === 'docked')
      }
    })
  }

  async function onMcpUpdated(handler: () => void): Promise<() => void> {
    if (!isTauri()) return () => {}
    const { listen } = await loadTauriEvent()
    return listen<unknown>('tote://mcp-updated', () => handler())
  }

  async function detectLanguage(content: string): Promise<string | null> {
    if (!isTauri()) return null
    const { invoke } = await loadTauriCore()
    return invoke<string | null>('detect_language', { content })
  }

  async function getDiagnosticLog(maxLines = 200): Promise<string> {
    if (!isTauri()) {
      return `Tote Diagnostics\nRuntime: browser preview\n\n--- Recent logs (last ${maxLines} lines) ---\n(browser preview has no local log file)\n`
    }
    const { invoke } = await loadTauriCore()
    return invoke<string>('get_diagnostic_log', { maxLines })
  }

  async function openLogsFolder(): Promise<string> {
    if (!isTauri()) {
      return ''
    }
    const { invoke } = await loadTauriCore()
    return invoke<string>('open_logs_folder')
  }

  async function installAppUpdate(): Promise<InstallUpdateResult> {
    if (isTauri()) return tauriInvoke<InstallUpdateResult>('install_app_update')
    throw new Error('In-app updates are only available in the Windows desktop app.')
  }

  async function onUpdateProgress(handler: (event: UpdateProgressEvent) => void): Promise<() => void> {
    if (!isTauri()) return () => {}
    const { listen } = await loadTauriEvent()
    return listen<UpdateProgressEvent>('tote://update-progress', event => handler(event.payload))
  }

  return {
    getHealth,
    listClips,
    searchClips,
    listClipSummaries,
    searchClipSummaries,
    getClip,
    pasteClip,
    deleteClip,
    cleanupOrphanedImage,
    restoreClip,
    togglePin,
    setCollection,
    toggleMcpShared,
    updateClipContent,
    listCollections,
    getCollectionOrder,
    setCollectionOrder,
    renameCollection,
    deleteCollection,
    listScratchpads,
    saveScratchpad,
    createScratchpad,
    deleteScratchpad,
    listMcpClients,
    setMcpClientApproved,
    setMcpClientPermissions,
    listMcpAuditLog,
    verifyMcpAuditChain,
    getMcpSettings,
    setMcpSettings,
    listCollectionRules,
    upsertCollectionRule,
    deleteCollectionRule,
    exportEncryptedBackup,
    importEncryptedBackup,
    pickBackupSavePath,
    pickBackupOpenPath,
    openBackupFolder,
    revealInFileManager,
    getAppSettings,
    setAppSettings,
    saveActiveBundle,
    createBundleClip,
    createGeneratedClip,
    getActiveBundle,
    runClipOcr,
    readClipImageBytes,
    saveAnnotatedImage,
    revertClipImage,
    copyImageBytes,
    saveExportedImageFile,
    getOcrStatus,
    fetchUrlPreview,
    openExternalUrl,
    setWindowMode,
    hideWindow,
    setEditorExpanded,
    detectLanguage,
    getDiagnosticLog,
    openLogsFolder,
    installAppUpdate,
    onClipAdded,
    onWindowShown,
    onWindowModeChanged,
    onMcpUpdated,
    onUpdateProgress,
  }
}

export type ToteBridge = ReturnType<typeof useToteBridge>
