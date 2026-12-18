<script setup lang="ts">
import { useVirtualizer } from '@tanstack/vue-virtual'
import type { Clip } from '~/types/tote'
import { resolveImageSrc } from '~/composables/useToteBridge'
import { handleClipDragStart } from '~/utils/drag'
import { formatRelativeAge, imageClipLabel } from '~/utils/format'

const GRID_PADDING = 12
const GRID_GAP = 10
const CARD_CAPTION_HEIGHT = 31

const props = defineProps<{
  clips: Clip[]
  selectedIndex: number
  pulsedClipId: string | null
  previewOpen: boolean
  bundleActive: boolean
  bundlePosition: (clipId: string) => number
  scrollElement: HTMLElement | null
  nowMs: number
}>()

const emit = defineEmits<{
  select: [clip: Clip]
  openPreview: [clip: Clip]
  toggleBundle: [clip: Clip]
  contextmenu: [clip: Clip, event: MouseEvent]
}>()

const containerWidth = ref(520)
let resizeObserver: ResizeObserver | null = null

function updateContainerWidth() {
  const el = props.scrollElement
  if (!el) return
  const next = el.clientWidth
  if (next > 0 && next !== containerWidth.value) {
    containerWidth.value = next
  }
}

watch(() => props.scrollElement, (el) => {
  resizeObserver?.disconnect()
  resizeObserver = null
  if (!el) return
  updateContainerWidth()
  if (typeof ResizeObserver !== 'undefined') {
    resizeObserver = new ResizeObserver(() => updateContainerWidth())
    resizeObserver.observe(el)
  }
}, { immediate: true })

onBeforeUnmount(() => {
  resizeObserver?.disconnect()
  resizeObserver = null
})

const colCount = computed(() => {
  if (props.previewOpen) return 2
  return containerWidth.value >= 640 ? 3 : 2
})

const rowCount = computed(() => Math.ceil(props.clips.length / colCount.value))

const estimatedRowHeight = computed(() => {
  const cols = colCount.value
  const innerWidth = Math.max(200, containerWidth.value - GRID_PADDING * 2 - GRID_GAP * (cols - 1))
  const cardWidth = innerWidth / cols
  const thumbHeight = cardWidth * (10 / 16)
  return Math.ceil(thumbHeight + CARD_CAPTION_HEIGHT + GRID_GAP)
})

const virtualizerOptions = computed(() => ({
  count: rowCount.value,
  getScrollElement: () => props.scrollElement,
  estimateSize: () => estimatedRowHeight.value,
  overscan: 2,
}))

const rowVirtualizer = useVirtualizer(virtualizerOptions)
const totalHeight = computed(() => rowVirtualizer.value.getTotalSize() + GRID_PADDING * 2 - (rowCount.value > 0 ? GRID_GAP : 0))

watch([colCount, estimatedRowHeight], () => {
  rowVirtualizer.value.measure()
})

const visibleGridRows = computed(() => {
  const cols = colCount.value
  const list = props.clips
  return rowVirtualizer.value.getVirtualItems().map((vRow) => {
    const startIdx = vRow.index * cols
    const items: Array<{ clip: Clip, idx: number }> = []
    for (let c = 0; c < cols; c++) {
      const idx = startIdx + c
      const clip = list[idx]
      if (clip) items.push({ clip, idx })
    }
    return {
      key: vRow.index,
      start: vRow.start + GRID_PADDING,
      items,
    }
  })
})

const failedIds = ref<Set<string>>(new Set())

function markImageFailed(id: string) {
  const next = new Set(failedIds.value)
  next.add(id)
  failedIds.value = next
}

function getImageSrc(clip: Clip): string | null {
  if (failedIds.value.has(clip.id)) return null
  return resolveImageSrc(clip.imagePath)
}

watch(() => props.selectedIndex, (idx) => {
  if (idx < 0 || props.clips.length === 0) return
  const rowIdx = Math.floor(idx / colCount.value)
  rowVirtualizer.value.scrollToIndex(rowIdx, { align: 'auto' })
})
</script>

