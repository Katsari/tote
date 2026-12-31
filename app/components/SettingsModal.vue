<script setup lang="ts">
import type { TabsItem } from '@nuxt/ui'
import type { AiProvider, AiReasoningEffort, BackupSummary, ClipSortOrder, CollectionRule, SettingsSection, UpdateCheckResult, UpdateProgressEvent } from '~/types/tote'
import { isTauri, useToteBridge, writeSystemClipboard } from '~/composables/useToteBridge'
import { useSettingsDraft } from '~/composables/useSettingsDraft'
import {
  activeModifiersFromKeyboardEvent,
  formatBackupResultMeta,
  formatBytes,
  formatShortcutKeyCap,
  formatShortcutLabel,
  formatUserError,
  isSuperKeyEvent,
  shortcutFromKeyboardEvent,
  splitShortcutKeys,
} from '~/utils/format'
import {
  AI_PROVIDER_DEFAULTS,
  AI_REASONING_EFFORTS,
  AI_TRANSLATE_LANGUAGES,
  DEFAULT_AI_EFFORT_COMPLEX,
  DEFAULT_AI_EFFORT_QUICK,
  DEFAULT_AI_TRANSLATE_TARGET,
  DEFAULT_GLOBAL_SHORTCUT,
  GLOBAL_SHORTCUT_PRESETS,
  normalizeReasoningEffort,
  resolveProviderChange,
} from '~/utils/aiConfig'
import { checkForUpdates, GITHUB_RELEASES_URL, markUpdateChecked } from '~/utils/updates'

const OMARCHY_LUA_SNIPPET = [
  '-- ~/.config/hypr/bindings.lua',
  'o.bind("SUPER + ALT + V", "Tote", "tote --toggle")',
  '',
  '-- ~/.config/hypr/autostart.lua',
  'o.launch_on_start("tote --hidden")',
  '',
  '-- ~/.config/hypr/hyprland.lua',
  'o.window("tote", { float = true, center = true })',
].join('\n')

const HYPRLAND_CONF_SNIPPET = [
  '# ~/.config/hypr/bindings.conf (or hyprland.conf)',
  'exec-once = tote --hidden',
  'bindd = SUPER ALT, V, Tote, exec, tote --toggle',
  'windowrule = float on, move onscreen cursor -120 -142, match:class ^(tote|Tote)$',
].join('\n')

const waylandSnippetFormat = ref<'omarchy-lua' | 'hyprland-conf'>('omarchy-lua')
const activeWaylandSnippet = computed(() =>
  waylandSnippetFormat.value === 'omarchy-lua' ? OMARCHY_LUA_SNIPPET : HYPRLAND_CONF_SNIPPET,
)
const isWayland = computed(() => store.health.value?.displayServer === 'wayland')
const isWindows = computed(() => store.health.value?.displayServer === 'windows')
const canInstallInApp = computed(() => isWindows.value && Boolean(store.health.value?.updaterAvailable))
const displayServer = computed(() => store.health.value?.displayServer ?? null)

const store = useToteStore()
const bridge = useToteBridge()
const toast = useToast()
const runtimeConfig = useRuntimeConfig()
const currentVersion = computed(() => store.health.value?.version || runtimeConfig.public.appVersion)
const copiedLogs = ref(false)
let copiedLogsTimer: ReturnType<typeof setTimeout> | null = null
const copiedWayland = ref(false)
let copiedWaylandTimer: ReturnType<typeof setTimeout> | null = null
const showApiKey = ref(false)
const showExportPassphrase = ref(false)
const showRestorePassphrase = ref(false)
const recordingShortcut = ref(false)
const liveShortcutModifiers = ref<string[]>([])
const shortcutRecorderRef = ref<HTMLElement | null>(null)
let heldSuperKey = false

const testingAi = ref(false)
const aiTestStatus = ref<{ ok: boolean, message: string } | null>(null)
const newCustomLabel = ref('')
const newCustomPrompt = ref('')

const newRuleName = ref('')
const newRuleApp = ref('')
const newRuleDomain = ref('')
const newRuleRegex = ref('')
const newRuleCollection = ref('')
const newRuleExpireMinutes = ref('')

const exportPassphrase = ref('')
const exportPath = ref('')
const exportIncludeUnpinnedImages = ref(false)
const exportingBackup = ref(false)
const lastExportResult = ref<BackupSummary | null>(null)
const openingBackupFolder = ref(false)

const restorePassphrase = ref('')
const restorePath = ref('')
const restoringBackup = ref(false)
const lastRestoreResult = ref<BackupSummary | null>(null)

const pickingBackupPath = ref(false)
const backupActionLocked = computed(() => exportingBackup.value || restoringBackup.value || pickingBackupPath.value)

const checkingUpdates = ref(false)
const updateResult = computed<UpdateCheckResult | null>({
  get: () => store.latestUpdate.value,
  set: (value) => {
    store.latestUpdate.value = value
  },
})
const updateError = ref<string | null>(null)
const installingUpdate = ref(false)
const updateProgress = ref<UpdateProgressEvent | null>(null)
const updateInstalledVersion = ref<string | null>(null)
let unlistenUpdateProgress: (() => void) | null = null

function clearTimers() {
  if (copiedLogsTimer) {
    clearTimeout(copiedLogsTimer)
    copiedLogsTimer = null
  }
  if (copiedWaylandTimer) {
    clearTimeout(copiedWaylandTimer)
    copiedWaylandTimer = null
  }
}

const open = computed({
  get: () => store.settingsOpen.value,
  set: (val: boolean) => {
    if (!val && backupActionLocked.value) return
    store.settingsOpen.value = val
  },
})

const {
  draft,
  saveState,
  hydrateDraftFrom,
  persistDraft,
  flushPendingSave,
  dispose: disposeSettingsDraft,
} = useSettingsDraft({
  open,
  appSettings: store.appSettings,
  settingsLoaded: store.settingsLoaded,
  refreshAppSettings: store.refreshAppSettings,
  saveAppSettings: store.saveAppSettings,
  onOpen: () => {
    clearTimers()
    showApiKey.value = false
    showExportPassphrase.value = false
    showRestorePassphrase.value = false
    lastExportResult.value = null
    lastRestoreResult.value = null
    store.settingsError.value = null
    aiTestStatus.value = null
    stopShortcutRecording()
    void store.refreshCollectionRules()
  },
  onClose: () => {
    showApiKey.value = false
    showExportPassphrase.value = false
    showRestorePassphrase.value = false
    exportPassphrase.value = ''
    restorePassphrase.value = ''
    lastExportResult.value = null
    lastRestoreResult.value = null
    stopShortcutRecording()
  },
})

onBeforeUnmount(() => {
  disposeSettingsDraft()
  clearTimers()
  unlistenUpdateProgress?.()
  unlistenUpdateProgress = null
})

const recordedShortcutKeys = computed(() =>
  splitShortcutKeys(draft.value.globalShortcut).map(key => formatShortcutKeyCap(key, displayServer.value)),
)

function startShortcutRecording() {
  recordingShortcut.value = true
  heldSuperKey = false
  liveShortcutModifiers.value = []
  nextTick(() => {
    shortcutRecorderRef.value?.focus()
  })
}

function stopShortcutRecording() {
  recordingShortcut.value = false
  heldSuperKey = false
  liveShortcutModifiers.value = []
}

function handleShortcutKeyDown(event: KeyboardEvent) {
  if (!recordingShortcut.value) {
    if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault()
      startShortcutRecording()
    }
    return
  }

  event.preventDefault()
  event.stopPropagation()

  if (isSuperKeyEvent(event)) {
    heldSuperKey = true
  }

  if (event.key === 'Escape') {
    stopShortcutRecording()
    return
  }

  if (event.key === 'Backspace' && !event.ctrlKey && !event.altKey && !event.shiftKey && !event.metaKey && !heldSuperKey) {
    draft.value.globalShortcut = DEFAULT_GLOBAL_SHORTCUT
    stopShortcutRecording()
    return
  }

  const captured = shortcutFromKeyboardEvent(event, { forceSuper: heldSuperKey })
  if (captured) {
    draft.value.globalShortcut = captured
    stopShortcutRecording()
    return
  }

  liveShortcutModifiers.value = activeModifiersFromKeyboardEvent(event, { forceSuper: heldSuperKey })
    .map(mod => formatShortcutKeyCap(mod, displayServer.value))
}

