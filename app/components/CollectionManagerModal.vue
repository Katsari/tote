<script setup lang="ts">
import {
  buildCollectionTree,
  formatCollectionBreadcrumb,
  formatCollectionMenuLabel,
  isDescendantOrSameCollection,
  joinCollectionPath,
  moveCollectionSibling,
  normalizeCollectionPath,
  reorderCollectionSibling,
} from '~/utils/collections'

const DRAG_THRESHOLD_PX = 4

const store = useToteStore()

const open = computed({
  get: () => store.collectionManagerOpen.value,
  set: (value: boolean) => {
    store.collectionManagerOpen.value = value
  },
})

const tree = computed(() => buildCollectionTree(store.collections.value, store.collectionOrder.value))

const siblingMeta = computed(() => {
  const byParent = new Map<string, string[]>()
  for (const node of tree.value) {
    const key = node.parent ?? ''
    const arr = byParent.get(key)
    if (arr) arr.push(node.path)
    else byParent.set(key, [node.path])
  }
  const meta = new Map<string, { idx: number, count: number }>()
  for (const list of byParent.values()) {
    for (let i = 0; i < list.length; i++) {
      meta.set(list[i]!, { idx: i, count: list.length })
    }
  }
  return meta
})

const renamingPath = ref<string | null>(null)
const renameDraft = ref('')
const mergingPath = ref<string | null>(null)
const mergeTarget = ref<string>('')
const deletingPath = ref<string | null>(null)
const busy = ref(false)

const pendingDrag = ref<{ path: string, startY: number, pointerId: number } | null>(null)
const draggingPath = ref<string | null>(null)
const dropZone = ref<{ path: string, mode: 'before' | 'inside' | 'after' } | null>(null)
const topDropActive = ref(false)

function clearDrag() {
  pendingDrag.value = null
  draggingPath.value = null
  dropZone.value = null
  topDropActive.value = false
  window.removeEventListener('pointermove', handlePointerMove)
  window.removeEventListener('pointerup', handlePointerUp)
  window.removeEventListener('pointercancel', clearDrag)
}

function clearRowModes() {
  renamingPath.value = null
  renameDraft.value = ''
  mergingPath.value = null
  mergeTarget.value = ''
  deletingPath.value = null
}

watch(open, (isOpen) => {
  if (!isOpen) {
    clearRowModes()
    clearDrag()
  }
})

onBeforeUnmount(() => {
  clearDrag()
})

function startRename(path: string, currentName: string) {
  clearRowModes()
  renamingPath.value = path
  renameDraft.value = currentName
}

async function submitRename(oldPath: string) {
  const node = tree.value.find(n => n.path === oldPath)
  const cleanName = normalizeCollectionPath(renameDraft.value)
  if (!node || !cleanName || busy.value) return
  const nextPath = cleanName.includes('/')
    ? cleanName
    : (joinCollectionPath(node.parent, cleanName) ?? cleanName)
  if (nextPath === oldPath) {
    clearRowModes()
    return
  }
  busy.value = true
  try {
    const ok = await store.renameCollection(oldPath, nextPath)
    if (ok) clearRowModes()
  }
  finally {
    busy.value = false
  }
}

function mergeOptionsFor(sourcePath: string) {
  return tree.value
    .filter(n => !isDescendantOrSameCollection(sourcePath, n.path))
    .map(n => ({
      label: formatCollectionMenuLabel(n),
      value: n.path,
    }))
}

function startMerge(path: string) {
  clearRowModes()
  const opts = mergeOptionsFor(path)
  if (opts.length === 0) return
  mergingPath.value = path
  mergeTarget.value = opts[0]!.value
}

async function submitMerge(sourcePath: string) {
  if (!mergeTarget.value || busy.value) return
  busy.value = true
  try {
    const ok = await store.renameCollection(sourcePath, mergeTarget.value)
    if (ok) clearRowModes()
  }
  finally {
    busy.value = false
  }
}

function startDelete(path: string) {
  clearRowModes()
  deletingPath.value = path
}

async function confirmDelete(path: string) {
  if (busy.value) return
  busy.value = true
  try {
    const ok = await store.deleteCollection(path)
    if (ok) clearRowModes()
  }
  finally {
    busy.value = false
  }
}

