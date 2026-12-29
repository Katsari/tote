import { computed, ref, shallowRef, type Ref } from 'vue'
import type {
  AiActionId,
  AppSettings,
  Clip,
  ClipSortOrder,
  CollectionRule,
  CollectionRuleInput,
  HealthStatus,
  McpAuditEntry,
  McpClient,
  McpClientPermissions,
  McpSettings,
  SettingsSection,
  UpdateCheckResult,
} from '~/types/tote'
import type { AiActionInput, RunAiActionOptions } from '~/utils/aiActions'
import { DEFAULT_APP_SETTINGS, isAiConfigured } from '~/utils/aiConfig'
import { recordMcpAudit } from '~/utils/audit'
import { formatUserError } from '~/utils/format'
import { logClientError } from '~/utils/logger'
import {
  checkForUpdates,
  dismissUpdateVersion,
  getAutoUpdateCheckEnabled,
  markUpdateChecked,
  setAutoUpdateCheckEnabled,
  shouldNotifyUpdate,
  shouldRunAutoUpdateCheck,
  UPDATE_CHECK_DELAY_MS,
} from '~/utils/updates'
import type { ToteBridge } from '~/composables/useToteBridge'

export interface UseToteSettingsDeps {
  bridge: ToteBridge
  toast: ReturnType<typeof useToast>
  docked: Ref<boolean>
  health: Ref<HealthStatus | null>
  onHistoryLimitChanged?: () => void
  onClipSortOrderChanged?: () => void
}