function handleShortcutKeyUp(event: KeyboardEvent) {
  if (!recordingShortcut.value) return
  if (isSuperKeyEvent(event)) {
    heldSuperKey = false
  }
  liveShortcutModifiers.value = activeModifiersFromKeyboardEvent(event, { forceSuper: heldSuperKey })
    .map(mod => formatShortcutKeyCap(mod, displayServer.value))
}

const activeSection = computed<SettingsSection>({
  get: () => store.settingsSection.value,
  set: (val) => {
    store.settingsSection.value = val
  },
})

const contentPaneRef = ref<HTMLElement | null>(null)

watch(activeSection, () => {
  nextTick(() => {
    if (contentPaneRef.value) {
      contentPaneRef.value.scrollTop = 0
    }
  })
})

const sectionTabs = computed<TabsItem[]>(() => [
  {
    label: 'General',
    value: 'general',
    icon: activeSection.value === 'general'
      ? 'i-coolicons-settings-duotone-round'
      : 'i-coolicons-settings-round',
  },
  {
    label: 'Clipboard',
    value: 'clipboard',
    icon: activeSection.value === 'clipboard'
      ? 'i-coolicons-clipboard-list-duotone-round'
      : 'i-coolicons-clipboard-list-round',
  },
  {
    label: 'Auto-rules',
    value: 'rules',
    icon: activeSection.value === 'rules'
      ? 'i-coolicons-slider-1-duotone-round'
      : 'i-coolicons-slider-1-round',
  },
  {
    label: 'AI',
    value: 'ai',
    icon: activeSection.value === 'ai'
      ? 'i-coolicons-sparkles-duotone-round'
      : 'i-coolicons-sparkles-round',
  },
  {
    label: 'Backup',
    value: 'backup',
    icon: activeSection.value === 'backup'
      ? 'i-coolicons-shield-check-duotone-round'
      : 'i-coolicons-shield-check-round',
  },
  {
    label: 'About',
    value: 'about',
    icon: activeSection.value === 'about'
      ? 'i-coolicons-circle-info-duotone-round'
      : 'i-coolicons-circle-info-round',
  },
])

const sidebarTabsUi = {
  root: 'w-full',
  list: 'flex-col gap-0.5 bg-transparent p-0 rounded-none',
  indicator: 'hidden',
  trigger: 'w-full justify-start gap-2 rounded-md px-2.5 py-2 text-xs font-medium text-[var(--tote-text-muted)] hover:bg-[var(--tote-surface-hover)] hover:text-[var(--tote-text)] data-[state=active]:bg-[var(--tote-surface-selected)] data-[state=active]:text-[var(--tote-text)] outline-transparent focus:outline-none focus-visible:outline-2 focus-visible:outline-[var(--tote-accent)] focus-visible:-outline-offset-2 transition-[color,background-color] duration-150 before:hidden',
  leadingIcon: 'size-[18px] group-data-[state=active]:text-[var(--tote-accent-text)] transition-colors duration-150',
}

const mobileTabsUi = {
  root: 'w-full',
  list: 'w-full gap-1 overflow-x-auto bg-transparent p-0 rounded-none',
  indicator: 'hidden',
  trigger: 'shrink-0 gap-1.5 rounded-md px-2.5 py-1.5 text-xs font-medium text-[var(--tote-text-muted)] hover:bg-[var(--tote-surface-hover)] hover:text-[var(--tote-text)] data-[state=active]:bg-[var(--tote-surface-selected)] data-[state=active]:text-[var(--tote-text)] outline-transparent focus:outline-none focus-visible:outline-2 focus-visible:outline-[var(--tote-accent)] focus-visible:-outline-offset-2 transition-[color,background-color] duration-150 before:hidden',
  leadingIcon: 'size-[16px] group-data-[state=active]:text-[var(--tote-accent-text)] transition-colors duration-150',
}

const providerOptions: Array<{ label: string, value: AiProvider }> = [
  { label: 'Off (default)', value: 'disabled' },
  { label: 'OpenAI', value: 'openai' },
  { label: 'Anthropic', value: 'anthropic' },
  { label: 'Google Gemini', value: 'google' },
  { label: 'OpenRouter', value: 'openrouter' },
  { label: 'Ollama (local)', value: 'ollama' },
]

const historyLimitOptions: Array<{ label: string, value: number }> = [
  { label: '500', value: 500 },
  { label: '1,000', value: 1000 },
  { label: '5,000', value: 5000 },
  { label: 'Unlimited', value: 0 },
]

const clipSortOrderOptions: Array<{ label: string, value: ClipSortOrder }> = [
  { label: 'Pinned, then most recent', value: 'pinned-first' },
  { label: 'Most recent', value: 'recent' },
]

const EFFORT_LABELS: Record<AiReasoningEffort, string> = {
  'provider-default': 'Provider default',
  'none': 'None',
  'minimal': 'Minimal',
  'low': 'Low',
  'medium': 'Medium',
  'high': 'High',
  'xhigh': 'Extra high',
  'max': 'Max',
}

const effortOptions: Array<{ label: string, value: AiReasoningEffort }> = AI_REASONING_EFFORTS.map(effort => ({
  label: EFFORT_LABELS[effort],
  value: effort,
}))

const API_KEY_PLACEHOLDERS: Record<Exclude<AiProvider, 'disabled'>, string> = {
  openai: 'sk-...',
  anthropic: 'sk-ant-...',
  google: 'AIza...',
  openrouter: 'sk-or-...',
  ollama: 'Optional for local Ollama',
}

const apiKeyPlaceholder = computed(() => {
  if (draft.value.aiProvider === 'disabled') return ''
  return API_KEY_PLACEHOLDERS[draft.value.aiProvider]
})

const activeDefaults = computed(() => {
  if (draft.value.aiProvider === 'disabled') return null
  return AI_PROVIDER_DEFAULTS[draft.value.aiProvider]
})

const translateLanguageOptions: Array<{ label: string, value: string }> = AI_TRANSLATE_LANGUAGES.map(lang => ({
  label: lang,
  value: lang,
}))

const installUpdateLabel = computed(() => {
  if (!installingUpdate.value) {
    return updateResult.value ? `Update to v${updateResult.value.latestVersion}` : 'Update'
  }
  const progress = updateProgress.value
  if (progress?.stage === 'installing') return 'Installing...'
  if (progress?.stage === 'downloading') {
    if (progress.percent != null) return `Downloading... ${progress.percent}%`
    if (progress.downloaded > 0) return `Downloading... ${formatBytes(progress.downloaded)}`
    return 'Downloading...'
  }
  return 'Preparing update...'
})

function handleProviderChange(provider: AiProvider) {
  const next = resolveProviderChange(draft.value, provider)
  draft.value.aiProvider = next.aiProvider
  draft.value.aiBaseUrl = next.aiBaseUrl
  draft.value.aiModel = next.aiModel
  aiTestStatus.value = null
}

async function runAiConnectionTest() {
  if (testingAi.value) return
  testingAi.value = true
  aiTestStatus.value = null
  try {
    const { testAiConnection } = await import('~/utils/aiActions')
    const res = await testAiConnection({ ...draft.value })
    aiTestStatus.value = {
      ok: true,
      message: `Connected to ${res.model} in ${res.latencyMs} ms.`,
    }
    toast.add({ title: 'AI connection verified' })
  }
  catch (err) {
    aiTestStatus.value = {
      ok: false,
      message: formatUserError(err, 'Check your API key, base URL, and model name.'),
    }
  }
  finally {
    testingAi.value = false
  }
}

function addCustomAiAction() {
  const label = newCustomLabel.value.trim()
  const prompt = newCustomPrompt.value.trim()
  if (!label || !prompt) return
  draft.value.aiCustomActions = [
    ...draft.value.aiCustomActions,
    { id: `custom-${Date.now()}`, label, prompt },
  ]
  newCustomLabel.value = ''
  newCustomPrompt.value = ''
  void persistDraft()
}