<template>
  <div
    class="relative w-full"
    :style="{ height: `${Math.max(0, totalHeight)}px` }"
  >
    <div
      v-for="row in visibleGridRows"
      :key="row.key"
      class="absolute left-0 right-0 grid gap-2.5 px-3"
      :class="colCount === 2 ? 'grid-cols-2' : 'grid-cols-3'"
      :style="{ transform: `translateY(${row.start}px)` }"
    >
      <div
        v-for="{ clip, idx } in row.items"
        :id="`tote-clip-${clip.id}`"
        :key="clip.id"
        role="option"
        :aria-selected="props.selectedIndex === idx"
        draggable="true"
        class="group flex cursor-pointer select-none flex-col overflow-hidden rounded-md border"
        :class="[
          props.selectedIndex === idx
            ? 'border-[var(--tote-accent)] bg-[var(--tote-surface-selected)] ring-1 ring-[var(--tote-accent)]'
            : 'border-[var(--tote-border)] bg-[var(--tote-surface)] hover:border-[var(--tote-border-strong)] hover:bg-[var(--tote-surface-hover)]',
          props.pulsedClipId === clip.id ? 'tote-row-pulse' : '',
        ]"
        @click="emit('select', clip)"
        @dblclick="emit('openPreview', clip)"
        @contextmenu.prevent.stop="emit('contextmenu', clip, $event)"
        @dragstart="handleClipDragStart(clip, $event)"
      >
        <!-- Thumbnail stage -->
        <div class="relative aspect-[16/10] w-full overflow-hidden bg-[var(--tote-surface-subtle)]">
          <img
            v-if="getImageSrc(clip)"
            :src="getImageSrc(clip)!"
            :alt="imageClipLabel(clip)"
            loading="lazy"
            decoding="async"
            draggable="false"
            class="h-full w-full object-cover"
            @error="markImageFailed(clip.id)"
          >
          <div
            v-else
            class="flex h-full w-full items-center justify-center text-[var(--tote-text-muted)]"
            title="Image file not found on disk"
          >
            <UIcon name="i-lucide-image-off" class="size-5 opacity-70" />
          </div>

          <!-- Quiet top-left bundle toggle or 1-9 quick-paste slot -->
          <button
            v-if="props.bundleActive"
            type="button"
            class="tote-meta-mono absolute left-1.5 top-1.5 flex h-5 w-5 cursor-pointer items-center justify-center rounded-sm border font-mono text-[11px] tabular-nums"
            :class="
              props.bundlePosition(clip.id) > 0
                ? 'border-[var(--tote-accent)] bg-[var(--tote-accent)] text-[var(--tote-surface)]'
                : 'border-[var(--tote-border-strong)] bg-[var(--tote-surface)]/90 text-transparent hover:border-[var(--tote-text-muted)]'
            "
            :aria-label="props.bundlePosition(clip.id) > 0 ? 'Remove clip from bundle' : 'Add clip to bundle'"
            @click.stop="emit('toggleBundle', clip)"
          >
            {{ props.bundlePosition(clip.id) || '' }}
          </button>
          <span
            v-else-if="idx < 9"
            class="tote-meta-mono absolute left-1.5 top-1.5 flex h-4 min-w-4 items-center justify-center rounded-xs border border-[var(--tote-border)] bg-[var(--tote-surface)]/90 px-1 font-mono text-[10px] tabular-nums transition-opacity duration-100"
            :class="props.selectedIndex === idx
              ? 'font-semibold text-[var(--tote-accent-text)] opacity-100'
              : 'text-[var(--tote-text-muted)] opacity-0 group-hover:opacity-100'"
          >
            {{ idx + 1 }}
          </span>

          <!-- Quiet pin indicator when pinned -->
          <span
            v-if="clip.pinned"
            class="absolute right-1.5 top-1.5 flex h-5 w-5 items-center justify-center rounded-xs border border-[var(--tote-border)] bg-[var(--tote-surface)]/90 text-[var(--tote-accent-text)]"
            title="Pinned"
          >
            <UIcon name="i-lucide-pin" class="size-3" />
          </span>
        </div>

        <!-- Bottom caption: clean filename / label + relative age -->
        <div class="flex items-center justify-between gap-2 border-t border-[var(--tote-border)] px-2 py-1.5">
          <span class="min-w-0 truncate text-[12px] font-medium text-[var(--tote-text)]">
            {{ imageClipLabel(clip) }}
          </span>
          <span class="tote-meta-mono shrink-0 font-mono text-[10px] tabular-nums text-[var(--tote-text-muted)]">
            {{ formatRelativeAge(clip.updatedAt, props.nowMs) }}
          </span>
        </div>
      </div>
    </div>
  </div>
</template>
