<script setup lang="ts">
import type { AiProvider, AppSettings } from '~/types/tote'
import { writeSystemClipboard } from '~/composables/useToteBridge'
import { formatUserError } from '~/utils/format'
import {
  AI_PROVIDER_DEFAULTS,
  DEFAULT_AI_EFFORT_COMPLEX,
  DEFAULT_AI_EFFORT_QUICK,
  DEFAULT_APP_SETTINGS,
  GLOBAL_SHORTCUT_PRESETS,
  resolveProviderBaseUrl,
  resolveProviderChange,
} from '~/utils/aiConfig'

const HYPRLAND_CONFIG_SNIPPET = [
  '# ~/.config/hypr/bindings.conf (or hyprland.conf)',
  'exec-once = tote --hidden',
  'bindd = SUPER ALT, V, Tote, exec, tote --toggle',
  'windowrule = float on, move onscreen cursor -120 -142, size 860 540, match:class ^(tote|Tote)$',
].join('\n')

const store = useToteStore()
const toast = useToast()
const saving = ref(false)
const draft = ref<AppSettings>({ ...DEFAULT_APP_SETTINGS })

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

watch(open, (isOpen) => {
  if (isOpen) {
    store.settingsError.value = null
    const next = { ...store.appSettings.value }
    if (next.aiProvider !== 'disabled' && next.aiBaseUrl.trim()) {
      next.aiBaseUrl = resolveProviderBaseUrl(next.aiProvider, next.aiBaseUrl)
    }
    draft.value = next
  }
}, { immediate: true })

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
    await writeSystemClipboard(HYPRLAND_CONFIG_SNIPPET)
    toast.add({ title: 'Copied Hyprland config' })
  }
  catch (err) {
    toast.add({
      title: 'Copy failed',
      description: formatUserError(err, 'Try copying it again.'),
      color: 'error',
    })
  }
}

async function save() {
  if (saving.value) return
  saving.value = true
  try {
    const ok = await store.saveAppSettings({ ...draft.value })
    if (ok) {
      open.value = false
    }
  }
  finally {
    saving.value = false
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
        <div class="flex items-center justify-between gap-3 border-b border-[var(--tote-border)] px-4 py-3">
          <div class="min-w-0">
            <h2 class="text-sm font-semibold tracking-[-0.01em] text-balance">
              Settings
            </h2>
            <p class="text-xs text-[var(--tote-text-muted)]">
              Everything stays on this device. Secrets are hidden before sending text to AI.
            </p>
          </div>
          <UButton
            size="xs"
            color="neutral"
            variant="ghost"
            icon="i-lucide-x"
            class="shrink-0"
            aria-label="Close settings"
            @click="open = false"
          />
        </div>

        <form class="flex max-h-[75vh] flex-col gap-6 overflow-y-auto px-5 py-4 text-xs" @submit.prevent="void save()">
          <!-- BYOK AI -->
          <div class="flex flex-col gap-2.5">
            <h3 class="text-[13px] font-semibold text-[var(--tote-text)]">
              Optional AI
            </h3>

            <label class="flex flex-col gap-1">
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
              <label class="flex flex-col gap-1">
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

              <label class="flex flex-col gap-1">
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

              <label class="flex flex-col gap-1">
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

              <div class="grid grid-cols-2 gap-2.5">
                <label class="flex flex-col gap-1">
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

                <label class="flex flex-col gap-1">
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
              <span class="text-[11px] text-[var(--tote-text-muted)]">
                Quick: clean up, summarize, translate. Complex: explain error, agent prompt, screenshot, bundle. Values: provider-default, none, minimal, low, medium, high, xhigh, max.
              </span>
            </template>
          </div>

          <!-- Global shortcut -->
          <div class="flex flex-col gap-2.5">
            <div class="flex items-center justify-between gap-2">
              <h3 class="text-[13px] font-semibold text-[var(--tote-text)]">
                Global shortcut
              </h3>
              <span
                v-if="store.health.value"
                class="tote-meta-mono min-w-0 max-w-[200px] truncate font-mono text-[11px]"
                :class="store.health.value.shortcutRegistered ? 'text-[var(--tote-text-muted)]' : 'text-[var(--tote-danger)]'"
              >
                {{
                  store.health.value.shortcutRegistered
                    ? `Active: ${store.health.value.globalShortcut}`
                    : 'Not active'
                }}
              </span>
            </div>

            <div class="flex flex-wrap gap-1.5">
              <UButton
                v-for="preset in GLOBAL_SHORTCUT_PRESETS"
                :key="preset"
                type="button"
                size="xs"
                :color="draft.globalShortcut === preset ? 'primary' : 'neutral'"
                :variant="draft.globalShortcut === preset ? 'soft' : 'ghost'"
                class="tote-meta-mono rounded-md font-mono text-[11px]"
                @click="draft.globalShortcut = preset"
              >
                {{ preset }}
              </UButton>
            </div>

            <label class="flex flex-col gap-1">
              <span class="font-medium text-[var(--tote-text)]">Custom shortcut</span>
              <UInput
                v-model="draft.globalShortcut"
                size="sm"
                autocomplete="off"
                spellcheck="false"
                placeholder="Super+Alt+V"
                class="w-full font-mono"
              />
              <span class="text-[11px] text-[var(--tote-text-muted)]">
                Updates right away when you save. You can also set
                <span class="font-mono">TOTE_SHORTCUT</span> before launch.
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
            </label>

            <div
              v-if="store.health.value?.displayServer === 'wayland'"
              class="flex min-w-0 flex-col gap-1.5 rounded-md bg-[var(--tote-bg)] p-3"
            >
              <div class="flex min-w-0 items-start justify-between gap-2">
                <p class="min-w-0 text-[11px] leading-snug text-[var(--tote-text-muted)] [overflow-wrap:anywhere]">
                  Wayland uses your desktop shortcut settings. On Hyprland or Omarchy, paste this into your config:
                </p>
                <UButton
                  type="button"
                  size="xs"
                  color="neutral"
                  variant="ghost"
                  icon="i-lucide-copy"
                  class="shrink-0"
                  @click="void copyHyprlandConfig()"
                >
                  Copy
                </UButton>
              </div>
              <pre class="tote-meta-mono max-w-full overflow-x-auto font-mono text-[11px] leading-relaxed text-[var(--tote-text)]">{{ HYPRLAND_CONFIG_SNIPPET }}</pre>
            </div>
          </div>

          <!-- Clipboard & MCP -->
          <div class="flex flex-col gap-2.5">
            <h3 class="text-[13px] font-semibold text-[var(--tote-text)]">
              Clipboard and MCP
            </h3>

            <label class="flex flex-col gap-1">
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

            <label class="flex flex-col gap-1">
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
                Password managers and system keyrings (1Password, Bitwarden, KeePassXC, GNOME Secrets, Seahorse, KWallet, Proton Pass, and others) are ignored by default. Add extra app names separated by commas.
              </span>
            </label>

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

          <div class="flex items-center justify-end gap-2 pt-1">
            <UButton
              type="button"
              size="xs"
              color="neutral"
              variant="ghost"
              @click="open = false"
            >
              Cancel
            </UButton>
            <UButton
              type="submit"
              size="xs"
              color="primary"
              variant="solid"
              :loading="saving"
              :disabled="saving"
            >
              Save settings
            </UButton>
          </div>
        </form>
      </div>
    </template>
  </UModal>
</template>