function removeCustomAiAction(id: string) {
  draft.value.aiCustomActions = draft.value.aiCustomActions.filter(a => a.id !== id)
  void persistDraft()
}

async function addCollectionRule() {
  const mins = Number(newRuleExpireMinutes.value.trim())
  const saved = await store.saveCollectionRule({
    name: newRuleName.value.trim(),
    enabled: true,
    matchSourceApp: newRuleApp.value.trim() || null,
    matchUrlDomain: newRuleDomain.value.trim() || null,
    matchRegex: newRuleRegex.value.trim() || null,
    targetCollection: newRuleCollection.value.trim() || null,
    expireAfterMinutes: Number.isFinite(mins) && mins > 0 ? Math.floor(mins) : null,
  })
  if (saved) {
    newRuleName.value = ''
    newRuleApp.value = ''
    newRuleDomain.value = ''
    newRuleRegex.value = ''
    newRuleCollection.value = ''
    newRuleExpireMinutes.value = ''
  }
}

function toggleRuleEnabled(rule: CollectionRule, enabled: boolean) {
  void store.saveCollectionRule({ ...rule, enabled })
}

async function chooseExportPath() {
  if (backupActionLocked.value) return
  pickingBackupPath.value = true
  try {
    const chosen = await bridge.pickBackupSavePath(exportPath.value || null)
    if (chosen) {
      exportPath.value = chosen
    }
  }
  catch (err) {
    toast.add({
      title: 'Could not open save dialog',
      description: formatUserError(err, 'Enter the backup file path manually.'),
      color: 'error',
    })
  }
  finally {
    pickingBackupPath.value = false
  }
}

async function chooseRestorePath() {
  if (backupActionLocked.value) return
  pickingBackupPath.value = true
  try {
    const chosen = await bridge.pickBackupOpenPath(restorePath.value || null)
    if (chosen) {
      restorePath.value = chosen
    }
  }
  catch (err) {
    toast.add({
      title: 'Could not open file chooser',
      description: formatUserError(err, 'Enter the backup file path manually.'),
      color: 'error',
    })
  }
  finally {
    pickingBackupPath.value = false
  }
}

async function openExportedBackupFolder(path: string) {
  if (openingBackupFolder.value) return
  openingBackupFolder.value = true
  try {
    await bridge.openBackupFolder(path)
  }
  catch (err) {
    toast.add({
      title: 'Could not open backup folder',
      description: formatUserError(err, 'Open the folder from your file manager.'),
      color: 'error',
    })
  }
  finally {
    openingBackupFolder.value = false
  }
}

async function runExportBackup() {
  if (backupActionLocked.value) return
  lastExportResult.value = null
  exportingBackup.value = true
  try {
    const res = await bridge.exportEncryptedBackup(
      exportPassphrase.value,
      exportPath.value || null,
      exportIncludeUnpinnedImages.value,
    )
    exportPath.value = res.path
    lastExportResult.value = res
    toast.add({
      title: 'Backup exported',
      description: `${formatBackupResultMeta(res)}.`,
    })
  }
  catch (err) {
    toast.add({
      title: 'Backup export failed',
      description: formatUserError(err, 'Enter a passphrase with at least 6 characters.'),
      color: 'error',
    })
  }
  finally {
    exportingBackup.value = false
  }
}

async function runImportBackup() {
  if (backupActionLocked.value) return
  lastRestoreResult.value = null
  restoringBackup.value = true
  try {
    await flushPendingSave()
    const res = await bridge.importEncryptedBackup(restorePath.value, restorePassphrase.value)
    const [, , , , , freshSettings] = await Promise.all([
      store.refreshClips(),
      store.refreshCollections(),
      store.refreshCollectionOrder(),
      store.loadScratchpads(),
      store.refreshCollectionRules(),
      store.refreshAppSettings(),
    ])
    if (freshSettings) {
      hydrateDraftFrom(freshSettings)
    }
    lastRestoreResult.value = res
    toast.add({
      title: 'Backup restored',
      description: `${formatBackupResultMeta(res)}.`,
    })
  }
  catch (err) {
    toast.add({
      title: 'Backup restore failed',
      description: formatUserError(err, 'Check the file path and passphrase, then try again.'),
      color: 'error',
    })
  }
  finally {
    restoringBackup.value = false
  }
}

async function runUpdateCheck() {
  if (checkingUpdates.value || installingUpdate.value) return
  checkingUpdates.value = true
  updateError.value = null
  updateInstalledVersion.value = null
  try {
    updateResult.value = await checkForUpdates(currentVersion.value)
    markUpdateChecked()
    toast.remove('tote-update-available')
  }
  catch (err) {
    updateError.value = formatUserError(err, 'Try again later.')
  }
  finally {
    checkingUpdates.value = false
  }
}

async function runInstallUpdate() {
  if (installingUpdate.value || !canInstallInApp.value) return
  installingUpdate.value = true
  updateError.value = null
  updateInstalledVersion.value = null
  updateProgress.value = {
    stage: 'checking',
    downloaded: 0,
    total: null,
    percent: null,
    version: updateResult.value?.latestVersion ?? null,
  }
  try {
    unlistenUpdateProgress?.()
    unlistenUpdateProgress = await bridge.onUpdateProgress((event) => {
      updateProgress.value = event
    })
    const res = await bridge.installAppUpdate()
    if (res.status === 'up-to-date') {
      updateResult.value = {
        currentVersion: currentVersion.value,
        latestVersion: currentVersion.value,
        updateAvailable: false,
        releaseUrl: updateResult.value?.releaseUrl ?? GITHUB_RELEASES_URL,
        publishedAt: updateResult.value?.publishedAt ?? null,
      }
    }
    else {
      updateInstalledVersion.value = res.version ?? updateResult.value?.latestVersion ?? null
    }
  }
  catch (err) {
    updateError.value = formatUserError(err, 'You can still download the .msi installer from GitHub Releases.')
  }
  finally {
    unlistenUpdateProgress?.()
    unlistenUpdateProgress = null
    installingUpdate.value = false
    updateProgress.value = null
  }
}

async function copyHyprlandConfig() {
  try {
    await writeSystemClipboard(activeWaylandSnippet.value)
    copiedWayland.value = true
    store.announce('Copied')
    if (copiedWaylandTimer) clearTimeout(copiedWaylandTimer)
    copiedWaylandTimer = setTimeout(() => {
      copiedWayland.value = false
      copiedWaylandTimer = null
    }, 1200)
  }
  catch (err) {
    toast.add({
      title: 'Copy failed',
      description: formatUserError(err, 'Try copying it again.'),
      color: 'error',
    })
  }
}

function handleWaylandTabKeydown(event: KeyboardEvent) {
  if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return
  event.preventDefault()
  waylandSnippetFormat.value = waylandSnippetFormat.value === 'omarchy-lua' ? 'hyprland-conf' : 'omarchy-lua'
}

async function copyDiagnosticLog() {
  try {
    const report = await bridge.getDiagnosticLog(200)
    await writeSystemClipboard(report)
    copiedLogs.value = true
    store.announce('Copied diagnostic log')
    if (copiedLogsTimer) clearTimeout(copiedLogsTimer)
    copiedLogsTimer = setTimeout(() => {
      copiedLogs.value = false
      copiedLogsTimer = null
    }, 1500)
  }
  catch (err) {
    toast.add({
      title: 'Could not copy diagnostic log',
      description: formatUserError(err, 'Try again in a moment.'),
      color: 'error',
    })
  }
}

async function openLogsFolder() {
  try {
    await bridge.openLogsFolder()
  }
  catch (err) {
    toast.add({
      title: 'Could not open logs folder',
      description: formatUserError(err, 'Try opening it from your file manager.'),
      color: 'error',
    })
  }
}
</script>

