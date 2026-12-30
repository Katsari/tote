<script setup lang="ts">
import type { TabsItem } from '@nuxt/ui'
import type { ToteTab } from '~/types/tote'

const store = useToteStore()

const navItems = computed<TabsItem[]>(() => [
  {
    label: 'Clips',
    value: 'clips',
    icon: activeTab.value === 'clips'
      ? 'i-coolicons-clipboard-list-duotone-round'
      : 'i-coolicons-clipboard-list-round',
  },
  {
    label: 'Scratchpad',
    value: 'scratchpad',
    icon: activeTab.value === 'scratchpad'
      ? 'i-coolicons-note-edit-duotone-round'
      : 'i-coolicons-note-edit-round',
  },
  {
    label: 'MCP',
    value: 'mcp',
    icon: activeTab.value === 'mcp'
      ? 'i-coolicons-plug-connected-duotone-round'
      : 'i-coolicons-plug-connected-round',
    badge: store.pendingMcpClientsCount.value > 0
      ? {
          label: String(store.pendingMcpClientsCount.value),
          color: 'primary' as const,
          variant: 'soft' as const,
          size: 'sm' as const,
          class: 'font-mono tabular-nums',
        }
      : undefined,
  },
])

const activeTab = computed<ToteTab>({
  get: () => store.activeTab.value,
  set: (val) => {
    store.activeTab.value = val
  },
})

const showTransformButton = computed(() =>
  store.activeTab.value === 'clips' || store.activeTab.value === 'scratchpad',
)

const transformDisabled = computed(() => store.activeTransformTarget.value === null)

const transformTooltip = computed(() => {
  if (store.activeTab.value === 'scratchpad') {
    return transformDisabled.value
      ? 'Type or paste text in this tab to transform'
      : 'Transform tab (Ctrl+K)'
  }
  return transformDisabled.value
    ? 'Select a text or code clip to transform'
    : 'Transform clip (Ctrl+K)'
})

const navTabsUi = {
  list: 'bg-[var(--tote-surface-subtle)] p-0.5 rounded-md',
  // Use transform (not CSS translate with nested custom properties) for smooth WebKitGTK interpolation.
  indicator: 'inset-y-0.5 bg-[var(--tote-surface-selected)] shadow-none rounded-sm translate-x-0 [transform:translateX(var(--reka-tabs-indicator-position))] transition-[transform,width] duration-150 ease-[var(--tote-ease)] motion-reduce:transition-none',
  // Neutralize Nuxt UI's neutral outline-inverted/25 and transition-colors (which flashes white on focus in WebKitGTK).
  trigger: 'group px-2.5 text-[13px] text-[var(--tote-text-muted)] data-[state=active]:text-[var(--tote-text)] hover:text-[var(--tote-text)] data-[state=inactive]:hover:bg-[var(--tote-surface-hover)] rounded-sm outline-transparent focus:outline-none focus-visible:outline-2 focus-visible:outline-[var(--tote-accent)] focus-visible:-outline-offset-2 transition-[color,background-color] duration-150 before:hidden',
  leadingIcon: 'group-data-[state=active]:text-[var(--tote-accent-text)] transition-colors duration-150',
}
</script>

<template>
  <header
    data-tauri-drag-region
    class="flex h-12 shrink-0 select-none items-center justify-between bg-[var(--tote-surface)] px-3.5"
  >
    <div data-tauri-drag-region class="flex min-w-0 items-center gap-3.5">
      <span
        data-tauri-drag-region
        title="Tote"
        aria-label="Tote"
        class="inline-flex shrink-0 items-center justify-center"
      >
        <svg
          viewBox="0 0 128 128"
          width="20"
          height="20"
          fill="none"
          aria-hidden="true"
          class="pointer-events-none shrink-0"
        >
          <rect x="20" y="20" width="88" height="24" rx="12" fill="var(--tote-text)" />
          <rect x="20" y="54" width="24" height="24" rx="12" fill="var(--tote-text)" opacity="0.34" />
          <rect x="52" y="54" width="24" height="54" rx="12" fill="var(--tote-text)" />
          <rect x="84" y="54" width="24" height="24" rx="12" fill="var(--tote-accent)" />
        </svg>
      </span>
      <UTabs
        v-model="activeTab"
        :items="navItems"
        size="sm"
        variant="pill"
        color="neutral"
        :content="false"
        :ui="navTabsUi"
      />
    </div>

    <div class="flex shrink-0 items-center gap-1.5">
      <UTooltip
        v-if="showTransformButton"
        :text="transformTooltip"
      >
        <span class="inline-flex">
          <UButton
            size="sm"
            color="neutral"
            variant="ghost"
            :icon="transformDisabled ? 'i-coolicons-magic-wand-round' : 'i-coolicons-magic-wand-duotone-round'"
            :ui="{ leadingIcon: transformDisabled ? '' : 'text-[var(--tote-accent-text)]' }"
            :disabled="transformDisabled"
            aria-label="Open transforms (Ctrl+K)"
            @click="store.paletteOpen.value = true"
          >
            <span class="hidden sm:inline">Transform</span>
          </UButton>
        </span>
      </UTooltip>

      <UTooltip :text="store.docked.value ? 'Switch to auto-hide when you click away (Ctrl+D)' : 'Keep window open when you click away (Ctrl+D)'">
        <UButton
          size="sm"
          :color="store.docked.value ? 'primary' : 'neutral'"
          :variant="store.docked.value ? 'soft' : 'ghost'"
          :icon="store.docked.value ? 'i-coolicons-window-lock-corner-duotone-round' : 'i-coolicons-window-round'"
          :aria-pressed="store.docked.value"
          :aria-label="store.docked.value ? 'Switch to auto-hide when you click away (Ctrl+D)' : 'Keep window open when you click away (Ctrl+D)'"
          @click="store.toggleDocked()"
        >
          <span class="hidden md:inline">{{ store.docked.value ? 'Keep open' : 'Auto-hide' }}</span>
        </UButton>
      </UTooltip>

      <UTooltip text="Toggle color theme (Ctrl+Shift+T)">
        <UColorModeButton
          size="sm"
          color="neutral"
          variant="ghost"
          :ui="{ leadingIcon: 'size-[18px]' }"
          aria-label="Toggle color theme (Ctrl+Shift+T)"
        />
      </UTooltip>

      <UTooltip text="Help and shortcuts (? or Ctrl+/)">
        <UButton
          size="sm"
          color="neutral"
          variant="ghost"
          icon="i-coolicons-circle-help-round"
          :ui="{ leadingIcon: 'size-[18px]' }"
          aria-label="Help and shortcuts"
          @click="store.helpOpen.value = true"
        />
      </UTooltip>

      <UTooltip text="Settings (Ctrl+,)">
        <UButton
          size="sm"
          color="neutral"
          variant="ghost"
          icon="i-coolicons-settings-round"
          :ui="{ leadingIcon: 'size-[18px]' }"
          aria-label="Open settings (Ctrl+,)"
          @click="store.openSettings('general')"
        />
      </UTooltip>
    </div>
  </header>
</template>
