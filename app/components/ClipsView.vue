<script setup lang="ts">
import type { TabsItem } from '@nuxt/ui'
import { useVirtualizer } from '@tanstack/vue-virtual'
import { useDebounceFn, useIntervalFn } from '@vueuse/core'
import type { Clip, ClipQuickFilter } from '~/types/tote'
import {
  buildCollectionTree,
  formatCollectionBreadcrumb,
} from '~/utils/collections'
import { splitShortcutKeys } from '~/utils/format'

const ClipPreviewPane = defineAsyncComponent(() => import('~/components/ClipPreviewPane.vue'))
const ImageAnnotationModal = defineAsyncComponent(() => import('~/components/ImageAnnotationModal.vue'))

const ROW_HEIGHT = 36
const store = useToteStore()

const searchInputRef = ref<{ inputRef?: HTMLInputElement | null } | null>(null)
const listContainerRef = ref<HTMLElement | null>(null)
const nowMs = ref(Date.now())
const annotateClip = ref<Clip | null>(null)

function handleAnnotatedClipSaved(updated: Clip) {
  store.clips.value = store.clips.value.map(c => (c.id === updated.id ? updated : c))
}

// Refresh relative ages and OTP countdowns every 10s while visible.
useIntervalFn(() => {
  nowMs.value = Date.now()
}, 10_000)

const filterTabs: TabsItem[] = [
  { label: 'All', value: 'all' },
  { label: 'Pins', value: 'pins' },
  { label: 'Images', value: 'images' },
  { label: 'Code', value: 'code' },
]

const quickFilter = computed<ClipQuickFilter>({
  get: () => store.quickFilter.value,
  set: (val) => {
    store.quickFilter.value = val
    void store.refreshClips()
    focusSearch(false)
  },
})

const collectionsMenuOpen = ref(false)
const collectionTree = computed(() => buildCollectionTree(store.collections.value))

function selectCollectionFilter(path: string | null) {
  store.selectedCollection.value = path
  collectionsMenuOpen.value = false
  void store.refreshClips()
  focusSearch(false)
}

const activeCollectionLabel = computed(() =>
  store.selectedCollection.value ? formatCollectionBreadcrumb(store.selectedCollection.value) : 'Collections',
)

const debouncedSearch = useDebounceFn(() => {
  void store.refreshClips()
}, 75)

watch(() => store.searchQuery.value, () => {
  debouncedSearch()
})

const isImageGallery = computed(() => store.quickFilter.value === 'images')

function gridColumnCount(): number {
  if (!isImageGallery.value) return 1
  if (store.previewOpen.value) return 2
  const width = listContainerRef.value?.clientWidth ?? 0
  return width >= 640 ? 3 : 2
}

const virtualizerOptions = computed(() => ({
  count: store.clips.value.length,
  getScrollElement: () => listContainerRef.value,
  estimateSize: () => ROW_HEIGHT,
  overscan: 8,
}))

const rowVirtualizer = useVirtualizer(virtualizerOptions)
const virtualRows = computed(() => rowVirtualizer.value.getVirtualItems())
const totalHeight = computed(() => rowVirtualizer.value.getTotalSize())

watch(() => store.selectedIndex.value, (idx) => {
  if (idx >= 0 && store.clips.value.length > 0) {
    rowVirtualizer.value.scrollToIndex(idx, { align: 'auto' })
  }
})

function focusSearch(selectAll = true) {
  nextTick(() => {
    const el = searchInputRef.value?.inputRef ?? listContainerRef.value?.closest('section')?.querySelector('input')
    if (el instanceof HTMLInputElement) {
      el.focus()
      if (selectAll) {
        el.select()
      }
    }
  })
}

watch(() => store.revealTick.value, () => {
  if (store.activeTab.value === 'clips') {
    focusSearch()
  }
})

onMounted(() => {
  focusSearch()
})

const activeClipOptionId = computed(() =>
  store.selectedClip.value ? `tote-clip-${store.selectedClip.value.id}` : undefined,
)

const shortcutKeys = computed(() =>
  splitShortcutKeys(store.health.value?.globalShortcut || store.appSettings.value.globalShortcut),
)

