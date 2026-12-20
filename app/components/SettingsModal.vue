<script setup lang="ts">
import type { AiProvider, AppSettings, ClipSortOrder } from '~/types/tote'
import { isTauri, useToteBridge, writeSystemClipboard } from '~/composables/useToteBridge'
import {
  activeModifiersFromKeyboardEvent,
  formatShortcutKeyCap,
  formatShortcutLabel,
  formatUserError,
  isSuperKeyEvent,
  shortcutFromKeyboardEvent,
  splitShortcutKeys,
} from '~/utils/format'
import {
  AI_PROVIDER_DEFAULTS,
  DEFAULT_AI_EFFORT_COMPLEX,
  DEFAULT_AI_EFFORT_QUICK,
  DEFAULT_APP_SETTINGS,
  DEFAULT_GLOBAL_SHORTCUT,
  GLOBAL_SHORTCUT_PRESETS,
  resolveProviderBaseUrl,
  resolveProviderChange,
} from '~/utils/aiConfig'

const OMARCHY_LUA_SNIPPET = [
  '-- ~/.config/hypr/bindings.lua',
  'o.bind("SUPER + ALT + V", "Tote", "tote --toggle")',
  '',
  '-- ~/.config/hypr/autostart.lua',
  'o.launch_on_start("tote --hidden")',
  '',
  '-- ~/.config/hypr/hyprland.lua',
  'o.window("tote", { float = true, center = true, size = { 860, 540 } })',
].join('\n')

const HYPRLAND_CONF_SNIPPET = [
  '# ~/.config/hypr/bindings.conf (or hyprland.conf)',
  'exec-once = tote --hidden',
  'bindd = SUPER ALT, V, Tote, exec, tote --toggle',
  'windowrule = float on, move onscreen cursor -120 -142, size 860 540, match:class ^(tote|Tote)$',
].join('\n')

const waylandSnippetFormat = ref<'omarchy-lua' | 'hyprland-conf'>('omarchy-lua')
const activeWaylandSnippet = computed(() =>
  waylandSnippetFormat.value === 'omarchy-lua' ? OMARCHY_LUA_SNIPPET : HYPRLAND_CONF_SNIPPET,
)
const isWayland = computed(() => store.health.value?.displayServer === 'wayland')
const isWindows = computed(() => store.health.value?.displayServer === 'windows')
const displayServer = computed(() => store.health.value?.displayServer ?? null)

const store = useToteStore()
const bridge = useToteBridge()
const toast = useToast()
const copiedLogs = ref(false)
let copiedLogsTimer: ReturnType<typeof setTimeout> | null = null
const saveState = ref<'idle' | 'saving' | 'saved' | 'error'>('idle')
const draft = ref<AppSettings>({ ...DEFAULT_APP_SETTINGS })
const recordingShortcut = ref(false)
const liveShortcutModifiers = ref<string[]>([])
const shortcutRecorderRef = ref<HTMLElement | null>(null)
let heldSuperKey = false
let hydratingDraft = false
let lastSavedSnapshot = ''
let debounceTimer: ReturnType<typeof setTimeout> | null = null
let savedBadgeTimer: ReturnType<typeof setTimeout> | null = null
let saveQueue: Promise<void> = Promise.resolve()

function clearTimers() {
  if (debounceTimer) {
    clearTimeout(debounceTimer)
    debounceTimer = null
  }
  if (savedBadgeTimer) {
    clearTimeout(savedBadgeTimer)
    savedBadgeTimer = null
  }
  if (copiedLogsTimer) {
    clearTimeout(copiedLogsTimer)
    copiedLogsTimer = null
  }
}

onBeforeUnmount(clearTimers)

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

const open = computed({
  get: () => store.settingsOpen.value,
  set: (val: boolean) => {
    store.settingsOpen.value = val
  },
})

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

watch(open, (isOpen) => {
  if (isOpen) {
    clearTimers()
    store.settingsError.value = null
    saveState.value = 'idle'
    stopShortcutRecording()
    const next = { ...store.appSettings.value }
    if (next.aiProvider !== 'disabled' && next.aiBaseUrl.trim()) {
      next.aiBaseUrl = resolveProviderBaseUrl(next.aiProvider, next.aiBaseUrl)
    }
    hydratingDraft = true
    draft.value = next
    lastSavedSnapshot = JSON.stringify(next)
    nextTick(() => {
      hydratingDraft = false
    })
  }
  else {
    stopShortcutRecording()
    if (debounceTimer) {
      clearTimeout(debounceTimer)
      debounceTimer = null
      void persistDraft()
    }
  }
}, { immediate: true })