function nudge(path: string, delta: -1 | 1) {
  const next = moveCollectionSibling(tree.value, path, delta)
  if (next) void store.setCollectionOrder(next)
}

function isRowInteractiveTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false
  return Boolean(target.closest('button, input, select, textarea, [role="listbox"], [role="option"]'))
}

function handleRowPointerDown(path: string, event: PointerEvent) {
  if (event.button !== 0) return
  if (renamingPath.value === path || mergingPath.value === path || deletingPath.value === path) return
  if (isRowInteractiveTarget(event.target)) return
  event.preventDefault()
  clearDrag()
  pendingDrag.value = { path, startY: event.clientY, pointerId: event.pointerId }
  window.addEventListener('pointermove', handlePointerMove)
  window.addEventListener('pointerup', handlePointerUp)
  window.addEventListener('pointercancel', clearDrag)
}

function handlePointerMove(event: PointerEvent) {
  const pending = pendingDrag.value
  if (!pending || event.pointerId !== pending.pointerId) return
  if (!draggingPath.value) {
    if (Math.abs(event.clientY - pending.startY) < DRAG_THRESHOLD_PX) return
    draggingPath.value = pending.path
  }

  const dragPath = draggingPath.value
  const hit = document.elementFromPoint(event.clientX, event.clientY) as HTMLElement | null
  const topEl = hit?.closest('[data-collection-top-drop]') as HTMLElement | null
  if (topEl) {
    const dragNode = tree.value.find(n => n.path === dragPath)
    topDropActive.value = Boolean(dragNode?.parent)
    dropZone.value = null
    return
  }
  topDropActive.value = false

  const rowEl = hit?.closest('[data-collection-path]') as HTMLElement | null
  const targetPath = rowEl?.dataset.collectionPath
  if (!rowEl || !targetPath || targetPath === dragPath || isDescendantOrSameCollection(dragPath, targetPath)) {
    dropZone.value = null
    return
  }

  const dragNode = tree.value.find(n => n.path === dragPath)
  const targetNode = tree.value.find(n => n.path === targetPath)
  if (!dragNode || !targetNode) {
    dropZone.value = null
    return
  }

  let mode: 'before' | 'inside' | 'after' = 'inside'
  if (dragNode.parent === targetNode.parent) {
    const rect = rowEl.getBoundingClientRect()
    const ratio = (event.clientY - rect.top) / Math.max(1, rect.height)
    mode = ratio < 0.28 ? 'before' : ratio > 0.72 ? 'after' : 'inside'
  }
  if (dropZone.value?.path !== targetPath || dropZone.value?.mode !== mode) {
    dropZone.value = { path: targetPath, mode }
  }
}

async function handlePointerUp(event: PointerEvent) {
  const pending = pendingDrag.value
  if (!pending || event.pointerId !== pending.pointerId) return
  const dragPath = draggingPath.value
  const activeZone = dropZone.value
  const dropToTop = topDropActive.value
  clearDrag()
  if (!dragPath) return

  const dragNode = tree.value.find(n => n.path === dragPath)
  if (!dragNode) return

  if (dropToTop && dragNode.parent) {
    await store.renameCollection(dragPath, dragNode.name)
    return
  }
  if (!activeZone || activeZone.path === dragPath) return
  if (isDescendantOrSameCollection(dragPath, activeZone.path)) return

  const targetNode = tree.value.find(n => n.path === activeZone.path)
  if (!targetNode) return

  if (activeZone.mode === 'inside') {
    const nextPath = joinCollectionPath(targetNode.path, dragNode.name)
    if (nextPath && nextPath !== dragPath) {
      await store.renameCollection(dragPath, nextPath)
    }
    return
  }

  const nextOrder = reorderCollectionSibling(tree.value, dragPath, activeZone.path, activeZone.mode === 'after')
  if (nextOrder) {
    await store.setCollectionOrder(nextOrder)
  }
}
</script>

