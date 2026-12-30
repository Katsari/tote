<script setup lang="ts">
import { useVirtualizer } from '@tanstack/vue-virtual'
import { useDebounceFn, useIntervalFn } from '@vueuse/core'
import type { Clip, ClipQuickFilter, ClipSortOrder } from '~/types/tote'
import {
  buildCollectionTree,
  formatCollectionBreadcrumb,
  moveCollectionSibling,
  reorderCollectionSibling,
} from '~/utils/collections'
import { formatShortcutKeyCap, formatUserError, splitShortcutKeys } from '~/utils/format'

const ClipImageGrid = defineAsyncComponent(() => import('~/components/ClipImageGrid.vue'))
const ClipPreviewPane = defineAsyncComponent(() => import('~/components/ClipPreviewPane.vue'))
const ImageAnnotationModal = defineAsyncComponent(() => import('~/components/ImageAnnotationModal.vue'))

const ROW_HEIGHT = 36
const HEADER_HEIGHT = 26
const HEADER_HEIGHT_SPACED = 36
const store = useToteStore()
const bridge = useToteBridge()
const toast = useToast()

async function handleRevealInFileManager(clip: Clip) {
  try {
    let targetPath: string | null = null
    if (clip.kind === 'image') {
      targetPath = clip.imagePath && !clip.imagePath.startsWith('data:') ? clip.imagePath : null
    }
    else if (clip.kind === 'file') {
      const fullClip = clip.summary || !clip.content.trim()
        ? (await bridge.getClip(clip.id)) ?? clip
        : clip
      targetPath = fullClip.content.split('\n').map(l => l.trim()).find(Boolean) ?? null
    }
    if (!targetPath) return
    await bridge.revealInFileManager(targetPath)
  }
  catch (err) {
    toast.add({
      title: 'Could not open file manager',
      description: formatUserError(err, 'Check that the file still exists on disk.'),
      color: 'error',
    })
  }
}

const searchInputRef = ref<{ inputRef?: HTMLInputElement | null } | null>(null)
const listContainerRef = ref<HTMLElement | null>(null)
const nowMs = ref(Date.now())
const annotateClip = ref<Clip | null>(null)

function handleAnnotatedClipSaved(updated: Clip) {
  store.replaceClip(updated)
}

// Refresh relative ages and OTP countdowns only while the window is visible.
useIntervalFn(() => {
  if (typeof document !== 'undefined' && document.hidden) return
  nowMs.value = Date.now()
}, 10_000)

function handleVisibilityChange() {
  if (typeof document !== 'undefined' && !document.hidden) {
    nowMs.value = Date.now()
  }
}

const FILTER_LABELS: Record<ClipQuickFilter, string> = {
  all: 'All types',
  pins: 'Pins',
  images: 'Images',
  code: 'Code',
}

const FILTER_ICONS: Record<ClipQuickFilter, string> = {
  all: 'i-coolicons-layers-round',
  pins: 'i-coolicons-pin-round',
  images: 'i-coolicons-image-round',
  code: 'i-coolicons-file-code-round',
}

const quickFilter = computed<ClipQuickFilter>({
  get: () => store.quickFilter.value,
  set: (val) => {
    store.quickFilter.value = val
    void store.refreshClips()
    focusSearch(false)
  },
})

const TYPE_FILTERS: readonly ClipQuickFilter[] = ['all', 'pins', 'images', 'code']
const SORT_ORDER_OPTIONS: ReadonlyArray<{ value: ClipSortOrder, label: string }> = [
  { value: 'pinned-first', label: 'Pinned, then most recent' },
  { value: 'recent', label: 'Most recent' },
]

const typeMenuOpen = ref(false)
const typeMenuRef = ref<HTMLElement | null>(null)
const typeTriggerRef = ref<HTMLElement | null>(null)
const collectionsMenuRef = ref<HTMLElement | null>(null)
const collectionsTriggerRef = ref<HTMLElement | null>(null)

function getPopoverMenuItems(container: HTMLElement | null): HTMLElement[] {
  if (!container) return []
  return Array.from(container.querySelectorAll<HTMLElement>('[role="menuitem"], [role="menuitemradio"]'))
    .filter(el => !el.hasAttribute('disabled'))
}

function focusPopoverTrigger(trigger: HTMLElement | null) {
  const btn = trigger?.querySelector<HTMLElement>('button') ?? trigger
  btn?.focus()
}

function openPopoverWithKeyboard(menu: 'type' | 'collections') {
  if (menu === 'type') {
    typeMenuOpen.value = true
  }
  else {
    collectionsMenuOpen.value = true
  }
  nextTick(() => {
    const items = getPopoverMenuItems(menu === 'type' ? typeMenuRef.value : collectionsMenuRef.value)
    items[0]?.focus()
  })
}

function handlePopoverMenuKeydown(
  event: KeyboardEvent,
  menuEl: HTMLElement | null,
  close: () => void,
  triggerEl: HTMLElement | null,
) {
  const items = getPopoverMenuItems(menuEl)
  if (event.key === 'Escape') {
    event.preventDefault()
    event.stopPropagation()
    close()
    focusPopoverTrigger(triggerEl)
    return
  }
  if (items.length === 0) return

  const currentIdx = items.findIndex(el => el === document.activeElement)
  if (event.key === 'ArrowDown') {
    event.preventDefault()
    event.stopPropagation()
    const nextIdx = currentIdx < 0 ? 0 : (currentIdx + 1) % items.length
    items[nextIdx]?.focus()
    return
  }
  if (event.key === 'ArrowUp') {
    event.preventDefault()
    event.stopPropagation()
    const nextIdx = currentIdx <= 0 ? items.length - 1 : currentIdx - 1
    items[nextIdx]?.focus()
    return
  }
  if (event.key === 'Home') {
    event.preventDefault()
    event.stopPropagation()
    items[0]?.focus()
    return
  }
  if (event.key === 'End') {
    event.preventDefault()
    event.stopPropagation()
    items[items.length - 1]?.focus()
    return
  }
  if (event.key.length === 1 && !event.ctrlKey && !event.metaKey && !event.altKey) {
    const needle = event.key.toLowerCase()
    const start = currentIdx >= 0 ? currentIdx + 1 : 0
    for (let offset = 0; offset < items.length; offset++) {
      const candidate = items[(start + offset) % items.length]
      if (candidate?.textContent?.trim().toLowerCase().startsWith(needle)) {
        event.preventDefault()
        event.stopPropagation()
        candidate.focus()
        return
      }
    }
  }
}

