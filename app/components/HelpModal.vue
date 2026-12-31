<script setup lang="ts">
import { formatShortcutKeyCap, splitShortcutKeys } from '~/utils/format'

const store = useToteStore()

const open = computed({
  get: () => store.helpOpen.value,
  set: (val: boolean) => {
    store.helpOpen.value = val
  },
})

interface ShortcutItem {
  label: string
  keys: string[]
  altKeys?: string[]
  note?: string
  monoNote?: string
  range?: boolean
}

interface ShortcutGroup {
  title: string
  items: ShortcutItem[]
}

const displayServer = computed(() => store.health.value?.displayServer ?? null)

const shortcutGroups = computed<ShortcutGroup[]>(() => [
  {
    title: 'Clips',
    items: [
      { label: 'Paste selected', keys: ['Enter'] },
      { label: 'Copy selected', keys: ['Ctrl', 'Enter'] },
      { label: 'Paste plain text', keys: ['Shift', 'Enter'] },
      { label: 'Quick paste top 9', keys: ['1', '9'], range: true, note: 'or Alt+1 to 9 while searching' },
      { label: 'Toggle preview', keys: ['Ctrl', 'Space'], note: 'or Right arrow, double-click' },
      { label: 'Edit clip or image', keys: ['Ctrl', 'E'], altKeys: ['E'] },
      { label: 'Delete clip', keys: ['Del'], altKeys: ['Ctrl', 'Backspace'] },
    ],
  },
  {
    title: 'Transforms and bundles',
    items: [
      { label: 'Transform menu', keys: ['Ctrl', 'K'] },
      { label: 'Convert to Markdown', keys: ['Ctrl', 'M'] },
      { label: 'Pin clip', keys: ['Ctrl', 'P'] },
      { label: 'Add to bundle', keys: ['Ctrl', 'B'], note: '2+ clips to create' },
    ],
  },
  {
    title: 'Window',
    items: [
      {
        label: 'Open Tote',
        keys: splitShortcutKeys(store.health.value?.globalShortcut || store.appSettings.value.globalShortcut)
          .map(key => formatShortcutKeyCap(key, displayServer.value)),
        note: displayServer.value === 'wayland' ? 'set in desktop config' : undefined,
      },
      { label: 'Switch views', keys: ['Ctrl', '1'], note: 'or Ctrl+2, Ctrl+3' },
      { label: 'Keep window open', keys: ['Ctrl', 'D'] },
      { label: 'Switch theme', keys: ['Ctrl', 'Shift', 'T'] },
      { label: 'Settings', keys: ['Ctrl', ','] },
      { label: 'Help', keys: ['?'], altKeys: ['Ctrl', '/'] },
    ],
  },
])
</script>

<template>
  <UModal
    v-model:open="open"
    title="Help and shortcuts"
    description="Keyboard shortcuts and quick workflows for Tote."
    :ui="{ content: 'max-w-lg overflow-hidden p-0 bg-[var(--tote-surface)]' }"
  >
    <template #content>
      <div class="flex flex-col bg-[var(--tote-surface)] text-[var(--tote-text)]">
        <div class="flex items-center justify-between border-b border-[var(--tote-border)] px-5 py-3.5">
          <div>
            <h2 class="text-sm font-semibold tracking-[-0.01em]">
              Help and shortcuts
            </h2>
            <p class="mt-0.5 text-xs text-[var(--tote-text-muted)]">
              Keyboard shortcuts and quick workflows.
            </p>
          </div>
          <UTooltip text="Close (Esc)">
            <UButton
              size="xs"
              color="neutral"
              variant="ghost"
              icon="i-coolicons-close-round"
              aria-label="Close help"
              @click="open = false"
            />
          </UTooltip>
        </div>

        <div class="flex max-h-[75vh] flex-col gap-5 overflow-y-auto px-5 py-4 text-xs">
          <div v-for="group in shortcutGroups" :key="group.title">
            <h3 class="mb-2 text-[13px] font-semibold text-[var(--tote-text)]">
              {{ group.title }}
            </h3>
            <dl class="grid grid-cols-1 gap-x-5 gap-y-0.5 sm:grid-cols-2">
              <div
                v-for="item in group.items"
                :key="item.label"
                class="-mx-2 flex items-start justify-between gap-2 rounded-md px-2 py-1.5 transition-colors duration-100 hover:bg-[var(--tote-surface-hover)]"
              >
                <dt class="min-w-0">
                  <span class="text-[var(--tote-text)]">{{ item.label }}</span>
                  <span
                    v-if="item.note || item.monoNote"
                    class="block text-[11px] text-[var(--tote-text-muted)]"
                  >
                    {{ item.note }}<template v-if="item.note && item.monoNote">&nbsp;</template><span v-if="item.monoNote" class="font-mono">{{ item.monoNote }}</span>
                  </span>
                </dt>
                <dd class="flex shrink-0 flex-wrap items-center justify-end gap-0.5 pt-0.5">
                  <template v-if="item.range">
                    <UKbd :value="item.keys[0]" size="sm" />
                    <span class="px-0.5 text-[11px] text-[var(--tote-text-muted)]">to</span>
                    <UKbd :value="item.keys[1]" size="sm" />
                  </template>
                  <template v-else>
                    <UKbd v-for="k in item.keys" :key="k" :value="k" size="sm" />
                    <template v-if="item.altKeys">
                      <span class="px-0.5 text-[11px] text-[var(--tote-text-muted)]">or</span>
                      <UKbd v-for="k in item.altKeys" :key="`alt-${k}`" :value="k" size="sm" />
                    </template>
                  </template>
                </dd>
              </div>
            </dl>
          </div>

          <div class="flex flex-col gap-2 border-t border-[var(--tote-border)] pt-4">
            <h3 class="text-[13px] font-semibold text-[var(--tote-text)]">
              Quick workflows
            </h3>
            <ul class="flex flex-col gap-2 leading-relaxed text-[var(--tote-text-muted)]">
              <li class="text-pretty">
                <strong class="font-medium text-[var(--tote-text)]">Transform or clean up:</strong>
                Press <span class="whitespace-nowrap"><UKbd value="Ctrl" size="sm" /> <UKbd value="K" size="sm" /></span> to run offline transforms or AI actions on a clip or scratchpad, or <span class="whitespace-nowrap"><UKbd value="Ctrl" size="sm" /> <UKbd value="M" size="sm" /></span> to turn copied HTML and tables into Markdown.
              </li>
              <li class="text-pretty">
                <strong class="font-medium text-[var(--tote-text)]">Edit screenshots and text:</strong>
                Press <span class="whitespace-nowrap"><UKbd value="Ctrl" size="sm" /> <UKbd value="E" size="sm" /></span> on a screenshot to add arrows, steps, text, blur, or a backdrop on editable layers. Press it on a text or code clip to edit the clip directly.
              </li>
              <li class="text-pretty">
                <strong class="font-medium text-[var(--tote-text)]">Combine clips into a bundle:</strong>
                Press <span class="whitespace-nowrap"><UKbd value="Ctrl" size="sm" /> <UKbd value="B" size="sm" /></span> on 2 or more clips and click <span class="font-medium text-[var(--tote-text)]">Create bundle</span> to combine them into one Markdown clip.
              </li>
              <li class="text-pretty">
                <strong class="font-medium text-[var(--tote-text)]">Share with coding agents (MCP):</strong>
                Click <span class="font-medium text-[var(--tote-text)]">Share with agents</span> on clips or bundles so approved MCP clients can read them, and let agents send text or images back to your clipboard.
              </li>
            </ul>
          </div>
        </div>
      </div>
    </template>
  </UModal>
</template>