function persistDraft(): Promise<void> {
  const snapshot = { ...draft.value }
  const encoded = JSON.stringify(snapshot)
  if (encoded === lastSavedSnapshot) return saveQueue

  saveQueue = saveQueue.then(async () => {
    const latest = { ...draft.value }
    const latestEncoded = JSON.stringify(latest)
    if (latestEncoded === lastSavedSnapshot) return
    saveState.value = 'saving'
    if (savedBadgeTimer) {
      clearTimeout(savedBadgeTimer)
      savedBadgeTimer = null
    }
    const ok = await store.saveAppSettings(latest, { silent: true })
    if (ok) {
      lastSavedSnapshot = latestEncoded
      saveState.value = 'saved'
      savedBadgeTimer = setTimeout(() => {
        if (saveState.value === 'saved') saveState.value = 'idle'
        savedBadgeTimer = null
      }, 1500)
    }
    else {
      saveState.value = 'error'
    }
  })
  return saveQueue
}

function scheduleDebouncedSave() {
  if (hydratingDraft || !open.value) return
  if (debounceTimer) clearTimeout(debounceTimer)
  debounceTimer = setTimeout(() => {
    debounceTimer = null
    void persistDraft()
  }, 450)
}

// Instant auto-save for toggles, selects, and recorded global shortcuts.
watch(
  () => [
    draft.value.aiProvider,
    draft.value.aiEffortQuick,
    draft.value.aiEffortComplex,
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
    if (hydratingDraft || !open.value) return
    if (debounceTimer) {
      clearTimeout(debounceTimer)
      debounceTimer = null
    }
    void persistDraft()
  },
)

// Debounced auto-save for free-text inputs (flushed on blur or modal close).
watch(
  () => [
    draft.value.aiApiKey,
    draft.value.aiBaseUrl,
    draft.value.aiModel,
    draft.value.ignoredApps,
  ],
  () => {
    scheduleDebouncedSave()
  },
)

const activeDefaults = computed(() => {
  if (draft.value.aiProvider === 'disabled') return null
  return AI_PROVIDER_DEFAULTS[draft.value.aiProvider]
})

function handleProviderChange(provider: AiProvider) {
  const next = resolveProviderChange(draft.value, provider)
  draft.value.aiProvider = next.aiProvider
  draft.value.aiBaseUrl = next.aiBaseUrl
  draft.value.aiModel = next.aiModel
}