function isTypingInInput(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false
  if (target.tagName === 'TEXTAREA' || target.isContentEditable) return true
  if (target.closest('.cm-editor, .cm-content')) return true
  return target.tagName === 'INPUT'
}

function isInteractiveControl(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false
  return Boolean(target.closest('button, a, select, [role="tab"], [role="menuitem"], [role="switch"]'))
}

function handleKeydown(event: KeyboardEvent) {
  if (
    store.activeTab.value !== 'clips'
    || store.paletteOpen.value
    || store.settingsOpen.value
    || store.helpOpen.value
    || store.collectionPickerClip.value !== null
    || annotateClip.value !== null
  ) return

  const key = event.key
  const inInput = isTypingInInput(event.target)
  const onControl = isInteractiveControl(event.target)

  // Ctrl+E toggles inline edit for text clips, or opens the image annotator for image clips.
  if ((event.ctrlKey || event.metaKey) && !event.altKey && key.toLowerCase() === 'e') {
    if (store.selectedClip.value) {
      event.preventDefault()
      if (store.selectedClip.value.kind === 'image') {
        annotateClip.value = store.selectedClip.value
      }
      else if (store.editingClip.value) {
        store.editingClip.value = false
      }
      else {
        store.previewOpen.value = true
        store.editingClip.value = true
      }
    }
    return
  }

  if (store.editingClip.value) return

  if (key === 'ArrowDown' || (!inInput && key === 'j')) {
    event.preventDefault()
    store.moveSelection(gridColumnCount())
    return
  }
  if (key === 'ArrowUp' || (!inInput && key === 'k')) {
    event.preventDefault()
    store.moveSelection(-gridColumnCount())
    return
  }
  if (isImageGallery.value && key === 'ArrowLeft' && !event.metaKey && !event.ctrlKey && !event.altKey && !onControl && (!inInput || store.searchQuery.value.length === 0)) {
    event.preventDefault()
    store.moveSelection(-1)
    return
  }
  if (key === 'Enter' && !event.metaKey && !event.ctrlKey && !onControl) {
    event.preventDefault()
    void store.pasteSelected({ plainText: event.shiftKey, shiftPaste: event.shiftKey })
    return
  }
  // Toggle preview with Ctrl+Space anywhere, Space outside inputs/controls, or ArrowRight when search is empty.
  if (event.ctrlKey && !event.metaKey && !event.altKey && (key === ' ' || event.code === 'Space')) {
    event.preventDefault()
    store.previewOpen.value = !store.previewOpen.value
    return
  }
  if (key === 'ArrowRight' && !event.metaKey && !event.ctrlKey && !event.altKey && !onControl && (!inInput || store.searchQuery.value.length === 0)) {
    event.preventDefault()
    if (isImageGallery.value) {
      store.moveSelection(1)
    }
    else {
      store.previewOpen.value = !store.previewOpen.value
    }
    return
  }
  if (!inInput && !onControl && key === ' ') {
    event.preventDefault()
    store.previewOpen.value = !store.previewOpen.value
    return
  }
  if (!inInput && key.toLowerCase() === 'e' && !event.metaKey && !event.ctrlKey && !event.altKey) {
    if (store.selectedClip.value) {
      event.preventDefault()
      if (store.selectedClip.value.kind === 'image') {
        annotateClip.value = store.selectedClip.value
      }
      else {
        store.previewOpen.value = true
        store.editingClip.value = true
      }
    }
    return
  }

  if (event.ctrlKey && !event.altKey && !event.metaKey && (key === 'Delete' || key === 'Backspace')) {
    if (store.selectedClip.value) {
      event.preventDefault()
      void store.deleteClip(store.selectedClip.value)
    }
    return
  }
  if (key === 'Delete' && !event.ctrlKey && !event.metaKey && !event.altKey) {
    const canDelete = !inInput || store.searchQuery.value.length === 0
    if (canDelete && store.selectedClip.value) {
      event.preventDefault()
      void store.deleteClip(store.selectedClip.value)
    }
    return
  }

  // Instant paste 1-9 when not typing a search query (or with Alt+1-9 anytime).
  if (key >= '1' && key <= '9' && !event.metaKey && !event.ctrlKey) {
    const canQuickPaste = event.altKey || (!inInput || store.searchQuery.value.length === 0)
    if (canQuickPaste) {
      const targetClip = store.clips.value[Number(key) - 1]
      if (targetClip) {
        event.preventDefault()
        void store.pasteClip(targetClip, { plainText: event.shiftKey, shiftPaste: event.shiftKey })
      }
    }
  }
}

