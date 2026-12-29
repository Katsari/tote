<script setup lang="ts">
import type { CommandPaletteGroup } from '@nuxt/ui'
import {
  buildCollectionTree,
  formatCollectionBreadcrumb,
  normalizeCollectionPath,
} from '~/utils/collections'
import { clipTypeIcon, imageClipLabel } from '~/utils/format'

const store = useToteStore()

const open = computed({
  get: () => store.collectionPickerClip.value !== null,
  set: (value: boolean) => {
    if (!value) {
      store.collectionPickerClip.value = null
    }
  },
})

const clip = computed(() => store.collectionPickerClip.value)
const searchTerm = ref('')
const saving = ref(false)

const allCollectionNodes = computed(() =>
  buildCollectionTree(store.collections.value, store.collectionOrder.value),
)

watch(clip, (next) => {
  if (!next) return
  searchTerm.value = ''
})

async function assign(path: string | null) {
  const target = clip.value
  if (!target || saving.value) return
  saving.value = true
  try {
    await store.setCollection(target, path)
    open.value = false
  }
  finally {
    saving.value = false
  }
}

const normalizedQuery = computed(() => normalizeCollectionPath(searchTerm.value))

const hasExactMatch = computed(() => {
  const target = normalizedQuery.value?.toLowerCase()
  if (!target) return false
  return allCollectionNodes.value.some(node => node.path.toLowerCase() === target)
})

const groups = computed<CommandPaletteGroup[]>(() => {
  const currentPath = clip.value?.collection ?? null
  const result: CommandPaletteGroup[] = [
    {
      id: 'existing-collections',
      label: 'Collections',
      items: allCollectionNodes.value.map(node => ({
        id: `col-${node.path}`,
        label: node.depth > 0 ? formatCollectionBreadcrumb(node.path) : node.name,
        suffix: currentPath === node.path ? 'Current' : undefined,
        icon: currentPath === node.path
          ? 'i-coolicons-check-round'
          : node.depth > 0
            ? 'i-coolicons-arrow-down-right-round'
            : 'i-coolicons-folder-round',
        active: currentPath === node.path,
        disabled: saving.value,
        onSelect: () => {
          void assign(node.path)
        },
      })),
    },
  ]

  if (normalizedQuery.value && !hasExactMatch.value) {
    const nextPath = normalizedQuery.value
    result.push({
      id: 'create-collection',
      label: 'Create new',
      ignoreFilter: true,
      items: [
        {
          id: `create-${nextPath}`,
          label: `Create "${formatCollectionBreadcrumb(nextPath)}"`,
          suffix: 'Create and assign',
          icon: 'i-coolicons-folder-plus-round',
          disabled: saving.value,
          onSelect: () => {
            void assign(nextPath)
          },
        },
      ],
    })
  }

  return result
})
</script>

<template>
  <UModal
    v-model:open="open"
    title="Set collection"
    description="Pick an existing collection or type a new name to create one."
    :ui="{ content: 'max-w-lg overflow-hidden p-0 bg-[var(--tote-surface)]' }"
  >
    <template #content>
      <div class="flex min-w-0 flex-col bg-[var(--tote-surface)] text-[var(--tote-text)]">
        <div class="flex items-center justify-between gap-3 border-b border-[var(--tote-border)] px-4 py-3">
          <div class="min-w-0">
            <h2 class="text-sm font-semibold tracking-[-0.01em] text-balance">
              Set collection
            </h2>
            <p class="text-xs text-[var(--tote-text-muted)]">
              Use / to nest collections, like Work/Notes.
            </p>
          </div>
          <UButton
            size="xs"
            color="neutral"
            variant="ghost"
            icon="i-coolicons-close-round"
            class="shrink-0"
            aria-label="Close collection picker"
            @click="open = false"
          />
        </div>

        <div class="flex items-center justify-between gap-2.5 border-b border-[var(--tote-border)] px-4 py-2 text-xs">
          <div class="flex min-w-0 items-center gap-2">
            <UIcon
              v-if="clip"
              :name="clipTypeIcon(clip)"
              class="size-3.5 shrink-0 text-[var(--tote-text-muted)]"
            />
            <p class="truncate text-xs font-medium text-[var(--tote-text)]">
              {{ clip ? (clip.kind === 'image' ? imageClipLabel(clip) : clip.preview) : 'Selected clip' }}
            </p>
          </div>
          <span
            v-if="clip?.collection"
            class="shrink-0 text-[11px] font-medium text-[var(--tote-accent-text)]"
          >
            {{ formatCollectionBreadcrumb(clip.collection) }}
          </span>
        </div>

        <UCommandPalette
          v-model:search-term="searchTerm"
          :groups="groups"
          placeholder="Filter or type a new collection..."
          preserve-group-order
          :fuse="{ resultLimit: 50 }"
          :ui="{
            item: 'data-highlighted:not-data-disabled:before:bg-[var(--tote-surface-hover)]',
            itemLabel: 'min-w-0 truncate',
            itemLabelSuffix: 'shrink-0 text-[11px] text-[var(--tote-accent-text)]',
          }"
          class="h-64"
        />

        <div class="flex items-center justify-between gap-2 border-t border-[var(--tote-border)] px-4 py-2.5">
          <UButton
            v-if="clip?.collection"
            size="sm"
            color="neutral"
            variant="ghost"
            icon="i-coolicons-folder-close-round"
            :disabled="saving"
            @click="void assign(null)"
          >
            Remove from collection
          </UButton>
          <span v-else class="text-[11px] text-[var(--tote-text-muted)]">
            Press Enter to assign
          </span>
          <UButton
            size="sm"
            color="neutral"
            variant="ghost"
            @click="open = false"
          >
            Close
          </UButton>
        </div>
      </div>
    </template>
  </UModal>
</template>