export function useToteSettings({
  bridge,
  toast,
  docked,
  health,
  onHistoryLimitChanged,
  onClipSortOrderChanged,
}: UseToteSettingsDeps) {
  const allMcpSharedClips = shallowRef<Clip[]>([])
  const allAgentClips = shallowRef<Clip[]>([])
  const mcpClients = shallowRef<McpClient[]>([])
  const mcpAuditLog = shallowRef<McpAuditEntry[]>([])
  const mcpAuditLimit = ref(50)
  const mcpAuditChainValid = ref(true)
  const mcpSettings = ref<McpSettings>({
    allowReadLatest: false,
    dbPath: '',
    binaryPath: 'tote-mcp',
  })
  const collectionRules = ref<CollectionRule[]>([])
  const appSettings = ref<AppSettings>({ ...DEFAULT_APP_SETTINGS })
  const settingsLoaded = ref(false)
  const settingsOpen = ref(false)
  const settingsSection = ref<SettingsSection>('general')
  const helpOpen = ref(false)
  const latestUpdate = ref<UpdateCheckResult | null>(null)
  const autoUpdateCheck = ref<boolean>(getAutoUpdateCheckEnabled())
  let loadSettingsPromise: Promise<AppSettings | null> | null = null
  let settingsVersion = 0

  function applyLoadedAppSettings(loaded: AppSettings) {
    appSettings.value = loaded
    mcpSettings.value = {
      ...mcpSettings.value,
      allowReadLatest: loaded.mcpAllowReadLatest,
    }
    settingsLoaded.value = true
  }

  async function refreshAppSettings(): Promise<AppSettings | null> {
    if (loadSettingsPromise) return loadSettingsPromise
    const startVersion = settingsVersion
    loadSettingsPromise = (async () => {
      try {
        const loaded = await bridge.getAppSettings()
        if (settingsVersion === startVersion) {
          applyLoadedAppSettings(loaded)
        }
        return appSettings.value
      }
      catch {
        return null
      }
      finally {
        loadSettingsPromise = null
      }
    })()
    return loadSettingsPromise
  }

  function openSettings(section: SettingsSection = 'general') {
    settingsSection.value = section
    settingsOpen.value = true
  }
  const settingsError = ref<string | null>(null)
  const aiRunning = ref(false)
  let activeAiRequests = 0
  let togglingDocked = false
  let seenAgentClipIds: Set<string> | null = null
  let verifiedAuditHeadId: string | null | undefined
  let autoUpdateTimer: ReturnType<typeof setTimeout> | null = null
  let checkingAutoUpdate = false
  let disposed = false

  function clearAutoUpdateTimer() {
    if (autoUpdateTimer) {
      clearTimeout(autoUpdateTimer)
      autoUpdateTimer = null
    }
  }

  function setAutoUpdateCheck(enabled: boolean) {
    autoUpdateCheck.value = enabled
    setAutoUpdateCheckEnabled(enabled)
    if (!enabled) {
      clearAutoUpdateTimer()
    }
  }

  function showUpdateAvailableToast(result: UpdateCheckResult) {
    const version = result.latestVersion
    toast.add({
      id: 'tote-update-available',
      title: `Tote v${version} is available`,
      duration: 0,
      close: true,
      progress: false,
      onEscapeKeyDown: (event: KeyboardEvent) => {
        event.preventDefault()
      },
      'onUpdate:open': (open: boolean) => {
        if (!open) dismissUpdateVersion(version)
      },
      actions: [
        {
          label: 'Update',
          color: 'primary',
          variant: 'soft',
          onClick: () => {
            dismissUpdateVersion(version)
            openSettings('about')
          },
        },
      ],
    })
  }

  function scheduleAutoUpdateCheck(currentVersion: string, delayMs = UPDATE_CHECK_DELAY_MS) {
    if (disposed || !currentVersion) return
    if (health.value?.displayServer === 'browser') return
    if (autoUpdateTimer || checkingAutoUpdate) return
    if (!autoUpdateCheck.value || !shouldRunAutoUpdateCheck()) return

    autoUpdateTimer = setTimeout(async () => {
      autoUpdateTimer = null
      if (disposed || checkingAutoUpdate || !autoUpdateCheck.value || !shouldRunAutoUpdateCheck()) return
      checkingAutoUpdate = true
      try {
        const result = await checkForUpdates(currentVersion)
        if (disposed) return
        markUpdateChecked()
        latestUpdate.value = result
        if (shouldNotifyUpdate(result)) {
          showUpdateAvailableToast(result)
        }
      }
      catch {
        // Silent background check; try again on a later open or launch.
      }
      finally {
        checkingAutoUpdate = false
      }
    }, delayMs)
  }

  function dispose() {
    disposed = true
    clearAutoUpdateTimer()
  }

  const aiConfigured = computed(() => isAiConfigured(appSettings.value))
  const historyLimit = computed(() => appSettings.value.historyLimit)
  const clipSortOrder = computed<ClipSortOrder>(() => appSettings.value.clipSortOrder)
  const showShortcutBar = computed(() => appSettings.value.showShortcutBar)
  const pendingMcpClientsCount = computed(() => mcpClients.value.filter(c => !c.approved).length)

  async function refreshMcpClients() {
    try {
      mcpClients.value = await bridge.listMcpClients()
    }
    catch {
      // Non-fatal metadata fetch.
    }
  }

  async function refreshMcpData(options: {
    notifyNewAgentClips?: boolean
    verifyChain?: boolean
    auditLimit?: number
  } = {}) {
    try {
      const targetAuditLimit = options.auditLimit ?? mcpAuditLimit.value
      const [shared, agent, clients, auditLog, settings] = await Promise.all([
        bridge.listClipSummaries({ mcpShared: true, limit: 100 }),
        bridge.listClipSummaries({ sourceApp: 'MCP Agent', limit: 50 }),
        bridge.listMcpClients(),
        bridge.listMcpAuditLog(targetAuditLimit),
        bridge.getMcpSettings(),
      ])
      if (options.notifyNewAgentClips && seenAgentClipIds) {
        const newest = agent.find(clip => !seenAgentClipIds!.has(clip.id))
        if (newest) {
          toast.add({
            title: 'Agent pushed a clip',
            description: newest.preview,
          })
        }
      }
      seenAgentClipIds = new Set(agent.map(c => c.id))
      allMcpSharedClips.value = shared
      allAgentClips.value = agent
      mcpClients.value = clients
      mcpAuditLog.value = auditLog
      mcpSettings.value = settings
      appSettings.value.mcpAllowReadLatest = settings.allowReadLatest

      // Only walk the full SHA-256 audit chain when explicitly requested or when the latest entry changed.
      const headId = auditLog[0]?.id ?? null
      if (options.verifyChain || verifiedAuditHeadId !== headId) {
        const valid = await bridge.verifyMcpAuditChain()
        mcpAuditChainValid.value = valid
        verifiedAuditHeadId = headId
      }
    }
    catch {
      // Non-fatal metadata fetch.
    }
  }

  async function loadOlderMcpAuditLog() {
    const nextLimit = Math.min(mcpAuditLimit.value + 150, 500)
    mcpAuditLimit.value = nextLimit
    await refreshMcpData({ auditLimit: nextLimit })
  }

  async function refreshCollectionRules() {
    try {
      collectionRules.value = await bridge.listCollectionRules()
    }
    catch {}
  }

  async function toggleDocked() {
    if (togglingDocked) return
    togglingDocked = true
    try {
      docked.value = await bridge.setWindowMode(!docked.value)
      toast.add({
        title: docked.value ? 'Keep open on' : 'Auto-hide on',
        description: docked.value ? 'Stays open when you click away.' : 'Hides when you click away.',
      })
    }
    catch (err) {
      logClientError('window.mode', err, { targetDocked: !docked.value })
      toast.add({
        title: 'Could not change window mode',
        description: formatUserError(err, 'Try again or use the tray menu.'),
        color: 'error',
      })
    }
    finally {
      togglingDocked = false
    }
  }

  async function hideWindow() {
    await bridge.hideWindow()
  }

  async function setMcpClientApproved(id: string, approved: boolean) {
    try {
      const updated = await bridge.setMcpClientApproved(id, approved)
      mcpClients.value = mcpClients.value.map(c => (c.id === id ? updated : c))
      recordMcpAudit({
        action: approved ? 'mcp.client.consent' : 'mcp.client.revoke',
        actor: { id: 'local-user', type: 'user' },
        target: { type: 'mcp_client', id: updated.id },
        outcome: 'success',
      })
      toast.add({ title: approved ? `Approved ${updated.name}` : `Revoked ${updated.name}` })
      void refreshMcpData()
    }
    catch (err) {
      toast.add({
        title: 'Could not update client approval',
        description: formatUserError(err, 'Try again in a moment.'),
        color: 'error',
      })
    }
  }

  async function saveAppSettings(next: AppSettings, opts?: { silent?: boolean }): Promise<boolean> {
    if (!settingsLoaded.value) {
      const loaded = await refreshAppSettings()
      if (!loaded) {
        const msg = 'Settings have not finished loading yet. Try again in a moment.'
        settingsError.value = msg
        if (!opts?.silent) {
          toast.add({ title: 'Could not save settings', description: msg, color: 'error' })
        }
        return false
      }
    }
    settingsError.value = null
    settingsVersion += 1
    const prevHistoryLimit = appSettings.value.historyLimit
    const prevSortOrder = appSettings.value.clipSortOrder
    try {
      const saved = await bridge.setAppSettings(next)
      applyLoadedAppSettings(saved)
      if (saved.historyLimit > 0 && (prevHistoryLimit === 0 || saved.historyLimit < prevHistoryLimit)) {
        onHistoryLimitChanged?.()
      }
      if (saved.clipSortOrder !== prevSortOrder) {
        onClipSortOrderChanged?.()
      }
      const nextHealth = await bridge.getHealth().catch(() => null)
      if (nextHealth) health.value = nextHealth
      if (!opts?.silent) {
        toast.add({ title: 'Settings saved' })
      }
      return true
    }
    catch (err) {
      const msg = formatUserError(err, 'Check your shortcut or AI settings and try again.')
      settingsError.value = msg
      const nextHealth = await bridge.getHealth().catch(() => null)
      if (nextHealth) health.value = nextHealth
      toast.add({ title: 'Could not save settings', description: msg, color: 'error' })
      return false
    }
  }

  async function setClipSortOrder(order: ClipSortOrder): Promise<void> {
    if (!settingsLoaded.value) {
      const loaded = await refreshAppSettings()
      if (!loaded) return
    }
    if (appSettings.value.clipSortOrder === order) return
    settingsVersion += 1
    const prev = appSettings.value
    const next: AppSettings = { ...prev, clipSortOrder: order }
    appSettings.value = next
    onClipSortOrderChanged?.()
    try {
      const saved = await bridge.setAppSettings(next)
      applyLoadedAppSettings(saved)
    }
    catch (err) {
      appSettings.value = prev
      onClipSortOrderChanged?.()
      toast.add({
        title: 'Could not update clip order',
        description: formatUserError(err, 'Try again in a moment.'),
        color: 'error',
      })
    }
  }

  async function setShowShortcutBar(visible: boolean): Promise<void> {
    if (!settingsLoaded.value) {
      const loaded = await refreshAppSettings()
      if (!loaded) return
    }
    if (appSettings.value.showShortcutBar === visible) return
    settingsVersion += 1
    const prev = appSettings.value
    const next: AppSettings = { ...prev, showShortcutBar: visible }
    appSettings.value = next
    try {
      const saved = await bridge.setAppSettings(next)
      applyLoadedAppSettings(saved)
      if (!visible) {
        toast.add({
          title: 'Shortcut bar hidden',
          description: 'Re-enable anytime in Settings.',
        })
      }
    }
    catch (err) {
      appSettings.value = prev
      toast.add({
        title: 'Could not update shortcut bar',
        description: formatUserError(err, 'Try again in a moment.'),
        color: 'error',
      })
    }
  }

  async function setMcpClientPermissions(id: string, permissions: McpClientPermissions) {
    try {
      const updated = await bridge.setMcpClientPermissions(id, permissions)
      mcpClients.value = mcpClients.value.map(c => (c.id === id ? updated : c))
      toast.add({ title: 'Permissions updated' })
      void refreshMcpData()
    }
    catch (err) {
      toast.add({
        title: 'Could not update client permissions',
        description: formatUserError(err, 'Try again in a moment.'),
        color: 'error',
      })
    }
  }

  async function saveCollectionRule(input: CollectionRuleInput): Promise<CollectionRule | null> {
    try {
      const saved = await bridge.upsertCollectionRule(input)
      await refreshCollectionRules()
      toast.add({ title: 'Rule saved' })
      return saved
    }
    catch (err) {
      toast.add({
        title: 'Could not save rule',
        description: formatUserError(err, 'Check the rule fields and try again.'),
        color: 'error',
      })
      return null
    }
  }

  async function deleteCollectionRule(id: string) {
    try {
      await bridge.deleteCollectionRule(id)
      collectionRules.value = collectionRules.value.filter(r => r.id !== id)
      toast.add({ title: 'Rule deleted' })
    }
    catch (err) {
      toast.add({
        title: 'Could not delete rule',
        description: formatUserError(err, 'Try again in a moment.'),
        color: 'error',
      })
    }
  }

  async function runAiAction(
    actionId: AiActionId,
    input: AiActionInput,
    options: Pick<RunAiActionOptions, 'signal' | 'onChunk'> & { silentError?: boolean } = {},
  ): Promise<string | null> {
    if (!aiConfigured.value) {
      toast.add({ title: 'AI is not configured', description: 'Choose a provider in Settings (API key or local Ollama).' })
      return null
    }
    if (!options.signal && aiRunning.value) return null
    activeAiRequests += 1
    aiRunning.value = true
    try {
      const { runAiAction: executeAiAction } = await import('~/utils/aiActions')
      const result = await executeAiAction(actionId, input, { ...appSettings.value }, {
        signal: options.signal,
        onChunk: options.onChunk,
      })
      return result.output
    }
    catch (err) {
      if (!options.silentError) {
        toast.add({
          title: 'AI action failed',
          description: formatUserError(err, 'Check your API key, model, and connection in Settings.'),
          color: 'error',
        })
      }
      if (options.silentError) throw err
      return null
    }
    finally {
      activeAiRequests = Math.max(0, activeAiRequests - 1)
      aiRunning.value = activeAiRequests > 0
    }
  }

  return {
    allMcpSharedClips,
    allAgentClips,
    mcpClients,
    pendingMcpClientsCount,
    mcpAuditLog,
    mcpAuditLimit,
    mcpAuditChainValid,
    mcpSettings,
    collectionRules,
    appSettings,
    settingsLoaded,
    applyLoadedAppSettings,
    refreshAppSettings,
    historyLimit,
    clipSortOrder,
    showShortcutBar,
    settingsOpen,
    settingsSection,
    openSettings,
    helpOpen,
    latestUpdate,
    autoUpdateCheck,
    setAutoUpdateCheck,
    scheduleAutoUpdateCheck,
    settingsError,
    aiConfigured,
    aiRunning,
    refreshMcpClients,
    refreshMcpData,
    loadOlderMcpAuditLog,
    refreshCollectionRules,
    setMcpClientApproved,
    setMcpClientPermissions,
    saveCollectionRule,
    deleteCollectionRule,
    saveAppSettings,
    setClipSortOrder,
    setShowShortcutBar,
    toggleDocked,
    hideWindow,
    runAiAction,
    dispose,
  }
}