onMounted(() => window.addEventListener('keydown', handleKeydown))
onBeforeUnmount(() => window.removeEventListener('keydown', handleKeydown))

function bundlePosition(clipId: string): number {
  return store.bundleClipIds.value.indexOf(clipId) + 1
}

function handleRowSelect(clip: Clip) {
  store.selectedClipId.value = clip.id
  focusSearch(false)
  if (store.appSettings.value.clickToCopy) {
    void store.pasteClip(clip, { copyOnly: true })
  }
}

function handleRowQuickCopy(clip: Clip) {
  store.selectedClipId.value = clip.id
  void store.pasteClip(clip, { copyOnly: true })
}

const contextMenu = ref<{ clip: Clip, x: number, y: number } | null>(null)

function openRowContextMenu(clip: Clip, event: MouseEvent) {
  store.selectedClipId.value = clip.id
  contextMenu.value = { clip, x: event.clientX, y: event.clientY }
}

function closeRowContextMenu() {
  contextMenu.value = null
}
</script>

<template>
  <section class="flex min-h-0 flex-1 flex-col">
    <!-- Search + filter strip -->
    <div class="flex flex-col gap-2 border-b border-[var(--tote-border)] bg-[var(--tote-bg)] px-3 py-2">
      <UInput
        ref="searchInputRef"
        v-model="store.searchQuery.value"
        role="combobox"
        aria-expanded="true"
        aria-controls="tote-clip-list"
        :aria-activedescendant="activeClipOptionId"
        icon="i-lucide-search"
        placeholder="Search clips, image text, app, or collection..."
        size="sm"
        variant="subtle"
        autocomplete="off"
        spellcheck="false"
        class="w-full"
      >
        <template #trailing>
          <div class="flex items-center gap-1.5">
            <span class="tote-meta-mono font-mono text-[11px] tabular-nums text-[var(--tote-text-muted)]">
              {{ store.clips.value.length }}
            </span>
            <UTooltip v-if="store.searchQuery.value" text="Clear search (Esc)">
              <UButton
                size="xs"
                color="neutral"
                variant="link"
                icon="i-lucide-x"
                aria-label="Clear search"
                @click="store.searchQuery.value = ''"
              />
            </UTooltip>
          </div>
        </template>
      </UInput>

      <div class="flex min-w-0 items-center justify-between gap-2">
        <UTabs
          v-model="quickFilter"
          :items="filterTabs"
          size="xs"
          variant="link"
          color="neutral"
          :content="false"
          class="min-w-0"
        />

        <div class="flex shrink-0 items-center gap-1.5">
          <UPopover
            v-model:open="collectionsMenuOpen"
            mode="hover"
            :open-delay="60"
            :close-delay="140"
            :content="{ align: 'end', sideOffset: 6 }"
            :ui="{ content: 'min-w-[200px] max-w-[280px] p-1' }"
          >
            <UButton
              size="xs"
              color="neutral"
              :variant="store.selectedCollection.value ? 'soft' : 'ghost'"
              icon="i-lucide-folder"
              trailing-icon="i-lucide-chevron-down"
              @click="collectionsMenuOpen = !collectionsMenuOpen"
            >
              <span class="max-w-[150px] truncate">{{ activeCollectionLabel }}</span>
            </UButton>

            <template #content>
              <div class="max-h-64 space-y-0.5 overflow-y-auto">
                <button
                  type="button"
                  class="flex w-full items-center justify-between gap-2 rounded-md px-2 py-1.5 text-left text-xs transition-colors hover:bg-[var(--ui-bg-elevated)]"
                  :class="!store.selectedCollection.value
                    ? 'bg-[var(--tote-accent-soft)] font-medium text-[var(--tote-accent)]'
                    : 'text-[var(--tote-text)]'"
                  @click="selectCollectionFilter(null)"
                >
                  <span class="flex items-center gap-1.5">
                    <UIcon name="i-lucide-folder" class="size-3.5 shrink-0 opacity-75" />
                    <span>All collections</span>
                  </span>
                  <UIcon v-if="!store.selectedCollection.value" name="i-lucide-check" class="size-3.5 shrink-0" />
                </button>

                <div v-if="collectionTree.length > 0" class="my-1 border-t border-[var(--tote-border)]" />

                <button
                  v-for="node in collectionTree"
                  :key="node.path"
                  type="button"
                  class="flex w-full items-center justify-between gap-2 rounded-md px-2 py-1.5 text-left text-xs transition-colors hover:bg-[var(--ui-bg-elevated)]"
                  :class="store.selectedCollection.value === node.path
                    ? 'bg-[var(--tote-accent-soft)] font-medium text-[var(--tote-accent)]'
                    : 'text-[var(--tote-text)]'"
                  :style="{ paddingLeft: `${8 + node.depth * 14}px` }"
                  @click="selectCollectionFilter(node.path)"
                >
                  <span class="flex min-w-0 items-center gap-1.5 truncate">
                    <UIcon
                      :name="node.depth > 0 ? 'i-lucide-corner-down-right' : 'i-lucide-folder'"
                      class="size-3.5 shrink-0 opacity-75"
                    />
                    <span class="truncate">{{ node.name }}</span>
                  </span>
                  <UIcon
                    v-if="store.selectedCollection.value === node.path"
                    name="i-lucide-check"
                    class="size-3.5 shrink-0"
                  />
                </button>
              </div>
            </template>
          </UPopover>

          <UTooltip :text="store.previewOpen.value ? 'Hide preview (Ctrl+Space)' : 'Show preview (Ctrl+Space)'">
            <UButton
              size="xs"
              :color="store.previewOpen.value ? 'primary' : 'neutral'"
              :variant="store.previewOpen.value ? 'soft' : 'ghost'"
              icon="i-lucide-panel-right"
              :aria-pressed="store.previewOpen.value"
              :aria-label="store.previewOpen.value ? 'Hide preview (Ctrl+Space)' : 'Show preview (Ctrl+Space)'"
              @click="store.previewOpen.value = !store.previewOpen.value"
            />
          </UTooltip>
        </div>
      </div>
    </div>

    <!-- Active Context Bundle selection bar -->
    <div
      v-if="store.bundleClipIds.value.length > 0"
      class="flex min-w-0 flex-wrap items-center justify-between gap-2 border-b border-[var(--tote-border)] bg-[var(--tote-surface)] px-3 py-1.5 text-xs"
    >
      <div class="flex min-w-0 items-center gap-2 text-[var(--tote-text)]">
        <UIcon name="i-lucide-layers" class="size-3.5 shrink-0 text-[var(--tote-accent)]" />
        <span class="tote-meta-mono font-mono text-[11px] tabular-nums">
          {{ store.bundleClipIds.value.length }}/4 in bundle
        </span>
        <span v-if="store.bundleClipIds.value.length < 2" class="text-[11px] text-[var(--tote-text-muted)]">
          Pick at least 2 clips
        </span>
      </div>
      <div class="flex shrink-0 items-center gap-1.5">
        <UButton
          size="xs"
          color="primary"
          variant="solid"
          :loading="store.compilingBundle.value"
          :disabled="store.bundleClipIds.value.length < 2 || store.compilingBundle.value"
          @click="void store.compileAndSaveBundle()"
        >
          Create bundle
        </UButton>
        <UButton
          size="xs"
          color="neutral"
          variant="ghost"
          @click="store.clearBundleSelection()"
        >
          Clear
        </UButton>
      </div>
    </div>

    <!-- Split workspace: virtualized compact list + optional async preview pane -->
    <div class="flex min-h-0 flex-1 overflow-hidden">
      <div
        id="tote-clip-list"
        ref="listContainerRef"
        role="listbox"
        aria-label="Clipboard history"
        class="tote-contain min-h-0 overflow-y-auto bg-[var(--tote-bg)]"
        :class="store.previewOpen.value ? 'w-full sm:w-[50%] sm:border-r sm:border-[var(--tote-border)]' : 'w-full'"
      >
        <!-- Skeleton loading rows (fixed 36px height = 0 CLS) -->
        <div v-if="store.loadingClips.value" class="divide-y divide-[var(--tote-border)]">
          <div
            v-for="n in 8"
            :key="n"
            class="flex h-9 items-center gap-2.5 px-3"
          >
            <div class="h-3 w-3 rounded-xs bg-[var(--tote-surface-subtle)]" />
            <div class="h-3 w-8 rounded-xs bg-[var(--tote-surface-subtle)]" />
            <div class="h-3 flex-1 rounded-xs bg-[var(--tote-surface-subtle)]" />
            <div class="h-3 w-7 rounded-xs bg-[var(--tote-surface-subtle)]" />
          </div>
        </div>

        <!-- Empty state -->
        <div
          v-else-if="store.clips.value.length === 0"
          class="flex h-full min-h-[220px] flex-col items-center justify-center gap-1.5 px-6 text-center"
        >
          <template v-if="store.searchQuery.value">
            <p class="w-full max-w-[38ch] truncate text-sm font-medium text-[var(--tote-text)]">
              No match for "{{ store.searchQuery.value }}"
            </p>
            <p class="inline-flex flex-wrap items-center justify-center gap-1 text-xs text-[var(--tote-text-muted)]">
              <span>Press</span>
              <UKbd value="Esc" size="sm" />
              <span>to clear search, or reset filters.</span>
            </p>
          </template>
          <template v-else-if="store.quickFilter.value !== 'all' || store.selectedCollection.value">
            <p class="text-sm font-medium text-[var(--tote-text)]">
              No matching clips
            </p>
            <p class="max-w-[38ch] text-xs text-[var(--tote-text-muted)]">
              Try another filter or reset to see everything.
            </p>
          </template>
          <template v-else>
            <p class="text-sm font-medium text-[var(--tote-text)]">
              Copy anything to fill the shelf
            </p>
            <p class="inline-flex max-w-[42ch] flex-wrap items-center justify-center gap-1 text-xs text-[var(--tote-text-muted)]">
              <span>Press</span>
              <span class="inline-flex items-center gap-0.5">
                <UKbd v-for="k in shortcutKeys" :key="k" :value="k" size="sm" />
              </span>
              <span>from any app to open Tote.</span>
            </p>
          </template>
          <UButton
            v-if="store.searchQuery.value || store.quickFilter.value !== 'all' || store.selectedCollection.value"
            size="xs"
            color="neutral"
            variant="soft"
            class="mt-2"
            @click="store.searchQuery.value = ''; quickFilter = 'all'; store.selectedCollection.value = null; void store.refreshClips()"
          >
            Reset filters
          </UButton>
        </div>

        <!-- Images gallery grid when Images filter is active -->
        <ClipImageGrid
          v-else-if="isImageGallery"
          :clips="store.clips.value"
          :selected-index="store.selectedIndex.value"
          :pulsed-clip-id="store.pulsedClipId.value"
          :preview-open="store.previewOpen.value"
          :bundle-active="store.bundleClipIds.value.length > 0"
          :bundle-position="bundlePosition"
          :now-ms="nowMs"
          @select="handleRowSelect"
          @open-preview="c => { store.selectedClipId.value = c.id; store.previewOpen.value = true }"
          @toggle-bundle="c => store.toggleBundleClip(c)"
          @contextmenu="openRowContextMenu"
        />

        <!-- Virtualized compact rows -->
        <div
          v-else
          class="relative w-full"
          :style="{ height: `${totalHeight}px` }"
        >
          <template v-for="vRow in virtualRows" :key="store.clips.value[vRow.index]?.id ?? vRow.key">
            <ClipListRow
              v-if="store.clips.value[vRow.index]"
              :clip="store.clips.value[vRow.index]!"
              :index="vRow.index"
              :start="vRow.start"
              :selected="store.selectedIndex.value === vRow.index"
              :pulsed="store.pulsedClipId.value === store.clips.value[vRow.index]!.id"
              :copied="store.copiedClipId.value === store.clips.value[vRow.index]!.id"
              :preview-open="store.previewOpen.value"
              :bundle-active="store.bundleClipIds.value.length > 0"
              :bundle-pos="bundlePosition(store.clips.value[vRow.index]!.id)"
              :now-ms="nowMs"
              @select="handleRowSelect"
              @open-preview="c => { store.selectedClipId.value = c.id; store.previewOpen.value = true }"
              @toggle-bundle="c => store.toggleBundleClip(c)"
              @quick-copy="handleRowQuickCopy"
              @contextmenu="openRowContextMenu"
            />
          </template>
        </div>
      </div>

      <!-- Lazy Split Preview Pane -->
      <Transition name="tote-preview">
        <div
          v-if="store.previewOpen.value"
          class="tote-contain hidden min-h-0 flex-1 overflow-hidden bg-[var(--tote-surface)] sm:flex sm:flex-col"
        >
          <Suspense>
            <ClipPreviewPane :now-ms="nowMs" />
            <template #fallback>
              <div class="flex flex-1 flex-col gap-3 p-4">
                <div class="h-4 w-32 rounded-xs bg-[var(--tote-surface-subtle)]" />
                <div class="h-24 w-full rounded-xs bg-[var(--tote-surface-subtle)]" />
              </div>
            </template>
          </Suspense>
        </div>
      </Transition>
    </div>

    <!-- Compact keycap footer -->
    <footer class="flex h-8 shrink-0 items-center justify-between border-t border-[var(--tote-border)] bg-[var(--tote-surface)] px-3 text-[11px] text-[var(--tote-text-muted)]">
      <div class="flex min-w-0 flex-1 items-center gap-3 overflow-x-auto">
        <span class="inline-flex items-center gap-1 whitespace-nowrap">
          <UKbd value="enter" size="sm" /> Paste
        </span>
        <span class="inline-flex items-center gap-1 whitespace-nowrap">
          <UKbd value="1-9" size="sm" /> / <UKbd value="Alt" size="sm" /><UKbd value="1-9" size="sm" /> Quick
        </span>
        <span class="hidden items-center gap-1 whitespace-nowrap sm:inline-flex">
          <UKbd value="Ctrl" size="sm" /><UKbd value="E" size="sm" /> Edit
        </span>
        <span class="hidden items-center gap-1 whitespace-nowrap md:inline-flex">
          <UKbd value="Ctrl" size="sm" /><UKbd value="Space" size="sm" /> Preview
        </span>
        <span class="hidden items-center gap-1 whitespace-nowrap lg:inline-flex">
          <UKbd value="?" size="sm" /> / <UKbd value="Ctrl" size="sm" /><UKbd value="/" size="sm" /> Help
        </span>
      </div>
      <span
        v-if="store.health.value?.displayServer === 'browser'"
        class="tote-meta-mono whitespace-nowrap font-mono text-[11px] tabular-nums text-[var(--tote-text-muted)]"
      >
        Preview mode
      </span>
    </footer>

    <ClipContextMenu
      :clip="contextMenu?.clip ?? null"
      :x="contextMenu?.x ?? 0"
      :y="contextMenu?.y ?? 0"
      :preview-open="store.previewOpen.value"
      :in-bundle="contextMenu ? bundlePosition(contextMenu.clip.id) > 0 : false"
      @close="closeRowContextMenu"
      @paste="c => void store.pasteClip(c)"
      @paste-plain="c => void store.pasteClip(c, { plainText: true, shiftPaste: true })"
      @copy-only="c => void store.pasteClip(c, { copyOnly: true })"
      @toggle-preview="c => { store.selectedClipId.value = c.id; store.previewOpen.value = !store.previewOpen.value }"
      @transform="c => { store.selectedClipId.value = c.id; store.paletteOpen.value = true }"
      @redact-and-copy="c => void store.applyTransform(c, 'redact-secrets', 'copy')"
      @toggle-pin="c => void store.togglePin(c)"
      @toggle-bundle="c => store.toggleBundleClip(c)"
      @toggle-mcp="c => void store.toggleMcpShared(c)"
      @pick-collection="c => store.openCollectionPicker(c)"
      @delete="c => void store.deleteClip(c)"
    />

    <ImageAnnotationModal
      v-if="annotateClip"
      :open="Boolean(annotateClip)"
      :clip="annotateClip"
      @update:open="open => { if (!open) annotateClip = null }"
      @saved="handleAnnotatedClipSaved"
    />
  </section>
</template>