<template>
  <UModal
    v-model:open="open"
    :dismissible="!backupActionLocked"
    title="Settings"
    description="Change your shortcut, AI provider, and privacy options."
    :ui="{ content: 'w-[calc(100vw-2rem)] max-w-2xl overflow-hidden p-0 bg-[var(--tote-surface)]' }"
  >
    <template #content>
      <div class="flex h-[min(500px,calc(100dvh-3rem))] flex-col bg-[var(--tote-surface)] text-[var(--tote-text)]">
        <div class="flex shrink-0 items-center justify-between gap-3 border-b border-[var(--tote-border)] px-5 py-3">
          <h2 class="text-sm font-semibold tracking-[-0.01em] text-balance">
            Settings
          </h2>
          <div class="flex shrink-0 items-center gap-2">
            <span
              v-if="saveState !== 'idle'"
              role="status"
              aria-live="polite"
              class="tote-meta-mono font-mono text-[11px]"
              :class="saveState === 'error' ? 'text-[var(--tote-danger)]' : 'text-[var(--tote-text-muted)]'"
            >
              {{ saveState === 'saving' ? 'Saving...' : saveState === 'saved' ? 'Saved' : 'Could not save' }}
            </span>
            <UButton
              size="xs"
              color="neutral"
              variant="ghost"
              icon="i-coolicons-close-round"
              class="shrink-0"
              aria-label="Close settings"
              @click="open = false"
            />
          </div>
        </div>

        <div class="flex min-h-0 flex-1 flex-col sm:flex-row">
          <nav
            aria-label="Settings sections"
            class="shrink-0 border-b border-[var(--tote-border)] bg-[var(--tote-bg)]/50 p-2 sm:w-44 sm:border-b-0 sm:border-r sm:p-2.5"
          >
            <UTabs
              v-model="activeSection"
              :items="sectionTabs"
              orientation="vertical"
              :content="false"
              variant="pill"
              color="neutral"
              size="sm"
              :ui="sidebarTabsUi"
              class="hidden sm:block"
            />
            <UTabs
              v-model="activeSection"
              :items="sectionTabs"
              orientation="horizontal"
              :content="false"
              variant="pill"
              color="neutral"
              size="xs"
              :ui="mobileTabsUi"
              class="sm:hidden"
            />
          </nav>

          <form
            ref="contentPaneRef"
            class="min-h-0 flex-1 overflow-y-auto px-5 pb-6 pt-4 text-xs [scrollbar-gutter:stable]"
            @submit.prevent="void persistDraft()"
          >
            <p
              v-if="store.settingsError.value && activeSection !== 'general'"
              role="alert"
              class="mb-3 rounded-md border border-[var(--tote-danger)]/30 bg-[var(--tote-bg)] px-2.5 py-2 text-[11px] text-[var(--tote-danger)] [overflow-wrap:anywhere]"
            >
              {{ store.settingsError.value }}
            </p>
            <!-- General: Global shortcut + Startup and behavior -->
            <div v-if="activeSection === 'general'" class="flex flex-col gap-5">
              <div class="flex flex-col gap-3">
                <div class="flex items-baseline justify-between gap-2">
                  <h3 class="text-[13px] font-semibold text-[var(--tote-text)]">
                    Global shortcut
                  </h3>
                  <span
                    v-if="store.health.value"
                    class="tote-meta-mono min-w-0 max-w-[200px] truncate font-mono text-[11px]"
                    :class="isWayland || store.health.value.shortcutRegistered ? 'text-[var(--tote-text-muted)]' : 'text-[var(--tote-danger)]'"
                  >
                    {{
                      isWayland
                        ? 'Managed by desktop'
                        : store.health.value.shortcutRegistered
                          ? `Active: ${formatShortcutLabel(store.health.value.globalShortcut, displayServer)}`
                          : 'Not active'
                    }}
                  </span>
                </div>

                <div v-if="!isWayland" class="flex flex-col gap-1.5">
                  <div
                    ref="shortcutRecorderRef"
                    role="button"
                    tabindex="0"
                    :aria-label="recordingShortcut ? 'Listening for shortcut. Press Escape to cancel.' : `Global shortcut ${draft.globalShortcut}. Press Enter or click to record a new shortcut.`"
                    class="flex min-h-9 cursor-pointer items-center justify-between gap-2 rounded-md border px-2.5 py-1.5 transition-colors duration-150 focus:outline-none"
                    :class="recordingShortcut
                      ? 'border-[var(--tote-accent)] bg-[var(--tote-accent-soft)]/50'
                      : 'border-[var(--tote-border)] bg-[var(--tote-bg)] hover:border-[var(--tote-border-strong)]'"
                    @click="recordingShortcut ? stopShortcutRecording() : startShortcutRecording()"
                    @keydown="handleShortcutKeyDown"
                    @keyup="handleShortcutKeyUp"
                    @blur="stopShortcutRecording"
                  >
                    <div class="flex min-w-0 flex-wrap items-center gap-1">
                      <template v-if="recordingShortcut">
                        <template v-if="liveShortcutModifiers.length > 0">
                          <UKbd v-for="mod in liveShortcutModifiers" :key="mod" :value="mod" size="sm" />
                          <span class="ml-1 text-[11px] text-[var(--tote-accent-text)]">+ key...</span>
                        </template>
                        <span v-else class="text-xs font-medium text-[var(--tote-accent-text)]">
                          Press shortcut...
                        </span>
                      </template>
                      <template v-else>
                        <UKbd v-for="keyCap in recordedShortcutKeys" :key="keyCap" :value="keyCap" size="sm" />
                      </template>
                    </div>
                    <span class="shrink-0 text-[11px] text-[var(--tote-text-muted)]">
                      {{ recordingShortcut ? 'Esc to cancel' : 'Record' }}
                    </span>
                  </div>

                  <div class="grid grid-cols-2 gap-1.5">
                    <button
                      v-for="preset in GLOBAL_SHORTCUT_PRESETS"
                      :key="preset"
                      type="button"
                      class="tote-meta-mono flex cursor-pointer items-center justify-center rounded-md border px-2 py-1 font-mono text-[11px] transition-colors duration-150"
                      :class="draft.globalShortcut === preset
                        ? 'border-[var(--tote-accent)]/60 bg-[var(--tote-accent-soft)] text-[var(--tote-accent-text)]'
                        : 'border-[var(--tote-border)] bg-[var(--tote-bg)] text-[var(--tote-text-muted)] hover:border-[var(--tote-border-strong)] hover:text-[var(--tote-text)]'"
                      @click="() => { draft.globalShortcut = preset; stopShortcutRecording() }"
                    >
                      {{ formatShortcutLabel(preset, displayServer) }}
                    </button>
                  </div>

                  <span class="text-[11px] text-[var(--tote-text-muted)]">
                    {{
                      isWindows
                        ? 'Applies immediately. Avoid reserved Windows keys like Win+V or Win+L.'
                        : 'Applies immediately.'
                    }}
                  </span>
                  <span
                    v-if="store.health.value?.shortcutOverriddenByEnv"
                    class="text-[11px] text-[var(--tote-accent-text)]"
                  >
                    Set by <span class="font-mono">TOTE_SHORTCUT</span> right now.
                  </span>
                  <span
                    v-if="store.settingsError.value || store.health.value?.shortcutError"
                    class="text-[11px] text-[var(--tote-danger)] [overflow-wrap:anywhere]"
                  >
                    {{ store.settingsError.value || store.health.value?.shortcutError }}
                  </span>
                </div>

                <div
                  v-if="isWayland"
                  class="flex min-w-0 flex-col gap-2 rounded-md bg-[var(--tote-bg)] p-3"
                >
                  <div class="flex min-w-0 items-start justify-between gap-2">
                    <p class="min-w-0 text-[11px] leading-snug text-[var(--tote-text-muted)] [overflow-wrap:anywhere]">
                      Wayland handles global shortcuts in your compositor. Bind a key to <span class="font-mono text-[var(--tote-text)]">tote --toggle</span>:
                    </p>
                    <UButton
                      type="button"
                      size="xs"
                      :color="copiedWayland ? 'primary' : 'neutral'"
                      :variant="copiedWayland ? 'soft' : 'ghost'"
                      :icon="copiedWayland ? 'i-coolicons-check-round' : 'i-coolicons-copy-round'"
                      class="shrink-0"
                      @click="void copyHyprlandConfig()"
                    >
                      {{ copiedWayland ? 'Copied' : 'Copy' }}
                    </UButton>
                  </div>
                  <div
                    role="tablist"
                    aria-label="Wayland config format"
                    class="flex items-center gap-1"
                    @keydown="handleWaylandTabKeydown"
                  >
                    <button
                      type="button"
                      role="tab"
                      :aria-selected="waylandSnippetFormat === 'omarchy-lua'"
                      :tabindex="waylandSnippetFormat === 'omarchy-lua' ? 0 : -1"
                      class="cursor-pointer rounded px-2 py-0.5 text-[11px] font-medium transition-colors"
                      :class="waylandSnippetFormat === 'omarchy-lua'
                        ? 'bg-[var(--tote-accent-soft)] text-[var(--tote-accent-text)]'
                        : 'text-[var(--tote-text-muted)] hover:text-[var(--tote-text)]'"
                      @click="waylandSnippetFormat = 'omarchy-lua'"
                    >
                      Omarchy (Lua)
                    </button>
                    <button
                      type="button"
                      role="tab"
                      :aria-selected="waylandSnippetFormat === 'hyprland-conf'"
                      :tabindex="waylandSnippetFormat === 'hyprland-conf' ? 0 : -1"
                      class="cursor-pointer rounded px-2 py-0.5 text-[11px] font-medium transition-colors"
                      :class="waylandSnippetFormat === 'hyprland-conf'
                        ? 'bg-[var(--tote-accent-soft)] text-[var(--tote-accent-text)]'
                        : 'text-[var(--tote-text-muted)] hover:text-[var(--tote-text)]'"
                      @click="waylandSnippetFormat = 'hyprland-conf'"
                    >
                      Hyprland (.conf)
                    </button>
                  </div>
                  <pre class="tote-meta-mono max-w-full overflow-x-auto font-mono text-[11px] leading-relaxed text-[var(--tote-text)]">{{ activeWaylandSnippet }}</pre>
                </div>
              </div>

              <div class="flex flex-col gap-1 border-t border-[var(--tote-border)] pt-4">
                <h3 class="mb-1.5 text-[13px] font-semibold text-[var(--tote-text)]">
                  Window and behavior
                </h3>

                <label class="-mx-2 flex cursor-pointer items-center justify-between gap-3 rounded-md px-2 py-1.5 transition-colors duration-100 hover:bg-[var(--tote-surface-hover)]">
                  <div class="min-w-0">
                    <p class="font-medium text-[var(--tote-text)]">
                      Start on login
                    </p>
                    <p class="text-[11px] text-[var(--tote-text-muted)]">
                      Start Tote hidden in the tray when you sign in.
                    </p>
                  </div>
                  <USwitch v-model="draft.autostart" size="sm" class="shrink-0" />
                </label>

                <label class="-mx-2 flex cursor-pointer items-center justify-between gap-3 rounded-md px-2 py-1.5 transition-colors duration-100 hover:bg-[var(--tote-surface-hover)]">
                  <div class="min-w-0">
                    <p class="font-medium text-[var(--tote-text)]">
                      Open at cursor
                    </p>
                    <p class="text-[11px] text-[var(--tote-text-muted)]">
                      Place the top clip under your pointer when Tote opens.
                    </p>
                  </div>
                  <USwitch v-model="draft.openAtCursor" size="sm" class="shrink-0" />
                </label>

                <label class="-mx-2 flex cursor-pointer items-center justify-between gap-3 rounded-md px-2 py-1.5 transition-colors duration-100 hover:bg-[var(--tote-surface-hover)]">
                  <div class="min-w-0">
                    <p class="font-medium text-[var(--tote-text)]">
                      Show shortcut bar
                    </p>
                    <p class="text-[11px] text-[var(--tote-text-muted)]">
                      Show keyboard hints at the bottom of the Clips list.
                    </p>
                  </div>
                  <USwitch v-model="draft.showShortcutBar" size="sm" class="shrink-0" />
                </label>

                <label class="-mx-2 flex cursor-pointer items-center justify-between gap-3 rounded-md px-2 py-1.5 transition-colors duration-100 hover:bg-[var(--tote-surface-hover)]">
                  <div class="min-w-0">
                    <p class="font-medium text-[var(--tote-text)]">
                      Single-click copies clip
                    </p>
                    <p class="text-[11px] text-[var(--tote-text-muted)]">
                      Click a row to copy right away.
                    </p>
                  </div>
                  <USwitch v-model="draft.clickToCopy" size="sm" class="shrink-0" />
                </label>
              </div>
            </div>

            <!-- Clipboard and MCP -->
            <div v-else-if="activeSection === 'clipboard'" class="flex flex-col gap-4">
              <div>
                <h3 class="text-[13px] font-semibold text-[var(--tote-text)]">
                  Clipboard and MCP
                </h3>
                <p class="mt-0.5 text-[11px] text-[var(--tote-text-muted)]">
                  Control history retention, sorting, privacy exclusions, and agent access.
                </p>
              </div>

              <div class="flex flex-col gap-3.5">
                <label class="flex flex-col gap-1.5">
                  <span class="font-medium text-[var(--tote-text)]">History limit</span>
                  <USelect
                    :model-value="draft.historyLimit"
                    :items="historyLimitOptions"
                    value-key="value"
                    label-key="label"
                    size="sm"
                    class="w-full"
                    @update:model-value="(v) => { draft.historyLimit = Number(v) }"
                  />
                  <span class="text-[11px] text-[var(--tote-text-muted)]">
                    Clips that are pinned, in a collection, or shared with agents are always kept.
                  </span>
                </label>

                <label class="flex flex-col gap-1.5">
                  <span class="font-medium text-[var(--tote-text)]">Clip list order</span>
                  <USelect
                    :model-value="draft.clipSortOrder"
                    :items="clipSortOrderOptions"
                    value-key="value"
                    label-key="label"
                    size="sm"
                    class="w-full"
                    @update:model-value="(v) => { draft.clipSortOrder = v as ClipSortOrder }"
                  />
                  <span class="text-[11px] text-[var(--tote-text-muted)]">
                    Choose whether pinned clips stay at the top or appear in chronological order.
                  </span>
                </label>

                <label class="flex flex-col gap-1.5">
                  <span class="font-medium text-[var(--tote-text)]">Extra ignored apps</span>
                  <UInput
                    v-model="draft.ignoredApps"
                    size="sm"
                    autocomplete="off"
                    spellcheck="false"
                    placeholder="signal, telegram"
                    class="w-full font-mono"
                  />
                  <span class="text-[11px] text-[var(--tote-text-muted)]">
                    Password managers and system keyrings are ignored automatically. Comma-separate extra app names.
                  </span>
                </label>
              </div>

              <div class="border-t border-[var(--tote-border)] pt-3.5">
                <label class="-mx-2 flex cursor-pointer items-center justify-between gap-3 rounded-md px-2 py-1.5 transition-colors duration-100 hover:bg-[var(--tote-surface-hover)]">
                  <div class="min-w-0">
                    <p class="font-medium text-[var(--tote-text)]">
                      Allow latest clips
                    </p>
                    <p class="text-[11px] text-[var(--tote-text-muted)]">
                      Let approved agents read up to 10 recent clips. When off, agents can only read clips marked Share with agents.
                    </p>
                  </div>
                  <USwitch v-model="draft.mcpAllowReadLatest" size="sm" class="shrink-0" />
                </label>
              </div>
            </div>

            <!-- Auto-rules -->
            <div v-else-if="activeSection === 'rules'" class="flex flex-col gap-3.5">
              <div>
                <h3 class="text-[13px] font-semibold text-[var(--tote-text)]">Auto-rules</h3>
                <p class="mt-0.5 text-[11px] text-[var(--tote-text-muted)]">Route new clips into a collection or set an expiry time by app, domain, or regex.</p>
              </div>

              <div v-if="store.collectionRules.value.length > 0" class="flex flex-col gap-1.5">
                <div v-for="rule in store.collectionRules.value" :key="rule.id" class="flex items-center justify-between gap-2 rounded-md border border-[var(--tote-border)] bg-[var(--tote-bg)] px-2.5 py-2">
                  <div class="min-w-0">
                    <p class="truncate font-medium text-[var(--tote-text)]">{{ rule.name }}</p>
                    <p class="truncate font-mono text-[11px] text-[var(--tote-text-muted)]">
                      {{ [rule.matchSourceApp && `app:${rule.matchSourceApp}`, rule.matchUrlDomain && `domain:${rule.matchUrlDomain}`, rule.matchRegex && `/${rule.matchRegex}/`, rule.targetCollection && `-> ${rule.targetCollection}`, rule.expireAfterMinutes && `expire ${rule.expireAfterMinutes}m`].filter(Boolean).join(' · ') }}
                    </p>
                  </div>
                  <div class="flex shrink-0 items-center gap-1.5">
                    <USwitch :model-value="rule.enabled" size="xs" :aria-label="`Enable rule ${rule.name}`" @update:model-value="(val) => toggleRuleEnabled(rule, Boolean(val))" />
                    <UButton type="button" size="xs" color="neutral" variant="ghost" icon="i-coolicons-close-round" :aria-label="`Delete rule ${rule.name}`" @click="void store.deleteCollectionRule(rule.id)" />
                  </div>
                </div>
              </div>

              <div class="grid grid-cols-2 gap-2.5 rounded-md border border-[var(--tote-border)] bg-[var(--tote-bg)] p-3">
                <label class="col-span-2 flex flex-col gap-1">
                  <span class="text-[11px] text-[var(--tote-text-muted)]">Rule name</span>
                  <UInput v-model="newRuleName" size="xs" placeholder="Save YouTube videos" autocomplete="off" />
                </label>
                <label class="flex flex-col gap-1">
                  <span class="text-[11px] text-[var(--tote-text-muted)]">Source app</span>
                  <UInput v-model="newRuleApp" size="xs" placeholder="Chrome" autocomplete="off" />
                </label>
                <label class="flex flex-col gap-1">
                  <span class="text-[11px] text-[var(--tote-text-muted)]">URL domain</span>
                  <UInput v-model="newRuleDomain" size="xs" placeholder="youtube.com" autocomplete="off" class="font-mono" />
                </label>
                <label class="col-span-2 flex flex-col gap-1">
                  <span class="text-[11px] text-[var(--tote-text-muted)]">Content regex</span>
                  <UInput v-model="newRuleRegex" size="xs" placeholder="watch\?v=" autocomplete="off" class="font-mono" />
                </label>
                <label class="flex flex-col gap-1">
                  <span class="text-[11px] text-[var(--tote-text-muted)]">Target collection</span>
                  <UInput v-model="newRuleCollection" size="xs" placeholder="Watch later" autocomplete="off" />
                </label>
                <label class="flex flex-col gap-1">
                  <span class="text-[11px] text-[var(--tote-text-muted)]">Expire after (min, optional)</span>
                  <UInput v-model="newRuleExpireMinutes" size="xs" type="number" min="1" placeholder="60" autocomplete="off" class="font-mono" />
                </label>
                <div class="col-span-2 pt-0.5">
                  <UButton type="button" size="xs" color="neutral" variant="soft" icon="i-coolicons-circle-plus-round" :disabled="!newRuleName.trim()" @click="void addCollectionRule()">
                    Add rule
                  </UButton>
                </div>
              </div>
            </div>

            <!-- Optional AI -->
            <div v-else-if="activeSection === 'ai'" class="flex flex-col gap-3.5 pb-2">
              <div>
                <h3 class="text-[13px] font-semibold text-[var(--tote-text)]">
                  Optional AI
                </h3>
                <p class="mt-0.5 text-[11px] text-[var(--tote-text-muted)]">
                  Bring your own API key or connect local Ollama.
                </p>
              </div>

              <label class="flex flex-col gap-1.5">
                <span class="font-medium text-[var(--tote-text)]">Provider</span>
                <USelect
                  :model-value="draft.aiProvider"
                  :items="providerOptions"
                  value-key="value"
                  label-key="label"
                  size="sm"
                  class="w-full"
                  @update:model-value="(v) => handleProviderChange(v as AiProvider)"
                />
              </label>

              <template v-if="draft.aiProvider !== 'disabled'">
                <label class="flex flex-col gap-1.5">
                  <span class="font-medium text-[var(--tote-text)]">
                    API key
                    <span v-if="activeDefaults && !activeDefaults.requiresKey" class="font-normal text-[var(--tote-text-muted)]">
                      (optional for Ollama)
                    </span>
                  </span>
                  <UInput
                    v-model="draft.aiApiKey"
                    :type="showApiKey ? 'text' : 'password'"
                    size="sm"
                    autocomplete="off"
                    spellcheck="false"
                    :placeholder="apiKeyPlaceholder"
                    class="w-full font-mono"
                  >
                    <template #trailing>
                      <UButton
                        type="button"
                        size="xs"
                        color="neutral"
                        variant="link"
                        :icon="showApiKey ? 'i-coolicons-eye-off-round' : 'i-coolicons-eye-round'"
                        :aria-label="showApiKey ? 'Hide API key' : 'Show API key'"
                        :aria-pressed="showApiKey"
                        @click="showApiKey = !showApiKey"
                      />
                    </template>
                  </UInput>
                </label>

                <label class="flex flex-col gap-1.5">
                  <span class="font-medium text-[var(--tote-text)]">Base URL</span>
                  <UInput
                    v-model="draft.aiBaseUrl"
                    size="sm"
                    autocomplete="off"
                    spellcheck="false"
                    :placeholder="activeDefaults?.baseUrl"
                    class="w-full font-mono"
                  />
                </label>

                <label class="flex flex-col gap-1.5">
                  <span class="font-medium text-[var(--tote-text)]">Model</span>
                  <UInput
                    v-model="draft.aiModel"
                    size="sm"
                    autocomplete="off"
                    spellcheck="false"
                    :placeholder="activeDefaults?.model"
                    class="w-full font-mono"
                  />
                </label>

                <div class="flex flex-col gap-1.5">
                  <div class="grid grid-cols-2 gap-2.5">
                    <label class="flex flex-col gap-1.5">
                      <span class="font-medium text-[var(--tote-text)]">Quick reasoning effort</span>
                      <USelect
                        :model-value="normalizeReasoningEffort(draft.aiEffortQuick, DEFAULT_AI_EFFORT_QUICK)"
                        :items="effortOptions"
                        value-key="value"
                        label-key="label"
                        size="sm"
                        class="w-full"
                        @update:model-value="(v) => { draft.aiEffortQuick = v as AiReasoningEffort }"
                      />
                    </label>

                    <label class="flex flex-col gap-1.5">
                      <span class="font-medium text-[var(--tote-text)]">Complex reasoning effort</span>
                      <USelect
                        :model-value="normalizeReasoningEffort(draft.aiEffortComplex, DEFAULT_AI_EFFORT_COMPLEX)"
                        :items="effortOptions"
                        value-key="value"
                        label-key="label"
                        size="sm"
                        class="w-full"
                        @update:model-value="(v) => { draft.aiEffortComplex = v as AiReasoningEffort }"
                      />
                    </label>
                  </div>
                  <span class="text-[11px] leading-snug text-[var(--tote-text-muted)]">
                    Quick: clean up, summarize, translate. Complex: rewrite clearly, polish bundle, custom prompts.
                  </span>
                </div>

                <div class="grid grid-cols-2 gap-2.5">
                  <label class="flex flex-col gap-1.5">
                    <span class="font-medium text-[var(--tote-text)]">Quick model (optional)</span>
                    <UInput v-model="draft.aiModelQuick" size="sm" autocomplete="off" spellcheck="false" :placeholder="activeDefaults?.model" class="w-full font-mono" />
                  </label>
                  <label class="flex flex-col gap-1.5">
                    <span class="font-medium text-[var(--tote-text)]">Complex model (optional)</span>
                    <UInput v-model="draft.aiModelComplex" size="sm" autocomplete="off" spellcheck="false" :placeholder="activeDefaults?.model" class="w-full font-mono" />
                  </label>
                </div>

                <label class="flex flex-col gap-1.5">
                  <span class="font-medium text-[var(--tote-text)]">Translate target language</span>
                  <USelect v-model="draft.aiTranslateTarget" :items="translateLanguageOptions" value-key="value" label-key="label" size="sm" :placeholder="DEFAULT_AI_TRANSLATE_TARGET" class="w-full" />
                </label>

                <div class="flex items-center gap-2">
                  <UButton type="button" size="xs" color="neutral" variant="soft" icon="i-coolicons-check-round" :loading="testingAi" @click="void runAiConnectionTest()">
                    Test connection
                  </UButton>
                  <span v-if="aiTestStatus" class="min-w-0 flex-1 text-[11px]" :class="aiTestStatus.ok ? 'text-[var(--tote-text-muted)]' : 'text-[var(--tote-danger)]'">
                    {{ aiTestStatus.message }}
                  </span>
                </div>

                <div class="flex flex-col gap-2 rounded-md border border-[var(--tote-border)] bg-[var(--tote-bg)] p-3">
                  <span class="font-medium text-[var(--tote-text)]">Custom AI actions</span>
                  <div v-for="preset in draft.aiCustomActions" :key="preset.id" class="flex items-start justify-between gap-2 rounded-sm bg-[var(--tote-surface)] px-2.5 py-1.5">
                    <div class="min-w-0">
                      <p class="truncate font-medium text-[var(--tote-text)]">{{ preset.label }}</p>
                      <p class="truncate text-[11px] text-[var(--tote-text-muted)]">{{ preset.prompt }}</p>
                    </div>
                    <UButton type="button" size="xs" color="neutral" variant="ghost" icon="i-coolicons-close-round" :aria-label="`Remove ${preset.label}`" @click="removeCustomAiAction(preset.id)" />
                  </div>
                  <div class="grid grid-cols-1 gap-2 pt-1">
                    <label class="flex flex-col gap-1">
                      <span class="text-[11px] text-[var(--tote-text-muted)]">Action name</span>
                      <UInput v-model="newCustomLabel" size="xs" placeholder="Draft a reply" autocomplete="off" />
                    </label>
                    <label class="flex flex-col gap-1">
                      <span class="text-[11px] text-[var(--tote-text-muted)]">Prompt instruction</span>
                      <UInput v-model="newCustomPrompt" size="xs" placeholder="Write a clear, concise reply that addresses every question in this message" autocomplete="off" />
                    </label>
                    <div>
                      <UButton type="button" size="xs" color="neutral" variant="soft" icon="i-coolicons-circle-plus-round" :disabled="!newCustomLabel.trim() || !newCustomPrompt.trim()" @click="addCustomAiAction">
                        Add action
                      </UButton>
                    </div>
                  </div>
                </div>
              </template>
            </div>

            <!-- Backup -->
            <div v-else-if="activeSection === 'backup'" class="flex flex-col gap-5">
              <!-- Export backup -->
              <div class="flex flex-col gap-3">
                <div>
                  <h3 class="text-[13px] font-semibold text-[var(--tote-text)]">Export backup</h3>
                  <p class="mt-0.5 text-[11px] text-[var(--tote-text-muted)]">Save clips, images, scratchpads, and rules into a compact encrypted archive. API keys are never exported.</p>
                </div>
                <label class="flex flex-col gap-1">
                  <span class="font-medium text-[var(--tote-text)]">Passphrase</span>
                  <UInput
                    v-model="exportPassphrase"
                    :type="showExportPassphrase ? 'text' : 'password'"
                    size="sm"
                    placeholder="At least 6 characters"
                    autocomplete="off"
                    class="w-full font-mono"
                  >
                    <template #trailing>
                      <UButton
                        type="button"
                        size="xs"
                        color="neutral"
                        variant="link"
                        :icon="showExportPassphrase ? 'i-coolicons-eye-off-round' : 'i-coolicons-eye-round'"
                        :aria-label="showExportPassphrase ? 'Hide export passphrase' : 'Show export passphrase'"
                        :aria-pressed="showExportPassphrase"
                        @click="showExportPassphrase = !showExportPassphrase"
                      />
                    </template>
                  </UInput>
                </label>
                <div class="flex flex-col gap-1">
                  <span class="font-medium text-[var(--tote-text)]">Destination file</span>
                  <div class="flex items-center gap-2">
                    <UInput
                      v-model="exportPath"
                      size="sm"
                      placeholder="~/tote-backup-2026-12-30.tote-backup"
                      autocomplete="off"
                      class="min-w-0 flex-1 font-mono"
                    />
                    <UButton
                      type="button"
                      size="sm"
                      color="neutral"
                      variant="ghost"
                      icon="i-coolicons-folder-open-round"
                      class="shrink-0"
                      :disabled="backupActionLocked"
                      @click="void chooseExportPath()"
                    >
                      Choose location
                    </UButton>
                  </div>
                  <span class="text-[11px] text-[var(--tote-text-muted)]">Optional. Leave blank to save in your home folder.</span>
                </div>
                <label class="-mx-2 flex cursor-pointer items-center justify-between gap-3 rounded-md px-2 py-1.5 transition-colors duration-100 hover:bg-[var(--tote-surface-hover)]">
                  <div class="min-w-0">
                    <p class="font-medium text-[var(--tote-text)]">
                      Include unpinned images
                    </p>
                    <p class="text-[11px] text-[var(--tote-text-muted)]">
                      Images that are pinned, in a collection, or shared with agents are always included.
                    </p>
                  </div>
                  <USwitch
                    v-model="exportIncludeUnpinnedImages"
                    size="sm"
                    :disabled="backupActionLocked"
                    class="shrink-0"
                  />
                </label>
                <div class="flex items-center gap-2">
                  <UButton
                    type="button"
                    size="xs"
                    color="neutral"
                    variant="soft"
                    icon="i-coolicons-download-round"
                    :loading="exportingBackup"
                    :disabled="backupActionLocked || exportPassphrase.length < 6"
                    @click="void runExportBackup()"
                  >
                    Export backup
                  </UButton>
                </div>
                <div
                  v-if="lastExportResult"
                  role="status"
                  aria-live="polite"
                  class="flex flex-wrap items-center justify-between gap-2 rounded-md bg-[var(--tote-surface-subtle)] px-2.5 py-2 text-[11px]"
                >
                  <div class="min-w-0 flex-1">
                    <p class="font-medium tabular-nums text-[var(--tote-text)]">
                      {{ formatBackupResultMeta(lastExportResult) }}
                    </p>
                    <p class="mt-0.5 truncate font-mono text-[var(--tote-text-muted)]" :title="lastExportResult.path">
                      {{ lastExportResult.path }}
                    </p>
                  </div>
                  <UButton
                    v-if="isTauri()"
                    type="button"
                    size="xs"
                    color="neutral"
                    variant="ghost"
                    icon="i-coolicons-folder-open-round"
                    :loading="openingBackupFolder"
                    class="shrink-0"
                    @click="void openExportedBackupFolder(lastExportResult.path)"
                  >
                    Open folder
                  </UButton>
                </div>
              </div>

              <!-- Restore from backup -->
              <div class="flex flex-col gap-3 border-t border-[var(--tote-border)] pt-4">
                <div>
                  <h3 class="text-[13px] font-semibold text-[var(--tote-text)]">Restore from backup</h3>
                  <p class="mt-0.5 text-[11px] text-[var(--tote-text-muted)]">Merges clips, images, scratchpads, and rules from a backup into your current history without deleting existing clips.</p>
                </div>
                <div class="flex flex-col gap-1">
                  <span class="font-medium text-[var(--tote-text)]">Backup file</span>
                  <div class="flex items-center gap-2">
                    <UInput
                      v-model="restorePath"
                      size="sm"
                      placeholder="~/tote-backup-2026-12-30.tote-backup"
                      autocomplete="off"
                      class="min-w-0 flex-1 font-mono"
                    />
                    <UButton
                      type="button"
                      size="sm"
                      color="neutral"
                      variant="ghost"
                      icon="i-coolicons-folder-open-round"
                      class="shrink-0"
                      :disabled="backupActionLocked"
                      @click="void chooseRestorePath()"
                    >
                      Choose file
                    </UButton>
                  </div>
                </div>
                <label class="flex flex-col gap-1">
                  <span class="font-medium text-[var(--tote-text)]">Passphrase</span>
                  <UInput
                    v-model="restorePassphrase"
                    :type="showRestorePassphrase ? 'text' : 'password'"
                    size="sm"
                    placeholder="Backup passphrase"
                    autocomplete="off"
                    class="w-full font-mono"
                  >
                    <template #trailing>
                      <UButton
                        type="button"
                        size="xs"
                        color="neutral"
                        variant="link"
                        :icon="showRestorePassphrase ? 'i-coolicons-eye-off-round' : 'i-coolicons-eye-round'"
                        :aria-label="showRestorePassphrase ? 'Hide restore passphrase' : 'Show restore passphrase'"
                        :aria-pressed="showRestorePassphrase"
                        @click="showRestorePassphrase = !showRestorePassphrase"
                      />
                    </template>
                  </UInput>
                </label>
                <div class="flex items-center gap-2">
                  <UButton
                    type="button"
                    size="xs"
                    color="neutral"
                    variant="soft"
                    icon="i-coolicons-upload-round"
                    :loading="restoringBackup"
                    :disabled="backupActionLocked || restorePassphrase.length < 6 || !restorePath.trim()"
                    @click="void runImportBackup()"
                  >
                    Restore backup
                  </UButton>
                </div>
                <div
                  v-if="lastRestoreResult"
                  role="status"
                  aria-live="polite"
                  class="rounded-md bg-[var(--tote-surface-subtle)] px-2.5 py-2 text-[11px]"
                >
                  <p class="font-medium tabular-nums text-[var(--tote-text)]">
                    {{ formatBackupResultMeta(lastRestoreResult) }}
                  </p>
                  <p class="mt-0.5 truncate font-mono text-[var(--tote-text-muted)]" :title="lastRestoreResult.path">
                    {{ lastRestoreResult.path }}
                  </p>
                </div>
              </div>
            </div>

            <!-- About -->
            <div v-else class="flex flex-col gap-5">
              <div class="flex flex-col gap-2.5">
                <div>
                  <h3 class="text-[13px] font-semibold text-[var(--tote-text)]">Updates</h3>
                  <p class="mt-0.5 text-[11px] tabular-nums text-[var(--tote-text-muted)]">Current version: v{{ currentVersion }}</p>
                </div>
                <div class="flex flex-wrap items-center gap-2">
                  <UButton
                    type="button"
                    size="xs"
                    color="neutral"
                    variant="soft"
                    icon="i-coolicons-reload-round"
                    :loading="checkingUpdates"
                    :disabled="installingUpdate"
                    @click="void runUpdateCheck()"
                  >
                    Check for updates
                  </UButton>
                  <template v-if="updateResult?.updateAvailable && canInstallInApp">
                    <UButton
                      type="button"
                      size="xs"
                      color="primary"
                      variant="soft"
                      icon="i-coolicons-download-round"
                      :loading="installingUpdate"
                      class="tabular-nums"
                      @click="void runInstallUpdate()"
                    >
                      {{ installUpdateLabel }}
                    </UButton>
                    <UButton
                      type="button"
                      size="xs"
                      color="neutral"
                      variant="ghost"
                      icon="i-coolicons-arrow-up-right-round"
                      :disabled="installingUpdate"
                      @click="void bridge.openExternalUrl(updateResult.releaseUrl)"
                    >
                      {{ updateError ? 'Download .msi' : 'Release notes' }}
                    </UButton>
                  </template>
                  <UButton
                    v-else-if="updateResult?.updateAvailable && isWindows"
                    type="button"
                    size="xs"
                    color="primary"
                    variant="soft"
                    icon="i-coolicons-arrow-up-right-round"
                    @click="void bridge.openExternalUrl(updateResult.releaseUrl)"
                  >
                    Download v{{ updateResult.latestVersion }}
                  </UButton>
                  <UButton
                    v-else-if="updateResult?.updateAvailable"
                    type="button"
                    size="xs"
                    color="neutral"
                    variant="ghost"
                    icon="i-coolicons-arrow-up-right-round"
                    @click="void bridge.openExternalUrl(updateResult.releaseUrl)"
                  >
                    Release notes
                  </UButton>
                  <span
                    v-else-if="updateResult && !updateResult.updateAvailable"
                    class="text-[11px] tabular-nums text-[var(--tote-text-muted)]"
                  >
                    You have the latest version (v{{ updateResult.latestVersion }}).
                  </span>
                </div>
                <p
                  v-if="updateError"
                  role="alert"
                  class="text-[11px] text-[var(--tote-danger)] [overflow-wrap:anywhere]"
                >
                  {{ updateError }}
                </p>
                <p
                  v-else-if="updateInstalledVersion"
                  role="status"
                  class="text-[11px] tabular-nums text-[var(--tote-text-muted)]"
                >
                  Update v{{ updateInstalledVersion }} downloaded. Follow the installer prompt to finish.
                </p>
                <p
                  v-else-if="installingUpdate && updateProgress?.stage === 'downloading' && updateProgress.total"
                  role="status"
                  aria-live="polite"
                  class="font-mono text-[11px] tabular-nums text-[var(--tote-text-muted)]"
                >
                  {{ formatBytes(updateProgress.downloaded) }} / {{ formatBytes(updateProgress.total) }}
                </p>
                <p
                  v-else-if="updateResult?.updateAvailable"
                  class="text-[11px] tabular-nums text-[var(--tote-text-muted)]"
                >
                  {{
                    canInstallInApp
                      ? `Downloads and installs v${updateResult.latestVersion}, then restarts Tote.`
                      : isWindows
                        ? 'Run the new .msi installer to update.'
                        : `v${updateResult.latestVersion} available. Update with your system package manager, or re-run the install command.`
                  }}
                </p>
                <label class="-mx-2 mt-1 flex cursor-pointer items-center justify-between gap-3 rounded-md px-2 py-1.5 transition-colors duration-100 hover:bg-[var(--tote-surface-hover)]">
                  <div class="min-w-0">
                    <p class="font-medium text-[var(--tote-text)]">
                      Check for updates automatically
                    </p>
                    <p class="text-[11px] text-[var(--tote-text-muted)]">
                      Notify once a day when a new release is available.
                    </p>
                  </div>
                  <USwitch
                    :model-value="store.autoUpdateCheck.value"
                    size="sm"
                    class="shrink-0"
                    @update:model-value="store.setAutoUpdateCheck($event)"
                  />
                </label>
              </div>

              <div class="flex flex-col gap-2.5 border-t border-[var(--tote-border)] pt-4">
                <div>
                  <h3 class="text-[13px] font-semibold text-[var(--tote-text)]">
                    Troubleshooting
                  </h3>
                  <p class="mt-0.5 text-[11px] text-[var(--tote-text-muted)]">
                    Logs stay on this device, and Tote strips secrets before writing them to disk.
                  </p>
                </div>
                <div class="flex flex-wrap items-center gap-2">
                  <UButton
                    type="button"
                    size="xs"
                    :color="copiedLogs ? 'primary' : 'neutral'"
                    variant="soft"
                    :icon="copiedLogs ? 'i-coolicons-check-round' : 'i-coolicons-copy-round'"
                    @click="void copyDiagnosticLog()"
                  >
                    {{ copiedLogs ? 'Copied log' : 'Copy diagnostic log' }}
                  </UButton>
                  <UButton
                    v-if="isTauri()"
                    type="button"
                    size="xs"
                    color="neutral"
                    variant="ghost"
                    icon="i-coolicons-folder-open-round"
                    @click="void openLogsFolder()"
                  >
                    Open logs folder
                  </UButton>
                </div>
              </div>
            </div>
          </form>
        </div>
      </div>
    </template>
  </UModal>
</template>
