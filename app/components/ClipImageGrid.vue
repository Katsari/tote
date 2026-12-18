<script setup lang="ts">
import type { Clip } from '~/types/tote'
import { resolveImageSrc } from '~/composables/useToteBridge'
import { handleClipDragStart } from '~/utils/drag'
import { formatRelativeAge, imageClipLabel } from '~/utils/format'

const props = defineProps<{
  clips: Clip[]
  selectedIndex: number
  pulsedClipId: string | null
  previewOpen: boolean
  bundleActive: boolean
  bundlePosition: (clipId: string) => number
  nowMs: number
}>()

const emit = defineEmits<{
  select: [clip: Clip]
  openPreview: [clip: Clip]
  toggleBundle: [clip: Clip]
  contextmenu: [clip: Clip, event: MouseEvent]
}>()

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
  const clip = props.clips[idx]
  if (!clip) return
  nextTick(() => {
    document.getElementById(`tote-clip-${clip.id}`)?.scrollIntoView({ block: 'nearest' })
  })
})
</script>

<template>
  <div
    class="grid gap-2.5 p-3"
    :class="props.previewOpen ? 'grid-cols-2' : 'grid-cols-2 sm:grid-cols-3'"
  >
    <div
      v-for="(clip, idx) in props.clips"
      :id="`tote-clip-${clip.id}`"
      :key="clip.id"
      role="option"
      :aria-selected="props.selectedIndex === idx"
      draggable="true"
      class="group flex cursor-pointer select-none flex-col overflow-hidden rounded-md border transition-colors duration-100"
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
          class="tote-meta-mono absolute left-1.5 top-1.5 flex h-5 w-5 cursor-pointer items-center justify-center rounded-sm border font-mono text-[11px] tabular-nums transition-colors duration-100"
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
</template>
