<script setup lang="ts">
import type { TabsItem } from '@nuxt/ui'
import type { ToteTab } from '~/types/tote'

const store = useToteStore()

const navItems: TabsItem[] = [
  { label: 'Clips', value: 'clips', icon: 'i-lucide-clipboard-list' },
  { label: 'Scratchpad', value: 'scratchpad', icon: 'i-lucide-notebook-pen' },
  { label: 'MCP', value: 'mcp', icon: 'i-lucide-plug' },
]

const activeTab = computed<ToteTab>({
  get: () => store.activeTab.value,
  set: (val) => {
    store.activeTab.value = val
  },
})

const transformDisabled = computed(() => !store.selectedClip.value || store.selectedClip.value.kind === 'image')

const navTabsUi = {
  list: 'bg-[var(--tote-surface-subtle)] border border-[var(--tote-border)] p-0.5',
  indicator: 'bg-[var(--tote-surface-selected)] border border-[var(--tote-border-strong)] shadow-none',
  trigger: 'text-[var(--tote-text-muted)] data-[state=active]:text-[var(--tote-text)] hover:text-[var(--tote-text)] data-[state=inactive]:hover:bg-[var(--tote-surface-hover)]',
}
</script>

<template>
  <header
    data-tauri-drag-region
    class="flex h-11 shrink-0 select-none items-center justify-between border-b border-[var(--tote-border)] bg-[var(--tote-surface)] px-3"
  >
    <div data-tauri-drag-region class="flex min-w-0 items-center gap-3">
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
        size="xs"
        variant="pill"
        color="neutral"
        :content="false"
        :ui="navTabsUi"
      />
    </div>

    <div class="flex shrink-0 items-center gap-1">
      <UTooltip
        v-if="store.activeTab.value === 'clips'"
        :text="transformDisabled ? 'Select a text or code clip to transform' : 'Transform clip (Ctrl+K)'"
      >
        <span class="inline-flex">
          <UButton
            size="xs"
            color="neutral"
            variant="ghost"
            icon="i-lucide-wand-sparkles"
            :disabled="transformDisabled"
            aria-label="Open transforms (Ctrl+K)"
            @click="store.paletteOpen.value = true"
          >
            <span class="hidden sm:inline">Transform</span>
            <template #trailing>
              <span class="hidden items-center gap-0.5 sm:inline-flex">
                <UKbd value="meta" size="sm" />
                <UKbd value="K" size="sm" />
              </span>
            </template>
          </UButton>
        </span>
      </UTooltip>

      <UTooltip :text="store.docked.value ? 'Auto-hide window when you click away (Ctrl+D)' : 'Keep window open when you click away (Ctrl+D)'">
        <UButton
          size="xs"
          :color="store.docked.value ? 'primary' : 'neutral'"
          :variant="store.docked.value ? 'soft' : 'ghost'"
          :icon="store.docked.value ? 'i-lucide-pin' : 'i-lucide-pin-off'"
          :aria-pressed="store.docked.value"
          :aria-label="store.docked.value ? 'Auto-hide window when you click away (Ctrl+D)' : 'Keep window open when you click away (Ctrl+D)'"
          @click="store.toggleDocked()"
        >
          <span class="hidden md:inline">{{ store.docked.value ? 'Docked' : 'Float' }}</span>
        </UButton>
      </UTooltip>

      <UTooltip text="Help and shortcuts (? or Ctrl+/)">
        <UButton
          size="xs"
          color="neutral"
          variant="ghost"
          icon="i-lucide-circle-help"
          aria-label="Help and shortcuts"
          @click="store.helpOpen.value = true"
        />
      </UTooltip>

      <UTooltip text="Settings (Ctrl+,)">
        <UButton
          size="xs"
          color="neutral"
          variant="ghost"
          icon="i-lucide-settings"
          aria-label="Open settings (Ctrl+,)"
          @click="store.settingsOpen.value = true"
        />
      </UTooltip>

      <UTooltip text="Toggle color theme (Ctrl+Shift+T)">
        <UColorModeButton
          size="xs"
          color="neutral"
          variant="ghost"
          aria-label="Toggle color theme (Ctrl+Shift+T)"
        />
      </UTooltip>
    </div>
  </header>
</template>