async function copyHyprlandConfig() {
  try {
    await writeSystemClipboard(activeWaylandSnippet.value)
    toast.add({ title: waylandSnippetFormat.value === 'omarchy-lua' ? 'Copied Omarchy config' : 'Copied Hyprland config' })
  }
  catch (err) {
    toast.add({
      title: 'Copy failed',
      description: formatUserError(err, 'Try copying it again.'),
      color: 'error',
    })
  }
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
    title="Settings"
    description="Change your shortcut, AI provider, and privacy options."
    :ui="{ content: 'max-w-md overflow-hidden p-0 bg-[var(--tote-surface)]' }"
  >
    <template #content>
      <div class="flex flex-col bg-[var(--tote-surface)] text-[var(--tote-text)]">
        <div class="flex items-center justify-between gap-3 border-b border-[var(--tote-border)] px-5 py-3.5">
          <div class="min-w-0">
            <h2 class="text-sm font-semibold tracking-[-0.01em] text-balance">
              Settings
            </h2>
            <p class="mt-0.5 text-xs text-[var(--tote-text-muted)]">
              Everything stays on this device.
            </p>
          </div>
          <div class="flex shrink-0 items-center gap-2">
            <span
              v-if="saveState !== 'idle'"
              role="status"
              aria-live="polite"
              class="tote-meta-mono font-mono text-[11px]"
              :class="saveState === 'error' ? 'text-[var(--tote-danger)]' : 'text-[var(--tote-text-muted)]'"
            >
              {{ saveState === 'saving' ? 'Saving...' : saveState === 'saved' ? 'Saved' : 'Error' }}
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

        <form class="flex max-h-[75vh] flex-col gap-6 overflow-y-auto px-5 py-4 text-xs" @submit.prevent="void persistDraft()">
          <div class="flex flex-col gap-3.5">
            <h3 class="text-[13px] font-semibold text-[var(--tote-text)]">
              Optional AI
            </h3>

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
                  type="password"
                  size="sm"
                  autocomplete="off"
                  spellcheck="false"
                  :placeholder="activeDefaults?.requiresKey ? 'Paste your API key' : 'Leave blank for local Ollama'"
                  class="w-full font-mono"
                />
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
                    <span class="font-medium text-[var(--tote-text)]">Quick tasks effort</span>
                    <UInput
                      v-model="draft.aiEffortQuick"
                      size="sm"
                      autocomplete="off"
                      spellcheck="false"
                      :placeholder="DEFAULT_AI_EFFORT_QUICK"
                      class="w-full font-mono"
                    />
                  </label>

                  <label class="flex flex-col gap-1.5">
                    <span class="font-medium text-[var(--tote-text)]">Complex tasks effort</span>
                    <UInput
                      v-model="draft.aiEffortComplex"
                      size="sm"
                      autocomplete="off"
                      spellcheck="false"
                      :placeholder="DEFAULT_AI_EFFORT_COMPLEX"
                      class="w-full font-mono"
                    />
                  </label>
                </div>
                <span class="text-[11px] leading-snug text-[var(--tote-text-muted)]">
                  Quick: clean up, summarize, translate. Complex: explain error, agent prompt, screenshot, bundle. Values: provider-default, none, minimal, low, medium, high, xhigh, max.
                </span>
              </div>
            </template>
          </div>

          <div class="flex flex-col gap-3 border-t border-[var(--tote-border)] pt-5">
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
                    ? 'Applies right away. Avoid reserved Windows keys like Win+V or Win+L.'
                    : 'Applies right away. Overridden if '
                }}<template v-if="!isWindows"><span class="font-mono">TOTE_SHORTCUT</span> is set.</template>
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
                  color="neutral"
                  variant="ghost"
                  icon="i-coolicons-copy-round"
                  class="shrink-0"
                  @click="void copyHyprlandConfig()"
                >
                  Copy
                </UButton>
              </div>
              <div class="flex items-center gap-1">
                <button
                  type="button"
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

          <div class="flex flex-col gap-4 border-t border-[var(--tote-border)] pt-5">
            <h3 class="text-[13px] font-semibold text-[var(--tote-text)]">
              Clipboard and MCP
            </h3>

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
                  Pinned, collected, and agent-shared clips are always kept.
                </span>
              </label>

              <label class="flex flex-col gap-1.5">
                <span class="font-medium text-[var(--tote-text)]">All types order</span>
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

            <div class="flex flex-col gap-1 border-t border-[var(--tote-border)] pt-3.5">
              <label class="-mx-2 flex cursor-pointer items-center justify-between gap-3 rounded-md px-2 py-1.5 transition-colors duration-100 hover:bg-[var(--tote-surface-hover)]">
                <div class="min-w-0">
                  <p class="font-medium text-[var(--tote-text)]">
                    Start on login
                  </p>
                  <p class="text-[11px] text-[var(--tote-text-muted)]">
                    Launch Tote quietly in the tray when you sign in.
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
                    Click a row to copy right away. Double-click or press Ctrl+Space to preview.
                  </p>
                </div>
                <USwitch v-model="draft.clickToCopy" size="sm" class="shrink-0" />
              </label>

              <label class="-mx-2 flex cursor-pointer items-center justify-between gap-3 rounded-md px-2 py-1.5 transition-colors duration-100 hover:bg-[var(--tote-surface-hover)]">
                <div class="min-w-0">
                  <p class="font-medium text-[var(--tote-text)]">
                    Allow latest clip
                  </p>
                  <p class="text-[11px] text-[var(--tote-text-muted)]">
                    Lets approved agents read your most recent clip. When off, they can only read pinned or shared clips.
                  </p>
                </div>
                <USwitch v-model="draft.mcpAllowReadLatest" size="sm" class="shrink-0" />
              </label>
            </div>
          </div>

          <div class="flex flex-col gap-2.5 border-t border-[var(--tote-border)] pt-5">
            <div>
              <h3 class="text-[13px] font-semibold text-[var(--tote-text)]">
                Troubleshooting
              </h3>
              <p class="mt-0.5 text-[11px] text-[var(--tote-text-muted)]">
                Logs stay on this device and strip secrets before writing to disk.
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
        </form>
      </div>
    </template>
  </UModal>
</template>