<template>
  <UModal
    v-model:open="open"
    title="Manage collections"
    description="Drag onto a collection to nest, between siblings to reorder, or rename, merge, and remove collections."
    :ui="{ content: 'max-w-xl overflow-hidden p-0 bg-[var(--tote-surface)]' }"
  >
    <template #content>
      <div class="flex select-none flex-col bg-[var(--tote-surface)] text-[var(--tote-text)]">
        <div class="flex items-center justify-between gap-3 border-b border-[var(--tote-border)] px-4 py-3">
          <div class="min-w-0">
            <h2 class="text-sm font-semibold tracking-[-0.01em]">
              Manage collections
            </h2>
            <p class="text-xs text-[var(--tote-text-muted)]">
              Drag between rows to reorder, onto a collection to nest, or rename, merge, and remove collections.
            </p>
          </div>
          <UButton
            size="xs"
            square
            color="neutral"
            variant="ghost"
            icon="i-coolicons-close-round"
            aria-label="Close collection manager"
            @click="open = false"
          />
        </div>

        <div class="max-h-[65vh] overflow-y-auto px-4 py-3 text-xs">
          <div
            v-if="draggingPath && tree.find(n => n.path === draggingPath)?.parent"
            data-collection-top-drop="true"
            class="mb-2 flex items-center justify-center rounded-md border border-dashed px-3 py-2 text-[11px] transition-colors"
            :class="topDropActive
              ? 'border-[var(--tote-accent)] bg-[var(--tote-accent-soft)] text-[var(--tote-accent-text)]'
              : 'border-[var(--tote-border-strong)] text-[var(--tote-text-muted)]'"
          >
            Drop here to move to top level
          </div>

          <p v-if="tree.length === 0" class="py-6 text-center text-xs text-[var(--tote-text-muted)]">
            No collections yet. Assign a clip to a collection to group related clips.
          </p>

          <div v-else class="flex flex-col gap-0.5">
            <template v-for="node in tree" :key="node.path">
              <div
                v-if="dropZone?.path === node.path && dropZone.mode === 'before'"
                class="h-0.5 rounded-full bg-[var(--tote-accent)]"
              />

              <div
                :data-collection-path="node.path"
                class="-mx-1.5 flex flex-col rounded-md px-1.5 py-1.5 transition-colors duration-100 hover:bg-[var(--tote-surface-hover)]"
                :class="[
                  draggingPath === node.path ? 'bg-[var(--tote-surface-selected)] opacity-60' : '',
                  dropZone?.path === node.path && dropZone.mode === 'inside'
                    ? 'bg-[var(--tote-accent-soft)]'
                    : '',
                ]"
                @pointerdown="handleRowPointerDown(node.path, $event)"
              >
                <div
                  class="flex items-center justify-between gap-2 px-1"
                  :style="{ paddingLeft: `${4 + node.depth * 18}px` }"
                >
                  <div class="flex min-w-0 flex-1 items-center gap-1.5" :class="draggingPath === node.path ? 'cursor-grabbing' : 'cursor-grab'">
                    <UIcon
                      name="i-coolicons-drag-vertical-round"
                      class="size-3.5 shrink-0 text-[var(--tote-text-muted)]"
                      aria-hidden="true"
                    />
                    <UIcon
                      :name="node.depth > 0 ? 'i-coolicons-arrow-down-right-round' : 'i-coolicons-folder-round'"
                      class="size-3.5 shrink-0 text-[var(--tote-text-muted)]"
                    />
                    <span class="truncate font-medium text-[var(--tote-text)]">{{ node.name }}</span>
                    <span
                      v-if="node.depth > 0"
                      class="hidden truncate text-[11px] text-[var(--tote-text-muted)] sm:inline"
                    >
                      {{ formatCollectionBreadcrumb(node.parent) }}
                    </span>
                  </div>

                  <div class="flex shrink-0 items-center gap-0.5">
                    <UTooltip text="Move up">
                      <UButton
                        size="xs"
                        square
                        color="neutral"
                        variant="ghost"
                        icon="i-coolicons-chevron-up-round"
                        :disabled="(siblingMeta.get(node.path)?.idx ?? 0) === 0"
                        :aria-label="`Move ${node.name} up`"
                        @click="nudge(node.path, -1)"
                      />
                    </UTooltip>
                    <UTooltip text="Move down">
                      <UButton
                        size="xs"
                        square
                        color="neutral"
                        variant="ghost"
                        icon="i-coolicons-chevron-down-round"
                        :disabled="(siblingMeta.get(node.path)?.idx ?? 0) >= (siblingMeta.get(node.path)?.count ?? 1) - 1"
                        :aria-label="`Move ${node.name} down`"
                        @click="nudge(node.path, 1)"
                      />
                    </UTooltip>
                    <UTooltip text="Rename">
                      <UButton
                        size="xs"
                        square
                        color="neutral"
                        variant="ghost"
                        icon="i-coolicons-pencil-round"
                        :aria-label="`Rename ${node.name}`"
                        @click="startRename(node.path, node.name)"
                      />
                    </UTooltip>
                    <UTooltip v-if="mergeOptionsFor(node.path).length > 0" text="Merge into...">
                      <UButton
                        size="xs"
                        square
                        color="neutral"
                        variant="ghost"
                        icon="i-coolicons-git-merge-round"
                        :aria-label="`Merge ${node.name}`"
                        @click="startMerge(node.path)"
                      />
                    </UTooltip>
                    <UTooltip text="Remove collection">
                      <UButton
                        size="xs"
                        square
                        color="neutral"
                        variant="ghost"
                        icon="i-coolicons-trash-round"
                        class="hover:text-[var(--tote-danger)]"
                        :aria-label="`Delete ${node.name}`"
                        @click="startDelete(node.path)"
                      />
                    </UTooltip>
                  </div>
                </div>

                <form
                  v-if="renamingPath === node.path"
                  class="mt-2 flex select-text items-center gap-1.5 px-2"
                  @submit.prevent="void submitRename(node.path)"
                  @keydown.esc.stop.prevent="clearRowModes()"
                >
                  <UInput
                    v-model="renameDraft"
                    size="xs"
                    autofocus
                    placeholder="Work/Notes"
                    class="flex-1"
                  />
                  <UButton type="submit" size="xs" color="primary" variant="soft" :loading="busy">
                    Save
                  </UButton>
                  <UButton size="xs" color="neutral" variant="ghost" @click="clearRowModes">
                    Cancel
                  </UButton>
                </form>

                <form
                  v-else-if="mergingPath === node.path"
                  class="mt-2 flex items-center gap-1.5 px-2"
                  @submit.prevent="void submitMerge(node.path)"
                  @keydown.esc.stop.prevent="clearRowModes()"
                >
                  <span class="shrink-0 text-[11px] text-[var(--tote-text-muted)]">Merge into</span>
                  <USelect
                    v-model="mergeTarget"
                    :items="mergeOptionsFor(node.path)"
                    value-key="value"
                    label-key="label"
                    size="xs"
                    class="min-w-0 flex-1"
                  />
                  <UButton type="submit" size="xs" color="primary" variant="soft" :loading="busy">
                    Merge
                  </UButton>
                  <UButton size="xs" color="neutral" variant="ghost" @click="clearRowModes">
                    Cancel
                  </UButton>
                </form>

                <div
                  v-else-if="deletingPath === node.path"
                  tabindex="-1"
                  class="mt-2 flex flex-wrap items-center justify-between gap-2 px-2 text-[11px] outline-none"
                  @keydown.esc.stop.prevent="clearRowModes()"
                >
                  <span class="text-[var(--tote-text-muted)]">
                    Removes this collection and any nested collections. Clips are kept.
                  </span>
                  <div class="flex items-center gap-1">
                    <UButton
                      size="xs"
                      color="error"
                      variant="solid"
                      :loading="busy"
                      @click="void confirmDelete(node.path)"
                    >
                      Remove collection
                    </UButton>
                    <UButton size="xs" color="neutral" variant="ghost" @click="clearRowModes">
                      Cancel
                    </UButton>
                  </div>
                </div>
              </div>

              <div
                v-if="dropZone?.path === node.path && dropZone.mode === 'after'"
                class="h-0.5 bg-[var(--tote-accent)]"
              />
            </template>
          </div>
        </div>

        <div class="flex items-center justify-between gap-2 border-t border-[var(--tote-border)] px-4 py-3">
          <UButton
            size="xs"
            color="neutral"
            variant="ghost"
            :disabled="store.collectionOrder.value.length === 0"
            @click="void store.setCollectionOrder([])"
          >
            Reset A-Z
          </UButton>
          <UButton size="sm" color="neutral" variant="soft" @click="open = false">
            Done
          </UButton>
        </div>
      </div>
    </template>
  </UModal>
</template>
