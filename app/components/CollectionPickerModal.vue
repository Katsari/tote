<script setup lang="ts">
import {
  DEFAULT_COLLECTIONS,
  buildCollectionTree,
  formatCollectionBreadcrumb,
  formatCollectionMenuLabel,
  joinCollectionPath,
  normalizeCollectionPath,
} from '~/utils/collections'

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
  buildCollectionTree([...DEFAULT_COLLECTIONS, ...store.collections.value]),
)

const parentOptions = computed(() => [
  { label: 'Top level (no parent)', value: '__none__' },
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
    :ui="{ content: 'max-w-md', body: 'p-4', footer: 'justify-between gap-2 px-4 py-3' }"
  >
    <template #body>
      <div class="space-y-4">
        <div class="rounded-md border border-[var(--tote-border)] bg-[var(--tote-surface)] px-3 py-2">
          <p class="truncate text-xs text-[var(--tote-text-muted)]">
            {{ clip?.preview || 'Selected clip' }}
          </p>
          <p v-if="clip?.collection" class="mt-1 text-[11px] font-medium text-[var(--tote-accent)]">
            Current: {{ formatCollectionBreadcrumb(clip.collection) }}
          </p>
        </div>

        <form class="space-y-2.5" @submit.prevent="submitNew">
          <div class="grid grid-cols-1 gap-2 sm:grid-cols-2">
            <div>
              <label class="mb-1 block text-xs font-medium text-[var(--tote-text)]">Parent</label>
              <USelect
                v-model="parentCollection"
                :items="parentOptions"
                size="sm"
                class="w-full"
              />
            </div>
            <div>
              <label class="mb-1 block text-xs font-medium text-[var(--tote-text)]">New name</label>
              <UInput
                v-model="newName"
                size="sm"
                placeholder="e.g. Client A or Work/SQL"
                autofocus
                class="w-full"
              />
            </div>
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
              icon="i-lucide-folder-plus"
              :disabled="!canSubmitNew || saving"
              :loading="saving"
            >
              Create & assign
            </UButton>
          </div>
        </form>

        <div class="border-t border-[var(--tote-border)] pt-3">
          <p class="mb-1.5 text-[11px] font-medium uppercase tracking-wide text-[var(--tote-text-muted)]">
            Existing collections
          </p>
          <div class="max-h-48 space-y-0.5 overflow-y-auto pr-1">
            <button
              v-for="node in allCollectionNodes"
              :key="node.path"
              type="button"
              :disabled="saving"
              class="flex w-full items-center justify-between gap-2 rounded-md px-2 py-1.5 text-left text-xs transition-colors hover:bg-[var(--ui-bg-elevated)]"
              :class="clip?.collection === node.path
                ? 'bg-[var(--tote-accent-soft)] font-medium text-[var(--tote-accent)]'
                : 'text-[var(--tote-text)]'"
              :style="{ paddingLeft: `${8 + node.depth * 14}px` }"
              @click="void assign(node.path)"
            >
              <span class="flex min-w-0 items-center gap-1.5 truncate">
                <UIcon
                  :name="node.depth > 0 ? 'i-lucide-corner-down-right' : 'i-lucide-folder'"
                  class="size-3.5 shrink-0 opacity-75"
                />
                <span class="truncate">{{ node.name }}</span>
              </span>
              <UIcon
                v-if="clip?.collection === node.path"
                name="i-lucide-check"
                class="size-3.5 shrink-0"
              />
            </button>
          </div>
        </div>
      </div>
    </template>

    <template #footer>
      <UButton
        v-if="clip?.collection"
        size="sm"
        color="neutral"
        variant="ghost"
        icon="i-lucide-folder-x"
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
    </template>
  </UModal>
</template>