function selectQuickFilter(val: ClipQuickFilter) {
  typeMenuOpen.value = false
  quickFilter.value = val
}

function selectClipSortOrder(order: ClipSortOrder) {
  typeMenuOpen.value = false
  void store.setClipSortOrder(order)
  focusSearch(false)
}

const collectionsMenuOpen = ref(false)
const reorderingCollections = ref(false)
const pendingCollectionDrag = ref<{ path: string, startY: number, pointerId: number } | null>(null)
const draggingCollectionPath = ref<string | null>(null)
const collectionDropTarget = ref<{ path: string, after: boolean } | null>(null)

const collectionTree = computed(() =>
  buildCollectionTree(store.collections.value, store.collectionOrder.value),
)

const collectionSiblingMeta = computed(() => {
  const byParent = new Map<string, string[]>()
  for (const node of collectionTree.value) {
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

const canReorderCollections = computed(() => {
  for (const meta of collectionSiblingMeta.value.values()) {
    if (meta.count > 1) return true
  }
  return false
})

function clearCollectionDrag() {
  pendingCollectionDrag.value = null
  draggingCollectionPath.value = null
  collectionDropTarget.value = null
  window.removeEventListener('pointermove', handleCollectionPointerMove)
  window.removeEventListener('pointerup', handleCollectionPointerUp)
  window.removeEventListener('pointercancel', clearCollectionDrag)
}

watch(collectionsMenuOpen, (open) => {
  if (!open) {
    reorderingCollections.value = false
    clearCollectionDrag()
  }
})

function selectCollectionFilter(path: string | null) {
  store.selectedCollection.value = path
  collectionsMenuOpen.value = false
  void store.refreshClips()
  focusSearch(false)
}

function enterCollectionReorder() {
  collectionsMenuOpen.value = true
  reorderingCollections.value = true
}

function finishCollectionReorder() {
  reorderingCollections.value = false
  clearCollectionDrag()
}

function nudgeCollection(path: string, delta: -1 | 1) {
  const nextOrder = moveCollectionSibling(collectionTree.value, path, delta)
  if (!nextOrder) return
  void store.setCollectionOrder(nextOrder)
}

function resetCollectionOrder() {
  void store.setCollectionOrder([])
}

function handleCollectionPointerDown(path: string, event: PointerEvent) {
  if (!reorderingCollections.value || event.button !== 0) return
  if (event.target instanceof HTMLElement && event.target.closest('button')) return
  event.preventDefault()
  clearCollectionDrag()
  pendingCollectionDrag.value = { path, startY: event.clientY, pointerId: event.pointerId }
  window.addEventListener('pointermove', handleCollectionPointerMove)
  window.addEventListener('pointerup', handleCollectionPointerUp)
  window.addEventListener('pointercancel', clearCollectionDrag)
}

function handleCollectionPointerMove(event: PointerEvent) {
  const pending = pendingCollectionDrag.value
  if (!pending || event.pointerId !== pending.pointerId) return
  if (!draggingCollectionPath.value) {
    if (Math.abs(event.clientY - pending.startY) < 4) return
    draggingCollectionPath.value = pending.path
  }
  const dragPath = draggingCollectionPath.value
  const hit = document.elementFromPoint(event.clientX, event.clientY) as HTMLElement | null
  const rowEl = hit?.closest('[data-popover-collection-path]') as HTMLElement | null
  const targetPath = rowEl?.dataset.popoverCollectionPath
  if (!rowEl || !targetPath || targetPath === dragPath) {
    collectionDropTarget.value = null
    return
  }
  const dragNode = collectionTree.value.find(n => n.path === dragPath)
  const targetNode = collectionTree.value.find(n => n.path === targetPath)
  if (!dragNode || !targetNode || dragNode.parent !== targetNode.parent) {
    collectionDropTarget.value = null
    return
  }
  const rect = rowEl.getBoundingClientRect()
  const after = event.clientY > rect.top + rect.height / 2
  if (collectionDropTarget.value?.path !== targetPath || collectionDropTarget.value?.after !== after) {
    collectionDropTarget.value = { path: targetPath, after }
  }
}

function handleCollectionPointerUp(event: PointerEvent) {
  const pending = pendingCollectionDrag.value
  if (!pending || event.pointerId !== pending.pointerId) return
  const dragPath = draggingCollectionPath.value
  const target = collectionDropTarget.value
  clearCollectionDrag()
  if (!dragPath || !target) return
  const nextOrder = reorderCollectionSibling(collectionTree.value, dragPath, target.path, target.after)
  if (nextOrder) {
    void store.setCollectionOrder(nextOrder)
  }
}

onBeforeUnmount(() => {
  clearCollectionDrag()
})

function handleCollectionRowKeydown(path: string, event: KeyboardEvent) {
  if (!reorderingCollections.value) return
  if (event.key === 'Escape') {
    event.preventDefault()
    event.stopPropagation()
    finishCollectionReorder()
    return
  }
  if (event.altKey && event.key === 'ArrowUp') {
    event.preventDefault()
    event.stopPropagation()
    nudgeCollection(path, -1)
    return
  }
  if (event.altKey && event.key === 'ArrowDown') {
    event.preventDefault()
    event.stopPropagation()
    nudgeCollection(path, 1)
  }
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

type DisplayRow
  = | { kind: 'header', key: string, label: string, count: number, spaced?: boolean }
    | { kind: 'clip', key: string, clip: Clip, index: number }

const displayRows = computed<DisplayRow[]>(() => {
  const list = store.clips.value
  const showSections = quickFilter.value === 'all'
    && store.searchQuery.value.trim().length === 0
    && store.clipSortOrder.value === 'pinned-first'
  if (!showSections) {
    return list.map((clip, index) => ({ kind: 'clip', key: clip.id, clip, index }))
  }
  let pinnedCount = 0
  for (let i = 0; i < list.length; i++) {
    if (list[i]!.pinned) pinnedCount++
  }
  const recentCount = list.length - pinnedCount
  if (pinnedCount === 0 || recentCount === 0) {
    return list.map((clip, index) => ({ kind: 'clip', key: clip.id, clip, index }))
  }

  const out: DisplayRow[] = []
  let insertedRecentHeader = false
  for (let i = 0; i < list.length; i++) {
    const clip = list[i]!
    if (i === 0 && clip.pinned) {
      out.push({ kind: 'header', key: 'hdr-pinned', label: 'Pinned', count: pinnedCount })
    }
    if (!clip.pinned && !insertedRecentHeader) {
      insertedRecentHeader = true
      out.push({ kind: 'header', key: 'hdr-recent', label: 'Most recent', count: recentCount, spaced: true })
    }
    out.push({ kind: 'clip', key: clip.id, clip, index: i })
  }
  return out
})

const clipIndexToVirtualIndex = computed(() => {
  const rows = displayRows.value
  const map: number[] = []
  for (let i = 0; i < rows.length; i++) {
    const row = rows[i]!
    if (row.kind === 'clip') {
      map[row.index] = i
    }
  }
  return map
})

const virtualizerOptions = computed(() => ({
  count: displayRows.value.length,
  getScrollElement: () => listContainerRef.value,
  estimateSize: (idx: number) => {
    const row = displayRows.value[idx]
    if (row?.kind === 'header') {
      return row.spaced ? HEADER_HEIGHT_SPACED : HEADER_HEIGHT
    }
    return ROW_HEIGHT
  },
  paddingStart: 6,
  paddingEnd: 6,
  overscan: 8,
}))

const rowVirtualizer = useVirtualizer(virtualizerOptions)
const totalHeight = computed(() => rowVirtualizer.value.getTotalSize())
const visibleVirtualRows = computed(() => {
  const items = rowVirtualizer.value.getVirtualItems()
  const rows = displayRows.value
  const out: Array<DisplayRow & { start: number }> = []
  for (let i = 0; i < items.length; i++) {
    const vRow = items[i]!
    const entry = rows[vRow.index]
    if (entry) {
      out.push({ ...entry, start: vRow.start })
    }
  }
  return out
})

const hasPinnedSection = computed(() => displayRows.value[0]?.kind === 'header')
const hidePinIconInRows = computed(() => hasPinnedSection.value || quickFilter.value === 'pins')
const isFirstRunEmpty = computed(() =>
  !store.loadingClips.value
  && store.clips.value.length === 0
  && !store.searchQuery.value
  && store.quickFilter.value === 'all'
  && !store.selectedCollection.value,
)

const bundlePosById = computed(() => {
  const map = new Map<string, number>()
  const ids = store.bundleClipIds.value
  for (let i = 0; i < ids.length; i++) {
    map.set(ids[i]!, i + 1)
  }
  return map
})

watch(() => store.selectedIndex.value, (idx) => {
  if (idx >= 0 && store.clips.value.length > 0) {
    const vIdx = clipIndexToVirtualIndex.value[idx] ?? idx
    const scrollTarget = (vIdx === 1 && displayRows.value[0]?.kind === 'header') ? 0 : vIdx
    rowVirtualizer.value.scrollToIndex(scrollTarget, { align: 'auto' })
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
      else {
        const end = el.value.length
        el.setSelectionRange(end, end)
      }
    }
  })
}

watch(() => store.revealTick.value, () => {
  nowMs.value = Date.now()
  if (store.activeTab.value === 'clips') {
    focusSearch()
  }
})

watch(() => store.scrollTopTick.value, () => {
  nextTick(() => {
    if (listContainerRef.value) {
      listContainerRef.value.scrollTop = 0
    }
    if (!isImageGallery.value && displayRows.value.length > 0) {
      rowVirtualizer.value.scrollToIndex(0, { align: 'start' })
    }
  })
})

onMounted(() => {
  focusSearch()
})

const activeClipOptionId = computed(() =>
  store.selectedClip.value ? `tote-clip-${store.selectedClip.value.id}` : undefined,
)

const displayServer = computed(() => store.health.value?.displayServer ?? null)

const shortcutKeys = computed(() =>
  splitShortcutKeys(store.health.value?.globalShortcut || store.appSettings.value.globalShortcut)
    .map(key => formatShortcutKeyCap(key, displayServer.value)),
)

const targetApp = computed(() => store.targetApp.value?.trim() || null)

function isTypingInInput(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false
  if (target.tagName === 'TEXTAREA' || target.isContentEditable) return true
  if (target.closest('.cm-editor, .cm-content')) return true
  return target.tagName === 'INPUT'
}

function isSearchInputAtEnd(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLInputElement)) return false
  const start = target.selectionStart ?? target.value.length
  const end = target.selectionEnd ?? target.value.length
  return start === end && end === target.value.length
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
    || store.collectionManagerOpen.value
    || store.templateFillClip.value !== null
    || reorderingCollections.value
    || annotateClip.value !== null
    || Boolean(document.querySelector('[role="menu"][data-state="open"], [role="dialog"][data-state="open"]'))
  ) return

  if (
    event.target instanceof Node
    && (typeMenuRef.value?.contains(event.target) || collectionsMenuRef.value?.contains(event.target))
  ) return

  // When a filter popover is open (including via hover while focus stays in search),
  // route navigation keys to the open popover instead of moving clip selection.
  const isMenuNavKey = event.key === 'ArrowDown'
    || event.key === 'ArrowUp'
    || event.key === 'Home'
    || event.key === 'End'
    || event.key === 'Escape'
  if (typeMenuOpen.value && isMenuNavKey) {
    handlePopoverMenuKeydown(event, typeMenuRef.value, () => { typeMenuOpen.value = false }, typeTriggerRef.value)
    return
  }
  if (collectionsMenuOpen.value && !reorderingCollections.value && isMenuNavKey) {
    handlePopoverMenuKeydown(event, collectionsMenuRef.value, () => { collectionsMenuOpen.value = false }, collectionsTriggerRef.value)
    return
  }

  const key = event.key
  const inInput = isTypingInInput(event.target)
  const onControl = isInteractiveControl(event.target)

  // Ctrl+E edits text clips inline or opens the image annotator.
  if ((event.ctrlKey || event.metaKey) && !event.altKey && key.toLowerCase() === 'e') {
    if (store.selectedClip.value && store.selectedClip.value.kind !== 'file') {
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
  if (key === 'Enter' && (event.ctrlKey || event.metaKey) && !event.altKey && !onControl) {
    event.preventDefault()
    void store.pasteSelected({ copyOnly: true })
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
    if (store.selectedClip.value && store.selectedClip.value.kind !== 'file') {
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
    // Allow Delete to remove the selected clip when the search caret is at the end
    // (nothing left in the input to forward-delete), while keeping mid-string editing intact.
    const canDelete = !inInput || isSearchInputAtEnd(event.target)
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

onMounted(() => {
  window.addEventListener('keydown', handleKeydown)
  document.addEventListener('visibilitychange', handleVisibilityChange)
})
onBeforeUnmount(() => {
  window.removeEventListener('keydown', handleKeydown)
  document.removeEventListener('visibilitychange', handleVisibilityChange)
})

function bundlePosition(clipId: string): number {
  return bundlePosById.value.get(clipId) ?? 0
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

const contextMenuClipId = ref<string | null>(null)
const contextMenuClip = computed(() =>
  contextMenuClipId.value ? store.getClipById(contextMenuClipId.value) ?? null : null,
)

function handleListContextMenuCapture(event: MouseEvent) {
  const target = event.target instanceof HTMLElement ? event.target : null
  const clipEl = target?.closest<HTMLElement>('[data-clip-id]')
  const clipId = clipEl?.dataset.clipId
  const clip = clipId ? store.getClipById(clipId) ?? null : null
  if (!clip) {
    contextMenuClipId.value = null
    event.preventDefault()
    event.stopPropagation()
    event.stopImmediatePropagation()
    return
  }
  store.selectedClipId.value = clip.id
  contextMenuClipId.value = clip.id
}
</script>

<template>
  <section class="flex min-h-0 flex-1 flex-col">
    <div class="flex h-11 shrink-0 items-center gap-2 bg-[var(--tote-bg)] px-3.5">
      <UInput
        ref="searchInputRef"
        v-model="store.searchQuery.value"
        role="combobox"
        aria-expanded="true"
        aria-controls="tote-clip-list"
        :aria-activedescendant="activeClipOptionId"
        icon="i-coolicons-search-round"
        placeholder="Search clips, image text, or collections..."
        size="md"
        variant="none"
        :ui="{
          base: 'focus:outline-none focus-visible:outline-none',
          leadingIcon: store.searchQuery.value.trim()
            ? 'text-[var(--tote-accent-text)] transition-colors duration-150'
            : 'text-[var(--tote-text-muted)] transition-colors duration-150',
        }"
        autocomplete="off"
        spellcheck="false"
        class="min-w-0 flex-1"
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
                icon="i-coolicons-close-round"
                aria-label="Clear search"
                @click="store.searchQuery.value = ''"
              />
            </UTooltip>
          </div>
        </template>
      </UInput>

      <div v-if="!isFirstRunEmpty" class="flex shrink-0 items-center gap-1.5">
        <UPopover
          v-model:open="typeMenuOpen"
          mode="hover"
          :open-delay="60"
          :close-delay="140"
          :content="{ align: 'end', sideOffset: 6 }"
          :ui="{ content: 'min-w-[208px] p-1' }"
        >
          <span ref="typeTriggerRef" class="inline-flex">
            <UButton
              size="sm"
              :color="quickFilter !== 'all' ? 'primary' : 'neutral'"
              :variant="quickFilter !== 'all' ? 'soft' : 'ghost'"
              :icon="FILTER_ICONS[quickFilter]"
              trailing-icon="i-coolicons-chevron-down-round"
              aria-label="Filter by clip type"
              aria-haspopup="menu"
              :aria-expanded="typeMenuOpen"
              @click="typeMenuOpen = !typeMenuOpen"
              @keydown.arrow-down.prevent="openPopoverWithKeyboard('type')"
              @keydown.escape.stop.prevent="typeMenuOpen = false"
            >
              <span class="hidden sm:inline">{{ FILTER_LABELS[quickFilter] }}</span>
            </UButton>
          </span>

          <template #content>
            <div
              ref="typeMenuRef"
              role="menu"
              aria-label="Filter and sort clips"
              class="flex flex-col space-y-0.5"
              @keydown="handlePopoverMenuKeydown($event, typeMenuRef, () => { typeMenuOpen = false }, typeTriggerRef)"
            >
              <button
                v-for="value in TYPE_FILTERS"
                :key="value"
                type="button"
                role="menuitemradio"
                :aria-checked="quickFilter === value"
                class="flex w-full cursor-pointer items-center justify-between gap-2 rounded-md px-2 py-1.5 text-left text-xs transition-colors duration-100 hover:bg-[var(--ui-bg-elevated)] focus-visible:bg-[var(--ui-bg-elevated)]"
                :class="quickFilter === value
                  ? 'bg-[var(--tote-accent-soft)] font-medium text-[var(--tote-accent-text)]'
                  : 'text-[var(--tote-text)]'"
                @click="selectQuickFilter(value)"
              >
                <span class="flex items-center gap-2">
                  <UIcon
                    :name="FILTER_ICONS[value]"
                    class="size-3.5 shrink-0"
                    :class="quickFilter === value ? 'text-[var(--tote-accent-text)]' : 'text-[var(--tote-text-muted)]'"
                  />
                  <span>{{ FILTER_LABELS[value] }}</span>
                </span>
                <UIcon v-if="quickFilter === value" name="i-coolicons-check-round" class="size-3.5 shrink-0" />
              </button>

              <div class="mt-1 border-t border-[var(--tote-border)] pt-1">
                <p class="px-2 py-1 text-[11px] font-medium text-[var(--tote-text-muted)]">
                  Order by
                </p>
                <button
                  v-for="opt in SORT_ORDER_OPTIONS"
                  :key="opt.value"
                  type="button"
                  role="menuitemradio"
                  :aria-checked="store.clipSortOrder.value === opt.value"
                  class="flex w-full cursor-pointer items-center justify-between gap-2 rounded-md px-2 py-1.5 text-left text-xs transition-colors duration-100 hover:bg-[var(--ui-bg-elevated)] focus-visible:bg-[var(--ui-bg-elevated)]"
                  :class="store.clipSortOrder.value === opt.value
                    ? 'bg-[var(--tote-accent-soft)] font-medium text-[var(--tote-accent-text)]'
                    : 'text-[var(--tote-text)]'"
                  @click="selectClipSortOrder(opt.value)"
                >
                  <span>{{ opt.label }}</span>
                  <UIcon v-if="store.clipSortOrder.value === opt.value" name="i-coolicons-check-round" class="size-3.5 shrink-0" />
                </button>
              </div>
            </div>
          </template>
        </UPopover>

        <UPopover
            v-model:open="collectionsMenuOpen"
            :mode="reorderingCollections ? 'click' : 'hover'"
            :open-delay="60"
            :close-delay="140"
            :content="{ align: 'end', sideOffset: 6 }"
            :ui="{ content: 'min-w-[232px] max-w-[300px] p-1' }"
          >
            <span ref="collectionsTriggerRef" class="inline-flex">
              <UButton
                size="sm"
                color="neutral"
                :variant="store.selectedCollection.value ? 'soft' : 'ghost'"
                icon="i-coolicons-folder-round"
                trailing-icon="i-coolicons-chevron-down-round"
                aria-haspopup="menu"
                :aria-expanded="collectionsMenuOpen"
                @click="collectionsMenuOpen = !collectionsMenuOpen"
                @keydown.arrow-down.prevent="openPopoverWithKeyboard('collections')"
                @keydown.escape.stop.prevent="collectionsMenuOpen = false"
              >
                <span class="max-w-[150px] truncate">{{ activeCollectionLabel }}</span>
              </UButton>
            </span>

            <template #content>
              <div
                ref="collectionsMenuRef"
                :role="reorderingCollections ? undefined : 'menu'"
                aria-label="Filter by collection"
                class="flex flex-col"
                @keydown="!reorderingCollections && handlePopoverMenuKeydown($event, collectionsMenuRef, () => { collectionsMenuOpen = false }, collectionsTriggerRef)"
              >
                <div
                  v-if="reorderingCollections"
                  class="mb-1 flex items-center justify-between gap-2 border-b border-[var(--tote-border)] px-2 pb-1.5 pt-0.5 text-[11px]"
                >
                  <span class="font-medium text-[var(--tote-text)]">Reorder collections</span>
                  <span class="text-[var(--tote-text-muted)]">Drag or Alt+↑/↓</span>
                </div>

                <div class="max-h-64 space-y-0.5 overflow-y-auto">
                  <template v-if="!reorderingCollections">
                    <button
                      type="button"
                      role="menuitemradio"
                      :aria-checked="!store.selectedCollection.value"
                      class="flex w-full items-center justify-between gap-2 rounded-md px-2 py-1.5 text-left text-xs transition-colors hover:bg-[var(--ui-bg-elevated)] focus-visible:bg-[var(--ui-bg-elevated)]"
                      :class="!store.selectedCollection.value
                        ? 'bg-[var(--tote-accent-soft)] font-medium text-[var(--tote-accent-text)]'
                        : 'text-[var(--tote-text)]'"
                      @click="selectCollectionFilter(null)"
                    >
                      <span class="flex items-center gap-1.5">
                        <UIcon
                          name="i-coolicons-folder-round"
                          class="size-3.5 shrink-0"
                          :class="!store.selectedCollection.value ? 'text-[var(--tote-accent-text)]' : 'text-[var(--tote-text-muted)]'"
                        />
                        <span>All collections</span>
                      </span>
                      <UIcon v-if="!store.selectedCollection.value" name="i-coolicons-check-round" class="size-3.5 shrink-0" />
                    </button>

                    <div v-if="collectionTree.length > 0" class="my-1 border-t border-[var(--tote-border)]" />

                    <button
                      v-for="node in collectionTree"
                      :key="node.path"
                      type="button"
                      role="menuitemradio"
                      :aria-checked="store.selectedCollection.value === node.path"
                      class="flex w-full items-center justify-between gap-2 rounded-md px-2 py-1.5 text-left text-xs transition-colors hover:bg-[var(--ui-bg-elevated)] focus-visible:bg-[var(--ui-bg-elevated)]"
                      :class="store.selectedCollection.value === node.path
                        ? 'bg-[var(--tote-accent-soft)] font-medium text-[var(--tote-accent-text)]'
                        : 'text-[var(--tote-text)]'"
                      :style="{ paddingLeft: `${8 + node.depth * 14}px` }"
                      @click="selectCollectionFilter(node.path)"
                    >
                      <span class="flex min-w-0 items-center gap-1.5 truncate">
                        <UIcon
                          :name="node.depth > 0 ? 'i-coolicons-arrow-down-right-round' : 'i-coolicons-folder-round'"
                          class="size-3.5 shrink-0"
                          :class="store.selectedCollection.value === node.path ? 'text-[var(--tote-accent-text)]' : 'text-[var(--tote-text-muted)]'"
                        />
                        <span class="truncate">{{ node.name }}</span>
                      </span>
                      <UIcon
                        v-if="store.selectedCollection.value === node.path"
                        name="i-coolicons-check-round"
                        class="size-3.5 shrink-0"
                      />
                    </button>
                  </template>

                  <TransitionGroup v-else name="tote-reorder" tag="div" class="space-y-0.5">
                    <div v-for="node in collectionTree" :key="node.path">
                      <div
                        v-if="collectionDropTarget?.path === node.path && !collectionDropTarget.after"
                        class="mx-2 h-0.5 rounded-full bg-[var(--tote-accent)]"
                      />

                      <div
                        :data-popover-collection-path="node.path"
                        tabindex="0"
                        class="flex w-full select-none items-center justify-between gap-1.5 rounded-md px-2 py-1 text-left text-xs text-[var(--tote-text)] transition-[opacity,background-color] duration-100 hover:bg-[var(--ui-bg-elevated)] focus-visible:outline-2 focus-visible:outline-[var(--tote-accent)]"
                        :class="[
                          draggingCollectionPath === node.path ? 'cursor-grabbing bg-[var(--tote-surface-selected)] opacity-60' : 'cursor-grab',
                        ]"
                        :style="{ paddingLeft: `${6 + node.depth * 14}px` }"
                        @pointerdown="handleCollectionPointerDown(node.path, $event)"
                        @keydown="handleCollectionRowKeydown(node.path, $event)"
                      >
                        <span class="flex min-w-0 items-center gap-1.5 truncate">
                          <UIcon
                            name="i-coolicons-drag-vertical-round"
                            class="size-3.5 shrink-0 text-[var(--tote-text-muted)]"
                            aria-hidden="true"
                          />
                          <UIcon
                            :name="node.depth > 0 ? 'i-coolicons-arrow-down-right-round' : 'i-coolicons-folder-round'"
                            class="size-3.5 shrink-0 opacity-75"
                          />
                          <span class="truncate">{{ node.name }}</span>
                        </span>
                        <span class="flex shrink-0 items-center gap-0.5">
                          <UButton
                            size="xs"
                            square
                            color="neutral"
                            variant="ghost"
                            icon="i-coolicons-chevron-up-round"
                            :disabled="(collectionSiblingMeta.get(node.path)?.idx ?? 0) === 0"
                            :aria-label="`Move ${node.name} up`"
                            @click.stop="nudgeCollection(node.path, -1)"
                          />
                          <UButton
                            size="xs"
                            square
                            color="neutral"
                            variant="ghost"
                            icon="i-coolicons-chevron-down-round"
                            :disabled="(collectionSiblingMeta.get(node.path)?.idx ?? 0) >= (collectionSiblingMeta.get(node.path)?.count ?? 1) - 1"
                            :aria-label="`Move ${node.name} down`"
                            @click.stop="nudgeCollection(node.path, 1)"
                          />
                        </span>
                      </div>

                      <div
                        v-if="collectionDropTarget?.path === node.path && collectionDropTarget.after"
                        class="mx-2 h-0.5 rounded-full bg-[var(--tote-accent)]"
                      />
                    </div>
                  </TransitionGroup>
                </div>

                <div
                  v-if="reorderingCollections || collectionTree.length > 0"
                  class="mt-1 flex items-center justify-between gap-2 border-t border-[var(--tote-border)] px-2 pb-0.5 pt-1.5 text-[11px]"
                >
                  <template v-if="reorderingCollections">
                    <button
                      type="button"
                      class="text-[var(--tote-text-muted)] transition-colors hover:text-[var(--tote-text)] disabled:opacity-40"
                      :disabled="store.collectionOrder.value.length === 0"
                      @click="resetCollectionOrder"
                    >
                      Reset A-Z
                    </button>
                    <UButton
                      size="xs"
                      color="primary"
                      variant="soft"
                      @click="finishCollectionReorder"
                    >
                      Done
                    </UButton>
                  </template>
                  <template v-else>
                    <button
                      type="button"
                      class="inline-flex cursor-pointer items-center gap-1 text-[var(--tote-text-muted)] transition-colors hover:text-[var(--tote-text)]"
                      @click.stop="collectionsMenuOpen = false; store.collectionManagerOpen.value = true"
                    >
                      <UIcon name="i-coolicons-slider-1-round" class="size-3" />
                      <span>Manage</span>
                    </button>
                    <button
                      v-if="canReorderCollections"
                      type="button"
                      class="inline-flex cursor-pointer items-center gap-1 font-medium text-[var(--tote-text-muted)] transition-colors hover:text-[var(--tote-text)]"
                      @click.stop="enterCollectionReorder"
                    >
                      <UIcon name="i-coolicons-arrow-down-up-round" class="size-3" />
                      <span>Edit order</span>
                    </button>
                  </template>
                </div>
              </div>
            </template>
          </UPopover>

          <UTooltip :text="store.previewOpen.value ? 'Hide preview (Ctrl+Space)' : 'Show preview (Ctrl+Space)'">
            <UButton
              size="xs"
              :color="store.previewOpen.value ? 'primary' : 'neutral'"
              :variant="store.previewOpen.value ? 'soft' : 'ghost'"
              :icon="store.previewOpen.value ? 'i-coolicons-panel-right-duotone-round' : 'i-coolicons-panel-right-round'"
              :aria-pressed="store.previewOpen.value"
              :aria-label="store.previewOpen.value ? 'Hide preview (Ctrl+Space)' : 'Show preview (Ctrl+Space)'"
              @click="store.previewOpen.value = !store.previewOpen.value"
            />
          </UTooltip>
      </div>
    </div>

    <div class="flex min-h-0 flex-1 overflow-hidden">
      <ClipContextMenu
        :clip="contextMenuClip"
        :preview-open="store.previewOpen.value"
        :in-bundle="contextMenuClip ? bundlePosition(contextMenuClip.id) > 0 : false"
        @paste="c => void store.pasteClip(c)"
        @paste-plain="c => void store.pasteClip(c, { plainText: true, shiftPaste: true })"
        @copy-only="c => void store.pasteClip(c, { copyOnly: true })"
        @reveal-in-file-manager="c => void handleRevealInFileManager(c)"
        @toggle-preview="c => { store.selectedClipId.value = c.id; store.previewOpen.value = !store.previewOpen.value }"
        @transform="c => { store.selectedClipId.value = c.id; store.paletteOpen.value = true }"
        @redact-and-copy="c => void store.applyTransform(c, 'redact-secrets', 'copy')"
        @toggle-pin="c => void store.togglePin(c)"
        @toggle-bundle="c => store.toggleBundleClip(c)"
        @toggle-mcp="c => void store.toggleMcpShared(c)"
        @pick-collection="c => store.openCollectionPicker(c)"
        @delete="c => void store.deleteClip(c)"
      >
        <div
          id="tote-clip-list"
          ref="listContainerRef"
          role="listbox"
          aria-label="Clipboard history"
          class="tote-contain mb-2 min-h-0 overflow-y-auto bg-[var(--tote-bg)]"
          :class="store.previewOpen.value ? 'w-full sm:w-[50%]' : 'w-full'"
          @contextmenu.capture="handleListContextMenuCapture"
        >
        <div v-if="store.loadingClips.value" class="flex flex-col gap-0.5 px-1.5 py-1.5">
          <div
            v-for="n in 8"
            :key="n"
            class="flex h-9 items-center gap-2.5 rounded-md px-2"
          >
            <div class="h-3 w-3 rounded-xs bg-[var(--tote-surface-subtle)]" />
            <div class="h-4 w-4 rounded-sm bg-[var(--tote-surface-subtle)]" />
            <div class="h-3 flex-1 rounded-xs bg-[var(--tote-surface-subtle)]" />
            <div class="h-3 w-7 rounded-xs bg-[var(--tote-surface-subtle)]" />
          </div>
        </div>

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
              <span>{{ store.quickFilter.value !== 'all' || store.selectedCollection.value ? 'to clear search, or reset filters.' : 'to clear search.' }}</span>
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
            <span class="mb-2 flex size-10 items-center justify-center rounded-lg bg-[var(--tote-surface-subtle)] text-[var(--tote-accent-text)]">
              <UIcon name="i-coolicons-clipboard-list-duotone-round" class="size-5" />
            </span>
            <p class="text-sm font-medium text-[var(--tote-text)]">
              Copy anything to save your first clip
            </p>
            <p
              v-if="displayServer === 'wayland'"
              class="max-w-[42ch] text-xs text-[var(--tote-text-muted)]"
            >
              Bind a shortcut to <span class="font-mono text-[var(--tote-text)]">tote --toggle</span> in your desktop config (see Settings).
            </p>
            <p
              v-else
              class="inline-flex max-w-[42ch] flex-wrap items-center justify-center gap-1 text-xs text-[var(--tote-text-muted)]"
            >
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

        <ClipImageGrid
          v-else-if="isImageGallery"
          :clips="store.clips.value"
          :selected-index="store.selectedIndex.value"
          :pulsed-clip-id="store.pulsedClipId.value"
          :preview-open="store.previewOpen.value"
          :bundle-active="store.bundleClipIds.value.length > 0"
          :bundle-position="bundlePosition"
          :scroll-element="listContainerRef"
          @select="handleRowSelect"
          @open-preview="c => { store.selectedClipId.value = c.id; store.previewOpen.value = true }"
          @toggle-bundle="c => store.toggleBundleClip(c)"
        />

        <div
          v-else
          class="relative w-full"
          :style="{ height: `${totalHeight}px` }"
        >
          <template v-for="row in visibleVirtualRows" :key="row.key">
            <div
              v-if="row.kind === 'header'"
              role="presentation"
              class="absolute left-0 right-0 top-0 flex items-end justify-between px-3.5 pb-1 text-[11px] font-medium text-[var(--tote-text-muted)]"
              :class="row.spaced ? 'h-9' : 'h-[26px]'"
              :style="{ transform: `translateY(${row.start}px)` }"
            >
              <span>{{ row.label }}</span>
              <span class="tote-meta-mono font-mono tabular-nums text-[var(--tote-text-dimmed)]">{{ row.count }}</span>
            </div>
            <ClipListRow
              v-else
              v-memo="[
                row.clip,
                row.index,
                row.start,
                store.selectedIndex.value === row.index,
                store.pulsedClipId.value === row.clip.id,
                store.copiedClipId.value === row.clip.id,
                store.previewOpen.value,
                store.bundleClipIds.value.length > 0,
                bundlePosById.get(row.clip.id) ?? 0,
                hidePinIconInRows,
                nowMs,
              ]"
              :clip="row.clip"
              :index="row.index"
              :start="row.start"
              :selected="store.selectedIndex.value === row.index"
              :pulsed="store.pulsedClipId.value === row.clip.id"
              :copied="store.copiedClipId.value === row.clip.id"
              :preview-open="store.previewOpen.value"
              :bundle-active="store.bundleClipIds.value.length > 0"
              :bundle-pos="bundlePosById.get(row.clip.id) ?? 0"
              :hide-pin-icon="hidePinIconInRows"
              :now-ms="nowMs"
              @select="handleRowSelect"
              @open-preview="c => { store.selectedClipId.value = c.id; store.previewOpen.value = true }"
              @toggle-bundle="c => store.toggleBundleClip(c)"
              @quick-copy="handleRowQuickCopy"
            />
          </template>
        </div>
        </div>
      </ClipContextMenu>

      <Transition name="tote-preview">
        <div
          v-if="store.previewOpen.value"
          class="tote-contain mb-2 mr-2 hidden min-h-0 flex-1 overflow-hidden rounded-lg bg-[var(--tote-surface)] sm:flex sm:flex-col"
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

    <Transition name="tote-footer-swap" mode="out-in">
      <footer
        v-if="store.bundleClipIds.value.length > 0"
        key="bundle-footer"
        class="flex h-9 shrink-0 items-center justify-between gap-2 bg-[var(--tote-surface)] px-3.5 text-xs"
      >
        <div class="flex min-w-0 items-center gap-2 text-[var(--tote-text)]">
          <UIcon name="i-coolicons-layers-round" class="size-3.5 shrink-0 text-[var(--tote-accent-text)]" />
          <span
            :key="store.bundleClipIds.value.length"
            class="tote-meta-mono tote-badge-pop font-mono text-[11px] tabular-nums"
          >
            {{ store.bundleClipIds.value.length }} {{ store.bundleClipIds.value.length === 1 ? 'clip' : 'clips' }} in bundle
          </span>
          <span v-if="store.bundleClipIds.value.length < 2" class="text-[11px] text-[var(--tote-text-muted)]">
            Pick at least 2 clips
          </span>
        </div>
        <div v-if="!isFirstRunEmpty" class="flex shrink-0 items-center gap-1.5">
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
      </footer>

      <footer
        v-else-if="store.showShortcutBar.value"
        key="shortcut-footer"
        class="group flex h-9 shrink-0 items-center justify-between bg-[var(--tote-surface)] px-3.5 text-[11px] text-[var(--tote-text-muted)]"
      >
        <div class="flex min-w-0 items-center gap-3.5 overflow-x-auto">
          <span class="inline-flex items-center gap-1 whitespace-nowrap">
            <UKbd value="enter" size="sm" />
            <span>Paste</span>
            <template v-if="targetApp">
              <span>to</span>
              <span class="max-w-[110px] truncate font-medium text-[var(--tote-text)]">{{ targetApp }}</span>
            </template>
          </span>
          <span class="inline-flex items-center gap-1 whitespace-nowrap">
            <UKbd value="Ctrl" size="sm" /><UKbd value="enter" size="sm" /> Copy
          </span>
          <span class="inline-flex items-center gap-1 whitespace-nowrap">
            <UKbd value="1-9" size="sm" /> Quick paste
          </span>
          <span class="hidden items-center gap-1 whitespace-nowrap sm:inline-flex">
            <UKbd value="Ctrl" size="sm" /><UKbd value="B" size="sm" /> Bundle
          </span>
          <span
            v-if="store.selectedClip.value?.kind !== 'file'"
            class="hidden items-center gap-1 whitespace-nowrap sm:inline-flex"
          >
            <UKbd value="Ctrl" size="sm" /><UKbd value="E" size="sm" /> {{ store.selectedClip.value?.kind === 'image' ? 'Annotate' : 'Edit' }}
          </span>
        </div>
        <div class="flex shrink-0 items-center gap-2">
          <span
            v-if="store.health.value?.displayServer === 'browser'"
            class="tote-meta-mono whitespace-nowrap font-mono text-[11px] tabular-nums text-[var(--tote-text-muted)]"
          >
            Preview mode
          </span>
          <UTooltip text="Hide shortcut bar">
            <button
              type="button"
              class="inline-flex size-5 cursor-pointer items-center justify-center rounded-sm text-[var(--tote-text-muted)] opacity-0 transition-[opacity,color,background-color] duration-100 hover:bg-[var(--tote-surface-hover)] hover:text-[var(--tote-text)] group-hover:opacity-100 focus-visible:opacity-100"
              aria-label="Hide shortcut bar"
              @click="void store.setShowShortcutBar(false)"
            >
              <UIcon name="i-coolicons-close-round" class="size-3.5" />
            </button>
          </UTooltip>
        </div>
      </footer>
    </Transition>

    <ImageAnnotationModal
      v-if="annotateClip"
      :open="Boolean(annotateClip)"
      :clip="annotateClip"
      @update:open="open => { if (!open) annotateClip = null }"
      @saved="handleAnnotatedClipSaved"
    />
  </section>
</template>
