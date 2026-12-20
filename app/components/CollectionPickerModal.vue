<script setup lang="ts">
import {
  DEFAULT_COLLECTIONS,
  buildCollectionTree,
  formatCollectionBreadcrumb,
  formatCollectionMenuLabel,
  joinCollectionPath,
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
const parentCollection = ref<string>('__none__')
const newName = ref('')
const saving = ref(false)

const allCollectionNodes = computed(() =>
  buildCollectionTree([...DEFAULT_COLLECTIONS, ...store.collections.value], store.collectionOrder.value),
)

const parentOptions = computed(() => [
  { label: 'None', value: '__none__' },
  ...allCollectionNodes.value.map(node => ({
    label: formatCollectionMenuLabel(node),
    value: node.path,
  })),
])

const resolvedNewPath = computed(() => {
  const parent = parentCollection.value === '__none__' ? null : parentCollection.value
  return joinCollectionPath(parent, newName.value)
})

const canSubmitNew = computed(() => Boolean(normalizeCollectionPath(newName.value)))

watch(clip, (next) => {
  if (!next) return
  newName.value = ''
  parentCollection.value = next.collection && allCollectionNodes.value.some(n => n.path === next.collection)
    ? next.collection
    : '__none__'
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

function submitNew() {
  if (!canSubmitNew.value || !resolvedNewPath.value) return
  void assign(resolvedNewPath.value)
}
</script>

<template>
  <UModal
    v-model:open="open"
    title="Set collection"
    description="Pick an existing collection or create a sub-collection."
    :ui="{ content: 'max-w-lg overflow-hidden p-0 bg-[var(--tote-surface)]' }"
  >
    <template #content>
      <div class="flex flex-col bg-[var(--tote-surface)] text-[var(--tote-text)]">
        <div class="flex items-center justify-between gap-3 border-b border-[var(--tote-border)] px-4 py-3">
          <div class="min-w-0">
            <h2 class="text-sm font-semibold tracking-[-0.01em] text-balance">
              Set collection
            </h2>
            <p class="text-xs text-[var(--tote-text-muted)]">
              Pick an existing collection or create a sub-collection.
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

        <div class="flex max-h-[75vh] flex-col gap-4 overflow-y-auto px-5 py-4 text-xs">
          <div class="flex items-center justify-between gap-2.5 border-b border-[var(--tote-border)] pb-3">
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

          <form class="space-y-2.5" @submit.prevent="submitNew">
            <div class="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
              <label class="flex flex-col gap-1">
                <span class="font-medium text-[var(--tote-text)]">Parent</span>
                <USelect
                  v-model="parentCollection"
                  :items="parentOptions"
                  value-key="value"
                  label-key="label"
                  size="sm"
                  class="w-full"
                />
              </label>
              <label class="flex flex-col gap-1">
                <span class="font-medium text-[var(--tote-text)]">New name</span>
                <UInput
                  v-model="newName"
                  size="sm"
                  placeholder="Name or Parent/Name"
                  autofocus
                  class="w-full"
                />
              </label>
            </div>

            <div class="flex items-center justify-between gap-2">
              <p class="min-w-0 truncate text-[11px] text-[var(--tote-text-muted)]">
                <template v-if="canSubmitNew && resolvedNewPath">
                  Path: <span class="font-medium text-[var(--tote-text)]">{{ formatCollectionBreadcrumb(resolvedNewPath) }}</span>
                </template>
                <template v-else>
                  Use / to nest levels directly, or pick a parent above.
                </template>
              </p>
              <UButton
                type="submit"
                size="xs"
                color="primary"
                variant="soft"
                icon="i-coolicons-folder-plus-round"
                :disabled="!canSubmitNew || saving"
                :loading="saving"
              >
                Create & assign
              </UButton>
            </div>
          </form>

          <div class="pt-1">
            <p class="mb-1.5 text-[13px] font-semibold text-[var(--tote-text)]">
              Existing collections
            </p>
            <div class="max-h-52 space-y-0.5 overflow-y-auto pr-1">
              <button
                v-for="node in allCollectionNodes"
                :key="node.path"
                type="button"
                :disabled="saving"
                class="flex w-full items-center justify-between gap-2 rounded-md px-2 py-1.5 text-left text-xs transition-colors hover:bg-[var(--ui-bg-elevated)]"
                :class="clip?.collection === node.path
                  ? 'bg-[var(--tote-accent-soft)] font-medium text-[var(--tote-accent-text)]'
                  : 'text-[var(--tote-text)]'"
                :style="{ paddingLeft: `${8 + node.depth * 14}px` }"
                @click="void assign(node.path)"
              >
                <span class="flex min-w-0 items-center gap-1.5 truncate">
                  <UIcon
                    :name="node.depth > 0 ? 'i-coolicons-arrow-down-right-round' : 'i-coolicons-folder-round'"
                    class="size-3.5 shrink-0"
                    :class="clip?.collection === node.path ? 'text-[var(--tote-accent-text)]' : 'text-[var(--tote-text-muted)]'"
                  />
                  <span class="truncate">{{ node.name }}</span>
                </span>
                <UIcon
                  v-if="clip?.collection === node.path"
                  name="i-coolicons-check-round"
                  class="size-3.5 shrink-0"
                />
              </button>
            </div>
          </div>
        </div>

        <div class="flex items-center justify-between gap-2 border-t border-[var(--tote-border)] px-4 py-3">
          <UButton
            v-if="clip?.collection"
            size="sm"
            color="neutral"
            variant="ghost"
            icon="i-coolicons-folder-close-round"
            :disabled="saving"
            @click="void assign(null)"
          >
            Remove
          </UButton>
          <div v-else />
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
