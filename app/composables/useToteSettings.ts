import type { Ref } from 'vue'
import type {
  AiActionId,
  AppSettings,
  Clip,
  ClipSortOrder,
  HealthStatus,
  McpAuditEntry,
  McpClient,
  McpSettings,
} from '~/types/tote'
import type { AiActionInput } from '~/utils/aiActions'
import { DEFAULT_APP_SETTINGS, isAiConfigured } from '~/utils/aiConfig'
import { recordMcpAudit } from '~/utils/audit'
import { formatUserError } from '~/utils/format'
import { logClientError } from '~/utils/logger'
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
  const allMcpSharedClips = ref<Clip[]>([])
  const allAgentClips = ref<Clip[]>([])
  const mcpClients = ref<McpClient[]>([])
  const mcpAuditLog = ref<McpAuditEntry[]>([])
  const mcpAuditChainValid = ref(true)
  const mcpSettings = ref<McpSettings>({
    allowReadLatest: false,
    dbPath: '',
    binaryPath: 'tote-mcp',
  })
  const appSettings = ref<AppSettings>({ ...DEFAULT_APP_SETTINGS })
  const settingsOpen = ref(false)
  const helpOpen = ref(false)
  const settingsError = ref<string | null>(null)
  const aiRunning = ref(false)
  let togglingDocked = false

  const aiConfigured = computed(() => isAiConfigured(appSettings.value))
  const historyLimit = computed(() => appSettings.value.historyLimit)
  const clipSortOrder = computed<ClipSortOrder>(() => appSettings.value.clipSortOrder)
  const showShortcutBar = computed(() => appSettings.value.showShortcutBar)

  async function refreshMcpData() {
    try {
      const [shared, agent, clients, auditLog, chainValid, settings] = await Promise.all([
        bridge.listClips({ mcpShared: true, limit: 100 }),
        bridge.listClips({ sourceApp: 'MCP Agent', limit: 50 }),
        bridge.listMcpClients(),
        bridge.listMcpAuditLog(50),
        bridge.verifyMcpAuditChain(),
        bridge.getMcpSettings(),
      ])
      allMcpSharedClips.value = shared
      allAgentClips.value = agent
      mcpClients.value = clients
      mcpAuditLog.value = auditLog
      mcpAuditChainValid.value = chainValid
      mcpSettings.value = settings
      appSettings.value.mcpAllowReadLatest = settings.allowReadLatest
    }
    catch {
      // Non-fatal metadata fetch.
    }
  }

  async function toggleDocked() {
    if (togglingDocked) return
    togglingDocked = true
    try {
      docked.value = await bridge.setWindowMode(!docked.value)
      toast.add({
        title: docked.value ? 'Window pinned open' : 'Auto-hide on',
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

  async function setMcpAllowReadLatest(allow: boolean) {
    try {
      const next = await bridge.setMcpSettings(allow)
      mcpSettings.value = next
      appSettings.value.mcpAllowReadLatest = next.allowReadLatest
      toast.add({
        title: allow ? 'Agents can now read your latest clip' : 'Agents can no longer read your latest clip',
      })
    }
    catch (err) {
      toast.add({
        title: 'Could not update MCP setting',
        description: formatUserError(err, 'Try again in a moment.'),
        color: 'error',
      })
    }
  }

  async function saveAppSettings(next: AppSettings, opts?: { silent?: boolean }): Promise<boolean> {
    settingsError.value = null
    const prevHistoryLimit = appSettings.value.historyLimit
    const prevSortOrder = appSettings.value.clipSortOrder
    try {
      const saved = await bridge.setAppSettings(next)
      appSettings.value = saved
      mcpSettings.value = {
        ...mcpSettings.value,
        allowReadLatest: saved.mcpAllowReadLatest,
      }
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
    if (appSettings.value.clipSortOrder === order) return
    const prev = appSettings.value
    const next: AppSettings = { ...prev, clipSortOrder: order }
    appSettings.value = next
    onClipSortOrderChanged?.()
    try {
      const saved = await bridge.setAppSettings(next)
      appSettings.value = saved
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
    if (appSettings.value.showShortcutBar === visible) return
    const prev = appSettings.value
    const next: AppSettings = { ...prev, showShortcutBar: visible }
    appSettings.value = next
    try {
      const saved = await bridge.setAppSettings(next)
      appSettings.value = saved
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

  async function runAiAction(actionId: AiActionId, input: AiActionInput): Promise<string | null> {
    if (!aiConfigured.value) {
      toast.add({ title: 'AI is not configured', description: 'Add a provider and API key in Settings.' })
      return null
    }
    if (aiRunning.value) return null
    aiRunning.value = true
    try {
      const { runAiAction: executeAiAction } = await import('~/utils/aiActions')
      const result = await executeAiAction(actionId, input, { ...appSettings.value })
      return result.output
    }
    catch (err) {
      toast.add({
        title: 'AI action failed',
        description: formatUserError(err, 'Check your API key, model, and connection in Settings.'),
        color: 'error',
      })
      return null
    }
    finally {
      aiRunning.value = false
    }
  }

  return {
    allMcpSharedClips,
    allAgentClips,
    mcpClients,
    mcpAuditLog,
    mcpAuditChainValid,
    mcpSettings,
    appSettings,
    historyLimit,
    clipSortOrder,
    showShortcutBar,
    settingsOpen,
    helpOpen,
    settingsError,
    aiConfigured,
    aiRunning,
    refreshMcpData,
    setMcpClientApproved,
    setMcpAllowReadLatest,
    saveAppSettings,
    setClipSortOrder,
    setShowShortcutBar,
    toggleDocked,
    hideWindow,
    runAiAction,
  }
}
